# Tuff v2.4.16 更新说明

## 摘要

- Rust `<100ms` 搜索引擎热路径与原生索引稳定性治理：新增 `NativeUnifiedCatalog`、SIMD `NativeVectorStore`、`NativeContentIndex`（BM25 + 中文摘要）与 `TUFFIDX4`/`TWL1` Delta WAL，落地独立 `tuff-helper` 守护进程基础设施，并彻底根治 macOS 原生文件索引后台 500–624% CPU / 1 GB RSS 热循环。
- macOS 截屏自命中崩溃根治与 v2.4.16 生产力套件：彻底修复 `tuff-macos-ax` 误命中置顶 `ScreenshotOverlay` 触发的 `EXC_BREAKPOINT` 崩溃，上线 Alfred/Raycast 导入向导、43 项 macOS 窗口几何命令与菜单栏搜索、双向色彩/增强计算引擎、Markdown Snippets、悬浮笔记与 macOS 日历/快捷指令/Quick Camera。
- 插件全局快捷键、`window.widget` 高危权限与信任根轮换：新增 `toggle` / `activate` / `event` 快捷键模式与 CoreBox 界面模式防泄漏，移除硬编码进程内 Widget 白名单改为显式 `window.widget` 高危权限授权，并内置新轮换的 `nexus-plugin-attestation-2026-12` 官方插件验签公钥。
- 浮层渲染修复、插件轻量化与自更新/隐私收口：修复 TuffEx `.tx-base-surface` 优先级导致的浮层背景透明回归，将 `json-formatter` 迁至 `TxCodeEditor`（`.tpex` 由约 14 MiB 降至约 1.04 MB），修复 Beta 同版本自更新误报并将语音历史清理收敛至 `PrivacyLifecycle`。
- TuffEx 模块化与 Nexus Razor 工程收敛：完成 TuffEx 0.x 默认实色表面、6 包拆分与完整 5 个垂直包发包链，落地 TuffEx 1.0 64 组件基础套件与独立 `/v1` 文档预览，恢复 Nexus 控制台经典登录页体验并将 Nexus 运维定时任务与 CI 收敛至 Razor 新三端。

## 新增内容

- Rust 搜索引擎与独立 `tuff-helper` 守护进程基础设施：新增 `NativeUnifiedCatalog`、SIMD `NativeVectorStore`（配合 256 MiB LRU 向量缓存）、`NativeContentIndex`、`SharedTierBudget` 跨线程剪枝与 `TWL1` Delta WAL（169 万真实工作区文件实测 `p50=7.73ms / max=45.23ms`）；随三端安装包交付 `tuff-helper(.exe)` 守护进程及 `0600` UDS / Windows 重叠命名管道 IPC 基础设施（本版实时文件搜索主路径仍沿用进程内原生 addon）。
- v2.4.16 生产力套件与 macOS 深度集成：上线设置页 Alfred/Raycast 导入向导、`window-ax` 43 项窗口几何命令/命名布局/窗口切换器与 `AXMenuBar` 菜单模糊搜索、CoreBox 增强计算与双向色彩引擎（HEX/RGB/HSL/OKLCH、WCAG 对比度与剪贴板色彩识别）、Markdown Snippets 关键词展开、悬浮笔记窗口、macOS 日历（`mac-calendar`）、快捷指令（`mac-shortcuts`）与 Quick Camera（`quick-camera`）。
- 插件功能全局快捷键与 `window.widget` 高危权限：新增 `FeatureShortcutMode`（`toggle` / `activate` / `event`）、`TuffQuery.shortcut` 与 `CoreBoxEvents.provider.activationChanged`；新增默认拒绝的高危权限 `window.widget`（含单项/批量/会话授权实时热恢复与异步编译释放代际守卫）。
- 官方插件验签信任根轮换：在 CoreApp 内置新轮换的 Ed25519 公钥 `nexus-plugin-attestation-2026-12`（同时保留历史 `nexus-plugin-attestation-2026-01` 验证兼容），保障官方插件商店新签发版本（`json-formatter 1.0.9`、`touch-intelligence 1.2.1`、`touch-translation 1.0.18`）的端到端完整性校验。
- TuffEx 1.0 基础套件与独立 `/v1` 预览：完成 TuffEx 1.0 多框架 64 组件核心状态机、AI Guardrail 注册表与 MCP 校验工具，并在 `apps/tuffex-docs` 新增与 0.x 样式完全隔离的 `/v1` 预览与迁移对照页。

## 变更内容

