package mainconversation

import (
	"cmp"
	"context"
	"errors"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func publicMessageID(parts ...string) string {
	return models.MainConversationMessageID(parts...)
}

// RemoveMessage 只改变当前主体主会话中的消息可见性。
func (s *Service) RemoveMessage(ctx context.Context, kind, id, messageID string) error {
	return s.tx.Transaction(ctx, func(tx context.Context) error {
		conversation, err := s.Ensure(tx, kind, id)
		if err != nil {
			return err
		}
		return s.store.RemoveMessage(tx, conversation, messageID)
	})
}

// UserMessageID 在执行接纳前定位公开交办，重投仍引用此前的同一条消息。
func UserMessageID(conversationID, submissionID string) string {
	return publicMessageID("user", conversationID, submissionID)
}

// SourceMessageID 为一条公开输入预留稳定的来源消息标识，队列、派工和伙伴来信共用。
func SourceMessageID(publicID string) string {
	return (requestidempotency.Identity{ID: publicID}).ResourceID("main-conversation-user-input")
}

// Message 读取指定会话内的原消息以恢复回复引用和工作来源。
func (s *Service) Message(ctx context.Context, conversationID, messageID string) (models.MainConversationMessage, error) {
	return s.store.Message(ctx, conversationID, messageID)
}

// WorkInputMessage 核对真实主会话交办与宿主绑定的来源执行。私有来源输入没有主会话行。
func (s *Service) WorkInputMessage(ctx context.Context, conversationID, chatID, executionID string) (string, error) {
	row, err := s.store.FindWorkflowInput(ctx, conversationID, chatID, executionID)
	if util.HasStatusCode(err, status_error.ChatReplyTargetUnavailable) {
		return "", nil
	}
	return row.ID, err
}

// EnqueueDispatch 以本次工具调用的原话预留工作来源。来源、队列和交办一起提交，重放不再发言。
func (s *Service) EnqueueDispatch(ctx context.Context, queue *InputQueue, projects controllers.ProjectController, from DispatchOrigin, input models.MainConversationInput) (receipt models.MainConversationInputReceipt, replayed bool, err error) {
	conv, origin := from.Conversation, from.Message
	if !input.IsAssistantDispatch() || from.actor == "" || input.ConversationID != conv.ID || input.RoutedSource.DispatchOriginID != origin.ID {
		return receipt, false, status_error.AgentOperationForbidden
	}
	if origin.MemberWakerID == "" && from.actor != from.lead {
		return receipt, false, status_error.ChatReplyTargetUnavailable
	}
	if origin.MemberWakerID != "" && origin.MemberWakerID != from.actor {
		return receipt, false, status_error.AgentOperationForbidden
	}
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		item := input
		if item.StartWork {
			plan := item.RoutedSource
			if err := ValidateRoutedProjectSelection(tx, projects, conv, from.actor, plan.ProjectID); err != nil {
				return err
			}
			scope := RoutedWorkScopeKey(item.PublicMessageID, plan.ScopeKey)
			work, err := s.store.ReserveWork(tx, conv.ID, from.actor, scope)
			if err != nil {
				return err
			}
			item.WorkChatID = work.WorkChatID
		}
		var e error
		receipt, replayed, e = queue.enqueue(tx, item, nil, from.publishAssignment(s))
		return e
	})
	return
}

func (from DispatchOrigin) publishAssignment(s *Service) func(context.Context, models.MainConversationInput) error {
	return func(ctx context.Context, input models.MainConversationInput) error {
		conv := from.Conversation
		_, _, err := s.store.Append(ctx, models.MainConversationMessage{
			ID: input.PublicMessageID, ConversationID: conv.ID, Role: string(constants.MessageRoleAssistant),
			Content: input.PublicContent, ProgressOnly: true, SourceChatID: input.WorkChatID, SourceExecutionID: input.ExecutionID,
			SourceMessageID: input.SourceMessageID, SourceWakerID: from.actor, ReplyToMessageID: from.Message.ID,
			AdmissionSubmissionID: input.Input.SubmissionID, InputDigest: input.InputDigest,
		}, conv.SubjectType, conv.SubjectID)
		return err
	}
}

