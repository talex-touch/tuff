# Tuffer Session Orchestration & External CLI Consolidation — Acceptance Matrix (E01–E20)

> **Scope**: 5-batch T3-aligned refactor of Tuffer Session Orchestration v1 and external CLI runtime scheduling  
> **Default Beta Gate**: `betaFeatures.sessionOrchestration` remains **`false`** by default until signed packaged `Tuff.app` (`darwin/arm64`, Windows, Linux) completes the live runtime smoke below.

## Stacked PR Series

| Batch | Priority | Branch | PR | Scope |
|---|---|---|---|---|
| **Batch 1** | P0 | `task/ref/t3-cli-runtime-consolidation` | `#2481` | Session-scoped Orchestrator MCP token + pool-safe `mcpFingerprint`, Pi in-process decoupling, dynamic Codex/Claude permission modes, ACP `mcpCapabilities.http` handshake & tiered readiness, `appendSteer` accumulation, unified CLI binary resolution. |
| **Batch 2** | P0 | `task/ref/t3-orchestration-loop` | `#2483` | Remove fake production adapter & `tuff_schedule_create`, `ensureRuntimeReady()` retry, unify worker/wakeup/human-answer execution onto `ConversationWorkspaceService` + `WorkspaceRunner`, Workspace-owned status projection, durable cwd/model/desc history, Lead/Worker role prompts. |
| **Batch 3** | P0 | `task/ref/t3-orchestration-dag-safety` | `#2484` | Atomic SQLite CAS dispatch (`transitionTaskAtomic`) & per-wave wakeup claim (`claimAwaitedTasksForWakeup`), unified terminal convergence + cancel-last wakeup, true blocking `worker_ask` pause/resume/withdraw + `tuff_question_answer`, real Human Inbox → `ToolGateway` approval passthrough + UI, shared real `runId` worktree binding, `reconcileOnStartup`, Local-Only cloud-sync isolation. |
| **Batch 4** | P1 | `task/ref/t3-orchestration-surface-ui` | `#2485` | Default 6-core T3 MCP tool surface + contextual optional tools, merge `agent.delegate` async DAG semantics, real `getWorktreeDiff` + enriched `merge_back`, Herdr `handed_off` state + honest CLI resume reporting, left-sidebar parent→child tree + child breadcrumb + inline `HomeDelegationCard` + Settings default Lead & budgets. |
| **Batch 5** | P2 | `task/ref/t3-orchestration-polish-acceptance` | Batch 5 PR | Pending-first Inbox pagination (`offset`/`hasMore`/`nextOffset`), retain question/steer drafts on failure, revision-ordered snapshot/push merge, O(1) batch `listSessions` N+1 elimination, and E01–E20 acceptance matrix suite + runbook. |

## 20-Item Acceptance Matrix (E01–E20)

