package main_conversations

import (
	"cmp"
	"context"
	"maps"
	"math"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// MainConversationQuestion 保留团队会话内同一张问答卡的来源及创建位置。
type MainConversationQuestion struct {
	// 问题
	messageview.MessageQuestion
	// 来源会话
	WorkChatID string `json:"workChatId"`
	// 发起伙伴
	SourceWakerID string `json:"sourceWakerId"`
	// 发起执行
	ExecutionID string `json:"executionId"`
	// 原交办
	InputMessageID string `json:"inputMessageId,omitempty"`
	// 发起时间
	RequestedAt int64 `json:"requestedAt"`
}

type mainQuestionTurn struct {
	// inputID 是已接纳的公开交办标识。
	inputID string
	// wakerID 是来源 Chat 绑定的真实伙伴。
	wakerID string
	// active 表示当前主会话可查看该轮的待答请求。
	active bool
	// messages 是原日志投影出的问答，包括创建位置和处理结果。
	messages []messageview.Message
}

type mainQuestionTurns map[string]map[string]mainQuestionTurn

func readMainQuestions(ctx context.Context, conversationID string, rows []models.MainConversationMessage, activity []models.MainConversationActivity) (mainQuestionTurns, error) {
	turns := make(mainQuestionTurns)
	add := func(chatID, executionID, inputID string, active bool) {
		if chatID == "" || executionID == "" {
			return
		}
		byExecution := turns[chatID]
		if byExecution == nil {
			byExecution = make(map[string]mainQuestionTurn)
			turns[chatID] = byExecution
		}
		turn := byExecution[executionID]
		if turn.inputID == "" {
			turn.inputID = inputID
		}
		turn.active = turn.active || active
		byExecution[executionID] = turn
	}
	for _, row := range rows {
		add(row.SourceChatID, publicInputExecution(row), row.ID, false)
	}
	for _, work := range activity {
		if work.WaitingElicitation {
			add(work.WorkChatID, work.ExecutionID, work.InputMessageID, true)
		}
	}
	if len(turns) == 0 {
		return turns, nil
	}
	owned, err := global.MainConversationControllerManager.OwnedWorkSources(ctx, conversationID, slices.Collect(maps.Keys(turns)))
	if err != nil {
		return nil, err
	}
	for _, source := range owned {
		byExecution := turns[source.WorkChatID]
		questions, err := global.ChatService.ReadExecutionQuestionMessages(ctx, source.WorkChatID, slices.Collect(maps.Keys(byExecution)))
		if err != nil {
			if isUnavailableSourceHistory(err) {
				continue
			}
			return nil, err
		}
		for executionID, messages := range questions {
			turn, selected := byExecution[executionID]
			if !selected {
				continue
			}
			turn.wakerID, turn.messages = source.WakerID, messages
			byExecution[executionID] = turn
		}
	}
	return turns, nil
}

// resolveEarlierInputs 在分页截断同一轮输入时，沿用旧页的原交办，避免补充消息重复展示问答。
func (turns mainQuestionTurns) resolveEarlierInputs(ctx context.Context, conversationID string, rows []models.MainConversationMessage, defaultConversation bool) error {
	candidates := make(mainQuestionTurns)
	for _, row := range rows {
		if row.Role != string(constants.MessageRoleUser) {
			continue
		}
		id := publicInputExecution(row)
		turn := turns[row.SourceChatID][id]
		if turn.inputID != row.ID || len(turn.messages) == 0 {
			continue
		}
		if candidates[row.SourceChatID] == nil {
			candidates[row.SourceChatID] = make(map[string]mainQuestionTurn)
		}
		candidates[row.SourceChatID][id] = turn
	}
	return turns.attachQuestionInputs(ctx, conversationID, defaultConversation, candidates)
}

// readRecentTeamQuestions 补齐请求时间已进入最新窗口、原交办在旧页的已处理问答。
func readRecentTeamQuestions(ctx context.Context, conversationID string, rows []models.MainConversationMessage, defaultConversation bool, turns mainQuestionTurns) error {
	since := int64(math.MaxInt64)
	for _, row := range rows {
		if row.CreatedAt > 0 {
			since = min(since, row.CreatedAt)
		}
	}
	if since == math.MaxInt64 || global.ChatService == nil {
		return nil
	}
	sources, err := global.MainConversationControllerManager.RecentQuestionSources(ctx, conversationID, since)
	if err != nil {
		return err
	}
	recent := make(mainQuestionTurns)
	for _, source := range sources {
		messages, err := global.ChatService.ReadQuestionMessagesSince(ctx, source.WorkChatID, since)
		if isUnavailableSourceHistory(err) {
			continue
		}
		if err != nil {
			return err
		}
		for id, questions := range messages {
			if _, known := turns[source.WorkChatID][id]; known {
				continue
			}
			settled := slices.DeleteFunc(questions, func(q messageview.Message) bool { return q.Question.Result == "" })
			if len(settled) == 0 {
				continue
			}
			if recent[source.WorkChatID] == nil {
				recent[source.WorkChatID] = make(map[string]mainQuestionTurn)
			}
			recent[source.WorkChatID][id] = mainQuestionTurn{wakerID: source.WakerID, messages: settled}
		}
	}
	return turns.attachQuestionInputs(ctx, conversationID, defaultConversation, recent)
}

// attachQuestionInputs 按来源和执行匹配最早的可见交办，避免同轮补充输入改变问答归属。
func (turns mainQuestionTurns) attachQuestionInputs(ctx context.Context, conversationID string, defaultConversation bool, candidates mainQuestionTurns) error {
	if len(candidates) == 0 {
		return nil
	}
	executions := make(map[string]struct{})
	for _, byExecution := range candidates {
		for id := range byExecution {
			executions[id] = struct{}{}
		}
	}
	anchors, err := global.MainConversationControllerManager.QuestionInputAnchors(ctx, conversationID, slices.Collect(maps.Keys(executions)), defaultConversation)
	if err != nil {
		return err
	}
	for _, row := range anchors {
		id := row.SourceExecutionID
		if id == "" && row.Role == string(constants.MessageRoleUser) {
			id = row.ID
		}
		turn, found := candidates[row.SourceChatID][id]
		if !found {
			continue
		}
		delete(candidates[row.SourceChatID], id)
		turn.inputID = row.ID
		if turns[row.SourceChatID] == nil {
			turns[row.SourceChatID] = make(map[string]mainQuestionTurn)
		}
		turns[row.SourceChatID][id] = turn
	}
	return nil
}

func (turns mainQuestionTurns) teamTimeline() []MainConversationQuestion {
	var questions []MainConversationQuestion
	for workChatID, byExecution := range turns {
		for executionID, turn := range byExecution {
			for _, message := range turn.messages {
				question := *message.Question
				if question.Result == "" && !turn.active {
					continue
				}
				// 操作和临时地址只从再次核验的工作快照读取。
				question.URL = ""
				questions = append(questions, MainConversationQuestion{
					MessageQuestion: question, WorkChatID: workChatID, SourceWakerID: turn.wakerID,
					ExecutionID: executionID, InputMessageID: turn.inputID, RequestedAt: message.CreatedAt,
				})
			}
		}
	}
	slices.SortFunc(questions, func(a, b MainConversationQuestion) int {
		return cmp.Or(
			cmp.Compare(a.RequestedAt, b.RequestedAt),
			cmp.Compare(a.WorkChatID, b.WorkChatID),
			cmp.Compare(a.ExecutionID, b.ExecutionID),
			cmp.Compare(a.ElicitationID, b.ElicitationID),
		)
	})
	return questions
}
