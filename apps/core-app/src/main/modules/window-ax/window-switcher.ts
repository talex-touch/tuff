import type {
  AxWindowInfo,
  QuitSafetyAssessment,
  WindowSwitchCandidate,
  WindowSwitchDirection
} from './types'

export const QUIT_APP_SHORTCUT_HINT = '⌃⇧Q'
export const MAX_MRU_WINDOW_ENTRIES = 256

const UNSAVED_TITLE_PATTERNS: readonly RegExp[] = Object.freeze([
  /^\s*[•●*]\s+/,
  /\s+[•●*]\s*$/,
  /\s+[—–-]\s*(?:edited|modified|unsaved)\b/i,
  /\((?:edited|modified|unsaved|未保存|已修改)\)/i,
  /\[(?:edited|modified|unsaved|未保存|已修改)\]/i,
  /\buntitled(?:\s+\d+)?\b/i
])

const EDITOR_OR_CREATIVE_BUNDLES = new Set([
  'com.microsoft.vscode',
  'com.todesktop.230313mzl4w4u92', // Cursor
  'com.apple.dt.xcode',
  'com.jetbrains.intellij',
  'com.apple.textedit',
  'com.apple.iwork.pages',
  'com.apple.iwork.numbers',
  'com.apple.iwork.keynote',
  'com.adobe.photoshop',
  'com.figma.desktop',
  'md.obsidian'
])

/**
 * Evaluates whether quitting the owning application carries elevated unsaved-work risk.
 * Always recommends explicit confirmation for quit actions in the Switch Windows flow.
 */
export function assessQuitRisk(
  window: Pick<AxWindowInfo, 'appName' | 'title' | 'bundleId' | 'hasUnsavedDocument'>
): QuitSafetyAssessment {
  if (window.hasUnsavedDocument) {
    return Object.freeze({
      highRisk: true,
      requiresConfirmation: true,
      reason: 'Window reports unsaved document modifications',
      shortcutHint: QUIT_APP_SHORTCUT_HINT
    })
  }
  if (UNSAVED_TITLE_PATTERNS.some((pattern) => pattern.test(window.title))) {
    return Object.freeze({
      highRisk: true,
      requiresConfirmation: true,
      reason: 'Window title indicates unsaved or edited content',
      shortcutHint: QUIT_APP_SHORTCUT_HINT
    })
  }
  const lowerBundle = window.bundleId?.toLowerCase() ?? ''
  if (lowerBundle && EDITOR_OR_CREATIVE_BUNDLES.has(lowerBundle)) {
    return Object.freeze({
      highRisk: true,
      requiresConfirmation: true,
      reason: 'Editor or creative app may hold unsaved buffers',
      shortcutHint: QUIT_APP_SHORTCUT_HINT
    })
  }
  return Object.freeze({
    highRisk: false,
    requiresConfirmation: true,
    reason: 'Quitting an application closes all of its open windows',
    shortcutHint: QUIT_APP_SHORTCUT_HINT
  })
}

/**
 * Fast, deterministic subsequence + word-boundary fuzzy scorer.
 * Returns 0 when `query` does not match `candidate`.
 */
export function fuzzyScoreText(query: string, candidate: string): number {
  const needle = query.trim().toLowerCase()
  if (!needle) return 1
  const hay = candidate.toLowerCase()
  if (!hay) return 0

  if (hay === needle) return 200
  if (hay.startsWith(needle)) return 160 - Math.min(20, hay.length - needle.length)

  const substringIdx = hay.indexOf(needle)
  if (substringIdx >= 0) {
    const atWordBoundary = substringIdx === 0 || /[\s\-_./:>—–|]/.test(hay[substringIdx - 1] ?? '')
    return (atWordBoundary ? 130 : 100) - Math.min(30, substringIdx)
  }

  // Multi-token AND match (e.g. "vsc auth" -> "Visual Studio Code auth.ts")
  const tokens = needle.split(/\s+/).filter(Boolean)
  if (tokens.length > 1) {
    let total = 0
    for (const token of tokens) {
      const tokenScore = fuzzyScoreText(token, hay)
      if (tokenScore <= 0) return 0
      total += tokenScore
    }
    return Math.round(total / tokens.length) + 15
  }

  // Single-token subsequence / acronym match
  let qIdx = 0
  let consecutive = 0
  let score = 0
  for (let hIdx = 0; hIdx < hay.length && qIdx < needle.length; hIdx += 1) {
    if (hay[hIdx] === needle[qIdx]) {
      qIdx += 1
      consecutive += 1
      const boundary = hIdx === 0 || /[\s\-_./:>—–|]/.test(hay[hIdx - 1] ?? '')
      score += 4 + consecutive * 3 + (boundary ? 10 : 0)
    } else {
      consecutive = 0
    }
  }
  if (qIdx !== needle.length) return 0
  return Math.max(1, score - Math.floor(hay.length / 8))
}

