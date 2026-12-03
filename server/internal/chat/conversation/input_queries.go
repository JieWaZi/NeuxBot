package conversation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agent "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"gorm.io/gorm"
)

const nativeDirectory = constants.NativeConversationDirectoryName

func adapterRowID(session agent.NativeSessionKey, adapterID string) []byte {
	return nativeRowID(agent.NativeResultKey{Session: session, InvocationID: adapterID})
}

// ReadVersion 返回公开日志游标，原生展示由读取消息的调用方单独取得。
func (s *Store) ReadVersion(ctx context.Context, chatID string) (int64, error) {
	slot := s.chatSlot(chatID)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	path, err := s.LogPath(chatID)
	if err != nil {
		return 0, err
	}
	idx, err := slot.load(ctx, path, true)
	if err != nil {
		return 0, err
	}
	return idx.version(), nil
}

func (s *Store) ensureReverseCoverage(ctx context.Context) (uint64, error) {
	s.reverseMu.Lock()
	defer s.reverseMu.Unlock()
	if err := s.indexes.with(ctx, func(*gorm.DB) error { return nil }); err != nil {
		return 0, err
	}
	epoch, dirty := s.indexes.reverseState()
	if !s.reverseReady || s.reverseEpoch != epoch {
		if err := s.catalog.Refresh(); err != nil {
			return 0, err
		}
		s.reverseDeferred = nil
		for _, chatID := range s.catalog.ListChatIDs() {
			if err := s.refreshReverseChat(ctx, chatID); err != nil {
				return 0, err
			}
		}
		var after uint64
		after, dirty = s.indexes.reverseState()
		if after != epoch {
			s.reverseReady = false
			return 0, status_error.ChatLogIndexCorrupted
		}
		s.reverseEpoch = after
		s.reverseReady = true
	}
	for _, path := range dirty {
		if !filepath.IsLocal(path) {
			return 0, status_error.ChatLogIndexCorrupted
		}
		if filepath.Dir(path) == nativeDirectory {
			// 该分片的接纳查找会自行追平，不把它的故障传给其他分片。
			continue
		}
		if err := s.refreshReverseChat(ctx, strings.TrimSuffix(filepath.Base(path), ".jsonl")); err != nil {
			return 0, err
		}
	}
	// 每次定位最多主动探查一个此前隔离的日志，恢复后重新纳入反向索引。
	for chatID, retryAt := range s.reverseDeferred {
		if !time.Now().Before(retryAt) {
			if err := s.refreshReverseChat(ctx, chatID); err != nil {
				return 0, err
			}
			break
		}
	}
	after, _ := s.indexes.reverseState()
	if after != s.reverseEpoch {
		return 0, status_error.ChatLogIndexCorrupted
	}
	return after, nil
}

// refreshReverseChat 在指定 Chat 的日志暂时不可读时保留已有定位。
func (s *Store) refreshReverseChat(ctx context.Context, chatID string) error {
	retryAt, isolated := s.reverseDeferred[chatID]
	if isolated && time.Now().Before(retryAt) {
		return nil
	}
	// 反向定位只需要原始接纳行。旧消息的原生展示无法读取时仍须保留其接纳定位。
	_, err := s.ReadVersion(ctx, chatID)
	if err == nil {
		delete(s.reverseDeferred, chatID)
		return nil
	}
	var failure *chatstorage.LogReadError
	if !errors.As(err, &failure) || failure.ChatID != chatID {
		return err
	}
	if !isolated {
		logx.Warnf("isolate public log from native input lookup: chat_id=%s error=%v", chatID, err)
	}
	if s.reverseDeferred == nil {
		s.reverseDeferred = make(map[string]time.Time)
	}
	s.reverseDeferred[chatID] = time.Now().Add(5 * time.Second)
	return nil
}

