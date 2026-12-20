// Package global 负责 NeuxBot Core 的进程级配置与组件装配。
package global

import (
	agent "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/installation"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/internal/workspace"

	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins/commandbridge"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/mcpconnector"
	"github.com/JieWaZi/NeuxBot/server/services/plugininstallation"
	"github.com/JieWaZi/NeuxBot/server/services/skilllearning"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	capability "github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/builtinrolepreset"
	"github.com/JieWaZi/NeuxBot/server/internal/builtinwaker"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/eventsource"
	integrationapi "github.com/JieWaZi/NeuxBot/server/internal/integration"
	knowledgebridge "github.com/JieWaZi/NeuxBot/server/internal/knowledge"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/mcpclient/oauthrelay"
	"github.com/JieWaZi/NeuxBot/server/internal/memory"
	"github.com/JieWaZi/NeuxBot/server/internal/memory/reviewstate"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins/catalog"

	managedskills "github.com/JieWaZi/NeuxBot/server/internal/skills"
	builtinskills "github.com/JieWaZi/NeuxBot/server/internal/skills/builtin"
	"github.com/JieWaZi/NeuxBot/server/internal/sqlite"
	storagefs "github.com/JieWaZi/NeuxBot/server/internal/storage"
	workflowfiles "github.com/JieWaZi/NeuxBot/server/internal/workflow/files"
	workflowstate "github.com/JieWaZi/NeuxBot/server/internal/workflow/state"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/aiaccount"
	channelservice "github.com/JieWaZi/NeuxBot/server/services/channel"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	imservice "github.com/JieWaZi/NeuxBot/server/services/im"
	knowledgeservice "github.com/JieWaZi/NeuxBot/server/services/knowledge"
	"github.com/JieWaZi/NeuxBot/server/services/runtimeenvironment"
	"github.com/JieWaZi/NeuxBot/server/services/schedule"
	storageservice "github.com/JieWaZi/NeuxBot/server/services/storage"
	"github.com/JieWaZi/NeuxBot/server/services/usage"
	"github.com/JieWaZi/NeuxBot/server/services/workflow"
	"github.com/JieWaZi/NeuxBot/server/services/workspaceattention"
	"github.com/JieWaZi/neux-knowledge/core"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
)

var (
	// MainConversationService 保存主体的公开主会话和冻结的工作来源。
	MainConversationService *mainconversation.Service
	// MainConversationControllerManager 提供经来源校验的主会话发言查询。
	MainConversationControllerManager *controllers.MainConversationController
	// KnowledgeService 复用页面、聊天与自动入口的真实知识维护。
	KnowledgeService *knowledgeservice.Service
	// KnowledgeRemoteMountControllerManager 只保存用户明确选择的远端库入口。
	KnowledgeRemoteMountControllerManager controllers.KnowledgeRemoteMountController
	// KnowledgeEngine 拥有专属知识库和受管原件生命周期。
	KnowledgeEngine *core.Engine
	// KnowledgeControllerManager 仅持久化本机知识接入引用。
	KnowledgeControllerManager controllers.KnowledgeController
	// AgentCapabilities 只接纳当前执行授权，不接受桌面全局管理令牌。
	AgentCapabilities *capability.Registry
	// EventHub 是当前 Core 生命周期内所有安全事件的窄路由器。
	EventHub *events.Hub
	// WorkspaceAttention 读取原待办、公开消息和运行查看事实。
	WorkspaceAttention *workspaceattention.Query
	// ChatReadingControllerManager 保存独立阅读事实及可重建消息索引。
	ChatReadingControllerManager controllers.ChatReadingController
	// RunViewingControllerManager 保存原运行的查看事实。
	RunViewingControllerManager controllers.RunViewingController
	// IMControllerManager 持久保存平台连接、聊天授权和投递。
	IMControllerManager controllers.IMController
	// IMService 接纳平台输入并管理独立交付生命周期。
	IMService *imservice.Service
	// WorkflowControllerManager 保存源码版本、请求回执和持久运行事实。
	WorkflowControllerManager controllers.WorkflowController
	// WorkflowCreationControllerManager 保存创作会话和批注。
	WorkflowCreationControllerManager controllers.WorkflowCreationController
	// WorkflowRunControllerManager 保存运行、帧、组、效果与人工请求。
	WorkflowRunControllerManager controllers.WorkflowRunController
	// WorkflowState 统一 API 与 Runner 的命令锁、租约和状态提交边界。
	WorkflowState *workflowstate.Coordinator
	// WorkflowService 提供多入口复用的源码、运行与执行能力。
	WorkflowService *workflow.Service
	// AutomaticTaskControllerManager 持久保存自动任务及唯一运行机会。
	AutomaticTaskControllerManager controllers.AutomaticTaskController
	// ScheduleService 管理定时机会及独立本机任务 API 的生命周期。
	ScheduleService *schedule.Service
	// AIAccountControllerManager 保存账号及加密凭据。
	AIAccountControllerManager controllers.AIAccountController
	// AIAccountService 管理账号使用和登录生命周期。
	AIAccountService *aiaccount.Service
	// Config 保存当前进程解析后的配置。
	Config = NewConfiguration()
	// DB 保存业务数据库的 GORM 连接。
	DB *gorm.DB
	// WakerControllerManager 提供全局伙伴持久化接口。
	WakerControllerManager controllers.WakerController
	// RolePresetControllerManager 提供全局角色预设持久化接口。
	RolePresetControllerManager controllers.RolePresetController
	// ProfileDocumentControllerManager 提供全局档案文档持久化接口。
	ProfileDocumentControllerManager controllers.ProfileDocumentController
	// TransactionControllerManager 提供统一数据库事务边界。
	TransactionControllerManager controllers.TransactionController
	// ProjectSourceControllerManager 提供全局项目来源查询索引接口。
	ProjectSourceControllerManager controllers.ProjectSourceController
	// ProjectControllerManager 提供工作区项目持久化接口。
	ProjectControllerManager controllers.ProjectController
	// WorkBoardControllerManager 聚合原工作的窄查询。
	WorkBoardControllerManager controllers.WorkBoardController
	// WorkspaceSearchManager 提供跨目录的搜索摘要。
	WorkspaceSearchManager controllers.WorkspaceSearchController
	// ChatControllerManager 提供全局对话查询索引接口。
	ChatControllerManager controllers.ChatController
	// ChatDeletionIntentControllerManager 提供 Chat/Team 聚合删除的权威提交标记。
	ChatDeletionIntentControllerManager controllers.ChatDeletionIntentController
	// ChannelControllerManager 提供全局团队配置与编排索引持久化接口。
	ChannelControllerManager controllers.ChannelController
	// ChannelThreadControllerManager 提供全局团队对话快照和持久事件接口。
	ChannelThreadControllerManager controllers.ChannelThreadController
	// ChannelTaskControllerManager 提供全局团队任务板和投递队列接口。
	ChannelTaskControllerManager controllers.ChannelTaskController
	// PluginControllerManager 保存插件资源、版本、共享配置和伙伴安装。
	PluginControllerManager controllers.PluginController
	// ResourceCategoryControllerManager 保存按资源类型区分的用户分类选项。
	ResourceCategoryControllerManager controllers.ResourceCategoryController
	// SkillControllerManager 提供全局技能包、版本和伙伴关系持久化接口。
	SkillControllerManager controllers.SkillController
	// MCPConnectorControllerManager 提供共享连接器和伙伴关系持久化接口。
	MCPConnectorControllerManager controllers.MCPConnectorController
	// RuntimeCatalog 提供 CLI Runtime 的探测、协议调用和进程治理。
	RuntimeCatalog *agent.Catalog
	// AgentProviders owns all candidate native processes and their account leases.
	AgentProviders *agent.ProviderRuntime
	// AgentThreads coordinates public chat turns against the shared conversation authority.
	AgentThreads *agent.ThreadLifecycle
	// RuntimeEnvironmentControllerManager 提供设备级 Runtime 环境持久化接口。
	RuntimeEnvironmentControllerManager controllers.RuntimeEnvironmentController
	// RuntimeEnvironmentService 提供 Runtime 环境初始化和探测生命周期。
	RuntimeEnvironmentService runtimeenvironment.Service
	// UsageService reads the rebuildable projection of canonical native consumption.
	UsageService *usage.Service
	// ConversationReader 复用原生与聊天共用的只读执行索引。
	ConversationReader messageview.ExecutionTraceReader
	// ChatService 提供 Chat 的全部稳定业务能力。
	ChatService chat.Module
	// ExecutionService 提供所有产品入口共用的工作准备与执行能力。
	ExecutionService execution.Service
	// ChannelService 提供团队对话、任务调度和结果回传能力。
	ChannelService channelservice.Service
	// MemoryService 是长期记忆存储与受限命令服务。
	MemoryService *memory.Service
)

