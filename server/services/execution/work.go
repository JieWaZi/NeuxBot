package execution

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/builtinrolepreset"
	eventlog "github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/internal/workspace"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/shrewx/ginx/pkg/statuserror"
)

// userMessage 保存需要进入权威日志的一条用户消息。
type userMessage struct {
	// SteerExecutionID 是本次追加输入所接续的执行，不改变各轮真实生命周期。
	SteerExecutionID string `json:",omitempty"`

	// Actor 是产生输入的入口无关语义参与者。
	Actor string
	// Text 是消息正文。
	Text string
	// AttachmentOnly 表示正文是附件的界面提示。
	AttachmentOnly bool `json:",omitempty"`
	// CodeReferenceOnly 表示正文是代码引用的界面提示。
	CodeReferenceOnly bool `json:",omitempty"`
	// Attachments 是按用户选择顺序提交的本地文件路径。
	Attachments []AttachmentInput
	// SkillIDs 是用户在本轮消息中明确选择调用的技能标识。
	SkillIDs []string
	// PluginIDs 是本轮明确引用的稳定插件身份。
	PluginIDs []string
	// ConnectorIDs 是用户在本轮消息中明确选择使用的 MCP 连接器标识。
	ConnectorIDs []string
	// CodeReferences 是用户从工作范围内选择的有序整文件或代码片段引用。
	CodeReferences []CodeReferenceInput
	// Workflow 固定用户当前选择，发送幂等单独只使用用户提交的定义标识。
	Workflow *workinput.WorkflowReference `json:"-"`
}

// CodeReferenceInput 是跨入口共享的待校验内容引用。
type CodeReferenceInput = workinput.CodeReference

// AttachmentInput 是跨入口共享的待校验附件。
type AttachmentInput = workinput.Attachment

// runtimeSelection 保存一次 Execution 冻结的 Runtime 参数。
type runtimeSelection struct {
	// ConfigurationResolved 区分已冻结的合法空选择与尚待解析的用户默认选择。
	ConfigurationResolved bool
	// AccountID 是本次冻结的账号标识；空值使用智能体默认配置。
	AccountID string
	// RuntimeID 是本次执行选择的开放 Runtime 标识。
	RuntimeID string
	// Model 是本次执行选择的模型标识。
	Model string
	// Reasoning 是本次执行选择的推理强度。
	Reasoning string
	// Fast 是本轮可冻结的 Fast 选择。
	Fast *bool `json:"Fast,omitempty"`
	// ContextWindow 是本轮冻结的原生窗口档位。
	ContextWindow string `json:"ContextWindow,omitempty"`
	// PermissionLevel 是本次执行冻结的跨 Runtime 产品权限等级。
	PermissionLevel agent.PermissionLevel
	// WorkspaceReadOnly 表示 Runtime 只能读取工作区，不能请求或执行文件修改。
	WorkspaceReadOnly bool
	// SessionPolicy 决定本次是续接还是强制新建 Runtime Session。
	SessionPolicy constants.RuntimeSessionPolicy
	// HistorySourceChatID 将接力限制在确实更换智能体或账号的原工作来源。
	HistorySourceChatID string
	// HistoryTurns 是新原生会话携带的最近完整对话轮数。
	HistoryTurns int
	// HistoryMode 决定新会话使用近期对话还是隐藏交接内容。
	HistoryMode constants.HistoryMode
	// SummaryModel 是旧会话生成交接内容时使用的模型。
	SummaryModel string
	// SummaryReasoning 是旧会话生成交接内容时使用的推理强度。
	SummaryReasoning string
}

// pendingChat 保存新 Chat 尚未提交的身份和工作范围。
type pendingChat struct {
	// chatMode 是首次接纳后固定的会话模式。
	chatMode string
	// profileOptimization 表示该 Chat 的永久用途是修订伙伴档案。
	profileOptimization bool
	// hiddenFromWakerHistory 表示该 Chat 的历史由上层产品入口负责展示。
	hiddenFromWakerHistory bool
	// wakerID 是普通 Chat 永久绑定的伙伴，原生会话留空。
	wakerID string
	// teamID 是新普通 Chat 的团队归属，个人与原生会话留空。
	teamID string
	// projectID 是选择的项目标识，临时文件夹 Chat 为空。
	projectID string
	// projectScope 是主会话选源时已读取的授权目录，普通首发在解析工作区时读取。
	projectScope *MainProjectScope
	// workingDirectory 是选择的临时文件夹，项目 Chat 为空。
	workingDirectory string
	// executionWorkspaceDirectory 是宿主领域拥有的隔离执行目录，普通聊天为空。
	executionWorkspaceDirectory string
	// additionalWorkingDirectories 是宿主入口冻结的附加受管目录，不接受智能体参数扩展。
	additionalWorkingDirectories []string
}

// pendingMessage 保存尚未被 Runtime 接受、尚未进入权威日志的输入。
type pendingMessage struct {
	// origin 携带已有 Chat 的永久创建事实，活跃执行状态在占位后读取。
	origin *eventlog.ChatCreatedData
	// createdSource 是本轮首次物化的主会话来源，供启动直接使用。
	createdSource *messageChat
	// partner 在组装工具时引用本轮已加载的资料，不随用户输入持久化。
	partner *models.Waker
	// teamMemoryThreadID 取自已加载的 Chat 归属，用于定位旧团队线程的共享记忆。
	teamMemoryThreadID string
	// requestedAt 是服务端收到本轮输入的时间，计入资源准备和原生会话初始化耗时。
	requestedAt int64
	// automaticRunID 固定服务端编排来源，恢复和重试保持原调用链。
	automaticRunID string
	// submissionID 是耐久入口可选的续发请求身份。
	submissionID string
	// submissionHash 是接纳前冻结的规范化请求摘要。
	submissionHash string
	// executionID 是持久编排预留的可选执行标识；普通入口为空。
	executionID string
	// userMessageID 是宿主预留的耐久输入标识；普通入口由执行分配。
	userMessageID string
	// clientRequestID 是新建 Chat 首次发送时由客户端稳定复用的幂等标识。
	clientRequestID string
	// clientRequestHash 是规范化首发业务内容的摘要。
	clientRequestHash string
	// createChatID 是由首次发送标识和伙伴范围稳定派生的普通 Chat 标识。
	createChatID string
	// chatID 是续接已有对话时的标识，创建时为空。
	chatID string
	// replyToMessageID 是客户端选中的同一 Chat 消息身份。
	replyToMessageID string
	// ticket 是用户明确选择的工单动作和调用入口核对的公开归属。
	ticket WorkTicketInput
	// watchdogTicket 核对本轮工单尝试仍拥有执行授权。
	watchdogTicket *workTicketTurn
	// teamReplyThreadID 固定负责人队列回复所属的团队对话。
	teamReplyThreadID string
	// replyTarget 保存已核验的公开引用和本轮模型摘录。
	replyTarget *chatservice.ReplyTarget
	// create 是创建新对话时需要锁定的身份和工作范围。
	create *pendingChat
	// message 是本轮用户输入。
	message userMessage
	// messagePlugins 仅附加到公开用户消息，不参与当前执行的插件选择。
	messagePlugins []plugins.Snapshot
	// entryPoint 保存宿主提供的接纳入口。
	entryPoint string
	// runtime 是本轮 Runtime 选择。
	runtime runtimeSelection
	// parentExecutionID 是编排产生的可选父执行标识。
	parentExecutionID string
	// admission 决定首批事实在 Runtime 调度前还是接受后提交。
	admission constants.ExecutionAdmission
	// admissionBoundary 是调用方针对原输入的可选接纳边界。
	admissionBoundary AdmissionBoundary
	// beforeQueuedNativeCommit 在工作授权已经完成后，为耐久队列记录即将提交原生批次。
	beforeQueuedNativeCommit func(context.Context) error
	// mainConversationSteering 允许这个公开默认会话回合接收原生引导。
	mainConversationSteering bool
	// toolCapabilities 保存上层入口为本次执行签发的短期内部能力。
	toolCapabilities []ToolCapability
	// workflowCreationSessionID 是创作页提供的工作流目标和记录归属。
	workflowCreationSessionID string
	// localWorkflowTools 表示本轮使用共享本地工作流工具和连接凭据。
	localWorkflowTools bool
	// workflowBinding 保存接纳时解析的工具和使用规则，由实际签发的 host grant 交付。
	workflowBinding WorkflowTurnBinding
	// allowedAgentDomains 冻结默认软件能力的领域白名单。
	allowedAgentDomains *[]string
	// allowedConnectorIDs 是入口冻结的 MCP 白名单，nil 与空列表具有不同业务含义。
	allowedConnectorIDs *[]string
	// imReplyLinkID 是本轮工作冻结的原 IM 会话标识。
	imReplyLinkID string
	// contextInstructions 是本轮动态业务上下文，不参与原生会话资源指纹。
	contextInstructions []agent.Instruction
	// supplementalInstructions 是稳定的业务角色与成员上下文。
	supplementalInstructions []agent.Instruction
	// historyMessageIDsToOmit 是已包含在本次输入中的权威消息标识。
	historyMessageIDsToOmit []string
}

