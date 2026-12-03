package mainconversation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func TestProjectRouterResumesOnlyAnOfferedWorkChoice(t *testing.T) {
	ticket := models.WorkTicket{ID: "private-ticket-id", WorkChatID: "private-finance-chat", ProjectID: "finance", Status: constants.WorkTicketStatusCompleted, Summary: "已核对两条财经新闻"}
	model := func(choice int) ProjectRoutingModel {
		return func(_ context.Context, _, input string) (string, error) {
			warm := RouterTurnInput(input)
			var fields map[string]json.RawMessage
			if err := json.Unmarshal([]byte(warm), &fields); err != nil {
				t.Fatal(err)
			}
			reports := string(fields["workReports"])
			for _, evidence := range []string{
				`{"content":"旅行清单已确认","role":"assistant","workChoice":1}`,
				`{"content":"财经报道已核对","role":"assistant","workChoice":2}`,
				`{"content":"另一个工作的信息","role":"assistant"}`,
			} {
				if !strings.Contains(reports, evidence) {
					t.Fatalf("missing report association %s: %s", evidence, reports)
				}
			}
			if len(fields["recentWork"]) == 0 || strings.Contains(warm, ticket.ID) || strings.Contains(warm, ticket.WorkChatID) {
				t.Fatalf("unexpected routing facts: %s", warm)
			}
			return fmt.Sprintf(`{"action":"resume","choice":%d}`, choice), nil
		}
	}
	input := ProjectRoutingInput{
		Content: "再补两条财经新闻，附来源",
		History: []models.MainConversationMessage{
			{Role: "assistant", Content: "旅行清单已确认", SourceChatID: "private-travel-chat"},
			{Role: "assistant", Content: "财经报道已核对", SourceChatID: ticket.WorkChatID},
			{Role: "assistant", Content: "另一个工作的信息", SourceChatID: "unoffered-chat"},
		},
		RecentWork: []routableWork{
			{ticket: models.WorkTicket{ID: "newer-unrelated-ticket", WorkChatID: "private-travel-chat", Status: constants.WorkTicketStatusActive}, request: "整理旅行清单"},
			{ticket: ticket, request: "采集财经新闻"},
		},
		Projects: []models.Project{{ID: "finance", Name: "财经"}, {ID: "tech", Name: "科技"}},
	}
	got, err := RouteProject(t.Context(), model(2), input)
	if err != nil || got.ResumeTicket.ID != ticket.ID || got.ContinuePrevious || got.ProjectID != "" || got.WorkingDirectory != "" {
		t.Fatalf("expected existing ticket, got %+v, %v", got, err)
	}
	if got, err := RouteProject(t.Context(), model(3), input); err != nil || !got.Clarification || got.ResumeTicket.ID != "" {
		t.Fatalf("unoffered work choice should clarify, got %+v, %v", got, err)
	}
	clarified := func(context.Context, string, string) (string, error) {
		return `{"action":"resume","choice":2,"continuePrevious":true}`, nil
	}
	if got, err := RouteProject(t.Context(), clarified, input); err != nil || !got.Clarification || got.ResumeTicket.ID != "" {
		t.Fatalf("missing prior clarification must not choose a ticket, got %+v, %v", got, err)
	}
	input.Content, input.PreviousRequest = "财经新闻", "再安排他处理下"
	if got, err := RouteProject(t.Context(), clarified, input); err != nil || got.ResumeTicket.ID != ticket.ID || !got.ContinuePrevious {
		t.Fatalf("clarified work lost the prior request, got %+v, %v", got, err)
	}
	input.PreviousRequest = ""
	input.Content = "改到科技项目，再补两条财经新闻"
	if got, err := RouteProject(t.Context(), model(2), input); err != nil || !got.Clarification || got.ResumeTicket.ID != "" {
		t.Fatalf("changed scope should clarify, got %+v, %v", got, err)
	}
}

