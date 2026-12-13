package messageview

import (
	"bytes"
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	acp "github.com/JieWaZi/acp-go-sdk"
)

const traceFieldBytes = 16 << 10

type traceToolRef struct {
	// ref 定位本轮已提交的原生工具快照。
	ref agent.NativeFragmentRange
	// id 校验工具与观测的归属。
	id string
}

func (t *ExecutionTrace) readToolDetails(ctx context.Context, reader ExecutionTraceReader, details map[*TraceSpan]traceToolRef) error {
	if len(details) == 0 {
		return nil
	}
	var spans []*TraceSpan
	for _, span := range t.Spans {
		if _, ok := details[span]; ok {
			spans = append(spans, span)
		}
	}
	budget := 256 << 10
	for len(spans) > 0 && budget > 0 {
		batch := spans[:min(8, len(spans))]
		refs := make([]agent.NativeFragmentRange, len(batch))
		for i, span := range batch {
			refs[i] = details[span].ref
		}
		changes, err := reader.ReadToolSnapshots(ctx, refs, traceFieldBytes*2)
		if err != nil {
			return err
		}
		if len(changes) != len(batch) {
			return status_error.ChatLogCorrupted
		}
		for i, change := range changes {
			span := batch[i]
			if change.Kind != agent.MessageToolSnapshot || change.ToolCallID != details[span].id {
				return status_error.ChatLogCorrupted
			}
			span.ToolInput, span.ToolOutput = traceToolPreview(refs[i].Key.Session.Provider, change.Data, budget)
			budget -= len(span.ToolInput) + len(span.ToolOutput)
		}
		spans = spans[len(batch):]
	}
	return nil
}

func traceToolPreview(provider string, data json.RawMessage, budget int) (string, string) {
	if budget <= 0 {
		return "", ""
	}
	var snapshot struct {
		// Kind 是原生工具类别。
		Kind acp.ToolKind `json:"kind"`
		// Title 在 Codex 的命令和检索调用中承载实际输入。
		Title string `json:"title"`
		// Input 是原生工具接收的参数。
		Input json.RawMessage `json:"input"`
		// RawInput 是 ACP 原生参数。
		RawInput json.RawMessage `json:"rawInput"`
		// Query 是检索项显式报告的搜索词。
		Query string `json:"query"`
		// Action 是检索项中的结构化搜索、打开或页内查找动作。
		Action json.RawMessage `json:"action"`
		// Output 是原生工具的完整结果。
		Output json.RawMessage `json:"output"`
		// RawOutput 是 ACP 原生结果。
		RawOutput json.RawMessage `json:"rawOutput"`
		// Result 是检索项显式提供的结果。
		Result json.RawMessage `json:"result"`
		// Results 是检索项中的结构化命中集合。
		Results json.RawMessage `json:"results"`
		// TerminalOutput 是独立终端流在本次快照前的累计输出。
		TerminalOutput string `json:"terminalOutput"`
		// Content 是没有直接返回值时的原生结果块。
		Content json.RawMessage `json:"content"`
	}
	if json.Unmarshal(data, &snapshot) != nil {
		return "", ""
	}
	input := firstTraceValue(snapshot.Input, snapshot.RawInput)
	search := snapshot.Kind == acp.ToolKindSearch || snapshot.Kind == acp.ToolKindFetch || strings.EqualFold(snapshot.Title, "webSearch")
	if input == "" && search {
		input = firstTraceValue(snapshot.Action)
		if input == "" {
			input = traceText(snapshot.Query)
		}
	}
	if input == "" && provider == constants.RuntimeIDCodex &&
		(snapshot.Kind == acp.ToolKindExecute || snapshot.Kind == acp.ToolKindSearch) &&
		snapshot.Title != "commandExecution" && !strings.EqualFold(snapshot.Title, "webSearch") {
		input = traceText(snapshot.Title)
	}
	output := firstTraceValue(snapshot.Output, snapshot.RawOutput)
	if search {
		if output == "" {
			output = firstTraceValue(snapshot.Results, snapshot.Result)
		}
		// 部分运行时只在结果对象中回报实际检索词。
		if input == "" {
			for _, raw := range []json.RawMessage{snapshot.Output, snapshot.RawOutput, snapshot.Result} {
				var result struct {
					// Query 是同一工具结果明确回传的搜索词。
					Query string `json:"query"`
				}
				if json.Unmarshal(raw, &result) == nil && result.Query != "" {
					input = traceText(result.Query)
					break
				}
			}
		}
	}
	input = traceField(input, budget)
	budget -= len(input)
	if output == "" || search {
		if content := traceContent(snapshot.Content); content != "" && !strings.Contains(output, content) {
			if output == "" {
				output = content
			} else {
				output += "\n" + content
			}
		}
	}
	if output == "" {
		output = traceText(snapshot.TerminalOutput)
	}
	return input, traceField(output, budget)
}