// normalizePendingMessage 清理标识和选择字段，并复制调用方持有的可变切片。
func normalizePendingMessage(input pendingMessage) pendingMessage {
	input.executionID = strings.TrimSpace(input.executionID)
	input.userMessageID = strings.TrimSpace(input.userMessageID)
	input.clientRequestID = strings.TrimSpace(input.clientRequestID)
	input.chatID = strings.TrimSpace(input.chatID)
	input.parentExecutionID = strings.TrimSpace(input.parentExecutionID)
	input.message.Actor = strings.TrimSpace(input.message.Actor)
	if strings.TrimSpace(input.message.Text) == "" {
		input.message.Text = ""
	}
	if input.message.Workflow != nil {
		workflow := *input.message.Workflow
		workflow.ID = strings.TrimSpace(workflow.ID)
		input.message.Workflow = &workflow
	}
	input.message.Attachments = append([]AttachmentInput(nil), input.message.Attachments...)
	input.toolCapabilities = cloneToolCapabilities(input.toolCapabilities)
	input.messagePlugins = slices.Clone(input.messagePlugins)
	input.allowedAgentDomains = cloneConnectorAllowlist(input.allowedAgentDomains)
	input.allowedConnectorIDs = cloneConnectorAllowlist(input.allowedConnectorIDs)
	input.historyMessageIDsToOmit = append([]string(nil), input.historyMessageIDsToOmit...)
	input.supplementalInstructions = append(
		[]agent.Instruction(nil),
		input.supplementalInstructions...,
	)
	input.message.PluginIDs = append([]string(nil), input.message.PluginIDs...)
	for index := range input.message.PluginIDs {
		input.message.PluginIDs[index] = strings.TrimSpace(input.message.PluginIDs[index])
	}
	input.message.SkillIDs = append([]string(nil), input.message.SkillIDs...)
	input.message.ConnectorIDs = append([]string(nil), input.message.ConnectorIDs...)
	input.message.CodeReferences = append([]CodeReferenceInput(nil), input.message.CodeReferences...)
	for index := range input.message.CodeReferences {
		input.message.CodeReferences[index].Path = strings.TrimSpace(input.message.CodeReferences[index].Path)
	}
	for index := range input.message.SkillIDs {
		input.message.SkillIDs[index] = strings.TrimSpace(input.message.SkillIDs[index])
	}
	for index := range input.message.ConnectorIDs {
		input.message.ConnectorIDs[index] = strings.TrimSpace(
			input.message.ConnectorIDs[index],
		)
	}
	for index := range input.message.Attachments {
		input.message.Attachments[index].SourcePath = strings.TrimSpace(
			input.message.Attachments[index].SourcePath,
		)
	}
	for index := range input.toolCapabilities {
		input.toolCapabilities[index].ID = strings.TrimSpace(input.toolCapabilities[index].ID)
		input.toolCapabilities[index].Name = strings.TrimSpace(input.toolCapabilities[index].Name)
	}

	for index := range input.supplementalInstructions {
		input.supplementalInstructions[index].Name = strings.TrimSpace(
			input.supplementalInstructions[index].Name,
		)
		input.supplementalInstructions[index].Content = strings.TrimSpace(
			input.supplementalInstructions[index].Content,
		)
	}
	input.runtime.AccountID = strings.TrimSpace(input.runtime.AccountID)
	input.runtime.RuntimeID = strings.TrimSpace(input.runtime.RuntimeID)
	input.runtime.Model = strings.TrimSpace(input.runtime.Model)
	input.runtime.Reasoning = strings.TrimSpace(input.runtime.Reasoning)
	input.runtime.ContextWindow = strings.TrimSpace(input.runtime.ContextWindow)
	input.runtime.SummaryModel = strings.TrimSpace(input.runtime.SummaryModel)
	input.runtime.SummaryReasoning = strings.TrimSpace(input.runtime.SummaryReasoning)
	input.runtime.HistoryMode = constants.HistoryMode(strings.TrimSpace(string(input.runtime.HistoryMode)))
	input.runtime.SessionPolicy = constants.RuntimeSessionPolicy(
		strings.TrimSpace(string(input.runtime.SessionPolicy)),
	)
	if input.create == nil {
		return input
	}
	create := *input.create
	create.wakerID = strings.TrimSpace(create.wakerID)
	create.projectID = strings.TrimSpace(create.projectID)
	create.workingDirectory = strings.TrimSpace(create.workingDirectory)
	create.additionalWorkingDirectories = append([]string(nil), create.additionalWorkingDirectories...)
	for index := range create.additionalWorkingDirectories {
		create.additionalWorkingDirectories[index] = strings.TrimSpace(create.additionalWorkingDirectories[index])
	}
	input.create = &create
	return input
}

func validCodeReferences(references []CodeReferenceInput) bool {
	for _, reference := range references {
		if reference.Path == "" {
			return false
		}
		if reference.StartLine == 0 && reference.EndLine == 0 && reference.Content == "" {
			if !filepath.IsAbs(reference.Path) {
				return false
			}
			continue
		}
		cleanPath := filepath.Clean(reference.Path)
		escapesWorkingDirectory := !filepath.IsAbs(reference.Path) &&
			(cleanPath == ".." || strings.HasPrefix(cleanPath, ".."+string(filepath.Separator)))
		invalidSelection := reference.StartLine < 1 ||
			reference.EndLine < reference.StartLine || reference.Content == ""
		if escapesWorkingDirectory || invalidSelection {
			return false
		}
	}
	return true
}

// startMessage 在 Start 持有的接纳锁内完成查重、占位、准备和交接。
// 提交前由本函数回滚附件与占位，启动后由原生执行负责结算和释放。
func (m *service) startMessage(
	ctx context.Context,
	request pendingMessage,
	claimAttachments func([]AttachmentInput) (func(bool), error),
	releaseTeamAdmission func(),
) (_ AcceptedExecution, resultErr error) {
	// 1. 解析回复范围。普通新建以首发请求键生成 Chat 身份，并在同一个创建占位内查重。
	if err := m.resolveMessageReply(ctx, &request); err != nil {
		return AcceptedExecution{}, err
	}
	if request.create != nil {
		identity, err := requestidempotency.New(request.clientRequestID, createRequestContent(request))
		if err != nil {
			return AcceptedExecution{}, err
		}
		request.clientRequestID, request.clientRequestHash = identity.ID, identity.Hash
		request.createChatID = FirstSendChatID(identity, request.create.chatMode, request.create.wakerID)
		release, err := chatstorage.AcquireReferences(m.storage.Root(), request.createChatID)
		if err != nil {
			return AcceptedExecution{}, err
		}
		defer release()
		// 首发没有既有 Chat 锁。先抢创建资格，再读取一次日志，未抢到也能取走已提交回执。
		reserved := m.createRequests != nil && m.createRequests.reserve(request.createChatID)
		if reserved {
			defer m.createRequests.release(request.createChatID)
		}
		if replay, found, err := m.replayCreateRequest(ctx, request.createChatID, identity); err != nil || found {
			if err == nil {
				err = m.confirmTicketReplay(ctx, request, replay.Execution)
			}
			return replay, err
		}
		if !reserved {
			return AcceptedExecution{}, status_error.CreateRequestInProgress
		}
	}
	var files *preparedMessageFiles
	if claimAttachments != nil {
		// 接纳前核对原上传引用；已提交的请求无需再持有暂存字节。
		releaseAttachments, err := claimAttachments(request.message.Attachments)
		if err != nil {
			return AcceptedExecution{}, err
		}
		defer func() { releaseAttachments(files != nil && files.committed) }()
	}

	// 2. 将团队输入保护交给可取消的执行占位，耗时的文件和原生准备不再占用团队锁。
	chatID := cmp.Or(request.chatID, request.createChatID)
	submissionID := cmp.Or(request.submissionID, request.clientRequestID)
	executionID, userMessageID := request.messageIDs(chatID, submissionID)
	executionContext, err := m.executions.reserve(ctx, chatID, executionID, submissionID)
	if err != nil {
		return AcceptedExecution{}, err
	}
	ctx, cancelPreparation := context.WithCancel(ctx)
	stopPreparation := context.AfterFunc(executionContext, cancelPreparation)
	defer func() {
		stopPreparation()
		cancelPreparation()
	}()
	releaseReservation := true
	defer func() {
		if releaseReservation {
			m.executions.release(chatID, executionID)
		}
	}()
	defer func() {
		if executionContext.Err() != nil && submissionID != "" &&
			(errors.Is(resultErr, context.Canceled) || errors.Is(resultErr, status_error.DatabaseOperationCancelled)) &&
			m.executions.submissionStopped(chatID, submissionID) {
			resultErr = status_error.OperationCanceled
		}
	}()
	// 团队停止通过同一操作门看到这次占位。配置读取和原生准备由执行自身负责取消。
	releaseTeamAdmission()

	// 3. 读本轮环境和权威 Chat，确认工作目录与旧执行状态后再绑定工作流、配置和工单。
	runtimeEnvironment, err := m.messageEnvironment(ctx, request)
	if err != nil {
		return AcceptedExecution{}, err
	}
	// 创建私有 cwd 早于附件准备。仍持有首发资格时一并回滚，避免重试误删成功会话的文件。
	if request.create != nil {
		defer func() {
			if files == nil || !files.committed {
				if err := m.storage.RemoveEmptyChatAggregate(chatID); err != nil {
					logx.Errorf("rollback empty chat aggregate failed: chat_id=%s error=%v", chatID, err)
				}
			}
		}()
	}
	state, err := m.prepareMessageChat(ctx, executionContext, request, chatID, executionID)
	request.origin, request.createdSource = nil, nil
	if err != nil {
		return AcceptedExecution{}, err
	}
	if err := m.bindMessageWorkflow(ctx, &state, &request, executionID); err != nil {
		return AcceptedExecution{}, err
	}
	if err := m.resolveMessageRuntime(ctx, state, &request, runtimeEnvironment); err != nil {
		return AcceptedExecution{}, err
	}
	execution := newExecutionIndex(state, request, executionID, userMessageID)
	if err := m.bindWorkTicket(ctx, state, &request, execution); err != nil {
		return AcceptedExecution{}, err
	}

	// 4. 文件、工具和原生线程都准备成功后才允许提交。工单与日志使用同一份执行身份。
	files, err = m.prepareMessageFiles(
		ctx,
		state,
		userMessageID,
		request.message.Attachments,
		request.message.CodeReferences,
		request.runtime.RuntimeID,
		runtimeEnvironment.Detection,
	)
	if err != nil {
		return AcceptedExecution{}, err
	}
	defer files.rollback()

	return m.startNativeExecution(ctx, executionContext, state, request, execution, files, runtimeEnvironment, &releaseReservation)
}

// identifySubmission 必须在改写附件路径、绑定工作流、继承模型之前计算重放摘要。
func (request *pendingMessage) identifySubmission() error {
	if !validCodeReferences(request.message.CodeReferences) ||
		(request.message.CodeReferenceOnly && len(request.message.CodeReferences) == 0) {
		return status_error.BadRequest
	}
	if request.submissionID != "" {
		identity, err := request.submissionIdentity()
		if err != nil {
			return err
		}
		request.submissionID, request.submissionHash = identity.ID, identity.Hash
	}
	return nil
}

