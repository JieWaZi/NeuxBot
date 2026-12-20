# 空间、真人成员与多机执行的首版实现设计

设计提案，尚未实现。范围来自[产品讨论](spaces-members-and-nodes-cn.md)。以下路径和符号按当前工作树核对，新增名称、部署选项、协议和时间参数均为建议。

小林从个人空间切到「研发」，在已有共享讨论里点名阿测，指定「支付服务 / Linux-01 / Codex」。小周在另一台电脑能看到交办和获准发布的结果。他有评论权，不能操作小林的工作。单独授予小周使用伙伴和 Mac-02 的权限后，他可以在同一讨论发起自己的验证。两条工作各有真实作者、执行节点和审批人。任一客户端退出、换空间或重连，都不会产生第二次派工。

首版以 **一个空间一套 Core、一台电脑一个或多个隔离环境、一次执行一个确定目标** 为基本约束。个人模式和多人模式使用相同的接纳、授权和恢复流程。前者提供本机默认身份，后者要求成员登录。已安装的单机用户不强制注册。

首版控制范围包括配对、选机、派工、审批、停止、暂停接单、解除配对与查看获准成果。不同任务可在不同机器上并行。单张工单自动拆到多台机器、迁移未结束的原生会话、远程桌面与键鼠控制另行设计。

