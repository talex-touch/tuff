# Tuff v2.4.17-beta.2 更新说明

## 摘要

- CloudSync 端到端链路恢复与并发加固（`#2460`）：完整恢复 `apps/nexus-api` 中 CoreApp / CloudSync 所需的 19 个接口（`/api/v1/devices/attest`、`/api/v1/sync/*`、`/api/v1/keys/*`、`/api/v1/quotas*`、`/api/subscription/status`、`/api/credits/summary`），补强服务端 D1 原子配额/推送一致性、分片预占、GC 租约与 Worker 请求体流式限额，并全面升级客户端同步与鉴权刷新稳定性。
- 插件中心视图重构与安装体验精调（`#2461`）：下线冗余的插件文档标签页，修复插件各页面切换末尾闪屏问题，重构「发布管理」与「已安装」页面排版，统一插件市场按钮尺寸与下载进度展示，并在插件安装或更新完成后新增「是否立即启用」交互提示。
- 侧边栏提示收纳与更新检查修复（`#2461`）：将 `herdr-core` 本地 PTY 回退提示收纳至 Herdr Space 黄色信息图标浮层中保持侧栏整洁，并修复手动检查更新时偶发的 `UpdateLifecycleConflictError` 状态冲突报错。

## 变更内容

- CloudSync 与 CoreApp `nexus-api` 接口恢复及端到端加固（`#2460`）：
  - 在 `apps/nexus-api` 恢复 19 个 CoreApp / CloudSync 路由、对应存储服务与 CORS 头部放行（`X-Sync-Token`、`X-Content-Sha256`），通过窄白名单保留原有架构门禁约束，并完成本地 Miniflare Worker 端到端验通。
  - 强化服务端并发与数据一致性：引入 D1 原子批次校验、分片上传前存储配额预占、R2 清理前 GC 租约占锁、恢复码限流预占，以及 Nitro Cloudflare Worker 预缓冲流式请求体字节上限拦截。
  - 加固 `CloudSyncSDK` 与 CoreApp `auth` / `sync` 模块：支持可取消的 401 令牌刷新与单一凭证刷新归属，拉取远端快照时保留本地待推送的 Blob 修改，为精确文件删除补齐未加载插件保护与基于变更版本号的脏状态清理。
- 插件中心界面重构、启用提示与细节修复（`#2461`）：
  - 移除插件中心冗余「文档」标签页（`StoreDocs.vue`，`/store/docs` 重定向至 `/store`），使用 GPU 合成 `.store-tab-stage` 过渡消除页面切换末尾闪烁。
  - 重构「发布管理」（`StorePublisher.vue`）与「已安装」（`Plugin.vue`、`PluginListModule.vue`、`PluginItem.vue`）页面信息层级与布局一致性。
  - 通过 `StoreInstallButton` 统一插件市场「排队中 / 待确认 / 安装 / 升级」按钮尺寸，移除下载状态下的「下载中」文案改为更清爽的进度填充与等宽百分比显示，并在插件安装或更新完成后主动询问是否「立即启用」。
  - 将 `herdr-core` 未就绪本地 PTY 模式提示移入侧边栏 Herdr Space 黄色信息图标浮层（`ShellHerdrSpace.vue`），并保护 `UpdateService.finishCheckWithoutUpdate` 避免过期生命周期状态触发 `UpdateLifecycleConflictError`。
