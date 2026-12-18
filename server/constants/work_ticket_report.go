package constants

const (
	// WorkTicketCapability 标识由当前工单执行授予的工作报告能力。
	WorkTicketCapability = "work.tickets"
	// WorkTicketReportOperation 将当前工单的一份结构化报告交给原会话。
	WorkTicketReportOperation = "work.tickets.report"
	// WorkTicketDelegationDepth 统一委派、移交、活动展开及回溯通知允许的最多父子边数。
	WorkTicketDelegationDepth = 12
	// WorkTicketDelegationBytes 限制单次委派正文和背景的合计字节数，也限制单次私有答复和移交说明。
	WorkTicketDelegationBytes = 16 << 10
	// WorkTicketDelegateOperation 接纳当前工单明确转交的一项子工作。
	WorkTicketDelegateOperation = "work.tickets.delegate"
	// WorkTicketResultsOperation 读取原委派的直接返回。
	WorkTicketResultsOperation = "work.tickets.results"
	// WorkTicketReplyOperation 回答一张直接子单已经提交的私有问题。
	WorkTicketReplyOperation = "work.tickets.reply"
	// WorkTicketEventWaitOperation 登记当前已订阅讨论内的一次事件等待。
	WorkTicketEventWaitOperation = "work.tickets.wait-for-event"
	// WorkTicketEventSubscribeOperation 为当前工单接纳已获授权的事件上下文。
	WorkTicketEventSubscribeOperation = "work.tickets.subscribe-event"
	// WorkTicketHostActor 标识用于接纳委派、续办和事件的宿主输入。
	WorkTicketHostActor = "work-ticket"
	// WorkTicketContinuationActor 标识只交给原生模型的委派续跑输入。
	WorkTicketContinuationActor = "work-ticket-continuation"
	// WorkTicketResultsPrompt 是消费直接回件时的宿主命令，也用于识别旧日志中的固定输入。
	WorkTicketResultsPrompt = "Continue the original work using the verified direct child results. Read complete reports with work tickets results --report-id."
	// WorkTicketBlockedResultsPrompt 补充向原请求者报告子单失败的要求。
	WorkTicketBlockedResultsPrompt = " Tell the original requester in their conversation which delegated work failed and which results remain unavailable. Explain the next available step using only the verified results."
	// WorkTicketQuestionPrompt 要求父单回答直属子单的已确认问题。
	WorkTicketQuestionPrompt = "Answer the verified question from your direct child. Use work tickets reply with its report ID. This work still awaits the child's final result."
	// WorkTicketAnswerPrompt 要求子单消费直属发起人的已确认答复。
	WorkTicketAnswerPrompt = "Continue your delegated work using the direct requester's answer."
	// WorkTicketReportActor 标识独立投递到原会话的接手人回件。
	WorkTicketReportActor = "work_ticket_report"
	// WorkTicketHandoffActor 标识原普通会话里由宿主发布的移交确认。
	WorkTicketHandoffActor = "work_ticket_handoff"
	// WorkTicketReportKindProgress 表示已有新进展，工单仍由当前尝试负责。
	WorkTicketReportKindProgress = "progress"
)
