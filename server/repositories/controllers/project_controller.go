package controllers

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ProjectController 定义工作区项目、目录和伙伴选用关系的持久化操作。
type ProjectController interface {
	// Create 创建项目主体。
	Create(ctx context.Context, project models.Project) error
	// Get 按标识返回项目主体。
	Get(ctx context.Context, id string) (models.Project, error)
	// List 按名称或简介搜索并分页返回工作区项目。
	List(ctx context.Context, search string, ids []string, limit int, offset int) ([]models.Project, error)
	// Count 返回工作区内符合搜索条件的项目数量。
	Count(ctx context.Context, search string, ids []string) (int64, error)
	// ListSelected 按名称分页读取指定伙伴显式选用的项目。
	ListSelected(ctx context.Context, wakerID, search string, ids []string, limit, offset int) ([]models.Project, error)
	// SelectedProjectNames 读取个人或团队已选项目的标识和名称，派工匹配无需加载简介。
	SelectedProjectNames(ctx context.Context, kind, subjectID string) ([]models.Project, error)
	// CountSelected 返回指定伙伴符合筛选条件的已选项目数。
	CountSelected(ctx context.Context, wakerID, search string, ids []string) (int64, error)
	// SelectedIDs 返回给定的项目中指定伙伴已经选用的标识。
	SelectedIDs(ctx context.Context, wakerID string, ids []string) ([]string, error)
	// SetSelected 设置指定伙伴和项目的选用关系。
	SetSelected(ctx context.Context, wakerID, projectID string, selected bool) error
	// ListTeamSelected 分页读取团队选用的项目。
	ListTeamSelected(ctx context.Context, channelID, search string, ids []string, limit, offset int) ([]models.Project, error)
	// CountTeamSelected 返回符合筛选条件的团队已选项目数。
	CountTeamSelected(ctx context.Context, channelID, search string, ids []string) (int64, error)
	// TeamSelectedIDs 返回候选项目中团队已选的标识。
	TeamSelectedIDs(ctx context.Context, channelID string, ids []string) ([]string, error)
	// SetTeamSelected 修改团队和项目的选用关系。
	SetTeamSelected(ctx context.Context, channelID, projectID string, selected bool) error
	// Update 更新项目可编辑配置。
	Update(ctx context.Context, project models.Project) error
	// ListDirectories 按配置顺序返回项目目录及其项目级配置。
	ListDirectories(ctx context.Context, projectID string) ([]models.ProjectDirectory, error)
	// ListDirectoriesByProject 批量读取指定项目的有序目录及配置。
	ListDirectoriesByProject(ctx context.Context, projectIDs []string) (map[string][]models.ProjectDirectory, error)
	// ReplaceDirectories 完整替换项目的有序目录关联及其配置。
	ReplaceDirectories(ctx context.Context, projectID string, directories []models.ProjectDirectory) error
	// Delete 删除项目、目录关联和伙伴选用关系。
	Delete(ctx context.Context, id string) error
}

// projectController 使用 GORM 实现工作区项目持久化。
type projectController struct {
	// db 是未进入事务时使用的默认数据库连接。
	db *gorm.DB
}

// NewProjectController 创建工作区项目 Repository Controller。
func NewProjectController(db *gorm.DB) ProjectController {
	return &projectController{db: db}
}

// Create 创建项目主体。
func (c *projectController) Create(ctx context.Context, project models.Project) error {
	err := controllerDB(ctx, c.db).Create(&project).Error
	if err == nil {
		return nil
	}
	if dbhelper.IsDuplicateError(err) {
		return status_error.ProjectNameConflict
	}
	return databaseError("create_project", "project_id="+project.ID, err)
}

// Get 按标识返回项目主体。
func (c *projectController) Get(ctx context.Context, id string) (models.Project, error) {
	var project models.Project
	err := controllerDB(ctx, c.db).Where("id = ?", id).First(&project).Error
	if err == nil {
		return project, nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return models.Project{}, status_error.ProjectNotFound.WithParams(
			map[string]interface{}{"ProjectID": id},
		)
	}
	return models.Project{}, databaseError("get_project", "project_id="+id, err)
}

// List 按名称或简介搜索并分页返回工作区项目。
func (c *projectController) List(
	ctx context.Context,
	search string,
	ids []string,
	limit int,
	offset int,
) ([]models.Project, error) {
	return c.list(controllerDB(ctx, c.db), search, ids, limit, offset)
}

func (c *projectController) ListSelected(ctx context.Context, wakerID, search string, ids []string, limit, offset int) ([]models.Project, error) {
	return c.list(selectedProjectQuery(controllerDB(ctx, c.db), wakerID), search, ids, limit, offset)
}

