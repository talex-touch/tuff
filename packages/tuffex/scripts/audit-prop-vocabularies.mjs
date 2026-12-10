/**
 * Inventories the string vocabularies behind `size`, `status`, `tone`, `variant`,
 * and `validation` props across TuffEx components.
 *
 * Default mode is report-only. Pass `--strict` to fail if:
 *   1. Any component mixes two spellings of the same size tier (`sm`/`small`, etc.).
 *   2. Any migrated core component drifts outside canonical `TxSize`, `TxTone`,
 *      `TxVariant`, or `TxValidationState` vocabularies.
 *   3. Any migrated core component accepts `TxLegacy*` / `Tx*Input` without invoking
 *      its corresponding `normalizeTx*` runtime normalizer.
 *   4. Any Kumo-aligned Layout Kit / core surface component omits `TX_*_VARIANTS`
 *      or `TX_*_DEFAULTS` exports.
 *
 * Usage:
 *   pnpm -C packages/tuffex audit:vocab
 *   pnpm -C packages/tuffex audit:vocab -- --strict
 *   pnpm -C packages/tuffex audit:vocab:self-test
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const componentsRoot = join(scriptDir, '..', 'packages', 'components', 'src')

export const CANONICAL_SIZES = new Set(['xs', 'sm', 'md', 'lg'])
export const CANONICAL_TONES = new Set(['neutral', 'primary', 'success', 'warning', 'danger', 'info'])
export const CANONICAL_VARIANTS = new Set(['solid', 'soft', 'outline', 'ghost'])
export const CANONICAL_VALIDATION_STATES = new Set(['default', 'error', 'warning', 'success'])

const CORE_TYPE_VOCABULARIES = new Map([
  ['TxSize', [...CANONICAL_SIZES].sort()],
  ['TxSizeInput', [...CANONICAL_SIZES].sort()],
  ['TxTone', [...CANONICAL_TONES].sort()],
  ['TxToneInput', [...CANONICAL_TONES].sort()],
  ['TxVariant', [...CANONICAL_VARIANTS].sort()],
  ['TxVariantInput', [...CANONICAL_VARIANTS].sort()],
  ['TxValidationState', [...CANONICAL_VALIDATION_STATES].sort()],
  ['TxValidationStateInput', [...CANONICAL_VALIDATION_STATES].sort()],
])

/**
 * Core components migrated to canonical `TxSize` / `TxTone` / `TxVariant` / `TxValidationState`.
 */
export const MIGRATED_CORE_COMPONENTS = new Set([
  'page-shell',
  'page-header',
  'section',
  'field',
  'grid',
  'empty-state',
  'card',
  'button',
  'descriptions',
  'sensitive-input',
  'select',
  'textarea',
  'tag',
  'status-hint',
])

/**
 * Components that must export single-source-of-truth `TX_*_VARIANTS` and `TX_*_DEFAULTS`.
 */
export const VARIANT_SCHEMA_REQUIRED_COMPONENTS = new Set([
  'page-shell',
  'page-header',
  'section',
  'field',
  'grid',
  'empty-state',
  'card',
])

/**
 * Components whose `variant` prop intentionally carries a domain-specific layout/outline
 * or published backward-compat vocabulary rather than `TxVariant` (`solid|soft|outline|ghost`).
 */
const DOMAIN_VARIANT_COMPONENTS = new Set([
  'grid', // responsive layout presets: 2up | 3up | 4up | 2-1 | 1-2 | side-by-side
  'empty-state', // legacy alias for preset: empty | no-data | ...
  'card', // container outline: solid | dashed | plain
  'button', // published TxButtonProps['variant'] preserves 'primary' for audit:types
  'tag', // tag visual style
])

/**
 * Every string union bound to `prop`, as a sorted, de-duplicated tuple.
 *
 * Over text rather than the filesystem so `--self-test` can hand it sources
 * whose answer is known. Two shapes carry these unions: a named exported type
 * (`export type EmptyStateSize = 'small' | ...`) and an inline prop annotation
 * (`size?: 'sm' | 'md'`), and components use both interchangeably.
 */
