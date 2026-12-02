import type { ReactShowcasePart } from './types'
import { pickReactComponent } from './types'

export type ProReactDataShowcaseId
  = | 'allocation-bar'
    | 'charts'
    | 'code-editor'
    | 'command-palette'
    | 'diff-table'
    | 'markdown-editor'
    | 'metric-card'
    | 'search-panel'
    | 'spark-chart'
    | 'terminal'
    | 'text-morph'
    | 'version-capsule'
    | 'voice-beam'
    | 'voice-ring'

export const PRO_REACT_DATA_SHOWCASES: Readonly<Record<ProReactDataShowcaseId, ReactShowcasePart>> = {
  'allocation-bar': {
    reactCode: locale => `import { TxAllocationBar } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function AllocationBarDemo() {
  return (
    <TxAllocationBar
      detail
      segments={[
        { key: 'compute', label: '${locale === 'zh' ? '计算' : 'Compute'}', percent: 55 },
        { key: 'storage', label: '${locale === 'zh' ? '存储' : 'Storage'}', percent: 30 },
        { key: 'network', label: '${locale === 'zh' ? '网络' : 'Network'}', percent: 15 },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxAllocationBar = pickReactComponent(TuffexReact, 'TxAllocationBar')
      return React.createElement(TxAllocationBar, {
        detail: true,
        segments: [
          { key: 'compute', label: locale === 'zh' ? '计算' : 'Compute', percent: 55 },
          { key: 'storage', label: locale === 'zh' ? '存储' : 'Storage', percent: 30 },
          { key: 'network', label: locale === 'zh' ? '网络' : 'Network', percent: 15 },
        ],
      })
    },
  },

  charts: {
    reactCode: locale => `import { TxEChart, TxLineChart } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ChartsDemo() {
  return (
    <div className="tuff-demo-stack">
      <TxLineChart
        categories={['Mon', 'Tue', 'Wed', 'Thu', 'Fri']}
        series={[{ name: '${locale === 'zh' ? '请求数' : 'Requests'}', data: [120, 180, 165, 240, 290], area: true }]}
        height={220}
      />
      <TxEChart
        height={180}
        option={{
          xAxis: { type: 'category', data: ['Q1', 'Q2', 'Q3', 'Q4'] },
          yAxis: { type: 'value' },
          series: [{ type: 'bar', data: [42, 68, 84, 96] }],
        }}
      />
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxLineChart = pickReactComponent(TuffexReact, 'TxLineChart')
      return React.createElement(TxLineChart, {
        categories: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        series: [{ name: locale === 'zh' ? '请求数' : 'Requests', data: [120, 180, 165, 240, 290], area: true }],
        height: 220,
      })
    },
  },

  'code-editor': {
    reactCode: () => `import { TxCodeEditor } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function CodeEditorDemo() {
  return (
    <TxCodeEditor
      language="json"
      defaultValue={'{\\n  "name": "tuffex",\\n  "parity": 200\\n}'}
      showToolbar
      viewModeToggle
    />
  )
}`,
    renderReact: (React, TuffexReact) => {
      const TxCodeEditor = pickReactComponent(TuffexReact, 'TxCodeEditor')
      return React.createElement(TxCodeEditor, {
        language: 'json',
        defaultValue: '{\n  "name": "tuffex",\n  "parity": 200\n}',
        showToolbar: true,
        viewModeToggle: true,
      })
    },
  },

  'command-palette': {
    reactCode: locale => `import { useState } from 'react'
import { TxButton, TxCommandPalette } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function CommandPaletteDemo() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <TxButton variant="primary" onClick={() => setOpen(true)}>
        ${locale === 'zh' ? '打开命令面板' : 'Open command palette'}
      </TxButton>
      <TxCommandPalette
        open={open}
        onOpenChange={setOpen}
        commands={[
          { id: 'deploy', title: '${locale === 'zh' ? '发布新版本' : 'Deploy release'}', group: '${locale === 'zh' ? '操作' : 'Actions'}', shortcut: '⌘D' },
          { id: 'sync', title: '${locale === 'zh' ? '同步工作区' : 'Sync workspace'}', group: '${locale === 'zh' ? '操作' : 'Actions'}', shortcut: '⌘S' },
        ]}
      />
    </>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const TxCommandPalette = pickReactComponent(TuffexReact, 'TxCommandPalette')
      function Demo() {
        const [open, setOpen] = React.useState(false)
        return React.createElement(
          React.Fragment,
          null,
          React.createElement(TxButton, { variant: 'primary', onClick: () => setOpen(true) }, locale === 'zh' ? '打开命令面板' : 'Open command palette'),
          React.createElement(TxCommandPalette, {
            open,
            onOpenChange: setOpen,
            commands: [
              { id: 'deploy', title: locale === 'zh' ? '发布新版本' : 'Deploy release', group: locale === 'zh' ? '操作' : 'Actions', shortcut: '⌘D' },
              { id: 'sync', title: locale === 'zh' ? '同步工作区' : 'Sync workspace', group: locale === 'zh' ? '操作' : 'Actions', shortcut: '⌘S' },
            ],
          }),
        )
      }
      return React.createElement(Demo)
    },
  },

  'diff-table': {
    reactCode: locale => `import { TxDiffTable } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function DiffTableDemo() {
  return (
    <TxDiffTable
      title="${locale === 'zh' ? '待审变更' : 'Pending changes'}"
      play="settled"
      selectable
      footer
      columns={[
        { key: 'name', title: '${locale === 'zh' ? '配置项' : 'Setting'}' },
        { key: 'val', title: '${locale === 'zh' ? '值' : 'Value'}' },
      ]}
      rows={[
        { key: 'a', data: { name: 'Cache', val: '256 MB' }, change: 'removed' },
        { key: 'b', data: { name: 'Cache', val: '512 MB' }, change: 'added' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxDiffTable = pickReactComponent(TuffexReact, 'TxDiffTable')
      return React.createElement(TxDiffTable, {
        title: locale === 'zh' ? '待审变更' : 'Pending changes',
        play: 'settled',
        selectable: true,
        footer: true,
        columns: [
          { key: 'name', title: locale === 'zh' ? '配置项' : 'Setting' },
          { key: 'val', title: locale === 'zh' ? '值' : 'Value' },
        ],
        rows: [
          { key: 'a', data: { name: 'Cache', val: '256 MB' }, change: 'removed' },
          { key: 'b', data: { name: 'Cache', val: '512 MB' }, change: 'added' },
        ],
      })
    },
  },

  'markdown-editor': {
    reactCode: locale => `import { TxMarkdownEditor } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MarkdownEditorDemo() {
  return (
    <TxMarkdownEditor
      defaultValue="${locale === 'zh' ? '## 发布说明\\n\\n- 全量 **React** 原生适配' : '## Release notes\\n\\n- Added **native React** components'}"
      defaultMode="split"
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMarkdownEditor = pickReactComponent(TuffexReact, 'TxMarkdownEditor')
      return React.createElement(TxMarkdownEditor, {
        defaultValue: locale === 'zh' ? '## 发布说明\n\n- 全量 **React** 原生适配' : '## Release notes\n\n- Added **native React** components',
        defaultMode: 'split',
      })
    },
  },

  'metric-card': {
    reactCode: locale => `import { TxMetricCard } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MetricCardDemo() {
  return (
    <TxMetricCard
      title="${locale === 'zh' ? '光伏出力' : 'Solar output'}"
      value="4.2"
      unit="kW"
      delta={{ value: '12%', direction: 'up' }}
      scope="${locale === 'zh' ? '今日' : 'Today'}"
      chart={{ type: 'area', series: [{ value: 1.2 }, { value: 2.8 }, { value: 4.2 }] }}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMetricCard = pickReactComponent(TuffexReact, 'TxMetricCard')
      return React.createElement(TxMetricCard, {
        title: locale === 'zh' ? '光伏出力' : 'Solar output',
        value: '4.2',
        unit: 'kW',
        delta: { value: '12%', direction: 'up' },
        scope: locale === 'zh' ? '今日' : 'Today',
        chart: { type: 'area', series: [{ value: 1.2 }, { value: 2.8 }, { value: 4.2 }] },
      })
    },
  },

  'search-panel': {
    reactCode: locale => `import { TxSearchPanel } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function SearchPanelDemo() {
  return (
    <TxSearchPanel
      items={[
        { id: '1', label: '${locale === 'zh' ? '打开设置' : 'Open settings'}' },
        { id: '2', label: '${locale === 'zh' ? '切换工作区' : 'Switch workspace'}' },
      ]}
      placeholder="${locale === 'zh' ? '搜索命令或面板…' : 'Search actions...'}"
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxSearchPanel = pickReactComponent(TuffexReact, 'TxSearchPanel')
      return React.createElement(TxSearchPanel, {
        items: [
          { id: '1', label: locale === 'zh' ? '打开设置' : 'Open settings' },
          { id: '2', label: locale === 'zh' ? '切换工作区' : 'Switch workspace' },
        ],
        placeholder: locale === 'zh' ? '搜索命令或面板…' : 'Search actions...',
      })
    },
  },

  'spark-chart': {
    reactCode: locale => `import { TxChartScrubber, TxSparkChart } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function SparkChartDemo() {
  return (
    <TxChartScrubber pointCount={4} rows={[{ label: '${locale === 'zh' ? '延迟' : 'Latency'}', value: '24ms' }]}>
      <TxSparkChart
        grid
        series={[{ id: 'lat', data: [{ time: 1, value: 18 }, { time: 2, value: 24 }, { time: 3, value: 21 }, { time: 4, value: 26 }] }]}
      />
    </TxChartScrubber>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxChartScrubber = pickReactComponent(TuffexReact, 'TxChartScrubber')
      const TxSparkChart = pickReactComponent(TuffexReact, 'TxSparkChart')
      return React.createElement(
        TxChartScrubber,
        { pointCount: 4, rows: [{ label: locale === 'zh' ? '延迟' : 'Latency', value: '24ms' }] },
        React.createElement(TxSparkChart, {
          grid: true,
          series: [{ id: 'lat', data: [{ time: 1, value: 18 }, { time: 2, value: 24 }, { time: 3, value: 21 }, { time: 4, value: 26 }] }],
        }),
      )
    },
  },

  terminal: {
    reactCode: () => `import { TxTerminal } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function TerminalDemo() {
  return (
    <TxTerminal
      lines={['\\x1b[32m✓\\x1b[0m Build succeeded in 1.2s', '200 / 200 modules verified']}
      prompt="$"
    />
  )
}`,
    renderReact: (React, TuffexReact) => {
      const TxTerminal = pickReactComponent(TuffexReact, 'TxTerminal')
      return React.createElement(TxTerminal, {
        lines: ['\x1B[32m✓\x1B[0m Build succeeded in 1.2s', '200 / 200 modules verified'],
        prompt: '$',
      })
    },
  },

  'text-morph': {
    reactCode: locale => `import { useState } from 'react'
import { TxButton, TxTextMorph } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function TextMorphDemo() {
  const [value, setValue] = useState(12480)
  return (
    <div className="tuff-demo-row">
      <TxTextMorph text={value} spring="smooth" numbers />
      <TxButton onClick={() => setValue(v => v + 137)}>${locale === 'zh' ? '递增数值' : 'Increment'}</TxButton>
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxButton = pickReactComponent(TuffexReact, 'TxButton')
      const TxTextMorph = pickReactComponent(TuffexReact, 'TxTextMorph')
      function Demo() {
        const [value, setValue] = React.useState(12480)
        return React.createElement(
          'div',
          { className: 'tuff-fw-stage__row' },
          React.createElement(TxTextMorph, { text: value, spring: 'smooth', numbers: true }),
          React.createElement(TxButton, { onClick: () => setValue(v => v + 137) }, locale === 'zh' ? '递增数值' : 'Increment'),
        )
      }
      return React.createElement(Demo)
    },
  },

  'version-capsule': {
    reactCode: locale => `import { TxVersionCapsule, TxVersionDownloadPanel, TxVersionHistoryPanel } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function VersionCapsuleDemo() {
  return (
    <TxVersionCapsule
      version="v2.5.0-beta.1"
      channel="BETA"
      downloadPanel={
        <TxVersionDownloadPanel
          builds={[{ id: 'mac', name: '${locale === 'zh' ? 'macOS · Apple Silicon' : 'macOS · Apple Silicon'}', recommended: true }]}
        />
      }
      historyPanel={
        <TxVersionHistoryPanel
          entries={[{ id: '1', tag: 'v2.4.9', channel: 'STABLE', tone: 'stable' }]}
        />
      }
    />
  )
}`,
    renderReact: (React, TuffexReact) => {
      const TxVersionCapsule = pickReactComponent(TuffexReact, 'TxVersionCapsule')
      const TxVersionDownloadPanel = pickReactComponent(TuffexReact, 'TxVersionDownloadPanel')
      const TxVersionHistoryPanel = pickReactComponent(TuffexReact, 'TxVersionHistoryPanel')
      return React.createElement(TxVersionCapsule, {
        version: 'v2.5.0-beta.1',
        channel: 'BETA',
        downloadPanel: React.createElement(TxVersionDownloadPanel, {
          builds: [{ id: 'mac', name: 'macOS · Apple Silicon', recommended: true }],
        }),
        historyPanel: React.createElement(TxVersionHistoryPanel, {
          entries: [{ id: '1', tag: 'v2.4.9', channel: 'STABLE', tone: 'stable' }],
        }),
      })
    },
  },

  'voice-beam': {
    reactCode: locale => `import { TxVoiceBeam } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function VoiceBeamDemo() {
  return (
    <TxVoiceBeam level={0.6} colorVariant="colorful">
      <div style={{ padding: 16 }}>${locale === 'zh' ? '正在聆听…' : 'Listening…'}</div>
    </TxVoiceBeam>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxVoiceBeam = pickReactComponent(TuffexReact, 'TxVoiceBeam')
      return React.createElement(
        TxVoiceBeam,
        { level: 0.6, colorVariant: 'colorful' },
        React.createElement('div', { style: { padding: 16 } }, locale === 'zh' ? '正在聆听…' : 'Listening…'),
      )
    },
  },

  'voice-ring': {
    reactCode: () => `import { TxVoiceRing } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function VoiceRingDemo() {
  return <TxVoiceRing state="listening" level={0.5} size={96} />
}`,
    renderReact: (React, TuffexReact) => {
      const TxVoiceRing = pickReactComponent(TuffexReact, 'TxVoiceRing')
      return React.createElement(TxVoiceRing, {
        state: 'listening',
        level: 0.5,
        size: 96,
      })
    },
  },
}
