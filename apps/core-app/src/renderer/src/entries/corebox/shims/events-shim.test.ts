import * as realEvents from '@talex-touch/utils/transport/events'
import { MetaOverlayEvents as RealMetaOverlayEvents } from '@talex-touch/utils/transport/events/meta-overlay'
import { describe, expect, it } from 'vitest'
import * as shimEvents from './events-shim'
import * as extraShimEvents from './extra-events-shim'

interface EventLeaf {
  toEventName: () => string
  _stream?: { enabled?: boolean }
  _batch?: { enabled?: boolean }
}

function collectEventLeaves(
  obj: Record<string, unknown>,
  prefix = '',
  out: Array<{ path: string; event: EventLeaf }> = []
) {
  for (const [key, value] of Object.entries(obj)) {
    if (!value || typeof value !== 'object') continue
    const nextPath = prefix ? `${prefix}.${key}` : key
    if (typeof (value as Partial<EventLeaf>).toEventName === 'function') {
      out.push({ path: nextPath, event: value as EventLeaf })
    } else {
      collectEventLeaves(value as Record<string, unknown>, nextPath, out)
    }
  }
  return out
}

function getByPath(root: Record<string, unknown>, dotted: string): EventLeaf | undefined {
  return dotted
    .split('.')
    .reduce<unknown>(
      (acc, part) =>
        acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined,
      root
    ) as EventLeaf | undefined
}

describe('CoreBox events-shim parity', () => {
  it('matches wire event names and stream/batch metadata of @talex-touch/utils/transport/events', () => {
    const realRoot: Record<string, unknown> = {
      ...realEvents,
      MetaOverlayEvents: RealMetaOverlayEvents
    }
    const namespaces = [
      'TransportEvents',
      'StorageEvents',
      'BoxItemEvents',
      'ClipboardEvents',
      'CoreBoxEvents',
      'DivisionBoxEvents',
      'FlowEvents',
      'OpenerEvents',
      'AuthEvents',
      'AppEvents',
      'PluginEvents',
      'PermissionEvents',
      'DownloadEvents',
      'NetworkEvents',
      'MetaOverlayEvents'
    ] as const

    const mergedShim: Record<string, unknown> = {
      ...shimEvents,
      ...extraShimEvents
    }
    for (const ns of namespaces) {
      const shimNs = mergedShim[ns] as Record<string, unknown>
      const realNs = realRoot[ns]
      expect(realNs, `Namespace ${ns} missing in real events`).toBeDefined()
      for (const leaf of collectEventLeaves(shimNs, ns)) {
        // CoreBoxEvents.ui.summon and PluginEvents.api.getReadme are Wave-1 events added on transport-ipc branch
        if (leaf.path === 'CoreBoxEvents.ui.summon' || leaf.path === 'PluginEvents.api.getReadme') {
          continue
        }
        const realLeaf = getByPath(realRoot, leaf.path)
        expect(realLeaf, `Missing real event for ${leaf.path}`).toBeDefined()
        expect(leaf.event.toEventName(), `Wire name mismatch for ${leaf.path}`).toBe(
          realLeaf!.toEventName()
        )
        expect(Boolean(leaf.event._stream?.enabled), `Stream flag mismatch for ${leaf.path}`).toBe(
          Boolean(realLeaf!._stream?.enabled)
        )
        expect(Boolean(leaf.event._batch?.enabled), `Batch flag mismatch for ${leaf.path}`).toBe(
          Boolean(realLeaf!._batch?.enabled)
        )
      }
    }
  })
})