export function extractVocabularies(source, prop) {
  const values = union => [...new Set([...union.matchAll(/'([^']*)'/g)].map(m => m[1]))]
    // The empty string is a real member of several unions ('' meaning "no
    // status"), but it carries no spelling, so it never distinguishes one
    // vocabulary from another.
    .filter(Boolean)
    .sort()

  // Named unions declared in this file, so an annotation pointing at one
  // resolves. Name-matching the type instead does not work in either direction:
  // `\w*Size\w*` also catches AutoSizerWatchKey because the component is called
  // AutoSizer, and requiring the suffix drops StatusTone, where the prop name is
  // the prefix. What makes a union a vocabulary is being bound to the prop.
  const aliases = new Map()
  for (const match of source.matchAll(/type\s+(\w+)\s*=\s*((?:[^\n;]|\n\s*\|)+)/g))
    aliases.set(match[1], match[2])

  // One alias often points at another — `AvatarSize = AvatarPresetSize | number`,
  // `TxIconStatus` likewise — so a single lookup finds a body with no literals in
  // it and gives up on a vocabulary that is really there. Depth is capped rather
  // than cycle-tracked because these chains are two links at most.
  const resolve = (name, depth = 0) => {
    if (depth > 3)
      return []
    if (aliases.has(name)) {
      const body = aliases.get(name)
      const direct = values(body)
      if (direct.length > 1)
        return direct
      for (const [, referenced] of body.matchAll(/\b([A-Z]\w+)\b/g)) {
        const chased = resolve(referenced, depth + 1)
        if (chased.length > 1)
          return chased
      }
      return []
    }
    if (CORE_TYPE_VOCABULARIES.has(name))
      return [...CORE_TYPE_VOCABULARIES.get(name)]
    return []
  }

  const found = []
  for (const match of source.matchAll(new RegExp(`\\b${prop}\\??\\s*:\\s*((?:[^\\n,;}]|\\n\\s*\\|)+)`, 'g'))) {
    const annotation = match[1].trim()
    // `DrawerProps['size'] | DrawerProps['width']` is an indexed access on a
    // function parameter, not a union of literals — its quotes are key names.
    if (annotation.includes("['") || annotation.includes('["'))
      continue
    const inline = values(annotation)
    if (inline.length > 1) {
      found.push(inline)
      continue
    }
    const alias = /^(\w+)/.exec(annotation)?.[1]
    if (alias) {
      const chased = resolve(alias)
      if (chased.length > 1)
        found.push(chased)
    }
  }
  return found
}

function walk(dir) {
  const found = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === '__tests__' || entry === 'node_modules' || entry === 'dist')
        continue
      found.push(...walk(full))
    }
    else if ((full.endsWith('.ts') || full.endsWith('.vue')) && !full.endsWith('.d.ts')) {
      found.push(full)
    }
  }
  return found
}

function collectComponents(root = componentsRoot) {
  const byComponent = new Map()
  for (const file of walk(root).sort()) {
    const component = relative(root, file).split('/')[0]
    byComponent.set(component, (byComponent.get(component) ?? '') + '\n' + readFileSync(file, 'utf8'))
  }
  return byComponent
}

function inventory(prop, byComponent = collectComponents()) {
  const byVocabulary = new Map()
  for (const [component, source] of byComponent) {
    for (const values of extractVocabularies(source, prop)) {
      const key = values.join(' | ')
      if (!byVocabulary.has(key))
        byVocabulary.set(key, new Set())
      byVocabulary.get(key).add(component)
    }
  }
  return [...byVocabulary.entries()].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
}

const MIXED_TIERS = [
  ['sm', 'small'],
  ['sm', 'mini'],
  ['md', 'medium'],
  ['lg', 'large'],
  ['xl', 'xlarge'],
]

