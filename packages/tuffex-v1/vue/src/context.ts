import type {
  TxSurfaceMode,
  TxSurfaceProviderConfig,
  TxSurfaceScope,
  TxValidationState,
} from '@talex-touch/tuffex-v1-machines'
import type { ComputedRef, InjectionKey, PropType } from 'vue'
import { DEFAULT_SURFACE_CONFIG } from '@talex-touch/tuffex-v1-machines'
import { computed, defineComponent, inject, provide } from 'vue'

export interface TxFieldContextValue {
  readonly controlId: string
  readonly validation: TxValidationState
  readonly describedBy?: string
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
