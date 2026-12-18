package execution

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// ValidateConfiguration 校验下一次执行的程序与账号准入，原生组合由会话初始化确认。
func (m *service) ValidateConfiguration(
	ctx context.Context,
	config ExecutionConfiguration,
) error {
	_, err := m.ResolveConfiguration(ctx, config)
	return err
}

// ResolveConfiguration 将默认选择解析为明确身份，并复用同一执行能力校验。
func (m *service) ResolveConfiguration(ctx context.Context, config ExecutionConfiguration) (ExecutionConfiguration, error) {
	config.RuntimeID = strings.TrimSpace(config.RuntimeID)
	config.AccountID = strings.TrimSpace(config.AccountID)
	config.Model = strings.TrimSpace(config.Model)
	config.Reasoning = strings.TrimSpace(config.Reasoning)
	if config.RuntimeID == "" || !constants.SelectablePermissionLevel(config.PermissionLevel) {
		return config, status_error.BadRequest
	}
	environment, err := m.runtimeEnvironments.Get(ctx, config.RuntimeID)
	if err != nil {
		return config, err
	}
	if err := validateRuntimeAvailability(environment, config); err != nil {
		return config, err
	}
	if _, err := m.runtimeInstructionFile(config.RuntimeID); err != nil {
		return config, err
	}
	return m.resolveConfiguration(ctx, config, environment)
}

// resolveConfiguration 只处理账号、模型和强度的选择。每个入口在取得环境时校验自身的运行条件，
// 发送、分叉和独立预检共用这里的默认值规则，已冻结的空值不再继承新默认。
func (m *service) resolveConfiguration(ctx context.Context, config ExecutionConfiguration, environment models.RuntimeEnvironment) (ExecutionConfiguration, error) {
	if config.AccountID == "" && !config.Resolved {
		config.AccountID = environment.DefaultAccountID
	}
	if config.AccountID == "" {
		config.AccountID = constants.AiAccountSystemID
	}
	defaultAccountID := environment.DefaultAccountID
	if defaultAccountID == "" {
		defaultAccountID = constants.AiAccountSystemID
	}
	if config.AccountID != constants.AiAccountSystemID {
		if m.accounts == nil {
			return config, status_error.AIAccountConfigurationInvalid
		}
		var err error
		config.Model, config.Reasoning, err = m.accounts.ResolveRuntimeSelection(ctx, config.AccountID, environment, config.Model, config.Reasoning, config.Resolved)
		if err != nil {
			return config, err
		}
	} else if !config.Resolved {
		if config.Model == "" && config.AccountID == defaultAccountID {
			config.Model = environment.DefaultModel
		}
		if config.Reasoning == "" && config.AccountID == defaultAccountID && config.Model == environment.DefaultModel {
			config.Reasoning = environment.DefaultReasoning
		}
	}
	fast := config.Fast
	if fast == nil && !config.Resolved && config.AccountID == defaultAccountID {
		fast = environment.DefaultFast
	}
	if fast != nil {
		value := *fast
		config.Fast = &value
	}
	config.Resolved = true
	return config, nil
}

// validateRuntimeAvailability 校验用户启用及适配器支持范围；探测结果不决定本次调用资格。
func validateRuntimeAvailability(
	environment models.RuntimeEnvironment,
	config ExecutionConfiguration,
) error {
	if !environment.Enabled {
		return status_error.RuntimeUnavailable
	}
	if config.RequiredConnectorTransport != constants.RuntimeConnectorTransportUnspecified {
		if supported, _ := agentapi.ConnectorCompatibility(nativeProvider(environment), config.RequiredConnectorTransport); !supported {
			return status_error.RuntimePolicyUnsupported
		}
	}
	return nil
}

// ContinuationOptions 沿用原执行的实际选择和文件权限。入口、工具和本轮指令由新的调用方重新授权。
func ContinuationOptions(previous models.Execution) WorkOptions {
	return WorkOptions{
		RuntimeID: previous.RuntimeID, AccountID: previous.AccountID,
		Model: previous.Model, Reasoning: previous.Reasoning, Fast: previous.Fast,
		ContextWindow: previous.ContextWindow, PermissionLevel: previous.PermissionLevel,
		WorkspaceReadOnly:     previous.WorkspaceReadOnly,
		ConfigurationResolved: true, SessionPolicy: constants.RuntimeSessionPolicyContinue,
	}
}

