package constants

// ChatModeCLI 标识直接使用原生智能体、无伙伴或团队归属的会话。
const ChatModeCLI = "cli"

const (
	// RuntimeEventTopic 是智能体程序与探测状态共用的事件主题。
	RuntimeEventTopic = "runtimes"
	// RuntimeInstallationChangedEventType 只唤醒受管安装快照读取。
	RuntimeInstallationChangedEventType = "runtime.installation.changed"
	// RuntimeAuthenticationChangedEventType 只唤醒原生认证任务快照读取。
	RuntimeAuthenticationChangedEventType = "runtime.authentication.changed"
	// RuntimeAuthenticationConfigurationReasonEnvironmentCredentials 表示环境凭据接管了当前原生认证。
	RuntimeAuthenticationConfigurationReasonEnvironmentCredentials = "environment_credentials"
	// RuntimeAuthenticationConfigurationReasonTerminalAuthentication 表示当前原生认证需要终端交互。
	RuntimeAuthenticationConfigurationReasonTerminalAuthentication = "terminal_authentication"
	// RuntimeAuthenticationConfigurationReasonNoNativeAuthentication 表示当前程序未提供可用原生认证方法。
	RuntimeAuthenticationConfigurationReasonNoNativeAuthentication = "no_native_authentication"
	// RuntimeContractChangedEventType 唤醒智能体能力与程序状态读取。
	RuntimeContractChangedEventType = "runtimecontract.changed"
	// CodexSubscriptionAuthMethod 是 Codex 原生 ChatGPT 认证方法标识。
	CodexSubscriptionAuthMethod = "chat-gpt"
	// KimiLoginAuthMethod 是 Kimi 原生 CLI 设备登录方法标识。
	KimiLoginAuthMethod = "login"
	// NativeAccountKindAccount 是原生账号目录确认的订阅身份类型。
	NativeAccountKindAccount = "account"
	// ClaudeSubscriptionAuthMethod 是 Claude 原生订阅认证方法。
	ClaudeSubscriptionAuthMethod = "claudeai"
	// ClaudeCredentialsFileName 是原生文件凭据名称。
	ClaudeCredentialsFileName = ".credentials.json"
	// ClaudeAccountMetadataFileName 是原生账号元数据名称。
	ClaudeAccountMetadataFileName = ".claude.json"
	// ClaudeLegacyMetadataFileName 是旧版原生账号元数据名称。
	ClaudeLegacyMetadataFileName = ".config.json"
)

// ChatInteractionProjectionTimeoutMillis 限制已提交交互事实的查询投影收尾，不限制人工等待。
const ChatInteractionProjectionTimeoutMillis = 10_000

// UsageDeletedWakerGroupKey 标识用量明细中的已删除伙伴组，位于伙伴 UUID 命名空间之外。
const UsageDeletedWakerGroupKey = "~deleted"

// UsageSourceCLI 标识用户直接发起的原生会话调用。
const UsageSourceCLI = "cli"

// UsageCLIGroupKey 仅用于伙伴维度的原生会话分组，不作为伙伴标识保存。
const UsageCLIGroupKey = "~cli"

// WorkBoardRequestKindApproval 表示待用户审批的工作请求。
const WorkBoardRequestKindApproval = "approval"

// WorkBoardRequestKindInput 表示待用户回答的工作请求。
const WorkBoardRequestKindInput = "input"

// KnowledgeLibraryScanBatchSize 限制目录搜索与活动任务恢复每批读取的库元数据。
const KnowledgeLibraryScanBatchSize = 100

// KnowledgeWikiMaintainOperation 表示维护已有 Wiki，不触发原件整理。
const KnowledgeWikiMaintainOperation = "maintain"

// KnowledgeLibraryMaintenanceChatOperation 固定用户明确授权的全库维护聊天范围。
const KnowledgeLibraryMaintenanceChatOperation = "wiki.library-maintenance.chat"

// KnowledgeAutomaticMaintenanceChatOperation 固定周期维护聊天所属的原自动运行。
const KnowledgeAutomaticMaintenanceChatOperation = "wiki.automatic-maintenance.chat"

// RuntimeUserInputMCPServerName 是运行时受管问答服务的稳定协议名称。
const RuntimeUserInputMCPServerName = "acp_go_user_input"

// RuntimeUserInputToolName 是受管问答与原生问答共用的提问工具名。
const RuntimeUserInputToolName = "AskUserQuestion"

// WorkflowWorkerSkipRequestedEvent 表示用户请求跳过本次伙伴尝试。
const WorkflowWorkerSkipRequestedEvent = "workflow.worker.skip_requested"

// WorkflowDefinitionUpdatedEvent 表示工作流目录资料已提交变化。
const WorkflowDefinitionUpdatedEvent = "workflow.definition.updated"

// WorkflowEventHistoryPageSize 限制每次事件或日志历史读取的条数。
const WorkflowEventHistoryPageSize = 500

// WorkflowFileFormat 标记以字符串传递的工作流文件参数及产物。
const WorkflowFileFormat = "file"

// WorkflowFileReferencePrefix 区分受管上传引用与本地路径。
const WorkflowFileReferencePrefix = "bot-file:"

// WorkflowFileDirectoryName 保存工作流上传的原始文件和归属信息。
const WorkflowFileDirectoryName = "WorkflowFiles"

// WorkflowInputFileDirectoryName 隔离每次运行已冻结的输入副本。
const WorkflowInputFileDirectoryName = "workflow-inputs"

// WorkflowInputStagingDirectoryName 是 Core 在启动时清理的专用接纳暂存目录。
const WorkflowInputStagingDirectoryName = ".workflow-input-staging"

// ManagedFilesDirectoryName 是用户主目录下受管业务文件的默认根目录名。
const ManagedFilesDirectoryName = ".neuxbot"

// NativeConversationDirectoryName 保存跨聊天共享分片的规范原生输出与终态。
const NativeConversationDirectoryName = "NativeConversation"

// KnowledgeFilesDirectoryName 保存知识库上传原件。
const KnowledgeFilesDirectoryName = "Knowledge"

// IMFilesDirectoryName 保存外部消息附件与交付快照。
const IMFilesDirectoryName = "IM"

// AgentCLIRequestIDMaximumLength 是软件能力命令与收据查询共同接受的幂等标识长度上限。
const AgentCLIRequestIDMaximumLength = 128

// RuntimeStateDirectoryName 保存当前工作区独有的智能体执行配置和状态。
const RuntimeStateDirectoryName = "runtime"

// ChatForkDirectoryName 保存聊天分叉操作记录和暂存聚合目录。
const ChatForkDirectoryName = "Forks"

// WakerCopyStagingDirectoryName 是 Agents 下的伙伴空间复制回执与暂存目录。
const WakerCopyStagingDirectoryName = ".partner-copy-staging"

// WorkflowFileMaximumBytes 限制单次上传或下载的文件字节数。
const WorkflowFileMaximumBytes int64 = 100 << 20

// SkillPartnerPreviewLimit 是独立技能卡片最多返回的安装伙伴预览数。
const SkillPartnerPreviewLimit = 4

// ChatReplyPreviewLimit 限制持久引用预览的 Unicode 字符数。
const ChatReplyPreviewLimit = 160

// ChatReplyExcerptLimit 限制本轮随模型输入交付的引用摘录字符数。
const ChatReplyExcerptLimit = 4096

// ChatReplyTargetContextName 是原消息摘录在当前模型输入中的字段名称。
const ChatReplyTargetContextName = "Reply target"

