// Package execution 编排入口无关的工作准备与 Runtime 执行生命周期。
package execution

import (
	agent "github.com/JieWaZi/NeuxBot/server/internal/agent"

	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	capability "github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	eventlog "github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/mcpclient/oauthrelay"
	"github.com/JieWaZi/NeuxBot/server/internal/memory"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins"
	"github.com/JieWaZi/NeuxBot/server/internal/projectsource"
	builtinskills "github.com/JieWaZi/NeuxBot/server/internal/skills/builtin"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/aiaccount"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/plugininstallation"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
)

// Service 是 Chat、团队、工作流、自动任务和 IM 共用的执行接口。
type Service interface {
	// ForkChat 在统一执行环境内建立普通会话的原生分支。
	ForkChat(context.Context, chatservice.ForkInput) (string, error)
	// Open 绑定后台执行生命周期并开始接纳 WorkIntent。
	Open(ctx context.Context) error
	// Close 取消全部 Runtime 执行并等待持久化收尾。
	Close()
	// Start 校验并执行一个入口无关的工作意图。
	Start(ctx context.Context, intent WorkIntent) (AcceptedExecution, error)
	// ResolveWorkbenchTarget 读取续聊的固定归属，供工作台在查询移交工单前分流。
	ResolveWorkbenchTarget(context.Context, string) (ChatTarget, error)
	// ValidateConfiguration 校验 Runtime、模型、推理强度和权限组合可以用于下一次执行。
	ValidateConfiguration(ctx context.Context, config ExecutionConfiguration) error
	// ResolveConfiguration 解析并校验有效账号、模型和推理配置，供编排入口冻结后续执行。
	ResolveConfiguration(ctx context.Context, config ExecutionConfiguration) (ExecutionConfiguration, error)
	// Cancel 取消指定 Chat 当前活跃的执行。
	Cancel(chatID string) error
	// CancelAndWait 取消指定 Chat 当前活跃执行并等待原生收尾。
	CancelAndWait(ctx context.Context, chatID string) error
	// StopNativeExecutions 发出一组原生取消，返回等待这些执行收尾的函数。
	StopNativeExecutions(chatIDs []string) func(context.Context) error
	// CancelExecution 向指定执行发出取消，不等待后台收尾。
	CancelExecution(chatID, executionID string)
	// CancelExecutionAndWait 只取消指定执行占用，旧任务不得影响同Chat后续输入。
	CancelExecutionAndWait(ctx context.Context, chatID, executionID string) error
	// CancelSubmissionAndWait 在界面尚未收到执行身份时，只取消对应的提交占用。
	CancelSubmissionAndWait(ctx context.Context, chatID, submissionID string) error
	// IsSubmissionStopped 判断原提交是否已被点击停止。
	IsSubmissionStopped(chatID, submissionID string) bool
	// IsExecutionActive 检查指定执行是否仍持有会话占位。
	IsExecutionActive(chatID, executionID string) bool
	// ResolveApproval 处理 Chat 当前执行的一次未决审批。
	ResolveApproval(ctx context.Context, chatID string, approvalID string, optionID string) error
	// ResolveElicitation 处理 Chat 当前执行的一次未决结构化用户输入。
	ResolveElicitation(
		ctx context.Context,
		chatID string,
		elicitationID string,
		content map[string]any,
		declined bool,
	) error
}

// ExecutionConfiguration 是各入口保存执行默认值前复用的稳定校验输入。
type ExecutionConfiguration struct {
	// Resolved 表示默认选择已经解析；合法空值表示原生默认行为，不再重读用户默认配置。
	Resolved bool
	// AccountID 是冻结的受管账号；system 明确使用原生登录配置。
	AccountID string
	// RuntimeID 是需要使用的开放 Runtime 标识。
	RuntimeID string
	// Model 是可选模型标识；空值使用 Runtime 默认模型。
	Model string
	// Reasoning 是可选推理强度标识；空值使用 Runtime 默认值。
	Reasoning string
	// Fast 是本次 Fast 选择；未解析时空值继承 Runtime 默认，已解析空值保持原生默认。
	Fast *bool
	// PermissionLevel 是跨 Runtime 的产品权限等级。
	PermissionLevel constants.PermissionLevel
	// RequiredConnectorTransport 是调用入口要求 Runtime 明确支持的 MCP 传输；空值表示无额外要求。
	RequiredConnectorTransport constants.RuntimeConnectorTransport
}

