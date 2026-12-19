/**
 * @fileoverview Pure deterministic 12-column elastic layout engine (A-mode full-row fill)
 * for CoreBox Launcher Widgets.
 *
 * Invariants:
 * - At most `LAUNCHER_WIDGET_MAX_CARDS` (4) cards in a row.
 * - Every card's span is strictly within its `allowedSpans` subset of `[3, 4, 6, 9, 12]`.
 * - A-mode full-row fill: whenever `cards.length >= 1` and `sum(maxSpans) >= 12`,
 *   `sum(spans) === 12`. If a single card has `maxSpan < 12` (e.g. `6` or `9`), its span
 *   clamps cleanly to its `maxSpan`.
 * - Deterministic widen (`⌘+`): takes columns from farthest compressible sibling first,
 *   returning `{ ok: false, reasonCode: 'AT_MAX_SPAN' | 'ROW_FULL' }` when impossible.
 * - Deterministic shrink (`⌘-`): releases columns to adjacent expandable sibling first,
 *   returning `{ ok: false, reasonCode: 'AT_MIN_SPAN' | 'NO_EXPANDABLE_SIBLING' }` when impossible.
 * - Unknown `widgetType` cards fall back to safe default constraints without corrupting valid cards.
 */

import type {
  LauncherWidgetCardConfig,
  LauncherWidgetLayoutConstraints,
  LauncherWidgetLayoutReasonCode,
  LauncherWidgetResizeDelta,
  LauncherWidgetSpan,
} from './types'
import {
  DEFAULT_FALLBACK_WIDGET_CONSTRAINTS,
  getBuiltinLauncherWidgetSpec,
} from './catalog'
import {
  getLayoutReasonMessageKey,
  isLauncherWidgetSpan,
  LAUNCHER_WIDGET_MAX_CARDS,
  LAUNCHER_WIDGET_SPANS,
  LAUNCHER_WIDGET_TOTAL_COLUMNS,
} from './types'

export type LauncherWidgetConstraintsLookup
  = | ReadonlyMap<string, Partial<LauncherWidgetLayoutConstraints>>
    | Readonly<Record<string, Partial<LauncherWidgetLayoutConstraints>>>
    | readonly (Partial<LauncherWidgetLayoutConstraints> & { widgetType: string })[]

export interface LauncherWidgetLayoutMutationResult {
  ok: boolean
  cards: LauncherWidgetCardConfig[]
  reasonCode?: LauncherWidgetLayoutReasonCode
  messageKey?: string
}

export interface LauncherWidgetResizeCheck {
  allowed: boolean
  reasonCode?: LauncherWidgetLayoutReasonCode
  messageKey?: string
}

export type AddWidgetCardInput = Omit<LauncherWidgetCardConfig, 'span'> & {
  span?: LauncherWidgetSpan
}

function lookupRawConstraints(
  widgetType: string,
  catalog?: LauncherWidgetConstraintsLookup,
): Partial<LauncherWidgetLayoutConstraints> | undefined {
  if (catalog) {
    if (catalog instanceof Map) {
      const hit = catalog.get(widgetType)
      if (hit)
        return hit
    }
    else if (Array.isArray(catalog)) {
      const hit = catalog.find(item => item.widgetType === widgetType)
      if (hit)
        return hit
    }
    else {
      const record = catalog as Readonly<Record<string, Partial<LauncherWidgetLayoutConstraints>>>
      if (Object.prototype.hasOwnProperty.call(record, widgetType)) {
        const hit = record[widgetType]
        if (hit)
          return hit
      }
    }
  }
  return getBuiltinLauncherWidgetSpec(widgetType)
}

/**
 * Resolves valid, sanitized layout constraints for any built-in, plugin, or unknown widget type.
 */
