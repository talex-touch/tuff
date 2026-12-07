import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  AxRect,
  AxWindowInfo,
  DisplayBounds,
  WindowLayout,
  WindowLayoutApplyPlan,
  WindowLayoutDisplay,
  WindowLayoutEntry,
  WindowLayoutPlannedMove,
  WindowLayoutSummary
} from './types'
import {
  clampRectToBounds,
  findDisplayForRect,
  fromNormalizedRect,
  normalizeRect,
  orderDisplays,
  toNormalizedRect
} from './window-geometry'

export const MAX_SAVED_LAYOUTS = 64
export const MAX_WINDOWS_PER_LAYOUT = 64
export const MAX_LAYOUT_NAME_LENGTH = 80
export const MAX_LAYOUT_FILE_BYTES = 512 * 1024

interface LayoutFileEnvelope {
  readonly version: 1
  readonly layouts: readonly WindowLayout[]
}

export function sanitizeLayoutName(rawName: string): string {
  const cleaned = rawName
    .replace(/[\0\r\n\t]+/g, ' ')
    .trim()
    .slice(0, MAX_LAYOUT_NAME_LENGTH)
  if (!cleaned) {
    throw new TypeError('WINDOW_LAYOUT_NAME_INVALID')
  }
  return cleaned
}

export function buildDisplayKey(display: DisplayBounds): string {
  return `${display.id}:${display.frame.width}x${display.frame.height}@${display.frame.x},${display.frame.y}`
}

/**
 * Captures the current multi-window / multi-display frame arrangement into a portable JSON layout.
 */
