package chat

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/changes"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workspace"
	"github.com/JieWaZi/NeuxBot/server/internal/workspacefiles"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// ForkInput 保存用户明确选择的会话、回合及幂等请求身份。
type ForkInput struct {
	// ChatID 是普通伙伴来源会话。
	ChatID string
	// ExecutionID 是来源中结束的回合。
	ExecutionID string
	// ClientRequestID 在同一次逻辑操作的网络重试间保持不变。
	ClientRequestID string
}

// NativeForkInput 只向内部 Runtime 端口提供冻结的原生执行事实。
type NativeForkInput struct {
	// BeforeFork 在真实原生分叉调用前持久记录副作用边界。
	BeforeFork func(context.Context) error
	// ReceiptDirectory 保存适配器对账记录，不属于前端可访问的工作区。
	ReceiptDirectory string
	// ReconcileOnly 要求适配器只对账上一次原生结果，不能重新创建。
	ReconcileOnly bool
	// Boundary 是来源回合规范原生结果确认的位置。
	Boundary agent.NativeForkBoundary
	// Configuration 是来源回合冻结的执行设置。
	Configuration eventlog.ExecutionCreatedData
	// ChatID 是需要重新核验当前工作范围和资源的来源聊天。
	ChatID string
	// BranchChatID 是已冻结的可见分支标识，供构造分支自己的目录声明。
	BranchChatID string
	// Workspace 是分支会话实际使用的执行目录。
	Workspace string
}

// NativeFork 在明确越过原生副作用边界前验证配置，再创建独立 Session。
type NativeFork struct {
	// Execute 创建或对账原生 Session；不能发送历史 Prompt。
	Execute func(context.Context, NativeForkInput) (agent.NativeBinding, error)
}

// forkPayload 固化发布所需的历史，避免重试时读取已经变化的父会话。
type forkPayload struct {
	// Created 是子 Chat 的身份和冻结项目范围。
	Created eventlog.ChatCreatedData `json:"created"`
	// Messages 是重新分配展示身份后的继承历史。
	Messages []messageview.InheritedMessage `json:"messages"`
	// Boundary 是分叉边界的最小原生位置。
	Boundary agent.NativeForkBoundary `json:"boundary"`
	// Binding 是实际原生分叉返回的会话和兼容事实。
	Binding *agent.NativeBinding `json:"binding,omitempty"`
	// LastExecutionID 是子 Session 对应的最后继承消息身份，仅用于续接游标。
	LastExecutionID string `json:"lastExecutionId"`
}

