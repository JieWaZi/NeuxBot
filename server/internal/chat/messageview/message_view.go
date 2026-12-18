package messageview

import (
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"

	"encoding/json"
	"fmt"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"

	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins"
)

// MessageViewBuilder 将权威日志记录逐条折叠为跨 Runtime 的消息展示快照。
type MessageViewBuilder struct {
	// increment 仅在实时转换期间记录本次输入实际触及的安全展示操作。
	increment *MessageIncrement
	// runningTools 保存各消息仍在运行的工具数，正文追加不遍历完成工具。
	runningTools map[string]int
	// forkLatestID 是当前窗口最后一条执行或继承检查点的消息身份。
	forkLatestID string
	// forkSessionID 是最后回合原生分叉检查所需的私有句柄。
	forkSessionID string
	// currentForkSessionID 是权威会话绑定确认的当前原生句柄。
	currentForkSessionID string
	// forkTeam 表示聊天属于团队共享工作区，不支持普通聊天分叉。
	forkTeam bool
	// publicOnly 只维护安全展示状态，不保留供分叉和文件详情使用的 Runtime 原始事件或 Diff。
	publicOnly bool
	// agentCommands 保存当前执行中由 Core 确认的命令事实，不能从工具输出建立。
	agentCommands map[string]map[string]eventlog.AgentCommandData
	// agentMatches 防止同一命令回执在多个原生工具行上重复变成业务活动。
	agentMatches map[string]map[string]string
	// messages 保存按创建顺序排列的当前消息快照。
	messages []Message
	// workspaceDirectory 保存 Chat 锁定的对话执行工作区根目录。
	workspaceDirectory string
	// projectSources 保存真实项目目录到工作区 projects 入口的冻结映射。
	projectSources []eventlog.ProjectSourceSnapshot
	// messageIndexes 保存消息标识到 messages 下标的映射。
	messageIndexes map[string]int
	// executionMessages 保存执行标识到 Assistant 消息标识的映射。
	executionMessages map[string]string
	// deliverySummaries 保留领域交付正文，原生消息内容替换不覆盖此正文。
	deliverySummaries map[string]string
	// workTicketReports 保留原执行已提交、可以引用的工单正文，原生正文替换不会覆盖报告。
	workTicketReports map[string][]MessageDisplayPart
	// toolIndexes 按消息与调用复合身份定位工具展示部件。
	toolIndexes map[string]map[string]int
	// toolStates 只保留当前工具的安全展示事实，不保留输入正文、输出或历史参数。
	toolStates map[string]map[string]*toolProjectionState
	// latestToolKeys 为缺少 Invocation 的旧审批事实定位最近的原生工具身份。
	latestToolKeys map[string]map[string]string
	// approvalCommands 按审批标识暂存仅在原生请求标题中提供的受限命令摘要。
	approvalCommands map[string]string
	// approvalResults 保存可能早于工具展示事件到达的审批结果。
	approvalResults map[string]map[string]ToolApprovalResult
	// textBuilders 保存正文和展示段的唯一可编辑文本缓冲；消息字段只引用不可变前缀视图。
	textBuilders map[string]map[string]*strings.Builder
	// pendingTextIndexes 保存尚未确定为过程说明或最终正文的文本部件下标。
	pendingTextIndexes map[string][]int
	// provisionalTextIndexes 保存工具仍在运行时暂归入过程区的尾部文本下标。
	provisionalTextIndexes map[string][]int
}

// ReplayMessages 重放权威日志，构建截至最新序号的消息展示视图。
func ReplayMessages(records []eventlog.Record) ([]Message, error) {
	return replayMessages(records, false)
}

// ReplayPublicMessages 构建公开历史快照，跳过仅供分叉和文件详情使用的完整 Diff。
func ReplayPublicMessages(records []eventlog.Record) ([]Message, error) {
	return replayMessages(records, true)
}

func replayMessages(records []eventlog.Record, public bool) ([]Message, error) {
	builder := NewMessageViewBuilder()
	if public {
		builder = NewPublicMessageViewBuilder()
	}
	for _, record := range records {
		if _, err := builder.Apply(record); err != nil {
			return nil, err
		}
	}
	return builder.snapshotMessages(public), nil
}

// NewMessageViewBuilder 建立一个可复用的增量消息视图构建器。
func NewMessageViewBuilder() *MessageViewBuilder {
	return &MessageViewBuilder{
		agentCommands:          make(map[string]map[string]eventlog.AgentCommandData),
		runningTools:           make(map[string]int),
		agentMatches:           make(map[string]map[string]string),
		messages:               make([]Message, 0),
		messageIndexes:         make(map[string]int),
		executionMessages:      make(map[string]string),
		deliverySummaries:      make(map[string]string),
		workTicketReports:      make(map[string][]MessageDisplayPart),
		toolIndexes:            make(map[string]map[string]int),
		toolStates:             make(map[string]map[string]*toolProjectionState),
		latestToolKeys:         make(map[string]map[string]string),
		approvalCommands:       make(map[string]string),
		approvalResults:        make(map[string]map[string]ToolApprovalResult),
		textBuilders:           make(map[string]map[string]*strings.Builder),
		pendingTextIndexes:     make(map[string][]int),
		provisionalTextIndexes: make(map[string][]int),
	}
}

// NewPublicMessageViewBuilder 建立只维护安全公开投影的增量构建器，避免流式工具参数长期驻留。
func NewPublicMessageViewBuilder() *MessageViewBuilder {
	builder := NewMessageViewBuilder()
	builder.publicOnly = true
	return builder
}

