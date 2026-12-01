import type { ReactShowcasePart, ShowcaseLocale } from './types'
import { pickReactComponent } from './types'

// React showcases for the Pro layout primitives. Each one follows the component's Vue docs demo
// (`app/components/content/demos/<Name>*Demo.vue`); the TSX snippet is generated from the same
// copy and style objects the live render uses, so the two cannot drift apart. Colours come from
// `--tx-*` tokens only.

export type ProReactLayoutShowcaseId = 'virtual-list' | 'resize-box' | 'auto-sizer'

type StyleObject = Record<string, string | number>

function formatValue(value: string | number): string {
  return typeof value === 'number' ? String(value) : `'${value}'`
}

/** `{ a: 1, b: 'x' }` on one line, for a `style={…}` attribute. */
function inlineStyle(style: StyleObject): string {
  return `{ ${Object.entries(style).map(([key, value]) => `${key}: ${formatValue(value)}`).join(', ')} }`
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

const STACK_STYLE: StyleObject = { display: 'flex', flexDirection: 'column', gap: 12 }
const READOUT_STYLE: StyleObject = { color: 'var(--tx-text-color-secondary)', fontSize: 12 }

// virtual-list: VirtualListVirtualListDemo.vue, plus a readout of what `onScroll` reports.
const VIRTUAL_LIST_ROW_STYLE: StyleObject = { padding: '6px 12px', width: '100%' }

interface VirtualListRange {
  startIndex: number
  endIndex: number
}

interface VirtualListCopy {
  prefix: string
  idle: string
  /** The readout split where its three numbers go: first row, last row, total. */
  range: [string, string, string, string]
}

function virtualListCopy(locale: ShowcaseLocale): VirtualListCopy {
  return locale === 'zh'
    ? { prefix: '项目', idle: '滚动列表，查看当前渲染的范围', range: ['正在渲染第 ', '–', ' 项，共 ', ' 项'] }
    : { prefix: 'Item', idle: 'Scroll the list to see which rows are rendered', range: ['Rendering items ', '–', ' of ', ''] }
}

// resize-box: ResizeBoxResizeBoxDemo.vue. Its scoped classes become the style table below; the
// phone-width media query has no inline equivalent and is left out.
type ResizeLifecycle = 'idle' | 'resizing' | 'settled' | 'snapped'

const RESIZE_STYLES = {
  page: { display: 'grid', width: '100%', minWidth: 0, gap: 14 },
  controls: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'end',
    gap: '12px 20px',
    paddingBottom: 14,
    borderBottom: '1px solid color-mix(in srgb, var(--tx-border-color) 72%, transparent)',
  },
  controlGroup: { display: 'grid', gap: 6 },
  label: { color: 'var(--tx-text-color-secondary)', fontSize: 12 },
  segments: { display: 'flex', flexWrap: 'wrap', gap: 6 },
  segmentButton: { minHeight: 36 },
  switchRow: { display: 'inline-flex', minHeight: 44, alignItems: 'center', gap: 8 },
  status: {
    display: 'flex',
    minWidth: 0,
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px 14px',
    color: 'var(--tx-text-color-secondary)',
    fontSize: 12,
  },
  statusTitle: { color: 'var(--tx-text-color-primary)' },
  statusCode: { maxWidth: '100%', overflowWrap: 'anywhere' },
  dot: { width: 8, height: 8, flex: '0 0 8px', borderRadius: '50%' },
  stage: {
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    minHeight: 292,
    overflow: 'hidden',
    padding: 18,
    border: '1px solid color-mix(in srgb, var(--tx-border-color) 76%, transparent)',
    borderRadius: 8,
    background: 'color-mix(in srgb, var(--tx-bg-color-page) 94%, var(--tx-color-primary) 6%)',
  },
  preview: {
    border: '1px solid color-mix(in srgb, var(--tx-color-primary) 48%, var(--tx-border-color))',
    borderRadius: 8,
    background: 'var(--tx-bg-color-overlay)',
    boxShadow: '0 8px 24px color-mix(in srgb, var(--tx-text-color-primary) 10%, transparent)',
  },
  content: {
    boxSizing: 'border-box',
    display: 'grid',
    width: 360,
    maxWidth: 'calc(100vw - 72px)',
    minHeight: 214,
    gap: 10,
    padding: 18,
  },
  eyebrow: { color: 'var(--tx-color-primary)', fontSize: 11, fontWeight: 700 },
  title: { color: 'var(--tx-text-color-primary)', fontSize: 16 },
  metric: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    color: 'var(--tx-text-color-secondary)',
    fontSize: 12,
  },
  value: { color: 'var(--tx-text-color-primary)', whiteSpace: 'nowrap' },
  ready: { color: 'var(--tx-color-success)', whiteSpace: 'nowrap' },
  overflowMarker: {
    width: 'max-content',
    maxWidth: 340,
    marginTop: 8,
    padding: '8px 10px',
    border: '1px solid color-mix(in srgb, var(--tx-color-warning) 34%, transparent)',
    color: 'var(--tx-text-color-secondary)',
    background: 'color-mix(in srgb, var(--tx-color-warning) 10%, transparent)',
    fontSize: 12,
    whiteSpace: 'nowrap',
  },
} satisfies Record<string, StyleObject>

