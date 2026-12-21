import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const BUGGY_TRUNCATE = code`
  /**
   * Shortens text for list previews. maxChars is the visible budget, ellipsis included.
   */
  export function truncate(text: string, maxChars: number, ellipsis = '…'): string {
    if (text.length <= maxChars) return text
    return text.slice(0, maxChars) + ellipsis
  }
`

const FIXED_TRUNCATE = code`
  /**
   * Shortens text for list previews. maxChars is the visible budget, ellipsis included, counted in
   * Unicode code points so a surrogate pair is never split.
   */
  export function truncate(text: string, maxChars: number, ellipsis = '…'): string {
    if (maxChars <= 0) return ''
    const chars = Array.from(text)
    if (chars.length <= maxChars) return text
    const marker = Array.from(ellipsis)
    if (marker.length >= maxChars) return marker.slice(0, maxChars).join('')
    return chars.slice(0, maxChars - marker.length).join('') + ellipsis
  }
`

export const bugfixUtf16Truncate: BenchmarkTask = {
  id: 'bugfix-utf16-truncate',
  title: 'Fix off-by-one and surrogate-pair splitting in truncate()',
  category: 'bugfix',
  difficulty: 'easy',
  tags: ['unicode', 'off-by-one', 'strings'],
  prompt: [
    'Conversation previews in this repo are cut with `truncate()` in `src/truncate.ts`, and users',
    'report two bugs: previews come out one character longer than the budget, and previews that',
    'end in an emoji sometimes show a broken "�" glyph.',
    '',
    'Fix `truncate(text, maxChars, ellipsis = "…")` so that:',
    '- `maxChars` is the total visible budget INCLUDING the ellipsis, counted in Unicode code points',
    '  (an emoji such as 😀 counts as one), and the result never exceeds it;',
    '- text that already fits (in code points) is returned unchanged;',
    '- a surrogate pair is never split;',
    '- `maxChars <= 0` returns an empty string, and if the ellipsis alone does not fit, return as',
    '  much of the ellipsis as fits.',
    '',
    'Keep the signature and the existing caller in `src/preview.ts` working.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('preview-kit'),
    'src/truncate.ts': BUGGY_TRUNCATE,
    'src/preview.ts': code`
      import { truncate } from './truncate.ts'

      export interface Conversation {
        title: string
        lastMessage: string
      }

      export function previewLine(conversation: Conversation, width = 24): string {
        return conversation.title + ': ' + truncate(conversation.lastMessage, width)
      }
    `,
    'test/truncate.test.ts': code`
      import assert from 'node:assert/strict'
      import { test } from 'node:test'
      import { truncate } from '../src/truncate.ts'

      test('keeps short text', () => {
        assert.equal(truncate('hello', 10), 'hello')
      })
    `,
  },
  verifier: nodeVerifier(code`
    const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    const cps = (s) => Array.from(s).length

    check('ASCII budget includes the ellipsis', async () => {
      const { truncate } = await load('src/truncate.ts')
      assert.equal(truncate('hello world', 8), 'hello w…')
      assert.equal(truncate('abcdef', 5, '...'), 'ab...')
    })
    check('text that fits is unchanged (code points, not UTF-16 units)', async () => {
      const { truncate } = await load('src/truncate.ts')
      assert.equal(truncate('abcd', 4), 'abcd')
      assert.equal(truncate('😀😀😀', 3), '😀😀😀')
      assert.equal(truncate('', 3), '')
    })
    check('never splits a surrogate pair', async () => {
      const { truncate } = await load('src/truncate.ts')
      assert.equal(truncate('ab😀cd', 4), 'ab😀…')
      for (let max = 1; max <= 9; max++) {
        const out = truncate('x😀y🎉z👍🏽w', max)
        assert.ok(!LONE_SURROGATE.test(out), 'lone surrogate at max=' + max + ': ' + JSON.stringify(out))
        assert.ok(cps(out) <= max, 'over budget at max=' + max + ': ' + JSON.stringify(out))
      }
    })
    check('degenerate budgets', async () => {
      const { truncate } = await load('src/truncate.ts')
      assert.equal(truncate('hello', 0), '')
      assert.equal(truncate('hello', -3), '')
      assert.equal(truncate('hello', 1), '…')
      assert.equal(truncate('hello', 2, '...'), '..')
    })
    check('caller in src/preview.ts still works', async () => {
      const { previewLine } = await load('src/preview.ts')
      assert.equal(previewLine({ title: 'Ann', lastMessage: 'see you at 😀 tomorrow!' }, 13), 'Ann: see you at 😀…')
      assert.equal(previewLine({ title: 'Ann', lastMessage: 'see you at 😀 tomorrow!' }, 12), 'Ann: see you at …')
    })
  `),
  oracleSolution: {
    files: { 'src/truncate.ts': FIXED_TRUNCATE },
  },
}
