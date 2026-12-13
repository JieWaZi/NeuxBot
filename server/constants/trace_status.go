package constants

//go:generate toolx gen enum TraceStatus

// TraceStatus 表示执行轨迹及其步骤的状态。
type TraceStatus string

const (
	// TraceStatusRunning 表示仍在运行。
	TraceStatusRunning TraceStatus = "running"
	// TraceStatusWaiting 表示等待交互。
	TraceStatusWaiting TraceStatus = "waiting"
	// TraceStatusCompleted 表示正常完成。
	TraceStatusCompleted TraceStatus = "completed"
	// TraceStatusFailed 表示执行失败。
	TraceStatusFailed TraceStatus = "failed"
	// TraceStatusCanceled 表示已取消。
	TraceStatusCanceled TraceStatus = "canceled"
	// TraceStatusInterrupted 表示结束时未收到完成证据。
	TraceStatusInterrupted TraceStatus = "interrupted"
)
