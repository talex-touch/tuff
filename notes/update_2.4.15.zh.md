# Tuff v2.4.15 更新说明

## 摘要

- CoreBox 搜索与推荐体验全面升级：新装默认唤起快捷键调整为 `⌥Space`（Windows / Linux 为 `Alt+Space`，旧 `⌘E` / `Ctrl+E` 配置保留兼容），补齐文件与媒体大预览、M3 底部栏、空态实时新鲜度推荐及 macOS 原生 FSEvents 3 秒快车道刷新。
- 文件检索存储减容与多模态索引落地：引入本地 EmbeddingGemma 2 页级与图片混合检索、中文多音字拼音与错字 n-gram 容错、方案 C 正文单份存储（FTS5 统一下沉与启动期分页迁移）、索引容量上限自愈与 libSQL 客户端注册表。
- AI 工作区与多 CLI 编排增强：新增 Herdr Space 工作区与停靠侧栏、统一常驻 ACP/Codex/Claude/OMP 宿主（严守“调度器决定执行器”隔离规则）、Secret Vault Broker Phase 1、本地 A2A Host、ContextHygiene P2/P3 记忆作用域与衰减治理及语音转写历史重试。
- 浏览器工作区与截图/插件生态完善：Browser Workspace（Beta）默认开启并补齐 Space 隔离标签与快捷键；原生 Rust 截图合成升级为 SDF 抗锯齿圆角并重构浮层标注编辑器；新增 `TuffView` 声明式插件 UI、第三方 `.tpex` 全生命周期闭环与 5 款主流启动器数据导入。
- 安全基线清零与跨平台打包硬化：升级至 Electron `43.8.13` 且 `pnpm audit --prod` 生产漏洞与豁免同时归零；主进程通过响应头强制执行渲染层 CSP，全面收紧插件、IPC、Widget 与 SSRF 边界；发布包完整保留全部原生截图、OCR 与文件索引二进制，并通过 Ubuntu 24.04 AppArmor/FUSE3 与 Windows Everything 托管 CI 门禁校验。
- TuffEx 与 Nexus Razor 架构升级：TuffEx 升级至 `0.9.15` 并达成 Vue / React / Web Components 跨框架 207/207 齐平与独立 `/tuffex/*` SSG 文档站；Nexus 拆分为 `nexus-api`、`nexus-console`、`tuff-web` 三个独立 Cloudflare Worker 并完成生产路由与安全加固。

## 新增内容

- Herdr Space 与多 CLI 持久工作区：集成 `herdr-core` 运行平面、右侧工作区文件树、Git 差异视图、原子沙箱画布编辑、终端抽屉与可选 Git Worktree 隔离；支持常驻 `omp`/ACP、Codex 与 Claude CLI 宿主，Pi 运行时新增轮中 steering 与默认开启的启动自动恢复。
- Secret Vault Broker Phase 1 与 A2A Host：落地加密密钥库（`0059_secret_vault`）、本地回环审批桥接、无明文执行器、输出脱敏、设置页与零明文 `tuff vault` CLI；A2A Host 接入 CoreApp 启动序列、渲染端类型化 SDK 与设置页。
- 声明式插件 UI、npm/`.tpex` 全生命周期与启动器导入：新增 `TuffView` 声明式视图（Detail / Grid / Form / Ticker / EmptyState）、`PluginPreferencesService` 偏好设置 Schema、MenuBar IPC、12 款新官方插件与第三方 `.tpex` 安装/回滚/卸载密钥清理；支持从 Alfred、Raycast、uTools、Rubick、HapiGo 导入数据。
- 本地语义索引与文件动作闭环：接入本地 EmbeddingGemma 2 PDF/代码分段与图片向量检索、显式源码正文检索工具 `file.search`、文件移动/复制/废纸篓原子操作与跨卷身份复核，以及 7 组文件上下文动作。
- 浏览器工作区（Beta）默认开启：基于 `WebContentsView` 的内置浏览器工作区默认启用（含一次性启动迁移），支持按 Space 隔离标签、LRU 闲置挂起、顶栏舞台整合、前进/后退快捷键与选区 AI 右键菜单。
- 语音听写历史重试与云端扩展：新增失败/取消录音本地保留与单条重转写、可配置保留时长（`7d`/`30d`/`off`）、按日分组/来源筛选与自定义词库编辑自动学习；新增豆包输入法双向流式与 Nexus 实时语音适配。
- Tuff 3.0 能耗治理基础与可选隔离内核：新增 `IdleBudgetCoordinator` 后台隐藏/休眠轮询暂停机制、后台 0 Hz 渲染降帧，以及通过 `TUFF_SEARCH_KERNEL_UTILITY_PROCESS=1` 可选启用的同包体 `utilityProcess` 搜索内核宿主。
- 首页漫游桌宠 Miko、性能诊断与 TDS / 多框架组件库：新增可关闭的本地桌宠 Miko、系统性能与进程树诊断面板、TDS 单源令牌/设备画框/L1 画布，以及 TuffEx `0.9.15` 多框架组件套件与独立文档站，并新增土耳其语 README 翻译。