func TestProjectRouterUsesOnlySelectionsAuthorizedByCurrentInput(t *testing.T) {
	base := t.TempDir()
	directory := filepath.Join(base, "project with spaces")
	cases := []struct {
		// name 描述选择项目时需要守住的边界。
		name string
		// input 是本次用户输入。
		input string
		// prior 是上一次未确定范围的交办。
		prior string
		// response 模拟一次真实模型生成的 JSON。
		response string
		// project 是获准派工项目，空值说明没有授予项目。
		project string
		// directory 是获准派工目录，空值说明没有授予目录。
		directory string
		// clarify 表示只应在原会话询问。
		clarify bool
		// continued 表示沿用待澄清的原交办。
		continued bool
		// invalid 表示响应本身无法解析。
		invalid bool
	}{
		{name: "unique named project", input: "Inspect README in ALPHA.", response: `{"action":"dispatch","scope":"project","choice":1}`, project: "internal-alpha"},
		{name: "second named project", input: "检查 Beta 项目的 README", response: `{"action":"dispatch","scope":"project","choice":2}`, project: "internal-beta"},
		{name: "same scope after clarification", input: "Beta", prior: "Inspect the README in my project", response: `{"action":"dispatch","scope":"project","choice":2}`, project: "internal-beta"},
		{name: "model guesses an authorized project", input: "Fix the project", response: `{"action":"dispatch","scope":"project","choice":1}`, clarify: true},
		{name: "model substitutes another project", input: "Check Alpha", response: `{"action":"dispatch","scope":"project","choice":2}`, clarify: true},
		{name: "model substitutes for missing project", input: "Check Gamma", prior: "We worked in Alpha", response: `{"action":"dispatch","scope":"project","choice":1}`, clarify: true},
		{name: "model selects foreign choice", input: "Check Gamma", response: `{"action":"dispatch","scope":"project","choice":999}`, clarify: true},
		{name: "model chooses between mentioned projects", input: "Fix Alpha or Beta", response: `{"action":"dispatch","scope":"project","choice":1}`, clarify: true},
		{name: "explicitly excluded project cannot grant scope", input: "不要在 Alpha 项目里改", response: `{"action":"dispatch","scope":"project","choice":1}`, clarify: true},
		{name: "project exclusion does not block following sentence", input: "Do not use Alpha. Use Beta for this work.", response: `{"action":"dispatch","scope":"project","choice":2}`, project: "internal-beta"},
		{name: "longer literal name wins for nested project names", input: "请检查示例站后台的 README", response: `{"action":"dispatch","scope":"project","choice":5}`, project: "site-admin"},
		{name: "nested names remain ambiguous when separately mentioned", input: "请检查示例站和示例站后台", response: `{"action":"dispatch","scope":"project","choice":5}`, clarify: true},
		{name: "named project cannot fall back to managed", input: "Fix Alpha", response: `{"action":"dispatch","scope":"managed"}`, clarify: true},
		{name: "project with unknown name cannot fall back to managed", input: "Fix project Gamma", response: `{"action":"dispatch","scope":"managed"}`, clarify: true},
		{name: "user provides a quoted absolute directory", input: "Work in `" + directory + "`", response: `{"action":"dispatch","scope":"directory"}`, directory: directory},
		{name: "typographic quotes preserve the entire explicit directory", input: "在“" + directory + "”里检查", response: `{"action":"dispatch","scope":"directory"}`, directory: directory},
		{name: "output after working does not disqualify an explicit scope", input: "之前的示例说错了。在 " + base + " 中读取后输出摘要。", response: `{"action":"dispatch","scope":"directory"}`, directory: base},
		{name: "user provides a literal absolute directory", input: "Work in " + base + ".", response: `{"action":"dispatch","scope":"directory"}`, directory: base},
		{name: "standalone choice answers a prior scope question", input: "`" + directory + "`", prior: "Inspect the README", response: `{"action":"dispatch","scope":"directory","continuePrevious":true}`, directory: directory, continued: true},
		{name: "a negated directory cannot grant scope", input: "Do not work in " + base, response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "an example path cannot grant scope", input: "For example, you could work in " + base, response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "a path with a conflicting directory option cannot grant scope", input: "Could we work in " + base + " or in the default folder?", response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "a conditional directory cannot grant scope", input: "If needed, work in " + base, response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "an output destination cannot grant scope", input: "Save the output in " + base, response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "a path listed as context cannot grant scope", input: "These directories are examples: " + base, response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "a path alone without a prior scope question cannot grant scope", input: base, response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "URLs do not authorize absolute directories", input: "Read https://example.com" + base, response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "relative directories do not authorize absolute directories", input: "Work in ./project", response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "relative paths cannot fall back to managed", input: "检查路径 ~/work", response: `{"action":"dispatch","scope":"managed"}`, clarify: true},
		{name: "two directories are ambiguous", input: "Work in " + filepath.Join(base, "a") + " or " + filepath.Join(base, "b"), response: `{"action":"dispatch","scope":"directory"}`, clarify: true},
		{name: "directory does not become managed scope", input: "Work in " + base, response: `{"action":"dispatch","scope":"managed"}`, clarify: true},
		{name: "model cannot emit a new directory", input: "Fix the project", response: `{"action":"dispatch","scope":"directory","workingDirectory":"/tmp/other"}`, invalid: true},
		{name: "model can choose ordinary managed work without project evidence", input: "Search the web for Go's history", response: `{"action":"dispatch","scope":"managed"}`},
		{name: "an unrelated managed task may follow a clarification", input: "Search the web for Go's history", prior: "Inspect my project", response: `{"action":"dispatch","scope":"managed"}`},
		{name: "a city completes a managed weather request", input: "成都", prior: "查一下今天的天气", response: `{"action":"dispatch","scope":"managed","continuePrevious":true}`, continued: true},
		{name: "a second question retains the original weather request", input: "四川", prior: "查一下今天的天气", response: `{"action":"clarify","message":"四川的哪个城市？","continuePrevious":true}`, clarify: true, continued: true},
		{name: "a clarification answer cannot continue project work in managed scope", input: "Whichever one", prior: "Inspect my project", response: `{"action":"dispatch","scope":"managed","continuePrevious":true}`, clarify: true, continued: true},
		{name: "a clarification answer cannot drop the original project name", input: "Use today’s data", prior: "Check Alpha", response: `{"action":"dispatch","scope":"managed","continuePrevious":true}`, clarify: true, continued: true},
		{name: "a clarification answer cannot drop the original directory", input: "Use today’s data", prior: "Check " + base, response: `{"action":"dispatch","scope":"managed","continuePrevious":true}`, clarify: true, continued: true},
	}
	projects := []models.Project{
		{ID: "internal-alpha", Name: "Alpha"}, {ID: "internal-beta", Name: "Beta"}, {ID: "other", Name: "Other"},
		{ID: "site", Name: "示例站"}, {ID: "site-admin", Name: "示例站后台"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := RouteProject(context.Background(), func(context.Context, string, string) (string, error) {
				return c.response, nil
			}, ProjectRoutingInput{Content: c.input, PreviousRequest: c.prior, Projects: projects})
			if c.invalid {
				if !errors.Is(err, status_error.RuntimeProtocolIncompatible) {
					t.Fatalf("expected invalid model response, got %v", err)
				}
				return
			}
			if err != nil || got.ProjectID != c.project || got.WorkingDirectory != c.directory || got.Clarification != c.clarify || got.ContinuePrevious != c.continued || (got.Message != "") != c.clarify {
				t.Fatalf("got %+v, error %v", got, err)
			}
		})
	}
}

