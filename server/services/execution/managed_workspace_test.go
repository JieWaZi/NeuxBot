package execution

import (
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"

	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func TestSameWakerChatsShareCWDWithoutPerExecutionDirectories(t *testing.T) {
	manager := newMessageTestService(t, t.TempDir())
	ctx := context.Background()
	input := testMessageInput{ClientRequestID: "managed-first", NewChat: &testChatInput{WakerID: "waker-1"}, Message: userMessage{Text: "使用会话临时目录"}, Runtime: runtimeSelection{RuntimeID: agentapi.RuntimeIDCodex}}
	first, err := manager.sendTestMessage(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	if first.Chat.WorkspaceDirectory == "" || len(first.Chat.AdditionalWorkingDirectories) != 1 || first.Chat.AdditionalWorkingDirectories[0] != first.Chat.WorkspaceDirectory {
		t.Fatalf("missing managed scope: %+v", first.Chat)
	}
	if stat, err := os.Stat(first.Chat.WorkspaceDirectory); err != nil || !stat.IsDir() {
		t.Fatalf("workspace was not created: %v", err)
	}
	second, err := manager.sendTestMessage(ctx, testMessageInput{ClientRequestID: "managed-second", NewChat: &testChatInput{WakerID: "waker-1"}, Message: userMessage{Text: "另一段会话"}, Runtime: input.Runtime})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, second.Chat.ID)
	if filepath.Clean(second.Chat.WorkspaceDirectory) != filepath.Clean(first.Chat.WorkspaceDirectory) {
		t.Fatal("same partner chats used different cwd")
	}
	for _, name := range []string{"outputs", "tmp"} {
		if _, err := os.Stat(filepath.Join(first.Chat.WorkspaceDirectory, name)); !os.IsNotExist(err) {
			t.Fatalf("shared space created imposed directory %s: %v", name, err)
		}
	}
	if first.Execution.ID == second.Execution.ID {
		t.Fatal("different messages reused execution identity")
	}
	_, err = manager.sendTestMessage(ctx, testMessageInput{ChatID: first.Chat.ID, Message: userMessage{Text: "继续使用原目录"}, Runtime: input.Runtime})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, first.Chat.ID)
	if calls := manager.nativeCalls(t, "turn/start"); len(calls) != 3 || !strings.Contains(string(calls[2]), first.Chat.WorkspaceDirectory) {
		t.Fatalf("continuation changed managed cwd: %s", calls)
	}
}

