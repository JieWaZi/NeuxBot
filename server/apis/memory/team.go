package memory

import (
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	internalmemory "github.com/JieWaZi/NeuxBot/server/internal/memory"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 团队记忆列表
type ListTeamMemories struct {
	// 请求方法
	ginx.MethodGet
	// 团队标识
	TeamID string `in:"path" name:"teamId" validate:"required,max=32"`
	// 核心记忆
	Core *bool `in:"query" name:"core"`
	// 搜索关键字
	Query string `in:"query" name:"query"`
	// 页码
	PageNum int `in:"query" name:"pageNum"`
	// 每页数量
	PageSize int `in:"query" name:"pageSize"`
	// 时间起点
	UpdatedAtStart int64 `in:"query" name:"updatedAtStart"`
	// 时间终点
	UpdatedAtEnd int64 `in:"query" name:"updatedAtEnd"`
}

// Path 返回团队记忆管理接口。
func (*ListTeamMemories) Path() string { return "/teams/:teamId/memories" }

// Output 列出团队在当前筛选下的记忆。
func (l *ListTeamMemories) Output(ctx *gin.Context) (interface{}, error) {
	scope, err := teamMemoryContext(ctx, l.TeamID)
	if err != nil {
		return ListMemoriesResponse{}, ginx.WithStack(err)
	}
	query := ListMemories{Core: l.Core, Query: l.Query, PageNum: l.PageNum, PageSize: l.PageSize, UpdatedAtStart: l.UpdatedAtStart, UpdatedAtEnd: l.UpdatedAtEnd}
	if err := query.validate(); err != nil {
		return ListMemoriesResponse{}, err
	}
	return query.list(ctx, scope.PartnerID)
}

// 创建团队记忆
type CreateTeamMemory struct {
	// 请求方法
	ginx.MethodPost
	// 团队标识
	TeamID string `in:"path" name:"teamId" validate:"required,max=32"`
	// 请求体
	Body MemoryMutationRequest `in:"body"`
}

// Path 返回团队记忆管理接口。
func (*CreateTeamMemory) Path() string { return "/teams/:teamId/memories" }

// Output 在团队范围保存一条普通记忆。
func (o *CreateTeamMemory) Output(ctx *gin.Context) (interface{}, error) {
	return mutateTeamMemory(ctx, o.TeamID, func(scope internalmemory.Context) error {
		_, err := global.MemoryService.Write(ctx, scope, o.Body.Content)
		return err
	})
}

// 更新团队记忆
type UpdateTeamMemory struct {
	// 请求方法
	ginx.MethodPut
	// 团队标识
	TeamID string `in:"path" name:"teamId" validate:"required,max=32"`
	// 记忆标识
	MemoryID string `in:"path" name:"memoryId" validate:"required"`
	// 请求体
	Body MemoryMutationRequest `in:"body"`
}

// Path 返回团队记忆管理接口。
func (*UpdateTeamMemory) Path() string { return "/teams/:teamId/memories/:memoryId" }

// Output 更新团队指定记忆的正文。
func (o *UpdateTeamMemory) Output(ctx *gin.Context) (interface{}, error) {
	return mutateTeamMemory(ctx, o.TeamID, func(scope internalmemory.Context) error {
		return global.MemoryService.Update(ctx, scope, o.MemoryID, o.Body.Content)
	})
}

// 删除团队记忆
type DeleteTeamMemory struct {
	// 请求方法
	ginx.MethodDelete
	// 团队标识
	TeamID string `in:"path" name:"teamId" validate:"required,max=32"`
	// 记忆标识
	MemoryID string `in:"path" name:"memoryId" validate:"required"`
}

// Path 返回团队记忆管理接口。
func (*DeleteTeamMemory) Path() string { return "/teams/:teamId/memories/:memoryId" }

// Output 遗忘团队指定的记忆。
func (o *DeleteTeamMemory) Output(ctx *gin.Context) (interface{}, error) {
	return mutateTeamMemory(ctx, o.TeamID, func(scope internalmemory.Context) error {
		return global.MemoryService.Forget(ctx, scope, o.MemoryID)
	})
}

// 设置团队核心记忆
type SetTeamMemoryCore struct {
	// 请求方法
	ginx.MethodPut
	// 团队标识
	TeamID string `in:"path" name:"teamId" validate:"required,max=32"`
	// 记忆标识
	MemoryID string `in:"path" name:"memoryId" validate:"required"`
	// 请求体
	Body SetMemoryCoreRequest `in:"body"`
}

// Path 返回团队记忆管理接口。
func (*SetTeamMemoryCore) Path() string { return "/teams/:teamId/memories/:memoryId/core" }

// Output 改变团队记忆的核心分类。
func (o *SetTeamMemoryCore) Output(ctx *gin.Context) (interface{}, error) {
	if o.Body.Core == nil {
		return nil, ginx.WithStack(status_error.BadRequest)
	}
	return mutateTeamMemory(ctx, o.TeamID, func(scope internalmemory.Context) error {
		return global.MemoryService.SetCore(ctx, scope.PartnerID, o.MemoryID, *o.Body.Core)
	})
}

func teamMemoryContext(ctx *gin.Context, id string) (internalmemory.Context, error) {
	if global.MemoryService == nil {
		return internalmemory.Context{}, status_error.MemoryServiceUnavailable
	}
	if _, err := global.ChannelControllerManager.Get(ctx, id); err != nil {
		return internalmemory.Context{}, err
	}
	return internalmemory.Context{PartnerID: internalmemory.TeamOwnerKey(id)}, nil
}

func mutateTeamMemory(ctx *gin.Context, id string, mutate func(internalmemory.Context) error) (*ginx.CommonResponse, error) {
	_, release, err := teamwork.Acquire(ctx.Request.Context(), id)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	defer release()
	scope, err := teamMemoryContext(ctx, id)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	if err := mutate(scope); err != nil {
		return nil, ginx.WithStack(err)
	}
	global.PublishTeamMemoryChanged(id)
	return ginx.CommonSuccessResponse(), nil
}
