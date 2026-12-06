# Tuff v2.4.15-beta.19 更新说明

## 摘要

- CoreBox 首页空态推荐实时性与新鲜度排序修复（`#2421`）：消除探索配额被旧未使用应用占满导致最新截图/文件无法上屏的问题；打通 macOS 原生文件索引 FSEvents 实时增量刷新快车道（3 秒节流 + 两段式 0 字节截图落盘识别），并优化空态刷新时的焦点保持。
- 搜索存储单份化（方案 C）含 NUL 字节行与启动恢复加固（`#2422`、`#2423`）：改用 `hex(CAST(f.content AS BLOB))` 与 `Uint8Array` 摘要消除含 NUL 字节正文跳过风险并守卫 `unmatched === 0` 版本定格，补齐 `document-locators` 就绪门控与延迟压缩协同；空库启动探测不再误触发 45 秒补齐冷却，回滚后 `content_hash` 写入即时启动。
- 截图 Rust 合成画质与浮层交互全面优化（`#2423`）：原生 Rust `compose` 升级为 O(周长) SDF 抗锯齿圆角、沿圆角贴合边框与平滑二次衰减内阴影；浮层 UI 修复 Retina 2× 标注画布放大错位、以画布内联输入框替换 Electron 不可用的 `window.prompt()`、修复撤销/重做按钮响应与拖拽历史刷爆，并补全工具快捷键、Shift 吸附、边缘放大镜对齐与防裁切布局。

## 变更内容

- CoreBox 空态推荐与原生文件索引刷新（`#2421`）：
  - 在推荐引擎探索槽位引入按 `firstSeenAt` 倒序准入与冷启动 48 小时平台期时序决胜，避免三天前安装但未使用的应用挤占最新文件的展示位置。
  - 在 `NativeIndexFsEventsController` 与 `SearchIndexCommitDispatcher` 中新增 `NativeFsDeltaSummary` 与 3 秒新鲜文件快车道（`freshFileCommitInvalidation`），支持 macOS 截图先建 0 字节文件再刷盘的两段式事件，同时保持删除、日志/临时文件与旧文件编辑不抖动推荐网格。
  - 修复同秒写入的 Drizzle 缓存失效竞态与 `useSearch.ts` 空态刷新焦点重置。
- 方案 C 存储清理、回滚补齐冷却与打包探针加固（`#2422`、`#2423`）：
  - `FileProviderSingleCopyContentCleanupService` 使用 `hex(CAST(f.content AS BLOB))` 完整读取并校验含 NUL 字节的历史正文，仅在 `unmatched === 0` 时写入清理版本标记，并协同 `document-locators` 就绪状态与延迟 `boot-check` 压缩。
  - `FileProviderEnrichmentResumeService` 仅在确实调度任务、出现失败页、暂停或跨页回卷时启动 45 秒轮次冷却，避免空库/回滚初次启动探测把首次基础扫描后的 `content_hash` 补齐推迟 45 秒；`search-split:app-evidence` 将 `file_extensions` 纳入静默签名，并修复显式监听根路径过滤与登录恢复探针自动跳过 CoreBox 浮层窗的问题。
- 截图 Rust 合成与浮层编辑器优化（`#2423`）：
  - `packages/tuff-native/native-screenshot/src/compose.rs` 采用有符号距离场（SDF）抗锯齿圆角裁剪、沿圆角弧线连续贴合的边框绘制与二次衰减内阴影，修复方角双倍混合并清零全透明像素 RGB。
  - `ScreenshotOverlay.vue` 将标注画布容器按本地逻辑像素（DIP）定尺寸并保留完整 Retina 物理像素画布，同步缩放笔宽/字号/马赛克块与命中容差；新增画布内联文字输入框替代 `window.prompt()`；修复 `shallowRef` 导致的撤销/重做按钮常灰及移动标注每像素压栈问题；接通 `V/R/O/A/L/P/T/M` 工具键、`Shift` 15° 吸附与 1:1 约束、`⌘/Ctrl+C/S`、双击确认与输入框按键隔离；修正放大镜在屏幕边缘的采样偏移与取色精度，并通过 `ResizeObserver` 动态防裁切定位工具栏、样式胶囊与尺寸角标，开放 `0/8/16px` 圆角快捷切换与复制成功反馈。
- 文档与长期规划同步（`#2422`、`#2423`）：
  - 同步 macOS Apple Silicon (`arm64`) 唯一支持策略、SLSA OIDC 来源校验实测记录与 Nexus Razor 生产路由事实，并将“保持 `Tuff.app` 为唯一 macOS TCC 权限主体、后续将 4 个原生 CLI 辅助程序收口为单二进制多入口 `tuff-helper`”记入 `TODO-BACKLOG-LONG-TERM.md`。
