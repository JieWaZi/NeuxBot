package chat

import (
	"context"
	"encoding/json"
	"strings"
	"sync"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventstream"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
)

const subscriberBufferSize = 256

// PublicEvent 是 Chat 服务向 API 和 SSE 调用方交付的安全事件边界。
type PublicEvent struct {
	// SchemaVersion 标识公开事件载荷的结构版本。
	SchemaVersion int `json:"schemaVersion"`
	// Sequence 是持久化事件的恢复游标；transient 事件为零。
	Sequence int64 `json:"sequence,omitempty"`
	// Transient 标识事件仅用于实时展示，不推进恢复游标。
	Transient bool `json:"transient,omitempty"`
	// RecordedAt 是事件发生时间的 Unix 毫秒时间戳。
	RecordedAt int64 `json:"recordedAt"`
	// Type 标识公开事件的业务类型。
	Type constants.ChatEventType `json:"type"`
	// ExecutionID 是事件所属执行标识；Chat 级事件为空。
	ExecutionID string `json:"-"`
	// Live 是尚未被持久快照接管的安全消息增量。
	Live *eventstream.LiveMessageIncrement `json:"live,omitempty"`
	// Message 是已经完成安全投影的持久消息视图。
	Message *messageview.Message `json:"message,omitempty"`
	// FileChanges 是独立文件成果的最小消息更新。
	FileChanges *eventstream.FileChangesUpdate `json:"fileChanges,omitempty"`
	// ExecutionStatus 是对话执行状态；非执行状态事件为空值。
	ExecutionStatus constants.ExecutionStatus `json:"executionStatus,omitempty"`
	// ErrorCode 是可以安全暴露给调用方的错误代码。
	ErrorCode string `json:"errorCode,omitempty"`
	// ErrorMessage 是可以安全暴露给调用方的错误说明。
	ErrorMessage string `json:"errorMessage,omitempty"`
	// ErrorMessageSource 明确区分公开原生原因与应用本地化正文；空值仅用于旧记录。
	ErrorMessageSource constants.ErrorMessageSource `json:"errorMessageSource,omitempty"`
	// ErrorParams 是稳定错误模板使用的安全参数。
	ErrorParams map[string]interface{} `json:"errorParams,omitempty"`
	// ApprovalRequest 是审批请求事件携带的安全交互内容。
	ApprovalRequest *PublicApprovalRequest `json:"approvalRequest,omitempty"`
	// ApprovalResolution 是审批处理事件携带的安全权威结果。
	ApprovalResolution *PublicApprovalResolution `json:"approvalResolution,omitempty"`
	// ElicitationRequest 是结构化输入请求事件携带的安全交互内容。
	ElicitationRequest *PublicElicitationRequest `json:"elicitationRequest,omitempty"`
	// ElicitationResolution 是结构化输入处理事件携带的安全权威结果。
	ElicitationResolution *PublicElicitationResolution `json:"elicitationResolution,omitempty"`
}

// PublicApprovalOption 是公开审批请求中可供用户选择的一项操作。
type PublicApprovalOption struct {
	// ID 是必须原样回传 Runtime 的选项标识。
	ID string `json:"id"`
	// Name 是 Runtime 提供的用户可见名称。
	Name string `json:"name"`
	// Kind 是 Runtime 提供的选项类别。
	Kind string `json:"kind"`
}

// PublicApprovalLocation 是公开审批请求声明的一处安全文件位置。
type PublicApprovalLocation struct {
	// Path 是 Runtime 提供的文件路径。
	Path string `json:"path"`
	// Line 是 Runtime 提供的可选行号；为空表示未提供。
	Line *int `json:"line,omitempty"`
}

