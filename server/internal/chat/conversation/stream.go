package conversation

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agent "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"gorm.io/gorm"
)

// streamSlot serializes authority access for one shard.
type streamSlot struct {
	// mu protects writes, recovery and reads of the same stream.
	mu sync.Mutex
	// indexes is the shared disk-backed positioning owner.
	indexes *indexDB
}

// diskRow is one version-2 semantic operation.
type diskRow struct {
	// Chat is a public conversation change.
	Chat *agent.ConversationChange `json:"c,omitempty"`
	// Fragment is a canonical native message change.
	Fragment *nativeFragment `json:"f,omitempty"`
	// DetachedInput is an admitted input without a public Chat.
	DetachedInput *agent.HostInput `json:"h,omitempty"`
	// Terminal is a canonical native terminal fact.
	Terminal *nativeTerminal `json:"t,omitempty"`
	// Purged preserves the cursor of a physically removed native record.
	Purged bool `json:"x,omitempty"`
}

// rowIndex 保存精确读取所需的定位信息。
type rowIndex struct {
	// Stream 是紧凑的日志流引用。
	Stream int64 `gorm:"primaryKey;autoIncrement:false;index:conversation_row_message,priority:1,where:message_ref <> 0 AND NOT display_link;index:conversation_row_display_link,priority:1,where:display_link;index:conversation_row_execution,priority:1,where:execution_ref <> 0;index:conversation_row_host,priority:1,where:host <> '';index:conversation_row_native,priority:1,where:native_ref <> 0"`
	// Cursor 是权威日志内的逻辑位置。
	Cursor int64 `gorm:"primaryKey;autoIncrement:false;index:conversation_row_message,priority:3;index:conversation_row_display_link,priority:3;index:conversation_row_execution,priority:3;index:conversation_row_host,priority:4;index:conversation_row_native,priority:5"`
	// Where 定位日志流中的原始 JSON 记录。
	Where location `gorm:"embedded;embeddedPrefix:loc_"`
	// At 是原始提交时间。
	At int64
	// Message 是索引写入前由权威日志提供的原消息标识。
	Message string `gorm:"-"`
	// MessageRef 紧凑引用公开消息锚点。
	MessageRef int64 `gorm:"index:conversation_row_message,priority:2;index:conversation_row_display_link,priority:2"`
	// Execution 是提供给索引写入的权威执行标识。
	Execution string `gorm:"-"`
	// ExecutionRef 紧凑引用执行定位点。
	ExecutionRef int64 `gorm:"index:conversation_row_execution,priority:2"`
	// Host 标识相关宿主输入。
	Host string `gorm:"index:conversation_row_host,priority:2"`
	// Native 是提供给索引写入的权威原生标识。
	Native []byte `gorm:"-"`
	// NativeRef 是本次原生调用或独立输入的首个游标。
	NativeRef int64 `gorm:"index:conversation_row_native,priority:2"`
	// LaneRef 是这条原生消息的首个游标。
	LaneRef int64 `gorm:"index:conversation_row_native,priority:4"`
	// Revision 是生产者分配的原生变更版本。
	Revision int64
	// DisplayLink 标记应从普通消息定位中排除的原生引用记录。
	DisplayLink bool
	// Tool 标识此记录影响的工具。
	Tool string
	// Kind 决定派生索引的投影方式。
	Kind indexKind `gorm:"index:conversation_row_host,priority:3;index:conversation_row_native,priority:3"`
	// ReviewAdmission 来自执行创建事实中的可信复盘标记。
	ReviewAdmission bool `gorm:"index:conversation_review_admission,where:review_admission = 1"`
	// Content 区分最终正文、工具和推理等部件。
	Content constants.RuntimeEventType
	// Adapter 以冻结会话和适配器标识定位持久输入。
	Adapter []byte `gorm:"index:conversation_row_adapter,where:adapter IS NOT NULL"`
	// ConsumedAdapters 提供此终态权威消费的输入，用于构建反向定位。
	ConsumedAdapters [][]byte `gorm:"-"`
	// PatchBase 定位前一个完整或增量工具快照。
	PatchBase int64
}

func (rowIndex) TableName() string { return "conversation_positions" }

type indexKind uint8

const (
	indexOther indexKind = iota
	indexUserMessage
	indexAssistantMessage
	indexTextReplace
	indexMessageComplete
	indexInherited
	indexExecutionCreated
	indexExecutionCompleted
	indexExecutionEnded
	indexBinding
	indexInput
	indexConsumption
	indexNativeTerminal
	indexNativeTextAppend
	indexNativeTextReplace
	indexNativeTool
	indexNativeEvent
	indexDetachedInput
	indexNativeClassification
	indexNativeToolOutput
	indexQuestionRequested
	indexQuestionResolved
	indexManagedResourceChange
	indexSourceModelChanged
	indexSteeringDecision
)

func contextError(ctx context.Context) error {
	switch ctx.Err() {
	case nil:
		return nil
	case context.DeadlineExceeded:
		return status_error.OperationTimeout
	default:
		return status_error.OperationCanceled
	}
}

