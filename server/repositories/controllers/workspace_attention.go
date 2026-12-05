package controllers

import (
	"context"
	"encoding/json"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

const automaticMainReportHrefPrefix = "/chat/main/"

// 自动运行的公开报告由主会话游标管理。静默结算只保留原运行历史。
const automaticResultInHistory = `(report_state = 'quiet' OR
 (report_state = 'delivered' AND report_href GLOB '` + automaticMainReportHrefPrefix + `*'))`

// 主会话报告结算前暂缓桌面提醒。报告不可用时，仍可提醒原成果。
const automaticReportOwnsNotification = `(` + automaticResultInHistory + ` OR (report_state = 'pending'
 AND COALESCE(json_extract(configuration, '$.reportDestination'), '') = '` + string(constants.AutomaticReportDestinationMainConversation) + `'))`

// 自动任务的来源 Chat 不在普通历史中。只核对这些会话的最新可读执行，保留后续答复。
func automaticChatResultInHistory(chatIDColumn string) string {
	return `CASE WHEN reading.hidden_from_waker_history THEN EXISTS (SELECT 1 FROM automatic_runs
  WHERE chat_id = ` + chatIDColumn + ` AND thread_id = '' AND ` + automaticResultInHistory + `
   AND execution_id <> '' AND execution_id = (
    SELECT execution_id FROM chat_readable_messages
    WHERE chat_id = ` + chatIDColumn + ` AND order_sequence = reading.latest_readable_sequence))
 ELSE 0 END`
}

var unreadBoardChat = "latest_readable_sequence > through_sequence AND NOT " + automaticChatResultInHistory("reading.chat_id")

func boardChatScope(db *gorm.DB, branch, reader string, q WorkBoardQuery) *gorm.DB {
	base := workBoardScope(db.Table("(?) board", db.Raw(branch)), q)
	if len(q.IsolatedChats) > 0 {
		ids, _ := json.Marshal(q.IsolatedChats)
		base = base.Where("chat_id NOT IN (SELECT value FROM json_each(?))", string(ids))
	}
	return db.Table("(?) reading", base.Select("board.*, (SELECT through_sequence FROM chat_read_cursors WHERE reader_id=? AND chat_id=board.chat_id) AS through_sequence", reader))
}

func boardUnreadRunScope(db *gorm.DB, branch, reader string, kind constants.RunOwnerKind, q WorkBoardQuery) *gorm.DB {
	return workBoardScope(db.Table("(?) board", db.Raw(branch)), q).
		Where("NOT EXISTS (SELECT 1 FROM run_view_marks WHERE reader_id=? AND owner_kind=? AND owner_id=board.owner_id)", reader, kind)
}

const workBoardViewableRunSelect = workBoardRunSelect + " AND " + workflowRunResultAvailableSQL

func boardUnreadRuns(db *gorm.DB, reader string, q WorkBoardQuery) []*gorm.DB {
	return []*gorm.DB{
		boardUnreadRunScope(db, workBoardViewableRunSelect, reader, constants.RunOwnerKindWorkflowRun, q),
		boardUnreadRunScope(db, workBoardAutomaticSelect+" AND NOT "+automaticResultInHistory, reader, constants.RunOwnerKindAutomaticRun, q),
	}
}

func boardUnreadScopes(db *gorm.DB, reader string, q WorkBoardQuery) []*gorm.DB {
	return append([]*gorm.DB{
		boardChatScope(db, workBoardChatSelect, reader, q).Where(unreadBoardChat),
	}, boardUnreadRuns(db, reader, q)...)
}

// MissingReading 检查范围内是否存在尚无阅读基线的公开 Chat。
func (c *workBoardController) MissingReading(ctx context.Context, reader string, q WorkBoardQuery) (bool, error) {
	db := controllerDB(ctx, c.db)
	var missing bool
	if err := db.Raw("SELECT EXISTS(?)", boardChatScope(db, workBoardChatSelect, reader, q).Select("1").Where("through_sequence IS NULL")).Scan(&missing).Error; err != nil {
		return false, databaseError("check_board_reading_baseline", "", err)
	}
	if missing {
		return true, nil
	}
	return mainBoardMissingReading(db, reader, q)
}

// ReadingChatIDs 只在投影健康异常时定位受到影响的原会话范围。
func (c *workBoardController) ReadingChatIDs(ctx context.Context, q WorkBoardQuery) ([]string, error) {
	db := controllerDB(ctx, c.db)
	ids := []string{}
	if err := workBoardScope(db.Table("(?) board", db.Raw(workBoardChatSelect)), q).Pluck("chat_id", &ids).Error; err != nil {
		return nil, databaseError("list_board_reading_scope", "", err)
	}
	return ids, nil
}

// HasAttention 只定位第一份原待办或未读，不加载消息正文、边界或展示列表。
func (c *workBoardController) HasAttention(ctx context.Context, reader string, q WorkBoardQuery) (models.WorkspaceAttentionSnapshot, error) {
	db := controllerDB(ctx, c.db)
	var value models.WorkspaceAttentionSnapshot
	missing, err := c.MissingReading(ctx, reader, q)
	if err != nil {
		return value, err
	}
	if missing {
		value.IncompleteReason = "isolated"
	}
	for _, source := range boardUnreadScopes(db, reader, q) {
		if err := db.Raw("SELECT EXISTS(?)", source.Select("1")).Scan(&value.HasUnread).Error; err != nil {
			return value, databaseError("check_board_unread", "", err)
		}
		if value.HasUnread {
			break
		}
	}
	if !value.HasUnread {
		if err := db.Raw("SELECT EXISTS(?)", boardMainUnreadScope(db, reader, q).Select("1")).Scan(&value.HasUnread).Error; err != nil {
			return value, databaseError("check_main_board_unread", "", err)
		}
	}
	err = c.walkAttention(ctx, time.Now().UnixMilli(), boardAttentionScope{}, false, func(a models.WorkBoardAttention) error {
		if boardAttentionMatches(a, q) {
			value.HasAction = true
			return io.EOF
		}
		return nil
	})
	if err == io.EOF {
		err = nil
	}
	return value, err
}

// ReadingMetrics 在 SQLite 统计指标，跳过已读会话的消息范围计数。
func (c *workBoardController) ReadingMetrics(ctx context.Context, reader string, q WorkBoardQuery) (models.AttentionMetrics, bool, error) {
	db := controllerDB(ctx, c.db)
	var value models.AttentionMetrics
	var row struct {
		// UnreadChatCount 是范围内有未读消息的公开会话数。
		UnreadChatCount int64
		// UnreadMessageCount 是公开会话游标之后的合格消息数。
		UnreadMessageCount int64
		// RunningChatCount 是正在运行的公开会话数。
		RunningChatCount int64
		// Missing 表示范围内有公开会话缺少阅读基线。
		Missing bool
	}
	columns := `COALESCE(SUM(` + unreadBoardChat + `),0) AS unread_chat_count,
COALESCE(SUM(CASE WHEN ` + unreadBoardChat + ` THEN (SELECT COUNT(*) FROM chat_readable_messages WHERE chat_id=reading.chat_id AND order_sequence>reading.through_sequence) ELSE 0 END),0) AS unread_message_count,
COALESCE(SUM(activity='running'),0) AS running_chat_count,
COALESCE(MAX(through_sequence IS NULL),0) AS missing`
	if err := boardChatScope(db, workBoardChatSelect, reader, q).Select(columns).Scan(&row).Error; err != nil {
		return value, false, databaseError("count_board_reading", "", err)
	}
	value.UnreadChatCount = row.UnreadChatCount
	value.UnreadMessageCount = row.UnreadMessageCount
	value.RunningChatCount = row.RunningChatCount
	missing := row.Missing
	var main struct {
		// Conversations 是至少有一条未读公开发言的主会话数。
		Conversations int64
		// Messages 是这些主会话阅读边界之后的公开发言数。
		Messages int64
	}
	if err := boardMainUnreadScope(db, reader, q).
		Select("COUNT(*) AS conversations, COALESCE(SUM(" + boardMainUnreadCount + "),0) AS messages").Scan(&main).Error; err != nil {
		return value, missing, databaseError("count_main_board_reading", "", err)
	}
	value.UnreadChatCount += main.Conversations
	value.UnreadMessageCount += main.Messages
	if !missing {
		var err error
		missing, err = mainBoardMissingReading(db, reader, q)
		if err != nil {
			return value, false, err
		}
	}
	value.AwaitingViewWorkCount = value.UnreadChatCount
	for _, source := range boardUnreadRuns(db, reader, q) {
		var count int64
		if err := source.Count(&count).Error; err != nil {
			return value, missing, databaseError("count_board_unviewed_runs", "", err)
		}
		value.AwaitingViewWorkCount += count
	}
	return value, missing, nil
}

// AwaitingView 先选择跨来源的窄身份窗口，再补齐本页展示信息。
func (c *workBoardController) AwaitingView(ctx context.Context, reader string, q WorkBoardQuery) ([]models.WorkBoardEntry, error) {
	db := controllerDB(ctx, c.db)
	sources := append(boardUnreadScopes(db, reader, q), boardMainUnreadScope(db, reader, q))
	kinds := append(slices.Clone(workBoardKinds), constants.WorkOwnerKindMainConversation)
	parts := make([]string, 0, len(sources))
	args := make([]any, 0, len(sources))
	for i, source := range sources {
		if !boardKindMatchesSource(kinds[i], q.Source) {
			continue
		}
		source = boardSeek(source, q, kinds[i], "updated_at", "owner_id").Select("owner_kind,owner_id,updated_at")
		if q.Offset == 0 {
			source = source.Order("updated_at DESC,owner_id DESC").Limit(q.Limit + 1)
		}
		parts = append(parts, "SELECT * FROM (?)")
		args = append(args, source)
	}
	var keys []models.WorkBoardEntry
	if err := db.Table("(?) candidates", db.Raw(strings.Join(parts, " UNION ALL "), args...)).Order("updated_at DESC,owner_kind DESC,owner_id DESC").Offset(q.Offset).Limit(q.Limit + 1).Find(&keys).Error; err != nil {
		return nil, databaseError("seek_board_awaiting_view", "", err)
	}
	return c.attachWorkEntries(ctx, keys)
}

// AttachReadings 只为传入的工作窗口补齐公开消息的阅读边界。
func (c *workBoardController) AttachReadings(ctx context.Context, reader string, entries []models.WorkBoardEntry, isolated []string) (map[string]models.ChatReadingState, error) {
	ids := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.ChatID != "" && !slices.Contains(isolated, entry.ChatID) {
			ids = append(ids, entry.ChatID)
		}
	}
	db := controllerDB(ctx, c.db)
	columns := "id, CASE WHEN " + automaticChatResultInHistory("reading.id") + " THEN 0 ELSE latest_readable_sequence END AS latest_readable_sequence"
	rows, err := readRelatedRows[models.Chat](db.Table("chats AS reading"), "id", columns, ids)
	if err != nil {
		return nil, err
	}
	readings, err := NewChatReadingController(c.db).Readings(ctx, reader, rows)
	if err != nil {
		return nil, err
	}
	for i := range entries {
		reading := readings[entries[i].ChatID]
		entries[i].UnreadMessageCount = reading.UnreadMessageCount
		entries[i].FirstUnreadMessageID = reading.FirstUnreadMessageID
		entries[i].LatestReadableMessageID = reading.LatestReadableMessageID
		entries[i].UnreadGeneration = reading.UnreadGeneration
	}
	return readings, attachMainBoardReadings(db, reader, entries)
}