- macOS 截屏稳定性与异步原生文件索引：将 `tuff-macos-ax` 改为直连目标进程 `AXUIElement::new_application(target_pid)` 并补齐自身/0 PID 守卫、消息超时传播与跨屏 `pointerSequence` 同步；将目录重算、批量增删与快照 I/O 下沉至 Rust libuv `AsyncTask`，消除主线程阻塞。
- 原生文件索引 CPU/内存热循环根治：在 FSEvents 入口忽略自身 `storageDir` 临时写入与排除目录抖动（保留 `.git` 等项目标记缓存失效），引入一级目录风暴收敛、10 分钟 watch-root 冷却与 `deferredMustScanRoots` 跨重启恢复，限制 Rust 扫描器默认并发（冷扫 `2..=4`、后台 `reconcile` `2`）并启用原地复用与收缩内存回收。
- CoreBox 搜索热路径与界面模式防泄漏：消除 `SearchCore`、`TuffSorter`、`SearchUsageService` 与 `AppSearchCatalogService` 按键期阻塞 I/O（核心热路径基准 `p50=0.36ms`），加固 watcher 失败回退与 iCloud Drive 覆盖；插件 `webcontent` 界面激活（`hideResults: true`）期间屏蔽全局搜索与补全泄漏，外部激活前取消在途空查询。
- 浮层表面修复、`json-formatter` 迁至 `TxCodeEditor` 与扫描超限清晰化：将 `.tx-base-surface` 降权至 `:where()` 并强化 `TxFlipOverlay` / `TxModal` / `TxCommandPalette` 表面特异性以杜绝浮层透明背景回归；`json-formatter` 去除 Monaco 改用 `TxCodeEditor` 并压缩至约 1.04 MB；拆分 `PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED` 错误码以明确区分单文件 2 MiB 与总大小 16 MiB 超限提示。
- 自更新准确性、语音隐私收敛与运行时日志降噪：修复 `UpdateService` 对同版本预发布误报 `hasUpdate=true` 并完善 SemVer `+build` 与多连字符比较；将语音历史清理迁至 `PrivacyLifecycle`（关闭态零定时轮询），修复 AI 运行时 token 刷新缓存失效、遥测 5s/18s 预算、macOS Dock 1.1s 冷却窗、壁纸 `deferred` 挂起与 `network:request` 慢 IPC 阈值。
- TuffEx 0.x 收敛、Nexus Razor 治理与测试稳定性：完成 TuffEx 0.x 实色默认表面、6 包拆分、5 个垂直包完整发包链与三端 Nuxt 组件扫描器统一；恢复 `apps/nexus-console` 经典深色登录界面与设备重授权流，将运维定时任务合入 `tuff-nexus-api` 并解除旧 `apps/nexus` 对主干 CI 与脚本的硬绑定；修复 `packages/tuff-native/file-index.test.js` 在 Windows 托管 CI 上的 `< 5ms` 耗时偶发抖动并刷新核心构建依赖。

## 破坏性变更

- 进程内 Widget 改为显式 `window.widget` 高危权限授权：移除 `widget-manager`、`plugin-resolver`、`dev-plugin-installer` 与渲染层 `widget-registry` 中的硬编码插件白名单与来源锁定；需要渲染进程内 Widget 的插件必须在清单声明 `window.widget` 并经用户显式授权后方可加载（未授权默认拒绝，同时解除了此前硬编码来源锁定导致的插件更新受阻）。

## 已知限制

- 部分 `v2.4.16` 底层运行时能力仍处于预置阶段：`RaycastVmMembrane`、`script-runner` 流式执行服务与 `QuicklinkStore`/`QuicklinksProvider` 已完成底层模块与契约落盘，但面向用户的触发入口将在后续版本接通；独立 `tuff-helper` 守护进程已随三端打包并完成基础设施验证，本版 CoreApp 实时文件搜索主路径仍沿用进程内原生 addon。
- 跨平台物理桌面与长稳验收边界：三端构建、原生二进制保留与托管 CI 冒烟（含原生索引测试稳定性修复）均已通过，但 Windows / Linux 物理桌面 GUI 截图/OCR 冒烟、多 GB 真机长稳复测及 R2 AI Stable 严格当前版本门禁重采仍在持续推进。
- 实验室与 Beta 表面保持不变：Browser Workspace（Beta）、本地回环 MCP Host 与 A2A Host 仍属于 Beta / 实验室能力，不纳入 Stable 核心能力承诺；跨版本自动降级不保证保留全部新增数据。
