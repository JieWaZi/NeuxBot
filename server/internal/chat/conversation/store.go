package conversation

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agent "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

const streamShards = 64

// Store 负责读写同一个受管根目录的权威日志，同一进程的调用方共用实例。
type Store struct {
	// usageChanged 向已有资源订阅发布已提交的 Codex 用量变更。
	usageChanged atomic.Pointer[func()]
	// root 是应用所有的受管文件根目录。
	root string
	// catalog 定位普通和团队 Chat 的规范日志地址。
	catalog *chatstorage.Catalog
	// admissions 串行化同一原生会话在公开和私有日志中的接纳声明。
	admissions [streamShards]sync.Mutex
	// reverseMu 保护输入反向定位的恢复进度。
	reverseMu sync.Mutex
	// reverseReady 表示当前索引已完成首轮反向覆盖检查。
	reverseReady bool
	// reverseEpoch 记录反向覆盖检查对应的数据库代次。
	reverseEpoch uint64
	// reverseDeferred 保存各隔离 Chat 日志的最早重读时间。
	reverseDeferred map[string]time.Time
	// indexes 管理可从权威日志重建的定位数据库。
	indexes indexDB
	// chats 按分片串行读写公开 Chat 日志。
	chats [streamShards]streamSlot
	// natives 串行读写各规范原生日志分片。
	natives [streamShards]streamSlot
}

var _ agent.ConversationStore = (*Store)(nil)

func NewStore(root string) (*Store, error) {
	layout, err := chatstorage.NewLayout(root)
	if err != nil {
		return nil, err
	}
	catalog, err := chatstorage.NewCatalog(layout)
	if err != nil {
		return nil, err
	}
	s := &Store{root: layout.Root(), catalog: catalog}
	s.indexes.path = filepath.Join(s.root, indexFilename)
	for i := range s.chats {
		s.chats[i].indexes, s.natives[i].indexes = &s.indexes, &s.indexes
	}
	return s, nil
}

func (s *Store) LogPath(chatID string) (string, error) {
	address, err := s.catalog.Address(chatID)
	return address.LogPath, err
}

func (s *Store) IndexPath(chatID string) (string, error) {
	if _, err := s.catalog.Address(chatID); err != nil {
		return "", err
	}
	return s.indexes.path, nil
}

func (s *Store) FileChangesDirectory(chatID string) (string, error) {
	path, err := s.LogPath(chatID)
	if err != nil {
		return "", err
	}
	return filepath.Join(filepath.Dir(filepath.Dir(path)), "file-results"), nil
}

func (s *Store) chatSlot(id string) *streamSlot {
	return &s.chats[sha256.Sum256([]byte(id))[0]%streamShards]
}

