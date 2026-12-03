package im

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	protocol "github.com/JieWaZi/NeuxBot/server/internal/im"
	"github.com/JieWaZi/NeuxBot/server/internal/workspace"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"gorm.io/gorm"
)

func TestActiveConversationChangesKeepBindingSettingsAndLastSaveWins(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := t.Context()
	store := service.config.Store
	opened, err := store.Binding(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	firstLink := protocol.StableID("link", "first")
	for _, step := range []struct {
		// id 是收件的稳定身份。
		id string
		// content 是首条工作消息或切换命令。
		content string
		// activeLink 是路由后的活动会话身份。
		activeLink string
	}{
		{id: "first", content: "第一次工作", activeLink: firstLink},
		{id: "new", content: "/new"},
		{id: "use", content: "/use " + firstLink, activeLink: firstLink},
	} {
		input := models.IMInbox{ID: step.id, ConnectionID: "c", BindingID: "b", ExternalMessageID: step.id, Content: step.content, State: constants.IMInboxStatePending}
		if err := store.SaveInbox(ctx, input); err != nil {
			t.Fatal(err)
		}
		if _, err := service.route(ctx, input); err != nil {
			t.Fatal(err)
		}
		current, err := store.Binding(ctx, "b")
		if err != nil {
			t.Fatal(err)
		}
		if current.ActiveLinkID != step.activeLink || current.WakerID != opened.WakerID {
			t.Errorf("路由 %s 后对话或配置不正确: link=%q waker=%q", step.id, current.ActiveLinkID, current.WakerID)
		}
		if step.id == "first" {
			if _, err := createAdmissionChat(ctx, service.config.Chats, service.config.DataDirectory, "first-chat", opened.WakerID); err != nil {
				t.Fatal(err)
			}
			if err := store.UpdateLink(ctx, models.IMConversationLink{ID: firstLink, ChatID: "first-chat"}); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := service.WithBinding(ctx, "b", func(tx context.Context, current models.IMBinding) error {
		current.AllowWorkflowDelivery = false
		return store.SaveBinding(tx, current)
	}); err != nil {
		t.Fatalf("会话切换后应可保存配置: %v", err)
	}
	current, err := store.Binding(ctx, "b")
	if err != nil || current.ActiveLinkID != firstLink || current.AllowWorkflowDelivery {
		t.Fatalf("配置保存影响当前对话或没有提交: %+v %v", current, err)
	}
	if err := service.WithBinding(ctx, "b", func(tx context.Context, current models.IMBinding) error {
		current.Name = "最后保存"
		current.AllowWorkflowDelivery = opened.AllowWorkflowDelivery
		return store.SaveBinding(tx, current)
	}); err != nil {
		t.Fatalf("较早打开的配置应可直接保存: %v", err)
	}
	current, err = store.Binding(ctx, "b")
	if err != nil || current.Name != "最后保存" || !current.AllowWorkflowDelivery || current.ActiveLinkID != firstLink {
		t.Fatalf("最后保存的配置应生效并保留活动会话: %+v %v", current, err)
	}
}

func TestIMUseLeavesCurrentLinkWhenStandardChatIsMissing(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := t.Context()
	store := service.config.Store
	for _, link := range []models.IMConversationLink{
		{ID: "current-link", BindingID: "b", ChatID: "current-chat", Configuration: models.IMConversationConfiguration{WakerID: "waker"}},
		{ID: "deleted-link", BindingID: "b", ChatID: "deleted-chat", Configuration: models.IMConversationConfiguration{WakerID: "waker"}},
	} {
		if err := store.SaveLink(ctx, link); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := createAdmissionChat(ctx, service.config.Chats, service.config.DataDirectory, "current-chat", "waker"); err != nil {
		t.Fatal(err)
	}
	if err := service.SelectConversation(ctx, "b", "current-link"); err != nil {
		t.Fatal(err)
	}
	command := models.IMInbox{ID: "select-deleted", ConnectionID: "c", BindingID: "b", Content: "/use deleted-link", State: constants.IMInboxStatePending}
	if err := store.SaveInbox(ctx, command); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, command); err != nil {
		t.Fatal(err)
	}
	current, err := store.Binding(ctx, "b")
	if err != nil || current.ActiveLinkID != "current-link" {
		t.Fatalf("失效 Chat 替换了活动会话: %+v %v", current, err)
	}
	delivery, found, err := store.FindDelivery(ctx, "input:"+command.ID)
	if err != nil || !found || !strings.Contains(delivery.Content, "已停止接收消息") {
		t.Fatalf("切换未准确提示失效会话: %+v %v", delivery, err)
	}
}

func TestRoutingRechecksConversationSelectionAfterInspectingLink(t *testing.T) {
	service, db, _ := newIMFixture(t)
	ctx := t.Context()
	store := service.config.Store
	first := models.IMInbox{ID: "first", ConnectionID: "c", BindingID: "b", ExternalMessageID: "first", Content: "第一次工作", State: constants.IMInboxStatePending}
	if err := store.SaveInbox(ctx, first); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, first); err != nil {
		t.Fatal(err)
	}
	inspected, err := store.Binding(ctx, "b")
	if err != nil || inspected.ActiveLinkID == "" {
		t.Fatalf("首条消息未建立会话: %+v %v", inspected, err)
	}
	service.config.Store = &selectionChangeStore{IMController: store, onInspect: func() {
		if err := service.SelectConversation(ctx, "b", ""); err != nil {
			t.Fatal(err)
		}
	}}
	next := models.IMInbox{ID: "next", ConnectionID: "c", BindingID: "b", ExternalMessageID: "next", Content: "下一次工作", State: constants.IMInboxStatePending}
	if err := store.SaveInbox(ctx, next); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, next); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&next, "id = ?", next.ID).Error; err != nil || next.State != constants.IMInboxStatePending {
		t.Fatalf("检查会话期间的切换应保留待路由收件: %+v %v", next, err)
	}
	if _, err := service.route(ctx, next); err != nil {
		t.Fatal(err)
	}
	current, err := store.Binding(ctx, "b")
	if err != nil || current.ActiveLinkID != protocol.StableID("link", next.ID) {
		t.Fatalf("重新路由未采用新的对话选择: %+v %v", current, err)
	}
}

