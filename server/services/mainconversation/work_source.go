package mainconversation

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// ReserveWork 为主体当前有权接单的伙伴和本次授权范围预留工作 Chat。
func (s *Service) ReserveWork(ctx context.Context, kind, id, wakerID, scope string) (models.MainConversationWork, error) {
	return s.reserveWork(ctx, kind, id, wakerID, scope, "", "", false)
}

// ReserveConversationWork reserves the actual source under the public conversation that accepted the input.
func (s *Service) ReserveConversationWork(ctx context.Context, conv models.MainConversation, wakerID, scope string, directed bool) (models.MainConversationWork, error) {
	if conv.ID == "" || directed && conv.SubjectType != "team" {
		return models.MainConversationWork{}, status_error.BadRequest
	}
	return s.reserveWork(ctx, conv.SubjectType, conv.SubjectID, wakerID, scope, "", conv.ID, directed)
}

// ReserveUsableDefaultWork 确认当前来源的权威日志。确定损坏时只为后续输入保留新来源。
func (s *Service) ReserveUsableDefaultWork(ctx context.Context, conv models.MainConversation, wakerID string, directed bool,
	read func(context.Context, string) (models.Chat, error),
) (models.MainConversationWork, error) {
	work, err := s.ReserveConversationWork(ctx, conv, wakerID, DefaultWorkScope, directed)
	if err != nil {
		return work, err
	}
	chat, err := read(ctx, work.WorkChatID)
	var failure *chatstorage.LogReadError
	if errors.As(err, &failure) && failure.ChatID != work.WorkChatID {
		return work, err
	}
	switch {
	case err == nil:
		if chat.ID != work.WorkChatID || chat.WakerID != work.WakerID || !chat.HiddenFromWakerHistory {
			return work, status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": work.WorkChatID})
		}
		return work, nil
	case util.HasStatusCode(err, status_error.ChatNotFound):
		return work, nil // 已预留的来源允许等待首次物化。
	case !IsDefaultWorkCorruption(work.WorkChatID, err):
		return work, err
	}
	var replacement models.MainConversationWork
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		current, err := s.ReserveConversationWork(tx, conv, wakerID, DefaultWorkScope, directed)
		if err != nil {
			return err
		}
		if current.WorkChatID != work.WorkChatID {
			replacement = current
			return nil
		}
		replacement, err = s.store.ReplaceDefaultWork(tx, current)
		return err
	})
	return replacement, err
}

// IsDefaultWorkCorruption 判断日志故障是否确定属于指定的默认来源。
func IsDefaultWorkCorruption(chatID string, err error) bool {
	var failure *chatstorage.LogReadError
	return chatID != "" && util.HasStatusCode(err, status_error.ChatLogCorrupted) && (!errors.As(err, &failure) || failure.ChatID == chatID)
}

// DefaultSource 读取主会话现任伙伴的持久 Chat，首次执行前可以尚未分配。
func (s *Service) DefaultSource(ctx context.Context, conv models.MainConversation) (models.MainConversationWork, error) {
	actor, err := s.subjectActor(ctx, conv.SubjectType, conv.SubjectID)
	if err != nil {
		return models.MainConversationWork{}, err
	}
	return s.store.FindScopedWork(ctx, conv.ID, actor, DefaultWorkScope)
}

// ReserveExactWork 将已预留的执行来源绑定到当前有权接单的公开主体。
func (s *Service) ReserveExactWork(ctx context.Context, kind, id, wakerID, scope, chatID string) (models.MainConversationWork, error) {
	if len(chatID) != 32 {
		return models.MainConversationWork{}, status_error.BadRequest
	}
	return s.reserveWork(ctx, kind, id, wakerID, scope, chatID, "", false)
}

