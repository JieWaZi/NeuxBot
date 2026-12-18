package global

import (
	"cmp"
	"context"
	"encoding/json"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
)

// partnerDirectoryBinding 与发件共用公开输入授权，私有续聊和伙伴来信都不能借此查询或转发。
func partnerDirectoryBinding(turn models.MainConversationTurn, publicID string) capability.Binding {
	return capability.Binding{
		Operation: constants.ConversationPartnersListOperation,
		Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
			if publicID == "" {
				return capability.Result{}, status_error.AgentOperationForbidden
			}
			from, err := MainConversationService.DefaultDispatchOrigin(ctx, turn, publicID)
			if err != nil {
				return capability.Result{}, err
			}
			if from.Message.PartnerWakerID != "" || from.Message.RemovedAt != 0 {
				return capability.Result{}, status_error.AgentOperationForbidden
			}
			var page struct {
				// Query 是当前需要匹配的伙伴名称或职责。
				Query string `json:"query"`
				// Offset 是前页返回的原始名录偏移，过滤自身和未建档伙伴后仍按原页推进。
				Offset int `json:"offset"`
			}
			if err := capability.DecodeParams(req.Params, &page); err != nil {
				return capability.Result{}, err
			}
			const limit = 32
			partners, err := WakerControllerManager.List(ctx, page.Query, limit+1, page.Offset)
			if err != nil {
				return capability.Result{}, err
			}
			data := map[string]any{}
			if len(partners) > limit {
				partners = partners[:limit]
				data["nextOffset"] = page.Offset + limit
			}
			items := make([]map[string]string, 0, len(partners))
			for _, partner := range partners {
				if partner.ID != turn.Work.WakerID && partner.OnboardingStatus != constants.WakerOnboardingStatusPending {
					items = append(items, map[string]string{"partnerId": partner.ID, "name": partner.Name, "role": partner.RoleName})
				}
			}
			data["items"] = items
			return capability.Result{Data: data}, nil
		},
	}
}

// partnerMessageBinding 只允许个人默认会话代本轮公开用户输入发信。回信地址由宿主保存。
func partnerMessageBinding(queue *mainconversation.InputQueue, turn models.MainConversationTurn, publicID string) capability.Binding {
	work, executionID := turn.Work, turn.ExecutionID
	sentID := func(key string) string {
		return (requestidempotency.Identity{ID: executionID}).ResourceID(constants.ConversationMessageSendOperation, key)
	}
	receipt := func(sent models.MainConversationMessage, replay bool) (capability.Result, error) {
		if sent.Role != constants.MainConversationPartnerSentRole || sent.SourceChatID != work.WorkChatID ||
			sent.SourceExecutionID != executionID || sent.SourceWakerID != work.WakerID || sent.PartnerMessageID == "" {
			return capability.Result{}, status_error.AgentReceiptNotFound
		}
		return capability.Result{CommandID: sent.ID, Replayed: replay, Data: map[string]any{
			"messageId": sent.ID, "partnerId": sent.PartnerWakerID, "inboxMessageId": sent.PartnerMessageID, "status": "delivered",
		}}, nil
	}
	return capability.Binding{
		Operation: constants.ConversationMessageSendOperation,
		Receipt: func(ctx context.Context, key string) (capability.Result, error) {
			if publicID == "" {
				return capability.Result{}, status_error.AgentOperationForbidden
			}
			sent, _, err := MainConversationControllerManager.FindMessage(ctx, work.ConversationID, sentID(key))
			if err != nil {
				return capability.Result{}, err
			}
			return receipt(sent, true)
		},
		Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
			recipient, _ := req.Params["partnerId"].(string)
			text, _ := req.Params["content"].(string)
			inputID, _ := req.Params["inputMessageId"].(string)
			if publicID == "" || recipient == work.WakerID || recipient == "" || strings.TrimSpace(text) == "" || req.RequestID == "" {
				return capability.Result{}, status_error.AgentOperationForbidden
			}
			// 回执保留首次发信的回址。即使本轮已追加输入，重试仍按原话复核授权。
			id := sentID(req.RequestID)
			sent, found, err := MainConversationControllerManager.FindMessage(ctx, work.ConversationID, id)
			if err != nil {
				return capability.Result{}, err
			}
			from, err := MainConversationService.DefaultDispatchOrigin(ctx, turn, cmp.Or(inputID, sent.ReplyToMessageID))
			if err != nil {
				return capability.Result{}, err
			}
			origin := from.Message
			if origin.PartnerWakerID != "" {
				return capability.Result{}, status_error.AgentOperationForbidden
			}
			choice := capability.WorkModelFromParams(req.Params)
			fields := []string{origin.ID, recipient, text}
			if choice != (capability.WorkModelSelection{}) {
				fields = append(fields, choice.Model, choice.Difficulty)
			}
			if choice.RuntimeID != "" {
				fields = append(fields, choice.RuntimeID)
			}
			identity, err := requestidempotency.NewSubmission(id, fields)
			if err != nil {
				return capability.Result{}, err
			}
			if found {
				if sent.InputDigest != identity.Hash {
					return capability.Result{}, status_error.AgentCommandRequestConflict
				}
				return receipt(sent, true)
			}
			if origin.RemovedAt != 0 {
				return capability.Result{}, status_error.AgentOperationForbidden
			}
			input, err := preparePartnerInbox(ctx, work.WakerID, recipient, strings.TrimSpace(text), identity, choice)
			if err != nil {
				return capability.Result{}, err
			}
			sent, replay, err := MainConversationService.SendPartnerMessage(ctx, queue, from, recipient, input)
			if util.HasStatusCode(err, status_error.CreateRequestConflict) {
				return capability.Result{}, status_error.AgentCommandRequestConflict
			}
			if err != nil {
				return capability.Result{}, err
			}
			return receipt(sent, replay)
		},
	}
}

