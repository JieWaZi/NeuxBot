package execution

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"

	"github.com/JieWaZi/NeuxBot/server/internal/mcpclient/oauthrelay"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins/authorization"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// preparedPlugins 是原生消费者租约保护的能力投射，不创建独立 Skill/MCP 资源。
type preparedPlugins struct {
	// targets 是已核验且本次只经原生入口加载的不可变组件。
	targets []plugins.NativeTarget
	// skills 是可按需读取的原始插件技能。
	skills []agentapi.Skill
	// connectors 是经过配置和传输能力检查的派生连接器。
	connectors []models.MCPConnector
	// hostedRoutes 只为原生启动保留本机地址和秘密，不进入连接器摘要。
	hostedRoutes map[string]oauthrelay.Lease
	// environment 是技能授权投射使用的私有进程变量。
	environment map[string]string
	// snapshots 记录实际交付组件与版本事实。
	snapshots []plugins.Snapshot
	// pluginLeases 只持有成功交付组件的资源，空结果也能直接释放。
	pluginLeases
}

// pluginResourceSelection 冻结插件交付约束，不持有消息、附件或本轮执行能力。
type pluginResourceSelection struct {
	// managedAccount 允许在已选择的应用托管账号下准备 Codex 插件缓存。
	managedAccount bool
	// selectedPluginIDs 是必须成功交付的显式插件身份。
	selectedPluginIDs []string
	// allowedConnectorIDs 是交付连接器的冻结白名单。
	allowedConnectorIDs *[]string
	// allowedAgentDomains 是入口冻结的软件能力范围。
	allowedAgentDomains *[]string
}

// frozenPluginResources 固定廉价仓储事实，资源方法只消费这些描述值。
type frozenPluginResources struct {
	// native 记录本次接纳选用原生格式的插件，在技能去重后固定。
	native map[string]bool
	// wakerID 是声明所属伙伴，冷获取时沿同一安装范围复核。
	wakerID string
	// pluginIDs 是冷准备占位期间即保护管理回收的候选插件身份。
	pluginIDs []string
	// key 仅包含安装、版本、配置与交付限制，不包含消息或授权令牌。
	key string
	// selection 是固定的插件交付约束。
	selection pluginResourceSelection
	// detection 提供已注册目标的资源目录与版本适配信息。
	detection agentapi.DetectionResult
	// declarations 持有启用版本的目标、普通配置与秘密存在性，不携带明文秘密或授权材料。
	declarations []declaredPlugin
}

// declaredPlugin 在一轮声明中只解析一次 CLI 目标，技能归属和交付策略共用结果。
type declaredPlugin struct {
	// PluginExecutionDeclaration 描述原始安装的固定版本、设置和账号代次。
	models.PluginExecutionDeclaration
	// target 是已去除桥接接管请求头的标准目标，不含账号材料。
	target plugins.Package
	// targetErr 留给选择阶段按是否显式指定插件处理。
	targetErr error
}

func pluginSelection(request pendingMessage) pluginResourceSelection {
	return pluginResourceSelection{
		managedAccount:      request.runtime.AccountID != "" && request.runtime.AccountID != agentapi.SystemAccountID,
		selectedPluginIDs:   slices.Clone(request.message.PluginIDs),
		allowedConnectorIDs: cloneConnectorAllowlist(request.allowedConnectorIDs),
		allowedAgentDomains: cloneConnectorAllowlist(request.allowedAgentDomains),
	}
}

func pluginTargetDigest(sourceRoot, targetRoot, verifiedDigest string) (string, error) {
	if filepath.Clean(sourceRoot) == filepath.Clean(targetRoot) && verifiedDigest != "" {
		return verifiedDigest, nil
	}
	return plugins.ContentDigest(targetRoot)
}

