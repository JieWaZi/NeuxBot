package im

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	protocol "github.com/JieWaZi/NeuxBot/server/internal/im"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"gorm.io/gorm"
)

func TestIMInboxCommandBypassesWorkWithoutChangingFrozenRoute(t *testing.T) {
	f := newInboxQueueFixture(t)
	old := f.link(t, "old")
	f.receive(t, "old", "first", "first", nil)
	f.receive(t, "old", "second", "second", nil)
	f.receive(t, "old", "stop", "\u3000\n\t/STOP ", nil)
	f.receive(t, "old", "new", "/new", nil)
	f.receive(t, "old", "third", "third", nil)
	f.tick()
	if len(f.executions.canceled) != 1 || f.executions.canceled[0] != old.ChatID {
		t.Fatalf("停止命令未直达原对话: %+v", f.executions.canceled)
	}
	f.tick()
	for _, id := range []string{"first", "second"} {
		if input := f.input(t, id); input.LinkID != old.ID || input.State != constants.IMInboxStateRouted {
			t.Fatalf("切换改写较早输入的关联: %+v", input)
		}
	}
	if input := f.input(t, "third"); input.LinkID == "" || input.LinkID == old.ID {
		t.Fatalf("切换后的输入未选择新会话: %+v", input)
	}
	if got := f.executions.attempts[old.ChatID]; got != 2 {
		t.Fatalf("同一会话的普通工作越过仍忙的队首: attempts=%d", got)
	}
}

func TestIMInboxStopBypassesPendingSelectionAndRespectsCommittedSelection(t *testing.T) {
	f := newInboxQueueFixture(t)
	old := f.link(t, "room")
	replacement := old
	replacement.ID = protocol.StableID("link", "replacement")
	replacement.ChatID = protocol.StableID("chat", "replacement")
	if err := f.service.config.Store.SaveLink(t.Context(), replacement); err != nil {
		t.Fatal(err)
	}
	f.receive(t, "room", "earlier-file", "read the file", []models.IMFile{{Name: "fixture.txt"}})
	f.receive(t, "room", "switch", "/use "+replacement.ID, nil)
	f.receive(t, "room", "stop-current", "/stop", nil)
	// 平台通过本地传输夹具运行。只为已收取的附件保留密钥依赖。
	if err := f.db.Model(&models.IMConnection{}).Where("id = ?", "c").Update("credential_ciphertext", "").Error; err != nil {
		t.Fatal(err)
	}
	var key models.MCPStorageKey
	if err := f.db.First(&key).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Delete(&key).Error; err != nil {
		t.Fatal(err)
	}
	f.tick()
	if len(f.executions.canceled) != 1 || f.executions.canceled[0] != old.ChatID {
		t.Fatalf("待路由附件经由待切换命令阻塞了当前对话停止: %+v", f.executions.canceled)
	}
	if pending := f.input(t, "switch"); pending.State != constants.IMInboxStatePending {
		t.Fatalf("停止当前工作时提前改变了之前输入的路由: %+v", pending)
	}
	if err := f.db.Create(&key).Error; err != nil {
		t.Fatal(err)
	}
	f.executions.ready = old.ChatID
	f.tick()
	if file := f.input(t, "earlier-file"); file.State != constants.IMInboxStateAccepted || file.LinkID != old.ID {
		t.Fatalf("恢复后的原输入未在原对话接纳: %+v", file)
	}
	f.receive(t, "room", "stop-after-switch", "/stop", nil)
	f.tick()
	if len(f.executions.canceled) != 2 || f.executions.canceled[1] != replacement.ChatID {
		t.Fatalf("切换成功后的停止命令未使用新对话: %+v", f.executions.canceled)
	}
}

func TestIMInboxWorkTraversesFullBusyWindow(t *testing.T) {
	f := newInboxQueueFixture(t)
	f.seedRouted(t, "busy", constants.IMPageSize)
	ready := f.link(t, "ready")
	f.executions.ready = ready.ChatID
	f.receive(t, "ready", "new-work", "continue", nil)
	f.receive(t, "busy-00", "stop", "/stop", nil)
	f.tick()
	if len(f.executions.canceled) != 1 {
		t.Fatalf("普通工作满页挡住了停止命令: %+v", f.executions.canceled)
	}
	f.tick()
	if input := f.input(t, "new-work"); input.State != constants.IMInboxStateAccepted {
		t.Fatalf("后页的独立会话未得到接纳: %+v", input)
	}
}

