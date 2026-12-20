// Package search 提供工作台全局搜索。
package search

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/apis/work_tickets"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// SearchWorkspace 搜索工作区
type SearchWorkspace struct {
	ginx.MethodGet
	// 关键词
	Query string `in:"query" name:"query" validate:"max=120"`
	// 页码
	Page int `in:"query" name:"page" validate:"min=0,max=1000000"`
}

// WorkspaceResults 工作区搜索结果
type WorkspaceResults struct {
	// 伙伴
	Partners []controllers.SearchEntry `json:"partners,omitempty"`
	// 团队
	Teams []controllers.SearchEntry `json:"teams,omitempty"`
	// 任务会话
	Chats []controllers.SearchEntry `json:"chats,omitempty"`
	// 团队会话
	Conversations []controllers.SearchEntry `json:"conversations,omitempty"`
	// 工单
	Work []controllers.SearchEntry `json:"work,omitempty"`
	// 技能
	Skills []controllers.SearchEntry `json:"skills,omitempty"`
	// 连接器
	Connectors []controllers.SearchEntry `json:"connectors,omitempty"`
	// 工作流
	Workflows []controllers.SearchEntry `json:"workflows,omitempty"`
	// 自动任务
	Tasks []controllers.SearchEntry `json:"tasks,omitempty"`
	// 还有结果
	HasMore bool `json:"hasMore"`
}

// Path 返回工作区搜索路径。
func (*SearchWorkspace) Path() string { return "/search" }

// Output 在同一快照内确认工单目标，插件目录使用独立的浏览接口。
func (o *SearchWorkspace) Output(ctx *gin.Context) (interface{}, error) {
	term := strings.TrimSpace(o.Query)
	const size = 8
	var result WorkspaceResults
	err := global.TransactionControllerManager.Transaction(ctx.Request.Context(), func(tx context.Context) error {
		page, err := global.WorkspaceSearchManager.Search(tx, term, o.Page*size, size)
		if err != nil {
			return err
		}
		result = WorkspaceResults{}
		take := func(items []controllers.SearchEntry) []controllers.SearchEntry {
			if len(items) > size {
				result.HasMore = true
				return items[:size]
			}
			return items
		}
		result.Partners = take(page.Partners)
		result.Teams = take(page.Teams)
		result.Chats = take(page.Chats)
		result.Conversations = take(page.Conversations)
		result.Skills = take(page.Skills)
		result.Connectors = take(page.Connectors)
		result.Workflows = take(page.Workflows)
		result.Tasks = take(page.Tasks)
		if term != "" {
			work, err := searchVisibleWork(tx, term, o.Page*size, size)
			if err != nil {
				return err
			}
			result.Work = take(work)
		}
		return nil
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

// searchVisibleWork 按核验后的可见条目计算页码，多取一条判断续页。
// 数据库游标只在本次事务内推进，不向客户端暴露未获授权的工单身份或匹配数量。
func searchVisibleWork(tx context.Context, term string, skip, size int) ([]controllers.SearchEntry, error) {
	var items []controllers.SearchEntry
	var before int64
	var beforeID string
	for len(items) <= size {
		limit := min(64, skip+size+1)
		rows, err := global.WorkspaceSearchManager.SearchTicketCandidates(tx, term, before, beforeID, limit)
		if err != nil {
			return nil, err
		}
		visible, err := work_tickets.SearchWorkDestinations(tx, rows, term)
		if err != nil {
			return nil, err
		}
		start := min(skip, len(visible))
		skip -= start
		items = append(items, visible[start:]...)
		if len(rows) < limit {
			break
		}
		last := rows[len(rows)-1]
		before, beforeID = last.CreatedAt, last.ID
	}
	return items, nil
}