func TestProjectRouterIncompleteCatalogCannotAuthorizeAnAmbiguousName(t *testing.T) {
	decision, err := RouteProject(t.Context(), func(_ context.Context, _, input string) (string, error) {
		if !strings.Contains(input, `"projectsIncomplete":true`) {
			t.Fatal("partial result looked like the full authorized catalog")
		}
		return `{"action":"dispatch","scope":"project","choice":1}`, nil
	}, ProjectRoutingInput{Content: "Check project Alpha", ProjectsIncomplete: true, Projects: []models.Project{{ID: "one", Name: "Alpha"}}})
	if err != nil || !decision.Clarification || decision.ProjectID != "" {
		t.Fatalf("incomplete project catalog granted a scope: %+v %v", decision, err)
	}
}

func TestProjectRouterRepliesToUnsupportedReminderWithoutDispatching(t *testing.T) {
	for _, tc := range []struct {
		// input 是这轮用户发言。
		input string
		// previous 是旧版已要求补充时间的提醒请求。
		previous string
		// decision 是模型按当前上下文提交的结构化意图。
		decision string
		// want 是主会话应显示的能力说明。
		want string
	}{
		{input: "提醒我明天上午九点看新闻", decision: `{"action":"rules"}`, want: "主会话目前还不能设置定时提醒。"},
		{input: "9点前都行", previous: "明天提醒我 看下新闻", decision: `{"action":"rules","continuePrevious":true}`, want: "主会话目前还不能设置定时提醒。"},
		{input: "9 am", previous: "Remind me tomorrow to check the news", decision: `{"action":"rules","continuePrevious":true}`, want: "Scheduled reminders from the main conversation are not available yet."},
	} {
		t.Run(tc.input, func(t *testing.T) {
			got, err := RouteProject(t.Context(), func(_ context.Context, prompt, payload string) (string, error) {
				var input struct {
					// Content 是原样提交的用户输入。
					Content string `json:"content"`
					// PreviousRequest 是用于判断补充对象的原交办。
					PreviousRequest string `json:"previousRequest"`
				}
				if err := json.Unmarshal([]byte(payload), &input); err != nil {
					t.Fatal(err)
				}
				if input.Content != tc.input || input.PreviousRequest != tc.previous ||
					!strings.Contains(prompt, `{"action":"rules"} without ruleCommands`) {
					t.Fatal("missing scheduling intent contract or input context")
				}
				return tc.decision, nil
			}, ProjectRoutingInput{Content: tc.input, PreviousRequest: tc.previous})
			if err != nil || !reflect.DeepEqual(got, ProjectRoute{Message: tc.want, ContinuePrevious: tc.previous != ""}) {
				t.Fatalf("expected a direct reply about reminders, got %+v, error %v", got, err)
			}
		})
	}
	question, err := RouteProject(t.Context(), func(context.Context, string, string) (string, error) {
		return `{"action":"default"}`, nil
	}, ProjectRoutingInput{Content: "明天提醒我看新闻，这句话算定时请求吗？"})
	if err != nil || !reflect.DeepEqual(question, ProjectRoute{Default: true}) {
		t.Fatalf("a reminder example should follow the ordinary conversation intent: %+v, %v", question, err)
	}
	got, err := RouteProject(t.Context(), func(context.Context, string, string) (string, error) {
		return `{"action":"dispatch","scope":"managed"}`, nil
	}, ProjectRoutingInput{Content: "现在帮我查今天的新闻", PreviousRequest: "明天提醒我 看下新闻"})
	if err != nil || !reflect.DeepEqual(got, ProjectRoute{}) {
		t.Fatalf("a new immediate request after a reminder should still dispatch: %+v, %v", got, err)
	}
}

