# NeuxBot 空间、成员与多机执行设计

产品讨论稿。依据 OpenBot、Nuphos、Multica 的公开文档和固定版本源码，补充 OpenClaw 的设计对照。个人多机和多人协作合并为一次交付，详见[首版实现设计](spaces-members-and-nodes-implementation-cn.md)。下文的 NeuxBot 方案尚未实现，也未做多机实测。

## 先看一次交办

小林在笔记本打开「研发空间」，把「支付服务」的回归测试交给伙伴「阿测」。输入框显示 **支付服务 · 测试机 Linux-01 · Codex**。小林合上笔记本，办公室的服务器仍在执行。小周从自己的电脑进入这条共享会话，看见进度、测试报告和失败用例。小周可以评论，但没有操作测试机的权限。

小林还在「个人空间」使用一台 Mac。研发空间的同事看不到这台 Mac，也看不到小林与个人伙伴的聊天。若同一份构建还要在 Mac 上验证，小林可以在新任务里选择研发空间的 Mac-02。后续再支持把一条交办分成两张子单，分别在两台电脑上执行。

**建议让空间决定数据归属，成员决定谁在操作，伙伴决定谁负责，节点决定工作在哪里运行。** 每个空间由一个 Core 保存业务记录，可以接入多台执行机。一个客户端可以加入多个空间。切换空间与切换执行机是两个独立动作。

## 产品对照

| 产品 | 成员看到什么 | 工作在哪里发生 | 对 NeuxBot 的启发 |
| --- | --- | --- | --- |
| **OpenBot** | 服务器列表可切换，成员加入指定 Server。同机可创建多个独立 Server，各自保存伙伴、聊天、目录和设置。[空间归属][ob-space] · [服务器列表][ob-list] | 可加入常驻自托管 Server。另有按 Server 开启的成员电脑共享，允许伙伴在指定电脑上做一次操作。[自托管][ob-host] · [成员电脑][ob-device] | 用同一客户端连接多个独立空间。临时使用个人电脑时，保留设备端确认。 |
| **Nuphos** | Team 包含真人、Bot、任务与资源。托管产品可切换团队，开源自托管版每个部署一个团队。[加入团队][nu-members] · [自托管范围][nu-host] | 一个团队可接笔记本、自有服务器和托管电脑。电脑下有多个运行时，Bot 可配置默认运行时，新任务可以选。[电脑与运行时][nu-runtime] · [运行时选择][nu-pick] | 同一空间管理多台机器，日常只选伙伴，必要时改本次运行位置。 |
| **Multica** | 工单可以交给真人、智能体或小组。空间角色、伙伴使用权、运行环境共享分别设置。[团队共享][mu-team] | 每台电脑的常驻进程领取任务。机器和工具组合注册到工作空间。服务端协调，执行端回报。[执行端][mu-daemon] | 一张工单串起进度、审阅和产物。节点断联时区分排队和已经开工。 |
| **OpenClaw** | 设备以节点身份向 Gateway 公布可调用能力，消息入口留在 Gateway。[节点][oc-nodes] | 指定设备提供系统命令、屏幕等能力，能单独配对和授权。[配对][oc-pair] | 将来开放单项设备能力时，单独定义权限、有效期和操作记录。 |

### 三款主要参考产品的取舍