// Apply 应用一条权威记录，并返回发生公开快照变化的消息标识。
func (p *MessageViewBuilder) Apply(record eventlog.Record) (string, error) {
	switch record.Type {
	case constants.ChatEventTypeAgentCommandCommitted:
		return "", p.applyAgentCommand(record)
	case constants.ChatEventTypeMessageInherited:
		var inherited InheritedMessage
		if json.Unmarshal(record.Data, &inherited) != nil {
			return "", status_error.ChatLogCorrupted
		}
		message := inherited.Message
		message.InheritedSourceID = inherited.SourceMessageID
		if p.publicOnly && privateDelegationContinuation(message.Actor, message.Content) {
			return "", nil
		}
		message.ID = record.MessageID
		if message.Role == constants.MessageRoleAssistant {
			message.Fork = &MessageFork{ReasonCode: "position_missing"}
			if inherited.ForkBoundary != nil && inherited.ForkConfiguration != nil {
				p.forkLatestID = record.MessageID
				p.forkSessionID = ""
				p.setForkBoundary(&message, *inherited.ForkBoundary)
			}
		}
		if !p.publicOnly {
			message.FileChangeDiffs = inherited.Diffs
		}
		message.ID = record.MessageID
		for _, part := range message.DisplayParts {
			if part.Type == constants.MessageDisplayPartTool && part.ToolStatus == constants.MessageToolStatusRunning {
				p.runningTools[message.ID]++
			}
		}
		message.CreatedSequence = record.Sequence
		message.Revision = record.Sequence
		message.LiveRevision = record.Sequence
		p.messageIndexes[message.ID] = len(p.messages)
		p.messages = append(p.messages, message)
		return message.ID, nil
	case constants.ChatEventTypeCreated:
		return "", p.applyChatCreated(record)
	case constants.ChatEventTypeUserMessageCreated:
		return p.applyMessageCreated(record)
	case constants.ChatEventTypeExecutionCreated:
		return p.applyExecutionCreated(record)
	case constants.ChatEventTypeExecutionStarted:
		return p.applyExecutionStarted(record), nil
	case constants.ChatEventTypeExecutionWatchdogStopRequested:
		return p.applyWatchdogStopRequested(record)
	case constants.ChatEventTypeRuntimeEvent:
		return p.applyRuntimeEvent(record)
	case constants.ChatEventTypeFileChanges:
		return p.applyFileChanges(record)
	case constants.ChatEventTypeExecutionDelivery:
		return p.applyExecutionDelivery(record)
	case constants.ChatEventTypeApprovalRequested:
		var request eventlog.ApprovalRequestedData
		if json.Unmarshal(record.Data, &request) != nil {
			return "", status_error.ChatLogCorrupted
		}
		if request.ApprovalID != "" && (request.Kind == "execute" || request.Kind == "command") {
			command := request.Command
			if command == "" {
				command = request.Title
			}
			p.approvalCommands[request.ApprovalID] = traceField(traceText(command), 2048)
		}
		return "", nil
	case constants.ChatEventTypeApprovalResolved:
		return p.applyApprovalResolved(record)
	case constants.ChatEventTypeAssistantMessage,
		constants.ChatEventTypeToolMessage:
		return p.applyRuntimeMessage(record)
	case constants.ChatEventTypeExecutionCompleted,
		constants.ChatEventTypeExecutionFailed,
		constants.ChatEventTypeExecutionCanceled:
		return p.applyExecutionFinished(record)
	default:
		return "", nil
	}
}

// applyApprovalResolved 将安全审批结果附着到对应工具展示部件。
func (p *MessageViewBuilder) applyApprovalResolved(record eventlog.Record) (string, error) {
	var resolved eventlog.ApprovalResolvedData
	if err := json.Unmarshal(record.Data, &resolved); err != nil {
		return "", status_error.ChatLogCorrupted
	}
	if resolved.Result == "" || (resolved.ToolCallID == "" && resolved.ApprovalID == "") {
		return "", status_error.ChatLogCorrupted
	}
	if resolved.Command == "" {
		resolved.Command = p.approvalCommands[resolved.ApprovalID]
	}
	delete(p.approvalCommands, resolved.ApprovalID)
	// MCP 表单审批只结算请求，没有对应的工具展示部件。
	if resolved.ToolCallID == "" {
		return "", nil
	}
	result := ToolApprovalResult{
		Result:     resolved.Result,
		OptionKind: resolved.OptionKind,
		OptionName: resolved.OptionName,
		Command:    resolved.Command,
	}
	results := p.approvalResults[record.ExecutionID]
	if results == nil {
		results = make(map[string]ToolApprovalResult)
		p.approvalResults[record.ExecutionID] = results
	}
	messageID := p.executionMessages[record.ExecutionID]
	key := toolProjectionKey(record.InvocationID, resolved.ToolCallID)
	if record.InvocationID == "" {
		key = p.latestToolKeys[messageID][resolved.ToolCallID]
		if key == "" {
			key = resolved.ToolCallID
		}
	}
	results[key] = result
	messageIndex, messageExists := p.messageIndexes[messageID]
	toolIndex, toolExists := p.toolIndexes[messageID][key]
	if !messageExists || !toolExists {
		return "", nil
	}
	message := &p.messages[messageIndex]
	message.DisplayParts[toolIndex].ToolApprovalResult = cloneToolApprovalResult(result)
	p.incrementTool(message.DisplayParts[toolIndex])
	message.Revision = max(message.Revision+1, record.Sequence)
	message.UpdatedAt = record.RecordedAt
	return message.ID, nil
}

// Messages 返回与构建器内部状态隔离的消息快照；公开构建器不提供私有 Runtime 事件与 Diff。
func (p *MessageViewBuilder) Messages() []Message {
	return p.snapshotMessages(false)
}

func (p *MessageViewBuilder) snapshotMessages(public bool) []Message {
	messages := make([]Message, len(p.messages))
	for index, message := range p.messages {
		messages[index] = p.snapshotMessage(message, public)
	}
	return messages
}

