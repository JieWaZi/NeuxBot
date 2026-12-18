package capability

import (
	"fmt"

	"github.com/JieWaZi/NeuxBot/server/constants"
)

// WorkModelGuidance keeps the selection order identical across CLI and MCP handoffs.
const WorkModelGuidance = "Set requested runtimeId (CLI) and/or model. Without model choose difficulty (simple/complex/extreme)."

// WorkModelSelection is an agent's per-task choice. The host resolves registered runtimes and accounts.
type WorkModelSelection struct {
	// RuntimeID names a CLI or registered profile explicitly requested for this task.
	RuntimeID string
	// Model is the model ID or name explicitly requested for this task.
	Model string
	// Difficulty selects a recipient preset when Model is absent.
	Difficulty string
}

// WorkModelFromParams reads validated handoff arguments.
func WorkModelFromParams(params map[string]any) WorkModelSelection {
	runtimeID, _ := params["runtimeId"].(string)
	model, _ := params["model"].(string)
	difficulty, _ := params["difficulty"].(string)
	return WorkModelSelection{RuntimeID: runtimeID, Model: model, Difficulty: difficulty}
}

func workRuntimeField() Field {
	return Field{Name: "runtimeId", Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 120, "pattern": `\S`, "description": "CLI or profile explicitly requested by the user. Use its registered ID or unique display name, never a command or path. Without model choose difficulty, using a matching preset or this CLI's defaults."}}
}

func workModelField() Field {
	return Field{Name: "model", Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 200, "pattern": `\S`, "description": "Model ID or unambiguous name explicitly requested by the user for this task. Overrides difficulty."}}
}

func workDifficultyField() Field {
	return Field{Name: "difficulty", Schema: map[string]any{"type": "string", "enum": []string{"simple", "complex", "extreme"}, "description": "Choose simple for routine work, complex for multi-step tasks, extreme for exceptional difficulty. Empty presets inherit. Omit for ordinary continuations."}}
}

// workTicketReportOperation describes the result mutation granted to a ticket worker.
func workTicketReportOperation() Operation {
	report := operation(constants.WorkTicketReportOperation,
		"Report progress, a wait, a blocker or a completed result to the original conversation for this work ticket.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionImmediate, "",
		Field{Name: "kind", Required: true, Schema: map[string]any{"type": "string", "enum": []string{constants.WorkTicketReportKindProgress, string(constants.WorkTicketStatusWaiting), string(constants.WorkTicketStatusBlocked), string(constants.WorkTicketStatusCompleted)}}},
		Field{Name: "content", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 16000, "pattern": `\S`}})
	report.ScopeKind = constants.WorkTicketCapability
	report.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"messageId"},
		"properties": map[string]any{"messageId": map[string]any{"type": "string"}},
	}
	return report
}

func workTicketCollaborationOperations() []Operation {
	delegate := operation(constants.WorkTicketDelegateOperation,
		fmt.Sprintf("Assign work to a local partner or team. Results return to this ticket. Content and context together allow %d UTF-8 bytes.", constants.WorkTicketDelegationBytes),
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionImmediate, "",
		Field{Name: "subjectType", Required: true, Schema: map[string]any{"type": "string", "enum": []string{"waker", "team"}}},
		Field{Name: "subjectId", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 32}},
		Field{Name: "content", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 16000, "pattern": `\S`}},
		Field{Name: "context", Schema: map[string]any{"type": "string", "maxLength": 16000}},
		workRuntimeField(), workModelField(), workDifficultyField(),
		Field{Name: "questionOnly", Schema: map[string]any{"type": "boolean"}})
	delegate.ScopeKind = constants.WorkTicketCapability
	delegate.OutputSchema = map[string]any{"type": "object", "additionalProperties": false, "required": []string{"ticketId"},
		"properties": map[string]any{"ticketId": map[string]any{"type": "string"}}}
	results := operation(constants.WorkTicketResultsOperation,
		"Read results sent only to this work ticket by its direct children.", constants.AgentCLIEffectRead, constants.AgentCLICompletionImmediate, "",
		Field{Name: "reportId", Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 32}})
	results.ScopeKind = constants.WorkTicketCapability
	results.OutputSchema = map[string]any{"type": "object", "required": []string{"reports"},
		"properties": map[string]any{"reports": map[string]any{"type": "array", "items": map[string]any{"type": "object"}}}}
	reply := operation(constants.WorkTicketReplyOperation, fmt.Sprintf("Answer a direct child's waiting report in at most %d UTF-8 bytes.", constants.WorkTicketDelegationBytes),
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionAccepted, "",
		Field{Name: "reportId", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 32}},
		Field{Name: "content", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 16000, "pattern": `\S`}})
	reply.ScopeKind = constants.WorkTicketCapability
	reply.OutputSchema = map[string]any{"type": "object", "required": []string{"replyId"},
		"properties": map[string]any{"replyId": map[string]any{"type": "string"}}}
	wait := operation(constants.WorkTicketEventWaitOperation,
		"When the user wants to continue only after passing checks on this ticket's authorized GitHub pull request, register the condition and finish the current turn.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionAccepted, "",
		Field{Name: "kind", Required: true, Schema: map[string]any{"type": "string", "enum": []string{"checks_passed"}}})
	wait.ScopeKind = constants.WorkTicketCapability
	wait.OutputSchema = map[string]any{"type": "object", "required": []string{"id", "kind"},
		"properties": map[string]any{"id": map[string]any{"type": "string"}, "kind": map[string]any{"type": "string"}}}
	subscribe := operation(constants.WorkTicketEventSubscribeOperation,
		"Add an already observed pull request as context for this work ticket when explicitly requested. This does not claim responsibility for the PR.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionAccepted, "",
		Field{Name: "ruleId", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 32}},
		Field{Name: "observationId", Required: true, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": 64}})
	subscribe.ScopeKind = constants.WorkTicketCapability
	subscribe.OutputSchema = map[string]any{"type": "object", "required": []string{"topic"},
		"properties": map[string]any{"topic": map[string]any{"type": "string"}}}
	return []Operation{delegate, results, reply, wait, subscribe}
}