const RESIZE_DOT_COLORS: Record<ResizeLifecycle, string> = {
  idle: 'var(--tx-text-color-secondary)',
  resizing: 'var(--tx-color-primary)',
  settled: 'var(--tx-color-success)',
  snapped: 'var(--tx-color-warning)',
}

const RESIZE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

interface ResizeBoxCopy {
  size: string
  compact: string
  expanded: string
  disabled: string
  clip: string
  lifecycle: string
  starts: string
  ends: string
  status: Record<ResizeLifecycle, string>
  panel: string
  release: string
  checks: string
  ready: string
  queued: string
  overflow: string
}

function resizeBoxCopy(locale: ShowcaseLocale): ResizeBoxCopy {
  const zh = locale === 'zh'
  return {
    size: zh ? '尺寸' : 'Size',
    compact: zh ? '紧凑' : 'Compact',
    expanded: zh ? '展开' : 'Expanded',
    disabled: zh ? '禁用动画' : 'Disable motion',
    clip: zh ? '裁剪溢出' : 'Clip overflow',
    lifecycle: zh ? '生命周期' : 'Lifecycle',
    starts: zh ? '开始' : 'Starts',
    ends: zh ? '结束' : 'Ends',
    status: {
      idle: zh ? '等待' : 'Idle',
      resizing: zh ? '调整中' : 'Resizing',
      settled: zh ? '已完成' : 'Settled',
      snapped: zh ? '即时跳变' : 'Snapped',
    },
    panel: zh ? '部署概览' : 'Deployment overview',
    release: zh ? '候选版本' : 'Release candidate',
    checks: zh ? '检查项' : 'Checks',
    ready: zh ? '已就绪' : 'Ready',
    queued: zh ? '等待发布' : 'Queued',
    overflow: zh ? '紧凑尺寸下的溢出内容' : 'Overflow content beyond the compact target',
  }
}

function resizeTarget(expanded: boolean): { width: string, height: number } {
  return expanded ? { width: 'min(420px, 100%)', height: 244 } : { width: 'min(220px, 100%)', height: 132 }
}

// auto-sizer: AutoSizerAutoSizerHeightDemo.vue. The Vue demo shows English copy in both locales;
// this one translates it for zh. `overflow: hidden` is inline because the default `overflow-hidden`
// outer class is a host utility the React package does not ship.
type AutoSizerTab = 'a' | 'b'

/** The part of the TxAutoSizer handle the demo calls. */
interface AutoSizerHandleLike {
  action: (fn: () => void) => Promise<unknown>
}

