# 构建与发布

## 入口

`pnpm dev:web` 启动 Vite 与本机 Core；`pnpm dev:native` 启动原生开发入口。`pnpm build:web` 构建浏览器静态资源，`pnpm start:web` 启动本机 Web 发布入口，`pnpm package:web` 组装当前平台的 Web 发布目录（Core、CLI、前端、Pi Bridge、PTY worker、许可与 Node 启动器）。Linux Web 包在对应架构的 Linux 构建，以便装入该目标的原生 PTY 模块。Web 包要求安装 Node.js 22+，运行包内 `node start-web.mjs`。

`pnpm dev:native` 构建后通过 `botcli install` 安装或更新当前用户的终端命令。新终端可直接运行 `botcli`。隔离开发时可设置 `NEUXBOT_SKIP_BOTCLI_INSTALL=1`。

`pnpm build` 构建 Core、Renderer 与 Electron 代码。`pnpm build:native`（别名 `build:desktop`）调用 scripts/package-desktop.mjs，在当前 macOS 或 Windows 原生环境生成安装包；desktop 的 electron:package 复用同一流程。

发布版本使用 X.Y.Z，并通过 NEUXBOT_VERSION 写入 Core；版本写入符号随 Go module 保持一致。发布工作流位于 .github/workflows/release.yml，仓库及安装包归属为 JieWaZi/NeuxBot。

## 构建资源

品牌标志的矢量母版为 `packages/frontend/public/bot-logo.svg`。在 macOS 运行 `pnpm icon:generate`，通过系统 `sips` 与 `iconutil` 统一生成浅暗标志、应用 PNG、macOS ICNS、Windows 多分辨率 ICO 和托盘图标；派生资源不手工修改。默认安装图标使用浅色底板，暗色应用图标另存为 `desktop/resources/app-icon-dark.png`。

Core 使用 CGO_ENABLED=0、-trimpath 和 -s -w。Renderer 由 Vite 编译，主进程与 preload 由 esbuild 编译，node-pty 保留原生运行依赖。系统技能、Pi Bridge（源在 `packages/pi-bridge`，生成到 `resources/pi-bridge`）、终端 worker（源在 `packages/terminal-runtime`，构建到 `resources/terminal-runtime`）、工作流 SDK 与呈现目录必须和生成源一致。

CI 在 Windows 上编译真实 sidecar，并使用与安装包共用的 `scripts/smoke-core.mjs` 验证启动、认证健康检查和退出。启动失败会输出有界、令牌脱敏的 Core 诊断；数据与受管文件均使用临时目录。该检查纳入 CI 汇总，在创建发布标签前发现平台启动问题；安装包阶段仍单独校验打包资源和运行时。

API 生成器从锁定 ginx 模块的临时源码副本构建，应用 `scripts/patches/ginx-openapi-recursive-errors.patch` 并先验证递归错误图回归。补丁以反向依赖传播补全调用环的错误闭包，避免生成结果受接口扫描顺序影响；不改写模块缓存或运行时依赖。上游版本变化导致补丁无法应用或回归失败时，生成立即停止，已有契约保持不变；生成结果仍由 `pnpm api:check` 完整比较。

