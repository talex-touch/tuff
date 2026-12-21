import type {
  TxCoreSurfaceMode,
  TxFxSurfaceMode,
  TxLegacySurfaceMode,
  TxSurfaceConfig,
  TxSurfaceFxIntensity,
  TxSurfaceFxOptions,
  TxSurfaceFxProfile,
  TxSurfaceFxRenderer,
  TxSurfaceMode,
  TxSurfaceModeInput,
  TxSurfacePreset,
  TxSurfaceRendererSpec,
} from '@talex-touch/tuffex-core'
import type { Component, ComputedRef, CSSProperties, InjectionKey, MaybeRefOrGetter, PropType, VNodeArrayChildren } from 'vue'
import {
  isTxCoreSurfaceMode,
  isTxFxSurfaceMode,
  isTxSurfaceMode,
  normalizeTxSurfaceMode,
  resetTxSurfaceWarnings,
  resolveEffectiveTxSurfaceMode,
  resolveTxSurfaceConfig,
  TX_CORE_SURFACE_MODES,
  TX_DEFAULT_SURFACE_CONFIG,
  TX_DEFAULT_SURFACE_MODE,
  TX_FX_SURFACE_MODES,
  TX_SURFACE_MODES,
  TX_SURFACE_PRESETS,
} from '@talex-touch/tuffex-core'
import { computed, defineComponent, h, inject, provide, ref, toValue, watchEffect } from 'vue'

export {
  isTxCoreSurfaceMode,
  isTxFxSurfaceMode,
  isTxSurfaceMode,
  normalizeTxSurfaceMode,
  resetTxSurfaceWarnings,
  resolveEffectiveTxSurfaceMode,
  resolveTxSurfaceConfig,
  TX_CORE_SURFACE_MODES,
  TX_DEFAULT_SURFACE_CONFIG,
  TX_DEFAULT_SURFACE_MODE,
  TX_FX_SURFACE_MODES,
  TX_SURFACE_MODES,
  TX_SURFACE_PRESETS,
}

export type {
  TxCoreSurfaceMode,
  TxFxSurfaceMode,
  TxLegacySurfaceMode,
  TxSurfaceConfig,
  TxSurfaceFxIntensity,
  TxSurfaceFxOptions,
  TxSurfaceFxProfile,
  TxSurfaceFxRenderer,
  TxSurfaceMode,
  TxSurfaceModeInput,
  TxSurfacePreset,
  TxSurfaceRendererSpec,
}

/**
 * Shared flow-light accent variant vocabulary so Layer 1 containers can accept
 * `flowLight` props without statically importing `@talex-touch/tuffex-fx`.
 */
export type TxFlowLightVariant = 'corners' | 'rim' | 'aurora'

/**
 * Legacy-compatible union matching historical `BaseSurfaceMode` plus canonical
 * core modes (`solid`, `elevated`, `recessed`).
 */
export type TxBaseSurfaceMode = TxSurfaceModeInput

/**
 * Structural subset of touch-surface physics options usable by Layer 1 controls
 * without importing `touch-surface` from `@talex-touch/tuffex-fx`.
 */
export interface TxTouchSurfaceOptions {
  tag?: string
  lean?: number
  maxLean?: number
  hoverLift?: number
  pressGrow?: number
  pressGrowY?: number
  stiffness?: number
  damping?: number
  stretch?: number
  maxStretch?: number
  swell?: number
  [key: string]: unknown
}

export type TxFxComponentName
  = | 'glass-surface'
    | 'touch-surface'
    | 'flow-light'
    | 'image-generation'
    | 'text-morph'
    | 'text-transformer'

export const TX_SURFACE_PROVIDER_KEY: InjectionKey<ComputedRef<TxSurfaceConfig>> = Symbol('TxSurfaceProvider')
const TX_SURFACE_EXPLICIT_KEY: InjectionKey<ComputedRef<boolean>> = Symbol('TxSurfaceProviderExplicit')

// Reactive registry version counters so late renderer registration (e.g. async
// plugin install or dynamic FX loading) upgrades already-mounted containers.
const surfaceRegistryVersion = ref(0)
const registeredSurfaceRenderers: TxSurfaceRendererSpec<Component>[] = []

const fxComponentVersion = ref(0)
const registeredFxComponents = new Map<TxFxComponentName, Component>()

const warnedDegradeKeys = new Set<string>()

