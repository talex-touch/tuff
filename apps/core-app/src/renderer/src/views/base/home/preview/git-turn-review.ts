/**
 * Pure Git Turn-Level Review utilities:
 * - Standard unified diff hunk & line-number parser (adds, dels, context, hunks, renames, binary)
 * - Adapter for `FileReviewDiffHunk[]` from Main's conversation file-review records
 * - Single-line and Shift-click multi-line range selection on both `new` and `old` sides
 * - In-memory review comment thread CRUD & batching
 * - High-signal `formatTurnReviewCommentsForAgent` prompt builder with exact `path:Lstart-Lend` anchors
 * - TurnSnapshot fallback model for gracefully comparing against live `git status`
 */

import type { FileReviewDiffHunk } from '@talex-touch/utils/transport/sdk/domains/conversation-review'
import type {
  WorkspaceGitFileEntry,
  WorkspaceGitTurnDiffFileEntry,
  WorkspaceGitTurnSnapshotSummary
} from '@talex-touch/utils/transport/sdk/domains/workspace-git'

export type ParsedDiffLineType = 'meta' | 'hunk-header' | 'context' | 'add' | 'del'

export type DiffCommentSide = 'new' | 'old'

export interface ParsedDiffLine {
  /** Zero-based index inside the parsed line array. */
  index: number
  type: ParsedDiffLineType
  /** Raw diff line text (including leading `+`, `-`, or space marker for diff body rows). */
  text: string
  /** Leading diff marker (`+`, `-`, `' '`, or `''`). */
  sign: '+' | '-' | ' ' | ''
  /** Line content without the single leading diff marker. */
  content: string
  /** 1-based line number on the pre-change (`old`) side, or `null` for additions/headers. */
  oldLine: number | null
  /** 1-based line number on the post-change (`new`) side, or `null` for deletions/headers. */
  newLine: number | null
  /** Zero-based hunk index, or `-1` for file-level metadata lines. */
  hunkIndex: number
}

export interface ParsedDiffHunkMeta {
  index: number
  header: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  sectionHeading?: string
  startLineIndex: number
  endLineIndex: number
}

export interface ParsedUnifiedDiff {
  lines: ParsedDiffLine[]
  hunks: ParsedDiffHunkMeta[]
  oldPath?: string
  newPath?: string
  isRenamed: boolean
  isBinary: boolean
  additions: number
  deletions: number
}

export interface DiffLineSelectionAnchor {
  filePath: string
  side: DiffCommentSide
  line: number
  lineIndex: number
  staged?: boolean
}

export interface DiffLineRangeSelection {
  filePath: string
  side: DiffCommentSide
  startLine: number
  endLine: number
  startLineIndex: number
  endLineIndex: number
  snippet: string
  staged?: boolean
}

export interface TurnReviewComment {
  id: string
  filePath: string
  side: DiffCommentSide
  startLine: number
  endLine: number
  snippet: string
  body: string
  createdAt: number
  updatedAt?: number
  staged?: boolean
  reviewId?: string
}

export interface SendTurnReviewCommentsPayload {
  prompt: string
  comments: TurnReviewComment[]
  /** Primary file path (first comment's repo-relative or resolved path) for host wiring. */
  filePath: string
  displayPath: string
  /** Optional host settlement callback; comments clear once accepted (or immediately if unbound). */
  settle?: (result: boolean | Promise<boolean>) => void
}

export interface TurnSnapshot {
  id: string
  repoRoot: string
  branch: string
  headOid?: string
  capturedAt: number
  /** Snapshot status keyed by repository-relative path. */
  filesByPath: Record<
    string,
    {
      path: string
      tracked: boolean
      exists: boolean
      status: WorkspaceGitFileEntry['status']
      staged: boolean
      unstaged: boolean
      untracked: boolean
      contentHash?: string
      hasBaselineContent: boolean
    }
  >
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:\s?(.*))?$/
const MAX_SNIPPET_LINES = 40
const MAX_SNIPPET_CHARS = 4000

let commentCounter = 0

