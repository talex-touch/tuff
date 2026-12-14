import type {
  TxSurfaceMode,
  TxSurfaceProviderConfig,
  TxSurfaceScope,
  TxValidationState,
} from '@talex-touch/tuffex-v1-machines'
import type { ComputedRef, InjectionKey, PropType, Ref } from 'vue'
import { DEFAULT_SURFACE_CONFIG } from '@talex-touch/tuffex-v1-machines'
import { computed, defineComponent, inject, provide, ref, unref } from 'vue'

export interface TxFieldContextValue {
  readonly controlId: string
  readonly validation: TxValidationState
  readonly describedBy?: string
}

export interface TxV1SurfaceRendererSpec {
  readonly mode: TxSurfaceMode
  readonly id: string
  readonly version?: string
  readonly capabilities?: readonly string[]
}

const surfaceRendererRegistry = new Map<TxSurfaceMode, TxV1SurfaceRendererSpec>()
const surfaceRendererVersion = ref(0)

/**
 * Layer 1 surface inversion registry.
 * Layer 2 packages (such as `@talex-touch/tuffex-v1-fx`) register opt-in renderers
 * here without Layer 1 statically importing any Layer 2 package.
 */
export function registerTxV1SurfaceRenderer(spec: TxV1SurfaceRendererSpec): () => void {
  const frozenSpec = Object.freeze({
    ...spec,
    capabilities: spec.capabilities ? Object.freeze([...spec.capabilities]) : undefined,
  })
  surfaceRendererRegistry.set(frozenSpec.mode, frozenSpec)
  surfaceRendererVersion.value += 1

  return () => {
    if (surfaceRendererRegistry.get(frozenSpec.mode) === frozenSpec) {
      surfaceRendererRegistry.delete(frozenSpec.mode)
      surfaceRendererVersion.value += 1
    }
  }
}

export function getTxV1SurfaceRenderer(mode: TxSurfaceMode): TxV1SurfaceRendererSpec | undefined {
  return surfaceRendererRegistry.get(mode)
}

export function hasTxV1SurfaceRenderer(mode: TxSurfaceMode): boolean {
  return surfaceRendererRegistry.has(mode)
}

export function listTxV1SurfaceRenderers(): readonly TxV1SurfaceRendererSpec[] {
  return Object.freeze(Array.from(surfaceRendererRegistry.values()))
}

export function useTxV1SurfaceRenderer(
  mode: TxSurfaceMode | Ref<TxSurfaceMode> = 'refraction',
): ComputedRef<TxV1SurfaceRendererSpec | undefined> {
  return computed(() => {
    // Subscribe to registry mutations reactively
    void surfaceRendererVersion.value
    return surfaceRendererRegistry.get(unref(mode))
  })
}

export function resetTxV1SurfaceRenderersForTest(): void {
  surfaceRendererRegistry.clear()
  surfaceRendererVersion.value += 1
}

export const TX_SURFACE_KEY: InjectionKey<ComputedRef<TxSurfaceProviderConfig>> = Symbol('tx-v1-surface')
export const TX_FIELD_KEY: InjectionKey<ComputedRef<TxFieldContextValue>> = Symbol('tx-v1-field')

export function useTxSurface(): ComputedRef<TxSurfaceProviderConfig> {
  return inject(
    TX_SURFACE_KEY,
    computed(() => DEFAULT_SURFACE_CONFIG),
  )
}

export function useTxFieldContext(): ComputedRef<TxFieldContextValue> | null {
  return inject(TX_FIELD_KEY, null)
}

export const TxSurfaceProvider = defineComponent({
  name: 'TxSurfaceProvider',
  props: {
    mode: {
      type: String as PropType<TxSurfaceMode>,
      default: 'solid',
    },
    scope: {
      type: String as PropType<TxSurfaceScope>,
      default: 'chrome',
    },
  },
  setup(props, { slots }) {
    const config = computed<TxSurfaceProviderConfig>(() => ({
      mode: props.mode,
      scope: props.scope,
    }))
    provide(TX_SURFACE_KEY, config)
    return () => slots.default?.()
  },
})
