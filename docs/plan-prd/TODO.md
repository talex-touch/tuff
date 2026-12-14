# Tuff 当前执行顺序

> Authority: this document is the sole global execution-order source. Confirm scope and acceptance with the user, then establish current status, blockers and handoff with the current owner using existing PRDs, engineering specifications and observed runtime evidence. Work planned before the 2026-10-03 cutover remains frozen in the [pre-cutover backlog](../engineering/workflow/backlog.md). `docs/comet/` preserves read-only pre-exit records and is not a source of live status or an execution entrypoint.

## Current order

1. **Close verified release and runtime blockers.** The OTA, macOS `arm64` release-evidence, and application-icon acceptance work is frozen in the [pre-cutover backlog](../engineering/workflow/backlog.md); resume each one after confirming scope and acceptance with the user and handoff with the current owner, using its frozen record, PRD and evidence. The OTA parent was concurrently owned at cutover; this document does not restate its volatile child status. Note: as of 2026-12-03, **macOS Intel (`darwin/x64`) is retired / out of scope** (macOS Apple Silicon `arm64`-only policy; audit R2 closed as Won't Fix), and Wave 0/1 upgraded Electron directly to `^43.8.13` to patch `GHSA-jr5w-w6x2-84p9` and clear `.github/prod-audit-allowlist.json` (zero exemptions).
2. **Complete the search and cross-platform remediation.** The [living audit](../engineering/reports/search-crossplatform-audit.md) owns the backlog; Windows productionization and the [search-index split write-path migration](../engineering/workflow/backlog.md#07-28-migrate-search-index-split-write-paths) are frozen records. The default-on split topology passed the `2026-11-23` `v2.4.15-beta.13` packaged 62/62 isolated run and re-passed **62/62** on official signed/notarized `v2.4.15-beta.19` (`2026-12-07`, `19c6ab5ef`, post-`#2389`/`#2416`/`#2417`/`#2423`, rollback `file_extensions.insert=4`, see the [split acceptance record](../engineering/reports/search-index-split-write-acceptance.md)); PR `#2433` (`59e1db821`) landed the Rust search engine hotpath, multi-entry `tuff-helper` search daemon, and sub-100ms indexing pipeline, while dev-launch / non-macOS packaged re-runs, real-profile verification, and aux mirror retirement remain open (`=0` stays the emergency rollback). Windows Everything hosted CI passed 5 consecutive runs through `v2.4.15-beta.19` (run `47666822632`), and its redacted packaged CoreBox UI evidence (`normal` / `@file` / `ext:txt` / empty / degraded) is archived in [`windows-everything-acceptance-2026-12-06/`](../engineering/reports/windows-everything-acceptance-2026-12-06/README.md) with both strict `everything-corebox-ui-verify.ts` gates passing (`gate.passed=true`); per the `2026-12-15` priority decision, remaining Windows-specific desktop acceptance items (including `#308` manifest backfill and non-Everything Windows cases) are currently de-prioritized while keeping historical evidence intact.
3. **Continue remaining independently-owned work** in the order recorded here only after the preceding blocker lane is resolved; use user-agreed scope and acceptance, existing PRDs and engineering specifications, observed runtime evidence, and the current owner's handoff.

## Non-negotiable safety gates

- `TUFF_DB_SEARCH_SPLIT_ENABLED` defaults **on** since `cd39bdbf6` (2026-08-05). The 2d.3 write-path migration landed with it, so `database.db` and `search-index.db` each have exactly one writer connection and the half-migrated failure mode this gate used to guard against no longer exists. Setting it to `0` is the emergency revert to the shared-file topology, not the safe default.
- That flip was proved by three app runs, not by typecheck: schema parity plus a first-launch bootstrap reindex of 4678 items, a second boot that correctly skipped it, and a V2 run with zero `SQLITE_BUSY`, zero cross-home FK failures and zero retry exhaustion. Any future change to the split topology owes the same class of evidence.
- Historical reports prove only their recorded environment. Packaged and production claims require exact observed artifacts or deployed surfaces; they are never inferred from source state.

## Work-state rules

- Confirm live status with the current owner against the relevant existing PRD, engineering specification and observed evidence. Do not copy active counts, branch names, HEADs, dirty-worktree state, or implementation snapshots into this document.
- Independently verify the agreed acceptance before recording completion and handing off. Frozen pre-cutover records are never completed or archived by editing the backlog.
- Roadmaps, PRDs, engineering specifications, frozen task records, historical Comet records, and topical TODOs may describe local scope or immutable history but must not define another global priority order.

## Local and historical references

- Search/cross-platform audit: [living audit](../engineering/reports/search-crossplatform-audit.md)
- AI: [TODO-AI.md](./TODO-AI.md)
- R3: [TODO-R3.md](./TODO-R3.md)
- Nexus: [TODO-nexus.md](./TODO-nexus.md)
- Long-term debt: [docs/TODO-BACKLOG-LONG-TERM.md](./TODO-BACKLOG-LONG-TERM.md)
- Historical completion facts: [01-project/CHANGES.md](./01-project/CHANGES.md)
- 2026-08-31 maintenance audit: [actionable report](../engineering/reports/maintenance-audit-2026-08-31.md).
- 2026-09-01 maintenance audit: [actionable report](../engineering/reports/maintenance-audit-2026-09-01.md).
- 2026-09-02 maintenance audit: [actionable report](../engineering/reports/maintenance-audit-2026-09-02.md).
- 2026-08-30 maintenance audit: [actionable report](../engineering/reports/maintenance-audit-2026-08-30.md).
- 2026-09-03 maintenance audit: [actionable report](../engineering/reports/maintenance-audit-2026-09-03.md).

## Topical guardrails

- **R2 AI Stable** remains `historical 13/13 / current recapture open`. Per the `2026-12-15` decision on `#337`, the AI visible-experience gate continues tracking the rolling beta with `--requireCurrentVersion` against the current `apps/core-app/package.json` baseline; historical artifacts do not become current proof.
- **R9.2 ContextHygiene** retains completed P0/P1, isolated packaged-entrypoint evidence, P2 workspace/project scope isolation (`0058_intelligence_memory_scope_ref`, PR `#2389`), and `2026-12-06` P2/P3 TTL/usage decay & tombstone-safe explicit/conflictKey supersession (`#2419`), while real-profile verification remains open.
- **R8-F CatalogService MVP** 的 domain-lexicon 产品触发仍暂停；已获执行授权的 `09-13-voice-provider-cloud-pack` 是独立 scoped extension，代码与本地验证（含 `catalog/` 与 `0026`/`0046` 数据库表结构）已合入主线（`ad49febb0`），仅剩生产签名配置与付费真机调用运维验收。AI/Assistant/OmniPanel polish、desktop fireworks 与 broad search-class refactors 继续按原顺序暂停。
- **macOS Apple Silicon (`arm64`) 唯一支持策略（2026-12-03）**：macOS Intel（`darwin/x64`）支持已正式退役（活审计 R2 以 Won't Fix 关闭），不再维护 `darwin/x64` 构建、签名公证、Universal lipo 或物理 Intel Mac 验收；Windows 与 Linux 支持保持不变。
- **Electron `^43.8.13` 零豁免升级**：Wave 0/1 已不再续期 `.github/prod-audit-allowlist.json` 中 `electron@41.10.7`（`GHSA-jr5w-w6x2-84p9`，`#328`）豁免，直接升级至 Electron `^43.8.13` 并清空 allowlist（`check-prod-audit.mjs` 零 Critical/High 豁免通过）。
- **Nexus Razor 生产状态（2026-12-15 更新）**：PR `#2456`（`d24f05033`）已将 Cloudflare Workers 从 6 个整合为 2 个（`tuff-nexus-api` 承接 `tuff.tagzxia.com/*` API + 合并静态资产与单条 `*/5 * * * *` Cron 触发器，内部按租约门控分发 5m ASR / 8h 汇率 / 6h 留存 / 24h 隐私删除共 4 项任务；`tuffex-docs` 承接独立组件文档站 `tuffex.tagzxia.com`）；PR `#2457`（`faf2980f1`）物理删除了旧 `apps/nexus` 单体与根 `wrangler.toml` 并由 `tuff-nexus-api` 直接拉取 `/_console`；PR `#2460`（`646cce608`）恢复并端到端加固了 19 条 CoreApp/CloudSync 路由（`apps/nexus-api` 现役路由 `176 -> 195` 条）；`tuff-nexus-api` 原 4 项可选生产密钥（`RESEND_API_KEY`、`EXCHANGE_RATE_API_KEY`、`RELEASE_DOWNLOAD_SIGNING_SECRET`、`MAINTENANCE_SECRET`）已全部配齐（生产密钥共 15 项）；**Nexus 多渠道支付已于 `2026-12-15` 正式退役/放弃**（线上保持激活码 + 内部 AI 积分账本，见 [`Pricing-SoT-2026-06-18.md`](./04-implementation/Pricing-SoT-2026-06-18.md) §4 与 [`TODO-nexus.md`](./TODO-nexus.md)）。
- **macOS 原生能力渠道化**先进入 AI topical backlog，不抢占当前 release/search blocker：评估机器本地能力的运行时发现、自动注入与平台降级，详细范围见 [`TODO-AI.md`](./TODO-AI.md#macos-原生能力渠道化候选)。

## Search index storage follow-ups

- [x] **文件正文只存一份（方案 C，已于 2026-12-06 随 PR `#2416` 合入 `origin/master`；存量多 GB 库 `VACUUM` 物理缩容与真实 profile 验收仍独立追踪）。** 2026-10-31 在一份 6.4 GB 的克隆索引库上用 `dbstat` 量到：同一份提取正文被存了三处——`files.content`（原文）、FTS `search_index` 的 `content` 列（自写入的 `toLowerCase()` 副本）以及它的 B-tree/docsize 页，加起来占库的一半以上。现已在不改动 SQLite DDL 的前提下同步闭合三项前置条件：
  - 将 SHA-256 `content_hash` 写入 `file_extensions`（与 FTS5 `content_chunks` 同处 `BEGIN IMMEDIATE` 事务），新写入将 `files.content` 置 `NULL` 并统一下沉至 `search_index` FTS5；
  - `embedding-service` 改为按 `content_hash` + `embedding_status = 'pending'` 栅栏识别已提取文件，`search-index-service` 与 `file.search` 优先从 `search_index` FTS5 回读片段并保留旧行平滑兼容；
  - 新增 `FileProviderSingleCopyContentCleanupService` 在启动期空闲窗口按 200 行分页迁移存量 `files.content`（写入 `content_hash` 且以 `search_index_meta.fts_rowid IS NOT NULL` 兜底确认 FTS 存在后再清 `files.content`）。120 份 5–30 KB 文件真实 libSQL 实测将数据库体积从 `5,320,704 B` 降至 `3,432,448 B`（**-35.49%**，0 个 freelist 页、0 个非空 `files.content`、0 FTS/snippet 偏移）；
  - 此前已落地超过 50,000 字符跳过（`FILE_CONTENT_MAX_CHARS`，见 [search-hotpath-contracts](../engineering/specs/main-process/search-hotpath-contracts.md)）、float32 BLOB（`d4bd5f915`）、`0055_search_keyword_postings.sql`（A10 整数 `doc_id`，−81.8%）、`PRAGMA auto_vacuum = INCREMENTAL`、`FILE-AND-APP-INDEX-ROADMAP` `A14`/`A15`/`A16` 与 `SearchIndexWriter` `.corrupt*` 恢复快照仅保留最新 1 组（A8，`#2416`）。`content_chunks` 仍保留用于语义定位。

## Version-planned work

- [ ] **2.5.1：文件搜索与文件动作融合。** 主要功能已随 `2.4.15-beta.x` ~ `2.4.17-beta.2` 迭代合入主线：P0 正文语义穿透已落地（目录结果与 `.app` 去重、⌘K 打开方式与 7 组文件动作、应用版本与真实创建时间摘要、权限/删除错误反馈）；B9 文件名错字 n-gram；PDF/code 分段、页码/行号片段和受控 EmbeddingGemma 2 本地 runtime contract 已接入；P1 原生 Scanner 对比已在 20,000 文件下实测完成（19ms vs 285ms，7.5MB vs 114MB，支持取消），PR `#2433`（`59e1db821`）进一步落地 Rust 搜索引擎热路径、多入口 `tuff-helper` 搜索守护进程与 sub-100ms 索引管线；P3 文件移动/复制/废纸篓已落地，支持单文件原子硬链接防同名覆盖与跨卷身份复核（46 项单测通过）；P4 显式源码正文检索 `file.search` 工具已落地（5 项单测通过）；Windows Everything 托管 CI 门禁已通过至 `v2.4.15-beta.19`（run `47666822632`），其脱敏打包 CoreBox UI 证据（SDK + unavailable 降级）已归档至 [`windows-everything-acceptance-2026-12-06/`](../engineering/reports/windows-everything-acceptance-2026-12-06/README.md) 并双项通过 `everything-corebox-ui-verify.ts` 严格校验。仍待实施的是签名 helper 的 packaged release 验收、`D1`/`C1-C2` 后续评估，以及（现按 `2026-12-15` 决策暂降优先级的）`#308` Windows acceptance manifest 回填与非 Everything 桌面用例；模型与运行边界见 [调研报告](../engineering/reports/file-search-integration-2.5.1-2026-10-11.md)。本条不改变前述全局执行顺序。
- [ ] **2.5.2：现代浏览器工作区（Beta / 实验室特性）。** 走路线 1（`WebContentsView` + Vue 3 自研现代外壳 + 核心能力原生内置），规避通用 Chrome 扩展与 DRM 授权包袱；实际默认开关自 `73e6a1b8c` 起已切换为默认开启（`packages/utils/common/storage/entity/app-settings.ts` 中 `betaFeatures.browserWorkspace: true` 且启动迁移自动开启，PR `#2317` 已同步整合顶栏舞台操作，[2.5.2 浏览器工作区规划](./03-features/browser-workspace-2.5.2-plan-prd.md) 已同步更新为默认开启）。Phase 1 与 Phase 2 主体（Space 隔离标签 `#2366`、LRU 挂起、核心快捷键 `#2334` 与选区 AI 右键菜单 `context-menu.ts`）已入主线；按 `2026-12-15` 决策，**Phase 3（`adblock-rust`、智能暗色模式）已恢复推进**，连同打包 Electron 实机生命周期/视口/右键菜单验收一并开放；本条不改变前述全局执行顺序。

## Release follow-ups

- [x] **v2.4.15-beta.9 发布说明默认开关勘误已闭环（历史 tag 保留只读原文，已在 v2.4.15-beta.15/beta.16 发布说明明示）**：`notes/update_2.4.15-beta.9.{zh,en}.md` 的 Known Limitations 保持只读历史原文（“浏览器工作区默认关闭 / off by default”），代码自 `73e6a1b8c` 起默认开启（含一次性迁移）；`notes/update_2.4.15-beta.15.{zh,en}.md` 已明示默认开启勘误，且 `v2.4.15-beta.15`（`a6c086289`）与 `v2.4.15-beta.16`（`6845e0d88`）均已打标发布（若需校验 Nexus 线上 `beta.15` API 回读可按运维例行抽查）。

- [x] **v2.4.14 发布说明两处勘误已全部闭环（仓库、GitHub 与 Nexus 同步完成）。** `notes/update_2.4.14.zh.md`、`notes/update_2.4.14.en.md` 和 GitHub Release 正文已于 2026-10-11（`64eb69853`）改正，`.github/workflows/sync-nexus-release-notes.yml`（PR #2213 / #2214）已合入主线；2026-11-22 已执行 `sync-nexus-release-notes.yml`（run `45011852117`）完成 `v2.4.14` 双语 `notes` / `notesHtml` 回写，并通过 `tuff.tagzxia.com` 线上 API 回读验证一致。
  - 「尚未形成习惯时显示学习提示」不成立：`b8f2a2477`（10-03）先把学习提示换成空位占位网格，`0f6c75773`（10-07）又移除了习惯区的整个空态，tag 里已没有这段界面。已改为「尚未形成习惯时不填充虚构常用项目」。
  - 「支持从目录和网址直达常用操作」只对一半：目录成立，`system-actions-provider.ts` 给已存在的目录提供终端和文件管理器动作（`162809001`）；内核只把 `file://`、`tfile://` 解析成路径，普通网址直开由随应用内置的官方插件「浏览器打开」（`touch-browser-open`）提供。已改为「支持从目录直达常用操作，网址经内置 Browser 入口直开」。
- [x] **PR #2120（全量琉光材质与概念文档对齐）已合入主线。** 旁路 10+ 项修复与全量琉光材质已通过 `154c61b48` / `20860d02b` 合入 `master`，TuffEx 已推进至 `0.9.4`。后续两条长尾子项拆分收口：183.9 KiB 图标 safelist 剥离与按需 `classGlyph` 渲染已完成，core-app 历史对话框统一收敛在独立重构中推进，见 [TODO 长期债务池](./TODO-BACKLOG-LONG-TERM.md#a-架构与质量债务)。

