package channel

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/workspace"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
)

func TestDetachWakerLeavesSurvivingTeamsFreeAndRechecksMembership(t *testing.T) {
	for _, change := range []string{"none", "new team", "cascade changed"} {
		t.Run(change, func(t *testing.T) {
			fixture := newDeletionFixture(t)
			ctx := t.Context()
			const closing = "closing"
			const privateChat = "c1111111111111111111111111111111"
			wakers := controllers.NewWakerController(fixture.db)
			for _, id := range []string{closing, "lead", "other"} {
				if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
					t.Fatal(err)
				}
			}
			fixture.service.wakers = wakers
			for _, id := range []string{"team-a", "team-b"} {
				members := []models.ChannelMember{{ChannelID: id, WakerID: "lead"}, {ChannelID: id, WakerID: "other", Position: 1}, {ChannelID: id, WakerID: closing, Position: 2}}
				if err := fixture.channels.Create(ctx, models.Channel{ID: id, Name: id, LeadWakerID: "lead"}, members); err != nil {
					t.Fatal(err)
				}
			}
			data := t.TempDir()
			chats, err := chatservice.New(chatservice.Config{
				StorageDirectory: data, Projects: controllers.NewProjectController(fixture.db),
				QueryIndexes: chatservice.QueryIndexDependencies{Chats: controllers.NewChatController(fixture.db),
					Transactions: fixture.service.transactions, DeletionIntents: controllers.NewChatDeletionIntentController(fixture.db)},
				CloseNativeThread: func(_ context.Context, id string) error {
					if id != privateChat {
						return nil
					}
					for _, id := range []string{"team-a", "team-b"} {
						wait, cancel := context.WithTimeout(ctx, time.Second)
						_, release, err := teamwork.Acquire(wait, id)
						cancel()
						if err != nil {
							t.Fatalf("私有对话的原生清理阻塞了 %s: %v", id, err)
						}
						release()
					}
					switch change {
					case "new team":
						const id = "team-c"
						return fixture.channels.Create(ctx, models.Channel{ID: id, Name: id, LeadWakerID: "lead"},
							[]models.ChannelMember{{ChannelID: id, WakerID: "lead"}, {ChannelID: id, WakerID: closing, Position: 1}})
					case "cascade changed":
						return fixture.channels.RemoveMember(ctx, "team-b", "other")
					}
					return nil
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(chats.Close)
			layout, err := chatstorage.NewLayout(data)
			if err != nil {
				t.Fatal(err)
			}
			dir, err := layout.AgentWorkspace(closing)
			if err != nil {
				t.Fatal(err)
			}
			if err := workspace.EnsureAgentWorkspace(dir, closing); err != nil {
				t.Fatal(err)
			}
			if _, err := chats.CreateDormantChats(ctx, []chatservice.DormantChat{{Chat: models.Chat{ID: privateChat, WakerID: closing, WorkspaceDirectory: dir,
				AdditionalWorkingDirectories: []string{dir}}}}); err != nil {
				t.Fatal(err)
			}
			err = fixture.service.DetachWaker(ctx, closing, func(ctx context.Context, related []string, options chatservice.DeletionOptions, finalize func(context.Context) error) error {
				return chats.DeleteWakerChats(ctx, closing, related, func([]string) (func() error, error) { return nil, nil }, func(tx context.Context) error {
					if err := finalize(tx); err != nil {
						return err
					}
					return wakers.Delete(tx, closing)
				}, options)
			})
			if change == "none" {
				if err != nil {
					t.Fatal(err)
				}
				if ids, err := fixture.channels.ListIDsByMemberWaker(ctx, closing); err != nil || len(ids) != 0 {
					t.Fatalf("删除未移除伙伴的原成员关系: %v %v", ids, err)
				}
				return
			}
			if !errors.Is(err, status_error.Conflict) {
				t.Fatalf("团队范围变化仍提交旧删除计划: %v", err)
			}
			if _, err := wakers.Get(ctx, closing); err != nil {
				t.Fatalf("回滚后伙伴已丢失: %v", err)
			}
			if _, err := chats.GetChatSummary(ctx, privateChat); err != nil {
				t.Fatalf("回滚后私有对话无法打开: %v", err)
			}
		})
	}
}

func TestTeamDeletionProtectsExternalWorkDescendants(t *testing.T) {
	for _, detach := range []bool{false, true} {
		name := "团队删除"
		if detach {
			name = "删除负责人级联"
		}
		t.Run(name, func(t *testing.T) {
			fixture := newDeletionFixture(t)
			ctx := t.Context()
			wakers := controllers.NewWakerController(fixture.db)
			for _, id := range []string{"lead", "member"} {
				if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
					t.Fatal(err)
				}
			}
			team := models.Channel{ID: "team", Name: "Team", LeadWakerID: "lead"}
			if err := fixture.channels.Create(ctx, team, []models.ChannelMember{{ChannelID: team.ID, WakerID: "lead"}, {ChannelID: team.ID, WakerID: "member", Position: 1}}); err != nil {
				t.Fatal(err)
			}
			chats, err := chatservice.New(chatservice.Config{
				StorageDirectory: t.TempDir(), Projects: controllers.NewProjectController(fixture.db),
				QueryIndexes: chatservice.QueryIndexDependencies{Chats: controllers.NewChatController(fixture.db),
					Transactions: fixture.service.transactions, DeletionIntents: controllers.NewChatDeletionIntentController(fixture.db)},
			})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(chats.Close)
			fixture.service.chats, fixture.service.wakers = chats, wakers
			main := controllers.NewMainConversationController(fixture.db)
			source, err := main.Ensure(ctx, "team", team.ID)
			if err != nil {
				t.Fatal(err)
			}
			receiver, err := main.Ensure(ctx, "waker", "member")
			if err != nil {
				t.Fatal(err)
			}
			// 已转交的根与结案的中间工单均没有原团队的工作 Chat。
			const transferred = "10000000000000000000000000000001"
			const intermediate = "10000000000000000000000000000002"
			const external = "10000000000000000000000000000003"
			tickets := controllers.NewWorkTicketController(fixture.db)
			for _, ticket := range []models.WorkTicket{
				{ID: "root", OriginKind: constants.WorkTicketOriginMain, OriginID: source.ID, WorkChatID: transferred, Status: constants.WorkTicketStatusCompleted, Transferred: true, Generation: 1},
				{ID: "middle", OriginKind: constants.WorkTicketOriginMain, OriginID: receiver.ID, ParentTicketID: "root", WorkChatID: intermediate, Status: constants.WorkTicketStatusCompleted, Generation: 1, ParentGeneration: 1},
				{ID: "grandchild", OriginKind: constants.WorkTicketOriginMain, OriginID: receiver.ID, ParentTicketID: "middle", WorkChatID: external, Status: constants.WorkTicketStatusActive, Generation: 1, ParentGeneration: 1, CurrentExecutionID: "external-execution"},
			} {
				if err := tickets.CreateTicket(ctx, &ticket); err != nil {
					t.Fatal(err)
				}
			}
			remove := func() error {
				if !detach {
					return fixture.service.DeleteChannel(ctx, team.ID)
				}
				return fixture.service.DetachWaker(ctx, "lead", func(ctx context.Context, chatIDs []string, options chatservice.DeletionOptions, finalize func(context.Context) error) error {
					return chats.DeleteWakerChats(ctx, "lead", chatIDs, func([]string) (func() error, error) { return nil, nil }, func(tx context.Context) error {
						if err := finalize(tx); err != nil {
							return err
						}
						return wakers.Delete(tx, "lead")
					}, options)
				})
			}
			if err := remove(); !errors.Is(err, status_error.TeamConversationLinkedWorkActive) {
				t.Fatalf("存在外部孙工单时删除成功: %v", err)
			}
			if _, err := fixture.channels.Get(ctx, team.ID); err != nil {
				t.Fatal(err)
			}
			child, err := tickets.Ticket(ctx, "grandchild")
			if err != nil || child.Status != constants.WorkTicketStatusActive || child.CurrentExecutionID != "external-execution" {
				t.Fatalf("接收方执行被修改: %+v %v", child, err)
			}
			stopped := child
			stopped.Status, stopped.CurrentExecutionID = constants.WorkTicketStatusStopped, ""
			if err := tickets.ChangeTicket(ctx, child, stopped); err != nil {
				t.Fatal(err)
			}
			if err := remove(); err != nil {
				t.Fatalf("外部工单停止后仍无法删除团队: %v", err)
			}
			if unchanged, err := tickets.Ticket(ctx, child.ID); err != nil || unchanged.Status != constants.WorkTicketStatusStopped {
				t.Fatalf("团队删除清理了接收方历史: %+v %v", unchanged, err)
			}
		})
	}
}

func TestDeleteChannelWithUnmaterializedMainWork(t *testing.T) {
	fixture := newDeletionFixture(t)
	ctx := context.Background()
	team := models.Channel{ID: "team", Name: "Team", LeadWakerID: "lead"}
	if err := fixture.channels.Create(ctx, team, []models.ChannelMember{{ChannelID: team.ID, WakerID: team.LeadWakerID}}); err != nil {
		t.Fatal(err)
	}
	chats, err := chatservice.New(chatservice.Config{
		StorageDirectory: t.TempDir(), Projects: controllers.NewProjectController(fixture.db),
		QueryIndexes: chatservice.QueryIndexDependencies{Chats: controllers.NewChatController(fixture.db),
			DeletionIntents: controllers.NewChatDeletionIntentController(fixture.db), Transactions: fixture.service.transactions},
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.service.chats = chats
	store := controllers.NewMainConversationController(fixture.db)
	main := mainconversation.New(store, fixture.service.transactions, controllers.NewWakerController(fixture.db), fixture.channels)
	work, err := main.ReserveWork(ctx, "team", team.ID, team.LeadWakerID, "project:known")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := chats.GetChatSummary(ctx, work.WorkChatID); err == nil {
		t.Fatal("work Chat should not exist before its first successful start")
	}
	if err := fixture.service.DeleteChannel(ctx, team.ID); err != nil {
		t.Fatalf("delete team with empty reservation: %v", err)
	}
	if _, exists, err := store.FindWork(ctx, work.WorkChatID); err != nil || exists {
		t.Fatalf("reservation remained: %t %v", exists, err)
	}
	if _, err := fixture.channels.Get(ctx, team.ID); err == nil {
		t.Fatal("deleted team remained")
	}
}

func TestDeleteWakerWithIdleTeamMainWork(t *testing.T) {
	fixture := newDeletionFixture(t)
	ctx := t.Context()
	team := models.Channel{ID: "team", Name: "Team", LeadWakerID: "lead"}
	wakers := controllers.NewWakerController(fixture.db)
	for _, id := range []string{"lead", "member"} {
		if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	if err := fixture.channels.Create(ctx, team, []models.ChannelMember{
		{ChannelID: team.ID, WakerID: "lead"},
		{ChannelID: team.ID, WakerID: "member", Position: 1},
	}); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	chats, err := chatservice.New(chatservice.Config{
		StorageDirectory: root, Projects: controllers.NewProjectController(fixture.db),
		QueryIndexes: chatservice.QueryIndexDependencies{
			Chats:           controllers.NewChatController(fixture.db),
			DeletionIntents: controllers.NewChatDeletionIntentController(fixture.db),
			Transactions:    fixture.service.transactions,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(chats.Close)
	fixture.service.chats, fixture.service.wakers = chats, wakers
	store := controllers.NewMainConversationController(fixture.db)
	main := mainconversation.New(store, fixture.service.transactions, wakers, fixture.channels)
	work, err := main.ReserveWork(ctx, "team", team.ID, team.LeadWakerID, "managed")
	if err != nil {
		t.Fatal(err)
	}
	layout, err := chatstorage.NewLayout(root)
	if err != nil {
		t.Fatal(err)
	}
	dir, err := layout.AgentWorkspace(team.LeadWakerID)
	if err != nil {
		t.Fatal(err)
	}
	if err := workspace.EnsureAgentWorkspace(dir, team.LeadWakerID); err != nil {
		t.Fatal(err)
	}
	_, err = chats.CreateDormantChats(ctx, []chatservice.DormantChat{{Chat: models.Chat{
		ID: work.WorkChatID, WakerID: team.LeadWakerID, WorkspaceDirectory: dir,
		AdditionalWorkingDirectories: []string{dir}, HiddenFromWakerHistory: true,
	}}})
	if err != nil {
		t.Fatal(err)
	}
	deleteWaker := func(fail bool) error {
		return fixture.service.DetachWaker(ctx, team.LeadWakerID, func(ctx context.Context, relatedChatIDs []string, options chatservice.DeletionOptions, detach func(context.Context) error) error {
			return chats.DeleteWakerChats(ctx, team.LeadWakerID, relatedChatIDs,
				func(ids []string) (func() error, error) {
					if len(ids) != 1 || ids[0] != work.WorkChatID {
						t.Fatalf("expected the original work Chat in the partner deletion: %v", ids)
					}
					return nil, nil
				},
				func(tx context.Context) error {
					if err := detach(tx); err != nil {
						return err
					}
					if fail {
						return status_error.Conflict
					}
					return wakers.Delete(tx, team.LeadWakerID)
				}, options,
			)
		})
	}
	if err := fixture.db.Model(&models.Chat{}).Where("id = ?", work.WorkChatID).Update("active_execution_id", "active").Error; err != nil {
		t.Fatal(err)
	}
	if err := deleteWaker(false); !errors.Is(err, status_error.ChannelHasActiveWork) {
		t.Fatalf("an active main work Chat did not block implicit team deletion: %v", err)
	}
	if err := fixture.db.Model(&models.Chat{}).Where("id = ?", work.WorkChatID).Update("active_execution_id", "").Error; err != nil {
		t.Fatal(err)
	}
	if err := deleteWaker(true); !errors.Is(err, status_error.Conflict) {
		t.Fatalf("finalize error = %v", err)
	}
	if _, err := fixture.channels.Get(ctx, team.ID); err != nil {
		t.Fatalf("failed transaction removed a team: %v", err)
	}
	if _, err := chats.GetChatSummary(ctx, work.WorkChatID); err != nil {
		t.Fatalf("failed transaction removed the work Chat: %v", err)
	}
	if _, found, err := store.FindWork(ctx, work.WorkChatID); err != nil || !found {
		t.Fatalf("failed transaction removed the source binding: %t %v", found, err)
	}
	if err := deleteWaker(false); err != nil {
		t.Fatalf("idle lead deletion failed: %v", err)
	}
	if _, err := chats.GetChatSummary(ctx, work.WorkChatID); err == nil {
		t.Fatal("work Chat remained after its owner was deleted")
	}
	if _, err := fixture.channels.Get(ctx, team.ID); err == nil {
		t.Fatal("team remained after becoming too small")
	}
}

type dropTeamChatInitialProjection struct {
	// ChatController 保留真实查询与删除，只注入首投影故障。
	controllers.ChatController
	// id 标识首批投影失败的已接纳团队 Chat。
	id string
}

func (s dropTeamChatInitialProjection) Create(ctx context.Context, chat models.Chat) error {
	if chat.ID == s.id {
		return status_error.DatabaseError
	}
	return s.ChatController.Create(ctx, chat)
}

func TestDeleteChannelFindsAcceptedTeamChatWithoutInitialProjection(t *testing.T) {
	t.Run("whole team", func(t *testing.T) { assertDeleteUnprojectedTeamChat(t, false) })
	t.Run("partner cascade", func(t *testing.T) { assertDeleteUnprojectedTeamChat(t, true) })
}

func assertDeleteUnprojectedTeamChat(t *testing.T, cascade bool) {
	t.Helper()
	fixture := newDeletionFixture(t)
	ctx := t.Context()
	const teamID = "team"
	const chatID = "77111111111111111111111111111111"
	const executionID = "healthy-native-turn"
	wakers := controllers.NewWakerController(fixture.db)
	for _, id := range []string{"lead", "member"} {
		if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	fixture.service.wakers = wakers
	if err := fixture.channels.Create(ctx, models.Channel{ID: teamID, Name: "team", LeadWakerID: "lead"}, []models.ChannelMember{{ChannelID: teamID, WakerID: "lead"}, {ChannelID: teamID, WakerID: "member", Position: 1}}); err != nil {
		t.Fatal(err)
	}
	data := t.TempDir()
	var stops []string
	indexes := controllers.NewChatController(fixture.db)
	var chats chatservice.Module
	chats, err := chatservice.New(chatservice.Config{
		StorageDirectory: data, Projects: controllers.NewProjectController(fixture.db),
		QueryIndexes: chatservice.QueryIndexDependencies{Chats: dropTeamChatInitialProjection{ChatController: indexes, id: chatID}, Transactions: fixture.service.transactions, DeletionIntents: controllers.NewChatDeletionIntentController(fixture.db)},
		StopExecution: func(ctx context.Context, id string) error {
			stops = append(stops, id)
			terminal, err := chats.CommitTerminal(ctx, chatservice.TerminalFact{Execution: models.Execution{ID: executionID, ChatID: id}, Type: constants.ChatEventTypeExecutionCanceled, Status: constants.ExecutionStatusCanceled, Data: []byte(`{"status":"canceled"}`)})
			if err == nil {
				chats.PublishTerminal(terminal)
			}
			return err
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(chats.Close)
	fixture.service.chats = chats
	layout, err := chatstorage.NewLayout(data)
	if err != nil {
		t.Fatal(err)
	}
	dir, err := layout.AgentWorkspace("lead")
	if err != nil {
		t.Fatal(err)
	}
	if err := workspace.EnsureAgentWorkspace(dir, "lead"); err != nil {
		t.Fatal(err)
	}
	row := models.Chat{ID: chatID, TeamID: teamID, WakerID: "lead", WorkspaceDirectory: dir, AdditionalWorkingDirectories: []string{dir}, HiddenFromWakerHistory: true}
	created, _ := eventlog.MarshalData(eventlog.ChatCreatedData{TeamID: teamID, WakerID: "lead", WorkspaceDirectory: dir, AdditionalWorkingDirectories: []string{dir}, HiddenFromWakerHistory: true})
	accepted, err := chats.CommitAcceptedTurn(ctx, chatservice.StartedTurn{
		NewChat: true, Chat: row, Execution: models.Execution{ID: executionID, ChatID: chatID, RuntimeID: "codex", Status: constants.ExecutionStatusPending}, Facts: []eventlog.AppendInput{
			{Type: constants.ChatEventTypeCreated, Data: created},
			{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: executionID, Data: []byte(`{"runtimeId":"codex"}`)},
			{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: executionID},
		},
	})
	if err != nil || accepted.Execution.ID != executionID {
		t.Fatalf("authoritative acceptance failed: %+v %v", accepted, err)
	}
	if _, err := indexes.Get(ctx, chatID); !hasStatusErrorCode(err, status_error.ChatNotFound.Code()) {
		t.Fatalf("initial Chat projection should be missing: %v", err)
	}
	before, err := chats.ReadExecution(ctx, chatID, executionID)
	if err != nil || before.Status != constants.ExecutionStatusRunning {
		t.Fatalf("expected active authority: %+v %v", before, err)
	}
	if cascade {
		remove := func() error {
			return fixture.service.DetachWaker(ctx, "member", func(ctx context.Context, ids []string, options chatservice.DeletionOptions, finalize func(context.Context) error) error {
				return chats.DeleteWakerChats(ctx, "member", ids, func([]string) (func() error, error) { return nil, nil }, finalize, options)
			})
		}
		if err := remove(); !errors.Is(err, status_error.ChannelHasActiveWork) || len(stops) != 0 {
			t.Fatalf("伙伴级联应保留其他成员的活跃执行: %v %v", stops, err)
		}
		terminal, err := chats.CommitTerminal(ctx, chatservice.TerminalFact{Execution: models.Execution{ID: executionID, ChatID: chatID}, Type: constants.ChatEventTypeExecutionCanceled, Status: constants.ExecutionStatusCanceled, Data: []byte(`{"status":"canceled"}`)})
		if err != nil {
			t.Fatal(err)
		}
		chats.PublishTerminal(terminal)
		if err := remove(); err != nil {
			t.Fatalf("结算后伙伴级联删除失败: %v", err)
		}
	} else if err := fixture.service.DeleteChannel(ctx, teamID); err != nil {
		t.Fatalf("delete team with durable unprojected work: %v", err)
	}
	if _, err := fixture.channels.Get(ctx, teamID); !hasStatusErrorCode(err, status_error.ChannelNotFound.Code()) {
		t.Fatalf("expected actual team deletion, got: %v", err)
	}
	if _, err := chats.ReadExecution(ctx, chatID, executionID); !hasStatusErrorCode(err, status_error.ChatNotFound.Code()) || (!cascade && (len(stops) != 1 || stops[0] != chatID)) {
		t.Fatalf("team-owned Chat was not stopped and removed, stops=%v err=%v", stops, err)
	}
}

func TestDeleteChannelRechecksTeamChatCreatedDuringNativeCleanup(t *testing.T) {
	ctx := t.Context()
	fixture := newDeletionFixture(t)
	const teamID, owner = "team", "lead"
	const original, late = "79111111111111111111111111111111", "79222222222222222222222222222222"
	if err := fixture.channels.Create(ctx, models.Channel{ID: teamID, Name: "团队", LeadWakerID: owner}, []models.ChannelMember{{ChannelID: teamID, WakerID: owner}}); err != nil {
		t.Fatal(err)
	}
	data := t.TempDir()
	layout, err := chatstorage.NewLayout(data)
	if err != nil {
		t.Fatal(err)
	}
	dir, err := layout.AgentWorkspace(owner)
	if err != nil {
		t.Fatal(err)
	}
	if err := workspace.EnsureAgentWorkspace(dir, owner); err != nil {
		t.Fatal(err)
	}
	makeChat := func(id string) []chatservice.DormantChat {
		return []chatservice.DormantChat{{Chat: models.Chat{ID: id, WakerID: owner, TeamID: teamID, WorkspaceDirectory: dir, AdditionalWorkingDirectories: []string{dir}}}}
	}
	createdLate := false
	var chats chatservice.Module
	chats, err = chatservice.New(chatservice.Config{StorageDirectory: data, Projects: controllers.NewProjectController(fixture.db),
		QueryIndexes: chatservice.QueryIndexDependencies{Chats: controllers.NewChatController(fixture.db), Transactions: fixture.service.transactions, DeletionIntents: controllers.NewChatDeletionIntentController(fixture.db)},
		CloseNativeThread: func(_ context.Context, id string) error {
			if createdLate || id != original {
				return nil
			}
			waiting, cancel := context.WithTimeout(ctx, time.Second)
			defer cancel()
			locked, release, err := teamwork.Acquire(waiting, teamID)
			if err != nil {
				return err
			}
			defer release()
			createdLate = true
			_, err = chats.CreateDormantChats(locked, makeChat(late))
			return err
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(chats.Close)
	fixture.service.chats = chats
	if _, err := chats.CreateDormantChats(ctx, makeChat(original)); err != nil {
		t.Fatal(err)
	}
	if err := fixture.service.DeleteChannel(ctx, teamID); !errors.Is(err, status_error.Conflict) {
		t.Fatalf("准备后新建 Chat 应使原计划回滚: %v", err)
	}
	for _, id := range []string{original, late} {
		if _, err := chats.GetChatSummary(ctx, id); err != nil {
			t.Fatalf("回滚后会话无法打开 %s: %v", id, err)
		}
	}
	if err := fixture.service.DeleteChannel(ctx, teamID); err != nil {
		t.Fatalf("重新计划应能删除两个会话: %v", err)
	}
}

func TestDeleteChannelAllowsExactSettlementAfterRetentionOfTransfer(t *testing.T) {
	fixture := newDeletionFixture(t)
	ctx := t.Context()
	const teamID = "team"
	const recipient = "recipient"
	const chatID = "78111111111111111111111111111111"
	const executionID = "settled-transfer"
	if err := fixture.channels.Create(ctx, models.Channel{ID: teamID, Name: "team", LeadWakerID: "lead"}, []models.ChannelMember{{ChannelID: teamID, WakerID: "lead"}, {ChannelID: teamID, WakerID: "member", Position: 1}}); err != nil {
		t.Fatal(err)
	}
	data := t.TempDir()
	indexes := controllers.NewChatController(fixture.db)
	chats, err := chatservice.New(chatservice.Config{StorageDirectory: data, Projects: controllers.NewProjectController(fixture.db), QueryIndexes: chatservice.QueryIndexDependencies{Chats: indexes, Transactions: fixture.service.transactions, DeletionIntents: controllers.NewChatDeletionIntentController(fixture.db)}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(chats.Close)
	fixture.service.chats = chats
	layout, err := chatstorage.NewLayout(data)
	if err != nil {
		t.Fatal(err)
	}
	dir, err := layout.AgentWorkspace(recipient)
	if err != nil {
		t.Fatal(err)
	}
	if err := workspace.EnsureAgentWorkspace(dir, recipient); err != nil {
		t.Fatal(err)
	}
	conv := controllers.NewMainConversationController(fixture.db)
	origin, err := conv.Ensure(ctx, "team", teamID)
	if err != nil {
		t.Fatal(err)
	}
	worker, err := conv.Ensure(ctx, "waker", recipient)
	if err != nil {
		t.Fatal(err)
	}
	if err := fixture.db.Create(&models.MainConversationWork{ConversationID: worker.ID, WorkChatID: chatID, WakerID: recipient, ScopeKey: models.MainConversationRoutedScopePrefix + "test"}).Error; err != nil {
		t.Fatal(err)
	}
	row := models.Chat{ID: chatID, WakerID: recipient, WorkspaceDirectory: dir, AdditionalWorkingDirectories: []string{dir}, HiddenFromWakerHistory: true}
	created, _ := eventlog.MarshalData(eventlog.ChatCreatedData{WakerID: recipient, WorkspaceDirectory: dir, AdditionalWorkingDirectories: []string{dir}, HiddenFromWakerHistory: true})
	execution := models.Execution{ID: executionID, ChatID: chatID, RuntimeID: "codex", Status: constants.ExecutionStatusPending}
	if _, err := chats.CommitAcceptedTurn(ctx, chatservice.StartedTurn{NewChat: true, Chat: row, Execution: execution, Facts: []eventlog.AppendInput{
		{Type: constants.ChatEventTypeCreated, Data: created}, {Type: constants.ChatEventTypeExecutionCreated, ExecutionID: executionID, Data: []byte(`{"runtimeId":"codex"}`)},
		{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: executionID},
	}}); err != nil {
		t.Fatal(err)
	}
	if _, err := chats.CommitTerminal(ctx, chatservice.TerminalFact{Execution: execution, Type: constants.ChatEventTypeExecutionCompleted, Status: constants.ExecutionStatusCompleted, Data: []byte(`{"status":"completed"}`)}); err != nil {
		t.Fatal(err)
	}
	tickets := controllers.NewWorkTicketController(fixture.db)
	root := models.WorkTicket{ID: "transferred-ticket", WorkChatID: chatID, OriginKind: constants.WorkTicketOriginMain, OriginID: origin.ID, Status: constants.WorkTicketStatusCompleted, Transferred: true, Generation: 2, CurrentExecutionID: executionID}
	if err := tickets.CreateTicket(ctx, &root); err != nil {
		t.Fatal(err)
	}
	c, e := int64(10), int64(20)
	if err := tickets.CreateInput(ctx, models.WorkTicketInput{TicketID: root.ID, WorkChatID: chatID, Generation: root.Generation, ExecutionID: executionID, ConfirmedAt: &c, FinishedAt: &e}); err != nil {
		t.Fatal(err)
	}
	before, err := chats.GetChatSummary(ctx, chatID)
	if err != nil {
		t.Fatal(err)
	}
	candidate := controllers.ChatRetentionCandidate{ChatID: chatID, Sequence: before.Chat.LatestSequence, LastActivityAt: before.Chat.LastActivityAt}
	retained, err := chats.DeleteChatIfExpired(ctx, candidate, candidate.LastActivityAt+1000, func(context.Context, string) (bool, error) { return true, nil })
	if err != nil || !retained {
		t.Fatalf("fixture retention did not remove closed log: %t %v", retained, err)
	}
	existing, err := tickets.Ticket(ctx, root.ID)
	if err != nil || existing.ID == "" {
		t.Fatalf("expected retention preserves completed work ticket: %+v %v", existing, err)
	}
	if _, err := chats.ReadExecution(ctx, chatID, executionID); !hasStatusErrorCode(err, status_error.ChatNotFound.Code()) {
		t.Fatalf("expected unmaterialized authority after real retention: %v", err)
	}
	if err := fixture.service.DeleteChannel(ctx, teamID); err != nil {
		t.Fatalf("real retention made deleting the origin impossible despite exact settlement: %v", err)
	}
}
