package channels

import (
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 团队任务补充请求
type FollowUpChannelTaskRequest struct {
	// 补充内容
	Text string `json:"text" validate:"required,max=1048576"`
}

// 补充团队任务
type FollowUpChannelTask struct {
	ginx.MethodPost
	// 团队标识
	ChannelID string `in:"path" name:"channelId" validate:"required,max=32"`
	// 团队对话标识
	ThreadID string `in:"path" name:"threadId" validate:"required,max=32"`
	// 任务标识
	TaskID string `in:"path" name:"taskId" validate:"required,max=32"`
	// 请求体
	Body FollowUpChannelTaskRequest `in:"body"`
}

// Path 返回团队任务补充接口路径。
func (f *FollowUpChannelTask) Path() string {
	return "/:channelId/threads/:threadId/tasks/:taskId/follow-ups"
}

// Output 拒绝历史线程上的新任务输入。
func (f *FollowUpChannelTask) Output(*gin.Context) (interface{}, error) {
	return nil, status_error.AgentOperationForbidden
}