// ForkChat 在共享操作锁下准备历史、调用原生分叉并发布可重建的完整事实。
func (m *service) ForkChat(ctx context.Context, input ForkInput, fork NativeFork) (string, error) {
	input.ChatID = strings.TrimSpace(input.ChatID)
	input.ExecutionID = strings.TrimSpace(input.ExecutionID)
	input.ClientRequestID = strings.TrimSpace(input.ClientRequestID)
	if input.ChatID == "" || input.ExecutionID == "" || input.ClientRequestID == "" || len(input.ClientRequestID) > 128 || fork.Execute == nil {
		return "", status_error.BadRequest
	}
	directory := m.storage.ForkDirectory(input.ChatID, input.ClientRequestID)
	observed, observedExists, err := chatstorage.ReadForkOperation(directory)
	if err != nil {
		return "", err
	}
	if observedExists && (observed.SourceChatID != input.ChatID || observed.ExecutionID != input.ExecutionID) {
		return "", status_error.CreateRequestConflict
	}
	// 已终结的请求不再持有历史负载；只需来源锁即可返回幂等结果。
	if observedExists && (observed.Published || observed.Cancelled) {
		release, lockErr := chatstorage.AcquireOperation(m.storage.Root(), input.ChatID)
		if lockErr != nil {
			return "", lockErr
		}
		defer release()
		if observed.Published {
			return observed.ChatID, nil
		}
		return "", status_error.ChatForkUnavailable
	}
	var wakerID, mode string
	if observedExists {
		var prepared forkPayload
		if json.Unmarshal(observed.Payload, &prepared) != nil || !prepared.Created.ValidOwner() {
			return "", status_error.ChatLogCorrupted
		}
		wakerID = prepared.Created.WakerID
		mode = prepared.Created.ChatMode
	} else {
		_, state, readErr := m.loadChatState(input.ChatID)
		if readErr != nil {
			return "", readErr
		}
		wakerID = state.chat.WakerID
		mode = state.chat.ChatMode
	}
	var release func()
	if mode == constants.ChatModeCLI {
		release, err = chatstorage.AcquireChatAdmission(m.storage.Root(), input.ChatID)
	} else if wakerID == "" {
		return "", status_error.ChatLogCorrupted
	} else {
		release, err = chatstorage.AcquireAdmission(m.storage.Root(), wakerID, input.ChatID)
	}
	if err != nil {
		return "", err
	}
	defer release()
	operation, exists, err := chatstorage.ReadForkOperation(directory)
	if err != nil {
		return "", err
	}
	if exists && (operation.SourceChatID != input.ChatID || operation.ExecutionID != input.ExecutionID) {
		return "", status_error.CreateRequestConflict
	}
	if !exists {
		operation, err = m.prepareFork(ctx, input)
		if err != nil {
			return "", err
		}
		if err = m.writeForkOperation(directory, operation); err != nil {
			return "", err
		}
	}
	if operation.Published {
		return operation.ChatID, nil
	}
	if operation.Cancelled {
		return "", status_error.ChatForkUnavailable
	}
	var payload forkPayload
	if json.Unmarshal(operation.Payload, &payload) != nil {
		return "", status_error.ChatLogCorrupted
	}
	if !payload.Created.ValidOwner() || payload.Created.WakerID != wakerID || payload.Created.ChatMode != mode {
		return "", status_error.ChatLogCorrupted
	}
	if !operation.NativeStarted {
		records, state, readErr := m.loadChatState(input.ChatID)
		if readErr != nil {
			return "", readErr
		}
		points, pointErr := m.resolveForkPoints(ctx, input.ChatID, records, state)
		if pointErr != nil {
			return "", pointErr
		}
		valid := false
		for _, point := range points {
			if point.target.ExecutionID == input.ExecutionID && point.target.Available && point.boundary == payload.Boundary {
				valid = true
				break
			}
		}
		if !valid {
			return "", status_error.ChatForkUnavailable
		}
	}
	if !operation.Prepared {
		if err = m.prepareForkWorkspace(operation.ChatID, payload); err != nil {
			return "", err
		}
		operation.Prepared = true
		if err = m.writeForkOperation(directory, operation); err != nil {
			return "", err
		}
	}
	if operation.SessionID == "" {
		reconcileOnly := operation.NativeStarted
		beforeFork := func(ctx context.Context) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			operation.NativeStarted = true
			return m.writeForkOperation(directory, operation)
		}
		binding, forkErr := fork.Execute(ctx, NativeForkInput{BeforeFork: beforeFork, ReceiptDirectory: directory, Boundary: payload.Boundary, Configuration: *payload.Created.ForkConfiguration, ChatID: input.ChatID, BranchChatID: operation.ChatID, Workspace: payload.Created.WorkspaceDirectory, ReconcileOnly: reconcileOnly})
		if forkErr != nil {
			return "", forkErr
		}
		if binding.Session.SessionID == "" || binding.Session.SessionID == payload.Boundary.Session.SessionID {
			return "", status_error.ChatForkIndeterminate
		}
		operation.NativeStarted = true
		operation.SessionID = binding.Session.SessionID
		payload.Binding = &binding
		operation.Payload, err = json.Marshal(payload)
		if err != nil {
			return "", status_error.ChatLogError
		}
		if err = m.writeForkOperation(directory, operation); err != nil {
			return "", err
		}
	}
	releaseChild, err := chatstorage.AcquireOperation(m.storage.Root(), operation.ChatID)
	if err != nil {
		return "", err
	}
	defer releaseChild()
	if err = m.publishFork(ctx, directory, operation, payload); err != nil {
		return "", err
	}
	operation.Published = true
	operation.Payload = nil
	if err = m.writeForkOperation(directory, operation); err != nil {
		return "", err
	}
	return operation.ChatID, nil
}

