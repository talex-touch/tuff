import type { SandboxUiLibraryId } from './schema-version'
import { computeSha256CspHash } from './export-serializers'
import { SANDBOX_UI_ALLOWED_LIBRARIES, SANDBOX_UI_MAX_LIBRARIES_PER_CARD } from './schema-version'

export interface OfflineVizRuntimeEntry {
  id: SandboxUiLibraryId
  globalName: string
  version: string
  description: string
  /** Offline self-contained runtime JavaScript source (zero external network URLs). */
  source: string
  /** SHA-256 CSP integrity hash (`'sha256-...'`). */
  integrity: string
  byteLength: number
}

export interface OfflineVizBlobHandle {
  id: SandboxUiLibraryId
  globalName: string
  blobUrl: string
  integrity: string
  byteLength: number
}

const NETWORK_URL_RE = /\bhttps?:\/\/|wss?:\/\/|\/\/[a-z0-9.-]+\.[a-z]{2,}/i
const ALLOWED_SET = new Set<string>(SANDBOX_UI_ALLOWED_LIBRARIES)

/**
 * Built-in zero-network lightweight offline SVG/DOM visualization runtimes
 * exposed under standard globals (`echarts`, `katex`, `mermaid`, `d3`) when
 * a host does not register a full prebuilt local bundle. Hosts can override
 * any library with full local Vite-bundled source via `registerOfflineVizBundle`.
 */
const BUILTIN_OFFLINE_RUNTIMES: Record<
  SandboxUiLibraryId,
  { globalName: string; version: string; description: string; source: string }
