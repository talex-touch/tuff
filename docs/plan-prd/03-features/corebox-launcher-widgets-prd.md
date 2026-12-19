# PRD: Tuff CoreBox Launcher Widgets（启动器顶栏小组件行）

> 状态：Active（Phase 1 + Phase 2 实施完成；Beta Opt-in `betaFeatures.coreBoxWidgets` 默认关闭）
> 创建时间：2026-12-19
> 质量基线：[`../PRD-QUALITY-BASELINE.md`](../PRD-QUALITY-BASELINE.md)
> 关联规范：
> - [`docs/engineering/specs/frontend/corebox-results-contracts.md`](../../engineering/specs/frontend/corebox-results-contracts.md)
> - [`docs/engineering/specs/frontend/hook-guidelines.md`](../../engineering/specs/frontend/hook-guidelines.md)
> - [`docs/engineering/specs/frontend/tuffex-design-rules.md`](../../engineering/specs/frontend/tuffex-design-rules.md)
> - [`docs/engineering/specs/frontend/component-guidelines.md`](../../engineering/specs/frontend/component-guidelines.md)
> - [`docs/engineering/specs/main-process/corebox-meta-overlay-contracts.md`](../../engineering/specs/main-process/corebox-meta-overlay-contracts.md)

---

## 1. 最终目标（Final Goal / North Star）

### 业务目标
1. **零切换高频信息一览与轻量操作**：用户唤起 CoreBox（空输入态）即可在搜索框正下方一眼看到最多 **4 张**自定义小组件卡片（世界时钟、CPU/内存/网络监控、专注与快捷会话、最近笔记、AI 对话与编排、AI 额度与用量、日程与下场会议，以及 Phase 2 的媒体播放、天气、航班追踪），并可**不离开键盘**完成高频微操作（复制城市时间、暂停/继续番茄钟、聚焦笔记、打开会话、加入会议、切歌、翻页等）。
2. **不破坏启动器“搜即走”第一性原理**：默认 Beta 关闭且空卡片列表零干扰；用户开始输入、粘贴附件或激活插件时小组件行当帧立即收起，不抢占输入框 DOM 焦点、不阻塞首帧搜索、不与 `⌘1–⌘0` 快捷执行冲突。
3. **跨平台诚实交付 + Unified Launcher Widgets SDK**：内置组件深度复用 Tuff 既有宿主模块（`QuickOpsSessionManager`、`FloatingNotes`、`ConversationStore` / `SessionOrchestration`、`AI Usage Ledger`、`MacCalendar`），对不支持或降级平台诚实声明原因，并通过统一的 **Unified Launcher Widgets SDK** 共享数据模型、声明式卡片 Schema、12 列布局引擎与动作契约，贯通内置宿主适配器、CoreBox 渲染层、Settings Gallery 与 Phase 3 第三方插件生态。

### 工程目标（可验证）
1. **启动与闲置零开销**：`betaFeatures.coreBoxWidgets` 关闭或卡片为空时 **0 额外 JS/CSS Chunk 加载、0 启动期串行 `await`、0 后台采样**；CoreBox 原生窗口隐藏或进入非空查询后立即停止全部轮询定时器（**活跃定时器计数为 `0`**，0 Hz）；4 张满配活跃卡片（含 3 张折线图）增量内存 **≤ 8 MiB**。
2. **严格契约合规**：全链路走 typed transport（`LauncherWidgetEvents` / `createLauncherWidgetsSdk`，控制面全量 `assertHostOwned` 门禁）、`appSetting.coreBox.widgets` 严格归一化、TuffEx `--tx-*` 语义 Token、完整 `en-US` / `zh-CN` message catalog（零 `window.$t`、零硬编码语言文案）、零 `console.*`、零裸 IPC、零直连 `fetch/axios`。
3. **CoreBox 既有契约零回归**：完全兼容 `CoreBox Results Contracts`（R1 首行默认选中、R2 选中跟随、FLIP 列表/网格）、`MetaOverlay` 高度接管、`useResize` 自动伸缩与 `useMotionGate` 动效门禁。

---

## 2. 竞品参考与 Tuff 差异化定位

| 维度 | 参考形态（Tinycast Launcher Widgets） | Tuff CoreBox Launcher Widgets |
| --- | --- | --- |
| 平台范围 | 仅 macOS（SwiftUI + 私有系统桥接） | 跨平台（macOS arm64 / Windows / Linux），逐项诚实声明支持度与本地化降级原因 |
| 顶栏位置与显隐 | 位于搜索框与推荐区之间；默认空，输入即隐藏 | 位于 `CoreBoxHeader` 下方、推荐结果区之上；**全宽独立带**（不被右侧 `TuffItemAddon` 预览窗压缩）；输入/激活插件/附件即收起 |
| 卡片槽位与缩放 | 最多 4 张；支持 `⌘+`/`⌘-` 调整宽度 | **12 列弹性行栅格（A 模式全行铺满）**：最多 4 张，每张 `3/4/6/9/12` 列（`compact / medium / wide / hero / full`）；固定 `76px` 卡片高度，调宽纯水平重排，**零窗口垂直抖动** |
| 键盘流 | `↑` 进卡片行、`←/→` 切卡、`Return` 主动作、`⇧⌘↓` 翻页、`⌘K` Actions | 完整继承并深度融合 Tuff：`↑` 支持列表首项与 `BoxGrid` 首行进入；`⌘K` 直接复用**内联 `CoreBoxMetaDrawer`**（零新增 `WebContentsView`）；结果反馈走既有 `CoreBoxActionFeedback` |
| 内置数据源 | 11 个独立内置项 | **12 个内置组件**（Phase 1 9 个本地/既有宿主模块适配器 + Phase 2 3 个媒体与可选网络适配器）：复用 `QuickOpsSessionManager`、`FloatingNotes`、`ConversationStore` + `SessionOrchestration`、`AI Usage Ledger`、`MacCalendar`、`NetworkService` 与本机隔离配置库 |
| 扩展体系 | 封闭内置 | **Unified Launcher Widgets SDK** 贯通 Built-in Host Adapters、Renderer、Settings Gallery 与 Phase 3 插件 `launcherWidgets[]`（声明式优先 + fail-closed 插件门面） |

