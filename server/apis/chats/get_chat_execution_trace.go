package chats

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 获取执行轨迹
type GetChatExecutionTrace struct {
	ginx.MethodGet
	// 对话标识
	ChatID string `in:"path" name:"chatId" validate:"required,max=32"`
	// 执行标识
	ExecutionID string `in:"path" name:"executionId" validate:"required,max=32"`
	// 独立团队会话
	ConversationID string `in:"query" name:"conversationId" validate:"omitempty,len=32"`
}

// Path 返回单轮执行轨迹的读取地址。
func (*GetChatExecutionTrace) Path() string { return "/:chatId/executions/:executionId/trace" }

// Output 先核验会话归属，再按原执行索引读取单轮轨迹。
// @err[ChatNotFound][40400000005][对话不存在]
// @err[ExecutionNotFound][40400000004][执行不存在]
// @err[AgentOperationForbidden][40300009001][来源不可用]
// @err[ChatLogError][50000000004][权威日志不可读]
func (g *GetChatExecutionTrace) Output(ctx *gin.Context) (interface{}, error) {
	request := ctx.Request.Context()
	members, allowToolDetails, err := g.authorize(request)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	trace, err := messageview.ReadExecutionTrace(request, global.ConversationReader, g.ChatID, g.ExecutionID, allowToolDetails)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	for _, member := range members {
		child, readErr := messageview.ReadExecutionTrace(request, global.ConversationReader, member.chatID, member.executionID, false)
		if readErr != nil {
			if request.Err() != nil {
				return nil, ginx.WithStack(readErr)
			}
			trace.Coverage = constants.TraceCoveragePartial
			continue
		}
		trace.AppendMember(member.name, child)
	}
	if len(members) > 0 {
		trace.SortSpans()
	}
	return trace, nil
}

func (g *GetChatExecutionTrace) authorize(ctx context.Context) ([]traceMember, bool, error) {
	summary, err := global.ChatService.GetChatSummary(ctx, g.ChatID)
	if err != nil {
		return nil, false, err
	}
	chat := summary.Chat
	if chat.ID != g.ChatID || chat.HiddenFromWakerHistory != (g.ConversationID != "") {
		return nil, false, status_error.ChatNotFound.WithParams(map[string]any{"ChatID": g.ChatID})
	}
	if !chat.HiddenFromWakerHistory {
		return nil, true, nil
	}
	// 独立团队的公开发言只公开来源的时间线。成员页签则是用户直接打开的原始对话。
	var members []traceMember
	var allowToolDetails bool
	err = global.TransactionControllerManager.Transaction(ctx, func(tx context.Context) error {
		allowToolDetails = false
		if matched, err := g.authorizeThread(tx, controllers.NewChannelThreadController(global.DB), chat.WakerID); matched || err != nil {
			allowToolDetails = matched && err == nil
			return err
		}
		_, conversation, err := global.MainConversationService.AuthorizeWorkActorSource(tx, chat)
		if err != nil {
			return err
		}
		if conversation.SubjectType != "team" || conversation.ScopeID != g.ConversationID || conversation.ID != g.ConversationID {
			return status_error.ChatNotFound.WithParams(map[string]any{"ChatID": g.ChatID})
		}
		visible, err := global.MainConversationControllerManager.HasPublicExecution(tx, conversation.ID, g.ChatID, g.ExecutionID)
		if err != nil {
			return err
		}
		if !visible {
			return status_error.ExecutionNotFound.WithParams(map[string]any{"ExecutionID": g.ExecutionID})
		}
		members, err = g.authorizedMembers(tx, conversation.SubjectID)
		return err
	})
	return members, allowToolDetails, err
}