/**
 * In-memory bounded MRU activation tracker keyed strictly by stable native window ID.
 * Never persists window titles or identities to disk.
 */
export class WindowMruTracker {
  private readonly order: string[] = []
  private readonly maxEntries: number

  constructor(maxEntries = MAX_MRU_WINDOW_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  recordFocus(windowNativeId: string): void {
    if (!windowNativeId) return
    const existingIdx = this.order.indexOf(windowNativeId)
    if (existingIdx >= 0) {
      this.order.splice(existingIdx, 1)
    }
    this.order.unshift(windowNativeId)
    if (this.order.length > this.maxEntries) {
      this.order.length = this.maxEntries
    }
  }

  snapshot(): readonly string[] {
    return Object.freeze([...this.order])
  }

  rankOf(windowNativeId: string): number {
    return this.order.indexOf(windowNativeId)
  }

  clear(): void {
    this.order.length = 0
  }
}

export interface SearchSwitchWindowsOptions {
  readonly direction?: WindowSwitchDirection
  readonly mruIds?: readonly string[]
}

/**
 * Fuzzy-searches and orders open windows for `Switch Windows` (forward) and
 * `Switch Windows Backwards` (reverse cycle).
 */
export function searchSwitchableWindows(
  windows: readonly AxWindowInfo[],
  query: string,
  options: SearchSwitchWindowsOptions = {}
): readonly WindowSwitchCandidate[] {
  const direction = options.direction ?? 'forward'
  const mruIds = options.mruIds ?? []
  const trimmed = query.trim()

  const rankMap = new Map<string, number>()
  mruIds.forEach((id, idx) => rankMap.set(id, idx))

  const baseOrdered = windows.map((window, originalIndex) => {
    const mruRank = rankMap.get(window.nativeId) ?? mruIds.length + originalIndex
    return {
      window,
      mruRank,
      originalIndex,
      quitSafety: assessQuitRisk(window)
    }
  })

  if (!trimmed) {
    // Empty query: frontmost window goes to the end so pressing Enter immediately switches
    // to the most recently used OTHER window (Cmd+Tab / Switch Windows semantics).
    const nonFront = baseOrdered
      .filter((entry) => !entry.window.isFront)
      .sort((a, b) => a.mruRank - b.mruRank || a.originalIndex - b.originalIndex)
    const front = baseOrdered
      .filter((entry) => entry.window.isFront)
      .sort((a, b) => a.mruRank - b.mruRank || a.originalIndex - b.originalIndex)

    const ordered =
      direction === 'backward' ? [...nonFront.reverse(), ...front] : [...nonFront, ...front]

    return Object.freeze(
      ordered.map((entry, idx) =>
        Object.freeze({
          window: entry.window,
          score: Math.max(1, 1000 - idx),
          mruRank: entry.mruRank,
          quitSafety: entry.quitSafety
        })
      )
    )
  }

  const matched: WindowSwitchCandidate[] = []
  for (const entry of baseOrdered) {
    const appScore = fuzzyScoreText(trimmed, entry.window.appName)
    const titleScore = fuzzyScoreText(trimmed, entry.window.title)
    const combinedScore = fuzzyScoreText(trimmed, `${entry.window.appName} ${entry.window.title}`)
    const bundleScore = entry.window.bundleId
      ? Math.round(fuzzyScoreText(trimmed, entry.window.bundleId) * 0.7)
      : 0

    const best = Math.max(appScore, titleScore, combinedScore, bundleScore)
    if (best <= 0) continue

    const mruBonus = Math.max(0, 20 - Math.min(20, entry.mruRank))
    matched.push(
      Object.freeze({
        window: entry.window,
        score: best + mruBonus,
        mruRank: entry.mruRank,
        quitSafety: entry.quitSafety
      })
    )
  }

  matched.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    return direction === 'backward' ? right.mruRank - left.mruRank : left.mruRank - right.mruRank
  })

  return Object.freeze(matched)
}
