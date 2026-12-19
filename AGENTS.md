# Project Engineering Instructions

Work directly from the user's confirmed scope and the repository's engineering guides. Do not initialize a project task lifecycle or require a workflow CLI.

## Workflow and Knowledge

- Read `docs/engineering/specs/frontend/index.md` or `docs/engineering/specs/main-process/index.md` before editing the corresponding layer, and follow the applicable checklists.
- TuffEx component docs and templates: before editing `apps/tuffex-docs/content/docs/components/` (or demos under `apps/tuffex-docs/app/components/content/demos/`), read `docs/engineering/specs/frontend/tuffex-docs-sync.md` and `docs/engineering/specs/frontend/nexus-docs-templates.md`. For page-level compositions, check the Templates tab (模板套件) first.
- Shared engineering guides live under `docs/engineering/specs/guides/`; product plans remain under `docs/plan-prd/`.
- `docs/comet/` preserves pre-exit requirements, specifications, verification evidence, and delivery records. Keep those records read-only; they do not define the current execution workflow or prove that a new change has passed acceptance.
- Read `docs/engineering/workflow/backlog.md` and the relevant handoff before resuming frozen work. Confirm its current scope and acceptance criteria without changing the historical task record.
- Check the current branch/worktree before writing and verify changed behavior in its actual runtime. Follow the Delivery self-check & Git autonomy rules below for committing, pushing, merging, and releasing.
- Preserve concurrent changes, engineering records, and user configuration. Do not copy local runtime/logs into formal artifacts.

## Branch and merge discipline

- Normal feature, fix, docs, and maintenance work MUST start from `origin/master` on a `task/<type>/<slug>` branch. Do not develop or commit directly on `master` or `stage`.
- Push the task branch and open a pull request into `master`; required checks MUST pass before merging. Direct pushes to protected long-lived branches are not the normal landing path.
- After the PR is merged, delete the task branch only when no active work still depends on it. Release version bumps and beta/stable tags continue to follow `docs/engineering/specs/guides/branch-and-release.md`.

### Delivery self-check & Git autonomy

- **Task branch commit & push (proactive when green)**: On an isolated `task/<type>/<slug>` branch, once implementation and scoped verification pass (typecheck/lint/tests, `git diff --check`, `pnpm check branch-policy` OK, zero secrets or runtime logs staged), agents SHOULD proactively commit (conventional commit) and push the task branch (`git push -u origin task/<type>/<slug>`) without blocking for permission — especially when remote test runners (e.g. `workmac`), CI, or PR review need the pushed ref. Never force-push shared branches or push unverified/broken state.
- **High-impact landing gates (explicit user authorization required)**: Merging into `master` or `stage`, force-pushing, deleting branches others may depend on, and cutting releases/tags (`vX.Y.Z` / `-beta.n` per `docs/engineering/specs/guides/branch-and-release.md`) ALWAYS require explicit user authorization.
- **End-of-task delivery self-check**: Before wrapping up any code/docs task, run this 4-step self-check and either execute the safe step or ask concisely:
  1. **Commit & push**: Self-check whether changes are complete and verified on a `task/<type>/<slug>` branch. If green, proactively commit and push `origin/task/<type>/<slug>`; if WIP, blocked, or on a non-task branch, hold and explain why.
  2. **PR & remote verification**: If remote verification (e.g. `workmac`) or PR updates were requested, run them against the pushed ref; otherwise ask concisely whether to open a PR against `master`.
  3. **Branch convergence & merge**: Once PR checks/reviews are green (or related task branches are ready), proactively ask whether to converge/merge into `master` and clean up merged task branches.
  4. **Release / beta cut**: When user-facing changes have converged on `master`, proactively ask whether to cut a beta (`stage` `--ff-only` catch-up + `-beta.n`) or stable release (`vX.Y.Z` with `notes/update_<version>.{en,zh}.md`).


Project Skill roots are `.omp/skills/`, `.claude/skills/`, and `.agents/skills/`; Codex-specific hooks and rules remain under `.codex/`.

## Shared-machine discipline

Several agents work in this checkout at once on the user's own workstation, next to the user's interactive `pnpm core:dev` instance. On 2026-10-07 that instance lagged 1–2s every few seconds for 28 minutes while agents ran `tsc`, `vitest` and extra Electron instances in parallel (load average 16 on 14 cores).

- Run heavy jobs (`tsc`, `vitest`, builds, isolated Electron instances) with `nice -n 10`; the dev wrapper honours `TUFF_DEV_NICE=10` for isolated instances started through `scripts/dev-electron-wrapper.mjs`.
- Before starting any Electron instance or crash harness, check that the user's dev instance is not running (an `Electron Helper` process whose `--user-data-dir` is the default `@talex-touch/core-app` profile, or a listener on the vite port 5173). If it is, do not start yours.
- One isolated Electron instance per agent at a time; close it as soon as the evidence is captured.