export function parseHunkHeader(header: string): {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  sectionHeading?: string
} | null {
  const match = HUNK_HEADER_RE.exec(header.trim())
  if (!match) return null
  const oldStart = Number.parseInt(match[1]!, 10)
  const oldCount = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1
  const newStart = Number.parseInt(match[3]!, 10)
  const newCount = match[4] !== undefined ? Number.parseInt(match[4], 10) : 1
  const sectionHeading = match[5]?.trim() || undefined
  return {
    oldStart,
    oldCount,
    newStart,
    newCount,
    ...(sectionHeading ? { sectionHeading } : {})
  }
}

function stripDiffHeaderPathPrefix(raw: string): string {
  const trimmed = raw.trim().replace(/^"(.*)"$/, '$1')
  if (trimmed === '/dev/null') return ''
  if (trimmed.startsWith('a/') || trimmed.startsWith('b/')) {
    return trimmed.slice(2)
  }
  return trimmed
}

/**
 * Parses a standard unified diff string into line-numbered typed rows and hunk metadata.
 */
export function parseUnifiedDiff(raw: string): ParsedUnifiedDiff {
  if (!raw) {
    return {
      lines: [],
      hunks: [],
      isRenamed: false,
      isBinary: false,
      additions: 0,
      deletions: 0
    }
  }

  const normalized = raw.replace(/\r\n/g, '\n')
  const trimmedTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  if (!trimmedTrailing) {
    return {
      lines: [],
      hunks: [],
      isRenamed: false,
      isBinary: false,
      additions: 0,
      deletions: 0
    }
  }

  const rawLines = trimmedTrailing.split('\n')
  const lines: ParsedDiffLine[] = []
  const hunks: ParsedDiffHunkMeta[] = []

  let oldPath: string | undefined
  let newPath: string | undefined
  let isRenamed = false
  let isBinary = false
  let additions = 0
  let deletions = 0

  let inHunk = false
  let curOld = 0
  let curNew = 0
  let currentHunkIndex = -1

  for (let i = 0; i < rawLines.length; i += 1) {
    const text = rawLines[i] ?? ''

    if (text.startsWith('diff --git ')) {
      inHunk = false
      currentHunkIndex = -1
      const gitHeaderMatch = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(text)
      if (gitHeaderMatch) {
        oldPath = gitHeaderMatch[1]
        newPath = gitHeaderMatch[2]
      }
      lines.push({
        index: lines.length,
        type: 'meta',
        text,
        sign: '',
        content: text,
        oldLine: null,
        newLine: null,
        hunkIndex: -1
      })
      continue
    }

    if (text.startsWith('rename from ')) {
      isRenamed = true
      oldPath = text.slice('rename from '.length).trim()
    } else if (text.startsWith('rename to ')) {
      isRenamed = true
      newPath = text.slice('rename to '.length).trim()
    } else if (!inHunk && text.startsWith('--- ')) {
      const parsed = stripDiffHeaderPathPrefix(text.slice(4))
      if (parsed) oldPath = parsed
    } else if (!inHunk && text.startsWith('+++ ')) {
      const parsed = stripDiffHeaderPathPrefix(text.slice(4))
      if (parsed) newPath = parsed
    } else if (/^Binary files .* differ$/.test(text) || text === 'GIT binary patch') {
      isBinary = true
      inHunk = false
      currentHunkIndex = -1
    }

    const parsedHunk = text.startsWith('@@') ? parseHunkHeader(text) : null
    if (parsedHunk) {
      inHunk = true
      curOld = parsedHunk.oldStart
      curNew = parsedHunk.newStart
      currentHunkIndex = hunks.length
      const startLineIndex = lines.length
      hunks.push({
        index: currentHunkIndex,
        header: text,
        oldStart: parsedHunk.oldStart,
        oldCount: parsedHunk.oldCount,
        newStart: parsedHunk.newStart,
        newCount: parsedHunk.newCount,
        ...(parsedHunk.sectionHeading ? { sectionHeading: parsedHunk.sectionHeading } : {}),
        startLineIndex,
        endLineIndex: startLineIndex
      })
      lines.push({
        index: startLineIndex,
        type: 'hunk-header',
        text,
        sign: '',
        content: text,
        oldLine: null,
        newLine: null,
        hunkIndex: currentHunkIndex
      })
      continue
    }

    if (!inHunk) {
      lines.push({
        index: lines.length,
        type: 'meta',
        text,
        sign: '',
        content: text,
        oldLine: null,
        newLine: null,
        hunkIndex: -1
      })
      continue
    }

    if (text.startsWith('\\ ')) {
      // e.g. `\ No newline at end of file` — metadata marker that does not increment line numbers.
      lines.push({
        index: lines.length,
        type: 'meta',
        text,
        sign: '',
        content: text,
        oldLine: null,
        newLine: null,
        hunkIndex: currentHunkIndex
      })
      if (currentHunkIndex >= 0) {
        hunks[currentHunkIndex]!.endLineIndex = lines.length - 1
      }
      continue
    }

    if (text.startsWith('+')) {
      additions += 1
      const lineNo = curNew
      curNew += 1
      lines.push({
        index: lines.length,
        type: 'add',
        text,
        sign: '+',
        content: text.slice(1),
        oldLine: null,
        newLine: lineNo,
        hunkIndex: currentHunkIndex
      })
    } else if (text.startsWith('-')) {
      deletions += 1
      const lineNo = curOld
      curOld += 1
      lines.push({
        index: lines.length,
        type: 'del',
        text,
        sign: '-',
        content: text.slice(1),
        oldLine: lineNo,
        newLine: null,
        hunkIndex: currentHunkIndex
      })
    } else {
      const oldNo = curOld
      const newNo = curNew
      curOld += 1
      curNew += 1
      const hasLeadingSpace = text.startsWith(' ')
      lines.push({
        index: lines.length,
        type: 'context',
        text,
        sign: ' ',
        content: hasLeadingSpace ? text.slice(1) : text,
        oldLine: oldNo,
        newLine: newNo,
        hunkIndex: currentHunkIndex
      })
    }

    if (currentHunkIndex >= 0) {
      hunks[currentHunkIndex]!.endLineIndex = lines.length - 1
    }
  }

  return {
    lines,
    hunks,
    ...(oldPath ? { oldPath } : {}),
    ...(newPath ? { newPath } : {}),
    isRenamed: isRenamed || Boolean(oldPath && newPath && oldPath !== newPath),
    isBinary,
    additions,
    deletions
  }
}