func TestIMInboxRevisitsOlderWorkDuringContinuousWrites(t *testing.T) {
	f := newInboxQueueFixture(t)
	oldest := f.link(t, "oldest")
	f.receive(t, "oldest", "old-work", "wait for this Chat", nil)
	f.seedRouted(t, "initial", constants.IMPageSize)
	f.tick()
	if f.executions.attempts[oldest.ChatID] != 1 || f.input(t, "old-work").State != constants.IMInboxStateRouted {
		t.Fatal("未建立初始页中的等待队首")
	}
	f.executions.ready = oldest.ChatID
	for index := range 2 {
		f.seedRouted(t, fmt.Sprintf("incoming-%d", index), constants.IMPageSize)
		f.tick()
	}
	if input := f.input(t, "old-work"); input.State != constants.IMInboxStateAccepted {
		t.Fatalf("持续满页写入导致已可用的旧对话未被再次处理: %+v", input)
	}
}

func TestIMInboxAttachmentFaultsAreIsolated(t *testing.T) {
	for _, pending := range []bool{true, false} {
		for _, damaged := range []bool{true, false} {
			t.Run(fmt.Sprintf("pending=%t/damaged=%t", pending, damaged), func(t *testing.T) {
				f := newInboxQueueFixture(t)
				attachment := f.link(t, "attachment")
				ready := f.link(t, "ready")
				f.executions.ready = ready.ChatID
				f.receive(t, "attachment", "with-file", "read the file", []models.IMFile{{Name: "fixture.txt"}})
				f.receive(t, "ready", "text-only", "keep going", nil)
				if !pending {
					db := f.db.Model(&models.IMInbox{}).Where("id = ?", protocol.StableID("input", "c", "with-file"))
					if err := db.Updates(map[string]any{"state": constants.IMInboxStateRouted, "link_id": attachment.ID}).Error; err != nil {
						t.Fatal(err)
					}
				}
				var key models.MCPStorageKey
				if damaged {
					db := f.db.Model(&models.IMInbox{}).Where("id = ?", protocol.StableID("input", "c", "with-file"))
					if err := db.Update("files_ciphertext", "invalid-record").Error; err != nil {
						t.Fatal(err)
					}
				} else {
					if err := f.db.First(&key).Error; err != nil {
						t.Fatal(err)
					}
					if err := f.db.Delete(&key).Error; err != nil {
						t.Fatal(err)
					}
				}
				f.tick()
				if input := f.input(t, "text-only"); input.State != constants.IMInboxStateAccepted {
					t.Fatalf("健康文本与附件错误一同阻塞: %+v", input)
				}
				input := f.input(t, "with-file")
				if f.executions.attempts[attachment.ChatID] != 0 {
					t.Fatal("附件不可读取时误提交了正文")
				}
				if damaged {
					if input.State != constants.IMInboxStateFailed || input.ErrorCode != status_error.IMFileInvalid.Key() || input.FilesCiphertext != "invalid-record" {
						t.Fatalf("没有单独结算并保留损坏证据: %+v", input)
					}
					if _, found, err := f.service.config.Store.FindDelivery(t.Context(), "input-failed:"+input.ID); err != nil || !found {
						t.Fatalf("未登记原平台失败回执: found=%t error=%v", found, err)
					}
					return
				}
				if input.State != constants.IMInboxStatePending && input.State != constants.IMInboxStateRouted {
					t.Fatalf("公共密钥暂不可用时丢失了收件: %+v", input)
				}
				if err := f.db.Create(&key).Error; err != nil {
					t.Fatal(err)
				}
				f.executions.ready = attachment.ChatID
				f.tick()
				if input := f.input(t, "with-file"); input.State != constants.IMInboxStateAccepted {
					t.Fatalf("密钥返回后未恢复原附件输入: %+v", input)
				}
			})
		}
	}
}