// PublicApprovalRequest 是服务向 API 暴露的安全审批请求。
type PublicApprovalRequest struct {
	// ApprovalID 是 NeuxBot 为本次审批生成的稳定交互标识。
	ApprovalID string `json:"approvalId"`
	// 所属执行标识
	ExecutionID string `json:"executionId"`
	// ToolCallID 是 Runtime Session 内对应工具调用的标识。
	ToolCallID string `json:"toolCallId"`
	// Title 是 Runtime 提供的安全操作标题。
	Title string `json:"title"`
	// Kind 是 Runtime 提供的工具类别。
	Kind string `json:"kind,omitempty"`
	// Summary 是 Runtime 提供或由标准字段形成的安全摘要。
	Summary string `json:"summary,omitempty"`
	// Command 是经过长度限制的命令展示摘要。
	Command string `json:"command,omitempty"`
	// Locations 是 Runtime 提供的安全文件位置。
	Locations []PublicApprovalLocation `json:"locations,omitempty"`
	// Options 是 Runtime 允许用户选择的全部有效选项。
	Options []PublicApprovalOption `json:"options"`
}

// PublicApprovalResolution 是服务向 API 暴露的审批处理结果。
type PublicApprovalResolution struct {
	// ApprovalID 是被处理的 NeuxBot 审批标识。
	ApprovalID string `json:"approvalId"`
	// ToolCallID 是对应 Runtime 工具调用标识。
	ToolCallID string `json:"toolCallId"`
	// OptionID 是用户选择的 Runtime 选项标识。
	OptionID string `json:"optionId,omitempty"`
	// OptionName 是用户选择的 Runtime 选项名称。
	OptionName string `json:"optionName,omitempty"`
	// OptionKind 是用户选择的 Runtime 选项类别。
	OptionKind string `json:"optionKind,omitempty"`
	// Command 是本次审批对应的受限命令展示摘要。
	Command string `json:"command,omitempty"`
	// Result 是审批处理的稳定业务结果。
	Result constants.ApprovalResult `json:"result"`
}

// PublicElicitationRequest 是服务向 API 暴露的安全结构化输入请求。
type PublicElicitationRequest struct {
	// AllowSkip 是 CLI 问答明确冻结的跳过约束。
	AllowSkip *bool `json:"allowSkip,omitempty"`
	// ElicitationID 是 NeuxBot 为本次交互生成的稳定标识。
	ElicitationID string `json:"elicitationId"`
	// 所属执行标识
	ExecutionID string `json:"executionId"`
	// ToolCallID 是 Runtime Session 内对应工具调用的标识。
	ToolCallID string `json:"toolCallId,omitempty"`
	// Mode 是 form 或 url。
	Mode string `json:"mode"`
	// Message 是 Runtime 提供的用户可见说明。
	Message string `json:"message"`
	// RequestedSchema 是 form 模式下的 JSON Schema 对象。
	RequestedSchema json.RawMessage `json:"requestedSchema,omitempty"`
	// URL 是 url 模式下需要用户访问的地址。
	URL string `json:"url,omitempty"`
}

// PublicElicitationResolution 是服务向 API 暴露的结构化输入处理结果。
type PublicElicitationResolution struct {
	// ElicitationID 是被处理的 NeuxBot 交互标识。
	ElicitationID string `json:"elicitationId"`
	// ToolCallID 是对应 Runtime 工具调用标识。
	ToolCallID string `json:"toolCallId,omitempty"`
	// Content 是用户提交的表单内容，拒绝或取消时为空。
	Content map[string]any `json:"content,omitempty"`
	// Result 是结构化输入处理的稳定业务结果。
	Result constants.ElicitationResult `json:"result"`
}

// Subscription 保存订阅建立时的公开历史事件和后续公开实时事件。
type Subscription struct {
	// Backlog 是游标之后已经提交并完成安全转换的历史事件。
	Backlog []PublicEvent
	// Events 持续接收安全的持久化 checkpoint 和 transient 实时增量。
	Events <-chan PublicEvent
	// Close 注销订阅并释放通道。
	Close func()
}

// streamEvent 是模块内部实时订阅中二选一的原始事件载荷。
type streamEvent struct {
	// Version wakes a reader after native changes commit.
	Version int64
	// Record 是已经写入 JSONL、可以推进恢复游标的权威记录。
	Record *eventlog.Record
	// Live 是不等待 JSONL 聚合窗口的 transient 实时消息增量。
	Live *eventstream.PublicEvent
}

// streamSubscriber 在同一注册表声明消费范围，生命周期观察不领取正文或实时增量。
type streamSubscriber struct {
	// listener 复用统一的有界通道和注销生命周期。
	listener chan streamEvent
	// cancel 解除转发协程对慢消费者的阻塞。
	cancel context.CancelFunc
	// executionID 非空时只接收该执行的生命周期提交信号。
	executionID string
}