func TestProjectRouterRuleToolRequiresCommandsWhenAvailable(t *testing.T) {
	model := func(ctx context.Context, _, _ string) (string, error) {
		binding := ProjectRouteSubmissionFromContext(ctx).Binding()
		_, err := binding.Call(ctx, capability.Request{RequestID: "rule-intent", Params: map[string]any{"action": "rules"}})
		return "", err
	}
	input := ProjectRoutingInput{Content: "请在明早上班前通知我看新闻"}
	got, err := RouteProject(t.Context(), model, input)
	if err != nil || !reflect.DeepEqual(got, ProjectRoute{Message: "主会话目前还不能设置定时提醒。"}) {
		t.Fatalf("structured unavailable rule decision did not settle without work: %+v, %v", got, err)
	}
	ctx := WithRuleRouter(t.Context(), "Asia/Shanghai", func(context.Context, string, string, []RuleRouteCommand) (string, []eventlog.AutomaticTaskReceipt, error) {
		t.Fatal("a proposal must not execute rule commands")
		return "", nil, nil
	})
	if _, err := RouteProject(ctx, model, input); !errors.Is(err, status_error.AgentInputInvalid) {
		t.Fatalf("a rule decision must specify commands when scheduling is available: %v", err)
	}
}

func TestProjectRouterChecksAllNamesBeforeBoundingModelCandidates(t *testing.T) {
	projects := make([]models.Project, 32, 34)
	for i := range projects {
		projects[i] = models.Project{ID: fmt.Sprintf("other-%d", i), Name: fmt.Sprintf("Other %d", i)}
	}
	projects = append(projects, models.Project{ID: "old-project", Name: "Old Project"})
	model := func(_ context.Context, _, data string) (string, error) {
		var payload struct {
			// Candidates 是实际发送给模型的有界候选目录。
			Candidates []projectRouteCandidate `json:"candidates"`
			// Incomplete 表示模型目录省略了没有出现在任务里的项目。
			Incomplete bool `json:"projectsIncomplete"`
		}
		if err := json.Unmarshal([]byte(data), &payload); err != nil {
			t.Fatal(err)
		}
		if len(payload.Candidates) != 32 || payload.Candidates[0].Name != "Old Project" || payload.Candidates[0].Choice != 33 || !payload.Incomplete {
			t.Fatalf("old project was not prioritized in the bounded candidate set: %+v", payload)
		}
		return `{"action":"dispatch","scope":"project","choice":33}`, nil
	}
	input := ProjectRoutingInput{Content: "Inspect the README in Old Project", Projects: projects}
	got, err := RouteProject(t.Context(), model, input)
	if err != nil || got.ProjectID != "old-project" || got.Clarification {
		t.Fatalf("exact old project could not dispatch: %+v %v", got, err)
	}
	input.Projects = append(input.Projects, models.Project{ID: "case-collision", Name: "OLD PROJECT"})
	got, err = RouteProject(t.Context(), model, input)
	if err != nil || got.ProjectID != "" || !got.Clarification {
		t.Fatalf("case collision outside the original model window granted scope: %+v %v", got, err)
	}
}

