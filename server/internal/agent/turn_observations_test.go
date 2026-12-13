package agent

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
)

func TestTurnObservationsTextBurstDuringSlowCommit(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var got []AgentEvent
	scope := AgentScope{NativeInvocationID: "cursor"}
	q := startTurnObservations(t.Context(), func(_ context.Context, actual AgentScope, event AgentEvent) error {
		if actual != scope {
			t.Errorf("unexpected observation scope: %v", actual)
		}
		if len(got) == 0 {
			close(entered)
			<-release
		}
		got = append(got, event)
		return nil
	})
	want := []AgentEvent{{Kind: "reasoning", MessageID: "before", Text: "first"}}
	if err := q.offer(scope, want[0]); err != nil {
		t.Fatal(err)
	}
	<-entered
	for i := range 512 {
		event := AgentEvent{Kind: "text", MessageID: "answer", Text: string(rune('一' + i)), observedAt: int64(100 + i)}
		if i == 256 {
			event = AgentEvent{Kind: "tool", Tool: &AgentTool{ID: "call"}}
		}
		if err := q.offer(scope, event); err != nil {
			t.Errorf("burst rejected at fragment %d: %v", i, err)
			break
		}
		want = append(want, event)
	}
	close(release)
	if err := q.finish(t.Context()); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatal("observation order, timestamps or content changed")
	}
}

func TestTurnObservationsRetainLimits(t *testing.T) {
	for _, mode := range []string{"bytes", "events"} {
		t.Run(mode, func(t *testing.T) {
			entered, release := make(chan struct{}), make(chan struct{})
			q := startTurnObservations(t.Context(), func(_ context.Context, _ AgentScope, event AgentEvent) error {
				if event.Kind == "reasoning" {
					close(entered)
					<-release
				}
				return nil
			})
			scope := AgentScope{}
			if err := q.offer(scope, AgentEvent{Kind: "reasoning", Text: "a"}); err != nil {
				t.Fatal(err)
			}
			<-entered
			event := AgentEvent{Kind: "tool", Tool: &AgentTool{ID: "tool"}}
			if mode == "bytes" {
				event = AgentEvent{Kind: "text", Text: strings.Repeat("a", turnObservationBytes)}
			} else {
				for range turnObservationLimit {
					if err := q.offer(scope, event); err != nil {
						t.Error(err)
						break
					}
				}
			}
			err := q.offer(scope, event)
			close(release)
			if !errors.Is(err, status_error.RuntimeEventQueueOverflow) || !errors.Is(q.finish(t.Context()), status_error.RuntimeEventQueueOverflow) {
				t.Errorf("missing overflow: %v", err)
			}
		})
	}
}