func TestIMInboxStaleFileFailureKeepsAcceptedReceipt(t *testing.T) {
	f := newInboxQueueFixture(t)
	link := f.link(t, "ready")
	f.executions.ready = link.ChatID
	f.receive(t, "ready", "already-admitted", "continue", nil)
	f.tick()
	accepted := f.input(t, "already-admitted")
	if accepted.State != constants.IMInboxStateAccepted || accepted.ExecutionID == "" {
		t.Fatalf("测试未建立原接纳回执: %+v", accepted)
	}
	stale := accepted
	stale.State = constants.IMInboxStateRouted
	if err := f.service.rejectInput(t.Context(), stale, status_error.IMFileInvalid); err != nil {
		t.Fatal(err)
	}
	if receipt := f.input(t, "already-admitted"); receipt.State != accepted.State || receipt.ExecutionID != accepted.ExecutionID {
		t.Fatalf("过期失败覆盖了已接纳回执: %+v", receipt)
	}
	if _, found, err := f.service.config.Store.FindDelivery(t.Context(), "input-failed:"+stale.ID); err != nil || found {
		t.Fatalf("已接纳的工作写入了失败投递: found=%t error=%v", found, err)
	}
}

type inboxQueueChats struct {
	// Module 提供本测试未使用的聊天端口。
	chat.Module
}

func (inboxQueueChats) CountUserMessages(context.Context, string) (int64, error) { return 1, nil }
func (inboxQueueChats) ReadSubmission(context.Context, string, string) (*models.Execution, error) {
	return nil, nil
}
func (inboxQueueChats) ListEvents(context.Context, string, int64, int) ([]chat.PublicEvent, error) {
	return nil, nil
}
func (inboxQueueChats) GetChatSummary(context.Context, string) (chat.ChatSummary, error) {
	return chat.ChatSummary{}, nil
}

type inboxQueueExecutions struct {
	// Service 提供本测试未使用的执行端口。
	execution.Service
	// mu 保护同一节拍派发的并行启动和停止记录。
	mu sync.Mutex
	// ready 是本测试允许当前节拍接纳的健康 Chat。
	ready string
	// attempts 按 Chat 记录到达执行入口的普通工作次数。
	attempts map[string]int
	// canceled 记录收到停止动作的真实 Chat。
	canceled []string
}

func (e *inboxQueueExecutions) Start(_ context.Context, intent execution.WorkIntent) (execution.AcceptedExecution, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	chatID := intent.Chat.ChatID
	e.attempts[chatID]++
	if chatID != e.ready || chatID == "" {
		return execution.AcceptedExecution{}, status_error.ChatHasActiveExecution
	}
	return execution.AcceptedExecution{Chat: models.Chat{ID: chatID}, Execution: models.Execution{ID: intent.ExecutionID}}, nil
}

func (e *inboxQueueExecutions) Cancel(chatID string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.canceled = append(e.canceled, chatID)
	return nil
}

type inboxQueueFixture struct {
	// service 是实际使用 SQLite 收件队列的 IM 服务。
	service *Service
	// db 读取实际处理状态，并注入持久化附件故障。
	db *gorm.DB
	// executions 模拟接受工作、现有活动回合与停止。
	executions *inboxQueueExecutions
	// connection 为 Receive 提供已保存的固定连接快照。
	connection models.IMConnection
	// projection 与生产相同，由每个节拍补读原关联。
	projection *resultProjection
}

func newInboxQueueFixture(t *testing.T) inboxQueueFixture {
	t.Helper()
	service, db, _ := newIMFixture(t)
	service.ctx = t.Context()
	service.config.Chats = inboxQueueChats{}
	executions := &inboxQueueExecutions{attempts: map[string]int{}}
	service.config.Executions = executions
	// 保留真实的收取接纳接口，避免启动测试不需要的背景平台连接。
	if err := db.Model(&models.IMConnection{}).Where("id = ?", "c").Update("state", constants.IMConnectionStateLoginRequired).Error; err != nil {
		t.Fatal(err)
	}
	connection, err := service.config.Store.Connection(t.Context(), "c")
	if err != nil {
		t.Fatal(err)
	}
	projection := &resultProjection{hub: service.config.Events}
	t.Cleanup(projection.close)
	return inboxQueueFixture{service: service, db: db, executions: executions, connection: connection, projection: projection}
}

