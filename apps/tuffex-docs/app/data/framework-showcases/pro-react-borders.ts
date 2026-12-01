import type { ReactShowcasePart, ShowcaseLocale } from './types'
import { pickReactComponent } from './types'

// React showcases for the Pro border effects. Each one follows the component's Vue docs demo
// (`app/components/content/demos/<Name>*Demo.vue`); the TSX snippet is generated from the same
// style and prop objects the live render uses, so the two cannot drift apart.

export type ProReactBordersShowcaseId
  = | 'corner-overlay'
    | 'gradient-border'
    | 'flow-light'
    | 'outline-border'
    | 'edge-fade-mask'
    | 'glow-text'

type StyleObject = Record<string, string | number>
type PropObject = Record<string, string | number>

function formatValue(value: string | number): string {
  return typeof value === 'number' ? String(value) : `'${value}'`
}

function inlineEntries(style: StyleObject): string {
  return Object.entries(style).map(([key, value]) => `${key}: ${formatValue(value)}`).join(', ')
}

/** `{ a: 1, b: 'x' }`, for a `style={…}` attribute. */
function inlineStyle(style: StyleObject): string {
  return `{ ${inlineEntries(style)} }`
}

/** A multi-line object literal, for a `const x: CSSProperties = …` declaration. */
function styleBlock(style: StyleObject): string {
  const lines = Object.entries(style).map(([key, value]) => `  ${key}: ${formatValue(value)},`)
  return `{\n${lines.join('\n')}\n}`
}

function jsxAttrs(props: PropObject): string {
  return Object.entries(props)
    .map(([key, value]) => (typeof value === 'number' ? `${key}={${value}}` : `${key}="${value}"`))
    .join(' ')
}

const STACK_STYLE: StyleObject = { display: 'flex', flexDirection: 'column', gap: 12 }

// corner-overlay: CornerOverlayBasicDemo.vue
const CORNER_ROW_STYLE: StyleObject = { display: 'flex', alignItems: 'center', gap: 24 }
const CORNER_AVATAR_STYLE: StyleObject = {
  display: 'inline-flex',
  width: 44,
  height: 44,
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 999,
  background: 'var(--tx-color-primary)',
  color: '#fff',
  fontSize: 13,
  fontWeight: 700,
}
const CORNER_AVATAR_MUTED: StyleObject = {
  background: 'var(--tx-fill-color-dark, #dcdfe6)',
  color: 'var(--tx-text-color-primary)',
}
const CORNER_STATUS_STYLE: StyleObject = {
  width: 12,
  height: 12,
  border: '2px solid var(--tx-bg-color)',
  borderRadius: 999,
  background: '#22c55e',
}
const CORNER_BADGE_STYLE: StyleObject = {
  display: 'inline-flex',
  width: 18,
  height: 18,
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 999,
  background: 'var(--tx-bg-color)',
  color: 'var(--tx-color-primary)',
  boxShadow: '0 1px 6px rgba(0, 0, 0, 0.12)',
  fontSize: 12,
  fontWeight: 700,
  lineHeight: 1,
}

function cornerCopy(locale: ShowcaseLocale): { online: string, verified: string } {
  return locale === 'zh'
    ? { online: '在线', verified: '已认证' }
    : { online: 'Online', verified: 'Verified' }
}

// gradient-border: GradientBorderGradientBorderDemo.vue
const GRADIENT_PROPS: PropObject = { padding: 16, borderRadius: 16 }
const GRADIENT_INNER_STYLE: StyleObject = { background: 'var(--tx-bg-color)', borderRadius: 12, padding: 16 }

