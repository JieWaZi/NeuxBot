package global

import (
	"cmp"
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
)

// PrepareWakerOnboardingSource 为待建档伙伴保留主会话的默认来源。
func PrepareWakerOnboardingSource(ctx context.Context, conv models.MainConversation) (work models.MainConversationWork, err error) {
	waker, err := WakerControllerManager.Get(ctx, conv.SubjectID)
	if err != nil || waker.OnboardingStatus != constants.WakerOnboardingStatusPending {
		return work, err
	}
	var damagedID string
	if ChatService != nil {
		current, err := MainConversationService.DefaultSource(ctx, conv)
		if err != nil {
			return work, err
		}
		if current.WorkChatID != "" {
			_, err := ChatService.LoadExecutionChat(ctx, current.WorkChatID)
			if mainconversation.IsDefaultWorkCorruption(current.WorkChatID, err) {
				damagedID = current.WorkChatID
			} else if err != nil && !util.HasStatusCode(err, status_error.ChatNotFound) {
				return work, err
			}
		}
	}
	var legacy models.Chat
	err = TransactionControllerManager.Transaction(ctx, func(tx context.Context) error {
		legacy = models.Chat{}
		waker, err := WakerControllerManager.Get(tx, conv.SubjectID)
		if err != nil || waker.OnboardingStatus != constants.WakerOnboardingStatusPending {
			work = models.MainConversationWork{}
			return err
		}
		work, err = MainConversationService.DefaultSource(tx, conv)
		if err != nil {
			return err
		}
		if damagedID != "" && work.WorkChatID == damagedID {
			work, err = MainConversationControllerManager.ReplaceDefaultWork(tx, work)
			if err != nil {
				return err
			}
		}
		if work.WorkChatID != "" && work.WorkChatID == waker.OnboardingChatID {
			return nil
		}
		if waker.OnboardingChatID != "" && ChatControllerManager != nil {
			legacy, err = ChatControllerManager.Get(tx, waker.OnboardingChatID)
			if err != nil && !util.HasStatusCode(err, status_error.ChatNotFound) {
				return err
			}
			if legacy.ID != "" && legacy.WakerID != waker.ID {
				return status_error.AgentContextUnauthorized
			}
		}
		if work.WorkChatID == "" {
			if waker.OnboardingChatID != "" && (legacy.ID == "" || legacy.HiddenFromWakerHistory) {
				work, err = MainConversationService.ReserveExactWork(tx, "waker", waker.ID, waker.ID, mainconversation.DefaultWorkScope, waker.OnboardingChatID)
			} else {
				work, err = MainConversationService.ReserveWork(tx, "waker", waker.ID, waker.ID, mainconversation.DefaultWorkScope)
			}
			if err != nil {
				return err
			}
		}
		if waker.OnboardingChatID == work.WorkChatID {
			return nil
		}
		if interview := waker.OnboardingInterview; interview != nil {
			interviewChatID := cmp.Or(interview.ChatID, waker.OnboardingChatID)
			if interviewChatID != "" && interviewChatID != work.WorkChatID {
				origin, found, err := MainConversationControllerManager.FindWork(tx, interviewChatID)
				if err != nil {
					return err
				}
				if found && origin.ConversationID == conv.ID && origin.WakerID == waker.ID && origin.IsRetiredDefaultSource() {
					waker.OnboardingInterview = nil
				}
			}
		}
		return WakerControllerManager.RebindOnboarding(tx, waker, work.WorkChatID)
	})
	if err == nil && legacy.ID != "" && legacy.ID != work.WorkChatID && legacy.ActiveExecutionID != "" &&
		ExecutionService != nil && ChatService != nil {
		// 只结束被默认来源接管的旧建档回合，保留该 Chat 的历史和其他工作。
		messages, readErr := ChatService.ReadExecutionMessages(ctx, legacy.ID, legacy.ActiveExecutionID)
		if readErr == nil && len(messages) > 0 && messages[0].Actor == constants.WakerOnboardingActor {
			ExecutionService.CancelExecution(legacy.ID, legacy.ActiveExecutionID)
		}
	}
	return
}

