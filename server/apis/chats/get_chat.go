package chats

import (
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 获取对话
type GetChat struct {
	ginx.MethodGet
	// 对话标识
	ChatID string `in:"path" name:"chatId" validate:"required"`
}

// Path 返回对话详情接口路径。
func (g *GetChat) Path() string {
	return "/:chatId"
}

// Output 返回不重放完整消息历史的查询摘要。
func (g *GetChat) Output(ctx *gin.Context) (interface{}, error) {
	detail, err := global.ChatService.GetChatSummary(ctx, g.ChatID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	// 跟踪事件的隐藏 Chat 保留执行伙伴，打开详情时沿用看板的团队归属。
	if detail.Chat.HiddenFromWakerHistory && detail.Chat.TeamID == "" {
		entry, err := global.WorkBoardControllerManager.ResolveWorkRef(ctx, models.WorkRef{Kind: constants.WorkOwnerKindChat, ID: detail.Chat.ID})
		if err != nil {
			return nil, ginx.WithStack(err)
		}
		if entry.Source == "automatic" && entry.WakerID == detail.Chat.WakerID {
			detail.Chat.TeamID = entry.ChannelID
		}
	}
	return detail, nil
}