// Messages 读取按公开顺序排列的一页消息及是否有更早记录。
func (s *Service) Messages(ctx context.Context, conversationID string, before int64, limit int, defaultConversation ...bool) ([]models.MainConversationMessage, bool, error) {
	if before < 0 || limit < 1 || limit > 100 {
		return nil, false, status_error.BadRequest
	}
	if len(defaultConversation) != 0 && defaultConversation[0] {
		return s.store.DefaultMessages(ctx, conversationID, before, limit)
	}
	return s.store.Messages(ctx, conversationID, before, limit)
}

// PublishOnboardingInput 公开已由输入队列接纳的用户消息，模型执行继续等待建档。
func (s *Service) PublishOnboardingInput(tx context.Context, input models.MainConversationInput) error {
	work, conv, err := s.InputSource(tx, &input)
	if err != nil {
		return err
	}
	if conv.SubjectType != "waker" || work.WakerID != conv.SubjectID ||
		work.ScopeKey != DefaultWorkScope || input.PrivateSource {
		return status_error.AgentOperationForbidden
	}
	message := userMessage(input)
	message.ID, message.CreatedAt, message.Role = input.PublicMessageID, input.CreatedAt, string(constants.MessageRoleUser)
	_, _, err = s.append(tx, message, conv.SubjectType, conv.SubjectID)
	return err
}

// AdmitUser 把已绑定来源的输入写到公开会话。来源由入口或队列解析，这里只处理消息与执行的提交顺序。
func (s *Service) AdmitUser(ctx context.Context, kind, id string, item models.MainConversationInput, commit func(context.Context) error) (models.MainConversationMessage, error) {
	return s.admitUser(ctx, kind, id, userMessage(item), commit)
}

func userMessage(item models.MainConversationInput) models.MainConversationMessage {
	return models.MainConversationMessage{
		ConversationID: item.ConversationID, AdmissionSubmissionID: item.Input.SubmissionID,
		Content: item.PublicContent, ReplyToMessageID: item.PublicReplyID, InputDigest: item.InputDigest,
		SourceChatID: item.WorkChatID, SourceExecutionID: item.ExecutionID, SourceMessageID: item.SourceMessageID,
		RequestedDirectory: item.RequestedDirectory, DefaultConversation: item.DefaultConversation,
		MemberWakerID: item.MemberWakerID, ClarificationQuestionID: item.ClarificationQuestionID,
	}
}

func (s *Service) admitUser(ctx context.Context, kind, id string, input models.MainConversationMessage, commit func(context.Context) error) (models.MainConversationMessage, error) {
	if input.ConversationID == "" || input.SourceChatID == "" || strings.TrimSpace(input.AdmissionSubmissionID) == "" || strings.TrimSpace(input.Content) == "" || commit == nil {
		return input, status_error.BadRequest
	}
	// 先预留公开消息。事务重试始终从原始输入开始，失败的空回执不能成为下次提交。
	input.ID = UserMessageID(input.ConversationID, input.AdmissionSubmissionID)
	input.Role, input.AdmissionPending = string(constants.MessageRoleUser), true
	var msg models.MainConversationMessage
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		var err error
		msg, _, err = s.append(tx, input, kind, id)
		return err
	})
	if err != nil {
		return msg, err
	}
	if err := commit(ctx); err != nil {
		return msg, err
	}
	// 来源已持久接纳，公开投影失败仍应派发。原回执重试与启动恢复都可补齐。
	if accepted, err := s.store.ConfirmUserAdmission(context.WithoutCancel(ctx), msg, kind, id); err == nil {
		msg = accepted
	}
	return msg, nil
}