type selectionChangeStore struct {
	// IMController 提供真实的 SQLite 持久层。
	controllers.IMController
	// onInspect 在读出旧会话后触发一次选择变更。
	onInspect func()
}

func (s *selectionChangeStore) Link(ctx context.Context, id string) (models.IMConversationLink, error) {
	link, err := s.IMController.Link(ctx, id)
	if s.onInspect != nil {
		change := s.onInspect
		s.onInspect = nil
		change()
	}
	return link, err
}

func TestQueuedConversationKeepsAdmittedExecutionSelectionAndChecksCurrentAuthorization(t *testing.T) {
	for _, revoked := range []bool{false, true} {
		t.Run(map[bool]string{false: "edited_binding", true: "revoked_binding"}[revoked], func(t *testing.T) {
			service, db, _ := newIMFixture(t)
			attachConversationReaders(t, service, db)
			ctx := context.Background()
			executions := &missingConversationExecutions{chats: service.config.Chats, directory: service.config.DataDirectory}
			service.config.Executions = executions
			binding, err := service.config.Store.Binding(ctx, "b")
			if err != nil {
				t.Fatal(err)
			}
			binding.ProjectID = "admitted-project"
			binding.Options = models.IMExecutionOptions{RuntimeID: "codex", AccountID: "admitted-account", Model: "admitted-model", Reasoning: "high", PermissionLevel: constants.PermissionLevelDefault}
			if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
				t.Fatal(err)
			}
			input := models.IMInbox{ID: "admitted-input", BindingID: "b", ConnectionID: "c", Content: "按已接纳配置执行", State: constants.IMInboxStatePending}
			if err := service.config.Store.SaveInbox(ctx, input); err != nil {
				t.Fatal(err)
			}
			if _, err := service.route(ctx, input); err != nil {
				t.Fatal(err)
			}
			if err := db.First(&input, "id = ?", input.ID).Error; err != nil {
				t.Fatal(err)
			}
			binding, err = service.config.Store.Binding(ctx, "b")
			if err != nil {
				t.Fatal(err)
			}
			binding.WakerID, binding.ProjectID, binding.WorkingDirectory, binding.ActiveLinkID = "future-waker", "", "/future", ""
			binding.Options = models.IMExecutionOptions{RuntimeID: "claude", AccountID: "future-account", Model: "future-model", Reasoning: "low", PermissionLevel: constants.PermissionLevelFullAccess}
			if revoked {
				binding.State = constants.IMBindingStateRejected
			}
			if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
				t.Fatal(err)
			}
			err = service.accept(ctx, &input)
			if revoked {
				if !errors.Is(err, status_error.IMChatNotAuthorized) || len(executions.inputs) != 0 {
					t.Fatalf("撤权后仍接纳旧配置: inputs=%+v error=%v", executions.inputs, err)
				}
				return
			}
			if err != nil || len(executions.inputs) != 1 {
				t.Fatalf("已接纳工作未派发: inputs=%+v error=%v", executions.inputs, err)
			}
			intent := executions.inputs[0]
			if intent.Chat.Create == nil || intent.Chat.Create.WakerID != "waker" || intent.Chat.Create.ProjectID != "admitted-project" || intent.Chat.Create.WorkingDirectory != "" || intent.Options.RuntimeID != "codex" || intent.Options.AccountID != "admitted-account" || intent.Options.Model != "admitted-model" || intent.Options.Reasoning != "high" || intent.Options.PermissionLevel != constants.PermissionLevelDefault || !intent.Options.ConfigurationResolved || intent.ExecutionID != input.ExecutionID || intent.Input.SubmissionID != input.ID || intent.ClientRequestID != input.LinkID {
				t.Fatalf("配置编辑改变原工作选择或请求身份: %+v", intent)
			}
			// /use 选择原对话后，新消息仍使用该对话接纳时的执行选择。
			selectInput := models.IMInbox{ID: "select-original", BindingID: "b", ConnectionID: "c", Content: "/use " + input.LinkID, State: constants.IMInboxStatePending}
			if err := service.config.Store.SaveInbox(ctx, selectInput); err != nil {
				t.Fatal(err)
			}
			if _, err := service.route(ctx, selectInput); err != nil {
				t.Fatal(err)
			}
			next := models.IMInbox{ID: "continue-original", BindingID: "b", ConnectionID: "c", Content: "继续原对话", State: constants.IMInboxStatePending}
			if err := service.config.Store.SaveInbox(ctx, next); err != nil {
				t.Fatal(err)
			}
			if _, err := service.route(ctx, next); err != nil {
				t.Fatal(err)
			}
			if err := db.First(&next, "id = ?", next.ID).Error; err != nil {
				t.Fatal(err)
			}
			if err := service.accept(ctx, &next); err != nil {
				t.Fatal(err)
			}
			if len(executions.inputs) != 2 || executions.inputs[1].Chat.ChatID == "" || executions.inputs[1].Options.Model != "admitted-model" || executions.inputs[1].Options.AccountID != "admitted-account" || executions.inputs[1].Input.SubmissionID != next.ID || next.LinkID != input.LinkID {
				t.Fatalf("/use 未保留原对话选择与新输入身份: %+v", executions.inputs)
			}
		})
	}
}

