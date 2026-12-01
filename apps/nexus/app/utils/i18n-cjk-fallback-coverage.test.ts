import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en'
import dashEn from '../../i18n/locales/route/en/dashboard'
import landEn from '../../i18n/locales/route/en/landing'
import storeEn from '../../i18n/locales/route/en/store'
import zh from '../../i18n/locales/zh'
import dashZh from '../../i18n/locales/route/zh/dashboard'
import landZh from '../../i18n/locales/route/zh/landing'
import storeZh from '../../i18n/locales/route/zh/store'

/**
 * Permanent Nexus i18n anti-regression guard (#684 / 2.6.0 i18n convergence).
 *
 * Enforces five invariants across all non-test `.vue` and `.ts` files under `apps/nexus/app/**`:
 * 1. Zero inline CJK fallback arguments in `t()` / `$t()` / `props.t()` / `i18n.t()` calls.
 * 2. Zero logical `||` / `??` CJK fallbacks trailing translation calls.
 * 3. Zero missing keys in either `en` or `zh` trees (base + `dashboard` + `store` + `landing`
 *    route chunks) for every statically referenced dotted translation key — including calls that
 *    carry an English fallback string or interpolation params.
 * 4. Strict structural key parity between `en` and `zh` locale trees.
 * 5. Zero raw `locale === 'zh'` / `locale.value === 'zh'` / `locale.startsWith('zh')` checks
 *    (use canonical helpers from `~/utils/locale` backed by `@talex-touch/utils/i18n`, while
 *    preserving explicit `docsLocale === 'zh'` URL-prefix routing semantics).
 *
 * `App suites (nexus)` is not `continue-on-error`, so regressions fail CI directly.
 */

const APP_ROOT = path.resolve(__dirname, '..')
const CJK_RE = /[\u4E00-\u9FFF]/
const DOTTED_KEY_RE = /^[a-z][\w$-]*(?:\.[\w$-]+)+$/i
const TRANSLATION_CALL_RE = /(?:\bprops\.t|\bi18n(?:\.global)?\.t|\$t|\bt)\(/g
const LOGICAL_FALLBACK_RE = /^(?:\s*)(?:\|\||\?\?)\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/
const RAW_ZH_LOCALE_CHECK_RE = /(?:\blocale(?:\??\.value)?\s*[!=]==?\s*['"]zh['"]|['"]zh['"]\s*[!=]==?\s*locale(?:\??\.value)?|\blocale(?:\??\.value)?[\s\S]{0,60}?\.startsWith\(\s*['"]zh['"]\s*\))/g

function flatten(tree: unknown, prefix = '', found = new Set<string>()): Set<string> {
  for (const [key, value] of Object.entries((tree ?? {}) as Record<string, unknown>)) {
    const full = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value))
      flatten(value, full, found)
    else
      found.add(full)
  }
  return found
}

const enKeys = new Set([
  ...flatten(en),
  ...flatten({ dashboard: dashEn }),
  ...flatten({ store: storeEn }),
  ...flatten({ landing: landEn }),
])
const zhKeys = new Set([
  ...flatten(zh),
  ...flatten({ dashboard: dashZh }),
  ...flatten({ store: storeZh }),
  ...flatten({ landing: landZh }),
])

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      sourceFiles(full, found)
      continue
    }
    if (/\.(?:vue|ts)$/.test(entry) && !entry.includes('.test.'))
      found.push(full)
  }
  return found
}

function blankPreservingNewlines(text: string): string {
  return text.replace(/[^\n]/g, ' ')
}

/**
 * Masks comments in TS/JS source (respecting quoted strings) while preserving exact offsets
 * and newlines so reported line numbers stay accurate.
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
      }
      else if (ch === '\\') {
        escaped = true
      }
      else if (ch === quote) {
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
      if (i < source.length)
        out += '\n'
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

    if (ch === '\'' || ch === '"' || ch === '`')
      quote = ch

    out += ch
  }

  return out
}

/**
 * Comment-aware masking for `.vue` and `.ts` files:
 * - `.ts` files mask JS `//` and `/* ... *\/` comments.
 * - `.vue` files blank `<style>` blocks, mask JS comments inside `<script>` blocks, and blank
 *   HTML `<!-- ... -->` comments so template prose apostrophes (e.g. `Don't`) never confuse
 *   JS quote tracking.
 */
