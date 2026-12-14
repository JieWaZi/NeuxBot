package mainconversation

import (
	"cmp"
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// DefaultWorkScope identifies a subject's ordinary, persistent conversation with its current partner.
const DefaultWorkScope = models.MainConversationDefaultScope

// legacyRouterClarificationLimit 限制历史澄清记录的逐轮回溯次数。
const legacyRouterClarificationLimit = 8

// RoutedWorkScopeKey 为独立交办生成专属工作 Chat 的范围标识。
func RoutedWorkScopeKey(publicMessageID, scope string) string {
	return models.MainConversationRoutedScopePrefix + publicMessageID + ":" + scope
}

// RoutedWorkTicketID 从已核对的专属来源范围恢复原工单身份。
func RoutedWorkTicketID(scope string) string {
	value, routed := strings.CutPrefix(scope, models.MainConversationRoutedScopePrefix)
	if ticketID, _, hasScope := strings.Cut(value, ":"); routed && hasScope {
		return ticketID
	}
	return ""
}

// ReadRoutedPublication 在恢复路由前核对该输入是否已有直答回执。
func (s *Service) ReadRoutedPublication(ctx context.Context, input models.MainConversationInput) (bool, error) {
	message, err := s.Message(ctx, input.ConversationID, input.PublicMessageID)
	if util.HasStatusCode(err, status_error.ChatMessageNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	newDigest := RoutedInputDigest(input.PublicMessageID, input.InputDigest, input.PublicReplyID, false)
	continuedDigest := RoutedInputDigest(input.PublicMessageID, input.InputDigest, input.PublicReplyID, true)
	if message.DefaultConversation != input.DefaultConversation || message.SourceChatID != "" || message.Content != input.PublicContent || (message.InputDigest != newDigest && message.InputDigest != continuedDigest) {
		return false, status_error.CreateRequestConflict
	}
	return true, nil
}

// ValidateRouterActor 核对原会话和执行伙伴仍然匹配，供原生输入提交边界复核。
func (s *Service) ValidateRouterActor(ctx context.Context, conv models.MainConversation, actor string) error {
	return s.tx.Transaction(ctx, func(tx context.Context) error {
		return s.checkRouterActor(tx, conv, actor)
	})
}

func (s *Service) checkRouterActor(ctx context.Context, conv models.MainConversation, actor string) error {
	currentActor, err := s.subjectActor(ctx, conv.SubjectType, conv.SubjectID)
	if err != nil {
		return err
	}
	if currentActor != actor {
		return status_error.ChatReplyTargetUnavailable
	}
	current, err := s.store.Get(ctx, conv.ID)
	if err != nil {
		return err
	}
	if current.SubjectType != conv.SubjectType || current.SubjectID != conv.SubjectID {
		return status_error.ChatReplyTargetUnavailable
	}
	return nil
}

// ProcessRoutedInput 处理一条已接纳输入，提交直接答复或交给新工作来源。
func (s *Service) ProcessRoutedInput(ctx context.Context, projects controllers.ProjectController, conv models.MainConversation, input models.MainConversationInput,
	model ProjectRoutingModel, freeze func(ctx context.Context, actor, projectID, workingDirectory string) (models.MainConversationRoutedSource, error),
	readDefault func(context.Context, string) (models.Chat, error),
	renewDefault func(context.Context, models.MainConversationWork) (string, error),
	promote func(context.Context, models.MainConversationInput) error,
) error {
	actor := input.RouterWakerID
	if err := s.ValidateRouterActor(ctx, conv, actor); err != nil {
		return err
	}
	var quote models.MainConversationMessage
	var err error
	if input.PublicReplyID != "" {
		quote, err = s.Message(ctx, conv.ID, input.PublicReplyID)
		if util.HasStatusCode(err, status_error.ChatMessageNotFound) || (err == nil && (quote.SourceChatID != "" || quote.RemovedAt != 0 || quote.AdmissionPending ||
			(quote.Role == string(constants.MessageRoleUser) && quote.DefaultConversation && !input.DefaultConversation))) {
			return status_error.ChatReplyTargetUnavailable
		}
		if err != nil {
			return err
		}
	}
	history, pending, err := s.RouterContext(ctx, conv.ID, 0, quote, input.DefaultConversation)
	if err != nil {
		return err
	}
	allowContinuation := input.Options.SessionPolicy != constants.RuntimeSessionPolicyNew && input.Options.HistorySourceChatID == ""
	route, err := s.PlanInput(ctx, projects, conv, actor, model, input.Input, input.StartWork, history, quote, pending, allowContinuation, input.DefaultConversation)
	if err != nil {
		return err
	}
	input.InputDigest = RoutedInputDigest(input.PublicMessageID, input.InputDigest, input.PublicReplyID, route.ContinuePrevious)
	if route.ContinuePrevious {
		if pending.Request == "" || pending.QuestionID == "" {
			return status_error.ChatReplyTargetUnavailable
		}
		if !input.DefaultConversation && input.PublicReplyID == "" {
			input.ClarificationQuestionID = pending.QuestionID
		}
		input.Input.ContextInstructions = append(input.Input.ContextInstructions, UnresolvedAssignment(pending.Request))
	}
	admission := UserAdmissionOptions{DefaultConversation: input.DefaultConversation, ClarificationQuestionID: input.ClarificationQuestionID}
	route, err = CompleteRuleRoute(ctx, route, input.Input.SubmissionID, input.PublicContent)
	if err != nil {
		return err
	}
	if route.Message != "" || len(route.AutomaticTaskReceipts) != 0 {
		_, err := s.PublishRoute(ctx, conv, actor, input.Input.SubmissionID, input.PublicReplyID, input.PublicContent, input.InputDigest, input.Input, route, admission)
		return err
	}
	if route.ResumeTicket.ID != "" {
		return s.tx.Transaction(ctx, func(tx context.Context) error {
			if err := s.checkRouterActor(tx, conv, actor); err != nil {
				return err
			}
			work, ticket, err := s.ResumeRoutedWork(tx, conv, route.ResumeTicket.ID, input.DefaultConversation)
			if err != nil {
				return err
			}
			input.WorkChatID, input.TicketReplyID, input.StartWork = work.WorkChatID, ticket.ID, false
			return promote(tx, input)
		})
	}
	source, err := freeze(ctx, actor, route.ProjectID, route.WorkingDirectory)
	if util.HasStatusCode(err, status_error.ProjectNotFound) || util.HasStatusCode(err, status_error.ProjectSourceUnavailable) {
		question := ProjectRoute{Message: ProjectRoutingQuestion(input.Input.Content), Clarification: true}
		_, err := s.PublishRoute(ctx, conv, actor, input.Input.SubmissionID, input.PublicReplyID, input.PublicContent, input.InputDigest, input.Input, question, admission)
		return err
	}
	if err != nil {
		return err
	}
	source.Shared = route.Default
	source.Acknowledgment = route.Acknowledgment
	if !allowContinuation || input.PublicReplyID != "" || route.ContinuePrevious {
		renewDefault = nil
	}
	if err := s.BindRoutedInput(ctx, conv, input, source, projects, readDefault, renewDefault, promote); err != nil {
		if util.HasStatusCode(err, status_error.MainConversationProjectRequired) {
			question := ProjectRoute{Message: ProjectRoutingQuestion(input.Input.Content), Clarification: true}
			_, err := s.PublishRoute(ctx, conv, actor, input.Input.SubmissionID, input.PublicReplyID, input.PublicContent, input.InputDigest, input.Input, question, admission)
			return err
		}
		return err
	}
	return nil
}

// BindRoutedInput 原子绑定已确定的工作范围和队列输入，空闲默认来源可随输入一同接力。
func (s *Service) BindRoutedInput(ctx context.Context, conv models.MainConversation, input models.MainConversationInput,
	source models.MainConversationRoutedSource, projects controllers.ProjectController, readDefault func(context.Context, string) (models.Chat, error),
	renewDefault func(context.Context, models.MainConversationWork) (string, error),
	promote func(context.Context, models.MainConversationInput) error,
) error {
	actor := input.RouterWakerID
	var err error
	var defaultBefore models.MainConversationWork
	var renewalNote string
	if source.Shared {
		defaultBefore, err = s.ReserveUsableDefaultWork(ctx, conv, actor, false, readDefault)
		if err != nil {
			return err
		}
		if renewDefault != nil {
			renewalNote, err = renewDefault(ctx, defaultBefore)
			if err != nil {
				return err
			}
		}
	}
	if conv.SubjectType == "team" {
		locked, release, err := teamwork.Acquire(ctx, conv.SubjectID)
		if err != nil {
			return err
		}
		defer release()
		ctx = locked
	}
	return s.tx.Transaction(ctx, func(tx context.Context) error {
		if err := ValidateRoutedProjectSelection(tx, projects, conv, actor, source.ProjectID); err != nil {
			return err
		}
		work, err := s.ReserveConversationWork(tx, conv, actor, SourceScopeKey(input.PublicMessageID, source.ScopeKey, source.Shared), false)
		if err != nil {
			return err
		}
		if work.ConversationID != conv.ID {
			return status_error.ChatReplyTargetUnavailable
		}
		if renewalNote != "" && work.WorkChatID == defaultBefore.WorkChatID {
			if err := s.store.GuardPartnerQueue(tx, conv.ID, work.WorkChatID); err == nil {
				work, err = s.store.ReplaceDefaultWork(tx, work)
				if err != nil {
					return err
				}
				input.Input.ContextInstructions = append(input.Input.ContextInstructions, workinput.Instruction{Name: "Previous default conversation handoff", Content: renewalNote})
				s.store.PublishPartnerDefaultChanged(tx, conv)
			} else if !util.HasStatusCode(err, status_error.ChatHasActiveExecution) {
				return err
			}
		}
		input.WorkChatID, input.StartWork = work.WorkChatID, !source.Shared
		input.RoutedSource = &source
		return promote(tx, input)
	})
}

// SourceScopeKey distinguishes the persistent Chat from a separately authorized task.
func SourceScopeKey(messageID, frozenScope string, shared bool) string {
	if shared {
		return DefaultWorkScope
	}
	return RoutedWorkScopeKey(messageID, frozenScope)
}

// PlanInput lets the Router answer, clarify, or request work without a language-specific intent gate.
func (s *Service) PlanInput(ctx context.Context, projectsStore controllers.ProjectController, conv models.MainConversation, actor string, model ProjectRoutingModel, input workinput.Input, startWork bool, history []models.MainConversationMessage, quote models.MainConversationMessage, pending PendingRouterClarification, allowContinuation bool, defaultConversation ...bool) (ProjectRoute, error) {
	partner, err := s.wakers.Get(ctx, actor)
	if err != nil {
		return ProjectRoute{}, err
	}
	// 使用当前会话主体的项目选用关系，候选范围与实际接纳使用同一归属。
	var projects []models.Project
	if conv.SubjectType == "team" {
		projects, err = projectsStore.ListTeamSelected(ctx, conv.SubjectID, "", nil, -1, 0)
	} else {
		projects, err = projectsStore.ListSelected(ctx, actor, "", nil, -1, 0)
	}
	if err != nil {
		return ProjectRoute{}, err
	}
	content := input.Content
	if input.AttachmentOnly || input.CodeReferenceOnly {
		content = ""
	}
	workRequested := startWork || HasWorkResources(input)
	var recentWork []routableWork
	if allowContinuation && !workRequested {
		recentWork, err = s.recentRoutableWork(ctx, conv, actor, len(defaultConversation) != 0 && defaultConversation[0])
		if err != nil {
			return ProjectRoute{}, err
		}
	}
	var quoteInput models.MainConversationMessage
	if quote.Role == string(constants.MessageRoleAssistant) && quote.SourceChatID == "" &&
		quote.OriginalWork == nil && quote.ReplyToMessageID != "" {
		original, err := s.Message(ctx, quote.ConversationID, quote.ReplyToMessageID)
		if err != nil && !util.HasStatusCode(err, status_error.ChatMessageNotFound) {
			return ProjectRoute{}, err
		}
		if original.Role == string(constants.MessageRoleUser) && original.SourceChatID == "" &&
			(!original.DefaultConversation || len(defaultConversation) != 0 && defaultConversation[0]) &&
			original.RemovedAt == 0 && !original.AdmissionPending && original.Sequence < quote.Sequence {
			quoteInput = original
		}
	}
	route, err := RouteProject(ctx, model, ProjectRoutingInput{
		Content: content, Partner: partner, Team: conv.SubjectType == "team", History: history, Quote: quote, QuoteInput: quoteInput,
		PreviousRequest: pending.Request, PendingQuestion: pending.Question,
		Projects: projects, WorkRequested: workRequested, RecentWork: recentWork,
	})
	if err != nil || route.ProjectID == "" {
		return route, err
	}
	// 模型判断期间可能取消选用。绑定来源时还需在写入事务内复核。
	if err := ValidateRoutedProjectSelection(ctx, projectsStore, conv, actor, route.ProjectID); util.HasStatusCode(err, status_error.MainConversationProjectRequired) {
		return ProjectRoute{Message: ProjectRoutingQuestion(content), Clarification: true, ContinuePrevious: route.ContinuePrevious}, nil
	} else if err != nil {
		return ProjectRoute{}, err
	}
	return route, nil
}

// ValidateRoutedProjectSelection 验证自动路由选中的项目仍在当前会话主体的选用列表中。
func ValidateRoutedProjectSelection(ctx context.Context, projects controllers.ProjectController, conv models.MainConversation, actor, projectID string) error {
	if projectID == "" {
		return nil
	}
	if projects == nil {
		return status_error.ProjectServiceUnavailable
	}
	var selected []string
	var err error
	if conv.SubjectType == "team" {
		selected, err = projects.TeamSelectedIDs(ctx, conv.SubjectID, []string{projectID})
	} else {
		selected, err = projects.SelectedIDs(ctx, actor, []string{projectID})
	}
	if err != nil {
		return err
	}
	if len(selected) == 0 {
		return status_error.MainConversationProjectRequired
	}
	return nil
}

// PendingRouterClarification 保留待确认的原交办和当前问题。
type PendingRouterClarification struct {
	// Request 是等待确认工作对象或范围的原交办。
	Request string
	// Question 是等待用户回答的最新澄清正文。
	Question string
	// QuestionID 用于把本轮补充关联到实际等待回复的消息。
	QuestionID string
}

// RouterContext 从最后一次交互或显式引用恢复待确认的工作对象或范围。只有本次输入可授予新范围。
func (s *Service) RouterContext(ctx context.Context, conversationID string, before int64, quote models.MainConversationMessage, defaultConversation ...bool) ([]models.MainConversationMessage, PendingRouterClarification, error) {
	var history []models.MainConversationMessage
	var pending PendingRouterClarification
	privateInput := len(defaultConversation) != 0 && defaultConversation[0]
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		pending = PendingRouterClarification{}
		var err error
		history, _, err = s.Messages(tx, conversationID, before, ProjectRoutingHistoryLimit, defaultConversation...)
		if err != nil {
			return err
		}
		for i := len(history) - 1; i >= 0; i-- {
			if history[i].Role == constants.MainConversationContextResetRole {
				history = history[i+1:]
				break
			}
		}
		pending, err = s.pendingRouterClarification(tx, conversationID, before, quote, privateInput)
		return err
	})
	if err != nil {
		return nil, PendingRouterClarification{}, err
	}
	return history, pending, nil
}