// freezePluginResources 仅读取安装事实，不启动桥接或访问插件内容。
func (m *service) freezePluginResources(ctx context.Context, waker string, request pendingMessage, detection agentapi.DetectionResult) (frozenPluginResources, error) {
	var declarations []models.PluginExecutionDeclaration
	if m.pluginController != nil {
		var err error
		declarations, err = m.pluginController.ExecutionDeclarations(ctx, waker)
		if err != nil {
			return frozenPluginResources{}, err
		}
	}
	cli := cmp.Or(detection.Runtime.BaseRuntimeID, detection.Runtime.ID)
	selection := pluginSelection(request)
	fixed := make([]declaredPlugin, len(declarations))
	for i, declaration := range declarations {
		target, _, err := plugins.DeclaredTarget(declaration.Package, cli)
		fixed[i] = declaredPlugin{PluginExecutionDeclaration: declaration, target: target, targetErr: err}
	}
	// 仓储返回顺序与连接复用无关。只排序本轮的声明，不改动仓储切片。
	slices.SortFunc(fixed, func(a, b declaredPlugin) int { return strings.Compare(a.ID, b.ID) })
	identities := make([]map[string]any, 0, len(fixed))
	pluginIDs := make([]string, 0, len(fixed))
	native := map[string]bool{}
	for i := range fixed {
		declaration := &fixed[i]
		pluginIDs = append(pluginIDs, declaration.ID)
		identities = append(identities, map[string]any{
			"id": declaration.ID, "versionId": declaration.VersionID, "digest": declaration.Digest,
			"trustedAt": declaration.TrustedAt, "revision": declaration.ConfigurationRevision, "accountGeneration": declaration.AccountGeneration,
		})
		if declaration.targetErr == nil && nativePluginEligible(cli, detection.Version, declaration.target, selection, detection) {
			native[declaration.ID] = true
		}
	}
	for _, id := range selection.selectedPluginIDs {
		if _, ok := slices.BinarySearch(pluginIDs, id); !ok {
			return frozenPluginResources{}, status_error.PluginNotReady
		}
	}
	delivery := []any{cli, detection.Runtime.ID, detection.ResolvedBinary, detection.Version, native, detection.Runtime.SkillDirectoryName}
	body, err := json.Marshal([]any{waker, delivery, identities, request.allowedConnectorIDs, request.allowedAgentDomains})
	if err != nil {
		return frozenPluginResources{}, status_error.BadRequest
	}
	digest := sha256.Sum256(body)
	return frozenPluginResources{wakerID: waker, pluginIDs: pluginIDs, key: hex.EncodeToString(digest[:]), selection: selection, native: native, detection: detection, declarations: fixed}, nil
}

// recheckPluginDeclarations 在冷连接开始时复核安装范围，接纳前的选择不能覆盖停用、换版或撤权。
func (m *service) recheckPluginDeclarations(ctx context.Context, frozen frozenPluginResources) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if m.pluginController == nil {
		return nil
	}
	current, err := m.pluginController.ExecutionDeclarations(ctx, frozen.wakerID)
	if err != nil {
		return err
	}
	if len(current) != len(frozen.declarations) {
		return status_error.PluginVersionConflict
	}
	byID := make(map[string]models.PluginExecutionDeclaration, len(current))
	for _, declaration := range current {
		byID[declaration.ID] = declaration
	}
	for i := range frozen.declarations {
		declaration := &frozen.declarations[i]
		actual, exists := byID[declaration.ID]
		if !exists || actual.VersionID != declaration.VersionID || actual.Digest != declaration.Digest || actual.TrustedAt != declaration.TrustedAt {
			return status_error.PluginVersionConflict
		}
		if actual.AccountGeneration != declaration.AccountGeneration {
			return status_error.PluginAccountConflict
		}
		if actual.ConfigurationRevision != declaration.ConfigurationRevision {
			return status_error.PluginConfigurationConflict
		}
	}

	return nil
}

// acquirePluginResources 逐个准备插件，只有实际交付的组件能把租约带进热连接。
func (m *service) acquirePluginResources(ctx context.Context, frozen frozenPluginResources, usage ...authorization.Usage) (preparedPlugins, error) {
	if err := m.recheckPluginDeclarations(ctx, frozen); err != nil {
		return preparedPlugins{}, err
	}
	result := preparedPlugins{environment: map[string]string{}}
	for i := range frozen.declarations {
		declaration := &frozen.declarations[i]
		d := pluginDelivery{required: slices.Contains(frozen.selection.selectedPluginIDs, declaration.ID), native: frozen.native[declaration.ID]}
		delivered, err := m.deliverPlugin(ctx, frozen, declaration, &result, &d, usage)
		if err != nil {
			d.leases.close()
			result.close()
			return preparedPlugins{}, err
		}
		if !delivered {
			d.leases.close()
			continue
		}
		result.resources = append(result.resources, d.leases.resources...)
		result.targetReleases = append(result.targetReleases, d.leases.targetReleases...)
		result.updates = append(result.updates, d.leases.updates...)
	}
	return result, nil
}

