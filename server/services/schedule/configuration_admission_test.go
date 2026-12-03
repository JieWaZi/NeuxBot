package schedule

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/aiaccount"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

// configurationAdmissionExecutions 替代原生派发及可变化的默认选择，持久接纳仍走真实调度服务。
type configurationAdmissionExecutions struct {
	// resolver 允许测试使用真实配置解析，同时替代原生派发。
	resolver Executions
	// defaults 表示当前智能体设置，不属于已接纳的机会。
	defaults execution.ExecutionConfiguration
	// cancel 使第一次派发在接纳结果未知时取消，保留机会供恢复。
	cancel context.CancelFunc
	// loseResponse 模拟初始执行写入后派发返回失败。
	loseResponse bool
	// intents 保存真正交给执行入口的输入配置。
	intents []execution.WorkIntent
	// states 保存已成功派发的首次执行权威收据。
	states map[string]chat.InitialExecutionState
}

// ResolveConfiguration 在首次接纳时解析默认值，已经解析的空值保持原生默认。
func (b *configurationAdmissionExecutions) ResolveConfiguration(ctx context.Context, value execution.ExecutionConfiguration) (execution.ExecutionConfiguration, error) {
	if b.resolver != nil {
		return b.resolver.ResolveConfiguration(ctx, value)
	}
	if !value.Resolved {
		if value.AccountID == "" {
			value.AccountID = b.defaults.AccountID
		}
		if value.Model == "" {
			value.Model = b.defaults.Model
		}
		if value.Reasoning == "" {
			value.Reasoning = b.defaults.Reasoning
		}
		if value.Fast == nil && b.defaults.Fast != nil {
			fast := *b.defaults.Fast
			value.Fast = &fast
		}
	}
	value.Resolved = true
	return value, nil
}

// ValidateConfiguration 复用同一解析规则，但不保存计划尚未接纳的默认值。
func (b *configurationAdmissionExecutions) ValidateConfiguration(ctx context.Context, value execution.ExecutionConfiguration) error {
	_, err := b.ResolveConfiguration(ctx, value)
	return err
}

// Start 保留可靠派发身份，第一次取消不伪造已接纳的原生收据。
func (b *configurationAdmissionExecutions) Start(_ context.Context, intent execution.WorkIntent) (execution.AcceptedExecution, error) {
	b.intents = append(b.intents, intent)
	if b.cancel != nil {
		b.cancel()
		b.cancel = nil
		return execution.AcceptedExecution{}, status_error.OperationCanceled
	}
	id := (requestidempotency.Identity{ID: intent.ClientRequestID}).ResourceID("chat", intent.Chat.Create.WakerID)
	accepted := execution.AcceptedExecution{
		Chat:      models.Chat{ID: id, WakerID: intent.Chat.Create.WakerID, TeamID: intent.Chat.Create.TeamID, ActiveExecutionID: intent.ExecutionID},
		Execution: models.Execution{ID: intent.ExecutionID, ChatID: id, AutomaticRunID: intent.AutomaticRunID, Status: constants.ExecutionStatusRunning},
	}
	b.states[id] = chat.InitialExecutionState{Chat: accepted.Chat, CreateRequestID: intent.ClientRequestID, InitialExecution: &accepted.Execution}
	if b.loseResponse {
		b.loseResponse = false
		return execution.AcceptedExecution{}, status_error.CreateRequestInProgress
	}
	return accepted, nil
}

// configurationAdmissionChats 只替代执行权威读取，任务和机会使用真实临时数据库。
type configurationAdmissionChats struct {
	// Chats 提供本测试不调用的聚合删除接口。
	Chats
	// executions 提供派发后已有的首次执行收据。
	executions *configurationAdmissionExecutions
}

// ReadInitialExecution 明确区分尚未派发与已接纳的机会。
func (b configurationAdmissionChats) ReadInitialExecution(_ context.Context, id string) (chat.InitialExecutionState, error) {
	if state, found := b.executions.states[id]; found {
		return state, nil
	}
	return chat.InitialExecutionState{}, status_error.ChatNotFound
}

