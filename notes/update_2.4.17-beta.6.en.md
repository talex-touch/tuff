# Tuff v2.4.17-beta.6 Release Notes

## Summary Notes

- Multi-Agent Orchestration Polish, Pagination & E01–E20 Acceptance Matrix (`#2486`): completes the 5-batch T3-aligned Tuffer Session Orchestration & external CLI runtime refactor with pending-first keyset Inbox pagination (`cursor`/`nextCursor`), draft retention across submission failures and paginated refreshes, monotonic `summaryRevision` snapshot/push reconciliation, O(1) batch `listSessions` queries, and the full E01–E20 acceptance matrix suite and cross-platform packaged smoke runbook.

## What's Changed

- Tuffer Session Orchestration polish & acceptance coverage (`#2486`):
  - **Pending-First Keyset Inbox Pagination**: upgrades `SessionOrchestrationStore.listInboxItems` and `useHumanInbox` with stable keyset cursors (`cursor`/`nextCursor`), lookahead `hasMore`, and concurrent-refresh guards so resolving pending items never skips unseen pending questions on later pages.
  - **Draft & Steer Retention**: preserves Human Inbox question drafts and selected options on failed submissions, while submissions are in flight, and across paginated refreshes (`hasMore: true`), and guards `HomeOrchestrationRail` steer draft clearing against concurrent session switches.
  - **Linearizable `summaryRevision` & O(1) Batch Session Summaries**: replaces N+1 `listSessions` queries with `buildSessionSummariesBatch`, re-reads session records inside a `revBefore === revAfter` revision-checked loop covering session/task/inbox/handoff mutations, and reconciles snapshots vs. live pushes in `useSessionOrchestration` without dropping equal-timestamp projected updates.
  - **E01–E20 Acceptance Matrix & Pre-GA Gate**: adds the end-to-end automated E01–E20 acceptance suite (`orchestration-acceptance-e01-e20.test.ts`) and cross-platform packaged smoke runbook (`docs/engineering/reports/tuffer-orchestration-t3-acceptance-matrix.md`) covering macOS `arm64`, Windows, and Linux while keeping `betaFeatures.sessionOrchestration` off by default until packaged live smoke passes.