// snapshotMessage 在读取边界派生文件视图，避免每条事件都重扫此前的工具历史。
func (p *MessageViewBuilder) snapshotMessage(message Message, public bool) Message {
	// 文件成果只消费独立快照引用，工具历史不再参与成果派生。
	message.FileChangeDiffs = nil
	if message.Fork != nil {
		fork := *message.Fork
		message.Fork = &fork
		switch {
		case p.forkTeam:
			fork.Available, fork.ReasonCode = false, "team"
		case message.Status != constants.ExecutionStatusCompleted && message.Status != constants.ExecutionStatusFailed && message.Status != constants.ExecutionStatusCanceled:
			fork.Available, fork.ReasonCode = false, "unfinished"
		case fork.LatestOnly && message.ID != p.forkLatestID:
			fork.Available, fork.ReasonCode = false, "latest_only"
		case fork.LatestOnly && message.ID == p.forkLatestID:
			if !message.Inherited && (p.currentForkSessionID == "" || p.currentForkSessionID != p.forkSessionID) {
				fork.Available, fork.ReasonCode = false, "session_changed"
			}
		}
		message.Fork = &fork
	}
	// 继承消息没有 Runtime 事件或增量工具索引，直接保留权威继承快照中的文件摘要。
	message = cloneMessage(message, public)
	if text := p.deliverySummaries[message.ID]; text != "" {
		appendPublicDeliveryText(&message, MessageDisplayPart{ID: DeliveryPartID(message.ID), Type: constants.MessageDisplayPartText, Text: text})
	}
	for _, part := range p.workTicketReports[message.ID] {
		appendPublicDeliveryText(&message, part)
	}
	message.Readable = ReadingKind(message) != ""
	return message
}

func appendPublicDeliveryText(message *Message, part MessageDisplayPart) {
	if message.Content != "" {
		message.Content += "\n\n"
	}
	message.Content += part.Text
	message.DisplayParts = append(message.DisplayParts, part)
}

// DeliveryPartID 返回助手消息所附交付摘要的稳定部件标识。
func DeliveryPartID(messageID string) string {
	return messageID + ":delivery"
}

// AssistantResponseText 提取公开答复，成功回合只保留最后一组连续正文。
func (message Message) AssistantResponseText(finalOnly bool) string {
	var paragraphs []string
	separated := false
	for _, part := range message.DisplayParts {
		switch part.Type {
		case constants.MessageDisplayPartText:
			if part.ID == DeliveryPartID(message.ID) || strings.TrimSpace(part.Text) == "" {
				continue
			}
			if finalOnly && separated {
				paragraphs = paragraphs[:0]
			}
			paragraphs = append(paragraphs, part.Text)
			separated = false
		case constants.MessageDisplayPartTool:
			separated = true
		case constants.MessageDisplayPartProcessCommentary, constants.MessageDisplayPartReasoning:
			separated = separated || strings.TrimSpace(part.Text) != ""
		}
	}
	return strings.Join(paragraphs, "\n\n")
}

func (p *MessageViewBuilder) applyExecutionDelivery(record eventlog.Record) (string, error) {
	var data eventlog.ExecutionDeliveryData
	if json.Unmarshal(record.Data, &data) != nil {
		return "", status_error.ChatLogCorrupted
	}
	if record.MessageID != record.ExecutionID && data.IsTransferredWorkReport() {
		if record.MessageID == "" || record.MessageID != data.SourceID || strings.TrimSpace(data.Summary) == "" {
			return "", status_error.ChatLogCorrupted
		}
		message := Message{
			ID: record.MessageID, Role: constants.MessageRoleAssistant, Actor: constants.WorkTicketReportActor,
			SourceChatID: data.SourceChatID, SourceWakerID: data.SourceWakerID, Content: data.Summary,
			DisplayParts: []MessageDisplayPart{{ID: displayPartID(record.MessageID, 1), Type: constants.MessageDisplayPartText, Text: data.Summary}},
			Revision:     record.Sequence, LiveRevision: record.Sequence, CreatedSequence: record.Sequence,
			CreatedAt: record.RecordedAt, UpdatedAt: record.RecordedAt,
		}
		if index, exists := p.messageIndexes[message.ID]; exists {
			current := p.messages[index]
			if current.Content != message.Content || current.SourceChatID != message.SourceChatID || current.SourceWakerID != message.SourceWakerID {
				return "", status_error.ChatLogCorrupted
			}
			return "", nil
		}
		p.messageIndexes[message.ID] = len(p.messages)
		p.messages = append(p.messages, message)
		return message.ID, nil
	}
	index, exists := p.messageIndexes[record.MessageID]
	if !exists {
		return "", nil
	}
	message := &p.messages[index]
	if message.ExecutionID != record.ExecutionID || message.Role != constants.MessageRoleAssistant {
		return "", status_error.ChatLogCorrupted
	}
	if data.WorkTicketReport {
		if data.SourceID == "" || strings.TrimSpace(data.Summary) == "" {
			return "", status_error.ChatLogCorrupted
		}
		reports := p.workTicketReports[message.ID]
		for _, report := range reports {
			if report.ID != data.SourceID {
				continue
			}
			if report.Text != data.Summary {
				return "", status_error.ChatLogCorrupted
			}
			return "", nil
		}
		p.workTicketReports[message.ID] = append(reports, MessageDisplayPart{
			ID: data.SourceID, Type: constants.MessageDisplayPartText, Text: data.Summary,
		})
		message.Revision = max(message.Revision+1, record.Sequence)
		message.UpdatedAt = record.RecordedAt
		return message.ID, nil
	}
	for _, attachment := range data.Attachments {
		if !slices.ContainsFunc(message.Attachments, func(current eventlog.AttachmentReference) bool { return current.Path == attachment.Path }) {
			message.Attachments = append(message.Attachments, attachment)
		}
	}
	if data.Summary != "" {
		p.deliverySummaries[message.ID] = data.Summary
	}
	if task := data.AutomaticTaskReceipt; task != nil {
		if !slices.ContainsFunc(message.AutomaticTaskReceipts, func(current eventlog.AutomaticTaskReceipt) bool {
			return current.ReceiptID == task.ReceiptID
		}) {
			message.AutomaticTaskReceipts = append(message.AutomaticTaskReceipts, *task)
		}
	}
	message.Revision = max(message.Revision+1, record.Sequence)
	message.UpdatedAt = record.RecordedAt
	return message.ID, nil
}