function isDevEnvironment(): boolean {
  const proc = Reflect.get(globalThis, 'process') as { env?: { NODE_ENV?: string } } | undefined
  if (proc?.env?.NODE_ENV === 'production')
    return false

  const metaEnv = (import.meta as unknown as { env?: { DEV?: boolean, PROD?: boolean, MODE?: string } })?.env
  if (metaEnv?.PROD === true || metaEnv?.MODE === 'production')
    return false
  if (typeof metaEnv?.DEV === 'boolean')
    return metaEnv.DEV
  if (typeof proc?.env?.NODE_ENV === 'string')
    return proc.env.NODE_ENV !== 'production'
  return false
}

function warnDegradedOnce(requestedMode: TxSurfaceMode, effectiveMode: TxSurfaceMode, componentName?: string): void {
  if (!isDevEnvironment())
    return
  const owner = componentName || 'TuffEx'
  const key = `${owner}:${requestedMode}`
  if (warnedDegradeKeys.has(key))
    return
  warnedDegradeKeys.add(key)
  console.warn(
    `[${owner}] Surface mode "${requestedMode}" requires a registered FX surface renderer (e.g. from @talex-touch/tuffex-fx); degrading cleanly to "${effectiveMode}".`,
  )
}

/**
 * Registers an optical/FX surface renderer (e.g. `TxBaseSurface` from `@talex-touch/tuffex-fx`)
 * without introducing any static import from `@talex-touch/tuffex` to `@talex-touch/tuffex-fx`.
 */
export function registerTxSurfaceRenderer(spec: TxSurfaceRendererSpec<Component>): () => void {
  const existingIdx = registeredSurfaceRenderers.findIndex(item => item.id === spec.id)
  if (existingIdx >= 0)
    registeredSurfaceRenderers.splice(existingIdx, 1)

  registeredSurfaceRenderers.push(spec)
  registeredSurfaceRenderers.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
  surfaceRegistryVersion.value += 1

  return () => {
    unregisterTxSurfaceRenderer(spec.id)
  }
}

export function unregisterTxSurfaceRenderer(id: string): void {
  const idx = registeredSurfaceRenderers.findIndex(item => item.id === id)
  if (idx >= 0) {
    registeredSurfaceRenderers.splice(idx, 1)
    surfaceRegistryVersion.value += 1
  }
}

export function getTxSurfaceRenderer(mode: TxSurfaceMode): TxSurfaceRendererSpec<Component> | null {
  // Touch reactive version so computed callers re-evaluate when renderers register.
  void surfaceRegistryVersion.value
  for (const spec of registeredSurfaceRenderers) {
    if (spec.modes.includes(mode))
      return spec
  }
  return null
}

export function hasTxSurfaceRenderer(mode: TxSurfaceMode): boolean {
  return getTxSurfaceRenderer(mode) !== null
}

export function resetTxSurfaceRenderers(): void {
  registeredSurfaceRenderers.length = 0
  surfaceRegistryVersion.value += 1
  warnedDegradeKeys.clear()
}

/**
 * Registers an optional FX enhancement component (`glass-surface`, `text-morph`, etc.)
 * provided by `@talex-touch/tuffex-fx`. Layer 1 base components query it lazily and
 * degrade to pure semantic HTML/CSS when unregistered.
 */
export function registerTxFxComponent(name: TxFxComponentName, component: Component): () => void {
  registeredFxComponents.set(name, component)
  fxComponentVersion.value += 1
  return () => {
    if (registeredFxComponents.get(name) === component) {
      registeredFxComponents.delete(name)
      fxComponentVersion.value += 1
    }
  }
}

export function unregisterTxFxComponent(name: TxFxComponentName): void {
  if (registeredFxComponents.delete(name))
    fxComponentVersion.value += 1
}

export function getTxFxComponent(name: TxFxComponentName): Component | null {
  void fxComponentVersion.value
  return registeredFxComponents.get(name) ?? null
}

export function useTxFxComponent(name: TxFxComponentName): ComputedRef<Component | null> {
  return computed(() => getTxFxComponent(name))
}

export function resetTxFxComponents(): void {
  registeredFxComponents.clear()
  fxComponentVersion.value += 1
}

/**
 * Vue surface context provider. Descendant TuffEx containers (`TxCard`, `TxSection`,
 * `TxDialog`, `TxModal`, `TxDrawer`, etc.) automatically inherit its `mode` and `fx` options.
 * When absent, all containers default to `'refraction'` (degrading cleanly to `'solid'`
 * when no FX renderer from `@talex-touch/tuffex-fx` is registered).
 */
