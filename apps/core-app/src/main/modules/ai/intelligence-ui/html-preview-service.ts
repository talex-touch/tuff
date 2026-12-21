/**
 * Pre-render visual verification (`html_preview` / L039) and safe local workspace
 * raster image inlining (`L034`) for IntelligentUI surfaces.
 *
 * Wraps any `TdsOffscreenCaptureRenderer`-compatible renderer with:
 *   - Bounded console + uncaught-error ring capture injected before page scripts
 *   - Natural `contentHeight` & horizontal-overflow DOM measurement probe
 *   - Static TDS / viewport-height (`100vh`, `html/body height: 100%`) / remote-asset diagnostics
 *   - Magic-byte verified, workspace-contained, sensitive-path-guarded local raster image inlining
 */

import type { SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'
import type {
  TdsCaptureRenderRequest,
  TdsCaptureRenderResponse
} from '@talex-touch/utils/transport/sdk/domains/tds-capture'
import { Buffer } from 'node:buffer'
import { constants as fsConstants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  formatSandboxUiEnvelope,
  neutralizeViewportHeightCss,
  SANDBOX_UI_MAX_SOURCE_CHARS,
  validateSandboxUiSpec
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { isDeniedSensitiveToolPath } from '../../tool-gateway/tool-registry'

export const HTML_PREVIEW_DEFAULT_WIDTH = 728
export const HTML_PREVIEW_MIN_WIDTH = 240
export const HTML_PREVIEW_MAX_WIDTH = 1600
export const HTML_PREVIEW_DEFAULT_APPEARANCE = 'dark' as const
export const HTML_PREVIEW_MAX_SOURCE_CHARS = 512_000
export const HTML_PREVIEW_MAX_IMAGE_BYTES = 4 * 1024 * 1024
export const HTML_PREVIEW_MAX_TOTAL_INLINED_IMAGE_BYTES = 12 * 1024 * 1024
export const HTML_PREVIEW_MAX_CONSOLE_LOGS = 128
export const HTML_PREVIEW_MAX_CONSOLE_ERRORS = 64
export const HTML_PREVIEW_MAX_CONSOLE_ENTRY_CHARS = 2048
export const HTML_PREVIEW_MIN_RENDER_HEIGHT = 80
export const HTML_PREVIEW_MAX_RENDER_HEIGHT = 2000
export const HTML_PREVIEW_INITIAL_VIEWPORT_HEIGHT = 900

export type HtmlPreviewAppearance = 'dark' | 'light'

export interface HtmlPreviewConsoleEntry {
  level: 'log' | 'info' | 'warn' | 'error' | 'debug'
  message: string
  line?: number
  column?: number
  source?: string
}

export interface HtmlPreviewLintIssue {
  ruleId: 'viewport-height' | 'remote-asset-url' | 'raw-hex-excess' | 'thick-border'
  severity: 'error' | 'warning'
  message: string
  snippet?: string
}

export interface HtmlPreviewRequest {
  html?: string
  path?: string
  width?: number
  appearance?: HtmlPreviewAppearance
  workspaceRoot?: string
  timeoutMs?: number
  settleMs?: number
  sessionKey?: string
}

export interface HtmlPreviewResult {
  ok: boolean
  pngDataUrl?: string
  contentHeight: number
  width: number
  appearance: HtmlPreviewAppearance
  consoleErrors: HtmlPreviewConsoleEntry[]
  consoleLogs: HtmlPreviewConsoleEntry[]
  warnings: string[]
  lintIssues: HtmlPreviewLintIssue[]
  inlinedImages: number
  horizontalOverflow?: boolean
  durationMs: number
  error?: string
}

export interface HtmlRenderRequest {
  title: string
  height: number
  html?: string
  path?: string
  workspaceRoot?: string
}

export interface HtmlRenderPreparationResult {
  ok: boolean
  spec?: SandboxUiSpec
  envelope?: string
  warnings: string[]
  inlinedImages: number
  error?: string
}

export interface OffscreenCaptureRendererLike {
  renderFrame: (request: TdsCaptureRenderRequest) => Promise<TdsCaptureRenderResponse>
  releaseSession?: (sessionKey: string) => { released: boolean }
}

export interface HtmlPreviewFileSystem {
  realpath: (targetPath: string) => Promise<string>
  readFileBounded: (canonicalPath: string, maxBytes: number) => Promise<Buffer>
}

export interface HtmlPreviewServiceOptions {
  renderer: OffscreenCaptureRendererLike
  defaultWorkspaceRoot?: string
  fs?: HtmlPreviewFileSystem
  now?: () => number
  maxImageBytes?: number
  maxTotalInlinedImageBytes?: number
}

export type SupportedRasterImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

const ALLOWED_HTML_EXTENSIONS = new Set(['.html', '.htm'])

/**
 * Verifies magic bytes for supported raster image formats (PNG, JPEG, WebP, GIF).
 * Never trusts file extensions alone; rejects SVG, HTML, executables, and truncated buffers.
 */
export function detectRasterImageMime(buffer: Uint8Array): SupportedRasterImageMime | null {
  if (buffer.byteLength < 12) return null

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png'
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }

  // GIF87a / GIF89a: 47 49 46 38 (37|39) 61
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return 'image/gif'
  }

  // WebP: RIFF .... WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp'
  }

  return null
}

