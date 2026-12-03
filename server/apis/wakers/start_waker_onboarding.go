package wakers

import (
	"strings"

	"github.com/JieWaZi/NeuxBot/server/apis/middleware"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 伙伴建档接纳结果
type WakerOnboardingResponse struct {
	// 伙伴标识
	WakerID string `json:"wakerId"`
	// 已接纳对话
	ChatID string `json:"chatId,omitempty"`
	// 启动错误
	StartError string `json:"startError,omitempty"`
}

// 开始伙伴建档
type StartWakerOnboarding struct {
	// MethodPost 声明建档接纳方法。
	ginx.MethodPost
	// 伙伴标识
	WakerID string `in:"path" name:"wakerId" validate:"required,max=32"`
}

// Path 返回开始伙伴建档的接口路径。
func (o *StartWakerOnboarding) Path() string { return "/:wakerId/onboarding" }

// Output 恢复既有建档对话，或重试同一个首发入口。
func (o *StartWakerOnboarding) Output(ctx *gin.Context) (interface{}, error) {
	waker, err := global.WakerControllerManager.Get(ctx, o.WakerID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	if waker.OnboardingChatID == "" {
		return nil, ginx.WithStack(status_error.WakerOnboardingUnavailable)
	}
	response := WakerOnboardingResponse{WakerID: waker.ID}
	if waker.OnboardingStatus != constants.WakerOnboardingStatusPending && global.ChatService != nil {
		chat, err := global.ChatService.LoadExecutionChat(ctx, waker.OnboardingChatID)
		if err == nil && chat.WakerID == waker.ID {
			response.ChatID = chat.ID
			return response, nil
		}
		if err == nil {
			err = status_error.AgentContextUnauthorized
		}
		if !util.HasStatusCode(err, status_error.ChatNotFound) {
			response.StartError = middleware.DescribeApplicationError(ctx, err).Message
			return response, nil
		}
	}
	conv, err := global.MainConversationService.Ensure(ctx, "waker", waker.ID)
	if err == nil {
		var work models.MainConversationWork
		if waker.OnboardingStatus == constants.WakerOnboardingStatusPending {
			work, err = global.PrepareWakerOnboardingSource(ctx, conv)
		} else {
			work, err = global.MainConversationService.DefaultSource(ctx, conv)
		}
		if err == nil {
			language := constants.WakerOnboardingChineseLanguage
			if strings.HasPrefix(strings.ToLower(ginx.GetLang(ctx)), "en") {
				language = constants.WakerOnboardingEnglishLanguage
			}
			response.ChatID, err = global.StartWakerOnboarding(ctx, waker, work, language, "")
		}
	}
	if err != nil {
		response.StartError = middleware.DescribeApplicationError(ctx, err).Message
	}
	return response, nil
}