func TestProjectRouterMasksLiteralPathsAcrossModelContext(t *testing.T) {
	privateDirectory := filepath.Join(t.TempDir(), "private-data")
	decision, err := RouteProject(t.Context(), func(_ context.Context, _, input string) (string, error) {
		if strings.Contains(input, privateDirectory) || strings.Count(input, "[absolute path]") < 5 || strings.Contains(input, "end of pending question") {
			t.Fatalf("private directory reached the Router: %s", input)
		}
		return `{"action":"dispatch","scope":"directory"}`, nil
	}, ProjectRoutingInput{
		Content:         "Work in `" + privateDirectory + "`",
		PreviousRequest: "Check the logs in `" + privateDirectory + "`",
		PendingQuestion: "Do you want me to work in `" + privateDirectory + "`?" + strings.Repeat("问", constants.ChatReplyExcerptLimit) + "end of pending question",
		History:         []models.MainConversationMessage{{Role: "assistant", Content: "Use `" + privateDirectory + "`?"}},
		Quote:           models.MainConversationMessage{ID: "old", Role: "assistant", Content: "Directory `" + privateDirectory + "`"},
	})
	if err != nil || decision.WorkingDirectory != privateDirectory {
		t.Fatalf("masking lost the user's authorized Worker directory: %+v %v", decision, err)
	}
}

func TestProjectRouterRejectsOversizedUnscopedInputBeforeCallingTheModel(t *testing.T) {
	_, err := RouteProject(t.Context(), func(_ context.Context, _, _ string) (string, error) {
		t.Fatal("oversized input reached the model")
		return "", nil
	}, ProjectRoutingInput{Content: strings.Repeat("内容", 64*1024)})
	if !errors.Is(err, status_error.BadRequest) {
		t.Fatalf("expected invalid routing input, got %v", err)
	}
}

func TestProjectRouterSelectsDefaultChatWithoutDraftingItsAnswer(t *testing.T) {
	decision, err := RouteProject(context.Background(), func(_ context.Context, _, input string) (string, error) {
		if strings.Contains(input, "private-waker-id") || strings.Contains(input, "private-project-id") || strings.Contains(input, "private-source-id") {
			t.Fatalf("private identities reached the route model: %s", input)
		}
		var payload struct {
			// Content 是用户本次输入。
			Content string `json:"content"`
			// Partner 是伙伴的公开档案。
			Partner map[string]string `json:"partner"`
			// History 是已有公开文本。
			History []map[string]string `json:"history"`
		}
		if err := json.Unmarshal([]byte(input), &payload); err != nil {
			t.Fatal(err)
		}
		if payload.Content != "你好" || payload.Partner["name"] != "晨星" || payload.Partner["role"] != "项目助手" || len(payload.History) != 1 || payload.History[0]["content"] != "你好！" {
			t.Fatalf("missing router context: %+v", payload)
		}
		return "```json\n{\"action\":\"default\"}\n```", nil
	}, ProjectRoutingInput{
		Content:  "你好",
		Partner:  models.Waker{ID: "private-waker-id", Name: "晨星", RoleName: "项目助手"},
		Projects: []models.Project{{ID: "private-project-id", Name: "Alpha"}},
		History:  []models.MainConversationMessage{{Role: "assistant", Content: "你好！", SourceChatID: "private-source-id"}},
	})
	if err != nil || !decision.Default || decision.Message != "" || decision.Clarification || decision.ProjectID != "" || decision.WorkingDirectory != "" {
		t.Fatalf("got %+v, error %v", decision, err)
	}
}