const (
	// WorkflowInstanceBudget 标识整次工作流累计节点实例数的预算错误。
	WorkflowInstanceBudget = "instances"
	// WorkflowResultMissingCode 表示执行已结束但没有形成所需的节点结果。
	WorkflowResultMissingCode = "RESULT_MISSING"
	// WorkflowResultUnconfirmedCode 表示原生终止或交付事实不能确认节点产出。
	WorkflowResultUnconfirmedCode = "RESULT_UNCONFIRMED"

	// AiAccountSystemID 表示使用智能体内置登录的账号身份。
	AiAccountSystemID = "system"

	// AutomaticTaskDefaultAPIIP 是独立任务触发入口默认监听的本机地址。
	AutomaticTaskDefaultAPIIP = "127.0.0.1"
	// AutomaticTaskDefaultAPIPort 是独立本机任务触发入口的默认端口。
	AutomaticTaskDefaultAPIPort = 8431
	// AutomaticTaskInstructionMaximumRunes 是任务指令的 Unicode 字符上限。
	AutomaticTaskInstructionMaximumRunes = 10000
	// AutomaticTaskInputMaximumRunes 是本次 API 附加输入的 Unicode 字符上限。
	AutomaticTaskInputMaximumRunes = 4000
	// AutomaticTaskRequestMaximumBytes 是本机 JSON 触发请求的字节上限。
	AutomaticTaskRequestMaximumBytes = 64 * 1024
	// AutomaticTaskAPIRequestsPerMinute 是同一任务每分钟允许接纳的新请求数量。
	AutomaticTaskAPIRequestsPerMinute = 60
	// AutomaticTaskLocalTimeLayout 是一次性计划使用的当地分钟时间格式。
	AutomaticTaskLocalTimeLayout = "2006-01-02T15:04"
	// AutomaticTaskActor 是自动输入在标准 Chat 中的独立参与者身份。
	AutomaticTaskActor = "automatic_task"
	// AutomaticTaskReceiptDataKey 保存定时任务命令结果中的展示快照。
	AutomaticTaskReceiptDataKey = "automaticTaskReceipt"
	// AutomaticTaskScheduleGraceSeconds 是持续运行期间允许的调度宽限。
	AutomaticTaskScheduleGraceSeconds = 60
)

const (
	// WorkflowWorkspaceDirectoryName 是工作流稳定身份对应的受管文件父目录。
	WorkflowWorkspaceDirectoryName = "WorkflowWorkspaces"
	// WorkflowWorkspaceInstructionFileName 是创作与节点共用的目录约束指令名。
	WorkflowWorkspaceInstructionFileName = "WORKFLOW_WORKSPACE.md"
	// WorkflowResultsInstructionFileName 是节点结果提交协议的智能体上下文名。
	WorkflowResultsInstructionFileName = "WORKFLOW_RESULTS.md"
	// WorkflowWorkerActor 表示工作流节点派发的内部工作输入。
	WorkflowWorkerActor = "workflow"
	// WorkflowScriptsDirectoryName 保存工作流草稿及版本脚本副本。
	WorkflowScriptsDirectoryName = "scripts"
	// WorkflowStateDirectoryName 保存工作流跨运行的配置与状态。
	WorkflowStateDirectoryName = "state"
	// WorkflowCacheDirectoryName 保存工作流跨运行的缓存。
	WorkflowCacheDirectoryName = "cache"
	// WorkflowWorkerDirectoryName 保存既有工作流 Effect 的隔离 worker cwd。
	WorkflowWorkerDirectoryName = "workers"
	// WorkflowTemporaryDirectoryName 保存工作流内部临时文件。
	WorkflowTemporaryDirectoryName = "tmp"
	// WorkflowRunsDirectoryName 隔离每次运行的默认业务文件。
	WorkflowRunsDirectoryName = "runs"
	// WorkflowRootEnvironment 向本地脚本提供工作流内部根。
	WorkflowRootEnvironment = "NEUXBOT_WORKFLOW_ROOT"
	// WorkflowScriptsEnvironment 向本地脚本提供脚本副本目录。
	WorkflowScriptsEnvironment = "NEUXBOT_WORKFLOW_SCRIPTS_DIR"
	// WorkflowStateEnvironment 向本地脚本提供配置与状态目录。
	WorkflowStateEnvironment = "NEUXBOT_WORKFLOW_STATE_DIR"
	// WorkflowCacheEnvironment 向本地脚本提供缓存目录。
	WorkflowCacheEnvironment = "NEUXBOT_WORKFLOW_CACHE_DIR"
	// WorkflowTemporaryEnvironment 向本地脚本提供临时目录。
	WorkflowTemporaryEnvironment = "NEUXBOT_WORKFLOW_TEMP_DIR"
	// WorkflowRunEnvironment 向本地脚本提供本次运行目录。
	WorkflowRunEnvironment = "NEUXBOT_WORKFLOW_RUN_DIR"
	// ApplicationName 是 Core 对外报告的产品名称。
	ApplicationName = "NeuxBot"
	// CoreDefaultHost 是桌面 Core 默认监听的回环地址。
	CoreDefaultHost = "127.0.0.1"
	// CoreDefaultPort 是桌面 Core 默认监听的端口。
	CoreDefaultPort = 8432
	// CoreGraceExitSeconds 是桌面 Core 默认优雅退出等待秒数。
	CoreGraceExitSeconds = 5
)

const (
	// CreateRequestIDMaximumLength 是各类资源首次创建请求标识允许的最大长度。
	CreateRequestIDMaximumLength = 64
	// InputSubmissionIDMaximumLength 保留工作流等既有输入提交身份的最大长度。
	InputSubmissionIDMaximumLength = 128
	// RuntimeHistoryDefaultTurns 是新建原生会话时默认携带的最近完整对话轮数。
	RuntimeHistoryDefaultTurns = 5
	// RuntimeHistoryMaximumTurns 是用户可选择携带的最大完整对话轮数。
	RuntimeHistoryMaximumTurns = 20
	// RuntimeHistoryMaximumBytes 是新原生会话历史正文的总字节上限。
	RuntimeHistoryMaximumBytes = 65536
	// RuntimeHandoffMaximumBytes 是隐藏交接内容注入新会话的最大字节数。
	RuntimeHandoffMaximumBytes = 16384
)

const (
	// BuiltinMemoryRuntimeInstructionName 是注入 Runtime 的记忆指令英文标题。
	BuiltinMemoryRuntimeInstructionName = "System Memory"
	// BuiltinMemoryMCPConnectorRuntimeKey 是内置记忆 MCP 连接器的固定 Runtime 注入键。
	BuiltinMemoryMCPConnectorRuntimeKey = "bot_memory_builtin"
	// BuiltinChannelTasksMCPConnectorRuntimeKey 是内置团队任务 MCP 的固定 Runtime 注入键。
	BuiltinChannelTasksMCPConnectorRuntimeKey = "bot_channel_tasks_builtin"
	// MemorySearchDefaultTopK 是记忆检索默认返回条数，用于有界返回最相关记忆。
	MemorySearchDefaultTopK = 20
	// MemorySearchMaxTopK 是记忆检索允许的最大返回条数。
	MemorySearchMaxTopK = 100
	// MemoryContentMaxRunes 是单条记忆正文的最大字符数。
	MemoryContentMaxRunes = 4096
	// MemoryManagementDefaultPageSize 是记忆管理列表的默认单页条数。
	MemoryManagementDefaultPageSize = 50
	// MemoryManagementMaxPageSize 是记忆管理列表允许的最大单页条数。
	MemoryManagementMaxPageSize = 100
)