// missingConversationExecutions 隔离 Runtime，但沿真实 Chat 查询边界验证续发目标。
type missingConversationExecutions struct {
	// Service 提供当前回归未调用的执行端口。
	execution.Service
	// chats 读取与 IM 共用临时数据库的权威会话。
	chats chat.Module
	// inputs 记录到达执行接纳边界的真实工作意图。
	inputs []execution.WorkIntent
	// directory 是替身建立可安全删除的受管 Chat 工作区时使用的数据根。
	directory string
}

func (e *missingConversationExecutions) Start(ctx context.Context, input execution.WorkIntent) (execution.AcceptedExecution, error) {
	e.inputs = append(e.inputs, input)
	if input.Chat.ChatID != "" {
		summary, err := e.chats.GetChatSummary(ctx, input.Chat.ChatID)
		if err != nil {
			return execution.AcceptedExecution{}, err
		}
		return execution.AcceptedExecution{Chat: summary.Chat, Execution: models.Execution{ID: input.ExecutionID}}, nil
	}
	created, err := createAdmissionChat(ctx, e.chats, e.directory, protocol.StableID("chat", input.ClientRequestID), input.Chat.Create.WakerID)
	if err != nil {
		return execution.AcceptedExecution{}, err
	}
	return execution.AcceptedExecution{Chat: created, Execution: models.Execution{ID: input.ExecutionID}}, nil
}

func createAdmissionChat(ctx context.Context, module chat.Module, root, id, wakerID string) (models.Chat, error) {
	layout, err := chatstorage.NewLayout(root)
	if err != nil {
		return models.Chat{}, err
	}
	directory, err := layout.AgentWorkspace(wakerID)
	if err != nil {
		return models.Chat{}, err
	}
	if err := workspace.EnsureAgentWorkspace(directory, wakerID); err != nil {
		return models.Chat{}, err
	}
	created, err := module.CreateDormantChats(ctx, []chat.DormantChat{{Chat: models.Chat{ID: id, WakerID: wakerID, WorkspaceDirectory: directory, AdditionalWorkingDirectories: []string{directory}}}})
	if err != nil {
		return models.Chat{}, err
	}
	return created[0], nil
}

func configureIMTeam(t *testing.T, service *Service, db *gorm.DB) {
	t.Helper()
	ctx := t.Context()
	service.config.Channels = controllers.NewChannelController(db)
	team := models.Channel{ID: "team", Name: "Team", LeadWakerID: "waker"}
	if err := service.config.Channels.Create(ctx, team, []models.ChannelMember{
		{ChannelID: team.ID, WakerID: team.LeadWakerID, RuntimeID: constants.RuntimeIDCodex, Model: "lead-model", PermissionLevel: constants.PermissionLevelDefault},
	}); err != nil {
		t.Fatal(err)
	}
}

