package global

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
)

// validateWorkIntent 在执行准备前分别核对主会话来源和知识维护工作的准入。
func validateWorkIntent(ctx context.Context, intent execution.WorkIntent) error {
	chatID := intent.Chat.ChatID
	if spec := intent.Chat.Create; intent.Input.Actor == constants.WakerOnboardingActor && spec != nil && spec.HiddenFromWakerHistory {
		chatID = (requestidempotency.Identity{ID: intent.ClientRequestID}).ResourceID("chat", spec.WakerID)
	}
	if err := MainConversationService.ValidateWorkEntry(ctx, chatID, intent.Options.EntryPoint == execution.MainConversationEntryPoint || intent.Options.EntryPoint == execution.MainConversationSourceEntryPoint); err != nil {
		return err
	}
	if KnowledgeService == nil {
		return nil
	}
	return KnowledgeService.ValidateWorkIntent(ctx, intent)
}

// acquireOrdinaryTeamChatInput 核对普通团队 Chat 的执行伙伴仍有资格接受后续输入。
func acquireOrdinaryTeamChatInput(ctx context.Context, chatID string) (context.Context, func(), error) {
	chat, err := ChatControllerManager.Get(ctx, chatID)
	if util.HasStatusCode(err, status_error.ChatNotFound) || err == nil && chat.TeamID == "" {
		return ctx, func() {}, nil
	}
	if err != nil {
		return nil, nil, err
	}
	locked, release, err := teamwork.Acquire(ctx, chat.TeamID)
	if err != nil {
		return nil, nil, err
	}
	team, err := ChannelControllerManager.Get(locked, chat.TeamID)
	if err == nil && team.LeadWakerID != chat.WakerID {
		members, readErr := ChannelControllerManager.ListMembers(locked, team.ID)
		err = readErr
		if err == nil && !team.AuthorizesWorkActor(chat.WakerID, members) {
			err = status_error.AgentOperationForbidden
		}
	}
	if err != nil {
		release()
		return nil, nil, err
	}
	return locked, release, nil
}