> = {
  echarts: {
    globalName: 'echarts',
    version: 'offline-svg-1.0',
    description: 'Zero-network offline chart runtime compatible with echarts.init(el).setOption(opt).',
    source: [
      '(function(){',
      'if (window.echarts && typeof window.echarts.init === "function") return;',
      'function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return c==="&"?"&amp;":c==="<"?"&lt;":c===">"?"&gt;":"&quot;";});}',
      'function init(el){',
      '  var currentOpt=null;',
      '  var colors=["var(--chart-1,#3b82f6)","var(--chart-2,#10b981)","var(--chart-3,#f59e0b)","var(--chart-4,#ef4444)","var(--chart-5,#8b5cf6)","var(--chart-6,#06b6d4)"];',
      '  function render(){',
      '    if(!el||!currentOpt)return;',
      '    var w=Math.max(240,el.clientWidth||420),h=Math.max(160,el.clientHeight||260);',
      '    var seriesList=Array.isArray(currentOpt.series)?currentOpt.series:(currentOpt.series?[currentOpt.series]:[]);',
      '    var xData=(currentOpt.xAxis&&Array.isArray(currentOpt.xAxis.data))?currentOpt.xAxis.data:[];',
      '    var padL=40,padR=16,padT=24,padB=28,pw=w-padL-padR,ph=h-padT-padB;',
      '    var vals=[];seriesList.forEach(function(s){(Array.isArray(s.data)?s.data:[]).forEach(function(d){var v=typeof d==="number"?d:(d&&typeof d.value==="number"?d.value:0);if(isFinite(v))vals.push(v);});});',
      '    var maxV=Math.max.apply(null,vals.concat([1]));var minV=Math.min.apply(null,vals.concat([0]));if(maxV===minV)maxV=minV+1;',
      '    var parts=[\'<svg width="\'+w+\'" height="\'+h+\'" viewBox="0 0 \'+w+\' \'+h+\'" role="img" style="display:block;width:100%;height:100%;font-family:var(--font-sans,sans-serif)">\'];',
      '    parts.push(\'<line x1="\'+padL+\'" y1="\'+(padT+ph)+\'" x2="\'+(padL+pw)+\'" y2="\'+(padT+ph)+\'" stroke="var(--border,#d4d4d8)" stroke-width="1"/>\');',
      '    seriesList.forEach(function(s,si){',
      '      var data=Array.isArray(s.data)?s.data:[];var col=colors[si%colors.length];',
      '      if(s.type==="pie"){',
      '        var total=data.reduce(function(a,d){return a+(typeof d==="number"?d:(d&&Number(d.value)||0));},0)||1;',
      '        var cx=w/2,cy=h/2,r=Math.min(pw,ph)*0.4,ang=-Math.PI/2;',
      '        data.forEach(function(d,di){var v=typeof d==="number"?d:(d&&Number(d.value)||0);var next=ang+(v/total)*Math.PI*2;var x1=cx+r*Math.cos(ang),y1=cy+r*Math.sin(ang),x2=cx+r*Math.cos(next),y2=cy+r*Math.sin(next);var large=(next-ang)>Math.PI?1:0;parts.push(\'<path d="M \'+cx+\' \'+cy+\' L \'+x1+\' \'+y1+\' A \'+r+\' \'+r+\' 0 \'+large+\' 1 \'+x2+\' \'+y2+\' Z" fill="\'+colors[di%colors.length]+\'"/>\');ang=next;});',
      '      }else if(s.type==="bar"){',
      '        var n=Math.max(1,data.length);var slot=pw/n;var bw=Math.max(4,(slot*0.7)/Math.max(1,seriesList.length));',
      '        data.forEach(function(d,di){var v=typeof d==="number"?d:(d&&Number(d.value)||0);var bh=((v-minV)/(maxV-minV))*ph;var bx=padL+di*slot+slot*0.15+si*bw;var by=padT+ph-bh;parts.push(\'<rect x="\'+bx+\'" y="\'+by+\'" width="\'+bw+\'" height="\'+Math.max(1,bh)+\'" rx="2" fill="\'+col+\'"/>\');});',
      '      }else{',
      '        var pts=data.map(function(d,di){var v=typeof d==="number"?d:(d&&Number(d.value)||0);var px=padL+(data.length>1?(di/(data.length-1))*pw:pw/2);var py=padT+ph-((v-minV)/(maxV-minV))*ph;return px.toFixed(1)+","+py.toFixed(1);}).join(" ");',
      '        if(pts)parts.push(\'<polyline fill="none" stroke="\'+col+\'" stroke-width="2" points="\'+pts+\'"/>\');',
      '      }',
      '    });',
      '    xData.slice(0,12).forEach(function(lbl,i){var lx=padL+(xData.length>1?(i/(xData.length-1))*pw:pw/2);parts.push(\'<text x="\'+lx+\'" y="\'+(h-8)+\'" text-anchor="middle" font-size="11" fill="var(--muted-foreground,#71717a)">\'+esc(lbl)+\'</text>\');});',
      '    parts.push("</svg>");',
      '    el.innerHTML=parts.join("");',
      '  }',
      '  return { setOption:function(opt){currentOpt=opt;render();}, resize:function(){render();}, dispose:function(){if(el)el.innerHTML="";}, getDataURL:function(){return "";} };',
      '}',
      'window.echarts={ init:init, version:"offline-svg-1.0" };',
      '})();',
    ].join('\n'),
  },
  katex: {
    globalName: 'katex',
    version: 'offline-math-1.0',
    description: 'Zero-network offline TeX math formatter compatible with katex.render/renderToString.',
    source: [
      '(function(){',
      'if (window.katex && typeof window.katex.renderToString === "function") return;',
      'var SYMBOLS={"\\\\alpha":"α","\\\\beta":"β","\\\\gamma":"γ","\\\\delta":"δ","\\\\epsilon":"ε","\\\\theta":"θ","\\\\lambda":"λ","\\\\mu":"μ","\\\\pi":"π","\\\\sigma":"σ","\\\\omega":"ω","\\\\Sigma":"Σ","\\\\Delta":"Δ","\\\\Omega":"Ω","\\\\infty":"∞","\\\\sum":"∑","\\\\prod":"∏","\\\\int":"∫","\\\\pm":"±","\\\\times":"×","\\\\cdot":"·","\\\\leq":"≤","\\\\geq":"≥","\\\\neq":"≠","\\\\approx":"≈","\\\\to":"→","\\\\Rightarrow":"⇒","\\\\sqrt":"√"};',
      'function esc(s){return String(s).replace(/[&<>"]/g,function(c){return c==="&"?"&amp;":c==="<"?"&lt;":c===">"?"&gt;":"&quot;";});}',
      'function renderToString(tex,opts){',
      '  var s=esc(String(tex==null?"":tex));',
      '  s=s.replace(/\\\\frac\\{([^{}]+)\\}\\{([^{}]+)\\}/g,"<span style=\\"display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;font-size:0.88em\\"><span style=\\"border-bottom:1px solid currentColor;padding:0 3px\\">$1</span><span style=\\"padding:0 3px\\">$2</span></span>");',
      '  s=s.replace(/\\^\\{([^{}]+)\\}/g,"<sup>$1</sup>").replace(/\\^([A-Za-z0-9])/g,"<sup>$1</sup>");',
      '  s=s.replace(/_\\{([^{}]+)\\}/g,"<sub>$1</sub>").replace(/_([A-Za-z0-9])/g,"<sub>$1</sub>");',
      '  Object.keys(SYMBOLS).forEach(function(k){s=s.replace(new RegExp(k,"g"),SYMBOLS[k]);});',
      '  var block=opts&&opts.displayMode;',
      '  return "<span class=\\"katex\\" style=\\"font-family:var(--font-serif,Georgia,serif);"+(block?"display:block;text-align:center;margin:8px 0;":"display:inline;")+"\\">"+s+"</span>";',
      '}',
      'function render(tex,el,opts){if(el)el.innerHTML=renderToString(tex,opts);}',
      'window.katex={ render:render, renderToString:renderToString, version:"offline-math-1.0" };',
      '})();',
    ].join('\n'),
  },
  mermaid: {
    globalName: 'mermaid',
    version: 'offline-diagram-1.0',
    description: 'Zero-network offline flowchart/sequence SVG renderer compatible with mermaid.render.',
    source: [
      '(function(){',
      'if (window.mermaid && typeof window.mermaid.render === "function") return;',
      'function esc(s){return String(s).replace(/[&<>"]/g,function(c){return c==="&"?"&amp;":c==="<"?"&lt;":c===">"?"&gt;":"&quot;";});}',
      'function parseEdges(def){',
      '  var nodes=[],nodeMap={},edges=[];',
      '  function addNode(id,lbl){if(!nodeMap[id]){nodeMap[id]={id:id,label:lbl||id};nodes.push(nodeMap[id]);}else if(lbl&&lbl!==id){nodeMap[id].label=lbl;}}',
      '  String(def||"").split(/\\r?\\n/).forEach(function(line){',
      '    var m=line.trim().match(/^([A-Za-z0-9_]+)(?:\\[([^\\]]+)\\]|\\(([^)]+)\\))?\\s*(?:-->|->|---)\\s*(?:\\|([^|]+)\\|\\s*)?([A-Za-z0-9_]+)(?:\\[([^\\]]+)\\]|\\(([^)]+)\\))?/);',
      '    if(m){addNode(m[1],m[2]||m[3]||m[1]);addNode(m[5],m[6]||m[7]||m[5]);edges.push({from:m[1],to:m[5],label:m[4]||""});}',
      '  });',
      '  return {nodes:nodes,edges:edges};',
      '}',
      'function render(id,def){',
      '  var g=parseEdges(def);var bw=140,bh=40,gap=48;var w=Math.max(320,g.nodes.length*(bw+gap)+40),h=120;',
      '  var pos={};var parts=[\'<svg id="\'+esc(id)+\'" width="\'+w+\'" height="\'+h+\'" viewBox="0 0 \'+w+\' \'+h+\'" role="img" style="max-width:100%;height:auto">\'];',
      '  g.nodes.forEach(function(n,i){pos[n.id]={x:20+i*(bw+gap),y:40};});',
      '  g.edges.forEach(function(e){var a=pos[e.from],b=pos[e.to];if(!a||!b)return;parts.push(\'<line x1="\'+(a.x+bw)+\'" y1="\'+(a.y+bh/2)+\'" x2="\'+b.x+\'" y2="\'+(b.y+bh/2)+\'" stroke="var(--primary,#3b82f6)" stroke-width="1.5"/>\');});',
      '  g.nodes.forEach(function(n){var p=pos[n.id];parts.push(\'<rect x="\'+p.x+\'" y="\'+p.y+\'" width="\'+bw+\'" height="\'+bh+\'" rx="8" fill="var(--card,#ffffff)" stroke="var(--border,#d4d4d8)"/>\');parts.push(\'<text x="\'+(p.x+bw/2)+\'" y="\'+(p.y+24)+\'" text-anchor="middle" font-size="12" fill="var(--foreground,#18181b)">\'+esc(n.label)+\'</text>\');});',
      '  parts.push("</svg>");',
      '  return Promise.resolve({ svg: parts.join("") });',
      '}',
      'window.mermaid={ initialize:function(){}, render:render, version:"offline-diagram-1.0" };',
      '})();',
    ].join('\n'),
  },
  d3: {
    globalName: 'd3',
    version: 'offline-d3-1.0',
    description: 'Zero-network offline DOM selection & linear scale utilities compatible with core d3 API.',
    source: [
      '(function(){',
      'if (window.d3 && typeof window.d3.select === "function") return;',
      'function wrap(el){',
      '  var api={',
      '    node:function(){return el;},',
      '    attr:function(k,v){if(el&&v!==undefined)el.setAttribute(k,String(v));return v===undefined?(el?el.getAttribute(k):null):api;},',
      '    style:function(k,v){if(el&&v!==undefined)el.style[k]=String(v);return api;},',
      '    text:function(v){if(el&&v!==undefined)el.textContent=String(v);return v===undefined?(el?el.textContent:""):api;},',
      '    append:function(tag){var child=document.createElement(tag);if(el)el.appendChild(child);return wrap(child);}',
      '  };',
      '  return api;',
      '}',
      'function scaleLinear(){',
      '  var d=[0,1],r=[0,1];',
      '  function fn(x){var span=(d[1]-d[0])||1;return r[0]+((Number(x)-d[0])/span)*(r[1]-r[0]);}',
      '  fn.domain=function(next){if(!next)return d.slice();d=next.slice();return fn;};',
      '  fn.range=function(next){if(!next)return r.slice();r=next.slice();return fn;};',
      '  return fn;',
      '}',
      'window.d3={ select:function(s){return wrap(typeof s==="string"?document.querySelector(s):s);}, scaleLinear:scaleLinear, min:function(a){return Math.min.apply(null,a);}, max:function(a){return Math.max.apply(null,a);}, version:"offline-d3-1.0" };',
      '})();',
    ].join('\n'),
  },
}

