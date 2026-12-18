package mainconversation

import (
	"context"
	"errors"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// ReserveWork 为主体当前有权接单的伙伴和本次授权范围预留工作 Chat。
func (s *Service) ReserveWork(ctx context.Context, kind, id, wakerID, scope string) (models.MainConversationWork, error) {
	return s.reserveWork(ctx, kind, id, wakerID, scope, "")
}

// ReserveConversationWork 使用入口已解析的公开地址，只为团队选择核对负责人或点名成员。
func (s *Service) ReserveConversationWork(ctx context.Context, conv models.MainConversation, wakerID, scope string, directed bool) (row models.MainConversationWork, err error) {
	if conv.ID == "" || wakerID == "" || strings.TrimSpace(scope) == "" || directed && conv.SubjectType != "team" {
		return row, status_error.BadRequest
	}
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		if conv.SubjectType == "team" {
			lead, err := s.authorizeWorkOwner(tx, conv, wakerID)
			if err != nil {
				return err
			}
			if !directed && lead != wakerID {
				return status_error.AgentOperationForbidden
			}
		} else if conv.SubjectType != "waker" || conv.SubjectID != wakerID {
			return status_error.AgentOperationForbidden
		}
		var e error
		row, e = s.store.ReserveWork(tx, conv.ID, wakerID, scope)
		return e
	})
	return
}

// ReserveUsableDefaultWork 将默认来源和本次读取的 Chat 一起交给调用方。空 Chat 表示首次物化。
func (s *Service) ReserveUsableDefaultWork(ctx context.Context, conv models.MainConversation, wakerID string, directed bool,
	read func(context.Context, string) (models.Chat, error),
) (models.MainConversationWork, models.Chat, error) {
	work, err := s.ReserveConversationWork(ctx, conv, wakerID, DefaultWorkScope, directed)
	if err != nil {
		return work, models.Chat{}, err
	}
	return s.usableDefaultWork(ctx, conv, work, directed, read)
}

// ReservePartnerInbox 使用收件入口已读取的伙伴，始终投递到对方的固定个人会话。
func (s *Service) ReservePartnerInbox(ctx context.Context, recipient models.Waker, read func(context.Context, string) (models.Chat, error)) (models.MainConversationWork, models.Chat, error) {
	work, err := s.reserveFixedSource(ctx, "waker", recipient.ID, recipient.ID, DefaultWorkScope, "")
	if err != nil {
		return work, models.Chat{}, err
	}
	conv := models.MainConversation{ID: work.ConversationID, SubjectType: "waker", SubjectID: recipient.ID}
	return s.usableDefaultWork(ctx, conv, work, false, read)
}

// Assignment 是一次明确指向伙伴或团队的工作预留。名称用于移交通知，伙伴资料用于选取模型。
type Assignment struct {
	// Work 是接手人的独立工作来源。
	Work models.MainConversationWork
	// Partner 是实际执行的伙伴，团队由负责人接手。
	Partner models.Waker
	// Name 是用户指定的伙伴或团队名称。
	Name string
}

// ReserveAssignment 在委派或移交事务内确定一次接手人。两种交办都使用目标的固定主会话。
func (s *Service) ReserveAssignment(ctx context.Context, kind, id, scope string) (Assignment, error) {
	var target Assignment
	actor := id
	switch kind {
	case "team":
		team, err := s.teams.Get(ctx, id)
		if err != nil {
			return target, err
		}
		actor, target.Name = team.LeadWakerID, team.Name
	case "waker":
	default:
		return target, status_error.BadRequest
	}
	partner, err := s.wakers.Get(ctx, actor)
	if err != nil {
		return target, err
	}
	target.Partner = partner
	if kind == "waker" {
		target.Name = partner.Name
	}
	target.Work, err = s.reserveFixedSource(ctx, kind, id, actor, scope, "")
	return target, err
}