---

## 3. 范围与非目标（Scope / Non-goals）

### 本 PRD 覆盖范围（In Scope）
- **Unified Launcher Widgets SDK**（`packages/utils`）：规范数据模型、声明式卡片正文联合类型、纯 12 列弹性布局引擎、`defineLauncherWidget` 适配器工厂、Typed Transport Domain SDK（`corebox/widgets/*`）、插件侧 fail-closed SDK 门面、`appSetting.betaFeatures.coreBoxWidgets` 与 `appSetting.coreBox.widgets` 归一化器。
- **CoreBox 顶栏 Widget Row 与交互层**：懒加载 `CoreBoxWidgetRow`、统一声明式卡片正文渲染器、`focusZone`（`'results' | 'widgets'`）键盘状态机、与 `BoxGrid` / `CoreBoxResultList` / `CoreBoxFooter` / `CoreBoxMetaDrawer` / `useResize` 的协作契约。
- **主进程运行时**：`LauncherWidgetCoordinator`（延迟初始化、原生窗口可见性与渲染订阅 AND 门禁、单调 `generation` 内存快照缓存、单卡错误隔离）、共享 `HostMetricsSampler`（1000ms ref-counted 采样环）、12 个内置宿主适配器（Phase 1 9 个 + Phase 2 `now-playing` / `weather` / `flight-tracker`）、本机隔离配置库 `local-widget-config-store`（`launcher-widgets-local`）、`Manage Widgets` CoreBox 内置命令。
- **Settings & Widget Gallery 管理面**：`SettingBetaFeatures` Beta 总开关、`SettingCoreBoxWidgets` + `LauncherWidgetGallery`（实时 12 列槽位预览条、拖拽与键盘左右移重排、调宽/移除/隐藏行保留布局/隐私遮罩开关、4 套一键场景预设模板、组件画廊网格、满 4 卡自动切换 `Replace` 下拉、世界时钟/天气/航班追踪配置器、平台状态徽章）、设置页路由与深链（`/setting/general?panel=widgets` 及 `/setting/corebox` 别名）、完整 `en-US` / `zh-CN` 文案。
- **Phase 3 插件扩展契约**：统一复用同一套声明式卡片与动作协议的插件 `launcher-widget` fail-closed SDK 契约。

### 明确非目标（Non-goals）
- **不做桌面悬浮小组件（Desktop Widgets）或锁屏/菜单栏小组件系统**（现有菜单栏日程摘要 `CalendarTraySummaryBridge` 保持独立）。
- **不替代既有全屏/结果项插件 Widget（`CoreBoxRes--widget` / `WidgetFrame` 详情卡）**：命名、存储与入口严格隔离。
- **不引入独立后台常驻守护进程或独立 Chromium `WebContentsView`**：全部内置小组件在 CoreBox 既有渲染进程以轻量 Vue + TuffEx 原语绘制。
- **不把敏感个人数据（航班号、本地天气坐标、笔记/对话/日程正文、系统遥测快照）纳入云同步、`localStorage` 或普通日志**。
- **不做无用户授权的静默地理定位或后台天气/航班轮询**。

---

## 4. 用户体验与交互规格

### 4.1 布局几何与 DOM 归属

CoreBox 固定宽度 `COREBOX_WIDTH = 720px`、`COREBOX_HEADER_HEIGHT = 56px`、`MAX_HEIGHT = 600px`。

```
┌──────────────────────────────────────────────────────────────────────┐ 720px
│ CoreBoxHeader (56px)   [🔍 Search for apps and commands...]   [Pin] │
├──────────────────────────────────────────────────────────────────────┤
│ CoreBoxWidgetRow (固定 92px = 8px pad + 76px card + 8px pad, 12 cols) │ ← 全宽独立带
│ ┌─────────────┐ ┌───────────────────────────┐ ┌────────────────────┐ │
│ │ World Clocks│ │ CPU Usage                 │ │ QuickOps Sessions  │ │
│ └─────────────┘ └───────────────────────────┘ └────────────────────┘ │
├──────────────────────────────────────────────┬───────────────────────┤
│ CoreBoxRes-Main (List / BoxGrid, TxScroll)   │ TuffItemAddon (可选)  │ ← Body 行
│   此刻常用 (5-tile Grid)                      │   Preview / Detail    │
│   最近案例 (List)                             │                       │
├──────────────────────────────────────────────┴───────────────────────┤
│ CoreBoxFooter-Sticky (44px)  [↵ Primary Action]      [Actions ⌘K]   │
└──────────────────────────────────────────────────────────────────────┘ ≤ 600px
```

> [!IMPORTANT]
> **全宽独立带架构约束**：`.CoreBoxRes` 外层采用 `flex-direction: column`，顶层放置 `.CoreBoxWidgetRow`（全宽 `720px`），下方 `.CoreBoxRes-Body` 保持 `flex-direction: row` 承载 `.CoreBoxRes-Main` 与 `TuffItemAddon`。空态选中文件触发右侧预览窗格时，小组件行保持 `720px` 全宽不被压缩，且不侵入 `.CoreBoxRes-ScrollContent`，不干扰 `captureFlipSnapshot` 与 `scrollActiveItemIntoView`。

### 4.2 显示与隐藏条件（`shouldShowWidgetRow`）

