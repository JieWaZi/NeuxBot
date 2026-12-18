package controllers

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// MainConversationStore 是主会话业务复用的身份、来源与发言仓储。
type MainConversationStore interface {
	Ensure(ctx context.Context, kind, id string) (models.MainConversation, error)
	EnsureTeamConversation(ctx context.Context, teamID, conversationID string) (models.MainConversation, error)
	Get(ctx context.Context, id string) (models.MainConversation, error)
	ReserveWork(ctx context.Context, convID, wakerID, scope string) (models.MainConversationWork, error)
	ReplaceDefaultWork(ctx context.Context, previous models.MainConversationWork) (models.MainConversationWork, error)
	GuardPartnerQueue(ctx context.Context, conversationID, chatID string) error
	PublishPartnerDefaultChanged(ctx context.Context, conversation models.MainConversation)
	FindScopedWork(ctx context.Context, convID, wakerID, scope string) (models.MainConversationWork, error)
	ReserveExactWork(ctx context.Context, convID, wakerID, scope, chatID string) (models.MainConversationWork, error)
	FindWork(ctx context.Context, id string) (models.MainConversationWork, bool, error)
	Work(ctx context.Context, id string) (models.MainConversationWork, error)
	Message(ctx context.Context, convID, msgID string) (models.MainConversationMessage, error)
	VisibleMessageContent(ctx context.Context, convID, messageID string, offset, limit int) (string, error)
	FindMessage(ctx context.Context, convID, msgID string) (models.MainConversationMessage, bool, error)
	FindWorkflowInput(ctx context.Context, conversationID, chatID, executionID string) (models.MainConversationMessage, error)
	HasAutomaticTaskReceipt(ctx context.Context, conversationID, chatID, executionID string) (bool, error)
	HasWorkerDispatch(ctx context.Context, conversationID, chatID, executionID string) (bool, error)
	HasDispatchResponse(ctx context.Context, conversationID, chatID, executionID string) (bool, error)
	UndeliveredDispatchInput(ctx context.Context, conversationID, chatID, executionID string) (string, error)
	DefaultReplyTarget(ctx context.Context, msg models.MainConversationMessage) (string, error)
	PublicExecutionInputs(ctx context.Context, conversationID, chatID, executionID string) ([]models.MainConversationMessage, error)
	HasDispatchFailureReply(ctx context.Context, message models.MainConversationMessage) (bool, error)
	HasDispatchReturnWake(ctx context.Context, assignment, answer models.MainConversationMessage) (bool, error)
	HasCommittedPrivateInput(ctx context.Context, work models.MainConversationWork, executionID string) (bool, error)
	FindPublishedBody(ctx context.Context, convID, chatID, executionID, content string) (models.MainConversationMessage, error)
	ConfirmWorkReportPublication(ctx context.Context, message models.MainConversationMessage, kind, id string) (models.MainConversationMessage, error)
	FindAppendReceipt(ctx context.Context, msg models.MainConversationMessage, implicitReply bool) (models.MainConversationMessage, bool, error)
	HasVisibleMessageAfter(ctx context.Context, conversationID string, sequence int64) (bool, error)
	Append(ctx context.Context, msg models.MainConversationMessage, kind, id string) (models.MainConversationMessage, bool, error)
	// AppendPartnerReply 只向仍保留原发件记录的会话追加回信。
	AppendPartnerReply(ctx context.Context, senderID string, reply models.MainConversationMessage) error
	Messages(ctx context.Context, id string, before int64, limit int) ([]models.MainConversationMessage, bool, error)
	ToolMessages(ctx context.Context, id string, before int64, limit, contentBytes int) ([]models.MainConversationMessage, bool, error)
	DefaultMessages(ctx context.Context, id string, before int64, limit int) ([]models.MainConversationMessage, bool, error)
	LatestRouterExchange(ctx context.Context, conversationID string, before int64, defaultConversation bool) (models.MainConversationMessage, error)
	HasPromotedRouterReply(ctx context.Context, conversationID, questionID string, defaultConversation bool) (bool, error)
	WorkRoutingRequests(ctx context.Context, conversationID string, ids []string) ([]models.MainConversationMessage, error)
	WorkRoutingReservations(ctx context.Context, conversationID string, owners []string, defaultConversation bool, limit int) ([]models.MainConversationInput, error)
	WorkRoutingReservation(ctx context.Context, conversationID, ticketID string, defaultConversation bool) (models.MainConversationInput, error)
	ConfirmUserAdmission(ctx context.Context, pending models.MainConversationMessage, kind, id string) (models.MainConversationMessage, error)
	PendingUserAdmissions(ctx context.Context, conversationID, after string, limit int) ([]models.MainConversationMessage, error)
	OwnedWorkSources(ctx context.Context, conversationID string, candidates []string) ([]models.MainConversationWork, error)
	ActiveWork(ctx context.Context, conversationID string) ([]models.MainConversationActivity, error)
	UnansweredFailures(ctx context.Context, conversationID string, page []models.MainConversationMessage) (map[string]MainConversationFailureCandidate, error)
	RemoveMessage(ctx context.Context, conversation models.MainConversation, messageID string) error
	WorkInputTriggers(ctx context.Context, work models.MainConversationWork, inputIDs []string) ([]models.MainConversationMessage, error)
	WorkPublications(ctx context.Context, work models.MainConversationWork, executionIDs []string) ([]models.MainConversationMessage, error)
	InitializeReadingBaseline(ctx context.Context, reader string) error
	ReadingCursor(ctx context.Context, reader, conversationID string) (models.MainConversationReadCursor, error)
	Reading(ctx context.Context, reader, conversationID string) (models.MainConversationReadingState, error)
	MarkRead(ctx context.Context, reader, conversationID, messageID string, generation int64, intent constants.ReadingIntent) error
	MarkReadForBoard(ctx context.Context, reader, conversationID, messageID string, generation int64) (bool, error)
	MarkUnread(ctx context.Context, reader, conversationID, messageID string, generation int64) error
}