// usableDefaultWork 仅替换已确认损坏的默认来源。读日志在事务外，写入时再核对当前授权及来源标识。
func (s *Service) usableDefaultWork(ctx context.Context, conv models.MainConversation, work models.MainConversationWork, directed bool,
	read func(context.Context, string) (models.Chat, error),
) (models.MainConversationWork, models.Chat, error) {
	chat, err := readDefaultChat(ctx, work, read)
	if !IsDefaultWorkCorruption(work.WorkChatID, err) {
		return work, chat, err
	}
	var replacement models.MainConversationWork
	var created bool
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		current, err := s.ReserveConversationWork(tx, conv, work.WakerID, DefaultWorkScope, directed)
		if err != nil {
			return err
		}
		created = current.WorkChatID == work.WorkChatID
		if !created {
			replacement = current
			return nil
		}
		replacement, err = s.store.ReplaceDefaultWork(tx, current)
		return err
	})
	if err != nil {
		return work, models.Chat{}, err
	}
	if created {
		return replacement, models.Chat{}, nil
	}
	// 同时发来的另一条消息可能已经创建替代来源，不能把它当作空 Chat。
	chat, err = readDefaultChat(ctx, replacement, read)
	return replacement, chat, err
}

func readDefaultChat(ctx context.Context, work models.MainConversationWork, read func(context.Context, string) (models.Chat, error)) (models.Chat, error) {
	chat, err := read(ctx, work.WorkChatID)
	var failure *chatstorage.LogReadError
	if errors.As(err, &failure) && failure.ChatID != work.WorkChatID {
		return models.Chat{}, err
	}
	if util.HasStatusCode(err, status_error.ChatNotFound) {
		return models.Chat{}, nil
	}
	if err != nil {
		return models.Chat{}, err
	}
	if chat.ID != work.WorkChatID || chat.WakerID != work.WakerID || !chat.HiddenFromWakerHistory {
		return models.Chat{}, status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": work.WorkChatID})
	}
	return chat, nil
}

// IsDefaultWorkCorruption 判断日志故障是否确定属于指定的默认来源。
func IsDefaultWorkCorruption(chatID string, err error) bool {
	var failure *chatstorage.LogReadError
	return chatID != "" && util.HasStatusCode(err, status_error.ChatLogCorrupted) && (!errors.As(err, &failure) || failure.ChatID == chatID)
}

// DefaultSource 读取主会话现任伙伴的持久 Chat，首次执行前可以尚未分配。
func (s *Service) DefaultSource(ctx context.Context, conv models.MainConversation) (models.MainConversationWork, error) {
	// 个人地址的执行者就是已绑定的主体。团队负责人会变化，需要在读取快照内重新取得。
	actor := conv.SubjectID
	if conv.SubjectType != "waker" || actor == "" {
		var err error
		actor, err = s.subjectActor(ctx, conv.SubjectType, conv.SubjectID)
		if err != nil {
			return models.MainConversationWork{}, err
		}
	}
	return s.store.FindScopedWork(ctx, conv.ID, actor, DefaultWorkScope)
}

// ReserveExactWork 将已预留的执行来源绑定到当前有权接单的公开主体。
func (s *Service) ReserveExactWork(ctx context.Context, kind, id, wakerID, scope, chatID string) (models.MainConversationWork, error) {
	if len(chatID) != 32 {
		return models.MainConversationWork{}, status_error.BadRequest
	}
	return s.reserveWork(ctx, kind, id, wakerID, scope, chatID)
}

func (s *Service) reserveWork(ctx context.Context, kind, id, wakerID, scope, chatID string) (row models.MainConversationWork, err error) {
	if strings.TrimSpace(scope) == "" || wakerID == "" {
		return row, status_error.BadRequest
	}
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		actor, e := s.subjectActor(tx, kind, id)
		if e != nil {
			return e
		}
		if actor != wakerID {
			return status_error.AgentOperationForbidden
		}
		row, e = s.reserveFixedSource(tx, kind, id, wakerID, scope, chatID)
		return e
	})
	return
}