Widget Row **当且仅当以下条件全部满足时**渲染并激活订阅：
1. `isBetaFeatureEnabled(appSetting, 'coreBoxWidgets') === true`
2. 非 DivisionBox 脱离窗口模式（`!isDivisionBox`）
3. `appSetting.coreBox.widgets.hidden !== true`
4. `configuredCards.length > 0`
5. 输入为空（`searchVal.trim() === ''`）
6. 无已激活 Provider / 插件 UI 视图 / 声明式表单 / 声明式空态
7. 无剪贴板或文件附件挂载

**任一条件变为 false**（例如键入首字母）时：
- 当帧立即卸载/隐藏 Widget Row（无退场动画阻塞搜索结果，符合 `corebox-results-contracts.md`）；
- 若 `focusZone === 'widgets'`，立即切回 `focusZone = 'results'`、`boxOptions.focus = 0`；
- 立即发送 `subscribe({ visible: false, activeCardIds: [] })` 挂起主进程轮询。

### 4.3 12 列弹性布局引擎（A 模式：全行铺满）

- **行总容量**：`TOTAL_COLUMNS = 12`，槽位上限 `MAX_WIDGET_CARDS = 4`，卡片固定高度 `76px`，间距 `8px`。
- **密度断点（`DensityTier`）**：
  | `DensityTier` | `span` | 近似宽度（720px 窗） | 视觉信息密度 |
  | --- | --- | --- | --- |
  | `compact` | `3` | ~168px | 图标/单指标 + 1–2 行摘要（4 卡并排） |
  | `medium` | `4` | ~226px | 标准信息 + 辅助标签/3 行列表（3 卡均分） |
  | `wide` | `6` | ~344px | 展开控件或双栏摘要（2 卡均分） |
  | `hero` | `9` | ~520px | 宽幅进度/航线视图（9 + 3 组合） |
  | `full` | `12` | 696px | 单卡全宽视图 |
- **已锁定决策 — A 模式全行铺满**：
  - 当 `cards.length >= 1` 时，布局引擎始终将各卡列数归一化至总和为 `12`（若单卡声明的 `maxSpan < 12`，则在合法范围内清晰钳位；多卡场景按各卡 `[minSpan, maxSpan]` 约束精确分配满 12 列）。
  - **加宽（`⌘+` / `Ctrl+=`）**：优先从行内距离最远且可压缩（`span > minSpan`）的兄弟卡回收列数；无法回收时拒绝变更并返回确定 `reasonCode`（`ROW_FULL` / `AT_MAX_SPAN`），经 `CoreBoxActionFeedback` 提示本地化文案。
  - **缩窄（`⌘-` / `Ctrl+-`）**：降档至上一允许列宽并将释放的列数回填给相邻可扩张兄弟卡；已在最小宽度或无兄弟卡可承接时返回 `AT_MIN_SPAN` / `CANNOT_SHRINK`。
  - **新增 / 替换 / 移除 / 重排**：均为纯函数操作，自动重算合法 12 列布局；遇到未知 `widgetType` 时安全保留或跳过渲染，绝不破坏其余合法卡片。

### 4.4 键盘导航状态机（`focusZone`）

CoreBox 输入框始终保持真实 DOM 焦点，所有导航键在 `useKeyboard.ts` capture 阶段分发，绝不吞噬字符输入与 IME 组合输入。

```mermaid
stateDiagram-v2
    [*] --> Results : CoreBox 显示 / 输入变更 / Provider 激活
    Results --> Widgets : 空态且行可见 + 顶行按 ArrowUp\n(或 res.length===0 按 ArrowUp)
    Widgets --> Results : ArrowDown / Escape / 键入任意字符 / ⌘1-⌘0
    Widgets --> Widgets : ArrowLeft / ArrowRight (切卡)\nEnter (主动作) / ⌘± (调宽)\n⇧⌘↑↓ (翻页)
    Widgets --> MetaDrawer : ⌘K / Ctrl+K (打开当前卡 Actions)
    MetaDrawer --> Widgets : Escape / 执行完卡内动作
    MetaDrawer --> Results : 执行跳转类动作或开始搜索
```

| 按键（macOS / Win·Linux） | `focusZone === 'results'` | `focusZone === 'widgets'` |
| --- | --- | --- |
| `↑` | 列表 `focus === 0` 或 `BoxGrid` 首行（`focus < visibleCols`）时进入 `widgets`；其余按既有逻辑上移 | 保持当前卡片（不循环到底部） |
| `↓` | 既有列表/网格下移 | 退出到 `results` 并选中 `focus = 0`（若 `res.length > 0`） |
| `←` / `→` | 既有网格左右移 / 输入光标移动 | 切换上一张 / 下一张卡片（边界钳位） |
| `Enter` / `Return` | 执行选中结果（含 IME 与 held-Enter 保护） | 触发当前卡片 `primaryAction`（同 IME & held-Enter 保护） |
| `⌘+` / `⌘-`（Win/Linux `Ctrl+=` / `Ctrl+-`） | 透传 | 实时加宽 / 缩窄当前卡片 |
| `⇧⌘↓` / `⇧⌘↑`（Win/Linux `Ctrl+Shift+↓/↑`） | 透传 | 卡片内翻页（如世界时钟下一组城市、笔记/对话下一页） |
| `⌘K` / `Ctrl+K` | 打开选中结果的 `CoreBoxMetaDrawer` | 打开当前卡片的内联 `CoreBoxMetaDrawer`（业务动作 + 布局动作 + 管理入口） |
| `⌘1`–`⌘0` | 既有快捷选择/执行结果 | 作用于编号结果并切回 `results` |
| 任意字符 / `⌘V` | 正常搜索 / 粘贴 | 输入框接收 → 隐藏 Widget Row 并切回 `results`（零丢键） |
| `Escape` | 既有 5 步顺序处理 | 优先关闭 `MetaDrawer`，否则退出 `widgets` 回到 `results`；再按一次隐藏 CoreBox |

