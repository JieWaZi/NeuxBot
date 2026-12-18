package execution

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"

	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	eventlog "github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
)

// activeExecution 保存进程内对话执行的取消入口和退出通知。
type activeExecution struct {
	// executionID 是当前占用对话的执行标识。
	executionID string
	// submissionID 允许界面在收到执行回执前精确取消原提交。
	submissionID string
	// cancel 结束 Runtime 运行使用的 Context。
	cancel context.CancelFunc
	// context 检查该执行是否已经收到取消信号。
	context context.Context
	// watchdog 仅在受巡检的原生输入耐久接纳后登记。
	watchdog *watchdogAttempt
	// steering 绑定这一确切原生回合和对应的输入接纳环境。
	steering *nativeSteeringTarget
	// committing 表示模型已退出并开始提交终态。此时只需等待交接，不再接受追加。
	committing bool
	// released 在该执行交出输入位置时关闭。
	released chan struct{}
}

// executionSettlement 记录同一后台所有者的文件冻结与最终退出屏障，不复制业务状态。
type executionSettlement struct {
	// worktreeRoots 是本轮已经核验且在退出前需要保护的真实工作目录。
	worktreeRoots []string
	// cancel 在后台工作退出后释放执行上下文。
	cancel context.CancelFunc
	// frozen 在结束侧冻结或明确放弃采集后关闭；nil 表示已关闭。
	frozen chan struct{}
	// done 在差异计算、发布和后台资源清理全部退出后关闭。
	done chan struct{}
}

type submissionStopKey struct {
	// chatID 绑定准备中的输入归属。
	chatID string
	// submissionID 与尚未写入 Chat 的请求身份一致。
	submissionID string
}

// submissionStopLifetime 覆盖在途发送与停止的传输乱序，过期后释放未到达的请求。
const submissionStopLifetime = time.Minute

// executionRegistry 统一维护 Chat 执行的进程生命周期和单执行约束。
//
// 注册表只管理进程内占用关系，不替代 JSONL 中的权威执行状态。调用方必须先取得
// reservation，再提交消息和执行事实；提交失败时释放 reservation，提交成功后由
// launch 保证后台流程退出时释放。
type executionRegistry struct {
	// mutex 保护生命周期状态、执行登记和工作树切换范围。
	mutex sync.Mutex
	// worktreeChanges 按真实仓库登记正在进行的分支切换以及结束信号。
	worktreeChanges map[string]chan struct{}
	// active 按对话标识保存当前唯一活跃执行。
	active map[string]activeExecution
	// settling 保存已接纳后台工作的技术屏障，冻结后允许下一轮读取基线和写盘。
	settling map[string]map[string]*executionSettlement
	// pendingStops 暂存比对应占位先到的停止，只在本进程调用窗口内有效。
	pendingStops map[submissionStopKey]*time.Timer
	// lifecycleContext 控制全部后台执行。
	lifecycleContext context.Context
	// lifecycleCancel 取消全部后台执行。
	lifecycleCancel context.CancelFunc
	// waitGroup 等待预留、原生执行与终态之后的文件收尾全部退出。
	waitGroup sync.WaitGroup
	// started 表示注册表已经绑定进程根 Context。
	started bool
	// watchdogPolicy 是宿主固定的巡检条件。
	watchdogPolicy watchdogPolicy
	// watchdogNow 提供巡检和执行事件共用的单调时钟。
	watchdogNow func() time.Time
	// recordWatchdogStop 在取消确切尝试前耐久保存巡检依据。
	recordWatchdogStop func(string, eventlog.WatchdogStopRequestedData) error
}

// newExecutionRegistry 创建尚未绑定进程生命周期的执行注册表。
func newExecutionRegistry() *executionRegistry {
	return &executionRegistry{
		active: make(map[string]activeExecution), settling: make(map[string]map[string]*executionSettlement),
		worktreeChanges: make(map[string]chan struct{}),
		pendingStops:    make(map[submissionStopKey]*time.Timer),
		watchdogPolicy:  defaultWatchdogPolicy(), watchdogNow: time.Now,
	}
}

