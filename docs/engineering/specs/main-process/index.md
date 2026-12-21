# Main Process Spec Index

Electron main-process (apps/core-app/src/main) coding contracts.

## Documents

- [pi-provider-contracts.md](pi-provider-contracts.md) — renderer→main→CLI
  boundary for the local CLI provider family (pi · omp · codex · claude):
  @files attachment channel (dual-mirrored types, spill validation
  skip-not-fail, hint contract), stream commit/rollback semantics, bounded
  subprocess cancellation/termination, packaged ledger comparison, native Pi
  sessions, and §11's per-CLI argument matrix, per-stream termination semantics,
  executable lookup (absent vs unprobed), and the model-catalogue credential
  boundary.
- [agent-tool-gateway-contracts.md](agent-tool-gateway-contracts.md) — how
  model-callable tools reach `pi`: loopback gateway topology, executor arg
  order, confirmation/remember semantics (proxy tools narrow rememberKey via
  `classify`), MCP risk mapping, home skills-injection surface marker,
  degrade-not-abort rules, opt-in live smoke; plus the opposite direction —
  Tuff as an MCP server for external agents (shared gate, confirmation-surface
  visibility, per-argument remembered approvals, what is deliberately not
  published).
- [a2a-protocol-contracts.md](a2a-protocol-contracts.md) — Tuff & Tuffer shared
  A2A (Agent2Agent) protocol SDK (`packages/tuff-intelligence/src/a2a/`) and
  CoreApp `a2a-host` local loopback server: off-by-default non-blocking startup,
  host-only transport (`assertHostOwned`), `local-secret` encrypted Bearer token
  (zero `safeStorage`/Keychain, zero plain JSON), Agent Card 4-protocol discovery
  with zero credential leakage, shared `toolGatewayModule.requestConfirmation`
  gate, `input-required` pause/resume semantics, and 256 KiB / 401 / state-machine
  fail-closed bounds.
- [session-orchestration-contracts.md](session-orchestration-contracts.md) — Tuffer
  Session Orchestration v1 main-process control plane (`session-orchestration/`,
  scoped `mcp-host` Orchestrator MCP, unified `PiAgentRuntimeHost` /
  `CliAgentRuntimeHost` execution plane): scheduler-decides-executor invariant
  (no implicit third-party CLI spawn or `default-pi → pi-cli` recursion; Lead
  defaults to built-in Pi with optional external CLI override), monotonic
  permission ceiling (`read-only < review < workspace-write < full`),
  per-session memory-only scoped Orchestrator MCP Bearer tokens (`timingSafeEqual`,
  zero disk/Keychain), non-blocking async Task DAG + upstream payload injection +
  reactive wakeup, strict `human_question` vs `permission_approval` separation
  (human-only approvals, in-place `PiAgentRuntimeHost` confirmation), Local-Only
  SQLite (`0060`) & `StreamSecretRedactor`-scrubbed Artifact bounds (2 MiB file /
  256 MiB LRU / 64 KiB read), and hard loop budgets (`maxHopDepth`,
  `maxAutoTurnsWithoutHuman`, `maxConcurrentChildren`, `pingPongGuard`).
- [agent-harness-benchmark-eval.md](agent-harness-benchmark-eval.md) — 4-layer
  Agent Harness benchmark & eval contract: Layer 1 zero-PII per-turn waterfall
  telemetry (`turn-waterfall-trace.ts`, 200-turn ring + opt-in
  `TUFF_TURN_TRACE_FILE` NDJSON + `agent-turn-trace-report.mjs` bottleneck
  thresholds), Layer 2 zero-token deterministic benchmarks (`agent-*-benchmark.ts`:
  streaming burst coalescer, libSQL wire/hydration O(1) scale, idle-CPU/handle
  soak, `planRunResume` & `TaskDagEngine` CAS contention), Layer 3 model-facing
  evals (`evals/`, 5 suites / 35 cases against real Tuff contracts with
  `pass@k` / `pass^k`), Layer 4 controlled-variable harness benchmark
  (`benchmarks/agent-harness/`, 12 isolated git-sandbox tasks with hidden
  verifiers, Pareto Frontier / Harness Tax HTML, and Harbor / Terminal-Bench
  interoperability), plus cross-layer privacy, fails-before-fix regression, and
  CI vs on-demand policy.

