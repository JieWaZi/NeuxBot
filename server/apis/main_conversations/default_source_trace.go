package main_conversations

import (
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 获取工作来源执行轨迹
type GetMainConversationDefaultSourceExecutionTrace struct {
	ginx.MethodGet
	// 主体类型
	SubjectType string `in:"path" name:"subjectType" validate:"required,oneof=waker team"`
	// 主体标识
	SubjectID string `in:"path" name:"subjectId" validate:"required,max=32"`
	// 独立团队会话
	ConversationID string `in:"query" name:"conversationId" validate:"omitempty,len=32"`
	// 来源对话
	WorkChatID string `in:"path" name:"workChatId" validate:"required,max=32"`
	// 执行标识
	ExecutionID string `in:"path" name:"executionId" validate:"required,max=32"`
}

// Path 返回直接读取已授权来源的执行轨迹地址。
func (*GetMainConversationDefaultSourceExecutionTrace) Path() string {
	return "/:subjectType/:subjectId/sources/:workChatId/executions/:executionId/trace"
}

// supportsSourceTrace 仅接受默认来源和宿主为独立工单或伙伴委派分配的专属来源。
func supportsSourceTrace(work models.MainConversationWork) bool {
	delegation, delegated := strings.CutPrefix(work.ScopeKey, models.MainConversationDelegatedScopePrefix)
	return work.IsDefaultSource() || mainconversation.RoutedWorkTicketID(work.ScopeKey) != "" || delegated && delegation != ""
}

// Output 使用原来源记录的授权和当前执行者资格，读取该会话内的原执行。
// @err[ChatNotFound][40400000005][对话不存在]
// @err[ExecutionNotFound][40400000004][执行不存在]
// @err[AgentOperationForbidden][40300009001][来源不可用]
// @err[ChatLogError][50000000004][权威日志不可读]
func (g *GetMainConversationDefaultSourceExecutionTrace) Output(ctx *gin.Context) (interface{}, error) {
	request := selectConversation(ctx.Request.Context(), g.SubjectType, g.SubjectID, g.ConversationID)
	source, work, err := sourceChat(request, g.SubjectType, g.SubjectID, g.WorkChatID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	if source.ID != g.WorkChatID || !supportsSourceTrace(work) {
		return nil, ginx.WithStack(status_error.ChatNotFound.WithParams(map[string]any{"ChatID": g.WorkChatID}))
	}
	if err := global.MainConversationService.AuthorizeWorkActor(request, source); err != nil {
		return nil, ginx.WithStack(err)
	}
	// 用户直接打开原始记录时可看本来源详情。公开回件不能借此跨来源读取子工单。
	trace, err := messageview.ReadExecutionTrace(request, global.ConversationReader, source.ID, g.ExecutionID, true)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return trace, nil
}
