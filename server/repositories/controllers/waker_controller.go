// Package controllers 定义持久化接口及其 GORM 实现。
package controllers

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/profile"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
)

// WakerController 定义伙伴持久化操作。
type WakerController interface {
	// Create 创建伙伴。
	Create(ctx context.Context, waker models.Waker) error
	// Get 按标识查询伙伴。
	Get(ctx context.Context, id string) (models.Waker, error)
	// CheckExists 只核对伙伴身份，不解析个人资料与模型配置。缺失时与 Get 返回相同错误。
	CheckExists(ctx context.Context, id string) error
	// ListByIDs 批量读取指定伙伴，省略已不存在的身份。
	ListByIDs(ctx context.Context, ids []string) ([]models.Waker, error)
	// NameExists 判断名称是否已经被其他伙伴占用。
	NameExists(ctx context.Context, name string, excludeID string) (bool, error)
	// List 按搜索条件分页查询伙伴。
	List(ctx context.Context, query string, limit int, offset int) ([]models.Waker, error)
	// Count 统计符合搜索条件的伙伴数量。
	Count(ctx context.Context, query string) (int64, error)
	// Update 更新伙伴可直接编辑的资料。
	Update(ctx context.Context, id string, waker models.Waker) error
	// UpdateDefaultModel 只更新伙伴用于新对话的默认模型配置。
	UpdateDefaultModel(ctx context.Context, id string, defaultModel *models.WakerDefaultModel, updatedAt int64) error
	// UpdateDelegationModels 只更新伙伴的委派模型档位。
	UpdateDelegationModels(ctx context.Context, id string, delegationModels *models.WakerDelegationModels, updatedAt int64) error
	// UpdateExecutionPreferences 保存伙伴的执行偏好。
	UpdateExecutionPreferences(ctx context.Context, waker models.Waker) error
	// UpdateProfileProjection 更新伙伴的结构化档案展示摘要。
	UpdateProfileProjection(
		ctx context.Context,
		id string,
		projection profile.Projection,
		updatedAt int64,
	) error
	// SetOnboardingInterview 记录未完成伙伴的结构化建档问答位置。
	SetOnboardingInterview(ctx context.Context, wakerID, chatID string, interview models.WakerOnboardingInterview) error
	// RebindOnboarding 同时保存待建档伙伴的默认 Chat 和经调用方核对的问答位置。
	RebindOnboarding(ctx context.Context, waker models.Waker, chatID string) error
	// CompleteOnboarding 保存展示字段并完成建档。
	CompleteOnboarding(ctx context.Context, wakerID, chatID string, overview models.Waker) error
	// ListNavigationGroups 查询导航分组、每组成员和未分组伙伴的当前顺序。
	ListNavigationGroups(ctx context.Context) ([]models.WakerNavigationGroupMembers, []string, error)
	// MoveToNavigationGroup 在调用方事务中移动伙伴，按需创建导航分组。
	MoveToNavigationGroup(ctx context.Context, waker models.Waker, name string) error
	// PlaceWakerInNavigation 在调用方事务中按目标伙伴的当前分组与相对位置落位。
	PlaceWakerInNavigation(ctx context.Context, wakerID, targetWakerID string, placement constants.WakerNavigationPlacement) error
	// ImportNavigationGroups 在调用方事务中初始化旧分组成员关系与导航顺序。
	ImportNavigationGroups(ctx context.Context, groups []models.WakerNavigationGroupMembers, wakerOrder []string) error
	// Delete 删除伙伴。
	Delete(ctx context.Context, id string) error
}

// wakerController 使用 GORM 实现伙伴持久化。
type wakerController struct {
	// db 是未进入事务时使用的默认数据库连接。
	db *gorm.DB
}

// NewWakerController 创建伙伴 Repository Controller。
func NewWakerController(db *gorm.DB) WakerController {
	return &wakerController{db: db}
}

// Create 创建伙伴。
func (c *wakerController) Create(ctx context.Context, waker models.Waker) error {
	err := controllerDB(ctx, c.db).Create(&waker).Error
	if err == nil {
		publishCommittedChange(ctx, c.db, "entities", eventsResource("waker", waker.ID))
		c.publishNavigationGroupsChanged(ctx)
		return nil
	}
	if dbhelper.IsDuplicateError(err) {
		return status_error.WakerNameConflict
	}
	return databaseError("create_waker", "waker_id="+waker.ID, err)
}

// Get 按标识查询伙伴。
func (c *wakerController) Get(ctx context.Context, id string) (models.Waker, error) {
	return readWaker(controllerDB(ctx, c.db), id)
}

// CheckExists 通过主键索引核对当前身份。需要默认模型或资料的调用方直接使用 Get。
func (c *wakerController) CheckExists(ctx context.Context, id string) error {
	_, err := readWaker(controllerDB(ctx, c.db).Select("id"), id)
	return err
}

func readWaker(query *gorm.DB, id string) (models.Waker, error) {
	var waker models.Waker
	err := query.Where("id = ?", id).Take(&waker).Error
	if err == nil {
		return waker, nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return models.Waker{}, status_error.WakerNotFound.WithParams(
			map[string]interface{}{"WakerID": id},
		)
	}
	return models.Waker{}, databaseError("get_waker", "waker_id="+id, err)
}

