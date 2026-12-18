package mainconversation

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// InputQueueOptions 将主会话队列连接至公开记录、来源日志和运行生命周期。
type InputQueueOptions struct {
	// ReadSubmission 只读取原来源 Chat 日志中的提交回执。
	ReadSubmission func(context.Context, string, string) (*models.Execution, error)
	// ReadSteeredInput 核对追加输入是否已由同一原生回合接纳并公开。
	ReadSteeredInput func(context.Context, models.MainConversationInput) (bool, error)
	// ConfirmBootAbsence 在确认原提交不存在后，进一步核对上一 Core 是否已写入原执行。
	ConfirmBootAbsence func(context.Context, models.MainConversationInput) (bool, error)
	// Dispatch 在写来源日志前登记提交门。成功启动返回已持久接纳的执行，同轮追加没有独立执行。
	Dispatch func(context.Context, models.MainConversationInput, func(context.Context) error) (models.Execution, error)
	// PrepareOnboarding 等待伙伴建档完成，期间队列持有原输入与附件。
	PrepareOnboarding func(context.Context, models.MainConversationInput) error
	// PublishOnboardingInput 在队列接纳的事务内保存已发送的主会话消息。
	PublishOnboardingInput func(context.Context, models.MainConversationInput) error
	// ReadRoutedPublication 在重新判断前查验同一输入已提交的直接答复。
	ReadRoutedPublication func(context.Context, models.MainConversationInput) (bool, error)
	// Route 在原生输入提交前登记边界，随后发布直接答复或在事务中交给工作来源。
	Route func(context.Context, models.MainConversationInput, bool, func(context.Context) error, func(context.Context, models.MainConversationInput) error) error
	// WaitForIdle 等待原执行释放 Chat 输入席位。
	WaitForIdle func(context.Context, string) error
	// FreezeWorkflow 按接纳时配置冻结工作流修订。
	FreezeWorkflow func(context.Context, *workinput.WorkflowReference) (*workinput.WorkflowReference, error)
	// Layout 定位各来源 Chat 的私有附件队列目录。
	Layout *chatstorage.Layout
}

// InputQueue 持久接纳用户发送，分别按主会话和来源 Chat 顺序处理。
type InputQueue struct {
	// store 保存接纳顺序和持久派发边界。
	store *controllers.MainConversationInputController
	// options 提供核心依赖与原记录读写能力。
	options InputQueueOptions
	// mu 保护队列生命周期、来源唤醒和重启接管记录。
	mu sync.Mutex
	// ctx 是 Core 拥有的队列处理期。
	ctx context.Context
	// cancel 在关闭执行与存储前停止派发和等待。
	cancel context.CancelFunc
	// workers 等待锁内登记的所有队列协程。
	workers sync.WaitGroup
	// lanes 记录运行中的队列协程及本轮是否收到唤醒。
	lanes map[mainInputLane]bool
	// backgroundTurns 约束所有主会话的自动 Worker 回合，用户输入沿各自来源队列执行。
	backgroundTurns chan struct{}
	// bootClaims 只记录本轮 Core 启动前登记过原生提交门的来源输入。
	bootClaims map[int64]struct{}
}

type mainInputLane struct {
	// chatID 标识按工作 Chat 串行派发的输入。
	chatID string
	// conversationID 标识尚无来源的主会话路由序列。
	conversationID string
}

// NewInputQueue 构造队列，等待 Core 启动后再派发。
func NewInputQueue(store *controllers.MainConversationInputController, options InputQueueOptions) *InputQueue {
	return &InputQueue{
		store: store, options: options, lanes: make(map[mainInputLane]bool),
		backgroundTurns: make(chan struct{}, constants.MainConversationBackgroundTurnLimit),
		bootClaims:      make(map[int64]struct{}),
	}
}

