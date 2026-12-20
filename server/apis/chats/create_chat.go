package chats

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/apis/uploads"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 创建对话请求
type CreateChatRequest struct {
	// 客户端首次发送标识
	ClientRequestID string `json:"clientRequestId" validate:"required,max=64"`
	// 会话模式
	ChatMode string `json:"chatMode,omitempty" validate:"omitempty,oneof=cli"`
	// 伙伴标识
	WakerID string `json:"wakerId,omitempty" validate:"max=32"`
	// 团队标识
	TeamID string `json:"teamId,omitempty" validate:"max=32"`
	// 项目标识
	ProjectID string `json:"projectId" validate:"max=32"`
	// 工作目录
	WorkingDirectory string `json:"workingDirectory" validate:"max=4096"`
	// 档案优化首发
	OptimizeProfile bool `json:"optimizeProfile,omitempty"`
	// 创建工单
	StartWork bool `json:"startWork,omitempty"`
	// 首条消息
	MessageRequest
}

// 创建对话
type CreateChat struct {
	// 通过嵌入契约声明该接口使用 HTTP POST 方法。
	ginx.MethodPost
	// 请求体
	Body CreateChatRequest `in:"body"`
}

// Path 返回创建对话接口路径。
func (c *CreateChat) Path() string { return "" }

// Validate 校验会话归属和工作范围，原生会话不能指定伙伴能力。
func (c *CreateChat) Validate(*gin.Context) error {
	body := &c.Body
	if body.ChatMode == constants.ChatModeCLI {
		if body.WakerID != "" || body.TeamID != "" || body.OptimizeProfile || body.StartWork ||
			body.WorkflowID != "" || len(body.SkillIDs)+len(body.PluginIDs)+len(body.ConnectorIDs) != 0 {
			return ginx.WithStack(status_error.BadRequest)
		}
	} else if body.ChatMode != "" || strings.TrimSpace(body.WakerID) == "" {
		return ginx.WithStack(status_error.BadRequest)
	}
	hasProject := strings.TrimSpace(c.Body.ProjectID) != ""
	hasDirectory := strings.TrimSpace(c.Body.WorkingDirectory) != ""
	if hasProject && hasDirectory || c.Body.TeamID != "" && c.Body.OptimizeProfile {
		return ginx.WithStack(status_error.BadRequest)
	}
	return nil
}

// Output 调用 Chat 首发用例并返回启动后的对话和执行标识。
// [MessageAttachmentInvalid][40000000017][消息附件不合法或不可读取]
// @err[WorkTicketCannotContinue][40900007211][工单当前无法继续]
// @err[WorkTicketAttemptUnavailable][40900007212][这轮执行已无权更新工单]
func (c *CreateChat) Output(ctx *gin.Context) (interface{}, error) {
	input, options := c.Body.MessageRequest.WorkInput()
	wakerID, teamID := strings.TrimSpace(c.Body.WakerID), strings.TrimSpace(c.Body.TeamID)
	var admission execution.AdmissionBoundary
	if teamID != "" {
		if err := validateNewTeamChat(ctx, teamID, wakerID); err != nil {
			return nil, ginx.WithStack(err)
		}
		admission = func(ctx context.Context, commit func(context.Context) error) error {
			locked, release, err := teamwork.Acquire(ctx, teamID)
			if err != nil {
				return err
			}
			defer release()
			if err := validateNewTeamChat(locked, teamID, wakerID); err != nil {
				return err
			}
			return commit(locked)
		}
	}
	if c.Body.OptimizeProfile {
		input.ContextInstructions = []workinput.Instruction{{
			Name:    agent.ProfileEditContextName,
			Content: agent.ProfileEditAdmission,
		}}
	}
	intent := execution.WorkIntent{
		ClientRequestID: strings.TrimSpace(c.Body.ClientRequestID),
		Chat: execution.ChatTarget{Create: &execution.CreateChatSpec{
			ChatMode:            c.Body.ChatMode,
			ProfileOptimization: c.Body.OptimizeProfile,
			WakerID:             wakerID,
			TeamID:              teamID,
			ProjectID:           strings.TrimSpace(c.Body.ProjectID),
			WorkingDirectory:    strings.TrimSpace(c.Body.WorkingDirectory),
		}},
		Input:             input,
		Ticket:            execution.WorkTicketInput{Start: c.Body.StartWork, MainConversation: global.MainConversationService},
		Options:           options,
		Admission:         constants.ExecutionAdmissionCommitOnRuntimeAccept,
		AdmissionBoundary: admission,
		ClaimAttachments: func(attachments []execution.AttachmentInput) (func(bool), error) {
			release, err := uploads.ClaimWork(ctx, &execution.WorkInput{Attachments: attachments})
			if err != nil {
				return nil, status_error.MessageAttachmentInvalid
			}
			return release, nil
		},
	}
	result, err := global.ExecutionService.Start(ctx, intent)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

func validateNewTeamChat(ctx context.Context, teamID, wakerID string) error {
	team, err := global.ChannelControllerManager.Get(ctx, teamID)
	if err != nil {
		return err
	}
	if team.LeadWakerID != wakerID {
		return status_error.ChannelLeadInvalid
	}
	return nil
}
