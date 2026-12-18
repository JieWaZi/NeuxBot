// Package workspaceattention 通过原工作事实提供阅读和关注事项查询。
package workspaceattention

import (
	"context"
	"slices"
	"sort"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// Query 查询原工作归属、请求和阅读事实。
type Query struct {
	// Board 查询原工作容器与有效请求。
	Board controllers.WorkBoardController
	// Transactions 保证查询快照及批量写入的事务一致性。
	Transactions controllers.TransactionController
	// Incomplete 读取范围内的原会话投影健康。
	Incomplete func([]string) string
	// Isolated 返回无法验证的会话投影身份快照。
	Isolated func() []string
	// Epoch 返回当前 Core 进程身份。
	Epoch func() string
}

// Completeness 组合查询发现的缺口与原投影健康。
func (q *Query) Completeness(ctx context.Context, filter controllers.WorkBoardQuery, reason string) (models.AttentionCompleteness, error) {
	if q.Incomplete != nil {
		reported := q.Incomplete(nil)
		if reported != "" && filter.ExecutorID != "" {
			ids, err := q.Board.ReadingChatIDs(ctx, filter)
			if err != nil {
				return models.AttentionCompleteness{}, err
			}
			reported = q.Incomplete(ids)
		}
		if reported != "" {
			reason = reported
		}
	}
	return models.AttentionCompleteness{Complete: reason == "", IncompleteReason: reason, Epoch: q.Epoch()}, nil
}

func before(a, b models.WorkBoardEntry) bool {
	if a.UpdatedAt != b.UpdatedAt {
		return a.UpdatedAt > b.UpdatedAt
	}
	if a.OwnerKind != b.OwnerKind {
		return a.OwnerKind > b.OwnerKind
	}
	return a.OwnerID > b.OwnerID
}

// ExecutorSummaries 汇总按原执行对象归属的指标及请求定位。
func (q *Query) ExecutorSummaries(ctx context.Context, reader string, ids []string) ([]models.ExecutorAttentionSummary, models.AttentionCompleteness, error) {
	isolated := []string(nil)
	if q.Isolated != nil {
		isolated = q.Isolated()
	}
	var facts controllers.ExecutorAttentionFacts
	err := q.Transactions.Transaction(ctx, func(tx context.Context) error {
		var err error
		facts, err = q.Board.ExecutorAttentionFacts(tx, reader, ids, isolated)
		return err
	})
	if err != nil {
		return nil, models.AttentionCompleteness{}, err
	}
	chatIDs := make([]string, 0, len(facts.Chats))
	reason := ""
	chatsByExecutor := map[string][]models.WorkBoardEntry{}
	for _, item := range facts.Chats {
		chatIDs = append(chatIDs, item.ChatID)
		if _, exists := facts.Readings[item.ChatID]; !exists {
			reason = "isolated"
			continue
		}
		chatsByExecutor[item.ExecutorID] = append(chatsByExecutor[item.ExecutorID], item)
	}
	if q.Incomplete != nil {
		if reported := q.Incomplete(chatIDs); reported != "" {
			reason = reported
		}
	}
	sort.Slice(facts.Requests, func(i, j int) bool {
		a, b := facts.Requests[i], facts.Requests[j]
		if a.CreatedAt != b.CreatedAt {
			return a.CreatedAt < b.CreatedAt
		}
		if a.OwnerKind != b.OwnerKind {
			return a.OwnerKind < b.OwnerKind
		}
		return a.ID < b.ID
	})
	requestsByExecutor := map[string][]models.WorkBoardAttention{}
	for _, request := range facts.Requests {
		requestsByExecutor[request.ExecutorID] = append(requestsByExecutor[request.ExecutorID], request)
	}
	results := make([]models.ExecutorAttentionSummary, 0, len(ids))
	for _, id := range ids {
		entry := models.ExecutorAttentionSummary{ExecutorID: id, Kind: "waker", Chats: []models.ExecutorAttentionChat{}, Requests: []models.WorkBoardAttention{}}
		entry.MainConversationPreview = facts.MainPreviews[id]
		source, exists := facts.MainWorkCounts[id]
		if exists {
			entry.RunningChatCount = int64(len(source.RunningChats))
			entry.MainConversationRunning = len(source.RunningChats) > 0
			entry.MainConversationPending = source.HasPendingInput
			entry.Kind = source.SubjectType
		}
		kinds := map[models.WorkRef][]string{}
		requests := map[models.WorkRef][]models.WorkBoardAttention{}
		for _, request := range requestsByExecutor[id] {
			entry.Requests = append(entry.Requests, request)
			if !slices.Contains(entry.RequestKinds, request.Kind) {
				entry.RequestKinds = append(entry.RequestKinds, request.Kind)
			}
			work := models.WorkRef{Kind: constants.WorkOwnerKind(request.OwnerKind), ID: request.OwnerID}
			requests[work] = append(requests[work], request)
			if !slices.Contains(kinds[work], request.Kind) {
				kinds[work] = append(kinds[work], request.Kind)
			}
			if request.ChannelID == id {
				entry.Kind = "team"
			}
		}
		slices.Sort(entry.RequestKinds)
		entry.WaitingWorkCount += int64(len(kinds))
		entry.PendingRequestCount += int64(len(entry.Requests))
		if unread := facts.MainUnread[id]; unread.Count > 0 {
			entry.UnreadMessageCount += unread.Count
			entry.UnreadChatCount++
			entry.AwaitingViewWorkCount++
			entry.MainConversationUnreadGeneration = &unread.UnreadGeneration
		}
		var latest models.WorkBoardEntry
		for _, item := range chatsByExecutor[id] {
			if latest.OwnerID == "" || before(item, latest) {
				latest = item
			}
			reading := facts.Readings[item.ChatID]
			work := models.WorkRef{Kind: constants.WorkOwnerKind(item.OwnerKind), ID: item.OwnerID}
			if item.ChannelID == id {
				entry.Kind = "team"
			}
			if item.Activity == constants.ChannelActivityStateRunning && !source.RunningChats[item.ChatID] {
				entry.RunningChatCount++
			}
			if reading.UnreadMessageCount > 0 {
				entry.UnreadMessageCount += reading.UnreadMessageCount
				entry.UnreadChatCount++
				entry.AwaitingViewWorkCount++
			}
			sidebar := facts.SidebarChats[item.ChatID]
			if sidebar != nil || reading.UnreadMessageCount > 0 || len(kinds[work]) > 0 || item.Activity == constants.ChannelActivityStateRunning || item.LastStatus == "failed" {
				entry.Chats = append(entry.Chats, models.ExecutorAttentionChat{
					Work: work, Title: item.Title, ChatID: item.ChatID,
					Requests:           append([]models.WorkBoardAttention{}, requests[work]...),
					UnreadMessageCount: reading.UnreadMessageCount, FirstUnreadMessageID: reading.FirstUnreadMessageID,
					RequestKinds: append([]string{}, kinds[work]...),
					Activity:     item.Activity, LastStatus: item.LastStatus,
					SidebarChat: sidebar,
				})
			}
		}
		if latest.OwnerID != "" {
			entry.LatestChatID = latest.ChatID
			entry.LatestWork = &models.WorkRef{Kind: latest.OwnerKind, ID: latest.OwnerID}
			entry.LastStatus = latest.LastStatus
		}
		results = append(results, entry)
	}
	return results, models.AttentionCompleteness{Complete: reason == "", IncompleteReason: reason, Epoch: q.Epoch()}, nil
}
