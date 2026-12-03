package schedule

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversationfixture"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	integrationapi "github.com/JieWaZi/NeuxBot/server/internal/integration"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestStartAfterRecoveryChecksDurableBarrier(t *testing.T) {
	dir := t.TempDir()
	db, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(dir, "schedule.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.DB.Create(&models.AutomaticTask{ID: "task", Deleting: true}).Error; err != nil {
		t.Fatal(err)
	}
	tasks := controllers.NewAutomaticTaskController(db.DB)
	service := New(Config{
		Tasks: tasks,
		APIHandler: func(*Service, Config, string) http.Handler {
			t.Fatal("初始化屏障失败后启动了任务监听器")
			return nil
		},
		DataDirectory: dir,
	})
	t.Cleanup(service.Close)
	barrierFailure := errors.New("reading initialization marker failed")
	err = service.StartAfterRecovery(t.Context(), func(ctx context.Context) error {
		task, err := tasks.Get(ctx, "task")
		if err != nil {
			t.Fatal(err)
		}
		if task.Deleting {
			t.Fatal("调度恢复未完成就调用初始化屏障")
		}
		return barrierFailure
	})
	if !errors.Is(err, barrierFailure) || !errors.Is(service.ctx.Err(), context.Canceled) {
		t.Fatalf("初始化屏障失败未取消任务扫描：%v / %v", err, service.ctx.Err())
	}
}

func TestStartAfterRecoveryIsolatesDamagedRun(t *testing.T) {
	for _, test := range []struct {
		admission constants.AutomaticRunAdmission
		failure   status_error.StatusError
	}{
		{constants.AutomaticRunAdmissionPending, status_error.ChatLogCorrupted},
		{constants.AutomaticRunAdmissionAccepted, status_error.ChatLogCorrupted},
		{constants.AutomaticRunAdmissionPending, status_error.ChatLogError},
		{constants.AutomaticRunAdmissionAccepted, status_error.ChatLogError},
	} {
		t.Run(test.admission.String()+"/"+test.failure.Key(), func(t *testing.T) {
			admission := test.admission
			ctx := t.Context()
			directory := t.TempDir()
			root := filepath.Join(directory, "managed")
			db, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(directory, "schedule.db"), Migrate: true})
			if err != nil {
				t.Fatal(err)
			}
			sqlDB, err := db.DB.DB()
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = sqlDB.Close() })
			tasks := controllers.NewAutomaticTaskController(db.DB)
			transactions := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(db.DB))
			run := models.AutomaticRun{ID: "damaged-run", TaskID: "task", WakerID: "waker", ExecutionID: "first-turn", Admission: admission, Source: constants.AutomaticRunSourceSchedule}
			chatID := candidateChatID(run)
			if admission == constants.AutomaticRunAdmissionAccepted {
				run.ChatID = chatID
			}
			task := models.AutomaticTask{ID: run.TaskID, WakerID: run.WakerID, Revision: 1, AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{
				Name: "自动任务", Enabled: true, Trigger: constants.AutomaticTaskTriggerSchedule,
			}}
			if err := tasks.Create(ctx, task); err != nil {
				t.Fatal(err)
			}
			if err := tasks.CreateRun(ctx, run); err != nil {
				t.Fatal(err)
			}
			if claimed, err := tasks.ClaimRun(ctx, task.ID, task.Revision, run.ID, nil); err != nil || !claimed {
				t.Fatalf("未领取测试运行: claimed=%t, err=%v", claimed, err)
			}
			store := conversationfixture.New(t, root)
			writeDamagedAutomaticRun(t, store, chatID, directory, run, test.failure)
			store.Close()
			chatModule, err := chat.New(chat.Config{
				StorageDirectory: root,
				Conversations:    conversationfixture.New(t, root),
				Projects:         controllers.NewProjectController(db.DB),
				QueryIndexes: chat.QueryIndexDependencies{
					Chats: controllers.NewChatController(db.DB), Reading: controllers.NewChatReadingController(db.DB),
					Transactions: transactions, DeletionIntents: controllers.NewChatDeletionIntentController(db.DB),
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(chatModule.Close)
			if err := chatModule.Start(ctx); err != nil || chatModule.RecoveryHealth().Isolated != 1 {
				t.Fatalf("Chat 启动未隔离损坏日志: %+v, %v", chatModule.RecoveryHealth(), err)
			}
			var released atomic.Bool
			service := New(Config{
				Tasks: tasks, Chats: chatModule, Transactions: transactions, DataDirectory: directory, ManagedFilesDirectory: root,
				APIHandler:        func(*Service, Config, string) http.Handler { return http.NotFoundHandler() },
				APIListener:       integrationapi.NewListener(directory, func(string) http.Handler { return http.NotFoundHandler() }),
				ExecutionReleased: func(models.AutomaticRun) bool { return released.Load() },
			})
			t.Cleanup(service.Close)
			ready := false
			if err := service.StartAfterRecovery(ctx, func(context.Context) error { ready = true; return nil }); err != nil || !ready {
				t.Fatalf("单个损坏会话阻止了 Core 启动: ready=%t, err=%v", ready, err)
			}
			if _, err := chatModule.GetChatSummary(ctx, "healthy-chat"); err != nil {
				t.Fatalf("健康会话未能继续读取: %v", err)
			}
			task, err = tasks.Get(ctx, task.ID)
			if err == nil && admission == constants.AutomaticRunAdmissionAccepted {
				if task.ActiveRunID != run.ID {
					t.Fatalf("日志损坏过早释放仍活跃的执行: %+v", task)
				}
				released.Store(true)
				if err := service.refreshSlot(ctx, task); err != nil {
					t.Fatal(err)
				}
				task, err = tasks.Get(ctx, task.ID)
			}
			if err != nil || task.ActiveRunID != "" {
				t.Fatalf("损坏的运行仍然占用原任务槽: %+v, %v", task, err)
			}
			stored, err := tasks.GetRun(ctx, run.ID)
			wantAdmission := admission
			if admission == constants.AutomaticRunAdmissionPending {
				wantAdmission = constants.AutomaticRunAdmissionInterrupted
			}
			if err != nil || stored.Admission != wantAdmission || stored.ExecutionID != run.ExecutionID || stored.ChatID != run.ChatID {
				t.Fatalf("未保留原接纳与执行身份: %+v, %v", stored, err)
			}
			view, err := service.ReadRun(ctx, stored)
			if err != nil || view.State != constants.AutomaticRunStateInterrupted || view.ErrorCode != test.failure.Key() {
				t.Fatalf("原机会未显示日志损坏原因: %+v, %v", view, err)
			}
		})
	}
}