// Configuration 保存 NeuxBot Core 的本地运行配置。
type Configuration struct {
	// Server 配置 ginx 的回环 HTTP 服务。
	Server conf.Server `yaml:"server"`
	// DB 配置 GORM 数据库连接和 AutoMigrate。
	DB conf.DB `yaml:"db"`
	// Security 配置 Renderer 访问 Core 的本地认证。
	Security SecurityConfiguration `yaml:"security"`
	// WorkflowPythonExecutable 是明确配置的 CPython 3.11+ 路径，空值表示未配置。
	WorkflowPythonExecutable string `yaml:"workflowPythonExecutable"`
	// DataDirectory 保存数据库、技能、独立账号数据及程序配置。
	DataDirectory string `yaml:"-"`
	// ManagedFilesDirectory 保存 Chat、Team、工作流和 IM 的受管文件，默认位于用户主目录。
	ManagedFilesDirectory string `yaml:"-"`
}

// SecurityConfiguration 保存本地进程访问控制配置。
type SecurityConfiguration struct {
	// LocalToken 是桌面壳与 Core 进程共享的随机 Bearer Token。
	LocalToken string `yaml:"local_token" env:"NEUXBOT_LOCAL_TOKEN"`
}

// NewConfiguration 创建适用于本地桌面的默认配置。
func NewConfiguration() *Configuration {
	server := conf.NewOptions(
		conf.WithName(constants.ApplicationName),
		conf.WithHostPorts(constants.CoreDefaultHost, constants.CoreDefaultPort),
		conf.WithGraceExitTime(constants.CoreGraceExitSeconds),
	)
	return &Configuration{
		Server: *server,
		DB: conf.DB{
			Type:   conf.Sqlite,
			DBName: filepath.Join(constants.ManagedFilesDirectoryName, "bot.db"),
		},
	}
}

// Prepare 校验回环边界、应用数据目录并生成缺省令牌。
func Prepare(configuration *Configuration) error {
	if configuration.Server.Host == "" {
		configuration.Server.Host = constants.CoreDefaultHost
	}
	if configuration.Server.Host != constants.CoreDefaultHost {
		return status_error.CoreConfigurationInvalid
	}
	if configuration.Server.Port == 0 {
		configuration.Server.Port = constants.CoreDefaultPort
	}
	if dataDir := strings.TrimSpace(os.Getenv("NEUXBOT_DATA_DIR")); dataDir != "" {
		configuration.DB.Type = conf.Sqlite
		configuration.DB.Dsn = ""
		configuration.DB.DBName = filepath.Join(dataDir, "bot.db")
	}
	if configuration.DB.Type == "" {
		configuration.DB.Type = conf.Sqlite
	}
	if configuration.DB.Type == conf.Sqlite {
		if strings.TrimSpace(configuration.DB.DBName) == "" &&
			strings.TrimSpace(configuration.DB.Dsn) == "" {
			configuration.DB.DBName = filepath.Join(constants.ManagedFilesDirectoryName, "bot.db")
		}
		databasePath := configuration.DB.DBName
		if strings.TrimSpace(configuration.DB.Dsn) != "" {
			databasePath = configuration.DB.Dsn
		}
		if databasePath != ":memory:" {
			absoluteDatabasePath, err := filepath.Abs(databasePath)
			if err != nil {
				return mapCoreError("resolve_database_path", status_error.CoreDataDirectoryError, err)
			}
			configuration.DataDirectory = filepath.Dir(absoluteDatabasePath)
			if err := os.MkdirAll(configuration.DataDirectory, 0o700); err != nil {
				return mapCoreError("create_data_directory", status_error.CoreDataDirectoryError, err)
			}
		} else if dataDir := strings.TrimSpace(os.Getenv("NEUXBOT_DATA_DIR")); dataDir != "" {
			absoluteDataDirectory, err := filepath.Abs(dataDir)
			if err != nil {
				return mapCoreError("resolve_data_directory", status_error.CoreDataDirectoryError, err)
			}
			configuration.DataDirectory = absoluteDataDirectory
		} else {
			temporaryDataDirectory, err := os.MkdirTemp("", "bot-data-")
			if err != nil {
				return mapCoreError("create_temporary_data_directory", status_error.CoreDataDirectoryError, err)
			}
			configuration.DataDirectory = temporaryDataDirectory
		}
	}
	managedDirectory := strings.TrimSpace(os.Getenv("NEUXBOT_MANAGED_FILES_DIR"))
	if managedDirectory == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return mapCoreError("resolve_user_home_directory", status_error.CoreDataDirectoryError, err)
		}
		managedDirectory = filepath.Join(home, constants.ManagedFilesDirectoryName)
	}
	absoluteManagedDirectory, err := filepath.Abs(managedDirectory)
	if err != nil {
		return mapCoreError("resolve_managed_files_directory", status_error.CoreDataDirectoryError, err)
	}
	configuration.ManagedFilesDirectory = absoluteManagedDirectory
	if err := os.MkdirAll(configuration.ManagedFilesDirectory, 0o700); err != nil {
		return mapCoreError("create_managed_files_directory", status_error.CoreDataDirectoryError, err)
	}
	if strings.TrimSpace(configuration.Security.LocalToken) == "" {
		token, err := randomToken()
		if err != nil {
			return err
		}
		configuration.Security.LocalToken = token
	}
	return nil
}

// Load 按依赖顺序装配业务库、独立记忆库、Runtime 与后台生命周期。
func Load(ctx context.Context, configuration *Configuration, handlerFactory schedule.LocalHandlerFactory) error {
	return runLoadSequence(
		func() {
			if err := Close(); err != nil {
				logx.Errorf("rollback NeuxBot Core initialization failed: error=%v", err)
			}
		},
		func() error { return loadDB(ctx, configuration) },
		func() error { return cleanupSkillArtifacts(ctx, configuration) },
		func() error {
			if err := loadBuiltinSkills(ctx, configuration); err != nil {
				logx.Warnf("prepare optional builtin skills: error=%v", err)
			}
			return nil
		},
		func() error { return loadMemory(ctx, configuration) },
		func() error { return loadKnowledge(ctx, configuration) },
		func() error { return loadRuntime(ctx) },
		func() error { return loadChat(ctx, configuration, handlerFactory) },

		func() error { return loadIntegrationAPI(ctx) },
		func() error {
			hub, source := EventHub, PluginCatalogSource()
			closePluginCatalog = catalog.Start(ctx, source, filepath.Join(configuration.ManagedFilesDirectory, "Plugins"), func() {
				publishPluginCatalogChange(hub, source)
			})
			return nil
		},
	)
}