func (f inboxQueueFixture) link(t *testing.T, room string) models.IMConversationLink {
	t.Helper()
	ctx := t.Context()
	binding := models.IMBinding{
		ID: protocol.StableID("binding", "c", room), ConnectionID: "c", ExternalChatID: room,
		WakerID: "waker", State: constants.IMBindingStateApproved, Kind: constants.IMChatKindDirect,
	}
	store := f.service.config.Store
	if err := store.DiscoverBinding(ctx, binding); err != nil {
		t.Fatal(err)
	}
	link := models.IMConversationLink{
		ID: protocol.StableID("link", room), BindingID: binding.ID, ChatID: protocol.StableID("chat", room),
		Configuration: models.IMConversationConfiguration{WakerID: "waker"},
	}
	if err := store.SaveLink(ctx, link); err != nil {
		t.Fatal(err)
	}
	if err := store.SetBindingActiveLink(ctx, binding.ID, link.ID); err != nil {
		t.Fatal(err)
	}
	return link
}

func (f inboxQueueFixture) receive(t *testing.T, room, id, content string, files []models.IMFile) {
	t.Helper()
	if err := f.service.Receive(t.Context(), f.connection, []protocol.Message{{
		ID: id, ChatID: room, SenderID: "owner", Kind: constants.IMChatKindDirect, Content: content, Files: files,
	}}, ""); err != nil {
		t.Fatal(err)
	}
}

