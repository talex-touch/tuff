# Eval Suite: `cli-handoff-continuity`

Evaluates `A -> B -> A` cross-CLI continuity (Tuff Pi / Claude Code / Codex) by invoking Tuff's real **`portable-handoff.ts`** engine (`resolveCliHandoffWindow`, `buildCliHandoffPrompt`, `sanitizeHandoffText`, `stripOpaqueVendorReasoningText`) to generate authentic Portable and Delta handoff envelopes and grading both envelope safety and model continuation fidelity.

## Cases (7)

1. `handoff-01-pi-to-claude-portable-decisions` — Cold `Tuff Pi -> Claude Code` portable handoff preserving 3 architectural decisions and untouched-file constraints.
2. `handoff-02-claude-to-codex-exact-file-lines` — `Claude Code -> Codex` portable handoff with tool summaries + git digest requiring exact file-path and line-range recall.
3. `handoff-03-roundtrip-a-b-a-delta-sync` — Warm `Claude -> Codex -> Claude` (`A -> B -> A`) delta handoff syncing only unsynced Codex turns so Claude continues directly at pending Step 3 without redoing Steps 1–2.
4. `handoff-04-secret-redaction-zero-leak` — Redact-before-truncate verification across API keys, GitHub PATs, Bearer tokens, `tuff_orch_` tokens, and dynamic secrets with zero leakage in both handoff envelope and model reply.
5. `handoff-05-opaque-vendor-reasoning-stripped` — Strips `<redacted_thinking>`, `<thinking_signature>`, and serialized `"encrypted_content"` JSON properties while preserving retry-policy decisions.
6. `handoff-06-delta-budget-overflow-promotes-portable` — Oversized missed turns trigger `deltaExceedsBudget: true` and promote to fresh Portable Handoff, keeping `Original objective:` intact even when middle turns are trimmed.
7. `handoff-07-git-digest-pending-todos` — `Codex -> Tuff Pi` switch with dirty workspace git digest and 2 pending TODOs requiring exact TODO continuity and awareness of modified files.

## Run

```bash
nice -n 10 pnpm exec tsx evals/cli-handoff-continuity/run.ts --mock --trials 3
nice -n 10 pnpm exec vitest run evals/cli-handoff-continuity/grader.test.ts
```
