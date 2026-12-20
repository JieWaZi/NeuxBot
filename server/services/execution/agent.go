package execution

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	capability "github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	builtinskills "github.com/JieWaZi/NeuxBot/server/internal/skills/builtin"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func agentIdentity(value string) string {
	hash := sha256.Sum256([]byte(value))
	return hex.EncodeToString(hash[:])
}

// preparedAgentConnection 保存宿主连接路径和本轮工具范围的生命周期。
type preparedAgentConnection struct {
	// cliContextFile 是 CLI 分支交给原生进程的连接文件路径。
	cliContextFile string
	// cliExecutable 是 CLI 分支使用的已发布系统技能可执行文件。
	cliExecutable string
	// mcpCatalog 是原生连接启动时公布的有序工具目录，用于历史兼容判断。
	mcpCatalog []string
	// mcpOperations 仅包含当前执行实际获授的内部 MCP 操作。
	mcpOperations []string
	// teamMemoryOwner 是本轮已核验的核心记忆归属。
	teamMemoryOwner string
	// singleExecution 表示本连接的凭据只属于当前执行，不登记可被下一轮重绑的别名。
	singleExecution bool
	// activate 在业务接纳后启用本轮工具范围。
	activate func()
	// finish 在执行结束或准备失败时结束本轮工具范围。
	finish func()
}

// coordinatorNotice 只匹配默认 Chat 独占的伙伴来信和派工失败回报。
func (request pendingMessage) coordinatorNotice() bool {
	return (request.entryPoint == MainConversationEntryPoint && request.message.Actor == constants.MainConversationPartnerActor ||
		request.entryPoint == MainConversationSourceEntryPoint && request.message.Actor == constants.WorkTicketHostActor) &&
		request.mainConversationCoordinator()
}

// agentTurn 将本轮可以交付的文件、会话指令和动态上下文放在一起。分叉只计算声明。
type agentTurn struct {
	// workspace 限制工具可访问的工作目录。
	workspace agentapi.Workspace
	// referencedFiles 是已验证的单文件引用。
	referencedFiles []string
	// uploadedFiles 仅在本轮获授工作流启动操作时可访问。
	uploadedFiles []string
	// preview 只为分叉计算兼容性，不建立连接。
	preview bool
	// skills 由伙伴技能和宿主系统技能组成。
	skills []agentapi.Skill
	// connectors 包含原生连接所需的声明，不包含解密的凭据。
	connectors []agentapi.ConnectorDeclaration
	// instructions 是影响会话兼容性的稳定指令。
	instructions []agentapi.Instruction
	// contextInstructions 只交付本轮引用与业务事实。
	contextInstructions []agentapi.Instruction
}

// agentBindings 区分本轮可调用操作与仅为复用原生连接保留的声明。
type agentBindings struct {
	// handlers 包含业务入口签发和宿主允许的调用。
	handlers []capability.Binding
	// declarations 只影响 MCP 目录，不增加调用权。
	declarations []string
	// teamMemoryOwner 是团队工具核验后的记忆归属。
	teamMemoryOwner string
	// roots 是当前工作区允许工具访问的真实目录。
	roots []string
}

