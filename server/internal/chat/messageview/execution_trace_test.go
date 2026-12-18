package messageview_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversationfixture"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

type traceReader struct {
	// rows 是单轮索引已经定位的检查点。
	rows []agent.ConversationRecord
	// result 是由主输入消费的原生终态。
	result agent.NativeResult
}

func (r traceReader) ReadTurn(context.Context, string, string) ([]agent.ConversationRecord, error) {
	return r.rows, nil
}
func (r traceReader) ReadToolSnapshots(context.Context, []agent.NativeFragmentRange, int) ([]agent.MessageChange, error) {
	panic("summary trace must not read native tool payloads")
}
func (r traceReader) ReadThinkingFragments(context.Context, []agent.NativeFragmentRange) ([]string, error) {
	panic("summary trace must not read native reasoning text")
}
func (r traceReader) ReadNativeResultMetadata(context.Context, agent.NativeResultKey) (agent.NativeResult, error) {
	return r.result, nil
}

func (r *traceReader) add(at int64, c agent.ConversationChange) {
	r.rows = append(r.rows, agent.ConversationRecord{Cursor: int64(len(r.rows) + 1), RecordedAt: at, Change: c})
}

func (r *traceReader) fact(at int64, kind constants.ChatEventType, data string) {
	r.add(at, agent.ConversationChange{Fact: &agent.ChatFact{Type: kind, ExecutionID: "exec", Data: json.RawMessage(data)}})
}

func (r *traceReader) fragment(key string, observation agent.FragmentObservation) {
	r.add(190, agent.ConversationChange{Message: &agent.MessageChange{ExecutionID: "exec", Kind: agent.MessageNativeFragment,
		Fragments: &agent.NativeFragmentRange{Key: agent.NativeResultKey{InvocationID: key}, MessageID: "private-message"}, Observation: &observation}})
}

func (r *traceReader) trace(t *testing.T) messageview.ExecutionTrace {
	t.Helper()
	trace, err := messageview.ReadExecutionTrace(t.Context(), r, "chat", "exec", false)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(trace)
	if err != nil || strings.Contains(string(raw), "private") {
		t.Fatalf("unsafe trace %s, %v", raw, err)
	}
	return trace
}

func TestExecutionTraceParallelWaitsAndTerminal(t *testing.T) {
	var r traceReader
	r.fact(120, constants.ChatEventTypeExecutionCreated, `{"requestedAt":100,"model":"private-model"}`)
	r.fact(120, constants.ChatEventTypeExecutionStarted, `{"startedAt":110}`)
	r.fragment("native", agent.FragmentObservation{StartedAt: 122, LastAt: 126, ContentType: constants.RuntimeEventTypeThinkingDelta})
	tool := func(key, id, kind, status string, at int64) {
		r.fragment(key, agent.FragmentObservation{StartedAt: at, LastAt: at, ToolCallID: id, ToolKind: kind, ToolStatus: status, ContentType: constants.RuntimeEventTypeToolUpdate})
	}
	tool("native", "private-a", "read", "in_progress", 130)
	tool("native", "private-b", "private-kind", "in_progress", 128)
	r.fact(131, constants.ChatEventTypeApprovalRequested, `{"approvalId":"private-wait","toolCallId":"private-a","command":"private-command","locations":[{"path":"private-path"}]}`)
	r.fact(134, constants.ChatEventTypeElicitationRequested, `{"elicitationId":"private-wait","message":"private-question"}`)
	waiting := r.trace(t)
	if waiting.Status != constants.TraceStatusWaiting || waiting.EndedAt != 0 || len(waiting.Spans) != 7 || waiting.Spans[5].ParentID != waiting.Spans[4].ID {
		t.Fatalf("incomplete waits: %+v", waiting)
	}
	r.fact(145, constants.ChatEventTypeApprovalResolved, `{"approvalId":"private-wait","result":"selected","optionKind":"allow_once"}`)
	if r.trace(t).Status != constants.TraceStatusWaiting {
		t.Fatal("the question remains open")
	}
	r.fact(149, constants.ChatEventTypeElicitationResolved, `{"elicitationId":"private-wait","result":"declined","content":{"answer":"private-answer"}}`)
	if r.trace(t).Status != constants.TraceStatusRunning {
		t.Fatal("waiting after all responses")
	}
	tool("native", "private-b", "", "failed", 154)
	tool("native", "private-a", "", "completed", 160)
	tool("native", "private-b", "", "completed", 161)
	tool("other", "private-b", "edit", "in_progress", 162)
	r.fragment("native", agent.FragmentObservation{StartedAt: 164, LastAt: 169, ContentType: constants.RuntimeEventTypeTextDelta})
	r.fragment("native", agent.FragmentObservation{StartedAt: 170, LastAt: 180, ContentType: constants.RuntimeEventTypeTextDelta, Complete: true})
	r.fact(201, constants.ChatEventTypeExecutionCompleted, `{"runtimeEndedAt":195}`)
	tr := r.trace(t)
	if tr.Status != constants.TraceStatusCompleted || tr.Coverage != constants.TraceCoveragePartial || tr.StartedAt != 100 || tr.EndedAt != 201 || tr.Revision <= waiting.Revision || len(tr.Spans) != 9 || tr.TokenUsage != nil {
		t.Fatalf("invalid terminal: %+v", tr)
	}
	expected := []struct {
		// kind 是预期阶段。
		kind constants.TraceSpanKind
		// from 是实际开始时刻。
		from int64
		// to 是实际结束时刻。
		to int64
		// status 是预期终态。
		status constants.TraceStatus
	}{
		{"preparation", 100, 110, "completed"}, {"runtime", 110, 195, "completed"}, {"thinking", 122, 126, "completed"},
		{"tool", 128, 154, "failed"}, {"tool", 130, 160, "completed"}, {"approval", 131, 145, "completed"},
		{"question", 134, 149, "canceled"}, {"tool", 162, 195, "interrupted"}, {"answer", 164, 180, "completed"},
	}
	for i, want := range expected {
		span := tr.Spans[i]
		if span.Kind != want.kind || span.StartedAt != want.from || span.EndedAt != want.to || span.Status != want.status || (i < len(waiting.Spans) && span.ID != waiting.Spans[i].ID) {
			t.Fatalf("span %d: %+v", i, span)
		}
	}
}