func (s *Service) reserveWork(ctx context.Context, kind, id, wakerID, scope, chatID, conversationID string, directed bool) (row models.MainConversationWork, err error) {
	if strings.TrimSpace(scope) == "" || wakerID == "" {
		return row, status_error.BadRequest
	}
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		actor, e := s.subjectActor(tx, kind, id)
		if e != nil {
			return e
		}
		if actor != wakerID {
			if !directed {
				return status_error.AgentOperationForbidden
			}
			members, e := s.teams.ListMembers(tx, id)
			if e != nil {
				return e
			}
			if !slices.ContainsFunc(members, func(member models.ChannelMember) bool { return member.WakerID == wakerID }) {
				return status_error.AgentOperationForbidden
			}
		}
		target := conversationID
		if target == "" {
			conv, e := s.store.Ensure(tx, kind, id)
			if e != nil {
				return e
			}
			target = conv.ID
		} else {
			conv, e := s.store.Get(tx, target)
			if e != nil {
				return e
			}
			if conv.SubjectType != kind || conv.SubjectID != id {
				return status_error.AgentOperationForbidden
			}
		}
		if chatID == "" {
			row, e = s.store.ReserveWork(tx, target, wakerID, scope)
		} else {
			row, e = s.store.ReserveExactWork(tx, target, wakerID, scope, chatID)
		}
		return e
	})
	return
}

// Source 只向本主体主会话提供其工作记录。
func (s *Service) Source(ctx context.Context, kind, id, chatID string) (models.MainConversationWork, error) {
	if _, err := s.subjectActor(ctx, kind, id); err != nil {
		return models.MainConversationWork{}, err
	}
	w, err := s.store.Work(ctx, chatID)
	if err != nil {
		return w, err
	}
	conv, err := s.store.Get(ctx, w.ConversationID)
	if err != nil {
		return models.MainConversationWork{}, err
	}
	scope, selected := selectedScope(ctx, kind, id)
	if conv.SubjectType != kind || conv.SubjectID != id || selected && conv.ScopeID != scope {
		return models.MainConversationWork{}, status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": chatID})
	}
	return w, nil
}

// WorkInputTriggers 读取已授权来源的主会话原输入。
func (s *Service) WorkInputTriggers(ctx context.Context, work models.MainConversationWork, inputIDs []string) ([]models.MainConversationMessage, error) {
	return s.store.WorkInputTriggers(ctx, work, inputIDs)
}

// WorkPublications 读取已授权来源的实际公开发言。
func (s *Service) WorkPublications(ctx context.Context, work models.MainConversationWork, executionIDs []string) ([]models.MainConversationMessage, error) {
	return s.store.WorkPublications(ctx, work, executionIDs)
}

// workConversation 读取来源与它所属的公开会话。
func (s *Service) workConversation(ctx context.Context, chatID string) (models.MainConversationWork, models.MainConversation, error) {
	w, err := s.store.Work(ctx, chatID)
	if err != nil {
		return w, models.MainConversation{}, err
	}
	conv, err := s.store.Get(ctx, w.ConversationID)
	return w, conv, err
}

// authorizedWork 确认原执行者仍有权在所属公开会话中使用工具。
func (s *Service) authorizedWork(ctx context.Context, chatID string) (models.MainConversationWork, models.MainConversation, error) {
	w, conv, err := s.workConversation(ctx, chatID)
	if err != nil {
		return w, conv, err
	}
	if conv.SubjectType == "team" {
		team, err := s.teams.Get(ctx, conv.SubjectID)
		if err != nil || team.AuthorizesWorkActor(w.WakerID, nil) {
			return w, conv, err
		}
		// 在任成员可完成之前接纳的交办；退出后，工作工具的读写权限同时终止。
		members, err := s.teams.ListMembers(ctx, conv.SubjectID)
		if err != nil || team.AuthorizesWorkActor(w.WakerID, members) {
			return w, conv, err
		}
	} else {
		actor, err := s.subjectActor(ctx, conv.SubjectType, conv.SubjectID)
		if err != nil || actor == w.WakerID {
			return w, conv, err
		}
	}
	return w, conv, status_error.AgentOperationForbidden
}