const AUTO_FRAME_STYLE: StyleObject = { width: 420, maxWidth: '100%' }
const AUTO_TABS_STYLE: StyleObject = { display: 'flex', gap: 8, marginBottom: 12 }
const AUTO_SIZER_STYLE: StyleObject = {
  border: '1px solid var(--tx-border-color)',
  borderRadius: 12,
  padding: 12,
  overflow: 'hidden',
}
const AUTO_TITLE_STYLE: StyleObject = { fontWeight: 600, marginBottom: 8 }
const AUTO_SHORT_STYLE: StyleObject = { color: 'var(--tx-text-color-secondary)' }
const AUTO_LONG_STYLE: StyleObject = { color: 'var(--tx-text-color-secondary)', lineHeight: 1.6 }
const AUTO_GAP_STYLE: StyleObject = { height: 24 }

interface AutoSizerCopy {
  tabA: string
  tabB: string
  short: string
  long: string
  more: string
  comment: string
}

function autoSizerCopy(locale: ShowcaseLocale): AutoSizerCopy {
  const zh = locale === 'zh'
  const repeat = (text: string, times: number) => Array.from({ length: times }, () => text).join(zh ? '' : ' ')
  return {
    tabA: zh ? '标签 A' : 'Tab A',
    tabB: zh ? '标签 B' : 'Tab B',
    short: zh ? '简短内容。' : 'Short content.',
    long: repeat(zh ? '较长的内容。' : 'Long content.', 6),
    more: repeat(zh ? '更多行。' : 'More lines.', 3),
    comment: zh
      ? 'action() 让盒子从旧高度过渡到新标签页的高度'
      : 'action() tweens the box from the old height to the one the new tab takes',
  }
}

