package global

import (
	"cmp"
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
)

// DefaultPartnerWorkOptions 供个人主会话和收件方使用。工单委派有自己的权限上限，只复用模型选择。
func DefaultPartnerWorkOptions(ctx context.Context, partner models.Waker) (execution.WorkOptions, error) {
	return partnerWorkOptions(ctx, partner, nil)
}

// partnerWorkOptions 先使用本次交办的选择，未命中时才读取伙伴默认值。
func partnerWorkOptions(ctx context.Context, partner models.Waker, selected *models.WakerDefaultModel) (execution.WorkOptions, error) {
	var options execution.WorkOptions
	if selected == nil {
		var err error
		options, err = partnerModelOptions(ctx, partner.DefaultModel)
		if err != nil {
			return options, err
		}
	} else {
		applyHandoffModel(&options, selected)
	}
	options.PermissionLevel = partner.DefaultPermissionLevel
	if options.PermissionLevel == constants.PermissionLevelUnspecified {
		options.PermissionLevel = constants.DefaultChatPermissionLevel
	}
	return options, nil
}

// TeamMemberWorkOptions 为点名和委派提供同一套成员默认值。工单启动时再应用原交办限定的权限。
func TeamMemberWorkOptions(member models.ChannelMember) execution.WorkOptions {
	return execution.WorkOptions{RuntimeID: member.RuntimeID, AccountID: member.AccountID, Model: member.Model,
		Reasoning: member.Reasoning, Fast: member.Fast, PermissionLevel: member.PermissionLevel}
}

// partnerModelOptions 从本地配置选取已启用的智能体。指定的智能体不可用时不能静默切换默认值。
func partnerModelOptions(ctx context.Context, model *models.WakerDefaultModel) (execution.WorkOptions, error) {
	var options execution.WorkOptions
	if model != nil {
		options.RuntimeID, options.AccountID, options.Model, options.Reasoning = model.RuntimeID, model.AccountID, model.Model, model.Reasoning
	}
	var err error
	options.RuntimeID, err = RuntimeEnvironmentControllerManager.EnabledRuntimeID(ctx, options.RuntimeID)
	return options, err
}

// handoffModel 在接单方的本地配置中解析交办选择。指定运行时后，只能使用同一运行时的档位或默认值。
// 只点名模型时沿用接单方的程序和账号。没有覆盖值时由原入口继承。
func handoffModel(ctx context.Context, choice capability.WorkModelSelection, partner models.Waker, base execution.WorkOptions) (*models.WakerDefaultModel, error) {
	preset := partner.DelegationPreset(choice.Difficulty)
	if choice.RuntimeID != "" {
		target, err := RuntimeEnvironmentControllerManager.HandoffRuntime(ctx, choice.RuntimeID)
		if err != nil {
			return nil, err
		}
		if choice.Model == "" {
			if preset != nil && preset.RuntimeID == target.RuntimeID {
				return preset, nil
			}
			// 与普通会话共用账号及默认模型解析，权限仍由原工单或收件方决定。
			selection, err := ExecutionService.ResolveConfiguration(ctx, execution.ExecutionConfiguration{
				RuntimeID: target.RuntimeID, PermissionLevel: cmp.Or(base.PermissionLevel, constants.DefaultChatPermissionLevel),
			})
			if err != nil {
				return nil, err
			}
			return &models.WakerDefaultModel{RuntimeID: selection.RuntimeID, AccountID: selection.AccountID, Model: selection.Model, Reasoning: selection.Reasoning}, nil
		}
		base = execution.WorkOptions{RuntimeID: target.RuntimeID, AccountID: cmp.Or(target.DefaultAccountID, constants.AiAccountSystemID)}
	} else if choice.Model == "" {
		return preset, nil
	}
	if base.RuntimeID == "" {
		var err error
		base, err = partnerModelOptions(ctx, partner.DefaultModel)
		if err != nil {
			return nil, err
		}
	}
	if base.AccountID == "" && base.ConfigurationResolved {
		base.AccountID = constants.AiAccountSystemID
	}
	if base.AccountID == "" {
		environment, err := RuntimeEnvironmentControllerManager.Get(ctx, base.RuntimeID)
		if err != nil {
			return nil, err
		}
		base.AccountID = cmp.Or(environment.DefaultAccountID, constants.AiAccountSystemID)
	}
	// 只取本地名称提示。账号和原生模型的可用性仍由正常执行路径核对。
	hints, err := controllers.NewRuntimeModelCatalogController(DB).ModelNameHints(ctx, base.RuntimeID, base.AccountID)
	if err != nil {
		return nil, err
	}
	id, err := hints.Snapshot.RequestedModelID(choice.Model)
	if err != nil {
		return nil, capability.Reject(err, "Ask the user for an unambiguous model ID for this task. Do not retry with a different model.")
	}
	return &models.WakerDefaultModel{RuntimeID: base.RuntimeID, AccountID: base.AccountID, Model: id}, nil
}