func (m *service) prepareFork(ctx context.Context, input ForkInput) (chatstorage.ForkOperation, error) {
	records, state, err := m.loadChatState(input.ChatID)
	if err != nil {
		return chatstorage.ForkOperation{}, err
	}
	points, err := m.resolveForkPoints(ctx, input.ChatID, records, state)
	if err != nil {
		return chatstorage.ForkOperation{}, err
	}
	var selected *forkPoint
	for i := range points {
		if points[i].target.ExecutionID == input.ExecutionID {
			selected = &points[i]
			break
		}
	}
	if selected == nil || !selected.target.Available {
		return chatstorage.ForkOperation{}, status_error.ChatForkUnavailable
	}
	builder := messageview.NewMessageViewBuilder()
	checkpoints := make(map[string]eventlog.Record)
	for _, record := range records[:selected.end] {
		if _, err := builder.Apply(record); err != nil {
			return chatstorage.ForkOperation{}, err
		}
		if isNativeCheckpoint(record) {
			checkpoints[record.MessageID] = record
		}
	}
	if len(checkpoints) > 0 {
		journal, ok := m.logStore.(*conversationJournal)
		if !ok {
			return chatstorage.ForkOperation{}, status_error.ChatLogCorrupted
		}
		for _, checkpoint := range checkpoints {
			message, cursor, err := journal.ReadMessageCheckpoint(ctx, input.ChatID, checkpoint.MessageID, checkpoint.Sequence)
			if err != nil {
				return chatstorage.ForkOperation{}, err
			}
			if cursor != checkpoint.Sequence {
				return chatstorage.ForkOperation{}, status_error.ChatForkUnavailable
			}
			if err := builder.ReplaceStoredContent(message, cursor, checkpoint.RecordedAt); err != nil {
				return chatstorage.ForkOperation{}, err
			}
		}
	}
	// 交付可以晚于所选回合，只有已纳入分叉的消息能够继承交付结果。
	for _, record := range records[selected.end:] {
		if record.Type != constants.ChatEventTypeExecutionDelivery || builder.MessageRevision(record.MessageID) == 0 {
			continue
		}
		if _, err := builder.Apply(record); err != nil {
			return chatstorage.ForkOperation{}, err
		}
	}
	messages := builder.Messages()
	if journal, ok := m.logStore.(*conversationJournal); ok {
		if err := journal.fillForkReplies(ctx, records[:selected.end], messages, true); err != nil {
			return chatstorage.ForkOperation{}, err
		}
	}
	// 晚到文件结果不属于后续对话轮次，按已包含消息身份补齐其当前不可变引用。
	references := map[string]*eventlog.FileChangesData{}
	for _, record := range records {
		if record.Type == constants.ChatEventTypeFileChanges {
			var reference eventlog.FileChangesData
			if json.Unmarshal(record.Data, &reference) == nil {
				value := reference
				references[record.MessageID] = &value
			}
		}
	}
	for index := range messages {
		if reference := references[messages[index].ID]; reference != nil {
			messages[index].FileChangeRecord = reference
		}
	}
	chatID := util.New()
	var target string
	switch {
	case state.chat.ChatMode != constants.ChatModeCLI:
		target, err = m.storage.AgentWorkspace(state.chat.WakerID)
	case len(state.chat.AdditionalWorkingDirectories) > 0:
		target = state.chat.AdditionalWorkingDirectories[0]
	default:
		target, err = m.storage.CLIWorkspace(chatID)
	}
	if err != nil {
		return chatstorage.ForkOperation{}, err
	}
	payload := forkPayload{
		Created: eventlog.ChatCreatedData{
			ChatMode:                     state.chat.ChatMode,
			WakerID:                      state.chat.WakerID,
			TeamID:                       state.chat.TeamID,
			ProjectID:                    state.chat.ProjectID,
			ProjectName:                  state.chat.ProjectName,
			WorkspaceDirectory:           target,
			AdditionalWorkingDirectories: state.chat.AdditionalWorkingDirectories,
			Title:                        state.chat.Title + " · 分支",
			ProjectSources:               state.projectSources,
			ForkSourceChatID:             input.ChatID,
			ForkSourceExecutionID:        input.ExecutionID,
			ForkConfiguration:            &selected.configuration,
			ProfileOptimization:          state.profileOptimization,
		},
		Boundary: selected.boundary,
	}
	inheritedIDs := make(map[string]string, len(messages))
	for _, message := range messages {
		if message.Actor == constants.WakerOnboardingActor {
			continue
		}
		sourceMessageID := message.ID
		message.ID = util.New()
		inheritedIDs[sourceMessageID] = message.ID
		message.SourceChatID = input.ChatID
		message.Inherited = true
		message.RunMetrics = nil
		if message.ExecutionID != "" {
			message.ExecutionID = message.ID
			payload.LastExecutionID = message.ID
		}
		if reply := message.ReplyTo; reply != nil {
			message.ReplyTo = nil
			if targetID := inheritedIDs[reply.MessageID]; targetID != "" && targetID != message.ID {
				inheritedReply := *reply
				inheritedReply.MessageID = targetID
				message.ReplyTo = &inheritedReply
			}
		}
		for i := range message.DisplayParts {
			part := &message.DisplayParts[i]
			if part.ID == messageview.DeliveryPartID(sourceMessageID) {
				part.ID = messageview.DeliveryPartID(message.ID)
			} else {
				part.ID = util.New()
			}
		}
		inherited := messageview.InheritedMessage{Message: message, SourceMessageID: sourceMessageID}
		if message.FileChangeRecord != nil {
			summary, err := m.GetMessageFileChanges(context.Background(), input.ChatID, sourceMessageID)
			if err != nil {
				return chatstorage.ForkOperation{}, err
			}
			// 正在收尾的来源不能作为不可变结果继承；保持同一分叉请求可重试。
			if summary.State == "pending" {
				return chatstorage.ForkOperation{}, status_error.WorkspaceResourceConflict
			}
			for _, root := range summary.Roots {
				inherited.FileChangeRoots = append(inherited.FileChangeRoots, root.Path)
			}
		}
		payload.Messages = append(payload.Messages, inherited)
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return chatstorage.ForkOperation{}, status_error.ChatLogError
	}
	return chatstorage.ForkOperation{ChatID: chatID, SourceChatID: input.ChatID, ExecutionID: input.ExecutionID, Payload: data}, nil
}

