package agent

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	acp "github.com/JieWaZi/acp-go-sdk"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

// completedAnswerTurn ties a successful native terminal to its original admitted input.
func (r TurnResult) completedAnswerTurn() bool {
	outcome := r.Outcome
	return r.BusinessAdmitted && r.Input.InputID != "" && outcome != nil && outcome.Turn.InvocationID != "" &&
		outcome.Turn.Status == acpmeta.NativeTurnCompleted && outcome.NativeFailure == nil &&
		!slices.Contains(outcome.Unavailable, acpmeta.ReceiptConsumedInputsUnavailable) &&
		slices.Contains(outcome.Turn.ConsumedInputIDs, r.Input.InputID)
}

// ReadSteeredInput resolves a staged input from its adapter receipt or native consumption.
func (l *ThreadLifecycle) ReadSteeredInput(ctx context.Context, chatID, invocationID string) (HostInput, SteeringState, error) {
	ref := HostInputRef{ChatID: chatID, HostInvocationID: invocationID}
	input, consumption, err := l.store.ReadHostInputConsumption(ctx, ref)
	if errors.Is(err, status_error.ChatLogNativeOutcomePending) || errors.Is(err, status_error.ChatNotFound) {
		return HostInput{}, SteeringPending, nil
	}
	if err != nil || input.SteeredMessage == nil {
		return HostInput{}, SteeringPending, err
	}
	if decision := input.SteeringDecision; decision != nil {
		if *decision {
			return input, SteeringAccepted, nil
		}
		return input, SteeringRejected, nil
	}
	if consumption == nil {
		result, err := l.store.ReadNativeResultForInput(ctx, input)
		if err != nil || result == nil {
			return input, SteeringPending, err
		}
		if result.Key.Session != input.Session || !slices.Contains(result.Turn.ConsumedInputIDs, input.AdapterInputID) ||
			slices.Contains(result.Unavailable, acpmeta.ReceiptConsumedInputsUnavailable) {
			return input, SteeringPending, status_error.ChatLogCorrupted
		}
		if err := recordNativeConsumption(ctx, l.store, DurableHostInput{Ref: ref, Input: input}, *result, nil); err != nil {
			return input, SteeringPending, err
		}
		return input, SteeringAccepted, nil
	}
	if _, err := resolveSteeredInput(ctx, l.store, chatID, input, true); err != nil {
		return input, SteeringPending, err
	}
	return input, SteeringAccepted, nil
}

func resolveSteeredInput(ctx context.Context, store ConversationStore, chatID string, input HostInput, accepted bool) (CommitReceipt, error) {
	version, err := store.ReadVersion(ctx, chatID)
	if err != nil {
		return CommitReceipt{}, err
	}
	changes := []ConversationChange{{Steering: &SteeringDecision{HostInvocationID: input.HostInvocationID, Accepted: accepted}}}
	if accepted {
		changes = append(changes, ConversationChange{Fact: input.SteeredMessage})
	}
	return commitConversation(ctx, store, ConversationBatch{ChatID: chatID, Key: "steer:" + input.HostInvocationID, ExpectedVersion: version, Changes: changes})
}

// canUseStreamedAnswer checks the completion evidence shared by stream-only adapters.
// DirectAnswer also checks the committed message history for an unambiguous closing text lane.
func (r TurnResult) canUseStreamedAnswer() bool {
	return r.completedAnswerTurn() && r.Outcome.FinalMessage == nil &&
		r.Outcome.Turn.Origin == acpmeta.NativeTurnOriginHost && r.Outcome.StopReason == string(acp.StopReasonEndTurn) &&
		!r.InteractionRequested && r.StorageError == nil && r.OperationError == nil && r.DeliveryError == nil
}

