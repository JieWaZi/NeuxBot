package cli

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/spf13/cobra"
)

// mcpWriter forwards the injected command output stream to protocol transport without closing host-owned streams.
type mcpWriter struct {
	// Writer is the output stream carrying only MCP frames.
	io.Writer
}

func (mcpWriter) Close() error { return nil }

func (r *runner) mcpCommand() *cobra.Command {
	root := &cobra.Command{Use: "mcp", Short: "Expose the current execution's capabilities over MCP"}
	var contextFile string
	serve := &cobra.Command{Use: "serve", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		r.entered = true
		server, err := newMCPServer(cmd.Context(), contextFile)
		if err != nil {
			return err
		}
		reader, ok := r.streams.In.(io.ReadCloser)
		if !ok {
			reader = io.NopCloser(r.streams.In)
		}
		if err := server.Run(cmd.Context(), &mcp.IOTransport{Reader: reader, Writer: mcpWriter{r.streams.Out}}); err != nil && cmd.Context().Err() == nil {
			return status_error.AgentConnectionUnavailable
		}
		return nil
	}}
	serve.Flags().StringVar(&contextFile, "context", "", "Use the host-provided MCP connection file")
	root.AddCommand(serve)
	return root
}

// newMCPServer binds the resident host connection and its tool catalog once.
func newMCPServer(ctx context.Context, path string) (*mcp.Server, error) {
	connection, err := capability.ReadConnection(path)
	if err != nil {
		return nil, err
	}
	bound := client{connection: connection}
	response, err := bound.request(ctx, http.MethodGet, constants.AgentCLIMCPCatalogPath, nil, false, 5*time.Second)
	if err != nil {
		return nil, err
	}
	if !response.OK {
		return nil, status_error.AgentContextUnauthorized
	}
	var available struct {
		// Operations contains callable identities frozen by Core for the current grant.
		Operations []capability.Operation `json:"operations"`
	}
	encoded, err := json.Marshal(response.Data)
	if err != nil || json.Unmarshal(encoded, &available) != nil {
		return nil, status_error.AgentConnectionUnavailable
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "NeuxBot", Version: constants.ApplicationVersion}, nil)
	for _, entry := range available.Operations {
		op, ok := capability.Find(entry.ID)
		if !ok {
			return nil, status_error.AgentConnectionUnavailable
		}
		tool := &mcp.Tool{Name: strings.ReplaceAll(op.ID, ".", "_"), Description: op.Summary,
			InputSchema: op.MCPInputSchema(), OutputSchema: op.MCPOutputSchema(), Annotations: &mcp.ToolAnnotations{ReadOnlyHint: op.Effect == constants.AgentCLIEffectRead}}
		if op.ID == constants.WorkTicketReportOperation {
			// Older Codex app servers carry the tool's title in approval metadata without its name.
			tool.Title = tool.Name
		}
		server.AddTool(tool, func(ctx context.Context, request *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			params := map[string]any{}
			raw := request.Params.Arguments
			if len(raw) == 0 {
				raw = json.RawMessage(`{}`)
			}
			if json.Unmarshal(raw, &params) != nil || params == nil {
				return mcpResponse(capability.ErrorResponse(op.ID, status_error.AgentInputInvalid)), nil
			}
			requestID, _ := params["requestId"].(string)
			mutation := op.Effect != constants.AgentCLIEffectRead
			if mutation {
				delete(params, "requestId")
				if !capability.ValidRequestID(requestID) {
					return mcpResponse(capability.ErrorResponse(op.ID, status_error.AgentInputInvalid)), nil
				}
			}
			if err := op.Validate(params); err != nil {
				return mcpResponse(capability.ErrorResponse(op.ID, err)), nil
			}
			input := capability.Request{Operation: op.ID, RequestID: requestID, Params: params}
			if op.ID == "workflow.runs.start" {
				cwd, err := os.Getwd()
				if err != nil {
					return mcpResponse(capability.ErrorResponse(op.ID, status_error.AgentInputInvalid)), nil
				}
				input.CWD = cwd
			}
			result, err := bound.request(ctx, http.MethodPost, "/commands", input, mutation, 65*time.Second)
			if err != nil {
				result = capability.ErrorResponse(op.ID, err)
			}
			// Core authorization may run before command parsing; bridge the known tool identity without rewriting the original error or effect state.
			if result.Operation == "" {
				result.Operation = op.ID
			}
			return mcpResponse(result), nil
		})
	}
	// Discovery and receipts expose existing Core read ports without creating business operations or grants.
	for _, entry := range []struct {
		// name is the stable protocol tool name.
		name string
		// description describes the tool's purpose.
		description string
		// schema contains transport read parameters.
		schema map[string]any
		// path maps validated parameters to the sole Core read entry point.
		path func(map[string]any) string
	}{
		{"capabilities", "List operations authorized for this execution.", map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": false}, func(map[string]any) string { return "/capabilities" }},
		{"guide", "Read one authorized task guide.", map[string]any{"type": "object", "properties": map[string]any{"guideId": map[string]any{"type": "string", "minLength": 1}}, "required": []string{"guideId"}, "additionalProperties": false}, func(p map[string]any) string { return "/guides/" + url.PathEscape(p["guideId"].(string)) }},
		{"receipts_get", "Query the original mutation receipt; never start a replacement operation after a timeout.", map[string]any{"type": "object", "properties": map[string]any{"operation": map[string]any{"type": "string", "minLength": 1}, "requestId": capability.RequestIDSchema()}, "required": []string{"operation", "requestId"}, "additionalProperties": false}, func(p map[string]any) string { return receiptPath(p["operation"].(string), p["requestId"].(string)) }},
	} {
		server.AddTool(&mcp.Tool{Name: entry.name, Description: entry.description, InputSchema: entry.schema, Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true}}, func(ctx context.Context, request *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			params := map[string]any{}
			raw := request.Params.Arguments
			if len(raw) == 0 {
				raw = json.RawMessage(`{}`)
			}
			op := capability.Operation{InputSchema: entry.schema}
			if json.Unmarshal(raw, &params) != nil || params == nil || op.Validate(params) != nil {
				return mcpResponse(capability.ErrorResponse(entry.name, status_error.AgentInputInvalid)), nil
			}
			result, err := bound.request(ctx, http.MethodGet, entry.path(params), nil, false, 35*time.Second)
			if err != nil {
				result = capability.ErrorResponse(entry.name, err)
			}
			return mcpResponse(result), nil
		})
	}
	return server, nil
}

func mcpResponse(response capability.Response) *mcp.CallToolResult {
	data, _ := json.Marshal(response)
	return &mcp.CallToolResult{StructuredContent: response, Content: []mcp.Content{&mcp.TextContent{Text: string(data)}}, IsError: !response.OK}
}
