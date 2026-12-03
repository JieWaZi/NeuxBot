package workflow

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	workflowstate "github.com/JieWaZi/NeuxBot/server/internal/workflow/state"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
)

func (s *Service) drainConclusions(ctx context.Context, after string) string {
	const batch = 16
	runs, err := s.runs.ListPendingConclusions(ctx, after, batch)
	if err != nil && ctx.Err() == nil {
		logx.Errorf("load pending workflow conclusions: error=%v", err)
	}
	for _, run := range runs {
		if ctx.Err() != nil {
			return ""
		}
		err := s.deliverConclusion(ctx, run.ID, false)
		if err != nil && ctx.Err() == nil && !util.HasStatusCode(err, status_error.WorkflowStateConflict) {
			logx.Warnf("publish workflow conclusion: run_id=%s error=%v", run.ID, err)
		}
	}
	if len(runs) == batch {
		return runs[len(runs)-1].ID
	}
	return ""
}

// RetryConclusion 补交已结算的整图结论，仍使用原运行和接纳时的地址。
func (s *Service) RetryConclusion(ctx context.Context, runID string) error {
	return s.deliverConclusion(ctx, runID, true)
}

func (s *Service) deliverConclusion(ctx context.Context, runID string, retry bool) error {
	_, err, _ := s.chatDeliveries.Do("conclusion:"+runID, func() (any, error) {
		run, err := s.runs.GetRun(ctx, runID)
		if err != nil {
			return nil, err
		}
		if !run.ConclusionRequested || !workflowstate.TerminalRun(run.Status) {
			return nil, status_error.WorkflowStateConflict
		}
		if run.ConclusionFinishedAt != nil && (!retry || run.ConclusionDeliveryError == "") {
			return nil, nil
		}
		return nil, s.publishConclusion(ctx, run)
	})
	return err
}

func (s *Service) publishConclusion(ctx context.Context, run models.WorkflowRun) error {
	finish := func(ctx context.Context, err error) error {
		code := ""
		switch {
		case util.HasStatusCode(err, status_error.ChatNotFound), util.HasStatusCode(err, status_error.ChatMessageNotFound),
			util.HasStatusCode(err, status_error.ExecutionNotFound), util.HasStatusCode(err, status_error.WakerNotFound),
			util.HasStatusCode(err, status_error.ChannelNotFound), util.HasStatusCode(err, status_error.ChatReplyTargetUnavailable),
			util.HasStatusCode(err, status_error.AgentOperationForbidden):
			code = util.ErrorCode(err, status_error.ChatNotFound.Key())
		case err != nil:
			return err
		}
		return s.transactions.Transaction(ctx, func(ctx context.Context) error {
			if err := s.runs.FinishConclusion(ctx, run.ID, code, time.Now().UnixMilli()); err != nil {
				return err
			}
			_, err := s.store.AppendEvent(ctx, models.WorkflowEvent{StreamID: run.ID, EventID: util.New(), Type: constants.WorkflowRunChangedEvent, EntityID: run.ID,
				Payload: map[string]any{"runId": run.ID, "status": run.Status, "version": run.Version}})
			return err
		})
	}
	content := workflowConclusion(run)
	mainDestination := run.ConclusionMainID != "" || run.ConclusionRecipient != nil
	if mainDestination && run.Status == constants.WorkflowRunStatusSucceeded {
		staged, err := s.stagedMainOutput(ctx, run.ID)
		if err != nil {
			return err
		}
		if staged != "" {
			content = staged
		}
		if staged == "" && run.ConclusionRecipient != nil {
			report, textResult := run.Result.(string)
			trimmed := strings.TrimSpace(report)
			switch {
			case run.StructuredConclusion && workflowConfirmsNoChanges(run.Result),
				!run.StructuredConclusion && textResult && trimmed == constants.AutomaticReportNoChanges:
				if run.ConclusionPolicy != constants.AutomaticReportPolicyAlways {
					return finish(ctx, nil)
				}
				content = "本次没有需要汇报的变化。"
			case run.Result == nil || textResult && trimmed == "":
				if run.ConclusionPolicy != constants.AutomaticReportPolicyAlways {
					return finish(ctx, nil)
				}
				// 有成功状态即可定期回报。无输出无法证明本次检查没有变化。
				content = workflowConclusion(models.WorkflowRun{SourceName: run.SourceName, Context: run.Context, Status: run.Status})
			case textResult:
				value := []rune(report)
				content = report
				if len(value) > 2000 {
					content = strings.TrimRight(string(value[:2000]), " \n") + "…"
				}
			}
		}
	}
	if mainDestination {
		if s.publishMainConclusion == nil {
			return status_error.WorkflowCapabilityUnsupported
		}
		return s.transactions.Transaction(ctx, func(ctx context.Context) error {
			return finish(ctx, s.publishMainConclusion(ctx, run, content))
		})
	}
	if s.chats == nil {
		return status_error.WorkflowCapabilityUnsupported
	}
	if run.ChatSummaryFinishedAt != nil {
		return finish(ctx, nil)
	}
	actual, err := s.chats.ReadExecution(ctx, run.SourceChatID, run.SourceExecutionID)
	if err != nil {
		return finish(ctx, err)
	}
	if actual.CompletedAt == nil {
		return status_error.WorkflowStateConflict
	}
	return finish(ctx, s.chats.PublishExecutionDelivery(ctx, chat.ExecutionDelivery{
		ChatID: run.SourceChatID, ExecutionID: run.SourceExecutionID, SourceID: run.ID,
		Summary: content, SummaryFallback: true,
	}))
}

