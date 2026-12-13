package constants

//go:generate toolx gen enum TraceCoverage

// TraceCoverage 表示轨迹采集覆盖范围。
type TraceCoverage string

const (
	// TraceCoverageNone 表示未采集。
	TraceCoverageNone TraceCoverage = "none"
	// TraceCoveragePartial 表示部分阶段有记录。
	TraceCoveragePartial TraceCoverage = "partial"
	// TraceCoverageComplete 表示已覆盖本轮可观测阶段。
	TraceCoverageComplete TraceCoverage = "complete"
)
