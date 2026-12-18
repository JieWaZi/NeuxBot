package global

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"golang.org/x/sync/semaphore"
)

// stopWorkTicketCollaboration 先结束委派恢复，再关闭其依赖的 Core 和会话存储。
var stopWorkTicketCollaboration func()

// StartWorkTicketCollaboration 启动当前工单服务的唯一工作者。调用返回的函数会等待工作者退出。
func StartWorkTicketCollaboration(ctx context.Context, core execution.Service) func() {
	wake := WorkTicketService.CollaborationWake()
	workerCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		runWorkTicketCollaboration(workerCtx, wake, core)
	}()
	return func() {
		cancel()
		<-done
	}
}

// ResolveWorkTicketDelegationTarget 固定明确子单对应的本地目标和独立工作来源。
func ResolveWorkTicketDelegationTarget(ctx context.Context, delegationID, kind, subjectID string, choice capability.WorkModelSelection) (workticket.DelegationTarget, error) {
	assignment, err := MainConversationService.ReserveAssignment(ctx, kind, subjectID, models.MainConversationDelegatedScopePrefix+delegationID)
	if err != nil {
		return workticket.DelegationTarget{}, err
	}
	target := workticket.DelegationTarget{Work: assignment.Work}
	var base execution.WorkOptions
	if choice.RuntimeID == "" && choice.Model != "" && kind == "team" {
		member, found, err := ChannelControllerManager.FindMember(ctx, subjectID, assignment.Work.WakerID)
		if err != nil {
			return target, err
		}
		if found {
			base = TeamMemberWorkOptions(member)
		}
	}
	target.Model, err = handoffModel(ctx, choice, assignment.Partner, base)
	if err != nil {
		return target, err
	}
	if kind == "waker" {
		target.PermissionLevel = assignment.Partner.DefaultPermissionLevel
	}
	return target, nil
}

func delegatedWorkOptions(ctx context.Context, ticket models.WorkTicket) (execution.WorkOptions, error) {
	var options execution.WorkOptions
	if ticket.OwnerKind == "team" {
		team, err := ChannelControllerManager.Get(ctx, ticket.OwnerID)
		if err != nil {
			return options, err
		}
		lead := team.AuthorizesWorkActor(ticket.OwnerWakerID, nil)
		if !lead && !ticket.Transferred {
			return options, status_error.WorkTicketAttemptUnavailable
		}
		// 点名或命中档位时模型随工单保存。仅在读取成员默认值或复核移交对象时查单个成员。
		if !lead || ticket.DelegationModel == nil {
			member, found, err := ChannelControllerManager.FindMember(ctx, team.ID, ticket.OwnerWakerID)
			if err != nil {
				return options, err
			}
			if !lead && !found {
				return options, status_error.WorkTicketAttemptUnavailable
			}
			if ticket.DelegationModel == nil && member.RuntimeID != "" {
				return TeamMemberWorkOptions(member), nil
			}
		}
	}
	if ticket.DelegationModel != nil {
		applyHandoffModel(&options, ticket.DelegationModel)
		return options, nil
	}
	return delegatedPartnerOptions(ctx, ticket.OwnerWakerID)
}

func delegatedPartnerOptions(ctx context.Context, wakerID string) (execution.WorkOptions, error) {
	var options execution.WorkOptions
	waker, err := WakerControllerManager.Get(ctx, wakerID)
	if err != nil {
		return options, err
	}
	return partnerModelOptions(ctx, waker.DefaultModel)
}

// runWorkTicketCollaboration 派发耐久子单并消费已结算的直接回件，直到 Core 结束。
func runWorkTicketCollaboration(ctx context.Context, wake <-chan struct{}, core execution.Service) {
	// 唯一工作者以已提交的变更唤醒，启动时也读取原待派发和待消费回件。
	const retryDelay = 5 * time.Second
	var retry <-chan time.Time
	for {
		retry = nil
		if drainWorkTicketCollaboration(ctx, core) {
			retry = time.After(retryDelay)
		}
		select {
		case <-ctx.Done():
			return
		case <-wake:
		case <-retry:
		}
	}
}

