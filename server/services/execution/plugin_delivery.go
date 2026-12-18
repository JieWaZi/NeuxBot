package execution

import (
	"cmp"
	"context"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/mcpclient/oauthrelay"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins/authorization"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins/commandbridge"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/plugininstallation"
)

// pluginDelivery 只在冷连接的单个插件准备期间存在，失败时不向消费者交付部分结果。
type pluginDelivery struct {
	// required 表示本轮显式选择，缺失组件必须报告失败。
	required bool
	// native 表示整包由 CLI 发现，不再单独挂载同一技能或连接器。
	native bool
	// target 是从实际安装版本派生的 CLI 目标。
	target plugins.Package
	// root 是验证后的目标根目录。
	root string
	// data 是该安装独占的持久目录。
	data string
	// snapshot 只记录已交付的组件身份和版本。
	snapshot plugins.Snapshot
	// leases 是成功前可一起撤销的临时占用。
	leases pluginLeases
	// hosted 指向托管授权唯一允许的服务，其他交付方式为空。
	hosted *plugins.Server
	// declared 是当前 CLI 可以承接的认证声明。
	declared []plugins.AuthenticationBinding
	// bindings 只在本次组件装配期间持有账号材料，不进入快照。
	bindings []commandbridge.Binding
	// executionID 仅用于慢阶段诊断。
	executionID string
}

// deliverPlugin 先比对版本，再检查内容，最后取得账号并装配组件。
// 只有就绪条件不满足时可以跳过可选插件。读取失败、版本变化和授权冲突直接终止。
func (m *service) deliverPlugin(ctx context.Context, frozen frozenPluginResources, declaration *declaredPlugin, result *preparedPlugins, d *pluginDelivery, usage []authorization.Usage) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if len(usage) > 0 {
		d.executionID = usage[0].ExecutionID
	}
	started := time.Now()
	id := declaration.ID
	version, err := m.pluginController.Version(ctx, declaration.VersionID)
	if err != nil {
		return false, err
	}
	if version.ID != declaration.VersionID || version.PluginID != id || version.Digest != declaration.Digest || version.TrustedAt != declaration.TrustedAt {
		return false, status_error.PluginVersionConflict
	}
	if err := plugins.ValidateContract(version.Package); err != nil {
		return false, err
	}
	configuration, err := m.pluginController.ExecutionConfiguration(ctx, id)
	if err != nil {
		return false, err
	}
	if configuration.Revision != declaration.ConfigurationRevision {
		return false, status_error.PluginConfigurationConflict
	}

	cli := cmp.Or(frozen.detection.Runtime.BaseRuntimeID, frozen.detection.Runtime.ID)
	d.snapshot = plugins.Snapshot{ID: id, Name: declaration.Name, VersionID: version.ID, Version: version.Version,
		Runtime: cli, Profile: cli + "/skill-mcp", SourceDigest: version.Digest, Delivery: constants.PluginDeliveryProjection, LoadStage: constants.PluginLoadStagePrepared,
		ConfigurationRevision: configuration.Revision, AccountGeneration: declaration.AccountGeneration}
	d.data = filepath.Join(m.skillDataDirectory, "plugins", "data", id)
	values, err := pluginDeliveryValues(version, configuration)
	if err != nil {
		return d.unavailable(err)
	}
	source, err := plugins.ContentPath(m.skillDataDirectory, version.ContentPath)
	if err != nil {
		return d.unavailable(err)
	}
	if err := m.retainPluginContent(d, source); err != nil {
		return false, err
	}
	if err := d.verifyTarget(source, version.Package); err != nil {
		return d.unavailable(err)
	}

	if server, hosted := version.Package.HostedOAuthServer(); hosted {
		if m.pluginInstallations == nil {
			return d.unavailable(status_error.PluginNotReady)
		}
		d.hosted = &server
	}
	servers, err := pluginProjection(id, version.Package, d.target, frozen.selection, frozen.detection, m.pluginLauncher, d.native)
	if err != nil {
		return d.unavailable(err)
	}
	var accountID string
	d.bindings, accountID, err = m.pluginIdentity(ctx, d, version, configuration, usage)
	if err != nil {
		return false, err
	}
	var skills []agentapi.Skill
	if d.native || frozen.detection.Runtime.SkillDirectoryName != "" {
		skills, err = d.skills()
		if err != nil {
			return false, err
		}
	}
	d.declared = plugins.TargetAuthenticationBindings(version.Package, cli)
	connectors, err := m.pluginConnectors(ctx, d, result, servers, values)
	if err != nil {
		return false, err
	}
	if len(d.snapshot.ComponentIDs) == 0 {
		return d.unavailable(status_error.PluginNotReady)
	}
	if len(d.bindings) > 0 {
		if err := d.bindComponents(result, connectors, accountID, m.skillDataDirectory); err != nil {
			return false, err
		}
	}
	if d.native {
		if err := m.publishNativePlugin(ctx, d, result); err != nil {
			return false, err
		}
	} else {
		result.skills = append(result.skills, skills...)
	}
	result.connectors = append(result.connectors, connectors...)
	result.snapshots = append(result.snapshots, d.snapshot)
	d.logSlowStage("total", started)
	return true, nil
}

