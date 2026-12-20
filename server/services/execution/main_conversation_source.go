package execution

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/projectsource"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
)

// MainConversationEntryPoint 标识经主会话核对主体和来源后接纳的工作。
const MainConversationEntryPoint = "main-conversation"

// MainConversationSourceEntryPoint 标识用户在原工作记录内直接续聊。
const MainConversationSourceEntryPoint = "main-conversation-source"

// MainProjectScope 保存主会话交办实际授权的项目和有序目录配置。
type MainProjectScope struct {
	// Project 是与目录从同一事务读出的所属项目。
	Project models.Project
	// directories 保留目录顺序、默认入口及各目录的指令授权。
	directories []models.ProjectDirectory
}

// ScopeKey 标识有序目录、默认入口和指令策略，项目展示信息的修改不影响工作范围。
func (s *MainProjectScope) ScopeKey() string {
	digest := sha256.New()
	for _, dir := range s.directories {
		// 目录索引标识对应真实路径；带引号的边界与固定布尔值使相邻记录无歧义。
		fmt.Fprintf(digest, "%q:%t:%t\n", dir.Source.ID, dir.IsDefault, dir.LoadInstructions)
	}
	return hex.EncodeToString(digest.Sum(nil))
}

// ValidateAvailable 核验已选项目的全部冻结目录仍可访问，且有默认入口。
func (s *MainProjectScope) ValidateAvailable() error {
	defaultDirectory := false
	for _, directory := range s.directories {
		if !projectsource.Available(directory.Source) {
			return status_error.ProjectSourceUnavailable
		}
		defaultDirectory = defaultDirectory || directory.IsDefault
	}
	if !defaultDirectory {
		return status_error.ProjectSourceUnavailable
	}
	return nil
}

// CaptureMainProjectScope 在同一读事务内读取工作区项目并冻结目录，供主会话选源和首次建源共用。
func CaptureMainProjectScope(ctx context.Context, projects controllers.ProjectController, tx controllers.TransactionController, projectID string) (*MainProjectScope, error) {
	if tx == nil {
		return nil, status_error.ProjectServiceUnavailable
	}
	var scope *MainProjectScope
	err := tx.Transaction(ctx, func(ctx context.Context) error {
		var err error
		scope, err = readProjectScope(ctx, projects, projectID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return scope, nil
}

// readProjectScope 读取工作区项目的目录关联；调用者决定是否随本次交办冻结事务快照。
func readProjectScope(ctx context.Context, projects controllers.ProjectController, projectID string) (*MainProjectScope, error) {
	if projects == nil {
		return nil, status_error.ProjectServiceUnavailable
	}
	project, err := projects.Get(ctx, projectID)
	if err != nil {
		return nil, err
	}
	directories, err := projects.ListDirectories(ctx, projectID)
	if err != nil {
		return nil, err
	}
	return &MainProjectScope{Project: project, directories: directories}, nil
}

// MainConversationTarget 将入口已取得的工作来源交给执行层，首次物化还需传入创建规格。
func MainConversationTarget(work models.MainConversationWork, create *CreateChatSpec) ChatTarget {
	return ChatTarget{ChatID: work.WorkChatID, mainWakerID: work.WakerID, MainConversationSource: create}
}

// admissionChat 只提取团队准入和接纳锁需要的永久归属。执行状态要等上一轮交出位置后再读。
func (m *service) admissionChat(ctx context.Context, target ChatTarget, request *pendingMessage) (models.Chat, error) {
	if source := target.MainConversationSource; source != nil {
		if target.ChatID == "" || target.Create != nil || source.WakerID == "" || source.ChatMode != "" {
			return models.Chat{}, status_error.BadRequest
		}
		return models.Chat{ID: target.ChatID, WakerID: source.WakerID}, nil
	}
	if target.ChatID != "" {
		origin := target.origin
		if origin == nil || target.originChatID != target.ChatID {
			var err error
			origin, err = m.journal.LoadExecutionOrigin(ctx, target.ChatID)
			if err != nil {
				return models.Chat{}, err
			}
		}
		// 只在打开日志时核对持有者。主会话无须再按 ChatID 查绑定或历史团队线程。
		if target.mainWakerID != "" && (!origin.HiddenFromWakerHistory || origin.WakerID != target.mainWakerID) {
			return models.Chat{}, status_error.ChatDirectoryOwnershipInvalid
		}
		request.origin = origin
		return models.Chat{ID: target.ChatID, ChatMode: origin.ChatMode, WakerID: origin.WakerID, TeamID: origin.TeamID}, nil
	}
	if target.Create != nil {
		return models.Chat{ChatMode: target.Create.ChatMode, WakerID: strings.TrimSpace(target.Create.WakerID)}, nil
	}
	return models.Chat{}, status_error.BadRequest
}

// mainConversationSource 在删除边界内核对预留来源与实际日志的归属。只有确实不存在时才允许创建。
func (m *service) mainConversationSource(ctx context.Context, id string, scope *CreateChatSpec) (*eventlog.ChatCreatedData, error) {
	if scope.ProjectID != "" || scope.ProjectScope != nil {
		if scope.ProjectScope == nil || scope.ProjectScope.Project.ID != scope.ProjectID {
			return nil, status_error.ChatDirectoryOwnershipInvalid
		}
	}
	chat, err := m.journal.LoadExecutionOrigin(ctx, id)
	if util.HasStatusCode(err, status_error.ChatNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !chat.HiddenFromWakerHistory || chat.WakerID != scope.WakerID || chat.ProjectID != scope.ProjectID {
		return nil, status_error.ChatDirectoryOwnershipInvalid
	}
	return chat, nil
}

// createMainConversationSource 只有取得创建占位且输入通过检查后才创建隐藏 Chat，执行仍由正式接纳流程启动。
func (m *service) createMainConversationSource(ctx context.Context, request *pendingMessage, scope *CreateChatSpec) error {
	if m.dormantChats == nil || m.threads == nil {
		return status_error.RuntimeUnavailable
	}
	if _, err := m.runtimeInstructionFile(request.runtime.RuntimeID); err != nil {
		return err
	}
	state, err := m.newMessageChat(ctx, pendingMessage{
		createChatID: request.chatID,
		create:       &pendingChat{wakerID: scope.WakerID, projectID: scope.ProjectID, projectScope: scope.ProjectScope, workingDirectory: scope.WorkingDirectory, hiddenFromWakerHistory: true},
		entryPoint:   request.entryPoint, message: request.message,
	}, "")
	if err != nil {
		return err
	}
	if err := ensureInitialExecutionWorkspace(state.workspaceDirectory, state.chat.ID, state.chat.WakerID, false); err != nil {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	created, err := m.dormantChats.CreateDormantChats(ctx, []chatservice.DormantChat{{Chat: state.chat, ProjectSources: state.projectSources}})
	if err != nil {
		return err
	}
	// 创建回执已包含日志位置和时间。首次执行沿用刚解析的目录、伙伴和创建记录。
	state.chat, state.isNew = created[0], false
	request.createdSource = &state
	return nil
}
