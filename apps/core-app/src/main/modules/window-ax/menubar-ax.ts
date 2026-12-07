import { defaultWindowAxExecRunner } from './exec-runner'
import {
  MAC_AX_MENUBAR_LIST_SCRIPT,
  MAC_AX_MENUBAR_PRESS_SCRIPT,
  parseAxActionResult,
  parseMacMenuBarSnapshot
} from './mac-ax-scripts'
import {
  type MenuBarEnumerationBudget,
  type MenuBarItemRecord,
  type MenuBarSearchHit,
  type MenuBarSnapshot,
  type WindowAxExecRunner,
  WindowAxUnsupportedError
} from './types'
import { fuzzyScoreText } from './window-switcher'

export const DEFAULT_MENUBAR_BUDGET: MenuBarEnumerationBudget = Object.freeze({
  maxDepth: 4,
  maxNodes: 400,
  maxItems: 250,
  maxChildrenPerMenu: 60,
  timeBudgetMs: 600,
  timeoutMs: 3_000
})

export const DEFAULT_MENUBAR_CACHE_TTL_MS = 2_500

export function normalizeMenuBarBudget(
  partial?: Partial<MenuBarEnumerationBudget>
): MenuBarEnumerationBudget {
  return Object.freeze({
    maxDepth: Math.min(
      Math.max(Math.trunc(partial?.maxDepth ?? DEFAULT_MENUBAR_BUDGET.maxDepth), 1),
      6
    ),
    maxNodes: Math.min(
      Math.max(Math.trunc(partial?.maxNodes ?? DEFAULT_MENUBAR_BUDGET.maxNodes), 10),
      800
    ),
    maxItems: Math.min(
      Math.max(Math.trunc(partial?.maxItems ?? DEFAULT_MENUBAR_BUDGET.maxItems), 10),
      500
    ),
    maxChildrenPerMenu: Math.min(
      Math.max(
        Math.trunc(partial?.maxChildrenPerMenu ?? DEFAULT_MENUBAR_BUDGET.maxChildrenPerMenu),
        5
      ),
      120
    ),
    timeBudgetMs: Math.min(
      Math.max(Math.trunc(partial?.timeBudgetMs ?? DEFAULT_MENUBAR_BUDGET.timeBudgetMs), 50),
      2_500
    ),
    timeoutMs: Math.min(
      Math.max(Math.trunc(partial?.timeoutMs ?? DEFAULT_MENUBAR_BUDGET.timeoutMs), 500),
      5_000
    )
  })
}

/**
 * Fuzzy-searches enumerated menu bar items by leaf title, full breadcrumb (`File > Export > PDF…`),
 * and breadcrumb acronym (e.g. `fep` matching `File > Export > PDF…`).
 */
export function searchMenuBarItems(
  items: readonly MenuBarItemRecord[],
  query: string,
  limit = 60
): readonly MenuBarSearchHit[] {
  const trimmed = query.trim()
  if (!trimmed) {
    return Object.freeze(
      items.slice(0, limit).map((item, idx) =>
        Object.freeze({
          item,
          score: Math.max(1, 1000 - idx)
        })
      )
    )
  }

  const lower = trimmed.toLowerCase()
  const hits: MenuBarSearchHit[] = []

  for (const item of items) {
    const leafScore = fuzzyScoreText(trimmed, item.title)
    const breadcrumbScore = fuzzyScoreText(trimmed, item.breadcrumb)
    const acronym = item.path
      .map((seg) => seg.trim()[0] ?? '')
      .join('')
      .toLowerCase()
    const acronymScore = acronym && acronym.startsWith(lower) ? 145 : 0

    // Favor leaf title matches over deep parent matches.
    const best = Math.max(leafScore > 0 ? leafScore + 25 : 0, breadcrumbScore, acronymScore)
    if (best <= 0) continue

    // Shorter breadcrumb paths win ties (more direct menu items).
    const depthPenalty = Math.max(0, (item.path.length - 2) * 3)
    hits.push(
      Object.freeze({
        item,
        score: Math.max(1, best - depthPenalty)
      })
    )
  }

  hits.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    return left.item.breadcrumb.localeCompare(right.item.breadcrumb)
  })
  return Object.freeze(hits.slice(0, Math.max(1, limit)))
}

