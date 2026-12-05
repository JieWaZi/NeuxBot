package execution

import (
	"context"
	"encoding/json"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/memory"
)

// ContextCompactor 在原执行范围内压缩已有会话上下文。
type ContextCompactor interface {
	// CompactChatContext 压缩已授权的团队来源。
	CompactChatContext(ctx context.Context, chatID, teamID string) error
}

// CompactChatContext 复用执行占位，需要原生控制时按冻结配置恢复已关闭的会话。
func (m *service) CompactChatContext(ctx context.Context, chatID, teamID string) error {
	if m.threads == nil || m.journal == nil {
		return status_error.RuntimeUnavailable
	}
	if chatID == "" || teamID == "" {
		return status_error.BadRequest
	}
	state, err := m.loadMessageChat(ctx, pendingMessage{chatID: chatID}, "")
	if err != nil {
		return err
	}
	// 主会话来源的团队归属由调用方核验的 MainConversationWork 确定。
	if !state.chat.HiddenFromWakerHistory || state.chat.TeamID != "" && state.chat.TeamID != teamID {
		return status_error.AgentOperationForbidden
	}
	if state.chat.ActiveExecutionID != "" {
		return status_error.ChatHasActiveExecution
	}
	_, err = m.threads.CompactContext(ctx, chatID, memory.TeamOwnerKey(teamID), func(ctx context.Context, binding agent.NativeBinding) (agent.ThreadRequest, error) {
		return m.compactionThread(ctx, state, binding)
	})
	return err
}

func (m *service) compactionThread(ctx context.Context, state messageChat, binding agent.NativeBinding) (agent.ThreadRequest, error) {
	state, err := availableMessageWorkspace(state, nil)
	if err != nil {
		return agent.ThreadRequest{}, err
	}
	if m.runtimeEnvironments == nil || state.chat.LastEndedExecutionID == "" {
		return agent.ThreadRequest{}, status_error.RuntimeSessionRestoreFailed
	}
	chatID := state.chat.ID
	records, err := m.journal.ReadExecutionRecords(chatID, state.chat.LastEndedExecutionID)
	if err != nil {
		return agent.ThreadRequest{}, err
	}
	var config eventlog.ExecutionCreatedData
	for _, record := range records {
		if record.Type == constants.ChatEventTypeExecutionCreated {
			if err := json.Unmarshal(record.Data, &config); err != nil {
				return agent.ThreadRequest{}, status_error.ChatLogCorrupted
			}
			break
		}
	}
	if config.RuntimeID == "" {
		return agent.ThreadRequest{}, status_error.RuntimeSessionRestoreFailed
	}
	environment, err := m.runtimeEnvironments.Get(ctx, config.RuntimeID)
	if err != nil {
		return agent.ThreadRequest{}, err
	}
	if !environment.Enabled || nativeProvider(environment) != binding.Session.Provider {
		return agent.ThreadRequest{}, status_error.RuntimeSessionRestoreFailed
	}
	request := pendingMessage{runtime: runtimeSelection{
		ConfigurationResolved: true, AccountID: config.AccountID, RuntimeID: config.RuntimeID,
		Model: config.Model, Reasoning: config.Reasoning, Fast: config.Fast, ContextWindow: config.ContextWindow,
		PermissionLevel: config.PermissionLevel, WorkspaceReadOnly: config.WorkspaceReadOnly,
	}}
	workspace := nativeWorkspace(state, request, &preparedMessageFiles{executionWorkspaceDirectory: state.workspaceDirectory})
	instructions, err := m.prepareNativeInstructions(ctx, state, config.RuntimeID)
	if err != nil {
		return agent.ThreadRequest{}, err
	}
	thread := nativeThreadRequest(chatID, workspace, instructions, request, environment, agent.ResourceSelection{}, "")
	thread.Connection.Account, err = m.resolveAccount(ctx, thread.Connection.Account, thread.Connection.Launch.ConfigHome)
	if err != nil {
		return agent.ThreadRequest{}, err
	}
	if thread.Connection.Account.ConfigHome != "" {
		thread.Connection.Launch.ConfigHome = thread.Connection.Account.ConfigHome
	}
	return thread, nil
}
