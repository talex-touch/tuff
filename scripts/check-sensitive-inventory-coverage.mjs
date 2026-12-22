#!/usr/bin/env node
/**
 * Schema-to-Inventory & Secure-Store Prefix Coverage Guard (`L106`).
 *
 * Parses Drizzle SQLite table definitions from `apps/core-app/src/main/db/schema.ts`
 * and secure-store key literals across `apps/core-app/src/main/`, then cross-checks
 * every persistence surface against `docs/engineering/sensitive-data-inventory.json`
 * (or the explicit non-sensitive structural table allowlist). Fails closed (exit 1)
 * if a new table or secure-store prefix bypasses the privacy inventory.
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..')

/**
 * Explicit structural/non-sensitive tables that do not store credentials or private user transcripts
 * (or are covered indirectly by parent domain entries). Any brand-new table added to `schema.ts`
 * MUST either appear in `sensitive-data-inventory.json` or be explicitly classified here.
 */
export const NON_SENSITIVE_OR_INDEX_TABLES = new Set([
  'config',
  'system_config',
  'app_config_entries',
  'files',
  'file_extensions',
  'file_index_progress',
  'scan_progress',
  'keyword_mappings',
  'embeddings',
  'pinned_items',
  'recommendation_cache',
  'usage_logs',
  'usage_trend_daily',
  'item_usage_stats',
  'item_time_stats',
  'contextual_embeddings',
  'plugin_data',
  'telemetry_upload_stats',
  'search_index_meta',
  'search_index_maintenance_progress',
  'search_index_file_maintenance',
  'search_index_pending_commits',
  'search_keyword_postings',
  'downloads',
  'download_tasks',
  'download_chunks',
  'download_history',
  'recommendation_exposure_logs',
  'analytics_report_queue',
  'analytics_events',
  'startup_analytics_events',
  'telemetry_outbox',
  'plugin_feature_usage',
  'clipboard_history_meta',
  'ai_automations',
  'ai_automation_runs',
  'ai_prompt_templates',
  'ai_workflows',
  'ai_workflow_runs',
  'ai_knowledge_documents',
  'ai_knowledge_chunks',
  'intelligence_context_sessions',
  'intelligence_context_items',
  'intelligence_memory_entries',
  'intelligence_memory_tombstones',
  'intelligence_audit_logs',
  'intelligence_quotas',
  'ai_orchestrator_runs',
  'ai_orchestrator_events',
  'ai_orchestrator_run_messages',
  // Existing classified domain/structural baseline tables (ratchet locked at current schema)
  'ai_agent_profiles',
  'ai_import_items',
  'ai_import_revisions',
  'ai_import_scans',
  'ai_import_sources',
  'analytics_snapshots',
  'app_config_migration_state',
  'app_release_notes_state',
  'app_update_attempts',
  'app_update_records',
  'catalog_app_prior_packs',
  'catalog_domain_lexicon_entries',
  'catalog_packs',
  'catalog_state',
  'flow_audit_logs',
  'fx_rates',
  'indexed_source_task_state',
  'intelligence_compression_snapshots',
  'intelligence_context_checkpoints',
  'intelligence_context_package_logs',
  'intelligence_context_turns',
  'intelligence_knowledge_chunks',
  'intelligence_knowledge_documents',
  'intelligence_memory_items',
  'intelligence_workflow_definitions',
  'intelligence_workflow_run_steps',
  'intelligence_workflow_runs',
  'intelligence_workflow_steps',
  'plugin_analytics',
  'query_completions',
  'recommendation_exposure_daily',
  'system_update_state',
  'usage_summary',
  'voice_polish_telemetry',
  'voice_provider_entries',
  'wallpaper_assets',
])

/**
 * Extracts every `sqliteTable('table_name', ...)` table name from a Drizzle schema file.
 */