// executionLifecycleRecord 限定后台业务观察需要的稀疏持久事实。
func executionLifecycleRecord(kind constants.ChatEventType) bool {
	switch kind {
	case constants.ChatEventTypeExecutionCreated, constants.ChatEventTypeExecutionStarted, constants.ChatEventTypeExecutionCompleted, constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCanceled:
		return true
	}
	return false
}

// subscriptionHub 只负责进程内实时订阅者的注册、广播和释放。
// 权威 backlog 由调用方从 eventlog 读取，避免将持久化与内存广播混为一体。
type subscriptionHub struct {
	// mutex 保护订阅者集合和递增标识。
	mutex sync.Mutex
	// subscribers 按对话标识保存实时事件订阅者。
	subscribers map[string]map[uint64]streamSubscriber
	// latestLive 按对话保留当前执行尚未持久化的尚未被持久版本覆盖的有界安全增量。
	latestLive map[string][]eventstream.PublicEvent
	// lostLiveRevision 记录恢复缓存超限后必须由完整消息覆盖的位置，禁止尾帧冒充起点。
	lostLiveRevision map[string]int64
	// nextSubscriberID 为进程内订阅生成递增标识。
	nextSubscriberID uint64
}

// newSubscriptionHub 创建空的实时订阅中心。
func newSubscriptionHub() *subscriptionHub {
	return &subscriptionHub{
		subscribers:      make(map[string]map[uint64]streamSubscriber),
		latestLive:       make(map[string][]eventstream.PublicEvent),
		lostLiveRevision: make(map[string]int64),
	}
}

// add 在读取 backlog 前注册订阅者，防止提交与订阅建立之间出现事件缺口。
func (h *subscriptionHub) add(ctx context.Context, chatID string, executionID string) (uint64, <-chan streamEvent, context.Context) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	h.nextSubscriberID++
	subscriberID := h.nextSubscriberID
	if h.subscribers[chatID] == nil {
		h.subscribers[chatID] = make(map[uint64]streamSubscriber)
	}
	listener := make(chan streamEvent, subscriberBufferSize)
	streamContext, cancel := context.WithCancel(ctx)
	h.subscribers[chatID][subscriberID] = streamSubscriber{listener: listener, cancel: cancel, executionID: executionID}
	if h.lostLiveRevision[chatID] > 0 && executionID == "" {
		h.removeLocked(chatID, subscriberID)
	} else if frames := h.latestLive[chatID]; executionID == "" && len(frames) > 0 {
		// 重放只发送未覆盖操作；按同一载荷预算分帧，最后帧号仍与实时流衔接。
		latest := frames[len(frames)-1]
		updates := []messageview.MessageIncrement{}
		for _, frame := range frames {
			updates = append(updates, eventstream.ClonePublicEvent(frame).Live.Updates...)
		}
		batches := [][]messageview.MessageIncrement{}
		for len(updates) > 0 {
			count, bytes := 0, 0
			for count < len(updates) && count < 128 {
				encoded, _ := json.Marshal(updates[count])
				if count > 0 && bytes+len(encoded) > 64*1024 {
					break
				}
				bytes += len(encoded)
				count++
			}
			batches = append(batches, updates[:count:count])
			updates = updates[count:]
		}
		for index, batch := range batches {
			live := eventstream.ClonePublicEvent(latest)
			live.Live.Sequence = latest.Live.Sequence - int64(len(batches)-index-1)
			live.Live.Updates = batch
			live.Live.BaseRevision = batch[0].BaseRevision
			live.Live.Revision = batch[len(batch)-1].Revision
			listener <- streamEvent{Live: &live}
		}
	}
	return subscriberID, listener, streamContext
}

