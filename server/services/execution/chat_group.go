package execution

import (
	"context"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	eventlog "github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/workspace"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
)

// PrepareChatGroup 为团队首发批量建立共享 thread 工作区和一人一个的成员 Chat。
func (m *service) PrepareChatGroup(
	ctx context.Context,
	intent PrepareChatGroupIntent,
) (PreparedChatGroup, error) {
	intent.ThreadID = strings.TrimSpace(intent.ThreadID)
	intent.ProvisioningID = strings.TrimSpace(intent.ProvisioningID)
	intent.Scope.WakerID = strings.TrimSpace(intent.Scope.WakerID)
	intent.Scope.ProjectID = strings.TrimSpace(intent.Scope.ProjectID)
	intent.Scope.WorkingDirectory = strings.TrimSpace(intent.Scope.WorkingDirectory)
	title := defaultTitle(intent.Title)
	if m.dormantChats == nil || title == "" || len(intent.Members) == 0 ||
		intent.ThreadID == "" || intent.ProvisioningID == "" ||
		intent.Scope.WakerID == "" ||
		(intent.Scope.ProjectID != "" && intent.Scope.WorkingDirectory != "") {
		return PreparedChatGroup{}, status_error.BadRequest
	}
	if m.threads == nil {
		return PreparedChatGroup{}, status_error.RuntimeUnavailable
	}
	intent.Members = slices.Clone(intent.Members)
	if err := m.validateGroupMembers(ctx, intent); err != nil {
		return PreparedChatGroup{}, err
	}
	resolved, err := m.resolveNewChatWorkspace(ctx, pendingChat{
		wakerID:          intent.Scope.WakerID,
		projectID:        intent.Scope.ProjectID,
		workingDirectory: intent.Scope.WorkingDirectory,
	})
	if err != nil {
		return PreparedChatGroup{}, err
	}
	stagingLayout, err := m.storage.TeamProvisioningLayout(intent.ProvisioningID)
	if err != nil {
		return PreparedChatGroup{}, err
	}
	threadWorkspaceDirectory, err := stagingLayout.TeamWorkspace(intent.ThreadID)
	if err != nil {
		return PreparedChatGroup{}, err
	}
	if err := workspace.EnsureThreadExecutionWorkspace(
		threadWorkspaceDirectory,
		intent.ThreadID,
		intent.Scope.WakerID,
	); err != nil {
		_ = m.storage.RollbackTeamProvisioning(intent.ProvisioningID, intent.ThreadID)
		return PreparedChatGroup{}, err
	}
	// 真正共享文件目录是团队工作范围的一部分，不能被外部项目选择覆盖。
	sharedDirectory, pathErr := m.storage.TeamSharedDirectory(intent.ThreadID)
	if pathErr != nil {
		_ = m.storage.RollbackTeamProvisioning(intent.ProvisioningID, intent.ThreadID)
		return PreparedChatGroup{}, pathErr
	}
	if !slices.Contains(resolved.additionalDirectories, sharedDirectory) {
		resolved.additionalDirectories = append(resolved.additionalDirectories, sharedDirectory)
	}
	for _, directory := range intent.Scope.AdditionalWorkingDirectories {
		if !slices.Contains(resolved.additionalDirectories, directory) {
			resolved.additionalDirectories = append(resolved.additionalDirectories, directory)
		}
	}
	plannedChatIDs := make([]string, 0, len(intent.Members))
	for _, member := range intent.Members {
		plannedChatIDs = append(plannedChatIDs, member.ChatID)
	}
	rollbackThreadWorkspace := func() {
		if err := m.dormantChats.DeleteProvisionalTeam(
			ctx,
			intent.ThreadID,
			intent.ProvisioningID,
			plannedChatIDs,
		); err != nil {
			logx.Errorf(
				"rollback dormant team provisioning failed: provisioning_id=%s thread_id=%s error=%v",
				intent.ProvisioningID,
				intent.ThreadID,
				err,
			)
		}
	}
	dormant := make([]chatservice.DormantChat, 0, len(intent.Members))
	for _, member := range intent.Members {
		wakerID := member.WakerID
		chatID := member.ChatID
		stagedMemberWorkspaceDirectory, pathErr := stagingLayout.TeamMemberWorkspace(
			intent.ThreadID,
			wakerID,
			wakerID == intent.Scope.WakerID,
		)
		if pathErr != nil {
			rollbackThreadWorkspace()
			return PreparedChatGroup{}, pathErr
		}
		if workspaceErr := workspace.EnsureThreadMemberExecutionWorkspace(
			stagedMemberWorkspaceDirectory,
			intent.ThreadID,
			chatID,
			wakerID,
		); workspaceErr != nil {
			rollbackThreadWorkspace()
			return PreparedChatGroup{}, workspaceErr
		}
		memberWorkspaceDirectory, pathErr := m.storage.TeamMemberWorkspace(
			intent.ThreadID,
			wakerID,
			wakerID == intent.Scope.WakerID,
		)
		if pathErr != nil {
			rollbackThreadWorkspace()
			return PreparedChatGroup{}, pathErr
		}
		chat := models.Chat{
			ID:                           chatID,
			WakerID:                      wakerID,
			ProjectID:                    resolved.projectID,
			ProjectName:                  resolved.projectName,
			WorkspaceDirectory:           memberWorkspaceDirectory,
			AdditionalWorkingDirectories: append([]string(nil), resolved.additionalDirectories...),
			Title:                        title,
			HiddenFromWakerHistory:       true,
		}
		dormant = append(dormant, chatservice.DormantChat{
			Chat:              chat,
			ProjectSources:    append([]eventlog.ProjectSourceSnapshot(nil), resolved.projectSources...),
			ThreadWorkspaceID: intent.ThreadID,
		})
	}
	if err := m.storage.PublishTeamProvisioning(intent.ProvisioningID, intent.ThreadID); err != nil {
		rollbackThreadWorkspace()
		return PreparedChatGroup{}, err
	}
	created, err := m.dormantChats.CreateDormantChats(ctx, dormant)
	if err != nil {
		rollbackThreadWorkspace()
		return PreparedChatGroup{}, err
	}
	return PreparedChatGroup{Chats: created}, nil
}

