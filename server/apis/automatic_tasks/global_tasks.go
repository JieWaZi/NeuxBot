package automatic_tasks

import (
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// GlobalRouter 提供所有伙伴和团队共用的任务日历与详情入口。
var GlobalRouter = ginx.NewRouter(ginx.Group("/automatic-tasks"))

func init() {
	GlobalRouter.Register(&ListTeamAutomaticTasks{})
	GlobalRouter.Register(&GetAutomaticTaskCalendar{})
	GlobalRouter.Register(&GetGlobalAutomaticTask{})
	GlobalRouter.Register(&CreateWorkflowAutomaticTask{})
	GlobalRouter.Register(&UpdateWorkflowAutomaticTask{})
	GlobalRouter.Register(&PreviewGlobalAutomaticSchedule{})
	GlobalRouter.Register(&ListAutomaticEventSources{})
}

// CreateWorkflowAutomaticTask 由工作流接纳绑定内部执行伙伴，客户端无须知道其身份。
type CreateWorkflowAutomaticTask struct {
	// MethodPost 声明新建任务的请求方法。
	ginx.MethodPost
	// Body 是包含工作流目标的完整触发配置。
	Body models.AutomaticTaskConfiguration `in:"body"`
}

func (*CreateWorkflowAutomaticTask) Path() string { return "" }
func (o *CreateWorkflowAutomaticTask) Output(ctx *gin.Context) (interface{}, error) {
	if o.Body.TargetKind != constants.AutomaticTaskTargetKindWorkflow || o.Body.WorkflowID == "" {
		return nil, status_error.BadRequest
	}
	result, err := global.ScheduleService.SaveConfiguration(ctx, "", "", 0, o.Body, true)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

// UpdateWorkflowAutomaticTask 从全局任务身份编辑工作流触发器。
type UpdateWorkflowAutomaticTask struct {
	// MethodPut 声明完整配置修改的请求方法。
	ginx.MethodPut
	// TaskID 是需要编辑的任务身份。
	TaskID string `in:"path" name:"taskId" validate:"required,max=32"`
	// Body 携带用户打开表单时的配置版本与新配置。
	Body UpdateAutomaticTaskRequest `in:"body"`
}

func (*UpdateWorkflowAutomaticTask) Path() string { return "/:taskId" }
func (o *UpdateWorkflowAutomaticTask) Output(ctx *gin.Context) (interface{}, error) {
	if o.Body.TargetKind != constants.AutomaticTaskTargetKindWorkflow || o.Body.WorkflowID == "" {
		return nil, status_error.BadRequest
	}
	task, err := global.ScheduleService.Get(ctx, "", o.TaskID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	if task.TargetKind != constants.AutomaticTaskTargetKindWorkflow {
		return nil, status_error.BadRequest
	}
	result, err := global.ScheduleService.SaveConfiguration(ctx, "", o.TaskID, o.Body.Revision, o.Body.AutomaticTaskConfiguration, true)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

// PreviewGlobalAutomaticSchedule 预览尚未绑定执行者的定时规则。
type PreviewGlobalAutomaticSchedule struct {
	// MethodPost 声明只计算预览的请求方法。
	ginx.MethodPost
	// Body 是用户编辑中的定时规则。
	Body models.AutomaticTaskSchedule `in:"body"`
}

func (*PreviewGlobalAutomaticSchedule) Path() string { return "/schedule-preview" }
func (o *PreviewGlobalAutomaticSchedule) Output(*gin.Context) (interface{}, error) {
	return previewSchedule(o.Body)
}

// ListTeamAutomaticTasks 仅供团队设置读取当前团队的任务。
type ListTeamAutomaticTasks struct {
	// 请求方法
	ginx.MethodGet
	// 团队标识
	ChannelID string `in:"path" name:"channelId" validate:"required,max=32"`
	// 搜索词
	Query string `in:"query" name:"query"`
	// 页码
	PageNum int `in:"query" name:"pageNum"`
	// 单页数量
	PageSize int `in:"query" name:"pageSize"`
}

// Path 返回团队任务设置路径。
func (*ListTeamAutomaticTasks) Path() string { return "/team/:channelId" }

// Validate 补充分页默认值并校验范围。
func (o *ListTeamAutomaticTasks) Validate(*gin.Context) error {
	return pagination(&o.PageNum, &o.PageSize)
}

// Output 只读取指定团队的任务。
func (o *ListTeamAutomaticTasks) Output(ctx *gin.Context) (interface{}, error) {
	return taskPage(ctx, controllers.AutomaticTaskFilter{ChannelID: o.ChannelID, ExecutorKind: "team", Query: o.Query}, o.PageNum, o.PageSize)
}

// GetGlobalAutomaticTask 从全局入口按任务身份读取详情。
type GetGlobalAutomaticTask struct {
	// MethodGet 声明该操作只读取一个任务投影。
	ginx.MethodGet
	// TaskID 是任务稳定标识。
	TaskID string `in:"path" name:"taskId" validate:"required,max=32"`
}

// Path 返回全局详情路径。
func (*GetGlobalAutomaticTask) Path() string { return "/:taskId" }

// Output 返回任务所属伙伴或团队和运行概览。
func (o *GetGlobalAutomaticTask) Output(ctx *gin.Context) (interface{}, error) {
	result, err := global.ScheduleService.Get(ctx, "", o.TaskID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}
