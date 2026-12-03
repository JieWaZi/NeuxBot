package work_tickets

import (
	"cmp"
	"context"
	"sort"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 查询伙伴或团队的工单活动
type ListWorkTicketActivity struct {
	ginx.MethodGet
	// 主体类型
	SubjectType string `in:"query" name:"subjectType" validate:"required,oneof=waker team"`
	// 主体标识
	SubjectID string `in:"query" name:"subjectId" validate:"required,max=32"`
	// 独立会话标识
	ConversationID string `in:"query" name:"conversationId" validate:"omitempty,len=32"`
	// 侧栏当前活动
	Sidebar bool `in:"query" name:"sidebar"`
	// 工单标识
	TicketID string `in:"query" name:"ticketId" validate:"omitempty,max=32"`
	// 原交办标识
	RootMessageIDs []string `in:"query" name:"rootMessageId" validate:"omitempty,max=100,dive,min=1,max=32"`
}

// 工单活动
type workTicketActivity struct {
	// 工单标识
	TicketID string `json:"ticketId"`
	// 直接父工单
	ParentTicketID string `json:"parentTicketId,omitempty"`
	// 来源主体类型
	SourceSubjectType string `json:"sourceSubjectType"`
	// 来源主体标识
	SourceSubjectID string `json:"sourceSubjectId"`
	// 来源独立会话
	SourceConversationID string `json:"sourceConversationId,omitempty"`
	// 公开交办消息
	SourceMessageID string `json:"sourceMessageId"`
	// 当前责任伙伴
	ExecutorWakerID string `json:"executorWakerId"`
	// 委派发起伙伴
	SenderWakerID string `json:"senderWakerId,omitempty"`
	// 工单创建时间
	CreatedAt int64 `json:"createdAt,omitempty"`
	// 工作标题
	Title string `json:"title"`
	// 委派正文
	Content string `json:"content,omitempty"`
	// 工作状态
	State string `json:"state"`
	// 实际运行时
	RuntimeID string `json:"runtimeId,omitempty"`
	// 工作会话标识
	WorkChatID string `json:"workChatId,omitempty"`
	// 工作主体类型
	WorkSubjectType string `json:"workSubjectType,omitempty"`
	// 工作主体标识
	WorkSubjectID string `json:"workSubjectId,omitempty"`
	// 工作独立会话
	WorkConversationID string `json:"workConversationId,omitempty"`
	// 受托工作
	Received bool `json:"received"`
}

// Path 返回受权工单活动查询入口。
func (*ListWorkTicketActivity) Path() string { return "/activity" }

// Validate 区分主体侧栏聚合和单会话查询。
func (o *ListWorkTicketActivity) Validate(*gin.Context) error {
	if (o.ConversationID != "" && o.SubjectType != "team") ||
		(o.Sidebar && (o.ConversationID != "" || o.TicketID != "" || len(o.RootMessageIDs) != 0)) {
		return status_error.BadRequest
	}
	return nil
}

// Output 按工单归属查询活动，单项查询可读取已授权工作记录里的原始委派正文。
func (o *ListWorkTicketActivity) Output(ctx *gin.Context) (interface{}, error) {
	request := ctx.Request.Context()
	var out []workTicketActivity
	activeExecutions := make(map[string]string)
	err := global.TransactionControllerManager.Transaction(request, func(tx context.Context) error {
		var err error
		switch o.SubjectType {
		case "waker":
			_, err = global.WakerControllerManager.Get(tx, o.SubjectID)
		case "team":
			_, err = global.ChannelControllerManager.Get(tx, o.SubjectID)
		}
		if err != nil {
			return err
		}
		store := controllers.NewWorkTicketController(global.DB)
		var conversationID string
		if !o.Sidebar {
			conversationID, err = o.readConversationID(tx)
			if err != nil {
				return err
			}
		}
		var rows []models.WorkTicket
		switch {
		case o.Sidebar:
			rows, err = store.SidebarActivityCandidates(tx, o.SubjectType, o.SubjectID)
			if err != nil {
				return err
			}
		case o.TicketID == "":
			rows, err = store.ActivityCandidates(tx, conversationID, o.SubjectType, o.SubjectID, o.RootMessageIDs...)
			if err != nil {
				return err
			}
		default:
			row, err := store.Ticket(tx, o.TicketID)
			if err != nil {
				return err
			}
			if row.ID != "" {
				rows = append(rows, row)
			}
		}
		var sourceInputs map[string]models.WorkTicketInput
		var pageMessages map[string]struct{}
		if o.TicketID == "" && len(o.RootMessageIDs) != 0 {
			executions := make([]string, 0, len(rows))
			for _, row := range rows {
				if row.ParentExecutionID != "" {
					executions = append(executions, row.ParentExecutionID)
				}
			}
			inputs, err := store.ActivitySourceInputs(tx, conversationID, executions)
			if err != nil {
				return err
			}
			sourceInputs = make(map[string]models.WorkTicketInput, len(inputs))
			for _, input := range inputs {
				sourceInputs[input.ExecutionID] = input
			}
			pageMessages = make(map[string]struct{}, len(o.RootMessageIDs))
			for _, id := range o.RootMessageIDs {
				pageMessages[id] = struct{}{}
			}
		}
		out = make([]workTicketActivity, 0, len(rows))
		for _, row := range rows {
			root, branch := row, row
			senderWakerID := row.DelegatorWakerID
			for depth := 0; root.ParentTicketID != "" && depth < 12; depth++ {
				branch = root
				root, err = store.Ticket(tx, root.ParentTicketID)
				if err != nil {
					return err
				}
				if root.ID == "" {
					break
				}
				// 旧工单未保存发起人，只能使用从未移交的直接父单负责人。
				if depth == 0 && senderWakerID == "" && !root.Transferred {
					senderWakerID = root.OwnerWakerID
				}
			}
			if root.ID == "" || root.ParentTicketID != "" || root.OriginKind != constants.WorkTicketOriginMain {
				continue
			}
			sourceMessageID := root.ID
			if input, ok := sourceInputs[branch.ParentExecutionID]; ok && input.TicketID == root.ID {
				sourceMessageID = cmp.Or(input.MainReplyMessageID, input.MessageID)
			}
			if _, onPage := pageMessages[sourceMessageID]; pageMessages != nil && !onPage {
				continue
			}
			if err := global.ValidateWorkTicketOrigin(tx, workticket.Address{Kind: root.OriginKind, ID: root.OriginID}); err != nil {
				continue
			}
			source, err := global.MainConversationControllerManager.Get(tx, root.OriginID)
			if err != nil {
				return err
			}
			received := root.OriginID != conversationID
			if o.Sidebar {
				received = source.SubjectType != o.SubjectType || source.SubjectID != o.SubjectID
			}
			if received {
				isOwner := row.OwnerKind == o.SubjectType && row.OwnerID == o.SubjectID
				isExecutor := o.SubjectType == "waker" && row.OwnerWakerID == o.SubjectID
				if row.ParentTicketID == "" || (!isOwner && !isExecutor) {
					continue
				}
			}
			canOpen := true
			if row.ParentTicketID != "" && source.SubjectType == "team" {
				canOpen, err = store.AuthorizesTeamDelegate(tx, source.SubjectID, row.OwnerWakerID)
				if err != nil {
					return err
				}
				if received && !canOpen {
					continue
				}
			}
			view := workTicketActivity{
				TicketID: row.ID, ParentTicketID: row.ParentTicketID, CreatedAt: row.CreatedAt,
				SourceSubjectType: source.SubjectType, SourceSubjectID: source.SubjectID, SourceMessageID: sourceMessageID,
				SourceConversationID: source.ScopeID,
				ExecutorWakerID:      row.OwnerWakerID, SenderWakerID: senderWakerID, State: string(row.Status), Received: received,
			}
			if row.Status == constants.WorkTicketStatusActive && row.CurrentExecutionID == "" {
				view.State = "queued"
			}
			if row.Status == constants.WorkTicketStatusBlocked && row.DelegationFailed {
				view.State = "failed"
			} else if row.Status == constants.WorkTicketStatusWaiting && row.AwaitingDelegationReturns {
				view.State = "waiting_delegation"
			}
			if row.ParentTicketID != "" {
				view.Title = activityTitle(row.DelegationContent)
			}
			receivedInConversation := !received || o.Sidebar || row.OriginKind == constants.WorkTicketOriginMain && row.OriginID == conversationID
			if canOpen {
				view.WorkSubjectType, view.WorkSubjectID = row.OwnerKind, row.OwnerID
				chat, chatErr := global.ChatControllerManager.Get(tx, row.WorkChatID)
				if chatErr == nil && chat.WakerID == row.OwnerWakerID && global.MainConversationService.AuthorizeWorkActor(tx, chat) == nil {
					work, err := global.MainConversationControllerManager.Work(tx, row.WorkChatID)
					if err != nil {
						return err
					}
					if received && !o.Sidebar {
						receivedInConversation = work.ConversationID == conversationID
					}
					workOwner, err := global.MainConversationControllerManager.Get(tx, work.ConversationID)
					if err != nil {
						return err
					}
					view.WorkChatID, view.WorkSubjectType, view.WorkSubjectID = row.WorkChatID, workOwner.SubjectType, workOwner.SubjectID
					view.WorkConversationID = workOwner.ScopeID
					if o.TicketID != "" && row.ParentTicketID != "" {
						view.Content = row.DelegationContent
					}
					if view.Title == "" {
						view.Title = activityTitle(chat.Title)
					}
					view.RuntimeID = chat.LastRuntimeID
					if row.Status == constants.WorkTicketStatusActive && chat.ActiveExecutionID == row.CurrentExecutionID && row.CurrentExecutionID != "" {
						switch {
						case chat.WaitingApproval:
							view.State = "waiting_approval"
						case chat.WaitingElicitation:
							view.State = "waiting_input"
						default:
							view.State = string(constants.ExecutionStatusPending)
							activeExecutions[row.ID] = chat.ActiveExecutionID
						}
					}
				}
			}
			if receivedInConversation {
				out = append(out, view)
			}
		}
		return nil
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	if global.ChatService != nil {
		for i := range out {
			row := &out[i]
			executionID := activeExecutions[row.TicketID]
			if executionID == "" {
				continue
			}
			execution, err := global.ChatService.ReadExecution(request, row.WorkChatID, executionID)
			if util.HasStatusCode(err, status_error.ChatNotFound) ||
				util.HasStatusCode(err, status_error.ExecutionNotFound) ||
				util.HasStatusCode(err, status_error.ChatLogNativeOutcomePending) {
				continue
			}
			if err != nil {
				return nil, ginx.WithStack(err)
			}
			if execution.ChatID == row.WorkChatID && execution.ID == executionID && execution.Status == constants.ExecutionStatusRunning {
				row.State = string(constants.ExecutionStatusRunning)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].TicketID < out[j].TicketID })
	return out, nil
}

func (o *ListWorkTicketActivity) readConversationID(ctx context.Context) (string, error) {
	store := global.MainConversationControllerManager
	if o.ConversationID == "" {
		return store.SubjectConversationID(ctx, o.SubjectType, o.SubjectID)
	}
	conversation, err := store.Get(ctx, o.ConversationID)
	if err != nil {
		return "", err
	}
	if conversation.ScopeID != o.ConversationID || conversation.SubjectType != o.SubjectType || conversation.SubjectID != o.SubjectID {
		return "", status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": o.ConversationID})
	}
	return conversation.ID, nil
}

func activityTitle(title string) string {
	title, _, _ = strings.Cut(strings.TrimSpace(title), "\n")
	runes := []rune(strings.TrimSpace(title))
	if len(runes) > 96 {
		return string(runes[:96]) + "…"
	}
	return string(runes)
}
