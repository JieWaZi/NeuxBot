package workspace

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
)

// ProjectLink 保存真实项目来源及其独立展示标签，是否投射入口由原生目录能力决定。
type ProjectLink struct {
	// EntryName 是来源的稳定展示标签。
	EntryName string
	// SourcePath 是已授权的真实项目根目录。
	SourcePath string
}

// EnsureAgentWorkspace 创建或校验伙伴拥有的固定 cwd，不以 Chat 作为目录归属。
func EnsureAgentWorkspace(root, wakerID string) error {
	root = strings.TrimSpace(root)
	if root == "" || wakerID == "" {
		return status_error.ManagedWorkspaceError
	}
	if info, err := os.Lstat(root); err == nil && (info.Mode()&os.ModeSymlink != 0 || !info.IsDir()) {
		return status_error.ChatDirectoryOwnershipInvalid
	} else if err != nil && !os.IsNotExist(err) {
		return status_error.ManagedWorkspaceError
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return status_error.ManagedWorkspaceError
	}
	markerPath := filepath.Join(root, constants.ChatContextOwnerFileName)
	if content, err := os.ReadFile(markerPath); err == nil {
		var marker ownerMarker
		if json.Unmarshal(content, &marker) != nil ||
			marker.Kind != constants.AgentExecutionWorkspaceOwnerKind ||
			marker.WakerID != wakerID {
			return status_error.ChatDirectoryOwnershipInvalid
		}
	} else if !os.IsNotExist(err) {
		return status_error.ManagedWorkspaceError
	} else if err := writeJSON(
		markerPath,
		ownerMarker{
			Kind:    constants.AgentExecutionWorkspaceOwnerKind,
			WakerID: wakerID,
		},
		status_error.ManagedWorkspaceError,
	); err != nil {
		return err
	}
	return nil
}

// EnsureThreadMemberExecutionWorkspace 创建或校验团队成员独占的 Runtime cwd。
func EnsureThreadMemberExecutionWorkspace(
	root string,
	threadID string,
	chatID string,
	wakerID string,
) error {
	root = strings.TrimSpace(root)
	threadID = strings.TrimSpace(threadID)
	chatID = strings.TrimSpace(chatID)
	wakerID = strings.TrimSpace(wakerID)
	if root == "" || threadID == "" || chatID == "" || wakerID == "" {
		return status_error.ManagedWorkspaceError
	}
	if info, err := os.Lstat(root); err == nil && (info.Mode()&os.ModeSymlink != 0 || !info.IsDir()) {
		return status_error.ChatDirectoryOwnershipInvalid
	} else if err != nil && !os.IsNotExist(err) {
		return status_error.ManagedWorkspaceError
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return status_error.ManagedWorkspaceError
	}
	markerPath := filepath.Join(root, constants.ChatContextOwnerFileName)
	if content, err := os.ReadFile(markerPath); err == nil {
		var marker ownerMarker
		if json.Unmarshal(content, &marker) != nil ||
			marker.Kind != constants.ThreadMemberExecutionWorkspaceOwnerKind ||
			marker.ThreadID != threadID ||
			marker.ChatID != chatID ||
			marker.WakerID != wakerID {
			return status_error.ChatDirectoryOwnershipInvalid
		}
	} else if !os.IsNotExist(err) {
		return status_error.ManagedWorkspaceError
	} else if err := writeJSON(
		markerPath,
		ownerMarker{
			Kind:     constants.ThreadMemberExecutionWorkspaceOwnerKind,
			ThreadID: threadID,
			ChatID:   chatID,
			WakerID:  wakerID,
		},
		status_error.ManagedWorkspaceError,
	); err != nil {
		return err
	}
	return nil
}

