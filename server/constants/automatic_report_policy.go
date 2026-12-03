package constants

//go:generate toolx gen enum AutomaticReportPolicy

// AutomaticReportNoChanges 用于恢复旧协议已经接纳的运行。
const AutomaticReportNoChanges = "[NEUX_NO_CHANGES]"

// AutomaticReportSubmitOperation 接纳本次自动运行的结构化汇报选择。
const AutomaticReportSubmitOperation = "routine.reports.submit"

// AutomaticReportOutcomeReport 表示本次检查有应当投递的正文。
const AutomaticReportOutcomeReport = "report"

// AutomaticReportOutcomeNoChanges 表示本次检查完成且没有变化需要报告。
const AutomaticReportOutcomeNoChanges = "no_changes"

// AutomaticReportPolicy 决定完成运行后是否应汇报。
type AutomaticReportPolicy string

const (
	// AutomaticReportPolicyUnspecified 表示尚未设置汇报策略。
	AutomaticReportPolicyUnspecified AutomaticReportPolicy = ""
	// AutomaticReportPolicyAlways 对每次完成的运行发出报告。
	AutomaticReportPolicyAlways AutomaticReportPolicy = "always"
	// AutomaticReportPolicyChangesOnly 只发布有变化的正文。
	AutomaticReportPolicyChangesOnly AutomaticReportPolicy = "changes_only"
)