插件包、授权桥接与程序依赖由独立 [neux-plugins](https://github.com/JieWaZi/neux-plugins) 仓库构建和发布。Core 从外部轻索引和按需公开详情读取展示资料，启动后后台核验索引并独立预取完整包，安装优先读取本地缓存并允许联网兜底；应用开发和打包不下载、编译或内置供应商 CLI，也不生成插件安装 ZIP。目录、安装、配置与授权边界见 [插件资源](../architecture/plugin-resources-cn.md)。

插件数据不进入 Go 常量、embed、应用安装资源或源码快照。`server/cmd/pluginpack` 是宿主与插件仓库共用生成器的命令入口；插件仓库通过固定版本／摘要的工具配置构建 portable 包和各 CLI 自包含工件，显式 `NEUX_PLUGIN_PACKAGER` 仅用于开发验证。正式工具资产尚未发布时不能将本地覆盖路径当作可复现的正式构建。独立 CLI 工件保留共享技能、MCP、真实 setup／launcher、许可和来源信息，使用者不需要运行 Core。

本地跨仓库开发需明确选择插件源码：在插件仓库先运行 `npm ci`，再在主仓库运行 `pnpm dev:native:plugins --plugins ../neux-plugins`。启动器调用插件仓库的 `build-review-snapshot.mjs`，将未提交源码复制到独立临时 Git 快照，按新规范构建到插件仓库 `.cache/development/catalog`；真实仓库的提交和索引不变。它只重写开发目录中的下载地址到本机回环服务，摘要、版本及来源隔离保持不变，服务随开发子进程退出。输出持久保留，每次启动重新构建并更新下载端口；普通 `dev:native` 和正式包仍使用默认发布源。

正式目录、公开资料与自有扩展统一固定为 `schemaVersion: 1`，标准清单仍使用 Agent Plugins `1.0.0`，授权仍使用 `neuxbot-auth/1`。发布先审查并提交独立插件仓库，再从真实提交构建目录、公开资料与完整 ZIP；校验来源提交、HTTP 下载地址、摘要和公开资料大小后上传新的 Release，并将其设为最新正式版本。默认目录为 `https://github.com/JieWaZi/neux-plugins/releases/latest/download/catalog.json`。公开 HTTP 200 后仍需由 Core 读取目录、公开资料及完整归档，确认真实三包契约；不能只改 schemaVersion 数字或用本地快照替代正式发布。插件依赖资产的固定旧发布地址保持有效，不覆盖既有 Release 工件。

仅为另一个明确配置的 Core 提供工件时，添加 `--serve-only`，并将启动器打印的目录路径设置为该 Core 的 `NEUXBOT_PLUGIN_CATALOG_URL`。此模式不启动桌面或浏览器。新目录使用独立来源身份，不接管已有正式源资源或旧授权。验证真实三包的跨仓库目录、公开详情、技能、不可变准备与固定版本读取，可运行：

```sh
NEUX_VERIFY_LOCAL_PLUGIN_ARTIFACTS=1 pnpm dev:native:plugins --plugins ../neux-plugins -- go -C server test ./apis/plugins -run '^TestDevelopmentPluginArtifacts$' -count=1 -v
```

已由 Vite 或 esbuild 打包的 JavaScript 依赖放在开发依赖中，安装包仅额外携带 node-pty 及其必要依赖。node-pty 只保留当前平台与架构的预编译文件；本机编译目录仅保留 Release 的原生模块、动态库、可执行文件及 ConPTY 运行文件，排除调试符号、静态库、对象目录和构建元数据。node-addon-api 只保留包信息与许可，不携带编译期头文件和工具。electron-builder 固定使用 `--publish never`，产物由独立发布任务统一上传，打包任务无需 GitHub 发布令牌。

原生发布前将 Renderer 资源装配到 `desktop/dist-native`，对超过 1 KiB 的 JS、CSS、JSON、SVG 使用 Brotli 无损压缩。`bot` 协议恢复原字节与 MIME，HTML 保留 CSP 校验；开发模式仍使用原 `dist`。资源冒烟逐项比对压缩发布与原始构建字节。启动预算始终统计未压缩产物。

桌面 Renderer 现有回归预算为入口静态 JS 500,000 bytes、工作台启动 JS 4,500,000 bytes。Web 同口径输出实测体积。统计包含启动前等待或预热的动态依赖，并对共享文件去重。分别在两个宿主完成生产构建后执行 `node scripts/check-desktop-entry-budget.mjs --web` 与 `node scripts/check-desktop-entry-budget.mjs`。启动错误面板仅在失败时加载，Mermaid 引擎仅在实际绘图时加载。打包检查安装包 200 MiB、安装文件 450 MiB、Resources 215 MiB 的体积上限，输出机器可读报告。Resources 包含 Core、CLI、前端产物及必要原生模块；插件业务包由启动后台任务独立预取，安装缺包时才联网兜底。各平台体积以当前构建报告为准。Windows 即使超限也输出三项实测体积及最大的 30 个文件，失败构建的报告由发布工作流单独保存。实际文件名与默认平台以打包脚本为准。

发布矩阵在原生 runner 上构建 macOS arm64、macOS x64（amd64）与 Windows x64 的桌面安装包，以及 Linux x64 的本机 Web 压缩包，并核对构建机架构。GitHub Release 提供 NeuxBot-mac-arm64.dmg、NeuxBot-mac-x64.dmg、NeuxBot-windows-x64.exe 和 NeuxBot-linux-x64.tar.gz，附带桌面体积报告及 SHA256SUMS。Linux 解压后通过 Node.js 22+ 启动。Actions 中以 NeuxBot 命名的 artifact 用于 CI 暂存与跨任务传输。代码签名、公证及签名密钥由发布环境管理，本地签名与发行签名分别验证。

## 发布前

CI 将生成契约与资源、前端类型与 lint、前端测试、Web 与终端、桌面检查和 Go 检查分为独立任务并行运行。前端完整测试按四片分配，单片失败不取消其他片，测试超时与用例集合不变。同组独立检查在前序检查失败后继续执行；依赖安装或必要构建失败时，仅跳过依赖其产物的检查。最终 `verify` 必须取得所有任务的成功结果，失败、取消或跳过均不能通过发布门禁。Release 复用同一 CI，全部检查成功后才开始三平台打包。

版本差异说明维护于 `docs/releases/vX.Y.Z.md`，按前一个发布版本列出新增功能、优化、兼容边界及完整比较链接。发布任务从 tag 对应源码读取说明，并追加安装包签名状态；没有对应文件时才使用 GitHub 自动生成说明。重跑发布会同步更新说明与产物。版本号仍由 tag 和 `stamp-release-version.mjs` 写入发布构建。

运行 pnpm check，确认生成文件、版本、许可和资源链接完整。在对应原生平台验证安装包、终端与 Core 的认证健康检查及退出回收。真实智能体、账号、窗口和视觉验收分别记录；不将本地测试结果等同于全部平台可用。

终端冒烟在独立的 Electron Node 进程中验证真实 PTY 输出、退出码和临时目录清理，完成后刷出结果并明确退出，避免 Windows ConPTY 残留 worker 阻塞测试进程。随后独立验证打包 Core 的认证健康检查与停止回收；该测试不代表完整桌面应用的资源释放验收。

公开发布只包含当前源码和必要构建资源，不包含本机缓存、日志、截图、临时仓库或开发技能安装环境。第三方许可随安装包保留，见根目录 THIRD_PARTY_NOTICES.md。
