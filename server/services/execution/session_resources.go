package execution

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// sessionResourceKey 用保存的配置事实区分资源，不把明文凭据或测试结果带入会话声明。
func sessionResourceKey(pluginKey, workspaceConfiguration string, connectors []models.MCPConnector) string {
	connectors = slices.Clone(connectors)
	slices.SortFunc(connectors, func(a, b models.MCPConnector) int { return strings.Compare(a.ID, b.ID) })
	identities := make([]any, 0, len(connectors))
	for _, connector := range connectors {
		nativeName := connector.RuntimeKey
		if nativeName == "" {
			nativeName = connector.Name
		}
		environment, headers := slices.Clone(connector.Environment), slices.Clone(connector.Headers)
		for _, definitions := range [][]models.MCPSecretDefinition{environment, headers} {
			slices.SortFunc(definitions, func(a, b models.MCPSecretDefinition) int { return strings.Compare(a.Name, b.Name) })
		}
		// Value 的 JSON 契约明确排除明文；只纳入持久定义与密文，忽略刷新和探测状态。
		identities = append(identities, []any{connector.ID, nativeName, connector.Transport, connector.Command, connector.Arguments, connector.URL, connector.TimeoutMS, environment, headers})
	}
	body, _ := json.Marshal([]any{pluginKey, workspaceConfiguration, identities})
	return agentIdentity(string(body))
}

// runtimeConnectorDeclarations 使用实际原生名称声明配置，不把管理展示名写入会话 metadata。
func runtimeConnectorDeclarations(connectors []models.MCPConnector) []agentapi.ConnectorDeclaration {
	result := make([]agentapi.ConnectorDeclaration, 0, len(connectors))
	for _, connector := range connectors {
		nativeName := connector.RuntimeKey
		if nativeName == "" {
			nativeName = connector.Name
		}
		result = append(result, agentapi.ConnectorDeclaration{
			ID: connector.ID, Name: nativeName, RuntimeKey: connector.RuntimeKey,
			Transport: agentapi.ConnectorTransport(connector.Transport), Command: connector.Command,
			Arguments: slices.Clone(connector.Arguments), URL: connector.URL, TimeoutMS: connector.TimeoutMS,
		})
	}
	return result
}

// runtimeConnectorResources 只在冷获取时展开实际连接秘密，本轮显式选择由实际输入保存。
func runtimeConnectorResources(connectors []models.MCPConnector) []agentapi.Connector {
	result := make([]agentapi.Connector, 0, len(connectors))
	for _, connector := range connectors {
		result = append(result, agentapi.Connector{
			ID: connector.ID, Name: connector.Name, RuntimeKey: connector.RuntimeKey,
			Transport: agentapi.ConnectorTransport(connector.Transport), Command: connector.Command,
			Arguments: slices.Clone(connector.Arguments), URL: connector.URL, TimeoutMS: connector.TimeoutMS,
			Environment: connectorSecretValues(connector.Environment), Headers: connectorSecretValues(connector.Headers),
		})
	}
	return result
}

// sessionResources 是发送与分叉共用的本轮声明。密钥和插件租约由原生连接实际取得资源时加载。
type sessionResources struct {
	// skills 是该伙伴已启用的技能。
	skills []models.SkillWithState
	// skillCatalogUnavailable 区分目录读取失败与确实没有启用的技能。
	skillCatalogUnavailable bool
	// connectors 只含当前适配器支持的已启用连接器。
	connectors []models.MCPConnector
	// declarations 不包含宿主临时签发的连接参数，用于比较原生会话兼容性。
	declarations []agentapi.ConnectorDeclaration
	// plugins 记录插件选择及版本，供声明和实际获取共同使用。
	plugins frozenPluginResources
}

// sessionResourcesForTurn 对原生会话与协调回合跳过伙伴资源，普通发送和分叉走相同的适配器筛选。
func (m *service) sessionResourcesForTurn(ctx context.Context, chat models.Chat, request pendingMessage, runtimeEnvironment models.RuntimeEnvironment) (sessionResources, error) {
	var resources sessionResources
	if chat.ChatMode == constants.ChatModeCLI || request.mainConversationCoordinator() {
		return resources, nil
	}
	wakerID := chat.WakerID
	resources.skills, resources.skillCatalogUnavailable = m.enabledChatSkills(ctx, wakerID)
	var err error
	if m.connectorController != nil {
		resources.connectors, err = m.connectorController.ExecutionDeclarations(
			ctx,
			wakerID,
		)
		if err != nil {
			return sessionResources{}, err
		}
	}
	resources.connectors = slices.DeleteFunc(resources.connectors, func(connector models.MCPConnector) bool {
		supported, _ := agentapi.ConnectorCompatibility(nativeProvider(runtimeEnvironment), agentapi.ConnectorTransport(connector.Transport))
		return !supported
	})
	if !selectedConnectorsAreEnabled(request.message.ConnectorIDs, resources.connectors) {
		return sessionResources{}, status_error.BadRequest
	}
	resources.declarations = runtimeConnectorDeclarations(resources.connectors)
	resources.plugins, err = m.freezePluginResources(ctx, wakerID, request, runtimeEnvironment.Detection)
	if err != nil {
		return sessionResources{}, err
	}
	return resources, nil
}

// agentTurnInputs 把本轮业务输入与已启用的原生资源合在一起，宿主授权在此之后追加。
func (m *service) agentTurnInputs(state messageChat, request pendingMessage, files *preparedMessageFiles, resources sessionResources) agentTurn {
	if state.chat.ChatMode == constants.ChatModeCLI {
		turn := agentTurn{workspace: nativeWorkspace(state, request, files)}
		if len(files.projectEntries) > 0 {
			// 只提供经过核验的绝对路径映射，不使用伙伴工作区的相对目录指令。
			encoded, _ := json.Marshal(files.projectEntries)
			turn.contextInstructions = []agentapi.Instruction{{Name: "Project entries", Content: string(encoded)}}
		}
		return turn
	}
	instructions, facts := nativeInstructionInputs(request, files)
	return agentTurn{
		workspace: nativeWorkspace(state, request, files), skills: m.nativeSkills(resources.skills), connectors: resources.declarations,
		instructions: instructions, contextInstructions: facts, referencedFiles: files.referencedFiles, uploadedFiles: files.attachments.RuntimePaths,
	}
}