// RecoverCompletedAnswer verifies exact native completion and the evidence required to deliver its answer.
func (l *ThreadLifecycle) RecoverCompletedAnswer(ctx context.Context, chatID, executionID string) (bool, string, error) {
	input, result, err := recoverCompletedTurn(ctx, l.store, chatID, executionID)
	if err != nil || result == nil {
		return false, "", err
	}
	if result.FinalMessage == nil && !result.StreamAnswerEligible {
		return true, "", nil
	}
	outcome := &AgentNativeOutcome{Turn: result.Turn, StopReason: result.StopReason}
	if final := result.FinalMessage; final != nil {
		outcome.FinalMessage = &AgentFinalMessage{ID: final.ID, Text: final.Text}
	}
	answer, err := l.DirectAnswer(ctx, chatID, executionID, TurnResult{
		BusinessAdmitted: true,
		Binding:          NativeBinding{Session: input.Session},
		Input:            AgentPromptSubmission{HostInvocationID: input.HostInvocationID, InputID: input.AdapterInputID},
		Outcome:          outcome,
	})
	return true, answer, err
}

// RecoverCompletedTurn links the exact durable native result to an admitted Chat turn.
// It uses the local store only and does not open a provider connection or submit input.
func RecoverCompletedTurn(ctx context.Context, store ConversationStore, chatID, executionID string) (bool, error) {
	_, result, err := recoverCompletedTurn(ctx, store, chatID, executionID)
	return result != nil, err
}

// ReadExecutionNativeResult reads the exact admitted input's terminal evidence without rewriting Chat links.
func ReadExecutionNativeResult(ctx context.Context, store ConversationStore, chatID, executionID string) (*NativeResult, error) {
	_, _, result, err := readExecutionNativeResult(ctx, store, HostInputRef{ChatID: chatID, HostInvocationID: executionID})
	if errors.Is(err, status_error.ChatLogNativeOutcomePending) {
		return nil, nil
	}
	return result, err
}

func recoverCompletedTurn(ctx context.Context, store ConversationStore, chatID, executionID string) (HostInput, *NativeResult, error) {
	ref := HostInputRef{ChatID: chatID, HostInvocationID: executionID}
	input, consumption, result, err := readExecutionNativeResult(ctx, store, ref)
	if err != nil || result == nil || result.Turn.Status != acpmeta.NativeTurnCompleted || result.Failure != nil {
		return input, nil, err
	}
	inputs, ok, err := answerInputs(ctx, store, chatID, executionID, input.Session, result.Turn.ConsumedInputIDs)
	if err != nil || !ok {
		return input, nil, err
	}
	if consumption == nil && len(inputs) == 0 {
		inputs = []DurableHostInput{{Ref: ref, Input: input}}
	}
	for _, item := range inputs {
		if err := recordNativeConsumption(ctx, store, item, *result, nil); err != nil {
			return input, nil, err
		}
	}
	return input, result, nil
}

func readExecutionNativeResult(ctx context.Context, store ConversationStore, ref HostInputRef) (HostInput, *InputConsumption, *NativeResult, error) {
	input, consumption, err := store.ReadHostInputConsumption(ctx, ref)
	if err != nil {
		return input, nil, nil, err
	}
	if input.ExecutionID != ref.HostInvocationID || input.AssistantMessageID != ref.HostInvocationID {
		return input, nil, nil, status_error.ChatLogCorrupted
	}
	var result *NativeResult
	if consumption != nil {
		terminal, err := store.ReadNativeResult(ctx, consumption.Result)
		if err != nil {
			return input, nil, nil, err
		}
		result = &terminal
	} else {
		result, err = store.ReadNativeResultForInput(ctx, input)
		if err != nil {
			return input, nil, nil, err
		}
	}
	if result == nil || slices.Contains(result.Unavailable, acpmeta.ReceiptConsumedInputsUnavailable) ||
		!slices.Contains(result.Turn.ConsumedInputIDs, input.AdapterInputID) {
		return input, consumption, nil, nil
	}
	if result.Key.Session != input.Session {
		return input, nil, nil, status_error.ChatLogCorrupted
	}
	return input, consumption, result, nil
}

