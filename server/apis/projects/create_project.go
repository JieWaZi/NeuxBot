package projects

import (
	"context"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 创建项目
type CreateProject struct {
	ginx.MethodPost
	// 同时选用项目的伙伴标识
	SelectionWakerID string `in:"query" name:"selectionWakerId" validate:"max=32"`
	// 同时选用项目的团队标识
	SelectionTeamID string `in:"query" name:"selectionTeamId" validate:"max=32"`
	// 请求体
	Body ProjectInput `in:"body"`
}

// 创建项目响应
type CreateProjectResponse struct {
	// 项目标识
	ProjectID string `json:"projectId"`
}

// Path 返回项目创建接口路径。
func (c *CreateProject) Path() string { return "" }

// Validate 校验项目输入并规范化文本。
func (c *CreateProject) Validate(*gin.Context) error {
	if c.SelectionWakerID != "" && c.SelectionTeamID != "" {
		return ginx.WithStack(status_error.BadRequest)
	}
	input, err := normalizeProjectInput(c.Body)
	if err != nil {
		return ginx.WithStack(err)
	}
	c.Body = input
	return nil
}

// Output 原子创建项目、目录关联与可选的伙伴选用关系。
// @err[ChannelNotFound][40400000012][团队不存在]
func (c *CreateProject) Output(ctx *gin.Context) (interface{}, error) {
	directories, err := resolveProjectDirectories(c.Body)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	now := time.Now().UnixMilli()
	project := models.Project{
		ID:        util.New(),
		Shared:    c.Body.Shared,
		Name:      c.Body.Name,
		Brief:     c.Body.Brief,
		CreatedAt: now,
		UpdatedAt: now,
	}
	run := func() error {
		return global.TransactionControllerManager.Transaction(ctx, func(transactionContext context.Context) error {
			if c.SelectionWakerID != "" {
				if _, err := global.WakerControllerManager.Get(transactionContext, c.SelectionWakerID); err != nil {
					return err
				}
			}
			if c.SelectionTeamID != "" {
				if _, err := global.ChannelControllerManager.Get(transactionContext, c.SelectionTeamID); err != nil {
					return err
				}
			}
			for index := range directories {
				directories[index].Source.CreatedAt = now
				directories[index].Source.UpdatedAt = now
				if ensureErr := global.ProjectSourceControllerManager.Ensure(
					transactionContext,
					directories[index].Source,
				); ensureErr != nil {
					return ensureErr
				}
			}
			if createErr := global.ProjectControllerManager.Create(transactionContext, project); createErr != nil {
				return createErr
			}
			if err := global.ProjectControllerManager.ReplaceDirectories(
				transactionContext,
				project.ID,
				directories,
			); err != nil {
				return err
			}
			if c.SelectionWakerID != "" {
				return global.ProjectControllerManager.SetSelected(transactionContext, c.SelectionWakerID, project.ID, true)
			}
			if c.SelectionTeamID != "" {
				return global.ProjectControllerManager.SetTeamSelected(transactionContext, c.SelectionTeamID, project.ID, true)
			}
			return nil
		})
	}
	if global.KnowledgeService != nil {
		err = global.KnowledgeService.WithPolicyWrite(run)
	} else {
		err = run()
	}
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return CreateProjectResponse{ProjectID: project.ID}, nil
}
