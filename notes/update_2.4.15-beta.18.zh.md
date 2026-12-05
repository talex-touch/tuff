# Tuff v2.4.15-beta.18 更新说明

## 摘要

- 搜索存储单份化减容（方案 C）与损坏快照封顶（`#2416`）：正文内容改由 `search_index` FTS5 统一下沉与回读（`file_extensions['content_hash']` SHA-256 栅栏 + `files.content = NULL` + 启动期增量清理迁移），在 120 份 5–30 KB 真实 libSQL 基准中将库体积压低 35.49%（`5,320,704 B -> 3,432,448 B`，零空洞页、零正文丢失），并限制 `.corrupt*` 恢复快照仅保留最新 1 组（A8）。
- 主进程架构减债与运行时契约加固（`#2417`）：新增类型化三态平台适配器 `withOSAdapterResult` 并在 `PlatformPermissionService` 与 `AppIndexEvidenceService` 率先落地，将 `ISearchProvider` 生命周期与 `SearchProviderRegistry` 显式状态机推进至可重试异步模型，按 SRP 拆出 4 个独立服务并收紧 `.github/module-size-ratchet.json`（`app-provider.ts`、`plugin-module.ts`、`plugin.ts` 净减 1,223 行），同时落地 libSQL Client / Session 归属注册表（`LibsqlClientRegistry`）。
- macOS 原生窗口聚焦、OCR 翻译降级链与 AI 可观测性深化（`#2419`）：实现基于稳定窗口标识（fail-closed 无位次替补）的 macOS Accessibility 单窗枚举/聚焦与系统设置授权引导，`touch-window-manager` 明确展示辅助功能授权态；打通 `OCR -> translate` 显式降级链（`ocr-text-fallback`）、MCP 断连失败端到端 UI 呈现（`#971`）、ContextHygiene P2/P3 记忆衰减/冲突替换，以及工具重试可观测性（`#970`）与 AI Wave B 回归校验。
- 依赖安全清零与工程卫生收口（`#2418`）：`pnpm audit --prod` 生产漏洞清零（`5 -> 0`，无 Critical/High/Moderate/Low 告警且零豁免），修复 3 套已漂移打包/可见界面探针（`#1775`），加固 `node-pty` `spawn-helper` 权限修复逻辑（`#1843`），对齐 `core-app` 零告警 ESLint 口径，并在 TuffEx 编辑器补齐 KaTeX `0.18` `.katex-base` 样式兼容回退。

## 变更内容

- 搜索引擎存储减容（`#2416`）：
  - 新索引提交与既有嵌入流程改用 `file_extensions` 中的 `content_hash`（SHA-256）与 `search_index` FTS5 单份正文，不再向 `files.content` 重复写入正文，同时兼容历史行平滑回读。
  - 新增 `FileProviderSingleCopyContentCleanupService`，在启动后空闲窗口按 200 行分页将历史 `files.content` 经 FTS5 存在校验与 `content_hash` 写入后迁移清空，避免一次性重建锁死启动链路。
  - 为 `SearchIndexWriter` 损坏恢复快照增加有界清理，仅保留最新 1 组 `.corrupt*` 及 sidecar 文件。
- 主进程架构拆解与 SQLite 客户端治理（`#2417`）：
  - 在 `packages/utils` 新增 `withOSAdapterResult`（`supported` / `degraded` / `unsupported` 与 `reasonCode`/`recovery`），消除 `PlatformPermissionService` 中的分散平台判断并同步 `platform-branch-inventory.md`。
  - 升级 `SearchProviderRegistry` 与 `ISearchProvider`（`onActivate` / `onDeactivate` 与 `registered` / `loading` / `ready` / `degraded` / `stopped` / `destroyed` 状态及启动退避重试）。
  - 从 `app-provider.ts`、`plugin-module.ts`、`plugin.ts` 抽离 `AppIndexEvidenceService`、`AppResolutionRetryService`、`PluginHostSupportService` 与 `PluginStorageFileService`，并新增 `LibsqlClientRegistry` 收敛主库/辅库/检索库会话追踪。
- macOS 原生窗口、OCR 翻译链与 AI 交互深化（`#2419`）：
  - 在 `plugin-window-manager-capabilities.ts` 实现 macOS AX 单窗列举与 `AXRaise` 聚焦及 fail-closed `permission-required` 结构化引导，并在 `packages/utils/plugin/blocked-reasons.ts` 注册规范化的 `PERMISSION_REQUIRED` 阻断原因供 `touch-window-manager` 展示授权入口。
  - 落地 `ocr-translate-fallback.ts`（显式 `ocr-text-fallback` 标记、启用绑定感知、`allowConfiguredFallback: false` 全分支拦截与通道隔离统计），避免本地能力受限时越权回云或误报布局保真。
  - 打通 `ToolRegistry` -> `PiAgentRuntimeHost` -> `HomeMessageRow.vue` / `HomePreviewActivity.vue` MCP 断连原因提示，补齐 `ContextHygiene` P2/P3 TTL/使用率衰减与显式/冲突键取代契约，以及 `#970` 工具重试记录与 AI Wave B（SSE/鉴权/渠道矩阵）回归保护。
- 安全审计清零、打包内存优化与工程质量门禁（`#2418`）：
  - 升级/收口 `glob@^14.0.6`、`readdir-glob@^4.0.0`、`katex@0.18.10`、`mermaid@^12.4.1` 与 `@sentry/nuxt@10.65.0`，使 `pnpm audit --prod` 与 `.github/prod-audit-allowlist.json` 双清零。
  - 将 `build-target.js` 及 `build-and-release.yml` 默认 Node 构建堆上限由 `6144 MB` 上调至 `8192 MB` 消除打包 Chunk OOM，加固 `ensure-node-pty-helper.cjs` 权限修复（含 `0o777 -> 0o755` 规范化），并收紧 `apps/core-app/eslint.config.mjs` 实现全量 `--max-warnings=0` 通过。
