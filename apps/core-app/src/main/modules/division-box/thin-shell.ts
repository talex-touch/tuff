import type { DivisionBoxConfig } from '@talex-touch/utils'
import fs from 'node:fs'
import path from 'node:path'
import { RAW_MAIN_PROCESS_CHANNEL } from '../../../shared/ipc/raw-channel'
import { resolveDivisionBoxHeaderHeight } from './layout'

export type DivisionBoxShellMode = 'thin-header' | 'corebox-shell'

export interface ThinDivisionBoxShellOptions {
  readonly sessionId?: string
  readonly title?: string
  readonly headerHeight: number
  readonly isDark?: boolean
  readonly alwaysOnTop?: boolean
  readonly platform?: NodeJS.Platform
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Returns true when a DivisionBox detaches a declarative plugin (`tuff://detached`) that renders
 * directly inside the CoreBox shell in a single renderer process (zero child WebContentsView).
 */
export function isSingleProcessDeclarativeConfig(config: Pick<DivisionBoxConfig, 'url'>): boolean {
  return typeof config.url === 'string' && config.url.startsWith('tuff://detached')
}

/**
 * Selects the leanest host shell capable of rendering the session:
 * - `'corebox-shell'`: single-process declarative detach (`tuff://detached`), or sessions that
 *   explicitly require CoreBox input/results/custom header action bars.
 * - `'thin-header'`: zero-framework <4 KB HTML titlebar shell for standard plugin WebContentsView
 *   sessions, avoiding booting a second full Vue SPA just to draw the window header bar.
 */
export function resolveDivisionBoxShellMode(
  config: Pick<DivisionBoxConfig, 'url' | 'ui' | 'header'>
): DivisionBoxShellMode {
  if (isSingleProcessDeclarativeConfig(config)) {
    return 'corebox-shell'
  }
  if (config.ui?.showInput === true || config.ui?.showResults === true) {
    return 'corebox-shell'
  }
  if (Array.isArray(config.header?.actions) && config.header.actions.length > 0) {
    return 'corebox-shell'
  }
  return 'thin-header'
}

/**
 * Prefers the lean multi-entry `corebox.html` bundle when present alongside `index.html`, falling
 * back cleanly to the provided CoreBox renderer path.
 */
export function resolveLeanCoreBoxRendererPath(fallbackPath: string): string {
  const candidate = path.join(path.dirname(fallbackPath), 'corebox.html')
  try {
    if (fs.existsSync(candidate)) {
      return candidate
    }
  } catch {
    // Fall back to default renderer entry if stat fails.
  }
  return fallbackPath
}

export function buildThinDivisionBoxShellHtml(options: ThinDivisionBoxShellOptions): string {
  const headerHeight = Math.max(0, Math.round(options.headerHeight))
  const isDark = options.isDark === true
  const theme = isDark ? 'dark' : 'light'

  if (headerHeight <= 0) {
    return `<!doctype html><html lang="en" class="${theme}" data-theme="${theme}"><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden}</style></head><body></body></html>`
  }

  const safeTitle = escapeHtml((options.title || 'Tuff Division').slice(0, 120))
  const safeSessionId = escapeHtml((options.sessionId || '').slice(0, 128))
  const isMac = (options.platform ?? process.platform) === 'darwin'
  const leftInset = isMac ? 78 : 14
  const pinnedAttr = options.alwaysOnTop ? 'true' : 'false'

  return `<!doctype html>
<html lang="en" class="${theme}" data-theme="${theme}">
<head>
<meta charset="utf-8">
<title>${safeTitle}</title>
<style>
:root{--bg:rgba(248,249,252,.74);--rim:rgba(255,255,255,.5);--fg:#111827;--muted:#6b7280;--border:rgba(15,23,42,.08);--hover:rgba(15,23,42,.07);--pin:#2563eb}
html.dark{--bg:rgba(20,20,20,.76);--rim:rgba(255,255,255,.1);--fg:#f4f4f5;--muted:#a1a1aa;--border:rgba(255,255,255,.09);--hover:rgba(255,255,255,.1);--pin:#60a5fa}
*{box-sizing:border-box;user-select:none}
html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--fg)}
.hdr{height:${headerHeight}px;display:flex;align-items:center;justify-content:space-between;padding:0 12px 0 ${leftInset}px;background:var(--bg);border-bottom:1px solid var(--border);box-shadow:inset 0 1px 0 var(--rim);-webkit-app-region:drag;backdrop-filter:blur(18px) saturate(150%);-webkit-backdrop-filter:blur(18px) saturate(150%)}
.ttl{font-size:13px;font-weight:600;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.act{display:flex;align-items:center;gap:6px;-webkit-app-region:no-drag;flex-shrink:0}
button{width:26px;height:26px;border:none;border-radius:7px;background:transparent;color:var(--muted);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:13px;line-height:1;padding:0;transition:background .12s,color .12s}
button:hover{background:var(--hover);color:var(--fg)}
button[data-pinned="true"]{color:var(--pin)}
</style>
</head>
<body>
<header class="hdr" data-session="${safeSessionId}">
  <span class="ttl" id="tuff-div-title">${safeTitle}</span>
  <div class="act">
    <button id="tuff-div-pin" type="button" title="Toggle Always On Top" data-pinned="${pinnedAttr}" aria-label="Pin">&#128204;</button>
    <button id="tuff-div-close" type="button" title="Close" aria-label="Close">&#10005;</button>
  </div>
</header>
<script>
(()=>{const t=document.getElementById('tuff-div-title'),p=document.getElementById('tuff-div-pin'),c=document.getElementById('tuff-div-close'),h=document.querySelector('.hdr');let sid=h?h.getAttribute('data-session')||'':'',seq=0;window.__tuffDivisionThinShell={update(v){if(!v||typeof v!=='object')return;if(typeof v.sessionId==='string'){sid=v.sessionId;if(h)h.setAttribute('data-session',sid)}if(typeof v.title==='string'&&t){t.textContent=v.title;document.title=v.title}if(typeof v.isDark==='boolean'){document.documentElement.classList.toggle('dark',v.isDark);document.documentElement.dataset.theme=v.isDark?'dark':'light'}if(typeof v.pinned==='boolean'&&p)p.setAttribute('data-pinned',v.pinned?'true':'false')}};if(c)c.addEventListener('click',()=>window.close());if(p)p.addEventListener('click',()=>{const ipc=window.electron&&window.electron.ipcRenderer;if(!ipc||typeof ipc.send!=='function'||typeof ipc.on!=='function'||!sid)return;const ch='${RAW_MAIN_PROCESS_CHANNEL}',now=Date.now(),id=now+'#division-box:window:toggle-pin@'+(++seq),timeout=5000;let done=false,off=null,tm=null;const clean=()=>{if(done)return;done=true;if(tm){clearTimeout(tm);tm=null}if(typeof off==='function'){try{off()}catch{}off=null}if(typeof ipc.removeListener==='function'){try{ipc.removeListener(ch,onMsg)}catch{}}};const onMsg=(_e,m)=>{if(!m||!m.header||m.header.status!=='reply'||!m.sync||m.sync.id!==id)return;clean();if(m.code!==200)return;const d=m.data&&typeof m.data==='object'?m.data:null,r=d&&d.data&&typeof d.data==='object'?d.data:d;if(r&&typeof r.isPinned==='boolean')p.setAttribute('data-pinned',r.isPinned?'true':'false')};off=ipc.on(ch,onMsg);tm=setTimeout(clean,timeout);try{ipc.send(ch,{code:200,data:{sessionId:sid},sync:{id,timeStamp:now,timeout},name:'division-box:window:toggle-pin',header:{status:'request',type:'main'}})}catch{clean()}})})();
</script>
</body>
</html>`
}

export function buildThinDivisionBoxShellUrl(options: ThinDivisionBoxShellOptions): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(buildThinDivisionBoxShellHtml(options))}`
}

export function buildThinShellOptionsFromConfig(options: {
  sessionId?: string
  config?: DivisionBoxConfig
  isDark?: boolean
  headerHeight?: number
}): ThinDivisionBoxShellOptions {
  const headerHeight =
    options.headerHeight ?? (options.config ? resolveDivisionBoxHeaderHeight(options.config) : 64)
  return {
    sessionId: options.sessionId,
    title: options.config?.header?.title || options.config?.title || 'Tuff Division',
    headerHeight,
    isDark: options.isDark === true,
    alwaysOnTop: Boolean(options.config?.alwaysOnTop)
  }
}