- **OpenBot 把服务器角色和伙伴权限分开。** Owner、Admin、Member 之外，伙伴可以按不可见、查看、聊天、管理四档配置。部分伙伴间消息会携带最初请求者，后续路由也受其权限约束。文档明确列出了尚未覆盖的渠道。NeuxBot 要把同一判断延伸到工单委派、来源跳转和附件下载。[角色与限制][ob-roles] · [成员管理源码][ob-members]
- **OpenBot 的成员电脑是工具调用目标。** 一个成员能共享多台电脑，默认关闭，开启后默认逐次询问。混合多个真人输入的回合、定时运行和其他伙伴来信都不能直接调用。对 NeuxBot 而言，伙伴在服务器上读取一份用户选中的本地文件，与把整个 CLI 会话放到该电脑运行，涉及不同授权。[调用规则][ob-device]
- **Nuphos 把人、群聊和机器放在不同入口。** 团队角色有 Admin、Editor、Viewer，Viewer 也能与 Bot 聊天。即使是管理员，使用别人的电脑也要另获授权。群聊允许真人和 Bot 混合参与，加入已有群聊可以读取之前的消息。[角色表][nu-roles] · [群聊][nu-group]
- **共享的实际范围需要在授予前说明。** Nuphos 文档说明，共享电脑的使用者可能共用系统账号、文件、CLI 登录和额度。有使用权的人可能通过链接打开这台机器上的任务。同一个 Bot 参加多个群聊也会带入其他聊天的上下文。NeuxBot 应让任务访问、机器执行、模型上下文各自受限。[电脑共享][nu-share] · [可见性][nu-visibility]
- **Multica 把管理、调用和执行分开。** 管理员能管理伙伴清单，调用私人伙伴还要获得授权。伙伴继续委派时仍检查原始请求者。[权限判断][mu-visible]与[任务身份][mu-actor]分别处理这些问题。常驻进程[领取任务][mu-claim]时检查运行位置和并发上限，断线后只即时补发[尚未启动且节点未持有的领取][mu-recover]。NeuxBot 据此区分看得见、能派工、能控制原执行三类动作。
- **换机器要说明带走什么。** Nuphos 可为后续工作更换运行时，保留对话，文件、工具与登录态留在原机。它也支持配置备用运行时。Multica 的离线队列会等待原机器。对于可能改代码、发消息或发布版本的工作，NeuxBot 首版建议等待原机确认，换机时由用户确认交接。[运行时切换][nu-move] · [离线处理][mu-daemon]

## 产品结构

| 概念 | 用户能做什么 | 归属和限制 |
| --- | --- | --- |
| 空间 Space | 切换个人或共享空间，创建或加入空间 | 一个空间拥有自己的成员、伙伴、AI 团队、项目、会话、工单、知识及资源授权。首版一个空间对应一份独立 Core 数据。 |
| 空间成员 Member | 接受邀请、发言、交办、审批或验收 | 真人账号在某个空间内的身份。一个人可以加入多个空间，在不同空间有不同角色。 |
| 伙伴 Waker 与团队 Team | 设置角色、分工，点名或委派给 AI | 保留现有伙伴与负责人机制。AI 团队的成员仍是伙伴。共享伙伴定义时可以复用档案、技能版本和默认配置。 |
| 会话 | 私聊、创建共享讨论、邀请同事、引用结果 | 每个会话有自己的参与者与历史。人、伙伴、发起人和实际执行者分别留名。 |
| 项目 Project | 选择工作范围，查看有哪些机器可执行 | 同一项目可绑定多台机器上的不同检出目录。项目可见性、目录读写权和节点使用权分别判断。 |
| 电脑 Node | 接入、授权、暂停接单、查看状态、解除配对 | 由一个安装的执行进程代表，可在一台物理机上使用多个独立环境。客户端登录不会自动共享电脑。 |
| 执行环境 | 选择此处可用的 CLI 和账号 | 节点内的专用系统用户、容器或虚拟机承载实际文件、工具和账号。一个环境可提供多个 Runtime，CLI 类型沿用原定义。 |

「空间」用于协作归属，原有工作区继续表达目录。伙伴设置里的「空间目录」建议显示为「伙伴目录」，项目中的「工作目录」保留原义。成员列表只列真人。共享会话的参与者菜单分为「成员」和「伙伴」，点名真人仅通知，点名伙伴才触发执行。

### 从现有工作台进入

| 位置 | 建议交互 |
| --- | --- |
| 侧栏顶部 | 显示当前空间名。菜单列出「个人空间」「研发空间」及可达状态，提供「创建空间」「加入空间」。单机用户直接进入原工作台。 |
| 设置 → 成员 | 邀请、待接受、修改角色、停用、移除和转移所有权。成员详情展示其共享的电脑和未完成交办。 |
| 设置 → 电脑 | 列表显示名称、归属、状态、可用智能体和运行数。详情管理项目目录、授权人、接单上限与审计记录。运行时详情复用现有智能体设置。 |
| 伙伴设置与输入框 | 伙伴可设默认电脑。先选项目，只有一个可用位置时自动选中，有多个时允许覆盖。远端发送前一直显示机器名。引用已有工作时显示实际绑定。 |
| 会话右上角 | 新建共享讨论或邀请成员。加入已有共享会话前说明可读历史。私聊只允许把选中的消息和成果复制到新讨论，原始私聊继续保密。 |
| 工作看板 | 沿用原工单和工作记录，支持按发起人、执行伙伴和电脑筛选。详情可查看节点、时间线、审批、停止及成果。只有来源获权者能展开工具过程。 |

单机用户保留原来的启动方式和历史。想从第二台电脑访问时，先选择「连接已有空间」或「把这台电脑加入某个空间执行」。前者登录后只提供操作界面，后者需要在这台电脑另行确认授权。两种用途可以同时开启。

