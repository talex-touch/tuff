import { defineTxVerticalComponentMeta, defineTxVerticalPackageMeta } from '@talex-touch/tuffex-v1-machines'

export const TX_V1_SURFACE_PROVIDER_META = defineTxVerticalComponentMeta({
  name: 'TxV1SurfaceProvider',
  tagName: 'tx-v1-surface-provider',
  vertical: 'fx',
  packageName: '@talex-touch/tuffex-v1-fx',
  category: 'fx',
  surfaceRole: 'chrome',
  parts: ['root'],
  description: 'Registers the L2 optical refraction renderer with L1 and provides refraction surface context (default scope="all", optional scope="chrome" isolation).',
  since: '1.0.0-alpha.0',
})

export const TX_V1_BORDER_BEAM_META = defineTxVerticalComponentMeta({
  name: 'TxV1BorderBeam',
  tagName: 'tx-v1-border-beam',
  vertical: 'fx',
  packageName: '@talex-touch/tuffex-v1-fx',
  category: 'fx',
  surfaceRole: 'content',
  parts: ['root', 'beam', 'content'],
  propEnums: {
    variant: ['aurora', 'tone'],
  },
  description: 'Token-driven perimeter highlight frame defaulting to refraction (stays solid when opted into scope="chrome" isolation).',
  since: '1.0.0-alpha.0',
})

export const TX_V1_GLASS_PANEL_META = defineTxVerticalComponentMeta({
  name: 'TxV1GlassPanel',
  tagName: 'tx-v1-glass-panel',
  vertical: 'fx',
  packageName: '@talex-touch/tuffex-v1-fx',
  category: 'fx',
  surfaceRole: 'chrome',
  parts: ['root', 'specular', 'content'],
  propEnums: {
    role: ['chrome', 'content'],
    blur: ['sm', 'md', 'lg'],
  },
  description: 'Optical refraction glass panel supporting both default refraction and opt-in chrome-vs-content isolation with solid degradation when FX is unregistered.',
  since: '1.0.0-alpha.0',
})

export const TX_V1_FX_COMPONENT_META = Object.freeze([
  TX_V1_SURFACE_PROVIDER_META,
  TX_V1_BORDER_BEAM_META,
  TX_V1_GLASS_PANEL_META,
])

export const TX_V1_FX_PACKAGE_META = defineTxVerticalPackageMeta({
  id: 'fx',
  packageName: '@talex-touch/tuffex-v1-fx',
  layer: 2,
  version: '1.0.0-alpha.0',
  license: 'MIT',
  description: 'Optical refraction surface provider, border beam, and glass panel primitives.',
  dependencies: [
    '@talex-touch/tuffex-v1-machines',
    '@talex-touch/tuffex-v1-vue',
  ],
  components: TX_V1_FX_COMPONENT_META,
})