- [voice-session-contracts.md](voice-session-contracts.md) — single main-owned dictation session, Rust audio boundary, active-target delivery, clipboard recovery, and plugin/renderer reuse.
- [database-write-contracts.md](database-write-contracts.md) — single-writer-per-file
  topology, `scheduleDbWrite`/`scheduleAuxWrite` call-site convention, scheduler
  busy-retry semantics (never sleep holding the queue), live home resolution,
  search-split parity rules, boot-time maintenance write gating; hand-written
  migration authoring (snapshot chain dead at 0014, journal `when` must be max,
  leaf-table rebuild pattern, renderer-assigned ids need parent-scoped PKs);
  `search-index.db` size cap (per-connection `max_page_count`, oversized reset at
  launch, a full index keeps applying deletions).
- [channel-transport-contracts.md](channel-transport-contracts.md) — main→renderer
  delivery modes, notification-vs-request semantics, renderer quiesce before handler teardown,
  destroyed-transport send rejection, perf-report recursion prevention, delivery-target identity,
  port allowlist, and stable-mock/runtime quit evidence.
- [corebox-meta-overlay-contracts.md](corebox-meta-overlay-contracts.md) — the ⌘K action
  panel across main, CoreBox and the overlay renderer: main owns the window height only while
  the panel is open (grow-to-fit on the settled height, hold the latest layout update, replay it
  over the pre-open height on close), the host-only `panelState` notification that keeps the
  grown space painted until the shrink lands, `showInFolder` reveal-never-open (macOS packages
  after realpath, behind `system.shell`), and the key rules (code chords, platform-split pin,
  held-Enter guard, IME) with failures logged as id + code and shown in footer or header; plus the
  流转 hand-off (main waits for the Flow picker's floor instead of handing the height back) and the
  Flow picker in the CoreBox renderer (the shared `MetaPanel` card, window-capture keyboard
  ownership, `room` / `floorApplied` window floor and paint, clone-safe payload, footer feedback).
- [global-shortcut-contracts.md](global-shortcut-contracts.md) — the OS-level keys
  `ShortcutModule` registers: defaults written once (`shared/corebox-shortcut.ts`) and migrated
  by value, not by author; what a refused registration means per OS (macOS registers
  non-exclusively and never reports another app holding the key, so ⌥Space conflicts get an
  onboarding hint instead of a detector; Windows refuses held keys); no fallback (a default the
  OS refuses or that loses an in-app conflict leaves CoreBox with no key and one once-per-launch
  notice saying why, naming the winning shortcut when settings labels it; the ⌘E stand-in was
  removed); the effective key every surface prints, the command window's Open CoreBox row
  included (`shortcon:get-binding` / `shortcon:changed` defined once, stale answers dropped, tray
  rebuilt on change; no in-window ⌘E chord); recorder
  modifier names and the off-macOS `Command`/`Option` → `Super`/`Alt` rename; settings status ink.
- [app-semantic-catalog-contracts.md](app-semantic-catalog-contracts.md) — category
  vocabulary: locale-structured alias groups (new language = locale key + rule),
  automatic English pluralization + skip-table discipline, match-needle token
  semantics (bare generic tokens leak), version bump ≠ instant refresh, lift-to-utils
  constraints.
- [app-prior-catalog-maintenance.md](app-prior-catalog-maintenance.md) — monthly
  (30-day) AI refresh SOP, machine-parsed status board (`catalogVersion`,
  `lastReviewedAt`, `nextReviewDueAt`, `reviewCycleDays`, `hotUpdateRepo`),
  negative-control collision checklist, zero-vocabulary-loss commands, signed
  multi-mirror CDN publish (`talex-touch/tuff-app-catalog`) and offline baseline
  sync runbook, and revision log.
- [recommendation-freshness-contracts.md](recommendation-freshness-contracts.md) —
  `installedAt` extension (write-once via conflict-do-nothing, watch-now fallback),
  double-gate freshness predicate, novelty→frecency handoff, the single
  `RECOMMENDATION_SECTION_ORDER` source of truth (also the section render order),
  verifiable-or-absent evidence rules, macOS foreground stays as a dated "last used"
  fact (never a count), cache-invalidation read-guard vs cleanup deletion, exposure
  slice tag rules.
- [recommendation-source-registry-contracts.md](recommendation-source-registry-contracts.md) —
  how a source enters the empty-state grid: capability-vs-standalone registration
  (chosen by which db handle answers), push-in-only registration because
  `<provider> → search-core → recommendation-engine → item-rebuilder` is a real
  cycle, batched rebuild to avoid N+1, source-declared aliases, throw-on-conflict,
  per-source failure isolation.
- [search-hotpath-contracts.md](search-hotpath-contracts.md) — per-keystroke search
  path: token dedup funnels through `addSearchToken` (O(1) WeakMap/Set), per-app
  derivation memoized with a content key that must cover every input field, cached
  arrays are shared read-only references.
- [index-commit-refresh-contracts.md](index-commit-refresh-contracts.md) — how
  background indexing reaches an open CoreBox: per-stream `index-committed`
  notifications in a window the first commit opens and later ones never extend
  (1s; 3s plus `bulk` during a scan or a dense run) while the hub revision still
  moves per commit; renderer refresh backoff (500ms → 2s → 5s), a hidden CoreBox
  holding one pending refresh, same-query reconcile against pre-cap delivered
  ids; app watch events gated by root before health; meta-backed provider health
  count; native file results under the file-index directory rule (pool 150 → 50,
  iCloud Drive exception); linked worktrees below a root kept out of scan, watch,
  subtree reconcile and native results, and evicted by the cleanup sweep;
  enrichment-resume cooldown/cursor, failed text vectors kept in the retry lane, and
  read-failure skip classes.
- [background-task-timeout-contracts.md](background-task-timeout-contracts.md) —
  main-thread liveness: streaming requests default to a fetch-through-EOF
  deadline, caller-owned idle streams opt in explicitly, caller cancellation is
  source-provenanced and cooldown-neutral, protocol completion/cancellation use
  controlled lifecycle methods, native OCR isolated in a persistent Rust
  `tuff-native-ocr` helper with native image resize and one-shot
  utility-process fallback under parent-owned deadlines; macOS translation uses a persistent
  Swift helper with readiness-gated runtime routing and bounded request lifetimes; the local
  embedding helper's priority job queue and in-process asset digest cache; PollingService defaults,
  outbox round budgets, child-process backoff, bounded interactive `waitForIdle()`,
  and `[Perf:EventLoop]` diagnosis.
- [search-charset-and-identity-contracts.md](search-charset-and-identity-contracts.md)
  — charset rules import from search-charset only; SEARCH_KEYWORD_SCHEMA_VERSION
  bump semantics (app auto / file via bound backfill, never through the disk-reading
  worker); gated paged migration pattern; usage identity = source.id everywhere.
- [network-error-classification-contracts.md](network-error-classification-contracts.md)
  — one error belongs to exactly one of transport / timeout / HTTP-status, and
  callers OR the classifiers rather than swapping one in; no blanket `net::err_`
  marker (it claims cancellations and caller bugs); three live error dialects;
  `NetworkTransportError` normalizes at the NetworkService boundary but preserves
  `message` verbatim; classification degrades class → code → message because IPC
  strips identity.

- [file-watcher-subtree-contracts.md](file-watcher-subtree-contracts.md)
  — deep macOS watcher registration without recursive startup enumeration,
  logical/canonical path handling, bounded settled file events, typed subtree
  invalidation, scoped high-water reconciliation, and awaited shutdown; records
  the remaining live-host evidence limits.
- [secret-vault-contracts.md](secret-vault-contracts.md) — CoreApp Secret Vault
  Broker Phase 1: three-tier encryption (`ephemeral` zeroed Buffer, `standard`
  `local-secret` AES-256-GCM under `vault.<id>`, `locked` inner `scrypt` KEK;
  zero OS Keychain / `safeStorage`), sliding-window `StreamSecretRedactor` before
  64 KiB truncation, `spawn(..., { shell: false })` blind command execution,
  workspace-contained `.gitignore`-guarded `.env` writer, on-demand isolated JIT
  prompt window (`setContentProtection(true)`), global Kill-Switch, approval
  isolation independent of `tool-gateway` `full` mode, authenticated loopback
  bridge (`401`/`413`), four zero-plaintext MCP tools, and host-only transport
  SDK.
- [launcher-import-contracts.md](launcher-import-contracts.md) — opt-in
  multi-launcher migration engine (Alfred / Raycast / uTools / Rubick / HapiGo):
  zero startup disk scan, read-only `realpath` + `O_NOFOLLOW` containment with
  10 MiB / 2,000-entry bounds, two-layer secret redaction, honest degraded codes
  for encrypted stores and binary plists, deterministic `launcher:<source>:<hash>`
  idempotency into real plugin targets, host-only typed transport SDK, and
  Settings UI import panel.

## Quality Check

Before committing main-process DB changes:

```bash
cd apps/core-app
grep -rn "schedule([^)]*withSqliteRetry" src/main --include="*.ts" | grep -v test   # must be empty
npm run typecheck:node
npx vitest run src/main/db/
```
