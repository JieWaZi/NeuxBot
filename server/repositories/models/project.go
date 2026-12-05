// Package models 定义 NeuxBot 的 GORM 持久化模型。
package models

import "github.com/shrewx/ginx/pkg/dbhelper"

func init() {
	dbhelper.RegisterTable(&Project{})
	dbhelper.RegisterTable(&ProjectSourceBinding{})
	dbhelper.RegisterTable(&PartnerProjectSelection{})
	dbhelper.RegisterTable(&TeamProjectSelection{})
}

// Project 保存当前工作区的项目配置。
type Project struct {
	// ID 是 32 位无连字符 UUID。
	ID string `gorm:"column:id;type:varchar(32);primaryKey" json:"id"`
	// Shared 表示项目列在工作区的全局项目中。
	Shared bool `gorm:"column:shared;not null;default:false;uniqueIndex:idx_workspace_projects_shared_name,priority:1" json:"shared"`
	// Name 是所属项目列表内唯一的项目展示名称。
	Name string `gorm:"column:name;type:varchar(80);not null;uniqueIndex:idx_workspace_projects_shared_name,priority:2" json:"name"`
	// Brief 是只用于界面展示的项目简介。
	Brief string `gorm:"column:brief;type:text;not null;default:''" json:"brief"`
	// CreatedAt 是记录创建时的 Unix 毫秒时间。
	CreatedAt int64 `gorm:"column:created_at;autoCreateTime:milli" json:"createdAt"`
	// UpdatedAt 是项目配置最近修改时的 Unix 毫秒时间。
	UpdatedAt int64 `gorm:"column:updated_at;autoUpdateTime:milli;index" json:"updatedAt"`
}

// TableName 返回项目模型使用的表名。
func (Project) TableName() string {
	return "workspace_projects"
}

// PartnerProjectSelection 保存伙伴显式选用的工作区项目。
type PartnerProjectSelection struct {
	// WakerID 是选用项目的伙伴标识。
	WakerID string `gorm:"column:waker_id;type:varchar(32);primaryKey"`
	// ProjectID 是被选用的工作区项目标识。
	ProjectID string `gorm:"column:project_id;type:varchar(32);primaryKey;index"`
}

// TableName 返回伙伴选用项目关联表的名称。
func (PartnerProjectSelection) TableName() string {
	return "partner_project_selections"
}

// TeamProjectSelection 保存团队显式选用的工作区项目。
type TeamProjectSelection struct {
	// ChannelID 是选用项目的团队标识。
	ChannelID string `gorm:"column:channel_id;type:varchar(32);primaryKey"`
	// ProjectID 是被选用的工作区项目标识。
	ProjectID string `gorm:"column:project_id;type:varchar(32);primaryKey;index"`
}

// TableName 返回团队选用项目关联表的名称。
func (TeamProjectSelection) TableName() string { return "team_project_selections" }

// ProjectSourceBinding 保存项目与可复用本地目录索引的有序关联。
type ProjectSourceBinding struct {
	// ProjectID 是关联所属项目标识。
	ProjectID string `gorm:"column:project_id;type:varchar(32);primaryKey" json:"projectId"`
	// ProjectSourceID 是关联的本地目录索引标识。
	ProjectSourceID string `gorm:"column:project_source_id;type:varchar(32);primaryKey" json:"projectSourceId"`
	// Position 是目录在项目详情中的稳定展示顺序。
	Position int `gorm:"column:position;not null" json:"position"`
	// LoadInstructions 表示新建对话时是否读取该目录根部的 Runtime 指令文件。
	LoadInstructions bool `gorm:"column:load_instructions;not null" json:"loadInstructions"`
	// IsDefault 表示该目录是否为项目唯一的默认目录。
	IsDefault bool `gorm:"column:is_default;not null;default:false" json:"isDefault"`
	// CreatedAt 是关联建立时的 Unix 毫秒时间。
	CreatedAt int64 `gorm:"column:created_at;autoCreateTime:milli" json:"createdAt"`
}

// TableName 返回项目目录关联模型使用的表名。
func (ProjectSourceBinding) TableName() string {
	return "workspace_project_source_bindings"
}

// ProjectDirectory 聚合项目与一个本地目录之间的配置。
type ProjectDirectory struct {
	// Source 是用户显式授权的真实本地目录。
	Source ProjectSource
	// LoadInstructions 表示新建对话时是否读取该目录根部的 Runtime 指令文件。
	LoadInstructions bool
	// IsDefault 表示该目录是否为项目唯一的默认目录。
	IsDefault bool
}