// reserveFixedSource 只负责把已选定的接单人和来源绑定到固定会话，不再选择主体。
func (s *Service) reserveFixedSource(ctx context.Context, kind, id, wakerID, scope, chatID string) (row models.MainConversationWork, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		conv, e := s.store.Ensure(tx, kind, id)
		if e != nil {
			return e
		}
		if chatID == "" {
			row, e = s.store.ReserveWork(tx, conv.ID, wakerID, scope)
		} else {
			row, e = s.store.ReserveExactWork(tx, conv.ID, wakerID, scope, chatID)
		}
		return e
	})
	return
}

// Source 按会话归属读取历史来源，当前负责人不决定历史归属。执行权限由接单入口处理。
func (s *Service) Source(ctx context.Context, kind, id, chatID string) (models.MainConversationWork, error) {
	w, conv, err := s.workConversation(ctx, chatID)
	if err != nil {
		return models.MainConversationWork{}, err
	}
	scope, selected := selectedScope(ctx, kind, id)
	if conv.SubjectType != kind || conv.SubjectID != id || selected && conv.ScopeID != scope {
		return models.MainConversationWork{}, status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": chatID})
	}
	return w, nil
}

// ConversationSource 读取已打开会话中的来源。引用和重投都已持有公开地址，不再按主体反查会话。
func (s *Service) ConversationSource(ctx context.Context, conversationID, chatID string) (models.MainConversationWork, error) {
	work, err := s.store.Work(ctx, chatID)
	if err != nil {
		return work, err
	}
	if work.ConversationID != conversationID {
		return models.MainConversationWork{}, status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": chatID})
	}
	return work, nil
}

// InputSource 从已排队的来源反查公开地址，主会话只读一次。移交续办另按原址核准。
// 此处确认队列归属，成员在等待期间可能变化，提交时由 WorkAdmission 核对接单资格。
func (s *Service) InputSource(ctx context.Context, item *models.MainConversationInput) (models.MainConversationWork, models.MainConversation, error) {
	work, conv, err := s.workConversation(ctx, item.WorkChatID)
	if err != nil {
		return work, conv, err
	}
	scope, selected := selectedScope(ctx, conv.SubjectType, conv.SubjectID)
	if conv.ID != item.ConversationID || selected && conv.ScopeID != scope {
		return work, conv, status_error.ChatNotFound
	}
	return work, conv, nil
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
	work, conv, err := s.workConversation(ctx, chatID)
	if err == nil {
		_, err = s.authorizeWorkOwner(ctx, conv, work.WakerID)
	}
	return work, conv, err
}

