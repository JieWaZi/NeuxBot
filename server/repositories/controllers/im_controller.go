package controllers

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	workflowdsl "github.com/JieWaZi/NeuxBot/server/internal/workflow/dsl"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// IMController 持久保存连接、聊天授权、耐久收件与独立投递事实。
type IMController interface {
	// Connections 枚举平台连接，不返回解密凭据。
	Connections(context.Context) ([]models.IMConnection, error)
	// ConnectionConfigurations 枚举平台运行及目标发现需要的连接字段。
	ConnectionConfigurations(context.Context) ([]models.IMConnection, error)
	// Connection 读取后台适配器需要的进程内凭据。
	Connection(context.Context, string) (models.IMConnection, error)
	// SaveConnection 按版本保存配置并加密新的凭据。
	SaveConnection(context.Context, models.IMConnection, int64) error
	// DeleteConnection 按版本删除连接、凭据及 IM 关联，保留内部对话。
	DeleteConnection(context.Context, string, int64, string) error
	// ConnectionDependencies 查询删除连接将影响的当前版本、活跃运行及待发送消息。
	ConnectionDependencies(context.Context, string) (models.IMConnectionDependencies, error)
	// ConnectionState 更新运行事实，不改变管理员配置版本。
	ConnectionState(context.Context, string, constants.IMConnectionState, string) error
	// SaveCursor 在收件事务中更新平台批次游标。
	SaveCursor(context.Context, string, string) error
	// Bindings 分页枚举已发现的聊天和授权状态。
	Bindings(context.Context, string, int, int) ([]models.IMBinding, int64, error)
	// Binding 返回指定聊天授权及进程内微信发送上下文。
	Binding(context.Context, string) (models.IMBinding, error)
	// DiscoverBinding 幂等发现聊天并刷新加密发送上下文，不改变授权。
	DiscoverBinding(context.Context, models.IMBinding) error
	// SaveBinding 保存管理员配置及对应的活动对话指针。
	SaveBinding(context.Context, models.IMBinding) error
	// SetBindingState 更新已保存配置的授权状态。
	SetBindingState(context.Context, string, constants.IMBindingState) error
	// SetBindingActiveLink 更新当前对话指针。
	SetBindingActiveLink(context.Context, string, string) error
	// SaveInbox 以平台消息身份去重提交输入。
	SaveInbox(context.Context, models.IMInbox) error
	// Inbox 按状态读取有界收件元数据，附件由 ReadInboxFiles 单独读取。
	Inbox(context.Context, constants.IMInboxState, int) ([]models.IMInbox, error)
	// InboxQueueUpperBound 读取本轮查询可覆盖的最后一个收件位置。
	InboxQueueUpperBound(context.Context) (int64, error)
	// InboxQueue 在本轮位置上界内读取可处理收件，不解密附件。
	InboxQueue(ctx context.Context, state constants.IMInboxState, after, through int64, limit int, commands bool) ([]IMInboxQueueEntry, error)
	// ReadInboxFiles 只解密选定的单条收件。公共密钥与数据库错误可重试。
	ReadInboxFiles(context.Context, *models.IMInbox) error
	// InboxIsRouted 核对所选收件是否仍等待接纳。
	InboxIsRouted(ctx context.Context, inboxID, linkID string) (bool, error)
	// PreserveInboxAdmissions 在删除 Chat 权威日志前补记仍待挂接的收件。
	PreserveInboxAdmissions(context.Context, []models.Execution) error
	// QuoteLink 只在同一授权聊天内定位被引用的输入或已发送消息。
	QuoteLink(context.Context, string, string) (string, error)
	// UpdateInbox 更新已冻结的路由和接纳事实。
	UpdateInbox(context.Context, models.IMInbox) error
	// Links 枚举一个授权聊天内的历史会话。
	Links(context.Context, string) ([]models.IMConversationLink, error)
	// ProjectionLinkIDs 按已提交的来源变化或启动对账分页读取可投递的关联身份。
	ProjectionLinkIDs(context.Context, events.Resource, string, int) ([]string, error)
	// ProjectionLink 读取单个关联的投递检查点。
	ProjectionLink(context.Context, string) (models.IMConversationLink, error)
	// ConversationConnections 定位聊天变化影响的 IM 会话列表。
	ConversationConnections(context.Context, []string) ([]string, error)
	// Link 读取冻结的会话配置和身份，不解码后台待定报告。
	Link(context.Context, string) (models.IMConversationLink, error)
	// SaveLink 建立预分配会话，不创建内部空 Chat。
	SaveLink(context.Context, models.IMConversationLink) error
	// CheckpointLink 提交安全投影游标和仍待决定的报告，不修改实际对话关系。
	CheckpointLink(context.Context, models.IMConversationLink) error
	// UpdateLink 只绑定真实内部关系，不覆盖后台投影游标。
	UpdateLink(context.Context, models.IMConversationLink) error
	// RetireAdmissionLink 只关闭仍由原队首和冻结来源拥有的标准关联。
	RetireAdmissionLink(context.Context, models.IMConversationLink, string) (bool, error)
	// MoveUnadmittedLinkInputs 将尾部从坏来源移至新关联，保持原收件和顺序。
	MoveUnadmittedLinkInputs(context.Context, models.IMInbox, string) error
	// CreateDelivery 依靠唯一请求身份提交一份冻结投递。
	CreateDelivery(context.Context, models.IMDelivery) error
	// Delivery 读取单份完整投递。
	Delivery(context.Context, string) (models.IMDelivery, error)
	// FindDelivery 对账调用者稳定请求身份。
	FindDelivery(context.Context, string) (models.IMDelivery, bool, error)
	// Deliveries 分页列出发送事实。
	Deliveries(context.Context, constants.IMDeliveryState, int, int) ([]models.IMDelivery, int64, error)
	// DeliveryQueueUpperBound 固定待发队列本轮扫描的结束位置。
	DeliveryQueueUpperBound(context.Context) (int64, error)
	// PendingDeliveryHeads 读取当前可处理的各目标队首，等待认证的目标不占批次。
	PendingDeliveryHeads(context.Context, []string, int64, int64, int) ([]IMDeliveryQueueEntry, error)
	// ClaimDelivery 只允许一次发送者领取仍等待的记录。
	ClaimDelivery(context.Context, string, int) (bool, error)
	// SaveDeliveryProgress 只提交仍由原尝试占用的投递结果。
	SaveDeliveryProgress(context.Context, models.IMDelivery) (bool, error)
	// UpdateDelivery 保存管理操作及未领取的投递状态。
	UpdateDelivery(context.Context, models.IMDelivery) error
	// RejectUnreadableDelivery 只结束仍等待同次领取的损坏记录，保留原载荷和收据。
	RejectUnreadableDelivery(context.Context, string, int) error
	// RecoverDeliveries 将异常退出时未确认的发送标记为结果不明。
	RecoverDeliveries(context.Context) error
}

// imController 在调用者事务内持久保存 IM 聚合。
type imController struct {
	// db 是未注入事务时使用的默认连接。
	db *gorm.DB
}