// MainConversationSubjectActivity 是主会话在原主体侧栏中的活动摘要。
type MainConversationSubjectActivity struct {
	// SubjectType 区分活动所属伙伴或团队。
	SubjectType string
	// RunningCount 是正在运行且没有待答请求的工作来源数。
	RunningCount int64
	// HasPendingInput 表示主会话有待交接的输入或待继续的委派工作。
	HasPendingInput bool
}

// MainConversationSubjectUnread 是同次读取获得的主会话未读数和阅读代次。
type MainConversationSubjectUnread struct {
	// Count 是主会话中合格的未读发言数。
	Count int64
	// UnreadGeneration 是当前主会话的手动未读代次。
	UnreadGeneration int64
}

// ExecutorAttentionFacts 保存指定执行对象的公开会话与原有效请求。
type ExecutorAttentionFacts struct {
	// MainWorkCounts 按公开主体统计仍在执行的工作来源。
	MainWorkCounts map[string]MainConversationSubjectActivity
	// MainUnread 是各主体的主会话未读数及阅读代次。
	MainUnread map[string]MainConversationSubjectUnread
	// MainPreviews 是各主体的最近公开消息摘要。
	MainPreviews map[string]*models.MainConversationPreview
	// Chats 是该执行对象范围内可见的会话容器。
	Chats []models.WorkBoardEntry
	// Readings 以公开 Chat 标识映射可验证的阅读状态。
	Readings map[string]models.ChatReadingState
	// Requests 保留原有效请求及其精确定位。
	Requests []models.WorkBoardAttention
}

