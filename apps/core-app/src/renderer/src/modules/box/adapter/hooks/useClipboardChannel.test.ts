import { TuffInputType } from '@talex-touch/utils/core-box/tuff/tuff-dsl'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const transportMocks = vi.hoisted(() => ({
  getLatest: vi.fn(),
  onClipboardChange: vi.fn(),
  apply: vi.fn()
}))

vi.mock('../transport/clipboard-transport', () => ({
  getLatest: transportMocks.getLatest,
  onClipboardChange: transportMocks.onClipboardChange,
  apply: transportMocks.apply
}))

import { getLatestClipboard, useClipboardChannel } from './useClipboardChannel'

describe('useClipboardChannel thumbnail preservation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('preserves thumbnail data URLs from ClipboardItem on getLatestClipboard', async () => {
    transportMocks.getLatest.mockResolvedValue({
      id: 101,
      type: TuffInputType.Files,
      value: JSON.stringify(['/Users/dev/Pictures/PixPin.png']),
      thumbnail: 'data:image/png;base64,thumbData',
      createdAt: 1_765_000_000_000,
      autoPasteEligible: true,
      freshnessBaseAt: 1_765_000_000_000
    })

    const latest = await getLatestClipboard({ refresh: true })
    expect(latest).toMatchObject({
      id: 101,
      type: 'files',
      thumbnail: 'data:image/png;base64,thumbData',
      autoPasteEligible: true
    })
  })

  it('preserves image thumbnails pushed over live clipboard change stream', () => {
    transportMocks.onClipboardChange.mockResolvedValue({ cancel: vi.fn() })

    const onNewItem = vi.fn()
    const dispose = useClipboardChannel({ onNewItem })

    const listener = transportMocks.onClipboardChange.mock.calls[0]?.[0] as
      | ((payload: { latest?: unknown }) => void)
      | undefined
    expect(listener).toBeTypeOf('function')

    listener?.({
      latest: {
        id: 102,
        type: TuffInputType.Image,
        value: 'data:image/png;base64,previewValue',
        thumbnail: 'data:image/png;base64,liveThumb',
        createdAt: 1_765_000_001_000,
        autoPasteEligible: true,
        freshnessBaseAt: 1_765_000_001_000
      }
    })

    expect(onNewItem).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 102,
        type: 'image',
        thumbnail: 'data:image/png;base64,liveThumb',
        autoPasteEligible: true
      })
    )
    dispose()
  })
})