func TestExecutionTraceTerminalUsageAndInterruption(t *testing.T) {
	for _, kind := range []constants.ChatEventType{constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCanceled} {
		var r traceReader
		r.fact(11, constants.ChatEventTypeExecutionCreated, `{"requestedAt":1}`)
		r.fact(11, constants.ChatEventTypeExecutionStarted, `{"startedAt":10}`)
		r.fact(12, constants.ChatEventTypeElicitationRequested, `{"elicitationId":"private-pending"}`)
		tokens := int64(17)
		r.result = agent.NativeResult{Key: agent.NativeResultKey{InvocationID: "private-invocation"}, Turn: acpmeta.NativeTurn{ConsumedInputIDs: []string{"input"}, Usage: &acpmeta.TurnUsage{Source: "private-source", OutputTokens: &tokens}}}
		r.add(13, agent.ConversationChange{Input: &agent.HostInput{ExecutionID: "exec", AssistantMessageID: "exec", HostInvocationID: "host", AdapterInputID: "input"}})
		r.add(14, agent.ConversationChange{Consumption: &agent.InputConsumption{HostInvocationID: "host", Result: r.result.Key}})
		r.fact(16, kind, `{"runtimeEndedAt":15,"errorMessage":"private-error"}`)
		tr := r.trace(t)
		if tr.TokenUsage == nil || tr.TokenUsage.KnownTokens.Output == nil || *tr.TokenUsage.KnownTokens.Output != 17 || tr.TokenUsage.TotalWithCacheRead != nil || tr.Spans[2].EndedAt == 0 || tr.Spans[2].Status == constants.TraceStatusCompleted {
			t.Fatalf("bad usage or status %+v", tr)
		}
		if (kind == constants.ChatEventTypeExecutionFailed && tr.Status != constants.TraceStatusFailed) || (kind == constants.ChatEventTypeExecutionCanceled && tr.Status != constants.TraceStatusCanceled) {
			t.Fatalf("wrong outcome: %+v", tr)
		}
		r.result.Turn.ConsumedInputIDs = []string{"other"}
		if r.trace(t).TokenUsage != nil {
			t.Fatal("unrelated usage escaped")
		}
	}
}

