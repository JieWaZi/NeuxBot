package execution

import (
	"context"
	"errors"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agent "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

func TestNativeExecutionFailureKeepsSafeBusinessStatus(t *testing.T) {
	cases := []struct {
		// name 标识失败发生的边界。
		name string
		// result 是需要投影的原生执行证据。
		result agent.TurnResult
		// status 是业务执行的公开状态。
		status constants.ExecutionStatus
		// code 是用于本地化的稳定应用错误身份。
		code string
		// failureCode 是独立保留的原生技术失败分类。
		failureCode constants.RuntimeFailureCode
	}{
		{"auth", agent.TurnResult{OperationError: status_error.RuntimeAuthRequired}, constants.ExecutionStatusFailed, "RuntimeAuthRequired", constants.RuntimeFailureCodeAuthRequired},
		{"network", agent.TurnResult{OperationError: status_error.RuntimeNetworkError}, constants.ExecutionStatusFailed, "RuntimeNetworkError", constants.RuntimeFailureCodeNetworkError},
		{"request deadline", agent.TurnResult{OperationError: context.DeadlineExceeded}, constants.ExecutionStatusFailed, "OperationTimeout", constants.RuntimeFailureCodeRequestTimeout},
		{"reply deadline", agent.TurnResult{OperationError: status_error.RuntimeResponseTimeout}, constants.ExecutionStatusFailed, "RuntimeResponseTimeout", constants.RuntimeFailureCodeRequestTimeout},
		{"provider timeout", agent.TurnResult{Outcome: &agent.AgentNativeOutcome{NativeErrorKind: "timeout", NativeFailure: status_error.OperationTimeout}}, constants.ExecutionStatusFailed, "OperationTimeout", constants.RuntimeFailureCodeRequestTimeout},
		{"provider unavailable", agent.TurnResult{Outcome: &agent.AgentNativeOutcome{NativeErrorKind: "overloaded", NativeFailure: status_error.RuntimeExecutionFailed}}, constants.ExecutionStatusFailed, "RuntimeUpstreamUnavailable", constants.RuntimeFailureCodeUpstreamUnavailable},
		{"quota", agent.TurnResult{OperationError: status_error.RuntimeQuotaExhausted}, constants.ExecutionStatusFailed, "RuntimeQuotaExhausted", constants.RuntimeFailureCodeQuotaExhausted},
		{"rate", agent.TurnResult{OperationError: status_error.RuntimeRateLimited}, constants.ExecutionStatusFailed, "RuntimeRateLimited", constants.RuntimeFailureCodeRateLimited},
		{"context size", agent.TurnResult{OperationError: status_error.RuntimeContextTooLarge}, constants.ExecutionStatusFailed, "RuntimeContextTooLarge", constants.RuntimeFailureCodeContextTooLarge},
		{"model selection", agent.TurnResult{OperationError: status_error.RuntimeModelSelectionFailed}, constants.ExecutionStatusFailed, "RuntimeModelSelectionFailed", constants.RuntimeFailureCodeModelUnavailable},
		{"delivery", agent.TurnResult{DeliveryError: errors.New("private diagnostic"), Outcome: &agent.AgentNativeOutcome{Turn: acpmeta.NativeTurn{Status: acpmeta.NativeTurnCompleted}}}, constants.ExecutionStatusFailed, "RuntimeExecutionFailed", constants.RuntimeFailureCodeEventDelivery},
		{"delivery deadline", agent.TurnResult{DeliveryError: context.DeadlineExceeded}, constants.ExecutionStatusFailed, "RuntimeExecutionFailed", constants.RuntimeFailureCodeEventDelivery},
		{"cancel", agent.TurnResult{OperationError: context.Canceled}, constants.ExecutionStatusCanceled, "OperationCanceled", constants.RuntimeFailureCodeContextCanceled},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			got := nativeExecutionOutcome(test.result)
			if got.status != test.status || got.code != test.code || got.failureCode != test.failureCode || got.message != "" || got.messageSource != constants.ErrorMessageSourceLocalized {
				t.Fatalf("unexpected public failure: %+v", got)
			}
		})
	}
}

func TestWorkTicketFailureReasonKeepsProviderCause(t *testing.T) {
	for _, test := range []struct {
		// code 是来源执行的公开错误身份。
		code status_error.StatusError
		// reason 是传回发起方的可核查原因。
		reason string
	}{
		{status_error.RuntimeNetworkError, "The connection to the receiving agent's model service was interrupted."},
		{status_error.RuntimeUpstreamUnavailable, "The receiving agent's model service was temporarily unavailable."},
		{status_error.OperationTimeout, "The receiving agent timed out before returning a result."},
		{status_error.RuntimeResponseTimeout, "The receiving agent timed out before returning a result."},
		{status_error.RuntimeSessionPreparationTimeout, "The receiving agent timed out while preparing its conversation. The work was not submitted to the agent."},
	} {
		if reason := workTicketFailureReason(eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusFailed, ErrorCode: test.code.Key()}); reason != test.reason {
			t.Errorf("source failure %s was reported as %q", test.code.Key(), reason)
		}
	}
}
