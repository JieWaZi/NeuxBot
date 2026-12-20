package chats

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/gin-gonic/gin"
)

func TestSendMessagePreservesSubmissionIdentityAtHTTPBoundary(t *testing.T) {
	var request SendMessage
	if err := json.Unmarshal([]byte(`{"submissionId":" continued-input ","text":"正文"}`), &request.Body); err != nil {
		t.Fatal(err)
	}
	input, _ := request.Body.WorkInput()
	if input.SubmissionID != "continued-input" {
		t.Fatalf("HTTP request identity = %q", input.SubmissionID)
	}

	var create CreateChatRequest
	if err := json.Unmarshal([]byte(`{"clientRequestId":"first-input","text":"正文"}`), &create); err != nil {
		t.Fatal(err)
	}
	first, _ := create.MessageRequest.WorkInput()
	if create.ClientRequestID != "first-input" || first.SubmissionID != "" {
		t.Fatal("creation must retain its one existing request identity")
	}
}

func TestMessagePreservesSteerExecution(t *testing.T) {
	var request SendMessageRequest
	if err := json.Unmarshal([]byte(`{"steerExecutionId":" previous ","text":"追加要求"}`), &request); err != nil {
		t.Fatal(err)
	}
	input, _ := request.WorkInput()
	if input.SteerExecutionID != "previous" {
		t.Fatalf("steer identity = %q", input.SteerExecutionID)
	}
}

func TestSendMessagePassesOnlyTheReplyTargetIdentity(t *testing.T) {
	previousExecution := global.ExecutionService
	t.Cleanup(func() { global.ExecutionService = previousExecution })
	core := &createChatReplayExecution{}
	global.ExecutionService = core
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodPost, "/api/v1/chats/chat-id/messages", nil)
	request := SendMessage{ChatID: "chat-id"}
	if err := json.Unmarshal([]byte(`{"text":"正文","replyToMessageId":" target-id ","replyTo":{"messageId":"forged","preview":"伪造正文"}}`), &request.Body); err != nil {
		t.Fatal(err)
	}
	if _, err := request.Output(ctx); err != nil {
		t.Fatal(err)
	}
	if core.intent.Input.ReplyToMessageID != "target-id" || core.intent.Input.Content != "正文" {
		t.Fatalf("reply intent = %q, text = %q", core.intent.Input.ReplyToMessageID, core.intent.Input.Content)
	}
}

func TestPrivateChatAttachmentOnlyKeepsTheRuntimePrompt(t *testing.T) {
	for _, request := range []interface {
		WorkInput() (execution.WorkInput, execution.WorkOptions)
	}{&MessageRequest{}, &SendMessageRequest{}} {
		if err := json.Unmarshal([]byte(`{"text":"请查看附件。","attachmentOnly":true,"attachments":[{"sourcePath":"notice.txt"}]}`), request); err != nil {
			t.Fatal(err)
		}
		input, options := request.WorkInput()
		if !input.AttachmentOnly || input.Content != "请查看附件。" || len(input.Attachments) != 1 || options.EntryPoint != execution.WorkbenchEntryPoint {
			t.Fatalf("附件输入转换丢失来源或执行正文: %+v", input)
		}
	}
}

func TestPrivateChatCodeReferencePromptKeepsItsSource(t *testing.T) {
	for _, request := range []interface {
		WorkInput() (execution.WorkInput, execution.WorkOptions)
	}{&MessageRequest{}, &SendMessageRequest{}} {
		if err := json.Unmarshal([]byte(`{"text":"请查看引用的代码片段。","codeReferenceOnly":true,"codeReferences":[{"path":"/work/example.go"}]}`), request); err != nil {
			t.Fatal(err)
		}
		input, _ := request.WorkInput()
		if !input.CodeReferenceOnly || input.Content != "请查看引用的代码片段。" || len(input.CodeReferences) != 1 {
			t.Fatalf("代码引用输入转换丢失来源或执行正文: %+v", input)
		}
	}
}

func TestChatWorkflowSelectionKeepsOnlyTheDefinitionFromHTTP(t *testing.T) {
	for _, request := range []interface {
		WorkInput() (execution.WorkInput, execution.WorkOptions)
	}{&MessageRequest{}, &SendMessageRequest{}} {
		if err := json.Unmarshal([]byte(`{"workflowId":" selected-flow ","revisionId":"forged","name":"forged"}`), request); err != nil {
			t.Fatal(err)
		}
		input, _ := request.WorkInput()
		encoded, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(encoded, &fields); err != nil {
			t.Fatal(err)
		}
		if string(fields["workflow"]) != `{"id":"selected-flow"}` || input.Content != "" {
			t.Fatalf("unexpected workflow selection: %s", encoded)
		}
	}
}