// IMInboxQueueEntry 包含收件及用于本进程公平轮询的查询位置。
type IMInboxQueueEntry struct {
	// IMInbox 是平台原始收件。
	models.IMInbox `gorm:"embedded"`
	// Position 是 SQLite 当前收件行的位置，仅作为进程内游标使用。
	Position int64
}

// IMDeliveryQueueEntry 包含待发记录的领取身份及本地扫描位置。
type IMDeliveryQueueEntry struct {
	// ID 是需要单独读取载荷的投递标识。
	ID string
	// BindingID 是控制该接收方发送顺序的聊天授权。
	BindingID string
	// Attempts 是查询时已知的领取次数。
	Attempts int
	// Position 是用于下一页查询的发送队列位置。
	Position int64
}

// IMConversationConfigurationError 标记已定位到单条会话关联的冻结配置读取失败。
type IMConversationConfigurationError struct {
	// LinkID 是配置不可读的原关联身份。
	LinkID string
}

func (e *IMConversationConfigurationError) Error() string {
	return status_error.IMConfigurationInvalid.Error()
}

func (e *IMConversationConfigurationError) Unwrap() error { return status_error.IMConfigurationInvalid }

// NewIMController 建立 IM 持久化边界。
func NewIMController(db *gorm.DB) IMController { return &imController{db: db} }

// Connections 枚举平台连接，不返回解密凭据。
func (c *imController) Connections(ctx context.Context) ([]models.IMConnection, error) {
	result := []models.IMConnection{}
	db := controllerDB(ctx, c.db)
	counts := db.Table("im_conversation_links AS links").
		Select("COUNT(*)").
		Where("links.binding_id IN (SELECT id FROM im_bindings WHERE connection_id = im_connections.id)").
		Where("EXISTS (SELECT 1 FROM chats WHERE id = links.chat_id)")
	err := db.Select("im_connections.*, (?) AS conversation_count", counts).
		Order("created_at ASC").Find(&result).Error
	if err != nil {
		return nil, databaseError("list_im_connections", "", err)
	}
	return result, nil
}

// ConnectionConfigurations 读取平台维护和目标发现所需的连接字段。
func (c *imController) ConnectionConfigurations(ctx context.Context) ([]models.IMConnection, error) {
	result := []models.IMConnection{}
	err := controllerDB(ctx, c.db).Select("id", "platform", "enabled", "keep_awake", "revision", "state", "error_code").
		Order("created_at ASC").Find(&result).Error
	if err != nil {
		return nil, databaseError("list_im_connection_configurations", "", err)
	}
	return result, nil
}

// Connection 读取后台适配器需要的进程内凭据。
func (c *imController) Connection(ctx context.Context, id string) (models.IMConnection, error) {
	var result models.IMConnection
	db := controllerDB(ctx, c.db)
	if err := db.Where("id = ?", id).First(&result).Error; err != nil {
		return result, imReadError("get_im_connection", id, err)
	}
	if result.CredentialCiphertext != "" {
		value, err := c.decrypt(db, result.CredentialCiphertext, id+"/credential")
		if err != nil {
			return result, err
		}
		result.Credential = value
	}
	return result, nil
}

// SaveConnection 按版本保存配置并加密新的凭据。
func (c *imController) SaveConnection(ctx context.Context, value models.IMConnection, revision int64) error {
	db := controllerDB(ctx, c.db)
	if value.Credential != "" {
		cipher, err := c.encrypt(db, value.Credential, value.ID+"/credential")
		if err != nil {
			return err
		}
		value.CredentialCiphertext = cipher
	}
	value.Revision = revision + 1
	if revision == 0 {
		if err := db.Create(&value).Error; err != nil {
			return databaseError("create_im_connection", value.ID, err)
		}
		publishCommittedEvent(ctx, c.db, "im", eventsResource("connection", value.ID), eventsResource(constants.IMConnectionConfigurationResourceKind, value.ID))
		return nil
	}
	result := db.Model(&models.IMConnection{}).Where("id = ? AND revision = ? AND (app_id = '' OR app_id = ?) AND (owner_id = '' OR owner_id = ?)", value.ID, revision, value.AppID, value.OwnerID).Updates(map[string]any{"name": value.Name, "enabled": value.Enabled, "keep_awake": value.KeepAwake, "app_id": value.AppID, "owner_id": value.OwnerID, "base_url": value.BaseURL, "credential_ciphertext": value.CredentialCiphertext, "revision": value.Revision})
	if result.Error != nil {
		return databaseError("update_im_connection", value.ID, result.Error)
	}
	if result.RowsAffected != 1 {
		return status_error.IMConfigurationConflict
	}
	publishCommittedEvent(ctx, c.db, "im", eventsResource("connection", value.ID), eventsResource(constants.IMConnectionConfigurationResourceKind, value.ID))
	return nil
}

// DeleteConnection 在调用者事务中清理连接聚合，不删除内部 Chat 或团队线程。
func (c *imController) DeleteConnection(ctx context.Context, id string, revision int64, confirmedDigest string) error {
	db := controllerDB(ctx, c.db)
	impact, err := c.ConnectionDependencies(ctx, id)
	if err != nil {
		return err
	}
	if impact.PendingDeliveries > 0 {
		return status_error.IMConnectionInUse
	}
	for _, reference := range impact.Workflows {
		if reference.RunID != "" {
			return status_error.IMConnectionInUse.WithParams(map[string]any{"dependencies": impact})
		}
	}
	if len(impact.Workflows) > 0 && confirmedDigest != impact.Digest {
		return status_error.IMConnectionHasWorkflowDependencies.WithParams(map[string]any{"dependencies": impact})
	}
	result := db.Where("id = ? AND revision = ?", id, revision).Delete(&models.IMConnection{})
	if result.Error != nil {
		return databaseError("delete_im_connection", id, result.Error)
	}
	if result.RowsAffected != 1 {
		return status_error.IMConfigurationConflict
	}
	bindings := db.Model(&models.IMBinding{}).Select("id").Where("connection_id = ?", id)
	if err := db.Where("binding_id IN (?)", bindings).Delete(&models.IMConversationLink{}).Error; err != nil {
		return databaseError("delete_im_links", id, err)
	}
	for _, model := range []any{&models.IMInbox{}, &models.IMDelivery{}, &models.IMBinding{}} {
		if err := db.Where("connection_id = ?", id).Delete(model).Error; err != nil {
			return databaseError("delete_im_association", id, err)
		}
	}
	publishCommittedChange(ctx, c.db, "im", eventsResource("connection", id))
	return nil
}

