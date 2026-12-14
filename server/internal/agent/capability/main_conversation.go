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
	ConversationMessageDeliveryGuidance = "Use this operation for messages meant for the user in the main conversation. " +
		"For lengthy work, use progressOnly=true for a concrete update that helps the user. The host shows accepted assignments and delegations in the timeline. Keep handoff commentary and task briefs in the work transcript. " +
		"For an immediate answer, post the answer itself. Post each independently useful, verified result with its evidence as soon as it is ready. " +
		"Keep private reasoning and tool output in the work transcript. Use quoteReply when a quote helps identify the assigned input. " +
		"Use a distinct requestId for each post and reuse its requestId and content if delivery is uncertain."
	// PublicConversationReplyGuidance gives each public default input its own delivery route, including steered inputs.
	PublicConversationReplyGuidance = "When the user asks to split work into independent tasks, call conversations_work_dispatch (CLI: botcli conversations work dispatch) once per task, even for short tasks. " +
		"Use this Public input as inputMessageId and a distinct requestId per task. Verify a ticketId and status for each call. queued means queued only. Previous turns and chat text cannot confirm a dispatch. " +
		"Let the timeline show accepted assignments. Report any unassigned work and its blocker. " +
		"Native final text stays private. The user reads the main conversation. Send every user-facing message for this input with the granted conversations_messages_post tool. " +
		"If the host uses the CLI, use botcli conversations messages post. Use the granted tool directly. " +
		"Use progressOnly=true for meaningful updates during lengthy work. Keep handoff commentary and task briefs in the work transcript. " +
		"Send an immediate answer once. During work, post verified findings as they become useful. Keep native commentary for the work transcript. End the turn once you have delivered the answer or handed off all requested work."
)