### 4.5 卡片动作（`⌘K`）、底部栏与状态反馈

- **`CoreBoxMetaDrawer`（内联渲染，零新增 `WebContentsView`）**：
  - **Widget Actions**：由卡片快照 `actions[]` 声明（如复制城市时间、暂停/继续专注会话、打开笔记、加入会议、刷新）。
  - **Layout Actions**：`Widen`（`⌘+`）、`Shrink`（`⌘-`）、`Move Left`、`Move Right`、`Remove Widget`。
  - **Row Actions**：`Manage Widgets…`（直达 `/setting/general?panel=widgets`）、`Hide Widget Row`（保留卡片与宽度配置）。
- **`CoreBoxFooter`**：当 `focusZone === 'widgets'` 时强制展示，左侧展示当前卡片图标与标题，右侧展示主动作标签（`↵`）、翻页提示（若 `pageCount > 1`）与 `Actions ⌘K`；执行反馈走既有 `CoreBoxActionFeedback`。

### 4.6 管理入口（Widget Gallery & Settings）

提供双入口，共享同一套 TuffEx 组件（`SettingCoreBoxWidgets.vue` + `LauncherWidgetGallery.vue`）：
1. **设置页**：`设置 → 通用配置 → 实验功能`（`SettingBetaFeatures.vue`）提供 `CoreBox 顶栏小组件行` Beta 开关；开启后在 `SettingGeneralPage.vue` 展示 `SettingCoreBoxWidgets` 管理区：
   - **顶部 12 列实时槽位预览条**：直观展示当前 0–4 张卡片的 12 列占比与密度标签，支持 HTML5 拖拽重排（带 `--tx-color-primary` 落点环）并完整保留左右移键盘按钮、加宽/缩窄、单卡配置（世界时钟城市、天气城市搜索与 `°C/°F` 单位、航班追踪 IATA 航班号本机隔离配置）、移除；并提供「隐藏顶栏但保留布局」与「隐私遮罩（隐藏笔记/对话/日程标题）」开关。
   - **一键场景预设模板（4 套）**：`Daily Focus`（专注会话 + 日程 + 最近笔记）、`Developer Monitor`（CPU + 内存 + 网速 + 世界时钟）、`AI Workspace`（AI 对话 + AI 用量 + 最近笔记）、`Travel & Media`（航班追踪 6 列 + 正在播放 3 列 + 天气 3 列），按当前平台可用状态自动过滤并经布局引擎归一化为合法 12 列组合，保留既有可同步卡片设置。
   - **组件画廊网格**：按分类展示全部内置小组件，显示平台状态徽章（`Available` / `Degraded` / `Coming Soon` / `Unsupported`）与原因说明；未添加卡片提供 `Add`，满 4 卡时自动切换为 `Replace` 下拉菜单选择要替换的槽位；不可用/不支持平台的组件禁止静默添加或清晰提示原因。
2. **CoreBox 内置命令与深链**：
   - `betaFeatures.coreBoxWidgets` 开启时，输入 `Manage Widgets` / `管理小组件` 命中内置命令，通过 `AppEvents.window.navigate` 跳转至规范路由 `/setting/general?panel=widgets`（同时支持 `/setting/corebox`、`/settings/corebox` 与 `#widgets` 别名重定向并自动滚动定位至 Widget Gallery）。

### 4.7 视觉、TuffEx 与无障碍合规

- 严格遵守 `tuffex-design-rules.md` 与 `component-guidelines.md`：
  - 表面与色彩全部使用 `--tx-*` / `--shell-*` 语义 Token，卡片默认 `solid` 材质 + `1px` inset ring，零手写十六进制/裸 `rgba()`，零嵌套 `TxCard`。
  - 字号遵循 `12px–14px` 标尺，数值指标使用 `tabular-nums`，正文禁用 `font-weight: 700` 与额外 `letter-spacing`。
  - 加载态使用 `TxSkeleton` + `useDeferredLoading` 精确镜像布局，防止内容到达时高度跳动。
  - 所有动效经 `useMotionGate()` 与 `@media (prefers-reduced-motion: reduce)` 门控，悬浮色彩即时切换不加颜色 transition。
  - 全部交互元素使用语义化 `<button type="button">` / `TxButton` / `TxSwitch` / `TxSelect` 及完整 `aria-label` / `role="status"`，零新增 `div @click`。

---

## 5. 内置小组件清册与平台诚实矩阵（12 个内置组件）

> 原则：所有内置小组件**零插件依赖**；每个组件诚实声明跨平台真实状态，不支持或受限时返回明确 `status`（`degraded` / `unavailable` / `unsupported` / `permission-required`）与本地化 `reasonMessageKey`，绝不返回伪成功。

### Phase 1 已实现内置宿主适配器（9 个，本地 / 复用既有宿主模块）