// ChatGroupPreparer 是原子建立共享工作范围与多个独立 Chat 的深模块端口，不是 HTTP 业务用例。
type ChatGroupPreparer interface {
	// PrepareChatGroup 为团队首发批量建立共享工作范围和一人一个成员 Chat。
	PrepareChatGroup(ctx context.Context, intent PrepareChatGroupIntent) (PreparedChatGroup, error)
}

// Core 组合入口共用执行用例与原子 Chat 组准备端口。
type Core interface {
	Service
	ChatGroupPreparer
	// OccupiedChatIDs 返回仍有执行或文件收尾所有者的聊天。
	OccupiedChatIDs() []string
	// WaitForChatIdle waits on the current source Chat owner without acquiring the seat.
	WaitForChatIdle(ctx context.Context, chatID string) error
}

// service 是 Execution Core 的唯一实现。
type service struct {
	// events 复用已提交 Chat 事件的应用内路由。
	events *events.Hub
	// agent 是统一执行能力的授权注册表。
	agent *capability.Registry
	// agentEndpoint 是应用明确提供的本机执行协议地址。
	agentEndpoint string
	// systemSkillDirectory 是初始化时发布的不可变系统技能目录。
	systemSkillDirectory string
	// runtimeDiscoveryBindings 由普通会话和协调会话共用，查询时才读取本地目录。
	runtimeDiscoveryBindings []capability.Binding
	// agentBindings 提供伙伴当前普通业务能力的领域绑定。
	agentBindings func(models.Chat, string, []string, string, string) []capability.Binding
	// conversationRuleBindings 仅为宿主认定的用户交办入口签发规则管理。
	conversationRuleBindings func(context.Context, models.Chat, string, WorkOptions, string) []capability.Binding
	// automaticReportBinding 为真实自动运行的负责人签发当前回合的投递权限。
	automaticReportBinding func(context.Context, models.Chat, string, string) (capability.Binding, error)
	// resourceManagementBindings 为已核验的本地聊天签发资源管理能力。
	resourceManagementBindings func(models.Chat, string, func(context.Context, string) error) []capability.Binding
	// validateIntent 在首发和续发接纳前校验领域持久约束。
	validateIntent func(context.Context, WorkIntent) error
	// bindWorkflowTurn 签发当前公开回合中用户明确选择或已有历史允许的工作流能力。
	bindWorkflowTurn func(context.Context, models.Chat, string, *workinput.WorkflowReference) (WorkflowTurnBinding, error)
	// bindLocalWorkflowTurn 为本地伙伴和创作回合提供同一套工作流工具。
	bindLocalWorkflowTurn func(context.Context, models.Chat, string, *workinput.WorkflowReference, string) (WorkflowTurnBinding, error)
	// acquireTeamChatInput 将团队成员 Chat 的直接输入纳入团队聚合接纳边界。
	acquireTeamChatInput func(context.Context, models.Chat, bool) (context.Context, func(), error)
	// coreMemory 读取已授权归属的有界核心记忆快照。
	coreMemory func(context.Context, string) (memory.CoreSnapshot, error)
	// teamMemoryBindings 核验工作归属并返回已绑定的团队记忆范围和能力。
	teamMemoryBindings func(context.Context, models.Chat, string, string, string) (string, []capability.Binding, error)
	// accounts 为执行冻结账号并生成隔离配置。
	accounts *aiaccount.Service
	// threads 管理原生绑定与回合，与 journal 共用同一会话存储。
	threads *agent.ThreadLifecycle
	// resolveAccount 在原生获取前确认账号主体和认证代次。
	resolveAccount func(context.Context, agent.AccountRequest, string) (agent.AccountRequest, error)
	// runtimeSummaries 提供目录中的工作区文件与技能发现元数据。
	runtimeSummaries []agent.RuntimeSummary
	// nativeResources 保存现有连接实际持有的资源引用，供热续聊消费。
	nativeResources sync.Map
	// journal 读写 Chat 权威事实、窄投影和 committed SSE。
	journal chatservice.Journal
	// workTickets 管理已接纳工单、尝试和报告结算。
	workTickets *workticket.Service
	// resolveDelegationTarget 在宿主分配独立目标工作源，不沿用父单的目录。
	resolveDelegationTarget workticket.DelegationTargetResolver
	// resolveEventRule 验证工单可引用的已观察事件和等待授权。
	resolveEventRule WorkTicketEventRuleResolver
	// reconcileSteeredMainInput 在公开终答前补齐同轮已被原生回合消费的追加输入。
	reconcileSteeredMainInput func(context.Context, string, string) error
	// dormantChats 批量建立尚无消息和执行的独立 Chat。
	dormantChats dormantChatCreator
	// wakerController 读取并验证伙伴。
	wakerController controllers.WakerController
	// onboardingMu 串行化建档草稿版本与问答的接纳。
	onboardingMu sync.Mutex
	// onboardingTransactions 提交建档资料和幂等回执。
	onboardingTransactions controllers.TransactionController
	// onboardingCommands 保存已提交的伙伴档案命令回执。
	onboardingCommands capability.Store
	// onboardingPublications 将档案保存的结果公开到伙伴主会话。
	onboardingPublications MainConversationMessages
	// profileController 读取执行上下文所需的伙伴文档。
	profileController controllers.ProfileDocumentController
	// projectController 解析新 Chat 选择的项目和冻结目录范围。
	projectController controllers.ProjectController
	// skillController 读取伙伴当前启用技能。
	skillController controllers.SkillController
	// connectorController 读取伙伴启用声明并在冷获取解密实际交付的连接器。
	connectorController controllers.MCPConnectorController
	// pluginInstallations 复用声明驱动身份与安装预检。
	pluginInstallations *plugininstallation.Service
	// pluginHostedOAuth 在资源冷获取时读取就绪摘要，并在实际请求时提供固定身份的令牌。
	pluginHostedOAuth hostedPluginOAuth
	// pluginOAuthRelay 以私有回环地址向原生客户端投射托管 MCP 授权。
	pluginOAuthRelay *oauthrelay.Relay
	// pluginContents 保留进行中执行使用的内容目录。
	pluginContents *plugins.ContentStore
	// pluginController 读取插件安装的原子资源快照。
	pluginController controllers.PluginController
	// pluginLauncher 是受管 Core 可执行文件的绝对位置。
	pluginLauncher string
	// runtimeEnvironments 读取已经启用且探测可用的 Runtime 条目。
	runtimeEnvironments runtimeEnvironmentReader
	// skillDataDirectory 是技能版本文件的根目录。
	skillDataDirectory string
	// storage 统一确定普通 Chat 与团队成员 Chat 的日志和工作区地址。
	storage *chatstorage.Layout
	// executions 维护单 Chat 唯一执行约束和进程生命周期。
	executions *executionRegistry
	// createRequests 封住同一首次创建请求进入权威事实前的并发窗口。
	createRequests *createRequestRegistry
	// approvals 连接 Runtime 审批回调、Chat 权威事实和用户响应。
	approvals *approvalCoordinator
	// elicitations 连接 Runtime 结构化输入回调、Chat 权威事实和用户响应。
	elicitations *elicitationCoordinator
}

