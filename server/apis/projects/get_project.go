package projects

import (
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 获取项目
type GetProject struct {
	ginx.MethodGet
	// 项目标识
	ProjectID string `in:"path" name:"projectId" validate:"required"`
}

// Path 返回项目详情接口路径。
func (g *GetProject) Path() string { return "/:projectId" }

// Output 返回项目及其有序目录。
func (g *GetProject) Output(ctx *gin.Context) (interface{}, error) {
	project, err := global.ProjectControllerManager.Get(ctx, g.ProjectID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	directories, err := global.ProjectControllerManager.ListDirectories(ctx, project.ID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return projectResource(project, directories), nil
}