// HasPendingRouterClarification 保留范围路由已经发出且尚未作答的澄清。
func (s *Service) HasPendingRouterClarification(ctx context.Context, conversationID string, quote models.MainConversationMessage) (bool, error) {
	var pending PendingRouterClarification
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		var err error
		pending, err = s.pendingRouterClarification(tx, conversationID, 0, quote, false)
		return err
	})
	return pending.QuestionID != "", err
}

func (s *Service) pendingRouterClarification(ctx context.Context, conversationID string, before int64, quote models.MainConversationMessage, privateInput bool) (PendingRouterClarification, error) {
	var candidate models.MainConversationMessage
	var err error
	if quote.ID == "" {
		candidate, err = s.store.LatestRouterExchange(ctx, conversationID, before, privateInput)
	} else {
		candidate, _, err = s.store.FindMessage(ctx, conversationID, quote.ID)
	}
	if err != nil || !isRouterQuestion(candidate) {
		return PendingRouterClarification{}, err
	}
	if quote.ID == "" && before == 0 {
		claimed, err := s.store.HasPromotedRouterReply(ctx, conversationID, candidate.ID, privateInput)
		if claimed || err != nil {
			return PendingRouterClarification{}, err
		}
	}
	original, err := s.routerClarificationInput(ctx, conversationID, candidate, privateInput)
	if err != nil || original.Content == "" {
		return PendingRouterClarification{}, err
	}
	return PendingRouterClarification{Request: original.Content, Question: candidate.Content, QuestionID: candidate.ID}, nil
}