func attachConversationReaders(t *testing.T, service *Service, db *gorm.DB) {
	t.Helper()
	module, err := chat.New(chat.Config{
		StorageDirectory:     service.config.DataDirectory,
		Projects:             controllers.NewProjectController(db),
		PreserveIMAdmissions: service.config.Store.PreserveInboxAdmissions,
		QueryIndexes: chat.QueryIndexDependencies{
			Chats:           controllers.NewChatController(db),
			Transactions:    service.config.Transactions,
			DeletionIntents: controllers.NewChatDeletionIntentController(db),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	service.config.Chats = module
	service.config.Threads = controllers.NewChannelThreadController(db)
	t.Cleanup(module.Close)
}

func TestIncomingMessageCreatesConversationWhenCurrentPartnerChatWasDeleted(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := context.Background()
	executions := &missingConversationExecutions{chats: service.config.Chats, directory: service.config.DataDirectory}
	service.config.Executions = executions
	binding, err := service.config.Store.Binding(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	previous := binding
	previous.Options.Model = "previous-model"
	binding.Options.Model = "current-model"
	binding.ActiveLinkID = "deleted-link"
	if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
		t.Fatal(err)
	}
	if err := service.config.Store.SaveLink(ctx, models.IMConversationLink{ID: "deleted-link", BindingID: "b", ChatID: protocol.StableID("chat", "deleted"), Title: "已删除对话", Configuration: models.IMConversationConfiguration{WakerID: previous.WakerID, ChannelID: previous.ChannelID, ProjectID: previous.ProjectID, WorkingDirectory: previous.WorkingDirectory, Options: previous.Options}}); err != nil {
		t.Fatal(err)
	}
	input := models.IMInbox{ID: "new-work", ConnectionID: "c", BindingID: "b", Content: "开始新的工作", State: constants.IMInboxStatePending}
	if err := service.config.Store.SaveInbox(ctx, input); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, input); err != nil {
		t.Fatalf("当前会话删除后新消息路由失败: %v", err)
	}
	if err := db.First(&input, "id = ?", input.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := service.accept(ctx, &input); err != nil {
		t.Fatalf("当前会话删除后新消息应新建对话，而非续发失效会话: %v", err)
	}
	if len(executions.inputs) != 1 || executions.inputs[0].Chat.Create == nil || executions.inputs[0].Chat.ChatID != "" {
		t.Fatalf("新消息未通过首次接纳: %+v", executions.inputs)
	}
	if executions.inputs[0].Options.Model != "current-model" || input.LinkID == "deleted-link" {
		t.Fatalf("新对话未冻结当前配置或覆盖了旧关联: %+v", executions.inputs[0])
	}
	current, err := service.config.Store.Link(ctx, input.LinkID)
	if err != nil {
		t.Fatal(err)
	}
	followup := models.IMInbox{ID: "followup-work", ConnectionID: "c", BindingID: "b", Content: "继续新工作", State: constants.IMInboxStatePending}
	if err := service.config.Store.SaveInbox(ctx, followup); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, followup); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&followup, "id = ?", followup.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := service.accept(ctx, &followup); err != nil {
		t.Fatal(err)
	}
	if len(executions.inputs) != 2 || executions.inputs[1].Chat.Create != nil || executions.inputs[1].Chat.ChatID != current.ChatID || followup.LinkID != current.ID {
		t.Fatalf("后续新消息未延续已经新建的当前对话: %+v", executions.inputs)
	}
}

func TestObsoleteTeamThreadCannotBeSelectedAndDoesNotBlockNewMessages(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := context.Background()
	configureIMTeam(t, service, db)
	executions := &missingConversationExecutions{chats: service.config.Chats, directory: service.config.DataDirectory}
	service.config.Executions = executions
	binding, err := service.config.Store.Binding(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	binding.WakerID = ""
	binding.ChannelID = "team"
	if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
		t.Fatal(err)
	}
	if err := service.config.Store.SaveLink(ctx, models.IMConversationLink{ID: "deleted-link", BindingID: "b", ChatID: "deleted-chat", ThreadID: "deleted-thread", Title: "已删除团队对话", Configuration: models.IMConversationConfiguration{WakerID: binding.WakerID, ChannelID: binding.ChannelID, ProjectID: binding.ProjectID, WorkingDirectory: binding.WorkingDirectory, Options: binding.Options}}); err != nil {
		t.Fatal(err)
	}
	if err := service.SelectConversation(ctx, binding.ID, "deleted-link"); !errors.Is(err, status_error.IMConfigurationInvalid) {
		t.Fatalf("桌面仍可选中旧团队线程: %v", err)
	}
	command := models.IMInbox{ID: "select-old-team", ConnectionID: "c", BindingID: "b", Content: "/use deleted-link", State: constants.IMInboxStatePending}
	if err := service.config.Store.SaveInbox(ctx, command); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, command); err != nil {
		t.Fatal(err)
	}
	delivery, found, err := service.config.Store.FindDelivery(ctx, "input:"+command.ID)
	if err != nil || !found || !strings.Contains(delivery.Content, "该对话已停止接收消息") {
		t.Fatalf("切换到旧线程未返回明确说明: %+v %v", delivery, err)
	}
	current, err := service.config.Store.Binding(ctx, binding.ID)
	if err != nil || current.ActiveLinkID != "" {
		t.Fatalf("拒绝的切换修改了活动会话: %+v %v", current, err)
	}
	if err := service.config.Store.SetBindingActiveLink(ctx, binding.ID, "deleted-link"); err != nil {
		t.Fatal(err)
	}
	input := models.IMInbox{ID: "new-team-work", ConnectionID: "c", BindingID: "b", Content: "开始新的团队工作", State: constants.IMInboxStatePending}
	if err := service.config.Store.SaveInbox(ctx, input); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, input); err != nil {
		t.Fatalf("当前团队对话删除后新消息路由失败: %v", err)
	}
	if err := db.First(&input, "id = ?", input.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := service.accept(ctx, &input); err != nil {
		t.Fatalf("当前团队对话删除后新消息应新建对话，而非续发失效线程: %v", err)
	}
	if len(executions.inputs) != 1 || executions.inputs[0].Chat.Create == nil || executions.inputs[0].Chat.Create.TeamID != "team" || input.LinkID == "deleted-link" {
		t.Fatalf("新消息未进入标准团队会话: %+v", executions.inputs)
	}
	link, err := service.config.Store.Link(ctx, input.LinkID)
	if err != nil || link.ThreadID != "" || link.ChatID == "" {
		t.Fatalf("新会话没有写入标准 Chat 关联: %+v %v", link, err)
	}
}

func TestIMMessagesSwitchToCurrentLeadWhenFrozenActorLosesTeamAccess(t *testing.T) {
	for _, stage := range []string{"before_routing", "after_routing"} {
		t.Run(stage, func(t *testing.T) {
			service, db, _ := newIMFixture(t)
			attachConversationReaders(t, service, db)
			configureIMTeam(t, service, db)
			ctx := t.Context()
			executions := &missingConversationExecutions{chats: service.config.Chats, directory: service.config.DataDirectory}
			service.config.Executions = executions
			binding, err := service.config.Store.Binding(ctx, "b")
			if err != nil {
				t.Fatal(err)
			}
			binding.ChannelID, binding.WakerID, binding.ActiveLinkID = "team", "", "original-link"
			if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
				t.Fatal(err)
			}
			if _, err := createAdmissionChat(ctx, service.config.Chats, service.config.DataDirectory, "original-chat", "waker"); err != nil {
				t.Fatal(err)
			}
			oldLink := models.IMConversationLink{ID: binding.ActiveLinkID, BindingID: binding.ID, ChatID: "original-chat",
				Configuration: models.IMConversationConfiguration{ChannelID: binding.ChannelID, WakerID: "waker"}}
			if err := service.config.Store.SaveLink(ctx, oldLink); err != nil {
				t.Fatal(err)
			}
			changeLead := func() {
				t.Helper()
				if err := service.config.Channels.Update(ctx, models.Channel{ID: binding.ChannelID, LeadWakerID: "new-lead", Name: "Team"}, []models.ChannelMember{
					{ChannelID: binding.ChannelID, WakerID: "new-lead", RuntimeID: constants.RuntimeIDCodex, Model: "new-lead-model", PermissionLevel: constants.PermissionLevelDefault},
				}); err != nil {
					t.Fatal(err)
				}
				if err := service.SelectConversation(ctx, binding.ID, oldLink.ID); !errors.Is(err, status_error.IMConfigurationInvalid) {
					t.Fatalf("冻结伙伴退出后仍可选择其对话: %v", err)
				}
			}
			if stage == "before_routing" {
				changeLead()
			}
			input := models.IMInbox{ID: "work-after-removal", BindingID: binding.ID, ConnectionID: "c", Content: "继续团队沟通", State: constants.IMInboxStatePending}
			if err := service.config.Store.SaveInbox(ctx, input); err != nil {
				t.Fatal(err)
			}
			if _, err := service.route(ctx, input); err != nil {
				t.Fatal(err)
			}
			if err := db.First(&input, "id = ?", input.ID).Error; err != nil {
				t.Fatal(err)
			}
			if stage == "after_routing" {
				if input.LinkID != oldLink.ID {
					t.Fatalf("权限正常时应走原关联: %+v", input)
				}
				changeLead()
			}
			if err := service.accept(ctx, &input); err != nil {
				t.Fatal(err)
			}
			if len(executions.inputs) != 1 {
				t.Fatalf("预期本次输入只接纳一次: %+v", executions.inputs)
			}
			intent := executions.inputs[0]
			if intent.Chat.Create == nil || intent.Chat.Create.WakerID != "new-lead" || intent.Chat.Create.TeamID != binding.ChannelID ||
				intent.Options.Model != "new-lead-model" || intent.Input.SubmissionID != input.ID {
				t.Fatalf("新输入未交给当前负责人: %+v", intent)
			}
			current, err := service.config.Store.Binding(ctx, binding.ID)
			if err != nil || current.ActiveLinkID == oldLink.ID || current.ActiveLinkID != input.LinkID {
				t.Fatalf("活动关联未切到新对话: %+v %v", current, err)
			}
		})
	}
}

