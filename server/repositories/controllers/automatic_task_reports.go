package controllers

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm/clause"
)

func (c *automaticTaskController) PendingReports(ctx context.Context, after string, limit int) ([]models.AutomaticRun, error) {
	var rows []models.AutomaticRun
	err := controllerDB(ctx, c.db).Where("report_state = 'pending' AND id > ?", after).Order("id ASC").Limit(limit).Find(&rows).Error
	if err != nil {
		return nil, databaseError("list_pending_automatic_reports", "", err)
	}
	return rows, nil
}

func (c *automaticTaskController) ReserveAgentReport(ctx context.Context, id, key, body string) (bool, error) {
	result := controllerDB(ctx, c.db).Model(&models.AutomaticRun{}).
		Where("id = ? AND report_by_agent = ? AND report_state = ? AND agent_report_key = ''", id, true, constants.AutomaticReportStatePending).
		UpdateColumns(map[string]any{"agent_report_key": key, "agent_report_body": body})
	if result.Error != nil {
		return false, databaseError("reserve_automatic_agent_report", id, result.Error)
	}
	return result.RowsAffected == 1, nil
}

func (c *automaticTaskController) FinishReport(ctx context.Context, id string, state constants.AutomaticReportState, href string) error {
	var run models.AutomaticRun
	query := controllerDB(ctx, c.db).Model(&run).Where("id = ? AND report_state = 'pending'", id)
	if state == constants.AutomaticReportStateUnavailable {
		query = query.Clauses(clause.Returning{Columns: []clause.Column{
			{Name: "id"}, {Name: "configuration"}, {Name: "chat_id"}, {Name: "thread_id"},
			{Name: "workflow_run_id"}, {Name: "execution_id"}, {Name: "admission"}, {Name: "error_code"},
		}})
	}
	result := query.UpdateColumns(map[string]any{"report_state": state, "report_href": href})
	if result.Error != nil {
		return databaseError("finish_automatic_report", "run_id="+id, result.Error)
	}
	if result.RowsAffected > 0 {
		resource := eventsResource("global", "")
		unavailableMainReport := state == constants.AutomaticReportStateUnavailable &&
			run.Configuration.ReportDestination == constants.AutomaticReportDestinationMainConversation
		if state == constants.AutomaticReportStateQuiet ||
			(state == constants.AutomaticReportStateDelivered && strings.HasPrefix(href, automaticMainReportHrefPrefix)) {
			// 结算改变待查看范围，同时沿看板事件刷新自动任务。
			publishCommittedChange(ctx, c.db, "work-board", resource)
		} else {
			publishCommittedChange(ctx, c.db, "automatic-tasks", resource)
		}
		if unavailableMainReport {
			c.publishUnavailableReportResult(ctx, run)
		}
	}
	return nil
}

// publishUnavailableReportResult 只提醒已提交的原结果，继续按原消息身份去重。
func (c *automaticTaskController) publishUnavailableReportResult(ctx context.Context, run models.AutomaticRun) {
	if run.ChatID == "" {
		c.publishAutomaticFailure(ctx, run)
		return
	}
	if run.ThreadID != "" || run.ExecutionID == "" {
		return
	}
	var message models.ChatReadableMessage
	err := controllerDB(ctx, c.db).Select("kind").
		Where("chat_id = ? AND message_id = ? AND execution_id = ?", run.ChatID, run.ExecutionID, run.ExecutionID).
		Limit(1).Find(&message).Error
	if err != nil {
		_ = databaseError("read_unavailable_automatic_report_result", run.ID, err)
		return
	}
	var operation string
	switch message.Kind {
	case "answer":
		operation = "completed"
	case "failure":
		operation = "failed"
	default:
		return
	}
	publishChatAttention(ctx, c.db, models.WorkBoardLiveEvent{
		Operation: operation, ChatID: run.ChatID, MessageID: run.ExecutionID, ExecutionID: run.ExecutionID,
	})
}

func (c *automaticTaskController) QueuedReportRuns(ctx context.Context, afterTime int64, afterID string, limit int) ([]models.AutomaticRun, error) {
	var rows []models.AutomaticRun
	err := controllerDB(ctx, c.db).Where("awaiting_dispatch = 1 AND (created_at, id) > (?, ?)", afterTime, afterID).
		Order("created_at ASC, id ASC").Limit(limit).Find(&rows).Error
	if err != nil {
		return nil, databaseError("list_queued_report_runs", "", err)
	}
	return rows, nil
}

func (c *automaticTaskController) ClearReportRunQueue(ctx context.Context, id string) error {
	result := controllerDB(ctx, c.db).Model(&models.AutomaticRun{}).Where("id = ? AND awaiting_dispatch = 1", id).
		UpdateColumn("awaiting_dispatch", false)
	if result.Error != nil {
		return databaseError("consume_queued_report_run", "run_id="+id, result.Error)
	}
	return nil
}