function maskCommentsForScan(source: string, isVueFile: boolean): string {
  if (!isVueFile)
    return maskJsComments(source)

  let masked = source.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, m => blankPreservingNewlines(m))
  masked = masked.replace(
    /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi,
    (_m, open: string, body: string, close: string) => `${open}${maskJsComments(body)}${close}`,
  )
  masked = masked.replace(/<!--[\s\S]*?-->/g, m => blankPreservingNewlines(m))
  return masked
}

function extractBalancedCall(source: string, openParenIndex: number): { text: string, endIndex: number } {
  let depth = 0
  let quote: string | null = null
  let escaped = false

  for (let i = openParenIndex; i < source.length; i++) {
    const ch = source[i]!
    if (quote) {
      if (escaped) {
        escaped = false
      }
      else if (ch === '\\') {
        escaped = true
      }
      else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(') {
      depth++
    }
    else if (ch === ')') {
      depth--
      if (depth === 0)
        return { text: source.slice(openParenIndex, i + 1), endIndex: i + 1 }
    }
  }

  return { text: source.slice(openParenIndex), endIndex: source.length }
}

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
      }
      else if (ch === '\\') {
        escaped = true
      }
      else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(' || ch === '{' || ch === '[') {
      depth++
    }
    else if (ch === ')' || ch === '}' || ch === ']') {
      depth--
    }
    else if (ch === ',' && depth === 0) {
      args.push(inner.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = inner.slice(start).trim()
  if (tail)
    args.push(tail)
  return args
}

function unquoteStaticString(expr: string): string | null {
  const trimmed = expr.trim()
  if (trimmed.length < 2)
    return null
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if ((first === '\'' || first === '"' || first === '`') && last === first) {
    if (first === '`' && trimmed.includes('${'))
      return null
    return trimmed.slice(1, -1)
  }
  return null
}

function isStringLiteralWithCjk(expr: string): boolean {
  const value = unquoteStaticString(expr)
  return value !== null && CJK_RE.test(value)
}

function lineNumberAt(source: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset; i++) {
    if (source.charCodeAt(i) === 10)
      line++
  }
  return line
}

interface ScanHit {
  line: number
  snippet: string
}

interface KeyCallSite {
  key: string
  file: string
  line: number
}

function findInlineChineseFallbackCalls(source: string, isVueFile = false): ScanHit[] {
  const masked = maskCommentsForScan(source, isVueFile)
  const hits: ScanHit[] = []
  for (const match of masked.matchAll(TRANSLATION_CALL_RE)) {
    const start = match.index ?? 0
    if (match[0] === 't(' && start > 0 && masked[start - 1] === '.')
      continue

    const openParen = start + match[0].length - 1
    const { text } = extractBalancedCall(masked, openParen)
    const args = splitTopLevelArgs(text)
    if (args.length >= 2 && args.slice(1).some(arg => isStringLiteralWithCjk(arg))) {
      hits.push({
        line: lineNumberAt(masked, start),
        snippet: `${match[0]}${text.slice(1)}`.replace(/\s+/g, ' ').trim(),
      })
    }
  }
  return hits
}

function findLogicalChineseFallbackCalls(source: string, isVueFile = false): ScanHit[] {
  const masked = maskCommentsForScan(source, isVueFile)
  const hits: ScanHit[] = []
  for (const match of masked.matchAll(TRANSLATION_CALL_RE)) {
    const start = match.index ?? 0
    if (match[0] === 't(' && start > 0 && masked[start - 1] === '.')
      continue

    const openParen = start + match[0].length - 1
    const { text, endIndex } = extractBalancedCall(masked, openParen)
    const trailing = LOGICAL_FALLBACK_RE.exec(masked.slice(endIndex))
    if (trailing && CJK_RE.test(trailing[2] ?? '')) {
      hits.push({
        line: lineNumberAt(masked, start),
        snippet: `${match[0]}${text.slice(1)}${trailing[0]}`.replace(/\s+/g, ' ').trim(),
      })
    }
  }
  return hits
}

function findRawZhLocaleChecks(source: string, isVueFile = false): ScanHit[] {
  const masked = maskCommentsForScan(source, isVueFile)
  const hits: ScanHit[] = []
  for (const match of masked.matchAll(RAW_ZH_LOCALE_CHECK_RE)) {
    const start = match.index ?? 0
    hits.push({
      line: lineNumberAt(masked, start),
      snippet: match[0].replace(/\s+/g, ' ').trim(),
    })
  }
  return hits
}

function extractStaticKeyCalls(source: string, file: string, isVueFile = false): KeyCallSite[] {
  const masked = maskCommentsForScan(source, isVueFile)
  const sites: KeyCallSite[] = []
  for (const match of masked.matchAll(TRANSLATION_CALL_RE)) {
    const start = match.index ?? 0
    if (match[0] === 't(' && start > 0 && masked[start - 1] === '.')
      continue

    const openParen = start + match[0].length - 1
    const { text } = extractBalancedCall(masked, openParen)
    const args = splitTopLevelArgs(text)
    if (args.length === 0)
      continue
    const key = unquoteStaticString(args[0]!)
    if (!key || !DOTTED_KEY_RE.test(key))
      continue

    sites.push({
      key,
      file,
      line: lineNumberAt(masked, start),
    })
  }
  return sites
}

const appSources = sourceFiles(APP_ROOT).map(file => ({
  rel: path.relative(APP_ROOT, file).split(path.sep).join('/'),
  isVue: file.endsWith('.vue'),
  source: readFileSync(file, 'utf8'),
}))

const referencedKeys: KeyCallSite[] = appSources.flatMap(item =>
  extractStaticKeyCalls(item.source, item.rel, item.isVue),
)

describe('nexus i18n anti-regression guard', () => {
  it('loads all locale trees and scans a realistic surface of apps/nexus/app', () => {
    // Positive control: an empty scan or broken locale import must never pass silently.
    expect(enKeys.size).toBeGreaterThan(3000)
    expect(zhKeys.size).toBeGreaterThan(3000)
    expect(appSources.length).toBeGreaterThan(300)
    expect(referencedKeys.length).toBeGreaterThan(2500)
    expect(enKeys.has('landing.hero.title') || [...enKeys].some(k => k.startsWith('landing.'))).toBe(true)
    expect([...zhKeys].some(k => k.startsWith('landing.'))).toBe(true)
    expect(enKeys.has('auth.stepUpTitle')).toBe(true)
    expect(zhKeys.has('auth.stepUpTitle')).toBe(true)
  })

  it('catches synthetic CJK fallbacks, logical fallbacks, missing keys, and raw zh locale checks while ignoring comments', () => {
    const tsSample = [
      'const a = t(\'demo.single\', \'中文回退\')',
      'const b = $t(\n  \'demo.multiline\',\n  \'多行中文回退\',\n)',
      'const c = props.t(\'demo.prop\', \'属性中文回退\')',
      'const d = i18n.t(\'demo.params\', { count: 1 }, \'带参数中文回退\')',
      'const e = t(\'demo.ok\')',
      'const f = t(\'demo.paramsOnly\', { count: 1 })',
      'const g = obj.t(\'demo.otherMethod\', \'非翻译方法\')',
      '// t(\'demo.commented\', \'注释里的回退\')',
      '/* $t(\'demo.blockComment\', \'块注释里的回退\') */',
      'const h = t(\'demo.orFallback\') || \'逻辑或中文回退\'',
      'const i = t(\'demo.nullishFallback\') ?? \'空值合并中文回退\'',
      'const j = locale.value === \'zh\'',
      'const k = locale.value.toLowerCase().startsWith(\'zh\')',
      'const l = isZhLocale(locale.value)',
      'const m = docsLocale.value === \'zh\'',
    ].join('\n')

    expect(findInlineChineseFallbackCalls(tsSample)).toHaveLength(4)
    expect(findLogicalChineseFallbackCalls(tsSample)).toHaveLength(2)
    expect(findRawZhLocaleChecks(tsSample)).toHaveLength(2)
    expect(extractStaticKeyCalls(tsSample, 'synthetic.ts').map(site => site.key)).toContain('demo.single')
    expect(extractStaticKeyCalls(tsSample, 'synthetic.ts').map(site => site.key)).not.toContain('demo.commented')
    expect(extractStaticKeyCalls(tsSample, 'synthetic.ts').map(site => site.key)).not.toContain('demo.otherMethod')

    const vueSample = [
      '<script setup lang="ts">',
      '// t(\'demo.scriptComment\', \'脚本注释\')',
      'const title = t(\'demo.scriptFallback\', \'脚本回退\')',
      '</script>',
      '<template>',
      '  <p>Don\'t panic</p>',
      '  <!-- <span>{{ t(\'demo.htmlComment\', \'模板注释\') }}</span> -->',
      '  <span>{{ $t(\'demo.templateFallback\', \'模板回退\') }}</span>',
      '</template>',
    ].join('\n')

    expect(findInlineChineseFallbackCalls(vueSample, true)).toHaveLength(2)
    expect(extractStaticKeyCalls(vueSample, 'synthetic.vue', true).map(site => site.key)).toEqual([
      'demo.scriptFallback',
      'demo.templateFallback',
    ])
  })

  it('keeps Nexus en and zh locale trees on the exact same key set', () => {
    const onlyInEn = [...enKeys].filter(key => !zhKeys.has(key)).sort()
    const onlyInZh = [...zhKeys].filter(key => !enKeys.has(key)).sort()

    expect(onlyInEn).toEqual([])
    expect(onlyInZh).toEqual([])
  })

  it('contains zero inline Chinese fallback arguments in t() / $t() / props.t() across apps/nexus/app', () => {
    const violations: string[] = []
    for (const item of appSources) {
      for (const hit of findInlineChineseFallbackCalls(item.source, item.isVue))
        violations.push(`${item.rel}:${hit.line}: ${hit.snippet}`)
    }

    expect(violations).toEqual([])
  })

  it('contains zero logical || / ?? Chinese fallbacks trailing translation calls across apps/nexus/app', () => {
    const violations: string[] = []
    for (const item of appSources) {
      for (const hit of findLogicalChineseFallbackCalls(item.source, item.isVue))
        violations.push(`${item.rel}:${hit.line}: ${hit.snippet}`)
    }

    expect(violations).toEqual([])
  })

  it('defines every statically referenced translation key in the English tree', () => {
    const missing = [...new Set(
      referencedKeys
        .filter(site => !enKeys.has(site.key))
        .map(site => `${site.key} (${site.file}:${site.line})`),
    )].sort()

    expect(missing).toEqual([])
  })

  it('defines every statically referenced translation key in the Chinese tree', () => {
    const missing = [...new Set(
      referencedKeys
        .filter(site => !zhKeys.has(site.key))
        .map(site => `${site.key} (${site.file}:${site.line})`),
    )].sort()

    expect(missing).toEqual([])
  })

  it('contains zero raw locale === "zh" or locale.startsWith("zh") checks across apps/nexus/app', () => {
    const violations: string[] = []
    for (const item of appSources) {
      for (const hit of findRawZhLocaleChecks(item.source, item.isVue))
        violations.push(`${item.rel}:${hit.line}: ${hit.snippet}`)
    }

    expect(violations).toEqual([])
  })
})
