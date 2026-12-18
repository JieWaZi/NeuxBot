package runtimeenvironment

import (
	"cmp"
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/aiaccount"
)

// DiscoveryBindings 只登记处理器。建连、发送和续聊都不读取目录。
func (s *service) DiscoveryBindings() []capability.Binding {
	return []capability.Binding{
		{Operation: constants.RuntimeListOperation, Call: s.listRuntimes},
		{Operation: constants.RuntimeModelsListOperation, Call: s.listRuntimeModels},
	}
}

// runtimeDiscovery 将用户配置与原生目录证据分开，避免把手工声明误报为已发现的模型。
type runtimeDiscovery struct {
	// ModelCatalogSnapshot 只在模型查询时携带原生选项。
	agent.ModelCatalogSnapshot
	// configured 保存暂无原生目录时可查的用户声明。
	configured *models.AIAccount
}

func discoveryCatalog(env models.RuntimeEnvironment, account models.AIAccount, hint models.RuntimeModelCatalog, withModels bool) runtimeDiscovery {
	snapshot := hint.Snapshot
	managed := env.DefaultAccountID != "" && env.DefaultAccountID != agent.SystemAccountID
	if managed {
		if aiaccount.ValidateRuntimeAccount(account, env) != nil {
			return runtimeDiscovery{ModelCatalogSnapshot: agent.ModelCatalogSnapshot{State: agent.CatalogUnavailable}}
		}
		if !account.HasCredential {
			return runtimeDiscovery{ModelCatalogSnapshot: agent.ModelCatalogSnapshot{State: agent.CatalogSignedOut}}
		}
		if hint.Fingerprint != persistedModelCatalogFingerprint(env, account.AuthGeneration, accountModelFingerprint(account)) {
			snapshot = agent.ModelCatalogSnapshot{}
		}
		env.DefaultModel, _ = aiaccount.RuntimeSelectionDefaults(account, env, "", "")
	}
	snapshot.State = cmp.Or(snapshot.State, agent.CatalogUnavailable)
	if snapshot.State != agent.CatalogFresh && snapshot.State != agent.CatalogStale {
		snapshot.AgentModelCatalog = agent.AgentModelCatalog{}
	}
	snapshot.DefaultID = cmp.Or(env.DefaultModel, snapshot.DefaultID)
	result := runtimeDiscovery{ModelCatalogSnapshot: snapshot}
	if withModels && managed && snapshot.State == agent.CatalogUnavailable && account.AuthMode == constants.AccountAuthModeAPIKey && len(account.SelectedModels) > 0 {
		result.configured = &account
		for _, id := range account.SelectedModels {
			result.Models = append(result.Models, agent.AgentChoice{ID: id, Name: account.ModelDisplayNames[id]})
		}
	}
	return result
}

// discoveryCatalogs 只使用本地记录。系统登录的当前身份需要原生确认，历史目录仅供选择标识。
func (s *service) discoveryCatalogs(ctx context.Context, environments []models.RuntimeEnvironment, withModels bool) (map[string]runtimeDiscovery, error) {
	ids := make(map[string]string, len(environments))
	for _, env := range environments {
		ids[env.RuntimeID] = cmp.Or(env.DefaultAccountID, agent.SystemAccountID)
	}
	var err error
	var accounts map[string]models.AIAccount
	if s.accounts != nil {
		accounts, err = s.accounts.RuntimeDefaults(ctx, ids)
		if err != nil {
			return nil, err
		}
	}
	var hints map[string]models.RuntimeModelCatalog
	if s.modelCatalogs != nil {
		hints, err = s.modelCatalogs.DiscoveryHints(ctx, ids, withModels)
		if err != nil {
			return nil, err
		}
	}
	result := make(map[string]runtimeDiscovery, len(environments))
	for _, env := range environments {
		id := env.RuntimeID
		hint := hints[id]
		result[id] = discoveryCatalog(env, accounts[id], hint, withModels)
	}
	return result, nil
}