// SelectedProjectNames 保留全部已选名称，供原话中的重叠名称和大小写冲突检查使用。
func (c *projectController) SelectedProjectNames(ctx context.Context, kind, subjectID string) ([]models.Project, error) {
	db := controllerDB(ctx, c.db)
	switch kind {
	case "waker":
		db = selectedProjectQuery(db, subjectID)
	case "team":
		db = teamSelectedProjectQuery(db, subjectID)
	default:
		return nil, status_error.BadRequest
	}
	var names []models.Project
	if err := db.Select("id", "name").Find(&names).Error; err != nil {
		return nil, databaseError("read_selected_project_names", "subject_id="+subjectID, err)
	}
	return names, nil
}

func (c *projectController) list(db *gorm.DB, search string, ids []string, limit, offset int) ([]models.Project, error) {
	var projects []models.Project
	err := db.
		Scopes(projectSearch(search, ids)).
		Order("name COLLATE NOCASE ASC, id ASC").
		Limit(limit).
		Offset(offset).
		Find(&projects).Error
	if err != nil {
		return nil, databaseError("list_projects", "", err)
	}
	return projects, nil
}

// Count 返回工作区内符合搜索条件的项目数量。
func (c *projectController) Count(ctx context.Context, search string, ids []string) (int64, error) {
	return c.count(controllerDB(ctx, c.db), search, ids)
}

func (c *projectController) CountSelected(ctx context.Context, wakerID, search string, ids []string) (int64, error) {
	return c.count(selectedProjectQuery(controllerDB(ctx, c.db), wakerID), search, ids)
}

func (c *projectController) count(db *gorm.DB, search string, ids []string) (int64, error) {
	var count int64
	err := db.
		Model(&models.Project{}).
		Scopes(projectSearch(search, ids)).
		Count(&count).Error
	if err != nil {
		return 0, databaseError("count_projects", "", err)
	}
	return count, nil
}

func selectedProjectQuery(db *gorm.DB, wakerID string) *gorm.DB {
	selections := db.Session(&gorm.Session{}).Model(&models.PartnerProjectSelection{}).
		Select("project_id").Where("waker_id = ?", wakerID)
	return db.Where("id IN (?)", selections)
}

func (c *projectController) SelectedIDs(ctx context.Context, wakerID string, ids []string) ([]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var selectedIDs []string
	err := controllerDB(ctx, c.db).Model(&models.PartnerProjectSelection{}).
		Where("waker_id = ? AND project_id IN ?", wakerID, ids).Pluck("project_id", &selectedIDs).Error
	if err != nil {
		return nil, databaseError("list_partner_project_selections", "waker_id="+wakerID, err)
	}
	return selectedIDs, nil
}

func (c *projectController) SetSelected(ctx context.Context, wakerID, projectID string, selected bool) error {
	db := controllerDB(ctx, c.db)
	var err error
	if selected {
		selection := models.PartnerProjectSelection{WakerID: wakerID, ProjectID: projectID}
		err = db.Clauses(clause.OnConflict{DoNothing: true}).Create(&selection).Error
	} else {
		err = db.Where("waker_id = ? AND project_id = ?", wakerID, projectID).Delete(&models.PartnerProjectSelection{}).Error
	}
	if err != nil {
		return databaseError("set_partner_project_selection", "waker_id="+wakerID+" project_id="+projectID, err)
	}
	return nil
}

func teamSelectedProjectQuery(db *gorm.DB, channelID string) *gorm.DB {
	selections := db.Session(&gorm.Session{}).Model(&models.TeamProjectSelection{}).
		Select("project_id").Where("channel_id = ?", channelID)
	return db.Where("id IN (?)", selections)
}

func (c *projectController) ListTeamSelected(ctx context.Context, channelID, search string, ids []string, limit, offset int) ([]models.Project, error) {
	return c.list(teamSelectedProjectQuery(controllerDB(ctx, c.db), channelID), search, ids, limit, offset)
}

func (c *projectController) CountTeamSelected(ctx context.Context, channelID, search string, ids []string) (int64, error) {
	return c.count(teamSelectedProjectQuery(controllerDB(ctx, c.db), channelID), search, ids)
}

func (c *projectController) TeamSelectedIDs(ctx context.Context, channelID string, ids []string) ([]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	var selected []string
	err := controllerDB(ctx, c.db).Model(&models.TeamProjectSelection{}).
		Where("channel_id = ? AND project_id IN ?", channelID, ids).Pluck("project_id", &selected).Error
	if err != nil {
		return nil, databaseError("list_team_project_selections", channelID, err)
	}
	return selected, nil
}

func (c *projectController) SetTeamSelected(ctx context.Context, channelID, projectID string, selected bool) error {
	db := controllerDB(ctx, c.db)
	var err error
	if selected {
		err = db.Clauses(clause.OnConflict{DoNothing: true}).Create(&models.TeamProjectSelection{ChannelID: channelID, ProjectID: projectID}).Error
	} else {
		err = db.Where("channel_id = ? AND project_id = ?", channelID, projectID).Delete(&models.TeamProjectSelection{}).Error
	}
	if err != nil {
		return databaseError("set_team_project_selection", channelID, err)
	}
	return nil
}