// ConnectionDependencies 从不可变 Go 程序识别真实发送目标；历史版本不占用可删除资源。
func (c *imController) ConnectionDependencies(ctx context.Context, id string) (models.IMConnectionDependencies, error) {
	result := models.IMConnectionDependencies{Workflows: []models.IMWorkflowDependency{}}
	if _, err := c.Connection(ctx, id); err != nil {
		return result, err
	}
	db := controllerDB(ctx, c.db)
	var bindings []models.IMBinding
	if err := db.Select("id").Where("connection_id = ?", id).Find(&bindings).Error; err != nil {
		return result, databaseError("connection_dependency_targets", id, err)
	}
	targets := map[string]bool{}
	for _, binding := range bindings {
		targets[binding.ID] = true
	}
	// 只分批读取当前定义及活跃运行引用的版本；历史源码不会进入内存。
	activeStatuses := []constants.WorkflowRunStatus{constants.WorkflowRunStatusQueued, constants.WorkflowRunStatusRunning, constants.WorkflowRunStatusWaiting, constants.WorkflowRunStatusRecovering, constants.WorkflowRunStatusCancelling}
	current := db.Model(&models.WorkflowDefinition{}).Select("current_revision_id")
	active := db.Model(&models.WorkflowRun{}).Select("revision_id").Where("status IN ?", activeStatuses)
	query := db.Model(&models.WorkflowRevision{}).Select("id,definition_id,manifest,bundle").Where("id IN (?) OR id IN (?)", current, active).Where("EXISTS (SELECT 1 FROM workflow_definitions WHERE id=workflow_revisions.definition_id)")
	if len(targets) > 0 {
		err := walkRepositoryRows(query, func(revisions []models.WorkflowRevision) error {
			dependencies, err := c.revisionIMTargetsBatch(ctx, revisions)
			if err != nil {
				return err
			}
			definitionIDs, revisionIDs := []string{}, []string{}
			matching := map[string][]workflowdsl.IMTargetDependency{}
			for _, revision := range revisions {
				seen := map[string]bool{}
				for _, dependency := range dependencies[revision.ID] {
					if targets[dependency.TargetID] && !seen[dependency.NodeID] {
						matching[revision.ID] = append(matching[revision.ID], dependency)
						seen[dependency.NodeID] = true
					}
				}
				if len(matching[revision.ID]) > 0 {
					definitionIDs = append(definitionIDs, revision.DefinitionID)
					revisionIDs = append(revisionIDs, revision.ID)
				}
			}
			definitions, err := readRelatedRows[models.WorkflowDefinition](db, "id", "id,title,current_revision_id", definitionIDs)
			if err != nil {
				return err
			}
			definitionByID := map[string]models.WorkflowDefinition{}
			for _, definition := range definitions {
				definitionByID[definition.ID] = definition
			}
			byRevision := map[string]models.WorkflowRevision{}
			for _, revision := range revisions {
				byRevision[revision.ID] = models.WorkflowRevision{ID: revision.ID, DefinitionID: revision.DefinitionID}
			}
			appendDependencies := func(revisionID, runID string) {
				revision := byRevision[revisionID]
				definition := definitionByID[revision.DefinitionID]
				for _, dependency := range matching[revisionID] {
					result.Workflows = append(result.Workflows, models.IMWorkflowDependency{DefinitionID: revision.DefinitionID, RevisionID: revision.ID, Title: definition.Title, NodeID: dependency.NodeID, Label: dependency.Label, RunID: runID})
				}
			}
			activeRevisions := map[string]bool{}
			if len(revisionIDs) > 0 {
				if err := walkRepositoryRows(db.Model(&models.WorkflowRun{}).Select("id,revision_id").Where("revision_id IN ? AND status IN ?", revisionIDs, activeStatuses), func(runs []models.WorkflowRun) error {
					for _, run := range runs {
						activeRevisions[run.RevisionID] = true
						appendDependencies(run.RevisionID, run.ID)
					}
					return nil
				}); err != nil {
					return err
				}
			}
			for _, revision := range revisions {
				if !activeRevisions[revision.ID] && definitionByID[revision.DefinitionID].CurrentRevisionID == revision.ID {
					appendDependencies(revision.ID, "")
				}
			}
			return nil
		})
		if err != nil {
			return result, err
		}
	}
	sort.Slice(result.Workflows, func(i, j int) bool {
		a, b := result.Workflows[i], result.Workflows[j]
		return a.DefinitionID+a.RevisionID+a.NodeID+a.RunID < b.DefinitionID+b.RevisionID+b.NodeID+b.RunID
	})
	if err := db.Model(&models.IMDelivery{}).Where("connection_id = ? AND state IN ?", id, []constants.IMDeliveryState{constants.IMDeliveryStatePending, constants.IMDeliveryStateSending}).Count(&result.PendingDeliveries).Error; err != nil {
		return result, databaseError("connection_pending_deliveries", id, err)
	}
	identity, err := requestidempotency.New(id, []any{id, result.Workflows})
	result.Digest = identity.Hash
	return result, err
}

// imDependencyNode 只保存解析后的资源引用，不缓存工作流源码和执行程序。
type imDependencyNode struct {
	// DefinitionID 用于拒绝跨定义引用不相干版本。
	DefinitionID string
	// Targets 是本版本直接引用的 IM 目标。
	Targets []workflowdsl.IMTargetDependency
	// Children 是需要继续解析的子工作流引用。
	Children []workflowdsl.ChildWorkflowDependency
}

// revisionIMTargetsBatch 按依赖层批量读取子版本；递归归并阶段不再访问数据库。
func (c *imController) revisionIMTargetsBatch(ctx context.Context, roots []models.WorkflowRevision) (map[string][]workflowdsl.IMTargetDependency, error) {
	db := controllerDB(ctx, c.db)
	nodes := map[string]imDependencyNode{}
	definitions := map[string]models.WorkflowDefinition{}
	seenDefinitions, seenRevisions := map[string]bool{}, map[string]bool{}
	parse := func(revision models.WorkflowRevision) error {
		targets, err := workflowdsl.IMTargetDependencies(revision.Manifest, revision.Bundle)
		if err != nil {
			return err
		}
		nodes[revision.ID] = imDependencyNode{DefinitionID: revision.DefinitionID, Targets: targets, Children: workflowdsl.ChildWorkflowDependencies(revision.Manifest, revision.Bundle)}
		seenRevisions[revision.ID] = true
		return nil
	}
	frontier := []string{}
	for _, revision := range roots {
		if err := parse(revision); err != nil {
			return nil, err
		}
		frontier = append(frontier, revision.ID)
	}
	for len(frontier) > 0 {
		definitionIDs := []string{}
		for _, id := range frontier {
			for _, child := range nodes[id].Children {
				if !seenDefinitions[child.DefinitionID] {
					seenDefinitions[child.DefinitionID] = true
					definitionIDs = append(definitionIDs, child.DefinitionID)
				}
			}
		}
		rows, err := readRelatedRows[models.WorkflowDefinition](db, "id", "id,current_revision_id", definitionIDs)
		if err != nil {
			return nil, err
		}
		for _, definition := range rows {
			definitions[definition.ID] = definition
		}
		revisionIDs := []string{}
		for _, id := range frontier {
			node := nodes[id]
			for i := range node.Children {
				child := &node.Children[i]
				definition, ok := definitions[child.DefinitionID]
				if !ok {
					continue
				}
				if child.RevisionID == "" {
					child.RevisionID = definition.CurrentRevisionID
				}
				if child.RevisionID != "" && !seenRevisions[child.RevisionID] {
					seenRevisions[child.RevisionID] = true
					revisionIDs = append(revisionIDs, child.RevisionID)
				}
			}
			nodes[id] = node
		}
		frontier = nil
		for start := 0; start < len(revisionIDs); start += repositoryReadBatch {
			revisions, err := readRelatedRows[models.WorkflowRevision](db, "id", "id,definition_id,manifest,bundle", revisionIDs[start:min(start+repositoryReadBatch, len(revisionIDs))])
			if err != nil {
				return nil, err
			}
			for _, revision := range revisions {
				if err := parse(revision); err != nil {
					return nil, err
				}
				frontier = append(frontier, revision.ID)
			}
		}
	}
	var collect func(string, map[string]bool) []workflowdsl.IMTargetDependency
	collect = func(id string, path map[string]bool) []workflowdsl.IMTargetDependency {
		if path[id] {
			return nil
		}
		path[id] = true
		defer delete(path, id)
		node := nodes[id]
		result := append([]workflowdsl.IMTargetDependency{}, node.Targets...)
		for _, child := range node.Children {
			if _, exists := definitions[child.DefinitionID]; !exists || nodes[child.RevisionID].DefinitionID != child.DefinitionID {
				continue
			}
			for _, dependency := range collect(child.RevisionID, path) {
				dependency.NodeID, dependency.Label, dependency.Range = child.NodeID, child.Label, child.Range
				result = append(result, dependency)
			}
		}
		return result
	}
	result := map[string][]workflowdsl.IMTargetDependency{}
	for _, root := range roots {
		result[root.ID] = collect(root.ID, map[string]bool{})
	}
	return result, nil
}

