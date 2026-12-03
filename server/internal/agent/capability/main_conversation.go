package capability

import (
	"encoding/json"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
)

const (
	// PublicHistoryRowsBytes budgets encoded rows and leaves room for the response envelope and cursors.
	PublicHistoryRowsBytes = 256 << 10
	// PublicMessageChunkBytes leaves room even when JSON escapes every input byte.
	PublicMessageChunkBytes = 32 << 10
	// ConversationMessageDeliveryGuidance is shared by the public post tool and the bound agent instructions.
	ConversationMessageDeliveryGuidance = "Keep each post focused on one user-facing idea. Split a longer answer into separate messages where the parts are useful on their own. " +
		"For work that will take time, post a brief acknowledgment with progressOnly=true before the first slow step unless the work is already acknowledged. " +
		"Post each independently useful, verified result with its evidence as soon as it is ready. Use progressOnly=true for updates that do not deliver an answer. " +
		"Keep private reasoning and tool chatter in the work transcript. Use quoteReply when a quote helps identify the assigned input. " +
		"Use a distinct requestId for each message and reuse its requestId and content if delivery is uncertain."
)

// mainConversationOperations defines the commands available to a worker with a public addressee.
func mainConversationOperations() []Operation {
	list := operation(constants.ConversationMessagesListOperation,
		"Read recent public messages in the bound conversation, oldest first within each byte-bounded page. Use nextBeforeSequence for earlier messages. If a row has nextContentOffset, read its remaining content with conversations.messages.get.",
		constants.AgentCLIEffectRead, constants.AgentCLICompletionImmediate, constants.ConversationMessagesGuide,
		Field{Name: "beforeSequence", Schema: map[string]any{"type": "integer", "minimum": 0}},
		Field{Name: "limit", Schema: map[string]any{"type": "integer", "minimum": 1, "maximum": 100}})
	message := map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"id", "role", "content", "createdAt"},
		"properties": map[string]any{
			"id": map[string]any{"type": "string"}, "role": map[string]any{"type": "string", "enum": []string{"user", "assistant"}},
			"content": map[string]any{"type": "string"}, "createdAt": map[string]any{"type": "integer"},
			"replyToMessageId": map[string]any{"type": "string"}, "nextContentOffset": map[string]any{"type": "integer", "minimum": 1},
		},
	}
	get := operation(constants.ConversationMessageGetOperation,
		"Read one public message in the bound conversation in UTF-8 chunks. Pass its nextContentOffset as contentOffset to continue.",
		constants.AgentCLIEffectRead, constants.AgentCLICompletionImmediate, constants.ConversationMessagesGuide,
		Field{Name: "messageId", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 64}},
		Field{Name: "contentOffset", Schema: map[string]any{"type": "integer", "minimum": 0}})
	get.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"messageId", "content"},
		"properties": map[string]any{"messageId": map[string]any{"type": "string"}, "content": map[string]any{"type": "string"},
			"nextContentOffset": map[string]any{"type": "integer", "minimum": 1}},
	}
	list.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"messages", "hasMore"},
		"properties": map[string]any{
			"messages": map[string]any{"type": "array", "items": message},
			"hasMore":  map[string]any{"type": "boolean"}, "nextBeforeSequence": map[string]any{"type": "integer"},
		},
	}

	post := operation(constants.ConversationMessagePostOperation,
		"Send one user-facing message to the bound conversation now. "+ConversationMessageDeliveryGuidance,
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionImmediate, constants.ConversationMessagesGuide,
		Field{Name: "content", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "pattern": `\S`}},
		Field{Name: "quoteReply", Schema: map[string]any{"type": "boolean"}},
		Field{Name: "progressOnly", Schema: map[string]any{"type": "boolean", "description": "True for an acknowledgment or progress update that does not deliver an answer."}})
	post.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"messageId"},
		"properties": map[string]any{"messageId": map[string]any{"type": "string"}},
	}
	dispatch := operation(constants.ConversationWorkDispatchOperation,
		"Run one independent task in a separate work conversation, or continue one using its ticket or public reply. The receipt confirms acceptance. The worker reports progress and completion separately. If the conversation is at capacity, tell the user which requested work is still unassigned.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionAccepted, "",
		Field{Name: "content", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 16000, "pattern": `\S`, "description": "Self-contained brief with the goal, relevant context and limits, and what a complete result should include."}},
		Field{Name: "project", Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 500, "description": "Configured project name the user selects for this task in the current message."}},
		Field{Name: "workingDirectory", Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 4000, "description": "Absolute directory the user designates as this task's working directory in the current message. Examples, exclusions, output destinations, and earlier messages do not select a directory."}},
		Field{Name: "ticketId", Schema: map[string]any{"type": "string", "minLength": 32, "maxLength": 32, "description": "The existing ticket to continue. Omit replyToMessageId and both workspace fields."}},
		Field{Name: "replyToMessageId", Schema: map[string]any{"type": "string", "minLength": 32, "maxLength": 32, "description": "Public assignment or result of the work to continue. Omit ticketId and both workspace fields."}},
		Field{Name: "inputMessageId", Schema: map[string]any{"type": "string", "minLength": 32, "maxLength": 32, "description": "Public input that requests this task, from the host's " + constants.ConversationDispatchInputContextName + " context. Required for a user message added to an already running turn."}})
	dispatch.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"ticketId"},
		"properties": map[string]any{"ticketId": map[string]any{"type": "string"}},
	}
	return []Operation{list, get, post, dispatch}
}