export const TxSurfaceProvider = defineComponent({
  name: 'TxSurfaceProvider',
  props: {
    mode: {
      type: String as PropType<TxSurfaceModeInput>,
      default: undefined,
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
    const parent = inject(TX_SURFACE_PROVIDER_KEY, null)
    const parentExplicit = inject(TX_SURFACE_EXPLICIT_KEY, null)

    const resolvedConfig = computed<TxSurfaceConfig>(() => {
      const normalizedMode = props.mode !== undefined
        ? normalizeTxSurfaceMode(props.mode, 'TxSurfaceProvider')
        : undefined
      return resolveTxSurfaceConfig(
        {
          ...(normalizedMode !== undefined ? { mode: normalizedMode } : {}),
          ...(props.preset !== undefined ? { preset: props.preset } : {}),
          ...(props.fx !== undefined ? { fx: props.fx } : {}),
          ...(props.fallbackMode !== undefined ? { fallbackMode: props.fallbackMode } : {}),
        },
        parent?.value,
      )
    })

    const hasExplicitMode = computed<boolean>(() => props.mode !== undefined || (parentExplicit?.value ?? false))

    provide(TX_SURFACE_PROVIDER_KEY, resolvedConfig)
    provide(TX_SURFACE_EXPLICIT_KEY, hasExplicitMode)

    return () => slots.default?.()
  },
})

export interface UseTxSurfaceOptions {
  componentName?: string
  fallbackMode?: TxCoreSurfaceMode
  /** When false, suppresses dev warning on degraded FX mode (default true). */
  warnOnDegrade?: boolean
}

export interface UseTxSurfaceReturn {
  /** Active inherited provider config (defaults to `{ mode: 'refraction', fallbackMode: 'solid' }`). */
  config: ComputedRef<TxSurfaceConfig>
  /** Requested canonical surface mode before FX renderer degradation check. */
  requestedMode: ComputedRef<TxSurfaceMode>
  /** Raw input mode before legacy normalization (useful for backward-compatible class names). */
  rawMode: ComputedRef<TxSurfaceModeInput>
  /** Effective runtime surface mode (degrades FX modes to `fallbackMode` when no FX renderer is registered). */
  mode: ComputedRef<TxSurfaceMode>
  /** True when an FX mode was requested without a registered FX renderer and degraded to a core CSS surface. */
  degraded: ComputedRef<boolean>
  /** Registered surface renderer spec covering `requestedMode`, or `null`. */
  renderer: ComputedRef<TxSurfaceRendererSpec<Component> | null>
  /** Vue component registered for optical rendering, or `null` when core CSS surface is used. */
  rendererComponent: ComputedRef<Component | null>
  /** Optional flow-light accent component registered by the FX renderer or FX registry. */
  flowLightComponent: ComputedRef<Component | null>
  /** Normalized FX options inherited from provider (if any). */
  fx: ComputedRef<TxSurfaceFxOptions>
}

export function normalizeSurfaceFxOptions(
  fx: TxSurfaceFxIntensity | TxSurfaceFxOptions | undefined,
): TxSurfaceFxOptions {
  if (!fx)
    return {}
  if (typeof fx === 'string')
    return { tone: fx }
  return fx
}

/**
 * Resolves a container's surface mode against an explicit local prop and any
 * enclosing `<TxSurfaceProvider>`. Defaults to `'refraction'` and degrades cleanly
 * to `'solid'` without console warning noise when no FX renderer is registered.
 */
export function useTxSurface(
  localMode?: MaybeRefOrGetter<TxSurfaceModeInput | undefined>,
  options: UseTxSurfaceOptions = {},
): UseTxSurfaceReturn {
  const injected = inject(TX_SURFACE_PROVIDER_KEY, null)
  const injectedExplicit = inject(TX_SURFACE_EXPLICIT_KEY, null)

  const config = computed<TxSurfaceConfig>(() => injected?.value ?? TX_DEFAULT_SURFACE_CONFIG)

  const isExplicitRequest = computed<boolean>(() => {
    const local = toValue(localMode)
    if (typeof local === 'string' && local.length > 0)
      return true
    return injectedExplicit?.value ?? false
  })

  const rawMode = computed<TxSurfaceModeInput>(() => {
    const local = toValue(localMode)
    if (typeof local === 'string' && local.length > 0)
      return local
    return config.value.mode
  })

  const requestedMode = computed<TxSurfaceMode>(() => {
    const local = toValue(localMode)
    if (typeof local === 'string' && local.length > 0)
      return normalizeTxSurfaceMode(local, options.componentName, config.value.mode)
    return config.value.mode
  })

  const renderer = computed<TxSurfaceRendererSpec<Component> | null>(() => {
    return getTxSurfaceRenderer(requestedMode.value)
  })

  const effective = computed(() => {
    const fallback = options.fallbackMode ?? config.value.fallbackMode ?? 'solid'
    return resolveEffectiveTxSurfaceMode(requestedMode.value, renderer.value !== null, fallback)
  })

  const mode = computed<TxSurfaceMode>(() => effective.value.mode)
  const degraded = computed<boolean>(() => effective.value.degraded)

  if (options.warnOnDegrade !== false) {
    watchEffect(() => {
      if (degraded.value && isExplicitRequest.value)
        warnDegradedOnce(requestedMode.value, mode.value, options.componentName)
    })
  }

  const rendererComponent = computed<Component | null>(() => {
    if (!isTxFxSurfaceMode(requestedMode.value))
      return null
    return renderer.value?.component ?? null
  })

  const flowLightComponent = computed<Component | null>(() => {
    return renderer.value?.flowLightComponent ?? getTxFxComponent('flow-light')
  })

  const fx = computed<TxSurfaceFxOptions>(() => normalizeSurfaceFxOptions(config.value.fx))

  return {
    config,
    requestedMode,
    rawMode,
    mode,
    degraded,
    renderer,
    rendererComponent,
    flowLightComponent,
    fx,
  }
}

/**
 * Maps canonical core surface modes to legacy `TxBaseSurface` mode names when
 * forwarding to a registered FX renderer (e.g. for `flowLight` on a solid surface).
 */
export function toRendererSurfaceMode(mode: TxSurfaceMode): string {
  if (mode === 'solid' || mode === 'elevated' || mode === 'recessed')
    return 'pure'
  return mode
}

/**
 * Lightweight universal surface layer for Layer 1 containers (`TxCard`, `TxSection`,
 * `TxModal`, `TxDrawer`, `TxDialog`, `TxImagePreview`, `TxCommandPalette`, `TxSurfaceIcon`).
 *
 * - Default `'refraction'` (and other optical FX modes: `'glass'`, `'blur'`, `'acrylic'`, `'mica'`)
 *   dynamically delegates to the renderer registered via `registerTxSurfaceRenderer()`,
 *   or degrades cleanly to a pure semantic `'solid'` surface when unregistered (quietly on
 *   implicit default, with a deduped dev warning on explicit caller opt-in).
 * - Core modes (`'solid'`, `'elevated'`, `'recessed'`, `'plain'`, `'mask'`) render a
 *   zero-overhead semantic CSS `<div>` with NO `backdrop-filter` and NO SVG filter.
 */
export const TxSurfaceLayer = defineComponent({
  name: 'TxSurfaceLayer',
  props: {
    mode: {
      type: String as PropType<TxSurfaceModeInput>,
      default: undefined,
    },
    preset: {
      type: String as PropType<TxSurfacePreset>,
      default: 'default',
    },
    componentName: {
      type: String,
      default: undefined,
    },
    fallbackMode: {
      type: String as PropType<TxCoreSurfaceMode>,
      default: undefined,
    },
    tag: {
      type: String,
      default: 'div',
    },
    color: {
      type: String,
      default: undefined,
    },
    opacity: {
      type: Number,
      default: undefined,
    },
    radius: {
      type: [String, Number] as PropType<string | number>,
      default: undefined,
    },
    blur: {
      type: Number,
      default: undefined,
    },
    overlayOpacity: {
      type: Number,
      default: undefined,
    },
    moving: {
      type: Boolean,
      default: false,
    },
    fallbackMaskOpacity: {
      type: Number,
      default: undefined,
    },
    fake: {
      type: Boolean,
      default: false,
    },
    fakeIndex: {
      type: Number,
      default: undefined,
    },
    refractionStrength: {
      type: Number,
      default: undefined,
    },
    refractionProfile: {
      type: String as PropType<TxSurfaceFxProfile>,
      default: undefined,
    },
    refractionTone: {
      type: String as PropType<TxSurfaceFxIntensity>,
      default: undefined,
    },
    refractionAngle: {
      type: Number,
      default: undefined,
    },
    refractionRenderer: {
      type: String as PropType<TxSurfaceFxRenderer>,
      default: undefined,
    },
    refractionGlassOpacity: {
      type: Number,
      default: undefined,
    },
    refractionLightX: {
      type: Number,
      default: undefined,
    },
    refractionLightY: {
      type: Number,
      default: undefined,
    },
    flowLight: {
      type: [String, Boolean] as PropType<TxFlowLightVariant | false>,
      default: false,
    },
    flowLightIntensity: {
      type: Number,
      default: undefined,
    },
    surfaceProps: {
      type: Object as PropType<Record<string, unknown>>,
      default: undefined,
    },
  },
  setup(props, { slots }) {
    const surface = useTxSurface(() => props.mode, {
      componentName: props.componentName,
      fallbackMode: props.fallbackMode,
    })

    const resolvedBackground = computed<string>(() => {
      const m = surface.mode.value
      if (m === 'plain')
        return 'transparent'
      if (m === 'recessed')
        return props.color || 'var(--tx-fill-color-light, #f5f7fa)'
      if (m === 'elevated')
        return props.color || 'var(--tx-bg-color-overlay, var(--tx-bg-color, #ffffff))'
      if (m === 'mask') {
        const baseColor = props.color || 'var(--tx-bg-color-overlay, var(--tx-bg-color, #ffffff))'
        const op = typeof props.opacity === 'number' && Number.isFinite(props.opacity)
          ? Math.max(0, Math.min(1, props.opacity))
          : 0.75
        return `color-mix(in srgb, ${baseColor} ${Math.round(op * 100)}%, transparent)`
      }
      // Canonical 'solid'
      return props.color || 'var(--tx-bg-color-overlay, var(--tx-bg-color, #ffffff))'
    })

    const coreStyle = computed<CSSProperties>(() => {
      const style: CSSProperties = {
        background: resolvedBackground.value,
      }
      if (props.radius != null) {
        // Expose radius as a CSS custom property rather than inline `border-radius` so host
        // containers (TxCard, TxBaseAnchor, TxSurfaceIcon) preserve concentric squircle radii.
        style['--tx-surface-radius'] = typeof props.radius === 'number' ? `${props.radius}px` : props.radius
      }
      return style
    })

    return () => {
      const fxRenderer = surface.rendererComponent.value
      const flowLightComp = props.flowLight ? surface.flowLightComponent.value : null

      // Delegate to registered FX renderer when an optical mode is active.
      if (fxRenderer) {
        const providerFx = surface.fx.value
        return h(
          fxRenderer,
          {
            ...(props.surfaceProps ?? {}),
            'tag': props.tag,
            'mode': toRendererSurfaceMode(surface.requestedMode.value),
            'preset': props.preset === 'card' ? 'card' : 'default',
            'color': props.color,
            'opacity': props.opacity ?? providerFx.opacity,
            'radius': props.radius,
            'blur': props.blur ?? providerFx.blur,
            'overlayOpacity': props.overlayOpacity,
            'moving': props.moving,
            'fallbackMaskOpacity': props.fallbackMaskOpacity,
            'fake': props.fake,
            'fakeIndex': props.fakeIndex,
            'refractionStrength': props.refractionStrength ?? providerFx.strength,
            'refractionProfile': props.refractionProfile ?? providerFx.profile,
            'refractionTone': props.refractionTone ?? providerFx.tone,
            'refractionAngle': props.refractionAngle,
            'refractionRenderer': props.refractionRenderer ?? providerFx.renderer,
            'refractionGlassOpacity': props.refractionGlassOpacity,
            'refractionLightX': props.refractionLightX,
            'refractionLightY': props.refractionLightY,
            'flowLight': props.flowLight !== false ? props.flowLight : (providerFx.flowLight ?? false),
            'flowLightIntensity': props.flowLightIntensity ?? providerFx.flowLightIntensity,
            'data-surface': surface.mode.value,
          },
          slots,
        )
      }

      // Pure semantic CSS surface layer (zero backdrop-filter, zero SVG displacement).
      const children: VNodeArrayChildren = []
      if (flowLightComp && props.flowLight) {
        children.push(
          h(flowLightComp, {
            class: 'tx-surface-layer__flow-light',
            variant: props.flowLight,
            intensity: props.flowLightIntensity ?? 1,
          }),
        )
      }
      const slotNodes = slots.default?.()
      if (slotNodes)
        children.push(...slotNodes)

      return h(
        props.tag,
        {
          'class': [
            'tx-surface-layer',
            `tx-surface-layer--${surface.mode.value}`,
            { 'tx-surface-layer--degraded': surface.degraded.value },
          ],
          'style': coreStyle.value,
          'data-surface': surface.mode.value,
          'data-surface-requested': surface.requestedMode.value,
          'data-surface-degraded': surface.degraded.value ? 'true' : undefined,
        },
        children.length > 0 ? children : undefined,
      )
    }
  },
})