async function readFileBoundedReal(canonicalPath: string, maxBytes: number): Promise<Buffer> {
  const flags =
    fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)
  const handle = await open(canonicalPath, flags)
  try {
    const info = await handle.stat()
    if (!info.isFile()) {
      const err = new Error('HTML_PREVIEW_NOT_A_FILE')
      ;(err as NodeJS.ErrnoException).code = 'EINVAL'
      throw err
    }
    if (info.size > maxBytes) {
      const err = new Error(`HTML_PREVIEW_FILE_TOO_LARGE:${info.size}>${maxBytes}`)
      ;(err as NodeJS.ErrnoException).code = 'EFBIG'
      throw err
    }

    const chunks: Buffer[] = []
    let total = 0
    const chunkBuf = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1))
    while (true) {
      const { bytesRead } = await handle.read(chunkBuf, 0, chunkBuf.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) {
        const err = new Error(`HTML_PREVIEW_FILE_TOO_LARGE:${total}>${maxBytes}`)
        ;(err as NodeJS.ErrnoException).code = 'EFBIG'
        throw err
      }
      chunks.push(Buffer.from(chunkBuf.subarray(0, bytesRead)))
    }
    return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total)
  } finally {
    await handle.close()
  }
}

const defaultFs: HtmlPreviewFileSystem = {
  realpath: (targetPath) => realpath(targetPath),
  readFileBounded: readFileBoundedReal
}

