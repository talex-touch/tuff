import type {
  PartialSandboxUiState,
  SandboxUiThemeSnapshot
} from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  escapeStyleClose,
  neutralizeViewportHeightCss,
  SANDBOX_UI_BRIDGE_CHANNEL
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { buildFramelessBaseStylesheet } from './sandbox-theme-bridge'

/** Coalescing window (ms) for incremental `patchHtml` DOM morph frames (60-120ms budget). */
export const SANDBOX_UI_INCREMENTAL_PATCH_MS = 80

/**
 * Enforcing CSP for the read-only incremental DOM-morph streaming shell.
 * Permits ONLY the host-signed `blob:` DOM morpher script (zero inline scripts,
 * zero eval, zero network, zero model script execution).
 */
export const SANDBOX_UI_INCREMENTAL_STREAMING_CSP = [
  "default-src 'none'",
  'script-src blob:',
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'"
].join('; ')

const DANGEROUS_TAGS = new Set([
  'SCRIPT',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'BASE',
  'META',
  'LINK',
  'FORM'
])
const SAFE_URI_RE = /^(?:data:image\/(?:png|jpeg|jpg|webp|gif);base64,|blob:|#)/i

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value)
}

function isDangerousAttr(name: string, value: string): boolean {
  const lower = name.toLowerCase()
  if (lower.startsWith('on')) return true
  if (lower === 'srcdoc') return true
  if (lower === 'href' || lower === 'src' || lower === 'xlink:href') {
    const trimmed = value.trim()
    if (!trimmed) return false
    if (/^(?:javascript|vbscript|data:text\/html)/i.test(trimmed)) return true
    if (lower === 'src' && !SAFE_URI_RE.test(trimmed)) return true
  }
  return false
}

/**
 * Sanitizes a parsed element subtree in-place: strips executable/dangerous tags and inline
 * `on*` event handler attributes so streaming previews can never execute model code.
 */
export function sanitizePreviewSubtree(root: ParentNode): void {
  const toRemove: Element[] = []
  const elements = root.querySelectorAll('*')
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i]!
    if (DANGEROUS_TAGS.has(el.tagName.toUpperCase())) {
      toRemove.push(el)
      continue
    }
    const attrs = Array.from(el.attributes)
    for (const attr of attrs) {
      if (isDangerousAttr(attr.name, attr.value)) {
        el.removeAttribute(attr.name)
      }
    }
  }
  for (const el of toRemove) {
    el.remove()
  }
}

function nodeKeyOf(node: Node): string | null {
  if (node.nodeType !== 1) return null
  const el = node as Element
  const key = el.getAttribute('data-key') || el.getAttribute('id')
  return key ? `${el.tagName}:${key}` : null
}

function syncElementAttributes(target: Element, source: Element): void {
  const existing = Array.from(target.attributes)
  for (const attr of existing) {
    if (!source.hasAttribute(attr.name)) {
      target.removeAttribute(attr.name)
    }
  }
  const incoming = Array.from(source.attributes)
  for (const attr of incoming) {
    if (isDangerousAttr(attr.name, attr.value)) continue
    if (target.getAttribute(attr.name) !== attr.value) {
      target.setAttribute(attr.name, attr.value)
    }
  }
}

/**
 * Keyed DOM morpher applied inside a host-owned container.
 * Reuses existing DOM nodes matching `data-key` / `id` or positional tag identity,
 * preserves scroll positions on unchanged scrollable containers, and guarantees
 * zero script execution on every patch.
 */
