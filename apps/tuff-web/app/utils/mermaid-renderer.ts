let mermaidInitPromise: Promise<typeof import('mermaid')['default'] | null> | null = null
let lastAppliedTheme: 'dark' | 'default' | null = null

const FORBIDDEN_SVG_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'audio',
  'video',
  'source',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
])

const URL_ATTRIBUTES = new Set([
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
])

const SAFE_DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i
const DANGEROUS_URI_SCHEME = /^(?:javascript|vbscript|file|data):/i
const DANGEROUS_STYLE_PATTERN = /expression\s*\(|javascript\s*:|vbscript\s*:|@import|url\s*\(/i

function stripControlAndWhitespace(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code > 0x20 && code !== 0x7F)
      out += value[i]
  }
  return out
}

function isUnsafeAttributeValue(name: string, value: string): boolean {
  const normalizedName = name.toLowerCase()
  const normalizedValue = stripControlAndWhitespace(value)

  if (normalizedName.startsWith('on'))
    return true

  if (URL_ATTRIBUTES.has(normalizedName)) {
    if (!normalizedValue)
      return false
    if (DANGEROUS_URI_SCHEME.test(normalizedValue))
      return !SAFE_DATA_IMAGE_URL.test(value.trim())
    return false
  }

  if (normalizedName === 'style' && DANGEROUS_STYLE_PATTERN.test(value))
    return true

  return false
}

function sanitizeSvgTree(root: Element): void {
  const stack: Element[] = [root]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const attr of Array.from(current.attributes)) {
      if (isUnsafeAttributeValue(attr.name, attr.value)) {
        current.removeAttribute(attr.name)
      }
    }

    for (const child of Array.from(current.children)) {
      const tag = child.localName?.toLowerCase() || child.tagName.toLowerCase()
      if (FORBIDDEN_SVG_TAGS.has(tag)) {
        child.remove()
        continue
      }
      stack.push(child)
    }
  }
}

function fallbackSanitizeSvgString(rawSvg: string): string {
  const trimmed = rawSvg.trim()
  if (!/^<svg\b/i.test(trimmed))
    return ''

  return trimmed
    .replace(/<(script|iframe|object|embed|link|meta|base|form|handler|set|animate\w*)\b[\s\S]*?(?:<\/\1>|\/?>)/gi, '')
    .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(?:xlink:)?(?:href|src|action|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|data):[^"]*"|'\s*(?:javascript|vbscript|data):[^']*')/gi, '')
    .replace(/\s+style\s*=\s*(?:"[^"]*(?:expression\s*\(|javascript\s*:|@import|url\s*\()[^"]*"|'[^']*(?:expression\s*\(|javascript\s*:|@import|url\s*\()[^']*')/gi, '')
}

/**
 * Defense-in-depth sanitizer layered on top of Mermaid's own `securityLevel: 'strict'` DOMPurify pass.
 * Rejects non-SVG payloads and strips active elements, event handlers, and dangerous URI schemes.
 */
export function sanitizeMermaidSvg(rawSvg: string): string {
  if (typeof rawSvg !== 'string' || !rawSvg.trim())
    return ''

  const globalDomPurify = (globalThis as { DOMPurify?: { sanitize?: (input: string, config?: Record<string, unknown>) => string } }).DOMPurify
  const preSanitized = typeof globalDomPurify?.sanitize === 'function'
    ? globalDomPurify.sanitize(rawSvg, {
        USE_PROFILES: { svg: true, svgFilters: true, html: true },
        FORBID_TAGS: Array.from(FORBIDDEN_SVG_TAGS),
      })
    : rawSvg

  if (typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined') {
    const doc = new DOMParser().parseFromString(preSanitized, 'image/svg+xml')
    const root = doc.documentElement
    const rootTag = root?.localName?.toLowerCase() || root?.tagName?.toLowerCase()
    if (!root || rootTag !== 'svg' || doc.querySelector('parsererror'))
      return ''

    sanitizeSvgTree(root)
    return new XMLSerializer().serializeToString(root)
  }

  return fallbackSanitizeSvgString(preSanitized)
}

async function loadMermaid() {
  if (!import.meta.client)
    return null
  if (!mermaidInitPromise) {
    mermaidInitPromise = import('mermaid')
      .then(mod => mod.default)
      .catch(() => {
        mermaidInitPromise = null
        return null
      })
  }
  return mermaidInitPromise
}

export function resetMermaidRendererForTest(): void {
  mermaidInitPromise = null
  lastAppliedTheme = null
}

export async function renderMermaidInDocument(root: ParentNode = document): Promise<void> {
  if (!import.meta.client)
    return

  const nodes = Array.from(root.querySelectorAll<HTMLElement>('.mermaid:not([data-processed="true"])'))
  if (!nodes.length)
    return

  const mermaid = await loadMermaid()
  if (!mermaid)
    return

  const isDark = document.documentElement.classList.contains('dark')
    || document.documentElement.getAttribute('data-theme') === 'dark'
  const theme: 'dark' | 'default' = isDark ? 'dark' : 'default'

  if (lastAppliedTheme !== theme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme,
    })
    lastAppliedTheme = theme
  }

  for (const node of nodes) {
    const source = (node.dataset.mermaidSource ?? node.textContent ?? '').trim()
    if (!source)
      continue
    node.dataset.mermaidSource = source
    try {
      const id = `tuffex-mermaid-${Math.random().toString(36).slice(2, 10)}`
      const { svg } = await mermaid.render(id, source)
      const safeSvg = sanitizeMermaidSvg(svg)
      if (!safeSvg) {
        node.setAttribute('data-processed', 'error')
        continue
      }
      node.innerHTML = safeSvg
      node.setAttribute('data-processed', 'true')
    }
    catch {
      node.setAttribute('data-processed', 'error')
    }
  }
}
