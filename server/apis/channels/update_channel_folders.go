package channels

import (
	"context"
	"path/filepath"
	"slices"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/projectsource"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 更新团队文件夹
type UpdateChannelFolders struct {
	// 请求方法
	ginx.MethodPatch
	// 团队标识
	ChannelID string `in:"path" name:"channelId" validate:"required,max=32"`
	// 请求体
	Body UpdateChannelFoldersRequest `in:"body"`
}

// 团队文件夹更新请求
type UpdateChannelFoldersRequest struct {
	// 文件夹路径
	Path string `json:"path" validate:"required,max=4096"`
	// 文件夹操作
	Action string `json:"action" validate:"required,oneof=add remove"`
}

// Path 返回团队文件夹管理接口。
func (*UpdateChannelFolders) Path() string { return "/:channelId/folders" }

// Output 增减团队文件夹并保留已接纳工作的范围。
// @err[ChannelNotFound][40400000012][团队不存在]
func (o *UpdateChannelFolders) Output(http *gin.Context) (interface{}, error) {
	path := strings.TrimSpace(o.Body.Path)
	if !filepath.IsAbs(path) {
		return nil, ginx.WithStack(status_error.BadRequest)
	}
	switch o.Body.Action {
	case "add":
		source, err := projectsource.Resolve(path)
		if err != nil {
			return nil, ginx.WithStack(status_error.ProjectSourceUnavailable)
		}
		path = source.Path
	case "remove":
	default:
		return nil, ginx.WithStack(status_error.BadRequest)
	}
	ctx, release, err := teamwork.Acquire(http.Request.Context(), o.ChannelID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	defer release()
	err = global.TransactionControllerManager.Transaction(ctx, func(tx context.Context) error {
		team, err := global.ChannelControllerManager.Get(tx, o.ChannelID)
		if err != nil {
			return err
		}
		folders := team.Folders
		index := slices.Index(folders, path)
		if o.Body.Action == "remove" {
			if index < 0 {
				return nil
			}
			folders = slices.Delete(folders, index, index+1)
		} else {
			if index >= 0 {
				return nil
			}
			folders = append(folders, path)
		}
		return global.ChannelControllerManager.UpdateFolders(tx, team.ID, folders)
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return ginx.CommonSuccessResponse(), nil
}
