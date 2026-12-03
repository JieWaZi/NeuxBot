package capability

import "github.com/JieWaZi/NeuxBot/server/constants"

const (
	// ProjectRouteSubmit is the sole mutation allowed in a private Router turn.
	ProjectRouteSubmit = "routing.decisions.submit"
	// ProjectRouteGuide describes the Router proposal and its receipt boundary.
	ProjectRouteGuide = "routing.decisions"
)

func projectRouteOperation() Operation {
	choice := func(name string, required bool, values ...string) Field {
		return Field{Name: name, Required: required, Schema: map[string]any{"type": "string", "enum": values}}
	}
	boundedText := func(name string, maximum int) Field {
		return Field{Name: name, Schema: map[string]any{"type": "string", "minLength": 1, "maxLength": maximum, "pattern": `\S`}}
	}
	rule := map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"operation", "params"},
		"properties": map[string]any{
			"operation": map[string]any{"type": "string", "enum": []string{RuleList, RuleGet, RuleCreate, RuleUpdate, RuleDelete}},
			"params":    map[string]any{"type": "object"},
			"taskName":  boundedText("taskName", 120).Schema,
		},
	}
	op := operation(ProjectRouteSubmit, "Submit one scope-checked routing decision for the current input. A valid proposal does not start work or publish a message. Use receipts_get with the original requestId if the reply is lost.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionCandidate, ProjectRouteGuide,
		choice("action", true, "default", "clarify", "resume", "dispatch", "rules"),
		choice("scope", false, "managed", "project", "directory"),
		Field{Name: "choice", Schema: map[string]any{"type": "integer", "minimum": 1}},
		scalar("continuePrevious", "boolean", false), boundedText("message", 2000), boundedText("acknowledgment", 240),
		Field{Name: "ruleCommands", Schema: map[string]any{"type": "array", "items": rule, "minItems": 1, "maxItems": 3}},
	)
	op.OutputSchema = map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"action"},
		"properties": map[string]any{"action": op.InputSchema["properties"].(map[string]any)["action"]},
	}
	return op
}
