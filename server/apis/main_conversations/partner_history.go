// Package main_conversations 提供伙伴和团队主会话入口。
package main_conversations

import (
	"context"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 更新伙伴主会话历史请求
type ChangePartnerConversationHistoryRequest struct {
	// 会话操作
	Action string `json:"action" validate:"required,oneof=restart clear"`
	// 已确认的历史版本
	HistoryVersion int64 `json:"historyVersion" validate:"min=0"`
	// 已确认的默认来源
	DefaultSourceID string `json:"defaultSourceId,omitempty" validate:"omitempty,len=32"`
}

// 更新伙伴主会话历史
type ChangePartnerConversationHistory struct {
	// 请求方法
	ginx.MethodPost
	// 主体类型
	SubjectType string `in:"path" name:"subjectType" validate:"required,oneof=waker"`
	// 伙伴标识
	SubjectID string `in:"path" name:"subjectId" validate:"required,max=32"`
	// 会话操作
	Body ChangePartnerConversationHistoryRequest `in:"body"`
}

// Path 定位伙伴的默认来源及主会话历史。
func (*ChangePartnerConversationHistory) Path() string { return "/:subjectType/:subjectId/history" }

// Output 按用户确认的快照切换空白默认来源或删除主会话历史。
func (op *ChangePartnerConversationHistory) Output(http *gin.Context) (interface{}, error) {
	ctx := http.Request.Context()
	conv, err := global.MainConversationService.Ensure(ctx, op.SubjectType, op.SubjectID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	store := global.MainConversationControllerManager
	check := func(ctx context.Context) error {
		version, err := store.PartnerHistoryVersion(ctx, conv.ID)
		if err != nil {
			return err
		}
		if version != op.Body.HistoryVersion {
			return status_error.CreateRequestConflict
		}
		work, err := global.MainConversationService.DefaultSource(ctx, conv)
		if err != nil {
			return err
		}
		if work.WorkChatID != op.Body.DefaultSourceID {
			return status_error.CreateRequestConflict
		}
		return store.GuardPartnerHistory(ctx, conv.ID)
	}
	restart := func(ctx context.Context) error {
		work, err := global.MainConversationService.DefaultSource(ctx, conv)
		if err != nil || work.WorkChatID == "" {
			return err
		}
		_, err = store.ReplaceDefaultWork(ctx, work)
		if err == nil {
			store.PublishPartnerDefaultChanged(ctx, conv)
		}
		return err
	}
	switch op.Body.Action {
	case "restart":
		err = global.TransactionControllerManager.Transaction(ctx, func(tx context.Context) error {
			if err := check(tx); err != nil {
				return err
			}
			return restart(tx)
		})
	case "clear":
		var sources []string
		sources, err = store.PartnerDefaultChatIDs(ctx, conv.ID, op.SubjectID)
		if err != nil {
			break
		}
		err = global.ChatService.DeleteChatsAtomicallyChecked(ctx, sources, chatservice.DeletionOptions{
			PreserveActive: true,
			Check: func(tx context.Context) error {
				if err := check(tx); err != nil {
					return err
				}
				current, err := store.PartnerDefaultChatIDs(tx, conv.ID, op.SubjectID)
				if err == nil && !slices.Equal(current, sources) {
					return status_error.CreateRequestConflict
				}
				return err
			},
		}, func(tx context.Context) error {
			if err := restart(tx); err != nil {
				return err
			}
			return store.ClearPartnerHistory(tx, conv, op.Body.HistoryVersion)
		})
	default:
		err = status_error.BadRequest
	}
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}