// start 绑定进程根 Context；重复调用保持幂等。
func (r *executionRegistry) start(ctx context.Context) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	if r.started {
		return
	}
	r.lifecycleContext, r.lifecycleCancel = context.WithCancel(ctx)
	r.started = true
	if r.recordWatchdogStop != nil {
		lifecycle := r.lifecycleContext
		r.waitGroup.Add(1)
		go func() {
			defer r.waitGroup.Done()
			r.watchExecutions(lifecycle)
		}()
	}
}

// close 取消全部执行并等待后台流程完成。
func (r *executionRegistry) close() {
	r.mutex.Lock()
	if !r.started {
		r.mutex.Unlock()
		return
	}
	cancel := r.lifecycleCancel
	r.started = false
	for _, timer := range r.pendingStops {
		timer.Stop()
	}
	clear(r.pendingStops)
	r.mutex.Unlock()

	cancel()
	r.waitGroup.Wait()
}

// reserve 为输入取得唯一执行位置。运行中的模型立即返回忙碌，终态提交中的执行交接一次。
// 等待期间不持有注册表锁，其他 Chat 可以正常启动，多个后继仍只有一个能取得位置。
func (r *executionRegistry) reserve(ctx context.Context, chatID, executionID, submissionID string) (context.Context, error) {
	r.mutex.Lock()
	if previous := r.active[chatID]; previous.committing {
		r.mutex.Unlock()
		if err := previous.wait(ctx); err != nil {
			return nil, err
		}
		r.mutex.Lock()
	}
	defer r.mutex.Unlock()
	if !r.started {
		return nil, status_error.ChatServiceNotStarted
	}
	key := submissionStopKey{chatID: chatID, submissionID: submissionID}
	if r.pendingStops[key] != nil {
		return nil, status_error.OperationCanceled
	}
	if _, exists := r.active[chatID]; exists {
		return nil, status_error.ChatHasActiveExecution
	}
	executionContext, cancel := context.WithCancel(r.lifecycleContext)
	// 从预留成功开始计入生命周期，而不是等到 goroutine 启动后再 Add。这样 Close
	// 与发送准备或权威提交并发时，不会在 Wait 已返回后才出现新的后台执行。
	r.waitGroup.Add(1)
	if r.settling[chatID] == nil {
		r.settling[chatID] = make(map[string]*executionSettlement)
	}
	r.settling[chatID][executionID] = &executionSettlement{cancel: cancel, frozen: make(chan struct{}), done: make(chan struct{})}
	r.active[chatID] = activeExecution{
		executionID:  executionID,
		submissionID: submissionID,
		cancel:       cancel,
		context:      executionContext,
		released:     make(chan struct{}),
	}
	return executionContext, nil
}

// launch 启动已经提交权威事实的执行，并保证退出时释放占用。
func (r *executionRegistry) launch(
	chatID string,
	executionID string,
	executionContext context.Context,
	run func(context.Context),
) {
	go func() {
		defer r.release(chatID, executionID)
		run(executionContext)
	}()
}

// release 释放指定后台工作及其收尾所有权，旧流程不能删除新执行占用。
func (r *executionRegistry) release(chatID string, executionID string) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	r.releaseActive(chatID, executionID)
	if settlement, exists := r.settling[chatID][executionID]; exists {
		settlement.cancel()
		delete(r.settling[chatID], executionID)
		if len(r.settling[chatID]) == 0 {
			delete(r.settling, chatID)
		}
		if settlement.frozen != nil {
			close(settlement.frozen)
		}
		close(settlement.done)
		r.waitGroup.Done()
	}
}

