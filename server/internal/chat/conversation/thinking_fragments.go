package conversation

import (
	"context"
	"os"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
)

// ReadThinkingFragments 只读取原会话链接中可展示为思考的文本，同一原生记录只读取一次。
func (s *Store) ReadThinkingFragments(ctx context.Context, refs []agent.NativeFragmentRange) ([]string, error) {
	result := make([]string, len(refs))
	var buckets [streamShards][]int
	for index, ref := range refs {
		if !validNativeRange(ref) {
			return nil, status_error.ChatLogRecordInvalid
		}
		bucket := nativeShard(ref.Key.Session)
		buckets[bucket] = append(buckets[bucket], index)
	}
	for _, selected := range buckets {
		if len(selected) > 0 {
			if err := s.readThinkingBucket(ctx, refs, selected, result); err != nil {
				return nil, err
			}
		}
	}
	return result, nil
}

func (s *Store) readThinkingBucket(ctx context.Context, refs []agent.NativeFragmentRange, selected []int, result []string) error {
	slot, path := s.nativeStream(refs[selected[0]].Key)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	idx, err := slot.load(ctx, path, false)
	if err != nil {
		return err
	}
	var cursors []int64
	for _, index := range selected {
		ref := refs[index]
		if ref.Last > idx.version() {
			return status_error.ChatLogNativeOutcomePending
		}
		for offset := int64(0); offset <= ref.Last-ref.First; offset++ {
			cursors = append(cursors, ref.First+offset)
		}
	}
	positions, err := idx.positions(cursors)
	if err != nil {
		return err
	}
	file, err := os.Open(path)
	if err != nil {
		return status_error.ChatLogError
	}
	defer file.Close()
	seen := make(map[int64]struct{})
	for _, index := range selected {
		ref := refs[index]
		var text strings.Builder
		for offset := int64(0); offset <= ref.Last-ref.First; offset++ {
			if err := contextError(ctx); err != nil {
				return err
			}
			cursor := ref.First + offset
			position := positions[cursor]
			if position.Cursor == 0 {
				return status_error.ChatLogCorrupted
			}
			if position.Kind != indexNativeTextAppend || position.Content != constants.RuntimeEventTypeThinkingDelta {
				continue
			}
			if _, duplicate := seen[cursor]; duplicate {
				continue
			}
			row, err := readDiskRow(file, position.Where)
			fragment := row.Fragment
			if err != nil || fragment == nil || fragment.Key != ref.Key || fragment.MessageID != ref.MessageID ||
				fragment.Output != nil || !validNativeFragment(*fragment) ||
				fragment.Change.Kind != agent.MessageAppend || fragment.Change.ContentType != constants.RuntimeEventTypeThinkingDelta {
				return status_error.ChatLogCorrupted
			}
			seen[cursor] = struct{}{}
			text.WriteString(fragment.Change.Text)
		}
		result[index] = text.String()
	}
	return nil
}
