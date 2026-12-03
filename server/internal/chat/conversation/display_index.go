package conversation

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// displayPosition is a rebuildable projection of currently effective native operations.
type displayPosition struct {
	// Stream identifies the public Chat.
	Stream int64 `gorm:"primaryKey;autoIncrement:false;index:conversation_display_lane,priority:1"`
	// MessageRef identifies the selected public message.
	MessageRef int64 `gorm:"primaryKey;autoIncrement:false;index:conversation_display_lane,priority:2"`
	// Bucket is the stable physical native bucket, independent of SQLite stream IDs.
	Bucket int `gorm:"primaryKey;autoIncrement:false;index:conversation_display_lane,priority:3"`
	// NativeCursor selects the committed native row or terminal.
	NativeCursor int64 `gorm:"primaryKey;autoIncrement:false"`
	// Lane is the immutable first cursor of the originating native message.
	Lane int64 `gorm:"index:conversation_display_lane,priority:4"`
	// Order is the public link cursor at which this part first became visible.
	Order int64
	// SubOrder preserves native changes within one link.
	SubOrder int64
	// Kind distinguishes text, tools, structured events, classification, and terminals.
	Kind indexKind
	// Content contains only the event type or the latest lane classification.
	Content constants.RuntimeEventType
	// LaneText identifies text affected by a full replacement of this native message.
	LaneText bool
	// Tool identifies the snapshot whose current version this row locates.
	Tool string
}

func (displayPosition) TableName() string { return "conversation_display" }

func nativeBucketPath(bucket int) string {
	return filepath.Join(nativeDirectory, fmt.Sprintf("%02x.jsonl", bucket))
}

func displayBucket(message *agent.MessageChange) int {
	if message.Fragments != nil {
		return nativeShard(message.Fragments.Key.Session)
	}
	return nativeShard(message.Result.Session)
}

// refreshDisplay folds only the unread native links for the selected public messages.
func (s *Store) refreshDisplay(ctx context.Context, reader chatReader, anchors []messageAnchor) error {
	if len(anchors) == 0 {
		return nil
	}
	index := reader.index
	var positions []rowIndex
	err := index.query(func(db *gorm.DB) error {
		const batch = 64
		for start := 0; start < len(anchors); start += batch {
			end := min(start+batch, len(anchors))
			var query strings.Builder
			args := make([]any, 0, (end-start)*3)
			for j, anchor := range anchors[start:end] {
				if j != 0 {
					query.WriteString(" UNION ALL ")
				}
				query.WriteString("SELECT * FROM conversation_positions INDEXED BY conversation_row_display_link WHERE stream = ? AND display_link AND message_ref = ? AND cursor > ?")
				args = append(args, index.coverage.Stream, anchor.Ref, anchor.DisplayThrough)
			}
			query.WriteString(" ORDER BY cursor")
			var rows []rowIndex
			if err := db.Raw(query.String(), args...).Scan(&rows).Error; err != nil {
				return err
			}
			positions = append(positions, rows...)
		}
		return nil
	})
	if err != nil || len(positions) == 0 {
		return err
	}

	var buckets [streamShards]bool
	changes := make([]*agent.MessageChange, len(positions))
	for j, position := range positions {
		record, err := reader.record(ctx, position)
		if err != nil {
			return err
		}
		change := record.Change.Message
		if change == nil || (change.Fragments == nil && change.Result == nil) {
			return status_error.ChatLogCorrupted
		}
		changes[j] = change
		buckets[displayBucket(change)] = true
	}
	// Resolve the selected native dependencies before entering the SQLite transaction.
	if err := s.loadNativeBuckets(ctx, buckets); err != nil {
		return err
	}

	selected := make(map[int64]*messageAnchor, len(anchors))
	for j := range anchors {
		selected[anchors[j].Ref] = &anchors[j]
	}
	return index.query(func(db *gorm.DB) error {
		return db.Transaction(func(tx *gorm.DB) error {
			updated := make(map[int64]*messageAnchor)
			for j, position := range positions {
				anchor := selected[position.MessageRef]
				change := changes[j]
				if anchor == nil || change.MessageID != string(anchor.Message) {
					return status_error.ChatLogIndexCorrupted
				}
				if anchor.DisplayThrough == 0 {
					if err := tx.Where("stream = ? AND message_ref = ?", anchor.Stream, anchor.Ref).Delete(&displayPosition{}).Error; err != nil {
						return err
					}
				}
				if err := indexDisplay(tx, anchor, position.Cursor, change); err != nil {
					return err
				}
				updated[anchor.Ref] = anchor
			}
			for _, anchor := range updated {
				if err := tx.Model(&messageAnchor{}).Where("stream = ? AND message = ?", anchor.Stream, anchor.Message).
					Updates(map[string]any{"revision": anchor.Revision, "display_through": anchor.DisplayThrough}).Error; err != nil {
					return err
				}
			}
			return nil
		})
	})
}