// runLoadSequence 依次执行初始化步骤，并在首个失败后统一回滚已装配资源。
func runLoadSequence(rollback func(), steps ...func() error) error {
	for _, step := range steps {
		if err := step(); err != nil {
			rollback()
			return err
		}
	}
	return nil
}

// loadDB 初始化业务数据库、Repository，并写入内置连接器目录。
func loadDB(ctx context.Context, configuration *Configuration) error {
	// 强制迁移数据库
	configuration.DB.Migrate = true

	database, err := dbhelper.NewDB(configuration.DB)
	if err != nil {
		return mapCoreError("initialize_application_database", status_error.CoreDatabaseInitializationFailed, err)
	}
	if err := database.DB.Exec("DROP INDEX IF EXISTS ux_main_subject").Error; err != nil {
		return mapCoreError("initialize_public_conversation_scope", status_error.CoreDatabaseInitializationFailed, err)
	}
	if err := sqlite.ProtectTransactions(database.DB); err != nil {
		return err
	}

	EventHub = events.New()
	AgentCapabilities = capability.New(builtinskills.Guide)
	DB = controllers.WithEventPublisher(database.DB, EventHub)
	KnowledgeControllerManager = controllers.NewKnowledgeController(DB)
	IMControllerManager = controllers.NewIMController(DB)
	WakerControllerManager = controllers.NewWakerController(DB)
	RolePresetControllerManager = controllers.NewRolePresetController(DB)
	ProfileDocumentControllerManager = controllers.NewProfileDocumentController(DB)
	TransactionControllerManager = controllers.NewTransactionController(
		dbhelper.NewGormTransactionManager(DB),
	)
	loadIntegrationAuthorization()
	ProjectSourceControllerManager = controllers.NewProjectSourceController(DB)
	ProjectControllerManager = controllers.NewProjectController(DB)
	ChatReadingControllerManager = controllers.NewChatReadingController(DB)
	RunViewingControllerManager = controllers.NewRunViewingController(DB)
	WorkBoardControllerManager = controllers.NewWorkBoardController(DB)

	WorkspaceSearchManager = controllers.NewWorkspaceSearchController(DB)
	ChatControllerManager = controllers.NewChatController(DB)
	ChatDeletionIntentControllerManager = controllers.NewChatDeletionIntentController(DB)
	ChannelControllerManager = controllers.NewChannelController(DB)
	MainConversationControllerManager = controllers.NewMainConversationController(DB)
	MainConversationService = mainconversation.New(MainConversationControllerManager, TransactionControllerManager, WakerControllerManager, ChannelControllerManager, controllers.NewWorkTicketController(DB))
	loadWorkTickets()
	if err := MainConversationControllerManager.InitializeReadingBaseline(ctx, constants.LocalReaderID); err != nil {
		return mapCoreError("initialize_main_conversation_reading", status_error.CoreDatabaseInitializationFailed, err)
	}
	ChannelThreadControllerManager = controllers.NewChannelThreadController(DB)
	ChannelTaskControllerManager = controllers.NewChannelTaskController(DB)
	PluginControllerManager = controllers.NewPluginController(DB, func() {
		if PluginContents != nil {
			if err := PluginContents.Collect(); err != nil {
				logx.Warnf("collect plugin content after commit failed: %v", err)
			}
		}
	})
	PluginContents = plugins.NewContentStore(configuration.DataDirectory, func() ([]string, error) { return PluginControllerManager.ContentReferences(context.Background()) })
	PluginBridgeEnvironment = os.Environ()
	PluginBridges = commandbridge.NewRegistry(ctx, func(id string, usageOnly bool) {
		if EventHub != nil {
			kind := "plugins.changed"
			if usageOnly {
				kind = constants.PluginUsageChangedEventType
			}
			_ = events.Emit(EventHub, constants.PluginEventTopic, kind, events.Resource{Kind: "plugin", ID: id}, nil)
		}
	})

	PluginHostedOAuth = plugininstallation.NewHostedOAuth(ctx, PluginControllerManager)
	PluginOAuthRelay, err = oauthrelay.Listen(oauthrelay.Options{})
	if err != nil {
		return mapCoreError("start_plugin_oauth_relay", status_error.CoreChatInitializationFailed, err)
	}

	ResourceCategoryControllerManager = controllers.NewResourceCategoryController(DB)
	SkillControllerManager = controllers.NewSkillController(DB)
	MCPConnectorControllerManager = controllers.NewMCPConnectorController(DB)
	RuntimeEnvironmentControllerManager = controllers.NewRuntimeEnvironmentController(DB)
	AIAccountControllerManager = controllers.NewAIAccountController(DB)
	AutomaticTaskControllerManager = IntegrationService.CoordinateTasks(controllers.NewAutomaticTaskController(DB))
	WorkflowControllerManager = controllers.NewWorkflowController(DB)
	WorkflowRunControllerManager = controllers.NewWorkflowRunController(DB)
	WorkflowCreationControllerManager = controllers.NewWorkflowCreationController(DB)
	AIAccountService = aiaccount.New(AIAccountControllerManager, configuration.DataDirectory)
	AIAccountService.SetProgramResolver(func(ctx context.Context, runtimeID string) (string, []string, error) {
		environment, err := RuntimeEnvironmentControllerManager.Get(ctx, runtimeID)
		if err != nil {
			return "", nil, err
		}
		if (environment.BaseRuntimeID != constants.RuntimeIDClaude && environment.BaseRuntimeID != constants.RuntimeIDKimi) || environment.Detection.ResolvedBinary == "" {
			return "", nil, status_error.RuntimeUnavailable
		}
		return environment.Detection.ResolvedBinary, append([]string(nil), environment.PrefixArgs...), nil
	})
	AIAccountService.SetEventPublisher(EventHub)
	AIAccountService.Start(ctx)

	rolePresetCatalog := builtinrolepreset.ControllerCatalog{
		Presets:   RolePresetControllerManager,
		Documents: ProfileDocumentControllerManager,
	}
	if err := builtinrolepreset.EnsureCatalog(ctx, rolePresetCatalog); err != nil {
		return mapCoreError("ensure_builtin_role_preset_catalog", status_error.CoreDatabaseInitializationFailed, err)
	}
	wakerCatalog := builtinwaker.ControllerCatalog{
		Wakers: WakerControllerManager,
	}
	if err := builtinwaker.EnsureDefaults(ctx, wakerCatalog); err != nil {
		return mapCoreError("ensure_builtin_wakers", status_error.CoreDatabaseInitializationFailed, err)
	}
	return nil
}

// loadBuiltinSkills 安装或刷新内置技能，并为系统默认伙伴补齐所属角色的技能关系。
func loadBuiltinSkills(ctx context.Context, configuration *Configuration) error {
	installer := builtinskills.Installer{
		DataDirectory: configuration.DataDirectory,
		Skills:        SkillControllerManager,
		Transactions:  TransactionControllerManager,
	}
	if err := installer.EnsureCatalog(ctx); err != nil {
		return err
	}
	for _, definition := range builtinrolepreset.DefinitionsWithDefaultWaker() {
		if err := builtinskills.EnableForWaker(
			ctx,
			SkillControllerManager,
			definition.DefaultWaker.ID,
			definition.DefaultSkills,
		); err != nil {
			return err
		}
	}
	return nil
}

