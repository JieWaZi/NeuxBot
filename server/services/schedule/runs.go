package schedule

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/eventsource"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	workflowfiles "github.com/JieWaZi/NeuxBot/server/internal/workflow/files"
	workflowinput "github.com/JieWaZi/NeuxBot/server/internal/workflow/input"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/workflow"
)

// AdmissionCommand 提供所有入口共用的冻结机会接纳事实。
type AdmissionCommand struct {
	// EventObservationID 是已匹配的持久观察，使用测试样本时为空。
	EventObservationID string
	// SourceEvent 保存本次冻结的有界来源信息。
	SourceEvent *eventsource.Event
	// IntegrationInvocation 固定最初集成调用；不能通过任务正文自报。
	IntegrationInvocation *models.IntegrationInvocation
	// AcquireAuthorization 仅在原子领取机会时取得短授权锁，网络与 Runtime 调用前释放。
	AcquireAuthorization func(context.Context) (func(), error)
	// Task 是在协调保护内读取和校验的当前任务。
	Task models.AutomaticTask
	// Source 区分定时、手动与本机 API 机会。
	Source constants.AutomaticRunSource
	// OccurrenceKey 标识本任务内唯一机会，重试必须保持不变。
	OccurrenceKey string
	// RequestID 是调用方提供或计划派生的稳定请求身份。
	RequestID string
	// Input 是伙伴或团队目标的本次附加要求。
	Input string
	// Args 是工作流本次 API 或手动提供的顶层参数。
	Args map[string]any
	// ScheduledAt 是定时机会原定执行的 Unix 毫秒时间。
	ScheduledAt *int64
	// NextRunAt 是本次接纳完成后应提交的计划游标。
	NextRunAt *int64
}

