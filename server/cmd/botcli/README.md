# botcli 系统能力

`botcli` 是 NeuxBot 随应用交付的能力命令入口，供智能体在当前执行的授权范围内调用主会话、工单、知识库、IM、工作流、团队、记忆和结构化问答。某次聊天实际能调用的操作以该执行的 `capabilities` 返回为准。

命令与参数的权威定义是 [contract](../../internal/agent/capability/catalog.go)，命令树直接由该目录建立。本文说明用途和完成语义，完整参数、枚举、限制与输出结构通过 `describe` 获取，避免维护第二套参数表。目录测试检查下列能力是否遗漏、重复，以及影响和完成语义是否与代码一致。

## 开始使用

macOS 桌面版和 Linux 本机 Web 版首次启动时安装 `~/.local/bin/botcli`，并为当前用户的 Shell 配置 PATH。Windows 为当前用户安装时注册 `%LOCALAPPDATA%\NeuxBot\bin\botcli.exe`，也会在桌面首次启动时为实际使用者补装。安装后重新打开终端，运行 `botcli --help` 即可看到命令。

伙伴执行可以直接运行 `botcli`。宿主将 Core 当前发布的程序放在该执行的 PATH 首位，并通过 `BOTCLI_CONTEXT_FILE` 绑定连接。Shell 过滤 PATH 时，使用应用指令给出的程序路径。工作流或主会话发言具有授权且运行时支持 stdio 时，宿主启动内部 MCP，工具与 CLI 共用能力目录、授权及回执。

Codex 的 Shell 过滤掉 `BOTCLI_CONTEXT_FILE` 时，随应用交付的 botcli 根据 Codex 提供的原生线程标识查找同一受管连接。其他原生智能体的显式环境过滤须允许 `BOTCLI_CONTEXT_FILE`。

以下命令在宿主启动的执行环境中运行。

```sh
botcli capabilities
botcli describe knowledge.pages.search
botcli knowledge pages search --library-id library-example --query "部署流程"
```

业务命令需要有效的宿主执行授权。应用包内的程序可通过 `botcli install` 重新配置当前用户的终端入口。开发时可在仓库根目录运行 `go -C server run ./cmd/botcli --help`。Core 启动器通过 `BOTCLI_BINARY_PATH` 定位打包程序。

操作标识中的点对应命令路径中的空格，例如 `workflow.runs.get` 对应 `botcli workflow runs get`。短标量可用命令行参数，复杂对象或长正文用 `--input request.json`；`--input -` 从标准输入读取 JSON。同一字段不要同时从文件和命令行提供。

## 通用命令

| 命令                                                                 | 用途                                                                                     |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `version`                                                            | 查看应用和 CLI 协议版本，不要求业务执行上下文。                                          |
| `capabilities`                                                       | 查看当前执行获授权的操作摘要、影响、完成语义和关联指南；完整 Schema 用 `describe` 读取。 |
| `describe <operation-id>`                                            | 读取当前获授权操作的输入与输出 Schema、影响和完成语义。                                  |
| `guide <guide-id>`                                                   | 按需读取应用内置方法指南；默认 JSON，可用 `--output text` 获取正文。                     |
| `doctor`                                                             | 检查当前上下文与 Core 是否可用；不代表账号、模型或外部平台已通过验证。                   |
| `receipts get --operation <operation-id> --request-id <original-id>` | 查询原写操作的持久回执，不重新执行写入。                                                 |
| `--help`                                                             | 查看根命令或具体子命令帮助，不要求业务执行上下文。                                       |

`capabilities` 是当前授权范围，不是全系统管理接口。操作不在当前执行的能力列表中时，知道其名称也不能调用。

## 影响与完成语义

| 字段值      | 含义                                                         |
| ----------- | ------------------------------------------------------------ |
| `read`      | 读取已有事实。                                               |
| `mutation`  | 修改所属领域的内部事实。                                     |
| `external`  | 接纳可能产生外部效果的工作，例如 IM 交付或工作流运行。       |
| `immediate` | 本次同步调用完成；读取操作返回本次观察到的事实。             |
| `accepted`  | 工作或请求已接纳，实际结果需按所属资源继续查询。             |
| `candidate` | 候选结果或报告已提交，不代表所属执行已经成功结束或通过验收。 |

