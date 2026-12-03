package im

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"gorm.io/gorm"
)

func TestIMOutboxResumesAfterReceiptWriteFailure(t *testing.T) {
	for _, scenario := range []struct {
		// name 标识丢失的收据是否结束整次发送。
		name string
		// parts 是稳定拆分的文本片段数。
		parts int
	}{
		{name: "final_receipt", parts: 1},
		{name: "confirmed_prefix", parts: 2},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			s, db, platform := newIMFixture(t)
			s.config.Platforms[constants.IMPlatformWeixin] = &serializedDeliveryPlatform{recordingPlatform: platform}
			ctx := t.Context()
			s.ctx = ctx
			text := "reply"
			if scenario.parts == 2 {
				text = strings.Repeat("字", 2000)
			}
			first := queueDelivery(t, s, "first", "b", text)
			second := queueDelivery(t, s, "second", "b", "next reply")
			binding := models.IMBinding{ID: "independent", ConnectionID: "c", ExternalChatID: "independent", State: constants.IMBindingStateApproved}
			if err := s.config.Store.DiscoverBinding(ctx, binding); err != nil {
				t.Fatal(err)
			}
			independent := queueDelivery(t, s, "independent", binding.ID, "reply for another chat")
			installDeliveryReceiptFailure(t, db, platform, 1)
			if err := s.sendDelivery(ctx, first); err == nil || len(platform.ids) != 1 {
				t.Fatalf("expected one platform acceptance before the SQLite receipt write failed: sends=%v err=%v", platform.ids, err)
			}
			if err := db.Exec("DROP TRIGGER fail_im_delivery_receipt").Error; err != nil {
				t.Fatal(err)
			}
			for range 5 {
				scanDeliveryQueue(t, s)
			}
			var want []string
			for index := range scenario.parts {
				want = append(want, partIdentity(first.ID, index))
			}
			storedFirst := loadDelivery(t, s, first.ID)
			storedSecond := loadDelivery(t, s, second.ID)
			storedIndependent := loadDelivery(t, s, independent.ID)
			independentPart := partIdentity(independent.ID, 0)
			ordered := slices.DeleteFunc(slices.Clone(platform.ids), func(id string) bool { return id == independentPart })
			if storedFirst.State != constants.IMDeliveryStateSent || storedFirst.NextPart != scenario.parts || !slices.Equal(storedFirst.Receipts, want) ||
				storedSecond.State != constants.IMDeliveryStateSent || !slices.Equal(ordered, append(want, partIdentity(second.ID, 0))) {
				t.Fatalf("receipt recovery duplicated a fragment or failed to drain FIFO: first=%+v second=%+v sends=%v", storedFirst, storedSecond, platform.ids)
			}
			if storedIndependent.State != constants.IMDeliveryStateSent || len(platform.ids)-len(ordered) != 1 {
				t.Fatalf("receipt recovery affected another binding: delivery=%+v sends=%v", storedIndependent, platform.ids)
			}
		})
	}
}

func TestIMOutboxRestartPreservesConfirmedPrefixAndDoesNotResendUnknownPart(t *testing.T) {
	s, db, platform := newIMFixture(t)
	ctx := t.Context()
	first := queueDelivery(t, s, "first", "b", strings.Repeat("字", 2000))
	second := queueDelivery(t, s, "second", "b", "next reply")
	installDeliveryReceiptFailure(t, db, platform, 2)
	if err := s.sendDelivery(ctx, first); err == nil || len(platform.ids) != 2 {
		t.Fatalf("fixture did not fail after the second platform acceptance: %v %v", platform.ids, err)
	}
	if err := db.Exec("DROP TRIGGER fail_im_delivery_receipt").Error; err != nil {
		t.Fatal(err)
	}
	restarted := New(s.config)
	restarted.ctx = ctx
	if err := restarted.config.Store.RecoverDeliveries(ctx); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		scanDeliveryQueue(t, restarted)
	}
	storedFirst := loadDelivery(t, restarted, first.ID)
	storedSecond := loadDelivery(t, restarted, second.ID)
	want := []string{partIdentity(first.ID, 0), partIdentity(first.ID, 1), partIdentity(second.ID, 0)}
	if storedFirst.State != constants.IMDeliveryStateUnknown || storedFirst.NextPart != 1 || !slices.Equal(storedFirst.Receipts, want[:1]) ||
		storedSecond.State != constants.IMDeliveryStateSent || !slices.Equal(platform.ids, want) {
		t.Fatalf("restart lost an earlier receipt or resent an ambiguous fragment: first=%+v second=%+v sends=%v", storedFirst, storedSecond, platform.ids)
	}
	if err := restarted.RetryDelivery(ctx, first.ID, false); !hasCode(err, status_error.IMDeliveryRetryUnsafe) {
		t.Fatalf("retry no longer asks for confirmation of an unknown delivery: %v", err)
	}
}

