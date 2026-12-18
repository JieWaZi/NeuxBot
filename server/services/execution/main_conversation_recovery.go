package execution

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
)

// SourceRecovery 是普通 Chat 结算前核对工单与默认主会话交付的依赖。
type SourceRecovery struct {
	// StorageRoot 定位原工作来源的受管日志和操作门。
	StorageRoot string
	// Threads 用原生记录核对确切输入和输出。
	Threads *agent.ThreadLifecycle
	// Tickets 核对与当前执行绑定的工单接纳。
	Tickets *workticket.Service
	// MainSources 读取默认主会话来源绑定。
	MainSources *controllers.MainConversationController
	// MainInputs 核对宿主回件的原公开发言和耐久接纳身份。
	MainInputs *controllers.MainConversationInputController
	// MainMessages 发布主会话答复与工单报告。
	MainMessages MainConversationMessages
	// DefaultMainScope 标识可自动发布答复的默认来源。
	DefaultMainScope string
	// ReconcileSteering 在共享答复前发布已被同轮接受的输入。
	ReconcileSteering func(context.Context, string, string) error
}

// Recover 在宿主中断结算前确认原领域归属并交付确切结果。
func (r SourceRecovery) Recover(ctx context.Context, journal chatservice.Journal, source models.Chat, input eventlog.ExecutionCreatedData) (*eventlog.ExecutionFinishedData, bool, error) {
	finished, handled, err := recoverWorkTicketSource(ctx, r.StorageRoot, journal, r.Threads, r.Tickets, r.MainMessages, source, input)
	if err != nil || handled {
		return finished, handled, err
	}
	if !source.HiddenFromWakerHistory || r.MainSources == nil {
		return nil, false, nil
	}
	return r.recoverDefaultMainSource(ctx, source)
}

func (r SourceRecovery) recoverDefaultMainSource(ctx context.Context, source models.Chat) (*eventlog.ExecutionFinishedData, bool, error) {
	work, found, err := r.MainSources.FindWork(ctx, source.ID)
	if err != nil || !found || work.ScopeKey != r.DefaultMainScope {
		return nil, false, err
	}
	executionID := source.ActiveExecutionID
	complete, answer, err := r.Threads.RecoverCompletedAnswer(ctx, source.ID, executionID)
	if util.HasStatusCode(err, status_error.ChatLogNativeOutcomePending) {
		return nil, true, nil
	}
	if err != nil || !complete {
		return nil, true, err
	}
	if r.ReconcileSteering != nil {
		if err := r.ReconcileSteering(ctx, source.ID, executionID); err != nil {
			if ctx.Err() != nil || isRetryableExecutionSettlement(err) ||
				util.HasStatusCode(err, status_error.ChatLogCorrupted) || util.HasStatusCode(err, status_error.ChatLogIndexCorrupted) {
				return nil, true, err
			}
			finished := conversationReplyDeliveryFailure()
			return &finished, true, nil
		}
	}
	origin, err := r.MainSources.FindWorkflowInput(ctx, work.ConversationID, source.ID, executionID)
	if err != nil && !util.HasStatusCode(err, status_error.ChatReplyTargetUnavailable) {
		return nil, true, err
	}
	replyID := origin.ID
	if replyID == "" && r.MainInputs != nil {
		item, found, err := r.MainInputs.Get(ctx, work.ConversationID, executionID)
		if err != nil {
			return nil, true, err
		}
		if found && item.EntryPoint == models.MainConversationDispatchFailure && item.WorkChatID == source.ID &&
			item.ExecutionID == executionID && !item.HistoryRemoved {
			replyID = item.PublicReplyID
		}
	}
	finished := eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted}
	var fallback func(context.Context) (string, error)
	if origin.ID == "" || origin.DefaultConversation || origin.PartnerWakerID != "" {
		fallback = func(context.Context) (string, error) { return answer, nil }
	}
	// 重启后只剩工作来源和执行标识，补齐公开地址后沿用正常的交付路径。
	conv, err := r.MainSources.Get(ctx, work.ConversationID)
	if err != nil {
		return nil, true, err
	}
	if err := deliverDefaultMainAnswer(ctx, r.MainMessages, work.Turn(conv, executionID, replyID), fallback); err != nil {
		if ctx.Err() != nil || isRetryableExecutionSettlement(err) {
			return nil, true, err
		}
		finished = conversationReplyDeliveryFailure()
	}
	return &finished, true, nil
}