// TestPendingRunKeepsAdmissionConfiguration 验证计划不提前固定默认，已创建机会恢复不重新继承当前设置。
func TestPendingRunKeepsAdmissionConfiguration(t *testing.T) {
	on, off := true, false
	for _, selection := range []struct {
		// name 说明模型与 Fast 的接纳选择。
		name string
		// nativeDefault 表示接纳时模型与强度使用原生默认。
		nativeDefault bool
		// fast 是接纳时默认 Fast；nil 表示原生默认。
		fast *bool
	}{
		{name: "默认关闭后开启", fast: &off},
		{name: "默认开启后关闭", nativeDefault: true, fast: &on},
		{name: "原生默认后配置开启", nativeDefault: true},
	} {
		t.Run(selection.name, func(t *testing.T) {
			nativeDefault := selection.nativeDefault
			db, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "schedule.db"), Migrate: true})
			if err != nil {
				t.Fatal(err)
			}
			sqlDB, err := db.DB.DB()
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = sqlDB.Close() })
			wakers := controllers.NewWakerController(db.DB)
			if err := wakers.Create(t.Context(), models.Waker{ID: "waker", Name: "test"}); err != nil {
				t.Fatal(err)
			}
			planFast := !nativeDefault
			boundary := &configurationAdmissionExecutions{defaults: execution.ExecutionConfiguration{AccountID: constants.AiAccountSystemID, Model: "plan-time-model", Reasoning: "low", Fast: &planFast}, states: map[string]chat.InitialExecutionState{}}
			service := New(Config{Tasks: controllers.NewAutomaticTaskController(db.DB), Transactions: controllers.NewTransactionController(dbhelper.NewGormTransactionManager(db.DB)), Wakers: wakers, Executions: boundary, Chats: configurationAdmissionChats{executions: boundary}})
			service.ctx = t.Context()
			saved, err := service.SaveConfiguration(t.Context(), "waker", "", 0, models.AutomaticTaskConfiguration{Name: "task", Instruction: "run", Trigger: constants.AutomaticTaskTriggerAPI, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelDefault, Enabled: true}, true)
			if err != nil {
				t.Fatal(err)
			}
			task, err := service.config.Tasks.Get(t.Context(), saved.TaskID)
			if err != nil {
				t.Fatal(err)
			}
			if task.Model != "" || task.Reasoning != "" || task.Fast != nil {
				t.Fatalf("plan prematurely froze runtime defaults: %+v", task.AutomaticTaskConfiguration)
			}
			fast := selection.fast
			boundary.defaults.Fast = fast
			model, reasoning := "admission-model", "high"
			if nativeDefault {
				model, reasoning = "", ""
			}
			boundary.defaults.Model, boundary.defaults.Reasoning = model, reasoning
			firstContext, cancel := context.WithCancel(t.Context())
			defer cancel()
			boundary.cancel = cancel
			command := AdmissionCommand{Task: task, Source: constants.AutomaticRunSourceManual, OccurrenceKey: "opportunity", RequestID: "request", Input: "保留 这段原文\nand the next line"}
			if _, err := service.Admit(firstContext, command); !errors.Is(err, status_error.OperationCanceled) {
				t.Fatalf("first dispatch did not leave a recoverable opportunity: %v", err)
			}
			pending, exists, err := service.config.Tasks.FindRun(t.Context(), task.ID, command.OccurrenceKey)
			if err != nil || !exists || pending.Admission != constants.AutomaticRunAdmissionPending || pending.Configuration.Model != model || pending.Configuration.Reasoning != reasoning || pending.Configuration.AccountID != constants.AiAccountSystemID || (pending.Configuration.Fast == nil) != (fast == nil) || fast != nil && *pending.Configuration.Fast != *fast {
				t.Fatalf("opportunity did not persist its effective configuration: %+v exists=%v error=%v", pending, exists, err)
			}
			boundary.defaults.Model, boundary.defaults.Reasoning = "later-model", "max"
			laterFast := true
			if fast != nil {
				laterFast = !*fast
			}
			boundary.defaults.Fast = &laterFast
			recovered := New(service.config)
			recovered.ctx = t.Context()
			if err := recovered.recover(t.Context()); err != nil {
				t.Fatal(err)
			}
			run, err := recovered.Admit(t.Context(), command)
			if err != nil {
				t.Fatal(err)
			}
			if run.ID != pending.ID || len(boundary.intents) != 2 {
				t.Fatalf("recovery changed opportunity identity: %+v intents=%d", run, len(boundary.intents))
			}
			for _, intent := range boundary.intents {
				if intent.Input.Content != "run\n\nAdditional requirements for this invocation:\n"+command.Input {
					t.Fatalf("unexpected automatic task instructions: %q", intent.Input.Content)
				}
				if !intent.Options.ConfigurationResolved || intent.Options.Model != model || intent.Options.Reasoning != reasoning || intent.Options.AccountID != constants.AiAccountSystemID || (intent.Options.Fast == nil) != (fast == nil) || fast != nil && *intent.Options.Fast != *fast {
					t.Fatalf("pending dispatch re-inherited runtime defaults: %+v", intent.Options)
				}
			}
		})
	}
}