// ExecutorAttentionFacts 读取指定执行对象的关注摘要所需原事实。
func (c *workBoardController) ExecutorAttentionFacts(ctx context.Context, reader string, executors, isolated []string) (ExecutorAttentionFacts, error) {
	var value ExecutorAttentionFacts
	if len(executors) == 0 {
		return value, nil
	}
	db := controllerDB(ctx, c.db)
	// 工作流创作会话在看板保留原入口，伙伴导航只聚合自己的会话。
	if err := db.Table("(?) board", db.Raw(workBoardChatSelect)).Where("executor_id IN ? AND workflow_id = ''", executors).Find(&value.Chats).Error; err != nil {
		return value, databaseError("list_executor_attention_chats", "", err)
	}
	var err error
	value.MainWorkCounts, err = mainWorkCounts(db, executors)
	if err != nil {
		return value, err
	}
	value.MainUnread, value.MainPreviews, err = mainBoardSubjectReading(db, reader, executors)
	if err != nil {
		return value, err
	}
	value.Readings, err = c.AttachReadings(ctx, reader, value.Chats, isolated)
	if err != nil {
		return value, err
	}
	ids := make(map[string]bool, len(executors))
	for _, id := range executors {
		ids[id] = true
	}
	scope := WorkBoardQuery{IsolatedChats: isolated}
	err = c.walkAttention(ctx, time.Now().UnixMilli(), boardAttentionScope{executors: executors}, true, func(a models.WorkBoardAttention) error {
		if ids[a.ExecutorID] && boardAttentionMatches(a, scope) {
			value.Requests = append(value.Requests, a)
		}
		return nil
	})
	return value, err
}

