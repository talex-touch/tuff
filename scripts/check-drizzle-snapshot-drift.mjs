#!/usr/bin/env node
/**
 * Stops the drizzle snapshot chain drifting further from the journal (#1303).
 *
 * `drizzle-kit` diffs against the newest snapshot. The newest here is `0014`, written
 * 2025-12-10, while the journal runs to `0037` — so `db:generate`'s first output re-emits
 * every change from the 23 migrations in between, and cannot be committed.
 *
 * Repairing that is a migration-history decision (rebuild each intermediate state, or flatten
 * to a new baseline) and belongs to the maintainer. What does not need a decision is that the
 * gap should not get *bigger* while it waits: every hand-written migration added today widens
 * it silently, and the only symptom is that the generator stays unusable.
 *
 * So this pins the known gap and fails when it grows. It is a ratchet, not a fix: the number
 * below is a debt, and lowering it is the repair.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const META = path.join(REPO_ROOT, 'apps/core-app/resources/db/migrations/meta')

/**
 * Journal indexes with no snapshot, as of 2026-08-11.
 *
 * `0011` and `0012` are not a later deletion — `git log --diff-filter=A` finds no commit that
 * ever added them, and `--diff-filter=D` finds no snapshot deletion at all. The chain was
 * never complete, so there is no lost history to recover before deciding what to do.
 *
 * Raised 24 → 25 on 2026-08-13, deliberately, which is the escape hatch this check offers rather
 * than a way around it. Both `master` and `app-shell-v2` had added a migration numbered `0037`;
 * merging them meant keeping both, so `0037_conversation_messages_composite_pk` was renumbered to
 * `0038`. `app-shell-v2` never carried a snapshot for it — its `meta/` stops at `0014` — so the
 * renumber did not lose one, it moved a gap that already existed.
 *
 * The right repair is `db:generate` against the merged schema, which rebuilds the chain rather
 * than shifting the pin again. That is a separate change: doing it inside a 38-file merge would
 * mix a schema-tooling run with conflict resolutions nobody could review apart.
 *
 * Raised 25 → 28 through 2026-08-28 for the hand-written, upgrade-safe
 * `0039_conversation_sync_tombstones`, `0040_conversation_sync_state_migration`, and
 * `0041_ai_orchestrator_run_retention` migrations in the intentionally snapshotless 0015+ range.
 * This records the three known additions explicitly without pretending the broken snapshot chain
 * has been repaired.
 *
 * Raised 28 → 30 on 2026-09-08 for the hand-written voice insight and detailed recognition
 * record migrations `0042` and `0043`; the snapshot chain remains intentionally untouched.
 *
 * Raised 30 → 31 on 2026-09-09 for `0044_clipboard_retention_expiry`, the hand-written
 * upgrade that adds the expiry column already used by clipboard capture. Its full-chain
 * SQLite regression is in clipboard-retention-expiry-schema.test.ts. This records only
 * that migration's known gap; it does not regenerate or claim to repair snapshot history.
 *
 * Raised 31 → 32 on 2026-09-11 for `0045_voice_polish_telemetry`, the hand-written upgrade that
 * adds the content-free tidy-up telemetry table. Its full-chain SQLite regression is in
 * voice-polish-telemetry-schema.test.ts. This records only that migration's known gap; it does
 * not regenerate or claim to repair snapshot history.
 *
 * Raised 32 → 33 on 2026-09-13 for `0046_voice_provider_entries`, the hand-written upgrade that
 * adds the voice provider catalog pack table. Its full-chain SQLite regression is in
 * voice-provider-entries-schema.test.ts. This records only that migration's known gap; it does
 * not regenerate or claim to repair snapshot history.
 *
 * Raised 33 → 35 on 2026-09-15 while merging `pi-desktop-analysis`, for its two hand-written
 * migrations. Both collided at `0046` with master's `0046_voice_provider_entries` and were
 * renumbered on merge — `0046_folder_projects_native_sessions` → `0047`, and
 * `0047_home_pi_native_sessions` → `0048` — the same renumber-on-merge precedent as the
 * 24 → 25 raise above, which moved an existing gap rather than losing a snapshot. Their
 * full-chain SQLite regressions are in project-native-sessions-schema.test.ts and the Local
 * AI CLI continuation suite. This records the two known additions; it does not regenerate or
 * claim to repair snapshot history.
 *
 * Raised 35 → 36 on 2026-09-21 for `0049_voice_provider_latency`, the hand-written upgrade that
 * adds the provider round-trip column beside the end-to-end recognition duration. Both homes that
 * create the table are pinned by voice-recognition-records-schema.test.ts. This records only that
 * migration's known gap; it does not regenerate or claim to repair snapshot history.
 *
 * Raised 36 → 37 on 2026-09-26 for `0050_voice_recognition_location`, the hand-written
 * upgrade that records whether each attempt actually ran in the cloud or on-device. Primary and
 * auxiliary homes, including existing-profile ALTER paths, are pinned by
 * voice-recognition-records-schema.test.ts. This records only the known gap.
 *
 * Raised 37 → 38 on 2026-09-29 for `0051_usage_execute_events`, the hand-written upgrade that adds
 * the event-id dedupe table and the `usage_logs.event_id` column behind accepted execution
 * counting. Both homes that create the tables — the migration chain and the aux `ensureAuxTables`
 * DDL plus its guarded ALTER — are pinned by usage-execute-events-schema.test.ts. This records
 * only the known gap; it does not regenerate or claim to repair snapshot history.
 *
 * Raised 38 → 39 on 2026-10-05 for the accepted PI workspace migration
 * `0052_conversation_workspaces`: its queue, receipts, attachments and review tables follow the
 * documented hand-written 0015+ policy. Its journal timestamp is the new maximum; the
 * existing-profile migration and aux DDL are covered by the workspace storage contracts.
 * This records that one known addition, not a repaired or regenerated snapshot chain.
 *
 * Raised 39 → 40 on 2026-10-05 for `0053_search_index_document_locators`, the hand-written
 * upgrade that adds nullable FTS rowid/document hashes and durable maintenance cursors to
 * both primary and search homes through their shared migration chain. This records only
 * that migration's known gap; it does not regenerate or repair historical snapshots.
 *
 * Raised 40 → 42 on 2026-10-22 for two hand-written migrations that reached master without
 * raising it: `0054_app_foreground_activity` (2026-10-07), the table of each app's latest
 * frontmost instant, and `0055_search_keyword_postings` (2026-10-21), the size-capped keyword
 * postings and `search_index_meta.doc_id`. index.search-schema.test.ts takes a search home from
 * the pre-0055 chain through 0055; 0054 is a plain CREATE IF NOT EXISTS with no dedicated chain
 * test. This records those two known additions; it does not regenerate or repair historical
 * snapshots.
 *
 * Raised 42 → 43 on 2026-10-31 for `0056_ai_orchestrator_run_messages`, the hand-written
 * main-DB run-message log with per-run sequence keys and cascading run deletion. The real
 * migrated libSQL store tests pin ordering, missing-parent rejection and deletion. This
 * records only the known gap; it does not regenerate or repair historical snapshots.
 *
 * Raised 43 → 44 on 2026-11-28 for `0057_tds_canvas_sessions`, the hand-written primary-DB
 * table storing CoreApp secure-store AES-256-GCM encrypted TDS Design Canvas sessions keyed
 * by SHA-256(conversationId) with LRU `updated_at` indexing and conversation-delete cascade.
 * Real migrated libSQL tests in tds-capture.test.ts and conversation-store.transaction.test.ts
 * pin schema application, encrypted persistence, LRU eviction and deletion cascade. This
 * records only the known gap; it does not regenerate or repair historical snapshots.
 *
 * Raised 44 → 45 on 2026-12-01 for `0058_intelligence_memory_scope_ref`, the hand-written
 * primary-DB migration adding nullable `scope_ref` and `(scope, scope_ref)` index to
 * `intelligence_memory_items` so `workspace`/`project` memories require a canonical scope
 * reference while legacy NULL rows stay fail-closed. Real migrated libSQL tests in
 * intelligence-context-hygiene.migration.test.ts pin pre-0058 upgrade and scope isolation.
 * This records only the known gap; it does not regenerate or repair historical snapshots.
 *
 * Raised 45 → 46 on 2026-12-01 for `0059_secret_vault`, the hand-written primary-DB migration
 * creating `secret_vault_entries` (metadata only, never plaintext) and `secret_vault_audit_logs`
 * for the Secret Vault Broker Phase 1 module. Real migrated libSQL tests in
 * apps/core-app/src/main/modules/secret-vault/secret-vault.test.ts pin full-chain migration,
 * table DDL, unique key_name enforcement, and rollback atomicity. This records only the known
 * gap; it does not regenerate or repair historical snapshots.
 *
 * Raised 46 → 47 on 2026-12-15 for `0060_session_orchestration`, the hand-written primary-DB
 * migration relaxing `local_ai_cli_sessions` conversation uniqueness to composite
 * `(conversation_id, provider)`, extending `conversation_workspaces` with orchestration metadata
 * columns, and creating local-only `orchestration_tasks`, `orchestration_inbox_items`,
 * `orchestration_board_items`, and `orchestration_artifacts`. Real migrated libSQL tests in
 * apps/core-app/src/main/db/session-orchestration-schema.test.ts pin full-chain migration,
 * idempotency, composite uniqueness, task request idempotency, and active board claim conflicts.
 * This records only the known gap; it does not regenerate or repair historical snapshots.
 *
 * Raised 47 → 48 on 2026-12-19 for `0061_local_cli_handoff_watermark`, the hand-written primary-DB
 * migration adding nullable `synced_through_message_seq` to `local_ai_cli_sessions` for per-
 * `(conversationId, provider)` mid-session CLI handoff watermarks (eliminating `A -> B -> A`
 * amnesia). Real migrated libSQL tests in
 * apps/core-app/src/main/db/local-cli-handoff-watermark-schema.test.ts pin full-chain migration,
 * 0060 → 0061 upgrade preservation, and watermark persistence. This records only the known gap;
 * it does not regenerate or repair historical snapshots.
 *
 * Raised 48 → 49 on 2026-12-20 for `0062_app_prior_catalog_packs`, the hand-written primary-DB
 * leaf table storing verified normalized `app-prior-catalog` pack snapshots keyed by
 * `(pack_type, pack_id, pack_version)` with cascading FK from `catalog_packs`. Real migrated
 * libSQL tests in apps/core-app/src/main/modules/catalog/app-prior-catalog.test.ts pin
 * full-chain migration, schema parity, FK cascade, anti-downgrade, and rollback reconstruction.
 * This records only the known gap; it does not regenerate or repair historical snapshots.
 *
 * Raised 49 → 50 on 2026-12-21 for `0063_session_orchestration_v2`, the hand-written primary-DB
 * migration extending `conversation_workspaces` (organization/interaction mode/provider options),
 * `orchestration_tasks` (role/delivered_at/recovery_policy/verification_policy), and `projects`
 * (scripts/tracked_folders/default_thread_env_mode/default_model_selection/auto_pull/icon), and
 * creating local-only `orchestration_context_transfers`, `orchestration_session_worktrees`,
 * `orchestration_schedules`, `orchestration_webhook_deliveries`, `orchestration_output_contracts`,
 * `orchestration_run_group_budgets`, and `orchestration_environments`. Real migrated libSQL tests
 * in apps/core-app/src/main/db/session-orchestration-v2-schema.test.ts pin full-chain migration,
 * idempotency, partial unique indexes, and upgrade preservation. This records only the known gap;
 * it does not regenerate or repair historical snapshots.
 */
