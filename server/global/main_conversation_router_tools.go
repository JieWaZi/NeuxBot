package global

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
)

func mainConversationRouterToolInstructions(system string) string {
	system = strings.Replace(system, "Do not use tools, access files, or call the network.", "Use only the supplied routing tool. Do not access files or call the network.", 1)
	system = strings.Replace(system, "Return exactly one JSON decision object.", "Submit one decision through routing_decisions_submit using the live tool schema. The examples below are tool arguments.", 1)
	system = strings.ReplaceAll(system, "return {", "submit {")
	return system + "\n\nUse a stable requestId for this decision. On an input validation error, correct the rejected arguments and retry within this turn. After an unknown outcome, use receipts_get with operation routing.decisions.submit and the original requestId. A successful receipt finishes the routing task. End the turn without publishing a message. The host applies the decision after the turn."
}

func mainConversationRouterTools(
	lifecycle context.Context, conversationID, wakerID string, submission *mainconversation.ProjectRouteSubmission,
	beforeSubmit func(context.Context) error,
) (*agent.RestrictedTextTools, func(context.Context) error, error) {
	if beforeSubmit == nil {
		beforeSubmit = func(ctx context.Context) error {
			return validateMainConversationRouterActor(ctx, conversationID, wakerID)
		}
	}
	return restrictedTextCapability(lifecycle, submission.Binding(), beforeSubmit)
}

// restrictedTextCapability 将一次独立模型调用限制在一个已授权的候选提交工具。
func restrictedTextCapability(lifecycle context.Context, binding capability.Binding, beforeSubmit func(context.Context) error) (*agent.RestrictedTextTools, func(context.Context) error, error) {
	if Config == nil || AgentCapabilities == nil || Config.Server.Port <= 0 {
		return nil, nil, status_error.AgentConnectionUnavailable
	}
	binary, err := filepath.EvalSymlinks(agentBinaryPath())
	if err != nil || !filepath.IsAbs(binary) {
		return nil, nil, status_error.AgentConnectionUnavailable
	}
	if info, err := os.Stat(binary); err != nil || !info.Mode().IsRegular() {
		return nil, nil, status_error.AgentConnectionUnavailable
	}
	dataDirectory, err := filepath.EvalSymlinks(Config.DataDirectory)
	if err != nil || !filepath.IsAbs(dataDirectory) {
		return nil, nil, status_error.AgentContextStorageError
	}
	endpoint := "http://127.0.0.1:" + strconv.Itoa(Config.Server.Port) + constants.AgentCLIPath
	contextRoot := filepath.Join(dataDirectory, constants.AgentCLIContextDirectory)
	var authorized atomic.Bool
	var activate func()
	authorize := func(ctx context.Context) error {
		if activate == nil {
			return status_error.AgentConnectionUnavailable
		}
		if err := beforeSubmit(ctx); err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		authorized.Store(true)
		activate()
		return nil
	}
	const prefix = "mcp__" + constants.AgentCLIMCPServerName + "__"
	toolName := prefix + strings.ReplaceAll(binding.Operation, ".", "_")
	tools := &agent.RestrictedTextTools{
		AcquireResources: func(ctx context.Context, _ agent.ResourceSelection) (agent.ResourceLease, error) {
			if err := ctx.Err(); err != nil {
				return agent.ResourceLease{}, err
			}
			executionID := util.New()
			path, start, revoke, err := AgentCapabilities.PrepareConnection(contextRoot, executionID, endpoint, capability.GrantSpec{
				Lifecycle: lifecycle, ExecutionID: executionID, SingleExecution: true, Bindings: []capability.Binding{binding},
				Validate: func(ctx context.Context) error {
					if !authorized.Load() {
						return status_error.AgentContextUnauthorized
					}
					return ctx.Err()
				},
			})
			if err != nil {
				return agent.ResourceLease{}, err
			}
			lease := agent.ResourceLease{}
			lease.Close = func(context.Context) error {
				authorized.Store(false)
				revoke()
				return nil
			}
			lease.MCPServers = []agent.AgentMCPServer{{
				Name: constants.AgentCLIMCPServerName, Transport: "stdio", Command: binary,
				Arguments: []string{"mcp", "serve", "--context", path},
			}}
			activate = start
			return lease, nil
		},
		Approve: func(_ context.Context, _ agent.AgentScope, request agent.AgentApproval) (string, error) {
			if !authorized.Load() {
				return "", nil
			}
			switch request.NativeToolName {
			case toolName, prefix + "receipts_get", prefix + "capabilities", prefix + "guide":
				for _, option := range request.Options {
					if option.Kind == "allow_once" {
						return option.ID, nil
					}
				}
			}
			return "", nil
		},
	}
	return tools, authorize, nil
}

func validateMainConversationRouterActor(ctx context.Context, conversationID, wakerID string) error {
	if MainConversationService == nil || MainConversationControllerManager == nil {
		return status_error.RuntimeUnavailable
	}
	conversation, err := MainConversationControllerManager.Get(ctx, conversationID)
	if err != nil {
		return err
	}
	return MainConversationService.ValidateRouterActor(ctx, conversation, wakerID)
}
