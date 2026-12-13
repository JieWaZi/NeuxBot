package global

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/cli"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMainConversationRouterRepairsInOneToolTurnAndConsumesFirstReceipt(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	registry := capability.New(nil)
	defer registry.Close()
	server := httptest.NewServer(registry)
	defer server.Close()
	port := server.Listener.Addr().(*net.TCPAddr).Port
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(constants.AgentCLIBinaryEnvironment, binary)
	oldConfig, oldRegistry := Config, AgentCapabilities
	Config, AgentCapabilities = &Configuration{DataDirectory: t.TempDir()}, registry
	Config.Server.Port = port
	defer func() { Config, AgentCapabilities = oldConfig, oldRegistry }()

	calls, admissions := 0, 0
	var connectionPath string
	model := func(ctx context.Context, system, _ string) (string, error) {
		calls++
		prompt := mainConversationRouterToolInstructions(system)
		if !strings.Contains(prompt, "routing_decisions_submit") || !strings.Contains(prompt, "receipts_get") || strings.Contains(prompt, "Return exactly one JSON object") {
			t.Fatalf("tool instructions disagree with the live contract: %s", prompt)
		}
		submission := mainconversation.ProjectRouteSubmissionFromContext(ctx)
		tools, authorize, err := mainConversationRouterTools(ctx, "conversation", "partner", submission, func(context.Context) error {
			admissions++
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		lease, err := tools.AcquireResources(ctx, agent.ResourceSelection{})
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if err := lease.Close(ctx); err != nil {
				t.Error(err)
			}
		}()
		bridge := lease.MCPServers[0]
		connectionPath = bridge.Arguments[3]
		session := connectRouterTestMCP(t, ctx, bridge.Arguments)
		defer session.Close()
		listing, err := session.ListTools(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		const submit = "routing_decisions_submit"
		names := map[string]bool{}
		for _, tool := range listing.Tools {
			names[tool.Name] = true
		}
		if len(names) != 4 || !names[submit] || !names["guide"] || !names["capabilities"] || !names["receipts_get"] {
			t.Fatalf("unexpected tool grant: %+v", names)
		}
		call := func(name string, arguments map[string]any) capability.Response {
			t.Helper()
			result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: arguments})
			if err != nil || len(result.Content) != 1 {
				t.Fatalf("%s call = %+v, %v", name, result, err)
			}
			content, ok := result.Content[0].(*mcp.TextContent)
			var response capability.Response
			if !ok || json.Unmarshal([]byte(content.Text), &response) != nil {
				t.Fatalf("%s response = %+v", name, result)
			}
			return response
		}
		decision := map[string]any{"action": "dispatch", "scope": "project", "choice": 1, "requestId": "route-original"}
		receiptKey := map[string]any{"operation": capability.ProjectRouteSubmit, "requestId": "route-original"}
		assertRouterToolError(t, call(submit, decision), status_error.AgentContextUnauthorized, "")
		if err := authorize(ctx); err != nil {
			t.Fatal(err)
		}
		decision["choice"] = "wrong type"
		assertRouterToolError(t, call(submit, decision), status_error.AgentInputInvalid, "")
		decision["choice"] = 2
		assertRouterToolError(t, call(submit, decision), status_error.AgentInputInvalid, "did not authorize")
		assertRouterToolError(t, call("receipts_get", receiptKey), status_error.AgentReceiptNotFound, "")
		decision["choice"] = 1
		accepted := call(submit, decision)
		if !accepted.OK || accepted.CommandID == "" || accepted.Replayed || accepted.Completion != constants.AgentCLICompletionCandidate {
			t.Fatalf("submission was not accepted as a proposal: %+v", accepted)
		}
		for _, replay := range []capability.Response{call("receipts_get", receiptKey), call(submit, decision)} {
			if !replay.OK || !replay.Replayed || replay.CommandID != accepted.CommandID {
				t.Fatalf("lost response was not recovered from the original receipt: %+v", replay)
			}
		}
		decision["requestId"] = "new-request-after-success"
		assertRouterToolError(t, call(submit, decision), status_error.AgentCommandRequestConflict, "already been accepted")
		const prefix = "mcp__" + constants.AgentCLIMCPServerName + "__"
		choices := []agent.AgentApprovalOption{{ID: "once", Kind: "allow_once"}}
		for name, want := range map[string]string{prefix + submit: "once", prefix + "receipts_get": "once", prefix + "conversations_messages_post": "", "Bash": ""} {
			got, err := tools.Approve(ctx, agent.AgentScope{}, agent.AgentApproval{NativeToolName: name, Options: choices})
			if err != nil || got != want {
				t.Fatalf("native approval %q = %q, %v", name, got, err)
			}
		}
		return `{"action":"default"}`, nil
	}
	result, err := mainconversation.RouteProject(ctx, model, mainconversation.ProjectRoutingInput{
		Content: "在恢复项目处理备份。", Projects: []models.Project{{ID: "project-one", Name: "恢复项目"}, {ID: "unselected", Name: "其他项目"}},
	})
	if err != nil || result.ProjectID != "project-one" || result.Default || calls != 1 || admissions != 1 {
		t.Fatalf("accepted route = %+v, %v, model calls=%d admissions=%d", result, err, calls, admissions)
	}
	if _, err := os.Stat(connectionPath); !os.IsNotExist(err) {
		t.Fatalf("proposal grant was retained after the turn: %v", err)
	}
}

