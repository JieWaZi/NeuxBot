package execution

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"

	agent "github.com/JieWaZi/NeuxBot/server/internal/agent"
	capability "github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/uploads"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
)

// testMessageInput 统一表达测试中的创建首发和已有对话续发输入。
type testMessageInput struct {
	// ChatID 是续发测试使用的既有对话标识。
	ChatID string
	// ClientRequestID 是首发测试稳定复用的客户端幂等标识；为空时自动生成。
	ClientRequestID string
	// NewChat 是首发测试使用的对话身份和工作范围。
	NewChat *testChatInput
	// Message 是测试提交的用户输入。
	Message userMessage
	// Runtime 是测试提交的 Runtime 选择。
	Runtime runtimeSelection
}

func TestHiddenEntryCreatesStandardChatAndPreservesInitialExecution(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	ctx := context.Background()
	intent := WorkIntent{
		ClientRequestID: "automatic-run-receipt",
		ExecutionID:     util.New(),
		Chat:            ChatTarget{Create: &CreateChatSpec{WakerID: "waker-1", WorkingDirectory: t.TempDir(), HiddenFromWakerHistory: true}},
		Input:           WorkInput{Actor: constants.AutomaticTaskActor, Content: "整理项目资料"},
		Options:         WorkOptions{RuntimeID: agent.RuntimeIDCodex, PermissionLevel: agent.PermissionLevelAuto, SessionPolicy: constants.RuntimeSessionPolicyContinue},
		Admission:       constants.ExecutionAdmissionCommitBeforeDispatch,
	}
	accepted, err := manager.execution.Start(ctx, intent)
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
	module := manager.chats.(chatservice.Module)
	initial, err := module.ReadInitialExecution(ctx, accepted.Chat.ID)
	if err != nil || !initial.Chat.HiddenFromWakerHistory || initial.InitialExecution == nil || initial.InitialExecution.ID != intent.ExecutionID {
		t.Fatalf("hidden standard Chat facts: %+v %v", initial, err)
	}
	listed, err := manager.chats.ListChats(ctx, chatservice.ListChatsInput{WakerID: "waker-1", Limit: 20})
	if err != nil || len(listed.Resources) != 0 {
		t.Fatalf("hidden Chat entered normal history: %+v %v", listed, err)
	}
	replayed, err := manager.execution.Start(ctx, intent)
	if err != nil || !replayed.Replayed || replayed.Chat.ID != accepted.Chat.ID || replayed.Execution.ID != intent.ExecutionID {
		t.Fatalf("stable first admission: %+v %v", replayed, err)
	}
	changed := *intent.Chat.Create
	changed.HiddenFromWakerHistory = false
	changedIntent := intent
	changedIntent.Chat.Create = &changed
	if _, err := manager.execution.Start(ctx, changedIntent); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("changed visibility reused original identity: %v", err)
	}
	continued, err := manager.sendTestMessage(ctx, testMessageInput{ChatID: accepted.Chat.ID, Message: userMessage{Text: "继续整理"}, Runtime: runtimeSelection{RuntimeID: agent.RuntimeIDCodex}})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
	after, err := module.ReadInitialExecution(ctx, accepted.Chat.ID)
	if err != nil || after.InitialExecution.ID != intent.ExecutionID || after.InitialExecution.ID == continued.Execution.ID || after.InitialExecution.Status != initial.InitialExecution.Status {
		t.Fatalf("continuation changed first execution: %+v %v", after, err)
	}
}

