import type { ReactShowcasePart, ShowcaseLocale } from './types'
import { pickReactComponent } from './types'

export type ProReactTextShowcaseId
  = | 'signal-meter'
    | 'keyframe-stroke-text'
    | 'fusion'
    | 'tuff-logo-stroke'
    | 'text-transformer'

// Values below mirror the Vue docs demos for the same components.

function signalLevels(locale: ShowcaseLocale) {
  const zh = locale === 'zh'
  return [
    { value: 3, tone: 'var(--tx-bui-green)', label: zh ? '高置信' : 'High confidence' },
    { value: 2, tone: 'var(--tx-bui-orange)', label: zh ? '需要复核' : 'Needs review' },
    { value: 1, tone: 'var(--tx-bui-red)', label: zh ? '证据薄弱' : 'Weak evidence' },
    { value: 0, tone: 'var(--tx-bui-ink-3)', label: zh ? '无信号' : 'No signal' },
  ]
}

function strokeFillText(locale: ShowcaseLocale): string {
  return locale === 'zh' ? '描边 + 填充' : 'Stroke + Fill'
}

function fusionCopy(locale: ShowcaseLocale) {
  return locale === 'zh'
    ? { toggle: '切换', hint: '点击按钮，或把指针移到融合区域上' }
    : { toggle: 'Toggle', hint: 'Click button or hover the fusion area' }
}

const FUSION_BACKDROP = 'radial-gradient(120% 120% at 20% 30%, rgba(20, 90, 130, 0.95), rgba(10, 30, 80, 0.95))'
const BLOB_A = 'hsla(256, 65%, 60%, 0.76)'
const BLOB_B = 'hsla(77, 100%, 55%, 0.78)'
const PILL_PRIMARY = 'color-mix(in srgb, var(--tx-color-primary, #409eff) 66%, rgba(255, 255, 255, 0.20))'
const PILL_SUCCESS = 'color-mix(in srgb, var(--tx-color-success, #67c23a) 66%, rgba(255, 255, 255, 0.20))'

function logoModes(locale: ShowcaseLocale) {
  const zh = locale === 'zh'
  return [
    { mode: 'once', label: zh ? 'once / 入场一次' : 'once' },
    { mode: 'breathe', label: zh ? 'breathe / 循环呼吸' : 'breathe' },
    { mode: 'hover', label: zh ? 'hover / 悬停触发' : 'hover me' },
  ]
}

function transformerCopy(locale: ShowcaseLocale) {
  return locale === 'zh'
    ? { idle: '你好，世界', accent: '强调文案', toggle: '切换', duration: '时长 (ms)', blur: '模糊 (px)', current: '当前文本：' }
    : { idle: 'Hello world', accent: 'Accent copy', toggle: 'Toggle', duration: 'duration (ms)', blur: 'blur (px)', current: 'text: ' }
}