// PublicMessage 返回不携带 Runtime 原始事件的指定消息快照。
func (p *MessageViewBuilder) PublicMessage(messageID string) *Message {
	index, exists := p.messageIndexes[messageID]
	if !exists {
		return nil
	}
	message := p.snapshotMessage(p.messages[index], true)
	return &message
}

// MessageLiveRevision 读取完整内容已经覆盖的实时版本，不物化消息。
func (p *MessageViewBuilder) MessageLiveRevision(messageID string) int64 {
	index, exists := p.messageIndexes[messageID]
	if !exists {
		return 0
	}
	return p.messages[index].LiveRevision
}

// MessageRevision 读取当前消息修订号，供事件游标恢复去重使用，不生成完整快照。
func (p *MessageViewBuilder) MessageRevision(messageID string) int64 {
	index, exists := p.messageIndexes[messageID]
	if !exists {
		return 0
	}
	return p.messages[index].Revision
}

func (p *MessageViewBuilder) applyChatCreated(record eventlog.Record) error {
	var data eventlog.ChatCreatedData
	if err := json.Unmarshal(record.Data, &data); err != nil {
		return status_error.ChatLogError
	}
	p.forkTeam = data.ThreadWorkspaceID != ""
	p.workspaceDirectory = data.WorkspaceDirectory
	p.projectSources = append([]eventlog.ProjectSourceSnapshot(nil), data.ProjectSources...)
	return nil
}

// workspacePathScope 返回当前 Chat 的消息文件逻辑路径映射。
func (p *MessageViewBuilder) workspacePathScope() workspacePathScope {
	return workspacePathScope{
		workspaceDirectory: p.workspaceDirectory,
		projectSources:     p.projectSources,
	}
}

func (p *MessageViewBuilder) applyMessageCreated(record eventlog.Record) (string, error) {
	var data eventlog.MessageCreatedData
	if err := json.Unmarshal(record.Data, &data); err != nil {
		return "", status_error.ChatLogError
	}
	if p.publicOnly && (data.Actor == constants.WakerOnboardingActor || privateDelegationContinuation(data.Actor, data.Content)) {
		return "", nil
	}
	message := Message{
		MainConversationTriggerID: data.MainConversationTriggerID,
		ID:                        record.MessageID,
		ExecutionID:               record.ExecutionID,
		SubmissionID:              data.SubmissionID,
		Role:                      data.Role,
		Actor:                     data.Actor,
		SourceWakerID:             data.SourceWakerID,
		SourceChatID:              data.SourceChatID,
		Truncated:                 data.Truncated,
		Content:                   data.Content,
		AttachmentOnly:            data.AttachmentOnly,
		CodeReferenceOnly:         data.CodeReferenceOnly,
		ReplyTo:                   data.ReplyTo,
		Attachments:               append([]eventlog.AttachmentReference(nil), data.Attachments...),
		Plugins:                   append([]plugins.Snapshot(nil), data.Plugins...),
		Skills:                    append([]eventlog.MessageSkillReference(nil), data.Skills...),
		Connectors:                append([]eventlog.MessageConnectorReference(nil), data.Connectors...),
		CodeReferences:            append([]eventlog.CodeReference(nil), data.CodeReferences...),
		Workflow:                  data.Workflow,
		Revision:                  record.Sequence,
		LiveRevision:              record.Sequence,
		CreatedSequence:           record.Sequence,
		CreatedAt:                 record.RecordedAt,
		UpdatedAt:                 record.RecordedAt,
	}
	if data.Content != "" {
		message.DisplayParts = []MessageDisplayPart{{
			ID:   displayPartID(record.MessageID, 1),
			Type: constants.MessageDisplayPartText,
			Text: data.Content,
		}}
		p.pendingTextIndexes[record.MessageID] = []int{0}
	}
	p.messageIndexes[message.ID] = len(p.messages)
	p.messages = append(p.messages, message)
	return message.ID, nil
}

func privateDelegationContinuation(actor, content string) bool {
	if actor == constants.WorkTicketContinuationActor {
		return true
	}
	if actor != constants.WorkTicketHostActor {
		return false
	}
	// 旧日志与首条委派共用 Actor，仅隐藏宿主生成的完整固定指令。
	switch content {
	case constants.WorkTicketResultsPrompt, constants.WorkTicketResultsPrompt + constants.WorkTicketBlockedResultsPrompt, constants.WorkTicketQuestionPrompt, constants.WorkTicketAnswerPrompt:
		return true
	default:
		return false
	}
}

func (p *MessageViewBuilder) applyExecutionCreated(record eventlog.Record) (string, error) {
	var data eventlog.ExecutionCreatedData
	if err := json.Unmarshal(record.Data, &data); err != nil {
		return "", status_error.ChatLogError
	}
	messageID := record.ExecutionID
	if messageID != "" {
		p.forkLatestID = messageID
		p.forkSessionID = ""
		p.executionMessages[record.ExecutionID] = messageID
		if index, exists := p.messageIndexes[messageID]; exists {
			message := &p.messages[index]
			if data.RequestedAt > 0 && data.RequestedAt <= record.RecordedAt {
				message.RunMetrics = &MessageRunMetrics{StartedAt: data.RequestedAt}
			}
			message.Fork = &MessageFork{ReasonCode: "session_missing"}
			message.ExecutionID = record.ExecutionID
			message.SubmissionID = data.SubmissionID
			message.SteerExecutionID = data.SteerExecutionID
			message.Status = constants.ExecutionStatusPending
			message.Revision = max(message.Revision+1, record.Sequence)
			message.UpdatedAt = record.RecordedAt
			return message.ID, nil
		}
		message := Message{
			ID:               messageID,
			Fork:             &MessageFork{ReasonCode: "session_missing"},
			SteerExecutionID: data.SteerExecutionID,
			SubmissionID:     data.SubmissionID,
			Role:             constants.MessageRoleAssistant,
			Revision:         record.Sequence,
			LiveRevision:     record.Sequence,
			CreatedSequence:  record.Sequence,
			ExecutionID:      record.ExecutionID,
			Status:           constants.ExecutionStatusPending,
			CreatedAt:        record.RecordedAt,
			UpdatedAt:        record.RecordedAt,
		}
		if data.RequestedAt > 0 && data.RequestedAt <= record.RecordedAt {
			message.RunMetrics = &MessageRunMetrics{StartedAt: data.RequestedAt}
		}
		p.messageIndexes[message.ID] = len(p.messages)
		p.messages = append(p.messages, message)
		return message.ID, nil
	}
	return "", nil
}