func TestIMOutboxReleasesAnUnclearClaimBeforeSending(t *testing.T) {
	s, _, platform := newIMFixture(t)
	s.ctx = t.Context()
	delivery := queueDelivery(t, s, "unclear-claim", "b", "send once")
	s.config.Store = &unclearDeliveryClaim{IMController: s.config.Store}
	if err := s.sendDelivery(t.Context(), delivery); !hasCode(err, status_error.DatabaseError) || len(platform.ids) != 0 {
		t.Fatalf("ambiguous claim touched the platform: %v %v", platform.ids, err)
	}
	for range 3 {
		scanDeliveryQueue(t, s)
	}
	stored := loadDelivery(t, s, delivery.ID)
	if stored.State != constants.IMDeliveryStateSent || !slices.Equal(platform.ids, []string{partIdentity(delivery.ID, 0)}) {
		t.Fatalf("unconfirmed claim did not release for a safe first send: delivery=%+v sends=%v", stored, platform.ids)
	}
}

type unclearDeliveryClaim struct {
	// IMController 保存真实提交的投递状态，其余操作保持原行为。
	controllers.IMController
	// injected 表示已模拟一次提交结果不可知。
	injected bool
}

func (c *unclearDeliveryClaim) ClaimDelivery(ctx context.Context, id string, attempts int) (bool, error) {
	claimed, err := c.IMController.ClaimDelivery(ctx, id, attempts)
	if claimed && err == nil && !c.injected {
		c.injected = true
		return false, status_error.DatabaseError
	}
	return claimed, err
}

func TestIMOutboxCyclesPastUnreadableConnection(t *testing.T) {
	s, db, platform := newIMFixture(t)
	ctx := t.Context()
	s.ctx = ctx
	if err := s.config.Store.SaveConnection(ctx, models.IMConnection{ID: "affected", Platform: constants.IMPlatformWeixin, Enabled: true, Credential: "fixture"}, 0); err != nil {
		t.Fatal(err)
	}
	var affected []models.IMDelivery
	for index := range constants.IMPageSize {
		id := fmt.Sprintf("affected-%03d", index)
		binding := models.IMBinding{ID: id, ConnectionID: "affected", ExternalChatID: id, State: constants.IMBindingStateApproved, Kind: constants.IMChatKindGroup}
		if err := s.config.Store.DiscoverBinding(ctx, binding); err != nil {
			t.Fatal(err)
		}
		affected = append(affected, queueDelivery(t, s, id, id, "old reply"))
	}
	first := queueDelivery(t, s, "ready-first", "b", "first healthy reply")
	second := queueDelivery(t, s, "ready-second", "b", "second healthy reply")
	if err := db.Model(&models.IMConnection{}).Where("id = ?", "affected").Update("credential_ciphertext", "invalid").Error; err != nil {
		t.Fatal(err)
	}
	for range 5 {
		scanDeliveryQueue(t, s)
	}
	if want := []string{partIdentity(first.ID, 0), partIdentity(second.ID, 0)}; !slices.Equal(platform.ids, want) {
		t.Fatalf("unreadable connection starved another binding or changed its order: got %v want %v", platform.ids, want)
	}
	for _, item := range affected {
		stored := loadDelivery(t, s, item.ID)
		if stored.State != constants.IMDeliveryStatePending || stored.Attempts != 0 {
			t.Fatalf("unreadable credential consumed an unsent delivery: %+v", stored)
		}
	}
}

// serializedDeliveryPlatform 允许测试同时触发多个目标，记录的发送仍串行写入。
type serializedDeliveryPlatform struct {
	// recordingPlatform 模拟平台返回实际收据或不明确结果。
	*recordingPlatform
	// mu 保护平台夹具的发送记录。
	mu sync.Mutex
}

func (p *serializedDeliveryPlatform) Send(ctx context.Context, connection models.IMConnection, binding models.IMBinding, id, text string, file *models.IMFile) (string, bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.recordingPlatform.Send(ctx, connection, binding, id, text, file)
}

func installDeliveryReceiptFailure(t *testing.T, db *gorm.DB, platform *recordingPlatform, afterPart int) {
	t.Helper()
	platform.afterSend = func() {
		if len(platform.ids) != afterPart {
			return
		}
		platform.afterSend = nil
		if err := db.Exec(`CREATE TRIGGER fail_im_delivery_receipt BEFORE UPDATE OF receipts ON im_deliveries BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`).Error; err != nil {
			t.Error(err)
		}
	}
}

