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
	"github.com/JieWaZi/NeuxBot/server/internal/util"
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

// PublishDispatchedInput 和派工队列在同一事务保存由助手发起的交办。
func (s *Service) PublishDispatchedInput(ctx context.Context, input models.MainConversationInput) error {
	work, conv, err := s.authorizedWork(ctx, input.WorkChatID)
	if err != nil {
		return err
	}
	origin, err := s.Message(ctx, conv.ID, input.RoutedSource.DispatchOriginID)
	if err != nil {
		return err
	}
	parent, _, err := s.authorizedWork(ctx, origin.SourceChatID)
	if err != nil {
		return err
	}
	if work.ConversationID != input.ConversationID || parent.ConversationID != conv.ID || parent.ScopeKey != DefaultWorkScope ||
		origin.Role != string(constants.MessageRoleUser) || origin.DefaultConversation || origin.AdmissionPending || origin.RemovedAt != 0 {
		return status_error.AgentOperationForbidden
	}
	if origin.MemberWakerID == "" {
		if err := s.checkRouterActor(ctx, conv, parent.WakerID); err != nil {
			return err
		}
	} else if origin.MemberWakerID != parent.WakerID || work.WakerID != parent.WakerID {
		return status_error.AgentOperationForbidden
	}
	_, _, err = s.store.Append(ctx, models.MainConversationMessage{
		ID: input.PublicMessageID, ConversationID: conv.ID, Role: string(constants.MessageRoleAssistant),
		Content: input.PublicContent, ProgressOnly: true, SourceChatID: work.WorkChatID, SourceExecutionID: input.ExecutionID,
		SourceMessageID: input.SourceMessageID, SourceWakerID: parent.WakerID, ReplyToMessageID: origin.ID,
		AdmissionSubmissionID: input.Input.SubmissionID, InputDigest: input.InputDigest,
	}, conv.SubjectType, conv.SubjectID)
	return err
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
	work, err := s.store.Work(tx, input.WorkChatID)
	if err != nil {
		return err
	}
	conv, err := s.store.Get(tx, input.ConversationID)
	if err != nil {
		return err
	}
	if conv.SubjectType != "waker" || work.ConversationID != conv.ID || work.WakerID != conv.SubjectID ||
		work.ScopeKey != DefaultWorkScope || input.PrivateSource {
		return status_error.AgentOperationForbidden
	}
	_, _, err = s.append(tx, models.MainConversationMessage{
		ID: input.PublicMessageID, ConversationID: conv.ID, Role: string(constants.MessageRoleUser),
		Content: input.PublicContent, ReplyToMessageID: input.PublicReplyID, SourceChatID: input.WorkChatID,
		SourceExecutionID: input.ExecutionID, SourceMessageID: input.SourceMessageID, CreatedAt: input.CreatedAt,
		AdmissionSubmissionID: input.Input.SubmissionID, DefaultConversation: input.DefaultConversation,
		RequestedDirectory: input.RequestedDirectory, InputDigest: input.InputDigest,
	}, conv.SubjectType, conv.SubjectID)
	return err
}

// UserAdmissionOptions 保存主会话输入的归属与澄清关联。
type UserAdmissionOptions struct {
	// DefaultConversation 将用户输入保留在默认会话。
	DefaultConversation bool
	// MemberWakerID 是用户明确点名的团队成员。
	MemberWakerID string
	// ClarificationQuestionID 是用户直接补充信息时所回答的澄清问题。
	ClarificationQuestionID string
	// CheckRoutedProject 在预留公开输入的事务内复核新自动交办的项目选用关系。
	CheckRoutedProject func(context.Context) error
}