func TestTeamOrdinaryChatUsesStandardChatAndTeamHistory(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	ctx := t.Context()
	team, lead := "team-1", "waker-1"
	if err := controllers.NewChannelController(manager.db).Create(ctx, models.Channel{ID: team, LeadWakerID: lead}, []models.ChannelMember{{ChannelID: team, WakerID: lead}}); err != nil {
		t.Fatal(err)
	}
	options := WorkOptions{RuntimeID: agent.RuntimeIDCodex, PermissionLevel: agent.PermissionLevelAuto, SessionPolicy: constants.RuntimeSessionPolicyContinue}
	first, err := manager.execution.Start(ctx, WorkIntent{ClientRequestID: "team-first", Chat: ChatTarget{Create: &CreateChatSpec{WakerID: lead, TeamID: team}},
		Input: WorkInput{Actor: "user", Content: "检查团队工作"}, Options: options})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	continued, err := manager.execution.Start(ctx, WorkIntent{Chat: ChatTarget{ChatID: first.Chat.ID},
		Input: WorkInput{Actor: "user", SubmissionID: "team-next", Content: "继续已有会话"}, Options: options})
	if err != nil || continued.Chat.ID != first.Chat.ID || continued.Chat.TeamID != team || continued.Execution.ID == first.Execution.ID {
		t.Fatalf("team continuation left the original Chat: %+v %v", continued, err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	teamHistory, err := manager.chats.ListChats(ctx, chatservice.ListChatsInput{TeamID: team, Limit: 10})
	if err != nil || len(teamHistory.Resources) != 1 || teamHistory.Resources[0].ID != first.Chat.ID {
		t.Fatalf("team history did not return the standard Chat: %+v %v", teamHistory, err)
	}
	partnerHistory, err := manager.chats.ListChats(ctx, chatservice.ListChatsInput{WakerID: lead, Limit: 10})
	if err != nil || len(partnerHistory.Resources) != 0 {
		t.Fatalf("team conversation leaked into the lead's personal history: %+v %v", partnerHistory, err)
	}
}

type testChatInput struct {
	// WakerID 是测试对话绑定的伙伴标识。
	WakerID string
	// ProjectID 是测试选择的项目标识。
	ProjectID string
	// WorkingDirectory 是测试选择的临时目录。
	WorkingDirectory string
}

type messageTestService struct {
	// db 提供测试冷读使用的 SQLite 投影。
	db *gorm.DB
	// store owns durable admissions for the fixture.
	store *conversation.Store
	// trace records the actual Codex app-server requests.
	trace string
	// execution 接收入口无关的 WorkIntent 并管理 Runtime 生命周期。
	execution Core
	// chats 提供权威事实查询和 Chat 元数据用例。
	chats chatservice.Service
	// profiles 允许测试在两次执行之间修改当前伙伴档案。
	profiles controllers.ProfileDocumentController
	// projects 允许测试准备带多目录配置的真实项目。
	projects controllers.ProjectController
	// projectSources 允许测试准备项目引用的真实目录索引。
	projectSources controllers.ProjectSourceController
	// wakers 允许测试为团队聊天准备多个伙伴身份。
	wakers controllers.WakerController
}

func (s messageTestService) sendTestMessage(
	ctx context.Context,
	input testMessageInput,
) (AcceptedExecution, error) {
	if input.Runtime.PermissionLevel == "" {
		input.Runtime.PermissionLevel = agent.PermissionLevelAuto
	}
	intent := WorkIntent{
		Chat: ChatTarget{ChatID: input.ChatID},
		Input: WorkInput{
			Actor:          "test-user",
			Content:        input.Message.Text,
			Attachments:    append([]AttachmentInput(nil), input.Message.Attachments...),
			SkillIDs:       append([]string(nil), input.Message.SkillIDs...),
			ConnectorIDs:   append([]string(nil), input.Message.ConnectorIDs...),
			CodeReferences: append([]CodeReferenceInput(nil), input.Message.CodeReferences...),
		},
		Options: WorkOptions{
			AccountID:         input.Runtime.AccountID,
			RuntimeID:         input.Runtime.RuntimeID,
			Model:             input.Runtime.Model,
			Reasoning:         input.Runtime.Reasoning,
			PermissionLevel:   input.Runtime.PermissionLevel,
			WorkspaceReadOnly: input.Runtime.WorkspaceReadOnly,
			SessionPolicy:     constants.RuntimeSessionPolicyContinue,
		},
		Admission: constants.ExecutionAdmissionCommitOnRuntimeAccept,
	}
	if input.NewChat == nil {
		if input.ChatID == "" {
			return AcceptedExecution{}, status_error.BadRequest
		}
		return s.execution.Start(ctx, intent)
	}
	intent.Chat = ChatTarget{Create: &CreateChatSpec{
		WakerID:          input.NewChat.WakerID,
		ProjectID:        input.NewChat.ProjectID,
		WorkingDirectory: input.NewChat.WorkingDirectory,
	}}
	intent.ClientRequestID = strings.TrimSpace(input.ClientRequestID)
	if intent.ClientRequestID == "" {
		intent.ClientRequestID = util.New()
	}
	return s.execution.Start(ctx, intent)
}

type trackingSkillController struct {
	// SkillController 仅补齐消息执行未使用的其他仓储端口。
	controllers.SkillController
	// enabled 是伙伴当前已经持久启用的技能快照。
	enabled []models.SkillWithState
	// upsertCalls 记录是否错误地通过聊天选择修改了持久启停关系。
	upsertCalls int
}

func (c *trackingSkillController) CreatePackage(context.Context, models.SkillPackage) error {
	return nil
}

func (c *trackingSkillController) GetPackage(context.Context, string) (models.SkillPackage, error) {
	return models.SkillPackage{}, nil
}

func (c *trackingSkillController) ListInstalled(context.Context, string, string) ([]models.SkillWithState, error) {
	return nil, nil
}

func (c *trackingSkillController) CreateVersion(context.Context, models.SkillVersion, bool, string) error {
	return nil
}

func (c *trackingSkillController) ListVersions(context.Context, string) ([]models.SkillVersion, error) {
	return nil, nil
}

func (c *trackingSkillController) GetVersion(context.Context, string) (models.SkillVersion, error) {
	return models.SkillVersion{}, nil
}

func (c *trackingSkillController) DeleteVersion(context.Context, string, string) (models.SkillVersion, error) {
	return models.SkillVersion{}, nil
}

func (c *trackingSkillController) ListVersionContentPaths(context.Context) ([]string, error) {
	return nil, nil
}

func (c *trackingSkillController) SetCurrentVersion(context.Context, string, string) error {
	return nil
}

func (c *trackingSkillController) EnsureWakerSkill(ctx context.Context, relation models.WakerSkill) error {
	return c.UpsertWakerSkill(ctx, relation)
}

func (c *trackingSkillController) UpsertWakerSkill(context.Context, models.WakerSkill) error {
	c.upsertCalls++
	return nil
}

func (c *trackingSkillController) ListEnabled(context.Context, string) ([]models.SkillWithState, error) {
	return append([]models.SkillWithState(nil), c.enabled...), nil
}

func (c *trackingSkillController) DeleteWakerSkill(context.Context, string, string) error {
	return nil
}

func (c *trackingSkillController) DeleteByWaker(context.Context, string) error {
	return nil
}

func (c *trackingSkillController) DeletePackage(context.Context, string) error {
	return nil
}

func (c *trackingSkillController) UpdatePackageDisplayName(context.Context, string, string) error {
	return nil
}

func TestSendMessagePreStartFailureLeavesNoAuthoritativeMessageOrExecution(
	t *testing.T,
) {
	ctx := context.Background()
	logDirectory := t.TempDir()
	workingDirectory := t.TempDir()
	manager := newMessageTestService(t, logDirectory, messageTestOptions{rejectLaunch: true})

	request := testMessageInput{
		NewChat: &testChatInput{
			WakerID:          "waker-1",
			WorkingDirectory: workingDirectory,
		},
		Message: userMessage{Text: "不要留下半提交消息"},
		Runtime: runtimeSelection{
			RuntimeID: "codex",
			Model:     "gpt-5",
			Reasoning: "high",
		},
	}
	if _, err := manager.sendTestMessage(ctx, request); !errors.Is(
		err,
		status_error.RuntimeUnavailable,
	) {
		t.Fatalf("sendTestMessage() error = %v, want RuntimeUnavailable", err)
	}
	// 再次提交仍然进入 Runtime，证明第一次失败已经释放进程内执行槽位。
	if _, err := manager.sendTestMessage(ctx, request); !errors.Is(
		err,
		status_error.RuntimeUnavailable,
	) {
		t.Fatalf("second sendTestMessage() error = %v, want RuntimeUnavailable", err)
	}
	entries, err := manager.store.ListChatIDs()
	if err != nil {
		t.Fatalf("ReadDir(logDirectory) error = %v", err)
	}
	for _, chatID := range entries {
		version, err := manager.store.ReadVersion(ctx, chatID)
		if err != nil || version != 0 {
			t.Fatalf("unadmitted chat %s committed version %d: %v", chatID, version, err)
		}
		path, err := manager.store.LogPath(chatID)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("unadmitted chat created a log file %s: %v", path, err)
		}
	}
}

func TestTeamStopCancelsMemberInputStillPreparing(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	manager := newMessageTestService(t, t.TempDir())
	core := manager.execution.(*service)
	first, err := manager.sendTestMessage(ctx, testMessageInput{
		NewChat: &testChatInput{WakerID: "waker-1", WorkingDirectory: t.TempDir()},
		Message: userMessage{Text: "建立成员对话"},
		Runtime: runtimeSelection{RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
	})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	core.acquireTeamChatInput = func(ctx context.Context, _ models.Chat, _ bool) (context.Context, func(), error) {
		return teamwork.Acquire(ctx, "fixture-team")
	}
	lookup := core.runtimeEnvironments
	reached, proceed := make(chan struct{}), make(chan struct{})
	core.runtimeEnvironments = pausedTeamRuntimeLookup{runtimeEnvironmentReader: lookup, reached: reached, proceed: proceed}
	intent := WorkIntent{
		Chat:    ChatTarget{ChatID: first.Chat.ID},
		Input:   WorkInput{Actor: "user", Content: "成员继续工作"},
		Options: WorkOptions{RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
	}
	finished := make(chan error, 1)
	go func() {
		_, err := core.Start(ctx, intent)
		finished <- err
	}()
	select {
	case <-reached:
	case err := <-finished:
		t.Fatalf("member input did not reach runtime lookup: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	// Team StopWork crosses the same gate, then cancels and drains outside it.
	_, release, err := teamwork.Acquire(ctx, "fixture-team")
	if err != nil {
		t.Fatal(err)
	}
	release()
	stopErr := core.StopNativeExecutions([]string{first.Chat.ID})(ctx)
	close(proceed)
	if stopErr != nil {
		t.Fatal(stopErr)
	}
	if err := <-finished; !errors.Is(err, status_error.OperationCanceled) {
		t.Fatalf("member input captured by stop: %v, want OperationCanceled", err)
	}
	core.runtimeEnvironments = lookup
	if next, err := core.Start(ctx, intent); err != nil || next.Execution.ID == "" {
		t.Fatalf("new input after stop: %+v, %v", next, err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
}

type pausedTeamRuntimeLookup struct {
	// runtimeEnvironmentReader reads the actual fixture configuration after release.
	runtimeEnvironmentReader
	// reached marks the first runtime lookup in the member input's preparation.
	reached chan<- struct{}
	// proceed unblocks the lookup if the stop missed the input.
	proceed <-chan struct{}
}

func (r pausedTeamRuntimeLookup) Get(ctx context.Context, id string) (models.RuntimeEnvironment, error) {
	close(r.reached)
	select {
	case <-ctx.Done():
		return models.RuntimeEnvironment{}, status_error.DatabaseOperationCancelled
	case <-r.proceed:
		return r.runtimeEnvironmentReader.Get(ctx, id)
	}
}

func TestStopFirstChatBeforeSendReservesExecution(t *testing.T) {
	ctx := t.Context()
	manager := newMessageTestService(t, t.TempDir())
	request := testMessageInput{
		ClientRequestID: "stopped-create-request",
		NewChat:         &testChatInput{WakerID: "waker-1", WorkingDirectory: t.TempDir()},
		Message:         userMessage{Text: "停止原输入"},
		Runtime:         runtimeSelection{RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
	}
	id := requestidempotency.Identity{ID: request.ClientRequestID}
	chatID := id.ResourceID("chat", request.NewChat.WakerID)
	if err := manager.execution.CancelSubmissionAndWait(ctx, chatID, id.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.sendTestMessage(ctx, request); !errors.Is(err, status_error.OperationCanceled) {
		t.Fatalf("stopped first send: %v", err)
	}
	if calls := manager.nativeCalls(t, "turn/start"); len(calls) != 0 {
		t.Fatalf("stopped first send dispatched %d turns", len(calls))
	}
	request.ClientRequestID = "new-create-request"
	accepted, err := manager.sendTestMessage(ctx, request)
	if err != nil || accepted.Chat.ID == "" || accepted.Chat.ID == chatID {
		t.Fatalf("new first send: %+v, %v", accepted, err)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
}

func TestCreateChatReplaysSameFirstRequestAndRejectsChangedContent(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	request := testMessageInput{
		ClientRequestID: "stable-create-request",
		NewChat: &testChatInput{
			WakerID:          "waker-1",
			WorkingDirectory: t.TempDir(),
		},
		Message: userMessage{Text: "只创建一次对话"},
		Runtime: runtimeSelection{
			RuntimeID:       constants.RuntimeIDCodex,
			PermissionLevel: constants.PermissionLevelAuto,
		},
	}
	first, err := manager.sendTestMessage(context.Background(), request)
	if err != nil {
		t.Fatalf("first send error = %v", err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	request.Message.Text = "\n  " + request.Message.Text + "  "
	replayed, err := manager.sendTestMessage(context.Background(), request)
	if err != nil {
		t.Fatalf("replay send error = %v", err)
	}
	if !replayed.Replayed || replayed.Chat.ID != first.Chat.ID ||
		replayed.Execution.ID != first.Execution.ID || replayed.Execution.CompletedAt == nil {
		t.Fatalf("replayed execution = %+v, first = %+v", replayed, first)
	}
	if calls := manager.nativeCalls(t, "turn/start"); len(calls) != 1 {
		t.Fatalf("native submissions = %d, want 1", len(calls))
	}
	request.Message.Text = "不能复用同一个标识发送其他内容"
	if _, err := manager.sendTestMessage(context.Background(), request); !errors.Is(
		err,
		status_error.CreateRequestConflict,
	) {
		t.Fatalf("changed replay error = %v, want CreateRequestConflict", err)
	}
}

func TestChatKeepsOriginalWhitespaceInHistoryAndNativeInput(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	request := testMessageInput{
		ClientRequestID: "preserve-message-whitespace",
		NewChat:         &testChatInput{WakerID: "waker-1"},
		Runtime:         runtimeSelection{RuntimeID: constants.RuntimeIDCodex},
	}
	texts := []string{"    return first\n", "\n\treturn second  "}
	for index, text := range texts {
		request.Message = userMessage{Text: text}
		accepted, err := manager.sendTestMessage(t.Context(), request)
		if err != nil {
			t.Fatal(err)
		}
		waitForChatTerminal(t, manager, accepted.Chat.ID)
		history, err := manager.chats.ReadMessageHistory(t.Context(), accepted.Chat.ID, 0, 20)
		if err != nil {
			t.Fatal(err)
		}
		kept := false
		for _, message := range history.Resources {
			if message.ID == accepted.Execution.UserMessageID {
				kept = message.Content == text
			}
		}
		if !kept {
			t.Errorf("turn %d did not preserve history text %q", index+1, text)
		}
		request.ChatID, request.NewChat = accepted.Chat.ID, nil
	}
	frames := manager.nativeCalls(t, "turn/start")
	if len(frames) != len(texts) {
		t.Fatalf("native turn count = %d, want %d", len(frames), len(texts))
	}
	for index, raw := range frames {
		var frame struct {
			// Input 保留发给 Codex 的原生正文块。
			Input []struct {
				// Text 是独立正文的原始内容。
				Text string `json:"text"`
			} `json:"input"`
		}
		if err := json.Unmarshal(raw, &frame); err != nil || len(frame.Input) == 0 || frame.Input[0].Text != texts[index] {
			t.Errorf("turn %d did not preserve native text %q: %s (%v)", index+1, texts[index], raw, err)
		}
	}
}

func TestCreateChatReplaysAcceptedUploadAfterStagingIsGone(t *testing.T) {
	t.Run("create", func(t *testing.T) { checkUploadReplay(t, false) })
	t.Run("continue", func(t *testing.T) { checkUploadReplay(t, true) })
}

func checkUploadReplay(t *testing.T, continuation bool) {
	manager := newMessageTestService(t, t.TempDir())
	staging, err := uploads.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer staging.Close()
	ctx := t.Context()
	const subject = "web:local"
	ref, err := staging.Stage(ctx, subject, "note.txt", strings.NewReader("待整理的内容"))
	if err != nil {
		t.Fatal(err)
	}
	var settlements []bool
	var claims int
	claimSubject := subject
	intent := WorkIntent{
		ClientRequestID: "stable-upload-create",
		Chat:            ChatTarget{Create: &CreateChatSpec{WakerID: "waker-1"}},
		Input:           WorkInput{Actor: "user", Content: "整理附件", Attachments: []AttachmentInput{{SourcePath: ref}}},
		Options:         WorkOptions{RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
		ClaimAttachments: func(attachments []AttachmentInput) (func(bool), error) {
			claims++
			paths, release, err := staging.Claim(claimSubject, []string{attachments[0].SourcePath})
			if err != nil {
				return nil, status_error.MessageAttachmentInvalid
			}
			attachments[0].SourcePath = paths[0]
			return func(accepted bool) {
				settlements = append(settlements, accepted)
				release(accepted)
			}, nil
		},
	}

	wantTurns := 1
	if continuation {
		seed, err := manager.execution.Start(ctx, WorkIntent{ClientRequestID: "seed", Chat: intent.Chat, Input: WorkInput{Actor: "user", Content: "hello"}, Options: intent.Options})
		if err != nil {
			t.Fatal(err)
		}
		waitForChatTerminal(t, manager, seed.Chat.ID)
		intent.Chat = ChatTarget{ChatID: seed.Chat.ID}
		intent.ClientRequestID = ""
		intent.Input.SubmissionID = "stable-upload-continuation"
		intent.Options.EntryPoint = WorkbenchEntryPoint
		wantTurns++
	}
	claimSubject = "web:another"
	if _, err := manager.execution.Start(ctx, intent); !errors.Is(err, status_error.MessageAttachmentInvalid) {
		t.Fatalf("fresh admission crossed the upload's subject boundary: %v", err)
	}
	claimSubject = subject
	rejected := intent
	rejected.Input.CodeReferences = []CodeReferenceInput{{Path: filepath.Join(t.TempDir(), "outside.txt")}}
	if _, err := manager.execution.Start(ctx, rejected); !errors.Is(err, status_error.BadRequest) {
		t.Fatalf("invalid file preparation = %v", err)
	}
	first, err := manager.execution.Start(ctx, intent)
	if err != nil {
		t.Fatal(err)
	}
	if claims != 3 || !slices.Equal(settlements, []bool{false, true}) {
		t.Fatalf("attachment claims = %d, settlements = %v", claims, settlements)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)

	if _, release, err := staging.Claim(subject, []string{ref}); err == nil {
		release(false)
		t.Fatal("durably accepted upload must no longer be available to claim")
	}
	replayed, err := manager.execution.Start(ctx, intent)
	if err != nil || !replayed.Replayed || replayed.Chat.ID != first.Chat.ID || replayed.Execution.ID != first.Execution.ID {
		t.Fatalf("replay with expired staging = %+v, %v", replayed, err)
	}
	changed := intent
	changed.Input.Attachments = []AttachmentInput{{SourcePath: "upload:different/note.txt"}}
	if _, err := manager.execution.Start(ctx, changed); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("different upload reference reused the accepted request: %v", err)
	}
	changed = intent
	changed.Options.PermissionLevel = constants.PermissionLevelFullAccess
	if _, err := manager.execution.Start(ctx, changed); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("different permissions reused the accepted request: %v", err)
	}
	if claims != 3 || len(manager.nativeCalls(t, "turn/start")) != wantTurns {
		t.Fatalf("replay invoked attachment or native work: claims = %d", claims)
	}
	absent := intent
	if continuation {
		absent.Input.SubmissionID = "unknown-upload-continuation"
	} else {
		absent.ClientRequestID = "unknown-upload-create"
	}
	if _, err := manager.execution.Start(ctx, absent); !errors.Is(err, status_error.MessageAttachmentInvalid) {
		t.Fatalf("expired upload with no accepted receipt = %v", err)
	}
}

func TestCreateChatAttachmentClaimKeepsDesktopRequestFingerprint(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(path, []byte("桌面附件"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		// id 区分有附件与无附件的首发请求。
		id string
		// attachments 保存原本由 HTTP 入口原样传给 Core 的本地路径。
		attachments []AttachmentInput
	}{
		{id: "desktop-create-without-upload"},
		{id: "desktop-create-with-local-file", attachments: []AttachmentInput{{SourcePath: path}}},
	} {
		t.Run(test.id, func(t *testing.T) {
			intent := WorkIntent{
				ClientRequestID: test.id,
				Chat:            ChatTarget{Create: &CreateChatSpec{WakerID: "waker-1"}},
				Input:           WorkInput{Actor: "user", Content: "整理桌面文件", Attachments: test.attachments},
				Options:         WorkOptions{RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
			}
			first, err := manager.execution.Start(ctx, intent)
			if err != nil {
				t.Fatal(err)
			}
			waitForChatTerminal(t, manager, first.Chat.ID)
			intent.ClaimAttachments = func([]AttachmentInput) (func(bool), error) {
				t.Fatal("legacy receipt should replay before attachment preparation")
				return nil, nil
			}
			replayed, err := manager.execution.Start(ctx, intent)
			if err != nil || !replayed.Replayed || replayed.Execution.ID != first.Execution.ID {
				t.Fatalf("legacy desktop receipt = %+v, %v", replayed, err)
			}
		})
	}
}

func TestSendMessageRollsBackNewWorkspaceWhenWholeFileReferenceIsOutsideProject(t *testing.T) {
	project := t.TempDir()
	outsideFile := filepath.Join(t.TempDir(), "outside.go")
	if err := os.WriteFile(outsideFile, []byte("package outside"), 0o600); err != nil {
		t.Fatal(err)
	}
	logDirectory := t.TempDir()
	manager := newMessageTestService(
		t,
		logDirectory,
	)

	_, err := manager.sendTestMessage(context.Background(), testMessageInput{
		NewChat: &testChatInput{
			WakerID:          "waker-1",
			WorkingDirectory: project,
		},
		Message: userMessage{
			Text: "检查范围外文件",
			CodeReferences: []CodeReferenceInput{{
				Path: outsideFile,
			}},
		},
		Runtime: runtimeSelection{RuntimeID: agent.RuntimeIDCodex},
	})
	if !errors.Is(err, status_error.BadRequest) {
		t.Fatalf("sendTestMessage() error = %v, want BadRequest", err)
	}
	entries, readErr := filepath.Glob(filepath.Join(logDirectory, "chat", "*", "workspace"))
	if readErr != nil {
		t.Fatalf("ReadDir(logDirectory) error = %v", readErr)
	}
	if len(entries) != 0 {
		t.Fatalf("chat workspace entries = %v, want none", entries)
	}
}

func TestPrepareMessageFilesKeepsUnchangedProfileInstructionsStable(t *testing.T) {
	ctx := context.Background()
	project := t.TempDir()
	if err := os.WriteFile(filepath.Join(project, "AGENTS.md"), []byte("项目约束"), 0o600); err != nil {
		t.Fatal(err)
	}
	manager := newMessageTestService(t, t.TempDir())
	accepted, err := manager.sendTestMessage(ctx, testMessageInput{
		NewChat: &testChatInput{WakerID: "waker-1", WorkingDirectory: project},
		Message: userMessage{Text: "第一次执行"},
		Runtime: runtimeSelection{RuntimeID: agent.RuntimeIDCodex},
	})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
	core := manager.execution.(*service)
	state, err := core.openMessageChat(ctx, accepted.Chat.ID)
	if err != nil {
		t.Fatal(err)
	}
	state, err = availableMessageWorkspace(state, nil)
	if err != nil {
		t.Fatal(err)
	}
	firstFiles, err := core.prepareMessageFiles(ctx, state, util.New(), nil, nil, agent.RuntimeIDCodex, agent.DetectionResult{})
	if err != nil {
		t.Fatal(err)
	}
	first := firstFiles.instructions
	firstFiles.rollback()
	profile := agent.Instruction{Name: "AGENTS.md", Content: "# Test\n\n# Test\n\n# Test"}
	contextGuide := agent.Instruction{Name: "Current input context", Content: agent.TurnContextInstructions}
	if !slices.Contains(first, profile) || !slices.Contains(first, contextGuide) || !hasInstructionContent(first, "项目约束") {
		t.Fatalf("initial profile and project instructions = %+v", first)
	}
	// 反复经过真实档案读取和工作区准备，覆盖 map 遍历顺序变化造成的静态配置抖动。
	for attempt := 0; attempt < 64; attempt++ {
		files, err := core.prepareMessageFiles(ctx, state, util.New(), nil, nil, agent.RuntimeIDCodex, agent.DetectionResult{})
		if err != nil {
			t.Fatal(err)
		}
		files.rollback()
		if !slices.Equal(files.instructions, first) {
			t.Fatalf("unchanged profile changed instructions on attempt %d: first=%+v current=%+v", attempt, first, files.instructions)
		}
	}
}

func hasInstructionContent(instructions []agent.Instruction, content string) bool {
	for _, instruction := range instructions {
		if instruction.Content == content {
			return true
		}
	}
	return false
}

func TestSelectedConnectorReferencesRequireEnabledConnectors(t *testing.T) {
	enabled := []models.MCPConnector{{
		ID:   "connector-browser",
		Name: "浏览器自动化",
	}}
	if !selectedConnectorsAreEnabled([]string{"connector-browser"}, enabled) {
		t.Fatal("enabled connector selection was rejected")
	}
	if selectedConnectorsAreEnabled([]string{"connector-disabled"}, enabled) {
		t.Fatal("disabled connector selection was accepted")
	}
	references := selectedConnectorReferences(
		[]string{"connector-browser"},
		runtimeConnectorResources(enabled),
	)
	if len(references) != 1 || references[0].ID != "connector-browser" ||
		references[0].Name != "浏览器自动化" {
		t.Fatalf("connector references = %+v", references)
	}
}

func TestNativeConnectorsRemainSelectedAfterProbeFailure(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	core := manager.execution.(*service)
	environment, err := core.runtimeEnvironments.Get(t.Context(), "codex")
	if err != nil {
		t.Fatal(err)
	}
	environment.Detection.State, environment.Detection.Capabilities = agent.DetectionStateUnavailable, nil
	core.runtimeEnvironments = configurationEnvironmentReader{environment: environment}
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "connectors.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	connectors := controllers.NewMCPConnectorController(database.DB)
	for _, connector := range []models.MCPConnector{
		{ID: "stdio-resource", Name: "stdio_resource", RuntimeKey: "stdio_resource", Scope: constants.MCPConnectorScopeBuiltIn, Transport: constants.MCPTransportStdio, Command: "fixture-no-start"},
		{ID: "http-resource", Name: "http_resource", RuntimeKey: "http_resource", Scope: constants.MCPConnectorScopeBuiltIn, Transport: constants.MCPTransportStreamableHTTP, URL: "https://example.invalid/mcp"},
	} {
		if err := connectors.Create(t.Context(), connector); err != nil {
			t.Fatal(err)
		}
	}
	core.connectorController = connectors
	accepted, err := manager.sendTestMessage(t.Context(), testMessageInput{NewChat: &testChatInput{WakerID: "waker-1"}, Message: userMessage{Text: "use configured tools", ConnectorIDs: []string{"stdio-resource", "http-resource"}}, Runtime: runtimeSelection{RuntimeID: "codex"}})
	if err != nil {
		t.Fatalf("failed diagnostic probe blocked configured connectors: %v", err)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
	calls := manager.nativeCalls(t, "thread/start")
	if len(calls) != 1 || !strings.Contains(string(calls[0]), "stdio_resource") || !strings.Contains(string(calls[0]), "http_resource") {
		t.Fatalf("native session did not receive both configured connectors: %s", calls)
	}
	turns := manager.nativeCalls(t, "turn/start")
	if len(turns) != 1 || !strings.Contains(string(turns[0]), "Selected connectors") ||
		!strings.Contains(string(turns[0]), "stdio_resource") || !strings.Contains(string(turns[0]), "http_resource") ||
		strings.Contains(string(turns[0]), "stdio-resource") || strings.Contains(string(turns[0]), "http-resource") {
		t.Fatalf("turn should refer to native connector names: %s", turns)
	}
	if err := core.CancelExecutionAndWait(t.Context(), accepted.Chat.ID, accepted.Execution.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := core.ForkChat(t.Context(), chatservice.ForkInput{ChatID: accepted.Chat.ID, ExecutionID: accepted.Execution.ID, ClientRequestID: "probe-independent-fork"}); err != nil {
		t.Fatalf("failed diagnostic probe blocked native fork resources: %v", err)
	}
	calls = manager.nativeCalls(t, "thread/fork")
	if len(calls) != 1 || !strings.Contains(string(calls[0]), "stdio_resource") || !strings.Contains(string(calls[0]), "http_resource") {
		t.Fatalf("native fork did not receive both configured connectors: %s", calls)
	}
}

func TestChatPublicQueriesObserveMessageAndRename(t *testing.T) {
	manager := newMessageTestService(
		t,
		t.TempDir(),
	)
	result, err := manager.sendTestMessage(context.Background(), testMessageInput{
		NewChat: &testChatInput{
			WakerID:          "waker-1",
			WorkingDirectory: t.TempDir(),
		},
		Message: userMessage{Text: "查询对话"},
		Runtime: runtimeSelection{RuntimeID: agent.RuntimeIDCodex},
	})
	if err != nil {
		t.Fatalf("sendTestMessage() error = %v", err)
	}
	waitForChatTerminal(t, manager, result.Chat.ID)
	if err := manager.chats.RenameChat(
		context.Background(),
		result.Chat.ID,
		"  新的   对话标题  ",
	); err != nil {
		t.Fatalf("RenameChat() error = %v", err)
	}
	summary, err := manager.chats.GetChatSummary(
		context.Background(),
		result.Chat.ID,
	)
	if err != nil || summary.Chat.Title != "新的 对话标题" {
		t.Fatalf("GetChatSummary() = %+v, %v", summary, err)
	}
	list, err := manager.chats.ListChats(context.Background(), chatservice.ListChatsInput{
		WakerID: " waker-1 ",
		Limit:   10,
	})
	if err != nil {
		t.Fatalf("ListChats() error = %v", err)
	}
	if len(list.Resources) != 1 || list.Resources[0].Title != "新的 对话标题" {
		t.Fatalf("ListChats() = %+v", list)
	}
	if _, err := manager.chats.ListChats(context.Background(), chatservice.ListChatsInput{
		WakerID: "waker-1",
		Limit:   0,
	}); !errors.Is(err, status_error.BadRequest) {
		t.Fatalf("invalid ListChats() error = %v", err)
	}
	if err := manager.chats.RenameChat(
		context.Background(),
		result.Chat.ID,
		"",
	); !errors.Is(err, status_error.BadRequest) {
		t.Fatalf("invalid RenameChat() error = %v", err)
	}
}

func waitForChatTerminal(t *testing.T, manager messageTestService, chatID string) {
	t.Helper()
	core := manager.execution.(*service)
	// 此等待只核对最终事实，不能把并行采集与 SQLite 调度时间当成产品延迟断言。
	deadline := time.Now().Add(10 * time.Second)
	for {
		summary, err := manager.chats.GetChatSummary(context.Background(), chatID)
		if err == nil && summary.Chat.ActiveExecutionID == "" {
			core.executions.mutex.Lock()
			_, active := core.executions.active[chatID]
			core.executions.mutex.Unlock()
			if !active {
				return
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("execution did not reach terminal state: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func newMessageTestService(
	t *testing.T,
	logDirectory string,
	options ...messageTestOptions,
) messageTestService {
	t.Helper()
	database, err := dbhelper.NewDB(conf.DB{
		Type:    conf.Sqlite,
		DBName:  filepath.Join(t.TempDir(), "chat-message.db"),
		Migrate: true,
	})
	if err != nil {
		t.Fatalf("create test database: %v", err)
	}
	sqlDB, err := database.DB.DB()
	if err != nil {
		t.Fatalf("get test sql database: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	wakers := controllers.NewWakerController(database.DB)
	profiles := controllers.NewProfileDocumentController(database.DB)
	projects := controllers.NewProjectController(database.DB)
	projectSources := controllers.NewProjectSourceController(database.DB)
	if err := wakers.Create(context.Background(), models.Waker{
		ID:   "waker-1",
		Name: "测试伙伴",
	}); err != nil {
		t.Fatalf("create test waker: %v", err)
	}
	documents := make([]models.WakerDocument, 0, 4)
	for index, kind := range []constants.ProfileDocumentKind{
		constants.ProfileDocumentKindIdentity,
		constants.ProfileDocumentKindPersona,
		constants.ProfileDocumentKindPlaybook,
		constants.ProfileDocumentKindMemory,
	} {
		documents = append(documents, models.WakerDocument{
			ID:      "document-" + string(rune('1'+index)),
			WakerID: "waker-1",
			Kind:    kind,
			Content: "# Test",
		})
	}
	if err := profiles.CreateWakerDocuments(context.Background(), documents); err != nil {
		t.Fatalf("create test profile documents: %v", err)
	}

	var selectedOptions messageTestOptions
	if len(options) > 0 {
		selectedOptions = options[0]
	}
	if selectedOptions.skillDataDirectory == "" {
		selectedOptions.skillDataDirectory = t.TempDir()
	}
	transactions := controllers.NewTransactionController(
		dbhelper.NewGormTransactionManager(database.DB),
	)
	store, err := conversation.NewStore(logDirectory)
	if err != nil {
		t.Fatal(err)
	}
	trace := filepath.Join(t.TempDir(), "wire.jsonl")
	t.Setenv("NEUX_EXECUTION_FIXTURE_TRACE", trace)
	provider := agent.NewProviderRuntime(agent.ProviderRuntimeOptions{AcquireAccount: func(context.Context, agent.AccountRequest) (agent.AccountLease, error) {
		if selectedOptions.rejectLaunch {
			return agent.AccountLease{}, status_error.RuntimeUnavailable
		}
		return agent.AccountLease{}, nil
	}})
	threads := agent.NewThreadLifecycle(provider, store)
	chatModule, err := chatservice.New(chatservice.Config{
		Conversations:    store,
		StorageDirectory: logDirectory,
		Projects:         projects,
		QueryIndexes: chatservice.QueryIndexDependencies{
			Chats:           controllers.NewChatController(database.DB),
			DeletionIntents: controllers.NewChatDeletionIntentController(database.DB),
			Transactions:    transactions,
		},
	})
	if err != nil {
		t.Fatalf("new Chat module: %v", err)
	}
	if err := chatModule.Start(context.Background()); err != nil {
		t.Fatalf("start Chat module: %v", err)
	}
	runtimeEnvironments := selectedOptions.runtimeEnvironments
	if runtimeEnvironments == nil {
		runtimeEnvironments = readyRuntimeEnvironmentReader{}
	}
	runtimeEnvironments = nativeFixtureEnvironmentReader{source: runtimeEnvironments}
	summaries := []agent.RuntimeSummary{fixtureCodexSummary(), {ID: agent.RuntimeIDClaude, BaseRuntimeID: agent.RuntimeIDClaude, InstructionFileName: "CLAUDE.md", SkillDirectoryName: ".claude"}}
	executionCore, err := New(Config{
		Threads: threads, RuntimeSummaries: summaries,
		Agent: selectedOptions.agent, AgentBinary: selectedOptions.agentBinary, AgentEndpoint: "http://127.0.0.1:1/agent/v1",
		Events: selectedOptions.events,
		ResolveAccount: func(_ context.Context, request agent.AccountRequest, _ string) (agent.AccountRequest, error) {
			request.Subject = "fixture-subject"
			return request, nil
		},
		Journal:                chatModule,
		DormantChats:           chatModule,
		Wakers:                 wakers,
		Profiles:               profiles,
		OnboardingTransactions: transactions,
		OnboardingCommands:     controllers.NewAgentCommandController(database.DB),
		Projects:               projects,
		Skills:                 selectedOptions.skills,
		Plugins:                selectedOptions.plugins,
		RuntimeEnvironments:    runtimeEnvironments,
		SkillDataDirectory:     selectedOptions.skillDataDirectory,
		StorageDirectory:       logDirectory,
	})
	if err != nil {
		t.Fatalf("new Execution Core: %v", err)
	}
	if err := executionCore.Open(context.Background()); err != nil {
		t.Fatalf("open Execution Core: %v", err)
	}
	t.Cleanup(func() {
		executionCore.Close()
		if err := threads.Close(context.Background()); err != nil {
			t.Error(err)
		}
		if err := provider.Close(context.Background()); err != nil {
			t.Error(err)
		}
		chatModule.Close()
		store.Close()
	})
	return messageTestService{
		db: database.DB, store: store, trace: trace, execution: executionCore,
		chats:          chatModule,
		profiles:       profiles,
		projects:       projects,
		projectSources: projectSources,
		wakers:         wakers,
	}
}

type readyRuntimeEnvironmentReader struct{}

func (readyRuntimeEnvironmentReader) Get(
	context.Context,
	string,
) (models.RuntimeEnvironment, error) {
	return models.RuntimeEnvironment{
		RuntimeID:    "codex",
		Enabled:      true,
		Binary:       "codex",
		DefaultModel: "default",
		Detection: agent.DetectionResult{
			Runtime: agent.RuntimeSummary{
				ID:            "codex",
				BaseRuntimeID: agent.RuntimeIDCodex,
			},
			State:          agent.DetectionStateReady,
			ResolvedBinary: "codex",
			Capabilities: agent.CapabilitySet{
				agent.CapabilityMCPStreamableHTTP: true,
				agent.CapabilitySkillDirectory:    true,
			},
			Models: []agent.ModelOption{
				readyTestModel("default"),
				readyTestModel("gpt-5"),
				readyTestModel("gpt-5.1"),
			},
		},
	}, nil
}

func readyTestModel(id string) agent.ModelOption {
	return agent.ModelOption{
		ID:   id,
		Name: id,
		PermissionLevels: []agent.PermissionLevel{
			agent.PermissionLevelDefault,
			agent.PermissionLevelAuto,
			agent.PermissionLevelFullAccess,
		},
	}
}

type messageTestOptions struct {
	// events 提供测试中同一执行的真实、有界观察。
	events *events.Hub
	// agent 提供真实执行能力授权和系统技能交付。
	agent *capability.Registry
	// agentBinary 是初始化发布的测试 CLI 原件。
	agentBinary string
	// rejectLaunch 模拟接纳前原生执行器不可用。
	rejectLaunch bool
	// plugins 提供安装快照的只读端口。
	plugins controllers.PluginController
	// skills 提供伙伴已启用技能的只读快照。
	skills controllers.SkillController
	// skillDataDirectory 是断言权威技能版本绝对路径时使用的数据目录。
	skillDataDirectory string
	// runtimeEnvironments 提供权限目录差异测试使用的 Runtime 快照。
	runtimeEnvironments runtimeEnvironmentReader
}

func TestIntegrationAutomaticTaskExecutionProvenanceSurvivesJournalReplay(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	ctx := context.Background()
	intent := WorkIntent{AutomaticRunID: "original-automatic-run", ClientRequestID: "automatic-provenance", ExecutionID: util.New(), Chat: ChatTarget{Create: &CreateChatSpec{WakerID: "waker-1", WorkingDirectory: t.TempDir(), HiddenFromWakerHistory: true}}, Input: WorkInput{Actor: constants.AutomaticTaskActor, Content: "整理正文"}, Options: WorkOptions{RuntimeID: agent.RuntimeIDCodex, PermissionLevel: agent.PermissionLevelAuto}, Admission: constants.ExecutionAdmissionCommitBeforeDispatch}
	accepted, err := manager.execution.Start(ctx, intent)
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
	initial, err := manager.chats.(chatservice.Module).ReadInitialExecution(ctx, accepted.Chat.ID)
	if err != nil || initial.InitialExecution.AutomaticRunID != intent.AutomaticRunID {
		t.Fatal("journal lost trusted automatic origin", initial, err)
	}
	replay, err := manager.execution.Start(ctx, intent)
	if err != nil || replay.Execution.AutomaticRunID != intent.AutomaticRunID {
		t.Fatal(replay, err)
	}
	changed := intent
	changed.AutomaticRunID = "another-run"
	if _, err = manager.execution.Start(ctx, changed); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatal("same execution changed its automatic origin", err)
	}
	continued, err := manager.sendTestMessage(ctx, testMessageInput{ChatID: accepted.Chat.ID, Message: userMessage{Text: "用户后续操作"}, Runtime: runtimeSelection{RuntimeID: agent.RuntimeIDCodex}})
	if err != nil {
		t.Fatal(err)
	}
	if continued.Execution.AutomaticRunID != "" {
		t.Fatal("manual continuation inherited API caller", continued.Execution)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
}

func TestIMReplyLinkSurvivesAdmissionAndJournalReplay(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	ctx := t.Context()
	intent := WorkIntent{
		ClientRequestID: "im-link-origin",
		ExecutionID:     util.New(),
		Chat:            ChatTarget{Create: &CreateChatSpec{WakerID: "waker-1", WorkingDirectory: t.TempDir()}},
		Input:           WorkInput{Actor: "user", Content: "Prepare the report", IMReplyLinkID: "original-im-link"},
		Options:         WorkOptions{RuntimeID: agent.RuntimeIDCodex, PermissionLevel: agent.PermissionLevelAuto},
		Admission:       constants.ExecutionAdmissionCommitBeforeDispatch,
	}
	blocked := intent
	blocked.AdmissionBoundary = func(context.Context, func(context.Context) error) error {
		return status_error.IMChatNotAuthorized
	}
	if _, err := manager.execution.Start(ctx, blocked); !errors.Is(err, status_error.IMChatNotAuthorized) {
		t.Fatalf("revoked work was admitted: %v", err)
	}
	accepted, err := manager.execution.Start(ctx, intent)
	if err != nil || accepted.Execution.IMReplyLinkID != intent.Input.IMReplyLinkID {
		t.Fatalf("accepted execution lost original link: %+v, %v", accepted.Execution, err)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
	chats := manager.chats.(chatservice.Module)
	stored, err := chats.ReadExecution(ctx, accepted.Chat.ID, accepted.Execution.ID)
	if err != nil || stored.IMReplyLinkID != intent.Input.IMReplyLinkID {
		t.Fatalf("journal lost original link: %+v, %v", stored, err)
	}
	changed := intent
	changed.Input.IMReplyLinkID = "another-im-link"
	if _, err := manager.execution.Start(ctx, changed); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("replay changed the reply destination: %v", err)
	}
	continued, err := manager.sendTestMessage(ctx, testMessageInput{ChatID: accepted.Chat.ID, Message: userMessage{Text: "Continue on the desktop"}, Runtime: runtimeSelection{RuntimeID: agent.RuntimeIDCodex}})
	if err != nil || continued.Execution.IMReplyLinkID != "" {
		t.Fatalf("desktop continuation gained an IM destination: %+v, %v", continued.Execution, err)
	}
	waitForChatTerminal(t, manager, accepted.Chat.ID)
}

// nativeFixtureEnvironmentReader replaces only the external process; model and permission
// snapshots are still supplied by the test exercising product validation.
type nativeFixtureEnvironmentReader struct {
	// source is the runtime environment used by the business path.
	source runtimeEnvironmentReader
}

func fixtureCodexSummary() agent.RuntimeSummary {
	return agent.RuntimeSummary{ID: agent.RuntimeIDCodex, BaseRuntimeID: agent.RuntimeIDCodex, InstructionFileName: "AGENTS.md", SkillDirectoryName: ".agents"}
}

func (reader nativeFixtureEnvironmentReader) Get(ctx context.Context, id string) (models.RuntimeEnvironment, error) {
	entry, err := reader.source.Get(ctx, id)
	if err != nil {
		return entry, err
	}
	binary, err := os.Executable()
	if err != nil {
		return entry, err
	}
	entry.Binary, entry.Detection.ResolvedBinary = binary, binary
	entry.PrefixArgs = []string{"-test.run=^TestNativeExecutionCodexChild$", "--"}
	if entry.BaseRuntimeID == "" {
		entry.BaseRuntimeID = entry.Detection.Runtime.BaseRuntimeID
	}
	if entry.BaseRuntimeID == agent.RuntimeIDCodex {
		entry.Detection.Runtime = fixtureCodexSummary()
	}
	return entry, nil
}

func (s messageTestService) nativeCalls(t *testing.T, method string) []json.RawMessage {
	t.Helper()
	data, err := os.ReadFile(s.trace)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var calls []json.RawMessage
	for _, line := range strings.Split(string(data), "\n") {
		var request struct {
			// Method is the app-server method name.
			Method string `json:"method"`
			// Params is the app-server request payload.
			Params json.RawMessage `json:"params"`
		}
		if json.Unmarshal([]byte(line), &request) == nil && request.Method == method {
			calls = append(calls, request.Params)
		}
	}
	return calls
}

// recordedRun 保存定向准备测试实际消费的执行输入。
type recordedRun struct {
	// Runtime 是调用方已经选定的执行配置。
	Runtime runtimeSelection
	// Detection 是本次原生能力快照。
	Detection agent.DetectionResult
	// Workspace 是当前已授权工作范围。
	Workspace agent.Workspace
	// Instructions 是稳定宿主指令。
	Instructions []agent.Instruction
	// Skills 是当前启用的技能声明。
	Skills []agent.Skill
	// Connectors 是不含秘密的 MCP 声明。
	Connectors []agent.ConnectorDeclaration
	// Message 是本轮业务输入。
	Message agent.Message
	// CLIContextFile 是宿主供原生进程读取的能力连接路径。
	CLIContextFile string
	// ContextInstructions 是本轮明确上下文。
	ContextInstructions []agent.Instruction
	// SelectedSkills 是用户明确引用的技能名称。
	SelectedSkills []string
	// ReadOnly 表示本次执行要求只读范围。
	ReadOnly bool
}

func (r recordedRun) thread() agent.ThreadRequest {
	thread := nativeThreadRequest("chat", r.Workspace, r.Instructions, pendingMessage{runtime: r.Runtime}, models.RuntimeEnvironment{Detection: r.Detection}, agent.ResourceSelection{}, "")
	thread.Connection.Launch.BotCLIContextFile = r.CLIContextFile
	return thread
}
func (r recordedRun) prompt() string {
	facts := nativeTurnFacts(r.Message, r.ContextInstructions, r.SelectedSkills)
	if len(facts) == 0 {
		return r.Message.Text
	}
	encoded, _ := json.Marshal(facts)
	return r.Message.Text + "\n" + string(encoded)
}
func (r recordedRun) turnRequest(id string, detection agent.DetectionResult) (agent.TurnRequest, error) {
	return nativeTurnInput(id, r.Message, r.ContextInstructions, r.SelectedSkills, detection)
}

// prepareTools 捕获真实装配结果，供测试分别检查会话指令、工具目录和本轮事实。
func (r *recordedRun) prepareTools(ctx context.Context, m *service, chat models.Chat, id string, request pendingMessage, paths []string) (preparedAgentConnection, error) {
	tools := agentTurn{workspace: r.Workspace, skills: r.Skills, instructions: r.Instructions, connectors: r.Connectors, contextInstructions: r.ContextInstructions, referencedFiles: paths}
	grant, err := m.prepareAgent(ctx, ctx, models.RuntimeEnvironment{Detection: r.Detection}, chat, id, request, &tools)
	r.Skills, r.Instructions, r.Connectors, r.ContextInstructions = tools.skills, tools.instructions, tools.connectors, tools.contextInstructions
	return grant, err
}

func (r *recordedRun) prepare(m *service, chat models.Chat, id string, capabilities []ToolCapability, domains *[]string, paths []string) (func(), func(), error) {
	r.Runtime.WorkspaceReadOnly = r.ReadOnly
	grant, err := r.prepareTools(context.Background(), m, chat, id, pendingMessage{runtime: r.Runtime, toolCapabilities: capabilities, allowedAgentDomains: domains}, paths)
	r.CLIContextFile = grant.cliContextFile
	return grant.activate, grant.finish, err
}
func recordBusinessInputs(m *service, state messageChat, request pendingMessage, files *preparedMessageFiles, skills []models.SkillWithState, connectors []models.MCPConnector, environment models.RuntimeEnvironment) recordedRun {
	instructions, contextInstructions := nativeInstructionInputs(request, files)
	r := recordedRun{Runtime: request.runtime, Detection: environment.Detection, Workspace: nativeWorkspace(state, request, files), Instructions: instructions, Skills: m.nativeSkills(skills), Connectors: runtimeConnectorDeclarations(connectors), Message: nativeMessage(request, files), ContextInstructions: contextInstructions, SelectedSkills: selectedSkillNames(request, skills)}
	return r
}

func TestNativeContinuationKeepsLastEffectiveSelection(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	first, err := manager.sendTestMessage(t.Context(), testMessageInput{NewChat: &testChatInput{WakerID: "waker-1"}, Message: userMessage{Text: "first"}, Runtime: runtimeSelection{RuntimeID: "codex", Model: "gpt-5"}})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	second, err := manager.sendTestMessage(t.Context(), testMessageInput{ChatID: first.Chat.ID, Message: userMessage{Text: "second"}, Runtime: runtimeSelection{RuntimeID: "codex"}})
	if err != nil {
		t.Fatal(err)
	}
	if second.Execution.Model != "gpt-5" {
		t.Fatalf("continuation model = %q, want last effective gpt-5", second.Execution.Model)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
}

// TestNativeSystemUsesOnlyMatchingAccountDefaults 验证原生派发只采用当前账号适用的环境模型默认值。
func TestNativeSystemUsesOnlyMatchingAccountDefaults(t *testing.T) {
	for _, selection := range []struct {
		// defaultAccount 是环境默认模型所属的账号。
		defaultAccount string
		// expectedModel 是显式 system 本次应使用的模型，空值保留原生默认。
		expectedModel string
	}{
		{defaultAccount: constants.AiAccountSystemID, expectedModel: "gpt-5"},
		{defaultAccount: "managed-default", expectedModel: ""},
	} {
		t.Run(selection.defaultAccount, func(t *testing.T) {
			manager := newMessageTestService(t, t.TempDir())
			core := manager.execution.(*service)
			environment, err := core.runtimeEnvironments.Get(t.Context(), "codex")
			if err != nil {
				t.Fatal(err)
			}
			environment.DefaultAccountID, environment.DefaultModel = selection.defaultAccount, "gpt-5"
			core.runtimeEnvironments = configurationEnvironmentReader{environment: environment}
			accepted, err := manager.sendTestMessage(t.Context(), testMessageInput{NewChat: &testChatInput{WakerID: "waker-1"}, Message: userMessage{Text: "system selection"}, Runtime: runtimeSelection{RuntimeID: "codex", AccountID: constants.AiAccountSystemID}})
			if err != nil {
				t.Fatal(err)
			}
			if accepted.Execution.Model != selection.expectedModel {
				t.Fatalf("system model=%q, want %q", accepted.Execution.Model, selection.expectedModel)
			}
			waitForChatTerminal(t, manager, accepted.Chat.ID)
		})
	}
}

func TestNativeResolvedEmptySelectionSurvivesDefaultsAndContinuation(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	core := manager.execution.(*service)
	environment, err := core.runtimeEnvironments.Get(t.Context(), "codex")
	if err != nil {
		t.Fatal(err)
	}
	environment.DefaultModel = "gpt-5"
	core.runtimeEnvironments = configurationEnvironmentReader{environment: environment}
	first, err := core.Start(t.Context(), WorkIntent{ClientRequestID: "frozen-empty-native", Chat: ChatTarget{Create: &CreateChatSpec{WakerID: "waker-1"}}, Input: WorkInput{Actor: "user", Content: "native defaults"}, Options: WorkOptions{RuntimeID: "codex", ConfigurationResolved: true, PermissionLevel: constants.PermissionLevelAuto}})
	if err != nil {
		t.Fatal(err)
	}
	if first.Execution.Model != "" {
		t.Fatalf("frozen native default became %q", first.Execution.Model)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	second, err := manager.sendTestMessage(t.Context(), testMessageInput{ChatID: first.Chat.ID, Message: userMessage{Text: "continue native defaults"}, Runtime: runtimeSelection{RuntimeID: "codex"}})
	if err != nil {
		t.Fatal(err)
	}
	if second.Execution.Model != "" {
		t.Fatalf("continuation replaced known empty native default with %q", second.Execution.Model)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
}

func TestNativeTwoTurnsUsePublishedSystemSkill(t *testing.T) {
	root := t.TempDir()
	binary := filepath.Join(t.TempDir(), "botcli")
	if err := os.WriteFile(binary, []byte("fixture CLI publication"), 0700); err != nil {
		t.Fatal(err)
	}
	registry := capability.New(nil)
	t.Cleanup(registry.Close)
	manager := newMessageTestService(t, t.TempDir(), messageTestOptions{agent: registry, agentBinary: binary, skillDataDirectory: root})
	core := manager.execution.(*service)
	if err := os.Remove(binary); err != nil {
		t.Fatal(err)
	}
	publishedParent := filepath.Dir(core.systemSkillDirectory)
	before, err := os.Stat(publishedParent)
	if err != nil {
		t.Fatal(err)
	}
	first, err := manager.sendTestMessage(t.Context(), testMessageInput{NewChat: &testChatInput{WakerID: "waker-1"}, Message: userMessage{Text: "first published skill"}, Runtime: runtimeSelection{RuntimeID: "codex"}})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	second, err := manager.sendTestMessage(t.Context(), testMessageInput{ChatID: first.Chat.ID, Message: userMessage{Text: "second published skill"}, Runtime: runtimeSelection{RuntimeID: "codex"}})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, second.Chat.ID)
	after, err := os.Stat(publishedParent)
	if err != nil {
		t.Fatal(err)
	}
	if !before.ModTime().Equal(after.ModTime()) {
		t.Fatal("turn preparation republished or staged system assets")
	}
	if len(manager.nativeCalls(t, "thread/start")) != 1 || len(manager.nativeCalls(t, "turn/start")) != 2 {
		t.Fatal("two system-skill turns did not reuse the native session")
	}
}