// ResolveWorkRef 按统一可见性校验原工作身份。
func (c *workBoardController) ResolveWorkRef(ctx context.Context, ref models.WorkRef) (models.WorkBoardEntry, error) {
	var branch string
	switch ref.Kind {
	case constants.WorkOwnerKindChat:
		branch = workBoardChatSelect
	case constants.WorkOwnerKindTeamThread:
		return models.WorkBoardEntry{}, nil
	case constants.WorkOwnerKindWorkflowRun:
		branch = workBoardRunSelect
	case constants.WorkOwnerKindAutomaticRun:
		branch = workBoardAutomaticSelect
	case constants.WorkOwnerKindMainConversation:
		branch = workBoardMainConversationSelect
	default:
		return models.WorkBoardEntry{}, status_error.BadRequest
	}
	var value models.WorkBoardEntry
	db := controllerDB(ctx, c.db)
	res := db.Table("(?) board", db.Raw(branch)).Where("owner_id=?", ref.ID).Limit(1).Find(&value)
	if res.Error != nil {
		return value, databaseError("resolve_work_ref", ref.ID, res.Error)
	}
	return value, nil
}

// ResolveLiveOutcome 核验提醒归属，并排除已由报告承接的原执行结果。
func (c *workBoardController) ResolveLiveOutcome(ctx context.Context, work models.WorkRef, executionID string) (models.WorkBoardEntry, error) {
	db := controllerDB(ctx, c.db)
	var branch string
	switch work.Kind {
	case constants.WorkOwnerKindChat:
		branch = workBoardChatSelect
	case constants.WorkOwnerKindAutomaticRun:
		branch = workBoardAutomaticSelect + " AND NOT " + automaticReportOwnsNotification
	default:
		return c.ResolveWorkRef(ctx, work)
	}
	query := db.Table("(?) board", db.Raw(branch)).Where("owner_id = ?", work.ID)
	if work.Kind == constants.WorkOwnerKindChat && executionID != "" {
		report := db.Table("automatic_runs").Select("1").
			Where("chat_id = ? AND thread_id = '' AND execution_id = ?", work.ID, executionID).
			Where(automaticReportOwnsNotification)
		query = query.Where("NOT EXISTS (?)", report)
	}
	var value models.WorkBoardEntry
	if err := query.Limit(1).Find(&value).Error; err != nil {
		return value, databaseError("resolve_live_outcome", work.ID, err)
	}
	return value, nil
}