// drainWorkTicketCollaboration 先处理移交和旧执行，再派发新子单、继续私下答复、唤醒直属父单。
// 每一步只读已提交事实。某一步要求重试时仍需完成其他步骤，不能短路。
func drainWorkTicketCollaboration(ctx context.Context, core execution.Service) bool {
	transfers := drainTransferredWork(ctx, core)
	recovery := recoverCollaborationTurns(ctx, core)
	children := drainDelegations(ctx, core)
	replies := drainDelegationReplies(ctx, core)
	parents := drainDelegationParents(ctx, core)
	return transfers || recovery || children || replies || parents
}

// recoverCollaborationTurns 先补齐原地址的回件，避免从缺失投影推断尚未交付。
func recoverCollaborationTurns(ctx context.Context, core execution.Service) (retry bool) {
	if err := recoverWorkTicketOriginReplies(ctx); err != nil && ctx.Err() == nil {
		logx.Warnf("recover work ticket origin replies: error=%v", err)
		retry = true
	}
	if err := execution.RecoverOrdinaryWorkTicketReports(ctx, Config.ManagedFilesDirectory, ChatService, WorkTicketService); err != nil && ctx.Err() == nil {
		logx.Warnf("recover ordinary work ticket reports: error=%v", err)
		retry = true
	}
	if err := execution.ReconcileInactiveWorkTicketTurns(ctx, Config.ManagedFilesDirectory, ChatService, AgentThreads, WorkTicketService, MainConversationService, core); err != nil && ctx.Err() == nil {
		logx.Warnf("reconcile work ticket turns: error=%v", err)
		retry = true
	}
	return retry
}

const (
	// delegationPageSize 限制一次从持久队列读取的子单或父单数。
	delegationPageSize = 32
	// delegationStartLimit 限制并发准备工作区、连接和会话的来源数。已接纳的推理不持有这个名额。
	delegationStartLimit = 4
)

func drainDelegations(ctx context.Context, core execution.Service) (retry bool) {
	for after := ""; ctx.Err() == nil; {
		children, err := WorkTicketService.PendingDelegations(ctx, after, delegationPageSize)
		if err != nil {
			logx.Warnf("read pending delegated work: error=%v", err)
			retry = true
		}
		if runDelegationBatch(ctx, children, func(ctx context.Context, launch workticket.DelegationLaunch) bool {
			return startDelegation(ctx, core, launch)
		}) {
			retry = true
		}
		if len(children) < delegationPageSize {
			break
		}
		after = children[len(children)-1].Ticket.ID
	}
	return retry
}

// runDelegationBatch 只并行不同工作来源的启动。同一来源按原顺序进入，整页退出后才开始下一轮读取。
// 单个启动失败不取消其他子单，返回值只代表是否需要稍后重新扫描持久事实。
func runDelegationBatch(ctx context.Context, children []workticket.DelegationLaunch, start func(context.Context, workticket.DelegationLaunch) bool) bool {
	if len(children) < 2 {
		return len(children) == 1 && ctx.Err() == nil && start(ctx, children[0])
	}
	bySource := make(map[string][]int, len(children))
	var order []string
	for i, child := range children {
		id := child.Ticket.WorkChatID
		if bySource[id] == nil {
			order = append(order, id)
		}
		bySource[id] = append(bySource[id], i)
	}
	slots := semaphore.NewWeighted(delegationStartLimit)
	var starts sync.WaitGroup
	var retry atomic.Bool
	for _, id := range order {
		if slots.Acquire(ctx, 1) != nil {
			break
		}
		starts.Go(func() {
			defer slots.Release(1)
			for _, i := range bySource[id] {
				if ctx.Err() != nil {
					return
				}
				if start(ctx, children[i]) {
					retry.Store(true)
				}
			}
		})
	}
	starts.Wait()
	return retry.Load()
}

// startDelegation 对接纳中断先查原回执。新启动使用目标自己的配置，明确拒绝才向父单回件。
func startDelegation(ctx context.Context, core execution.Service, launch workticket.DelegationLaunch) bool {
	if reconcileDelegationAdmission(ctx, core, launch.Ticket) {
		return true
	}
	options, err := delegatedWorkOptions(ctx, launch.Ticket)
	if err == nil {
		err = execution.StartDelegatedWork(ctx, core, launch, options, MainConversationService, ChatService.ReadExecution, delegatedPartnerOptions)
	}
	if err == nil || ctx.Err() != nil {
		return false
	}
	logx.Warnf("start delegated work: ticket_id=%s error=%v", launch.Ticket.ID, err)
	settled, settleErr := WorkTicketService.BlockRejectedDelegation(ctx, launch, err)
	if settleErr != nil {
		logx.Warnf("settle rejected delegation: ticket_id=%s error=%v", launch.Ticket.ID, settleErr)
	}
	return !settled
}

