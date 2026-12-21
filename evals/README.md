# Tuff Layer 3: Model-Facing Evals Suite

This directory houses Tuff's **Layer 3 Model-Facing Evals**, modeled on T3 Code's `evals/` layout and Anthropic's Agent Evaluation methodology (`pass@k`, `pass^k`, deterministic code graders, and an optional LLM-as-a-judge interface).

## Why Evals Live Outside Standard PR CI (While Graders & Types Stay in CI)

Live LLM evaluations are non-deterministic, slow, and billable against external API keys. Running live model calls on every PR would introduce flakiness and latency into standard CI.

Instead, we split verification into two clean tiers:

1. **Always-on deterministic CI (zero API cost, zero flakiness):**
   - Strict TypeScript typechecking: `nice -n 10 pnpm exec tsc --noEmit -p evals/tsconfig.json`
   - Grader & runner unit tests (testing BOTH passing transcripts AND adversarial failing transcripts): `nice -n 10 pnpm exec vitest run evals/`
   - Full end-to-end mock harness replay: `nice -n 10 pnpm exec tsx evals/run-all.ts --mock`
2. **On-demand / release-gate live model runs:**
   - Run against OpenAI-compatible, Anthropic, or Gemini endpoints whenever editing model-facing prompts, tool schemas, error projections, handoff envelopes, or context compaction formats.

## Regression Rule ("Fails Before Fix")

Before fixing any model-facing bug (prompt instruction drift, tool schema violation, error-retry loop, handoff amnesia, secret leakage, or long-context rule drop):

1. Add a reproducing case (plus an adversarial `mockScript.fail` transcript matching the observed failure mode) to the relevant suite under `evals/<suite>/cases.ts`.
2. Verify the deterministic grader rejects the adversarial transcript (`grader.test.ts` proves the grader catches the bug).
3. Apply the prompt/schema/runtime fix and re-run both `--mock` and live `--trials <k> --compare <baseline.json> --fail-on-regression`.

## Metrics & Methodology

- **`pass@k`** (unbiased Chen et al. combinatorial estimator `1 - C(n - c, k) / C(n, k)`): measures capability ceiling — probability that at least 1 of `k` sampled trials succeeds.
- **`pass^k`** (`(c / n)^k`): Anthropic's consistency reliability metric — probability that ALL `k` consecutive deployments succeed (`pass^k <= pass@1 <= pass@k`).
- **Cost per pass**: `totalCostUsd / passes`, serialized strictly as `null` (and rendered as `N/A (0 passes)`) when `passes === 0` (never `Infinity` or `NaN`).
- **Cache hit rate**: `cachedInputTokens / inputTokens`.
- **Privacy guarantee**: Persisted JSON reports (`evals/runs/*.json`, gitignored) record ONLY structural telemetry (case IDs, pass/fail booleans, check IDs, sanitized reasons, tool call names/counts, token/latency/cost metrics) — NEVER raw prompts, raw assistant replies, raw tool outputs, credentials, or local user filesystem paths.

## Suites

| Suite | Tuff Source Contract Tested | Cases |
| --- | --- | ---: |
| [`orchestration-mcp-use/`](./orchestration-mcp-use/README.md) | `orchestrator-mcp-tools.ts`, `orchestration-skill-doc.ts`, monotonic ceilings, strict `additionalProperties: false` | 7 |
| [`tool-selection-recovery/`](./tool-selection-recovery/README.md) | `UNIFIED_GATEWAY_TOOL_SPECS` (AST parity-checked) + `tool-error-projection.ts` (`StableToolErrorCode`) | 7 |
| [`worker-ask-approval/`](./worker-ask-approval/README.md) | `tuff_worker_ask`, `tuff_question_withdraw`, `tuff_question_answer`, human-only approval boundary | 7 |
| [`cli-handoff-continuity/`](./cli-handoff-continuity/README.md) | `portable-handoff.ts` (`A -> B -> A` portable/delta handoff, secret redaction, opaque tag stripping) | 7 |
| [`long-context-hygiene/`](./long-context-hygiene/README.md) | `CompressionSnapshot`, `intelligence-token-estimate.ts`, `sensitive-text.ts`, 16–20 turn rule retention | 7 |

## Running Evals

### Zero-cost deterministic mock run (all 5 suites)

```bash
nice -n 10 pnpm exec tsx evals/run-all.ts --mock
```

### Run a single suite with `--mock`, multiple trials, and report export

```bash
nice -n 10 pnpm exec tsx evals/orchestration-mcp-use/run.ts \
  --mock \
  --trials 3 \
  --out evals/runs/orch-baseline.json
```

### Compare a candidate run against a saved baseline

```bash
nice -n 10 pnpm exec tsx evals/orchestration-mcp-use/run.ts \
  --provider anthropic \
  --model claude-sonnet-4-20250514 \
  --trials 3 \
  --out evals/runs/orch-candidate.json \
  --compare evals/runs/orch-baseline.json \
  --fail-on-regression
```

### Live provider environment variables

| Provider | CLI flag | Required env var | Optional env vars |
| --- | --- | --- | --- |
| OpenAI-compatible | `--provider openai` | `OPENAI_API_KEY` | `OPENAI_BASE_URL`, `OPENAI_MODEL` |
| Anthropic | `--provider anthropic` | `ANTHROPIC_API_KEY` | `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL` |
| Gemini | `--provider gemini` | `GEMINI_API_KEY` | `GEMINI_BASE_URL`, `GEMINI_MODEL` |
| Deterministic Mock | `--mock` (or `--mock-fail`) | None | None |

### Run grader & runner unit tests

```bash
nice -n 10 pnpm exec vitest run evals/
nice -n 10 pnpm exec tsc --noEmit -p evals/tsconfig.json
```
