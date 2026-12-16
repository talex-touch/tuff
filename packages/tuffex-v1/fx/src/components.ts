import type {
  TxSpace,
  TxSurface,
  TxSurfaceRole,
  TxTone,
} from '@talex-touch/tuffex-v1-machines'
import type { PropType } from 'vue'
import { compactAttrs, resolveSurface } from '@talex-touch/tuffex-v1-machines'
import { useTxSurface, useTxV1SurfaceRenderer } from '@talex-touch/tuffex-v1-vue'
import { defineComponent, h } from 'vue'

export type TxV1GlassBlur = 'sm' | 'md' | 'lg'
export type TxV1BorderBeamVariant = 'aurora' | 'tone'

export const TxV1BorderBeam = defineComponent({
  name: 'TxV1BorderBeam',
  props: {
    tone: {
      type: String as PropType<TxTone>,
      default: 'primary',
    },
    variant: {
      type: String as PropType<TxV1BorderBeamVariant>,
      default: 'aurora',
    },
    active: {
      type: Boolean,
      default: true,
    },
    durationMs: {
      type: Number,
      default: 4200,
    },
    borderWidth: {
      type: Number,
      default: 1.5,
    },
    padding: {
      type: String as PropType<TxSpace>,
      default: 'md',
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
    as: {
      type: String,
      default: 'div',
    },
  },
  setup(props, { slots }) {
    const surfaceConfig = useTxSurface()

    return () => {
      // Content container: remains opaque solid under scope="chrome"
      const resolvedSurface = resolveSurface(props.surface, 'content', surfaceConfig.value, 'solid')
      const safeDuration = Math.max(800, Number.isFinite(props.durationMs) ? props.durationMs : 4200)
      const safeBorder = Math.max(1, Math.min(4, Number.isFinite(props.borderWidth) ? props.borderWidth : 1.5))

      const rootAttrs = compactAttrs({
        'data-tx-component': 'border-beam',
        'data-tx-part': 'root',
        'data-tx-squircle': '',
        'data-surface': resolvedSurface,
        'data-tone': props.tone,
        'data-variant': props.variant,
        'data-active': props.active ? 'true' : 'false',
        'data-padding': props.padding,
      })

      return h(
        props.as,
        {
          ...rootAttrs,
          style: {
            '--tx-beam-duration': `${safeDuration}ms`,
            '--tx-beam-width': `${safeBorder}px`,
          },
        },
        [
          h('span', {
            'data-tx-part': 'beam',
            'aria-hidden': 'true',
          }),
          h('div', { 'data-tx-part': 'content' }, slots.default?.()),
        ],
      )
    }
  },
})

export const TxV1GlassPanel = defineComponent({
  name: 'TxV1GlassPanel',
  props: {
    role: {
      type: String as PropType<TxSurfaceRole>,
      default: 'chrome',
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
    blur: {
      type: String as PropType<TxV1GlassBlur>,
      default: 'md',
    },
    padding: {
      type: String as PropType<TxSpace>,
      default: 'lg',
    },
    specular: {
      type: Boolean,
      default: true,
    },
    as: {
      type: String,
      default: 'div',
    },
  },
  setup(props, { slots }) {
    const surfaceConfig = useTxSurface()
    const refractionRenderer = useTxV1SurfaceRenderer('refraction')

    return () => {
      const fallbackSurface: TxSurface = props.role === 'chrome' ? 'elevated' : 'solid'
      const requestedSurface = resolveSurface(props.surface, props.role, surfaceConfig.value, fallbackSurface)
      const hasRenderer = Boolean(refractionRenderer.value)
      const degraded = requestedSurface === 'refraction' && !hasRenderer
      const effectiveSurface: TxSurface = degraded ? fallbackSurface : requestedSurface

      const rootAttrs = compactAttrs({
        'data-tx-component': 'glass-panel',
        'data-tx-part': 'root',
        'data-tx-squircle': '',
        'data-role': props.role,
        'data-surface': effectiveSurface,
        'data-requested-surface': requestedSurface,
        'data-blur': props.blur,
        'data-padding': props.padding,
        'data-specular': props.specular ? 'true' : 'false',
        'data-fx-renderer': effectiveSurface === 'refraction' && refractionRenderer.value
          ? refractionRenderer.value.id
          : undefined,
        'data-fx-degraded': degraded ? 'true' : undefined,
      })

      return h(props.as, rootAttrs, [
        props.specular && effectiveSurface === 'refraction'
          ? h('span', { 'data-tx-part': 'specular', 'aria-hidden': 'true' })
          : null,
        h('div', { 'data-tx-part': 'content' }, slots.default?.()),
      ])
    }
  },
})