// cleanupSkillArtifacts 清理技能导入残留和已无引用的版本目录。
func cleanupSkillArtifacts(ctx context.Context, configuration *Configuration) error {
	if err := managedskills.CleanupTemporaryArtifacts(configuration.DataDirectory); err != nil {
		logx.Errorf("cleanup stale skill temporary artifacts failed: error=%v", err)
	}
	versionPaths, err := SkillControllerManager.ListVersionContentPaths(ctx)
	if err != nil {
		logx.Warnf("list skill versions for cleanup: error=%v", err)
		return nil
	}
	if err := managedskills.CleanupUnreferencedVersions(configuration.DataDirectory, versionPaths); err != nil {
		logx.Errorf("cleanup unreferenced skill versions failed: error=%v", err)
	}
	return nil
}

// loadMemory 打开独立记忆库并清理孤儿范围。
func loadMemory(ctx context.Context, configuration *Configuration) error {
	service, err := memory.NewService(memory.ServiceConfig{
		DBPath: filepath.Join(configuration.DataDirectory, "memory.db"),
	})
	if err != nil {
		logx.Warnf("memory service unavailable: error=%v", err)
		return nil
	}
	MemoryService = service
	if err := MemoryService.CleanupOrphanPartners(
		ctx,
		memory.NewOwnerExistsResolver(WakerControllerManager, ChannelControllerManager),
	); err != nil {
		logx.Warnf("clean up orphaned memories: error=%v", err)
	}

	return nil
}

// loadRuntime 装配 Runtime SDK 并启动设备级环境探测。
func loadRuntime(ctx context.Context) error {
	sdk, err := agent.NewCatalog(agent.CatalogConfig{})
	if err != nil {
		return mapCoreError("initialize_runtime_sdk", status_error.CoreRuntimeInitializationFailed, err)
	}
	RuntimeCatalog = sdk
	AgentProviders = agent.NewProviderRuntime(agent.ProviderRuntimeOptions{AcquireAccount: AIAccountService.AcquireAccount})
	installer := installation.New(filepath.Join(Config.DataDirectory, "runtime-installations"))
	recoveryContext, cancelRecovery := context.WithTimeout(ctx, 2*time.Second)
	if err := installer.RecoverRetiredStages(recoveryContext); err != nil {
		logx.Warnf("recover retired runtime installation staging: %v", err)
	}
	cancelRecovery()
	RuntimeEnvironmentService, err = runtimeenvironment.New(runtimeenvironment.Config{
		BeforeRuntimeMaintenance: func(ctx context.Context, provider string) (func(), error) {
			if AgentThreads == nil {
				return nil, status_error.RuntimeEnvironmentServiceUnavailable
			}
			providerRelease, err := AgentThreads.BeginProviderMaintenance(ctx, provider)
			if err != nil {
				return nil, err
			}
			accountRelease, err := AIAccountService.BeginProgramMaintenance(ctx, provider)
			if err != nil {
				providerRelease()
				return nil, err
			}
			var once sync.Once
			return func() { once.Do(func() { accountRelease(); providerRelease() }) }, nil
		},
		RestartProvider: func(ctx context.Context, provider string) error {
			if AgentThreads == nil {
				return status_error.RuntimeEnvironmentServiceUnavailable
			}
			return AgentThreads.RestartProvider(ctx, provider)
		},
		BeforeRuntimeAuthentication: func(ctx context.Context, provider string) (func(), error) {
			release, err := AgentProviders.BeginSystemAuthentication(ctx, provider)
			if err != nil {
				return nil, err
			}
			if AgentThreads != nil {
				if err := AgentThreads.CloseIdleSystemRuntime(ctx, provider); err != nil {
					release()
					return nil, err
				}
			}
			if err := AgentProviders.CheckSystemAuthenticationIdle(provider); err != nil {
				release()
				return nil, err
			}
			return release, nil
		},
		Installer:                 installer,
		Accounts:                  AIAccountService,
		ProviderRuntime:           AgentProviders,
		ResolveAccount:            AIAccountService.ResolveAccount,
		AccountWorkspaceDirectory: filepath.Join(Config.DataDirectory, "account-workspaces"),
		RuntimeCatalog:            RuntimeCatalog,
		Environments:              RuntimeEnvironmentControllerManager,
		ModelCatalogs:             controllers.NewRuntimeModelCatalogController(DB),
		Transactions:              TransactionControllerManager,
		Events:                    EventHub,
	})
	if err != nil {
		return mapCoreError("initialize_runtime_environment_service", status_error.CoreRuntimeInitializationFailed, err)
	}
	if err := RuntimeEnvironmentService.Start(ctx); err != nil {
		return mapCoreError("start_runtime_environment_service", status_error.CoreRuntimeInitializationFailed, err)
	}
	return nil
}

// recoverWakerDeletions 在原生消费者启动前按伙伴权威存在性恢复目录。
func recoverWakerDeletions(ctx context.Context, managedDirectory string) error {
	layout, err := chatstorage.NewLayout(managedDirectory)
	if err != nil {
		return mapCoreError("initialize_waker_storage", status_error.CoreChatInitializationFailed, err)
	}
	deletions, err := chatstorage.NewDeletionCoordinator(layout)
	if err != nil {
		return mapCoreError("initialize_waker_deletion", status_error.CoreChatInitializationFailed, err)
	}
	if err = deletions.ResumeWakers(func(wakerID string) (bool, error) {
		_, err := WakerControllerManager.Get(ctx, wakerID)
		if util.HasStatusCode(err, status_error.WakerNotFound) {
			return true, nil
		}
		return false, err
	}); err != nil {
		return mapCoreError("recover_waker_deletion", status_error.CoreChatInitializationFailed, err)
	}
	return nil
}

// recoverWakerCopies 在接纳新工作前清理未发布的空间副本，保留已提交的伙伴空间。
func recoverWakerCopies(ctx context.Context, managedDirectory string) error {
	layout, err := chatstorage.NewLayout(managedDirectory)
	if err != nil {
		return mapCoreError("initialize_waker_storage", status_error.CoreChatInitializationFailed, err)
	}
	if err := workspace.RecoverAgentWorkspaceCopies(ctx, layout.AgentWorkspacesRoot(), memory.NewPartnerExistsResolver(WakerControllerManager)); err != nil {
		return mapCoreError("recover_waker_workspace_copies", status_error.CoreChatInitializationFailed, err)
	}
	return nil
}

