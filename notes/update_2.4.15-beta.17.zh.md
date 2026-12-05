# Tuff v2.4.15-beta.17 更新说明

## 摘要

- Electron 43.8.13 零豁免升级、Wave 0/1 安全加固与 macOS Apple Silicon 唯一支持（`#2413`、`#2414`）：将 Electron 升级至 `43.8.13` 并清空生产审计豁免清单（高危与严重告警归零），加固插件沙箱、Widget 来源校验、A2A、工具网关与语音安装链路，同时打包保留 `tuff_native_file_index.node` 原生索引模块；自本版本起 macOS 仅支持 Apple Silicon（`arm64`），不再提供 Intel（`x64`）构建。
- 声明式插件 UI、偏好设置体系与 11 款官方插件升级（`#2411`）：落地 `TuffView` 声明式中间层、偏好设置 Schema、`PluginPreferencesService`、MenuBar IPC 与 CoreBox 声明式 `Detail`/`Grid`/`Form`/`Ticker`/`EmptyState` 视图，重做 `tuff create` 三档脚手架与 Manifest 校验，并完成 11 款插件的声明式 UI 与存储受限容错升级。
- 第三方 `.tpex` 插件全生命周期闭环与官方插件收敛（`#2414`）：补齐第三方 `.tpex` 插件安装、更新回滚、卸载密钥清理与临时目录保护（避免误删用户位于 `os.tmpdir()` 的本地归档），移除已退役的 `touch-code-snippets` 与 `touch-text-snippets` 占位插件，官方内置插件统一收敛为 39 款（整合至 `touch-snippets`）。
- 启动期首屏 IPC 竞态修复与检索引擎减债（`#2414`）：修复快速解包启动时窗口先于前景模块就绪导致 `auth:session:get-state` 与 `herdr:runtime:get-snapshot` 偶发/必现 `no_handler` 报错的竞态问题，并从 `search-core.ts` 抽离遥测与索引提交调度模块。
- Nexus Razor 路由/安全齐平与 TuffEx `0.9.12`–`0.9.15`（`#2400`、`#2404`、`#2407`、`#2410`、`#2412`、`#2414`）：补齐 `apps/nexus-api` 生产路由、CSRF 同源拦截与管理审计日志并修复 `nexus-console` 认证 CSRF 流程，TuffEx 推进至 `0.9.15` / 多框架 `0.3.2`（207/207 齐平，含液态变形 `SurfaceMenu`、子菜单与 `DemoStage`）。

## 变更内容

- Electron 43.8.13、安全边界与依赖审计清零（`#2413`、`#2414`）：
  - 将 Electron 升级至 `^43.8.13` 以修复 `GHSA-jr5w-w6x2-84p9`，同步升级 `cross-spawn@7.1.2`、`vue-i18n`/`@intlify/*@11.4.24`、`nuxt@4.6.4`、`dompurify@3.5.1`、`hono@4.13.23` 等生产依赖，使 `.github/prod-audit-allowlist.json` 保持零豁免且无 Critical/High 生产漏洞。
  - 加固 CoreApp 插件沙箱、Widget 来源校验、A2A、工具网关、语音安装链路与 `tuff-cli` 打包卫生，修复 `packages/tuff-native/binding.gyp` 在 Windows pnpm v11 下的 `node-gyp` 构建失败并在发版包中保留 `tuff_native_file_index.node`。
- 启动期 IPC 延后栅栏与运行时修复：
  - 为 `TouchApp` 增加前景模块加载完成栅栏（`waitUntilForegroundModulesLoaded`），`channel-core` 在窗口初始化与前景模块链全部注册完成后再重放启动期首屏请求，消除打包启动阶段 `auth:session:get-state` 与 `herdr:runtime:get-snapshot` 的 `no_handler` 回归。
  - 修复 IPC 对象克隆报错、动态 `tfile` 根目录解析、查询句柄泄漏以及 Surface `Escape`/焦点问题；抽离 `SearchTelemetryService` 与 `SearchIndexCommitDispatcher` 以收紧 `search-core.ts` 体积上限。
- 声明式插件平台与第三方 `.tpex` 生命周期（`#2411`、`#2414`）：
  - 新增 `TuffView` IR、声明式偏好设置与 CoreBox 声明式组件，升级 11 款插件并同步修复审计遗留问题。
  - 完善第三方 `.tpex` 插件安装/卸载/密钥清理流程，并通过下载来源归属标记保护用户位于临时目录下的本地插件包。
  - 移除退役的 `touch-code-snippets` 与 `touch-text-snippets` 占位目录，统一归并至 `plugins/touch-snippets`（官方插件数 `41 -> 39`）。
- Nexus Razor 生产加固与 TuffEx / Intelligence UIKit（`#2400`、`#2404`、`#2407`、`#2410`、`#2412`、`#2414`）：
  - 补齐 `apps/nexus-api` 176 条现役路由、Cookie 同源 CSRF 中间件、Passkey 限流与 11 条管理端写操作审计日志；修复 `apps/nexus-console` 的 CSRF 403 重试、密钥展示、归档版本拉取与账号删除后本地会话清理；对齐 `apps/tuff-web` 多语言重定向与站点地图。
  - 同步 `intelligence-uikit` 高价值设计/评审/预览工作流，并交付 TuffEx `0.9.12`–`0.9.15`（`TxBorderBeam` 升级、5 个动效视觉组件、`SurfaceIcon`/`SurfaceMenu` 液态变形与 `DemoStage`）。

## 破坏性变更

- 自 `v2.4.15-beta.17` 起停止支持 macOS Intel（`darwin/x64`），macOS 仅构建、签名与公证 Apple Silicon（`arm64`）版本；Windows 与 Linux 平台支持保持不变。