// publishCommitted 按提交顺序广播可以推进恢复游标的权威记录。
func (h *subscriptionHub) publishCommitted(
	chatID string,
	records []eventlog.Record,
) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	for _, record := range records {
		if record.Type == constants.ChatEventTypeAssistantMessage || record.Type == constants.ChatEventTypeToolMessage {
			var message eventlog.RuntimeMessageData
			if json.Unmarshal(record.Data, &message) == nil {
				h.coverLive(chatID, record.MessageID, message.MessageRevision)
			}
		}
		if record.Type == constants.ChatEventTypeExecutionCompleted ||
			record.Type == constants.ChatEventTypeExecutionFailed ||
			record.Type == constants.ChatEventTypeExecutionCanceled {
			delete(h.latestLive, chatID)
			delete(h.lostLiveRevision, chatID)
			break
		}
	}
	for subscriberID, subscriber := range h.subscribers[chatID] {
		listener := subscriber.listener
		delivered := true
		for _, record := range records {
			if subscriber.executionID != "" && (record.ExecutionID != subscriber.executionID || !executionLifecycleRecord(record.Type)) {
				continue
			}
			committed := record
			select {
			case listener <- streamEvent{Record: &committed}:
			default:
				delivered = false
			}
			if !delivered {
				break
			}
		}
		if !delivered {
			h.removeLocked(chatID, subscriberID)
		}
	}
}

// publishCheckpoint wakes the public stream only; execution observers receive lifecycle facts.
func (h *subscriptionHub) publishCheckpoint(chatID string, version int64) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	h.wakeCheckpoint(chatID, version)
}

func (h *subscriptionHub) publishMessageCheckpoint(chatID string, version int64, messageID string, revision int64) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	h.coverLive(chatID, messageID, revision)
	h.wakeCheckpoint(chatID, version)
}

// coverLive 从重连缓存移除已由持久消息覆盖的实时帧。
func (h *subscriptionHub) coverLive(chatID, messageID string, revision int64) {
	if revision >= h.lostLiveRevision[chatID] {
		delete(h.lostLiveRevision, chatID)
	}
	frames := h.latestLive[chatID]
	first := 0
	for first < len(frames) && frames[first].Live.MessageID == messageID && frames[first].Live.Revision <= revision {
		first++
	}
	clear(frames[:first])
	frames = frames[first:]
	if len(frames) == 0 {
		delete(h.latestLive, chatID)
		return
	}
	// 独立用量替换可以从持久覆盖点继续。
	if metadataOnlyLive(frames[0]) && frames[0].Live.BaseRevision < revision {
		frame := eventstream.ClonePublicEvent(frames[0])
		frame.Live.BaseRevision = revision
		frame.Live.Updates[0].BaseRevision = revision
		frames[0] = frame
	}
	h.latestLive[chatID] = frames
}

func (h *subscriptionHub) wakeCheckpoint(chatID string, version int64) {
	for id, subscriber := range h.subscribers[chatID] {
		if subscriber.executionID != "" {
			continue
		}
		select {
		case subscriber.listener <- streamEvent{Version: version}:
		default:
			h.removeLocked(chatID, id)
		}
	}
}

// publishLive 广播不带权威 Sequence 的 transient 消息增量。
func (h *subscriptionHub) publishLive(
	chatID string,
	event eventstream.PublicEvent,
) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	if event.Live == nil {
		return
	}
	frames := h.latestLive[chatID]
	if len(frames) > 0 && frames[0].Live.Generation != event.Live.Generation {
		frames = nil
		delete(h.lostLiveRevision, chatID)
	}
	// 连续用量/无正文输入在恢复缓存中只保留一个有覆盖范围的替换，运行中的消费者仍接收原帧。
	if len(frames) > 0 && metadataOnlyLive(frames[len(frames)-1]) && metadataOnlyLive(event) {
		previous := frames[len(frames)-1]
		merged := eventstream.ClonePublicEvent(event)
		change := merged.Live.Updates[len(merged.Live.Updates)-1]
		change.BaseRevision = previous.Live.BaseRevision
		change.Revision = merged.Live.Revision
		if change.RunMetrics == nil {
			for i := len(merged.Live.Updates) - 1; i >= 0; i-- {
				if merged.Live.Updates[i].RunMetrics != nil {
					change.RunMetrics = merged.Live.Updates[i].RunMetrics
					break
				}
			}
		}
		if change.RunMetrics == nil {
			for i := len(previous.Live.Updates) - 1; i >= 0; i-- {
				if previous.Live.Updates[i].RunMetrics != nil {
					change.RunMetrics = previous.Live.Updates[i].RunMetrics
					break
				}
			}
		}
		merged.Live.BaseRevision = previous.Live.BaseRevision
		merged.Live.Updates = []messageview.MessageIncrement{change}
		frames = frames[:len(frames)-1]
		frames = append(frames, merged)
	} else {
		frames = append(frames, eventstream.ClonePublicEvent(event))
	}
	// 不把末尾帧冒充完整恢复起点；预算超限交由原端口恢复。
	if len(frames) >= subscriberBufferSize {
		h.lostLiveRevision[chatID] = frames[len(frames)-1].Live.Revision
		delete(h.latestLive, chatID)
	} else {
		h.latestLive[chatID] = frames
	}
	for subscriberID, subscriber := range h.subscribers[chatID] {
		if subscriber.executionID != "" {
			continue
		}
		listener := subscriber.listener
		live := eventstream.ClonePublicEvent(event)
		select {
		case listener <- streamEvent{Live: &live}:
		default:
			h.removeLocked(chatID, subscriberID)
		}
	}
}