// RecoverUserAdmissions 核对已接纳但来不及公开的交办。缺少来源回执的交办继续等待原键重试。
func (s *Service) RecoverUserAdmissions(ctx context.Context, conversationID string, read func(context.Context, string, string) (*models.Execution, error)) error {
	const batch = 100
	var report error
	for after := ""; ; {
		rows, err := s.store.PendingUserAdmissions(ctx, conversationID, after, batch)
		if err != nil {
			return err
		}
		for _, row := range rows {
			after = row.ID
			if row.AdmissionSubmissionID == "" {
				continue
			}
			execution, err := read(ctx, row.SourceChatID, row.AdmissionSubmissionID)
			if util.HasStatusCode(err, status_error.ExecutionNotFound) || util.HasStatusCode(err, status_error.ChatNotFound) ||
				util.HasStatusCode(err, status_error.ChatLogCorrupted) || util.HasStatusCode(err, status_error.ChatLogIndexCorrupted) {
				continue
			}
			if err != nil {
				report = errors.Join(report, err)
				continue
			}
			if execution == nil {
				continue
			}
			if _, err := s.ConfirmUserReceipt(ctx, row, *execution); err != nil && !util.HasStatusCode(err, status_error.CreateRequestConflict) {
				report = errors.Join(report, err)
			}
		}
		if len(rows) < batch {
			return report
		}
	}
}

// ConfirmUserReceipt 用权威回执恢复公开交办，不重复派发原执行。
func (s *Service) ConfirmUserReceipt(ctx context.Context, row models.MainConversationMessage, execution models.Execution) (models.MainConversationMessage, error) {
	if !row.AdmissionPending {
		return row, nil
	}
	if execution.ChatID != row.SourceChatID || execution.ID != row.SourceExecutionID ||
		execution.SubmissionID == "" || UserMessageID(row.ConversationID, execution.SubmissionID) != row.ID {
		return row, status_error.CreateRequestConflict
	}
	// 恢复从历史消息开始，没有当前发送入口提供的公开主体。
	owner, err := s.store.Get(ctx, row.ConversationID)
	if err != nil {
		return row, err
	}
	return s.store.ConfirmUserAdmission(ctx, row, owner.SubjectType, owner.SubjectID)
}

// WorkMessages 在读取公开历史的同一事务内核验本次执行来源和成员当前资格。
func (s *Service) WorkMessages(ctx context.Context, turn models.MainConversationTurn, before int64, limit int) (rows []models.MainConversationMessage, more bool, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		_, err := s.authorizeTurn(tx, turn)
		if err != nil {
			return err
		}
		if before < 0 || limit < 1 || limit > 100 {
			return status_error.BadRequest
		}
		rows, more, err = s.store.ToolMessages(tx, turn.Conversation.ID, before, limit, capability.PublicHistoryRowsBytes)
		return err
	})
	return
}

// WorkMessage 只读取当前来源有权读取且仍出现在公开历史中的消息。
func (s *Service) WorkMessage(ctx context.Context, turn models.MainConversationTurn, messageID string, offset int) (content string, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		_, err := s.authorizeTurn(tx, turn)
		if err != nil {
			return err
		}
		content, err = s.store.VisibleMessageContent(tx, turn.Conversation.ID, messageID, offset, capability.PublicMessageChunkBytes+1)
		return err
	})
	return content, err
}

// Published 按当前执行资格查找原工具调用持久接纳的发言收据。
func (s *Service) Published(ctx context.Context, turn models.MainConversationTurn, callKey string) (msg models.MainConversationMessage, found bool, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		_, err := s.authorizeTurn(tx, turn)
		if err != nil {
			return err
		}
		msg, found, err = s.store.FindMessage(tx, turn.Conversation.ID, publicMessageID("assistant", turn.Conversation.ID, turn.Work.WorkChatID, turn.ExecutionID, callKey))
		return err
	})
	return
}

// AcknowledgeDispatch 发布已接纳交办的 Router 准备说明，不代替执行回报。
func (s *Service) AcknowledgeDispatch(ctx context.Context, turn models.MainConversationTurn, text string) {
	if text == "" {
		return
	}
	// Reserve an internal receipt key so the model cannot collide with this post.
	if err := s.PublishDispatchPlan(context.WithoutCancel(ctx), turn, text); err != nil {
		logx.Warn("main_conversation_dispatch_ack: ", err)
	}
}

