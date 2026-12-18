package messageview

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strconv"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/usage"
	acp "github.com/JieWaZi/acp-go-sdk"
)

// ExecutionTraceReader 只读取指定回合的检查点、授权展示正文和规范原生终态元数据。
type ExecutionTraceReader interface {
	ReadTurn(context.Context, string, string) ([]agent.ConversationRecord, error)
	ReadToolSnapshots(context.Context, []agent.NativeFragmentRange, int) ([]agent.MessageChange, error)
	ReadThinkingFragments(context.Context, []agent.NativeFragmentRange) ([]string, error)
	ReadNativeResultMetadata(context.Context, agent.NativeResultKey) (agent.NativeResult, error)
}

// 执行轨迹
type ExecutionTrace struct {
	// 执行标识
	ExecutionID string `json:"executionId"`
	// 开始时间
	StartedAt int64 `json:"startedAt"`
	// 结束时间
	EndedAt int64 `json:"endedAt,omitempty"`
	// 执行状态
	Status constants.TraceStatus `json:"status"`
	// 日志版本
	Revision int64 `json:"revision"`
	// 覆盖范围
	Coverage constants.TraceCoverage `json:"coverage"`
	// 阶段列表
	Spans []*TraceSpan `json:"spans"`
	// 原生用量
	TokenUsage *MessageTokenUsage `json:"tokenUsage,omitempty"`
}

// 执行轨迹阶段
type TraceSpan struct {
	// 阶段标识
	ID string `json:"id"`
	// 上级阶段
	ParentID string `json:"parentId,omitempty"`
	// 阶段类型
	Kind constants.TraceSpanKind `json:"kind"`
	// 阶段标题
	Title string `json:"title"`
	// 安全摘要
	Summary string `json:"summary,omitempty"`
	// 可见思考正文
	ThinkingText string `json:"thinkingText,omitempty"`
	// 工具输入预览
	ToolInput string `json:"toolInput,omitempty"`
	// 工具输出预览
	ToolOutput string `json:"toolOutput,omitempty"`
	// 阶段状态
	Status constants.TraceStatus `json:"status"`
	// 开始时间
	StartedAt int64 `json:"startedAt"`
	// 结束时间
	EndedAt int64 `json:"endedAt,omitempty"`
}

