import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { registerTxSurfaceRenderer, resetTxSurfaceRenderers, TxSurfaceProvider } from '../../../../utils/surface-provider'
import {
  buildChartGeometry,
  buildRoundedTopBarPath,
  buildSmoothPath,
  buildStepPath,
  nearestPointIndex,
  resolveDomain,
} from '../src/geometry'
import TxMetricCard from '../src/TxMetricCard.vue'

const SOLAR_CHART = {
  type: 'area' as const,
  domain: [0, 3.3] as [number, number],
  nowIndex: 4,
  series: [
    { value: 0, label: '06' },
    { value: 1.4, label: '09' },
    { value: 3.1, label: '12', displayValue: '3.1' },
    { value: 2.7, label: '15' },
    { value: 1.9, label: '18' },
    { value: 0, label: '21' },
  ],
  callouts: [{ index: 2, label: '3.1', placement: 'top' as const, marker: 'ring' as const }],
  yTicks: [
    { value: 3, label: '3' },
    { value: 1.5, label: '' },
    { value: 0, label: '0' },
  ],
  xTicks: [
    { value: 0, label: '06' },
    { value: 2, label: '12' },
    { value: 4, label: '18' },
    { value: 5, label: '21' },
  ],
}

describe('metric-card geometry', () => {
  it('splits past solid/area paths from dashed forecast paths at nowIndex', () => {
    const geom = buildChartGeometry(SOLAR_CHART)
    expect(geom.pastPath).toContain('M ')
    expect(geom.pastAreaPath).toContain(' Z')
    expect(geom.forecastPath).toContain('M ')
    expect(geom.nowPoint?.index).toBe(4)
    expect(geom.callouts).toHaveLength(1)
    expect(geom.callouts[0]?.label).toBe('3.1')
    expect(geom.callouts[0]!.labelY).toBeGreaterThanOrEqual(10)
  })

  it('supports forward-only plans when nowIndex is 0 alongside secondary step series and windows', () => {
    const geom = buildChartGeometry({
      type: 'line',
      curve: 'linear',
      domain: [0, 100],
      nowIndex: 0,
      series: [
        { value: 62, label: '18' },
        { value: 62, label: '00' },
        { value: 100, label: '03' },
        { value: 100, label: '07' },
      ],
      secondarySeries: [
        { value: 48 },
        { value: 22 },
        { value: 16 },
        { value: 32 },
      ],
      secondaryType: 'step',
      windows: [{ start: 1, end: 2, label: '00-03', labelPosition: 'bottom' }],
      callouts: [{ index: 3, marker: 'ring' }],
    })

    expect(geom.pastPath).toBe('')
    expect(geom.forecastPath).toContain('L ')
    expect(geom.secondaryPath).toContain('H ')
    expect(geom.secondaryPath).toContain('V ')
    expect(geom.nowPoint?.index).toBe(0)
    expect(geom.windows).toHaveLength(1)
    expect(geom.windows[0]!.width).toBeGreaterThan(0)
  })

  it('projects target bands, reference lines, and baseline event triangles', () => {
    const geom = buildChartGeometry({
      type: 'line',
      curve: 'linear',
      domain: [3, 4.5],
      nowIndex: 4,
      series: [
        { value: 3.8 },
        { value: 3.9 },
        { value: 3.55 },
        { value: 3.7 },
        { value: 3.8 },
        { value: 3.8 },
      ],
      band: { min: 3.4, max: 4.0, label: 'target' },
      referenceLines: [{ value: 3.4, label: 'reserve', axisLabel: 'avg' }],
      events: [
        { index: 1, shape: 'triangle' },
        { index: 2.5, shape: 'triangle' },
      ],
    })

    expect(geom.band).not.toBeNull()
    expect(geom.band!.height).toBeGreaterThan(0)
    expect(geom.referenceLines).toHaveLength(1)
    expect(geom.events).toHaveLength(2)
    expect(geom.yTicks.some(t => t.label === 'avg' && t.isReference)).toBe(true)
  })

  it('projects bar charts with rounded-top flat-bottom paths and active bar emphasis', () => {
    const geom = buildChartGeometry({
      type: 'bar',
      domain: [60, 100],
      series: [
        { value: 75, label: 'M' },
        { value: 82, label: 'T' },
        { value: 71, label: 'W' },
        { value: 88, label: 'T' },
        { value: 84, label: 'F' },
        { value: 79, label: 'S' },
        { value: 86, label: 'S' },
      ],
      callouts: [{ index: 6, label: '86', marker: 'none' }],
    })

    expect(geom.bars).toHaveLength(7)
    expect(geom.bars[6]?.active).toBe(true)
    expect(geom.bars[5]?.active).toBe(false)
    expect(geom.bars[6]?.path).toContain('Q ')
    expect(geom.bars[6]?.path).toContain('Z')
    expect(buildRoundedTopBarPath(10, 20, 12, 40, 2.5)).toMatch(/^M 10 60/)
  })

  it('handles empty, single-point, and flat constant series safely without NaN', () => {
    const emptyGeom = buildChartGeometry({ type: 'area', series: [] })
    expect(emptyGeom.points).toEqual([])
    expect(emptyGeom.pastPath).toBe('')
    expect(nearestPointIndex(50, emptyGeom.points)).toBeNull()

    const flatDomain = resolveDomain({ type: 'line', series: [{ value: 42 }, { value: 42 }] })
    expect(flatDomain[0]).toBeLessThan(42)
    expect(flatDomain[1]).toBeGreaterThan(42)

    expect(buildSmoothPath([{ x: 10, y: 20 }])).toBe('M 10 20')
    expect(buildStepPath([{ x: 0, y: 10 }, { x: 20, y: 5 }])).toBe('M 0 10 H 20 V 5')
  })
})