// loadChat 先恢复 Chat 权威事实，再装配入口无关的 Execution Core。
func loadChat(ctx context.Context, configuration *Configuration, handlerFactory schedule.LocalHandlerFactory) error {
	if err := recoverWakerDeletions(ctx, configuration.ManagedFilesDirectory); err != nil {
		return err
	}
	if err := recoverWakerCopies(ctx, configuration.ManagedFilesDirectory); err != nil {
		if ctx.Err() != nil {
			return err
		}
		logx.Warnf("recover partner workspace copies: %v", err)
	}
	conversations, err := conversation.NewStore(configuration.ManagedFilesDirectory)
	if err != nil {
		return mapCoreError("initialize_conversation_store", status_error.CoreChatInitializationFailed, err)
	}
	threads := agent.NewThreadLifecycle(AgentProviders, conversations)
	mainInputs := controllers.NewMainConversationInputController(DB)
	reconcileMainSteering := func(ctx context.Context, chatID, executionID string) error {
		return ReconcileSteeredMainInput(ctx, mainInputs, threads, chatID, executionID)
	}
	sourceRecovery := execution.SourceRecovery{
		StorageRoot: configuration.ManagedFilesDirectory, Threads: threads, Tickets: WorkTicketService,
		MainSources: MainConversationControllerManager, MainInputs: mainInputs, MainMessages: MainConversationService,
		DefaultMainScope: mainconversation.DefaultWorkScope, ReconcileSteering: reconcileMainSteering,
	}
	usageProjection := controllers.NewUsageController(DB)
	hub := EventHub
	usageChanged := func() {
		hub.Publish(events.Event{Topic: "usage", Type: "usage.changed", Resource: events.Resource{Kind: "global"}})
	}
	commands := controllers.NewAgentCommandController(DB)
	chatModule, err := chat.New(chat.Config{
		ForkPublications:            MainConversationService,
		ManagedCommands:             commands,
		PublishAutomaticTaskReceipt: MainConversationService.PublishAutomaticTaskReceipt,
		FreezeReview: func(ctx context.Context, item models.Chat) *reviewstate.Admission {
			if ReviewWorker == nil {
				return nil
			}
			return ReviewWorker.Freeze(ctx, item.WakerID, item.ProjectID != "", temporaryReviewChat(item))
		},
		ReviewDeleted: func(chatID string) {
			if ReviewWorker != nil {
				ReviewWorker.ObserveDeletion(chatID)
			}
		},
		ReviewTerminal: func(chatID string) {
			if ReviewWorker != nil {
				ReviewWorker.ObserveTerminal(chatID)
			}
		},

		StorageDirectory:  configuration.ManagedFilesDirectory,
		Conversations:     conversations,
		Projects:          ProjectControllerManager,
		CloseNativeThread: threads.CloseThread,
		PrepareDelete: func(ctx context.Context, chatIDs []string) error {
			if WorkflowService != nil {
				return WorkflowService.FailChatRuns(ctx, chatIDs)
			}
			return nil
		},
		StopExecution: func(ctx context.Context, chatID string) error {
			if ExecutionService != nil {
				return ExecutionService.CancelAndWait(ctx, chatID)
			}
			return nil
		},
		PreserveIMAdmissions: IMControllerManager.PreserveInboxAdmissions,
		PreserveIMResults: func(ctx context.Context, results []chat.IMDeletionResult) error {
			if IMService == nil {
				return status_error.IMServiceUnavailable
			}
			return IMService.PreserveChatResults(ctx, results)
		},
		PreserveOrdinaryOriginReports: func(ctx context.Context, origins []models.Chat, read func(string, string) ([]eventlog.Record, error)) (func(context.Context) error, error) {
			return WorkTicketService.PrepareOrdinaryOriginDeletion(ctx, origins, read)
		},
		CloseIdleNativeThread: threads.CloseIdleChat,
		ResetUsageProjection: func(ctx context.Context) error {
			if err := usageProjection.ResetProjection(ctx); err != nil {
				return err
			}
			usageChanged()
			return nil
		},
		BeforeRecovery: func(ctx context.Context, chatModule chat.Module) error {
			return workspaceattention.InitializeBaseline(ctx, controllers.NewReadingInitializationController(DB), chatModule.InitializeReadingBaseline)
		},
		RecoverSourceExecution: sourceRecovery.Recover,
		QueryIndexes: chat.QueryIndexDependencies{
			Chats:           ChatControllerManager,
			Reading:         ChatReadingControllerManager,
			Transactions:    TransactionControllerManager,
			DeletionIntents: ChatDeletionIntentControllerManager,
		},
	})
	if err != nil {
		conversations.Close()
		return mapCoreError("initialize_chat_service", status_error.CoreChatInitializationFailed, err)
	}
	ChatService = chatModule
	ConversationReader = conversations
	WorkspaceAttention = &workspaceattention.Query{
		Board:        WorkBoardControllerManager,
		Transactions: TransactionControllerManager, Incomplete: ChatService.ReadingIncompleteReason,
		Isolated: ChatService.IsolatedReadingIDs, Epoch: EventHub.Epoch,
	}
	if err := ChatService.Start(ctx); err != nil {
		return mapCoreError("start_chat_service", status_error.CoreChatInitializationFailed, err)
	}
	if err := MainConversationService.RecoverUserAdmissions(ctx, "", ChatService.ReadSubmission); err != nil {
		logx.Warn("recover_main_conversation_admissions: ", err)
	}
	AgentThreads = threads
	UsageService = usage.NewService(conversations, usageProjection)
	conversations.SetUsageChanged(usageChanged)
	AIAccountService.SetIdleSessionCloser(AgentThreads.CloseIdleAccount)
	providers, environments := AgentProviders, RuntimeEnvironmentService
	AIAccountService.SetAccountAuthInvalidator(func(ctx context.Context, provider, id string, generation uint64) {
		environments.InvalidateModelCatalog(id, generation)
		closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		if err := providers.InvalidateAccount(closeCtx, provider, id, generation); err != nil {
			logx.Warn("invalidate_provider_account: ", err)
		}
	})
	skills := skilllearning.New(skilllearning.Config{DataDirectory: configuration.DataDirectory, Skills: SkillControllerManager,
		Wakers: WakerControllerManager, Plugins: PluginControllerManager, Transactions: TransactionControllerManager, Commands: commands, Events: EventHub})
	connectors := mcpconnector.New(mcpconnector.Config{Connectors: MCPConnectorControllerManager, Wakers: WakerControllerManager,
		Categories: ResourceCategoryControllerManager, Transactions: TransactionControllerManager, Commands: commands, Events: EventHub})
	executionCore, err := execution.New(execution.Config{
		ResolveDelegationTarget:   ResolveWorkTicketDelegationTarget,
		ResolveEventRule:          resolveWorkTicketEventRule,
		ReconcileSteeredMainInput: reconcileMainSteering,
		CoreMemory: func(ctx context.Context, partner string) (memory.CoreSnapshot, error) {
			if MemoryService == nil {
				return memory.CoreSnapshot{}, nil
			}
			return MemoryService.CoreSnapshot(ctx, partner)
		},
		BindLocalWorkflowTurn: func(ctx context.Context, chat models.Chat, executionID string, selection *workinput.WorkflowReference, creationSessionID string) (execution.WorkflowTurnBinding, error) {
			if WorkflowService == nil {
				if selection != nil || creationSessionID != "" {
					return execution.WorkflowTurnBinding{}, status_error.WorkflowCapabilityUnsupported
				}
				return execution.WorkflowTurnBinding{}, nil
			}
			return WorkflowService.BindLocalWorkflowTurn(ctx, chat, executionID, selection, creationSessionID)
		},
		BindWorkflowTurn: func(ctx context.Context, chat models.Chat, executionID string, selection *workinput.WorkflowReference) (execution.WorkflowTurnBinding, error) {
			if WorkflowService == nil {
				if selection != nil {
					return execution.WorkflowTurnBinding{}, status_error.WorkflowCapabilityUnsupported
				}
				return execution.WorkflowTurnBinding{}, nil
			}
			return WorkflowService.BindWorkflowTurn(ctx, chat, executionID, selection)
		},
		ValidateIntent: validateWorkIntent,
		AcquireTeamChatInput: func(ctx context.Context, chat models.Chat, userInput bool) (context.Context, func(), error) {
			releaseOrdinary := func() {}
			if userInput {
				var err error
				ctx, releaseOrdinary, err = acquireOrdinaryTeamChatInput(ctx, chat)
				if err != nil {
					return nil, nil, err
				}
			}
			if ChannelService == nil {
				return ctx, releaseOrdinary, nil
			}
			locked, releaseHistorical, err := ChannelService.AcquireChatInput(ctx, chat.ID, userInput)
			if err != nil {
				releaseOrdinary()
				return nil, nil, err
			}
			return locked, func() { releaseHistorical(); releaseOrdinary() }, nil
		},
		Agent: AgentCapabilities, Events: EventHub,
		AgentEndpoint: "http://127.0.0.1:" + strconv.Itoa(configuration.Server.Port) + constants.AgentCLIPath,
		AgentBinary:   agentBinaryPath(),
		ResourceManagementBindings: func(chat models.Chat, executionID string, approve func(context.Context, string) error) []capability.Binding {
			bindings := skills.ManagementBindings(chat.WakerID, executionID, approve)
			bindings = append(bindings, connectors.ManagementBindings(chat.WakerID, executionID, approve)...)
			return chatModule.BindManagedResourceChanges(chat, executionID, bindings)
		},
		ConversationRuleBindings: automaticTaskRuleBindings,
		AutomaticReportBinding: func(ctx context.Context, chat models.Chat, executionID, runID string) (capability.Binding, error) {
			if ScheduleService == nil {
				return capability.Binding{}, nil
			}
			return ScheduleService.AgentReportBinding(ctx, chat, executionID, runID)
		},
		TeamMemoryBindings:       bindTeamMemory,
		RuntimeDiscoveryBindings: environments.DiscoveryBindings(),
		AgentBindings: func(chat models.Chat, executionID string, roots []string, automaticRunID, imReplyLinkID string) []capability.Binding {
			var bindings []capability.Binding
			if MemoryService != nil {
				bindings = MemoryService.AgentBindings(memory.Context{RunID: executionID, ChatID: chat.ID, PartnerID: chat.WakerID})
			}
			if KnowledgeService != nil {
				knowledgeChat := chat
				knowledgeChat.ActiveExecutionID = executionID
				if automaticRunID != "" {
					bindings = append(bindings, KnowledgeService.AutomaticBindings(context.Background(), knowledgeChat, automaticRunID)...)
				} else {
					bindings = append(bindings, KnowledgeService.AgentBindings(context.Background(), knowledgeChat)...)
				}
			}
			if IMService != nil {
				bindings = append(bindings, IMService.AgentBindings(chat, executionID, roots, EventHub, imReplyLinkID)...)
			}
			return bindings
		},
		Accounts:               AIAccountService,
		Threads:                AgentThreads,
		ResolveAccount:         AIAccountService.ResolveAccount,
		RuntimeSummaries:       RuntimeCatalog.Runtimes(),
		Journal:                chatModule,
		WorkTickets:            WorkTicketService,
		DormantChats:           chatModule,
		Wakers:                 WakerControllerManager,
		Profiles:               ProfileDocumentControllerManager,
		OnboardingTransactions: TransactionControllerManager,
		OnboardingCommands:     controllers.NewAgentCommandController(DB),
		OnboardingPublications: MainConversationService,
		Projects:               ProjectControllerManager,
		Skills:                 SkillControllerManager,
		PluginInstallations:    plugininstallation.New(plugininstallation.Config{Transactions: TransactionControllerManager, Contents: PluginContents, DataDirectory: configuration.DataDirectory, Bridges: PluginBridges, HostedOAuth: PluginHostedOAuth, BridgeEnvironment: PluginBridgeEnvironment, Store: PluginControllerManager}),
		PluginContents:         PluginContents, Plugins: PluginControllerManager, PluginLauncher: coreExecutablePath(),
		PluginOAuthRelay:    PluginOAuthRelay,
		PluginHostedOAuth:   PluginHostedOAuth,
		Connectors:          MCPConnectorControllerManager,
		RuntimeEnvironments: RuntimeEnvironmentControllerManager,
		SkillDataDirectory:  configuration.DataDirectory,
		StorageDirectory:    configuration.ManagedFilesDirectory,
	})
	if err != nil {
		return mapCoreError("initialize_execution_service", status_error.CoreChatInitializationFailed, err)
	}
	ExecutionService = executionCore
	WorkTicketService.SetRevokedExecutionCanceler(executionCore.CancelExecution)
	if err := agent.RecoverEphemeralScratch(workspaceGitScratchRoot(configuration)); err != nil {
		logx.Warnf("recover workspace git scratch: error=%v", err)
	}
	if err := agent.RecoverEphemeralScratch(mainConversationRouterScratchRoot(configuration)); err != nil {
		logx.Warnf("recover main conversation router scratch: error=%v", err)
	}
	if err := loadPartnerReview(ctx, configuration, skills); err != nil {
		logx.Warnf("partner review unavailable: error=%v", err)
	}
	libraryEmbeddings := knowledgebridge.LibraryEmbeddings{Engine: KnowledgeEngine, References: KnowledgeControllerManager}
	KnowledgeService = knowledgeservice.New(knowledgeservice.Config{RunMaintenance: runKnowledgeMaintenance, ResolveMaintenanceModel: resolveKnowledgeMaintenanceModel, AutomaticRun: AutomaticTaskControllerManager.GetRun, InvocationGuard: IntegrationService.AcquireInvocationGuard, IntegrationGuard: IntegrationService.RestoreKnowledgeGuard, IntegrationPublicationGuard: IntegrationService.RestoreKnowledgeGuards, ResolveModel: resolveKnowledgeModel, Generator: newKnowledgeModelGenerator, FreezeEmbedder: libraryEmbeddings.Freeze, Connections: KnowledgeConnectionControllerManager, Engine: KnowledgeEngine, References: KnowledgeControllerManager, Projects: ProjectControllerManager, Chats: ChatService, Events: EventHub})
	if err := KnowledgeService.Start(ctx); err != nil {
		return err
	}
	if err := ExecutionService.Open(ctx); err != nil {
		return mapCoreError("open_execution_service", status_error.CoreChatInitializationFailed, err)
	}
	var imModule *imservice.Service
	channelModule, err := channelservice.New(channelservice.Config{
		StopWorkflowTurn: func(ctx context.Context, chatID, executionID string) error {
			if WorkflowService == nil {
				return nil
			}
			return WorkflowService.StopChatWorkflowTurn(ctx, chatID, executionID)
		},
		StopChatWorkflows: func(ctx context.Context, threadID string, chatIDs []string, cancelingAt int64) error {
			if WorkflowService == nil {
				return status_error.WorkflowCapabilityUnsupported
			}
			return WorkflowService.StopTeamWorkflowTurns(ctx, threadID, chatIDs, cancelingAt)
		},
		FreezeWorkflowSelection: func(ctx context.Context, selection *workinput.WorkflowReference) (*workinput.WorkflowReference, error) {
			if WorkflowService == nil {
				return nil, status_error.WorkflowCapabilityUnsupported
			}
			return WorkflowService.FreezeWorkflowSelection(ctx, selection)
		},
		ManagedFilesDirectory: configuration.ManagedFilesDirectory,
		AutomaticRun:          AutomaticTaskControllerManager.GetRun,
		Commands:              controllers.NewAgentCommandController(DB),
		RecordIMLeadInputFailure: func(ctx context.Context, thread models.ChannelThread, input models.ChannelLeadInput, code string) error {
			return imModule.RecordTeamLeadInputFailure(ctx, thread, input, code)
		},

		BeforeUserInput: func(ctx context.Context, threadID string) error {
			if ScheduleService == nil {
				return nil
			}
			return ScheduleService.FreezeTeamRun(ctx, threadID)
		},
		Channels:     ChannelControllerManager,
		Threads:      ChannelThreadControllerManager,
		Tasks:        ChannelTaskControllerManager,
		Transactions: TransactionControllerManager,
		Wakers:       WakerControllerManager,
		Plugins:      PluginControllerManager,
		Chats:        ChatService,
		Executions:   ExecutionService,
		ChatGroups:   executionCore,
	})
	if err != nil {
		return mapCoreError(
			"initialize_channel_service",
			status_error.CoreChannelInitializationFailed,
			err,
		)
	}
	ChannelService = channelModule
	imModule = imservice.New(imservice.Config{Events: EventHub, Store: IMControllerManager, Transactions: TransactionControllerManager, Executions: ExecutionService, Chats: ChatService, Teams: ChannelService, Channels: ChannelControllerManager, Projects: ProjectControllerManager, Threads: ChannelThreadControllerManager, TeamTasks: ChannelTaskControllerManager, DataDirectory: configuration.ManagedFilesDirectory})
	IMService = imModule
	WorkflowState = workflowstate.New(WorkflowControllerManager, WorkflowRunControllerManager, TransactionControllerManager)
	WorkflowService = workflow.New(workflow.Config{
		AuthorizeMainWork:     MainConversationService.AuthorizeWorkActor,
		ResolveMainOrigin:     MainConversationService.ResolveWorkflowOrigin,
		PublishMainConclusion: MainConversationService.PublishWorkflowConclusion,
		PublishMainStep:       MainConversationService.PublishWorkflowStep,
		RepairOutput:          repairWorkflowOutput,
		SummarizeOutput:       summarizeWorkflowOutput,
		Commands:              controllers.NewAgentCommandController(DB), Events: EventHub,
		State:        WorkflowState,
		Resources:    workflowResources,
		IMCall:       IMService.WorkflowCall,
		IMValidate:   IMService.ValidateWorkflowTarget,
		Store:        WorkflowControllerManager,
		Runs:         WorkflowRunControllerManager,
		Transactions: TransactionControllerManager,
		Worker: workflow.CoreWorkerAdapter{
			Executions: ExecutionService, Chats: chatModule, Teams: ChannelService, Channels: ChannelControllerManager,
			TeamThreads: ChannelThreadControllerManager, TeamTasks: ChannelTaskControllerManager,
		},
		CreationSessions: WorkflowCreationControllerManager,
		Consumers:        controllers.NewWorkflowConsumerController(DB),
		ChannelThreads:   ChannelThreadControllerManager,
		Executions:       ExecutionService,
		Chats:            chatModule,
		Wakers:           WakerControllerManager,
		Channels:         ChannelControllerManager,
		PythonExecutable: configuration.WorkflowPythonExecutable,
		Connectors:       MCPConnectorControllerManager,
		DataDirectory:    configuration.ManagedFilesDirectory,
		Projects:         ProjectControllerManager,
	})
	if err := workflowfiles.RecoverStagedInputs(ctx, configuration.ManagedFilesDirectory, WorkflowRunControllerManager.OwnedInputRunIDs); err != nil && ctx.Err() == nil {
		logx.Warnf("recover staged workflow inputs failed: error=%v", err)
	}
	scheduleConfig := schedule.Config{AuthorizationWrite: IntegrationService.WithAuthorizationWrite,
		Events:        controllers.NewAutomaticEventController(DB),
		EventAdapter:  eventsource.GitHubSource{},
		EvaluateEvent: matchAutomaticEvent,
		EventFollowUp: followAutomaticEvent,
		BindEventWork: bindAutomaticEventWork,
		ExecutionReleased: func(run models.AutomaticRun) bool {
			return !ExecutionService.IsExecutionActive(run.ChatID, run.ExecutionID)
		},
		ReadReport:    readAutomaticTaskReport,
		PublishReport: publishAutomaticTaskReport,
		BindKnowledge: KnowledgeService.BindIntent,
		Workflows:     WorkflowService,
		WorkflowRuns:  WorkflowRunControllerManager,
		APIHandler:    handlerFactory,
		Tasks:         AutomaticTaskControllerManager, Transactions: TransactionControllerManager,
		Wakers: WakerControllerManager, Projects: ProjectControllerManager,
		Executions: ExecutionService, Chats: chatModule, DataDirectory: configuration.DataDirectory,
		ManagedFilesDirectory: configuration.ManagedFilesDirectory,
		Teams:                 ChannelService, Channels: ChannelControllerManager, Threads: ChannelThreadControllerManager, TeamTasks: ChannelTaskControllerManager,
	}
	IntegrationAPIListener = integrationapi.NewListener(configuration.DataDirectory, func(address string) http.Handler {
		return handlerFactory(ScheduleService, scheduleConfig, address)
	})
	scheduleConfig.APIListener = IntegrationAPIListener
	ScheduleService = schedule.New(scheduleConfig)
	if err := ScheduleService.StartAfterRecovery(ctx, func(recoveryCtx context.Context) error {
		if err := workspaceattention.FinishInitialization(recoveryCtx, controllers.NewReadingInitializationController(DB), TransactionControllerManager); err != nil {
			return err
		}
		return WorkflowService.Start(ctx)
	}); err != nil {
		return mapCoreError("start_schedule_service", status_error.AutomaticTaskServiceInvalid, err)
	}
	inputLayout, err := chatstorage.NewLayout(configuration.ManagedFilesDirectory)
	if err != nil {
		return mapCoreError("initialize_main_conversation_input_queue", status_error.CoreChatInitializationFailed, err)
	}
	MainConversationInputQueue = NewMainConversationInputQueue(mainInputs, inputLayout)
	if err := MainConversationInputQueue.Open(ctx); err != nil {
		return mapCoreError("open_main_conversation_input_queue", status_error.CoreChatInitializationFailed, err)
	}
	if err := IMService.Start(ctx); err != nil {
		return err
	}
	databasePath := configuration.DB.DBName
	if configuration.DB.Dsn != "" {
		databasePath = configuration.DB.Dsn
	}
	if databasePath == ":memory:" {
		databasePath = ""
	}
	StorageService = storageservice.New(ctx, storageservice.Config{
		Roots:                storagefs.Roots{Data: configuration.DataDirectory, Managed: configuration.ManagedFilesDirectory, Database: databasePath},
		Candidates:           chatModule,
		LookupChats:          ChatControllerManager.ListStorageChats,
		DeleteExpired:        chatModule.DeleteChatIfExpired,
		InheritedAttachments: chatModule.InheritedAttachmentPaths,
		Events:               EventHub,
		CheckFileIdle: func(ctx context.Context, wakerID, chatID string) error {
			occupied := executionCore.OccupiedChatIDs()
			if chatID != "" {
				if slices.Contains(occupied, chatID) {
					return status_error.ChatHasActiveExecution
				}
				return nil
			}
			return chatModule.CheckOccupiedWorkspace(ctx, wakerID, occupied)
		},
		Cleanup: map[constants.StorageCleanupKind]storageservice.CleanupOwner{
			constants.StorageCleanupKindCaches: {
				Preview: func(ctx context.Context) (int64, error) {
					distribution, err := catalog.PreviewCachedArtifacts(ctx, PluginCatalogSource())
					targets, targetErr := PluginContents.PreviewCachedTargets(ctx)
					return distribution.Bytes + targets.Bytes, errors.Join(err, targetErr)
				},
				Remove: func(ctx context.Context) (int64, error) {
					distribution, err := catalog.ClearCachedArtifacts(ctx, PluginCatalogSource())
					targets, targetErr := PluginContents.ClearCachedTargets(ctx)
					return distribution.Bytes + targets.Bytes, errors.Join(err, targetErr)
				},
			},
			constants.StorageCleanupKindRuntimes: {
				Preview: func(ctx context.Context) (int64, error) { return RuntimeEnvironmentService.ReclaimPrograms(ctx, false) },
				Remove: func(ctx context.Context) (int64, error) {
					return RuntimeEnvironmentService.ReclaimPrograms(ctx, true)
				},
			},
		},
	})
	StorageService.Start()
	stopWorkTicketCollaboration = StartWorkTicketCollaboration(ctx, executionCore)
	return nil
}

