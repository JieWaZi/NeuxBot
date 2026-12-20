package execution

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
)

// ForkChat 由 Chat 所有者管理操作身份、发布和对账，Thread 执行真实原生分叉。
func (m *service) ForkChat(ctx context.Context, input chatservice.ForkInput) (string, error) {
	chats, ok := m.journal.(interface {
		ForkChat(context.Context, chatservice.ForkInput, chatservice.NativeFork) (string, error)
	})
	if !ok || m.threads == nil {
		return "", status_error.RuntimeUnavailable
	}
	return chats.ForkChat(ctx, input, chatservice.NativeFork{
		Execute: func(ctx context.Context, input chatservice.NativeForkInput) (agent.NativeBinding, error) {
			thread, acquire, err := m.prepareNativeFork(ctx, input)
			if err != nil {
				return agent.NativeBinding{}, err
			}
			return m.threads.ForkSession(ctx, thread, acquire)
		},
	})
}

// prepareNativeFork 为冻结的原生历史位置取得当前有效账号与实际资源。
func (m *service) prepareNativeFork(ctx context.Context, input chatservice.NativeForkInput) (agent.ThreadRequest, func(context.Context, agent.ResourceSelection) (agent.ResourceLease, error), error) {
	fail := func(err error) (agent.ThreadRequest, func(context.Context, agent.ResourceSelection) (agent.ResourceLease, error), error) {
		return agent.ThreadRequest{}, nil, err
	}
	if input.Boundary.HistoryIdentity == "" || input.BranchChatID == "" {
		return fail(status_error.ChatForkUnavailable)
	}
	config := input.Configuration
	if config.RuntimeID == "" || !constants.SelectablePermissionLevel(config.PermissionLevel) {
		return fail(status_error.BadRequest)
	}
	request := pendingMessage{
		chatID: input.ChatID, entryPoint: WorkbenchEntryPoint, message: userMessage{Actor: string(constants.MessageRoleUser)},
		admission: constants.ExecutionAdmissionCommitOnRuntimeAccept,
		runtime: runtimeSelection{
			ConfigurationResolved: true, AccountID: config.AccountID, RuntimeID: config.RuntimeID,
			Model: config.Model, Reasoning: config.Reasoning, Fast: config.Fast, ContextWindow: config.ContextWindow,
			PermissionLevel: config.PermissionLevel, WorkspaceReadOnly: config.WorkspaceReadOnly, SessionPolicy: constants.RuntimeSessionPolicyContinue,
		},
	}
	if m.runtimeEnvironments == nil {
		return fail(status_error.RuntimeUnavailable)
	}
	environment, err := m.runtimeEnvironments.Get(ctx, config.RuntimeID)
	if err != nil {
		return fail(err)
	}
	if !environment.Enabled || nativeProvider(environment) != input.Boundary.Session.Provider {
		return fail(status_error.ChatForkUnavailable)
	}
	if _, err := m.resolveConfiguration(ctx, ExecutionConfiguration{Resolved: true, RuntimeID: config.RuntimeID, AccountID: config.AccountID, Model: config.Model, Reasoning: config.Reasoning, PermissionLevel: config.PermissionLevel}, environment); err != nil {
		return fail(err)
	}
	state, err := m.openMessageChat(ctx, input.ChatID)
	if err != nil {
		return fail(err)
	}
	state, err = availableMessageWorkspace(state, nil)
	if err != nil {
		return fail(err)
	}
	if state.threadWorkspaceID != "" {
		return fail(status_error.ChatForkUnavailable)
	}
	instructions, err := m.prepareNativeInstructions(ctx, state, config.RuntimeID)
	if err != nil {
		return fail(err)
	}
	// 分支发布为独立的可见工作台 Chat。工具声明跟随子 Chat，原生分叉仍由来源线程持有。
	sourceCWD := state.workspaceDirectory
	state.chat.ID, state.chat.HiddenFromWakerHistory = input.BranchChatID, false
	request.chatID = input.BranchChatID
	state.chat.WorkspaceDirectory, state.workspaceDirectory = input.Workspace, input.Workspace
	files := &preparedMessageFiles{executionWorkspaceDirectory: input.Workspace, instructions: instructions}
	_, roots := messageProjectLinks(state, environment.Detection)
	for _, root := range roots {
		files.projectEntries = append(files.projectEntries, root.Entry(input.BranchChatID))
	}
	resources, err := m.sessionResourcesForTurn(ctx, state.chat, request, environment)
	if err != nil {
		return fail(err)
	}
	// 为目录构造提供独立作用域，不复用父执行，也不注册可调用的连接。
	scope := util.New()
	// 仅构造普通本地对话的默认工作流目录。指定工作流的消费租约只能由真实发送创建。
	if state.chat.ChatMode != constants.ChatModeCLI && m.bindLocalWorkflowTurn != nil {
		request.workflowBinding, err = m.bindLocalWorkflowTurn(ctx, state.chat, scope, nil, "")
		if err != nil {
			return fail(err)
		}
		request.localWorkflowTools = request.workflowBinding.Capability != nil
	}
	request = nativeAgentRequest(state, request)
	tools := m.agentTurnInputs(state, request, files, resources)
	tools.preview = true
	catalog, err := m.prepareAgent(ctx, ctx, environment, state.chat, scope, request, &tools)
	if err != nil {
		return fail(err)
	}
	thread, err := m.prepareNativeThread(ctx, state, request, environment, tools, resources, catalog)
	if err != nil {
		return fail(err)
	}
	thread.ChatID = input.ChatID
	if err := m.resolveThreadAccount(ctx, &thread); err != nil {
		return fail(err)
	}
	if thread.Connection.Account.Subject != input.Boundary.Session.Subject {
		return fail(status_error.ChatForkUnavailable)
	}
	thread.Fork = &agent.AgentForkRequest{HistoryIdentity: input.Boundary.HistoryIdentity, SourceSessionID: input.Boundary.Session.SessionID, SourceCWD: sourceCWD, Position: input.Boundary.Position, ReceiptDirectory: input.ReceiptDirectory, ReconcileOnly: input.ReconcileOnly, BeforeFork: input.BeforeFork}
	acquire := func(ctx context.Context, selection agent.ResourceSelection) (agent.ResourceLease, error) {
		return m.acquireNativeResources(ctx, input.ChatID, state.chat.WakerID, environment.Detection, tools, resources, selection)
	}
	return thread, acquire, nil
}
