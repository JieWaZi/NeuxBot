package cli

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	builtinskills "github.com/JieWaZi/NeuxBot/server/internal/skills/builtin"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	workflowdsl "github.com/JieWaZi/NeuxBot/server/internal/workflow/dsl"
	workflowfiles "github.com/JieWaZi/NeuxBot/server/internal/workflow/files"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMCPAutomaticReportCanCorrectRejectedInput(t *testing.T) {
	ctx := t.Context()
	registry := capability.New(builtinskills.Guide)
	defer registry.Close()
	endpoint := httptest.NewServer(registry)
	defer endpoint.Close()
	directory, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	path, activate, finish, err := registry.PrepareConnection(directory, "automatic-report", endpoint.URL+constants.AgentCLIPath, capability.GrantSpec{
		ExecutionID: "scheduled-turn",
		Validate:    func(context.Context) error { return nil },
		Bindings: []capability.Binding{{
			Operation: constants.AutomaticReportSubmitOperation,
			Call: func(_ context.Context, request capability.Request) (capability.Result, error) {
				calls.Add(1)
				if request.RequestID != "run-report-01" || request.Params["content"] != "Release notes are available." {
					t.Errorf("corrected request arrived with different identity or content: %+v", request)
				}
				return capability.Result{CommandID: "report-accepted", Data: map[string]any{"outcome": "report", "messageId": "report-message"}}, nil
			},
			Receipt: func(context.Context, string) (capability.Result, error) {
				return capability.Result{}, status_error.AgentReceiptNotFound
			},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer finish()
	activate()
	bridge, err := newMCPServer(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	serverTransport, clientTransport := mcp.NewInMemoryTransports()
	server, err := bridge.Connect(ctx, serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	session, err := mcp.NewClient(&mcp.Implementation{Name: "automatic-report-test", Version: "1"}, nil).Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	listing, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	const reportTool = "routine_reports_submit"
	var inputSchema any
	for _, tool := range listing.Tools {
		if tool.Name == reportTool {
			inputSchema = tool.InputSchema
		}
	}
	if inputSchema == nil {
		t.Fatal("automatic report tool missing")
	}
	call := func(name string, arguments map[string]any) capability.Response {
		t.Helper()
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: arguments})
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(result.StructuredContent)
		if err != nil {
			t.Fatal(err)
		}
		var response capability.Response
		if err := json.Unmarshal(raw, &response); err != nil || result.IsError == response.OK {
			t.Fatalf("invalid MCP response: %s / %v", raw, err)
		}
		return response
	}
	guide := call("guide", map[string]any{"guideId": capability.AutomaticTasksGuide})
	data, _ := guide.Data.(map[string]any)
	guideText, _ := data["content"].(string)
	if !guide.OK || !strings.Contains(guideText, `"requestId":"run-report-01"`) {
		t.Fatalf("bundled guide lacks a complete MCP report example: %+v", guide.Error)
	}
	for _, arguments := range []map[string]any{
		{"outcome": "no_changes"},
		{"outcome": "report", "content": "Release notes are available."},
		{"outcome": "no_changes", "requestId": "bad id"},
	} {
		response := call(reportTool, arguments)
		failure := response.Error
		if failure == nil || failure.Code != status_error.AgentInputInvalid.Key() || failure.EffectState != "not_accepted" ||
			failure.Details["field"] != "requestId" || !strings.Contains(failure.Message, "requestId") ||
			failure.Details["describeCommand"] != nil || !reflect.DeepEqual(failure.Details["inputSchema"], inputSchema) || calls.Load() != 0 {
			t.Fatalf("MCP did not identify the unaccepted request ID error and advertised schema: %+v", failure)
		}
	}
	invalidBody := call(reportTool, map[string]any{"outcome": "report", "requestId": "run-report-01"})
	if invalidBody.Error == nil || !reflect.DeepEqual(invalidBody.Error.Details["inputSchema"], inputSchema) || calls.Load() != 0 {
		t.Fatalf("invalid report body did not return the MCP schema before sending: %+v", invalidBody.Error)
	}
	response := call(reportTool, map[string]any{"outcome": "report", "content": "Release notes are available.", "requestId": "run-report-01"})
	if !response.OK || response.CommandID != "report-accepted" || calls.Load() != 1 {
		t.Fatalf("corrected report did not submit exactly once: %+v / %d", response, calls.Load())
	}
}

func TestMCPBridgeStartsBeforeAdmissionWithoutEnablingCalls(t *testing.T) {
	registry := capability.New(nil)
	defer registry.Close()
	var admitted atomic.Bool
	var calls atomic.Int32
	grant, activate, revoke, err := registry.Prepare(capability.GrantSpec{
		ExecutionID: "preparing-turn",
		Validate: func(context.Context) error {
			if !admitted.Load() {
				return status_error.AgentContextUnauthorized
			}
			return nil
		},
		Bindings: []capability.Binding{
			{Operation: "workflow.source.get", Call: func(context.Context, capability.Request) (capability.Result, error) {
				calls.Add(1)
				return capability.Result{Data: map[string]any{"workflowId": "bound", "source": "draft"}}, nil
			}},
			{Operation: constants.WorkTicketReportOperation,
				Call: func(context.Context, capability.Request) (capability.Result, error) {
					return capability.Result{}, nil
				},
				Receipt: func(context.Context, string) (capability.Result, error) {
					return capability.Result{}, nil
				},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer revoke()
	endpoint := httptest.NewServer(registry)
	defer endpoint.Close()
	directory, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path, err := capability.WriteConnection(directory, "connection.json", capability.Connection{
		ProtocolVersion: constants.AgentCLIProtocolVersion, Endpoint: endpoint.URL + constants.AgentCLIPath,
		CoreEpoch: grant.Epoch, GrantID: grant.ID, Token: grant.Token,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Native session opening can initialize MCP before the durable turn admission.
	bridge, err := newMCPServer(t.Context(), path)
	if err != nil {
		t.Fatalf("MCP bootstrap rejected the prepared grant before admission: %v", err)
	}
	a, b := mcp.NewInMemoryTransports()
	serverSession, err := bridge.Connect(t.Context(), a, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer serverSession.Close()
	session, err := mcp.NewClient(&mcp.Implementation{Name: "pre-admission", Version: "1"}, nil).Connect(t.Context(), b, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	listing, err := session.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	found, foundReport := false, false
	for _, tool := range listing.Tools {
		found = found || tool.Name == "workflow_source_get"
		if tool.Name == "work_tickets_report" {
			foundReport = true
			if tool.Title != tool.Name || tool.Annotations == nil || tool.Annotations.ReadOnlyHint {
				t.Fatalf("native approval identity or report mutation annotation lost: %+v", tool)
			}
		}
		if tool.Name == "workflow_source_save" {
			t.Fatal("bootstrap exposed an unbound operation")
		}
	}
	if !found || !foundReport {
		t.Fatal("prepared operation missing from MCP tool index")
	}
	call := func(name string) *mcp.CallToolResult {
		t.Helper()
		result, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: map[string]any{}})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	for _, name := range []string{"capabilities", "workflow_source_get"} {
		if result := call(name); !result.IsError || calls.Load() != 0 {
			t.Fatalf("unadmitted execution accessed %s: %+v", name, result)
		}
	}
	activate()
	if result := call("workflow_source_get"); !result.IsError || calls.Load() != 0 {
		t.Fatal("activation bypassed execution identity validation")
	}
	admitted.Store(true)
	if result := call("workflow_source_get"); result.IsError || calls.Load() != 1 {
		t.Fatalf("admitted execution could not use the initialized bridge: %+v", result)
	}
	revoke()
	if result := call("workflow_source_get"); !result.IsError || calls.Load() != 1 {
		t.Fatal("revoked execution retained business access")
	}
	if _, err := newMCPServer(t.Context(), path); !errors.Is(err, status_error.AgentContextUnauthorized) {
		t.Fatalf("revoked grant could bootstrap a new bridge: %v", err)
	}
}

func TestMCPBridgePreservesPreDispatchValidationFailure(t *testing.T) {
	registry := capability.New(nil)
	defer registry.Close()
	var failValidation atomic.Bool
	grant, activate, revoke, err := registry.Prepare(capability.GrantSpec{ExecutionID: "save-execution", Validate: func(context.Context) error {
		if failValidation.Load() {
			return status_error.DatabaseError
		}
		return nil
	}, Bindings: []capability.Binding{{Operation: "workflow.source.save", Call: func(context.Context, capability.Request) (capability.Result, error) {
		t.Error("pre-dispatch failure must not reach the mutation")
		return capability.Result{}, nil
	}, Receipt: func(context.Context, string) (capability.Result, error) {
		t.Error("pre-dispatch failure must not query a mutation receipt")
		return capability.Result{}, nil
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	activate()
	defer revoke()
	httpServer := httptest.NewServer(registry)
	defer httpServer.Close()
	directory, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path, err := capability.WriteConnection(directory, "save.json", capability.Connection{ProtocolVersion: constants.AgentCLIProtocolVersion, Endpoint: httpServer.URL + constants.AgentCLIPath, CoreEpoch: grant.Epoch, GrantID: grant.ID, Token: grant.Token})
	if err != nil {
		t.Fatal(err)
	}
	bridge, err := newMCPServer(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	a, b := mcp.NewInMemoryTransports()
	serverSession, err := bridge.Connect(context.Background(), a, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer serverSession.Close()
	peer := mcp.NewClient(&mcp.Implementation{Name: "validation-failure-test", Version: "1"}, nil)
	session, err := peer.Connect(context.Background(), b, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	listing, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	var outputSchema map[string]any
	for _, tool := range listing.Tools {
		if tool.Name == "workflow_source_save" {
			raw, _ := json.Marshal(tool.OutputSchema)
			if err := json.Unmarshal(raw, &outputSchema); err != nil {
				t.Fatal(err)
			}
		}
	}
	if outputSchema == nil {
		t.Fatal("bound save tool missing")
	}
	failValidation.Store(true)
	result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "workflow_source_save", Arguments: map[string]any{"requestId": "save-once", "source": "return true;", "expectedRevisionId": "head"}})
	if err != nil {
		t.Fatalf("MCP schema masked the original validation failure: %v", err)
	}
	raw, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var wire any
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatal(err)
	}
	if err := workflowdsl.ValidateJSON(outputSchema, wire); err != nil {
		t.Fatalf("validation failure violates advertised MCP output schema: %v response=%s", err, raw)
	}
	var response capability.Response
	if err := json.Unmarshal(raw, &response); err != nil {
		t.Fatal(err)
	}
	if !result.IsError || response.OK || response.Operation != "workflow.source.save" || response.Error == nil || response.Error.Code != status_error.DatabaseError.Key() || response.Error.EffectState != "not_accepted" || response.Error.RetryAdvice != "none" {
		t.Fatalf("original failure or acceptance state changed at MCP bridge: %s", raw)
	}
}

func TestMCPBridgeReusesConnectionAcrossExecutionScopes(t *testing.T) {
	workspace, err := workflowfiles.PrepareWorkspace(t.TempDir(), util.New(), "")
	if err != nil {
		t.Fatal(err)
	}
	registry := capability.New(nil)
	defer registry.Close()
	httpServer := httptest.NewServer(registry)
	defer httpServer.Close()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	path, activate, finish, err := registry.PrepareConnection(dir, "workflow-authoring", httpServer.URL+constants.AgentCLIPath, capability.GrantSpec{ExecutionID: "first", SharedLocalToken: true, Validate: func(context.Context) error { return nil }, Bindings: []capability.Binding{{Operation: "workflow.source.get", Call: func(_ context.Context, req capability.Request) (capability.Result, error) {
		calls++
		return capability.Result{Data: map[string]any{"workflowId": "bound", "source": "source", "workspace": workspace}}, nil
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	activate()
	defer finish()
	bridge, err := newMCPServer(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	a, b := mcp.NewInMemoryTransports()
	serverSession, err := bridge.Connect(context.Background(), a, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer serverSession.Close()
	peer := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := peer.Connect(context.Background(), b, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	listing, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, tool := range listing.Tools {
		if tool.Name == "workflow_source_get" {
			found = true
		}
		if tool.Name == "workflow_source_save" {
			t.Fatal("unbound write tool exposed")
		}
	}
	if !found {
		t.Fatal("bound source tool missing")
	}
	call := func() *mcp.CallToolResult {
		result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "workflow_source_get", Arguments: map[string]any{}})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	result := call()
	if result.IsError || calls != 1 {
		t.Fatalf("call=%+v count=%d", result, calls)
	}
	body, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var response capability.Response
	if err := json.Unmarshal(body, &response); err != nil {
		t.Fatal(err)
	}
	data := response.Data.(map[string]any)
	received, ok := data["workspace"].(map[string]any)
	if !ok || received["rootDirectory"] != workspace.RootDirectory || received["scriptsDirectory"] != workspace.ScriptsDirectory || received["temporaryDirectory"] != workspace.TemporaryDirectory {
		t.Fatalf("MCP lost the host-owned storage layout: %s", body)
	}
	finish()
	if result := call(); !result.IsError || calls != 1 {
		t.Fatal("finished execution retained MCP access")
	}
	nextPath, activateNext, finishNext, err := registry.PrepareConnection(dir, "workflow-authoring", httpServer.URL+constants.AgentCLIPath, capability.GrantSpec{ExecutionID: "second", SharedLocalToken: true, Validate: func(context.Context) error { return nil }, Bindings: []capability.Binding{{Operation: "workflow.source.get", Call: func(context.Context, capability.Request) (capability.Result, error) {
		calls++
		return capability.Result{Data: map[string]any{"workflowId": "bound", "source": "second-source", "workspace": workspace}}, nil
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	if nextPath != path {
		t.Fatal("continued execution changed the MCP connection path")
	}
	activateNext()
	defer finishNext()
	finish()
	result = call()
	raw, _ := json.Marshal(result.StructuredContent)
	if result.IsError || calls != 2 {
		t.Fatalf("hot session did not pick up current execution scope: %s calls=%d", raw, calls)
	}
	finishNext()
	if result := call(); !result.IsError || calls != 2 {
		t.Fatal("second finished execution retained MCP access")
	}
}

func TestMCPBridgeReturnsSavedRevisionWithManifestDigest(t *testing.T) {
	registry := capability.New(nil)
	defer registry.Close()
	receipt := workflowdsl.SaveReceipt{DefinitionID: "workflow", RevisionID: "revision", Ordinal: 2, SourceDigest: "source-digest", ManifestDigest: "canvas-digest"}
	encoded, err := json.Marshal(receipt)
	if err != nil {
		t.Fatal(err)
	}
	var data map[string]any
	if err := json.Unmarshal(encoded, &data); err != nil {
		t.Fatal(err)
	}
	data["saved"] = true
	calls := 0
	grant, activate, revoke, err := registry.Prepare(capability.GrantSpec{ExecutionID: "save-execution", Validate: func(context.Context) error { return nil }, Bindings: []capability.Binding{{Operation: "workflow.source.save", Call: func(_ context.Context, request capability.Request) (capability.Result, error) {
		calls++
		if request.RequestID != "save-once" {
			t.Errorf("request identity changed: %+v", request)
		}
		return capability.Result{CommandID: "command", Data: data}, nil
	}, Receipt: func(context.Context, string) (capability.Result, error) {
		return capability.Result{CommandID: "command", Data: data}, nil
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	activate()
	defer revoke()
	httpServer := httptest.NewServer(registry)
	defer httpServer.Close()
	directory, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path, err := capability.WriteConnection(directory, "save.json", capability.Connection{ProtocolVersion: constants.AgentCLIProtocolVersion, Endpoint: httpServer.URL + constants.AgentCLIPath, CoreEpoch: grant.Epoch, GrantID: grant.ID, Token: grant.Token})
	if err != nil {
		t.Fatal(err)
	}
	bridge, err := newMCPServer(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	a, b := mcp.NewInMemoryTransports()
	serverSession, err := bridge.Connect(context.Background(), a, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer serverSession.Close()
	peer := mcp.NewClient(&mcp.Implementation{Name: "save-test", Version: "1"}, nil)
	session, err := peer.Connect(context.Background(), b, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	listing, err := session.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	var outputSchema map[string]any
	for _, tool := range listing.Tools {
		if tool.Name == "workflow_source_save" {
			raw, _ := json.Marshal(tool.OutputSchema)
			if err := json.Unmarshal(raw, &outputSchema); err != nil {
				t.Fatal(err)
			}
		}
	}
	if outputSchema == nil {
		t.Fatal("save tool missing output schema")
	}
	result, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: "workflow_source_save", Arguments: map[string]any{"requestId": "save-once", "source": "return true;", "expectedRevisionId": "head"}})
	if err != nil {
		t.Fatalf("saved revision rejected by MCP output schema: %v", err)
	}
	if result.IsError || calls != 1 {
		t.Fatalf("MCP reports error after successful save: result=%+v calls=%d", result, calls)
	}
	raw, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var wire any
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatal(err)
	}
	if err := workflowdsl.ValidateJSON(outputSchema, wire); err != nil {
		t.Fatalf("actual MCP response violates its advertised output schema: %v", err)
	}
	var response capability.Response
	if err := json.Unmarshal(raw, &response); err != nil {
		t.Fatal(err)
	}
	returned, ok := response.Data.(map[string]any)
	if !response.OK || !ok || returned["saved"] != true || returned["manifestDigest"] != receipt.ManifestDigest || returned["revisionId"] != receipt.RevisionID {
		t.Fatalf("save receipt changed: %s", raw)
	}
}
