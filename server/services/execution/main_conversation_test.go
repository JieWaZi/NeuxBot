package execution

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/cli"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

// TestMainTeamConversationListsCurrentMembers 校验普通问答的原生指令、CLI 授权和当前名册。
func TestMainTeamConversationListsCurrentMembers(t *testing.T) {
	ctx := t.Context()
	fixture := newTicketExecutionFixture(t)
	core := fixture.execution.(*service)
	teams := controllers.NewChannelController(fixture.db)
	tx := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(fixture.db))
	conversation := mainconversation.New(controllers.NewMainConversationController(fixture.db), tx, fixture.wakers, teams)
	const lead, teammate, outsider = "waker-1", "teammate", "outsider"
	for _, partner := range []models.Waker{{ID: teammate, Name: "小豆"}, {ID: outsider, Name: "外部伙伴"}} {
		if err := fixture.wakers.Create(ctx, partner); err != nil {
			t.Fatal(err)
		}
	}
	team := models.Channel{ID: "team", Name: "Research", LeadWakerID: lead}
	members := []models.ChannelMember{{ChannelID: team.ID, WakerID: lead}, {ChannelID: team.ID, WakerID: teammate, Position: 1}}
	if err := teams.Create(ctx, team, members); err != nil {
		t.Fatal(err)
	}
	root := filepath.Dir(filepath.Dir(core.systemSkillDirectory))
	pattern := filepath.Join(root, constants.AgentCLIContextDirectory, "*", "*", "connection.json")
	var previousPaths []string
	start := func(kind, owner, actor, scope string, directed bool) AcceptedExecution {
		t.Helper()
		selected := mainconversation.SelectConversation(ctx, kind, owner, scope)
		conv, err := conversation.Ensure(selected, kind, owner)
		if err != nil {
			t.Fatal(err)
		}
		work, err := conversation.ReserveConversationWork(selected, conv, actor, mainconversation.DefaultWorkScope, directed)
		if err != nil {
			t.Fatal(err)
		}
		submission := util.New()
		id := mainconversation.UserMessageID(conv.ID, submission)
		const content = "我们有哪些伙伴？ hold-for-stream"
		var admission mainconversation.UserAdmissionOptions
		if directed {
			admission.MemberWakerID = actor
		}
		accepted, err := core.Start(selected, WorkIntent{
			ExecutionID: id, Input: WorkInput{Actor: "user", SubmissionID: submission, Content: content},
			Chat: ChatTarget{ChatID: work.WorkChatID, MainConversationSource: &CreateChatSpec{WakerID: actor}},
			Options: WorkOptions{EntryPoint: MainConversationEntryPoint, RuntimeID: "codex", PermissionLevel: constants.PermissionLevelAuto,
				ToolCapabilities: MainConversationTools(work.WorkChatID, id, id, conversation)},
			Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
			Ticket: WorkTicketInput{Address: workticket.Address{Kind: constants.WorkTicketOriginMain, ID: conv.ID},
				OwnerKind: kind, OwnerID: owner, PublicMessageID: id, MainConversation: conversation},
			AdmissionBoundary: conversation.WorkAdmission(kind, owner, work, !directed, func(ctx context.Context, commit func(context.Context) error) error {
				_, err := conversation.AdmitUser(ctx, kind, owner, submission, content, "", work.WorkChatID, id, "", "", "", commit, admission)
				return err
			}),
		})
		if err != nil {
			t.Fatal(err)
		}
		waitNativeProductLive(t, selected, fixture.chats.(chatservice.Module), accepted, "fixture partial")
		paths, err := filepath.Glob(pattern)
		if err != nil || len(paths) != len(previousPaths)+1 {
			t.Fatalf("expected one connection for this work, got %v: %v", paths, err)
		}
		for _, path := range paths {
			if !slices.Contains(previousPaths, path) {
				t.Setenv(constants.AgentCLIContextEnvironment, path)
			}
		}
		previousPaths = paths
		return accepted
	}
	list := func(wantIDs ...string) {
		t.Helper()
		var stdout, stderr bytes.Buffer
		code := cli.Execute(ctx, []string{"team", "members", "list"}, cli.IO{Out: &stdout, Err: &stderr})
		if len(wantIDs) == 0 {
			if code == 0 || !strings.Contains(stderr.String(), "AgentOperationForbidden") {
				t.Fatalf("expected roster query to be forbidden: %s %s", &stdout, &stderr)
			}
			return
		}
		var response capability.Response
		if err := json.Unmarshal(stdout.Bytes(), &response); code != 0 || err != nil || !response.OK {
			t.Fatalf("roster query failed: %s %s (%v)", &stdout, &stderr, err)
		}
		items := response.Data.(map[string]any)["items"].([]any)
		if len(items) != len(wantIDs) {
			t.Fatalf("unexpected roster %+v, expected %v", items, wantIDs)
		}
		for i, item := range items {
			member := item.(map[string]any)
			if member["wakerId"] != wantIDs[i] || member["isLead"] != (wantIDs[i] == lead) {
				t.Fatalf("unexpected member %+v at position %d", member, i)
			}
		}
	}
	fromLead := start("team", team.ID, lead, "", false)
	list(lead, teammate)
	if err := core.CancelExecutionAndWait(ctx, fromLead.Chat.ID, fromLead.Execution.ID); err != nil {
		t.Fatal(err)
	}
	fromMember := start("team", team.ID, teammate, util.New(), true)
	list(lead, teammate)
	if err := tx.Transaction(ctx, func(ctx context.Context) error { return teams.Update(ctx, team, members[:1]) }); err != nil {
		t.Fatal(err)
	}
	list()
	if err := core.CancelExecutionAndWait(ctx, fromMember.Chat.ID, fromMember.Execution.ID); err != nil {
		t.Fatal(err)
	}
	personal := start("waker", lead, lead, "", false)
	list()
	if err := core.CancelExecutionAndWait(ctx, personal.Chat.ID, personal.Execution.ID); err != nil {
		t.Fatal(err)
	}
	starts := fixture.nativeCalls(t, "thread/start")
	if len(starts) != 3 || !strings.Contains(string(starts[0]), "team_members_list over MCP") ||
		!strings.Contains(string(starts[1]), "team_members_list over MCP") || strings.Contains(string(starts[2]), "team_members_list over MCP") {
		t.Fatal("the native roster instruction must be limited to the two team conversations")
	}
}

