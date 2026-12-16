import type { TxSurface, TxTone } from '@talex-touch/tuffex-v1-machines'
import type { PropType } from 'vue'
import { resolveSurface } from '@talex-touch/tuffex-v1-machines'
import { TxBadge, TxButton, useTxSurface } from '@talex-touch/tuffex-v1-vue'
import { computed, defineComponent, h, onBeforeUnmount, ref } from 'vue'
import { parseAnsiLine, stripAnsi } from './ansi.js'

export type TxV1TerminalLineLevel = 'stdout' | 'stderr' | 'info' | 'command'
export type TxV1TerminalStatus = 'idle' | 'running' | 'success' | 'error'

export interface TxV1TerminalEntry {
  readonly id?: string
  readonly text: string
  readonly level?: TxV1TerminalLineLevel
  readonly timestamp?: string
}

function statusToTone(status: TxV1TerminalStatus): TxTone {
  switch (status) {
    case 'running':
      return 'info'
    case 'success':
      return 'success'
    case 'error':
      return 'danger'
    default:
      return 'neutral'
  }
}

export const TxV1AnsiLine = defineComponent({
  name: 'TxV1AnsiLine',
  props: {
    text: { type: String, required: true },
    lineNumber: { type: Number, default: undefined },
    timestamp: { type: String, default: undefined },
    level: { type: String as PropType<TxV1TerminalLineLevel>, default: 'stdout' },
    wrap: { type: Boolean, default: true },
  },
  setup(props) {
    const spans = computed(() => parseAnsiLine(props.text))

    return () => h('div', {
      'data-tx-component': 'ansi-line',
      'data-tx-vertical': 'terminal',
      'data-level': props.level,
      'data-wrap': props.wrap ? 'true' : 'false',
    }, [
      props.lineNumber !== undefined
        ? h('span', { 'data-tx-part': 'line-number', 'aria-hidden': 'true' }, String(props.lineNumber))
        : null,
      props.timestamp
        ? h('span', { 'data-tx-part': 'timestamp' }, props.timestamp)
        : null,
      h(
        'span',
        { 'data-tx-part': 'content' },
        spans.value.length > 0
          ? spans.value.map((span, idx) => h('span', {
              'key': idx,
              'data-tx-part': 'span',
              'data-fg': span.fg,
              'data-bg': span.bg,
              'data-bold': span.bold ? 'true' : undefined,
              'data-dim': span.dim ? 'true' : undefined,
              'data-italic': span.italic ? 'true' : undefined,
              'data-underline': span.underline ? 'true' : undefined,
              'data-inverse': span.inverse ? 'true' : undefined,
            }, span.text))
          : '\u00A0',
      ),
    ])
  },
})

export const TxV1TerminalFrame = defineComponent({
  name: 'TxV1TerminalFrame',
  props: {
    title: { type: String, default: 'Terminal' },
    cwd: { type: String, default: undefined },
    status: { type: String as PropType<TxV1TerminalStatus>, default: 'idle' },
    lines: {
      type: Array as PropType<readonly (string | TxV1TerminalEntry)[]>,
      default: () => [],
    },
    showLineNumbers: { type: Boolean, default: false },
    wrap: { type: Boolean, default: true },
    copyable: { type: Boolean, default: true },
    surface: { type: String as PropType<TxSurface>, default: undefined },
    maxHeight: { type: Number, default: 320 },
  },
  emits: ['copy'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    const copied = ref(false)
    let copyTimer: ReturnType<typeof setTimeout> | null = null

    onBeforeUnmount(() => {
      if (copyTimer !== null)
        clearTimeout(copyTimer)
    })

    const resolvedSurface = computed(() => resolveSurface(props.surface, 'content', surfaceConfig.value, 'solid'))

    const normalizedLines = computed<readonly TxV1TerminalEntry[]>(() =>
      props.lines.map((entry, idx) =>
        typeof entry === 'string'
          ? { id: `line-${idx}`, text: entry, level: 'stdout' }
          : { id: entry.id ?? `line-${idx}`, ...entry, level: entry.level ?? 'stdout' },
      ),
    )

    function handleCopy(): void {
      const plain = normalizedLines.value.map(item => stripAnsi(item.text)).join('\n')
      copied.value = true
      emit('copy', plain)
      const clip = typeof globalThis !== 'undefined' ? globalThis.navigator?.clipboard : undefined
      if (clip && typeof clip.writeText === 'function')
        void clip.writeText(plain).catch(() => {})
      if (copyTimer !== null)
        clearTimeout(copyTimer)
      copyTimer = setTimeout(() => {
        copied.value = false
      }, 1500)
    }

    return () => h('section', {
      'data-tx-component': 'terminal-frame',
      'data-tx-vertical': 'terminal',
      'data-surface': resolvedSurface.value,
      'data-surface-role': 'content',
      'data-status': props.status,
      'aria-label': props.title,
    }, [
      h('header', { 'data-tx-part': 'header' }, [
        h('div', { 'data-tx-part': 'title-group' }, [
          h('span', { 'data-tx-part': 'title' }, props.title),
          props.cwd ? h('code', { 'data-tx-part': 'cwd' }, props.cwd) : null,
        ]),
        h('div', { 'data-tx-part': 'actions' }, [
          h(TxBadge, {
            tone: statusToTone(props.status),
            variant: 'soft',
            size: 'sm',
          }, () => props.status),
          slots.toolbar?.(),
          props.copyable
            ? h(TxButton, {
                variant: 'ghost',
                size: 'sm',
                onClick: handleCopy,
              }, () => (copied.value ? 'Copied' : 'Copy log'))
            : null,
        ]),
      ]),
      h('div', {
        'data-tx-part': 'viewport',
        'role': 'log',
        'aria-live': 'polite',
        'aria-relevant': 'additions text',
        'style': { maxHeight: `${props.maxHeight}px` },
      }, normalizedLines.value.length > 0
        ? normalizedLines.value.map((entry, idx) => h(TxV1AnsiLine, {
            key: entry.id ?? idx,
            text: entry.text,
            lineNumber: props.showLineNumbers ? idx + 1 : undefined,
            timestamp: entry.timestamp,
            level: entry.level,
            wrap: props.wrap,
          }))
        : [
            h('div', { 'data-tx-part': 'empty' }, slots.empty ? slots.empty() : 'No terminal output'),
          ]),
      slots.footer ? h('footer', { 'data-tx-part': 'footer' }, slots.footer()) : null,
    ])
  },
})
