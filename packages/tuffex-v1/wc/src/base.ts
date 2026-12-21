import type {
  TxDomAttrs,
  TxSurfaceMode,
  TxSurfaceProviderConfig,
  TxSurfaceScope,
  TxValidationState,
} from '@talex-touch/tuffex-v1-machines'
import { DEFAULT_SURFACE_CONFIG } from '@talex-touch/tuffex-v1-machines'
import { STYLES_CSS } from '@talex-touch/tuffex-v1-styles'
import { TOKENS_CSS } from '@talex-touch/tuffex-v1-tokens'

export interface TxFieldContextSnapshot {
  readonly controlId: string
  readonly validation: TxValidationState
  readonly describedBy?: string
  readonly label?: string
}

const BOOLEAN_DOM_ATTRS = new Set(['disabled', 'hidden', 'readonly', 'required', 'novalidate'])
const MANAGED_ATTRS_SYMBOL = Symbol('tx-managed-attrs')

interface ManagedElement extends HTMLElement {
  [MANAGED_ATTRS_SYMBOL]?: Set<string>
}

export const BaseHTMLElement: typeof HTMLElement = (
  'HTMLElement' in globalThis
    ? globalThis.HTMLElement
    : class {}
) as typeof HTMLElement

let cachedSheet: CSSStyleSheet | null = null
let sheetSupported: boolean | null = null

const COMBINED_SHADOW_CSS = `${TOKENS_CSS}\n${STYLES_CSS}`

export function getSharedShadowStyleSheet(): CSSStyleSheet | null {
  if (sheetSupported === false)
    return null
  if (cachedSheet)
    return cachedSheet
  try {
    const Ctor = (globalThis as unknown as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet
    if (!Ctor) {
      sheetSupported = false
      return null
    }
    const sheet = new Ctor()
    if (typeof sheet.replaceSync !== 'function') {
      sheetSupported = false
      return null
    }
    sheet.replaceSync(COMBINED_SHADOW_CSS)
    cachedSheet = sheet
    sheetSupported = true
    return sheet
  }
  catch {
    sheetSupported = false
    return null
  }
}

export function applySharedStyles(shadowRoot: ShadowRoot): void {
  const sheet = getSharedShadowStyleSheet()
  if (sheet && Array.isArray(shadowRoot.adoptedStyleSheets)) {
    try {
      if (!shadowRoot.adoptedStyleSheets.includes(sheet))
        shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets, sheet]
      return
    }
    catch {
      // Fall back to inline <style> in environments with read-only adoptedStyleSheets.
    }
  }

  if (!shadowRoot.querySelector('style[data-tx-shared]')) {
    const doc = shadowRoot.ownerDocument
    if (doc) {
      const styleEl = doc.createElement('style')
      styleEl.setAttribute('data-tx-shared', 'true')
      styleEl.textContent = COMBINED_SHADOW_CSS
      shadowRoot.prepend(styleEl)
    }
  }
}

export function applyDomAttrs(el: HTMLElement, attrs: TxDomAttrs): void {
  const managed = el as ManagedElement
  const prev = managed[MANAGED_ATTRS_SYMBOL] ?? new Set<string>()
  const nextKeys = new Set<string>()

  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false)
      continue
    nextKeys.add(key)
    if (BOOLEAN_DOM_ATTRS.has(key)) {
      el.toggleAttribute(key, Boolean(value))
    }
    else {
      el.setAttribute(key, String(value))
    }
  }

  if (typeof attrs['data-tx-part'] === 'string') {
    nextKeys.add('part')
    el.setAttribute('part', attrs['data-tx-part'])
  }

  for (const oldKey of prev) {
    if (!nextKeys.has(oldKey))
      el.removeAttribute(oldKey)
  }

  managed[MANAGED_ATTRS_SYMBOL] = nextKeys
}

function getParentAcrossShadow(node: Node | null): Node | null {
  if (!node)
    return null
  if (node.parentNode)
    return node.parentNode
  if ('host' in node && (node as ShadowRoot).host)
    return (node as ShadowRoot).host
  return null
}

export function resolveSurfaceContext(el: Element): TxSurfaceProviderConfig {
  let cursor: Node | null = getParentAcrossShadow(el)
  while (cursor) {
    if (cursor.nodeType === 1) {
      const candidate = cursor as Element
      if (candidate.tagName.toLowerCase() === 'tx-surface-provider') {
        const modeAttr = candidate.getAttribute('mode')
        const scopeAttr = candidate.getAttribute('scope')
        const mode: TxSurfaceMode = modeAttr === 'solid' ? 'solid' : DEFAULT_SURFACE_CONFIG.mode
        const scope: TxSurfaceScope = scopeAttr === 'chrome' ? 'chrome' : DEFAULT_SURFACE_CONFIG.scope
        return { mode, scope }
      }
    }
    cursor = getParentAcrossShadow(cursor)
  }
  return DEFAULT_SURFACE_CONFIG
}

export interface TxFieldHostElement extends Element {
  getFieldContext?: () => TxFieldContextSnapshot
}

export function resolveFieldContext(el: Element): TxFieldContextSnapshot | null {
  let cursor: Node | null = getParentAcrossShadow(el)
  while (cursor) {
    if (cursor.nodeType === 1) {
      const candidate = cursor as TxFieldHostElement
      if (candidate.tagName.toLowerCase() === 'tx-field' && typeof candidate.getFieldContext === 'function')
        return candidate.getFieldContext()
    }
    cursor = getParentAcrossShadow(cursor)
  }
  return null
}

export abstract class TxElement extends BaseHTMLElement {
  protected readonly shadow: ShadowRoot
  protected readonly container: HTMLElement

  constructor() {
    super()
    this.shadow = this.attachShadow({ mode: 'open' })
    applySharedStyles(this.shadow)
    const doc = this.ownerDocument ?? globalThis.document
    this.container = doc.createElement('div')
    this.container.setAttribute('data-tx-shadow-host', '')
    this.shadow.append(this.container)
  }

  connectedCallback(): void {
    this.render()
  }

  attributeChangedCallback(_name: string, _oldValue: string | null, _newValue: string | null): void {
    if (this.isConnected)
      this.render()
  }

  public refreshFromContext(): void {
    if (this.isConnected)
      this.render()
  }

  protected getBoolAttr(name: string): boolean {
    if (!this.hasAttribute(name))
      return false
    const val = this.getAttribute(name)
    return val !== 'false'
  }

  protected getStrAttr<T extends string = string>(name: string): T | undefined {
    const val = this.getAttribute(name)
    return val !== null && val.length > 0 ? (val as T) : undefined
  }

  protected abstract render(): void
}