// metadataOnlyLive 只允许合并独立用量替换或空操作，不跨越正文、阶段和工具变化。
func metadataOnlyLive(event eventstream.PublicEvent) bool {
	if event.Live == nil || len(event.Live.Updates) == 0 {
		return false
	}
	for _, update := range event.Live.Updates {
		if len(update.Parts) != 0 {
			return false
		}
	}
	return true
}

// remove 注销指定订阅者；重复调用保持幂等。
func (h *subscriptionHub) remove(chatID string, subscriberID uint64) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	h.removeLocked(chatID, subscriberID)
}

func (h *subscriptionHub) removeLocked(chatID string, subscriberID uint64) {
	listeners := h.subscribers[chatID]
	subscriber, exists := listeners[subscriberID]
	if !exists {
		return
	}
	subscriber.cancel()
	close(subscriber.listener)
	delete(listeners, subscriberID)
	if len(listeners) == 0 {
		delete(h.subscribers, chatID)
	}
}

// closeChat 清理已提交删除的 Chat 的订阅与实时缓存。
func (h *subscriptionHub) closeChat(chatID string) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	h.closeChatLocked(chatID)
}

func (h *subscriptionHub) closeChatLocked(chatID string) {
	for _, subscriber := range h.subscribers[chatID] {
		subscriber.cancel()
		close(subscriber.listener)
	}
	delete(h.subscribers, chatID)
	delete(h.latestLive, chatID)
	delete(h.lostLiveRevision, chatID)
}

// closeAll 关闭进程内全部订阅，不影响任何权威事件。
func (h *subscriptionHub) closeAll() {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	for chatID := range h.subscribers {
		h.closeChatLocked(chatID)
	}
	clear(h.latestLive)
	clear(h.lostLiveRevision)
}

// ListEvents 返回游标之后已经完成安全转换的权威事件。
func (m *service) ListEvents(
	ctx context.Context,
	chatID string,
	after int64,
	limit int,
) ([]PublicEvent, error) {
	if after < 0 || limit < 0 {
		return nil, status_error.BadRequest
	}
	window, err := m.readProjectionWindow(chatID, after, limit)
	if err != nil {
		return nil, err
	}
	adapter, backlog, err := m.replayPublic(ctx, chatID, window.Records, after)
	if err != nil {
		logx.Errorf(
			"project public chat events failed: chat_id=%s error=%v",
			strings.TrimSpace(chatID),
			err,
		)
		return nil, status_error.ChatLogError
	}
	if journal, ok := m.logStore.(*conversationJournal); ok && limit > len(backlog) {
		// Internal binding/input rows and superseded body checkpoints do not consume the public limit.
		through, err := journal.ReadVersion(ctx, chatID)
		if err != nil {
			return nil, err
		}
		cursor := window.LatestSequence
		for cursor < through && len(backlog) < limit {
			rows, err := journal.readAfter(ctx, chatID, cursor, int(min(256, through-cursor)))
			if err != nil {
				return nil, err
			}
			for _, row := range rows {
				projected, visible, err := journal.applyPublic(ctx, adapter, row)
				if err != nil {
					return nil, err
				}
				if visible {
					backlog = append(backlog, publicEventFromStream(projected))
					if len(backlog) == limit {
						return backlog, nil
					}
				}
			}
			cursor = rows[len(rows)-1].Sequence
		}
	}
	return backlog, nil
}