## Runtime invariants

- **The scheduler decides the executor.** A third-party CLI binary (`codex`, `claude`, `omp`) runs only under its own scheduler profile: `profile:cli:codex`, `profile:cli:claude`, `profile:cli:omp`. Any other scheduler, Tuff included, and a run that names no scheduler, handed a model of that CLI only reuses the endpoint the CLI's own config describes (`providers/cli-config-provider.ts`): `~/.codex/config.toml`, `~/.claude/settings.json`, `~/.omp/agent/models.yml`. The model's provider supplies endpoint configuration; it never selects the executor. The built-in Tuff runtime (`pi`) is not a third-party CLI and is outside this rule.
  - Enforced by the `THIRD_PARTY_CLIS` table and `chatStream` in `providers/pi-cli-provider.ts`; locked by `providers/pi-cli-provider.cli-config.test.ts` and `providers/cli-config-provider.test.ts`. Do not add a setting, provider flag, or fallback that lets a non-matching run spawn a CLI binary.
  - Why: a CLI runs its own agent loop and tools outside Tuff's policy, and `codex exec` streams no token deltas. Under the Tuff scheduler the host must own the turn.
  - Meta: a reused endpoint tags each chunk with its own provider id (`codex-config`, `claude-config`, `omp-config`); the pi host records it at stream end, so message meta names the endpoint that answered, not the routed CLI provider.
  - How to apply: keep `metadata.profileId` as the only switch. Any new call site that can reach `PiCliProvider` must carry the scheduler's profile id.

## Standing Audits / Known Issues

Before touching **search / file-indexing / cross-platform** code, read the living audit backlog — it tracks confirmed defects and prioritized risks with `file:line` references so you don't re-discover or re-introduce them:

- **Search & cross-platform audit** → [`docs/engineering/reports/search-crossplatform-audit.md`](docs/engineering/reports/search-crossplatform-audit.md)
  - **B1** (`[x]` in audit): local `EmbeddingGemma 2` page-level PDF (2026-10-11) and image (2026-10-12) write/recall acceptance passed in isolated and dev runtimes, and `LocalKnowledgeEngine` now reuses the same local embedding runtime for hybrid recall; packaged helper release-bundle acceptance remains tracked separately. **B2** completion weighting is fixed (`01546fdea`).
  - **R1**: macOS `arm64` notarized `v2.4.15-beta.13` screenshot/audio/OCR acceptance passed (2026-11-23), Windows/Linux `tuff_native_screenshot.node` & `tuff-native-ocr(.exe)` packaging preservation landed (`#2333`, `9c75810aa`), and the `tuff_native_file_index.node` release build/packaging preservation landed in Wave 0/1 hardening; Windows/Linux packaged screenshot/OCR smoke remains open.
  - **R2** (`[x]` Retired / Out of Scope in audit): macOS Intel (`darwin/x64`) is **no longer supported** — macOS Apple Silicon (`arm64`) only policy decided 2026-12-03 (Windows and Linux remain supported).
  - **R3**: structural materialization eliminated (400k traversal @ 64 MiB) and 25k/100k real libSQL paged reconcile benchmark landed (`#2333`, `9c75810aa`, `fds=1->1`, `parity=OK`); only real large-directory packaged confirmation remains open (`#318`; `#480` already closed).
  - 🟡/🟢 Open arch debt & cleanup: R5, R6, R8, R9 (`AppProvider` persistence converged to `AppIndexPersistenceService` in `#2389`; dev-launch/packaged split re-run, libSQL owner registry & aux mirror retirement open), R12, R13, C6 (R4, R7, R10, R11, C1–C5, C7 closed).
  - B1 note: do not reopen dev write/recall acceptance or reimplement the writer based on the pre-fix 2026-09-18 zero-row baseline; only packaged helper release acceptance remains open.

Keep this list current: when a finding is fixed or invalidated, check it off in the living audit with a reason.

## Standing Maintenance Cadences

- **App Prior & Semantic Catalog (monthly / 30-day cycle)** → [`docs/engineering/specs/main-process/app-prior-catalog-maintenance.md`](docs/engineering/specs/main-process/app-prior-catalog-maintenance.md)
  - Sources of truth: `docs/engineering/specs/main-process/app-prior-catalog-maintenance.md` and `packages/utils/search/app-catalog/catalog-meta.ts` (verify with `pnpm check:app-catalog-freshness`).
  - **AI reminder rule**: Every 30 days (monthly), when the current date is `>= nextReviewDueAt`, proactively remind the user concisely to run the monthly App Prior & Semantic Catalog refresh SOP, publish a signed hot-update to `talex-touch/tuff-app-catalog`, and sync the built-in offline baseline on a `task/chore/app-catalog-refresh-YYYY-MM` branch after user confirmation.