func matchesDiscovery(query, id, name string) bool {
	return query == "" || strings.Contains(agent.ModelSearchKey(id), query) || strings.Contains(agent.ModelSearchKey(name), query)
}

func (s *service) listRuntimes(ctx context.Context, req capability.Request) (capability.Result, error) {
	environments, err := s.environments.List(ctx)
	if err != nil {
		return capability.Result{}, err
	}
	query, _ := req.Params["query"].(string)
	query = agent.ModelSearchKey(query)
	var matches []models.RuntimeEnvironment
	for _, env := range s.registeredEnvironments(environments) {
		if env.Enabled && matchesDiscovery(query, env.RuntimeID, env.Name) {
			matches = append(matches, env)
		}
	}
	page, err := capability.PageFrom(req.Params, func(offset, size int) ([]map[string]any, int, error) {
		rows := matches[min(offset, len(matches)):min(offset+size, len(matches))]
		catalogs, err := s.discoveryCatalogs(ctx, rows, false)
		if err != nil {
			return nil, 0, err
		}
		items := make([]map[string]any, 0, len(rows))
		for _, env := range rows {
			catalog := catalogs[env.RuntimeID]
			items = append(items, map[string]any{
				"runtimeId": env.RuntimeID, "name": env.Name, "baseRuntimeId": env.BaseRuntimeID,
				"defaultModel": catalog.DefaultID, "runtimeState": env.Detection.State,
				"state": catalog.State, "detectedAt": catalog.DetectedAt,
			})
		}
		return items, len(matches), nil
	})
	return capability.Result{Data: page}, err
}

func (s *service) listRuntimeModels(ctx context.Context, req capability.Request) (capability.Result, error) {
	id, _ := req.Params["runtimeId"].(string)
	env, err := s.environments.Get(ctx, id)
	if err != nil {
		return capability.Result{}, err
	}
	if !env.Enabled || len(s.registeredEnvironments([]models.RuntimeEnvironment{env})) == 0 {
		return capability.Result{}, status_error.RuntimeUnavailable
	}
	catalogs, err := s.discoveryCatalogs(ctx, []models.RuntimeEnvironment{env}, true)
	if err != nil {
		return capability.Result{}, err
	}
	catalog := catalogs[id]
	query, _ := req.Params["query"].(string)
	query = agent.ModelSearchKey(query)
	var matches []agent.AgentChoice
	for _, model := range catalog.Models {
		if model.ID != "" && matchesDiscovery(query, model.ID, model.Name) {
			matches = append(matches, model)
		}
	}
	page, err := capability.PageFrom(req.Params, func(offset, size int) ([]map[string]any, int, error) {
		rows := matches[min(offset, len(matches)):min(offset+size, len(matches))]
		items := make([]map[string]any, 0, len(rows))
		for _, model := range rows {
			choices, selected := NativeReasoningOptions(env.BaseRuntimeID, model)
			levels := make([]string, 0, len(choices))
			for _, choice := range choices {
				levels = append(levels, choice.ID)
			}
			if catalog.configured != nil {
				levels = append(levels, catalog.configured.ModelReasoningLevels[model.ID]...)
			}
			items = append(items, map[string]any{
				"id": model.ID, "name": cmp.Or(model.Name, model.ID),
				"reasoningOptions": levels, "defaultReasoning": selected,
			})
		}
		return items, len(matches), nil
	})
	if err != nil {
		return capability.Result{}, err
	}
	if catalog.configured != nil {
		page["source"] = "configured"
	} else if catalog.State == agent.CatalogFresh || catalog.State == agent.CatalogStale {
		page["source"] = "snapshot"
	} else {
		page["source"] = "none"
	}
	page["runtimeId"], page["state"], page["detectedAt"], page["defaultModel"] = id, catalog.State, catalog.DetectedAt, catalog.DefaultID
	return capability.Result{Data: page}, nil
}