// DirectAnswer reads only the native invocation that consumed this admitted host input.
// An empty result means the turn did not prove a final answer for the user.
func (l *ThreadLifecycle) DirectAnswer(ctx context.Context, chatID, executionID string, result TurnResult) (string, error) {
	outcome := result.Outcome
	if result.Input.HostInvocationID != executionID || !result.completedAnswerTurn() {
		return "", nil
	}
	key := NativeResultKey{Session: result.Binding.Session, InvocationID: outcome.Turn.InvocationID}
	if _, ok, err := answerInputs(ctx, l.store, chatID, executionID, key.Session, outcome.Turn.ConsumedInputIDs); err != nil || !ok {
		return "", err
	}
	streamOnly := outcome.FinalMessage == nil
	if streamOnly && !result.canUseStreamedAnswer() {
		return "", nil
	}
	if !streamOnly && (outcome.FinalMessage.ID == "" || strings.TrimSpace(outcome.FinalMessage.Text) == "") {
		return "", nil
	}
	rows, err := l.store.ReadTurn(ctx, chatID, executionID)
	if err != nil {
		return "", err
	}
	var answer strings.Builder
	var lane string
	ambiguous := false
	sawComplete := false
	sawNativeFinal := false
	for _, row := range rows {
		if fact := row.Change.Fact; streamOnly && fact != nil {
			switch fact.Type {
			case constants.ChatEventTypeApprovalRequested, constants.ChatEventTypeApprovalResolved,
				constants.ChatEventTypeElicitationRequested, constants.ChatEventTypeElicitationResolved,
				constants.ChatEventTypeAgentCommandCommitted, constants.ChatEventTypeToolMessage:
				return "", nil
			}
		}
		msg := row.Change.Message
		if msg == nil {
			continue
		}
		if msg.MessageID != executionID || msg.ExecutionID != executionID {
			return "", nil
		}
		switch msg.Kind {
		case MessageComplete:
			sawComplete = true
			continue
		case MessageNativeFinal:
			if msg.Result == nil || *msg.Result != key {
				return "", nil
			}
			sawNativeFinal = true
			continue
		case MessageNativeFragment:
		default:
			return "", nil
		}
		ref := msg.Fragments
		if ref == nil || ref.Key != key {
			return "", nil
		}
		// The provider identifies the final answer separately from tool output and commentary.
		// Only the stream-only fallback needs to inspect individual fragments.
		if !streamOnly {
			continue
		}
		changes, err := l.store.ReadNativeFragments(ctx, *ref)
		if err != nil {
			return "", err
		}
		for _, change := range changes {
			switch change.ContentType {
			case constants.RuntimeEventTypeTextDelta:
				if change.Kind != MessageAppend || ref.MessageID == "" {
					return "", nil
				}
				ambiguous = ambiguous || (lane != "" && lane != ref.MessageID)
				if !ambiguous {
					lane = ref.MessageID
					answer.WriteString(change.Text)
				}
			case constants.RuntimeEventTypeThinkingDelta:
				// Only an uninterrupted closing assistant lane is deliverable without a native final.
				ambiguous = ambiguous || lane != ""
			case constants.RuntimeEventTypeCommentaryDelta:
				ambiguous = true
			case constants.RuntimeEventTypeToolUpdate:
				if change.Kind != MessageToolSnapshot || change.ToolCallID == "" {
					return "", nil
				}
				// Stream-only providers can reuse the same text ID for progress and the
				// closing answer. A durable tool snapshot separates the two spans.
				lane = ""
				ambiguous = false
				answer.Reset()
			default:
				return "", nil
			}
		}
	}
	if !sawComplete || (!streamOnly && !sawNativeFinal) {
		return "", nil
	}
	if !streamOnly {
		return outcome.FinalMessage.Text, nil
	}
	if ambiguous || strings.TrimSpace(answer.String()) == "" {
		return "", nil
	}
	return answer.String(), nil
}

func answerInputs(ctx context.Context, store ConversationStore, chatID, executionID string, session NativeSessionKey, ids []string) ([]DurableHostInput, bool, error) {
	if len(ids) == 1 {
		return nil, true, nil
	}
	inputs, err := store.ReadNativeInputs(ctx, session, ids)
	if errors.Is(err, status_error.ChatLogNativeOutcomePending) {
		return nil, false, nil
	}
	if err != nil || len(inputs) != len(ids) {
		return nil, false, err
	}
	for _, item := range inputs {
		if item.Ref.ChatID != chatID || item.Input.ExecutionID != executionID {
			return nil, false, nil
		}
		if item.Ref.HostInvocationID != executionID && item.Input.AssistantMessageID != "" {
			return nil, false, nil
		}
	}
	return inputs, true, nil
}