func indexDisplay(db *gorm.DB, anchor *messageAnchor, cursor int64, m *agent.MessageChange) error {
	bucket := displayBucket(m)
	var coverage streamCoverage
	if err := db.Where("path = ?", nativeBucketPath(bucket)).Limit(1).Find(&coverage).Error; err != nil {
		return err
	}
	if coverage.Stream == 0 {
		return status_error.ChatLogIndexCorrupted
	}
	var positions []rowIndex
	if m.Fragments != nil {
		r := m.Fragments
		identity, lane, err := findNativeRefs(db, coverage.Stream, nativeRowID(r.Key), r.MessageID)
		if err != nil {
			return err
		}
		if err := db.Where("stream = ? AND cursor BETWEEN ? AND ?", coverage.Stream, r.First, r.Last).
			Order("cursor").Find(&positions).Error; err != nil {
			return err
		}
		if int64(len(positions)) != r.Last-r.First+1 {
			return status_error.ChatLogIndexCorrupted
		}
		for _, pos := range positions {
			if pos.NativeRef != identity || pos.LaneRef != lane {
				return status_error.ChatLogIndexCorrupted
			}
		}
	} else {
		identity, _, err := findNativeRefs(db, coverage.Stream, nativeRowID(*m.Result), "")
		if err != nil {
			return err
		}
		if err := db.Table("conversation_positions INDEXED BY conversation_row_native").
			Where("stream = ? AND native_ref <> 0 AND native_ref = ? AND kind = ?", coverage.Stream, identity, indexNativeTerminal).
			Limit(1).Find(&positions).Error; err != nil {
			return err
		}
		if len(positions) != 1 || positions[0].LaneRef == 0 {
			return status_error.ChatLogIndexCorrupted
		}
	}
	anchor.Revision = max(anchor.Revision, m.Revision)
	for _, pos := range positions {
		anchor.Revision = max(anchor.Revision, pos.Revision)
		d := displayPosition{Stream: anchor.Stream, MessageRef: anchor.Ref, Bucket: bucket, NativeCursor: pos.Cursor, Lane: pos.LaneRef,
			Order: cursor, SubOrder: pos.Cursor, Kind: pos.Kind, Content: pos.Content, Tool: pos.Tool,
			LaneText: pos.Kind == indexNativeTerminal || (pos.Kind == indexNativeTextAppend || pos.Kind == indexNativeTextReplace) && isClassifiableText(pos.Content)}
		if err := publishDisplayPosition(db, d); err != nil {
			return err
		}
	}
	anchor.DisplayThrough = cursor
	return nil
}

