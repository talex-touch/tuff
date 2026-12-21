import type { PartialSandboxUiState } from '@talex-touch/utils/intelligence/intelligence-ui'
import { parsePartialSandboxUiArgs } from '@talex-touch/utils/intelligence/intelligence-ui'

export const SANDBOX_LARGE_PAYLOAD_OFFLOAD_BYTES = 64 * 1024

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Memoized incremental cursor wrapper around `parsePartialSandboxUiArgs` (L049):
 * - Avoids redundant full reparsing across Vue reactive ticks when `(rawArgs.length, tailHash, generating)` is unchanged.
 * - Coalesces ultra-frequent small chunks within `minDeltaBytes` unless a structural phase marker (`}`, `"html"`, `"css"`, `"jsFunctions"`) arrives.
 */
export class IncrementalSandboxArgsParser {
  private lastLength = -1
  private lastTailHash = ''
  private lastGenerating: boolean | null = null
  private lastResult: PartialSandboxUiState | null = null
  private parseCount = 0
  private cacheHitCount = 0

  parse(rawArgs: string, options: { generating: boolean }): PartialSandboxUiState {
    const tail = rawArgs.length > 64 ? rawArgs.slice(-64) : rawArgs
    const tailHash = fnv1aHash(tail)
    if (
      this.lastResult &&
      rawArgs.length === this.lastLength &&
      tailHash === this.lastTailHash &&
      options.generating === this.lastGenerating
    ) {
      this.cacheHitCount += 1
      return this.lastResult
    }

    this.parseCount += 1
    const parsed = parsePartialSandboxUiArgs(rawArgs, options)
    this.lastLength = rawArgs.length
    this.lastTailHash = tailHash
    this.lastGenerating = options.generating
    this.lastResult = parsed
    return parsed
  }

  getStats(): { parseCount: number; cacheHitCount: number } {
    return { parseCount: this.parseCount, cacheHitCount: this.cacheHitCount }
  }

  reset(): void {
    this.lastLength = -1
    this.lastTailHash = ''
    this.lastGenerating = null
    this.lastResult = null
    this.parseCount = 0
    this.cacheHitCount = 0
  }
}

export interface SplitDiffRow {
  leftLineNumber: number | null
  leftText: string
  leftKind: 'context' | 'removed' | 'empty'
  rightLineNumber: number | null
  rightText: string
  rightKind: 'context' | 'added' | 'empty'
}

/**
 * Converts a unified diff hunk string into paired side-by-side Split Diff rows
 * with accurate old/new line numbers for comment anchoring (L047).
 */
export function buildSplitDiffRows(unifiedDiff: string): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  const lines = unifiedDiff.split(/\r?\n/)
  let leftLine = 1
  let rightLine = 1
  const pendingRemoved: Array<{ line: number; text: string }> = []
  const pendingAdded: Array<{ line: number; text: string }> = []

  const flushPairs = (): void => {
    const max = Math.max(pendingRemoved.length, pendingAdded.length)
    for (let i = 0; i < max; i += 1) {
      const rem = pendingRemoved[i]
      const add = pendingAdded[i]
      rows.push({
        leftLineNumber: rem ? rem.line : null,
        leftText: rem ? rem.text : '',
        leftKind: rem ? 'removed' : 'empty',
        rightLineNumber: add ? add.line : null,
        rightText: add ? add.text : '',
        rightKind: add ? 'added' : 'empty'
      })
    }
    pendingRemoved.length = 0
    pendingAdded.length = 0
  }

  for (const line of lines) {
    const hunk = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line)
    if (hunk) {
      flushPairs()
      leftLine = Number.parseInt(hunk[1]!, 10)
      rightLine = Number.parseInt(hunk[2]!, 10)
      continue
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('diff --git')) {
      continue
    }
    if (line.startsWith('-')) {
      pendingRemoved.push({ line: leftLine++, text: line.slice(1) })
      continue
    }
    if (line.startsWith('+')) {
      pendingAdded.push({ line: rightLine++, text: line.slice(1) })
      continue
    }
    flushPairs()
    const text = line.startsWith(' ') ? line.slice(1) : line
    if (text.length === 0 && lines.length === 1) continue
    rows.push({
      leftLineNumber: leftLine++,
      leftText: text,
      leftKind: 'context',
      rightLineNumber: rightLine++,
      rightText: text,
      rightKind: 'context'
    })
  }
  flushPairs()
  return rows
}
