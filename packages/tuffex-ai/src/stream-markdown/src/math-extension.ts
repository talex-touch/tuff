import type { MarkedExtension } from 'marked'
import { createMathExtension } from '@talex-touch/tuffex/utils'

/**
 * `$…$` math for `marked`, rendered through lazily loaded optional peer KaTeX.
 * The delimiter rules and their false-positive guards live in
 * `@talex-touch/tuffex/utils` (`markdown-math-syntax.ts`).
 */

export type KatexRuntime = typeof import('katex').default

let cachedKatex: KatexRuntime | null = null
let katexLoadPromise: Promise<KatexRuntime | null> | null = null
let katexUnavailable = false
let warnedMissingKatex = false
const readyListeners = new Set<() => void>()

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderFallback(tex: string, displayMode: boolean): string {
  const escaped = escapeHtml(tex)
  return displayMode
    ? `<pre class="tx-stream-md__math-fallback" data-tx-math-fallback="katex">${escaped}</pre>`
    : `<code class="tx-stream-md__math-fallback" data-tx-math-fallback="katex">${escaped}</code>`
}

function resolveKatexExport(mod: unknown): KatexRuntime | null {
  if (!mod || typeof mod !== 'object')
    return null
  const candidate = ((mod as { default?: unknown }).default ?? mod) as Partial<KatexRuntime>
  return typeof candidate?.renderToString === 'function' ? (candidate as KatexRuntime) : null
}

/**
 * Lazily import optional peer `katex` on demand so importing `@talex-touch/tuffex-ai`
 * without `katex` installed never fails static ESM resolution.
 */
export function loadKatex(): Promise<KatexRuntime | null> {
  if (cachedKatex)
    return Promise.resolve(cachedKatex)
  if (katexLoadPromise)
    return katexLoadPromise
  katexLoadPromise = import('katex')
    .then((mod) => {
      const resolved = resolveKatexExport(mod)
      if (!resolved)
        throw new Error('Loaded "katex" module does not expose renderToString().')
      cachedKatex = resolved
      katexUnavailable = false
      for (const listener of [...readyListeners]) {
        try {
          listener()
        }
        catch {
          // One consumer listener failing must not prevent others from upgrading.
        }
      }
      return resolved
    })
    .catch(() => {
      katexLoadPromise = null
      katexUnavailable = true
      if (!warnedMissingKatex) {
        warnedMissingKatex = true
        console.warn(
          '[tuffex-ai] Optional peer dependency "katex" (~0.18.10) is not installed; rendering math formulas as plain TeX fallback. Install "katex" and import "katex/dist/katex.min.css" to enable KaTeX rendering.',
        )
      }
      return null
    })
  return katexLoadPromise
}

export function isKatexLoaded(): boolean {
  return cachedKatex !== null
}

export function onKatexReady(listener: () => void): () => void {
  readyListeners.add(listener)
  return () => {
    readyListeners.delete(listener)
  }
}

function renderTex(tex: string, displayMode: boolean): string {
  if (!cachedKatex) {
    if (!katexUnavailable)
      void loadKatex()
    return renderFallback(tex, displayMode)
  }
  try {
    return cachedKatex.renderToString(tex, {
      displayMode,
      // A malformed formula must not take the whole reply down with it; KaTeX
      // renders the offending source in its error colour instead.
      throwOnError: false,
      output: 'html',
    })
  }
  catch {
    // `throwOnError: false` covers parse errors, not internal failures.
    return renderFallback(tex, displayMode)
  }
}

export function mathExtension(): MarkedExtension {
  return createMathExtension((token, displayMode) => displayMode
    ? `<div class="tx-stream-md__math-block">${renderTex(token.text, true)}</div>`
    : `<span class="tx-stream-md__math-inline">${renderTex(token.text, false)}</span>`)
}