func (s *Service) routerClarificationInput(ctx context.Context, conversationID string, quote models.MainConversationMessage, privateInput bool) (models.MainConversationMessage, error) {
	for depth := 0; depth < legacyRouterClarificationLimit && isRouterQuestion(quote); depth++ {
		original, err := s.Message(ctx, conversationID, quote.ReplyToMessageID)
		if util.HasStatusCode(err, status_error.ChatMessageNotFound) {
			break
		}
		if err != nil {
			return models.MainConversationMessage{}, err
		}
		if !isRouterClarificationInput(original, quote.Sequence, privateInput) {
			break
		}
		if quote.RouterClarificationOriginID == original.ID {
			return original, nil
		}
		if quote.RouterClarificationOriginID != "" {
			origin, err := s.Message(ctx, conversationID, quote.RouterClarificationOriginID)
			if util.HasStatusCode(err, status_error.ChatMessageNotFound) || (err == nil && !isRouterClarificationInput(origin, original.Sequence, privateInput)) {
				break
			}
			return origin, err
		}
		parentID := cmp.Or(original.ClarificationQuestionID, original.ReplyToMessageID)
		if parentID == "" {
			return original, nil
		}
		parent, err := s.Message(ctx, conversationID, parentID)
		if util.HasStatusCode(err, status_error.ChatMessageNotFound) {
			return original, nil
		}
		if err != nil {
			return models.MainConversationMessage{}, err
		}
		if !isRouterQuestion(parent) || parent.Sequence >= original.Sequence {
			return original, nil
		}
		quote = parent
	}
	return models.MainConversationMessage{}, nil
}