// Open 启动队列处理，并按原身份恢复未交接的输入。
func (q *InputQueue) Open(ctx context.Context) error {
	if q.store == nil || q.options.ReadSubmission == nil || q.options.Dispatch == nil ||
		(q.options.Route == nil) != (q.options.ReadRoutedPublication == nil) {
		return status_error.ChatServiceNotStarted
	}
	q.mu.Lock()
	if q.ctx != nil {
		q.mu.Unlock()
		return nil
	}
	if err := q.captureBootClaims(ctx); err != nil {
		q.mu.Unlock()
		return err
	}
	if err := q.recoverAttachments(ctx); err != nil {
		logx.Warnf("recover main input attachments: error=%v", err)
	}
	q.ctx, q.cancel = context.WithCancel(ctx)
	q.mu.Unlock()
	const batch = 64
	for after := ""; ; {
		chats, err := q.store.ActiveChats(ctx, after, batch)
		if err != nil {
			q.Close()
			return err
		}
		for _, chat := range chats {
			q.Wake(chat)
		}
		if len(chats) < batch {
			break
		}
		after = chats[len(chats)-1]
	}
	if q.options.Route == nil {
		return nil
	}
	for after := ""; ; {
		conversations, err := q.store.ActiveRoutingConversations(ctx, after, batch)
		if err != nil {
			q.Close()
			return err
		}
		for _, conversation := range conversations {
			q.WakeRouting(conversation)
		}
		if len(conversations) < batch {
			return nil
		}
		after = conversations[len(conversations)-1]
	}
}

// Close 停止后台处理，已接纳的未交接输入留待 Core 重启恢复。
func (q *InputQueue) Close() {
	q.mu.Lock()
	if q.cancel != nil {
		q.cancel()
	}
	q.mu.Unlock()
	q.workers.Wait()
}

// DispatchFailureSubmissionID 固定同一次 Worker 失败给原主会话的回件身份。
func DispatchFailureSubmissionID(executionID, originalInputID string) string {
	return (requestidempotency.Identity{ID: executionID}).ResourceID(models.MainConversationDispatchFailure, originalInputID)
}

// Enqueue 持久接纳输入，在原生准备前返回稳定回执和重放标记。
func (q *InputQueue) Enqueue(ctx context.Context, input models.MainConversationInput, claim func(*workinput.Input) (func(bool), error)) (models.MainConversationInputReceipt, bool, error) {
	// 派工和来信只能由对应的业务事务创建，不能通过普通输入指定内部身份。
	if input.IsAssistantDispatch() || input.IsPartnerInbox() {
		return models.MainConversationInputReceipt{}, false, status_error.AgentOperationForbidden
	}
	var publish func(context.Context, models.MainConversationInput) error
	if input.Options.OnboardingLanguage != "" {
		publish = q.options.PublishOnboardingInput
	}
	return q.enqueue(ctx, input, claim, publish)
}

func (q *InputQueue) enqueue(ctx context.Context, input models.MainConversationInput, claim func(*workinput.Input) (func(bool), error), publish func(context.Context, models.MainConversationInput) error) (models.MainConversationInputReceipt, bool, error) {
	// 1. 只核对输入结构。来源授权和公开交办与首次写入一起提交。
	if err := q.normalizeInput(&input); err != nil {
		return models.MainConversationInputReceipt{}, false, err
	}

	// 2. 文本可直接竞争唯一键。只有暂存上传和选择工作流修订需要在副作用之前排除重投。
	if len(input.Input.Attachments) != 0 || input.Input.Workflow != nil {
		release, err := requestidempotency.LockSubmission(ctx, "queue-resources", input.ConversationID, input.PublicMessageID)
		if err != nil {
			return models.MainConversationInputReceipt{}, false, err
		}
		defer release()
		stored, found, err := q.store.Get(ctx, input.ConversationID, input.PublicMessageID)
		if err != nil {
			return models.MainConversationInputReceipt{}, false, err
		}
		if found {
			if err := validateMainInputReplay(&input, &stored); err != nil {
				return models.MainConversationInputReceipt{}, false, err
			}
			return q.committedReceipt(ctx, &stored), true, nil
		}
	}
	if input.Input.Workflow != nil {
		if q.options.FreezeWorkflow == nil {
			return models.MainConversationInputReceipt{}, false, status_error.WorkflowCapabilityUnsupported
		}
		frozen, err := q.options.FreezeWorkflow(ctx, input.Input.Workflow)
		if err != nil {
			return models.MainConversationInputReceipt{}, false, err
		}
		input.Input.Workflow = frozen
	}
	if q.options.Layout != nil && len(input.Input.Attachments) != 0 {
		release, err := chatstorage.AcquireReferences(q.options.Layout.Root(), input.AttachmentChatID())
		if err != nil {
			return models.MainConversationInputReceipt{}, false, err
		}
		defer release()
	}
	finish, err := q.stageAttachments(&input, claim)
	if err != nil {
		return models.MainConversationInputReceipt{}, false, err
	}

	// 3. 唯一键决定本次是新接纳还是重放。只有匹配原身份的提交才能接管上传和唤醒工作者。
	return q.commitInput(ctx, input, finish, publish)
}

