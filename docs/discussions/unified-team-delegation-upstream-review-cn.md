# 伙伴委派、团队与左栏：上游源码对照评审

本评审核对原分支 `codex/superagent-main-conversation` 的本次工作区。区分源码移植、等效适配及未对齐项，不把静态核对当成桌面或真实模型验收。

## 直接移植

- **Nuphos 左栏页面动效。** [轨道组件](https://github.com/nuphos/nuphos/blob/2c2f2e27fab0a9098de430734f05079680ff71c8/apps/desktop/src/components/sidebar/SidebarSwipePages.tsx#L21-L40) 保持页面壳常驻并将离屏页置为 `inert`；[CSS 布局](https://github.com/nuphos/nuphos/blob/2c2f2e27fab0a9098de430734f05079680ff71c8/apps/desktop/src/components/sidebar/sidebar-pages.css#L1-L17) 为横向 flex 轨道；[控制器](https://github.com/nuphos/nuphos/blob/2c2f2e27fab0a9098de430734f05079680ff71c8/apps/desktop/src/components/sidebar/sidebar-swipe-controller.ts#L40-L70) 使用位移、220 毫秒和指定缓动。NeuxBot [移植样式](../../packages/frontend/src/app/layout/partner-navigation-pages.css) 用两个分页，保留位移曲线，以共享标准时长和 CSS transition 接入，不引入三页拖动、原生触控板协议或额外动画库。离屏页不接受焦点，减少动态效果时直接切换。第三方许可随包保留。轨道壳常驻不代表会话数据面板一直挂载，离开会话页时仍按现有查询逻辑卸载列表。

## 等效适配

- **OpenBot 的分派与移交。** 固定版本 [OpenBot channel service](https://github.com/nightly-labs/openbot/blob/100c60e893eda3ce4761b4d10001a8e490c43536/src/backend/channel-service.ts#L3405-L3529) 验证成员和来源消息；assign 创建子任务，transfer 保留任务身份并改负责人。NeuxBot [工单服务](../../server/services/workticket/delegation.go) 在已有事务里用父单、代次、请求 ID 去重，任一层子单都服从团队成员边界，回件走直接父单。沿用原有的同工单移交流程，不把 Teams 的状态写进个人主会话。未新增复制 OpenBot 代码；该固定版 [许可](https://github.com/nightly-labs/openbot/blob/100c60e893eda3ce4761b4d10001a8e490c43536/LICENSE) 限制商用。右侧设置参考其信息层级，并非完整复刻。
- **OpenSuperAgent 的 Leader、派单和回件。** Rust 固定版本 [群入口与接力](https://github.com/kadaliao/open-super-agent/blob/e9722c7462cbf220ece4e03f74257cfc7d19962a/server/crates/osa/src/groups.rs#L129-L214) 默认交给 Leader，明示点名可走其他成员；[派工](https://github.com/kadaliao/open-super-agent/blob/e9722c7462cbf220ece4e03f74257cfc7d19962a/server/crates/osa/src/router.rs#L860-L899) 先记录任务事件，再起 Worker；[结算](https://github.com/kadaliao/open-super-agent/blob/e9722c7462cbf220ece4e03f74257cfc7d19962a/server/crates/osa/src/router.rs#L1018-L1049) 在原聊天追加关联任务身份的结果。NeuxBot 复用现有 Go Router / WorkTicket / Chat，保存原主会话和交办消息，Team 共享主会话走 Leader；没有复制 Rust 队列或按名称匹配的群点名规则，不把技术身份硬编码进文案。
- **Nuphos 的公开反馈和私有执行隔离。** [`channel_post` 工具](https://github.com/nuphos/nuphos/blob/2c2f2e27fab0a9098de430734f05079680ff71c8/apps/backend/src/lib/claude-code-preview/preview-tools/channels.ts#L231-L245) 要求先简短确认，再随时发布已取得的结果，原始执行聊天不对频道公开。NeuxBot 用现有受授权的工单公开回件实现这条边界。A 显示委派，B 左栏显示受托工作，工作对话只按授权开放，不复制到 B 的私人主会话。团队与伙伴复用 [主会话委派卡](../../packages/frontend/src/modules/chat/components/main-conversation-delegations.tsx)；[任务树测试](../../packages/frontend/src/app/layout/sidebar-work-tree.test.tsx) 断言完成前后仍使用原列表行。

## 评审发现及验收缺口

1. **长历史可能挤掉仍在执行的任务。** [活动查询](../../server/repositories/controllers/work_ticket_delegation.go) 按最近创建取每层最多 100 条，没有优先保活跃任务或历史游标。长时间运行的旧任务可能被新记录挤出左栏，且现有搜索不会补回这些工单。建议活跃任务独立入选、历史用游标，再验证大量历史与深层子任务。
2. **团队兼容链路仍在。** Team 主会话已共用 Router/WorkTicket，但原团队线程、IM 和定时任务没有迁移。不能把它们视作已退役。移除前要验证旧历史链接、当前在途任务的归属、幂等与外部绑定。
3. **上游交互没有全部复刻。** 当前左栏没有 Nuphos 的触控板滑动、拖动排序或任务行重排补间；右侧复杂设置仍以管理入口为主。全局会话搜索目前匹配标题，不搜索正文。
4. **仍需真实入口验收。** 测试覆盖切换、无交互离屏页、任务状态更新及 Team 成员约束；没有据此确认窗口实际帧表现、A/B 两个主会话的真实模型交互、Team 并行执行或新闻逐条发布的实际时序。

## 默认派工与跨伙伴委派的衔接

[聊天与执行](../architecture/chat-and-execution-cn.md#主会话与工单的职责边界)记录当前执行、回件和展示边界。以下记录此次修复前，公开输入进入默认 Chat、独立 Worker、受托伙伴和父单续跑时出现的契约缺口。

| 环节 | 修复前的事实与影响 |
| --- | --- |
| 接纳和发布 | `conversations.work.dispatch` 只派发给当前执行伙伴。Core 在持久队列接纳时，将 Worker 的交办原文写为 `assistant` 进展消息，登记来源为 Worker Chat。这一行同时用作交办、回复、续办和恢复定位。`progressOnly` 只影响结算，公开历史、正文读取、未读和工作看板仍把它当发言。只改 React 气泡会留下其他公开出口和阅读计数。[交办写入](../../server/services/mainconversation/messages.go) · [消息查询](../../server/repositories/controllers/main_conversation_messages.go) · [阅读查询](../../server/repositories/controllers/main_conversation_reading.go) · [工作看板](../../server/repositories/controllers/work_board_main_conversation.go) |
| 委派位置 | Worker 在自己的根工单里用 `work.tickets.delegate` 创建子单。活动查询按根单或发起执行的输入定位，默认派工产生的助手交办可以成为该根单的位置。前端历史查询只提交可见用户消息 ID，导致这类子单可能只在接收侧可见，发起侧缺少居中的委派行。直接从用户交办派出和从独立 Worker 再派出需要同一套原话定位规则。[活动候选](../../server/repositories/controllers/work_ticket_delegation.go) · [活动回址](../../server/apis/work_tickets/activity.go) · [前端查询](../../packages/frontend/src/modules/chat/api/work-ticket-activity.ts) |
| 回件和授权 | 受托执行持有工单报告能力。子单报告持久交付给直属父单，父单随后续跑，公开发布端口要求根工单及有效尝试。个人主会话由发起伙伴呈现回件，团队已选成员处理有独立的公开输入入口。工具授权由 Core 发放，父单交办正文中的回复要求只作为任务内容。[能力绑定](../../server/services/execution/work_ticket.go) · [回件与发言校验](../../server/services/workticket/report.go) |
| 模型和用户反馈 | 默认 Chat 及获准发言的 Worker 共用先报具体进展的工具说明，交办和委派又有独立的接纳状态。一次交接可以产生多条内容相近的说明。Agent 能发现本轮可用操作，但指引主要按工具出现与否组织，缺少把用户所需的收件方和当前可交付路径联在一起的说明。工具缺失、执行资格失效、接纳结果未知各有不同处理语义，仅凭转述的权限失败无法定位具体原因。[注入指引](../../server/services/execution/main_conversation_tools.go) · [工具错误](../../server/internal/agent/capability/capability.go) |
| 时间线和跳转 | 当前消息组按来源 Chat、发言人、执行与回复关联计算。默认答复、Worker 交办和父单续跑可能依次显示同一伙伴的多个头像。每组头像还持有来源跳转和执行状态，改分组时要核对这些目标；按名字直接合并会丢失独立工作的来源。[消息分组](../../packages/frontend/src/modules/chat/model/main-conversation-message-group.ts) · [委派入口](../../packages/frontend/src/modules/chat/components/main-conversation-delegations.tsx) |
| 现有测试 | 默认派工集成测试断言交办原文出现在公开时间线，并检查独立 Worker 的结果与来源。逐级委派集成测试覆盖直接父单回件及原会话交付。活动查询与前端测试分别验证已知委派记录的定位与展示。缺少从真实默认派工到第二层受托伙伴的组合验收。[派工集成](../../server/apis/main_conversations/default_dispatch_test.go) · [委派集成](../../server/apis/main_conversations/native_delivery_test.go) · [活动查询测试](../../server/repositories/controllers/work_ticket_test.go) |

排查实际失败时，从原公开输入关联来源 Chat、工单及当前执行。接着核对当轮公开回址、实际工具调用、错误码和原请求回执。`AgentOperationForbidden` 指向操作或领域权限，`AgentContextUnauthorized` 指向授权上下文或执行身份，`WorkTicketAttemptUnavailable` 指向工单尝试已失效或不具备所需资格。只在提交效果未知时查原键并按原回执处理。自述的「已转交」对应派工回执，「已答复」对应公开消息回执，各自核对。

### 修复边界

1. **公开记录与内部交办。** 以 Core 的业务类型判定公开资格。用户原话、面向用户的答复和可用结果进入对话。交办原文和执行日志在获准的工作记录查看。派工、委派和等待状态由已接纳工单或请求生成。已有交办标识继续解析工单、旧链接、原来源与回执。对话页、CLI／MCP 历史和正文、摘要、未读与通知使用同一资格。
2. **活动定位与头像。** 以原公开输入定位发起侧委派行，以子单和实际来源定位受托工作。经过内部派工或父单续跑时，将原公开输入沿已有关系传到活动视图。按用户可见的回复和实际发言者分组，在需要区分多个来源时提供精确的入口。活动行呈现委派、等待和失败状态；有新增事实或需要用户行动时才占用公开发言或交互卡。
3. **回报方式随本轮授权。** 让 Core 从接纳事实派生可用工具和本轮指引。默认答复及获准公开的根工单结果走原会话，普通子单通过报告回父单。无权限且未接纳时沿有效业务路径处理，资格过期时结束该路径，结果不确定时查原请求回执。显式发言、原生终态补发与重启恢复使用同一投递规则。
4. **个人主会话点名复用原工单能力。** Core 从真实用户输入确认明确的目标及公开回复意图，在受托子单上登记一次结案回址。用户邀请的伙伴通过原报告工具完成交付。普通委派继续沿父子回件流转。

### 衔接验收示例

| 场景 | 核对结果 |
| --- | --- |
| 主会话直答或同伙伴 Worker 交付 | 直答、独立结果、提问审批各保留真实来源。内部交办在工作记录可查。历史翻页、原生终答或重启补发按同一规则，助手公开结果按回执出现一次。 |
| A 的默认 Chat 启动 Worker，Worker 委派 B | A 的原话下能看到一条「委派给 B」，头像打开 B 的实际工作；B 的私人主会话只承担自身公开对话，受托入口在 B 的工作列表。B 的回件唤醒父单，父单沿 A 的原交办交付。 |
| 并发或多级委派、等待后续跑 | 每项工作能从原交办定位，嵌套回件先到直属父单。不同原输入、并行任务和工作来源保有各自身份，刷新与追加历史后仍能跳转。 |
| 资格变更、超时、重复提交 | 成员移除、停单、移交或回合结束后，旧执行无法新增发言。响应丢失按原键核对是否已接纳；未送达的结果显示对应工作状态。 |
| 个人会话请求 B 回答 | B 经直属父单回件。A 的原会话用 A 的头像答复，可注明 B 并引用原话。委派头像打开 B 的真实工作记录。 |