// SubscribeEvents 先注册实时监听者，再建立公开事件视图，避免订阅窗口出现事件缺口。
func (m *service) SubscribeEvents(
	ctx context.Context,
	chatID string,
	after int64,
) (Subscription, error) {
	chatID = strings.TrimSpace(chatID)
	if after < 0 {
		return Subscription{}, status_error.BadRequest
	}
	// 先注册再回读；期间新提交的原始事件进入 listener，随后由同一个 Adapter 去重并转换。
	subscriberID, listener, streamContext := m.subscriptions.add(ctx, chatID, "")
	window, err := m.readProjectionWindow(chatID, after, 0)
	if err != nil {
		m.subscriptions.remove(chatID, subscriberID)
		return Subscription{}, err
	}
	adapter, backlog, err := m.replayPublic(ctx, chatID, window.Records, after)
	if err != nil {
		m.subscriptions.remove(chatID, subscriberID)
		logx.Errorf(
			"project chat event subscription failed: chat_id=%s error=%v",
			chatID,
			err,
		)
		return Subscription{}, status_error.ChatLogError
	}
	revisions := adapter.MessageRevisions()
	adapter.ReleaseHistory()
	latestSequence := window.LatestSequence
	events := make(chan PublicEvent, subscriberBufferSize)
	go m.forwardPublicEvents(
		streamContext,
		chatID,
		subscriberID,
		listener,
		adapter,
		latestSequence,
		revisions,
		events,
	)
	return Subscription{
		Backlog: backlog,
		Events:  events,
		Close: func() {
			m.subscriptions.remove(chatID, subscriberID)
		},
	}, nil
}

// SubscribeExecutionEvents 在原订阅中心先注册精确执行，再用窄权威快照补偿，不构建 UI 消息。
func (m *service) SubscribeExecutionEvents(ctx context.Context, chatID, executionID string) (Subscription, error) {
	chatID, executionID = strings.TrimSpace(chatID), strings.TrimSpace(executionID)
	if chatID == "" || executionID == "" {
		return Subscription{}, status_error.BadRequest
	}
	subscriberID, listener, streamContext := m.subscriptions.add(ctx, chatID, executionID)
	snapshot, err := m.ReadExecutionOutcome(ctx, chatID, executionID)
	if err != nil {
		m.subscriptions.remove(chatID, subscriberID)
		return Subscription{}, err
	}
	events := make(chan PublicEvent, subscriberBufferSize)
	go func() {
		defer close(events)
		defer m.subscriptions.remove(chatID, subscriberID)
		sequence := snapshot.LatestSequence
		for {
			select {
			case <-streamContext.Done():
				return
			case incoming, open := <-listener:
				if !open {
					return
				}
				if incoming.Record == nil || incoming.Record.Sequence <= sequence {
					continue
				}
				outcome, err := m.ReadExecutionOutcome(streamContext, chatID, executionID)
				if err != nil {
					logx.Errorf("read subscribed execution state failed: chat_id=%s execution_id=%s error=%v", chatID, executionID, err)
					return
				}
				sequence = outcome.LatestSequence
				if !sendPublicEvent(streamContext, events, executionOutcomeEvent(outcome)) {
					return
				}
			}
		}
	}()
	return Subscription{Backlog: []PublicEvent{executionOutcomeEvent(snapshot)}, Events: events, Close: func() { m.subscriptions.remove(chatID, subscriberID) }}, nil
}

