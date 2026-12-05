package projects

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 设置团队是否选用某个项目
type SetTeamProjectSelection struct {
	ginx.MethodPut
	// 团队标识
	ChannelID string `in:"path" name:"channelId" validate:"required,max=32"`
	// 项目标识
	ProjectID string `in:"path" name:"projectId" validate:"required,max=32"`
	// 选用状态
	Body PartnerProjectSelectionInput `in:"body"`
}

// Path 返回项目选用接口路径。
func (s *SetTeamProjectSelection) Path() string { return "/:projectId/team-selections/:channelId" }

// Output 验证团队与项目，并仅修改两者的选用关系。
// @err[ChannelNotFound][40400000012][团队不存在]
// @err[ProjectNotFound][40400000006][项目不存在]
func (s *SetTeamProjectSelection) Output(ctx *gin.Context) (interface{}, error) {
	if s.Body.Selected == nil {
		return nil, ginx.WithStack(status_error.BadRequest)
	}
	selected := *s.Body.Selected
	err := global.TransactionControllerManager.Transaction(ctx, func(ctx context.Context) error {
		if _, err := global.ChannelControllerManager.Get(ctx, s.ChannelID); err != nil {
			return err
		}
		store := global.ProjectControllerManager
		if selected {
			if _, err := store.Get(ctx, s.ProjectID); err != nil {
				return err
			}
		}
		return store.SetTeamSelected(ctx, s.ChannelID, s.ProjectID, selected)
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}