export function morphDomChildren(
  targetParent: Element,
  sourceParent: Element,
  stats?: { reused: number; created: number; removed: number; updatedText: number }
): void {
  const existingByKey = new Map<string, Element>()
  for (let i = 0; i < targetParent.childNodes.length; i += 1) {
    const child = targetParent.childNodes[i]!
    const key = nodeKeyOf(child)
    if (key) existingByKey.set(key, child as Element)
  }

  const desired = Array.from(sourceParent.childNodes)
  for (let i = 0; i < desired.length; i += 1) {
    const nextNode = desired[i]!
    const currentAtPos = targetParent.childNodes[i] ?? null

    if (nextNode.nodeType === 3) {
      const nextText = nextNode.textContent ?? ''
      if (currentAtPos && currentAtPos.nodeType === 3) {
        if (currentAtPos.textContent !== nextText) {
          currentAtPos.textContent = nextText
          if (stats) stats.updatedText += 1
        }
        if (stats) stats.reused += 1
      } else {
        const created = targetParent.ownerDocument.createTextNode(nextText)
        targetParent.insertBefore(created, currentAtPos)
        if (stats) stats.created += 1
      }
      continue
    }

    if (nextNode.nodeType !== 1) {
      continue
    }

    const nextEl = nextNode as Element
    const nextKey = nodeKeyOf(nextEl)
    let matchEl: Element | null = null

    if (nextKey && existingByKey.has(nextKey)) {
      matchEl = existingByKey.get(nextKey)!
      existingByKey.delete(nextKey)
    } else if (
      currentAtPos &&
      currentAtPos.nodeType === 1 &&
      (currentAtPos as Element).tagName === nextEl.tagName &&
      !nodeKeyOf(currentAtPos)
    ) {
      matchEl = currentAtPos as Element
    }

    if (matchEl) {
      if (matchEl !== currentAtPos) {
        targetParent.insertBefore(matchEl, currentAtPos)
      }
      syncElementAttributes(matchEl, nextEl)
      morphDomChildren(matchEl, nextEl, stats)
      if (stats) stats.reused += 1
    } else {
      const imported = targetParent.ownerDocument.importNode(nextEl, true) as Element
      targetParent.insertBefore(imported, currentAtPos)
      if (stats) stats.created += 1
    }
  }

  while (targetParent.childNodes.length > desired.length) {
    const last = targetParent.lastChild
    if (!last) break
    targetParent.removeChild(last)
    if (stats) stats.removed += 1
  }
}

/**
 * Parses and sanitizes an incoming streaming HTML fragment and morphs it into `root`
 * while preserving scroll offsets across unchanged nodes.
 */
export function applyIncrementalHtmlPatch(
  root: Element,
  htmlFragment: string
): { reused: number; created: number; removed: number; updatedText: number; durationMs: number } {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const prevScrollTop = root.scrollTop
  const prevScrollLeft = root.scrollLeft

  const template = root.ownerDocument.createElement('template')
  template.innerHTML = htmlFragment
  sanitizePreviewSubtree(template.content)

  const scratch = root.ownerDocument.createElement('div')
  scratch.appendChild(template.content)

  const stats = { reused: 0, created: 0, removed: 0, updatedText: 0 }
  morphDomChildren(root, scratch, stats)

  root.scrollTop = prevScrollTop
  root.scrollLeft = prevScrollLeft

  const end = typeof performance !== 'undefined' ? performance.now() : Date.now()
  return { ...stats, durationMs: Math.max(0, end - start) }
}

/**
 * Generates the host-owned `blob:` script embedded in the read-only streaming shell.
 * Accepts ONLY nonce-authenticated `patchHtml` and `theme` postMessages from `window.parent`
 * and performs keyed DOM morphing without ever executing model scripts.
 */