func isRouterClarificationInput(message models.MainConversationMessage, before int64, privateInput bool) bool {
	return message.Role == string(constants.MessageRoleUser) && message.RemovedAt == 0 && !message.AdmissionPending &&
		message.Sequence < before && (!message.DefaultConversation || privateInput) &&
		(message.SourceChatID == "" || (!message.DefaultConversation && message.SourceExecutionID != ""))
}

func isRouterQuestion(message models.MainConversationMessage) bool {
	return message.SourceChatID == "" && message.IsReadablePublication() && message.ReplyToMessageID != "" &&
		message.ID == routerReplyID(message.ReplyToMessageID, true)
}

func routerReplyID(userMessageID string, clarification bool) string {
	kind := "answer"
	if clarification {
		kind = "clarification"
	}
	return (requestidempotency.Identity{ID: userMessageID}).ResourceID("main-conversation-router-reply", kind)
}

// PublishDispatchScopeQuestion 就原公开输入向用户询问可用的项目或工作目录。
func (s *Service) PublishDispatchScopeQuestion(ctx context.Context, chatID, executionID, publicID string) (models.MainConversationMessage, error) {
	var question models.MainConversationMessage
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		conv, origin, err := s.DefaultDispatchOrigin(tx, chatID, executionID, publicID)
		if err != nil {
			return err
		}
		if origin.RemovedAt != 0 {
			return status_error.AgentOperationForbidden
		}
		work, _, err := s.authorizedWork(tx, chatID)
		if err != nil {
			return err
		}
		question, _, err = s.store.Append(tx, models.MainConversationMessage{
			ID: routerReplyID(origin.ID, true), ConversationID: conv.ID, Role: string(constants.MessageRoleAssistant),
			Content: dispatchScopeQuestion(origin.Content), ReplyToMessageID: origin.ID, SourceWakerID: work.WakerID,
			RouterClarificationOriginID: origin.ID,
		}, conv.SubjectType, conv.SubjectID)
		return err
	})
	return question, err
}

