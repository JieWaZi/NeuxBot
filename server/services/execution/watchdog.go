package execution

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

type watchdogPolicy struct {
	// interval 是宿主检查在途执行的间隔。
	interval time.Duration
	// maxQuiet 是两次 CLI 执行事件之间允许的最长静默时间。
	maxQuiet time.Duration
}

func defaultWatchdogPolicy() watchdogPolicy {
	return watchdogPolicy{interval: 15 * time.Second, maxQuiet: 30 * time.Minute}
}

type watchdogAttempt struct {
	// mutex 保证进展、等待、停止记录和原生返回按顺序处理。
	mutex sync.Mutex
	// chatID 标识承载该次原生调用的 Chat。
	chatID string
	// executionID 标识原执行和可能绑定的工单尝试。
	executionID string
	// context 接收执行占位的生命周期信号，包括用户主动取消。
	context context.Context
	// cancel 只取消该占位绑定的原生执行。
	cancel context.CancelFunc
	// guard 核对执行仍持有对应的耐久工单尝试。
	guard func(context.Context, func() error) error
	// lastActivity 从执行获准启动、最近收到 CLI 事件或结束用户等待时起算静默。
	lastActivity time.Time
	// waiting 记录尚未解决的并发用户交互数。
	waiting int
	// finished 表示原生调用已返回，业务结算期间退出巡检。
	finished bool
	// requested 保留首个已持久化的停止请求，直到执行结算。
	requested eventlog.WatchdogStopRequestedData
}

// startWatchdog 从原生输入获准提交时开始计算静默。
func (r *executionRegistry) startWatchdog(chatID, executionID string, guard func(context.Context, func() error) error) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	active := r.active[chatID]
	if active.executionID != executionID || active.watchdog != nil {
		return
	}
	active.watchdog = &watchdogAttempt{chatID: chatID, executionID: executionID, context: active.context, cancel: active.cancel,
		guard: guard, lastActivity: r.watchdogNow()}
	r.active[chatID] = active
}

func (r *executionRegistry) watchdogFor(chatID, executionID string) *watchdogAttempt {
	if r == nil {
		return nil
	}
	r.mutex.Lock()
	defer r.mutex.Unlock()
	active := r.active[chatID]
	if active.executionID != executionID {
		return nil
	}
	return active.watchdog
}

func (r *executionRegistry) observeWatchdog(chatID, executionID string) {
	attempt := r.watchdogFor(chatID, executionID)
	if attempt == nil {
		return
	}
	attempt.mutex.Lock()
	defer attempt.mutex.Unlock()
	if attempt.finished || attempt.requested.ReasonCode != "" {
		return
	}
	attempt.lastActivity = r.watchdogNow()
}

// pauseWatchdog 在向用户展示待办前暂停巡检，并与宿主停止请求竞争同一把锁。
func (r *executionRegistry) pauseWatchdog(chatID, executionID string) (func(), bool) {
	attempt := r.watchdogFor(chatID, executionID)
	if attempt == nil {
		return func() {}, true
	}
	attempt.mutex.Lock()
	defer attempt.mutex.Unlock()
	if attempt.finished || attempt.requested.ReasonCode != "" || attempt.context.Err() != nil {
		return func() {}, false
	}
	attempt.waiting++
	return func() {
		attempt.mutex.Lock()
		defer attempt.mutex.Unlock()
		attempt.waiting--
		if attempt.waiting == 0 {
			attempt.lastActivity = r.watchdogNow()
		}
	}, true
}

func (r *executionRegistry) finishWatchdog(chatID, executionID string) eventlog.WatchdogStopRequestedData {
	attempt := r.watchdogFor(chatID, executionID)
	if attempt == nil {
		return eventlog.WatchdogStopRequestedData{}
	}
	attempt.mutex.Lock()
	defer attempt.mutex.Unlock()
	attempt.finished = true
	return attempt.requested
}

func (r *executionRegistry) watchExecutions(ctx context.Context) {
	ticker := time.NewTicker(r.watchdogPolicy.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			r.checkWatchdogs()
		}
	}
}

func (r *executionRegistry) checkWatchdogs() {
	for _, attempt := range r.watchdogCandidates() {
		r.requestWatchdogStop(attempt)
	}
}

func (r *executionRegistry) watchdogCandidates() []*watchdogAttempt {
	r.mutex.Lock()
	active := make([]*watchdogAttempt, 0, len(r.active))
	for _, execution := range r.active {
		if execution.watchdog != nil {
			active = append(active, execution.watchdog)
		}
	}
	r.mutex.Unlock()
	now := r.watchdogNow()
	candidates := active[:0]
	for _, attempt := range active {
		attempt.mutex.Lock()
		reason := attempt.stopReason(now, r.watchdogPolicy)
		attempt.mutex.Unlock()
		if reason != "" {
			candidates = append(candidates, attempt)
		}
	}
	return candidates
}

func (a *watchdogAttempt) stopReason(now time.Time, policy watchdogPolicy) string {
	if a.finished || a.waiting > 0 || a.context.Err() != nil || a.requested.ReasonCode != "" {
		return ""
	}
	if now.Sub(a.lastActivity) >= policy.maxQuiet {
		return status_error.RuntimeWatchdogStall.Key()
	}
	return ""
}

func (r *executionRegistry) requestWatchdogStop(attempt *watchdogAttempt) {
	if r.recordWatchdogStop == nil || r.watchdogFor(attempt.chatID, attempt.executionID) != attempt {
		return
	}
	attempt.mutex.Lock()
	defer attempt.mutex.Unlock()
	if attempt.stopReason(r.watchdogNow(), r.watchdogPolicy) == "" {
		return
	}
	stop := func() error {
		now := r.watchdogNow()
		reason := attempt.stopReason(now, r.watchdogPolicy)
		if reason == "" {
			return nil
		}
		fact := eventlog.WatchdogStopRequestedData{ExecutionID: attempt.executionID, ReasonCode: reason,
			RequestedAt: now.UnixMilli(), LastProgressAt: attempt.lastActivity.UnixMilli()}
		if err := r.recordWatchdogStop(attempt.chatID, fact); err != nil {
			return err
		}
		attempt.requested = fact
		// Only the original reservation accepts this signal. The native owner retains
		// the seat until its outcome (or transport retirement) is settled.
		attempt.cancel()
		return nil
	}
	var err error
	if attempt.guard == nil {
		err = stop()
	} else {
		err = attempt.guard(attempt.context, stop)
	}
	if errors.Is(err, status_error.WorkTicketAttemptUnavailable) {
		attempt.finished = true
	} else if err != nil {
		logx.Warnf("record execution watchdog stop: chat_id=%s execution_id=%s error=%v", attempt.chatID, attempt.executionID, err)
	}
}

func watchdogExecutionOutcome(outcome nativeExecutionStatus, result agent.TurnResult, stop eventlog.WatchdogStopRequestedData) nativeExecutionStatus {
	if stop.ReasonCode == "" || outcome.status == constants.ExecutionStatusCompleted {
		return outcome
	}
	confirmed := result.Outcome != nil && result.Outcome.Turn.Status == acpmeta.NativeTurnCancelled
	if confirmed || outcome.status == constants.ExecutionStatusCanceled || result.Outcome == nil {
		outcome.status = constants.ExecutionStatusFailed
		outcome.code = stop.ReasonCode
		outcome.messageSource = constants.ErrorMessageSourceLocalized
		outcome.message = ""
		outcome.params = map[string]interface{}{"Confirmed": confirmed, "Settled": true}
	}
	return outcome
}
