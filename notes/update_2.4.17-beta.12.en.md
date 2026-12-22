# Tuff v2.4.17-beta.12 Release Notes

## Summary Notes

- 120-Loop T3 / IntelligentUI / Tuffer-Miko / Mobile / Platform Parity Release (`#2507`): delivers full engineering closure across multi-agent orchestration (91/91 upstream T3 MCP parity), incremental IntelligentUI streaming & live preview, Tuffer × Miko protocol & desktop embodiment, Mobile Companion E2EE & cross-device orchestration UX, and DevOps/SecretVault/Harness governance.
- TuffIntelligenceUI OIU Streaming Sandbox & T3 Preview Polish (`#2505`): adds the dual-track `TuffIntelligenceUI` streaming sandbox runtime, guest theme/security bridges, and T3-aligned preview inspection controls.
- 4-Layer Agent Harness Telemetry, Benchmarks & Model Evals (`#2506`): introduces zero-PII per-turn waterfall telemetry, deterministic performance benchmarks, model-facing eval suites, and the Harbor harness benchmark suite.
- CoreBox & Ecosystem Stability Polish (`#2503`, `#2504`): fixes CoreBox plugin view expand stall and shared session crash, unifies default refraction surfaces, cleans up the Nexus 2-worker topology, and removes remaining mobile mocks.

## What's Changed

- Multi-Agent Orchestration & Scheduling (`#2507`):
  - **Session & Queue Control (`L001`–`L010`)**: adds SQLite migration `0063_session_orchestration_v2.sql`, MCP queue management and steer promotion, precise run/sub-workflow interruption, batch thread spawning, session organization (pin/snooze/settle/archive), checkpoint forking, and worktree status/origin/setup-script/conflict-merge/multi-repo workflows.
  - **Durable Automation & Swarm Loops (`L011`–`L026`)**: consolidates CLI execution paths while strictly preserving the scheduler-decides-executor invariant, adds durable cron/webhook orchestration schedules, Swarm whiteboard & Author→Verifier→AutoFix DAG pipelines, token/cost hard budgets, structured output contracts, project lifecycle MCP tools, and A2A environment federation.
- IntelligentUI, OIU Streaming & Live Preview (`#2505`, `#2507`):
  - **Incremental Streaming & Hardened Bridge (`L027`–`L038`)**: replaces 500ms full `srcdoc` rebuilds with incremental DOM morphing, adds schema versioning and truncation self-healing, binds TuffEx high-level OpenUI catalog components and offline viz runtimes, persists interactive sandbox state across reloads, enforces snapshotted native `userActivation` + `ToolGateway`-gated `invokeAction`, and supports Side Canvas, DivisionBox detach, CoreBox pinning, and SHA-256 standalone export.
  - **Live Preview, Device & Attachment Parity (`L039`–`L050`)**: adds main-process `html_preview` visual self-checks, multi-tab `preview_*` with accessibility snapshots and 8 DOM actions, `device_*` (`simctl`/`adb`) controls, `t3_theme_*`, two-phase non-image attachments, and the `evals/intelligence-ui` benchmark suite.
- Tuffer × Miko Integration & Embodiment (`#2507`):
  - **Protocol Bridges & Unified IM (`L051`–`L066`)**: adds `tuffer-miko` protocol v2 WS/SecretVault adapters, MikoBot A2A/ACP/WS gateway & sidecar manager, unified multi-channel IM routing with `DeliveryOutbox`, interactive Human Inbox approval cards, Dream Markdown ↔ SQLite `ContextHygiene` bidirectional memory sync, Skills/MCP deduplication, and 0-Hz event heartbeats.
  - **Desktop Miko Companion (`L067`–`L074`)**: upgrades `HomePet` into a globally dockable multi-agent telemetry companion with approval quick-actions and dual-brain ASR/TTS voice hookup.
- Mobile Companion & Cross-Device UX (`#2504`, `#2507`):
  - **E2EE Persistence & Relay Stability (`L075`–`L083`)**: adds persistent ECDSA-P256 device identities, multi-host switching, revocation, offline outbox, Cloudflare `CompanionRelayRoom` stream token-bucket & hibernated WebSocket recovery, full multi-turn history, Parent→Child DAG tree, Kill-Switch, queue steering, and dynamic model switching.
  - **Approvals, Mobile OIU & Native Bridges (`L084`–`L098`)**: adds real Git worktree diff review, biometric approval gating, hardened `blob:`-CSP mobile OIU sandbox with touch charts/forms, Push-to-Talk streaming ASR, encrypted binary attachments, remote desktop preview inspection, and Swift/Kotlin native bridge modules.
- DevOps, Security, Harness & CoreBox Fixes (`#2503`, `#2504`, `#2506`, `#2507`):
  - **DevOps, SecretVault & Governance (`L099`–`L120`)**: adds native PR/Issue/CI Watch & Review Guide MCP tools, multi-field JIT `request_secret`, ASKPASS and zero-plaintext HTTP vault proxy, unified streaming secret redaction, plugin host-only capability circuit breakers, 4-layer Harness CI gates, Turn Waterfall diagnostics, Pareto adaptive routing, cloud-sync conflict archive/key rotation, atomic Workers quota governance, and Nexus Admin Audit API/Console.
  - **CoreBox & Refraction (`#2503`, `#2504`)**: fixes plugin view expansion stalls and shared session crashes in CoreBox and standardizes default refraction surfaces across the workspace.
