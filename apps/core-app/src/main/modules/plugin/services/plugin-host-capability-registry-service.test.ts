import type { VoiceAsrStreamEvent } from '@talex-touch/utils/transport/sdk/domains/voice'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@sentry/electron/main', () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  init: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp'), isPackaged: false, commandLine: { appendSwitch: vi.fn() } },
  BrowserWindow: { fromId: vi.fn(() => null) },
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  shell: { openExternal: vi.fn() },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  screen: {}
}))

vi.mock('../../../core/touch-window', () => ({ TouchWindow: class {} }))
vi.mock('../widget/widget-manager', () => ({ widgetManager: {} }))
vi.mock('../../box-tool/addon/apps/app-provider', () => ({ appProvider: {} }))

vi.mock('../plugin', () => ({
  TouchPlugin: class {}
}))

vi.mock('../../box-tool/item-sdk', () => ({
  getBoxItemManager: vi.fn()
}))

vi.mock('../../flow-bus/flow-bus', () => ({
  flowBus: { dispatch: vi.fn() }
}))

vi.mock('../../network', () => ({
  getNetworkService: vi.fn()
}))

vi.mock('../../permission', () => ({
  getPermissionModule: vi.fn(() => null)
}))

import { narrowVoiceStreamForPlugins } from './plugin-host-capability-registry-service'

describe('plugin-host-capability-registry-service', () => {
  it('filters out non-contract voice stream frames such as level telemetry', async () => {
    async function* source(): AsyncIterable<VoiceAsrStreamEvent> {
      yield { type: 'level', level: 0.42 } as unknown as VoiceAsrStreamEvent
      yield { type: 'partial', text: 'hel' } as unknown as VoiceAsrStreamEvent
      yield { type: 'final', text: 'hello' } as unknown as VoiceAsrStreamEvent
      yield { type: 'end' } as unknown as VoiceAsrStreamEvent
    }

    const received: unknown[] = []
    for await (const event of narrowVoiceStreamForPlugins(source())) {
      received.push(event)
    }

    expect(received).toEqual([
      { type: 'partial', text: 'hel' },
      { type: 'final', text: 'hello' },
      { type: 'end' }
    ])
  })
})
