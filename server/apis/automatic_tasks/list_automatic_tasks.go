package automatic_tasks

import (
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/services/schedule"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 自动任务列表响应
type ListAutomaticTasksResponse struct {
	// 任务列表
	Resources []schedule.TaskView `json:"resources"`
	// 总数量
	TotalSize int64 `json:"totalSize"`
	// 页码
	PageNum int `json:"pageNum"`
	// 每页数量
	PageSize int `json:"pageSize"`
}

// 自动任务列表
type ListAutomaticTasks struct {
	// 请求方法
	ginx.MethodGet
	// 伙伴标识
	WakerID string `in:"path" name:"wakerId" validate:"required"`
	// 查询参数
	Query string `in:"query" name:"query"`
	// 查询参数
	Trigger constants.AutomaticTaskTrigger `in:"query" name:"trigger" validate:"omitempty,oneof=schedule api event"`
	// 启停状态
	Enabled *bool `in:"query" name:"enabled"`
	// 仅显示由伙伴直接执行的任务
	DirectExecutor bool `in:"query" name:"directExecutor"`
	// 页码
	PageNum int `in:"query" name:"pageNum"`
	// 每页数量
	PageSize int `in:"query" name:"pageSize"`
}

// Path 返回操作的相对路由。
func (l *ListAutomaticTasks) Path() string { return "" }

// Validate 补充分页默认值并校验范围。
func (o *ListAutomaticTasks) Validate(*gin.Context) error {
	return pagination(&o.PageNum, &o.PageSize)
}

// Output 完成校验后的任务管理请求。
func (o *ListAutomaticTasks) Output(ctx *gin.Context) (interface{}, error) {
	filter := controllers.AutomaticTaskFilter{WakerID: o.WakerID, Query: o.Query, Trigger: o.Trigger, Enabled: o.Enabled}
	if o.DirectExecutor {
		filter.ExecutorKind = "waker"
	}
	return taskPage(ctx, filter, o.PageNum, o.PageSize)
}

// taskPage 为伙伴与团队设置读取同一分页结构。
func taskPage(ctx *gin.Context, filter controllers.AutomaticTaskFilter, pageNum, pageSize int) (ListAutomaticTasksResponse, error) {
	filter.Limit = pageSize
	filter.Offset = (pageNum - 1) * pageSize
	resources, total, err := global.ScheduleService.List(ctx, filter)
	if err != nil {
		return ListAutomaticTasksResponse{}, ginx.WithStack(err)
	}
	return ListAutomaticTasksResponse{Resources: resources, TotalSize: total, PageNum: pageNum, PageSize: pageSize}, nil
}
