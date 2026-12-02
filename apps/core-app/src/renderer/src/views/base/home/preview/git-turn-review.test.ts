import { describe, expect, it } from 'vitest'
import {
  countTurnReviewCommentsForFile,
  createFallbackTurnSnapshot,
  createTurnReviewComment,
  deriveFallbackTurnDiffFiles,
  findCommentsAnchoredAtDiffLine,
  formatLineRangeAnchor,
  formatTurnReviewCommentsForAgent,
  hasCommentCoveringDiffLine,
  isDiffLineInSelection,
  parseFileReviewDiffHunks,
  parseHunkHeader,
  parseUnifiedDiff,
  removeTurnReviewComment,
  removeTurnReviewCommentsForFile,
  selectDiffLineRange,
  updateTurnReviewComment
} from './git-turn-review'

describe('git-turn-review', () => {
  describe('parseUnifiedDiff', () => {
    it('parses multi-hunk unified diffs with accurate oldLine and newLine numbering', () => {
      const raw = [
        'diff --git a/src/math.ts b/src/math.ts',
        'index 1111111..2222222 100644',
        '--- a/src/math.ts',
        '+++ b/src/math.ts',
        '@@ -1,4 +1,5 @@ export function sum(a: number, b: number) {',
        ' export function sum(a: number, b: number) {',
        '-  return a + b',
        '+  const total = a + b',
        '+  return total',
        ' }',
        '@@ -20 +21,2 @@',
        '-export const PI = 3.14',
        '+export const PI = 3.14159',
        '+export const TAU = PI * 2',
        '\\ No newline at end of file',
        ''
      ].join('\n')

      const parsed = parseUnifiedDiff(raw)
      expect(parsed.oldPath).toBe('src/math.ts')
      expect(parsed.newPath).toBe('src/math.ts')
      expect(parsed.isRenamed).toBe(false)
      expect(parsed.isBinary).toBe(false)
      expect(parsed.additions).toBe(4)
      expect(parsed.deletions).toBe(2)
      expect(parsed.hunks).toHaveLength(2)
      expect(parsed.hunks[0]).toMatchObject({
        oldStart: 1,
        oldCount: 4,
        newStart: 1,
        newCount: 5,
        sectionHeading: 'export function sum(a: number, b: number) {'
      })
      expect(parsed.hunks[1]).toMatchObject({
        oldStart: 20,
        oldCount: 1,
        newStart: 21,
        newCount: 2
      })

      const bodyLines = parsed.lines.filter(
        (line) => line.type === 'context' || line.type === 'add' || line.type === 'del'
      )
      expect(bodyLines.map((l) => [l.type, l.oldLine, l.newLine, l.content])).toEqual([
        ['context', 1, 1, 'export function sum(a: number, b: number) {'],
        ['del', 2, null, '  return a + b'],
        ['add', null, 2, '  const total = a + b'],
        ['add', null, 3, '  return total'],
        ['context', 3, 4, '}'],
        ['del', 20, null, 'export const PI = 3.14'],
        ['add', null, 21, 'export const PI = 3.14159'],
        ['add', null, 22, 'export const TAU = PI * 2']
      ])

      const noNewline = parsed.lines.find((line) => line.text.startsWith('\\ '))
      expect(noNewline).toMatchObject({
        type: 'meta',
        oldLine: null,
        newLine: null
      })
    })

    it('detects renames and binary files cleanly', () => {
      const renamedRaw = [
        'diff --git a/src/old-name.ts b/src/new-name.ts',
        'similarity index 92%',
        'rename from src/old-name.ts',
        'rename to src/new-name.ts',
        '--- a/src/old-name.ts',
        '+++ b/src/new-name.ts',
        '@@ -1,1 +1,1 @@',
        '-export const name = "old"',
        '+export const name = "new"'
      ].join('\n')

      const renamed = parseUnifiedDiff(renamedRaw)
      expect(renamed.isRenamed).toBe(true)
      expect(renamed.oldPath).toBe('src/old-name.ts')
      expect(renamed.newPath).toBe('src/new-name.ts')
      expect(renamed.additions).toBe(1)
      expect(renamed.deletions).toBe(1)

      const binaryRaw = [
        'diff --git a/assets/logo.png b/assets/logo.png',
        'index 0000000..abcdef1 100644',
        'Binary files /dev/null and b/assets/logo.png differ'
      ].join('\n')
      const binary = parseUnifiedDiff(binaryRaw)
      expect(binary.isBinary).toBe(true)
      expect(binary.hunks).toHaveLength(0)
      expect(binary.additions).toBe(0)
      expect(binary.deletions).toBe(0)

      expect(parseUnifiedDiff('').lines).toEqual([])
      expect(parseHunkHeader('not a hunk')).toBeNull()
    })

    it('parses FileReviewDiffHunk arrays with matching line numbers', () => {
      const lines = parseFileReviewDiffHunks([
        {
          header: '@@ -10,3 +10,4 @@',
          lines: [
            { type: 'context', text: 'const x = 1' },
            { type: 'del', text: 'const y = 2' },
            { type: 'add', text: 'const y = 3' },
            { type: 'add', text: 'const z = 4' }
          ]
        }
      ])
      expect(lines.map((l) => [l.type, l.oldLine, l.newLine, l.text])).toEqual([
        ['hunk-header', null, null, '@@ -10,3 +10,4 @@'],
        ['context', 10, 10, ' const x = 1'],
        ['del', 11, null, '-const y = 2'],
        ['add', null, 11, '+const y = 3'],
        ['add', null, 12, '+const z = 4']
      ])
    })
  })

  describe('line-range selection (single-click & Shift-click on adds and dels)', () => {
    const sampleDiff = parseUnifiedDiff(
      ['@@ -5,4 +5,5 @@', ' line5', '-old6', '-old7', '+new6', '+new7', '+new8', ' line8'].join(
        '\n'
      )
    )

    it('selects single lines and Shift-click multi-line ranges on additions (forward and reverse)', () => {
      const add6 = sampleDiff.lines.find((l) => l.newLine === 6)!
      const add8 = sampleDiff.lines.find((l) => l.newLine === 8)!

      // Single click on new line 6
      const first = selectDiffLineRange({
        lines: sampleDiff.lines,
        filePath: 'src/app.ts',
        lineIndex: add6.index,
        side: 'new',
        anchor: null
      })
      expect(first.selection).toMatchObject({
        filePath: 'src/app.ts',
        side: 'new',
        startLine: 6,
        endLine: 6,
        snippet: '+new6'
      })

      // Shift-click on new line 8 extends forward to L6-L8
      const extended = selectDiffLineRange({
        lines: sampleDiff.lines,
        filePath: 'src/app.ts',
        lineIndex: add8.index,
        side: 'new',
        shiftKey: true,
        anchor: first.anchor
      })
      expect(extended.selection).toMatchObject({
        filePath: 'src/app.ts',
        side: 'new',
        startLine: 6,
        endLine: 8,
        snippet: '+new6\n+new7\n+new8'
      })
      expect(isDiffLineInSelection(add6, 'src/app.ts', extended.selection)).toBe(true)
      expect(isDiffLineInSelection(add8, 'src/app.ts', extended.selection)).toBe(true)

      // Reverse Shift-click from line 8 up to line 6 yields normalized L6-L8
      const startAt8 = selectDiffLineRange({
        lines: sampleDiff.lines,
        filePath: 'src/app.ts',
        lineIndex: add8.index,
        side: 'new',
        anchor: null
      })
      const reversed = selectDiffLineRange({
        lines: sampleDiff.lines,
        filePath: 'src/app.ts',
        lineIndex: add6.index,
        side: 'new',
        shiftKey: true,
        anchor: startAt8.anchor
      })
      expect(reversed.selection).toMatchObject({
        startLine: 6,
        endLine: 8
      })
    })

    it('supports clicking and Shift-clicking on deleted (old-side) lines and resets across sides', () => {
      const del6 = sampleDiff.lines.find((l) => l.oldLine === 6)!
      const del7 = sampleDiff.lines.find((l) => l.oldLine === 7)!
      const add6 = sampleDiff.lines.find((l) => l.newLine === 6)!

      const firstDel = selectDiffLineRange({
        lines: sampleDiff.lines,
        filePath: 'src/app.ts',
        lineIndex: del6.index,
        anchor: null
      })
      expect(firstDel.selection).toMatchObject({
        side: 'old',
        startLine: 6,
        endLine: 6,
        snippet: '-old6'
      })

      const rangeDel = selectDiffLineRange({
        lines: sampleDiff.lines,
        filePath: 'src/app.ts',
        lineIndex: del7.index,
        side: 'old',
        shiftKey: true,
        anchor: firstDel.anchor
      })
      expect(rangeDel.selection).toMatchObject({
        side: 'old',
        startLine: 6,
        endLine: 7,
        snippet: '-old6\n-old7'
      })

      // Shift-clicking a `new`-side line when anchor is `old` starts a fresh single-line selection.
      const crossSide = selectDiffLineRange({
        lines: sampleDiff.lines,
        filePath: 'src/app.ts',
        lineIndex: add6.index,
        side: 'new',
        shiftKey: true,
        anchor: rangeDel.anchor
      })
      expect(crossSide.selection).toMatchObject({
        side: 'new',
        startLine: 6,
        endLine: 6
      })
    })
  })

  describe('comment thread CRUD & formatTurnReviewCommentsForAgent', () => {
    it('creates, edits, deletes, anchors, and formats comments with exact anchors and safe fences', () => {
      const c1 = createTurnReviewComment(
        {
          filePath: 'src/dirty.ts',
          side: 'new',
          startLine: 10,
          endLine: 14,
          startLineIndex: 2,
          endLineIndex: 6,
          snippet: '+const fence = "```ts"'
        },
        'Avoid unescaped triple backticks here',
        1000
      )!
      const c2 = createTurnReviewComment(
        {
          filePath: 'src/legacy.ts',
          side: 'old',
          startLine: 4,
          endLine: 4,
          startLineIndex: 1,
          endLineIndex: 1,
          snippet: '-legacyInit()'
        },
        'Make sure no callers still depend on legacyInit',
        2000
      )!

      expect(createTurnReviewComment(c1 as never, '   ')).toBeNull()
      expect(formatLineRangeAnchor(c1)).toBe('src/dirty.ts:L10-L14')
      expect(formatLineRangeAnchor(c2, { includeSideSuffix: true })).toBe('src/legacy.ts:L4 (old)')

      let list = [c1, c2]
      expect(countTurnReviewCommentsForFile(list, 'src/dirty.ts')).toBe(1)

      list = updateTurnReviewComment(list, c1.id, 'Escape triple backticks cleanly', 3000)
      expect(list[0]!.body).toBe('Escape triple backticks cleanly')
      expect(list[0]!.updatedAt).toBe(3000)

      const prompt = formatTurnReviewCommentsForAgent(list)
      expect(prompt).toContain('2 code review comments')
      expect(prompt).toContain('1. `src/dirty.ts:L10-L14`')
      expect(prompt).toContain('````diff')
      expect(prompt).toContain('+const fence = "```ts"')
      expect(prompt).toContain('Escape triple backticks cleanly')
      expect(prompt).toContain('2. `src/legacy.ts:L4` (removed / old)')
      expect(prompt).toContain('-legacyInit()')

      const fakeLine14 = {
        index: 6,
        type: 'add' as const,
        text: '+x',
        sign: '+' as const,
        content: 'x',
        oldLine: null,
        newLine: 14,
        hunkIndex: 0
      }
      expect(findCommentsAnchoredAtDiffLine(list, 'src/dirty.ts', fakeLine14)).toHaveLength(1)
      expect(hasCommentCoveringDiffLine(list, 'src/dirty.ts', fakeLine14)).toBe(true)

      list = removeTurnReviewComment(list, c2.id)
      expect(list).toHaveLength(1)
      expect(formatTurnReviewCommentsForAgent(list)).toContain('this code review comment')

      list = removeTurnReviewCommentsForFile(list, 'src/dirty.ts')
      expect(list).toHaveLength(0)
      expect(formatTurnReviewCommentsForAgent(list)).toBe('')
    })
  })

  describe('fallback TurnSnapshot diff derivation', () => {
    it('falls back to live git status when baseline is null and isolates turn changes when baseline exists', () => {
      const files = [
        {
          path: 'src/preexisting.ts',
          indexStatus: '.',
          worktreeStatus: 'M',
          staged: false,
          unstaged: true,
          untracked: false,
          conflicted: false,
          status: 'modified' as const
        },
        {
          path: 'src/new-turn.ts',
          indexStatus: '?',
          worktreeStatus: '?',
          staged: false,
          unstaged: false,
          untracked: true,
          conflicted: false,
          status: 'untracked' as const
        },
        {
          path: 'src/staged-added.ts',
          indexStatus: 'A',
          worktreeStatus: '.',
          staged: true,
          unstaged: false,
          untracked: false,
          conflicted: false,
          status: 'added' as const
        }
      ]

      const withoutBaseline = deriveFallbackTurnDiffFiles(files, null)
      expect(withoutBaseline.every((item) => item.changedInTurn)).toBe(true)
      expect(withoutBaseline[2]).toMatchObject({
        path: 'src/staged-added.ts',
        introducedUntracked: true,
        revertStrategy: 'remove-untracked'
      })

      const baseline = createFallbackTurnSnapshot({
        repoRoot: '/repo',
        branch: 'main',
        files: [files[0]!],
        now: 1234
      })
      const withBaseline = deriveFallbackTurnDiffFiles(files, baseline)
      expect(withBaseline[0]).toMatchObject({
        path: 'src/preexisting.ts',
        changedInTurn: false,
        revertStrategy: 'git-checkout'
      })
      expect(withBaseline[1]).toMatchObject({
        path: 'src/new-turn.ts',
        changedInTurn: true,
        introducedUntracked: true,
        revertStrategy: 'remove-untracked'
      })
      expect(withBaseline[2]).toMatchObject({
        path: 'src/staged-added.ts',
        changedInTurn: true,
        introducedUntracked: true,
        revertStrategy: 'remove-untracked'
      })
    })
  })
})