// ListByIDs 按有限参数批次读取伙伴，避免成员资料投影逐行查询。
func (c *wakerController) ListByIDs(ctx context.Context, ids []string) ([]models.Waker, error) {
	const maximumParameters = 400
	unique := uniqueRowIDs(ids)
	result := make([]models.Waker, 0, len(unique))
	for start := 0; start < len(unique); start += maximumParameters {
		end := min(start+maximumParameters, len(unique))
		var batch []models.Waker
		if err := controllerDB(ctx, c.db).Where("id IN ?", unique[start:end]).Find(&batch).Error; err != nil {
			return nil, databaseError("list_wakers_by_ids", "waker", err)
		}
		result = append(result, batch...)
	}
	return result, nil
}

// NameExists 判断名称是否已经被其他伙伴占用。
func (c *wakerController) NameExists(
	ctx context.Context,
	name string,
	excludeID string,
) (bool, error) {
	query := controllerDB(ctx, c.db).
		Model(&models.Waker{}).
		Where("name = ?", name)
	if excludeID != "" {
		query = query.Where("id <> ?", excludeID)
	}
	var count int64
	if err := query.Count(&count).Error; err != nil {
		return false, databaseError("check_waker_name", "name="+name, err)
	}
	return count > 0, nil
}

// List 按搜索条件分页查询伙伴。
func (c *wakerController) List(
	ctx context.Context,
	query string,
	limit int,
	offset int,
) ([]models.Waker, error) {
	var wakers []models.Waker
	db := filterWakers(controllerDB(ctx, c.db), query)
	err := db.Order("updated_at DESC, id ASC").Limit(limit).Offset(offset).Find(&wakers).Error
	if err != nil {
		return nil, databaseError("list_wakers", "waker", err)
	}
	return wakers, nil
}

// Count 统计符合搜索条件的伙伴数量。
func (c *wakerController) Count(
	ctx context.Context,
	query string,
) (int64, error) {
	var count int64
	err := filterWakers(
		controllerDB(ctx, c.db).Model(&models.Waker{}),
		query,
	).Count(&count).Error
	if err != nil {
		return 0, databaseError("count_wakers", "waker", err)
	}
	return count, nil
}

// Update 更新伙伴可直接编辑的资料。
func (c *wakerController) Update(
	ctx context.Context,
	id string,
	waker models.Waker,
) error {
	result := controllerDB(ctx, c.db).
		Model(&models.Waker{}).
		Where("id = ?", id).
		Select("name", "role_name", "avatar", "bio", "updated_at").
		Updates(&waker)
	if result.Error != nil {
		if dbhelper.IsDuplicateError(result.Error) {
			return status_error.WakerNameConflict
		}
		return databaseError("update_waker", "waker_id="+id, result.Error)
	}
	publishCommittedChange(ctx, c.db, "entities", eventsResource("waker", id))
	return nil
}

// UpdateDefaultModel 只更新伙伴用于新对话的默认模型配置。
func (c *wakerController) UpdateDefaultModel(ctx context.Context, id string, defaultModel *models.WakerDefaultModel, updatedAt int64) error {
	var stored any
	if defaultModel != nil {
		value, _ := json.Marshal(defaultModel)
		stored = string(value)
	}
	result := controllerDB(ctx, c.db).
		Model(&models.Waker{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"default_model": stored, "updated_at": updatedAt,
		})
	if result.Error != nil {
		return databaseError("update_waker_default_model", "waker_id="+id, result.Error)
	}
	publishCommittedChange(ctx, c.db, "entities", eventsResource("waker", id))
	return nil
}

// UpdateDelegationModels 保存委派档位并发布伙伴变更。
func (c *wakerController) UpdateDelegationModels(ctx context.Context, id string, delegationModels *models.WakerDelegationModels, updatedAt int64) error {
	result := controllerDB(ctx, c.db).Model(&models.Waker{}).Where("id = ?", id).
		Select("delegation_models", "updated_at").Updates(&models.Waker{DelegationModels: delegationModels, UpdatedAt: updatedAt})
	if result.Error != nil {
		return databaseError("update_waker_delegation_models", "waker_id="+id, result.Error)
	}
	publishCommittedChange(ctx, c.db, "entities", eventsResource("waker", id))
	return nil
}

// UpdateExecutionPreferences 只写入参与本次偏好配置的字段。
func (c *wakerController) UpdateExecutionPreferences(ctx context.Context, waker models.Waker) error {
	result := controllerDB(ctx, c.db).Model(&models.Waker{}).Where("id = ?", waker.ID).
		Select("default_permission_level", "busy_input_mode", "auto_renew_default_conversation", "plan_before_long_work", "builtin_memory_disabled", "updated_at").Updates(&waker)
	if result.Error != nil {
		return databaseError("update_waker_execution_preferences", "waker_id="+waker.ID, result.Error)
	}
	publishCommittedChange(ctx, c.db, "entities", eventsResource("waker", waker.ID))
	return nil
}

