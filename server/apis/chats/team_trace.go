package chats

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
)

type traceMember struct {
	// name 是当前有权查看的团队成员名称。
	name string
	// chatID 是已验证读取权限的工作记录。
	chatID string
	// executionID 只定位当前交办对应的成员执行。
	executionID string
}

// authorizedMembers 在同一读事务中核对工单关系、团队资格和来源权限，日志在事务外按执行读取。
func (g *GetChatExecutionTrace) authorizedMembers(ctx context.Context, teamID string) ([]traceMember, error) {
	store := controllers.NewWorkTicketController(global.DB)
	parent, err := store.Input(ctx, g.ExecutionID)
	if err != nil || parent.OriginKind != constants.WorkTicketOriginMain || parent.OriginID != g.ConversationID || parent.WorkChatID != g.ChatID {
		return nil, err
	}
	children, err := store.TraceDelegations(ctx, parent)
	if err != nil || len(children) == 0 {
		return nil, err
	}
	team, err := global.ChannelControllerManager.Get(ctx, teamID)
	if err != nil {
		return nil, err
	}
	members, err := global.ChannelControllerManager.ListMembers(ctx, teamID)
	if err != nil {
		return nil, err
	}
	var ids, chatIDs []string
	for _, child := range children {
		if team.AuthorizesWorkActor(child.OwnerWakerID, members) {
			ids = append(ids, child.OwnerWakerID)
			chatIDs = append(chatIDs, child.WorkChatID)
		}
	}
	sources, err := global.MainConversationControllerManager.TraceWorkSources(ctx, chatIDs)
	if err != nil || len(sources) == 0 {
		return nil, err
	}
	actors, err := global.WakerControllerManager.ListByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	names := make(map[string]string, len(actors))
	for _, actor := range actors {
		names[actor.ID] = actor.Name
	}
	var out []traceMember
	for _, child := range children {
		name, ok := names[child.OwnerWakerID]
		work, visible := sources[child.WorkChatID]
		if ok && visible && work.WakerID == child.OwnerWakerID && work.ConversationID == child.OriginID {
			out = append(out, traceMember{name: name, chatID: child.WorkChatID, executionID: child.ExecutionID})
		}
	}
	return out, nil
}

// authorizeThread 区分团队成员页签和公开消息的来源。普通成员对话必须匹配已就绪的原始成员快照。
func (g *GetChatExecutionTrace) authorizeThread(ctx context.Context, store controllers.ChannelThreadController, actor string) (bool, error) {
	thread, found, err := store.FindByChatID(ctx, g.ChatID)
	if err != nil || !found {
		return found, err
	}
	if thread.ID != g.ConversationID || thread.ReadyAt == nil || thread.AutomaticRunID != "" || thread.WorkflowWorker != nil {
		return true, status_error.AgentOperationForbidden
	}
	members, err := store.ListMembers(ctx, thread.ID)
	if err != nil {
		return true, err
	}
	for _, member := range members {
		if member.WakerID == actor && member.ChatID == g.ChatID {
			return true, nil
		}
	}
	return true, status_error.AgentOperationForbidden
}
