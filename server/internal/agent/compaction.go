package agent

import (
	"context"
	"errors"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

// compactControlSupported identifies adapters exposing a native control in the pinned SDK.
func compactControlSupported(provider string) bool {
	switch provider {
	case constants.RuntimeIDCodex, constants.RuntimeIDClaude, constants.RuntimeIDPi:
		return true
	default:
		return false
	}
}

// CanCompact checks for an idle conversation with a durable native session to compact or replace.
func (l *ThreadLifecycle) CanCompact(ctx context.Context, chatID string) bool {
	l.mu.Lock()
	state := l.threads[chatID]
	if l.closing || state != nil && (state.closing || state.active != nil || state.fork != nil) {
		l.mu.Unlock()
		return false
	}
	l.mu.Unlock()
	binding, err := l.store.ReadBinding(ctx, chatID)
	return err == nil && binding != nil && !binding.Cleared
}

// Compact runs a native control on an idle live connection.
func (l *ThreadLifecycle) Compact(ctx context.Context, chatID string) (AgentCompactResult, error) {
	return l.compact(ctx, chatID, "", nil)
}

// CompactContext runs a native control when available, or prepares a bounded handoff to a fresh session.
func (l *ThreadLifecycle) CompactContext(ctx context.Context, chatID, memoryOwner string, resolve func(context.Context, NativeBinding) (ThreadRequest, error)) (AgentCompactResult, error) {
	return l.compact(ctx, chatID, memoryOwner, resolve)
}

func (l *ThreadLifecycle) compact(ctx context.Context, chatID, memoryOwner string, resolve func(context.Context, NativeBinding) (ThreadRequest, error)) (result AgentCompactResult, err error) {
	l.mu.Lock()
	state := l.threads[chatID]
	if l.closing || state != nil && (state.closing || state.active != nil || state.fork != nil) {
		l.mu.Unlock()
		return result, status_error.RuntimeUnavailable
	}
	live := state != nil && state.binding != nil && state.connection != nil
	if !live && resolve == nil {
		l.mu.Unlock()
		return result, status_error.RuntimeUnavailable
	}
	if state == nil {
		state = &threadState{id: chatID, chatID: chatID}
		l.threads[chatID] = state
	}
	hot, conn := state.binding, state.connection
	control := newTurn(ctx, l, state, TurnRequest{}, TurnPorts{})
	control.phase = turnRunning
	control.compacting = true
	state.active = control
	l.mu.Unlock()
	defer func() { err = errors.Join(err, control.settle(!live)) }()

	binding := hot
	if resolve != nil {
		binding, err = l.store.ReadBinding(control.ctx, chatID)
		if err != nil {
			return result, err
		}
	}
	if binding == nil || binding.Cleared {
		return result, status_error.RuntimePolicyUnsupported
	}
	if resolve != nil {
		if owner := binding.coreMemoryOwner(); owner != "" && owner != memoryOwner {
			return result, status_error.AgentOperationForbidden
		}
	}
	handoff := func() (AgentCompactResult, error) {
		if resolve == nil {
			return AgentCompactResult{}, status_error.RuntimePolicyUnsupported
		}
		return l.prepareCompactionHandoff(control.ctx, state, *binding)
	}
	if !compactControlSupported(binding.Session.Provider) || compactionPending(*binding) {
		return handoff()
	}
	if conn != nil && (!live || hot.Session != binding.Session) {
		if err := l.closeConnection(control.ctx, state); err != nil {
			return result, err
		}
		live = false
	}
	if !live {
		conn, err = l.openCompactionSession(control.ctx, state, *binding, resolve)
		if errors.Is(err, status_error.RuntimePolicyUnsupported) || errors.Is(err, status_error.RuntimeSessionNotFound) ||
			errors.Is(err, status_error.RuntimeSessionRestoreFailed) {
			return handoff()
		}
		if err != nil {
			return result, err
		}
	}

	checked, err := l.reconcileHandoff(control.ctx, chatID, *binding, l.sessionReader(state))
	if err != nil {
		return result, err
	}
	if checked.Handoff != nil {
		return handoff()
	}
	client, err := conn.Client()
	if err != nil {
		return result, err
	}
	if !client.Capabilities().Compact {
		return handoff()
	}
	result, err = client.Compact(control.ctx, binding.Session.SessionID)
	if result.Turn != nil {
		storeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), turnSettlementTimeout)
		defer cancel()
		if binding.Session.Provider == constants.RuntimeIDClaude {
			err = errors.Join(err, l.persistClaudeCompaction(storeCtx, client, state, binding.Session, *result.Turn))
		} else {
			err = errors.Join(err, l.commitAndAcknowledge(storeCtx, client, binding.Session, AgentNativeOutcome{Turn: *result.Turn}, nil, false))
		}
		if err == nil && result.Turn.Status != acpmeta.NativeTurnCompleted {
			err = status_error.RuntimeExecutionFailed
		}
	} else if err == nil && result.Status != acpmeta.NativeTurnCompleted {
		err = status_error.ChatLogNativeOutcomePending
	}
	return result, err
}