// ValidateWorkEntry 拒绝从普通聊天和其他入口直接向主会话来源写入执行。
func (s *Service) ValidateWorkEntry(ctx context.Context, chatID string, fromMain bool) error {
	if chatID == "" {
		if fromMain {
			return status_error.AgentOperationForbidden
		}
		return nil
	}
	_, bound, err := s.store.FindWork(ctx, chatID)
	if err != nil {
		return err
	}
	if bound != fromMain {
		return status_error.AgentOperationForbidden
	}
	return nil
}

// AuthorizeWorkActor 核对来源归属与仍有权在该来源执行的原伙伴。
func (s *Service) AuthorizeWorkActor(ctx context.Context, chat models.Chat) error {
	_, _, err := s.AuthorizeWorkActorSource(ctx, chat)
	return err
}

// AuthorizeWorkActorSource 在核对原伙伴权限时返回同一快照内的工作来源和公开会话。
func (s *Service) AuthorizeWorkActorSource(ctx context.Context, chat models.Chat) (work models.MainConversationWork, conversation models.MainConversation, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		var err error
		work, conversation, err = s.authorizedWork(tx, chat.ID)
		if err != nil {
			return err
		}
		if !chat.HiddenFromWakerHistory || work.WakerID != chat.WakerID {
			return status_error.AgentOperationForbidden
		}
		return nil
	})
	if err != nil {
		return models.MainConversationWork{}, models.MainConversation{}, err
	}
	return work, conversation, nil
}

// DefaultDispatchOrigin 核对本轮的默认 Chat 与公开输入绑定。删除后的绑定仍可读取原派工回执。
func (s *Service) DefaultDispatchOrigin(ctx context.Context, chatID, executionID, messageID string) (conv models.MainConversation, origin models.MainConversationMessage, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		work, conversation, err := s.authorizedWork(tx, chatID)
		if err != nil {
			return err
		}
		conv = conversation
		if work.ScopeKey != DefaultWorkScope {
			return status_error.AgentOperationForbidden
		}
		if messageID == "" {
			inputs, err := s.store.PublicExecutionInputs(tx, conv.ID, chatID, executionID)
			if err != nil {
				return err
			}
			switch len(inputs) {
			case 0:
				return status_error.AgentOperationForbidden
			case 1:
				origin = inputs[0]
				return nil
			default:
				return status_error.AgentInputInvalid.WithField("inputMessageId", "required when the turn has multiple public inputs")
			}
		}
		origin, err = s.Message(tx, conv.ID, messageID)
		if err != nil {
			return err
		}
		if origin.SourceChatID != chatID || origin.SourceExecutionID != executionID || origin.Role != "user" ||
			origin.DefaultConversation || origin.AdmissionPending {
			return status_error.AgentOperationForbidden
		}
		return nil
	})
	return
}

// WorkAdmission shares the final source authorization boundary for direct and queued inputs.
func (s *Service) WorkAdmission(kind, id string, work models.MainConversationWork, newAssignment bool,
	admit func(context.Context, func(context.Context) error) error,
) func(context.Context, func(context.Context) error) error {
	if kind != "team" {
		return admit
	}
	return func(ctx context.Context, commit func(context.Context) error) error {
		locked, release, err := teamwork.Acquire(ctx, id)
		if err != nil {
			return err
		}
		defer release()
		if newAssignment {
			team, err := s.teams.Get(locked, id)
			if err != nil {
				return err
			}
			if team.LeadWakerID != work.WakerID {
				return status_error.ChatReplyTargetUnavailable
			}
		}
		chat := models.Chat{ID: work.WorkChatID, WakerID: work.WakerID, HiddenFromWakerHistory: true}
		if err := s.AuthorizeWorkActor(locked, chat); err != nil {
			if util.HasStatusCode(err, status_error.AgentOperationForbidden) {
				return status_error.ChatReplyTargetUnavailable
			}
			return err
		}
		return admit(locked, commit)
	}
}
