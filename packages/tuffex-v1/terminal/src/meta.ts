import { defineTxVerticalComponentMeta, defineTxVerticalPackageMeta } from '@talex-touch/tuffex-v1-machines'

export const TX_V1_ANSI_LINE_META = defineTxVerticalComponentMeta({
  name: 'TxV1AnsiLine',
  tagName: 'tx-v1-ansi-line',
  vertical: 'terminal',
  packageName: '@talex-touch/tuffex-v1-terminal',
  category: 'terminal',
  surfaceRole: 'content',
  parts: ['root', 'line-number', 'timestamp', 'content', 'span'],
  description: 'Pure ANSI SGR line renderer primitive that safely strips non-SGR CSI and OSC sequences.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_TERMINAL_FRAME_META = defineTxVerticalComponentMeta({
  name: 'TxV1TerminalFrame',
  tagName: 'tx-v1-terminal-frame',
  vertical: 'terminal',
  packageName: '@talex-touch/tuffex-v1-terminal',
  category: 'terminal',
  surfaceRole: 'content',
  parts: ['root', 'header', 'title', 'cwd', 'status', 'actions', 'viewport', 'footer'],
  description: 'Structured terminal log container with status badge, copy-clean action, and ANSI line viewport.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_TERMINAL_COMPONENT_META = Object.freeze([
  TX_V1_ANSI_LINE_META,
  TX_V1_TERMINAL_FRAME_META,
])

export const TX_V1_TERMINAL_PACKAGE_META = defineTxVerticalPackageMeta({
  id: 'terminal',
  packageName: '@talex-touch/tuffex-v1-terminal',
  layer: 2,
  version: '1.0.0-alpha.0',
  license: 'MIT',
  description: 'Terminal frame and safe ANSI SGR line renderer primitives with zero xterm runtime coupling.',
  dependencies: [
    '@talex-touch/tuffex-v1-machines',
    '@talex-touch/tuffex-v1-vue',
  ],
  components: TX_V1_TERMINAL_COMPONENT_META,
})
