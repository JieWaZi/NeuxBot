package global

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
)

// TransferWorkTicket 处理经过本机用户认证的转交请求，提交后才取消旧执行并唤醒调度。
func TransferWorkTicket(ctx context.Context, command workticket.TransferInput) (models.WorkTicketTransfer, error) {
	origin, err := workTicketOrigin(ctx, command.Address)
	if err != nil {
		return models.WorkTicketTransfer{}, err
	}
	command.ResolveTarget = func(tx context.Context, executionID string) (models.MainConversationWork, string, error) {
		target, err := MainConversationService.ReserveAssignment(tx, command.OwnerKind, command.OwnerID, "transfer:"+executionID)
		if err != nil {
			return models.MainConversationWork{}, "", err
		}
		// 本机配置不可用时整笔转交回滚，原执行仍然有效。
		options, err := transferTargetOptions(tx, command.OwnerKind, command.OwnerID, target.Partner)
		if err != nil {
			return models.MainConversationWork{}, "", err
		}
		options.PermissionLevel = constants.PermissionLevelDefault
		_, err = execution.FreezeContinuationOptions(tx, ExecutionService, models.Chat{}, false, options)
		return target.Work, target.Name, err
	}
	if command.Address.Kind == constants.WorkTicketOriginMain {
		command.RecordNotice = func(tx context.Context, receipt models.WorkTicketTransfer) error {
			return recordWorkTicketTransferNotice(tx, origin, receipt)
		}
	}
	receipt, err := WorkTicketService.Transfer(ctx, command)
	if err != nil {
		return receipt, err
	}
	if receipt.PreviousExecutionID != "" {
		ExecutionService.CancelExecution(receipt.PreviousWorkChatID, receipt.PreviousExecutionID)
	}
	if err := publishOrdinaryTransferNotice(ctx, command.Address, receipt); err != nil {
		logx.Warnf("publish work ticket transfer notice: ticket_id=%s error=%v", receipt.TicketID, err)
	}
	WakeWorkTicketCollaboration()
	return receipt, nil
}

// transferTargetOptions 只读取团队负责人可能配置的专用模型。伙伴默认值来自预留时取得的资料。
func transferTargetOptions(ctx context.Context, kind, id string, partner models.Waker) (execution.WorkOptions, error) {
	if kind == "team" {
		member, _, err := ChannelControllerManager.FindMember(ctx, id, partner.ID)
		if err != nil {
			return execution.WorkOptions{}, err
		}
		if member.RuntimeID != "" {
			return TeamMemberWorkOptions(member), nil
		}
	}
	return partnerModelOptions(ctx, partner.DefaultModel)
}

// transferredWorkOptions 供异步派发使用，按工单记录的接手人读取其可用配置。
func transferredWorkOptions(ctx context.Context, core execution.Service, ticket models.WorkTicket) (execution.WorkOptions, error) {
	options, err := delegatedWorkOptions(ctx, ticket)
	if err != nil {
		return options, err
	}
	options.PermissionLevel = ticket.PermissionLevel
	return execution.FreezeContinuationOptions(ctx, core, models.Chat{}, false, options)
}

func drainTransferredWork(ctx context.Context, core execution.Service) (retry bool) {
	const pageSize = 32
	for after := ""; ctx.Err() == nil; {
		launches, err := WorkTicketService.PendingTransfers(ctx, after, pageSize)
		if err != nil {
			logx.Warnf("read pending work ticket transfers: error=%v", err)
			return true
		}
		for _, launch := range launches {
			after = launch.Ticket.ID
			if launch.Receipt.PreviousExecutionID != "" {
				core.CancelExecution(launch.Receipt.PreviousWorkChatID, launch.Receipt.PreviousExecutionID)
			}
			address := workticket.Address{Kind: launch.Ticket.OriginKind, ID: launch.Ticket.OriginID}
			if err := publishOrdinaryTransferNotice(ctx, address, launch.Receipt); err != nil {
				logx.Warnf("publish work ticket transfer notice: ticket_id=%s error=%v", launch.Ticket.ID, err)
				retry = true
				continue
			}
			options, err := transferredWorkOptions(ctx, core, launch.Ticket)
			if err == nil {
				err = execution.StartTransferredWork(ctx, core, launch, options, MainConversationService)
			}
			if err != nil && ctx.Err() == nil {
				logx.Warnf("start transferred work: ticket_id=%s error=%v", launch.Ticket.ID, err)
				blocked, err := WorkTicketService.BlockTransfer(ctx, launch, err)
				if err != nil {
					logx.Warnf("block transferred work: ticket_id=%s error=%v", launch.Ticket.ID, err)
				}
				retry = retry || !blocked
			}
		}
		if len(launches) < pageSize {
			break
		}
	}
	return retry
}
