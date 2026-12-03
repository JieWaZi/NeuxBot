package reviewstate

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
)

type reviewSubmissionKey struct{}

type reviewSubmission struct {
	// mu 保护当前回合唯一接受的候选。
	mu sync.Mutex
	// operation 限制本轮可提交的决策或草稿。
	operation string
	// validate 核对结构以及本轮冻结的事实。
	validate func(string, bool) error
	// toolEnabled 表示宿主选用了受限工具通道。
	toolEnabled bool
	// requestID 是原候选请求的幂等身份。
	requestID string
	// payload 是已经通过校验的原始候选。
	payload string
	// receipt 允许在当前回合确认已经接纳的候选。
	receipt capability.Result
}

// ReviewSubmissionBinding 启用本轮候选工具，并交付与 CLI 一致的校验和回执。
func ReviewSubmissionBinding(ctx context.Context) (capability.Binding, bool) {
	submission, ok := ctx.Value(reviewSubmissionKey{}).(*reviewSubmission)
	if !ok {
		return capability.Binding{}, false
	}
	submission.mu.Lock()
	submission.toolEnabled = true
	submission.mu.Unlock()
	return capability.Binding{Operation: submission.operation, Call: submission.submit, Receipt: submission.lookup}, true
}

func (s *reviewSubmission) submit(ctx context.Context, request capability.Request) (capability.Result, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	encoded, err := json.Marshal(request.Params)
	if err != nil || !capability.ValidRequestID(request.RequestID) {
		return capability.Result{}, status_error.AgentInputInvalid
	}
	if s.requestID != "" {
		return s.replay(request.RequestID, string(encoded))
	}
	if err := ctx.Err(); err != nil {
		return capability.Result{}, err
	}
	if err := s.validate(string(encoded), true); err != nil {
		return capability.Result{}, err
	}
	s.requestID, s.payload = request.RequestID, string(encoded)
	s.receipt = capability.Result{CommandID: util.New(), Data: map[string]any{"submitted": true}}
	return s.receipt, nil
}

func (s *reviewSubmission) replay(id, payload string) (capability.Result, error) {
	if id != s.requestID || payload != s.payload {
		return capability.Result{}, capability.Reject(status_error.AgentCommandRequestConflict, "A candidate is already accepted. Query the original request receipt.")
	}
	result := s.receipt
	result.Replayed = true
	return result, nil
}

func (s *reviewSubmission) lookup(_ context.Context, id string) (capability.Result, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.requestID == "" || id != s.requestID {
		return capability.Result{}, status_error.AgentReceiptNotFound
	}
	return s.replay(id, s.payload)
}

func (w *Worker) generateCandidate(ctx context.Context, selection Selection, waker, chat, use, system, input, operation string, validate func(string, bool) error) (string, error) {
	submission := &reviewSubmission{operation: operation, validate: validate}
	modelCtx := context.WithValue(ctx, reviewSubmissionKey{}, submission)
	answer, err := w.generate(modelCtx, selection, waker, chat, use, system, input)
	if err != nil {
		return "", err
	}
	submission.mu.Lock()
	toolEnabled, accepted := submission.toolEnabled, submission.payload
	submission.mu.Unlock()
	if toolEnabled {
		if accepted == "" {
			return "", status_error.RuntimeProtocolIncompatible
		}
		return accepted, nil
	}
	if validate(answer, false) == nil {
		return answer, nil
	}

	// 兼容运行时校正时使用完全相同的证据，拒绝正文不回传给模型。
	correction, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	system += "\nThe previous response failed validation. Correct the JSON using only the allowed fields, actions, and supplied references. Return exactly one JSON object that satisfies the instructions above."
	answer, err = w.generate(correction, selection, waker, chat, use, system, input)
	if err != nil {
		return "", err
	}
	if err := validate(answer, false); err != nil {
		return "", err
	}
	return answer, nil
}