export function captureLayoutFromSnapshot(
  rawName: string,
  windows: readonly AxWindowInfo[],
  displays: readonly DisplayBounds[],
  options: { id?: string; now?: Date; existingCreatedAt?: string } = {}
): WindowLayout {
  const name = sanitizeLayoutName(rawName)
  const orderedDisplays = orderDisplays(displays)
  if (orderedDisplays.length === 0) {
    throw new Error('WINDOW_AX_NO_DISPLAYS')
  }
  const nowIso = (options.now ?? new Date()).toISOString()

  const layoutDisplays: WindowLayoutDisplay[] = orderedDisplays.map((display, idx) =>
    Object.freeze({
      id: display.id,
      index: idx,
      isPrimary: display.isPrimary,
      frame: normalizeRect(display.frame),
      visibleFrame: normalizeRect(display.visibleFrame)
    })
  )

  const layoutWindows: WindowLayoutEntry[] = windows
    .filter((win) => !win.isMinimized)
    .slice(0, MAX_WINDOWS_PER_LAYOUT)
    .map((win) => {
      const display = findDisplayForRect(win.frame, orderedDisplays)
      const displayIndex = orderedDisplays.findIndex((d) => d.id === display.id)
      const normalizedFrame = normalizeRect(win.frame)
      return Object.freeze({
        appName: win.appName,
        bundleId: win.bundleId,
        titleHint: win.title.slice(0, 128),
        displayIndex: displayIndex >= 0 ? displayIndex : 0,
        displayKey: buildDisplayKey(display),
        frame: normalizedFrame,
        relativeFrame: toNormalizedRect(normalizedFrame, display.visibleFrame),
        isFront: win.isFront
      })
    })

  return Object.freeze({
    version: 1,
    id: options.id ?? `layout_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
    name,
    createdAt: options.existingCreatedAt ?? nowIso,
    updatedAt: nowIso,
    displays: Object.freeze(layoutDisplays),
    windows: Object.freeze(layoutWindows)
  })
}

export function summarizeLayout(layout: WindowLayout): WindowLayoutSummary {
  return Object.freeze({
    id: layout.id,
    name: layout.name,
    windowCount: layout.windows.length,
    displayCount: layout.displays.length,
    updatedAt: layout.updatedAt
  })
}

function scoreWindowMatch(entry: WindowLayoutEntry, candidate: AxWindowInfo): number {
  const entryBundle = entry.bundleId?.toLowerCase() ?? ''
  const candidateBundle = candidate.bundleId?.toLowerCase() ?? ''
  const entryApp = entry.appName.toLowerCase()
  const candidateApp = candidate.appName.toLowerCase()

  let baseScore = 0
  if (entryBundle && candidateBundle && entryBundle === candidateBundle) {
    baseScore = 60
  } else if (entryApp && candidateApp && entryApp === candidateApp) {
    baseScore = 35
  } else {
    return 0
  }

  const hint = entry.titleHint.trim().toLowerCase()
  const title = candidate.title.trim().toLowerCase()
  if (hint && title) {
    if (hint === title) {
      baseScore += 40
    } else if (title.includes(hint) || hint.includes(title)) {
      baseScore += 20
    }
  }
  return baseScore
}

function resolveTargetDisplay(
  entry: WindowLayoutEntry,
  orderedDisplays: readonly DisplayBounds[]
): DisplayBounds {
  const byExactKey = orderedDisplays.find((d) => buildDisplayKey(d) === entry.displayKey)
  if (byExactKey) return byExactKey

  const savedDisplayId = entry.displayKey.split(':')[0] ?? ''
  if (savedDisplayId) {
    const byId = orderedDisplays.find((d) => d.id === savedDisplayId)
    if (byId) return byId
  }

  if (entry.displayIndex >= 0 && entry.displayIndex < orderedDisplays.length) {
    return orderedDisplays[entry.displayIndex]!
  }

  return orderedDisplays.find((d) => d.isPrimary) ?? orderedDisplays[0]!
}

function computeRestoredFrame(
  entry: WindowLayoutEntry,
  targetDisplay: DisplayBounds,
  layoutDisplays: readonly WindowLayoutDisplay[]
): AxRect {
  const originalDisplay = layoutDisplays[entry.displayIndex]
  const sameGeometry =
    originalDisplay &&
    originalDisplay.visibleFrame.x === targetDisplay.visibleFrame.x &&
    originalDisplay.visibleFrame.y === targetDisplay.visibleFrame.y &&
    originalDisplay.visibleFrame.width === targetDisplay.visibleFrame.width &&
    originalDisplay.visibleFrame.height === targetDisplay.visibleFrame.height

  if (sameGeometry) {
    return clampRectToBounds(entry.frame, targetDisplay.visibleFrame)
  }
  return fromNormalizedRect(entry.relativeFrame, targetDisplay.visibleFrame)
}

/**
 * Computes a deterministic 1-to-1 matching plan between a saved layout's slots and
 * currently running windows. Never matches unrelated applications and never double-assigns a window.
 */
export function planLayoutApplication(
  layout: WindowLayout,
  currentWindows: readonly AxWindowInfo[],
  currentDisplays: readonly DisplayBounds[]
): WindowLayoutApplyPlan {
  const orderedDisplays = orderDisplays(currentDisplays)
  if (orderedDisplays.length === 0) {
    return Object.freeze({
      moves: Object.freeze([]),
      skippedEntries: Object.freeze([...layout.windows])
    })
  }

  const candidatePairs: Array<{
    entryIndex: number
    windowIndex: number
    score: number
  }> = []

  for (let ei = 0; ei < layout.windows.length; ei += 1) {
    const entry = layout.windows[ei]!
    for (let wi = 0; wi < currentWindows.length; wi += 1) {
      const candidate = currentWindows[wi]!
      const score = scoreWindowMatch(entry, candidate)
      if (score > 0) {
        candidatePairs.push({ entryIndex: ei, windowIndex: wi, score })
      }
    }
  }

  // Greedy highest-score 1-to-1 assignment (deterministic tie-break by entryIndex then windowIndex).
  candidatePairs.sort(
    (left, right) =>
      right.score - left.score ||
      left.entryIndex - right.entryIndex ||
      left.windowIndex - right.windowIndex
  )

  const assignedEntries = new Set<number>()
  const assignedWindows = new Set<number>()
  const matchedByEntry = new Map<number, { windowIndex: number; score: number }>()

  for (const pair of candidatePairs) {
    if (assignedEntries.has(pair.entryIndex) || assignedWindows.has(pair.windowIndex)) continue
    assignedEntries.add(pair.entryIndex)
    assignedWindows.add(pair.windowIndex)
    matchedByEntry.set(pair.entryIndex, { windowIndex: pair.windowIndex, score: pair.score })
  }

  const moves: WindowLayoutPlannedMove[] = []
  const skippedEntries: WindowLayoutEntry[] = []

  for (let ei = 0; ei < layout.windows.length; ei += 1) {
    const entry = layout.windows[ei]!
    const match = matchedByEntry.get(ei)
    if (!match) {
      skippedEntries.push(entry)
      continue
    }
    const targetWindow = currentWindows[match.windowIndex]!
    const targetDisplay = resolveTargetDisplay(entry, orderedDisplays)
    const targetFrame = computeRestoredFrame(entry, targetDisplay, layout.displays)
    moves.push(
      Object.freeze({
        entry,
        targetWindow,
        targetDisplay,
        targetFrame,
        matchScore: match.score
      })
    )
  }

  return Object.freeze({
    moves: Object.freeze(moves),
    skippedEntries: Object.freeze(skippedEntries)
  })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validateRectObject(raw: unknown): AxRect | null {
  if (!isPlainRecord(raw)) return null
  const x = Number(raw.x)
  const y = Number(raw.y)
  const width = Number(raw.width)
  const height = Number(raw.height)
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1
  ) {
    return null
  }
  return Object.freeze({
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height)
  })
}

function validateNormalizedRect(raw: unknown): WindowLayoutEntry['relativeFrame'] | null {
  if (!isPlainRecord(raw)) return null
  const x = Number(raw.x)
  const y = Number(raw.y)
  const width = Number(raw.width)
  const height = Number(raw.height)
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    x < 0 ||
    x > 1 ||
    y < 0 ||
    y > 1 ||
    width <= 0 ||
    width > 1 ||
    height <= 0 ||
    height > 1
  ) {
    return null
  }
  return Object.freeze({ x, y, width, height })
}

function parsePersistedLayout(raw: unknown): WindowLayout | null {
  if (!isPlainRecord(raw)) return null
  if (raw.version !== 1) return null
  if (typeof raw.id !== 'string' || !/^layout_[a-zA-Z0-9_-]{4,40}$/.test(raw.id)) return null
  if (
    typeof raw.name !== 'string' ||
    raw.name.trim().length < 1 ||
    raw.name.length > MAX_LAYOUT_NAME_LENGTH
  ) {
    return null
  }
  if (typeof raw.createdAt !== 'string' || typeof raw.updatedAt !== 'string') return null
  if (!Array.isArray(raw.displays) || raw.displays.length < 1 || raw.displays.length > 16) {
    return null
  }
  if (!Array.isArray(raw.windows) || raw.windows.length > MAX_WINDOWS_PER_LAYOUT) return null

  const displays: WindowLayoutDisplay[] = []
  for (const rawDisplay of raw.displays) {
    if (!isPlainRecord(rawDisplay)) return null
    const frame = validateRectObject(rawDisplay.frame)
    const visibleFrame = validateRectObject(rawDisplay.visibleFrame)
    if (!frame || !visibleFrame || typeof rawDisplay.id !== 'string' || !rawDisplay.id) return null
    displays.push(
      Object.freeze({
        id: rawDisplay.id.slice(0, 128),
        index: Number.isSafeInteger(rawDisplay.index) ? Number(rawDisplay.index) : displays.length,
        isPrimary: Boolean(rawDisplay.isPrimary),
        frame,
        visibleFrame
      })
    )
  }

  const windows: WindowLayoutEntry[] = []
  for (const rawWin of raw.windows) {
    if (!isPlainRecord(rawWin)) return null
    const frame = validateRectObject(rawWin.frame)
    const relativeFrame = validateNormalizedRect(rawWin.relativeFrame)
    if (!frame || !relativeFrame || typeof rawWin.appName !== 'string' || !rawWin.appName)
      return null
    windows.push(
      Object.freeze({
        appName: rawWin.appName.slice(0, 128),
        bundleId:
          typeof rawWin.bundleId === 'string' && rawWin.bundleId.length > 0
            ? rawWin.bundleId.slice(0, 256)
            : null,
        titleHint: typeof rawWin.titleHint === 'string' ? rawWin.titleHint.slice(0, 128) : '',
        displayIndex:
          Number.isSafeInteger(rawWin.displayIndex) && Number(rawWin.displayIndex) >= 0
            ? Number(rawWin.displayIndex)
            : 0,
        displayKey: typeof rawWin.displayKey === 'string' ? rawWin.displayKey.slice(0, 192) : '',
        frame,
        relativeFrame,
        isFront: Boolean(rawWin.isFront)
      })
    )
  }

  return Object.freeze({
    version: 1,
    id: raw.id,
    name: raw.name.trim(),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    displays: Object.freeze(displays),
    windows: Object.freeze(windows)
  })
}

/**
 * Atomic JSON store for named window layouts / rooms.
 * Supports either disk persistence (when `filePath` is given) or in-memory storage (for headless tests).
 */
export class WindowLayoutStore {
  private readonly filePath: string | null
  private loaded = false
  private layouts = new Map<string, WindowLayout>()

  constructor(filePath: string | null = null) {
    this.filePath = filePath
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    if (!this.filePath) return

    let rawText: string
    try {
      const stat = await fs.lstat(this.filePath)
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_LAYOUT_FILE_BYTES) {
        return
      }
      rawText = await fs.readFile(this.filePath, 'utf8')
    } catch {
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      return
    }
    if (!isPlainRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.layouts)) {
      return
    }
    for (const rawLayout of parsed.layouts.slice(0, MAX_SAVED_LAYOUTS)) {
      const layout = parsePersistedLayout(rawLayout)
      if (layout) {
        this.layouts.set(layout.id, layout)
      }
    }
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return
    const dir = path.dirname(this.filePath)
    await fs.mkdir(dir, { recursive: true })
    const envelope: LayoutFileEnvelope = {
      version: 1,
      layouts: [...this.layouts.values()].slice(0, MAX_SAVED_LAYOUTS)
    }
    const serialized = `${JSON.stringify(envelope, null, 2)}\n`
    if (Buffer.byteLength(serialized, 'utf8') > MAX_LAYOUT_FILE_BYTES) {
      throw new Error('WINDOW_LAYOUT_STORAGE_LIMIT')
    }
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    await fs.writeFile(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(tmpPath, this.filePath)
  }

  async list(): Promise<readonly WindowLayout[]> {
    await this.ensureLoaded()
    return Object.freeze(
      [...this.layouts.values()].sort((left, right) =>
        right.updatedAt.localeCompare(left.updatedAt)
      )
    )
  }

  async get(idOrName: string): Promise<WindowLayout | null> {
    await this.ensureLoaded()
    const direct = this.layouts.get(idOrName)
    if (direct) return direct
    const lower = idOrName.trim().toLowerCase()
    for (const layout of this.layouts.values()) {
      if (layout.name.toLowerCase() === lower) return layout
    }
    return null
  }

  async save(
    rawName: string,
    windows: readonly AxWindowInfo[],
    displays: readonly DisplayBounds[],
    now = new Date()
  ): Promise<WindowLayout> {
    await this.ensureLoaded()
    const name = sanitizeLayoutName(rawName)
    const existing = await this.get(name)
    if (!existing && this.layouts.size >= MAX_SAVED_LAYOUTS) {
      throw new Error('WINDOW_LAYOUT_LIMIT_REACHED')
    }
    const layout = captureLayoutFromSnapshot(name, windows, displays, {
      id: existing?.id,
      existingCreatedAt: existing?.createdAt,
      now
    })
    this.layouts.set(layout.id, layout)
    await this.persist()
    return layout
  }

  async delete(idOrName: string): Promise<boolean> {
    await this.ensureLoaded()
    const existing = await this.get(idOrName)
    if (!existing) return false
    this.layouts.delete(existing.id)
    await this.persist()
    return true
  }
}