// drainDelegationReplies 将直属委派人的私下答复投给原提问单，不越级唤醒祖先。
func drainDelegationReplies(ctx context.Context, core execution.Service) (retry bool) {
	if err := WorkTicketService.ReadyDelegationReplies(ctx, func(launch workticket.DelegationReplyLaunch) error {
		if launch.Ticket.PendingExecutionID == launch.Reply.ID && reconcileDelegationAdmission(ctx, core, launch.Ticket) {
			retry = true
			return nil
		}
		if core.IsExecutionActive(launch.Ticket.WorkChatID, launch.Reply.ExecutionID) {
			retry = true
			return nil
		}
		previous, err := ChatService.ReadExecution(ctx, launch.Ticket.WorkChatID, launch.Reply.ExecutionID)
		if err == nil {
			err = execution.ResumeDelegatedQuestion(ctx, core, launch, previous, MainConversationService)
		}
		if err != nil && ctx.Err() == nil {
			logx.Warnf("resume work after direct question reply: ticket_id=%s error=%v", launch.Ticket.ID, err)
			settled, settleErr := WorkTicketService.BlockRejectedDelegationReply(ctx, launch, err)
			if settleErr != nil {
				logx.Warnf("settle rejected delegation reply: ticket_id=%s error=%v", launch.Ticket.ID, settleErr)
			}
			retry = retry || !settled
		}
		return nil
	}); err != nil && ctx.Err() == nil {
		logx.Warnf("read pending delegated question replies: error=%v", err)
		retry = true
	}
	return retry
}

// drainDelegationParents 只续跑已收齐本代直属回件且上轮执行已退出的父单。
func drainDelegationParents(ctx context.Context, core execution.Service) (retry bool) {
	for after := ""; ctx.Err() == nil; {
		parents, err := WorkTicketService.ReadyDelegationParents(ctx, after, delegationPageSize)
		if err != nil {
			logx.Warnf("read delegated replies ready for consumption: error=%v", err)
			retry = true
		}
		for _, parent := range parents {
			ticket := parent.Ticket
			after = ticket.ID
			if reconcileDelegationAdmission(ctx, core, ticket) {
				retry = true
				continue
			}
			if core.IsExecutionActive(ticket.WorkChatID, ticket.CurrentExecutionID) {
				retry = true
				continue
			}
			previous, err := ChatService.ReadExecution(ctx, ticket.WorkChatID, ticket.CurrentExecutionID)
			if err == nil {
				err = execution.ResumeDelegatingWork(ctx, core, parent, previous, MainConversationService)
			}
			if err != nil && ctx.Err() == nil {
				logx.Warnf("resume work with direct delegated results: ticket_id=%s error=%v", ticket.ID, err)
				settled, settleErr := execution.SettleRejectedDelegationWake(ctx, WorkTicketService, parent, err, Config.ManagedFilesDirectory, ChatService, MainConversationService)
				if settleErr != nil {
					logx.Warnf("settle rejected delegation wake: ticket_id=%s error=%v", ticket.ID, settleErr)
				}
				retry = retry || !settled
			}
		}
		if len(parents) < delegationPageSize {
			break
		}
	}
	return retry
}

func reconcileDelegationAdmission(ctx context.Context, core execution.Service, ticket models.WorkTicket) bool {
	if ticket.PendingExecutionID == "" {
		return false
	}
	if !core.IsExecutionActive(ticket.WorkChatID, ticket.PendingExecutionID) {
		if err := WorkTicketService.ReconcileDelegationAdmission(ctx, ticket, ChatService.ReadSubmission); err != nil && ctx.Err() == nil {
			logx.Warnf("reconcile delegated admission: ticket_id=%s execution_id=%s error=%v", ticket.ID, ticket.PendingExecutionID, err)
		}
	}
	return true
}
