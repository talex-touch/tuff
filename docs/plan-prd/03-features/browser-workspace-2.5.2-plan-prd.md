# PRD: Tuff 2.5.2 现代浏览器工作区（Modern Browser Workspace）

> 更新时间：2026-12-15
> 状态：Beta / **Default ON**（自 `73e6a1b8c` 起默认开启；Phase 1、Phase 2 与 Phase 3 全部代码能力已实现，含 PR `#2334` `69baf6bc4` 快捷键及选区 CoreBox AI 右键菜单，以及 Phase 3 主进程广告/追踪拦截、智能深色模式注入与工具栏防护面板；单元测试与类型契约已通过，真实打包 Electron 实机运行验收待空闲窗口执行）
> 目标版本：2.5.2  
> 关联调研报告：`../../engineering/reports/electron-browser-feasibility-survey-2026-10-17.md`  
> 关联执行清单：`../TODO.md`  

---

## 1. 最终目标

2.5.2 将 **现代浏览器工作区 (Modern Browser Workspace)** 作为 Tuff 的实验性生产力能力：
用户在不离开 Tuff 的前提下，拥有一个界面极致优雅（顶栏标签条 + 沉浸式无边框视口 + 与 ⌘K CoreBox 深度结合）的内嵌浏览工作台。

### 核心选型与原则（路线 1）
* **坚持走 `WebContentsView` + Vue 3 自研现代外壳**：彻底抛弃 Chrome 传统的顶栏和标签页设计，使用 TuffEx 和 UnoCSS 构建高颜值界面。
* **规避全量 Chrome Web Store 扩展与 DRM 授权包袱**：
  * 不把支持海量 Chrome 商店插件作为目标；
  * 选区 AI 解释/翻译通过主进程原生右键菜单复用宿主 CoreBox AI 通道提供；广告/追踪拦截与智能深色模式注入（Phase 3）在主进程与独立浏览会话内轻量实现，零启动网络开销且受 `betaFeatures.browserWorkspace` 门禁严格约束。
* **Beta 门禁与可关闭零回归原则**：
  * **默认开启（自 `73e6a1b8c` 生效）**：`packages/utils/common/storage/entity/app-settings.ts:419` 已将 `betaFeatures.browserWorkspace` 设为 `true`，`apps/core-app/src/main/modules/storage/index.ts` 通过一次性 `browser-workspace-default-on` 迁移自动为存量默认关闭配置切至开启（历史 `v2.4.15-beta.9` 发布说明 `notes/update_2.4.15-beta.9.{zh,en}.md` 保留只读原文，已在 `notes/update_2.4.15-beta.15.{zh,en}.md` 中明示默认开启勘误）；
  * **用户手动关闭状态**：顶栏不渲染 `BrowserTabStrip`，侧边栏不暴露 `/browser` 入口，路由拦截重定向回主页，应用展示与交互保持原有传统启动器与项目面板形态；
  * **开启状态（默认）**：顶栏 `BrowserTabStrip` 与 Home/Herdr 舞台提供浏览器导航与按 Space 隔离的多标签页管理、无边框网页视口、历史记录与书签。

---

## 2. Beta 门禁与配置定义

### 2.1 存储与配置实体 (`AppSetting`)
在 `packages/utils/common/storage/entity/app-settings.ts` 中维护统一的 `betaFeatures` 状态：
```ts
export interface AppSetting {
  // ...
  betaFeatures: {
    screenshot: boolean
    voiceDictation: boolean
    voiceQuickEdit: boolean
    omniPanel: boolean
    browserWorkspace: boolean // 现代浏览器工作区开关，自 73e6a1b8c 起默认 true（支持手动关闭）
  }
}
```

