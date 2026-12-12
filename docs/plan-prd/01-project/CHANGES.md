# 变更日志

> 更新时间：2026-12-12
> 定位：只保留当前阶段的高信号变更索引。早期流水记录已从文档树移除，可从 Git 历史追溯。

## 2026-12-12

### release/v2.4.16: 正式版发布、官方插件验签信任根轮换、Nexus Razor 治理收敛与 TuffEx 发包/v1 预览（2026-12-12，PR `#2445`–`#2455`）

- **`v2.4.16` 正式版发布准备与原生单测稳定化**：将根清单与 `apps/core-app/package.json` 由 `2.4.16-beta.4` 提升至 `2.4.16`，补齐汇总 `beta.1`–`beta.4` 及后续安全/工程收敛的双语正式版说明 `notes/update_2.4.16.{zh,en}.md`；修复 `packages/tuff-native/file-index.test.js` 在 Windows 托管 CI 上的 `< 5ms` 耗时偶发抖动。
- **官方插件验签信任根轮换与商店发布闭环（PR `#2452` `d74d5a6f8`、PR `#2445` `c4d4b8dd6`）**：在 CoreApp `signature-verifier.ts` 新增轮换后的 Ed25519 公钥 `nexus-plugin-attestation-2026-12`（保留 `2026-01` 兼容），同步更新生产 `tuff-nexus-api` 签发密钥并完成 `json-formatter 1.0.9`、`touch-intelligence 1.2.1` 与 `touch-translation 1.0.18` 线上发布与过审。
- **Nexus 经典登录页恢复与 Razor 解耦收敛（PR `#2451` `dcd77b98b`、PR `#2453`）**：恢复 `apps/nexus-console` 经典深色登录/注册/设备重授权 UI 并部署上线；解除 `package.json`、信任根检查、插件边界测试与主干 CI 对旧 `apps/nexus` 的硬绑定，将 `tuff-nexus-maintenance` 定时任务原生合入 `tuff-nexus-api` 并开通 Razor `master` 自动部署。
- **TuffEx 0.x 发包链补全与 1.0 隔离预览（PR `#2446`–`#2450`、PR `#2454`）**：完成 TuffEx 0.x 实色默认表面、6 包拆分、5 个垂直包（`fx`/`ai`/`charts`/`editors`/`terminal`）发包链补齐与三端 Nuxt 组件扫描器统一；落盘 TuffEx 1.0 64 组件基础套件、MCP 校验工具与 `apps/tuffex-docs` 隔离 `/v1` 预览页。

## 2026-12-09

### release/v2.4.16-beta.4: 浮层表面修复、`window.widget` 高危权限闭环、`json-formatter` 迁至 `TxCodeEditor` 与快捷键 UI 模式防泄漏（2026-12-09，PR `#2443`）

- **浮层表面背景修复与进程内 Widget 高危权限闭环（PR `#2443` `2efd63a08`）**：将 TuffEx `.tx-base-surface` 默认 `position: relative` 降权至 `:where()` 并增强 `TxFlipOverlay` / `TxModal` / `TxCommandPalette` 表面层选择器特异性，根治浮层透明背景回归；新增高危非默认权限 `window.widget`（注册表、`PermissionGuard`、`validate-plugins.mjs`、权限页及 `touch-intelligence`/`touch-translation` 清单），移除硬编码白名单与来源锁定以解除 `touch-snippets` 更新受阻，补齐 `PermissionGrantedEvent` 权限列表实时恢复与 `WidgetManager` 跨 `await` 释放代际防竞态守卫。
- **插件全局快捷键模式、CoreBox 界面模式隔离与 `json-formatter` 轻量化（PR `#2443` `2efd63a08`）**：新增 `toggle` / `activate` / `event` 快捷键触发模式、`TuffQuery.shortcut` 与 `CoreBoxEvents.provider.activationChanged`，同步可执行 `TuffItem` 激活态、在外部激活前取消在途空查询并在 `hideResults: true` 期间屏蔽全局搜索与补全；`json-formatter` 去除 Monaco 改用 `@talex-touch/tuffex` `TxCodeEditor`（含样式、Code/Tree 切换、`MutationObserver` 跟随滚动与 `clipboard.read` 粘贴闸门，`.tpex` 1.04 MB 免豁免通过静态扫描），并细分 `PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED` 与单文件/总大小超限提示。

### release/v2.4.16-beta.3: Rust `<100ms` 搜索引擎热路径、独立 `tuff-helper` 守护进程基础设施与跨平台索引管线（2026-12-09，PR `#2433`）

- **Rust 搜索引擎 `<100ms` 全链路与扩展索引能力（PR `#2433` `59e1db821`）**：在 `packages/tuff-native/native-file-index` 新增 `NativeUnifiedCatalog`、SIMD `NativeVectorStore`、`NativeContentIndex`（BM25 + CJK 摘要）、`TUFFIDX4` 快照配套 `TWL1` Delta WAL 增量落盘/尾帧截断恢复/诚实持久化回报，以及 `SharedTierBudget` 跨线程层级剪枝与按目录缓存路径评分；235 万合成条目宽查询（`re`/`pkg-`/`repo-1/`）由 `102–245 ms` 降至 `4.9–7.8 ms`（全量常规 `p50=1.30ms / p95=1.71ms / max=27.98ms`），Apple M4 Pro 真机 169 万真实工作区文件端到端 60 次查询全部 `<100ms`（热轮 `p50=7.73ms / p95=44.72ms / max=45.23ms`）；同步修复 Windows 反斜杠目录的 `/` 路径查询归一化与高 `limit` / 9+ token 边界问题。
- **独立进程 `tuff-helper` 基础设施、CoreApp 无阻塞热路径与三端 CI/打包接入（PR `#2433` `59e1db821`）**：落盘并随包验证 `packages/tuff-native/tuff-helper` 守护进程与 `TuffHelperClient` 基础设施（本版 CoreApp 文件搜索主路径仍沿用进程内原生 addon），支持 `0600` UDS / Windows `FILE_FLAG_OVERLAPPED` 全双工重叠命名管道与长度前缀帧协议（`file_20k p95=0.094ms`、`catalog_1k p95=0.027ms`）、独立嵌入工作池进程组 `SIGKILL` 超时守卫与扫描期并发 delta 重放；CoreApp 侧完成搜索热路径去阻塞（核心热路径基准 `p50=0.36ms / p95=0.47ms / max=0.83ms`）、256 MiB 向量缓存预算、`hasNativeFsevents && !watcherStartFailed` 安全所有权回退、iCloud Drive 覆盖补齐、8×8 Axiomatic Matrix 零违例与三端 CI/发布打包接线。

## 2026-12-08

### release/v2.4.16-beta.2: 原生文件索引 CPU/内存热循环根治、自更新误报修复与语音隐私保留期收敛（2026-12-08，PR `#2431`）

- **P0 原生文件索引 500–624% CPU / 1 GB RSS 热循环根治（PR `#2431` `6e00ff32f`）**：在 `NativeIndexFsEventsController` 入口忽略自身 `storageDir` 与未入库的排除目录（`~/Library`、`.git`、`node_modules` 等）`removed`/`renamed` 抖动（丢弃前保留 `.git` 等项目标记的 `scanPolicy.invalidatePaths()`），风暴先收敛至根下 1 级目录（按 `path.sep` 切分），为 watch-root `must-scan` 与传统 `FileWatchSubtreeService` 根级 `event-loss` 引入 10 分钟冷却与跨重启持久化恢复（`deferredMustScanRoots`、单调 `rootInvalidationSeq`、`BigInt` 游标防提前推进、有界退避重试、关闭排空与 fallback 逐根 `errorCount` 归因），零变更跳过脏快照；Rust `native-file-index` 补齐可选 `maxWorkers`（显式支持 `1..=8`，缺省时冷扫默认 `2..=4`、后台 `reconcile` 默认 `2`）、连续文件名打包、`FLAG_RECONCILE_PENDING` 原地复用与精确变更计数、`groups` 压缩前释放及仅在收缩路径回收容量。
- **P1/P2 实机日志问题收口（PR `#2431` `6e00ff32f`）**：`UpdateService` 将 `isUpdateCandidate` 判定前置至日志、遥测与落库之前，落库后再检查忽略/跳过状态以拦截通知与消息提示，补齐 `version.ts` `+build` 剥离与多连字符预发布比较，修复运行 `2.4.16-beta.1` 对远端 `v2.4.16-beta.1` 误报 `hasUpdate=true`；将语音历史过期清理迁至应用级 `PrivacyLifecycle`（独立 Phase 2 子预算、未升格 aux DB 时跳过 primary 孤儿 WAV 扫描、区分已不存在与删除失败并回报部分可重试失败、同步 `sensitive-data-inventory.json`），清零关闭态 `VoiceModule` 的 `StartupLazyGuard` 轮询违例；补齐 `app-provider` 索引源 `reset: true` 契约并给外部 `network:request` 单独配置 `{ warn: 1000, error: 10000 }` IPC 阈值。

## 2026-12-07

### release/v2.4.16-beta.1: 截屏崩溃根治、异步原生索引与 v2.4.16 生产力套件（2026-12-07，PR `#2428`、`#2429`）

- **macOS 截屏自命中崩溃根治与 P0 运行时性能/日志热点治理（PR `#2428` `5c3bf0b43`）**：定位 `v2.4.15` 截屏 `EXC_BREAKPOINT` 崩溃根因为 `tuff-macos-ax` 后台线程调用 `AXUIElement::new_system_wide().copy_element_at_position()` 误命中置顶 `ScreenshotOverlay` 触发主线程 `CHECK`，改为 `AXUIElement::new_application(target_pid)` + 自身/0 PID 守卫 + `autoreleasepool` + 返回元素/窗口超时传播与跨屏会话序号同步；将目录重算、批量增删与快照 I/O 全部下沉至 Rust libuv `AsyncTask`（10,000 文件改名实测 `reconcileSubtrees` 6.76 ms、主线程事件循环推进 465 次），并补齐 AI 运行时缓存（含 Nexus token 刷新失效）、遥测 5s/18s 预算、macOS Dock 1.1s 冷却窗、壁纸 `deferred` 挂起与语音/CoreBox 降噪。
- **v2.4.16 生产力套件与底层运行时合流（PR `#2429` `ddef8d6f1`）**：上线 Alfred/Raycast 配置导入向导、macOS 43 项窗口几何命令/布局/切换器与 `AXMenuBar` 菜单搜索、CoreBox 增强计算器/双向色彩引擎（HEX/RGB/HSL/OKLCH 与 WCAG 对比度）/剪贴板色彩识别、Markdown Snippets 关键词展开/悬浮笔记窗口，以及 macOS 日历/Shortcuts/Quick Camera/启动懒加载护栏；同步落盘 `RaycastVmMembrane`、`script-runner` 流式窗口与 `QuicklinkStore`/`QuicklinksProvider` 底层模块（用户触发入口将在后续 beta 接通）；全量通过严格 8×8 MIT Axiomatic Design 架构契约（0/28 上三角违例）、强类型 `defineEvent` 边界与 `macwork`（macOS `arm64`）完整构建及 57 模块隔离 Electron 冒烟。

### release/v2.4.15: 发布 `v2.4.15` 正式版，合入 `beta.19` 验收落库与三语 README 同步（2026-12-07，PR `#2425`、`#2426`）

- **`v2.4.15` 正式版发布准备**：将根清单与 `apps/core-app/package.json` 版本号由 `2.4.15-beta.19` 提升至 `2.4.15`，补齐汇总 `v2.4.14..v2.4.15` 全部 19 轮 beta 迭代与破坏性变更/已知限制的双语正式版发布说明 `notes/update_2.4.15.{zh,en}.md`，按 `branch-and-release.md` 在 `master` 主线推进正式版发版。
- **`v2.4.15-beta.19` 验收证据落库与 `#482` 闭环（PR `#2425` `7e27fea90`）**：归档官方签名公证 `/Applications/Tuff.app`（`19c6ab5ef`）的 62/62 隔离 split 复跑、原生 Rust SDF `compose`/音频/OCR/文件索引二进制实测、60 秒空闲 CPU/RSS 基线（总空闲 CPU 中位 `0.03%`）、三平台安装包 7 个原生制品实拆校验与脱敏 Windows Everything 打包 CoreBox UI 双态门禁证据；修复 `coreapp-visible-release-notes-probe.ts` 在截取 `Settings -> Update` 前显式关闭 `WhatsChangedDialog` 并补全 `ReleaseNotesEvidenceTag`，归档 4 张无遮挡桌面/窄窗截图并关闭 `#482`。
- **土耳其语 README 与三语入口校准（PR `#2426` `c1aa1d65b`）**：以 `Co-authored-by: Burakceliks` 保留贡献者署名合入社区贡献的 `README.tr.md`（替代 `#2354`），同步 macOS Apple Silicon (`arm64`) 唯一支持说明、修正 Ubuntu 24.04 AppImage `sysctl` 命令系统级生效范围与 `=1` 恢复指引，并将三语 README 的新装默认 CoreBox 唤起快捷键统一更新为 `⌥Space` / `Alt+Space`。

## 2026-12-06

### release/v2.4.15-beta.19: CoreBox 推荐实时刷新、方案 C/回滚加固与截图 Rust/浮层 UI 精修（2026-12-06，PR `#2421`–`#2423`）

- **CoreBox 空态推荐实时性与原生索引快车道（PR `#2421` `754f5d86a`）**：探索配额改为按 `firstSeenAt` 倒序准入并补齐冷启动 48 小时平台期决胜，解决旧未使用应用挤占新截图/文件槽位问题；在 macOS `NativeIndexFsEventsController` 与 `SearchIndexCommitDispatcher` 打通 3 秒新鲜文件刷新快车道（含两段式 0 字节截图落盘识别，真机实测 351 ms 触发刷新并排第 1），同步修复同秒缓存竞态与空态焦点保持。
- **方案 C NUL 行加固、打包探针与文档校准（PR `#2422` `5ff8065a3`）**：`FileProviderSingleCopyContentCleanupService` 改用 `hex(CAST(f.content AS BLOB))` 读取与 `Uint8Array` SHA-256 校验（实机 7.26 GB APFS 副本 1.707 秒迁移 `18,628/18,628`、含 NUL 3/3 匹配）、增加 `unmatched === 0` 定格守卫及 `document-locators` 延迟压缩协同；修复 `search-split:app-evidence` 显式监听根过滤与 `login-recovery-probe` 自动排除 CoreBox 浮层窗；对齐 `README`、活审计、路线图与 SLSA OIDC 实测记录。
- **回滚补齐冷却修复与截图 Rust/UI 优化（PR `#2423` `445b27d49`）**：`FileProviderEnrichmentResumeService` 空库启动探测不再触发 45 秒冷却，`search-split:app-evidence` 静默签名纳入 `file_extensions`；Rust `native-screenshot` `compose.rs` 升级为 O(周长) SDF 抗锯齿圆角与贴合圆角边框；`ScreenshotOverlay.vue` 修复 Retina 2× 标注画布放大错位、以画布内联输入框取代 `window.prompt()`、修复撤销/重做响应与拖拽历史刷爆、接通全部工具快捷键/Shift 吸附/输入框防误触、修正放大镜边缘偏移与工具栏/样式胶囊/角标防裁切并开放圆角切换；将单二进制 `tuff-helper` 后续收口记入长期债务池并推进 `v2.4.15-beta.19` 双语发布说明。

### release/v2.4.15-beta.18: 主进程减债、搜索单份存储、macOS/AI 深化与审计清零（2026-12-06，PR `#2416`–`#2419`）

- **搜索存储方案 C & A8 损坏快照封顶（PR `#2416` `ec32e3713`）**：无需 SQLite DDL 迁移，通过 `file_extensions['content_hash']`（SHA-256）+ FTS5 `search_index` 回读消除 `files.content` 双写，并新增启动期分页迁移 `FileProviderSingleCopyContentCleanupService`；120 份 5–30 KB 文件真实 libSQL 实测将数据库由 `5,320,704 B` 压至 `3,432,448 B`（**-35.49%**、0 freelist、0 FTS 漂移）；同步在 `SearchIndexWriter` 封顶 `.corrupt*` 恢复快照仅保留最新 1 组（A8）。
- **主进程架构与债务治理（PR `#2417` `cd597b4be`）**：新增类型化三态 `withOSAdapterResult` 并在 `PlatformPermissionService` 与 `AppIndexEvidenceService` 率先落地，更新 `platform-branch-inventory.md`；将 `ISearchProvider` 与 `SearchProviderRegistry` 升级为 6 态异步生命周期与启动退避重试；拆出 `AppIndexEvidenceService`、`AppResolutionRetryService`、`PluginHostSupportService`、`PluginStorageFileService`，将 `.github/module-size-ratchet.json` 中的 `app-provider.ts`（`3,570 -> 3,117`）、`plugin-module.ts`（`3,322 -> 2,807`）与 `plugin.ts`（`3,249 -> 2,966`）净削减 1,223 代码行；落地 `LibsqlClientRegistry` 会话归属追踪并接入 `database/index.ts`。
- **macOS 原生窗口、OCR 翻译链与 AI 深化（PR `#2419` `040de6884`）**：实现基于稳定原生标识的 macOS AX 单窗枚举/聚焦及 `PERMISSION_REQUIRED`（注册于 `@talex-touch/utils`）fail-closed 授权恢复流与 `touch-window-manager` 提示；落地 `OCR -> translate` 显式降级链（`ocr-text-fallback`）；打通 `#971` MCP 断连原因向 Home UI 的端到端呈现闭环、`ContextHygiene` P2/P3 TTL/使用率衰减与 tombstone-safe 取代契约、`#970` 工具重试观测日志，以及 AI Wave B SSE/鉴权/渠道矩阵回归。
- **依赖安全清零与工程卫生收口（PR `#2418` `d573eee69`）**：升级 `glob@^14.0.6`、`readdir-glob@^4.0.0`、`katex@0.18.10`、`mermaid@^12.4.1` 与 `@sentry/nuxt@10.65.0`，使 `pnpm audit --prod` 降至 **0 条漏洞**（`0C/0H/0M/0L`）且 `.github/prod-audit-allowlist.json` 保持零豁免；修复 3 套已漂移探针（`#1775`）、加固 `ensure-node-pty-helper.cjs`（`#1843`，规范 `0o755`）、对齐 `apps/core-app/eslint.config.mjs` 全量零告警通过，上调打包默认 Node 堆上限（`6144 -> 8192 MB`），并推进 `v2.4.15-beta.18` 双语发布说明。

## 2026-12-05

### converge/cleanup: 依赖安全减量、Nexus Razor 路由齐平、第三方 `.tpex` 全生命周期与退役占位插件清理（2026-12-05）

- **依赖安全与模块棘轮收口**：合入 `@codemirror/lint@^6.9.8`、`packages/tuff-native` `cc@1.12.0`、`@nuxt/content@^3.17.0` 联动 `nuxt`/`@nuxt/kit@4.6.4`，同步升级 `cross-spawn@7.1.2`、`vue-i18n`/`@intlify/*@11.4.24` 与 `minimatch@11.0.10` 修复最新披露的高危传递告警，并移除 `packages/tuff-native/binding.gyp` 已废弃 `node_api.gyp:nothing` 依赖；`pnpm audit --prod` 降至 0 Critical/High（仅余 4 moderate / 1 low，`.github/prod-audit-allowlist.json` 维持零豁免）；`search-core.ts` 抽出 `SearchTelemetryService` 与 `SearchIndexCommitDispatcher`，棘轮上限收紧至 `1,981` 行（-424 行）。
- **Nexus Razor 路由齐平与加固**：`apps/nexus-api` 补齐 6 条非退役生产路由（170 -> 176），补齐 cookie 同源 CSRF 中间件、CF 运行时绑定读取、passkey/邮件限流与 11 条管理写路由审计；`apps/nexus-console` 修复 CSRF 403 阻断与多项管理视图缺口并接入新路由；`apps/tuff-web` 对齐多语言重定向与静态产物守卫。
- **第三方 `.tpex` 生态与 Secret Cleanup 闭环**：补齐 `tuff-cli-core` / CoreApp 解压前默认拒绝安全扫描与 TOCTOU 摘要校验、原子升级/回滚保护、卸载与撤销授权的 `PluginSecretCleanupService` + UI 零明文清理确认及密封 E2E 生命周期测试（`plugin-module.ts` 代码行同步压低 14 行）。
- **物理清理退役占位插件**：删除已退役的 2 套占位插件目录（原 41 -> 39 个官方插件，统一由 `plugins/touch-snippets` 承载），同步更新 lint 覆盖门禁、插件校验、隔离冒烟与单测、TuffEx 控制台示例及 `apps/nexus` / `apps/tuff-web` 插件文档。

## 2026-11-28 ~ 2026-12-03

### security/platform: Wave 0/1 安全与依赖加固、Electron `^43.8.13` 零豁免升级与 macOS Apple Silicon (`arm64`) 唯一策略（2026-12-03）

- **macOS 平台策略收口（2026-12-03）**：确立不再支持 macOS Intel（`darwin/x64`）策略，macOS 仅保留 Apple Silicon（`darwin/arm64`）构建、签名、公证、原生 addon 与 OTA 验收，已完成 `darwin/x64` 构建矩阵/脚本清理，活审计 R2 已按 Won't Fix / Retired 结案（Windows 与 Linux 支持保持不变）。
- **Electron `^43.8.13` 零豁免升级**：已将 Electron 从 `^41.10.6` 直接升级至 `^43.8.13`（修复 `GHSA-jr5w-w6x2-84p9` `#328` 且保持同步 clipboard 兼容），彻底清空 `.github/prod-audit-allowlist.json` 最后 1 条豁免，`check-prod-audit.mjs` 已以零 Critical/High 豁免通过。
- **全仓安全与打包收敛**：已补齐 `tuff_native_file_index.node` 发布构建与打包保留链路，完成 CoreApp（插件 VM 沙箱/Widget allowlist/A2AClient/Tool Gateway/`tfile://`/权限 fail-closed/语音安装器）、Nexus-API 割接安全/计费/防误触发 CI 门禁与 CLI/TuffEx/SSR Markdown/CI 盲区修复，并同步对齐全仓路线图、审计、TODO 文档与根目录过期文档清理。

### core-app/plugins/cli: CoreBox 声明式中间层 UI、偏好设置与 11 插件升级（2026-12-02，`76a5ea328`..`4a172f20f`，PR `#2411`）

- 落地 `TuffView` IR、声明式偏好设置 `PluginPreferencesService`、CoreBox Detail/Grid/Form/Ticker/EmptyState 与 MenuBar IPC，并修复 IPC clone 错误、动态 `tfile://` 根目录、查询泄漏与 Surface Escape/焦点问题（`76a5ea328`、`fb2cf0516`、`972e78b50`、`a7b09b332`）。
- 重构 `tuff create` 三层脚手架与 manifest `preferences`/`helpFile` 校验（`a71b1ddb1`），升级 11 个官方插件接入声明式 UI/偏好设置与存储拒绝韧性（`31190855b`、`372edf9dd`），并关闭残留声明式中间层 UI 与插件审计问题（PR `#2411` `4a172f20f`）。
- 合入 5 笔依赖与 CI 更新：`actions/download-artifact` 8（`#2396`）、`jdx/mise-action` 5.4.0（`#2395`）、`actions/cache` 6（`#2397`）、`nitropack` 2.14.0（`#2394`）与 `napi-build`（`#2398`）。

### tuffex/tuffex-docs/uikit: TuffEx `0.9.7`–`0.9.15`（207/207 跨框架齐平）、独立 SSG 文档站与 OIDC 受信发包（2026-11-27 ~ 12-02）

- **独立文档站与 TDS 门禁**：将 TuffEx 文档从 `apps/nexus` 拆分为独立 Nuxt SSG 站点 `apps/tuffex-docs`（`/tuffex/*`，PR `#2345` `473468a87`、`#2351`），并合入 TDS CI 令牌门禁、共享主题 SDK 与 Nexus TDS 文档（PR `#2324` `ba3650da1`）。
- **TuffEx `0.9.7`–`0.9.15` 与多框架 `0.3.2`**：交付 99/99 Basics Suite 与 Pro Suite 的 React / Web Components 跨框架实现并最终达成 **207/207 模块齐平**，新增 `TxDeviceMockup`、`TxDistortionWave`、`TxVoiceRing`、`TxPixelField`、`TxMotionButton`、`TxMetricCard`、`TxNeonText`（`0.9.10`）、`TxDataMosaic`（`0.9.11`）、`SurfaceIcon`/`SurfaceMenu` 与 `DemoStage`（PR `#2346`–`#2348`、`#2350`、`#2352`–`#2353`、`#2363`–`#2365`、`#2383`–`#2384`、`#2387`、`#2404`、`#2407`、`#2410`、`#2412` `1b3289326`）。
- **发包与 UIKit**：TuffEx 家族（`tuffex` / `tuffex-core` / `tuffex-react` / `tuffex-wc`）全面切至纯 OIDC 受信发布并放宽 npm 生效等待窗（PR `#2378`、`#2379`、`#2388` `dce5d6c73`、`#2401`）；同步 `core-app` 与 `intelligence-uikit` 高 ROI 预览/审查/UX 工作流（PR `#2400` `2ed3ba3f2`）。

### release/wave2: 发布 `v2.4.15-beta.16` 与 Wave 2 全量收敛（2026-11-29 ~ 12-01，tag `6845e0d88`，PR `#2377` / `#2389` / `#2390`）

- **Wave 2 核心能力落地（PR `#2377` `692c38a7b` + PR `#2389` `aefeeb583`）**：
  - **Secret Vault Broker Phase 1**：落地 `0059_secret_vault`、加密存储、本地回环桥接、隔离审批窗、无明文执行器、`.env` 写入器、输出脱敏、`SettingSecretVault.vue` 与零明文 `tuff vault` CLI。
  - **A2A Host & 外部 CLI 收敛**：将 `a2a-host` 接入 CoreApp 启动序列、渲染端类型化 SDK 与 `SettingA2aHost.vue` 并补齐回环联调测试，同时推进 `LocalKnowledgeEngine` 本地嵌入混合检索。
  - **5 款启动器导入 & Memory P2**：落地 Alfred / Raycast / uTools / Rubick / HapiGo 本地发现与导入（`launcher-import`、`SettingLauncherImport.vue`）及 `0058_intelligence_memory_scope_ref` 工作区/项目级记忆作用域隔离。
  - **R9 `AppProvider` 持久化收敛 & Nexus i18n**：新增 `AppIndexPersistenceService` 收敛 `AppProvider` 主库写入并消除 `db/utils.ts` 回滚无策略写（`app-provider.ts` 棘轮收紧至 `3,570` 行，密封真实 libSQL 6/6 通过）；清除 Nexus 中文 `t()` 内联回退并接入守卫。
- **CoreApp 架构、启动恢复与生态（PR `#2349`、`#2366`–`#2374`、`#2386`）**：主进程完成严格下三角 8x8 公理化矩阵解耦（`#2349` `6a0394750`）；新增有界 Working 轨迹面板（`#2374`）；修复 Agent SQLite 忙锁启动恢复与监听风暴（`#2386`）及 `beforeunload` 存储风暴（`#2368`）；落地 Space 隔离浏览器标签（`#2366`/`#2367`）、CoreBox M3 底部栏（`#2372`）与新版插件商店/SDK `261130` 解包/默认 GitHub & NPM 源（`#2370`/`#2373`）。

### security/nexus-razor: 全仓 7-PR 安全加固波与 Nexus Razor Worker 拆包（2026-11-28 ~ 11-29，PR `#2355`–`#2362`、`#2369`、`#2371`、`#2385`）

- **7-PR 安全加固波（`#2355`–`#2361`）与 `cross-spawn@7.1.0`（`#2385`）**：覆盖插件边界、IPC、SSRF、SQLite/WAL、原生能力、语音/剪贴板、Widget 沙箱/CSP/SVG 清洗、发布脚本/CI 与 Nexus 认证/设备绑定/计费/管理控制，并修复 `GHSA-ghv9-86vm-4v8m`。
- **Nexus Razor 拆包（PR `#2362` `632be3500`、`#2369` `22331ec8f`、`#2371` `107b49946`）**：将 Nexus 解耦为 `apps/nexus-api`（Nitro/H3 API）、`apps/tuff-web`（Nuxt 4 Pure SSG）与 `apps/nexus-console`（Vite+Vue3 SPA）三个独立 Worker；AI 供应商配置切为抽屉并支持协议自适应探测；修复带查询参数控制台路由 404 语言重定向循环。（注：`apps/nexus` 仍为当前生产全量回滚网，`apps/nexus-api` 尚缺 188 条生产路由与割接门禁，待补齐后再切换生产流量。）

## 2026-11-27

### tuffex/nexus/cli: 合入 `TxMatrixLoader`（`0.9.6`）、`TxFlowchart` 增强与 `tuff-cli 0.1.2`（已入 `origin/master`：PR `#2326`–`#2329`）