// prepareAgent 按授权、说明、注册的顺序装配宿主能力。只有注册成功才发布本轮变化，
// 可选工具不可用时保留原始输入，分叉预览则停在生成声明之后。
func (m *service) prepareAgent(ctx, executionContext context.Context, environment models.RuntimeEnvironment, chat models.Chat, executionID string, request pendingMessage, turn *agentTurn) (preparedAgentConnection, error) {
	if chat.ChatMode == constants.ChatModeCLI {
		return preparedAgentConnection{}, nil
	}
	// 调用方显式签发的能力和定向工作流属于本轮依赖。普通工作台的默认工具可以省略。
	required := request.message.Workflow != nil || request.workflowCreationSessionID != "" ||
		request.message.Actor == constants.WakerOnboardingActor || len(request.toolCapabilities) != 0 ||
		(request.workflowBinding.Capability != nil && !request.localWorkflowTools)
	if m.agent == nil {
		if required {
			return preparedAgentConnection{}, status_error.AgentConnectionUnavailable
		}
		return preparedAgentConnection{}, nil
	}
	// 系统技能由 Core 初始化发布；每轮只读取已发布路径与内容摘要。
	skill := m.systemSkillDirectory
	if !availableSystemSkill(skill) {
		if required {
			return preparedAgentConnection{}, status_error.AgentContextStorageError
		}
		return preparedAgentConnection{}, nil
	}

	// 工作流引用可能由多条合成一条，不能靠截短切片恢复失败前的内容。
	draft := *turn
	draft.instructions = slices.Clip(turn.instructions)
	draft.contextInstructions = slices.Clip(turn.contextInstructions)
	bindings, err := m.bindAgentTools(ctx, chat, executionID, request, &draft)
	if err != nil {
		return preparedAgentConnection{}, err
	}
	binary := builtinskills.CLIPath(skill)
	prepared := draft.describeAgentTools(bindings, request, chat, nativeProvider(environment), skill, binary)
	if !draft.preview {
		if err := m.registerAgentTools(executionContext, chat, executionID, request, &draft, bindings, &prepared, skill, binary); err != nil {
			if request.entryPoint == WorkbenchEntryPoint && !required && ctx.Err() == nil && errors.Is(err, status_error.AgentContextStorageError) {
				logx.Warnf("skip unavailable local tool binding: execution_id=%s error=%v", executionID, err)
				return preparedAgentConnection{}, nil
			}
			return preparedAgentConnection{}, err
		}
	}
	draft.skills = slices.DeleteFunc(draft.skills, func(item agentapi.Skill) bool { return item.Name == constants.AgentCLISkillName })
	draft.skills = append(draft.skills, agentapi.Skill{Name: constants.AgentCLISkillName, Path: skill, Digest: filepath.Base(skill)})
	*turn = draft
	return prepared, nil
}

// agentFileRoots 在解析符号链接前排除重复路径。只授权已经规范化且没有被链接重定向的目录。
func agentFileRoots(workspace agentapi.Workspace) []string {
	var roots []string
	add := func(candidate string) {
		if !filepath.IsAbs(candidate) || slices.Contains(roots, candidate) {
			return
		}
		if actual, err := filepath.EvalSymlinks(candidate); err == nil && sameFilesystemPath(actual, candidate) && !slices.Contains(roots, actual) {
			roots = append(roots, actual)
		}
	}
	add(workspace.Path)
	for _, candidate := range workspace.AdditionalWritableDirectories {
		add(candidate)
	}
	for _, project := range workspace.ProjectDirectories {
		add(project.Path)
	}
	return roots
}

// allowsAgentDomain 只过滤宿主可自动提供的能力。显式签发的操作由各自的工作身份核验。
func (request pendingMessage) allowsAgentDomain(domain string) bool {
	return request.allowedAgentDomains == nil || slices.Contains(*request.allowedAgentDomains, domain)
}

// allowsPartnerBindings 确保只获授目录查询的交接会话不会加载伙伴的知识、记忆和交付配置。
func (request pendingMessage) allowsPartnerBindings() bool {
	return request.allowedAgentDomains == nil || slices.ContainsFunc(*request.allowedAgentDomains, func(domain string) bool {
		return domain != constants.RuntimeDiscoveryDomain
	})
}

// hasExplicitOperation 用于自动任务恢复时跳过已由入口明确签发的同名操作。
func (request pendingMessage) hasExplicitOperation(operation string) bool {
	for _, group := range request.toolCapabilities {
		if slices.ContainsFunc(group.Bindings, func(b capability.Binding) bool { return b.Operation == operation }) {
			return true
		}
	}
	return false
}