### 2.2 用户设置界面 (`SettingGeneralPage` / 实验室特性)
* 位置：在「设置 -> 通用配置」页面提供「实验特性 (Beta)」区块。
* 组件：`SettingBetaFeatures.vue`。
* 开关文案：
  * **标题**：现代浏览器工作区（带 `Beta` 徽章）
  * **描述**：开启基于 WebContentsView 的现代化独立浏览器工作区，支持垂直标签页与无边框视口。关闭时保持传统启动器外观。
* 响应：切换后实时保存至 `appSetting.betaFeatures.browserWorkspace`，顶栏 `BrowserTabStrip` 与浏览器路由门禁响应式更新。

### 2.3 顶栏入口与路由门禁
* **顶栏标签条与舞台入口 (`AppShell.vue` / `BrowserTabStrip.vue` / Herdr 舞台)**：
  浏览器工作区入口已替代旧的侧边栏 `/browser` 导航项，改为在 `apps/core-app/src/renderer/src/views/layout/AppShell.vue:36,244` 按开关条件挂载顶栏标签条：
  ```vue
  <BrowserTabStrip v-if="browserWorkspaceEnabled" />
  ```
  并与 Home/Herdr 舞台整合；`ShellSidebar.vue` 在开关开启或关闭状态下均不再渲染独立 `/browser` 侧边导航项（见 `apps/core-app/src/renderer/src/components/shell/ShellSidebar.test.ts:117`）。未启用时，DOM 中不渲染 `BrowserTabStrip`，不留空位，不影响其他导航项。
* **路由守卫 (`router.ts`)**：
  在 `apps/core-app/src/renderer/src/base/router.ts:217-224` 中对携带 `meta.betaFeature: 'browserWorkspace'` 的 `/browser` 路由执行全局 `beforeEach` 拦截；未启用时直接重定向回 `/home`，防止通过深层链接误入。

---

## 3. 功能架构与分期演进

```
┌────────────────────────────────────────────────────────┐
│  Tuff 主窗口 (Vue 3 + TuffEx + UnoCSS)                 │
│ ┌────────────────────────────────────────────────────┐ │
│ │ 顶栏 BrowserTabStrip（按 Space 隔离标签 / 新建 / 书签）│ │
│ ├────────────────────────────────────────────────────┤ │
│ │ 现代浏览器视口 (WebContentsView)                    │ │
│ │ • 独立 persist:tuff-browser 默认拒绝 Session 隔离    │ │
│ │ • 选区原生右键菜单 → CoreBox AI 解释 / 翻译          │ │
│ │ • LRU 挂起 + 键盘导航快捷键 + ⌘K CoreBox 联动       │ │
│ │ • 广告/追踪拦截（EasyList 规则）+ 智能深色模式注入     │ │
│ └────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────┘
```

### 阶段规划与当前落地状态（2026-12-15）
* **Phase 1（已入 `origin/master`）**：
  * 主进程 `browserModule`、`BrowserWorkspaceManager` 与 `SideBrowserManager` 管理 `WebContentsView` 视口布局、独立 `persist:tuff-browser` 默认拒绝会话与生命周期。
  * 渲染层 `BrowserPage.vue` 与顶栏 `BrowserTabStrip` 实现标签切换、按 Space 隔离工作区标签（PR `#2312`）、Home/Herdr 舞台操作整合（PR `#2317`）、历史与书签抽屉及 Chrome Cookie 同步。
  * Beta 门禁开关已于 `73e6a1b8c` 切换为默认开启，关闭时仍保持传统外观与路由拦截。