// validateMessageInput 只验证尚未接纳的消息，每种入口在此确定能否领取暂存上传。
func (request pendingMessage) validateMessageInput(claimAttachments bool) error {
	isNew := request.chatID == ""
	// 续发只有工作台和获授权的来源入口可以在查重后领取上传。
	canClaim := isNew || request.entryPoint == WorkbenchEntryPoint || request.entryPoint == MainConversationSourceEntryPoint
	if isNew != (request.create != nil) ||
		isNew != (request.clientRequestID != "") ||
		(claimAttachments && !canClaim) ||
		request.message.Actor == "" ||
		(validateMessage(request.message.Text) != nil && (request.message.Text != "" || request.message.Workflow == nil)) ||
		request.runtime.RuntimeID == "" ||
		!constants.SelectablePermissionLevel(request.runtime.PermissionLevel) ||
		(request.runtime.SessionPolicy != constants.RuntimeSessionPolicyContinue &&
			request.runtime.SessionPolicy != constants.RuntimeSessionPolicyNew) ||
		request.runtime.HistoryTurns < 0 ||
		request.runtime.HistoryTurns > constants.RuntimeHistoryMaximumTurns ||
		(request.runtime.HistoryMode != "" && request.runtime.HistoryMode != constants.HistoryModeRecent && request.runtime.HistoryMode != constants.HistoryModeSummary) ||
		(request.runtime.HistoryMode == constants.HistoryModeSummary && request.runtime.SessionPolicy != constants.RuntimeSessionPolicyNew) {
		return status_error.BadRequest
	}
	for _, capability := range request.toolCapabilities {
		if capability.ID == "" || capability.Name == "" || len(capability.Bindings) == 0 {
			return status_error.BadRequest
		}
	}
	return nil
}

// resolveMessageReply 由被引用的事实确定工单归属，再读取该范围内允许提供给模型的摘录。
func (m *service) resolveMessageReply(ctx context.Context, request *pendingMessage) error {
	if err := m.resolveWorkTicketReference(ctx, request); err != nil {
		return err
	}
	if request.replyToMessageID != "" {
		var target chatservice.ReplyTarget
		var err error
		if request.ticket.Reference.Ticket.ID != "" {
			target, err = m.journal.ReadWorkTicketReplyTarget(ctx, request.chatID, request.replyToMessageID, request.entryPoint == MainConversationSourceEntryPoint)
		} else if request.entryPoint == MainConversationSourceEntryPoint {
			target, err = m.journal.ReadSourceReplyTarget(ctx, request.chatID, request.replyToMessageID)
		} else if request.teamReplyThreadID == "" {
			target, err = m.journal.ReadReplyTarget(ctx, request.chatID, request.replyToMessageID)
		} else {
			target, err = m.journal.ReadTeamReplyTarget(ctx, request.teamReplyThreadID, request.chatID, request.replyToMessageID)
		}
		if err != nil {
			return err
		}
		request.replyTarget = &target
	}
	return nil
}

// messageIDs 优先采用宿主预留身份。工单在跨存储重试时需要按请求恢复同一对标识。
func (request pendingMessage) messageIDs(chatID, submissionID string) (string, string) {
	executionID, userMessageID := request.executionID, request.userMessageID
	if request.ticket.Start || request.ticket.Reference.Ticket.ID != "" {
		identity := requestidempotency.Identity{ID: submissionID}
		if executionID == "" {
			executionID = identity.ResourceID("work-ticket-execution", chatID)
		}
		if userMessageID == "" {
			userMessageID = identity.ResourceID("work-ticket-input", chatID)
		}
	} else {
		if executionID == "" {
			executionID = util.New()
		}
		if userMessageID == "" {
			userMessageID = util.New()
		}
	}
	return executionID, userMessageID
}

// prepareMessageChat 在上一轮文件快照结束后加载权威历史，登记工作树并核对当前会话是否能接收新输入。
func (m *service) prepareMessageChat(ctx, executionContext context.Context, request pendingMessage, chatID, executionID string) (messageChat, error) {
	if err := m.executions.waitForFileSnapshots(ctx, executionContext, chatID, executionID); err != nil {
		return messageChat{}, status_error.OperationCanceled
	}
	// 预留来源已完成物化，已有会话只补全执行上下文，普通首发在这里创建工作区。
	var state messageChat
	var err error
	switch {
	case request.createdSource != nil:
		state = *request.createdSource
	case request.origin != nil:
		state, err = m.existingMessageChat(ctx, chatID, request.origin)
	default:
		state, err = m.newMessageChat(ctx, request, executionID)
	}
	if err != nil {
		return messageChat{}, err
	}
	roots := append([]string{state.workspaceDirectory}, state.chat.AdditionalWorkingDirectories...)
	if err := m.executions.registerExecutionWorktree(ctx, state.chat.ID, executionID, roots); err != nil {
		return messageChat{}, err
	}
	if state.chat.ChatMode == constants.ChatModeCLI {
		if len(state.chat.AdditionalWorkingDirectories) == 0 && state.isNew {
			if err := workspace.EnsureCLIWorkspace(state.workspaceDirectory, state.chat.ID); err != nil {
				return messageChat{}, err
			}
		}
	} else if state.isNew {
		if err := ensureInitialExecutionWorkspace(state.workspaceDirectory, state.chat.ID, state.chat.WakerID, request.create.executionWorkspaceDirectory != ""); err != nil {
			return messageChat{}, status_error.ChatDirectoryOwnershipInvalid
		}
	}
	// 相交的切换结束后再核验原授权路径，避免使用切换中的工作树快照。
	state, err = availableMessageWorkspace(state, request.message.CodeReferences)
	if err != nil {
		return messageChat{}, err
	}
	onboarding := request.message.Actor == constants.WakerOnboardingActor
	if !state.isNew && (onboarding || (state.chat.HiddenFromWakerHistory && state.chat.ID == requestidempotency.WakerOnboardingChatID(state.chat.WakerID))) {
		if onboarding && (state.chat.HiddenFromWakerHistory && request.entryPoint != MainConversationEntryPoint ||
			!state.chat.HiddenFromWakerHistory && state.chat.ID != requestidempotency.WakerOnboardingChatID(state.chat.WakerID)) {
			return messageChat{}, status_error.AgentContextUnauthorized
		}
		waker := state.partner
		pending := waker != nil && waker.OnboardingStatus == constants.WakerOnboardingStatusPending && waker.OnboardingChatID == state.chat.ID
		if !onboarding && pending {
			return messageChat{}, status_error.WakerOnboardingIncomplete
		}
		if onboarding && (!pending || state.chat.ActiveExecutionID != "" || (!state.chat.HiddenFromWakerHistory && state.chat.LastEndedExecutionID == "") ||
			state.chat.LastEndedExecutionID != request.parentExecutionID) {
			return messageChat{}, status_error.WakerOnboardingStateChanged
		}
	}
	// 已有对话的活跃事实来自权威 JSONL；SQLite 只保存可重建查询投影，不能反向阻断新执行。
	if !state.isNew && state.chat.ActiveExecutionID != "" {
		// 已持有本次入口占位，旧活跃执行要么正在启动恢复，要么其日志需要隔离。
		if pendingExecutionRecovery(m.journal, state.chat.ID, state.chat.ActiveExecutionID) {
			return messageChat{}, status_error.CreateRequestInProgress
		}
		return messageChat{}, status_error.ChatLogError
	}
	return state, nil
}

// bindMessageWorkflow 只有用户发起的工作回合可消费工作流。协调、自动与 IM 回合不隐式领取创作权限。
func (m *service) bindMessageWorkflow(ctx context.Context, state *messageChat, request *pendingMessage, executionID string) error {
	if state.chat.ChatMode == constants.ChatModeCLI || request.mainConversationCoordinator() || request.message.Actor != string(constants.ChannelMessageActorUser) || request.imReplyLinkID != "" {
		if request.message.Workflow != nil {
			return status_error.WorkflowCapabilityUnsupported
		}
		return nil
	}
	var binding WorkflowTurnBinding
	var err error
	mainAuthoring := (request.entryPoint == MainConversationEntryPoint || request.entryPoint == MainConversationSourceEntryPoint) &&
		request.allowsAgentDomain("workflow")
	if m.bindLocalWorkflowTurn != nil && request.automaticRunID == "" &&
		(!state.chat.HiddenFromWakerHistory || request.workflowCreationSessionID != "" || mainAuthoring) {
		binding, err = m.bindLocalWorkflowTurn(ctx, state.chat, executionID, request.message.Workflow, request.workflowCreationSessionID)
		request.localWorkflowTools = binding.Capability != nil
	} else if m.bindWorkflowTurn != nil {
		binding, err = m.bindWorkflowTurn(ctx, state.chat, executionID, request.message.Workflow)
	} else if request.message.Workflow != nil {
		err = status_error.WorkflowCapabilityUnsupported
	}
	if err != nil {
		return err
	}
	request.message.Workflow = binding.Reference
	if state.isNew && request.message.Text == "" && binding.Reference != nil {
		state.chat.Title = defaultTitle(binding.Reference.Name)
	}
	request.workflowBinding = binding
	if binding.AuthoringDefinitionID != "" {
		request.supplementalInstructions = append(request.supplementalInstructions, agent.Instruction{Name: "Workflow authoring definition", Content: binding.AuthoringDefinitionID})
	}
	if binding.Reference != nil {
		encoded, _ := json.Marshal(binding.Reference)
		request.contextInstructions = append(request.contextInstructions, agent.Instruction{Name: "Workflow target", Content: string(encoded)})
	}
	return nil
}

