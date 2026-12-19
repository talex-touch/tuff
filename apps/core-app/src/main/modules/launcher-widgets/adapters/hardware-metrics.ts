import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { HostMetricsSampler, HostMetricsSnapshot } from '../host-metrics-sampler'
import type { LauncherWidgetNavigator } from '../host-navigation'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'
import { clipboard } from 'electron'
import { sanitizeInlineText } from '../text-utils'

export interface HardwareMetricsAdaptersDeps {
  sampler: HostMetricsSampler
  navigator: LauncherWidgetNavigator
  writeClipboardText?: (text: string) => void
}

function formatGigabytes(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024)
  if (!Number.isFinite(gb) || gb <= 0) return '0 GB'
  return gb >= 100 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`
}

function formatBytesPerSec(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s'
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`
  const kb = bytesPerSec / 1024
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB/s`
  const mb = kb / 1024
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB/s`
  const gb = mb / 1024
  return `${gb.toFixed(2)} GB/s`
}

async function resolveMetrics(sampler: HostMetricsSampler): Promise<HostMetricsSnapshot> {
  return sampler.getLastSnapshot() ?? (await sampler.sampleOnce())
}

export function createCpuUsageAdapter(
  deps: HardwareMetricsAdaptersDeps
): LauncherWidgetAdapter<'cpu-usage'> {
  const writeClipboardText = deps.writeClipboardText ?? ((text) => clipboard.writeText(text))

  return defineLauncherWidget({
    widgetType: 'cpu-usage',
    async readSnapshot(ctx) {
      const metrics = await resolveMetrics(deps.sampler)
      const cpu = metrics.cpu
      if (cpu.status !== 'ready') {
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'cpu-usage',
          source: 'builtin',
          status: 'degraded',
          reasonCode: cpu.reasonCode ?? 'CPU_METRICS_UNAVAILABLE',
          reasonMessageKey: cpu.reasonMessageKey ?? 'corebox.widgets.degraded.cpuUnavailable',
          ctaActionId: 'open-performance',
          ctaLabelKey: 'corebox.widgets.actions.openPerformance',
          updatedAt: metrics.sampledAt
        })
      }

      const rounded = Math.round(cpu.usagePercent)
      const tone = rounded >= 85 ? 'danger' : rounded >= 65 ? 'warning' : 'primary'
      const actions: LauncherWidgetActionDescriptor[] = [
        {
          id: 'open-performance',
          labelKey: 'corebox.widgets.actions.openPerformance',
          icon: 'i-ri-pulse-line'
        },
        {
          id: 'copy-snapshot',
          labelKey: 'corebox.widgets.actions.copySnapshot',
          icon: 'i-ri-file-copy-line'
        }
      ]

      return {
        cardId: ctx.cardId,
        widgetType: 'cpu-usage',
        status: 'ready',
        updatedAt: metrics.sampledAt,
        body: {
          kind: 'sparkline',
          primaryValue: `${rounded}%`,
          secondaryText: `${cpu.cores}c`,
          detailText: `Load ${cpu.loadAverage[0].toFixed(2)} · Peak ${Math.round(cpu.peakPercent)}%`,
          samples: [...cpu.history],
          min: 0,
          max: 100,
          tone
        },
        primaryAction: {
          id: 'open-performance',
          labelKey: 'corebox.widgets.actions.openPerformance'
        },
        actions
      }
    },
    async invokeAction(_ctx, actionId) {
      if (actionId === 'open-performance') {
        const opened = deps.navigator.openDestination('settings-performance')
        return opened
          ? { ok: true, closeCoreBox: true }
          : {
              ok: false,
              code: 'WINDOW_UNAVAILABLE',
              messageKey: 'corebox.widgets.feedback.windowUnavailable'
            }
      }
      if (actionId === 'copy-snapshot') {
        const metrics = await resolveMetrics(deps.sampler)
        const cpu = metrics.cpu
        const summary = `CPU ${Math.round(cpu.usagePercent)}% · ${cpu.cores} cores · Load ${cpu.loadAverage.map((v) => v.toFixed(2)).join(', ')} · Peak ${Math.round(cpu.peakPercent)}%`
        writeClipboardText(summary)
        return { ok: true, messageKey: 'corebox.widgets.feedback.copied' }
      }
      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }
  })
}

