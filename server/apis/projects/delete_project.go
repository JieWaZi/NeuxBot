package projects

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 删除项目
type DeleteProject struct {
	ginx.MethodDelete
	// 项目标识
	ProjectID string `in:"path" name:"projectId" validate:"required"`
}

// Path 返回项目删除接口路径。
func (d *DeleteProject) Path() string { return "/:projectId" }

// Output 删除项目主体和目录关联配置。
func (d *DeleteProject) Output(ctx *gin.Context) (interface{}, error) {
	run := func() error {
		return global.TransactionControllerManager.Transaction(ctx, func(transactionContext context.Context) error {
			if _, err := global.ProjectControllerManager.Get(transactionContext, d.ProjectID); err != nil {
				return err
			}
			return global.ProjectControllerManager.Delete(transactionContext, d.ProjectID)
		})
	}
	var err error
	if global.KnowledgeService != nil {
		err = global.KnowledgeService.WithPolicyWrite(run)
	} else {
		err = run()
	}
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}
