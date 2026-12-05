// Package projects 提供工作区项目 CRUD 接口。
package projects

import "github.com/shrewx/ginx"

// Router 是工作区项目接口路由。
var Router = ginx.NewRouter(ginx.Group("/projects"))

// PartnerSelectionRouter 管理伙伴对工作区项目的选用关系。
var PartnerSelectionRouter = ginx.NewRouter(ginx.Group("/wakers/:wakerId/project-selections"))

func init() {
	Router.Register(&ListProjects{})
	Router.Register(&CreateProject{})
	Router.Register(&GetProject{})
	Router.Register(&UpdateProject{})
	Router.Register(&DeleteProject{})
	Router.Register(&SetTeamProjectSelection{})
	PartnerSelectionRouter.Register(&SetPartnerProjectSelection{})
}