// pluginLeases 让文件视图与账号各自跟随真实消费者关闭，准备失败时两者一起撤销。
type pluginLeases struct {
	// resources 包含内容目录、身份占用和本地转发路由。
	resources []func()
	// targetReleases 随 CLI 的物理插件视图释放。
	targetReleases []func()
	// updates 仅更新成功交付的账号引用。
	updates []func(...authorization.Usage)
}

// retain 将幂等释放放在资源转移处，失败回滚和正常关闭共用相同的释放顺序。
func (l *pluginLeases) retain(release func()) {
	l.resources = append(l.resources, sync.OnceFunc(release))
}

func (l pluginLeases) updateUsage(usage ...authorization.Usage) {
	for _, update := range l.updates {
		update(usage...)
	}
}

func (l pluginLeases) release() {
	for _, release := range slices.Backward(l.resources) {
		release()
	}
}

func (l pluginLeases) releaseTargets() {
	for _, release := range slices.Backward(l.targetReleases) {
		release()
	}
}

func (l pluginLeases) close() {
	l.releaseTargets()
	l.release()
}

// mergePluginSkills 合并相同内容，聊天忽略存在多个不同版本的歧义名称。
func mergePluginSkills(independent, derived []agentapi.Skill) []agentapi.Skill {
	result := make([]agentapi.Skill, 0, len(independent)+len(derived))
	indexes := map[string]int{}
	conflicts := map[string]bool{}
	for _, item := range append(append([]agentapi.Skill{}, independent...), derived...) {
		existing, ok := indexes[item.Name]
		if !ok {
			indexes[item.Name] = len(result)
			result = append(result, item)
			continue
		}
		if item.Digest == "" || result[existing].Digest != item.Digest {
			conflicts[item.Name] = true
			continue
		}
		// 插件内容已持有执行租约，去重后继续使用受保护的不可变目录。
		result[existing].Path = item.Path
	}
	if len(conflicts) != 0 {
		result = slices.DeleteFunc(result, func(skill agentapi.Skill) bool { return conflicts[skill.Name] })
	}
	return result
}

// pluginSelectionFacts 投影本轮实际选中的插件与已交付连接器名称。
func pluginSelectionFacts(selected []plugins.Snapshot, connectors []agentapi.Connector) []selectedPluginFact {
	result := make([]selectedPluginFact, 0, len(selected))
	for _, plugin := range selected {
		fact := selectedPluginFact{Name: plugin.Name}
		for _, connector := range connectors {
			if connector.RuntimeKey == "" || !slices.Contains(plugin.ComponentIDs, connector.ID) {
				continue
			}
			name := connector.RuntimeKey
			if plugin.Runtime == agentapi.RuntimeIDCodex {
				name = "mcp__" + name
			}
			fact.Connectors = append(fact.Connectors, name)
		}
		result = append(result, fact)
	}
	return result
}

// selectedPluginFact 描述当前输入引用的已交付插件。
type selectedPluginFact struct {
	// Name 是插件展示名称。
	Name string `json:"name"`
	// Connectors 是本次选中插件可调用的原生连接器名称。
	Connectors []string `json:"connectors,omitempty"`
}

var pluginCLIVersion = regexp.MustCompile(`([0-9]+)\.([0-9]+)\.([0-9]+)`)
var cursorPluginBuild = regexp.MustCompile(`^[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[[:xdigit:]]+$`)