// EnsureThreadExecutionWorkspace 创建或校验团队对话 thread 级共享执行工作区。
func EnsureThreadExecutionWorkspace(
	root, threadID, leadWakerID string,
) error {
	root = strings.TrimSpace(root)
	threadID = strings.TrimSpace(threadID)
	leadWakerID = strings.TrimSpace(leadWakerID)
	if root == "" || threadID == "" || leadWakerID == "" {
		return status_error.ManagedWorkspaceError
	}
	if info, err := os.Lstat(root); err == nil && (info.Mode()&os.ModeSymlink != 0 || !info.IsDir()) {
		return status_error.ChatDirectoryOwnershipInvalid
	} else if err != nil && !os.IsNotExist(err) {
		return status_error.ManagedWorkspaceError
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return status_error.ManagedWorkspaceError
	}
	markerPath := filepath.Join(root, constants.ChatContextOwnerFileName)
	if content, err := os.ReadFile(markerPath); err == nil {
		var marker ownerMarker
		if json.Unmarshal(content, &marker) != nil ||
			marker.Kind != constants.ThreadExecutionWorkspaceOwnerKind ||
			marker.ThreadID != threadID {
			return status_error.ChatDirectoryOwnershipInvalid
		}
	} else if !os.IsNotExist(err) {
		return status_error.ManagedWorkspaceError
	} else if err := writeJSON(
		markerPath,
		ownerMarker{
			Kind:     constants.ThreadExecutionWorkspaceOwnerKind,
			ThreadID: threadID,
			WakerID:  leadWakerID,
		},
		status_error.ManagedWorkspaceError,
	); err != nil {
		return err
	}
	_, err := ensureManagedRoot(root, constants.TeamSharedDirectoryName)
	return err
}

// IsInternalExecutionPath 区分空间内部配置、受管项目入口与用户自管文件。
func IsInternalExecutionPath(root, path string) bool {
	if root == "" {
		return false
	}
	relative, err := filepath.Rel(root, path)
	if err != nil {
		return false
	}
	name, subpath, _ := strings.Cut(filepath.ToSlash(relative), "/")
	reserved := strings.ToLower(name)
	if isNativeSkillDiscoveryRoot(root, name) {
		return true
	}
	switch reserved {
	case ".neuxbot", ".neuxbot-skills.json", constants.ChatContextOwnerFileName:
		return sameWorkspaceEntry(root, name, reserved)
	case constants.ProjectEntriesDirectoryName:
		chatID, _, _ := strings.Cut(subpath, "/")
		if !isSafeDirectoryName(chatID) || !sameWorkspaceEntry(root, name, reserved) {
			return false
		}
		entry := filepath.Join(root, name, chatID)
		owner, err := ReadExecutionWorkspaceOwner(entry)
		return err == nil && owner.Kind == constants.ChatProjectEntriesOwnerKind && isSafeDirectoryName(owner.ChatID) && sameWorkspaceEntry(filepath.Dir(entry), chatID, owner.ChatID)
	default:
		return false
	}
}

func isNativeSkillDiscoveryRoot(root, name string) bool {
	canonical := strings.ToLower(name)
	switch canonical {
	case ".agents", ".claude", ".codebuddy", ".cursor", ".pi", ".grok", ".gemini", ".opencode", ".qoder":
		return sameWorkspaceEntry(root, name, canonical)
	default:
		return false
	}
}

// IsWorkspaceOwnerFile 按实际文件系统的大小写规则识别工作区根目录的归属标记。
func IsWorkspaceOwnerFile(root, path string) bool {
	return filepath.Dir(path) == root && sameWorkspaceEntry(root, filepath.Base(path), constants.ChatContextOwnerFileName)
}

func sameWorkspaceEntry(root, name, expected string) bool {
	if name == expected {
		return true
	}
	if !strings.EqualFold(name, expected) {
		return false
	}
	// 大小写别名只在底层文件系统确认同一条目时匹配。
	actual, err := os.Lstat(filepath.Join(root, name))
	if err != nil {
		return false
	}
	canonical, err := os.Lstat(filepath.Join(root, expected))
	return err == nil && os.SameFile(actual, canonical)
}

func isSafeDirectoryName(value string) bool {
	return isSafeFileName(value)
}

func isSafeFileName(value string) bool {
	return value != "" && filepath.Base(value) == value && value != "." && value != ".." && !strings.ContainsAny(value, "/\\\x00\r\n")
}

// ReadProjectRootInstruction 只读当前运行时指定的根文件。文件缺失与显式空文件区别保留给调用者。
func ReadProjectRootInstruction(root, name string) (string, bool, error) {
	if !isSafeFileName(name) {
		return "", false, status_error.ProjectSourceUnavailable
	}
	content, err := os.ReadFile(filepath.Join(root, name))
	if os.IsNotExist(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, status_error.ProjectSourceUnavailable
	}
	return string(content), true, nil
}