func (s *streamSlot) load(ctx context.Context, path string, public bool) (*streamIndex, error) {
	if err := contextError(ctx); err != nil {
		return nil, err
	}
	rel, err := filepath.Rel(filepath.Dir(s.indexes.path), path)
	if err != nil {
		return nil, status_error.ChatLogError
	}
	idx := &streamIndex{db: s.indexes, ctx: ctx, coverage: streamCoverage{Path: rel}}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		s.indexes.markDirty(rel, false)
		return idx, nil
	}
	if err != nil {
		return nil, streamReadError(path, public, status_error.ChatLogError)
	}
	if !info.Mode().IsRegular() {
		return nil, streamReadError(path, public, status_error.ChatLogCorrupted)
	}
	if err := idx.loadCoverage(); err != nil {
		return nil, err
	}
	if idx.coverage.Stream != 0 && (!public || idx.coverage.QuestionsIndexed) &&
		idx.coverage.Size == info.Size() && idx.coverage.Stamp == info.ModTime().UnixNano() {
		s.indexes.markDirty(rel, false)
		return idx, nil
	}
	if err := idx.rebuild(path, public); err != nil {
		return nil, scopedStreamReadError(path, public, err)
	}
	s.indexes.markDirty(rel, false)
	return idx, nil
}

func scopedStreamReadError(path string, public bool, err error) error {
	if errors.Is(err, status_error.ChatLogError) || errors.Is(err, status_error.ChatLogCorrupted) {
		return streamReadError(path, public, err)
	}
	return err
}

// streamReadError limits the failure to the stream that actually failed to read.
func streamReadError(path string, public bool, err error) error {
	var chatID string
	if public {
		chatID = strings.TrimSuffix(filepath.Base(path), ".jsonl")
	}
	return &chatstorage.LogReadError{ChatID: chatID, Cause: err}
}

func (i *streamIndex) rebuild(path string, public bool) error {
	file, err := os.OpenFile(path, os.O_RDWR, 0600)
	if err != nil {
		return status_error.ChatLogError
	}
	defer file.Close()
	reader := bufio.NewReaderSize(file, 64<<10)
	var scanError error
	err = i.query(func(db *gorm.DB) error {
		return db.Transaction(func(tx *gorm.DB) error {
			coverage := streamCoverage{Path: i.coverage.Path, QuestionsIndexed: public, NativeInputsIndexed: !public}
			if i.coverage.Stream != 0 {
				if err := clearIndexStream(tx, i.coverage.Stream); err != nil {
					return err
				}
			}
			if err := tx.Create(&coverage).Error; err != nil {
				return err
			}
			info, err := scanStream(i.ctx, file, reader, path, public, func(rows []rowIndex, headers []batchHeader) error {
				if err := indexRows(tx, coverage.Stream, rows, headers); err != nil {
					return err
				}
				coverage.Version += int64(len(rows))
				for _, row := range rows {
					if row.Kind == indexBinding {
						coverage.Binding = row.Cursor
					}
				}
				return nil
			})
			if err != nil {
				scanError = err
				return err
			}
			coverage.Size, coverage.Stamp = info.Size(), info.ModTime().UnixNano()
			if err := tx.Model(&streamCoverage{}).Where("stream = ?", coverage.Stream).Updates(map[string]any{
				"size": coverage.Size, "stamp": coverage.Stamp, "version": coverage.Version, "binding": coverage.Binding,
			}).Error; err != nil {
				return err
			}
			i.coverage = coverage
			return nil
		})
	})
	if scanError != nil {
		if errors.Is(scanError, gorm.ErrDuplicatedKey) {
			return status_error.ChatLogCorrupted
		}
		if errors.Is(scanError, status_error.ChatLogCorrupted) || errors.Is(scanError, status_error.ChatLogError) {
			return scanError
		}
	}
	return err
}

func scanStream(ctx context.Context, file *os.File, reader *bufio.Reader, path string, public bool, visit func([]rowIndex, []batchHeader) error) (os.FileInfo, error) {
	var offset, version int64
	var rows []rowIndex
	var headers []batchHeader
	for {
		if err := contextError(ctx); err != nil {
			return nil, err
		}
		line, err := readLine(reader)
		if errors.Is(err, io.EOF) {
			if len(line) > 0 {
				if err := file.Truncate(offset); err != nil {
					return nil, status_error.ChatLogError
				}
			}
			// A failed prior fsync may have left a complete frame without a reply.
			if file.Sync() != nil || syncDirectory(filepath.Dir(path)) != nil {
				return nil, status_error.ChatLogError
			}
			break
		}
		if err != nil {
			return nil, err
		}
		first := len(rows)
		header, err := decodeBatch(line, offset, version, func(raw []byte, at location) error {
			var row diskRow
			if json.Unmarshal(raw, &row) != nil || !validDiskRow(row, public) {
				return status_error.ChatLogCorrupted
			}
			version++
			loc := describe(row, at, 0)
			loc.Cursor = version
			rows = append(rows, loc)
			return nil
		})
		if err != nil {
			return nil, err
		}
		for j := first; j < len(rows); j++ {
			rows[j].At = header.Receipt.RecordedAt
		}
		headers = append(headers, header)
		offset += int64(len(line))
		if len(rows) >= indexWriteBatch {
			if err := visit(rows, headers); err != nil {
				return nil, err
			}
			rows, headers = rows[:0], headers[:0]
		}
	}
	if err := visit(rows, headers); err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil {
		return nil, status_error.ChatLogError
	}
	return info, nil
}