/**
 * Converts structured `FileReviewDiffHunk[]` (from Main's file-review records) into the same
 * line-numbered `ParsedDiffLine[]` model used by the interactive diff comment UI.
 */
export function parseFileReviewDiffHunks(hunks: readonly FileReviewDiffHunk[]): ParsedDiffLine[] {
  const lines: ParsedDiffLine[] = []
  for (let hunkIndex = 0; hunkIndex < hunks.length; hunkIndex += 1) {
    const hunk = hunks[hunkIndex]!
    const parsed = parseHunkHeader(hunk.header)
    let curOld = parsed?.oldStart ?? 1
    let curNew = parsed?.newStart ?? 1

    lines.push({
      index: lines.length,
      type: 'hunk-header',
      text: hunk.header,
      sign: '',
      content: hunk.header,
      oldLine: null,
      newLine: null,
      hunkIndex
    })

    for (const row of hunk.lines) {
      if (row.type === 'add') {
        const lineNo = curNew
        curNew += 1
        lines.push({
          index: lines.length,
          type: 'add',
          text: `+${row.text}`,
          sign: '+',
          content: row.text,
          oldLine: null,
          newLine: lineNo,
          hunkIndex
        })
      } else if (row.type === 'del') {
        const lineNo = curOld
        curOld += 1
        lines.push({
          index: lines.length,
          type: 'del',
          text: `-${row.text}`,
          sign: '-',
          content: row.text,
          oldLine: lineNo,
          newLine: null,
          hunkIndex
        })
      } else {
        const oldNo = curOld
        const newNo = curNew
        curOld += 1
        curNew += 1
        lines.push({
          index: lines.length,
          type: 'context',
          text: ` ${row.text}`,
          sign: ' ',
          content: row.text,
          oldLine: oldNo,
          newLine: newNo,
          hunkIndex
        })
      }
    }
  }
  return lines
}

export function resolveLineNumberForSide(
  line: ParsedDiffLine | undefined,
  side: DiffCommentSide
): number | null {
  if (!line) return null
  return side === 'old' ? line.oldLine : line.newLine
}