const (
	// ChannelMinimumMemberCount 是创建团队所需的最少成员数。
	ChannelMinimumMemberCount = 2
	// ChannelMaximumMemberCount 是团队允许配置的最多成员数。
	ChannelMaximumMemberCount = 5
	// RuntimeDiscoveryDomain 允许受限会话按需读取 CLI 与模型目录。
	RuntimeDiscoveryDomain = "runtimes"
	// RuntimeListOperation 查询本地启用的智能体及其默认模型。
	RuntimeListOperation = "runtimes.list"
	// RuntimeModelsListOperation 查询指定智能体默认账号的模型目录。
	RuntimeModelsListOperation = "runtimes.models.list"
	// TeamMembersListOperation 读取当前授权团队会话的成员名册。
	TeamMembersListOperation = "team.members.list"
	// ChannelDefaultMaximumParallelTasks 是团队对话默认并行任务上限。
	ChannelDefaultMaximumParallelTasks = 3
	// ChannelDefaultMaximumTasks 是团队对话默认任务总数上限。
	ChannelDefaultMaximumTasks = 12
	// ChannelDefaultMaximumFailureAttempts 是单项任务默认失败尝试上限。
	ChannelDefaultMaximumFailureAttempts = 2
	// ChannelMaximumInputBytes 是团队消息和补充允许的最大字节数。
	ChannelMaximumInputBytes = 1024 * 1024
	// ChannelMaximumTaskSubjectRunes 是任务主题允许的最大字符数。
	ChannelMaximumTaskSubjectRunes = 200
	// ChannelAutomaticTaskSubjectRunes 是系统从用户正文提取任务主题时保留的最大字符数。
	ChannelAutomaticTaskSubjectRunes = 80
	// ChannelRosterMaximumNameRunes 是负责人 roster 中单成员名称最大字符数。
	ChannelRosterMaximumNameRunes = 80
	// ChannelRosterMaximumRoleNameRunes 是负责人 roster 中单成员角色名称最大字符数。
	ChannelRosterMaximumRoleNameRunes = 80
	// ChannelRosterMaximumBioRunes 是负责人每轮看到的单成员简介最大字符数。
	ChannelRosterMaximumBioRunes = 240
	// ChannelRosterMaximumExpertiseCount 是负责人每轮看到的单成员专长最大数量。
	ChannelRosterMaximumExpertiseCount = 6
	// ChannelRosterMaximumExpertiseTitleRunes 是负责人 roster 中单项专长标题最大字符数。
	ChannelRosterMaximumExpertiseTitleRunes = 80
	// ChannelRosterMaximumExpertiseDescriptionRunes 是负责人 roster 中单项专长说明最大字符数。
	ChannelRosterMaximumExpertiseDescriptionRunes = 240
	// ChannelEventDefaultLimit 是团队事件接口默认返回条数。
	ChannelEventDefaultLimit = 100
	// ChannelEventMaximumLimit 是团队事件接口允许的最大返回条数。
	ChannelEventMaximumLimit = 500
	// ChannelLeadInputReceiptBatchLimit 是团队负责人队列收据单批查询上限。
	ChannelLeadInputReceiptBatchLimit = 32
	// ChannelCollectionDefaultPageSize 是团队与对话列表的默认单页数量。
	ChannelCollectionDefaultPageSize = 50
	// ChannelCollectionMaximumPageSize 是团队与对话列表允许的最大单页数量。
	ChannelCollectionMaximumPageSize = 100
	// ChannelNotificationBatchLimit 是单轮交给负责人的最大结果通知数。
	ChannelNotificationBatchLimit = 50
	// ChannelMemberReportMaximumRunes 是单条成员结果报告进入负责人上下文的最大字符数。
	ChannelMemberReportMaximumRunes = 4_000
	// ChannelEventHeartbeatIntervalSeconds 是团队事件流心跳间隔。
	ChannelEventHeartbeatIntervalSeconds = 15
	// ChannelTasksMCPTitle 是团队协作工具的展示名称。
	ChannelTasksMCPTitle = "NeuxBot Team Tasks"
	// ChannelTasksMCPTokenBytes 是团队协作工具执行期租约标识的随机字节数。
	ChannelTasksMCPTokenBytes = 32
	// ChannelCapabilityRoleLead 是协作 MCP 的负责人调用角色。
	ChannelCapabilityRoleLead = "lead"
	// ChannelCapabilityRoleMember 是协作 MCP 的执行成员调用角色。
	ChannelCapabilityRoleMember = "member"
	// TeamInstructionFileName 是团队协作虚拟上下文文件名。
	TeamInstructionFileName = "TEAM.md"
	// ChannelAttemptWatcherMaximumImmediateRetries 是终态提交在重新订阅前的最大立即重试次数。
	ChannelAttemptWatcherMaximumImmediateRetries = 3
	// ChannelDeliveryWatcherMaximumConsecutiveFailures 是持久投递监听转入补偿前允许的连续失败次数。
	ChannelDeliveryWatcherMaximumConsecutiveFailures = 8
	// ChannelAttemptWatcherInitialRetryDelayMilliseconds 是任务尝试监听的初始重试间隔。
	ChannelAttemptWatcherInitialRetryDelayMilliseconds = 100
	// ChannelAttemptWatcherMaximumRetryDelayMilliseconds 是任务尝试监听的最大重试间隔。
	ChannelAttemptWatcherMaximumRetryDelayMilliseconds = 5_000
	// ChannelRecoveryPollIntervalMilliseconds 是团队重启恢复队列的轮询间隔。
	ChannelRecoveryPollIntervalMilliseconds = 1_000
	// ChannelTaskReviewDecisionApproved 表示用户通过任务的人工验收。
	ChannelTaskReviewDecisionApproved = "approved"
	// ChannelTimelineDefaultLimit 是团队聚合时间线的默认单页消息数。
	ChannelTimelineDefaultLimit = 50
	// ChannelTimelineMaxLimit 是团队聚合时间线允许的最大单页消息数。
	ChannelTimelineMaxLimit = 100
)

// MemorySearchScoreThreshold 是语义检索的最低相似度阈值，用于过滤低相关命中。
const MemorySearchScoreThreshold = 0.1

const (
	// MemorySearchMCPToolName 是检索长期记忆的稳定工具名。
	MemorySearchMCPToolName = "memory_search"
	// MemorySearchMCPToolDescription 是协议与连接器详情共用的英文检索说明。
	MemorySearchMCPToolDescription = "Search long-term memory before tasks that may depend on prior preferences or project conventions. Scope accepts partner, project, or all; the default is all."
	// MemoryWriteMCPToolName 是新增长期记忆的稳定工具名。
	MemoryWriteMCPToolName = "memory_write"
	// MemoryWriteMCPToolDescription 是协议与连接器详情共用的英文保存说明。
	MemoryWriteMCPToolDescription = "Save one long-term memory. Call memory_search first to avoid duplicates. Scope accepts partner or project."
	// MemoryUpdateMCPToolName 是更新已有记忆的稳定工具名。
	MemoryUpdateMCPToolName = "memory_update"
	// MemoryUpdateMCPToolDescription 是协议与连接器详情共用的英文更新说明。
	MemoryUpdateMCPToolDescription = "Replace the content of a saved memory without changing its scope."
	// MemoryForgetMCPToolName 是遗忘已有记忆的稳定工具名。
	MemoryForgetMCPToolName = "memory_forget"
	// MemoryForgetMCPToolDescription 是协议与连接器详情共用的英文遗忘说明。
	MemoryForgetMCPToolDescription = "Forget one memory by deleting its current content while retaining deletion history."
)

const (
	// MCPConnectorDefaultTimeoutMS 是 MCP 连接器默认请求超时毫秒数。
	MCPConnectorDefaultTimeoutMS = int64(10_000)
	// MCPConnectorMinimumTimeoutMS 是 MCP 连接器允许的最小请求超时毫秒数。
	MCPConnectorMinimumTimeoutMS = int64(100)
	// MCPConnectorMaximumTimeoutMS 是 MCP 连接器允许的最大请求超时毫秒数。
	MCPConnectorMaximumTimeoutMS = int64(300_000)
	// PluginConnectorDiagnosticCacheLimit 是当前 Core 最多保留的插件连接诊断数量。
	PluginConnectorDiagnosticCacheLimit = 256
	// MCPConnectorMaximumToolCount 是单个连接器允许公开的最大工具数。
	MCPConnectorMaximumToolCount = 200
	// MCPConnectorMaximumSummaryLength 是连接器测试摘要允许的最大字符数。
	MCPConnectorMaximumSummaryLength = 2_000
	// MCPConnectorMaximumRuntimeKeyLength 是 Runtime 注入键允许的最大长度。
	MCPConnectorMaximumRuntimeKeyLength = 64
	// MCPConnectorRuntimeKeySuffixLength 是 Runtime 注入键冲突摘要后缀长度。
	MCPConnectorRuntimeKeySuffixLength = 8
)

// RuntimeInstallationOperationSwitchManaged 表示安装托管新版并切换当前选择。
const RuntimeInstallationOperationSwitchManaged = "install-managed"

