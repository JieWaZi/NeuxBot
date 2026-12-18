package main_conversations

import (
	"context"
	"path/filepath"
	"strings"
	"sync"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
)

// mainSubmissionLock 让主会话和工作记录先取得同一提交的处理权，再保护团队配置的读取。
// 模型和文件准备前可以单独放开团队，提交锁仍保留到发送返回。
type mainSubmissionLock struct {
	// releaseTeam 结束成员和引用的同步读取，允许在选路前提前释放。
	releaseTeam func()
	// releaseSubmission 唤醒同一提交的重试。
	releaseSubmission func()
}

func lockMainSubmission(ctx context.Context, kind, id, submissionID string) (context.Context, mainSubmissionLock, error) {
	done, err := requestidempotency.LockSubmission(ctx, kind, id, submissionID)
	if err != nil {
		return nil, mainSubmissionLock{}, err
	}
	locked, release, err := lockMainConversationTeam(ctx, kind, id)
	if err != nil {
		done()
		return nil, mainSubmissionLock{}, err
	}
	if kind == "team" {
		release = sync.OnceFunc(release)
	}
	return locked, mainSubmissionLock{releaseTeam: release, releaseSubmission: done}, nil
}

func (l mainSubmissionLock) close() {
	l.releaseTeam()
	l.releaseSubmission()
}

// scope 在预留来源前规范化目录；实际项目归属及目录授权由执行入口核验。
func (body *MainConversationInput) scope() (string, error) {
	body.ProjectID = strings.TrimSpace(body.ProjectID)
	body.WorkingDirectory = strings.TrimSpace(body.WorkingDirectory)
	if body.ReplyToMessageID != "" && (body.ProjectID != "" || body.WorkingDirectory != "") {
		return "", status_error.BadRequest
	}
	return body.scopeForAssignment()
}

// scopeForAssignment 规范化已确定的范围，包含对此前无来源澄清的首次派工。
func (body *MainConversationInput) scopeForAssignment() (string, error) {
	if body.WorkingDirectory != "" {
		if body.ProjectID != "" || !filepath.IsAbs(body.WorkingDirectory) {
			return "", status_error.BadRequest
		}
		body.WorkingDirectory = filepath.Clean(body.WorkingDirectory)
		return "directory:" + body.WorkingDirectory, nil
	}
	if body.ProjectID != "" {
		return "project:" + body.ProjectID, nil
	}
	return "managed", nil
}

// mainSubmission 是规范化后的用户请求。首次发送与重投都从这里读取范围和输入身份。
type mainSubmission struct {
	// body 保留用户明确指定的入口、成员、引用和范围。
	body MainConversationInput
	// input 保存实际交给执行层的正文和资源。
	input execution.WorkInput
	// selected 是用户在本次发送中选择的模型和权限，纯文本请求为空。
	selected *execution.WorkOptions
	// content 是公开时间线使用的正文和文件名摘要。
	content string
	// digest 校验原始消息和模型选择，兼容旧版纯文本提交。
	digest string
	// scope 是用户指定的范围，项目版本和真实目录在首次接纳时确定。
	scope string
	// choice 只记录请求本身的初始去向，引用、移交和重放都据此判断。实际工作地址由 mainDelivery 绑定。
	choice sourceChoice
	// identity 用于查询持久队列，包含原始引用和请求的工作范围。
	identity requestidempotency.Identity
}

