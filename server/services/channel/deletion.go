package channel

import (
	"context"
	"slices"
	"sort"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
)

// DeleteThread 永久删除一个团队对话及其成员 Chat。
func (s *service) DeleteThread(ctx context.Context, channelID string, threadID string) error {
	channelID = strings.TrimSpace(channelID)
	threadID = strings.TrimSpace(threadID)
	if channelID == "" || threadID == "" {
		return status_error.BadRequest
	}
	locked, release, lockErr := teamwork.Acquire(ctx, channelID)
	if lockErr != nil {
		return lockErr
	}
	ctx = locked
	defer release()
	if _, err := s.channels.Get(ctx, channelID); err != nil {
		return err
	}
	thread, err := s.threads.Get(ctx, threadID)
	if err != nil {
		return err
	}
	if thread.ChannelID != channelID || thread.ReadyAt == nil {
		return status_error.ChannelThreadNotFound.WithParams(
			map[string]interface{}{"ThreadID": threadID},
		)
	}
	chatIDs, err := s.threads.ListChatIDs(ctx, threadID)
	if err != nil {
		return err
	}
	return s.chats.DeleteChatsAtomically(ctx, chatIDs, func(transactionContext context.Context) error {
		return s.threads.Delete(transactionContext, threadID)
	})
}

// DeleteChannel 永久删除团队、全部团队对话及其成员 Chat。
func (s *service) DeleteChannel(ctx context.Context, channelID string) error {
	channelID = strings.TrimSpace(channelID)
	if channelID == "" {
		return status_error.BadRequest
	}
	if _, err := s.channels.Get(ctx, channelID); err != nil {
		return err
	}
	return s.deleteChannelIgnoringActiveWork(ctx, channelID)
}

// deleteChannelIgnoringActiveWork 删除团队拥有的全部工作 Chat，并在同一删除事务里清理团队记录。
func (s *service) deleteChannelIgnoringActiveWork(ctx context.Context, channelID string) error {
	chatIDs, err := s.channelDeletionChatIDs(ctx, channelID)
	if err != nil {
		return err
	}
	options := chat.DeletionOptions{
		Scope: controllers.ChatDeletionScope{TeamIDs: []string{channelID}},
		Commit: func(ctx context.Context, commit func(context.Context) error) error {
			locked, release, err := teamwork.Acquire(ctx, channelID)
			if err != nil {
				return err
			}
			defer release()
			return commit(locked)
		},
		Check: func(ctx context.Context) error {
			if _, err := s.channels.Get(ctx, channelID); err != nil {
				return err
			}
			current, err := s.channelDeletionChatIDs(ctx, channelID)
			if err != nil {
				return err
			}
			if !slices.Equal(chatIDs, current) {
				return status_error.Conflict
			}
			return nil
		},
	}
	return s.chats.DeleteChatsAtomicallyChecked(ctx, chatIDs, options, func(transactionContext context.Context) error {
		if err := s.threads.DeleteByChannel(transactionContext, channelID); err != nil {
			return err
		}
		return s.channels.Delete(transactionContext, channelID)
	})
}

// channelDeletionChatIDs 查询主会话与旧线程关系。标准 Chat 由 Chat 服务按权威日志归属纳入范围。
func (s *service) channelDeletionChatIDs(ctx context.Context, channelID string) ([]string, error) {
	threadIDs, err := s.threads.ListIDsByChannel(ctx, channelID)
	if err != nil {
		return nil, err
	}
	chatIDs, err := s.channels.ListMainWorkChatIDs(ctx, channelID)
	if err != nil {
		return nil, err
	}
	for _, threadID := range threadIDs {
		ids, err := s.threads.ListChatIDs(ctx, threadID)
		if err != nil {
			return nil, err
		}
		chatIDs = append(chatIDs, ids...)
	}
	sort.Strings(chatIDs)
	return chatIDs, nil
}
