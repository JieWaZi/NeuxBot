package messageview

import (
	"github.com/JieWaZi/NeuxBot/server/constants"
	"testing"
)

func TestMemberTracePreservesParallelTimeAndDistinctSteps(t *testing.T) {
	root := ExecutionTrace{ExecutionID: "parent", StartedAt: 100, EndedAt: 150, Status: constants.TraceStatusCompleted, Coverage: constants.TraceCoverageComplete, Revision: 7}
	child := ExecutionTrace{ExecutionID: "first", StartedAt: 110, EndedAt: 190, Status: constants.TraceStatusCompleted, Coverage: constants.TraceCoverageComplete, Spans: []*TraceSpan{{ID: "runtime"}, {ID: "tool", ParentID: "runtime", ToolInput: "private input", ToolOutput: "private output"}, {ID: "thinking", Kind: constants.TraceSpanKindThinking, ParentID: "runtime", ThinkingText: "source-only thinking"}}}
	root.AppendMember("A", child)
	if root.Spans[2].ToolInput != "" || root.Spans[2].ToolOutput != "" || child.Spans[1].ToolInput == "" || root.Spans[3].ThinkingText != "" || child.Spans[2].ThinkingText == "" {
		t.Fatal("member payload crossed its source boundary")
	}
	child.ExecutionID = "second"
	child.EndedAt = 170
	root.AppendMember("B", child)
	if len(root.Spans) != 8 || root.EndedAt != 190 || root.StartedAt != 100 || root.Revision != 7 || root.Spans[0].Title != "A" || root.Spans[1].ParentID != root.Spans[0].ID || root.Spans[2].ParentID != root.Spans[1].ID || root.Spans[2].ID == root.Spans[6].ID || child.Spans[0].ID != "runtime" {
		t.Fatalf("parallel member trace: %+v", root)
	}
	child.ExecutionID = "third"
	child.Status = constants.TraceStatusWaiting
	child.EndedAt = 0
	root.AppendMember("C", child)
	if root.Status != constants.TraceStatusWaiting || root.EndedAt != 0 {
		t.Fatalf("ended while member is waiting: %+v", root)
	}
}