func (op *SendMainConversationMessage) prepareSubmission() (mainSubmission, error) {
	body := op.Body
	body.SubmissionID = strings.TrimSpace(body.SubmissionID)
	body.ReplyToMessageID = strings.TrimSpace(body.ReplyToMessageID)
	body.MemberWakerID = strings.TrimSpace(body.MemberWakerID)
	if body.SubmissionID == "" || (body.StartWork && body.ReplyToMessageID != "") ||
		(body.MemberWakerID != "" && (op.SubjectType != "team" || body.DefaultConversation)) ||
		(body.HistorySourceChatID != "" && (body.Message == nil || !body.Message.StartNewSession || op.SubjectType != "waker")) {
		return mainSubmission{}, status_error.BadRequest
	}
	input, selected, content, digest, err := body.workInput()
	if err != nil {
		return mainSubmission{}, err
	}
	if body.StartWork && input.Workflow != nil {
		// 工作流由自身的运行记录接纳，不能同时显式创建工单。
		return mainSubmission{}, status_error.BadRequest
	}
	scope, err := body.scope()
	if err != nil {
		return mainSubmission{}, err
	}
	if body.UseManagedWorkspace && (op.SubjectType != "team" || op.ConversationID == "" || body.DefaultConversation ||
		body.ReplyToMessageID != "" || body.ProjectID != "" || body.WorkingDirectory != "") {
		return mainSubmission{}, status_error.BadRequest
	}
	identity, err := requestidempotency.NewSubmission(body.SubmissionID,
		[]any{execution.MainConversationEntryPoint, digest, content, body.ReplyToMessageID, body.ProjectID, body.WorkingDirectory})
	if err != nil {
		return mainSubmission{}, err
	}
	input.SubmissionID = body.SubmissionID
	submission := mainSubmission{body: body, input: input, selected: selected, content: content, digest: digest, scope: scope, identity: identity}
	submission.choice = submission.sourceChoice()
	return submission, nil
}

// inputFor 为队列、同步接纳和移交续办准备同一份公开输入。引用解析后再补充本轮上下文。
func (s mainSubmission) inputFor(conversationID string) models.MainConversationInput {
	publicID := mainconversation.UserMessageID(conversationID, s.body.SubmissionID)
	return models.MainConversationInput{
		ConversationID: conversationID, PublicMessageID: publicID, ExecutionID: publicID,
		SourceMessageID: richSourceMessageID(publicID, s.input), EntryPoint: execution.MainConversationEntryPoint,
		MemberWakerID: s.body.MemberWakerID, DefaultConversation: s.body.DefaultConversation,
		PublicReplyID: s.body.ReplyToMessageID, PublicContent: s.content, RequestedDirectory: s.body.WorkingDirectory,
		StartWork: s.body.StartWork, RequestHash: s.identity.Hash, Input: s.input, InputDigest: s.digest,
	}
}

func (body MainConversationInput) allowsContinuation() bool {
	return body.Message == nil || !body.Message.StartNewSession
}

func (body MainConversationInput) hasExplicitScope() bool {
	return strings.TrimSpace(body.ProjectID) != "" || strings.TrimSpace(body.WorkingDirectory) != "" || body.UseManagedWorkspace
}

// needsResourceTicket 判断资源是否需要新工单。工作流使用自己的运行记录，引用正文不改变执行方式。
func (s mainSubmission) needsResourceTicket() bool {
	return !s.body.DefaultConversation && !s.body.hasExplicitScope() && s.input.Workflow == nil && mainconversation.HasWorkResources(s.input)
}

// sourceChoice 只决定新输入的初始去向。可用的原工单引用和已接纳回执优先。
type sourceChoice uint8

const (
	// chooseByContext 表示先看有无待答澄清，再决定是否需要路由。
	chooseByContext sourceChoice = iota
	// chooseDefault 直接选伙伴的常驻来源。
	chooseDefault
	// chooseWorkspace 按已知的执行者和工作范围接手。
	chooseWorkspace
)

func (s mainSubmission) sourceChoice() sourceChoice {
	switch {
	case s.body.hasExplicitScope() || s.input.Workflow != nil:
		return chooseWorkspace
	case s.body.DefaultConversation && !s.body.StartWork:
		return chooseDefault
	case s.body.MemberWakerID == "":
		return chooseByContext
	case s.body.StartWork || s.needsResourceTicket():
		return chooseWorkspace
	default:
		return chooseDefault
	}
}

// assignmentScopeKey 对首发和重试使用相同的隔离规则。带引用的工作流与工单各有独立来源。
func (s mainSubmission) assignmentScopeKey(publicID, scope string, shared, startTicket bool) string {
	if s.input.Workflow != nil && s.body.ReplyToMessageID != "" && !s.body.DefaultConversation {
		return mainconversation.WorkflowQuoteScopeKey(publicID)
	}
	if shared || startTicket {
		return mainconversation.SourceScopeKey(publicID, scope, shared)
	}
	return scope
}