// ReadExecutionTrace 投影已提交的观测。原会话可展示的思考正文和工具预览只在直接获准读取时可见。
func ReadExecutionTrace(ctx context.Context, reader ExecutionTraceReader, chatID, executionID string, includeSourceDetails bool) (ExecutionTrace, error) {
	rows, err := reader.ReadTurn(ctx, chatID, executionID)
	if err != nil {
		return ExecutionTrace{}, err
	}
	trace := ExecutionTrace{ExecutionID: executionID, Spans: []*TraceSpan{}, Coverage: constants.TraceCoverageNone, Status: constants.TraceStatusRunning}
	var started, ended int64
	var found bool
	var input *agent.HostInput
	var key *agent.NativeResultKey
	for _, row := range rows {
		if i := row.Change.Input; i != nil && i.ExecutionID == executionID && i.AssistantMessageID == executionID {
			input = i
		}
		if c := row.Change.Consumption; c != nil && input != nil && c.HostInvocationID == input.HostInvocationID {
			key = &c.Result
		}
		fact := row.Change.Fact
		if fact == nil || fact.ExecutionID != executionID {
			continue
		}
		switch fact.Type {
		case constants.ChatEventTypeExecutionCreated:
			var data eventlog.ExecutionCreatedData
			if json.Unmarshal(fact.Data, &data) != nil {
				return ExecutionTrace{}, status_error.ChatLogCorrupted
			}
			trace.StartedAt, found = data.RequestedAt, true
		case constants.ChatEventTypeExecutionStarted:
			if len(fact.Data) > 0 {
				var data eventlog.ExecutionStartedData
				if json.Unmarshal(fact.Data, &data) != nil {
					return ExecutionTrace{}, status_error.ChatLogCorrupted
				}
				started = data.StartedAt
			}
		case constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCompleted, constants.ChatEventTypeExecutionCanceled:
			var data eventlog.ExecutionFinishedData
			if len(fact.Data) > 0 && json.Unmarshal(fact.Data, &data) != nil {
				return ExecutionTrace{}, status_error.ChatLogCorrupted
			}
			ended, trace.EndedAt = data.RuntimeEndedAt, row.RecordedAt
			trace.Status = constants.TraceStatusCompleted
			if fact.Type == constants.ChatEventTypeExecutionFailed {
				trace.Status = constants.TraceStatusFailed
			}
			if fact.Type == constants.ChatEventTypeExecutionCanceled {
				trace.Status = constants.TraceStatusCanceled
			}
		}
	}
	if !found {
		return ExecutionTrace{}, status_error.ExecutionNotFound
	}
	trace.Revision = rows[len(rows)-1].Cursor
	if started <= 0 {
		return trace, nil
	}
	trace.Coverage = constants.TraceCoverageComplete
	if trace.StartedAt > 0 && started >= trace.StartedAt {
		trace.Spans = append(trace.Spans, &TraceSpan{ID: "preparation", Kind: constants.TraceSpanKindPreparation, Title: "Prepare", StartedAt: trace.StartedAt, EndedAt: started, Status: constants.TraceStatusCompleted})
	} else {
		trace.StartedAt = started
		trace.Coverage = constants.TraceCoveragePartial
	}
	if trace.EndedAt > 0 && ended == 0 {
		trace.Coverage = constants.TraceCoveragePartial
		ended = trace.EndedAt
	}
	runtime := &TraceSpan{ID: "runtime", Kind: constants.TraceSpanKindRuntime, Title: "Run", StartedAt: started, EndedAt: ended, Status: trace.Status}
	trace.Spans = append(trace.Spans, runtime)
	var details *traceSourceDetails
	if includeSourceDetails {
		details = &traceSourceDetails{tools: make(map[*TraceSpan]traceToolRef)}
	}
	if err := trace.projectSteps(rows, runtime, details); err != nil {
		return ExecutionTrace{}, err
	}
	if details != nil {
		if err := trace.readToolDetails(ctx, reader, details.tools); err != nil {
			return ExecutionTrace{}, err
		}
		if err := details.readThinking(ctx, reader); err != nil {
			return ExecutionTrace{}, err
		}
	}
	if key != nil && trace.EndedAt > 0 && key.Session == input.Session {
		result, err := reader.ReadNativeResultMetadata(ctx, *key)
		if err != nil {
			return ExecutionTrace{}, err
		}
		if result.Key == *key && slices.Contains(result.Turn.ConsumedInputIDs, input.AdapterInputID) {
			if tokens := usage.ReadTokens(result.Turn.Usage); tokens != (usage.Tokens{}) {
				trace.TokenUsage = nativeTokenUsage(&result, tokens)
				// 原生来源与覆盖说明是开放文本，公开轨迹只使用规范数值和去重身份。
				trace.TokenUsage.Source, trace.TokenUsage.Coverage = "", ""
			}
		}
	}
	return trace, nil
}

// SortSpans 按观测起点合并并行阶段，同毫秒内保持父阶段和原始记录的顺序。
func (t *ExecutionTrace) SortSpans() {
	slices.SortStableFunc(t.Spans, func(a, b *TraceSpan) int { return cmp.Compare(a.StartedAt, b.StartedAt) })
}

// traceLane 将同名的原生标识限制在真实调用内。
type traceLane struct {
	// key 是规范原生调用地址。
	key agent.NativeResultKey
	// id 是工具或消息的原生标识，不向外公开。
	id string
}

type traceThinkingRef struct {
	// span 是引用所处的原观测阶段。
	span *TraceSpan
	// ref 仅定位已链接到原会话的思考片段。
	ref agent.NativeFragmentRange
}

type traceSourceDetails struct {
	// tools 为每个工具保留最后一次已提交快照。
	tools map[*TraceSpan]traceToolRef
	// thinking 按公开检查点顺序保存思考引用和所属阶段。
	thinking []traceThinkingRef
}

func (d *traceSourceDetails) readThinking(ctx context.Context, reader ExecutionTraceReader) error {
	if len(d.thinking) == 0 {
		return nil
	}
	refs := make([]agent.NativeFragmentRange, len(d.thinking))
	for index, entry := range d.thinking {
		refs[index] = entry.ref
	}
	texts, err := reader.ReadThinkingFragments(ctx, refs)
	if err != nil {
		return err
	}
	if len(texts) != len(refs) {
		return status_error.ChatLogCorrupted
	}
	bySpan := make(map[*TraceSpan]*strings.Builder)
	for index, text := range texts {
		if text == "" {
			continue
		}
		span := d.thinking[index].span
		builder := bySpan[span]
		if builder == nil {
			builder = &strings.Builder{}
			bySpan[span] = builder
		}
		builder.WriteString(text)
	}
	for span, builder := range bySpan {
		span.ThinkingText = builder.String()
	}
	return nil
}