func readLine(r *bufio.Reader) ([]byte, error) {
	line, err := r.ReadSlice('\n')
	if err == nil || errors.Is(err, io.EOF) {
		return line, err
	}
	out := append([]byte(nil), line...)
	for errors.Is(err, bufio.ErrBufferFull) {
		line, err = r.ReadSlice('\n')
		if len(line) > maxBatchBytes-len(out) {
			return nil, status_error.ChatLogCorrupted
		}
		out = append(out, line...)
	}
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, status_error.ChatLogError
	}
	return out, err
}

func (s *streamSlot) append(ctx context.Context, path string, idx *streamIndex, header batchHeader, rows []diskRow, payload [][]byte) error {
	if err := contextError(ctx); err != nil {
		return err
	}
	frame, positions, err := encodeBatch(header, payload, idx.size())
	if err != nil {
		return err
	}
	if err := makeDurableDirs(filepath.Dir(path)); err != nil {
		return err
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
	if err != nil {
		return status_error.ChatLogError
	}
	// A complete frame can survive an ambiguous sync error. Admission checks
	// recover this stream before trusting the inverse input index again.
	s.indexes.markDirty(idx.coverage.Path, true)
	n, writeErr := file.Write(frame)
	syncErr := file.Sync()
	closeErr := file.Close()
	if n != len(frame) || writeErr != nil || syncErr != nil || closeErr != nil {
		return status_error.ChatLogError
	}
	if idx.size() == 0 && syncDirectory(filepath.Dir(path)) != nil {
		return status_error.ChatLogError
	}
	info, err := os.Stat(path)
	if err != nil {
		return status_error.ChatLogError
	}
	additions := make([]rowIndex, 0, len(rows))
	for j, row := range rows {
		pos := describe(row, positions[j], header.Receipt.RecordedAt)
		pos.Cursor = header.Receipt.First + int64(j)
		additions = append(additions, pos)
	}
	// The authoritative commit has succeeded. Stale coverage forces the next access to rebuild.
	header.Where = rowLocation(idx.size(), frame[:positions[0].Offset-idx.size()])
	err = idx.publish(info, additions, header, rows[0].Chat != nil)
	s.indexes.markDirty(idx.coverage.Path, err != nil)
	return nil
}

func marshalRows(rows []diskRow) ([][]byte, [32]byte, error) {
	var size int
	hash := sha256.New()
	payload := make([][]byte, 0, len(rows))
	for _, row := range rows {
		raw, err := json.Marshal(row)
		if err != nil || len(raw) > maxBatchBytes-size {
			return nil, [32]byte{}, status_error.ChatLogRecordInvalid
		}
		size += len(raw)
		payload = append(payload, raw)
		_, _ = hash.Write(raw)
		_, _ = hash.Write([]byte{'\n'})
	}
	return payload, [32]byte(hash.Sum(nil)), nil
}

func readRaw(file io.ReaderAt, at location) ([]byte, error) {
	if at.Length <= 0 || at.Length > maxBatchBytes || at.Offset < 0 {
		return nil, status_error.ChatLogIndexCorrupted
	}
	body := make([]byte, at.Length)
	if _, err := file.ReadAt(body, at.Offset); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, status_error.ChatLogCorrupted
		}
		return nil, status_error.ChatLogError
	}
	if crc32.ChecksumIEEE(body) != at.Checksum {
		return nil, status_error.ChatLogCorrupted
	}
	return body, nil
}

func readDiskRow(file io.ReaderAt, at location) (diskRow, error) {
	var row diskRow
	body, err := readRaw(file, at)
	if err != nil {
		return row, err
	}
	if json.Unmarshal(body, &row) != nil {
		return row, status_error.ChatLogCorrupted
	}
	return row, nil
}

func makeDurableDirs(path string) error {
	if info, err := os.Stat(path); err == nil && info.IsDir() {
		return nil
	}
	parent := filepath.Dir(path)
	if parent == path {
		return status_error.ChatLogError
	}
	if err := makeDurableDirs(parent); err != nil {
		return err
	}
	if err := os.Mkdir(path, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return status_error.ChatLogError
	}
	return syncDirectory(parent)
}

func syncDirectory(path string) error {
	dir, err := os.Open(path)
	if err != nil {
		return status_error.ChatLogError
	}
	defer dir.Close()
	if err := dir.Sync(); err != nil {
		return status_error.ChatLogError
	}
	return nil
}