| # | `widgetType` | 名称 | 复用宿主模块 | `span` 范围（默认） | 主动作 (`Enter`) / 翻页 (`⇧⌘↓`) / `⌘K` | 平台支持（mac / win / linux） |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `world-clocks` | 世界时钟 | 离线 `Intl.DateTimeFormat`（最多 12 城，每页 3 城） | `3–6` (`4`) | `Enter`: 复制首城时间；`⇧⌘↓`: 翻页；`⌘K`: 复制任一城市时间、管理城市 | 全平台 Native |
| 2 | `cpu-usage` | CPU 监控 | 共享 `HostMetricsSampler`（`node:os` CPU delta，61 点环形缓冲） | `3–6` (`4`) | `Enter`: 打开性能设置页；`⌘K`: 复制快照、刷新 | 全平台 Native |
| 3 | `memory-usage` | 内存监控 | 共享 `HostMetricsSampler`（macOS `vm_stat` / Win·Linux `os` 内存口径） | `3–6` (`4`) | `Enter`: 打开性能设置页；`⌘K`: 复制快照、刷新 | 全平台 Native |
| 4 | `network-speed` | 网络速率 | 共享 `HostMetricsSampler`（跨平台网卡字节计数 delta） | `3–6` (`4`) | `Enter`: 打开网络设置页；`⌘K`: 复制速率摘要、刷新 | mac / win / linux（计数器不可读时诚实返回 `degraded`） |
| 5 | `quick-ops-sessions` | 专注与快捷会话 | `QuickOpsSessionManager`（番茄钟 / 计时 / 防休眠） | `3–6` (`4`) | `Enter`: 暂停/继续（无会话时快速启动番茄钟）；`⇧⌘↓`: 切换会话；`⌘K`: 延长 +5m、停止 | 全平台 Native |
| 6 | `floating-notes` | 最近笔记 | `FloatingNotesModule` | `3–6` (`4`) | `Enter`: 聚焦首条笔记；`⇧⌘↓`: 翻页；`⌘K`: 打开指定笔记、切换隐私遮罩 | 全平台 Native（支持 `maskTitles`） |
| 7 | `ai-sessions` | AI 对话与编排 | `ConversationStore` + `SessionOrchestrationModule` | `3–6` (`4`) | `Enter`: 打开最近对话/待审批会话；`⇧⌘↓`: 翻页；`⌘K`: 打开指定对话 | 全平台 Native（支持 `maskTitles`） |
| 8 | `ai-usage` | AI 额度与用量 | `ai/usage-ledger`（`buildUsageLimitsStatus` + `readGlobalUsage`） | `3–6` (`3`) | `Enter`: 打开 AI 审计与限额页；`⇧⌘↓`: 切换周期维度；`⌘K`: 刷新 | 全平台 Native（未配限额时展示实际用量，不伪造百分比） |
| 9 | `agenda` | 日程与下场会议 | `MacCalendarModule`（`selectNextMeeting` / `join` / `copyLink`） | `3–6` (`4`) | `Enter`: 加入会议或查看日程；`⇧⌘↓`: 后续日程；`⌘K`: 复制会议链接、刷新 | macOS Native；Win/Linux 明确返回 `unsupported` + `reasonMessageKey` |

### Phase 2 已实现内置宿主适配器（3 个，OS 媒体控制桥与可选网络 / 本机隔离组件）

| # | `widgetType` | 名称 | 数据源与安全边界 | `span` 范围（默认） | 主动作 (`Enter`) / 翻页 (`⇧⌘↓`) / `⌘K` | 平台支持（mac / win / linux） |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | `now-playing` | 正在播放 | 分平台媒体控制桥（macOS 受控超时 `osascript` + Automation `-1743` 权限识别 / Win PowerShell GSMTC / Linux `playerctl` MPRIS）；暂停/隐藏/重开期间仅内存保留最近曲目与校验后封面（不落盘/不同步/不打日志） | `3–9` (`4`) | `Enter`: 播放/暂停（命令后立即刷新）；`⌘K`: 上一曲、下一曲、打开播放器、刷新（macOS 缺权限时提供打开自动化隐私设置） | 全平台（缺失 `playerctl` / 权限 / 会话时诚实返回 `permission-required` / `unavailable`） |
| 11 | `weather` | 天气预报 | 经 `getNetworkService().request` 访问 Open-Meteo Forecast + Geocoding（零直连 `fetch`、尊重 `>=15m` 缓存与响应头）；手动选城存本机 `launcher-widgets-local`（零静默定位、未配置 0 网络请求）；`°C/°F` 单位可同步 | `3–6` (`3`) | `Enter`: 切换下一小时预报或刷新；`⇧⌘↓`: 逐小时翻页（最多 6 小时）；`⌘K`: 下一小时、切换温度单位、刷新、配置天气城市 | 全平台 Native |
| 12 | `flight-tracker` | 航班追踪 | 本机隔离 IATA 航班号（`launcher-widgets-local`，绝不云同步/不写日志）；128 条 LRU 内存缓存（命中 5m / 未命中 24h TTL + 显式刷新限流冷却）；支持 `TUFF_FLIGHT_API_URL` 或显式 `https://` `feedUrl`（经 `getNetworkService().request`）；无有效数据源时诚实返回 `unavailable`（零伪造航班）并保留外链追踪 | `3–9` (`6`) | `Enter`: 经 `openValidatedExternalUrl` 打开在线航班追踪；`⌘K`: 在线追踪、复制航班号、刷新、配置航班号 | 全平台 Native（未配航班号返回 `empty` 且 0 请求；未配数据源诚实 fail-closed 返回 `unavailable`） |

---

## 6. Unified Launcher Widgets SDK 与跨层技术架构

### 6.1 分层架构总览

