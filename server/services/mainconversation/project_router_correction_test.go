package mainconversation

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
)

func TestProjectRouterCorrectsInvalidTextOnceUsingSameFacts(t *testing.T) {
	for _, corrected := range []bool{true, false} {
		name := "valid correction"
		if !corrected {
			name = "invalid correction"
		}
		t.Run(name, func(t *testing.T) {
			calls := 0
			var original map[string]json.RawMessage
			route, err := RouteProject(t.Context(), func(ctx context.Context, _, payload string) (string, error) {
				calls++
				var facts map[string]json.RawMessage
				if err := json.Unmarshal([]byte(payload), &facts); err != nil {
					t.Fatal(err)
				}
				if calls == 1 {
					if IsRouteTextCorrection(ctx) || facts["routeValidationError"] != nil {
						t.Fatalf("first route unexpectedly started as a correction: %s", payload)
					}
					original = facts
					return `{"action":"dispatch","scop":"managed"}`, nil
				}
				if calls > 2 || !IsRouteTextCorrection(ctx) || facts["routeValidationError"] == nil ||
					ProjectRouteSubmissionFromContext(ctx) != nil {
					t.Fatalf("unexpected correction context: %s", payload)
				}
				delete(facts, "routeValidationError")
				if !reflect.DeepEqual(facts, original) {
					t.Fatalf("correction changed authorization facts: %s", payload)
				}
				if corrected {
					return `{"action":"dispatch","scope":"managed","continuePrevious":true}`, nil
				}
				return `{"action":"dispatch","scope":"unsupported"}`, nil
			}, ProjectRoutingInput{Content: "成都", PreviousRequest: "查一下天气"})
			if calls != 2 {
				t.Fatalf("expected two calls, got %d", calls)
			}
			if corrected {
				if err != nil || !route.ContinuePrevious || route.Clarification || route.Default {
					t.Fatalf("correction did not preserve the original task: %+v %v", route, err)
				}
			} else if !errors.Is(err, status_error.RuntimeProtocolIncompatible) {
				t.Fatalf("expected the invalid correction to be rejected: %+v %v", route, err)
			}
		})
	}
}
