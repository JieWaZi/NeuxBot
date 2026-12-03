package projects

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 伙伴项目选用输入
type PartnerProjectSelectionInput struct {
	// 是否选用
	Selected *bool `json:"selected" validate:"required"`
}

// 设置伙伴是否选用某个项目
type SetPartnerProjectSelection struct {
	ginx.MethodPut
	// 伙伴标识
	WakerID string `in:"path" name:"wakerId" validate:"required,max=32"`
	// 项目标识
	ProjectID string `in:"path" name:"projectId" validate:"required,max=32"`
	// 选用状态
	Body PartnerProjectSelectionInput `in:"body"`
}

// Path 返回项目选用接口路径。
func (s *SetPartnerProjectSelection) Path() string { return "/:projectId" }

// Output 验证伙伴与项目，并仅修改两者的选用关系。
func (s *SetPartnerProjectSelection) Output(ctx *gin.Context) (interface{}, error) {
	if s.Body.Selected == nil {
		return nil, ginx.WithStack(status_error.BadRequest)
	}
	selected := *s.Body.Selected
	err := global.TransactionControllerManager.Transaction(ctx, func(ctx context.Context) error {
		if _, err := global.WakerControllerManager.Get(ctx, s.WakerID); err != nil {
			return err
		}
		store := global.ProjectControllerManager
		if selected {
			if _, err := store.Get(ctx, s.ProjectID); err != nil {
				return err
			}
		}
		return store.SetSelected(ctx, s.WakerID, s.ProjectID, selected)
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}