// ResolveWorkRefs 按来源批量解析仍可见的原容器。
func (c *workBoardController) ResolveWorkRefs(ctx context.Context, refs []models.WorkRef) (map[models.WorkRef]models.WorkBoardEntry, error) {
	keys := make([]models.WorkBoardEntry, 0, len(refs))
	for _, ref := range refs {
		switch ref.Kind {
		case constants.WorkOwnerKindChat, constants.WorkOwnerKindWorkflowRun, constants.WorkOwnerKindAutomaticRun, constants.WorkOwnerKindMainConversation:
			keys = append(keys, models.WorkBoardEntry{OwnerKind: ref.Kind, OwnerID: ref.ID})
		case constants.WorkOwnerKindTeamThread:
			continue
		default:
			return nil, status_error.BadRequest
		}
	}
	rows, err := c.attachWorkEntries(ctx, keys)
	if err != nil {
		return nil, err
	}
	byRef := make(map[models.WorkRef]models.WorkBoardEntry, len(rows))
	for _, row := range rows {
		byRef[models.WorkRef{Kind: row.OwnerKind, ID: row.OwnerID}] = row
	}
	return byRef, nil
}

// FindPendingRequest 校验并定位仍有效的原请求。
func (c *workBoardController) FindPendingRequest(ctx context.Context, lookup models.WorkBoardLiveEvent) (models.WorkBoardAttention, error) {
	if lookup.Work.Kind == constants.WorkOwnerKindTeamThread || lookup.RequestKind == "review" {
		return models.WorkBoardAttention{}, nil
	}
	at := time.Now().UnixMilli()
	db := controllerDB(ctx, c.db)
	chats, humans, operations := boardPendingQueries(db, at)
	var chatRows []models.Chat
	var humanRows []models.WorkflowHumanRequest
	var operationRows []models.WorkflowOperationRequest
	var err error
	switch {
	case lookup.ChatID != "":
		err = chats.Where("id = ? AND active_execution_id = ?", lookup.ChatID, lookup.ExecutionID).Find(&chatRows).Error
	case lookup.RequestKind == "input":
		err = humans.Where("id = ? AND run_id = ?", lookup.RequestID, lookup.ExecutionID).Find(&humanRows).Error
	case lookup.RequestKind == "approval":
		err = operations.Where("id = ? AND run_id = ?", lookup.RequestID, lookup.ExecutionID).Find(&operationRows).Error
	}
	if err != nil {
		return models.WorkBoardAttention{}, databaseError("find_pending_request", lookup.RequestID, err)
	}
	facts, err := c.attentionBatch(ctx, at, chatRows, humanRows, operationRows, true)
	if err != nil {
		return models.WorkBoardAttention{}, err
	}
	originalChat := lookup.ChatID != "" && lookup.Work.Kind == constants.WorkOwnerKindChat && lookup.Work.ID == lookup.ChatID
	originalRun := lookup.ChatID == "" && lookup.ExecutionID != "" && lookup.Work.Kind == constants.WorkOwnerKindWorkflowRun && lookup.Work.ID == lookup.ExecutionID
	for _, a := range facts {
		ownerMatches := originalChat || originalRun || a.OwnerID == lookup.Work.ID && a.OwnerKind == lookup.Work.Kind
		if ownerMatches && a.ChatID == lookup.ChatID && a.RequestID == lookup.RequestID && a.Kind == lookup.RequestKind && a.ExecutionID == lookup.ExecutionID && a.RequestFence == lookup.RequestFence {
			return a, nil
		}
	}
	return models.WorkBoardAttention{}, nil
}