func (q *InputQueue) normalizeInput(input *models.MainConversationInput) error {
	submission := strings.TrimSpace(input.Input.SubmissionID)
	if submission == "" || len(submission) > constants.InputSubmissionIDMaximumLength || input.Input.SteerExecutionID != "" ||
		input.ConversationID == "" || input.ExecutionID == "" || input.RequestHash == "" ||
		input.PublicMessageID != UserMessageID(input.ConversationID, submission) {
		return status_error.BadRequest
	}
	input.Input.SubmissionID = submission
	directDefault := input.Options.PreviousDefaultChatID != ""
	if directDefault && (input.WorkChatID != "" || input.StartWork || input.PrivateSource || input.PublicReplyID != "") {
		return status_error.BadRequest
	}
	if input.WorkChatID == "" {
		if input.RouterWakerID == "" || q.options.Route == nil || q.options.ReadRoutedPublication == nil {
			return status_error.BadRequest
		}
		if !directDefault && HasWorkResources(input.Input) {
			return status_error.BadRequest
		}
	}
	return nil
}

// commitInput 只在写入结果不明时按原键对账。查证失败保留唯一的暂存副本，交给重启恢复清理。
func (q *InputQueue) commitInput(ctx context.Context, input models.MainConversationInput, finish func(bool, bool), publish func(context.Context, models.MainConversationInput) error) (models.MainConversationInputReceipt, bool, error) {
	stored, replayed, err := q.store.InsertWithPublication(ctx, input, publish)
	if err != nil {
		if !isMainInputRetryable(err) {
			finish(false, false)
			return models.MainConversationInputReceipt{}, false, err
		}
		settle, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
		recovered, found, readErr := q.store.Get(settle, input.ConversationID, input.PublicMessageID)
		cancel()
		if readErr != nil || !found {
			finish(false, readErr != nil)
			return models.MainConversationInputReceipt{}, false, err
		}
		stored, replayed = recovered, true
	}
	if replayed {
		if err := validateMainInputReplay(&input, &stored); err != nil {
			// 归还本次上传。若已接纳的一方也引用同一暂存目录，不能删除它的文件。
			keep := len(stored.Input.Attachments) != 0 && stored.AttachmentChatID() == input.AttachmentChatID()
			finish(false, keep)
			return models.MainConversationInputReceipt{}, false, err
		}
	}
	finish(true, true)
	return q.committedReceipt(ctx, &stored), replayed, nil
}

// committedReceipt 把同一份回执交给调用方与工作者。外层事务回滚时不会产生提前唤醒。
func (q *InputQueue) committedReceipt(ctx context.Context, stored *models.MainConversationInput) models.MainConversationInputReceipt {
	receipt := stored.Receipt()
	events.AfterCommit(ctx, func() { q.WakeReceipt(receipt) })
	return receipt
}

func validateMainInputReplay(input, stored *models.MainConversationInput) error {
	if (input.RouterWakerID == "" && input.WorkChatID != stored.WorkChatID) || input.ExecutionID != stored.ExecutionID {
		return status_error.CreateRequestConflict
	}
	identity := requestidempotency.Identity{ID: input.Input.SubmissionID, Hash: input.RequestHash}
	return identity.ValidateReplay(stored.Input.SubmissionID, stored.RequestHash, true)
}

// Receipt 按原提交查找稳定回执，包括已交接记录。
func (q *InputQueue) Receipt(ctx context.Context, conversationID, submissionID string) (models.MainConversationInputReceipt, error) {
	return q.store.Receipt(ctx, conversationID, UserMessageID(conversationID, strings.TrimSpace(submissionID)))
}