// PublishRoute 在一次提交中发布无工作来源的问答，并保留同一发送的幂等回执。
func (s *Service) PublishRoute(ctx context.Context, conv models.MainConversation, actor, submissionID, replyID, content, digest string, input workinput.Input, route ProjectRoute, options ...UserAdmissionOptions) (models.MainConversationMessage, error) {
	var result models.MainConversationMessage
	var opt UserAdmissionOptions
	if len(options) != 0 {
		opt = options[0]
	}
	privateInput := opt.DefaultConversation
	if HasWorkResources(input) {
		// 没有来源日志可保存原输入时，调用方保留附件和能力选择。
		return result, status_error.MainConversationProjectRequired
	}
	if conv.SubjectType == "team" {
		locked, release, err := teamwork.Acquire(ctx, conv.SubjectID)
		if err != nil {
			return result, err
		}
		defer release()
		ctx = locked
	}
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		if err := s.checkRouterActor(tx, conv, actor); err != nil {
			return err
		}
		var clarificationOriginID string
		if targetID := cmp.Or(opt.ClarificationQuestionID, replyID); targetID != "" {
			quote, err := s.store.Message(tx, conv.ID, targetID)
			if err != nil {
				return err
			}
			if quote.SourceChatID != "" || quote.RemovedAt != 0 || quote.AdmissionPending ||
				(quote.Role == string(constants.MessageRoleUser) && quote.DefaultConversation && !privateInput) {
				return status_error.ChatReplyTargetUnavailable
			}
			if route.Clarification && isRouterQuestion(quote) {
				original, err := s.routerClarificationInput(tx, conv.ID, quote, privateInput)
				if err != nil {
					return err
				}
				clarificationOriginID = original.ID
			}
		}
		message := models.MainConversationMessage{
			ID: UserMessageID(conv.ID, submissionID), ConversationID: conv.ID, Role: string(constants.MessageRoleUser),
			Content: content, ReplyToMessageID: replyID, InputDigest: digest, DefaultConversation: privateInput,
			ClarificationQuestionID: opt.ClarificationQuestionID,
		}
		saved, replay, err := s.store.Append(tx, message, conv.SubjectType, conv.SubjectID)
		if err != nil {
			return err
		}
		result = saved
		if replay {
			return nil
		}
		_, _, err = s.store.Append(tx, models.MainConversationMessage{
			ID: routerReplyID(saved.ID, route.Clarification), ConversationID: conv.ID, Role: string(constants.MessageRoleAssistant),
			Content: route.Message, ReplyToMessageID: saved.ID, SourceWakerID: actor,
			AutomaticTaskReceipts: route.AutomaticTaskReceipts, DefaultConversation: privateInput,
			RouterClarificationOriginID: clarificationOriginID,
		}, conv.SubjectType, conv.SubjectID)
		return err
	})
	return result, err
}

