package main_conversations

import (
	"context"
	"errors"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 团队会话历史操作
type ChangeTeamConversationHistory struct {
	// 请求方法
	ginx.MethodPost
	// 团队标识
	TeamID string `in:"path" name:"teamId" validate:"required,max=32"`
	// 独立会话标识
	ConversationID string `in:"query" name:"conversationId" validate:"omitempty,len=32"`
	// 请求体
	Body ChangeTeamConversationHistoryRequest `in:"body"`
}

// 团队会话历史请求
type ChangeTeamConversationHistoryRequest struct {
	// 会话操作
	Action string `json:"action" validate:"required,oneof=restart compact clear"`
	// 已确认的历史版本
	HistoryVersion int64 `json:"historyVersion" validate:"min=0"`
}

// 团队会话历史结果
type ChangeTeamConversationHistoryResponse struct {
	// 操作结果
	Result string `json:"result"`
	// 已压缩来源数
	Compacted int `json:"compacted,omitempty"`
	// 压缩失败来源数
	Failed int `json:"failed,omitempty"`
}

// Path 返回团队公开会话的历史管理接口。
func (*ChangeTeamConversationHistory) Path() string { return "/teams/:teamId/history" }

// Output 对指定团队会话执行已确认的历史操作。
func (o *ChangeTeamConversationHistory) Output(http *gin.Context) (interface{}, error) {
	ctx := selectConversation(http.Request.Context(), "team", o.TeamID, o.ConversationID)
	conv, err := global.MainConversationService.Ensure(ctx, "team", o.TeamID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	store := global.MainConversationControllerManager
	check := func(ctx context.Context) error {
		if _, err := store.Get(ctx, conv.ID); err != nil {
			return err
		}
		version, err := store.PartnerHistoryVersion(ctx, conv.ID)
		if err != nil {
			return err
		}
		if version != o.Body.HistoryVersion {
			return status_error.CreateRequestConflict
		}
		return store.GuardPartnerHistory(ctx, conv.ID)
	}
	withTeam := func(ctx context.Context, run func(context.Context) error) error {
		locked, release, err := teamwork.Acquire(ctx, o.TeamID)
		if err != nil {
			return err
		}
		defer release()
		return run(locked)
	}

	result := ChangeTeamConversationHistoryResponse{Result: ginx.Success}
	switch o.Body.Action {
	case "restart":
		err = withTeam(ctx, func(locked context.Context) error {
			return global.TransactionControllerManager.Transaction(locked, func(tx context.Context) error {
				if err := check(tx); err != nil {
					return err
				}
				works, err := store.TeamDefaultWorks(tx, conv.ID, false)
				if err != nil {
					return err
				}
				return store.RestartHistory(tx, conv, works)
			})
		})
	case "compact":
		compactor, ok := global.ExecutionService.(execution.ContextCompactor)
		if !ok {
			return nil, ginx.WithStack(status_error.RuntimeUnavailable)
		}
		err = withTeam(ctx, func(locked context.Context) error {
			if err := check(locked); err != nil {
				return err
			}
			works, err := store.TeamDefaultWorks(locked, conv.ID, false)
			if err != nil {
				return err
			}
			ids, err := compactableTeamChats(locked, conv, works)
			if err != nil {
				return err
			}
			if len(ids) == 0 {
				return status_error.RuntimePolicyUnsupported
			}
			// 同一队列锁覆盖整个原生操作，团队接纳、移交与历史操作不能插入。
			for _, id := range ids {
				chat, err := global.ChatService.LoadExecutionChat(locked, id)
				if err != nil {
					return err
				}
				work, owner, err := global.MainConversationService.AuthorizeWorkActorSource(locked, chat)
				if err != nil {
					return err
				}
				if owner.ID != conv.ID || work.ScopeKey != models.MainConversationDefaultScope {
					return status_error.CreateRequestConflict
				}
			}
			var failures error
			for _, id := range ids {
				if err := compactor.CompactChatContext(locked, id, o.TeamID); err != nil {
					failures = errors.Join(failures, err)
					result.Failed++
				} else {
					result.Compacted++
				}
			}
			// 原生压缩不可回滚，部分成功时返回实际结果。
			if result.Compacted == 0 {
				return failures
			}
			return nil
		})
	case "clear":
		works, err := store.TeamDefaultWorks(ctx, conv.ID, true)
		if err != nil {
			return nil, ginx.WithStack(err)
		}
		ids := make([]string, 0, len(works))
		for _, work := range works {
			ids = append(ids, work.WorkChatID)
		}
		err = global.ChatService.DeleteChatsAtomicallyChecked(ctx, ids, chatservice.DeletionOptions{
			PreserveActive: true,
			Commit:         withTeam,
			Check: func(tx context.Context) error {
				if err := check(tx); err != nil {
					return err
				}
				current, err := store.TeamDefaultWorks(tx, conv.ID, true)
				if err == nil && !slices.Equal(current, works) {
					return status_error.CreateRequestConflict
				}
				return err
			},
		}, func(tx context.Context) error {
			for _, work := range works {
				if work.ScopeKey == models.MainConversationDefaultScope {
					if _, err := store.ReplaceDefaultWork(tx, work); err != nil {
						return err
					}
				}
			}
			return store.ClearPartnerHistory(tx, conv, o.Body.HistoryVersion)
		})
		if err != nil {
			return nil, ginx.WithStack(err)
		}
	default:
		err = status_error.BadRequest
	}
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

func compactableTeamChats(ctx context.Context, conv models.MainConversation, works []models.MainConversationWork) ([]string, error) {
	if global.AgentThreads == nil || len(works) == 0 {
		return nil, nil
	}
	team, err := global.ChannelControllerManager.Get(ctx, conv.SubjectID)
	if err != nil {
		return nil, err
	}
	members, err := global.ChannelControllerManager.ListMembers(ctx, conv.SubjectID)
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, work := range works {
		if team.AuthorizesWorkActor(work.WakerID, members) && global.AgentThreads.CanCompact(ctx, work.WorkChatID) {
			ids = append(ids, work.WorkChatID)
		}
	}
	return ids, nil
}