// validateGroupMembers 先验证参与者和 Chat 一一对应，再批量读取伙伴。每个成员的模型和权限仍由统一配置入口核对。
func (m *service) validateGroupMembers(ctx context.Context, intent PrepareChatGroupIntent) error {
	memberIDs := make([]string, 0, len(intent.Members))
	seen := make(map[string]bool, len(intent.Members))
	chats := make(map[string]bool, len(intent.Members))
	for i := range intent.Members {
		member := &intent.Members[i]
		member.ChatID = strings.TrimSpace(member.ChatID)
		member.WakerID = strings.TrimSpace(member.WakerID)
		if member.ChatID == "" || member.WakerID == "" || seen[member.WakerID] || chats[member.ChatID] {
			return status_error.BadRequest
		}
		memberIDs = append(memberIDs, member.WakerID)
		seen[member.WakerID], chats[member.ChatID] = true, true
	}
	if !seen[intent.Scope.WakerID] {
		return status_error.BadRequest
	}
	wakers, err := m.wakerController.ListByIDs(ctx, memberIDs)
	if err != nil {
		return err
	}
	for _, waker := range wakers {
		delete(seen, waker.ID)
	}
	for _, member := range intent.Members {
		if seen[member.WakerID] {
			return status_error.WakerNotFound.WithParams(map[string]any{"WakerID": member.WakerID})
		}
		if err := m.ValidateConfiguration(ctx, ExecutionConfiguration{
			Resolved:                   true,
			RuntimeID:                  member.RuntimeID,
			AccountID:                  member.AccountID,
			Model:                      member.Model,
			Reasoning:                  member.Reasoning,
			Fast:                       member.Fast,
			PermissionLevel:            member.PermissionLevel,
			RequiredConnectorTransport: teamConnectorTransport(member.WakerID == intent.Scope.WakerID),
		}); err != nil {
			return err
		}

	}
	return nil
}

func teamConnectorTransport(lead bool) constants.RuntimeConnectorTransport {
	if !lead {
		return constants.RuntimeConnectorTransportUnspecified
	}
	return constants.RuntimeConnectorTransportStreamableHTTP
}
