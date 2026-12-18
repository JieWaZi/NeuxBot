package chat

import (
	"context"
	"encoding/json"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// locateExecution 在一个读事务中同时取得索引覆盖位置与匹配项。已追平就直接返回。
// 落后时只将尚未覆盖的日志合入这份快照，写回定位索引不决定本次输入是否已被接纳。
func (m *service) locateExecution(ctx context.Context, chatID, executionID, submissionID string) (*models.ChatExecutionLocation, int64, error) {
	indexes := m.queryIndexes
	for {
		if err := ctx.Err(); err != nil {
			return nil, 0, chatContextStatus(err)
		}
		latest, err := m.logStore.ReadLatestSequence(chatID)
		if err != nil {
			return nil, 0, err
		}

		var cursor int64
		var location *models.ChatExecutionLocation
		snapshotErr := indexes.transactionController.Transaction(ctx, func(tx context.Context) error {
			location = nil
			var err error
			cursor, err = indexes.chatController.ReadExecutionLocationCursor(tx, chatID)
			// 零游标包含旧格式。越过日志末尾的投影也不能作为有效前缀。
			if err != nil || cursor == 0 || cursor > latest {
				return err
			}
			location, err = indexes.chatController.ReadExecutionLocation(tx, chatID, executionID, submissionID)
			return err
		})
		if snapshotErr != nil {
			if ctx.Err() != nil {
				return nil, 0, chatContextStatus(ctx.Err())
			}
			// 定位表只是索引。没有一致的前缀时从原日志起点定位，不能沿用失败事务的局部结果。
			logx.Warnf("read chat execution locations failed: chat_id=%s error=%v", chatID, snapshotErr)
			cursor, location = 0, nil
		} else if cursor == latest {
			return location, latest, nil
		}

		from := cursor
		if cursor > latest {
			from = 0
		}
		tail, err := m.logStore.ReadExecutionIndexTail(chatID, from)
		if err != nil {
			return nil, 0, err
		}
		locations, err := executionTailLocations(chatID, tail)
		if err != nil {
			return nil, 0, err
		}
		location = matchExecutionTail(location, locations, executionID, submissionID)
		if snapshotErr != nil {
			// 未取得期望游标就没有比较写入的依据。
			return location, tail.LatestSequence, nil
		}
		err = indexes.transactionController.Transaction(ctx, func(tx context.Context) error {
			return indexes.chatController.AdvanceExecutionLocations(tx, chatID, cursor, tail.LatestSequence, locations)
		})
		if hasStatusErrorCode(err, status_error.Conflict.Code()) {
			// 另一读取者已推进游标。重新取完整快照，不能跨两个版本拼接位置。
			continue
		}
		if err != nil {
			if ctx.Err() != nil {
				return nil, 0, chatContextStatus(ctx.Err())
			}
			logx.Errorf("index chat execution locations failed: chat_id=%s error=%v", chatID, err)
		}
		return location, tail.LatestSequence, nil
	}
}

// executionTailLocations 只提取身份、起点和生命周期序号，不复制正文。
func executionTailLocations(chatID string, tail eventlog.ExecutionIndexTail) ([]models.ChatExecutionLocation, error) {
	locations := make([]models.ChatExecutionLocation, 0, len(tail.Records))
	byStart := map[int64]int{}
	for _, record := range tail.Records {
		location := models.ChatExecutionLocation{ChatID: chatID, ExecutionID: record.ExecutionID, Sequence: record.Sequence}
		if record.Type == constants.ChatEventTypeMessageInherited || record.Type == constants.ChatEventTypeUserMessageCreated {
			location.ExecutionID, location.MessageOnly = record.MessageID, true
		} else {
			var created eventlog.ExecutionCreatedData
			if json.Unmarshal(record.Data, &created) != nil {
				return nil, status_error.ChatLogCorrupted
			}
			location.SubmissionID = created.SubmissionID
			byStart[record.Sequence] = len(locations)
		}
		locations = append(locations, location)
	}
	for _, position := range tail.Positions {
		i, ok := byStart[position.ExecutionStartSequence]
		if !ok {
			return nil, status_error.ChatLogIndexCorrupted
		}
		location := &locations[i]
		if position.Lifecycle {
			location.LifecycleSequences = append(location.LifecycleSequences, position.Sequence)
		}
	}
	return locations, nil
}

// matchExecutionTail 保留最早的真实接纳。跨游标的执行只合并同一起点的生命周期。
func matchExecutionTail(previous *models.ChatExecutionLocation, tail []models.ChatExecutionLocation, executionID, submissionID string) *models.ChatExecutionLocation {
	for i := range tail {
		next := &tail[i]
		switch {
		case executionID != "":
			if next.ExecutionID != executionID {
				continue
			}
		case submissionID != "":
			if next.SubmissionID != submissionID {
				continue
			}
		case next.MessageOnly:
			continue
		}
		if previous == nil || next.Sequence < previous.Sequence {
			selected := *next
			previous = &selected
		} else if next.Sequence == previous.Sequence {
			merged := models.MergeExecutionLocationTail(previous, *next)
			previous = &merged
		}
	}
	return previous
}

// readExecutionWindow 只读取已覆盖的执行生命周期位置。
func (m *service) readExecutionWindow(ctx context.Context, chatID, executionID string) (eventlog.ExecutionWindow, error) {
	location, covered, err := m.locateExecution(ctx, chatID, executionID, "")
	if err != nil {
		return eventlog.ExecutionWindow{}, err
	}
	return m.readLocatedExecution(chatID, location, covered)
}

func (m *service) readLocatedExecution(chatID string, location *models.ChatExecutionLocation, covered int64) (eventlog.ExecutionWindow, error) {
	positions := eventlog.ExecutionFactPositions{LatestSequence: covered}
	if location != nil && !location.MessageOnly {
		positions.StartSequence = location.Sequence
		positions.LifecycleSequences = location.LifecycleSequences
	}
	return m.logStore.ReadExecutionFacts(chatID, positions)
}
