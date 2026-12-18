package execution

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func TestWorktreeChangeRejectsSharedActiveChat(t *testing.T) {
	repository, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := &service{}
	release := reserveAgentTestExecution(t, manager, "other-chat", "execution")
	if err := manager.executions.registerExecutionWorktree(t.Context(), "other-chat", "execution", []string{t.TempDir(), repository}); err != nil {
		t.Fatal(err)
	}

	err = manager.WithIdleWorktreeChange(t.Context(), repository, func() error {
		t.Fatal("branch was switched while another Chat occupied the repository")
		return nil
	})
	if err != status_error.ChatHasActiveExecution {
		t.Fatal(err)
	}

	release()
	changed := false
	err = manager.WithIdleWorktreeChange(t.Context(), repository, func() error {
		changed = true
		return nil
	})
	if err != nil || !changed {
		t.Fatalf("idle worktree was blocked: %v", err)
	}
}

func TestWorktreeChangeOnlyDelaysIntersectingAdmissions(t *testing.T) {
	manager := &service{}
	releaseFirst := reserveAgentTestExecution(t, manager, "disjoint", "first")
	defer releaseFirst()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	repository := t.TempDir()
	entered, finish := make(chan struct{}), make(chan struct{})
	changeDone := make(chan error, 1)
	go func() {
		changeDone <- manager.WithIdleWorktreeChange(ctx, repository, func() error {
			close(entered)
			select {
			case <-finish:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		})
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("仓库切换未开始")
	}
	if err := manager.executions.registerExecutionWorktree(ctx, "disjoint", "first", []string{t.TempDir()}); err != nil {
		t.Fatalf("不相交的执行被 Git 等待阻塞: %v", err)
	}
	if _, err := manager.executions.reserve(t.Context(), "shared", "second", "submission"); err != nil {
		t.Fatal(err)
	}
	defer manager.executions.release("shared", "second")
	sharedRoots := []string{t.TempDir(), repository}
	wait, stopWait := context.WithTimeout(ctx, 10*time.Millisecond)
	defer stopWait()
	if err := manager.executions.registerExecutionWorktree(wait, "shared", "second", sharedRoots); err != status_error.OperationCanceled {
		t.Fatalf("相交范围的等待应可取消: %v", err)
	}
	close(finish)
	if err := <-changeDone; err != nil {
		t.Fatal(err)
	}
	if err := manager.executions.registerExecutionWorktree(ctx, "shared", "second", sharedRoots); err != nil {
		t.Fatalf("Git 释放后原范围未能接纳: %v", err)
	}
}

func TestWorktreeChangeRechecksFrozenProjectRootOnFirstSend(t *testing.T) {
	manager := &service{}
	release := reserveAgentTestExecution(t, manager, "chat", "execution")
	defer release()
	repository, err := resolveWorkingDirectory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cwd, err := resolveWorkingDirectory(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(repository.Path, "source")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	state := messageChat{isNew: true, workspaceDirectory: cwd.Path,
		chat: models.Chat{AdditionalWorkingDirectories: []string{source}}}
	err = manager.WithIdleWorktreeChange(t.Context(), repository.Path, func() error {
		if err := os.Remove(source); err != nil {
			return err
		}
		return os.Symlink(t.TempDir(), source)
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := manager.executions.registerExecutionWorktree(t.Context(), "chat", "execution", []string{cwd.Path, source}); err != nil {
		t.Fatal(err)
	}
	if _, err := availableMessageWorkspace(state, nil); err != status_error.ProjectSourceUnavailable {
		t.Fatalf("切换后不能把替换的项目目录授予首轮: %v", err)
	}
}