// Commit persists admission, binding and other Chat changes as one CAS operation.
func (s *Store) Commit(ctx context.Context, batch agent.ConversationBatch) (agent.CommitReceipt, error) {
	if !validID(batch.Key) || batch.ExpectedVersion < 0 || len(batch.Changes) == 0 || len(batch.Changes) > maxBatchRows {
		return agent.CommitReceipt{}, status_error.ChatLogRecordInvalid
	}
	rows := make([]diskRow, 0, len(batch.Changes))
	var inputs []agent.HostInput
	for i := range batch.Changes {
		change := &batch.Changes[i]
		row := diskRow{Chat: change}
		if !validDiskRow(row, true) {
			return agent.CommitReceipt{}, status_error.ChatLogRecordInvalid
		}
		rows = append(rows, row)
		if row.Chat.Input != nil {
			inputs = append(inputs, *row.Chat.Input)
		}
	}
	raw, hash, err := marshalRows(rows)
	if err != nil {
		return agent.CommitReceipt{}, err
	}
	check, release, err := s.prepareInputClaims(ctx, inputs)
	if err != nil {
		return agent.CommitReceipt{}, err
	}
	defer release()
	slot := s.chatSlot(batch.ChatID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	path, err := s.LogPath(batch.ChatID)
	if err != nil {
		return agent.CommitReceipt{}, err
	}
	idx, err := slot.load(ctx, path, true)
	if err != nil {
		return agent.CommitReceipt{}, err
	}
	old, exists, err := idx.batch(path, batch.Key)
	if err != nil {
		return agent.CommitReceipt{}, err
	}
	if exists {
		if old.Request != hash {
			return agent.CommitReceipt{}, status_error.ChatLogIdempotencyConflict
		}
		return old.Receipt, nil
	}
	if batch.ExpectedVersion != idx.version() {
		return agent.CommitReceipt{}, status_error.ChatLogVersionConflict
	}
	if err := check(); err != nil {
		return agent.CommitReceipt{}, err
	}
	if err := s.validateChatBatch(ctx, path, idx, batch.Changes); err != nil {
		return agent.CommitReceipt{}, err
	}
	header := makeHeader(batch.Key, hash, idx.version(), len(rows))
	if err := slot.append(ctx, path, idx, header, rows, raw); err != nil {
		return agent.CommitReceipt{}, err
	}
	if header.Receipt.First == 1 {
		s.catalog.Remember(chatstorage.LogAddress{ChatID: batch.ChatID, LogPath: path})
	}
	return header.Receipt, nil
}

func makeHeader(key string, hash [32]byte, before int64, rows int) batchHeader {
	return batchHeader{Key: key, Request: hash, Receipt: agent.CommitReceipt{
		First: before + 1, Version: before + int64(rows), RecordedAt: time.Now().UnixMilli(),
	}}
}

func (s *Store) validateChatBatch(ctx context.Context, path string, idx *streamIndex, changes []agent.ConversationChange) error {
	var file *os.File
	if idx.version() > 0 {
		var err error
		file, err = os.Open(path)
		if err != nil {
			return status_error.ChatLogError
		}
		defer file.Close()
	}
	var binding *agent.NativeBinding
	needsBinding := slices.ContainsFunc(changes, func(change agent.ConversationChange) bool {
		return change.Binding != nil || change.Input != nil
	})
	if needsBinding {
		pos, err := idx.bindingPosition()
		if err != nil {
			return err
		}
		if pos.Cursor > 0 {
			row, err := readDiskRow(file, pos.Where)
			if err != nil || row.Chat == nil || row.Chat.Binding == nil {
				return status_error.ChatLogCorrupted
			}
			binding = row.Chat.Binding
		}
	}
	created := idx.version() > 0
	inputs := make(map[string]*agent.HostInput)
	consumed := make(map[string]bool)
	for _, change := range changes {
		if !created && (change.Fact == nil || change.Fact.Type != constants.ChatEventTypeCreated) {
			return status_error.ChatLogRecordInvalid
		}
		switch {
		case change.Fact != nil && change.Fact.Type == constants.ChatEventTypeCreated:
			if created {
				return status_error.ChatLogRecordInvalid
			}
			created = true
		case change.Binding != nil:
			if change.Binding.Cleared && (binding == nil || binding.Cleared || binding.Session != change.Binding.Session) {
				return status_error.ChatLogRecordInvalid
			}
			if handoff := change.Binding.Handoff; handoff != nil && handoff.Claim != nil {
				claim := handoff.Claim
				input, err := findAdmittedInput(file, idx, inputs, claim.HostInvocationID)
				if err != nil {
					return err
				}
				if input == nil || input.Session != change.Binding.Session || input.AdapterInputID != claim.AdapterInputID {
					return status_error.ChatLogRecordInvalid
				}
			}
			binding = change.Binding
		case change.Input != nil:
			input := change.Input
			old, err := idx.lookup("host <> '' AND host = ? AND kind = ?", input.HostInvocationID, indexInput)
			if err != nil {
				return err
			}
			if binding == nil || binding.Cleared || binding.Session != input.Session ||
				old.Cursor != 0 || inputs[input.HostInvocationID] != nil {
				return status_error.ChatLogRecordInvalid
			}
			inputs[input.HostInvocationID] = input
		case change.Consumption != nil:
			host := change.Consumption.HostInvocationID
			old, err := idx.lookup("host <> '' AND host = ? AND kind = ?", host, indexConsumption)
			if err != nil {
				return err
			}
			if consumed[host] || old.Cursor != 0 {
				return status_error.ChatLogIdempotencyConflict
			}
			input, err := findAdmittedInput(file, idx, inputs, host)
			if err != nil {
				return err
			}
			result, err := s.readNativeTerminal(ctx, change.Consumption.Result)
			if err != nil {
				return err
			}
			if input == nil || input.Session != result.Result.Key.Session ||
				!slices.Contains(result.Result.Turn.ConsumedInputIDs, input.AdapterInputID) {
				return status_error.ChatLogRecordInvalid
			}
			consumed[host] = true
		case change.Steering != nil:
			decision := change.Steering
			input, err := findAdmittedInput(file, idx, inputs, decision.HostInvocationID)
			if err != nil {
				return err
			}
			old, err := idx.lookup("host <> '' AND host = ? AND kind = ?", decision.HostInvocationID, indexSteeringDecision)
			if err != nil {
				return err
			}
			if old.Cursor != 0 || input == nil || input.SteeredMessage == nil || changes[0].Steering != decision {
				return status_error.ChatLogRecordInvalid
			}
			if decision.Accepted {
				if len(changes) != 2 || !sameSteeredMessage(changes[1].Fact, input.SteeredMessage) {
					return status_error.ChatLogRecordInvalid
				}
			} else if len(changes) != 1 {
				return status_error.ChatLogRecordInvalid
			}
		case change.Message != nil:
			m := change.Message
			if m.Kind == agent.MessageNativeFinal {
				terminal, err := s.readNativeTerminal(ctx, *m.Result)
				if err != nil {
					return err
				}
				if terminal.Result.FinalMessage == nil && terminal.Body == nil {
					return status_error.ChatLogRecordInvalid
				}
			}
			if m.Kind == agent.MessageNativeFragment {
				if err := s.visitNativeRange(ctx, *m.Fragments, nil); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func sameSteeredMessage(a, b *agent.ChatFact) bool {
	return a != nil && a.Type == b.Type && a.MessageID == b.MessageID && a.ExecutionID == b.ExecutionID &&
		a.InvocationID == b.InvocationID && bytes.Equal(a.Data, b.Data)
}

func findAdmittedInput(file *os.File, idx *streamIndex, inputs map[string]*agent.HostInput, host string) (*agent.HostInput, error) {
	if input := inputs[host]; input != nil {
		return input, nil
	}
	pos, err := idx.lookup("host <> '' AND host = ? AND kind = ?", host, indexInput)
	if err != nil || pos.Cursor == 0 {
		return nil, err
	}
	row, err := readDiskRow(file, pos.Where)
	if err != nil || row.Chat == nil || row.Chat.Input == nil {
		return nil, status_error.ChatLogCorrupted
	}
	return row.Chat.Input, nil
}

func validDiskRow(row diskRow, chat bool) bool {
	if row.Purged {
		return !chat && row.Chat == nil && row.Fragment == nil && row.Terminal == nil && row.DetachedInput == nil
	}
	if chat {
		return row.Chat != nil && row.Fragment == nil && row.Terminal == nil && row.DetachedInput == nil && validChatChange(*row.Chat)
	}
	return row.Chat == nil && ((row.Fragment != nil && row.Terminal == nil && row.DetachedInput == nil && validNativeFragment(*row.Fragment)) ||
		(row.Terminal != nil && row.Fragment == nil && row.DetachedInput == nil && validNativeTerminal(*row.Terminal)) ||
		(row.DetachedInput != nil && row.Fragment == nil && row.Terminal == nil && validHostInput(*row.DetachedInput) &&
			row.DetachedInput.ExecutionID == "" && row.DetachedInput.AssistantMessageID == ""))
}

func validChatChange(change agent.ConversationChange) bool {
	count := 0
	if f := change.Fact; f != nil {
		switch f.Type {
		case constants.ChatEventTypeUnspecified, constants.ChatEventTypeRuntimeEvent,
			constants.ChatEventTypeAssistantMessage, constants.ChatEventTypeToolMessage:
			return false
		case constants.ChatEventTypeUserMessageCreated, constants.ChatEventTypeMessageInherited:
			if !validID(f.MessageID) {
				return false
			}
		case constants.ChatEventTypeExecutionCreated:
			if !validID(f.ExecutionID) && !validID(f.MessageID) {
				return false
			}
		case constants.ChatEventTypeExecutionWatchdogStopRequested:
			var stop eventlog.WatchdogStopRequestedData
			if !validID(f.ExecutionID) || f.MessageID != f.ExecutionID || json.Unmarshal(f.Data, &stop) != nil ||
				stop.ExecutionID != f.ExecutionID || stop.ReasonCode == "" || stop.LastProgressAt <= 0 || stop.RequestedAt < stop.LastProgressAt {
				return false
			}
		case constants.ChatEventTypeExecutionDelivery:
			if !validID(f.ExecutionID) {
				return false
			}
			if f.ExecutionID != f.MessageID {
				var report eventlog.ExecutionDeliveryData
				if !validID(f.MessageID) || json.Unmarshal(f.Data, &report) != nil ||
					report.SourceID != f.MessageID || !report.IsTransferredWorkReport() {
					return false
				}
			}
		case constants.ChatEventTypeExecutionCompleted,
			constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCanceled:
			var fields map[string]json.RawMessage
			if len(f.Data) != 0 && json.Unmarshal(f.Data, &fields) != nil {
				return false
			}
			for _, name := range []string{"usage", "finalMessage", "resultText"} {
				if _, exists := fields[name]; exists {
					return false
				}
			}
		}
		count++
	}
	if m := change.Message; m != nil {
		if !validID(m.MessageID) || m.Revision < 0 || m.ContentType != "" || m.Text != "" || m.ToolCallID != "" || len(m.Data) != 0 {
			return false
		}
		switch m.Kind {
		case agent.MessageComplete:
			if m.Result != nil || m.Fragments != nil {
				return false
			}
		case agent.MessageNativeFinal:
			if m.Result == nil || !validNativeKey(*m.Result) || m.Fragments != nil {
				return false
			}
		case agent.MessageNativeFragment:
			if m.Result != nil || m.Fragments == nil || !validNativeRange(*m.Fragments) {
				return false
			}
		default:
			return false
		}
		count++
	}
	if b := change.Binding; b != nil {
		if !validNativeSession(b.Session) || b.Cleared && (len(b.Configuration) > 0 || b.Handoff != nil) || !validHandoff(b.Handoff) {
			return false
		}
		count++
	}
	if i := change.Input; i != nil {
		if !validHostInput(*i) || !validID(i.ExecutionID) {
			return false
		}
		if f := i.SteeredMessage; f != nil && (i.AssistantMessageID != "" || f.Type != constants.ChatEventTypeUserMessageCreated ||
			f.ExecutionID != i.ExecutionID || !validID(f.MessageID)) {
			return false
		}
		count++
	}
	if c := change.Consumption; c != nil {
		if !validID(c.HostInvocationID) || !validNativeKey(c.Result) {
			return false
		}
		count++
	}
	if decision := change.Steering; decision != nil {
		if !validID(decision.HostInvocationID) {
			return false
		}
		count++
	}
	return count == 1
}

func describe(row diskRow, where location, at int64) rowIndex {
	r := rowIndex{Where: where, At: at}
	switch {
	case row.Purged:
		return r
	case row.Fragment != nil:
		r.Native, r.Message, r.Content = nativeRowID(row.Fragment.Key), row.Fragment.MessageID, row.Fragment.Change.ContentType
		r.Revision = row.Fragment.Change.Revision
		switch row.Fragment.Change.Kind {
		case agent.MessageAppend:
			r.Kind = indexNativeTextAppend
		case agent.MessageReplace:
			r.Kind = indexNativeTextReplace
		case nativeToolOutput:
			r.Kind, r.Tool = indexNativeToolOutput, row.Fragment.Change.ToolCallID
		case agent.MessageToolSnapshot:
			r.Kind, r.Tool = indexNativeTool, row.Fragment.Change.ToolCallID
			if row.Fragment.Patch != nil {
				r.PatchBase = row.Fragment.Patch.Base
			}
		case agent.MessageClassify:
			r.Kind = indexNativeClassification
		case agent.MessageEvent:
			r.Kind, r.Tool = indexNativeEvent, row.Fragment.Change.ToolCallID
		}
	case row.DetachedInput != nil:
		r.Kind, r.Native = indexDetachedInput, detachedRowID(row.DetachedInput.Session, row.DetachedInput.HostInvocationID)
		r.Adapter = adapterRowID(row.DetachedInput.Session, row.DetachedInput.AdapterInputID)
	case row.Terminal != nil:
		result := row.Terminal.Result
		r.Kind, r.Native = indexNativeTerminal, nativeRowID(result.Key)
		if !slices.Contains(result.Unavailable, acpmeta.ReceiptConsumedInputsUnavailable) {
			for _, id := range result.Turn.ConsumedInputIDs {
				r.ConsumedAdapters = append(r.ConsumedAdapters, adapterRowID(result.Key.Session, id))
			}
		}
		if row.Terminal.Body != nil {
			r.Message = row.Terminal.Body.MessageID
		}
		if row.Terminal.Result.FinalMessage != nil {
			r.Message = row.Terminal.Result.FinalMessage.ID
		}
	case row.Chat.Fact != nil:
		f := row.Chat.Fact
		r.Message, r.Execution = f.MessageID, f.ExecutionID
		switch f.Type {
		case constants.ChatEventTypeUserMessageCreated:
			r.Kind = indexUserMessage
		case constants.ChatEventTypeMessageInherited:
			r.Kind = indexInherited
		case constants.ChatEventTypeExecutionCreated:
			r.Kind = indexExecutionCreated
			var marker struct {
				// Review is the private authorization frozen by Chat at admission.
				Review *struct{} `json:"review"`
			}
			r.ReviewAdmission = json.Unmarshal(f.Data, &marker) == nil && marker.Review != nil
			if r.Execution == "" {
				r.Execution = r.Message
			}
			if r.Message == "" {
				r.Message = r.Execution
			}
		case constants.ChatEventTypeExecutionDelivery:
			if f.MessageID != f.ExecutionID {
				r.Kind = indexAssistantMessage
			}
		case constants.ChatEventTypeExecutionCompleted:
			r.Kind = indexExecutionCompleted
		case constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCanceled:
			r.Kind = indexExecutionEnded
		case constants.ChatEventTypeManagedSkillChanged, constants.ChatEventTypeManagedConnectorChanged:
			r.Kind = indexManagedResourceChange
		case constants.ChatEventTypeSourceModelSelected:
			r.Kind = indexSourceModelChanged
		case constants.ChatEventTypeElicitationRequested, constants.ChatEventTypeElicitationResolved:
			var question struct {
				// ElicitationID 是请求和结果共用的权威身份。
				ElicitationID string `json:"elicitationId"`
			}
			if json.Unmarshal(f.Data, &question) == nil && question.ElicitationID != "" {
				r.Message = "question:" + question.ElicitationID
				if f.Type == constants.ChatEventTypeElicitationRequested {
					r.Kind = indexQuestionRequested
				} else {
					r.Kind = indexQuestionResolved
				}
			}
		}
	case row.Chat.Message != nil:
		m := row.Chat.Message
		r.Message, r.Execution = m.MessageID, m.ExecutionID
		switch m.Kind {
		case agent.MessageNativeFragment:
			r.Kind = indexAssistantMessage
			r.DisplayLink = true
		case agent.MessageNativeFinal:
			r.Kind = indexTextReplace
			r.DisplayLink = true
		case agent.MessageComplete:
			r.Kind = indexMessageComplete
		}
	case row.Chat.Binding != nil:
		r.Kind = indexBinding
	case row.Chat.Input != nil:
		r.Kind, r.Host, r.Execution = indexInput, row.Chat.Input.HostInvocationID, row.Chat.Input.ExecutionID
		r.Adapter = adapterRowID(row.Chat.Input.Session, row.Chat.Input.AdapterInputID)
	case row.Chat.Consumption != nil:
		r.Kind, r.Host = indexConsumption, row.Chat.Consumption.HostInvocationID
	case row.Chat.Steering != nil:
		r.Kind, r.Host = indexSteeringDecision, row.Chat.Steering.HostInvocationID
	}
	return r
}

// Delete removes the public log and independently managed file result directory.
func (s *Store) Delete(chatID string) error {
	slot := s.chatSlot(chatID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	path, err := s.LogPath(chatID)
	if err != nil {
		return err
	}
	fileChanges, err := s.FileChangesDirectory(chatID)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return status_error.ChatLogError
	}
	if err := os.RemoveAll(fileChanges); err != nil {
		return status_error.ChatLogError
	}
	if rel, e := filepath.Rel(s.root, path); e == nil {
		s.indexes.delete(context.Background(), rel)
	}
	if _, err := os.Stat(filepath.Dir(path)); err == nil {
		if err := syncDirectory(filepath.Dir(path)); err != nil {
			return err
		}
	}
	s.catalog.Remove(chatID)
	return nil
}

// Close releases the derived index connection and any private fallback files.
func (s *Store) Close() { s.indexes.close() }

func validHandoff(h *agent.NativeHandoff) bool {
	if h == nil {
		return true
	}
	if len(h.History) > constants.RuntimeHistoryMaximumTurns ||
		(h.Summary != nil && !validNativeKey(*h.Summary)) ||
		(h.CompactionSource != nil && (!validNativeSession(*h.CompactionSource) || h.Summary != nil)) ||
		(h.Claim != nil && (!validID(h.Claim.HostInvocationID) || !validID(h.Claim.AdapterInputID))) {
		return false
	}
	for _, pair := range h.History {
		if !validID(pair.UserMessageID) || !validID(pair.AssistantMessageID) {
			return false
		}
	}
	return len(h.History) > 0 || h.Summary != nil || h.CompactionSource != nil
}
