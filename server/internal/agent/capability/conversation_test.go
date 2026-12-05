package capability

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
)

// TestConversationPostOnlyAcceptsThePublicBody checks that a tool invocation cannot set its own destination, sender, or return address.
func TestConversationPostOnlyAcceptsThePublicBody(t *testing.T) {
	op, found := Find("conversations.messages.post")
	if !found {
		t.Fatal("a conversation worker cannot post a public message")
	}
	if op.Effect != constants.AgentCLIEffectMutation || op.Completion != constants.AgentCLICompletionImmediate {
		t.Fatal("public posting must require a mutation request ID and confirm the committed message")
	}
	if err := op.Validate(map[string]any{"content": "发现一项需要处理的变更。\n\n这是证据。"}); err != nil {
		t.Fatal(err)
	}
	if err := op.Validate(map[string]any{"content": "同行证据", "quoteReply": true}); err != nil {
		t.Fatalf("cannot quote the host-bound input: %v", err)
	}
	if op.Validate(map[string]any{"content": "同行证据", "quoteReply": "true"}) == nil {
		t.Fatal("accepted a non-boolean quote option")
	}
	for _, override := range []string{"conversationId", "workChatId", "executionId", "wakerId", "replyToMessageId"} {
		if op.Validate(map[string]any{"content": "message", override: "other"}) == nil {
			t.Fatalf("accepted a model-supplied %s", override)
		}
	}
	if op.Validate(map[string]any{"content": ""}) == nil {
		t.Fatal("accepted empty public content")
	}
}

func TestPublicHistoryPageUsesWireBytesAndPreservesCursor(t *testing.T) {
	text := strings.Repeat("<&", 10_000)
	page, err := PublicHistoryPage([]PublicHistoryMessage{
		{ID: "old", Content: text, Sequence: 10},
		{ID: "middle", Content: text, Sequence: 20},
		{ID: "new", Content: text, Sequence: 30},
	}, false)
	if err != nil {
		t.Fatal(err)
	}
	data := page.Data.(map[string]any)
	rows := data["messages"].([]json.RawMessage)
	if data["hasMore"] != true || data["nextBeforeSequence"] != int64(20) || len(rows) != 2 {
		t.Fatalf("expected exactly the newest two rows and the oldest returned cursor, got %d rows, cursor=%v", len(rows), data["nextBeforeSequence"])
	}
	var oldest PublicHistoryMessage
	if err := json.Unmarshal(rows[0], &oldest); err != nil || oldest.ID != "middle" || oldest.Content != text {
		t.Fatalf("oldest returned row changed: id=%s, error=%v", oldest.ID, err)
	}
}

func TestPublicHistoryPageCanReadPastAnOversizedMessage(t *testing.T) {
	text := strings.Repeat("🧭<&\n\u0000", 500_000)
	page, err := PublicHistoryPage([]PublicHistoryMessage{
		{ID: "old", Content: strings.Repeat("<&", 20_000), Sequence: 10},
		{ID: "large", Content: text, Sequence: 20},
	}, false)
	if err != nil {
		t.Fatal(err)
	}
	data := page.Data.(map[string]any)
	rows := data["messages"].([]json.RawMessage)
	if data["hasMore"] != true || data["nextBeforeSequence"] != int64(20) || len(rows) != 1 || len(rows[0]) > PublicHistoryRowsBytes {
		t.Fatalf("expected a bounded row and both continuation cursors, got %d rows, cursor=%v", len(rows), data["nextBeforeSequence"])
	}
	var row PublicHistoryMessage
	if err := json.Unmarshal(rows[0], &row); err != nil || row.Content == "" || row.NextContentOffset == 0 {
		t.Fatalf("missing first chunk: id=%s, offset=%d, error=%v", row.ID, row.NextContentOffset, err)
	}
	var full strings.Builder
	full.WriteString(row.Content)
	for offset := row.NextContentOffset; offset != 0; {
		chunk, next, valid := PublicMessageChunk(text, offset)
		if !valid || !utf8.ValidString(chunk) || (next != 0 && next <= offset) {
			t.Fatalf("invalid chunk at offset %d", offset)
		}
		full.WriteString(chunk)
		offset = next
	}
	if full.String() != text {
		t.Fatal("chunked content did not match the original")
	}
	if _, _, valid := PublicMessageChunk(text, 1); valid {
		t.Fatal("accepted an offset inside a code point")
	}
}

// TestConversationHistoryOnlyAcceptsPaging checks that listing history can only narrow its page and cannot choose another conversation.
func TestConversationHistoryOnlyAcceptsPaging(t *testing.T) {
	op, found := Find("conversations.messages.list")
	if !found || op.Effect != constants.AgentCLIEffectRead {
		t.Fatal("a bound worker cannot read its public history")
	}
	if err := op.Validate(map[string]any{"limit": 2, "beforeSequence": 42}); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []map[string]any{
		{"workChatId": "private"}, {"conversationId": "another"}, {"beforeSequence": -1}, {"limit": 0}, {"limit": 101},
	} {
		if op.Validate(invalid) == nil {
			t.Fatalf("accepted unauthorized or invalid history parameters: %v", invalid)
		}
	}
}

func TestConversationPostAttemptsIncludeRejectedCommands(t *testing.T) {
	registry := New(nil)
	defer registry.Close()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	endpoint := "http://127.0.0.1:18080" + constants.AgentCLIPath
	firstPath, activateFirst, finishFirst, err := registry.PrepareConnection(root, "source", endpoint, GrantSpec{
		ExecutionID: "previous",
		Validate:    func(context.Context) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	activateFirst()
	finishFirst()
	denied := false
	attempts := 0
	path, activate, revoke, err := registry.PrepareConnection(root, "source", endpoint, GrantSpec{
		ExecutionID: "work",
		Bindings: []Binding{{Operation: constants.ConversationMessagePostOperation,
			Attempt: func(Request) { attempts++ },
			Receipt: func(context.Context, string) (Result, error) { return Result{}, nil },
			Call: func(context.Context, Request) (Result, error) {
				t.Fatal("invalid command entered publisher")
				return Result{}, nil
			},
		}},
		Validate: func(context.Context) error {
			if denied {
				return status_error.AgentContextUnauthorized
			}
			return nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer revoke()
	activate()
	if path != firstPath {
		t.Fatal("the next turn did not reuse the connection")
	}
	connection, err := ReadConnection(firstPath)
	if err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{"previous execution", "missing execution", "invalid content", "denied grant"} {
		request := httptest.NewRequest(http.MethodPost, constants.AgentCLIPath+"/commands", strings.NewReader(`{"operation":"conversations.messages.post","params":{"content":""},"requestId":"one"}`))
		request.RemoteAddr = "127.0.0.1:12345"
		request.Header.Set("Authorization", "Bearer "+connection.Token)
		request.Header.Set(constants.AgentCLIConnectionHeader, connection.GrantID)
		want := attempts
		switch invalid {
		case "previous execution":
			request.Header.Set(constants.AgentCLIExecutionHeader, "previous")
		case "missing execution":
		default:
			request.Header.Set(constants.AgentCLIExecutionHeader, "work")
			want++
		}
		denied = invalid == "denied grant"
		out := httptest.NewRecorder()
		registry.ServeHTTP(out, request)
		if out.Code < 400 || attempts != want {
			t.Fatalf("%s: status=%d attempts=%d", invalid, out.Code, attempts)
		}
	}
}
