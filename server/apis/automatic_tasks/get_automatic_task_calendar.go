package automatic_tasks

import (
	"context"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/schedulecalc"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 自动任务日历
type GetAutomaticTaskCalendar struct {
	ginx.MethodGet
	// 起始毫秒
	From int64 `in:"query" name:"from" validate:"required"`
	// 截止毫秒
	Until int64 `in:"query" name:"until" validate:"required"`
	// 搜索词
	Query string `in:"query" name:"query"`
	// 执行者类型
	ExecutorKind string `in:"query" name:"executorKind" validate:"omitempty,oneof=waker team workflow"`
	// 团队标识
	ChannelID string `in:"query" name:"channelId" validate:"max=32"`
	// 触发方式
	Trigger constants.AutomaticTaskTrigger `in:"query" name:"trigger" validate:"omitempty,oneof=schedule api event"`
	// 启停状态
	Enabled *bool `in:"query" name:"enabled"`
}

// Path 返回全局日历入口。
func (*GetAutomaticTaskCalendar) Path() string { return "/calendar" }

// Validate 时间范围最多覆盖一个闰年及跨时区边界。
func (o *GetAutomaticTaskCalendar) Validate(*gin.Context) error {
	if o.From < 0 || o.Until <= o.From || o.Until > 253402300799999 || o.Until-o.From > (367*24*time.Hour).Milliseconds() {
		return status_error.BadRequest
	}
	return nil
}

// Output 返回符合列表条件的日历数据，不启动任务。
func (o *GetAutomaticTaskCalendar) Output(ctx *gin.Context) (interface{}, error) {
	result, err := o.readCalendar(ctx.Request.Context(), time.Now().UnixMilli())
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

// 自动任务日历响应
type TaskCalendar struct {
	// 任务排期
	Resources []CalendarTask `json:"resources"`
	// 部分结果
	Partial bool `json:"partial"`
}

// 任务日历条目
type CalendarTask struct {
	// 任务标识
	TaskID string `json:"taskId"`
	// 任务名称
	Name string `json:"name"`
	// 触发记录
	Runs []int64 `json:"runs,omitempty"`
	// 未来排期
	Planned []int64 `json:"planned,omitempty"`
}

// readCalendar 按任务时区计算排期，过去只展示已登记的记录。
func (o *GetAutomaticTaskCalendar) readCalendar(ctx context.Context, now int64) (TaskCalendar, error) {
	if ctx.Err() != nil {
		return TaskCalendar{}, status_error.OperationCanceled
	}
	from, until := o.From, o.Until
	filter := controllers.AutomaticTaskFilter{
		Query: o.Query, ExecutorKind: o.ExecutorKind, ChannelID: o.ChannelID,
		Trigger: o.Trigger, Enabled: o.Enabled,
	}
	// 限制单次返回的任务与时间点数，避免高频 Cron 在长时间范围内无界展开。
	const maxTasks = 900
	const maxOccurrences = 20000
	tasks, err := global.AutomaticTaskControllerManager.CalendarTasks(ctx, filter, maxTasks+1)
	if err != nil {
		return TaskCalendar{}, err
	}
	result := TaskCalendar{Partial: len(tasks) > maxTasks}
	tasks = tasks[:min(len(tasks), maxTasks)]
	result.Resources = make([]CalendarTask, len(tasks))
	ids := make([]string, len(tasks))
	indices := make(map[string]int, len(tasks))
	for i, task := range tasks {
		ids[i] = task.ID
		indices[task.ID] = i
		result.Resources[i] = CalendarTask{TaskID: task.ID, Name: task.Name}
	}
	if len(tasks) > 0 && from <= now {
		runs, err := global.AutomaticTaskControllerManager.CalendarRuns(ctx, ids, from, min(until, now+1), maxOccurrences+1)
		if err != nil {
			return TaskCalendar{}, err
		}
		if len(runs) > maxOccurrences {
			result.Partial = true
			runs = runs[:maxOccurrences]
		}
		for _, run := range runs {
			item := &result.Resources[indices[run.TaskID]]
			item.Runs = append(item.Runs, run.CreatedAt)
		}
	}
	start := max(from, now+1)
	if start >= until {
		return result, nil
	}
	remaining := maxOccurrences
	for i, task := range tasks {
		if ctx.Err() != nil {
			return TaskCalendar{}, status_error.OperationCanceled
		}
		if !task.Enabled || task.Trigger != constants.AutomaticTaskTriggerSchedule || task.NextRunAt == nil || *task.NextRunAt >= until {
			continue
		}
		rule, err := schedulecalc.Compile(task.Schedule)
		if err != nil {
			result.Partial = true
			continue
		}
		next := time.UnixMilli(*task.NextRunAt)
		if *task.NextRunAt < start {
			next = rule.Next(time.UnixMilli(start - 1))
		}
		for ; !next.IsZero() && next.UnixMilli() < until; next = rule.Next(next) {
			if remaining == 0 {
				result.Partial = true
				return result, nil
			}
			if ctx.Err() != nil {
				return TaskCalendar{}, status_error.OperationCanceled
			}
			result.Resources[i].Planned = append(result.Resources[i].Planned, next.UnixMilli())
			remaining--
		}
	}
	return result, nil
}