// waitForFileSnapshots 只等待前序后台所有者冻结结束侧，不等待差异计算或成果发布。
func (r *executionRegistry) waitForFileSnapshots(ctx, executionContext context.Context, chatID, executionID string) error {
	r.mutex.Lock()
	pending := make([]<-chan struct{}, 0, len(r.settling[chatID]))
	for id, settlement := range r.settling[chatID] {
		if id != executionID && settlement.frozen != nil {
			pending = append(pending, settlement.frozen)
		}
	}
	r.mutex.Unlock()
	for _, frozen := range pending {
		select {
		case <-frozen:
		case <-ctx.Done():
			return ctx.Err()
		case <-executionContext.Done():
			return executionContext.Err()
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return executionContext.Err()
}

// freezeFileSnapshots 解除同一所有者的工作树屏障，后续收尾只能消费不可变快照。
func (r *executionRegistry) freezeFileSnapshots(chatID, executionID string) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	if settlement := r.settling[chatID][executionID]; settlement != nil && settlement.frozen != nil {
		close(settlement.frozen)
		settlement.frozen = nil
	}
}

// IsExecutionActive 检查指定执行是否仍持有会话占位。
func (m *service) IsExecutionActive(chatID, executionID string) bool {
	r := m.executions
	r.mutex.Lock()
	defer r.mutex.Unlock()
	active, exists := r.active[chatID]
	return exists && active.executionID == executionID
}

// beginTerminalCommit 在持久终态可见前关闭追加入口。查询投影和工单结算仍由本轮负责。
func (r *executionRegistry) beginTerminalCommit(chatID, executionID string) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	if owner, ok := r.active[chatID]; ok && owner.executionID == executionID {
		owner.committing, owner.steering = true, nil
		r.active[chatID] = owner
	}
}

// WaitForChatIdle 只等待调用时的执行交接，下一轮仍需通过 reserve 取得位置。
func (m *service) WaitForChatIdle(ctx context.Context, chatID string) error {
	r := m.executions
	r.mutex.Lock()
	active := r.active[chatID]
	r.mutex.Unlock()
	return active.wait(ctx)
}

func (active activeExecution) wait(ctx context.Context) error {
	if active.released == nil {
		return ctx.Err()
	}
	select {
	case <-active.released:
		return ctx.Err()
	case <-ctx.Done():
		return ctx.Err()
	}
}

// releaseActive removes only the matching owner while the registry mutex is held.
func (r *executionRegistry) releaseActive(chatID, executionID string) {
	if active, exists := r.active[chatID]; exists && active.executionID == executionID {
		if active.watchdog != nil {
			active.watchdog.mutex.Lock()
			active.watchdog.finished = true
			active.watchdog.mutex.Unlock()
		}
		delete(r.active, chatID)
		if active.released != nil {
			close(active.released)
		}
	}
}

// OccupiedChatIDs 读取现有占用与文件收尾登记，不影响正在执行的工作。
func (m *service) OccupiedChatIDs() []string {
	r := m.executions
	r.mutex.Lock()
	defer r.mutex.Unlock()
	ids := make([]string, 0, len(r.settling))
	for id := range r.settling {
		ids = append(ids, id)
	}
	return ids
}

// complete 在同一临界区内释放执行占用并发布终态，避免订阅者先于下一轮入口观察到完成。
func (r *executionRegistry) complete(
	chatID string,
	executionID string,
	publish func(),
) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	r.releaseActive(chatID, executionID)
	if publish != nil {
		publish()
	}
}

// cancel 取消 Chat 当前活跃执行；没有活跃执行时保持幂等。
func (r *executionRegistry) cancel(chatID string) {
	r.mutex.Lock()
	active, exists := r.active[chatID]
	r.mutex.Unlock()
	if exists {
		active.cancel()
	}
}

// stopSubmission 在占位锁内记录尚未到达的停止，或返回本次占位的精确执行。
func (r *executionRegistry) stopSubmission(chatID, submissionID string) string {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	active := r.active[chatID]
	key := submissionStopKey{chatID: chatID, submissionID: submissionID}
	if r.started && r.pendingStops[key] == nil {
		var expiry *time.Timer
		expiry = time.AfterFunc(submissionStopLifetime, func() {
			r.mutex.Lock()
			defer r.mutex.Unlock()
			if r.pendingStops[key] == expiry {
				delete(r.pendingStops, key)
			}
		})
		r.pendingStops[key] = expiry
	}
	if active.submissionID == submissionID {
		return active.executionID
	}
	return ""
}

// submissionStopped 保留原提交停止事实，供持久队列在接纳边界核对。
func (r *executionRegistry) submissionStopped(chatID, submissionID string) bool {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	return r.pendingStops[submissionStopKey{chatID: chatID, submissionID: submissionID}] != nil
}

// cancelNativeExecution 取消指定执行，即使 Chat 已由其他执行接管。
func (r *executionRegistry) cancelNativeExecution(chatID, executionID string) {
	r.mutex.Lock()
	settlement := r.settling[chatID][executionID]
	r.mutex.Unlock()
	if settlement != nil {
		settlement.cancel()
	}
}