type createChatReplayExecution struct {
	// Service 保留测试无需调用的执行端口。
	execution.Service
	// intent 保存首发用例收到的业务输入。
	intent execution.WorkIntent
	// prepare 在真实 HTTP 首发委托期间模拟原生准备和业务提交。
	prepare func(context.Context, execution.WorkIntent) (execution.AcceptedExecution, error)
	// stoppedChat 是接纳前取消所定位的会话。
	stoppedChat string
	// stoppedSubmission 是接纳前取消所定位的原提交。
	stoppedSubmission string
}

func (s *createChatReplayExecution) CancelSubmissionAndWait(_ context.Context, chatID, submissionID string) error {
	s.stoppedChat, s.stoppedSubmission = chatID, submissionID
	return nil
}

func (s *createChatReplayExecution) Start(ctx context.Context, intent execution.WorkIntent) (execution.AcceptedExecution, error) {
	s.intent = intent
	if s.prepare != nil {
		return s.prepare(ctx, intent)
	}
	return execution.AcceptedExecution{Replayed: true}, nil
}

type teamChatStartConfig struct {
	// ChannelController 保留测试不调用的团队仓储能力。
	controllers.ChannelController
	// lead 保存准备期间最新的团队负责人；空值表示团队已被删除。
	lead string
}

func (c *teamChatStartConfig) Get(_ context.Context, id string) (models.Channel, error) {
	if c.lead == "" {
		return models.Channel{}, status_error.ChannelNotFound.WithParams(map[string]any{"ChannelID": id})
	}
	return models.Channel{ID: id, LeadWakerID: c.lead}, nil
}

func TestCreateTeamChatRechecksScopeAtNativeGateWithoutHoldingTeamDuringPreparation(t *testing.T) {
	for _, nextLead := range []string{"lead", "successor", ""} {
		t.Run("lead="+nextLead, func(t *testing.T) {
			const teamID = "team"
			previousExecution, previousChannels := global.ExecutionService, global.ChannelControllerManager
			t.Cleanup(func() { global.ExecutionService, global.ChannelControllerManager = previousExecution, previousChannels })
			channels := &teamChatStartConfig{lead: "lead"}
			global.ChannelControllerManager = channels
			commits := 0
			global.ExecutionService = &createChatReplayExecution{prepare: func(ctx context.Context, intent execution.WorkIntent) (execution.AcceptedExecution, error) {
				wait, cancel := context.WithTimeout(t.Context(), time.Second)
				defer cancel()
				_, release, err := teamwork.Acquire(wait, teamID)
				if err != nil {
					t.Fatalf("团队首发准备阻塞其他会话输入: %v", err)
				}
				channels.lead = nextLead
				release()
				if intent.Admission != constants.ExecutionAdmissionCommitOnRuntimeAccept || intent.AdmissionBoundary == nil {
					t.Fatalf("团队首发改变了原生接纳方式或缺少确权: %+v", intent)
				}
				return execution.AcceptedExecution{Chat: models.Chat{ID: "admitted", TeamID: teamID}}, intent.AdmissionBoundary.Commit(ctx, func(context.Context) error {
					commits++
					return nil
				})
			}}
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/api/v1/chats", nil).WithContext(t.Context())
			request := CreateChat{Body: CreateChatRequest{ClientRequestID: "first", WakerID: "lead", TeamID: teamID}}
			result, err := request.Output(ctx)
			if nextLead == "lead" {
				if err != nil || commits != 1 || result.(execution.AcceptedExecution).Chat.ID != "admitted" {
					t.Fatalf("有效团队首发未返回接纳回执: %+v %v", result, err)
				}
				return
			}
			want := status_error.ChannelLeadInvalid
			if nextLead == "" {
				want = status_error.ChannelNotFound
			}
			if !util.HasStatusCode(err, want) || commits != 0 {
				t.Fatalf("团队权限变化后仍提交首发: commits=%d error=%v", commits, err)
			}
		})
	}
}

func TestCreateChatCanReplayBeforeClaimingUnavailableUpload(t *testing.T) {
	previousExecution, previousUploads := global.ExecutionService, global.Uploads
	t.Cleanup(func() { global.ExecutionService, global.Uploads = previousExecution, previousUploads })
	core := &createChatReplayExecution{}
	global.ExecutionService, global.Uploads = core, nil
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodPost, "/api/v1/chats", nil)
	ctx.Set("bot.auth.subject", "web:local")
	ref := "upload:expired/note.txt"
	create := CreateChat{Body: CreateChatRequest{
		ClientRequestID: "same-request",
		WakerID:         "waker-1",
		MessageRequest:  MessageRequest{Text: "整理附件", Attachments: []MessageAttachment{{SourcePath: ref}}},
	}}

	result, err := create.Output(ctx)
	receipt, ok := result.(execution.AcceptedExecution)
	if err != nil || !ok || !receipt.Replayed {
		t.Fatalf("expected the authority's replay receipt, got %+v, %v", result, err)
	}
	if len(core.intent.Input.Attachments) != 1 || core.intent.Input.Attachments[0].SourcePath != ref {
		t.Fatalf("execution did not receive the original attachment reference: %+v", core.intent.Input.Attachments)
	}
	if _, err := core.intent.ClaimAttachments(core.intent.Input.Attachments); !errors.Is(err, status_error.MessageAttachmentInvalid) {
		t.Fatalf("fresh admission without staged bytes = %v", err)
	}
}

