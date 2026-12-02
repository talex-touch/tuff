import {
  getDevicePresetById,
  isResponsivePreset,
  resolveDeviceDimensions
} from '../preview/tds-devices'
import type {
  TdsCanvasAskElementPayload,
  TdsCanvasFrame,
  TdsCanvasRect,
  TdsCanvasSelectedElement
} from './types'

export const TDS_CANVAS_INSPECT_CHANNEL = 'tds-canvas-element-inspect:v1'
export const MAX_INSPECT_SELECTOR_LENGTH = 256
export const MAX_INSPECT_TAG_LENGTH = 64
export const MAX_INSPECT_TEXT_SNIPPET_LENGTH = 160
export const MAX_INSPECT_RECT_COORD = 100_000

const SAFE_TAG_NAME_RE = /^[a-z][a-z0-9:_-]{0,63}$/i
const CLEAN_CLASS_RE = /^[a-zA-Z_-][a-zA-Z0-9_-]{0,63}$/
const NOISY_CLASS_RE = /^(?:data-v-|tds-inspect-|css-[a-z0-9]{4,}|_[a-z0-9]{6,}|sc-[a-zA-Z0-9]{4,})/

export type TdsCanvasInspectMessageType = 'hover' | 'select' | 'leave' | 'escape' | 'rect-update'

export interface TdsCanvasInspectElementMessage {
  channel: typeof TDS_CANVAS_INSPECT_CHANNEL
  type: 'hover' | 'select' | 'rect-update'
  artboardId: string
  token: string
  element: TdsCanvasSelectedElement
}

export interface TdsCanvasInspectSignalMessage {
  channel: typeof TDS_CANVAS_INSPECT_CHANNEL
  type: 'leave' | 'escape'
  artboardId: string
  token: string
}

export type TdsCanvasInspectBridgeMessage =
  | TdsCanvasInspectElementMessage
  | TdsCanvasInspectSignalMessage

export interface TdsCanvasInspectHostCommand {
  channel: typeof TDS_CANVAS_INSPECT_CHANNEL
  type: 'clear-selection' | 'set-enabled'
  artboardId: string
  token: string
  enabled?: boolean
}

export interface ValidateInspectMessageContext {
  expectedTokensByArtboardId: ReadonlyMap<string, string>
  iframeWindowsByArtboardId: ReadonlyMap<string, Window | null>
}

/**
 * Generates a per-artboard unguessable nonce token used to authenticate postMessage
 * events emitted by the sandboxed inspect bridge. Fails closed when Web Crypto is unavailable.
 */
export function createInspectNonce(): string {
  if (
    typeof globalThis.crypto === 'undefined' ||
    typeof globalThis.crypto.getRandomValues !== 'function'
  ) {
    throw new Error('Secure Web Crypto API is required for canvas inspection nonce generation')
  }
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripControlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    out += code <= 0x1f || code === 0x7f ? ' ' : value[i]!
  }
  return out
}

function roundCoord(value: number): number {
  return Math.round(value * 10) / 10
}

export function escapeCssIdent(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    const ch = value[i]!
    if (code === 0) {
      out += '\ufffd'
    } else if (
      (code >= 0x0001 && code <= 0x001f) ||
      code === 0x007f ||
      (i === 0 && code >= 0x0030 && code <= 0x0039) ||
      (i === 1 && code >= 0x0030 && code <= 0x0039 && value.charCodeAt(0) === 0x002d)
    ) {
      out += `\\${code.toString(16)} `
    } else if (
      code >= 0x0080 ||
      code === 0x002d ||
      code === 0x005f ||
      (code >= 0x0030 && code <= 0x0039) ||
      (code >= 0x0041 && code <= 0x005a) ||
      (code >= 0x0061 && code <= 0x007a)
    ) {
      out += ch
    } else {
      out += `\\${ch}`
    }
  }
  return out
}

function escapeCssAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function isUniqueSelectorForElement(
  doc: Document | null,
  selector: string,
  target: Element
): boolean {
  if (!doc || !selector || selector.length > MAX_INSPECT_SELECTOR_LENGTH) return false
  try {
    const matches = doc.querySelectorAll(selector)
    return matches.length === 1 && matches[0] === target
  } catch {
    return false
  }
}

