package agent_test

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
)

func TestThreadRestrictedTextRequiresNativeMCPBeforeSubmitting(t *testing.T) {
	for _, status := range []string{"connected", "failed"} {
		t.Run(status, func(t *testing.T) {
			lifecycle, _, request, trace := newTurnFixture(t, constants.RuntimeIDClaude)
			configureThreadFixture(&request, trace)
			request.Connection.Launch.Environment["THREAD_FIXTURE_ROUTING_MCP"] = status
			admitted := 0
			released := 0
			_, err := lifecycle.GenerateText(t.Context(), agent.TextRequest{
				Connection: request.Connection, Ephemeral: true, ScratchRoot: t.TempDir(),
				Messages: []agent.TextMessage{{Role: "system", Content: "only use the routing tool"}, {Role: "user", Content: "route this input"}},
				BeforeSubmit: func(context.Context) error {
					admitted++
					return nil
				},
				RestrictedTools: &agent.RestrictedTextTools{
					AcquireResources: func(context.Context, agent.ResourceSelection) (agent.ResourceLease, error) {
						return agent.ResourceLease{MCPServers: []agent.AgentMCPServer{{
							Name: constants.AgentCLIMCPServerName, Transport: "stdio", Command: request.Connection.Launch.Executable,
						}}, Close: func(context.Context) error {
							released++
							return nil
						}}, nil
					},
					Approve: func(context.Context, agent.AgentScope, agent.AgentApproval) (string, error) { return "", nil },
				},
			})
			wire, readErr := os.ReadFile(trace)
			log := string(wire)
			if readErr != nil || !strings.Contains(log, "--tools=") || !strings.Contains(log, "--setting-sources=") ||
				!strings.Contains(log, "--strict-mcp-config") || !strings.Contains(log, constants.AgentCLIMCPServerName) || released != 1 {
				t.Fatalf("native restricted launch or cleanup = %s %v; released=%d, error=%v", log, readErr, released, err)
			}
			if status == "connected" {
				if err != nil || admitted != 1 || !strings.Contains(log, "route this input") {
					t.Fatalf("verified MCP did not allow one native turn: admitted=%d, error=%v, wire=%s", admitted, err, log)
				}
			} else if !errors.Is(err, status_error.RuntimePolicyUnsupported) || admitted != 0 || strings.Contains(log, "route this input") {
				t.Fatalf("unverified MCP reached the native prompt: admitted=%d, error=%v, wire=%s", admitted, err, log)
			}
		})
	}
}