func queueDelivery(t *testing.T, s *Service, id, binding, content string) models.IMDelivery {
	t.Helper()
	value, err := s.CreateDelivery(t.Context(), DeliveryRequest{RequestID: id, TargetID: binding, Content: content})
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func scanDeliveryQueue(t *testing.T, s *Service) {
	t.Helper()
	connections, err := s.config.Store.ConnectionConfigurations(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	s.scheduleDeliveries(connections)
	s.workers.Wait()
}

func loadDelivery(t *testing.T, s *Service, id string) models.IMDelivery {
	t.Helper()
	value, err := s.config.Store.Delivery(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func TestIMOutboxStartupKeepsUnreadableReceiptWithoutResending(t *testing.T) {
	s, db, platform := newIMFixture(t)
	ctx := t.Context()
	first := queueDelivery(t, s, "abandoned", "b", "old reply")
	claimed, err := s.config.Store.ClaimDelivery(ctx, first.ID, 0)
	if err != nil || !claimed {
		t.Fatalf("claim = %t, %v", claimed, err)
	}
	if err := db.Model(&models.IMDelivery{}).Where("id = ?", first.ID).UpdateColumn("receipts", "invalid-json").Error; err != nil {
		t.Fatal(err)
	}
	restarted := New(s.config)
	if err := restarted.Start(ctx); err != nil {
		t.Fatal(err)
	}
	restarted.Close()
	// Read the raw receipt so the assertion itself does not decode the damaged payload.
	var stored struct {
		// State is the recovered delivery outcome.
		State constants.IMDeliveryState
		// Attempts records the original send claim.
		Attempts int
		// Receipts is the exact on-disk value left for inspection.
		Receipts string
	}
	if err := db.Model(&models.IMDelivery{}).Select("state", "attempts", "receipts").Where("id = ?", first.ID).Scan(&stored).Error; err != nil {
		t.Fatal(err)
	}
	if stored.State != constants.IMDeliveryStateUnknown || stored.Attempts != 1 || stored.Receipts != "invalid-json" || len(platform.ids) != 0 {
		t.Fatalf("recovery altered the original attempt: %+v sends=%v", stored, platform.ids)
	}
}

func TestIMOutboxUnreadableHeadOnlySettlesTheDamagedReply(t *testing.T) {
	s, db, platform := newIMFixture(t)
	s.ctx = t.Context()
	s.config.Platforms[constants.IMPlatformWeixin] = &serializedDeliveryPlatform{recordingPlatform: platform}
	first := queueDelivery(t, s, "unreadable", "b", "old reply")
	following := queueDelivery(t, s, "following", "b", "next reply from the same chat")
	independent := models.IMBinding{ID: "independent", ConnectionID: "c", ExternalChatID: "independent", State: constants.IMBindingStateApproved}
	if err := s.config.Store.DiscoverBinding(t.Context(), independent); err != nil {
		t.Fatal(err)
	}
	healthy := queueDelivery(t, s, "healthy", independent.ID, "reply from another chat")
	if err := db.Model(&models.IMDelivery{}).Where("id = ?", first.ID).UpdateColumn("files", `{"wrong":"shape"}`).Error; err != nil {
		t.Fatal(err)
	}
	for range 4 {
		scanDeliveryQueue(t, s)
	}
	stored, found, err := s.config.Store.FindDelivery(t.Context(), first.RequestID)
	if err != nil || !found || stored.State != constants.IMDeliveryStateFailed || stored.Attempts != 0 || stored.ErrorCode != status_error.IMConfigurationInvalid.Key() {
		t.Fatalf("only the damaged row should fail before attempting to send: %+v, %t, %v", stored, found, err)
	}
	for _, item := range []models.IMDelivery{following, healthy} {
		if got := loadDelivery(t, s, item.ID); got.State != constants.IMDeliveryStateSent {
			t.Fatalf("healthy reply %s did not send: %+v", item.RequestID, got)
		}
	}
	if len(platform.ids) != 2 || slices.Contains(platform.ids, partIdentity(first.ID, 0)) {
		t.Fatalf("platform received an unexpected attempt: %v", platform.ids)
	}
}

func TestIMOutboxDamagedSentReceiptDoesNotBlockProjectionOrResend(t *testing.T) {
	s, db, platform := newIMFixture(t)
	ctx := t.Context()
	link := models.IMConversationLink{ID: "original", BindingID: "b", ChatID: "source-chat"}
	if err := s.config.Store.SaveLink(ctx, link); err != nil {
		t.Fatal(err)
	}
	chats, projection := prepareScheduledProjection(t, s)
	chats.origins["first"], chats.origins["second"] = link.ID, link.ID
	chats.events[link.ChatID] = []chat.PublicEvent{{Sequence: 1, Type: constants.ChatEventTypeExecutionCompleted, ExecutionID: "first", ExecutionStatus: constants.ExecutionStatusCompleted}}
	chats.messages[link.ChatID] = []messageview.Message{
		{ExecutionID: "first", Role: constants.MessageRoleAssistant, Content: "first answer"},
		{ExecutionID: "second", Role: constants.MessageRoleAssistant, Content: "second answer"},
	}
	if err := db.Exec(`CREATE TRIGGER hold_im_checkpoint BEFORE UPDATE OF event_cursor ON im_conversation_links BEGIN SELECT RAISE(ABORT, 'checkpoint temporarily unavailable'); END`).Error; err != nil {
		t.Fatal(err)
	}
	s.projectResults(projection)
	firstRequest := "result:" + link.ID + ":first"
	first, found, err := s.config.Store.FindDelivery(ctx, firstRequest)
	if err != nil || !found {
		t.Fatalf("first projected reply = %+v, %t, %v", first, found, err)
	}
	if err := s.sendDelivery(ctx, first); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`DROP TRIGGER hold_im_checkpoint`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&models.IMDelivery{}).Where("id = ?", first.ID).UpdateColumn("receipts", "invalid-json").Error; err != nil {
		t.Fatal(err)
	}
	chats.events[link.ChatID] = append(chats.events[link.ChatID], chat.PublicEvent{Sequence: 2, Type: constants.ChatEventTypeExecutionCompleted, ExecutionID: "second", ExecutionStatus: constants.ExecutionStatusCompleted})
	for range 4 {
		s.projectResults(projection)
	}
	updated, err := s.config.Store.Link(ctx, link.ID)
	if err != nil || updated.EventCursor != 2 {
		t.Fatalf("projection cursor = %d, %v", updated.EventCursor, err)
	}
	if old, found, err := s.config.Store.FindDelivery(ctx, firstRequest); err != nil || !found || old.ID != first.ID || old.State != constants.IMDeliveryStateSent || old.RequestHash != first.RequestHash {
		t.Fatalf("reconciliation changed the first delivery: %+v, %t, %v", old, found, err)
	}
	if later, found, err := s.config.Store.FindDelivery(ctx, "result:"+link.ID+":second"); err != nil || !found || later.State != constants.IMDeliveryStatePending {
		t.Fatalf("next reply was not projected: %+v, %t, %v", later, found, err)
	}
	if !slices.Equal(platform.ids, []string{partIdentity(first.ID, 0)}) {
		t.Fatalf("first delivery was attempted again: %v", platform.ids)
	}
}

func TestIMQuotedApprovalUsesExactReceiptAcrossUnreadableHistory(t *testing.T) {
	s, db, _ := newIMFixture(t)
	ctx := t.Context()
	s.ctx = ctx
	link := models.IMConversationLink{ID: "quoted-link", BindingID: "b", ChatID: "quoted-chat"}
	if err := s.config.Store.SaveLink(ctx, link); err != nil {
		t.Fatal(err)
	}
	s.config.Chats = quotedInteractionChats{replyProjectionChats{replyLinkID: link.ID}}
	executions := &quotedInteractionExecutions{}
	s.config.Executions = executions
	old := queueDelivery(t, s, "unrelated", "b", "old reply")
	approval, err := s.CreateDelivery(ctx, DeliveryRequest{RequestID: "approval", TargetID: "b", LinkID: link.ID, ChatID: link.ChatID, ExecutionID: "active", Content: "tool approval"})
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range []models.IMDelivery{old, approval} {
		if err := s.sendDelivery(ctx, item); err != nil {
			t.Fatal(err)
		}
	}
	approval = loadDelivery(t, s, approval.ID)
	if len(approval.Receipts) != 1 {
		t.Fatalf("missing platform receipt: %+v", approval)
	}
	if err := db.Model(&models.IMDelivery{}).Where("id = ?", old.ID).UpdateColumn("receipts", "invalid-json").Error; err != nil {
		t.Fatal(err)
	}
	input := models.IMInbox{ID: "quote-approval", ConnectionID: "c", BindingID: "b", ExternalMessageID: "quote-approval", Content: "/approve approval-id 1", QuoteMessageID: approval.Receipts[0], State: constants.IMInboxStatePending}
	if err := s.config.Store.SaveInbox(ctx, input); err != nil {
		t.Fatal(err)
	}
	for range 3 {
		s.processInbox()
		s.workers.Wait()
	}
	if err := db.First(&input, "id = ?", input.ID).Error; err != nil {
		t.Fatal(err)
	}
	if input.State != constants.IMInboxStateProcessed || executions.chatID != link.ChatID || executions.interactionID != "approval-id" {
		t.Fatalf("quoted command did not reach its original interaction: state=%s chat=%q interaction=%q", input.State, executions.chatID, executions.interactionID)
	}
}