- **PR `#2326`（`f6d9fb127`）**：TuffEx 推进至 `0.9.6`，新增球面数学加载组件 `TxMatrixLoader`、配套 `tuffex-core` 兼容矩阵与 Nexus 中英文组件文档/画廊示例。
- **PR `#2327`（`c8e9b1fa1`）**：增强 `TxFlowchart` 曲线路由、信号脉冲、状态光晕与视口 HUD，新增 6 个 Nexus 交互示例与中英文套件文档。
- **PR `#2328`（`cbd374a66`）与 PR `#2329`（`4e097cec5`）**：扩展 `tuff-cli` `doctor` 对多版本管理器与本机 AI CLI 可执行文件的探测，并将 `@talex-touch/tuff-cli` 发版至 `0.1.2`。

### release/wave2-3: Wave 2/3 与全部 9 个 Dependabot PR 合入主线，准备 `v2.4.15-beta.15`

- **已入 `origin/master` 事实校准（PR `#2335` `2f45d6955`）**：确认 Windows 原生 OCR CI（`#1517` 已关，`native-protocol.yml` run `45913147990` `windows-2022` `6/6` 全绿）、macOS 双架构议题 `#311` 已关（`beta.13` 双架构签名公证发布）、Nexus 13/13 活跃 Admin 页全部使用 `<AdminPageShell>`（原 3 页为重定向桩）、以及 2.5.2 浏览器工作区自 `73e6a1b8c` 起默认开启并已在 `notes/update_2.4.15-beta.15.{zh,en}.md` 中明示勘误（历史 `v2.4.15-beta.9` 发布说明原文保持只读未改）。
- **Wave 2/3 功能、安全与跨平台合入（均已入 `origin/master`）**：
  - **PR `#2330`（`01d61b5ae`）与 PR `#2340`（`0c1cd92c3`）**：落地工作区画布编辑与原子沙箱文件写入服务（`writeWorkspaceFile` 单路径串行锁、`mtimeMs` 冲突防护与草稿冲突恢复）及 TuffEx Markdown 菜单折射样式，并在 `WorkspaceFileViewer` 接入 `registerSelectionHighlight`、`TxSpinner` 与棱镜扫描揭示。
  - **PR `#2331`（`a10c80009`）与 PR `#2336`（`0fb523dc1`）**：强化 `#1792` 关闭关键字守卫覆盖 PR 标题与全部构成提交、在 `job_nexus` 恢复 `#1776` `check:demo-registry` 与 `audit:contrast:self-test`、落盘 `dependabot-triage-2026-11-27.md` 分诊报告，并在分支策略中允许指向 `master` 的 Dependabot PR。
  - **PR `#2332`（`8b18bcb15`，`Refs #1788`）**：落地 CoreApp outbox 确定性 `X-Idempotency-Key` + 2xx ACK 校验、Nexus 单 `db.batch()` 遥测/治理/严格回执、账户删除与 30 天终结器、Credits 原子调账与错误映射（仍待 Preview/生产 soak 证据关闭 `#1788`）。
  - **PR `#2333`（`9c75810aa`）**：合入 `#318` 真实 libSQL 25k/100k 分页对账与持久化内存基准（64/128 MiB 均 `fds=1->1`、`parity=OK`）、`#350` Windows PowerShell 缺陷修复/`reg.exe` 回退与类型化诊断、`#213` Ubuntu 24.04 静态 FUSE3 AppImage（`1.0.3`）/AppArmor/`.deb` CI 冒烟与失败分类修复、`#321` Windows/Linux 打包跨 `install-app-deps` 保留 `tuff_native_screenshot.node` 与 `tuff-native-ocr(.exe)`、以及 `#311` darwin 架构失配拒绝单测。
  - **PR `#2334`（`69baf6bc4`）**：将 `codes.vue` 转为路由级重定向并清空 `KNOWN_ORPHANS` 豁免（新增 `admin-console-coverage.test.ts` 锁定 13/13 活跃页 + 3/3 重定向桩），并补齐 2.5.2 浏览器工作区前进/后退快捷键（`Alt+ArrowLeft/Right`、`⌘+[/]`）。
  - **PR `#2337`（`29d3680c8`）**：新增可编辑 `TxAvatarEditor`（裁剪/旋转/调色、视频与 GIF 片段提取、多格式编解码、像素预算与默认关闭的 `allowRemoteSource` 远端门控）、持久 CSS 选区高亮助手（`registerSelectionHighlight`）与 `TxToolCallCard` `autoExpandDelayMs` 防闪烁延迟展开。
  - **PR `#2339`（`9cde7c34c`，`Refs #1880`）**：按 Option A 落地语音转写历史单行本地音频重试（规范目录校验与并发去重）、可配置保留时长 `voiceInput.historyRetention`（`7d` / `30d` / `off`，默认 `30d`）与自动清理、按日分组、`All`/`Dictate`/`Ask` 筛选及自定义词库 CRUD 与编辑自动学习。
  - **Dependabot PR `#2299`–`#2307` 全部合入（`f7939f975`、`14be7a75d`、`a8e33c179`、`267492cfd`、`d2ac744b6`、`fa09ef724`、`efe8846ff`、`78ef1b7d3`、`397ea05df`）**：依次合入 `napi 3.16.2`、`napi-derive 3.7.2`、`@anthropic-ai/claude-agent-sdk 0.3.331`、`@codemirror/language 6.13.1`、`@codemirror/autocomplete 6.20.4`、`jdx/mise-action 5.3.0`、`cc 1.11.3`、`libc 0.2.191` 与 `vitepress 2.0.0-alpha.21`。
- **仍待真机 / 发布包 / 线上 soak / 产品拍板（保持开放）**：R1 Windows/Linux `v2.4.15-beta.15+` 发布包二进制复核与真机截图捕获（`#321` / `#322`）、R2 物理 Intel x64 Mac 运行验证、R3（`#318`）与 R8（`#213` Ubuntu 24.04 发布 CI 实证及剩余 Linux 能力）、`#483`（Electron 41→42+ `#328`、51 条中低危 `--prod` 与 dev 告警）、`#1788` Preview/生产 soak、`#1880` 打包实机语音验收与百炼异步 `vocabulary_id`、R13 / 3.0 Phase 0 Metric 2 与 `v2.4.15-beta.15` 打包 10 分钟空闲/长稳能耗、Nexus 多渠道支付商业决策（当前仅 56 行未接入骨架）、原生 `audio.stt`（0 钩子）与 Tern Daemon Phase 4（0 代码）。

## 2026-11-26

### search: Windows Everything 作用域隔离与托管门禁 26/26 通过（PR #2319，`6022abdce`）

- 将 native 文件结果移出索引域并修复探测裁切；`EverythingProvider.tryInitializeSdkBackend()` 在宣告 `sdk-napi` 可用前验证 SDK 运行时探针与 `getVersion()` 有效版本，避免 DLL 缺失或 IPC 停机时误报可用。
- 降级阶段探测（`expectBackend === 'unavailable'`）跳过 marker 预置，避免 `file-provider` 回退干扰空态/降级断言；`.github/workflows/windows-everything-production.yml` 在降级阶段前等待 `Everything.exe` 彻底退出（含超时 `Stop-Process -Force` 兜底与进程/服务残留 fail-closed）。
- 实测证据：托管 `windows-2022` `Windows Everything Production Gate`（run `45913177460` / job `140226109250`）`26/26` 全通过，覆盖 Step 20–21 SDK CoreBox UI 与 Step 22–24 降级 UI 校验。将上述产物回填至严格 Windows acceptance manifest 以关闭 `#308` 仍保持开放。

### build/deps: 修复 P0 `chokidar-fsevents` 打包启动回归（PR #2325，`469cfca37`）

- 将 `pnpm-workspace.yaml` 中的 `unplugin@^2.0.0: catalog:build` 收口为 `unplugin@<3.0.0: catalog:build`，消除 `@sentry/vite-plugin@4.9.1` 引入的 `unplugin@1.0.1` / `chokidar@3.6.0` 与别名 `chokidar-fsevents` 的重复依赖冲突，避免 `electron-builder` 丢弃 `app.asar` 中的 `chokidar-fsevents`。
- 将 `'chokidar-fsevents'` 纳入 `apps/core-app/scripts/build-target/runtime-modules.js` 跨平台打包强制校验并补齐回归测试；实测 `windows-2022` run `45910503550` 确认 0 重复依赖/缺失路径告警，`chokidar-fsevents` 完整打包且 `tuff.exe` 18.2s 进入 `CoreBox renderer ready`。

### tds: 单源 TDS 令牌、细粒度 OpenUI、设备画框、Lint 探针与 L1 画布（PR #2316，`c3f8aa558`）

- 落地 TDS M0–M3：单源 token 同步（`scripts/tds-tokens-sync.mjs`）、核心原语与 WCAG 对比度契约、细粒度 OpenUI、设备画框（`TdsDeviceFrame`）、静态规则与主进程离屏捕获/DOM 探针（`tds-capture/offscreen-renderer.ts`）、L1 设计画布（`TdsDesignCanvas`）、Mockup 导出/打印与三层声明式主题包。
- 同步完成审查加固：沙箱画布 CSP 补 `form-action 'none'` 与 WebRTC 出口阻断、DPR 池槽位隔离与 `waitQueue` 上界、无 taint PNG 导出、导出错误文案中英本地化及大小写不敏感自定义属性声明发现。

### security/ci: 升级 Nuxt 4.5.2 / unhead 3 并锁定 Rust 工具链与 `Protocol` 必检门禁（PR #2321，`1675067ee`，关闭 `#1098`、`#1794`）

- Nexus 升级至 `nuxt@4.5.2`、`@nuxt/kit@4.5.2`、`@nuxt/devtools@3.4.3`、`unhead@^3.3.1` 与 `postcss@8.5.33`，同时通过区间覆写保持 16 个非 Nuxt 工作区留在 `vite@7.3.7`；从 `.github/prod-audit-allowlist.json` 清除全部 9 条已修复高危豁免（仅余 Electron 41 单条），`build:analyze-worker` 全部预算通过（`executable_gzip=2.57 MiB`、`runtime=84.28 MiB`、`781` 路由、`0` 超标首屏 chunk）。
- 三套原生/发布工作流（`native-protocol.yml`、`build-and-release.yml`、`windows-everything-production.yml`）统一以 SHA 固定 Rust `1.100.0`；`native-protocol.yml` 将路径过滤改为 `dorny/paths-filter` + 聚合门禁 `Protocol`（`always()`）并已纳入 `master` 分支保护（8/8 必检生效）。

### perf: 落地 3.0 Phase 2 空闲预算协调器与后台轮询暂停（PR #2322，`be7b69729`）

- 新增 `IdleBudgetCoordinator`（`apps/core-app/src/main/service/idle-budget-coordinator.ts`），建立 `active` / `background-hidden`（15s 隐藏宽限期）/ `system-suspended` 三态状态机，联动 `powerMonitor` 与 `PollingService` 全局压力通道，在后台空闲或休眠锁屏时暂停分析系统采样、文件状态/容量轮询、下载中心、错误日志、网络与 OCR 定时循环。
- 实机打包 `v2.4.15-beta.15` 10 分钟空闲能耗复测与 Phase 0 Metric 2（`sudo powermetrics`）仍保持开放，不提前宣告 Phase 2 实机能耗门禁关闭。

### security/release/shell: 强制渲染层 CSP、修复 macOS 归档覆盖与整合顶栏舞台操作（PR #2320 / #2318 / #2317）

- **渲染层 CSP（PR `#2320`，`5eb8a72e0`，关闭 `#689`）**：以 `apps/core-app/src/main/core/renderer-csp.ts` 替代 report-only 实现，按 `file:///*` 与 `modules/renderer-override` 作用域通过响应头强制下发 CSP 并加固 `index.html` 回退 meta。
- **macOS 发布构建修复（PR `#2318`，`67ea177c0`）**：修复 `postprocess-mac.js` 双架构归档覆盖风险，对齐 CI Electron 缓存并通过 `ensure-tuffex-build.cjs` 消除重复构建。
- **顶部标签栏舞台操作（PR `#2317`，`ed9a807b2`）**：新增 `useShellStageActions` 桥接，在开启 `browserWorkspace` 时将 Home / Herdr 舞台右侧控件整合至 `BrowserTabStrip`，消除重复 `HomeTopBar`。

## 2026-11-23 ~ 2026-11-25

### tuffex/nexus: 多框架组件体系与终端高分内联图像（PR #2315 / #2310 / #2298 / #2293 / #2276）

- 新增 `packages/tuffex-core`、`packages/tuffex-react` 与 `packages/tuffex-wc` 多框架包及 Nexus 多框架文档切换器（PR `#2315`，`c65e79dca`），`packages/tuffex` 推进至 `0.9.5`。
- `TxTerminal` 落地 Retina HiDPI 内联图片与 Kitty Graphics Protocol 渲染（PR `#2298` `c0854b1d4`、PR `#2310` `1d8834c95`），补齐可运行代码块与 Pro Fold Page（PR `#2293`、`#2276`）。

### herdr/ai/plugins: Herdr Space 工作台、统一 ACP 多 CLI 宿主与零执行 npm 插件生态（PR #2282–#2314）

- **统一 ACP 多 CLI 与 Pi 增强**：泛化 ACP 多 CLI 持久运行宿主并支持可选 Git worktree 隔离（PR `#2282` `e65408ab4`、`#2289` `0ba9e1559`），接入 `herdr-core` 运行平面与 ToolGateway herdr 工具（PR `#2290`、`#2295`），落地 Pi 轮中 steering（PR `#2292`）、默认开启的会话/编排/CLI 启动自动恢复（PR `#2288`）与调度器模型胶囊合并（PR `#2291`），全链路继续严守“调度器决定执行器”不变量。
- **Herdr Space 与工作区面板**：落地 Herdr Space 主舞台、临时 Space、项目标签组、按 Space 隔离的浏览器工作区标签、工作区文件树、停靠右侧栏（内嵌浏览器/终端/Git 分支与逐提交差异视图，PR `#2283`、`#2294`、`#2296`、`#2308`、`#2311`–`#2314`）。
- **插件生态与商店**：落地零执行 npm 插件生态，完成 29 个官方插件审计并新增 12 个插件（PR `#2287` `a21bd3c07`）；升级商店源编辑器/GitHub topic/NPM 多词发现及 SVG 图标清洗回退（PR `#2297`、`#2309`）。

### 3.0/search/nexus: 3.0 Phase 0/1/3 进展、`v2.4.15-beta.13` 实机采证与质量收敛（PR #2247–#2281）

- **3.0 Phase 0 实机基线与 Phase 1/3 切片**：交付三指标采集探针（PR `#2259` `d317be0cd`、PR `#2275` `65ce6d0d3`），在 `/Applications/Tuff.app` `v2.4.15-beta.13`（`darwin/arm64`，`645e8a01a`）完成 Metric 1（冷启动 `3,429 ms`）与 Metric 3（10 分钟空闲总 RSS 中位 `633.58 MiB`、CPU 中位 `3.46%`）实测，Metric 2（`sudo powermetrics`）仍待补；落地 Phase 1 同包体 `utilityProcess` 搜索内核可选接入（`TUFF_SEARCH_KERNEL_UTILITY_PROCESS=1`，PR `#2279` `d73e7cb1c` + PR `#2280` `5f3439b6f`，纯 Node 跨进程基准主进程峰值 RSS `-71.94%`）与 Phase 3 后台 0 Hz 渲染停帧（PR `#2281` `fe5862dcc`）。
- **打包搜索与原生验收**：`v2.4.15-beta.13` 隔离打包 `search-split:app-evidence` `62/62` 全通过并修复 `fd` 符号链接监听根规范化（PR `#2273` `44daa9e97`、PR `#2278` `1598f49aa`）；同包官方签名 macOS arm64 原生截图真实捕获 `4112x2658` PNG（Windows/Linux 仍开放）。
- **AI / UI / 搜索快赢**：完成 `omp` ACP 接入（PR `#2254` `282ae52cc`）、CoreApp 4 个旧对话框包装移除并直连 TuffEx（PR `#2253` `ea7851079`）、UIKit 二期与 `HomePage.vue` 瘦身至 781 行（PR `#2261`、`#2264`）、`file-provider.ts` F1/F3 拆分至 2,650 行与 `app-provider.ts` B1 稳定性重试（PR `#2263`、`#2267`）、A14–A16/A6/E2/E3/E5 存储减容与 `SQLITE_BUSY`/退出卡顿修复（PR `#2247`–`#2250`、`#2268`）、依赖安全升级（`@electron/asar@4.3.2`、`objc2@0.6.5`、`vue-router@^5.5.0`，PR `#2252`、`#2256`）。
- **Nexus 真 SSG 与线上采证**：恢复 docs 全量正文 SSG（`body=1`）并接入 `check-worker-bundle.mjs` `hasRenderedDocsBody()` 与 CI `job_nexus` 阻断门禁（PR `#2230` `eb3a77249`、PR `#2255` `a5532b389`）；清零 hydration/扇出/bfcache 代码阻断并在 `https://tuff.tagzxia.com` 完成 8/8 路由、bfcache 与真实 GitHub OAuth 采证（PR `#2265` `5c3e67a33`、PR `#2272`、PR `#2274`）。

## 2026-10-20 ~ 2026-11-18

### architecture/search/nexus: 3.0 选型定案、索引上限与整数倒排、发布说明同步

- **3.0 运行时与能耗决策**：明确 3.0 继续以 Electron 为宿主，聚焦「内核进程化 + 空闲预算 + 渲染能耗」（见 [`3.0-runtime-and-energy-decision-2026-10-21.md`](../../engineering/reports/3.0-runtime-and-energy-decision-2026-10-21.md)）。
- **搜索存储与读路径**：落地 `search-index.db` 8 GiB / 2% 卷容量上限、删除预留与容量模式淘汰（A18，`9e77b1fa6` / `38f9cf445`）、`0055_search_keyword_postings.sql` 整数 `doc_id` 倒排（A10，`ed48495a1`，关键词表体积实测 `-81.8%`）、`PRAGMA auto_vacuum = INCREMENTAL`、worktree 跳过与 fd 剪枝；修复读 worker 时间戳秒转毫秒（B10，`f6b224bfb`），将统计计数、恢复分页与子树对账下沉至 deferred 读 worker 并增加开机热目录追赶。
- **浏览器工作区与生态运维**：2.5.2 现代浏览器工作区合入全局标签栏与 Phase 2 体验打磨（PR `#2195`、`#2218`），默认开关已调整为开启；`.github/workflows/sync-nexus-release-notes.yml`（PR `#2213` / `#2214`）落地并完成 `v2.4.14` 双语发布说明线上回写（run `45011852117`）；`local-system-ocr` 升级常驻 Rust helper 并以 `isNativeOcrAvailable()` 门控（PR `#2242`）。

## 2026-10-18

### core-app: 修复缓存页键盘所有权与分叉配置污染

- 渠道页的键盘组合函数在 KeepAlive 停用时解绑、恢复时幂等绑定，只拦截有回调的按键。真实浏览器对照确认：修前其他页面 Space 被吞、方向键仍触发旧页导航；修后原生按钮激活、离页释放、恢复单次导航与输入框按键均符合约定。
- Agent profile 通过 typed fork 请求只覆盖子会话。HomePage 不再先写源会话；真实 SQLite 回归验证父 settings、revision、messages 不变，非法锚点拒绝后全库快照不变。相关 30 项回归通过。
- 打包工具确认验收脚本移除旧权限胶囊、旧模型分组和动画层选择器。权限校验读取精确模式，不把 off 当 review；模型按 provider/model 身份选择。33 项脚本回归、42 项权限/模型组件回归通过；生产提交函数在真实浏览器的受控页面上验证 review 发送与 off 拒绝。该页面使用实际权限组件及受控 gateway，不是 packaged 完整验收。
- 最终定向验证 5 套件／105 项通过，CoreApp Node/Web 类型检查通过。未启动第二个 Electron，未停止用户 dev，未修改正式会话数据或发布。
- 只读实查本机官方 arm64 `2.4.15-beta.7`：Developer ID、deep strict codesign、Gatekeeper、公证、RSA 构建证明与物理 asar SHA 全部通过；截图/audio/OCR 原生资源实际存在。官方 manifest 同时列出 arm64/x64 DMG，但 beta.7 不含新的 atomic-swap helper，且相对 beta.6 的 `rollbackCompatible=false`；不能据此关闭新 OTA 源版本→目标版本及恢复验收。
### nexus: 供应商配置简化与协议推导模型

- 供应商表单由“协议”自动推导 vendor、authType 与真实 adapter 能力声明，不再手工维护能力多处同步；API Key 支持编辑页轮换，全新 UUID authRef 独立隔离，列表不泄漏内部存储引用。
- 上游模型拉取支持增量候选选择，不再覆盖现有模型列表；场景绑定固定代码产品功能清单，种子不钉死供应商默认模型并保留已有的手动路由配置。
- 补齐 `corebox.selection.translate` 与 `corebox.fx.*` 种子场景，缺少上游能力时对外显式呈现 degraded；92 项测试通过，ESLint 零警告通过。未修改生产 D1 数据库。

### core-app + nexus: 收敛插件存储云同步

- 插件普通存储新增 `storageSync.files` 精确 JSON allowlist；未声明插件保留 legacy 顶层 JSON 兼容，非法声明 fail-closed。同步快照携带插件与文件展示元数据，Dashboard 不再把内部 qualified name 当主标题。
- 大对象上传新增 item + logical version 幂等键；Blob 进入 staged/committed/orphaned/delete_failed 生命周期，Push 提交引用后才 committed，成功 Push 或同步握手后执行有界 best-effort 孤儿回收与 quota 对账。
- 新增 Blob `prepare` 预检，重复内容在发送文件字节前直接复用；超过 1 MiB 走 1 MiB 分块上传与按块复用，下载按 Manifest 重组，过期上传会话和无引用块纳入 GC。
- 旧版本 Blob 默认保留 24 小时并计入 quota 对账；Dashboard 增加 active/staged/orphaned/delete_failed/deleted 账单，插件文件按插件分组展示。
- CoreApp Node 类型检查、Nexus raw typecheck、CoreApp 同步回归 4 项、Nexus Pull 回归 4 项及相关 ESLint 通过。真实独立 tsx Blob smoke 被 Nexus `#imports` Nuxt 运行时别名阻塞，未冒充 Preview/R2 完整验收。

### search: 修复缓存键易失失效与对话消息全表扫描风险（C3 / C7）

- `buildSearchCacheKey` 显式过滤 `sessionId`、`requestId`、`timestamp`、`_traceId` 等动态键，并对 JSON 字符串 content 进行稳定结构化解析；10 项测试断言相同查询严格产出相同缓存键、序列化与激活顺序无关性。
- `searchConversations` 为消息正文检索引入最近会话窗口（默认 150 条会话），SQLite 查询计划从无界 `SCAN conversation_messages` 优化为通过 `idx_conversations_updated` 过滤候选会话并由 `idx_conversation_messages_thread` 索引按 `conversation_id` 检索；标题全量搜索保持不设限；17 项测试通过。


## 2026-10-13

### search: 新图片正常入库不再被旧补建堵住

- 图片向量事务已完成后，flush 尾阶段只确认 worker 原始终态，不再把旧 pending／processing 回写覆盖 completed；未成功生成图片向量时仍保持待处理，不伪报完成。
- 恢复队列按新文件（无进度）、重试（pending／processing）、旧图片补建分开独立游标，按页公平轮转。旧补建整页标记后溢出的任务只进入重试，不再堵住新文件；保留有界容量、部分页续跑、取消、版本 fence、模型就绪门禁和 45 秒冷却。
- 原狗图在正式 search 库由正常队列生成 1 行向量，正文 NULL、embedding 与 progress 均 completed、progress=100。真实 CoreBox 输入 `dog` 后原图默认第 1，当次 2026 ms；没有手动重加狗图、直接写向量或全库重建。临时固定窗口已恢复，证据不代表全局键盘焦点或生产打包验收。
- 图片完成覆盖回归已取得修前 4 条失败／修后通过，混合旧图分页已取得新图晚于旧图的失败基线；最终 5 套件／112 项、相关 ESLint、Node 类型检查和改动空白检查通过。覆盖三队列公平性、旧图溢出迁移、部分页、失败页重复排空、wrap、关闭和模型未就绪；不承诺任意图片即时入库。

## 2026-10-12

### search: 提高默认语义命中优先级

- 延迟语义结果不再把 0–1 相似度直接与普通排序分比较；复用既有完整排序管线，统一 usage、置顶和补全信号。文件语义贡献有界，精确文件名和文件主体名的匹配分仍更高。
- 未选择结果时，新语义命中可插到弱候选之前；不全列表重排，不跨过已有更强／同分项或置顶项。选择之后仍追加，保护选中项目和位置；普通晚到结果规则不变。
- 用户授权重启唯一 dev 后，真实 `a pet cat` 首屏显示含猫截图第 1、原猫图第 2，原先靠前的 `deploy.sh` 不再在它们之前；原生协议的 ↓ 选择原猫图。没有图片特判或文件名硬编码。Node／Web 类型检查及 5 套件／184 项相关回归通过；不代表生产打包验收。

### core-app: 正常启动发现本地模型，移除最近处理

- 本地模型支持固定平台用户数据目录下的受控安装记录，不再只依赖进程环境变量；平台／架构／版本与绝对路径严格校验，显式 helper 必须使用自己的 SHA，模型和 helper 启动前仍校验。缺失或损坏配置不自动下载、不借其他配置执行、不回退云端。
- 用户授权后，现有文本／图片权重和 helper 从临时目录无重复副本迁入稳定 Tuff 数据目录，唯一 dev 已正常重启。没有模型环境变量时仍可正常发现；原图沿正常局部链路写入正式向量，正文保持 NULL。正式语义读线程的 `cat` 排名第 1、相似度 0.7299；真实 CoreBox 当次在 854 ms 后追加原图，未承诺 UI 首位显示。
- 删除最近处理面板、按钮、历史快捷键、焦点状态、宿主事件与专用记录采集／保存；保留计算／换算／二维码预览、原复制执行路径和普通剪贴板历史。真实 Electron 的 `2 + 2` 显示 4，历史面板节点为 0，右侧历史栏已消失。
- Node／Web 类型检查、相关 ESLint、CoreApp 212 项和 Utils 51 项回归通过。无环境变量发现、错误配置拒绝、helper 校验、图片与文字同空间，以及 caller-owned 资产保留均有回归覆盖。
- 手动添加未变文件可局部补建：保留原行和元数据，在同一 Runtime mutation lease 内、仅内容授权开启时恢复旧跳过进度，再走现有 worker／SDK／单写者。既有后台让路用于手动请求，不扩目录、不伪造向量、不重建全库。
- 移除“已有 20 条字面结果就不做语义召回”的总数门槛，避免大量应用候选挡住图片；保留首屏先返回、取消、显式 Provider scope、目录规则和结果追加去重。最终 Node 类型检查及 4 套件／105 项回归通过，包含 25 个应用候选仍收到 SQLite 图片的实际消费者契约。


### search: 缩小前缀查询范围，隔离向量扫描与评分

- 前缀查询在字面量 LIKE 之外限定关键词索引范围。保留大小写归一、通配符转义和 Unicode 边界。FTS 使用显式 BM25 的原生 rank 游标，保留分数含义。
- 文件向量扫描、JSON 向量解码和相似度计算移入独立 semantic 读线程。每页 128 行，只返回每个文件胜出分段的 top-K；取消立即结束调用等待，并通过共享标记停止后续页面。关闭服务后，迟到模型结果不能重新创建读线程。语义查询不再额外发一次可用性探测。
- 当前源码实跑：真实 PNG 经 worker、repository、SDK／本地模型、split 单写者及数据库重开，再由独立读线程和实际 `semanticRecall` 返回原图。四个查询耗时为 47、14、11 和 9 ms，模型已加载。正式向量库只读扫描为 290 ms，隔离 Node 宿主的 10 ms 心跳最大间隔为 16 ms；这不是正式 Electron UI 的延迟测量。
- 12 个套件／211 项回归、Node 类型检查和相关 ESLint 通过。正式图片当次取证仍无向量；当前 dev 缺少图像 helper／模型环境配置。重启选择框超时不算授权，因此未重启用户实例，未改正式配置，实际 CoreBox 图片召回仍待配置生效后验收。
- 原有单元回归不要求临时 worker 环境变量。测试夹具按需在独占临时目录构建当前读线程，并在套件结束时清理；清空 `TUFF_SEARCH_READ_WORKER_TEST_PATH` 和 `NODE_PATH` 后，3 个套件／76 项回归通过。

### search: 接通受控图片语义索引与汉字短词召回