export function resolveDefaultSideForLine(
  line: ParsedDiffLine | undefined
): DiffCommentSide | null {
  if (!line) return null
  if (line.type === 'del') return line.oldLine !== null ? 'old' : null
  if (line.type === 'add') return line.newLine !== null ? 'new' : null
  if (line.type === 'context') {
    if (line.newLine !== null) return 'new'
    if (line.oldLine !== null) return 'old'
  }
  return null
}

/**
 * Extracts bounded unified-diff context lines covering `[startLineIndex, endLineIndex]`.
 */
export function extractDiffSnippet(
  lines: readonly ParsedDiffLine[],
  startLineIndex: number,
  endLineIndex: number,
  side?: DiffCommentSide
): string {
  const from = Math.max(0, Math.min(startLineIndex, endLineIndex))
  const to = Math.min(lines.length - 1, Math.max(startLineIndex, endLineIndex))
  const picked: string[] = []
  let charCount = 0

  for (let i = from; i <= to; i += 1) {
    const line = lines[i]
    if (!line || line.type === 'meta' || line.type === 'hunk-header') continue
    if (side === 'old' && line.type === 'add') continue
    if (side === 'new' && line.type === 'del') continue

    const formatted = `${line.sign}${line.content}`
    if (picked.length >= MAX_SNIPPET_LINES || charCount + formatted.length > MAX_SNIPPET_CHARS) {
      picked.push('... (truncated)')
      break
    }
    picked.push(formatted)
    charCount += formatted.length + 1
  }

  return picked.join('\n')
}

/**
 * Computes the next line-range selection from a click or Shift-click on a diff line gutter.
 * Supports single-line and multi-line selections on both additions (`new`) and deletions (`old`).
 */
export function selectDiffLineRange(options: {
  lines: readonly ParsedDiffLine[]
  filePath: string
  lineIndex: number
  side?: DiffCommentSide
  shiftKey?: boolean
  anchor: DiffLineSelectionAnchor | null
  staged?: boolean
}): {
  selection: DiffLineRangeSelection | null
  anchor: DiffLineSelectionAnchor | null
} {
  const target = options.lines[options.lineIndex]
  const effectiveSide = options.side ?? resolveDefaultSideForLine(target)
  if (!target || !effectiveSide) {
    return { selection: null, anchor: options.anchor }
  }

  const lineNumber = resolveLineNumberForSide(target, effectiveSide)
  if (lineNumber === null) {
    return { selection: null, anchor: options.anchor }
  }

  const canExtend =
    Boolean(options.shiftKey) &&
    options.anchor !== null &&
    options.anchor.filePath === options.filePath &&
    options.anchor.side === effectiveSide &&
    options.anchor.staged === options.staged

  if (canExtend && options.anchor) {
    const startLine = Math.min(options.anchor.line, lineNumber)
    const endLine = Math.max(options.anchor.line, lineNumber)
    const startLineIndex = Math.min(options.anchor.lineIndex, target.index)
    const endLineIndex = Math.max(options.anchor.lineIndex, target.index)
    return {
      selection: {
        filePath: options.filePath,
        side: effectiveSide,
        startLine,
        endLine,
        startLineIndex,
        endLineIndex,
        snippet: extractDiffSnippet(options.lines, startLineIndex, endLineIndex, effectiveSide),
        ...(options.staged !== undefined ? { staged: options.staged } : {})
      },
      anchor: options.anchor
    }
  }

  const nextAnchor: DiffLineSelectionAnchor = {
    filePath: options.filePath,
    side: effectiveSide,
    line: lineNumber,
    lineIndex: target.index,
    ...(options.staged !== undefined ? { staged: options.staged } : {})
  }

  return {
    selection: {
      filePath: options.filePath,
      side: effectiveSide,
      startLine: lineNumber,
      endLine: lineNumber,
      startLineIndex: target.index,
      endLineIndex: target.index,
      snippet: extractDiffSnippet(options.lines, target.index, target.index, effectiveSide),
      ...(options.staged !== undefined ? { staged: options.staged } : {})
    },
    anchor: nextAnchor
  }
}