// ConnectionState 更新运行事实，不改变管理员配置版本。
func (c *imController) ConnectionState(ctx context.Context, id string, state constants.IMConnectionState, code string) error {
	err := controllerDB(ctx, c.db).Model(&models.IMConnection{}).Where("id = ?", id).Updates(map[string]any{"state": state, "error_code": code}).Error
	if err != nil {
		return databaseError("update_im_connection_state", id, err)
	}
	publishCommittedChange(ctx, c.db, "im", eventsResource("connection", id))
	return nil
}

// SaveCursor 在收件事务中更新平台批次游标。
func (c *imController) SaveCursor(ctx context.Context, id, cursor string) error {
	err := controllerDB(ctx, c.db).Model(&models.IMConnection{}).Where("id = ?", id).Update("cursor", cursor).Error
	if err != nil {
		return databaseError("save_im_cursor", id, err)
	}
	return nil
}

// Bindings 分页枚举已发现的聊天和授权状态。
func (c *imController) Bindings(ctx context.Context, connectionID string, limit, offset int) ([]models.IMBinding, int64, error) {
	db := controllerDB(ctx, c.db).Model(&models.IMBinding{})
	if connectionID != "" {
		db = db.Where("connection_id = ?", connectionID)
	}
	var count int64
	if err := db.Count(&count).Error; err != nil {
		return nil, 0, databaseError("count_im_bindings", "", err)
	}
	result := []models.IMBinding{}
	if limit > 0 {
		db = db.Limit(limit).Offset(offset)
	}
	if err := db.Order("created_at DESC, id ASC").Find(&result).Error; err != nil {
		return nil, 0, databaseError("list_im_bindings", "", err)
	}
	return result, count, nil
}

// Binding 返回指定聊天授权及进程内微信发送上下文。
func (c *imController) Binding(ctx context.Context, id string) (models.IMBinding, error) {
	var result models.IMBinding
	db := controllerDB(ctx, c.db)
	if err := db.Where("id = ?", id).First(&result).Error; err != nil {
		return result, imReadError("get_im_binding", id, err)
	}
	if result.ContextCiphertext != "" {
		value, err := c.decrypt(db, result.ContextCiphertext, id+"/context")
		if err != nil {
			return result, err
		}
		result.ContextToken = value
	}
	return result, nil
}

// DiscoverBinding 幂等发现聊天并刷新加密发送上下文，不改变授权。
func (c *imController) DiscoverBinding(ctx context.Context, value models.IMBinding) error {
	db := controllerDB(ctx, c.db)
	if value.ContextToken != "" {
		cipher, err := c.encrypt(db, value.ContextToken, value.ID+"/context")
		if err != nil {
			return err
		}
		value.ContextCiphertext = cipher
	}
	insert := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&value)
	if insert.Error != nil {
		return databaseError("discover_im_binding", value.ID, insert.Error)
	}
	if insert.RowsAffected == 1 {
		publishCommittedEvent(ctx, c.db, "im", eventsResource("connection", value.ConnectionID), eventsResource("binding", value.ID))
		return nil
	}
	if value.ContextCiphertext != "" {
		if err := db.Model(&models.IMBinding{}).Where("id = ?", value.ID).Update("context_ciphertext", value.ContextCiphertext).Error; err != nil {
			return databaseError("refresh_im_context", value.ID, err)
		}
	}
	return nil
}

// SaveBinding 保存管理员配置及对应的活动对话指针。
func (c *imController) SaveBinding(ctx context.Context, value models.IMBinding) error {
	if err := controllerDB(ctx, c.db).Model(&models.IMBinding{}).Where("id = ?", value.ID).Select("name", "state", "waker_id", "channel_id", "project_id", "working_directory", "options", "active_link_id", "controller_ids", "allow_workflow_delivery", "updated_at").Updates(&value).Error; err != nil {
		return databaseError("save_im_binding", value.ID, err)
	}
	publishCommittedEvent(ctx, c.db, "im", eventsResource("global", ""), eventsResource("binding", value.ID))
	return nil
}

// SetBindingState 更新已保存配置的授权状态。
func (c *imController) SetBindingState(ctx context.Context, bindingID string, state constants.IMBindingState) error {
	if err := controllerDB(ctx, c.db).Model(&models.IMBinding{}).Where("id = ?", bindingID).Update("state", state).Error; err != nil {
		return databaseError("set_im_binding_state", bindingID, err)
	}
	publishCommittedEvent(ctx, c.db, "im", eventsResource("global", ""), eventsResource("binding", bindingID))
	return nil
}

// SetBindingActiveLink 更新当前对话指针。
func (c *imController) SetBindingActiveLink(ctx context.Context, bindingID, linkID string) error {
	if err := controllerDB(ctx, c.db).Model(&models.IMBinding{}).Where("id = ?", bindingID).Update("active_link_id", linkID).Error; err != nil {
		return databaseError("set_im_active_link", bindingID, err)
	}
	publishCommittedChange(ctx, c.db, "im", eventsResource("global", ""))
	return nil
}

// SaveInbox 以平台消息身份去重提交输入。
func (c *imController) SaveInbox(ctx context.Context, value models.IMInbox) error {
	if err := c.encryptFiles(ctx, &value); err != nil {
		return err
	}
	if err := controllerDB(ctx, c.db).Clauses(clause.OnConflict{DoNothing: true}).Create(&value).Error; err != nil {
		return databaseError("save_im_inbox", value.ID, err)
	}
	return nil
}

// Inbox 枚举耐久输入的元数据，避免损坏附件影响整页读取。
func (c *imController) Inbox(ctx context.Context, state constants.IMInboxState, limit int) ([]models.IMInbox, error) {
	result := []models.IMInbox{}
	db := imInboxCandidates(ctx, c.db, state)
	if state == constants.IMInboxStateRouted {
		db = db.Where("LTRIM(im_inbox.content, ?) LIKE '/%' OR "+imInboxNoEarlierWork, constants.IMCommandWhitespace, constants.IMCommandWhitespace)
	}
	if err := db.Order("rowid ASC").Limit(limit).Find(&result).Error; err != nil {
		return nil, databaseError("list_im_inbox", "", err)
	}
	return result, nil
}