const (
	// RuntimeIDCodex 是内置 Codex CLI Runtime 标识。
	RuntimeIDCodex = "codex"
	// RuntimeCodexDefaultModeRequestUserInput 在用户未配置时启用 Codex 普通模式的结构化提问。
	RuntimeCodexDefaultModeRequestUserInput = true
	// RuntimeIDClaude 是内置 Claude Code Runtime 标识。
	RuntimeIDClaude = "claude"
	// RuntimeIDKimi 是内置 Kimi CLI Runtime 标识。
	RuntimeIDKimi = "kimi"
	// RuntimeIDCursor 是内置 Cursor CLI Runtime 标识。
	RuntimeIDCursor = "cursor"
	// RuntimeIDPi 是通过 Go Adapter 直连原生 RPC 的 Pi Runtime 标识。
	RuntimeIDPi = "pi"
	// RuntimeIDOpenCode 是官方 OpenCode ACP 运行时。
	RuntimeIDOpenCode = "opencode"
	// RuntimeIDGemini 是官方 Gemini CLI ACP 运行时。
	RuntimeIDGemini = "gemini"
	// RuntimeIDGrok 是官方 Grok Build ACP 运行时。
	RuntimeIDGrok = "grok"
	// RuntimeIDWorkBuddy 通过 CodeBuddy Code 标准 ACP 提供 WorkBuddy 执行能力。
	RuntimeIDWorkBuddy = "workbuddy"
	// WorkBuddyWeChatAuthMethod 是原生微信登录方法。
	WorkBuddyWeChatAuthMethod = "internal"
	// WorkBuddyExternalAuthMethod 是原生 Google/GitHub 登录方法。
	WorkBuddyExternalAuthMethod = "external"
	// RuntimeIDQoder 是官方 Qoder CLI ACP 运行时。
	RuntimeIDQoder = "qoder"
	// RuntimeQoderCNProtocolID 仅用于按所选程序适配原生协议，不注册独立智能体。
	RuntimeQoderCNProtocolID = "qoder-cn"
	// RuntimeQoderDefaultModeID 是 Qoder 的默认权限模式。
	RuntimeQoderDefaultModeID = "default"
	// RuntimeQoderBypassModeID 是 Qoder ACP 的跳过权限模式。
	RuntimeQoderBypassModeID = "bypassPermissions"
	// RuntimeQoderYoloModeID 是当前 Qoder ACP 声明的完全访问模式。
	RuntimeQoderYoloModeID = "yolo"
	// RuntimeQoderAutoModeID 是支持自动风险审查的 Qoder ACP 模式。
	RuntimeQoderAutoModeID = "auto"
	// RuntimeWorkBuddyFastModelID 是本阶段不开放的快速自动路由模型标识。
	RuntimeWorkBuddyFastModelID = "fast-model"
	// RuntimeWorkBuddyBalancedModelID 是本阶段不开放的均衡自动路由模型标识。
	RuntimeWorkBuddyBalancedModelID = "balanced-model"
	// RuntimeWorkBuddyDeepModelID 是本阶段不开放的极致自动路由模型标识。
	RuntimeWorkBuddyDeepModelID = "deep-model"
	// RuntimeWorkBuddyThinkingEnabled 是使用模型默认思考强度的开关值，不属于具体强度档位。
	RuntimeWorkBuddyThinkingEnabled = "enabled"
	// RuntimeWorkBuddyThinkingDisabled 是关闭思考的开关值，不属于具体强度档位。
	RuntimeWorkBuddyThinkingDisabled = "disabled"
	// RuntimeWorkBuddyZeroCreditDescription 是 WorkBuddy ACP 明确返回的零积分模型描述。
	RuntimeWorkBuddyZeroCreditDescription = "x0.00 credits"
	// RuntimeModelFreeNameSuffix 标注上游当前目录明确声明免费的模型。
	RuntimeModelFreeNameSuffix = " (free)"
	// AIAccountGoogleURL 是 Google GenerateContent 默认版本化入口。
	AIAccountGoogleURL = "https://generativelanguage.googleapis.com/v1beta"
	// AIAccountOpenCodeProvider 是受管 OpenCode 服务商命名空间。
	AIAccountOpenCodeProvider = "bot"
)

const (
	// RuntimeACPFailureStageConnect 表示 ACP Agent 连接阶段失败。
	RuntimeACPFailureStageConnect = "acp_connect"
	// RuntimeACPFailureStageMCP 表示 MCP 连接器准备阶段失败。
	RuntimeACPFailureStageMCP = "mcp"
	// RuntimeACPFailureStagePromptContent 表示 Prompt 内容块构造阶段失败。
	RuntimeACPFailureStagePromptContent = "prompt_content"
	// RuntimeACPFailureStageSessionOpen 表示 ACP Session 打开阶段失败。
	RuntimeACPFailureStageSessionOpen = "session_open"
	// RuntimeACPFailureStageSessionConfig 表示 ACP Session 配置阶段失败。
	RuntimeACPFailureStageSessionConfig = "session_config"
	// RuntimeACPFailureStageSessionActive 表示 ACP Session 激活阶段失败。
	RuntimeACPFailureStageSessionActive = "session_active"
	// RuntimeACPFailureStageEventQueue 表示 ACP 事件队列初始化阶段失败。
	RuntimeACPFailureStageEventQueue = "event_queue"
	// RuntimeACPFailureStagePromptWrite 表示 ACP Prompt 写入阶段失败。
	RuntimeACPFailureStagePromptWrite = "prompt_write"
	// RuntimeACPFailureStageInitialDelivery 表示 invocation_started 首事件交付阶段失败。
	RuntimeACPFailureStageInitialDelivery = "initial_delivery"
	// RuntimeACPFailureStagePrompt 表示 ACP Prompt 执行阶段失败。
	RuntimeACPFailureStagePrompt = "prompt"
	// RuntimeACPFailureStageSessionClose 表示 ACP Session 关闭阶段失败。
	RuntimeACPFailureStageSessionClose = "session_close"
	// RuntimeACPFailureStageInactivityWatchdog 表示 ACP 无活动超时保护触发失败。
	RuntimeACPFailureStageInactivityWatchdog = "inactivity_watchdog"
	// RuntimeACPFailureStageEventDelivery 表示 ACP 事件串行交付阶段失败。
	RuntimeACPFailureStageEventDelivery = "event_delivery"
	// RuntimeRunFailureStageValidate 表示 Run 请求校验阶段失败。
	RuntimeRunFailureStageValidate = "validate"
	// RuntimeRunFailureStagePrepare 表示 Run 前置探测与准备阶段失败。
	RuntimeRunFailureStagePrepare = "prepare"
	// RuntimeRunFailureStageRuntimeFiles 表示 Runtime 指令与技能文件准备阶段失败。
	RuntimeRunFailureStageRuntimeFiles = "runtime_files"
	// RuntimeExecutionFailureStageStart 表示 Execution 启动 Runtime 阶段失败。
	RuntimeExecutionFailureStageStart = "runtime_start"
	// RuntimeACPMetaKeyErrorKind 是 ACP RequestError 数据中的 upstream 错误类别键。
	RuntimeACPMetaKeyErrorKind = "errorKind"
	// RuntimeACPMetaKeySteering 是 ACP initialize 元数据中的 steering 能力键。
	RuntimeACPMetaKeySteering = "steering"
	// RuntimeACPMetaKeySupported 是 ACP 扩展能力声明中的 supported 键。
	RuntimeACPMetaKeySupported = "supported"
	// RuntimeACPMetaKeyTerminalOutput 是 ACP 终端输出扩展元数据键。
	RuntimeACPMetaKeyTerminalOutput = "terminal_output"
	// RuntimeACPMetaKeyCodex 是 Codex Adapter 保留的消息元数据命名空间键。
	RuntimeACPMetaKeyCodex = "codex"
	// RuntimeACPMetaKeyPhase 是 Adapter 消息阶段元数据键。
	RuntimeACPMetaKeyPhase = "phase"
	// RuntimeACPMessagePhaseCommentary 是 Agent 消息 commentary 阶段标识。
	RuntimeACPMessagePhaseCommentary = "commentary"
	// RuntimeACPProviderErrorKindNetworkError 表示连接中断且请求结果可能未知。
	RuntimeACPProviderErrorKindNetworkError = "network_error"
	// RuntimeACPProviderErrorKindTimeout 表示请求超时。
	RuntimeACPProviderErrorKindTimeout = "timeout"
	// RuntimeACPProviderErrorKindContextTooLarge 表示模型上下文超限。
	RuntimeACPProviderErrorKindContextTooLarge = "context_window_exceeded"
	// RuntimeACPProviderErrorKindAuthenticationFailed 是 upstream 报告的鉴权失败类别。
	RuntimeACPProviderErrorKindAuthenticationFailed = "authentication_failed"
	// RuntimeACPProviderErrorKindOAuthOrgNotAllowed 是 upstream 报告的组织 OAuth 不允许类别。
	RuntimeACPProviderErrorKindOAuthOrgNotAllowed = "oauth_org_not_allowed"
	// RuntimeACPProviderErrorKindBillingError 是 upstream 报告的计费失败类别。
	RuntimeACPProviderErrorKindBillingError = "billing_error"
	// RuntimeACPProviderErrorKindPlanUpgradeRequired 是 upstream 报告的套餐升级类别。
	RuntimeACPProviderErrorKindPlanUpgradeRequired = "plan_upgrade_required"
	// RuntimeACPProviderErrorKindQuotaExhausted 是 upstream 报告的额度耗尽类别。
	RuntimeACPProviderErrorKindQuotaExhausted = "quota_exhausted"
	// RuntimeACPProviderErrorKindRateLimit 是 upstream 报告的限流类别。
	RuntimeACPProviderErrorKindRateLimit = "rate_limit"
	// RuntimeACPProviderErrorKindOverloaded 是 upstream 报告的服务过载类别。
	RuntimeACPProviderErrorKindOverloaded = "overloaded"
	// RuntimeACPProviderErrorKindServerError 是 upstream 报告的服务端错误类别。
	RuntimeACPProviderErrorKindServerError = "server_error"
	// RuntimeACPProviderErrorKindInvalidRequest 是 upstream 报告的请求无效类别。
	RuntimeACPProviderErrorKindInvalidRequest = "invalid_request"
	// RuntimeACPProviderErrorKindModelNotFound 是 upstream 报告的模型不存在类别。
	RuntimeACPProviderErrorKindModelNotFound = "model_not_found"
	// RuntimeACPMetaKeyCursorErrorCode 是 Cursor Adapter 保留的原生错误码键。
	RuntimeACPMetaKeyCursorErrorCode = "cursorErrorCode"
	// RuntimeACPCursorErrorCodeUpgrade 表示 Cursor 要求升级套餐。
	RuntimeACPCursorErrorCodeUpgrade = "upgrade"
)

