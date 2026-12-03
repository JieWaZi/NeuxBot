package mainconversation

import (
	"context"
	"encoding/json"
	"maps"
	"strings"
	"sync"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
)

type routeSubmissionKey struct{}

// ProjectRouteSubmission 保存一次 Router 回合内经过验证的候选与回执。
type ProjectRouteSubmission struct {
	// resolve 只核对冻结的范围及候选，不执行路由决定。
	resolve func(projectModelOutput) (ProjectRoute, string)
	// mu 保护工具接入状态及首个成功提交。
	mu sync.Mutex
	// usesTools 表示宿主已选结构化入口。
	usesTools bool
	// requestID 是第一个接纳的模型请求标识。
	requestID string
	// payload 保存接纳的规范 JSON，用于辨别完全相同的重放。
	payload string
	// receipt 记录首个接纳的候选回执。
	receipt capability.Result
	// route 是可在回合结束后交给原业务权限校验的计划。
	route ProjectRoute
}

// ProjectRouteSubmissionFromContext 只在本轮路由拥有对应候选上下文时返回提交入口。
func ProjectRouteSubmissionFromContext(ctx context.Context) *ProjectRouteSubmission {
	submission, _ := ctx.Value(routeSubmissionKey{}).(*ProjectRouteSubmission)
	return submission
}

// Binding 在工具路径选定后只接纳 CLI 提交。
func (s *ProjectRouteSubmission) Binding() capability.Binding {
	s.mu.Lock()
	s.usesTools = true
	s.mu.Unlock()
	return capability.Binding{Operation: capability.ProjectRouteSubmit, Call: s.submit, Receipt: s.readReceipt}
}

func (s *ProjectRouteSubmission) result() (ProjectRoute, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.usesTools && s.receipt.CommandID == "" {
		return ProjectRoute{}, true, status_error.RuntimeProtocolIncompatible
	}
	return s.route, s.usesTools, nil
}

func (s *ProjectRouteSubmission) submit(ctx context.Context, request capability.Request) (capability.Result, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return capability.Result{}, err
	}
	payload, err := json.Marshal(request.Params)
	if err != nil {
		return capability.Result{}, status_error.AgentInputInvalid
	}
	if s.receipt.CommandID != "" {
		if request.RequestID != s.requestID || string(payload) != s.payload {
			return capability.Result{}, capability.RejectWithDetails(status_error.AgentCommandRequestConflict,
				"A decision has already been accepted for this turn. Use receipts_get and the original requestId.", map[string]any{"requestId": s.requestID})
		}
		result := s.receipt
		result.Replayed = true
		return result, nil
	}
	if acknowledgment, _ := request.Params["acknowledgment"].(string); strings.ContainsAny(acknowledgment, "\r\n") {
		return capability.Result{}, capability.Reject(status_error.AgentInputInvalid, "Keep acknowledgment on one line.")
	}
	decision, ok := parseProjectModelOutput(string(payload))
	if !ok {
		return capability.Result{}, capability.Reject(status_error.AgentInputInvalid, "Action and arguments do not match. For default, supply only action. For clarify supply message, for resume supply choice, for dispatch supply scope and choice only for project, and for rules supply ruleCommands only if rule management is available.")
	}
	if decision.Action == "rules" {
		if err := validateRouteRuleCommands(decision.RuleCommands); err != nil {
			return capability.Result{}, err
		}
	}
	route, rejection := s.resolve(decision)
	if rejection != "" {
		return capability.Result{}, capability.Reject(status_error.AgentInputInvalid, rejection)
	}
	s.requestID, s.payload = request.RequestID, string(payload)
	s.receipt = capability.Result{CommandID: util.New(), Data: map[string]string{"action": decision.Action}}
	s.route = route
	return s.receipt, nil
}

func (s *ProjectRouteSubmission) readReceipt(_ context.Context, requestID string) (capability.Result, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.receipt.CommandID == "" || s.requestID != requestID {
		return capability.Result{}, status_error.AgentReceiptNotFound
	}
	result := s.receipt
	result.Replayed = true
	return result, nil
}

func validateRouteRuleCommands(commands []RuleRouteCommand) error {
	for _, command := range commands {
		op, found := capability.Find(command.Operation)
		if !found || op.ScopeKind != "routine.rules" {
			return capability.Reject(status_error.AgentInputInvalid, "Use a routine.rules operation listed in the routing tool schema.")
		}
		params := maps.Clone(command.Params)
		if strings.TrimSpace(command.TaskName) != "" {
			if _, supplied := params["taskId"]; supplied || (command.Operation != capability.RuleGet && command.Operation != capability.RuleUpdate && command.Operation != capability.RuleDelete) {
				return capability.Reject(status_error.AgentInputInvalid, "Supply taskName or params.taskId for an existing rule. Do not supply both.")
			}
			params["taskId"] = "name-resolved-after-routing"
		}
		if err := op.Validate(params); err != nil {
			return capability.RejectWithDetails(status_error.AgentInputInvalid, "Correct the parameters of the proposed rule operation.", map[string]any{"operation": command.Operation, "inputSchema": op.InputSchema})
		}
	}
	return nil
}
