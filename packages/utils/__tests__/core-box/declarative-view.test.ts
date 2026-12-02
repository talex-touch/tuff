import { describe, expect, it } from 'vitest'
import {
  createDeclarativeUiHelpers,
  FORM_REDACTED_PLACEHOLDER,
  isValidSwatchColor,
  PLUGIN_SVG_MAX_BYTES,
  redactFormValuesForLog,
  sanitizeDeclarativeAction,
  sanitizeDeclarativeIcon,
  sanitizeDeclarativeLayout,
  sanitizeEmptyStateSpec,
  sanitizeHostTicker,
  sanitizeItemDetail,
  sanitizeItemSection,
  sanitizeMenuBarSpec,
  sanitizePluginSvg,
  ui,
  validateFormSpec,
  validateSwatchColor,
} from '../../core-box/declarative-view'

describe('core-box/declarative-view contract', () => {
  describe('sanitizePluginSvg', () => {
    it('accepts safe SVG with gradients, clipPath, transforms, comments, XML header, and title', () => {
      const raw = `<?xml version="1.0" encoding="UTF-8"?>
        <!-- benign comment stripped in output -->
        <svg viewBox="0 0 24 24" width="24" height="24">
          <title>Color &amp; Badge</title>
          <defs>
            <linearGradient id="g_1" x1="0%" y1="0%" x2="100%" y2="100%" gradientUnits="objectBoundingBox">
              <stop offset="0%" stop-color="#6366f1" stop-opacity="1"/>
              <stop offset="100%" stop-color="oklch(0.65 0.2 260)" stop-opacity="0.8"/>
            </linearGradient>
            <clipPath id="clip-box"><rect x="0" y="0" width="24" height="24" rx="4"/></clipPath>
          </defs>
          <g clip-path="url(#clip-box)" transform="translate(1, 2) rotate(15 12 12)">
            <circle cx="12" cy="12" r="10" fill="url(#g_1)" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M5 13l4 4L19 7" fill="none" stroke="#fff" fill-rule="evenodd" clip-rule="evenodd" opacity="0.9"/>
          </g>
        </svg>`

      const result = sanitizePluginSvg(raw)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.svg).toContain('xmlns="http://www.w3.org/2000/svg"')
      expect(result.svg).toContain('<title>Color &amp; Badge</title>')
      expect(result.svg).not.toContain('<!--')
      expect(result.svg).not.toContain('<?xml')
      expect(result.dataUri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
      expect(decodeURIComponent(result.dataUri.slice('data:image/svg+xml;charset=utf-8,'.length))).toBe(result.svg)
    })

    it('rejects SVGs exceeding 16 KB', () => {
      const huge = `<svg viewBox="0 0 10 10"><path d="M0 0 ${'L1 1 '.repeat(4000)}"/></svg>`
      expect(new TextEncoder().encode(huge).byteLength).toBeGreaterThan(PLUGIN_SVG_MAX_BYTES)
      const res = sanitizePluginSvg(huge)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.reason).toBe('svg-exceeds-max-bytes')
    })

    it('hard-rejects dangerous elements (<script>, <foreignObject>, <style>, <iframe>, <image>, <use>, <animate>)', () => {
      const vectors = [
        '<svg><script>alert(1)</script></svg>',
        '<svg><SCRIPT>alert(1)</SCRIPT></svg>',
        '<svg><foreignObject><div>xss</div></foreignObject></svg>',
        '<svg><style>body{background:red}</style></svg>',
        '<svg><iframe src="https://evil.test"/></svg>',
        '<svg><image href="https://evil.test/x.png"/></svg>',
        '<svg><use href="#a"/></svg>',
        '<svg><animate attributeName="x" from="0" to="10"/></svg>',
        '<path d="M0 0"/>',
      ]

      for (const vector of vectors) {
        const res = sanitizePluginSvg(vector)
        expect(res.ok, `Expected vector to be rejected: ${vector}`).toBe(false)
      }
    })

    it('hard-rejects on* event handlers, style/href attrs, external URLs, and entity-obfuscated schemes', () => {
      const vectors = [
        '<svg onload="alert(1)"><circle cx="5" cy="5" r="4"/></svg>',
        '<svg><path d="M0 0" ONCLICK="alert(1)"/></svg>',
        '<svg><rect width="10" height="10" style="fill:red"/></svg>',
        '<svg><path d="M0 0" fill="url(https://evil.test/g.svg#x)"/></svg>',
        '<svg><path d="M0 0" fill="url(http://evil.test/g.svg#x)"/></svg>',
        '<svg><path d="M0 0" fill="javascript:alert(1)"/></svg>',
        '<svg><path d="M0 0" fill="&#106;avascript:alert(1)"/></svg>',
        '<svg><path d="M0 0" fill="jav&#x09;ascript:alert(1)"/></svg>',
        '<svg><path d="M0 0" fill="data:image/svg+xml,<svg/>"/></svg>',
        '<svg xmlns="https://evil.test/ns"><circle cx="1" cy="1" r="1"/></svg>',
        '<svg><g xmlns="http://www.w3.org/2000/svg"/></svg>',
        '<?xml-stylesheet type="text/xsl" href="https://evil.test/x.xsl"?><svg/>',
        '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg/>',
        '<svg><![CDATA[<script>alert(1)</script>]]></svg>',
        '<svg viewBox="0 0 10 10"><path d="M0 0"',
        '<svg><circle cx="1" cy="1" r="1"></rect></svg>',
        '<svg/><svg/>',
      ]

      for (const vector of vectors) {
        const res = sanitizePluginSvg(vector)
        expect(res.ok, `Expected vector to be rejected: ${vector}`).toBe(false)
      }
    })
  })

  describe('validateSwatchColor', () => {
    it('accepts strict hex, rgb/rgba, hsl/hsla, and oklch colors', () => {
      const validColors = [
        '#fff',
        '#1a2b3c',
        '#1A2B3CFF',
        'rgb(255, 128, 0)',
        'rgba(255, 128, 0, 0.5)',
        'rgb(255 128 0 / 50%)',
        'rgb(100%, 50%, 0%)',
        'hsl(210, 100%, 50%)',
        'hsla(210, 100%, 50%, 0.75)',
        'hsl(210deg 100% 50% / 0.4)',
        'hsl(0.5turn 80% 40%)',
        'oklch(0.65 0.21 265)',
        'oklch(65% 0.21 265deg / 80%)',
      ]

      for (const color of validColors) {
        const res = validateSwatchColor(color)
        expect(res.ok, `Expected valid color: ${color}`).toBe(true)
        expect(isValidSwatchColor(color)).toBe(true)
      }
    })

    it('rejects CSS injection payloads, named colors, and out-of-range channels', () => {
      const invalidColors = [
        '',
        'red',
        '#12',
        '#1234',
        '#1234567',
        '#gggggg',
        '#fff; background: url(https://evil.test)',
        'rgb(256, 0, 0)',
        'rgba(0, 0, 0, 1.5)',
        'rgb(0, 0, 0) /* comment */',
        'var(--evil)',
        'url(javascript:alert(1))',
        'expression(alert(1))',
        'hsl(120, 150%, 50%)',
        'oklch(1.5 0.2 120)',
        'oklch(0.5, 0.2, 120)',
        '#fff\ncolor:red',
      ]

      for (const color of invalidColors) {
        const res = validateSwatchColor(color)
        expect(res.ok, `Expected invalid color: ${color}`).toBe(false)
        expect(isValidSwatchColor(color)).toBe(false)
      }
    })
  })

  describe('boundary sanitizers', () => {
    it('sanitizes TuffItemDetail and strips malicious SVG/swatch/image payloads', () => {
      const clean = sanitizeItemDetail({
        title: 'Indigo 500',
        subtitle: 'Tailwind Palette',
        markdown: '**Primary** accent token',
        code: { content: 'color: #6366f1;', language: 'css' },
        metadata: [
          { label: 'HEX', value: '#6366f1', color: '#6366f1', copyable: true },
          { label: 'BadColor', value: 'x', color: 'red;background:url(evil)' },
        ],
        swatch: { color: '#6366f1', secondary: '#eef2ff', contrast: '4.6:1 AA', label: 'Primary' },
        svg: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#6366f1"/></svg>',
        image: 'assets/preview.png',
      })

      expect(clean).not.toBeNull()
      expect(clean?.metadata?.[0]?.color).toBe('#6366f1')
      expect(clean?.metadata?.[1]?.color).toBeUndefined()
      expect(clean?.svg).toContain('xmlns="http://www.w3.org/2000/svg"')
      expect(clean?.image).toBe('assets/preview.png')

      // Detail containing ONLY XSS/injection fields resolves to null
      expect(sanitizeItemDetail({
        svg: '<svg><script>alert(1)</script></svg>',
        swatch: { color: 'red;position:fixed' },
        image: 'javascript:alert(1)',
      })).toBeNull()

      // Traversal / file:// image rejected
      expect(sanitizeItemDetail({ image: '../secret.png' })).toBeNull()
      expect(sanitizeItemDetail({ image: 'file:///etc/passwd' })).toBeNull()
    })

    it('sanitizes TuffHostTicker for countdown, elapsed, and totp-period', () => {
      expect(sanitizeHostTicker({ kind: 'countdown', targetEpochMs: 1700000000000, format: 'mm:ss', label: 'Focus' }))
        .toEqual({ kind: 'countdown', targetEpochMs: 1700000000000, format: 'mm:ss', label: 'Focus' })
      expect(sanitizeHostTicker({ kind: 'elapsed', startedAtMs: 1700000000000, format: 'hh:mm:ss' }))
        .toEqual({ kind: 'elapsed', startedAtMs: 1700000000000, format: 'hh:mm:ss' })
      expect(sanitizeHostTicker({ kind: 'totp-period', periodSec: 30, format: 'seconds' }))
        .toEqual({ kind: 'totp-period', periodSec: 30, format: 'seconds' })

      expect(sanitizeHostTicker({ kind: 'countdown' })).toBeNull()
      expect(sanitizeHostTicker({ kind: 'totp-period', periodSec: 0 })).toBeNull()
      expect(sanitizeHostTicker({ kind: 'totp-period', periodSec: 999999 })).toBeNull()
      expect(sanitizeHostTicker({ kind: 'elapsed', startedAtMs: -1 })).toBeNull()
      expect(sanitizeHostTicker({ kind: 'countdown', targetEpochMs: 1000, format: 'bad' })).toBeNull()
    })

    it('sanitizes TuffDeclarativeLayout, TuffItemSection, TuffEmptyStateSpec, TuffMenuBarSpec, icons, and actions', () => {
      expect(sanitizeDeclarativeLayout({ mode: 'grid', columns: 4, aspectRatio: '1:1', fit: 'cover', showDetail: true }))
        .toEqual({ mode: 'grid', columns: 4, aspectRatio: '1:1', fit: 'cover', showDetail: true })
      expect(sanitizeDeclarativeLayout({ mode: 'grid', columns: 9 })).toBeNull()
      expect(sanitizeDeclarativeLayout({ mode: 'masonry' })).toBeNull()

      expect(sanitizeItemSection({ id: 'recent', title: 'Recent', priority: 10 }))
        .toEqual({ id: 'recent', title: 'Recent', priority: 10 })
      expect(sanitizeItemSection({ id: '', title: 'Missing id' })).toBeNull()

      expect(sanitizeEmptyStateSpec({
        kind: 'setup',
        title: 'API Key Required',
        openPreferences: true,
        actionId: 'open-prefs',
        actionLabel: 'Configure',
      })).toEqual({
        kind: 'setup',
        title: 'API Key Required',
        openPreferences: true,
        actionId: 'open-prefs',
        actionLabel: 'Configure',
      })
      expect(sanitizeEmptyStateSpec({ kind: 'unknown', title: 'Bad' })).toBeNull()

      expect(sanitizeMenuBarSpec({
        visible: true,
        title: '24:59',
        icon: { type: 'swatch', value: '#22c55e', shape: 'circle' },
        ticker: { kind: 'countdown', targetEpochMs: 1700000000000 },
      })?.visible).toBe(true)
      expect(sanitizeMenuBarSpec({ visible: true, icon: { type: 'svg', value: '<svg><script/></svg>' } })).toBeNull()

      expect(sanitizeDeclarativeIcon({ type: 'swatch', value: '#6366f1', secondary: '#a5b4fc', shape: 'split' }))
        .toEqual({ type: 'swatch', value: '#6366f1', secondary: '#a5b4fc', shape: 'split' })
      expect(sanitizeDeclarativeIcon({ type: 'file', value: '../../etc/passwd' })).toBeNull()

      const act = sanitizeDeclarativeAction({
        id: 'delete-secret',
        type: 'delete',
        label: 'Delete Entry',
        group: 'danger',
        shortcut: '⌘⌫',
        confirm: { title: 'Delete TOTP?', message: 'Cannot be undone', confirmLabel: 'Delete', destructive: true },
      })
      expect(act).toEqual({
        id: 'delete-secret',
        type: 'delete',
        label: 'Delete Entry',
        group: 'danger',
        shortcut: '⌘⌫',
        confirm: { title: 'Delete TOTP?', message: 'Cannot be undone', confirmLabel: 'Delete', destructive: true },
      })
      expect(sanitizeDeclarativeAction({ id: 'x', type: 'delete', group: 'invalid-group' })).toBeNull()
    })
  })

  describe('validateFormSpec & redactFormValuesForLog', () => {
    it('validates a complete form spec and redacts secret fields before logging', () => {
      const formRes = validateFormSpec({
        kind: 'form',
        id: 'add-totp',
        title: 'Add TOTP Account',
        submitLabel: 'Save',
        fields: [
          { key: 'issuer', type: 'text', title: 'Issuer', required: true },
          { key: 'secret', type: 'secret', title: 'Base32 Secret', required: true },
          {
            key: 'digits',
            type: 'select',
            title: 'Digits',
            default: '6',
            options: [{ label: '6 digits', value: '6' }, { label: '8 digits', value: '8' }],
          },
          { key: 'period', type: 'number', title: 'Period (s)', min: 15, max: 120, default: 30 },
          { key: 'pin', type: 'boolean', title: 'Pin to top', default: false },
        ],
        initialValues: {
          issuer: 'GitHub',
          period: 30,
        },
      })

      expect(formRes.valid).toBe(true)
      expect(formRes.errors).toEqual([])
      expect(formRes.spec?.fields).toHaveLength(5)

      const submitted = {
        issuer: 'GitHub',
        secret: 'JBSWY3DPEHPK3PXP',
        digits: '6',
        period: 30,
        pin: true,
      }
      const safeForLogs = redactFormValuesForLog(formRes.spec!, submitted)
      expect(safeForLogs).toEqual({
        issuer: 'GitHub',
        secret: FORM_REDACTED_PLACEHOLDER,
        digits: '6',
        period: 30,
        pin: true,
      })
      // Never mutates caller object
      expect(submitted.secret).toBe('JBSWY3DPEHPK3PXP')
    })

    it('rejects secret defaults and pre-populated secret initialValues', () => {
      const res = validateFormSpec({
        kind: 'form',
        id: 'bad-form',
        title: 'Bad Form',
        fields: [
          { key: 'apiKey', type: 'secret', title: 'API Key', default: 'sk-leak' },
        ],
        initialValues: {
          apiKey: 'sk-leak-2',
        },
      })

      expect(res.valid).toBe(false)
      expect(res.errors.length).toBeGreaterThanOrEqual(2)
    })
  })

  describe('createDeclarativeUiHelpers & ui singleton', () => {
    it('builds pure JSON-serializable CoreBox items, grid/list views, forms, swatches, tickers, and actions', () => {
      const helpers = createDeclarativeUiHelpers({
        pluginName: 'touch-color-studio',
        featureId: 'palette',
      })

      const swatchIcon = helpers.swatch('#6366f1', { secondary: '#eef2ff', shape: 'split' })
      const svgBadge = helpers.svgIcon('<svg viewBox="0 0 16 16"><rect width="16" height="16" fill="#6366f1"/></svg>')
      const item = helpers.item({
        id: 'indigo-500',
        title: 'Indigo 500',
        subtitle: '#6366f1',
        icon: swatchIcon,
        tags: [{ text: 'AA', color: 'success' }],
        section: { id: 'brand', title: 'Brand Colors', priority: 1 },
        ticker: helpers.totpTicker(30, { label: 'Refreshes' }),
        detail: {
          title: 'Indigo 500',
          swatch: { color: '#6366f1', contrast: '4.6:1 AA' },
          svg: svgBadge.value,
        },
        actions: [
          { id: 'copy-hex', type: 'copy', label: 'Copy HEX', group: 'primary', shortcut: '⌘C' },
        ],
      })

      const gridView = helpers.grid([item], { columns: 5, aspectRatio: '1:1', showDetail: true })
      const listView = ui.list([item], {
        showDetail: true,
        emptyState: { kind: 'empty', title: 'No matching colors' },
      })

      // 100% pure JSON round-trip across V2 utility-process boundary
      expect(JSON.parse(JSON.stringify(gridView))).toEqual(gridView)
      expect(JSON.parse(JSON.stringify(listView))).toEqual(listView)
      expect(item.meta?.pluginName).toBe('touch-color-studio')
      expect(item.meta?.featureId).toBe('palette')
      expect(item.render.detail?.swatch?.color).toBe('#6366f1')
      expect(item.render.ticker?.kind).toBe('totp-period')

      // Unsafe helpers fail fast
      expect(() => helpers.swatch('red;background:url(evil)')).toThrow(TypeError)
      expect(() => helpers.svgIcon('<svg><script>alert(1)</script></svg>')).toThrow(TypeError)
    })
  })
})