// PublishDispatchPlan 提交执行前计划，调用方确认成功后才向 Runtime 提交工作输入。
func (s *Service) PublishDispatchPlan(ctx context.Context, turn models.MainConversationTurn, text string) error {
	_, _, err := s.publish(ctx, turn, models.MainConversationDispatchAcknowledgmentKey, text, publicationOptions{progressOnly: true})
	return err
}

// PublishWithReceipt 供仅持有工作 Chat 标识的独立宿主操作使用，如伙伴建档。已绑定本轮的工具直接使用 Turn。
func (s *Service) PublishWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (models.MainConversationMessage, bool, error) {
	work, conv, err := s.workConversation(ctx, chatID)
	if err != nil {
		return models.MainConversationMessage{}, false, err
	}
	if conv.SubjectType == "waker" {
		if err := s.wakers.CheckExists(ctx, conv.SubjectID); err != nil {
			return models.MainConversationMessage{}, false, err
		}
	}
	return s.PublishAnswer(ctx, work.Turn(conv, executionID, replyID), callKey, content)
}

// PublishAnswer 将宿主确认的终答沿本轮原址交付。
func (s *Service) PublishAnswer(ctx context.Context, turn models.MainConversationTurn, callKey, content string) (models.MainConversationMessage, bool, error) {
	return s.publish(ctx, turn, callKey, content, publicationOptions{})
}

// PublishToolMessage 只解析工具提供的发言参数。本轮地址和执行没有工具侧输入。
func (s *Service) PublishToolMessage(ctx context.Context, turn models.MainConversationTurn, req capability.Request, defaultChat bool) (models.MainConversationMessage, bool, error) {
	originalID := turn.PublicMessageID
	content, _ := req.Params["content"].(string)
	inputID, _ := req.Params["inputMessageId"].(string)
	quote, _ := req.Params["quoteReply"].(bool)
	progress, _ := req.Params["progressOnly"].(bool)
	if inputID != "" && (!defaultChat || progress || originalID == "") {
		return models.MainConversationMessage{}, false, status_error.AgentOperationForbidden
	}
	if quote && originalID == "" {
		return models.MainConversationMessage{}, false, status_error.ChatReplyTargetUnavailable
	}
	return s.publish(ctx, turn, req.RequestID, content, publicationOptions{
		quote: quote, progressOnly: progress, defaultReply: defaultChat && !progress, inputID: inputID,
		checkDispatch: defaultChat && (progress || req.Params["afterDispatch"] == nil),
	})
}

// IsWorkReply 判断已按来源查询的发言是否为本轮答复，排除开工说明和过程更新。
func IsWorkReply(work models.MainConversationWork, executionID string, post models.MainConversationMessage) bool {
	return executionID != "" && post.SourceExecutionID == executionID && !post.ProgressOnly &&
		post.ID != models.MainConversationDispatchAcknowledgmentID(work.ConversationID, work.WorkChatID, executionID)
}

// PendingMainReply 在同一读事务内确定实时结算和恢复补发的回址。空值表示本轮已交付。
func (s *Service) PendingMainReply(ctx context.Context, turn models.MainConversationTurn, finalKey string) (target string, err error) {
	work, conv, executionID := turn.Work, turn.Conversation, turn.ExecutionID
	chatID := work.WorkChatID
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		target = ""
		_, err := s.authorizeTurn(tx, turn)
		if err != nil {
			return err
		}
		if work.ScopeKey == DefaultWorkScope {
			dispatched, err := s.store.HasDispatchResponse(tx, conv.ID, chatID, executionID)
			if err != nil {
				return err
			}
			if dispatched {
				// 同轮终答只有一份，恢复时不能把已交付的正文改投到另一条输入。
				id := publicMessageID("assistant", conv.ID, chatID, executionID, finalKey)
				if _, found, err := s.store.FindMessage(tx, conv.ID, id); found || err != nil {
					return err
				}
				target, err = s.store.UndeliveredDispatchInput(tx, conv.ID, chatID, executionID)
				return err
			}
		}
		posts, err := s.store.WorkPublications(tx, work, []string{executionID})
		if err != nil {
			return err
		}
		for _, post := range posts {
			if IsWorkReply(work, executionID, post) {
				return nil
			}
		}
		target = turn.PublicMessageID
		return nil
	})
	return
}