可直接查看[权限判定表](#权限判定表)、[数据模型](#建议新增的持久化关系)、[派工示例](#一次明确派工的示例)、[提交时序](#保留三种接纳时机)、[故障判定](#故障判定)、[开发顺序](#同一版本的开发顺序)和[联合验收](#联合验收)。

## 1. 三个产品的源码如何影响设计

| 具体问题 | 核对到的实现 | NeuxBot 的决定 |
| --- | --- | --- |
| 一个客户端如何进入多个空间 | OpenBot [独立数据根][ob-space]、[服务器切换组件][ob-switch]。Nuphos [自托管每部署一个团队][nu-host]。 | 桌面记录已连接空间，一个窗口仅激活一个。每个空间独立运行 Core，各自持有数据和成员。个人空间可一直在后台运行。 |
| 管理员能否直接使用伙伴 | OpenBot [权限计算][ob-access]对管理员返回管理级，普通成员合并角色。Multica [可见与调用][mu-visible]、[实际调用判定][mu-invoke]分开，访客无调用权。 | 采用独立的管理与调用权限。管理员可停用设备或伙伴，不能凭角色运行私人伙伴、读取私聊或给自己发放他人机器权限。 |
| AI 转交任务后按谁授权 | OpenBot [收集原请求者并过滤可达伙伴][ob-requester]。Multica [任务身份][mu-actor]分开记录运行时所有者、伙伴所有者、发起人和自动化责任人。 | 工单和队列保留发起真人，委派、回件、恢复均复核。同一回合不能把两人的权限合并。 |
| 电脑和 CLI 如何注册 | Nuphos [单次配对换设备凭据][nu-pair]和[隧道持有人][nu-holder]。Multica [按机器核验所有权][mu-register]、[按工具或配置幂等登记][mu-profile]。 | 一个 Runner 注册绑定一个空间和一个受控环境，可发布多个 CLI。物理机可运行多个隔离注册。显示名称、IP、CLI 名称都不单独充当身份。 |
| 多人输入如何排队 | Nuphos [入队保留实际发送者、复查释放竞争][nu-fifo]。现有 NeuxBot 已有主会话路由和来源队列。 | 复用原队列，成员、目标和请求身份随输入保存。等待节点时释放调度协程，收到正式唤醒后再读队首。 |
| 谁能给执行端发工作 | Multica [领取检查双重并发上限][mu-claim]，在[交付前复核][mu-deliver]中对私有运行时检查伙伴所有者，并确认发起人仍是空间成员。Nuphos [打开设备流前核验操作者][nu-holder]。 | 同时要求真人有权调用该伙伴并使用此环境，伙伴被允许使用该配置，项目目录获批。给伙伴授权不能替真人授权。 |
| 断线能否重发 | Multica [仅补发已证实未启动的领取][mu-recover]、[取消回执条件更新][mu-cancel]。Nuphos [切换运行时仅带走对话][nu-move]。 | 重发已知安全的准备请求和回执。可能已提交给 CLI 的输入只能先查证。首版换机新建工作，原执行仍归原机。 |

固定提交为 [OpenBot 2ff217c][ob-commit]、[Nuphos 5191ae8][nu-commit]、[Multica 0868fd7][mu-commit]。以上为静态源码对照。借鉴产品行为和一致性约束，使用现有 Go、SQLite、JSONL、React 与 Electron 实现。

## 2. 部署与进程所有权

```mermaid
flowchart LR
    Native["桌面 · 本地打包的 React"] -->|本机模式| Local["个人 Core · 现有回环入口"]
    Local --> LocalCLI["现有本机 ProviderRuntime"]
    Native -->|切换后通过主进程限定的 HTTP 转发| Shared["共享 Core · HTTPS / WSS"]
    Web["浏览器 · 空间同源页面"] --> Shared
    Shared --> Store["本空间 SQLite、JSONL、附件与成果"]
    A["Linux-01 · Runner"] -->|出站 WSS| Shared
    B["Mac-02 · Runner"] -->|出站 WSS| Shared
    C["个人远端 Runner"] -->|可选的专用节点入口| Local
    A --> A1["受限系统用户或容器 · CLI 与项目"]
    B --> B1["受限系统用户或虚拟机 · CLI 与项目"]
```

| 方式 | 启动与监听 | 数据和生命周期 |
| --- | --- | --- |
| 本机个人空间 | 默认沿用 `bot-core` 和 `/api/web/session`。用户显式启用远程电脑后，增加只服务设备协议的 TLS 入口。 | 旧数据库、日志、项目、工作目录、账号和已读记录原地保留。真正退出桌面托管的 Core 后，节点不能继续领新工作。 |
| 常驻空间 | 建议增加 `bot-core serve`，用独立数据根启动一个空间。由服务管理器托管，可同机运行独立 Runner。自有服务名对应单独 HTTPS Origin，支持可信反向代理。 | 第一次初始化只创建一个所有者。只有一人也能长期使用，随后可邀请同事。关闭客户端不停止 Core。不同空间使用独立进程、系统权限、密钥、业务目录和受管目录。 |
| 执行端 | 新增 `server/cmd/bot-runner`。桌面提供「把这台电脑加入空间」和本机停用操作，无界面服务器支持一次性配对和前台服务运行。 | 只持有该注册的凭据、本地许可、运行环境、原生进程、短期结果缓冲和回执。重启读取原注册，不加载空间数据库、IM、自动任务或工单调度器。 |

桌面的**创建空间**入口可在本机启动一套独立空间，或登记已初始化的常驻服务。前者用单独目录与受管子进程，默认仅本机可用。启用远程成员前必须完成 HTTPS 地址与所有者设置，退出时明确显示受影响的空间。加入既有空间只建立成员会话。让当前机器接单是另一项明确授权。个人空间与新共享空间之间仅显式导入伙伴档案和选定的可分发技能引用，导入后重新绑定机器、项目和账号。

服务启动时沿用 [Core 目录锁](../../server/cmd/bot-core/main.go#L52) 和 [现有服务装配](../../server/global/config.go#L989)。个人与常驻模式共用业务初始化，拆出本机入口、成员入口、节点入口及其关闭顺序。节点侧只装配 `internal/agent` 的进程能力和连接客户端。共享 Core 即使安装了 CLI，也只有经登记的运行环境才能执行成员任务。启动时先确立空间身份并恢复执行占位，再开放成员业务和节点派工。停止时先拒绝新领取，再停止续租、处理回执、释放连接和目录锁。

## 3. 身份、认证与权限

### 四套身份不能相互代用

| 身份 | 来源 | 可作什么决定 |
| --- | --- | --- |
| 成员 `memberId` | Core 根据当前空间和登录账号解析 | 作者、对象授权、阅读、审核、费用归属。退出再加入使用新成员 ID。 |
| 登录会话 `sessionId` | 本机信任、桌面登录或 Web 会话 | 当前连接与上传、预览、终端句柄的生命周期。一个人的两个客户端共用阅读进度，各自独立注销。 |
| 执行设备 `nodeId + environmentId` | 配对后发放的范围受限设备凭据 | 仅登记自身能力、领取分配给自己的工作、提交对应回执。 |
| 执行授权 `executionId + attempt + grantRevision` | Core 在接纳和实际提交门核验后签发 | 只允许针对指定工作、输入、能力和目录的操作。不能登录 UI、浏览全部项目或修改成员。 |

把 [LocalTokenAuth](../../server/apis/middleware/local_token_auth.go#L44) 当前的 `desktop`、`web:<session>` 保留为本机句柄身份。本机单人模式映射到固定 `LocalReaderID` 对应的所有者。新增经服务端解析的调用上下文，携带 `spaceId、memberId、sessionId、kind、authRevision`。不得从请求正文采信本人 ID 或管理员角色。后台队列保存发起人的稳定标识，恢复时重新装配身份，不能继承原 HTTP 请求的取消信号或无限延续旧权限。

### 自托管登录与邀请

1. 初次初始化由服务主机上的受信操作创建所有者。可用本机终端交互或短期单次初始化凭据，初始化成功后永久关闭首次创建入口。无公开的「第一个访问者成为管理员」行为。
2. 建议首版采用空间内账号与口令，免依赖外部账号平台。管理员生成有期限的随机邀请，指定角色和预留登录名，手动交给目标成员。凭证正文只展示一次，服务仅保存摘要。以受信交付作为初次领用凭证，不将填入的邮箱视为已验证身份。可另行对接企业身份源。
3. 领取者确认服务与空间，设置登录凭据。单个短事务核验邀请、签发人资格、期限和未消费状态，并创建成员、消费邀请、写审计。重复领取只允许已绑定本人查询结果。停用、撤销、重发均使旧凭据无效。密码散列按 [OWASP 口令存储建议][password] 使用成熟 Argon2id 实现，成本参数随记录保存。登录限速、统一错误和会话撤销遵循[认证建议][auth]。
4. Web 使用 HTTPS 同源的 Secure、HttpOnly、SameSite Cookie 和写请求 CSRF 校验，按 [会话管理][session] 轮换与注销。桌面会话凭据只由主进程保管，系统安全存储不可用时仅保存在内存。远端 401 转登录，不触发本机自动会话。WSS 校验来源和会话，连接期复核并按撤权事件关闭，参考 [WebSocket 安全建议][ws]。
5. 所有者转移要求双方均在空间且目标已接受，按修订号原子更换。最后一名所有者不能直接退出或被移除。撤权提交时先阻止新接纳和续租，再异步关闭受影响的会话、订阅、工具和正在使用的节点许可。撤回个人提供的环境，保留空间所有的环境。已交付内容仍按原共享范围访问。

### 权限判定表

| 操作 | 最小条件 | 关键拒绝情况 |
| --- | --- | --- |
| 邀请、改角色、停用成员 | 所有者或管理员，受转移规则限制 | 不能提权到所有者，不能修改本人角色绕过授权 |
| 查看伙伴 / 调用伙伴 / 编辑配置 | 资源分别授予可见、调用、管理。调用与管理各包含必要展示权限 | 管理员能处置违规资源，不能借管理权直接使用私人登录态。可改指令的权限按敏感配置管理 |
| 查看共享讨论 / 评论 | 参与者的阅读或评论许可 | 评论不自动触发模型、进入工具参数或被路由器当成交办 |
| 发起工作 | 参与者可交办，非访客，且通过伙伴、项目、环境、运行时与操作范围核验 | 节点管理权、伙伴所有者的个人账号、团队负责人资格均不能代替发起人授权 |
| 追问或停止 | 追问限原发起人且仍有相应权限。停止也可单独授权给工作控制者 | 只读者不能操纵执行。节点所有者可紧急停止本机进程，此动作不授予阅读权 |
| 审批 | 指定审批人有当前请求和目标操作授权，实际请求仍在等待 | 双端并发只有第一次有效，审批不得突破节点本地上限 |
| 打开来源和文件 | 分别核验来源日志、已发布文件、现场目录许可 | 获准看报告不会自动看到工具参数、文件树、密钥、审批详情 |
| 暂停、解绑、清理 | 节点所有者或受托维护人。管理员可在空间侧停用 | 断开关系不删除机器数据。删除本地资料需要机器侧独立确认 |

共享空间默认拒绝未登记的动作。对象不存在或不可见统一返回 404，已可见但无操作权返回 403，版本冲突返回 409。授权必须进入用例和提交路径，覆盖 REST、事件、历史重放、CLI 工具、搜索与回件。局部撤权按资源或主体修订号校验，避免每次修改都使全空间的工作中断。

## 4. 数据归属与持久化

一个 Core 独占一份数据库，启动参数指定数据根，数据库内登记唯一空间身份。启动时核对业务目录、受管目录和空间标识，拒绝同目录重复托管和身份不符。表内关系默认同空间，跨进程信封、缓存、文件收发和深链必须带空间标识。这样现有每条 Chat 日志、每张表都无需引入多租户分区键。

### 建议新增的持久化关系

以下是逻辑模型。按[仓储约定](../development/backend-cn.md#5-gorm-和-sqlite)在 `server/repositories/models` 注册，控制器在 `repositories/controllers`，通过 AutoMigrate 建表。新实体 ID 用 32 位无连字符 UUID，时间为 Unix 毫秒。修订号由服务端单调递增。

| 关系 | 权威字段和不变量 | 主要访问路径 |
| --- | --- | --- |
| `Space`、`SpaceAccount` | 空间固定单行，含名称、模式、所有者成员 ID、修订。账号持登录名、口令摘要和认证版本 | 单例键唯一。规范化登录名唯一。所有者由指针判定，避免两份 owner 角色 |
| `SpaceMember`、`MemberSession` | 成员含账号、昵称、基础角色、状态、授权版本。会话含成员、凭据摘要、终端类型、到期与撤销时间 | 每个账号最多一条未退出关系。凭据摘要唯一，按成员批量撤销。保留已退出作者的历史标识 |
| `SpaceInvite` | 邀请人、目标登录名、角色、摘要、期限、消费成员、撤销时间 | 摘要唯一，按状态与到期时间管理。一次消费用带状态条件的更新 |
| `ResourceGrant` | 授权对象类型和 ID、主体类型和 ID、动作集合、范围、签发者、修订、失效时间。真人与伙伴被授权使用环境是两条关系 | 对象、主体组合唯一，反向索引按主体与类型列举。撤销保留版本，重授不得复用旧版本 |
| `ConversationParticipant` | 共享讨论参与者、角色、加入点、退出时间、修订。讨论成员关系只从此处读取 | 会话和成员联合唯一，另按成员列出有效会话。历史可见范围与未读基线分别计算 |
| `NodePairing`、`ExecutionNode` | 短期申请与持久注册分离。注册含归属、环境 ID、设备凭据摘要、凭据版本、连接代次、接单策略、上限、最后联系 | 配对摘要唯一。注册按属主和状态索引。进程内只保存当前连接句柄与近期心跳 |
| `NodeRuntimeBinding` | 节点、该机配置别名 ID、Runtime ID、能力、并发、启用状态和配置修订 | 节点与配置别名 ID 唯一。同一 CLI 的两个账号对应不同配置。重连按身份更新 |
| `NodeProjectBinding` | 项目、节点、根目录引用、读写范围、代码版本提示、映射修订。实际路径只在 Runner 登记 | 项目、节点、根引用唯一。反向按节点查受影响项目。根失效阻止开工 |
| `RemoteDispatch`、`RemoteInputPermit` | 前者保存来源、执行、目标、尝试、领取者、期限、停止意图、回执水位。后者记录每次输入的许可和提交证据 | 执行与尝试唯一，未关闭记录按执行唯一。按节点及待处理状态、到期时间索引。每次领取内按宿主调用和输入 ID 去重 |
| `SpaceAudit` | 操作者类型与 ID、相关成员、对象、动作、决定、原因码、请求及执行 ID、时间 | 按对象或操作者加时间查询。只记必要标识和变更摘要，禁止存口令、配对码、原始提示和工具正文 |

授权集合较大时先分页查可读 ID，再按批次读取实体并恢复排序。按资源限制搜索、统计、未读和分页游标，不能把全空间总数返回受限视图。跨关系校验在 Repository 的短事务内逐表完成，支持 SQLite busy 整体重试。事务内不写 JSONL、不等网络、不启动进程。关键查询附索引计划及并发测试。

### 扩展已有业务事实

| 现有入口 | 建议变更 |
| --- | --- |
| [Team / Channel](../../server/repositories/models/channel.go#L71)、Waker、[Project](../../server/repositories/models/project.go#L14) | 保留 AI 成员、负责人和项目选择。伙伴增加归属、配置修订和可选默认绑定。`Project.Shared` 只表示全局项目列表，真人访问另查授权 |
| [RuntimeEnvironment](../../server/repositories/models/runtime_environment.go#L12)、[ProjectSource](../../server/repositories/models/project_source.go#L10) | 本机探测、账号和目录模型留在本机。远端引用绑定 ID，禁止把远端路径插入 Core 的本地目录索引，禁止用同名 Runtime 覆盖本机默认账号 |
| [MainConversationInput](../../server/repositories/models/main_conversation_input.go#L21) | 增加发起成员，`Options` 存已选目标和授权上限。路由结果持逻辑项目范围，远端不填本机目录。保留原有顺序、接纳回执和来源绑定 |
| 主会话消息、Chat 创建与执行创建事件 | 消息保留真人作者，AI 发言分别记伙伴和原请求者。Chat 保存访问归属，执行在权威入口保存实际发起人、目标快照及审批范围。SQLite 列表、看板和检索可从原事实重建 |
| [WorkTicket](../../server/repositories/models/work_ticket.go#L19)、工单尝试 | 增加最初请求成员及获准目标。原 `OwnerWakerID` 继续表达实际伙伴。保留 `OriginID`、直属父单、父代次、待接纳执行与当前执行的条件更新。设备重连不递增工单代次 |
| [ChatExecutionLocation](../../server/repositories/models/chat_execution_location.go#L14) | 仍只定位权威日志。远端领取表不保存第二份工作状态、时间线或可被另一调度器执行的消息正文 |

明确三种递增值。`connectionEpoch` 排除旧连接，`attempt` 区分同一执行在获准提交前的重新领取，`WorkTicket.Generation` 只由原工单接纳推进。授权快照 `grantRevision` 代表参与判断的成员、会话、伙伴、项目、节点、配置与操作许可的版本集合，保留分项以便解释拒绝原因。许可只能在原上限内缩小。

## 5. 同一讨论中隔离两名真人

### 主会话寻址

现有[唯一键](../../server/repositories/models/main_conversation.go#L41)是 `(subjectType, subjectId, scopeId)`。[仓储创建](../../server/repositories/controllers/main_conversation.go#L86)可直接把非空范围作为会话 ID，[服务寻址](../../server/services/mainconversation/subject.go#L120)对独立团队会话有专门约束。若直接把成员 ID 传入现有创建逻辑，一个成员找两个伙伴就会争用相同的会话主键。

| 入口 | 寻址与创建 | 访问规则 |
| --- | --- | --- |
| 原个人空间 | 保留原空范围、独立团队会话 ID 和既有消息 ID | 本机所有者。接入个人远端节点不会改变原主会话地址 |
| 共享空间中打开伙伴或团队 | 服务按当前成员解析私聊范围。建议 `scopeId` 用成员 ID，`id` 另生成 UUID，显式标记私聊类型并记录所有者 | 按主体和当前成员唯一查找，首次并发创建冲突后重读并核对类型和归属 |
| 新共享讨论 | 新建会话时服务端分配独立 ID，同时作为范围。关联一个原有伙伴或 AI 团队，创建参与者 | 只接受已存在、主体匹配、当前可读的会话 ID。未知、已删、类型冲突都拒绝，不按来路 ID 新建 |

复用同一个唯一索引。将现有 `ensureAddress` 拆成解析默认地址、获权读取指定地址和显式创建。私聊只能经用户选择把某些消息或成果复制到新讨论。邀请界面说明新成员可查看此讨论此前公开历史，不能顺带取得来源 Chat。首版不开放局部历史窗口。

### 默认 Chat、独立工单与人际评论

- [默认来源](../../server/repositories/models/main_conversation.go#L99)目前用 `main:default`。保留本机原值。新作用域由统一函数根据会话、伙伴、真人、项目授权范围、节点环境、运行配置和上下文隔离版本生成稳定键，如 `main:scoped:<digest>`。更换账号、工作根、授权边界或清空历史产生新来源。临时的在线状态、连接代次、令牌轮换不换来源。
- 统一修改 [默认工作替换](../../server/repositories/controllers/main_conversation_work.go)、[输入领取互斥](../../server/repositories/controllers/main_conversation_input.go#L520)、[活动查询](../../server/repositories/controllers/main_conversation_activity.go#L174)和历史清理。退役键保留原来源可追溯，独立与委派继续使用各自工单键。一个人的重置不能退役同一讨论内另一人的工作。
- 真人评论走独立写入，服务端记录作者和明确提及的成员，只产生公开消息和通知。评论不进入 Router、伙伴收件箱、记忆整理、自动摘要和下一轮模型历史。要交给 AI 时由有权成员显式引用可见片段并重新发送，片段作为引用数据。点名伙伴沿用 `memberWakerId` 的 AI 语义。混合真人发言不能拼为一次授权。
- 小林发起的工作由小林续聊或追加输入。其他人点击「基于此结果新建」只取得已发布内容和获准附件，生成自己的新工作。可授予他人停止权或审批权，两者均不允许复用小林的原生会话。[原址发言与工单回件](../architecture/chat-and-execution-cn.md#主会话与工单的职责边界)仍按原链路完成，受托伙伴只向直属父单回件。
- 隐藏来源、伙伴收件箱、Router 历史、自动总结、记忆、个人目录及模型缓存均按同一身份边界读取。共享伙伴只共享明确发布的档案、指令和版本化能力。共享讨论只自动发布安全的状态和授权范围内的公开发言。原始输出、报告和文件默认留在来源，发起人预览后选择发布正文与快照。发布时再次核验受众和内容引用，来源跳转另行鉴权。

### 已读、未读与通知

[固定阅读身份](../../server/constants/reading_intent.go#L5)只用于原个人空间。复用 [ChatReadCursor 的联合主键](../../server/repositories/models/chat_reading.go#L30)，成员模式将实际 `readerId` 贯穿 Chat 与主会话游标、阅读修复、运行查看、工作看板、工作区提醒、事件投递与通知跳转。同一成员两个客户端取单调最大游标。通知点击后再次校验当前空间、登录成员和来源。

[初始化过程](../../server/repositories/controllers/main_conversation_reading.go#L15)改成按成员和可见会话建立基线，加入事务中保存当时最后一条可见消息的位置。可翻阅旧历史，旧历史不产生新未读。现有[公开回复查询](../../server/repositories/controllers/main_conversation_reading.go#L101)对助手发言做了限制。为真人消息和评论补窄索引，按原顺序合并两类可读位置，过滤本人消息、内部派工标记和不可见记录。不要强制真人消息走仅覆盖助手的部分索引。撤权后立即移出汇总，重建投影按当前权限重算。

## 6. 接口与选机

### 分开注册三类入口

[现有根路由](../../server/apis/root.go#L42)把 `LocalTokenAuth` 放在桌面接口组，同时独立挂载 Agent 和 Web 会话入口。保留个人服务的认证方式。成员服务按已完成鉴权的 Operator 白名单装配，不能在整个桌面组上替换一个中间件就对外开放。设备服务独立认证、限流和协议版本协商。

| 入口 | 首版接口增量 | 行为 |
| --- | --- | --- |
| 空间识别与会话 | `GET /api/space`、`POST /api/session`、`DELETE /api/session`、`POST /api/invitations/accept` | 未登录只给连接确认所需的空间标识、名称、认证方式与协议兼容性。邀请凭据放在请求体，避免出现在访问日志 |
| 成员管理 | `/me`、`/members`、`/invitations`、`/ownership-transfer`、`/grants` | 从此行到展示与事件均相对 `/api/v1`。写操作携带期望修订，响应只给当前操作者可见字段和动作 |
| 电脑管理 | `/nodes`、`/node-pairings`、`/nodes/:id/runtime-bindings`、`/nodes/:id/project-bindings`、`/execution-targets` | 生成与确认配对、暂停接单、恢复、撤销、更新映射及授权。可选位置按伙伴、项目、来源和当前人计算 |
| 共享讨论 | `/main-conversations/:subjectType/:subjectId/discussions`，讨论下的 `participants` 和 `comments` | 显式创建、加人、移除、评论，评论使用独立幂等键。聊天、工作、已读继续复用原接口 |
| 发送与控制 | [主会话发送](../../server/apis/main_conversations/send.go#L20)、`POST /chats`、`/chats/:chatId/messages`、[首发和执行取消](../../server/apis/chats/cancel_chat_execution.go#L29)、现有审批入口 | 增加可选目标引用，返回实际位置和排队原因。保留原有成功、失败、已接纳待确认的区别 |
| 展示与事件 | `/work-board`、工作详情、`/events`、已发布成果下载 | 列表支持真人、伙伴、节点筛选。重放、订阅和下载各自检查权限。节点状态在现有 UI 事件通道发布 |
| 设备端 | `POST /node/pairings/exchange`、`WSS /node/connect`，受限的分块文件通道 | 限指定连接、执行、文件和方向。设备凭据不能调用成员 REST，用户会话不能代替设备接单 |

接口仍由 ginx 的路径、请求和响应声明生成。枚举沿用 toolx，修改协议时运行 `pnpm api:generate` 和 `pnpm api:check`，前端使用生成客户端。节点的内部双向协议单独定义类型、兼容范围、固定样例和收发测试，禁止远端任意调用 Core 方法。

### 一次明确派工的示例

向 `POST /api/v1/main-conversations/team/{teamId}/messages?conversationId={discussionId}` 发送以下请求。前三个 ID 指本次提交、被点名的伙伴和项目。客户端只给出选择和看见的版本。

```json
{
  "submissionId": "test-payment-on-linux",
  "content": "验证支付服务本次提交，给出失败用例。",
  "memberWakerId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "startWork": true,
  "projectId": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "target": {
    "nodeId": "cccccccccccccccccccccccccccccccc",
    "runtimeBindingId": "dddddddddddddddddddddddddddddddd",
    "projectBindingId": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    "bindingRevision": 7,
    "mappingRevision": 12,
    "waitIfUnavailable": true
  }
}
```

Core 从登录上下文获取小林，从路由确定讨论，从绑定查出受控环境、CLI 配置和根引用。冻结不可扩大的操作集合、受众、版本和回件地址。请求内含绝对路径、本机账号、其他节点的配置或冲突的工作区选项时拒绝。默认私聊没有项目时可选择节点上独立的受管工作区，按成员和来源创建。

### 服务端处理顺序

1. **先检查访问，再恢复提交。** [主会话提交](../../server/apis/main_conversations/assignment.go#L30)、[公开消息 ID](../../server/services/mainconversation/messages.go#L35)、[首发 Chat ID](../../server/services/execution/intent.go#L156)和取消必须采纳同一身份规则。成员模式在入口将成员、入口、主体或来源、原提交键规范化为内部键，仅转换一次。普通本机入口保留旧算法。相同键同正文返回原回执，改变显式目标、附件、等待选择或正文就冲突。重放不重新解析默认机器。权限已收回时不泄露旧回执。
2. **只对新提交选择目标。** 先从获准伙伴及项目过滤环境，再算可用运行时。续办锁定原来源。本次选择优先于伙伴默认位置，无默认且只有一个合格位置可自动选。多个位置要求选择。目标配置失效返回冲突并请求重选。指定机器离线或忙时，只有支持持久等待的入口且用户同意才接纳排队。普通 Chat 保留草稿，返回明确不可用原因。
3. **在路由前约束范围。** [主会话输入](../../server/global/main_conversation_input.go#L87)保存请求者和允许的目标，[派工](../../server/global/main_conversation_dispatch.go#L201)只能在这个范围内分配来源。显式项目和点名沿原确定性入口。需要模型路由的请求也必须有获准的运行位置，只向 Router 提供可选逻辑项目。位置不明确时先让用户选择。不得借共享 Core 的默认 CLI 或按模型返回的路径执行。
4. **冻结与复查。** 排队时保存快照，领取时按实时资格、目录修订、绑定和容量复查，实际提交前再次核验。已缩权、绑定变化或审批失效时停止该输入并反馈给原发起人。伙伴委派继承最初请求者和原上限，重新验证受托伙伴。首版只允许同一目标内的既有委派，跨节点子单暂不开放。
5. **接纳后确认。** 主会话保留 `message / executionId / queuedInput` 语义，追加脱敏的绑定摘要和等待原因。排队中只能取消后另发。客户端用服务端回执校正临时消息，响应丢失只用原提交键查证。首发取消先到时，按同一成员化身份保留原有阻止提交的能力。

## 7. 在现有执行链上接入 Runner

**拆分点选在实际准备运行环境之前。** Core 保留输入队列、工单、Thread 与 Turn 生命周期、规范事件转换、ConversationStore、审批和工作看板。Runner 负责真实目录、账号租用、资源落地、CLI 进程及原生会话。两端各自持有的连接不同，Core 持有远端代理，Runner 独占实际 CLI 客户端。

| 代码位置 | 必须处理的本机假设 | 远端分支 |
| --- | --- | --- |
| [Start](../../server/services/execution/intent.go#L277)、[隐藏来源创建](../../server/services/execution/main_conversation_source.go#L147)、[startMessage](../../server/services/execution/work.go#L327) | 可能在连接前就已生成本机目录或查本机环境 | 查重后、物化范围前解析执行目标。远端 Chat 保存逻辑引用。禁止对远端路径调用 Core 的 `filepath.Abs`、创建目录或发起 Git 操作 |
| [准备本轮](../../server/services/execution/native_turn.go#L391) | `prepareAgent`、资源选择、账号解析和文件准备早于 `threads.Prepare` | 把本机准备和目标端准备分开。Core 生成受限能力描述和输入文件清单。Runner 在获准配置下准备，返回实际加载版本、会话能力和不含密钥的凭据身份版本 |
| [冻结设置](../../server/internal/agent/thread_lifecycle.go#L908)、[原生身份与结果键](../../server/internal/agent/conversation_store.go#L247) | 两台机器可有相同路径、Provider、账号别名和原生 session ID | 远端冻结逻辑目录身份。线程复用、历史、原生会话与结果键、交接兼容检查都加入同一执行范围。空范围保留本机原编码和摘要 |
| [ProviderRuntime.Open](../../server/internal/agent/provider_runtime.go#L331)、[本机资源租用](../../server/internal/agent/provider_runtime.go#L468) | 仅替换 `NewClient` 时本机账号和资源可能已经取得 | 在本机资源取得前选择远端实现。代理实现 [ProviderClient](../../server/internal/agent/provider_runtime.go#L212) 与 [AgentClient](../../server/internal/agent/agent_client.go#L33)，Runner 复用本机 ProviderRuntime 与 acp-go。仅传明确类型的请求和回调 |
| [工具授权](../../server/services/execution/agent.go#L412) | Bot CLI 上下文文件和本机 MCP 地址不能跨机器使用 | Runner 建立仅本进程可用的本地代理，经设备连接将获准操作回送 Core。Core 按每轮的工具能力和当前权限核验。凭证和本机上下文文件不出原机 |
| [持久输入队列](../../server/services/mainconversation/input_queue.go#L404) | 把节点不可用当作原生恢复失败会消耗重试次数或堵塞其他来源 | 增加等待目标原因和唤醒索引。保持同一来源 FIFO，连接、容量或授权变化时按原队列重新领取，挂起后再查一次状态避免丢失唤醒 |

远端连接的稳定身份至少含空间、成员、会话来源、节点、环境及其隔离版本、运行配置、账号主体版本、项目根和资源声明。真实登录只在 Runner 本地解析。发送、续聊、steering、恢复和分叉都不增加账号状态、额度或模型目录探测。能力列表来自注册时已有快照和显式刷新。首版建议先验证 Codex 与 Claude Code，逐项声明恢复、分叉、追加、取消、审批能力。未验证或版本不支持的动作直接不可用，不静默切换到另一种运行时。

### 保留三种接纳时机

[三种入口](../../server/constants/execution_admission.go#L6)都会先完成 [Prepare 和绑定](../../server/services/execution/native_turn.go#L437)。连接建立、节点领取和工具加载完成都不代表模型已收到输入。

| 入口 | 可先持久化的内容 | 远端真实提交前 |
| --- | --- | --- |
| `CommitOnRuntimeAccept` | 普通 Chat 只允许技术预留和取消意图 | 实际适配器预留成功后，经原接纳门写入首批事实。此前失败不能留下虚假已发送消息 |
| `CommitAtQueuedNativeGate` | 主会话已接纳的消息和 `MainConversationInput`，等待期间尚无来源执行事实 | 在原提交门置 `CommitStarted` 并按原批次记录执行和输入，再确认队列。已进入门但缺回执时先对账 |
| `CommitBeforeDispatch` | 完成 Prepare 后按原入口提前记录待派发工作 | 原生门只补应有的实际输入和绑定，不能再创建一次执行。后续失败走原执行结算 |

```mermaid
sequenceDiagram
    participant C as Core 执行服务
    participant J as Core 权威日志
    participant R as Runner
    participant P as 本机 CLI 适配器
    C->>R: 提供已选目标的准备请求
    R->>C: 领取并确认本机限制
    C->>R: 授权准备，打开受限连接
    R->>P: 准备会话并调用 ReservePrompt
    P-->>R: 返回本机可调用的 run
    R-->>C: 返回会话与远端预留句柄
    C->>R: 触发这份预留的 run
    R->>P: 调用 run
    P->>R: BeforeSubmit 回调，确定 inputId
    R->>C: 请求授权本次输入
    C->>J: 复用原接纳门，提交必要事实与绑定
    J-->>C: 持久回执
    C->>C: 最终授权并记录本次提交许可
    C-->>R: 允许指定输入提交一次
    R->>R: 持久记录即将提交
    R->>P: 释放预留的原始输入
    P-->>R: 启动、内容、审批请求、终态
    R-->>C: 带序号的原生回调与回执
    C->>J: 按现有语义写检查点及唯一终态
    C-->>R: 确认已持久处理的连续序号
```

[ReservePrompt](../../server/internal/agent/agent_client.go#L1329) 返回的闭包留在 Runner。代理持有远端句柄，执行闭包触发 [BeforeSubmit](../../server/internal/agent/agent_client.go#L520) 后发起反向请求。Core 核对会话和宿主调用，首次绑定适配器给出的非空 `inputId`，同次回调重试必须一致。提供方的 `nativeInputId` 可以为空。复用 [Turn.recordInput 和最终授权](../../server/internal/agent/turn_lifecycle.go#L398)以及 [TurnPorts](../../server/services/execution/native_turn.go#L758)。提交许可绑定设备代次、执行尝试、输入、授权版本及期限。Runner 在本地持久化一次性消费记录，再打开原提交门。无许可时不得向 CLI 交付正文。接纳入日志后若最终授权失败，保留事实并按原失败路径结算。

## 8. 节点协议、恢复与停止

### 配对和连接

1. 有资格的成员在空间侧创建短期单次配对申请，选择个人或空间归属。Runner 只接受用户确认过的服务地址与证书，输入配对码并提交设备名称、系统、协议版本和安装标识。两端显示同一个确认标识和归属。未完成确认前不能领取或查看任务。
2. 机器所有者在本机选择专用账户或容器、可开放的项目根、CLI 配置和最大并发。空间侧确认后原子消费申请，签发仅该节点可用的设备凭据，存入系统安全存储或服务账号独占的凭据文件。交换响应丢失时撤销未确认注册并重新配对，不能重复领出同一秘密。
3. Runner 出站连接，登记稳定的 `nodeId + environmentId` 和多条运行配置。每次接管连接由 Core 原子递增 `connectionEpoch`，关闭旧连接。新连接先提交持有的执行、正在停止的进程、未确认回执和本机策略修订，双方完成对账后才恢复接单。复制注册目录产生冲突时暂停派工，要求机器侧核验。
4. 区分「在线、失联」和「接单、暂停、已撤销」。可先用 15 秒心跳、45 秒无联系判失联、60 秒执行租约做故障演练，再按实测调参。Runner 用单调时钟保守计算剩余期限。心跳不等于续租，续租必须逐执行通过权限核验。暂停接单允许在途工作收尾，撤销则停止续租并主动取消。

### 协议消息与持久边界

公共信封带协议、消息类型、请求 ID、空间、节点、连接代次。执行消息还带 `executionId、attempt`。准备和会话消息使用已有的会话或预留句柄。输入预留带 `hostInvocationId`，自 `beforeSubmit` 起绑定 `inputId`，追加输入也按其实际接纳点处理。响应匹配请求 ID，回调按执行尝试单调编号。设备通道只允许已协商的消息类型。

| 消息 | 发送方 | 收件方必须做的事 |
| --- | --- | --- |
| `hello / inventory / heartbeat` | Runner | 校验注册和版本，核对在手执行。能力变动生成新修订，不能改变既有工作绑定 |
| `offer / claim / prepare` | 双向 | 首次通知仅给目标和容量所需信息。Core 条件领取后才提供获准内容，Runner 校验本机许可、占用目录与并发槽，返回准备结果 |
| `session.* / reserve / run / beforeSubmit / permit` | 双向 | 分别代理建会话、恢复、分叉、预留、调用和实际提交门。许可决定按输入持久去重，超时不得默认放行 |
| `started / event / outcome / ack` | Runner 回报，Core 确认 | 顺序校验、补缺、规范化。完成、取消、用量及工单回件均沿原权威写入路径去重 |
| `approval / decision / toolCall / toolResult` | 双向 | 绑定本轮、操作摘要、审批人或工具能力、请求 ID、期限。结果不明的有副作用调用只查证，不以网络重试为由再执行 |
| `renew / cancel / stopped / reconcile` | 双向 | 定位到指定尝试和进程。停止回执与真实终态同时到达时交给原执行结算，迟到的控制命令不能命中后继回合 |

服务层通过以下操作控制领取与交付，分别为 `Prepare`、`Claim`、`AuthorizeInput`、`RecordReceipt`、`RequestCancel`、`Reconcile`。Repository 的一次领取事务重读当前成员、绑定、授权和有效领取，核验伙伴并发、节点和配置上限、来源执行互斥及可写根冲突，再按预期版本更新一条领取。只有更新一行的请求获胜。不同项目映射到同一真实检出时，Runner 另按规范化后的实际根互斥。写任务默认独占，除非两者使用隔离工作副本。对账未完成的写任务继续占用对应根。

Core 和 Runner 按 `(executionId, attempt, hostInvocationId, inputId)` 记录许可与消费，允许一次执行有多个合法输入。Core 在发许可前落盘许可决定，Runner 在放行前落盘已消费标记。提交窗口中断时，两端有任一证据表明可能放行，都不能仅凭超时重新提交。普通进度在内存合并，重要回调和未确认结果在 Runner 的受限目录中有界暂存。Core 以原日志的持久检查点及原生结果身份为准推进连续确认序号。提交落盘而水位未更新时从检查点恢复、去重再确认。内存渲染成功不能用作删除依据。缓冲达到上限先施加背压，仍无法安全保存时停止执行并报告待确认。

重连后，**新动作需要有效租约**。历史结果可以在租约到期后核销，须由同一节点经有效新连接提交证据，核对原尝试、已发许可、来源、原生输入和工单代次。只有尚未结算且没有后继覆盖的执行可以补记结果。补记不会恢复工具权限，已结算或已被覆盖的结果只记审计。已撤销设备凭据不能重新连接。无法可靠查证时显示待确认。

Core 重启后不能沿用旧进程的回调闭包。按已接纳的 Chat、执行和原生输入重建结果接收器，先查 [ConversationStore 的原生结果与输入](../../server/internal/agent/conversation_store.go#L33)，再索取未确认事件。能够验证原会话和进程归属时才恢复控制。只能查最终结果时允许等候、撤销续租、核销终态，暂停追加输入和依赖旧进程的审批。不要为恢复显示进度而再调用一次 `run`。

### 故障判定

| 故障点 | 恢复依据 | 允许行为 |
| --- | --- | --- |
| 已进入主会话队列，尚无领取 | 现有输入状态和冻结目标 | 目标恢复后唤醒对应队首。用户可撤销，不能自动改选 |
| 已领取，尚未发出任何提交许可 | 原领取已失效、旧连接被隔离、无放行证据、确认旧资源已释放 | 对有持久输入的入口按原身份重新准备，递增尝试。普通聊天未接纳时等待客户端用同一键重试 |
| `CommitStarted`、日志写入或许可发送之间宕机 | 依次查原公开消息、输入、来源日志、绑定、许可和节点回执 | 补已存在事实的投影。已入日志且确认未放行时按入口结算或恢复原预留。缺证据停在待确认 |
| CLI 已收到输入，连接丢失 | Runner 进程、原生结果和回调水位 | 不在其他节点重跑。租约到期关闭工具、停止进程组或隔离容器，恢复通信后报告实际结果 |
| Core 重启，Runner 仍在运行 | 冻结的远端身份、有效租约和持有清单 | 在[本机中断结算](../../server/services/chat/reading.go#L204)之前分流，沿用[延迟结算](../../server/services/chat/recovery.go#L331)保护当前执行和审批，其他会话照常启动 |
| 停止和完成同时发生 | 先确立的权威终态与原生证据 | 自然完成先发生时保留完成。停止请求仅显示「正在停止」，不因收到网络响应就写已取消 |
| 节点遗失或重装且无证据 | 原尝试、租约、审计和人工核查 | 撤销注册，停发新许可，保留未知记录。负责人核实现场后附原因关闭待核查项，不伪造成功或取消。新工作需用户另行明确发起 |

[现有停止逻辑](../../server/services/execution/lifecycle.go#L419)还依赖本机活跃句柄。远端需要先持久化停止意图，再通知当前连接，断线则在重连时优先送达。停止、撤权和最终许可使用同一条件更新边界。审批结果按待处理请求原子消费，节点执行前再次检查本机许可。客户端注销只撤登录会话，停用成员则撤销其执行授权。撤权不能收回已下载的数据或已发生的外部操作。

## 9. 文件、工具和运行环境的边界

| 对象 | 首版处理 |
| --- | --- |
| 项目代码 | 用户先在两台机器分别准备检出并登记，映射到同一个项目。运行时记录实际提交和工作副本状态，无法确认则显示未知。要求指定提交的任务在不匹配或无法验证时拒绝开工，不擅自重置用户目录 |
| 临时文件 | [上传入口](../../server/apis/uploads/router.go#L26)和[上传存储](../../server/internal/uploads/store.go#L214)将临时文件绑定空间、成员、会话、草稿和期限。正式接纳转为原工作引用。Runner 按获准清单拉取，核对长度、类型和摘要后写入该工作隔离目录 |
| 结果文件 | Runner 只能上送已选的普通文件。校验真实根、符号链接、大小、数量和内容摘要。Core 保存不可变快照和访问关系。发布到讨论只增加明确授予的快照，下载时重新鉴权。过期清理跳过在途、工单依赖与已发布引用 |
| 账号和资源 | 账号密钥、CLI 配置目录、系统环境变量只在目标机。分发技能需明确可分发、绑定版本和摘要。敏感参数在所属服务端解析，原始凭证不进日志与客户端 |
| 运行策略 | Core 与 Runner 均执行[现有能力检查](../../server/services/execution/config_validation.go#L179)。当前 `allowedConnectorIDs != nil` 即拒绝，包括显式空名单，只有 Codex 支持这里要求的只读工作区。机器侧无法隔离继承的 MCP 或强制所需限制时，拒绝该绑定 |
| 本机特权 | 本机文件浏览、[交互终端](../../server/apis/terminals/start_terminal.go)、桌面文件编辑、浏览器控制和本机账号维护保持本机约束。远端界面不得调用这些入口去操作当前客户端电脑 |

**真正的隔离要落在运行机器。** 普通路径检查约束文件服务，无法单独限制有命令能力的 CLI。个人注册默认仅本人可用。多人执行要求机器所有者准备专用系统身份或容器，限制挂载、凭据、网络、进程及可写范围。不同成员或互不信任的任务须有隔离的会话目录、缓存、临时目录和工作副本。无法提供隔离的环境不开放多人执行。节点管理员能接触本机运行数据，空间服务管理员可能接触服务端存储，产品角色权限不能替代主机信任。配对和共享前明确显示这一点。

个人空间的 IM、集成、自动任务、工作流、知识和资源目录沿用原能力。共享服务先只装配通过成员与对象鉴权的能力，未经改造的外部触发器、管理工具和本地资源接口同时在 HTTP、后台调度及工具注册处禁用。后续启用时需明确服务身份、责任成员、可用目标和停用后的处置。

## 10. 桌面、Web 和 React 工作台

### 空间切换的完整生命周期

桌面主进程保存连接档案，包含服务 Origin、预期空间 ID、成员 ID、显示名、凭据引用和进程归属。首次连接先确认服务器及空间，地址变化后重新验证。空间身份相同但服务地址变化也不能直接转交凭据。Web 只服务当前同源空间，切换到另一个已知空间时整页跳转并独立登录。

1. 选择「研发」后，先验证目标服务和会话。验证失败保留原工作台。切换涉及尚未保存的编辑时沿用保存或放弃流程。已有任务继续运行，未获确认的提交只留在原空间对账。
2. 停止旧空间的新提交，递增客户端连接代次，取消旧查询和上传，关闭旧订阅、预览、终端、文件监视和通知操作。丢弃迟到的响应与事件。按服务、空间和成员隔离草稿、附件暂存、页签、最近位置和重试记录。语言和主题继续共享本机偏好。
3. [现有请求拦截器](../../packages/frontend/src/shared/api/runtime.ts#L19)会把已知旧地址重写到当前 Core。将这种更新限制在同一连接档案、同一登录身份内的本机进程重启。请求创建时即绑定不可变的连接代次，切换后的旧请求在发出前失败。禁止将旧请求补上新凭据或交给新地址。
4. 首版建议重新加载本地打包的 Renderer，重新创建 [QueryClient](../../packages/frontend/src/app/workspace-query-client.ts)、路由、模块缓存和[全局订阅](../../packages/frontend/src/shared/api/global-events.ts)。主进程同样校验发起窗口和连接代次，阻断先前文档留下的异步操作。注销时清理该账号受限缓存。
5. 从 `/me` 读获准能力和首页，按新身份重取快照。[启动准入](../../packages/frontend/src/app/welcome/startup-gate.tsx)只在本机检查本机智能体配置。远程成员电脑没有安装 CLI 也能查看、派工和审批。仅活动空间接收实时通知，切回时按服务端未读与待处理快照补齐。

### 宿主连接和事件

| 位置 | 具体改法 |
| --- | --- |
| [桌面监督器](../../desktop/electron/main/core-supervisor.ts#L8)、[本地页面协议](../../desktop/electron/main/renderer-protocol.ts#L40) | 保留本机 HTTP 回环白名单。用独立连接档案管理共享服务。在 `bot://app` 下为远端业务请求保留受限代理路径，主进程只接受绑定当前档案的路径、方法和受信请求源，剥离外来认证头、禁止跨域跳转、按目标添加会话。页面仍加载本地打包资源，不向任意站点开放 CSP 或桌面桥 |
| [桌面事件](../../desktop/electron/main/core-events.ts)、[跨端事件客户端](../../packages/platform-contracts/src/core-event-client.ts#L183) | 当前只接受本机回环。新增经验证的远端 HTTPS → WSS 分支，由主进程创建目标连接。保留一个活动空间一条 UI 事件连接，窗口隐藏不新建。设备控制通道由 Runner 独立持有 |
| [浏览器会话](../../web/src/platform/session.ts#L14) | 仅本机模式在 401 后自动创建会话。成员模式登录后再建同源事件连接，401 回登录，403 清除已收回资源并重取可见集合 |
| [事件会话](../../server/apis/events/stream.go#L76)、[资源校验与状态源](../../server/apis/events/sources.go#L14)、[主会话校验](../../server/apis/events/main_conversations.go#L12) | 把已验证成员带入连接、订阅、初始快照、历史补发和最终写出。按具体会话 ID 校验，不能只验证伙伴或团队存在。全局工作看板、头像、资源变更与数量也要裁剪。权限版本变化时丢弃旧待发送帧，撤除订阅并触发重取 |

### 产品入口和关键操作

- [侧栏](../../packages/frontend/src/app/layout/app-module-rail.tsx)与[工作台外壳](../../packages/frontend/src/app/layout/app-shell.tsx)顶部放空间切换器。只有个人空间时保持现有布局。入口明确区分「连接空间」和「让这台电脑执行任务」。
- [设置导航](../../packages/frontend/src/modules/settings/settings-navigation.ts)新增「成员」「电脑」。成员页处理邀请、角色、退出及所有权转移。电脑页展示归属、在线、接单、运行数和可用 CLI。详情提供项目映射、使用人、伙伴许可、暂停和解绑。解绑前列出受影响工作。物理机多注册可按名称辅助分组，控制动作精确指向一次注册。
- 伙伴详情设置默认位置。输入区显示「支付服务 · Linux-01 · Codex」，切换项目重新计算位置，引用已有工作锁定实际目标。离线时在支持排队的入口提供「等待这台电脑」与「重新选择」。讨论区分别提供「评论」和「交给伙伴」。邀请及发布时展示受众。
- [聊天页](../../packages/frontend/src/modules/chat/pages/chat-page.tsx#L1554)、[首发状态](../../packages/frontend/src/modules/chat/model/first-chat-submission.ts)、[主会话提交](../../packages/frontend/src/modules/chat/model/main-conversation-submission.ts)及[创建请求幂等](../../packages/frontend/src/shared/lib/create-request-idempotency.ts)同时冻结当前人、连接档案和选定目标。临时消息用原提交关联服务端 ID，切空间不迁移未确认操作。
- 工作看板按发起成员、伙伴和机器过滤。执行详情分开展示「等待机器」「运行中」「等待审批」「连接中断，结果待确认」「等待停止确认」和原有终态。从待审批项进入时校验[原审批请求](../../server/apis/chats/resolve_approval.go#L29)，切换空间后回来的过期按钮不能提交。无来源权限时只展示获准的公开正文和成果。

## 11. 交付拆分与升级

### 同一版本的开发顺序

分支内按以下依赖切分。第一条联调链就使用真实成员身份、共享讨论和一个模拟远端，最后在同一发布开关下验收个人多机与成员协作。

| 工作包 | 主要目录与产出 | 依赖和合入条件 |
| --- | --- | --- |
| A. 空间和身份 | `cmd/bot-core`、`global`、`apis/middleware`、`repositories`，新增 `services/space`。落地服务模式、初始化、会话、授权与默认拒绝 | 旧个人运行方式可回归。共享实例未登录时不能访问任何业务数据 |
| B. 讨论与访问 | `services/mainconversation`、`services/chat`、`apis/events`、看板、上传。实现真人作者、默认范围、参与者、已读、回件发布与成员化幂等 | 依赖 A。两人同伙伴、同一提交键、同一讨论下能独立操作。撤权覆盖订阅与重放 |
| C. 设备注册与运输 | 新增 `cmd/bot-runner`、`internal/nodeprotocol`、`services/nodes`。注册、双向确认、能力、领取、租约、回执和本机隔离 | 依赖 A，可与 B 并行。模拟双节点验证连接接管、竞争领取和停止 |
| D. 业务执行 | `services/execution`、`internal/agent`、`global/main_conversation_*`、Chat 恢复。增加明确目标、远端适配、审批、文件、提交门与断点对账 | 依赖 B、C。三类入口各自通过故障注入，个人本机链不多一次诊断调用 |
| E. 工作台与宿主 | `packages/platform-contracts`、`packages/frontend`、`desktop/electron`、`web`。接口生成、空间切换、成员、电脑、讨论、看板与通知 | A 定义契约后可并行，接入 B 至 D 后完成双端联调与撤权测试 |
| F. 发布 | 服务与 Runner 打包、配置说明、版本协商、升级恢复演练、实机矩阵 | A 至 E 都通过后一起发布。正式实现时同步架构、用户指南与部署文档 |

### 升级、回退和诊断

1. 升级前一致性备份业务数据库、权威日志、受管资料和必要配置。对现有个人数据首次启动只补空间身份与本机所有者，保留原有 `LocalReaderID`、主会话 ID、原生绑定和历史提交。旧日志缺少成员或目标字段时仅个人模式可推断为本机。共享模式遇到归属不明的数据拒绝访问。
2. 不原地把个人目录公开为共享空间。新建空间独立初始化。个人多机和成员服务均需显式开启。协议版本不兼容时拒绝新领取，保留已有回执供兼容版本对账。
3. 回退先暂停接单、停止新写入、结清在途工作并导出未对账清单。可单独关闭远端入口，保留原状态只读核查。旧版本不得打开共享数据或把远端工作解释为本机执行。必须回到旧版本时使用升级前一致备份，并保留升级后新增记录。恢复不自动补发旧任务。
4. 用 `spaceId、memberId、conversationId、submissionId、ticketId、executionId、attempt、nodeId` 串联一次派工。内部面板关注等待时长、失联节点、许可已发未确认、回执积压、待对账数量、停止耗时和撤权丢帧数。指标按类型聚合，避免把用户、工作和目录放进公开指标标签。诊断先看原提交和接纳回执，再看节点持有清单与权威日志，最后核对工单代次和原址发布。

## 联合验收

建议准备小林、小周两个真实成员账号，个人 Core 一套，研发常驻 Core 一套，独立的 Linux-01 和 Mac-02 两台执行机。研发空间至少有一个 AI 团队、两个伙伴、同一项目两份检出和一条共享讨论。用权限调整模拟管理员和访客，无需额外创建一套演示数据。

| 用例 | 操作 | 通过标准 |
| --- | --- | --- |
| 老用户与个人多机 | 升级带历史的个人库，先本机续聊，再配对远端，最后切回原 Chat | 历史、已读、原生续接均保持。远端工作没有在本机创建同名目录或使用本机账号 |
| 两个空间 | A 空间有未完成上传、请求重试和事件重连时切到 B，再切回 A | B 没收到 A 的请求、缓存、通知或附件。A 的任务继续，未确认的提交只在 A 对账 |
| 成员与邀请 | 两端并发领取邀请，修改角色，停用、重入，尝试移除最后所有者 | 只产生一个有效成员。旧会话失效，重入不继承旧私聊。始终存在可管理的所有者 |
| 多人私聊与讨论 | 两人各找同一伙伴，再用相同提交键在同一讨论发言。小周先评论、再明确交办 | 私聊、阅读、工作 Chat、项目副本、记忆和 CLI 会话各自隔离。评论零次调用，正式交办每人一次 |
| 双机授权 | 小林仅有 Linux-01，小周仅有 Mac-02。尝试借用对方伙伴、来源、目录和账号，再分别派工 | 越权操作均拒绝，两条合法工作各自到达正确机器。界面可查实际操作者、代码版本和成果归属 |
| 明确换机 | 授予小林两台机器的使用权。原机失联时选择在另一台电脑继续，恢复连接并确认旧执行结束后再交接 | 未确认结束前不在新机启动。确认后核对目标目录与版本，仅用获准的上下文新建工作。旧执行和原生会话保留在原机 |
| 交办与回件 | 覆盖直接点名、主会话路由、独立派工、同机伙伴委派、来源续聊、引用报告另开工作 | 按[主会话协作链路](../architecture/chat-and-execution-cn.md#主会话协作链路验收)逐次核对接纳、授权、直属父单、时间线、真实作者、一次回件和来源跳转 |
| 审批、停止与撤权 | 两端同时审批、首发前停止、运行中断网停止、完成与停止竞争、成员被移除 | 单次审批，只停止目标执行。未确认前不展示已取消。撤权后无法再领、续租、收事件或下载原文件 |
| 连接与容量 | 节点重连，旧连接发迟到消息，两人争用同一可写根，节点暂停、恢复、解绑 | 旧连接不能领新工作。写入无重叠，其他来源可推进。维护允许在途任务结束，解绑不删除现场 |
| 崩溃窗口 | 分别在领取后、权威写入后、放行前后、结果已写未确认、工单回件时重启 Core 或 Runner | 可证实未放行才可再准备。可能已执行时零次自动重投。合法回执重放不重复计量、发布、外发或结算 |
| 运行环境 | 对每个承诺支持的 CLI 验证发送、续聊、追加、恢复、分叉、审批、停止和目录限制 | 无新增前置诊断，能力不足时给明确提示。错版本、错映射、越界文件、未授权工具和终端请求均被拒绝 |

### 实现时的定向验证入口

后端先保留以下现有回归，再增加假 Runner 和断点注入测试。下面是从仓库根目录执行的建议，并非本设计稿已经取得的测试结果。

```sh
cd server
go test ./internal/agent ./services/execution \
  -run 'Test(ThreadTurnGateRejectsBeforeNativePrompt|ThreadTurnResumesAfterUnconfirmedNativeSubmission|StopFirstChatBeforeSendReservesExecution|CreateChatReplaysSameFirstRequestAndRejectsChangedContent|NativeTeamFirstSendRejectsRevokedAdmissionBeforeProviderInput|NativeProductSteeringUsesExactExecutionAndReplays|NativeProductCodexCompletesStreamsCancelsAndRestarts|NativeProductForkUnknownResponseOnlyReconciles)$'
go test ./apis/main_conversations ./services/chat \
  -run 'Test(DefaultMainCanQueueContinuationBeforeWorkerAdmission|MainConversationWorkerResultSurvivesRestart|WorkTicketRecoveryPublicationDoesNotBlockCoreStartup|DeferredRecoveryLeavesSuccessorRunning)$'
```

- 新增仓储与事件用例从 [main_conversation_input_test.go](../../server/repositories/controllers/main_conversation_input_test.go)、[main_conversation_reading_test.go](../../server/repositories/controllers/main_conversation_reading_test.go)和 [stream_test.go](../../server/apis/events/stream_test.go)扩展，覆盖领取竞争、游标重建、撤权时已排队帧、断线后的受限重放。
- 前端覆盖 [runtime.test.ts](../../packages/frontend/src/shared/api/runtime.test.ts)、[global-events.test.ts](../../packages/frontend/src/shared/api/global-events.test.ts)、[workspace-query-client.test.ts](../../packages/frontend/src/app/workspace-query-client.test.ts)、[chat-page.integration.test.tsx](../../packages/frontend/src/modules/chat/pages/chat-page.integration.test.tsx)及 [Web 会话](../../web/src/platform/session.test.ts)。桌面补充 [Core 事件](../../desktop/electron/tests/core-events.test.mjs)、[页面协议](../../desktop/electron/tests/renderer-protocol.test.mjs)、[通知](../../desktop/electron/tests/workspace-attention.test.mjs)与[桥接](../../desktop/electron/tests/bridge.test.mjs)的跨空间拒绝用例。
- 实机验收需记录每个入口的可观察证据，包括目标机真实 CLI 调用次数、接纳和回件 ID、控制命令归属、重连水位以及对方实际可见内容。模拟测试不能代替真实网络、系统账户隔离、CLI 和桌面体验验证。

[ob-space]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/docs/architecture/servers.md#L2486-L2490
[ob-switch]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/src/renderer/src/features/servers/WorkspaceServerRail.tsx#L14-L48
[nu-host]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/README.md#L103-L112
[ob-access]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/src/main/agent-access-store.ts#L36-L51
[mu-visible]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/handler/agent_access.go#L19-L51
[mu-invoke]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/agentinvoke/decision.go#L14-L90
[ob-requester]: https://github.com/openbot-hub/openbot/blob/2ff217c04c9bd204c5268d86f6015e9890f626da/src/backend/agent/openbot-tool-router.ts#L4368-L4391
[mu-actor]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/middleware/task_run.go#L14-L32
[nu-pair]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/backend/src/lib/agent/devices/join-tokens.ts#L74-L120
[nu-holder]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/backend/src/lib/agent/devices/local-runtime/holder.ts#L126-L164
[mu-register]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/handler/daemon.go#L817-L880
[mu-profile]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/pkg/db/queries/runtime.sql#L127-L215
[nu-fifo]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/backend/src/routes/agent/claim-or-enqueue.ts#L16-L57
[mu-claim]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/service/task.go#L4124-L4198
[mu-deliver]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/handler/daemon.go#L2993-L3061
[mu-recover]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/service/task.go#L4717-L4731
[mu-cancel]: https://github.com/multica-ai/multica/blob/0868fd7a50b78592c18c085710e7c070507da160/server/internal/handler/daemon.go#L6955-L6986
[nu-move]: https://github.com/nuphos/nuphos/blob/5191ae84023963fc78f2d61892165580ff71f5a2/apps/docs/runtimes/overview.mdx#L158-L193
[password]: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
[auth]: https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html
[session]: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
[ws]: https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html
[ob-commit]: https://github.com/openbot-hub/openbot/commit/2ff217c04c9bd204c5268d86f6015e9890f626da
[nu-commit]: https://github.com/nuphos/nuphos/commit/5191ae84023963fc78f2d61892165580ff71f5a2
[mu-commit]: https://github.com/multica-ai/multica/commit/0868fd7a50b78592c18c085710e7c070507da160
