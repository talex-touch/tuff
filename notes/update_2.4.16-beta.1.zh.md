# Tuff v2.4.16-beta.1 更新说明

## 摘要

- macOS 截屏 AX 自命中崩溃根治与多屏同步（`#2428`）：彻底修复 `tuff-macos-ax` 后台线程调用系统级 AX 命中自身置顶 `ScreenshotOverlay` 触发的 `EXC_BREAKPOINT` 崩溃，改用目标进程 `AXUIElement::new_application(target_pid)` 并将消息超时传播到返回元素与 `AXWindow`，自由框选态跳过 hit-test 并跨屏同步会话级 `pointerSequence`。
- 原生异步文件索引与 5 处实时日志热点治理（`#2428`）：将目录重算、批量增删、压缩与快照读写全面迁移至 Rust libuv `AsyncTask`（10,000 文件改名重算实测 6.76 ms、主线程保持 465 次事件循环推进），加固增量扩容、`NotADirectory` 处理与单调 generation 脏标记，并修复 AI token 缓存刷新、遥测 5s/18s 预算、macOS Dock 1.1s 冷却窗、壁纸启动 `deferred` 挂起与语音/CoreBox 降噪。
- v2.4.16 生产力套件与底层运行时奠基（`#2429`）：上线 Alfred/Raycast 配置导入向导、macOS 43 项窗口几何命令/布局/切换器与 `AXMenuBar` 菜单搜索、CoreBox 增强计算器/双向色彩引擎（HEX/RGB/HSL/OKLCH 与 WCAG 对比度）/剪贴板色彩识别、Markdown Snippets 关键词展开、悬浮笔记窗、macOS 日历/快捷指令/Quick Camera 与启动懒加载护栏；同步落盘 `RaycastVmMembrane`、`script-runner` 与参数化 `quicklinks` 底层模块（用户触发入口将在后续 beta 接通）。

## 变更内容

- 截屏崩溃修复与运行时性能优化（`#2428`）：
  - `packages/tuff-native/native-screenshot/src/backend/macos/system/ax.rs` 改用 `AXUIElement::new_application(target_pid)` 直连目标进程并补充自身/0 PID 守卫、`autoreleasepool`、返回元素与 `AXWindow` 超时传播；`ScreenshotOverlay.vue` 跳过自由框选态 hit-test 并与主进程同步会话级 `pointerSequence`，修复多屏切换序号失步。
  - `packages/tuff-native/native-file-index` 新增 `reconcileSubtrees`、`applyDeltaAsync`、`saveSnapshotAsync`、`loadSnapshotAsync`，同步加固增量批次扩容、`NotFound`/`NotADirectory` 缺失分类、不可读根目录保护、单一真源推荐噪声过滤、有界重试回退与单调 generation 快照脏标记。
  - 修复 AI 运行时缓存在 Nexus token 静默刷新后不失效的问题；遥测 outbox 请求禁传输层重试以严守 5s/18s 轮询预算；macOS `app.dock.hide()` 在 `show()` 后 1.1s 冷却窗内自动延迟执行；`useWallpaper.ts` 与 `ThemeStyle.vue` 统一正确处理启动期 `deferred` 状态与卸载清理；降低语音与 CoreBox 日志噪音。
- 生产力套件、macOS 集成与底层模块奠基（`#2429`）：
  - 新增设置页 Raycast/Alfred 片段与快速链接预览/安全导入向导及兼容性报告；同步落盘零宿主函数纯 JSON `RaycastVmMembrane` 兼容沙箱底层模块（`beta.1` 暂未接入面向用户的 Raycast 扩展启动入口，将在后续 beta 接通）。
  - 新增 `window-ax` 底层能力并接入 `touch-window-manager`：支持 43 项内置窗口几何命令、命名多应用布局、窗口切换器与带时间预算的 `AXMenuBar` 模糊搜索/触发。
  - 升级 CoreBox 预览能力：自然语言/单位/时区计算增强、共享层双向色彩引擎（HEX/RGB/HSL/OKLCH、sRGB/P3 色域检测与 WCAG 对比度）与剪贴板色彩自动识别；同步落盘 `QuicklinkStore`/`QuicklinksProvider` 底层模块（搜索引擎注册留待后续 beta 接通）。
  - 新增 Markdown Snippets（`snippets` CoreBox 提供者、可选关键词展开与划词新建）与悬浮笔记窗口（`floating-notes` CoreBox 提供者，支持置顶、Markdown 预览与未保存退出守护）；同步落盘 `script-runner` 流式 ANSI 执行服务、`#/script-runner` 视图与强类型 `defineEvent` 契约（`beta.1` 暂未接入面向用户的脚本运行入口，将在后续 beta 接通）。
  - 新增 macOS 日历（`mac-calendar`，EventKit 会议提醒、状态栏摘要与一键入会）、快捷指令（`mac-shortcuts`）、Quick Camera（`quick-camera` 悬浮预览与 PNG 复制）以及 `startup-lazy-guard` 启动懒加载护栏（前台 49 / 延迟 8 模块），全量满足 8×8 MIT Axiomatic Design 严格下三角架构契约（0/28 上三角违例）。