func (d *pluginDelivery) unavailable(err error) (bool, error) {
	if d.required {
		return false, err
	}
	return false, nil
}

func (d *pluginDelivery) logSlowStage(stage string, started time.Time) {
	if elapsed := time.Since(started); elapsed >= 100*time.Millisecond {
		logx.Warnf("chat plugin preparation stage slow: execution_id=%s plugin_id=%s stage=%s duration=%s", d.executionID, d.snapshot.ID, stage, elapsed)
	}
}

// pluginDeliveryValues 一次校验配置并按默认值、用户设置、秘密的顺序展开。
func pluginDeliveryValues(version models.PluginVersion, configuration models.PluginConfiguration) (map[string]string, error) {
	secrets := map[string]string{}
	for _, secret := range configuration.Secrets {
		if secret.Configured {
			secrets[secret.Name] = secret.Value
		}
	}

	extension, err := pluginConfiguration(version.Package, version.TrustedAt, configuration.Values, secrets)
	if err != nil {
		return nil, err
	}
	values := map[string]string{}
	for _, field := range extension.Config {
		if !field.Secret {
			values[field.Key] = field.Default
		}
	}

	maps.Copy(values, configuration.Values)
	maps.Copy(values, secrets)
	return values, nil
}

// retainPluginContent 保护内容和持久目录，避免校验到交付之间被回收。
func (m *service) retainPluginContent(d *pluginDelivery, source string) error {
	if err := os.MkdirAll(d.data, 0700); err != nil {
		return status_error.PluginStorageError
	}
	if m.pluginContents == nil {
		return nil
	}
	started := time.Now()
	release, err := m.pluginContents.Acquire(source, d.data)
	d.logSlowStage("content_lease", started)
	if err != nil {
		return err
	}
	d.leases.retain(release)
	return nil
}

// verifyTarget 只为与来源不同的实际子目录额外计算摘要。
func (d *pluginDelivery) verifyTarget(source string, pkg plugins.Package) error {
	started := time.Now()
	err := plugins.VerifyContent(source, d.snapshot.SourceDigest)
	d.logSlowStage("content_verify", started)
	if err != nil {
		return err
	}
	d.target, d.root, err = plugins.SelectTarget(source, pkg, d.snapshot.Runtime)
	if err != nil {
		return err
	}
	d.snapshot.TargetVersion = d.target.Manifest.Version
	started = time.Now()
	d.snapshot.TargetDigest, err = pluginTargetDigest(source, d.root, d.snapshot.SourceDigest)
	d.logSlowStage("target_digest", started)
	return err
}