## 变更内容

- CoreBox 体验与快捷键同步：新装默认唤起快捷键切换为 `⌥Space`（Windows / Linux 为 `Alt+Space`）；新增「应用分离」与「流转到插件」快捷键；文件/插件预览激活时自动展开至最大高度（600px）；默认关闭搜索列表交错动效以降低高频输入卡顿；落地 M3 底部栏与插件 README 面板。
- CoreBox 空态推荐与原生索引刷新：探索配额按 `firstSeenAt` 倒序准入并补齐冷启动 48 小时决胜，防止旧未使用应用挤占新截图与新文件；打通 macOS FSEvents 3 秒新鲜文件快车道（识别两段式 0 字节截图落盘），修复同秒缓存失效竞态与空态焦点重置。
- 搜索存储单份化与稳定性加固：方案 C 通过 `file_extensions['content_hash']` 与 FTS5 回读消除 `files.content` 双写，并支持含 NUL 字节行无损分页迁移；修复空库启动探测误触发 45 秒补齐冷却的问题；封顶 `.corrupt*` 快照保留最新 1 组（A8），并将存储上限暂停独立为 `index-full` 状态（A6）。
- 主进程架构收敛与 SQLite/检索稳定性：完成主进程严格下三角 8×8 模块矩阵解耦；`AppProvider` 持久化收敛至 `AppIndexPersistenceService`，落地 `LibsqlClientRegistry` 会话注册表、`ISearchProvider` 6 态异步生命周期及类型化 `withOSAdapterResult` 平台适配；Spotlight 失效时启用有界目录遍历兜底，修复 `fd` 符号链接监听根漏扫问题。
- 截图原生合成与浮层编辑器精修：Rust `native-screenshot` 合成引擎改用 O(周长) 有符号距离场（SDF）实现抗锯齿圆角、贴合圆角边框与二次衰减内阴影；浮层 UI 修复 Retina 2× 标注画布放大错位、以画布内联输入框取代 `window.prompt()`、修复撤销/重做响应与拖拽历史刷爆，补齐工具快捷键、`Shift` 吸附、边缘放大镜采样与防裁切布局。
- macOS 原生能力与系统 OCR 隔离：前台应用识别切至系统原生能力，单窗聚焦改用稳定原生窗口 ID 并对无权限场景 fail-closed 引导辅助功能授权；原生系统 OCR 迁入独立常驻进程并增加队列节流、超大图像预处理与 `OCR -> translate` 显式降级链。
- 跨平台打包与运维可靠性提升：构建链路跨 `install-app-deps` 保留全部原生截图、OCR 与文件索引二进制；修复 `node-pty` `spawn-helper` 权限修复逻辑；Ubuntu 24.04 `.deb` 内置 `userns` AppArmor 配置并通过 FUSE3 AppImage 启动验证；Windows Everything 校验 SDK 探针并加固 PowerShell 超时与 `reg.exe` 回退；发布校验 SLSA OIDC 构建来源证明并改用后台校验与 APFS 克隆更新交接。
- 全仓安全与依赖治理清零：升级至 Electron `43.8.13` 及全仓关键运行依赖，使 `pnpm audit --prod` 降至 0 漏洞且清空生产豁免清单；主进程响应头强制下发渲染层 CSP；收紧插件 VM 沙箱、Widget 允许列表、A2A 同源/SSRF、工具网关凭据路径与 `tfile://` 动态根目录边界。
- AI 治理、记忆与可观测性增强：严格执行“调度器决定执行器”路由隔离；OpenAI 特定模型切至 Responses API；本地 AI CLI 版本探测改为受管限时子进程并在退出前统一回收；ContextHygiene 落地 P2/P3 作用域隔离、TTL/衰减与 tombstone-safe 取代；打通 MCP 断连原因向 Home UI 的端到端呈现与工具重试日志观测。
- 启动竞态、对话框统一与可见界面验收：修复快速启动期主窗口早于前景模块就绪触发 `auth:session:get-state` / `herdr:runtime:get-snapshot` 的 `no_handler` 竞态；移除遗留弹窗封装并全面统一至 TuffEx 琉光弹窗；修复更新健康确认生命周期与 `WhatsChangedDialog` / 更新页可视化探针并在官方签名包完成桌面/窄窗验收。
- 插件生态与官方插件整理：升级至 SDKAPI `261011` / `261130`，重做 `tuff create` 脚手架与 Manifest 校验；更新 11 款官方插件接入声明式 UI 与存储拒绝韧性；移除 2 个退役占位插件后官方插件收敛为 39 款并默认开启 GitHub/NPM 商店源。
- TuffEx 组件库与设计系统完善：升级至 `0.9.15` 与多框架 `0.3.2`，新增超椭圆平滑圆角、暗色对比阶梯、`TxMatrixLoader`、`TxAvatarEditor`、`TxDeviceMockup`、`SurfaceMenu` 等组件，修复 `DataTable` 筛选浮层宽度、`useFlip` 按钮高度塌陷与 KaTeX `0.18` 样式兼容，并切至 npm OIDC 受信发包。
- Nexus Razor 架构与站点质量提升：拆分 `apps/nexus-api`（176 条现役路由）、`apps/nexus-console` 与 `apps/tuff-web` 独立运行并补齐 CSRF 同源保护、限流、管理审计与幂等写入；修复更新页拉取、语言切换、SSR 水合与中文 `t()` 遗漏。
- 工程质量与发布门禁强化：CI 新增聚合 `Protocol` 原生门禁、Rust 工具链锁定、`actionlint` 工作流检查、PR 关闭关键字守卫与 `core-app` 零告警 ESLint 口径，并对齐三语 README（新增土耳其语）。