// Admit 为定时、手动和本机 API 复用同一幂等、冻结和派发流程。
func (s *Service) Admit(ctx context.Context, command AdmissionCommand) (RunView, error) {
	ctx, finish, err := s.begin(ctx)
	if err != nil {
		return RunView{}, err
	}
	defer finish()
	ctx, release := s.AcquireMutation(ctx)
	defer release()
	task, source := command.Task, command.Source
	occurrence, requestID, input := command.OccurrenceKey, command.RequestID, command.Input
	callArgs, scheduledAt, next := command.Args, command.ScheduledAt, command.NextRunAt
	input = strings.TrimSpace(input)
	if strings.TrimSpace(requestID) == "" || requestID != strings.TrimSpace(requestID) || len(requestID) > constants.CreateRequestIDMaximumLength || !utf8.ValidString(input) || (task.WorkflowID == "" && utf8.RuneCountInString(input) > constants.AutomaticTaskInputMaximumRunes) || len(input) > constants.AutomaticTaskRequestMaximumBytes {
		return RunView{}, status_error.BadRequest
	}
	canonicalInput := input
	if task.WorkflowID != "" {
		if input != "" {
			return RunView{}, status_error.BadRequest
		}
		if callArgs == nil {
			callArgs = map[string]any{}
		}
		canonical, err := json.Marshal(callArgs)
		if err != nil || len(canonical) > constants.AutomaticTaskRequestMaximumBytes {
			return RunView{}, status_error.AutomaticTaskInputInvalid
		}
		// 规范化调用输入并独立持有值；仅幂等摘要使用 JSON 编码。
		if json.Unmarshal(canonical, &callArgs) != nil {
			return RunView{}, status_error.AutomaticTaskInputInvalid
		}
		canonicalInput = string(canonical)
	} else if callArgs != nil {
		return RunView{}, status_error.BadRequest
	}
	digest := sha256.Sum256([]byte(canonicalInput))
	hash := hex.EncodeToString(digest[:])
	run, exists, err := s.config.Tasks.FindRun(ctx, task.ID, occurrence)
	if err != nil {
		return RunView{}, err
	}
	if exists {
		if run.RequestHash != hash {
			return RunView{}, status_error.AutomaticTaskRequestConflict
		}
		if err := s.ReconcileRun(ctx, &run); err != nil {
			return RunView{}, err
		}
		if run.Admission == constants.AutomaticRunAdmissionAccepted {
			return s.ReadRun(ctx, run)
		}
		if run.Admission != constants.AutomaticRunAdmissionPending {
			return RunView{}, status_error.AutomaticTaskAdmissionRevoked
		}
		if run.ConfigurationRevision != task.ConfigurationVersion || !task.Enabled {
			if err := s.interrupt(ctx, run); err != nil {
				return RunView{}, err
			}
			return RunView{}, status_error.AutomaticTaskAdmissionRevoked
		}
	}
	if task.Deleting || s.sealedWakers[task.WakerID] {
		return RunView{}, status_error.AutomaticTaskAdmissionRevoked
	}
	if !task.Enabled {
		return RunView{}, status_error.AutomaticTaskDisabled
	}
	if err := s.refreshSlot(ctx, task); err != nil {
		return RunView{}, err
	}
	task, err = s.config.Tasks.Get(ctx, task.ID)
	if err != nil {
		return RunView{}, err
	}
	busy := task.ActiveRunID != "" && task.ActiveRunID != run.ID
	queueWhenBusy := task.ReportDestination != "" && task.WorkflowID == "" &&
		(source == constants.AutomaticRunSourceSchedule || source == constants.AutomaticRunSourceManual || source == constants.AutomaticRunSourceEventTest)
	if busy && !queueWhenBusy {
		return RunView{}, status_error.AutomaticTaskBusy
	}
	if busy && exists {
		return s.ReadRun(ctx, run)
	}
	now := s.config.Now()
	if source == constants.AutomaticRunSourceAPI && !exists && !s.rateAllowed(task.ID, now) {
		return RunView{}, status_error.AutomaticTaskRateLimited
	}
	var configurationError error
	if !exists {
		run = models.AutomaticRun{ID: util.New(), TaskID: task.ID, WakerID: task.WakerID, OccurrenceKey: occurrence, RequestHash: hash, Input: input,
			IntegrationInvocation: command.IntegrationInvocation, Source: source, Configuration: task.AutomaticTaskConfiguration, ConfigurationRevision: task.ConfigurationVersion,
			ExecutionID: util.New(), Admission: constants.AutomaticRunAdmissionPending, ScheduledAt: scheduledAt, CreatedAt: now.UnixMilli(), UpdatedAt: now.UnixMilli()}
		run.WorkflowPermissionsLimited = task.WorkflowPermissionsLimited
		run.EventObservationID, run.SourceEvent = command.EventObservationID, command.SourceEvent
		if source == constants.AutomaticRunSourceEventTest {
			run.Configuration.ReportPolicy = constants.AutomaticReportPolicyAlways
		}
		if run.Configuration.ReportDestination != "" && run.Configuration.WorkflowID == "" {
			run.ReportState = constants.AutomaticReportStatePending
			run.ReportByAgent = true
		}
		if run.Configuration.WorkflowID != "" {
			if s.config.Workflows == nil {
				return RunView{}, status_error.WorkflowCapabilityUnsupported
			}
			config := run.Configuration
			// 解析和校验同一个不可变版本，避免 current 在两次读取之间变化。
			revision, err := s.resolveWorkflowConfiguration(ctx, run.WakerID, &config)
			if err != nil {
				return RunView{}, err
			}
			args, err := workflowinput.Resolve(revision.Manifest.Meta.InputSchema, config.WorkflowInputBindings, callArgs)
			if err != nil {
				return RunView{}, err
			}
			if source == constants.AutomaticRunSourceAPI {
				if err := workflowfiles.ValidateAPIInputFiles(s.config.ManagedFilesDirectory, config.WorkflowID, task.ID, revision.Manifest.Meta.InputSchema, callArgs, invocationOwner(run.IntegrationInvocation)); err != nil {
					return RunView{}, err
				}
			}
			run.WorkflowCallArgs, run.WorkflowResolvedArgs = callArgs, args
			run.Input = ""
			// current 只在领取机会前解析一次，后续重试不能重新绑定版本。
			run.Configuration.WorkflowRevisionID = revision.ID
			run.Configuration.WorkflowRevisionPolicy = constants.WorkflowRevisionPolicyPinned
			run.ExecutionID = ""
		} else if run.Configuration.ChannelID != "" {
			configurationError = s.freezeTeamRunActor(ctx, &run)
		} else {
			// 默认选择在机会创建时固定，计划保存与 pending 恢复均不改写本次选择。
			resolved, err := s.config.Executions.ResolveConfiguration(ctx, execution.ExecutionConfiguration{
				RuntimeID: run.Configuration.RuntimeID, AccountID: run.Configuration.AccountID,
				Model: run.Configuration.Model, Reasoning: run.Configuration.Reasoning, Fast: run.Configuration.Fast, PermissionLevel: run.Configuration.PermissionLevel,
			})
			configurationError = err
			if err == nil {
				run.Configuration.RuntimeID, run.Configuration.AccountID = resolved.RuntimeID, resolved.AccountID
				run.Configuration.Model, run.Configuration.Reasoning, run.Configuration.Fast = resolved.Model, resolved.Reasoning, resolved.Fast
				run.Configuration.PermissionLevel = resolved.PermissionLevel
			}
		}
	}
	if busy {
		if configurationError != nil {
			run.Admission = constants.AutomaticRunAdmissionFailed
			run.ErrorCode = util.ErrorCode(configurationError, status_error.AutomaticTaskServiceInvalid.Key())
		}
		return s.queueReportRun(ctx, task, run, next)
	}
	if task.ActiveRunID == "" {
		authorizationRelease := func() {}
		if command.IntegrationInvocation != nil {
			if command.AcquireAuthorization == nil {
				return RunView{}, status_error.IntegrationForbidden
			}
			authorizationRelease, err = command.AcquireAuthorization(ctx)
			if err != nil {
				return RunView{}, err
			}
			if authorizationRelease == nil {
				return RunView{}, status_error.IntegrationForbidden
			}
		}
		err = s.config.Transactions.Transaction(ctx, func(tx context.Context) error {
			claimed, err := s.config.Tasks.ClaimRun(tx, task.ID, task.Revision, run.ID, next)
			if err != nil {
				return err
			}
			if !claimed {
				return status_error.AutomaticTaskBusy
			}
			if !exists {
				return s.config.Tasks.CreateRun(tx, run)
			}
			if run.AwaitingDispatch {
				return s.config.Tasks.ClearReportRunQueue(tx, run.ID)
			}
			return nil
		})
		authorizationRelease()
		if err != nil {
			return RunView{}, err
		}
	}
	// 在持久领取后记录解析或依赖故障，保留原机会的失败记录。
	if configurationError != nil {
		return RunView{}, s.failAdmission(ctx, &run, configurationError)
	}
	if err := s.validateConfiguration(ctx, run.WakerID, &run.Configuration, true); err != nil {
		return RunView{}, s.failAdmission(ctx, &run, err)
	}
	if run.Configuration.WorkflowID != "" {
		if err := s.startWorkflow(ctx, &run); err != nil {
			if reconcileErr := s.ReconcileRun(context.WithoutCancel(ctx), &run); reconcileErr != nil {
				return RunView{}, reconcileErr
			}
			if run.Admission != constants.AutomaticRunAdmissionAccepted {
				if ctx.Err() != nil {
					_ = s.config.Tasks.ReleaseRun(context.WithoutCancel(ctx), task.ID, run.ID)
					return RunView{}, status_error.OperationCanceled
				}
				return RunView{}, s.failAdmission(ctx, &run, err)
			}
		}
		if source == constants.AutomaticRunSourceAPI && !exists {
			s.rates[task.ID] = append(s.rates[task.ID], now)
		}
		return s.ReadRun(ctx, run)
	}
	content := run.Configuration.Instruction
	if input != "" {
		content += "\n\nAdditional requirements for this invocation:\n" + input
	}
	work := execution.WorkInput{Actor: constants.AutomaticTaskActor, Content: content}
	if run.ReportState == constants.AutomaticReportStatePending {
		guidance := reportInstruction
		if run.ReportByAgent {
			guidance = "Check the task using its source data. Submit one outcome using routine.reports.submit. Use report with the user-facing text for changes or a failed or inconclusive check. " +
				"Use no_changes after verifying that nothing meets the reporting condition. The final chat answer is kept in the work record."
			if run.Configuration.ReportPolicy == constants.AutomaticReportPolicyAlways {
				guidance += " The configured destination receives a short confirmation for no_changes."
			} else {
				guidance += " The configured destination stays quiet for no_changes."
			}
		}
		work.ContextInstructions = []workinput.Instruction{{Name: "Automatic report", Content: guidance}}
	}
	if run.Configuration.ChannelID != "" {
		if err := s.validateTeamRunActor(ctx, run.Configuration.ChannelID, run.WakerID); err != nil {
			return RunView{}, s.failAdmission(ctx, &run, err)
		}
	}
	intent := execution.WorkIntent{
		AutomaticRunID: run.ID, ClientRequestID: run.ID, ExecutionID: run.ExecutionID, Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		Chat:    execution.ChatTarget{Create: &execution.CreateChatSpec{WakerID: run.WakerID, TeamID: run.Configuration.ChannelID, ProjectID: run.Configuration.ProjectID, WorkingDirectory: run.Configuration.WorkingDirectory, HiddenFromWakerHistory: true}},
		Input:   work,
		Options: execution.WorkOptions{ConfigurationResolved: true, RuntimeID: run.Configuration.RuntimeID, AccountID: run.Configuration.AccountID, Model: run.Configuration.Model, Reasoning: run.Configuration.Reasoning, Fast: run.Configuration.Fast, PermissionLevel: run.Configuration.PermissionLevel},
	}
	var accepted execution.AcceptedExecution
	var startErr error
	if trackedEventWork(run) && s.config.BindEventWork != nil {
		intent, startErr = s.config.BindEventWork(ctx, run, intent)
	}
	if startErr == nil {
		if run.Configuration.Knowledge != nil {
			if s.config.BindKnowledge == nil {
				startErr = status_error.KnowledgeUnsupported
			} else {
				intent, startErr = s.config.BindKnowledge(ctx, intent, *run.Configuration.Knowledge)
			}
		}
		if startErr == nil {
			if teamID := run.Configuration.ChannelID; teamID != "" {
				intent.AdmissionBoundary = s.teamRunAdmission(teamID, run.WakerID, intent.AdmissionBoundary)
			}
			accepted, startErr = s.config.Executions.Start(ctx, intent)
		}
	}
	if startErr != nil {
		// 首批事实可能已提交但响应失败。先以稳定身份对账，绝不创建第二个 Chat。
		if err := s.ReconcileRun(context.WithoutCancel(ctx), &run); err != nil {
			return RunView{}, err
		}
		if run.Admission != constants.AutomaticRunAdmissionAccepted {
			if ctx.Err() != nil {
				// 未知取消保留 pending，只有显式同键请求可以接续。
				_ = s.config.Tasks.ReleaseRun(context.WithoutCancel(ctx), task.ID, run.ID)
				return RunView{}, status_error.OperationCanceled
			}
			return RunView{}, s.failAdmission(ctx, &run, startErr)
		}
	} else {
		run.ChatID = accepted.Chat.ID
		run.WakerID = accepted.Chat.WakerID
		run.ExecutionID = accepted.Execution.ID
		run.Admission = constants.AutomaticRunAdmissionAccepted
		run.UpdatedAt = now.UnixMilli()
		release, err := chatstorage.AcquireReferences(s.config.ManagedFilesDirectory, run.ChatID)
		if err != nil {
			return RunView{}, err
		}
		defer release()
		if err := s.config.Tasks.AcceptRunAdmission(context.WithoutCancel(ctx), run); err != nil {
			return RunView{}, err
		}
	}
	if source == constants.AutomaticRunSourceAPI && !exists {
		s.rates[task.ID] = append(s.rates[task.ID], now)
	}
	delete(s.pendingTeamRuns, run.ID)
	return s.ReadRun(ctx, run)
}