// createRequestContent 返回普通 Chat 首发幂等摘要覆盖的全部规范化业务输入。
func createRequestContent(request pendingMessage) []interface{} {
	content := []interface{}{
		request.executionID,
		request.create.wakerID,
		request.create.projectID,
		request.create.workingDirectory,
		request.create.executionWorkspaceDirectory,
		request.create.hiddenFromWakerHistory,
		request.message.Actor,
		strings.TrimSpace(request.message.Text),
		request.message.Attachments,
		request.message.SkillIDs,
		request.message.ConnectorIDs,
		request.message.PluginIDs,
		request.message.CodeReferences,
		request.runtime.ConfigurationResolved,
		request.runtime.AccountID,
		request.runtime.RuntimeID,
		request.runtime.Model,
		request.runtime.Reasoning,
		request.runtime.PermissionLevel,
		request.runtime.WorkspaceReadOnly,
		request.runtime.SessionPolicy,
		request.runtime.HistoryTurns,
		request.runtime.HistoryMode,
		request.runtime.SummaryModel,
		request.runtime.SummaryReasoning,
		request.parentExecutionID,
		request.admission,
		stableToolCapabilities(request.toolCapabilities),
		request.supplementalInstructions,
		request.contextInstructions,
		request.allowedAgentDomains,
	}
	if request.create.chatMode != "" {
		content = append(content, map[string]string{"chatMode": request.create.chatMode})
	}
	if request.create.profileOptimization {
		content = append(content, map[string]bool{"profileOptimization": true})
	}
	if request.create.teamID != "" {
		content = append(content, map[string]string{"teamId": request.create.teamID})
	}
	if request.ticket.Start {
		content = append(content, map[string]bool{"startWork": true})
	}
	if request.message.AttachmentOnly {
		content = append(content, map[string]bool{"attachmentOnly": true})
	}
	if request.message.CodeReferenceOnly {
		content = append(content, map[string]bool{"codeReferenceOnly": true})
	}
	if request.runtime.Fast != nil {
		content = append(content, map[string]any{"fast": *request.runtime.Fast})
	}
	if request.message.Workflow != nil {
		content = append(content, map[string]string{"workflowId": request.message.Workflow.ID})
	}
	if request.runtime.ContextWindow != "" {
		content = append(content, map[string]any{"contextWindow": request.runtime.ContextWindow})
	}
	if request.automaticRunID != "" {
		content = append(content, map[string]any{"automaticRunId": request.automaticRunID})
	}
	if len(request.messagePlugins) != 0 {
		content = append(content, request.messagePlugins)
	}
	if request.allowedConnectorIDs != nil {
		content = append(content, map[string]any{"allowedConnectorIds": *request.allowedConnectorIDs})
	}
	if len(request.create.additionalWorkingDirectories) > 0 {
		content = append(content, map[string]any{"additionalWorkingDirectories": request.create.additionalWorkingDirectories})
	}
	if request.imReplyLinkID != "" {
		content = append(content, map[string]string{"imReplyLinkId": request.imReplyLinkID})
	}
	return content
}

func cloneConnectorAllowlist(input *[]string) *[]string {
	if input == nil {
		return nil
	}
	copy := append([]string{}, (*input)...)
	return &copy
}

// submissionIdentity 用领取附件前的原始引用、选项和权限识别同一次提交。
// 字段顺序属于历史回执契约。正文只在计算摘要时去掉两端空白。
func (request *pendingMessage) submissionIdentity() (requestidempotency.Identity, error) {
	identityMessage := request.message
	identityMessage.Text = strings.TrimSpace(identityMessage.Text)
	content := []any{
		request.chatID, identityMessage, request.runtime, request.parentExecutionID, request.admission,
		stableToolCapabilities(request.toolCapabilities), request.supplementalInstructions, request.contextInstructions,
		request.allowedConnectorIDs, request.allowedAgentDomains,
	}
	if request.entryPoint == MainConversationSourceEntryPoint {
		content = append(content, request.entryPoint)
	}
	if request.message.Workflow != nil {
		content = append(content, map[string]string{"workflowId": request.message.Workflow.ID})
	}
	if request.imReplyLinkID != "" {
		content = append(content, map[string]string{"imReplyLinkId": request.imReplyLinkID})
	}
	if request.replyToMessageID != "" {
		content = append(content, map[string]string{"replyToMessageId": request.replyToMessageID})
	}
	if request.ticket.Start {
		content = append(content, map[string]bool{"startWork": true})
	}
	if len(request.messagePlugins) != 0 {
		content = append(content, request.messagePlugins)
	}
	return requestidempotency.NewSubmission(request.submissionID, content)
}

// replaySubmission 只处理已有 Chat 的续发。首发通过建聊请求定位对应的执行。
func (m *service) replaySubmission(ctx context.Context, request *pendingMessage) (AcceptedExecution, bool, error) {
	if request.chatID == "" || request.submissionID == "" {
		return AcceptedExecution{}, false, nil
	}
	receipt, err := m.journal.ReadSubmission(ctx, request.chatID, request.submissionID)
	if err != nil || receipt == nil {
		return AcceptedExecution{}, false, err
	}
	identity := requestidempotency.Identity{ID: request.submissionID, Hash: request.submissionHash}
	if err := identity.ValidateReplay(receipt.SubmissionID, receipt.SubmissionHash, true); err != nil {
		return AcceptedExecution{}, false, err
	}
	if err := m.confirmTicketReplay(ctx, *request, *receipt); err != nil {
		return AcceptedExecution{}, false, err
	}
	chat, err := m.journal.LoadExecutionChat(ctx, request.chatID)
	if err != nil {
		return AcceptedExecution{}, false, err
	}
	return AcceptedExecution{Chat: chat, Execution: *receipt, Replayed: true}, true, nil
}

// stableToolCapabilities 只把稳定能力身份与排序后的操作集合纳入接纳摘要。
func stableToolCapabilities(input []ToolCapability) []map[string]any {
	result := make([]map[string]any, 0, len(input))
	for _, capability := range input {
		operations := make([]string, 0, len(capability.Bindings))
		for _, binding := range capability.Bindings {
			operations = append(operations, binding.Operation)
		}
		slices.Sort(operations)
		result = append(result, map[string]any{"id": capability.ID, "name": capability.Name, "operations": operations})
	}
	return result
}

// replayCreateRequest 从确定的 Chat JSONL 返回同键同内容的首次执行结果。
func (m *service) replayCreateRequest(
	ctx context.Context,
	chatID string,
	identity requestidempotency.Identity,
) (AcceptedExecution, bool, error) {
	detail, err := m.journal.ReadInitialExecution(ctx, chatID)
	if err != nil {
		var commonErr statuserror.CommonError
		if errors.As(err, &commonErr) && commonErr.Code() == status_error.ChatNotFound.Code() {
			return AcceptedExecution{}, false, nil
		}
		return AcceptedExecution{}, false, err
	}
	ready := detail.InitialExecution != nil && detail.InitialExecution.ID != ""
	if err := identity.ValidateReplay(
		detail.CreateRequestID,
		detail.CreateRequestHash,
		ready,
	); err != nil {
		return AcceptedExecution{}, true, err
	}
	if detail.Chat.ID != chatID {
		return AcceptedExecution{}, true, status_error.ChatLogCorrupted
	}
	return AcceptedExecution{
		Chat:      detail.Chat,
		Execution: *detail.InitialExecution,
		Replayed:  true,
	}, true, nil
}

// messageChat 保存一次消息发送所需的对话权威状态。
type messageChat struct {
	// partner 是本轮唯一的伙伴资料，建档、记忆和工具使用同一份配置。
	partner *models.Waker
	// isNew 表示本次提交同时创建 Chat。
	isNew bool
	// profileOptimization 来自 Chat 的权威创建事实。
	profileOptimization bool
	// chat 是新建或从权威日志恢复的对话状态。
	chat models.Chat
	// lastExecutionID 是最近助手执行或继承消息的原续接游标。
	lastExecutionID string
	// workspaceDirectory 是本次执行的真实 cwd，原生会话可直接使用项目默认目录。
	workspaceDirectory string
	// additionalDirectories 是本轮仍可用的授权目录子集，不改写 Chat 保存的授权上限。
	additionalDirectories []string
	// projectLinks 只保存真实项目来源及展示标签，不对应磁盘链接。
	projectLinks []workspace.ProjectLink
	// unavailableLinks 保存原生会话本轮需要撤销的旧项目入口。
	unavailableLinks []workspace.ProjectLink
	// creationScope 供首次工单沿用已解析的有序目录和指令权限。
	creationScope *MainProjectScope
	// projectSources 是本轮有效项目来源及其已接纳的指令策略。
	projectSources []eventlog.ProjectSourceSnapshot
	// threadWorkspaceID 非空时表示 Chat 绑定 thread 级共享执行工作区。
	threadWorkspaceID string
}

// resolvedChatWorkspace 保存新 Chat 已解析并可冻结的完整工作范围。
type resolvedChatWorkspace struct {
	// projectID 是项目标识，临时文件夹工作范围为空。
	projectID string
	// projectName 是冻结的项目名称或临时文件夹名称。
	projectName string
	// additionalDirectories 是 Runtime 获得授权的真实目录，首项是用户终端起始目录。
	additionalDirectories []string
	// projectLinks 是真实项目来源与展示标签，不创建工作区入口。
	projectLinks []workspace.ProjectLink
	// projectScope 保存生成目录和指令快照的本次读取结果。
	projectScope *MainProjectScope
	// projectSources 是包含目录级指令策略的权威冻结快照。
	projectSources []eventlog.ProjectSourceSnapshot
}

// preparedMessageFiles 保存发送前已经物化且可能需要回滚的文件副作用。
type preparedMessageFiles struct {
	// executionWorkspaceDirectory 是本轮冻结的真实 cwd，附件原件另由 Conversation 拥有。
	executionWorkspaceDirectory string
	// chatID 是执行工作区归属校验使用的对话标识。
	chatID string
	// projectEntries 是本轮原生工具使用的 Chat 独有项目入口，真实来源保持独立。
	projectEntries []workspace.ProjectEntry
	// rollbackProjectEntries 仅撤销本次准备新建的 Chat 独有入口。
	rollbackProjectEntries func() error
	// attachments 保存附件运行路径和可回滚文件操作。
	attachments workspace.PreparedAttachments
	// attachmentReferences 是可以写入权威消息事件的安全引用。
	attachmentReferences []eventlog.AttachmentReference
	// codeReferences 保存引用文件的真实路径及本轮选中的代码片段。
	codeReferences []eventlog.CodeReference
	// referencedFiles 是本轮引用校验后冻结的真实文件，仅用于精确采集与能力授权。
	referencedFiles []string
	// instructions 是本次执行实际读取并交给 Runtime 的当前指令。
	instructions []agent.Instruction
	// committed 表示权威消息和执行事实已经成功提交。
	committed bool
}