// StartWakerOnboarding 发起默认来源的建档回合，或返回已接纳的同一来源。
func StartWakerOnboarding(ctx context.Context, waker models.Waker, work models.MainConversationWork, language, firstRequest string) (string, error) {
	var chat models.Chat
	if ChatService != nil {
		var err error
		chat, err = ChatService.LoadExecutionChat(ctx, work.WorkChatID)
		if err != nil && !util.HasStatusCode(err, status_error.ChatNotFound) {
			return "", err
		}
		if chat.ID != "" && (chat.WakerID != waker.ID || !chat.HiddenFromWakerHistory) {
			return "", status_error.AgentContextUnauthorized
		}
	}
	if chat.ID != "" && (chat.ActiveExecutionID != "" || waker.OnboardingStatus != constants.WakerOnboardingStatusPending) {
		return chat.ID, nil
	}
	if waker.OnboardingStatus != constants.WakerOnboardingStatusPending || work.WorkChatID == "" {
		return "", status_error.WakerOnboardingUnavailable
	}
	parent := chat.LastEndedExecutionID
	submissionID := "waker-onboarding:" + parent
	executionID := (requestidempotency.Identity{ID: submissionID}).ResourceID("execution", work.WorkChatID)
	notice := "正在设置伙伴"
	if language == constants.WakerOnboardingEnglishLanguage {
		notice = "Setting up your partner"
	}
	err := TransactionControllerManager.Transaction(ctx, func(tx context.Context) error {
		const key = constants.WakerOnboardingStartedKey
		if _, found, err := MainConversationService.Published(tx, work.WorkChatID, executionID, key); err != nil || found {
			return err
		}
		_, _, err := MainConversationService.PublishWithReceipt(tx, work.WorkChatID, executionID, key, notice, "")
		return err
	})
	if err != nil {
		return "", err
	}
	if ExecutionService == nil || RuntimeEnvironmentControllerManager == nil {
		return "", status_error.RuntimeUnavailable
	}
	environment, err := onboardingEnvironment(ctx, waker.DefaultModel)
	if err != nil {
		return "", err
	}
	options := execution.WorkOptions{EntryPoint: execution.MainConversationEntryPoint, RuntimeID: environment.RuntimeID, PermissionLevel: constants.DefaultChatPermissionLevel}
	if binding := waker.DefaultModel; binding != nil {
		options.AccountID, options.Model, options.Reasoning = binding.AccountID, binding.Model, binding.Reasoning
		options.ConfigurationResolved = true
	}
	if constants.SelectablePermissionLevel(chat.LastPermissionLevel) {
		options.PermissionLevel = chat.LastPermissionLevel
	}
	intent := execution.WorkIntent{
		ExecutionID: executionID,
		Chat:        execution.ChatTarget{ChatID: work.WorkChatID},
		Input: execution.WorkInput{
			Actor:               constants.WakerOnboardingActor,
			Content:             agent.WakerOnboardingTask,
			SubmissionID:        submissionID,
			ContextInstructions: []workinput.Instruction{{Name: constants.WakerOnboardingLanguageContextName, Content: language}},
		},
		Options:   options,
		Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
	}
	if firstRequest != "" {
		intent.Input.ContextInstructions = append(intent.Input.ContextInstructions, workinput.Instruction{
			Name: constants.WakerOnboardingFirstRequestContextName, Content: firstRequest,
		})
	}
	if chat.ID == "" {
		if work.WorkChatID == requestidempotency.WakerOnboardingChatID(waker.ID) {
			intent.Chat = execution.ChatTarget{Create: &execution.CreateChatSpec{WakerID: waker.ID, HiddenFromWakerHistory: true}}
			intent.ClientRequestID = waker.ID
			intent.Input.SubmissionID = ""
		} else {
			intent.Chat.MainConversationSource = &execution.CreateChatSpec{WakerID: waker.ID}
		}
	}
	if parent != "" {
		intent.Options.ParentExecutionID = parent
		intent.Options.SessionPolicy = constants.RuntimeSessionPolicyNew
	}
	accepted, err := ExecutionService.Start(ctx, intent)
	return accepted.Chat.ID, err
}

func onboardingEnvironment(ctx context.Context, binding *models.WakerDefaultModel) (models.RuntimeEnvironment, error) {
	if binding != nil {
		return RuntimeEnvironmentControllerManager.Get(ctx, binding.RuntimeID)
	}
	environments, err := RuntimeEnvironmentControllerManager.List(ctx)
	if err != nil {
		return models.RuntimeEnvironment{}, err
	}
	for _, environment := range environments {
		if environment.IsDefault {
			return environment, nil
		}
	}
	return models.RuntimeEnvironment{}, status_error.RuntimeUnavailable
}

func finishOnboardingBeforeMainInput(ctx context.Context, item models.MainConversationInput) error {
	conv, err := MainConversationControllerManager.Get(ctx, item.ConversationID)
	if err != nil {
		return err
	}
	work, err := MainConversationService.Source(ctx, conv.SubjectType, conv.SubjectID, item.WorkChatID)
	if err != nil {
		return err
	}
	if conv.SubjectType != "waker" || work.ScopeKey != mainconversation.DefaultWorkScope || work.WakerID != conv.SubjectID {
		return status_error.WakerOnboardingUnavailable
	}
	core, ok := ExecutionService.(interface {
		WaitForChatIdle(context.Context, string) error
	})
	if !ok {
		return status_error.RuntimeUnavailable
	}
	if err := core.WaitForChatIdle(ctx, work.WorkChatID); err != nil {
		return err
	}
	waker, err := WakerControllerManager.Get(ctx, work.WakerID)
	if err != nil || waker.OnboardingStatus != constants.WakerOnboardingStatusPending {
		return err
	}
	if waker.OnboardingChatID != work.WorkChatID {
		return status_error.WakerOnboardingUnavailable
	}
	if _, err := StartWakerOnboarding(ctx, waker, work, item.Options.OnboardingLanguage, item.Input.Content); err != nil {
		if util.HasStatusCode(err, status_error.WakerOnboardingStateChanged) || util.HasStatusCode(err, status_error.CreateRequestConflict) ||
			util.HasStatusCode(err, status_error.ChatHasActiveExecution) {
			current, readErr := WakerControllerManager.Get(ctx, work.WakerID)
			if readErr != nil || current.OnboardingStatus != constants.WakerOnboardingStatusPending {
				return readErr
			}
			if chat, readErr := ChatService.LoadExecutionChat(ctx, work.WorkChatID); readErr == nil && chat.WakerID == work.WakerID {
				return status_error.CreateRequestInProgress
			}
		}
		return err
	}
	if err := core.WaitForChatIdle(ctx, work.WorkChatID); err != nil {
		return err
	}
	waker, err = WakerControllerManager.Get(ctx, work.WakerID)
	if err == nil && waker.OnboardingStatus == constants.WakerOnboardingStatusPending {
		return status_error.WakerOnboardingIncomplete
	}
	return err
}