// AuthenticateTask 为接纳、上传、状态和下载入口复用任务级密钥校验。
func (s *Service) AuthenticateTask(ctx context.Context, id, token string) (models.AutomaticTask, error) {
	ctx, release := s.AcquireMutation(ctx)
	defer release()
	task, err := s.config.Tasks.Get(ctx, id)
	// 即使任务不存在也完成固定长度比较，不通过查询错误短路泄漏存在性。
	valid := util.AutomaticTaskTokenMatches(token, task.TokenHash)
	if err != nil || !valid || task.Trigger != constants.AutomaticTaskTriggerAPI || task.Deleting || s.sealedWakers[task.WakerID] {
		return models.AutomaticTask{}, status_error.AutomaticTaskTokenInvalid
	}
	return task, nil
}

func candidateChatID(run models.AutomaticRun) string {
	return (requestidempotency.Identity{ID: run.ID}).ResourceID("chat", run.WakerID)
}

// EventRunChatID 返回真实事件首次执行的稳定候选会话。
func EventRunChatID(run models.AutomaticRun) string {
	if run.Configuration.ChannelID != "" {
		return (requestidempotency.Identity{ID: run.ID}).ResourceID("team-event-chat", run.Configuration.ChannelID)
	}
	return candidateChatID(run)
}