func (p *MessageViewBuilder) applyExecutionStarted(record eventlog.Record) string {
	messageID := p.executionMessages[record.ExecutionID]
	if index, exists := p.messageIndexes[messageID]; exists {
		message := &p.messages[index]
		if message.RunMetrics == nil {
			message.RunMetrics = &MessageRunMetrics{}
		}
		if message.RunMetrics.StartedAt == 0 {
			message.RunMetrics.StartedAt = record.RecordedAt
		}
	}
	if p.updateStatus(messageID, constants.ExecutionStatusRunning, record, "", "", 0) {
		p.messages[p.messageIndexes[messageID]].LiveRevision = p.MessageRevision(messageID)
		return messageID
	}
	return ""
}

func (p *MessageViewBuilder) applyRuntimeMessage(record eventlog.Record) (string, error) {
	index, exists := p.messageIndexes[record.MessageID]
	if !exists {
		return "", nil
	}
	var runtimeMessage eventlog.RuntimeMessageData
	if err := json.Unmarshal(record.Data, &runtimeMessage); err != nil {
		return "", status_error.ChatLogError
	}
	if runtimeMessage.MessageRevision <= 0 {
		return "", status_error.ChatLogError
	}
	message := &p.messages[index]
	for _, content := range runtimeMessage.Content {
		if err := p.applyRuntimeContent(record, message, content.Type, content.Data); err != nil {
			return "", err
		}
	}
	message.Revision = max(message.Revision, runtimeMessage.MessageRevision)
	message.LiveRevision = max(message.LiveRevision, runtimeMessage.MessageRevision)
	message.UpdatedAt = record.RecordedAt
	return message.ID, nil
}

// applyRuntimeEvent 只供未持久化的 transient Runtime 事件构建实时消息快照。
func (p *MessageViewBuilder) applyRuntimeEvent(record eventlog.Record) (string, error) {
	index, exists := p.messageIndexes[record.MessageID]
	if !exists {
		return "", nil
	}
	var runtimeEvent eventlog.RuntimeEventData
	if err := json.Unmarshal(record.Data, &runtimeEvent); err != nil {
		return "", status_error.ChatLogError
	}
	if runtimeEvent.MessageRevision <= 0 {
		return "", status_error.ChatLogError
	}
	message := &p.messages[index]
	if err := p.applyRuntimeContent(record, message, runtimeEvent.Type, runtimeEvent.Data); err != nil {
		return "", err
	}
	message.Revision = runtimeEvent.MessageRevision
	message.LiveRevision = runtimeEvent.MessageRevision
	message.UpdatedAt = record.RecordedAt
	return message.ID, nil
}

func (p *MessageViewBuilder) applyRuntimeContent(
	record eventlog.Record,
	message *Message,
	contentType constants.RuntimeEventType,
	data json.RawMessage,
) error {
	event := MessageRuntimeEvent{
		Sequence:     record.Sequence,
		RecordedAt:   record.RecordedAt,
		InvocationID: record.InvocationID,
		Type:         contentType,
		Data:         data,
	}
	if !p.publicOnly {
		event.Data = append(json.RawMessage(nil), data...)
		message.RuntimeEvents = append(message.RuntimeEvents, event)
	}
	if err := p.applyDisplayEvent(message, event); err != nil {
		return err
	}
	return nil
}

func (p *MessageViewBuilder) applyWatchdogStopRequested(record eventlog.Record) (string, error) {
	var stop eventlog.WatchdogStopRequestedData
	if json.Unmarshal(record.Data, &stop) != nil || stop.ExecutionID != record.ExecutionID || stop.ReasonCode == "" {
		return "", status_error.ChatLogCorrupted
	}
	messageID := p.executionMessages[record.ExecutionID]
	if index, exists := p.messageIndexes[messageID]; exists && p.messages[index].Status == constants.ExecutionStatusRunning {
		p.messages[index].ErrorMessageSource = constants.ErrorMessageSourceLocalized
		p.updateStatus(messageID, constants.ExecutionStatusRunning, record, stop.ReasonCode, "", 0)
		return messageID, nil
	}
	return "", nil
}

func (p *MessageViewBuilder) applyExecutionFinished(record eventlog.Record) (string, error) {
	var finished eventlog.ExecutionFinishedData
	if err := json.Unmarshal(record.Data, &finished); err != nil {
		return "", status_error.ChatLogError
	}
	messageID := p.executionMessages[record.ExecutionID]
	if index, exists := p.messageIndexes[messageID]; exists {
		message := &p.messages[index]
		message.EventDeliveryFailed = finished.Status == constants.ExecutionStatusFailed &&
			finished.FailureCode == constants.RuntimeFailureCodeEventDelivery && finished.ErrorCode == status_error.RuntimeExecutionFailed.Key() &&
			finished.ErrorMessageSource == constants.ErrorMessageSourceLocalized && len(finished.ErrorParams) == 0
		message.ErrorParams = finished.ErrorParams
		message.ErrorMessageSource = finished.ErrorMessageSource
		message.LiveRevision = max(message.LiveRevision, finished.MessageRevision)
		p.releaseProvisionalText(message)
		if message.RunMetrics == nil {
			message.RunMetrics = &MessageRunMetrics{}
		}
		if message.RunMetrics.StartedAt > 0 && record.RecordedAt >= message.RunMetrics.StartedAt {
			message.RunMetrics.DurationMs = record.RecordedAt - message.RunMetrics.StartedAt
		}
	}
	errorMessage := agentapi.RecordedFailureDisplayMessage(finished.ErrorMessage)

	if p.updateStatus(
		messageID,
		finished.Status,
		record,
		finished.ErrorCode,
		errorMessage,
		finished.MessageRevision+1,
	) {
		return messageID, nil
	}
	return "", nil
}