// HasWorkResources 表示输入需要保留原附件和能力选择。
func HasWorkResources(input workinput.Input) bool {
	return len(input.Attachments) != 0 || len(input.CodeReferences) != 0 || len(input.SkillIDs) != 0 ||
		len(input.ConnectorIDs) != 0 || len(input.PluginIDs) != 0 || input.Workflow != nil
}

// RoutedInputDigest 区分普通新路由接纳与既有显式工作范围提交，重投以原回执为准。
func RoutedInputDigest(messageID, digest, requestedReply string, continued bool) string {
	mode := "new"
	if continued {
		mode = "continuation"
	}
	return (requestidempotency.Identity{ID: messageID}).ResourceID("main-conversation-router-input", digest, requestedReply, mode)
}

// UnresolvedAssignment 保留等待确认工作对象或范围的原交办，同时保持当前用户正文原样。
func UnresolvedAssignment(content string) workinput.Instruction {
	return workinput.Instruction{Name: constants.ChatReplyTargetContextName + " - original assignment", Content: content}
}

// PrivateSourceInstruction 标记当前输入的来源，并指引同一主会话的答复回投。
func PrivateSourceInstruction() workinput.Instruction {
	return workinput.Instruction{
		Name: "Input origin",
		Content: "Keep this work conversation's input and execution details here. " +
			"If it continues the main conversation or its work, use the granted conversations.messages.post tool (conversations_messages_post over MCP) to send the user-facing reply or outcome there, even for brief chat. " +
			"Respect requests to reply only here.",
	}
}

// DispatchAcknowledgmentInstruction avoids repeating the plan already provided by the Router.
func DispatchAcknowledgmentInstruction() workinput.Instruction {
	return workinput.Instruction{
		Name: "Public delivery for this turn",
		Content: "The Router already told the user what you will do first. Do not post another acknowledgment. " +
			"Publish each verified, independently useful result as soon as it is ready.",
	}
}