export function isDiffLineInSelection(
  line: ParsedDiffLine,
  filePath: string,
  selection: DiffLineRangeSelection | null
): boolean {
  if (!selection || selection.filePath !== filePath) return false
  if (line.index < selection.startLineIndex || line.index > selection.endLineIndex) return false
  const lineNo = resolveLineNumberForSide(line, selection.side)
  return lineNo !== null && lineNo >= selection.startLine && lineNo <= selection.endLine
}

export function formatLineRangeAnchor(
  target: Pick<TurnReviewComment, 'filePath' | 'side' | 'startLine' | 'endLine'>,
  options: { includeSideSuffix?: boolean } = {}
): string {
  const range =
    target.startLine === target.endLine
      ? `L${target.startLine}`
      : `L${target.startLine}-L${target.endLine}`
  const base = `${target.filePath}:${range}`
  if (options.includeSideSuffix && target.side === 'old') {
    return `${base} (old)`
  }
  return base
}

export function createTurnReviewComment(
  selection: DiffLineRangeSelection,
  body: string,
  now = Date.now(),
  meta?: { reviewId?: string }
): TurnReviewComment | null {
  const trimmed = body.trim()
  if (!trimmed) return null
  commentCounter += 1
  return {
    id: `turn-comment-${now}-${commentCounter}`,
    filePath: selection.filePath,
    side: selection.side,
    startLine: selection.startLine,
    endLine: selection.endLine,
    snippet: selection.snippet,
    body: trimmed,
    createdAt: now,
    ...(selection.staged !== undefined ? { staged: selection.staged } : {}),
    ...(meta?.reviewId ? { reviewId: meta.reviewId } : {})
  }
}

export function updateTurnReviewComment(
  comments: readonly TurnReviewComment[],
  id: string,
  nextBody: string,
  now = Date.now()
): TurnReviewComment[] {
  const trimmed = nextBody.trim()
  if (!trimmed) return [...comments]
  return comments.map((item) =>
    item.id === id ? { ...item, body: trimmed, updatedAt: now } : item
  )
}

export function removeTurnReviewComment(
  comments: readonly TurnReviewComment[],
  id: string
): TurnReviewComment[] {
  return comments.filter((item) => item.id !== id)
}

export function removeTurnReviewCommentsForFile(
  comments: readonly TurnReviewComment[],
  filePath: string
): TurnReviewComment[] {
  return comments.filter((item) => item.filePath !== filePath)
}

export function countTurnReviewCommentsForFile(
  comments: readonly TurnReviewComment[],
  filePath: string
): number {
  let count = 0
  for (const item of comments) {
    if (item.filePath === filePath) count += 1
  }
  return count
}

export function findCommentsAnchoredAtDiffLine(
  comments: readonly TurnReviewComment[],
  filePath: string,
  line: ParsedDiffLine,
  staged?: boolean
): TurnReviewComment[] {
  return comments.filter((item) => {
    if (item.filePath !== filePath) return false
    if (staged !== undefined && item.staged !== undefined && item.staged !== staged) return false
    const lineNo = resolveLineNumberForSide(line, item.side)
    return lineNo !== null && lineNo === item.endLine
  })
}

export function hasCommentCoveringDiffLine(
  comments: readonly TurnReviewComment[],
  filePath: string,
  line: ParsedDiffLine,
  staged?: boolean
): boolean {
  return comments.some((item) => {
    if (item.filePath !== filePath) return false
    if (staged !== undefined && item.staged !== undefined && item.staged !== staged) return false
    const lineNo = resolveLineNumberForSide(line, item.side)
    return lineNo !== null && lineNo >= item.startLine && lineNo <= item.endLine
  })
}