// prepareForkWorkspace 在持久意图存在后复制文件；失败重试沿用相同目标身份。
func (m *service) prepareForkWorkspace(chatID string, payload forkPayload) error {
	if payload.Created.ChatMode == constants.ChatModeCLI {
		if len(payload.Created.AdditionalWorkingDirectories) == 0 {
			root, err := m.storage.CLIWorkspace(chatID)
			if err != nil || root != payload.Created.WorkspaceDirectory {
				return status_error.ChatDirectoryOwnershipInvalid
			}
			if err := workspace.EnsureCLIWorkspace(root, chatID); err != nil {
				return err
			}
		} else if payload.Created.WorkspaceDirectory != payload.Created.AdditionalWorkingDirectories[0] {
			return status_error.ChatDirectoryOwnershipInvalid
		}
	} else if err := workspace.EnsureAgentWorkspace(payload.Created.WorkspaceDirectory, payload.Created.WakerID); err != nil {
		return err
	}
	source, err := m.storage.ChatRoot(payload.Created.ForkSourceChatID)
	if err != nil {
		return err
	}
	target, err := m.storage.ChatRoot(chatID)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(target, 0700); err != nil {
		return status_error.ManagedWorkspaceError
	}
	for _, message := range payload.Messages {
		for _, attachment := range message.Attachments {
			if attachment.Managed {
				if err := chatstorage.CopyForkAttachment(source, target, attachment.Path); err != nil {
					removed, markerErr := workspacefiles.CopyRemovedAttachmentReference(source, target, attachment.Path)
					if markerErr != nil {
						return markerErr
					}
					if !removed {
						return err
					}
				}
			}
		}
	}
	return nil
}