func trackedEventWork(run models.AutomaticRun) bool {
	return run.Source == constants.AutomaticRunSourceEvent && run.SourceEvent != nil && run.Configuration.Event != nil &&
		run.Configuration.Event.TrackDiscussion && run.Configuration.ReportDestination == constants.AutomaticReportDestinationMainConversation
}

// ReconcileRun 按稳定派发身份补齐已提交收据，调用方不会重复创建执行。
func (s *Service) ReconcileRun(ctx context.Context, run *models.AutomaticRun) error {
	if run.Admission != constants.AutomaticRunAdmissionPending {
		return nil
	}
	if run.Configuration.WorkflowID != "" {
		return s.reconcileWorkflow(ctx, run)
	}
	tracked := trackedEventWork(*run) && s.config.BindEventWork != nil
	if tracked {
		if reader, ok := s.config.Chats.(interface {
			ReadSubmission(context.Context, string, string) (*models.Execution, error)
		}); ok {
			chatID := EventRunChatID(*run)
			execution, err := reader.ReadSubmission(ctx, chatID, run.ID)
			if err != nil && !util.HasStatusCode(err, status_error.ChatNotFound) && !util.HasStatusCode(err, status_error.ExecutionNotFound) {
				return err
			}
			if execution != nil {
				if execution.ID != run.ExecutionID || execution.AutomaticRunID != run.ID {
					return status_error.AutomaticTaskServiceInvalid
				}
				state, err := s.config.Chats.ReadInitialExecution(ctx, chatID)
				if err != nil {
					return err
				}
				if state.InitialExecution == nil || state.InitialExecution.ID != run.ExecutionID ||
					state.Chat.ID != chatID || state.Chat.WakerID != run.WakerID {
					return status_error.AutomaticTaskServiceInvalid
				}
				return s.acceptReconciledChatRun(ctx, run, state.Chat.ID)
			}
		}
	}
	chatID := candidateChatID(*run)
	state, err := s.config.Chats.ReadInitialExecution(ctx, chatID)
	if util.HasStatusCode(err, status_error.ChatNotFound) {
		if run.Configuration.ChannelID != "" && s.config.Threads != nil && s.config.Teams != nil {
			return s.reconcileTeam(ctx, run)
		}
		return nil
	}
	if err != nil {
		return err
	}
	if tracked && state.InitialExecution == nil {
		// A tracked event can reserve its source before the first input commits.
		return nil
	}
	if state.CreateRequestID != run.ID || state.InitialExecution == nil || state.InitialExecution.ID != run.ExecutionID ||
		state.Chat.ID != chatID || state.Chat.WakerID != run.WakerID || state.Chat.TeamID != run.Configuration.ChannelID {
		return status_error.AutomaticTaskServiceInvalid
	}
	return s.acceptReconciledChatRun(ctx, run, state.Chat.ID)
}

func (s *Service) acceptReconciledChatRun(ctx context.Context, run *models.AutomaticRun, chatID string) error {
	run.ChatID = chatID
	run.Admission = constants.AutomaticRunAdmissionAccepted
	run.UpdatedAt = s.config.Now().UnixMilli()
	release, err := chatstorage.AcquireReferences(s.config.ManagedFilesDirectory, run.ChatID)
	if err != nil {
		return err
	}
	defer release()
	return s.config.Tasks.UpdateRunAdmission(ctx, *run)
}

func (s *Service) failAdmission(ctx context.Context, run *models.AutomaticRun, cause error) error {
	run.Admission = constants.AutomaticRunAdmissionFailed
	run.ErrorCode = util.ErrorCode(cause, status_error.AutomaticTaskServiceInvalid.Key())
	run.ChatID = ""
	run.ExecutionID = ""
	run.UpdatedAt = s.config.Now().UnixMilli()
	if err := s.config.Tasks.UpdateRunAdmission(ctx, *run); err != nil {
		return err
	}
	if err := s.config.Tasks.ReleaseRun(ctx, run.TaskID, run.ID); err != nil {
		return err
	}
	return cause
}

func (s *Service) interrupt(ctx context.Context, run models.AutomaticRun) error {
	run.ChatID = ""
	run.ExecutionID = ""
	return s.commitInterruptedRun(ctx, run, status_error.AutomaticTaskAdmissionRevoked.Key())
}

// commitInterruptedRun 原子提交中断原因并释放同一机会的运行槽，保留可用于对账的已有身份。
func (s *Service) commitInterruptedRun(ctx context.Context, run models.AutomaticRun, code string) error {
	run.Admission = constants.AutomaticRunAdmissionInterrupted
	run.ErrorCode = code
	run.UpdatedAt = s.config.Now().UnixMilli()
	return s.config.Transactions.Transaction(ctx, func(tx context.Context) error {
		if err := s.config.Tasks.UpdateRunAdmission(tx, run); err != nil {
			return err
		}
		return s.config.Tasks.ReleaseRun(tx, run.TaskID, run.ID)
	})
}