// MainConversationController 保存并检索主会话、范围绑定与有序公开消息。
type MainConversationController struct {
	// db 提供当前事务的默认数据库连接。
	db *gorm.DB
	// transaction 保证会话创建与阅读游标更新的原子性。
	transaction TransactionController
}

// NewMainConversationController 建立使用同一业务数据库的主会话仓储。
func NewMainConversationController(db *gorm.DB) *MainConversationController {
	return &MainConversationController{db: db, transaction: NewTransactionController(dbhelper.NewGormTransactionManager(db))}
}

// Ensure 为同一主体建立唯一会话，并返回并发请求共同持有的地址。
func (c *MainConversationController) Ensure(ctx context.Context, kind, id string) (models.MainConversation, error) {
	return c.ensure(ctx, kind, id, "")
}

// EnsureTeamConversation 为团队的独立页签预留公开地址。
func (c *MainConversationController) EnsureTeamConversation(ctx context.Context, teamID, conversationID string) (models.MainConversation, error) {
	return c.ensure(ctx, "team", teamID, conversationID)
}

func (c *MainConversationController) ensure(ctx context.Context, kind, id, scope string) (models.MainConversation, error) {
	if ctx.Value(databaseTransactionKey{}) == nil {
		var row models.MainConversation
		err := c.transaction.Transaction(ctx, func(tx context.Context) error {
			var err error
			row, err = c.ensure(tx, kind, id, scope)
			return err
		})
		return row, err
	}
	db := controllerDB(ctx, c.db)
	filter := db.Where("subject_type = ? AND subject_id = ? AND scope_id = ?", kind, id, scope)
	var row models.MainConversation
	if err := filter.Limit(1).Find(&row).Error; err != nil {
		return row, databaseError("find_main_conversation", id, err)
	}
	if row.ID != "" {
		if row.RemovedAt != 0 {
			return row, mainConversationNotFound(row.ID)
		}
		return row, nil
	}
	row = models.MainConversation{ID: scope, SubjectType: kind, SubjectID: id, ScopeID: scope}
	if scope == "" {
		row.ID = util.New()
	}
	res := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&row)
	if res.Error != nil {
		return row, databaseError("ensure_main_conversation", id, res.Error)
	}
	if res.RowsAffected == 0 {
		row = models.MainConversation{}
		if err := filter.Limit(1).Find(&row).Error; err != nil {
			return row, databaseError("resolve_main_conversation", id, err)
		}
		if row.ID == "" || row.RemovedAt != 0 {
			return row, mainConversationNotFound(scope)
		}
	} else if err := c.createReadingCursor(ctx, constants.LocalReaderID, row.ID); err != nil {
		return row, err
	}
	return row, nil
}