// runtimeInstructionFile 从启动时注册的目录中选择项目指令文件，不访问 CLI。
func (m *service) runtimeInstructionFile(runtimeID string) (string, error) {
	for _, summary := range m.runtimeSummaries {
		if summary.ID == runtimeID && summary.InstructionFileName != "" {
			return summary.InstructionFileName, nil
		}
	}
	return "", status_error.RuntimeUnavailable
}

// commit 标记文件副作用已经被权威 JSONL 引用，不再允许回滚。
func (f *preparedMessageFiles) commit() {
	f.committed = true
}

// rollback 在权威提交前失败时撤销本次领取的附件和项目入口。
func (f *preparedMessageFiles) rollback() {
	if f == nil || f.committed {
		return
	}
	if err := f.attachments.Rollback(); err != nil {
		logx.Errorf(
			"rollback chat attachments failed: chat_id=%s error=%v",
			f.chatID,
			err,
		)
	}
	if f.rollbackProjectEntries != nil {
		if err := f.rollbackProjectEntries(); err != nil {
			logx.Errorf("rollback chat project entries failed: chat_id=%s error=%v", f.chatID, err)
		}
	}
}

// openMessageChat 供分叉和压缩按标识直接打开工作记录。
func (m *service) openMessageChat(ctx context.Context, chatID string) (messageChat, error) {
	origin, err := m.journal.LoadExecutionOrigin(ctx, chatID)
	if err != nil {
		return messageChat{}, err
	}
	return m.existingMessageChat(ctx, chatID, origin)
}

// existingMessageChat 使用已有的创建记录，补充此刻的执行状态和原生续接游标。
func (m *service) existingMessageChat(ctx context.Context, chatID string, origin *eventlog.ChatCreatedData) (messageChat, error) {
	detail, err := m.journal.LoadExecutionContext(ctx, chatID)
	if err != nil {
		return messageChat{}, err
	}
	chat := detail.Chat
	state := messageChat{
		profileOptimization: origin.ProfileOptimization,
		chat:                chat, lastExecutionID: detail.LastExecutionID,
		workspaceDirectory: chat.WorkspaceDirectory,
		projectSources:     origin.ProjectSources,
		threadWorkspaceID:  strings.TrimSpace(origin.ThreadWorkspaceID),
	}
	if state.workspaceDirectory == "" {
		return messageChat{}, status_error.ChatDirectoryOwnershipInvalid
	}
	if chat.ChatMode != origin.ChatMode {
		return messageChat{}, status_error.ChatLogCorrupted
	}
	if chat.ChatMode == constants.ChatModeCLI && (!origin.ValidOwner() || chat.WakerID != "" || chat.TeamID != "" ||
		chat.HiddenFromWakerHistory || chat.WorkspaceDirectory != origin.WorkspaceDirectory ||
		!slices.Equal(chat.AdditionalWorkingDirectories, origin.AdditionalWorkingDirectories)) {
		return messageChat{}, status_error.ChatLogCorrupted
	}
	if m.wakerController != nil && chat.ChatMode != constants.ChatModeCLI {
		partner, err := m.wakerController.Get(ctx, chat.WakerID)
		if err != nil {
			return messageChat{}, err
		}
		state.partner = &partner
	}
	return state, nil
}

// newMessageChat 从首发规格确定工作目录、伙伴和初始记录。
func (m *service) newMessageChat(ctx context.Context, request pendingMessage, executionID string) (messageChat, error) {
	input := request.create
	chatID := request.createChatID
	if chatID == "" || (input.projectID != "" && input.workingDirectory != "") {
		return messageChat{}, status_error.BadRequest
	}
	isOnboarding := request.message.Actor == constants.WakerOnboardingActor
	var partner *models.Waker
	if input.chatMode != constants.ChatModeCLI {
		if input.wakerID == "" {
			return messageChat{}, status_error.BadRequest
		}
		waker, err := m.wakerController.Get(ctx, input.wakerID)
		if err != nil {
			return messageChat{}, err
		}
		pendingOnboarding := waker.OnboardingStatus == constants.WakerOnboardingStatusPending && waker.OnboardingChatID == request.createChatID
		if isOnboarding != pendingOnboarding || (isOnboarding && input.hiddenFromWakerHistory && request.entryPoint != MainConversationEntryPoint) {
			return messageChat{}, status_error.AgentContextUnauthorized
		}
		partner = &waker
	}
	resolvedWorkspace, err := m.resolveNewChatWorkspace(ctx, *input)
	if err != nil {
		return messageChat{}, err
	}
	// 授权根首项已经按项目默认目录排序。原生会话只在未选真实目录时创建私有空间。
	workspaceDirectory := input.executionWorkspaceDirectory
	switch {
	case input.chatMode == constants.ChatModeCLI && len(resolvedWorkspace.additionalDirectories) > 0:
		workspaceDirectory = resolvedWorkspace.additionalDirectories[0]
	case input.chatMode == constants.ChatModeCLI:
		workspaceDirectory, err = m.storage.CLIWorkspace(chatID)
	case workspaceDirectory == "":
		workspaceDirectory, err = m.storage.AgentWorkspace(input.wakerID)
	}
	if err != nil {
		return messageChat{}, err
	}
	if input.chatMode != constants.ChatModeCLI && input.projectID == "" && input.workingDirectory == "" && len(resolvedWorkspace.additionalDirectories) == 0 {
		resolvedWorkspace.additionalDirectories = []string{workspaceDirectory}
	}

	now := nowMillis()
	title := defaultTitle(request.message.Text)
	if isOnboarding && partner != nil {
		title = partner.Name
	}
	chat := models.Chat{
		ChatMode:                     input.chatMode,
		HiddenFromWakerHistory:       input.hiddenFromWakerHistory,
		ID:                           chatID,
		WakerID:                      input.wakerID,
		TeamID:                       input.teamID,
		ProjectID:                    resolvedWorkspace.projectID,
		ProjectName:                  resolvedWorkspace.projectName,
		WorkspaceDirectory:           workspaceDirectory,
		AdditionalWorkingDirectories: resolvedWorkspace.additionalDirectories,
		Title:                        title,
		ActiveExecutionID:            executionID,
		LastAccountID:                request.runtime.AccountID,
		LastRuntimeID:                request.runtime.RuntimeID,
		LastModel:                    request.runtime.Model,
		LastFast:                     request.runtime.Fast,
		LastContextWindow:            request.runtime.ContextWindow,
		CreatedAt:                    now,
		UpdatedAt:                    now,
	}
	return messageChat{
		partner:               partner,
		isNew:                 true,
		profileOptimization:   input.profileOptimization,
		chat:                  chat,
		workspaceDirectory:    workspaceDirectory,
		additionalDirectories: resolvedWorkspace.additionalDirectories,
		projectLinks:          resolvedWorkspace.projectLinks,
		creationScope:         resolvedWorkspace.projectScope,
		projectSources:        resolvedWorkspace.projectSources,
	}, nil
}

// resolveNewChatWorkspace 将用户的项目或临时文件夹选择解析为冻结工作范围。
func (m *service) resolveNewChatWorkspace(ctx context.Context, input pendingChat) (resolvedChatWorkspace, error) {
	resolved, err := m.resolveChatWorkspaceScope(ctx, input)
	if err != nil {
		return resolvedChatWorkspace{}, err
	}
	usedNames := make(map[string]bool, len(resolved.projectLinks))
	for _, link := range resolved.projectLinks {
		usedNames[link.EntryName] = true
	}
	for _, directory := range input.additionalWorkingDirectories {
		source, err := resolveWorkingDirectory(directory)
		if err != nil {
			return resolvedChatWorkspace{}, status_error.ProjectSourceUnavailable
		}
		if slices.Contains(resolved.additionalDirectories, source.Path) {
			continue
		}
		entryName := filepath.Base(source.Path)
		for suffix, base := 2, entryName; usedNames[entryName]; suffix++ {
			entryName = fmt.Sprintf("%s-%d", base, suffix)
		}
		usedNames[entryName] = true
		resolved.additionalDirectories = append(resolved.additionalDirectories, source.Path)
		resolved.projectLinks = append(resolved.projectLinks, workspace.ProjectLink{EntryName: entryName, SourcePath: source.Path})
		resolved.projectSources = append(resolved.projectSources, eventlog.ProjectSourceSnapshot{EntryName: entryName, SourcePath: source.Path})
	}
	return resolved, nil
}