// applyHandoffModel 保留当前工单的权限与工作范围，清除原模型专属选项。
func applyHandoffModel(options *execution.WorkOptions, model *models.WakerDefaultModel) {
	if model == nil {
		return
	}
	options.RuntimeID, options.AccountID = model.RuntimeID, model.AccountID
	options.Model, options.Reasoning = model.Model, model.Reasoning
	options.ContextWindow, options.Fast = "", nil
	options.ConfigurationResolved = true
}

// FreezeMainConversationInputOptions 复用本次预留或引用时读取的 Chat。新来源和待路由输入使用空 Chat。
// 来源归属由调用方确认，这里只决定模型继承。
func FreezeMainConversationInputOptions(ctx context.Context, input models.MainConversationInput, options execution.WorkOptions, chat models.Chat) (models.MainConversationInputOptions, error) {
	chatID := cmp.Or(input.Options.PreviousDefaultChatID, input.WorkChatID)
	if chat.ID != "" {
		if chat.ID != chatID {
			return models.MainConversationInputOptions{}, status_error.ChatReplyTargetUnavailable
		}
	} else if chatID != "" && input.RoutedSource == nil {
		return models.MainConversationInputOptions{}, status_error.ChatNotFound
	}
	hasPrevious := chat.ActiveExecutionID != "" || chat.LastEndedExecutionID != ""
	if !hasPrevious && chat.ForkSourceChatID != "" {
		// 分叉还没有本地执行时，只有继承日志能证明存在续接游标。
		cursor, err := ChatService.InheritedExecutionID(ctx, chat.ID)
		if err != nil {
			return models.MainConversationInputOptions{}, err
		}
		hasPrevious = cursor != ""
	}
	if chat.ID == "" && options.PermissionLevel == constants.PermissionLevelUnspecified {
		options.PermissionLevel = constants.DefaultChatPermissionLevel
	}
	options, err := execution.FreezeContinuationOptions(ctx, ExecutionService, chat, hasPrevious, options)
	if err != nil {
		return models.MainConversationInputOptions{}, err
	}
	saved := savedMainConversationOptions(options)
	saved.OnboardingLanguage = input.Options.OnboardingLanguage
	saved.PreviousDefaultChatID = input.Options.PreviousDefaultChatID
	return saved, nil
}

// MainConversationPreviousExecution 读取续办所依据的原执行，配置选择和工单结算共用此记录。
func MainConversationPreviousExecution(ctx context.Context, ticket models.WorkTicket) (models.Execution, error) {
	if ticket.CurrentExecutionID == "" || ticket.AwaitingDelegationReturns {
		return models.Execution{}, status_error.CreateRequestInProgress
	}
	previous, err := ChatService.ReadExecution(ctx, ticket.WorkChatID, ticket.CurrentExecutionID)
	if err != nil {
		return models.Execution{}, err
	}
	if previous.ID != ticket.CurrentExecutionID || previous.ChatID != ticket.WorkChatID || previous.PermissionLevel != ticket.PermissionLevel {
		return models.Execution{}, status_error.WorkTicketAttemptUnavailable
	}
	return previous, nil
}

// 队列只保存非凭据选择。工具、提交回调和入口权限要在出队时按实际来源构造。
func savedMainConversationOptions(options execution.WorkOptions) models.MainConversationInputOptions {
	return models.MainConversationInputOptions{
		BusyInputMode: options.BusyInputMode, PlanBeforeLongWork: options.PlanBeforeLongWork,
		AccountID: options.AccountID, RuntimeID: options.RuntimeID, Model: options.Model, Reasoning: options.Reasoning,
		Fast: options.Fast, ContextWindow: options.ContextWindow, PermissionLevel: options.PermissionLevel,
		WorkspaceReadOnly:     options.WorkspaceReadOnly,
		ConfigurationResolved: options.ConfigurationResolved, SessionPolicy: options.SessionPolicy,
		HistorySourceChatID: options.HistorySourceChatID, HistoryTurns: options.HistoryTurns, HistoryMode: options.HistoryMode,
		SummaryModel: options.SummaryModel, SummaryReasoning: options.SummaryReasoning,
	}
}

func queuedMainConversationOptions(selected models.MainConversationInputOptions) execution.WorkOptions {
	return execution.WorkOptions{
		BusyInputMode: selected.BusyInputMode, PlanBeforeLongWork: selected.PlanBeforeLongWork,
		AccountID: selected.AccountID, RuntimeID: selected.RuntimeID, Model: selected.Model,
		Reasoning: selected.Reasoning, Fast: selected.Fast, ContextWindow: selected.ContextWindow,
		PermissionLevel: selected.PermissionLevel, ConfigurationResolved: selected.ConfigurationResolved,
		WorkspaceReadOnly: selected.WorkspaceReadOnly,
		SessionPolicy:     selected.SessionPolicy, HistorySourceChatID: selected.HistorySourceChatID,
		HistoryTurns: selected.HistoryTurns, HistoryMode: selected.HistoryMode,
		SummaryModel: selected.SummaryModel, SummaryReasoning: selected.SummaryReasoning,
	}
}