## 首版授权

空间角色控制成员治理，实际工作另按对象授权。具体请求取 **空间成员资格、会话或项目权限、伙伴权限、目标环境许可、本轮操作范围** 中所有适用条件的交集。Core 从可信登录确定发起人，节点再次校验本机许可。采用[最小权限与逐次校验][owasp]。

| 权限 | 可以做什么 | 不能据此获得什么 |
| --- | --- | --- |
| 空间所有者 | 转移所有权、关闭空间、管理空间政策 | 其他成员的私人电脑、私聊或个人凭据 |
| 管理员 | 邀请和停用成员、管理共享资源、在空间侧停用节点 | 在他人机器上执行任务或读取私人文件 |
| 成员 | 使用获准的伙伴与项目，发起任务、参加讨论 | 使用未授权节点、代答他人审批 |
| 访客 | 查看指定共享会话与已发布成果，可单独允许评论 | 触发 AI、查看来源日志、打开终端或下载未发布文件 |
| 节点所有者或指定维护人 | 确认本机配对、限制环境与目录、暂停接单、撤销授权 | 自动浏览空间内其他会话 |

**两项容易误解的边界**

1. **共享伙伴。** 每个真人与同一伙伴的私聊分别持有默认 Chat、原生会话、工作目录和私有记忆。共享讨论的公共上下文只取获准发布的记录。执行上下文按会话、实际发起人和授权范围隔离，成员或授权变化时重新核对，避免沿用他人的 CLI 历史。工具审批绑定请求、执行与获准审批人，评论不能触发模型或写入它的工作指令。
2. **共享机器。** 首版只开放限定项目和运行时的任务执行。交互式终端、浏览桌面、键鼠控制和管理机器需独立授权。CLI 本身可能有文件与命令能力，必须用专用系统账号或隔离环境落实边界。节点管理员可能接触该机实际执行的数据，敏感任务只在可信机器运行。个人密钥和登录目录不随共享复制。

移除成员时，立即拒绝新请求和续租，收回订阅及下载权限。个人提供的节点退出共享，依赖其授权的活动执行进入停止确认。空间自有节点保留。已发布成果按原共享范围保留，审批与定时任务在找到合格接手人前暂停。已经执行的外部操作无法靠移除成员撤回。

## 多机部署

### 三种选择

| 方案 | 适合解决的问题 | 主要成本 | 建议 |
| --- | --- | --- | --- |
| 客户端切换多套完整实例 | 一个人管理几台各有独立历史的电脑 | 进入另一实例后，伙伴、任务和审批分散 | 保留为跨空间切换 |
| 每个空间一个 Core，多个执行节点 | 同一批人协作，按项目、操作系统或算力选机器 | Core 要常在线，执行协议要处理掉线和回执 | 首选 |
| 多个对等 Core 互相同步 | 各地都要离线接单和独立修改 | 授权冲突、历史合并、重复执行和重复外发 | 暂缓 |

**部署示意**。个人空间沿用本机模式。共享空间建议放在常开的服务器或 NAS 支持的隔离环境中。小团队可把 Core 与第一台执行节点部署在同一台服务器上，分别管理身份、进程与工作目录。

```mermaid
flowchart LR
    Client["小林的桌面端"] --> Local["个人空间 · 本机 Core"]
    Client --> Entry["共享空间登录入口"]
    Web["小周的浏览器"] --> Entry
    Entry --> Core["研发空间 · 常驻 Core"]
    Core --> Data["成员与授权、会话、工单、审批和成果"]
    Linux["Linux-01 · Runner"] -->|"主动连接，领取并回报"| Core
    Mac["Mac-02 · Runner"] -->|"主动连接，领取并回报"| Core
    Linux --> RepoA["受限环境 · Codex · 支付服务检出 A"]
    Mac --> RepoB["受限环境 · Claude Code · 支付服务检出 B"]
```

客户端离开不会中断在线的 Core 与 Runner。若 Core 本身在合盖的笔记本上，整个空间会失联。常驻执行节点只能维持已获许可的工作，租约到期后停止，不能独立接单。节点仅需能主动连到可信 Core，首版可运行在内网或已有私网。外网接入需要可信 HTTPS 入口和可验证的成员身份。

### 从配对到交付

