import type { TxSurface, TxTone } from '@talex-touch/tuffex-v1-machines'
import type { PropType } from 'vue'
import type { TxV1BarDatum } from './geometry.js'
import { compactAttrs, resolveSurface } from '@talex-touch/tuffex-v1-machines'
import { useTxSurface } from '@talex-touch/tuffex-v1-vue'
import { defineComponent, h, ref } from 'vue'
import { computeBarGeometry, computeSparkGeometry } from './geometry.js'

export const TxV1SparkChart = defineComponent({
  name: 'TxV1SparkChart',
  props: {
    data: {
      type: Array as PropType<readonly number[]>,
      required: true,
    },
    width: {
      type: Number,
      default: 160,
    },
    height: {
      type: Number,
      default: 44,
    },
    strokeWidth: {
      type: Number,
      default: 2,
    },
    tone: {
      type: String as PropType<TxTone>,
      default: 'primary',
    },
    showArea: {
      type: Boolean,
      default: true,
    },
    showDots: {
      type: Boolean,
      default: false,
    },
    min: {
      type: Number,
      default: undefined,
    },
    max: {
      type: Number,
      default: undefined,
    },
    ariaLabel: {
      type: String,
      default: 'Sparkline chart',
    },
  },
  setup(props) {
    return () => {
      const geo = computeSparkGeometry(props.data, {
        width: props.width,
        height: props.height,
        min: props.min,
        max: props.max,
      })

      return h(
        'div',
        compactAttrs({
          'data-tx-component': 'spark-chart',
          'data-tx-part': 'root',
          'data-tone': props.tone,
          'data-count': geo.points.length,
        }),
        [
          h(
            'svg',
            {
              'data-tx-part': 'svg',
              'role': 'img',
              'aria-label': props.ariaLabel,
              'viewBox': `0 0 ${props.width} ${props.height}`,
              'preserveAspectRatio': 'none',
            },
            [
              props.showArea && geo.areaPath
                ? h('path', {
                    'data-tx-part': 'area',
                    'd': geo.areaPath,
                  })
                : null,
              geo.linePath
                ? h('path', {
                    'data-tx-part': 'line',
                    'd': geo.linePath,
                    'fill': 'none',
                    'stroke-width': props.strokeWidth,
                    'stroke-linecap': 'round',
                    'stroke-linejoin': 'round',
                  })
                : null,
              ...(props.showDots || geo.points.length === 1
                ? geo.points.map(pt =>
                    h(
                      'circle',
                      {
                        'key': pt.index,
                        'data-tx-part': 'dot',
                        'cx': pt.x,
                        'cy': pt.y,
                        'r': Math.max(2.5, props.strokeWidth + 0.5),
                      },
                      [h('title', String(pt.value))],
                    ),
                  )
                : []),
            ],
          ),
        ],
      )
    }
  },
})

export const TxV1BarChart = defineComponent({
  name: 'TxV1BarChart',
  props: {
    data: {
      type: Array as PropType<readonly TxV1BarDatum[]>,
      required: true,
    },
    width: {
      type: Number,
      default: 360,
    },
    height: {
      type: Number,
      default: 180,
    },
    tone: {
      type: String as PropType<TxTone>,
      default: 'primary',
    },
    gap: {
      type: Number,
      default: 10,
    },
    showValues: {
      type: Boolean,
      default: true,
    },
    showGrid: {
      type: Boolean,
      default: true,
    },
    interactive: {
      type: Boolean,
      default: true,
    },
    selectedIndex: {
      type: Number as PropType<number | undefined>,
      default: undefined,
    },
    ariaLabel: {
      type: String,
      default: 'Bar chart',
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
  },
  emits: ['select', 'update:selectedIndex'],
  setup(props, { emit }) {
    const surfaceConfig = useTxSurface()
    const innerSelected = ref<number | undefined>(undefined)

    const selectBar = (datum: TxV1BarDatum, index: number) => {
      if (!props.interactive)
        return
      innerSelected.value = index
      emit('update:selectedIndex', index)
      emit('select', { datum, index })
    }

    return () => {
      const resolvedSurface = resolveSurface(props.surface, 'content', surfaceConfig.value, 'solid')
      const activeIdx = props.selectedIndex !== undefined ? props.selectedIndex : innerSelected.value
      const geo = computeBarGeometry(props.data, {
        width: props.width,
        height: props.height,
        gap: props.gap,
        defaultTone: props.tone,
      })

      return h(
        'div',
        compactAttrs({
          'data-tx-component': 'bar-chart',
          'data-tx-part': 'root',
          'data-tx-squircle': '',
          'data-surface': resolvedSurface,
          'data-tone': props.tone,
          'data-count': geo.bars.length,
        }),
        [
          h(
            'svg',
            {
              'data-tx-part': 'svg',
              'role': 'img',
              'aria-label': props.ariaLabel,
              'viewBox': `0 0 ${props.width} ${props.height}`,
            },
            [
              ...(props.showGrid
                ? geo.gridLines.map((y, idx) =>
                    h('line', {
                      'key': `grid-${idx}`,
                      'data-tx-part': 'grid',
                      'x1': 12,
                      'x2': props.width - 12,
                      'y1': y,
                      'y2': y,
                    }),
                  )
                : []),
              ...geo.bars.map((bar) => {
                const datum = props.data[bar.index]!
                const isSelected = activeIdx === bar.index
                return h('g', { 'key': bar.id, 'data-tx-part': 'group' }, [
                  h(
                    'rect',
                    {
                      ...compactAttrs({
                        'data-tx-part': 'bar',
                        'data-tone': bar.tone,
                        'data-selected': isSelected ? 'true' : undefined,
                        'data-index': bar.index,
                        'role': props.interactive ? 'button' : undefined,
                        'tabindex': props.interactive ? 0 : undefined,
                        'aria-label': `${bar.label}: ${bar.value}`,
                        'aria-pressed': props.interactive ? (isSelected ? 'true' : 'false') : undefined,
                      }),
                      x: bar.x,
                      y: bar.y,
                      width: bar.width,
                      height: bar.height,
                      rx: 4,
                      ry: 4,
                      onClick: () => selectBar(datum, bar.index),
                      onKeydown: (event: KeyboardEvent) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          selectBar(datum, bar.index)
                        }
                      },
                    },
                    [h('title', `${bar.label}: ${bar.value}`)],
                  ),
                  props.showValues
                    ? h(
                        'text',
                        {
                          'data-tx-part': 'value',
                          'x': bar.labelX,
                          'y': bar.valueY,
                          'text-anchor': 'middle',
                        },
                        String(bar.value),
                      )
                    : null,
                  h(
                    'text',
                    {
                      'data-tx-part': 'label',
                      'x': bar.labelX,
                      'y': bar.labelY,
                      'text-anchor': 'middle',
                    },
                    bar.label,
                  ),
                ])
              }),
            ],
          ),
        ],
      )
    }
  },
})