// CheckAssignment 只在引用尚无工单的交办时读取队列，避免接续一条已经派发失败的输入。
func (q *InputQueue) CheckAssignment(ctx context.Context, assignment models.MainConversationMessage) error {
	receipt, err := q.Receipt(ctx, assignment.ConversationID, assignment.AdmissionSubmissionID)
	if err != nil {
		return err
	}
	if receipt.PublicMessageID != assignment.ID || receipt.WorkChatID != assignment.SourceChatID || receipt.Status == constants.MainConversationInputFailed {
		return status_error.WorkTicketCannotContinue
	}
	return nil
}

// List 按升序读取一页未交接输入，可按来源过滤。
func (q *InputQueue) List(ctx context.Context, conversationID, workChatID string, after int64, limit int, defaultConversation bool) ([]models.MainConversationInputReceipt, error) {
	return q.list(ctx, conversationID, workChatID, after, limit, false, defaultConversation)
}

// ListFailed 单独分页读取已失败的输入。
func (q *InputQueue) ListFailed(ctx context.Context, conversationID, workChatID string, after int64, limit int, defaultConversation bool) ([]models.MainConversationInputReceipt, error) {
	return q.list(ctx, conversationID, workChatID, after, limit, true, defaultConversation)
}

func (q *InputQueue) list(ctx context.Context, conversationID, workChatID string, after int64, limit int, failed, defaultConversation bool) ([]models.MainConversationInputReceipt, error) {
	if conversationID == "" || after < 0 || limit < 1 || limit > 100 {
		return nil, status_error.BadRequest
	}
	return q.store.List(ctx, conversationID, workChatID, after, limit, failed, defaultConversation)
}

// Wake 唤醒指定来源 Chat 的输入处理。
func (q *InputQueue) Wake(chatID string) {
	q.wake(mainInputLane{chatID: chatID})
}

// WakeRouting 唤醒主会话的待路由输入。
func (q *InputQueue) WakeRouting(conversationID string) {
	q.wake(mainInputLane{conversationID: conversationID})
}

// WakeReceipt 按已接纳回执唤醒原路由或来源队列。
func (q *InputQueue) WakeReceipt(receipt models.MainConversationInputReceipt) {
	if receipt.WorkChatID != "" {
		q.Wake(receipt.WorkChatID)
	} else if receipt.RouterWakerID != "" {
		q.WakeRouting(receipt.ConversationID)
	}
}

func (q *InputQueue) wake(lane mainInputLane) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.ctx == nil || q.ctx.Err() != nil || lane == (mainInputLane{}) {
		return
	}
	if _, active := q.lanes[lane]; active {
		q.lanes[lane] = true
		return
	}
	q.lanes[lane] = false
	q.workers.Go(func() { q.run(q.ctx, lane) })
}

func (q *InputQueue) run(ctx context.Context, lane mainInputLane) {
	for {
		q.drainWithRetry(ctx, lane)
		q.mu.Lock()
		if q.lanes[lane] && ctx.Err() == nil {
			q.lanes[lane] = false
			q.mu.Unlock()
			continue
		}
		delete(q.lanes, lane)
		q.mu.Unlock()
		return
	}
}

type mainInputDrainStep uint8

const (
	mainInputDrainStop mainInputDrainStep = iota
	mainInputDrainAdvance
	mainInputDrainRetryDispatch
)

func (q *InputQueue) drainWithRetry(ctx context.Context, lane mainInputLane) {
	const maxRetryDelay = 5 * time.Second
	const maxReconciliationFailures = 4
	reconciliationFailures := 0
	for delay := 100 * time.Millisecond; ctx.Err() == nil; delay = min(delay*2, maxRetryDelay) {
		step, err := q.drain(ctx, lane)
		if err == nil || ctx.Err() != nil {
			return
		}
		if step == mainInputDrainRetryDispatch || isMainInputRetryable(err) || util.HasStatusCode(err, status_error.ChatLogError) {
			// 暂时无法读到原回执时仍由这个来源队列负责对账。下一次领取前会重新查证。
			reconciliationFailures = 0
		} else {
			reconciliationFailures++
			if reconciliationFailures == maxReconciliationFailures {
				logx.Warnf("main input queue reconciliation deferred: chat_id=%s conversation_id=%s error=%v", lane.chatID, lane.conversationID, err)
				return
			}
		}
		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-ctx.Done():
		}
		timer.Stop()
	}
}

