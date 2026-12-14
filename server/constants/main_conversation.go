package constants

const (
	// MainConversationContextResetRole 表示主时间线中手动开始新对话的系统分隔记录。
	MainConversationContextResetRole = "contextReset"
	// MainConversationEventTopic 是按主体订阅的公开主会话消息更新主题。
	MainConversationEventTopic = "main-conversations"
	// WorkLiveOperationPublished 标识真正已提交的伙伴公开发言。
	WorkLiveOperationPublished = "published"
	// ConversationMessagesGuide 是主会话读写能力共用的指南标识。
	ConversationMessagesGuide = "conversations.messages"
	// ConversationMessagesListOperation 读取本次工作绑定的公开主会话。
	ConversationMessagesListOperation = "conversations.messages.list"
	// ConversationMessageGetOperation 分段读取本次工作绑定的公开消息正文。
	ConversationMessageGetOperation = "conversations.messages.get"
	// ConversationMessagePostOperation 将完整正文发到本次工作的已绑定主会话。
	ConversationMessagePostOperation = "conversations.messages.post"
	// ConversationPartnersListOperation 按需查找可收信的本地伙伴。
	ConversationPartnersListOperation = "conversations.partners.list"
	// ConversationMessageSendOperation 将当前伙伴的消息交给指定伙伴的主会话。
	ConversationMessageSendOperation = "conversations.messages.send"
	// MainConversationPartnerSentRole 标识原主会话中的发件记录。
	MainConversationPartnerSentRole = "partnerSent"
	// MainConversationPartnerActor 区分伙伴来信和本地用户的直接输入。
	MainConversationPartnerActor = "partner-inbox"
	// ConversationWorkDispatchOperation 接纳当前公开交办的一项独立工作。
	ConversationWorkDispatchOperation = "conversations.work.dispatch"
	// MainConversationDispatchLimit 是一次自动派工允许的同主会话未结束根工单数。
	MainConversationDispatchLimit = 8
	// MainConversationBackgroundTurnLimit 是 Core 同时执行的默认 Chat 自动派工回合数。
	MainConversationBackgroundTurnLimit = 8
	// ConversationDispatchInputContextName 标识可以为本轮派工提供授权的公开用户消息。
	ConversationDispatchInputContextName = "Public input"
	// ConversationPublicReplyContextName 标识当前输入的主会话发言要求。
	ConversationPublicReplyContextName = "Public reply"
)