func (s *Service) rateAllowed(taskID string, now time.Time) bool {
	values := s.rates[taskID]
	first := 0
	for first < len(values) && !values[first].After(now.Add(-time.Minute)) {
		first++
	}
	s.rates[taskID] = values[first:]
	return len(s.rates[taskID]) < constants.AutomaticTaskAPIRequestsPerMinute
}

// freezeTeamRunActor 保存实际执行伙伴的选项，规则上的成员覆盖不进入运行快照。
func (s *Service) freezeTeamRunActor(ctx context.Context, run *models.AutomaticRun) error {
	worker, err := s.resolveTeamWorker(ctx, run.Configuration, false)
	if err != nil {
		return err
	}
	run.WakerID = worker.WakerID
	run.Configuration.RuntimeID, run.Configuration.AccountID, run.Configuration.Model = worker.RuntimeID, worker.AccountID, worker.Model
	run.Configuration.Reasoning, run.Configuration.Fast, run.Configuration.PermissionLevel = worker.Reasoning, worker.Fast, worker.PermissionLevel
	run.Configuration.MemberConfigs = nil
	return nil
}

func (s *Service) validateTeamRunActor(ctx context.Context, teamID, wakerID string) error {
	if s.config.Channels == nil {
		return status_error.ChannelLeadInvalid
	}
	team, err := s.config.Channels.Get(ctx, teamID)
	if err != nil {
		return err
	}
	if team.AuthorizesWorkActor(wakerID, nil) {
		return nil
	}
	members, err := s.config.Channels.ListMembers(ctx, teamID)
	if err != nil {
		return err
	}
	if !team.AuthorizesWorkActor(wakerID, members) {
		return status_error.ChannelLeadInvalid
	}
	return nil
}

// teamRunAdmission 仅在持久接纳时占用团队锁，原生准备由执行模块管理。
func (s *Service) teamRunAdmission(teamID, wakerID string, boundary execution.AdmissionBoundary) execution.AdmissionBoundary {
	return func(ctx context.Context, commit func(context.Context) error) error {
		locked, release, err := teamwork.Acquire(ctx, teamID)
		if err != nil {
			return err
		}
		defer release()
		if err := s.validateTeamRunActor(locked, teamID, wakerID); err != nil {
			return err
		}
		return boundary.Commit(locked, commit)
	}
}

// reconcileTeam 通过原机会寻找团队首发，发布补偿由团队服务核验原 Chat 收据后完成。
func (s *Service) reconcileTeam(ctx context.Context, run *models.AutomaticRun) error {
	thread, exists, err := s.config.Threads.GetByClientRequestID(ctx, run.Configuration.ChannelID, run.ID)
	if err != nil || !exists {
		return err
	}
	if thread.AutomaticRunID != run.ID {
		return status_error.AutomaticTaskServiceInvalid
	}
	if thread.ReadyAt == nil {
		thread, err = s.config.Teams.ReconcileThreadPublication(ctx, thread.ID)
		if err != nil {
			return err
		}
	}
	state, err := s.config.Chats.ReadInitialExecution(ctx, thread.LeadChatID)
	if err != nil {
		return err
	}
	if state.InitialExecution == nil || state.InitialExecution.ID != run.ExecutionID ||
		state.InitialExecution.AutomaticRunID != run.ID {
		return status_error.AutomaticTaskServiceInvalid
	}
	run.ThreadID = thread.ID
	run.ChatID = thread.LeadChatID
	run.WakerID = state.Chat.WakerID
	run.Admission = constants.AutomaticRunAdmissionAccepted
	run.UpdatedAt = s.config.Now().UnixMilli()
	release, err := chatstorage.AcquireReferences(s.config.ManagedFilesDirectory, run.ChatID)
	if err != nil {
		return err
	}
	defer release()
	return s.config.Tasks.UpdateRunAdmission(ctx, *run)
}

// reconcilePendingTeamRuns 在原调度扫描中对账未完成发布的已派发团队机会。
func (s *Service) reconcilePendingTeamRuns(ctx context.Context) {
	for runID := range s.pendingTeamRuns {
		if ctx.Err() != nil {
			return
		}
		run, err := s.config.Tasks.GetRun(ctx, runID)
		if util.HasStatusCode(err, status_error.AutomaticRunNotFound) {
			delete(s.pendingTeamRuns, runID)
			continue
		}
		if err == nil {
			err = s.ReconcileRun(ctx, &run)
		}
		if err == nil && run.Admission == constants.AutomaticRunAdmissionAccepted {
			err = s.releaseFinishedSlot(ctx, run)
		}
		if err != nil {
			logx.Warnf("reconcile pending automatic team run failed: run_id=%s error_code=%s", runID, util.ErrorCode(err, status_error.AutomaticTaskServiceInvalid.Key()))
		} else if run.Admission != constants.AutomaticRunAdmissionPending {
			delete(s.pendingTeamRuns, runID)
		}
	}
}