| ID | Acceptance Criterion | Automated Verification | Packaged App Live Smoke |
|---|---|---|---|
| **E01** | `betaFeatures.sessionOrchestration` defaults `false`; all 15 host-only RPCs reject plugins (`HOST_ONLY_CAPABILITY`); `ensureRuntimeReady()` fails closed on wiring error | PASS (`orchestration-acceptance-e01-e20.test.ts`, `session-bus-and-module.test.ts`) | Pending signed `Tuff.app` |
| **E02** | Default `tools/list` exposes strictly 6 core T3 tools (no whiteboard / `tuff_schedule_create`); contextual tools surface only when relevant | PASS (`orchestration-acceptance-e01-e20.test.ts`, `orchestrator-mcp-tools.test.ts`) | Pending signed `Tuff.app` |
| **E03** | Scheduler-decides-executor invariant (`AGENTS.md`) + monotonic permission ceiling (`PERMISSION_ESCALATION_FORBIDDEN`) | PASS (`orchestration-acceptance-e01-e20.test.ts`, `pi-cli-provider.cli-config.test.ts`) | Pending signed `Tuff.app` |
| **E04** | Built-in Pi invokes orchestration tools in-process with zero HTTP MCP listener and zero duplicate `agent.delegate` | PASS (`ai-cli-orchestrator.test.ts`, `orchestration-acceptance-e01-e20.test.ts`) | Pending signed `Tuff.app` |
| **E05** | Session-scoped Orchestrator MCP token suspend/resume keeps loopback URL & `mcpFingerprint` stable across multi-turn warm CLI pools (Codex/Claude/OMP) | PASS (`orchestration-acceptance-e01-e20.test.ts`, `cli-agent-runtime-host.test.ts`, `mcp-host-lifecycle.test.ts`) | Pending signed `Tuff.app` |
| **E06** | Atomic SQLite CAS prevents double-dispatch under concurrent `tryDispatchReadyTasks`; concurrency cap queues and drains cleanly | PASS (`orchestration-acceptance-e01-e20.test.ts`, `task-dag-engine.test.ts`) | Pending signed `Tuff.app` |
| **E07** | Multi-node DAG (`T1 -> T2` + `outputSchema`) injects upstream payloads and wakes parent once after full wave settles via live `WorkspaceRunner` stream | PASS (`orchestration-acceptance-e01-e20.test.ts`, `orchestration-workspace-loop.integration.test.ts`, `session-orchestration-interop.test.ts`) | Pending signed `Tuff.app` |
| **E08** | Multi-wave isolation inside the same `runGroupId` prevents Wave 1 task results from leaking into Wave 2 parent wakeup | PASS (`orchestration-acceptance-e01-e20.test.ts`, `task-dag-engine.test.ts`) | Pending signed `Tuff.app` |
| **E09** | Stale-attempt settlement (`expectedRunId` / `expectedAttemptCount` mismatch) is rejected cleanly | PASS (`orchestration-acceptance-e01-e20.test.ts`, `task-dag-engine.test.ts`) | Pending signed `Tuff.app` |
| **E10** | Blocking `tuff_worker_ask(target: "human")` pauses active run, resumes on Human Inbox answer with fresh `runId`/`attemptCount`, and retains draft on error | PASS (`orchestration-acceptance-e01-e20.test.ts`, `HomeHumanInboxDrawer.test.ts`) | Pending signed `Tuff.app` |
| **E11** | Blocking `tuff_worker_ask(target: "parent")` wakes parent; parent replies via `tuff_question_answer` to resume child | PASS (`orchestration-acceptance-e01-e20.test.ts`, `orchestrator-mcp-tools.test.ts`) | Pending signed `Tuff.app` |
| **E12** | `tuff_question_withdraw` triggers `onQuestionWithdrawn` -> `resumeTaskFromWithdrawal` so worker never hangs | PASS (`orchestration-acceptance-e01-e20.test.ts`, `task-dag-engine.test.ts`) | Pending signed `Tuff.app` |
| **E13** | Human Inbox Approve/Reject routes directly into live `ToolGateway.resolveConfirmation`; dead confirmations report `expired_no_live_request`; non-human callers get `HUMAN_APPROVAL_REQUIRED` | PASS (`orchestration-acceptance-e01-e20.test.ts`, `human-inbox-service.test.ts`, `HomeHumanInboxDrawer.test.ts`) | Pending signed `Tuff.app` |
| **E14** | Cascade cancellation & cancel-last parent wakeup preserve dirty Git worktrees while cleaning clean ones | PASS (`orchestration-acceptance-e01-e20.test.ts`, `task-dag-engine.test.ts`) | Pending signed `Tuff.app` |
| **E15** | `getWorktreeDiff` inspects real Git diffs with secret redaction; `merge_back` sends real summary + changed files + diff artifact; Home UI renders diff drawer | PASS (`orchestration-acceptance-e01-e20.test.ts`, `HomeOrchestrationController.test.ts`) | Pending signed `Tuff.app` |
| **E16** | Herdr terminal takeover transitions session to `handed_off` without crashing/cancelling active task; CLIs without resume flags report `resumed: false` | PASS (`orchestration-acceptance-e01-e20.test.ts`, `external-cli-launcher.test.ts`, `HomeOrchestrationRail.test.ts`) | Pending signed `Tuff.app` |
| **E17** | Cold restart runs idempotent `reconcileOnStartup` to recover finished runs, fail interrupted runs, expire dead approvals, and rehydrate budgets | PASS (`orchestration-acceptance-e01-e20.test.ts`, `session-bus-and-module.test.ts`) | Pending signed `Tuff.app` |
| **E18** | Loop budgets (`maxConcurrentChildren`, `maxAutoTurnsWithoutHuman`, `pingPongGuard`), human-only `extendBudget`, and Settings default Lead/budget persistence | PASS (`orchestration-acceptance-e01-e20.test.ts`, `budget-guard.test.ts`, `SettingBetaFeatures.test.ts`) | Pending signed `Tuff.app` |
| **E19** | Cloud sync strips internal continuation/human-answer messages from projectless Lead snapshots and excludes worker/child sessions from `conversationSyncState` | PASS (`orchestration-acceptance-e01-e20.test.ts`, `conversation-store.transaction.test.ts`) | Pending signed `Tuff.app` |
| **E20** | Left-sidebar parent→child thread tree, O(1) batch `listSessions` (no N+1), pending-first Inbox pagination, and revision-ordered snapshot/push merge | PASS (`orchestration-acceptance-e01-e20.test.ts`, `ShellProjectRows.test.ts`, `useHumanInbox.test.ts`, `useSessionOrchestration.test.ts`) | Pending signed `Tuff.app` |

## Packaged App Live Smoke Runbook (Pre-GA Gate)

Before flipping `betaFeatures.sessionOrchestration` to `true` by default:

1. Launch signed macOS `arm64` `Tuff.app` (with no competing local dev Vite/Electron instance).
2. Enable **Settings → Beta Features → Lead Tuffer & Sub-task Orchestration** and configure Default Lead Executor (`Built-in Tuff (Pi)`), Max Concurrent (`4`), and Max Auto-turns (`12`).
3. Verify warm multi-turn sessions on **Pi**, **Claude Code (native)**, **Codex (`app-server`)**, and **OMP (ACP)**: confirm zero repeated `codex app-server` respawns across consecutive turns.
4. From a clean Home thread, run a 2-subtask delegation with isolated Git worktrees: verify nested child threads appear in the left sidebar, inline delegation card updates live without page refresh, Worktree Diff drawer displays real changes, and Lead streams the synthesized final answer back into the open parent thread automatically.
5. Trigger a blocking question (`tuff_worker_ask`), a live `ToolGateway` confirmation from a worker, a Herdr terminal takeover (`handed_off`), and a mid-run app quit + relaunch: confirm zero stuck tasks, zero duplicate dispatches, and zero leaked internal messages in cloud sync payloads.