func traceContent(data json.RawMessage) string {
	if len(data) == 0 {
		return ""
	}
	var content []json.RawMessage
	if json.Unmarshal(data, &content) != nil {
		var text string
		if json.Unmarshal(data, &text) == nil {
			return traceText(text)
		}
		return ""
	}
	var blocks []string
	for _, raw := range content {
		var block struct {
			// Type 标识原生结果块的类型。
			Type string `json:"type"`
			// Text 是独立文本结果块中的内容。
			Text string `json:"text"`
			// Content 仅读取文本或链接，不公开媒体或协议元数据。
			Content struct {
				// Type 标识文本类型。
				Type string `json:"type"`
				// Text 是工具实际返回的文字。
				Text string `json:"text"`
				// URI 是工具明确返回的来源链接。
				URI string `json:"uri"`
			} `json:"content"`
		}
		if json.Unmarshal(raw, &block) != nil {
			continue
		}
		switch {
		case block.Type == "content" && block.Content.Type == "text":
			blocks = append(blocks, block.Content.Text)
		case block.Type == "text":
			blocks = append(blocks, block.Text)
		case block.Type == "content" && block.Content.Type == "resource_link":
			blocks = append(blocks, safeSourceURL(block.Content.URI))
		}
	}
	return traceText(strings.Join(blocks, "\n"))
}

func firstTraceValue(values ...json.RawMessage) string {
	for _, raw := range values {
		if len(raw) == 0 {
			continue
		}
		if value := traceValue(raw); value != "" && value != "{}" && value != "[]" {
			return value
		}
	}
	return ""
}

func traceField(text string, budget int) string {
	n := min(traceFieldBytes, budget)
	if strings.TrimSpace(text) == "" {
		return ""
	}
	if len(text) <= n {
		return text
	}
	if n <= len("…") {
		return ""
	}
	n -= len("…")
	for n > 0 && !utf8.RuneStart(text[n]) {
		n--
	}
	return text[:n] + "…"
}

var traceSecret = regexp.MustCompile(`(?i)authorization|cookie|password|passwd|passphrase|token|api[-_ ]?key|private[-_ ]?key|secret|credential|signature|session[-_ ]?id|^env(ironment)?$|^headers?$|^auth$`)
var tracePrivate = regexp.MustCompile(`(?i)^(?:_?meta|thinking|reasoning.*|chain[_-]?of[_-]?thought|encrypted[_-]?content)$`)
var traceURLCredentials = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)[^/\s@"']+@`)
var traceCredentialArg = regexp.MustCompile(`(?i)(--(?:api[-_]?key|[\w-]*token|secret|password|passwd|passphrase|user)|-u)(?:=|[ \t]+)[^\r\n]+`)

func traceText(text string) string {
	if text == "" {
		return ""
	}
	// 给字段上限之外的凭证保留识别余量，避免多兆字节的终端或文件结果进入正则替换。
	if len(text) > traceFieldBytes*2 {
		n := traceFieldBytes * 2
		for !utf8.RuneStart(text[n]) {
			n--
		}
		text = text[:n] + "…"
	}
	text = webURLPattern.ReplaceAllStringFunc(text, func(raw string) string {
		if source := safeSourceURL(raw); source != "" {
			return source
		}
		return "[已脱敏]"
	})
	text = traceURLCredentials.ReplaceAllString(text, "${1}[已脱敏]@")
	text = traceCredentialArg.ReplaceAllString(text, "${1} [已脱敏]")
	return util.RedactCredentials(text)
}

func traceValue(data json.RawMessage) string {
	var v any
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if dec.Decode(&v) != nil || v == nil {
		return ""
	}
	v = cleanTraceValue(v, 0)
	if value, ok := v.(string); ok {
		return value
	}
	if v == nil {
		return ""
	}
	encoded, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return ""
	}
	return string(encoded)
}

func cleanTraceValue(value any, depth int) any {
	if depth >= 16 {
		return "…"
	}
	switch v := value.(type) {
	case string:
		return traceText(v)
	case map[string]any:
		if kind, ok := v["type"].(string); ok && tracePrivate.MatchString(kind) {
			return nil
		}
		name, _ := v["name"].(string)
		out := make(map[string]any)
		for key, item := range v {
			if tracePrivate.MatchString(key) {
				continue
			}
			if traceSecret.MatchString(key) || (strings.EqualFold(key, "value") && traceSecret.MatchString(name)) {
				out[traceText(key)] = "[已脱敏]"
			} else {
				out[traceText(key)] = cleanTraceValue(item, depth+1)
			}
		}
		return out
	case []any:
		for i, item := range v {
			if i > 0 {
				flag, _ := v[i-1].(string)
				if strings.HasPrefix(flag, "-") && (flag == "-u" || traceSecret.MatchString(flag)) {
					v[i] = "[已脱敏]"
					continue
				}
			}
			v[i] = cleanTraceValue(item, depth+1)
		}
	}
	return value
}
