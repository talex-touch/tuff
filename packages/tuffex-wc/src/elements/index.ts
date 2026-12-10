import type { DefineTxElementOptions, TxCustomElementConstructor, TxElementBundle } from '../runtime/factory'
import { registerTuffexFxSurface } from '@tuffex-fx-src/surface-provider'
import { AI_A_BUNDLES } from './ai-a'
import { AI_BC_BUNDLES } from './ai-bc'
import { AI_D_BUNDLES } from './ai-d'
import { BASE_A_BUNDLES } from './base-a'
import { BASE_B_BUNDLES } from './base-b'
import { PRO_A_BUNDLES } from './pro-a'
import { PRO_BC_BUNDLES } from './pro-bc'
import { PRO_D_BUNDLES } from './pro-d'
import { TIER_A_BUNDLES } from './tier-a'
import { TIER_B_BUNDLES } from './tier-b'
import { TIER_C_BUNDLES } from './tier-c'

export * from './ai-a'
export * from './ai-bc'
export * from './ai-d'
export * from './base-a'
export * from './base-b'
export * from './pro-a'
export * from './pro-bc'
export * from './pro-d'
export * from './tier-a'
export * from './tier-b'
export * from './tier-c'

export const ALL_TUFFEX_ELEMENT_BUNDLES: readonly TxElementBundle[] = [
  ...TIER_A_BUNDLES,
  ...TIER_B_BUNDLES,
  ...TIER_C_BUNDLES,
  ...BASE_A_BUNDLES,
  ...BASE_B_BUNDLES,
  ...PRO_A_BUNDLES,
  ...PRO_BC_BUNDLES,
  ...PRO_D_BUNDLES,
  ...AI_A_BUNDLES,
  ...AI_BC_BUNDLES,
  ...AI_D_BUNDLES,
]

export interface RegisterTuffexElementsOptions extends Omit<DefineTxElementOptions, 'tagName'> {
  /** Optional custom tag prefix (defaults to `'tx'`). */
  prefix?: string
  /** Optional subset of canonical tags (e.g. `['tx-button', 'tx-card']`) to register. */
  include?: readonly string[]
  /** Optional list of canonical tags to skip. */
  exclude?: readonly string[]
}

/**
 * Bulk-register all 202 TuffEx Web Component modules idempotently: the 102 Basics
 * modules (101 Basics Suite + `stream-text`, 125 tags), the 64 Pro Suite modules
 * (94 tags), and the 36 AI Suite modules (47 tags), 266 custom element tags in all.
 * Uses Light DOM (`shadowRoot: false`) by default; pass `{ shadowRoot: true, styles }`
 * for Shadow DOM encapsulation.
 */
export function registerTuffexElements(
  options: RegisterTuffexElementsOptions = {},
): Record<string, TxCustomElementConstructor> {
  registerTuffexFxSurface()
  const prefix = (options.prefix ?? 'tx').replace(/-+$/, '')
  const includeSet = options.include ? new Set(options.include) : null
  const excludeSet = options.exclude ? new Set(options.exclude) : null
  const registered: Record<string, TxCustomElementConstructor> = {}

  for (const bundle of ALL_TUFFEX_ELEMENT_BUNDLES) {
    if (includeSet && !includeSet.has(bundle.tag))
      continue
    if (excludeSet && excludeSet.has(bundle.tag))
      continue

    const tagName = prefix === 'tx'
      ? bundle.tag
      : bundle.tag.replace(/^tx-/, `${prefix}-`)

    registered[tagName] = bundle.define({
      tagName,
      shadowRoot: options.shadowRoot,
      styles: options.styles,
      registry: options.registry,
    })
  }

  return registered
}