// Update 更新项目可编辑配置。
func (c *projectController) Update(ctx context.Context, project models.Project) error {
	result := controllerDB(ctx, c.db).
		Model(&models.Project{}).
		Where("id = ?", project.ID).
		Updates(map[string]any{
			"name":       project.Name,
			"shared":     project.Shared,
			"brief":      project.Brief,
			"updated_at": project.UpdatedAt,
		})
	if result.Error == nil {
		return nil
	}
	if dbhelper.IsDuplicateError(result.Error) {
		return status_error.ProjectNameConflict
	}
	return databaseError("update_project", "project_id="+project.ID, result.Error)
}

// ListDirectories 按配置顺序返回项目目录及其项目级配置。
func (c *projectController) ListDirectories(
	ctx context.Context,
	projectID string,
) ([]models.ProjectDirectory, error) {
	directories, err := c.ListDirectoriesByProject(ctx, []string{projectID})
	return directories[projectID], err
}

// ListDirectoriesByProject 先批量读取关系，再补齐对应的真实目录索引。
func (c *projectController) ListDirectoriesByProject(
	ctx context.Context,
	projectIDs []string,
) (map[string][]models.ProjectDirectory, error) {
	db := controllerDB(ctx, c.db)
	bindings, err := readRelatedRows[models.ProjectSourceBinding](db, "project_id", "*", projectIDs)
	if err != nil {
		return nil, err
	}
	slices.SortStableFunc(bindings, func(a, b models.ProjectSourceBinding) int {
		return a.Position - b.Position
	})
	ids := make([]string, 0, len(bindings))
	for _, binding := range bindings {
		ids = append(ids, binding.ProjectSourceID)
	}
	sources, err := readRelatedRows[models.ProjectSource](db, "id", "*", ids)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]models.ProjectSource, len(sources))
	for _, source := range sources {
		byID[source.ID] = source
	}
	directories := make(map[string][]models.ProjectDirectory, len(projectIDs))
	for _, binding := range bindings {
		if source, ok := byID[binding.ProjectSourceID]; ok {
			directories[binding.ProjectID] = append(directories[binding.ProjectID], models.ProjectDirectory{Source: source, LoadInstructions: binding.LoadInstructions, IsDefault: binding.IsDefault})
		}
	}
	return directories, nil
}

// ReplaceDirectories 完整替换项目的有序目录关联及其配置。
func (c *projectController) ReplaceDirectories(
	ctx context.Context,
	projectID string,
	directories []models.ProjectDirectory,
) error {
	if len(directories) == 0 {
		return status_error.BadRequest
	}
	defaultCount := 0
	for _, directory := range directories {
		if directory.Source.ID == "" {
			return status_error.BadRequest
		}
		if directory.IsDefault {
			defaultCount++
		}
	}
	if defaultCount != 1 {
		return status_error.BadRequest
	}
	db := controllerDB(ctx, c.db)
	if err := db.Where("project_id = ?", projectID).Delete(&models.ProjectSourceBinding{}).Error; err != nil {
		return databaseError("delete_project_source_bindings", "project_id="+projectID, err)
	}
	bindings := make([]models.ProjectSourceBinding, 0, len(directories))
	for position, directory := range directories {
		bindings = append(bindings, models.ProjectSourceBinding{
			ProjectID:        projectID,
			ProjectSourceID:  directory.Source.ID,
			Position:         position,
			LoadInstructions: directory.LoadInstructions,
			IsDefault:        directory.IsDefault,
		})
	}
	if err := db.Create(&bindings).Error; err != nil {
		return databaseError("replace_project_source_bindings", "project_id="+projectID, err)
	}
	return nil
}

// Delete 删除项目、目录关联和伙伴选用关系。
func (c *projectController) Delete(ctx context.Context, id string) error {
	db := controllerDB(ctx, c.db)
	if err := db.Where("project_id = ?", id).Delete(&models.TeamProjectSelection{}).Error; err != nil {
		return databaseError("delete_team_project_selections", id, err)
	}
	if err := db.Where("project_id = ?", id).Delete(&models.PartnerProjectSelection{}).Error; err != nil {
		return databaseError("delete_project_selections", "project_id="+id, err)
	}
	if err := db.Where("project_id = ?", id).Delete(&models.ProjectSourceBinding{}).Error; err != nil {
		return databaseError("delete_project_source_bindings", "project_id="+id, err)
	}
	if err := db.Where("id = ?", id).Delete(&models.Project{}).Error; err != nil {
		return databaseError("delete_project", "project_id="+id, err)
	}
	return nil
}

// projectSearch 按名称或简介进行字面子串查询，避免通配符扩大匹配。
func projectSearch(search string, ids []string) func(*gorm.DB) *gorm.DB {
	search = strings.ToLower(strings.TrimSpace(search))
	return func(db *gorm.DB) *gorm.DB {
		if len(ids) > 0 {
			db = db.Where("id IN ?", ids)
		}
		if search == "" {
			return db
		}
		return db.Where("instr(lower(name), ?) > 0 OR instr(lower(brief), ?) > 0", search, search)
	}
}
