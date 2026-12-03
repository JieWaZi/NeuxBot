package agent

import (
	"context"
	"errors"
	"sync"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
)

const (
	turnObservationLimit = 128
	turnObservationBytes = 4 << 20
)

type queuedTurnObservation struct {
	// scope freezes the verified native invocation at intake.
	scope AgentScope
	// event is the normalized observation owned by the host queue.
	event AgentEvent
	// size charges retained payload bytes to the current turn.
	size int
}

// turnObservations gives a stream-only adapter a bounded handoff before journal I/O.
type turnObservations struct {
	// mu protects admission, retained bytes and the first failure.
	mu sync.Mutex
	// pending holds observations in adapter delivery order.
	pending chan queuedTurnObservation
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
	pending := make(chan queuedTurnObservation, turnObservationLimit)
	queue := &turnObservations{pending: pending, done: make(chan struct{}), cancel: cancel}
	go func() {
		defer close(queue.done)
		for item := range pending {
			if ctx.Err() != nil {
				return
			}
			err := persist(ctx, item.scope, item.event)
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

func (q *turnObservations) offer(scope AgentScope, event AgentEvent) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.err != nil || q.pending == nil {
		return q.err
	}
	size := turnObservationSize(event)
	if len(q.pending) == cap(q.pending) || size > turnObservationBytes-q.retained {
		q.err = status_error.RuntimeEventQueueOverflow
		return q.err
	}
	q.retained += size
	q.pending <- queuedTurnObservation{scope: scope, event: event, size: size}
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