/**
 * A union carrying both spellings of one tier is the defect worth naming.
 *
 * A cross-component difference is survivable: `TxAvatar` in `large`/`small`
 * and `TxStatusBadge` in `sm` never meet. A single component offering `sm` and
 * `small` is not — it puts both spellings in the same template and buys
 * nothing, since they render identically. `TxButton` typed six values for
 * three heights until 2026-09-17; see `button/src/size.ts`.
 */
function mixedSpellings(rows) {
  const offenders = []
  for (const [vocabulary, components] of rows) {
    const values = new Set(vocabulary.split(' | '))
    const pairs = MIXED_TIERS.filter(([short, long]) => values.has(short) && values.has(long))
    if (pairs.length)
      offenders.push({ vocabulary, components: [...components].sort(), pairs })
  }
  return offenders
}

/**
 * Validates strict canonical vocabulary compliance over a `Map<componentName, combinedSource>`.
 * Exported so `--self-test` can verify strict pass/fail logic deterministically.
 */
export function auditStrict(byComponent) {
  const violations = []

  const sizeRows = inventory('size', byComponent)
  for (const offender of mixedSpellings(sizeRows)) {
    violations.push(
      `[mixed-size-tier] ${offender.components.join(', ')} mixes redundant size spellings (${offender.pairs.map(p => p.join('/')).join(', ')}) in "${offender.vocabulary}"`,
    )
  }

  for (const [component, source] of byComponent) {
    if (!MIGRATED_CORE_COMPONENTS.has(component))
      continue

    // 1. Canonical TxSize check
    for (const values of extractVocabularies(source, 'size')) {
      const nonCanonical = values.filter(value => !CANONICAL_SIZES.has(value))
      if (nonCanonical.length) {
        violations.push(
          `[${component}] size prop contains non-canonical values (${nonCanonical.join(', ')}); expected subset of TxSize (xs | sm | md | lg)`,
        )
      }
    }

    // 2. Canonical TxTone check
    for (const values of extractVocabularies(source, 'tone')) {
      const nonCanonical = values.filter(value => !CANONICAL_TONES.has(value))
      if (nonCanonical.length) {
        violations.push(
          `[${component}] tone prop contains non-canonical values (${nonCanonical.join(', ')}); expected subset of TxTone (neutral | primary | success | warning | danger | info)`,
        )
      }
    }

    // 3. Canonical TxVariant check (for visual variant props outside domain-variant allowlist)
    if (!DOMAIN_VARIANT_COMPONENTS.has(component)) {
      for (const values of extractVocabularies(source, 'variant')) {
        const nonCanonical = values.filter(value => !CANONICAL_VARIANTS.has(value))
        if (nonCanonical.length) {
          violations.push(
            `[${component}] variant prop contains non-canonical values (${nonCanonical.join(', ')}); expected subset of TxVariant (solid | soft | outline | ghost)`,
          )
        }
      }
    }

    // 4. Canonical TxValidationState check
    for (const values of extractVocabularies(source, 'validation')) {
      const nonCanonical = values.filter(value => !CANONICAL_VALIDATION_STATES.has(value))
      if (nonCanonical.length) {
        violations.push(
          `[${component}] validation prop contains non-canonical values (${nonCanonical.join(', ')}); expected subset of TxValidationState (default | error | warning | success)`,
        )
      }
    }

    // 5. Legacy compat types must call their corresponding runtime normalizer
    if (/\b(?:TxLegacySize|TxSizeInput)\b/.test(source) && !/\bnormalizeTxSize\b/.test(source)) {
      violations.push(`[${component}] uses TxLegacySize/TxSizeInput without calling normalizeTxSize()`)
    }
    if (/\b(?:TxLegacyTone|TxToneInput)\b/.test(source) && !/\bnormalizeTxTone\b/.test(source)) {
      violations.push(`[${component}] uses TxLegacyTone/TxToneInput without calling normalizeTxTone()`)
    }
    if (/\b(?:TxLegacyVariant|TxVariantInput)\b/.test(source) && !/\bnormalizeTxVariant\b/.test(source)) {
      violations.push(`[${component}] uses TxLegacyVariant/TxVariantInput without calling normalizeTxVariant()`)
    }

    // 6. Kumo-style TX_*_VARIANTS & TX_*_DEFAULTS check on Layout Kit + upgraded core components
    if (VARIANT_SCHEMA_REQUIRED_COMPONENTS.has(component)) {
      const hasVariants = /\bexport\s+const\s+TX_[A-Z0-9_]+_VARIANTS\b/.test(source)
      const hasDefaults = /\bexport\s+const\s+TX_[A-Z0-9_]+_DEFAULTS\b/.test(source)
      if (!hasVariants || !hasDefaults) {
        violations.push(`[${component}] must export both TX_*_VARIANTS and TX_*_DEFAULTS`)
      }
    }
  }

  return violations
}