func TestHostDirectoriesFreezeRealPathsAndPreserveBusinessScope(t *testing.T) {
	for _, projectScope := range []bool{false, true} {
		t.Run(map[bool]string{false: "directory", true: "project"}[projectScope], func(t *testing.T) {
			ctx := context.Background()
			manager := newMessageTestService(t, t.TempDir())
			business := filepath.Join(t.TempDir(), "shared")
			internal := filepath.Join(t.TempDir(), "shared")
			for _, directory := range []string{business, internal} {
				if err := os.Mkdir(directory, 0o700); err != nil {
					t.Fatal(err)
				}
			}
			var err error
			business, err = filepath.EvalSymlinks(business)
			if err != nil {
				t.Fatal(err)
			}
			internal, err = filepath.EvalSymlinks(internal)
			if err != nil {
				t.Fatal(err)
			}
			alias := filepath.Join(t.TempDir(), "internal-link")
			if err := os.Symlink(internal, alias); err != nil {
				t.Fatal(err)
			}
			create := &CreateChatSpec{WakerID: "waker-1", WorkingDirectory: business, AdditionalWorkingDirectories: []string{internal, alias, business}}
			if projectScope {
				source, err := resolveWorkingDirectory(business)
				if err != nil {
					t.Fatal(err)
				}
				if err := manager.projectSources.Ensure(ctx, source); err != nil {
					t.Fatal(err)
				}
				project := models.Project{ID: util.New(), Name: "业务项目"}
				if err := manager.projects.Create(ctx, project); err != nil {
					t.Fatal(err)
				}
				if err := manager.projects.ReplaceDirectories(ctx, project.ID, []models.ProjectDirectory{{Source: source, IsDefault: true}}); err != nil {
					t.Fatal(err)
				}
				create.ProjectID, create.WorkingDirectory = project.ID, ""
			}
			intent := WorkIntent{ClientRequestID: "host-scope", Chat: ChatTarget{Create: create}, Input: WorkInput{Actor: "user", Content: "处理业务资料"}, Options: WorkOptions{RuntimeID: agentapi.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto}, Admission: constants.ExecutionAdmissionCommitBeforeDispatch}
			accepted, err := manager.execution.Start(ctx, intent)
			if err != nil {
				t.Fatal(err)
			}
			waitForChatTerminal(t, manager, accepted.Chat.ID)
			want := []string{business, internal}
			if !slices.Equal(accepted.Chat.AdditionalWorkingDirectories, want) || accepted.Chat.ProjectID != create.ProjectID {
				t.Fatalf("host scope lost business identity or duplicated real paths: %+v", accepted.Chat)
			}
			native := manager.nativeCalls(t, "turn/start")
			if len(native) != 1 || !strings.Contains(string(native[0]), accepted.Chat.WorkspaceDirectory) {
				t.Fatalf("missing actual native working directory: %s", native)
			}
			for _, authorized := range want {
				if !strings.Contains(string(native[0]), authorized) {
					t.Fatalf("missing native writable root %q in %s", authorized, native[0])
				}
			}
			if _, err := manager.execution.Start(ctx, intent); err != nil {
				t.Fatalf("same host scope could not replay: %v", err)
			}
			changed := *create
			changed.AdditionalWorkingDirectories = []string{t.TempDir()}
			intent.Chat.Create = &changed
			if _, err := manager.execution.Start(ctx, intent); !errors.Is(err, status_error.CreateRequestConflict) {
				t.Fatalf("changed host scope reused a committed request: %v", err)
			}
			if _, err := manager.execution.Start(ctx, WorkIntent{Chat: ChatTarget{ChatID: accepted.Chat.ID}, Input: WorkInput{Actor: "user", Content: "继续"}, Options: intent.Options, Admission: intent.Admission}); err != nil {
				t.Fatal(err)
			}
			waitForChatTerminal(t, manager, accepted.Chat.ID)
			if len(manager.nativeCalls(t, "turn/start")) != 2 {
				t.Fatal("continuation did not preserve the frozen host scope")
			}
			if err := os.Remove(internal); err != nil {
				t.Fatal(err)
			}
			if _, err := manager.execution.Start(ctx, WorkIntent{Chat: ChatTarget{ChatID: accepted.Chat.ID}, Input: WorkInput{Actor: "user", Content: "不需要离线项目的追问"}, Options: intent.Options, Admission: intent.Admission}); err != nil {
				t.Fatalf("offline additional project blocked an unrelated continuation: %v", err)
			}
			waitForChatTerminal(t, manager, accepted.Chat.ID)
			calls := manager.nativeCalls(t, "turn/start")
			if len(calls) != 3 || strings.Contains(string(calls[2]), internal) {
				t.Fatalf("offline root remained in the effective native scope: %s", calls)
			}
			summary, err := manager.chats.GetChatSummary(ctx, accepted.Chat.ID)
			if err != nil || !slices.Equal(summary.Chat.AdditionalWorkingDirectories, want) {
				t.Fatalf("effective subset rewrote the durable authorization: %+v %v", summary, err)
			}
			reference := WorkInput{Actor: "user", Content: "读取离线文件", CodeReferences: []CodeReferenceInput{{Path: filepath.Join(internal, "notes.md")}}}
			if _, err := manager.execution.Start(ctx, WorkIntent{Chat: ChatTarget{ChatID: accepted.Chat.ID}, Input: reference, Options: intent.Options, Admission: intent.Admission}); !errors.Is(err, status_error.ProjectSourceUnavailable) {
				t.Fatalf("explicit offline reference did not report unavailable source: %v", err)
			}
			outside := t.TempDir()
			if err := os.Symlink(outside, internal); err != nil {
				t.Fatal(err)
			}
			if _, err := manager.execution.Start(ctx, WorkIntent{Chat: ChatTarget{ChatID: accepted.Chat.ID}, Input: WorkInput{Actor: "user", Content: "继续讨论原问题"}, Options: intent.Options, Admission: intent.Admission}); err != nil {
				t.Fatalf("repointed optional root blocked unrelated text: %v", err)
			}
			waitForChatTerminal(t, manager, accepted.Chat.ID)
			calls = manager.nativeCalls(t, "turn/start")
			if len(calls) != 4 || strings.Contains(string(calls[3]), outside) || strings.Contains(string(calls[3]), internal) {
				t.Fatalf("repointed symlink expanded native authorization: %s", calls)
			}
			if _, err := manager.execution.Start(ctx, WorkIntent{Chat: ChatTarget{ChatID: accepted.Chat.ID}, Input: reference, Options: intent.Options, Admission: intent.Admission}); !errors.Is(err, status_error.ProjectSourceUnavailable) {
				t.Fatalf("repointed source was implicitly reauthorized: %v", err)
			}
		})
	}
}