写操作必须携带稳定的 `--request-id`。响应丢失或结果未知时，使用原操作和原请求 ID 查询 `receipts get`，不更换身份重复提交。业务失败、权限失效和未知结果分别处理。

成功默认输出结构化 JSON，失败输出结构化错误并返回非零退出码。结果中的 `data` 由具体操作合同定义；先判断 `ok`、`completion` 和真实业务状态，再报告成功。只读查询及有界 `wait` 的超时不取消业务工作。

## 全部领域操作

以下是静态实现目录；每组说明其适用场景。完整参数请调用 `describe <operation-id>`，对象身份应来自实际发现结果。

<!-- botcli-operations:start -->

### CLI 与模型

需要确认标识时才查询。两个操作均支持 `query`、`pageSize` 和 `cursor`，后续页传上次返回的 `nextCursor`。模型查询用 `runtimeId` 指定 CLI，读取默认账号的本地记录。`state` 和 `detectedAt` 描述上次发现的结果，当前登录和实际可用性以执行结果为准。

| 操作标识 | 用途 | 影响 | 完成语义 |
| --- | --- | --- | --- |
| `runtimes.list` | 查询已启用的 CLI 和自定义配置、默认模型及目录状态。 | `read` | `immediate` |
| `runtimes.models.list` | 查询指定 CLI 下的模型标识、显示名和推理强度。 | `read` | `immediate` |

### 主会话消息

