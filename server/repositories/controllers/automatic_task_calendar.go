package controllers

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// AutomaticRunTime 是日历需要的触发事实，不读取运行输入或配置快照。
type AutomaticRunTime struct {
	// TaskID 是运行所属的任务标识。
	TaskID string
	// CreatedAt 是触发记录的 Unix 毫秒时间。
	CreatedAt int64
}

// CalendarTasks 沿用列表筛选，排除已经进入删除流程的任务。
func (c *automaticTaskController) CalendarTasks(ctx context.Context, filter AutomaticTaskFilter, limit int) ([]models.AutomaticTask, error) {
	var rows []models.AutomaticTask
	err := automaticTaskQuery(controllerDB(ctx, c.db), filter).Where("deleting = ?", false).
		Select("id", "name", "trigger", "enabled", "schedule", "next_run_at").Order("created_at DESC, id ASC").Limit(limit).Find(&rows).Error
	if err != nil {
		return nil, databaseError("calendar_tasks", "", err)
	}
	return rows, nil
}

// CalendarRuns 分批任务共用一次范围读取，跳过的机会不计入活动。
func (c *automaticTaskController) CalendarRuns(ctx context.Context, ids []string, from, until int64, limit int) ([]AutomaticRunTime, error) {
	var rows []AutomaticRunTime
	err := controllerDB(ctx, c.db).Model(&models.AutomaticRun{}).Select("task_id", "created_at").
		Where("task_id IN ? AND created_at >= ? AND created_at < ? AND admission <> ?", ids, from, until, constants.AutomaticRunAdmissionSkipped).
		Order("created_at DESC, id ASC").Limit(limit).Find(&rows).Error
	if err != nil {
		return nil, databaseError("calendar_runs", "", err)
	}
	return rows, nil
}