const imInboxNoEarlierWork = "NOT EXISTS (SELECT 1 FROM im_inbox older WHERE older.state = im_inbox.state AND older.link_id = im_inbox.link_id AND older.rowid < im_inbox.rowid AND LTRIM(older.content, ?) NOT LIKE '/%')"

func imInboxCandidates(ctx context.Context, root *gorm.DB, state constants.IMInboxState) *gorm.DB {
	query := controllerDB(ctx, root).Table("im_inbox").Where("im_inbox.state = ?", state)
	switch state {
	case constants.IMInboxStatePending:
		return query.Where("EXISTS (SELECT 1 FROM im_bindings b WHERE b.id = im_inbox.binding_id AND b.state != ? AND EXISTS (SELECT 1 FROM im_connections WHERE id = b.connection_id AND enabled = 1))", constants.IMBindingStatePending)
	case constants.IMInboxStateRouted:
		return query.Where("EXISTS (SELECT 1 FROM im_connections c WHERE c.id = im_inbox.connection_id AND c.enabled = 1)")
	default:
		return query
	}
}

// imInboxSelectsConversation 与路由层会修改活动对话的命令保持一致。
func imInboxSelectsConversation(content string) string {
	command := "LOWER(TRIM(" + content + ", ?))"
	return "(" + command + " IN ('/new', '/use') OR " + command + " LIKE '/new %' OR " + command + " LIKE '/use %')"
}

// InboxQueueUpperBound 固定一轮扫描的结束位置，持续写入不推迟前页重新被检查。
func (c *imController) InboxQueueUpperBound(ctx context.Context) (int64, error) {
	var result struct {
		// Position 是当前收件表的最大行位置，空表为零。
		Position int64
	}
	if err := controllerDB(ctx, c.db).Table("im_inbox").Select("COALESCE(MAX(rowid), 0) AS position").Find(&result).Error; err != nil {
		return 0, databaseError("read_im_inbox_queue_upper_bound", "", err)
	}
	return result.Position, nil
}

// InboxQueue 分别推进命令和工作。普通工作保留绑定内的路由顺序与会话内的执行顺序。
func (c *imController) InboxQueue(ctx context.Context, state constants.IMInboxState, after, through int64, limit int, commands bool) ([]IMInboxQueueEntry, error) {
	query := imInboxCandidates(ctx, c.db, state).Where("im_inbox.rowid > ? AND im_inbox.rowid <= ?", after, through)
	if commands {
		query = query.Where("LTRIM(im_inbox.content, ?) LIKE '/%'", constants.IMCommandWhitespace)
		if state == constants.IMInboxStatePending {
			// 切换等较早工作冻结关联。其他命令使用当前或引用的已确认关联。
			query = query.Where(`NOT `+imInboxSelectsConversation("im_inbox.content")+`
				OR NOT EXISTS (SELECT 1 FROM im_inbox older WHERE older.state = im_inbox.state
					AND older.binding_id = im_inbox.binding_id AND older.rowid < im_inbox.rowid)`,
				constants.IMCommandWhitespace, constants.IMCommandWhitespace, constants.IMCommandWhitespace)
		}
	} else {
		query = query.Where("LTRIM(im_inbox.content, ?) NOT LIKE '/%'", constants.IMCommandWhitespace)
		if state == constants.IMInboxStatePending {
			// 本页可连续路由同一绑定。跨页跳过仍有未路由前项的绑定。
			query = query.Where(`NOT EXISTS (SELECT 1 FROM im_inbox older WHERE older.state = im_inbox.state
				AND older.binding_id = im_inbox.binding_id AND older.rowid < im_inbox.rowid
				AND ((older.rowid <= ? AND LTRIM(older.content, ?) NOT LIKE '/%') OR `+imInboxSelectsConversation("older.content")+`))`,
				after, constants.IMCommandWhitespace, constants.IMCommandWhitespace, constants.IMCommandWhitespace, constants.IMCommandWhitespace)
		} else {
			query = query.Where(imInboxNoEarlierWork, constants.IMCommandWhitespace)
		}
	}
	var entries []IMInboxQueueEntry
	if err := query.Select("im_inbox.*, im_inbox.rowid AS position").Order("im_inbox.rowid ASC").Limit(limit).Find(&entries).Error; err != nil {
		return nil, databaseError("list_im_inbox_queue", "", err)
	}
	return entries, nil
}

// ReadInboxFiles 区分公共密钥读取失败和单条附件载荷损坏。
func (c *imController) ReadInboxFiles(ctx context.Context, value *models.IMInbox) error {
	if value.FilesCiphertext == "" || len(value.Files) > 0 {
		return nil
	}
	key, err := getMCPStorageKey(controllerDB(ctx, c.db))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return status_error.IMCredentialError
	}
	if err != nil {
		return err
	}
	plain, err := decryptMCPValue(key, value.FilesCiphertext, []byte(value.ID+"/files"))
	var files []models.IMFile
	if err != nil || json.Unmarshal([]byte(plain), &files) != nil || len(files) == 0 {
		return status_error.IMFileInvalid
	}
	value.Files = files
	return nil
}

// InboxIsRouted 核对所选收件是否仍等待接纳。
func (c *imController) InboxIsRouted(ctx context.Context, inboxID, linkID string) (bool, error) {
	var input models.IMInbox
	result := controllerDB(ctx, c.db).Select("id").Where("id = ? AND link_id = ? AND state = ?", inboxID, linkID, constants.IMInboxStateRouted).Find(&input)
	if result.Error != nil {
		return false, databaseError("get_im_routed_inbox", inboxID, result.Error)
	}
	return result.RowsAffected == 1, nil
}

// PreserveInboxAdmissions 只补记回执身份完全匹配且仍在队列中的收件。
func (c *imController) PreserveInboxAdmissions(ctx context.Context, receipts []models.Execution) error {
	ids := make([]string, 0, len(receipts))
	byID := make(map[string]models.Execution, len(receipts))
	for _, receipt := range receipts {
		ids = append(ids, receipt.SubmissionID)
		byID[receipt.SubmissionID] = receipt
	}
	db := controllerDB(ctx, c.db)
	for batch := range slices.Chunk(ids, constants.IMPageSize) {
		var inputs []models.IMInbox
		if err := db.Select("id", "link_id").Where("id IN ? AND state = ?", batch, constants.IMInboxStateRouted).Find(&inputs).Error; err != nil {
			return databaseError("find_im_unlinked_admissions", "", err)
		}
		for _, input := range inputs {
			receipt := byID[input.ID]
			if input.LinkID != receipt.IMReplyLinkID {
				continue
			}
			result := db.Model(&models.IMInbox{}).Where("id = ? AND link_id = ? AND state = ?", input.ID, input.LinkID, constants.IMInboxStateRouted).
				Updates(map[string]any{"state": constants.IMInboxStateAccepted, "execution_id": receipt.ID, "error_code": ""})
			if result.Error != nil {
				return databaseError("preserve_im_admission", input.ID, result.Error)
			}
			if result.RowsAffected == 0 {
				continue
			}
			link := db.Model(&models.IMConversationLink{}).Where("id = ? AND chat_id = ''", input.LinkID).Update("chat_id", receipt.ChatID)
			if link.Error != nil {
				return databaseError("preserve_im_admission_link", input.LinkID, link.Error)
			}
			if link.RowsAffected == 1 {
				publishCommittedEvent(ctx, c.db, "im", eventsResource("global", ""), eventsResource("conversation", input.LinkID))
			}
		}
	}
	return nil
}

