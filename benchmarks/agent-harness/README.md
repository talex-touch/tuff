# Tuff Controlled-Variable Agent Harness Benchmark (Layer 4)

Controlled-variable, state-verified evaluation of coding-agent harnesses — **holding the LLM constant while varying the harness** (`tuff-pi`, `claude`, `codex`, `pi`, `omp`, and deterministic mocks) across identical isolated git sandboxes.

Modeled on **FrontierHarness** (controlled-variable harness benchmarking, Pareto Frontier & Harness Tax) and compatible with **Terminal-Bench 2 / Harbor** (`task.toml`, `instruction.md`, `tests/test.sh`, `reward.txt`, ATIF trajectory JSON, and legacy `task.yaml`).

## Methodology

1. **Controlled variable = the harness**: pin `--model <provider/model>` (or `--model-map` when CLIs spell the same model differently) so differences in pass rate, token spend, cache hit rate, tool error rate, and wall-clock time come from harness engineering (system prompt, tool schema design, KV-cache prefix hygiene, error projection, truncation, loop orchestration), not from model strength.
2. **State-based hidden verification**: every trial starts in a fresh `mkdtemp` git repository with a deterministic fixture commit. Hidden verifier scripts are materialized in a *separate* temp directory **only after the agent exits** — the agent can neither read nor modify them, and its prose answer is never trusted.
3. **Reliability (`pass@1`, `pass@k`, `pass^k`)**:
   - `pass@1`: mean per-task pass rate `c / n`.
   - `pass@k`: unbiased estimator `1 - C(n - c, k) / C(n, k)` (at least one of `k` tries succeeds).
   - `pass^k`: unbiased estimator `C(c, k) / C(n, k)` (all `k` tries succeed — the reliability users actually experience).
4. **Pareto Frontier & Harness Tax**:
   - **Cost per Pass** = `Σ costUsd / Σ passes` (retries and failed trials count; `null` when 0 passes or cost is unknown).
   - **Harness Tax** = `(metric of harness) / (metric of baseline harness)` on the same tasks & model (cost multiplier, token multiplier, wall-clock multiplier, Δ `pass@1`). A harness with a `3.0×` cost tax spends 3× as much to deliver one passing solution.
   - **Pareto optimality**: a harness is marked `paretoOptimal` when no other harness achieves `≥ pass@1` at `≤ costPerPassUsd` (with at least one strict improvement), and `paretoOptimalTime` on `(pass@1, medianWallClockMs)`. Zero-pass harnesses are never Pareto-optimal.
5. **Strict privacy**: reports (`report.json`, `report.md`, `report.html`) and ATIF trajectories store **only** structural metadata (event kinds, tool names, byte counts, token/cost counts, repo-relative diff stats, redacted verifier status). Prompt text, assistant text, tool arguments/outputs, secrets, and local user paths are never persisted.

## Task Suite (12 Self-Contained Tasks)

All 12 tasks run on plain Node ESM with erasable TypeScript (zero npm install inside sandboxes), and CI tests (`sandbox.test.ts`) verify that **0/12 pass untouched** and **12/12 pass with their oracle solutions**:

| Category | Tasks |
| --- | --- |
| `bugfix` | `bugfix-utf16-truncate`, `bugfix-coalescer-ordering`, `bugfix-cache-key-canonical` |
| `refactor` | `refactor-extract-shared-module`, `refactor-callback-to-abortsignal`, `refactor-split-config-schema` |
| `feature` | `feature-keyset-pagination`, `feature-ring-buffer`, `feature-redact-before-truncate` |
| `tooling` | `tooling-esm-exports`, `tooling-circular-dependency`, `tooling-merge-conflict-json` |

## Usage

Always prefix heavy runs with `nice -n 10` on shared developer workstations (`AGENTS.md`).

```bash
# List all built-in tasks
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts --list-tasks

# Offline smoke / Pareto + Harness Tax demo (real temp git sandboxes, 0 LLM cost)
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
  --harness mock:oracle-lean,mock:oracle-bloated,mock:baseline-noop \
  --trials 2 --tasks 4

# Exercise Tuff's real in-process Pi agent loop offline (oracle model client)
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
  --harness tuff-pi --model oracle --tasks 4

# Controlled-variable live run holding the same model across harnesses
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
  --harness tuff-pi,claude,codex,pi \
  --model anthropic/claude-sonnet-4-5 \
  --model-map claude=claude-sonnet-4-5,pi=anthropic/claude-sonnet-4-5 \
  --trials 3 --tasks all \
  --baseline tuff-pi \
  --out benchmarks/agent-harness/runs/sonnet-4-5/report.json \
  --html-out benchmarks/agent-harness/runs/sonnet-4-5/pareto.html

# Compare against a baseline run and fail on regression
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
  --harness tuff-pi --model anthropic/claude-sonnet-4-5 --trials 3 --tasks all \
  --compare benchmarks/agent-harness/runs/baseline/report.json \
  --fail-on-regression
```

Outputs are written to `benchmarks/agent-harness/runs/<timestamp>/` (gitignored except `.gitignore`):
- `report.json`: machine-readable `BenchmarkReport` (`schemaVersion: 1`).
- `report.md`: Markdown leaderboard, Harness Tax table, and per-task matrix.
- `report.html`: self-contained standalone HTML report with inline SVG Pareto scatter plots (Pass Rate vs Cost per Pass & Pass Rate vs Median Time) and a sortable table — zero external CDN dependencies.

## Harbor & Terminal-Bench Interoperability

Export Tuff's tasks into Harbor directories (`task.toml`, `instruction.md`, `environment/Dockerfile`, `environment/workspace/`, `solution/solve.sh`, `tests/test.sh`):

```bash
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts --export-harbor /tmp/tuff-harbor-tasks --tasks all
```

Import external Harbor (`task.toml`) or legacy Terminal-Bench (`task.yaml`) tasks and run them with any Tuff harness adapter:

```bash
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
  --import-harbor /path/to/harbor-tasks \
  --harness tuff-pi,claude --model anthropic/claude-sonnet-4-5 --trials 1
```

Programmatic Harbor / ATIF conversions live in [`adapters/harbor-adapter.ts`](adapters/harbor-adapter.ts):
- `exportHarborTasks` / `importHarborTasks`
- `toAtifTrajectory` (ATIF v1.x structural trajectory JSON — zero prompt/output text)
- `toHarborTrialResult` / `fromHarborTrialResult` (Harbor `result.json` metrics conversion)

## Token Accounting Alignment

All adapters normalize prompt tokens to the **same additive definition** so cache hit rate (`cacheReadTokens / promptTokens`) is apples-to-apples:
- **`tuff-pi` (`@earendil-works/pi-ai`)**: `promptTokens = input + cacheRead + cacheWrite`.
- **`claude` (`--output-format stream-json`)**: matches `claude-stream-json.ts` — `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`; reads `total_cost_usd`.
- **`codex` (`exec --json`)**: matches `codex-exec-json.ts` — OpenAI `input_tokens` already includes `cached_input_tokens`.
- **`pi` / `omp` (`--mode json`)**: matches `pi-cli-runtime.ts` — `input + cacheRead + cacheWrite` and `cost.total`.

## Tests

```bash
nice -n 10 pnpm exec vitest run benchmarks/agent-harness/
```