const customBundles = new Map<SandboxUiLibraryId, { source: string; version: string }>()
const activeBlobUrls = new Set<string>()

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength
  }
  return value.length
}

/**
 * Registers a local pre-bundled offline visualization library source.
 * Strictly rejects any bundle containing external network URLs.
 */
export function registerOfflineVizBundle(
  id: SandboxUiLibraryId,
  source: string,
  version = 'host-bundle',
): OfflineVizRuntimeEntry {
  if (!ALLOWED_SET.has(id)) {
    throw new Error(`Unsupported offline visualization library: ${id}`)
  }
  if (!source || source.trim().length === 0) {
    throw new Error(`Offline visualization bundle for "${id}" must be non-empty.`)
  }
  if (NETWORK_URL_RE.test(source)) {
    throw new Error(`Offline visualization bundle for "${id}" must not reference external network URLs.`)
  }
  customBundles.set(id, { source, version })
  return getOfflineVizRuntime(id)
}

/** Clears custom host bundle overrides (primarily for testing and cleanup). */
export function resetOfflineVizBundles(): void {
  customBundles.clear()
}

export function getOfflineVizRuntime(id: SandboxUiLibraryId): OfflineVizRuntimeEntry {
  const base = BUILTIN_OFFLINE_RUNTIMES[id]
  const override = customBundles.get(id)
  const source = override?.source ?? base.source
  return {
    id,
    globalName: base.globalName,
    version: override?.version ?? base.version,
    description: base.description,
    source,
    integrity: computeSha256CspHash(source),
    byteLength: utf8ByteLength(source),
  }
}