func (m *service) publishFork(ctx context.Context, directory string, operation chatstorage.ForkOperation, payload forkPayload) error {
	stagingRoot := filepath.Join(directory, "staging")
	staging, err := chatstorage.NewLayout(stagingRoot)
	if err != nil {
		return err
	}
	targetLog, err := m.storage.ChatLogDirectory(operation.ChatID)
	if err != nil {
		return err
	}
	if _, statErr := os.Stat(targetLog); os.IsNotExist(statErr) {
		if err = os.RemoveAll(stagingRoot); err != nil {
			return status_error.ChatLogError
		}
		staged, storeErr := conversation.NewStore(stagingRoot)
		if storeErr != nil {
			return storeErr
		}
		defer staged.Close()
		sourceDirectory, err := m.logStore.FileChangesDirectory(operation.SourceChatID)
		if err != nil {
			return err
		}
		targetDirectory, err := m.logStore.FileChangesDirectory(operation.ChatID)
		if err != nil {
			return err
		}
		copied := map[string]bool{}
		for _, message := range payload.Messages {
			reference := message.FileChangeRecord
			if reference == nil || copied[reference.RecordID] {
				continue
			}
			if err := changes.CloneRecord(sourceDirectory, targetDirectory, reference.RecordID); err != nil {
				return err
			}
			copied[reference.RecordID] = true
		}
		if payload.Binding == nil {
			return status_error.ChatLogCorrupted
		}
		facts := []eventlog.AppendInput{{Type: constants.ChatEventTypeCreated, Data: marshalData(payload.Created)}}
		for _, message := range payload.Messages {
			if message.ID == payload.LastExecutionID {
				boundary := payload.Boundary
				boundary.Session.SessionID = operation.SessionID
				// 分支可能拥有独立 cwd，再次从继承回合分叉时应核对子会话的历史身份。
				boundary.HistoryIdentity = payload.Binding.HistoryIdentity()
				message.ForkBoundary = &boundary
				message.ForkConfiguration = payload.Created.ForkConfiguration
			}
			facts = append(facts, eventlog.AppendInput{Type: constants.ChatEventTypeMessageInherited, MessageID: message.ID, Data: marshalData(message)})
		}
		if err := writeForkFacts(ctx, staged, operation.ChatID, facts); err != nil {
			return err
		}
		version, err := staged.ReadVersion(ctx, operation.ChatID)
		if err != nil {
			return err
		}
		if _, err = staged.Commit(ctx, agent.ConversationBatch{ChatID: operation.ChatID, Key: "fork-binding", ExpectedVersion: version, Changes: []agent.ConversationChange{{Binding: payload.Binding}}}); err != nil {
			return err
		}
		if err = m.storage.PublishForkLog(staging, operation.ChatID); err != nil {
			return err
		}
	} else if statErr != nil {
		return status_error.ChatLogError
	}
	_, state, err := m.loadChatState(operation.ChatID)
	if err != nil {
		return err
	}
	return m.queryIndexes.createChats(ctx, []models.Chat{state.chat})
}

// writeForkFacts 分批提交历史，完整日志在目录原子发布之前保持私有。
func writeForkFacts(ctx context.Context, store *conversation.Store, chatID string, facts []eventlog.AppendInput) error {
	// 保留帧头、摘要和事实封装的空间。单条事实由 Store 校验实际帧长度。
	const preferredRows, preferredPayloadBytes = 64, 8 << 20
	for first := 0; first < len(facts); {
		end := first + 1
		payloadBytes := len(facts[first].Data)
		for end < len(facts) && end-first < preferredRows &&
			len(facts[end].Data) <= preferredPayloadBytes-payloadBytes {
			payloadBytes += len(facts[end].Data)
			end++
		}
		if _, err := store.Commit(ctx, agent.ConversationBatch{
			ChatID: chatID, Key: "fork-history-" + strconv.Itoa(first), ExpectedVersion: int64(first),
			Changes: factsToChanges(facts[first:end]),
		}); err != nil {
			return err
		}
		first = end
	}
	return nil
}

// recoverForks 完成已经取得原生身份的持久操作；结果未知的原生调用保持待对账。
func (m *service) recoverForks(ctx context.Context) error {
	pending := map[string][2]string{}
	err := m.visitForkOperations(func(directory string, operation chatstorage.ForkOperation) error {
		if operation.Published {
			return nil
		}
		if operation.Cancelled {
			return m.removeUnpublishedForkFiles(directory, operation.ChatID)
		}
		childLog, err := m.forkLogExists(operation.ChatID)
		if err != nil {
			return err
		}
		sourceLog, err := m.forkLogExists(operation.SourceChatID)
		if err != nil {
			return err
		}
		if !childLog && !sourceLog {
			return m.cancelUnpublishedFork(directory, operation)
		}
		if operation.SessionID == "" {
			pending[directory] = [2]string{operation.ChatID, operation.SourceChatID}
			return nil
		}
		var payload forkPayload
		if json.Unmarshal(operation.Payload, &payload) != nil {
			return status_error.ChatLogCorrupted
		}
		if err = m.publishFork(ctx, directory, operation, payload); err != nil {
			return err
		}
		operation.Published = true
		operation.Payload = nil
		return m.writeForkOperation(directory, operation)
	})
	if err == nil {
		m.pendingForks.replace(pending)
	}
	return err
}