func (s *Service) mainOutputCall(ctx context.Context, run models.WorkflowRun, effect models.WorkflowEffect, call models.WorkflowActionCall) (any, error) {
	input, _ := call.Input.(map[string]any)
	mode, _ := input["mode"].(string)
	content, _ := input["content"].(string)
	content = strings.TrimSpace(content)
	if len(input) != 2 || content == "" || (mode != constants.WorkflowMainOutputStep && mode != constants.WorkflowMainOutputConclusion) {
		return nil, status_error.WorkflowEffectFailed.WithField("code", "TOOL_FAILED").WithField("field", "input")
	}
	if workflowstate.TerminalRun(run.Status) || run.Status == constants.WorkflowRunStatusCancelling {
		return nil, status_error.WorkflowCancelled
	}
	if !run.ConclusionRequested || (run.ConclusionMainID == "" && run.ConclusionRecipient == nil) {
		return map[string]any{"status": "no_destination"}, nil
	}
	if mode == constants.WorkflowMainOutputConclusion {
		// 当前调用的持久参数和成功回执已足够恢复整图投递。
		return map[string]any{"status": "staged"}, nil
	}
	if s.publishMainStep == nil || effect.InstanceID == "" {
		return nil, status_error.WorkflowCapabilityUnsupported
	}
	stepKey := workflowstate.Digest([]string{effect.InstanceID, call.CallID})
	if err := s.publishMainStep(ctx, run, stepKey, content); err != nil {
		return nil, err
	}
	return map[string]any{"status": "sent"}, nil
}

func (s *Service) stagedMainOutput(ctx context.Context, runID string) (string, error) {
	calls, err := s.runs.ListMainOutputCalls(ctx, runID)
	if err != nil {
		return "", err
	}
	seen := make(map[string]bool, len(calls))
	var parts []string
	for _, call := range calls {
		input, _ := call.Input.(map[string]any)
		if input["mode"] != constants.WorkflowMainOutputConclusion {
			continue
		}
		text, _ := input["content"].(string)
		text = strings.TrimSpace(text)
		if text != "" && !seen[text] {
			parts = append(parts, text)
			seen[text] = true
		}
	}
	return strings.Join(parts, "\n\n"), nil
}

// workflowConfirmsNoChanges 读取已成功结算的工作流返回的专用报告结果。
func workflowConfirmsNoChanges(result any) bool {
	output, _ := result.(map[string]any)
	report, _ := output["automaticReport"].(map[string]any)
	return len(output) == 1 && len(report) == 1 && report["outcome"] == constants.AutomaticReportOutcomeNoChanges
}

func workflowConclusion(run models.WorkflowRun) string {
	name := run.SourceName
	if name == "" {
		name, _ = run.Context["workflowName"].(string)
	}
	status := "运行已完成"
	detail := run.Result
	switch run.Status {
	case constants.WorkflowRunStatusFailed:
		status = "运行失败"
		detail = run.Failure
	case constants.WorkflowRunStatusCancelled:
		status = "运行已停止"
		detail = run.Failure
	}
	content := fmt.Sprintf("工作流「%s」%s。", name, status)
	if detail == nil {
		return content
	}
	encoded, err := json.MarshalIndent(detail, "", "  ")
	if err != nil {
		return content
	}
	value := []rune(string(encoded))
	if len(value) > 2000 {
		return content + "\n\n~~~text\n" + strings.TrimRight(string(value[:2000]), " \n") + "…\n~~~"
	}
	return content + "\n\n~~~json\n" + string(encoded) + "\n~~~"
}