func (q *InputQueue) drain(ctx context.Context, lane mainInputLane) (mainInputDrainStep, error) {
	for ctx.Err() == nil {
		readHead := q.store.Head
		key := lane.chatID
		advance := q.advance
		if lane.conversationID != "" {
			readHead, key, advance = q.store.RoutingHead, lane.conversationID, q.advanceRouting
		}
		input, found, err := readHead(ctx, key)
		if err != nil || !found {
			return mainInputDrainStop, err
		}
		step, err := advance(ctx, input)
		if err != nil || step != mainInputDrainAdvance {
			return step, err
		}
	}
	return mainInputDrainStop, ctx.Err()
}

func (q *InputQueue) advanceRouting(ctx context.Context, input models.MainConversationInput) (mainInputDrainStep, error) {
	published, err := q.options.ReadRoutedPublication(ctx, input)
	if err != nil {
		return mainInputDrainStop, err
	}
	if published {
		return q.settle(ctx, input, constants.MainConversationInputAccepted, "")
	}
	recovering := input.CommitStarted
	if input.Status != constants.MainConversationInputDispatching {
		claimed, err := q.store.Claim(ctx, input.Sequence)
		if err != nil || !claimed {
			return mainInputDrainStop, err
		}
		input.Status = constants.MainConversationInputDispatching
	}
	start := time.Now()
	var destination string
	var waitingSources []string
	// 已到达提交门又缺少公开回执，重新派发时按公开历史生成新原生会话。
	err = q.options.Route(ctx, input, recovering, func(submitCtx context.Context) error {
		if input.CommitStarted {
			return nil
		}
		return q.markCommitting(submitCtx, &input)
	}, func(tx context.Context, routed models.MainConversationInput) error {
		promoted, err := q.store.PromoteRoute(tx, routed)
		if err != nil {
			return err
		}
		if !promoted {
			return status_error.CreateRequestInProgress
		}
		waitingSources, err = q.store.SourcesWaitingForRouting(tx, input)
		if err != nil {
			return err
		}
		destination = routed.WorkChatID
		return nil
	})
	logx.Infof("main conversation routing: conversation_id=%s input_id=%s queue_wait_ms=%d dispatch_ms=%d", input.ConversationID, input.PublicMessageID, start.UnixMilli()-input.CreatedAt, time.Since(start).Milliseconds())
	if ctx.Err() != nil {
		return mainInputDrainStop, ctx.Err()
	}
	switch {
	case err == nil && destination != "":
		q.Wake(destination)
		for _, source := range waitingSources {
			if source != destination {
				q.Wake(source)
			}
		}
		return mainInputDrainAdvance, nil
	case err == nil:
		return q.settle(ctx, input, constants.MainConversationInputAccepted, "")
	case errors.Is(err, context.DeadlineExceeded):
		return q.settle(ctx, input, constants.MainConversationInputFailed, util.ErrorCode(err, status_error.OperationTimeout.Key()))
	case util.HasStatusCode(err, status_error.RuntimeSessionRestoreFailed):
		return q.retryRestore(ctx, input, err)
	case isMainInputRetryable(err) || util.HasStatusCode(err, status_error.ChatLogError):
		return mainInputDrainRetryDispatch, err
	default:
		return q.settle(ctx, input, constants.MainConversationInputFailed, util.ErrorCode(err, status_error.InternalServerError.Key()))
	}
}

// 路由与来源共用提交标记。只有持久更新成功后，原生进程才可以接收输入。
func (q *InputQueue) markCommitting(ctx context.Context, input *models.MainConversationInput) error {
	claimed, err := q.store.MarkCommitting(ctx, input.Sequence)
	if err != nil {
		return err
	}
	if !claimed {
		return status_error.CreateRequestInProgress
	}
	input.CommitStarted = true
	return nil
}

