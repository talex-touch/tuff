# Tuff v2.4.17-beta.1 更新说明

## 摘要

- `stage` Beta 通道同步至 `v2.4.16` 正式版全量基线并开启 `v2.4.17` 预发布周期：完整包含新轮换官方插件验签信任根 `nexus-plugin-attestation-2026-12`（`#2452`）、TuffEx 5 个垂直包发包链与独立 `/v1` 文档预览（`#2454`）、Nexus 控制台经典深色登录界面恢复（`#2451`）以及原生索引 CI 时序稳定性修复（`#2455`）。
- Cloudflare 生产服务拓扑收敛为 2 个 Worker（`#2456`）：将官网/文档 SSG（`apps/tuff-web`）、控制台 SPA（`apps/nexus-console`）与后端 API（`apps/nexus-api`）统一收敛至 `tuff-nexus-api` 单 Worker，独立保留 `tuffex-docs` 服务 `tuffex.tagzxia.com`（开放跨站检索索引 CORS），并通过单 `*/5 * * * *` Cron 触发器配合任务级租约与错误隔离维持 ASR 5 分钟信用对账频率。
- 彻底移除旧单体 `apps/nexus` 与根目录旧 `wrangler.toml` 并优化控制台 SPA 资源直取（`#2457`）：清理约 33.2 万行遗留代码与 386 个旧锁文件依赖（消除传递安全弃用包 `glob@11.1.0`），迁移可用 Intelligence 单元测试至 `apps/nexus-api` 及插件 SDK 示例至 `apps/tuff-web/examples/`，并将控制台 SPA 壳抓取路径规范化为 `/_console` 以消除内部 `307` 重定向跳。

## 变更内容

- Cloudflare 生产拓扑收敛与单 Cron 任务治理（`#2456`）：
  - 在 `apps/nexus-api` 落地统一静态资产合包脚本 `stage-unified-cf-assets.mjs` 与 Console SPA 中间件 `console-spa.ts`，由 `tuff-nexus-api` 统一承载 `tuff.tagzxia.com/*`（官网静态资产与 `/tuffex* → https://tuffex.tagzxia.com/*` 301 重定向由 Edge 直出，`/api/*` 与控制台路由走 `run_worker_first`）。
  - 将 4 项后台定时任务（`maintenance:asr`、`exchange:refresh`、`maintenance:retention`、`maintenance:privacy-deletions`）收敛至单个 `*/5 * * * *` Cloudflare Cron Trigger，满足 Free 账号 5 个 Cron 上限的同时保留 ASR 5 分钟回收频率，并为各任务补齐租约限频与独立 `try/catch` 错误隔离。
  - 将 `apps/tuffex-docs` 收敛为 `tuffex-docs` 单目标根路径纯 SSG 构建，为 `/search-index.*.json` 与 `/llms.txt` 输出 `Access-Control-Allow-Origin: *`，并修复根路径模式下 TDS Inspector 组件链接前缀。
- 旧单体 `apps/nexus` 下线、工作区瘦身与 Console 路径规范化（`#2457`）：
  - 物理删除 `apps/nexus/`、根目录旧 `wrangler.toml`、`patches/nitro-cloudflare-dev@0.2.2.patch`、`scripts/patch-nuxt-content-serialize.mjs` 与 `scripts/nexus-dev-supervisor.mjs`，从 `pnpm-workspace.yaml` 与 `pnpm-lock.yaml` 移除 386 个遗留依赖及 `better-sqlite3`、`unrs-resolver` 两项不再使用的 `allowBuilds` 条目。
  - 迁移 `asrTranscriptionService.test.ts`、`sceneOrchestrator.billing.test.ts`、`tuffIntelligenceProviderAdapters.test.ts` 至 `apps/nexus-api/server/utils/` 并更新 `intelligence.yml` 门禁路径；迁移插件 SDK 示例至 `apps/tuff-web/examples/` 并同步更新文档索引与 TuffEx 包体积审计目录。
  - 将 `apps/nexus-api/server/utils/consoleSpa.ts` 的 `CONSOLE_SPA_SHELL_ASSET_PATH` 由 `/_console/index.html` 改为规范路径 `/_console`，在 `html_handling: "drop-trailing-slash"` 配置下直取 SPA 壳，省去内部 `307` 跳转。
- Beta 通道同步基线（`#2451`、`#2452`、`#2453`、`#2454`、`#2455`）：
  - 同步 `v2.4.16` 全部正式版变更至 `stage` 分支，便于测试通道用户从 `v2.4.16-beta.4` 无缝升级并验证新信任根及后续功能迭代。
