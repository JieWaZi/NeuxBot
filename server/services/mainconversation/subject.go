// Package mainconversation 管理主体主会话、授权工作来源及明确面向用户的发言。
package mainconversation

import (
	"context"
	"encoding/hex"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

type conversationSelectionKey struct{}

type conversationSelection struct {
	// kind identifies the subject category.
	kind string
	// subjectID identifies the owner used for membership checks.
	subjectID string
	// scopeID selects the independent conversation; empty selects the fixed conversation.
	scopeID string
}

// SelectConversation binds a public request to the chosen address under its subject.
func SelectConversation(ctx context.Context, kind, subjectID, scopeID string) context.Context {
	return context.WithValue(ctx, conversationSelectionKey{}, conversationSelection{kind: kind, subjectID: subjectID, scopeID: scopeID})
}

func selectedScope(ctx context.Context, kind, subjectID string) (string, bool) {
	selection, ok := ctx.Value(conversationSelectionKey{}).(conversationSelection)
	return selection.scopeID, ok && selection.kind == kind && selection.subjectID == subjectID
}

// Service 在接纳和重放时核对同一主体、工作范围与公开目标。
type Service struct {
	// store 保存会话、来源及已发送的消息。
	store controllers.MainConversationStore
	// tx 在同一持久提交中核对主体状态和操作收据。
	tx controllers.TransactionController
	// wakers 提供伙伴的实际身份。
	wakers controllers.WakerController
	// teams 提供团队的当前负责人。
	teams controllers.ChannelController
	// tickets 提供本主会话可选的原工单及接续授权。
	tickets controllers.WorkTicketStore
}

// New 把主会话接到 Core 现有的主体和事务所有者。
func New(store controllers.MainConversationStore, tx controllers.TransactionController, wakers controllers.WakerController, teams controllers.ChannelController, tickets ...controllers.WorkTicketStore) *Service {
	service := &Service{store: store, tx: tx, wakers: wakers, teams: teams}
	if len(tickets) != 0 {
		service.tickets = tickets[0]
	}
	return service
}

// subjectActor 核对主体仍存在并返回当前可开工的实际伙伴。
func (s *Service) subjectActor(ctx context.Context, kind, id string) (string, error) {
	if id == "" {
		return "", status_error.BadRequest
	}
	switch kind {
	case "waker":
		if err := s.wakers.CheckExists(ctx, id); err != nil {
			return "", err
		}
		return id, nil
	case "team":
		t, err := s.teams.Get(ctx, id)
		return t.LeadWakerID, err
	default:
		return "", status_error.BadRequest
	}
}

// Ensure 打开选中的公开地址。只读入口只需要知道主体存在。
func (s *Service) Ensure(ctx context.Context, kind, id string) (row models.MainConversation, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		if _, e := s.subjectActor(tx, kind, id); e != nil {
			return e
		}
		var e error
		row, e = s.ensureAddress(tx, kind, id)
		return e
	})
	return
}

// SendTarget 是一次发送打开的地址和执行者信息，只在本次请求中使用。
type SendTarget struct {
	// Conversation 是用户选择的固定或独立会话。
	Conversation models.MainConversation
	// Partner 是个人会话使用的伙伴资料，建档、配置和路由共用它。
	Partner models.Waker
	// LeadWakerID 是团队未点名且没有原来源时的默认接单人。
	LeadWakerID string
}

// OpenForSend 在打开地址时取得选人所需的信息。团队仅在确定实际成员后读取该成员的配置。
func (s *Service) OpenForSend(ctx context.Context, kind, id string) (target SendTarget, err error) {
	if id == "" {
		return target, status_error.BadRequest
	}
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		var e error
		if kind == "waker" {
			target.Partner, e = s.wakers.Get(tx, id)
		} else {
			target.LeadWakerID, e = s.subjectActor(tx, kind, id)
		}
		if e != nil {
			return e
		}
		target.Conversation, e = s.ensureAddress(tx, kind, id)
		return e
	})
	return
}

func (s *Service) ensureAddress(ctx context.Context, kind, id string) (models.MainConversation, error) {
	scope, selected := selectedScope(ctx, kind, id)
	if !selected || scope == "" {
		return s.store.Ensure(ctx, kind, id)
	}
	if kind != "team" || len(scope) != 32 {
		return models.MainConversation{}, status_error.BadRequest
	}
	if _, err := hex.DecodeString(scope); err != nil {
		return models.MainConversation{}, status_error.BadRequest
	}
	return s.store.EnsureTeamConversation(ctx, id, scope)
}