// TestAutomaticAgentReportUsesThePublicationTransport 核验定时报告复用现有工具传输和本轮授权。
func TestAutomaticAgentReportUsesThePublicationTransport(t *testing.T) {
	manager := agentPreparationFixture(t)
	source := manager.journal.(*agentTestJournal).chat
	manager.automaticReportBinding = func(_ context.Context, chat models.Chat, executionID, runID string) (capability.Binding, error) {
		if chat.ID != source.ID || executionID != "turn" || runID != "schedule" {
			t.Fatalf("binding was not given the host-owned identities")
		}
		return capability.Binding{
			Operation: constants.AutomaticReportSubmitOperation,
			Call: func(context.Context, capability.Request) (capability.Result, error) {
				return capability.Result{}, nil
			},
			Receipt: func(context.Context, string) (capability.Result, error) {
				return capability.Result{}, status_error.AgentReceiptNotFound
			},
		}, nil
	}
	request := pendingMessage{runtime: runtimeSelection{RuntimeID: "codex"}, automaticRunID: "schedule", allowedAgentDomains: &[]string{"conversations"}}
	work := recordedRun{Runtime: request.runtime}
	conn, err := manager.prepareAgent(t.Context(), t.Context(), models.RuntimeEnvironment{}, work.Workspace, &work.Skills, &work.Instructions, &work.Connectors, &work.ContextInstructions, source, "turn", request, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.finish()
	guide := agentapi.DeveloperInstructions(work.Instructions)
	if len(work.Connectors) != 1 || !strings.Contains(guide, constants.AutomaticReportSubmitOperation) ||
		strings.Contains(guide, "post each") || strings.Contains(guide, constants.AutomaticReportNoChanges) {
		t.Fatalf("automatic report did not use the existing publication transport and its one-report scope: %s", guide)
	}
	for _, required := range []string{"guideId " + capability.AutomaticTasksGuide, "routine_reports_submit", "a stable requestId on the first submission", "Confirm ok=true"} {
		if !strings.Contains(guide, required) {
			t.Errorf("automatic report instructions lack %q", required)
		}
	}
}

// TestConversationWorkerReceivesItsPublicationTransportAndInstructions 核验发言授权、原生工具传输和模型提示同步生效。
func TestConversationWorkerReceivesItsPublicationTransportAndInstructions(t *testing.T) {
	for _, tc := range []struct {
		// name 区分传输方式与签发范围。
		name string
		// runtime 是执行选用的运行时。
		runtime string
		// grant 表示本轮是否获授主会话发言权。
		grant bool
		// stdio 表示本轮是否应使用内部 MCP 传输。
		stdio bool
		// interaction 表示本轮是否允许结构化问答。
		interaction bool
	}{
		{"mcp", "codex", true, true, true},
		{"cli", "unsupported", true, false, true},
		{"no-publication", "codex", false, false, true},
		{"no-interaction", "codex", true, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			manager := agentPreparationFixture(t)
			manager.events = events.New()
			t.Cleanup(manager.events.Close)
			chat := manager.journal.(*agentTestJournal).chat
			var grants []ToolCapability
			if tc.grant {
				chat.HiddenFromWakerHistory = true
				grants = MainConversationTools(chat.ID, "turn", "public-input", &mainconversation.Service{})
			}
			work := recordedRun{Runtime: runtimeSelection{RuntimeID: tc.runtime}}
			domains := []string{}
			if tc.interaction {
				domains = append(domains, "interaction")
			}
			_, release, err := work.prepare(manager, chat, "turn", grants, &domains, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer release()
			if got := len(work.Connectors) == 1 && work.Connectors[0].RuntimeKey == "bot_capabilities"; got != tc.stdio {
				t.Fatalf("internal MCP attached = %v, want %v", got, tc.stdio)
			}
			guide := agentapi.DeveloperInstructions(work.Instructions)
			if got := strings.Contains(guide, "Public conversation messages"); got != tc.grant {
				t.Fatalf("publication instructions present = %v, want %v", got, tc.grant)
			}
			wantQuestions := tc.grant && tc.interaction
			for _, instruction := range []string{"interaction.questions.create", "interaction.questions.wait", "completed=false"} {
				if got := strings.Contains(guide, instruction); got != wantQuestions {
					t.Fatalf("question instruction %q present = %v, want %v", instruction, got, wantQuestions)
				}
			}
			if !tc.stdio && work.CLIContextFile == "" {
				t.Fatal("CLI fallback has no host grant")
			}
		})
	}
}

// TestConversationPublicationGrantRejectsMovedSourceOrTurn 验证已签发的发言能力不能转用到其他 Chat 和回合。
func TestConversationPublicationGrantRejectsMovedSourceOrTurn(t *testing.T) {
	manager := agentPreparationFixture(t)
	chat := manager.journal.(*agentTestJournal).chat
	chat.HiddenFromWakerHistory = true
	publisher := &mainconversation.Service{}
	for _, tc := range []struct {
		// description 标识本轮 Chat 或执行与签发来源的差异。
		description string
		// workChat 是业务入口冻结的工作 Chat。
		workChat string
		// execution 是业务入口冻结的执行。
		execution string
		// hidden 表示实际 Chat 是否为隐藏的工作记录。
		hidden bool
	}{
		{"other chat", "other-chat", "turn", true},
		{"other turn", chat.ID, "other-turn", true},
		{"ordinary chat", chat.ID, "turn", false},
	} {
		t.Run(tc.description, func(t *testing.T) {
			chat.HiddenFromWakerHistory = tc.hidden
			grants := MainConversationTools(tc.workChat, tc.execution, "public-input", publisher)
			work := recordedRun{Runtime: runtimeSelection{RuntimeID: "codex"}}
			_, release, err := work.prepare(manager, chat, "turn", grants, &[]string{}, nil)
			if release != nil {
				release()
			}
			if !errors.Is(err, status_error.AgentContextUnauthorized) {
				t.Fatalf("mismatched source acquired a publication grant: %v", err)
			}
		})
	}
}

func TestMainConversationAndSourceKeepStablePublicationGuidance(t *testing.T) {
	manager := agentPreparationFixture(t)
	chat := manager.journal.(*agentTestJournal).chat
	chat.HiddenFromWakerHistory = true
	var stable string
	for _, origin := range []string{MainConversationEntryPoint, MainConversationSourceEntryPoint} {
		work := recordedRun{Runtime: runtimeSelection{RuntimeID: "codex"}}
		grants := MainConversationTools(chat.ID, origin, "", &mainconversation.Service{})
		request := pendingMessage{runtime: work.Runtime, toolCapabilities: grants, entryPoint: origin, allowedAgentDomains: &[]string{}}
		if origin == MainConversationSourceEntryPoint {
			destination := mainconversation.PrivateSourceInstruction()
			request.contextInstructions = []agentapi.Instruction{{Name: destination.Name, Content: destination.Content}}
		}
		work.Instructions, work.ContextInstructions = nativeInstructionInputs(request, &preparedMessageFiles{})
		conn, err := manager.prepareAgent(t.Context(), t.Context(), models.RuntimeEnvironment{}, work.Workspace, &work.Skills, &work.Instructions, &work.Connectors, &work.ContextInstructions, chat, origin, request, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		conn.finish()
		current := agentapi.DeveloperInstructions(work.Instructions)
		if stable != "" && current != stable {
			t.Fatal("switching between the main conversation and its work history reset session instructions")
		}
		stable = current
		if !strings.Contains(current, "conversations.messages.post") || !strings.Contains(current, "results, findings or blockers") ||
			!strings.Contains(current, "authorized scope") {
			t.Fatal("both inputs need the bound tool and authority for work outcomes")
		}
		if !strings.Contains(current, "as soon as it is ready") || strings.Contains(current, "interaction.questions.create") {
			t.Fatal("both inputs must prompt timely findings and only advertise granted question tools")
		}
		turn, err := work.turnRequest(origin, work.Detection)
		if err != nil {
			t.Fatal(err)
		}
		if origin == MainConversationEntryPoint && len(turn.Context) != 0 {
			t.Fatalf("public input got a private destination override: %+v", turn.Context)
		}
		if origin == MainConversationSourceEntryPoint {
			if len(turn.Context) != 1 || turn.Context[0].Name != "Input origin" {
				t.Fatalf("source input did not carry exactly one origin note: %+v", turn.Context)
			}
			note, ok := turn.Context[0].Value.(string)
			if !ok || !strings.Contains(note, "send the user-facing reply or outcome there") ||
				!strings.Contains(note, "even for brief chat") || !strings.Contains(note, "Respect requests to reply only here") {
				t.Fatalf("source input did not guide allowed replies back to main: %+v", turn.Context)
			}
		}
	}
	main, ok := mainConversationInstruction([]capability.Binding{
		{Operation: constants.ConversationMessagePostOperation},
		{Operation: constants.ConversationWorkDispatchOperation},
	})
	if !ok || !strings.Contains(main.Content, capability.ConversationMessageDeliveryGuidance) ||
		!strings.Contains(stable, capability.ConversationMessageDeliveryGuidance) ||
		!strings.Contains(main.Content, "Use the post tool for all user-facing messages, including ordinary answers") {
		t.Fatal("the default Chat and Worker must share publication guidance, and public direct answers must use the post tool")
	}
}