func TestIMTeamWorkspaceProjectFollowsAnAuthorizedLeaderChange(t *testing.T) {
	for _, afterRouting := range []bool{false, true} {
		name := "before_routing"
		if afterRouting {
			name = "after_routing"
		}
		t.Run(name, func(t *testing.T) {
			service, db, _ := newIMFixture(t)
			attachConversationReaders(t, service, db)
			configureIMTeam(t, service, db)
			ctx := t.Context()
			store := service.config.Store
			executions := &missingConversationExecutions{chats: service.config.Chats, directory: service.config.DataDirectory}
			service.config.Executions = executions
			if err := service.config.Projects.Create(ctx, models.Project{ID: "old-project", Name: "旧项目"}); err != nil {
				t.Fatal(err)
			}
			binding, err := store.Binding(ctx, "b")
			if err != nil {
				t.Fatal(err)
			}
			binding.ChannelID, binding.WakerID, binding.ProjectID, binding.ActiveLinkID = "team", "", "old-project", "old-link"
			if err := store.SaveBinding(ctx, binding); err != nil {
				t.Fatal(err)
			}
			old := models.IMConversationLink{ID: binding.ActiveLinkID, BindingID: binding.ID, ChatID: "old-chat",
				Configuration: models.IMConversationConfiguration{ChannelID: binding.ChannelID, WakerID: "waker", ProjectID: binding.ProjectID}}
			if err := store.SaveLink(ctx, old); err != nil {
				t.Fatal(err)
			}
			if _, err := createAdmissionChat(ctx, service.config.Chats, service.config.DataDirectory, old.ChatID, "waker"); err != nil {
				t.Fatal(err)
			}
			changeLead := func() {
				t.Helper()
				if err := service.config.Channels.Update(ctx, models.Channel{ID: "team", Name: "Team", LeadWakerID: "new-lead"}, []models.ChannelMember{
					{ChannelID: "team", WakerID: "new-lead", RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelDefault},
				}); err != nil {
					t.Fatal(err)
				}
			}
			route := func(id, message string) models.IMInbox {
				t.Helper()
				input := models.IMInbox{ID: id, BindingID: binding.ID, ConnectionID: "c", Content: message, State: constants.IMInboxStatePending}
				if err := store.SaveInbox(ctx, input); err != nil {
					t.Fatal(err)
				}
				if _, err := service.route(ctx, input); err != nil {
					t.Fatal(err)
				}
				if err := db.First(&input, "id = ?", input.ID).Error; err != nil {
					t.Fatal(err)
				}
				return input
			}
			if !afterRouting {
				changeLead()
			}
			input := route("project-work", "继续项目工作")
			if input.State != constants.IMInboxStateRouted {
				t.Fatalf("工作区项目未进入路由: %+v", input)
			}
			if afterRouting {
				if input.LinkID != old.ID {
					t.Fatalf("原执行伙伴仍有权时未保留原会话: %+v", input)
				}
				changeLead()
			}
			if err := service.accept(ctx, &input); err != nil {
				t.Fatal(err)
			}
			if len(executions.inputs) != 1 {
				t.Fatalf("项目输入接纳次数 = %d", len(executions.inputs))
			}
			work := executions.inputs[0].Chat.Create
			if work == nil || work.WakerID != "new-lead" || work.TeamID != "team" || work.ProjectID != binding.ProjectID || work.WorkingDirectory != "" {
				t.Fatalf("新负责人未使用同一个工作区项目开启独立会话: %+v", work)
			}
			current, err := store.Binding(ctx, binding.ID)
			if err != nil || current.ActiveLinkID == old.ID || current.ProjectID != binding.ProjectID {
				t.Fatalf("新会话未保留项目配置或仍使用旧关联: %+v %v", current, err)
			}
		})
	}
}