// PublishReportWithReceipt 只供工单结算事务调用。工单层已核准执行者、来源和代次，这里只处理公开回址及发言去重。
// 未移交时，担责主体就是收件地址的主体。移交后收件地址与执行主体不同，沿原会话投递。
func (s *Service) PublishReportWithReceipt(ctx context.Context, ticket models.WorkTicket, callKey, content, replyID string, progressOnly bool) (msg models.MainConversationMessage, replay bool, err error) {
	if ticket.OriginKind != constants.WorkTicketOriginMain || ticket.ParentTicketID != "" || ticket.CurrentExecutionID == "" ||
		callKey == "" || strings.TrimSpace(content) == "" {
		return msg, false, status_error.BadRequest
	}
	if ticket.Transferred {
		return s.publishTransferredWorkReport(ctx, ticket, callKey, content, replyID, progressOnly)
	}
	conv := models.MainConversation{ID: ticket.OriginID, SubjectType: ticket.OwnerKind, SubjectID: ticket.OwnerID}
	chatID, executionID := ticket.WorkChatID, ticket.CurrentExecutionID
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		var e error
		msg, e = s.reuseReport(tx, conv, chatID, executionID, content, progressOnly)
		if e != nil || msg.ID != "" {
			replay = msg.ID != ""
			return e
		}
		target := replyID
		if target == "" {
			// 旧回执没有保存公开回址时，才从该轮执行定位原输入。没有公开输入的续跑沿根单交付。
			target, e = s.WorkInputMessage(tx, conv.ID, chatID, executionID)
			if e != nil {
				return e
			}
			target = cmp.Or(target, ticket.ID)
		}
		msg, replay, e = s.append(tx, models.MainConversationMessage{
			ID: publicMessageID("assistant", conv.ID, chatID, executionID, callKey), ConversationID: conv.ID,
			Role: string(constants.MessageRoleAssistant), Content: content, ReplyToMessageID: target,
			SourceChatID: chatID, SourceExecutionID: executionID, SourceWakerID: ticket.OwnerWakerID, ProgressOnly: progressOnly,
		}, conv.SubjectType, conv.SubjectID)
		return e
	})
	return
}

type publicationOptions struct {
	// quote 表示用户可见的原话引用请求。
	quote bool
	// progressOnly 标记不计入答复的进展。
	progressOnly bool
	// defaultReply 仅允许默认 Chat 选择本轮已接纳的公开输入。
	defaultReply bool
	// checkDispatch 表示未声明独立答复用途，重取原回执后再核验是否已派工。
	checkDispatch bool
	// inputID 是发言工具明确指定的公开输入。
	inputID string
}