// ExecutionWorkspaceOwner 保存受管执行工作区 marker 解析出的归属信息。
type ExecutionWorkspaceOwner struct {
	// Kind 是受管目录归属种类。
	Kind string
	// ChatID 是对话执行工作区所属 Chat 标识。
	ChatID string
	// ThreadID 是 thread 级共享执行工作区所属团队对话标识。
	ThreadID string
	// WakerID 是成员工作区所属伙伴标识。
	WakerID string
	// MessageID 是附件目录所归属的消息。
	MessageID string
}

// ReadExecutionWorkspaceOwner 读取并解析受管执行工作区归属标记。
func ReadExecutionWorkspaceOwner(root string) (ExecutionWorkspaceOwner, error) {
	info, err := os.Lstat(root)
	if os.IsNotExist(err) {
		return ExecutionWorkspaceOwner{}, nil
	}
	if err != nil {
		return ExecutionWorkspaceOwner{}, status_error.ManagedWorkspaceError
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return ExecutionWorkspaceOwner{}, status_error.ChatDirectoryOwnershipInvalid
	}
	opened, err := os.OpenRoot(root)
	if err != nil {
		return ExecutionWorkspaceOwner{}, status_error.ManagedWorkspaceError
	}
	defer opened.Close()
	actual, err := opened.Stat(".")
	if err != nil || !os.SameFile(info, actual) {
		return ExecutionWorkspaceOwner{}, status_error.ChatDirectoryOwnershipInvalid
	}
	return ReadWorkspaceOwnerAt(opened)
}

// ReadWorkspaceOwnerAt 从已锚定目录读取有限大小的常规归属文件。
func ReadWorkspaceOwnerAt(root *os.Root) (ExecutionWorkspaceOwner, error) {
	marker, err := readWorkspaceOwnerMarkerAt(root)
	if err != nil {
		return ExecutionWorkspaceOwner{}, err
	}
	return ExecutionWorkspaceOwner{
		Kind:      marker.Kind,
		ChatID:    marker.ChatID,
		ThreadID:  marker.ThreadID,
		WakerID:   marker.WakerID,
		MessageID: marker.MessageID,
	}, nil
}

func readWorkspaceOwnerMarkerAt(root *os.Root) (ownerMarker, error) {
	name := constants.ChatContextOwnerFileName
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 4096 {
		return ownerMarker{}, status_error.ChatDirectoryOwnershipInvalid
	}
	file, err := root.Open(name)
	if err != nil {
		return ownerMarker{}, status_error.ManagedWorkspaceError
	}
	defer file.Close()
	actual, err := file.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return ownerMarker{}, status_error.ChatDirectoryOwnershipInvalid
	}
	content, err := io.ReadAll(io.LimitReader(file, 4097))
	if err != nil {
		return ownerMarker{}, status_error.ManagedWorkspaceError
	}
	if len(content) > 4096 {
		return ownerMarker{}, status_error.ChatDirectoryOwnershipInvalid
	}
	var marker ownerMarker
	if err := json.Unmarshal(content, &marker); err != nil {
		return ownerMarker{}, status_error.ChatDirectoryOwnershipInvalid
	}
	return marker, nil
}