func TestQueuedMessageKeepsFrozenConfigurationAfterConversationDeletionAndNewSelection(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := context.Background()
	chatID := protocol.StableID("chat", "previous")
	if _, err := createAdmissionChat(ctx, service.config.Chats, service.config.DataDirectory, chatID, "waker"); err != nil {
		t.Fatal(err)
	}
	binding, err := service.config.Store.Binding(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	binding.Options.Model = "frozen-model"
	binding.ActiveLinkID = "previous-link"
	if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
		t.Fatal(err)
	}
	previous := models.IMConversationLink{ID: "previous-link", BindingID: "b", ChatID: chatID, Configuration: models.IMConversationConfiguration{WakerID: binding.WakerID, ChannelID: binding.ChannelID, ProjectID: binding.ProjectID, WorkingDirectory: binding.WorkingDirectory, Options: binding.Options}, EventCursor: 17, PendingReportIDs: []string{"already-observed-report"}}
	if err := service.config.Store.SaveLink(ctx, previous); err != nil {
		t.Fatal(err)
	}
	input := models.IMInbox{ID: "queued-work", ConnectionID: "c", BindingID: "b", Content: "已排队的新输入", State: constants.IMInboxStatePending}
	if err := service.config.Store.SaveInbox(ctx, input); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, input); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&input, "id = ?", input.ID).Error; err != nil {
		t.Fatal(err)
	}
	if err := service.config.Chats.DeleteChat(ctx, chatID); err != nil {
		t.Fatal(err)
	}
	if err := service.SelectConversation(ctx, "b", ""); err != nil {
		t.Fatal(err)
	}
	binding, err = service.config.Store.Binding(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	binding.Options.Model = "future-model"
	if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
		t.Fatal(err)
	}
	executions := &missingConversationExecutions{chats: service.config.Chats, directory: service.config.DataDirectory}
	service.config.Executions = executions
	if err := service.accept(ctx, &input); err != nil {
		t.Fatalf("接纳前失效的排队输入未建立独立对话: %v", err)
	}
	if len(executions.inputs) != 1 || executions.inputs[0].Chat.Create == nil || executions.inputs[0].Options.Model != "frozen-model" || executions.inputs[0].Input.SubmissionID != input.ID {
		t.Fatalf("排队工作丢失原冻结配置或输入身份: %+v", executions.inputs)
	}
	actual, err := service.config.Store.Binding(ctx, "b")
	if err != nil || actual.ActiveLinkID != "" {
		t.Fatalf("原排队输入覆盖了用户准备的新对话: %+v %v", actual, err)
	}
	var retained models.IMConversationLink
	err = db.Where("id = ?", previous.ID).First(&retained).Error
	if err != nil || retained.ChatID != chatID || retained.EventCursor != previous.EventCursor || len(retained.PendingReportIDs) != 1 {
		t.Fatalf("失效原关联的历史或投递游标被覆盖: %+v %v", retained, err)
	}
}