// pluginIdentity 先占用身份再读账号代次。托管授权只取代次，令牌留在本地转发服务中。
func (m *service) pluginIdentity(ctx context.Context, d *pluginDelivery, version models.PluginVersion, configuration models.PluginConfiguration, usage []authorization.Usage) ([]commandbridge.Binding, string, error) {
	if version.Package.Integration.Authentication == nil {
		return nil, "", nil
	}
	id := d.snapshot.ID
	if m.pluginInstallations != nil {
		update, release, err := m.pluginInstallations.IdentityLease(id, usage...)
		if err != nil {
			return nil, "", err
		}
		d.leases.retain(release)
		d.leases.updates = append(d.leases.updates, update)
	}
	var err error
	account := models.PluginAccount{PluginID: id}
	if d.hosted != nil {
		account.Generation, err = m.pluginController.AccountGeneration(ctx, id)
	} else {
		account, err = m.pluginController.Account(ctx, id)
	}
	if err != nil {
		return nil, "", err
	}
	if account.Generation != d.snapshot.AccountGeneration {
		return nil, "", status_error.PluginAccountConflict
	}
	return plugininstallation.DeliveryAuthentication(version, configuration, account, d.snapshot.Runtime)
}

func (d *pluginDelivery) skills() ([]agentapi.Skill, error) {
	id := d.snapshot.ID
	for _, skill := range plugins.TargetSkillAuthenticationBindings(d.target, d.snapshot.Runtime) {
		if !plugininstallation.SkillDeliveryReady(id, skill, d.bindings, d.data) {
			return nil, status_error.PluginNotReady
		}
	}
	var skills []agentapi.Skill
	for _, skill := range d.target.Skills {
		if !d.native {
			skills = append(skills, agentapi.Skill{Name: skill.Name, Path: filepath.Join(d.root, skill.Path), Digest: skill.Digest})
		}
		d.snapshot.ComponentIDs = append(d.snapshot.ComponentIDs, plugins.ComponentID(id, "skill:"+skill.Key))
	}
	return skills, nil
}

// pluginConnectors 消费同一阶段筛选过的服务。托管路由、原生加载和普通展开只走其中一条。
func (m *service) pluginConnectors(ctx context.Context, d *pluginDelivery, result *preparedPlugins, servers []plugins.Server, values map[string]string) ([]models.MCPConnector, error) {
	var connectors []models.MCPConnector
	id := d.snapshot.ID
	for _, server := range servers {
		componentID := plugins.ComponentID(id, "mcp:"+server.Key)
		connector := models.MCPConnector{ID: componentID, Name: server.Key, RuntimeKey: "bot_plugin_" + componentID, Transport: constants.MCPTransport(pluginTransport(server)), TimeoutMS: 30000}
		switch {
		case d.hosted != nil:
			hostedServer := d.hosted
			if server.Key != hostedServer.Key || server.URL != hostedServer.URL || server.Type != hostedServer.Type {
				return nil, status_error.PluginVersionConflict
			}
			route, err := m.acquireHostedMCPRoute(ctx, id, server.URL, d.snapshot.AccountGeneration)
			if err != nil {
				if !d.required && err == status_error.PluginNotReady {
					continue
				}
				return nil, err
			}
			if result.hostedRoutes == nil {
				result.hostedRoutes = make(map[string]oauthrelay.Lease)
			}
			result.hostedRoutes[componentID] = route
			d.leases.retain(route.Revoke)
			connector.URL = server.URL
			connectors = append(connectors, connector)
		case !plugininstallation.MCPDeliveryReady(id, server.Key, d.declared, d.bindings):
			if d.required {
				return nil, status_error.PluginNotReady
			}
			continue
		case !d.native:
			resolved, err := plugins.ResolveServer(d.target, server, d.root, d.data, values)
			if err != nil {
				if d.required {
					return nil, err
				}
				continue
			}
			connector.Command, connector.Arguments, connector.URL = resolved.Server.Command, resolved.Server.Args, resolved.Server.URL
			if connector.Transport == constants.MCPTransportStdio {
				connector.Command = m.pluginLauncher
				connector.Arguments = append([]string{constants.PluginStdioMode, "--cwd", resolved.WorkingDirectory, "--", resolved.Server.Command}, resolved.Server.Args...)
				connector.Environment = appendConnectorSecrets(nil, resolved.Server.Env)
			}
			connector.Headers = appendConnectorSecrets(nil, resolved.Server.Headers)
			connectors = append(connectors, connector)
		}
		d.snapshot.ComponentIDs = append(d.snapshot.ComponentIDs, componentID)
	}
	return connectors, nil
}

