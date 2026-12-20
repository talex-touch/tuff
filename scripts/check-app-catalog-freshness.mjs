#!/usr/bin/env node
/**
 * Checks freshness and metadata consistency for the App Prior & Semantic Catalog.
 *
 * Sources:
 * - docs/engineering/specs/main-process/app-prior-catalog-maintenance.md (required)
 * - packages/utils/search/app-catalog/catalog-meta.ts (verified for parity when present)
 *
 * Behavior:
 * - Structural errors, invalid dates, or doc <-> code metadata drift always exit 1.
 * - When `today >= nextReviewDueAt`, emits a clear `[CatalogRefreshDue]` warning:
 *   - Default mode exits 0 (non-blocking for unrelated PRs).
 *   - `--strict` mode exits 1 (for scheduled monthly CI reminders).
 * - `--today YYYY-MM-DD` overrides today's UTC date for deterministic testing.
 * - `--self-test` executes built-in verification fixtures.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAINTENANCE_DOC_REL = 'docs/engineering/specs/main-process/app-prior-catalog-maintenance.md'
const CATALOG_META_REL = 'packages/utils/search/app-catalog/catalog-meta.ts'
const DEFAULT_HOT_UPDATE_REPO = 'talex-touch/tuff-app-catalog'
const MS_PER_DAY = 86_400_000
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function parseIsoDateToUtcMs(value) {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  const match = ISO_DATE_RE.exec(trimmed)
  if (!match)
    return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utcMs = Date.UTC(year, month - 1, day)
  const roundTrip = new Date(utcMs)
  if (
    roundTrip.getUTCFullYear() !== year
    || roundTrip.getUTCMonth() !== month - 1
    || roundTrip.getUTCDate() !== day
  ) {
    return null
  }
  return utcMs
}

export function addUtcDays(isoDate, days) {
  const baseMs = parseIsoDateToUtcMs(isoDate)
  if (baseMs === null || !Number.isInteger(days))
    return null
  return new Date(baseMs + days * MS_PER_DAY).toISOString().slice(0, 10)
}

export function diffUtcDays(fromIsoDate, toIsoDate) {
  const fromMs = parseIsoDateToUtcMs(fromIsoDate)
  const toMs = parseIsoDateToUtcMs(toIsoDate)
  if (fromMs === null || toMs === null)
    return null
  return Math.round((toMs - fromMs) / MS_PER_DAY)
}

function stripCellDecorations(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^`+/, '')
    .replace(/`+$/, '')
    .trim()
}

export function parseMaintenanceDocMeta(markdown) {
  const fields = {
    catalogVersion: null,
    revision: null,
    lastReviewedAt: null,
    nextReviewDueAt: null,
    reviewCycleDays: null,
    hotUpdateRepo: null,
  }

  for (const line of String(markdown ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|'))
      continue
    const cells = trimmed.slice(1, -1).split('|').map(cell => cell.trim())
    if (cells.length < 2)
      continue
    const keyCell = cells[0]
    const valueCell = stripCellDecorations(cells[1])
    if (!valueCell || /^[-:]+$/.test(valueCell))
      continue

    if (/\bcatalogVersion\b/.test(keyCell)) {
      const numMatch = /^v?(\d+)\b/i.exec(valueCell)
      if (numMatch)
        fields.catalogVersion = Number(numMatch[1])
    }
    else if (/\brevision\b/.test(keyCell)) {
      fields.revision = valueCell
    }
    else if (/\blastReviewedAt\b/.test(keyCell)) {
      fields.lastReviewedAt = valueCell
    }
    else if (/\bnextReviewDueAt\b/.test(keyCell)) {
      fields.nextReviewDueAt = valueCell
    }
    else if (/\breviewCycleDays\b/.test(keyCell)) {
      const numMatch = /^(\d+)\b/.exec(valueCell)
      if (numMatch)
        fields.reviewCycleDays = Number(numMatch[1])
    }
    else if (/\bhotUpdateRepo\b/.test(keyCell)) {
      fields.hotUpdateRepo = valueCell.split(/\s+/)[0]
    }
  }

  return fields
}

export function parseCatalogMetaTs(source) {
  const text = String(source ?? '')
  const constants = new Map()

  const stringConstRe = /\bconst\s+([A-Z0-9_]+)\s*(?::[^=]+)?=\s*['"]([^'"]+)['"]/g
  for (const match of text.matchAll(stringConstRe)) {
    constants.set(match[1], match[2])
  }

  const numberConstRe = /\bconst\s+([A-Z0-9_]+)\s*(?::[^=]+)?=\s*(\d+)\b/g
  for (const match of text.matchAll(numberConstRe)) {
    constants.set(match[1], Number(match[2]))
  }

  function extractStringProp(propName) {
    const literalRe = new RegExp(`\\b${propName}\\s*:\\s*['"]([^'"]+)['"]`)
    const literalMatch = literalRe.exec(text)
    if (literalMatch)
      return literalMatch[1].trim()

    const identRe = new RegExp(`\\b${propName}\\s*:\\s*([A-Z0-9_]+)\\b`)
    const identMatch = identRe.exec(text)
    if (identMatch && typeof constants.get(identMatch[1]) === 'string')
      return constants.get(identMatch[1]).trim()

    return null
  }

  function extractNumberProp(propName, fallbackConstName) {
    const literalRe = new RegExp(`\\b${propName}\\s*:\\s*(\\d+)\\b`)
    const literalMatch = literalRe.exec(text)
    if (literalMatch)
      return Number(literalMatch[1])

    const identRe = new RegExp(`\\b${propName}\\s*:\\s*([A-Z0-9_]+)\\b`)
    const identMatch = identRe.exec(text)
    if (identMatch && typeof constants.get(identMatch[1]) === 'number')
      return constants.get(identMatch[1])

    if (fallbackConstName && typeof constants.get(fallbackConstName) === 'number')
      return constants.get(fallbackConstName)

    return null
  }

  return {
    catalogVersion: extractNumberProp('catalogVersion', 'APP_PRIOR_CATALOG_VERSION'),
    revision: extractStringProp('revision'),
    lastReviewedAt: extractStringProp('lastReviewedAt'),
    nextReviewDueAt: extractStringProp('nextReviewDueAt'),
    reviewCycleDays: extractNumberProp('reviewCycleDays', 'APP_PRIOR_CATALOG_REVIEW_CYCLE_DAYS'),
  }
}

function validateMetaBlock(label, meta, errors) {
  if (!meta.lastReviewedAt || parseIsoDateToUtcMs(meta.lastReviewedAt) === null) {
    errors.push(`${label}: missing or invalid ISO date for lastReviewedAt (${JSON.stringify(meta.lastReviewedAt)}).`)
  }
  if (!meta.nextReviewDueAt || parseIsoDateToUtcMs(meta.nextReviewDueAt) === null) {
    errors.push(`${label}: missing or invalid ISO date for nextReviewDueAt (${JSON.stringify(meta.nextReviewDueAt)}).`)
  }
  if (!Number.isInteger(meta.reviewCycleDays) || meta.reviewCycleDays <= 0) {
    errors.push(`${label}: missing or invalid positive integer for reviewCycleDays (${JSON.stringify(meta.reviewCycleDays)}).`)
  }

  if (
    meta.lastReviewedAt
    && meta.nextReviewDueAt
    && Number.isInteger(meta.reviewCycleDays)
    && meta.reviewCycleDays > 0
    && parseIsoDateToUtcMs(meta.lastReviewedAt) !== null
    && parseIsoDateToUtcMs(meta.nextReviewDueAt) !== null
  ) {
    const expectedDueAt = addUtcDays(meta.lastReviewedAt, meta.reviewCycleDays)
    if (expectedDueAt !== meta.nextReviewDueAt) {
      errors.push(
        `${label}: nextReviewDueAt (${meta.nextReviewDueAt}) does not equal lastReviewedAt (${meta.lastReviewedAt}) + ${meta.reviewCycleDays} days (expected ${expectedDueAt}).`,
      )
    }
  }
}

export function evaluateFreshness({ maintenanceDoc, catalogMeta, today, strict = false }) {
  const errors = []

  if (parseIsoDateToUtcMs(today) === null) {
    errors.push(`Invalid --today date "${today}". Expected valid YYYY-MM-DD.`)
  }

  validateMetaBlock(MAINTENANCE_DOC_REL, maintenanceDoc, errors)

  if (catalogMeta) {
    validateMetaBlock(CATALOG_META_REL, catalogMeta, errors)

    for (const field of ['lastReviewedAt', 'nextReviewDueAt', 'reviewCycleDays']) {
      if (
        maintenanceDoc[field] !== null
        && catalogMeta[field] !== null
        && maintenanceDoc[field] !== catalogMeta[field]
      ) {
        errors.push(
          `Metadata drift on "${field}": ${MAINTENANCE_DOC_REL} has ${JSON.stringify(maintenanceDoc[field])}, but ${CATALOG_META_REL} has ${JSON.stringify(catalogMeta[field])}.`,
        )
      }
    }

    for (const optionalField of ['catalogVersion', 'revision']) {
      if (
        maintenanceDoc[optionalField] !== null
        && catalogMeta[optionalField] !== null
        && maintenanceDoc[optionalField] !== catalogMeta[optionalField]
      ) {
        errors.push(
          `Metadata drift on "${optionalField}": ${MAINTENANCE_DOC_REL} has ${JSON.stringify(maintenanceDoc[optionalField])}, but ${CATALOG_META_REL} has ${JSON.stringify(catalogMeta[optionalField])}.`,
        )
      }
    }
  }

  if (errors.length > 0) {
    return {
      status: 'error',
      exitCode: 1,
      errors,
      daysUntilDue: null,
      daysOverdue: null,
    }
  }

  const daysUntilDue = diffUtcDays(today, maintenanceDoc.nextReviewDueAt)
  const isDue = daysUntilDue <= 0
  const daysOverdue = isDue ? -daysUntilDue : 0

  return {
    status: isDue ? 'due' : 'fresh',
    exitCode: isDue && strict ? 1 : 0,
    errors: [],
    daysUntilDue,
    daysOverdue,
  }
}

function parseCliArgs(argv) {
  let strict = false
  let selfTest = false
  let help = false
  let today = new Date().toISOString().slice(0, 10)

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') {
      continue
    }
    else if (arg === '--strict') {
      strict = true
    }
    else if (arg === '--self-test') {
      selfTest = true
    }
    else if (arg === '--help' || arg === '-h') {
      help = true
    }
    else if (arg === '--today') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --today (expected YYYY-MM-DD).')
      }
      today = next
      i += 1
    }
    else if (arg.startsWith('--today=')) {
      today = arg.slice('--today='.length)
    }
    else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return { strict, selfTest, help, today }
}

function printUsage() {
  console.log([
    'Usage: node scripts/check-app-catalog-freshness.mjs [options]',
    '',
    'Options:',
    '  --strict               Exit with status 1 when today >= nextReviewDueAt (monthly CI mode)',
    '  --today YYYY-MM-DD     Override today\'s UTC date for deterministic checks',
    '  --self-test            Run built-in parser and policy fixtures',
    '  -h, --help             Show this help message',
  ].join('\n'))
}

function runSelfTest() {
  const sampleMd = [
    '| Field | Value |',
    '| --- | --- |',
    '| `catalogVersion` | `1` |',
    '| `revision` | `2026-12` |',
    '| `lastReviewedAt` | `2026-12-19` |',
    '| `nextReviewDueAt` | `2027-01-18` |',
    '| `reviewCycleDays` | `30` |',
    '| `hotUpdateRepo` | `talex-touch/tuff-app-catalog` |',
  ].join('\n')

  const sampleTs = [
    'export const APP_PRIOR_CATALOG_VERSION = 1',
    'export const APP_PRIOR_CATALOG_META = {',
    '  schemaVersion: 1,',
    '  catalogVersion: APP_PRIOR_CATALOG_VERSION,',
    '  revision: \'2026-12\',',
    '  lastReviewedAt: \'2026-12-19\',',
    '  reviewCycleDays: 30,',
    '  nextReviewDueAt: \'2027-01-18\',',
    '}',
  ].join('\n')

  const parsedMd = parseMaintenanceDocMeta(sampleMd)
  const parsedTs = parseCatalogMetaTs(sampleTs)

  const cases = [
    {
      name: 'fresh date exits 0 in strict mode',
      run: () => evaluateFreshness({ maintenanceDoc: parsedMd, catalogMeta: parsedTs, today: '2026-12-19', strict: true }),
      assert: r => r.status === 'fresh' && r.exitCode === 0 && r.daysUntilDue === 30,
    },
    {
      name: 'due-today date warns and exits 0 in default mode',
      run: () => evaluateFreshness({ maintenanceDoc: parsedMd, catalogMeta: parsedTs, today: '2027-01-18', strict: false }),
      assert: r => r.status === 'due' && r.exitCode === 0 && r.daysOverdue === 0,
    },
    {
      name: 'overdue date warns and exits 0 in default mode',
      run: () => evaluateFreshness({ maintenanceDoc: parsedMd, catalogMeta: parsedTs, today: '2027-02-01', strict: false }),
      assert: r => r.status === 'due' && r.exitCode === 0 && r.daysOverdue === 14,
    },
    {
      name: 'overdue date exits 1 in strict mode',
      run: () => evaluateFreshness({ maintenanceDoc: parsedMd, catalogMeta: parsedTs, today: '2027-02-01', strict: true }),
      assert: r => r.status === 'due' && r.exitCode === 1 && r.daysOverdue === 14,
    },
    {
      name: 'doc <-> catalog-meta.ts drift exits 1 even without strict',
      run: () => evaluateFreshness({
        maintenanceDoc: parsedMd,
        catalogMeta: { ...parsedTs, nextReviewDueAt: '2027-01-20', reviewCycleDays: 32 },
        today: '2026-12-19',
        strict: false,
      }),
      assert: r => r.status === 'error' && r.exitCode === 1 && r.errors.some(e => e.includes('Metadata drift')),
    },
    {
      name: 'bad calendar date is rejected',
      run: () => evaluateFreshness({ maintenanceDoc: parsedMd, catalogMeta: null, today: '2027-02-30', strict: false }),
      assert: r => r.status === 'error' && r.exitCode === 1,
    },
    {
      name: 'arithmetic mismatch between lastReviewedAt + cycle and nextReviewDueAt is rejected',
      run: () => evaluateFreshness({
        maintenanceDoc: { ...parsedMd, nextReviewDueAt: '2027-01-25' },
        catalogMeta: null,
        today: '2026-12-19',
        strict: false,
      }),
      assert: r => r.status === 'error' && r.exitCode === 1 && r.errors.some(e => e.includes('does not equal')),
    },
  ]

  let failures = 0
  for (const testCase of cases) {
    const result = testCase.run()
    const ok = testCase.assert(result)
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${testCase.name}`)
    if (!ok) {
      failures += 1
      console.error(`     got: ${JSON.stringify(result)}`)
    }
  }

  return failures === 0 ? 0 : 1
}

function main() {
  let options
  try {
    options = parseCliArgs(process.argv.slice(2))
  }
  catch (error) {
    console.error(`[CatalogFreshnessError] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }

  if (options.help) {
    printUsage()
    process.exit(0)
  }

  if (options.selfTest) {
    process.exit(runSelfTest())
  }

  const maintenanceDocPath = path.join(ROOT, MAINTENANCE_DOC_REL)
  if (!existsSync(maintenanceDocPath)) {
    console.error(`[CatalogFreshnessError] Missing required maintenance handbook: ${MAINTENANCE_DOC_REL}`)
    process.exit(1)
  }

  const maintenanceDoc = parseMaintenanceDocMeta(readFileSync(maintenanceDocPath, 'utf8'))

  const catalogMetaPath = path.join(ROOT, CATALOG_META_REL)
  const hasCatalogMeta = existsSync(catalogMetaPath)
  const catalogMeta = hasCatalogMeta ? parseCatalogMetaTs(readFileSync(catalogMetaPath, 'utf8')) : null

  const evaluation = evaluateFreshness({
    maintenanceDoc,
    catalogMeta,
    today: options.today,
    strict: options.strict,
  })

  if (evaluation.status === 'error') {
    console.error('[CatalogFreshnessError] App Prior Catalog metadata validation failed:')
    for (const err of evaluation.errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }

  const versionTag = maintenanceDoc.catalogVersion !== null
    ? `v${maintenanceDoc.catalogVersion}${maintenanceDoc.revision ? ` (${maintenanceDoc.revision})` : ''}`
    : (maintenanceDoc.revision ?? 'unknown')
  const repoTag = maintenanceDoc.hotUpdateRepo ?? DEFAULT_HOT_UPDATE_REPO
  const metaSyncNote = hasCatalogMeta
    ? `${CATALOG_META_REL}: in sync`
    : `${CATALOG_META_REL}: absent (skipped)`

  if (evaluation.status === 'due') {
    const overdueSummary = evaluation.daysOverdue === 0
      ? `due today (${options.today})`
      : `overdue by ${evaluation.daysOverdue} day(s) as of ${options.today}`
    console.warn(
      `[CatalogRefreshDue] App Prior & Semantic Catalog ${versionTag} refresh is ${overdueSummary} `
      + `(lastReviewedAt=${maintenanceDoc.lastReviewedAt}, nextReviewDueAt=${maintenanceDoc.nextReviewDueAt}, `
      + `reviewCycleDays=${maintenanceDoc.reviewCycleDays}; ${metaSyncNote}).`,
    )
    console.warn(
      `[CatalogRefreshDue] Follow ${MAINTENANCE_DOC_REL} to run the 8-step monthly AI refresh SOP and publish a signed update to ${repoTag}.`,
    )
    if (options.strict) {
      console.error('[CatalogRefreshDue] Failing because --strict was specified.')
    }
    process.exit(evaluation.exitCode)
  }

  console.log(
    `[CatalogFreshnessOK] App Prior & Semantic Catalog ${versionTag} is fresh as of ${options.today} `
    + `(${evaluation.daysUntilDue} day(s) until ${maintenanceDoc.nextReviewDueAt}; `
    + `lastReviewedAt=${maintenanceDoc.lastReviewedAt}, reviewCycleDays=${maintenanceDoc.reviewCycleDays}; ${metaSyncNote}).`,
  )
  process.exit(0)
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectExecution) {
  main()
}
