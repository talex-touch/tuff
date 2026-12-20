# Tuff v2.4.17-beta.8 更新说明

## 摘要

- 顶部双图标工作区上下文与会话用量入口（`#2496`）：移除旧版 `⋯` 本轮信息菜单，在首页顶栏与顶部标签栏统一落地「工作区上下文与快捷操作」（主机/目录定位、本地编辑器检测与启动、项目脚本发现与 SQLite 持久化自定义脚本、Git 分支/worktree/近期提交与 PR 跳转/初始化、上下文占用条及远程 Herdr 隔离）和「会话 Token 总计」（复用 `TxAiTurnMetricsCard`）双入口。
- 跨空间 MCP 编排对齐与会话中 CLI 无缝切换（`#2494`）：补齐跨空间编排 MCP 工具集（`tuff_project_list`、`tuff_session_list/search/read/wait/configure`、`freshContext`）与严格跨环境授权边界，并落地跨厂商可移植交接包、会话水位线、Pi 历史清洗及会话内切换分割提示芯片。
- 跨平台应用先验词典、两阶段排序与签名 CDN 热更新（`#2495`）：新增由 SQLite 承载的签名 CDN 应用先验与语义词典运行时、接入 `tuff-sorter` 两阶段排序与体验优先冷启动推荐网格，并提供完整的设置页与 IPC 控制。
- 文件索引真实路径大小写保留与剪贴板实时新鲜度修复（`#2493`）：在原生 FSEvents 与推荐链路保留真实 NFC 路径大小写并自愈历史小写记录，补充有界临时图片缩略图与新下载文件观测留存，同时修复剪贴板缩略图留存与连续截图捕获新鲜度问题。

## 变更内容

- 顶部双图标工作区上下文与会话用量入口（`#2496`）：
  - **工作区上下文主进程与 SDK**：新增 `WorkspaceGitEvents.{init, workspaceContext, openInEditor}` 及宿主专用处理器，支持已安装编辑器探测与非缓冲 `spawn` 启动、显式包管理器 `run` 脚本发现、面向损坏/失效/bare 仓库的 `isConfirmedNonGitDirectory` 防呆校验，以及基于 SQLite 的 `StorageList.WORKSPACE_PROJECT_SCRIPTS` 持久化。
  - **双图标顶栏与终端目录防呆**：下线 `HomeTurnInfoMenu.vue`，在 `HomeTopBar` 与 `BrowserTabStrip` 统一接入 `HomeWorkspaceContextMenu` 和 `HomeSessionMetricsMenu`（复用导出的 `TxAiTurnMetricsCard`），隔离远程 Herdr 会话的本地探测与动作，并对缺失或无法安全表示的终端 `cwd` 执行 fail-closed。
- 跨空间 MCP 编排与会话中 CLI 无缝切换（`#2494`）：
  - **跨空间会话 MCP 控制**：新增 `tuff_project_list`、`tuff_session_search`、`tuff_session_wait`、`tuff_session_configure` 与 `freshContext`，强化环境/项目级权限边界、脱敏检索读取与响应式等待唤醒。
  - **可移植 CLI 交接与历史清洗**：实现 A→B→A 冷热恢复交接包与水位线追踪、在 `pi-history-sanitizer` 中清洗跨厂商 thinking/signature 负载，并在首页消息流中渲染提供方切换边界提示。
- 跨平台应用先验词典、两阶段排序与签名 CDN 热更新（`#2495`）：
  - **词典核心与 SQLite 运行时**：在 `@talex-touch/utils` 沉淀跨平台先验/语义词典规则，新增 `0062_app_prior_catalog_packs.sql` 迁移、签名 CDN 后台热更新机制与月度刷新治理检查。
  - **两阶段排序与设置项**：将应用先验上下文接入 `tuff-sorter` 两阶段排序与冷启动推荐网格，并补齐类型化传输事件与设置界面开关。
- 文件索引真实路径大小写与剪贴板实时新鲜度修复（`#2493`）：
  - **原生文件索引与推荐**：在 `NativeFileArena` FSEvents、原生桥接与推荐查询全链路保留 NFC 大小写，新增有界临时路径缩略图，并通过近期观测环形缓冲区留存保留旧 mtime 的新下载文件。
  - **剪贴板捕获与预览加固**：在 `useClipboardChannel` 中保留剪贴板缩略图，修复连续图片捕获及基线合并时的实时变更资格判断，并拒绝软链祖先路径预览。