// teamRunView 保留团队全部成员的忙碌、审批和验收状态，负责人结束规划不代表运行完成。
func (s *Service) teamRunView(ctx context.Context, view RunView, states map[string]chat.InitialExecutionState) (RunView, error) {
	locked, release, lockErr := teamwork.Acquire(ctx, view.Configuration.ChannelID)
	if lockErr != nil {
		return view, lockErr
	}
	ctx = locked
	defer release()
	// 等待锁期间另一条查询可能已经封闭该运行，必须优先使用已保存结果。
	stored, err := s.config.Tasks.GetRun(ctx, view.ID)
	if err != nil {
		return view, err
	}
	if stored.FinalState != constants.AutomaticRunStateUnspecified {
		view.State, view.CompletedAt = stored.FinalState, stored.FinalCompletedAt
		return view, nil
	}
	members, err := s.config.Threads.ListMembers(ctx, view.ThreadID)
	if err != nil {
		return view, err
	}
	waiting := constants.AutomaticRunStateUnspecified
	for _, member := range members {
		state, err := s.ReadExecutionSnapshot(ctx, member.ChatID, states)
		if err != nil {
			return view, err
		}
		if state.Chat.ActiveExecutionID != "" {
			if state.Chat.WaitingApproval {
				waiting = constants.AutomaticRunStateWaitingApproval
			} else if state.Chat.WaitingElicitation && waiting == constants.AutomaticRunStateUnspecified {
				waiting = constants.AutomaticRunStateWaitingInput
			}
		}
		if state.InitialExecution != nil && state.InitialExecution.CompletedAt != nil && (view.CompletedAt == nil || *state.InitialExecution.CompletedAt > *view.CompletedAt) {
			view.CompletedAt = state.InitialExecution.CompletedAt
		}
		if state.Chat.ActiveExecutionID == "" && view.CompletedAt != nil && state.Chat.UpdatedAt > *view.CompletedAt {
			completedAt := state.Chat.UpdatedAt
			view.CompletedAt = &completedAt
		}
	}
	tasks, err := s.config.TeamTasks.ListByThread(ctx, view.ThreadID)
	if err != nil {
		return view, err
	}
	failed := false
	cancelled := false
	for _, task := range tasks {
		if task.FinishedAt != nil && (view.CompletedAt == nil || *task.FinishedAt > *view.CompletedAt) {
			view.CompletedAt = task.FinishedAt
		}
		if task.Status == constants.ChannelTaskStatusInReview && waiting == constants.AutomaticRunStateUnspecified {
			waiting = constants.AutomaticRunStateWaitingInput
		}
		if task.Status == constants.ChannelTaskStatusFailed {
			failed = true
		}
		if task.Status == constants.ChannelTaskStatusCancelled {
			cancelled = true
		}
	}
	active, err := s.config.Threads.CountActiveWork(ctx, view.ThreadID)
	if err != nil {
		return view, err
	}
	// 成员结束与负责人汇总之间仍有待交付通知，不能提前释放该次运行槽。
	summarizing, err := s.config.TeamTasks.HasLeadProcessingNotifications(ctx, view.ThreadID, "")
	if err != nil {
		return view, err
	}
	if waiting != constants.AutomaticRunStateUnspecified {
		view.State = waiting
		view.CompletedAt = nil
	} else if active > 0 || summarizing {
		view.State = constants.AutomaticRunStateRunning
		view.CompletedAt = nil
	} else if failed {
		view.State = constants.AutomaticRunStateFailed
	} else if cancelled && view.State != constants.AutomaticRunStateFailed {
		view.State = constants.AutomaticRunStateCanceled
	}
	if !Unfinished(view.State) {
		if err := s.config.Tasks.CloseTeamRun(ctx, view.ID, view.State, view.CompletedAt); err != nil {
			return view, err
		}
	}
	return view, nil
}

// FreezeTeamRun 在内核接纳新的手动工作之前封闭已经整体结束的团队自动运行。
// 调用方持有团队保护；本方法不获取调度全局 gate，避免与自动首发形成锁环。
func (s *Service) FreezeTeamRun(ctx context.Context, threadID string) error {
	run, exists, err := s.config.Tasks.FindOpenTeamRun(ctx, threadID)
	if err != nil || !exists {
		return err
	}
	view, err := s.ReadRun(ctx, run)
	if err != nil {
		return err
	}
	if !Unfinished(view.State) {
		return s.config.Tasks.ReleaseRun(ctx, run.TaskID, run.ID)
	}
	return nil
}

func candidateWorkflowRunID(run models.AutomaticRun) string {
	return requestidempotency.Identity{ID: run.ID}.ResourceID("workflow-run", run.Configuration.WorkflowID)
}

func (s *Service) startWorkflow(ctx context.Context, run *models.AutomaticRun) error {
	command := workflow.StartRunCommand{
		AutomaticRunID: run.ID, DefinitionID: run.Configuration.WorkflowID, RequestID: run.ID,
		RevisionID: run.Configuration.WorkflowRevisionID, Args: run.WorkflowResolvedArgs,
		Defaults: workflowDefaults(run.Configuration), TriggerSource: string(run.Source),
		InputFileOwnerKeyID: invocationOwner(run.IntegrationInvocation), InputFileTaskID: run.TaskID,
		ConclusionRecipient: scheduledWorkflowReportRecipient(*run), LimitWorkerPermissions: run.WorkflowPermissionsLimited,
	}
	if command.ConclusionRecipient != nil {
		command.ConclusionPolicy = run.Configuration.ReportPolicy
	}
	accepted, err := s.config.Workflows.StartRun(ctx, command)
	if err != nil {
		return err
	}
	run.WorkflowRunID = accepted.ID
	run.ExecutionID = ""
	run.Admission = constants.AutomaticRunAdmissionAccepted
	run.UpdatedAt = s.config.Now().UnixMilli()
	return s.config.Tasks.UpdateRunAdmission(context.WithoutCancel(ctx), *run)
}