```mermaid
flowchart LR
    subgraph Renderer["CoreApp Renderer (Vue 3 + TuffEx)"]
        CBR["CoreBoxWidgetRow.vue\n(12-col grid, 76px, lazy)"]
        BODY["LauncherWidgetBody.vue\n(Unified Declarative Renderer)"]
        KB["useKeyboard.ts\n(focusZone state machine)"]
        RS["useResize.ts\n(widgetRowHeight aware)"]
        MD["CoreBoxMetaDrawer.vue\n(⌘K widget actions)"]
        GL["SettingCoreBoxWidgets.vue\n+ LauncherWidgetGallery.vue"]
    end

    subgraph Shared["Unified SDK (@talex-touch/utils)"]
        CORE["@talex-touch/utils/core-box/launcher-widgets\n(types, 12 body kinds, 12-col engine, defineLauncherWidget, normalizers)"]
        CFG["common/storage/entity/app-settings.ts\n(betaFeatures.coreBoxWidgets + coreBox.widgets)"]
        TR["@talex-touch/utils/transport/sdk/domains/launcher-widgets\n(LauncherWidgetEvents + PluginLauncherWidgetEvents + createLauncherWidgetsSdk)"]
        PSDK["@talex-touch/utils/plugin/sdk/launcher-widgets\n(createPluginLauncherWidgetsSdk / useLauncherWidgetsSdk)"]
    end

    subgraph Main["CoreApp Main Process"]
        COORD["LauncherWidgetCoordinator\n(lazy init, visibility AND-gate, cache)"]
        SAMP["HostMetricsSampler\n(ref-counted 1s ring buffer)"]
        ADAP["12 Built-in Adapters\n(defineLauncherWidget)"]
    end

    CBR --> BODY
    CBR <--> TR
    GL <--> TR
    KB --> CBR
    KB --> MD
    CBR --> RS
    TR <--> COORD
    COORD --> SAMP
    COORD --> ADAP
    CORE -.-> ADAP
    CORE -.-> BODY
    CORE -.-> GL
    CORE -.-> PSDK
    CFG -.-> CBR
    CFG -.-> GL
    CFG -.-> COORD
```

### 6.2 Unified SDK 导出面与契约（`@talex-touch/utils`）

1. **核心契约与布局引擎（`@talex-touch/utils/core-box/launcher-widgets` 与 `@talex-touch/utils/core-box`）**：
   - **几何常量与规范类型**：`LAUNCHER_WIDGET_TOTAL_COLUMNS` (`12`)、`LAUNCHER_WIDGET_MAX_CARDS` (`4`)、`LAUNCHER_WIDGET_CARD_HEIGHT` (`76`)、`LAUNCHER_WIDGET_ROW_HEIGHT` (`92`)、`LAUNCHER_WIDGET_SPANS` (`[3, 4, 6, 9, 12]`)、`LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS` (`5000`)、`LAUNCHER_WIDGET_SNAPSHOT_MAX_BYTES` (`32 KiB`)、`BuiltinLauncherWidgetType`（12 项）、`LauncherWidgetSpan`、`LauncherWidgetDensityTier` / `DensityTier`、`getDensityTierForSpan`、`getLayoutReasonMessageKey`。
   - **统一声明式卡片正文（`LauncherWidgetDeclarativeBody`，12 种）**：`clocks | sparkline | dual-sparkline | session | list | gauge | agenda | media | weather | flight | metric | status`，全部严格经 `validateStructuredCloneSafe` / `validateLauncherWidgetBody` / `validateLauncherWidgetSnapshot` 校验，零函数、零 Vue Proxy。
   - **内置目录元数据**：`BUILTIN_LAUNCHER_WIDGET_CATALOG_SPECS`、`getBuiltinLauncherWidgetSpec`、`DEFAULT_FALLBACK_WIDGET_CONSTRAINTS`。
   - **纯 12 列 A 模式弹性布局引擎**：`normalizeWidgetLayout`、`resizeWidgetCard`、`canResizeWidgetCard`、`addWidgetCard`、`replaceWidgetCard`、`removeWidgetCard`、`reorderWidgetCards`、`moveWidgetCard`、`resolveWidgetConstraints`、`snapToAllowedSpan`。
   - **宿主适配器工厂与归一化**：`defineLauncherWidget`、`createStatusWidgetSnapshot`、`LauncherWidgetAdapter`、`LauncherWidgetRuntimeContext`、`DEFAULT_CORE_BOX_WIDGETS_SETTING`、`normalizeCoreBoxWidgetsSetting`、`normalizeLauncherWidgetCard`、`normalizeLauncherWidgetCardSettings`、`normalizeLauncherWidgetSpan`、`LauncherWidgetLocalConfig`、`LauncherWidgetWeatherLocation`、`LauncherWidgetWeatherCityOption`、`LauncherWidgetFlightLocalConfig`、`normalizeFlightNumber`、`normalizeWeatherLocation`、`normalizeFlightFeedUrl`、`normalizeLauncherWidgetLocalConfig`。
2. **存储与 Beta 门禁**：
   - `@talex-touch/utils/common/storage/entity/app-settings`：`appSettingOriginData.betaFeatures.coreBoxWidgets = false`、`appSettingOriginData.coreBox.widgets = { hidden: false, maskTitles: false, cards: [] }`，并重导出 `normalizeCoreBoxWidgetsSetting` 与 `DEFAULT_CORE_BOX_WIDGETS_SETTING`。
   - `apps/core-app/src/shared/beta-features.ts`：`BetaFeature` 纳入 `'coreBoxWidgets'`，新增 `isCoreBoxWidgetsEnabled(settings)` 守卫函数。
   - **本机隔离敏感项（Phase 2 已落地）**：天气城市坐标与航班号持久化于主进程专用非同步键 `launcher-widgets-local`（`local-widget-config-store.ts`），严禁进入 `appSetting` 云同步载荷、`localStorage` 或普通日志，并已登记于 `docs/engineering/sensitive-data-inventory.json` 通过 `privacy:inventory:verify` 校验。
3. **Typed Transport Domain SDK（`@talex-touch/utils/transport/sdk/domains/launcher-widgets` 与 `@talex-touch/utils/transport`）**：
   - 全部通过 typed `defineEvent` 构建（零 `defineRawEvent`）：
     - 宿主控制面 `LauncherWidgetEvents`（`corebox:widgets:{list-catalog, subscribe, snapshot-push, layout-changed, invoke-action, update-layout, get-local-config, set-local-config, search-weather-cities}`），全部严格排除出 `PLUGIN_FACING_EVENTS` 且主进程全量强制 `assertHostOwned(context)`。
     - 插件声明面 `PluginLauncherWidgetEvents`（`plugin:launcher-widgets:{register, unregister, push-snapshot, action-requested, visibility-changed}`）。
   - 统一渲染侧客户端门面 `createLauncherWidgetsSdk(transport)`，暴露 `{ listCatalog, subscribe, invokeAction, updateLayout, getLocalConfig, setLocalConfig, searchWeatherCities, onSnapshotPush, onLayoutChanged }`。
