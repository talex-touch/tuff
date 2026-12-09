# Tuff v2.4.16-beta.4 更新说明

## 摘要

- 插件全局快捷键模式与 CoreBox 界面模式隔离（`#2443`）：支持 `toggle`、`activate` 与 `event` 三种快捷键触发模式（界面与搜索框类功能默认 `toggle` 再按即关，`event` 直接向插件派发触发上下文由 SDK 自行控制），将可执行 `TuffItem` 激活态实时同步至 CoreBox 渲染层，外部激活前取消在途查询，并在插件 `webcontent` 视图激活期间彻底屏蔽全局搜索与补全泄漏。
- 进程内 Widget 改为高危 `window.widget` 权限申请与浮层背景修复（`#2443`）：移除硬编码插件白名单与安装来源锁定，改为显式声明并由用户授权的高危 `window.widget` 权限（含授权/吊销实时热恢复及异步编译防竞态守卫），解除 `touch-snippets` 等插件更新受阻；修复 TuffEx `.tx-base-surface` 样式优先级导致的 `TxFlipOverlay` / `TxModal` / `TxCommandPalette` 透明背景回归。
- `json-formatter` 迁至官方 `TxCodeEditor` 与扫描超限文案澄清（`#2443`）：将 `json-formatter` 由 Monaco 切换至 `@talex-touch/tuffex` `TxCodeEditor`（CodeMirror 6），内置 Code/Tree 切换、基于 `MutationObserver` 的双栏跟随滚动与受 `clipboard.read` 权限管控的粘贴流程，打包 `.tpex` 体积由约 14 MiB 降至约 1.04 MB 并免豁免通过静态扫描；将单文件 2 MiB 与总大小 16 MiB 超限错误从通用安全拦截提示中清晰拆出。

## 变更内容

- TuffEx 浮层表面层级修复（`#2443`）：
  - 将 `.tx-base-surface` 默认 `position: relative` 降权至 `:where(.tx-base-surface)`，并提高 `TxFlipOverlay`、`TxModal` 与 `TxCommandPalette` 表面层选择器特异性，避免 CSS chunk 顺序变化导致浮层背景透明，补齐回归单测。
- 进程内 Widget 高危权限闭环（`#2443`）：
  - 在 `@talex-touch/utils` 权限注册表、`PermissionGuard`、`scripts/validate-plugins.mjs` 与 CoreApp 权限页/双语词库中注册默认不授予的高危权限 `window.widget`，并在 `touch-intelligence` 与 `touch-translation` 清单中声明。
  - 移除 `widget-manager`、`plugin-resolver`、`dev-plugin-installer` 与渲染层 `widget-registry` 的硬编码白名单与来源锁定，统一采用清单声明 + 运行时授权的默认拒绝校验及 `permission-granted` 溯源标记。
  - 在单项、批量与会话授权路径统一发出携带 `permissionIds` 的 `PermissionGrantedEvent` 以支持重授后实时恢复；在 `WidgetManager` 引入按插件递增的释放代际，并在每次 `await` 与发送前后复检权限，杜绝撤销权限后在途编译结果滞后注册。
- CoreBox 全局功能快捷键与界面模式防泄漏（`#2443`）：
  - 新增 `FeatureShortcutMode`（`toggle` / `activate` / `event`）、`TuffQuery.shortcut` 与 `CoreBoxEvents.provider.activationChanged`。
  - 通过 `pluginFeaturesAdapter.createTuffItem` 构造可执行 `TuffItem` 同步激活态，加载视图返回 `null`、抛错或 `triggerFeature` 返回 `accepted: false` 时自动回滚激活态；界面/框内功能默认支持再次按键关闭（`toggle`），`event` 模式交由插件 SDK 自主处理。
  - 当 `hideResults: true` 时仅转发输入至插件 `WebContentsView`、清零 `loading` 并隐藏全局补全；收到外部激活同步前先调用 `cancelPendingSearch()` 使在途空查询失效，防止延迟推荐快照覆盖快捷键激活态。
- `json-formatter` 迁移与 `.tpex` 扫描超限细分（`#2443`）：
  - 移除 `monaco-editor` 系列依赖并改用 `@talex-touch/tuffex/code-editor`（`TxCodeEditor`）与按需引入的 `icon`/`code-editor` 样式，保留 JSON/YAML 校验与 Diff 对比、改用 `MutationObserver` 绑定双栏滚动同步、通过 `@paste.capture` 保持 `clipboard.read` 权限闸门、切换 XML 时自动重置回 Code 视图（构建产物 1.04 MB，实测通过 `inspectTpexPackage`）。
  - 在 `scanPluginPackage` 将总扫描字节超限拆分为独立错误码 `PLUGIN_SCAN_TOTAL_LIMIT_EXCEEDED`（保留 `PLUGIN_SCAN_INPUT_LIMIT_EXCEEDED` 用于文件数超限），并在商店安装与本地拖入安装两条链路统一映射 2 MiB 单文件与 16 MiB 总文件超限提示。
- 测试稳定性（`#2443`）：
  - 将 `file-provider-native-index-service.full-scan.test.ts` 中的 `setImmediate` 自旋等待替换为确定性 Promise 栅栏。
