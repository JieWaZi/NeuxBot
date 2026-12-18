package execution

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

type delegationRequesterJournal struct {
	chatservice.Journal
}

func (delegationRequesterJournal) ReadWorkTicketReplyTarget(_ context.Context, chatID, messageID string, source bool) (chatservice.ReplyTarget, error) {
	if chatID != "work-chat" || messageID != "original-input" || !source {
		return chatservice.ReplyTarget{}, fmt.Errorf("unexpected requester lookup: %q, %q, %v", chatID, messageID, source)
	}
	return chatservice.ReplyTarget{Reference: eventlog.MessageReply{Role: constants.MessageRoleUser}, Text: "整理核对过的发现，请用日语回复。"}, nil
}

func TestDelegationContinuationDeliversRequesterContextToNativeOnly(t *testing.T) {
	state := messageChat{chat: models.Chat{ID: "work-chat", HiddenFromWakerHistory: true}}
	request := pendingMessage{
		message: userMessage{Actor: constants.WorkTicketHostActor, Text: constants.WorkTicketResultsPrompt},
		ticket:  WorkTicketInput{ResumeDelegation: true},
	}
	core := service{journal: delegationRequesterJournal{}}
	if err := core.addDelegationRequesterContext(t.Context(), state, &request, models.WorkTicket{}, "original-input"); err != nil {
		t.Fatal(err)
	}
	files := &preparedMessageFiles{}
	_, facts := nativeInstructionInputs(request, files)
	payload, err := nativeTurnInput("resume", nativeMessage(request, files), facts, nil, agent.DetectionResult{})
	if err != nil {
		t.Fatal(err)
	}
	if len(payload.Context) != 2 || payload.Context[0].Name != "Latest requester input" || payload.Context[0].Value != "整理核对过的发现，请用日语回复。" {
		t.Fatalf("private context = %+v", payload.Context)
	}
	wake, ok := payload.Context[1].Value.(json.RawMessage)
	var fields map[string]string
	if payload.Text != "" || payload.Context[1].Name != "Work ticket wake" || !ok || json.Unmarshal(wake, &fields) != nil || fields["kind"] != "reports_returned" {
		t.Fatalf("resume was not delivered as a wake event: %+v", payload)
	}
	if !strings.Contains(fields["reply"], "honor the language they explicitly asked for") || !strings.Contains(fields["reply"], "match the language of the latest actual requester input") {
		t.Fatalf("missing reply language instructions: %s", wake)
	}
	if !strings.Contains(fields["action"], "Use blocked if you cannot obtain verified results that satisfy the request") ||
		!strings.Contains(fields["reply"], "Omit internal error codes") {
		t.Fatalf("missing guidance for unusable results: %s", wake)
	}
	events := startedMessageEvents(state, request, models.Execution{ID: "resume", UserMessageID: "private-input"}, "invocation", nil, nil, nil, nil)
	var input eventlog.MessageCreatedData
	if err := json.Unmarshal(events[0].Data, &input); err != nil {
		t.Fatal(err)
	}
	if input.Actor != constants.WorkTicketContinuationActor || input.Content != constants.WorkTicketResultsPrompt {
		t.Fatalf("unexpected stored input: %+v", input)
	}
}