func (s *Service) reconcileWorkflow(ctx context.Context, run *models.AutomaticRun) error {
	if s.config.Workflows == nil {
		return status_error.WorkflowCapabilityUnsupported
	}
	value, err := s.config.WorkflowRuns.GetRun(ctx, candidateWorkflowRunID(*run))
	if util.HasStatusCode(err, status_error.WorkflowNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if value.DefinitionID != run.Configuration.WorkflowID || value.RevisionID != run.Configuration.WorkflowRevisionID {
		return status_error.AutomaticTaskServiceInvalid
	}
	run.WorkflowRunID = value.ID
	run.ExecutionID = ""
	run.Admission = constants.AutomaticRunAdmissionAccepted
	run.UpdatedAt = s.config.Now().UnixMilli()
	return s.config.Tasks.UpdateRunAdmission(ctx, *run)
}

func (s *Service) workflowRunView(ctx context.Context, run models.AutomaticRun) (RunView, error) {
	view := RunView{AutomaticRun: run}
	value, err := s.config.WorkflowRuns.GetRun(ctx, run.WorkflowRunID)
	if util.HasStatusCode(err, status_error.WorkflowNotFound) {
		view.State = constants.AutomaticRunStateInterrupted
		view.ErrorCode = status_error.WorkflowNotFound.Key()
		return view, nil
	}
	if err != nil {
		return view, err
	}
	view.CompletedAt = value.CompletedAt
	if value.Failure != nil {
		if data, ok := value.Failure.Data.(map[string]any); ok {
			view.ErrorCode, _ = data["code"].(string)
			view.ErrorParams, _ = data["params"].(map[string]interface{})
			view.ErrorMessage, _ = data["message"].(string)
			source, _ := data["messageSource"].(string)
			view.ErrorMessageSource = constants.ErrorMessageSource(source)
		}
	}
	switch value.Status {
	case constants.WorkflowRunStatusQueued:
		view.State = constants.AutomaticRunStatePending
	case constants.WorkflowRunStatusRunning, constants.WorkflowRunStatusCancelling, constants.WorkflowRunStatusRecovering:
		view.State = constants.AutomaticRunStateRunning
	case constants.WorkflowRunStatusWaiting:
		operation, err := s.waitingForOperation(ctx, value.ID)
		if err != nil {
			return view, err
		}
		view.State = constants.AutomaticRunStateWaitingInput
		if operation {
			view.State = constants.AutomaticRunStateWaitingApproval
		}
	case constants.WorkflowRunStatusSucceeded:
		view.State = constants.AutomaticRunStateCompleted
	case constants.WorkflowRunStatusFailed:
		view.State = constants.AutomaticRunStateFailed
	case constants.WorkflowRunStatusCancelled:
		view.State = constants.AutomaticRunStateCanceled
	default:
		return view, status_error.AutomaticTaskServiceInvalid
	}
	return view, nil
}

// RunView 组合不可变机会记录与独立执行或团队整体运行的展示状态。
type RunView struct {
	// ErrorMessage 是既有执行或工作流事实中的公开原因。
	ErrorMessage string `json:"errorMessage,omitempty"`
	// ErrorMessageSource 是公开原因或应用本地化的来源标记。
	ErrorMessageSource constants.ErrorMessageSource `json:"errorMessageSource,omitempty"`
	// ErrorParams 是同一失败事实的安全模板参数。
	ErrorParams map[string]interface{} `json:"errorParams,omitempty"`
	// AutomaticRun 是该机会的持久身份、来源与冻结配置。
	models.AutomaticRun
	// State 是首次独立执行或团队整体运行的状态，结束后的手动续聊不改变它。
	State constants.AutomaticRunState `json:"state"`
	// CompletedAt 是首次独立执行或团队整体运行结束的 Unix 毫秒时间。
	CompletedAt *int64 `json:"completedAt"`
}

// ReadExecutionSnapshot 在一次查询内共享权威日志读取，避免负责人和成员提醒重复重放同一 Chat。
func (s *Service) ReadExecutionSnapshot(ctx context.Context, chatID string, states map[string]chat.InitialExecutionState) (chat.InitialExecutionState, error) {
	if state, exists := states[chatID]; exists {
		return state, nil
	}
	state, err := s.config.Chats.ReadInitialExecution(ctx, chatID)
	if err == nil {
		states[chatID] = state
	}
	return state, err
}

// ReadRun 从持久机会与首次执行事实派生运行状态，后续手动续聊不改写结果。
func (s *Service) ReadRun(ctx context.Context, run models.AutomaticRun) (RunView, error) {
	return s.ReadRunWithSnapshots(ctx, run, map[string]chat.InitialExecutionState{})
}

// unavailableAutomaticSource 区分独立 Chat 无法读取和共享存储故障。
func unavailableAutomaticSource(err error) bool {
	var failure *chatstorage.LogReadError
	if errors.As(err, &failure) {
		return failure.ChatID != ""
	}
	return util.HasStatusCode(err, status_error.ChatLogCorrupted)
}

// ReadRunWithSnapshots 在一次查询内复用 Chat 快照并投影独立执行、团队和工作流状态。
func (s *Service) ReadRunWithSnapshots(ctx context.Context, run models.AutomaticRun, states map[string]chat.InitialExecutionState) (RunView, error) {
	view := RunView{AutomaticRun: run}
	switch run.Admission {
	case constants.AutomaticRunAdmissionPending:
		view.State = constants.AutomaticRunStatePending
	case constants.AutomaticRunAdmissionInterrupted:
		view.State = constants.AutomaticRunStateInterrupted
	case constants.AutomaticRunAdmissionSkipped:
		view.State = constants.AutomaticRunStateSkipped
	case constants.AutomaticRunAdmissionFailed:
		view.State = constants.AutomaticRunStateFailed
	case constants.AutomaticRunAdmissionAccepted:
		if run.WorkflowRunID != "" {
			return s.workflowRunView(ctx, run)
		}
		state, err := s.ReadExecutionSnapshot(ctx, run.ChatID, states)
		if err != nil {
			// 来源缺失或隔离时，保留确认过的接纳身份，展示对应的不可用原因。
			if util.HasStatusCode(err, status_error.ChatNotFound) || unavailableAutomaticSource(err) {
				view.State = constants.AutomaticRunStateInterrupted
				view.ErrorCode = util.ErrorCode(err, status_error.AutomaticTaskServiceInvalid.Key())
				if run.ThreadID != "" && run.FinalState != constants.AutomaticRunStateUnspecified {
					view.State, view.CompletedAt, view.ErrorCode = run.FinalState, run.FinalCompletedAt, run.ErrorCode
				}
				return view, nil
			}
			return view, err
		}
		initial := state.InitialExecution
		if initial == nil || initial.ID != run.ExecutionID {
			return view, status_error.AutomaticTaskServiceInvalid
		}
		view.State = constants.AutomaticRunState(initial.Status)
		view.CompletedAt = initial.CompletedAt
		view.ErrorCode = initial.ErrorCode
		view.ErrorMessage = initial.ErrorMessage
		view.ErrorParams = initial.ErrorParams
		view.ErrorMessageSource = initial.ErrorMessageSource
		if state.Chat.ActiveExecutionID == run.ExecutionID {
			if state.Chat.WaitingApproval {
				view.State = constants.AutomaticRunStateWaitingApproval
			} else if state.Chat.WaitingElicitation {
				view.State = constants.AutomaticRunStateWaitingInput
			}
		}
	default:
		return view, status_error.AutomaticTaskServiceInvalid
	}
	if run.ThreadID != "" && run.FinalState != constants.AutomaticRunStateUnspecified {
		view.State = run.FinalState
		view.CompletedAt = run.FinalCompletedAt
		return view, nil
	}
	if run.ThreadID != "" && view.State != constants.AutomaticRunStateInterrupted {
		return s.teamRunView(ctx, view, states)
	}
	return view, nil
}

// Unfinished 判断机会是否仍占用运行槽，包括业务输入、工具审批和待对账状态。
func Unfinished(state constants.AutomaticRunState) bool {
	return state == constants.AutomaticRunStatePending || state == constants.AutomaticRunStateRunning || state == constants.AutomaticRunStateWaitingApproval || state == constants.AutomaticRunStateWaitingInput
}

func (s *Service) refreshSlot(ctx context.Context, task models.AutomaticTask) error {
	if task.ActiveRunID == "" {
		return nil
	}
	run, err := s.config.Tasks.GetRun(ctx, task.ActiveRunID)
	if err != nil {
		return err
	}
	if err := s.ReconcileRun(ctx, &run); err != nil {
		return err
	}
	return s.releaseFinishedSlot(ctx, run)
}

// releaseFinishedSlot 检查已对账运行的整体状态，并释放仍由它占用的运行槽。
func (s *Service) releaseFinishedSlot(ctx context.Context, run models.AutomaticRun) error {
	view, err := s.ReadRun(ctx, run)
	if err != nil {
		return err
	}
	// 来源日志无法读取时，仍占用执行注册表的原运行继续保留运行槽。
	unreadable := view.State == constants.AutomaticRunStateInterrupted &&
		(view.ErrorCode == status_error.ChatLogCorrupted.Key() || view.ErrorCode == status_error.ChatLogError.Key())
	if Unfinished(view.State) || (unreadable && !s.executionReleased(run)) {
		return nil
	}
	return s.config.Tasks.ReleaseRun(ctx, run.TaskID, run.ID)
}

func (s *Service) executionReleased(run models.AutomaticRun) bool {
	return s.config.ExecutionReleased == nil || s.config.ExecutionReleased(run)
}

// waitingForOperation 综合宿主操作许可与 Worker 的真实授权状态。
func (s *Service) waitingForOperation(ctx context.Context, runID string) (bool, error) {
	operations, err := s.config.WorkflowRuns.ListOperations(ctx, runID)
	if err != nil {
		return false, err
	}
	for _, operation := range operations {
		if operation.Status == constants.WorkflowStepStatusWaiting {
			return true, nil
		}
	}
	workers, err := s.config.WorkflowRuns.ListActiveWorkers(ctx, runID)
	if err != nil {
		return false, err
	}
	for _, worker := range workers {
		summary, err := s.config.Chats.GetChatSummary(ctx, worker.ChatID)
		if err != nil {
			return false, err
		}
		if summary.Chat.ActiveExecutionID == worker.ExecutionID && len(summary.Chat.PendingApprovals) > 0 {
			return true, nil
		}
	}
	return false, nil
}

// IntegrationTask 只为完成集成 Key 认证的入口读取可发布任务；不代替任何凭据验证。
func (s *Service) IntegrationTask(ctx context.Context, id string, invoke bool) (models.AutomaticTask, error) {
	ctx, release := s.AcquireMutation(ctx)
	defer release()
	task, err := s.config.Tasks.Get(ctx, id)
	if err != nil || task.Trigger != constants.AutomaticTaskTriggerAPI || task.Deleting || s.sealedWakers[task.WakerID] || (invoke && !task.Enabled) {
		return models.AutomaticTask{}, status_error.AutomaticTaskNotFound
	}
	return task, nil
}

func invocationOwner(invocation *models.IntegrationInvocation) string {
	if invocation == nil {
		return ""
	}
	return invocation.Identity.KeyID
}
