# Tuff v2.4.17-beta.5 更新说明

## 摘要

- CoreBox 首帧图标、窗口动画与结果列表动效全面恢复（`#2487`）：构建期以不破坏 SourceMap 偏移的尾行注入编译图标清单（`globalThis.__TUFF_COMPILED_ICON_CLASSES__`），彻底解决打包 `file://` 下内置图标先消失再慢加载的问题；恢复按需驱动的 `easeOutCubic` 窗口伸缩动画（空闲 0 定时器）及 DivisionBox / ⌘K 抽屉动效；修复 Grid↔List 切换闪白、首次 FLIP 丢失、列表 FLIP 与虚拟滚动冲突及双重位移。
- 主窗口新手引导与主页引导卡全面修复（`#2487`）：根治引导完成页 `ONBOARDING_SAVE_CONFLICT` 冲突卡死，修复 `Beginner.vue` 未卸载泄漏与 1 秒隐形遮罩，补齐设置重放关闭（`×`/`Esc`）、已登录跳过与快捷键练习链路、主窗全局快捷键隔离及排版问题；修复 `HomePushCard` 头部留白、`480px` 断点错位与瞬时加载失败永久缓存。
- 「主题包」与「个性化」设置界面重设计（`#2487`）：将主题包升级为 2×2 对称展示网格，内置浅/深双模实时微缩预览舞台与结构化导入/导出/重置工具栏；将「色彩风格」升级为支持方向键导航的一键三段式分段控制器并优化滑块读数样式。
- AI 运行时与多 Agent 编排架构重构（`#2481`、`#2483`、`#2484`、`#2485`）：收敛外部 CLI 运行时池、MCP 令牌与能力事实源，统一 worker/唤醒循环至 `ConversationWorkspaceRunner`，加固任务 DAG CAS / 阻塞提问 / 审批 / 恢复与同步隔离，精简 MCP 工具面、新增真实 worktree diff/handoff 并重塑 T3 风格主页 UI。

## 变更内容

- CoreBox 图标、动画、主窗口 Guide 修复与主题设置重设计（`#2487`）：
  - **CoreBox 首帧零 IPC 图标渲染**：在 `electron.vite.config.ts` 中新增 `injectCompiledIconClassesPlugin()`，于 `//# sourceMappingURL=` 前尾行注入已编译 UnoCSS 图标清单（CoreBox 95 项 / 主窗 578 项），绕过 `file://` 不透明源 `SecurityError`；移除会遮挡 CSS 图标的 `PENDING_GLYPH`，将推荐角标与底部反馈图标纳入 safelist 与 `TxIcon`，并在 `local-file-policy.ts` 中增加短 TTL 突发缓存与插件安装即时失效。
  - **窗口伸缩与合成器动效恢复**：在 `WindowBoundsController` 中实现按需 `setTimeout(16ms)` `easeOutCubic` 补间（支持飞行中重定向、近距目标最新高度保留、系统 `prefersReducedMotion` 尊重与空闲零定时器）；修复 `CoreBoxEvents.ui.getVisibility` 按发送窗口判定、DivisionBox 合成器隐藏自动解钉及 `CoreBoxMetaDrawer` `appear` 入场过渡。
  - **列表入场与结果切换动效**：对齐 `app-storage-shim.ts` 默认配置，移除 `flip-layout-loader-shim` 防止首次 FLIP 丢失，将 `CoreBoxResultList` 与 `BoxGrid` 改为同步加载（保持 `TuffItemAddon` 懒加载），将 `.result-layout-motion` 迁回 `CoreBox.vue`，并在开启 `resultTransition` 时提升虚拟化阈值至 100 以覆盖常规搜索结果、消除布局与 stagger 双重位移并对齐 `0.14s` 动画时长与 `320ms` 清理周期。
  - **主窗口新手引导与 Home 引导卡**：将 `useFileAccessPermission`（`saveDurable`）与 `useStartupPermissionAudit` 统一路由至 `appSettingStore` 并在新手引导期跳过启动审计；修复 `Beginner.vue` 220ms 渐隐卸载与完成期防返航锁、重放关闭按钮与 `Esc`、崩溃残留 `shortcutArmed` 清理与重放快捷键练习、`AccountDo` 已登录直通、`LanguageSetup` 返回状态保留及 `HomePushCard` 头部高度（`32px`/`40px`）、`480px` 容器断点与可重试加载。
  - **主题包与个性化界面重设计**：重构 `TdsThemePackSection.vue` 为 2×2 对称展示网格、实时浅/深双模微缩窗口与纹理预览、克制 `AA` 徽章及统一底部工具栏；重构 `ThemeStyle.vue` 色彩风格为带 roving `tabindex`、方向键导航与 WCAG AA 对比度的三段式控制器。
- AI 运行时与多 Agent 编排重构（`#2481`、`#2483`、`#2484`、`#2485`）：
  - 收敛外部 CLI 运行时池、MCP 令牌与能力事实源（`#2481`）。
  - 统一 worker 执行与唤醒循环至 `ConversationWorkspaceRunner`（`#2483`）。
  - 加固 Task DAG CAS、阻塞提问、审批、崩溃恢复与同步隔离（`#2484`）。
  - 精简 MCP 工具面、新增真实 worktree diff/handoff 并重塑 T3 风格主页 UI（`#2485`）。