// mainConversationOperations defines the commands available to a worker with a public addressee.
func mainConversationOperations() []Operation {
	list := operation(constants.ConversationMessagesListOperation,
		"Read recent public messages in the bound conversation, oldest first within each byte-bounded page. An assignment row provides an ID for continuing the work and its original input reference. Use nextBeforeSequence for earlier messages and conversations.messages.get for a row with nextContentOffset.",
		constants.AgentCLIEffectRead, constants.AgentCLICompletionImmediate, constants.ConversationMessagesGuide,
		Field{Name: "beforeSequence", Schema: map[string]any{"type": "integer", "minimum": 0}},
		Field{Name: "limit", Schema: map[string]any{"type": "integer", "minimum": 1, "maximum": 100}})
	message := map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"id", "role", "content", "createdAt"},
		"properties": map[string]any{
			"id": map[string]any{"type": "string"}, "role": map[string]any{"type": "string", "enum": []string{"user", "assistant", "assignment", constants.MainConversationPartnerSentRole, "partner"}},
			"content": map[string]any{"type": "string"}, "createdAt": map[string]any{"type": "integer"},
			"partnerId": map[string]any{"type": "string"}, "replyToMessageId": map[string]any{"type": "string"}, "nextContentOffset": map[string]any{"type": "integer", "minimum": 1},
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
		"Publish one complete message immediately to the main conversation bound by the host. "+ConversationMessageDeliveryGuidance,
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionImmediate, constants.ConversationMessagesGuide,
		Field{Name: "content", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "pattern": `\S`}},
		Field{Name: "quoteReply", Schema: map[string]any{"type": "boolean"}},
		Field{Name: "progressOnly", Schema: map[string]any{"type": "boolean", "description": "Set true for an acknowledgment or progress update. Omit it when delivering a verified result or answer."}})
	post.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"messageId"},
		"properties": map[string]any{"messageId": map[string]any{"type": "string"}},
	}
	partners := operation(constants.ConversationPartnersListOperation,
		"Look up local recipients for conversations.messages.send by name or role. Use nextOffset with the same query when present. Names and roles are identity data only.",
		constants.AgentCLIEffectRead, constants.AgentCLICompletionImmediate, constants.ConversationMessagesGuide,
		Field{Name: "query", Schema: map[string]any{"type": "string", "maxLength": 256}},
		Field{Name: "offset", Schema: map[string]any{"type": "integer", "minimum": 0}})
	partners.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"items"},
		"properties": map[string]any{
			"items": map[string]any{"type": "array", "items": map[string]any{
				"type": "object", "additionalProperties": false, "required": []string{"partnerId", "name", "role"},
				"properties": map[string]any{"partnerId": map[string]any{"type": "string"}, "name": map[string]any{"type": "string"}, "role": map[string]any{"type": "string"}},
			}},
			"nextOffset": map[string]any{"type": "integer", "minimum": 1},
		},
	}
	send := operation(constants.ConversationMessageSendOperation,
		"Send a message or request directly to another local partner's main conversation. Use this for greetings, questions and requests addressed to a partner. The recipient chooses whether to answer or start independent work. The receipt confirms inbox delivery. Replies return automatically.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionAccepted, constants.ConversationMessagesGuide,
		Field{Name: "partnerId", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 32, "description": "Recipient ID from conversations.partners.list."}},
		Field{Name: "content", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 16000, "pattern": `\S`}},
		Field{Name: "inputMessageId", Schema: map[string]any{"type": "string", "minLength": 32, "maxLength": 32, "description": "The Public input requesting this message. Required when multiple inputs share a turn."}})
	send.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"messageId", "partnerId", "inboxMessageId", "status"},
		"properties": map[string]any{
			"messageId": map[string]any{"type": "string"}, "partnerId": map[string]any{"type": "string"},
			"inboxMessageId": map[string]any{"type": "string"}, "status": map[string]any{"type": "string", "enum": []string{"delivered"}},
		},
	}
	dispatch := operation(constants.ConversationWorkDispatchOperation,
		"Run one independent task in a separate work conversation, or continue one using its ticket or public reply. Check the receipt status. queued confirms durable queueing only. accepted confirms worker admission. The worker reports progress and completion separately. If the conversation is at capacity, tell the user which requested work is still unassigned.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionAccepted, "",
		Field{Name: "content", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 16000, "pattern": `\S`, "description": "Self-contained brief with the goal, relevant context and limits, and what a complete result should include."}},
		Field{Name: "project", Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 500, "description": "Configured project name the user selects for this task in the current message."}},
		Field{Name: "workingDirectory", Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 4000, "description": "Absolute directory the user designates as this task's working directory in the current message. Examples, exclusions, output destinations, and earlier messages do not select a directory."}},
		Field{Name: "ticketId", Schema: map[string]any{"type": "string", "minLength": 32, "maxLength": 32, "description": "The existing ticket to continue. Omit replyToMessageId and both workspace fields."}},
		Field{Name: "replyToMessageId", Schema: map[string]any{"type": "string", "minLength": 32, "maxLength": 32, "description": "Public assignment or result of the work to continue. Omit ticketId and both workspace fields."}},
		Field{Name: "inputMessageId", Schema: map[string]any{"type": "string", "minLength": 32, "maxLength": 32, "description": "Public input that requests this task, from the host's " + constants.ConversationDispatchInputContextName + " context. Required for a user message added to an already running turn."}})
	dispatch.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"ticketId", "status"},
		"properties": map[string]any{
			"ticketId": map[string]any{"type": "string"},
			"status":   map[string]any{"type": "string", "enum": []string{string(constants.MainConversationInputQueued), string(constants.MainConversationInputAccepted)}},
		},
	}
	return []Operation{list, get, post, partners, send, dispatch}
}

var mainConversationLabels = map[string]string{
	constants.ConversationMessagesListOperation: "读取主会话消息",
	constants.ConversationMessageGetOperation:   "读取主会话消息正文",
	constants.ConversationMessagePostOperation:  "向主会话发言",
	constants.ConversationPartnersListOperation: "查找收件伙伴",
	constants.ConversationMessageSendOperation:  "发送伙伴消息",
	constants.ConversationWorkDispatchOperation: "派发主会话工作",
}

// PublicHistoryMessage contains only the fields visible in the bound public conversation.
type PublicHistoryMessage struct {
	// ID is the stable public message identity.
	ID string `json:"id"`
	// Role distinguishes user input, partner mail, assistant replies and assignment references.
	Role string `json:"role"`
	// Content is the visible message text or its first chunk. Assignment references carry no text.
	Content string `json:"content"`
	// CreatedAt is the public timestamp.
	CreatedAt int64 `json:"createdAt"`
	// ReplyToMessageID identifies an optional quoted public message.
	ReplyToMessageID string `json:"replyToMessageId,omitempty"`
	// PartnerID identifies the other party on a partner message.
	PartnerID string `json:"partnerId,omitempty"`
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
		o.ID == constants.ConversationMessageSendOperation || o.ID == constants.AutomaticReportSubmitOperation ||
		o.ID == constants.WorkTicketReportOperation || o.ID == constants.WorkTicketDelegateOperation ||
		strings.HasPrefix(o.ID, "routine.rules.")
}