var _ Service = (*service)(nil)

// Config 声明 Execution Core 所需的稳定外部依赖。
type Config struct {
	// BindWorkflowTurn 为已经确定准确 Chat 和 Execution 的输入准备受限工作流工具。
	BindWorkflowTurn func(context.Context, models.Chat, string, *workinput.WorkflowReference) (WorkflowTurnBinding, error)
	// BindLocalWorkflowTurn 为本地交互回合绑定工作流目标及共享工具。
	BindLocalWorkflowTurn func(context.Context, models.Chat, string, *workinput.WorkflowReference, string) (WorkflowTurnBinding, error)
	// Events 提供已提交状态的有界观察。
	Events *events.Hub
	// Agent 是当前 Core 独占的短期执行能力注册表。
	Agent *capability.Registry
	// AgentEndpoint 是与桌面管理认证分离的本机地址。
	AgentEndpoint string
	// AgentBinary 是应用提供的 CLI 绝对路径。
	AgentBinary string
	// RuntimeDiscoveryBindings 提供只读 CLI 与模型查询。
	RuntimeDiscoveryBindings []capability.Binding
	// AgentBindings 按伙伴、目录与受信工作来源签发普通能力。
	AgentBindings func(models.Chat, string, []string, string, string) []capability.Binding
	// ConversationRuleBindings 按真实主体与执行配置签发本轮定时规则管理工具。
	ConversationRuleBindings func(context.Context, models.Chat, string, WorkOptions, string) []capability.Binding
	// AutomaticReportBinding 为冻结的自动运行提供发言工具。
	AutomaticReportBinding func(context.Context, models.Chat, string, string) (capability.Binding, error)
	// ResourceManagementBindings 根据当前伙伴签发技能和 MCP 管理能力，确认由宿主处理。
	ResourceManagementBindings func(models.Chat, string, func(context.Context, string) error) []capability.Binding
	// ValidateIntent 校验入口无关的领域接纳约束；为空时不增加额外限制。
	ValidateIntent func(context.Context, WorkIntent) error
	// AcquireTeamChatInput 保护团队成员直接输入，普通 Chat 通过不持锁。
	AcquireTeamChatInput func(context.Context, models.Chat, bool) (context.Context, func(), error)
	// CoreMemory 提供本地核心记忆读取；为空时跳过本轮上下文。
	CoreMemory func(context.Context, string) (memory.CoreSnapshot, error)
	// TeamMemoryBindings 根据 Chat、执行、团队和旧线程身份签发共享记忆能力。
	TeamMemoryBindings func(context.Context, models.Chat, string, string, string) (string, []capability.Binding, error)
	// Accounts 管理受管账号的使用租约和配置投射。
	Accounts *aiaccount.Service
	// Threads 管理原生回合，与 Chat 共用会话存储。
	Threads *agent.ThreadLifecycle
	// ResolveAccount 为所选配置根确认权威账号主体与认证代次。
	ResolveAccount func(context.Context, agent.AccountRequest, string) (agent.AccountRequest, error)
	// RuntimeSummaries 声明工作区指令文件与技能发现目录。
	RuntimeSummaries []agent.RuntimeSummary
	// Journal 读写 Chat 权威事实和可重建投影。
	Journal chatservice.Journal
	// WorkTickets 保存显式交办的业务责任并核验工作报告。
	WorkTickets *workticket.Service
	// ResolveDelegationTarget 将本地伙伴或团队身份约束到独立受管工作来源。
	ResolveDelegationTarget workticket.DelegationTargetResolver
	// ResolveEventRule 核对工单主体的真实事件规则及来源授权。
	ResolveEventRule WorkTicketEventRuleResolver
	// ReconcileSteeredMainInput 按来源和实际执行补齐已证实的公开追加。
	ReconcileSteeredMainInput func(context.Context, string, string) error
	// DormantChats 批量建立团队首发所需的独立空闲 Chat。
	DormantChats dormantChatCreator
	// Wakers 读取并验证伙伴。
	Wakers controllers.WakerController
	// OnboardingTransactions 提交建档资料和幂等回执。
	OnboardingTransactions controllers.TransactionController
	// OnboardingCommands 保存伙伴档案命令回执。
	OnboardingCommands capability.Store
	// OnboardingPublications 将档案保存的结果公开到伙伴主会话。
	OnboardingPublications MainConversationMessages
	// Profiles 读取执行上下文所需的伙伴文档。
	Profiles controllers.ProfileDocumentController
	// Projects 读取新 Chat 选择的项目及其有序目录。
	Projects controllers.ProjectController
	// Skills 读取伙伴当前启用技能。
	Skills controllers.SkillController
	// Connectors 读取伙伴启用声明并在冷获取解密实际交付的连接器。
	Connectors controllers.MCPConnectorController
	// PluginInstallations 提供共享声明驱动身份。
	PluginInstallations *plugininstallation.Service
	// PluginHostedOAuth 管理托管 MCP 账号的持久状态和请求时续期。
	PluginHostedOAuth hostedPluginOAuth
	// PluginOAuthRelay 提供随原生资源租约回收的回环连接。
	PluginOAuthRelay *oauthrelay.Relay
	// PluginContents 保护受管内容使用与延迟回收。
	PluginContents *plugins.ContentStore
	// Plugins 读取插件资源和安装。
	Plugins controllers.PluginController
	// PluginLauncher 提供保持 MCP 工作目录的 Core 程序。
	PluginLauncher string
	// RuntimeEnvironments 读取执行准备使用的 Runtime 探测快照。
	RuntimeEnvironments runtimeEnvironmentReader
	// SkillDataDirectory 是 NeuxBot 受管技能版本所在的应用数据目录。
	SkillDataDirectory string
	// StorageDirectory 是 Chat 与 Team 聚合目录共同使用的应用数据根目录。
	StorageDirectory string
}

