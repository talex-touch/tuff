import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * A `t()` call whose key is in neither locale renders the key itself (#502).
 *
 * The download-folder failure path did exactly that: a user whose picker failed saw the literal
 * string `settings.settingDownload.messages.destinationSelectFailed` in a toast. Nothing catches
 * this — `t()` returns the key rather than throwing, so the only symptom is in the UI, on an error
 * path, in the moment the user is already stuck.
 *
 * Rather than pin the one key, this covers the whole renderer. It began as a ratchet over the gap
 * that existed then; the last nine keys in it were added on 2026-10-26, so both halves - every
 * statically written key resolves, and the two locales hold the same keys - are equalities now.
 *
 * Only statically written keys are covered. `t(\`a.${b}\`)` cannot be resolved by reading source,
 * and there is no attempt to pretend otherwise.
 */

const LANG_DIR = __dirname
const RENDERER_SRC = path.resolve(__dirname, '../..')

function loadLocale(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(LANG_DIR, `${name}.json`), 'utf8'))
}

function flatten(value: Record<string, unknown>, prefix = ''): Set<string> {
  const keys = new Set<string>()
  for (const [key, child] of Object.entries(value)) {
    const full = prefix ? `${prefix}.${key}` : key
    if (child && typeof child === 'object' && !Array.isArray(child)) {
      for (const nested of flatten(child as Record<string, unknown>, full)) keys.add(nested)
    } else {
      keys.add(full)
    }
  }
  return keys
}

function sourceFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (full !== LANG_DIR) found.push(...sourceFiles(full))
      continue
    }
    if (/\.(?:vue|ts)$/.test(entry) && !/\.test\.ts$/.test(entry)) found.push(full)
  }
  return found
}

const enUS = flatten(loadLocale('en-US'))
const zhCN = flatten(loadLocale('zh-CN'))

const CJK_RE = /[\u4e00-\u9fff]/
const TRANSLATION_CALL_RE = /(?:\$t|\bt|i18n(?:\.global)?\.t)\(/g
const LOGICAL_FALLBACK_RE = /^(?:\s*)(?:\|\||\?\?)\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/
const RAW_ZH_LOCALE_CHECK_RE =
  /(?:\blocale(?:\??\.value)?\s*[!=]==?\s*['"]zh['"]|['"]zh['"]\s*[!=]==?\s*locale(?:\??\.value)?|\blocale(?:\??\.value)?[\s\S]{0,60}?\.startsWith\(\s*['"]zh['"]\s*\))/g

/**
 * Files explicitly avoided during the 2026-11-29 CoreApp cleanup because of concurrent work on
 * another branch/worker. Once merged and cleaned up, remove from these sets.
 */
const LOGICAL_CJK_FALLBACK_AVOID_LIST = new Set(['views/base/browser/BrowserPage.vue'])
const RAW_ZH_LOCALE_CHECK_AVOID_LIST = new Set(['views/base/home/HomeMessageRow.vue'])

interface HardcodedChineseFallbackHit {
  line: number
  snippet: string
}

function blankPreservingNewlines(text: string): string {
  return text.replace(/[^\n]/g, ' ')
}

/**
 * Masks comments in TS/JS source (respecting quoted strings) while preserving exact byte offsets
 * and newlines so line numbers stay accurate.
 */
function maskJsComments(source: string): string {
  let out = ''
  let quote: string | null = null
  let escaped = false

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    const next = source[i + 1]

    if (quote) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = null
      }
      continue
    }

    if (ch === '/' && next === '/') {
      out += '  '
      i += 2
      while (i < source.length && source[i] !== '\n') {
        out += ' '
        i++
      }
      if (i < source.length) out += '\n'
      continue
    }

    if (ch === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < source.length) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out += '  '
          i++
          break
        }
        out += source[i] === '\n' ? '\n' : ' '
        i++
      }
      continue
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
    }
    out += ch
  }

  return out
}

/**
 * Normalizes a `.vue` or `.ts` source file for scanning:
 * - `.ts` files mask JS comments (`//`, `/* ... *\/`).
 * - `.vue` files mask JS comments inside `<script>` blocks, HTML comments inside `<template>`
 *   blocks, and blank `<style>` blocks, preserving exact newlines and offsets so prose apostrophes
 *   in templates (e.g. `Don't`) never confuse JS string tracking.
 */
function maskCommentsForScan(source: string, isVueFile: boolean): string {
  if (!isVueFile) return maskJsComments(source)

  let masked = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) =>
    blankPreservingNewlines(m)
  )
  masked = masked.replace(
    /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi,
    (_m, open: string, body: string, close: string) => `${open}${maskJsComments(body)}${close}`
  )
  masked = masked.replace(/<!--[\s\S]*?-->/g, (m) => blankPreservingNewlines(m))
  return masked
}

