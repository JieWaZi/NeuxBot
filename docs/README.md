# NeuxBot 文档

文档描述当前实现与开发约定。使用者从指南开始，贡献者先阅读根目录 CONTRIBUTING.md、AGENTS.md 与 CONTEXT.md。

## 一条消息会读哪些 Markdown

查聊天或委派先看[调用顺序](architecture/chat-and-execution-cn.md#沿一条消息读代码)，排查模型收到了什么看[输入的四部分](development/model-input-cn.md#输入的四部分)。模型每轮只接收当前入口、身份和授权需要的内容。

| 来源 | 谁读、何时读 |
| --- | --- |
| 伙伴档案中的 `AGENTS.md` | Core 组装会话规则时读取这个伙伴保存的档案。显式留空也有效。[旧档案和内置角色的兼容顺序](development/model-input-cn.md#伙伴档案与项目说明) |
| 参与本次执行的项目目录 | 仅对启用说明的根目录，按所选智能体的文件名读一份。仓库根 [AGENTS.md](../AGENTS.md) 也可以作为开发助手的阅读路由 |
| [系统技能](../skills/README.md)与 [bot 指南](../skills/bot/SKILL.md) | 按已授予的操作发现指南。建档、Wiki 维护等专用任务显式取自己的指南。[工作流创作资料](architecture/workflow-language-cn.md)由生成流程维护，按工具请求提供 |
| [使用指南](#使用指南)、[架构说明](#架构说明)、[开发约定](#开发约定) | 分别回答如何操作、代码如何运行、修改时要遵守什么。开发者按问题阅读，Core 不把这些目录批量放进对话 |
| `docs/discussions/`、`docs/superpowers/{specs,plans}/` | 讨论、方案与执行计划，可用于追溯取舍。判断现行规则要回到相应架构、实现和验收测试 |
| 版本说明、模块 README、性能脚本和许可 | 按版本、模块或工具查阅。版权与生成文件随其来源维护 |

## 使用指南

- [botcli 全部系统能力](../server/cmd/botcli/README.md)
- [智能体与账号](guide/agents-and-accounts-cn.md)
- [自动任务与 IM](guide/automation-and-im-cn.md)
- [聊天与工作台](guide/chat-and-workbench-cn.md)
- [快速开始](guide/getting-started-cn.md)
- [资源与记忆](guide/resources-cn.md)
- [团队与工作流](guide/teams-and-workflows-cn.md)

## 版本说明

- [v0.2.0：相对 v0.1.0 的新增功能与优化](releases/v0.2.0.md)

## 开发约定

- [NeuxBot 后端工程开发约定](development/backend-cn.md)
- [构建与发布](development/build-and-release-cn.md)
- [模型指令与消息组装](development/model-input-cn.md)
- [资源目录与详情 UI 标准](development/resource-ui-cn.md)
- [文档约定](development/documentation-cn.md)
- [NeuxBot 前端工程开发约定](development/frontend-cn.md)
- [NeuxBot UI 标准](development/ui-cn.md)

## 架构说明

- [系统技能与软件能力](architecture/agent-capabilities-cn.md)
- [自动任务与 IM](architecture/automation-and-im-cn.md)
- [聊天与执行](architecture/chat-and-execution-cn.md)
- [会话身份、续接与恢复](architecture/conversation-lifecycle-cn.md)
- [知识核心与宿主接入](architecture/knowledge-cn.md)
- [桌面生命周期与信任边界](architecture/desktop-lifecycle-cn.md)
- [通知与工作看板](architecture/notifications-and-work-board-cn.md)
- [架构总览](architecture/overview-cn.md)
- [插件资源](architecture/plugin-resources-cn.md)
- [伙伴资源与记忆](architecture/resources-and-memory-cn.md)
- [智能体与账号](architecture/runtimes-and-accounts-cn.md)
- [团队协作](architecture/teams-cn.md)
- [工作流语言与编译](architecture/workflow-language-cn.md)
- [工作流](architecture/workflows-cn.md)
- [工作区与存储](architecture/workspace-and-storage-cn.md)

## 设计规格选读

- [Desktop / Web 共享应用](superpowers/specs/2026-10-23-desktop-web-split-design.md)
- [API 集成、远端知识库与自动任务](superpowers/specs/2026-10-21-api-integration-design.md)

## 实施计划选读

- [Desktop / Web 拆分实施计划](superpowers/plans/2026-10-23-desktop-web-split.md)
- [API 集成、远端知识库与自动任务实施计划](superpowers/plans/2026-10-22-api-integration.md)
