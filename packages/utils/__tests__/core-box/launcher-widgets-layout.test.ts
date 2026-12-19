import type { LauncherWidgetCardConfig, LauncherWidgetLayoutConstraints } from '../../core-box/launcher-widgets'
import { describe, expect, it } from 'vitest'
import {
  addWidgetCard,
  BUILTIN_LAUNCHER_WIDGET_TYPES,
  canResizeWidgetCard,
  getDensityTierForSpan,
  getLayoutReasonMessageKey,
  LAUNCHER_WIDGET_MAX_CARDS,
  LAUNCHER_WIDGET_SPANS,
  LAUNCHER_WIDGET_TOTAL_COLUMNS,
  moveWidgetCard,
  normalizeWidgetLayout,
  removeWidgetCard,
  reorderWidgetCards,
  replaceWidgetCard,
  resizeWidgetCard,
  resolveWidgetConstraints,
} from '../../core-box/launcher-widgets'

function card(
  id: string,
  widgetType: string,
  span: LauncherWidgetCardConfig['span'] = 4,
  source: LauncherWidgetCardConfig['source'] = 'builtin',
): LauncherWidgetCardConfig {
  return { id, source, widgetType, span }
}

function sumSpans(cards: readonly LauncherWidgetCardConfig[]): number {
  return cards.reduce((acc, item) => acc + item.span, 0)
}