func TestOneShotTeamScheduleRecoversAcceptedStandardChat(t *testing.T) {
	ctx := t.Context()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "team-admission.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	wakers := controllers.NewWakerController(database.DB)
	for _, id := range []string{"lead", "member"} {
		if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	channels := controllers.NewChannelController(database.DB)
	if err := channels.Create(ctx, models.Channel{ID: "team", LeadWakerID: "lead", Name: "排程团队"}, []models.ChannelMember{
		{ChannelID: "team", WakerID: "lead", RuntimeID: "codex", PermissionLevel: constants.PermissionLevelDefault},
		{ChannelID: "team", WakerID: "member", RuntimeID: "codex", PermissionLevel: constants.PermissionLevelDefault},
	}); err != nil {
		t.Fatal(err)
	}
	tasks := controllers.NewAutomaticTaskController(database.DB)
	state := &configurationAdmissionExecutions{states: map[string]chat.InitialExecutionState{}, loseResponse: true}
	now := time.Date(2026, time.November, 19, 10, 0, 0, 0, time.UTC)
	sut := New(Config{Tasks: tasks, Transactions: controllers.NewTransactionController(dbhelper.NewGormTransactionManager(database.DB)),
		Wakers: wakers, Executions: state, Chats: configurationAdmissionChats{executions: state}, Channels: channels,
		Now: func() time.Time { return now },
	})
	sut.ctx = ctx
	task := models.AutomaticTask{ID: util.New(), WakerID: "lead", NextRunAt: timePointer(now), AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{
		ChannelID: "team", Name: "调度首发", Instruction: "执行工作", Enabled: true, Trigger: constants.AutomaticTaskTriggerSchedule,
		Schedule: models.AutomaticTaskSchedule{Kind: constants.AutomaticScheduleKindOnce, Timezone: "UTC", OnceAt: now.Format(constants.AutomaticTaskLocalTimeLayout)},
	}}
	if err := tasks.Create(ctx, task); err != nil {
		t.Fatal(err)
	}
	if err := sut.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	saved, err := tasks.Get(ctx, task.ID)
	if err != nil || saved.ActiveRunID == "" || saved.NextRunAt != nil {
		t.Fatalf("第一个扫描应领取一次性机会并耗尽计划：%+v %v", saved, err)
	}
	accepted, err := tasks.GetRun(ctx, saved.ActiveRunID)
	if err != nil || accepted.Admission != constants.AutomaticRunAdmissionAccepted || accepted.ExecutionID == "" ||
		accepted.ChatID != candidateChatID(accepted) || accepted.ThreadID != "" || len(state.intents) != 1 {
		t.Fatalf("响应丢失后未恢复同一标准 Chat 的接纳：%+v %v", accepted, err)
	}
	finished := state.states[accepted.ChatID]
	finished.Chat.ActiveExecutionID = ""
	finished.InitialExecution.Status = constants.ExecutionStatusCompleted
	finished.InitialExecution.CompletedAt = timePointer(now.Add(time.Second))
	state.states[accepted.ChatID] = finished
	if err := sut.refreshSlot(ctx, saved); err != nil {
		t.Fatal(err)
	}
	saved, err = tasks.Get(ctx, task.ID)
	if err != nil || saved.ActiveRunID != "" || saved.NextRunAt != nil {
		t.Fatalf("原执行完成后未释放运行槽：%+v %v", saved, err)
	}
}

func TestPendingTeamRunFreezesOnlyItsExecutorAcrossRosterChanges(t *testing.T) {
	on, off := true, false
	for _, scenario := range []struct {
		// name 标识实际执行者的运行配置来源。
		name string
		// fast 是显式覆盖的加速选择。空值表示沿用团队已保存配置。
		fast *bool
	}{{"inherited", nil}, {"fast enabled", &on}, {"fast disabled", &off}} {
		t.Run(scenario.name, func(t *testing.T) {
			database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "team-admission.db"), Migrate: true})
			if err != nil {
				t.Fatal(err)
			}
			sqlDB, _ := database.DB.DB()
			t.Cleanup(func() { _ = sqlDB.Close() })
			ctx := t.Context()
			wakers := controllers.NewWakerController(database.DB)
			for _, id := range []string{"lead", "member", "extra"} {
				if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
					t.Fatal(err)
				}
			}
			accounts := controllers.NewAIAccountController(database.DB)
			oldAccountID, futureAccountID := util.New(), util.New()
			for _, id := range []string{oldAccountID, futureAccountID} {
				if err := accounts.Create(ctx, models.AIAccount{ID: id, RuntimeID: constants.RuntimeIDCodex, Name: id, AuthMode: constants.AccountAuthModeAPIKey,
					Endpoint:       models.AIAccountEndpoint{Protocol: constants.AccountProtocolOpenAIResponses, BaseURL: constants.AIAccountOpenAIURL},
					SelectedModels: []string{"plan-model", "admission-model", "future-model"}, DefaultModel: "plan-model"}, "test-key"); err != nil {
					t.Fatal(err)
				}
			}
			environments := controllers.NewRuntimeEnvironmentController(database.DB)
			environment := models.RuntimeEnvironment{ID: util.New(), RuntimeID: "codex", BaseRuntimeID: "codex", Enabled: true,
				DefaultAccountID: oldAccountID, DefaultModel: "plan-model", DefaultReasoning: "low"}
			if err := environments.Ensure(ctx, environment); err != nil {
				t.Fatal(err)
			}
			transactions := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(database.DB))
			projects := controllers.NewProjectController(database.DB)
			storage := t.TempDir()
			journal, err := chat.New(chat.Config{StorageDirectory: storage, Projects: projects,
				QueryIndexes: chat.QueryIndexDependencies{Chats: controllers.NewChatController(database.DB), Transactions: transactions, DeletionIntents: controllers.NewChatDeletionIntentController(database.DB)}})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(journal.Close)
			resolver, err := execution.New(execution.Config{Journal: journal, Threads: &agentapi.ThreadLifecycle{},
				ResolveAccount: func(_ context.Context, request agentapi.AccountRequest, _ string) (agentapi.AccountRequest, error) {
					return request, nil
				},
				Accounts: aiaccount.New(accounts), Wakers: wakers, Profiles: controllers.NewProfileDocumentController(database.DB), Projects: projects,
				RuntimeEnvironments: environments, StorageDirectory: storage,
				RuntimeSummaries: []agentapi.RuntimeSummary{{ID: "codex", BaseRuntimeID: "codex", InstructionFileName: "AGENTS.md"}}})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(resolver.Close)
			channels := controllers.NewChannelController(database.DB)
			team := models.Channel{ID: "team", Name: "已保存成员配置", LeadWakerID: "lead"}
			members := []models.ChannelMember{
				{ChannelID: team.ID, WakerID: "lead", RuntimeID: "codex", AccountID: constants.AiAccountSystemID, PermissionLevel: constants.PermissionLevelDefault},
				{ChannelID: team.ID, WakerID: "member", RuntimeID: "unavailable-runtime", PermissionLevel: constants.PermissionLevelDefault, Position: 1},
			}
			if err := channels.Create(ctx, team, members); err != nil {
				t.Fatal(err)
			}
			stateOwner := &configurationAdmissionExecutions{resolver: resolver, states: map[string]chat.InitialExecutionState{}}
			service := New(Config{Tasks: controllers.NewAutomaticTaskController(database.DB), Transactions: transactions, Wakers: wakers, Projects: projects,
				Executions: stateOwner, Chats: configurationAdmissionChats{executions: stateOwner}, Channels: channels})
			service.ctx = ctx
			overrides := []models.AutomaticTaskMemberConfiguration{{WakerID: "member", RuntimeID: "unavailable-runtime", PermissionLevel: constants.PermissionLevelDefault}}
			account, model, reasoning := constants.AiAccountSystemID, "", ""
			if scenario.fast != nil {
				overrides = append(overrides, models.AutomaticTaskMemberConfiguration{WakerID: "lead", RuntimeID: "codex", Fast: scenario.fast, PermissionLevel: constants.PermissionLevelDefault})
				account, model, reasoning = oldAccountID, "admission-model", "high"
			}
			saved, err := service.SaveConfiguration(ctx, "lead", "", 0, models.AutomaticTaskConfiguration{Name: "冻结团队机会", Instruction: "run", Trigger: constants.AutomaticTaskTriggerAPI,
				ChannelID: team.ID, Enabled: true, MemberConfigs: overrides}, true)
			if err != nil {
				t.Fatal(err)
			}
			task, err := service.config.Tasks.Get(ctx, saved.TaskID)
			if err != nil {
				t.Fatal(err)
			}
			if len(task.MemberConfigs) != len(overrides) || task.MemberConfigs[len(overrides)-1].AccountID != "" || task.MemberConfigs[len(overrides)-1].Model != "" {
				t.Fatalf("任务保存提前解析了未来机会覆盖: %+v", task.MemberConfigs)
			}
			environment.DefaultModel, environment.DefaultReasoning = "admission-model", "high"
			if err := environments.UpdateConfiguration(ctx, environment); err != nil {
				t.Fatal(err)
			}
			firstContext, cancel := context.WithCancel(ctx)
			defer cancel()
			stateOwner.cancel = cancel
			command := AdmissionCommand{Task: task, Source: constants.AutomaticRunSourceManual, OccurrenceKey: "team-opportunity", RequestID: "request"}
			if _, err := service.Admit(firstContext, command); !errors.Is(err, status_error.OperationCanceled) {
				t.Fatalf("首次派发没有保留可恢复机会: %v", err)
			}
			pending, exists, err := service.config.Tasks.FindRun(ctx, task.ID, command.OccurrenceKey)
			if err != nil || !exists || pending.WakerID != "lead" || len(pending.Configuration.MemberConfigs) != 0 {
				t.Fatalf("机会没有冻结唯一执行者: %+v exists=%v error=%v", pending, exists, err)
			}
			laterFast := scenario.fast == nil || !*scenario.fast
			environment.DefaultFast = &laterFast
			environment.DefaultAccountID, environment.DefaultModel, environment.DefaultReasoning = futureAccountID, "future-model", "max"
			if err := environments.UpdateConfiguration(ctx, environment); err != nil {
				t.Fatal(err)
			}
			members[0].Model, members[0].Reasoning = "future-native", "high"
			extra := members[1]
			extra.WakerID, extra.Position = "extra", 2
			if err := channels.Update(ctx, team, append(members, extra)); err != nil {
				t.Fatal(err)
			}
			recovered := New(service.config)
			recovered.ctx = ctx
			view, err := recovered.Admit(ctx, command)
			if err != nil || view.ID != pending.ID || len(stateOwner.intents) != 2 {
				t.Fatalf("恢复改变机会身份或失败: %+v calls=%d error=%v", view, len(stateOwner.intents), err)
			}
			for _, intent := range stateOwner.intents {
				if intent.Chat.Create == nil || intent.Chat.Create.WakerID != "lead" || intent.Chat.Create.TeamID != team.ID ||
					intent.ClientRequestID != pending.ID || intent.ExecutionID != pending.ExecutionID {
					t.Fatalf("派发改写了实际执行者或原机会身份: %+v", intent)
				}
				fast := intent.Options.Fast
				if !intent.Options.ConfigurationResolved || intent.Options.RuntimeID != "codex" || intent.Options.AccountID != account ||
					intent.Options.Model != model || intent.Options.Reasoning != reasoning || (fast == nil) != (scenario.fast == nil) ||
					(fast != nil && *fast != *scenario.fast) {
					t.Fatalf("恢复派发改写了冻结的原生选项: %+v", intent.Options)
				}
			}
		})
	}
}