func TestConversationDatabaseFailureDoesNotCreateReplacement(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := context.Background()
	binding, err := service.config.Store.Binding(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	binding.ActiveLinkID = "existing-link"
	if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
		t.Fatal(err)
	}
	if err := service.config.Store.SaveLink(ctx, models.IMConversationLink{ID: "existing-link", BindingID: "b", ChatID: "actual-chat", Configuration: models.IMConversationConfiguration{WakerID: binding.WakerID, ChannelID: binding.ChannelID, ProjectID: binding.ProjectID, WorkingDirectory: binding.WorkingDirectory, Options: binding.Options}}); err != nil {
		t.Fatal(err)
	}
	failQueries := true
	if err := db.Callback().Query().Before("gorm:query").Register("im_test_chat_query_failure", func(tx *gorm.DB) {
		if failQueries && tx.Statement.Table == "im_conversation_links" {
			_ = tx.AddError(io.ErrUnexpectedEOF)
		}
	}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove("im_test_chat_query_failure") })
	input := models.IMInbox{ID: "new-work", ConnectionID: "c", BindingID: "b", Content: "新的输入", State: constants.IMInboxStatePending}
	if err := service.config.Store.SaveInbox(ctx, input); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, input); !hasCode(err, status_error.DatabaseError) {
		t.Fatalf("数据库故障被当作会话删除或被忽略: %v", err)
	}
	failQueries = false
	links, err := service.config.Store.Links(ctx, "b")
	if err != nil || len(links) != 1 {
		t.Fatalf("数据库查询失败仍建立了新对话: %+v %v", links, err)
	}
	actual, err := service.config.Store.Binding(ctx, "b")
	if err != nil || actual.ActiveLinkID != binding.ActiveLinkID {
		t.Fatalf("数据库查询失败改变了当前指针: %+v %v", actual, err)
	}
}

func TestExistingConversationWithMissingQueryIndexIsNotReplaced(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := context.Background()
	chatID := protocol.StableID("chat", "existing-authority")
	if _, err := createAdmissionChat(ctx, service.config.Chats, service.config.DataDirectory, chatID, "waker"); err != nil {
		t.Fatal(err)
	}
	binding, err := service.config.Store.Binding(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	binding.ActiveLinkID = "existing-link"
	if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
		t.Fatal(err)
	}
	if err := service.config.Store.SaveLink(ctx, models.IMConversationLink{ID: "existing-link", BindingID: "b", ChatID: chatID, Configuration: models.IMConversationConfiguration{WakerID: binding.WakerID, ChannelID: binding.ChannelID, ProjectID: binding.ProjectID, WorkingDirectory: binding.WorkingDirectory, Options: binding.Options}}); err != nil {
		t.Fatal(err)
	}
	if err := db.Where("id = ?", chatID).Delete(&models.Chat{}).Error; err != nil {
		t.Fatal(err)
	}
	input := models.IMInbox{ID: "next-input", ConnectionID: "c", BindingID: "b", Content: "继续真实存在的对话", State: constants.IMInboxStatePending}
	if err := service.config.Store.SaveInbox(ctx, input); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, input); err != nil {
		t.Fatalf("可重建查询索引缺失阻止了正常路由: %v", err)
	}
	if err := db.First(&input, "id = ?", input.ID).Error; err != nil || input.LinkID != binding.ActiveLinkID {
		t.Fatalf("仍存在的权威会话被当作删除而新建: %+v %v", input, err)
	}
	links, err := service.config.Store.Links(ctx, "b")
	if err != nil || len(links) != 1 {
		t.Fatalf("投影缺失产生额外 IM 对话关联: %+v %v", links, err)
	}
}

