package execution

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
)

// WithIdleWorktreeChange 独占已规范化的仓库范围，Git 操作在登记锁外运行。
func (m *service) WithIdleWorktreeChange(ctx context.Context, repository string, change func() error) error {
	if ctx.Err() != nil {
		return status_error.OperationCanceled
	}
	release, err := m.executions.beginWorktreeChange(repository)
	if err != nil {
		return err
	}
	defer release()
	return change()
}

// beginWorktreeChange 与执行目录登记共用同一短临界区，只排斥相交范围。
func (r *executionRegistry) beginWorktreeChange(repository string) (func(), error) {
	r.mutex.Lock()
	defer r.mutex.Unlock()
	for _, settlements := range r.settling {
		for _, execution := range settlements {
			if worktreeIntersects(repository, execution.worktreeRoots) {
				return nil, status_error.ChatHasActiveExecution
			}
		}
	}
	if r.pendingWorktreeChange([]string{repository}) != nil {
		return nil, status_error.WorkspaceResourceConflict
	}
	done := make(chan struct{})
	r.worktreeChanges[repository] = done
	return func() {
		r.mutex.Lock()
		defer r.mutex.Unlock()
		delete(r.worktreeChanges, repository)
		close(done)
	}, nil
}

// registerExecutionWorktree 在准备访问真实工作区前绑定目录，只等待相交的 Git 操作。
func (r *executionRegistry) registerExecutionWorktree(ctx context.Context, chatID, executionID string, roots []string) error {
	for ctx.Err() == nil {
		r.mutex.Lock()
		settlement := r.settling[chatID][executionID]
		if settlement == nil {
			r.mutex.Unlock()
			return status_error.OperationCanceled
		}
		done := r.pendingWorktreeChange(roots)
		if done == nil {
			settlement.worktreeRoots = roots
			r.mutex.Unlock()
			return nil
		}
		r.mutex.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
		}
	}
	return status_error.OperationCanceled
}

// pendingWorktreeChange 必须在登记锁内调用，返回任一相交切换的结束信号。
func (r *executionRegistry) pendingWorktreeChange(roots []string) <-chan struct{} {
	for repository, done := range r.worktreeChanges {
		if worktreeIntersects(repository, roots) {
			return done
		}
	}
	return nil
}

// worktreeIntersects 只比较调用前已经核验的真实路径，锁内不访问文件系统。
func worktreeIntersects(repository string, roots []string) bool {
	for _, root := range roots {
		if pathWithinRoot(root, repository) || pathWithinRoot(repository, root) {
			return true
		}
	}
	return false
}