export const PRO_REACT_LAYOUT_SHOWCASES: Readonly<Record<ProReactLayoutShowcaseId, ReactShowcasePart>> = {
  'virtual-list': {
    reactCode: (locale) => {
      const copy = virtualListCopy(locale)
      const [lead, dash, total, tail] = copy.range
      return `import { useState } from 'react'
import { TxVirtualList, type TxVirtualListScrollPayload } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

const items = Array.from({ length: 100 }, (_, index) => \`${copy.prefix} \${index + 1}\`)

export function Demo() {
  const [range, setRange] = useState<TxVirtualListScrollPayload | null>(null)

  return (
    <div style={${inlineStyle(STACK_STYLE)}}>
      <TxVirtualList
        items={items}
        itemHeight={36}
        height="240px"
        renderItem={({ item, index }) => (
          <div style={${inlineStyle(VIRTUAL_LIST_ROW_STYLE)}}>
            {index + 1}. {item}
          </div>
        )}
        onScroll={setRange}
      />
      <span style={${inlineStyle(READOUT_STYLE)}}>
        {range
          ? <>${lead}{range.startIndex + 1}${dash}{range.endIndex}${total}{items.length}${tail}</>
          : '${copy.idle}'}
      </span>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxVirtualList = pickReactComponent(TuffexReact, 'TxVirtualList')
      const copy = virtualListCopy(locale)
      const [lead, dash, total, tail] = copy.range
      const items = Array.from({ length: 100 }, (_, index) => `${copy.prefix} ${index + 1}`)

      function Demo() {
        const [range, setRange] = React.useState<VirtualListRange | null>(null)
        return React.createElement(
          'div',
          { style: STACK_STYLE },
          React.createElement(TxVirtualList, {
            items,
            itemHeight: 36,
            height: '240px',
            renderItem: ({ item, index }: { item: string, index: number }) =>
              React.createElement('div', { style: VIRTUAL_LIST_ROW_STYLE }, `${index + 1}. ${item}`),
            onScroll: (next: VirtualListRange) => setRange(next),
          }),
          React.createElement(
            'span',
            { style: READOUT_STYLE },
            range ? `${lead}${range.startIndex + 1}${dash}${range.endIndex}${total}${items.length}${tail}` : copy.idle,
          ),
        )
      }

      return React.createElement(Demo)
    },
  },

  'resize-box': {
    reactCode: (locale) => {
      const copy = resizeBoxCopy(locale)
      const compact = resizeTarget(false)
      const expanded = resizeTarget(true)
      return `import type { CSSProperties } from 'react'
import { useState } from 'react'
import { TxButton, TxResizeBox, TxSwitch } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

type Lifecycle = 'idle' | 'resizing' | 'settled' | 'snapped'

const statusLabels: Record<Lifecycle, string> = ${objectLiteral(copy.status)}

const dotColors: Record<Lifecycle, string> = ${objectLiteral(RESIZE_DOT_COLORS)}

${stylesTable(RESIZE_STYLES)}

export function Demo() {
  const [expanded, setExpandedState] = useState(false)
  const [disabled, setDisabled] = useState(false)
  const [clip, setClip] = useState(true)
  const [lifecycle, setLifecycle] = useState<Lifecycle>('idle')
  const [starts, setStarts] = useState(0)
  const [ends, setEnds] = useState(0)

  const width = expanded ? '${expanded.width}' : '${compact.width}'
  const height = expanded ? ${expanded.height} : ${compact.height}

  function setExpanded(value: boolean) {
    if (expanded === value)
      return
    setExpandedState(value)
    // A disabled box snaps and reports nothing, so the readout says so itself.
    if (disabled)
      setLifecycle('snapped')
  }

  return (
    <div style={styles.page}>
      <div style={styles.controls}>
        <div style={styles.controlGroup}>
          <span style={styles.label}>${copy.size}</span>
          <div role="group" aria-label="${copy.size}" style={styles.segments}>
            <TxButton
              size="sm"
              variant={expanded ? 'ghost' : 'primary'}
              aria-pressed={!expanded}
              style={styles.segmentButton}
              onClick={() => setExpanded(false)}
            >
              ${copy.compact}
            </TxButton>
            <TxButton
              size="sm"
              variant={expanded ? 'primary' : 'ghost'}
              aria-pressed={expanded}
              style={styles.segmentButton}
              onClick={() => setExpanded(true)}
            >
              ${copy.expanded}
            </TxButton>
          </div>
        </div>

        <label style={styles.switchRow}>
          <span style={styles.label}>${copy.disabled}</span>
          <TxSwitch checked={disabled} ariaLabel="${copy.disabled}" onChange={setDisabled} />
        </label>

        <label style={styles.switchRow}>
          <span style={styles.label}>${copy.clip}</span>
          <TxSwitch checked={clip} ariaLabel="${copy.clip}" onChange={setClip} />
        </label>
      </div>

      <div role="status" aria-live="polite" aria-atomic="true" style={styles.status}>
        <span aria-hidden="true" style={{ ...styles.dot, background: dotColors[lifecycle] }} />
        <strong style={styles.statusTitle}>${copy.lifecycle}: {statusLabels[lifecycle]}</strong>
        <span>${copy.starts} {starts}</span>
        <span>${copy.ends} {ends}</span>
        <code style={styles.statusCode}>{width} x {height}px</code>
      </div>

      <div style={styles.stage}>
        <TxResizeBox
          as="section"
          width={width}
          height={height}
          duration={360}
          easing="${RESIZE_EASING}"
          disabled={disabled}
          clip={clip}
          style={styles.preview}
          onResizeStart={() => {
            setStarts(count => count + 1)
            setLifecycle('resizing')
          }}
          onResizeEnd={() => {
            setEnds(count => count + 1)
            setLifecycle('settled')
          }}
        >
          <div style={styles.content}>
            <span style={styles.eyebrow}>RC.04</span>
            <strong style={styles.title}>${copy.panel}</strong>
            <div style={styles.metric}>
              <span>${copy.release}</span>
              <b style={styles.value}>1.0.0-beta.4</b>
            </div>
            <div style={styles.metric}>
              <span>${copy.checks}</span>
              <b style={styles.ready}>${copy.ready}</b>
            </div>
            <div style={styles.overflowMarker}>
              ${copy.overflow} · ${copy.queued}
            </div>
          </div>
        </TxResizeBox>
      </div>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const TxResizeBox = pickReactComponent(TuffexReact, 'TxResizeBox')
      const TxSwitch = pickReactComponent(TuffexReact, 'TxSwitch')
      const copy = resizeBoxCopy(locale)
      const styles = RESIZE_STYLES

      function Demo() {
        const [expanded, setExpandedState] = React.useState(false)
        const [disabled, setDisabled] = React.useState(false)
        const [clip, setClip] = React.useState(true)
        const [lifecycle, setLifecycle] = React.useState<ResizeLifecycle>('idle')
        const [starts, setStarts] = React.useState(0)
        const [ends, setEnds] = React.useState(0)
        const { width, height } = resizeTarget(expanded)

        const setExpanded = (value: boolean) => {
          if (expanded === value)
            return
          setExpandedState(value)
          if (disabled)
            setLifecycle('snapped')
        }

        const segment = (value: boolean, label: string) => React.createElement(
          TxButton,
          {
            'size': 'sm',
            'variant': expanded === value ? 'primary' : 'ghost',
            'aria-pressed': expanded === value,
            'style': styles.segmentButton,
            'onClick': () => setExpanded(value),
          },
          label,
        )

        const switchRow = (label: string, checked: boolean, onChange: (next: boolean) => void) => React.createElement(
          'label',
          { style: styles.switchRow },
          React.createElement('span', { style: styles.label }, label),
          React.createElement(TxSwitch, { checked, ariaLabel: label, onChange }),
        )

        const metric = (label: string, value: string, valueStyle: StyleObject) => React.createElement(
          'div',
          { style: styles.metric },
          React.createElement('span', null, label),
          React.createElement('b', { style: valueStyle }, value),
        )

        return React.createElement(
          'div',
          { style: styles.page },
          React.createElement(
            'div',
            { style: styles.controls },
            React.createElement(
              'div',
              { style: styles.controlGroup },
              React.createElement('span', { style: styles.label }, copy.size),
              React.createElement(
                'div',
                { 'role': 'group', 'aria-label': copy.size, 'style': styles.segments },
                segment(false, copy.compact),
                segment(true, copy.expanded),
              ),
            ),
            switchRow(copy.disabled, disabled, next => setDisabled(next)),
            switchRow(copy.clip, clip, next => setClip(next)),
          ),
          React.createElement(
            'div',
            { 'role': 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'style': styles.status },
            React.createElement('span', { 'aria-hidden': 'true', 'style': { ...styles.dot, background: RESIZE_DOT_COLORS[lifecycle] } }),
            React.createElement('strong', { style: styles.statusTitle }, `${copy.lifecycle}: ${copy.status[lifecycle]}`),
            React.createElement('span', null, `${copy.starts} ${starts}`),
            React.createElement('span', null, `${copy.ends} ${ends}`),
            React.createElement('code', { style: styles.statusCode }, `${width} x ${height}px`),
          ),
          React.createElement(
            'div',
            { style: styles.stage },
            React.createElement(
              TxResizeBox,
              {
                as: 'section',
                width,
                height,
                duration: 360,
                easing: RESIZE_EASING,
                disabled,
                clip,
                style: styles.preview,
                onResizeStart: () => {
                  setStarts(count => count + 1)
                  setLifecycle('resizing')
                },
                onResizeEnd: () => {
                  setEnds(count => count + 1)
                  setLifecycle('settled')
                },
              },
              React.createElement(
                'div',
                { style: styles.content },
                React.createElement('span', { style: styles.eyebrow }, 'RC.04'),
                React.createElement('strong', { style: styles.title }, copy.panel),
                metric(copy.release, '1.0.0-beta.4', styles.value),
                metric(copy.checks, copy.ready, styles.ready),
                React.createElement('div', { style: styles.overflowMarker }, `${copy.overflow} · ${copy.queued}`),
              ),
            ),
          ),
        )
      }

      return React.createElement(Demo)
    },
  },

  'auto-sizer': {
    reactCode: (locale) => {
      const copy = autoSizerCopy(locale)
      return `import { useRef, useState } from 'react'
import { TxAutoSizer, type TxAutoSizerHandle, TxButton } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

type Tab = 'a' | 'b'

export function Demo() {
  const sizer = useRef<TxAutoSizerHandle>(null)
  const [active, setActive] = useState<Tab>('a')

  // ${copy.comment}
  function setTab(next: Tab) {
    void sizer.current?.action(() => setActive(next))
  }

  return (
    <div style={${inlineStyle(AUTO_FRAME_STYLE)}}>
      <div style={${inlineStyle(AUTO_TABS_STYLE)}}>
        <TxButton variant={active === 'a' ? 'primary' : 'secondary'} onClick={() => setTab('a')}>
          ${copy.tabA}
        </TxButton>
        <TxButton variant={active === 'b' ? 'primary' : 'secondary'} onClick={() => setTab('b')}>
          ${copy.tabB}
        </TxButton>
      </div>

      <TxAutoSizer
        ref={sizer}
        width={false}
        height
        durationMs={250}
        style={${inlineStyle(AUTO_SIZER_STYLE)}}
      >
        {active === 'a'
          ? (
              <div>
                <div style={${inlineStyle(AUTO_TITLE_STYLE)}}>${copy.tabA}</div>
                <div style={${inlineStyle(AUTO_SHORT_STYLE)}}>${copy.short}</div>
              </div>
            )
          : (
              <div>
                <div style={${inlineStyle(AUTO_TITLE_STYLE)}}>${copy.tabB}</div>
                <div style={${inlineStyle(AUTO_LONG_STYLE)}}>
                  ${copy.long}
                </div>
                <div style={${inlineStyle(AUTO_GAP_STYLE)}} />
                <div style={${inlineStyle(AUTO_LONG_STYLE)}}>
                  ${copy.more}
                </div>
              </div>
            )}
      </TxAutoSizer>
    </div>
  )
}`
    },
    renderReact: (React, TuffexReact, locale) => {
      const TxAutoSizer = pickReactComponent(TuffexReact, 'TxAutoSizer')
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const copy = autoSizerCopy(locale)

      function Demo() {
        // An object ref kept in state, since the showcase React shim has no useRef. React fills
        // `current` with the TxAutoSizer handle.
        const [sizer] = React.useState<{ current: AutoSizerHandleLike | null }>(() => ({ current: null }))
        const [active, setActive] = React.useState<AutoSizerTab>('a')

        const setTab = (next: AutoSizerTab) => {
          void sizer.current?.action(() => setActive(next))
        }

        const tabButton = (tab: AutoSizerTab, label: string) => React.createElement(
          TxButton,
          { variant: active === tab ? 'primary' : 'secondary', onClick: () => setTab(tab) },
          label,
        )

        const panel = active === 'a'
          ? React.createElement(
              'div',
              null,
              React.createElement('div', { style: AUTO_TITLE_STYLE }, copy.tabA),
              React.createElement('div', { style: AUTO_SHORT_STYLE }, copy.short),
            )
          : React.createElement(
              'div',
              null,
              React.createElement('div', { style: AUTO_TITLE_STYLE }, copy.tabB),
              React.createElement('div', { style: AUTO_LONG_STYLE }, copy.long),
              React.createElement('div', { style: AUTO_GAP_STYLE }),
              React.createElement('div', { style: AUTO_LONG_STYLE }, copy.more),
            )

        return React.createElement(
          'div',
          { style: AUTO_FRAME_STYLE },
          React.createElement('div', { style: AUTO_TABS_STYLE }, tabButton('a', copy.tabA), tabButton('b', copy.tabB)),
          React.createElement(
            TxAutoSizer,
            { ref: sizer, width: false, height: true, durationMs: 250, style: AUTO_SIZER_STYLE },
            panel,
          ),
        )
      }

      return React.createElement(Demo)
    },
  },
}