func TestDelegatedWorkUsesCompatibleParentModelWhenTargetHasNoDefault(t *testing.T) {
	t.Setenv("NEUX_EXECUTION_FIXTURE_RETIRED_DEFAULT", "1")
	ctx := t.Context()
	manager := newTicketExecutionFixture(t)
	core := manager.execution.(*service)
	environment, err := core.runtimeEnvironments.Get(ctx, constants.RuntimeIDCodex)
	if err != nil {
		t.Fatal(err)
	}
	environment.DefaultModel, environment.DefaultReasoning = "", ""
	core.runtimeEnvironments = configurationEnvironmentReader{environment: environment}
	const managedAccount = "0123456789abcdef0123456789abcdef"
	core.accounts = nativeValidationAccounts(t, models.AIAccount{ID: managedAccount, RuntimeID: constants.RuntimeIDCodex,
		Name: "Separate account", AuthMode: constants.AccountAuthModeSubscription,
		Endpoint: models.AIAccountEndpoint{Protocol: constants.AccountProtocolOpenAIResponses, BaseURL: constants.AIAccountOpenAIURL}}, "delegate-fixture")
	const target = "delegation-target"
	const handoffTarget = "handoff-target"
	const separateRuntime = "delegated-codex-environment"
	runtimeSummary := fixtureCodexSummary()
	runtimeSummary.ID = separateRuntime
	core.runtimeSummaries = append(core.runtimeSummaries, runtimeSummary)
	if err := manager.wakers.Create(ctx, models.Waker{ID: target, Name: "Delegation target"}); err != nil {
		t.Fatal(err)
	}
	if err := manager.wakers.Create(ctx, models.Waker{ID: handoffTarget, Name: "Handoff target"}); err != nil {
		t.Fatal(err)
	}
	transactions := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(manager.db))
	main := mainconversation.New(controllers.NewMainConversationController(manager.db), transactions, manager.wakers, controllers.NewChannelController(manager.db))
	parentOptions := WorkOptions{EntryPoint: WorkbenchEntryPoint, RuntimeID: constants.RuntimeIDCodex,
		Model: "fixture-other", Reasoning: "medium", PermissionLevel: constants.PermissionLevelFullAccess}
	parent, err := core.Start(ctx, WorkIntent{ClientRequestID: "parent-submission", Chat: ChatTarget{Create: &CreateChatSpec{WakerID: "waker-1"}},
		Input:   WorkInput{Actor: "user", Content: "Prepare the source report: hold-for-stream"},
		Options: parentOptions, Ticket: WorkTicketInput{Start: true}})
	if err != nil {
		t.Fatal(err)
	}
	parentAddress := workticket.Address{Kind: constants.WorkTicketOriginChat, ID: parent.Chat.ID}
	parentTicket, found, err := core.workTickets.ForMessage(ctx, parentAddress, parent.Execution.UserMessageID)
	if err != nil || !found {
		t.Fatalf("parent ticket missing: found=%v, err=%v", found, err)
	}
	launchCases := []struct {
		// request 区分每次独立委派来源。
		request string
		// explicitModel 是优先采用的目标显式模型。
		explicitModel string
		// environmentDefault 是目标账号对应的运行环境默认模型。
		environmentDefault string
		// partnerDefault 是原选型被明确拒绝后受托伙伴的独立默认模型。
		partnerDefault string
		// account 是设置给目标的独立账号，空值沿用环境默认。
		account string
		// runtime 选择目标的独立智能体环境，空值使用与父执行相同的环境。
		runtime string
		// legacy 模拟在保存委派来源前已留在队列里的子单。
		legacy bool
		// missingSource 模拟已接纳的父执行无法再从历史读取。
		missingSource bool
		// handoff 在读取父模型后改变父代次，验证接纳重新校验。
		handoff bool
		// expectedModel 是发送给 Codex 的目标模型。
		expectedModel string
		// expectedReasoning 是匹配目标模型的原生推理强度。
		expectedReasoning string
	}{
		{request: "matching parent", expectedModel: "fixture-other", expectedReasoning: "medium"},
		{request: "explicit target", explicitModel: "fixture-model", expectedModel: "fixture-model"},
		{request: "default target", environmentDefault: "fixture-model", expectedModel: "fixture-model"},
		{request: "independent account", account: managedAccount, expectedModel: "fixture-model"},
		{request: "independent runtime", runtime: separateRuntime, expectedModel: "fixture-model"},
		{request: "legacy delegation", legacy: true, expectedModel: "fixture-model"},
		{request: "missing source", missingSource: true, expectedModel: "fixture-model"},
		{request: "partner default after rejected choice", explicitModel: "fixture-unlisted", partnerDefault: "fixture-model", expectedModel: "fixture-model"},
		{request: "partner default after stale native echo", explicitModel: "fixture-retired", partnerDefault: "fixture-model", expectedModel: "fixture-model"},
		{request: "parent handoff", handoff: true, expectedModel: "fixture-model"},
	}
	for _, sample := range launchCases {
		t.Run(sample.request, func(t *testing.T) {
			work, err := main.ReserveWork(ctx, "waker", target, target, sample.request)
			if err != nil {
				t.Fatal(err)
			}
			content := "delegated-model-admission: " + sample.request
			parentBinding := workticket.Binding{Ticket: parentTicket, WorkTicketInput: models.WorkTicketInput{Generation: parentTicket.Generation, ExecutionID: parent.Execution.ID}}
			turn := workTicketTurn{tickets: core.workTickets, binding: parentBinding,
				resolveTarget: func(context.Context, string, string, string, capability.WorkModelSelection) (workticket.DelegationTarget, error) {
					return workticket.DelegationTarget{Work: work}, nil
				}}
			bindings := turn.delegationBindings()
			index := slices.IndexFunc(bindings, func(b capability.Binding) bool { return b.Operation == constants.WorkTicketDelegateOperation })
			if index < 0 {
				t.Fatal("missing delegation binding")
			}
			delegate := bindings[index]
			req := capability.Request{RequestID: sample.request, Params: map[string]any{"subjectType": "waker", "subjectId": target, "content": content}}
			first, err := delegate.Call(ctx, req)
			if err != nil || first.Replayed || first.CommandID == "" {
				t.Fatalf("first delegation: %+v, %v", first, err)
			}
			retry, err := delegate.Call(ctx, req)
			if err != nil || !retry.Replayed || retry.CommandID != first.CommandID {
				t.Fatalf("delegation retry: %+v, %v", retry, err)
			}
			child, err := core.workTickets.DelegationReceipt(ctx, parentBinding, sample.request)
			if err != nil || child.ID != first.CommandID {
				t.Fatalf("delegation receipt: %+v, %v", child, err)
			}
			if sample.legacy {
				if err := manager.db.Model(&models.WorkTicket{}).Where("id = ?", child.ID).UpdateColumns(map[string]any{
					"parent_execution_id": "", "permission_level": constants.PermissionLevelAuto,
				}).Error; err != nil {
					t.Fatal(err)
				}
			}
			launches, err := core.workTickets.PendingDelegations(ctx, "", 10)
			if err != nil || len(launches) != 1 {
				t.Fatalf("unexpected pending delegated work: count=%d, err=%v", len(launches), err)
			}
			launch := launches[0]
			if launch.Ticket.ID != child.ID || launch.Ticket.DelegatorWakerID != parent.Chat.WakerID ||
				launch.Ticket.PermissionLevel != constants.PermissionLevelFullAccess {
				t.Fatalf("delegation lost its original identity: %+v", launch)
			}
			if sample.legacy {
				if launch.ParentInput.ExecutionID != "" {
					t.Fatal("legacy delegation gained an unverified parent input")
				}
			} else if launch.Ticket.ParentExecutionID != parent.Execution.ID ||
				launch.ParentInput.ExecutionID != parent.Execution.ID || launch.ParentInput.WorkChatID != parent.Chat.ID {
				t.Fatalf("delegation lost its original execution identity: %+v", launch)
			}
			currentEnvironment := environment
			currentEnvironment.DefaultModel = sample.environmentDefault
			if sample.runtime != "" {
				currentEnvironment.RuntimeID = sample.runtime
			}
			core.runtimeEnvironments = configurationEnvironmentReader{environment: currentEnvironment}
			chats := manager.chats.(chatservice.Module)
			options := WorkOptions{RuntimeID: currentEnvironment.RuntimeID, Model: sample.explicitModel, AccountID: sample.account}
			readExecution := chats.ReadExecution
			if sample.missingSource {
				readExecution = func(context.Context, string, string) (models.Execution, error) {
					return models.Execution{}, status_error.ExecutionNotFound
				}
			}
			if sample.handoff {
				readThenTransfer := func(ctx context.Context, chatID, executionID string) (models.Execution, error) {
					source, err := readExecution(ctx, chatID, executionID)
					if err != nil {
						return source, err
					}
					_, err = core.workTickets.Transfer(ctx, workticket.TransferInput{Address: parentAddress, TicketID: parentTicket.ID,
						ExpectedGeneration: parentTicket.Generation, RequestID: "handoff", OwnerKind: "waker", OwnerID: handoffTarget, Content: "Take over the fixture work.",
						ResolveTarget: func(ctx context.Context, executionID string) (models.MainConversationWork, string, error) {
							work, err := main.ReserveWork(ctx, "waker", handoffTarget, handoffTarget, "transfer:"+executionID)
							return work, handoffTarget, err
						}})
					return source, err
				}
				if err := StartDelegatedWork(ctx, core, launch, options, main, readThenTransfer, nil); !errors.Is(err, status_error.WorkTicketAttemptUnavailable) {
					t.Fatalf("stale parent configuration was allowed after transfer: %v", err)
				}
				launches, err := core.workTickets.PendingDelegations(ctx, "", 10)
				if err != nil || len(launches) != 1 || launches[0].Ticket.ParentGeneration == parentTicket.Generation || launches[0].ParentInput.ExecutionID != "" {
					t.Fatalf("the moved delegation retained the previous generation's configuration: %+v, err=%v", launches, err)
				}
				launch = launches[0]
			}
			defaults := func(_ context.Context, recipient string) (WorkOptions, error) {
				if recipient != target || sample.partnerDefault == "" {
					t.Fatalf("unexpected partner fallback for %s", recipient)
				}
				return WorkOptions{RuntimeID: currentEnvironment.RuntimeID, Model: sample.partnerDefault}, nil
			}
			if err := StartDelegatedWork(ctx, core, launch, options, main, readExecution, defaults); err != nil {
				t.Fatal(err)
			}
			waitForChatTerminal(t, manager, child.WorkChatID)
			result, err := chats.ReadExecution(ctx, child.WorkChatID, child.ID)
			expectedAccount := sample.account
			if expectedAccount == "" {
				expectedAccount = constants.AiAccountSystemID
			}
			if err != nil || result.Status != constants.ExecutionStatusCompleted || result.Model != sample.expectedModel ||
				result.Reasoning != sample.expectedReasoning || result.PermissionLevel != constants.PermissionLevelFullAccess ||
				result.AccountID != expectedAccount {
				t.Fatalf("delegated execution did not complete with its frozen selection: %+v, err=%v", result, err)
			}
			var attempts int
			for _, params := range manager.nativeCalls(t, "turn/start") {
				if !strings.Contains(string(params), content) {
					continue
				}
				attempts++
				var native struct {
					// Model 是原生 turn/start 上模型字段，空值保留 CLI 默认。
					Model string `json:"model"`
				}
				if json.Unmarshal(params, &native) != nil || native.Model != sample.expectedModel || !strings.Contains(string(params), `"type":"dangerFullAccess"`) {
					t.Fatal("delegated prompt did not reach Codex with its model and full-access permission")
				}
			}
			if attempts != 1 {
				t.Fatalf("delegated input reached Codex %d times", attempts)
			}
			ticket, err := core.workTickets.Delegation(ctx, child.ID)
			if err != nil || ticket.PermissionLevel != result.PermissionLevel {
				t.Fatalf("delegation did not freeze the actual execution permission: %+v %v", ticket, err)
			}
		})
	}
}

func TestDelegationResumeContextCarriesOnlyReportReferences(t *testing.T) {
	reports := make([]models.WorkTicketReport, 32)
	for i := range reports {
		reports[i] = models.WorkTicketReport{ID: fmt.Sprintf("%032x", i+1), TicketID: fmt.Sprintf("%032x", i+100),
			Status: constants.WorkTicketStatusCompleted, Content: strings.Repeat("成果\t<&", 1000)}
	}
	var references []map[string]string
	if err := json.Unmarshal([]byte(delegationReportReferences(reports)), &references); err != nil || len(references) != len(reports) {
		t.Fatalf("context includes %d of %d reports: %v", len(references), len(reports), err)
	}
	for i, reference := range references {
		report := reports[i]
		if len(reference) != 3 || reference["reportId"] != report.ID || reference["ticketId"] != report.TicketID || reference["status"] != string(report.Status) {
			t.Fatalf("result index has an unexpected reference: %+v", reference)
		}
	}
}
