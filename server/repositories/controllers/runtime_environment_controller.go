package controllers

import (
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"

	"context"
	"errors"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// RuntimeEnvironmentController 定义设备级 Runtime 环境条目的持久化操作。
type RuntimeEnvironmentController interface {
	// Ensure 创建缺失条目，并只对账已有条目的 Registry 身份字段。
	Ensure(ctx context.Context, environment models.RuntimeEnvironment) error
	// Count 返回当前运行时环境条目总数。
	Count(ctx context.Context) (int64, error)
	// List 返回按 Runtime 标识排序的全部环境条目。
	List(ctx context.Context) ([]models.RuntimeEnvironment, error)
	// HandoffRuntime 按运行环境标识或唯一显示名定位已启用的接单程序。
	HandoffRuntime(ctx context.Context, name string) (models.RuntimeEnvironment, error)
	// EnabledRuntimeID 返回明确指定或全局默认的已启用运行时，不加载原生探测信息。
	EnabledRuntimeID(ctx context.Context, runtimeID string) (string, error)
	// Get 按 Runtime 标识返回一条环境记录。
	Get(ctx context.Context, runtimeID string) (models.RuntimeEnvironment, error)
	// UpdateFields 更新一条环境记录的明确字段集合。
	UpdateFields(ctx context.Context, runtimeID string, fields map[string]any) error
	// UpdateConfiguration 更新默认执行选择和启用状态。
	UpdateConfiguration(ctx context.Context, environment models.RuntimeEnvironment) error
	// UpdateDetection 原子替换一条环境记录的完整探测快照和完成时间。
	UpdateDetection(ctx context.Context, runtimeID string, detection agentapi.DetectionResult, detectedAt int64) error
	// ClearDefault 清除全部条目的全局默认标记。
	ClearDefault(ctx context.Context) error
}

// runtimeEnvironmentController 使用 GORM 实现运行时环境条目持久化。
type runtimeEnvironmentController struct {
	// db 是未进入事务时使用的默认数据库连接。
	db *gorm.DB
}

// NewRuntimeEnvironmentController 创建 Runtime 环境 Repository Controller。
func NewRuntimeEnvironmentController(db *gorm.DB) RuntimeEnvironmentController {
	return &runtimeEnvironmentController{db: db}
}

// Ensure 创建缺失条目，并只对账已有条目的 Registry 身份字段。
func (c *runtimeEnvironmentController) Ensure(
	ctx context.Context,
	environment models.RuntimeEnvironment,
) error {
	err := controllerDB(ctx, c.db).
		Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "runtime_id"}},
			DoUpdates: clause.Assignments(map[string]any{
				"base_runtime_id": environment.BaseRuntimeID,
				"name":            environment.Name,
			}),
		}).
		Create(&environment).Error
	if err != nil {
		return databaseError(
			"ensure_runtime_environment",
			"runtime_id="+environment.RuntimeID,
			err,
		)
	}
	publishCommittedChange(ctx, c.db, "runtimes", eventsResource("global", ""))
	return nil
}

// Count 返回当前运行时环境条目总数。
func (c *runtimeEnvironmentController) Count(ctx context.Context) (int64, error) {
	var count int64
	err := controllerDB(ctx, c.db).
		Model(&models.RuntimeEnvironment{}).
		Count(&count).Error
	if err != nil {
		return 0, databaseError("count_runtime_environments", "", err)
	}
	return count, nil
}

// List 返回按 Runtime 标识排序的全部环境条目。
func (c *runtimeEnvironmentController) List(
	ctx context.Context,
) ([]models.RuntimeEnvironment, error) {
	var environments []models.RuntimeEnvironment
	err := controllerDB(ctx, c.db).
		Order("runtime_id ASC").
		Find(&environments).Error
	if err != nil {
		return nil, databaseError("list_runtime_environments", "", err)
	}
	for index := range environments {
		restoreRuntimeLaunch(&environments[index])
	}
	return environments, nil
}

// HandoffRuntime 只读取本地标识、显示名和默认账号。优先匹配完整标识，拒绝歧义与停用项。
func (c *runtimeEnvironmentController) HandoffRuntime(ctx context.Context, name string) (models.RuntimeEnvironment, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return models.RuntimeEnvironment{}, status_error.RuntimeUnavailable
	}
	var rows []models.RuntimeEnvironment
	if err := controllerDB(ctx, c.db).Select("runtime_id", "name", "enabled", "default_account_id").Find(&rows).Error; err != nil {
		return models.RuntimeEnvironment{}, databaseError("select_handoff_runtime", "runtime", err)
	}
	var selected models.RuntimeEnvironment
	matches := 0
	for _, row := range rows {
		if row.RuntimeID == name {
			selected, matches = row, 1
			break
		}
		if strings.EqualFold(row.RuntimeID, name) || strings.EqualFold(row.Name, name) {
			selected = row
			matches++
		}
	}
	if matches != 1 || !selected.Enabled {
		return models.RuntimeEnvironment{}, status_error.RuntimeUnavailable
	}
	return selected, nil
}

