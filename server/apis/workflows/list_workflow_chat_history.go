package workflows

import (
	"sort"

	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 列出创作聊天
type ListWorkflowChatHistory struct {
	ginx.MethodGet
	// 工作流标识
	ID string `in:"path" name:"id" validate:"required,max=32"`
}

// 创作聊天摘要
type WorkflowChatHistoryItem struct {
	// 创作会话
	SessionID string `json:"sessionId"`
	// 聊天标识
	ChatID string `json:"chatId"`
	// 聊天标题
	Title string `json:"title"`
	// 执行程序
	RuntimeID string `json:"runtimeId,omitempty"`
	// 模型标识
	ModelID string `json:"modelId,omitempty"`
	// 活动时间
	UpdatedAt int64 `json:"updatedAt"`
	// 等待处理
	Waiting bool `json:"waiting"`
	// 正在运行
	Running bool `json:"running"`
}

// 创作聊天列表
type WorkflowChatHistoryResponse struct {
	// 聊天列表
	Items []WorkflowChatHistoryItem `json:"items"`
}

// Path 返回工作流创作聊天导航的地址。
func (*ListWorkflowChatHistory) Path() string { return "/:id/chat-history" }

// Output 沿工作流创作关系批量读取 Chat 导航投影。
// [WorkflowNotFound][40400003001][工作流不存在]
func (o *ListWorkflowChatHistory) Output(ctx *gin.Context) (interface{}, error) {
	if _, err := global.WorkflowControllerManager.GetDefinition(ctx, o.ID); err != nil {
		return nil, ginx.WithStack(err)
	}
	sessions, err := global.WorkflowCreationControllerManager.ListCreationSessions(ctx, o.ID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	if global.ChatService != nil {
		projectCreationLinks(ctx.Request.Context(), global.ChatService, sessions)
	}
	ids := make([]string, 0, len(sessions))
	for _, session := range sessions {
		if session.ChatID != "" {
			ids = append(ids, session.ChatID)
		}
	}
	chats, err := global.ChatControllerManager.ListNavigationChats(ctx, ids)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	byID := make(map[string]models.Chat, len(chats))
	for _, chat := range chats {
		byID[chat.ID] = chat
	}
	items := make([]WorkflowChatHistoryItem, 0, len(chats))
	for _, session := range sessions {
		chat, ok := byID[session.ChatID]
		if !ok || chat.WakerID != session.WakerID {
			continue
		}
		items = append(items, WorkflowChatHistoryItem{
			SessionID: session.ID, ChatID: chat.ID, Title: chat.Title,
			RuntimeID: chat.LastRuntimeID, ModelID: chat.LastModel, UpdatedAt: chat.UpdatedAt,
			Waiting: chat.WaitingApproval || chat.WaitingElicitation, Running: chat.ActiveExecutionID != "",
		})
	}
	// 相同活动时间沿用创作关系的创建顺序及稳定标识顺序。
	sort.SliceStable(items, func(i, j int) bool { return items[i].UpdatedAt > items[j].UpdatedAt })
	return WorkflowChatHistoryResponse{Items: items}, nil
}
