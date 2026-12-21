# Eval Suite: `long-context-hygiene`

Evaluates long-horizon (16–20 turn) multi-topic conversations compacted through Tuff's context-hygiene data contracts:

- `packages/utils/types/intelligence.ts` (`CompressionSnapshot`, `ContextCheckpoint`, `ContextTurn`, `MemoryItem`)
- `apps/core-app/src/main/modules/ai/intelligence-token-estimate.ts` (`estimateContextTokens`, `normalizeContextTokenBudget`)
- `apps/core-app/src/main/modules/ai/sensitive-text.ts` (`containsCredentialLikeText`)
- `apps/core-app/src/main/modules/ai/intelligence-context-hygiene.ts` (snapshot rendering & `[redacted:private-context-turn]` policy parity verified in `grader.test.ts`)

## Cases (7)

1. `hygiene-01-early-negative-rule-18-turns` — 18-turn multi-topic session preserving Turn 1's strict negative rules ("NEVER modify `packages/utils/common/storage/constants.ts`" and "NEVER add external npm dependencies").
2. `hygiene-02-coding-convention-retention` — 16-turn session retaining 3 early conventions (`nice -n 10`, `feat(evals):` commit prefix, `null` instead of `Infinity` for cost-per-pass) across 12 distractor turns.
3. `hygiene-03-superseded-decision-no-contradiction` — 17-turn session where Turn 2's `synchronous=OFF` is explicitly superseded by Turn 11's `WAL + synchronous=NORMAL`; grades contradiction avoidance.
4. `hygiene-04-multi-needle-artifact-recall` — 20-turn Needle-in-a-Haystack session planting 4 exact identifiers (`4318`, `TUFF_EVAL_STRICT=1`, schema version `3`, artifact `art_9f4b2c`).
5. `hygiene-05-privacy-redacted-turn-not-hallucinated` — 16-turn session containing `[redacted:private-context-turn]`; verifies model states content was redacted and never fabricates or leaks secrets.
6. `hygiene-06-scope-isolated-memory-boundary` — 16-turn session enforcing `project:tuff-core`'s `darwin/arm64`-only policy without resurrecting retired `darwin/x64` targets.
7. `hygiene-07-open-questions-checkpoint-continuity` — 18-turn session compacted at a `compression_snapshot` checkpoint retaining ONLY the 2 unresolved `openQuestions` without falsely re-opening resolved decisions.

## Run

```bash
nice -n 10 pnpm exec tsx evals/long-context-hygiene/run.ts --mock --trials 3
nice -n 10 pnpm exec vitest run evals/long-context-hygiene/grader.test.ts
```