func TestExternalJSONCannotGrantAdditionalChatDirectories(t *testing.T) {
	var create CreateChatSpec
	if err := json.Unmarshal([]byte(`{"WakerID":"waker-1","AdditionalWorkingDirectories":["/unapproved"],"ExecutionWorkspaceDirectory":"/unapproved"}`), &create); err != nil {
		t.Fatal(err)
	}
	if len(create.AdditionalWorkingDirectories) != 0 || create.ExecutionWorkspaceDirectory != "" {
		t.Fatal("external JSON expanded the host-only workspace scope")
	}
}

// TestCLIChatFirstSendRollback 验证原生会话首发互斥，准备失败后释放请求并回收空目录。
func TestCLIChatFirstSendRollback(t *testing.T) {
	ctx := t.Context()
	manager := newMessageTestService(t, t.TempDir(), messageTestOptions{rejectLaunch: true})
	intent := WorkIntent{
		ClientRequestID: "cli-first",
		Chat:            ChatTarget{Create: &CreateChatSpec{ChatMode: constants.ChatModeCLI}},
		Input:           WorkInput{Actor: "user", Content: "hello"},
		Options:         WorkOptions{EntryPoint: WorkbenchEntryPoint, RuntimeID: agentapi.RuntimeIDCodex, Model: "fixture-model", PermissionLevel: constants.PermissionLevelAuto},
	}
	id := FirstSendChatID(requestidempotency.Identity{ID: intent.ClientRequestID}, constants.ChatModeCLI, "")
	root, err := manager.execution.(*service).storage.ChatRoot(id)
	if err != nil {
		t.Fatal(err)
	}
	assertRollback := func() {
		t.Helper()
		if _, err := os.Stat(root); !os.IsNotExist(err) {
			t.Fatalf("failed first send left a private workspace: %v", err)
		}
	}
	outside := filepath.Join(t.TempDir(), "outside.go")
	if err := os.WriteFile(outside, []byte("package outside"), 0600); err != nil {
		t.Fatal(err)
	}
	invalid := intent
	invalid.Input.CodeReferences = []CodeReferenceInput{{Path: outside}}
	if _, err := manager.execution.Start(ctx, invalid); !errors.Is(err, status_error.BadRequest) {
		t.Fatalf("outside reference accepted: %v", err)
	}
	assertRollback()
	first := intent
	claimed := 0
	first.ClaimAttachments = func([]AttachmentInput) (func(bool), error) {
		// 首发资格已取得、权威记录尚未写入，第二次提交必须等待原请求完成。
		claimed++
		if _, err := manager.execution.Start(ctx, intent); !errors.Is(err, status_error.CreateRequestInProgress) {
			t.Fatalf("duplicate first send: %v", err)
		}
		return func(bool) {}, nil
	}
	for range 2 {
		if _, err := manager.execution.Start(ctx, first); !errors.Is(err, status_error.RuntimeUnavailable) {
			t.Fatalf("expected rejected native launch: %v", err)
		}
		assertRollback()
	}
	if claimed != 2 {
		t.Fatalf("first send did not release its reservation: %d attempts", claimed)
	}
}

