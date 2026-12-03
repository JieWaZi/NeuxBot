package controllers

import (
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

// 工作看板的成果使用公开发言排序，来源 Chat 只负责执行过程与原待办。
const workBoardMainConversationSelect = `SELECT 'main_conversation' AS owner_kind, main.id AS owner_id, main.subject_id AS executor_id,
CASE main.subject_type WHEN 'team' THEN COALESCE(NULLIF(main.title, ''), (SELECT name FROM channels WHERE id=main.subject_id))
 ELSE (SELECT name FROM wakers WHERE id=main.subject_id) END AS title,
CASE main.subject_type WHEN 'team' THEN 'team' ELSE 'chat' END AS source,
CASE WHEN main.subject_type='team' THEN main.subject_id ELSE '' END AS channel_id,
main.scope_id AS conversation_id,
CASE WHEN main.subject_type='waker' THEN main.subject_id ELSE '' END AS waker_id,
'idle' AS activity, '' AS last_status,
COALESCE((SELECT created_at FROM main_conversation_messages WHERE conversation_id=main.id AND role='assistant' AND removed_at=0 ORDER BY sequence DESC LIMIT 1),0) AS updated_at
FROM main_conversations main
WHERE main.removed_at=0 AND (
  (main.subject_type='waker' AND EXISTS (SELECT 1 FROM wakers WHERE id=main.subject_id))
   OR (main.subject_type='team' AND EXISTS (SELECT 1 FROM channels WHERE id=main.subject_id)))`

const boardMainUnreadRange = ` FROM main_conversation_messages WHERE role='assistant' AND removed_at=0 AND conversation_id=reading.owner_id AND sequence>reading.through_sequence`
const boardMainUnreadCount = "(SELECT COUNT(*)" + boardMainUnreadRange + ")"

func boardMainReadingScope(db *gorm.DB, reader string, q WorkBoardQuery) *gorm.DB {
	board := workBoardScope(db.Table("(?) board", db.Raw(workBoardMainConversationSelect)), q)
	return db.Table("(?) reading", board.Select(`board.*,
 (SELECT through_sequence FROM main_conversation_read_cursors WHERE reader_id=? AND conversation_id=board.owner_id) AS through_sequence,
 (SELECT unread_generation FROM main_conversation_read_cursors WHERE reader_id=? AND conversation_id=board.owner_id) AS unread_generation`, reader, reader))
}

func boardMainUnreadScope(db *gorm.DB, reader string, q WorkBoardQuery) *gorm.DB {
	return boardMainReadingScope(db, reader, q).
		Where("EXISTS (SELECT 1" + boardMainUnreadRange + ")")
}

func mainBoardMissingReading(db *gorm.DB, reader string, q WorkBoardQuery) (bool, error) {
	var missing bool
	scope := boardMainReadingScope(db, reader, q).Select("1").Where(`through_sequence IS NULL AND EXISTS
 (SELECT 1 FROM main_conversation_messages WHERE role='assistant' AND removed_at=0 AND conversation_id=reading.owner_id)`)
	if err := db.Raw("SELECT EXISTS(?)", scope).Scan(&missing).Error; err != nil {
		return false, databaseError("check_main_board_reading_baseline", "", err)
	}
	return missing, nil
}

// mainBoardReading 保存分页窗口中的公开游标与未读边界。
type mainBoardReading struct {
	// OwnerID 是公开主会话标识。
	OwnerID string
	// Count 是游标之后的助手公开发言数。
	Count int64
	// First 是第一条未读公开消息标识。
	First string
	// Latest 是本次快照中最后一条未读公开消息标识。
	Latest string
	// Generation 是观察到的手动未读代次。
	Generation int64
}

func attachMainBoardReadings(db *gorm.DB, reader string, entries []models.WorkBoardEntry) error {
	mainIDs := []string{}
	for _, entry := range entries {
		if entry.OwnerKind == constants.WorkOwnerKindMainConversation {
			mainIDs = append(mainIDs, entry.OwnerID)
		}
	}
	byID := make(map[string]mainBoardReading, len(mainIDs))
	for start := 0; start < len(mainIDs); start += repositoryReadBatch {
		batch := mainIDs[start:min(start+repositoryReadBatch, len(mainIDs))]
		scope := db.Table("(?) reading", db.Table("main_conversation_read_cursors").
			Select("conversation_id AS owner_id, through_sequence, unread_generation AS generation").
			Where("reader_id=? AND conversation_id IN ?", reader, batch))
		var rows []mainBoardReading
		if err := scope.Select("owner_id, generation, " + boardMainUnreadCount + " AS count, " +
			"COALESCE((SELECT id" + boardMainUnreadRange + " ORDER BY sequence LIMIT 1),'') AS first, " +
			"COALESCE((SELECT id" + boardMainUnreadRange + " ORDER BY sequence DESC LIMIT 1),'') AS latest").Scan(&rows).Error; err != nil {
			return databaseError("read_main_board_boundaries", "", err)
		}
		for _, row := range rows {
			byID[row.OwnerID] = row
		}
	}
	for i := range entries {
		if entries[i].OwnerKind == constants.WorkOwnerKindMainConversation {
			reading := byID[entries[i].OwnerID]
			entries[i].UnreadMessageCount = reading.Count
			entries[i].FirstUnreadMessageID = reading.First
			entries[i].LatestReadableMessageID = reading.Latest
			entries[i].UnreadGeneration = reading.Generation
		}
	}
	return nil
}

// mainBoardSubjectReading 在同一批次读取主会话未读与最近可见消息身份，再按身份补齐有限正文。
func mainBoardSubjectReading(db *gorm.DB, reader string, subjects []string) (map[string]MainConversationSubjectUnread, map[string]*models.MainConversationPreview, error) {
	var rows []struct {
		// ExecutorID 是主会话的公开主体标识。
		ExecutorID string
		// MessageID 是主时间线可见的最后一条消息。
		MessageID string
		// MainConversationSubjectUnread 来自与未读计数相同的读取快照。
		MainConversationSubjectUnread `gorm:"embedded"`
	}
	messageID := mainTimelineMessages(db.Model(&models.MainConversationMessage{})).Select("id").
		Where("conversation_id = reading.owner_id AND removed_at = 0 AND admission_pending = 0").Order("sequence DESC").Limit(1)
	err := boardMainReadingScope(db, reader, WorkBoardQuery{}).Where("executor_id IN ? AND conversation_id = ''", subjects).
		Select("executor_id, unread_generation, "+boardMainUnreadCount+" AS count, (?) AS message_id", messageID).Scan(&rows).Error
	if err != nil {
		return nil, nil, databaseError("read_main_subject_reading", "", err)
	}
	counts := make(map[string]MainConversationSubjectUnread, len(rows))
	ids := make([]string, 0, len(rows))
	byID := make(map[string]string, len(rows))
	for _, row := range rows {
		if row.Count > 0 {
			counts[row.ExecutorID] = row.MainConversationSubjectUnread
		}
		if row.MessageID != "" {
			ids = append(ids, row.MessageID)
			byID[row.MessageID] = row.ExecutorID
		}
	}
	previews := make(map[string]*models.MainConversationPreview, len(ids))
	if len(ids) == 0 {
		return counts, previews, nil
	}
	var messages []models.MainConversationMessage
	const previewColumns = `id, created_at, substr(COALESCE(NULLIF(trim(content), ''),
		CASE WHEN json_valid(automatic_task_receipts) THEN json_extract(automatic_task_receipts, '$[0].name') END,
		''), 1, 480) AS content`
	if err := db.Select(previewColumns).Where("id IN ?", ids).Find(&messages).Error; err != nil {
		return nil, nil, databaseError("read_main_previews", "", err)
	}
	for _, message := range messages {
		previews[byID[message.ID]] = &models.MainConversationPreview{
			Text: strings.Join(strings.Fields(message.Content), " "), CreatedAt: message.CreatedAt,
		}
	}
	return counts, previews, nil
}
