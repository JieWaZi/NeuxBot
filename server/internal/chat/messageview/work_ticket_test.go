package messageview

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	agent "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
)

func TestDelegationContinuationsArePrivateInLiveAndReplay(t *testing.T) {
	input := func(seq int64, id, actor, content string) eventlog.Record {
		data, err := json.Marshal(eventlog.MessageCreatedData{Role: constants.MessageRoleUser, Actor: actor, Content: content})
		if err != nil {
			t.Fatal(err)
		}
		return eventlog.Record{Sequence: seq, Type: constants.ChatEventTypeUserMessageCreated, MessageID: id, Data: data}
	}
	inherited, err := json.Marshal(InheritedMessage{Message: Message{Role: constants.MessageRoleUser, Actor: constants.WorkTicketHostActor, Content: constants.WorkTicketResultsPrompt}})
	if err != nil {
		t.Fatal(err)
	}
	records := []eventlog.Record{
		input(1, "dispatch", constants.WorkTicketHostActor, "请核对来源。"),
		input(2, "user", "user", constants.WorkTicketResultsPrompt),
		input(3, "private", constants.WorkTicketContinuationActor, "Consume the work ticket report."),
		input(4, "legacy-results", constants.WorkTicketHostActor, constants.WorkTicketResultsPrompt),
		input(5, "legacy-blocked", constants.WorkTicketHostActor, constants.WorkTicketResultsPrompt+constants.WorkTicketBlockedResultsPrompt),
		input(6, "legacy-question", constants.WorkTicketHostActor, constants.WorkTicketQuestionPrompt),
		input(7, "legacy-answer", constants.WorkTicketHostActor, constants.WorkTicketAnswerPrompt),
		{Sequence: 8, Type: constants.ChatEventTypeMessageInherited, MessageID: "legacy-inherited", Data: inherited},
		executionCreatedRecord(9, "resume"),
		ticketReportRecord(10, "resume", "result", "核对完成。"),
	}
	builder := NewPublicMessageViewBuilder()
	for _, record := range records {
		if _, err := builder.Apply(record); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"private", "legacy-results", "legacy-blocked", "legacy-question", "legacy-answer", "legacy-inherited"} {
		if builder.PublicMessage(id) != nil {
			t.Fatalf("private input %q entered live projection", id)
		}
	}
	messages, err := ReplayPublicMessages(records)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, message := range messages {
		ids = append(ids, message.ID)
	}
	if want := []string{"dispatch", "user", "resume"}; !reflect.DeepEqual(ids, want) {
		t.Fatalf("visible history = %v, want %v", ids, want)
	}
	if got := messages[2].AssistantResponseText(true); got != "核对完成。" {
		t.Fatalf("resume result = %q", got)
	}
}

func TestTicketReportsRemainOrderedAndReplyableAfterNativeReplacement(t *testing.T) {
	builder := NewPublicMessageViewBuilder()
	for _, row := range []eventlog.Record{
		executionCreatedRecord(1, "execution"),
		executionCreatedRecord(2, "other"),
		ticketReportRecord(3, "execution", "progress-1", "Work started"),
		ticketReportRecord(4, "execution", "progress-1", "Work started"),
		ticketReportRecord(5, "execution", "result", "Result is ready"),
		{Sequence: 6, Type: constants.ChatEventTypeExecutionDelivery, MessageID: "execution", ExecutionID: "execution",
			Data: json.RawMessage(`{"sourceId":"workflow","summary":"Workflow delivery"}`)},
	} {
		if _, err := builder.Apply(row); err != nil {
			t.Fatal(err)
		}
	}
	if err := builder.ReplaceStoredContent(agent.StoredMessage{ID: "execution"}, 7, 7); err != nil {
		t.Fatal(err)
	}
	message := builder.PublicMessage("execution")
	if got := message.AssistantResponseText(true); got != "Work started\n\nResult is ready" {
		t.Fatalf("replyable report text = %q", got)
	}
	var partIDs []string
	for _, part := range message.DisplayParts {
		partIDs = append(partIDs, part.ID)
	}
	if want := []string{"execution:delivery", "progress-1", "result"}; !reflect.DeepEqual(partIDs, want) {
		t.Fatalf("parts = %v, want %v", partIDs, want)
	}
	other := builder.PublicMessage("other")
	if other.Content != "" || len(other.DisplayParts) != 0 {
		t.Fatalf("report leaked to another reply: %+v", other)
	}
}

func TestTicketReportProvidesBodyWithoutNativeAssistantText(t *testing.T) {
	messages, err := ReplayPublicMessages([]eventlog.Record{
		executionCreatedRecord(1, "execution"),
		ticketReportRecord(2, "execution", "result", "Result is ready"),
	})
	if err != nil || len(messages) != 1 {
		t.Fatalf("could not replay result: %+v, %v", messages, err)
	}
	if msg := messages[0]; !msg.Readable || msg.Content != "Result is ready" || msg.AssistantResponseText(true) != "Result is ready" {
		t.Fatalf("report-only reply lost its public body: %+v", msg)
	}
}

func ticketReportRecord(sequence int64, execution, receipt, content string) eventlog.Record {
	payload, _ := json.Marshal(map[string]any{"sourceId": receipt, "summary": content, "workTicketReport": true})
	return eventlog.Record{Sequence: sequence, Type: constants.ChatEventTypeExecutionDelivery, MessageID: execution, ExecutionID: execution, Data: payload}
}
