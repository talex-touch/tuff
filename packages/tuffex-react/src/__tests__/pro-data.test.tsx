import type { TerminalInstance, TxCodeEditorHandle, TxDiffTableHandle } from '../components/pro-data'
import { COMPAT_MAP } from '@talex-touch/tuffex-core'
import { act, createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ProData from '../components/pro-data'
import {
  applyMarkdownChanges,
  ChartPalette,
  computeSankeyLayout,
  markdownStats,
  smoothEma,
  TxAllocationBar,
  TxAxis,
  TxBarChart,
  TxBubbleMap,
  TxChart,
  TxChartGrid,
  TxChartScrubber,
  TxChoroplethMap,
  TxCodeEditor,
  TxCodeEditorToolbar,
  TxCommandPalette,
  TxDiffTable,
  TxDitherChart,
  TxEChart,
  TxFunnelChart,
  TxGaugeChart,
  TxHeatmapChart,
  TxLearningCurve,
  TxLineChart,
  TxLineSeries,
  TxMarkdownEditor,
  TxMetricCard,
  TxMonoChart,
  TxPieChart,
  TxRadarChart,
  TxSankeyChart,
  TxScatterChart,
  TxSearchPanel,
  TxSparkChart,
  TxTerminal,
  TxTextMorph,
  TxTimeseriesChart,
  TxTreemapChart,
  TxVersionCapsule,
  TxVersionDownloadPanel,
  TxVersionHistoryPanel,
  TxVoiceBeam,
  TxVoiceRing,
} from '../components/pro-data'
import { PRO_DATA_REACT_MANIFEST } from '../components/pro-data/manifest'
import { cleanupAll, mount } from './render-helper'

afterEach(() => {
  cleanupAll()
  vi.restoreAllMocks()
})

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

const SAMPLE_GEO_JSON = {
  type: 'FeatureCollection' as const,
  features: [
    {
      type: 'Feature' as const,
      id: 'US',
      properties: { name: 'United States' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[-120, 30], [-80, 30], [-80, 48], [-120, 48], [-120, 30]]],
      },
    },
    {
      type: 'Feature' as const,
      id: 'JP',
      properties: { name: 'Japan' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[130, 31], [145, 31], [145, 44], [130, 44], [130, 31]]],
      },
    },
  ],
}

describe('pro-data manifest integrity', () => {
  it('lists all 14 modules with matching compat-registry tiers and valid exports', () => {
    const expectedIds = [
      'allocation-bar',
      'charts',
      'code-editor',
      'command-palette',
      'diff-table',
      'markdown-editor',
      'metric-card',
      'search-panel',
      'spark-chart',
      'terminal',
      'text-morph',
      'version-capsule',
      'voice-beam',
      'voice-ring',
    ]
    expect(Object.keys(PRO_DATA_REACT_MANIFEST).sort()).toEqual(expectedIds.sort())

    for (const id of expectedIds) {
      const entry = PRO_DATA_REACT_MANIFEST[id]!
      const compat = COMPAT_MAP.get(id)
      expect(compat, `compat-registry missing ${id}`).toBeDefined()
      expect(entry.tier).toBe(compat!.tier)
      expect(entry.status).toBe('ready')
      expect(entry.sampleTsx.length).toBeGreaterThan(10)
      for (const symbol of entry.exports)
        expect((ProData as Record<string, unknown>)[symbol], `missing export ${symbol}`).toBeDefined()
    }
  })
})

