# Tuff v2.4.17-beta.6 更新说明

## 摘要

- 多 Agent 会话编排体验打磨、分页优化与 E01–E20 验收矩阵收官（`#2486`）：完成对标 T3 的 5 批 Tuffer 会话编排与外部 CLI 运行时重构收官，新增待办优先键集游标分页（`cursor`/`nextCursor`）、失败与跨页草稿保留、覆盖全状态变更的线性化 `summaryRevision` 快照/推送合并、O(1) 批量 `listSessions` 查询以及完整的 E01–E20 自动化验收套件与三端打包发布门禁手册。

## 变更内容

- Tuffer 会话编排收官优化与验收覆盖（`#2486`）：
  - **待办优先键集游标分页**：为 `SessionOrchestrationStore.listInboxItems` 与 `useHumanInbox` 新增稳定的键集游标分页（`cursor`/`nextCursor`）、前瞻 `hasMore` 及刷新期间翻页拦截，避免待办项解决后跳过后续待办提问。
  - **回复草稿与 Steer 输入保留**：在提交失败、提交飞行中遭遇刷新及分页刷新（`hasMore: true`）场景下保留 Human Inbox 问题草稿与已选项，仅在确认终态或全量加载缺失后清理；同时保护 `HomeOrchestrationRail` 在切换会话时不被旧 steer 响应误清草稿。
  - **线性化 `summaryRevision` 与 O(1) 批量会话摘要**：以 `buildSessionSummariesBatch` 消除 `listSessions` 的 N+1 查询，在 `revBefore === revAfter` 版本校验环内同步重读 session 记录并覆盖 session/task/inbox/handoff 全量变更，使 `useSessionOrchestration` 在同毫秒推送与快照并存时精准保留最新投影状态。
  - **E01–E20 验收套件与发布前门禁**：新增端到端自动化验收测试 `orchestration-acceptance-e01-e20.test.ts` 与三端打包实机冒烟清单 `docs/engineering/reports/tuffer-orchestration-t3-acceptance-matrix.md`（覆盖 macOS `arm64`、Windows、Linux），并保持 `betaFeatures.sessionOrchestration` 默认关闭直至三端打包冒烟完成。