func TestCLIChatCancelFirstSendUsesOriginalScope(t *testing.T) {
	previous, workflow := global.ExecutionService, global.WorkflowService
	t.Cleanup(func() { global.ExecutionService, global.WorkflowService = previous, workflow })
	core := &createChatReplayExecution{}
	global.ExecutionService, global.WorkflowService = core, nil
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodPost, "/api/v1/chats/first-send/cancel", nil)
	intent := CancelFirstChatExecution{ClientRequestID: "first", ChatMode: constants.ChatModeCLI}
	if _, err := intent.Output(ctx); err != nil {
		t.Fatal(err)
	}
	identity := requestidempotency.Identity{ID: "first"}
	if core.stoppedChat != execution.FirstSendChatID(identity, constants.ChatModeCLI, "") || core.stoppedSubmission != identity.ID {
		t.Fatalf("native cancellation = %q %q", core.stoppedChat, core.stoppedSubmission)
	}
	nativeID := core.stoppedChat
	intent.WakerID = "partner"
	if _, err := intent.Output(ctx); !util.HasStatusCode(err, status_error.BadRequest) {
		t.Fatalf("mixed scope cancellation = %v", err)
	}
	intent.ChatMode = ""
	if _, err := intent.Output(ctx); err != nil || core.stoppedChat == nativeID || core.stoppedChat != identity.ResourceID("chat", "partner") {
		t.Fatalf("partner cancellation = %q, %v", core.stoppedChat, err)
	}
}

func TestCLIChatHTTPRequiresExplicitScope(t *testing.T) {
	previous := global.ExecutionService
	t.Cleanup(func() { global.ExecutionService = previous })
	core := &createChatReplayExecution{}
	global.ExecutionService = core
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodPost, "/api/v1/chats", nil)
	for _, body := range []CreateChatRequest{
		{}, {ChatMode: "invalid", WakerID: "partner"},
		{ChatMode: constants.ChatModeCLI, WakerID: "partner"},
		{ChatMode: constants.ChatModeCLI, TeamID: "team"},
		{ChatMode: constants.ChatModeCLI, OptimizeProfile: true},
		{ChatMode: constants.ChatModeCLI, StartWork: true},
		{ChatMode: constants.ChatModeCLI, ProjectID: "app", WorkingDirectory: "/work"},
		{ChatMode: constants.ChatModeCLI, MessageRequest: MessageRequest{WorkflowID: "workflow"}},
		{ChatMode: constants.ChatModeCLI, MessageRequest: MessageRequest{SkillIDs: []string{"skill"}}},
		{ChatMode: constants.ChatModeCLI, MessageRequest: MessageRequest{PluginIDs: []string{"plugin"}}},
		{ChatMode: constants.ChatModeCLI, MessageRequest: MessageRequest{ConnectorIDs: []string{"connector"}}},
	} {
		if err := (&CreateChat{Body: body}).Validate(ctx); !util.HasStatusCode(err, status_error.BadRequest) {
			t.Fatalf("unexpected create scope accepted: %+v, %v", body, err)
		}
	}
	create := CreateChat{Body: CreateChatRequest{
		ChatMode: constants.ChatModeCLI, ProjectID: "app", ClientRequestID: "first",
		MessageRequest: MessageRequest{RuntimeID: "codex", Text: "inspect project"},
	}}
	if err := create.Validate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := create.Output(ctx); err != nil {
		t.Fatal(err)
	}
	if target := core.intent.Chat.Create; target == nil || target.ChatMode != constants.ChatModeCLI || target.WakerID != "" || target.ProjectID != "app" || core.intent.Options.RuntimeID != "codex" {
		t.Fatalf("native project intent = %+v", core.intent)
	}
	for _, query := range []*ListChats{{}, {ChatMode: constants.ChatModeCLI, WakerID: "a"}, {ChatMode: constants.ChatModeCLI, TeamID: "b"}, {WakerID: "a", TeamID: "b"}} {
		if err := query.Validate(ctx); !util.HasStatusCode(err, status_error.BadRequest) {
			t.Fatalf("unexpected list scope accepted: %+v", query)
		}
	}
	for _, query := range []*ListChats{{ChatMode: constants.ChatModeCLI}, {WakerID: "a"}, {TeamID: "b"}} {
		if err := query.Validate(ctx); err != nil || query.Limit != 50 {
			t.Fatalf("list scope %+v, %v", query, err)
		}
	}
}