// StorageService 拥有本机存储统计及退役维护调度。
var StorageService *storageservice.Service

// Close 按依赖逆序停止后台流程并关闭数据库连接。
func Close() error {
	if stopWorkTicketCollaboration != nil {
		stopWorkTicketCollaboration()
		stopWorkTicketCollaboration = nil
	}
	if MainConversationInputQueue != nil {
		MainConversationInputQueue.Close()
		MainConversationInputQueue = nil
	}
	if StorageService != nil {
		StorageService.Close()
		StorageService = nil
	}
	closeIntegrationAPI()
	var result error
	KnowledgeConnectionControllerManager = nil
	KnowledgeRemoteMountControllerManager = nil
	if KnowledgeService != nil {
		KnowledgeService.Close()
		KnowledgeService = nil
	}
	if closePluginCatalog != nil {
		closePluginCatalog()
		closePluginCatalog = nil
	}
	if AgentCapabilities != nil {
		AgentCapabilities.Close()
		AgentCapabilities = nil
	}
	WorkspaceAttention = nil
	if EventHub != nil {
		EventHub.Close()
		EventHub = nil
	}
	if IMService != nil {
		IMService.Close()
		IMService = nil
	}
	if ScheduleService != nil {
		ScheduleService.Close()
		ScheduleService = nil
	}
	if WorkflowService != nil {
		WorkflowService.Close()
		WorkflowService = nil
		WorkflowState = nil
	}
	if ChannelService != nil {
		ChannelService.Close()
		ChannelService = nil
	}
	if ExecutionService != nil {
		ExecutionService.Close()
		ExecutionService = nil
	}
	WorkTicketService = nil
	if ReviewWorker != nil {
		ReviewWorker.Close()
		ReviewWorker = nil
	}
	if AgentThreads != nil {
		closeContext, cancelClose := context.WithTimeout(context.Background(), 15*time.Second)
		err := AgentThreads.Close(closeContext)
		cancelClose()
		if err != nil {
			return mapCoreError("close_agent_threads", status_error.CoreShutdownFailed, err)
		}
		AgentThreads = nil
	}
	if AgentProviders != nil {
		closeContext, cancelClose := context.WithTimeout(context.Background(), 15*time.Second)
		err := AgentProviders.Close(closeContext)
		cancelClose()
		if err != nil {
			return mapCoreError("close_agent_providers", status_error.CoreShutdownFailed, err)
		}
		AgentProviders = nil
	}
	if PluginOAuthRelay != nil {
		PluginOAuthRelay.Close()
		PluginOAuthRelay = nil
	}
	PluginHostedOAuth = nil
	if PluginBridges != nil {
		PluginBridges.Close()
		PluginBridges = nil
	}
	if ChatService != nil {
		ChatService.Close()
		ChatService = nil
		ConversationReader = nil
	}
	if RuntimeEnvironmentService != nil {
		RuntimeEnvironmentService.Close()
		RuntimeEnvironmentService = nil
	}

	RuntimeCatalog = nil
	if AIAccountService != nil {
		AIAccountService.Close()
		AIAccountService = nil
	}
	if KnowledgeEngine != nil {
		if err := KnowledgeEngine.Close(); err != nil && result == nil {
			result = knowledgebridge.MapError(err)
		}
		KnowledgeEngine = nil
	}
	if MemoryService != nil {
		MemoryService.Close()
		MemoryService = nil
	}
	if DB == nil {
		return result
	}
	sqlDB, err := DB.DB()
	if err != nil {
		mapped := mapCoreError("resolve_database_connection", status_error.CoreShutdownFailed, err)
		if result == nil {
			result = mapped
		}
		DB = nil
		return result
	}
	if err := sqlDB.Close(); err != nil {
		mapped := mapCoreError("close_database_connection", status_error.CoreShutdownFailed, err)
		if result == nil {
			result = mapped
		}
	}
	DB = nil
	return result
}

