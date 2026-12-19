# 文档索引

> 更新时间：2026-10-11
> 定位：仓库文档导航，不保存易漂移的本地 `HEAD`、分支、工作区或“当前版本”快照。项目全貌一览见根目录 [`ROADMAP.md`](../ROADMAP.md)。

## 30 秒入口

| 需要回答的问题 | 单一事实源 |
| --- | --- |
| 项目全貌是什么 | 根目录 [`ROADMAP.md`](../ROADMAP.md) |
| 当前代码版本是什么 | 根目录与 `apps/core-app/package.json` |
| 当前任务由谁执行、状态如何 | 与当前负责人确认交接，核对用户确认的范围与验收、现有 PRD、工程规格和真实运行证据；工程入口见 [`engineering/README.md`](./engineering/README.md)，冻结任务见 [`engineering/workflow/backlog.md`](./engineering/workflow/backlog.md) |
| 接下来两周先做什么 | [`plan-prd/TODO.md`](./plan-prd/TODO.md) |
| 产品阶段和能力边界是什么 | [`plan-prd/04-implementation/Roadmap-vNext-2026-06-18.md`](./plan-prd/04-implementation/Roadmap-vNext-2026-06-18.md) |
| 最近已经发生了什么 | [`plan-prd/01-project/CHANGES.md`](./plan-prd/01-project/CHANGES.md) |
| 某项是否真的完成 | 对应 Evidence Matrix 或 [`engineering/reports/README.md`](./engineering/reports/README.md) |

## 当前稳定化结论

Usage 单写者、Nexus 同步原子批处理和 Trellis 任务/文档收敛三个 P0 项均已关闭。

- `UsageStatsQueue` / direct fallback 是 `item_usage_stats` 唯一增量 writer；`0027` 保守修复可证明的历史污染。
- `pushSyncItemsV1` 以单个 D1 `batch()` 原子提交 oplog、item、quota 和 session cursor，并有本地/Preview D1 证据。
- 45 个完成任务（44 个既有任务 + 本收敛任务）已无提交归档；保留任务的 assignee、next action、blocker 和 evidence 均回到 task metadata。

本页只负责导航，不复制下一项全局优先级。实时顺序只看 [`plan-prd/TODO.md`](./plan-prd/TODO.md)。

代码落点与验证边界见 [`plan-prd/04-implementation/Stability-Architecture-Optimization-2026-07-04.md`](./plan-prd/04-implementation/Stability-Architecture-Optimization-2026-07-04.md)。

## 文档分层

### 1. 活跃执行层

- [`plan-prd/README.md`](./plan-prd/README.md)：规划入口与事实源边界。
- [`plan-prd/TODO.md`](./plan-prd/TODO.md)：唯一的两周级优先级清单。
- 当前工作沿用现有 PRD、工程规格和验收报告，记录用户确认的范围与验收、当前负责人交接、阻塞和真实运行证据；工程资料见 [`engineering/README.md`](./engineering/README.md)。
- [`engineering/workflow/backlog.md`](./engineering/workflow/backlog.md)：冻结的迁移前任务（owner、下一步、blocker、证据）；全部旧任务身份见 [`retired-task-index.json`](./engineering/workflow/retired-task-index.json)，未保存内容的交接见 [`handoffs/`](./engineering/workflow/handoffs/README.md)。

### 2. 路线与专题层

- [`plan-prd/04-implementation/README.md`](./plan-prd/04-implementation/README.md)：实施文档状态索引。
- [`plan-prd/TODO-AI.md`](./plan-prd/TODO-AI.md)：AI Stable / 产品化专题。
- [`plan-prd/TODO-R3.md`](./plan-prd/TODO-R3.md)：Search / Indexing Runtime 专题。
- [`plan-prd/TODO-nexus.md`](./plan-prd/TODO-nexus.md)：Nexus 性能专题。
- [`plan-prd/TODO-BACKLOG-LONG-TERM.md`](./plan-prd/TODO-BACKLOG-LONG-TERM.md)：非当前窗口的长期债务。
- [`design/README.md`](./design/README.md)：CoreBox / Nexus 设计文档、资产索引与 [33 章节设计概念工程哲学手册](./design/concepts/README.md)。
- [`marketing/promo-video/README.md`](./marketing/promo-video/README.md)：宣传片工具包（HTML/GSAP 复刻 CoreBox、逐帧渲染、合成配乐），含 v2.4.14 X 宣传片源稿。
- [`plan-prd/03-features/voice-provider-cloud-pack-prd.md`](./plan-prd/03-features/voice-provider-cloud-pack-prd.md)：签名 + A256GCM 语音 Provider Catalog、登录态每包密钥分发、当前实施状态与 P3 运行时阻塞。
- [`plan-prd/03-features/corebox-launcher-widgets-prd.md`](./plan-prd/03-features/corebox-launcher-widgets-prd.md)：CoreBox 启动器顶栏小组件行、Unified Launcher Widgets SDK 与设置画廊 PRD。
- [`plan-prd/03-features/search/app-prior-catalog-ranking-prd.md`](./plan-prd/03-features/search/app-prior-catalog-ranking-prd.md)：跨平台内置软件索引目录、区域/画像先验权重、两阶段排序与多镜像签名 CDN 热更新 PRD。