// baseAgentBindings 根据工作归属选择个人或团队记忆。协调回合只保留团队记忆归属和显式授权。
func (m *service) baseAgentBindings(ctx context.Context, chat models.Chat, executionID string, request pendingMessage, turn *agentTurn) (agentBindings, error) {
	roots := agentFileRoots(turn.workspace)
	automaticRunID := request.automaticRunID
	bindings := []capability.Binding{}
	teamID := executionTeamID(chat, request)
	teamScope := teamID != "" || request.teamMemoryThreadID != ""
	var teamMemoryOwner string
	if teamScope && m.teamMemoryBindings != nil &&
		request.allowsAgentDomain("memory") {
		var err error
		teamMemoryOwner, bindings, err = m.teamMemoryBindings(ctx, chat, executionID, teamID, request.teamMemoryThreadID)
		if err != nil {
			if turn.preview {
				return agentBindings{}, err
			}
			logx.Warnf("bind team memories: chat_id=%s error=%v", chat.ID, err)
			teamMemoryOwner, bindings = "", nil
		}
	}
	coordinator := request.mainConversationCoordinator()
	if coordinator {
		// 团队核心记忆仍按原归属提供，读写普通记忆、知识与外部交付交给工单。
		bindings = nil
	} else if m.agentBindings != nil && request.allowsPartnerBindings() {
		for _, binding := range m.agentBindings(chat, executionID, roots, automaticRunID, request.imReplyLinkID) {
			// 自动来源首发已经由业务入口签发同一整理能力；恢复时由默认绑定重建，不能重复登记。
			if automaticRunID != "" && binding.Operation == "knowledge.jobs.start" && request.hasExplicitOperation(binding.Operation) {
				continue
			}
			domain, _, _ := strings.Cut(binding.Operation, ".")
			if domain == "memory" && (request.memoryDisabled() || teamScope) {
				continue
			}
			if request.allowsAgentDomain(domain) {
				bindings = append(bindings, binding)
			}
		}
	}
	return agentBindings{handlers: bindings, teamMemoryOwner: teamMemoryOwner, roots: roots}, nil
}

// bindAgentTools 先核对显式能力，再补充当前入口需要的业务工具。规则通知只声明目录，不能调用用户操作。
func (m *service) bindAgentTools(ctx context.Context, chat models.Chat, executionID string, request pendingMessage, turn *agentTurn) (agentBindings, error) {
	scope, err := m.baseAgentBindings(ctx, chat, executionID, request, turn)
	if err != nil {
		return agentBindings{}, err
	}
	bindings := scope.handlers
	if request.allowsAgentDomain(constants.RuntimeDiscoveryDomain) {
		bindings = append(bindings, m.runtimeDiscoveryBindings...)
	}
	automaticRunID := request.automaticRunID
	for _, capability := range request.toolCapabilities {
		if capability.validateWork != nil {
			if err := capability.validateWork(chat, executionID); err != nil {
				return agentBindings{}, err
			}
		}
		bindings = append(bindings, capability.Bindings...)
	}
	hasTeamMembers := request.ticket.OwnerKind == "team" && request.ticket.OwnerID != "" && request.ticket.MainConversation != nil &&
		request.allowsAgentDomain("team")
	if hasTeamMembers {
		bindings = append(bindings, teamMembersBinding(chat, request.ticket.OwnerID, request.ticket.MainConversation))
	}
	if m.automaticReportBinding != nil && automaticRunID != "" &&
		request.allowsAgentDomain("conversations") {
		binding, err := m.automaticReportBinding(ctx, chat, executionID, automaticRunID)
		if err != nil {
			return agentBindings{}, err
		}
		if binding.Operation != "" {
			bindings = append(bindings, binding)
		}
	}
	rules := m.agentRuleBindings(ctx, chat, executionID, request)
	if request.coordinatorNotice() {
		for _, rule := range rules {
			scope.declarations = append(scope.declarations, rule.Operation)
		}
	} else {
		bindings = append(bindings, rules...)
	}
	if workflow := request.workflowBinding.Capability; workflow != nil {
		bindings = append(bindings, workflow.Bindings...)
		if guidance := request.workflowBinding.DeveloperInstruction; guidance != "" {
			turn.instructions = append(turn.instructions, agentapi.Instruction{Name: "Workflow tools", Content: guidance})
		}
	}
	if request.entryPoint == WorkbenchEntryPoint && m.resourceManagementBindings != nil {
		approve := m.resourceApproval(chat.ID, executionID)
		for _, binding := range m.resourceManagementBindings(chat, executionID, approve) {
			domain, _, _ := strings.Cut(binding.Operation, ".")
			if request.allowsAgentDomain(domain) {
				bindings = append(bindings, binding)
			}
		}
	}
	onboardingBindings, err := m.prepareWakerOnboarding(chat, executionID, request, &turn.instructions, &turn.contextInstructions)
	if err != nil {
		return agentBindings{}, err
	}
	bindings = append(bindings, onboardingBindings...)
	if len(onboardingBindings) == 0 {
		profileEditBindings := m.wakerProfileEditBindings(chat, executionID, request)
		bindings = append(bindings, profileEditBindings...)
		if len(profileEditBindings) != 0 {
			turn.instructions = append(turn.instructions, agentapi.Instruction{Name: "Profile editor rules", Content: agentapi.ProfileEditInstructions})
		}
	}
	if !request.mainConversationCoordinator() && request.allowsAgentDomain("interaction") {
		for _, question := range m.questionBindings(chat.ID, executionID) {
			// 建档使用专用选项卡；保留同一问答读取与等待能力。
			if len(onboardingBindings) > 0 && question.Operation == "interaction.questions.create" {
				continue
			}
			bindings = append(bindings, question)
		}
	}
	scope.handlers = bindings
	return scope, nil
}