func randomToken() (string, error) {
	bytes := make([]byte, 32)
	if _, err := rand.Read(bytes); err != nil {
		return "", mapCoreError("generate_local_token", status_error.CoreTokenGenerationFailed, err)
	}
	return hex.EncodeToString(bytes), nil
}

// mapCoreError 保留下层稳定状态错误，并在首次转换外部错误时记录技术上下文。
func mapCoreError(operation string, fallback status_error.StatusError, err error) error {
	var stable interface {
		error
		Code() int64
	}
	if errors.As(err, &stable) {
		return err
	}
	logx.Errorf("core operation failed: operation=%s error=%v", operation, err)
	return fallback
}

// agentBinaryPath 只接受应用装配路径，不接受模型命令行提供的服务地址或令牌。
func agentBinaryPath() string {
	if configured := os.Getenv(constants.AgentCLIBinaryEnvironment); configured != "" {
		return configured
	}
	executable, err := os.Executable()
	if err != nil {
		return ""
	}
	filename := "botcli"
	if runtime.GOOS == "windows" {
		filename += ".exe"
	}
	return filepath.Join(filepath.Dir(executable), filename)
}

// coreExecutablePath 只使用当前受管 Core 的真实可执行文件。
func coreExecutablePath() string {
	value, err := os.Executable()
	if err != nil {
		return ""
	}
	return value
}

