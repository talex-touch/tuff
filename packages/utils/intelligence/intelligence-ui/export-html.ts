import type { SandboxUiSpec, SandboxUiThemeSnapshot } from './types'
import {
  escapeScriptClose,
  escapeStyleClose,
  neutralizeViewportHeightCss,
} from './streaming-parser'

const CSS_CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/
const UNSAFE_CSS_VALUE_RE = /[{};<>\r\n]/g
const BODY_INNER_RE = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i

const STANDALONE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function sanitizeCssCustomPropertyValue(value: string): string {
  return escapeStyleClose(value.replace(UNSAFE_CSS_VALUE_RE, '').trim())
}

function sanitizeThemeVars(vars: Record<string, string> | undefined): Record<string, string> {
  if (!vars) return {}
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(vars)) {
    if (!CSS_CUSTOM_PROP_RE.test(key) || typeof value !== 'string') continue
    const safeValue = sanitizeCssCustomPropertyValue(value)
    if (!safeValue) continue
    clean[key] = safeValue
  }
  return clean
}

function buildThemeVarOverrides(vars: Record<string, string>): string {
  const lines: string[] = []
  for (const [key, safeValue] of Object.entries(vars)) {
    lines.push(`  ${key}: ${safeValue};`)
  }
  return lines.join('\n')
}

