// Package requestidempotency 提供创建与输入请求的稳定摘要、重放判定和资源身份派生。
package requestidempotency

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"strings"
	"sync"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
)

// Identity 是规范化后的请求身份。
type Identity struct {
	// ID 是调用方为一次逻辑请求稳定复用的标识。
	ID string
	// Hash 是不包含 ID 本身的规范化业务内容摘要。
	Hash string
}

// New 校验客户端标识并为规范化业务内容生成稳定摘要。
func New(clientRequestID string, content any) (Identity, error) {
	return newIdentity(clientRequestID, content, constants.CreateRequestIDMaximumLength)
}

// NewSubmission 沿用同一规范化与摘要规则，接纳既有输入入口最长 128 字节的提交身份。
func NewSubmission(submissionID string, content any) (Identity, error) {
	return newIdentity(submissionID, content, constants.InputSubmissionIDMaximumLength)
}

func newIdentity(clientRequestID string, content any, maximumLength int) (Identity, error) {
	clientRequestID = strings.TrimSpace(clientRequestID)
	if clientRequestID == "" || len(clientRequestID) > maximumLength {
		return Identity{}, status_error.BadRequest
	}
	payload, err := json.Marshal(content)
	if err != nil {
		logx.Errorf("marshal create request identity failed: error=%v", err)
		return Identity{}, status_error.InternalServerError
	}
	digest := sha256.Sum256(payload)
	return Identity{
		ID:   clientRequestID,
		Hash: hex.EncodeToString(digest[:]),
	}, nil
}

// ValidateReplay 判断既有事实能否作为同一逻辑请求的确定重放结果。
func (i Identity) ValidateReplay(storedID string, storedHash string, ready bool) error {
	if strings.TrimSpace(storedID) != i.ID || storedHash != i.Hash {
		return status_error.CreateRequestConflict
	}
	if !ready {
		return status_error.CreateRequestInProgress
	}
	return nil
}

// ResourceID 在给定资源命名空间和业务范围内派生 32 位不可逆稳定标识。
func (i Identity) ResourceID(namespace string, scopes ...string) string {
	hasher := sha256.New()
	writePart := func(value string) {
		var length [8]byte
		binary.BigEndian.PutUint64(length[:], uint64(len(value)))
		_, _ = hasher.Write(length[:])
		_, _ = hasher.Write([]byte(value))
	}
	writePart(strings.TrimSpace(namespace))
	for _, scope := range scopes {
		writePart(strings.TrimSpace(scope))
	}
	writePart(i.ID)
	return hex.EncodeToString(hasher.Sum(nil)[:16])
}

// WakerOnboardingChatID 派生伙伴建档首发会用到的标准 Chat 标识。
func WakerOnboardingChatID(wakerID string) string {
	return (Identity{ID: wakerID}).ResourceID("chat", wakerID)
}

type submissionKey struct {
	// kind 隔离公开提交入口与队列资源准备，后者可能在前者持锁时被调用。
	kind string
	// subject 是原聊天、伙伴或团队标识。
	subject string
	// submission 是调用方稳定重投的输入标识。
	submission string
}

var submissions = struct {
	// Mutex 保护当前同步接纳操作索引。
	sync.Mutex
	// active 仅保存正在处理的提交，关闭通道唤醒同键重投。
	active map[submissionKey]chan struct{}
}{active: make(map[submissionKey]chan struct{})}

// LockSubmission 只让同一入口、主体、提交标识的重试等待首次接纳。调用者在取得锁后核对持久回执。
// 锁内不保存消息或结果，离开时释放当前请求的索引；跨进程恢复依赖原提交记录。
func LockSubmission(ctx context.Context, kind, ownerID, submissionID string) (func(), error) {
	key := submissionKey{kind: kind, subject: ownerID, submission: submissionID}
	for ctx.Err() == nil {
		submissions.Lock()
		pending := submissions.active[key]
		if pending == nil {
			pending = make(chan struct{})
			submissions.active[key] = pending
			submissions.Unlock()
			return func() {
				submissions.Lock()
				defer submissions.Unlock()
				delete(submissions.active, key)
				close(pending)
			}, nil
		}
		submissions.Unlock()
		select {
		case <-pending:
		case <-ctx.Done():
		}
	}
	return nil, status_error.OperationCanceled
}