4. **Phase 3 插件 SDK 门面（`@talex-touch/utils/plugin/sdk/launcher-widgets` 与 `@talex-touch/utils/plugin/sdk`）**：
   - 导出 `createPluginLauncherWidgetsSdk(transport, options?)`、`useLauncherWidgetsSdk`、`usePluginLauncherWidgetsSdk`。
   - 复用与内置组件**完全一致**的 `LauncherWidgetDeclarativeBody` 与 `LauncherWidgetActionDescriptor` / `LauncherWidgetActionResult` 契约，在插件边界执行 fail-closed 注册校验、`32 KiB` structured-clone 快照校验、`>= 5000ms` 刷新节流下限与错误隔离的 `onAction` / `onVisibilityChange` 多路复用回调。

### 6.3 主进程协调器与运行时契约

- **严格延迟初始化**：`LauncherWidgetCoordinator` 启动期仅注册轻量 `LauncherWidgetEvents` handler，零启动阻塞 `await`。
- **单一权威可见性门禁**：监听原生 CoreBox 窗口 `show`/`hide` 并与渲染层 `subscribe({ visible, activeCardIds })` 取逻辑与（AND）；隐藏或非空查询立即挂起全部采样器，保证活跃定时器数为 `0`。
- **单调 `generation` 内存快照缓存**：挂起时保留内存快照，下次唤起首帧即时呈现，防止乱序旧帧覆盖。
- **共享硬件采样器（`HostMetricsSampler`）**：`cpu-usage`、`memory-usage`、`network-speed` 共用单个 ref-counted `1000ms` 循环（61 点环形缓冲）；`refCount === 0` 时清除定时器。
- **单卡故障隔离**：任一适配器抛错只影响该卡返回 `degraded` 快照，绝不阻断其余卡片或 CoreBox 搜索。

### 6.4 CoreBox `useResize` 与 `MetaOverlay` 协同

- `@talex-touch/utils/transport/events/types` 中 `CoreBoxLayoutUpdateRequest` 追加可选字段 `widgetRowHeight?: number`（向后兼容）。
- 空推荐态且 Widget Row 可见时，窗口高度计算包含 `headerHeight + widgetRowHeight + footerHeightIfShown + safetyPadding`，不再塌缩到 `56px`。
- 卡片固定 `76px` 高度（行高 `92px`），调宽、翻页与刷新均不引发窗口垂直抖动。
- `⌘K` 永远命中内联 `CoreBoxMetaDrawer`，复用既有高度租借与回放机制。

---

## 7. 质量、性能、安全与隐私约束

| 维度 | 硬性指标 / 约束 |
| --- | --- |
| **启动性能** | Electron ready → first window show **+0 ms**；Beta 关闭或空卡时渲染层懒加载组件零加载 |
| **唤起与切换延迟** | 命中内存缓存首帧呈现 **≤ 16 ms**；键入首字符收起 Widget Row **≤ 1 帧** |
| **闲置资源** | CoreBox 隐藏或非空查询期间：**0 活跃定时器、0 Hz CPU/网络采样、0 网络请求** |
| **内存预算** | 4 张满配活跃卡片（含 3 张 61 点折线图）增量 RSS **≤ 8 MiB**；无监听器泄漏 |
| **动效与功耗** | 动画仅使用 compositor 属性并受 `useMotionGate()` 与 `prefers-reduced-motion` 门控 |
| **类型与通信** | 100% typed transport（`LauncherWidgetEvents`）+ `assertHostOwned`；零裸 IPC / `console.*` / direct `fetch` |
| **i18n 合规** | 全部文案进入 `en-US.json` 与 `zh-CN.json` 且 100% 键位对齐（由 `translation-coverage.test.ts` 守卫）；零 `window.$t`、零中文硬编码回退 |
| **安全与隐私** | 零敏感信息写入 `localStorage`、普通日志或云同步；隐私遮罩覆盖笔记/对话/日程标题；外部链接统一校验 |
| **跨平台诚实** | OS 专属能力在不支持平台明确返回 `unsupported` / `degraded` + 本地化 `reasonMessageKey`，禁止假成功 |

---

## 8. 分期演进

- **Phase 1（已交付，Beta Opt-in 默认关闭）**：
  - Unified Launcher Widgets SDK（数据模型、声明式卡片正文、12 列 A 模式布局引擎、Typed Transport、Plugin SDK fail-closed 门面、`appSetting` 归一化）。
  - 主进程 `LauncherWidgetCoordinator` + `HostMetricsSampler` + 9 个内置宿主适配器（`world-clocks`、`cpu-usage`、`memory-usage`、`network-speed`、`quick-ops-sessions`、`floating-notes`、`ai-sessions`、`ai-usage`、`agenda`）+ `Manage Widgets` 命令。
  - CoreBox 顶栏 `CoreBoxWidgetRow`、全宽独立带布局、`focusZone` 键盘状态机、`useResize`、`CoreBoxFooter`、`CoreBoxMetaDrawer`。
  - `SettingBetaFeatures` 开关、`SettingCoreBoxWidgets` + `LauncherWidgetGallery`、深链路由与完整双语词条。