export function buildSandboxDomMorphScript(nonce: string): string {
  const cfg = JSON.stringify({
    channel: SANDBOX_UI_BRIDGE_CHANNEL,
    nonce
  })
  return `(function () {
  'use strict';
  var CFG = ${cfg};
  var DANGEROUS = { SCRIPT: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, BASE: 1, META: 1, LINK: 1, FORM: 1 };
  var SAFE_URI = /^(?:data:image\\/(?:png|jpeg|jpg|webp|gif);base64,|blob:|#)/i;
  var CSS_VAR_RE = /^--[a-zA-Z0-9_-]+$/;
  var UNSAFE_CSS_RE = /[{};<>\\r\\n]/;
  var root = document.getElementById('tuff-streaming-root') || document.body;

  function isBadAttr(name, value) {
    var lower = name.toLowerCase();
    if (lower.indexOf('on') === 0 || lower === 'srcdoc') return true;
    if (lower === 'href' || lower === 'src' || lower === 'xlink:href') {
      var trimmed = String(value || '').trim();
      if (!trimmed) return false;
      if (/^(?:javascript|vbscript|data:text\\/html)/i.test(trimmed)) return true;
      if (lower === 'src' && !SAFE_URI.test(trimmed)) return true;
    }
    return false;
  }

  function sanitize(container) {
    var list = container.querySelectorAll('*');
    var drop = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (DANGEROUS[el.tagName.toUpperCase()]) { drop.push(el); continue; }
      var attrs = Array.prototype.slice.call(el.attributes);
      for (var j = 0; j < attrs.length; j++) {
        if (isBadAttr(attrs[j].name, attrs[j].value)) el.removeAttribute(attrs[j].name);
      }
    }
    for (var k = 0; k < drop.length; k++) drop[k].remove();
  }

  function keyOf(node) {
    if (!node || node.nodeType !== 1) return null;
    var k = node.getAttribute('data-key') || node.getAttribute('id');
    return k ? node.tagName + ':' + k : null;
  }

  function syncAttrs(dst, src) {
    var cur = Array.prototype.slice.call(dst.attributes);
    for (var i = 0; i < cur.length; i++) {
      if (!src.hasAttribute(cur[i].name)) dst.removeAttribute(cur[i].name);
    }
    var next = Array.prototype.slice.call(src.attributes);
    for (var j = 0; j < next.length; j++) {
      if (isBadAttr(next[j].name, next[j].value)) continue;
      if (dst.getAttribute(next[j].name) !== next[j].value) dst.setAttribute(next[j].name, next[j].value);
    }
  }

  function morph(dst, src) {
    var keyed = Object.create(null);
    for (var i = 0; i < dst.childNodes.length; i++) {
      var k = keyOf(dst.childNodes[i]);
      if (k) keyed[k] = dst.childNodes[i];
    }
    var desired = Array.prototype.slice.call(src.childNodes);
    for (var idx = 0; idx < desired.length; idx++) {
      var nextNode = desired[idx];
      var curNode = dst.childNodes[idx] || null;
      if (nextNode.nodeType === 3) {
        if (curNode && curNode.nodeType === 3) {
          if (curNode.textContent !== nextNode.textContent) curNode.textContent = nextNode.textContent;
        } else {
          dst.insertBefore(document.createTextNode(nextNode.textContent || ''), curNode);
        }
        continue;
      }
      if (nextNode.nodeType !== 1) continue;
      var nk = keyOf(nextNode);
      var match = (nk && keyed[nk]) ? keyed[nk] : (curNode && curNode.nodeType === 1 && curNode.tagName === nextNode.tagName && !keyOf(curNode) ? curNode : null);
      if (nk && keyed[nk]) delete keyed[nk];
      if (match) {
        if (match !== curNode) dst.insertBefore(match, curNode);
        syncAttrs(match, nextNode);
        morph(match, nextNode);
      } else {
        dst.insertBefore(document.importNode(nextNode, true), curNode);
      }
    }
    while (dst.childNodes.length > desired.length) {
      if (!dst.lastChild) break;
      dst.removeChild(dst.lastChild);
    }
  }

  function postHeight() {
    var body = document.body;
    var docEl = document.documentElement;
    if (!body || !docEl) return;
    var h = Math.ceil(Math.max(body.scrollHeight || 0, body.getBoundingClientRect().height || 0));
    if (h > 0 && isFinite(h)) {
      window.parent.postMessage({ channel: CFG.channel, nonce: CFG.nonce, type: 'height', height: h }, '*');
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.channel !== CFG.channel || data.nonce !== CFG.nonce) return;

    if (data.type === 'patchHtml' && typeof data.html === 'string') {
      var scrollTop = root.scrollTop;
      var scrollLeft = root.scrollLeft;
      var tpl = document.createElement('template');
      tpl.innerHTML = data.html;
      sanitize(tpl.content);
      var scratch = document.createElement('div');
      scratch.appendChild(tpl.content);
      morph(root, scratch);
      root.scrollTop = scrollTop;
      root.scrollLeft = scrollLeft;
      if (typeof data.css === 'string') {
        var styleEl = document.querySelector('style[data-tuff-widget]');
        if (styleEl && styleEl.textContent !== data.css) styleEl.textContent = data.css;
      }
      postHeight();
      return;
    }

    if (data.type === 'theme' && data.theme && typeof data.theme === 'object') {
      var appearance = data.theme.appearance === 'dark' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', appearance);
      document.documentElement.style.colorScheme = appearance;
      var vars = data.theme.vars || {};
      var keys = Object.keys(vars);
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var val = vars[key];
        if (CSS_VAR_RE.test(key) && typeof val === 'string' && !UNSAFE_CSS_RE.test(val)) {
          document.documentElement.style.setProperty(key, val);
        }
      }
    }
  });

  var initialRoot = document.getElementById('tuff-streaming-root');
  if (initialRoot) {
    sanitize(initialRoot);
  }
  window.parent.postMessage({ channel: CFG.channel, nonce: CFG.nonce, type: 'streamShellReady' }, '*');
})();`
}

