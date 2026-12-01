import type { ReactShowcasePart, ShowcaseLocale } from './types'
import { pickReactComponent } from './types'

// React showcases for the Pro motion primitives. Each one follows the component's Vue docs demo
// (`app/components/content/demos/<Name>*Demo.vue`); the TSX snippet is generated from the same
// copy and style objects the live render uses, so the two cannot drift apart. Colours come from
// `--tx-*` tokens only.

export type ProReactMotionShowcaseId = 'floating' | 'morph' | 'stagger'

type StyleObject = Record<string, string | number>

function formatValue(value: string | number): string {
  return typeof value === 'number' ? String(value) : `'${value}'`
}

/** An object literal: on one line when it fits, one entry per line when it does not. */
function objectLiteral(record: StyleObject, indent = ''): string {
  const entries = Object.entries(record).map(([key, value]) => `${key}: ${formatValue(value)}`)
  const inline = `{ ${entries.join(', ')} }`
  if (indent.length + inline.length <= 96)
    return inline
  return `{\n${entries.map(entry => `${indent}  ${entry},`).join('\n')}\n${indent}}`
}

/** `const styles = { … } satisfies Record<string, CSSProperties>`, one style per entry. */
function stylesTable(styles: Record<string, StyleObject>): string {
  const entries = Object.entries(styles).map(([name, style]) => `  ${name}: ${objectLiteral(style, '  ')},`)
  return `const styles = {\n${entries.join('\n')}\n} satisfies Record<string, CSSProperties>`
}

// stagger: StaggerStaggerDemo.vue. The Vue demo shows English items in both locales; this one
// translates them for zh.
function staggerItems(locale: ShowcaseLocale) {
  const zh = locale === 'zh'
  return [
    { id: 1, text: zh ? '第一项' : 'First' },
    { id: 2, text: zh ? '第二项' : 'Second' },
    { id: 3, text: zh ? '第三项' : 'Third' },
  ]
}

// morph: MorphStatesDemo.vue. Connecting resolves to a check and the check opens the card; picking a
// state by hand, even mid-flight, only moves the target. Inline styles cannot carry the Vue demo's
// `:focus-visible` ring on the connect button, so it keeps the browser's own.
type MorphState = 'idle' | 'loading' | 'done' | 'card'

interface MorphShape {
  radius: number
  fill: string
  inset?: number
}

const MORPH_STATES: readonly MorphState[] = ['idle', 'loading', 'done', 'card']

const MORPH_SHAPES: Readonly<Record<MorphState, MorphShape>> = {
  idle: { radius: 12, fill: 'var(--tx-color-primary)' },
  loading: { radius: 19, fill: 'var(--tx-fill-color)' },
  done: { radius: 19, fill: 'var(--tx-color-success)' },
  card: { radius: 20, fill: 'var(--tx-fill-color-light)', inset: 12 },
}

/** When the check lands and when the card opens, in ms after connecting. */
const MORPH_FLOW = { done: 1100, card: 1900 } as const

const MORPH_GLYPH: StyleObject = {
  display: 'grid',
  placeItems: 'center',
  width: 38,
  height: 38,
  color: 'var(--tx-text-color-primary)',
}

const MORPH_STYLES = {
  demo: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 20 },
  stage: { display: 'grid', placeItems: 'center', minHeight: 112 },
  action: {
    height: 38,
    padding: '0 18px',
    border: 0,
    background: 'none',
    color: 'var(--tx-color-white)',
    font: 'inherit',
    fontSize: 14,
    fontWeight: 500,
    cursor: 'pointer',
  },
  glyph: MORPH_GLYPH,
  glyphDone: { ...MORPH_GLYPH, color: 'var(--tx-color-white)' },
  check: {
    width: 18,
    height: 18,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  },
  card: { display: 'flex', alignItems: 'center', gap: 12, width: 300 },
  // Concentric with the shape: the shape's radius less the inset it sits in.
  art: {
    flex: 'none',
    width: 48,
    height: 48,
    borderRadius: 'calc(var(--tx-morph-radius) - var(--tx-morph-inset))',
    background: 'var(--tx-color-primary)',
  },
  meta: {
    display: 'flex',
    flex: 1,
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
    fontSize: 13,
    color: 'var(--tx-text-color-secondary)',
  },
  device: { fontSize: 14, fontWeight: 600, color: 'var(--tx-text-color-primary)' },
} satisfies Record<string, StyleObject>

interface MorphCopy {
  states: Record<MorphState, string>
  picker: string
  connect: string
  connecting: string
  device: string
  detail: string
  disconnect: string
}

