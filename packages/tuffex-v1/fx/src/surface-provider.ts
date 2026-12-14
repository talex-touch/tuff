import type { TxSurfaceMode, TxSurfaceScope } from '@talex-touch/tuffex-v1-machines'
import type { TxV1SurfaceRendererSpec } from '@talex-touch/tuffex-v1-vue'
import type { PropType } from 'vue'
import {
  getTxV1SurfaceRenderer,
  registerTxV1SurfaceRenderer,
  TxSurfaceProvider,
  useTxV1SurfaceRenderer,
} from '@talex-touch/tuffex-v1-vue'
import { defineComponent, h, watch } from 'vue'

export type TxV1FxIntensity = 'subtle' | 'medium' | 'strong'

export const FX_REFRACTION_RENDERER: TxV1SurfaceRendererSpec = Object.freeze({
  mode: 'refraction',
  id: '@talex-touch/tuffex-v1-fx/refraction',
  version: '1.0.0-alpha.0',
  capabilities: Object.freeze(['backdrop-blur', 'specular-ring', 'chrome-isolation']),
})

let activeDisposer: (() => void) | null = null

/**
 * Registers the Layer 2 optical refraction renderer into Layer 1's inversion
 * registry without introducing any L1 -> L2 dependency.
 *
 * Idempotent: returns a teardown function that cleanly unregisters the renderer.
 */
export function registerTuffexV1FxSurface(): () => void {
  if (!getTxV1SurfaceRenderer('refraction')) {
    activeDisposer = registerTxV1SurfaceRenderer(FX_REFRACTION_RENDERER)
  }

  return () => {
    activeDisposer?.()
    activeDisposer = null
  }
}

export const TxV1SurfaceProvider = defineComponent({
  name: 'TxV1SurfaceProvider',
  props: {
    mode: {
      type: String as PropType<TxSurfaceMode>,
      default: 'refraction',
    },
    scope: {
      type: String as PropType<TxSurfaceScope>,
      default: 'chrome',
    },
    intensity: {
      type: String as PropType<TxV1FxIntensity>,
      default: 'medium',
    },
    autoRegister: {
      type: Boolean,
      default: true,
    },
  },
  setup(props, { slots }) {
    const renderer = useTxV1SurfaceRenderer('refraction')

    const ensureRegistered = () => {
      if (props.autoRegister && props.mode === 'refraction') {
        registerTuffexV1FxSurface()
      }
    }

    ensureRegistered()
    watch(() => [props.autoRegister, props.mode], ensureRegistered)

    return () => h(
      'div',
      {
        'data-tx-component': 'fx-surface-provider',
        'data-tx-part': 'root',
        'data-mode': props.mode,
        'data-scope': props.scope,
        'data-intensity': props.intensity,
        'data-fx-renderer': renderer.value ? renderer.value.id : 'unregistered',
      },
      [
        h(
          TxSurfaceProvider,
          {
            mode: props.mode,
            scope: props.scope,
          },
          slots,
        ),
      ],
    )
  },
})