// agentRuleBindings 限制规则管理入口，独立派工不能继承协调者管理日程的能力。
func (m *service) agentRuleBindings(ctx context.Context, chat models.Chat, executionID string, request pendingMessage) []capability.Binding {
	if m.conversationRuleBindings == nil || request.automaticRunID != "" || request.ticket.DispatchedByDefaultChat ||
		!request.allowsAgentDomain("routine") || (request.message.Actor != string(constants.ChannelMessageActorUser) && !request.coordinatorNotice()) {
		return nil
	}
	switch request.entryPoint {
	case WorkbenchEntryPoint, ConversationRuleTeamEntryPoint, MainConversationEntryPoint, MainConversationSourceEntryPoint:
		selected := WorkOptions{
			RuntimeID: request.runtime.RuntimeID, AccountID: request.runtime.AccountID,
			Model: request.runtime.Model, Reasoning: request.runtime.Reasoning,
			PermissionLevel: request.runtime.PermissionLevel, WorkspaceReadOnly: request.runtime.WorkspaceReadOnly,
		}
		return m.conversationRuleBindings(ctx, chat, executionID, selected, request.entryPoint)
	default:
		return nil
	}
}

// describeAgentTools 从最终授权一次生成说明、实际调用清单和静态目录。只有后两者的差集属于仅声明操作。
func (turn *agentTurn) describeAgentTools(scope agentBindings, request pendingMessage, chat models.Chat, baseRuntimeID, skill, binary string) preparedAgentConnection {
	bindings, declarations := scope.handlers, scope.declarations
	coordinator := request.mainConversationCoordinator()
	// 指令和 MCP 操作名单都取自本轮实际绑定。常驻连接的额外声明不授予调用权。
	granted := make(map[string]bool, len(bindings))
	hasWorkflowCapabilities := false
	for _, binding := range bindings {
		granted[binding.Operation] = true
		if strings.HasPrefix(binding.Operation, "workflow.") {
			hasWorkflowCapabilities = true
		}
	}
	hasRoutineRules := granted[capability.RuleCreate] || slices.Contains(declarations, capability.RuleCreate)
	hasPublicPost := granted[constants.ConversationMessagePostOperation]
	hasTicketReport := granted[constants.WorkTicketReportOperation]
	hasTeamMembers := granted[constants.TeamMembersListOperation]
	hasAutomaticReport := granted[constants.AutomaticReportSubmitOperation]
	if granted["workflow.runs.start"] && len(turn.uploadedFiles) != 0 {
		turn.referencedFiles = append(slices.Clip(turn.referencedFiles), turn.uploadedFiles...)
	}
	if baseRuntimeID == "" {
		baseRuntimeID = request.runtime.RuntimeID
	}
	supportsStdio, _ := agentapi.ConnectorCompatibility(baseRuntimeID, agentapi.ConnectorTransportStdio)
	useMCP := (hasWorkflowCapabilities || hasPublicPost || hasTicketReport || hasRoutineRules || hasAutomaticReport || hasTeamMembers) && supportsStdio
	turn.instructions = append(turn.instructions, agentapi.CapabilitiesInstructions(useMCP, binary, skill))
	if granted[constants.RuntimeListOperation] && granted[constants.RuntimeModelsListOperation] {
		turn.instructions = append(turn.instructions, agentapi.Instruction{Name: "Runtime discovery", Content: "Only when needed, use " + conversationCommand(constants.RuntimeListOperation, useMCP) + " for enabled CLI IDs and " +
			conversationCommand(constants.RuntimeModelsListOperation, useMCP) + " with runtimeId and optional query for cached default-account model IDs. No live check. Never substitute a requested CLI or model."})
	}
	if hasTeamMembers {
		turn.instructions = append(turn.instructions, agentapi.Instruction{Name: "Team membership", Content: fmt.Sprintf(agentapi.TeamConversationRosterInstructions, conversationCommand(constants.TeamMembersListOperation, useMCP))})
	}
	if hasAutomaticReport {
		delivery := "Read botcli guide " + capability.AutomaticTasksGuide + ". Call botcli routine reports submit with a stable --request-id on the first submission. "
		if useMCP {
			delivery = "Call guide with guideId " + capability.AutomaticTasksGuide + ". Call routine_reports_submit (routine.reports.submit) with a stable requestId on the first submission. "
		}
		turn.instructions = append(turn.instructions, agentapi.Instruction{
			Name:    "Automatic task delivery",
			Content: delivery + "Confirm ok=true before treating the outcome as submitted. Correct rejected input using the tool's guidance. For an uncertain submission, query its receipt using the original request ID.",
		})
	} else if hasPublicPost {
		turn.instructions = append(turn.instructions, mainConversationInstruction(granted, coordinator, useMCP))
	}
	if hasRoutineRules {
		workflowRule := "For a complex subscription, reuse or create and save a workflow, then schedule its confirmed revision. "
		if coordinator {
			workflowRule = "Never use routine.rules for Partner inbox or Independent work failure. Use routine.rules directly for simple schedule management. If a new workflow is needed, dispatch its preparation only. Schedule a confirmed revision only from an authorized user request. "
		}
		turn.instructions = append(turn.instructions, agentapi.Instruction{Name: "Automatic task rules", Content: "Use routine.rules for requested schedules. Read the " + capability.AutomaticTasksGuide + " guide for recurring checks. " + workflowRule + "Set changes_only when the user wants alerts only for changes. When confirmation is automatic, the app shows the saved schedule. Otherwise include the confirmed task href. Saving a schedule must not start a run."})
	}
	if hasTicketReport {
		turn.instructions = append(turn.instructions, workTicketReportInstruction(useMCP, hasPublicPost))
	}
	if granted[constants.WorkTicketDelegateOperation] {
		turn.instructions = append(turn.instructions, delegationInstruction(executionTeamID(chat, request) != "", useMCP))
	}
	if guidance, ok := agentapi.ResourceManagementInstructions(granted["skills.packages.revise"], granted["mcp.connectors.update"]); ok {
		turn.instructions = append(turn.instructions, guidance)
	}
	// 工具绑定是确定的场景事实，不让模型从用户短句猜测当前入口。
	if granted["workflow.source.save"] && (!request.localWorkflowTools || request.workflowCreationSessionID != "") {
		// 创作角色进入会话指令，本轮只补充当前引用。
		turn.instructions = append(turn.instructions,
			agentapi.Instruction{Name: "WORKFLOW_AUTHORING.md", Content: fmt.Sprintf(agentapi.WorkflowAuthoringInstructions, filepath.Join(skill, "references", "workflow-authoring.md"))},
			agentapi.Instruction{Name: "Workflow reference rules", Content: agentapi.WorkflowReferenceInstructions},
		)
		appendCurrentWorkflowReferences(&turn.contextInstructions)
	}

	prepared := preparedAgentConnection{teamMemoryOwner: scope.teamMemoryOwner, singleExecution: hasTicketReport}
	if useMCP {
		prepared.mcpOperations = slices.Sorted(maps.Keys(granted))
		prepared.mcpCatalog = prepared.mcpOperations
		if len(declarations) != 0 {
			prepared.mcpCatalog = append(slices.Clone(prepared.mcpOperations), declarations...)
			slices.Sort(prepared.mcpCatalog)
			prepared.mcpCatalog = slices.Compact(prepared.mcpCatalog)
		}
	}
	return prepared
}