func TestExecutionTraceStoreReopenAndIsolation(t *testing.T) {
	ctx, root := t.Context(), t.TempDir()
	store := conversationfixture.New(t, root)
	id, other := util.New(), util.New()
	for _, chatID := range []string{id, other} {
		exec := "exec"
		if chatID == other {
			exec = "other"
		}
		_, err := conversationfixture.CommitFacts(ctx, store, chatID, []eventlog.AppendInput{
			{Type: constants.ChatEventTypeCreated},
			{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: exec, Data: json.RawMessage(`{"requestedAt":10}`)},
			{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: exec, Data: json.RawMessage(`{"startedAt":20}`)},
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	msg := conversationfixture.NativeMessage(t, store, id, "exec", agent.MessageChange{Kind: agent.MessageAppend, ContentType: constants.RuntimeEventTypeTextDelta, Text: "private answer"})
	msg.Message.Observation = &agent.FragmentObservation{StartedAt: 21, LastAt: 31, ContentType: constants.RuntimeEventTypeTextDelta, Complete: true}
	if _, err := conversationfixture.Commit(ctx, store, id, []agent.ConversationChange{msg}); err != nil {
		t.Fatal(err)
	}
	if _, err := conversationfixture.CommitFacts(ctx, store, id, []eventlog.AppendInput{
		{Type: constants.ChatEventTypeExecutionCompleted, ExecutionID: "exec", Data: json.RawMessage(`{"runtimeEndedAt":32}`)},
		{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: "later", Data: json.RawMessage(`{"requestedAt":40}`)},
	}); err != nil {
		t.Fatal(err)
	}
	first, err := messageview.ReadExecutionTrace(ctx, store, id, "exec", false)
	if err != nil || first.Revision != 5 || len(first.Spans) != 3 || first.Spans[2].StartedAt != 21 || first.Spans[2].EndedAt != 31 {
		t.Fatalf("trace: %+v %v", first, err)
	}
	store.Close()
	store = conversationfixture.New(t, root)
	again, err := messageview.ReadExecutionTrace(ctx, store, id, "exec", false)
	if err != nil || !reflect.DeepEqual(first, again) {
		t.Fatalf("changed after restart: %+v %v", again, err)
	}
	if _, err := messageview.ReadExecutionTrace(ctx, store, other, "exec", false); !errors.Is(err, status_error.ExecutionNotFound) {
		t.Fatalf("cross-chat trace: %v", err)
	}
	later, err := messageview.ReadExecutionTrace(ctx, store, id, "later", false)
	if err != nil || later.Coverage != constants.TraceCoverageNone || len(later.Spans) != 0 {
		t.Fatalf("unobserved steps: %+v %v", later, err)
	}
}

func TestExecutionTraceReadsOnlyTheLinkedToolSnapshot(t *testing.T) {
	ctx, chatID := t.Context(), util.New()
	store := conversationfixture.New(t, t.TempDir())
	if _, err := conversationfixture.CommitFacts(ctx, store, chatID, []eventlog.AppendInput{
		{Type: constants.ChatEventTypeCreated},
		{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: "exec", Data: json.RawMessage(`{"requestedAt":10}`)},
		{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: "exec", Data: json.RawMessage(`{"startedAt":20}`)},
	}); err != nil {
		t.Fatal(err)
	}
	tool := func(id, data, output string, at int64) agent.ConversationChange {
		row := conversationfixture.NativeMessage(t, store, chatID, "exec", agent.MessageChange{
			Kind: agent.MessageToolUpdate, ContentType: constants.RuntimeEventTypeToolUpdate, ToolCallID: id, Text: output, Data: json.RawMessage(data),
		})
		row.Message.Observation = &agent.FragmentObservation{ToolCallID: id, StartedAt: at, LastAt: at, ToolKind: "execute", ContentType: constants.RuntimeEventTypeToolUpdate}
		row.Message.Revision = at
		return row
	}
	long := strings.Repeat("测", 55000)
	changes := []agent.ConversationChange{
		tool("first", `{"id":"first","input":{"command":"go test","token":"private-token","headers":{"Authorization":"private-auth"}}}`, "start\npass", 21),
		tool("second", `{"id":"second","input":"hello","output":{"message":"done","thinking":"private-reasoning","session_id":"private-session"},"title":"private-title"}`, "", 22),
		tool("first", `{"id":"first","status":"completed"}`, "word=private-value\nend", 23),
		tool("third", `{"id":"third","status":"completed"}`, long, 24),
	}
	if _, err := conversationfixture.Commit(ctx, store, chatID, changes); err != nil {
		t.Fatal(err)
	}
	tool("second", `{"id":"second","output":"private-uncommitted"}`, "", 25)
	trace, err := messageview.ReadExecutionTrace(ctx, store, chatID, "exec", true)
	if err != nil || len(trace.Spans) != 5 {
		t.Fatalf("tool projection: %v %+v", err, trace)
	}
	encoded, err := json.Marshal(trace)
	if err != nil || strings.Contains(string(encoded), "private-") {
		t.Fatalf("unsafe tool preview: %v", err)
	}
	first, second, third := trace.Spans[2], trace.Spans[3], trace.Spans[4]
	if !strings.Contains(first.ToolInput, "go test") || !strings.Contains(first.ToolOutput, "start") || !strings.Contains(first.ToolOutput, "end") ||
		second.ToolInput != "hello" || !strings.Contains(second.ToolOutput, "done") || !utf8.ValidString(third.ToolOutput) || len(third.ToolOutput) > 16<<10 || !strings.HasSuffix(third.ToolOutput, "…") {
		t.Fatalf("wrong preview: %+v %+v %d", first, second, len(third.ToolOutput))
	}
	summary, err := messageview.ReadExecutionTrace(ctx, store, chatID, "exec", false)
	if err != nil {
		t.Fatal(err)
	}
	for _, span := range summary.Spans {
		if span.ToolInput != "" || span.ToolOutput != "" {
			t.Fatal("summary read exposed tool details")
		}
	}
	original, err := store.ReadNativeFragments(ctx, *changes[3].Message.Fragments)
	if err != nil || len(original) != 1 || !strings.Contains(string(original[0].Data), long) {
		t.Fatalf("preview changed the durable tool result: %v", err)
	}
}