// matchesRequestedScope 重投只比对调用方当时选择的项目，目录快照属于首次接纳的授权事实。
func (s mainSubmission) matchesRequestedScope(work models.MainConversationWork, publicID string) bool {
	body := s.body
	// 引用沿原来源继续。显式目录已按原始请求路径核验，不再解析可能已变化的符号链接。
	if body.ReplyToMessageID != "" || body.WorkingDirectory != "" {
		return true
	}
	original := work.ScopeKey
	if work.IsDefaultSource() {
		// 旧版曾把点名成员的受管工作区输入接纳到默认来源，原消息摘要已核对成员与选择。
		if body.UseManagedWorkspace && body.MemberWakerID == work.WakerID && body.MemberWakerID != "" &&
			!body.StartWork && !mainconversation.HasWorkResources(s.input) {
			return true
		}
		original = mainconversation.DefaultWorkScope
	}
	if body.ProjectID != "" {
		if i := strings.LastIndexByte(original, '@'); i >= 0 {
			original = original[:i]
		}
	}
	return original == s.assignmentScopeKey(publicID, s.scope, s.choice == chooseDefault, body.StartWork || s.needsResourceTicket())
}

// replaySource 核对公开消息与来源日志。只有尚未提交到来源的旧接纳可以继续往下执行。
func (b *mainDelivery) replaySource(ctx context.Context, s mainSubmission, receipt models.MainConversationMessage) (*MainConversationAcceptance, error) {
	conv := b.conversation
	body := s.body
	if receipt.Content != s.content || receipt.RequestedDirectory != body.WorkingDirectory ||
		(!b.fromRouter && (receipt.InputDigest != s.digest || receipt.ReplyToMessageID != body.ReplyToMessageID)) {
		return nil, status_error.CreateRequestConflict
	}
	if receipt.SourceChatID == "" {
		return &MainConversationAcceptance{Message: receipt}, nil
	}
	service := global.MainConversationService
	work, err := service.ConversationSource(ctx, conv.ID, receipt.SourceChatID)
	if err != nil {
		return nil, err
	}
	if !b.fromRouter && !s.matchesRequestedScope(work, receipt.ID) {
		return nil, status_error.CreateRequestConflict
	}
	accepted, err := global.ChatService.ReadSubmission(ctx, work.WorkChatID, body.SubmissionID)
	if err != nil {
		return nil, err
	}
	if accepted == nil {
		// 公开输入已预留，来源日志还没有接纳。恢复第一次的去向，禁止再次选路。
		b.work, b.item.SourceMessageID = work, receipt.SourceMessageID
		b.route.Default = work.IsDefaultSource()
		if b.fromRouter {
			b.item.InputDigest = receipt.InputDigest
			original := mainconversation.RoutedWorkTicketID(work.ScopeKey)
			if body.allowsContinuation() && !body.StartWork && original != "" && original != b.item.PublicMessageID {
				b.route.ResumeTicket.ID = original
			}
		}
		return nil, nil
	}
	withTicket := body.StartWork || s.needsResourceTicket() || b.fromRouter || body.ReplyToMessageID != ""
	receipt, err = confirmMainSubmission(ctx, receipt, *accepted, withTicket)
	if err != nil {
		return nil, err
	}
	return &MainConversationAcceptance{Message: receipt, ExecutionID: accepted.ID}, nil
}

// priorMainInput 仅把查无原消息视为首次提交。其他读取错误不能触发第二次交办。
func priorMainInput(ctx context.Context, item *models.MainConversationInput) (models.MainConversationMessage, error) {
	receipt, err := global.MainConversationService.Message(ctx, item.ConversationID, item.PublicMessageID)
	if util.HasStatusCode(err, status_error.ChatMessageNotFound) {
		return models.MainConversationMessage{}, nil
	}
	return receipt, err
}