// registerAgentTools 在原生连接上登记本轮授权。连接文件可以复用，工单授权必须绑定当前执行。
func (m *service) registerAgentTools(executionContext context.Context, chat models.Chat, executionID string, request pendingMessage, turn *agentTurn, scope agentBindings, prepared *preparedAgentConnection, skill, binary string) error {
	root := filepath.Dir(filepath.Dir(skill))
	// 原生 MCP 连接会保留工具结构，操作集合变化时使用独立连接。
	identity := []string{chat.ID, request.runtime.RuntimeID, request.runtime.AccountID}
	if request.localWorkflowTools {
		identity = append(identity, "local-workflow")
	}

	useMCP := len(prepared.mcpCatalog) != 0
	if useMCP {
		identity = append(identity, prepared.mcpCatalog...)
	} else {
		scope.declarations = nil
	}
	if prepared.singleExecution {
		identity = append(identity, executionID)
	}
	key := agentIdentity(strings.Join(identity, "\x00"))
	path, activate, finish, err := m.agent.PrepareConnection(filepath.Join(root, constants.AgentCLIContextDirectory), key, m.agentEndpoint, capability.GrantSpec{
		Lifecycle: executionContext, ExecutionID: executionID, SharedLocalToken: request.localWorkflowTools, SingleExecution: prepared.singleExecution,
		Bindings: scope.handlers, MCPDeclarations: scope.declarations, FileRoots: scope.roots, FilePaths: turn.referencedFiles, ManagedSpace: turn.workspace.Path,
		Record: func(ctx context.Context, op capability.Operation, result capability.Result) error {
			fact := eventlog.AgentCommandData{CommandID: result.CommandID, Operation: op.ID, Completion: op.Completion}
			_, err := m.journal.AppendExecutionFacts(ctx, chat.ID, []eventlog.AppendInput{{Type: constants.ChatEventTypeAgentCommandCommitted,
				ExecutionID: executionID, InvocationID: executionID, Data: marshalData(fact)}})
			return err
		}, Validate: func(context.Context) error {
			// 能力在接纳后激活，生命周期由原执行占位持有。
			if !m.IsExecutionActive(chat.ID, executionID) {
				return status_error.AgentContextUnauthorized
			}
			return nil
		}})
	if err != nil {
		return err
	}
	prepared.activate, prepared.finish = activate, finish
	// 两种传输都由宿主绑定连接文件，模型只消费稳定工具说明。
	if useMCP {
		turn.connectors = append(turn.connectors, agentapi.ConnectorDeclaration{ID: constants.AgentCLIMCPConnectorID, Name: "NeuxBot", RuntimeKey: constants.AgentCLIMCPServerName, Transport: agentapi.ConnectorTransportStdio, Command: binary, Arguments: []string{"mcp", "serve", "--context", path}})
	}

	// 工单的进程随本轮连接重新装配，原生会话的兼容字段仍由原工具集合决定。
	if !useMCP || prepared.singleExecution {
		prepared.cliContextFile = path
		prepared.cliExecutable = binary
	}
	return nil
}

