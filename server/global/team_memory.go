package global

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/memory"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// bindTeamMemory 为实际工作绑定团队记忆，并在每次操作时复核成员资格。
func bindTeamMemory(ctx context.Context, chat models.Chat, executionID, teamID, threadID string) (string, []capability.Binding, error) {
	if MemoryService == nil {
		return "", nil, nil
	}
	if teamID == "" {
		thread, found, err := ChannelThreadControllerManager.FindByChatID(ctx, chat.ID)
		if err != nil {
			return "", nil, err
		}
		if !found || thread.ID != threadID {
			return "", nil, nil
		}
		teamID = thread.ChannelID
	}
	check := func(ctx context.Context) error {
		team, err := ChannelControllerManager.Get(ctx, teamID)
		if err != nil {
			return err
		}
		members, err := ChannelControllerManager.ListMembers(ctx, teamID)
		if err != nil {
			return err
		}
		if !team.AuthorizesWorkActor(chat.WakerID, members) {
			return status_error.AgentOperationForbidden
		}
		return nil
	}
	if err := check(ctx); err != nil {
		if util.HasStatusCode(err, status_error.AgentOperationForbidden) || util.HasStatusCode(err, status_error.ChannelNotFound) {
			return "", nil, nil
		}
		return "", nil, err
	}
	owner := memory.TeamOwnerKey(teamID)
	bindings := MemoryService.AgentBindings(memory.Context{RunID: executionID, ChatID: chat.ID, PartnerID: owner})
	for i := range bindings {
		call, receipt := bindings[i].Call, bindings[i].Receipt
		bindings[i].Call = func(ctx context.Context, request capability.Request) (capability.Result, error) {
			if receipt != nil {
				locked, release, err := teamwork.Acquire(ctx, teamID)
				if err != nil {
					return capability.Result{}, err
				}
				defer release()
				ctx = locked
			}
			if err := check(ctx); err != nil {
				return capability.Result{}, err
			}
			result, err := call(ctx, request)
			if receipt != nil && err == nil && !result.Replayed {
				PublishTeamMemoryChanged(teamID)
			}
			return result, err
		}
		if receipt != nil {
			bindings[i].Receipt = func(ctx context.Context, requestID string) (capability.Result, error) {
				if err := check(ctx); err != nil {
					return capability.Result{}, err
				}
				return receipt(ctx, requestID)
			}
		}
	}
	return owner, bindings, nil
}

// PublishTeamMemoryChanged 通知已提交的团队记忆变更。
func PublishTeamMemoryChanged(teamID string) {
	if EventHub != nil {
		EventHub.Publish(events.Event{Topic: "entities", Type: "team.memory.changed", Resource: events.Resource{Kind: "channel", ID: teamID}})
	}
}