/**
 * Extracts a balanced parenthesized call slice starting at `openParenIndex`, respecting quoted
 * strings so multiline calls and escaped quotes are handled accurately.
 */
function extractBalancedCall(
  source: string,
  openParenIndex: number
): { text: string; endIndex: number } {
  let depth = 0
  let quote: string | null = null
  let escaped = false

  for (let i = openParenIndex; i < source.length; i++) {
    const ch = source[i]!
    if (quote) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
      if (depth === 0) {
        return { text: source.slice(openParenIndex, i + 1), endIndex: i + 1 }
      }
    }
  }

  return { text: source.slice(openParenIndex), endIndex: source.length }
}

function lineNumberAt(source: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset; i++) {
    if (source.charCodeAt(i) === 10) line++
  }
  return line
}

/**
 * Splits top-level comma-separated arguments inside `( ... )` so fallback string arguments (2nd
 * arg in `t(key, '中文')` or 3rd arg in `t(key, params, '中文')`) can be inspected cleanly.
 */
function splitTopLevelArgs(callText: string): string[] {
  const inner = callText.slice(1, -1)
  const args: string[] = []
  let start = 0
  let depth = 0
  let quote: string | null = null
  let escaped = false

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (quote) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(' || ch === '{' || ch === '[') {
      depth++
    } else if (ch === ')' || ch === '}' || ch === ']') {
      depth--
    } else if (ch === ',' && depth === 0) {
      args.push(inner.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = inner.slice(start).trim()
  if (tail) args.push(tail)
  return args
}

function isStringLiteralWithCjk(expr: string): boolean {
  const trimmed = expr.trim()
  if (trimmed.length < 2) return false
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if ((first === "'" || first === '"' || first === '`') && last === first) {
    return CJK_RE.test(trimmed.slice(1, -1))
  }
  return false
}

function findInlineChineseFallbackCalls(
  source: string,
  isVueFile = false
): HardcodedChineseFallbackHit[] {
  const masked = maskCommentsForScan(source, isVueFile)
  const hits: HardcodedChineseFallbackHit[] = []
  for (const match of masked.matchAll(TRANSLATION_CALL_RE)) {
    const start = match.index ?? 0
    if (match[0] === 't(' && start > 0 && masked[start - 1] === '.') continue

    const openParen = start + match[0].length - 1
    const { text } = extractBalancedCall(masked, openParen)
    const args = splitTopLevelArgs(text)
    if (args.length >= 2 && args.slice(1).some((arg) => isStringLiteralWithCjk(arg))) {
      hits.push({
        line: lineNumberAt(masked, start),
        snippet: `${match[0]}${text.slice(1)}`.replace(/\s+/g, ' ').trim()
      })
    }
  }
  return hits
}

function findLogicalChineseFallbackCalls(
  source: string,
  isVueFile = false
): HardcodedChineseFallbackHit[] {
  const masked = maskCommentsForScan(source, isVueFile)
  const hits: HardcodedChineseFallbackHit[] = []
  for (const match of masked.matchAll(TRANSLATION_CALL_RE)) {
    const start = match.index ?? 0
    if (match[0] === 't(' && start > 0 && masked[start - 1] === '.') continue

    const openParen = start + match[0].length - 1
    const { text, endIndex } = extractBalancedCall(masked, openParen)
    const trailing = LOGICAL_FALLBACK_RE.exec(masked.slice(endIndex))
    if (trailing && CJK_RE.test(trailing[2] ?? '')) {
      hits.push({
        line: lineNumberAt(masked, start),
        snippet: `${match[0]}${text.slice(1)}${trailing[0]}`.replace(/\s+/g, ' ').trim()
      })
    }
  }
  return hits
}

function findRawZhLocaleChecks(source: string, isVueFile = false): HardcodedChineseFallbackHit[] {
  const masked = maskCommentsForScan(source, isVueFile)
  const hits: HardcodedChineseFallbackHit[] = []
  for (const match of masked.matchAll(RAW_ZH_LOCALE_CHECK_RE)) {
    const start = match.index ?? 0
    hits.push({
      line: lineNumberAt(masked, start),
      snippet: match[0].replace(/\s+/g, ' ').trim()
    })
  }
  return hits
}

const usedKeys = (() => {
  const keys = new Set<string>()
  for (const file of sourceFiles(RENDERER_SRC)) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/(?:\$t|\bt|i18n\.t)\(\s*'([a-z][\w.]*\.[\w.]+)'/gi)) {
      keys.add(match[1]!)
    }
  }
  return keys
})()

describe('translation coverage', () => {
  it('scans a plausible amount of the renderer', () => {
    // Positive control. Both ratchets are satisfied by an empty scan, which is what a wrong root or
    // a broken pattern produces — and `$t(` appears nowhere, so a `t(`-only pattern is complete.
    expect(usedKeys.size).toBeGreaterThan(2000)
    expect(enUS.size).toBeGreaterThan(4000)
    expect(usedKeys.has('settings.settingDownload.messages.saveFailed')).toBe(true)
  })

  it('resolves the download destination failure message', () => {
    // #502 itself: the toast a user sees when the folder picker fails.
    const key = 'settings.settingDownload.messages.destinationSelectFailed'

    expect(usedKeys.has(key)).toBe(true)
    expect(enUS.has(key)).toBe(true)
    expect(zhCN.has(key)).toBe(true)
  })

  it('introduces no key that resolves to nothing in both locales', () => {
    // flatten() keeps leaves only, so a key pointing at a namespace counts as unresolved — which
    // is what it is: t() returns no string for it. `download.status` was that shape: a namespace
    // of status names, handed to t() as the "Status" label.
    const missing = [...usedKeys].filter((key) => !enUS.has(key) && !zhCN.has(key)).sort()

    expect(missing).toEqual([])
  })

  it('keeps the two locales on exactly the same key set', () => {
    // #503 closed the last gap here, so this is an equality rather than a ratchet: any key added to
    // one file must be added to the other, in either direction.
    expect([...enUS].filter((key) => !zhCN.has(key))).toEqual([])
    expect([...zhCN].filter((key) => !enUS.has(key))).toEqual([])
  })

  it('detects synthetic hardcoded Chinese fallbacks and raw zh locale checks', () => {
    const tsSample = [
      "const a = t('demo.single', '中文回退')",
      "const b = $t(\n  'demo.multiline',\n  '多行中文回退'\n)",
      "const c = i18n.t('demo.params', { count: 1 }, '带参数中文回退')",
      "const d = t('demo.ok')",
      "const e = t('demo.paramsOnly', { count: 1 })",
      "const f = obj.t('demo.otherMethod', '非 i18n 方法')",
      "// t('demo.commented', '注释里的回退')",
      "const g = t('demo.orFallback') || '逻辑或中文回退'",
      "const h = t('demo.nullishFallback') ?? '空值合并中文回退'",
      "const i = locale.value === 'zh'",
      "const j = String(locale?.value ?? '')\n  .toLowerCase()\n  .startsWith('zh')",
      "const k = normalizeLocale(locale.value) === 'zh-CN'"
    ].join('\n')

    expect(findInlineChineseFallbackCalls(tsSample)).toHaveLength(3)
    expect(findLogicalChineseFallbackCalls(tsSample)).toHaveLength(2)
    expect(findRawZhLocaleChecks(tsSample)).toHaveLength(2)

    const vueSample = [
      '<script setup lang="ts">',
      "// t('demo.scriptComment', '脚本注释')",
      "const title = t('demo.scriptFallback', '脚本回退')",
      '</script>',
      '<template>',
      "  <p>Don't panic</p>",
      "  <!-- <span>{{ t('demo.htmlComment', '模板注释') }}</span> -->",
      "  <span>{{ t('demo.templateFallback', '模板回退') }}</span>",
      '</template>'
    ].join('\n')

    expect(findInlineChineseFallbackCalls(vueSample, true)).toHaveLength(2)
  })

  it('contains zero hardcoded Chinese t() fallback arguments across the renderer', () => {
    const violations: string[] = []
    for (const file of sourceFiles(RENDERER_SRC)) {
      const source = readFileSync(file, 'utf8')
      const rel = path.relative(RENDERER_SRC, file).split(path.sep).join('/')
      for (const hit of findInlineChineseFallbackCalls(source, file.endsWith('.vue'))) {
        violations.push(`${rel}:${hit.line}: ${hit.snippet}`)
      }
    }

    expect(violations).toEqual([])
  })

  it('introduces no new logical || / ?? Chinese fallbacks on t() calls', () => {
    const violations: string[] = []
    for (const file of sourceFiles(RENDERER_SRC)) {
      const rel = path.relative(RENDERER_SRC, file).split(path.sep).join('/')
      if (LOGICAL_CJK_FALLBACK_AVOID_LIST.has(rel)) continue
      const source = readFileSync(file, 'utf8')
      for (const hit of findLogicalChineseFallbackCalls(source, file.endsWith('.vue'))) {
        violations.push(`${rel}:${hit.line}: ${hit.snippet}`)
      }
    }

    expect(violations).toEqual([])
  })

  it('introduces no raw locale === "zh" or locale.startsWith("zh") checks', () => {
    const violations: string[] = []
    for (const file of sourceFiles(RENDERER_SRC)) {
      const rel = path.relative(RENDERER_SRC, file).split(path.sep).join('/')
      if (RAW_ZH_LOCALE_CHECK_AVOID_LIST.has(rel)) continue
      const source = readFileSync(file, 'utf8')
      for (const hit of findRawZhLocaleChecks(source, file.endsWith('.vue'))) {
        violations.push(`${rel}:${hit.line}: ${hit.snippet}`)
      }
    }

    expect(violations).toEqual([])
  })
})