// updateStatus 将执行终态同步到对应 Assistant 消息，并保证修订号单调递增。
func (p *MessageViewBuilder) updateStatus(
	messageID string,
	status constants.ExecutionStatus,
	record eventlog.Record,
	errorCode string,
	errorMessage string,
	minimumRevision int64,
) bool {
	index, exists := p.messageIndexes[messageID]
	if !exists {
		return false
	}
	message := &p.messages[index]
	message.Status = status
	message.ErrorCode = errorCode
	message.ErrorMessage = errorMessage
	message.Revision = max(message.Revision+1, record.Sequence, minimumRevision)
	message.UpdatedAt = record.RecordedAt
	return true
}

// applyDisplayEvent 将跨 Runtime 的规范事件分派到对应展示状态转换。
func (p *MessageViewBuilder) applyDisplayEvent(message *Message, event MessageRuntimeEvent) error {
	if event.Type == "usage" {
		if err := p.applyUsage(message, event.Data); err != nil {
			return status_error.ChatLogError
		}
		return nil
	}
	var data map[string]interface{}
	if err := json.Unmarshal(event.Data, &data); err != nil {
		return status_error.ChatLogError
	}
	switch event.Type {
	case "text_delta":
		p.applyTextDelta(message, data)
	case "commentary_delta":
		p.applyCommentaryDelta(message, data)
	case "thinking_delta":
		p.applyThinkingDelta(message, data)
	case constants.RuntimeEventTypeToolUse, constants.RuntimeEventTypeToolInputSnapshot, constants.RuntimeEventTypeToolUpdate:
		p.applyToolUse(message, event, data)
	case "tool_result":
		p.applyToolResult(message, event, data)
	}
	return nil
}

// applyTextDelta 暂存工具执行期间的尾部文本，直到后续事件能确定其展示语义。
func (p *MessageViewBuilder) applyTextDelta(message *Message, data map[string]interface{}) {
	text, _ := data["text"].(string)
	message.Content = p.appendTextValue(message.ID, "", message.Content, text)
	if p.hasRunningTool(message) {
		p.appendProvisionalText(message, text)
		return
	}
	p.appendText(message, constants.MessageDisplayPartText, text, "", true)
}

// applyCommentaryDelta 将 Runtime 明确标记的过程说明直接写入过程展示区。
func (p *MessageViewBuilder) applyCommentaryDelta(message *Message, data map[string]interface{}) {
	text, _ := data["text"].(string)
	message.Content = p.appendTextValue(message.ID, "", message.Content, text)
	p.appendText(message, constants.MessageDisplayPartProcessCommentary, text, "", false)
}

// applyThinkingDelta 在推理段开始前把尚未定性的文本归入过程说明。
func (p *MessageViewBuilder) applyThinkingDelta(message *Message, data map[string]interface{}) {
	p.classifyPendingText(message)
	p.appendText(
		message,
		constants.MessageDisplayPartReasoning,
		firstDisplayString(data, "text", "thinking"),
		"",
		false,
	)
}

// applyToolUse 按当前工具事实重新派生展示，不把部分参数的早期推断固化为最终动作。
func (p *MessageViewBuilder) applyToolUse(message *Message, event MessageRuntimeEvent, data map[string]interface{}) {
	p.classifyPendingText(message)
	part, state := p.toolPart(message, event, data)
	state.apply(data, p.workspacePathScope())
	p.projectToolPart(message.ExecutionID, part, state)
	p.applyPendingApprovalResult(message, part, part.ID)
	p.incrementTool(*part)
}

// toolPart 使用 Invocation 与原生工具身份定位部件，公开 ToolCallID 仍供审批和原生定位使用。
func (p *MessageViewBuilder) toolPart(message *Message, event MessageRuntimeEvent, data map[string]interface{}) (*MessageDisplayPart, *toolProjectionState) {
	nativeID := displayToolID(data, event)
	key := toolProjectionKey(event.InvocationID, nativeID)
	indexes := p.toolDisplayIndexes(message.ID)
	if p.toolStates[message.ID] == nil {
		p.toolStates[message.ID] = make(map[string]*toolProjectionState)
	}
	if p.latestToolKeys[message.ID] == nil {
		p.latestToolKeys[message.ID] = make(map[string]string)
	}
	p.latestToolKeys[message.ID][nativeID] = key
	state := p.toolStates[message.ID][key]
	if state == nil {
		state = &toolProjectionState{fields: make(map[string]interface{})}
		p.toolStates[message.ID][key] = state
	}
	if index, exists := indexes[key]; exists {
		return &message.DisplayParts[index], state
	}
	p.classifyPendingText(message)
	p.runningTools[message.ID]++
	indexes[key] = len(message.DisplayParts)
	message.DisplayParts = append(message.DisplayParts, MessageDisplayPart{ID: key, Type: constants.MessageDisplayPartTool, ToolCallID: nativeID, ToolStatus: constants.MessageToolStatusRunning})
	return &message.DisplayParts[len(message.DisplayParts)-1], state
}

// projectToolPart 仅使用当前的有界展示事实，省略字段由状态保留，显式空值由新事实清除。
func (p *MessageViewBuilder) projectToolPart(executionID string, part *MessageDisplayPart, state *toolProjectionState) {
	data := state.projectionData(p.workspacePathScope())
	part.ToolCategory = displayToolCategoryForData(data)
	part.ToolAction = displayToolAction(data)
	part.ToolLabel, part.ToolLoadingLabel = buildToolPhrase(data, p.workspacePathScope())
	part.ToolSafeSummary = mergeToolSafeSummary(buildToolSafeSummary(data, p.workspacePathScope()), state.contentSummary)
	if webTool(data) {
		direct := firstNestedDisplayString(data, "url")
		if direct == "" {
			direct = firstDisplayString(webSearchActionObject(data), "url")
		}
		part.ToolSafeSummary = withToolSources(part.ToolSafeSummary, webResultSources(direct), state.inputSources, state.outputSources, state.contentSources, state.titleSources)
	}
	p.applyCommandCaption(executionID, state.commandID, part)
}