// visitForkOperations 顺序读取持久分叉操作，供恢复和删除共用。
func (m *service) visitForkOperations(visit func(string, chatstorage.ForkOperation) error) error {
	directories, err := os.ReadDir(filepath.Join(m.storage.Root(), constants.ChatForkDirectoryName))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return status_error.ChatLogError
	}
	for _, entry := range directories {
		if !entry.IsDir() {
			continue
		}
		directory := filepath.Join(m.storage.Root(), constants.ChatForkDirectoryName, entry.Name())
		operation, exists, readErr := chatstorage.ReadForkOperation(directory)
		if readErr != nil {
			return readErr
		}
		if !exists {
			continue
		}
		if err = visit(directory, operation); err != nil {
			return err
		}
	}
	return nil
}

// forkLogExists 判断 Chat 是否已有正式权威日志，不把仅有工作区的待发布分支视为公开。
func (m *service) forkLogExists(chatID string) (bool, error) {
	path, err := m.storage.ChatLogDirectory(chatID)
	if err != nil {
		return false, err
	}
	_, err = os.Stat(path)
	if os.IsNotExist(err) {
		return false, nil
	}
	return err == nil, err
}

// sealVisibleForks 在删除公开子 Chat 前补齐分叉发布标记，避免删后恢复将它重建。
func (m *service) sealVisibleForks(ctx context.Context, chatIDs map[string]struct{}) error {
	return m.visitForkOperations(func(directory string, operation chatstorage.ForkOperation) error {
		if _, deleting := chatIDs[operation.ChatID]; !deleting || operation.Published || operation.Cancelled {
			return nil
		}
		if operation.SessionID == "" {
			return status_error.ChatForkIndeterminate
		}
		var payload forkPayload
		if json.Unmarshal(operation.Payload, &payload) != nil {
			return status_error.ChatLogCorrupted
		}
		if err := m.publishFork(ctx, directory, operation, payload); err != nil {
			return err
		}
		operation.Published = true
		operation.Payload = nil
		return m.writeForkOperation(directory, operation)
	})
}

// cancelForksFromDeletedChats 清理来源已删除且尚未公开的子分支。
func (m *service) cancelForksFromDeletedChats(chatIDs map[string]struct{}) error {
	return m.visitForkOperations(func(directory string, operation chatstorage.ForkOperation) error {
		if _, deleting := chatIDs[operation.SourceChatID]; !deleting || operation.Published {
			return nil
		}
		childLog, err := m.forkLogExists(operation.ChatID)
		if err != nil || childLog {
			return err
		}
		return m.cancelUnpublishedFork(directory, operation)
	})
}

// cancelUnpublishedForksForWaker 清理删除伙伴后没有正式 Chat 的遗留分叉意图。
func (m *service) cancelUnpublishedForksForWaker(wakerID string) error {
	return m.visitForkOperations(func(directory string, operation chatstorage.ForkOperation) error {
		if operation.Published || operation.Cancelled {
			return nil
		}
		var payload forkPayload
		if json.Unmarshal(operation.Payload, &payload) != nil {
			return status_error.ChatLogCorrupted
		}
		if payload.Created.WakerID != wakerID {
			return nil
		}
		childLog, err := m.forkLogExists(operation.ChatID)
		if err != nil || childLog {
			return err
		}
		return m.cancelUnpublishedFork(directory, operation)
	})
}

func (m *service) cancelUnpublishedFork(directory string, operation chatstorage.ForkOperation) error {
	if !operation.Cancelled {
		operation.Cancelled = true
		operation.Payload = nil
		if err := m.writeForkOperation(directory, operation); err != nil {
			return err
		}
	}
	return m.removeUnpublishedForkFiles(directory, operation.ChatID)
}

func (m *service) removeUnpublishedForkFiles(directory, chatID string) error {
	root, err := m.storage.ChatRoot(chatID)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(root); err != nil {
		return status_error.ManagedWorkspaceError
	}
	if err := os.RemoveAll(filepath.Join(directory, "staging")); err != nil {
		return status_error.ChatLogError
	}
	if err := os.Remove(filepath.Join(directory, "receipt.json")); err != nil && !os.IsNotExist(err) {
		return status_error.ChatLogError
	}
	return nil
}