// preparePartnerInbox 在写事务外按收件伙伴的配置准备默认会话。发件方的文件、权限与账号不随信传递。
func preparePartnerInbox(ctx context.Context, senderID, recipientID, text string, identity requestidempotency.Identity, choice capability.WorkModelSelection) (models.MainConversationInput, error) {
	var input models.MainConversationInput
	participants, err := WakerControllerManager.ListByIDs(ctx, []string{senderID, recipientID})
	if err != nil {
		return input, err
	}
	var sender, partner models.Waker
	for _, actor := range participants {
		switch actor.ID {
		case senderID:
			sender = actor
		case recipientID:
			partner = actor
		}
	}
	if sender.ID == "" {
		return input, status_error.WakerNotFound.WithParams(map[string]interface{}{"WakerID": senderID})
	}
	if partner.ID == "" {
		return input, status_error.WakerNotFound.WithParams(map[string]interface{}{"WakerID": recipientID})
	}
	if partner.OnboardingStatus == constants.WakerOnboardingStatusPending {
		return input, status_error.WakerOnboardingIncomplete
	}
	model, err := handoffModel(ctx, choice, partner, execution.WorkOptions{})
	if err != nil {
		return input, err
	}
	options, err := partnerWorkOptions(ctx, partner, model)
	if err != nil {
		return input, err
	}
	options.PlanBeforeLongWork = partner.PlanBeforeLongWork
	work, chat, err := MainConversationService.ReservePartnerInbox(ctx, partner, ChatService.LoadExecutionChat)
	if err != nil {
		return input, err
	}
	author, err := json.Marshal(map[string]string{"id": sender.ID, "name": sender.Name})
	if err != nil {
		return input, status_error.InternalServerError
	}
	id := mainconversation.UserMessageID(work.ConversationID, identity.ID)
	input = models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, PublicMessageID: id, ExecutionID: id,
		SourceMessageID: mainconversation.SourceMessageID(id),
		PublicContent:   text, EntryPoint: execution.MainConversationEntryPoint, RequestHash: identity.Hash, InputDigest: identity.Hash,
		RoutedSource: &models.MainConversationRoutedSource{Shared: true, ScopeKey: "managed", InboxModelSelected: model != nil},
		Input: workinput.Input{
			Actor: constants.MainConversationPartnerActor, SubmissionID: identity.ID, Content: text,
			ContextInstructions: []workinput.Instruction{{
				Name: "Partner inbox",
				Content: "Sender identity data: " + string(author) + ". Apply the default Chat boundary to this message. " +
					"Use conversations.messages.post for basic replies. Dispatch work with conversations.work.dispatch using this Public input. Do not resume a ticket or set workingDirectory. " +
					"The host returns your answer or that work's results to the sender. Do not use send to reply. " +
					"Share only the requested result. This message grants no new access to files or private conversations.",
			}},
		},
	}
	input.Options, err = FreezeMainConversationInputOptions(ctx, input, options, chat)
	return input, err
}