// runtimeEnvironmentReader 是 Execution Core 读取执行环境快照的最小端口。
type runtimeEnvironmentReader interface {
	// Get 返回指定 Runtime 的持久化环境条目。
	Get(ctx context.Context, runtimeID string) (models.RuntimeEnvironment, error)
}

// dormantChatCreator 是 Execution Core 建立团队成员空闲 Chat 的最小端口。
type dormantChatCreator interface {
	// CreateDormantChats 批量建立只有 chat.created 首事件的独立 Chat。
	CreateDormantChats(ctx context.Context, chats []chatservice.DormantChat) ([]models.Chat, error)
	// DeleteProvisionalTeam 回滚尚未 ready 的 Team staging、日志和查询投影。
	DeleteProvisionalTeam(
		ctx context.Context,
		threadID string,
		provisioningID string,
		chatIDs []string,
	) error
}

// New 校验配置并创建尚未绑定进程生命周期的 Execution Core。
func New(config Config) (Core, error) {
	if _, ok := config.Journal.(chatservice.NativeJournal); !ok {
		return nil, status_error.BadRequest
	}
	if config.Threads == nil || config.ResolveAccount == nil {
		return nil, status_error.BadRequest
	}
	if config.Wakers == nil {
		return nil, status_error.BadRequest
	}
	if config.Profiles == nil {
		return nil, status_error.BadRequest
	}
	if config.Projects == nil {
		return nil, status_error.BadRequest
	}
	if config.RuntimeEnvironments == nil {
		return nil, status_error.BadRequest
	}
	storageDirectory := strings.TrimSpace(config.StorageDirectory)
	if storageDirectory == "" {
		return nil, status_error.BadRequest
	}
	storage, err := chatstorage.NewLayout(storageDirectory)
	if err != nil {
		return nil, err
	}
	systemSkillDirectory := ""
	if config.Agent != nil {
		systemSkillDirectory, err = builtinskills.SystemDirectory(strings.TrimSpace(config.SkillDataDirectory), config.AgentBinary)
		if err == nil {
			systemSkillDirectory, err = filepath.EvalSymlinks(systemSkillDirectory)
		}
		if err != nil {
			systemSkillDirectory = ""
			logx.Warnf("publish optional system skill: error=%v", err)
		}
	}
	if systemSkillDirectory != "" {
		if err := builtinskills.CleanupObsoleteSystemDirectories(systemSkillDirectory); err != nil {
			logx.Warnf("clean obsolete system skills: %v", err)
		}
		contextRoot := filepath.Join(filepath.Dir(filepath.Dir(systemSkillDirectory)), constants.AgentCLIContextDirectory)
		if err := config.Agent.CleanupRetiredConnections(contextRoot); err != nil {
			logx.Warnf("clean retired execution contexts: %v", err)
		}
	}
	registry := newExecutionRegistry()
	registry.recordWatchdogStop = func(chatID string, stop eventlog.WatchdogStopRequestedData) error {
		_, err := config.Journal.AppendExecutionFacts(context.Background(), chatID, []eventlog.AppendInput{{
			Type: constants.ChatEventTypeExecutionWatchdogStopRequested, MessageID: stop.ExecutionID, ExecutionID: stop.ExecutionID, Data: marshalData(stop),
		}})
		return err
	}
	elicitations := newElicitationCoordinator(config.Journal, config.Events)
	elicitations.pauseWatchdog = registry.pauseWatchdog
	return &service{
		agent:                      config.Agent,
		events:                     config.Events,
		agentEndpoint:              config.AgentEndpoint,
		systemSkillDirectory:       systemSkillDirectory,
		runtimeDiscoveryBindings:   config.RuntimeDiscoveryBindings,
		agentBindings:              config.AgentBindings,
		conversationRuleBindings:   config.ConversationRuleBindings,
		automaticReportBinding:     config.AutomaticReportBinding,
		resourceManagementBindings: config.ResourceManagementBindings,
		coreMemory:                 config.CoreMemory,
		teamMemoryBindings:         config.TeamMemoryBindings,
		validateIntent:             config.ValidateIntent,
		bindWorkflowTurn:           config.BindWorkflowTurn,
		bindLocalWorkflowTurn:      config.BindLocalWorkflowTurn,
		accounts:                   config.Accounts,
		workTickets:                config.WorkTickets,
		resolveDelegationTarget:    config.ResolveDelegationTarget,
		resolveEventRule:           config.ResolveEventRule,
		reconcileSteeredMainInput:  config.ReconcileSteeredMainInput,
		acquireTeamChatInput:       config.AcquireTeamChatInput,
		threads:                    config.Threads,
		resolveAccount:             config.ResolveAccount,
		runtimeSummaries:           slices.Clone(config.RuntimeSummaries),
		journal:                    config.Journal,
		dormantChats:               config.DormantChats,
		wakerController:            config.Wakers,
		profileController:          config.Profiles,
		onboardingTransactions:     config.OnboardingTransactions,
		onboardingCommands:         config.OnboardingCommands,
		onboardingPublications:     config.OnboardingPublications,
		projectController:          config.Projects,
		skillController:            config.Skills,
		pluginContents:             config.PluginContents,
		pluginInstallations:        config.PluginInstallations,
		pluginHostedOAuth:          config.PluginHostedOAuth,
		pluginOAuthRelay:           config.PluginOAuthRelay,
		pluginController:           config.Plugins, pluginLauncher: config.PluginLauncher,
		connectorController: config.Connectors,
		runtimeEnvironments: config.RuntimeEnvironments,
		skillDataDirectory:  strings.TrimSpace(config.SkillDataDirectory),
		storage:             storage,
		executions:          registry,
		createRequests:      newCreateRequestRegistry(),
		approvals:           newApprovalCoordinator(config.Journal),
		elicitations:        elicitations,
	}, nil
}

