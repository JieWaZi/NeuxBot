package channels

import (
	"context"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 更新团队设置
type UpdateChannelSettings struct {
	// 请求方法
	ginx.MethodPatch
	// 团队标识
	ChannelID string `in:"path" name:"channelId" validate:"required,max=32"`
	// 请求体
	Body UpdateChannelSettingsRequest `in:"body"`
}

// 团队设置请求
type UpdateChannelSettingsRequest struct {
	// 团队资料
	Identity *ChannelIdentityInput `json:"identity,omitempty"`
	// 成员配置
	Membership *ChannelMembershipInput `json:"membership,omitempty"`
}

// 团队资料输入
type ChannelIdentityInput struct {
	// 团队名称
	Name string `json:"name" validate:"required,max=80"`
	// 团队简介
	Description string `json:"description" validate:"max=1000"`
}

// 团队成员配置
type ChannelMembershipInput struct {
	// 负责人标识
	LeadWakerID string `json:"leadWakerId" validate:"required,max=32"`
	// 团队成员
	Members []ChannelMemberInput `json:"members" validate:"required,min=2,max=5,dive"`
}

// Path 返回团队设置的局部更新地址。
func (*UpdateChannelSettings) Path() string { return "/:channelId/settings" }

// Validate 要求一次只提交资料或成员配置。
func (o *UpdateChannelSettings) Validate(*gin.Context) error {
	if (o.Body.Identity == nil) == (o.Body.Membership == nil) {
		return ginx.WithStack(status_error.BadRequest)
	}
	if identity := o.Body.Identity; identity != nil {
		identity.Name = util.NormalizeName(identity.Name)
		identity.Description = strings.TrimSpace(identity.Description)
		if identity.Name == "" {
			return ginx.WithStack(status_error.BadRequest)
		}
	}
	return nil
}

// Output 独立保存团队资料或成员配置。
// @err[ChannelNotFound][40400000012][团队不存在]
// @err[ChannelNameConflict][40900000015][团队名称已存在]
func (o *UpdateChannelSettings) Output(http *gin.Context) (interface{}, error) {
	ctx, release, err := teamwork.Acquire(http.Request.Context(), o.ChannelID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	defer release()
	channels := global.ChannelControllerManager
	err = global.TransactionControllerManager.Transaction(ctx, func(tx context.Context) error {
		channel, err := channels.Get(tx, o.ChannelID)
		if err != nil {
			return err
		}
		if identity := o.Body.Identity; identity != nil {
			if channel.Name == identity.Name && channel.Description == identity.Description {
				return nil
			}
			channel.Name, channel.Description = identity.Name, identity.Description
			channel.UpdatedAt = time.Now().UnixMilli()
			return channels.UpdateIdentity(tx, channel)
		}
		membership := o.Body.Membership
		input, err := normalizeChannelInput(ChannelInput{Name: channel.Name, Description: channel.Description,
			LeadWakerID: membership.LeadWakerID, Members: membership.Members})
		if err != nil {
			return err
		}
		if err := resolveChannelMembers(tx, &input); err != nil {
			return err
		}
		updated, members := channelModels(channel.ID, input, channel.CreatedAt)
		return channels.Update(tx, updated, members)
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	if o.Body.Membership != nil {
		global.WakeWorkTicketCollaboration()
	}
	return ginx.CommonSuccessResponse(), nil
}