func publishDisplayPosition(db *gorm.DB, d displayPosition) error {
	lane := func() *gorm.DB {
		return db.Model(&displayPosition{}).Where("stream = ? AND message_ref = ? AND bucket = ? AND lane = ?", d.Stream, d.MessageRef, d.Bucket, d.Lane)
	}
	var replaced func() *gorm.DB
	switch {
	case d.LaneText:
		text := func() *gorm.DB { return lane().Where("lane_text") }
		var phase displayPosition
		needsPhase := d.Kind == indexNativeTerminal ||
			d.Kind == indexNativeTextReplace && d.Content == "" ||
			d.Kind == indexNativeTextAppend && !isFinalText(d.Content)
		if needsPhase {
			if err := lane().Where("kind IN ? AND content IN ?", []indexKind{indexNativeClassification, indexNativeTextReplace},
				[]constants.RuntimeEventType{constants.RuntimeEventTypeTextDelta, constants.RuntimeEventTypeCommentaryDelta}).
				Order("native_cursor DESC").Limit(1).Find(&phase).Error; err != nil {
				return err
			}
		}
		if d.Kind == indexNativeTextReplace && d.Content == "" && phase.NativeCursor != 0 && phase.NativeCursor < d.NativeCursor {
			d.Content = phase.Content
		}
		// A complete message always supersedes older text, including fragments
		// persisted before phase evidence arrived.
		barriers := []indexKind{indexNativeTextReplace}
		if d.Kind == indexNativeTextReplace || phase.NativeCursor != 0 || isFinalText(d.Content) {
			barriers = append(barriers, indexNativeTerminal)
		}
		if superseded, err := laterDisplayExists(text().Where("kind IN ?", barriers), d.NativeCursor); err != nil || superseded {
			return err
		}
		if d.Kind == indexNativeTextReplace || d.Kind == indexNativeTerminal {
			previous := func() *gorm.DB {
				q := text().Where("native_cursor < ?", d.NativeCursor)
				// Without phase evidence, a final-answer reference preserves
				// explicitly classified commentary already present in the lane.
				if d.Kind == indexNativeTerminal && phase.NativeCursor == 0 {
					q = q.Where("content IN ?", nativeTextContents(false))
				}
				return q
			}
			var first displayPosition
			if err := previous().Order("\"order\", sub_order").Limit(1).Find(&first).Error; err != nil {
				return err
			}
			if first.Order > 0 {
				d.Order, d.SubOrder = first.Order, first.SubOrder
			}
			if err := previous().Delete(&displayPosition{}).Error; err != nil {
				return err
			}
		}
	case d.Kind == indexNativeTool:
		replaced = func() *gorm.DB {
			return lane().Where("kind = ? AND tool = ? AND content = ?", d.Kind, d.Tool, d.Content)
		}
	case d.Kind == indexNativeClassification:
		replaced = func() *gorm.DB { return lane().Where("kind = ?", d.Kind) }
	}
	if d.Kind == indexNativeTool || d.Kind == indexNativeClassification {
		if superseded, err := laterDisplayExists(replaced(), d.NativeCursor); err != nil || superseded {
			return err
		}
		if err := replaced().Where("native_cursor < ?", d.NativeCursor).Delete(&displayPosition{}).Error; err != nil {
			return err
		}
		if d.Kind == indexNativeClassification {
			// Once the lane is explicitly classified, a preceding replacement
			// also supersedes any formerly separate commentary in that lane.
			var boundary displayPosition
			if err := lane().Where("lane_text").Where("kind IN ?", []indexKind{indexNativeTextReplace, indexNativeTerminal}).
				Order("native_cursor DESC").Limit(1).Find(&boundary).Error; err != nil {
				return err
			}
			if boundary.NativeCursor > 0 {
				if err := lane().Where("lane_text AND native_cursor < ?", boundary.NativeCursor).
					Delete(&displayPosition{}).Error; err != nil {
					return err
				}
			}
		}
	}
	return db.Clauses(clause.OnConflict{DoNothing: true}).Create(&d).Error
}

func laterDisplayExists(query *gorm.DB, cursor int64) (bool, error) {
	var winner displayPosition
	err := query.Select("native_cursor").Where("native_cursor > ?", cursor).Limit(1).Find(&winner).Error
	return winner.NativeCursor > 0, err
}

func (i *streamIndex) displayForMessages(refs []int64) (map[int64][]displayPosition, error) {
	out := make(map[int64][]displayPosition, len(refs))
	if len(refs) == 0 {
		return out, nil
	}
	err := i.query(func(db *gorm.DB) error {
		const batch = 64
		for start := 0; start < len(refs); start += batch {
			end := min(start+batch, len(refs))
			var sql strings.Builder
			args := make([]any, 0, (end-start)*2)
			for j, ref := range refs[start:end] {
				if j > 0 {
					sql.WriteString(" UNION ALL ")
				}
				sql.WriteString("SELECT * FROM conversation_display WHERE stream = ? AND message_ref = ?")
				args = append(args, i.coverage.Stream, ref)
			}
			sql.WriteString(" ORDER BY message_ref, \"order\", sub_order")
			var rows []displayPosition
			if err := db.Raw(sql.String(), args...).Scan(&rows).Error; err != nil {
				return err
			}
			for _, row := range rows {
				out[row.MessageRef] = append(out[row.MessageRef], row)
			}
		}
		return nil
	})
	return out, err
}