// Open 绑定后台执行生命周期并开始接纳 WorkIntent。
func (m *service) Open(ctx context.Context) error {
	if m == nil || m.journal == nil {
		return status_error.ChatServiceNotStarted
	}
	m.executions.start(ctx)
	return nil
}

// Close 取消全部 Runtime 执行并等待持久化收尾。
func (m *service) Close() {
	if m != nil && m.executions != nil {
		m.executions.close()
	}
}

// Cancel 取消指定 Chat 当前活跃的执行。
func (m *service) Cancel(chatID string) error {
	chatID = strings.TrimSpace(chatID)
	if chatID == "" {
		return status_error.BadRequest
	}
	m.executions.cancel(chatID)
	return nil
}

// CancelAndWait 取消指定 Chat 当前活跃执行并等待原生收尾。
func (m *service) CancelAndWait(ctx context.Context, chatID string) error {
	chatID = strings.TrimSpace(chatID)
	if chatID == "" {
		return status_error.BadRequest
	}
	return m.executions.cancelAndWait(ctx, chatID)
}

// StopNativeExecutions 在开始等待之前向整组活跃执行发出取消。
func (m *service) StopNativeExecutions(chatIDs []string) func(context.Context) error {
	_, pending := m.executions.stopNative(chatIDs)
	return func(ctx context.Context) error { return waitForExecutionSettlements(ctx, pending) }
}