// executionOutcomeEvent 只交付执行身份、持久位置和生命周期结论，正文按业务需要另读。
func executionOutcomeEvent(outcome ExecutionOutcome) PublicEvent {
	kind := constants.ChatEventTypeExecutionCreated
	switch outcome.Execution.Status {
	case constants.ExecutionStatusRunning:
		kind = constants.ChatEventTypeExecutionStarted
	case constants.ExecutionStatusCompleted:
		kind = constants.ChatEventTypeExecutionCompleted
	case constants.ExecutionStatusFailed:
		kind = constants.ChatEventTypeExecutionFailed
	case constants.ExecutionStatusCanceled:
		kind = constants.ChatEventTypeExecutionCanceled
	}
	return PublicEvent{SchemaVersion: constants.ChatLogSchemaVersion, Sequence: outcome.LatestSequence, RecordedAt: outcome.Execution.UpdatedAt, Type: kind, ExecutionID: outcome.Execution.ID, ExecutionStatus: outcome.Execution.Status, ErrorCode: outcome.Execution.ErrorCode, ErrorMessage: outcome.FailureMessage, ErrorParams: outcome.ErrorParams, ErrorMessageSource: outcome.ErrorMessageSource}
}

// readProjectionWindow 读取公开事件适配所需的最小权威记录窗口并统一错误语义。
func (m *service) readProjectionWindow(
	chatID string,
	after int64,
	limit int,
) (eventlog.ProjectionWindow, error) {
	chatID = strings.TrimSpace(chatID)
	window, err := m.logStore.ReadProjectionAfter(chatID, after, limit)
	if err == nil {
		return window, nil
	}
	return eventlog.ProjectionWindow{}, err
}

// forwardPublicEvents 将订阅窗口内积压的原始事件衔接到同一个安全公开事件视图。
func (m *service) forwardPublicEvents(
	ctx context.Context,
	chatID string,
	subscriberID uint64,
	listener <-chan streamEvent,
	adapter *eventstream.Adapter,
	latestSequence int64,
	revisions map[string]int64,
	events chan<- PublicEvent,
) {
	defer close(events)
	defer m.subscriptions.remove(chatID, subscriberID)
	// 新订阅可以跳过权威基线已覆盖的前缀。开始交付后保留帧号连续性，
	// 即使随后的检查点已经覆盖某个排队帧。
	var liveGeneration string
	for {
		select {
		case <-ctx.Done():
			return
		case incoming, open := <-listener:
			if !open {
				return
			}
			if incoming.Live != nil {
				live := publicEventFromStream(*incoming.Live)
				if live.Live != nil && liveGeneration != live.Live.Generation {
					if live.Live.Revision <= revisions[live.Live.MessageID] {
						continue
					}
					liveGeneration = live.Live.Generation
				}
				if !sendPublicEvent(ctx, events, live) {
					return
				}
				continue
			}
			if journal, ok := m.logStore.(*conversationJournal); ok {
				target := incoming.Version
				if incoming.Record != nil {
					target = incoming.Record.Sequence
				}
				if target <= latestSequence {
					continue
				}
				rows, err := journal.readAfter(ctx, chatID, latestSequence, int(target-latestSequence))
				if err != nil {
					return
				}
				for _, row := range rows {
					projected, visible, err := journal.applyPublic(ctx, adapter, row)
					if err != nil {
						logx.Errorf("project native chat checkpoint: chat_id=%s sequence=%d error=%v", chatID, row.Sequence, err)
						return
					}
					latestSequence = row.Sequence
					if visible {
						if projected.Message != nil {
							revisions[projected.Message.ID] = max(revisions[projected.Message.ID], projected.Message.LiveRevision)
						}
						if !sendPublicEvent(ctx, events, publicEventFromStream(projected)) {
							return
						}
					}
				}
				continue
			}
			if incoming.Record == nil || incoming.Record.Sequence <= latestSequence {
				continue
			}
			streamPublic, err := adapter.Apply(*incoming.Record)
			if err != nil {
				logx.Errorf(
					"project committed chat event failed: chat_id=%s sequence=%d error=%v",
					chatID,
					incoming.Record.Sequence,
					err,
				)
				return
			}
			public := publicEventFromStream(streamPublic)
			latestSequence = public.Sequence
			// 审批等独立元数据不能覆盖尚未持久化的正文与工具增量。
			if public.Message != nil &&
				public.Message.LiveRevision > revisions[public.Message.ID] {
				revisions[public.Message.ID] = public.Message.LiveRevision
			}
			if !sendPublicEvent(ctx, events, public) {
				return
			}
		}
	}
}

