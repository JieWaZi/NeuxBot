package workflow

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversationfixture"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	workflowdsl "github.com/JieWaZi/NeuxBot/server/internal/workflow/dsl"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

type preparingTeamWorkerExecution struct {
	// Service 保留本测试不使用的执行端口。
	execution.Service
	// prepare 模拟原生准备完成前发生的团队写入。
	prepare func() error
	// committed 记录开始派发前是否已提交接纳。
	committed bool
}

func (p *preparingTeamWorkerExecution) Start(ctx context.Context, intent execution.WorkIntent) (execution.AcceptedExecution, error) {
	if err := p.prepare(); err != nil {
		return execution.AcceptedExecution{}, err
	}
	err := intent.AdmissionBoundary.Commit(ctx, func(context.Context) error {
		p.committed = true
		return nil
	})
	return execution.AcceptedExecution{Execution: models.Execution{ID: intent.ExecutionID, Status: constants.ExecutionStatusRunning}}, err
}

func TestTeamWorkerPreparationLeavesTeamFreeAndRechecksMembership(t *testing.T) {
	ctx := t.Context()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "team-workflow.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	const teamID = "team"
	channels := controllers.NewChannelController(database.DB)
	if err := channels.Create(ctx, models.Channel{ID: teamID, Name: "团队", LeadWakerID: "lead"},
		[]models.ChannelMember{{ChannelID: teamID, WakerID: "lead"}, {ChannelID: teamID, WakerID: "member", Position: 1}}); err != nil {
		t.Fatal(err)
	}
	run := workerTestRun(t, "team-work", "codex")
	frozen := run.WorkerConfigurations["team-work"]
	frozen.TeamWorker = &models.WorkflowTeamWorker{TeamID: teamID, LeadWakerID: "lead"}
	run.WorkerConfigurations["team-work"] = frozen
	options := map[string]any{"resolve": map[string]any{"kind": "team", "teamId": teamID}}
	effect := models.WorkflowEffect{ID: "effect", ExecutionID: "execution", Boundary: workflowdsl.EffectBoundary{
		NodeID: "team-work", Arguments: []workflowdsl.Value{workflowdsl.JSONValue("检查真实记录"), workflowdsl.JSONValue(options)},
	}}
	effect.ChatID = workerChatID(effect.ID, effect.Boundary, frozen)
	port := &preparingTeamWorkerExecution{prepare: func() error {
		waiting, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		locked, release, err := teamwork.Acquire(waiting, teamID)
		if err != nil {
			t.Fatalf("原生准备挡住了其他团队操作: %v", err)
		}
		defer release()
		if err := channels.UpdateLead(locked, teamID, "member", time.Now().UnixMilli()); err != nil {
			return err
		}
		return channels.RemoveMember(locked, teamID, "lead")
	}}
	adapter := CoreWorkerAdapter{Executions: port, Channels: channels}
	if _, err := adapter.Dispatch(ctx, WorkerDispatch{Run: run, Effect: effect}); !errors.Is(err, status_error.WorkflowStateConflict) || port.committed {
		t.Fatalf("成员撤权后仍接纳工作: committed=%v error=%v", port.committed, err)
	}
}