func TestQuotingDeletedConversationStartsOnlyTheNewInput(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := context.Background()
	binding, err := service.config.Store.Binding(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	if err := service.config.Store.SaveLink(ctx, models.IMConversationLink{ID: "deleted-link", BindingID: "b", ChatID: protocol.StableID("chat", "deleted"), Configuration: models.IMConversationConfiguration{WakerID: binding.WakerID, ChannelID: binding.ChannelID, ProjectID: binding.ProjectID, WorkingDirectory: binding.WorkingDirectory, Options: binding.Options}}); err != nil {
		t.Fatal(err)
	}
	previous := models.IMInbox{ID: "completed-work", ConnectionID: "c", BindingID: "b", ExternalMessageID: "quoted-message", Content: "之前已完成的工作", LinkID: "deleted-link", ExecutionID: "completed-execution", State: constants.IMInboxStateProcessed}
	if err := service.config.Store.SaveInbox(ctx, previous); err != nil {
		t.Fatal(err)
	}
	input := models.IMInbox{ID: "quoted-new-work", ConnectionID: "c", BindingID: "b", QuoteMessageID: "quoted-message", Content: "这是新的要求", State: constants.IMInboxStatePending}
	if err := service.config.Store.SaveInbox(ctx, input); err != nil {
		t.Fatal(err)
	}
	if _, err := service.route(ctx, input); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&input, "id = ?", input.ID).Error; err != nil {
		t.Fatal(err)
	}
	executions := &missingConversationExecutions{chats: service.config.Chats, directory: service.config.DataDirectory}
	service.config.Executions = executions
	if err := service.accept(ctx, &input); err != nil {
		t.Fatalf("引用已删会话未能新建独立对话: %v", err)
	}
	if len(executions.inputs) != 1 || executions.inputs[0].Input.Content != input.Content || executions.inputs[0].Input.SubmissionID != input.ID || executions.inputs[0].Chat.Create == nil {
		t.Fatalf("引用删除会话重放了旧工作或未创建独立对话: %+v", executions.inputs)
	}
	retained := models.IMInbox{}
	if err := db.First(&retained, "id = ?", previous.ID).Error; err != nil || retained.State != previous.State || retained.ExecutionID != previous.ExecutionID || retained.LinkID != previous.LinkID {
		t.Fatalf("旧工作被重新排队或改写: %+v %v", retained, err)
	}
}

func TestDuplicateReceivedMessageDoesNotReplayAcceptedWorkAfterDeletion(t *testing.T) {
	service, db, _ := newIMFixture(t)
	attachConversationReaders(t, service, db)
	ctx := context.Background()
	connection, err := service.config.Store.Connection(ctx, "c")
	if err != nil {
		t.Fatal(err)
	}
	message := protocol.Message{ID: "external-message", ChatID: "another-user", SenderID: "owner", Kind: constants.IMChatKindDirect, Content: "只执行一次"}
	if err := service.Receive(ctx, connection, []protocol.Message{message}, "first-cursor"); err != nil {
		t.Fatal(err)
	}
	bindingID := protocol.StableID("binding", connection.ID, message.ChatID)
	binding, err := service.config.Store.Binding(ctx, bindingID)
	if err != nil {
		t.Fatal(err)
	}
	binding.State = constants.IMBindingStateApproved
	binding.WakerID = "waker"
	if err := service.config.Store.SaveBinding(ctx, binding); err != nil {
		t.Fatal(err)
	}
	inputs, err := service.config.Store.Inbox(ctx, constants.IMInboxStatePending, 20)
	if err != nil || len(inputs) != 1 {
		t.Fatalf("首次消息未正常进入待路由状态: %+v %v", inputs, err)
	}
	if _, err := service.route(ctx, inputs[0]); err != nil {
		t.Fatal(err)
	}
	inputs, err = service.config.Store.Inbox(ctx, constants.IMInboxStateRouted, 20)
	if err != nil || len(inputs) != 1 {
		t.Fatalf("首次消息未正常冻结路由: %+v %v", inputs, err)
	}
	executions := &missingConversationExecutions{chats: service.config.Chats, directory: service.config.DataDirectory}
	service.config.Executions = executions
	if err := service.accept(ctx, &inputs[0]); err != nil {
		t.Fatal(err)
	}
	link, err := service.config.Store.Link(ctx, inputs[0].LinkID)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.config.Chats.DeleteChat(ctx, link.ChatID); err != nil {
		t.Fatal(err)
	}
	if err := service.Receive(ctx, connection, []protocol.Message{message}, "repeated-cursor"); err != nil {
		t.Fatal(err)
	}
	for _, state := range []constants.IMInboxState{constants.IMInboxStatePending, constants.IMInboxStateRouted} {
		work, err := service.config.Store.Inbox(ctx, state, 20)
		if err != nil || len(work) != 0 {
			t.Fatalf("删除会话后重复平台消息重新进入执行队列: %+v %v", work, err)
		}
	}
	accepted, err := service.config.Store.Inbox(ctx, constants.IMInboxStateAccepted, 20)
	if err != nil || len(accepted) != 1 || len(executions.inputs) != 1 {
		t.Fatalf("原接纳事实丢失或重复工作: %+v %v", accepted, err)
	}
}