const (
	// AgentExecutionWorkspaceOwnerKind 标识伙伴固定执行工作区归属标记。
	AgentExecutionWorkspaceOwnerKind = "agent-execution-workspace"
	// CLIWorkspaceOwnerKind 标识原生会话独占的受管目录。
	CLIWorkspaceOwnerKind = "cli-workspace"
	// CLIWorkspaceDirectoryName 是原生会话目录下受管工作目录的名称。
	CLIWorkspaceDirectoryName = "workspace"
	// IsolatedExecutionWorkspaceOwnerKind 标识工作流等宿主领域拥有的隔离执行目录。
	IsolatedExecutionWorkspaceOwnerKind = "isolated-execution-workspace"
	// ThreadExecutionWorkspaceOwnerKind 标识团队对话 thread 级共享执行工作区归属标记。
	ThreadExecutionWorkspaceOwnerKind = "thread-execution-workspace"
	// ThreadMemberExecutionWorkspaceOwnerKind 标识团队成员独占 Runtime cwd 的归属标记。
	ThreadMemberExecutionWorkspaceOwnerKind = "thread-member-execution-workspace"
	// ChatMessageAttachmentsOwnerKind 标识消息附件目录归属标记。
	ChatMessageAttachmentsOwnerKind = "message-attachments"
	// TeamSharedDirectoryName 是团队工作区中的真实共享文件子目录名。
	TeamSharedDirectoryName = "shared"
	// ChannelLeadInputAttachmentsDirectory 是团队负责人待派发上传的私有目录名。
	ChannelLeadInputAttachmentsDirectory = "lead-input-attachments"
	// ExecutionWorkspaceAttachmentsDirectory 是 Chat 工作区内消息附件和会话生成文件的受管根目录名。
	ExecutionWorkspaceAttachmentsDirectory = "attachments"
	// ProjectEntriesDirectoryName 是不支持原生附加目录时使用的受管项目入口根目录。
	ProjectEntriesDirectoryName = "projects"
	// ChatProjectEntriesOwnerKind 标识按 Chat 隔离的受管项目入口目录。
	ChatProjectEntriesOwnerKind = "chat-project-entries"
)

const (
	// CompanionAvatarPrefix 标识稳定还原身体风格的随机形象种子。
	CompanionAvatarPrefix = "companion:"
	// PersonalAssistantAvatar 固定内置私人助理的毛绒形象身份，由前端风格目录统一还原。
	PersonalAssistantAvatar = CompanionAvatarPrefix + "fe9a9eb52f5e4d7dac1959fe4f9559f2"
	// DefaultAvatar 是未指定头像时使用的默认预设头像。
	DefaultAvatar = "preset:generic"
	// ChatLogSchemaVersion 是公开聊天事件信封的版本。
	ChatLogSchemaVersion = 1
	// ChatLogDirectoryName 是应用数据目录中的权威日志子目录。
	ChatLogDirectoryName = "chat-logs"
	// ChatWorkspaceDirectoryName 是应用数据目录中的受管 Chat 工作区子目录。
	ChatWorkspaceDirectoryName = "workspaces"
	// BlobDirectoryName 是应用数据目录中的内容寻址大载荷子目录。
	BlobDirectoryName = "blobs"
	// ChatContextOwnerFileName 是受管目录的归属标记文件。
	ChatContextOwnerFileName = "workspace-owner.json"
	// DefaultChatTitleMaxRunes 是本地临时标题保留的最大字符数。
	DefaultChatTitleMaxRunes = 28
	// ChatLogFailureCode 是执行无法继续提交权威对话事实时保存的稳定错误码。
	ChatLogFailureCode = "CHAT_LOG_ERROR"
	// LocalCORSAllowedHeaders 是桌面 Renderer 跨源访问 Core 时允许携带的请求头。
	LocalCORSAllowedHeaders = "Content-Type, Content-Length, Accept-Encoding, X-CSRF-Token, Authorization, Accept, Origin, Cache-Control, X-Requested-With, Last-Event-ID, GinX-Lang-Header"
	// LocalCORSAllowedMethods 是桌面 Renderer 跨源访问 Core 时允许使用的 HTTP 方法。
	LocalCORSAllowedMethods = "POST, OPTIONS, GET, PUT, PATCH, DELETE"
	// MessageToolSafeSummaryMaxRunes 是工具安全摘要单个文本字段的最大字符数。
	MessageToolSafeSummaryMaxRunes = 120
	// MessageToolSafeSummaryMaxInt 是工具安全摘要单个变更量字段的最大绝对值。
	MessageToolSafeSummaryMaxInt = 1000000
	// MessageToolSafeSummaryMaxFiles 是单次工具调用允许公开展示的文件变更数上限。
	MessageToolSafeSummaryMaxFiles = 100
	// MessageFileChangeDiffMaxBytes 限制旧 ACP 工具内容参与单工具安全统计的字节数，不产生文件成果。
	MessageFileChangeDiffMaxBytes = 10 * 1024 * 1024
)

const (
	// ProfileDocumentIdentityFileName 是身份与擅长领域档案在 Runtime 上下文中的文件名。
	ProfileDocumentIdentityFileName = "IDENTITY.md"
	// ProfileDocumentPersonaFileName 是工作风格档案在 Runtime 上下文中的文件名。
	ProfileDocumentPersonaFileName = "PERSONA.md"
	// ProfileDocumentPlaybookFileName 是工作方式档案在 Runtime 上下文中的文件名。
	ProfileDocumentPlaybookFileName = "PLAYBOOK.md"
	// ProfileDocumentMemoryFileName 是伙伴记忆档案在 Runtime 上下文中的文件名。
	ProfileDocumentMemoryFileName = "MEMORY.md"
	// ProfileDocumentDefaultFileName 是未识别档案种类在 Runtime 上下文中的兜底文件名。
	ProfileDocumentDefaultFileName = "PROFILE.md"
)

const (
	// AIAccountOpenAIURL 是 OpenAI 官方 API 根地址。
	AIAccountOpenAIURL = "https://api.openai.com/v1"
	// AIAccountAnthropicURL 是 Anthropic 官方 API 根地址。
	AIAccountAnthropicURL = "https://api.anthropic.com"
	// AIAccountOpenCodeGoAnthropicURL 是 OpenCode Go 使用 API Key 请求头的 Anthropic 入口。
	AIAccountOpenCodeGoAnthropicURL = "https://opencode.ai/zen/go"
	// AIAccountKimiURL 是 Kimi Code 套餐的官方 API 根地址。
	AIAccountKimiURL = "https://api.kimi.com/coding/v1"
	// AIAccountKimiCompletionTokenCap 限制第三方账号单次生成量，避免 CLI 将完整上下文窗口作为输出请求上限。
	AIAccountKimiCompletionTokenCap = 32768
	// AIAccountIdentityEnvironment 是账号及版本对应的非秘密进程指纹。
	AIAccountIdentityEnvironment = "NEUXBOT_ACCOUNT_IDENTITY"
)

