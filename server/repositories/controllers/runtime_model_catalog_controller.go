package controllers

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// RuntimeModelCatalogController 持久化原生模型目录快照。
type RuntimeModelCatalogController interface {
	// Get 读取当前配置下的快照，缺失时返回空值。
	Get(context.Context, string, string, string) (models.RuntimeModelCatalog, error)
	// ModelNameHints 只供名称消歧，不能证明账号身份、权限或模型可用性。
	ModelNameHints(context.Context, string, string) (models.RuntimeModelCatalog, error)
	// DiscoveryHints 按运行时与默认账号批量读取目录摘要，查询模型时才加载完整快照。
	DiscoveryHints(context.Context, map[string]string, bool) (map[string]models.RuntimeModelCatalog, error)
	// Store 写入最新的探测结果。
	Store(context.Context, models.RuntimeModelCatalog) error
}

type runtimeModelCatalogController struct {
	// db 是默认数据库连接。
	db *gorm.DB
}

// NewRuntimeModelCatalogController 创建原生模型目录存储。
func NewRuntimeModelCatalogController(db *gorm.DB) RuntimeModelCatalogController {
	return &runtimeModelCatalogController{db: db}
}

func (c *runtimeModelCatalogController) Get(ctx context.Context, runtimeID, accountID, fingerprint string) (models.RuntimeModelCatalog, error) {
	var catalog models.RuntimeModelCatalog
	err := controllerDB(ctx, c.db).
		Where("runtime_id = ? AND account_id = ? AND fingerprint = ?", runtimeID, accountID, fingerprint).
		Limit(1).Find(&catalog).Error
	if err != nil {
		return models.RuntimeModelCatalog{}, databaseError("get_runtime_model_catalog", runtimeID, err)
	}
	return catalog, nil
}

// ModelNameHints 读取同一程序和账号最近保存的模型名称，不触发目录刷新。
func (c *runtimeModelCatalogController) ModelNameHints(ctx context.Context, runtimeID, accountID string) (models.RuntimeModelCatalog, error) {
	var catalog models.RuntimeModelCatalog
	err := controllerDB(ctx, c.db).Select("snapshot").Where("runtime_id = ? AND account_id = ?", runtimeID, accountID).Limit(1).Find(&catalog).Error
	if err != nil {
		return models.RuntimeModelCatalog{}, databaseError("read_model_name_hints", runtimeID, err)
	}
	return catalog, nil
}

// DiscoveryHints 限定每个运行时的账号，列表查询在数据库内投影，避免反序列化所有模型。
func (c *runtimeModelCatalogController) DiscoveryHints(ctx context.Context, accounts map[string]string, withModels bool) (map[string]models.RuntimeModelCatalog, error) {
	result := make(map[string]models.RuntimeModelCatalog, len(accounts))
	if len(accounts) == 0 {
		return result, nil
	}
	pairs := make([][]any, 0, len(accounts))
	for runtimeID, accountID := range accounts {
		pairs = append(pairs, []any{runtimeID, accountID})
	}
	projection := "runtime_id, fingerprint, snapshot"
	if !withModels {
		projection = `runtime_id, fingerprint, json_object('State', json_extract(snapshot, '$.State'),
			'DetectedAt', json_extract(snapshot, '$.DetectedAt'), 'DefaultID', json_extract(snapshot, '$.DefaultID')) AS snapshot`
	}
	var rows []models.RuntimeModelCatalog
	if err := controllerDB(ctx, c.db).Select(projection).Where("(runtime_id, account_id) IN ?", pairs).Find(&rows).Error; err != nil {
		return nil, databaseError("list_runtime_catalog_hints", "", err)
	}
	for _, row := range rows {
		result[row.RuntimeID] = row
	}
	return result, nil
}

func (c *runtimeModelCatalogController) Store(ctx context.Context, catalog models.RuntimeModelCatalog) error {
	catalog.ID = util.New()
	err := controllerDB(ctx, c.db).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "runtime_id"}, {Name: "account_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"auth_generation", "fingerprint", "probe_started_at", "snapshot"}),
		Where: clause.Where{Exprs: []clause.Expression{
			clause.Expr{SQL: "runtime_model_catalogs.probe_started_at <= excluded.probe_started_at"},
		}},
	}).Create(&catalog).Error
	if err != nil {
		return databaseError("store_runtime_model_catalog", catalog.RuntimeID, err)
	}
	return nil
}