- 固定版 EmbeddingGemma 2 新增真实图片编码：同 revision 的 media 权重校验、单 helper 按需从文字升级、host-only 图像入口、32 MiB／16 MP 限制、规范 PNG 快照及取消清理；不会自动下载或把图片回退到云端。
- 图片复用内容索引授权、目录范围、低空间暂停及单写者；无伪造正文，缺图像模型时文字仍能索引。已有被跳过的支持图片从持久进度有界补齐，无需重扫磁盘。SQL 版本 fence 保留数据库秒精度，SDK 读取复核精确文件时间；关闭、删除、替换与取消不复活晚到向量。
- 汉字短词与普通 Latin 门槛分开；本地查询使用模型官方检索任务提示词。修复搜索会话先结束而丢弃迟到语义结果，首帧先返回，推理结果追加后完成；取消不等待慢模型。
- 真实 PNG 经实际 worker → repository → SDK／模型 → split 库 → 关闭重开 → `semanticRecall`，四个中英文查询均首位返回原图；图片 `content=NULL`、primary 向量为零，删除图片向量后不再召回。7 套件／202 项相关回归通过；设置中英文授权提示已在真实 Vue 组件中核对，未写用户 profile、未启动第二 Electron。

### search: 后台让路释放租约，剪贴板预览使用精确授权

- 正常前台抢占不再进入持久化失败／250 ms 重试分支。保留已经落盘的批次和发布、向量、完成阶段，活动写入结束后释放旧租约；真正空闲时由原 source gate 获取新租约恢复。取消、重置、空间暂停和晚到版本均有 generation／文件身份复核，真实 SQL 错误仍报告并按既有策略重试。
- 剪贴板 FILE 自动填入保留真实捕获 id 和准备好的缩略图。实际 `UnifiedFileTag` 不再直接请求外部原图；缺缩略图时等待 host-only 精确授权。同一次渲染的附件属性更新只发最终请求，切换／卸载后的旧响应不能设置图片源。
- 捕获文件授权要求内存证明、实时剪贴板记录、精确列表成员及普通规范文件，伪造数据库来源、手工写入和历史应用均不能授予权限。协议消费复核 canonical path、符号链接与过期时间；错误 token 不因路径位于允许根而回退放行，未扩大 Library 白名单。
- 打开方式的应用元数据／图标写入回到 primary app catalog，避免扫描没有 `bundleId` 的大型 search 库及跨库同 id 写错图标。真实双库只读探针：原方法首次 1508 ms 且找不到应用；修正后单 JOIN 首次 3.35 ms，重复 0.25–0.44 ms 并返回真实应用。此数据不代表所有主线程卡顿都已消失。
- 实跑证据：实际 SourceGate＋Runtime＋临时 SQLite 在前台活动期间释放旧租约，允许 exclusive 操作，空闲后以新租约完成；pending／inflight 归零，正文 pending／completion 各写一次、向量调用一次，没有失败告警。真实浏览器 Vue 标签缩略图解码成功，授权等待期间原图 GET 为零，旧授权被忽略。隔离 Electron 的生产 tfile handler 对合法 PNG 返回 200、字节一致并真实解码；裸路径、错误／过期 token、允许根下错误 token及符号链接替换均为 403。
- 未启动第二个完整 Tuff dev，未写用户 profile。上述浏览器是实际组件加受控传输状态，协议是隔离 Electron 主进程；不把这些证据冒充已在用户旧主进程中热替换运行。01:21 的全部未归因卡顿仍需持续观察。
- 联合回归：CoreApp 13 个套件／338 项、共享 flush 2 个套件／28 项通过；涉及取消、旧租约移交、新租约恢复、真实 SQL 错误、跨库同 id、捕获来源、防伪路径、符号链接、过期授权与实际 Vue 竞态。相关包 ESLint 通过。
- Node／Web 类型检查通过；测试夹具的 worker 可选 `contentHash` 已按持久化边界归一为 `null`，对应 31 项 runtime 回归复跑通过。所有临时验证脚本及自建 renderer／Electron 已收尾，未提交或推送。

## 2026-10-11

### search: 验证 PDF 分段与本地语义召回，防止晚到向量复活

- PDF.js 按真实页解码，代码按真实行分段；正文分段随文件持久化，召回用分段 hash 返回页码/行号、摘要与 UTF-16 高亮。浏览器公共 barrel 只导出 parser 类型，避免加载 Node 解析器。
- 固定版本 EmbeddingGemma 2 本地 runtime 校验 helper/model hash 与向量空间；SDK 保留 quota/audit，本地推理失败不转云。向量发布的共享库路径使用原子 batch，split 路径在事务内复核正文/mtime/size，防止关闭正文后的晚到结果恢复向量。
- 真实四页压缩 PDF → 实际 mapper/repository → 本地 768 维模型 → split 库 → 关闭重开 → `semanticRecall` 已断言第 4 页 hash 与宠物条款；关闭正文后的 public policy 经 repository 清掉正文/chunks/向量且保留目录元数据。真实查看器 Skim 读回页码 4/4，Zed 独立窗口状态栏为 50:1；均只操作临时样本。
- 对话失败卡片显示错误代码、详细原因和重试，缺详情时明确显示 `UNKNOWN_ERROR`；已在真实 HomePage Vue 组件的浏览器隔离状态样本中验证，原因文本使用正文尺寸。未复现用户正式会话的上游失败原因。
- packaged helper、正式安装版配置、Windows/Linux 原生运行与媒体多模态不由这些隔离证据证明。没有提交或推送，也没有启动第二个 Tuff Electron 或修改正式 profile。

### search: 正文索引增加设备容量保护

- 正文确认、启动、解析和批写之前检查真实索引卷的可用空间。低于 2 GiB 暂停，恢复至少需要 3 GiB。检测失败或实际 `SQLITE_FULL`／`ENOSPC` 也停止准入，避免短周期重试。开关意图与已有目录、正文和向量保留，不自动删用户数据。
- 正文先保存持久 `pending`，发布和向量工作完成且最后容量检查通过后才标记完成。恢复复用原调度器；关闭时销毁新增轮询。已开始的模型请求不能由现有 SDK 中断，但不会继续下一段或把低空间下的结果落库。
- 文件索引设置显示暂停原因、可用和要求的 GiB。配置写入本身满盘时，不假称开关已保存，显示专用容量反馈。真实卷只读探针与 1.12 GiB 条件探针已验证，浏览器实际设置组件保留开启状态并显示空间警告；未重新启动用户 dev 或重现满盘写入。
- fsearch 与现有 parser/FTS 已用同一 98 个文本样本比较。fsearch 正文候选段更轻，但不保存正文、不提供 PDF/OCR 或向量检索。完整 Engine 的全盘扫描、忙等和吞写入错误仍不能直接接入；本轮没有替换搜索后端。
- 验证：CoreApp 容量、调度、恢复、向量、设置组件与启动回归 12 个套件 / 144 项通过；共享 flush runtime 与字段投影 28 项通过；Node/Web 类型检查、相关包 ESLint 和只读容量 smoke 通过。关闭后配置写入被拒绝的实际按钮验证保持 `aria-checked=false`，不会假称开关已保存。

## 2026-10-08

### voice: remove the floating ball and the Assistant handlers nothing called

- 删除语音输入浮球：语音输入只剩 Fn/Ctrl 唤起的底部居中听写胶囊，位置、按钮与动效不变。主进程不再在启动时创建 dock 窗口、不再由设置显示它，会话结束一律隐藏；浮球的定位、拖动、位置持久化与 `openVoicePanel` / `updatePosition` 处理一并删除。此前 VoiceDock 收起时总渲染浮球，而主进程先显示窗口再通知打开，所以即使关着浮球，按 Fn 也会先淡出一颗球；这条路径随之消失。
- VoiceDock 收起时只保留一个不做动画的空占位：`out-in` 只在两个带 key 的子元素同一次渲染互换时排队，没有它，退场中再按 Fn 的新胶囊会挂在旧胶囊下方、落到窗口外。对应测试在去掉占位时失败。
- 智能设置页移除「Assistant 悬浮入口」整组（启用开关、浮球开关、唤醒词占位）；`assistant`、`voiceWake` 设置保留，供语音输入旧配置迁移读取。
- 删除 7 个无发送方的 Assistant 事件与处理函数（`submitText`、剪贴板图片翻译、截图显示器列表/区域选择/复制/保存/翻译），连同 `@talex-touch/utils` 中的事件、payload 类型与 `floatingBall` 设置默认值和主进程规范化（`getRuntimeConfig` 随后迁入 `voice` 命名空间，见下一节）。Assistant 主进程模块 1578 → 652 行，测试改名为 `module.voice-dock.test.ts`。
- 可见证据登记表退役 `assistant-floating-ball-entry` 与 `assistant-screenshot-translate`，删除依赖浮球的三个采证脚本及其 package scripts；2026-06-24 的历史报告保留。中英文各删除 111 个无读取方的 Assistant 文案。TODO-AI、Evidence Matrix、悬浮助手 PRD 与两份工程规范已同步。
- 验证：CoreApp node / web typecheck 均 0 错误；改动文件包内 ESLint（core-app、utils）通过；core-app 相关测试 **19 files / 225 tests** 与 utils `transport-domain-sdks` **51 tests** 通过（verifier CLI 测试依赖 `corepack pnpm`，本机 PATH 缺 corepack，经转发到已装 pnpm 的 shim 运行）。用户 dev 实例的 VoiceDock 渲染层已热更新为无球版本；主进程改动需重启 dev 后生效，真机 Fn 复核尚未进行。

### voice: migrate what the floating ball left behind

- dock 自身的接线：运行配置事件从 `AssistantEvents.floatingBall.getRuntimeConfig`（`assistant:floating-ball:get-runtime-config`）迁到 `AssistantEvents.voice.getRuntimeConfig`（`assistant:voice-panel:get-runtime-config`），主进程与渲染端同仓发版。窗口选项去掉球的 56 最小尺寸和旧文字面板的 520×300，尺寸只由 Assistant 模块的 360×148 画布决定。dev 实例渲染层已热更新而主进程未重启时会把语音输入报为关闭，重启即恢复。
- 存储迁移：app-setting 规范化在语音输入迁移之后删除 `floatingBall` 和 `assistant`（浮球总开关），与既有的 `voiceRecognition` 清理同处；`assistant` 退出默认值，Assistant 模块不再补建它。`voiceWake` 属于唤醒词功能，保留。
- 截图会话入口去掉 `assistant`（只有已删的区域选择使用）；`return-resource` 完成模式仍由插件 ScreenshotSDK 使用，保留。
- 退役 `assistant.voice` 受信入口：主进程上下文执行与插件宿主（子进程请求校验、宿主服务）只接受 `corebox.ai-ask/corebox`，插件侧上下文 owner 只认 `corebox`；touch-intelligence 不再采用 `assistant` owner，旧式一次性上下文按普通 CoreBox 提问执行。宿主侧 Home 对话的 `owner=assistant` 与已存会话不受影响；上下文入口证据校验去掉 `assistant`。
- 文档：voice-session 契约、插件运行时安全、quality-guidelines（浮球显示器恢复改写为 Voice Dock Display Recovery）、ContextHygiene 集成表与 Nexus 启动链路参考（中英）同步。
- 验证：CoreApp node / web typecheck 均 0 错误；改动文件包内 ESLint（core-app、utils、packages/test）通过，touch-intelligence 在根配置下 0 问题；core-app 相关测试 **27 files / 351 tests**、utils `transport-domain-sdks` **51 tests**、`packages/test` 插件套件 **78 tests** 通过。插件新断言对旧插件做过阴性对照（失败），Nexus MDC 围栏与中英一致性检查通过。

## 2026-10-05

### terminal: unify the frontend component and main-owned PTY lifecycle

- 新增 TuffEx `TxTerminal`，网页和 Electron 共用 ANSI/Unicode 显示、只读日志、容器适配和宿主主题。组件仅在客户端加载 xterm.js，进程执行保留在主进程。
- 通用终端与 AI CLI 复用真实 `node-pty` 会话核心和可信 owner；typed SDK 使用创建关联标识处理取消与丢失回执。关闭等待原生退出后才释放进程监听和原生会话 lease；插件输出按具体 sender 和当前 activation 定向通知。
- 迁移 AI CLI、插件日志、环境检测和显式安装终端，删除旧管道 manager、touch-sdk `Terminal`、`InteractiveTerminal` 和 `LogTerminal`。只读日志不启动 shell，安装组件挂载不执行命令。Ghostty 仅进入长期待办。
- 本机真实浏览器已覆盖输入、只读、日志切换/清空、主题、resize 和卸载。隔离 Electron 的生产 transport/module/preload 与真实 PTY 已覆盖 TTY、输入、Ctrl+C、进程 resize、完整 48,000 字符输出、跨窗口拒绝、关闭/窗口销毁清理及无副作用显式命令；Windows/Linux 运行验收未执行。

## 2026-10-02

### nexus: remove the admin AI agent runtime left behind by the retired pages

- 10-01 删掉了 Tuff AI 工作台与对话探针页面，本次删除只为它们服务的服务端：`/api/admin/intelligence-agent/*`（13 个在线 handler + 3 个 orchestrator 410 桩）、`/api/admin/intelligence/chat`、`/api/admin/intelligence-lab/*`（10 个 410 桩）与 `/api/admin/analytics/intelligence`。这些 URL 现在与任意不存在的 `/api` 路径一样返回 404：410 桩指向的迁移目标已不存在，全仓也没有调用方。
- 删除 `intelligenceAgentGraphRunner`、`intelligenceAgentRuntimeBridge`、`tuffIntelligenceRuntimeStore`、`tuffIntelligenceLabTools`。`tuffIntelligenceLabService.ts` 按可达性裁掉 58 个不可达声明（5,059 → 2,079 行，存活声明行数不变），保留 v1 invoke/stream、积分模型列表、文档助手与渠道检测共用的入口。`intelligenceStore.ts` 去掉 Prompt Registry 段、prompt 两表的建表语句与 `listRuntimeAudits`，审计与 IP 封禁不变。
- 分析页 AI 面板随其唯一的数据来源一起下线：数据分析收敛为六个面板，旧链接 `?section=intelligence` 回落到概览。中英对称删除 `dashboard.intelligenceLab`、三个退役菜单键、`sections.analytics.intelligence.*` 以及只供该面板使用的文案。Nexus 不再声明 `@langchain/langgraph` 与 `@talex-touch/intelligence-uikit`；锁文件只少了 Nexus importer 的这两条记录，包集合不变。
- D1 中 prompt registry/bindings 与 runtime sessions/traces/checkpoints 五张表及其数据原样保留，只是不再有代码读写；删表需另走受控脚本。审计动作标签与 `packages/utils` 中的公共类型保留。
- 三个守卫的负控自 10-01 起读不到已删页面、直接返回而无法失败。现在改读冻结的已上线修复版本 fixture，样本缺失时测试失败；把原问题注回样本后三者均失败。
- 验证：Nexus vitest **248 files / 1873 tests** 通过（清理前 255 / 1902，差额全部来自删除和裁剪的测试）；guarded typecheck（app/server 正控各报 1 个错误）、改动文件零警告 ESLint、API 路由树、MDC fence、文档双语一致性与 `git diff --check` 均通过。在 worktree 本地实例上，18 个保留接口探针在清理前后的状态码、响应形状与错误码一致。真实浏览器（ego）中，数据分析的中英文六个面板逐一可打开，`?section=intelligence` 回落到概览，且只请求 analytics / versions / geo 三个接口。

## 2026-10-01

### release: reconcile beta.56 publication gates

- `devalue` 从 5.8.1 更新至 5.9.3，修复 GHSA-j22f-vq7h-c4qm、GHSA-mcm9-63f2-9j32 和 GHSA-x5rw-q4pp-hg5g；仅更新锁文件中的该依赖，未放宽生产审计 allowlist。实际 5.9.3 包的循环引用、Date、Map、字节视图与异步序列化 smoke 通过，共享内存被拒绝。
- TuffEx 当前源码版本推进到 0.6.3，补齐 StreamElement、StreamText 的生命周期与双语变更索引，源码导出总数为 166。已发布 npm 0.6.2 不回填新组件；本轮只发布客户端 beta，未独立发布 npm。
- Windows CoreBox Everything 探针的默认 profile 使用既有允许的 portable `/tmp` 根。Windows 原生系统 temp 可能位于 home 内，仍按既有保护拒绝；不把任意 `RUNNER_TEMP` 加入允许目录，不绕过 home、ownership 或 symlink 保护。此修正仅影响外部验收脚本，不改 beta.56 已打标签的客户端字节。

## 2026-09-30

### nexus: consolidate the local administrator console

- 实际后台页面统一使用 `AdminPageShell` 的紧凑标题、操作区、筛选区和正文；去掉重复一级标题与页面描述。评论收敛为 `/admin/reviews?tab=plugins|docs`，两类列表使用 TuffEx 表格和真实分页；实验场、对话探针及其旧页面别名退出导航，底层 AI API 保留。
- 用户列表去掉卡片与“全部用户”标题，补头像、邮箱前缀名称兜底及详情/编辑/更多；订阅与积分流水按用户独立展示。管理员删除复用原生 30 天恢复流程，确认输入仅接受完整邮箱字符串，保留财务流水并撤销临时凭据/设备/API Key。
- 激活码页面只保留列表、搜索/套餐/状态筛选和分页；生成移入添加抽屉。数据分析收敛为七页签，使用量及版本地域并入概览，四张 KPI 与骨架只在概览显示。
- 要闻抽屉恢复 TuffEx 自动层级分配，去掉封装层旧 `1998` 默认覆写；原生标题不再重复，桌面宽度改为 `640px`。真实浏览器验证抽屉高于导航、内层下拉高于抽屉；窄屏底部抽屉表单/底部按钮无横向溢出，未保存原要闻。
- 本地 D1 加入明确演示前缀的渠道、场景、用量、健康、用户与遥测数据；在线备份存于私有 `/tmp` 目录。原 provider/capability/scene/binding/auth-user 记录写前写后保持一致，系统场景不引用演示渠道，演示身份均未启用。
- 自动核验：七个行为套件 **105/105**、中英词条覆盖 **12/12**、guarded Nexus typecheck、改动文件零警告 ESLint、API 路由树通过；真实本地 SQL 过滤分页无重叠。服务重载后验证空间登录态失效，完整后台交互/截图复验尚待本地管理员登录；未部署、未提交、未推送，不把自动检查写成全量 UI 验收。

## 2026-09-13

### voice: complete signed cloud-delivered Nexus routing packs

- `voice-provider` 作为独立 typed Catalog pack 落地：RSA-signed manifest 绑定 A256GCM ciphertext digest/encryption metadata，登录态 no-store key route 按 `type/packId/version/keyId` 返回每包 DEK；CoreApp 验签/解密后清零 key buffer，经 SQLite 原子 import/activate/rollback。登录后一次同步不进入启动关键路径；未登录的手动 check/sync 在网络前以 `CATALOG_AUTH_REQUIRED` 阻断，status 与本机 rollback 保持可用。
- main-owned runtime 在每次采集前冻结 active descriptor/model，拒绝过期、sdkapi 过新、协议/transport/auth/body 不兼容、非 Nexus 同源 endpoint 和模型不匹配；端点/allowlisted headers/max bytes/duration/deadline 可下发但只能收紧本地 20 MiB/600 s/10 min 与 buffered 7.5 MB 硬上限。无 active pack 保留内置 Nexus buffered route，三个既有直连语音协议不变，未增加下载代码执行。
- Catalog 明确定位为声明式交付平面而非脚本引擎：后续云控类型复用签名/envelope/lifecycle，但必须随客户端交付独立 typed normalizer、persistence adapter 与 runtime consumer。云控不能开启本机可选能力；语音输入 fresh/malformed default 均为 off，Settings 明示“默认关闭/已手动开启”。CoreApp 内置协议与 Nexus 中英文 Terms/Software Agreement 已披露登录态云控、无下载代码/凭据及本机退出方式。
- 验证：CoreApp **16 files / 184 tests**、shared **8 files / 172 tests**、Nexus catalog/key/policy **5 files / 67 tests**、builder/migration **2 files / 14 tests** 均通过；精确 feature-tree snapshot 通过 CoreApp node/web、Nexus typecheck、TuffEx + Electron build、签名/迁移门禁。真实 TuffEx switch/tag harness 以可见几何与命中测试证明“默认关闭”切换为“已手动开启”；本地 Nexus policy API 返回中英文云控协议。共享脏树单独存在未提交 Charts 的 d3/duplicate-TxGrid web typecheck 红项，本提交不包含。真实付费 Provider、Production 配置及已激活客户端远程强制撤回不在本地证据内。

## 2026-08-20

### catalog: record the CatalogService completed/open boundary

- R8-F CatalogService MVP 的服务契约复核通过：pinned RSA 信任根拒绝 manifest 自带密钥，pack URL 由签名字段重新推导为内容寻址，归一化与验签在任何 mutation 之前 fail-closed，导入经 DB write scheduler 串行化且失败原子，activate/rollback 仅在持久化提交之后重建 official registry。catalog 6 个套件 38/38、`plugin-localization-channels` 12/12、`packages/utils` i18n 4 个套件 36/36 通过，双 typecheck 与两包各自的 eslint 均干净。
- **触发面未接出**，这是本次记录的重点：除启动时 seed/activate 内置 pack 外，`checkUpdates` / `downloadPack` / `importPack` / `activatePack` / `rollback` 在运行中的应用里没有任何调用方，`getCatalogService()` 在 catalog 模块之外零调用方，诊断状态算得出来但没有出口。三者都与 PRD 的 Scope Boundaries 一致（不做 Settings UI、不做自动轮询），不是缺陷 —— 但「done」在这里的含义是服务契约成立，不是用户可以更新 catalog。
- 任务 PRD 引用的 `.spec-workflow/specs/catalog-service-mvp/requirements.md` 在 git 历史中从未存在，已改为指向 [`engineering/catalog-service-boundary.md`](../../engineering/catalog-service-boundary.md)。

## 2026-07-27

### search: record Windows Everything packaged backend evidence

- Hosted Windows run `29628880312` passed the SDK, CLI fallback, unavailable-state, package/native, focused-test, artifact-upload, and cleanup gates. Redacted evidence records 200 non-empty samples per backend: SDK P50/P95 `2/3ms` and CLI P50/P95 `8/9ms`.
- The packaged self-check resolved Everything `1.4.1.1032` through `sdk-napi`; wrapper, resource manifest, and native addon identity were verified without storing queries or paths.
- Packaged CoreBox result/empty/degraded UI captures, attachment to the Windows acceptance manifest, and the strict UI gate remain open; backend/package evidence does not close interactive acceptance.

### coreapp: harden application-icon self-healing and resource boundaries

- Identity-based cache recovery, bounded AppProvider batches, and retryable icon persistence restored real-profile icons without using icon-only FTS mutations; the final profile reduced stale temp pointers from 41 to 0 and held 11 main database descriptors instead of the captured 486.
- Darwin extraction now uses the main-thread AppKit path writer and returns only `{ path, width, height }`; renderer bytes stay on the allowlisted `tfile` data plane. An isolated profile hydrated 227 misses, and five native processes completed 625/625 writes without a new `SIGTRAP` or `EXC_BREAKPOINT` report.
- This is real-profile/local packaged evidence. An official-attested N+1 release with native trust `pass` remains open and is required before claiming release closure.

### release: close exact beta.19 Gate E integrity evidence

