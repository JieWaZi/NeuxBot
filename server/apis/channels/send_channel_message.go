package channels

import (
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	channelservice "github.com/JieWaZi/NeuxBot/server/services/channel"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 续发团队消息请求
type SendChannelMessageRequest struct {
	// 输入提交标识
	SubmissionID string `json:"submissionId,omitempty" validate:"max=64"`
	// 引用消息标识
	ReplyToMessageID string `json:"replyToMessageId,omitempty" validate:"max=32"`
	// 消息输入
	ChannelWorkInput
}

func (r SendChannelMessageRequest) workInput() execution.WorkInput {
	input := r.ChannelWorkInput.workInput()
	input.SubmissionID = strings.TrimSpace(r.SubmissionID)
	input.ReplyToMessageID = strings.TrimSpace(r.ReplyToMessageID)
	return input
}

// 发送团队消息
type SendChannelMessage struct {
	// 请求方法
	ginx.MethodPost
	// 团队标识
	ChannelID string `in:"path" name:"channelId" validate:"required,max=32"`
	// 团队对话标识
	ThreadID string `in:"path" name:"threadId" validate:"required,max=32"`
	// 请求体
	Body SendChannelMessageRequest `in:"body"`
}

// Path 返回既有团队对话发送接口路径。
func (s *SendChannelMessage) Path() string {
	return "/:channelId/threads/:threadId/messages"
}

// Output 拒绝旧团队线程发送，团队普通对话通过标准 Chat 接纳。
func (*SendChannelMessage) Output(*gin.Context) (interface{}, error) {
	return channelservice.SendMessageResult{}, ginx.WithStack(status_error.AgentOperationForbidden)
}