func TestRouterTurnInputKeepsCurrentPublicWorkAndExplicitQuoteWithoutReplayingDialogue(t *testing.T) {
	_, err := RouteProject(t.Context(), func(_ context.Context, _, fresh string) (string, error) {
		if !strings.Contains(fresh, "earlier direct answer") || !strings.Contains(fresh, "previous project report") {
			t.Fatalf("fresh route lost seed history: %s", fresh)
		}
		warm := RouterTurnInput(fresh)
		for _, token := range []string{"current request", "explicit old quote", "pending clarification", "new public report", "returned ticket report"} {
			if !strings.Contains(warm, token) {
				t.Errorf("continued route lost %q: %s", token, warm)
			}
		}
		for _, token := range []string{"earlier direct answer", "previous project report", "private source", "removed work update"} {
			if strings.Contains(warm, token) {
				t.Errorf("continued route replayed %q: %s", token, warm)
			}
		}
		return `{"action":"default"}`, nil
	}, ProjectRoutingInput{
		Content:         "current request",
		PendingQuestion: "pending clarification",
		Quote:           models.MainConversationMessage{ID: "old", Role: "assistant", Content: "explicit old quote"},
		History: []models.MainConversationMessage{
			{Role: "assistant", Content: "previous project report", SourceChatID: "private source"},
			{Role: "assistant", Content: "earlier direct answer"},
			{Role: "assistant", Content: "new public report", SourceChatID: "private source"},
			{Role: "assistant", Content: "returned ticket report", OriginalWork: &models.MainConversationOriginalWork{ChatID: "private source"}},
			{Role: "assistant", Content: "removed work update", SourceChatID: "private source", RemovedAt: 3},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestProjectRouterPromptDispatchesActualPartnerDelegation(t *testing.T) {
	for _, tc := range []struct {
		input, completion string
		dispatch          bool
	}{
		{"请让小安核对两份公开说明的差异", `{"action":"dispatch","scope":"managed","acknowledgment":"我先安排小安核对。"}`, true},
		{"你能讲讲怎么委派给小安吗？", `{"action":"default"}`, false},
	} {
		route, err := RouteProject(t.Context(), func(_ context.Context, prompt, payload string) (string, error) {
			if !strings.Contains(prompt, "named partner") || !strings.Contains(prompt, "Never claim that a handoff already occurred") {
				t.Fatal("missing actual delegation routing policy")
			}
			return tc.completion, nil
		}, ProjectRoutingInput{Content: tc.input})
		if err != nil || route.Default == tc.dispatch || route.Message != "" {
			t.Fatalf("%s: unexpected route %+v, %v", tc.input, route, err)
		}
	}
}

func TestProjectRouterDispatchesClearWorkBeforeAskingForExecutionDetails(t *testing.T) {
	weather, err := RouteProject(t.Context(), func(_ context.Context, prompt, _ string) (string, error) {
		for _, rule := range []string{
			"work scope cannot be selected within the user's authorization",
			"dispatch even if an execution detail is missing",
			"a request to look up today's weather without a city is a managed dispatch",
		} {
			if !strings.Contains(prompt, rule) {
				t.Fatalf("Router prompt omitted %q", rule)
			}
		}
		return `{"action":"dispatch","scope":"managed","acknowledgment":"我来查天气。"}`, nil
	}, ProjectRoutingInput{Content: "查一下今天的天气"})
	if err != nil || weather.Default || weather.Clarification || weather.ContinuePrevious || weather.Acknowledgment != "我来查天气。" {
		t.Fatalf("missing city should not block dispatch: %+v %v", weather, err)
	}

	unauthorized, err := RouteProject(t.Context(), func(context.Context, string, string) (string, error) {
		return `{"action":"dispatch","scope":"managed","acknowledgment":"我先检查配置。"}`, nil
	}, ProjectRoutingInput{Content: "去那个项目检查配置"})
	if err != nil || !unauthorized.Clarification || unauthorized.Acknowledgment != "" {
		t.Fatalf("missing project authorization should still block dispatch: %+v %v", unauthorized, err)
	}
}