// resolveChatWorkspaceScope 保留用户项目或临时目录的默认目录、归属及指令策略。
func (m *service) resolveChatWorkspaceScope(ctx context.Context, input pendingChat) (resolvedChatWorkspace, error) {
	if input.projectID == "" {
		if input.workingDirectory == "" {
			return resolvedChatWorkspace{}, nil
		}
		source, err := resolveWorkingDirectory(input.workingDirectory)
		if err != nil {
			return resolvedChatWorkspace{}, status_error.ProjectSourceUnavailable
		}
		entryName := filepath.Base(source.Path)
		return resolvedChatWorkspace{
			projectName:           source.Name,
			additionalDirectories: []string{source.Path},
			projectLinks: []workspace.ProjectLink{{
				EntryName:  entryName,
				SourcePath: source.Path,
			}},
			projectSources: []eventlog.ProjectSourceSnapshot{{
				EntryName:        entryName,
				SourcePath:       source.Path,
				LoadInstructions: true,
			}},
		}, nil
	}
	projectScope := input.projectScope
	if projectScope == nil {
		var err error
		projectScope, err = readProjectScope(ctx, m.projectController, input.projectID)
		if err != nil {
			return resolvedChatWorkspace{}, err
		}
	}
	project, directories := projectScope.Project, projectScope.directories
	// 项目工作范围必须整体可用；不能静默忽略失效的任何目录。
	if err := projectScope.ValidateAvailable(); err != nil {
		return resolvedChatWorkspace{}, err
	}
	authorizedDirectories := make([]string, 0, len(directories))
	projectLinks := make([]workspace.ProjectLink, 0, len(directories))
	projectSources := make([]eventlog.ProjectSourceSnapshot, 0, len(directories))
	usedNames := make(map[string]struct{}, len(directories))
	defaultWorkingDirectory := ""
	for _, directory := range directories {
		source := directory.Source
		entryName := source.Name
		if entryName == "" {
			entryName = filepath.Base(source.Path)
		}
		baseName := entryName
		for suffix := 2; ; suffix++ {
			if _, exists := usedNames[entryName]; !exists {
				break
			}
			entryName = fmt.Sprintf("%s-%d", baseName, suffix)
		}
		usedNames[entryName] = struct{}{}
		projectLinks = append(projectLinks, workspace.ProjectLink{
			EntryName:  entryName,
			SourcePath: source.Path,
		})
		authorizedDirectories = append(authorizedDirectories, source.Path)
		projectSources = append(projectSources, eventlog.ProjectSourceSnapshot{
			EntryName:        entryName,
			SourcePath:       source.Path,
			LoadInstructions: directory.LoadInstructions,
		})
		if directory.IsDefault {
			defaultWorkingDirectory = source.Path
		}
	}
	additionalDirectories := make([]string, 0, len(authorizedDirectories))
	additionalDirectories = append(additionalDirectories, defaultWorkingDirectory)
	for _, directory := range authorizedDirectories {
		if directory != defaultWorkingDirectory {
			additionalDirectories = append(additionalDirectories, directory)
		}
	}
	return resolvedChatWorkspace{
		projectID:             project.ID,
		projectName:           project.Name,
		additionalDirectories: additionalDirectories,
		projectLinks:          projectLinks,
		projectScope:          projectScope,
		projectSources:        projectSources,
	}, nil
}

// availableMessageWorkspace 从原授权根收窄本轮有效目录，所有后续消费者共用该集合。
func availableMessageWorkspace(state messageChat, references []CodeReferenceInput) (messageChat, error) {
	cwd, err := resolveWorkingDirectory(state.workspaceDirectory)
	if err != nil || !sameFilesystemPath(cwd.Path, state.workspaceDirectory) {
		return messageChat{}, status_error.ChatDirectoryOwnershipInvalid
	}
	available := make(map[string]bool, len(state.chat.AdditionalWorkingDirectories))
	directories := make([]string, 0, len(state.chat.AdditionalWorkingDirectories))
	for _, directory := range state.chat.AdditionalWorkingDirectories {
		// 受管工作区通常也在授权目录中，复用刚刚核验过的同一路径。
		valid := directory == state.workspaceDirectory
		if !valid {
			resolved, err := resolveWorkingDirectory(directory)
			valid = err == nil && sameFilesystemPath(resolved.Path, directory)
		}
		available[filepath.Clean(directory)] = valid
		if valid {
			directories = append(directories, directory)
			continue
		}
		if state.isNew {
			return messageChat{}, status_error.ProjectSourceUnavailable
		}
		for _, reference := range references {
			if filepath.IsAbs(reference.Path) && pathWithinRoot(directory, reference.Path) {
				return messageChat{}, status_error.ProjectSourceUnavailable
			}
		}
	}
	state.additionalDirectories = directories
	sources := make([]eventlog.ProjectSourceSnapshot, 0, len(state.projectSources))
	for _, source := range state.projectSources {
		if available[filepath.Clean(source.SourcePath)] {
			sources = append(sources, source)
			continue
		}
		if state.chat.ChatMode == constants.ChatModeCLI {
			state.unavailableLinks = append(state.unavailableLinks, workspace.ProjectLink{EntryName: source.EntryName, SourcePath: source.SourcePath})
		}
		for _, reference := range references {
			if !filepath.IsAbs(reference.Path) && pathWithinRoot(source.EntryName, reference.Path) {
				return messageChat{}, status_error.ProjectSourceUnavailable
			}
		}
	}
	state.projectSources = sources
	links := make([]workspace.ProjectLink, 0, len(state.projectLinks))
	for _, link := range state.projectLinks {
		if available[filepath.Clean(link.SourcePath)] {
			links = append(links, link)
		}
	}
	state.projectLinks = links
	return state, nil
}

