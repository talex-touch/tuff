// @vitest-environment jsdom
import type {
  PerformanceProcessTreeReport,
  PerformanceResourceReport
} from '@talex-touch/utils/transport/events/types'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import SettingPerformance from './SettingPerformance.vue'

const mocks = vi.hoisted(() => {
  const { ref: vRef, shallowRef: vShallowRef } = require('vue') as typeof import('vue')
  return {
    report: vShallowRef<PerformanceResourceReport | null>(null),
    history: vShallowRef<
      Array<{
        capturedAt: number
        cpuPercent: number
        workingSetBytes: number
        mainThreadCpuPercent: number | null
      }>
    >([]),
    processTree: vShallowRef<PerformanceProcessTreeReport | null>(null),
    error: vRef(false),
    treeError: vRef(false),
    loading: vRef(false),
    treeLoading: vRef(false),
    paused: vRef(false),
    sampling: vRef(true),
    togglePaused: vi.fn(),
    retry: vi.fn(),
    sampleProcessTree: vi.fn()
  }
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    te: () => false,
    locale: ref('zh-CN')
  })
}))

vi.mock('./usePerformanceReport', () => ({
  usePerformanceReport: () => ({
    report: mocks.report,
    history: mocks.history,
    processTree: mocks.processTree,
    error: mocks.error,
    treeError: mocks.treeError,
    loading: mocks.loading,
    treeLoading: mocks.treeLoading,
    paused: mocks.paused,
    sampling: mocks.sampling,
    togglePaused: mocks.togglePaused,
    retry: mocks.retry,
    sampleProcessTree: mocks.sampleProcessTree
  })
}))

vi.mock('@talex-touch/tuffex/skeleton', async () => {
  const { computed, toValue } = await import('vue')
  return {
    TxSkeleton: {
      template: '<div class="tx-skeleton-stub" />'
    },
    useDeferredLoading: (source: () => boolean) => computed(() => toValue(source))
  }
})

vi.mock('@talex-touch/tuffex-charts/spark-chart', () => ({
  TxSparkChart: {
    props: ['series', 'ariaLabel'],
    template: '<div class="tx-spark-chart-stub" :data-series="series[0]?.id" />'
  }
}))

vi.mock('@talex-touch/tuffex/data-table', () => ({
  TxDataTable: {
    props: ['columns', 'data', 'emptyText'],
    template:
      '<div class="tx-data-table-stub" :data-rows="data.length"><div v-for="(row, i) in data" :key="i" class="tx-row-stub"><slot name="cell-role" :row="row" /><slot name="cell-command" :row="row" /><slot name="cell-cpuPercent" :row="row" /><slot name="cell-workingSetBytes" :row="row" /></div><p v-if="!data.length">{{ emptyText }}</p></div>'
  }
}))

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    props: ['disabled', 'loading'],
    emits: ['click'],
    template:
      '<button type="button" :disabled="disabled" @click="$emit(\'click\', $event)"><slot /></button>'
  }
}))

vi.mock('@talex-touch/tuffex/progress-bar', () => ({
  TxProgressBar: {
    props: ['percentage', 'status', 'ariaLabel'],
    template: '<div role="progressbar" :aria-valuenow="percentage" :data-status="status" />'
  }
}))

vi.mock('@talex-touch/tuffex/status-badge', () => ({
  TxStatusBadge: {
    props: ['status', 'text'],
    template: '<span class="tx-status-badge-stub" :data-status="status">{{ text }}</span>'
  }
}))

vi.mock('@talex-touch/tuffex/tag', () => ({
  TxTag: {
    props: ['label'],
    template: '<span class="tx-tag-stub">{{ label }}</span>'
  }
}))

vi.mock('~/components/settings/SettingChip.vue', () => ({
  default: {
    template: '<span class="setting-chip-stub"><slot /></span>'
  }
}))

