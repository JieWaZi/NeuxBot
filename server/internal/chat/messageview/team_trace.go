package messageview

import "github.com/JieWaZi/NeuxBot/server/constants"

// AppendMember 为每次委派保留独立节点和真实起止点。父日志版本和原生用量仅属于发起者。
func (t *ExecutionTrace) AppendMember(name string, member ExecutionTrace) {
	if member.StartedAt <= 0 || member.Coverage == constants.TraceCoverageNone {
		t.Coverage = constants.TraceCoveragePartial
		return
	}
	if member.Coverage != constants.TraceCoverageComplete || t.Coverage == constants.TraceCoverageNone {
		t.Coverage = constants.TraceCoveragePartial
	}
	if t.StartedAt == 0 || member.StartedAt < t.StartedAt {
		t.StartedAt = member.StartedAt
	}
	if member.EndedAt == 0 {
		t.EndedAt = 0
		if t.Status == constants.TraceStatusCompleted || (t.Status == constants.TraceStatusRunning && member.Status == constants.TraceStatusWaiting) {
			t.Status = member.Status
		}
	} else if t.EndedAt > 0 {
		t.EndedAt = max(t.EndedAt, member.EndedAt)
	}
	base := "member:" + member.ExecutionID
	t.Spans = append(t.Spans, &TraceSpan{ID: base, Title: name, Kind: constants.TraceSpanKindSubagent, Status: member.Status, StartedAt: member.StartedAt, EndedAt: member.EndedAt})
	for _, span := range member.Spans {
		step := *span
		step.ToolInput, step.ToolOutput, step.ThinkingText = "", "", ""
		step.ID = base + ":" + span.ID
		step.ParentID = base
		if span.ParentID != "" {
			step.ParentID += ":" + span.ParentID
		}
		t.Spans = append(t.Spans, &step)
	}
}