function buildAncestorPathSelector(element: Element, includeClasses: boolean): string {
  const doc = element.ownerDocument
  const attached = Boolean(doc && doc.contains(element))
  const segments: string[] = []
  let current: Element | null = element

  while (current && segments.length < 32) {
    const currentTag = current.tagName.toLowerCase()
    if (currentTag === 'html') break

    if (current !== element) {
      const ancId = current.getAttribute('id')?.trim() ?? ''
      if (ancId && ancId.length <= 80) {
        const ancSel = `#${escapeCssIdent(ancId)}`
        if (isUniqueSelectorForElement(doc, ancSel, current)) {
          const candidate = [ancSel, ...segments].join(' > ')
          if (
            candidate.length <= MAX_INSPECT_SELECTOR_LENGTH &&
            (!attached || isUniqueSelectorForElement(doc, candidate, element))
          ) {
            return candidate
          }
        }
      }
    }

    let segment = currentTag
    if (includeClasses) {
      const classList =
        typeof current.className === 'string'
          ? current.className
          : (current.getAttribute('class') ?? '')
      const classes = classList
        .split(/\s+/)
        .map((c) => c.trim())
        .filter((c) => c.length > 0 && CLEAN_CLASS_RE.test(c) && !NOISY_CLASS_RE.test(c))
        .slice(0, 2)
      if (classes.length > 0) {
        segment += classes.map((c) => `.${escapeCssIdent(c)}`).join('')
      }
    }

    const parent: Element | null = current.parentElement
    if (parent) {
      const sameTagSiblings = Array.from(parent.children).filter(
        (child) => child.tagName.toLowerCase() === currentTag
      )
      if (sameTagSiblings.length > 1) {
        const index = sameTagSiblings.indexOf(current) + 1
        if (index > 0) {
          segment += `:nth-of-type(${index})`
        }
      }
    }

    segments.unshift(segment)
    const candidate = segments.join(' > ')
    if (candidate.length > MAX_INSPECT_SELECTOR_LENGTH) {
      return ''
    }
    if (attached && segments.length >= 4 && isUniqueSelectorForElement(doc, candidate, element)) {
      return candidate
    }
    if (currentTag === 'body' || currentTag === 'svg') break
    current = parent
  }

  const joined = segments.join(' > ')
  if (!attached) {
    return joined && joined.length <= MAX_INSPECT_SELECTOR_LENGTH ? joined : ''
  }
  return isUniqueSelectorForElement(doc, joined, element) ? joined : ''
}

/**
 * Computes a concise, deterministic CSS selector uniquely identifying an HTML or SVG element.
 * Returns `''` if no unique selector fits within `MAX_INSPECT_SELECTOR_LENGTH`.
 */
export function computeElementSelector(element: Element): string {
  const doc = element.ownerDocument
  const tag = element.tagName.toLowerCase()

  const rawId = element.getAttribute('id')?.trim() ?? ''
  if (rawId && rawId.length <= 80) {
    const idSel = `#${escapeCssIdent(rawId)}`
    if (isUniqueSelectorForElement(doc, idSel, element)) {
      return idSel
    }
  }

  for (const attr of ['data-testid', 'data-tds', 'data-component', 'name'] as const) {
    const attrVal = element.getAttribute(attr)?.trim() ?? ''
    if (attrVal && attrVal.length <= 80 && !/[\r\n]/.test(attrVal)) {
      const attrSel = `${tag}[${attr}="${escapeCssAttrValue(attrVal)}"]`
      if (isUniqueSelectorForElement(doc, attrSel, element)) {
        return attrSel
      }
    }
  }

  const withClasses = buildAncestorPathSelector(element, true)
  if (withClasses) return withClasses

  return buildAncestorPathSelector(element, false)
}

/**
 * Extracts a concise, safe visible text snippet for element inspection previews.
 * Never reads password input values.
 */