function buildReport(): PerformanceResourceReport {
  return {
    capturedAt: 1_797_288_569_000,
    collectMs: 0.7,
    windowMs: 4258,
    logicalCpuCount: 14,
    totals: {
      cpuPercent: 2.1,
      workingSetBytes: 1_700 * 1024 * 1024,
      idleWakeupsPerSecond: 274
    },
    mainThread: {
      cpuPercent: 5.4
    },
    processes: [
      {
        pid: 101,
        role: 'browser',
        cpuPercent: 1.5,
        workingSetBytes: 900 * 1024 * 1024,
        idleWakeupsPerSecond: 200,
        surfaces: [{ kind: 'main-window' }]
      },
      {
        pid: 202,
        role: 'renderer',
        cpuPercent: 0.6,
        workingSetBytes: 800 * 1024 * 1024,
        idleWakeupsPerSecond: 74,
        surfaces: [{ kind: 'corebox' }]
      }
    ],
    workers: [
      {
        threadId: 7,
        role: 'search-index-reader',
        instance: 'fast',
        cpuPercent: 0.3,
        eventLoopUtilization: 0.12,
        heapUsedBytes: 24 * 1024 * 1024,
        heapLimitBytes: 256 * 1024 * 1024,
        uptimeMs: 65_000
      }
    ],
    nativeRuntimes: {
      workerThreads: 2,
      source: 'host-budget',
      built: ['libsql', 'clipboard']
    }
  } as unknown as PerformanceResourceReport
}

let mounted: Array<{ unmount: () => void }> = []

beforeEach(() => {
  mocks.report.value = null
  mocks.history.value = []
  mocks.processTree.value = null
  mocks.error.value = false
  mocks.treeError.value = false
  mocks.loading.value = false
  mocks.treeLoading.value = false
  mocks.paused.value = false
  mocks.sampling.value = true
  mocks.togglePaused.mockClear()
  mocks.retry.mockClear()
  mocks.sampleProcessTree.mockClear()
})

afterEach(() => {
  for (const wrapper of mounted) wrapper.unmount()
  mounted = []
})

describe('SettingPerformance', () => {
  it('renders mirrored skeletons before the first sample arrives', () => {
    const wrapper = mount(SettingPerformance)
    mounted.push(wrapper)

    expect(wrapper.findAll('.tx-skeleton-stub').length).toBeGreaterThan(0)
    expect(wrapper.findAll('.PerfThreadsSkeleton .PerfSkeletonCard')).toHaveLength(3)
    expect(wrapper.get('.tx-status-badge-stub').attributes('data-status')).toBe('success')
  })

  it('renders redesigned KPI hierarchy, trend charts, processes, threads, and deep sampling actions', async () => {
    mocks.report.value = buildReport()
    mocks.history.value = [
      {
        capturedAt: 1_797_288_567_000,
        cpuPercent: 3.0,
        workingSetBytes: 1_600 * 1024 * 1024,
        mainThreadCpuPercent: 6.1
      },
      {
        capturedAt: 1_797_288_569_000,
        cpuPercent: 2.1,
        workingSetBytes: 1_700 * 1024 * 1024,
        mainThreadCpuPercent: 5.4
      }
    ]
    const wrapper = mount(SettingPerformance)
    mounted.push(wrapper)

    expect(wrapper.text()).toContain('2.1%')
    expect(wrapper.text()).toContain('5.4%')
    expect(wrapper.text()).toContain('274.0')
    expect(wrapper.findAll('.tx-spark-chart-stub')).toHaveLength(3)
    const disclosureBtn = wrapper.get('[data-testid="performance-thread-composition-toggle"]')
    expect(disclosureBtn.element.tagName).toBe('BUTTON')
    expect(disclosureBtn.attributes('aria-expanded')).toBe('false')
    await disclosureBtn.trigger('click')
    expect(disclosureBtn.attributes('aria-expanded')).toBe('true')
    expect(wrapper.text()).toContain('settingPerformance.runtimeNames.libsql')

    await wrapper.get('[data-testid="performance-pause-toggle"]').trigger('click')
    expect(mocks.togglePaused).toHaveBeenCalledOnce()

    await wrapper.get('[data-testid="performance-deep-sample"]').trigger('click')
    expect(mocks.sampleProcessTree).toHaveBeenCalledOnce()
  })

  it('shows error banner and triggers retry when report sampling fails', async () => {
    mocks.error.value = true
    const wrapper = mount(SettingPerformance)
    mounted.push(wrapper)

    expect(wrapper.get('[role="alert"]').text()).toContain('settingPerformance.reportError')
    await wrapper.get('[data-testid="performance-retry"]').trigger('click')
    expect(mocks.retry).toHaveBeenCalledOnce()
  })
})