func (s *Store) loadNativeBuckets(ctx context.Context, buckets [streamShards]bool) error {
	for shard, needed := range buckets {
		if needed {
			if err := s.loadNativeShard(ctx, shard); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) loadNativeShard(ctx context.Context, shard int) error {
	slot := &s.natives[shard]
	slot.mu.Lock()
	defer slot.mu.Unlock()
	_, err := slot.load(ctx, filepath.Join(s.root, nativeBucketPath(shard)), false)
	return err
}

// ReadNativeInputs resolves provider-consumed adapter IDs to durable admissions in input order.
func (s *Store) ReadNativeInputs(ctx context.Context, session agent.NativeSessionKey, adapterIDs []string) ([]agent.DurableHostInput, error) {
	if !validNativeSession(session) {
		return nil, status_error.ChatLogRecordInvalid
	}
	keys := make([][]byte, 0, len(adapterIDs))
	wanted := make(map[string]string, len(adapterIDs))
	for _, id := range adapterIDs {
		if !validID(id) {
			return nil, status_error.ChatLogRecordInvalid
		}
		key := adapterRowID(session, id)
		if wanted[string(key)] != "" {
			return nil, status_error.ChatLogRecordInvalid
		}
		wanted[string(key)] = id
		keys = append(keys, key)
	}
	if len(keys) == 0 {
		return nil, nil
	}
	epoch, err := s.ensureReverseCoverage(ctx)
	if err != nil {
		return nil, err
	}
	if err := s.loadNativeShard(ctx, nativeShard(session)); err != nil {
		return nil, err
	}
	rows, paths, err := s.indexes.adapterPositions(ctx, keys, &epoch)
	if err != nil {
		return nil, err
	}
	if len(rows) < len(keys) {
		return nil, status_error.ChatLogNativeOutcomePending
	}
	groups := make(map[int64][]rowIndex)
	for _, row := range rows {
		groups[row.Stream] = append(groups[row.Stream], row)
	}
	resolved := make(map[string]agent.DurableHostInput, len(keys))
	for stream, group := range groups {
		if err := s.readAdmissionRows(ctx, session, paths[stream], group, wanted, resolved); err != nil {
			return nil, err
		}
	}
	out := make([]agent.DurableHostInput, 0, len(keys))
	for _, id := range adapterIDs {
		if resolved[id].Input.AdapterInputID == "" {
			return nil, status_error.ChatLogNativeOutcomePending
		}
		out = append(out, resolved[id])
	}
	return out, nil
}

func (s *Store) readAdmissionRows(ctx context.Context, session agent.NativeSessionKey, relative string, rows []rowIndex, wanted map[string]string, out map[string]agent.DurableHostInput) error {
	if !filepath.IsLocal(relative) {
		return status_error.ChatLogIndexCorrupted
	}
	path := filepath.Join(s.root, relative)
	var chatID string
	slot, expectedPath := s.nativeStream(agent.NativeResultKey{Session: session})
	if path != expectedPath {
		chatID = strings.TrimSuffix(filepath.Base(path), ".jsonl")
		slot = s.chatSlot(chatID)
	}
	slot.mu.Lock()
	defer slot.mu.Unlock()
	if chatID != "" {
		address, err := s.LogPath(chatID)
		if err != nil || address != path {
			return status_error.ChatLogIndexCorrupted
		}
	}
	file, err := os.Open(path)
	if err != nil {
		return status_error.ChatLogNativeOutcomePending
	}
	defer file.Close()
	for _, pos := range rows {
		if err := contextError(ctx); err != nil {
			return err
		}
		row, err := readDiskRow(file, pos.Where)
		if err != nil && chatID == "" {
			// A deletion may rewrite physical offsets before this reader takes the
			// shard lock. The logical cursor continues to identify the same row.
			idx, loadErr := slot.load(ctx, path, false)
			if loadErr != nil {
				return loadErr
			}
			positions, lookupErr := idx.positions([]int64{pos.Cursor})
			if lookupErr != nil {
				return lookupErr
			}
			updated := positions[pos.Cursor]
			if updated.Kind != indexDetachedInput {
				return status_error.ChatLogNativeOutcomePending
			}
			row, err = readDiskRow(file, updated.Where)
		}
		if err != nil {
			return err
		}
		input := row.DetachedInput
		if chatID != "" && row.Chat != nil {
			input = row.Chat.Input
		}
		id := wanted[string(pos.Adapter)]
		if input == nil || input.Session != session || input.AdapterInputID != id {
			return status_error.ChatLogCorrupted
		}
		if out[id].Input.AdapterInputID != "" {
			return status_error.ChatLogIdempotencyConflict
		}
		out[id] = agent.DurableHostInput{Ref: agent.HostInputRef{ChatID: chatID, HostInvocationID: input.HostInvocationID}, Input: *input}
	}
	return nil
}

// prepareInputClaims acquires admission locks in bucket order, before any stream lock.
// SQLite checks ownership only after the caller has handled an existing command receipt.
func (s *Store) prepareInputClaims(ctx context.Context, inputs []agent.HostInput) (func() error, func(), error) {
	noop := func() {}
	if len(inputs) == 0 {
		return func() error { return nil }, noop, nil
	}
	var locked [streamShards]bool
	keys := make([][]byte, 0, len(inputs))
	seen := make(map[string]bool, len(inputs))
	for _, input := range inputs {
		locked[nativeShard(input.Session)] = true
		key := adapterRowID(input.Session, input.AdapterInputID)
		if seen[string(key)] {
			return nil, noop, status_error.ChatLogIdempotencyConflict
		}
		seen[string(key)] = true
		keys = append(keys, key)
	}
	for shard, hold := range locked {
		if hold {
			s.admissions[shard].Lock()
		}
	}
	release := func() {
		for shard := len(locked) - 1; shard >= 0; shard-- {
			if locked[shard] {
				s.admissions[shard].Unlock()
			}
		}
	}
	epoch, err := s.ensureReverseCoverage(ctx)
	if err != nil {
		release()
		return nil, noop, err
	}
	if err := s.loadNativeBuckets(ctx, locked); err != nil {
		release()
		return nil, noop, err
	}
	check := func() error {
		var row rowIndex
		var changed bool
		err := s.indexes.with(ctx, func(db *gorm.DB) error {
			changed = epoch != s.indexes.epoch
			if changed {
				return nil
			}
			return db.Select("cursor").Where("adapter IS NOT NULL AND adapter IN ?", keys).Limit(1).Find(&row).Error
		})
		if err != nil {
			return err
		}
		if changed {
			return status_error.ChatLogIndexCorrupted
		}
		if row.Cursor != 0 {
			return status_error.ChatLogIdempotencyConflict
		}
		return nil
	}
	return check, release, nil
}