* **Phase 2（2.5.2 核心打磨 — 代码能力已全部实现；实机打包验收待执行）**：
  * **标签页 LRU 挂起与键盘快捷键（已入 `origin/master`）**：LRU 挂起（`176fdc51e`：`maxWarmGuests=6`、`idleDiscardMs=10m`、`discardTab()`）、基础键盘快捷键（`⌘/Ctrl+L`、`⌘/Ctrl+T`、`⌘/Ctrl+W`、`⌘/Ctrl+R`），以及前进/后退快捷键（PR `#2334` `69baf6bc4`：`Alt+ArrowLeft/Right` 与 macOS `⌘+[/]`，覆盖 `BrowserPage.vue` 远端/本地预览历史与 `BrowserWorkspaceManager` guest `before-input-event`）。
  * **网页选区 → CoreBox AI 解释/翻译右键菜单（已实现，2026-11-29）**：
    * 专用模块：`apps/core-app/src/main/modules/browser/context-menu.ts` 实现非空选区检测、控制字符清理与 4000 字符安全截断（`MAX_BROWSER_SELECTION_LENGTH = 4000`，兼容 UTF-16 代理对边界）、原生右键菜单模板构建（含标准剪贴板/导航项及本地化 AI 解释/翻译项，复用既有 `corebox.omniPanel.aiExplain` / `aiTranslate`、`appMenu.*`、`browser.*` i18n 键），并通过 `dispatchBrowserSelectionToCoreBox` 走真实宿主 CoreBox 路径（`coreBoxManager.trigger(true)` + owner-directed fire-and-forget `notifyTo` 发送 `CoreBoxEvents.input.setQuery`：`explain <text>` / `translate <text>`）。
    * 宿主接入与生命周期清理：`apps/core-app/src/main/modules/browser/workspace-manager.ts`、`side-browser-manager.ts` 与 `index.ts` 为主浏览器与侧栏浏览器访客 `webContents` 统一挂载 `context-menu` 监听，在视图销毁、挂起或释放时自动清理监听器，并对销毁态及异常回调 fail-closed。
    * 单元测试证据：`apps/core-app/src/main/modules/browser/context-menu.test.ts`（四象限覆盖：正常选区解释/翻译投递、空/空白选区无 AI 项、`n-1`/`n`/`n+1` 与代理对截断边界、销毁态与 fail-closed 异常隔离）以及 `workspace-manager.test.ts`、`side-browser-manager.test.ts` 监听器挂载/释放集成用例。
  * **待完成验收**：真实打包 Electron 端到端生命周期与右键交互验收（当前用户交互式 `pnpm core:dev` 实例在运行，待无交互开发实例冲突时执行）。