function morphCopy(locale: ShowcaseLocale): MorphCopy {
  return locale === 'zh'
    ? {
        states: { idle: '按钮', loading: '加载', done: '完成', card: '卡片' },
        picker: '形状状态',
        connect: '连接耳机',
        connecting: '正在连接',
        device: 'Studio Buds',
        detail: '已连接 · 电量 82%',
        disconnect: '断开',
      }
    : {
        states: { idle: 'Button', loading: 'Loading', done: 'Done', card: 'Card' },
        picker: 'Shape state',
        connect: 'Connect earbuds',
        connecting: 'Connecting',
        device: 'Studio Buds',
        detail: 'Connected · 82% battery',
        disconnect: 'Disconnect',
      }
}

function shapeLiteral(shape: MorphShape): string {
  const inset = shape.inset === undefined ? '' : `, inset: ${shape.inset}`
  return `{ radius: ${shape.radius}, fill: '${shape.fill}'${inset} }`
}

interface MorphFlow {
  timers: Array<ReturnType<typeof setTimeout>>
}

function clearMorphFlow(flow: MorphFlow): void {
  for (const timer of flow.timers)
    clearTimeout(timer)
  flow.timers = []
}

function isMorphState(value: unknown): value is MorphState {
  return MORPH_STATES.includes(value as MorphState)
}

// floating: FloatingFloatingDemo.vue. Its `class-name` layer looks are inline here, positions
// included; the component stylesheet makes every layer absolute.
function floatingCopy(locale: ShowcaseLocale) {
  return locale === 'zh'
    ? {
        chip: '指针响应',
        eyebrow: '交互层',
        title: '鼠标移动时元素会按深度缓动',
        body: '适合做轻量视差、状态卡片和背景装饰。',
      }
    : {
        chip: 'Pointer-aware',
        eyebrow: 'Interaction layer',
        title: 'Elements ease by depth as the pointer moves',
        body: 'Useful for subtle parallax, status cards, and background accents.',
      }
}

const FLOATING_BAR: StyleObject = {
  display: 'block',
  height: 8,
  borderRadius: 999,
  background: 'color-mix(in srgb, var(--tx-text-color-secondary) 18%, transparent)',
}

const FLOATING_STYLES = {
  demo: { width: 'min(100%, 560px)' },
  stage: {
    position: 'relative',
    height: 260,
    overflow: 'hidden',
    border: '1px solid var(--tx-border-color-light)',
    borderRadius: 16,
    background: 'linear-gradient(135deg, color-mix(in srgb, var(--tx-color-primary) 8%, transparent), transparent 54%), var(--tx-bg-color)',
  },
  rail: {
    right: 32,
    bottom: 28,
    width: 190,
    padding: 14,
    border: '1px solid color-mix(in srgb, var(--tx-border-color-light) 70%, transparent)',
    borderRadius: 14,
    background: 'color-mix(in srgb, var(--tx-fill-color-light) 86%, transparent)',
  },
  bar: FLOATING_BAR,
  barMid: { ...FLOATING_BAR, marginTop: 10, width: '72%' },
  barShort: { ...FLOATING_BAR, marginTop: 10, width: '46%' },
  chip: {
    right: 44,
    top: 44,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    padding: '8px 11px',
    border: '1px solid color-mix(in srgb, var(--tx-color-primary) 24%, transparent)',
    borderRadius: 999,
    background: 'color-mix(in srgb, var(--tx-bg-color-overlay) 92%, transparent)',
    color: 'var(--tx-color-primary)',
    fontSize: 12,
    fontWeight: 700,
    boxShadow: 'var(--tx-box-shadow-light, 0 10px 28px rgba(15, 23, 42, 0.10))',
  },
  panel: {
    left: 'clamp(24px, 18%, 96px)',
    top: 78,
    width: 'min(78%, 360px)',
    padding: 20,
    border: '1px solid color-mix(in srgb, var(--tx-border-color-light) 80%, transparent)',
    borderRadius: 16,
    background: 'color-mix(in srgb, var(--tx-bg-color-overlay) 88%, transparent)',
    boxShadow: 'var(--tx-box-shadow-light, 0 12px 34px rgba(15, 23, 42, 0.12))',
  },
  eyebrow: { marginBottom: 10, color: 'var(--tx-color-primary)', fontSize: 12, fontWeight: 700 },
  title: { display: 'block', color: 'var(--tx-text-color-primary)', fontSize: 16, lineHeight: 1.45 },
  body: { display: 'block', marginTop: 8, color: 'var(--tx-text-color-secondary)', fontSize: 13, lineHeight: 1.6 },
} satisfies Record<string, StyleObject>