export const KNOWN_MISSING_SNAPSHOTS = 50

export function snapshotGap(metaDir = META) {
  const journal = JSON.parse(readFileSync(path.join(metaDir, '_journal.json'), 'utf8'))
  const snapshots = new Set(
    readdirSync(metaDir)
      .filter(name => name.endsWith('_snapshot.json'))
      .map(name => name.slice(0, 4)),
  )

  const missing = journal.entries
    .map(entry => String(entry.idx).padStart(4, '0'))
    .filter(index => !snapshots.has(index))

  return { journalEntries: journal.entries.length, snapshots: snapshots.size, missing }
}

function main() {
  const { journalEntries, snapshots, missing } = snapshotGap()

  if (missing.length > KNOWN_MISSING_SNAPSHOTS) {
    console.error(
      `[check-drizzle-snapshot-drift] ${missing.length} journal entries have no snapshot, up from ${KNOWN_MISSING_SNAPSHOTS}.\n`
      + `  journal: ${journalEntries}  snapshots: ${snapshots}\n`
      + `  newly unbacked: ${missing.slice(KNOWN_MISSING_SNAPSHOTS).join(', ')}\n\n`
      + 'A migration was added by hand without advancing the snapshot chain, which pushes\n'
      + 'drizzle-kit\'s diff baseline further from reality (#1303). Either write the snapshot\n'
      + 'alongside the migration, or raise the pinned number deliberately and say why.',
    )
    process.exit(1)
  }

  if (missing.length < KNOWN_MISSING_SNAPSHOTS) {
    console.error(
      `[check-drizzle-snapshot-drift] only ${missing.length} entries lack a snapshot, down from ${KNOWN_MISSING_SNAPSHOTS}.\n`
      + 'The debt shrank — lower KNOWN_MISSING_SNAPSHOTS so the ratchet holds the new floor.',
    )
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href)
  main()