const (
	// CodexOAuthOrigin 是 设备码认证服务源。
	CodexOAuthOrigin = "https://auth.openai.com"
	// CodexOAuthClientID 是官方 Codex CLI 公开 OAuth 客户端标识。
	CodexOAuthClientID = "app_EMoamEEZ73f0CkXaXp7hrann"
	// CodexOAuthRedirectURI 是设备授权兑换码的官方回调标识。
	CodexOAuthRedirectURI = "https://auth.openai.com/deviceauth/callback"
	// CodexOAuthVerificationURI 是向用户展示的官方设备授权页。
	CodexOAuthVerificationURI = "https://auth.openai.com/codex/device"
)

// AIAccountDiagnosticUnavailable 表示已关联账号暂不能准备原生配置。
const AIAccountDiagnosticUnavailable = "AI_ACCOUNT_UNAVAILABLE"

// 工作流路径名称供宿主源码投影和画布协议使用，不决定调度。
const (
	// WorkflowGroupDefaultFailureMode 表示分组未声明策略时在首个失败后停止其他任务。
	WorkflowGroupDefaultFailureMode = "fail-fast"
	// WorkflowControlPathTrue 表示条件成立的互斥路径。
	WorkflowControlPathTrue = "true"
	// WorkflowControlPathFalse 表示条件不成立的互斥路径。
	WorkflowControlPathFalse = "false"
	// WorkflowControlPathTest 表示每轮循环重新求值的条件。
	WorkflowControlPathTest = "test"
	// WorkflowControlPathUpdate 表示 for 循环在正常结束或 continue 后执行的更新表达式。
	WorkflowControlPathUpdate = "update"
	// WorkflowControlPathBody 表示循环或异常保护的正常执行块。
	WorkflowControlPathBody = "body"
	// WorkflowControlPathCatch 表示抛出异常后执行的处理块。
	WorkflowControlPathCatch = "catch"
	// WorkflowControlPathFinally 表示控制退出前始终执行的清理块。
	WorkflowControlPathFinally = "finally"
	// WorkflowControlPathItems 表示数量由运行输入决定的逐项任务模板。
	WorkflowControlPathItems = "items"
)

// 企业微信智能机器人使用官方长连接通道，不开放任意服务器地址。
const (
	// IMWecomQRExpirySeconds 是扫码等待上限，与官方 CLI 的五分钟窗口一致。
	IMWecomQRExpirySeconds = 300
	// IMWecomQRPollSeconds 是官方扫码状态查询间隔，取消或确认后退出。
	IMWecomQRPollSeconds = 3
	// IMWecomQRBaseURL 是官方 CLI 使用的扫码注册入口。
	IMWecomQRBaseURL = "https://work.weixin.qq.com/ai/qc"
	// IMWecomWebSocketURL 是企业微信公有云长连接入口。
	IMWecomWebSocketURL = "wss://openws.work.weixin.qq.com"
	// IMWecomSubscribe 是机器人凭据订阅命令。
	IMWecomSubscribe = "aibot_subscribe"
	// IMWecomHeartbeat 是应用层心跳命令。
	IMWecomHeartbeat = "ping"
	// IMWecomMessageCallback 是消息推送命令。
	IMWecomMessageCallback = "aibot_msg_callback"
	// IMWecomEventCallback 是事件推送命令。
	IMWecomEventCallback = "aibot_event_callback"
	// IMWecomSendMessage 是向已发现会话主动发送的命令。
	IMWecomSendMessage = "aibot_send_msg"
	// IMWecomUploadInit 初始化临时素材上传。
	IMWecomUploadInit = "aibot_upload_media_init"
	// IMWecomUploadChunk 上传素材分片。
	IMWecomUploadChunk = "aibot_upload_media_chunk"
	// IMWecomUploadFinish 完成临时素材上传。
	IMWecomUploadFinish = "aibot_upload_media_finish"
	// IMWecomDisconnected 表示同一机器人被其他连接替换。
	IMWecomDisconnected = "disconnected_event"
)

// IMFileMaximumBytes 是单个 IM 文件允许上传或下载的最大字节数。
const IMFileMaximumBytes int64 = 20 * 1024 * 1024

// IMDeliveryTextMaximumBytes 是单次 IM 投递正文的字节上限。
const IMDeliveryTextMaximumBytes = 200_000

// IMPageSize 是管理列表每页默认条目数。
const IMPageSize = 50

// IMCommandWhitespace 是命令解析和 SQLite 队列共同使用的 Unicode White_Space 字符。
const IMCommandWhitespace = "\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"

// IMConnectionConfigurationResourceKind 标识影响投递资格的连接配置变化。
const IMConnectionConfigurationResourceKind = "connection_configuration"

// IMConversationsChangedEventType 标识 IM 前端对话记录需要重新读取。
const IMConversationsChangedEventType = "im.conversations.changed"

// IMWeixinBaseURL 是腾讯 iLink 的官方机器人 API。
const IMWeixinBaseURL = "https://ilinkai.weixin.qq.com"

// IMWeixinCDNBaseURL 是腾讯 iLink 的官方媒体服务。
const IMWeixinCDNBaseURL = "https://novac2c.cdn.weixin.qq.com/c2c"

// IMBuiltinConnectorID 是 IM 投递内置能力的固定身份。
const IMBuiltinConnectorID = "b17d96aa55314c33ab46c172e8cab012"

// IMBuiltinRuntimeKey 是模型可见且跨执行稳定的服务名。
const IMBuiltinRuntimeKey = "bot_im"

// IMBuiltinToolName 是统一发现与发送投递的内部工具。
const IMBuiltinToolName = "im_delivery"

// WorkflowMainOutputConnectorID 是工作流面向冻结主会话地址的内置投递身份。
const WorkflowMainOutputConnectorID = "main_conversation_output"

// WorkflowMainOutputToolName 是内置主会话输出工具。
const WorkflowMainOutputToolName = "main_conversation_output"

// WorkflowMainOutputStep 立即发送已获授权的独立步骤产物。
const WorkflowMainOutputStep = "step"

// WorkflowMainOutputConclusion 保留正文以便在整图终态统一投递。
const WorkflowMainOutputConclusion = "conclusion"

const (
	// IMActionListTargets 查询当前获准聊天目录。
	IMActionListTargets = "targets.list"
	// IMActionCreateDelivery 创建独立的耐久交付。
	IMActionCreateDelivery = "deliveries.create"
	// IMActionGetDelivery 查询已登记交付的真实状态。
	IMActionGetDelivery = "deliveries.get"
	// IMRecoverySelectTarget 要求重新选择真实获准目标。
	IMRecoverySelectTarget = "select_im_target"
	// IMRecoveryAuthorizeChat 要求恢复聊天授权。
	IMRecoveryAuthorizeChat = "authorize_im_chat"
	// IMRecoveryEnableWorkflowDelivery 要求允许工作流向聊天发送。
	IMRecoveryEnableWorkflowDelivery = "enable_workflow_delivery"
	// IMRecoveryEnableConnection 要求启用平台连接。
	IMRecoveryEnableConnection = "enable_im_connection"
	// IMRecoverySignIn 要求重新完成平台登录。
	IMRecoverySignIn = "sign_in_im"
	// IMRecoveryDeclareTarget 要求在工作流动作中声明发送范围。
	IMRecoveryDeclareTarget = "declare_im_target"
)

