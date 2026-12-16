import type { TxSurfaceMode, TxSurfaceScope } from '@talex-touch/tuffex-v1-machines'
import type { TxV1SurfaceRendererSpec } from '@talex-touch/tuffex-v1-vue'
import type { PropType } from 'vue'
import {
  provideTxV1SurfaceRenderers,
  registerTxV1SurfaceRenderer,
  TxSurfaceProvider,
  useTxV1SurfaceRenderer,
} from '@talex-touch/tuffex-v1-vue'
import { computed, defineComponent, h } from 'vue'

export type TxV1FxIntensity = 'subtle' | 'medium' | 'strong'

export const FX_REFRACTION_RENDERER: TxV1SurfaceRendererSpec = Object.freeze({
  mode: 'refraction',
  id: '@talex-touch/tuffex-v1-fx/refraction',
  version: '1.0.0-alpha.0',
  capabilities: Object.freeze(['backdrop-blur', 'specular-ring', 'chrome-isolation']),
})

/**
 * Registers the Layer 2 optical refraction renderer into Layer 1's global inversion
 * registry without introducing any L1 -> L2 dependency.
 *
 * Each call owns an independent registration token: disposing one handle never
 * disables sibling registrations.
 */
export function registerTuffexV1FxSurface(): () => void {
  return registerTxV1SurfaceRenderer(FX_REFRACTION_RENDERER)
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
    const inheritedRenderer = useTxV1SurfaceRenderer('refraction')
    const scopedEntries = computed<ReadonlyMap<TxSurfaceMode, TxV1SurfaceRendererSpec | null>>(() => {
      if (props.autoRegister && props.mode === 'refraction') {
        return new Map<TxSurfaceMode, TxV1SurfaceRendererSpec | null>([
          ['refraction', FX_REFRACTION_RENDERER],
        ])
      }
      return new Map<TxSurfaceMode, TxV1SurfaceRendererSpec | null>()
    })

    // Provide per-subtree renderer registration so SSR requests never leak global state.
    provideTxV1SurfaceRenderers(scopedEntries)

    const effectiveRenderer = computed(() =>
      scopedEntries.value.get('refraction') ?? inheritedRenderer.value,
    )

    return () => h(
      'div',
      {
        'data-tx-component': 'fx-surface-provider',
        'data-tx-part': 'root',
        'data-mode': props.mode,
        'data-scope': props.scope,
        'data-intensity': props.intensity,
        'data-fx-renderer': effectiveRenderer.value ? effectiveRenderer.value.id : 'unregistered',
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
