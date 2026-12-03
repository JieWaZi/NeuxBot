package channels

import (
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	channelservice "github.com/JieWaZi/NeuxBot/server/services/channel"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 创建团队对话请求
type CreateChannelThreadRequest struct {
	// 首次发送幂等标识
	ClientRequestID string `json:"clientRequestId" validate:"required,max=64"`
	// 项目标识
	ProjectID string `json:"projectId" validate:"max=32"`
	// 工作目录
	WorkingDirectory string `json:"workingDirectory" validate:"max=4096"`
	// 成员配置
	MemberConfigs []ChannelMemberInput `json:"memberConfigs" validate:"max=5,dive"`
	// 消息输入
	ChannelWorkInput
}

func (r CreateChannelThreadRequest) workInput() execution.WorkInput {
	input := r.ChannelWorkInput.workInput()
	input.SubmissionID = strings.TrimSpace(r.ClientRequestID)
	return input
}

// 创建团队对话
type CreateChannelThread struct {
	ginx.MethodPost
	// 团队标识
	ChannelID string `in:"path" name:"channelId" validate:"required,max=32"`
	// 请求体
	Body CreateChannelThreadRequest `in:"body"`
}

// Path 返回团队对话首次发送接口路径。
func (c *CreateChannelThread) Path() string { return "/:channelId/threads" }

// Validate 校验项目与临时目录不能同时选择，并规范化成员配置。
func (c *CreateChannelThread) Validate(*gin.Context) error {
	hasProject := strings.TrimSpace(c.Body.ProjectID) != ""
	hasDirectory := strings.TrimSpace(c.Body.WorkingDirectory) != ""
	if hasProject && hasDirectory {
		return ginx.WithStack(status_error.BadRequest)
	}
	members, err := normalizeChannelMemberInputs(c.Body.MemberConfigs)
	if err != nil {
		return ginx.WithStack(err)
	}
	c.Body.MemberConfigs = members
	return nil
}

// Output 拒绝旧线程首发。团队新会话由共用 Chat 入口接纳。
func (c *CreateChannelThread) Output(*gin.Context) (interface{}, error) {
	return channelservice.ThreadResult{}, status_error.AgentOperationForbidden
}