// FreezeContinuationOptions 在入队前补齐本地选择。同程序同账号优先继承上一轮，否则使用当前账号的默认值。
// 已解析的空选项也有意义。派发时仍要校验程序和账号，但不能再读最新默认值覆盖它们。
func FreezeContinuationOptions(ctx context.Context, service Service, chat models.Chat, hasPrevious bool, options WorkOptions) (WorkOptions, error) {
	config := ExecutionConfiguration{Resolved: options.ConfigurationResolved, RuntimeID: options.RuntimeID,
		AccountID: options.AccountID, Model: options.Model, Reasoning: options.Reasoning,
		Fast: options.Fast, PermissionLevel: options.PermissionLevel}
	if hasPrevious {
		config, options.ContextWindow = inheritContinuationOptions(config, options.ContextWindow, chat)
	}
	config, err := service.ResolveConfiguration(ctx, config)
	if err != nil {
		return options, err
	}
	options.RuntimeID, options.AccountID, options.Model, options.Reasoning = config.RuntimeID, config.AccountID, config.Model, config.Reasoning
	options.Fast, options.ConfigurationResolved = config.Fast, config.Resolved
	return options, nil
}

func inheritContinuationOptions(config ExecutionConfiguration, contextWindow string, chat models.Chat) (ExecutionConfiguration, string) {
	if config.Resolved || chat.LastRuntimeID != config.RuntimeID {
		return config, contextWindow
	}
	lastAccountID := chat.LastAccountID
	if lastAccountID == "" {
		lastAccountID = constants.AiAccountSystemID
	}
	if config.AccountID == "" {
		config.AccountID = lastAccountID
	}
	if config.AccountID != lastAccountID {
		return config, contextWindow
	}
	if config.Model == "" {
		config.Model = chat.LastModel
	}
	if config.Reasoning == "" && config.Model == chat.LastModel {
		config.Reasoning = chat.LastReasoning
	}
	if config.Fast == nil {
		config.Fast = chat.LastFast
	}
	if contextWindow == "" {
		contextWindow = chat.LastContextWindow
	}
	config.Resolved = true
	return config, contextWindow
}

// messageEnvironment 读取本次发送的环境快照，拒绝宿主无法执行的隔离策略。
func (m *service) messageEnvironment(ctx context.Context, request pendingMessage) (models.RuntimeEnvironment, error) {
	if m.runtimeEnvironments == nil || m.threads == nil {
		return models.RuntimeEnvironment{}, status_error.RuntimeUnavailable
	}
	runtimeEnvironment, err := m.runtimeEnvironments.Get(
		ctx,
		request.runtime.RuntimeID,
	)
	if ctx.Err() != nil {
		return models.RuntimeEnvironment{}, status_error.OperationCanceled
	}
	if err != nil {
		return models.RuntimeEnvironment{}, err
	}
	if !runtimeEnvironment.Enabled {
		return models.RuntimeEnvironment{}, status_error.RuntimeUnavailable
	}
	// 原生端尚不能限制继承的 MCP 配置。只读工作区只有 Codex 能强制执行。
	provider := nativeProvider(runtimeEnvironment)
	if !agentapi.SupportsProvider(provider) || request.allowedConnectorIDs != nil ||
		(request.runtime.WorkspaceReadOnly && provider != constants.RuntimeIDCodex) {
		return models.RuntimeEnvironment{}, status_error.RuntimePolicyUnsupported
	}
	return runtimeEnvironment, nil
}

// resolveMessageRuntime 合并续聊选择与本次请求，只有实际切换运行环境或账号时才重放历史。
func (m *service) resolveMessageRuntime(ctx context.Context, state messageChat, request *pendingMessage, runtimeEnvironment models.RuntimeEnvironment) error {
	// 普通续聊只在同一 Runtime 中沿用最近有效选择；已接纳配置的空值不再继承默认。
	config := ExecutionConfiguration{Resolved: request.runtime.ConfigurationResolved, RuntimeID: request.runtime.RuntimeID, AccountID: request.runtime.AccountID, Model: request.runtime.Model, Reasoning: request.runtime.Reasoning, Fast: request.runtime.Fast, PermissionLevel: request.runtime.PermissionLevel}
	if !state.isNew && state.lastExecutionID != "" {
		config, request.runtime.ContextWindow = inheritContinuationOptions(config, request.runtime.ContextWindow, state.chat)
	}
	config, err := m.resolveConfiguration(ctx, config, runtimeEnvironment)
	if err != nil {
		return err
	}
	request.runtime.AccountID, request.runtime.Model, request.runtime.Reasoning, request.runtime.Fast = config.AccountID, config.Model, config.Reasoning, config.Fast
	request.runtime.ConfigurationResolved = true
	if request.runtime.HistorySourceChatID != "" {
		account := state.chat.LastAccountID
		if account == "" {
			account = constants.AiAccountSystemID
		}
		// 派发时核对真实来源与执行配置。此前已接管同一切换的输入保留原生会话。
		if request.runtime.HistorySourceChatID != state.chat.ID || state.chat.LastRuntimeID == "" ||
			(state.chat.LastRuntimeID == request.runtime.RuntimeID && account == request.runtime.AccountID) {
			request.runtime.SessionPolicy = constants.RuntimeSessionPolicyContinue
			request.runtime.HistoryTurns = 0
			request.runtime.HistoryMode = ""
			request.runtime.SummaryModel = ""
			request.runtime.SummaryReasoning = ""
		}
	}
	return nil
}