function chooseSafeBacktickFence(text: string): string {
  let maxRun = 2
  const matches = text.match(/`+/g)
  if (matches) {
    for (const run of matches) {
      if (run.length > maxRun) maxRun = run.length
    }
  }
  return '`'.repeat(maxRun + 1)
}

/**
 * Formats one or more turn-review line comments into a crisp, high-signal prompt for the AI agent
 * with exact `path:Lstart-Lend` anchors and bounded diff snippet context.
 */
export function formatTurnReviewCommentsForAgent(
  comments: readonly TurnReviewComment[],
  options: { intro?: string } = {}
): string {
  const valid = comments.filter((item) => item.body.trim().length > 0)
  if (valid.length === 0) return ''

  const intro =
    options.intro?.trim() ||
    (valid.length === 1
      ? 'Please address this code review comment from the current turn:'
      : `Please address these ${valid.length} code review comments from the current turn:`)

  const blocks = valid.map((item, idx) => {
    const anchor = formatLineRangeAnchor(item)
    const sideNote = item.side === 'old' ? ' (removed / old)' : ''
    const header = `${idx + 1}. \`${anchor}\`${sideNote}`
    const cleanSnippet = item.snippet.trimEnd()
    if (!cleanSnippet) {
      return `${header}\n${item.body.trim()}`
    }
    const fence = chooseSafeBacktickFence(cleanSnippet)
    return `${header}\n${fence}diff\n${cleanSnippet}\n${fence}\n${item.body.trim()}`
  })

  return `${intro}\n\n${blocks.join('\n\n')}`
}

/**
 * Builds a client-side `TurnSnapshot` from a Main summary or live status fallback.
 */
export function toTurnSnapshotFromSummary(summary: WorkspaceGitTurnSnapshotSummary): TurnSnapshot {
  const filesByPath: TurnSnapshot['filesByPath'] = {}
  for (const entry of summary.files) {
    filesByPath[entry.path] = {
      path: entry.path,
      tracked: entry.tracked,
      exists: entry.exists,
      status: entry.status,
      staged: entry.staged,
      unstaged: entry.unstaged,
      untracked: entry.untracked,
      ...(entry.contentHash ? { contentHash: entry.contentHash } : {}),
      hasBaselineContent: entry.hasBaselineContent
    }
  }
  return {
    id: summary.id,
    repoRoot: summary.repoRoot,
    branch: summary.branch,
    ...(summary.headOid ? { headOid: summary.headOid } : {}),
    capturedAt: summary.capturedAt,
    filesByPath
  }
}

export function createFallbackTurnSnapshot(options: {
  repoRoot: string
  branch: string
  headOid?: string
  files: readonly WorkspaceGitFileEntry[]
  now?: number
}): TurnSnapshot {
  const capturedAt = options.now ?? Date.now()
  const filesByPath: TurnSnapshot['filesByPath'] = {}
  for (const file of options.files) {
    filesByPath[file.path] = {
      path: file.path,
      tracked: !file.untracked,
      exists: file.status !== 'deleted',
      status: file.status,
      staged: file.staged,
      unstaged: file.unstaged,
      untracked: file.untracked,
      hasBaselineContent: false
    }
  }
  return {
    id: `local-turn-${capturedAt}`,
    repoRoot: options.repoRoot,
    branch: options.branch,
    ...(options.headOid ? { headOid: options.headOid } : {}),
    capturedAt,
    filesByPath
  }
}

/**
 * Derives turn-scoped file entries when no Main `diffTurnSnapshot` result is available, gracefully
 * falling back to live `git status` files when `baseline` is `null`.
 */
export function deriveFallbackTurnDiffFiles(
  currentFiles: readonly WorkspaceGitFileEntry[],
  baseline: TurnSnapshot | null
): WorkspaceGitTurnDiffFileEntry[] {
  return currentFiles.map((file) => {
    const prev =
      baseline && Object.prototype.hasOwnProperty.call(baseline.filesByPath, file.path)
        ? baseline.filesByPath[file.path]
        : undefined
    const isNewFile = file.untracked || file.status === 'added'
    const introducedUntracked = baseline ? isNewFile && !prev : isNewFile
    const changedInTurn = !baseline
      ? true
      : !prev ||
        prev.status !== file.status ||
        prev.staged !== file.staged ||
        prev.unstaged !== file.unstaged ||
        prev.untracked !== file.untracked

    const revertStrategy = prev?.hasBaselineContent
      ? 'restore-baseline'
      : isNewFile
        ? introducedUntracked || !baseline
          ? 'remove-untracked'
          : 'unavailable'
        : 'git-checkout'

    return {
      path: file.path,
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      status: file.status,
      staged: file.staged,
      unstaged: file.unstaged,
      untracked: file.untracked,
      conflicted: file.conflicted,
      changedInTurn,
      introducedUntracked,
      hasBaselineContent: Boolean(prev?.hasBaselineContent),
      revertStrategy
    }
  })
}