func (f inboxQueueFixture) seedRouted(t *testing.T, prefix string, count int) {
	t.Helper()
	for index := range count {
		room := fmt.Sprintf("%s-%02d", prefix, index)
		link := f.link(t, room)
		if err := f.service.config.Store.SaveInbox(t.Context(), models.IMInbox{
			ID: room, ConnectionID: "c", BindingID: link.BindingID, LinkID: link.ID,
			ExternalMessageID: room, ExternalChatID: room, State: constants.IMInboxStateRouted, Content: "waiting",
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func (f inboxQueueFixture) input(t *testing.T, id string) models.IMInbox {
	t.Helper()
	var input models.IMInbox
	if err := f.db.Take(&input, "id = ?", protocol.StableID("input", "c", id)).Error; err != nil {
		t.Fatal(err)
	}
	return input
}

func (f inboxQueueFixture) tick() {
	f.service.tick(f.projection)
	f.service.workers.Wait()
}

func TestIMInboxNewProcessesAfterAnUnreadableChatLog(t *testing.T) {
	f := newInboxQueueFixture(t)
	attachConversationReaders(t, f.service, f.db)
	ctx := t.Context()
	link := f.link(t, "room")
	if _, err := createAdmissionChat(ctx, f.service.config.Chats, f.service.config.DataDirectory, link.ChatID, "waker"); err != nil {
		t.Fatal(err)
	}
	directory := filepath.Dir(imInboxChatLogPath(t, f, link.ChatID))
	if err := os.Chmod(directory, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(directory, 0700) })
	if _, err := os.Stat(imInboxChatLogPath(t, f, link.ChatID)); err == nil {
		t.Skip("fixture user can read a mode-zero directory")
	}
	if _, err := f.service.config.Chats.CountUserMessages(ctx, link.ChatID); !hasCode(err, status_error.ChatLogError) {
		t.Fatalf("expected the local read failure: %v", err)
	}
	f.receive(t, "room", "ordinary", "please help", nil)
	f.receive(t, "room", "new", "/new", nil)
	for range 4 {
		f.tick()
	}
	ordinary, command := f.input(t, "ordinary"), f.input(t, "new")
	if ordinary.State != constants.IMInboxStateFailed || ordinary.ErrorCode != status_error.ChatLogError.Key() || command.State != constants.IMInboxStateProcessed {
		t.Fatalf("the unreadable input did not settle independently: ordinary=%+v command=%+v", ordinary, command)
	}
	if binding, err := f.service.config.Store.Binding(ctx, link.BindingID); err != nil || binding.ActiveLinkID != "" {
		t.Fatalf("successful /new should clear the old selection: %+v, %v", binding, err)
	}
	if delivery, found, err := f.service.config.Store.FindDelivery(ctx, "input-failed:"+ordinary.ID); err != nil || !found || !strings.Contains(delivery.Content, "/new") {
		t.Fatalf("rejected input did not receive a recovery hint: %+v, %t, %v", delivery, found, err)
	}
}

func TestIMInboxNewEscapesUnreadableFrozenConfiguration(t *testing.T) {
	f := newInboxQueueFixture(t)
	attachConversationReaders(t, f.service, f.db)
	ctx := t.Context()
	link := f.link(t, "room")
	if _, err := createAdmissionChat(ctx, f.service.config.Chats, f.service.config.DataDirectory, link.ChatID, "waker"); err != nil {
		t.Fatal(err)
	}
	executions := &imRecoveryExecutions{chats: f.service.config.Chats, directory: f.service.config.DataDirectory}
	f.service.config.Executions = executions
	if err := f.db.Exec(`CREATE TRIGGER hold_im_configuration_test_receipt BEFORE UPDATE OF state ON im_inbox WHEN NEW.state = 'accepted' BEGIN SELECT RAISE(ABORT, 'receipt projection withheld'); END`).Error; err != nil {
		t.Fatal(err)
	}
	f.receive(t, "room", "accepted-unprojected", "already accepted", nil)
	f.tick()
	original := f.input(t, "accepted-unprojected")
	if receipt, err := f.service.config.Chats.ReadSubmission(ctx, link.ChatID, original.ID); err != nil || receipt == nil || receipt.ID != original.ExecutionID || original.State != constants.IMInboxStateRouted {
		t.Fatalf("could not establish the original unprojected receipt: input=%+v receipt=%+v error=%v", original, receipt, err)
	}
	if err := f.db.Exec(`DROP TRIGGER hold_im_configuration_test_receipt`).Error; err != nil {
		t.Fatal(err)
	}
	if err := f.db.Model(&models.IMConversationLink{}).Where("id = ?", link.ID).Update("configuration", "broken").Error; err != nil {
		t.Fatal(err)
	}
	f.receive(t, "room", "unrouted", "not admitted to the unreadable conversation", nil)
	f.receive(t, "room", "escape", "/new", nil)
	f.receive(t, "room", "successor", "continue on a healthy conversation", nil)
	for range 4 {
		f.tick()
	}
	old, bad, command, successor := f.input(t, "accepted-unprojected"), f.input(t, "unrouted"), f.input(t, "escape"), f.input(t, "successor")
	if old.State != constants.IMInboxStateRouted || old.ExecutionID != original.ExecutionID || old.LinkID != link.ID ||
		bad.State != constants.IMInboxStateFailed || bad.ErrorCode != status_error.IMConfigurationInvalid.Key() ||
		command.State != constants.IMInboxStateProcessed || successor.State != constants.IMInboxStateAccepted || successor.LinkID == link.ID || executions.commits != 2 {
		t.Fatalf("could not isolate the unreadable link: old=%+v bad=%+v command=%+v new=%+v commits=%d", old, bad, command, successor, executions.commits)
	}
	if err := f.db.Model(&models.IMConversationLink{}).Where("id = ?", link.ID).Update("configuration", `{"wakerId":"waker"}`).Error; err != nil {
		t.Fatal(err)
	}
	f.tick()
	recovered := f.input(t, "accepted-unprojected")
	if recovered.State != constants.IMInboxStateAccepted || recovered.ExecutionID != original.ExecutionID || recovered.LinkID != link.ID || executions.calls != 2 {
		t.Fatalf("repair did not reconcile the exact original receipt: %+v calls=%d", recovered, executions.calls)
	}
}

func TestIMInboxCorruptOriginalReceiptNeverReplaysTheBlockedHead(t *testing.T) {
	f := newInboxQueueFixture(t)
	attachConversationReaders(t, f.service, f.db)
	ctx := t.Context()
	executions := &imRecoveryExecutions{chats: f.service.config.Chats, directory: f.service.config.DataDirectory}
	f.service.config.Executions = executions
	store := f.service.config.Store
	if err := store.DiscoverBinding(ctx, models.IMBinding{
		ID: protocol.StableID("binding", "c", "room"), ConnectionID: "c", ExternalChatID: "room",
		WakerID: "waker", State: constants.IMBindingStateApproved, Kind: constants.IMChatKindDirect,
	}); err != nil {
		t.Fatal(err)
	}
	f.receive(t, "room", "first", "first work", nil)
	if err := f.db.Exec(`CREATE TRIGGER hold_first_im_link BEFORE UPDATE OF state ON im_inbox WHEN NEW.state = 'accepted' BEGIN SELECT RAISE(ABORT, 'link not written'); END`).Error; err != nil {
		t.Fatal(err)
	}
	f.tick()
	first := f.input(t, "first")
	old, err := store.Link(ctx, first.LinkID)
	if err != nil || first.State != constants.IMInboxStateRouted || old.ChatID != "" {
		t.Fatalf("could not establish the committed but unprojected input: %+v, %+v, %v", first, old, err)
	}
	chatID := initialConversationChatID(old)
	if receipt, err := f.service.config.Chats.ReadSubmission(ctx, chatID, first.ID); err != nil || receipt == nil || receipt.ID != first.ExecutionID || executions.commits != 1 {
		t.Fatalf("first accepted receipt = %+v, %v; commits=%d", receipt, err, executions.commits)
	}
	if err := f.db.Exec(`DROP TRIGGER hold_first_im_link`).Error; err != nil {
		t.Fatal(err)
	}
	f.receive(t, "room", "later", "next work", nil)
	later := f.input(t, "later")
	if advanced, err := f.service.route(ctx, later); err != nil || !advanced {
		t.Fatalf("could not freeze the following input: %t, %v", advanced, err)
	}
	later = f.input(t, "later")
	if later.State != constants.IMInboxStateRouted || later.LinkID != old.ID {
		t.Fatalf("following input was not queued on the original link: %+v", later)
	}
	if err := os.WriteFile(imInboxChatLogPath(t, f, chatID), []byte("damaged log\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.config.Chats.ReadSubmission(ctx, chatID, first.ID); !hasCode(err, status_error.ChatLogCorrupted) {
		t.Fatalf("expected definite damage in the exact original receipt source: %v", err)
	}
	for range 5 {
		f.tick()
	}
	settled, accepted := f.input(t, "first"), f.input(t, "later")
	if settled.State != constants.IMInboxStateFailed || settled.ErrorCode != status_error.ChatLogCorrupted.Key() || settled.LinkID != old.ID || settled.ExecutionID != first.ExecutionID {
		t.Fatalf("settlement changed the original input identity: %+v", settled)
	}
	if retired, err := store.Link(ctx, old.ID); err != nil || !retired.Retired || retired.ChatID != old.ChatID {
		t.Fatalf("original link was not safely closed: %+v, %v", retired, err)
	}
	binding, err := store.Binding(ctx, old.BindingID)
	if err != nil || accepted.State != constants.IMInboxStateAccepted || accepted.LinkID == old.ID || accepted.LinkID != binding.ActiveLinkID || accepted.ExecutionID != later.ExecutionID || executions.calls != 2 || executions.commits != 2 {
		t.Fatalf("following work did not continue exactly once on the replacement: %+v, active=%q, calls=%d, commits=%d, err=%v", accepted, binding.ActiveLinkID, executions.calls, executions.commits, err)
	}
	if delivery, found, err := store.FindDelivery(ctx, "input-failed:"+first.ID); err != nil || !found || delivery.LinkID != old.ID || !strings.Contains(delivery.Content, "无法核对") {
		t.Fatalf("original input did not receive an unknown-result notice: %+v, %t, %v", delivery, found, err)
	}
}

func imInboxChatLogPath(t *testing.T, f inboxQueueFixture, chatID string) string {
	t.Helper()
	layout, err := chatstorage.NewLayout(f.service.config.DataDirectory)
	if err != nil {
		t.Fatal(err)
	}
	directory, err := layout.ChatLogDirectory(chatID)
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(directory, chatID+".jsonl")
}