- **Phase 2（当前交付，OS 媒体桥接、可选网络组件与画廊增强）**：
  - 落地 `now-playing`（跨平台媒体控制服务 `MediaControlService` + 内存曲目/封面保留 + macOS Automation `-1743` 权限识别）、`weather`（Open-Meteo 经 `getNetworkService().request` + 手动城市搜索 + 零自动定位 + `°C/°F` 单位 + 逐小时翻页）、`flight-tracker`（本机隔离 IATA 航班号 + 128 条 LRU 缓存与限流 + 无数据源诚实 fail-closed `unavailable` + 校验外链追踪）。
  - 扩展 `LauncherWidgetEvents`（`getLocalConfig` / `setLocalConfig` / `searchWeatherCities`，严格 host-only 且排除出 `PLUGIN_FACING_EVENTS`）、主进程 `launcher-widgets-local` 非同步配置库与 `docs/engineering/sensitive-data-inventory.json` 登记。
  - 增强 `LauncherWidgetGallery`（4 套一键预设模板、HTML5 拖拽重排 + 键盘左右移无障碍保留、天气城市与单位配置器、航班号本机隔离配置器）、精修 CoreBox `LauncherWidgetBody` 的 `media` / `weather` / `flight` 紧凑与宽幅/超宽视图及完整双语词条。
- **Phase 3（插件生态开放）**：
  - 接入插件 `manifest.launcherWidgets[]` 校验、声明式 Tier A 卡片与受控 Shadow `WidgetFrame` Tier B 沙箱及安全审计测试。

---

## 9. 验收清单（对齐 `PRD-QUALITY-BASELINE.md §5`）

- [ ] **功能验收**：
  - [ ] 关闭 `betaFeatures.coreBoxWidgets` 或 `cards === []` 时，CoreBox 视觉、高度、搜索、推荐与快捷键与改造前完全一致。
  - [ ] 开启并配置 1–4 张卡片后：空态正常渲染；输入首字、粘贴附件、激活插件时当帧收起；清空返回空态即刻恢复。
  - [ ] 完整键盘流通过：`↑` 从列表首项及 `BoxGrid` 首行进入 Widget Row；`←/→` 切卡；`Enter` 主动作（含 IME / held-Enter 保护）；`⌘±` 调宽并在满行/极值反馈提示；`⇧⌘↓` 翻页；`⌘K` 打开内联 `CoreBoxMetaDrawer`；`⌘1–⌘0` 保留；`Escape` 先退回结果列表再关窗；打字零丢键。
  - [ ] 空态触发右侧 `TuffItemAddon` 预览时，Widget Row 保持 `720px` 全宽不压缩。
  - [ ] Settings Gallery 支持新增、满 4 卡替换下拉、拖拽与键盘重排、调宽、移除、隐藏行保留布局、隐私遮罩、4 套一键预设模板，以及世界时钟/天气（城市搜索 + `°C/°F`）/航班追踪（IATA 校验）配置器；`Manage Widgets` 深链直达。
  - [ ] Phase 2 适配器诚实运行：`now-playing` 跨平台控制与内存保留；`weather` 未配城 0 网络请求且零自动定位；`flight-tracker` 无数据源时诚实返回 `unavailable` 且航班号/天气坐标仅存本机 `launcher-widgets-local`（不进同步与日志）。
  - [ ] 隐私遮罩生效时，`floating-notes`、`ai-sessions`、`agenda` 隐藏敏感标题；不支持/降级状态展示本地化原因，无伪成功。
- [ ] **质量验收**：
  - [ ] `@talex-touch/utils` 构建与单测通过。
  - [ ] `pnpm --filter @talex-touch/core-app typecheck:node` 与 `typecheck:web` 通过。
  - [ ] 修改文件 `eslint --max-warnings=0`、`translation-coverage.test.ts`、`categories.smoke.test.ts` 与 `git diff --check` 零告警。
  - [ ] 新增单元测试（布局引擎、SDK、协调器/采样器/适配器、Widget Row/键盘/Resize、Settings/Gallery）及既有 CoreBox 回归测试全绿。
- [ ] **性能验收**：
  - [ ] 关闭/空态启动耗时零增长；CoreBox 隐藏或非空查询时 `HostMetricsSampler` 活跃定时器计数为 `0`。
  - [ ] 4 张满配卡片增量内存 ≤ 8 MiB；调宽、翻页、刷新零窗口垂直抖动。
- [ ] **安全验收**：
  - [ ] 全部 `corebox:widgets:*` 控制面事件校验 `assertHostOwned` 拦截插件调用；零裸 IPC / `console.*` / direct `fetch`。
  - [ ] 无敏感数据落 `localStorage`、普通日志或同步 payload。
- [ ] **文档验收**：
  - [ ] 同步 [`docs/plan-prd/README.md`](../README.md) 与 [`docs/INDEX.md`](../../INDEX.md) 专题索引，不含本地分支/HEAD/版本快照。
- [ ] **回滚验收**：
  - [ ] 关闭 `betaFeatures.coreBoxWidgets` 可即时免重启回滚至传统 CoreBox，保留用户配置且不破坏旧版本读取。

---

## 10. 回滚与兼容性策略

1. **即时功能开关回滚**：`betaFeatures.coreBoxWidgets` 为总门禁；关闭后渲染层不挂载 `CoreBoxWidgetRow`、主进程强制停止所有采样器、`Manage Widgets` 入口隐藏，零数据破坏。
2. **前后向配置兼容**：
   - 缺少 `coreBox.widgets` 或 `betaFeatures.coreBoxWidgets` 的旧配置安全归一化为 `{ hidden: false, maskTitles: false, cards: [] }` 与 `false`。
   - 新配置被旧版本读取时多余字段被安全忽略，不影响既有 `coreBox` 项。
   - 遇到未知 `widgetType` 时安全保留/跳过渲染，不破坏其余合法卡片。
3. **传输契约向后兼容**：`CoreBoxLayoutUpdateRequest.widgetRowHeight` 为追加可选字段；新增独立命名空间 `corebox:widgets:*`，不改变既有搜索与结果传输载荷。
4. **单卡故障隔离**：单卡适配器异常或超时仅令该卡进入 `degraded` 态，绝不拖垮整行或阻断 CoreBox 搜索。