// 派发前先查原日志。只在没有回执且确认可以重试时才领取队首。
func (q *InputQueue) advance(ctx context.Context, input models.MainConversationInput) (mainInputDrainStep, error) {
	if found, err := q.readReceipt(ctx, input); found || err != nil {
		return q.reconcileReceipt(ctx, input, err)
	}
	if input.CommitStarted && q.isBootClaim(input.Sequence) {
		absent, err := q.options.ConfirmBootAbsence(ctx, input)
		if err != nil {
			return q.unreadableReceipt(ctx, input, err)
		}
		if absent {
			return q.settle(ctx, input, constants.MainConversationInputQueued, "")
		}
		q.forgetBootClaim(input.Sequence)
	}
	switch {
	case input.Status == constants.MainConversationInputUncertain || input.CommitStarted:
		return q.settle(ctx, input, constants.MainConversationInputFailed, status_error.ConversationInputUnconfirmed.Key())
	case input.Status == constants.MainConversationInputDispatching:
		// 上一个进程只领取了队首，未越过提交标记，可以安全重新排队。
		return q.settle(ctx, input, constants.MainConversationInputQueued, "")
	}
	claimed, err := q.store.Claim(ctx, input.Sequence)
	if err != nil || !claimed {
		return mainInputDrainStop, err
	}
	input.Status = constants.MainConversationInputDispatching
	return q.dispatch(ctx, input)
}

// dispatch 处理已领取的队首。建档失败、启动未接纳和已接纳但响应丢失有不同的恢复入口。
func (q *InputQueue) dispatch(ctx context.Context, input models.MainConversationInput) (mainInputDrainStep, error) {
	// 1. 建档期间仍由队列保留用户输入，不能提前占用后台派工名额。
	if q.options.PrepareOnboarding != nil && input.Options.OnboardingLanguage != "" {
		if err := q.options.PrepareOnboarding(ctx, input); err != nil {
			return q.onboardingFailed(ctx, input, err)
		}
	}

	// 2. 前台输入不等待后台名额。派工只在本轮确认接纳后才持有名额到执行结束。
	background := input.IsAssistantDispatch() && q.options.WaitForIdle != nil
	if background {
		select {
		case q.backgroundTurns <- struct{}{}:
		case <-ctx.Done():
			return mainInputDrainStop, ctx.Err()
		}
		defer func() {
			if background {
				<-q.backgroundTurns
			}
		}()
	}
	run, dispatchErr := q.options.Dispatch(ctx, input, func(commitCtx context.Context) error {
		return q.markCommitting(commitCtx, &input)
	})
	if ctx.Err() != nil {
		return mainInputDrainStop, ctx.Err()
	}

	// 3. 正常启动核对返回的持久执行。追加、响应丢失或调用报错按原提交读取来源日志。
	var confirmed bool
	var receiptErr error
	if input.CommitStarted && dispatchErr == nil && run.ID != "" {
		receiptErr = validateExecutionReceipt(&input, &run)
		confirmed = receiptErr == nil
	} else {
		confirmed, receiptErr = q.readReceipt(ctx, input)
	}
	if confirmed || receiptErr != nil {
		if background && confirmed {
			// 先结算回执，再等本轮结束，最后归还名额。
			defer q.options.WaitForIdle(ctx, input.WorkChatID)
		}
		return q.reconcileReceipt(ctx, input, receiptErr)
	}

	// 4. 没有接纳依据。等待其他回合结束或退避重试前，先让其他来源使用名额。
	if background {
		<-q.backgroundTurns
		background = false
	}
	return q.unconfirmedDispatch(ctx, input, dispatchErr)
}

func (q *InputQueue) onboardingFailed(ctx context.Context, input models.MainConversationInput, err error) (mainInputDrainStep, error) {
	if ctx.Err() != nil {
		return mainInputDrainStop, ctx.Err()
	}
	if util.HasStatusCode(err, status_error.RuntimeSessionRestoreFailed) {
		return q.retryRestore(ctx, input, err)
	}
	if isMainInputRetryable(err) {
		return mainInputDrainRetryDispatch, err
	}
	// 建档终止后保留原消息和失败原因。后续输入可以用当前设置重新接纳建档。
	return q.settle(ctx, input, constants.MainConversationInputFailed, util.ErrorCode(err, status_error.WakerOnboardingIncomplete.Key()))
}