func (l *ThreadLifecycle) prepareCompactionHandoff(ctx context.Context, state *threadState, binding NativeBinding) (AgentCompactResult, error) {
	completed := AgentCompactResult{Status: acpmeta.NativeTurnCompleted}
	if compactionPending(binding) {
		return completed, nil
	}
	// Resolve an existing handoff claim before replacing its source.
	if _, err := l.reconcileHandoff(ctx, state.chatID, binding, l.sessionReader(state)); err != nil {
		return AgentCompactResult{}, err
	}
	version, err := l.store.ReadVersion(ctx, state.chatID)
	if err != nil {
		return AgentCompactResult{}, err
	}
	pairs, _, err := l.selectHistory(ctx, state.chatID, version, constants.RuntimeHistoryDefaultTurns)
	if err != nil {
		return AgentCompactResult{}, err
	}
	source := binding.Session
	binding.Handoff = &NativeHandoff{History: pairs, CompactionSource: &source}
	_, err = l.store.Commit(ctx, ConversationBatch{ChatID: state.chatID, Key: stableTurnKey("compact-handoff", newTurnID()),
		ExpectedVersion: version, Changes: []ConversationChange{{Binding: &binding}},
	})
	if err != nil {
		return AgentCompactResult{}, err
	}
	return completed, nil
}

func compactionPending(binding NativeBinding) bool {
	return binding.Handoff != nil && binding.Handoff.CompactionSource != nil && *binding.Handoff.CompactionSource == binding.Session
}

func (l *ThreadLifecycle) persistClaudeCompaction(ctx context.Context, client AgentClient, state *threadState, session NativeSessionKey, turn acpmeta.NativeTurn) error {
	// Claude's native control owns a private /compact input. The exact receipt
	// supplies its adapter identity even though this control has no BeforeSubmit hook.
	reader := l.sessionReader(state)
	if reader == nil || turn.InvocationID == "" || turn.Status == "" || turn.Origin != acpmeta.NativeTurnOriginHost || len(turn.ConsumedInputIDs) != 1 {
		return status_error.ChatLogNativeOutcomePending
	}
	page, err := client.ReadNativeOutcomes(ctx, session.SessionID, nil, false)
	if err != nil {
		return err
	}
	for _, outcome := range page.Outcomes {
		if outcome.Turn.InvocationID != turn.InvocationID || !slices.Equal(outcome.Turn.ConsumedInputIDs, turn.ConsumedInputIDs) {
			continue
		}
		id := turn.ConsumedInputIDs[0]
		if err := l.store.CommitDetachedInput(ctx, HostInput{Session: session, AdapterInputID: id,
			HostInvocationID: stableTurnKey("native-compact", id), Attribution: &UsageAttribution{ChatID: state.chatID, Source: "compaction"},
		}); err != nil {
			return err
		}
		return l.persistReceipt(ctx, reader, outcome, nil)
	}
	return status_error.ChatLogNativeOutcomePending
}

func (l *ThreadLifecycle) openCompactionSession(ctx context.Context, state *threadState, binding NativeBinding, resolve func(context.Context, NativeBinding) (ThreadRequest, error)) (*providerConnection, error) {
	request, err := resolve(ctx, binding)
	if err != nil {
		return nil, err
	}
	request.CoreMemoryOwner = binding.coreMemoryOwner()
	request.Connection = freezeProviderRequest(request.Connection)
	settings, err := freezeThreadSettings(&request)
	if err != nil {
		return nil, err
	}
	if !candidateBinding(&binding, request.Connection.Account, settings) {
		return nil, status_error.RuntimeSessionRestoreFailed
	}

	l.mu.Lock()
	state.admittedAccount = providerAccount{provider: request.Connection.Account.Provider, id: request.Connection.Account.AccountID}
	l.mu.Unlock()
	// A no-input control uses its own connection. The next user turn reloads its authorized tools.
	conn, err := l.openConnection(ctx, state, request.Connection, nil, nil)
	if err != nil {
		return nil, err
	}
	client, err := conn.Client()
	if err != nil {
		return nil, err
	}
	if !client.Capabilities().Compact {
		return nil, status_error.RuntimePolicyUnsupported
	}
	if request.Connection.Account.Provider == constants.RuntimeIDCodex {
		request.Session.CodexMode = request.Mode
	}
	session, err := openBoundSession(ctx, client, binding.Session.SessionID, request.Session)
	if err != nil {
		return nil, err
	}
	if session.ID != binding.Session.SessionID {
		return nil, status_error.RuntimeSessionRestoreFailed
	}
	l.attachSession(state, client, binding.Session, session)
	return conn, nil
}