// UpdateInbox 更新等待处理的收件，已接纳或结束的状态不再被旧队列快照覆盖。
func (c *imController) UpdateInbox(ctx context.Context, value models.IMInbox) error {
	if err := c.encryptFiles(ctx, &value); err != nil {
		return err
	}
	db := controllerDB(ctx, c.db).Model(&models.IMInbox{}).Where("id = ?", value.ID)
	openStates := []constants.IMInboxState{constants.IMInboxStatePending, constants.IMInboxStateRouted}
	if value.State == constants.IMInboxStateAccepted && value.ExecutionID != "" {
		db = db.Where("(state IN ? OR (state = ? AND link_id = ? AND execution_id = ''))", openStates, constants.IMInboxStateAccepted, value.LinkID)
	} else {
		db = db.Where("state IN ?", openStates)
	}
	result := db.Select("state", "link_id", "execution_id", "error_code", "files_ciphertext").Updates(&value)
	if result.Error != nil {
		return databaseError("update_im_inbox", value.ID, result.Error)
	}
	return nil
}

// Links 枚举一个授权聊天内的历史会话。
func (c *imController) Links(ctx context.Context, bindingID string) ([]models.IMConversationLink, error) {
	result := []models.IMConversationLink{}
	if err := controllerDB(ctx, c.db).Omit("PendingReportIDs").Where("binding_id = ?", bindingID).Order("created_at DESC, id ASC").Find(&result).Error; err != nil {
		return nil, databaseError("list_im_links", bindingID, err)
	}
	return result, nil
}

// ProjectionLinkIDs 只选择已批准且启用的目标。单个检查点不可读时，扫描仍可越过它。
func (c *imController) ProjectionLinkIDs(ctx context.Context, source events.Resource, afterID string, limit int) ([]string, error) {
	db := controllerDB(ctx, c.db)
	enabled := db.Model(&models.IMConnection{}).Select("1").Where("id = im_bindings.connection_id AND enabled = ?", true)
	approved := db.Model(&models.IMBinding{}).Select("1").Where("id = im_conversation_links.binding_id AND state = ? AND EXISTS (?)", constants.IMBindingStateApproved, enabled)
	query := db.Model(&models.IMConversationLink{})
	switch source.Kind {
	case "global":
	case constants.IMConnectionConfigurationResourceKind:
		bindings := db.Model(&models.IMBinding{}).Select("id").Where("connection_id = ?", source.ID)
		query = query.Where("binding_id IN (?)", bindings)
	case "binding":
		query = query.Where("binding_id = ?", source.ID)
	case "conversation":
		query = query.Where("id = ?", source.ID)
	case "chat":
		query = imLinksForChats(db, []string{source.ID})
	case "thread", "team_thread":
		query = query.Where("thread_id = ?", source.ID)
	default:
		return nil, status_error.BadRequest
	}
	var ids []string
	if err := query.Where("chat_id <> '' AND id > ?", afterID).Where("EXISTS (?)", approved).Order("id ASC").Limit(limit).Pluck("id", &ids).Error; err != nil {
		return nil, databaseError("list_im_projection_links", source.ID, err)
	}
	return ids, nil
}

// ProjectionLink 只读取已冻结的交付归属和检查点，执行配置不参与结果投递。
func (c *imController) ProjectionLink(ctx context.Context, id string) (models.IMConversationLink, error) {
	var result models.IMConversationLink
	// 只有关联在旧团队对话上的投递依赖待定报告；标准 Chat 只消费原事件游标。
	const columns = "id, binding_id, chat_id, thread_id, event_cursor, CASE WHEN thread_id <> '' THEN pending_report_ids END AS pending_report_ids"
	if err := controllerDB(ctx, c.db).Select(columns).Where("id = ?", id).First(&result).Error; err != nil {
		return result, imReadError("get_im_projection_link", id, err)
	}
	return result, nil
}

// ConversationConnections 返回伙伴或团队成员聊天归属的 IM 连接。
func (c *imController) ConversationConnections(ctx context.Context, chatIDs []string) ([]string, error) {
	db := controllerDB(ctx, c.db)
	bindings := imLinksForChats(db, chatIDs).Select("binding_id")
	var connections []string
	if err := db.Model(&models.IMBinding{}).Where("id IN (?)", bindings).Distinct().Pluck("connection_id", &connections).Error; err != nil {
		return nil, databaseError("list_im_conversation_connections", "", err)
	}
	return connections, nil
}

func imLinksForChats(db *gorm.DB, chatIDs []string) *gorm.DB {
	threads := db.Model(&models.ChannelThreadMember{}).Select("thread_id").Where("chat_id IN ?", chatIDs)
	return db.Model(&models.IMConversationLink{}).Where("(chat_id IN ? OR thread_id IN (?))", chatIDs, threads)
}

// Link 读取冻结的会话配置。
func (c *imController) Link(ctx context.Context, id string) (models.IMConversationLink, error) {
	var result models.IMConversationLink
	if err := controllerDB(ctx, c.db).Omit("PendingReportIDs").Where("id = ?", id).First(&result).Error; err != nil {
		if imPayloadJSONInvalid(err) {
			logx.Warnf("im conversation configuration unreadable: link_id=%s", id)
			return models.IMConversationLink{}, &IMConversationConfigurationError{LinkID: id}
		}
		return result, imReadError("get_im_link", id, err)
	}
	return result, nil
}

// SaveLink 建立预分配会话，不创建内部空 Chat。
func (c *imController) SaveLink(ctx context.Context, value models.IMConversationLink) error {
	if err := controllerDB(ctx, c.db).Create(&value).Error; err != nil {
		return databaseError("create_im_link", value.ID, err)
	}
	publishCommittedChange(ctx, c.db, "im", eventsResource("global", ""))
	return nil
}

// UpdateLink 提交实际内部关系，并唤醒可能先于关系提交完成的 Chat 投影。
func (c *imController) UpdateLink(ctx context.Context, value models.IMConversationLink) error {
	if err := controllerDB(ctx, c.db).Model(&models.IMConversationLink{}).Where("id = ?", value.ID).Select("chat_id", "thread_id").Updates(&value).Error; err != nil {
		return databaseError("update_im_link", value.ID, err)
	}
	publishCommittedEvent(ctx, c.db, "im", eventsResource("global", ""), eventsResource("conversation", value.ID))
	return nil
}