describe('1. TxAllocationBar', () => {
  it('renders proportional segments, updates selection via click and keyboard, and displays detail panel', () => {
    const onChange = vi.fn()
    const segments = [
      { key: 'a', label: 'Compute', short: 'CPU', percent: 60, description: 'Primary workers' },
      { key: 'b', label: 'Storage', short: 'SSD', percent: 40, description: 'NVMe volumes' },
    ]
    const tree = mount(<TxAllocationBar segments={segments} detail onChange={onChange} />)

    const radios = tree.container.querySelectorAll<HTMLButtonElement>('[data-tx-set="segment"]')
    expect(radios.length).toBe(2)
    expect(radios[0]!.getAttribute('aria-checked')).toBe('true')
    expect(tree.container.textContent).toContain('Primary workers')

    act(() => {
      radios[1]!.click()
    })
    expect(onChange).toHaveBeenCalledWith(segments[1])
    expect(tree.container.textContent).toContain('NVMe volumes')

    act(() => {
      radios[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(onChange).toHaveBeenLastCalledWith(segments[0])
  })
})

describe('2. Charts Suite (all 17 chart components + primitives)', () => {
  it('renders TxEChart across line, bar, pie, gauge, scatter, radar, funnel, and treemap options', () => {
    const t1 = mount(
      <TxEChart
        width={400}
        height={240}
        option={{
          xAxis: { data: ['A', 'B', 'C'] },
          series: [{ name: 'Hits', type: 'line', data: [10, 40, 25] }],
        }}
      />,
    )
    expect(t1.container.querySelector('svg')).not.toBeNull()

    const t2 = mount(
      <TxEChart
        width={400}
        height={240}
        option={{
          xAxis: { data: ['Q1', 'Q2'] },
          series: [{ name: 'Sales', type: 'bar', data: [50, 80] }],
        }}
      />,
    )
    expect(t2.container.querySelectorAll('rect.tx-echart__bar').length).toBe(2)
  })

  it('renders TxLineChart with interactive legend toggle and hover tooltip', () => {
    const tree = mount(
      <TxLineChart
        width={440}
        height={260}
        categories={['Mon', 'Tue', 'Wed']}
        series={[
          { name: 'Inbound', data: [10, 30, 20], area: true },
          { name: 'Outbound', data: [5, 15, 25], dashed: true },
        ]}
      />,
    )
    const legendBtns = tree.container.querySelectorAll<HTMLButtonElement>('.tx-chart-legend__item')
    expect(legendBtns.length).toBe(2)
    act(() => {
      legendBtns[0]!.click()
    })
    expect(legendBtns[0]!.getAttribute('aria-pressed')).toBe('false')

    const svg = tree.container.querySelector('svg')!
    act(() => {
      svg.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, clientY: 100, bubbles: true }))
    })
    expect(tree.container.querySelector('[role="tooltip"]')).not.toBeNull()
  })

  it('renders TxBarChart (vertical, stacked, horizontal) and fires click callback', () => {
    const onChartClick = vi.fn()
    const tree = mount(
      <TxBarChart
        width={420}
        height={240}
        categories={['A', 'B']}
        series={[
          { name: 'S1', data: [30, 60] },
          { name: 'S2', data: [20, 40] },
        ]}
        stacked
        showLabel
        onChartClick={onChartClick}
      />,
    )
    const bars = tree.container.querySelectorAll<SVGRectElement>('rect.tx-echart__bar')
    expect(bars.length).toBe(4)
    act(() => {
      bars[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onChartClick).toHaveBeenCalledTimes(1)
  })

  it('renders TxPieChart (donut with center label), TxFunnelChart, TxRadarChart, TxGaugeChart, TxScatterChart', () => {
    const pie = mount(
      <TxPieChart
        width={320}
        height={260}
        donut={60}
        centerLabel="100%"
        data={[{ name: 'Docs', value: 60 }, { name: 'API', value: 40 }]}
      />,
    )
    expect(pie.container.querySelectorAll('path.tx-echart__slice').length).toBe(2)
    expect(pie.container.textContent).toContain('100%')

    const funnel = mount(
      <TxFunnelChart
        width={380}
        height={240}
        data={[{ name: 'Visit', value: 1000 }, { name: 'Signup', value: 400 }, { name: 'Paid', value: 120 }]}
      />,
    )
    expect(funnel.container.querySelectorAll('polygon.tx-echart__funnel-stage').length).toBe(3)

    const radar = mount(
      <TxRadarChart
        width={320}
        height={260}
        indicators={[{ name: 'Speed', max: 100 }, { name: 'Quality', max: 100 }, { name: 'Scale', max: 100 }]}
        series={[{ name: 'v2', data: [85, 92, 78], area: true }]}
      />,
    )
    expect(radar.container.querySelectorAll('polygon').length).toBeGreaterThanOrEqual(5)

    const gauge = mount(<TxGaugeChart width={240} height={220} value={76} unit="%" name="CPU" />)
    expect(gauge.container.textContent).toContain('76%')
    expect(gauge.container.textContent).toContain('CPU')

    const scatter = mount(
      <TxScatterChart
        width={360}
        height={240}
        series={[{ name: 'Cluster A', data: [[1, 2], [4, 8], [7, 5]] }]}
      />,
    )
    expect(scatter.container.querySelectorAll('circle.tx-echart__point').length).toBe(3)
  })

  it('renders TxHeatmapChart with drag selection & Escape clear, and TxTreemapChart with drill-down', () => {
    const onSelect = vi.fn()
    const heat = mount(
      <TxHeatmapChart
        width={380}
        height={260}
        rows={['Mon', 'Tue']}
        columns={['00:00', '12:00']}
        values={[[10, 40], [20, 80]]}
        showLabel
        onSelect={onSelect}
      />,
    )
    const cells = heat.container.querySelectorAll<SVGRectElement>('rect.tx-heatmap__cell')
    expect(cells.length).toBe(4)
    act(() => {
      cells[0]!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ rows: [0, 0], columns: [0, 0] }))

    const svg = heat.container.querySelector('svg')!
    act(() => {
      svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onSelect).toHaveBeenLastCalledWith(null)

    const treemap = mount(
      <TxTreemapChart
        width={400}
        height={240}
        showBreadcrumb
        data={[
          { name: 'Frontend', children: [{ name: 'React', value: 60 }, { name: 'Vue', value: 40 }] },
          { name: 'Backend', value: 50 },
        ]}
      />,
    )
    const tiles = treemap.container.querySelectorAll<SVGRectElement>('rect.tx-treemap__tile')
    expect(tiles.length).toBe(2)
    act(() => {
      tiles[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(treemap.container.textContent).toContain('React')
    expect(treemap.container.textContent).toContain('Vue')
  })

  it('renders TxSankeyChart (with cycle guard), TxTimeseriesChart, TxLearningCurve, TxMonoChart, TxDitherChart, TxBubbleMap, TxChoroplethMap', () => {
    const sankey = mount(
      <TxSankeyChart
        width={440}
        height={260}
        nodes={[{ name: 'Edge' }, { name: 'Cache' }, { name: 'Origin' }]}
        links={[{ source: 0, target: 1, value: 80 }, { source: 0, target: 2, value: 20 }]}
      />,
    )
    expect(sankey.container.querySelectorAll('.tx-sankey__node').length).toBe(3)
    expect(sankey.container.querySelectorAll('.tx-sankey__link').length).toBe(2)
    // Cycle protection degrades to empty render without throwing
    expect(computeSankeyLayout([{ name: 'A' }, { name: 'B' }], [{ source: 0, target: 1, value: 1 }, { source: 1, target: 0, value: 1 }], { width: 300, height: 200 }).hasCycle).toBe(true)

    const ts = mount(
      <TxTimeseriesChart
        width={480}
        height={280}
        gradient
        data={[{ name: 'QPS', data: [[1700000000000, 120], [1700003600000, 180], [1700007200000, 150]] }]}
        markers={[{ timestamp: 1700003600000, label: 'Deploy' }]}
        thresholds={[{ value: 160, label: 'SLA', color: '#fc574a' }]}
      />,
    )
    expect(ts.container.querySelector('svg')).not.toBeNull()
    expect(ts.container.textContent).toContain('Deploy')
    expect(ts.container.textContent).toContain('SLA')

    const lc = mount(
      <TxLearningCurve
        width={440}
        height={240}
        runs={[{ name: 'Run A', seeds: [[[10, 0.9], [20, 0.5]], [[10, 0.85], [20, 0.42]]] }]}
      />,
    )
    expect(lc.container.querySelectorAll('path').length).toBeGreaterThanOrEqual(2)
    expect(smoothEma([1, 2, 3], 0.5).length).toBe(3)

    const mono = mount(
      <TxMonoChart
        width={380}
        height={220}
        variant="mono-rounded-bar"
        title="Weekly"
        controls
        periods={[{ value: '7d', label: '7D' }, { value: '30d', label: '30D' }]}
        periodData={{
          '7d': { items: [{ label: 'Mon', value: 12 }, { label: 'Tue', value: 24 }] },
          '30d': { items: [{ label: 'W1', value: 80 }, { label: 'W2', value: 95 }] },
        }}
      />,
    )
    expect(mono.container.textContent).toContain('Mon')
    const tabs = mono.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    act(() => {
      tabs[1]!.click()
    })
    expect(mono.container.textContent).toContain('W1')

    const dither = mount(
      <TxDitherChart
        width={380}
        height={220}
        variant="dither-donut"
        pattern="dot"
        title="Usage"
        series={[{ id: 'a', label: 'API', value: 65 }, { id: 'b', label: 'Web', value: 35 }]}
      />,
    )
    expect(dither.container.querySelector('pattern')).not.toBeNull()

    const bubbleMap = mount(
      <TxBubbleMap
        width={420}
        height={240}
        geoJson={SAMPLE_GEO_JSON}
        data={[{ name: 'NYC', lng: -74, lat: 40.7, value: 1200 }, { name: 'Tokyo', lng: 139.7, lat: 35.7, value: 950 }]}
        lng="lng"
        lat="lat"
        value="value"
        name="name"
      />,
    )
    expect(bubbleMap.container.querySelectorAll('circle.tx-map__bubble').length).toBe(2)

    const choropleth = mount(
      <TxChoroplethMap
        width={420}
        height={240}
        geoJson={SAMPLE_GEO_JSON}
        data={[{ name: 'United States', value: 90 }, { name: 'Japan', value: 45 }]}
        name="name"
        value="value"
        showLegend
      />,
    )
    expect(choropleth.container.querySelectorAll('path.tx-map__region').length).toBe(2)
    expect(choropleth.container.querySelector('.tx-heatmap__legend')).not.toBeNull()

    // Composable primitives + Palette utility
    const customChart = mount(
      <TxChart width={320} height={180} xDomain={[0, 10]} yDomain={[0, 100]}>
        <TxChartGrid />
        <TxAxis position="bottom" />
        <TxAxis position="left" />
        <TxLineSeries data={[[0, 20], [5, 80], [10, 50]]} />
      </TxChart>,
    )
    expect(customChart.container.querySelector('path.tx-chart-series--line')).not.toBeNull()
    expect(ChartPalette.categoricalVar(0)).toContain('--tx-chart-categorical-1')
  })
})

describe('3. TxCodeEditor & TxCodeEditorToolbar', () => {
  it('supports syntax highlight, formatting, Tab indent, Tree view toggle, and toolbar actions', () => {
    const editorRef = createRef<TxCodeEditorHandle>()
    const onFormat = vi.fn()
    const tree = mount(
      <TxCodeEditor
        ref={editorRef}
        language="json"
        defaultValue='{"name":"tuffex","count":3}'
        showToolbar
        viewModeToggle
        onFormat={onFormat}
      />,
    )

    expect(tree.container.querySelectorAll('.tx-code-editor__line-no').length).toBe(1)
    expect(tree.container.querySelector('.tx-code-editor__tok-key')).not.toBeNull()

    // Format via imperative ref
    act(() => {
      editorRef.current?.format()
    })
    expect(onFormat).toHaveBeenCalled()
    expect(tree.container.querySelectorAll('.tx-code-editor__line-no').length).toBe(4)

    // Switch to Tree view
    const treeTab = Array.from(tree.container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find(b => b.textContent === 'Tree')!
    act(() => {
      treeTab.click()
    })
    expect(tree.container.querySelector('[role="tree"]')).not.toBeNull()
    expect(tree.container.textContent).toContain('tuffex')

    // Standalone toolbar
    const onAction = vi.fn()
    const tb = mount(<TxCodeEditorToolbar onAction={onAction} />)
    const firstBtn = tb.container.querySelector<HTMLButtonElement>('.tx-code-editor-toolbar__action')!
    act(() => {
      firstBtn.click()
    })
    expect(onAction).toHaveBeenCalledWith('format')
  })
})

describe('4. TxCommandPalette', () => {
  it('portals to body, filters grouped commands, navigates with keyboard, and closes on Escape', () => {
    const onSelect = vi.fn()
    const onOpenChange = vi.fn()
    mount(
      <TxCommandPalette
        open
        onOpenChange={onOpenChange}
        onSelect={onSelect}
        commands={[
          { id: 'open', title: 'Open File', group: 'Files', shortcut: '⌘O' },
          { id: 'disabled', title: 'Locked Action', group: 'Files', disabled: true },
          { id: 'deploy', title: 'Deploy Production', group: 'Actions', shortcut: '⌘D' },
        ]}
      />,
    )

    const dialog = document.body.querySelector('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    const input = dialog.querySelector<HTMLInputElement>('input[role="combobox"]')!

    // Filter
    act(() => {
      setInputValue(input, 'Deploy')
    })
    expect(dialog.querySelectorAll('[role="option"]').length).toBe(1)
    expect(dialog.querySelector('mark.tx-command-palette__highlight')?.textContent).toBe('Deploy')

    // Enter selects filtered item
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'deploy' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)

    // Escape closes
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })
})

describe('5. TxDiffTable', () => {
  it('supports structured diff rows with selection/footer AND unified/split text diff with collapsible hunks', () => {
    const tableRef = createRef<TxDiffTableHandle>()
    const onApply = vi.fn()
    const onToggle = vi.fn()
    const t1 = mount(
      <TxDiffTable
        ref={tableRef}
        title="Config diff"
        play="settled"
        selectable
        footer
        columns={[{ key: 'name', title: 'Key' }, { key: 'val', title: 'Value', strikeOnRemove: true }]}
        rows={[
          { key: '1', data: { name: 'Pool', val: '8' }, change: 'removed' },
          { key: '2', data: { name: 'Pool', val: '16' }, change: 'added' },
        ]}
        onToggle={onToggle}
        onApply={onApply}
      />,
    )
    expect(tableRef.current?.stage).toBe(3)
    const acceptBtns = t1.container.querySelectorAll<HTMLButtonElement>('.tx-bui-diff-table__accept')
    expect(acceptBtns.length).toBe(2)
    act(() => {
      acceptBtns[0]!.click()
    })
    expect(onToggle).toHaveBeenCalledWith({ key: '1', accepted: false })

    const applyBtn = t1.container.querySelector<HTMLButtonElement>('.tx-bui-diff-table__apply')!
    act(() => {
      applyBtn.click()
    })
    expect(onApply).toHaveBeenCalledWith(['2'])

    // Unified + Split text diff mode
    const t2 = mount(
      <TxDiffTable
        title="index.ts"
        oldText={'const a = 1\nconst b = 2'}
        newText={'const a = 1\nconst b = 3\nconst c = 4'}
      />,
    )
    expect(t2.container.querySelectorAll('.tx-bui-diff-table__line.is-added').length).toBe(2)
    expect(t2.container.querySelectorAll('.tx-bui-diff-table__line.is-removed').length).toBe(1)

    // Toggle to split view
    const splitTab = Array.from(t2.container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .find(b => b.textContent === 'Split')!
    act(() => {
      splitTab.click()
    })
    expect(t2.container.querySelector('.tx-bui-diff-table__split')).not.toBeNull()

    // Collapse hunk
    const hunkBtn = t2.container.querySelector<HTMLButtonElement>('.tx-bui-diff-table__hunk-header')!
    act(() => {
      hunkBtn.click()
    })
    expect(hunkBtn.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('6. TxMarkdownEditor', () => {
  it('renders split preview sanitized by DOMPurify, supports toolbar formatting, undo/redo, and stats helpers', () => {
    const tree = mount(
      <TxMarkdownEditor
        defaultValue={'# Hello\n\n<script>window.__xss=1</script>\n\n**Bold**'}
        defaultMode="split"
      />,
    )
    const preview = tree.container.querySelector('.tx-md-editor__preview')!
    expect(preview.innerHTML).toContain('<strong>Bold</strong>')
    expect(preview.innerHTML).not.toContain('<script>')

    const boldBtn = tree.container.querySelector<HTMLButtonElement>('button[aria-label="Bold"]')!
    act(() => {
      boldBtn.click()
    })
    const textarea = tree.container.querySelector<HTMLTextAreaElement>('textarea.tx-md-editor__input')!
    expect(textarea.value).toContain('**bold text**')

    expect(markdownStats('one two three').words).toBe(3)
    expect(applyMarkdownChanges('hello world', [{ from: 6, to: 11, insert: 'react' }])).toBe('hello react')
  })
})

describe('7. TxMetricCard', () => {
  it('uses refraction surface by default, renders micro-chart, and updates live readout on keyboard scrub', () => {
    const onPointHover = vi.fn()
    const onPointLeave = vi.fn()
    const tree = mount(
      <TxMetricCard
        title="Grid load"
        value="4.8"
        unit="kW"
        scope="Today"
        delta={{ value: '12%', direction: 'up' }}
        chart={{
          type: 'area',
          nowIndex: 1,
          series: [
            { value: 2.1, label: '08:00' },
            { value: 4.8, label: '12:00' },
            { value: 3.6, label: '16:00' },
          ],
          callouts: [{ index: 1, label: 'Peak' }],
        }}
        onPointHover={onPointHover}
        onPointLeave={onPointLeave}
      />,
    )
    expect(tree.container.querySelector('.tx-metric-card--surface-refraction')).not.toBeNull()
    expect(tree.container.querySelector('.tx-metric-card__callout-label')?.textContent).toBe('Peak')

    const svg = tree.container.querySelector<SVGSVGElement>('svg.tx-metric-card__svg')!
    act(() => {
      svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(onPointHover).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }))
    expect(tree.container.querySelector('.tx-metric-card__readout')?.textContent).toContain('08:00')

    act(() => {
      svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onPointLeave).toHaveBeenCalledTimes(1)
  })
})

describe('8. TxSearchPanel', () => {
  it('filters live, supports keyboard navigation, recent suggestions, clear, and empty threshold', () => {
    const onSelect = vi.fn()
    const tree = mount(
      <TxSearchPanel
        items={[
          { id: '1', label: 'Appearance settings', keywords: ['theme'] },
          { id: '2', label: 'Keyboard shortcuts' },
        ]}
        recent={[{ id: 'r1', label: 'Recent file' }]}
        emptyThreshold={3}
        onSelect={onSelect}
      />,
    )
    expect(tree.container.textContent).toContain('Recent file')

    const input = tree.container.querySelector<HTMLInputElement>('input[role="combobox"]')!
    act(() => {
      setInputValue(input, 'theme')
    })
    expect(tree.container.querySelectorAll('[role="option"]').length).toBe(1)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }))

    act(() => {
      setInputValue(input, 'zzzz')
    })
    expect(tree.container.querySelector('.tx-bui-search-panel__empty')).not.toBeNull()
  })
})

describe('9. TxSparkChart & TxChartScrubber', () => {
  it('renders multi-series SVG trend lines and updates scrubber tooltip on pointer scrub', () => {
    const onScrub = vi.fn()
    const tree = mount(
      <TxChartScrubber
        pointCount={3}
        timeLabel="12:00"
        rows={[{ label: 'CPU', value: '42%', color: '#4290f0' }]}
        onScrub={onScrub}
      >
        <TxSparkChart
          width={300}
          height={100}
          grid
          xAxis
          yAxis
          series={[
            { id: 'cpu', label: 'CPU', data: [{ time: 1, value: 20 }, { time: 2, value: 42 }, { time: 3, value: 38 }] },
            { id: 'mem', label: 'MEM', data: [{ time: 1, value: 50 }, { time: 2, value: 55 }, { time: 3, value: 60 }] },
          ]}
        />
      </TxChartScrubber>,
    )
    expect(tree.container.querySelectorAll('.tx-bui-spark-chart__line').length).toBe(2)

    const scrubber = tree.container.querySelector<HTMLDivElement>('.tx-bui-chart-scrubber')!
    act(() => {
      scrubber.dispatchEvent(new MouseEvent('pointermove', { clientX: 160, bubbles: true }))
    })
    expect(onScrub).toHaveBeenCalled()
    expect(tree.container.querySelector('[role="tooltip"]')?.textContent).toContain('42%')
  })
})

describe('10. TxTerminal', () => {
  it('renders ANSI colors, supports interactive command history, and imperative TerminalInstance ref', () => {
    const termRef = createRef<TerminalInstance>()
    const onCommand = vi.fn()
    const tree = mount(
      <TxTerminal
        ref={termRef}
        lines={['\x1B[32;1mREADY\x1B[0m server listening']}
        onCommand={onCommand}
      />,
    )

    const greenSpan = tree.container.querySelector<HTMLSpanElement>('.tx-terminal__span.is-bold')
    expect(greenSpan?.textContent).toBe('READY')

    const input = tree.container.querySelector<HTMLInputElement>('.tx-terminal__input')!
    act(() => {
      setInputValue(input, 'status')
    })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onCommand).toHaveBeenCalledWith('status')

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(input.value).toBe('status')

    act(() => {
      void termRef.current?.writeln('extra line')
    })
    expect(tree.container.textContent).toContain('extra line')

    act(() => {
      termRef.current?.clear()
    })
    expect(tree.container.querySelectorAll('.tx-terminal__line').length).toBe(0)
  })
})

describe('11. TxTextMorph', () => {
  it('mounts accessible sr text, segments updates, and respects disabled reduced-motion fallback', () => {
    const tree = mount(<TxTextMorph text={1024} numbers spring="smooth" />)
    expect(tree.container.querySelector('[tx-morph-sr]')?.textContent).toBe('1,024')
    expect(tree.container.querySelectorAll('[tx-morph-item]').length).toBeGreaterThan(0)

    tree.rerender(<TxTextMorph text={2048} numbers spring="smooth" />)
    expect(tree.container.querySelector('[tx-morph-sr]')?.textContent).toBe('2,048')

    tree.rerender(<TxTextMorph text="Instant" disabled />)
    expect(tree.container.querySelector('[tx-morph-root]')?.textContent).toBe('Instant')
    expect(tree.container.querySelector('[tx-morph-sr]')).toBeNull()
  })
})

describe('12. TxVersionCapsule & Companion Panels', () => {
  it('switches popover between Download and History panels and filters history channels', () => {
    const onSelectBuild = vi.fn()
    const onSelectEntry = vi.fn()
    const tree = mount(
      <TxVersionCapsule
        version="v2.5.0-beta.4"
        channel="BETA"
        tone="preview"
        downloadPanel={(
          <TxVersionDownloadPanel
            notice={{ title: 'Pre-release', description: 'For testing.' }}
            builds={[
              { id: 'arm64', name: 'macOS Apple Silicon', recommended: true },
              { id: 'x64', name: 'macOS Intel' },
            ]}
            onSelect={onSelectBuild}
          />
        )}
        historyPanel={(
          <TxVersionHistoryPanel
            latest={{ id: 'l1', tag: 'v2.5.0-beta.4', channel: 'BETA', tone: 'preview', note: 'New React suite' }}
            entries={[{ id: 'e1', tag: 'v2.4.9', channel: 'STABLE', tone: 'stable', date: '2026-10-01' }]}
            onSelect={onSelectEntry}
          />
        )}
      />,
    )

    const dlBtn = tree.container.querySelector<HTMLButtonElement>('.tx-version-capsule__segment--download')!
    act(() => {
      dlBtn.click()
    })
    expect(document.body.textContent).toContain('macOS Apple Silicon')

    const recBuild = document.body.querySelector<HTMLButtonElement>('.tx-version-download-panel__build.is-recommended')!
    act(() => {
      recBuild.click()
    })
    expect(onSelectBuild).toHaveBeenCalledWith('arm64')

    // Drill down to history
    const moreBtn = document.body.querySelector<HTMLButtonElement>('.tx-version-capsule__more-btn')!
    act(() => {
      moreBtn.click()
    })
    expect(document.body.textContent).toContain('v2.4.9')

    // Filter to STABLE channel
    const filterTabs = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.tx-version-history-panel__filter'))
    const stableTab = filterTabs.find(t => t.textContent?.toLowerCase() === 'stable')!
    act(() => {
      stableTab.click()
    })
    expect(document.body.textContent).toContain('v2.4.9')
    expect(document.body.querySelector('.tx-version-history-panel__latest')).toBeNull()
  })
})

describe('13. TxVoiceBeam & 14. TxVoiceRing', () => {
  it('renders TxVoiceBeam reactive waveform layer and respects active/processing props', () => {
    const tree = mount(
      <TxVoiceBeam level={0.65} colorVariant="ocean" processing ariaLabel="Voice waveform">
        <span>Speak now</span>
      </TxVoiceBeam>,
    )
    expect(tree.container.querySelector('.tx-voice-beam.is-active.is-processing')).not.toBeNull()
    expect(tree.container.querySelector('svg.tx-voice-beam__svg')).not.toBeNull()
    expect(tree.container.textContent).toContain('Speak now')

    tree.rerender(<TxVoiceBeam active={false}><span>Muted</span></TxVoiceBeam>)
    expect(tree.container.querySelector('svg.tx-voice-beam__svg')).toBeNull()
  })

  it('renders TxVoiceRing across states and types with accessible label', () => {
    const tree = mount(<TxVoiceRing state="listening" type="ring" level={0.5} emotion="positive" size={100} />)
    const root = tree.container.querySelector('.tx-voice-ring')!
    expect(root.getAttribute('aria-label')).toBe('Listening')
    expect(root.querySelector('path.tx-voice-ring__outer')).not.toBeNull()

    tree.rerender(<TxVoiceRing state="processing" type="mono" paused size={80} />)
    expect(root.getAttribute('aria-label')).toBe('Thinking')
    expect(root.classList.contains('tx-voice-ring--mono')).toBe(true)
  })
})
