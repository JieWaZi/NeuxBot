package chat

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// ForkPublicationReader 与来源历史共用主体授权和按执行查询的公开发言。
type ForkPublicationReader interface {
	Source(context.Context, string, string, string) (models.MainConversationWork, error)
	WorkPublications(context.Context, models.MainConversationWork, []string) ([]models.MainConversationMessage, error)
}

// fillForkReplies 在重分配身份前冻结工作记录中的公开发言。旧分支仅在原来源仍可访问时补读。
func (j *conversationJournal) fillForkReplies(ctx context.Context, records []eventlog.Record, messages []messageview.Message, preparing bool) error {
	if j.forkPublications == nil || len(records) == 0 {
		return nil
	}
	var created eventlog.ChatCreatedData
	byExecution := make(map[string]*messageview.Message)
	for i := range messages {
		m := &messages[i]
		if (!preparing && !m.Inherited) || m.Role != constants.MessageRoleAssistant || m.Question != nil || m.ExecutionID == "" {
			continue
		}
		if strings.TrimSpace(m.Content) != "" || m.AssistantResponseText(false) != "" {
			continue
		}
		if created.WakerID == "" {
			if records[0].Type != constants.ChatEventTypeCreated || json.Unmarshal(records[0].Data, &created) != nil {
				return status_error.ChatLogCorrupted
			}
			if created.WakerID == "" || created.ThreadWorkspaceID != "" {
				return nil
			}
		}
		if m.Inherited {
			if m.InheritedSourceID != "" && m.SourceChatID != "" && m.SourceChatID == created.ForkSourceChatID {
				byExecution[m.InheritedSourceID] = m
			}
		} else if created.HiddenFromWakerHistory && created.ForkSourceChatID == "" {
			byExecution[m.ExecutionID] = m
		}
	}
	if len(byExecution) == 0 {
		return nil
	}
	source := records[0].ChatID
	if created.ForkSourceChatID != "" {
		source = created.ForkSourceChatID
	}
	work, err := j.forkPublications.Source(ctx, "waker", created.WakerID, source)
	if util.HasStatusCode(err, status_error.ChatNotFound) || util.HasStatusCode(err, status_error.AgentOperationForbidden) ||
		util.HasStatusCode(err, status_error.WakerNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if work.WakerID != created.WakerID || work.WorkChatID != source {
		return nil
	}
	ids := make([]string, 0, len(byExecution))
	for id := range byExecution {
		ids = append(ids, id)
	}
	for batch := range slices.Chunk(ids, 100) {
		posts, err := j.forkPublications.WorkPublications(ctx, work, batch)
		if err != nil {
			return err
		}
		for _, post := range posts {
			m := byExecution[post.SourceExecutionID]
			if m == nil || strings.TrimSpace(post.Content) == "" {
				continue
			}
			m.DisplayParts = slices.DeleteFunc(m.DisplayParts, func(p messageview.MessageDisplayPart) bool {
				return p.Type == constants.MessageDisplayPartProcessCommentary && strings.TrimSpace(p.Text) == strings.TrimSpace(post.Content)
			})
			if m.Content != "" {
				m.Content += "\n\n"
			}
			m.Content += post.Content
			m.DisplayParts = append(m.DisplayParts, messageview.MessageDisplayPart{ID: m.ID + ":" + post.ID, Type: constants.MessageDisplayPartText, Text: post.Content})
			m.Readable = true
		}
	}
	return nil
}
