package conversation

import (
	"context"
	"os"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
)

// ReadToolSnapshots 按已提交的引用批量读取工具快照，避免回放每个增量或访问后续版本。
func (s *Store) ReadToolSnapshots(ctx context.Context, refs []agent.NativeFragmentRange, terminalBytes int) ([]agent.MessageChange, error) {
	out := make([]agent.MessageChange, len(refs))
	for start := 0; start < len(refs); {
		end := start + 1
		shard := nativeShard(refs[start].Key.Session)
		for end < len(refs) && nativeShard(refs[end].Key.Session) == shard {
			end++
		}
		if err := s.readToolSnapshots(ctx, refs[start:end], out[start:end], terminalBytes); err != nil {
			return nil, err
		}
		start = end
	}
	return out, nil
}

func (s *Store) readToolSnapshots(ctx context.Context, refs []agent.NativeFragmentRange, out []agent.MessageChange, terminalBytes int) error {
	cursors := make([]int64, len(refs))
	for i, ref := range refs {
		if !validNativeRange(ref) || ref.First != ref.Last || terminalBytes <= 0 {
			return status_error.ChatLogRecordInvalid
		}
		cursors[i] = ref.Last
	}
	slot, path := s.nativeStream(refs[0].Key)
	slot.mu.Lock()
	defer slot.mu.Unlock()
	idx, err := slot.load(ctx, path, false)
	if err != nil {
		return err
	}
	positions, err := idx.positions(cursors)
	if err != nil {
		return err
	}
	rows := make([]rowIndex, len(refs))
	for i, cursor := range cursors {
		rows[i] = positions[cursor]
		if rows[i].Kind != indexNativeTool {
			return status_error.ChatLogCorrupted
		}
	}
	positions, err = idx.withPatchBases(rows)
	if err != nil {
		return err
	}
	file, err := os.Open(path)
	if err != nil {
		return status_error.ChatLogError
	}
	defer file.Close()
	for i, ref := range refs {
		if err := contextError(ctx); err != nil {
			return err
		}
		f, err := readFragment(file, positions, ref.Last, 0)
		if err != nil {
			return err
		}
		if f.Key != ref.Key || f.MessageID != ref.MessageID || f.Change.Kind != agent.MessageToolSnapshot {
			return status_error.ChatLogCorrupted
		}
		if err := hydrateToolOutputPrefix(ctx, file, idx, f, terminalBytes); err != nil {
			return err
		}
		out[i] = f.Change
	}
	return nil
}