export function extractDrizzleTableNames(schemaSource) {
  const names = new Set()
  const regex = /\bsqliteTable\s*\(\s*['"]([a-z0-9_]+)['"]/g
  for (const match of schemaSource.matchAll(regex)) {
    names.add(match[1])
  }
  return Array.from(names).sort()
}

/**
 * Extracts static string-literal key prefixes passed to `setSecureStoreValue` / `getSecureStoreValue*`.
 */
export function extractSecureStoreKeyLiterals(source) {
  const prefixes = new Set()
  const regex
    = /\b(?:setSecureStoreValue|getSecureStoreValue|getSecureStoreValueStrict)\s*\([^,]+,\s*['"`]([^'"`${}]+)/g
  for (const match of source.matchAll(regex)) {
    const raw = match[1].trim()
    if (raw.length >= 2) {
      prefixes.add(raw)
    }
  }
  return Array.from(prefixes).sort()
}

function walkTsFiles(dirPath, out = []) {
  if (!fs.existsSync(dirPath))
    return out
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist')
        continue
      walkTsFiles(full, out)
    }
    else if (
      entry.isFile()
      && entry.name.endsWith('.ts')
      && !entry.name.endsWith('.test.ts')
      && !entry.name.endsWith('.d.ts')
    ) {
      out.push(full)
    }
  }
  return out
}

/**
 * Verifies every Drizzle table in `schemaSource` and every secure-store key prefix in `secureStoreKeys`
 * is accounted for in `inventory.entries[].storageLocations` (or the explicit structural allowlist).
 */
export function auditSensitiveInventoryCoverage(input) {
  const inventoryText = (input.inventory.entries ?? [])
    .flatMap(entry => entry.storageLocations ?? [])
    .join('\n')

  const uninventoriedTables = []
  for (const table of input.schemaTables) {
    if (NON_SENSITIVE_OR_INDEX_TABLES.has(table))
      continue
    if (!inventoryText.includes(table)) {
      uninventoriedTables.push(table)
    }
  }

  const uninventoriedSecureStoreKeys = []
  for (const keyPrefix of input.secureStoreKeys) {
    const normalized = keyPrefix.replace(/\.$/, '')
    if (!inventoryText.includes(keyPrefix) && !inventoryText.includes(normalized)) {
      uninventoriedSecureStoreKeys.push(keyPrefix)
    }
  }

  return {
    ok: uninventoriedTables.length === 0 && uninventoriedSecureStoreKeys.length === 0,
    checkedTables: input.schemaTables.length,
    checkedSecureStoreKeys: input.secureStoreKeys.length,
    uninventoriedTables,
    uninventoriedSecureStoreKeys,
  }
}

export function runInventoryCoverageCheck(repoRoot = DEFAULT_REPO_ROOT) {
  const schemaPath = path.join(repoRoot, 'apps/core-app/src/main/db/schema.ts')
  const inventoryPath = path.join(repoRoot, 'docs/engineering/sensitive-data-inventory.json')
  const mainRoot = path.join(repoRoot, 'apps/core-app/src/main')

  const schemaSource = fs.readFileSync(schemaPath, 'utf8')
  const inventory = JSON.parse(fs.readFileSync(inventoryPath, 'utf8'))
  const schemaTables = extractDrizzleTableNames(schemaSource)

  const keySet = new Set()
  for (const file of walkTsFiles(mainRoot)) {
    const src = fs.readFileSync(file, 'utf8')
    if (!src.includes('SecureStoreValue'))
      continue
    for (const key of extractSecureStoreKeyLiterals(src)) {
      keySet.add(key)
    }
  }

  return auditSensitiveInventoryCoverage({
    inventory,
    schemaTables,
    secureStoreKeys: Array.from(keySet).sort(),
  })
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const report = runInventoryCoverageCheck()
  if (!report.ok) {
    console.error('[sensitive-inventory-coverage] FAILED:')
    if (report.uninventoriedTables.length > 0) {
      console.error('  Uninventoried SQLite tables:', report.uninventoriedTables.join(', '))
    }
    if (report.uninventoriedSecureStoreKeys.length > 0) {
      console.error(
        '  Uninventoried secure-store keys:',
        report.uninventoriedSecureStoreKeys.join(', '),
      )
    }
    process.exit(1)
  }
  console.log(
    `[sensitive-inventory-coverage] OK (${report.checkedTables} tables, ${report.checkedSecureStoreKeys} secure-store key prefixes checked)`,
  )
}