func appendConnectorSecrets(dst []models.MCPSecretDefinition, values map[string]string) []models.MCPSecretDefinition {
	for name, value := range values {
		dst = append(dst, models.MCPSecretDefinition{Name: name, Value: value, Configured: true})
	}
	return dst
}

// bindComponents 只给已交付的组件绑定材料。技能环境属于整个 CLI，冲突时不可覆盖其他插件。
func (d *pluginDelivery) bindComponents(result *preparedPlugins, connectors []models.MCPConnector, accountID, directory string) error {
	declared, bindings := d.declared, d.bindings
	env := map[string]string{}
	if len(declared) > 0 {
		plugininstallation.ProjectBoundAuthentication(d.snapshot.ID, declared, false, connectors, env, bindings)
	}
	byID := make(map[string]*models.MCPConnector, len(connectors))
	for i := range connectors {
		byID[connectors[i].ID] = &connectors[i]
	}
	delivered := make(map[string]bool, len(d.snapshot.ComponentIDs))
	for _, id := range d.snapshot.ComponentIDs {
		delivered[id] = true
	}
	skills := make(map[string]bool, len(d.target.Skills))
	for _, skill := range d.target.Skills {
		skills[plugins.ComponentID(d.snapshot.ID, "skill:"+skill.Key)] = true
	}
	for _, binding := range bindings {
		if !delivered[binding.ComponentID] {
			continue
		}
		d.snapshot.ProviderAccountID = accountID
		if skills[binding.ComponentID] {
			if err := mergePluginEnvironment(env, binding.Environment, directory); err != nil {
				return err
			}
		} else if connector := byID[binding.ComponentID]; connector != nil && len(declared) == 0 {
			connector.Environment = appendConnectorSecrets(connector.Environment, binding.Environment)
			connector.Headers = appendConnectorSecrets(connector.Headers, binding.Headers)
		}
	}
	return mergePluginEnvironment(result.environment, env, directory)
}

func mergePluginEnvironment(dst, src map[string]string, directory string) error {
	for key, value := range src {
		if key == "PATH" {
			dst[key] = plugininstallation.MergeDeliveryPath(dst[key], value, directory)
			continue
		}
		if old, ok := dst[key]; ok && old != value {
			return status_error.PluginConfigurationConflict
		}
		dst[key] = value
	}
	return nil
}

// publishNativePlugin 在校验唯一名称后才将原生目标交给文件视图。
func (m *service) publishNativePlugin(ctx context.Context, d *pluginDelivery, result *preparedPlugins) error {
	snapshot := &d.snapshot
	id, root, cli, targetDigest := snapshot.ID, d.root, snapshot.Runtime, snapshot.TargetDigest
	var err error
	var target plugins.NativeTarget
	if m.pluginContents != nil {
		var release func()
		target, release, err = m.pluginContents.PrepareTarget(ctx, plugins.TargetRequest{
			PluginID: id, SourceRoot: root, SourceDigest: targetDigest, Package: d.target, Runtime: cli,
		})
		if err == nil {
			d.leases.targetReleases = append(d.leases.targetReleases, sync.OnceFunc(release))
		}
	} else {
		target, err = plugins.PrepareNativeTargetWithDigest(ctx, filepath.Join(m.skillDataDirectory, "plugins", "targets"), id, d.target, root, cli, targetDigest)
	}
	if err != nil {
		return err
	}
	if target.Format == "projection" {
		return status_error.PluginVersionConflict
	}
	if slices.ContainsFunc(result.targets, func(existing plugins.NativeTarget) bool { return strings.EqualFold(existing.Name, target.Name) }) {
		return status_error.PluginVersionConflict
	}
	result.targets = append(result.targets, target)
	snapshot.Delivery = constants.PluginDeliveryNative
	snapshot.NativePluginID = target.Name
	snapshot.Profile = target.Profile
	snapshot.TargetDigest, snapshot.TargetVersion = target.Digest, target.Version

	return nil
}