export const PRO_REACT_MOTION_SHOWCASES: Readonly<Record<ProReactMotionShowcaseId, ReactShowcasePart>> = {
  stagger: {
    reactCode: (locale) => {
      const rows = staggerItems(locale)
        .map(item => `  { id: ${item.id}, text: '${item.text}' },`)
        .join('\n')
      return `import { TxStagger } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const items = [
${rows}
]

export function Demo() {
  return (
    <TxStagger tag="div" delayStep={30} duration={180}>
      {items.map(item => <div key={item.id}>{item.text}</div>)}
    </TxStagger>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxStagger = pickReactComponent(TuffexReact, 'TxStagger')
      const items = staggerItems(locale)
      function Demo() {
        return React.createElement(
          TxStagger,
          { tag: 'div', delayStep: 30, duration: 180 },
          items.map(item => React.createElement('div', { key: item.id }, item.text)),
        )
      }
      return React.createElement(Demo)
    },
  },

  morph: {
    reactCode: (locale) => {
      const copy = morphCopy(locale)
      const labels = MORPH_STATES.map(name => `${name}: '${copy.states[name]}'`).join(', ')
      const shapes = MORPH_STATES.map(name => `  ${name}: ${shapeLiteral(MORPH_SHAPES[name])},`).join('\n')
      return `import type { CSSProperties } from 'react'
import { useEffect, useState } from 'react'
import { TxButton, TxFlatRadio, TxFlatRadioItem, TxMorph, TxSpinner } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

type State = 'idle' | 'loading' | 'done' | 'card'

const STATES: State[] = ['idle', 'loading', 'done', 'card']
const LABELS: Record<State, string> = { ${labels} }
const SHAPES: Record<State, { radius: number, fill: string, inset?: number }> = {
${shapes}
}

${stylesTable(MORPH_STYLES)}

interface Flow {
  timers: ReturnType<typeof setTimeout>[]
}

function clearFlow(flow: Flow) {
  flow.timers.forEach(clearTimeout)
  flow.timers = []
}

function isState(value: unknown): value is State {
  return STATES.includes(value as State)
}

export function Demo() {
  const [state, setState] = useState<State>('idle')
  const [flow] = useState<Flow>(() => ({ timers: [] }))
  const shape = SHAPES[state]

  useEffect(() => () => clearFlow(flow), [flow])

  // The real flow: connecting resolves to a check, the check opens the card.
  function connect() {
    clearFlow(flow)
    setState('loading')
    flow.timers.push(setTimeout(() => setState('done'), ${MORPH_FLOW.done}))
    flow.timers.push(setTimeout(() => setState('card'), ${MORPH_FLOW.card}))
  }

  // Picking a state by hand, even mid-flight, only moves the target.
  function pick(next: unknown) {
    if (!isState(next))
      return
    clearFlow(flow)
    setState(next)
  }

  return (
    <div style={styles.demo}>
      <TxFlatRadio value={state} size="sm" aria-label="${copy.picker}" onChange={pick}>
        {STATES.map(name => <TxFlatRadioItem key={name} value={name} label={LABELS[name]} />)}
      </TxFlatRadio>

      <div style={styles.stage}>
        <TxMorph morphKey={state} radius={shape.radius} fill={shape.fill} inset={shape.inset}>
          {state === 'idle' && (
            <button type="button" style={styles.action} onClick={connect}>
              ${copy.connect}
            </button>
          )}
          {state === 'loading' && (
            <div style={styles.glyph}>
              <TxSpinner size={18} label="${copy.connecting}" />
            </div>
          )}
          {state === 'done' && (
            <div style={styles.glyphDone}>
              <svg viewBox="0 0 24 24" aria-hidden="true" style={styles.check}>
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </div>
          )}
          {state === 'card' && (
            <div style={styles.card}>
              <div aria-hidden="true" style={styles.art} />
              <div style={styles.meta}>
                <strong style={styles.device}>${copy.device}</strong>
                <span>${copy.detail}</span>
              </div>
              <TxButton size="sm" variant="flat" onClick={() => pick('idle')}>
                ${copy.disconnect}
              </TxButton>
            </div>
          )}
        </TxMorph>
      </div>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const TxFlatRadio = pickReactComponent(TuffexReact, 'TxFlatRadio')
      const TxFlatRadioItem = pickReactComponent(TuffexReact, 'TxFlatRadioItem')
      const TxMorph = pickReactComponent(TuffexReact, 'TxMorph')
      const TxSpinner = pickReactComponent(TuffexReact, 'TxSpinner')
      const copy = morphCopy(locale)
      const styles = MORPH_STYLES
      function Demo() {
        const [state, setState] = React.useState<MorphState>('idle')
        // Made once, so the flow's timers outlive a render; this API has no refs.
        const [flow] = React.useState<MorphFlow>(() => ({ timers: [] }))
        const shape = MORPH_SHAPES[state]

        function connect() {
          clearMorphFlow(flow)
          setState('loading')
          flow.timers.push(setTimeout(() => setState('done'), MORPH_FLOW.done))
          flow.timers.push(setTimeout(() => setState('card'), MORPH_FLOW.card))
        }

        function pick(next: unknown) {
          if (!isMorphState(next))
            return
          clearMorphFlow(flow)
          setState(next)
        }

        function content(): unknown {
          if (state === 'idle')
            return React.createElement('button', { type: 'button', style: styles.action, onClick: connect }, copy.connect)
          if (state === 'loading') {
            return React.createElement(
              'div',
              { style: styles.glyph },
              React.createElement(TxSpinner, { size: 18, label: copy.connecting }),
            )
          }
          if (state === 'done') {
            return React.createElement(
              'div',
              { style: styles.glyphDone },
              React.createElement(
                'svg',
                { 'viewBox': '0 0 24 24', 'aria-hidden': 'true', 'style': styles.check },
                React.createElement('path', { d: 'M5 12.5l4.5 4.5L19 7.5' }),
              ),
            )
          }
          return React.createElement(
            'div',
            { style: styles.card },
            React.createElement('div', { 'aria-hidden': 'true', 'style': styles.art }),
            React.createElement(
              'div',
              { style: styles.meta },
              React.createElement('strong', { style: styles.device }, copy.device),
              React.createElement('span', null, copy.detail),
            ),
            React.createElement(TxButton, { size: 'sm', variant: 'flat', onClick: () => pick('idle') }, copy.disconnect),
          )
        }

        return React.createElement(
          'div',
          { style: styles.demo },
          React.createElement(
            TxFlatRadio,
            { 'value': state, 'size': 'sm', 'aria-label': copy.picker, 'onChange': pick },
            MORPH_STATES.map(name => React.createElement(TxFlatRadioItem, { key: name, value: name, label: copy.states[name] })),
          ),
          React.createElement(
            'div',
            { style: styles.stage },
            React.createElement(
              TxMorph,
              { morphKey: state, radius: shape.radius, fill: shape.fill, inset: shape.inset },
              content(),
            ),
          ),
        )
      }
      return React.createElement(Demo)
    },
  },

  floating: {
    reactCode: (locale) => {
      const copy = floatingCopy(locale)
      return `import type { CSSProperties } from 'react'
import { TxFloating, TxFloatingElement } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

${stylesTable(FLOATING_STYLES)}

export function Demo() {
  return (
    <div style={styles.demo}>
      <TxFloating style={styles.stage} sensitivity={0.55} easingFactor={0.08}>
        <TxFloatingElement depth={-0.06} style={styles.rail}>
          <span style={styles.bar} />
          <span style={styles.barMid} />
          <span style={styles.barShort} />
        </TxFloatingElement>
        <TxFloatingElement depth={0.14} style={styles.chip}>
          <span className="i-carbon-pointer-text" />
          ${copy.chip}
        </TxFloatingElement>
        <TxFloatingElement depth={0.04} style={styles.panel}>
          <div style={styles.eyebrow}>${copy.eyebrow}</div>
          <strong style={styles.title}>${copy.title}</strong>
          <span style={styles.body}>${copy.body}</span>
        </TxFloatingElement>
      </TxFloating>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxFloating = pickReactComponent(TuffexReact, 'TxFloating')
      const TxFloatingElement = pickReactComponent(TuffexReact, 'TxFloatingElement')
      const copy = floatingCopy(locale)
      const styles = FLOATING_STYLES
      function Demo() {
        return React.createElement(
          'div',
          { style: styles.demo },
          React.createElement(
            TxFloating,
            { style: styles.stage, sensitivity: 0.55, easingFactor: 0.08 },
            React.createElement(
              TxFloatingElement,
              { depth: -0.06, style: styles.rail },
              React.createElement('span', { style: styles.bar }),
              React.createElement('span', { style: styles.barMid }),
              React.createElement('span', { style: styles.barShort }),
            ),
            React.createElement(
              TxFloatingElement,
              { depth: 0.14, style: styles.chip },
              React.createElement('span', { className: 'i-carbon-pointer-text' }),
              copy.chip,
            ),
            React.createElement(
              TxFloatingElement,
              { depth: 0.04, style: styles.panel },
              React.createElement('div', { style: styles.eyebrow }, copy.eyebrow),
              React.createElement('strong', { style: styles.title }, copy.title),
              React.createElement('span', { style: styles.body }, copy.body),
            ),
          ),
        )
      }
      return React.createElement(Demo)
    },
  },
}