// unconfirmedDispatch 只有提交门前明确失败才能重试。越过提交门却没有接纳证据时禁止重发。
func (q *InputQueue) unconfirmedDispatch(ctx context.Context, input models.MainConversationInput, dispatchErr error) (mainInputDrainStep, error) {
	switch {
	case input.CommitStarted || dispatchErr == nil:
		return q.settle(ctx, input, constants.MainConversationInputFailed, status_error.ConversationInputUnconfirmed.Key())
	case util.HasStatusCode(dispatchErr, status_error.ChatHasActiveExecution):
		if _, err := q.settle(ctx, input, constants.MainConversationInputQueued, ""); err != nil {
			return mainInputDrainStop, err
		}
		if q.options.WaitForIdle == nil {
			return mainInputDrainStop, nil
		}
		if err := q.options.WaitForIdle(ctx, input.WorkChatID); err != nil {
			return mainInputDrainStop, err
		}
		// 恢复与删除也会短暂占用来源操作门，此时没有进程内执行可等待。
		return mainInputDrainRetryDispatch, dispatchErr
	case util.HasStatusCode(dispatchErr, status_error.RuntimeSessionRestoreFailed):
		return q.retryRestore(ctx, input, dispatchErr)
	case isMainInputRetryable(dispatchErr):
		// 发送门前失败时保留原队列位置。重试前仍先核验原日志回执。
		if _, err := q.settle(ctx, input, constants.MainConversationInputQueued, ""); err != nil {
			return mainInputDrainRetryDispatch, err
		}
		return mainInputDrainRetryDispatch, dispatchErr
	default:
		return q.settle(ctx, input, constants.MainConversationInputFailed, util.ErrorCode(dispatchErr, status_error.InternalServerError.Key()))
	}
}

func (q *InputQueue) retryRestore(ctx context.Context, input models.MainConversationInput, restoreErr error) (mainInputDrainStep, error) {
	const maxRestoreAttempts = 6
	if input.RestoreFailures+1 >= maxRestoreAttempts {
		return q.settle(ctx, input, constants.MainConversationInputFailed, status_error.RuntimeSessionRestoreFailed.Key())
	}
	applied, err := q.store.RetryRestoreFailure(ctx, input)
	if err != nil || !applied {
		return mainInputDrainStop, err
	}
	return mainInputDrainRetryDispatch, restoreErr
}

func isMainInputRetryable(err error) bool {
	return errors.Is(err, agentapi.ErrTurnAdmissionBusy) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) ||
		util.HasStatusCode(err, status_error.DatabaseBusy) || util.HasStatusCode(err, status_error.DatabaseError) ||
		util.HasStatusCode(err, status_error.DatabaseOperationCancelled) || util.HasStatusCode(err, status_error.CreateRequestInProgress)
}

