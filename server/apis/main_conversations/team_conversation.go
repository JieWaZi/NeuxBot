package main_conversations

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 更新独立团队会话
type RenameTeamConversation struct {
	ginx.MethodPut
	// 团队标识
	TeamID string `in:"path" name:"teamId" validate:"required,max=32"`
	// 会话标识
	ConversationID string `in:"path" name:"conversationId" validate:"required,len=32"`
	// 标题修改
	Body TeamConversationTitle `in:"body"`
}

// 独立团队会话标题
type TeamConversationTitle struct {
	// 标题
	Title string `json:"title" validate:"required,max=120"`
}

func (*RenameTeamConversation) Path() string { return "/team/:teamId/conversations/:conversationId" }

func (op *RenameTeamConversation) Output(ctx *gin.Context) (interface{}, error) {
	if err := global.MainConversationControllerManager.RenameTeamConversation(ctx.Request.Context(), op.TeamID, op.ConversationID, op.Body.Title); err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}

// 删除独立团队会话
type DeleteTeamConversation struct {
	ginx.MethodDelete
	// 团队标识
	TeamID string `in:"path" name:"teamId" validate:"required,max=32"`
	// 会话标识
	ConversationID string `in:"path" name:"conversationId" validate:"required,len=32"`
}

func (*DeleteTeamConversation) Path() string { return "/team/:teamId/conversations/:conversationId" }

// Output 在同一提交边界核对正在其他来源接续的工作，再删除独立会话。
// @err[TeamConversationLinkedWorkActive][40900007213][仍有受托或已移交的工作]
func (op *DeleteTeamConversation) Output(httpCtx *gin.Context) (interface{}, error) {
	ctx, release, err := teamwork.Acquire(httpCtx.Request.Context(), op.TeamID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	defer release()
	store := global.MainConversationControllerManager
	ids, err := store.TeamConversationDeletionSources(ctx, op.TeamID, op.ConversationID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	options := chat.DeletionOptions{
		Scope: controllers.ChatDeletionScope{ConversationID: op.ConversationID},
		Check: func(tx context.Context) error {
			return store.CheckTeamConversationDeletion(tx, op.TeamID, op.ConversationID)
		},
	}
	err = global.ChatService.DeleteChatsAtomicallyChecked(ctx, ids, options, func(tx context.Context) error {
		for _, id := range ids {
			if err := global.WorkflowCreationControllerManager.DeleteCreationSessionsByChatID(tx, id); err != nil {
				return err
			}
		}
		return store.DeleteTeamConversation(tx, op.TeamID, op.ConversationID)
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}