function isPathInsideRoot(canonicalTarget: string, canonicalRoot: string): boolean {
  const rel = relative(canonicalRoot, canonicalTarget)
  if (rel === '') return true
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
  return true
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function resolveLocalAssetCandidate(rawRef: string, baseDir?: string): string | null {
  const trimmed = rawRef.trim()
  if (!trimmed || hasControlChars(trimmed)) return null

  const lower = trimmed.toLowerCase()
  if (
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('http:') ||
    lower.startsWith('https:') ||
    lower.startsWith('//') ||
    lower.startsWith('#') ||
    lower.startsWith('javascript:')
  ) {
    return null
  }

  // Strip query/hash fragments for local file references
  const cleanRef = trimmed.split(/[?#]/, 1)[0] ?? trimmed
  if (!cleanRef) return null

  if (lower.startsWith('file://')) {
    try {
      return fileURLToPath(cleanRef)
    } catch {
      return null
    }
  }

  if (isAbsolute(cleanRef)) {
    return resolve(cleanRef)
  }

  if (baseDir) {
    return resolve(baseDir, cleanRef)
  }

  return null
}

export interface InlineWorkspaceImagesOptions {
  workspaceRoot?: string
  baseDir?: string
  fs?: HtmlPreviewFileSystem
  maxImageBytes?: number
  maxTotalInlinedBytes?: number
}

export interface InlineWorkspaceImagesResult {
  html: string
  inlinedCount: number
  warnings: string[]
}

/**
 * Safely replaces local workspace raster image references (`<img src="...">` and CSS `url(...)`)
 * with verified `data:image/*;base64,...` URIs.
 *
 * Security gates:
 *   1. Workspace root containment verified AFTER `realpath()` canonicalization.
 *   2. `isDeniedSensitiveToolPath(path, 'read')` checked BEFORE and AFTER `realpath()`.
 *   3. Magic-byte raster verification (PNG, JPEG, WebP, GIF only — never SVG or arbitrary files).
 *   4. Per-image `<= 4 MiB` and aggregate inlined byte ceiling.
 */
export async function inlineWorkspaceImagesInHtml(
  html: string,
  options: InlineWorkspaceImagesOptions
): Promise<InlineWorkspaceImagesResult> {
  const warnings: string[] = []
  if (!html) return { html, inlinedCount: 0, warnings }

  const fsImpl = options.fs ?? defaultFs
  const maxImageBytes = options.maxImageBytes ?? HTML_PREVIEW_MAX_IMAGE_BYTES
  const maxTotalBytes = options.maxTotalInlinedBytes ?? HTML_PREVIEW_MAX_TOTAL_INLINED_IMAGE_BYTES

  let canonicalRoot: string | null = null
  if (options.workspaceRoot && options.workspaceRoot.trim().length > 0) {
    try {
      canonicalRoot = await fsImpl.realpath(resolve(options.workspaceRoot.trim()))
    } catch {
      canonicalRoot = null
      warnings.push('Workspace root could not be resolved; skipped local image inlining.')
    }
  }

  // Collect all candidate local references from <img src=...> and CSS url(...)
  interface MatchSpan {
    start: number
    end: number
    rawRef: string
  }
  const spans: MatchSpan[] = []

  const imgSrcRe = /<img\b[^>]*?\bsrc\s*=\s*(['"])([^'"]+)\1/gi
  for (const match of html.matchAll(imgSrcRe)) {
    const full = match[0]
    const rawRef = match[2] ?? ''
    const matchIndex = match.index ?? 0
    const quote = match[1] ?? '"'
    const refOffset = full.lastIndexOf(`${quote}${rawRef}${quote}`)
    if (refOffset < 0) continue
    spans.push({
      start: matchIndex + refOffset + 1,
      end: matchIndex + refOffset + 1 + rawRef.length,
      rawRef
    })
  }

  const cssUrlRe = /\burl\(\s*(['"]?)([^'"()\s]+)\1\s*\)/gi
  for (const match of html.matchAll(cssUrlRe)) {
    const full = match[0]
    const rawRef = match[2] ?? ''
    const matchIndex = match.index ?? 0
    const refOffset = full.indexOf(rawRef)
    if (refOffset < 0) continue
    spans.push({
      start: matchIndex + refOffset,
      end: matchIndex + refOffset + rawRef.length,
      rawRef
    })
  }

  if (spans.length === 0) {
    return { html, inlinedCount: 0, warnings }
  }

  // Sort and deduplicate overlapping spans
  spans.sort((a, b) => a.start - b.start)
  const deduped: MatchSpan[] = []
  let lastEnd = -1
  for (const span of spans) {
    if (span.start < lastEnd) continue
    deduped.push(span)
    lastEnd = span.end
  }

  const cache = new Map<string, string | null>()
  let totalInlinedBytes = 0
  let inlinedCount = 0

  const replacements: Array<{ start: number; end: number; value: string }> = []

  for (const span of deduped) {
    const candidate = resolveLocalAssetCandidate(span.rawRef, options.baseDir)
    if (!candidate) continue

    if (!canonicalRoot) {
      warnings.push(`Refused local image "${span.rawRef}" because no workspaceRoot is configured.`)
      continue
    }

    if (cache.has(candidate)) {
      const cached = cache.get(candidate)
      if (cached) {
        replacements.push({ start: span.start, end: span.end, value: cached })
        inlinedCount += 1
      }
      continue
    }

    if (isDeniedSensitiveToolPath(candidate, 'read')) {
      warnings.push(`Blocked sensitive path for local image "${span.rawRef}".`)
      cache.set(candidate, null)
      continue
    }

    let canonicalPath: string
    try {
      canonicalPath = await fsImpl.realpath(candidate)
    } catch {
      warnings.push(`Local image not found or unreadable: "${span.rawRef}".`)
      cache.set(candidate, null)
      continue
    }

    if (isDeniedSensitiveToolPath(canonicalPath, 'read')) {
      warnings.push(`Blocked sensitive canonical path for local image "${span.rawRef}".`)
      cache.set(candidate, null)
      continue
    }

    if (!isPathInsideRoot(canonicalPath, canonicalRoot)) {
      warnings.push(`Blocked local image outside workspace root: "${span.rawRef}".`)
      cache.set(candidate, null)
      continue
    }

    let fileBytes: Buffer
    try {
      fileBytes = await fsImpl.readFileBounded(canonicalPath, maxImageBytes)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (msg.includes('HTML_PREVIEW_FILE_TOO_LARGE')) {
        warnings.push(`Skipped local image "${span.rawRef}" exceeding ${maxImageBytes} byte limit.`)
      } else {
        warnings.push(`Failed reading local image "${span.rawRef}": ${msg}`)
      }
      cache.set(candidate, null)
      continue
    }

    const mime = detectRasterImageMime(fileBytes)
    if (!mime) {
      warnings.push(
        `Rejected unsupported or invalid raster image "${span.rawRef}" (expected PNG/JPEG/WebP/GIF magic bytes).`
      )
      cache.set(candidate, null)
      continue
    }

    if (totalInlinedBytes + fileBytes.byteLength > maxTotalBytes) {
      warnings.push(
        `Skipped local image "${span.rawRef}" because total inlined image budget (${maxTotalBytes} bytes) was reached.`
      )
      cache.set(candidate, null)
      continue
    }

    const dataUri = `data:${mime};base64,${fileBytes.toString('base64')}`
    totalInlinedBytes += fileBytes.byteLength
    cache.set(candidate, dataUri)
    replacements.push({ start: span.start, end: span.end, value: dataUri })
    inlinedCount += 1
  }

  if (replacements.length === 0) {
    return { html, inlinedCount: 0, warnings }
  }

  let output = ''
  let cursor = 0
  for (const rep of replacements) {
    output += html.slice(cursor, rep.start)
    output += rep.value
    cursor = rep.end
  }
  output += html.slice(cursor)

  return { html: output, inlinedCount, warnings }
}

const PREVIEW_THEME_VARS: Record<HtmlPreviewAppearance, string> = {
  dark: [
    'color-scheme: dark;',
    '--background: #141414;',
    '--foreground: #f5f5f7;',
    '--card: #1c1c1e;',
    '--card-foreground: #f5f5f7;',
    '--popover: #1e1e22;',
    '--popover-foreground: #f5f5f7;',
    '--muted: #26262b;',
    '--muted-foreground: #aeaeb2;',
    '--secondary: #2c2c2e;',
    '--secondary-foreground: #f5f5f7;',
    '--border: #333335;',
    '--ring: #4e9ae6;',
    '--primary: #4e9ae6;',
    '--primary-foreground: #0a2540;',
    '--accent: #4e9ae6;',
    '--accent-foreground: #f5f5f7;',
    '--accent-surface: #4e9ae626;',
    '--destructive: #e0655c;',
    '--destructive-foreground: #ffffff;',
    '--destructive-surface: #e0655c26;',
    '--warning: #d9a441;',
    '--warning-foreground: #141414;',
    '--warning-surface: #d9a44126;',
    '--success: #46b57c;',
    '--success-foreground: #141414;',
    '--info: #98989d;',
    '--info-foreground: #141414;',
    '--code-background: #1a1a1f;',
    '--chart-1: #60a5fa;',
    '--chart-2: #34d399;',
    '--chart-3: #fbbf24;',
    '--chart-4: #f472b6;',
    '--chart-5: #a78bfa;',
    '--chart-6: #fb7185;',
    '--radius: 10px;',
    '--font-sans: "Inter", "PingFang SC", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
    '--font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;'
  ].join('\n  '),
  light: [
    'color-scheme: light;',
    '--background: #ffffff;',
    '--foreground: #1d1d1f;',
    '--card: #f7f7f8;',
    '--card-foreground: #1d1d1f;',
    '--popover: #ffffff;',
    '--popover-foreground: #1d1d1f;',
    '--muted: #f1f3f5;',
    '--muted-foreground: #6e6e73;',
    '--secondary: #efeff1;',
    '--secondary-foreground: #1d1d1f;',
    '--border: #e5e5e5;',
    '--ring: #2576cc;',
    '--primary: #2576cc;',
    '--primary-foreground: #ffffff;',
    '--accent: #2576cc;',
    '--accent-foreground: #1d1d1f;',
    '--accent-surface: #2576cc1a;',
    '--destructive: #c4342b;',
    '--destructive-foreground: #ffffff;',
    '--destructive-surface: #c4342b14;',
    '--warning: #946210;',
    '--warning-foreground: #ffffff;',
    '--warning-surface: #94621014;',
    '--success: #26794e;',
    '--success-foreground: #ffffff;',
    '--info: #6e6e73;',
    '--info-foreground: #ffffff;',
    '--code-background: #f3f4f6;',
    '--chart-1: #2563eb;',
    '--chart-2: #059669;',
    '--chart-3: #d97706;',
    '--chart-4: #db2777;',
    '--chart-5: #7c3aed;',
    '--chart-6: #e11d48;',
    '--radius: 10px;',
    '--font-sans: "Inter", "PingFang SC", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
    '--font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;'
  ].join('\n  ')
}

function buildPreviewBaseStyleTag(appearance: HtmlPreviewAppearance): string {
  return [
    '<style data-tuff-html-preview-base="1">',
    `:root {\n  ${PREVIEW_THEME_VARS[appearance]}\n}`,
    '*, *::before, *::after { box-sizing: border-box; }',
    'html { padding: 8px; margin: 0; background: var(--background); color: var(--foreground); font-family: var(--font-sans); font-size: 14px; line-height: 1.5; }',
    'body { margin: 0; padding: 0; background: transparent; color: var(--foreground); font-family: var(--font-sans); }',
    'html, body { height: auto !important; min-height: 0 !important; }',
    '</style>'
  ].join('\n')
}

/**
 * Injected ahead of user scripts inside the isolated offscreen document to collect
 * bounded console messages and uncaught errors/rejections without touching host globals.
 */
export const HTML_PREVIEW_CONSOLE_SHIM_SCRIPT = `<script data-tuff-html-preview-console="1">
(function () {
  var MAX_LOGS = ${HTML_PREVIEW_MAX_CONSOLE_LOGS};
  var MAX_ERRORS = ${HTML_PREVIEW_MAX_CONSOLE_ERRORS};
  var MAX_CHARS = ${HTML_PREVIEW_MAX_CONSOLE_ENTRY_CHARS};
  var logs = [];
  var errors = [];
  function fmt(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) {
      var v = args[i];
      if (typeof v === 'string') { parts.push(v); }
      else if (v instanceof Error) { parts.push(v.message || String(v)); }
      else {
        try { parts.push(JSON.stringify(v)); }
        catch (_e) { parts.push(String(v)); }
      }
    }
    var joined = parts.join(' ');
    return joined.length > MAX_CHARS ? joined.slice(0, MAX_CHARS) : joined;
  }
  function pushLog(level, args) {
    var entry = { level: level, message: fmt(args) };
    if (level === 'error') {
      if (errors.length >= MAX_ERRORS) errors.shift();
      errors.push(entry);
    } else {
      if (logs.length >= MAX_LOGS) logs.shift();
      logs.push(entry);
    }
  }
  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (lvl) {
    var orig = console[lvl];
    console[lvl] = function () {
      pushLog(lvl, arguments);
      if (typeof orig === 'function') {
        try { return orig.apply(console, arguments); } catch (_e) { return undefined; }
      }
      return undefined;
    };
  });
  window.addEventListener('error', function (ev) {
    if (errors.length >= MAX_ERRORS) errors.shift();
    var msg = (ev && ev.message) ? String(ev.message) : 'Script error';
    errors.push({
      level: 'error',
      message: msg.slice(0, MAX_CHARS),
      line: typeof ev.lineno === 'number' ? ev.lineno : undefined,
      column: typeof ev.colno === 'number' ? ev.colno : undefined,
      source: typeof ev.filename === 'string' && ev.filename ? ev.filename.slice(0, 256) : undefined
    });
  });
  window.addEventListener('unhandledrejection', function (ev) {
    if (errors.length >= MAX_ERRORS) errors.shift();
    var reason = ev && ev.reason;
    var msg = reason instanceof Error ? (reason.message || reason.name) : String(reason);
    errors.push({ level: 'error', message: ('Unhandled rejection: ' + msg).slice(0, MAX_CHARS) });
  });
  window.__tuffPreviewConsole = { logs: logs, errors: errors };
})();
</script>`

/**
 * DOM probe script executed via `TdsOffscreenCaptureRenderer.renderFrame({ domProbeScript })`
 * to measure true natural content height, detect horizontal overflow, and harvest console rings.
 */
export const HTML_PREVIEW_DOM_PROBE_SCRIPT = `(function () {
  var docEl = document.documentElement;
  var body = document.body;
  var maxBottom = 0;
  if (body) {
    var bodyRect = body.getBoundingClientRect();
    if (Number.isFinite(bodyRect.height)) {
      maxBottom = Math.max(maxBottom, bodyRect.height);
    }
    var children = body.children;
    for (var i = 0; i < children.length; i++) {
      var rect = children[i].getBoundingClientRect();
      if (Number.isFinite(rect.bottom)) {
        maxBottom = Math.max(maxBottom, rect.bottom);
      }
    }
  }
  var docScroll = docEl ? docEl.scrollHeight : 0;
  var bodyScroll = body ? body.scrollHeight : 0;
  var rawHeight = Math.max(maxBottom + 8, bodyScroll + 16, docScroll);
  var contentHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.ceil(rawHeight) : 0;
  var horizontalOverflow = Boolean(
    docEl && docEl.clientWidth > 0 && docEl.scrollWidth > docEl.clientWidth + 2
  );
  var ring = window.__tuffPreviewConsole || { logs: [], errors: [] };
  return {
    contentHeight: contentHeight,
    horizontalOverflow: horizontalOverflow,
    consoleLogs: Array.isArray(ring.logs) ? ring.logs : [],
    consoleErrors: Array.isArray(ring.errors) ? ring.errors : []
  };
})()`

/**
 * Runs static TDS + viewport-height + remote-asset checks on raw HTML source and neutralizes
 * `<style>` blocks via `neutralizeViewportHeightCss`.
 */
export function analyzeAndNeutralizePreviewHtml(html: string): {
  html: string
  warnings: string[]
  lintIssues: HtmlPreviewLintIssue[]
} {
  const warningSet = new Set<string>()
  const lintIssues: HtmlPreviewLintIssue[] = []

  // 1. Neutralize <style> blocks
  const styleBlockRe = /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi
  let processed = html.replace(
    styleBlockRe,
    (_full, openTag: string, cssBody: string, closeTag: string) => {
      const neutralized = neutralizeViewportHeightCss(cssBody)
      for (const warning of neutralized.warnings) {
        warningSet.add(warning)
        lintIssues.push({
          ruleId: 'viewport-height',
          severity: 'warning',
          message: warning
        })
      }
      return `${openTag}${neutralized.css}${closeTag}`
    }
  )

  // 2. Check inline style="..." attributes for 100vh/dvh/svh/lvh
  const inlineStyleVhRe = /\bstyle\s*=\s*(['"])([^'"]*?\b\d+(?:\.\d+)?(?:d|s|l)?vh\b[^'"]*)\1/gi
  for (const match of processed.matchAll(inlineStyleVhRe)) {
    const snippet = (match[2] ?? '').slice(0, 80)
    const msg = `Inline style uses viewport-height unit (${snippet}); avoid vh units inside embedded HTML frames.`
    warningSet.add(msg)
    lintIssues.push({
      ruleId: 'viewport-height',
      severity: 'warning',
      message: msg,
      snippet
    })
  }

  // 3. Static remote-asset detection (blocked by offline CSP in Tuff offscreen capture)
  const remoteSrcRe =
    /<(?:img|script|iframe|video|audio|source)\b[^>]*?\bsrc\s*=\s*(['"])((?:https?:)?\/\/[^'"]+)\1/gi
  for (const match of processed.matchAll(remoteSrcRe)) {
    const url = (match[2] ?? '').slice(0, 120)
    const msg = `Remote asset URL "${url}" is blocked in offline sandbox capture; inline local assets or SVG instead.`
    warningSet.add(msg)
    lintIssues.push({
      ruleId: 'remote-asset-url',
      severity: 'error',
      message: msg,
      snippet: url
    })
  }

  const remoteLinkRe = /<link\b[^>]*?\bhref\s*=\s*(['"])((?:https?:)?\/\/[^'"]+)\1/gi
  for (const match of processed.matchAll(remoteLinkRe)) {
    const url = (match[2] ?? '').slice(0, 120)
    const msg = `Remote <link> URL "${url}" is blocked in offline sandbox capture; inline CSS or use system font tokens.`
    warningSet.add(msg)
    lintIssues.push({
      ruleId: 'remote-asset-url',
      severity: 'error',
      message: msg,
      snippet: url
    })
  }

  const remoteCssUrlRe = /@import\s+(?:url\(\s*)?['"]?(?:https?:)?\/\/[^'"\s)]+['"]?\s*\)?/gi
  for (const match of processed.matchAll(remoteCssUrlRe)) {
    const snippet = match[0].slice(0, 120)
    const msg = `External CSS @import (${snippet}) is blocked in offline sandbox capture.`
    warningSet.add(msg)
    lintIssues.push({
      ruleId: 'remote-asset-url',
      severity: 'error',
      message: msg,
      snippet
    })
  }

  // 4. Static anti-slop checks: thick CSS borders & excessive hardcoded hex colors outside :root
  const thickBorderRe =
    /(?:^|[;{\s])border(?:-(?:top|right|bottom|left))?(?:-width)?\s*:\s*([3-9]|\d{2,})px\b/gi
  for (const match of processed.matchAll(thickBorderRe)) {
    const snippet = match[0].trim().slice(0, 80)
    lintIssues.push({
      ruleId: 'thick-border',
      severity: 'warning',
      message: `Heavy border declaration "${snippet}" conflicts with TDS 1px hairline border guidance.`,
      snippet
    })
  }

  const scrubbedForHex = processed
    .replace(/(?:^|[;{\s])--[a-z0-9-]+\s*:[^;{}]+/gi, ' ')
    .replace(/var\(\s*--[a-z0-9-]+\s*,[^)]+\)/gi, ' ')
    .replace(/data:image\/[^'"\s)]+/gi, ' ')
  const rawHexMatches = scrubbedForHex.match(/(?<![\w-])#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/gi) ?? []
  if (rawHexMatches.length > 8) {
    const uniqueCount = new Set(rawHexMatches.map((h) => h.toLowerCase())).size
    if (uniqueCount > 6) {
      const msg = `Found ${rawHexMatches.length} hardcoded hex color literals; prefer :root theme CSS variables (--background, --foreground, --primary, --chart-1..6).`
      warningSet.add(msg)
      lintIssues.push({
        ruleId: 'raw-hex-excess',
        severity: 'warning',
        message: msg
      })
    }
  }

  processed = processed.trim()
  return { html: processed, warnings: [...warningSet], lintIssues }
}

function injectPreviewPreamble(html: string, appearance: HtmlPreviewAppearance): string {
  const preamble = `${buildPreviewBaseStyleTag(appearance)}\n${HTML_PREVIEW_CONSOLE_SHIM_SCRIPT}`
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}\n${preamble}\n`)
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (match) => `${match}<head>${preamble}</head>`)
  }
  if (/<!doctype[^>]*>/i.test(html)) {
    return html.replace(
      /<!doctype[^>]*>/i,
      (match) => `${match}<html data-theme="${appearance}"><head>${preamble}</head>`
    )
  }
  return `<!doctype html><html data-theme="${appearance}"><head><meta charset="utf-8">${preamble}</head><body>${html}</body></html>`
}

function normalizeConsoleEntries(
  raw: unknown,
  fallbackLevel: HtmlPreviewConsoleEntry['level']
): HtmlPreviewConsoleEntry[] {
  if (!Array.isArray(raw)) return []
  const validLevels = new Set(['log', 'info', 'warn', 'error', 'debug'])
  const out: HtmlPreviewConsoleEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const message =
      typeof rec.message === 'string'
        ? rec.message.slice(0, HTML_PREVIEW_MAX_CONSOLE_ENTRY_CHARS)
        : ''
    if (!message) continue
    const level =
      typeof rec.level === 'string' && validLevels.has(rec.level)
        ? (rec.level as HtmlPreviewConsoleEntry['level'])
        : fallbackLevel
    out.push({
      level,
      message,
      ...(typeof rec.line === 'number' && Number.isFinite(rec.line) ? { line: rec.line } : {}),
      ...(typeof rec.column === 'number' && Number.isFinite(rec.column)
        ? { column: rec.column }
        : {}),
      ...(typeof rec.source === 'string' && rec.source ? { source: rec.source.slice(0, 256) } : {})
    })
  }
  return out
}

async function resolveHtmlInput(
  input: { html?: string; path?: string; workspaceRoot?: string },
  fsImpl: HtmlPreviewFileSystem,
  defaultWorkspaceRoot?: string
): Promise<
  | { ok: true; html: string; baseDir?: string; workspaceRoot?: string }
  | { ok: false; error: string }
> {
  const hasHtml = typeof input.html === 'string' && input.html.length > 0
  const hasPath = typeof input.path === 'string' && input.path.trim().length > 0
  if (hasHtml === hasPath) {
    return {
      ok: false,
      error: 'HTML_PREVIEW_INPUT_INVALID: provide exactly one of "html" or "path".'
    }
  }

  const workspaceRoot = input.workspaceRoot ?? defaultWorkspaceRoot

  if (hasHtml) {
    const rawHtml = input.html!
    if (rawHtml.length > HTML_PREVIEW_MAX_SOURCE_CHARS) {
      return {
        ok: false,
        error: `HTML_PREVIEW_TOO_LARGE: html exceeds ${HTML_PREVIEW_MAX_SOURCE_CHARS} characters.`
      }
    }
    return { ok: true, html: rawHtml, workspaceRoot }
  }

  const requestedPath = input.path!.trim()
  if (!isAbsolute(requestedPath) || hasControlChars(requestedPath)) {
    return {
      ok: false,
      error: 'HTML_PREVIEW_PATH_INVALID: path must be an absolute .html file path.'
    }
  }
  if (!ALLOWED_HTML_EXTENSIONS.has(extname(requestedPath).toLowerCase())) {
    return {
      ok: false,
      error: 'HTML_PREVIEW_PATH_INVALID: path must point to an .html or .htm file.'
    }
  }
  if (isDeniedSensitiveToolPath(requestedPath, 'read')) {
    return {
      ok: false,
      error: 'HTML_PREVIEW_PATH_DENIED: sensitive path is not allowed.'
    }
  }

  let canonicalPath: string
  try {
    canonicalPath = await fsImpl.realpath(requestedPath)
  } catch {
    return {
      ok: false,
      error: 'HTML_PREVIEW_FILE_NOT_FOUND: target HTML file could not be resolved.'
    }
  }

  if (isDeniedSensitiveToolPath(canonicalPath, 'read')) {
    return {
      ok: false,
      error: 'HTML_PREVIEW_PATH_DENIED: sensitive canonical path is not allowed.'
    }
  }

  if (workspaceRoot && workspaceRoot.trim().length > 0) {
    let canonicalRoot: string
    try {
      canonicalRoot = await fsImpl.realpath(resolve(workspaceRoot.trim()))
    } catch {
      return {
        ok: false,
        error: 'HTML_PREVIEW_WORKSPACE_INVALID: workspace root could not be resolved.'
      }
    }
    if (!isPathInsideRoot(canonicalPath, canonicalRoot)) {
      return {
        ok: false,
        error: 'HTML_PREVIEW_PATH_OUTSIDE_WORKSPACE: target HTML file is outside workspace root.'
      }
    }
  }

  try {
    const bytes = await fsImpl.readFileBounded(canonicalPath, HTML_PREVIEW_MAX_SOURCE_CHARS)
    const content = bytes.toString('utf8')
    if (!content.trim()) {
      return { ok: false, error: 'HTML_PREVIEW_EMPTY_FILE: target HTML file is empty.' }
    }
    return {
      ok: true,
      html: content,
      baseDir: dirname(canonicalPath),
      workspaceRoot
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `HTML_PREVIEW_READ_FAILED: ${msg}` }
  }
}

export class HtmlPreviewService {
  private readonly renderer: OffscreenCaptureRendererLike
  private readonly defaultWorkspaceRoot?: string
  private readonly fs: HtmlPreviewFileSystem
  private readonly now: () => number
  private readonly maxImageBytes: number
  private readonly maxTotalInlinedImageBytes: number

  constructor(options: HtmlPreviewServiceOptions) {
    this.renderer = options.renderer
    this.defaultWorkspaceRoot = options.defaultWorkspaceRoot
    this.fs = options.fs ?? defaultFs
    this.now = options.now ?? (() => Date.now())
    this.maxImageBytes = options.maxImageBytes ?? HTML_PREVIEW_MAX_IMAGE_BYTES
    this.maxTotalInlinedImageBytes =
      options.maxTotalInlinedImageBytes ?? HTML_PREVIEW_MAX_TOTAL_INLINED_IMAGE_BYTES
  }

  async preview(request: HtmlPreviewRequest): Promise<HtmlPreviewResult> {
    const startedAt = this.now()
    const appearance = request.appearance ?? HTML_PREVIEW_DEFAULT_APPEARANCE
    if (appearance !== 'dark' && appearance !== 'light') {
      return {
        ok: false,
        contentHeight: 0,
        width: HTML_PREVIEW_DEFAULT_WIDTH,
        appearance: HTML_PREVIEW_DEFAULT_APPEARANCE,
        consoleErrors: [],
        consoleLogs: [],
        warnings: [],
        lintIssues: [],
        inlinedImages: 0,
        durationMs: Math.max(0, this.now() - startedAt),
        error: 'HTML_PREVIEW_INVALID_APPEARANCE: appearance must be "dark" or "light".'
      }
    }

    const width = request.width ?? HTML_PREVIEW_DEFAULT_WIDTH
    if (
      typeof width !== 'number' ||
      !Number.isInteger(width) ||
      width < HTML_PREVIEW_MIN_WIDTH ||
      width > HTML_PREVIEW_MAX_WIDTH
    ) {
      return {
        ok: false,
        contentHeight: 0,
        width: HTML_PREVIEW_DEFAULT_WIDTH,
        appearance,
        consoleErrors: [],
        consoleLogs: [],
        warnings: [],
        lintIssues: [],
        inlinedImages: 0,
        durationMs: Math.max(0, this.now() - startedAt),
        error: `HTML_PREVIEW_INVALID_WIDTH: width must be an integer between ${HTML_PREVIEW_MIN_WIDTH} and ${HTML_PREVIEW_MAX_WIDTH}.`
      }
    }

    const loaded = await resolveHtmlInput(request, this.fs, this.defaultWorkspaceRoot)
    if (!loaded.ok) {
      return {
        ok: false,
        contentHeight: 0,
        width,
        appearance,
        consoleErrors: [],
        consoleLogs: [],
        warnings: [],
        lintIssues: [],
        inlinedImages: 0,
        durationMs: Math.max(0, this.now() - startedAt),
        error: loaded.error
      }
    }

    const inlined = await inlineWorkspaceImagesInHtml(loaded.html, {
      workspaceRoot: loaded.workspaceRoot,
      baseDir: loaded.baseDir,
      fs: this.fs,
      maxImageBytes: this.maxImageBytes,
      maxTotalInlinedBytes: this.maxTotalInlinedImageBytes
    })

    const analyzed = analyzeAndNeutralizePreviewHtml(inlined.html)
    const warnings = [...inlined.warnings, ...analyzed.warnings]
    const srcdoc = injectPreviewPreamble(analyzed.html, appearance)

    // Pass 1: render and measure true natural contentHeight + console output
    const probeRender = await this.renderer.renderFrame({
      srcdoc,
      width,
      height: HTML_PREVIEW_INITIAL_VIEWPORT_HEIGHT,
      pixelRatio: 1,
      format: 'png',
      settleMs: request.settleMs ?? 150,
      domProbeScript: HTML_PREVIEW_DOM_PROBE_SCRIPT,
      sessionKey: request.sessionKey ?? `html-preview:${appearance}:${width}`,
      timeoutMs: request.timeoutMs ?? 8_000
    })

    if (!probeRender.ok) {
      return {
        ok: false,
        contentHeight: 0,
        width,
        appearance,
        consoleErrors: [],
        consoleLogs: [],
        warnings,
        lintIssues: analyzed.lintIssues,
        inlinedImages: inlined.inlinedCount,
        durationMs: Math.max(0, this.now() - startedAt),
        error: probeRender.error ?? 'HTML_PREVIEW_RENDER_FAILED'
      }
    }

    const probe =
      probeRender.domProbeResult && typeof probeRender.domProbeResult === 'object'
        ? (probeRender.domProbeResult as Record<string, unknown>)
        : {}

    const measuredHeight =
      typeof probe.contentHeight === 'number' &&
      Number.isFinite(probe.contentHeight) &&
      probe.contentHeight > 0
        ? Math.ceil(probe.contentHeight)
        : probeRender.height

    const consoleErrors = normalizeConsoleEntries(probe.consoleErrors, 'error')
    const consoleLogs = normalizeConsoleEntries(probe.consoleLogs, 'log')
    const horizontalOverflow = probe.horizontalOverflow === true

    if (horizontalOverflow) {
      warnings.push(
        `Horizontal overflow detected at ${width}px width; use fluid widths inside the 8px html gutter.`
      )
    }

    // If natural content exceeds the initial capture height, capture a second fitted frame
    // capped at HTML_PREVIEW_MAX_RENDER_HEIGHT so the PNG shows the full visible page cleanly.
    let finalPngDataUrl = probeRender.bitmapDataUrl
    const targetCaptureHeight = Math.min(
      HTML_PREVIEW_MAX_RENDER_HEIGHT,
      Math.max(HTML_PREVIEW_MIN_RENDER_HEIGHT, measuredHeight)
    )
    if (
      measuredHeight > HTML_PREVIEW_INITIAL_VIEWPORT_HEIGHT &&
      targetCaptureHeight > HTML_PREVIEW_INITIAL_VIEWPORT_HEIGHT
    ) {
      const refitRender = await this.renderer.renderFrame({
        srcdoc,
        width,
        height: targetCaptureHeight,
        pixelRatio: 1,
        format: 'png',
        settleMs: request.settleMs ?? 120,
        sessionKey: request.sessionKey ?? `html-preview:${appearance}:${width}`,
        timeoutMs: request.timeoutMs ?? 8_000
      })
      if (refitRender.ok && refitRender.bitmapDataUrl) {
        finalPngDataUrl = refitRender.bitmapDataUrl
      }
    }

    return {
      ok: true,
      ...(finalPngDataUrl ? { pngDataUrl: finalPngDataUrl } : {}),
      contentHeight: measuredHeight,
      width,
      appearance,
      consoleErrors,
      consoleLogs,
      warnings,
      lintIssues: analyzed.lintIssues,
      inlinedImages: inlined.inlinedCount,
      horizontalOverflow,
      durationMs: Math.max(0, this.now() - startedAt)
    }
  }

  /**
   * Prepares an `html_render` call (T3 parity) into a validated Tuff `SandboxUiSpec` +
   * `tuff:sandbox-ui:` envelope, inlining verified local workspace raster images and
   * neutralizing viewport-height rules.
   */
  async prepareRenderEnvelope(request: HtmlRenderRequest): Promise<HtmlRenderPreparationResult> {
    const title = typeof request.title === 'string' ? request.title.trim() : ''
    if (!title || title.length > 200) {
      return {
        ok: false,
        warnings: [],
        inlinedImages: 0,
        error: 'HTML_RENDER_INVALID_TITLE: title must be 1..200 characters.'
      }
    }

    if (
      typeof request.height !== 'number' ||
      !Number.isInteger(request.height) ||
      request.height < HTML_PREVIEW_MIN_RENDER_HEIGHT ||
      request.height > HTML_PREVIEW_MAX_RENDER_HEIGHT
    ) {
      return {
        ok: false,
        warnings: [],
        inlinedImages: 0,
        error: `HTML_RENDER_INVALID_HEIGHT: height must be an integer between ${HTML_PREVIEW_MIN_RENDER_HEIGHT} and ${HTML_PREVIEW_MAX_RENDER_HEIGHT}.`
      }
    }

    const loaded = await resolveHtmlInput(request, this.fs, this.defaultWorkspaceRoot)
    if (!loaded.ok) {
      return { ok: false, warnings: [], inlinedImages: 0, error: loaded.error }
    }

    const inlined = await inlineWorkspaceImagesInHtml(loaded.html, {
      workspaceRoot: loaded.workspaceRoot,
      baseDir: loaded.baseDir,
      fs: this.fs,
      maxImageBytes: this.maxImageBytes,
      maxTotalInlinedBytes: this.maxTotalInlinedImageBytes
    })

    // Split <style> blocks, <script> blocks, and body HTML cleanly into SandboxUiSpec fields
    const cssParts: string[] = []
    const jsParts: string[] = []
    let bodyHtml = inlined.html
      .replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_m, css: string) => {
        if (css.trim()) cssParts.push(css.trim())
        return ''
      })
      .replace(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi, (_m, js: string) => {
        if (js.trim()) jsParts.push(js.trim())
        return ''
      })

    const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(bodyHtml)
    if (bodyMatch) {
      bodyHtml = bodyMatch[1] ?? ''
    } else {
      bodyHtml = bodyHtml
        .replace(/<!doctype[^>]*>/gi, '')
        .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, '')
        .replace(/<\/?html\b[^>]*>/gi, '')
    }
    bodyHtml = bodyHtml.trim()

    const candidateSpec: Record<string, unknown> = {
      title,
      initialHeight: request.height,
      mode: request.height > 760 ? 'canvas' : 'inline',
      html: bodyHtml || '<div></div>',
      ...(cssParts.length > 0 ? { css: cssParts.join('\n') } : {}),
      ...(jsParts.length > 0 ? { jsExpressions: jsParts } : {})
    }

    const validated = validateSandboxUiSpec(candidateSpec)
    if (!validated.ok) {
      return {
        ok: false,
        warnings: inlined.warnings,
        inlinedImages: inlined.inlinedCount,
        error: `HTML_RENDER_INVALID_SPEC: ${validated.error}`
      }
    }

    const envelope = formatSandboxUiEnvelope(validated.spec)
    if (envelope.length > SANDBOX_UI_MAX_SOURCE_CHARS + 128) {
      return {
        ok: false,
        warnings: [...inlined.warnings, ...validated.warnings],
        inlinedImages: inlined.inlinedCount,
        error: 'HTML_RENDER_TOO_LARGE: rendered envelope exceeds maximum source size.'
      }
    }

    return {
      ok: true,
      spec: validated.spec,
      envelope,
      warnings: [...inlined.warnings, ...validated.warnings],
      inlinedImages: inlined.inlinedCount
    }
  }
}