// AdmitUser 预留提交键并在来源日志确认接纳后公开交办。
func (s *Service) AdmitUser(ctx context.Context, kind, id, requestID, content, replyID, chatID, sourceExecutionID, sourceMessageID, requestedDirectory, inputDigest string, commit func(context.Context) error, options ...UserAdmissionOptions) (msg models.MainConversationMessage, err error) {
	var opt UserAdmissionOptions
	if len(options) != 0 {
		opt = options[0]
	}
	return s.admitUser(ctx, kind, id, models.MainConversationMessage{
		AdmissionSubmissionID: requestID, Content: content, ReplyToMessageID: replyID, SourceChatID: chatID,
		SourceExecutionID: sourceExecutionID, SourceMessageID: sourceMessageID, RequestedDirectory: requestedDirectory, InputDigest: inputDigest,
		DefaultConversation: opt.DefaultConversation, MemberWakerID: opt.MemberWakerID, ClarificationQuestionID: opt.ClarificationQuestionID,
	}, func(tx context.Context) (string, error) {
		if opt.CheckRoutedProject != nil {
			if err := opt.CheckRoutedProject(tx); err != nil {
				return "", err
			}
		}
		work, err := s.Source(tx, kind, id, chatID)
		return work.ConversationID, err
	}, commit)
}

func (s *Service) admitUser(ctx context.Context, kind, id string, msg models.MainConversationMessage, authorize func(context.Context) (string, error), commit func(context.Context) error) (models.MainConversationMessage, error) {
	if strings.TrimSpace(msg.AdmissionSubmissionID) == "" || strings.TrimSpace(msg.Content) == "" || commit == nil {
		return msg, status_error.BadRequest
	}
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		conversationID, err := authorize(tx)
		if err != nil {
			return err
		}
		msg.ID = UserMessageID(conversationID, msg.AdmissionSubmissionID)
		msg.ConversationID, msg.Role, msg.AdmissionPending = conversationID, string(constants.MessageRoleUser), true
		msg, _, err = s.append(tx, msg, kind, id)
		return err
	})
	if err != nil {
		return msg, err
	}
	if err := commit(ctx); err != nil {
		return msg, err
	}
	// 来源已持久接纳，公开投影失败仍应派发。原回执重试与启动恢复都可补齐。
	if accepted, err := s.store.ConfirmUserAdmission(context.WithoutCancel(ctx), msg.ConversationID, msg.ID); err == nil {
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
	return s.store.ConfirmUserAdmission(ctx, row.ConversationID, row.ID)
}

// WorkMessages 在读取公开历史的同一事务内核验本次执行来源和成员当前资格。
func (s *Service) WorkMessages(ctx context.Context, chatID string, before int64, limit int) (rows []models.MainConversationMessage, more bool, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		w, _, err := s.authorizedWork(tx, chatID)
		if err != nil {
			return err
		}
		if before < 0 || limit < 1 || limit > 100 {
			return status_error.BadRequest
		}
		rows, more, err = s.store.ToolMessages(tx, w.ConversationID, before, limit, capability.PublicHistoryRowsBytes)
		return err
	})
	return
}

// WorkMessage 只读取当前来源有权读取且仍出现在公开历史中的消息。
func (s *Service) WorkMessage(ctx context.Context, chatID, messageID string, offset int) (content string, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		work, _, err := s.authorizedWork(tx, chatID)
		if err != nil {
			return err
		}
		content, err = s.store.VisibleMessageContent(tx, work.ConversationID, messageID, offset, capability.PublicMessageChunkBytes+1)
		return err
	})
	return content, err
}

// Published 按当前执行资格查找原工具调用持久接纳的发言收据。
func (s *Service) Published(ctx context.Context, chatID, executionID, callKey string) (msg models.MainConversationMessage, found bool, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		w, _, err := s.authorizedWork(tx, chatID)
		if err != nil {
			return err
		}
		msg, found, err = s.store.FindMessage(tx, w.ConversationID, publicMessageID("assistant", w.ConversationID, chatID, executionID, callKey))
		return err
	})
	return
}

// AcknowledgeDispatch 发布已接纳交办的 Router 准备说明，不代替执行回报。
func (s *Service) AcknowledgeDispatch(ctx context.Context, chatID, executionID, publicInputID, text string) {
	if text == "" {
		return
	}
	// Reserve an internal receipt key so the model cannot collide with this post.
	if err := s.PublishDispatchPlan(context.WithoutCancel(ctx), chatID, executionID, publicInputID, text); err != nil {
		logx.Warn("main_conversation_dispatch_ack: ", err)
	}
}