* **Phase 3（增强能力 — 已实现，2026-12-15；真实打包 Electron 实机运行验收待执行）**：
  * **主进程广告与追踪拦截（`apps/core-app/src/main/modules/browser/adblock-service.ts`）**：
    * 与 `secureBrowserSession`（`apps/core-app/src/main/modules/browser/policy.ts`）在同一 `persist:tuff-browser` 会话 `webRequest.onBeforeRequest` 钩子内顺序组合：`isAllowedGuestNavigationUrl` 导航安全策略始终优先执行，仅对非 `mainFrame` 子资源执行广告/追踪拦截，绝不覆盖或削弱原有会话安全策略。
    * 内置零启动网络请求、线性时间无 ReDoS 风险的 EasyList 兼容规则匹配器（支持域名锚点 `||domain^` 索引、通配符 `*`、分隔符 `^`、起止锚点 `|...|`、路径子串、例外规则 `@@`、资源类型过滤 `$script,image,stylesheet,subdocument,xmlhttprequest,media,font,ping,websocket,object,other` 及反向 `~type`、基于精选离线双标签公共后缀启发式表的 `$third-party`/`$first-party` 判定——非完整 Mozilla PSL，零外部依赖——与 `$domain=` 作用域），内置精选广告/追踪规则并支持有界用户自定义规则（上限 500 条、单条 512 字符）。
    * 支持全局开关（`enabled`）、按站点放行名单（`disabledHosts`，主机名提取与路径长度解耦以兼容最长 8192 字符 URL）、按标签页（及侧栏 `side`）实时拦截计数（`blockedByTab`、`totalBlocked`）、销毁时幂等卸载监听；当 `betaFeatures.browserWorkspace` 关闭时不编译规则、不挂载主题或访客监听（仅保留轻量宿主控制器实例以支持免重启热开关）。
  * **智能深色模式注入（`apps/core-app/src/main/modules/browser/dark-mode-service.ts`）**：
    * 面向主浏览器与侧栏浏览器 `WebContentsView` 访客提供 `'off' | 'auto' | 'force'` 三档模式，其中 `'auto'` 订阅 Electron `nativeTheme` 跟随 Tuff 深色主题，并通过只读页面探测脚本跳过已声明原生深色 `color-scheme` 或深色背景的网站，防止双重反色（从 `'force'` 切回 `'auto'` 时先移除强制样式再重新探测）。
    * 通过 `webContents.insertCSS` / `webContents.removeInsertedCSS` 按 `webContents.id` 追踪 CSS key（仅在已提交跨文档导航 `did-navigate` 时失效，导航中止仍保留可移除 key），保护 `img`、`video`、`picture`、`canvas`、`svg`、`[style*="background-image"]` 及嵌套媒体不被双重反色，支持按站点排除名单（`excludedHosts`），并在 `dom-ready`/导航后重放、异步竞态取消、功能关闭或视图销毁时释放监听与样式。
  * **类型化传输与渲染层防护控件**：
    * 在 `packages/utils/common/storage/entity/app-settings.ts` 扩展 `browserWorkspace` 配置及严格归一化函数，在 `packages/utils/transport/sdk/domains/browser.ts` 新增 `browser:protection:*` 通道及 `protectionChanged` 推送事件，主进程由 `apps/core-app/src/main/modules/browser/protection-controller.ts` 与 `handlers.ts`（统一复用 `assertBrowserOwner` 主框架校验）协调持久化与合并推送。
    * 渲染层通过 `apps/core-app/src/renderer/src/modules/browser-workspace/useBrowserProtection.ts` 与 `apps/core-app/src/renderer/src/views/base/browser/BrowserProtectionPopover.vue` 在 `BrowserPage.vue` 工具栏提供盾牌图标、当前标签页实时拦截计数徽章、全局/单站拦截开关及三档智能深色模式与单站排除控件（使用 TuffEx `TxPopover` / `TxSwitch` / `TxButton` 与语义 Token，打开时同步挂起原生访客视口，补齐 `en-US` 与 `zh-CN` 国际化文案）。
  * **验证证据与待完成项**：
    * 单元与契约测试已通过：`adblock-service.test.ts`、`dark-mode-service.test.ts`、`handlers.test.ts`、`workspace-manager.test.ts`、`side-browser-manager.test.ts`、`useBrowserProtection.test.ts`、`BrowserProtectionPopover.test.ts`、`BrowserPage.test.ts`，以及 `typecheck:node`、`typecheck:web` 与受影响文件 `eslint --max-warnings=0`。
    * 待完成项：真实打包 Electron 运行时的广告拦截网络表现、智能深色页面视觉效果与会话生命周期实机验收。

---

## 4. 质量与验收标准

1. **关闭态零回归验收**：
   * 当用户手动关闭 `betaFeatures.browserWorkspace` 时，顶栏 `BrowserTabStrip` 不渲染，侧边栏不暴露 `/browser` 入口，快捷键与主页搜索保持传统外观；
   * 单元测试覆盖：`SettingBetaFeatures` 开关渲染与状态更新、`ShellSidebar.test.ts:117` 确认侧边栏永不渲染独立 `/browser` 项、`AppShell.vue` 条件渲染 `BrowserTabStrip`、`router` 拦截未授权访问。
2. **生命周期受控**：
   * 浏览器视口大小与坐标必须随窗口缩放（Resize）精确同步，不发生画面遮挡或错位；
   * 关闭或挂起标签页时，底层的 `WebContentsView`、`webContents` 与 `context-menu` 等监听器必须彻底销毁与释放，内存即时回收。