// UpdateProfileProjection 更新伙伴的结构化档案展示摘要。
func (c *wakerController) UpdateProfileProjection(
	ctx context.Context,
	id string,
	projection profile.Projection,
	updatedAt int64,
) error {
	result := controllerDB(ctx, c.db).
		Model(&models.Waker{}).
		Where("id = ?", id).
		Select("expertise", "work_style", "work_methods", "updated_at").
		Updates(&models.Waker{
			Expertise:   projection.Expertise,
			WorkStyle:   projection.WorkStyle,
			WorkMethods: projection.WorkMethods,
			UpdatedAt:   updatedAt,
		})
	if result.Error != nil {
		return databaseError("update_waker_profile", "waker_id="+id, result.Error)
	}
	publishCommittedChange(ctx, c.db, "entities", eventsResource("waker", id))
	return nil
}

// Delete 删除伙伴。
func (c *wakerController) Delete(ctx context.Context, id string) error {
	db := controllerDB(ctx, c.db)
	if err := db.Where("waker_id = ?", id).Delete(&models.PartnerProjectSelection{}).Error; err != nil {
		return databaseError("delete_partner_project_selections", "waker_id="+id, err)
	}
	if err := deleteWorkTickets(db, models.WorkTicket{OriginKind: constants.WorkTicketOriginChat, OwnerKind: "waker", OwnerID: id}, id); err != nil {
		return err
	}
	if err := deleteMainConversation(db, "waker", id); err != nil {
		return err
	}
	result := db.Where("id = ?", id).Delete(&models.Waker{})
	if result.Error != nil {
		return databaseError("delete_waker", "waker_id="+id, result.Error)
	}
	publishCommittedChange(ctx, c.db, "entities", eventsResource("waker", id))
	if result.RowsAffected != 0 {
		c.publishNavigationGroupsChanged(ctx)
	}
	return nil
}

func filterWakers(
	db *gorm.DB,
	query string,
) *gorm.DB {
	normalized := strings.ToLower(strings.TrimSpace(query))
	if normalized != "" {
		like := "%" + normalized + "%"
		db = db.Where(
			"LOWER(name) LIKE ? OR LOWER(role_name) LIKE ? OR LOWER(bio) LIKE ?",
			like,
			like,
			like,
		)
	}
	return db
}

// SetOnboardingInterview 记录未完成伙伴的结构化建档问答位置。
func (c *wakerController) SetOnboardingInterview(ctx context.Context, wakerID, chatID string, interview models.WakerOnboardingInterview) error {
	result := controllerDB(ctx, c.db).Model(&models.Waker{}).
		Where("id = ? AND onboarding_chat_id = ? AND onboarding_status = ?", wakerID, chatID, constants.WakerOnboardingStatusPending).
		Select("onboarding_interview").UpdateColumns(&models.Waker{OnboardingInterview: &interview})
	if result.Error != nil {
		return databaseError("set_waker_onboarding_interview", "waker_id="+wakerID, result.Error)
	}
	if result.RowsAffected == 0 {
		return status_error.WakerOnboardingUnavailable
	}
	return nil
}

// RebindOnboarding 同时保存待建档伙伴的默认 Chat 和经调用方核对的问答位置。
func (c *wakerController) RebindOnboarding(ctx context.Context, waker models.Waker, chatID string) error {
	origin := waker.OnboardingChatID
	if waker.OnboardingInterview != nil && waker.OnboardingInterview.ChatID == "" {
		interview := *waker.OnboardingInterview
		interview.ChatID = origin
		waker.OnboardingInterview = &interview
	}
	waker.OnboardingChatID = chatID
	result := controllerDB(ctx, c.db).Model(&models.Waker{}).
		Where("id = ? AND onboarding_chat_id = ? AND onboarding_status = ?", waker.ID, origin, constants.WakerOnboardingStatusPending).
		Select("onboarding_chat_id", "onboarding_interview").UpdateColumns(&waker)
	if result.Error != nil {
		return databaseError("rebind_waker_onboarding", "waker_id="+waker.ID, result.Error)
	}
	if result.RowsAffected == 0 {
		return status_error.WakerOnboardingStateChanged
	}
	return nil
}

// CompleteOnboarding 保存展示字段并完成建档。
func (c *wakerController) CompleteOnboarding(ctx context.Context, wakerID, chatID string, overview models.Waker) error {
	overview.OnboardingStatus = constants.WakerOnboardingStatusReady
	overview.OnboardingInterview = nil
	result := controllerDB(ctx, c.db).Model(&models.Waker{}).
		Where("id = ? AND onboarding_chat_id = ? AND onboarding_status = ?", wakerID, chatID, constants.WakerOnboardingStatusPending).
		Select("onboarding_status", "onboarding_interview", "role_name", "bio", "expertise", "work_style", "work_methods", "updated_at").
		Updates(&overview)
	if result.Error != nil {
		return databaseError("complete_waker_onboarding", "waker_id="+wakerID, result.Error)
	}
	if result.RowsAffected == 0 {
		return status_error.WakerOnboardingStateChanged
	}
	publishCommittedChange(ctx, c.db, "entities", eventsResource("waker", wakerID))
	return nil
}