// flow-light: FlowLightVariantsDemo.vue (its light tile)
const FLOW_LIGHT_TILE_STYLE: StyleObject = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  gap: 16,
  padding: 20,
  borderRadius: 16,
  background: 'var(--tx-bg-color-page, #f2f3f5)',
}
const FLOW_LIGHT_ITEM_STYLE: StyleObject = { display: 'flex', flexDirection: 'column', gap: 8, margin: 0 }
const FLOW_LIGHT_PANEL_STYLE: StyleObject = {
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  padding: 8,
  overflow: 'hidden',
  border: '1px solid var(--tx-border-color-lighter, #ebeef5)',
  borderRadius: 14,
  background: 'var(--tx-bg-color-overlay, #fff)',
}
const FLOW_LIGHT_ROW_STYLE: StyleObject = {
  position: 'relative',
  padding: '7px 10px',
  color: 'var(--tx-text-color-primary, #303133)',
  fontSize: 13,
}
const FLOW_LIGHT_CAPTION_STYLE: StyleObject = {
  color: 'var(--tx-text-color-secondary, #909399)',
  fontSize: 12,
  textAlign: 'center',
}

interface FlowLightCopy {
  variants: Array<{ value: 'corners' | 'rim' | 'aurora', label: string }>
  rows: string[]
}

function flowLightCopy(locale: ShowcaseLocale): FlowLightCopy {
  const zh = locale === 'zh'
  return {
    variants: [
      { value: 'corners', label: zh ? '双角柔光 corners' : 'Corners' },
      { value: 'rim', label: zh ? '顶缘流光带 rim' : 'Rim' },
      { value: 'aurora', label: zh ? '极光漫射 aurora' : 'Aurora' },
    ],
    rows: zh ? ['新建对话', '重命名', '归档'] : ['New chat', 'Rename', 'Archive'],
  }
}

// outline-border: OutlineBorderBasicDemo.vue
const OUTLINE_ROW_STYLE: StyleObject = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 18 }
const OUTLINE_AVATAR_STYLE: StyleObject = {
  display: 'grid',
  width: 44,
  height: 44,
  placeItems: 'center',
  color: 'white',
  fontSize: 13,
  fontWeight: 700,
}
const OUTLINE_RING_PROPS: PropObject = {
  ringWidth: 2,
  ringColor: 'var(--tx-color-primary)',
  offset: 2,
  offsetBg: 'var(--tx-bg-color)',
}
const OUTLINE_RING_AVATAR: StyleObject = { borderRadius: 999, background: 'linear-gradient(135deg, #409eff, #7c3aed)' }
const OUTLINE_BORDER_PROPS: PropObject = {
  variant: 'border',
  borderWidth: 2,
  borderColor: 'var(--tx-border-color)',
  padding: 2,
  shape: 'rect',
  borderRadius: 12,
}
const OUTLINE_BORDER_AVATAR: StyleObject = { borderRadius: 10, background: 'linear-gradient(135deg, #0f172a, #475569)' }

function outlineCopy(locale: ShowcaseLocale): { ring: string, border: string } {
  return locale === 'zh'
    ? { ring: '外环 + 间隙', border: '方形边框' }
    : { ring: 'Ring with offset', border: 'Square border' }
}

// edge-fade-mask: EdgeFadeMaskVerticalDemo.vue
const EDGE_FRAME_STYLE: StyleObject = {
  width: 420,
  maxWidth: '100%',
  border: '1px solid var(--tx-border-color)',
  borderRadius: 12,
}
const EDGE_MASK_STYLE: StyleObject = { height: 220 }
const EDGE_BODY_STYLE: StyleObject = {
  padding: '14px 16px',
  lineHeight: 1.7,
  color: 'var(--tx-text-color-secondary)',
}
const EDGE_TITLE_STYLE: StyleObject = { fontWeight: 600, color: 'var(--tx-text-color)', marginBottom: 8 }

interface EdgeFadeCopy {
  title: string
  intro: string
  detail: string
  wrapper: string
  end: string
}