默认 Chat 用 `post` 直接答复公开输入，用 `send` 联系另一位伙伴，用 `dispatch` 派发独立工作。工作 Chat 可分次发表结果。宿主绑定发言者和回址，工具过程与旁白留在工作记录。公开用户输入需要交付回执，伙伴来信的终答补发遵循[回信规则](../../../docs/architecture/chat-and-execution-cn.md#主会话与工单的职责边界)。每项新操作使用新的请求标识，重试复用原标识和参数。历史按先后顺序返回，使用 `nextBeforeSequence` 作为下一次的 `beforeSequence` 向前翻页。

| 操作标识                     | 用途                                   | 影响       | 完成语义    |
| ---------------------------- | -------------------------------------- | ---------- | ----------- |
| `conversations.messages.list` | 分页读取当前工作绑定的公开主会话消息。 | `read` | `immediate` |
| `conversations.messages.get` | 按消息标识和字节游标读取公开消息正文。 | `read` | `immediate` |
| `conversations.messages.post` | 立即向当前工作绑定的公开主会话发送一条发言，可选择引用原输入。 | `mutation` | `immediate` |
| `conversations.partners.list` | 在个人默认 Chat 按名称或职责查找可联系的伙伴。 | `read` | `immediate` |
| `conversations.messages.send` | 将来信交给目标伙伴的主会话，回执确认双方记录和收件队列已提交。 | `mutation` | `accepted` |
| `conversations.work.dispatch` | 从默认 Chat 接纳一项独立工作或续办指定工单。 | `mutation` | `accepted` |

### Router 提案

Router 使用本轮给出的候选序号和冻结范围提交决定，宿主在回合结束后处理已接纳的提案。

| 操作标识 | 用途 | 影响 | 完成语义 |
| --- | --- | --- | --- |
| `routing.decisions.submit` | 提交本轮经范围校验的路由提案。 | `mutation` | `candidate` |

### 工单报告

主会话派工后的 Worker 和引用续办可以获得工单报告能力。提交进展、等待、受阻或已完成的结果时，宿主用当前执行核验工单尝试并向原会话回报。重复调用沿用原请求标识和正文。模型可以通过 `botcli describe work.tickets.report` 查看参数及回执。执行成功结束后，未结案的工单仍可沿原消息续办。

获授权的工单执行可通过 `work tickets delegate` 将有界文本交办给已知的本地伙伴或团队。子单只向直接父单回报。父单可用 `work tickets results --report-id <id>` 读取完整回件。若父单已经结束本轮，新的待答问题会唤醒父单，父单可用 `work tickets reply` 答复后继续等待所需结果。原生用户提问和审批仍在原工作记录中处理。

有权引用已观察 PR 的工单，可用 `work tickets subscribe-event` 订阅上下文。规则已启用 CI 成功事件时，可用 `work tickets wait-for-event --kind checks_passed --request-id <id>` 登记本轮等待。

| 操作标识 | 用途 | 影响 | 完成语义 |
| --- | --- | --- | --- |
| `work.tickets.report` | 向本次工单的原会话提交一份报告。 | `mutation` | `immediate` |
| `work.tickets.delegate` | 将文本交办给已知的本地伙伴或团队，子单向本单回报。 | `mutation` | `immediate` |
| `work.tickets.results` | 读取直接子单交回本单的结果。 | `read` | `immediate` |
| `work.tickets.reply` | 向直接子单提交一条答复，继续原等待工作。 | `mutation` | `accepted` |
| `work.tickets.wait-for-event` | 登记等待当前工单所授权 PR 的检查通过事件。 | `mutation` | `accepted` |
| `work.tickets.subscribe-event` | 将已观察且有权引用的 PR 作为本单的后续上下文。 | `mutation` | `accepted` |

### 知识库

普通聊天的工具按当前执行可见的完整资源范围签发；模型只能执行用户明确要求的修改。页面AI修订使用同一CLI工具，额外固定当前库和页面，不获得其他库的写权限。

| 操作标识                      | 用途                                                                                             | 影响       | 完成语义    |
| ----------------------------- | ------------------------------------------------------------------------------------------------ | ---------- | ----------- |
| `knowledge.libraries.list`    | 列出当前执行可见知识库及完整资源身份。                                                           | `read`     | `immediate` |
| `knowledge.libraries.get`     | 读取知识库配置、当前页面结构和权限版本。                                                         | `read`     | `immediate` |
| `knowledge.sources.list`      | 按文件名、状态和排序分页查询实际来源。                                                           | `read`     | `immediate` |
| `knowledge.sources.get`       | 读取指定不可变来源版本元数据。                                                                   | `read`     | `immediate` |
| `knowledge.sources.read`      | 分页读取持久原文分块，支持文内搜索或块定位，保留真实来源版本和位置；不启动解析或模型。           | `read`     | `immediate` |
| `knowledge.pages.search`      | 搜索已发布Wiki；本地首屏可附带原文检索命中。                                                     | `read`     | `immediate` |
| `knowledge.pages.get`         | 按页面ID或slug二选一读取真实页面。                                                               | `read`     | `immediate` |
| `knowledge.pages.list`        | 分页查询实际Wiki页面元数据。                                                                     | `read`     | `immediate` |
| `knowledge.themes.list`       | 读取Wiki真实目录结构。                                                                           | `read`     | `immediate` |
| `knowledge.index.get`         | 读取持久索引导言与动态目录；远端无合同则准确报不支持。                                           | `read`     | `immediate` |
| `knowledge.revisions.list`    | 分页查看页面历史版本。                                                                           | `read`     | `immediate` |
| `knowledge.revisions.get`     | 读取具体历史正文与证据。                                                                         | `read`     | `immediate` |
| `knowledge.jobs.list`         | 分页读取整理任务，区分接纳和真实终态。                                                           | `read`     | `immediate` |
| `knowledge.jobs.get`          | 查询指定整理任务的实际状态、结果和失败事实。                                                     | `read`     | `immediate` |
| `knowledge.jobs.wait`         | 有界监听本地原任务，返回终态及已保存报告；窗口超时后继续等待同一任务。                           | `read`     | `immediate` |
| `knowledge.wiki.maintain`     | 提交已有 Wiki 后台维护，复用手动维护流程和提示词；冻结本轮模型配置并保留用户原话及伙伴补充要求。 | `mutation` | `accepted`  |
| `knowledge.audit.get`         | 复用既有孤儿页、断链、短正文和失效来源只读检查。                                                 | `read`     | `immediate` |
| `knowledge.wiki.auto-fix`     | 在明确授权的全库维护中执行上游确定性修复，并返回修复回执及剩余问题。                             | `mutation` | `immediate` |
| `knowledge.activity.list`     | 按实际游标和条件读取知识库活动。                                                                 | `read`     | `immediate` |
| `knowledge.export.get`        | 获取一致快照中的Markdown导出；副本修改不回写知识库。                                             | `read`     | `immediate` |
| `knowledge.pages.write`       | 以Agent来源创建或整页修订Wiki，保留有效证据与人工保护。                                          | `mutation` | `immediate` |
| `knowledge.pages.replace`     | 按当前正文精确替换全部匹配内容，保留其他内容和版本历史。                                         | `mutation` | `immediate` |
| `knowledge.pages.rename`      | 原子更新页面slug与入链，保留稳定页面身份和历史。                                                 | `mutation` | `immediate` |
| `knowledge.pages.delete`      | 归档页面并保留历史；本地归并提供规范页及两端版本和更新时间守卫时，原子更新入链到规范页。         | `mutation` | `immediate` |
| `knowledge.pages.purge`       | 永久删除本地已归档重复页及其历史，核对规范页和两端守卫并迁移剩余引用，保留原件和操作回执。       | `mutation` | `immediate` |
| `knowledge.revisions.restore` | 将历史内容恢复成新版本，保留当前目录位置。                                                       | `mutation` | `immediate` |
| `knowledge.themes.write`      | 新建或调整目录，或按明确要求删除空目录。                                                         | `mutation` | `immediate` |
| `knowledge.sources.import`    | 导入明确提供的原件字节，不自动启动整理；JSON字节字段为base64。                                   | `mutation` | `immediate` |
| `knowledge.jobs.start`        | 按用户指定目标和附件／来源接纳本地后台整理。                                                     | `mutation` | `accepted`  |
| `knowledge.jobs.retry`        | 按原冻结来源和配置显式重试失败任务；当前仅本地支持。                                             | `mutation` | `accepted`  |

### IM 交付

目标和文件范围由当前执行绑定。交付接纳后需查询真实发送状态；平台接受消息也不等于收件人已阅读。

| 操作标识               | 用途                                     | 影响       | 完成语义    |
| ---------------------- | ---------------------------------------- | ---------- | ----------- |
| `im.targets.list`      | 发现当前执行获授权的消息交付目标。       | `read`     | `immediate` |
| `im.deliveries.create` | 将指定消息和真实文件登记到持久交付队列。 | `external` | `accepted`  |
| `im.deliveries.get`    | 查看原交付的实际状态和失败事实。         | `read`     | `immediate` |
| `im.deliveries.wait`   | 在有界时间内观察原交付，超时不取消发送。 | `read`     | `immediate` |

### 工作流

创作操作绑定当前工作流；运行操作使用当前执行获授权的工作流定义和版本；结果提交只供实际工作流 worker 使用。

| 操作标识                        | 用途                                                                   | 影响       | 完成语义    |
| ------------------------------- | ---------------------------------------------------------------------- | ---------- | ----------- |
| `workflow.authoring.prepare`    | 按实际 DSL 原语准备所需指南、SDK、当前源码、待处理批注及保存合同。     | `read`     | `immediate` |
| `workflow.source.get`           | 读取绑定工作流的当前或指定修订源码。                                   | `read`     | `immediate` |
| `workflow.source.validate`      | 对完整源码执行可选预检，返回诊断和摘要。                               | `read`     | `immediate` |
| `workflow.source.save`          | 编译并按期望修订保存源码或精确补丁；每个新请求形成新版本，重放不增版。 | `mutation` | `immediate` |
| `workflow.sdk.get`              | 读取一个 SDK 主题或示例；合法名称由发现合同返回。                      | `read`     | `immediate` |
| `workflow.resources.list`       | 分页发现当前创作可用的一类资源。                                       | `read`     | `immediate` |
| `workflow.annotations.list`     | 读取绑定工作流的创作批注。                                             | `read`     | `immediate` |
| `workflow.definitions.create` | 在当前伙伴范围创建工作流草稿。 | `mutation` | `immediate` |
| `workflow.definitions.list`     | 发现当前执行获授权的工作流定义。                                       | `read`     | `immediate` |
| `workflow.definitions.describe` | 读取一个定义的版本和输入输出合同。                                     | `read`     | `immediate` |
| `workflow.runs.start`           | 按明确版本及冻结输入接纳一次运行。                                     | `external` | `accepted`  |
| `workflow.runs.list`            | 分页读取当前聊天发起的工作流运行。                                     | `read`     | `immediate` |
| `workflow.runs.repeat`          | 以来源运行冻结的版本和输入接纳重跑或重试。                             | `external` | `accepted`  |
| `workflow.runs.get`             | 读取原运行、实际请求与业务状态。                                       | `read`     | `immediate` |
| `workflow.runs.wait`            | 在有界时间内观察原运行，超时不取消执行。                               | `read`     | `immediate` |
| `workflow.runs.cancel`          | 对获授权运行请求取消，不撤销已经发生的外部效果。                       | `mutation` | `accepted`  |
| `workflow.evidence.list`        | 读取运行及外部效果的原始执行证据。                                     | `read`     | `immediate` |
| `workflow.results.schema`       | 获取当前 worker 尝试的结果 Schema。                                    | `read`     | `immediate` |
| `workflow.results.submit`       | 按 Schema 提交当前 worker 的实际候选结果。                             | `mutation` | `candidate` |

### 自动规则

当前伙伴和团队负责人可从有授权的普通聊天管理本主体的定时及事件规则。规则保存回执指向原自动任务。自动运行的执行者使用当次机会的冻结配置。

| 操作标识 | 用途 | 影响 | 完成语义 |
| --- | --- | --- | --- |
| `routine.rules.list` | 读取本主体的规则与最近运行。 | `read` | `immediate` |
| `routine.rules.get` | 读取一个规则的详细配置与最近运行。 | `read` | `immediate` |
| `routine.rules.create` | 新建伙伴或工作流的定时任务并返回管理链接。 | `mutation` | `immediate` |
| `routine.rules.update` | 修订指定规则，或暂停和恢复后续触发。 | `mutation` | `immediate` |
| `routine.rules.delete` | 经用户明确要求后删除指定规则与关联运行。 | `mutation` | `immediate` |
| `routine.reports.submit` | 提交当前自动运行的报告或已核实的无变化结果。 | `mutation` | `immediate` |

### 后台复盘

私有复盘只获得当前阶段的提交操作。候选接纳后，Core 沿实际来源、审批与版本边界核对最终提交。

| 操作标识 | 用途 | 影响 | 完成语义 |
| --- | --- | --- | --- |
| `review.decisions.submit` | 提交记忆变更建议及可选的技能建议。 | `mutation` | `candidate` |
| `review.drafts.submit` | 提交获授权的新技能文档或局部修订。 | `mutation` | `candidate` |

### 团队协作

团队主会话和独立团队会话通过 `botcli team members list` 读取当前团队名册，包含负责人和执行伙伴。Core 按工作来源核对团队归属，每次查询复核执行伙伴的成员资格。团队线程的负责人可查询成员和操作任务，执行成员可提交所属任务尝试的报告。任务操作沿用原团队对话和成员身份。

| 操作标识               | 用途                                           | 影响       | 完成语义    |
| ---------------------- | ---------------------------------------------- | ---------- | ----------- |
| `team.members.list`    | 读取当前团队对话成员身份与职责。               | `read`     | `immediate` |
| `team.tasks.list`      | 查询当前团队对话的任务看板。                   | `read`     | `immediate` |
| `team.tasks.get`       | 读取当前团队对话内一个任务的实际状态和报告。   | `read`     | `immediate` |
| `team.tasks.create`    | 向非负责人成员分配正式任务及依赖。             | `mutation` | `accepted`  |
| `team.tasks.update`    | 修改状态允许的待处理任务字段。                 | `mutation` | `immediate` |
| `team.tasks.follow-up` | 向原任务追加指令，保留任务与尝试身份。         | `mutation` | `accepted`  |
| `team.tasks.retry`     | 在真实状态和重试额度允许时显式重试失败任务。   | `mutation` | `accepted`  |
| `team.tasks.cancel`    | 在当前状态允许时取消任务。                     | `mutation` | `accepted`  |
| `team.reports.submit`  | 提交当前成员尝试的事实报告及是否可交用户查看。 | `mutation` | `candidate` |

### 记忆

读写范围由当前伙伴和实际绑定项目决定。搜索默认覆盖全部可见范围；创建时必须明确伙伴或项目归属，不能创建到 `all` 范围。

| 操作标识                | 用途                                                   | 影响       | 完成语义    |
| ----------------------- | ------------------------------------------------------ | ---------- | ----------- |
| `memory.entries.search` | 有界搜索可见记忆，返回实际使用的语义或关键词检索模式。 | `read`     | `immediate` |
| `memory.entries.get`    | 读取一条可见记忆。                                     | `read`     | `immediate` |
| `memory.entries.create` | 将一条稳定事实保存为已授权伙伴的普通记忆。             | `mutation` | `immediate` |
| `memory.entries.update` | 替换已知记忆的内容，保留原归属。                       | `mutation` | `immediate` |
| `memory.entries.forget` | 遗忘一条当前记忆，保留其变更历史。                     | `mutation` | `immediate` |

### 聊天中的技能与 MCP

| 操作标识 | 用途 | 影响 | 完成语义 |
| --- | --- | --- | --- |
| `skills.packages.list` | 查找当前伙伴安装的技能。 | `read` | `immediate` |
| `skills.packages.get` | 查看技能已发布的版本与正文。 | `read` | `immediate` |
| `skills.packages.create` | 发布新技能并为当前伙伴安装。 | `mutation` | `immediate` |
| `skills.packages.revise` | 基于已读取的版本发布修订。 | `mutation` | `immediate` |
| `skills.packages.uninstall` | 解除当前伙伴的技能安装关系。 | `mutation` | `immediate` |
| `skills.packages.delete` | 经确认后删除技能库资源及版本。 | `mutation` | `immediate` |
| `mcp.connectors.list` | 查找当前伙伴可访问的 MCP 连接器。 | `read` | `immediate` |
| `mcp.connectors.get` | 查看连接器版本及脱敏配置。 | `read` | `immediate` |
| `mcp.connectors.create` | 经确认后添加当前伙伴的连接器配置。 | `mutation` | `immediate` |
| `mcp.connectors.update` | 按当前版本更新连接器配置。 | `mutation` | `immediate` |
| `mcp.connectors.test` | 经确认后测试已保存的连接器。 | `read` | `immediate` |
| `mcp.connectors.detach` | 解除当前伙伴的共享连接器关系。 | `mutation` | `immediate` |
| `mcp.connectors.delete` | 经确认后删除连接器。 | `mutation` | `immediate` |

### 结构化问答

问题属于当前执行，用户通过应用回答。待回答、跳过、取消或失效均不是同意；业务问答也不代替真实工具授权或用户验收。

| 操作标识                       | 用途                                           | 影响       | 完成语义    |
| ------------------------------ | ---------------------------------------------- | ---------- | ----------- |
| `waker.profile.interview`       | 用模型生成的选项请求用户确认合作偏好。         | `mutation` | `accepted`  |
| `waker.profile.save`            | 问答完成后保存概览和英文档案，返回事务回执。     | `mutation` | `immediate` |
| `waker.profile.get`             | 读取当前伙伴档案与修订版本。                     | `read`     | `immediate` |
| `waker.profile.optimize`        | 基于修订版本保存用户要求的正文与概览修改。         | `mutation` | `immediate` |
| `interaction.questions.create` | 按发现合同支持的 Schema 向用户提出结构化问题。 | `mutation` | `accepted`  |
| `interaction.questions.get`    | 读取当前执行问题的实际回答状态。               | `read`     | `immediate` |
| `interaction.questions.wait`   | 在有界时间内等待实际回答，超时不关闭问题。     | `read`     | `immediate` |

<!-- botcli-operations:end -->

## 调用和核对示例

先发现目标和操作，再提交用户要求的工作。以下示例中的 `request.json` 是调用者准备的真实 UTF-8 JSON 文件，字段以对应 `describe` 为准：

```sh
botcli describe im.deliveries.create
botcli im deliveries create --input request.json --request-id delivery-example-01
botcli receipts get --operation im.deliveries.create --request-id delivery-example-01
```

已知交付身份后，可在最长 60 秒的观察窗口内等待：

```sh
botcli im deliveries wait --delivery-id delivery-example --timeout 30s
```

已有明确的工作流创作需求时，优先读取所需上下文，避免遍历全部指南：

```sh
botcli workflow authoring prepare --primitives functionTask
```

## 当前边界

- 本文不是全系统管理权限清单。伙伴、项目、插件、账号和自动任务等应用管理界面，不会因为存在 HTTP API 就自动变成 CLI 能力。
- 页面修订要求当前可写范围及真实版本；整页写入保留人工保护，明确删除内容优先用精确替换。来源字节和原文分块仍由独立核心保存。
- 知识任务的接纳回执不证明 Wiki 已发布。聊天通过 `knowledge.jobs.wait` 监听本地原任务，每次最多 60 秒；`completed: false` 时继续等待同一任务，终态后再按真实结果总结。`completed: true` 包括失败和取消，须检查 `resource.job.state`；成功的 Wiki 维护同时返回 `resource.report`。`knowledge.jobs.get` 用于核对状态与恢复丢失响应。
- 本地、自有远端和官方 WeKnora 的实际能力不同。明确返回不支持或权限不足时，不回退同名本地库或更换凭据。
- `botcli` 不提供任意 HTTP 透传、连接文件编辑、执行上下文自助续期或通过数据库路径扩大范围的入口。

## 方法指南与实现入口

| 场景                        | 指南                                                                                                                                                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 知识检索、整理与Wiki维护    | [knowledge](../../../skills/bot/references/wiki-guide.md)、[knowledge.maintenance](../../../skills/bot/references/wiki-maintenance.md)                                                                                            |
| 主会话发言 | [conversations.messages](../../../skills/bot/references/main-conversation.md) |
| 消息和文件交付              | [im.delivery](../../../skills/bot/references/im-delivery.md)                                                                                                                                                                       |
| 工作流创作与运行            | [workflow.authoring](../../../skills/bot/references/workflow-authoring.md)、[workflow.execution](../../../skills/bot/references/workflow-execution.md)                                                                            |
| 工作流结果、交付与 API 查询 | [workflow.results](../../../skills/bot/references/workflow-results.md)、[workflow.output-delivery](../../../skills/bot/references/output-delivery.md)、[workflow.api-retrieval](../../../skills/bot/references/api-retrieval.md) |
| 团队负责人和成员            | [team.lead](../../../skills/bot/references/team-lead.md)、[team.member](../../../skills/bot/references/team-member.md)                                                                                                            |
| 记忆与用户问题              | [memory](../../../skills/bot/references/memory.md)、[interaction.questions](../../../skills/bot/references/user-questions.md)                                                                                                     |

授权、回执和执行生命周期见[系统技能与软件能力](../../../docs/architecture/agent-capabilities-cn.md)。修改命令时同时更新能力目录、真实领域绑定、本 README 及相关指南；运行 `go -C server test ./internal/agent/capability ./internal/agent/cli` 和 `pnpm docs:check` 核对合同与文档。