function selfTest() {
  let failures = 0
  const cases = [
    {
      label: 'named exported union bound to the prop',
      source: `export type EmptyStateSize = 'small' | 'medium' | 'large'\ninterface P { size?: EmptyStateSize }`,
      prop: 'size',
      expect: [['large', 'medium', 'small']],
    },
    {
      label: 'inline prop annotation',
      source: `interface P { size?: 'sm' | 'md' | 'lg' }`,
      prop: 'size',
      expect: [['lg', 'md', 'sm']],
    },
    {
      label: 'empty-string member is not a spelling',
      source: `status?: 'success' | 'error' | ''`,
      prop: 'status',
      expect: [['error', 'success']],
    },
    {
      // AutoSizer is a component name, not a size scale. Nothing binds this
      // union to a `size` prop, so it is not one.
      label: 'an unbound union named after the component is not a vocabulary',
      source: `export type AutoSizerWatchKey = 'rect' | 'box' | 'scroll'`,
      prop: 'size',
      expect: [],
    },
    {
      // StatusTone puts the prop name at the front, so any suffix rule loses it.
      label: 'an annotation pointing at a named union resolves',
      source: `export type StatusTone = 'success' | 'danger'\ninterface P { status?: StatusTone }`,
      prop: 'status',
      expect: [['danger', 'success']],
    },
    {
      label: 'an alias chain resolves to the union at its end',
      source: `type AvatarPresetSize = 'small' | 'large'\ntype AvatarSize = AvatarPresetSize | number\ninterface P { size?: AvatarSize }`,
      prop: 'size',
      expect: [['large', 'small']],
    },
    {
      label: 'an indexed access is not a union of literals',
      source: `function f(size: DrawerProps['size'] | DrawerProps['width']) {}`,
      prop: 'size',
      expect: [],
    },
    {
      label: 'single-value union is not a vocabulary',
      source: `size?: 'full'`,
      prop: 'size',
      expect: [],
    },
    {
      label: 'a prop that merely mentions the word is not a union',
      source: `const iconSize = computed(() => props.size ?? 16)`,
      prop: 'size',
      expect: [],
    },
    {
      label: 'canonical TxSize core type resolves cleanly',
      source: `interface P { size?: TxSize }`,
      prop: 'size',
      expect: [['lg', 'md', 'sm', 'xs']],
    },
  ]
  for (const testCase of cases) {
    const actual = extractVocabularies(testCase.source, testCase.prop)
    const same = JSON.stringify(actual) === JSON.stringify(testCase.expect)
    if (!same) {
      failures += 1
      console.error(`  FAIL ${testCase.label}`)
      console.error(`       expected ${JSON.stringify(testCase.expect)}`)
      console.error(`       actual   ${JSON.stringify(actual)}`)
    }
  }

  const strictCases = [
    {
      label: 'strict passes canonical migrated core component with TX_*_VARIANTS/DEFAULTS',
      components: new Map([
        ['field', `
          export const TX_FIELD_VARIANTS = {}
          export const TX_FIELD_DEFAULTS = {}
          interface FieldProps { size?: TxSize; tone?: TxTone; variant?: TxVariant; validation?: TxValidationState }
        `],
      ]),
      expectCount: 0,
    },
    {
      label: 'strict rejects legacy size literal union on migrated core component',
      components: new Map([
        ['field', `
          export const TX_FIELD_VARIANTS = {}
          export const TX_FIELD_DEFAULTS = {}
          interface FieldProps { size?: 'small' | 'large' }
        `],
      ]),
      expectCount: 1,
    },
    {
      label: 'strict rejects non-canonical tone and variant on migrated core component',
      components: new Map([
        ['section', `
          export const TX_SECTION_VARIANTS = {}
          export const TX_SECTION_DEFAULTS = {}
          interface SectionProps { tone?: 'brand' | 'error'; variant?: 'filled' | 'text' }
        `],
      ]),
      expectCount: 2,
    },
    {
      label: 'strict rejects TxSizeInput without normalizeTxSize call and missing variant exports',
      components: new Map([
        ['empty-state', `interface EmptyStateProps { size?: TxSizeInput }`],
      ]),
      expectCount: 2,
    },
  ]

  for (const strictCase of strictCases) {
    const actual = auditStrict(strictCase.components)
    if (actual.length !== strictCase.expectCount) {
      failures += 1
      console.error(`  FAIL ${strictCase.label}`)
      console.error(`       expected ${strictCase.expectCount} violation(s), got ${actual.length}: ${JSON.stringify(actual)}`)
    }
  }

  const total = cases.length + strictCases.length
  console.log(
    failures
      ? `\nprop-vocabulary self-test: ${failures} of ${total} cases failed`
      : `prop-vocabulary self-test: ${total} cases pass`,
  )
  return failures
}