// applyPendingApprovalResult 把先于工具展示事件到达的审批结果补到对应调用。
func (p *MessageViewBuilder) applyPendingApprovalResult(message *Message, part *MessageDisplayPart, key string) {
	results := p.approvalResults[message.ExecutionID]
	result, exists := results[key]
	if !exists {
		result, exists = results[part.ToolCallID]
		if exists {
			delete(results, part.ToolCallID)
			results[key] = result
		}
	}
	if exists {
		part.ToolApprovalResult = cloneToolApprovalResult(result)
	}
}

// cloneToolApprovalResult 返回与构建器内部状态隔离的审批结果。
func cloneToolApprovalResult(result ToolApprovalResult) *ToolApprovalResult {
	clone := result
	return &clone
}

// applyToolResult 在同一调用的当前事实基础上提交终态；结果不携带的输入和 Diff 继续保留。
func (p *MessageViewBuilder) applyToolResult(message *Message, event MessageRuntimeEvent, data map[string]interface{}) {
	part, state := p.toolPart(message, event, data)
	state.apply(data, p.workspacePathScope())
	p.projectToolPart(message.ExecutionID, part, state)
	wasRunning := part.ToolStatus == constants.MessageToolStatusRunning
	part.ToolStatus = displayToolResultStatus(data)
	if wasRunning && part.ToolStatus != constants.MessageToolStatusRunning {
		p.runningTools[message.ID]--
	}
	p.applyPendingApprovalResult(message, part, part.ID)
	p.matchAgentCommand(message.ExecutionID, part, data)
	p.incrementTool(*part)
	if !p.hasRunningTool(message) {
		p.releaseProvisionalText(message)
	}
}

// toolDisplayIndexes 返回消息私有的工具调用索引，并在首次使用时初始化。
func (p *MessageViewBuilder) toolDisplayIndexes(messageID string) map[string]int {
	indexes := p.toolIndexes[messageID]
	if indexes == nil {
		indexes = make(map[string]int)
		p.toolIndexes[messageID] = indexes
	}
	return indexes
}

// applyUsage 将 Runtime SDK 的统一用量数据投影到公开运行指标。
func (p *MessageViewBuilder) applyUsage(message *Message, data json.RawMessage) error {
	var usage agentapi.UsageData
	if err := json.Unmarshal(data, &usage); err != nil {
		return status_error.ChatLogError
	}
	if message.RunMetrics == nil {
		message.RunMetrics = &MessageRunMetrics{}
	}
	metrics := message.RunMetrics
	if usage.Turn != nil {
		metrics.InputTokens = usage.Turn.InputTokens
		metrics.OutputTokens = usage.Turn.OutputTokens
		metrics.ReasoningOutputTokens = usage.Turn.ReasoningOutputTokens
		metrics.CacheReadTokens = usage.Turn.CacheReadTokens
		metrics.CacheCreationTokens = usage.Turn.CacheCreationTokens
	}
	if usage.Context != nil {
		metrics.ContextUsedTokens = usage.Context.UsedTokens
		metrics.ContextWindowTokens = usage.Context.WindowTokens
	}
	if p.increment != nil {
		clone := *metrics
		p.increment.RunMetrics = &clone
	}
	return nil
}

// appendText 合并同一原生消息或旧事件流的相邻同类文本，并保留待定性正文。
func (p *MessageViewBuilder) appendText(
	message *Message,
	partType constants.MessageDisplayPartType,
	value string,
	nativeMessageID string,
	pending bool,
) {
	if value == "" {
		return
	}
	lastIndex := len(message.DisplayParts) - 1
	if lastIndex >= 0 {
		part := &message.DisplayParts[lastIndex]
		if part.Type == partType && part.nativeMessageID == nativeMessageID {
			part.Text = p.appendTextValue(message.ID, part.ID, part.Text, value)
			p.incrementText(*part, value)
			return
		}
	}
	message.DisplayParts = append(message.DisplayParts, MessageDisplayPart{
		ID:              displayPartID(message.ID, int64(len(message.DisplayParts)+1)),
		Type:            partType,
		Text:            value,
		nativeMessageID: nativeMessageID,
	})
	p.incrementText(message.DisplayParts[len(message.DisplayParts)-1], value)
	if pending {
		p.pendingTextIndexes[message.ID] = append(p.pendingTextIndexes[message.ID], len(message.DisplayParts)-1)
	}
}

// appendTextValue 只追加新的字节；空 partID 表示正文，其他键对应稳定展示段身份。
// Builder.String 返回不可变前缀视图，后续追加不会改写旧公开快照已经引用的字节。
func (p *MessageViewBuilder) appendTextValue(messageID, partID, current, value string) string {
	if value == "" {
		return current
	}
	builders := p.textBuilders[messageID]
	if builders == nil {
		builders = make(map[string]*strings.Builder)
		p.textBuilders[messageID] = builders
	}
	builder := builders[partID]
	if builder == nil {
		builder = &strings.Builder{}
		builder.WriteString(current)
		builders[partID] = builder
	}
	builder.WriteString(value)
	return builder.String()
}

// classifyPendingText 在出现推理或工具边界时，将此前正文候选确定为过程说明。
func (p *MessageViewBuilder) classifyPendingText(message *Message) {
	for _, index := range p.pendingTextIndexes[message.ID] {
		if index >= 0 && index < len(message.DisplayParts) && message.DisplayParts[index].Type == constants.MessageDisplayPartText {
			message.DisplayParts[index].Type = constants.MessageDisplayPartProcessCommentary
			p.incrementPartType(message.DisplayParts[index])
		}
	}
	p.pendingTextIndexes[message.ID] = nil
	for _, index := range p.provisionalTextIndexes[message.ID] {
		if index >= 0 && index < len(message.DisplayParts) {
			message.DisplayParts[index].Type = constants.MessageDisplayPartProcessCommentary
			p.incrementPartType(message.DisplayParts[index])
		}
	}
	p.provisionalTextIndexes[message.ID] = nil
}