function sanitizeStreamingInitialHtml(rawHtml: string): string {
  return rawHtml
    .replace(/<(script|iframe|object|embed|style|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(script|iframe|object|embed|meta|base|link|style|form)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\b(?:href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript):[^"]*"|'\s*(?:javascript|vbscript):[^']*')/gi,
      ''
    )
}

export interface CreatedIncrementalStreamingShell {
  srcdoc: string
  morphBlobUrl: string
  nonce: string
  revoke: () => void
}

/**
 * Builds the one-time incremental streaming shell `srcdoc` mounted once on `cssComplete`,
 * enabling subsequent streaming chunks to be applied via `patchHtml` postMessages with zero flicker.
 */
export function buildIncrementalStreamingShellSrcdoc(
  state: PartialSandboxUiState,
  theme: SandboxUiThemeSnapshot,
  morphBlobUrl: string
): string {
  const title = escapeHtmlText(state.title?.trim() || 'Tuff Intelligence UI')
  const baseCss = escapeStyleClose(buildFramelessBaseStylesheet(theme, { streamingPreview: true }))
  const userCss = state.css ? escapeStyleClose(neutralizeViewportHeightCss(state.css).css) : ''
  const initialBody = sanitizeStreamingInitialHtml(state.previewHtml ?? '')

  return [
    '<!doctype html>',
    `<html lang="en" data-theme="${theme.appearance}" data-reduced-motion="${theme.reducedMotion ? 'true' : 'false'}">`,
    '<head>',
    `  <meta http-equiv="Content-Security-Policy" content="${SANDBOX_UI_INCREMENTAL_STREAMING_CSP}">`,
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${title}</title>`,
    `  <style data-tuff-base>\n${baseCss}\n  </style>`,
    `  <style data-tuff-widget>\n${userCss}\n  </style>`,
    '</head>',
    '<body>',
    `<div id="tuff-streaming-root">${initialBody}</div>`,
    `  <script src="${escapeHtmlAttr(morphBlobUrl)}"></script>`,
    '</body>',
    '</html>'
  ].join('\n')
}

export function createIncrementalStreamingShellDocument(options: {
  state: PartialSandboxUiState
  theme: SandboxUiThemeSnapshot
  nonce: string
}): CreatedIncrementalStreamingShell {
  const source = buildSandboxDomMorphScript(options.nonce)
  const morphBlobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  const srcdoc = buildIncrementalStreamingShellSrcdoc(options.state, options.theme, morphBlobUrl)
  let revoked = false
  const revoke = (): void => {
    if (revoked) return
    revoked = true
    try {
      URL.revokeObjectURL(morphBlobUrl)
    } catch (error) {
      void error
    }
  }
  return { srcdoc, morphBlobUrl, nonce: options.nonce, revoke }
}