// pathWithinRoot 仅比较已记录授权的词法范围，不跟随可能被替换的符号链接。
func pathWithinRoot(root, path string) bool {
	relative, err := filepath.Rel(root, path)
	return err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func ensureMessageExecutionWorkspace(state messageChat) error {
	threadWorkspaceID := strings.TrimSpace(state.threadWorkspaceID)
	if threadWorkspaceID != "" {
		return workspace.ValidateThreadMemberExecutionWorkspace(
			state.workspaceDirectory,
			threadWorkspaceID,
			state.chat.ID,
			state.chat.WakerID,
		)
	}
	owner, err := workspace.ReadExecutionWorkspaceOwner(state.workspaceDirectory)
	if err != nil {
		return err
	}
	if owner.Kind == constants.IsolatedExecutionWorkspaceOwnerKind {
		return workspace.EnsureIsolatedExecutionWorkspace(state.workspaceDirectory, state.chat.ID, state.chat.WakerID)
	}
	return workspace.EnsureAgentWorkspace(state.workspaceDirectory, state.chat.WakerID)
}

// prepareNativeInstructions 按宿主规则、伙伴档案、启用指令的项目根文件组装稳定前缀。
// 本轮记忆、选中资源和委派结果由 prepareTurnInput 单独交付。
func (m *service) prepareNativeInstructions(ctx context.Context, state messageChat, runtimeID string) ([]agent.Instruction, error) {
	// 原生会话由 CLI 在真实 cwd 自行发现配置。只有会话自己的目录允许写入归属标记。
	if state.chat.ChatMode == constants.ChatModeCLI {
		if roots := state.chat.AdditionalWorkingDirectories; len(roots) > 0 {
			if !sameFilesystemPath(roots[0], state.workspaceDirectory) {
				return nil, status_error.ChatDirectoryOwnershipInvalid
			}
			return nil, nil
		}
		root, err := m.storage.CLIWorkspace(state.chat.ID)
		if err != nil || !sameFilesystemPath(root, state.workspaceDirectory) {
			return nil, status_error.ChatDirectoryOwnershipInvalid
		}
		return nil, workspace.EnsureCLIWorkspace(root, state.chat.ID)
	}
	instructionFile, err := m.runtimeInstructionFile(runtimeID)
	if err != nil {
		return nil, status_error.RuntimeUnavailable
	}
	if err := ensureMessageExecutionWorkspace(state); err != nil {
		logx.Errorf(
			"prepare chat execution workspace failed: chat_id=%s error=%v",
			state.chat.ID,
			err,
		)
		return nil, status_error.ChatDirectoryOwnershipInvalid
	}
	storedDocuments, err := m.profileController.WakerInstructionDocuments(ctx, state.chat.WakerID)
	if err != nil {
		return nil, err
	}
	profileDocument := builtinrolepreset.ResolveWakerAgents(state.chat.WakerID, storedDocuments, 0)
	instructions := []agent.Instruction{
		{Name: "Workspace directories", Content: agent.WorkspaceInstructions},
		{Name: "Current input context", Content: agent.TurnContextInstructions},
	}
	if profileDocument.Content != "" {
		instructions = append(instructions, agent.Instruction{Name: profileDocument.FileName, Content: profileDocument.Content})
	}
	for _, source := range state.projectSources {
		if !source.LoadInstructions {
			continue
		}
		content, exists, err := workspace.ReadProjectRootInstruction(source.SourcePath, instructionFile)
		if err != nil {
			return nil, err
		}
		if exists {
			instructions = append(instructions, agent.Instruction{
				Name:    filepath.Join(source.SourcePath, instructionFile),
				Content: content,
			})
		}
	}
	return instructions, nil
}

// messageProjectLinks 一次计算代码引用范围和原生工具入口。仅在运行时明确不支持附加目录时投影。
func messageProjectLinks(state messageChat, detection agent.DetectionResult) (projectLinks, projectionRoots []workspace.ProjectLink) {
	projectLinks = append([]workspace.ProjectLink(nil), state.projectLinks...)
	if len(projectLinks) == 0 {
		for _, source := range state.projectSources {
			projectLinks = append(projectLinks, workspace.ProjectLink{
				EntryName:  source.EntryName,
				SourcePath: source.SourcePath,
			})
		}
	}
	if supported, known := agent.AdditionalDirectorySupport(detection); known && !supported {
		projectionRoots = slices.Clone(projectLinks)
		if state.chat.ChatMode == constants.ChatModeCLI {
			projectionRoots = slices.DeleteFunc(projectionRoots, func(link workspace.ProjectLink) bool {
				return sameFilesystemPath(link.SourcePath, state.workspaceDirectory)
			})
		}
		usedNames := make(map[string]bool, len(projectionRoots))
		for _, source := range projectionRoots {
			usedNames[source.EntryName] = true
		}
		for _, directory := range state.additionalDirectories {
			if sameFilesystemPath(directory, state.workspaceDirectory) || slices.ContainsFunc(projectionRoots, func(source workspace.ProjectLink) bool { return sameFilesystemPath(source.SourcePath, directory) }) {
				continue
			}
			name := filepath.Base(directory)
			for suffix, base := 2, name; usedNames[name]; suffix++ {
				name = fmt.Sprintf("%s-%d", base, suffix)
			}
			usedNames[name] = true
			projectionRoots = append(projectionRoots, workspace.ProjectLink{EntryName: name, SourcePath: directory})
		}
	}
	return projectLinks, projectionRoots
}

// prepareMessageFiles 原子物化执行上下文并准备消息附件。
func (m *service) prepareMessageFiles(
	ctx context.Context,
	state messageChat,
	messageID string,
	attachments []AttachmentInput,
	codeReferences []CodeReferenceInput,
	runtimeID string,
	detection agent.DetectionResult,
) (*preparedMessageFiles, error) {
	workspaceDirectory := state.workspaceDirectory
	if workspaceDirectory == "" {
		return nil, status_error.ChatDirectoryOwnershipInvalid
	}
	instructions, err := m.prepareNativeInstructions(ctx, state, runtimeID)
	if err != nil {
		return nil, err
	}
	conversationDirectory, err := m.storage.ChatRoot(state.chat.ID)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(conversationDirectory, 0o700); err != nil {
		return nil, status_error.ManagedWorkspaceError
	}
	files := &preparedMessageFiles{
		executionWorkspaceDirectory: workspaceDirectory,
		chatID:                      state.chat.ID,
		attachments: workspace.PreparedAttachments{
			Rollback: func() error { return nil },
		},
		instructions: instructions,
	}
	projectLinks, projectionRoots := messageProjectLinks(state, detection)
	// 旧入口可能仍在原生历史中，即使本轮不再需要兼容链接也要撤销。
	if len(state.unavailableLinks) != 0 {
		root, err := m.storage.CLIWorkspace(state.chat.ID)
		if err != nil {
			return nil, err
		}
		if err := workspace.RevokeCLIProjectEntries(root, state.chat.ID, state.unavailableLinks); err != nil {
			return nil, err
		}
	}
	if len(projectionRoots) != 0 {
		// 缺少原生附加目录能力时，兼容链接归会话私有空间所有，绝不在真实项目内创建入口。
		root := workspaceDirectory
		if state.chat.ChatMode == constants.ChatModeCLI {
			root, err = m.storage.CLIWorkspace(state.chat.ID)
			if err != nil {
				files.rollback()
				return nil, err
			}
			if err := workspace.EnsureCLIWorkspace(root, state.chat.ID); err != nil {
				files.rollback()
				return nil, err
			}
		}
		files.projectEntries, files.rollbackProjectEntries, err = workspace.PrepareProjectEntries(root, state.chat.ID, projectionRoots)
		if err != nil {
			files.rollback()
			return nil, err
		}
		if state.chat.ChatMode == constants.ChatModeCLI {
			for i, entry := range files.projectEntries {
				files.projectEntries[i].Path = filepath.Join(root, entry.Path)
			}
		}
	}
	referenceRoots := append([]workspace.ProjectLink(nil), projectLinks...)
	referenceRoots = append(referenceRoots, workspace.ProjectLink{EntryName: filepath.Base(workspaceDirectory), SourcePath: workspaceDirectory})
	files.codeReferences, err = prepareCodeReferences(referenceRoots, codeReferences)
	if err != nil {
		logx.Errorf(
			"prepare chat code references failed: chat_id=%s error=%v",
			state.chat.ID,
			err,
		)
		files.rollback()
		return nil, status_error.BadRequest
	}
	for _, reference := range files.codeReferences {
		if !slices.Contains(files.referencedFiles, reference.Path) {
			files.referencedFiles = append(files.referencedFiles, reference.Path)
		}
	}
	// 附件在执行工作区物化成功后准备；任一附件失败会撤销此前产生的全部可回滚文件。
	attachmentInputs := make([]workspace.AttachmentInput, 0, len(attachments))
	for _, attachment := range attachments {
		attachmentInputs = append(attachmentInputs, workspace.AttachmentInput{
			SourcePath: attachment.SourcePath,
		})
	}
	files.attachments, err = workspace.PrepareChatAttachments(
		conversationDirectory,
		state.chat.ID,
		messageID,
		attachmentInputs,
	)
	if err != nil {
		logx.Errorf(
			"prepare chat attachments failed: chat_id=%s error=%v",
			state.chat.ID,
			err,
		)
		files.rollback()
		return nil, status_error.BadRequest
	}
	files.attachmentReferences = make(
		[]eventlog.AttachmentReference,
		0,
		len(files.attachments.References),
	)
	for _, attachment := range files.attachments.References {
		files.attachmentReferences = append(
			files.attachmentReferences,
			eventlog.AttachmentReference{
				Name:      attachment.Name,
				Path:      attachment.Path,
				MediaType: attachment.MediaType,
				Managed:   attachment.Managed,
			},
		)
	}
	return files, nil
}

func prepareCodeReferences(
	projectLinks []workspace.ProjectLink,
	inputs []CodeReferenceInput,
) ([]eventlog.CodeReference, error) {
	sourcePaths := make([]string, 0, len(inputs))
	for _, input := range inputs {
		sourcePaths = append(sourcePaths, input.Path)
	}
	projectFiles, err := workspace.ResolveProjectFiles(projectLinks, sourcePaths)
	if err != nil {
		return nil, err
	}
	references := make([]eventlog.CodeReference, 0, len(inputs))
	for index, input := range inputs {
		references = append(references, eventlog.CodeReference{
			Path:      projectFiles[index].Path,
			StartLine: input.StartLine,
			EndLine:   input.EndLine,
			Content:   input.Content,
		})
	}
	return references, nil
}

// newExecutionIndex 构造本轮权威事件和 SQLite 查询索引共用的执行身份。
func newExecutionIndex(
	state messageChat,
	request pendingMessage,
	executionID string,
	userMessageID string,
) models.Execution {
	now := nowMillis()
	submissionID, submissionHash := request.submissionID, request.submissionHash
	if state.isNew && submissionID == "" {
		submissionID, submissionHash = request.clientRequestID, request.clientRequestHash
	}
	return models.Execution{
		AutomaticRunID:    request.automaticRunID,
		IMReplyLinkID:     request.imReplyLinkID,
		ID:                executionID,
		ChatID:            state.chat.ID,
		UserMessageID:     userMessageID,
		SubmissionID:      submissionID,
		SubmissionHash:    submissionHash,
		ParentExecutionID: request.parentExecutionID,
		AccountID:         request.runtime.AccountID,
		RuntimeID:         request.runtime.RuntimeID,
		Model:             request.runtime.Model,
		Reasoning:         request.runtime.Reasoning,
		Fast:              request.runtime.Fast,
		ContextWindow:     request.runtime.ContextWindow,
		PermissionLevel:   request.runtime.PermissionLevel,
		WorkspaceReadOnly: request.runtime.WorkspaceReadOnly,
		Status:            constants.ExecutionStatusPending,
		Revision:          1,
		CreatedAt:         now,
		UpdatedAt:         now,
	}
}

// startedMessageEvents assembles the frozen business facts for admission.
func startedMessageEvents(
	state messageChat,
	request pendingMessage,
	execution models.Execution,
	invocationID string,
	attachments []eventlog.AttachmentReference,
	codeReferences []eventlog.CodeReference,
	skills []eventlog.MessageSkillReference,
	connectors []eventlog.MessageConnectorReference,
	pluginReferences ...[]plugins.Snapshot,
) []eventlog.AppendInput {
	var selectedPlugins []plugins.Snapshot
	if len(pluginReferences) > 0 {
		selectedPlugins = pluginReferences[0]
	}
	var reply *eventlog.MessageReply
	if request.replyTarget != nil {
		reply = &request.replyTarget.Reference
	}
	var mainTriggerID string
	if request.entryPoint == MainConversationEntryPoint && state.chat.HiddenFromWakerHistory && request.message.Actor == "user" {
		// 主会话将公开输入身份用作本轮执行身份。来源内发送使用独立执行身份。
		mainTriggerID = execution.ID
	}
	inputs := make([]eventlog.AppendInput, 0, 3)
	if state.isNew {
		inputs = append(inputs, eventlog.AppendInput{
			Type: constants.ChatEventTypeCreated,
			Data: marshalData(eventlog.ChatCreatedData{
				ChatMode:           state.chat.ChatMode,
				WakerID:            state.chat.WakerID,
				TeamID:             state.chat.TeamID,
				ClientRequestID:    request.clientRequestID,
				ClientRequestHash:  request.clientRequestHash,
				ProjectID:          state.chat.ProjectID,
				ProjectName:        state.chat.ProjectName,
				WorkspaceDirectory: state.workspaceDirectory,
				AdditionalWorkingDirectories: append(
					[]string(nil),
					state.chat.AdditionalWorkingDirectories...,
				),
				Title:                  state.chat.Title,
				ProjectSources:         append([]eventlog.ProjectSourceSnapshot(nil), state.projectSources...),
				HiddenFromWakerHistory: state.chat.HiddenFromWakerHistory,
				ProfileOptimization:    state.profileOptimization,
			}),
		})
	}
	actor := request.message.Actor
	if request.ticket.ResumeDelegation {
		actor = constants.WorkTicketContinuationActor
	}
	return append(inputs,
		eventlog.AppendInput{
			Type:      constants.ChatEventTypeUserMessageCreated,
			MessageID: execution.UserMessageID,
			Data: marshalData(eventlog.MessageCreatedData{
				MainConversationTriggerID: mainTriggerID,
				SubmissionID:              execution.SubmissionID,
				Role:                      constants.MessageRoleUser,
				Actor:                     actor,
				Content:                   request.message.Text,
				AttachmentOnly:            request.message.AttachmentOnly,
				CodeReferenceOnly:         request.message.CodeReferenceOnly,
				ReplyTo:                   reply,
				Attachments:               attachments,
				Plugins:                   selectedPlugins,
				Skills:                    skills,
				Connectors:                connectors,
				CodeReferences:            codeReferences,
				Workflow:                  request.message.Workflow,
			}),
		},
		eventlog.AppendInput{
			Type:         constants.ChatEventTypeExecutionCreated,
			ExecutionID:  execution.ID,
			InvocationID: invocationID,
			Data: marshalData(eventlog.ExecutionCreatedData{
				EntryPoint:        trustedWorkbenchEntryPoint(request, state),
				RequestedAt:       request.requestedAt,
				SteerExecutionID:  request.message.SteerExecutionID,
				AutomaticRunID:    execution.AutomaticRunID,
				IMReplyLinkID:     execution.IMReplyLinkID,
				PluginResources:   execution.PluginResources,
				UserMessageID:     execution.UserMessageID,
				SubmissionID:      execution.SubmissionID,
				SubmissionHash:    execution.SubmissionHash,
				ParentExecutionID: execution.ParentExecutionID,
				AccountID:         request.runtime.AccountID,
				RuntimeID:         request.runtime.RuntimeID,
				Model:             request.runtime.Model,
				Reasoning:         request.runtime.Reasoning,
				Fast:              request.runtime.Fast,
				ContextWindow:     request.runtime.ContextWindow,
				PermissionLevel:   request.runtime.PermissionLevel,
				WorkspaceReadOnly: request.runtime.WorkspaceReadOnly,
			}),
		},
	)
}

func selectedSkillReferences(selectedIDs []string, enabled []models.SkillWithState) []eventlog.MessageSkillReference {
	selected := make(map[string]struct{}, len(selectedIDs))
	for _, id := range selectedIDs {
		selected[id] = struct{}{}
	}
	references := make([]eventlog.MessageSkillReference, 0, len(selected))
	for _, item := range enabled {
		if _, ok := selected[item.SkillPackage.ID]; !ok {
			continue
		}
		references = append(references, eventlog.MessageSkillReference{
			ID:      item.SkillPackage.ID,
			Name:    item.SkillPackage.Name,
			Version: item.CurrentVersion.Version,
		})
	}
	return references
}

func selectedConnectorReferences(
	selectedIDs []string,
	enabled []agent.Connector,
) []eventlog.MessageConnectorReference {
	selected := make(map[string]struct{}, len(selectedIDs))
	for _, id := range selectedIDs {
		selected[id] = struct{}{}
	}
	references := make([]eventlog.MessageConnectorReference, 0, len(selected))
	for _, connector := range enabled {
		if _, ok := selected[connector.ID]; !ok {
			continue
		}
		references = append(references, eventlog.MessageConnectorReference{
			ID:   connector.ID,
			Name: connector.Name,
		})
	}
	return references
}

// nativeMessage 冻结本轮附件与文件引用，历史交接由 ThreadLifecycle 负责。
func nativeMessage(request pendingMessage, files *preparedMessageFiles) agent.Message {
	attachments := make(
		[]agent.Attachment,
		0,
		len(files.attachmentReferences),
	)
	for index, attachment := range files.attachmentReferences {
		runtimePath := ""
		if index < len(files.attachments.RuntimePaths) {
			runtimePath = files.attachments.RuntimePaths[index]
		}
		attachments = append(attachments, agent.Attachment{
			Name:        attachment.Name,
			Path:        attachment.Path,
			MediaType:   attachment.MediaType,
			RuntimePath: runtimePath,
		})
	}
	codeReferences := make([]agent.CodeReference, 0, len(files.codeReferences))
	for _, reference := range files.codeReferences {
		codeReferences = append(codeReferences, agent.CodeReference{
			Path: runtimeProjectEntryPath(reference.Path, files.projectEntries), StartLine: reference.StartLine, EndLine: reference.EndLine, Content: reference.Content,
		})
	}
	text := request.message.Text
	if request.ticket.ResumeDelegation {
		// 接纳回执保留原摘要内容。原生回合只消费委派事件和本轮事实。
		text = ""
	}
	return agent.Message{Text: text, Attachments: attachments, CodeReferences: codeReferences}
}

// nativeInstructionInputs 分开会话持续使用的规则与本轮事实。
func nativeInstructionInputs(request pendingMessage, files *preparedMessageFiles) ([]agent.Instruction, []agent.Instruction) {
	instructions := append([]agent.Instruction(nil), files.instructions...)
	if request.mainConversationCoordinator() {
		instructions = slices.DeleteFunc(instructions, func(item agent.Instruction) bool {
			return item.Name == "Workspace directories" && item.Content == agent.WorkspaceInstructions
		})
	}
	contextInstructions := slices.Clone(request.contextInstructions)
	if request.ticket.ResumeDelegation {
		contextInstructions = append(contextInstructions, delegationWakeContext(request.ticket))
	}
	for _, instruction := range request.supplementalInstructions {
		if instruction.Name == constants.TeamInstructionFileName {
			// 保留已接纳的角色文本用于去重，把本轮直交模式单独交付给原生层。
			content := strings.TrimRight(instruction.Content, "\n")
			if role, direct := strings.CutSuffix(content, strings.TrimRight(agent.TeamDirectDeliveryInstructions, "\n")); direct {
				instruction.Content = strings.TrimSpace(role)
				contextInstructions = append(contextInstructions, agent.Instruction{Name: agent.TeamDirectDeliveryContextName, Content: "true"})
			}
		}
		if instruction.Name != "" && instruction.Content != "" {
			instructions = append(instructions, instruction)
		}
	}

	instructions, contextInstructions = agent.TurnInstructions(instructions, contextInstructions)
	if len(files.projectEntries) > 0 {
		encoded, _ := json.Marshal(files.projectEntries)
		instructions = append(instructions, agent.Instruction{Name: "Project entries", Content: agent.ProjectEntryInstructions + "\n" + string(encoded)})
	}
	return instructions, contextInstructions
}

// enabledChatSkills 区分权威空集合与暂时无法读取的伙伴技能目录。
func (m *service) enabledChatSkills(ctx context.Context, partnerID string) ([]models.SkillWithState, bool) {
	if m.skillController == nil {
		return nil, false
	}
	skillCtx, cancel := context.WithTimeout(ctx, 25*time.Millisecond)
	defer cancel()
	values, err := m.skillController.ListEnabled(skillCtx, partnerID)
	if err != nil {
		if ctx.Err() == nil {
			logx.Warnf("read optional chat skills: partner_id=%s error=%v", partnerID, err)
		}
		return nil, true
	}
	return values, false
}

// nativeSkills 直接读取启用技能的已发布版本位置。
func (m *service) nativeSkills(enabledSkills []models.SkillWithState) []agent.Skill {
	skills := make([]agent.Skill, 0, len(enabledSkills))
	for _, item := range enabledSkills {
		if item.CurrentVersion.ID == "" {
			continue
		}
		skills = append(skills, agent.Skill{
			Name:   item.CurrentVersion.Name,
			Path:   filepath.Join(m.skillDataDirectory, item.CurrentVersion.ContentPath),
			Digest: item.CurrentVersion.ContentDigest,
		})
	}
	return skills
}

// nativeWorkspace 将已接纳的目录授权交给现有原生资源边界。
func nativeWorkspace(state messageChat, request pendingMessage, files *preparedMessageFiles) agent.Workspace {
	// 工作区也参与资源摘要，空目录列表与未指定目录必须得到同一份声明。
	var directories []string
	if !request.runtime.WorkspaceReadOnly && len(state.additionalDirectories) > 0 {
		directories = slices.Clone(state.additionalDirectories)
	}
	return agent.Workspace{Path: files.executionWorkspaceDirectory, Managed: state.chat.ChatMode != constants.ChatModeCLI, AdditionalWritableDirectories: directories, ProjectDirectories: runtimeProjectDirectories(state.additionalDirectories, state.projectSources)}
}

func selectedSkillNames(request pendingMessage, enabledSkills []models.SkillWithState) []string {
	names := []string{}
	for _, item := range enabledSkills {
		if item.CurrentVersion.ID != "" && slices.Contains(request.message.SkillIDs, item.SkillPackage.ID) {
			names = append(names, item.CurrentVersion.Name)
		}
	}
	return names
}

// selectedConnectorNames 只向模型提供所选连接器的原生服务名。
func selectedConnectorNames(selected []string, connectors []agent.Connector) ([]string, bool) {
	var names []string
	for _, id := range selected {
		index := slices.IndexFunc(connectors, func(connector agent.Connector) bool { return connector.ID == id })
		if index < 0 {
			return nil, false
		}
		connector := connectors[index]
		name := connector.RuntimeKey
		if name == "" {
			name = connector.Name
		}
		if name != "" && !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	return names, true
}

// runtimeProjectDirectories 把冻结项目来源转换为 Runtime 可理解的逻辑目录和默认落点。
func runtimeProjectDirectories(
	authorized []string,
	sources []eventlog.ProjectSourceSnapshot,
) []agent.WorkspaceProjectDirectory {
	directories := make([]agent.WorkspaceProjectDirectory, 0, len(sources))
	defaultDirectory := ""
	if len(authorized) > 0 {
		defaultDirectory = authorized[0]
	}
	for _, source := range sources {
		directories = append(directories, agent.WorkspaceProjectDirectory{
			Path:    source.SourcePath,
			Default: sameFilesystemPath(source.SourcePath, defaultDirectory),
		})
	}
	return directories
}

// sameFilesystemPath 按当前平台规则比较两个已经解析的真实目录路径。
func sameFilesystemPath(left string, right string) bool {
	left = filepath.Clean(left)
	right = filepath.Clean(right)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(left, right)
	}
	return left == right
}

func connectorSecretValues(
	definitions []models.MCPSecretDefinition,
) map[string]string {
	result := make(map[string]string, len(definitions))
	for _, definition := range definitions {
		if definition.Configured {
			result[definition.Name] = definition.Value
		}
	}
	return result
}

func selectedConnectorsAreEnabled(
	selectedConnectorIDs []string,
	enabledConnectors []models.MCPConnector,
) bool {
	if len(selectedConnectorIDs) == 0 {
		return true
	}
	enabled := make(map[string]struct{}, len(enabledConnectors))
	for _, connector := range enabledConnectors {
		enabled[connector.ID] = struct{}{}
	}
	for _, connectorID := range selectedConnectorIDs {
		if connectorID == "" {
			return false
		}
		if _, exists := enabled[connectorID]; !exists {
			return false
		}
	}
	return true
}

// ensureInitialExecutionWorkspace 保留普通伙伴目录与宿主领域隔离工作区的不同归属。
func ensureInitialExecutionWorkspace(root, chatID, wakerID string, isolated bool) error {
	if isolated {
		return workspace.EnsureIsolatedExecutionWorkspace(root, chatID, wakerID)
	}
	return workspace.EnsureAgentWorkspace(root, wakerID)
}

// runtimeProjectEntryPath 只映射发给原生工具的路径，不改写日志或成果的真实身份。
func runtimeProjectEntryPath(path string, entries []workspace.ProjectEntry) string {
	selected := ""
	matched := ""
	for _, entry := range entries {
		relative, err := filepath.Rel(entry.SourcePath, path)
		if err != nil || filepath.IsAbs(relative) || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			continue
		}
		if len(entry.SourcePath) > len(matched) {
			matched = entry.SourcePath
			selected = filepath.ToSlash(filepath.Join(entry.Path, relative))
		}
	}
	if selected != "" {
		return selected
	}
	return path
}