function buildBaseStylesheet(theme: SandboxUiThemeSnapshot): string {
  const isDark = theme.appearance === 'dark'
  const customVars = buildThemeVarOverrides(theme.vars)

  const defaults = isDark
    ? [
        '  --tx-bg-color: #141416;',
        '  --tx-bg-color-page: #0f0f11;',
        '  --tx-fill-color: #1e1e22;',
        '  --tx-fill-color-light: #26262b;',
        '  --tx-text-color-primary: #f4f4f5;',
        '  --tx-text-color-regular: #d4d4d8;',
        '  --tx-text-color-secondary: #a1a1aa;',
        '  --tx-border-color: #2e2e34;',
        '  --tx-border-color-light: #232329;',
        '  --tx-color-primary: #3b82f6;',
        '  --tx-color-success: #22c55e;',
        '  --tx-color-warning: #f59e0b;',
        '  --tx-color-danger: #ef4444;',
        '  --tx-color-info: #64748b;',
        '  --background: var(--tx-bg-color-page);',
        '  --foreground: var(--tx-text-color-primary);',
        '  --card: var(--tx-bg-color);',
        '  --card-foreground: var(--tx-text-color-primary);',
        '  --popover: var(--tx-bg-color);',
        '  --popover-foreground: var(--tx-text-color-primary);',
        '  --secondary: var(--tx-fill-color);',
        '  --secondary-foreground: var(--tx-text-color-primary);',
        '  --muted: var(--tx-fill-color-light);',
        '  --muted-foreground: var(--tx-text-color-secondary);',
        '  --border: var(--tx-border-color);',
        '  --ring: var(--tx-color-primary);',
        '  --primary: var(--tx-color-primary);',
        '  --primary-foreground: #ffffff;',
        '  --accent: var(--tx-fill-color-light);',
        '  --accent-foreground: var(--tx-text-color-primary);',
        '  --destructive: var(--tx-color-danger);',
        '  --destructive-foreground: #ffffff;',
        '  --warning: var(--tx-color-warning);',
        '  --warning-foreground: #141416;',
        '  --success: var(--tx-color-success);',
        '  --success-foreground: #141416;',
        '  --info: var(--tx-color-info);',
        '  --info-foreground: #ffffff;',
        '  --code-background: #1a1a1f;',
        '  --chart-1: #60a5fa;',
        '  --chart-2: #34d399;',
        '  --chart-3: #fbbf24;',
        '  --chart-4: #f472b6;',
        '  --chart-5: #a78bfa;',
        '  --chart-6: #fb7185;',
      ]
    : [
        '  --tx-bg-color: #ffffff;',
        '  --tx-bg-color-page: #f8f9fb;',
        '  --tx-fill-color: #f1f3f5;',
        '  --tx-fill-color-light: #f6f7f9;',
        '  --tx-text-color-primary: #111827;',
        '  --tx-text-color-regular: #374151;',
        '  --tx-text-color-secondary: #6b7280;',
        '  --tx-border-color: #e5e7eb;',
        '  --tx-border-color-light: #eef0f3;',
        '  --tx-color-primary: #2563eb;',
        '  --tx-color-success: #16a34a;',
        '  --tx-color-warning: #d97706;',
        '  --tx-color-danger: #dc2626;',
        '  --tx-color-info: #475569;',
        '  --background: var(--tx-bg-color-page);',
        '  --foreground: var(--tx-text-color-primary);',
        '  --card: var(--tx-bg-color);',
        '  --card-foreground: var(--tx-text-color-primary);',
        '  --popover: var(--tx-bg-color);',
        '  --popover-foreground: var(--tx-text-color-primary);',
        '  --secondary: var(--tx-fill-color);',
        '  --secondary-foreground: var(--tx-text-color-primary);',
        '  --muted: var(--tx-fill-color-light);',
        '  --muted-foreground: var(--tx-text-color-secondary);',
        '  --border: var(--tx-border-color);',
        '  --ring: var(--tx-color-primary);',
        '  --primary: var(--tx-color-primary);',
        '  --primary-foreground: #ffffff;',
        '  --accent: var(--tx-fill-color-light);',
        '  --accent-foreground: var(--tx-text-color-primary);',
        '  --destructive: var(--tx-color-danger);',
        '  --destructive-foreground: #ffffff;',
        '  --warning: var(--tx-color-warning);',
        '  --warning-foreground: #ffffff;',
        '  --success: var(--tx-color-success);',
        '  --success-foreground: #ffffff;',
        '  --info: var(--tx-color-info);',
        '  --info-foreground: #ffffff;',
        '  --code-background: #f3f4f6;',
        '  --chart-1: #2563eb;',
        '  --chart-2: #059669;',
        '  --chart-3: #d97706;',
        '  --chart-4: #db2777;',
        '  --chart-5: #7c3aed;',
        '  --chart-6: #e11d48;',
      ]

  return [
    ':root {',
    `  color-scheme: ${theme.appearance};`,
    '  --radius: 10px;',
    '  --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
    '  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
    '  --tx-font-family: var(--font-sans);',
    '  --tx-font-family-mono: var(--font-mono);',
    ...defaults,
    '  --color-background-primary: var(--background);',
    '  --color-background-secondary: var(--card);',
    '  --color-background-tertiary: var(--muted);',
    '  --color-text-primary: var(--foreground);',
    '  --color-text-secondary: var(--muted-foreground);',
    '  --color-border-primary: var(--border);',
    '  --border-radius-md: 8px;',
    '  --border-radius-lg: var(--radius);',
    ...(customVars ? [customVars] : []),
    '}',
    '*, *::before, *::after { box-sizing: border-box; }',
    'html { padding: 8px; background: var(--background); color: var(--foreground); font-family: var(--font-sans); -webkit-font-smoothing: antialiased; }',
    'body { margin: 0; background: transparent; color: var(--foreground); line-height: 1.5; }',
    'button, input, select, textarea { font: inherit; color: inherit; }',
    'button { cursor: pointer; border-radius: var(--border-radius-md); border: 1px solid var(--border); background: var(--card); padding: 6px 12px; }',
    'button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }',
    'input, select, textarea { border-radius: var(--border-radius-md); border: 1px solid var(--border); background: var(--card); padding: 6px 10px; }',
    '@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; } }',
    'html[data-reduced-motion="true"] *, html[data-reduced-motion="true"] *::before, html[data-reduced-motion="true"] *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }',
  ].join('\n')
}

