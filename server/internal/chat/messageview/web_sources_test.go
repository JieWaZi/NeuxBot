package messageview

import (
	"encoding/json"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
)

func TestWebSourcesSafetyAndBounds(t *testing.T) {
	const want = "https://news.example.com/articles/1"
	if got := safeSourceURL("https://user:private@NEWS.example.com/articles/1?signature=private#secret"); got != want {
		t.Fatalf("unexpected URL: %q", got)
	}
	for _, unsafe := range []string{
		"file:///local/file", "javascript:alert(1)", "https://localhost/api", "http://127.0.0.1:8080", "https://example.com:65536/article",
		"https://10.0.0.7", "http://[::1]", "https://api.local/path", "https://host.internal/private", "http://%0d%0a.example.org",
		"https://example.com/%74oken/private", "https://example.com/%250a", "https://example.com/secret/private",
		"https://example.com/abc\nsecret", "https://example.com/sk-abcdefghijklmnopq", "https://example.com/" + strings.Repeat("x", 2048),
	} {
		if got := safeSourceURL(unsafe); got != "" {
			t.Fatalf("unsafe URL retained: %q", got)
		}
	}
	var results []any
	for i := 0; i < maxToolSources+3; i++ {
		results = append(results, map[string]any{"url": want + "/" + strconv.Itoa(i)})
	}
	if got := webResultSources(results); len(got) != maxToolSources || got[0] != want+"/0" {
		t.Fatalf("unexpected sources: %+v", got)
	}
}

func TestWebSourcesPreserveExplicitReplacementsAndMatchReplay(t *testing.T) {
	const input = `{"kind":"fetch","title":"WebSearch","input":{"query":"ACP protocol","action":{"type":"openPage","url":"https://example.org/docs?key=private"}}}`
	const output = `{"output":{"results":[{"url":"https://example.org/docs#private"},{"url":"https://news.example.org/s?sig=private"}],"reasoning":"https://private.example.com","_meta":{"url":"https://private.example.org"}}}`
	const content = `{"content":[{"type":"content","content":{"type":"text","text":"[doc](https://docs.example.org/manual?auth=private)"}},{"type":"content","content":{"type":"resource_link","uri":"https://docs.example.org/link"}}]}`
	builder := NewPublicMessageViewBuilder()
	builder.SeedNativeLiveMessage("exec", 1)
	var final map[string]any
	var live MessageDisplayPart
	for i, step := range []struct {
		// data 是增量或显式替换。
		data string
		// urls 是当前有效的来源。
		urls []string
	}{
		{input, []string{"https://example.org/docs"}},
		{output, []string{"https://example.org/docs", "https://news.example.org/s"}},
		{content, []string{"https://example.org/docs", "https://news.example.org/s", "https://docs.example.org/manual", "https://docs.example.org/link"}},
		{`{"output":null}`, []string{"https://example.org/docs", "https://docs.example.org/manual", "https://docs.example.org/link"}},
		{`{"content":[],"input":null}`, nil},
		{output, []string{"https://example.org/docs", "https://news.example.org/s"}},
		{`{"status":"completed"}`, []string{"https://example.org/docs", "https://news.example.org/s"}},
	} {
		if err := json.Unmarshal([]byte(step.data), &final); err != nil {
			t.Fatal(err)
		}
		increment, err := builder.ApplyNativeIncrement("exec", agent.MessageChange{ContentType: constants.RuntimeEventTypeToolUpdate, ToolCallID: "call", Data: json.RawMessage(step.data), Revision: int64(i + 2)}, 100)
		if err != nil || len(increment.Parts) != 1 {
			t.Fatalf("step %d: %+v %v", i, increment, err)
		}
		live = builder.PublicMessage("exec").DisplayParts[0]
		summary := live.ToolSafeSummary
		if !reflect.DeepEqual(summary, increment.Parts[0].Part.ToolSafeSummary) {
			t.Fatalf("live/summary mismatch at step %d", i)
		}
		if step.urls == nil {
			if summary != nil {
				t.Fatalf("stale sources: %+v", summary)
			}
			continue
		}
		if summary == nil || summary.Domain != "example.org" || !slices.Equal(summary.Sources, step.urls) {
			t.Fatalf("wrong sources at %d: %+v", i, summary)
		}
		encoded, _ := json.Marshal(increment)
		if strings.Contains(string(encoded), "private") {
			t.Fatalf("unsafe increment %s", encoded)
		}
		increment.Parts[0].Part.ToolSafeSummary.Sources[0] = "mutated"
		if summary.Sources[0] == "mutated" || builder.PublicMessage("exec").DisplayParts[0].ToolSafeSummary.Sources[0] == "mutated" {
			t.Fatal("caller changed retained source list")
		}
	}
	data, _ := json.Marshal(final)
	part := agent.MessagePart{Type: constants.RuntimeEventTypeToolUpdate, ToolCallID: "call", Data: data}
	if err := builder.ReplaceStoredContent(agent.StoredMessage{ID: "exec", Parts: []agent.MessagePart{part}}, 9, 100); err != nil {
		t.Fatal(err)
	}
	if got := builder.PublicMessage("exec").DisplayParts[0]; !reflect.DeepEqual(got, live) {
		t.Fatalf("different live and replay: %+v %+v", got, live)
	}
}