// Get 读取一条已存在的公开会话。
func (c *MainConversationController) Get(ctx context.Context, id string) (models.MainConversation, error) {
	var row models.MainConversation
	if err := controllerDB(ctx, c.db).Where("id = ? AND removed_at = 0", id).Limit(1).Find(&row).Error; err != nil {
		return row, databaseError("get_main_conversation", id, err)
	}
	if row.ID == "" {
		return row, mainConversationNotFound(id)
	}
	return row, nil
}

func mainConversationNotFound(id string) error {
	return status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": id})
}

// publicSubjectConversationID 只读取原有主会话，删除过程不能新建地址。
func publicSubjectConversationID(db *gorm.DB, kind, id string) (string, error) {
	var row models.MainConversation
	if err := db.Select("id").Where("subject_type = ? AND subject_id = ? AND scope_id = ''", kind, id).Limit(1).Find(&row).Error; err != nil {
		return "", databaseError("find_subject_conversation", id, err)
	}
	return row.ID, nil
}

// deleteMainConversation 在主体删除的同一事务内清除公开历史、发布回执和来源资格。
func deleteMainConversation(db *gorm.DB, kind, id string) error {
	var conversationIDs []string
	if err := db.Model(&models.MainConversation{}).Where("subject_type = ? AND subject_id = ?", kind, id).
		Pluck("id", &conversationIDs).Error; err != nil {
		return databaseError("find_subject_conversations", id, err)
	}
	for _, conversationID := range conversationIDs {
		if err := deleteMainConversationData(db, conversationID); err != nil {
			return err
		}
		if err := db.Where("id = ?", conversationID).Delete(&models.MainConversation{}).Error; err != nil {
			return databaseError("delete_main_conversation", conversationID, err)
		}
	}
	return nil
}

func deleteMainConversationData(db *gorm.DB, convID string) error {
	var err error
	if err = deleteWorkTickets(db, models.WorkTicket{OriginKind: constants.WorkTicketOriginMain, OriginID: convID}, convID); err != nil {
		return err
	}
	if err = db.Where("conversation_id = ?", convID).Delete(&models.MainConversationInput{}).Error; err != nil {
		return databaseError("delete_main_conversation_inputs", convID, err)
	}
	if err = db.Where("conversation_id = ?", convID).Delete(&models.MainConversationMessage{}).Error; err != nil {
		return databaseError("delete_main_messages", convID, err)
	}
	if err = db.Where("conversation_id = ?", convID).Delete(&models.MainConversationWork{}).Error; err != nil {
		return databaseError("delete_main_work", convID, err)
	}
	if err = db.Where("conversation_id = ?", convID).Delete(&models.MainConversationReadCursor{}).Error; err != nil {
		return databaseError("delete_main_read_cursor", convID, err)
	}
	return nil
}

// SubjectConversationID 只查看现有公开会话的地址，不为列表读取创建记录。
func (c *MainConversationController) SubjectConversationID(ctx context.Context, kind, id string) (string, error) {
	return publicSubjectConversationID(controllerDB(ctx, c.db), kind, id)
}
