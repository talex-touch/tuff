import type {
  CoreBoxWidgetsSetting,
  LauncherWidgetRuntimeContext
} from '@talex-touch/utils/core-box/launcher-widgets'
import { validateLauncherWidgetSnapshot } from '@talex-touch/utils/core-box/launcher-widgets'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LauncherWidgetCoordinator } from '../coordinator'
import {
  MAC_AUTOMATION_PRIVACY_SETTINGS_URL,
  MediaControlService,
  type MediaExecFileFn,
  type MediaProbeResult
} from '../services/media-control-service'
import { createNowPlayingAdapter, NOW_PLAYING_REFRESH_INTERVAL_MS } from './now-playing'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const TINY_WEBP_DATA_URL =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='

function makeCtx(
  overrides: Partial<LauncherWidgetRuntimeContext> = {}
): LauncherWidgetRuntimeContext {
  return {
    cardId: 'card-now-playing',
    widgetType: 'now-playing',
    span: 4,
    density: 'medium',
    pageIndex: 0,
    maskTitles: false,
    settings: {},
    platform: 'darwin',
    locale: 'en-US',
    ...overrides
  }
}

function containsControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

describe('createNowPlayingAdapter', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('declares canonical widgetType, 3000ms refresh interval, and platform availability', () => {
    const adapter = createNowPlayingAdapter({
      serviceDeps: {
        platform: 'darwin',
        execFileFn: async () => ({ stdout: JSON.stringify({ status: 'empty' }), stderr: '' })
      }
    })

    expect(adapter.widgetType).toBe('now-playing')
    expect(adapter.refreshIntervalMs).toBe(NOW_PLAYING_REFRESH_INTERVAL_MS)
    expect(adapter.refreshIntervalMs).toBe(3_000)
    expect(adapter.checkAvailability('darwin')).toEqual({ availability: 'available' })
    expect(adapter.checkAvailability('win32')).toEqual({ availability: 'available' })
    expect(adapter.checkAvailability('linux')).toEqual({ availability: 'available' })
  })

  it('emits valid media body, switches primaryAction Play/Pause label, and immediately refreshes after commands', async () => {
    let playing = true
    let idx = 0
    const tracks = [
      {
        title: 'Clair de Lune',
        artist: 'Claude Debussy',
        album: 'Suite bergamasque',
        artworkUrl: TINY_PNG_DATA_URL,
        positionSec: 40,
        durationSec: 200
      },
      {
        title: 'Arabesque No. 1',
        artist: 'Claude Debussy',
        album: 'Deux arabesques',
        artworkUrl: TINY_WEBP_DATA_URL,
        positionSec: 10,
        durationSec: 240
      }
    ]

    const execFileFn = vi.fn<MediaExecFileFn>(async (_file, args) => {
      const script = args[3] ?? ''
      if (script.includes('playpause')) {
        const verb = args[5]
        if (verb === 'play-pause') playing = !playing
        if (verb === 'next') {
          idx = 1
          playing = true
        }
        if (verb === 'previous') {
          idx = 0
          playing = true
        }
        return { stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      const track = tracks[idx]!
      return {
        stdout: JSON.stringify({
          status: 'ready',
          activePlayerId: 'Music',
          activePlayerName: 'Music',
          track: {
            playing,
            state: playing ? 'playing' : 'paused',
            ...track,
            appName: 'Music',
            playerId: 'Music',
            canPrevious: true,
            canNext: true
          }
        }),
        stderr: ''
      }
    })

    const adapter = createNowPlayingAdapter({
      now: () => 25_000,
      service: new MediaControlService({
        platform: 'darwin',
        execFileFn,
        now: () => 25_000
      })
    })

    // Playing snapshot
    const playingSnap = await adapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(playingSnap).ok).toBe(true)
    expect(playingSnap.status).toBe('ready')
    expect(playingSnap.body.kind).toBe('media')
    if (playingSnap.body.kind === 'media') {
      expect(playingSnap.body.playing).toBe(true)
      expect(playingSnap.body.title).toBe('Clair de Lune')
      expect(playingSnap.body.artist).toBe('Claude Debussy')
      expect(playingSnap.body.artworkUrl).toBe(TINY_PNG_DATA_URL)
      expect(playingSnap.body.progress).toBe(0.2)
    }
    expect(playingSnap.primaryAction).toEqual({
      id: 'toggle-play-pause',
      labelKey: 'corebox.widgets.actions.pauseMedia'
    })
    expect(playingSnap.actions?.map((a) => a.id)).toEqual([
      'toggle-play-pause',
      'previous-track',
      'next-track',
      'open-player',
      'refresh'
    ])

    // Enter -> toggle play/pause immediately publishes paused state + Play label
    const pauseResult = await adapter.invokeAction(makeCtx(), 'toggle-play-pause')
    expect(pauseResult.ok).toBe(true)
    expect(pauseResult.messageKey).toBe('corebox.widgets.feedback.mediaPaused')
    expect(pauseResult.snapshot).toBeDefined()
    expect(validateLauncherWidgetSnapshot(pauseResult.snapshot!).ok).toBe(true)
    expect(pauseResult.snapshot?.primaryAction?.labelKey).toBe('corebox.widgets.actions.playMedia')
    if (pauseResult.snapshot?.body.kind === 'media') {
      expect(pauseResult.snapshot.body.playing).toBe(false)
      expect(pauseResult.snapshot.body.artworkUrl).toBe(TINY_PNG_DATA_URL)
    }

    // ⌘K -> next-track immediately publishes new title + artwork + playing together
    const nextResult = await adapter.invokeAction(makeCtx(), 'next-track')
    expect(nextResult.ok).toBe(true)
    expect(nextResult.messageKey).toBe('corebox.widgets.feedback.mediaNextTrack')
    expect(validateLauncherWidgetSnapshot(nextResult.snapshot!).ok).toBe(true)
    if (nextResult.snapshot?.body.kind === 'media') {
      expect(nextResult.snapshot.body.playing).toBe(true)
      expect(nextResult.snapshot.body.title).toBe('Arabesque No. 1')
      expect(nextResult.snapshot.body.artworkUrl).toBe(TINY_WEBP_DATA_URL)
    }

    // ⌘K -> previous-track immediately publishes previous track
    const prevResult = await adapter.invokeAction(makeCtx(), 'previous-track')
    expect(prevResult.ok).toBe(true)
    expect(prevResult.messageKey).toBe('corebox.widgets.feedback.mediaPreviousTrack')
    if (prevResult.snapshot?.body.kind === 'media') {
      expect(prevResult.snapshot.body.title).toBe('Clair de Lune')
      expect(prevResult.snapshot.body.artworkUrl).toBe(TINY_PNG_DATA_URL)
    }

    // ⌘K -> open-player closes CoreBox
    const openResult = await adapter.invokeAction(makeCtx(), 'open-player')
    expect(openResult.ok).toBe(true)
    expect(openResult.closeCoreBox).toBe(true)
    expect(openResult.messageKey).toBe('corebox.widgets.feedback.mediaPlayerOpened')

    // ⌘K -> refresh returns fresh snapshot
    const refreshResult = await adapter.invokeAction(makeCtx(), 'refresh')
    expect(refreshResult.ok).toBe(true)
    expect(refreshResult.messageKey).toBe('corebox.widgets.feedback.refreshed')
    expect(validateLauncherWidgetSnapshot(refreshResult.snapshot!).ok).toBe(true)
  })

  it('surfaces macOS Automation permission-required with open-media-permission CTA and action', async () => {
    const openExternalUrl = vi.fn(async () => undefined)
    const service = new MediaControlService({
      platform: 'darwin',
      openExternalUrl,
      execFileFn: async () => ({
        stdout: JSON.stringify({
          status: 'permission-required',
          code: 'MAC_AUTOMATION_PERMISSION_DENIED',
          activePlayerId: 'Spotify'
        }),
        stderr: ''
      })
    })
    const adapter = createNowPlayingAdapter({ service, now: () => 30_000 })

    const snap = await adapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(snap).ok).toBe(true)
    expect(snap.status).toBe('permission-required')
    expect(snap.reasonCode).toBe('MAC_AUTOMATION_PERMISSION_DENIED')
    expect(snap.reasonMessageKey).toBe('corebox.widgets.permission.mediaAutomationRequired')
    expect(snap.primaryAction?.id).toBe('open-media-permission')
    expect(snap.actions?.map((a) => a.id)).toEqual(['open-media-permission', 'refresh'])

    const openPerm = await adapter.invokeAction(makeCtx(), 'open-media-permission')
    expect(openPerm.ok).toBe(true)
    expect(openPerm.closeCoreBox).toBe(true)
    expect(openPerm.messageKey).toBe('corebox.widgets.feedback.mediaPermissionOpened')
    expect(openExternalUrl).toHaveBeenCalledWith(MAC_AUTOMATION_PRIVACY_SETTINGS_URL)
  })

  it('validates cleanly across empty, unavailable (Linux/Win), and degraded states', async () => {
    const linuxMissing = createNowPlayingAdapter({
      service: new MediaControlService({
        platform: 'linux',
        execFileFn: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      })
    })
    const linuxSnap = await linuxMissing.readSnapshot(makeCtx({ platform: 'linux' }))
    expect(validateLauncherWidgetSnapshot(linuxSnap).ok).toBe(true)
    expect(linuxSnap.status).toBe('unavailable')
    expect(linuxSnap.reasonMessageKey).toBe(
      'corebox.widgets.unavailable.mediaLinuxMissingPlayerctl'
    )

    const winUnavailable = createNowPlayingAdapter({
      service: new MediaControlService({
        platform: 'win32',
        execFileFn: async () => ({
          stdout: JSON.stringify({ status: 'unavailable', code: 'WIN_GSMTC_UNAVAILABLE' }),
          stderr: ''
        })
      })
    })
    const winSnap = await winUnavailable.readSnapshot(makeCtx({ platform: 'win32' }))
    expect(validateLauncherWidgetSnapshot(winSnap).ok).toBe(true)
    expect(winSnap.status).toBe('unavailable')
    expect(winSnap.reasonMessageKey).toBe('corebox.widgets.unavailable.mediaWindowsUnavailable')

    const emptyAdapter = createNowPlayingAdapter({
      service: new MediaControlService({
        platform: 'darwin',
        execFileFn: async () => ({ stdout: JSON.stringify({ status: 'empty' }), stderr: '' })
      })
    })
    const emptySnap = await emptyAdapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(emptySnap).ok).toBe(true)
    expect(emptySnap.status).toBe('empty')
    expect(emptySnap.reasonMessageKey).toBe('corebox.widgets.body.nothingPlaying')

    const throwingAdapter = createNowPlayingAdapter({
      service: {
        probe: async () => {
          throw new Error('unexpected probe failure')
        },
        executeCommand: async () => ({ ok: false }),
        openPrivacySettings: async () => ({ ok: false })
      }
    })
    const degradedSnap = await throwingAdapter.readSnapshot(makeCtx())
    expect(validateLauncherWidgetSnapshot(degradedSnap).ok).toBe(true)
    expect(degradedSnap.status).toBe('degraded')
    expect(degradedSnap.reasonMessageKey).toBe('corebox.widgets.degraded.mediaReadFailed')
  })

  it('passes validateLauncherWidgetSnapshot on all edge cases: control chars, empty artist/album, long titles, and invalid artwork URIs', async () => {
    const cases: MediaProbeResult[] = [
      {
        status: 'ready',
        updatedAt: 10_000,
        track: {
          playing: true,
          state: 'playing',
          title: `Line1\nLine2\tTab\r\x00\x7f ${'L'.repeat(500)}`,
          artist: '',
          album: '   \n\t  ',
          appName: `Player\x1b[31m${'P'.repeat(120)}`,
          artworkUrl: 'javascript:alert(1)',
          positionSec: -5,
          durationSec: Number.POSITIVE_INFINITY,
          progress: Number.NaN
        }
      },
      {
        status: 'ready',
        updatedAt: 10_001,
        track: {
          playing: false,
          state: 'paused',
          title: 'External Art Stripped',
          artist: 'Artist\x00Name',
          artworkUrl: 'https://cdn.example.com/cover.jpg',
          progress: 2.5
        }
      },
      {
        status: 'ready',
        updatedAt: 10_002,
        track: {
          playing: true,
          state: 'playing',
          title: 'Oversized Art Stripped',
          artworkUrl: `data:image/png;base64,${'A'.repeat(20 * 1024)}`
        }
      },
      {
        status: 'ready',
        updatedAt: 10_003,
        track: {
          playing: true,
          state: 'playing',
          title: 'SVG Art Stripped',
          artworkUrl: 'data:image/svg+xml;base64,PHN2Zz4='
        }
      },
      {
        status: 'ready',
        updatedAt: 10_004,
        track: {
          playing: true,
          state: 'playing',
          title: '\n\t\r\x00',
          artist: '',
          album: '',
          appName: ''
        }
      }
    ]

    for (const probeResult of cases) {
      const adapter = createNowPlayingAdapter({
        service: {
          probe: async () => probeResult,
          executeCommand: async () => ({ ok: false }),
          openPrivacySettings: async () => ({ ok: false })
        }
      })
      const snap = await adapter.readSnapshot(makeCtx())
      const validation = validateLauncherWidgetSnapshot(snap)
      expect(validation.ok).toBe(true)
      if (snap.body.kind === 'media') {
        expect(snap.body.artworkUrl).toBeUndefined()
        expect(containsControlChar(snap.body.title)).toBe(false)
        expect(snap.body.title.length).toBeLessThanOrEqual(256)
      }
    }
  })

  it('polls at 3000ms only while visible in LauncherWidgetCoordinator and retains paused track + artwork across hide/reopen', async () => {
    vi.useFakeTimers()
    let mode: 'playing' | 'empty' = 'playing'
    let probes = 0

    const service = new MediaControlService({
      platform: 'darwin',
      now: () => Date.now(),
      execFileFn: async () => {
        probes += 1
        if (mode === 'playing') {
          return {
            stdout: JSON.stringify({
              status: 'ready',
              activePlayerId: 'Music',
              track: {
                playing: true,
                state: 'playing',
                title: 'Moonlight Sonata',
                artist: 'Beethoven',
                appName: 'Music',
                playerId: 'Music',
                artworkUrl: TINY_PNG_DATA_URL,
                positionSec: 30,
                durationSec: 300
              }
            }),
            stderr: ''
          }
        }
        return { stdout: JSON.stringify({ status: 'empty' }), stderr: '' }
      }
    })

    const adapter = createNowPlayingAdapter({ service })
    let layout: CoreBoxWidgetsSetting = {
      hidden: false,
      maskTitles: false,
      cards: [{ id: 'np-1', source: 'builtin', widgetType: 'now-playing', span: 12 }]
    }

    const pushedSnapshots: Array<{
      cardId: string
      status: string
      title?: string
      playing?: boolean
      artworkUrl?: string
    }> = []
    const coordinator = new LauncherWidgetCoordinator({
      adapters: [adapter],
      platform: 'darwin',
      settingsStore: {
        isEnabled: () => true,
        readLayout: () => layout,
        writeLayout: (next) => {
          layout = next
          return true
        }
      },
      pushSink: {
        pushSnapshot: (payload) => {
          pushedSnapshots.push({
            cardId: payload.cardId,
            status: payload.snapshot.status,
            title: payload.snapshot.body.kind === 'media' ? payload.snapshot.body.title : undefined,
            playing:
              payload.snapshot.body.kind === 'media' ? payload.snapshot.body.playing : undefined,
            artworkUrl:
              payload.snapshot.body.kind === 'media' ? payload.snapshot.body.artworkUrl : undefined
          })
        },
        pushLayoutChanged: () => {}
      }
    })

    // Zero timers before visible
    expect(coordinator.getActiveTimerCount()).toBe(0)
    expect(probes).toBe(0)

    // Show CoreBox + subscribe
    coordinator.setNativeVisibility(true)
    coordinator.handleSubscribe({ visible: true, activeCardIds: ['np-1'] })
    await vi.advanceTimersByTimeAsync(0)
    expect(coordinator.getActiveTimerCount()).toBe(1)
    expect(probes).toBe(1)
    expect(pushedSnapshots.at(-1)).toMatchObject({
      cardId: 'np-1',
      status: 'ready',
      title: 'Moonlight Sonata',
      playing: true,
      artworkUrl: TINY_PNG_DATA_URL
    })

    // Advance 3000ms -> polls once more
    await vi.advanceTimersByTimeAsync(3_000)
    expect(probes).toBe(2)

    // Hide CoreBox -> immediately 0 active timers (0 Hz)
    coordinator.setNativeVisibility(false)
    expect(coordinator.getActiveTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(probes).toBe(2)

    // Player pauses and reports empty before reopen -> retained track + artwork survive reopen!
    mode = 'empty'
    coordinator.setNativeVisibility(true)
    const reopenResp = coordinator.handleSubscribe({ visible: true, activeCardIds: ['np-1'] })
    expect(reopenResp.snapshots['np-1']?.status).toBe('ready')
    await vi.advanceTimersByTimeAsync(0)
    expect(pushedSnapshots.at(-1)).toMatchObject({
      cardId: 'np-1',
      status: 'ready',
      title: 'Moonlight Sonata',
      playing: false,
      artworkUrl: TINY_PNG_DATA_URL
    })

    await coordinator.dispose()
    expect(coordinator.getActiveTimerCount()).toBe(0)
    expect(service.getRetainedTrack()).toBeNull()
  })
})