// authorizeWorkOwner 核对接单成员并返回同一份名册的默认负责人。离队后读写权限同时终止。
func (s *Service) authorizeWorkOwner(ctx context.Context, conv models.MainConversation, wakerID string) (string, error) {
	if conv.SubjectType == "team" {
		team, err := s.teams.Get(ctx, conv.SubjectID)
		if err != nil {
			return "", err
		}
		if team.AuthorizesWorkActor(wakerID, nil) {
			return team.LeadWakerID, nil
		}
		_, found, err := s.teams.FindMember(ctx, conv.SubjectID, wakerID)
		if err != nil {
			return "", err
		}
		if found {
			return team.LeadWakerID, nil
		}
	} else {
		actor, err := s.subjectActor(ctx, conv.SubjectType, conv.SubjectID)
		if err != nil {
			return "", err
		}
		if actor == wakerID {
			return actor, nil
		}
	}
	return "", status_error.AgentOperationForbidden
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

// authorizeTurn 使用宿主绑定的地址。个人身份由来源决定，团队工具在操作时检查当前成员资格。
func (s *Service) authorizeTurn(ctx context.Context, turn models.MainConversationTurn) (string, error) {
	conv, work := turn.Conversation, turn.Work
	if conv.ID == "" || work.ConversationID != conv.ID || work.WorkChatID == "" || work.WakerID == "" || turn.ExecutionID == "" {
		return "", status_error.AgentOperationForbidden
	}
	if conv.SubjectType == "team" {
		if lead, ok := teamwork.MainAdmissionLead(ctx, conv.SubjectID, work.WorkChatID, work.WakerID); ok {
			return lead, nil
		}
		return s.authorizeWorkOwner(ctx, conv, work.WakerID)
	}
	if conv.SubjectType != "waker" || work.WakerID != conv.SubjectID {
		return "", status_error.AgentOperationForbidden
	}
	return work.WakerID, nil
}

// DispatchOrigin 是工具调用一次解析出的发言身份和原话，只在这次调用内使用。
type DispatchOrigin struct {
	// Conversation 是用户输入所在的公开地址。
	Conversation models.MainConversation
	// Message 是本轮获准处理的原话。
	Message models.MainConversationMessage
	// actor 是默认 Chat 的实际执行者。
	actor string
	// lead 是该会话的负责人，个人会话为伙伴本人。
	lead string
}

// DefaultDispatchOrigin 只解析工具指定的原话。团队工具还需取得本次操作的成员资格和负责人。
func (s *Service) DefaultDispatchOrigin(ctx context.Context, turn models.MainConversationTurn, messageID string) (DispatchOrigin, error) {
	conv, work := turn.Conversation, turn.Work
	if work.ScopeKey != DefaultWorkScope {
		return DispatchOrigin{}, status_error.AgentOperationForbidden
	}
	lead, err := s.authorizeTurn(ctx, turn)
	if err != nil {
		return DispatchOrigin{}, err
	}
	from := DispatchOrigin{Conversation: conv, actor: work.WakerID, lead: lead}
	if messageID != "" {
		origin, err := s.store.Message(ctx, conv.ID, messageID)
		if err != nil {
			return DispatchOrigin{}, err
		}
		if !isPublicExecutionInput(origin, work.WorkChatID, turn.ExecutionID) {
			return DispatchOrigin{}, status_error.AgentOperationForbidden
		}
		from.Message = origin
		return from, nil
	}
	inputs, err := s.store.PublicExecutionInputs(ctx, conv.ID, work.WorkChatID, turn.ExecutionID)
	if err != nil {
		return DispatchOrigin{}, err
	}
	switch len(inputs) {
	case 0:
		return DispatchOrigin{}, status_error.AgentOperationForbidden
	case 1:
		from.Message = inputs[0]
		return from, nil
	default:
		return DispatchOrigin{}, status_error.AgentInputInvalid.WithField("inputMessageId", "required when the turn has multiple public inputs")
	}
}

func isPublicExecutionInput(origin models.MainConversationMessage, chatID, executionID string) bool {
	return origin.SourceChatID == chatID && origin.SourceExecutionID == executionID &&
		origin.Role == string(constants.MessageRoleUser) && !origin.DefaultConversation && !origin.AdmissionPending
}

// WorkAdmission 接收已经绑定的会话和来源。团队在接单时只查名册，新派工要求负责人，续聊允许原成员。
func (s *Service) WorkAdmission(conv models.MainConversation, work models.MainConversationWork, newAssignment bool,
	admit func(context.Context, func(context.Context) error) error,
) func(context.Context, func(context.Context) error) error {
	if conv.SubjectType != "team" {
		return admit
	}
	return func(ctx context.Context, commit func(context.Context) error) error {
		if conv.ID != work.ConversationID {
			return status_error.ChatReplyTargetUnavailable
		}
		locked, release, err := teamwork.Acquire(ctx, conv.SubjectID)
		if err != nil {
			return err
		}
		defer release()
		// 只读事务结束后再提交执行，数据库重试不会重复接纳。
		var lead string
		err = s.tx.Transaction(locked, func(tx context.Context) error {
			var err error
			lead, err = s.authorizeWorkOwner(tx, conv, work.WakerID)
			if err != nil {
				return err
			}
			if newAssignment && lead != work.WakerID {
				return status_error.ChatReplyTargetUnavailable
			}
			return nil
		})
		if util.HasStatusCode(err, status_error.AgentOperationForbidden) {
			return status_error.ChatReplyTargetUnavailable
		}
		if err != nil {
			return err
		}
		admission := teamwork.WithMainAdmission(locked, conv.SubjectID, work.WorkChatID, work.WakerID, lead)
		return admit(admission, commit)
	}
}