describe('TxMetricCard', () => {
  afterEach(() => {
    resetTxSurfaceRenderers()
  })

  enableAutoUnmount(afterEach)

  it('renders identity, hero value, unit, decoupled delta pill, meta, scope, and default solid surface', () => {
    const wrapper = mount(TxMetricCard, {
      props: {
        title: 'Grid price',
        value: '0.33',
        unit: '€/kWh',
        meta: 'Above avg 0.21 · cheap from 00:00',
        scope: 'Today · €/kWh',
        tone: 'coral',
        icon: 'i-carbon-flash',
        delta: { value: '57%', direction: 'up', tone: 'negative' },
        chart: SOLAR_CHART,
      },
    })

    expect(wrapper.classes()).toContain('tx-metric-card--surface-solid')
    expect(wrapper.classes()).toContain('tx-metric-card--tone-coral')
    const card = wrapper.find('.tx-metric-card__card')
    expect(card.classes()).toContain('tx-card')
    expect(card.classes()).toContain('is-solid')
    expect(card.classes()).toContain('is-bg-solid')
    expect(card.classes()).toContain('is-shadow-none')
    expect(wrapper.find('.tx-metric-card__title').text()).toBe('Grid price')
    expect(wrapper.find('.tx-metric-card__value').text()).toBe('0.33')
    expect(wrapper.find('.tx-metric-card__unit').text()).toBe('€/kWh')
    expect(wrapper.find('.tx-metric-card__delta').classes()).toContain('tx-metric-card__delta--negative')
    expect(wrapper.find('.tx-metric-card__delta').text()).toContain('57%')
    expect(wrapper.find('.tx-metric-card__meta').text()).toBe('Above avg 0.21 · cheap from 00:00')
    expect(wrapper.find('.tx-metric-card__scope').text()).toContain('Today · €/kWh')
    expect(wrapper.find('.tx-metric-card__svg').exists()).toBe(true)
  })

  it('upgrades to refraction surface under <TxSurfaceProvider mode="refraction"> when FX renderer is registered', () => {
    registerTxSurfaceRenderer({
      id: 'mock-fx',
      modes: ['refraction'],
      component: defineComponent({
        name: 'MockFxSurface',
        template: '<div class="mock-fx-surface" />',
      }),
    })
    const wrapper = mount(defineComponent({
      setup: () => () => h(TxSurfaceProvider, { mode: 'refraction' }, {
        default: () => h(TxMetricCard, { title: 'Solar', value: '1.9' }),
      }),
    }))
    expect(wrapper.find('.tx-metric-card').classes()).toContain('tx-metric-card--surface-refraction')
    expect(wrapper.find('.tx-metric-card__card').classes()).toContain('is-bg-refraction')
  })

  it('renders scope legend and emits click on pointer and keyboard when clickable', async () => {
    const wrapper = mount(TxMetricCard, {
      props: {
        title: 'Heat pump',
        value: '3.8',
        unit: 'COP',
        scope: 'Today · COP',
        scopeLegend: { shape: 'triangle', label: 'defrost' },
        clickable: true,
      },
    })

    const card = wrapper.find('.tx-metric-card__card')
    expect(card.attributes('role')).toBe('button')
    expect(card.attributes('tabindex')).toBe('0')
    expect(wrapper.find('.tx-metric-card__chevron').exists()).toBe(true)
    expect(wrapper.find('.tx-metric-card__scope-legend').text()).toContain('defrost')

    await card.trigger('click')
    await card.trigger('keydown', { key: 'Enter' })
    await card.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('click')).toHaveLength(3)
  })

  it('blocks activation and scrubbing when disabled or loading', async () => {
    const disabledWrapper = mount(TxMetricCard, {
      props: {
        title: 'Solar',
        value: '1.9',
        unit: 'kW',
        clickable: true,
        disabled: true,
        chart: SOLAR_CHART,
      },
    })

    const disabledCard = disabledWrapper.find('.tx-metric-card__card')
    expect(disabledCard.classes()).toContain('is-disabled')
    await disabledCard.trigger('click')
    expect(disabledWrapper.emitted('click')).toBeUndefined()

    const loadingWrapper = mount(TxMetricCard, {
      props: {
        title: 'Solar',
        value: '1.9',
        loading: true,
        chart: SOLAR_CHART,
      },
    })
    expect(loadingWrapper.attributes('aria-busy')).toBe('true')
    expect(loadingWrapper.find('.tx-metric-card__grid--skeleton').exists()).toBe(true)
    expect(loadingWrapper.find('.tx-metric-card__svg').exists()).toBe(false)
  })

  it('scrubs points via keyboard arrows and resets on Escape without triggering card click', async () => {
    const wrapper = mount(TxMetricCard, {
      props: {
        title: 'Solar',
        value: '1.9',
        unit: 'kW',
        scope: 'Today · kW',
        clickable: true,
        chart: SOLAR_CHART,
      },
    })

    const svg = wrapper.find('.tx-metric-card__svg')
    await svg.trigger('keydown', { key: 'Home' })
    expect(wrapper.emitted('pointHover')?.[0]?.[0]).toEqual({
      index: 0,
      point: SOLAR_CHART.series[0],
    })
    expect(wrapper.find('.tx-metric-card__readout').text()).toBe('06 · 0 kW')

    await svg.trigger('keydown', { key: 'ArrowRight' })
    await svg.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.find('.tx-metric-card__readout').text()).toBe('12 · 3.1 kW')

    await svg.trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('pointLeave')).toHaveLength(1)
    expect(wrapper.find('.tx-metric-card__readout').exists()).toBe(false)
    expect(wrapper.emitted('click')).toBeUndefined()
  })
})