// publish 为发言工具确定来源与回址。有同键回执时只核验原请求。
// 只有全新的发言才受后续派工限制、推断未答原话并写入时间线。
func (s *Service) publish(ctx context.Context, turn models.MainConversationTurn, callKey, content string, opt publicationOptions) (msg models.MainConversationMessage, replay bool, err error) {
	w, conv := turn.Work, turn.Conversation
	chatID, executionID := w.WorkChatID, turn.ExecutionID
	if strings.TrimSpace(executionID) == "" || strings.TrimSpace(callKey) == "" || strings.TrimSpace(content) == "" {
		return msg, false, status_error.BadRequest
	}
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		_, e := s.authorizeTurn(tx, turn)
		if e != nil {
			return e
		}
		replyID := turn.PublicMessageID
		msg = models.MainConversationMessage{
			ID:                publicMessageID("assistant", conv.ID, chatID, executionID, callKey),
			ConversationID:    conv.ID,
			Role:              string(constants.MessageRoleAssistant),
			Content:           content,
			ReplyToMessageID:  replyID,
			QuoteRequested:    opt.quote,
			ProgressOnly:      opt.progressOnly,
			SourceChatID:      chatID,
			SourceExecutionID: executionID,
			SourceWakerID:     w.WakerID,
		}
		if opt.defaultReply && w.ScopeKey != DefaultWorkScope {
			return status_error.AgentOperationForbidden
		}
		if opt.inputID != "" {
			msg.ReplyToMessageID = opt.inputID
			// 即使宿主恰好推断出相同回址，明确指定输入与省略参数也不是同一请求。
			msg.InputDigest = publicMessageID(constants.ConversationMessagePostOperation, opt.inputID)
		}
		// 只为首次发送推断回址，重投不能因为同轮其他输入已处理而改投。
		implicit := opt.defaultReply && opt.inputID == "" && replyID == executionID
		if saved, found, err := s.store.FindAppendReceipt(tx, msg, implicit); err != nil || found {
			msg, replay = saved, found
			return err
		}
		if opt.checkDispatch {
			dispatched, err := s.store.HasWorkerDispatch(tx, conv.ID, chatID, executionID)
			if err != nil {
				return err
			}
			if dispatched {
				return capability.Reject(status_error.AgentInputInvalid, capability.DispatchDeliveryGuidance+" Only for a separate answer, clarification or blocker, set afterDispatch.")
			}
		}
		if implicit {
			msg.ReplyToMessageID, e = s.store.DefaultReplyTarget(tx, msg)
			if e != nil {
				return e
			}
			if opt.quote && msg.ReplyToMessageID == "" {
				return status_error.AgentInputInvalid.WithField("inputMessageId", "specify the public input to quote")
			}
		}
		msg, replay, e = s.append(tx, msg, conv.SubjectType, conv.SubjectID, opt)
		return e
	})
	return
}

// reuseReport 已公开的进展升级为结果时仍使用原消息。伙伴回信和升级在同一事务提交。
func (s *Service) reuseReport(ctx context.Context, conv models.MainConversation, chatID, executionID, content string, progressOnly bool) (models.MainConversationMessage, error) {
	msg, err := s.store.FindPublishedBody(ctx, conv.ID, chatID, executionID, content)
	if err != nil || !msg.ProgressOnly || progressOnly {
		return msg, err
	}
	var inbox partnerReplyAddress
	if msg.ReplyToMessageID != "" {
		target, _, err := s.store.FindMessage(ctx, conv.ID, msg.ReplyToMessageID)
		if err != nil {
			return msg, err
		}
		inbox, err = s.resolvePartnerReply(ctx, target, msg)
		if err != nil {
			return msg, err
		}
		if inbox.conversationID != "" {
			msg.PartnerConversationID = inbox.conversationID
		}
	}
	msg, err = s.store.ConfirmWorkReportPublication(ctx, msg, conv.SubjectType, conv.SubjectID)
	if err != nil {
		return msg, err
	}
	return msg, s.returnPartnerReply(ctx, inbox, msg)
}