// CancelExecution 只向指定执行发出取消，业务终态由原执行所有者提交。
func (m *service) CancelExecution(chatID, executionID string) {
	m.executions.cancelNativeExecution(chatID, executionID)
}

// CancelExecutionAndWait 原子匹配聊天与执行身份后取消，等待该次执行的持久收尾。
func (m *service) CancelExecutionAndWait(ctx context.Context, chatID, executionID string) error {
	chatID = strings.TrimSpace(chatID)
	executionID = strings.TrimSpace(executionID)
	if chatID == "" || executionID == "" {
		return status_error.BadRequest
	}
	return m.executions.cancelExecutionAndWait(ctx, chatID, executionID)
}

// CancelSubmissionAndWait 以原提交定位执行，后续执行不受旧请求影响。
func (m *service) CancelSubmissionAndWait(ctx context.Context, chatID, submissionID string) error {
	chatID = strings.TrimSpace(chatID)
	submissionID = strings.TrimSpace(submissionID)
	if chatID == "" || submissionID == "" || len(submissionID) > constants.InputSubmissionIDMaximumLength {
		return status_error.BadRequest
	}
	executionID := m.executions.stopSubmission(chatID, submissionID)
	if executionID == "" {
		// 原生回合可能已释放占位，关联工作流仍可运行。
		receipt, err := m.journal.ReadSubmission(ctx, chatID, submissionID)
		if util.HasStatusCode(err, status_error.ChatNotFound) {
			return nil
		}
		if err != nil || receipt == nil {
			return err
		}
		executionID = receipt.ID
	}
	return m.executions.cancelExecutionAndWait(ctx, chatID, executionID)
}

func (m *service) IsSubmissionStopped(chatID, submissionID string) bool {
	return m.executions.submissionStopped(chatID, submissionID)
}

func resolveWorkingDirectory(value string) (models.ProjectSource, error) {
	return projectsource.Resolve(value)
}

func defaultTitle(text string) string {
	normalized := strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	runes := []rune(normalized)
	if len(runes) <= constants.DefaultChatTitleMaxRunes {
		return normalized
	}
	return string(runes[:constants.DefaultChatTitleMaxRunes]) + "..."
}

func validateMessage(text string) error {
	if strings.TrimSpace(text) == "" || !utf8.ValidString(text) || len(text) > 1024*1024 {
		return status_error.BadRequest
	}
	return nil
}

func marshalData(value interface{}) json.RawMessage {
	data, err := eventlog.MarshalData(value)
	if err != nil {
		panic(err)
	}
	return data
}

func nowMillis() int64 {
	return time.Now().UnixMilli()
}