// IMBuiltinPlaceholderURL 只属于管理目录，不可作为实际发送端点。
const IMBuiltinPlaceholderURL = "http://127.0.0.1/bot-im-placeholder"
const (
	// BuiltinWorkflowMCPConnectorID 是编排、结果和调用共同使用的内置目录身份。
	BuiltinWorkflowMCPConnectorID = "99b8c72f56224adebc48c6a7b47e98ef"
	// BuiltinWorkflowMCPConnectorName 是连接器管理页中的工作流名称。
	BuiltinWorkflowMCPConnectorName = "工作流"
	// BuiltinWorkflowMCPConnectorFallbackName 在公开连接器占用默认名称时保持启动可用。
	BuiltinWorkflowMCPConnectorFallbackName = "工作流 · 系统"
	// BuiltinWorkflowMCPConnectorDescription 说明工作流工具的按场景挂载和查询方式。
	BuiltinWorkflowMCPConnectorDescription = "内置的工作流能力：按当前场景提供编排、步骤结果提交或获准工作流调用；说明与参数按需查询，由系统管理启用。"
	// BuiltinWorkflowMCPConnectorPlaceholderURL 仅用于目录展示，不能直接挂载到智能体。
	BuiltinWorkflowMCPConnectorPlaceholderURL = "http://127.0.0.1/bot-workflow"
	// BuiltinWorkflowMCPConnectorTimeoutMS 是工作流 MCP 的连接诊断超时。
	BuiltinWorkflowMCPConnectorTimeoutMS = int64(30_000)
	// WorkflowMCPToolName 是所有工作流场景共用的模型可见工具名。
	WorkflowMCPToolName = "workflow"
	// WorkflowActionQuery 按本次能力返回知识或动作契约。
	WorkflowActionQuery = "query"
	// WorkflowActionSourceGet 读取绑定工作流源码。
	WorkflowActionSourceGet = "source.get"
	// WorkflowActionSourceValidate 校验完整工作流源码。
	WorkflowActionSourceValidate = "source.validate"
	// WorkflowActionSourceUpsert 原子保存完整源码和新版本。
	WorkflowActionSourceUpsert = "source.upsert"
	// WorkflowActionAnnotationsList 读取当前工作流的修改要求。
	WorkflowActionAnnotationsList = "annotations.list"
	// WorkflowActionRunsGet 读取当前工作流的运行记录。
	WorkflowActionRunsGet = "runs.get"
	// WorkflowActionResultSubmit 提交当前节点的结构化候选结果。
	WorkflowActionResultSubmit = "result.submit"
	// WorkflowActionRunStart 接纳本次获准的工作流运行。
	WorkflowActionRunStart = "run.start"
	// WorkflowActionRunList 查询原对话可见的运行历史。
	WorkflowActionRunList = "run.list"
	// WorkflowActionRunRepeat 根据原终态选择完整重跑或重试计划。
	WorkflowActionRunRepeat = "run.repeat"
	// WorkflowActionRunGet 查询本能力接纳的运行。
	WorkflowActionRunGet = "run.get"
	// WorkflowActionRunCancel 停止本能力接纳的运行。
	WorkflowActionRunCancel = "run.cancel"
	// WorkflowFailureEffectOutcomeUnknown 记录尚无法确认是否发生的外部效果。
	WorkflowFailureEffectOutcomeUnknown = "EFFECT_OUTCOME_UNKNOWN"
	// WorkflowQueryAuthoring 按实际节点组合创作资料与当前版本。
	WorkflowQueryAuthoring = "authoring"
	// WorkflowQuerySDK 按主题查询原生 DSL 声明。
	WorkflowQuerySDK = "sdk"
	// WorkflowQueryExamples 按主题查询源码示例。
	WorkflowQueryExamples = "examples"
	// WorkflowQueryResources 分页查询创作可引用的真实资源。
	WorkflowQueryResources = "resources"
	// WorkflowQueryWorkflows 查询本轮获准调用的工作流。
	WorkflowQueryWorkflows = "workflows"
	// WorkflowQueryResultSchema 查询当前节点要求的结果格式。
	WorkflowQueryResultSchema = "result_schema"
)

const (
	// PluginManifestSchema 是本地支持的通用插件清单版本。
	PluginManifestSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
	// PluginMCPSchema 是本地支持的插件 MCP 配置版本。
	PluginMCPSchema = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"
	// PluginFormatPortable 表示通用插件包。
	PluginFormatPortable = "agent-plugins"
	// PluginExtensionNamespace 是客户端扩展空间。
	PluginExtensionNamespace = "com.neuxbot"
)

const (
	// PluginEventTopic 是插件资源唯一状态事件主题。
	PluginEventTopic = "plugins"
	// PluginUsageChangedEventType 表示原生消费者占用或当前执行引用变化。
	PluginUsageChangedEventType = "plugins.usage.changed"
	// EntityActivityChangedEventType 表示已有伙伴或团队的活动摘要变化。
	EntityActivityChangedEventType = "entities.activity.changed"
	// WakerNavigationGroupsEventKind 标识伙伴导航分组快照事件。
	WakerNavigationGroupsEventKind = "waker_navigation_groups"
	// WakerNavigationGroupsEventID 是伙伴导航分组快照的固定资源标识。
	WakerNavigationGroupsEventID = "navigation"
	// ChatReadingRecoveredReason 标识原 Chat 查询投影恢复后发布的范围失效。
	ChatReadingRecoveredReason = "reading-recovered"
)

// PluginStdioMode 是 Core 内部的原生 MCP 工作目录子进程模式。
const PluginStdioMode = "plugin-stdio"

// KnowledgeSourceStateQueued 表示来源已进入本次任务，尚未被真实阅读阶段领取。
const KnowledgeSourceStateQueued = "queued"

// KnowledgeSourceStateProcessing 表示来源已被真实阅读阶段领取，任务尚未结算。
const KnowledgeSourceStateProcessing = "processing"

// KnowledgeChatOrganizeOperation 标识普通聊天整理请求的持久输入锚点。
const KnowledgeChatOrganizeOperation = "chat.organize"

// KnowledgeChatMaintenanceOperation 标识普通聊天提交的已有 Wiki 维护请求。
const KnowledgeChatMaintenanceOperation = "chat.wiki.maintain"
const (
	// PluginLocaleEnglish 是插件英文展示与默认文档语言。
	PluginLocaleEnglish = "en"
	// PluginLocaleChinese 是插件简体中文展示与文档语言。
	PluginLocaleChinese = "zh-CN"
	// PluginCatalogHTTPSource 是默认插件目录的稳定来源身份和分发地址。
	PluginCatalogHTTPSource = "https://github.com/JieWaZi/neux-plugins/releases/latest/download/catalog.json"
	// PluginAuthCommandStrategy 是包内授权桥接策略。
	PluginAuthCommandStrategy = "plugin-command"
	// PluginAuthHostedStrategy 是 Core 管理的托管 MCP OAuth 授权策略。
	PluginAuthHostedStrategy = "mcp-oauth"
	// PluginAuthProtocol 是共享的插件授权协议版本。
	PluginAuthProtocol = "neuxbot-auth/1"
	// PluginAuthOpenURLAction 表示打开浏览器继续插件授权。
	PluginAuthOpenURLAction = "open-url"
	// PluginMCPOAuthMode 是标准 MCP 声明中的 OAuth 模式。
	PluginMCPOAuthMode = "oauth"
	// PluginAccountInvalidationTimeoutSeconds 限定外部身份变化后撤销旧材料的本地清理时间。
	PluginAccountInvalidationTimeoutSeconds = 5
	// PluginAuthPreparationTimeoutSeconds 为首次挑战前的受管资产下载与启动保留有界准备时间。
	PluginAuthPreparationTimeoutSeconds = 150
	// PluginAuthQRPNGPrefix 标识桥接提供的内联 PNG 二维码原图。
	PluginAuthQRPNGPrefix = "data:image/png;base64,"
	// PluginAuthQRPNGMaxBytes 限制二维码原图解码后的字节数。
	PluginAuthQRPNGMaxBytes = 256 * 1024
	// PluginAuthQRPNGMaxDimension 限制二维码原图的单边像素数。
	PluginAuthQRPNGMaxDimension = 1024
	// PluginAuthEnvironmentPrefix 隔离原生插件桥接秘密的进程环境键。
	PluginAuthEnvironmentPrefix = "NEUXBOT_PLUGIN_AUTH_"
	// AIAccountCodexAPIKeyEnvironment 仅在执行进程中传递所选 Codex API 账号凭据。
	AIAccountCodexAPIKeyEnvironment = "NEUXBOT_CODEX_MODEL_API_KEY"
	// PluginNativeMarketplace 是应用私有Codex原生索引身份。
	PluginNativeMarketplace = "neuxbot-managed"
	// PluginNativeScopeDirectory 是工作区内原生插件能力摘要的独占目录。
	PluginNativeScopeDirectory = "native-plugins"
	// NativeWorktreesDirectory 是原生 CLI 配置根内存放独立 Git 工作区的目录。
	NativeWorktreesDirectory = "worktrees"
	// PluginDeliveryNative 是完整原生包交付。
	PluginDeliveryNative = "native"
	// PluginDeliveryProjection 是Skill/MCP投射交付。
	PluginDeliveryProjection = "skill-mcp"
	// PluginLoadStagePrepared 表示固定产物已准备，尚不代表模型调用成功。
	PluginLoadStagePrepared = "prepared"
	// PluginAuthStartMethod 发起桥接授权。
	PluginAuthStartMethod = "auth/start"
	// PluginAuthStatusMethod 核验实际身份。
	PluginAuthStatusMethod = "auth/status"
	// PluginAuthCancelMethod 停止上游等待。
	PluginAuthCancelMethod = "auth/cancel"
	// PluginAuthResolveMethod 解析获准组件秘密。
	PluginAuthResolveMethod = "auth/resolve"
	// PluginAuthLogoutMethod 清理插件私有身份。
	PluginAuthLogoutMethod = "auth/logout"
	// PluginAuthChallengeNotification 交付当前临时挑战。
	PluginAuthChallengeNotification = "auth/challenge"
	// PluginAuthStateNotification 交付协议实际阶段。
	PluginAuthStateNotification = "auth/state"
)