func (t *ExecutionTrace) projectSteps(rows []agent.ConversationRecord, runtime *TraceSpan, details *traceSourceDetails) error {
	tools := make(map[traceLane]*TraceSpan)
	texts := make(map[traceLane]*TraceSpan)
	observedThinking := make(map[agent.NativeFragmentRange]struct{})
	waits := make(map[string]*TraceSpan)
	// 请求只有工具标识。跨调用复用的标识不能用时间先后推断归属。
	uniqueTools := make(map[string]*TraceSpan)
	parents := make(map[*TraceSpan]string)
	var current *TraceSpan
	var last int64
	finishText := func(status constants.TraceStatus) {
		if current != nil && current.EndedAt == 0 {
			current.Status = status
			current.EndedAt = last
		}
		current = nil
	}
	for _, row := range rows {
		id := strconv.FormatInt(row.Cursor, 10)
		if msg := row.Change.Message; msg != nil && msg.ExecutionID == t.ExecutionID && msg.Fragments != nil {
			o := msg.Observation
			if o == nil || o.StartedAt <= 0 || o.LastAt < o.StartedAt {
				t.Coverage = constants.TraceCoveragePartial
				continue
			}
			lane := traceLane{msg.Fragments.Key, msg.Fragments.MessageID}
			if o.ToolCallID != "" {
				finishText(constants.TraceStatusCompleted)
				lane.id = o.ToolCallID
				tool := tools[lane]
				if tool == nil {
					tool = &TraceSpan{ID: id, Kind: constants.TraceSpanKindTool, Title: traceToolTitle(o.ToolKind), ParentID: runtime.ID, StartedAt: o.StartedAt, Status: constants.TraceStatusRunning}
					tools[lane] = tool
					if _, seen := uniqueTools[o.ToolCallID]; seen {
						uniqueTools[o.ToolCallID] = nil
					} else {
						uniqueTools[o.ToolCallID] = tool
					}
					t.Spans = append(t.Spans, tool)
				}
				if details != nil {
					// 原生工具更新在入库时已经合并，只保留本轮最后一个已提交快照的引用。
					details.tools[tool] = traceToolRef{ref: *msg.Fragments, id: o.ToolCallID}
				}
				if tool.Title == "Use tool" {
					tool.Title = traceToolTitle(o.ToolKind)
				}
				if tool.EndedAt == 0 {
					switch acp.ToolCallStatus(o.ToolStatus) {
					case acp.ToolCallStatusCompleted:
						tool.Status, tool.EndedAt = constants.TraceStatusCompleted, o.LastAt
					case acp.ToolCallStatusFailed:
						tool.Status, tool.EndedAt = constants.TraceStatusFailed, o.LastAt
					}
				}
				continue
			}
			kind, title := constants.TraceSpanKindAnswer, "Answer"
			switch o.ContentType {
			case constants.RuntimeEventTypeThinkingDelta:
				kind, title = constants.TraceSpanKindThinking, "Think"
				if msg.Fragments.First > 0 && msg.MessageID == t.ExecutionID {
					if _, duplicate := observedThinking[*msg.Fragments]; duplicate {
						continue
					}
					observedThinking[*msg.Fragments] = struct{}{}
				}
			case constants.RuntimeEventTypeCommentaryDelta:
				kind, title = constants.TraceSpanKindCommentary, "Commentary"
			case constants.RuntimeEventTypeTextDelta:
			default:
				continue
			}
			span := texts[lane]
			if span != nil && span.Kind != constants.TraceSpanKindThinking && kind != constants.TraceSpanKindThinking {
				span.Kind, span.Title = kind, title
			}
			if span == nil || span.Kind != kind || span != current && (!o.Complete || kind == constants.TraceSpanKindThinking) {
				finishText(constants.TraceStatusCompleted)
				span = &TraceSpan{ID: id, ParentID: runtime.ID, Kind: kind, Title: title, StartedAt: o.StartedAt, Status: constants.TraceStatusRunning}
				texts[lane] = span
				t.Spans = append(t.Spans, span)
			}
			if details != nil && kind == constants.TraceSpanKindThinking && msg.Kind == agent.MessageNativeFragment && msg.MessageID == t.ExecutionID {
				details.thinking = append(details.thinking, traceThinkingRef{span: span, ref: *msg.Fragments})
			}
			if span.EndedAt == 0 {
				current, last = span, o.LastAt
				if o.Complete {
					finishText(constants.TraceStatusCompleted)
				}
			}
			continue
		}
		f := row.Change.Fact
		if f == nil || f.ExecutionID != t.ExecutionID {
			continue
		}
		switch f.Type {
		case constants.ChatEventTypeApprovalRequested, constants.ChatEventTypeApprovalResolved, constants.ChatEventTypeElicitationRequested, constants.ChatEventTypeElicitationResolved:
			key, tool, kind, title, status, err := traceInteraction(f)
			if err != nil {
				return err
			}
			if status == constants.TraceStatusWaiting {
				span := &TraceSpan{ID: id, ParentID: runtime.ID, Kind: kind, Title: title, StartedAt: row.RecordedAt, Status: status}
				waits[key] = span
				parents[span] = tool
				t.Spans = append(t.Spans, span)
			} else if span := waits[key]; span != nil {
				span.EndedAt, span.Status = row.RecordedAt, status
				delete(waits, key)
			} else {
				t.Coverage = constants.TraceCoveragePartial
			}
		}
	}
	if t.EndedAt != 0 {
		finishText(t.Status)
		for _, span := range t.Spans {
			if span.EndedAt != 0 {
				continue
			}
			span.EndedAt, span.Status = runtime.EndedAt, constants.TraceStatusInterrupted
			if t.Status == constants.TraceStatusCanceled {
				span.Status = constants.TraceStatusCanceled
			}
			t.Coverage = constants.TraceCoveragePartial
		}
	} else if len(waits) > 0 {
		t.Status, runtime.Status = constants.TraceStatusWaiting, constants.TraceStatusWaiting
	}
	for wait, toolID := range parents {
		if tool := uniqueTools[toolID]; tool != nil && tool.StartedAt <= wait.StartedAt &&
			(tool.EndedAt == 0 || (wait.EndedAt != 0 && wait.EndedAt <= tool.EndedAt)) {
			wait.ParentID = tool.ID
		}
	}
	t.SortSpans()
	return nil
}