1. **加入空间。** 创建者在常驻服务上初始化所有者。成员从邀请链接进入，使用服务端验证的身份登录。邀请绑定目标空间、身份、角色和有效期，用过或撤销后失效。桌面端记录服务地址、空间标识和当前用户，连接远端时与个人空间的本机令牌隔离。
2. **添加电脑。** 「设置 → 电脑 → 添加」生成短时单次配对请求。目标机器可从桌面加入或运行独立 Runner。两端确认空间与设备身份，目标端指定可用环境、目录和运行时，换取可撤销的节点凭据。设备加入与成员邀请使用不同凭据。重新启动沿用设备身份，重装丢失身份时重新配对。[Nuphos 接入流程][nu-server] · [连接与撤权实现][nu-tunnel]
3. **选择位置。** 授权、项目映射和运行时决定可选目标，在线状态和容量决定能否立即开工。显式选择优先，其次使用伙伴默认值，只有一个合格目标时可自动选中。指定目标失效时显示原因。追问沿原来源和机器开启新回合，审批与停止定位原请求和原执行。选择「在另一台电脑继续」另建执行，列出可交接的消息和文件，无法核实的未同步改动标为未知。
4. **接纳与执行。** Core 按当前入口查重，保存实际成员、伙伴、回址、节点、环境版本、项目范围、运行时和授权上限。Runner 按授权领取，记录执行代次、接收回执、启动回执和事件序号。账号、CLI、真实目录和原生会话留在实际运行环境。委派给其他伙伴时保留发起人，按受托伙伴的目标重新授权。
5. **交付。** Runner 只回传获准的事件与成果。Core 按原工作记录去重、入库。向原会话发布前按当前受众复核正文、附件和来源，受限内容只对获准人员可见。跨机传递文件用指定提交、补丁或有访问控制的成果快照，明确版本与摘要。两台机器的同名目录分别登记，同一份可写检出采用独占写入或独立工作副本。

### 控制与故障语义

| 场景 | 用户看到什么 | 系统如何处理 |
| --- | --- | --- |
| 新任务指定离线机器 | 「电脑离线」，可选择等待或重新选择 | 接纳前自由改选。支持排队的入口经确认后入队并固定目标。入队后改机先取消原派发，确认旧领取已失效，再建新尝试。 |
| 节点忙或维护 | 「排队中」或「暂停接单」 | 忙时按并发上限排队。维护时停止新接单，允许在途工作收尾。 |
| 执行中断联 | 「连接中断，结果待确认」 | 按执行 ID、代次和最后确认的事件序号对账。收到确认前不改派，不自动重复发布、写入或发送。 |
| 用户点停止 | 「正在停止」或「等待设备确认」 | 撤销后续授权，传递取消，核对进程退出或真实终态后再显示结果。断网时由本机租约限制继续运行的时间。 |
| 撤权或移交 | 旧设备失去继续操作资格 | 停止续租并递增授权版本。旧代次回执只能用于审计与对账，不能覆盖新结果。原工作是否已产生外部效果仍需核查。 |
| 明确换机 | 「从已确认进度继续」 | 先确认旧执行结束，核对目标目录、代码版本与登录。新建原生会话，仅传已获准的上下文。不能确认的外部动作交由用户核实。 |

## 与当前代码的衔接