function edgeFadeCopy(locale: ShowcaseLocale): EdgeFadeCopy {
  return locale === 'zh'
    ? {
        title: '可滚动内容',
        intro: '当容器顶部/底部还有可滚动内容时，会自动显示渐隐遮罩。',
        detail: '这可以缓解内容在边缘被硬裁切带来的突兀感，提升滚动区域的视觉连续性。',
        wrapper: '组件外层仍然可以保留你自己的圆角、边框和背景。',
        end: '结束',
      }
    : {
        title: 'Scrollable Content',
        intro: 'The fade appears only when there is hidden content above or below the viewport.',
        detail: 'This keeps scrolling blocks visually soft instead of hard-clipped at boundaries.',
        wrapper: 'Keep your own border, radius, and background styles on the wrapper.',
        end: 'End',
      }
}

// glow-text: GlowTextGlowTextDemo.vue
const GLOW_GRADIENT_TEXT_STYLE: StyleObject = {
  backgroundImage: 'linear-gradient(90deg, #f59e0b, #ef4444, #8b5cf6)',
  WebkitBackgroundClip: 'text',
  backgroundClip: 'text',
  color: 'transparent',
}

interface GlowLine {
  props: PropObject
  style: StyleObject
  text: string
  /** Wrap the text in a gradient-filled span, to show the sweep over coloured glyphs. */
  gradient?: boolean
}

function glowLines(locale: ShowcaseLocale): GlowLine[] {
  const zh = locale === 'zh'
  return [
    {
      props: { bandSize: 24, durationMs: 1300, opacity: 0.95, color: 'rgba(255, 255, 255, 0.98)' },
      style: { fontSize: 20, fontWeight: 700, color: 'var(--tx-text-color-secondary, #a9b1bd)' },
      text: zh ? '流光文字' : 'GlowText',
    },
    {
      props: { angle: 18, bandSize: 26, durationMs: 1700, opacity: 0.92, color: 'rgba(125, 211, 252, 0.95)' },
      style: { fontSize: 14, fontWeight: 500, color: 'var(--tx-text-color-secondary, #9ea8b7)' },
      text: zh ? '适合说明文字的轻柔扫光' : 'Subtle sweep for captions',
    },
    {
      props: { angle: 18, bandSize: 30, durationMs: 1400, color: 'rgba(99, 102, 241, 0.9)' },
      style: { fontSize: 15, fontWeight: 600 },
      text: zh ? '扫过文字的高光' : 'Sweep highlight over text',
    },
    {
      props: { angle: 20, bandSize: 34, durationMs: 1600 },
      style: { fontSize: 16, fontWeight: 700 },
      text: zh ? '彩色文字也能扫光' : 'Colorful text still shines',
      gradient: true,
    },
  ]
}