### 3. 工程交接与审计层

- [`engineering/README.md`](./engineering/README.md)：工程资料入口。
- 工程规范：[`frontend`](./engineering/specs/frontend/index.md)、[`main-process`](./engineering/specs/main-process/index.md)、[`guides`](./engineering/specs/guides/index.md)（编辑对应层前先读）。
- [`engineering/build-strategy.md`](./engineering/build-strategy.md)：打包与分发策略。
- [`engineering/nexus-release-assets-checklist.md`](./engineering/nexus-release-assets-checklist.md)：Nexus 发布资产核对（Gate D）。
- 脚本原生专题（2026-01/02 设计基线）：[`script-native-build-distribution.md`](./script-native-build-distribution.md)、[`script-native-capability-matrix.md`](./script-native-capability-matrix.md)、[`script-native-constraints.md`](./script-native-constraints.md)、[`script-native-native-integration.md`](./script-native-native-integration.md)、[`script-native-provider-examples.md`](./script-native-provider-examples.md)、[`script-native-python-runtime.md`](./script-native-python-runtime.md)、[`script-native-test-plan.md`](./script-native-test-plan.md)。
- [`engineering/security-hardening-handoff-2026-07-15.md`](./engineering/security-hardening-handoff-2026-07-15.md)：安全加固交接摘要。
- [`engineering/security-hardening-remaining-backlog-2026-07-15.md`](./engineering/security-hardening-remaining-backlog-2026-07-15.md)：剩余安全/数据一致性实施细节。
- [Search & Cross-Platform Audit](./engineering/reports/search-crossplatform-audit.md)：搜索与跨平台风险清单（活审计）。
- [`engineering/specs/main-process/app-prior-catalog-maintenance.md`](./engineering/specs/main-process/app-prior-catalog-maintenance.md)：App Prior & Semantic Catalog 月度（30 天）AI 刷新维护手册、防冲突检查与 CDN/基线同步 SOP。

### 4. 验收与历史层

- [`engineering/reports/README.md`](./engineering/reports/README.md)：curated evidence、manifest、checklist 与审计摘要。
- [`plan-prd/04-implementation/Evidence-Matrix-AI-Stable-2026-06-18.md`](./plan-prd/04-implementation/Evidence-Matrix-AI-Stable-2026-06-18.md)：AI Stable evidence。
- [`plan-prd/04-implementation/Evidence-Matrix-Release-Integrity-2026-06-21.md`](./plan-prd/04-implementation/Evidence-Matrix-Release-Integrity-2026-06-21.md)：发布完整性 evidence。
- [`plan-prd/04-implementation/Evidence-Matrix-Nexus-Governance-2026-06-18.md`](./plan-prd/04-implementation/Evidence-Matrix-Nexus-Governance-2026-06-18.md)：Nexus 治理 evidence。
- `docs/comet/`：只读保留退出前的要求、规格、验收与交付记录，不作为实时任务状态或执行入口。

## 维护规则

1. 当前工作以用户确认的范围与验收、现有 PRD、工程规格、真实运行证据和当前负责人交接为准；`docs/comet/` 与冻结的迁移前任务只读。两周优先级只写 `TODO.md`；路线只写 Roadmap；完成事实只写 `CHANGES.md` / evidence。
2. 长期文档不得固化本地 `HEAD`、dirty worktree、当前分支或可从 `package.json` 读取的版本。
3. 专题 TODO 只承载专题细节，不反向定义全局优先级。
4. 探索日志、临时截图、HAR、用户数据和原始 probe 输出不得进入文档树；只提交可复核摘要与最终 evidence。
5. 入口文档保持短小；过程记录进入 Git 历史，不再新增第二套“当前执行计划”。
