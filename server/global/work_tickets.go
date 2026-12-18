package global

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
)

// WorkTicketService 管理原会话交办、尝试与工单报告。
var WorkTicketService *workticket.Service

func loadWorkTickets() {
	hub := EventHub
	WorkTicketService = workticket.New(controllers.NewWorkTicketController(DB), TransactionControllerManager, func(_ context.Context, address workticket.Address) {
		resource := events.Resource{Kind: string(address.Kind), ID: address.ID}
		_ = events.Emit(hub, constants.WorkTicketEventTopic, constants.WorkTicketChangedEvent, resource, struct{}{})
	}, MainConversationService.PublishDeletedOriginReport)
	WorkTicketService.SetDispatchFailureEnqueuer(EnqueueMainDispatchFailure)
}

// WakeWorkTicketCollaboration 让协作工作者重读刚提交的工单与团队权限。
func WakeWorkTicketCollaboration() {
	if WorkTicketService != nil {
		WorkTicketService.WakeCollaboration()
	}
}

// WorkTicketOriginChat 在普通会话入口一次读取并返回允许公开投递的原 Chat。
func WorkTicketOriginChat(ctx context.Context, id string) (models.Chat, error) {
	chat, err := ChatControllerManager.Get(ctx, id)
	if err == nil && chat.HiddenFromWakerHistory {
		return models.Chat{}, status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": id})
	}
	return chat, err
}

// ValidateWorkTicketOrigin 核验 HTTP 与事件订阅引用的原会话仍可访问。
func ValidateWorkTicketOrigin(ctx context.Context, address workticket.Address) error {
	_, err := workTicketOrigin(ctx, address)
	return err
}

// workTicketOrigin 在原会话入口做访问检查。主会话返回可直接用于公开通知的地址，普通会话使用工作日志。
func workTicketOrigin(ctx context.Context, address workticket.Address) (models.MainConversation, error) {
	switch address.Kind {
	case constants.WorkTicketOriginChat:
		_, err := WorkTicketOriginChat(ctx, address.ID)
		return models.MainConversation{}, err
	case constants.WorkTicketOriginMain:
		origin, err := MainConversationControllerManager.Get(ctx, address.ID)
		if err != nil {
			return origin, err
		}
		return origin, ValidateWorkTicketSubject(ctx, origin.SubjectType, origin.SubjectID)
	default:
		return models.MainConversation{}, status_error.BadRequest
	}
}

// ValidateWorkTicketSubject 按当前伙伴或团队核验活动查询和订阅主体，不创建新会话。
func ValidateWorkTicketSubject(ctx context.Context, kind, id string) error {
	switch kind {
	case "waker":
		return WakerControllerManager.CheckExists(ctx, id)
	case "team":
		_, err := ChannelControllerManager.Get(ctx, id)
		return err
	default:
		return status_error.BadRequest
	}
}