func traceToolTitle(kind string) string {
	switch acp.ToolKind(kind) {
	case acp.ToolKindRead:
		return "Read file"
	case acp.ToolKindEdit:
		return "Edit file"
	case acp.ToolKindSearch:
		return "Search"
	case acp.ToolKindExecute:
		return "Run command"
	case acp.ToolKindFetch:
		return "Fetch web page"
	default:
		return "Use tool"
	}
}

func traceInteraction(f *agent.ChatFact) (string, string, constants.TraceSpanKind, string, constants.TraceStatus, error) {
	// 仅解码等待身份与处理结果，忽略命令、选项名称、问题正文和用户输入。
	var data struct {
		// ApprovalID 为审批请求身份。
		ApprovalID string `json:"approvalId"`
		// ElicitationID 为问答请求身份。
		ElicitationID string `json:"elicitationId"`
		// ToolCallID 用于验证唯一的工具归属。
		ToolCallID string `json:"toolCallId"`
		// Result 为原请求的处理结果。
		Result string `json:"result"`
		// OptionKind 为原生批准或拒绝选项的类别。
		OptionKind string `json:"optionKind"`
	}
	if json.Unmarshal(f.Data, &data) != nil {
		return "", "", "", "", "", status_error.ChatLogCorrupted
	}
	id, kind, title := data.ApprovalID, constants.TraceSpanKindApproval, "Approval"
	if f.Type == constants.ChatEventTypeElicitationRequested || f.Type == constants.ChatEventTypeElicitationResolved {
		id, kind, title = data.ElicitationID, constants.TraceSpanKindQuestion, "Question"
	}
	if id == "" {
		return "", "", "", "", "", status_error.ChatLogCorrupted
	}
	status := constants.TraceStatusWaiting
	switch f.Type {
	case constants.ChatEventTypeApprovalResolved:
		status = constants.TraceStatusInterrupted
		switch constants.ApprovalResult(data.Result) {
		case constants.ApprovalResultSelected:
			status = constants.TraceStatusCompleted
			switch acp.PermissionOptionKind(data.OptionKind) {
			case acp.PermissionOptionKindRejectOnce, acp.PermissionOptionKindRejectAlways:
				status = constants.TraceStatusCanceled
			}
		case constants.ApprovalResultCancelled:
			status = constants.TraceStatusCanceled
		}
	case constants.ChatEventTypeElicitationResolved:
		status = constants.TraceStatusInterrupted
		switch constants.ElicitationResult(data.Result) {
		case constants.ElicitationResultAccepted:
			status = constants.TraceStatusCompleted
		case constants.ElicitationResultCancelled, constants.ElicitationResultDeclined:
			status = constants.TraceStatusCanceled
		}
	}
	return string(kind) + ":" + id, data.ToolCallID, kind, title, status, nil
}