function report() {
  const byComponent = collectComponents()
  const sizeRows = inventory('size', byComponent)
  for (const [prop, rows] of [['size', sizeRows], ['status', inventory('status', byComponent)]]) {
    console.log(`\n=== \`${prop}\` vocabularies (${rows.length} distinct) ===`)
    for (const [vocabulary, components] of rows)
      console.log(`  ${vocabulary}\n      ${[...components].sort().join(', ')}`)
  }

  const offenders = mixedSpellings(sizeRows)
  console.log('\n=== `size` unions mixing two spellings of one tier ===')
  if (offenders.length === 0) {
    console.log('  none — every `size` union uses one spelling per tier')
  }
  else {
    for (const { vocabulary, components, pairs } of offenders) {
      console.log(`  ${vocabulary}`)
      console.log(`      ${components.join(', ')}`)
      console.log(`      redundant: ${pairs.map(p => p.join('/')).join(', ')}`)
    }
  }

  console.log(
    '\nA cross-component `size` difference is tolerable; two spellings of one tier'
    + '\ninside a single union is not — see `button/src/size.ts` for the fix shape.'
    + '\nMost `status` unions are domain vocabularies that only share a prop name'
    + '\n(avatar online/away/busy, agent-trace done/running), and merging those'
    + '\nwould be wrong. `error` is the validation-state spelling; `danger` belongs'
    + '\nto `variant`/`type`, which name a visual tone.',
  )
}

function runStrict() {
  const byComponent = collectComponents()
  const violations = auditStrict(byComponent)
  const audited = [...MIGRATED_CORE_COMPONENTS].filter(name => byComponent.has(name)).sort()

  if (violations.length) {
    console.error(`\x1B[31m[audit:vocab --strict] ${violations.length} violation(s) found:\x1B[0m`)
    for (const violation of violations)
      console.error(`  - ${violation}`)
    process.exit(1)
  }

  console.log(`[audit:vocab --strict] PASS (${audited.length} migrated core components verified: ${audited.join(', ')})`)
}

if (process.argv.includes('--self-test'))
  process.exit(selfTest() > 0 ? 1 : 0)

if (process.argv.includes('--strict'))
  runStrict()
else
  report()
