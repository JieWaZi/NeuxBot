package im

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	protocol "github.com/JieWaZi/NeuxBot/server/internal/im"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/channel"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
)

func (s *Service) route(ctx context.Context, input models.IMInbox) (bool, error) {
	command, args := parseCommand(input.Content)
	selectedLinkID := ""
	var inspectedApproved bool
	var inspectedActiveLinkID string
	var unreadableConfiguration *controllers.IMConversationConfigurationError
	if command == "" {
		binding, err := s.config.Store.Binding(ctx, input.BindingID)
		if err != nil {
			return false, err
		}
		inspectedApproved = binding.State == constants.IMBindingStateApproved
		inspectedActiveLinkID = binding.ActiveLinkID
		if inspectedApproved {
			selectedLinkID, err = s.incomingConversation(ctx, input, binding)
			if err != nil && !errors.As(err, &unreadableConfiguration) {
				return false, err
			}
		}
	}
	var advanced bool
	err := s.WithBinding(ctx, input.BindingID, func(ctx context.Context, binding models.IMBinding) error {
		advanced = true
		if binding.State == constants.IMBindingStateRejected {
			input.State = constants.IMInboxStateSkipped
			input.ErrorCode = "IMChatNotAuthorized"
			return s.config.Store.UpdateInbox(ctx, input)
		}
		if binding.State != constants.IMBindingStateApproved {
			advanced = false
			return nil
		}
		// 活动对话在事务外检查，选择变化后保留收件等待下一次路由。
		if command == "" && (!inspectedApproved || binding.ActiveLinkID != inspectedActiveLinkID) {
			advanced = false
			return nil
		}
		if unreadableConfiguration != nil {
			return s.rejectInput(ctx, input, unreadableConfiguration)
		}
		if command != "" && !allowedCommand(binding, input.SenderID, command) {
			return s.finishInput(ctx, input, binding, "此命令需要该聊天的管理员操作。")
		}
		switch command {
		case "/help":
			return s.finishInput(ctx, input, binding, "发送消息即可开始工作。\n/new 新建对话\n/new managed 在受管工作区新建对话\n/list 查看当前聊天的对话\n/use <对话编号> 切换对话\n/status 查看当前状态\n/stop 停止当前工作\n/approve <审批编号> <选项编号> 处理工具审批\n/answer <问答编号> <JSON答案> 回答简单表单\n群内新建、切换、停止和审批由聊天管理员操作。")
		case "/new":
			if args == "managed" {
				id := protocol.StableID("link", input.ID)
				if err := s.createConversationLink(ctx, id, binding, "受管工作区", true); err != nil {
					return err
				}
				return s.finishInput(ctx, input, binding, "已准备受管工作区。发送消息即可开始新对话。")
			}
			if args != "" {
				return s.finishInput(ctx, input, binding, "请使用 /new 或 /new managed。")
			}
			if err := s.selectConversation(ctx, binding, ""); err != nil {
				return err
			}
			return s.finishInput(ctx, input, binding, "已准备新对话。下一条工作消息会开始独立对话。")
		case "/list":
			links, err := s.config.Store.Links(ctx, binding.ID)
			if err != nil {
				return err
			}
			text := "当前聊天的对话："
			shown := 0
			for _, link := range links {
				if link.ChatID == "" || !supportsConversationInput(link) {
					continue
				}
				text += "\n" + link.ID[:8] + " · " + link.Title
				shown++
				if shown == 20 {
					break
				}
			}
			return s.finishInput(ctx, input, binding, text)
		case "/use":
			selected, err := s.findLink(ctx, binding.ID, strings.TrimSpace(args))
			if hasCode(err, status_error.IMResourceNotFound) || hasCode(err, status_error.IMConfigurationConflict) {
				return s.finishInput(ctx, input, binding, "未找到该聊天内唯一匹配的对话编号，请用 /list 查看。")
			}
			if err != nil {
				return err
			}
			err = s.selectConversation(ctx, binding, selected.ID)
			if hasCode(err, status_error.IMConfigurationInvalid) {
				return s.finishInput(ctx, input, binding, "该对话已停止接收消息。请发送工作消息或使用 /new 开启新对话。")
			}
			if err != nil {
				return err
			}
			return s.finishInput(ctx, input, binding, "已切换到："+selected.Title)
		}
		linkID := binding.ActiveLinkID
		if command == "" {
			linkID = selectedLinkID
		} else if input.QuoteMessageID != "" && (command == "/approve" || command == "/answer") {
			quoted, err := s.config.Store.QuoteLink(ctx, binding.ID, input.QuoteMessageID)
			if err != nil {
				return err
			}
			if quoted == "" {
				return s.finishInput(ctx, input, binding, "无法定位引用消息所属的对话，请在 NeuxBot 处理。")
			}
			linkID = quoted
		}
		if linkID == "" && command != "" {
			return s.finishInput(ctx, input, binding, "当前还没有实际对话。发送工作消息即可创建。")
		}
		if linkID == "" {
			linkID = protocol.StableID("link", input.ID)
			if err := s.createConversationLink(ctx, linkID, binding, shortTitle(input.Content), false); err != nil {
				if hasCode(err, status_error.ChannelNotFound) || hasCode(err, status_error.ChannelLeadInvalid) || hasCode(err, status_error.ProjectNotFound) {
					return s.rejectInput(ctx, input, err)
				}
				return err
			}
		}
		input.LinkID = linkID
		input.ExecutionID = protocol.StableID("execution", input.ID)
		input.State = constants.IMInboxStateRouted
		return s.config.Store.UpdateInbox(ctx, input)
	})
	return advanced && err == nil, err
}

