package wakers

import (
	"context"
	"reflect"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 更新委派模型请求
type UpdateWakerDelegationModelRequest struct {
	// 模型配置
	Model *models.WakerDefaultModel `json:"model" validate:"required"`
}

// 更新伙伴委派模型
type UpdateWakerDelegationModel struct {
	// 请求方法
	ginx.MethodPut
	// 伙伴标识
	WakerID string `in:"path" name:"wakerId" validate:"required"`
	// 委派难度
	Difficulty string `in:"path" name:"difficulty" validate:"required,oneof=simple complex extreme"`
	// 委派模型
	Body UpdateWakerDelegationModelRequest `in:"body"`
}

// Path 定位伙伴的一个委派模型档位。
func (*UpdateWakerDelegationModel) Path() string { return "/:wakerId/delegation-models/:difficulty" }

// Output 更新选中的档位，空配置继承伙伴默认模型。
func (u *UpdateWakerDelegationModel) Output(ctx *gin.Context) (interface{}, error) {
	model, err := normalizeDefaultModel(u.Body.Model)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	err = global.TransactionControllerManager.Transaction(ctx.Request.Context(), func(tx context.Context) error {
		waker, err := global.WakerControllerManager.Get(tx, u.WakerID)
		if err != nil {
			return err
		}
		var updated models.WakerDelegationModels
		if waker.DelegationModels != nil {
			updated = *waker.DelegationModels
		}
		switch u.Difficulty {
		case "simple":
			updated.Simple = model
		case "complex":
			updated.Complex = model
		case "extreme":
			updated.Extreme = model
		default:
			return status_error.BadRequest
		}
		var next *models.WakerDelegationModels
		if updated != (models.WakerDelegationModels{}) {
			next = &updated
		}
		if reflect.DeepEqual(waker.DelegationModels, next) {
			return nil
		}
		return global.WakerControllerManager.UpdateDelegationModels(tx, u.WakerID, next, time.Now().UnixMilli())
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}