// availableSystemSkill 只检查已发布的本地系统技能。
func availableSystemSkill(directory string) bool {
	if directory == "" {
		return false
	}
	for _, path := range []string{filepath.Join(directory, "SKILL.md"), builtinskills.CLIPath(directory)} {
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			return false
		}
	}
	return true
}

// appendCurrentWorkflowReferences 归并本轮引用，由统一上下文投影发送一次。
// 本轮没有引用时省略字段，其余本轮事实继续发送。
func appendCurrentWorkflowReferences(contextInstructions *[]agentapi.Instruction) {
	var references []agentapi.TurnFact
	context := make([]agentapi.Instruction, 0, len((*contextInstructions))+1)
	for _, instruction := range *contextInstructions {
		switch instruction.Name {
		case "WORKFLOW_CANVAS_REFERENCES.md", "WORKFLOW_RUN_REFERENCE.md":
			if value := json.RawMessage(instruction.Content); json.Valid(value) {
				references = append(references, agentapi.TurnFact{Name: instruction.Name, Value: value})
			}
		default:
			context = append(context, instruction)
		}
	}
	if len(references) > 0 {
		encoded, _ := json.Marshal(references)
		context = append(context, agentapi.Instruction{Name: "Current workflow references", Content: string(encoded)})
	}
	*contextInstructions = context
}