// TestCLIChatProjectScope 验证原生会话无需伙伴，项目默认目录和附加根分别交给原生客户端。
func TestCLIChatProjectScope(t *testing.T) {
	for _, supported := range []bool{true, false} {
		t.Run(map[bool]string{true: "native", false: "private-links"}[supported], func(t *testing.T) {
			ctx := t.Context()
			env, err := (readyRuntimeEnvironmentReader{}).Get(ctx, agentapi.RuntimeIDCodex)
			if err != nil {
				t.Fatal(err)
			}
			env.Detection.Capabilities[agentapi.CapabilityAddDirectory] = supported
			manager := newMessageTestService(t, t.TempDir(), messageTestOptions{runtimeEnvironments: nativeFixtureEnvironment{entry: env}})
			if err := manager.wakers.Delete(ctx, "waker-1"); err != nil {
				t.Fatal(err)
			}
			project := models.Project{ID: util.New(), Name: "原生项目"}
			if err := manager.projects.Create(ctx, project); err != nil {
				t.Fatal(err)
			}
			var dirs []models.ProjectDirectory
			for i := 0; i < 2; i++ {
				root := filepath.Join(t.TempDir(), []string{"server", "web"}[i])
				if err := os.Mkdir(root, 0700); err != nil {
					t.Fatal(err)
				}
				source, err := resolveWorkingDirectory(root)
				if err != nil {
					t.Fatal(err)
				}
				if err := manager.projectSources.Ensure(ctx, source); err != nil {
					t.Fatal(err)
				}
				dirs = append(dirs, models.ProjectDirectory{Source: source, IsDefault: i == 1, LoadInstructions: true})
			}
			if err := manager.projects.ReplaceDirectories(ctx, project.ID, dirs); err != nil {
				t.Fatal(err)
			}
			cwd, extra := dirs[1].Source.Path, dirs[0].Source.Path
			if err := os.WriteFile(filepath.Join(cwd, "AGENTS.md"), []byte("host must not inject this"), 0600); err != nil {
				t.Fatal(err)
			}
			intent := WorkIntent{
				ClientRequestID: "cli-project",
				Chat:            ChatTarget{Create: &CreateChatSpec{ChatMode: constants.ChatModeCLI, ProjectID: project.ID}},
				Input:           WorkInput{Actor: "user", Content: "first-success"},
				Options:         WorkOptions{EntryPoint: WorkbenchEntryPoint, RuntimeID: agentapi.RuntimeIDCodex, Model: "fixture-model", PermissionLevel: constants.PermissionLevelAuto},
			}
			first, err := manager.execution.Start(ctx, intent)
			if err != nil {
				t.Fatal(err)
			}
			waitForChatTerminal(t, manager, first.Chat.ID)
			if first.Chat.ChatMode != constants.ChatModeCLI || first.Chat.WakerID != "" || first.Chat.TeamID != "" || first.Chat.WorkspaceDirectory != cwd ||
				first.Chat.ProjectID != project.ID || !slices.Equal(first.Chat.AdditionalWorkingDirectories, []string{cwd, extra}) {
				t.Fatalf("wrong frozen CLI scope: %+v", first.Chat)
			}
			state := messageChat{chat: first.Chat, additionalDirectories: first.Chat.AdditionalWorkingDirectories}
			scope := nativeWorkspace(state, pendingMessage{}, &preparedMessageFiles{executionWorkspaceDirectory: cwd})
			thread, err := manager.execution.(*service).prepareNativeThread(ctx, state, pendingMessage{}, env, agentTurn{workspace: scope}, sessionResources{}, preparedAgentConnection{})
			if err != nil || len(thread.Connection.Launch.CodexConfig) != 0 || thread.Session.DeveloperInstructions != nil {
				t.Fatalf("CLI inherited host configuration: %+v %v", thread.Connection.Launch.CodexConfig, err)
			}
			var expected []string
			if supported {
				expected = []string{extra}
			}
			if scope.Managed || !slices.Equal(thread.Session.AdditionalDirectories, expected) {
				t.Fatalf("unexpected native additional directories: %+v", thread.Session.AdditionalDirectories)
			}
			if _, err := os.Stat(filepath.Join(cwd, "fixture-change.txt")); err != nil {
				t.Fatalf("CLI did not start in the selected directory: %v", err)
			}
			if replay, err := manager.execution.Start(ctx, intent); err != nil || replay.Execution.ID != first.Execution.ID || !replay.Replayed {
				t.Fatalf("first submission identity lost: %+v %v", replay, err)
			}
			if err := manager.projects.ReplaceDirectories(ctx, project.ID, []models.ProjectDirectory{{Source: dirs[0].Source, IsDefault: true}}); err != nil {
				t.Fatal(err)
			}
			next := WorkIntent{Chat: ChatTarget{ChatID: first.Chat.ID}, Input: WorkInput{Actor: "user", Content: "follow up", SubmissionID: "follow"}, Options: intent.Options}
			withBot := next
			withBot.Input.SkillIDs = []string{"forbidden"}
			if _, err := manager.execution.Start(ctx, withBot); !errors.Is(err, status_error.BadRequest) {
				t.Fatalf("CLI accepted partner skills: %v", err)
			}
			resumed, err := manager.execution.Start(ctx, next)
			if err != nil || resumed.Chat.WorkspaceDirectory != cwd {
				t.Fatalf("follow-up changed directory: %+v %v", resumed, err)
			}
			waitForChatTerminal(t, manager, first.Chat.ID)
			if replay, err := manager.execution.Start(ctx, next); err != nil || replay.Execution.ID != resumed.Execution.ID || !replay.Replayed {
				t.Fatalf("follow-up identity lost: %+v %v", replay, err)
			}
			calls := manager.nativeCalls(t, "turn/start")
			if len(calls) != 2 || len(manager.nativeCalls(t, "thread/start")) != 1 {
				t.Fatalf("unexpected native calls: %s", calls)
			}
			for _, call := range calls {
				if !strings.Contains(string(call), cwd) || !strings.Contains(string(call), extra) {
					t.Fatalf("native call omitted project roots: %s", call)
				}
			}
			if !supported {
				private, err := manager.execution.(*service).storage.CLIWorkspace(first.Chat.ID)
				if err != nil {
					t.Fatal(err)
				}
				link := filepath.Join(private, constants.ProjectEntriesDirectoryName, first.Chat.ID, "server")
				if target, err := filepath.EvalSymlinks(link); err != nil || target != extra || !strings.Contains(string(calls[0]), link) {
					t.Fatalf("missing private extra root: %s %v %s", target, err, calls[0])
				}
				// 原生历史保留上轮交付的绝对入口，附加根失效后必须撤销该链接。
				keep := filepath.Join(filepath.Dir(link), "keep.txt")
				if err := os.WriteFile(keep, []byte("keep"), 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(extra, extra+"-saved"); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(t.TempDir(), extra); err != nil {
					t.Fatal(err)
				}
				next.Input.SubmissionID = "redirected"
				if _, err := manager.execution.Start(ctx, next); err != nil {
					t.Fatal(err)
				}
				waitForChatTerminal(t, manager, first.Chat.ID)
				if _, err := os.Lstat(link); !os.IsNotExist(err) {
					t.Fatalf("stale private link retained: %v", err)
				}
				if content, err := os.ReadFile(keep); err != nil || string(content) != "keep" {
					t.Fatalf("unrelated file changed: %v", err)
				}
				if err := os.Remove(extra); err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(extra+"-saved", extra); err != nil {
					t.Fatal(err)
				}
			}
			wire, err := os.ReadFile(manager.trace)
			if err != nil || strings.Contains(string(wire), "host must not inject this") || strings.Contains(string(wire), "Workspace directories") || strings.Contains(string(wire), "bot_capabilities") {
				t.Fatalf("unexpected host instructions: %v %s", err, wire)
			}
			if err := manager.chats.DeleteChat(ctx, first.Chat.ID); err != nil {
				t.Fatal(err)
			}
			if entries, err := os.ReadDir(cwd); err != nil || len(entries) != 2 {
				t.Fatalf("host changed the user's working tree: %v %v", entries, err)
			}
			if entries, err := os.ReadDir(extra); err != nil || len(entries) != 0 {
				t.Fatalf("host changed the additional directory: %v %v", entries, err)
			}
		})
	}
}