func TestWebSourcesIgnoreLocalSearchAndFileBodies(t *testing.T) {
	for _, data := range []string{
		`{"kind":"search","title":"Grep","input":{"pattern":"example"},"output":"https://private.example.org"}`,
		`{"kind":"other","title":"mcp__memory__memory_search","output":{"sources":["https://private.example.org"]}}`,
		`{"kind":"read","title":"Read","content":[{"type":"text","text":"https://private.example.org"}]}`,
	} {
		builder := NewPublicMessageViewBuilder()
		builder.SeedNativeLiveMessage("exec", 1)
		if _, err := builder.ApplyNativeIncrement("exec", agent.MessageChange{ContentType: constants.RuntimeEventTypeToolUpdate, ToolCallID: "call", Data: json.RawMessage(data), Revision: 2}, 100); err != nil {
			t.Fatal(err)
		}
		if summary := builder.PublicMessage("exec").DisplayParts[0].ToolSafeSummary; summary != nil && len(summary.Sources) > 0 {
			t.Fatalf("private result became a source: %+v", summary)
		}
	}
}

func TestWebSourcesNativeCitationsAndQuerySurviveStatusUpdates(t *testing.T) {
	tool := NewPublicMessageViewBuilder()
	tool.SeedNativeLiveMessage("exec", 1)
	for i, data := range []string{
		`{"kind":"search","webSearch":true,"title":"project query","input":null}`,
		`{"input":null,"status":"in_progress"}`,
		`{"status":"completed","output":{"result":{"structuredContent":{"citations":[{"url_citation":{"url":"https://docs.example.org/resource?token=private"}},{"source":{"href":"https://example.org/d#hidden"}}]}}}}`,
	} {
		_, err := tool.ApplyNativeIncrement("exec", agent.MessageChange{ContentType: constants.RuntimeEventTypeToolUpdate, ToolCallID: "call", Data: json.RawMessage(data), Revision: int64(i + 2)}, 100)
		if err != nil {
			t.Fatal(err)
		}
		part := tool.PublicMessage("exec").DisplayParts[0]
		if part.ToolAction != constants.MessageToolActionSearchWeb || !strings.Contains(part.ToolLabel, "project query") {
			t.Fatalf("step %d missing query: %+v", i, part)
		}
		if i == 2 && (part.ToolSafeSummary == nil || !slices.Equal(part.ToolSafeSummary.Sources, []string{"https://docs.example.org/resource", "https://example.org/d"})) {
			t.Fatalf("missing structured citations: %+v", part.ToolSafeSummary)
		}
	}
}

func TestTraceWebSearchReportsOnlyObservedDetails(t *testing.T) {
	for _, tc := range []struct {
		// snapshot 是独立运行时的搜索工具快照。
		snapshot string
		// input 是期望读到的搜索词或动作。
		input string
		// output 是期望读到的搜索返回值。
		output string
	}{
		{`{"kind":"search","title":"webSearch","input":null,"output":null}`, "", ""},
		{`{"kind":"search","title":"user query","input":null,"output":null}`, "user query", ""},
		{`{"kind":"search","title":"webSearch","action":{"type":"search","queries":["native query"]},"results":[{"url":"https://docs.example.org/hello?sig=private"}]}`, "native query", "https://docs.example.org/hello"},
		{`{"kind":"search","rawInput":{"query":"actual query"},"rawOutput":{"elapsedTimeSeconds":1},"content":[{"type":"content","content":{"type":"text","text":"search result"}}]}`, "actual query", "search result"},
		{`{"kind":"search","title":"WebSearch","output":{"query":"returned query","sources":[{"url":"https://docs.example.com/hello?key=private"}]}}`, "returned query", "https://docs.example.com/hello"},
		{`{"kind":"search","input":{"action":{"type":"openPage","url":"https://news.example.org/path?a=private"}},"content":[{"type":"content","content":{"type":"resource_link","uri":"https://docs.example.com/doc?key=private"}}]}`, "https://news.example.org/path", "https://docs.example.com/doc"},
	} {
		in, out := traceToolPreview(constants.RuntimeIDCodex, json.RawMessage(tc.snapshot), 4096)
		if !strings.Contains(in, tc.input) || !strings.Contains(out, tc.output) || (tc.input == "" && in != "") || (tc.output == "" && out != "") || strings.Contains(in+out, "private") {
			t.Fatalf("unexpected web search payload: %q %q", in, out)
		}
	}
}

func TestWebSourcesRecognizeExplicitMCPWebTool(t *testing.T) {
	builder := NewPublicMessageViewBuilder()
	builder.SeedNativeLiveMessage("exec", 1)
	data := json.RawMessage(`{"kind":"other","title":"mcp__research__web_search","output":{"citations":[{"uri":"https://example.org/result?token=private"}]}}`)
	if _, err := builder.ApplyNativeIncrement("exec", agent.MessageChange{ContentType: constants.RuntimeEventTypeToolUpdate, ToolCallID: "call", Data: data, Revision: 2}, 100); err != nil {
		t.Fatal(err)
	}
	part := builder.PublicMessage("exec").DisplayParts[0]
	if part.ToolSafeSummary == nil || !slices.Equal(part.ToolSafeSummary.Sources, []string{"https://example.org/result"}) || part.ToolAction != constants.MessageToolActionCallService {
		t.Fatalf("explicit MCP web source lost: %+v", part)
	}
}