// cancelAndWait 取消活跃执行，并等待该 Chat 的所有现有执行收尾退出。
func (r *executionRegistry) cancelAndWait(ctx context.Context, chatID string) error {
	_, pending := r.stopNative([]string{chatID})
	return waitForExecutionSettlements(ctx, pending)
}

// stopNative 捕获并取消已占位的执行，等待只使用本次捕获的收尾屏障。
func (r *executionRegistry) stopNative(chatIDs []string) ([]activeExecution, []<-chan struct{}) {
	r.mutex.Lock()
	var active []activeExecution
	var pending []<-chan struct{}
	for _, chatID := range chatIDs {
		if execution, exists := r.active[chatID]; exists {
			active = append(active, execution)
		}
		for _, settlement := range r.settling[chatID] {
			pending = append(pending, settlement.done)
		}
	}
	r.mutex.Unlock()
	for _, execution := range active {
		execution.cancel()
	}
	return active, pending
}

func waitForExecutionSettlements(ctx context.Context, pending []<-chan struct{}) error {
	for _, done := range pending {
		select {
		case <-done:
		case <-ctx.Done():
			return status_error.ChatHasActiveExecution
		}
	}
	return nil
}

// cancelExecutionAndWait 捕获精确执行并等待其文件收尾，旧请求不能取消新工作。
func (r *executionRegistry) cancelExecutionAndWait(ctx context.Context, chatID, executionID string) error {
	r.mutex.Lock()
	active, exists := r.active[chatID]
	var done <-chan struct{}
	if settlement := r.settling[chatID][executionID]; settlement != nil {
		done = settlement.done
	}
	r.mutex.Unlock()
	if exists && active.executionID == executionID {
		active.cancel()
	}
	if done != nil {
		select {
		case <-done:
		case <-ctx.Done():
			return status_error.ChatHasActiveExecution
		}
	}
	return nil
}

// executionStartResult is the sending caller’s durable admission receipt.
type executionStartResult struct {
	// chat 是启动成功后已进入权威日志的对话索引。
	chat models.Chat
	// execution 是启动成功后已进入 running 状态的执行索引。
	execution models.Execution
	// err reports failure before the admission could be projected.
	err error
}