export function listOfflineVizRuntimes(): OfflineVizRuntimeEntry[] {
  return SANDBOX_UI_ALLOWED_LIBRARIES.map(id => getOfflineVizRuntime(id))
}

/**
 * Resolves allowlisted offline visualization libraries for a sandbox card.
 * Rejects unknown libraries or exceeding `SANDBOX_UI_MAX_LIBRARIES_PER_CARD`.
 */
export function resolveOfflineVizRuntimes(
  libraries: readonly string[] | undefined,
): { ok: true; entries: OfflineVizRuntimeEntry[] } | { ok: false; error: string } {
  if (!libraries || libraries.length === 0) {
    return { ok: true, entries: [] }
  }
  const unique: SandboxUiLibraryId[] = []
  for (const rawId of libraries) {
    const normalized = String(rawId).trim().toLowerCase()
    if (!ALLOWED_SET.has(normalized)) {
      return {
        ok: false,
        error: `Library "${rawId}" is not allowlisted. Allowed: ${SANDBOX_UI_ALLOWED_LIBRARIES.join(', ')}.`,
      }
    }
    if (!unique.includes(normalized as SandboxUiLibraryId)) {
      unique.push(normalized as SandboxUiLibraryId)
    }
  }
  if (unique.length > SANDBOX_UI_MAX_LIBRARIES_PER_CARD) {
    return {
      ok: false,
      error: `At most ${SANDBOX_UI_MAX_LIBRARIES_PER_CARD} libraries are allowed per sandbox card.`,
    }
  }
  return {
    ok: true,
    entries: unique.map(id => getOfflineVizRuntime(id)),
  }
}