function buildOfflineBridgeScript(theme: SandboxUiThemeSnapshot): string {
  const serializedTheme = escapeScriptClose(JSON.stringify(theme))
  return [
    '(function () {',
    `  var initialTheme = ${serializedTheme};`,
    '  var stateStore = Object.create(null);',
    '  function isSafeExternal(url) {',
    '    if (typeof url !== "string") return false;',
    '    try {',
    '      var parsed = new URL(url.trim());',
    '      return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname.length > 0;',
    '    } catch (_) { return false; }',
    '  }',
    '  var tuffUI = Object.freeze({',
    '    sendPrompt: function (text) {',
    '      void text;',
    '      return Promise.resolve({ ok: false, error: "Offline standalone export: host chat is unavailable." });',
    '    },',
    '    openLink: function (input) {',
    '      var url = typeof input === "string" ? input : (input && typeof input === "object" && typeof input.url === "string" ? input.url : "");',
    '      if (!isSafeExternal(url)) return Promise.resolve({ ok: false, error: "Blocked unsafe URL." });',
    '      try { window.open(url.trim(), "_blank", "noopener,noreferrer"); } catch (_) {}',
    '      return Promise.resolve({ ok: true });',
    '    },',
    '    copy: function (text) {',
    '      var value = typeof text === "string" ? text : String(text == null ? "" : text);',
    '      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {',
    '        return navigator.clipboard.writeText(value).then(function () { return { ok: true }; }, function () { return { ok: false }; });',
    '      }',
    '      return Promise.resolve({ ok: false });',
    '    },',
    '    getTheme: function () { return initialTheme; },',
    '    onThemeChange: function () { return function () {}; },',
    '    setState: function (key, value) { if (typeof key === "string" && key && key !== "__proto__" && key !== "constructor" && key !== "prototype") stateStore[key] = value; },',
    '    getState: function (key) { return typeof key === "string" && Object.prototype.hasOwnProperty.call(stateStore, key) ? stateStore[key] : undefined; },',
    '  });',
    '  window.tuffUI = tuffUI;',
    '  window.Websandbox = Object.freeze({',
    '    connection: Object.freeze({',
    '      remote: Object.freeze({',
    '        sendPrompt: function (payload) { return tuffUI.sendPrompt(payload && typeof payload === "object" ? payload.text : payload); },',
    '        openLink: function (payload) { return tuffUI.openLink(payload && typeof payload === "object" ? payload.url : payload); },',
    '      }),',
    '    }),',
    '  });',
    '  document.addEventListener("click", function (event) {',
    '    var target = event.target && event.target.closest ? event.target.closest("a[href]") : null;',
    '    if (!target) return;',
    '    var href = target.getAttribute("href") || "";',
    '    if (href.startsWith("#")) return;',
    '    event.preventDefault();',
    '    if (isSafeExternal(href)) tuffUI.openLink(href);',
    '  });',
    '})();',
  ].join('\n')
}

function extractBodyContent(html: string): string {
  const match = BODY_INNER_RE.exec(html)
  return match ? (match[1] ?? '') : html
}

/**
 * Produces a self-contained, offline-runnable standalone `.html` document
 * with strict CSP, escaped CSS/JS, T3+OIU+TuffEx base tokens, offline bridge stubs,
 * and classic global execution of `jsFunctions` + sequential `jsExpressions`.
 */
export function assembleStandaloneSandboxHtml(
  spec: SandboxUiSpec,
  theme?: SandboxUiThemeSnapshot,
): string {
  const resolvedTheme: SandboxUiThemeSnapshot = {
    appearance: theme?.appearance === 'dark' ? 'dark' : 'light',
    reducedMotion: Boolean(theme?.reducedMotion),
    vars: sanitizeThemeVars(theme?.vars),
  }

  const title = escapeHtmlText(spec.title?.trim() || 'Tuff Intelligence UI')
  const baseCss = escapeStyleClose(buildBaseStylesheet(resolvedTheme))
  const neutralizedCss = spec.css ? escapeStyleClose(neutralizeViewportHeightCss(spec.css).css) : ''
  const bodyHtml = extractBodyContent(spec.html)
  const bridgeScript = buildOfflineBridgeScript(resolvedTheme)

  const scriptBlocks: string[] = [
    `<script>\n${bridgeScript}\n</script>`,
  ]

  if (spec.jsFunctions && spec.jsFunctions.trim().length > 0) {
    scriptBlocks.push(`<script>\n${escapeScriptClose(spec.jsFunctions)}\n</script>`)
  }

  if (spec.jsExpressions && spec.jsExpressions.length > 0) {
    for (const expr of spec.jsExpressions) {
      if (!expr || !expr.trim()) continue
      scriptBlocks.push(
        `<script>\ntry {\n${escapeScriptClose(expr)}\n} catch (err) { console.error('[TuffIntelligenceUI]', err); }\n</script>`,
      )
    }
  }

  return [
    '<!DOCTYPE html>',
    `<html lang="en" data-theme="${resolvedTheme.appearance}" data-reduced-motion="${resolvedTheme.reducedMotion ? 'true' : 'false'}">`,
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <meta http-equiv="Content-Security-Policy" content="${STANDALONE_CSP}">`,
    `  <title>${title}</title>`,
    `  <style data-tuff-base>\n${baseCss}\n  </style>`,
    ...(neutralizedCss ? [`  <style data-tuff-widget>\n${neutralizedCss}\n  </style>`] : []),
    '</head>',
    '<body>',
    bodyHtml,
    ...scriptBlocks,
    '</body>',
    '</html>',
  ].join('\n')
}
