package workspace

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
)

// TestRevokeCLIProjectEntries 验证失效入口按冻结身份撤销，不移除有效入口或后来替换的文件。
func TestRevokeCLIProjectEntries(t *testing.T) {
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const chatID = "native"
	root := filepath.Join(base, chatID, constants.CLIWorkspaceDirectoryName)
	if err := EnsureCLIWorkspace(root, chatID); err != nil {
		t.Fatal(err)
	}
	links := []ProjectLink{{EntryName: "lost", SourcePath: filepath.Join(base, "source")}, {EntryName: "active", SourcePath: filepath.Join(base, "other")}}
	for _, link := range links {
		if err := os.Mkdir(link.SourcePath, 0700); err != nil {
			t.Fatal(err)
		}
	}
	entries, _, err := PrepareProjectEntries(root, chatID, links)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(links[0].SourcePath); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := RevokeCLIProjectEntries(root, chatID, links[:1]); err != nil {
			t.Fatal(err)
		}
	}
	if target, err := os.Readlink(filepath.Join(root, entries[1].Path)); err != nil || target != links[1].SourcePath {
		t.Fatalf("valid link changed: %q %v", target, err)
	}
	replacement := filepath.Join(root, entries[0].Path)
	if _, err := os.Lstat(replacement); !os.IsNotExist(err) {
		t.Fatalf("offline link retained: %v", err)
	}
	if err := os.WriteFile(replacement, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := RevokeCLIProjectEntries(root, chatID, links[:1]); err != status_error.ChatDirectoryOwnershipInvalid {
		t.Fatalf("replacement accepted: %v", err)
	}
	if data, err := os.ReadFile(replacement); err != nil || string(data) != "keep" {
		t.Fatalf("replacement changed: %v", err)
	}
}

func TestAgentWorkspaceKeepsProjectOriginalAndRejectsChatDeletion(t *testing.T) {
	project := t.TempDir()
	if err := os.WriteFile(filepath.Join(project, "AGENTS.md"), []byte("项目约束"), 0o600); err != nil {
		t.Fatalf("write project instruction: %v", err)
	}
	root := filepath.Join(t.TempDir(), "chat-1")
	if err := EnsureAgentWorkspace(root, "waker-1"); err != nil {
		t.Fatalf("EnsureAgentWorkspace() error = %v", err)
	}
	for _, name := range []string{"outputs", "tmp"} {
		if _, err := os.Stat(filepath.Join(root, name)); !os.IsNotExist(err) {
			t.Fatalf("imposed directory %s exists: %v", name, err)
		}
	}
	if _, err := os.Lstat(filepath.Join(root, "projects")); !os.IsNotExist(err) {
		t.Fatalf("created project alias: %v", err)
	}
	if err := ValidateAgentWorkspaceDeletion(root, "another-waker"); err == nil {
		t.Fatal("foreign partner deletion accepted shared partner directory")
	}
	if _, err := os.Stat(root); err != nil {
		t.Fatalf("shared partner directory was removed: %v", err)
	}
	if _, err := os.Stat(project); err != nil {
		t.Fatalf("real project was removed: %v", err)
	}
}

func TestThreadExecutionWorkspaceSharedByMultipleChats(t *testing.T) {
	root := filepath.Join(t.TempDir(), "thread-1")
	if err := EnsureThreadExecutionWorkspace(
		root,
		"thread-1",
		"lead-waker",
	); err != nil {
		t.Fatalf("EnsureThreadExecutionWorkspace() error = %v", err)
	}
	if err := EnsureThreadExecutionWorkspace(
		root,
		"thread-1",
		"lead-waker",
	); err != nil {
		t.Fatalf("EnsureThreadExecutionWorkspace() idempotent error = %v", err)
	}
	memberRoot := filepath.Join(root, "members", "member-waker")
	if err := EnsureThreadMemberExecutionWorkspace(
		memberRoot,
		"thread-1",
		"member-chat",
		"member-waker",
	); err != nil {
		t.Fatalf("EnsureThreadMemberExecutionWorkspace() error = %v", err)
	}
	if err := ValidateThreadMemberExecutionWorkspace(memberRoot, "thread-1", "member-chat", "member-waker"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"outputs", "tmp"} {
		if _, err := os.Stat(filepath.Join(memberRoot, name)); !os.IsNotExist(err) {
			t.Fatalf("member imposed directory %s exists: %v", name, err)
		}
	}
	owner, err := ReadExecutionWorkspaceOwner(root)
	if err != nil {
		t.Fatalf("ReadExecutionWorkspaceOwner() error = %v", err)
	}
	if owner.Kind != constants.ThreadExecutionWorkspaceOwnerKind || owner.ThreadID != "thread-1" {
		t.Fatalf("owner = %+v, want thread-1 marker", owner)
	}
	if err := ValidateThreadExecutionWorkspaceDeletion(root, "thread-1"); err != nil {
		t.Fatalf("ValidateThreadExecutionWorkspaceDeletion() error = %v", err)
	}
}
