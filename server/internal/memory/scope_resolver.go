package memory

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

const teamOwnerPrefix = "team:"

// TeamOwnerKey 将团队标识映射为记忆库内独立的归属键。
func TeamOwnerKey(id string) string {
	if id == "" {
		return ""
	}
	return teamOwnerPrefix + id
}

// TeamReader 读取团队归属，供记忆存储清理孤儿记录。
type TeamReader interface {
	// Get 返回当前团队或 ChannelNotFound。
	Get(ctx context.Context, id string) (models.Channel, error)
}

// NewOwnerExistsResolver 核对历史伙伴键和显式命名的团队键。
func NewOwnerExistsResolver(wakers WakerReader, teams TeamReader) PartnerExists {
	partnerExists := NewPartnerExistsResolver(wakers)
	return func(ctx context.Context, key string) (bool, error) {
		id, team := strings.CutPrefix(key, teamOwnerPrefix)
		if !team {
			return partnerExists(ctx, key)
		}
		_, err := teams.Get(ctx, id)
		if util.HasStatusCode(err, status_error.ChannelNotFound) {
			return false, nil
		}
		return err == nil, err
	}
}

// WakerReader 读取伙伴归属，供记忆存储清理孤儿记录。
type WakerReader interface {
	// Get 返回当前伙伴或 WakerNotFound。
	Get(ctx context.Context, id string) (models.Waker, error)
}

// NewPartnerExistsResolver 将伙伴查找映射为存在性，保留数据库错误。
func NewPartnerExistsResolver(wakers WakerReader) PartnerExists {
	return func(ctx context.Context, partnerID string) (bool, error) {
		_, err := wakers.Get(ctx, partnerID)
		if util.HasStatusCode(err, status_error.WakerNotFound) {
			return false, nil
		}
		return err == nil, err
	}
}