export const PRO_REACT_BORDERS_SHOWCASES: Readonly<Record<ProReactBordersShowcaseId, ReactShowcasePart>> = {
  'corner-overlay': {
    reactCode: (locale) => {
      const copy = cornerCopy(locale)
      return `import type { CSSProperties } from 'react'
import { TxCornerOverlay } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const avatar: CSSProperties = ${styleBlock(CORNER_AVATAR_STYLE)}

const status: CSSProperties = ${styleBlock(CORNER_STATUS_STYLE)}

const badge: CSSProperties = ${styleBlock(CORNER_BADGE_STYLE)}

export function Demo() {
  return (
    <div style={${inlineStyle(CORNER_ROW_STYLE)}}>
      <TxCornerOverlay placement="bottom-right" offsetX={-2} offsetY={-2} overlay={<span style={status} />}>
        <span style={avatar} title="${copy.online}">TD</span>
      </TxCornerOverlay>

      <TxCornerOverlay placement="top-right" offsetX={-4} offsetY={-4} overlay={<span style={badge}>✓</span>}>
        <span style={{ ...avatar, ${inlineEntries(CORNER_AVATAR_MUTED)} }} title="${copy.verified}">NX</span>
      </TxCornerOverlay>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxCornerOverlay = pickReactComponent(TuffexReact, 'TxCornerOverlay')
      const copy = cornerCopy(locale)
      return React.createElement(
        'div',
        { style: CORNER_ROW_STYLE },
        React.createElement(
          TxCornerOverlay,
          {
            placement: 'bottom-right',
            offsetX: -2,
            offsetY: -2,
            overlay: React.createElement('span', { style: CORNER_STATUS_STYLE }),
          },
          React.createElement('span', { style: CORNER_AVATAR_STYLE, title: copy.online }, 'TD'),
        ),
        React.createElement(
          TxCornerOverlay,
          {
            placement: 'top-right',
            offsetX: -4,
            offsetY: -4,
            overlay: React.createElement('span', { style: CORNER_BADGE_STYLE }, '✓'),
          },
          React.createElement(
            'span',
            { style: { ...CORNER_AVATAR_STYLE, ...CORNER_AVATAR_MUTED }, title: copy.verified },
            'NX',
          ),
        ),
      )
    },
  },

  'gradient-border': {
    reactCode: locale => `import { TxGradientBorder } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function Demo() {
  return (
    <TxGradientBorder ${jsxAttrs(GRADIENT_PROPS)}>
      <div style={${inlineStyle(GRADIENT_INNER_STYLE)}}>
        ${locale === 'zh' ? '内容' : 'Content'}
      </div>
    </TxGradientBorder>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxGradientBorder = pickReactComponent(TuffexReact, 'TxGradientBorder')
      return React.createElement(
        TxGradientBorder,
        GRADIENT_PROPS,
        React.createElement('div', { style: GRADIENT_INNER_STYLE }, locale === 'zh' ? '内容' : 'Content'),
      )
    },
  },

  'flow-light': {
    reactCode: (locale) => {
      const { variants, rows } = flowLightCopy(locale)
      return `import type { CSSProperties } from 'react'
import { TxFlowLight } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const variants = [
${variants.map(item => `  { value: '${item.value}', label: '${item.label}' },`).join('\n')}
] as const

const rows = [${rows.map(row => `'${row}'`).join(', ')}]

const panel: CSSProperties = ${styleBlock(FLOW_LIGHT_PANEL_STYLE)}

export function Demo() {
  return (
    <div style={${inlineStyle(FLOW_LIGHT_TILE_STYLE)}}>
      {variants.map(item => (
        <figure key={item.value} style={${inlineStyle(FLOW_LIGHT_ITEM_STYLE)}}>
          <div style={panel}>
            <TxFlowLight variant={item.value} />
            {rows.map(row => (
              <span key={row} style={${inlineStyle(FLOW_LIGHT_ROW_STYLE)}}>{row}</span>
            ))}
          </div>
          <figcaption style={${inlineStyle(FLOW_LIGHT_CAPTION_STYLE)}}>{item.label}</figcaption>
        </figure>
      ))}
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxFlowLight = pickReactComponent(TuffexReact, 'TxFlowLight')
      const { variants, rows } = flowLightCopy(locale)
      return React.createElement(
        'div',
        { style: FLOW_LIGHT_TILE_STYLE },
        ...variants.map(item => React.createElement(
          'figure',
          { key: item.value, style: FLOW_LIGHT_ITEM_STYLE },
          React.createElement(
            'div',
            { style: FLOW_LIGHT_PANEL_STYLE },
            React.createElement(TxFlowLight, { variant: item.value }),
            ...rows.map(row => React.createElement('span', { key: row, style: FLOW_LIGHT_ROW_STYLE }, row)),
          ),
          React.createElement('figcaption', { style: FLOW_LIGHT_CAPTION_STYLE }, item.label),
        )),
      )
    },
  },

  'outline-border': {
    reactCode: (locale) => {
      const copy = outlineCopy(locale)
      return `import type { CSSProperties } from 'react'
import { TxOutlineBorder } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const avatar: CSSProperties = ${styleBlock(OUTLINE_AVATAR_STYLE)}

export function Demo() {
  return (
    <div style={${inlineStyle(OUTLINE_ROW_STYLE)}}>
      <TxOutlineBorder ${jsxAttrs(OUTLINE_RING_PROPS)}>
        <div style={{ ...avatar, ${inlineEntries(OUTLINE_RING_AVATAR)} }} title="${copy.ring}">TX</div>
      </TxOutlineBorder>

      <TxOutlineBorder ${jsxAttrs(OUTLINE_BORDER_PROPS)}>
        <div style={{ ...avatar, ${inlineEntries(OUTLINE_BORDER_AVATAR)} }} title="${copy.border}">UI</div>
      </TxOutlineBorder>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxOutlineBorder = pickReactComponent(TuffexReact, 'TxOutlineBorder')
      const copy = outlineCopy(locale)
      return React.createElement(
        'div',
        { style: OUTLINE_ROW_STYLE },
        React.createElement(
          TxOutlineBorder,
          OUTLINE_RING_PROPS,
          React.createElement('div', { style: { ...OUTLINE_AVATAR_STYLE, ...OUTLINE_RING_AVATAR }, title: copy.ring }, 'TX'),
        ),
        React.createElement(
          TxOutlineBorder,
          OUTLINE_BORDER_PROPS,
          React.createElement('div', { style: { ...OUTLINE_AVATAR_STYLE, ...OUTLINE_BORDER_AVATAR }, title: copy.border }, 'UI'),
        ),
      )
    },
  },

  'edge-fade-mask': {
    reactCode: (locale) => {
      const copy = edgeFadeCopy(locale)
      return `import { TxEdgeFadeMask } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function Demo() {
  return (
    <div style={${inlineStyle(EDGE_FRAME_STYLE)}}>
      <TxEdgeFadeMask size={32} style={${inlineStyle(EDGE_MASK_STYLE)}}>
        <div style={${inlineStyle(EDGE_BODY_STYLE)}}>
          <div style={${inlineStyle(EDGE_TITLE_STYLE)}}>
            ${copy.title}
          </div>
          ${copy.intro}
          <div style={{ height: 12 }} />
          ${copy.detail}
          <div style={{ height: 12 }} />
          ${copy.wrapper}
          <div style={{ height: 180 }} />
          ${copy.end}
        </div>
      </TxEdgeFadeMask>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxEdgeFadeMask = pickReactComponent(TuffexReact, 'TxEdgeFadeMask')
      const copy = edgeFadeCopy(locale)
      return React.createElement(
        'div',
        { style: EDGE_FRAME_STYLE },
        React.createElement(
          TxEdgeFadeMask,
          { size: 32, style: EDGE_MASK_STYLE },
          React.createElement(
            'div',
            { style: EDGE_BODY_STYLE },
            React.createElement('div', { style: EDGE_TITLE_STYLE }, copy.title),
            copy.intro,
            React.createElement('div', { style: { height: 12 } }),
            copy.detail,
            React.createElement('div', { style: { height: 12 } }),
            copy.wrapper,
            React.createElement('div', { style: { height: 180 } }),
            copy.end,
          ),
        ),
      )
    },
  },

  'glow-text': {
    reactCode: (locale) => {
      const items = glowLines(locale).map((line) => {
        const content = line.gradient
          ? `<span style={${inlineStyle(GLOW_GRADIENT_TEXT_STYLE)}}>${line.text}</span>`
          : line.text
        return `      <TxGlowText mode="text-clip" ${jsxAttrs(line.props)} style={${inlineStyle(line.style)}}>
        ${content}
      </TxGlowText>`
      })
      return `import { TxGlowText } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function Demo() {
  return (
    <div style={${inlineStyle(STACK_STYLE)}}>
${items.join('\n\n')}
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxGlowText = pickReactComponent(TuffexReact, 'TxGlowText')
      return React.createElement(
        'div',
        { style: STACK_STYLE },
        ...glowLines(locale).map(line => React.createElement(
          TxGlowText,
          { key: line.text, mode: 'text-clip', ...line.props, style: line.style },
          line.gradient
            ? React.createElement('span', { style: GLOW_GRADIENT_TEXT_STYLE }, line.text)
            : line.text,
        )),
      )
    },
  },
}