| 当前依据 | 设计落点 |
| --- | --- |
| [本机 Web](../architecture/desktop-lifecycle-cn.md#本机-web)、[桌面地址校验](../../desktop/electron/main/core-supervisor.ts#L8)、[本机身份](../../server/apis/middleware/local_token_auth.go#L44) | 现有桌面与浏览器身份代表本机入口。单独增加共享空间认证入口，保留本机回环保护。集成 Key 继续只代表对应集成。 |
| [团队配置](../../server/repositories/models/channel.go#L71)、[设置导航](../../packages/frontend/src/modules/settings/settings-navigation.ts#L8) | 新增真人成员和邀请关系。沿用设置分组，AI 团队继续维护负责人及伙伴配置。 |
| [会话寻址](../../server/repositories/controllers/main_conversation.go#L86)、[阅读身份](../../server/constants/reading_intent.go#L5)、[工作区](../architecture/workspace-and-storage-cn.md#权威数据) | 目前主体共用固定主会话和阅读身份，普通聊天会共用伙伴目录。新增私聊成员或共享会话范围，隔离日志、记忆、路径和模型上下文。阅读位置按成员保存。 |
| [工单与会话](../architecture/chat-and-execution-cn.md#主会话与工单的职责边界)、[工单代次](../../server/repositories/models/work_ticket.go#L29)、[输入查重](../../server/services/execution/intent.go#L277) | 复用已有交办、来源 Chat、执行和回件地址。保持普通聊天与先排队再派工各自的接纳时点。节点领取和事件重放按原身份去重。 |
| [项目来源](../../server/repositories/models/project_source.go#L10)、[目录解析](../../server/internal/agent/thread_lifecycle.go#L930)、[账号与资源准备](../../server/internal/agent/provider_runtime.go#L468) | 原有本地路径派生的 ID 在不同机器可能相同。远端用节点、环境和目录授权 ID 寻址，在本机解析路径及准备账号之前分流。发送、续聊、恢复和分叉不增加账号、额度或模型目录探测。 |
| [Core 启动](../../server/global/config.go#L989)、[目录锁](../../server/cmd/bot-core/main.go#L52)、[实时通道](../architecture/notifications-and-work-board-cn.md#实时通道) | Core 独占业务库和日志，负责 IM、定时调度、工单与审批。Runner 只保留执行所需的租约和未确认回执。客户端复用当前空间的事件连接，切换时按服务、空间和成员隔离缓存、查询、草稿和订阅。 |

这延续了[企业身份与归属](project-architecture-and-editions-spec-cn.md#61-身份与归属不能混用)和[控制端与执行宿主分离](backend-modularity-and-paas-cn.md#83-控制面与执行宿主分离)的讨论。[每个伙伴一台电脑](waker-computers-design-cn.md)提出的专用电脑可以落在节点内的隔离环境。一台物理机能承载多个环境，伙伴绑定默认环境，实际位置随工作冻结。

## 交付顺序与验收

1. **首版一起交付个人多机和共享空间。** 保留个人空间历史，支持加入常驻空间、邀请成员、共享伙伴、私聊与共享讨论。使用同一套授权和执行协议接入两台 Runner，完成选机、下发、审批、停止、断线恢复和交付。用户明确选择换机时，先确认旧执行结束，再在目标机器上用获准的上下文新建工作。按[联合验收](spaces-members-and-nodes-implementation-cn.md#联合验收)核对撤权、隐私和原址交付。
2. **后续扩展跨机协作。** 让同一交办的两个子工单分别在 Linux 与 Mac 上验证同一提交，按直属父单汇总结果。一台中途断联，另一台结果照常可见。
3. **按需求开放设备操作。** 独立评估临时文件访问、交互式终端、桌面查看与接管。分别定义本机确认、最长期限、接管互斥、退出和审计。整机开关机、自动跨机重跑和多主同步另行评估。

首版验收用两名真人和两台机器，每次交办选一台，分别验收两台。发起人可指定机器并停止任务，受邀同事只看获准成果，原机断联后不会重复执行，切回个人空间不会串入共享数据。生产验证需要真实网络、节点、CLI 和独立成员账号。

[ob-space]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/docs/architecture/servers.md#L2486-L2490
[ob-list]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/docs/web-client.md#L79-L96
[ob-host]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/docs/self-hosted-server.md#L1-L23
[ob-device]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/docs/architecture/integrations.md#L1265-L1316
[ob-roles]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/docs/architecture/servers.md#L2081-L2135
[ob-members]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/src/main/team-api/route-team.ts#L128-L174
[nu-members]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/team/members-and-roles.mdx#L11-L24
[nu-host]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/README.md#L103-L112
[nu-runtime]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/runtimes/overview.mdx#L12-L34
[nu-pick]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/runtimes/overview.mdx#L64-L110
[nu-roles]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/team/members-and-roles.mdx#L62-L102
[nu-group]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/team/group-chats.mdx#L52-L107
[nu-share]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/team/share-a-computer.mdx#L13-L93
[nu-visibility]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/team/sharing-and-visibility.mdx#L16-L64
[nu-move]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/runtimes/overview.mdx#L158-L193
[nu-server]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/runtimes/your-server.mdx#L12-L68
[nu-tunnel]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/backend/src/routes/agent/routes-device-runtime.ts#L177-L220
[mu-team]: https://multica.ai/docs/team-agent-pool
[mu-daemon]: https://multica.ai/docs/daemon-runtimes
[mu-visible]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/handler/agent_access.go#L19-L51
[mu-actor]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/middleware/task_run.go#L14-L32
[mu-claim]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/service/task.go#L4124-L4198
[mu-recover]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/service/task.go#L4717-L4731
[oc-nodes]: https://docs.openclaw.ai/nodes
[oc-pair]: https://docs.openclaw.ai/gateway/pairing
[owasp]: https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html