// finishExecution 在规范原生结果已保存后结算公开答复，再提交唯一的执行终态。
func (m *service) finishExecution(
	chat models.Chat,
	execution models.Execution,
	tools []ToolCapability,
	result agent.TurnResult,
	finished eventlog.ExecutionFinishedData,
) {
	// 终态结算不受本次用户停止信号影响，由 Core 生命周期控制退避和退出。
	m.executions.mutex.Lock()
	ctx := m.executions.lifecycleContext
	m.executions.mutex.Unlock()
	if m.workTickets != nil {
		for _, tool := range tools {
			if tool.finishTurn != nil {
				// 在释放执行占位后唤醒，终态投影失败时也能从原回执对账。
				defer m.workTickets.WakeCollaboration()
				break
			}
		}
	}
	if finished.Status == constants.ExecutionStatusCompleted {
		const deliveryAttempts = 4
		for _, tool := range tools {
			if tool.publishFinal == nil {
				continue
			}
			// 公开答复可以先提交，但完成提醒须等执行交出占位。
			ctx, publish := events.HoldCommitEvents(ctx)
			defer publish()
			if m.reconcileSteeredMainInput != nil && tool.canSteerBeforeReply != nil && result.Outcome != nil && len(result.Outcome.Turn.ConsumedInputIDs) > 1 {
				err := retryExecutionSettlement(ctx, deliveryAttempts, func(ctx context.Context) error {
					return m.reconcileSteeredMainInput(ctx, chat.ID, execution.ID)
				})
				if err != nil {
					logx.Warnf("reconcile steering before conversation answer: chat_id=%s execution_id=%s error=%v", chat.ID, execution.ID, err)
					if ctx.Err() != nil {
						// 启动恢复从已持久的原生终态继续交付，保留原执行待结算。
						return
					}
					finished = conversationReplyDeliveryFailure()
					break
				}
			}
			if err := retryExecutionSettlement(ctx, deliveryAttempts, func(ctx context.Context) error {
				if tool.RequireMainReceipt {
					return tool.publishFinal(ctx, nil)
				}
				return tool.publishFinal(ctx, func(ctx context.Context) (string, error) {
					return m.threads.DirectAnswer(ctx, chat.ID, execution.ID, result)
				})
			}); err != nil {
				logx.Warnf("publish completed conversation answer: chat_id=%s execution_id=%s error=%v", chat.ID, execution.ID, err)
				if ctx.Err() != nil {
					return
				}
				finished = conversationReplyDeliveryFailure()
				break
			}
		}
	}
	eventType := constants.ChatEventTypeExecutionCompleted
	if finished.Status == constants.ExecutionStatusFailed {
		eventType = constants.ChatEventTypeExecutionFailed
	} else if finished.Status == constants.ExecutionStatusCanceled {
		eventType = constants.ChatEventTypeExecutionCanceled
	}
	finished.RuntimeEndedAt = result.PromptReturnedAt
	terminalData := marshalData(finished)
	fact := chatservice.TerminalFact{
		Execution: execution,
		Type:      eventType,
		Data:      terminalData,
		Status:    finished.Status,
		ErrorCode: finished.ErrorCode,
	}
	m.executions.beginTerminalCommit(chat.ID, execution.ID)
	var commit chatservice.TerminalCommit
	err := retryExecutionSettlement(ctx, 0, func(ctx context.Context) error {
		var err error
		commit, err = m.journal.CommitTerminal(ctx, fact)
		return err
	})
	if err != nil {
		logx.Errorf("commit execution terminal: chat_id=%s execution_id=%s error=%v", chat.ID, execution.ID, err)
		m.executions.complete(chat.ID, execution.ID, nil)
		return
	}
	for _, tool := range tools {
		if tool.finishTurn == nil {
			continue
		}
		ctx, publish := events.HoldCommitEvents(context.Background())
		defer publish()
		if err := tool.finishTurn(ctx, finished); err != nil {
			logx.Warnf("settle work ticket turn: execution_id=%s error=%v", execution.ID, err)
		}
	}
	m.executions.complete(chat.ID, execution.ID, func() {
		m.journal.PublishTerminal(commit)
	})
}

// retryExecutionSettlement 在原执行所有者内重试可恢复的交付或终态写入；零上限表示跟随 Core 生命周期。
func retryExecutionSettlement(ctx context.Context, attempts int, operation func(context.Context) error) error {
	wait := 100 * time.Millisecond
	for i := 1; ; i++ {
		err := operation(ctx)
		if err == nil || (attempts > 0 && i == attempts) || !isRetryableExecutionSettlement(err) || ctx.Err() != nil {
			return err
		}
		timer := time.NewTimer(wait)
		select {
		case <-timer.C:
			wait = min(2*time.Second, 2*wait)
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		}
	}
}

func isRetryableExecutionSettlement(err error) bool {
	return errors.Is(err, context.DeadlineExceeded) ||
		util.HasStatusCode(err, status_error.ChatLogError) ||
		util.HasStatusCode(err, status_error.DatabaseError) ||
		util.HasStatusCode(err, status_error.DatabaseBusy) ||
		util.HasStatusCode(err, status_error.DatabaseOperationCancelled) ||
		util.HasStatusCode(err, status_error.ChatHasActiveExecution) ||
		util.HasStatusCode(err, status_error.CreateRequestInProgress)
}

func pendingExecutionRecovery(journal chatservice.Journal, chatID, executionID string) bool {
	recovery, ok := journal.(interface{ RecoveringExecution(string, string) bool })
	return ok && recovery.RecoveringExecution(chatID, executionID)
}

// conversationReplyDeliveryFailure 记录业务交付失败，已保存的原生完成回执继续可查。
func conversationReplyDeliveryFailure() eventlog.ExecutionFinishedData {
	return eventlog.ExecutionFinishedData{
		Status:             constants.ExecutionStatusFailed,
		ErrorCode:          status_error.ConversationReplyDeliveryFailed.Key(),
		FailureCode:        constants.RuntimeFailureCodeEventDelivery,
		ErrorMessageSource: constants.ErrorMessageSourceLocalized,
	}
}
