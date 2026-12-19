import { describe, expect, it, vi } from 'vitest'
import {
  LINUX_PLAYERCTL_SEPARATOR,
  MAC_AUTOMATION_PRIVACY_SETTINGS_URL,
  MediaControlService,
  normalizeMediaTrack,
  sanitizeMediaArtworkUrl,
  WIN_GSMTC_COMMAND_SCRIPTS,
  WIN_GSMTC_PROBE_SCRIPT,
  type MediaExecFileFn
} from './media-control-service'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const TINY_JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQE='

function containsControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

describe('MediaControlService', () => {
  describe('sanitizeMediaArtworkUrl & normalizeMediaTrack', () => {
    it('accepts bounded data:image/* and tfile:// URIs while stripping unsafe or oversized artwork URLs', () => {
      expect(sanitizeMediaArtworkUrl(TINY_PNG_DATA_URL)).toBe(TINY_PNG_DATA_URL)
      expect(sanitizeMediaArtworkUrl(TINY_JPEG_DATA_URL)).toBe(TINY_JPEG_DATA_URL)
      expect(sanitizeMediaArtworkUrl('tfile:///managed/cover.png')).toBe(
        'tfile:///managed/cover.png'
      )

      // Rejected by body-schema.ts (must be stripped to undefined)
      expect(sanitizeMediaArtworkUrl('https://i.scdn.co/image/cover.jpg')).toBeUndefined()
      expect(sanitizeMediaArtworkUrl('http://example.com/cover.png')).toBeUndefined()
      expect(sanitizeMediaArtworkUrl('file:///Users/alice/cover.png')).toBeUndefined()
      expect(sanitizeMediaArtworkUrl('javascript:alert(1)')).toBeUndefined()
      expect(sanitizeMediaArtworkUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeUndefined()
      expect(sanitizeMediaArtworkUrl('data:image/png;base64,abc\ndef')).toBeUndefined()
      expect(
        sanitizeMediaArtworkUrl(`data:image/png;base64,${'A'.repeat(17 * 1024)}`)
      ).toBeUndefined()
      expect(sanitizeMediaArtworkUrl('tfile:///bad path/cover.png')).toBeUndefined()
    })

    it('sanitizes control characters, overlong strings, and non-finite numbers', () => {
      const track = normalizeMediaTrack({
        playing: true,
        state: 'playing',
        title: `  Clair\nde\tLune\x00\x1f\x7f ${'X'.repeat(300)}`,
        artist: `  Debussy\r\n${'A'.repeat(200)}`,
        album: '\t\n  ',
        appName: `Music\n${'M'.repeat(120)}`,
        artworkUrl: 'https://evil.example/track.png',
        positionSec: 60,
        durationSec: 240,
        progress: Number.NaN
      })

      expect(track).not.toBeNull()
      expect(track?.title.length).toBeLessThanOrEqual(256)
      expect(containsControlChar(track?.title ?? '')).toBe(false)
      expect(track?.artist?.length).toBeLessThanOrEqual(120)
      expect(track?.album).toBeUndefined()
      expect(track?.appName?.length).toBeLessThanOrEqual(80)
      expect(track?.artworkUrl).toBeUndefined()
      expect(track?.progress).toBe(0.25)
    })

    it('returns null when title, artist, album, and appName are all empty after stripping control chars', () => {
      expect(
        normalizeMediaTrack({
          playing: true,
          title: '\n\t\r\x00',
          artist: '   ',
          album: '',
          appName: '\x1f'
        })
      ).toBeNull()
    })
  })

  describe('macOS (darwin)', () => {
    it('probes active Music/Spotify via bounded osascript and sanitizes external artwork URLs', async () => {
      const execFileFn = vi.fn<MediaExecFileFn>(async (file, args, opts) => {
        expect(file).toBe('osascript')
        expect(args[0]).toBe('-l')
        expect(args[1]).toBe('JavaScript')
        expect(opts.timeout).toBe(1_500)
        expect(opts.killSignal).toBe('SIGTERM')
        return {
          stdout: JSON.stringify({
            status: 'ready',
            activePlayerId: 'Spotify',
            activePlayerName: 'Spotify',
            track: {
              playing: true,
              state: 'playing',
              title: 'Nocturne Op. 9 No. 2',
              artist: 'Chopin',
              album: 'Nocturnes',
              appName: 'Spotify',
              playerId: 'Spotify',
              artworkUrl: 'https://i.scdn.co/image/should-be-stripped',
              positionSec: 90,
              durationSec: 270,
              canPrevious: true,
              canNext: true
            }
          }),
          stderr: ''
        }
      })

      const service = new MediaControlService({
        platform: 'darwin',
        execFileFn,
        timeoutMs: 1_500,
        now: () => 10_000
      })

      const res = await service.probe()
      expect(res.status).toBe('ready')
      expect(res.retained).toBe(false)
      expect(res.track?.title).toBe('Nocturne Op. 9 No. 2')
      expect(res.track?.artist).toBe('Chopin')
      expect(res.track?.appName).toBe('Spotify')
      expect(res.track?.artworkUrl).toBeUndefined()
      expect(res.track?.progress).toBeCloseTo(1 / 3, 3)
    })

    it('cleanly detects macOS Automation permission denial (-1743) from both JSON and stderr', async () => {
      // Case 1: JXA catches -1743 and returns structured permission-required JSON
      const execJsonDenied = vi.fn<MediaExecFileFn>(async () => ({
        stdout: JSON.stringify({
          status: 'permission-required',
          code: 'MAC_AUTOMATION_PERMISSION_DENIED',
          activePlayerId: 'Music',
          activePlayerName: 'Music'
        }),
        stderr: ''
      }))
      const openExternalUrl = vi.fn(async () => undefined)
      const service1 = new MediaControlService({
        platform: 'darwin',
        execFileFn: execJsonDenied,
        openExternalUrl
      })

      const res1 = await service1.probe()
      expect(res1.status).toBe('permission-required')
      expect(res1.reasonCode).toBe('MAC_AUTOMATION_PERMISSION_DENIED')
      expect(res1.reasonMessageKey).toBe('corebox.widgets.permission.mediaAutomationRequired')

      const permOpen = await service1.openPrivacySettings()
      expect(permOpen.ok).toBe(true)
      expect(openExternalUrl).toHaveBeenCalledWith(MAC_AUTOMATION_PRIVACY_SETTINGS_URL)

      // Case 2: osascript throws with -1743 in stderr
      const execStderrDenied = vi.fn<MediaExecFileFn>(async () => {
        throw Object.assign(new Error('osascript failed'), {
          stderr: 'execution error: Not authorized to send Apple events to Music. (-1743)'
        })
      })
      const service2 = new MediaControlService({
        platform: 'darwin',
        execFileFn: execStderrDenied
      })

      const res2 = await service2.probe()
      expect(res2.status).toBe('permission-required')
      expect(res2.reasonCode).toBe('MAC_AUTOMATION_PERMISSION_DENIED')
    })

    it('immediately refreshes playback state after play-pause / next / previous and handles open-player', async () => {
      let playing = true
      let trackIndex = 0
      const tracks = [
        { title: 'Track One', artist: 'Artist A', artworkUrl: TINY_PNG_DATA_URL },
        { title: 'Track Two', artist: 'Artist B', artworkUrl: TINY_JPEG_DATA_URL }
      ]

      const execFileFn = vi.fn<MediaExecFileFn>(async (_file, args) => {
        const script = args[3] ?? ''
        if (script.includes('playpause')) {
          const action = args[5]
          if (action === 'play-pause') playing = !playing
          if (action === 'next') {
            trackIndex = 1
            playing = true
          }
          if (action === 'previous') {
            trackIndex = 0
            playing = true
          }
          return { stdout: JSON.stringify({ ok: true }), stderr: '' }
        }
        const current = tracks[trackIndex]!
        return {
          stdout: JSON.stringify({
            status: 'ready',
            activePlayerId: 'Music',
            activePlayerName: 'Music',
            track: {
              playing,
              state: playing ? 'playing' : 'paused',
              title: current.title,
              artist: current.artist,
              appName: 'Music',
              playerId: 'Music',
              artworkUrl: current.artworkUrl,
              positionSec: 12,
              durationSec: 120,
              canPrevious: true,
              canNext: true
            }
          }),
          stderr: ''
        }
      })

      const service = new MediaControlService({ platform: 'darwin', execFileFn })
      const initial = await service.probe()
      expect(initial.track?.playing).toBe(true)
      expect(initial.track?.title).toBe('Track One')

      const paused = await service.executeCommand('play-pause')
      expect(paused.ok).toBe(true)
      expect(paused.probe?.track?.playing).toBe(false)
      expect(paused.probe?.track?.title).toBe('Track One')
      expect(paused.probe?.track?.artworkUrl).toBe(TINY_PNG_DATA_URL)

      const next = await service.executeCommand('next')
      expect(next.ok).toBe(true)
      expect(next.probe?.track?.playing).toBe(true)
      expect(next.probe?.track?.title).toBe('Track Two')
      expect(next.probe?.track?.artworkUrl).toBe(TINY_JPEG_DATA_URL)

      const prev = await service.executeCommand('previous')
      expect(prev.ok).toBe(true)
      expect(prev.probe?.track?.title).toBe('Track One')
      expect(prev.probe?.track?.artworkUrl).toBe(TINY_PNG_DATA_URL)

      const opened = await service.executeCommand('open-player')
      expect(opened.ok).toBe(true)
      expect(opened.messageKey).toBe('corebox.widgets.feedback.mediaPlayerOpened')
    })

    it('degrades cleanly on osascript timeout without hanging', async () => {
      const execFileFn = vi.fn<MediaExecFileFn>(async () => {
        throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' })
      })
      const service = new MediaControlService({ platform: 'darwin', execFileFn })
      const res = await service.probe()
      expect(res.status).toBe('degraded')
      expect(res.reasonCode).toBe('MAC_MEDIA_PROBE_TIMEOUT')
      expect(res.reasonMessageKey).toBe('corebox.widgets.degraded.mediaReadFailed')
    })
  })

  describe('Windows (win32 GSMTC)', () => {
    it('probes GSMTC session, normalizes AUMID appName, and runs transport commands', async () => {
      let playing = true
      const execFileFn = vi.fn<MediaExecFileFn>(async (file, args, opts) => {
        expect(opts.windowsHide).toBe(true)
        if (file === 'explorer.exe') {
          expect(args[0]).toBe('shell:AppsFolder\\SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify')
          return { stdout: '', stderr: '' }
        }
        expect(file).toBe('powershell.exe')
        const script = args[args.length - 1] ?? ''
        if (script.includes('TryTogglePlayPauseAsync')) {
          playing = !playing
          return { stdout: JSON.stringify({ ok: true }), stderr: '' }
        }
        return {
          stdout: JSON.stringify({
            status: 'ready',
            activePlayerId: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify',
            track: {
              playing,
              state: playing ? 'playing' : 'paused',
              title: 'Gymnopedie No. 1',
              artist: 'Erik Satie',
              artworkUrl: TINY_PNG_DATA_URL,
              positionSec: 30,
              durationSec: 180,
              canPrevious: true,
              canNext: true
            }
          }),
          stderr: ''
        }
      })

      const service = new MediaControlService({ platform: 'win32', execFileFn })
      const probe = await service.probe()
      expect(probe.status).toBe('ready')
      expect(probe.track?.appName).toBe('Spotify')
      expect(probe.track?.artworkUrl).toBe(TINY_PNG_DATA_URL)
      expect(probe.track?.progress).toBeCloseTo(30 / 180, 3)

      const toggled = await service.executeCommand('play-pause')
      expect(toggled.ok).toBe(true)
      expect(toggled.probe?.track?.playing).toBe(false)

      const opened = await service.executeCommand('open-player')
      expect(opened.ok).toBe(true)
    })

    it('returns honest unavailable when WinRT GSMTC is absent or powershell.exe is missing', async () => {
      const serviceUnavailable = new MediaControlService({
        platform: 'win32',
        execFileFn: async () => ({
          stdout: JSON.stringify({ status: 'unavailable', code: 'WIN_GSMTC_UNAVAILABLE' }),
          stderr: ''
        })
      })
      const res1 = await serviceUnavailable.probe()
      expect(res1.status).toBe('unavailable')
      expect(res1.reasonCode).toBe('WIN_GSMTC_UNAVAILABLE')
      expect(res1.reasonMessageKey).toBe('corebox.widgets.unavailable.mediaWindowsUnavailable')

      const serviceNoPs = new MediaControlService({
        platform: 'win32',
        execFileFn: async () => {
          throw Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' })
        }
      })
      const res2 = await serviceNoPs.probe()
      expect(res2.status).toBe('unavailable')
      expect(res2.reasonCode).toBe('WIN_GSMTC_UNAVAILABLE')
    })

    it('targets the displayed SourceAppUserModelId on transport commands, shares GetSessions fallback, and returns NO_ACTIVE_PLAYER when displayed session is gone', async () => {
      // Static PowerShell scripts share Resolve-GsmtcSession (GetSessions fallback + strict target matching)
      expect(WIN_GSMTC_PROBE_SCRIPT).toContain('function Resolve-GsmtcSession')
      expect(WIN_GSMTC_PROBE_SCRIPT).toContain('$mgr.GetSessions()')
      for (const cmd of ['play-pause', 'previous', 'next'] as const) {
        const script = WIN_GSMTC_COMMAND_SCRIPTS[cmd]
        expect(script).toContain('function Resolve-GsmtcSession')
        expect(script).toContain('$env:TUFF_MEDIA_TARGET_AUMID')
        expect(script).toContain('Resolve-GsmtcSession $mgr $targetAumid $true')
        expect(script).toContain('$mgr.GetSessions()')
        expect(script).toContain('"NO_ACTIVE_PLAYER"')
      }

      const observedEnvs: Array<string | undefined> = []
      let displayedSessionAlive = true
      const execFileFn = vi.fn<MediaExecFileFn>(async (file, args, opts) => {
        expect(file).toBe('powershell.exe')
        const script = args[args.length - 1] ?? ''
        if (
          script.includes('TryTogglePlayPauseAsync') ||
          script.includes('TrySkipPreviousAsync') ||
          script.includes('TrySkipNextAsync')
        ) {
          observedEnvs.push(opts.env?.TUFF_MEDIA_TARGET_AUMID)
          if (!displayedSessionAlive) {
            return { stdout: JSON.stringify({ ok: false, code: 'NO_ACTIVE_PLAYER' }), stderr: '' }
          }
          return { stdout: JSON.stringify({ ok: true }), stderr: '' }
        }
        return {
          stdout: JSON.stringify({
            status: 'ready',
            activePlayerId: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify',
            track: {
              playing: true,
              state: 'playing',
              title: 'Clair de Lune',
              artist: 'Claude Debussy'
            }
          }),
          stderr: ''
        }
      })

      // 1. Before any probe, no target AUMID is pinned -> env var omitted so GetSessions fallback works
      const coldService = new MediaControlService({ platform: 'win32', execFileFn })
      const coldToggle = await coldService.executeCommand('play-pause')
      expect(coldToggle.ok).toBe(true)
      expect(observedEnvs[0]).toBeUndefined()

      // 2. After probe displays Spotify, play-pause / previous / next pin TUFF_MEDIA_TARGET_AUMID
      observedEnvs.length = 0
      const service = new MediaControlService({ platform: 'win32', execFileFn })
      const probed = await service.probe()
      expect(probed.activePlayerId).toBe('SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify')

      expect((await service.executeCommand('play-pause')).ok).toBe(true)
      expect((await service.executeCommand('previous')).ok).toBe(true)
      expect((await service.executeCommand('next')).ok).toBe(true)
      expect(observedEnvs).toEqual([
        'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify',
        'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify',
        'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify'
      ])

      // 3. When displayed Spotify session disappears (e.g. another browser session is open), return NO_ACTIVE_PLAYER
      displayedSessionAlive = false
      const callCountBefore = execFileFn.mock.calls.length
      const gone = await service.executeCommand('next')
      expect(gone.ok).toBe(false)
      expect(gone.code).toBe('NO_ACTIVE_PLAYER')
      expect(gone.messageKey).toBe('corebox.widgets.feedback.mediaNoActivePlayer')
      // Only the command call ran (no erroneous success/re-probe)
      expect(execFileFn.mock.calls.length).toBe(callCountBefore + 1)
    })
  })

  describe('Linux (MPRIS / playerctl)', () => {
    it('parses playerctl metadata with microsecond timestamps and executes transport + MPRIS Raise', async () => {
      let playing = true
      const execFileFn = vi.fn<MediaExecFileFn>(async (file, args) => {
        if (file === 'dbus-send') {
          expect(args).toContain('--dest=org.mpris.MediaPlayer2.spotify')
          return { stdout: '', stderr: '' }
        }
        expect(file).toBe('playerctl')
        if (args.includes('play-pause')) {
          playing = !playing
          return { stdout: '', stderr: '' }
        }
        return {
          stdout: [
            playing ? 'Playing' : 'Paused',
            'spotify',
            'Time',
            'Hans Zimmer',
            'Inception',
            'https://i.scdn.co/image/stripped',
            '60000000',
            '240000000'
          ].join(LINUX_PLAYERCTL_SEPARATOR),
          stderr: ''
        }
      })

      const service = new MediaControlService({ platform: 'linux', execFileFn })
      const probe = await service.probe()
      expect(probe.status).toBe('ready')
      expect(probe.track?.title).toBe('Time')
      expect(probe.track?.artist).toBe('Hans Zimmer')
      expect(probe.track?.appName).toBe('Spotify')
      expect(probe.track?.artworkUrl).toBeUndefined()
      expect(probe.track?.positionSec).toBe(60)
      expect(probe.track?.durationSec).toBe(240)
      expect(probe.track?.progress).toBe(0.25)

      const toggled = await service.executeCommand('play-pause')
      expect(toggled.ok).toBe(true)
      expect(toggled.probe?.track?.playing).toBe(false)

      const opened = await service.executeCommand('open-player')
      expect(opened.ok).toBe(true)
    })

    it('returns honest unavailable when playerctl is missing (ENOENT) and empty when no player is active', async () => {
      const missingPlayerctl = new MediaControlService({
        platform: 'linux',
        execFileFn: async () => {
          throw Object.assign(new Error('spawn playerctl ENOENT'), { code: 'ENOENT' })
        }
      })
      const unavailable = await missingPlayerctl.probe()
      expect(unavailable.status).toBe('unavailable')
      expect(unavailable.reasonCode).toBe('LINUX_PLAYERCTL_MISSING')
      expect(unavailable.reasonMessageKey).toBe(
        'corebox.widgets.unavailable.mediaLinuxMissingPlayerctl'
      )

      const noPlayers = new MediaControlService({
        platform: 'linux',
        execFileFn: async () => {
          throw Object.assign(new Error('No players found'), { stderr: 'No players found' })
        }
      })
      const empty = await noPlayers.probe()
      expect(empty.status).toBe('empty')
      expect(empty.track).toBeNull()
    })
  })

  describe('memory retention across pause/hide/reopen & external provider hook', () => {
    it('retains track metadata + validated artwork in memory across pause and empty probes without bleeding artwork across tracks', async () => {
      let currentTime = 1_000
      let mode: 'playing-a' | 'paused-a-no-art' | 'empty' | 'playing-b-no-art' = 'playing-a'

      const execFileFn = vi.fn<MediaExecFileFn>(async () => {
        if (mode === 'playing-a') {
          return {
            stdout: JSON.stringify({
              status: 'ready',
              activePlayerId: 'Music',
              track: {
                playing: true,
                state: 'playing',
                title: 'Track Alpha',
                artist: 'Composer A',
                appName: 'Music',
                playerId: 'Music',
                artworkUrl: TINY_PNG_DATA_URL,
                positionSec: 45,
                durationSec: 180
              }
            }),
            stderr: ''
          }
        }
        if (mode === 'paused-a-no-art') {
          return {
            stdout: JSON.stringify({
              status: 'ready',
              activePlayerId: 'Music',
              track: {
                playing: false,
                state: 'paused',
                title: 'Track Alpha',
                artist: 'Composer A',
                appName: 'Music',
                playerId: 'Music',
                positionSec: 45,
                durationSec: 180
              }
            }),
            stderr: ''
          }
        }
        if (mode === 'empty') {
          return { stdout: JSON.stringify({ status: 'empty' }), stderr: '' }
        }
        return {
          stdout: JSON.stringify({
            status: 'ready',
            activePlayerId: 'Music',
            track: {
              playing: true,
              state: 'playing',
              title: 'Track Beta',
              artist: 'Composer B',
              appName: 'Music',
              playerId: 'Music',
              positionSec: 5,
              durationSec: 200
            }
          }),
          stderr: ''
        }
      })

      const service = new MediaControlService({
        platform: 'darwin',
        execFileFn,
        now: () => currentTime,
        retentionTtlMs: 60_000
      })

      // 1. Live playing with artwork
      const r1 = await service.probe()
      expect(r1.status).toBe('ready')
      expect(r1.track?.artworkUrl).toBe(TINY_PNG_DATA_URL)

      // 2. Paused and player omits artwork -> artwork preserved for same track
      mode = 'paused-a-no-art'
      currentTime += 5_000
      const r2 = await service.probe()
      expect(r2.status).toBe('ready')
      expect(r2.track?.playing).toBe(false)
      expect(r2.track?.artworkUrl).toBe(TINY_PNG_DATA_URL)

      // 3. CoreBox hides/reopens and player briefly reports empty -> retained in memory
      mode = 'empty'
      currentTime += 10_000
      const r3 = await service.probe()
      expect(r3.status).toBe('ready')
      expect(r3.retained).toBe(true)
      expect(r3.track?.playing).toBe(false)
      expect(r3.track?.title).toBe('Track Alpha')
      expect(r3.track?.artworkUrl).toBe(TINY_PNG_DATA_URL)

      // 4. New track without artwork starts -> old track artwork MUST NOT bleed over
      mode = 'playing-b-no-art'
      currentTime += 5_000
      const r4 = await service.probe()
      expect(r4.status).toBe('ready')
      expect(r4.track?.title).toBe('Track Beta')
      expect(r4.track?.artworkUrl).toBeUndefined()

      // 5. Retention expires past TTL -> empty clears retained track
      mode = 'empty'
      currentTime += 120_000
      const r5 = await service.probe()
      expect(r5.status).toBe('empty')
      expect(r5.track).toBeNull()
      expect(service.getRetainedTrack()).toBeNull()
    })

    it('supports an injected external MediaRemote/native bridge provider with fallback to OS probe', async () => {
      let bridgePlaying = true
      let bridgeActive = true
      const osExec = vi.fn<MediaExecFileFn>(async () => ({
        stdout: JSON.stringify({ status: 'empty' }),
        stderr: ''
      }))

      const service = new MediaControlService({
        platform: 'darwin',
        execFileFn: osExec,
        now: () => 50_000,
        externalProvider: {
          async probe() {
            if (!bridgeActive) return null
            return {
              status: 'ready',
              track: {
                playing: bridgePlaying,
                state: bridgePlaying ? 'playing' : 'paused',
                title: 'MediaRemote Bridge Track',
                artist: 'Native Bridge',
                artworkUrl: TINY_PNG_DATA_URL,
                positionSec: 15,
                durationSec: 150
              },
              updatedAt: 50_000
            }
          },
          async executeCommand(cmd) {
            if (cmd === 'play-pause') {
              bridgePlaying = !bridgePlaying
              return { ok: true }
            }
            return null
          }
        }
      })

      const probe = await service.probe()
      expect(probe.status).toBe('ready')
      expect(probe.track?.title).toBe('MediaRemote Bridge Track')
      expect(osExec).not.toHaveBeenCalled()

      const toggled = await service.executeCommand('play-pause')
      expect(toggled.ok).toBe(true)
      expect(toggled.probe?.track?.playing).toBe(false)

      // When bridge returns null, falls back to OS probe cleanly
      bridgeActive = false
      service.clearRetainedTrack()
      const fallback = await service.probe({ forceRefresh: true })
      expect(osExec).toHaveBeenCalledTimes(1)
      expect(fallback.status).toBe('empty')
    })

    it('deduplicates concurrent non-forced probes and clears memory on dispose', async () => {
      let resolveExec!: (value: { stdout: string; stderr: string }) => void
      const execFileFn = vi.fn<MediaExecFileFn>(
        () =>
          new Promise((resolve) => {
            resolveExec = resolve
          })
      )
      const service = new MediaControlService({ platform: 'darwin', execFileFn })

      const p1 = service.probe()
      const p2 = service.probe()
      expect(execFileFn).toHaveBeenCalledTimes(1)

      resolveExec({
        stdout: JSON.stringify({
          status: 'ready',
          track: { playing: true, state: 'playing', title: 'Deduped Track' }
        }),
        stderr: ''
      })

      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1.track?.title).toBe('Deduped Track')
      expect(r2.track?.title).toBe('Deduped Track')

      service.dispose()
      expect(service.getRetainedTrack()).toBeNull()
    })
  })
})