// KnowledgeMCPMaxRequestBytes 限制 MCP 请求和显式原件字节的传输体积。
const KnowledgeMCPMaxRequestBytes = 16 << 20

// KnowledgeCLIPageListLimit 限制模型单次目录读取，正文通过单页工具按需获取。
const KnowledgeCLIPageListLimit = 20

// KnowledgeCLIIndexGroupLimit 限制模型单次索引各类型的预览条目。
const KnowledgeCLIIndexGroupLimit = 10

// KnowledgeRetryAuthorityOperation 标记依核心重试回执生效的宿主授权候选。
const KnowledgeRetryAuthorityOperation = "job.retry.authority"

// PluginReferencesChangedEventType 表示输入候选的安装、启停、版本或展示身份变化。
const PluginReferencesChangedEventType = "plugins.references.changed"

// PluginBrowseDefaultPageSize 是插件浏览窗口的默认条目数。
const PluginBrowseDefaultPageSize = 9

// PluginBrowseMaximumPageSize 限制浏览窗口及关联身份查询的批量大小。
const PluginBrowseMaximumPageSize = 100

// 实时消息操作只暴露规范展示事实，不传递原生工具载荷。
const (
	// MessageIncrementTextAppend 追加明确部件的新文本。
	MessageIncrementTextAppend = "text_append"
	// MessageIncrementPartType 更新已有文本部件的展示阶段。
	MessageIncrementPartType = "part_type"
	// MessageIncrementPartUpsert 替换或创建一个安全工具部件。
	MessageIncrementPartUpsert = "part_upsert"
)

// PluginTargetContractVersion 标识宿主严格接纳的标准插件解析快照。
const PluginTargetContractVersion = "neuxbot-plugin/1"

const (
	// PluginPackageStatusAvailable 表示当前固定版本符合宿主包契约。
	PluginPackageStatusAvailable = "available"
	// PluginPackageStatusUnsupported 表示当前固定版本不能作为可用包读取或执行。
	PluginPackageStatusUnsupported = "unsupported"
)

// PluginAuthInitializeMethod 核对新授权驱动的协议及完整操作上下文。
const PluginAuthInitializeMethod = "auth/initialize"

// PluginAuthDependencyUnavailableErrorCode 表示包内受管程序准备失败，区别于供应商认证失败。
const PluginAuthDependencyUnavailableErrorCode = "dependency_unavailable"

// PluginLocalSkillSourcePrefix 标识由所选技能创建的本地插件资源。
const PluginLocalSkillSourcePrefix = "local-skills:"

// PluginSkillBundleSourceKind 标识由已扫描技能显式生成的本地插件。
const PluginSkillBundleSourceKind = "skill-bundle"

// PluginSkillBundleInitialVersion 是本地技能插件首份不可变版本。
const PluginSkillBundleInitialVersion = "1.0.0"

// PluginSkillBundleSourcePath 是本地技能插件内不冒充上游声明的来源记录。
const PluginSkillBundleSourcePath = ".neuxbot/skill-source.json"

// PluginExtensionSchemaVersion 是宿主支持的 NeuxBot 插件扩展版本。
const PluginExtensionSchemaVersion = 1

// PluginCatalogSchemaVersion 是唯一标准包目录的发布工件版本。
const PluginCatalogSchemaVersion = 1

// PluginDetailsSchemaVersion 是标准展示公开资料的工件版本。
const PluginDetailsSchemaVersion = 1

// ResourceCategoryMaximumCount 限制单个资源可选择的分类数量。
const ResourceCategoryMaximumCount = 50

// ResourceCategoryMaximumNameLength 限制分类名称的 Unicode 字符数。
const ResourceCategoryMaximumNameLength = 120

// WakerOnboardingActor 标识 Core 发起的伙伴建档输入。
const WakerOnboardingActor = "waker_onboarding"

const (
	// WakerOnboardingStartedKey 标识建档回合的公开开始消息。
	WakerOnboardingStartedKey = "\x00waker-onboarding-started"
	// WakerOnboardingCompletedKey 标识档案保存后公开的完成消息。
	WakerOnboardingCompletedKey = "\x00waker-onboarding-completed"
	// WakerOnboardingLanguageContextName 标识本轮建档采用的界面语言。
	WakerOnboardingLanguageContextName = "Onboarding language"
	// WakerOnboardingEnglishLanguage 是英文界面传给建档回合的语言。
	WakerOnboardingEnglishLanguage = "English"
	// WakerOnboardingChineseLanguage 是中文界面传给建档回合的语言。
	WakerOnboardingChineseLanguage = "Chinese (Simplified)"
	// WakerOnboardingFirstRequestContextName 标识建档之后待处理的原用户问题。
	WakerOnboardingFirstRequestContextName = "Queued first user request"
)

// ProfileDocumentAgentsFileName 是伙伴长期指令的固定文件名。
const ProfileDocumentAgentsFileName = "AGENTS.md"

const (
	// WakerProfileInterviewOperation 标识伙伴建档的模型选项问答。
	WakerProfileInterviewOperation = "waker.profile.interview"
	// WakerProfileSaveOperation 标识保存已完成建档问答的伙伴档案命令。
	WakerProfileSaveOperation = "waker.profile.save"
	// WakerProfileGetOperation 标识读取当前聊天伙伴的档案及修订版本。
	WakerProfileGetOperation = "waker.profile.get"
	// WakerProfileOptimizeOperation 标识保存当前聊天伙伴的档案修订。
	WakerProfileOptimizeOperation = "waker.profile.optimize"
	// WakerProfileOptimizationGuide 标识档案优化指南。
	WakerProfileOptimizationGuide = "waker.profile-optimization"
	// WakerProfileOnboardingGuide 是伙伴建档系统技能的按需指南标识。
	WakerProfileOnboardingGuide = "waker.onboarding"
	// WakerProfileOnboardingFileName 是建档 Chat 的系统指令名。
	WakerProfileOnboardingFileName = "PARTNER_ONBOARDING.md"
	// WakerProfileContentMaximumBytes 限制送入档案分词器的输入大小。
	WakerProfileContentMaximumBytes = 32768
	// WakerProfileContentMaximumTokens 是伙伴长期指令的 cl100k_base 分词上限。
	WakerProfileContentMaximumTokens = 1300
)

const (
	// StorageScanMaximumEntries 限制一次存储统计检查的目录项总数。
	StorageScanMaximumEntries = 100000
	// StorageScanMaximumDepth 限制存储统计从配置根递归的深度。
	StorageScanMaximumDepth = 64
	// StorageScanMaximumSeconds 限制一次存储统计的秒数。
	StorageScanMaximumSeconds = 30
	// StorageDefaultRetentionDays 是闲置会话初次启用使用的默认天数。
	StorageDefaultRetentionDays = 15
	// StorageMaximumRetentionDays 是闲置会话可配置的最大天数。
	StorageMaximumRetentionDays = 3650
	// StorageCleanupBatchSize 是一次确认或一页后台查询的上限。
	StorageCleanupBatchSize = 256
)

// StoragePolicyFileName 是程序数据根中保留策略和最近维护结果的文件名。
const StoragePolicyFileName = "storage-policy.json"

const (
	// SidebarCompletedWorkMillis 是已完成工作在伙伴侧栏的保留时长。
	SidebarCompletedWorkMillis = 20 * 60 * 1000
	// WorkTicketEventTopic 是按原会话读取工单的实时更新主题。
	WorkTicketEventTopic = "work-tickets"
	// WorkTicketChangedEvent 表示原会话的工单查询需要刷新。
	WorkTicketChangedEvent = "work-tickets.changed"
	// TeamDelegationCandidatesContext 是本次团队工单可委派对象的事实字段。
	TeamDelegationCandidatesContext = "Authorized team delegation candidates"
)