// createConversationLink 保存本次讨论的实际配置，再将其设为活动对话。
func (s *Service) createConversationLink(ctx context.Context, id string, binding models.IMBinding, title string, managed bool) error {
	config := models.IMConversationConfiguration{
		WakerID: binding.WakerID, ChannelID: binding.ChannelID, ProjectID: binding.ProjectID,
		WorkingDirectory: binding.WorkingDirectory, Options: binding.Options,
	}
	if managed {
		config.ProjectID, config.WorkingDirectory = "", ""
	}
	if err := s.freezeTeamConversation(ctx, &config); err != nil {
		return err
	}
	if err := s.config.Store.SaveLink(ctx, models.IMConversationLink{ID: id, BindingID: binding.ID, Title: title, Configuration: config}); err != nil {
		return err
	}
	return s.config.Store.SetBindingActiveLink(ctx, binding.ID, id)
}

// incomingConversation 只延续仍存在的实际会话，失效引用由本次新输入开始独立对话。
func (s *Service) incomingConversation(ctx context.Context, input models.IMInbox, binding models.IMBinding) (string, error) {
	linkID := binding.ActiveLinkID
	if input.QuoteMessageID != "" {
		quoted, err := s.config.Store.QuoteLink(ctx, binding.ID, input.QuoteMessageID)
		if err != nil {
			return "", err
		}
		if quoted != "" {
			linkID = quoted
		}
	}
	if linkID == "" {
		return "", nil
	}
	link, err := s.config.Store.Link(ctx, linkID)
	if hasCode(err, status_error.IMResourceNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if link.BindingID != binding.ID {
		return "", status_error.IMResourceNotFound
	}
	allowed, err := s.conversationActorAllowed(ctx, link)
	if err != nil {
		return "", err
	}
	if !allowed {
		// 受管草稿尚未写入来源，与负责人的项目无绑定；派发可在原收件上重选负责人。
		if !link.Retired && link.ChatID == "" && link.ThreadID == "" && link.Configuration.ChannelID != "" &&
			link.Configuration.ProjectID == "" && link.Configuration.WorkingDirectory == "" {
			return link.ID, nil
		}
		return "", nil
	}
	exists, err := s.conversationExists(ctx, link)
	if err != nil || !exists {
		return "", err
	}
	return linkID, nil
}

// supportsConversationInput 判断关联是否使用当前标准 Chat 的接纳方式。
func supportsConversationInput(link models.IMConversationLink) bool {
	return !link.Retired && link.ThreadID == "" && (link.Configuration.ChannelID == "" || link.Configuration.WakerID != "")
}

// conversationActorAllowed 判断原关联能否继续接收新工作。
func (s *Service) conversationActorAllowed(ctx context.Context, link models.IMConversationLink) (bool, error) {
	if !supportsConversationInput(link) {
		return false, nil
	}
	teamID := link.Configuration.ChannelID
	if teamID == "" {
		return true, nil
	}
	if s.config.Channels == nil {
		return false, status_error.ChannelLeadInvalid
	}
	team, err := s.config.Channels.Get(ctx, teamID)
	if hasCode(err, status_error.ChannelNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if team.AuthorizesWorkActor(link.Configuration.WakerID, nil) {
		return true, nil
	}
	members, err := s.config.Channels.ListMembers(ctx, teamID)
	if err != nil {
		return false, err
	}
	return team.AuthorizesWorkActor(link.Configuration.WakerID, members), nil
}

// conversationExists 区分尚未首发、明确删除与真实查询失败，不把后者当新建依据。
func (s *Service) conversationExists(ctx context.Context, link models.IMConversationLink) (bool, error) {
	if link.ChatID == "" {
		return true, nil
	}
	// 真实日志才拥有会话存在性；不能把可重建的 SQLite 查询投影缺失当作删除。
	if _, err := s.config.Chats.CountUserMessages(ctx, link.ChatID); err != nil {
		if hasCode(err, status_error.ChatNotFound) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

// unavailableIMChatLog 区分指定 Chat 的局部读取故障和共享存储错误。
func unavailableIMChatLog(err error, chatID string) bool {
	var failure *chatstorage.LogReadError
	if errors.As(err, &failure) {
		return failure.ChatID != "" && (chatID == "" || failure.ChatID == chatID)
	}
	return hasCode(err, status_error.ChatLogCorrupted)
}

func parseCommand(text string) (string, string) {
	text = strings.Trim(text, constants.IMCommandWhitespace)
	if !strings.HasPrefix(text, "/") {
		return "", ""
	}
	parts := strings.SplitN(text, " ", 2)
	command := strings.ToLower(parts[0])
	args := ""
	if len(parts) > 1 {
		args = strings.Trim(parts[1], constants.IMCommandWhitespace)
	}
	return command, args
}
func allowedCommand(binding models.IMBinding, sender, command string) bool {
	if binding.Kind == constants.IMChatKindDirect || command == "/help" || command == "/list" || command == "/status" {
		return true
	}
	for _, controller := range binding.ControllerIDs {
		if controller != "" && controller == sender {
			return true
		}
	}
	return false
}
func shortTitle(content string) string {
	value := []rune(strings.TrimSpace(content))
	if len(value) > 40 {
		value = value[:40]
	}
	return string(value)
}
func (s *Service) findLink(ctx context.Context, bindingID, prefix string) (models.IMConversationLink, error) {
	links, err := s.config.Store.Links(ctx, bindingID)
	if err != nil {
		return models.IMConversationLink{}, err
	}
	var found *models.IMConversationLink
	if len(prefix) < 8 {
		return models.IMConversationLink{}, status_error.IMResourceNotFound
	}
	for index := range links {
		if links[index].ChatID != "" && strings.HasPrefix(links[index].ID, prefix) {
			if found != nil {
				return models.IMConversationLink{}, status_error.IMConfigurationConflict
			}
			found = &links[index]
		}
	}
	if found == nil {
		return models.IMConversationLink{}, status_error.IMResourceNotFound
	}
	return *found, nil
}

func (s *Service) finishInput(ctx context.Context, input models.IMInbox, binding models.IMBinding, content string) error {
	if _, err := s.CreateDelivery(ctx, DeliveryRequest{RequestID: "input:" + input.ID, TargetID: binding.ID, Content: content, LinkID: input.LinkID}); err != nil {
		return err
	}
	input.State = constants.IMInboxStateProcessed
	return s.config.Store.UpdateInbox(ctx, input)
}

func (s *Service) dispatch(input models.IMInbox) {
	inputKey := "input:" + input.ID
	key := inputKey
	command, _ := parseCommand(input.Content)
	if command == "" {
		key = "link:" + input.LinkID
	}
	s.life.Lock()
	if s.ctx.Err() != nil || s.dispatching[key] || s.dispatching[inputKey] {
		s.life.Unlock()
		return
	}
	s.dispatching[key] = true
	s.dispatching[inputKey] = true
	s.dispatchConnections[input.ConnectionID]++
	s.workers.Add(1)
	s.life.Unlock()
	go func() {
		defer s.workers.Done()
		defer func() {
			s.life.Lock()
			delete(s.dispatching, key)
			delete(s.dispatching, inputKey)
			s.dispatchConnections[input.ConnectionID]--
			if s.dispatchConnections[input.ConnectionID] == 0 {
				delete(s.dispatchConnections, input.ConnectionID)
			}
			s.life.Unlock()
		}()
		if err := s.accept(s.ctx, &input); err != nil {
			if s.ctx.Err() != nil || hasCode(err, status_error.ChatHasActiveExecution) || hasCode(err, status_error.CreateRequestInProgress) {
				return
			}
			if command == "" && hasCode(err, status_error.DatabaseBusy) {
				return
			}
			if settleErr := s.rejectInput(s.ctx, input, err); settleErr != nil {
				logx.Errorf("im input failure commit failed: input_id=%s error=%v", input.ID, settleErr)
			}
		}
	}()
}

// rejectInput 原子地结算拒收和失败回信，提交失败时由 Inbox 保留原输入。
func (s *Service) rejectInput(ctx context.Context, input models.IMInbox, cause error) error {
	wasRouted := input.State == constants.IMInboxStateRouted
	input.State = constants.IMInboxStateFailed
	input.ErrorCode = errorCode(cause)
	return s.config.Transactions.Transaction(ctx, func(tx context.Context) error {
		if wasRouted {
			routed, err := s.config.Store.InboxIsRouted(tx, input.ID, input.LinkID)
			if err != nil || !routed {
				return err
			}
		}
		if !hasCode(cause, status_error.IMChatNotAuthorized) {
			_, err := s.createDelivery(tx, rejectedInputDelivery(input.ID, input.BindingID, input.LinkID, input.ErrorCode), s.approvedDeliveryBinding)
			if err != nil && !hasCode(err, status_error.IMChatNotAuthorized) && !hasCode(err, status_error.IMResourceNotFound) {
				return err
			}
		}
		return s.config.Store.UpdateInbox(tx, input)
	})
}

// rejectedInputDelivery 为同一收件生成稳定的失败回执，沿用原对话而非当前活动对话。
func rejectedInputDelivery(inputID, bindingID, linkID, code string) DeliveryRequest {
	content := "本次工作未能接纳，请在 NeuxBot 查看配置或失败详情。原因：" + code
	if code == status_error.ProjectNotFound.Key() {
		content = "本次工作未能接纳：所选项目已不存在或不属于当前执行伙伴。请在 NeuxBot 修改项目，或用 /new managed 在受管工作区开始新对话。"
	}
	if code == status_error.ChatLogError.Key() || code == status_error.ChatLogCorrupted.Key() {
		content = "本次工作未能接纳。原对话日志无法读取，请使用 /new 开始新对话。"
	}
	if code == status_error.IMConfigurationInvalid.Key() {
		content = "本次工作未能接纳。请在 NeuxBot 核对聊天设置，或使用 /new 开始新对话。"
	}
	return DeliveryRequest{
		RequestID: "input-failed:" + inputID, TargetID: bindingID, LinkID: linkID,
		Content: content,
	}
}

// RecordTeamLeadInputFailure 在团队结算事务中登记已接纳队列输入的失败投递。
// 此路径只写纯文本 Outbox，平台发送仍由 IM 后台拥有。
func (s *Service) RecordTeamLeadInputFailure(ctx context.Context, thread models.ChannelThread, input models.ChannelLeadInput, code string) error {
	link, err := s.config.Store.Link(ctx, input.Payload.IMReplyLinkID)
	if hasCode(err, status_error.IMResourceNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if link.ThreadID != thread.ID || link.ChatID != thread.LeadChatID {
		return nil
	}
	_, err = s.createDelivery(ctx, rejectedInputDelivery(input.Payload.SubmissionID, link.BindingID, link.ID, code), s.approvedDeliveryBinding)
	if hasCode(err, status_error.IMChatNotAuthorized) || hasCode(err, status_error.IMResourceNotFound) {
		return nil
	}
	return err
}

func (s *Service) accept(ctx context.Context, input *models.IMInbox) error {
	command, args := parseCommand(input.Content)
	link, err := s.config.Store.Link(ctx, input.LinkID)
	if err != nil {
		var unreadableConfiguration *controllers.IMConversationConfigurationError
		if command == "" && errors.As(err, &unreadableConfiguration) && unreadableConfiguration.LinkID == input.LinkID {
			// 已路由输入可能已有权威接纳回执。等待原配置恢复后再按原身份核对。
			return nil
		}
		return err
	}
	if link.BindingID != input.BindingID {
		return status_error.IMChatNotAuthorized
	}
	if command == "" {
		if !link.Retired && (supportsConversationInput(link) || s.config.Threads != nil) && s.restoreAdmission(ctx, *input, link) {
			return nil
		}
		routed, err := s.config.Store.InboxIsRouted(ctx, input.ID, link.ID)
		if err != nil || !routed {
			return err
		}
	}
	binding, err := s.config.Store.Binding(ctx, input.BindingID)
	if err != nil {
		return err
	}
	if binding.State != constants.IMBindingStateApproved {
		return status_error.IMChatNotAuthorized
	}
	if err := s.config.Store.ReadInboxFiles(ctx, input); err != nil {
		if hasCode(err, status_error.IMFileInvalid) {
			return err
		}
		// 公共密钥或存储暂不可用时保留原收件，不能误结算为单条附件失败。
		logx.Warnf("im inbox attachment read deferred: input_id=%s error=%v", input.ID, err)
		return nil
	}
	teamID := link.Configuration.ChannelID
	allowed, err := s.conversationActorAllowed(ctx, link)
	if err != nil {
		return err
	}
	if command != "" && !allowed {
		return s.finishInput(ctx, *input, binding, "当前对话已停止接收消息。发送工作消息即可开始新对话。")
	}
	exists := false
	if allowed {
		exists, err = s.conversationExists(ctx, link)
		if err != nil {
			return err
		}
	}
	if !exists {
		if command != "" {
			return s.finishInput(ctx, *input, binding, "当前对话已不存在。发送工作消息即可开始新对话。")
		}
		if !allowed && teamID != "" {
			// 负责人失去团队权限时，下一会话重新冻结现任负责人。
			link.Configuration.WakerID = ""
		}
		link, err = s.replaceMissingConversation(ctx, input, link)
		if err != nil {
			return err
		}
	}
	if command != "" {
		return s.executeCommand(ctx, *input, binding, link, command, args)
	}
	if link.ChatID == "" {
		if err := s.validateTeamProject(ctx, link.Configuration); err != nil {
			return err
		}
	}
	if err := s.downloadInput(ctx, input); err != nil {
		return err
	}
	if teamID != "" && len(input.Files) != 0 {
		allowed, err := s.conversationActorAllowed(ctx, link)
		if err != nil {
			return err
		}
		if !allowed {
			return status_error.CreateRequestInProgress
		}
	}
	boundary := s.bindingAdmission(link)
	options := link.Configuration.Options
	workInput := execution.WorkInput{Actor: string(constants.ChannelMessageActorUser), SubmissionID: input.ID, Content: input.Content, IMReplyLinkID: link.ID}
	if strings.TrimSpace(workInput.Content) == "" {
		workInput.Content = "Process the attached files."
	}
	for _, file := range input.Files {
		workInput.Attachments = append(workInput.Attachments, execution.AttachmentInput{SourcePath: file.Path})
	}
	// 新建伙伴对话在进入 Core 前已有稳定身份；从接纳前一直保护到关联和 inbox 一起提交。
	targetChatID := link.ChatID
	if targetChatID == "" {
		targetChatID = initialConversationChatID(link)
	}
	release, err := chatstorage.AcquireReferences(s.config.DataDirectory, targetChatID)
	if err != nil {
		return err
	}
	defer release()
	intent := execution.WorkIntent{ExecutionID: input.ExecutionID, Input: workInput, Admission: constants.ExecutionAdmissionCommitBeforeDispatch, AdmissionBoundary: boundary, Options: execution.WorkOptions{ConfigurationResolved: true, RuntimeID: options.RuntimeID, AccountID: options.AccountID, Model: options.Model, Reasoning: options.Reasoning, Fast: options.Fast, PermissionLevel: options.PermissionLevel}}
	if link.ChatID == "" {
		intent.ClientRequestID = link.ID
		intent.Chat.Create = &execution.CreateChatSpec{WakerID: link.Configuration.WakerID, TeamID: link.Configuration.ChannelID, ProjectID: link.Configuration.ProjectID, WorkingDirectory: link.Configuration.WorkingDirectory}
	} else {
		intent.Chat.ChatID = link.ChatID
	}
	accepted, err := s.config.Executions.Start(ctx, intent)
	if err != nil {
		return s.reconcileAdmission(ctx, *input, link, err)
	}
	link.ChatID = accepted.Chat.ID
	input.ExecutionID = accepted.Execution.ID
	s.persistAcceptedInput(ctx, *input, link)
	return nil
}

// freezeTeamConversation 把团队负责人的执行设置写入新会话的冻结配置。
func (s *Service) freezeTeamConversation(ctx context.Context, config *models.IMConversationConfiguration) error {
	if config.ChannelID == "" || config.WakerID != "" {
		return s.validateTeamProject(ctx, *config)
	}
	if s.config.Channels == nil {
		return status_error.ChannelLeadInvalid
	}
	team, err := s.config.Channels.Get(ctx, config.ChannelID)
	if err != nil {
		return err
	}
	members, err := s.config.Channels.ListMembers(ctx, team.ID)
	if err != nil {
		return err
	}
	for _, member := range members {
		if member.WakerID == team.LeadWakerID {
			config.WakerID = member.WakerID
			config.Options = models.IMExecutionOptions{RuntimeID: member.RuntimeID, AccountID: member.AccountID, Model: member.Model, Reasoning: member.Reasoning, Fast: member.Fast, PermissionLevel: member.PermissionLevel}
			return s.validateTeamProject(ctx, *config)
		}
	}
	return status_error.ChannelLeadInvalid
}

// validateTeamProject 核对团队绑定明确选中的工作区项目仍有效。
func (s *Service) validateTeamProject(ctx context.Context, config models.IMConversationConfiguration) error {
	if config.ChannelID == "" || config.ProjectID == "" {
		return nil
	}
	if s.config.Projects == nil {
		return status_error.IMConfigurationInvalid
	}
	_, err := s.config.Projects.Get(ctx, config.ProjectID)
	return err
}

// bindingAdmission 把授权检查与接纳提交放在同一边界，准备与派发均在边界外执行。
func (s *Service) bindingAdmission(link models.IMConversationLink) execution.AdmissionBoundary {
	return func(ctx context.Context, commit func(context.Context) error) error {
		if teamID := link.Configuration.ChannelID; teamID != "" {
			locked, release, err := teamwork.Acquire(ctx, teamID)
			if err != nil {
				return err
			}
			defer release()
			ctx = locked
		}
		s.gate.Lock()
		defer s.gate.Unlock()
		binding, err := s.config.Store.Binding(ctx, link.BindingID)
		if err != nil {
			return err
		}
		if binding.State != constants.IMBindingStateApproved {
			return status_error.IMChatNotAuthorized
		}
		if link.Configuration.ChannelID != "" {
			allowed, err := s.conversationActorAllowed(ctx, link)
			if err != nil {
				return err
			}
			if !allowed {
				return status_error.CreateRequestInProgress
			}
			if link.ChatID == "" {
				if err := s.validateTeamProject(ctx, link.Configuration); err != nil {
					return err
				}
			}
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return commit(ctx)
	}
}

// reconcileAdmission 在接纳入口报错时先核对它是否已提交工作。
func (s *Service) reconcileAdmission(ctx context.Context, input models.IMInbox, link models.IMConversationLink, rejection error) error {
	if ctx.Err() == nil && s.restoreAdmission(ctx, input, link) {
		return nil
	}
	if link.Configuration.ChannelID != "" && (hasCode(rejection, status_error.AgentOperationForbidden) || hasCode(rejection, status_error.ChannelNotFound)) {
		allowed, err := s.conversationActorAllowed(ctx, link)
		if err != nil {
			return err
		}
		if !allowed {
			return status_error.CreateRequestInProgress
		}
	}
	return rejection
}

// restoreAdmission 先恢复既有接纳。回执暂不可读时，保留收件供后续重试。
func (s *Service) restoreAdmission(ctx context.Context, input models.IMInbox, link models.IMConversationLink) bool {
	previous := link
	found, err := s.readAdmission(ctx, &input, &link)
	if err != nil {
		if supportsConversationInput(previous) && link.ChatID != "" && hasCode(err, status_error.ChatLogCorrupted) && unavailableIMChatLog(err, link.ChatID) {
			if err := s.retireCorruptAdmission(ctx, input, previous); err != nil {
				logx.Warnf("im corrupt admission settlement pending: input_id=%s link_id=%s error_code=%s", input.ID, input.LinkID, errorCode(err))
			}
			return true
		}
		logx.Warnf("im admission receipt check pending: input_id=%s link_id=%s error_code=%s", input.ID, input.LinkID, errorCode(err))
		return true
	}
	if !found {
		return false
	}
	s.persistAcceptedInput(ctx, input, link)
	return true
}

// retireCorruptAdmission 保留原输入的未知结果，从新关联继续处理尚未派发的后续输入。
func (s *Service) retireCorruptAdmission(ctx context.Context, input models.IMInbox, previous models.IMConversationLink) error {
	return s.WithBinding(ctx, input.BindingID, func(tx context.Context, binding models.IMBinding) error {
		retired, err := s.config.Store.RetireAdmissionLink(tx, previous, input.ID)
		if err != nil || !retired {
			return err
		}
		if binding.State == constants.IMBindingStateApproved {
			replacement := models.IMConversationLink{
				ID: protocol.StableID("link", previous.ID, input.ID), BindingID: binding.ID,
				Title: previous.Title, Configuration: previous.Configuration,
			}
			if err := s.config.Store.SaveLink(tx, replacement); err != nil {
				return err
			}
			if binding.ActiveLinkID == previous.ID {
				if err := s.config.Store.SetBindingActiveLink(tx, binding.ID, replacement.ID); err != nil {
					return err
				}
			}
			if err := s.config.Store.MoveUnadmittedLinkInputs(tx, input, replacement.ID); err != nil {
				return err
			}
			if _, err := s.createDelivery(tx, DeliveryRequest{
				RequestID: "input-failed:" + input.ID, TargetID: binding.ID, LinkID: previous.ID,
				Content: "原对话日志已损坏，无法核对这条消息是否已执行。请在 NeuxBot 核对原结果，后续消息将在新对话中继续。",
			}, s.approvedDeliveryBinding); err != nil {
				return err
			}
		}
		input.State = constants.IMInboxStateFailed
		input.ErrorCode = status_error.ChatLogCorrupted.Key()
		return s.config.Store.UpdateInbox(tx, input)
	})
}

// readAdmission 只读取与原收件身份一致的权威接纳回执。
func (s *Service) readAdmission(ctx context.Context, input *models.IMInbox, link *models.IMConversationLink) (bool, error) {
	if link.ThreadID != "" {
		queued, found, err := s.config.Threads.GetLeadInput(ctx, channel.LeadInputID(link.ThreadID, input.ID))
		if err != nil || !found || queued.Payload.SubmissionID != input.ID || queued.Payload.IMReplyLinkID != link.ID {
			return false, err
		}
		input.ExecutionID = queued.LeadExecutionID
	} else {
		var initializing bool
		if link.Configuration.ChannelID != "" && link.Configuration.WakerID == "" {
			thread, found, err := s.config.Threads.GetByClientRequestID(ctx, link.Configuration.ChannelID, link.ID)
			if err != nil || !found {
				return false, err
			}
			initializing = thread.ReadyAt == nil
			link.ChatID, link.ThreadID = thread.LeadChatID, thread.ID
		} else if link.ChatID == "" {
			link.ChatID = initialConversationChatID(*link)
		}
		receipt, err := s.config.Chats.ReadSubmission(ctx, link.ChatID, input.ID)
		if hasCode(err, status_error.ChatNotFound) {
			return false, nil
		}
		if err != nil || receipt == nil || receipt.IMReplyLinkID != link.ID {
			return false, err
		}
		if initializing {
			if err := s.config.Teams.ReconcileThread(ctx, link.ThreadID); err != nil {
				return false, err
			}
		}
		input.ExecutionID = receipt.ID
	}
	return true, nil
}

func initialConversationChatID(link models.IMConversationLink) string {
	return (requestidempotency.Identity{ID: link.ID}).ResourceID("chat", link.Configuration.WakerID)
}

// persistAcceptedInput 原子提交接纳关联。失败时保留原收件及幂等键，由下一次派发补齐。
func (s *Service) persistAcceptedInput(ctx context.Context, input models.IMInbox, link models.IMConversationLink) {
	input.State = constants.IMInboxStateAccepted
	if err := s.config.Transactions.Transaction(ctx, func(ctx context.Context) error {
		if err := s.config.Store.UpdateLink(ctx, link); err != nil {
			return err
		}
		return s.config.Store.UpdateInbox(ctx, input)
	}); err != nil && ctx.Err() == nil {
		logx.Warnf("im admitted input linkage pending: input_id=%s link_id=%s execution_id=%s error_code=%s", input.ID, link.ID, input.ExecutionID, errorCode(err))
	}
}

// replaceMissingConversation 为接纳前失效的排队输入冻结独立关联，保留原配置及历史收据。
func (s *Service) replaceMissingConversation(ctx context.Context, input *models.IMInbox, previous models.IMConversationLink) (models.IMConversationLink, error) {
	linkID := protocol.StableID("link", previous.ID, input.ID)
	var replacement models.IMConversationLink
	err := s.WithBinding(ctx, input.BindingID, func(ctx context.Context, binding models.IMBinding) error {
		if binding.State != constants.IMBindingStateApproved {
			return status_error.IMChatNotAuthorized
		}
		var err error
		replacement, err = s.config.Store.Link(ctx, linkID)
		if hasCode(err, status_error.IMResourceNotFound) {
			replacement = models.IMConversationLink{ID: linkID, BindingID: binding.ID, Title: shortTitle(input.Content), Configuration: previous.Configuration}
			if err := s.freezeTeamConversation(ctx, &replacement.Configuration); err != nil {
				return err
			}
			if err := s.config.Store.SaveLink(ctx, replacement); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		// /new 或显式切换后仍处理原排队输入，但不能把当前选择切回旧工作的替代对话。
		if binding.ActiveLinkID == previous.ID {
			if err := s.config.Store.SetBindingActiveLink(ctx, binding.ID, linkID); err != nil {
				return err
			}
		}
		input.LinkID = replacement.ID
		return s.config.Store.UpdateInbox(ctx, *input)
	})
	return replacement, err
}

func (s *Service) downloadInput(ctx context.Context, input *models.IMInbox) error {
	if len(input.Files) == 0 {
		return nil
	}
	connection, err := s.config.Store.Connection(ctx, input.ConnectionID)
	if err != nil {
		return err
	}
	platform := s.config.Platforms[connection.Platform]
	if platform == nil {
		return status_error.IMConfigurationInvalid
	}
	directory := filepath.Join(s.config.DataDirectory, constants.IMFilesDirectoryName, "inbox", input.ID)
	if err := os.MkdirAll(directory, 0700); err != nil {
		return status_error.IMFileInvalid
	}
	for index := range input.Files {
		file := &input.Files[index]
		if file.Path != "" {
			continue
		}
		value, err := platform.Download(ctx, connection, input.ExternalMessageID, *file)
		if err != nil {
			return err
		}
		file.Name = protocol.SafeFilename(file.Name)
		file.Path = filepath.Join(directory, fmt.Sprintf("%02d-%s", index, file.Name))
		if err := os.WriteFile(file.Path, value, 0600); err != nil {
			return status_error.IMFileInvalid
		}
		file.AESKey = ""
	}
	return s.config.Store.UpdateInbox(ctx, *input)
}

func (s *Service) executeCommand(ctx context.Context, input models.IMInbox, binding models.IMBinding, link models.IMConversationLink, command, args string) error {
	if !allowedCommand(binding, input.SenderID, command) {
		return s.finishInput(ctx, input, binding, "此命令需要聊天管理员操作。")
	}
	switch command {
	case "/status":
		if link.ChatID == "" {
			return s.finishInput(ctx, input, binding, "对话正在准备，工作尚未接纳。")
		}
		summary, err := s.config.Chats.GetChatSummary(ctx, link.ChatID)
		if err != nil {
			return err
		}
		state := "空闲"
		if summary.Chat.ActiveExecutionID != "" {
			state = "执行中"
		}
		if len(summary.Chat.PendingApprovals) > 0 {
			state = "等待工具审批"
		}
		if len(summary.Chat.PendingElicitations) > 0 {
			state = "等待补充信息"
		}
		if link.ThreadID != "" {
			pending, members, err := s.config.Teams.ListPendingInteractions(ctx, link.ThreadID)
			if err != nil {
				return err
			}
			tasks, err := s.config.TeamTasks.ListByThread(ctx, link.ThreadID)
			if err != nil {
				return err
			}
			running, waiting := 0, 0
			for _, task := range tasks {
				switch task.Status {
				case constants.ChannelTaskStatusInProgress:
					running++
				case constants.ChannelTaskStatusPending:
					waiting++
				}
			}
			state += fmt.Sprintf("\n团队：%d 项任务运行中，%d 项待派发，%d 项待交互，%d 位成员。", running, waiting, len(pending), len(members))
		}
		return s.finishInput(ctx, input, binding, link.Title+"\n状态："+state)
	case "/stop":
		if link.ThreadID != "" {
			err := s.config.Teams.StopWork(ctx, link.Configuration.ChannelID, link.ThreadID)
			if err != nil {
				return err
			}
		} else if link.ChatID != "" {
			if err := s.config.Executions.Cancel(link.ChatID); err != nil {
				return err
			}
		} else {
			stopped, err := s.stopUnlinkedConversation(ctx, link)
			if err != nil {
				return err
			}
			if !stopped {
				return s.finishInput(ctx, input, binding, "当前没有正在执行的工作。对话仍可继续。")
			}
		}
		return s.finishInput(ctx, input, binding, "已停止当前工作，对话仍可继续。")
	case "/approve", "/answer":
		return s.resolveInteraction(ctx, input, binding, link, command, args)
	default:
		return s.finishInput(ctx, input, binding, "无法识别该命令，请发送 /help 查看可用命令。")
	}
}

// stopUnlinkedConversation 用标准 Chat 的首发事实定位执行，IM 关联回写可能晚于派发。
func (s *Service) stopUnlinkedConversation(ctx context.Context, link models.IMConversationLink) (bool, error) {
	chatID := initialConversationChatID(link)
	state, err := s.config.Chats.ReadInitialExecution(ctx, chatID)
	if hasCode(err, status_error.ChatNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	initial := state.InitialExecution
	if initial == nil || initial.IMReplyLinkID != link.ID || initial.SubmissionID == "" ||
		initial.ID != state.Chat.ActiveExecutionID {
		return false, nil
	}
	wait, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := s.config.Executions.CancelExecutionAndWait(wait, chatID, initial.ID); err != nil {
		return false, err
	}
	return true, nil
}