// nativePluginVersionSupported 根据已核实的 CLI 版本判断是否可以选择原生安装入口。
func nativePluginVersionSupported(cli, version string) bool {
	minimum := []int{}
	switch cli {
	case agentapi.RuntimeIDCodex:
		minimum = []int{0, 161, 0}
	case agentapi.RuntimeIDClaude:
		minimum = []int{2, 1, 159}
	case constants.RuntimeIDWorkBuddy:
		minimum = []int{2, 181, 0}
	case constants.RuntimeIDQoder:
		minimum = []int{1, 1, 83}
	case constants.RuntimeIDGrok:
		minimum = []int{1, 0, 45}
	case constants.RuntimeIDPi:
		minimum = []int{0, 85, 1}
	case constants.RuntimeIDCursor:
		if !cursorPluginBuild.MatchString(version) {
			return false
		}
		minimum = []int{2026, 11, 5}
	default:
		return false
	}
	match := pluginCLIVersion.FindStringSubmatch(version)
	if len(match) != 4 {
		return false
	}
	for index, wanted := range minimum {
		value, err := strconv.Atoi(match[index+1])
		if err != nil {
			return false
		}
		if value != wanted {
			return value > wanted
		}
	}
	return true
}

// nativePluginEligible 在冻结阶段判定整包原生加载能否兑现当前组件、身份和权限。
func nativePluginEligible(cli, version string, pkg plugins.Package, selection pluginResourceSelection, detection agentapi.DetectionResult) bool {
	if !nativePluginVersionSupported(cli, version) || selection.allowedConnectorIDs != nil || selection.allowedAgentDomains != nil {
		return false
	}
	if cli == constants.RuntimeIDCodex && !selection.managedAccount {
		return false
	}
	if cli == constants.RuntimeIDQoder {
		executable := strings.ToLower(filepath.Base(detection.ResolvedBinary))
		if strings.Contains(strings.ToLower(detection.Runtime.ID), "qoder-cn") || strings.HasPrefix(executable, "qoderclicn") || strings.HasPrefix(executable, "qodercn") || strings.HasPrefix(executable, "qoder-cn") {
			return false
		}
	}
	format, err := plugins.TargetFormat(pkg, cli)
	if err != nil || format == "projection" || len(plugins.TargetAuthenticationBindings(pkg, cli)) > 0 {
		return false
	}
	// Claude 同时注册宿主 MCP 时使用 strict-mcp-config；Pi 的 package 声明不包含 MCP。
	if (cli == constants.RuntimeIDClaude || cli == constants.RuntimeIDPi) && len(pkg.Servers) > 0 {
		return false
	}
	for _, server := range pkg.Servers {
		transport := pluginTransport(server)
		if supported, _ := agentapi.ConnectorCompatibility(cli, transport); !supported {
			return false
		}
	}
	return len(pkg.Skills) > 0 || len(pkg.Servers) > 0
}

// pluginProjection 决定技能和服务能否交付。冷连接只装配已通过白名单、传输和绑定检查的服务。
func pluginProjection(pluginID string, logical, target plugins.Package, request pluginResourceSelection, detection agentapi.DetectionResult, launcher string, native bool) ([]plugins.Server, error) {
	cli := cmp.Or(detection.Runtime.BaseRuntimeID, detection.Runtime.ID)
	bindings := plugins.TargetAuthenticationBindings(logical, cli)
	skillBindings := plugins.TargetSkillAuthenticationBindings(logical, cli)
	auth := logical.Integration.Authentication
	if auth != nil && (len(auth.Bindings) > 0 || len(auth.SkillBindings) > 0) && len(bindings) == 0 && len(skillBindings) == 0 {
		return nil, status_error.PluginCapabilityUnsupported
	}
	// 已绑定技能会把业务账号环境交给整个 CLI，受限任务无法将它压缩到单个工具。
	if (request.allowedConnectorIDs != nil || request.allowedAgentDomains != nil) && len(skillBindings) > 0 {
		return nil, status_error.PluginForbidden
	}
	required := slices.Contains(request.selectedPluginIDs, pluginID)
	var servers []plugins.Server
	hasSkills := false
	if !native && detection.Runtime.SkillDirectoryName == "" && required && len(target.Skills) > 0 {
		return nil, status_error.PluginCapabilityUnsupported
	}
	if native || detection.Runtime.SkillDirectoryName != "" {
		for _, skill := range target.Skills {
			if auth != nil {
				matches := func(b plugins.SkillAuthenticationBinding) bool { return b.Skill == skill.Key }
				if slices.ContainsFunc(auth.SkillBindings, matches) && !slices.ContainsFunc(skillBindings, matches) {
					return nil, status_error.PluginCapabilityUnsupported
				}
			}
			hasSkills = true
		}
	}
	for _, server := range target.Servers {
		if request.allowedConnectorIDs != nil && !slices.Contains(*request.allowedConnectorIDs, plugins.ComponentID(pluginID, "mcp:"+server.Key)) {
			continue
		}
		transport := pluginTransport(server)
		if supported, _ := agentapi.ConnectorCompatibility(cli, transport); !supported || (!native && transport == constants.RuntimeConnectorTransportStdio && launcher == "") {
			if required {
				return nil, status_error.PluginCapabilityUnsupported
			}
			continue
		}
		if auth != nil {
			matches := func(b plugins.AuthenticationBinding) bool { return b.Server == server.Key }
			if slices.ContainsFunc(auth.Bindings, matches) && !slices.ContainsFunc(bindings, matches) {
				return nil, status_error.PluginCapabilityUnsupported
			}
		}
		servers = append(servers, server)
	}
	if !hasSkills && len(servers) == 0 {
		return nil, status_error.PluginNotReady
	}
	return servers, nil
}