func TestWorkerAdmissionRejectsCancelledRunAndStaleAttempt(t *testing.T) {
	ctx := t.Context()
	s, _ := workflowTestService(t)
	s.worker = &controlledWorker{}
	definition := savedTestWorkflow(t, s, runtimeTestMeta+`return await worker('B',{id:'job',label:'结果',phase:'work',resolve:{kind:'waker',wakerId:'fixture',runtimeId:'fixture-runtime'}});`)
	run, err := s.StartRun(ctx, StartRunCommand{DefinitionID: definition.ID, RequestID: "run", Defaults: models.WorkflowExecutionDefaults{RuntimeID: "fixture-runtime"}})
	if err != nil {
		t.Fatal(err)
	}
	run = runTicks(t, s, run.ID, 1)
	state, err := s.runs.LoadRunState(ctx, run.ID)
	if err != nil || len(state.Effects) != 1 {
		t.Fatalf("未建立 worker 派发: %+v %v", state.Effects, err)
	}
	effect := state.Effects[0]
	commits := 0
	commit := func(context.Context) error { commits++; return nil }
	admission := s.workerDispatchAdmission(run, effect)
	if err := admission.Commit(ctx, commit); err != nil || commits != 1 {
		t.Fatalf("有效工作未提交: commits=%d error=%v", commits, err)
	}
	stale := effect
	stale.AttemptGeneration++
	if err := s.workerDispatchAdmission(run, stale).Commit(ctx, commit); !errors.Is(err, status_error.WorkflowStateConflict) || commits != 1 {
		t.Fatalf("失效的尝试代次仍获接纳: commits=%d error=%v", commits, err)
	}
	if err := s.CancelRun(ctx, run.ID); err != nil {
		t.Fatal(err)
	}
	if err := admission.Commit(ctx, commit); !errors.Is(err, status_error.WorkflowStateConflict) || commits != 1 {
		t.Fatalf("已取消的运行仍获接纳: commits=%d error=%v", commits, err)
	}
}

// teamWorkerReadingFixture 使用真实持久团队及 Chat，仅挡住本测试不应触发的派发。
type teamWorkerReadingFixture struct {
	// TeamWorkerPort 是终态读取不应调用的原生派发和停止接口。
	TeamWorkerPort
}

// teamWorkerConfigurationFixture 记录接纳向原生配置边界提交的已冻结选择。
type teamWorkerConfigurationFixture struct {
	// Service 补齐不会触发的原生派发接口。
	execution.Service
	// resolved 记录当前节点实际执行者的权限和配置。
	resolved []execution.ExecutionConfiguration
}

func (f *teamWorkerConfigurationFixture) ResolveConfiguration(_ context.Context, configuration execution.ExecutionConfiguration) (execution.ExecutionConfiguration, error) {
	f.resolved = append(f.resolved, configuration)
	if configuration.RuntimeID == "member-runtime" {
		return configuration, status_error.AIAccountNotFound
	}
	return configuration, nil
}