export function extractElementTextSnippet(
  element: Element,
  maxLength = MAX_INSPECT_TEXT_SNIPPET_LENGTH
): string {
  const tag = element.tagName.toLowerCase()
  const rawParts: string[] = []

  if (tag === 'input') {
    const inputType = (element.getAttribute('type') ?? 'text').toLowerCase()
    if (inputType === 'button' || inputType === 'submit' || inputType === 'reset') {
      const val = element.getAttribute('value') ?? ''
      if (val) rawParts.push(val)
    }
    const label =
      element.getAttribute('aria-label') ||
      element.getAttribute('placeholder') ||
      element.getAttribute('title') ||
      ''
    if (label) rawParts.push(label)
  } else {
    const text = element.textContent ?? ''
    if (text.trim()) {
      rawParts.push(text)
    } else {
      const fallback =
        element.getAttribute('aria-label') ||
        element.getAttribute('alt') ||
        element.getAttribute('title') ||
        ''
      if (fallback) rawParts.push(fallback)
    }
  }

  const collapsed = stripControlChars(rawParts.join(' ')).replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  if (collapsed.length <= maxLength) return collapsed
  return `${collapsed.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
}

export function sanitizeElementRect(raw: unknown): TdsCanvasRect | null {
  if (!isPlainRecord(raw)) return null
  const { x, y, width, height } = raw
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 0 ||
    height < 0
  ) {
    return null
  }
  const clampPos = (n: number): number =>
    roundCoord(Math.max(-MAX_INSPECT_RECT_COORD, Math.min(MAX_INSPECT_RECT_COORD, n)))
  const clampSize = (n: number): number =>
    roundCoord(Math.max(0, Math.min(MAX_INSPECT_RECT_COORD, n)))
  return {
    x: clampPos(x),
    y: clampPos(y),
    width: clampSize(width),
    height: clampSize(height)
  }
}

export function describeInspectElement(
  element: Element,
  artboardId: string
): TdsCanvasSelectedElement {
  const rect = element.getBoundingClientRect()
  const sanitizedRect = sanitizeElementRect({
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height
  }) ?? { x: 0, y: 0, width: 0, height: 0 }

  return {
    artboardId,
    selector: computeElementSelector(element),
    tagName: element.tagName.toLowerCase(),
    textSnippet: extractElementTextSnippet(element),
    rect: sanitizedRect
  }
}

/**
 * Strictly validates an incoming `window` `message` event from an artboard iframe.
 * Enforces:
 * 1. Exact channel identifier match.
 * 2. Per-artboard cryptographic nonce match.
 * 3. Strict `event.source === iframe.contentWindow` reference identity check.
 * 4. Full schema & bounds sanitization of tagName, selector, textSnippet, and rect.
 */
export function validateInspectBridgeMessage(
  event: Pick<MessageEvent, 'data' | 'source'>,
  context: ValidateInspectMessageContext
): TdsCanvasInspectBridgeMessage | null {
  const data = event.data
  if (!isPlainRecord(data)) return null
  if (data.channel !== TDS_CANVAS_INSPECT_CHANNEL) return null

  const artboardId = typeof data.artboardId === 'string' ? data.artboardId.trim() : ''
  const token = typeof data.token === 'string' ? data.token : ''
  if (!artboardId || !token) return null

  const expectedToken = context.expectedTokensByArtboardId.get(artboardId)
  if (!expectedToken || token !== expectedToken) return null

  const expectedSource = context.iframeWindowsByArtboardId.get(artboardId)
  if (!expectedSource || event.source !== expectedSource) return null

  const type = data.type
  if (type === 'leave' || type === 'escape') {
    return {
      channel: TDS_CANVAS_INSPECT_CHANNEL,
      type,
      artboardId,
      token
    }
  }

  if (type !== 'hover' && type !== 'select' && type !== 'rect-update') {
    return null
  }

  const rawElement = data.element
  if (!isPlainRecord(rawElement)) return null

  const rawTag = typeof rawElement.tagName === 'string' ? rawElement.tagName.trim() : ''
  if (!rawTag || rawTag.length > MAX_INSPECT_TAG_LENGTH || !SAFE_TAG_NAME_RE.test(rawTag)) {
    return null
  }

  const rawSelector =
    typeof rawElement.selector === 'string' ? stripControlChars(rawElement.selector).trim() : ''
  if (!rawSelector) return null
  const selector = rawSelector.slice(0, MAX_INSPECT_SELECTOR_LENGTH)

  const rawSnippet =
    typeof rawElement.textSnippet === 'string'
      ? stripControlChars(rawElement.textSnippet).replace(/\s+/g, ' ').trim()
      : ''
  const textSnippet = rawSnippet.slice(0, MAX_INSPECT_TEXT_SNIPPET_LENGTH)

  const rect = sanitizeElementRect(rawElement.rect)
  if (!rect) return null

  return {
    channel: TDS_CANVAS_INSPECT_CHANNEL,
    type,
    artboardId,
    token,
    element: {
      artboardId,
      selector,
      tagName: rawTag.toLowerCase(),
      textSnippet,
      rect
    }
  }
}

/**
 * Builds the host-owned inspect bridge script injected into the inner artboard `srcdoc`
 * (HTML or SVG) when inspect mode is active. Uses strictly `JSON.stringify` for embedded
 * parameters so artboard ids/tokens can never escape JS string literals.
 */
export function buildInspectBridgeInnerScript(artboardId: string, token: string): string {
  const safeChannel = JSON.stringify(TDS_CANVAS_INSPECT_CHANNEL)
  const safeArtboardId = JSON.stringify(artboardId)
  const safeToken = JSON.stringify(token)
  const safeMaxSel = MAX_INSPECT_SELECTOR_LENGTH
  const safeMaxSnippet = MAX_INSPECT_TEXT_SNIPPET_LENGTH

  return `(function(){
if(window.__tdsInspectBridgeMounted){return;}
window.__tdsInspectBridgeMounted=true;
var CH=${safeChannel};
var AID=${safeArtboardId};
var TOK=${safeToken};
var MAX_SEL=${safeMaxSel};
var MAX_TXT=${safeMaxSnippet};
var enabled=true;
var selectedEl=null;
var pendingHover=null;
var hoverRaf=0;
var rectRaf=0;
var CLEAN_CLS=/^[a-zA-Z_-][a-zA-Z0-9_-]{0,63}$/;
var NOISY_CLS=/^(?:data-v-|tds-inspect-|css-[a-z0-9]{4,}|_[a-z0-9]{6,}|sc-[a-zA-Z0-9]{4,})/;

function escIdent(v){
  var out='';
  for(var i=0;i<v.length;i++){
    var c=v.charCodeAt(i),ch=v.charAt(i);
    if(c===0){out+='\\ufffd';}
    else if((c>=1&&c<=31)||c===127||(i===0&&c>=48&&c<=57)||(i===1&&c>=48&&c<=57&&v.charCodeAt(0)===45)){out+='\\\\'+c.toString(16)+' ';}
    else if(c>=128||c===45||c===95||(c>=48&&c<=57)||(c>=65&&c<=90)||(c>=97&&c<=122)){out+=ch;}
    else{out+='\\\\'+ch;}
  }
  return out;
}
function escAttr(v){return v.replace(/\\\\/g,'\\\\\\\\').replace(/"/g,'\\\\"');}
function isUnique(s,target){if(!s||s.length>MAX_SEL){return false;}try{var m=document.querySelectorAll(s);return m.length===1&&(!target||m[0]===target);}catch(_){return false;}}
function buildPath(el,withCls){
  var segs=[],cur=el;
  while(cur&&segs.length<32){
    var ct=(cur.tagName||'').toLowerCase();
    if(!ct||ct==='html'){break;}
    if(cur!==el){
      var aid=(cur.getAttribute&&cur.getAttribute('id')||'').trim();
      if(aid&&aid.length<=80){
        var anc='#'+escIdent(aid);
        if(isUnique(anc,cur)){
          var cand=[anc].concat(segs).join(' > ');
          if(isUnique(cand,el)){return cand;}
        }
      }
    }
    var seg=ct;
    if(withCls){
      var rawCls=typeof cur.className==='string'?cur.className:(cur.getAttribute&&cur.getAttribute('class')||'');
      var clsParts=rawCls?rawCls.split(/\\s+/):[];
      var kept=[];
      for(var j=0;j<clsParts.length&&kept.length<2;j++){
        var cn=clsParts[j].trim();
        if(cn&&CLEAN_CLS.test(cn)&&!NOISY_CLS.test(cn)){kept.push('.'+escIdent(cn));}
      }
      seg+=kept.join('');
    }
    var p=cur.parentElement;
    if(p){
      var sibs=p.children,same=0,idx=0;
      for(var k=0;k<sibs.length;k++){
        if((sibs[k].tagName||'').toLowerCase()===ct){
          same++;
          if(sibs[k]===cur){idx=same;}
        }
      }
      if(same>1&&idx>0){seg+=':nth-of-type('+idx+')';}
    }
    segs.unshift(seg);
    var joined=segs.join(' > ');
    if(joined.length>MAX_SEL){return '';}
    if(segs.length>=4&&isUnique(joined,el)){return joined;}
    if(ct==='body'||ct==='svg'){break;}
    cur=p;
  }
  var finalSel=segs.join(' > ');
  return isUnique(finalSel,el)?finalSel:'';
}
function computeSel(el){
  var tag=(el.tagName||'div').toLowerCase();
  var rawId=(el.getAttribute&&el.getAttribute('id')||'').trim();
  if(rawId&&rawId.length<=80){
    var idSel='#'+escIdent(rawId);
    if(isUnique(idSel,el)){return idSel;}
  }
  var attrs=['data-testid','data-tds','data-component','name'];
  for(var a=0;a<attrs.length;a++){
    var av=(el.getAttribute&&el.getAttribute(attrs[a])||'').trim();
    if(av&&av.length<=80&&!/[\\r\\n]/.test(av)){
      var as=tag+'['+attrs[a]+'="'+escAttr(av)+'"]';
      if(isUnique(as,el)){return as;}
    }
  }
  return buildPath(el,true)||buildPath(el,false);
}
function snippet(el){
  var tag=(el.tagName||'').toLowerCase();
  var raw='';
  if(tag==='input'){
    var it=((el.getAttribute&&el.getAttribute('type'))||'text').toLowerCase();
    if(it==='button'||it==='submit'||it==='reset'){raw=(el.getAttribute('value')||'')+' ';}
    raw+=(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.getAttribute('title')||'');
  }else{
    raw=(el.textContent||'').trim()?el.textContent:(el.getAttribute&&(el.getAttribute('aria-label')||el.getAttribute('alt')||el.getAttribute('title'))||'');
  }
  raw=String(raw||'').replace(/[\\u0000-\\u001f\\u007f]+/g,' ').replace(/\\s+/g,' ').trim();
  if(raw.length>MAX_TXT){raw=raw.slice(0,MAX_TXT-1).trim()+'\\u2026';}
  return raw;
}
function round1(n){return Math.round(n*10)/10;}
function describe(el){
  var r=el.getBoundingClientRect();
  return {
    artboardId:AID,
    selector:computeSel(el),
    tagName:(el.tagName||'div').toLowerCase(),
    textSnippet:snippet(el),
    rect:{x:round1(r.left),y:round1(r.top),width:round1(r.width),height:round1(r.height)}
  };
}
function send(type,el){
  try{
    var msg={channel:CH,type:type,artboardId:AID,token:TOK};
    if(el){msg.element=describe(el);}
    window.parent.postMessage(msg,'*');
  }catch(_){}
}
function resolveTarget(t){
  if(!t){return null;}
  if(t.nodeType===1){return t;}
  return t.parentElement||null;
}
function setCursor(active){
  try{
    if(document.documentElement){document.documentElement.style.cursor=active?'crosshair':'';}
  }catch(_){}
}
setCursor(true);
document.addEventListener('mousemove',function(e){
  if(!enabled){return;}
  var t=resolveTarget(e.target);
  if(!t){return;}
  pendingHover=t;
  if(!hoverRaf){
    hoverRaf=requestAnimationFrame(function(){
      hoverRaf=0;
      if(enabled&&pendingHover){send('hover',pendingHover);}
    });
  }
},true);
document.addEventListener('mouseleave',function(){
  if(!enabled){return;}
  pendingHover=null;
  send('leave');
},true);
document.addEventListener('click',function(e){
  if(!enabled){return;}
  var t=resolveTarget(e.target);
  if(!t){return;}
  e.preventDefault();
  e.stopPropagation();
  if(e.stopImmediatePropagation){e.stopImmediatePropagation();}
  selectedEl=t;
  send('select',t);
},true);
document.addEventListener('keydown',function(e){
  if(!enabled){return;}
  if(e.key==='Escape'){
    e.preventDefault();
    selectedEl=null;
    send('escape');
  }
},true);
function scheduleRectSync(){
  if(!enabled||!selectedEl||!selectedEl.isConnected){return;}
  if(!rectRaf){
    rectRaf=requestAnimationFrame(function(){
      rectRaf=0;
      if(enabled&&selectedEl&&selectedEl.isConnected){send('rect-update',selectedEl);}
    });
  }
}
window.addEventListener('scroll',scheduleRectSync,true);
window.addEventListener('resize',scheduleRectSync,true);
window.addEventListener('message',function(e){
  if(e.source!==window.parent){return;}
  var d=e.data;
  if(!d||typeof d!=='object'||d.channel!==CH||d.token!==TOK||d.artboardId!==AID){return;}
  if(d.type==='clear-selection'){selectedEl=null;}
  else if(d.type==='set-enabled'){
    enabled=Boolean(d.enabled);
    setCursor(enabled);
    if(!enabled){pendingHover=null;}
  }
});
})();`.replace(/<\/script/gi, '<\\/script')
}

/**
 * Builds the minimal outer-iframe relay script that authenticates inner<->host postMessages
 * so the host renderer can strictly enforce `event.source === outerIframe.contentWindow`.
 */
export function buildInspectBridgeOuterRelayScript(artboardId: string, token: string): string {
  const safeChannel = JSON.stringify(TDS_CANVAS_INSPECT_CHANNEL)
  const safeArtboardId = JSON.stringify(artboardId)
  const safeToken = JSON.stringify(token)

  return `(function(){
var CH=${safeChannel};
var AID=${safeArtboardId};
var TOK=${safeToken};
window.addEventListener('message',function(e){
  var d=e.data;
  if(!d||typeof d!=='object'||d.channel!==CH||d.token!==TOK||d.artboardId!==AID){return;}
  var inner=document.querySelector('iframe');
  if(!inner||!inner.contentWindow){return;}
  if(e.source===inner.contentWindow){
    window.parent.postMessage(d,'*');
  }else if(e.source===window.parent){
    inner.contentWindow.postMessage(d,'*');
  }
});
})();`.replace(/<\/script/gi, '<\\/script')
}

/**
 * Formats a single element click-to-ask payload into a crisp, high-signal AI prompt.
 */
export function formatElementAskPrompt(
  payload: TdsCanvasAskElementPayload,
  frame?: Pick<TdsCanvasFrame, 'title' | 'deviceId' | 'orientation' | 'width' | 'height'>
): string {
  const cleanPrompt = payload.prompt.trim()
  if (!cleanPrompt) return ''

  let header = `[Element Edit — ${payload.artboardId}]`
  if (frame) {
    const preset = getDevicePresetById(frame.deviceId)
    const dims = isResponsivePreset(preset)
      ? { width: frame.width ?? 1024, height: frame.height ?? 720 }
      : resolveDeviceDimensions(preset, frame.orientation ?? 'portrait')
    const deviceLabel = isResponsivePreset(preset) ? 'Responsive' : preset.name
    header = `[Element Edit — ${frame.title} (${deviceLabel} ${dims.width}×${dims.height})]`
  }

  const x = Math.round(payload.rect.x)
  const y = Math.round(payload.rect.y)
  const w = Math.round(payload.rect.width)
  const h = Math.round(payload.rect.height)

  const lines = [
    header,
    `Target: <${payload.tagName}> (\`${payload.selector}\`)`,
    `Bounds: (${x}px, ${y}px, ${w}×${h}px)`
  ]

  if (payload.textSnippet.trim()) {
    lines.push(`Text: "${payload.textSnippet.trim()}"`)
  }

  lines.push('', 'Instruction:', cleanPrompt)
  return lines.join('\n')
}