export interface MenuBarAxServiceOptions {
  readonly platform?: NodeJS.Platform
  readonly execRunner?: WindowAxExecRunner
  readonly budget?: Partial<MenuBarEnumerationBudget>
  readonly cacheTtlMs?: number
  readonly now?: () => number
}

export class MenuBarAxService {
  private readonly platform: NodeJS.Platform
  private readonly execRunner: WindowAxExecRunner
  private readonly budget: MenuBarEnumerationBudget
  private readonly cacheTtlMs: number
  private readonly now: () => number
  private cachedSnapshot: MenuBarSnapshot | null = null

  constructor(options: MenuBarAxServiceOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.execRunner = options.execRunner ?? defaultWindowAxExecRunner
    this.budget = normalizeMenuBarBudget(options.budget)
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? DEFAULT_MENUBAR_CACHE_TTL_MS)
    this.now = options.now ?? (() => Date.now())
  }

  invalidateCache(): void {
    this.cachedSnapshot = null
  }

  async enumerateFrontmost(
    options: {
      forceRefresh?: boolean
      budget?: Partial<MenuBarEnumerationBudget>
      signal?: AbortSignal
    } = {}
  ): Promise<MenuBarSnapshot> {
    if (this.platform !== 'darwin') {
      throw new WindowAxUnsupportedError(
        'platform-unsupported',
        'Menu bar item search requires macOS Accessibility APIs'
      )
    }
    const currentNow = this.now()
    if (
      !options.forceRefresh &&
      !options.budget &&
      this.cachedSnapshot &&
      currentNow - this.cachedSnapshot.capturedAt < this.cacheTtlMs
    ) {
      return this.cachedSnapshot
    }

    const effectiveBudget = options.budget
      ? normalizeMenuBarBudget({ ...this.budget, ...options.budget })
      : this.budget

    const result = await this.execRunner(
      '/usr/bin/osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        MAC_AX_MENUBAR_LIST_SCRIPT,
        String(effectiveBudget.maxDepth),
        String(effectiveBudget.maxNodes),
        String(effectiveBudget.maxItems),
        String(effectiveBudget.maxChildrenPerMenu),
        String(effectiveBudget.timeBudgetMs)
      ],
      {
        timeoutMs: effectiveBudget.timeoutMs,
        cwd: '/usr/bin',
        env: { PATH: '/usr/bin:/bin' },
        signal: options.signal
      }
    )

    const snapshot = parseMacMenuBarSnapshot(result.stdout, this.now())
    if (!options.budget) {
      this.cachedSnapshot = snapshot
    }
    return snapshot
  }

  async searchFrontmost(
    query: string,
    options: { forceRefresh?: boolean; limit?: number; signal?: AbortSignal } = {}
  ): Promise<{ readonly snapshot: MenuBarSnapshot; readonly hits: readonly MenuBarSearchHit[] }> {
    const snapshot = await this.enumerateFrontmost({
      forceRefresh: options.forceRefresh,
      signal: options.signal
    })
    const hits = searchMenuBarItems(snapshot.items, query, options.limit)
    return Object.freeze({ snapshot, hits })
  }

  async pressItem(
    target: {
      readonly pid: number
      readonly startTime: string
      readonly bundleId: string | null
      readonly path: readonly string[]
    },
    options: { signal?: AbortSignal } = {}
  ): Promise<void> {
    if (this.platform !== 'darwin') {
      throw new WindowAxUnsupportedError(
        'platform-unsupported',
        'Menu bar AXPress requires macOS Accessibility APIs'
      )
    }
    if (
      !Number.isSafeInteger(target.pid) ||
      target.pid < 1 ||
      target.path.length < 2 ||
      target.path.length > 7
    ) {
      throw new TypeError('MENUBAR_AX_INVALID_TARGET')
    }

    const result = await this.execRunner(
      '/usr/bin/osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        MAC_AX_MENUBAR_PRESS_SCRIPT,
        String(target.pid),
        target.startTime,
        target.bundleId ?? '',
        JSON.stringify(target.path)
      ],
      {
        timeoutMs: this.budget.timeoutMs,
        cwd: '/usr/bin',
        env: { PATH: '/usr/bin:/bin' },
        signal: options.signal
      }
    )

    parseAxActionResult(result.stdout, 'darwin')
    this.invalidateCache()
  }
}