describe('core-box launcher widgets 12-col layout engine', () => {
  it('exports canonical grid constants and density tier mapping', () => {
    expect(LAUNCHER_WIDGET_TOTAL_COLUMNS).toBe(12)
    expect(LAUNCHER_WIDGET_MAX_CARDS).toBe(4)
    expect(LAUNCHER_WIDGET_SPANS).toEqual([3, 4, 6, 9, 12])
    expect(BUILTIN_LAUNCHER_WIDGET_TYPES).toHaveLength(12)

    expect(getDensityTierForSpan(3)).toBe('compact')
    expect(getDensityTierForSpan(4)).toBe('medium')
    expect(getDensityTierForSpan(6)).toBe('wide')
    expect(getDensityTierForSpan(9)).toBe('hero')
    expect(getDensityTierForSpan(12)).toBe('full')
  })

  it('normalizes 0, 1, 2, 3, and 4 cards under A-mode full-row fill invariants', () => {
    expect(normalizeWidgetLayout([])).toEqual([])

    // Single card with maxSpan < 12 clamps cleanly to its maxSpan
    const singleClocks = normalizeWidgetLayout([card('c1', 'world-clocks', 4)])
    expect(singleClocks.map(c => c.span)).toEqual([6])

    const singleMedia = normalizeWidgetLayout([card('c1', 'now-playing', 4)])
    expect(singleMedia.map(c => c.span)).toEqual([9])

    // Single card allowing 12 fills full 12 columns
    const fullCatalog: Record<string, Partial<LauncherWidgetLayoutConstraints>> = {
      'full-widget': { minSpan: 3, defaultSpan: 6, maxSpan: 12, allowedSpans: [3, 4, 6, 9, 12] },
    }
    const singleFull = normalizeWidgetLayout([card('c1', 'full-widget', 4, 'plugin')], fullCatalog)
    expect(singleFull.map(c => c.span)).toEqual([12])
    expect(sumSpans(singleFull)).toBe(12)

    // Two cards fill 12 columns
    const twoCards = normalizeWidgetLayout([
      card('c1', 'world-clocks', 4),
      card('c2', 'cpu-usage', 4),
    ])
    expect(twoCards.map(c => c.span)).toEqual([6, 6])
    expect(sumSpans(twoCards)).toBe(12)

    // Three cards fill 12 columns
    const threeCards = normalizeWidgetLayout([
      card('c1', 'world-clocks', 6),
      card('c2', 'cpu-usage', 6),
      card('c3', 'memory-usage', 4),
    ])
    expect(threeCards.map(c => c.span)).toEqual([4, 4, 4])
    expect(sumSpans(threeCards)).toBe(12)

    // Four cards fill 12 columns (all compact)
    const fourCards = normalizeWidgetLayout([
      card('c1', 'world-clocks', 4),
      card('c2', 'cpu-usage', 4),
      card('c3', 'memory-usage', 4),
      card('c4', 'network-speed', 4),
    ])
    expect(fourCards.map(c => c.span)).toEqual([3, 3, 3, 3])
    expect(sumSpans(fourCards)).toBe(12)

    // Caps at 4 cards when more than 4 are supplied
    const fiveInput = [
      ...fourCards,
      card('c5', 'floating-notes', 4),
    ]
    const capped = normalizeWidgetLayout(fiveInput)
    expect(capped).toHaveLength(4)
    expect(sumSpans(capped)).toBe(12)
  })

  it('handles widen and shrink deterministically on 2-card, 3-card, and 4-card rows', () => {
    // 3 cards: [4, 4, 4] -> widen c1 -> [6, 3, 3] -> shrink c1 -> [4, 4, 4]
    const three = [
      card('c1', 'world-clocks', 4),
      card('c2', 'cpu-usage', 4),
      card('c3', 'memory-usage', 4),
    ]
    const widenedFirst = resizeWidgetCard(three, 'c1', 'widen')
    expect(widenedFirst.ok).toBe(true)
    expect(widenedFirst.cards.map(c => c.span)).toEqual([6, 3, 3])
    expect(sumSpans(widenedFirst.cards)).toBe(12)

    // Widen c1 again at maxSpan 6 -> AT_MAX_SPAN
    const atMax = resizeWidgetCard(widenedFirst.cards, 'c1', 'widen')
    expect(atMax.ok).toBe(false)
    expect(atMax.reasonCode).toBe('AT_MAX_SPAN')
    expect(atMax.messageKey).toBe(getLayoutReasonMessageKey('AT_MAX_SPAN'))

    // Shrink c1 from [6, 3, 3] -> [4, 4, 4]
    const shrunkFirst = resizeWidgetCard(widenedFirst.cards, 'c1', 'shrink')
    expect(shrunkFirst.ok).toBe(true)
    expect(shrunkFirst.cards.map(c => c.span)).toEqual([4, 4, 4])

    // Widen c3 from [6, 3, 3] steps cleanly 3 -> 4 ([4, 4, 4]) then 4 -> 6 ([3, 3, 6])
    const step1 = resizeWidgetCard(widenedFirst.cards, 'c3', 'widen')
    expect(step1.ok).toBe(true)
    expect(step1.cards.map(c => c.span)).toEqual([4, 4, 4])
    const step2 = resizeWidgetCard(step1.cards, 'c3', 'widen')
    expect(step2.ok).toBe(true)
    expect(step2.cards.map(c => c.span)).toEqual([3, 3, 6])

    // Shrink c1 from [4, 4, 4] releases space to adjacent sibling c2 -> [3, 6, 3]
    const shrunkToCompact = resizeWidgetCard(three, 'c1', 'shrink')
    expect(shrunkToCompact.ok).toBe(true)
    expect(shrunkToCompact.cards.map(c => c.span)).toEqual([3, 6, 3])

    // 2 cards: [now-playing(6), world-clocks(6)] -> widen now-playing -> [9, 3] -> shrink -> [6, 6]
    const twoWithHero = [
      card('m1', 'now-playing', 6),
      card('w1', 'world-clocks', 6),
    ]
    const heroWide = resizeWidgetCard(twoWithHero, 'm1', 'widen')
    expect(heroWide.ok).toBe(true)
    expect(heroWide.cards.map(c => c.span)).toEqual([9, 3])

    const heroAtMax = resizeWidgetCard(heroWide.cards, 'm1', 'widen')
    expect(heroAtMax.ok).toBe(false)
    expect(heroAtMax.reasonCode).toBe('AT_MAX_SPAN')

    const heroShrunk = resizeWidgetCard(heroWide.cards, 'm1', 'shrink')
    expect(heroShrunk.ok).toBe(true)
    expect(heroShrunk.cards.map(c => c.span)).toEqual([6, 6])

    // 4 cards [3, 3, 3, 3]: widen -> ROW_FULL, shrink -> AT_MIN_SPAN
    const four = [
      card('c1', 'world-clocks', 3),
      card('c2', 'cpu-usage', 3),
      card('c3', 'memory-usage', 3),
      card('c4', 'network-speed', 3),
    ]
    const rowFull = resizeWidgetCard(four, 'c1', 'widen')
    expect(rowFull.ok).toBe(false)
    expect(rowFull.reasonCode).toBe('ROW_FULL')
    expect(rowFull.messageKey).toBe('corebox.widgets.feedback.rowFull')

    const atMin = resizeWidgetCard(four, 'c1', 'shrink')
    expect(atMin.ok).toBe(false)
    expect(atMin.reasonCode).toBe('AT_MIN_SPAN')
    expect(atMin.messageKey).toBe('corebox.widgets.feedback.minWidth')

    // 3 cards with hero card at 6: [now-playing(6), cpu(3), mem(3)] -> widen now-playing -> ROW_FULL
    const heroBlocked = resizeWidgetCard(
      [card('m1', 'now-playing', 6), card('c2', 'cpu-usage', 3), card('c3', 'memory-usage', 3)],
      'm1',
      'widen',
    )
    expect(heroBlocked.ok).toBe(false)
    expect(heroBlocked.reasonCode).toBe('ROW_FULL')
  })

  it('prefers taking space from the farthest compressible sibling when widening', () => {
    // Custom discrete constraints that permit taking from one of two compressible siblings
    const customCatalog: Record<string, Partial<LauncherWidgetLayoutConstraints>> = {
      a: { minSpan: 3, defaultSpan: 3, maxSpan: 6, allowedSpans: [3, 4, 6] },
      b: { minSpan: 3, defaultSpan: 4, maxSpan: 6, allowedSpans: [3, 4, 6] },
      c: { minSpan: 3, defaultSpan: 4, maxSpan: 6, allowedSpans: [3, 4, 6] },
    }
    const check = canResizeWidgetCard(
      [card('c1', 'a', 3, 'plugin'), card('c2', 'b', 6, 'plugin'), card('c3', 'c', 3, 'plugin')],
      'c1',
      'widen',
      customCatalog,
    )
    expect(check.allowed).toBe(true)

    // When shrinking a lone card in A-mode, returns NO_EXPANDABLE_SIBLING
    const loneShrink = resizeWidgetCard([card('c1', 'world-clocks', 6)], 'c1', 'shrink')
    expect(loneShrink.ok).toBe(false)
    expect(loneShrink.reasonCode).toBe('NO_EXPANDABLE_SIBLING')

    // When two maxSpan=6 cards are [6, 6], shrinking either cannot expand sibling past 6
    const lockedPair = resizeWidgetCard(
      [card('c1', 'world-clocks', 6), card('c2', 'cpu-usage', 6)],
      'c1',
      'shrink',
    )
    expect(lockedPair.ok).toBe(false)
    expect(lockedPair.reasonCode).toBe('NO_EXPANDABLE_SIBLING')
  })

  it('supports add, replace, remove, reorder, and move while always keeping layouts valid', () => {
    // Add 1 -> 2 -> 3 -> 4 -> reject 5th
    const r1 = addWidgetCard([], { id: 'c1', source: 'builtin', widgetType: 'world-clocks' })
    expect(r1.ok).toBe(true)
    expect(r1.cards.map(c => c.span)).toEqual([6])

    const r2 = addWidgetCard(r1.cards, { id: 'c2', source: 'builtin', widgetType: 'cpu-usage' })
    expect(r2.ok).toBe(true)
    expect(r2.cards.map(c => c.span)).toEqual([6, 6])
    expect(sumSpans(r2.cards)).toBe(12)

    const r3 = addWidgetCard(r2.cards, { id: 'c3', source: 'builtin', widgetType: 'memory-usage' })
    expect(r3.ok).toBe(true)
    expect(r3.cards.map(c => c.span)).toEqual([4, 4, 4])
    expect(sumSpans(r3.cards)).toBe(12)

    const r4 = addWidgetCard(r3.cards, { id: 'c4', source: 'builtin', widgetType: 'network-speed' })
    expect(r4.ok).toBe(true)
    expect(r4.cards.map(c => c.span)).toEqual([3, 3, 3, 3])
    expect(sumSpans(r4.cards)).toBe(12)

    const r5 = addWidgetCard(r4.cards, { id: 'c5', source: 'builtin', widgetType: 'floating-notes' })
    expect(r5.ok).toBe(false)
    expect(r5.reasonCode).toBe('MAX_CARDS_REACHED')

    const dup = addWidgetCard(r2.cards, { id: 'c1', source: 'builtin', widgetType: 'floating-notes' })
    expect(dup.ok).toBe(false)
    expect(dup.reasonCode).toBe('DUPLICATE_CARD_ID')

    // Replace in place preserving slot order
    const replaced = replaceWidgetCard(r4.cards, 'c2', {
      id: 'c2-new',
      source: 'builtin',
      widgetType: 'now-playing',
    })
    expect(replaced.ok).toBe(true)
    expect(replaced.cards.map(c => c.widgetType)).toEqual([
      'world-clocks',
      'now-playing',
      'memory-usage',
      'network-speed',
    ])
    expect(sumSpans(replaced.cards)).toBe(12)

    // Remove collapses cleanly back to 3 cards summing to 12
    const removed = removeWidgetCard(replaced.cards, 'c4')
    expect(removed.ok).toBe(true)
    expect(removed.cards).toHaveLength(3)
    expect(sumSpans(removed.cards)).toBe(12)

    // Reorder preserves spans and updates positions
    const widened = resizeWidgetCard(removed.cards, 'c1', 'widen')
    expect(widened.ok).toBe(true)
    expect(widened.cards.map(c => c.span)).toEqual([6, 3, 3])

    const reordered = reorderWidgetCards(widened.cards, 'c1', 2)
    expect(reordered.ok).toBe(true)
    expect(reordered.cards.map(c => c.id)).toEqual(['c2-new', 'c3', 'c1'])
    expect(reordered.cards.map(c => c.span)).toEqual([3, 3, 6])

    const movedLeft = moveWidgetCard(reordered.cards, 'c1', 'left')
    expect(movedLeft.ok).toBe(true)
    expect(movedLeft.cards.map(c => c.id)).toEqual(['c2-new', 'c1', 'c3'])

    const boundary = moveWidgetCard(movedLeft.cards, 'c2-new', 'left')
    expect(boundary.ok).toBe(false)
    expect(boundary.reasonCode).toBe('AT_BOUNDARY')
  })

  it('preserves unknown widgetTypes safely without crashing or corrupting valid siblings', () => {
    const constraints = resolveWidgetConstraints('future-phase3-widget')
    expect(constraints).toEqual({
      minSpan: 3,
      defaultSpan: 4,
      maxSpan: 12,
      allowedSpans: [3, 4, 6, 9, 12],
    })

    const mixed = normalizeWidgetLayout([
      card('c1', 'world-clocks', 4),
      card('c2', 'future-phase3-widget', 6, 'plugin'),
      card('c3', 'cpu-usage', 4),
    ])
    expect(mixed).toHaveLength(3)
    expect(mixed[1]?.widgetType).toBe('future-phase3-widget')
    expect(sumSpans(mixed)).toBe(12)
  })
})
