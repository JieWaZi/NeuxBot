package workflow

import (
	"context"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	workflowstate "github.com/JieWaZi/NeuxBot/server/internal/workflow/state"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
)

// TeamWorkerPort 恢复并关闭历史团队工作流已经接纳的线程。
type TeamWorkerPort interface {
	// ReconcileThreadPublication 通过已有首发回执恢复同一团队对话。
	ReconcileThreadPublication(context.Context, string) (models.ChannelThread, error)
	// StopFirstWork 取消团队首发派发的原提交。
	StopFirstWork(context.Context, string, string) error
	// StopWork 停止该团队对话的负责人和成员工作。
	StopWork(context.Context, string, string) error
}

func (a CoreWorkerAdapter) resolveTeamAdmission(ctx context.Context, teamID string, defaults models.WorkflowExecutionDefaults) (models.WorkflowExecutionDefaults, error) {
	if a.Channels == nil {
		return defaults, status_error.WorkflowCapabilityUnsupported
	}
	locked, release, err := teamwork.Acquire(ctx, teamID)
	if err != nil {
		return defaults, err
	}
	defer release()
	team, err := a.Channels.Get(locked, teamID)
	if err != nil {
		return defaults, err
	}
	members, err := a.Channels.ListMembers(locked, team.ID)
	if err != nil {
		return defaults, err
	}
	leadID := team.LeadWakerID
	selection := execution.ExecutionConfiguration{Resolved: true, RuntimeID: defaults.RuntimeID, AccountID: defaults.AccountID,
		Model: defaults.Model, Reasoning: defaults.Reasoning, Fast: defaults.Fast, PermissionLevel: defaults.PermissionLevel}
	if frozen := defaults.TeamWorker; frozen != nil {
		if frozen.TeamID != team.ID || !team.AuthorizesWorkActor(frozen.LeadWakerID, members) {
			return defaults, status_error.WorkflowStateConflict
		}
		leadID = frozen.LeadWakerID
	} else {
		index := slices.IndexFunc(members, func(member models.ChannelMember) bool { return member.WakerID == leadID })
		if index < 0 {
			return defaults, status_error.ChannelLeadInvalid
		}
		lead := members[index]
		selection.RuntimeID, selection.AccountID, selection.Model = lead.RuntimeID, lead.AccountID, lead.Model
		selection.Reasoning, selection.Fast = lead.Reasoning, lead.Fast
		if workflowPermissions(lead.PermissionLevel) < workflowPermissions(selection.PermissionLevel) {
			selection.PermissionLevel = lead.PermissionLevel
		}
	}
	configuration, err := a.Executions.ResolveConfiguration(locked, selection)
	if err != nil {
		return defaults, err
	}
	defaults.RuntimeID, defaults.AccountID, defaults.Model = configuration.RuntimeID, configuration.AccountID, configuration.Model
	defaults.Reasoning, defaults.Fast, defaults.PermissionLevel = configuration.Reasoning, configuration.Fast, configuration.PermissionLevel
	defaults.TeamWorker = &models.WorkflowTeamWorker{TeamID: team.ID, LeadWakerID: leadID}
	return defaults, nil
}

// validateTeamWorker 核对冻结伙伴是否仍可在团队内执行。
func (a CoreWorkerAdapter) validateTeamWorker(ctx context.Context, teamID, wakerID string) error {
	team, err := a.Channels.Get(ctx, teamID)
	if err != nil {
		return err
	}
	if team.AuthorizesWorkActor(wakerID, nil) {
		return nil
	}
	members, err := a.Channels.ListMembers(ctx, teamID)
	if err != nil {
		return err
	}
	if !team.AuthorizesWorkActor(wakerID, members) {
		return status_error.WorkflowStateConflict
	}
	return nil
}

// teamWorkerAdmission 只锁定提交，原生准备与工作区检查可以与团队输入并行。
func (a CoreWorkerAdapter) teamWorkerAdmission(teamID, wakerID string, boundary execution.AdmissionBoundary) execution.AdmissionBoundary {
	return func(ctx context.Context, commit func(context.Context) error) error {
		locked, release, err := teamwork.Acquire(ctx, teamID)
		if err != nil {
			return err
		}
		defer release()
		if err := a.validateTeamWorker(locked, teamID, wakerID); err != nil {
			return err
		}
		if err := locked.Err(); err != nil {
			return status_error.OperationCanceled
		}
		return boundary.Commit(locked, commit)
	}
}