export const PRO_REACT_TEXT_SHOWCASES: Readonly<Record<ProReactTextShowcaseId, ReactShowcasePart>> = {
  'signal-meter': {
    reactCode: (locale) => {
      const rows = signalLevels(locale)
        .map(level => `  { value: ${level.value}, tone: '${level.tone}', label: '${level.label}' },`)
        .join('\n')
      return `import { TxSignalMeter } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const LEVELS = [
${rows}
]

export function Demo() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {LEVELS.map(level => (
        <div key={level.label} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <TxSignalMeter value={level.value} tone={level.tone} label={level.label} />
          <span style={{ fontSize: 12.5, color: 'var(--tx-text-color-secondary)' }}>{level.label}</span>
        </div>
      ))}
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxSignalMeter = pickReactComponent(TuffexReact, 'TxSignalMeter')
      const levels = signalLevels(locale)
      function Demo() {
        return React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          levels.map(level => React.createElement(
            'div',
            { key: level.label, style: { display: 'flex', alignItems: 'center', gap: '10px' } },
            React.createElement(TxSignalMeter, { value: level.value, tone: level.tone, label: level.label }),
            React.createElement(
              'span',
              { style: { fontSize: '12.5px', color: 'var(--tx-text-color-secondary)' } },
              level.label,
            ),
          )),
        )
      }
      return React.createElement(Demo)
    },
  },

  'keyframe-stroke-text': {
    reactCode: locale => `import { TxKeyframeStrokeText } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function Demo() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <TxKeyframeStrokeText text="TuffEx" fontSize={56} />
      <TxKeyframeStrokeText
        text="${strokeFillText(locale)}"
        strokeColor="#0ea5e9"
        fillColor="#0f172a"
        durationMs={2400}
        strokeWidth={1.8}
        fontSize={42}
        fontWeight={600}
      />
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxKeyframeStrokeText = pickReactComponent(TuffexReact, 'TxKeyframeStrokeText')
      function Demo() {
        return React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '18px' } },
          React.createElement(TxKeyframeStrokeText, { text: 'TuffEx', fontSize: 56 }),
          React.createElement(TxKeyframeStrokeText, {
            text: strokeFillText(locale),
            strokeColor: '#0ea5e9',
            fillColor: '#0f172a',
            durationMs: 2400,
            strokeWidth: 1.8,
            fontSize: 42,
            fontWeight: 600,
          }),
        )
      }
      return React.createElement(Demo)
    },
  },

  'fusion': {
    reactCode: (locale) => {
      const copy = fusionCopy(locale)
      return `import { useState } from 'react'
import { TxButton, TxFusion } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const blob = (size: number, background: string) => (
  <div style={{ width: size, height: size, borderRadius: 999, background }} />
)

const pill = (background: string) => (
  <div style={{ width: 92, height: 56, borderRadius: 999, background, boxShadow: '0 18px 42px rgba(0, 0, 0, 0.14)' }} />
)

export function Demo() {
  const [active, setActive] = useState(false)
  return (
    <div style={{ display: 'grid', gap: 12, width: '100%', maxWidth: 520 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <TxButton variant="primary" size="sm" onClick={() => setActive(value => !value)}>
          ${copy.toggle}
        </TxButton>
        <span style={{ fontSize: 12, color: 'var(--tx-text-color-secondary)' }}>${copy.hint}</span>
      </div>
      <div
        style={{
          height: 320,
          borderRadius: 16,
          background: '${FUSION_BACKDROP}',
          display: 'grid',
          placeItems: 'center',
          overflow: 'hidden',
        }}
      >
        <TxFusion
          active={active}
          onChange={setActive}
          trigger="hover"
          gap={240}
          blur={19}
          alpha={29}
          alphaOffset={-10}
          a={blob(260, '${BLOB_A}')}
          b={blob(110, '${BLOB_B}')}
        />
      </div>
      <TxFusion
        trigger="click"
        direction="y"
        gap={46}
        blur={19}
        alpha={29}
        alphaOffset={-10}
        a={pill('${PILL_PRIMARY}')}
        b={pill('${PILL_SUCCESS}')}
      />
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const TxFusion = pickReactComponent(TuffexReact, 'TxFusion')
      const copy = fusionCopy(locale)
      const blob = (size: number, background: string) => React.createElement('div', {
        style: { width: `${size}px`, height: `${size}px`, borderRadius: '999px', background },
      })
      const pill = (background: string) => React.createElement('div', {
        style: { width: '92px', height: '56px', borderRadius: '999px', background, boxShadow: '0 18px 42px rgba(0, 0, 0, 0.14)' },
      })
      function Demo() {
        const [active, setActive] = React.useState(false)
        return React.createElement(
          'div',
          { style: { display: 'grid', gap: '12px', width: '100%', maxWidth: '520px' } },
          React.createElement(
            'div',
            { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
            React.createElement(
              TxButton,
              { variant: 'primary', size: 'sm', onClick: () => setActive(value => !value) },
              copy.toggle,
            ),
            React.createElement('span', { style: { fontSize: '12px', color: 'var(--tx-text-color-secondary)' } }, copy.hint),
          ),
          React.createElement(
            'div',
            {
              style: {
                height: '320px',
                borderRadius: '16px',
                background: FUSION_BACKDROP,
                display: 'grid',
                placeItems: 'center',
                overflow: 'hidden',
              },
            },
            React.createElement(TxFusion, {
              active,
              onChange: setActive,
              trigger: 'hover',
              gap: 240,
              blur: 19,
              alpha: 29,
              alphaOffset: -10,
              a: blob(260, BLOB_A),
              b: blob(110, BLOB_B),
            }),
          ),
          React.createElement(TxFusion, {
            trigger: 'click',
            direction: 'y',
            gap: 46,
            blur: 19,
            alpha: 29,
            alphaOffset: -10,
            a: pill(PILL_PRIMARY),
            b: pill(PILL_SUCCESS),
          }),
        )
      }
      return React.createElement(Demo)
    },
  },

  'tuff-logo-stroke': {
    reactCode: (locale) => {
      const rows = logoModes(locale)
        .map(item => `  { mode: '${item.mode}', label: '${item.label}' },`)
        .join('\n')
      return `import { TxTuffLogoStroke } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const MODES = [
${rows}
] as const

export function Demo() {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 18 }}>
      {MODES.map(item => (
        <div key={item.mode} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
          <TxTuffLogoStroke size={84} mode={item.mode} />
          <span style={{ fontSize: 12, opacity: 0.72 }}>{item.label}</span>
        </div>
      ))}
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxTuffLogoStroke = pickReactComponent(TuffexReact, 'TxTuffLogoStroke')
      const modes = logoModes(locale)
      function Demo() {
        return React.createElement(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '18px' } },
          modes.map(item => React.createElement(
            'div',
            { key: item.mode, style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' } },
            React.createElement(TxTuffLogoStroke, { size: 84, mode: item.mode }),
            React.createElement('span', { style: { fontSize: '12px', opacity: 0.72 } }, item.label),
          )),
        )
      }
      return React.createElement(Demo)
    },
  },

  'text-transformer': {
    reactCode: (locale) => {
      const copy = transformerCopy(locale)
      return `import { useState } from 'react'
import { TxButton, TxSlider, TxTextTransformer } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const caption = { fontSize: 12, opacity: 0.72, marginBottom: 6 }

export function Demo() {
  const [accent, setAccent] = useState(false)
  const [durationMs, setDurationMs] = useState(280)
  const [blurPx, setBlurPx] = useState(10)
  const text = accent ? '${copy.accent}' : '${copy.idle}'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <TxButton size="sm" variant="secondary" onClick={() => setAccent(value => !value)}>
          ${copy.toggle}
        </TxButton>
        <div style={{ width: 220 }}>
          <div style={caption}>${copy.duration}</div>
          <TxSlider value={durationMs} onChange={setDurationMs} min={120} max={720} step={10} showValue ariaLabel="${copy.duration}" />
        </div>
        <div style={{ width: 220 }}>
          <div style={caption}>${copy.blur}</div>
          <TxSlider value={blurPx} onChange={setBlurPx} min={0} max={24} step={1} showValue ariaLabel="${copy.blur}" />
        </div>
      </div>
      <div style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.4 }}>
        <TxTextTransformer
          mode="fade"
          text={text}
          durationMs={durationMs}
          blurPx={blurPx}
          style={{ color: accent ? 'var(--tx-color-primary)' : 'var(--tx-text-color-primary)' }}
        />
      </div>
      <div style={{ fontSize: 12, opacity: 0.75 }}>${copy.current}{text}</div>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const TxSlider = pickReactComponent(TuffexReact, 'TxSlider')
      const TxTextTransformer = pickReactComponent(TuffexReact, 'TxTextTransformer')
      const copy = transformerCopy(locale)
      const caption = { fontSize: '12px', opacity: 0.72, marginBottom: '6px' }
      function Demo() {
        const [accent, setAccent] = React.useState(false)
        const [durationMs, setDurationMs] = React.useState(280)
        const [blurPx, setBlurPx] = React.useState(10)
        const text = accent ? copy.accent : copy.idle
        return React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' } },
            React.createElement(
              TxButton,
              { size: 'sm', variant: 'secondary', onClick: () => setAccent(value => !value) },
              copy.toggle,
            ),
            React.createElement(
              'div',
              { style: { width: '220px' } },
              React.createElement('div', { style: caption }, copy.duration),
              React.createElement(TxSlider, {
                value: durationMs,
                onChange: setDurationMs,
                min: 120,
                max: 720,
                step: 10,
                showValue: true,
                ariaLabel: copy.duration,
              }),
            ),
            React.createElement(
              'div',
              { style: { width: '220px' } },
              React.createElement('div', { style: caption }, copy.blur),
              React.createElement(TxSlider, {
                value: blurPx,
                onChange: setBlurPx,
                min: 0,
                max: 24,
                step: 1,
                showValue: true,
                ariaLabel: copy.blur,
              }),
            ),
          ),
          React.createElement(
            'div',
            { style: { fontSize: '14px', fontWeight: 600, lineHeight: 1.4 } },
            React.createElement(TxTextTransformer, {
              mode: 'fade',
              text,
              durationMs,
              blurPx,
              style: { color: accent ? 'var(--tx-color-primary)' : 'var(--tx-text-color-primary)' },
            }),
          ),
          React.createElement('div', { style: { fontSize: '12px', opacity: 0.75 } }, `${copy.current}${text}`),
        )
      }
      return React.createElement(Demo)
    },
  },
}
