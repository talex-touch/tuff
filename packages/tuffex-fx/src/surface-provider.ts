import type { TxCoreSurfaceMode, TxSurfaceFxIntensity, TxSurfaceFxOptions, TxSurfaceModeInput, TxSurfacePreset } from '@talex-touch/tuffex-core'
import type { PropType } from 'vue'
import {
  TxSurfaceProvider as BaseTxSurfaceProvider,
  getTxSurfaceRenderer,
  registerTxFxComponent,
} from '@talex-touch/tuffex/utils'
import { defineComponent, h } from 'vue'
import { registerBaseSurfaceRenderer } from './base-surface/index'
import TxFlowLight from './flow-light/src/TxFlowLight.vue'
import TxGlassSurface from './glass-surface/src/TxGlassSurface.vue'
import TxImageGeneration from './image-generation/src/TxImageGeneration.vue'
import TxTextMorph from './text-morph/src/TxTextMorph.vue'
import TxTextTransformer from './text-transformer/src/TxTextTransformer.vue'
import TxTouchSurface from './touch-surface/src/TxTouchSurface.vue'

let disposers: Array<() => void> = []

/**
 * Registers the optical FX surface renderer (`TxBaseSurface` + `TxFlowLight`)
 * and optional FX upgrade components (`glass-surface`, `touch-surface`,
 * `flow-light`, `image-generation`, `text-morph`, `text-transformer`) with
 * `@talex-touch/tuffex`'s surface inversion registry.
 *
 * Idempotent: calling multiple times returns a teardown handle that cleanly
 * unregisters when invoked.
 */
export function registerTuffexFxSurface(): () => void {
  if (!getTxSurfaceRenderer('refraction')) {
    disposers = [
      registerBaseSurfaceRenderer(),
      registerTxFxComponent('glass-surface', TxGlassSurface),
      registerTxFxComponent('touch-surface', TxTouchSurface),
      registerTxFxComponent('flow-light', TxFlowLight),
      registerTxFxComponent('image-generation', TxImageGeneration),
      registerTxFxComponent('text-morph', TxTextMorph),
      registerTxFxComponent('text-transformer', TxTextTransformer),
    ]
  }

  return () => {
    for (const dispose of disposers)
      dispose()
    disposers = []
  }
}

export const registerTuffexFx = registerTuffexFxSurface

/**
 * FX-enabled `<TxSurfaceProvider>` from `@talex-touch/tuffex-fx`.
 *
 * Default surface mode across TuffEx is `'refraction'`. Mounting `<TxSurfaceProvider>`
 * (or calling `registerTuffexFxSurface()` once at app entry) automatically registers the
 * refraction/glass renderer so descendant Layer 1 containers (`TxCard`, `TxSection`,
 * `TxDialog`, `TxModal`, `TxDrawer`, etc.) render live refraction without Layer 1
 * statically importing `@talex-touch/tuffex-fx`.
 */
export const TxSurfaceProvider = defineComponent({
  name: 'TxFxSurfaceProvider',
  props: {
    mode: {
      type: String as PropType<TxSurfaceModeInput>,
      default: 'refraction',
    },
    preset: {
      type: String as PropType<TxSurfacePreset>,
      default: undefined,
    },
    fx: {
      type: [String, Object] as PropType<TxSurfaceFxIntensity | TxSurfaceFxOptions>,
      default: undefined,
    },
    fallbackMode: {
      type: String as PropType<TxCoreSurfaceMode>,
      default: undefined,
    },
  },
  setup(props, { slots }) {
    registerTuffexFxSurface()
    return () => h(BaseTxSurfaceProvider, props, slots)
  },
})

export { registerBaseSurfaceRenderer }
export default TxSurfaceProvider