// appendProvisionalText 暂存工具运行期间语义未定的尾部文本。
func (p *MessageViewBuilder) appendProvisionalText(message *Message, value string) {
	if value == "" {
		return
	}
	indexes := p.provisionalTextIndexes[message.ID]
	lastIndex := len(message.DisplayParts) - 1
	if len(indexes) > 0 && indexes[len(indexes)-1] == lastIndex {
		part := &message.DisplayParts[lastIndex]
		part.Text = p.appendTextValue(message.ID, part.ID, part.Text, value)
		p.incrementText(*part, value)
		return
	}
	message.DisplayParts = append(message.DisplayParts, MessageDisplayPart{
		ID:   displayPartID(message.ID, int64(len(message.DisplayParts)+1)),
		Type: constants.MessageDisplayPartProcessCommentary,
		Text: value,
	})
	p.incrementText(message.DisplayParts[len(message.DisplayParts)-1], value)
	p.provisionalTextIndexes[message.ID] = append(indexes, len(message.DisplayParts)-1)
}

// releaseProvisionalText 在工具全部结束后把尾部文本恢复为正文候选。
func (p *MessageViewBuilder) releaseProvisionalText(message *Message) {
	for _, index := range p.provisionalTextIndexes[message.ID] {
		if index < 0 || index >= len(message.DisplayParts) {
			continue
		}
		message.DisplayParts[index].Type = constants.MessageDisplayPartText
		p.incrementPartType(message.DisplayParts[index])
		p.pendingTextIndexes[message.ID] = append(p.pendingTextIndexes[message.ID], index)
	}
	p.provisionalTextIndexes[message.ID] = nil
}

// hasRunningTool 判断消息是否仍有未收到结果的工具调用。
func (p *MessageViewBuilder) hasRunningTool(message *Message) bool {
	return p.runningTools[message.ID] > 0
}

// displayPartID 为同一消息内展示部件生成稳定标识。
func displayPartID(messageID string, sequence int64) string {
	return fmt.Sprintf("%s:part:%d", messageID, sequence)
}

// cloneMessage 深拷贝可变字段，并按公开视图要求移除 Runtime 原始事件。
func cloneMessage(message Message, public bool) Message {
	clone := message
	if message.ReplyTo != nil {
		reply := *message.ReplyTo
		clone.ReplyTo = &reply
	}
	if message.FileChangeRecord != nil {
		record := *message.FileChangeRecord
		clone.FileChangeRecord = &record
	}
	clone.Attachments = append([]eventlog.AttachmentReference(nil), message.Attachments...)
	clone.AutomaticTaskReceipts = slices.Clone(message.AutomaticTaskReceipts)
	clone.Skills = append([]eventlog.MessageSkillReference(nil), message.Skills...)
	clone.Connectors = append([]eventlog.MessageConnectorReference(nil), message.Connectors...)
	clone.CodeReferences = append([]eventlog.CodeReference(nil), message.CodeReferences...)
	clone.DisplayParts = append([]MessageDisplayPart(nil), message.DisplayParts...)
	for index, part := range clone.DisplayParts {
		if part.ToolSafeSummary != nil {
			summary := *part.ToolSafeSummary
			summary.Sources = append([]string(nil), part.ToolSafeSummary.Sources...)
			summary.Files = append([]ToolFileChangeSummary(nil), part.ToolSafeSummary.Files...)
			clone.DisplayParts[index].ToolSafeSummary = &summary
		}
		if part.ToolApprovalResult != nil {
			result := *part.ToolApprovalResult
			clone.DisplayParts[index].ToolApprovalResult = &result
		}
	}
	if message.RunMetrics != nil {
		metrics := *message.RunMetrics
		clone.RunMetrics = &metrics
	}
	if public {
		clone.RuntimeEvents = nil
		clone.FileChangeDiffs = nil
	} else {
		clone.RuntimeEvents = append([]MessageRuntimeEvent(nil), message.RuntimeEvents...)
		clone.FileChangeDiffs = append([]MessageFileChangeDiff(nil), message.FileChangeDiffs...)
	}
	return clone
}

// setForkBoundary 只提取安全操作能力；句柄仅保留在最后回合的私有验证上下文。
func (p *MessageViewBuilder) setForkBoundary(message *Message, boundary agentapi.NativeForkBoundary) {
	fork := &MessageFork{ReasonCode: "position_missing"}
	switch {
	case boundary.Session.SessionID == "":
		fork.ReasonCode = "session_missing"
	case boundary.Mode == acpmeta.ForkTurn && boundary.Position != "":
		fork.Available, fork.ReasonCode = true, ""
	case boundary.Mode == acpmeta.ForkLatest:
		fork.Available, fork.LatestOnly, fork.ReasonCode = true, true, ""
	}
	message.Fork = fork
	if message.ID == p.forkLatestID {
		p.forkSessionID = boundary.Session.SessionID
	}
}

// SetCurrentForkSession 提供权威绑定，仅用于当前消息窗口的分叉能力判断。
func (p *MessageViewBuilder) SetCurrentForkSession(sessionID string) {
	p.currentForkSessionID = sessionID
}

// SetCurrentForkBoundary 为单条历史回复补投影时提供原 Chat 的当前分叉边界。
func (p *MessageViewBuilder) SetCurrentForkBoundary(executionID, sessionID string) {
	p.forkLatestID = executionID
	p.SetCurrentForkSession(sessionID)
}

// LatestForkExecutionID 返回已投影窗口末尾的执行身份，只有最新窗口可作为全会话基线。
func (p *MessageViewBuilder) LatestForkExecutionID() string { return p.forkLatestID }