// publicEventsFromStream 将内部事件流投影为稳定的 Chat 服务结果。
func publicEventsFromStream(events []eventstream.PublicEvent) []PublicEvent {
	result := make([]PublicEvent, len(events))
	for index, event := range events {
		result[index] = publicEventFromStream(event)
	}
	return result
}

// publicEventFromStream 隔离内部事件流类型，避免 API 和生成契约依赖 internal 包。
func publicEventFromStream(event eventstream.PublicEvent) PublicEvent {
	return PublicEvent{
		SchemaVersion:         event.SchemaVersion,
		Sequence:              event.Sequence,
		Transient:             event.Transient,
		RecordedAt:            event.RecordedAt,
		Type:                  event.Type,
		ExecutionID:           event.ExecutionID,
		Message:               event.Message,
		Live:                  event.Live,
		FileChanges:           event.FileChanges,
		ExecutionStatus:       event.ExecutionStatus,
		ErrorCode:             event.ErrorCode,
		ErrorMessage:          event.ErrorMessage,
		ErrorParams:           event.ErrorParams,
		ErrorMessageSource:    event.ErrorMessageSource,
		ApprovalRequest:       publicApprovalRequest(event.ExecutionID, event.ApprovalRequest),
		ApprovalResolution:    publicApprovalResolution(event.ApprovalResolution),
		ElicitationRequest:    publicElicitationRequest(event.ExecutionID, event.ElicitationRequest),
		ElicitationResolution: publicElicitationResolution(event.ElicitationResolution),
	}
}

func publicApprovalRequest(executionID string, request *eventlog.ApprovalRequestedData) *PublicApprovalRequest {
	if request == nil {
		return nil
	}
	locations := make([]PublicApprovalLocation, len(request.Locations))
	for index, location := range request.Locations {
		locations[index] = PublicApprovalLocation{Path: location.Path, Line: location.Line}
	}
	options := make([]PublicApprovalOption, len(request.Options))
	for index, option := range request.Options {
		options[index] = PublicApprovalOption{ID: option.ID, Name: option.Name, Kind: option.Kind}
	}
	return &PublicApprovalRequest{
		ApprovalID:  request.ApprovalID,
		ExecutionID: executionID,
		ToolCallID:  request.ToolCallID,
		Title:       request.Title,
		Kind:        request.Kind,
		Summary:     request.Summary,
		Command:     request.Command,
		Locations:   locations,
		Options:     options,
	}
}

func publicApprovalResolution(resolution *eventlog.ApprovalResolvedData) *PublicApprovalResolution {
	if resolution == nil {
		return nil
	}
	return &PublicApprovalResolution{
		ApprovalID: resolution.ApprovalID,
		ToolCallID: resolution.ToolCallID,
		OptionID:   resolution.OptionID,
		OptionName: resolution.OptionName,
		OptionKind: resolution.OptionKind,
		Command:    resolution.Command,
		Result:     resolution.Result,
	}
}

func publicElicitationRequest(executionID string, request *eventlog.ElicitationRequestedData) *PublicElicitationRequest {
	if request == nil {
		return nil
	}
	return &PublicElicitationRequest{
		AllowSkip:       request.AllowSkip,
		ElicitationID:   request.ElicitationID,
		ExecutionID:     executionID,
		ToolCallID:      request.ToolCallID,
		Mode:            request.Mode,
		Message:         request.Message,
		RequestedSchema: append(json.RawMessage(nil), request.RequestedSchema...),
		URL:             request.URL,
	}
}

func publicElicitationResolution(
	resolution *eventlog.ElicitationResolvedData,
) *PublicElicitationResolution {
	if resolution == nil {
		return nil
	}
	var content map[string]any
	if resolution.Content != nil {
		content = make(map[string]any, len(resolution.Content))
		for key, value := range resolution.Content {
			content[key] = value
		}
	}
	return &PublicElicitationResolution{
		ElicitationID: resolution.ElicitationID,
		ToolCallID:    resolution.ToolCallID,
		Content:       content,
		Result:        resolution.Result,
	}
}

// sendPublicEvent 在订阅关闭时停止等待慢消费者。
func sendPublicEvent(ctx context.Context, target chan<- PublicEvent, event PublicEvent) bool {
	select {
	case <-ctx.Done():
		return false
	case target <- event:
		return true
	}
}