// PublishDispatchPlan 提交执行前计划，调用方确认成功后才向 Runtime 提交工作输入。
func (s *Service) PublishDispatchPlan(ctx context.Context, chatID, executionID, publicInputID, text string) error {
	_, _, err := s.PublishProgressWithReceipt(ctx, chatID, executionID, models.MainConversationDispatchAcknowledgmentKey, text, publicInputID, false)
	return err
}

// PublishWithReceipt 在同一次持久提交中区分首次发送和同键重投。
func (s *Service) PublishWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (msg models.MainConversationMessage, replay bool, err error) {
	return s.publish(ctx, chatID, executionID, callKey, content, replyID, false, false, false)
}

// PublishQuotedWithReceipt 发布显式引用宿主绑定输入的发言。
func (s *Service) PublishQuotedWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (models.MainConversationMessage, bool, error) {
	if replyID == "" {
		return models.MainConversationMessage{}, false, status_error.ChatReplyTargetUnavailable
	}
	return s.publish(ctx, chatID, executionID, callKey, content, replyID, true, false, false)
}

// PublishProgressWithReceipt 在同一公开回执记录进度语义，供实时和重启结算核对。
func (s *Service) PublishProgressWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string, quote bool) (models.MainConversationMessage, bool, error) {
	if quote && replyID == "" {
		return models.MainConversationMessage{}, false, status_error.ChatReplyTargetUnavailable
	}
	return s.publish(ctx, chatID, executionID, callKey, content, replyID, quote, false, true)
}

// HasWorkReply 核对本轮已交付的结果，开工说明和过程更新不代替答复。
func (s *Service) HasWorkReply(ctx context.Context, chatID, executionID string) (found bool, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		work, _, err := s.authorizedWork(tx, chatID)
		if err != nil {
			return err
		}
		posts, err := s.store.WorkPublications(tx, work, []string{executionID})
		if err != nil {
			return err
		}
		for _, post := range posts {
			if !post.ProgressOnly && post.ID != models.MainConversationDispatchAcknowledgmentID(work.ConversationID, chatID, executionID) {
				found = true
				break
			}
		}
		return nil
	})
	return
}

// HasDispatchResponse 核对默认回合是否已交付发件、派工回执或范围问题。
func (s *Service) HasDispatchResponse(ctx context.Context, chatID, executionID string, acceptedOnly bool) (bool, error) {
	work, conv, err := s.authorizedWork(ctx, chatID)
	if err != nil || work.ScopeKey != DefaultWorkScope {
		return false, err
	}
	return s.store.HasDispatchResponse(ctx, conv.ID, chatID, executionID, acceptedOnly)
}

// UndeliveredDispatchInput 查找获准的默认来源中尚未处理的公开输入。
func (s *Service) UndeliveredDispatchInput(ctx context.Context, chatID, executionID string) (inputID string, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		work, conv, err := s.authorizedWork(tx, chatID)
		if err != nil || work.ScopeKey != DefaultWorkScope {
			return err
		}
		inputID, err = s.store.UndeliveredDispatchInput(tx, conv.ID, chatID, executionID)
		return err
	})
	return
}

// PublishReportWithReceipt 以原回执发布工单进度或结果，同一正文确认交付时保留原消息。
func (s *Service) PublishReportWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string, progressOnly bool) (models.MainConversationMessage, bool, error) {
	return s.publish(ctx, chatID, executionID, callKey, content, replyID, false, true, progressOnly)
}

