package agent

import (
	"context"
	"errors"
	"sync"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
)

const (
	turnObservationLimit      = 128
	turnObservationBatchLimit = 32
	turnObservationBytes      = 4 << 20
)

type turnObservationBatch struct {
	// scope freezes the verified native invocation at intake.
	scope AgentScope
	// events preserves each delta and its arrival time in delivery order.
	events []AgentEvent
	// size charges retained payload bytes to the current turn.
	size int
}

// turnObservations gives the adapter a bounded handoff before journal I/O.
type turnObservations struct {
	// mu protects admission, retained bytes and the first failure.
	mu sync.Mutex
	// pending holds observations in adapter delivery order.
	pending chan *turnObservationBatch
	// tail is appendable only until the writer claims it under mu.
	tail *turnObservationBatch
	// retained includes the observation currently being persisted.
	retained int
	// done closes after the writer stops.
	done chan struct{}
	// cancel stops an abandoned drain independently of native prompt cancellation.
	cancel context.CancelFunc
	// err records the first failure that prevented complete persistence.
	err error
}

func startTurnObservations(ctx context.Context, persist func(context.Context, AgentScope, AgentEvent) error) *turnObservations {
	ctx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	pending := make(chan *turnObservationBatch, turnObservationLimit)
	queue := &turnObservations{pending: pending, done: make(chan struct{}), cancel: cancel}
	go func() {
		defer close(queue.done)
		for item := range pending {
			queue.mu.Lock()
			if queue.tail == item {
				queue.tail = nil
			}
			queue.mu.Unlock()
			var err error
			for _, event := range item.events {
				if ctx.Err() != nil {
					return
				}
				if err = persist(ctx, item.scope, event); err != nil {
					break
				}
			}
			queue.mu.Lock()
			queue.retained -= item.size
			if queue.err == nil {
				queue.err = err
			}
			queue.mu.Unlock()
			if err != nil {
				return
			}
		}
	}()
	return queue
}

func sameDeltaStream(first, next AgentEvent) bool {
	if first.Kind != next.Kind || first.MessageID != next.MessageID {
		return false
	}
	switch first.Kind {
	case "text", "reasoning":
		return first.Content == nil && next.Content == nil
	case "tool":
		a, b := first.Tool, next.Tool
		return a != nil && b != nil && a.ID == b.ID && a.TerminalDelta != "" && b.TerminalDelta != "" &&
			a.Status == nil && b.Status == nil
	}
	return false
}

func (q *turnObservations) offer(scope AgentScope, event AgentEvent) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.err != nil || q.pending == nil {
		return q.err
	}
	size := turnObservationSize(event)
	// Journal I/O may stall while the adapter emits hundreds of tiny deltas.
	// Share a pending slot without waiting for a batch or merging native events.
	tail := q.tail
	appendDelta := tail != nil && tail.scope == scope && len(tail.events) < turnObservationBatchLimit &&
		sameDeltaStream(tail.events[0], event)
	if size > turnObservationBytes-q.retained || (!appendDelta && len(q.pending) == cap(q.pending)) {
		q.err = status_error.RuntimeEventQueueOverflow
		return q.err
	}
	q.retained += size
	if appendDelta {
		tail.events = append(tail.events, event)
		tail.size += size
		return nil
	}
	q.tail = &turnObservationBatch{scope: scope, events: []AgentEvent{event}, size: size}
	q.pending <- q.tail
	return nil
}

func (q *turnObservations) finish(ctx context.Context) error {
	q.mu.Lock()
	close(q.pending)
	q.pending = nil
	q.mu.Unlock()
	defer q.cancel()
	select {
	case <-q.done:
	case <-ctx.Done():
		q.cancel()
		// The native terminal cannot be committed while the writer still owns a fragment.
		<-q.done
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	return errors.Join(q.err, ctx.Err())
}

func turnObservationSize(event AgentEvent) int {
	size := len(event.Text)
	if event.Message != nil && event.Message.ReplacementText != nil {
		size += len(*event.Message.ReplacementText)
	}
	if content := event.Content; content != nil {
		size += len(content.Text) + len(content.Data) + len(content.URI) + len(content.Name) + len(content.Title) + len(content.Description)
	}
	if tool := event.Tool; tool != nil {
		size += len(tool.ID) + len(stringValue(tool.Title)) + len(tool.Input) + len(tool.Output) + len(tool.Content) + len(tool.TerminalDelta)
		for _, location := range tool.Locations {
			size += len(location.Path)
		}
	}
	if plan := event.Plan; plan != nil {
		size += len(plan.Markdown) + len(plan.URI)
		for _, entry := range plan.Entries {
			size += len(entry.Content) + len(entry.Priority) + len(entry.Status)
		}
	}
	return size
}
