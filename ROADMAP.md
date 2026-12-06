# Tuff 项目综合路线图

> 更新时间：2026-12-06（基线校准记录见冻结任务 [`07-30-docs-roadmap-consolidation-cleanup`](docs/engineering/workflow/backlog.md#07-30-docs-roadmap-consolidation-cleanup)；全新长期架构基线见 [`roadmap-brand-new.md`](roadmap-brand-new.md)）
> 2026-10-03：工作流切换为 Comet Native，原「活跃任务」表改为冻结记录，只读保留。
> 定位：项目全貌一览。执行顺序见 [`docs/plan-prd/TODO.md`](docs/plan-prd/TODO.md)；当前工作以用户确认的范围与验收、现有 PRD、工程规格、真实运行证据和当前负责人交接为准；切换前的任务已冻结，见 [`docs/engineering/workflow/backlog.md`](docs/engineering/workflow/backlog.md)。`docs/comet/` 只读保留退出前记录，不作为实时状态。本文不复制易漂移细节，只保留稳定入口与高层状态。

## 🎯 当前版本：v2.4.15-beta.18

| 维度 | 状态 |
|------|------|
| CoreApp 版本 | `2.4.15-beta.18`（tag `7bc7cae8c`，含 CoreBox 声明式 UI `#2411`、Wave 0/1 安全/Electron/arm64 加固、Plan C 单副本存储 `#2416`、平台适配器三态契约 `#2417` 与探针/依赖治理 `#2418`） |
| Node.js | `>=26.0.0`（`.node-version` / 根 `package.json`） |
| pnpm | `11.24.0`（根 `package.json` `packageManager`） |
| Electron | `^43.8.13`（已从 `^41.10.6` 直接升级以修复 `GHSA-jr5w-w6x2-84p9` 并清空 `.github/prod-audit-allowlist.json`，实现零豁免） |
| 平台支持策略 | **macOS 仅支持 Apple Silicon（`arm64`）**（`2026-12-03` 起正式退役 macOS Intel `darwin/x64`；Windows 与 Linux 支持保持不变） |
| TuffEx | `0.9.15` + `tuffex-core` / `tuffex-react` / `tuffex-wc` `0.3.2`（207/207 跨框架模块齐平，`#2347`/`#2384`/`#2404`/`#2407`/`#2410`/`#2412`；独立 SSG 文档站 `apps/tuffex-docs` `#2345`；纯 OIDC 受信发包 `#2388`） |
| 当前执行窗口 | Wave 0/1 安全/Electron `^43.8.13`/macOS `arm64`-only 加固 + 两周稳定化与 3.0 内核/能耗演进（详见 [`docs/plan-prd/TODO.md`](docs/plan-prd/TODO.md) 与 [`3.0-runtime-and-energy-decision-2026-10-21.md`](docs/engineering/reports/3.0-runtime-and-energy-decision-2026-10-21.md)） |

---

## 📋 产品路线图（R0–R9）

历史 R0–R9 实施路线在 [`docs/plan-prd/04-implementation/Roadmap-vNext-2026-06-18.md`](docs/plan-prd/04-implementation/Roadmap-vNext-2026-06-18.md)；全新长期阶段门禁（G0–G7）见 [`roadmap-brand-new.md`](roadmap-brand-new.md)。

| 阶段 | 主线 | 状态 |
|------|------|------|
| **R0** | 稳定化与口径清理 | ✅ Usage 单写、Nexus sync 原子批、Trellis 任务收敛、文档质量 CI 门禁均已完成 |
| **R1** | Release Integrity | 🔄 beta.19 strict Gate E 通过；macOS 自 `2026-12-03` 起收口为 **Apple Silicon（`arm64`）唯一架构**（退役 Intel `darwin/x64`，关闭活审计 R2）；`chokidar-fsevents` asar 校验（`#2325`）、Rust 工具链锁版与 `Protocol` 必检门禁（`#2321`）、Electron `^43.8.13` 零豁免升级及 `tuff_native_file_index.node` 发布打包补齐（Wave 0/1）已落地；stable 独立复核 + OTA lifecycle 真机验收开放 |
| **R2** | AI 2.5.0 Stable | 🔄 historical 13/13 surfaces passed；Herdr Space / 统一 ACP 多 CLI 宿主 / Pi 轮中 steering / Working 轨迹面板（`#2254`/`#2282`–`#2314`/`#2374`）与 Wave 2（Secret Vault Broker Phase 1、A2A Host、5-Launcher Import、Memory P2 `0058`，`#2377`/`#2389`）已合入；`--requireCurrentVersion` 重采与打包交互验收开放 |
| **R3** | Search / Indexing Runtime | 🔄 ~74% 完成；split 打包 62/62 实跑（`v2.4.15-beta.13`，`#2273`/`#2278`）、A10/A14–A16/A18 减容与 8 GiB 上限、Windows Everything CI `26/26`（`#2319`，run `45913177460`）、100k libSQL 分页对账基准（`#2333`）及 R9 `AppProvider` 类型化持久化收敛（`AppIndexPersistenceService` + `db/utils.ts` 回滚调度，`#2389`，密封 libSQL 6/6）已落地；dev-launch/新包 split 复跑、真实 profile SQLite/FTS 与 `scan_progress` 迁移证据、Windows strict acceptance manifest 回填（`#308`）开放 |
| **R4** | QuickOps 产品化 | 🔄 OmniPanel 基础能力与功能门控已合入，番茄钟已由官方插件 `plugins/touch-pomodoro-zen`（v1.1.0，`#2287`/`#2411`）交付；清洁屏幕 / app quit cleanup 开放 |
| **R5** | Plugin Trust Boundary | 🔄 权限 surface fail-closed、Widget 沙箱、零执行 npm 插件生态（`#2287`）、强制渲染层 CSP（`#2320`）、7-PR 全仓安全加固波（`#2355`–`#2361`）、Store 重构与 SDK `261130` 解包（`#2370`/`#2373`）、CoreBox 声明式 UI / Preferences IR 与 11 插件升级（`#2411`）及 Wave 0/1 插件 VM/Widget/ToolGateway 深度加固已落地；secret cleanup UX 与第三方 `.tpex` 全生命周期闭环开放 |
| **R6** | UI / TuffEx | 🔄 TuffEx `0.9.15` + `tuffex-core`/`react`/`wc` `0.3.2`（207/207 跨框架齐平，`#2347`/`#2384`/`#2404`/`#2407`/`#2410`/`#2412`）、独立 SSG 文档站 `apps/tuffex-docs`（`#2345`）、TDS M0–M3 & CI 令牌门禁（`#2316`/`#2324`）、CoreBox M3 底部栏（`#2372`）与 `intelligence-uikit` UX 工作流（`#2400`）已入 `origin/master`；visual smoke 恢复与实机交互验收开放 |
| **R7** | Nexus Governance | 🔄 Admin Console 13/13（`#2334`）、Nuxt 4.5.2（`#2321`）、文档全量 SSG 与 Worker 预算门禁（`#2230`/`#2255`/`#2265`/`#2274`）、`#1788` 数据原子幂等（`#2332`）、i18n CJK 回退清零（`#2389`）及 Razor 三 Worker 生产割接（`tuff-nexus-api` 176/176 现役路由、`tuff-nexus-console`、`tuff-web`，`#2362`/`#2369`/`#2371`/`#2413`/`#2414`，2026-12-06 已承接 `https://tuff.tagzxia.com` 生产流量并完成线上实测）均已落地；余 `tuff-nexus-api` 可选密钥按需补配、`#1788` Preview/生产 soak、`--require-deployed-preview` 重采与多渠道支付商业决策开放 |
| **R8** | i18n / Domain Lexicon / Catalog 2.6.0 | ⏸️ domain-lexicon 产品触发暂停；`09-13-voice-provider-cloud-pack` scoped extension 已合入主线（`ad49febb0`），生产签名配置与付费调用验收开放 |
| **R9** | AI 2.5.x 后续 | ⏸️ 暂停；`LocalKnowledgeEngine` 本地嵌入混合检索（`#2377`）与 ContextHygiene Memory P2 作用域隔离（`0058`，`#2389`）已落地；知识检索打包 helper / 本地 GGUF（2.5.5） / ASR（2.5.8） / Memory P3 保留路线 |

---

## 🔥 当前两周执行优先级

来源：[`docs/plan-prd/TODO.md`](docs/plan-prd/TODO.md)

1. **关闭已验证的 release 和 runtime blocker** — Wave 0/1 安全/Electron `^43.8.13`（零豁免）/macOS `arm64`-only 收敛、OTA、macOS `arm64` release-evidence、application-icon acceptance
2. **完成搜索和跨平台修复** — Windows Everything acceptance manifest 回填（hosted CI 已于 PR `#2319` / run `45913177460` 26/26 通过）、search-index split 后续验收与真实 profile 迁移证据（flag 自 `cd39bdbf6` / 2026-08-05 起默认 **on**，`v2.4.15-beta.13` 打包 62/62 通过，`AppProvider` R9 持久化已于 `#2389` 收敛至 `AppIndexPersistenceService`）
3. **继续其余独立工作** — 3.0 内核进程化/空闲预算/渲染能耗打包复测、`tuff-nexus-api` 可选密钥与 `#1788` soak 收口，以及冻结任务先与用户重新确认范围和验收，再核对现有 PRD、工程规格与真实运行证据，并与当前负责人确认交接

### 安全门禁（不可绕过）

- `TUFF_DB_SEARCH_SPLIT_ENABLED` 自 `cd39bdbf6`（2026-08-05）起默认 **on**，2d.3 write-path 迁移与之同批落地；`TUFF_DB_SEARCH_SPLIT_ENABLED=0` 是回退到共享文件拓扑的应急开关，不是安全默认值
- 不把 local mock/dry-run/preflight/focused test 写成生产完成
- SQLite 是本地 SoT；JSON 只允许作为密文同步载荷

---

## 🧊 迁移前冻结任务（部分，本表 16 个）

2026-10-03 起项目工作流切换为 Comet Native。下表保留切换前活跃任务里的产品线索，**均已冻结，不是进行中的工作**：`冻结时状态` 是切换那一刻 `task.json` 的原值，备注是此前的产品状态摘要，二者之后都不再更新。恢复其中任何一项，先读冻结记录与交接证据，与用户重新确认范围和验收，再核对现有 PRD、工程规格与真实运行证据，并与当前负责人确认交接。父子任务缩进展示。

> **这张表不是全集。** 冻结任务共 170 项（`in_progress` 99、`planning` 71），本表收录 16 项；每项的 owner、下一步、blocker 与证据见 [`docs/engineering/workflow/backlog.md`](docs/engineering/workflow/backlog.md)，全部旧任务（含已归档）的身份见 [`retired-task-index.json`](docs/engineering/workflow/retired-task-index.json)。已完成并归档的任务不列在这里。

| 任务 | 优先级 | 冻结时状态 · 备注 |
|------|--------|------|
| [audit-search-system-architecture](docs/engineering/workflow/backlog.md#07-09-audit-search-system-architecture) | **P0** | 🧊 `planning` · [3/7]：搜索架构审计与整改父任务 |
| └ [unify-search-provider-lifecycle](docs/engineering/workflow/backlog.md#07-09-unify-search-provider-lifecycle) | P2 | 🧊 `planning` |
| [optimize-core-utility-plugins](docs/engineering/workflow/backlog.md#07-27-optimize-core-utility-plugins) | P1 | 🧊 `planning` · [0/3] |
| ├ [optimize-intelligence-plugin](docs/engineering/workflow/backlog.md#07-27-optimize-intelligence-plugin) | P1 | 🧊 `planning` |
| └ [optimize-translation-plugin](docs/engineering/workflow/backlog.md#07-27-optimize-translation-plugin) | P1 | 🧊 `planning` |
| [search-crossplatform-audit](docs/engineering/workflow/backlog.md#07-13-search-crossplatform-audit) | P2 | 🧊 `planning` · 审计父任务 [1/3]；活审计见 [search-crossplatform-audit.md](docs/engineering/reports/search-crossplatform-audit.md) |
| ├ [windows-everything-productionization](docs/engineering/workflow/backlog.md#07-17-windows-everything-productionization) | P1 | 🧊 `in_progress` · backend gate passed，packaged UI manifest 开放 |
| └ [migrate-search-index-split-write-paths](docs/engineering/workflow/backlog.md#07-28-migrate-search-index-split-write-paths) | P1 | 🧊 `planning` · flag 默认 on（`cd39bdbf6`），剩余 writer 归属待收口 |
| [unify-ota-update-flow](docs/engineering/workflow/backlog.md#07-17-unify-ota-update-flow) | P2 | 🧊 `planning` · OTA lifecycle 落地 [4/6]；host acceptance 开放 |
| ├ [ota-one-click-background-update](docs/engineering/workflow/backlog.md#07-22-ota-one-click-background-update) | P2 | 🧊 `in_progress` |
| └ [bilingual-whats-changed](docs/engineering/workflow/backlog.md#07-27-bilingual-whats-changed) | P2 | 🧊 `in_progress` |
| [harden-app-icon-self-healing](docs/engineering/workflow/backlog.md#07-24-harden-app-icon-self-healing) | P2 | 🧊 `in_progress` · real-profile evidence ready；N+1 release 开放 |
| [install-launch-v2-4-13-beta-23](docs/engineering/workflow/backlog.md#07-26-install-launch-v2-4-13-beta-23) | P2 | 🧊 `in_progress` · 本地安装记录，原未纳入版本控制；状态存疑，见冻结记录 |
| [fix-plugin-folder-button](docs/engineering/workflow/backlog.md#07-27-fix-plugin-folder-button) | P2 | 🧊 `in_progress` |
| [docs-roadmap-consolidation-cleanup](docs/engineering/workflow/backlog.md#07-30-docs-roadmap-consolidation-cleanup) | P2 | 🧊 `planning` · 2026-07-31 本路线图的校准任务 |
| [expose-plugin-search-sdk](docs/engineering/workflow/backlog.md#07-27-expose-plugin-search-sdk) | P3 | 🧊 `planning` |

完整冻结清单 → [`docs/engineering/workflow/backlog.md`](docs/engineering/workflow/backlog.md)

---

## 🏗️ 架构概览

```text
talex-touch/
├── apps/
│   ├── core-app/              # Electron 主产品（Main + Renderer + Utility Kernel；macOS 仅 arm64）
│   ├── nexus/                 # 历史 Nuxt 4 全量站（Razor 三 Worker 生产割接后保留回滚参考）
│   ├── nexus-api/             # 独立 Nitro / H3 Cloudflare Workers API 后端（#2362）
│   ├── tuff-web/              # 独立 Nuxt 4 Pure SSG 公开站与文档（#2362）
│   ├── nexus-console/         # 独立 Vite + Vue 3 SPA 认证/控制台/管理后台（#2362）
│   ├── tuffex-docs/           # 独立 TuffEx 组件文档站 Nuxt SSG /tuffex/*（#2345）
│   ├── tuff-analyse/          # 内部分析面板
│   ├── reverse-proxy-design/  # 反代设计发布
│   ├── browser-connector/     # 浏览器扩展连接器（未纳入 workspace）
│   └── screenshot-acceptance/ # 截图验收工具
├── packages/
│   ├── tuffex/                # Vue 3 组件库（0.9.15）
│   ├── tuffex-core/           # 跨框架组件核心（0.3.2，207/207 齐平）
│   ├── tuffex-react/          # React 组件绑定（0.3.2，207/207 齐平）
│   ├── tuffex-wc/             # Web Components 绑定（0.3.2，207/207 齐平）
│   ├── tuff-business/         # 业务逻辑层
│   ├── tuff-intelligence/     # AI 能力与 ACP / A2A SDK（0.2.0）
│   ├── intelligence-uikit/    # AI UI 组件套件
│   ├── pi-desktop-reuse/      # Pi 桌面运行时复用层
│   ├── pi-extension-tuff/     # Pi Tuff 扩展桥接
│   ├── tuff-voice/            # 语音能力包（whisper-cpp / sherpa-onnx）
│   ├── tuff-cli/              # 唯一 CLI 工具（0.2.0，含 tuff vault / create / doctor）
│   ├── tuff-cli-core/         # CLI 核心（0.2.0）
│   ├── tuff-native/           # 原生模块（OCR / 截图 / 音频 / Everything / 翻译 / FileIndex）
│   ├── utils/                 # 共享工具、Typed Transport 与 Launcher Import（3.1.0）
│   ├── test/                  # 跨包集成测试套件
│   └── unplugin-export-plugin/# 构建插件（2.0.1）
├── plugins/                   # 官方与示例插件（41 个目录：39 活跃 + 2 legacy 占位）
└── scripts/                   # 构建/发布/门禁/验证脚本
```

### 技术栈

- **桌面**: Electron 43（`^43.8.13`，`prod-audit` 零豁免；macOS 仅 Apple Silicon `arm64`）+ Vue 3.5.42 + Vue Router 5.5 + Pinia 3.0 + WebContentsView（浏览器工作区）
- **Web**: Nuxt 4.5 + Nitro/H3 + Vite 7 + UnoCSS + Nuxt Content（全量 SSG 正文）
- **数据库**: Drizzle ORM + LibSQL（`@libsql/client@^0.18.0`，本地）+ Cloudflare D1（Nexus / nexus-api）
- **原生**: `@talex-touch/tuff-native`（Rust/ObjC/C++ N-API：OCR / 截图 / 音频 / Everything / 翻译 / FileIndex）
- **AI**: Pi Agent Core (`@earendil-works/pi-agent-core`) + ACP 多 CLI 宿主 + A2A Host + Secret Vault Broker + LangChain + OpenAI-compatible / Ollama
- **构建**: pnpm 11 workspace + Vite 7 + electron-builder 26
- **部署**: Cloudflare Pages + Workers（Nexus / Razor / tuffex-docs）/ Electron 签名公证与受控 OTA（CoreApp）

---

## 📊 已完成关键里程碑（近 30 天）

来源：[`docs/plan-prd/01-project/CHANGES.md`](docs/plan-prd/01-project/CHANGES.md)（完成事实唯一 SoT）

| 日期 | 里程碑 |
|------|--------|
| 12-03 | 确立 **macOS 仅 Apple Silicon（`arm64`）** 平台策略（正式退役 Intel `darwin/x64`，关闭活审计 R2）；完成 Wave 0/1 安全/依赖加固波（Electron `^43.8.13` 升级并清空 `.github/prod-audit-allowlist.json` 豁免、清理 `darwin/x64` 构建矩阵并补齐 `tuff_native_file_index.node` 打包、CoreApp VM/Widget/ToolGateway 加固、Nexus-API 割接门禁硬化、CLI/TuffEx/CI 盲区修复与全仓文档/TODO 对齐） |
| 12-01 ~ 12-02 | 发布 `v2.4.15-beta.16`（tag `6845e0d88`，PR `#2390`）并再推进 19 笔提交：Wave 2 收敛（Secret Vault Broker Phase 1、A2A Host、5 款启动器导入、Memory P2 `0058`、`AppProvider` R9 `AppIndexPersistenceService` 收敛与 Nexus i18n CJK 回退清零，PR `#2377`/`#2389`）；CoreBox 声明式中间层 UI / Preferences IR 与 11 插件升级（`76a5ea328`..`4a172f20f`，PR `#2411`）；TuffEx 推进至 `0.9.15` 且 `tuffex-core`/`react`/`wc` 达 `0.3.2`（207/207 齐平，PR `#2384`/`#2387`/`#2404`/`#2407`/`#2410`/`#2412`）并切至纯 OIDC 受信发包（`#2388`）；`intelligence-uikit` UX 工作流同步（`#2400`）与 `cross-spawn@7.1.0` 等安全/依赖更新（`#2385`/`#2394`–`#2398`） |
| 11-28 ~ 11-30 | 全仓 7-PR 安全加固波（PR `#2355`–`#2361`）；Nexus Razor 拆包为 `nexus-api` / `tuff-web` / `nexus-console` 三个 Worker 及 AI 供应商抽屉与协议自适应探测（PR `#2362`/`#2369`/`#2371`）；主进程 8x8 下三角公理化矩阵解耦（PR `#2349`）；独立 TuffEx SSG 文档站 `apps/tuffex-docs`（PR `#2345`）；TDS CI 令牌门禁（PR `#2324`）；CoreBox M3 底部栏、Store 重构与 SDK `261130` 解包、Space 隔离浏览器标签与 Working 轨迹面板（PR `#2366`–`#2374`） |
| 11-27 | 准备 `v2.4.15-beta.15`：合入工作区画布编辑与棱镜揭示（PR `#2330`/`#2340`）、语音历史音频重试/TTL/分组/词库（PR `#2339`，`Refs #1880`）、`TxAvatarEditor`/CSS 选区高亮/`TxToolCallCard` 延迟展开与 `TxFlowchart`/`TxMatrixLoader`（PR `#2326`/`#2327`/`#2337`）、跨平台 R3 对账基准/Windows PowerShell 回退/Ubuntu 24.04 FUSE3 & AppArmor/原生截图与 OCR 打包保留（PR `#2333`）、`#1788` 数据原子幂等生命周期（PR `#2332`）、CI 关闭关键字与 Nexus/Dependabot 门禁加固（PR `#2331`/`#2336`）、Admin 重定向与 2.5.2 历史快捷键（PR `#2334`）、`tuff-cli 0.1.2`（PR `#2328`/`#2329`）及全部 9 个 Dependabot PR（`#2299`–`#2307`） |
| 11-26 | Windows Everything 托管门禁 `26/26` 全绿（PR `#2319`，run `45913177460`）；P0 `chokidar-fsevents` asar 回归修复（PR `#2325`）；TDS M0–M3 单源令牌与 L1 画布（PR `#2316`）；Nuxt 4.5.2 / Rust `1.100.0` / `Protocol` 必检门禁（PR `#2321`）；3.0 Phase 2 空闲预算协调器（PR `#2322`）；主进程响应头强制 CSP（PR `#2320`）；macOS 归档防覆盖与缓存对齐（PR `#2318`）；顶栏舞台操作整合（PR `#2317`） |
| 11-23 ~ 11-25 | TuffEx 多框架包与 Nexus 框架切换器（PR `#2315`）；Herdr Space / ACP 多 CLI 持久宿主 / 零执行 npm 插件生态（PR `#2282`–`#2314`）；`v2.4.15-beta.13` 打包实测（冷启动 `3,429 ms`、split `62/62`、macOS 截图真实捕获，PR `#2273`/`#2278`）；3.0 Phase 1 可选 `utilityProcess` 搜索内核与 Phase 3 渲染后台停帧（PR `#2279`–`#2281`） |
| 11-18 ~ 11-22 | Nexus 真 SSG 全量正文恢复、Worker 预算 CI 阻断与线上 `tuff.tagzxia.com` 8/8 路由采证（PR `#2230`/`#2255`/`#2265`/`#2274`）；`omp` ACP 接入（PR `#2254`）；CoreApp 对话框收敛至 TuffEx（PR `#2253`）；A14–A16/A6/B1/E2/E3/E5 搜索与索引可靠性修复（PR `#2247`–`#2250`/`#2267`/`#2268`） |
| 10-20 ~ 11-15 | 3.0 运行时与能耗决策定案；`search-index.db` 8 GiB / 2% 上限与容量模式淘汰（A18）、整数 `doc_id` 倒排（A10，−81.8%）、增量回收与读 worker 下沉；Nexus 发布说明自动同步（PR `#2213`/`#2214`）与 2.5.2 浏览器工作区 Phase 2 打磨 |

---

## 📖 文档导航

| 想了解… | 看这里 |
|---------|--------|
| 当前两周做什么 | [`docs/plan-prd/TODO.md`](docs/plan-prd/TODO.md) |
| 全新长期产品与架构路线（G0–G7） | [`roadmap-brand-new.md`](roadmap-brand-new.md) |
| 历史实施路线图（R0–R9） | [`docs/plan-prd/04-implementation/Roadmap-vNext-2026-06-18.md`](docs/plan-prd/04-implementation/Roadmap-vNext-2026-06-18.md) |
| 3.0 运行时选型与能耗路线 | [`docs/engineering/reports/3.0-runtime-and-energy-decision-2026-10-21.md`](docs/engineering/reports/3.0-runtime-and-energy-decision-2026-10-21.md) |
| 当前工作与交接 | 用户确认的范围与验收、现有 PRD、工程规格、真实运行证据和当前负责人交接；入口见 [`docs/engineering/README.md`](docs/engineering/README.md) |
| 冻结的迁移前任务 | [`docs/engineering/workflow/backlog.md`](docs/engineering/workflow/backlog.md) |
| 已完成事实 | [`docs/plan-prd/01-project/CHANGES.md`](docs/plan-prd/01-project/CHANGES.md) |
| AI 专题 | [`docs/plan-prd/TODO-AI.md`](docs/plan-prd/TODO-AI.md) |
| 搜索/索引专题 | [`docs/plan-prd/TODO-R3.md`](docs/plan-prd/TODO-R3.md) |
| Nexus 性能专题 | [`docs/plan-prd/TODO-nexus.md`](docs/plan-prd/TODO-nexus.md) |
| 长期债务 | [`docs/plan-prd/TODO-BACKLOG-LONG-TERM.md`](docs/plan-prd/TODO-BACKLOG-LONG-TERM.md) |
| 安全交接 | [`docs/engineering/security-hardening-handoff-2026-07-15.md`](docs/engineering/security-hardening-handoff-2026-07-15.md) |
| 工程规范 | [`docs/engineering/README.md`](docs/engineering/README.md) |
| 设计文档 | [`docs/design/README.md`](docs/design/README.md) |
| 全局索引 | [`docs/INDEX.md`](docs/INDEX.md) |
| 架构详解 | [`CLAUDE.md`](CLAUDE.md) |
| 项目 README | [`README.md`](README.md) / [`README.zh-CN.md`](README.zh-CN.md) |

---

## ⚠️ 已知风险与债务

| 类别 | 风险 | 状态 |
|------|------|------|
| **数据安全** | `TUFF_DB_SEARCH_SPLIT_ENABLED` 半迁移状态会导致 silent data loss | ✅ 默认 on 自 `cd39bdbf6`；`v2.4.15-beta.13` 打包 62/62 实跑通过（PR `#2273`/`#2278`），`=0` 仅作应急回退 |
| **搜索** | B1–B10 与 C1–C5、C7（语义写入召回、排序补全、连接泄漏、时间戳、缓存键、对话全扫等） | ✅ 均已修复验证（B1 隔离 PDF/图片闭环，packaged helper 另验；余 B1 派生全列表重排与 C6 Windows PowerShell 依赖开放） |
| **安全与 CI** | 渲染层 CSP（`#689`）、Nuxt 生产审计豁免（`#1098`）与 Rust 工具链/`Protocol` 门禁（`#1794`） | ✅ 已闭环（PR `#2320` 响应头强制 CSP；PR `#2321` 升级 Nuxt 4.5.2/unhead 3 清除 9 条豁免、锁定 Rust `1.100.0` 并启用 `Protocol` 必检门禁） |
| **Windows Everything** | Windows Everything 打包 CoreBox UI 与降级验收（`#308`） | 🔄 PR `#2319`（`6022abdce`）在 `windows-2022` 通过 `26/26`（run `45913177460`，含 SDK 与 unavailable 降级 UI）；余 `#308` 严格 acceptance manifest 补录开放 |
| **代码质量** | `quality:release` 发布门禁与既有 lint 债务 | ✅ 2026-09-13 5/5 段通过并接入发布流水线（PR `#2252` 补齐 `tuff-analyse` lint）；仅余 `apps/core-app` warn 口径收紧债务 |
| **跨平台（R1）** | 原生截图跨平台打包运行验收与 `tuff_native_file_index.node` 打包（`#321`；`#322` 已关闭） | 🟠 macOS `arm64` 签名包实测通过（`v2.4.15-beta.13`）；Windows/Linux 打包保留 `tuff_native_screenshot.node` / `tuff-native-ocr(.exe)` 已随 PR `#2333`（`9c75810aa`）合入，`tuff_native_file_index.node` 发布构建与打包保留已在 Wave 0/1 落地；仍待 `v2.4.15-beta.16+` Windows/Linux 发布包与真机截图/OCR 验收 |
| **跨平台（R2）** | macOS Intel（`darwin/x64`）跨架构发行与运行验证（`#311` 已关闭） | ✅ **已退役 / Won't Fix（2026-12-03）**：确立 macOS 仅支持 Apple Silicon（`arm64`）策略，正式停止 `darwin/x64` 构建与物理 Intel Mac 验收；macOS `arm64` 已完成签名公证与打包实测 |
| **搜索（R3）** | 大目录扫描/对账内存峰值（`#318`） | 🟡 traversal 已实测 400k @ 64 MiB；真实 libSQL 25k/100k 分页对账与持久化基准（64/128 MiB 均 `parity=OK`）已随 PR `#2333`（`9c75810aa`）合入 `master`，`#318` 仍待真实大目录打包复核收口 |
| **跨平台（R8 / C6）** | Linux 成熟度（`#213`）与 Windows PowerShell 依赖（`#350`） | 🟠 `#213`（Ubuntu 24.04 FUSE3/AppArmor/`.deb` 冒烟）与 `#350`（`reg.exe` 回退与降级诊断）已随 PR `#2333`（`9c75810aa`）合入 `master`；`v2.4.15-beta.16+` 发布 CI 实证及 Linux 应用扫描/OCR/更新器/独立验收框架仍开放 |
| **安全与依赖（`#483` / `#1788`）** | Electron `^43.8.13` 零豁免升级、Dependabot 告警与数据原子性（`#1788`） | 🟠 `cross-spawn@7.1.0`（`#2385`）与 12-02 5 笔依赖更新（`#2394`–`#2398`）已合入；Wave 0/1 已将 Electron 直接升级至 `^43.8.13`（修复 `GHSA-jr5w-w6x2-84p9` `#328`）并清空 `.github/prod-audit-allowlist.json`（零 Critical/High 豁免）；余 47 条中低危 `--prod` 告警（`low: 10, moderate: 37`）、dev 告警、4 个新 Dependabot 分支与 `#1788` Preview/生产 soak 仍开放 |
| **Nexus Razor 割接** | 三 Worker 路由齐平与生产割接门禁 | ✅ 已于 2026-12-06 完成生产割接并线上实测（`tuff-nexus-api` 176/176 现役路由齐平：PR `#2414` 补齐最后 6 条非退役生产路由，`170 → 176`，与 `apps/nexus` 323 条的其余差额均为 `check-api-routes.mjs` 显式退役前缀；`#2413`+`#2414` 安全加固版本已承接 `https://tuff.tagzxia.com` 流量）；`nexus-razor-ci.yml` 手动 `CUTOVER` 门禁继续生效，余可选密钥与旧 Pages 下线按运维安排收口 |
| **存储（R9）** | SQLite 单写缓解分散与剩余写者收敛 | 🟡 打包 split 62/62 通过，`AppProvider` 已于 `2026-12-01`（PR `#2389` `aefeeb583`）收敛至类型化 `AppIndexPersistenceService` 并消除 `db/utils.ts` 回滚无策略写入（密封真实 libSQL 6/6 通过）；余 dev-launch/新包隔离复跑、真实 profile 迁移证据、libSQL client/session owner registry 与 aux mirror 退场开放 |
| **能耗（R13 / 3.0）** | 3.0 空闲能耗与安装版真实 profile 持续低能耗验收 | 🟠 Phase 0 Metric 1/3、Phase 1 可选 `utilityProcess`（PR `#2279`/`#2280`）、Phase 2 空闲预算（PR `#2322`）、Phase 3 渲染停帧（PR `#2281`）已落地；Phase 0 Metric 2（`sudo powermetrics`）与 `v2.4.15-beta.16+` 打包 10 分钟空闲态/真实 profile 持续复测仍开放 |
| **文档治理** | `docs:verify` 断链守卫与 `CHANGES.md` 按月归档 | 🟡 `docs:verify` 已作为 CI 必检阻断断链与发布说明契约；`CHANGES.md` 历史按月归档列长期债务 |

完整审计 → [Search & Cross-Platform Audit](docs/engineering/reports/search-crossplatform-audit.md)

---

## 🔧 开发命令

```bash
pnpm core:dev          # 启动 Electron 开发
pnpm nexus:dev         # 启动 Nexus 文档站
pnpm lint              # ESLint 全量检查
pnpm typecheck         # TypeScript 类型检查
pnpm test:targeted     # 跑聚焦测试套件
pnpm quality:pr        # PR 质量门禁（release notes + lint + test + typecheck）
pnpm build:app --target=mac --type=release # macOS 发布构建
```