// RetireAdmissionLink 关闭同一来源的新输入，原 Chat 或投递关系仍保留。
func (c *imController) RetireAdmissionLink(ctx context.Context, link models.IMConversationLink, headID string) (bool, error) {
	db := controllerDB(ctx, c.db)
	head := db.Table("im_inbox").Select("1").
		Where("im_inbox.id = ? AND im_inbox.state = ? AND im_inbox.link_id = im_conversation_links.id", headID, constants.IMInboxStateRouted).
		Where("LTRIM(im_inbox.content, ?) NOT LIKE '/%' AND "+imInboxNoEarlierWork, constants.IMCommandWhitespace, constants.IMCommandWhitespace)
	result := db.Model(&models.IMConversationLink{}).
		Where("id = ? AND binding_id = ? AND chat_id = ? AND thread_id = '' AND retired IS NOT ?", link.ID, link.BindingID, link.ChatID, true).
		Where("EXISTS (?)", head).
		Update("retired", true)
	if result.Error != nil {
		return false, databaseError("retire_im_admission_link", link.ID, result.Error)
	}
	if result.RowsAffected != 0 {
		publishCommittedEvent(ctx, c.db, "im", eventsResource("global", ""), eventsResource("conversation", link.ID))
	}
	return result.RowsAffected != 0, nil
}

// MoveUnadmittedLinkInputs 保留命令和坏回执的原来源。队首后的普通输入尚未从该关联派发。
func (c *imController) MoveUnadmittedLinkInputs(ctx context.Context, head models.IMInbox, replacement string) error {
	db := controllerDB(ctx, c.db)
	position := db.Table("im_inbox").Select("rowid").Where("id = ? AND link_id = ? AND state = ?", head.ID, head.LinkID, constants.IMInboxStateRouted)
	result := db.Model(&models.IMInbox{}).
		Where("binding_id = ? AND link_id = ? AND state = ?", head.BindingID, head.LinkID, constants.IMInboxStateRouted).
		Where("rowid > (?) AND LTRIM(content, ?) NOT LIKE '/%'", position, constants.IMCommandWhitespace).
		Update("link_id", replacement)
	if result.Error != nil {
		return databaseError("move_unadmitted_im_link_inputs", head.LinkID, result.Error)
	}
	return nil
}

// CreateDelivery 依靠唯一请求身份提交一份冻结投递。
func (c *imController) CreateDelivery(ctx context.Context, value models.IMDelivery) error {
	if err := controllerDB(ctx, c.db).Create(&value).Error; err != nil {
		if dbhelper.IsDuplicateError(err) {
			return status_error.IMConfigurationConflict
		}
		return databaseError("create_im_delivery", value.ID, err)
	}
	publishCommittedChange(ctx, c.db, "im", eventsResource("delivery", value.ID))
	return nil
}

// Delivery 读取单份完整投递。
func (c *imController) Delivery(ctx context.Context, id string) (models.IMDelivery, error) {
	var value models.IMDelivery
	if err := controllerDB(ctx, c.db).Where("id = ?", id).First(&value).Error; err != nil {
		if imPayloadJSONInvalid(err) {
			return value, status_error.IMConfigurationInvalid
		}
		return value, imReadError("get_im_delivery", id, err)
	}
	return value, nil
}

// FindDelivery 对账调用者稳定请求身份，载荷损坏时仍可核对已提交的身份和状态。
func (c *imController) FindDelivery(ctx context.Context, requestID string) (models.IMDelivery, bool, error) {
	var value models.IMDelivery
	db := controllerDB(ctx, c.db)
	err := db.Where("request_id = ?", requestID).First(&value).Error
	if imPayloadJSONInvalid(err) {
		value = models.IMDelivery{}
		err = db.Omit("Files", "Receipts").Where("request_id = ?", requestID).First(&value).Error
		if err == nil {
			logx.Warnf("im delivery payload unreadable during reconciliation: delivery_id=%s", value.ID)
		}
	}
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return value, false, nil
		}
		return value, false, databaseError("find_im_delivery", requestID, err)
	}
	return value, true, nil
}

func imPayloadJSONInvalid(err error) bool {
	var syntax *json.SyntaxError
	var shape *json.UnmarshalTypeError
	return errors.As(err, &syntax) || errors.As(err, &shape)
}

// Deliveries 分页列出发送事实。
func (c *imController) Deliveries(ctx context.Context, state constants.IMDeliveryState, limit, offset int) ([]models.IMDelivery, int64, error) {
	db := controllerDB(ctx, c.db).Model(&models.IMDelivery{})
	if state == constants.IMDeliveryStatePending {
		db = pendingDeliveryHeads(db)
	} else if state != "" {
		db = db.Where("state = ?", state)
	}
	var count int64
	if err := db.Count(&count).Error; err != nil {
		return nil, 0, databaseError("count_im_deliveries", "", err)
	}
	result := []models.IMDelivery{}
	if limit > 0 {
		db = db.Limit(limit).Offset(offset)
	}
	order := "created_at DESC, id ASC"
	if state != "" {
		order = "rowid ASC"
	}
	if err := db.Order(order).Find(&result).Error; err != nil {
		return nil, 0, databaseError("list_im_deliveries", "", err)
	}
	return result, count, nil
}

// DeliveryQueueUpperBound 固定待发队列本轮分页范围。
func (c *imController) DeliveryQueueUpperBound(ctx context.Context) (int64, error) {
	var result struct {
		// Position 是当前最大待发位置，空队列为零。
		Position int64
	}
	err := controllerDB(ctx, c.db).Model(&models.IMDelivery{}).Where("state = ?", constants.IMDeliveryStatePending).
		Select("COALESCE(MAX(rowid), 0) AS position").Find(&result).Error
	if err != nil {
		return 0, databaseError("read_im_delivery_queue_upper_bound", "", err)
	}
	return result.Position, nil
}

// PendingDeliveryHeads 只选本轮可继续处理的队首，发送授权仍由投递入口核验。
func (c *imController) PendingDeliveryHeads(ctx context.Context, waitingConnections []string, after, through int64, limit int) ([]IMDeliveryQueueEntry, error) {
	db := controllerDB(ctx, c.db)
	query := db.Model(&models.IMDelivery{}).Where("im_deliveries.rowid > ? AND im_deliveries.rowid <= ?", after, through)
	if len(waitingConnections) > 0 {
		// 已撤销的投递在断线时仍可结束，无需等待平台重新认证。
		rejected := db.Model(&models.IMBinding{}).Select("1").Where("id = im_deliveries.binding_id").
			Where("state IS NOT ? OR (im_deliveries.workflow_run_id <> '' AND allow_workflow_delivery IS NOT ?)", constants.IMBindingStateApproved, true)
		query = query.Where("connection_id NOT IN ? OR EXISTS (?)", waitingConnections, rejected)
	}
	var result []IMDeliveryQueueEntry
	if err := pendingDeliveryHeads(query).Select("im_deliveries.id, im_deliveries.binding_id, im_deliveries.attempts, im_deliveries.rowid AS position").
		Order("im_deliveries.rowid ASC").Limit(limit).Find(&result).Error; err != nil {
		return nil, databaseError("list_im_pending_delivery_heads", "", err)
	}
	return result, nil
}

func pendingDeliveryHeads(db *gorm.DB) *gorm.DB {
	return db.Where("state = ?", constants.IMDeliveryStatePending).
		Where("EXISTS (SELECT 1 FROM im_connections c WHERE c.id=im_deliveries.connection_id AND c.enabled=1)").
		Where("NOT EXISTS (SELECT 1 FROM im_deliveries older WHERE older.binding_id=im_deliveries.binding_id AND older.state IN ? AND older.rowid<im_deliveries.rowid)", []constants.IMDeliveryState{constants.IMDeliveryStatePending, constants.IMDeliveryStateSending})
}

