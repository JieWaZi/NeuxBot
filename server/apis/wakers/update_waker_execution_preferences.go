package wakers

import (
	"context"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 伙伴执行偏好
type WakerExecutionPreferences struct {
	// 默认权限
	DefaultPermissionLevel *constants.PermissionLevel `json:"defaultPermissionLevel,omitempty"`
	// 忙碌输入策略
	BusyInputMode *string `json:"busyInputMode,omitempty"`
	// 自行开启新对话
	AutoRenewDefaultConversation *bool `json:"autoRenewDefaultConversation,omitempty"`
	// 执行前展示计划
	PlanBeforeLongWork *bool `json:"planBeforeLongWork,omitempty"`
	// 关闭内置记忆
	BuiltinMemoryDisabled *bool `json:"builtinMemoryDisabled,omitempty"`
}

// 更新伙伴执行偏好
type UpdateWakerExecutionPreferences struct {
	// 请求方法
	ginx.MethodPatch
	// 伙伴标识
	WakerID string `in:"path" name:"wakerId" validate:"required"`
	// 执行偏好
	Body WakerExecutionPreferences `in:"body"`
}

// Path 定位伙伴执行偏好。
func (*UpdateWakerExecutionPreferences) Path() string { return "/:wakerId/execution-preferences" }

// Output 更新显式指定的偏好，空权限继承应用默认。
func (u *UpdateWakerExecutionPreferences) Output(ctx *gin.Context) (interface{}, error) {
	level := u.Body.DefaultPermissionLevel
	if level != nil && *level != constants.PermissionLevelUnspecified && !constants.SelectablePermissionLevel(*level) {
		return nil, ginx.WithStack(status_error.BadRequest)
	}
	if mode := u.Body.BusyInputMode; mode != nil && *mode != "" && *mode != "queue" && *mode != "steer" {
		return nil, ginx.WithStack(status_error.BadRequest)
	}
	err := global.TransactionControllerManager.Transaction(ctx.Request.Context(), func(tx context.Context) error {
		waker, err := global.WakerControllerManager.Get(tx, u.WakerID)
		if err != nil {
			return err
		}
		if level != nil {
			waker.DefaultPermissionLevel = *level
		}
		if disabled := u.Body.BuiltinMemoryDisabled; disabled != nil {
			waker.BuiltinMemoryDisabled = *disabled
		}
		if mode := u.Body.BusyInputMode; mode != nil {
			waker.BusyInputMode = *mode
		}
		if auto := u.Body.AutoRenewDefaultConversation; auto != nil {
			waker.AutoRenewDefaultConversation = *auto
		}
		if plan := u.Body.PlanBeforeLongWork; plan != nil {
			waker.PlanBeforeLongWork = *plan
		}
		waker.UpdatedAt = time.Now().UnixMilli()
		return global.WakerControllerManager.UpdateExecutionPreferences(tx, waker)
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}