export function resolveWidgetConstraints(
  widgetType: string,
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetLayoutConstraints {
  const raw = lookupRawConstraints(widgetType, catalog)
  if (!raw)
    return DEFAULT_FALLBACK_WIDGET_CONSTRAINTS

  const validAllowed = Array.isArray(raw.allowedSpans)
    ? Array.from(new Set(raw.allowedSpans.filter(isLauncherWidgetSpan))).sort((a, b) => a - b)
    : []

  const minRaw = isLauncherWidgetSpan(raw.minSpan) ? raw.minSpan : undefined
  const maxRaw = isLauncherWidgetSpan(raw.maxSpan) ? raw.maxSpan : undefined

  let allowedSpans: LauncherWidgetSpan[]
  if (validAllowed.length > 0) {
    const low = minRaw ?? validAllowed[0]!
    const high = maxRaw ?? validAllowed[validAllowed.length - 1]!
    const bounded = validAllowed.filter(s => s >= low && s <= high)
    allowedSpans = bounded.length > 0 ? bounded : validAllowed
  }
  else {
    const low = minRaw ?? DEFAULT_FALLBACK_WIDGET_CONSTRAINTS.minSpan
    const high = maxRaw ?? DEFAULT_FALLBACK_WIDGET_CONSTRAINTS.maxSpan
    const lo = Math.min(low, high)
    const hi = Math.max(low, high)
    allowedSpans = LAUNCHER_WIDGET_SPANS.filter(s => s >= lo && s <= hi)
    if (allowedSpans.length === 0)
      allowedSpans = [...DEFAULT_FALLBACK_WIDGET_CONSTRAINTS.allowedSpans]
  }

  const minSpan = allowedSpans[0]!
  const maxSpan = allowedSpans[allowedSpans.length - 1]!
  const preferredDefault = isLauncherWidgetSpan(raw.defaultSpan)
    ? raw.defaultSpan
    : DEFAULT_FALLBACK_WIDGET_CONSTRAINTS.defaultSpan
  const defaultSpan = snapToAllowedSpan(preferredDefault, allowedSpans)

  return {
    minSpan,
    defaultSpan,
    maxSpan,
    allowedSpans,
  }
}

export function snapToAllowedSpan(
  desired: number,
  allowedSpans: readonly LauncherWidgetSpan[],
): LauncherWidgetSpan {
  const safeAllowed = allowedSpans.length > 0 ? allowedSpans : DEFAULT_FALLBACK_WIDGET_CONSTRAINTS.allowedSpans
  let best = safeAllowed[0]!
  let bestDiff = Math.abs(best - desired)
  for (let i = 1; i < safeAllowed.length; i += 1) {
    const candidate = safeAllowed[i]!
    const diff = Math.abs(candidate - desired)
    if (diff < bestDiff) {
      best = candidate
      bestDiff = diff
    }
  }
  return best
}

function enumerateValidTuples(
  allowedLists: readonly (readonly LauncherWidgetSpan[])[],
  targetSum: number,
): LauncherWidgetSpan[][] {
  const n = allowedLists.length
  const results: LauncherWidgetSpan[][] = []
  const current: LauncherWidgetSpan[] = Array.from({ length: n })

  // Precompute suffix min/max sums for instant pruning.
  const suffixMin: number[] = Array.from({ length: n + 1 }, () => 0)
  const suffixMax: number[] = Array.from({ length: n + 1 }, () => 0)
  for (let i = n - 1; i >= 0; i -= 1) {
    const list = allowedLists[i]!
    suffixMin[i] = suffixMin[i + 1]! + list[0]!
    suffixMax[i] = suffixMax[i + 1]! + list[list.length - 1]!
  }

  const dfs = (index: number, runningSum: number): void => {
    if (index === n) {
      if (runningSum === targetSum)
        results.push([...current])
      return
    }
    const list = allowedLists[index]!
    const remMin = suffixMin[index + 1]!
    const remMax = suffixMax[index + 1]!
    for (let i = 0; i < list.length; i += 1) {
      const span = list[i]!
      const nextSum = runningSum + span
      if (nextSum + remMin > targetSum || nextSum + remMax < targetSum)
        continue
      current[index] = span
      dfs(index + 1, nextSum)
    }
  }

  dfs(0, 0)
  return results
}

function findBestTargetTotal(
  allowedLists: readonly (readonly LauncherWidgetSpan[])[],
  maxTotal = LAUNCHER_WIDGET_TOTAL_COLUMNS,
): { targetTotal: number, tuples: LauncherWidgetSpan[][] } {
  const maxPossible = Math.min(
    maxTotal,
    allowedLists.reduce((acc, list) => acc + list[list.length - 1]!, 0),
  )
  const minPossible = allowedLists.reduce((acc, list) => acc + list[0]!, 0)
  for (let sum = maxPossible; sum >= minPossible; sum -= 1) {
    const tuples = enumerateValidTuples(allowedLists, sum)
    if (tuples.length > 0)
      return { targetTotal: sum, tuples }
  }
  return { targetTotal: 0, tuples: [] }
}

function computeVariancePenalty(spans: readonly number[]): number {
  if (spans.length <= 1)
    return 0
  const mean = spans.reduce((acc, v) => acc + v, 0) / spans.length
  return spans.reduce((acc, v) => acc + (v - mean) * (v - mean), 0)
}

function cloneCardsWithSpans(
  cards: readonly LauncherWidgetCardConfig[],
  spans: readonly LauncherWidgetSpan[],
): LauncherWidgetCardConfig[] {
  return cards.map((card, index) => ({
    ...card,
    span: spans[index]!,
    ...(card.settings ? { settings: { ...card.settings } } : {}),
  }))
}

/**
 * Normalizes a card list into a valid 12-column A-mode layout:
 * - Caps at `LAUNCHER_WIDGET_MAX_CARDS` (4).
 * - Preserves card ordering and unknown widget types safely.
 * - Guarantees every card's span is in its `allowedSpans`.
 * - Maintains `sum(spans) === 12` whenever achievable (or clamps cleanly to `maxSpan` for a single card).
 */
export function normalizeWidgetLayout(
  cards: readonly LauncherWidgetCardConfig[],
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetCardConfig[] {
  if (cards.length === 0)
    return []

  const boundedCards = cards.slice(0, LAUNCHER_WIDGET_MAX_CARDS)
  const constraints = boundedCards.map(card => resolveWidgetConstraints(card.widgetType, catalog))

  // Guard against custom plugin cards whose combined minSpan exceeds 12 columns.
  const effectiveCards: LauncherWidgetCardConfig[] = []
  const effectiveConstraints: LauncherWidgetLayoutConstraints[] = []
  let runningMin = 0
  for (let i = 0; i < boundedCards.length; i += 1) {
    const c = constraints[i]!
    if (runningMin + c.minSpan > LAUNCHER_WIDGET_TOTAL_COLUMNS) {
      // Fallback to global minimum 3 if possible, otherwise stop adding cards.
      if (runningMin + 3 <= LAUNCHER_WIDGET_TOTAL_COLUMNS) {
        effectiveCards.push(boundedCards[i]!)
        effectiveConstraints.push(DEFAULT_FALLBACK_WIDGET_CONSTRAINTS)
        runningMin += 3
      }
      continue
    }
    effectiveCards.push(boundedCards[i]!)
    effectiveConstraints.push(c)
    runningMin += c.minSpan
  }

  if (effectiveCards.length === 0)
    return []

  const desiredSpans = effectiveCards.map((card, i) =>
    snapToAllowedSpan(card.span, effectiveConstraints[i]!.allowedSpans),
  )

  const allowedLists = effectiveConstraints.map(c => c.allowedSpans)
  const { tuples } = findBestTargetTotal(allowedLists)
  if (tuples.length === 0) {
    return cloneCardsWithSpans(effectiveCards, desiredSpans)
  }

  // Pick the valid layout closest to requested spans, preferring balanced distributions on ties.
  let bestTuple = tuples[0]!
  let bestScore = Number.POSITIVE_INFINITY
  for (const tuple of tuples) {
    let l1Distance = 0
    for (let i = 0; i < tuple.length; i += 1) {
      l1Distance += Math.abs(tuple[i]! - desiredSpans[i]!)
    }
    const variance = computeVariancePenalty(tuple)
    const score = l1Distance * 1000 + variance * 10
    if (score < bestScore) {
      bestScore = score
      bestTuple = tuple
    }
  }

  return cloneCardsWithSpans(effectiveCards, bestTuple)
}

function solveResizeForTargetSpan(
  currentSpans: readonly LauncherWidgetSpan[],
  allowedLists: readonly (readonly LauncherWidgetSpan[])[],
  targetIdx: number,
  nextSpan: LauncherWidgetSpan,
  delta: LauncherWidgetResizeDelta,
): LauncherWidgetSpan[] | null {
  const n = currentSpans.length
  const constrainedAllowed = allowedLists.map((list, i) =>
    i === targetIdx ? ([nextSpan] as readonly LauncherWidgetSpan[]) : list,
  )
  const currentTotal = currentSpans.reduce((acc, s) => acc + s, 0)
  const targetTotal = Math.min(
    LAUNCHER_WIDGET_TOTAL_COLUMNS,
    Math.max(
      currentTotal,
      allowedLists.reduce((acc, list) => acc + list[list.length - 1]!, 0),
    ),
  )

  const candidates = enumerateValidTuples(constrainedAllowed, targetTotal)
  if (candidates.length === 0)
    return null

  const pureCandidates = candidates.filter((tuple) => {
    for (let j = 0; j < n; j += 1) {
      if (j === targetIdx)
        continue
      if (delta === 'widen' && tuple[j]! > currentSpans[j]!)
        return false
      if (delta === 'shrink' && tuple[j]! < currentSpans[j]!)
        return false
    }
    return true
  })

  const pool = pureCandidates.length > 0 ? pureCandidates : candidates
  let bestTuple: LauncherWidgetSpan[] | null = null
  let bestCost = Number.POSITIVE_INFINITY

  for (const tuple of pool) {
    let cost = 0
    for (let j = 0; j < n; j += 1) {
      if (j === targetIdx)
        continue
      const diff = tuple[j]! - currentSpans[j]!
      if (diff === 0)
        continue
      const distance = Math.abs(j - targetIdx)
      if (delta === 'widen') {
        if (diff < 0) {
          // Prefer taking space from the farthest compressible sibling (and larger span on tie).
          const taken = -diff
          cost += taken * ((10 - distance) * 100 + (12 - currentSpans[j]!))
        }
        else {
          // Secondary rebalance movement (only used when pure compression cannot hit discrete grid).
          cost += diff * (5000 + distance * 10)
        }
      }
      else {
        if (diff > 0) {
          // Prefer releasing columns to the closest adjacent expandable sibling (right neighbor on tie).
          const tieBias = j > targetIdx ? 0 : 1
          cost += diff * (distance * 100 + tieBias * 5 + currentSpans[j]!)
        }
        else {
          // Secondary rebalance movement when discrete grid requires balancing a third card.
          cost += -diff * (5000 + (10 - distance) * 10)
        }
      }
    }
    if (cost < bestCost) {
      bestCost = cost
      bestTuple = tuple
    }
  }

  return bestTuple
}

function reject(
  cards: readonly LauncherWidgetCardConfig[],
  reasonCode: LauncherWidgetLayoutReasonCode,
): LauncherWidgetLayoutMutationResult {
  return {
    ok: false,
    cards: cards.map(card => ({
      ...card,
      ...(card.settings ? { settings: { ...card.settings } } : {}),
    })),
    reasonCode,
    messageKey: getLayoutReasonMessageKey(reasonCode),
  }
}

/**
 * Resizes a card wider (`⌘+`) or narrower (`⌘-`) while strictly maintaining 12-col A-mode invariants.
 */
export function resizeWidgetCard(
  cards: readonly LauncherWidgetCardConfig[],
  cardId: string,
  delta: LauncherWidgetResizeDelta,
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetLayoutMutationResult {
  const normalized = normalizeWidgetLayout(cards, catalog)
  const targetIdx = normalized.findIndex(card => card.id === cardId)
  if (targetIdx === -1)
    return reject(normalized, 'CARD_NOT_FOUND')

  const constraints = normalized.map(card => resolveWidgetConstraints(card.widgetType, catalog))
  const targetConstraint = constraints[targetIdx]!
  const currentSpans = normalized.map(card => card.span)
  const curSpan = currentSpans[targetIdx]!

  if (delta === 'widen') {
    const largerSpans = targetConstraint.allowedSpans.filter(s => s > curSpan)
    if (largerSpans.length === 0)
      return reject(normalized, 'AT_MAX_SPAN')

    if (normalized.length === 1) {
      const nextSpan = largerSpans[0]!
      return {
        ok: true,
        cards: cloneCardsWithSpans(normalized, [nextSpan]),
      }
    }

    const allowedLists = constraints.map(c => c.allowedSpans)
    for (const nextSpan of largerSpans) {
      const solved = solveResizeForTargetSpan(currentSpans, allowedLists, targetIdx, nextSpan, 'widen')
      if (solved) {
        return {
          ok: true,
          cards: cloneCardsWithSpans(normalized, solved),
        }
      }
    }

    return reject(normalized, 'ROW_FULL')
  }

  // delta === 'shrink'
  const smallerSpans = [...targetConstraint.allowedSpans]
    .filter(s => s < curSpan)
    .sort((a, b) => b - a)
  if (smallerSpans.length === 0)
    return reject(normalized, 'AT_MIN_SPAN')

  if (normalized.length === 1) {
    // In A-mode full-row fill, a lone card has no sibling to absorb released columns.
    return reject(normalized, 'NO_EXPANDABLE_SIBLING')
  }

  const allowedLists = constraints.map(c => c.allowedSpans)
  for (const nextSpan of smallerSpans) {
    const solved = solveResizeForTargetSpan(currentSpans, allowedLists, targetIdx, nextSpan, 'shrink')
    if (solved) {
      return {
        ok: true,
        cards: cloneCardsWithSpans(normalized, solved),
      }
    }
  }

  return reject(normalized, 'NO_EXPANDABLE_SIBLING')
}

/**
 * Pure predicate checking whether `widen` or `shrink` is currently permitted for a card.
 */
export function canResizeWidgetCard(
  cards: readonly LauncherWidgetCardConfig[],
  cardId: string,
  delta: LauncherWidgetResizeDelta,
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetResizeCheck {
  const result = resizeWidgetCard(cards, cardId, delta, catalog)
  return result.ok
    ? { allowed: true }
    : { allowed: false, reasonCode: result.reasonCode, messageKey: result.messageKey }
}

/**
 * Adds a new widget card and auto-compresses existing cards to maintain a valid 12-col layout.
 */
export function addWidgetCard(
  cards: readonly LauncherWidgetCardConfig[],
  card: AddWidgetCardInput,
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetLayoutMutationResult {
  const normalized = normalizeWidgetLayout(cards, catalog)
  if (normalized.length >= LAUNCHER_WIDGET_MAX_CARDS)
    return reject(normalized, 'MAX_CARDS_REACHED')
  if (normalized.some(existing => existing.id === card.id))
    return reject(normalized, 'DUPLICATE_CARD_ID')

  const nextConstraint = resolveWidgetConstraints(card.widgetType, catalog)
  const existingMinTotal = normalized.reduce(
    (acc, item) => acc + resolveWidgetConstraints(item.widgetType, catalog).minSpan,
    0,
  )
  if (existingMinTotal + nextConstraint.minSpan > LAUNCHER_WIDGET_TOTAL_COLUMNS)
    return reject(normalized, 'ROW_FULL')

  const requestedSpan = card.span !== undefined
    ? snapToAllowedSpan(card.span, nextConstraint.allowedSpans)
    : nextConstraint.defaultSpan

  const nextCard: LauncherWidgetCardConfig = {
    id: card.id,
    source: card.source,
    widgetType: card.widgetType,
    span: requestedSpan,
    ...(card.settings ? { settings: { ...card.settings } } : {}),
  }

  return {
    ok: true,
    cards: normalizeWidgetLayout([...normalized, nextCard], catalog),
  }
}

/**
 * Replaces an existing slot card in place while preserving row ordering and valid 12-col layout.
 */
export function replaceWidgetCard(
  cards: readonly LauncherWidgetCardConfig[],
  targetCardId: string,
  replacement: AddWidgetCardInput,
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetLayoutMutationResult {
  const normalized = normalizeWidgetLayout(cards, catalog)
  const targetIdx = normalized.findIndex(item => item.id === targetCardId)
  if (targetIdx === -1)
    return reject(normalized, 'CARD_NOT_FOUND')
  if (
    replacement.id !== targetCardId
    && normalized.some(item => item.id === replacement.id)
  ) {
    return reject(normalized, 'DUPLICATE_CARD_ID')
  }

  const nextConstraint = resolveWidgetConstraints(replacement.widgetType, catalog)
  const previousSpan = normalized[targetIdx]!.span
  const desiredSpan = replacement.span !== undefined
    ? snapToAllowedSpan(replacement.span, nextConstraint.allowedSpans)
    : snapToAllowedSpan(previousSpan, nextConstraint.allowedSpans)

  const minSumOthers = normalized.reduce((acc, item, idx) => {
    if (idx === targetIdx)
      return acc
    return acc + resolveWidgetConstraints(item.widgetType, catalog).minSpan
  }, 0)
  if (minSumOthers + nextConstraint.minSpan > LAUNCHER_WIDGET_TOTAL_COLUMNS)
    return reject(normalized, 'ROW_FULL')

  const updated = normalized.map((item, idx) =>
    idx === targetIdx
      ? {
          id: replacement.id,
          source: replacement.source,
          widgetType: replacement.widgetType,
          span: desiredSpan,
          ...(replacement.settings ? { settings: { ...replacement.settings } } : {}),
        }
      : item,
  )

  return {
    ok: true,
    cards: normalizeWidgetLayout(updated, catalog),
  }
}

/**
 * Removes a card from the row and re-normalizes remaining cards back to full-row fill.
 */
export function removeWidgetCard(
  cards: readonly LauncherWidgetCardConfig[],
  cardId: string,
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetLayoutMutationResult {
  const normalized = normalizeWidgetLayout(cards, catalog)
  const targetIdx = normalized.findIndex(item => item.id === cardId)
  if (targetIdx === -1)
    return reject(normalized, 'CARD_NOT_FOUND')

  const remaining = normalized.filter(item => item.id !== cardId)
  return {
    ok: true,
    cards: normalizeWidgetLayout(remaining, catalog),
  }
}

/**
 * Reorders cards by index or card ID and returns a normalized valid layout.
 */
export function reorderWidgetCards(
  cards: readonly LauncherWidgetCardConfig[],
  fromIndexOrCardId: number | string,
  toIndex: number,
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetLayoutMutationResult {
  const normalized = normalizeWidgetLayout(cards, catalog)
  if (normalized.length <= 1)
    return reject(normalized, 'AT_BOUNDARY')

  const fromIndex = typeof fromIndexOrCardId === 'string'
    ? normalized.findIndex(item => item.id === fromIndexOrCardId)
    : Math.floor(fromIndexOrCardId)

  if (!Number.isInteger(fromIndex) || fromIndex < 0 || fromIndex >= normalized.length)
    return reject(normalized, 'CARD_NOT_FOUND')

  const clampedTarget = Math.max(0, Math.min(normalized.length - 1, Math.floor(toIndex)))
  if (clampedTarget === fromIndex)
    return reject(normalized, 'AT_BOUNDARY')

  const next = [...normalized]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(clampedTarget, 0, moved!)

  return {
    ok: true,
    cards: normalizeWidgetLayout(next, catalog),
  }
}

/**
 * Moves a card one slot left or right (used by MetaDrawer `Move Left` / `Move Right`).
 */
export function moveWidgetCard(
  cards: readonly LauncherWidgetCardConfig[],
  cardId: string,
  direction: 'left' | 'right',
  catalog?: LauncherWidgetConstraintsLookup,
): LauncherWidgetLayoutMutationResult {
  const normalized = normalizeWidgetLayout(cards, catalog)
  const index = normalized.findIndex(item => item.id === cardId)
  if (index === -1)
    return reject(normalized, 'CARD_NOT_FOUND')

  const targetIndex = direction === 'left' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= normalized.length)
    return reject(normalized, 'AT_BOUNDARY')

  return reorderWidgetCards(normalized, index, targetIndex, catalog)
}