func TestTeamWorkerWaitsForExactLeadResult(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(root, "team-workflow.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	threads := controllers.NewChannelThreadController(database.DB)
	tasks := controllers.NewChannelTaskController(database.DB)
	channels := controllers.NewChannelController(database.DB)
	transactions := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(database.DB))
	const teamID, effectID, first, last = "team", "team-effect", "lead-initial", "lead-result"
	if err := channels.Create(ctx, models.Channel{ID: teamID, Name: "复核团队", LeadWakerID: "lead"}, []models.ChannelMember{
		{ChannelID: teamID, WakerID: "lead", RuntimeID: "lead-runtime", Model: "lead-model", PermissionLevel: constants.PermissionLevelFullAccess},
		{ChannelID: teamID, WakerID: "member", RuntimeID: "member-runtime", PermissionLevel: constants.PermissionLevelDefault, Position: 1},
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	requestID := effectID
	leadChatID := teamwork.InitialLeadChatID(teamID, effectID)
	thread := models.ChannelThread{
		ID: "thread", ChannelID: teamID, ClientRequestID: &requestID, LeadChatID: leadChatID,
		LeadWakerID: "lead", Title: "执行成员检查", ReadyAt: &now, WorkflowWorker: &models.ChannelWorkflowWorker{},
	}
	if err := threads.Create(ctx, thread, []models.ChannelThreadMember{
		{ThreadID: thread.ID, WakerID: "lead", ChatID: leadChatID, IsLead: true},
		{ThreadID: thread.ID, WakerID: "member", ChatID: "member-chat"},
	}); err != nil {
		t.Fatal(err)
	}
	task := models.ChannelTask{ID: "one", ThreadID: thread.ID, AssigneeWakerID: "member", Subject: "检查", Description: "检查",
		Status: constants.ChannelTaskStatusInReview, RequiresHumanReview: true}
	if err := tasks.Create(ctx, task, nil); err != nil {
		t.Fatal(err)
	}
	journal, err := chat.New(chat.Config{StorageDirectory: root,
		Projects: controllers.NewProjectController(database.DB), QueryIndexes: chat.QueryIndexDependencies{
			Chats: controllers.NewChatController(database.DB), Transactions: transactions, DeletionIntents: controllers.NewChatDeletionIntentController(database.DB),
		}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(journal.Close)
	store := conversationfixture.New(t, root)
	created, _ := eventlog.MarshalData(eventlog.ChatCreatedData{WakerID: thread.LeadWakerID, ThreadWorkspaceID: thread.ID, HiddenFromWakerHistory: true})
	if _, err := conversationfixture.CommitFacts(ctx, store, leadChatID, []eventlog.AppendInput{{Type: constants.ChatEventTypeCreated, Data: created}}); err != nil {
		t.Fatal(err)
	}
	writeTeamWorkerTurn(t, store, leadChatID, first, effectID, "已交给成员。")
	configurations := &teamWorkerConfigurationFixture{}
	adapter := CoreWorkerAdapter{Teams: teamWorkerReadingFixture{}, Chats: journal, TeamThreads: threads, TeamTasks: tasks,
		Channels: channels, Executions: configurations}
	options := map[string]any{"resolve": map[string]any{"kind": "team", "teamId": teamID}}
	frozen, err := adapter.ResolveAdmission(ctx, options, models.WorkflowExecutionDefaults{PermissionLevel: constants.PermissionLevelAuto,
		WorkspaceReadOnly: true}, false)
	if err != nil || frozen.TeamWorker == nil || frozen.TeamWorker.LeadWakerID != "lead" ||
		len(configurations.resolved) != 1 || configurations.resolved[0].PermissionLevel != constants.PermissionLevelAuto || !frozen.WorkspaceReadOnly ||
		frozen.Model != "lead-model" || configurations.resolved[0].RequiredConnectorTransport != "" {
		t.Fatalf("team admission did not freeze only the authorized lead: %+v %v", frozen, err)
	}
	if err := channels.UpdateLead(ctx, teamID, "member", now); err != nil {
		t.Fatal(err)
	}
	reused, err := adapter.ResolveAdmission(ctx, options, frozen, true)
	if err != nil || reused.TeamWorker.LeadWakerID != "lead" || reused.Model != "lead-model" || len(configurations.resolved) != 2 {
		t.Fatalf("a still-authorized frozen lead was replaced on retry: %+v %v", reused, err)
	}
	run := workerTestRun(t, "team-work", frozen.RuntimeID)
	run.WorkerConfigurations["team-work"] = frozen
	newEffect := models.WorkflowEffect{ID: "new-effect", ExecutionID: "new-execution", Boundary: workflowdsl.EffectBoundary{
		NodeID: "team-work", Arguments: []workflowdsl.Value{workflowdsl.JSONValue("对照实际记录"), workflowdsl.JSONValue(options)},
	}}
	newEffect.ChatID = workerChatID(newEffect.ID, newEffect.Boundary, frozen)
	port := &workerDispatchExecution{}
	standard := CoreWorkerAdapter{Executions: port, Channels: channels}
	if _, err := standard.Dispatch(ctx, WorkerDispatch{Run: run, Effect: newEffect}); err != nil {
		t.Fatal(err)
	}
	if create := port.intent.Chat.Create; create == nil || create.TeamID != teamID || create.WakerID != thread.LeadWakerID ||
		port.intent.ExecutionID != newEffect.ExecutionID || port.intent.ClientRequestID != newEffect.ID ||
		port.intent.Input.Actor != constants.WorkflowWorkerActor || !port.intent.Options.WorkspaceReadOnly ||
		port.intent.Options.Model != "lead-model" || newEffect.ChatID == teamwork.InitialLeadChatID(teamID, newEffect.ID) {
		t.Fatalf("new team worker did not use the lead's standard Chat: %+v", port.intent)
	}
	effect := models.WorkflowEffect{ID: effectID, ChatID: leadChatID, ExecutionID: first, Boundary: workflowdsl.EffectBoundary{
		Arguments: []workflowdsl.Value{workflowdsl.JSONValue("执行成员检查"), workflowdsl.JSONValue(options)},
	}}
	checkWaiting := func(stage string) {
		t.Helper()
		receipt, err := adapter.Inspect(ctx, effect)
		if err != nil || receipt.Status != constants.ExecutionStatusRunning || receipt.FinalPresent {
			t.Fatalf("%s prematurely completed the effect: %+v %v", stage, receipt, err)
		}
	}
	checkWaiting("before human review")
	if err := transactions.Transaction(ctx, func(tx context.Context) error {
		if err := tasks.UpdateFields(tx, task.ID, map[string]any{"status": constants.ChannelTaskStatusCompleted}); err != nil {
			return err
		}
		return tasks.CreateNotification(tx, models.ChannelLeadNotification{
			ID: "notify", ThreadID: thread.ID, TaskID: task.ID, AttemptID: "attempt", Payload: "检查完成。",
			Status: constants.ChannelNotificationStatusPending,
		})
	}); err != nil {
		t.Fatal(err)
	}
	checkWaiting("after member work and before lead admission")
	if err := tasks.UpdateNotifications(ctx, []string{"notify"}, constants.ChannelNotificationStatusDelivering, last, now); err != nil {
		t.Fatal(err)
	}
	writeTeamWorkerTurn(t, store, leadChatID, last, "", `{"result":"checked"}`)
	checkWaiting("after lead finishes and before notification receipt")
	if err := tasks.UpdateNotifications(ctx, []string{"notify"}, constants.ChannelNotificationStatusConsumed, last, now); err != nil {
		t.Fatal(err)
	}
	for repeat := 0; repeat < 2; repeat++ {
		receipt, err := adapter.Inspect(ctx, effect)
		if err != nil || receipt.Status != constants.ExecutionStatusCompleted || !receipt.FinalPresent ||
			receipt.ExecutionID != first || receipt.FinalMessageID != last || receipt.Text != `{"result":"checked"}` {
			t.Fatalf("wrong team result: %+v %v", receipt, err)
		}
	}
}

func writeTeamWorkerTurn(t *testing.T, store *conversation.Store, chatID, executionID, submissionID, content string) {
	t.Helper()
	ctx := t.Context()
	created, _ := eventlog.MarshalData(eventlog.ExecutionCreatedData{SubmissionID: submissionID})
	session := agent.NativeSessionKey{Provider: "codex", Subject: "fixture", SessionID: chatID}
	key := agent.NativeResultKey{Session: session, InvocationID: executionID}
	inputID := "input-" + executionID
	message := conversationfixture.NativeMessage(t, store, chatID, executionID, agent.MessageChange{
		Kind: agent.MessageAppend, ContentType: constants.RuntimeEventTypeTextDelta, Text: content,
	})
	if err := store.CommitNativeResult(ctx, agent.NativeResult{Key: key, StopReason: "end_turn", Turn: acpmeta.NativeTurn{
		InvocationID: executionID, Origin: acpmeta.NativeTurnOriginHost, Status: acpmeta.NativeTurnCompleted, ConsumedInputIDs: []string{inputID},
	}}); err != nil {
		t.Fatal(err)
	}
	terminal, _ := eventlog.MarshalData(eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted})
	if _, err := conversationfixture.Commit(ctx, store, chatID, []agent.ConversationChange{
		{Fact: &agent.ChatFact{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: executionID, Data: created}},
		{Binding: &agent.NativeBinding{Session: session}},
		{Input: &agent.HostInput{Session: session, HostInvocationID: executionID, AdapterInputID: inputID, ExecutionID: executionID, AssistantMessageID: executionID}},
		message,
		{Consumption: &agent.InputConsumption{HostInvocationID: executionID, Result: key}},
		{Fact: &agent.ChatFact{Type: constants.ChatEventTypeExecutionCompleted, ExecutionID: executionID, Data: terminal}},
	}); err != nil {
		t.Fatal(err)
	}
}