func (a CoreWorkerAdapter) inspectTeam(ctx context.Context, effect models.WorkflowEffect, teamID string) (WorkerReceipt, error) {
	if a.Teams == nil || a.TeamThreads == nil || a.TeamTasks == nil {
		return WorkerReceipt{}, status_error.WorkflowCapabilityUnsupported
	}
	locked, release, err := teamwork.Acquire(ctx, teamID)
	if err != nil {
		return WorkerReceipt{}, err
	}
	defer release()
	thread, found, err := a.TeamThreads.GetByClientRequestID(locked, teamID, effect.ID)
	if err != nil {
		return WorkerReceipt{}, err
	}
	if !found {
		return WorkerReceipt{}, status_error.ChatNotFound.WithField("chatId", effect.ChatID)
	}
	if thread.WorkflowWorker == nil || thread.LeadChatID != effect.ChatID || effect.ChatID != teamwork.InitialLeadChatID(teamID, effect.ID) {
		return WorkerReceipt{}, status_error.WorkflowStateConflict
	}
	if thread.ReadyAt == nil {
		thread, err = a.Teams.ReconcileThreadPublication(locked, thread.ID)
		if err != nil {
			return WorkerReceipt{}, err
		}
	}
	state, err := a.Chats.ReadInitialExecution(locked, thread.LeadChatID)
	if err != nil {
		return WorkerReceipt{}, err
	}
	if state.ThreadWorkspaceID != thread.ID || state.Chat.ID != effect.ChatID ||
		state.InitialExecution == nil || state.InitialExecution.ID != effect.ExecutionID ||
		state.InitialExecution.SubmissionID != effect.ID || state.InitialExecution.AutomaticRunID != thread.AutomaticRunID {
		return WorkerReceipt{}, status_error.WorkflowStateConflict
	}
	receipt := WorkerReceipt{ChatID: effect.ChatID, ExecutionID: effect.ExecutionID, Status: constants.ExecutionStatusRunning}
	active, err := a.TeamThreads.CountActiveWork(locked, thread.ID)
	if err != nil {
		return receipt, err
	}
	if active > 0 || thread.CancelingAt != nil || !workflowstate.ExecutionTerminal(state.InitialExecution.Status) {
		return receipt, nil
	}
	if thread.StopGeneration > 0 {
		receipt.Status = constants.ExecutionStatusCanceled
		return receipt, nil
	}
	tasks, err := a.TeamTasks.ListByThread(locked, thread.ID)
	if err != nil {
		return receipt, err
	}
	for _, task := range tasks {
		if !task.Status.Terminal() {
			return receipt, nil
		}
	}
	cancelled := false
	for _, task := range tasks {
		if task.Status == constants.ChannelTaskStatusFailed {
			receipt.Status = constants.ExecutionStatusFailed
			receipt.ErrorCode = constants.WorkflowTeamTaskFailedCode
			receipt.ErrorMessage = boundedFailureText(task.ErrorMessage)
			receipt.ErrorMessageSource = constants.ErrorMessageSourcePublic
			return receipt, nil
		}
		if task.Status == constants.ChannelTaskStatusCancelled {
			cancelled = true
		}
	}
	if cancelled {
		receipt.Status = constants.ExecutionStatusCanceled
		return receipt, nil
	}
	last := *state.InitialExecution
	if len(tasks) > 0 {
		// 有成员任务时，首发或人工验收前的进度回复不能成为节点结果。
		lead, err := a.Chats.LoadExecutionChat(locked, effect.ChatID)
		if err != nil {
			return receipt, err
		}
		if lead.ActiveExecutionID != "" {
			return receipt, nil
		}
		confirmed, err := a.TeamTasks.HasConsumedLeadResult(locked, thread.ID, lead.LastEndedExecutionID)
		if err != nil {
			return receipt, err
		}
		if !confirmed || lead.LastEndedExecutionID == effect.ExecutionID {
			receipt.Status = constants.ExecutionStatusFailed
			receipt.ErrorCode = constants.WorkflowResultUnconfirmedCode
			return receipt, nil
		}
		last, err = a.Chats.ReadExecution(locked, effect.ChatID, lead.LastEndedExecutionID)
		if err != nil {
			return receipt, err
		}
	}
	return a.inspectWorkerExecution(locked, effect.ChatID, effect.ExecutionID, last)
}

func (a CoreWorkerAdapter) cancelTeam(ctx context.Context, effect models.WorkflowEffect, teamID string) error {
	if a.Teams == nil || a.TeamThreads == nil || effect.ChatID != teamwork.InitialLeadChatID(teamID, effect.ID) {
		return status_error.WorkflowStateInvalid
	}
	thread, found, err := a.TeamThreads.GetByClientRequestID(ctx, teamID, effect.ID)
	if err != nil {
		return err
	}
	if !found || thread.ReadyAt == nil {
		if err := a.Teams.StopFirstWork(ctx, teamID, effect.ID); err != nil {
			return err
		}
		thread, found, err = a.TeamThreads.GetByClientRequestID(ctx, teamID, effect.ID)
		if err != nil || !found {
			return err
		}
		if thread.ReadyAt == nil {
			thread, err = a.Teams.ReconcileThreadPublication(ctx, thread.ID)
			if util.HasStatusCode(err, status_error.CreateRequestInProgress) {
				// 原提交已停止，预建工作未获准，恢复会回收预留位置。
				return nil
			}
			if err != nil {
				return err
			}
		}
	}
	if thread.WorkflowWorker == nil || thread.LeadChatID != effect.ChatID {
		return status_error.WorkflowStateConflict
	}
	return a.Teams.StopWork(ctx, teamID, thread.ID)
}