// confirmMainSubmission 用同一份来源执行回执补齐公开输入和工单接纳。
func confirmMainSubmission(ctx context.Context, receipt models.MainConversationMessage, accepted models.Execution, withTicket bool) (models.MainConversationMessage, error) {
	receipt, err := global.MainConversationService.ConfirmUserReceipt(ctx, receipt, accepted)
	if err == nil && withTicket && global.WorkTicketService != nil {
		err = global.WorkTicketService.ConfirmExecution(ctx, accepted.ID, accepted.Status)
	}
	return receipt, err
}

func replayMainConversationInput(ctx context.Context, conversationID string, identity requestidempotency.Identity) (*MainConversationQueuedInput, error) {
	if global.MainConversationInputQueue == nil {
		return nil, nil
	}
	receipt, err := global.MainConversationInputQueue.Receipt(ctx, conversationID, identity.ID)
	if util.HasStatusCode(err, status_error.ChatMessageNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := identity.ValidateReplay(receipt.SubmissionID, receipt.RequestHash, true); err != nil {
		return nil, err
	}
	if receipt.HistoryRemoved {
		return nil, status_error.ChatMessageNotFound
	}
	if receipt.Status == constants.MainConversationInputQueued || receipt.Status == constants.MainConversationInputUncertain {
		global.MainConversationInputQueue.WakeReceipt(receipt)
	}
	input := publicQueuedInput(receipt)
	return &input, nil
}

// mainActor 是本次选人的结果。个人建档状态和执行偏好来自同一行，团队按成员配置执行。
type mainActor struct {
	// id 是接收这条输入的伙伴，接续原工单时仍以工单记录为准。
	id string
	// options 是路由和首次开工共同采用的模型选择。
	options execution.WorkOptions
}

// selectActor 只在团队会话查询成员配置。个人的模型和建档选择都来自打开地址时读到的资料。
func (op *SendMainConversationMessage) selectActor(ctx context.Context, target mainconversation.SendTarget, preferred string, selected *execution.WorkOptions) (mainActor, error) {
	if target.Conversation.SubjectType == "team" {
		if preferred == "" {
			preferred = target.LeadWakerID
		}
		return op.selectTeamActor(ctx, preferred, selected)
	}
	return partnerActor(ctx, target.Partner, selected)
}

func partnerActor(ctx context.Context, waker models.Waker, selected *execution.WorkOptions) (mainActor, error) {
	var err error
	var options execution.WorkOptions
	if selected != nil {
		options = *selected
	} else {
		options, err = global.DefaultPartnerWorkOptions(ctx, waker)
		if err != nil {
			return mainActor{}, err
		}
	}
	options.BusyInputMode, options.PlanBeforeLongWork = waker.BusyInputMode, waker.PlanBeforeLongWork
	options.AutoRenewDefaultConversation = waker.AutoRenewDefaultConversation
	return mainActor{id: waker.ID, options: options}, nil
}

func (op *SendMainConversationMessage) selectTeamActor(ctx context.Context, preferred string, selected *execution.WorkOptions) (mainActor, error) {
	member, found, err := global.ChannelControllerManager.FindMember(ctx, op.SubjectID, preferred)
	if err != nil {
		return mainActor{}, err
	}
	if !found {
		return mainActor{}, status_error.ChatReplyTargetUnavailable
	}
	options := global.TeamMemberWorkOptions(member)
	// 独立团队会话显式指定工作范围时只覆盖本轮权限，模型仍由成员配置提供。
	if op.ConversationID != "" && op.Body.hasExplicitScope() && !op.Body.DefaultConversation &&
		selected != nil && selected.PermissionLevel != constants.PermissionLevelUnspecified {
		options.PermissionLevel = selected.PermissionLevel
	}
	return mainActor{id: member.WakerID, options: options}, nil
}

// lockMainConversationTeam 保留团队引用、成员和待答请求的短同步边界。
func lockMainConversationTeam(ctx context.Context, kind, id string) (context.Context, func(), error) {
	if kind == "team" {
		return teamwork.Acquire(ctx, id)
	}
	return ctx, func() {}, nil
}