func (s *Service) append(ctx context.Context, msg models.MainConversationMessage, kind, id string, options ...publicationOptions) (models.MainConversationMessage, bool, error) {
	var inbox partnerReplyAddress
	if msg.IsPublicAnswer() && msg.ReplyToMessageID != "" {
		// 原执行发言前先补齐对应交办，同一事务内保持提问先于答复。
		explicitInput := len(options) > 0 && options[0].inputID != ""
		origin, err := s.validateReply(ctx, msg, msg.ReplyToMessageID, explicitInput)
		if err != nil {
			return models.MainConversationMessage{}, false, err
		}
		if origin.AdmissionPending {
			origin, err = s.store.ConfirmUserAdmission(ctx, origin, kind, id)
			if err != nil {
				return models.MainConversationMessage{}, false, err
			}
		}
		inbox, err = s.resolvePartnerReply(ctx, origin, msg)
		if err != nil {
			return models.MainConversationMessage{}, false, err
		}
		msg.PartnerConversationID = inbox.conversationID
		msg.DefaultConversation = origin.DefaultConversation
		if msg.QuoteRequested && origin.RemovedAt == 0 && !origin.DefaultConversation {
			msg.QuoteReply, err = s.store.HasVisibleMessageAfter(ctx, msg.ConversationID, origin.Sequence)
			if err != nil {
				return models.MainConversationMessage{}, false, err
			}
		}
	}
	saved, replay, err := s.store.Append(ctx, msg, kind, id)
	if err == nil && !replay {
		err = s.returnPartnerReply(ctx, inbox, saved)
	}
	targetID := cmp.Or(saved.ClarificationQuestionID, saved.ReplyToMessageID)
	if err != nil || replay || saved.IsPublicAnswer() || targetID == "" {
		return saved, replay, err
	}
	if _, err := s.validateReply(ctx, saved, targetID, false); err != nil {
		return models.MainConversationMessage{}, false, err
	}
	return saved, false, nil
}

func (s *Service) validateReply(ctx context.Context, message models.MainConversationMessage, targetID string, explicitInput bool) (models.MainConversationMessage, error) {
	if message.ID == targetID {
		return models.MainConversationMessage{}, status_error.ChatReplyTargetUnavailable
	}
	origin, err := s.store.Message(ctx, message.ConversationID, targetID)
	if err != nil {
		return origin, err
	}
	if explicitInput && (origin.RemovedAt != 0 || !isPublicExecutionInput(origin, message.SourceChatID, message.SourceExecutionID)) {
		return origin, status_error.AgentOperationForbidden
	}
	// 只允许引用当前仍可见的发言。跨来源引用不能让新执行继承原工作权限。
	userReply := message.Role == string(constants.MessageRoleUser)
	transferredReply := userReply && message.SourceReadOnly
	if userReply && !message.DefaultConversation && origin.Role == string(constants.MessageRoleUser) && origin.DefaultConversation {
		return origin, status_error.ChatReplyTargetUnavailable
	}
	if userReply && origin.RemovedAt != 0 {
		return origin, status_error.ChatReplyTargetUnavailable
	}
	publicReportQuote := userReply && origin.SourceReadOnly && origin.IsPublicAnswer() && !origin.AdmissionPending
	if !transferredReply && !publicReportQuote && origin.SourceChatID != message.SourceChatID && (!userReply || origin.SourceChatID != "") {
		if !userReply || message.ReplyToMessageID != targetID || origin.AdmissionPending {
			return origin, status_error.ChatReplyTargetUnavailable
		}
		allowed, err := s.defaultSourceQuote(ctx, message, origin)
		if err != nil {
			return origin, err
		}
		if !allowed {
			return origin, status_error.ChatReplyTargetUnavailable
		}
	}
	if origin.AdmissionPending && (!message.IsPublicAnswer() || origin.SourceExecutionID != message.SourceExecutionID) {
		return origin, status_error.ChatReplyTargetUnavailable
	}
	return origin, nil
}

func (s *Service) defaultSourceQuote(ctx context.Context, message, origin models.MainConversationMessage) (bool, error) {
	previous, found, err := s.store.FindWork(ctx, origin.SourceChatID)
	if err != nil || !found || previous.ConversationID != message.ConversationID || !previous.IsDefaultSource() {
		return false, err
	}
	current, found, err := s.store.FindWork(ctx, message.SourceChatID)
	if err != nil || !found || current.ConversationID != message.ConversationID {
		return false, err
	}
	if current.IsDefaultSource() {
		return previous.IsRetiredDefaultSource(), nil
	}
	// 公开引用只能交给同一伙伴为本条消息单独创建的工作。不能转给其他伙伴或复用旧工作记录。
	if message.DefaultConversation || previous.WakerID != current.WakerID || message.SourceExecutionID != message.ID {
		return false, nil
	}
	return RoutedWorkTicketID(current.ScopeKey) == message.ID || current.ScopeKey == WorkflowQuoteScopeKey(message.ID), nil
}
