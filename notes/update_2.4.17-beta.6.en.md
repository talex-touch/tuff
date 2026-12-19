# Tuff v2.4.17-beta.6 Release Notes

## Summary Notes

- Pending-First Keyset Inbox Pagination (`#2486`): upgrades `SessionOrchestrationStore.listInboxItems` and `useHumanInbox` with stable keyset cursors (`cursor`/`nextCursor`), lookahead `hasMore`, and concurrent-refresh continuation guards so resolving a pending question never skips unseen pending items on later pages.
- Human Inbox & Steer Draft Retention (`#2486`): preserves user reply drafts and selected options across failed submissions, in-flight submission refreshes, and paginated reloads (`hasMore: true`), and prevents concurrent session switches from wiping active steer drafts in `HomeOrchestrationRail`.
- Linearizable `summaryRevision` & O(1) Batch Session Summaries (`#2486`): eliminates N+1 queries in `listSessions` via `buildSessionSummariesBatch`, re-reads session records inside a `revBefore === revAfter` revision-checked loop covering session/task/inbox/handoff changes, and prevents equal-timestamp snapshots from dropping newer projected states.
- E01–E20 Acceptance Matrix & Pre-GA Smoke Runbook (`#2486`): completes the 5-batch T3-aligned Tuffer Session Orchestration & external CLI refactor with end-to-end automated E01–E20 acceptance coverage and cross-platform packaged smoke gates (`darwin/arm64`, Windows, Linux), keeping `betaFeatures.sessionOrchestration` off by default until packaged live smoke passes.

## What's Changed

- Tuffer Session Orchestration polish & acceptance coverage (`#2486`):
  - **Pending-First Keyset Inbox Pagination**: upgrades `SessionOrchestrationStore.listInboxItems` and `useHumanInbox` with stable keyset cursors (`cursor`/`nextCursor`), lookahead `hasMore`, and concurrent-refresh guards so resolving pending items never skips unseen pending questions on later pages.
  - **Draft & Steer Retention**: preserves Human Inbox question drafts and selected options on failed submissions, while submissions are in flight, and across paginated refreshes (`hasMore: true`), and guards `HomeOrchestrationRail` steer draft clearing against concurrent session switches.
  - **Linearizable `summaryRevision` & O(1) Batch Session Summaries**: replaces N+1 `listSessions` queries with `buildSessionSummariesBatch`, re-reads session records inside a `revBefore === revAfter` revision-checked loop covering session/task/inbox/handoff mutations, and reconciles snapshots vs. live pushes in `useSessionOrchestration` without dropping equal-timestamp projected updates.
  - **E01–E20 Acceptance Matrix & Pre-GA Gate**: adds the end-to-end automated E01–E20 acceptance suite (`orchestration-acceptance-e01-e20.test.ts`) and cross-platform packaged smoke runbook (`docs/engineering/reports/tuffer-orchestration-t3-acceptance-matrix.md`) covering macOS `arm64`, Windows, and Linux while keeping `betaFeatures.sessionOrchestration` off by default until packaged live smoke passes.
