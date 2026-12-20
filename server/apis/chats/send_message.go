package chats

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/apis/uploads"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 续发消息请求
type SendMessageRequest struct {
	// 输入提交标识
	SubmissionID string `json:"submissionId,omitempty" validate:"max=64"`
	// 引用消息标识
	ReplyToMessageID string `json:"replyToMessageId,omitempty" validate:"max=32"`
	// 创建工单
	StartWork bool `json:"startWork,omitempty"`
	// 仅引导指定的活动原生回合
	NativeSteer bool `json:"nativeSteer,omitempty"`
	// 消息内容
	MessageRequest
}

// WorkInput 在普通消息内容之外保留来源内提交与引用身份。
func (r SendMessageRequest) WorkInput() (execution.WorkInput, execution.WorkOptions) {
	input, options := r.MessageRequest.WorkInput()
	input.SubmissionID = strings.TrimSpace(r.SubmissionID)
	input.ReplyToMessageID = strings.TrimSpace(r.ReplyToMessageID)
	return input, options
}

// 发送消息
type SendMessage struct {
	// 通过嵌入契约声明该接口使用 HTTP POST 方法。
	ginx.MethodPost
	// 对话标识
	ChatID string `in:"path" name:"chatId" validate:"required,max=32"`
	// 请求体
	Body SendMessageRequest `in:"body"`
}

// Path 返回已有对话发送消息接口路径。
func (s *SendMessage) Path() string { return "/:chatId/messages" }

// Output 调用 Chat 续发用例并返回启动后的执行标识。
// [MessageAttachmentInvalid][40000000017][消息附件不合法或不可读取]
// [ChatReplyTargetUnavailable][40400007202][当前对话中没有可引用的这条消息]
// @err[WorkTicketCannotContinue][40900007211][工单当前无法继续]
// @err[WorkTicketAttemptUnavailable][40900007212][这轮执行已无权更新工单]
// @err[RuntimePolicyUnsupported][50000000011][运行时无法引导该回合]
// @err[RuntimeSteeringUnsupported][42200007303][当前智能体不支持引导]
// @err[CreateRequestInProgress][40900000022][引导的原生回执待确认]
func (s *SendMessage) Output(ctx *gin.Context) (interface{}, error) {
	request := ctx.Request.Context()
	input, options := s.Body.WorkInput()
	chatID := strings.TrimSpace(s.ChatID)
	if s.Body.NativeSteer {
		return steerMessage(request, chatID, input, options, s.Body.StartWork)
	}
	if input.SubmissionID != "" {
		unlock, err := lockOrdinarySubmission(request, chatID, input.SubmissionID)
		if err != nil {
			return nil, err
		}
		defer unlock()
	}
	target := execution.ChatTarget{ChatID: chatID}
	checkTickets := global.WorkTicketService != nil && (input.SubmissionID != "" || input.ReplyToMessageID != "")
	if checkTickets {
		var err error
		target, err = global.ExecutionService.ResolveWorkbenchTarget(request, chatID)
		if err != nil {
			return nil, ginx.WithStack(err)
		}
		checkTickets = !target.IsCLI()
	}
	var identity requestidempotency.Identity
	if input.SubmissionID != "" && checkTickets {
		var err error
		identity, err = requestidempotency.NewSubmission(input.SubmissionID, []any{input, options, s.Body.StartWork})
		if err != nil {
			return nil, ginx.WithStack(err)
		}
		replay, found, err := replayTransferredWork(request, chatID, identity)
		if err != nil {
			return nil, ginx.WithStack(err)
		}
		if found {
			return replay, nil
		}
	}
	var reference models.WorkTicketMessageView
	if input.ReplyToMessageID != "" && checkTickets {
		origin := workticket.Address{Kind: constants.WorkTicketOriginChat, ID: chatID}
		ticket, found, err := global.WorkTicketService.ForMessage(request, origin, input.ReplyToMessageID)
		if err != nil {
			return nil, ginx.WithStack(err)
		}
		reference = models.WorkTicketMessageView{MessageID: input.ReplyToMessageID, Ticket: ticket}
		if found && ticket.Transferred {
			previous, err := global.ChatService.ReadSubmission(request, chatID, input.SubmissionID)
			if err != nil {
				return nil, ginx.WithStack(err)
			}
			if previous == nil {
				if s.Body.StartWork || s.Body.StartNewSession {
					return nil, status_error.BadRequest
				}
				if input.AttachmentOnly || len(input.Attachments) != 0 {
					return nil, status_error.MessageAttachmentInvalid
				}
				result, err := continueTransferredWork(request, origin, ticket, input, identity)
				if err != nil {
					return nil, ginx.WithStack(err)
				}
				return result, nil
			}
		}
	}
	intent := execution.WorkIntent{
		Chat:             target,
		Input:            input,
		Ticket:           execution.WorkTicketInput{Start: s.Body.StartWork, Reference: reference, MainConversation: global.MainConversationService},
		Options:          options,
		Admission:        constants.ExecutionAdmissionCommitOnRuntimeAccept,
		ClaimAttachments: uploads.ClaimContinuation(ctx, input),
	}
	result, err := global.ExecutionService.Start(ctx, intent)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

func steerMessage(ctx context.Context, chatID string, input execution.WorkInput, options execution.WorkOptions, startWork bool) (execution.AcceptedExecution, error) {
	if input.SubmissionID == "" {
		return execution.AcceptedExecution{}, status_error.BadRequest
	}
	steerer, ok := global.ExecutionService.(execution.NativeChatSteerer)
	if !ok {
		return execution.AcceptedExecution{}, status_error.RuntimeSteeringUnsupported
	}
	unlock, err := lockOrdinarySubmission(ctx, chatID, input.SubmissionID)
	if err != nil {
		return execution.AcceptedExecution{}, err
	}
	defer unlock()
	result, err := steerer.SteerChat(ctx, execution.WorkIntent{Chat: execution.ChatTarget{ChatID: chatID},
		Input: input, Options: options, Ticket: execution.WorkTicketInput{Start: startWork}})
	return result, ginx.WithStack(err)
}