var mainConversationLabels = map[string]string{
	constants.ConversationMessagesListOperation: "读取主会话消息",
	constants.ConversationMessageGetOperation:   "读取主会话消息正文",
	constants.ConversationMessagePostOperation:  "向主会话发言",
	constants.ConversationWorkDispatchOperation: "派发主会话工作",
}

// PublicHistoryMessage contains only the fields visible in the bound public conversation.
type PublicHistoryMessage struct {
	// ID is the stable public message identity.
	ID string `json:"id"`
	// Role identifies the user or assistant.
	Role string `json:"role"`
	// Content is the complete text or the first chunk of a large message.
	Content string `json:"content"`
	// CreatedAt is the public timestamp.
	CreatedAt int64 `json:"createdAt"`
	// ReplyToMessageID identifies an optional quoted public message.
	ReplyToMessageID string `json:"replyToMessageId,omitempty"`
	// NextContentOffset is the byte offset of the next UTF-8 chunk, or zero at the end.
	NextContentOffset int `json:"nextContentOffset,omitempty"`
	// Sequence supplies the page cursor without changing the public row.
	Sequence int64 `json:"-"`
}

// PublicHistoryPage takes the newest contiguous suffix that fits and keeps chronological order.
func PublicHistoryPage(rows []PublicHistoryMessage, more bool) (Result, error) {
	messages := make([]json.RawMessage, 0, len(rows))
	remaining := PublicHistoryRowsBytes
	var before int64
	for i := len(rows) - 1; i >= 0; i-- {
		row := rows[i]
		var encoded []byte
		var err error
		// Encoded text cannot be smaller than its valid UTF-8 input.
		if len(row.Content) < remaining {
			encoded, err = json.Marshal(row)
			if err != nil {
				return Result{}, err
			}
		}
		if len(encoded) == 0 || len(encoded)+1 > remaining {
			if len(messages) != 0 {
				more = true
				break
			}
			row.Content, row.NextContentOffset, _ = PublicMessageChunk(row.Content, 0)
			encoded, err = json.Marshal(row)
			if err != nil {
				return Result{}, err
			}
		}
		messages = append(messages, encoded)
		remaining -= len(encoded) + 1
		before = row.Sequence
	}
	slices.Reverse(messages)
	data := map[string]any{"messages": messages, "hasMore": more}
	if more && before > 0 {
		data["nextBeforeSequence"] = before
	}
	return Result{Data: data}, nil
}

// PublicMessageChunk bounds text at complete UTF-8 code points and preserves its exact byte offsets.
func PublicMessageChunk(content string, offset int) (chunk string, next int, valid bool) {
	if offset < 0 || offset > len(content) || (offset < len(content) && !utf8.RuneStart(content[offset])) {
		return "", 0, false
	}
	if len(content)-offset <= PublicMessageChunkBytes {
		return content[offset:], 0, true
	}
	end := offset + PublicMessageChunkBytes
	for !utf8.RuneStart(content[end]) {
		end--
	}
	return content[offset:end], end, true
}

// RequiresExecutionID pins public messages and external effects to the turn which originated them.
func (o Operation) RequiresExecutionID() bool {
	return o.Effect == constants.AgentCLIEffectExternal || o.ID == constants.ConversationMessagePostOperation ||
		o.ID == constants.AutomaticReportSubmitOperation ||
		o.ID == constants.WorkTicketReportOperation || o.ID == constants.WorkTicketDelegateOperation ||
		strings.HasPrefix(o.ID, "routine.rules.")
}