/**
 * Allocates host-owned `blob:` script URLs for requested offline visualization libraries.
 * Every allocated URL is tracked and must be released with `revokeOfflineVizBlobUrls`.
 */
export function createOfflineVizBlobUrls(
  libraries: readonly string[] | undefined,
): { ok: true; handles: OfflineVizBlobHandle[] } | { ok: false; error: string } {
  const resolved = resolveOfflineVizRuntimes(libraries)
  if (!resolved.ok) {
    return resolved
  }
  const handles: OfflineVizBlobHandle[] = []
  for (const entry of resolved.entries) {
    const blob = new Blob([entry.source], { type: 'text/javascript;charset=utf-8' })
    const blobUrl = URL.createObjectURL(blob)
    activeBlobUrls.add(blobUrl)
    handles.push({
      id: entry.id,
      globalName: entry.globalName,
      blobUrl,
      integrity: entry.integrity,
      byteLength: entry.byteLength,
    })
  }
  return { ok: true, handles }
}

export function revokeOfflineVizBlobUrls(handles: readonly (OfflineVizBlobHandle | string)[]): void {
  for (const item of handles) {
    const url = typeof item === 'string' ? item : item.blobUrl
    if (!url) continue
    try {
      URL.revokeObjectURL(url)
    }
    catch (error) {
      void error
    }
    activeBlobUrls.delete(url)
  }
}

export function getActiveOfflineVizBlobCount(): number {
  return activeBlobUrls.size
}
