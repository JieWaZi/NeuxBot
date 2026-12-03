// Package wakers 提供伙伴 CRUD 接口。
package wakers

import "github.com/shrewx/ginx"

// Router 是伙伴接口路由。
var Router = ginx.NewRouter(ginx.Group("/wakers"))

func init() {
	Router.Register(&ListWakers{})
	Router.Register(&ListWakerNavigationGroups{})
	Router.Register(&MoveWakerToNavigationGroup{})
	Router.Register(&PlaceWakerInNavigation{})
	Router.Register(&ImportWakerNavigationGroups{})
	Router.Register(&CreateWaker{})
	Router.Register(&DuplicateWaker{})
	Router.Register(&StartWakerOnboarding{})
	Router.Register(&GetWaker{})
	Router.Register(&GetWakerWorkRecord{})
	Router.Register(&GetWakerRecentProject{})
	Router.Register(&UpdateWaker{})
	Router.Register(&UpdateWakerDefaultModel{})
	Router.Register(&UpdateWakerDelegationModel{})
	Router.Register(&UpdateWakerExecutionPreferences{})
	Router.Register(&DeleteWaker{})
	Router.Register(&ListWakerDocuments{})
	Router.Register(&GetWakerDocument{})
	Router.Register(&UpdateWakerDocument{})
	Router.Register(&ExportWakerProfile{})
}