// selectNativePluginSkills 只消费发布声明。先排除跨目录重名，再决定哪些技能需要独立投影。
func (m *service) selectNativePluginSkills(ctx context.Context, frozen frozenPluginResources, independent ...agentapi.Skill) ([]agentapi.Skill, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	owners := make(map[string]string)
	for _, skill := range independent {
		owners[skill.Name] = ""
	}
	for i := range frozen.declarations {
		d := &frozen.declarations[i]
		if d.targetErr != nil {
			continue
		}
		for _, skill := range d.target.Skills {
			if previous, exists := owners[skill.Name]; exists {
				delete(frozen.native, previous)
				delete(frozen.native, d.ID)
			} else {
				owners[skill.Name] = d.ID
			}
		}
	}
	result := []agentapi.Skill{}
	for i := range frozen.declarations {
		d := &frozen.declarations[i]
		native := frozen.native[d.ID]
		if err := d.checkSelection(frozen, m.pluginLauncher, native); err != nil {
			if slices.Contains(frozen.selection.selectedPluginIDs, d.ID) {
				return nil, err
			}
			continue
		}
		if native || frozen.detection.Runtime.SkillDirectoryName == "" {
			continue
		}
		for _, skill := range d.target.Skills {
			result = append(result, agentapi.Skill{Name: skill.Name, Path: filepath.Join(m.skillDataDirectory, d.ContentPath, d.target.SourcePath, skill.Path), Digest: skill.Digest})
		}
	}
	return result, nil
}

// checkSelection 使用秘密存在性校验必填项。只有冷连接会读取对应明文。
func (d *declaredPlugin) checkSelection(frozen frozenPluginResources, launcher string, native bool) error {
	if d.targetErr != nil {
		return d.targetErr
	}
	secrets := make(map[string]string, len(d.ConfiguredSecrets))
	for _, name := range d.ConfiguredSecrets {
		secrets[name] = "configured"
	}
	if _, err := pluginConfiguration(d.Package, d.TrustedAt, d.Values, secrets); err != nil {
		return err
	}
	_, err := pluginProjection(d.ID, d.Package, d.target, frozen.selection, frozen.detection, launcher, native)
	return err
}

// pluginConfiguration 的字段来自同一标准清单。CLI 目标只接管授权头，不产生第二份配置声明。
func pluginConfiguration(pkg plugins.Package, trustedAt int64, values, secrets map[string]string) (plugins.Extension, error) {
	if pkg.RequiresTrust() && trustedAt == 0 {
		return plugins.Extension{}, status_error.MCPConnectorTrustRequired
	}
	extension, err := plugins.ClientExtension(pkg)
	if err != nil {
		return plugins.Extension{}, err
	}
	return extension, extension.ValidateValues(values, secrets)
}

// pluginTransport 统一标准清单和运行时的 HTTP 类型拼写。
func pluginTransport(server plugins.Server) constants.RuntimeConnectorTransport {
	if server.Type == "streamable-http" {
		return constants.RuntimeConnectorTransportStreamableHTTP
	}
	return constants.RuntimeConnectorTransport(server.Type)
}