func connectRouterTestMCP(t *testing.T, ctx context.Context, arguments []string) *mcp.ClientSession {
	t.Helper()
	serverIn, clientOut := io.Pipe()
	clientIn, serverOut := io.Pipe()
	t.Cleanup(func() {
		_ = serverIn.Close()
		_ = clientIn.Close()
		_ = serverOut.Close()
		_ = clientOut.Close()
	})
	go func() {
		defer serverOut.Close()
		cli.Execute(ctx, arguments, cli.IO{In: serverIn, Out: serverOut, Err: io.Discard})
	}()
	client := mcp.NewClient(&mcp.Implementation{Name: "router-fixture", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.IOTransport{Reader: clientIn, Writer: clientOut}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return session
}

func assertRouterToolError(t *testing.T, response capability.Response, expected status_error.StatusError, detail string) {
	t.Helper()
	if response.OK || response.Error == nil || response.Error.Code != expected.Key() || !strings.Contains(response.Error.Message, detail) {
		t.Fatalf("expected %s with detail %q, got %+v", expected.Key(), detail, response.Error)
	}
}

func TestMainDispatchReceiptRequiresConfirmedQueueState(t *testing.T) {
	row := models.MainConversationInputReceipt{PublicMessageID: "assignment", WorkChatID: "worker", AssistantDispatch: true}
	for _, status := range []constants.MainConversationInputStatus{constants.MainConversationInputFailed, constants.MainConversationInputUncertain, ""} {
		row.Status = status
		if result, err := mainDispatchReceipt(t.Context(), row, true); err == nil || result.Data != nil {
			t.Fatalf("unexpected receipt for %s: %+v, %v", status, result, err)
		}
	}
	row.Status = constants.MainConversationInputQueued
	result, err := mainDispatchReceipt(t.Context(), row, true)
	if err != nil || !result.Replayed || result.CommandID != row.PublicMessageID {
		t.Fatalf("missing replay: %+v, %v", result, err)
	}
	data := result.Data.(map[string]any)
	if data["status"] != string(row.Status) || data["ticketId"] != row.PublicMessageID {
		t.Fatalf("wrong dispatch receipt: %v", data)
	}
	row.TicketReplyID = "existing"
	result, err = mainDispatchReceipt(t.Context(), row, false)
	if err != nil || result.Data.(map[string]any)["ticketId"] != "existing" {
		t.Fatalf("wrong follow-up: %+v, %v", result, err)
	}
}