func (q *InputQueue) readReceipt(ctx context.Context, input models.MainConversationInput) (bool, error) {
	receipt, err := q.options.ReadSubmission(ctx, input.WorkChatID, input.Input.SubmissionID)
	if input.RoutedSource != nil && !input.CommitStarted && util.HasStatusCode(err, status_error.ChatNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if receipt == nil {
		if input.CommitStarted && q.options.ReadSteeredInput != nil {
			return q.options.ReadSteeredInput(ctx, input)
		}
		return false, nil
	}
	err = validateExecutionReceipt(&input, receipt)
	return err == nil, err
}

// validateExecutionReceipt 用同一份身份约束核对启动结果和恢复读出的日志回执。
func validateExecutionReceipt(input *models.MainConversationInput, receipt *models.Execution) error {
	if receipt.ID != input.ExecutionID || receipt.ChatID != input.WorkChatID || receipt.SubmissionID != input.Input.SubmissionID ||
		(input.SourceMessageID != "" && receipt.UserMessageID != input.SourceMessageID) || receipt.IMReplyLinkID != input.Input.IMReplyLinkID {
		return status_error.ChatLogCorrupted
	}
	return nil
}

// 派发前后和重启恢复对同一份回执使用相同结论。只有找到回执或读取出错才进入这里。
func (q *InputQueue) reconcileReceipt(ctx context.Context, input models.MainConversationInput, err error) (mainInputDrainStep, error) {
	switch {
	case err == nil:
		return q.settle(ctx, input, constants.MainConversationInputAccepted, "")
	case input.CommitStarted && util.HasStatusCode(err, status_error.RuntimePolicyUnsupported):
		// 同轮追加已被明确拒绝，这条输入可以独立开始一轮。
		return q.settle(ctx, input, constants.MainConversationInputQueued, "")
	case util.HasStatusCode(err, status_error.ConversationInputUnconfirmed):
		return q.settle(ctx, input, constants.MainConversationInputFailed, status_error.ConversationInputUnconfirmed.Key())
	case util.HasStatusCode(err, status_error.ChatNotFound):
		return q.settle(ctx, input, constants.MainConversationInputFailed, status_error.ChatNotFound.Key())
	default:
		return q.unreadableReceipt(ctx, input, err)
	}
}

func (q *InputQueue) unreadableReceipt(ctx context.Context, input models.MainConversationInput, err error) (mainInputDrainStep, error) {
	if util.HasStatusCode(err, status_error.ChatLogCorrupted) || util.HasStatusCode(err, status_error.ChatLogIndexCorrupted) ||
		util.HasStatusCode(err, status_error.ChatLogRecordInvalid) || util.HasStatusCode(err, status_error.ChatLogIdempotencyConflict) ||
		util.HasStatusCode(err, status_error.CreateRequestConflict) || util.HasStatusCode(err, status_error.AgentOperationForbidden) {
		return q.settle(ctx, input, constants.MainConversationInputFailed, util.ErrorCode(err, status_error.ChatLogError.Key()))
	}
	if input.CommitStarted && input.Status != constants.MainConversationInputUncertain && ctx.Err() == nil {
		if _, markErr := q.markUncertain(ctx, input, util.ErrorCode(err, status_error.ChatLogError.Key())); markErr != nil {
			return mainInputDrainStop, markErr
		}
	}
	return mainInputDrainStop, err
}

func (q *InputQueue) markUncertain(ctx context.Context, input models.MainConversationInput, code string) (mainInputDrainStep, error) {
	_, err := q.settle(ctx, input, constants.MainConversationInputUncertain, code)
	return mainInputDrainStop, err
}

func (q *InputQueue) settle(ctx context.Context, input models.MainConversationInput, status constants.MainConversationInputStatus, code string) (mainInputDrainStep, error) {
	var applied bool
	var err error
	if input.WorkChatID == "" {
		var waitingSources []string
		applied, waitingSources, err = q.store.SettleRouting(ctx, input, status, code)
		if applied && err == nil {
			for _, source := range waitingSources {
				q.Wake(source)
			}
		}
	} else {
		applied, err = q.store.Settle(ctx, input, status, code)
	}
	if err != nil || !applied {
		return mainInputDrainStop, err
	}
	if status == constants.MainConversationInputAccepted || status == constants.MainConversationInputFailed {
		q.releaseAttachments(input)
	}
	if status != constants.MainConversationInputUncertain && input.CommitStarted && input.WorkChatID != "" {
		q.forgetBootClaim(input.Sequence)
	}
	return mainInputDrainAdvance, nil
}

// captureBootClaims 在新 Core 派发前记录上一进程的提交门，随后由原来源按顺序对账。
func (q *InputQueue) captureBootClaims(ctx context.Context) error {
	if q.options.ConfirmBootAbsence == nil {
		return nil
	}
	const batch = 64
	for after := int64(0); ; {
		rows, err := q.store.MarkedInputs(ctx, after, batch)
		if err != nil {
			return err
		}
		for _, row := range rows {
			after = row.Sequence
			q.bootClaims[row.Sequence] = struct{}{}
		}
		if len(rows) < batch {
			return nil
		}
	}
}

func (q *InputQueue) isBootClaim(sequence int64) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	_, exists := q.bootClaims[sequence]
	return exists
}

func (q *InputQueue) forgetBootClaim(sequence int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.bootClaims, sequence)
}