// ClaimDelivery 只允许一次发送者领取仍等待的记录。
func (c *imController) ClaimDelivery(ctx context.Context, id string, attempts int) (bool, error) {
	result := controllerDB(ctx, c.db).Model(&models.IMDelivery{}).Where("id = ? AND state = ? AND attempts = ?", id, constants.IMDeliveryStatePending, attempts).
		Updates(map[string]any{"state": constants.IMDeliveryStateSending, "attempts": gorm.Expr("attempts + 1"), "updated_at": time.Now().UnixMilli()})
	if result.Error != nil {
		return false, databaseError("claim_im_delivery", id, result.Error)
	}
	if result.RowsAffected == 1 {
		publishCommittedChange(ctx, c.db, "im", eventsResource("delivery", id))
	}
	return result.RowsAffected == 1, nil
}

// SaveDeliveryProgress 保存原发送者的片段收据或终态。迟到结果不能改写后续尝试。
func (c *imController) SaveDeliveryProgress(ctx context.Context, value models.IMDelivery) (bool, error) {
	query := controllerDB(ctx, c.db).Model(&models.IMDelivery{}).
		Where("id = ? AND state = ? AND attempts = ? AND next_part <= ?", value.ID, constants.IMDeliveryStateSending, value.Attempts, value.NextPart)
	return c.updateDelivery(ctx, query, value)
}

// UpdateDelivery 保存管理操作及未领取的投递状态。
func (c *imController) UpdateDelivery(ctx context.Context, value models.IMDelivery) error {
	query := controllerDB(ctx, c.db).Model(&models.IMDelivery{}).Where("id = ?", value.ID)
	_, err := c.updateDelivery(ctx, query, value)
	return err
}

func (c *imController) updateDelivery(ctx context.Context, query *gorm.DB, value models.IMDelivery) (bool, error) {
	result := query.Select("state", "receipts", "next_part", "attempts", "error_code", "updated_at").Updates(&value)
	if result.Error != nil {
		return false, databaseError("update_im_delivery", value.ID, result.Error)
	}
	if result.RowsAffected > 0 {
		publishCommittedChange(ctx, c.db, "im", eventsResource("delivery", value.ID))
	}
	return result.RowsAffected > 0, nil
}

// RejectUnreadableDelivery 只结束仍等待同次领取的损坏记录，保留原载荷和收据。
func (c *imController) RejectUnreadableDelivery(ctx context.Context, id string, attempts int) error {
	result := controllerDB(ctx, c.db).Model(&models.IMDelivery{}).
		Where("id = ? AND state = ? AND attempts = ?", id, constants.IMDeliveryStatePending, attempts).
		Updates(map[string]any{"state": constants.IMDeliveryStateFailed, "error_code": status_error.IMConfigurationInvalid.Key()})
	if result.Error != nil {
		return databaseError("reject_unreadable_im_delivery", id, result.Error)
	}
	if result.RowsAffected != 0 {
		publishCommittedChange(ctx, c.db, "im", eventsResource("delivery", id))
	}
	return nil
}

// RecoverDeliveries 将异常退出时未确认的发送标记为结果不明，保留原载荷和收据。
func (c *imController) RecoverDeliveries(ctx context.Context) error {
	result := controllerDB(ctx, c.db).Model(&models.IMDelivery{}).
		Where("state = ?", constants.IMDeliveryStateSending).
		Updates(map[string]any{"state": constants.IMDeliveryStateUnknown, "error_code": status_error.IMDeliveryRetryUnsafe.Key()})
	if result.Error != nil {
		return databaseError("recover_im_deliveries", "", result.Error)
	}
	if result.RowsAffected != 0 {
		publishCommittedChange(ctx, c.db, "im", eventsResource("global", ""))
	}
	return nil
}

func (c *imController) encrypt(db *gorm.DB, value, identity string) (string, error) {
	key, err := ensureMCPStorageKey(db)
	if err != nil {
		return "", err
	}
	result, err := encryptMCPValue(key, value, []byte(identity))
	if err != nil {
		return "", status_error.IMCredentialError
	}
	return result, nil
}
func (c *imController) decrypt(db *gorm.DB, value, identity string) (string, error) {
	key, err := getMCPStorageKey(db)
	if err != nil {
		return "", status_error.IMCredentialError
	}
	result, err := decryptMCPValue(key, value, []byte(identity))
	if err != nil {
		return "", status_error.IMCredentialError
	}
	return result, nil
}
func imReadError(operation, id string, err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return status_error.IMResourceNotFound
	}
	return databaseError(operation, id, err)
}

// QuoteLink 只在同一授权聊天内定位被引用的输入或已发送消息。
func (c *imController) QuoteLink(ctx context.Context, bindingID, messageID string) (string, error) {
	db := controllerDB(ctx, c.db)
	var input models.IMInbox
	if err := db.Where("binding_id = ? AND external_message_id = ?", bindingID, messageID).Limit(1).Find(&input).Error; err != nil {
		return "", databaseError("quote_im_input", bindingID, err)
	}
	if input.LinkID != "" {
		return input.LinkID, nil
	}
	var linkID string
	const receipts = "CASE WHEN json_valid(receipts) THEN CASE WHEN json_type(receipts) = 'array' THEN receipts ELSE '[]' END ELSE '[]' END"
	if err := db.Model(&models.IMDelivery{}).
		Where("binding_id = ? AND EXISTS (SELECT 1 FROM json_each("+receipts+") WHERE type = 'text' AND value = ?)", bindingID, messageID).
		Limit(1).Pluck("link_id", &linkID).Error; err != nil {
		return "", databaseError("quote_im_delivery", bindingID, err)
	}
	return linkID, nil
}

// encryptFiles 使用输入身份绑定加密附件能力，数据库快照不携带明文下载参数。
func (c *imController) encryptFiles(ctx context.Context, value *models.IMInbox) error {
	if len(value.Files) == 0 {
		// 状态变更与回执对账可以没有解密文件，保留已有载荷。
		return nil
	}
	raw, err := json.Marshal(value.Files)
	if err != nil {
		return status_error.IMCredentialError
	}
	cipher, err := c.encrypt(controllerDB(ctx, c.db), string(raw), value.ID+"/files")
	if err != nil {
		return err
	}
	value.FilesCiphertext = cipher
	return nil
}

// CheckpointLink 提交安全投影游标和仍待决定的报告，不修改实际对话关系。
func (c *imController) CheckpointLink(ctx context.Context, value models.IMConversationLink) error {
	fields := []string{"event_cursor"}
	if value.ThreadID != "" {
		fields = append(fields, "pending_report_ids")
	}
	result := controllerDB(ctx, c.db).Model(&models.IMConversationLink{}).
		Where("id = ? AND chat_id = ? AND thread_id = ? AND event_cursor <= ?", value.ID, value.ChatID, value.ThreadID, value.EventCursor).
		Select(fields).Updates(&value)
	if result.Error != nil {
		return databaseError("checkpoint_im_link", value.ID, result.Error)
	}
	return nil
}
