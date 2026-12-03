package capability

import "github.com/JieWaZi/NeuxBot/server/constants"

const (
	// ReviewDecisionSubmit receives memory operations and a potential skill suggestion.
	ReviewDecisionSubmit = "review.decisions.submit"
	// ReviewDraftSubmit receives the draft for an authorized skill suggestion.
	ReviewDraftSubmit = "review.drafts.submit"
	// ReviewGuide describes the two background review submission contracts.
	ReviewGuide = "review"
)

func reviewOperations() []Operation {
	text := map[string]any{"type": "string", "minLength": 1}
	object := func(required []string, properties map[string]any) map[string]any {
		return map[string]any{"type": "object", "required": required, "properties": properties, "additionalProperties": false}
	}
	enum := func(values ...string) map[string]any { return map[string]any{"type": "string", "enum": values} }
	evidence := map[string]any{"type": "array", "minItems": 1, "maxItems": 12, "items": text}
	change := object([]string{"action", "evidenceIds"}, map[string]any{
		"action": enum("add", "update", "forget"), "evidenceIds": evidence,
		"memoryId": text, "content": text, "core": map[string]any{"type": "boolean"},
	})
	skill := object([]string{"action", "signal", "lesson", "sourceMessageIds"}, map[string]any{
		"action": enum("create", "update"), "signal": enum("correction", "technique", "outdated_skill"),
		"lesson": text, "sourceMessageIds": evidence, "name": text, "skillId": text,
	})
	decision := operation(ReviewDecisionSubmit, "Submit the enabled review fields and reference only evidence and targets supplied for this review.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionCandidate, ReviewGuide,
		Field{Name: "operations", Schema: map[string]any{"type": "array", "maxItems": 20, "items": change}},
		Field{Name: "skill", Schema: map[string]any{"anyOf": []any{skill, map[string]any{"type": "null"}}}})
	decision.InputSchema["anyOf"] = []any{map[string]any{"required": []string{"operations"}}, map[string]any{"required": []string{"skill"}}}
	edit := object([]string{"before", "after"}, map[string]any{"before": text, "after": map[string]any{"type": "string"}})
	revision := object([]string{"edits"}, map[string]any{"description": text, "edits": map[string]any{"type": "array", "items": edit}})
	draft := operation(ReviewDraftSubmit, "Submit the authorized new skill Markdown or an exact revision against its frozen source.",
		constants.AgentCLIEffectMutation, constants.AgentCLICompletionCandidate, ReviewGuide,
		Field{Name: "markdown", Schema: text}, Field{Name: "revision", Schema: revision})
	draft.InputSchema["oneOf"] = []any{map[string]any{"required": []string{"markdown"}}, map[string]any{"required": []string{"revision"}}}
	return []Operation{decision, draft}
}