func writeDamagedAutomaticRun(t *testing.T, store *conversation.Store, chatID, directory string, run models.AutomaticRun, failure status_error.StatusError) {
	t.Helper()
	ctx := t.Context()
	marshal := func(value any) json.RawMessage {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	facts := []eventlog.AppendInput{
		{Type: constants.ChatEventTypeCreated, Data: marshal(eventlog.ChatCreatedData{WakerID: run.WakerID, WorkspaceDirectory: directory, ClientRequestID: run.ID})},
		{Type: constants.ChatEventTypeUserMessageCreated, MessageID: "input", Data: marshal(eventlog.MessageCreatedData{Role: constants.MessageRoleUser, Content: "检查运行"})},
		{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: run.ExecutionID, Data: marshal(eventlog.ExecutionCreatedData{UserMessageID: "input", AutomaticRunID: run.ID})},
		{Type: constants.ChatEventTypeExecutionCanceled, ExecutionID: run.ExecutionID, Data: marshal(eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCanceled})},
	}
	for _, batch := range [][]eventlog.AppendInput{facts[:1], facts[1:3], facts[3:]} {
		if _, err := conversationfixture.CommitFacts(ctx, store, chatID, batch); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := conversationfixture.CommitFacts(ctx, store, "healthy-chat", []eventlog.AppendInput{
		{Type: constants.ChatEventTypeCreated, Data: marshal(eventlog.ChatCreatedData{WakerID: run.WakerID, WorkspaceDirectory: directory})},
	}); err != nil {
		t.Fatal(err)
	}
	file, err := store.LogPath(chatID)
	if err != nil {
		t.Fatal(err)
	}
	if failure == status_error.ChatLogError {
		if err := os.Chmod(file, 0); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(file, 0600) })
		if _, err := os.ReadFile(file); err == nil {
			t.Skip("当前用户可读取权限为零的日志")
		}
		return
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	secondBatch := bytes.IndexByte(data, '\n') + 1
	if secondBatch <= 0 || secondBatch >= len(data) {
		t.Fatal("原会话应具有多个提交批次")
	}
	data[secondBatch] = '!'
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
}
