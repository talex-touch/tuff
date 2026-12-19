# Tuff v2.4.17-beta.7 更新说明

## 摘要

- CoreBox 顶栏小组件行（`#2490`）：新增可选开启的 Beta 空态顶栏小组件带（`betaFeatures.coreBoxWidgets`，默认关闭），支持在 12 列弹性行内放置最多 4 张可调宽卡片，并打通完整键盘流（`↑`/`↓`/`←`/`→`、`Enter`、`⌘±`、`⇧⌘↓`、`⌘K` 内联动作与零丢键打字退出）。
- 12 个内置宿主小组件全量交付（`#2490`）：涵盖世界时钟、CPU/内存/网络实时折线（共享单采样器，隐藏即 0 Hz 休眠）、QuickOps 专注会话（精确 `sessionId` 绑定与原地延长）、悬浮笔记（stat 优先有界读盘）、AI 对话与额度、macOS 日程（按页精确入会）、跨平台正在播放（macOS/Windows/Linux 内存留存封面）、天气预报（Open-Meteo 手动城市、零静默定位）与航班追踪（本机隔离航班号、不进云同步）。
- 统一 Launcher Widgets SDK 提炼（`#2490`）：在 `@talex-touch/utils` 沉淀三层共享契约，统一内置组件、CoreBox 渲染层、Settings 画廊与未来插件生态的声明式卡片体、12 列弹性布局引擎、`defineLauncherWidget`、宿主专用 `LauncherWidgetEvents` 传输域及 fail-closed 插件侧门面。
- Widget Gallery、隐私隔离与双语对齐（`#2490`）：新增「设置 → 通用配置」小组件画廊（`/setting/general?panel=widgets`），支持 4 套一键预设、拖拽与键盘排序、世界时钟/天气/航班配置器、本机非同步存储 `launcher-widgets-local`（已入隐私盘点门禁）、标题遮罩同步清缓存及完整 `en-US`/`zh-CN` 文案覆盖。

## 变更内容

- CoreBox 顶栏小组件（Phase 1 & Phase 2）与统一 Widgets SDK（`#2490`）：
  - **统一 Launcher Widgets SDK（`@talex-touch/utils`）**：新增 `@talex-touch/utils/core-box/launcher-widgets`（12 类内置规格、12 种声明式卡片体与 structured-clone/32 KiB 严格校验、`defineLauncherWidget`、12 列满行重平衡纯引擎）、宿主专用 `@talex-touch/utils/transport/sdk/domains/launcher-widgets`（`LauncherWidgetEvents` 与 `createLauncherWidgetsSdk`）及 fail-closed 插件门面 `@talex-touch/utils/plugin/sdk/launcher-widgets`（`PluginLauncherWidgetEvents` 已入白名单）。
  - **主进程运行时与 12 个内置适配器（`DP7 Surface`）**：注册零启动阻塞的 `LauncherWidgetsModule`（全量 `assertHostOwnedLauncherWidgets`）、原生 CoreBox 可见性与渲染订阅双门禁（隐藏/搜索即 0 Hz 零轮询）、引用计数共享采样器 `HostMetricsSampler`，以及全部 12 个真实适配器（`world-clocks`、`cpu-usage`、`memory-usage`、`network-speed`、`quick-ops-sessions`、`floating-notes`、`ai-sessions`、`ai-usage`、`agenda`、`now-playing`、`weather`、`flight-tracker`）与 Beta 门控的 `Manage Widgets` 搜索命令。
  - **CoreBox 渲染、键盘状态机与隐私加固**：以懒加载全宽顶带挂载 `CoreBoxWidgetRow`（不被右侧 `TuffItemAddon` 预览窗格压缩），接入 `focusZone` 键盘状态机、`useResize` 空推荐高度适配、`CoreBoxFooter` 卡片动作提示、内联 `CoreBoxMetaDrawer` 动作菜单，并在切换 `maskTitles` 时同步清除宿主与渲染侧缓存。
  - **Widget Gallery、本机隐私存储与文档规范**：落地 `LauncherWidgetGallery`（4 套布局预设、HTML5 拖拽与键盘排序、世界时钟/天气/航班配置器），天气坐标与航班号仅存本机隔离键 `launcher-widgets-local`（排除云同步并通过 `verify-sensitive-data-inventory.mjs` 校验），补齐 302 项 `en-US`/`zh-CN` 双语键并同步落库 PRD（`docs/plan-prd/03-features/corebox-launcher-widgets-prd.md`）。