export function createMemoryUsageAdapter(
  deps: HardwareMetricsAdaptersDeps
): LauncherWidgetAdapter<'memory-usage'> {
  const writeClipboardText = deps.writeClipboardText ?? ((text) => clipboard.writeText(text))

  return defineLauncherWidget({
    widgetType: 'memory-usage',
    async readSnapshot(ctx) {
      const metrics = await resolveMetrics(deps.sampler)
      const mem = metrics.memory
      if (mem.status !== 'ready') {
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'memory-usage',
          source: 'builtin',
          status: 'degraded',
          reasonCode: mem.reasonCode ?? 'MEMORY_METRICS_UNAVAILABLE',
          reasonMessageKey: mem.reasonMessageKey ?? 'corebox.widgets.degraded.memoryUnavailable',
          ctaActionId: 'open-performance',
          ctaLabelKey: 'corebox.widgets.actions.openPerformance',
          updatedAt: metrics.sampledAt
        })
      }

      const rounded = Math.round(mem.usedPercent)
      const tone = rounded >= 88 ? 'danger' : rounded >= 75 ? 'warning' : 'info'
      const actions: LauncherWidgetActionDescriptor[] = [
        {
          id: 'open-performance',
          labelKey: 'corebox.widgets.actions.openPerformance',
          icon: 'i-ri-pulse-line'
        },
        {
          id: 'copy-snapshot',
          labelKey: 'corebox.widgets.actions.copySnapshot',
          icon: 'i-ri-file-copy-line'
        }
      ]

      return {
        cardId: ctx.cardId,
        widgetType: 'memory-usage',
        status: 'ready',
        updatedAt: metrics.sampledAt,
        body: {
          kind: 'sparkline',
          primaryValue: formatGigabytes(mem.usedBytes),
          secondaryText: `/ ${formatGigabytes(mem.totalBytes)}`,
          detailText: `${rounded}%`,
          samples: [...mem.history],
          min: 0,
          max: 100,
          tone
        },
        primaryAction: {
          id: 'open-performance',
          labelKey: 'corebox.widgets.actions.openPerformance'
        },
        actions
      }
    },
    async invokeAction(_ctx, actionId) {
      if (actionId === 'open-performance') {
        const opened = deps.navigator.openDestination('settings-performance')
        return opened
          ? { ok: true, closeCoreBox: true }
          : {
              ok: false,
              code: 'WINDOW_UNAVAILABLE',
              messageKey: 'corebox.widgets.feedback.windowUnavailable'
            }
      }
      if (actionId === 'copy-snapshot') {
        const metrics = await resolveMetrics(deps.sampler)
        const mem = metrics.memory
        const summary = `Memory ${formatGigabytes(mem.usedBytes)} / ${formatGigabytes(mem.totalBytes)} (${Math.round(mem.usedPercent)}%, ${mem.source})`
        writeClipboardText(summary)
        return { ok: true, messageKey: 'corebox.widgets.feedback.copied' }
      }
      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }
  })
}

export function createNetworkSpeedAdapter(
  deps: HardwareMetricsAdaptersDeps
): LauncherWidgetAdapter<'network-speed'> {
  const writeClipboardText = deps.writeClipboardText ?? ((text) => clipboard.writeText(text))

  return defineLauncherWidget({
    widgetType: 'network-speed',
    async readSnapshot(ctx) {
      const metrics = await resolveMetrics(deps.sampler)
      const net = metrics.network
      if (net.status !== 'ready') {
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'network-speed',
          source: 'builtin',
          status: 'degraded',
          reasonCode: net.reasonCode ?? 'NETWORK_COUNTERS_UNAVAILABLE',
          reasonMessageKey:
            net.reasonMessageKey ?? 'corebox.widgets.degraded.networkCountersUnavailable',
          ctaActionId: 'open-network',
          ctaLabelKey: 'corebox.widgets.actions.openNetwork',
          updatedAt: metrics.sampledAt
        })
      }

      const rawInterfaceSummary =
        net.primaryInterface && net.localIp
          ? `${net.primaryInterface} · ${net.localIp}`
          : (net.primaryInterface ?? net.localIp ?? undefined)
      const interfaceSummary = rawInterfaceSummary
        ? sanitizeInlineText(rawInterfaceSummary, 120) || undefined
        : undefined

      const actions: LauncherWidgetActionDescriptor[] = [
        {
          id: 'copy-local-ip',
          labelKey: 'corebox.widgets.actions.copyLocalIp',
          icon: 'i-ri-file-copy-line',
          disabled: !net.localIp
        },
        {
          id: 'copy-snapshot',
          labelKey: 'corebox.widgets.actions.copySnapshot',
          icon: 'i-ri-clipboard-line'
        },
        {
          id: 'open-network',
          labelKey: 'corebox.widgets.actions.openNetwork',
          icon: 'i-ri-global-line'
        }
      ]

      return {
        cardId: ctx.cardId,
        widgetType: 'network-speed',
        status: 'ready',
        updatedAt: metrics.sampledAt,
        body: {
          kind: 'dual-sparkline',
          primary: {
            labelKey: 'corebox.widgets.body.download',
            valueText: formatBytesPerSec(net.rxBytesPerSec),
            samples: [...net.rxHistory],
            tone: 'success'
          },
          secondary: {
            labelKey: 'corebox.widgets.body.upload',
            valueText: formatBytesPerSec(net.txBytesPerSec),
            samples: [...net.txHistory],
            tone: 'primary'
          },
          ...(interfaceSummary ? { interfaceSummary } : {})
        },
        primaryAction: net.localIp
          ? { id: 'copy-local-ip', labelKey: 'corebox.widgets.actions.copyLocalIp' }
          : { id: 'open-network', labelKey: 'corebox.widgets.actions.openNetwork' },
        actions
      }
    },
    async invokeAction(_ctx, actionId) {
      if (actionId === 'open-network') {
        const opened = deps.navigator.openDestination('settings-network')
        return opened
          ? { ok: true, closeCoreBox: true }
          : {
              ok: false,
              code: 'WINDOW_UNAVAILABLE',
              messageKey: 'corebox.widgets.feedback.windowUnavailable'
            }
      }
      if (actionId === 'copy-local-ip') {
        const metrics = await resolveMetrics(deps.sampler)
        const ip = metrics.network.localIp
        if (!ip) {
          return {
            ok: false,
            code: 'NO_LOCAL_IP',
            messageKey: 'corebox.widgets.feedback.noLocalIp'
          }
        }
        writeClipboardText(ip)
        return { ok: true, messageKey: 'corebox.widgets.feedback.copied' }
      }
      if (actionId === 'copy-snapshot') {
        const metrics = await resolveMetrics(deps.sampler)
        const net = metrics.network
        const iface = net.primaryInterface ? ` (${net.primaryInterface})` : ''
        const ip = net.localIp ? ` · ${net.localIp}` : ''
        writeClipboardText(
          `↓ ${formatBytesPerSec(net.rxBytesPerSec)} · ↑ ${formatBytesPerSec(net.txBytesPerSec)}${iface}${ip}`
        )
        return { ok: true, messageKey: 'corebox.widgets.feedback.copied' }
      }
      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }
  })
}