func (s *Service) publish(ctx context.Context, chatID, executionID, callKey, content, replyID string, quoteReply, reuseBody, progressOnly bool) (msg models.MainConversationMessage, replay bool, err error) {
	if strings.TrimSpace(executionID) == "" || strings.TrimSpace(callKey) == "" || strings.TrimSpace(content) == "" {
		return msg, false, status_error.BadRequest
	}
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		w, conv, e := s.authorizedWork(tx, chatID)
		if e != nil {
			return e
		}
		if reuseBody {
			msg, e = s.store.FindPublishedBody(tx, conv.ID, chatID, executionID, content)
			if e == nil && msg.ProgressOnly && !progressOnly {
				msg, e = s.store.ConfirmWorkReportPublication(tx, msg, conv.SubjectType, conv.SubjectID)
				if e == nil && msg.ReplyToMessageID != "" {
					origin, found, err := s.store.FindMessage(tx, conv.ID, msg.ReplyToMessageID)
					if err != nil {
						return err
					}
					if found {
						e = s.returnPartnerReply(tx, origin, msg)
					}
				}
			}
			if e != nil || msg.ID != "" {
				replay = msg.ID != ""
				return e
			}
			// 从旧执行恢复时，本轮用户行也比历史根单引用更精确。
			inputID, err := s.WorkInputMessage(tx, conv.ID, chatID, executionID)
			if err != nil {
				return err
			}
			if inputID != "" {
				replyID = inputID
			}
		}
		msg = models.MainConversationMessage{
			ID:                publicMessageID("assistant", conv.ID, chatID, executionID, callKey),
			ConversationID:    conv.ID,
			Role:              string(constants.MessageRoleAssistant),
			Content:           content,
			ReplyToMessageID:  replyID,
			QuoteRequested:    quoteReply,
			ProgressOnly:      progressOnly,
			SourceChatID:      chatID,
			SourceExecutionID: executionID,
			SourceWakerID:     w.WakerID,
		}
		// 重投先返回原收据，避免重新确认交办或按变化后的时间线决定引用。
		if saved, found, err := s.store.FindAppendReceipt(tx, msg); err != nil || found {
			msg, replay = saved, found
			return err
		}
		msg, replay, e = s.append(tx, msg, conv.SubjectType, conv.SubjectID)
		return e
	})
	return
}

func (s *Service) append(ctx context.Context, msg models.MainConversationMessage, kind, id string) (models.MainConversationMessage, bool, error) {
	var origin models.MainConversationMessage
	if msg.IsReadablePublication() && msg.ReplyToMessageID != "" {
		// 原执行发言前先补齐对应交办，同一事务内保持提问先于答复。
		var err error
		origin, err = s.validateReply(ctx, msg, msg.ReplyToMessageID)
		if err != nil {
			return models.MainConversationMessage{}, false, err
		}
		msg.DefaultConversation = origin.DefaultConversation
		if msg.QuoteRequested && origin.RemovedAt == 0 && !origin.DefaultConversation {
			msg.QuoteReply, err = s.store.HasVisibleMessageAfter(ctx, msg.ConversationID, origin.Sequence)
			if err != nil {
				return models.MainConversationMessage{}, false, err
			}
		}
	}
	saved, replay, err := s.store.Append(ctx, msg, kind, id)
	if err == nil && !replay && (origin.PartnerMessageID != "" || origin.IsDispatchAssignment()) {
		err = s.returnPartnerReply(ctx, origin, saved)
	}
	targetID := cmp.Or(saved.ClarificationQuestionID, saved.ReplyToMessageID)
	if err != nil || replay || saved.IsReadablePublication() || targetID == "" {
		return saved, replay, err
	}
	if _, err := s.validateReply(ctx, saved, targetID); err != nil {
		return models.MainConversationMessage{}, false, err
	}
	return saved, false, nil
}

func (s *Service) validateReply(ctx context.Context, message models.MainConversationMessage, targetID string) (models.MainConversationMessage, error) {
	if message.ID == targetID {
		return models.MainConversationMessage{}, status_error.ChatReplyTargetUnavailable
	}
	origin, err := s.store.Message(ctx, message.ConversationID, targetID)
	if err != nil {
		return origin, err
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
	publicReportQuote := userReply && origin.SourceReadOnly && origin.IsReadablePublication() && !origin.AdmissionPending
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
	if !origin.AdmissionPending {
		return origin, nil
	}
	if !message.IsReadablePublication() || origin.SourceExecutionID != message.SourceExecutionID {
		return origin, status_error.ChatReplyTargetUnavailable
	}
	// 到达领域发布端口的同一执行已经过宿主回合授权。
	return s.store.ConfirmUserAdmission(ctx, origin.ConversationID, origin.ID)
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
	// 公开输入携带资源时可由同一个伙伴的新工单接收引用，不能转给其他伙伴或旧工单。
	return !message.DefaultConversation && previous.WakerID == current.WakerID &&
		message.SourceExecutionID == message.ID && RoutedWorkTicketID(current.ScopeKey) == message.ID, nil
}