// PluginBridges 管理声明驱动的唯一插件身份。
var PluginBridges *commandbridge.Registry

// PluginHostedOAuth 拥有 Core 生命周期内的托管账号和实际请求时刷新。
var PluginHostedOAuth *plugininstallation.HostedOAuth

// PluginOAuthRelay 提供原生客户端和显式连接测试共用的私有回环转发。
var PluginOAuthRelay *oauthrelay.Relay

// PluginBridgeEnvironment 只包含固定受信程序资产。
var PluginBridgeEnvironment []string

// PluginContents 保存当前 Core 的短期内容使用计数。
var PluginContents *plugins.ContentStore

// loadKnowledge 打开独立知识数据库，不启动模型或第二套执行宿主。
func loadKnowledge(ctx context.Context, configuration *Configuration) error {
	KnowledgeConnectionControllerManager = controllers.NewKnowledgeConnectionController(DB)
	KnowledgeRemoteMountControllerManager = controllers.NewKnowledgeRemoteMountController(DB)
	if KnowledgeControllerManager != nil {
		if err := KnowledgeControllerManager.RecoverRemoteSending(ctx); err != nil {
			return err
		}
	}
	var err error
	KnowledgeEngine, err = knowledgebridge.Open(ctx, configuration.DataDirectory, configuration.ManagedFilesDirectory)
	return err
}

// publishPluginCatalogChange 只在一次真实后台同步结束时发布结果，缓存恢复不重放失败提示。
func publishPluginCatalogChange(hub events.Publisher, source string) {
	state := catalog.State(source)
	if state.ErrorCode != "" {
		_ = events.Emit(hub, constants.PluginEventTopic, "plugins.catalog.sync.failed", events.Resource{Kind: "global"}, map[string]string{"errorCode": state.ErrorCode})
		return
	}
	_ = events.Emit(hub, constants.PluginEventTopic, "plugins.catalog.sync.succeeded", events.Resource{Kind: "global"}, nil)
}

// closePluginCatalog 取消并等待启动时的目录更新，先于事件通道关闭。
var closePluginCatalog func()

// PluginCatalogSource 返回HTTP分发入口；显式本地目录用于镜像与测试。
func PluginCatalogSource() string {
	if value := strings.TrimSpace(os.Getenv("NEUXBOT_PLUGIN_CATALOG_URL")); value != "" {
		return value
	}
	return constants.PluginCatalogHTTPSource
}