// EnabledRuntimeID 只读取派工需要的本地选择。明确指定时不允许回落到其他运行时。
func (c *runtimeEnvironmentController) EnabledRuntimeID(ctx context.Context, runtimeID string) (string, error) {
	query := controllerDB(ctx, c.db).Select("runtime_id").Where("enabled = ?", true)
	if runtimeID == "" {
		query = query.Where("is_default = ?", true).Order("runtime_id")
	} else {
		query = query.Where("runtime_id = ?", runtimeID)
	}
	var selected models.RuntimeEnvironment
	err := query.Take(&selected).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return "", status_error.RuntimeUnavailable
	}
	if err != nil {
		return "", databaseError("select_enabled_runtime", "runtime_id="+runtimeID, err)
	}
	return selected.RuntimeID, nil
}

// Get 按 Runtime 标识返回一条环境记录。
func (c *runtimeEnvironmentController) Get(
	ctx context.Context,
	runtimeID string,
) (models.RuntimeEnvironment, error) {
	var environment models.RuntimeEnvironment
	err := controllerDB(ctx, c.db).
		Where("runtime_id = ?", runtimeID).
		First(&environment).Error
	if err == nil {
		restoreRuntimeLaunch(&environment)
		return environment, nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return models.RuntimeEnvironment{}, status_error.RuntimeUnavailable
	}
	return models.RuntimeEnvironment{}, databaseError(
		"get_runtime_environment",
		"runtime_id="+runtimeID,
		err,
	)
}

// UpdateFields 更新一条环境记录的明确字段集合。
func (c *runtimeEnvironmentController) UpdateFields(
	ctx context.Context,
	runtimeID string,
	fields map[string]any,
) error {
	err := controllerDB(ctx, c.db).
		Model(&models.RuntimeEnvironment{}).
		Where("runtime_id = ?", runtimeID).
		Updates(fields).Error
	if err != nil {
		return databaseError(
			"update_runtime_environment",
			"runtime_id="+runtimeID,
			err,
		)
	}
	publishCommittedChange(ctx, c.db, "runtimes", eventsResource("runtime", runtimeID))
	return nil
}

// UpdateConfiguration 更新默认执行选择和启用状态。
func (c *runtimeEnvironmentController) UpdateConfiguration(
	ctx context.Context,
	environment models.RuntimeEnvironment,
) error {
	err := controllerDB(ctx, c.db).
		Model(&models.RuntimeEnvironment{}).
		Where("runtime_id = ?", environment.RuntimeID).
		Select(
			"Enabled",
			"DefaultModel",
			"DefaultAccountID",
			"DefaultReasoning",
			"DefaultFast",
			"DefaultPermissionLevel",
		).
		Updates(&environment).Error
	if err != nil {
		return databaseError(
			"update_runtime_environment_configuration",
			"runtime_id="+environment.RuntimeID,
			err,
		)
	}
	publishCommittedChange(ctx, c.db, "runtimes", eventsResource("runtime", environment.RuntimeID))
	return nil
}

// UpdateDetection 原子替换一条环境记录的完整探测快照和完成时间。
func (c *runtimeEnvironmentController) UpdateDetection(
	ctx context.Context,
	runtimeID string,
	detection agentapi.DetectionResult,
	detectedAt int64,
) error {
	err := controllerDB(ctx, c.db).
		Model(&models.RuntimeEnvironment{}).
		Where("runtime_id = ?", runtimeID).
		Select("Detection", "DetectedAt").
		Updates(&models.RuntimeEnvironment{
			Detection:  detection,
			DetectedAt: detectedAt,
		}).Error
	if err != nil {
		return databaseError(
			"update_runtime_environment_detection",
			"runtime_id="+runtimeID,
			err,
		)
	}
	publishCommittedChange(ctx, c.db, "runtimes", eventsResource("runtime", runtimeID))
	return nil
}

// ClearDefault 清除全部条目的全局默认标记。
func (c *runtimeEnvironmentController) ClearDefault(ctx context.Context) error {
	err := controllerDB(ctx, c.db).
		Model(&models.RuntimeEnvironment{}).
		Where("is_default = ?", true).
		Update("is_default", false).Error
	if err != nil {
		return databaseError("clear_default_runtime_environment", "", err)
	}
	publishCommittedChange(ctx, c.db, "runtimes", eventsResource("global", ""))
	return nil
}

// restoreRuntimeLaunch 从已核实快照补齐内部启动字段，不读取旧用户配置列。
func restoreRuntimeLaunch(environment *models.RuntimeEnvironment) {
	environment.Binary = environment.Detection.ResolvedBinary
	if environment.Binary == "" && len(environment.Detection.Runtime.BinaryCandidates) > 0 {
		environment.Binary = environment.Detection.Runtime.BinaryCandidates[0]
	}
	environment.PrefixArgs = append([]string(nil), environment.Detection.Runtime.PrefixArgs...)
	environment.ConfigHome = environment.Detection.Runtime.ConfigHome
}