- Published `v2.4.13-beta.19` passed formal `gate-e --strict` with `result: pass` and exit code `0`; the exact source is the [published release gate contract](https://github.com/talex-touch/tuff/blob/0ca5b37b8c4a8e177b6dc0ac06f30e51c5ea748e/.trellis/tasks/archive/2026-07/07-21-07-20-align-published-release-gates/prd.md).
- The gate observed remote bilingual notes, the three-platform preferred manifest/Nexus matrix, full GitHub inventory, download URLs, SHA-256, rollback/latest status, and the assets' configured `signatureUrl` payloads. The additional Linux DEB and its `.deb.sig` remained inventory-only rather than a second preferred artifact.
- This production result is scoped to beta.19. Stable `v2.4.13`, CoreApp install-time pinned-key verification, and OTA lifecycle acceptance require their own evidence.

### ota: land the governed lifecycle and keep host acceptance open

- OTA discovery/security, SQLite `app_update_attempts`, revisioned lifecycle snapshots, typed quit/install coordination, manifest v2 rollback metadata, native-trust projection, and ready-only notification/click contracts now share one fail-closed path.
- Focused suites and isolated packaged macOS Settings/check smoke cover the source and unsigned-package behavior; Windows/Linux remain static-only where no real host runtime was executed.
- Official-attested N+1 macOS ready→click→replace→health/recovery timing, exact N/N-1 compatibility, Windows/Linux real-host handoff, and profile compatibility remain open. Gate E or local packaging does not close them.

## 2026-07-17

### search: fail closed until storage hydration and onboarding admission

- `StorageModule` now owns explicit `pending / ready / failed` readiness, a single-flight wait primitive, and low-sensitivity subscriptions. Readiness becomes `ready` only after startup migrations and app-setting warmup; initialization failure publishes terminal `storage-init-failed` before module rollback.
- A shared `OnboardingGate` maps readiness and `beginner.init` to `allowed / blocked / degraded`. Search provider loading, automatic indexing/maintenance, direct SearchCore execution, and CoreBox shortcut/search entrypoints no longer infer consent from a storage read failure.
- Blocked/degraded CoreBox activation reuses the existing main/onboarding surface. Recoverable app-setting reads can be retried; distinct decision delivery plus existing provider/runtime single-flight guards prevent duplicate service starts.
- Verification: 8 focused files / 37 tests, changed-file ESLint, CoreApp Node typecheck, and a direct pending→blocked→allowed→recoverable-degraded→allowed→terminal-degraded state-machine smoke passed. No SQLite schema, FTS, `scan_progress`, or real-profile data changed.

## 2026-07-16

### chore: converge Trellis task and documentation state

- Audited every active task against `task.json` status and PRD checkboxes. Archived 45 completed tasks with `task.py archive --no-commit`—44 prior completed/checklist-complete tasks plus this convergence task after verification—leaving only nine genuinely open tasks.
- Retained only genuinely open work. Every retained task has one assignee plus `meta.nextAction`, `meta.blocker`, and `meta.evidence`; LP-03 returned from misleading `in_progress` to `planning`, while the concurrent file-filtering implementation remained untouched.
- `TODO.md` is now the sole global execution order. INDEX/README navigate, Roadmap expresses stage relationships, task PRDs own local contracts, and CHANGES/reports own completed evidence; live task counts, branch, HEAD, worktree, and package-version snapshots are not copied into long-lived docs.
- No git commit or push was created by the archive wave.

### nexus: make large sync pushes bounded and atomic

- `pushSyncItemsV1` validates the full payload, bulk-preloads item/oplog state through bounded `json_each(?)` chunks, preserves `updated_at + device_id` conflict precedence, and guards the D1 paid-plan query budget.
- Oplog inserts, materialized item upserts, authoritative live quota reconciliation, and session cursor updates now commit in one D1 `batch()` transaction. The push route no longer applies a separate post-commit quota delta.
- Focused regression is 13/13 and covers 1,001 items, duplicate `op_seq`, null/lower/higher device ties, tombstones, quota reconciliation, handshake/pull, and forced rollback. Scoped ESLint and Nexus typecheck pass.
- Local Miniflare produced oplog/item/quota `1001/1001/1001` and all-zero rollback. After explicit approval, isolated Preview D1 tables reproduced 1,001-row consistency, full failure rollback, and tie-break semantics; cleanup left no prefixed tables and production D1 was never accessed.

### search: make usage statistics single-writer and repair historical pollution

- `UsageSummaryService` no longer replays retained `usage_logs` into `item_usage_stats`; periodic maintenance still rebuilds time distributions and performs retention cleanup. `UsageStatsQueue` and its initialization fallback are now the only incremental writers.
- Root cause was identity loss, not universal same-PK duplication: `usage_logs.source` stores source type, so replay created `application:<item>` / `file:<item>` phantom rows; only id=type providers had direct count amplification.
- Data migration `0027_usage_stats_single_writer_repair.sql` deletes a source-type row only when a provider-aware sibling exists, and only lowers execute counts above `usage_summary.click_count`. It preserves under-counts, rows without summary, search/cancel counters and timestamps; replay is idempotent.
- Verification: 3 focused files / 4 tests passed, scoped ESLint and CoreApp node typecheck passed, source-read-only migration readiness reported `ready` with journal/SQL parity, and a temporary database smoke kept execute count `1` across execute→flush→maintenance.

### docs: consolidate the stabilization source of truth

- 文档入口收敛为四层：`docs/INDEX.md` 导航、`docs/plan-prd/TODO.md` 两周优先级、Trellis 实时任务状态、Evidence Matrix / reports 完成证据；退役 dated `Current-Execution-Plan` 的 live SoT 身份。
- 文档盘点先锁定了 usage 数据污染风险；随后代码修复进一步纠正机制为 source-type phantom rows + 少数 id=type 直接放大，并由上方单写者/保守迁移切片关闭。
- P0 subsequently closed Usage integrity, Nexus atomic sync, and Trellis task/document convergence; current ordering is no longer repeated in this historical section and is read only from `TODO.md`.
- 根 README 移除缺失的 `shots/*` 图片引用，改用动态 release badge、可点击文档入口和真实的跨平台成熟度说明；活跃规划文档不再手工维护版本、HEAD、分支或 dirty worktree。
- 验证：20 个改动文档的本地相对链接均可解析，AI docs contract verifier passed；未把 focused/local-only 证据升级为 packaged/production 完成。

## 2026-07-13

### assistant: route VoicePanel through governed provider ASR

- typed `assistant:voice-panel:transcribe-audio` 现在承载内存音频 data URL、MIME、时长和语言 hint；Assistant 主进程在任何 provider work 前 fail-closed 拒绝 disabled、格式不匹配/非法、超过 5 MiB 或超过 30 秒的请求，不记录或持久化原始音频。
- VoicePanel 以 `MediaRecorder` 作为短语音主路径，用户停止或 30 秒上限后只通过 `tuffIntelligence.audio.stt` 调用现有 provider registry，并绑定 `caller=core.assistant.voice-transcribe`；成功保留 transcript/language/confidence/provider/model/latency/trace，失败保留 canonical code/reason/recovery。
- MediaRecorder 不可用或 provider 转写失败时复用现有 Web Speech；renderer 统一回收 tracks/recorder/recognizer/timer，隔离 stale callback，失败 recognizer 和 pending restart 均可单击重新进入 provider 录音，重试时清理旧错误恢复动作。中英文录音、转写、fallback 与恢复文案已同步。
- ASR PRD、TODO、AI execution plan 与质量基线已改为 `Cloud Short Voice Slice Landed`，明确本地 `whisper.cpp`、`local-only/cloud-only/auto`、artifact lifecycle、长音频/streaming 与 packaged 真 provider success 仍开放。Focused verification：Assistant 3 files / 87 tests、CoreApp node/web typecheck、scoped ESLint、`electron-vite build` 与 `mise run ai-docs:dev` passed；current built Electron 以受控音频流实测 recording -> typed ASR -> canonical provider-unavailable recovery -> Web Speech fallback -> provider retry，未把无真实 provider 的 failure smoke 写成转写成功。

### intelligence: fail closed when quota verification is unavailable

- Intelligence SDK 不再在 quota storage/check 异常时返回 `allowed: true`；统一抛出稳定 `QUOTA_CHECK_UNAVAILABLE`，保留原始 cause，并提供独立 reason/recovery。caller-scoped `invoke()` / `stream()` 都在 provider 选择与执行前阻断，正常 quota deny 语义不变。
- Assistant screenshot 的 OCR/text fallback 两阶段统一传递 `caller: core.assistant.screenshot-translate` 与稳定 source，补齐 host fallback 对 Intelligence quota guard/audit 的归属；不再因只写 source metadata 而绕过 caller-scoped 配额校验。Focused verification：Assistant screenshot translate 1 file / 23 tests 与 CoreApp node typecheck passed。
- `@talex-touch/utils` 新增共享 `IntelligenceErrorCode` / runtime guard，CoreApp normalizer 不再维护第二份 union；CoreBox image scene 与 Assistant clipboard/screenshot response 透传 typed `code/reason/recovery`，semantic scene failure 仍可进入 OCR/text degraded fallback，并记录 `IMAGE_TRANSLATE_<code>`。
- VoicePanel 复用统一 AI recovery classifier 展示本地化登录、quota verification、provider/model/permission/network 恢复；`INVALID_REQUEST` / `UNKNOWN` 显示通用失败但不提供误导性的 Intelligence settings 动作。Focused regression：6 files / 127 tests passed；CoreApp node/web typecheck、TuffEx build 与 `mise run ai-docs:dev` passed。
- Official `touch-intelligence` error normalizer 现在保留 canonical shared codes，message fallback 也区分 quota exhausted / quota verification、capability / model、network 与 invalid request；不再输出 plugin 私有 `AUTH_REQUIRED` / `QUOTA_EXCEEDED` 别名。
- CoreBox result signal reason/tone/action 覆盖 canonical AI failures，并为 quota verification、network、invalid request 提供独立中英文恢复提示。Focused verification：plugin 1 file / 63 tests、CoreBox source metadata 1 file / 19 tests、plugin packaged build、CoreApp web typecheck、TuffEx build 与 `mise run ai-docs:dev` passed。
- Nexus Intelligence token SSE error frame 新增 canonical `code/message/reason/recovery`；server 将 H3 nested code、credits/provider quota 与常见 provider failure 统一归类，quota verification 优先于 generic 402/429 quota。CoreApp NexusProvider 在首 delta 前和可见 delta 后均保留 typed Error 字段，legacy message-only frame 不虚构 code。Focused verification：Nexus normalizer + real Response endpoint 2 files / 26 tests、CoreApp NexusProvider 1 file / 8 tests、CoreApp node / Nexus typecheck 与 `mise run ai-docs:dev` passed；Nexus typecheck 保留既有 vue-router Volar subpath warning。
- Nexus Intelligence `/invoke` 现将 auth、invalid request、permission、quota、unsupported、provider unavailable、quota-check unavailable、network 与 unknown 失败映射为稳定 HTTP status + canonical body；CoreApp network SDK 的 `NetworkHttpStatusError.responseData` 保留解析后的非 2xx body，NexusProvider 恢复 typed Error，同时 retry/cooldown 仍把请求计为失败，malformed legacy body 不被误分类。Focused verification：shared network 1 file / 1 test、CoreApp network + NexusProvider 2 files / 15 tests、Nexus HTTP + SSE 3 files / 41 tests、CoreApp node / Nexus typecheck 与 `mise run ai-docs:dev` passed；Nexus typecheck 保留既有 vue-router Volar subpath warning。
- Dashboard Agent continuous SSE 新增真实 `Response.body` 分块 smoke：首事件在 graph completion 前可读，后续事件与唯一 done 有序到达，并锁定 `text/event-stream`、`no-cache, no-transform`、`keep-alive` headers。同步纠正文档中当前仓库不存在的 historical `/api/chat/sessions/:sessionId/stream` 与 `fromSeq + follow` 声明；现行入口为 `/api/admin/intelligence-agent/session/stream`，历史 trace 使用 `fromSeq + limit`。Focused verification：Nexus 1 file / 1 test 与 `mise run ai-docs:dev` passed。
- Admin Intelligence analytics 修复 runtime audit source 漂移：current writers 的 `intelligence-agent-runtime` 与 legacy `intelligence-lab-runtime` 现在同时进入 selected-days status/recovery summary，避免 7 天面板漏掉当前 Agent runs。长期 backlog 同步退役当前仓库无 producer 的 `AIAPP_STRICT_MODE_UNAVAILABLE` label，并明确后续告警应基于 canonical `errorCode`。Focused verification：Nexus store 1 file / 1 test、targeted ESLint、Nexus typecheck 与 `mise run ai-docs:dev` passed；Nexus typecheck 保留既有 vue-router Volar subpath warning。
- 修正文档对 `video.generate` 完成度的低估：当前仓库从 capability type、payload/result、typed SDK、provider adapter、异步 job 生命周期到 UI/e2e 均未实现，并非只缺“真实 Provider runtime”。长期计划改为先确定 provider + job status/progress/cancel/artifact + quota/audit 合同，真实成功路径成立后再公开 SDK，避免交付永久 unsupported 的空入口。Focused verification：repo-wide capability/runtime search 与 `mise run ai-docs:dev` passed。
- Default Nexus 不再广告/首选绑定尚未实现的 `audio.tts`：fresh shared defaults 移除 capability 与 binding，persisted Intelligence config 同步清理 stale provider capability/binding；OpenAI/SiliconFlow TTS 保持不变。修复 UI/SDK 把 Nexus TTS 标为 available 后，server 在模型调用前稳定 unsupported 的假阳性。Focused verification：CoreApp config 1 file / 10 tests、scoped Core config ESLint、Tuff Intelligence build、CoreApp node/web typecheck（含 TuffEx build）与 `mise run ai-docs:dev` passed；legacy generated Intelligence type surfaces 仍有既存全文件 style debt，本批不声称其 ESLint passed。
- Network SDK 的非 2xx response body capture 改为 least-privilege opt-in：`NetworkRequestOptions.captureErrorResponseData` 默认 false，shared/CoreApp network path 均只在显式启用时解析并挂载 `NetworkHttpStatusError.responseData`；未启用时取消 body 且仍按 status failure 进入 retry/cooldown。Nexus `/invoke` 是当前唯一 opt-in consumer，typed canonical failure 保持不变。Focused verification：shared network 1 file / 2 tests、CoreApp NetworkService + NexusProvider 2 files / 16 tests、CoreApp node typecheck、scoped network-core ESLint 与 `mise run ai-docs:dev` passed。
- Nexus guest auth preflight 从 plain `Error('NEXUS_AUTH_REQUIRED')` 升级为 canonical typed failure：普通 invoke 与 token stream 都在零网络请求下保留 exact message/code、稳定 reason 与 recovery，直接 provider caller 不再依赖下游 message inference。Focused verification：CoreApp NexusProvider 1 file / 11 tests 与 node typecheck passed。
- Admin Intelligence selected-days analytics 新增 canonical `errorCodeDistribution` 与 recent-run `errorCode`：兼容 explicit code 和 legacy message-only runtime audit，复用 shared normalizer，排除 success contamination，并只返回 code/count，不泄露 raw provider error message/stack。Focused verification：Nexus analytics 1 file / 1 test、targeted ESLint、Nexus typecheck 与 `mise run ai-docs:dev` passed；Nexus typecheck 保留既有 vue-router Volar subpath warning。
- Nexus buffered/token-stream provider attempt 的 failed audit 现显式持久化 canonical `metadata.errorCode`，与 HTTP/SSE failure normalizer 对齐；generic provider failure 与 governance quota failure 分别稳定记录 `UNKNOWN` / `QUOTA_EXHAUSTED`，不改变 retry/fallback 或 billing。Focused verification：Nexus invoke service 1 file / 8 tests、targeted ESLint、Nexus typecheck 与 `mise run ai-docs:dev` passed；Nexus typecheck 保留既有 vue-router Volar subpath warning。
- Agent runtime failure telemetry 已改为 canonical safe detail：graph/legacy runtime 的 SSE、persisted trace、failed audit 及 outer Admin stream rejection 只携带 `code/message/reason/recovery`，audit 另存 explicit `errorCode`；不再复制 Error stack/cause/name/enumerable secret。Focused verification：graph runner 1 file / 2 tests、Admin stream route 1 file / 2 tests、targeted ESLint 与 Nexus typecheck passed；Nexus typecheck 保留既有 vue-router Volar subpath warning。
- Admin Agent historical trace GET 对 legacy persisted root/nested `error` 增加读取侧 canonical sanitization：保留非错误 trace 与分页/鉴权，返回安全 `code/message/reason/recovery`，不暴露旧 stack/cause/name/enumerable secret，也不修改存量记录。Focused verification：trace route 1 file / 1 test、targeted ESLint、Nexus typecheck 与 `mise run ai-docs:dev` passed；Nexus typecheck 保留既有 vue-router Volar subpath warning。
- Plugin Intelligence quota boundary 改为 host-owned：插件 facade 不再发现六个 quota/usage control-plane 方法，raw event 也在 quota manager 前 fail-closed；plugin invoke/stream caller 由 transport identity 覆盖为 `plugin:<id>`，避免 caller omission/spoof 绕过或跨插件计费。Focused verification：CoreApp quota + invoke actor boundary 2 files / 10 tests、Utils plugin facade 1 file / 9 tests、CoreApp/Utils scoped ESLint 0 errors与 `mise run ai-docs:dev` passed；CoreApp node typecheck 仍被用户工作区既有 unresolved merge markers（`packages/utils/transport/events/types/core-box.ts`、`apps/core-app/src/main/modules/plugin/plugin-module.test.ts`）阻断，未改动这些冲突文件。
- Plugin autonomous Agent/workflow execution 不再借 `intelligence.basic` 旁路高风险权限：generic invoke/stream 的 `agent.run` / `workflow.execute` 统一要求 `intelligence.agents` 并在 runtime/provider/tool 前 fail-closed；低层 Agent 与 persisted workflow control plane 另行 hard-cut 为 host-only，高层 wrappers、`text.chat` 与 host workflow 保持原行为。Focused verification：CoreApp generic invoke actor 1 file / 8 tests、scoped ESLint 与 AI docs verifier passed。
- Plugin Intelligence provider/admin surface 改为 host-only：provider test/capability smoke/model fetch、audit/usage telemetry 与 local environment 不再从 facade 或 raw typed event 可达；安全 capability/model/test-meta discovery 保持可用，避免插件借宿主网络/系统 caller 绕过治理或读取本机工具配置路径。Focused verification：CoreApp admin boundary 1 file / 11 tests、Utils plugin facade 1 file / 9 tests、scoped ESLint 0 errors与 `mise run ai-docs:dev` passed；CoreApp node typecheck 仍被用户工作区既有 unresolved merge markers 阻断。
- Plugin Intelligence low-level Agent runtime 改为 host-only：facade 不再暴露 `agentSession*`、`agentPlan/Execute/Reflect` 或 `agentTool*`；raw plugin request/trace subscription 在 history/trace/state/mutation、订阅、timer 或 disconnect pause 前统一返回 `INTELLIGENCE_HOST_ONLY_CAPABILITY`，CoreApp renderer host 与高层 Agent/Workflow capability wrapper 保持可用。Focused verification：CoreApp session/autonomous boundary 2 files / 12 tests、generic invoke 1 file / 8 tests、Utils facade 1 file / 9 tests、targeted ESLint、CoreApp node typecheck、AI docs verifier 与 diff check passed。
- Plugin Intelligence persisted workflow control plane 改为 host-only：facade 不再暴露 `workflowList/Get/Save/Delete/Run/History/ReviewUpdate`；raw plugin request 在定义/历史读取、保存/删除/review mutation、runtime wait 或 provider/tool work 前统一返回 `INTELLIGENCE_HOST_ONLY_CAPABILITY`。CoreApp renderer host 的 list/save/run 与 payload/metadata identity 保持，高层 `workflow.execute()` 仍走 `intelligence.agents`。Focused verification：CoreApp workflow/autonomous boundary 2 files / 12 tests、generic invoke 1 file / 8 tests、Utils facade 1 file / 9 tests、targeted ESLint、node typecheck、AI docs verifier 与 diff check passed。
- Plugin ContextHygiene observability 改为 host-only：facade 不再暴露 `contextListCheckpoints` / `contextListPackageLogs`；raw plugin query 在 ContextHygieneService/SQLite 前返回 `INTELLIGENCE_HOST_ONLY_CAPABILITY`，避免无 owner/namespace 的 checkpoint summary/reason/metadata 与可无 session filter 的 package trace/source/item metadata 跨 actor 泄露。Host query payload/result identity 保持，`contextInvoke` / `contextStream` / `contextEvaluateMemory` 仍可用。Focused verification：CoreApp context boundary 1 file / 16 tests、Utils facade 1 file / 9 tests、targeted ESLint、node typecheck、AI docs verifier 与 diff check passed。
- Plugin System SDK 新增 selected-text capture：OmniPanel 私有 AXSelectedText / copy fallback 已抽为单一 host-owned service，`context.utils.system.captureSelection()` 与 renderer `captureSelectedText()` 复用 typed App/System event；verified plugin + `clipboard.read` 在 accessibility/shortcut/clipboard 前 fail-closed，fallback 在成功、空选区与错误后恢复全格式快照，restore 失败不返回文本伪成功。SDK 返回 support/issue/limitations/capturedAt，active README、Nexus 中英文 Clipboard/Plugin Context/API index、Raycast/uTools matrix、TODO 与安全规范已对齐。Focused verification：CoreApp 5 files / 78 tests、Utils 1 file / 11 tests、Nexus SDK search 1 file / 7 tests passed；CoreApp node/web 与 Nexus typecheck、targeted ESLint、AI docs verifier、diff check passed；Nexus 保留既有 vue-router Volar subpath warning。
- Plugin alternate provider path 不再绕过 caller quota attribution：`chatLangChain` 与 `ttsSpeak` 在 provider/cache 前绑定 verified transport caller，host metadata 不变；TTS cache 按 caller 隔离，避免跨插件 trace/result 泄露。Focused verification：CoreApp actor boundary + TTS cache 2 files / 11 tests、changed-file diagnostics 0、scoped ESLint 0 errors；CoreApp node typecheck 仍被用户工作区既有 unresolved merge markers 阻断。
- Plugin local knowledge 不再信任 `permissionScope` 或全局 SQLite id：index/search/build 统一绑定 verified plugin actor scope，document/chunk references 使用 deterministic per-plugin namespace；host payload 原样透传。Focused verification：CoreApp knowledge actor boundary + local engine 2 files / 11 tests、changed-file diagnostics 0、scoped ESLint 0 errors；CoreApp node typecheck 仍被用户工作区既有 unresolved merge markers 阻断。
- LocalKnowledgeEngine `buildContext()` 修复首个 chunk 可越过 `tokenBudget` 的预算漏洞：所有超限候选均跳过但不阻断后续较小命中，聚合 `tokenEstimate` 不再超过硬上限；有 FTS 命中但无完整 chunk 可容纳时返回 `degraded / token-budget-exhausted` 与空正文/citation，避免伪成功和超预算上下文。Focused verification：CoreApp local knowledge engine 1 file / 7 tests、targeted ESLint 与 node typecheck passed。
- ContextHygiene 与 LocalKnowledgeEngine 不再各自使用 UTF-16 `length / 4`：新增共享 tokenizer-independent Unicode-aware estimator，连续 ASCII 近似保持每 4 code points 计 1，CJK 等非 ASCII 至少各计 1、emoji 采用更保守权重；persisted turn/chunk 在读取时取 `max(stored, current-content estimate)`，不改写旧 SQLite row 也不允许遗留低值绕过 ContextPackage/knowledge hard budget。Focused verification：纯 estimator + 两条 legacy CJK regression 共 CoreApp 3 files / 68 tests、targeted ESLint 与 node typecheck passed；estimate 不等同 Provider 实际 token/计费值。
- ContextHygiene 修复 ContextPackage 首个可选项预算绕过：`items.length === 0` 不再自动获得超预算例外，只有正常 mandatory `current_input` 可显式保留；secret/private 当前输入被排除时，oversized continuation/compression/legacy summary、recent turn、Memory 与 retrieval 仍被 `token-budget-pruned`，metadata/package log 不含被拒正文。Focused verification：CoreApp ContextHygiene/context-execution 2 files / 63 tests、targeted ESLint 与 node typecheck passed；包含 oversized mandatory current input 的 package 仍可能高于预算，这是保留当前任务的既有合同。
- ContextHygiene 与 LocalKnowledgeEngine 的 token budget 现统一按 untrusted runtime 值归一：有限 number 向下取整并 clamp 至最小 1；省略/非 number/`NaN`/正负无穷在 ContextHygiene 回退 1,600、在 knowledge build fail-closed 到 1，数字字符串不再通过 `Number(...)` 扩大预算。Focused verification：CoreApp estimator/knowledge/ContextHygiene/context-execution 4 files / 93 tests、targeted ESLint 与 node typecheck passed；typed SDK、valid finite budget 与 quota 合同未变。
- Host-owned ContextExecution 修复 degraded current-input fallback 的 secret policy 绕过：ContextHygiene/SQLite prepare 在分类前失败时，invoke/stream 会先复用同一本地 classifier；unsafe raw input 以稳定 `CONTEXT_CURRENT_INPUT_POLICY_BLOCKED` fail-closed，Provider 不执行，日志/错误/metadata 不含 secret；safe input 仍按 `context_prepare_failed` current-only payload 降级。Focused verification：CoreApp ContextHygiene/context-execution 2 files / 68 tests、targeted ESLint 与 node typecheck passed。
- ContextExecution 的 `context_prepare_failed` summary/runtime metadata 不再保留独立 `Math.floor/Math.max` 路径：统一复用有限预算 normalizer，非 number、`NaN`、正负无穷回退 1,600，有限小数向下取整；safe current-only payload 与 unsafe secret blocking 语义不变。Focused verification：CoreApp ContextExecution 1 file / 10 tests、targeted ESLint 与 node typecheck passed。
- ContextHygiene 修复显式 privacy hint 可降级 secret 的问题：host `containsSecret()` 现优先于 caller `privacyLevel`，匹配内容无论声明 normal/private 都以 `secret` + canonical redacted marker 持久化并从 ContextPackage 排除；safe explicit-private 仍保持 private/redacted/policy-blocked。Focused verification：CoreApp ContextHygiene/context-execution 2 files / 71 tests、targeted ESLint 与 node typecheck passed；SQLite/package log/metadata 不含 raw secret。
- ContextHygiene shared secret classifier 补齐明确 Bearer/JWT coverage：`Bearer` + 至少 16 个标准 token 字符与 JSON-looking 三段 JWT 现统一触发 MemoryPolicy reject、turn secret/redaction、ContextPackage exclusion 及数据库降级 invoke/stream blocking；`Bearer token`、`Bearer <token>`、`foo.bar.baz` 不误报。Focused verification：CoreApp ContextHygiene/context-execution 2 files / 78 tests、targeted ESLint 与 node typecheck passed；不宣称通用 DLP 或 vendor credential 全覆盖。
- Local/Ollama-compatible `chatStream()` 不再逐 Buffer 独立 `toString('utf8')`：单一 `StringDecoder` 保留跨 transport chunk 的 CJK/emoji bytes 与 NDJSON framing；EOF 无尾换行的 `done` frame 会先输出 final delta，再输出且仅输出一个携带 `prompt_eval_count/eval_count` 的 terminal usage chunk。Focused verification：CoreApp LocalProvider + provider model discovery 2 files / 11 tests、targeted ESLint 与 node typecheck passed；仅证明现有 Ollama compatibility，不宣称内置 GGUF runtime、模型管理 UI、packaging 或设备 smoke。
- LocalProvider 的 Ollama→OpenAI-compatible stream fallback 现以首个非空 delta 为 commit point：pre-output 404 仍返回兼容 backend chunks；一旦 Ollama 输出可见，后续 404-like error 原样传播，兼容 backend 不执行，也不合成 done/第二份回答。Focused verification：CoreApp LocalProvider + model discovery 2 files / 13 tests、targeted ESLint 与 node typecheck passed；不改变非流式或 SDK-wide provider fallback。
- LocalProvider 的 Ollama compatibility fallback 不再从任意 `error.message` 搜索 `404`：非流式与流式调用现在都只接受 `NetworkHttpStatusError.status === 404`，普通 parser/provider error 即使消息包含 `404` 也按原对象传播；pre-output typed 404 仍回退，首个 delta 后 typed 404 仍 fail without fallback。Focused verification：CoreApp LocalProvider + model discovery 2 files / 16 tests、targeted ESLint、node typecheck、AI docs verifier 与 diff check passed；不改变 NetworkService、SDK-wide provider selection 或内置 runtime 范围。
- NetworkService `requestStream()` 不再在 response body 刚打开时提前 `recordSuccess`：guard 现在只在 readable `end` 后按 `autoResetOnSuccess` 清理 failure，body `error` 只记录一次 failure 且继续传给消费者，主动 early close 不增不减；fetch/open retry 保持，body 交付后不 replay。Focused verification：CoreApp NetworkService 1 file / 10 tests、LocalProvider/model discovery 2 files / 16 tests、targeted ESLint、node typecheck、AI docs verifier 与 diff check passed。
- Assistant 悬浮球重开不再按当前光标显示器重解释已保存坐标：仅 canonical `{-1,-1}` 使用光标默认位置，其余 finite 坐标（含左/上方显示器的负坐标）先按 saved point 选择最近显示器，再把完整窗口 clamp 到当前 work area；显示器移除或布局变化时仍回落到 Electron nearest display。Focused verification：Assistant module 1 file / 30 tests、targeted ESLint 与 CoreApp node typecheck passed；真实多显示器/HiDPI 与 current-version packaged evidence 保持 open。
- Assistant 模块新增 Electron display topology 生命周期恢复：成功初始化后用同一 handler 订阅 `display-added` / `display-removed` / `display-metrics-changed`，销毁时精确移除；事件只重排已存在的悬浮球，并将 visible Voice Panel 重新锚定/clamp 到修正后的 work area，不创建/显示/聚焦窗口、不重复广播 `panelOpened`，也不把临时 fallback 坐标写回设置。Focused verification：Assistant module 2 test files / 40 tests、targeted ESLint 与 CoreApp node typecheck passed；真实 display hot-plug/HiDPI 与 current-version packaged evidence 保持 open。
- 共享 renderer `AppEntrance` 不再静态加载三个 Assistant SFC：FloatingBall、VoicePanel、ScreenshotRegionSelector 复用现有 `defineAsyncComponent(() => import(...))` 模式，仅在对应 window mode 分支渲染时加载；CoreBox/DivisionBox/OmniPanel/MetaOverlay/MainApp 策略不变。Production renderer build 明确生成约 8.36 / 44.16 / 6.03 kB 的三个独立 JS chunks。Focused verification：Assistant startup contract 1 file / 8 tests、targeted ESLint、CoreApp web typecheck（含 TuffEx build）与 `electron-vite build` passed；无启动 benchmark 或 packaged recapture，不宣称耗时/安装体积改善。
- DeepAgent/Workflow 真实 token usage 现从 OpenAI Responses 与 LangChain AIMessage 元数据归一并贯穿 adapter、Agent result、prompt/agent step 与 workflow aggregate，移除可用 usage 被硬编码零覆盖的问题。Focused verification：Tuff Intelligence parser 1 file / 5 tests、CoreApp orchestration 1 file / 12 tests、changed-file diagnostics + ESLint 0 errors、Tuff Intelligence build passed；CoreApp broad typecheck 仍被用户工作区既有 unresolved merge markers 阻断。
- Intelligence day/month usage aggregation 不再把 caller 编进再拆解冒号 key；structured buckets 保留 `plugin:<id>` 等 opaque caller，避免 canonical plugin caller 被误解析后整桶静默丢弃，恢复日/月 quota 与 analytics 计数。Focused verification：CoreApp 1 file / 1 test、changed-file diagnostics 与 scoped ESLint 0 errors；CoreApp broad typecheck 仍被用户工作区既有 unresolved merge markers 阻断。
- Autonomous Agent/Workflow caller 不再在权限通过后漂移为共享内部身份：受治理 high-level invoke/stream、host-owned internal graph/workflow model/context 与 DeepAgent config/adapter 全链路保留 bound caller，host fallback 与 metadata 语义不变；raw plugin low-level control-plane channel 现另行 host-only。Focused verification：CoreApp channel/runtime/orchestration 3 files / 22 tests、changed-file diagnostics 与 scoped runtime/orchestration ESLint 0 errors。
- Host-owned persisted/direct workflow 的 DeepAgent prompt/agent step 保留 self-governance：canonical non-host caller 的 provider call 在 config/adapter 前 fail-closed，成功记录真实 usage，失败记录 canonical safe detail 且不含 prompt；generic outer Agent/Workflow 避免重复 inner 计费。Focused verification：CoreApp orchestration 1 file / 16 tests、workflow service 1 file / 13 tests、changed-file diagnostics 与 scoped ESLint 0 errors。
- CoreBox / OmniPanel AI recovery 优先识别 quota verification failure，显示稍后重试及检查 Intelligence quota storage/configuration 的中英文建议，不再把它归类为 credits/team quota exhausted。Focused verification：Intelligence SDK + error normalizer + renderer recovery 3 files / 46 tests、CoreApp node/web typecheck、TuffEx build 与 `mise run ai-docs:dev` passed。

### assistant: add provider-channel failure recovery

- VoicePanel 在剪贴板图片 `SCENE_UNAVAILABLE` 以及截图 `SCENE_UNAVAILABLE` / `OCR_UNAVAILABLE` / `TEXT_TRANSLATE_UNAVAILABLE` 后展示独立的 AI 渠道恢复动作；图片缺失、截图权限、平台不支持或截图不可用继续保持各自语义，不误导用户修改 provider。
- typed `assistant:voice-panel:open-intelligence-settings` 由 Assistant 主进程恢复、显示并聚焦主窗口，通过既有 typed navigation 直达 `/intelligence/channels`，成功后才隐藏 Voice Panel；主窗口缺失/销毁或 renderer navigation 失败均返回 false，保留可重试错误态。
- 中英文文案、Assistant typed contract/runtime、VoicePanel 和行为测试已同步。Focused verification：Assistant main + VoicePanel 2 files / 40 tests passed；CoreApp node/web typecheck、TuffEx build 与 `mise run ai-docs:dev` passed。scoped ESLint 仍被这 5 个既有文件的 669 个格式错误阻断，本批不声称 lint passed。

### assistant: add microphone permission recovery

- VoicePanel 将 Web Speech `not-allowed` / `service-not-allowed` 回调，以及同步 `NotAllowedError` / `SecurityError`，统一映射为可恢复的麦克风拒绝态；授权错误会停止自动 restart，避免持续打扰。
- 首次恢复通过既有 typed `system:permission:request` 请求 `microphone`；macOS 已拒绝时 `PermissionChecker` 直达 `Privacy_Microphone`，未决定时仍使用原生 `askForMediaAccess`，Windows 保持系统麦克风设置入口。设置/请求完成后按钮切换为显式“重试语音输入”，重建 recognizer 且不重复打开设置。
- denied microphone 在 Permission Center 继续标记为可请求，中英文状态与恢复文案、Assistant PRD/TODO/能力矩阵已同步。Focused verification：PermissionChecker + VoicePanel 2 files / 38 tests passed；包含 Assistant navigation 的合并回归 3 files / 61 tests passed；CoreApp node/web typecheck、TuffEx build 与 `mise run ai-docs:dev` passed。scoped ESLint 仍被这 2 个既有 permission 文件的 152 个格式错误阻断，本批不声称 lint passed。

### assistant: make VoicePanel keyboard-first

- VoicePanel 每次 `panelOpened` 都先聚焦文本框，再并行刷新 runtime config 与显示器列表；listener 在初始异步加载前同步注册，避免窗口 show/broadcast 与 renderer mount 之间丢失 opened event。
- 普通 Enter 单次提交，Shift+Enter 保留换行，IME composition Enter 不误触；pending submit 通过 renderer guard 去重。纯键盘文本发送 `source: 'manual'`，收到非空 SpeechRecognition 结果后仍保留 `source: 'voice'`。Escape 单次发送 typed close，composition/defaultPrevented 不误关，pending close 去重且 unmount 清理全局 listener。
- textarea / close button 分别暴露 `enterkeyhint=send`、`aria-keyshortcuts=Enter` / `Escape`；Assistant PRD/TODO 已同步。Focused verification：VoicePanel 1 file / 31 tests passed；Assistant + PermissionChecker 合并回归 3 files / 72 tests passed；CoreApp node/web typecheck、TuffEx build 与 `mise run ai-docs:dev` passed。scoped ESLint 仍受上方既有格式基线阻断，本批不声称 lint passed。

### docs(ai): realign the current CoreApp version baseline

- 当前代码已是 CoreApp `2.4.13-beta.6`；活跃 TODO、计划、PRD、质量基线、能力矩阵与 AI evidence report 不再把 `2.4.13-beta.4` 写成当前版本。
- `2.4.13-beta.4` AI Command packaged capture 与 strict verifier JSON 继续保留为历史/partial evidence，不伪造 beta.6 recapture；current-version gate 仍因 `2.4.12-beta.8 != 2.4.13-beta.6` fail-closed。
- Focused verification：`mise run ai-docs:dev` passed。

### plugin(ai): restore ContextHygiene token streaming

- CoreApp 插件 lifecycle 不再用 send-only compatibility channel 构造 `IntelligenceSdk`；改为复用插件 typed transport，并在 `send` / `stream` 两条路径注入当前 `_sdkapi`。因此官方 `touch-intelligence` 的 `contextStream()` 会进入受 `intelligence.basic`、verified plugin actor、取消和审计约束的 `intelligence:context:stream`，不再因 `stream-capable transport` 缺失而固定退化到 buffered `contextInvoke()`。
- 现有 top-level `stream()` permission/caller guard 保持不变；ContextHygiene stream 仍由 host-owned assembler 生成安全 ContextPackage，插件拿不到 host-only Memory 管理原文。send-only legacy client 调用 streaming 继续显式失败，不伪装 token stream。
- 官方 `touch-intelligence` 同样把首个 widget-visible delta 作为 commit point：只有 stream transport/auth 在输出前失败时才降级 `contextInvoke()`；已展示部分回答后发生错误会保留原错误态，不再启动 buffered invoke 重放或拼接第二份答案。
- 官方插件现在持有当前 `contextStream()` 的 `StreamController`：新 feature query、清空/切走入口、send 或 retry 会先失效旧 request id，再取消上游 stream；若 controller 在 supersede 后才返回，也会立即自取消。旧 delta/end/error 因 commit guard 不得覆盖新请求或 idle 状态，避免隐藏窗口继续消耗 provider token/quota。
- Stream delta/terminal 状态现在优先通过 `plugin.feature.updateItem("intelligence-widget", …)` 原位更新已有 widget，只在首次挂载或旧 host 缺少 update/get API 时 clear+push。FeatureSDK `pushItems()` 会透传底层 `void | Promise<void>` completion，首次挂载可等待 host 异步 file-icon 初始化与 batch upsert 完成；后续 update 刻意保留已解析 icon/source，消除逐 token 重跑和旧异步 push 晚到覆盖新答案的顺序风险。
- Renderer 与 main-process lifecycle 现在复用同一 `createPluginIntelligenceFacade()` hard-cut：`get` / `in` / `Object.keys` 均不暴露 prepare-turn、CompressionSnapshot 与 Memory list/save/replace/enable/delete 管理方法；host handler 的 `INTELLIGENCE_HOST_ONLY_CAPABILITY` 保留为 defense-in-depth。插件类型、运行时对象与文档不再出现三套边界。
- Focused verification：official plugin full contract 63/63（含 stream fallback/cancellation、dynamic shared renderer 与 in-place widget update）、FeatureSDK lifecycle 14/14、plugin Intelligence hard-cut 9/9、CoreApp plugin runtime injection 1/1、CoreApp node typecheck passed；typed plugin stream smoke 证明 `_sdkapi=260713` 随 start envelope 发送并收到 delta/end，`touch-intelligence@1.2.0` builder passed。

### plugin(ai): add custom CoreBox AI Command registry

- `touch-intelligence@1.2.0` 新增 bounded `ai-commands.json` schema：最多 20 个 enabled command、每项 1–8 个唯一 alias、受限 id/name/description/template/variables/version；invalid、disabled、重复、内置 alias 冲突与超限项确定性跳过。
- 合法 command 动态注册为 `intelligence-custom-<id>` text/html widget feature，并通过 `interaction.rendererFeatureId: "intelligence-ask"` 复用同插件已预编译 ask renderer，而不是声明不存在的动态 `interaction.path`；命令继续使用 first-class template/variables、stateless context、显式后缀优先、附带剪贴板文本 fallback，以及 host-owned provider/model、quota/audit/fallback、copy/retry 链路。
- `AI 命令管理` 提供配置目录打开与 reload；reload 以 feature id 原子 reconcile。top-level malformed、static id/name collision 或 add/remove failure 保留上一版 registry，不产生半更新。
- 管理入口升级为预编译 Vue editor：支持 create/update/delete、JSON import/export、打开目录和 reload；表单先校验 id/alias/version/template/variables/duplicate，host 再执行同一 bounded schema 校验并以 canonical document 持久化。
- 模板正文只进入本地插件 storage、editor payload 与 provider input；普通 runtime metadata 只保留 command id/version 和既有 prompt hash。invalid save/import、storage failure 与 registry collision 均回滚文件和 active features。
- Current-version packaged smoke 进一步修复三个真实运行缺口：host 缺失文件返回 `{}` 时初始化 canonical empty registry；变量 byte limit 改用 VM-safe UTF-8 计数，不依赖 sandbox 未注入的 `Buffer`；AI Ask、内置/自定义命令与管理入口统一用 prefix `match`，避免 `over` catch-all 抢占显式命令后缀。
- Focused verification：plugin intelligence + official seed version contracts 3 files / 62 tests passed；CoreApp node/web typecheck、Electron/Vite build 与 `electron-builder --dir` passed；afterPack 验证 `touch-intelligence@1.2.0` seed，builder 预编译 5 个 widget 并生成 `.tpex`。`2.4.13-beta.4` packaged evidence 覆盖 editor ready/save 与 dynamic exact/suffix result，但不等于 provider invocation 或全局 13-surface current-version gate。

### plugin(ai): preview custom command prompt variables

- `AI 命令管理` editor 新增 live System Prompt 预览：按 host LangChain simple Mustache 语义替换 `{{name}}` / nested key，重复变量只计一次，缺失或 `null` 值明确提示并渲染为空文本。
- invalid / oversized Prompt Variables JSON 不生成误导性预览；预览使用 Vue 文本插值呈现，不把变量值作为 HTML 注入。轻量 renderer 位于 widget sandbox 的 `_shared` private module，并随 editor bundle 编译。
- Focused verification：official intelligence plugin 1 file / 58 tests passed；`touch-intelligence@1.2.0` builder 仅预编译 manifest 对应的 5 个 widget 并成功生成 `.tpex`。当前不替代 provider-backed command invocation 或 packaged editor preview evidence。

### plugin(ai): add curated AI Command starter presets

- `AI 命令管理` editor 新增 host-owned 入门模板选择：语法与拼写修正、专业语气、友好语气、代码审查。选择只填充 unsaved draft，不绕过现有 validation、atomic save 或 reserved alias 边界。
- 同一 preset 可重复使用；editor 会基于当前 registry 为 id 和全部 alias 确定性分配 `-2` / `-3` 后缀，避免覆盖或直到保存时才暴露冲突。四个 preset 通过 runtime canonical parser，0 rejected。
- Focused verification：official intelligence plugin 1 file / 59 tests passed；`touch-intelligence@1.2.0` builder 仍只预编译 5 个 widget 并生成 `.tpex`。当前只关闭本地 starter preset，不宣称 Raycast 式分享链接或一键安装分发。

### sdk: support private widget helper modules

- `tuff builder` 保留公开 supported files 的 directory-widget auto-discovery，同时将任一路径段以下划线开头的文件视为 private module；manifest 显式 entry 不受影响。
- private module 仍必须位于 `widgets/` sandbox 内，可被 Vue/script widget 相对导入并打进 entry bundle，但不再生成伪 `widget._shared.*` manifest entry；这消除了复用 `.ts` helper 被误打包成独立 widget 的 SDK 缺口。
- Focused verification：`tuff-cli-core` widget builder 1 file / 11 tests passed；`tuff-cli-core`、`tuff-cli` build passed；`touch-intelligence@1.2.0` 使用 `widgets/_shared/prompt-template-preview.ts` 后仍只预编译 5 个 widget 并生成 `.tpex`。

### plugin(ai): add governed replace-selection action

- Plugin main-runtime `featureUtil.clipboard` 新增 typed `copyAndPaste`，通过现有 `ClipboardEvents.copyAndPaste`、plugin identity 与 `_sdkapi` 路由宿主权限/自动粘贴链路；失败保留 host error code，不回退 raw IPC、shell 或浏览器剪贴板。
- `touch-intelligence@1.2.0` answer preview 新增“复制回答 / 替换选中文本”显式动作；替换前 fail-closed 检查 `clipboard.write`，成功时由宿主隐藏 CoreBox 并粘贴，macOS 自动化拒绝、旧宿主 SDK 缺失和通用粘贴失败会重新激活 widget 并展示恢复提示。
- `touch-intelligence` manifest 升至当前 `sdkapi: 260713`，README、AI 2.5 约束与 Raycast/uTools 能力矩阵同步该合同；清理 `packages/test` 仍把 `260626` 当 current marker 的陈旧断言。
- Focused verification：CoreApp plugin runtime 1 file / 21 tests、official intelligence plugin 1 file / 57 tests passed；CoreApp node/web typecheck passed。当前未宣称 macOS 自动化真实应用粘贴 packaged evidence。

### plugin(sdk): repair dynamic feature identity lifecycle

- `TouchPlugin.addFeature()` 现在同时拒绝重复 id 与重复展示名，不再允许同 id、不同名称的动态 feature 覆盖 registry identity。
- `delFeature()` / SDK `removeFeature()` 统一按 `feature.id` 删除；未知 id 返回 `false` 且不修改其它 feature，为后续 storage-backed AI Command registry 的 reload/reconcile 清除阻塞。
- Focused verification：CoreApp plugin runtime 1 file / 20 tests passed；CoreApp node typecheck 与 scoped ESLint passed。该 identity 修复已由 `touch-intelligence@1.2.0` registry/editor 消费。

### plugin(ai): add built-in CoreBox AI Commands

- `touch-intelligence@1.1.0` 新增 `intelligence-rewrite`、`intelligence-summarize`、`intelligence-explain` 三个 text-only widget feature，支持 `rewrite/改写`、`summarize/summary/总结/摘要`、`explain/解释` 命令别名并复用现有 ask panel。
- 每个命令使用 versioned first-class `promptTemplate` / `promptVariables` 与审计安全的 `aiCommandId/aiCommandVersion`；provider/model 选择、quota/audit、fallback、copy/retry 仍由宿主链路承担，不新增 raw IPC。
- 命令强制 `stateless`，不创建 handoff，不读取/写入 AI Ask conversation history，也不触发 Memory policy；widget 隐藏可变 context chooser 并明确展示“AI 命令 / 无历史”。默认 AI Ask/OCR 路径保持原合同。
- 命令输入按“显式后缀 > CoreBox 附带 text/html 剪贴板文本”解析；空后缀可直接处理长剪贴板输入，显式后缀不会被附件覆盖，默认 AI Ask 也不会隐式读取附件文本。
- Focused verification：plugin intelligence + official seed version contracts 3 files / 57 tests passed；`touch-intelligence` builder 已生成 4 个 widget 和 `touch-intelligence-1.1.0.tpex`，scoped ESLint passed。该 `1.1.0` 内置命令切片自身不等于后续 custom registry/editor 或 current-version packaged evidence。

### ai: stream Nexus provider tokens end to end

- 新增已认证 `POST /api/v1/intelligence/stream` SSE；只接受 `text.chat`，按 `start -> delta* -> usage -> end` 输出真实 provider token 与后端 route metadata。Nexus provider quota/request audit、credits billing、usage ledger 和 secret 边界继续生效。
- Nexus provider stream adapter 覆盖 OpenAI-compatible / Local / Anthropic，并通过 AbortSignal/timeout 终止上游；CoreApp Intelligence SDK 同步在每个候选 provider 记录首个 client-visible delta，并对 fallback start 去重：整次调用只有一个 provisional start，只有首个 delta 前的失败可进入下一候选，任何 provider 输出后失败都直接上抛，避免把两个 provider 的回答拼接成重复文本。
- CoreApp `NexusProvider.chatStream()` 改走 `requestStream()`，安全解析跨 chunk UTF-8/SSE frame，忽略 comment/unknown event，透传 trace/provider/model/latency/usage，确保 terminal chunk 只出现一次；guest 在网络前 fail-closed。
- Focused verification：Core Nexus provider 1 file / 6 tests、Nexus governed provider adapter 1 file / 4 tests、CoreApp Intelligence SDK stream routing focused cases passed；CoreApp node typecheck、Nexus typecheck 与两包 scoped ESLint passed。当前不替代登录态 packaged success、真实 token pacing 或 server/model denial recapture。

### sdk: expose typed AI Command prompt options

- `IntelligenceInvokeOptions` 新增 first-class `promptTemplate` / `promptVariables`，typed `invoke` 与 `text.chat` transport 原样透传；显式顶层字段优先于 legacy metadata 与 capability binding，旧调用保持兼容。
- CoreApp chat runtime 在 primary provider 失败后继续把同一模板和变量交给 fallback，避免 AI Command 降级时静默丢失 system prompt；模板变量会进入 provider 输入，审计只保留 prompt hash。
- Nexus 中英文 Intelligence SDK 与 Plugin Workflow 新增 Raycast-style AI Command 最小示例，明确 `intelligence.basic`、capability discovery、host-owned provider/quota/audit/fallback 与 secret 边界。
- Focused verification：CoreApp Intelligence runtime 1 file / 36 tests、Utils typed transport 1 file / 39 tests passed；CoreApp node typecheck、`@talex-touch/tuff-intelligence` build 与 scoped ESLint passed。当前不替代 official command registry/editor 或 current-version packaged AI surface 采证。

### assistant: add host-owned pin window actions

- image translation pin window 继续使用 sandboxed data URL 与 strict CSP，不引入 raw IPC 或 renderer browser clipboard；右键菜单由 main process 提供复制译图/译文/原文、Zoom In/Out/Reset、100%/85%/70%/55% 透明度预设和关闭动作，Linux 明确禁用不受支持的透明度菜单。
- 窗口以初始中心为锚按 75%/100%/125%/150%/200% 缩放，始终限界在当前 work area；Esc 关闭，`Cmd/Ctrl+Shift+C` 优先复制译文，`Cmd/Ctrl +/-/0` 调整或重置缩放。加载后再显示，继续保持 always-on-top 与跨 workspace 可见。
- Focused verification：`image-translate-pin-window.test.ts` 1 file / 8 tests passed；CoreApp node typecheck、scoped ESLint、Electron build 与 unsigned packaged directory build passed。当前不替代 current-version packaged 右键复制、键盘缩放、透明度、多显示器与窗口边界采证。

### assistant: add typed screenshot region selection

- VoicePanel 截图来源新增 `region`：capture、save 和 translate 在执行前按需打开透明区域 overlay，可选择指针所在或指定显示器；有效框选统一发送 `{ target: 'region', displayId, region }` 到既有 NativeScreenshotService，不新增 raw IPC。
- region selector 通过独立 `AssistantRegionSelector` window role 与 typed submit/cancel events 工作；主进程只接受 selector 自身 webContents，裁剪本地矩形并映射为全局 DIP，overlay 在提交、Esc/右键/按钮取消、60 秒超时、窗口关闭和 module destroy 时销毁。
- VoicePanel 在选择期间隐藏，取消立即恢复且不触发 capture/save/translate，成功则在 native capture 后恢复；3 秒兜底避免 renderer 中断后面板永久隐藏。当前仅有 focused code/test evidence，不替代 current-version packaged 多显示器/HiDPI/permission smoke。
- Focused verification：Utils window role、Assistant contract/runtime、VoicePanel、region selector 与 native screenshot service 6 files / 50 tests passed；CoreApp node/web typecheck、TuffEx build、scoped ESLint 与 `mise run ai-docs:dev` passed。

### assistant: expose image translation route metadata

- `CoreBoxImageTranslateResponse` 与 typed Assistant clipboard/screenshot translation response 新增可选 route metadata：scene `runId` / `sceneId`、端到端耗时，以及逐阶段 capability/provider/model/latency；不向 renderer 暴露 scene selection 中的 authRef、endpoint 或 credential。
- image translate normalizer 以 Nexus `selected` 为实际路由、用同 provider+capability 的 `usage` 补 model、用成功 `adapter.dispatch` trace 补 latency；无效可选字段被忽略，翻译结果不因观测字段缺失而失败。
- VoicePanel 对截图和剪贴板图片成功路径展示低敏路由卡片，新一轮 panel open、翻译或截图复制会清理 stale metadata。当前仅有 focused code/test evidence，不替代 current-version packaged provider-backed recapture。
- Focused verification：image translate / Assistant runtime / VoicePanel 3 files / 39 tests passed；CoreApp node/web typecheck、TuffEx build、scoped ESLint 与 `mise run ai-docs:dev` passed。

### quality: fail closed stale visible-evidence baselines

- `visible:experience:verify` 新增 opt-in `--requireCurrentVersion`：读取当前 `apps/core-app/package.json`，manifest `baselineVersion` 不一致时输出稳定 failure 并 exit 1；不带 flag 仍可验证明确标注的 historical snapshot。
- 当前 AI visible manifest 的 artifact/schema/tag/file gate 仍为 historical 13/13 passed，但新版本门禁直接证明 `2.4.12-beta.8 != 2.4.13-beta.4`。README、TODO、AI PRD、Evidence Matrix、report 与 recommended command 已改为 current recapture open，不再把旧 artifact 写成当前闭环。
- Focused verification：verifier CLI 1 file / 4 tests、CoreApp node typecheck 与 scoped ESLint passed；真实 current-version packaged recapture 未执行。

### assistant: select the screenshot display

- VoicePanel 新增截图来源选择：默认保持“指针所在显示器”，也可从 `NativeScreenshotService.listDisplays()` 的友好名称、分辨率和主屏标记中选择指定显示器；无可用显示器时自动保留默认模式。
- typed Assistant transport 新增 `listScreenshotDisplays`，capture / save / translate payload 共享 `cursor-display | display` target 与 `displayId`；主进程只接受非空指定显示器 ID，否则 fail-safe 回退 cursor-display。
- 截图复制、保存与翻译共用当前选择；现有 permission-denied 恢复、preview/copy/save 状态和默认 cursor-display 行为保持不变。当前改动只有 focused code/test evidence，不替代 current-version packaged 多显示器 recapture。
- Focused verification：Assistant contract/runtime/VoicePanel 与 native screenshot service 4 files / 29 tests passed；CoreApp node/web typecheck、TuffEx build、scoped ESLint 与 `mise run ai-docs:dev` passed。

### docs(core): remove the obsolete Assistant environment gate

- Nexus Core App runtime env 中英文参考不再把已删除的 `TUFF_ENABLE_ASSISTANT_EXPERIMENT` 列为有效开关，也不再描述不存在的 Assistant `shouldSkip` 路径。
- 文档改为当前真实语义：`assistantModule` 始终参与启动编排，产品默认关闭和启用状态由持久化 App Settings 的 `assistant.enabled` 控制。
- Focused verification：Nexus docs API/page/search/prerender 4 files / 22 tests passed；仓库复查仅保留“flag 已移除”的说明与防回归断言。

### sdk: expose permission-gated plugin screenshots

- `IPluginUtils` 新增同对象 `screenshot` / `plugin.screenshot` facade，复用 `createNativeScreenshotSdk()` 与 typed `NativeEvents.screenshot.*`，覆盖 support、显示器枚举和 cursor-display / display / region capture，不新增 raw IPC。
- `createPluginScreenshotSDK()` 在插件边界移除 native 临时文件原始 `path`，只返回 `tfileUrl` / `dataUrl` 与低敏 capture metadata；plugin transport 将宿主解析后的 `sdkapi` 与 verified identity 一并带入 native handler，再执行既有高风险 `window.capture` permission 门禁，避免权限层把有效插件误判为 missing-sdkapi。
- Nexus 新增 Screenshot SDK 中英文 API 页并接入 API 索引、sidebar 与 feature search；Plugin Context、Permission、平台能力 PRD 和 package SDK README 同步真实 facade、截图后 OCR 的独立 `intelligence.basic` 权限与禁止记录图片/OCR payload 的边界。
- Focused verification：Utils native SDK 1 file / 38 tests、CoreApp plugin/native facade 2 files / 26 tests、permission guard/store 2 files / 14 tests、Nexus SDK route/docs API/page/search/prerender 5 files / 29 tests passed；CoreApp node 与 Nexus typecheck、三包 scoped ESLint、`mise run ai-docs:dev` passed（Nexus 保留既有 vue-router/Volar subpath warning）。当前结果不替代真实 packaged plugin 的授权、拒绝、多显示器与区域截图 smoke。

### assistant: degrade screenshot translation to OCR text

- `translateScreenshot` 在 `image.translate.e2e` scene 不可用时不再直接终止：复用同一张内存截图调用 host Intelligence `vision.ocr`，识别到非空文本后再调用 `text.translate`；图片翻译成功路径继续打开 pin window，且不会触发 fallback。
- typed response 新增 `translated-image | ocr-text` mode、稳定 `OCR_UNAVAILABLE` / `TEXT_TRANSLATE_UNAVAILABLE` 错误与低敏 fallback metadata；只返回 source/target text 和 OCR/translate provider、model、trace、latency，不持久化截图、OCR 文本或 AI payload。
- VoicePanel 新增可滚动 OCR 文本翻译卡片，展示识别文本、译文和两阶段 provider/model；新一轮 panel open、截图翻译或截图复制会清理 stale fallback，错误文案保持 i18n。当前改动不替代 current-version packaged 系统 OCR + 真实 text provider 采证。

### ai: restore interim Nexus chat stream compatibility (superseded)

- 该中间切片先移除了客户端 `NEXUS_STREAM_UNSUPPORTED`，把已认证 invoke 完整结果投影成单 delta，并补 `traceId/provider/model/latency` metadata；现已由本日上方 authenticated token SSE 实现替代。
- historical focused contract 保留用于证明 guest fail-before-network、空结果 terminal usage 与 metadata 兼容；不再把 buffered compatibility 描述为当前能力。
- 当时补充的 Intelligence SDK callback / `StreamController` 文档继续有效；buffered 边界已改为真实 token SSE、terminal usage 与 pre-delta-only fallback 边界。
- historical verification：Nexus provider、Intelligence SDK 与 Nexus invoke smoke 共 3 files / 42 tests passed；packaged login-state success recapture 一直开放。

### docs(sdk): make plugin context the canonical facade

- Nexus Plugin Context 中英文页改为以 typed `IPluginContext` / `context.utils` 为主入口，补齐 `secret`、Intelligence、Localization/Domain Lexicon、QuickOps 与 permission 边界；`globalThis` 明确降为旧 CommonJS compatibility projection，不再被描述为完整现代 SDK。
- SDK feature search 新增 Indexed Source、BoxItem、Features、Plugin 与 TuffTransport card 的真实文档 route，复用现有 Search/Feature/Plugin Context/Transport 页面，不创建重复文档体系。
- Focused verification：SDK route + docs API/page/search/prerender 5 files / 28 tests passed；Nexus typecheck passed（保留既有 vue-router Volar subpath warning），scoped ESLint passed。

### docs(ai): realign the AI docs contract gate

- `mise run ai-docs:dev` 不再要求已从当前 TODO/PRD 删除的 `P1-AI-250/253/254/255/258` 与旧“文本 + OCR / Nexus AI invoke”措辞；gate 改为检查当前 R2 historical/current recapture、`--requireCurrentVersion`、R9.2 closure、R8-F CatalogService 和 authenticated Nexus token stream 合同。
- 这次只修正验证器与当前 SoT 的漂移，不恢复旧任务 ID，也不把 current-version packaged evidence 标为完成。
- Focused verification：`mise run ai-docs:dev` passed；scoped ESLint passed（保留既有 `.eslintignore` migration warning）。

### assistant: add screenshot permission recovery

- `PermissionChecker` 新增 `screenRecording` status/request：macOS 通过 Electron `getMediaAccessStatus('screen')` 返回 granted/denied/notDetermined，并把显式用户动作深链到 `Privacy_ScreenCapture`；其他平台保持 unsupported/false，不伪造授权成功。
- VoicePanel 仅在 capture/save/translate 返回 `SCREENSHOT_PERMISSION_DENIED` 后展示“前往录屏权限设置”，通过 typed `system:permission:request` 发送 `screenRecording`，并区分 settings opened 与 unavailable；普通 provider/unsupported/unavailable 错误不显示该恢复动作。
- 当前改动只有 focused code/test evidence，不替代 `2.4.13-beta.4` packaged screenshot recapture。
- Focused verification：PermissionChecker、Assistant screenshot contract/runtime 与 VoicePanel recovery 4 files / 37 tests passed；CoreApp node/web typecheck、TuffEx build 与 scoped ESLint passed。

### docs(sdk): expose the permission-gated Localization SDK

- Nexus `i18n` 中英文 API 页从宿主内部 `$i18n:`/`i18nResolver.addMessages()` 说明切换为真实 `sdkapi 260713` 插件合同，覆盖 main/renderer 入口、三项权限、API 返回值、error codes、namespace 隔离、原子注册上限与 lifecycle cleanup；不再建议插件绕过 verified identity 和 host permission。
- `tuffSdkItems`、feature search map 与 API index 新增 Localization SDK discoverability，搜索结果直达 `/docs/dev/api/i18n`；Raycast/uTools gap matrix 同步 AI historical/current evidence 边界与已落地 Browser Data 首版。
- Focused verification：Nexus SDK search + docs API/page/search/prerender 5 files / 23 tests passed，Nexus typecheck passed（保留既有 vue-router Volar subpath warning），scoped ESLint passed。

### r8: expose permission-gated plugin localization SDK

- 新增 `sdkapi 260713` 的 `PluginI18nSDK` / `PluginLexiconSDK`：main `context.utils` 与 renderer exports 共用 typed `plugin:i18n:*` / `plugin:lexicon:*` transport；`getLocale`、localized text、纯 `createMessage`、official/scoped resolve/search/register 均有单一 contract。
- 新增 `i18n.read`、`lexicon.read`、`lexicon.register` 与中英文 permission/category 文案。host handler 要求 verified plugin context、已加载且 marker 达标、permission runtime/manifest declaration/grant 全部有效；payload identity 无法选择其他 plugin overlay。
- `DomainLexiconEntry` 增加 `builtin/catalog/plugin` source provenance；plugin-local entries 由宿主投影为 `plugin:<pluginId>:<localId>`，执行 100 entries/plugin、50 entries/batch、256 KiB/batch 的 plain-JSON 原子验证，禁止 official override/跨插件读取，并在 disable/unload 清理。
- Focused verification：utils 7 files / 56 tests、CoreApp localization/permission 4 files / 29 tests、plugin facade/loader 2 files / 41 tests passed；CoreApp node/web typecheck 与 utils/CoreApp scoped ESLint passed。R8-E closed；R8-F CatalogService 与 R8-G quality gates 继续开放。

### r8: land Domain Lexicon V1 and shared unit conversion source

- `packages/utils/i18n` 新增只读 `DomainLexiconRegistry` 与 53-entry unit baseline；canonical `unit.*` id、zh-CN/en-US labels/aliases、跨 locale 解析、确定性排序与不可变返回值均由 focused contract 覆盖，`KB`/`Kb` 保持精确 symbol 语义。
- PreviewSDK UnitConversion、CoreApp calculation 与 QuickOps preview 改为共用 lexicon-backed conversion core；PreviewSDK resolve options 与 CoreApp/QuickOps host context 显式传递 locale，中文/英文输入均可解析，输出按当前 locale 展示。
- Focused verification：`packages/utils` 3 files / 31 tests、CoreApp PreviewProvider 8/8 与 QuickOps 114/114 passed；CoreApp node/web typecheck 与 scoped ESLint passed。R8-D closed；R8-E Plugin SDK facade、CatalogService 与质量门禁继续开放。

## 2026-07-12

### ai: close packaged OmniPanel context evidence

- visible OmniPanel 通过 clipboard desktop capsule 执行 built-in `AI 解释`，host-owned context 建立 `owner=omni-panel`、`mode=new`、`scope=light` session/package log；UI 展示 local Provider、受控 model 与 Ready result。
- isolated macOS arm64 profile 记录 1 个 context session、1 个 `new / light` package log、2 turns 与恰好 1 次 `/api/chat`；package 只含 `current_input` metadata，不携带跨入口 history。Provider harness 仅保存 role/count/length projection，不保存请求 payload。
- OmniPanel focused 3 files / 38 tests、manifest verifier 与 privacy scan passed。manifest 现为 7 cases / 6 passed，packaged entrypoints=`corebox, assistant, workflow, omni-panel`；仅 real-profile 保持 open。

### ai: close packaged Workflow context lifecycle evidence

- Workflow `Use Model` 不再对尚未创建的 `workflow-context.<run>` 直接 `continue`。每个 run 的首个 `text.chat` step 现在用 `new / session` 建立确定 session，后续 chat step 用 `continue / session` 复用它；不同 run 保持不同 session。
- 多步骤 focused regression 覆盖 `[new, continue, new, continue]`、run 内同 session、run 间隔离、`owner=workflow` / `scope=session` / `workflow.use-model` 与 raw invoke 禁止路径。
- isolated macOS arm64 package 通过受控 Local/Ollama-compatible Provider 完成两次 visible Workflow run：SQLite 记录两个独立 Workflow session、两个 `new / session` package log、每 session 2 turns，Provider 捕获恰好 2 次调用。manifest 现为 6 cases / 5 passed，packaged entrypoints=`corebox, assistant, workflow`，privacy scan passed；OmniPanel packaged 与 real-profile 继续 open。

### quickops: preserve CoreBox query and plugin identity through confirmed Pomodoro Flow

- CoreBox Flow payload 现在由统一 builder 保留 `{ item, query }`，并从 `meta.pluginName` 解析真实 sender/actor；通用 provider id `plugin-features` 不再被冒充为插件 identity，owner 缺失时 sender 回退 `corebox`、actor fail-closed 为 undefined。
- `FlowSelector` focused contract 改为真实 `quickops.start-pomodoro` requireConfirm target；用户确认后携带 one-time confirmation token。主进程 `resolveFlowPomodoroOptions()` 同时消费 direct `text` 与 CoreBox envelope 的 `query`，让 settings-driven custom template、CJK alias、cycle/long-break 参数穿过真实确认链，显式结构化字段继续优先。
- QuickOps main 114 tests、FlowSelector 4 tests、useDetach 10 tests，合计 128/128；focused ESLint、CoreApp node/web typecheck、`quickops:flow-ai:audit --strict` 与本切片 scoped `git diff --check` 已通过。该 focused 产品链不替代真实确认 UI 截图/录屏、clean-screen visual 或 packaged advanced-loop/quit evidence。

### touch-dev-toolbox: validate external URLs before the network gate

- toolbox 配置与 item action 的外链统一通过 `URL` parser canonicalize，只接受 HTTP/HTTPS；`file:`、`javascript:`、畸形或空 payload 在 permission check 前返回 `invalid-url`，不会触发 permission request 或 `openUrl`。
- 补齐 `network.internet` check 异常不继续 request，以及 `openUrl` SDK 缺失/调用失败的稳定 `open-url-unavailable` / `open-url-failed` blocked result；只有授权成功且 host capability 完成后才返回 `started`。
- Canonical dev-toolbox suite 12/12、package-test ESLint、Prelude ESLint `--no-ignore`、`node --check`、边界顺序检查与本切片 scoped `git diff --check` 已通过。R5 仍保持 partial，其他 shell / OS / network / fs 与 Widget sandbox 长尾继续开放。

### tuffex: make GroupBlock header toggle semantic without nesting actions

- `TxGroupBlock` 不再把整段 header `div` 直接绑定 click；collapsible 模式新增全幅原生 `button type="button"`，提供 `aria-expanded`、`aria-controls`、可见 focus ring 与浏览器原生 Enter/Space 激活，静态 group 不渲染交互入口。
- toggle button 与 `header-extra` 成为 sibling 层，标题/图标区域继续把 pointer 交给全幅 toggle，但 extra 中的 `TxButton` / 原生按钮不再嵌套在 toggle 内，也不会因冒泡意外折叠分组；既有 header/label/toggle class 与存储、动画、emit contract 保持不变。
- GroupBlock focused 5/5，连同 Tree/TreeSelect 相关回归共 14/14；focused ESLint、TuffEx 全包 `vue-tsc` 与本切片 scoped `git diff --check` 已通过。Roadmap R6 (UI / TuffEx) 继续保留其他非语义交互、legacy Menu 与 visual smoke 长尾。

### tuffex: add Tree roving focus and keyboard navigation

- `TxTree` 现在只保留一个可 Tab 进入的 enabled `treeitem`，disabled item 会被跳过；Enter/Space 执行选择，ArrowUp/ArrowDown/Home/End 移动焦点，ArrowRight/ArrowLeft 完成展开、进入子级、折叠与返回父级。
- 内置 caret/checkbox 保留 pointer 操作但退出行内 Tab 序列；`TxTreeSelect` 自定义 `TxCardItem` 同样把键盘入口交给外层 treeitem，并移除内外两层同时处理同一次 click 导致的重复 selection emit。
- Tree/TreeSelect focused 9/9，Checkbox/Transfer/Cascader 相关消费回归合计 25/25；focused ESLint、TuffEx 全包 `vue-tsc` 与本切片 scoped `git diff --check` 已通过。Roadmap R6 (UI / TuffEx) 仍保持 partial，其他主路径非语义交互、legacy Menu 与 visual smoke 继续开放。

### touch-translation: prove network provider fail-closed boundary

- canonical translation suite 新增行为级矩阵，从真实 `onFeatureTriggered('touch-translate')`、debounce 和 provider config 路径进入 `startTranslationRequest`，覆盖 permission SDK 缺失、`network.internet` 拒绝、check 异常与 request 异常。
- 每条场景都给 `http.get/post` 注入 trap，证明 permission failure 时 provider/network 调用保持为零；check 异常不会继续 request，拒绝/request 异常只请求 canonical `network.internet`。
- Focused network matrix 4/4、translation 本包 tests 11/11、package-test scoped ESLint、plugin `vue-tsc`、Prelude `node --check`、边界顺序检查与 `git diff --check` 已通过。canonical translation 全文件仍有 3 个既有 generated bundled-runtime ENOENT，未用本轮 focused 结果冒充完整 suite closure。

### tuffex: make DataTable row interaction explicit and keyboard accessible

- `TxDataTable` 新增默认关闭的 `interactiveRows`：只读表格继续不产生额外 Tab stop；opt-in rows 获得稳定 tabindex、pointer cursor、focus-visible 和 Enter/Space 行级激活，内部 button/control 的键盘事件不会冒泡触发行动作。
- Nexus updates、pending review 与 plugin list 三个真实 `@row-click` 表格已显式 opt-in；现有 mouse `rowClick` emit 与 row/column/class contract 不变。
- 同步修复 `TxContextMenuPanel`、`TxDropdownMenu`、`TxDrawer` 在 Nexus `noUncheckedIndexedAccess` 下暴露的索引类型缺口。DataTable focused 7/7、相关 TuffEx 44/44、ESLint、TuffEx `vue-tsc`、Nexus typecheck 与 `git diff --check` 已通过；Nexus typecheck 仍输出既有 vue-router Volar export warning，但退出码为 0。

### quickops: connect custom Pomodoro templates to Flow delivery

- `quickops.start-pomodoro` 的 confirmed Flow delivery 现在会把字符串或 object payload 中的 `text` 交给 canonical `parseQuickOpsQuery()`，把 settings-driven template 的 focus/break/cycle/long-break 参数传入 shared runtime；显式结构化字段继续优先，只由文本 parser 填补缺失值。
- 修复 CJK 自定义模板名称/别名只能在空格边界命中的问题；含中文关键字改为连续文本匹配，`开始写作冲刺` 可消费 `写作冲刺` 别名，disabled template 继续不匹配，英文模板仍保留词边界。
- CoreApp QuickOps 5 files / 142 tests、官方插件 26 tests、focused ESLint、主进程 typecheck 与 `git diff --check` 已通过；真实 CoreBox confirmation UI、packaged advanced-loop path、clean-screen visual 与 packaged quit cleanup evidence 仍开放。

### touch-system-actions: strengthen shell fail-closed evidence

- canonical plugin suite 不再依赖当前机器是否恰好缺少 safe-shell；测试显式注入 unavailable runner 并固定受支持 runtime platform，证明 shell capability 在 permission request 前阻断。
- 新增 permission check 抛错回归，断言不会继续 request `system.shell`，也不会进入 safe-shell runner；既有 SDK 缺失、拒绝、request 异常与 native main-window 独立路径继续通过。
- Focused Vitest 17/17、ESLint、Prelude `node --check`、边界顺序检查和 `git diff --check` 已通过；生产 Prelude 与 manifest 无需修改。

### touch-batch-rename: prove fs.write fail-closed boundary

- 新增 Prelude 行为测试，覆盖 apply 的 permission SDK 缺失、用户拒绝、permission check 异常与 request 异常，以及 undo 的 `fs.write` 拒绝路径。
- 测试在插件加载前注入 `fs/promises.rename` trap，并使用真实临时文件断言原文件保留、目标文件不存在；所有 blocked 路径同时保持 rename、确认 dialog、撤销记录 storage 读写为零。
- Focused `node --test` 5/5、ESLint `--no-ignore`、`node --check`、边界静态检查和 `git diff --check` 已通过；R5 继续保留其他 shell / OS / network / fs 与 Widget sandbox 长尾。

### tuffex: restore Dropdown state and keyboard navigation

- `TxDropdownMenu` 的可选 `modelValue` 不再被默认 `false` 强制成受控模式；未传 `v-model` 的既有用法现在由内部状态持有打开/关闭，同时继续发送 `update:modelValue` / `open` / `close`。
- Dropdown 打开后聚焦首个可用 menu item，支持 ArrowDown / ArrowUp 循环导航与 Home / End 跳转；嵌套 menu 的键盘事件不会被父 menu 接管。
- `TxDropdownItem` 补 Space 激活与 disabled `menuitem` / `aria-disabled` 语义；focused 9/9、ESLint、TuffEx 全包 `vue-tsc`、静态检查和 `git diff --check` 已通过。

### tuffex: add ContextMenu keyboard navigation

- `TxContextMenu` 打开后聚焦首个可用 menu item，支持 ArrowDown / ArrowUp 循环导航与 Home / End 首尾跳转，并在导航时跳过 disabled item。
- `TxContextMenuItem` 补 Space 激活；disabled item 继续阻断 select/close，同时保留 `role="menuitem"` / `aria-disabled="true"` 且不进入 Tab 序列。
- Focused ContextMenu 15/15、ESLint、TuffEx 全包 `vue-tsc` 与 `git diff --check` 已通过；row interaction、更多 legacy Menu 与 visual smoke 仍开放。

### touch-browser-open: bind specific-browser actions to detected targets

- specific-browser action 不再直接信任 item payload 的 browser `id/name/target`；每次浏览器检测先清空并重建仅内存 canonical map，执行时要求 `id + target` 精确匹配当前检测结果。
- 未知 action、未知 browser、同 ID 错配 target 在 permission request 前返回 `unsupported-action` / `browser-target-not-allowed`；合法 action 使用 canonical name/target 执行并写 recent storage，忽略 payload 伪造 name。
- 行为测试覆盖 unknown action/target、target mismatch、permission denied、permission SDK unavailable 与 canonical success/spawn 参数，共 6/6；ESLint、语法检查、边界顺序扫描和 `git diff --check` 已通过。

### tuffex: trap focus inside TxDrawer

- `TxDrawer` 在 visible modal 状态下接管 Tab：dialog root/外部焦点进入首个可聚焦控件，末尾 Tab 回到首项，首项 Shift+Tab 回到末项。
- Drawer 内没有可聚焦子控件时，Tab 保持焦点在 `role="dialog"` root；既有打开聚焦 root、Escape / mask / close button 关闭与关闭后恢复原焦点合同不变。
- Focused Drawer 13/13、ESLint、TuffEx 全包 `vue-tsc`、静态键盘扫描和 `git diff --check` 已通过；legacy Menu 与 visual smoke 仍开放。

### tuffex: make DataTable sortable headers semantic

- `TxDataTable` 可排序列继续使用 `<th scope="col" aria-sort>` 表格语义，但移除 `<th>` 自身的 tabindex、click 与 Enter/Space 手写处理。
- 排序 label/slot 与 sort indicator 迁入满尺寸 `button type="button"`，sortable cell 的 padding 转移到按钮，保留原点击面积、列宽、fixed/nowrap/header class 与三态排序合同；非 sortable header DOM 不新增包装。
- Focused DataTable 5/5、ESLint、TuffEx 全包 `vue-tsc`、静态扫描和 `git diff --check` 已通过；整行 row interaction 保留为后续独立切片。

### touch-window-manager: bind shell execution to runtime platform

- 修复 action payload 的 `platform` 被执行路径直接信任的问题：`executeAction` 现在只使用实际 `process.platform`，`onItemAction` 在 permission request 前拒绝 payload/runtime platform mismatch。
- unsupported runtime 同样在 permission 与 shell 之前 fail-closed，避免伪造 `darwin` / `win32` payload 选择错误的 AppleScript、PowerShell 或 `open -a` 分支。
- 新增 lifecycle 行为测试并给 `execFile` / `spawn` 注入 trap，覆盖 platform mismatch、unsupported runtime、permission SDK unavailable、denied、check failure、request failure；focused 6/6、ESLint、语法检查、执行顺序静态检查和 `git diff --check` 已通过。

### tuffex: make TxCheckbox semantic

- `TxCheckbox` 根节点从 `div role="checkbox"` 收为原生 `button type="button" role="checkbox"`，使用原生 disabled 与 Enter/Space 激活语义，移除手写 tabindex / keydown，并保留 `aria-checked`、label/slot、`update:modelValue` / `change` 和现有 class contract。
- 组件补最小 button reset，避免在表单中触发 submit 或继承浏览器默认边框、字体和背景。
- Checkbox focused 7 tests、DataTable / Tree / TreeSelect / Transfer / Cascader 直接消费者 19 tests、ESLint、TuffEx 全包 `vue-tsc`、静态语义扫描与 `git diff --check` 已通过；Roadmap R6 (UI / TuffEx) 仍保持 partial。

### quickops: expose advanced Pomodoro loop capability accurately

- `QuickOpsDiagnosticsInfo` 新增 `pomodoroAdvancedLoopSupported` 与 `pomodoroCustomTemplateCount`，CoreApp diagnostics producer 从当前 runtime/settings 生成真实只读能力状态，并在诊断文本中显示 loop support 与启用的自定义模板数量。
- 官方插件 settings summary 改为消费 host diagnostics，显示 `supported` / `unsupported` / `unknown-host-capability`；旧 host 缺字段时保持明确 unknown，不再固定标记 `pending-host-capability`。
- CoreApp QuickOps focused tests 123/123、官方插件 tests 26/26、主进程 typecheck 与 `git diff --check` 已通过。全文件 scoped ESLint 仍被目标文件既有风格债务阻断，本轮新增行未出现在报错位置；真实 advanced loop 产品路径、clean-screen visual 与 packaged app quit cleanup evidence 仍开放。

### tuffex: close TxStep verification and make TxSwitch semantic

- `TxStep` 原生 button 切片已通过仓库本地 Vitest 5/5、focused ESLint、静态语义扫描与 `git diff --check`；此前 pnpm non-TTY module-dir 清理提示不再作为验证阻塞。
- `TxSwitch` 根节点从 `div role="switch"` 收为原生 `button type="button" role="switch"`，使用原生 disabled 与 Enter/Space 激活语义，移除手写 tabindex / keydown，并保留 `aria-checked`、`update:modelValue` / `change` 和现有 class contract。
- Switch 样式补最小 button reset；focused Vitest 3/3、ESLint、TuffEx 全包 `vue-tsc`、静态语义扫描与 `git diff --check` 已通过。Roadmap R6 (UI / TuffEx) 仍保持 partial，继续收 legacy Menu/Drawer、剩余非语义交互与 visual smoke。

### touch-window-presets: prove shell permission fail-closed boundary

- 新增 Prelude lifecycle 行为级测试，覆盖 `system.shell` permission SDK 缺失、用户拒绝、permission check 异常与 request 异常四条路径。
- 测试在加载插件前注入 `execFile` trap，并断言四类失败都返回稳定 blocked reason、shell 调用次数保持为零；生产执行逻辑不变。
- Focused `node --test` 4/4、ESLint `--no-ignore`、`node --check`、执行顺序静态检查与 `git diff --check` 已通过；R5 仍保持 partial，继续收其他 shell / OS / network / fs 与 Widget sandbox 长尾。

### ai: harden packaged Workflow dispatch and clone persistence

- Workflow 编辑器在进入 typed Intelligence SDK 前会复制 reactive `toolSources`，避免 Vue proxy 触发 Electron structured-clone 失败。
- 新建或从内置模板派生的 workflow 现在生成 workflow-scoped step ID，并同步重写 model `previousStep` 引用，避免全局主键 `intelligence_workflow_steps.id` 与内置步骤冲突。
- focused workflow editor `12 tests`、CoreApp web typecheck、focused lint、production bundle 与 isolated macOS arm64 package 均通过。fresh-profile packaged run 已成功持久化并进入 `text.chat` 执行，最终以明确的 `[Intelligence] No enabled providers for text.chat` domain result 结束；该 smoke 不等同于 Provider 成功，也不关闭 Workflow entrypoint owner/scope context evidence。

### ai: productize tombstone context explain

- Intelligence Audit 现在对 `memory-tombstoned` package exclusion 独立计数，并在 inline summary 与 explain drawer 显示中英文“删除后移除”reason/notice。
- explain summarizer 继续只投影 sourceType/sourceId/reason/tokenEstimate；unknown reason 安全回退，不展示被删 MemoryItem、prompt 或 turn 原文。
- focused summarizer 9 tests、CoreApp web typecheck、catalog JSON parse 与 focused lint-error check 通过；packaged/real-profile evidence 未采集。

## 2026-07-13

### corebox: preserve programmatic query context

- Typed `setQuery` transport requests now carry optional `TuffContext` through the main-process renderer bridge, and CoreBox attaches that context only to the forced search triggered by the programmatic query.
- Plugin feature activation keeps an immutable submission snapshot while widget render metadata refreshes, preventing a refreshed custom-render item from replacing the feature payload executed by the plugin.

## 2026-07-11

### ai: productize archived context continuation

- 修复显式 continue 指向 archived/expired/idle session 时复用旧 `sessionId` 重插、触发主键冲突并退化为 current-input-only 的问题；现在创建新 session 与 metadata-only `session_start` checkpoint。
- 新 session 只继承一份经过既有 policy 校验的 CompressionSnapshot 或 secret-free legacy summary；blocked/missing 返回 excluded/unavailable，旧 raw turns、MemoryItem 和摘要正文不进入公开 context metadata。
- `ContextContinuationSummary` 已进入 utils/tuff-intelligence typed contract；官方 `touch-intelligence` widget 安全展示 boundary reason/status。CoreApp 59 tests、插件 42 tests、utils SDK 46 tests、plugin production build 与 node/web typecheck 通过；packaged/real-profile evidence 未采集。

### ai: close R9.2 P0/P1 context hygiene and entrypoint evidence

- R9.2 六个 closure 子任务实现 `6/6`：Memory governance/scope、host context execution/CoreBox、Memory Review、CompressionSnapshot、entrypoint/evidence 与 CoreBox AI dispatch idempotency 均完成；workspace/project memory 在稳定 `scopeRef` migration 前继续 fail-closed，本轮未执行 schema/data migration，自动长期记忆仍关闭。
- Workflow `Use Model` 以每 run 独立 session 执行，OmniPanel AI action 与 Assistant voice 使用 `new + light`；CoreBox 保留 new/continue/stateless。CoreBox set-query 现在把 trusted one-shot entrypoint context 绑定到实际 item execution，并抑制同值 reactive duplicate search，避免 Assistant 意图在搜索/执行边界退化为 CoreBox history。
- canonical `touch-intelligence` build 已同步到 CoreApp bundled runtime seed；同版本 signature drift 会在启动时刷新旧 seed，避免 packaged app 继续运行缺少 entrypoint context 的陈旧插件 bundle。
- 分级 evidence manifest 已通过：unit `1 passed`、controlled `1 passed`、packaged `2 passed`、real-profile `1 open`，privacy scan passed。isolated macOS arm64 packaged Electron 证明 CoreBox owner=`corebox`/scope=`retrieval` 与 Assistant owner=`assistant`/scope=`light`，每次操作各触发一次受控 `/api/chat`；OmniPanel/Workflow packaged 与真实用户 profile 不在本次完成声明内。

### ai: preserve CoreBox model selection and reconcile Stable status

- 修复 `touch-intelligence` 模型选项刷新时把 session 的 `selectedProviderId` / `selectedModel` 当成 `providerId` / `model` 读取、从而清空用户显式选择的问题；刷新后只在 provider/model 已不再可用时回退自动选择。
- 补强 AI 测试加载边界：mock harness 在 subject module 前注册，避免静态导入提前加载 Electron/Sentry 依赖；CoreApp AI 31 files / 178 tests、插件 Intelligence 40 tests、Intelligence package 36 tests 与 utils SDK focused 42 tests 已通过。
- `ai-2.5.0-plan-prd.md` 已与 Evidence Matrix、`TODO-AI.md` 和 visible evidence report 对齐：Stable packaged gate 为 13/13 passed，旧的 evidence-open 清单改为已完成；下一高优先级回到 R9.2 Memory governance/scope 与 host context execution。

### ai: fail closed unsafe Memory injection and plugin management

- ContextHygiene usable-memory 策略现在同时检查 enabled、normal privacy、正数 TTL、tombstone SQL 过滤和 scope：只允许 global 与 `sourceSessionId` 精确匹配的 session memory；workspace/project 在没有稳定 `scopeRef` 时不再注入，且应用层会对数据库结果再次执行同一 fail-closed policy。
- Memory 保存会同时扫描 content、summary 与 tags 的 secret pattern，避免安全正文配合敏感摘要/标签绕过 MemoryPolicy；`ttl` 合同明确为从最近 `updatedAt` 开始的正数毫秒生命周期。
- Plugin Intelligence facade 已移除 raw context prepare 与 Memory list/save/enable/delete，主进程 handler 同时按 `HandlerContext.plugin` 拒绝绕过 facade 的调用；raw typed-event handler regression 覆盖五个 host-only event。`revalidatePackageMemories()` 会在共享 assembler 前重新读取 tombstone/enabled/privacy/TTL/scope，移除 prepare 后失效项并更新 metadata-only package log。未执行任何 SQLite schema/data migration。

### ai: execute governed ContextPackage content in CoreBox

- 新增 typed `contextInvoke()` / `contextStream()` 与 host-owned `IntelligenceContextExecutionService`；stream/non-stream 共用 `ContextMessageAssembler`，忽略插件提供的 user/assistant history，只按 system policy -> validated summary -> recent turns -> Memory -> untrusted retrieval reference -> current input 组装有界 provider messages。
- Context execution 使用 `host:*` / `plugin:*` actor namespace 隔离 session，最终 Memory 复核紧邻 assembler；policy-blocked current input 不会通过 fail-soft 绕过，prepare/revalidate 不可用时只回退到经过清洗的 system + current input，并返回 metadata-only `context_prepare_failed` 摘要。无历史模式仍可消费 retrieval，但不会携带 summary/recent turns/Memory；成功响应会写入受治理 assistant turn。
- 官方 `touch-intelligence` 已迁移到新 contract，插件只持有 package/session/citation 安全摘要；CoreBox widget 增加新会话、继续、无历史三种显式模式，保留 provider/model 选择。旧宿主兼容 invoke 也会剥离插件 history，不能绕开 host-owned 边界；packaged Electron closure 见本日最新 R9.2 条目。
- `@talex-touch/tuff-intelligence` 现在直接复用 `@talex-touch/utils` 的 canonical `DEFAULT_CAPABILITIES`，消除两份默认 capability registry 漂移，同时保留 package 自有 message/runtime 类型扩展。
- Controlled verification：CoreApp AI `29 files / 173 tests`、官方插件 `41 tests`、utils Intelligence SDK `44 tests`、tuff-intelligence `36 tests` 通过；workspace node/web typecheck 与 `touch-intelligence` production build 通过。以上不替代 packaged Electron 可见证据。

### workspace: complete renderer and package optimization wave

- Added the repository-wide HTML dry-run audit at `docs/engineering/reports/optimization-dry-run-2026-07-11/index.html`, covering renderer complexity, Tuffex delegation, shared-utils candidates, OSAdapter bypasses, monolith boundaries, package naming, and generated artifacts.
- Extracted stateful renderer logic into focused CoreApp/Nexus/plugin composables, including user identity, dialog interaction/autosizing, locale orchestration, provider-registry administration, analytics data, and word-lyric runtime behavior.
- Migrated duplicated UI primitives to `@talex-touch/tuffex`, removed legacy wrapper files/callers, and added parity contracts for button, checkbox, icon, tag, tabs, and progress behavior.
- Consolidated canonical sleep, plugin image-data URL handling, indexing snapshot cloning, and environment/OSAdapter capabilities in `@talex-touch/utils`; system actions and app launching now route through typed adapters instead of local platform branching.
- Split the plugin transport, app provider, QuickOps, search/indexing, updater, governance, analytics, and provider-registry monoliths by runtime responsibility while preserving public behavior through focused contracts.
- Normalized package-backed plugin names, moved the internal analysis app to `apps/tuff-analyse`, promoted the builder example to `examples/tuff-builder.example.ts`, and removed approved generated outputs; CoreApp now exposes the documented package typecheck script.

### corebox: unify AutoPaste freshness gating

- CoreBox renderer hooks now share one clipboard freshness predicate and track whether active clipboard state came from implicit AutoPaste or an explicit user action.
- Hidden clipboard changes no longer populate active renderer state directly; shortcut reopen and implicit search refresh both reject ineligible or expired clipboard items, while explicit paste and plugin execution retain manual clipboard semantics.

## 2026-07-10

### docs: plan R9.2 ContextHygiene P0/P1 closure

- 新增 R9.2 ContextHygiene Trellis 父任务与 5 个子任务，补齐 PRD / Design / Implement，规划 `5/5`、实现 `0/5`；顺序为 Memory governance/scope -> host context execution/CoreBox -> Memory Review 与 CompressionSnapshot -> 多入口/evidence。
- 记录两项当前真实缺口：CoreBox 仅把 ContextPackage 安全摘要写入 metadata，retrieval/memory 尚未由宿主统一进入 provider messages；workspace/project memory 缺稳定 `scopeRef`，在迁移确认前必须 fail-closed。
- 同步 `TODO.md`、R8/R9 execution plan、2.5.4 PRD/details 与 Quality Baseline；自动长期记忆、R9.3 本地模型和 R9.4 ASR runtime 继续后置，SQLite schema/data migration 保留单独确认门禁。

### goal: snapshot Roadmap R4-R6 small-slice progress

- 当前 Goal `Roadmap R4-R6 小切片并行 QuickOps、Plugin Trust Boundary、UI/TuffEx，不抢当前稳定化窗口。` 记录为 `paused / partial`；本次只同步日期进度，不修改 scope，后续单独讨论是否拆分或收窄。
- Roadmap R4 (QuickOps) 已完成并验证 safe Flow `statefulRuntime` / cleanup marker、clean-screen visual contract marker 与 Pomodoro 默认只读模板 contract；真实 visual evidence、高级循环 runtime 与 app quit cleanup 仍开放。
- Roadmap R5 (Plugin Trust Boundary) 已完成并验证五个官方插件的 clipboard SDK / permission fail-closed 小切片，不回退 `navigator.clipboard`；shell / OS / network / fs 权限缺失路径和 Widget sandbox 仍开放。
- Roadmap R6 (UI / TuffEx) 已完成并验证 `touch-music` 与七个 TuffEx 语义清理切片；`TxCardItem` 默认非交互语义已收敛。`TxStep` 原生 button 源码与 focused test 调整已落，但 Vitest / ESLint 验证受 pnpm `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` 阻塞，因此不计为已验证闭环。
- 下一次 Goal 复盘重点：评估是否按 QuickOps runtime/evidence、Plugin permission matrix、TuffEx semantics/visual smoke 拆为三个更短、可独立关账的目标。

## 2026-07-07

### nexus: bound plugin store APIs

- `/api/store/search` now uses `searchStorePlugins` instead of loading every store plugin/version into the route handler; D1 mode pushes approval/category/keyword filters, latest visible approved version selection, total count, and limit/offset into SQL.
- `/api/store/plugins` now reuses the bounded store list helper with limit/offset metadata; compact listing returns only latest-version card fields, while non-compact D1 responses hydrate approved versions only for the current bounded page.
- Added store-search D1 indexes for approved plugin/category listing and approved version lookup, plus focused Nexus tests for D1 binding/mapping, memory fallback pagination/latest-version semantics, route pagination clamps, compact field trimming, and bounded D1 version hydration.
- Store front page now consumes compact `/api/store/search` directly with remote debounce, server-side category/keyword refresh, and offset-based "load more" pagination, so first paint no longer depends on fetching all store plugins for local filtering.
- Store front page detail overlay now lazy-loads the dialog, tab shell, metadata header, and shared detail renderers only when a plugin detail is requested, keeping interaction-only plugin detail code out of the initial store page import graph.

### nexus: trim dashboard first-visit imports

- Dashboard devices page now lazy-loads `GeoLeafletMap.client.vue` only when a device map is expanded, keeping Leaflet map code out of the first-visit synchronous import graph; added a focused performance boundary test for the lazy map contract.
- Dashboard overview page now lazy-loads `DashboardSparklineChart.client.vue` and `GeoLeafletMap.client.vue`, keeping ECharts/Leaflet client widgets behind the chart/map render boundary instead of the page's synchronous imports.
- Dashboard storage page now lazy-loads the sync details `FlipDialog` and sparkline chart client only when their UI boundaries render, trimming dialog/chart code from the storage route's first-visit synchronous imports.
- Dashboard team page now lazy-loads team action `FlipDialog` overlays and the credit trend sparkline client at their render boundaries, avoiding modal/chart code in the team route's first-visit synchronous imports.
- Dashboard account page now lazy-loads the profile edit `FlipDialog` only when the edit overlay opens, keeping dialog code out of the account route's first-visit synchronous imports.
- Dashboard notifications page now lazy-loads the browser setup `FlipDialog` only when the setup overlay opens, while keeping the setup trigger in the initial page without dialog code.
- Dashboard OAuth page now lazy-loads the create-app `FlipDialog` only when the create dialog opens, while keeping the primary create trigger in the route's initial UI.
- Dashboard API keys page now lazy-loads the create-key `FlipDialog` only when a create overlay opens, preserving both populated and empty-state create triggers without dialog code in the initial route graph.
- Dashboard admin analytics page now lazy-loads the geo `GeoLeafletMap.client.vue` widget behind the geo analytics data boundary, avoiding Leaflet code in the analytics route's initial synchronous imports.

### corebox: bound subsequence fallback scans

- SearchIndex subsequence fallback now pushes the subsequence shape into SQLite with an escaped `LIKE` prefilter, deterministic short-keyword ordering, and a hard 2k scan cap before JS scoring, reducing hot-path keyword rows scored in memory while preserving fuzzy recall.
- Added focused CoreApp coverage for LIKE prefilter generation, scan-limit clamping, and fallback result ordering.

### corebox: parallelize hot search-index reads

- AppProvider 与 FileProvider 搜索首段 now dispatch exact keyword lookup, short-query prefix lookup, and FTS lookup together, so independent SQLite/SearchIndex reads overlap instead of stacking on the user-visible `onSearch` path.
- Added deterministic CoreApp tests proving prefix/FTS reads start before exact lookup resolves; n-gram/subsequence fallback remains gated after first-pass candidate aggregation.
- AppProvider and FileProvider search now observe `AbortSignal` before starting search-index work, after parallel candidate reads, and after candidate DB fetch/processing boundaries, avoiding stale query row loads/scoring when CoreBox supersedes app/file searches.
- Search gatherer now gives each provider call a per-task `AbortSignal`, aborts it on provider timeout, and clears fast-layer timeout timers once fast providers complete, so timed-out fast/deferred providers stop stale work and completed fast searches do not leave extra pending timers.

### nexus: bound intelligence chat and provider probe streams

- `/api/admin/intelligence/chat` and `/api/dashboard/intelligence/providers/:id/probe-stream` now clamp provider/request stream timeouts to 5s–120s and apply them to stream open plus per-chunk waits, so stalled LLM providers produce typed SSE errors and close instead of leaving callers waiting indefinitely.
- LangChain provider clients now use static imports and pass timeout through OpenAI/Anthropic-supported config paths; added focused fake-timer utility coverage for bounded promises and async iterables.

### intelligence: surface orchestration decisions as AEP events

- `@talex-touch/tuff-intelligence` now dispatches `skillRequests` and `subAgentTasks` from normalized agent decisions as first-class AEP runtime envelopes (`skill.request` / `subagent.task`) instead of silently dropping them.
- Added focused DecisionDispatcher coverage that preserves request/task payload identity and correlation ids, giving CoreApp/Nexus callers a stable hook for LangChain/DeepAgent-style skill loading and delegated agent execution.

### nexus: bound shared runtime bridge stalls

- Nexus intelligence-agent shared runtime bridge now enforces a bounded AEP stream timeout, emits a `shared_runtime_timeout` error event, and persists failed runtime session state instead of letting `/api/admin/intelligence-agent/session/stream` callers wait indefinitely.
- Added focused bridge tests covering the successful shared AEP stream path and a fake-timer never-yielding runtime stream, locking the failed metrics/session behavior without sleeping in real time.

### corebox: avoid stale file search cleanup waits

- FileProvider search now schedules stale search-index candidate removal off the user-visible `onSearch` path, so missing DB rows no longer make file search wait on FTS cleanup or worker initialization latency.
- Added focused CoreApp coverage where stale candidate cleanup never settles; `onSearch` still returns an empty result promptly while scheduling `removeProviderItems` best-effort cleanup.

### corebox: batch app search exact keyword lookup

- AppProvider 多词精确搜索复用现有 `SearchIndexService.lookupByKeywords` 批量查询，一次读取 term / phrase 命中集合，避免按 term 并发打 `keyword_mappings` 查询造成可感知延迟与 SQLite 读放大。
- 新增 focused AppProvider 测试，锁定多词交集语义、phrase lookup 复用 batch 结果、候选加载仍只返回共同命中应用，并确保旧的 per-term `db.select({ itemId })` 路径会失败。

### corebox: align AutoPaste freshness behavior

- AutoPaste 快捷键唤起时刷新剪贴板快照，并统一以 `freshnessBaseAt` / `observedAt` 判断新鲜度；超过 `autoPaste.time` 的旧内容不会再经由短文本或重复长文本路径自动填入。
- `autoPaste.time = 0` 明确保留为无限制，`-1` 为关闭；Nexus CoreBox 架构文档同步为当前实际行为。

## 2026-07-06

### docs: refresh P0 roadmap and execution order

- 当前规划入口统一到 root / CoreApp `2.4.13-beta.3`，避免 README / TODO / Roadmap / Quality Baseline 继续停留在 `2.4.13-beta.1` 或旧 HEAD 口径。
- 首要任务顺序更新为：先拆分并验证当前 dirty worktree，再收尾 Trellis bootstrap，然后推进 R3 attach-only natural evidence、Nexus deployed preview evidence，最后等待 R1 signing materials 闭环。
- R2 AI Stable 当前按 13/13 visible surfaces passed 处理；后续 Assistant / OmniPanel / screenshot 只作为产品化 follow-up，不反向阻塞 Stable gate。

## 2026-07-04

### docs: add stability and architecture optimization entry

- 新增 `docs/plan-prd/04-implementation/Stability-Architecture-Optimization-2026-07-04.md`，把当前文档读取顺序、稳定性优先级、架构代码优化落点、执行切片和最小验证矩阵集中到一个实施入口。
- 同步 `docs/plan-prd/README.md`、`docs/INDEX.md` 与 `docs/plan-prd/04-implementation/README.md`，让稳定性 / 架构优化入口可从主文档索引进入。
- 修正 `docs/plan-prd/docs/PRD-QUALITY-BASELINE.md` 的当前执行版本口径，移除过期本地 `HEAD` / dirty worktree 描述，避免长期质量基线承载易漂移环境事实。

### nexus: record guarded performance status and deployed preview gate

- Nexus performance 当前记录为约 `98%` guarded：local Wrangler runtime smoke、PWA precache trim、Cloudflare root SQL dump retention、bfcache source guard、worker/runtime evidence guard 与 deployed preview collector guard 已闭合。
- 最终 production 结论仍缺 deployed Cloudflare Pages preview HAR、真实 provider callback smoke、authenticated dashboard runtime smoke 与真实 bfcache hit；完成口径以 `node build/check-runtime-evidence.mjs --require-deployed-preview` 通过为准。
- `review-wlcb1-new-api-dryrun` 是独立只读运维评估，已归档为完成；不关闭 Nexus performance / Cloudflare production gate。

## 2026-06-27

### r9: add manual Memory Review and tombstone list gate

- Intelligence Audit 新增 host-side Memory Review 最小面板：用户手动输入候选后先调用 `contextEvaluateMemory`，只有 `suggested` 且内容未变更时才暴露显式保存按钮并调用 `contextSaveMemory`；`rejected` / `needs_review` 保持 fail-closed，不写库、不走插件侧自动长期记忆。
- 新增 `contextListMemories` 与 `contextSetMemoryEnabled` typed SDK / CoreApp channel，默认只返回 normal、未 tombstone 的 MemoryItem；Memory Review 面板已能展示已保存记忆、禁用/重新启用记忆，并通过 `contextDeleteMemory` 写 tombstone 删除。
- 新增 / 更新 focused tests 覆盖先评估后保存、rejected / needs_review 不暴露保存入口、内容变更后必须重新评估、保存后刷新列表、禁用走 `memory:set-enabled`、删除走 tombstone，以及 memory typed event mapping；R9.2 仍需继续补完整 Memory 面板搜索/编辑、OmniPanel/Workflow/Assistant 最近路径与更多真实数据 evidence。
- `TODO.md` 新增 R9.2 ContextHygiene 剩余 TODO 专项表，`ai-2.5.4-context-hygiene-memory-details.md` 的验收清单改为状态化表格，并同步 README 与 R8/R9 执行计划，明确剩余 CompressionSnapshot、Memory 搜索/编辑/来源审计、entrypoint integration 与真实数据 evidence。

## 2026-06-24

### coreapp: close assistant floating ball visible evidence

- `assistant-floating-ball-entry` visible surface 标记为 `passed`，绑定 packaged Assistant floating ball probe JSON 与 Settings / visible / drag persist / Voice Panel screenshots。
- 悬浮球位置保存增加立即落盘入口，避免拖动后重启丢失位置；packaged probe 已覆盖 220/220 -> 316/292 拖动、重启后位置持久化。
- Voice Panel opened 事件改为窗口广播路径，避免点击悬浮球打开面板时被 renderer 回包阻塞；证据截图展示 `翻译剪贴板图片` 与 `截图并翻译` 入口。
- `assistant-screenshot-translate` 仍保持 pending：下一步继续采 packaged clipboard image translate、screenshot translate、pin window、provider unavailable 与 screenshot permission/unsupported failure evidence。

### r7: fail-close Nexus governance evidence sources

- Governance report evidence 拆开 preview / production authenticated cockpit，并统一使用 `live` / `d1` / `r2` / `local-only` / `memory` / `open` source 语义。
- Storage smoke 只有真实 R2 write/read/delete 且 `evidenceSource=r2` 才晋级 `r2`；browser notification、本地 storage smoke、dry-run / consumed provider quota smoke 不晋级 production evidence。
- Notification live-send 只有 credential-backed external `sent` 且 `evidenceSource=live` 才晋级 `live`；D1 readiness 已接入 `d1-production` report evidence，缺 binding / migration / backfill / index 时保持 open blocker。
- Governance report API 记录 `governance.operator_cockpit.viewed` 低敏审计，包含 environment / format / deployment id source，作为 production / preview browser evidence 的辅助索引而非替代证据。
- Direct invoke provider quota 校验改为按 capability channel 在 dispatch 前阻断，channel-specific exhausted quota 不进入模型调用、不扣 credits、不写 provider request 伪证据；R7 仍保持 partial，等待真实 production / preview 采证。

### r8: land locale core and plugin localized manifest foundation

- `packages/utils/i18n` 新增共享 Locale Core：规范 `zh-CN` / `en-US` 与短码 `zh` / `en` 映射，并提供显式 fallback chain。
- 新增 `LocalizedText` / `LocalizedList` 纯 resolver；CoreApp main i18n helper 与 `$i18n:key` resolver 已复用共享 locale normalize。
- CoreApp 插件 loader 支持 localized `displayName` / `description` / feature name-desc-keywords / permission reasons，运行时保留稳定 `manifest.name` 作为插件 ID，并在插件列表、详情与安装权限确认展示解析后的本地化文本。
- Focused 验证：`packages/utils` i18n 单测、CoreApp plugin loader 单测、官方插件 manifest boundary、CoreApp node typecheck 与 scoped ESLint 已通过；Domain Lexicon、Plugin SDK facade、CatalogService 与质量门禁仍按 R8 后续 phase 推进。

### r9: strengthen local knowledge metadata retrieval

- `LocalKnowledgeEngine` 的 metadata filters 支持 dotted nested path 与数组包含匹配，检索和 Context Builder 继续保留 FTS5 / SQLite / citation 主路径，不引入 embeddings 或 vector DB。
- `KnowledgeSearchInput.metadata` 注释补明确切匹配语义：顶层 key、嵌套 path、数组 scalar 包含；便于 2.5.4 ContextHygiene 消费更细粒度 retrieval/citation 来源。
- ContextHygiene retrieval scope 现在把 2.5.3 `citation`、document id、source type/uri、retrieval status 与 degraded reason 写入 `ContextPackage.items[].metadata`，并把 retrieval summary 写入 package log metadata，补上 2.5.3 -> 2.5.4 的 citation/explain 桥接。
- 新增 metadata-only `contextListPackageLogs` / `contextListCheckpoints` typed SDK / CoreApp channel，可按 session / trace 读取 package log source id、reason、token estimate、citation/status/degraded metadata，并按 session/type 读取 checkpoint boundary reason/context scope/metadata，不返回 prompt/turn content，为后续 explain drawer 提供真实读取入口。
- `@talex-touch/tuff-intelligence` 镜像 SDK 已补齐 knowledge/context typed events 与 `contextListPackageLogs` / `contextListCheckpoints`，CoreApp Intelligence Audit 日志展开区可按 trace 懒加载 context package metadata-only 摘要，并按 session 显示 checkpoint boundary type/reason/scope/metadata keys；ContextPackage metadata-only explain drawer 外壳已展示 included / excluded source id、reason、token estimate 与 citation metadata，覆盖 excluded/pruned/policy-blocked 证据，不展示 prompt/turn/retrieval content。
- 官方 `touch-intelligence` CoreBox AI Ask 在 text.chat / vision.ocr 调用前 fail-soft 调用 `contextPrepareTurn`，把 ContextPackage 安全摘要写入 invoke metadata、widget payload 与 item meta；ContextPackage 内容不回灌 prompt，ContextHygiene 不可用时继续原 AI Ask 流程。
- ContextHygiene 新增只读 `contextEvaluateMemory` typed SDK / CoreApp channel，可对显式记忆候选返回 `suggested` / `rejected` / `needs_review`，并在写入前拦截 secret、sensitive review 与用户 opt-out；官方 `touch-intelligence` CoreBox AI Ask 仅在用户显式“记住 / remember”时 fail-soft 生成 memory policy 摘要并写入 metadata/widget payload，该入口不写 SQLite、不自动保存长期记忆。
- Focused `intelligence-local-knowledge-engine`、`intelligence-context-hygiene`、utils / tuff-intelligence transport SDK 与官方插件 tests 已通过；R9.1/R9.2 仍需继续补完整 explain drawer、OmniPanel/Workflow/Assistant 最近路径与更多真实数据 evidence。

### touch-music: reduce player control semantic debt

- `IconButton` 与 `PlayPause` 从 `div role="button"` 收为原生 `button`，补齐 click emit、`aria-label` / `aria-pressed` 与默认 button 样式 reset。
- Footer 播放控制、全屏歌词控制、搜索结果关闭条与歌词入口改为可聚焦语义按钮，减少 `span/div @click` 债务。
- `FooterFunction` 播放模式切换从模板内赋值改为显式 handler，并保持本地状态与 `musicManager.playManager.playType` 同步；focused ESLint、Vite production build 与 `git diff --check` 已通过。

### touch-translation: gate result copy through plugin clipboard SDK

- `TranslationCard` 复制翻译结果从 `navigator.clipboard.writeText` 改为 `useClipboard().writeText`，复制动作回到插件 Clipboard SDK / permission gate。
- 新增 `TranslationCard.clipboard.test.ts`，覆盖 SDK 可用时写入与 SDK unavailable 时 fail-closed、不回退浏览器原生 clipboard。
- Focused `vitest`、ESLint、`vue-tsc --noEmit` 与 `git diff --check` 已通过；UnoCSS web font fetch 在测试中只出现外部字体超时警告，不影响测试结果。

### touch-emoji-symbols: tighten clipboard copy fail-closed boundary

- Emoji / symbol copy action 继续走插件 `clipboard.writeText`，并在 `clipboard.write` permission SDK 缺失、请求异常、用户拒绝时返回明确 blocked reason。
- Clipboard SDK 缺失或写入异常时返回 `clipboard-unavailable` / `clipboard-write-failed`，不落入静默失败或原生剪贴板回退。
- Focused `node --test` 覆盖 denied、permission SDK unavailable、clipboard SDK unavailable、permission request failed、clipboard write failed 与 granted success；静态扫描确认未使用 `navigator.clipboard`。

### touch-snippets: fail closed on clipboard read/write boundaries

- `readClipboardText` 修正为检查 `permissionResult.granted`，clipboard.read 被拒、permission SDK 缺失或 clipboard SDK 缺失时不再继续读取剪贴板。
- `writeClipboardText` 增加 clipboard SDK 缺失与写入异常的显式 blocked reason；导入剪贴板片段包在读取失败时返回 blocked，不再把空内容送进 import path。
- Focused `node --test` 覆盖 clipboard.read denied 不触发读取、read/write SDK unavailable 与 write failure；静态扫描确认未使用 `navigator.clipboard`。

### touch-dev-utils: tighten copy action clipboard boundary

- 开发工具复制 action 的 permission gate 从 boolean 结果升级为 `{ granted, reason }`，permission SDK 缺失、用户拒绝或请求异常时返回明确 blocked reason。
- Clipboard SDK 缺失或写入异常时返回 `clipboard-unavailable` / `clipboard-write-failed`，不落入静默失败或原生剪贴板回退。
- 新增 `index.test.cjs` 与 `pnpm -C plugins/touch-dev-utils test`，覆盖 permission SDK unavailable、clipboard SDK unavailable、write failure 与 granted success；scoped ESLint 已通过。

### touch-text-tools: tighten copy action clipboard boundary

- 文本工具复制 action 的 permission gate 从 boolean 结果升级为 `{ granted, reason }`，permission SDK 缺失、用户拒绝或请求异常时返回明确 blocked reason。
- Clipboard SDK 缺失或写入异常时返回 `clipboard-unavailable` / `clipboard-write-failed`，不落入静默失败或原生剪贴板回退。
- 新增 `index.test.cjs` 与插件本地 `package.json` test script，覆盖 permission SDK unavailable、permission request failed、clipboard SDK unavailable、write failure 与 granted success。

### touch-quickops: mark stateful cleanup flow payloads

- QuickOps safe Flow 动作 payload 增加 `statefulRuntime` 标记，便于 CoreApp runtime 明确识别状态型 QuickOps 动作。
- `stop-*` / `reset-*` 清理型动作额外标记 `cleanup: true`；`pause` / `resume` / `lap` 保持状态动作但不误标为 cleanup。
- 插件自测覆盖 payload / item meta 标记、敏感 query 不进入 dispatch payload、Flow SDK unavailable fail-closed；`pnpm -C plugins/touch-quickops test` 与 `git diff --check` 已通过。

### touch-quickops: expose screen-clean visual contract marker

- `quickops.clean-screen` 与 `quickops.stop-clean-screen` 插件 item 增加 `visualContract.id = quickops-screen-clean-visual`，与 CoreApp visual evidence checklist 对齐。
- marker 只作为低敏 UI/evidence routing contract，不新增 runtime dispatch payload、不伪造 visual evidence，也不绕过 start clean-screen 的 confirmation requirement。
- 插件自测覆盖 stop clean-screen safe Flow 与 start clean-screen confirmation-required 两条路径；QuickOps focused `node --test` 已通过。

### touch-quickops: expose Pomodoro default template contract

- QuickOps settings summary 从 diagnostics 默认值生成只读 `pomodoroTemplates` contract，暴露默认 focus/break 模板的 `focusMs`、`breakMs`、`cycles` 与 `state=read-only`。
- `pomodoroAdvancedLoopState` 明确标记为 `pending-host-capability`，不在插件侧伪造高级循环 runtime 或绕过 host policy。
- 插件自测覆盖 settings meta 中的 Pomodoro 默认模板 contract；QuickOps focused `node --test` 已通过。

### tuffex: make TxNavBar action zones semantic

- `TxNavBar` 左/右 action zone 从 clickable `div` 收为原生 `button`，补齐 `aria-label`、disabled 与键盘/focus 语义。
- 默认 back 行为继续同时发出 `back` 与 `click-left`；空 left/right slot 保持 disabled，不产生空点击事件。
- Focused `nav-bar.test.ts` 覆盖默认返回、自定义 slot、空 action zone 和 disabled 边界；TuffEx focused Vitest、ESLint、静态 clickable-div 扫描与 `git diff --check` 已通过。

### tuffex: make TxTabItem semantic

- `TxTabItem` 根节点从 `div role="button"` 收为原生 `button type="button"`，移除手写 tabindex / Enter 处理并使用原生 disabled 语义。
- 保留既有 class / fake-background 视觉合同，补 button reset 样式，避免默认边框、字体或背景影响 Tabs 现有外观。
- Focused `tabs.test.ts` 覆盖 tab item button 语义、disabled 属性和禁用 tab 不切换；TuffEx focused Vitest、ESLint、静态 clickable-div 扫描与 `git diff --check` 已通过。

### tuffex: make TxBlockLine link rows semantic

- `TxBlockLine` 非 link 模式保留普通展示 `div`，不再携带 `role="button"` / tabindex；link 模式改为原生 `button type="button"`。
- 保留既有 class / fake-background 视觉合同，补 button reset 样式，避免默认按钮边框、字体或背景影响 group-block 外观。
- Focused `group-block.test.ts` 覆盖普通行无交互语义、link 行 button 语义与 click emit；TuffEx focused Vitest、ESLint、静态 clickable-div 扫描与 `git diff --check` 已通过。

### tuffex: make TxFileUploader drop zone semantic

- `TxFileUploader` drop zone 从 `div role="button"` / `div @click` 收为原生 `button type="button"`，内部 browse 文案改为视觉 `span`，避免嵌套按钮。
- Disabled 状态使用原生 `disabled` 阻断 browse activation，并保留 existing drop / drag / file list class contract。
- Focused `file-uploader.test.ts` 覆盖 drop zone button 语义、disabled browse 阻断与文件 add/remove；TuffEx focused Vitest、ESLint、静态 clickable-div 扫描与 `git diff --check` 已通过。

### tuffex: make TxSegmentedSlider segments semantic

- `TxSegmentedSlider` segment 从 `div role="button"` / 手写 Enter-Space 处理收为原生 `button type="button"`，使用原生 disabled 与键盘激活语义。
- 保留 segment/dot/label class contract，补 button reset 样式，避免默认按钮边框、背景或字体影响现有滑块视觉。
- Focused `segmented-slider.test.ts` 覆盖 segment button 语义、active/completed 状态、disabled 阻断与 click emit；TuffEx focused Vitest、ESLint、静态 clickable-div 扫描与 `git diff --check` 已通过。

### tuffex: make TxCollapseItem header semantic

- `TxCollapseItem` header 从 `div role="button"` / 手写 Enter-Space 处理收为原生 `button type="button"`，使用原生 disabled 与键盘激活语义。
- 保留 header / arrow / content class contract，补 button reset 样式，避免默认按钮边框、宽度或字体影响 collapse 外观。
- Focused `collapse.test.ts` 覆盖 header button 语义、aria-expanded / aria-controls、多面板和 accordion toggle、disabled 阻断；TuffEx focused Vitest、ESLint、静态 clickable-div 扫描与 `git diff --check` 已通过。

### tuffex: clean TxCardItem default non-interactive semantics

- `TxCardItem` 默认不再给非 clickable 卡片设置 `role="button"` / `tabindex="-1"`，避免展示型卡片被辅助技术识别为按钮。
- clickable 模式继续支持调用方显式传入 role，并保留当前容器型 click/Enter 行为，避免破坏 right slot 内嵌按钮等既有用法。
- Focused `card-item.test.ts` 覆盖默认非交互语义、clickable 显式 role、disabled 阻断与现有 slot/avatar 渲染；TuffEx focused Vitest 与 ESLint 已通过。

### nexus: close provider migration evidence dry-run

- `provider-migration-evidence` visible surface 标记为 `passed`，绑定 Nexus local-only dry-run migration summary artifact。
- Evidence 覆盖 migration summary、planning readiness、migrated/skipped/failed counts、`migration_dry_run_only` / `migration_not_executed` blockers 与 secret redaction。
- 明确 dry-run evidence 不声明 registry-primary runtime readiness；`provider-registry-observability`、Assistant 与 Workflow broader surfaces 仍 pending。

### docs: plan R8/R9 next-stage batches

- 新增 `R8-R9-Next-Stage-Execution-Plan-2026-06-24.md`，把 R8 i18n / Domain Lexicon / Catalog 2.6.0 与 R9 AI 2.5.x 后续能力拆成 next-stage 分批计划。
- R8 推荐先做 audit baseline、Locale Core、`LocalizedText` / `LocalizedList` 与插件 manifest localized metadata，再推进 Domain Lexicon、Plugin SDK facade、CatalogService 与质量门禁。
- R9 推荐先做 2.5.3 Local Knowledge Retrieval 与 2.5.4 ContextHygiene，再推进 2.5.5 Local Model Runtime 和 2.5.8 ASR Provider Runtime；这些批次不抢当前 R1/R2/R3 稳定化窗口。

### r3: add durable indexing task audit fields

- Indexed source task history 增加 `durationMs`、`reason`、`trigger`、`attempt`、`errorCode`、`errorMessage` 等低敏审计字段，scan/watch/reconcile/reset builder 与 runtime 写入统一填充。
- 生产路径继续复用 `SqliteIndexingTaskStateStore` / `indexed_source_task_state` 持久化 recent task history，并对白名单字段做 sanitize / clone，避免未知持久 JSON 透传到 diagnostics。
- Settings indexing source diagnostics task chip 展示 duration / trigger / reason / attempt / code；focused utils/CoreApp/renderer tests 已覆盖。该切片不新增 SQLite schema、不迁移 FTS ownership、不改 `scan_progress` source scope，packaged Settings evidence 仍待补。

### r3: add read-only search index migration preflight

- 新增 `search:index-migration:preflight` CLI 与纯 report builder，用 `PRAGMA query_only = ON` 只读检查真实 SQLite profile，不执行 schema/data migration，也不清理 FTS 或 `scan_progress`。
- Preflight report 覆盖 required tables、`scan_progress` path-only/source-scoped shape、blank/invalid progress rows、legacy `file_fts` retain-unchanged policy、`search_index` FTS5 shadow tables、provider row parity、keyword/meta orphan 与 meta coverage，并新增 `migrationDryRun` plan 输出 approval/blocker、预计影响 rows、rollback 与 verification。
- CLI 支持 `--output <report.json>` 生成可附到迁移审批的只读 evidence artifact；focused tests 覆盖 path-only、blocked、clean source-scoped、unsafe rows report 与文件落盘。该切片只提供 SQLite/FTS durable ownership 与 `scan_progress` source-scoped migration 前置证据，不代表真实迁移已执行。

### r3: make scan_progress runtime source-scope compatible

- 新增 `scan-progress-schema` helper，运行期检测 `scan_progress` 是否存在 `source_id`，避免在真实 schema migration 前硬编码 path-only 假设。
- FileProvider scan progress 读取、runtime reset cleanup 与 SearchIndex worker upsert 在 source-scoped 表上按 `file-provider` + path 隔离读写；旧 `scan_progress(path primary key, last_scanned)` 表继续走现有 path-only Drizzle 逻辑。
- Focused tests 使用真实临时 SQLite 覆盖 source-scoped read/delete/upsert isolation；该切片不创建/迁移 `scan_progress` schema，不执行数据 backfill。

### r3: add controlled scan_progress source-scope migration helper

- `planScanProgressSourceScopeMigration()` 只读输出 `scan_progress` source-scoped migration 的 approval、schema/data rewrite、blocker、rollback 与 verification 信息。
- 新增 `search:scan-progress-migration` CLI，默认只读输出 plan；只有显式传 `--execute --confirm-source-scope-migration` 才会执行 path-only -> `PRIMARY KEY(source_id, path)` 迁移，使用 staging table、`BEGIN IMMEDIATE`、`scan_progress_path_only_backup` 与 path index。
- Focused tests 使用真实临时 SQLite 覆盖旧 DB 迁移、新 DB 初始化、unsafe rows blocked、未确认拒绝执行与 post-migration source-scoped shape；该 helper 尚未接入生产 DB migrations，也未执行真实 profile 迁移。

### r3: add Settings indexing diagnostics evidence verifier

- 新增 `settings:indexing-diagnostics:verify` CLI，可读取 CoreBox indexing diagnostics JSON 或 packaged probe envelope，并复用 Settings recent task chip helper 验证 recent task `jobId/time/summary` 与 `duration/trigger/reason/attempt/code` 审计字段可见。
- Verifier 输出只包含 source/chip/audit gate 摘要，不回显 raw diagnostics/root path；focused tests 覆盖通过、缺字段失败与 `diagnostics.sources` envelope。
- 该切片只提供 durable job history packaged evidence 的 JSON 门禁，不等同于真实 Settings 截图/录屏已完成，也不新增 SQLite schema 或执行迁移。

### r3: add packaged indexing diagnostics probe entry

- 新增 `visible:experience:indexing-diagnostics-probe` CLI，复用 packaged Electron CDP 采样模式，可 attach 到已运行 packaged profile 或启动 isolated userData，打开 Settings File Index，读取 typed indexed-source diagnostics，并生成 diagnostics JSON、verifier JSON、Settings/source detail DOM 与截图 artifact 路径。
- Probe 明确只读，不触发 scan/reset/reconcile、FTS rebuild 或 schema migration；focused tests 覆盖 Settings target selection、artifact naming、通过与缺失 evidence failure matrix。
- 该切片把 durable job history packaged Settings evidence 推进到可采集入口，但尚未对真实 packaged app 运行，不关闭真实截图/录屏 evidence。

### r3: add production migration readiness auditor

- 新增 `search:production-migration-readiness` CLI，只读检查 CoreApp `schema.ts`、资源迁移目录、Drizzle journal 与 `SearchIndexService` FTS runtime creation ownership，不打开 SQLite、不运行 migration、不 rebuild FTS。
- Report 输出 `scanProgressSchema`、source-scoped `scan_progress` migration、`indexed_source_task_state` schema/migration、`search_index_meta` migration 与 `search_index` FTS durable ownership readiness，并列出 blocker/action/verification。
- 当前真实仓库 readiness 为 `blocked`：`scan_progress` schema 仍是 path-only，source-scoped `scan_progress` 与 `indexed_source_task_state` 资源迁移缺失，`search_index` FTS5 仍由 runtime 创建；`search_index_meta` 资源迁移已存在。该切片只补生产迁移可审计入口，不执行 schema/data migration。

### r3: add scan_progress source-scope copy simulation

- 新增 `search:scan-progress-simulate` CLI，用 `VACUUM INTO` 从目标 SQLite 生成 simulation copy，并只在副本上执行 `runScanProgressSourceScopeMigration()`。
- Simulation report 输出源库前后 `scan_progress` snapshot、copy migration 前后 plan/snapshot、migrated rows、backup rows、source-id row counts 与 gate blockers，证明源库未被修改且副本迁移后为 source-scoped shape。
- Focused tests 覆盖 path-only source 成功仿真、unsafe rows blocked 与 CLI artifact 落盘。该工具不替代生产 DB migration 接入或真实 profile execute approval。

### r3: add FTS ownership copy simulation

- 新增 `search:fts-ownership-simulate` CLI，用 `VACUUM INTO` 从目标 SQLite 生成 simulation copy，并只在副本上应用候选 durable FTS ownership DDL。
- Simulation report 覆盖 `search_index` required columns、FTS5 shadow tables、`search_index_meta`、keyword mapping indexes、legacy `file_fts` retain-unchanged policy、row discard 与 full-reindex impact，并校验源库前后 snapshot 未变化。
- Focused tests 覆盖缺失 `search_index` 创建 durable FTS shape、legacy FTS 缺 `content` 列时的 rebuild impact、CLI artifact 落盘。该工具不执行生产 migration，不关闭真实 SQLite/FTS durable ownership blocker。

### r3: harden packaged indexing diagnostics probe targeting

- `visible:experience:indexing-diagnostics-probe` 的 source detail 打开逻辑改为优先匹配目标 source 行，避免在 Settings 搜索源诊断列表中误点第一个 `详情` 按钮。
- Focused test 覆盖 `file-provider` 行选择，确保 Browser Bookmarks / Applications / File Index 多行同时存在时会打开 File Index。
- 本机 isolated `dist/mac-arm64/tuff.app` 试采已能打开 File Index detail 并生成 diagnostics / verifier / DOM / screenshot artifact；因 isolated profile 没有 recent task history，verifier 仍正确失败，真实 durable job history evidence 仍需 attach 到已有 recent task 的 packaged profile 或受控 profile。

### r3: add controlled packaged indexing diagnostics seeded evidence

- `visible:experience:indexing-diagnostics-probe` 新增 isolated-only `--seedRecentTaskEvidence`，会在临时 userData 中写入低敏 `indexed_source_task_state` recent task，用于证明 packaged Settings File Index detail、recent task chip 与 verifier gate 链路可通过。
- Attach-only `--remoteDebuggingUrl` 禁止 seeded evidence，focused test 覆盖 seed/attach 互斥；probe JSON 会标记 `seededRecentTaskEvidence`，避免与自然真实 profile history 混淆。
- 本机 isolated `dist/mac-arm64/tuff.app` seeded run 已生成 `/tmp/tuff-r3-indexing-diagnostics-seeded` artifact，`ok=true` 且 verifier passed；该证据不替代真实 scan/watch/reconcile/reset recent task 截图/录屏，也不执行 schema/data migration。

### r3: add isolated packaged maintenance reset evidence

- `visible:experience:indexing-diagnostics-probe` 新增 isolated-only `--runMaintenanceAction scan|reconcile|reset`，通过 typed `app:indexed-source:*` maintenance IPC 触发受控运行时任务；该选项禁止与 attach-only `--remoteDebuggingUrl`、`--seedRecentTaskEvidence` 混用，避免修改真实 profile 或把 seeded 与 runtime evidence 混淆。
- Probe 在 maintenance action 后会刷新 Settings/File Index detail DOM 与截图，verifier 对 reset 结果校验 `duration/trigger/reason` 可见字段；focused tests 覆盖 attach-only 拒绝、action 类型解析和 reset evidence required fields。
- 本机 isolated `dist/mac-arm64/tuff.app` reset run 已生成 `docs/engineering/reports/r3-indexing-runtime-2026-06-25/indexing-diagnostics-probe-maintenance-reset-2026-06-25.json` 等 artifacts，`ok=true` 且 verifier passed；该证据证明 packaged runtime maintenance recent task 可进入 Settings detail，但仍不替代真实用户 profile 的自然 scan/watch/reconcile/reset history。

### r3: guard isolated scan/reconcile maintenance fixture roots

- FileProvider 新增 `TUFF_FILE_PROVIDER_BASE_WATCH_PATHS` diagnostic override，只在显式环境变量存在时替换默认 base watch roots；正常用户路径仍使用 Electron `app.getPath()` 默认根。
- `visible:experience:indexing-diagnostics-probe` 新增 isolated-only `--fixtureRoot`，会创建低敏小型 fixture tree，并把 fixture root 传给 packaged 子进程；attach mode 禁止该选项，且必须与 `--runMaintenanceAction` 搭配使用。
- Probe gate 会校验 diagnostics roots 是否被 fixtureRoot 约束，未生效时直接失败，避免把默认 Home roots 的 scan/reconcile 超时探索误收为受控 evidence。当前 `maintenance-reconcile-2026-06-25` 产物为 `ok=false`，不计入 passing evidence；scan/reconcile 仍需重包后重新采集。
- Probe 在 `--fixtureRoot` 模式启动前新增 packaged bundle marker preflight，检查 `app.asar` 是否包含 `TUFF_FILE_PROVIDER_BASE_WATCH_PATHS`；当前 `maintenance-reconcile-fixture-preflight-2026-06-25` 产物提前失败并明确要求重包，仍不计入 passing evidence。

### r3: bind isolated scan/reconcile fixture maintenance evidence

- 修复阻塞本地 `build:unpack` 的类型缺口：AI hygiene 测试 fixture 补齐 `KnowledgeDocument.permissionScope`，Assistant screenshot save error map 补齐 permission denied / unsupported 分支；`typecheck:node`、`typecheck:web` 与 `build:unpack` 通过，本地 `dist/mac-arm64/tuff.app` 已刷新且 `app.asar` 包含 `TUFF_FILE_PROVIDER_BASE_WATCH_PATHS` marker。
- 使用刷新后的 packaged bundle 重新采集 `--runMaintenanceAction reconcile --fixtureRoot /tmp/tuff-r3-indexing-runtime-fixture-reconcile` 与 `--runMaintenanceAction scan --fixtureRoot /tmp/tuff-r3-indexing-runtime-fixture-scan`，生成 `maintenance-reconcile-fixture-2026-06-25` / `maintenance-scan-fixture-2026-06-25` artifacts。
- 两个 fixture probe 均为 `ok=true`、verifier passed、bundle marker preflight passed，diagnostics roots 被约束在对应 `/tmp` fixture root；该证据证明 controlled packaged runtime scan/reconcile recent task 可进入 Settings detail，但仍不替代真实用户 profile 的自然 history 或真实 SQLite/FTS/`scan_progress` migration evidence。

### r3: add durable runtime-store resource migration

- 新增 `0024_search_index_runtime_store.sql`，通过资源迁移幂等创建 `indexed_source_task_state`、`idx_indexed_source_task_state_updated_at` 与 durable-shape `search_index` FTS5 table。
- Drizzle migration journal 已登记 `0024_search_index_runtime_store`；`search:production-migration-readiness` 现在能识别 `indexed_source_task_state` 与 `search_index` FTS5 durable ownership，真实仓库 blocker 从 4 项收敛到 `scan_progress` schema path-only / source-scoped migration 缺失。
- 该切片不执行真实 profile migration、不重建 FTS；legacy `file_fts` 在 R3 本批保留不改，退役另立高风险迁移批；`SearchIndexService` runtime `CREATE IF NOT EXISTS` 仍保留为旧库/repair 兜底。

### r3: decide legacy file_fts retain policy for durable ownership

- R3 durable SQLite/FTS ownership migration 明确保留 legacy `file_fts` 不改、不迁移、不删除；运行时文件搜索继续以 `search_index` provider rows 为 durable SoT。
- `search:index-migration:preflight` 的 legacy `file_fts` 检查改为 `retain-unchanged` info evidence，`migrationDryRun` 不再把 `file_fts` 计入本批 schema/data rewrite。
- `search:fts-ownership-simulate` 输出 `legacyFileFtsPolicy`，并说明任何 `file_fts` 退役都必须另起独立高风险迁移批和等价搜索覆盖 evidence。

### r3: wire scan_progress source-scoped production schema

- `schema.ts` 的 `scan_progress` 改为 `PRIMARY KEY(source_id, path)`，并新增 `0025_scan_progress_source_scope.sql` 作为新库 source-scoped resource shape；Drizzle journal 已登记 `0025_scan_progress_source_scope`。
- DatabaseModule 在正常 Drizzle migrations 后复用 `runScanProgressSourceScopeMigration()` 受控 helper 迁移旧 path-only rows 到 `file-provider` scope；遇到 unsafe rows、残留 staging 或 backup blocker 时记录 warning 并保留 old/new schema 兼容模式。
- File watch auto-scan eligibility、Tuff dashboard scan progress overview 与 worker path-only fallback 均改为按真实 `scan_progress` 表 shape 分支；`search:production-migration-readiness` 当前 source-read-only readiness 为 `ready`。该切片不执行真实 profile migration，也不关闭真实 preflight / Settings evidence。

### coreapp: close omnipanel writing tools visible evidence

- `omnipanel-writing-tools` visible surface 标记为 `passed`，绑定 packaged OmniPanel writing tools screenshots。
- Evidence 覆盖 selected-text context / recovery hint、5 个 writing actions、AI result preview metadata、Retry / Copy / Replace Clipboard 与 replace confirmation。
- strict visible gate 仍因 Assistant / Workflow / Provider broader surfaces pending 失败，但不再列出 `omnipanel-writing-tools`。

### assistant: land screenshot translate MVP code path

- Assistant typed events、VoicePanel 双入口、cursor-display screenshot -> image translate -> pin window 主流程与 focused tests 已落地。
- 当前状态仍是 code-partial：packaged clipboard image translate、screenshot translate、pin window source/target、provider unavailable 与 screenshot permission/unsupported failure evidence 尚未闭环。
- `assistant-screenshot-translate` surface 继续保持 pending，不能仅凭 focused tests 或代码路径标记 visible evidence passed。

### coreapp: close app-index workbench visible evidence

- `app-index-workbench` visible surface 标记为 `passed`，绑定 `app-index-workbench-summary-2026-06-24.*`、`app-index-workbench-filtered-empty-2026-06-24.*`、probe JSON 与 diagnostic JSON。
- 新增 packaged App Index workbench probe，使用 isolated userData、真实 Settings -> File Index -> App Index Manager UI、typed appIndex transport 与 isolated SQLite fallback 覆盖 UWP/Store、Steam、shortcut、protocol、AppRef、path source filters。
- 诊断证据覆盖 found / unchecked / disabled / attention 状态，`app-index:diagnostic:verify` 通过；strict visible gate 仍因 Assistant / Workflow / Provider broader surfaces pending 失败，但不再列出 `app-index-workbench`。

### coreapp: close browser login recovery visible evidence

- `browser-login-recovery` visible surface 标记为 `passed`，绑定 `login-browser-open-failure.png/json` 与 `login-timeout-or-network-failure.png/json`。
- 新增 packaged login recovery probe，覆盖 browser-open failure waiting session、manual login URL / short code copy action、timeout retry 文案与 network failure copy JSON。
- `useAuth` 登录恢复状态机补齐 callback resolve 时清理 countdown interval、retry reopen 失败进入 failed 状态。

### docs: stage remaining execution batches

- `TODO.md` 新增分批执行计划，把 30min 侦察批、2-5h R2 surface、半天批、R3 durable 设计批与高风险 migration 设计批拆开，明确每批交付物和文档落点。
- `TODO-AI.md` 新增 R2 visible gate 执行梯队，按 `browser-login-recovery`、`app-index-workbench`、Provider / OmniPanel / Assistant surfaces、长链路 surfaces 排序，并写明每个 surface 的关账条件。
- `TODO-R3.md` 新增 durable job history 最小设计，限定在 runtime task/job history 与 Settings diagnostics evidence，不进入 SQLite/FTS ownership 或 `scan_progress` schema migration 实现。

### corebox: add tool-only app search source aliases

- App Index 增加 tool-only source/alias catalog，先覆盖开发工具、IM、设计工具三类以及 Photoshop、Codex、VSCode、飞书、微信、Telegram 高频工具。
- CoreBox app 搜索将 `im`、`design`、`ps`、`codex` 归入稳定 alias 命中，并在结果 metadata 中暴露 `toolSources` 与更准确的 `alias` match source。
- Indexed Source diagnostics 增加 `app-provider:tool-sources` evidence，便于确认工具 source/alias catalog 的覆盖范围和版本。

### docs: draft OmniPanel and assistant next PRD

- 新增 `docs/plan-prd/03-features/omnipanel-assistant-next-prd.md`，梳理 OmniPanel、悬浮助手、桌面烟花、性能优化与截图翻译逐步引入的下一版本 PRD。
- 新增 `.spec-workflow/specs/omnipanel-assistant-next/requirements.md`，按 spec workflow 记录 EARS 风格需求与非功能约束。
- 同步 `docs/plan-prd/README.md` 与 `docs/INDEX.md` 高价值专题入口。

## 2026-06-22

### nexus: harden privacy export and account deletion flow

- 隐私数据导出改为 `privacy_export_jobs` 异步任务，Dashboard 创建 job 后轮询状态，成功后通过下载端点取得 JSON 附件。
- 账号注销改为 30 天冷静期：提交后进入 `deletion_pending`，普通会话、App Token 与 API Key 访问被拒绝，30 天内真实登录会自动恢复为 `active`。
- 注销确认新增服务端条款阅读会话，前端弹出详细条款与确认短语，后端强制校验至少阅读 30 秒且 session 只能使用一次。

### release: bind real R1 gate-e evidence

- 对 `v2.4.12-beta.8` 执行 GitHub Release、Nexus release/latest/assets/download/signature endpoint 与 CoreApp signature verifier 复采。
- 证据落到 `docs/engineering/reports/release-integrity-2026-06-22/`，并同步 R1 Evidence Matrix。
- 当前真实链路结论：Nexus metadata/latest/assets/download 已通；GitHub manifest 存在；Gate E 仍被 `.sig/.asc` sidecar、manifest `signature` 字段、Nexus `signatureUrl/signatureKey` 与 signing public key 缺失阻塞。

### tuffex: stabilize select dynamic dropdown behavior

- `TuffSelect` 支持直接 `options` 数据源、loading / empty 状态与自定义 option/loading/empty slot。
- `TuffSelect` 增加多选标签返显、标签移除、自助创建、分组选项、自定义 footer 与 error / warning 状态。
- Select 选中反显改为基于 props options 与 slot item registry 的统一 label map，slot item 卸载时注销，避免动态选项旧状态残留。
- 下拉 spacing 收敛为 content / option padding，动画 duration 默认缩短并支持透传 animation。
- `TxBaseAnchor` 在 reference / content 尺寸变化时同步刷新 floating 位置与轮廓尺寸。
- disabled Select 触发器统一整块 `not-allowed` 光标，避免只有边缘显示禁用光标。

## 2026-06-21

### nexus: standardize provider registry admin workspace

- 服务渠道页改为 TuffEx 统计卡、标准 `TxDataTable` 列表与 `TxDrawer` 添加/编辑抽屉。
- Provider、能力与 Scene 统一为 list CRUD 工作台，用量与健康记录改为只读表格。
- 创建服务渠道改为「服务大类 -> adapter」二级选择，并补齐 AI / Exchange / Screenshot / Translation 分类模板与 OpenAI Responses adapter。
- 补齐服务渠道相关中英文 i18n，将中文界面的 Provider / Scene / dry-run / adapter 等混排文案收敛为中文术语。

### nexus: merge AI credits into user management

- Dashboard 工作台与 Intelligence 管理页移除独立 AI 积分入口，旧积分路由改为跳转到账号/用户管理。
- 用户管理编辑抽屉新增所选用户积分摘要、最近流水与管理员增减积分操作。
- 新增管理员用户积分 GET/PATCH API，积分调整写入 credit ledger 与 admin audit，并限制减少额度不能低于已用积分。

### nexus: expose account details in settings

- `dashboard/account` 新增「详情信息」Tab，按行展示账号 ID、邮箱、角色、语言偏好、创建时间与最近更新，并支持点击复制 ID / 邮箱。
- `/api/user/me` 补充 `status`、`createdAt`、`updatedAt`，其中 `updatedAt` 来自现有用户/凭据/OAuth/Passkey 记录的只读聚合。

### docs: clean reports and evidence

- 删除 6 月以前的 reports / audits / historical snapshots / pre-compression archives。
- 将 6 月 evidence 中的 `raw`、`logs`、`user-data` 等运行态产物移出仓库文档树，保留到本地忽略目录 `.doc.local/docs-evidence/`。
- 更新 `.gitignore`，阻止 `docs/engineering/reports/**` 下的 Chromium profile、GPUCache、Cookies、SQLite DB、`.key`、logs 与 raw 产物进入提交。
- `docs` 目录体积从约 `111M` 降到约 `11M`；`docs/engineering/reports` 从约 `102M` 降到约 `2.2M`。

### corebox: keep text search independent from stale clipboard images

- 普通文本搜索默认不携带 stale clipboard image input。
- 空查询、插件/AI send-mode 或显式 `includeClipboardImage=true` 仍可带图片输入。
- no-result 空态保留 retry 与 File Index settings action，并在空态 DOM 落地后触发布局刷新。
- 代码侧验证通过 focused CoreBox tests、CoreApp typecheck 与 `build:unpack`。
- 2026-06-22 R2D packaged 复采通过本机 Apple Development 签名绕过 macOS 启动阻断，并修复普通 `core-box` 可见搜索态 resize 链路；`corebox-search-states` 已取得 idle、searching/warm-up 与 no-result retry/File Index settings 可接受截图。该 surface 仍保持 pending，因为 isolated packaged profile 无 result rows，source/status/reason pills 仍缺真实可见样本，采集期间 app scanner 报 `spawn EBADF`。
- 2026-06-22 R2I packaged 复采关闭 `corebox-search-states`：`set-query` 会强制触发搜索并在 accept 后派发布局刷新，CoreBox manager 会在内部 `_show=true` 但 BrowserWindow 实际 hidden 时重试 show；真实 `screenshot` 查询让窗口从 `720x56` resize 到 `720x242`，并采到 source/status/reason pills 无重叠的可见截图。
- 2026-06-22 R3 非 schema runtime-store 小切片完成：FileProvider incremental DB persist、FTS write/delete 与 index worker flush 现在统一进入 indexed source runtime/store evidence；未触碰 `scan_progress` schema migration。

### ai: pass CoreBox AI Ask packaged stable surface

- `AI-STABLE-01/02/03/04/05/06/07/08` 已绑定独立 packaged probe JSON + PNG artifacts。
- CoreBox AI Ask packaged surface 已标记 `passed`。
- 已覆盖 text.chat success、OCR handoff、logged-out、provider unavailable、quota exhausted、model/capability unsupported、copy failure visible、Local/Ollama routing。
- global strict visible gate 仍按预期失败，剩余 search/app-index/login/OmniPanel/Assistant/Workflow/Provider broader surfaces pending。

### startup: bind packaged startup evidence

- packaged hot startup benchmark：10/10 passed，Startup health P50 `552ms`，P95 `810ms`，0 WARN / 0 ERROR。
- packaged cold startup benchmark：10/10 passed，Startup health P50 `572ms`，P95 `615ms`，0 WARN / 0 ERROR。
- startup first-screen evidence 证明 Settings/onboarding 首屏可用，Startup health summary 可达。

### roadmap: current execution handoff

- 当前 SoT 统一到 `Roadmap-vNext-2026-06-18.md`、`Current-Execution-Plan-2026-06-17.md`、`TODO.md`、`TODO-AI.md`、`TODO-R3.md`。
- R1 Release Integrity 仍需真实 GitHub Release ↔ Nexus endpoint/signature matrix。
- R2 AI Stable CoreBox AI Ask 已通过，global visible gate 仍 pending。
- R3 仍按约 `70%`，剩余 runtime-store migration、source-scoped `scan_progress`、durable scheduler evidence。
- Nexus 性能线单独收敛到 `TODO-nexus.md`，不与 CoreApp / AI / R3 dirty files 混批。

### release: advance R1 integrity chain

- GitHub update provider 保留 artifact `.sig` 到 `DownloadAsset.signatureUrl`。
- Nexus release asset metadata 增加 `signatureKey` / `signatureUrl`，只暴露真实记录的 signature endpoint 或 GitHub HTTPS signature URL。
- Nexus signature endpoint 改为读取记录的 `signatureKey`，避免凭 `${fileKey}.sig` 猜测导致 metadata 指向 404。
- 新增 `Evidence-Matrix-Release-Integrity-2026-06-21.md` 记录 focused matrix；Gate E 仍等待真实 GitHub Release ↔ Nexus endpoint/download/signature 运行证据。

### nexus: refine global search surface

- Nexus 全局搜索从 header 搜索按钮 FLIP/GSAP 展开到最终命令面板。
- 空查询默认展示热点入口，并在底部显示快捷键提示与 `Powered by Tuff Intelligence.`。
- `TxCommandPalette` 增加 empty/footer slots 与 overlay/panel class props，用于业务侧克制扩展。

### nexus: align dashboard activity and device status

- Dashboard overview 下层活动流 / 设备状态与上层趋势卡片统一 `8/4` 栅格比例，修正两层卡片竖向对齐。
- 设备状态卡增加平台 brand icon，并优先展示最近访问 IP 与归属地。
- `auth_devices` 增加最近访问 IP / Geo 字段，设备 upsert 时记录真实请求来源；活动流合并最近登录与设备访问，避免有设备记录但活动流空置。

### nexus: update team invitation flow

- `dashboard/team` 将激活码兑换收敛为顶部按钮 + 弹窗，个人团队状态区隐藏角色与已激活席位。
- 团队邀请从公开邀请码输入改为按邮箱或用户 ID 定向发送；个人团队页展示收到的团队邀请。
- 接受团队邀请改为 `/team/join?invitation=...` 详情页，并在加入前强制 Passkey 二次验证。

### nexus: sync privacy settings through account API

- `dashboard/privacy` 的隐私偏好改为账号级服务端设置，不再使用浏览器 localStorage 作为 SoT。
- 新增 `/api/dashboard/privacy-settings` GET/PATCH，用于同步使用分析、崩溃报告、详细使用数据与个性化推荐偏好。
- `auth_users` 增加隐私偏好列并通过 schema hydration 自动补齐，页面文案调整为账号同步语义。

### nexus: normalize credits display

- credits 额度改为整数 credits 积分单位，Free 周期额度为 1000，认证后为 5000；团队池按旧比例放大到整数 credits 口径。
- 用户侧 credits 页面不再展示剩余或总 credits，只展示消耗百分比、消耗 credits 积分与单条流水消耗。
- 认证提升文案只说明会提升额度，不暴露具体提升后的额度数值。

### nexus: fix login history accuracy

- 登录历史将网页登录记录为 `web` 来源，避免密码登录被误标为 App。
- OAuth / Magic Link 成功登录补充写入历史，Passkey 登录去掉二段式 token 消费造成的重复成功记录。
- `/api/login-history` 仅返回脱敏 IP，Dashboard 登录历史与活动流统一展示 `ipMasked`。

## 当前文档入口

- Roadmap：`../04-implementation/Roadmap-vNext-2026-06-18.md`
- 当前计划：`../TODO.md`
- AI：`../TODO-AI.md`
- R3：`../TODO-R3.md`
- Nexus：`../TODO-nexus.md`
- Evidence Matrix：`../04-implementation/Evidence-Matrix-AI-Stable-2026-06-18.md`

### r3: bind isolated packaged durable scan evidence

- 2026-06-30 新增 R3 isolated packaged durable scan evidence：plain Node CDP 对本机 `dist/mac-arm64/tuff.app` isolated userData 触发 typed `app:indexed-source:scan`，并落盘 diagnostics、task-state snapshot、Settings verifier、SQLite/FTS preflight、FTS ownership simulation 与 `scan_progress` source-scope simulation。
- 同一 isolated DB 结果为 `indexed_source_task_state=1`、`scan_progress=1`、`search_index=35`；Settings verifier gate passed，preflight/simulation gate passed。
- 该证据不替代真实 profile migration execute / natural Settings screenshot evidence；`visible:experience:indexing-diagnostics-probe` npm/tsx cold-start 路径仍需修复 packaged Electron `SIGABRT`，本地 crash report 指向 AppKit/HIServices `_RegisterApplication` / `NSApplication.sharedApplication`，早于 CoreApp main-process JS 日志。
