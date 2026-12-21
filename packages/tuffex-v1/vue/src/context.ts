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

interface RegisteredSurfaceRendererEntry {
  readonly token: symbol
  readonly spec: TxV1SurfaceRendererSpec
}

const surfaceRendererRegistry = new Map<TxSurfaceMode, RegisteredSurfaceRendererEntry[]>()
const surfaceRendererVersion = ref(0)

export const TX_SURFACE_RENDERER_REGISTRY_KEY: InjectionKey<
  ComputedRef<ReadonlyMap<TxSurfaceMode, TxV1SurfaceRendererSpec | null>>
> = Symbol('tx-v1-surface-renderer-registry')

/**
 * Provides a subtree-scoped surface renderer registry (SSR-safe; never mutates global state).
 * Entries merge over any ancestor scoped registry and fall back to global registrations.
 */
export function provideTxV1SurfaceRenderers(
  entries: Ref<ReadonlyMap<TxSurfaceMode, TxV1SurfaceRendererSpec | null>>
    | ComputedRef<ReadonlyMap<TxSurfaceMode, TxV1SurfaceRendererSpec | null>>,
): void {
  const parent = inject(TX_SURFACE_RENDERER_REGISTRY_KEY, null)
  const merged = computed<ReadonlyMap<TxSurfaceMode, TxV1SurfaceRendererSpec | null>>(() => {
    const next = new Map<TxSurfaceMode, TxV1SurfaceRendererSpec | null>(parent?.value ?? [])
    for (const [mode, spec] of entries.value) {
      next.set(mode, spec)
    }
    return next
  })
  provide(TX_SURFACE_RENDERER_REGISTRY_KEY, merged)
}

/**
 * Layer 1 surface inversion registry.
 * Layer 2 packages (such as `@talex-touch/tuffex-v1-fx`) register opt-in renderers
 * here without Layer 1 statically importing any Layer 2 package.
 *
 * Each registration owns an independent token so disposing one registration never
 * disables sibling registrations for the same mode.
 */
export function registerTxV1SurfaceRenderer(spec: TxV1SurfaceRendererSpec): () => void {
  const frozenSpec = Object.freeze({
    ...spec,
    capabilities: spec.capabilities ? Object.freeze([...spec.capabilities]) : undefined,
  })
  const token = Symbol(spec.id)
  const stack = surfaceRendererRegistry.get(frozenSpec.mode) ?? []
  stack.push({ token, spec: frozenSpec })
  surfaceRendererRegistry.set(frozenSpec.mode, stack)
  surfaceRendererVersion.value += 1

  let disposed = false
  return () => {
    if (disposed)
      return
    disposed = true
    const current = surfaceRendererRegistry.get(frozenSpec.mode)
    if (!current)
      return
    const idx = current.findIndex(item => item.token === token)
    if (idx >= 0) {
      current.splice(idx, 1)
      if (current.length === 0)
        surfaceRendererRegistry.delete(frozenSpec.mode)
      surfaceRendererVersion.value += 1
    }
  }
}

export function getTxV1SurfaceRenderer(mode: TxSurfaceMode): TxV1SurfaceRendererSpec | undefined {
  const stack = surfaceRendererRegistry.get(mode)
  return stack && stack.length > 0 ? stack[stack.length - 1]?.spec : undefined
}

export function hasTxV1SurfaceRenderer(mode: TxSurfaceMode): boolean {
  return getTxV1SurfaceRenderer(mode) !== undefined
}

export function listTxV1SurfaceRenderers(): readonly TxV1SurfaceRendererSpec[] {
  const active: TxV1SurfaceRendererSpec[] = []
  for (const stack of surfaceRendererRegistry.values()) {
    const top = stack[stack.length - 1]
    if (top)
      active.push(top.spec)
  }
  return Object.freeze(active)
}

export function useTxV1SurfaceRenderer(
  mode: TxSurfaceMode | Ref<TxSurfaceMode> = 'refraction',
): ComputedRef<TxV1SurfaceRendererSpec | undefined> {
  const scopedRegistry = inject(TX_SURFACE_RENDERER_REGISTRY_KEY, null)
  return computed(() => {
    const resolvedMode = unref(mode)
    const scoped = scopedRegistry?.value
    if (scoped && scoped.has(resolvedMode)) {
      return scoped.get(resolvedMode) ?? undefined
    }
    // Subscribe to global registry mutations reactively
    void surfaceRendererVersion.value
    return getTxV1SurfaceRenderer(resolvedMode)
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
      default: DEFAULT_SURFACE_CONFIG.mode,
    },
    scope: {
      type: String as PropType<TxSurfaceScope>,
      default: DEFAULT_SURFACE_CONFIG.scope,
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
