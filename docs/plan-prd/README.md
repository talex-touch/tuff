# Talex Touch 项目文档中心

> 更新时间：2026-10-03
> 定位：规划入口。进行中的变更状态以 Comet Native 为准（`docs/comet/changes/`，由 Runtime 写入）；切换前的任务已冻结；本目录只保留优先级、路线、专题和验收边界。

## 先看这四个入口

1. [`TODO.md`](./TODO.md)：当前两周稳定化顺序与完成条件。
2. [`../engineering/workflow/backlog.md`](../engineering/workflow/backlog.md)：切换到 Comet Native 时冻结的旧任务（owner、下一步、blocker、证据）；进行中的变更在 `docs/comet/changes/`，入口 `/comet`。
3. [`04-implementation/Roadmap-vNext-2026-06-18.md`](./04-implementation/Roadmap-vNext-2026-06-18.md)：R0-R9 产品路线。
4. [`01-project/CHANGES.md`](./01-project/CHANGES.md)：已完成事实与验证证据索引。

代码版本不在文档中手工维护；以根目录和 `apps/core-app/package.json` 为准。分支与工作区状态同样只在执行时读取，不写入长期文档。

## 当前判断

P0 稳定化三项均已关闭：

- Usage 单写者和 `0027` 保守历史修复已验证。
- Nexus push 已切换到有界预读与原子 D1 `batch()`，并完成本地与隔离 Preview D1 验证。
- Trellis 已无提交归档 45 个完成项；保留任务拥有单一 assignee、下一动作、blocker 和 evidence。

本页不再重复全局优先级；实时顺序只看 [`TODO.md`](./TODO.md)。

## 专题入口

- [`TODO-AI.md`](./TODO-AI.md)：AI Stable 与后续产品化。
- [`TODO-R3.md`](./TODO-R3.md)：Search / Indexing Runtime。
- [`TODO-nexus.md`](./TODO-nexus.md)：Nexus 性能与 deployed evidence。
- [`TODO-BACKLOG-LONG-TERM.md`](./TODO-BACKLOG-LONG-TERM.md)：长期债务池。
- [`04-implementation/Stability-Architecture-Optimization-2026-07-04.md`](./04-implementation/Stability-Architecture-Optimization-2026-07-04.md)：稳定性代码落点与验证矩阵。
- [`../engineering/security-hardening-handoff-2026-07-15.md`](../engineering/security-hardening-handoff-2026-07-15.md)：安全加固交接。
- [Search & Cross-Platform Audit](../engineering/reports/search-crossplatform-audit.md)：搜索/跨平台 backlog（活审计）。
- [`03-features/window-switcher-plugin-todo.md`](./03-features/window-switcher-plugin-todo.md)：窗口切换插件的宿主契约、跨平台边界与实施 TODO。
- [`03-features/corebox-launcher-widgets-prd.md`](./03-features/corebox-launcher-widgets-prd.md)：CoreBox 启动器顶栏小组件行、Unified Launcher Widgets SDK 与跨平台契约 PRD。
- [`03-features/search/app-prior-catalog-ranking-prd.md`](./03-features/search/app-prior-catalog-ranking-prd.md)：跨平台内置软件索引目录、区域/画像先验权重、两阶段排序与多镜像签名 CDN 热更新 PRD（方案 A 已锁定）。
- [`../engineering/specs/main-process/app-prior-catalog-maintenance.md`](../engineering/specs/main-process/app-prior-catalog-maintenance.md)：App Prior & Semantic Catalog 月度（30 天）AI 刷新维护手册、防冲突检查与 CDN/基线同步 SOP。

## Evidence 入口

- [`04-implementation/Evidence-Matrix-AI-Stable-2026-06-18.md`](./04-implementation/Evidence-Matrix-AI-Stable-2026-06-18.md)
- [`04-implementation/Evidence-Matrix-Release-Integrity-2026-06-21.md`](./04-implementation/Evidence-Matrix-Release-Integrity-2026-06-21.md)
- [`04-implementation/Evidence-Matrix-Nexus-Governance-2026-06-18.md`](./04-implementation/Evidence-Matrix-Nexus-Governance-2026-06-18.md)
- [`../engineering/reports/`](../engineering/reports/)

## 文档治理规则

- `TODO.md` 只承载当前两周顺序，不复制专题完成流水。
- Comet 变更只承载执行状态（由 Runtime 写入），冻结的迁移前任务只读；Roadmap 不记录临时 worktree 状态。
- 专题状态冲突时，全局优先级服从 `TODO.md`，完成声明服从 evidence。
- 行为、接口或架构变化至少同步对应专题文档与 `CHANGES.md`；只有全局优先级变化才更新本入口。
- 旧执行计划保留兼容入口并标记 Historical，不继续维护第二套“当前事实”。