// ValidateThreadExecutionWorkspaceDeletion 只校验 thread 共享工作区归属，不产生文件副作用。
func ValidateThreadExecutionWorkspaceDeletion(root, threadID string) error {
	owner, err := ReadExecutionWorkspaceOwner(root)
	if err != nil {
		return err
	}
	if owner.Kind == "" {
		return nil
	}
	if owner.Kind != constants.ThreadExecutionWorkspaceOwnerKind || owner.ThreadID != threadID {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	return nil
}

// ValidateThreadMemberExecutionWorkspace 只校验团队成员 cwd 归属，不产生文件副作用。
func ValidateThreadMemberExecutionWorkspace(root string, threadID string, chatID string, wakerID string) error {
	owner, err := ReadExecutionWorkspaceOwner(root)
	if err != nil {
		return err
	}
	if owner.Kind != constants.ThreadMemberExecutionWorkspaceOwnerKind ||
		owner.ThreadID != threadID ||
		owner.ChatID != chatID ||
		owner.WakerID != wakerID {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	return nil
}

// EnsureIsolatedExecutionWorkspace 校验宿主领域拥有的独立 Chat 执行目录，不复用普通伙伴 cwd。
func EnsureIsolatedExecutionWorkspace(root, chatID, wakerID string) error {
	if root == "" || chatID == "" || wakerID == "" {
		return status_error.ManagedWorkspaceError
	}
	return ensureChatWorkspace(root, chatID, wakerID, constants.IsolatedExecutionWorkspaceOwnerKind)
}

// EnsureCLIWorkspace 仅在原生会话私有目录内建立归属，真实项目目录不写入标记。
func EnsureCLIWorkspace(root, chatID string) error {
	if !isSafeDirectoryName(chatID) || filepath.Base(filepath.Dir(root)) != chatID || !filepath.IsAbs(root) || filepath.Base(root) != constants.CLIWorkspaceDirectoryName {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	for _, parent := range []string{filepath.Dir(filepath.Dir(root)), filepath.Dir(root)} {
		if info, err := os.Lstat(parent); err == nil && !info.IsDir() {
			return status_error.ChatDirectoryOwnershipInvalid
		} else if err != nil && !os.IsNotExist(err) {
			return status_error.ManagedWorkspaceError
		}
	}
	return ensureChatWorkspace(root, chatID, "", constants.CLIWorkspaceOwnerKind)
}

func ensureChatWorkspace(root, chatID, wakerID, kind string) error {
	if info, err := os.Lstat(root); err == nil && (info.Mode()&os.ModeSymlink != 0 || !info.IsDir()) {
		return status_error.ChatDirectoryOwnershipInvalid
	} else if err != nil && !os.IsNotExist(err) {
		return status_error.ManagedWorkspaceError
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return status_error.ManagedWorkspaceError
	}
	marker := filepath.Join(root, constants.ChatContextOwnerFileName)
	if _, err := os.Lstat(marker); err == nil {
		owner, err := ReadExecutionWorkspaceOwner(root)
		if err != nil {
			return err
		}
		if owner.Kind != kind || owner.ChatID != chatID || owner.WakerID != wakerID {
			return status_error.ChatDirectoryOwnershipInvalid
		}
	} else if !os.IsNotExist(err) {
		return status_error.ManagedWorkspaceError
	} else if err := writeJSON(marker, ownerMarker{Kind: kind, ChatID: chatID, WakerID: wakerID}, status_error.ManagedWorkspaceError); err != nil {
		return err
	}
	return nil
}

// ValidateAgentWorkspaceDeletion 仅接受伙伴自身归属的固定 cwd，供名称确认后的伙伴删除用例使用。
func ValidateAgentWorkspaceDeletion(root, wakerID string) error {
	owner, err := ReadExecutionWorkspaceOwner(root)
	if err != nil {
		return err
	}
	if owner.Kind == "" {
		return nil
	}
	if owner.Kind != constants.AgentExecutionWorkspaceOwnerKind || owner.WakerID != wakerID {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	return nil
}

// ProjectEntry 保存一个原生工具入口及其未改变的真实授权来源。
type ProjectEntry struct {
	// SourcePath 是已冻结并规范化的真实项目根。
	SourcePath string `json:"sourcePath"`
	// Path 是当前会话的项目入口。普通会话使用相对路径，原生会话兼容入口使用私有目录的绝对路径。
	Path string `json:"path"`
}

// Entry 描述当前 Chat 的项目入口。分叉只需要声明，发送时才校验并物化链接。
func (project ProjectLink) Entry(chatID string) ProjectEntry {
	return ProjectEntry{SourcePath: project.SourcePath, Path: filepath.ToSlash(filepath.Join(constants.ProjectEntriesDirectoryName, chatID, project.EntryName))}
}

// PrepareProjectEntries 仅物化当前 Chat 的项目入口，保留其他 Chat 与用户管理的文件。
func PrepareProjectEntries(root, chatID string, projects []ProjectLink) ([]ProjectEntry, func() error, error) {
	noop := func() error { return nil }
	if len(projects) == 0 {
		return nil, noop, nil
	}
	if !isSafeDirectoryName(chatID) {
		return nil, noop, status_error.BadRequest
	}
	projectsRoot, err := ensureManagedRoot(root, constants.ProjectEntriesDirectoryName)
	if err != nil {
		return nil, noop, err
	}
	directory := filepath.Join(projectsRoot, chatID)
	created := false
	if err := os.Mkdir(directory, 0700); err == nil {
		created = true
	} else if !os.IsExist(err) {
		return nil, noop, status_error.ManagedWorkspaceError
	}
	rollback := func() error {
		if !created {
			return nil
		}
		if err := validateOwner(directory, constants.ChatProjectEntriesOwnerKind, chatID, ""); err != nil {
			return err
		}
		return removeValidatedDirectory(directory)
	}
	if created {
		if err := writeJSON(filepath.Join(directory, constants.ChatContextOwnerFileName), ownerMarker{Kind: constants.ChatProjectEntriesOwnerKind, ChatID: chatID}, status_error.ManagedWorkspaceError); err != nil {
			_ = os.Remove(directory)
			return nil, noop, err
		}
	} else {
		info, err := os.Lstat(directory)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return nil, noop, status_error.ChatDirectoryOwnershipInvalid
		}
		if err := validateOwner(directory, constants.ChatProjectEntriesOwnerKind, chatID, ""); err != nil {
			return nil, noop, err
		}
	}
	entries := make([]ProjectEntry, 0, len(projects))
	for _, project := range projects {
		if !isSafeDirectoryName(project.EntryName) || !filepath.IsAbs(project.SourcePath) {
			_ = rollback()
			return nil, noop, status_error.ProjectSourceUnavailable
		}
		source, err := filepath.EvalSymlinks(project.SourcePath)
		if err != nil {
			_ = rollback()
			return nil, noop, status_error.ProjectSourceUnavailable
		}
		info, err := os.Stat(source)
		if err != nil || !info.IsDir() {
			_ = rollback()
			return nil, noop, status_error.ProjectSourceUnavailable
		}
		path := filepath.Join(directory, project.EntryName)
		if info, err := os.Lstat(path); err == nil {
			target, readErr := os.Readlink(path)
			if info.Mode()&os.ModeSymlink == 0 || readErr != nil || target != source {
				_ = rollback()
				return nil, noop, status_error.ProjectSourceUnavailable
			}
		} else if !os.IsNotExist(err) {
			_ = rollback()
			return nil, noop, status_error.ProjectSourceUnavailable
		} else if err := os.Symlink(source, path); err != nil {
			_ = rollback()
			return nil, noop, status_error.ProjectSourceUnavailable
		}
		project.SourcePath = source
		entries = append(entries, project.Entry(chatID))
	}
	return entries, rollback, nil
}

// RevokeCLIProjectEntries 仅撤销原生会话先前交付且本轮失效的项目链接，不跟随已改指向的项目根。
func RevokeCLIProjectEntries(root, chatID string, unavailable []ProjectLink) error {
	if !isSafeDirectoryName(chatID) {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	directory := filepath.Join(root, constants.ProjectEntriesDirectoryName, chatID)
	real, err := filepath.EvalSymlinks(directory)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil || real != directory {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	parent, err := ReadExecutionWorkspaceOwner(root)
	if err != nil {
		return err
	}
	if parent.Kind != constants.CLIWorkspaceOwnerKind || parent.ChatID != chatID {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	entries, err := os.OpenRoot(directory)
	if err != nil {
		logx.Errorf("open CLI project entries failed: chat_id=%s error=%v", chatID, err)
		return status_error.ManagedWorkspaceError
	}
	defer entries.Close()
	owner, err := ReadWorkspaceOwnerAt(entries)
	if err != nil {
		return err
	}
	if owner.Kind != constants.ChatProjectEntriesOwnerKind || owner.ChatID != chatID {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	for _, link := range unavailable {
		if !isSafeDirectoryName(link.EntryName) || !filepath.IsAbs(link.SourcePath) {
			return status_error.ChatDirectoryOwnershipInvalid
		}
		target, err := entries.Readlink(link.EntryName)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || target != link.SourcePath {
			return status_error.ChatDirectoryOwnershipInvalid
		}
		if err := entries.Remove(link.EntryName); err != nil && !os.IsNotExist(err) {
			logx.Errorf("revoke CLI project entry failed: chat_id=%s error=%v", chatID, err)
			return status_error.ManagedWorkspaceError
		}
	}
	return nil
}

// ValidateProjectEntriesDeletion 只接受当前 Chat 拥有的真实入口目录，不跟随替换链接。
func ValidateProjectEntriesDeletion(directory, chatID string) error {
	owner, err := ReadExecutionWorkspaceOwner(directory)
	if err != nil {
		return err
	}
	if owner.Kind != constants.ChatProjectEntriesOwnerKind || owner.ChatID != chatID {
		return status_error.ChatDirectoryOwnershipInvalid
	}
	return nil
}
