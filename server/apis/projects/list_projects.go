package projects

import (
	"context"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 项目列表
type ListProjects struct {
	ginx.MethodGet
	// 搜索内容
	Search string `in:"query" name:"search"`
	// 项目标识
	ProjectIDs string `in:"query" name:"projectIds" validate:"max=3299"`
	// 查看选用状态的伙伴标识
	SelectionWakerID string `in:"query" name:"selectionWakerId" validate:"max=32"`
	// 查看选用状态的团队标识
	SelectionTeamID string `in:"query" name:"selectionTeamId" validate:"max=32"`
	// 仅返回已选项目
	SelectedOnly bool `in:"query" name:"selectedOnly"`
	// 页码
	PageNum int `in:"query" name:"pageNum"`
	// 每页数量
	PageSize int `in:"query" name:"pageSize"`
}

// 项目列表响应
type ListProjectsResponse struct {
	// 资源列表
	Resources []ProjectResource `json:"resources"`
	// 页码
	PageNum int `json:"pageNum"`
	// 每页数量
	PageSize int `json:"pageSize"`
	// 总数
	TotalSize int64 `json:"totalSize"`
}

// Path 返回项目列表接口路径。
func (l *ListProjects) Path() string { return "" }

// Validate 校验分页范围并补充默认值。
func (l *ListProjects) Validate(*gin.Context) error {
	if l.PageNum < 0 || l.PageSize < 0 || l.PageSize > 100 || (l.SelectedOnly && l.SelectionWakerID == "" && l.SelectionTeamID == "") ||
		(l.SelectionWakerID != "" && l.SelectionTeamID != "") {
		return ginx.WithStack(status_error.BadRequest)
	}
	if l.PageNum == 0 {
		l.PageNum = 1
	}
	if l.PageSize == 0 {
		l.PageSize = 50
	}
	if l.ProjectIDs != "" {
		for _, id := range strings.Split(l.ProjectIDs, ",") {
			if id == "" || len(id) > 32 {
				return ginx.WithStack(status_error.BadRequest)
			}
		}
		if strings.Count(l.ProjectIDs, ",") >= 100 {
			return ginx.WithStack(status_error.BadRequest)
		}
	}
	return nil
}

// Output 返回工作区项目及目录当前可用状态。
// @err[ChannelNotFound][40400000012][团队不存在]
func (l *ListProjects) Output(ctx *gin.Context) (interface{}, error) {
	var ids []string
	if l.ProjectIDs != "" {
		ids = strings.Split(l.ProjectIDs, ",")
	}
	store := global.ProjectControllerManager
	var projects []models.Project
	var directories map[string][]models.ProjectDirectory
	var selectedIDs []string
	var total int64
	err := global.TransactionControllerManager.Transaction(ctx, func(ctx context.Context) error {
		var err error
		if l.SelectionWakerID != "" {
			if _, err := global.WakerControllerManager.Get(ctx, l.SelectionWakerID); err != nil {
				return err
			}
		}
		offset := (l.PageNum - 1) * l.PageSize
		if l.SelectionTeamID != "" {
			if _, err := global.ChannelControllerManager.Get(ctx, l.SelectionTeamID); err != nil {
				return err
			}
		}
		if l.SelectedOnly && l.SelectionTeamID != "" {
			projects, err = store.ListTeamSelected(ctx, l.SelectionTeamID, l.Search, ids, l.PageSize, offset)
		} else if l.SelectedOnly {
			projects, err = store.ListSelected(ctx, l.SelectionWakerID, l.Search, ids, l.PageSize, offset)
		} else {
			projects, err = store.List(ctx, l.Search, ids, l.PageSize, offset)
		}
		if err != nil {
			return err
		}
		pageIDs := make([]string, 0, len(projects))
		for _, project := range projects {
			pageIDs = append(pageIDs, project.ID)
		}
		directories, err = store.ListDirectoriesByProject(ctx, pageIDs)
		if err != nil {
			return err
		}
		if l.SelectedOnly {
			selectedIDs = pageIDs
			if l.SelectionTeamID != "" {
				total, err = store.CountTeamSelected(ctx, l.SelectionTeamID, l.Search, ids)
				return err
			}
			total, err = store.CountSelected(ctx, l.SelectionWakerID, l.Search, ids)
			return err
		}
		if l.SelectionWakerID != "" {
			selectedIDs, err = store.SelectedIDs(ctx, l.SelectionWakerID, pageIDs)
			if err != nil {
				return err
			}
		}
		if l.SelectionTeamID != "" {
			selectedIDs, err = store.TeamSelectedIDs(ctx, l.SelectionTeamID, pageIDs)
			if err != nil {
				return err
			}
		}
		total, err = store.Count(ctx, l.Search, ids)
		return err
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	resources := make([]ProjectResource, 0, len(projects))
	for _, project := range projects {
		resource := projectResource(project, directories[project.ID])
		if l.SelectionWakerID != "" || l.SelectionTeamID != "" {
			selected := slices.Contains(selectedIDs, project.ID)
			resource.Selected = &selected
		}
		resources = append(resources, resource)
	}
	return ListProjectsResponse{
		Resources: resources,
		PageNum:   l.PageNum,
		PageSize:  l.PageSize,
		TotalSize: total,
	}, nil
}