## 破坏性变更

- 停止支持 macOS Intel（`darwin/x64`）：自本版本起 macOS 仅提供 Apple Silicon（`darwin/arm64`）官方签名与公证安装包，不再构建或维护 `darwin/x64` 二进制、Universal 合并包及 OTA 资产（Windows `x64` 与 Linux 支持保持不变）。
- 新装默认 CoreBox 唤起快捷键变更：全新安装的默认快捷键由 `⌘E` / `Ctrl+E` 调整为 `⌥Space`（macOS）与 `Alt+Space`（Windows / Linux）；已保存旧快捷键配置的升级用户保持原配置，并可随时在设置页自定义。
- 官方内置占位插件移除与权限边界收紧：退役的 `touch-code-snippets` 与 `touch-text-snippets` 占位插件已从仓库与默认集合移除，相关能力统一由 `touch-snippets` 承载；第三方插件不再允许访问宿主安全存储或未授权特权能力。
- 浏览器工作区默认开启与 `beta.9` 说明勘误：2.5.2 浏览器工作区（Beta）已改为默认开启并附带一次性启动迁移（修正早期 `v2.4.15-beta.9` 说明中“默认关闭”的旧表述），不需要的用户可在设置页手动关闭。

## 已知限制

- 跨平台桌面真机验收边界：本版本三平台安装包均已通过构建、原生二进制留存校验及托管 CI 冒烟（含 Ubuntu 24.04 AppArmor/FUSE3 与 Windows Everything SDK/降级 CoreBox UI 门禁），但 Windows 与 Linux 物理桌面 GUI 截图/OCR 冒烟、`#308` 完整 Windows 桌面 manifest 回填及 `#213` 外部报告者复测仍保持开放追踪。
- 搜索索引演进与能耗长稳边界：同包体 `utilityProcess` 搜索内核默认仍关闭（需 `TUFF_SEARCH_KERNEL_UTILITY_PROCESS=1` 手动开启）；官方签名 macOS 包已完成隔离 60 秒空闲 CPU/RSS 基线与 62/62 split 验收，但 `sudo powermetrics` 能耗采证、真实多 GB profile 持续长稳与大目录打包复测、以及 dev-launch 与非 macOS 打包 split 复跑仍在持续收口。
- R2 AI Stable 门禁与本地语音能力边界：R2 AI Stable 严格当前版本门禁尚未在本地配齐 Ollama 与完整现行版本产物后重采闭环；本机 `sherpa-onnx` 语音自动下发目录当前仅提供 `darwin-arm64`，Windows / Linux 仍依赖云端渠道或手动配置；打包版 `omp` 仍从宿主 `PATH` 解析而未随应用内置。
- 实验室与 Beta 特性状态：浏览器工作区（含暂缓的 Phase 3 `adblock-rust` / 智能暗色模式）、本地回环 MCP Host 与 A2A Host 仍属于 Beta / 实验室能力，不纳入 Stable 核心能力承诺；本版本不承诺自动跨版本降级可保留全部新数据。
- 运维与外围扩展待办：部分可选线上服务密钥与生产长稳复核（如 Nexus 幂等 outbox soak、`sync-nexus-release` 线上回读与百炼异步词库同步）仍按独立运维议题跟进。
