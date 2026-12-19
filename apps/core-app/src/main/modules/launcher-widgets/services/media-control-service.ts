import type { LauncherWidgetPlatform } from '@talex-touch/utils/core-box/launcher-widgets'
import { execFile } from 'node:child_process'
import process from 'node:process'
import { createLogger } from '../../../utils/logger'
import { sanitizeInlineText } from '../text-utils'

const mediaLog = createLogger('LauncherWidgets').child('MediaControl')

export const MEDIA_EXEC_TIMEOUT_MS = 2_000
export const MEDIA_EXEC_MAX_BUFFER = 512 * 1024
export const MEDIA_DEFAULT_RETENTION_TTL_MS = 30 * 60_000
export const MEDIA_MAX_ARTWORK_URI_CHARS = 16 * 1024

export const MAC_AUTOMATION_PRIVACY_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation'

export const LINUX_PLAYERCTL_SEPARATOR = '<<<TUFF_MEDIA_SEP>>>'
export const LINUX_PLAYERCTL_FORMAT = [
  '{{status}}',
  '{{playerName}}',
  '{{title}}',
  '{{artist}}',
  '{{album}}',
  '{{mpris:artUrl}}',
  '{{position}}',
  '{{mpris:length}}'
].join(LINUX_PLAYERCTL_SEPARATOR)

const MAX_MEDIA_TITLE_CHARS = 256
const MAX_MEDIA_META_CHARS = 120
const MAX_MEDIA_APP_NAME_CHARS = 80

/**
 * Exact mirror of `packages/utils/core-box/launcher-widgets/body-schema.ts` artwork URI allowlist.
 * `body-schema.ts` permits ONLY bounded base64 `data:image/*` (excluding SVG) and `tfile://` URIs
 * with zero control characters and length <= 16 KiB; external `http(s)://`, `file://`, and
 * `javascript:` URIs are strictly stripped so snapshots never degrade on validation.
 */
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-z0-9+/=]+$/i
const SAFE_TFILE_URI_RE = /^tfile:\/\/[^\s"'<>]+$/i
const SAFE_MPRIS_PLAYER_RE = /^[A-Za-z0-9._-]{1,80}$/
const SAFE_WIN_AUMID_RE = /^[A-Za-z0-9._!-]{1,128}$/

const ALLOWED_MAC_PLAYERS = new Set<string>(['Music', 'Spotify'])

/**
 * Static read-only macOS JXA probe for Music & Spotify.
 *
 * Safety invariants:
 * - Zero private frameworks (never loads MediaRemote.framework in-process).
 * - Checks `NSRunningApplication.runningApplicationsWithBundleIdentifier` BEFORE touching
 *   `Application(...)` so closed players are never launched and zero AppleEvents are sent
 *   when no supported player is running.
 * - Zero dynamic code interpolation; preferred player hint arrives strictly via `argv[0]`.
 * - Explicitly detects macOS Automation denial (`-1743` / `errAEEventNotPermitted`).
 */
export const MAC_MEDIA_PROBE_JXA_SCRIPT = [
  'ObjC.import("AppKit");',
  'function isPermErr(err) {',
  '  var msg = String(err || "");',
  '  return msg.indexOf("-1743") !== -1 || msg.indexOf("Not authorized to send Apple events") !== -1 || msg.indexOf("errAEEventNotPermitted") !== -1;',
  '}',
  'function isRunning(bundleId) {',
  '  var apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundleId);',
  '  return apps ? Number(apps.count) > 0 : false;',
  '}',
  'function probePlayer(appName, bundleId, durationIsMs) {',
  '  if (!isRunning(bundleId)) return null;',
  '  var app = Application(appName);',
  '  var rawState;',
  '  try {',
  '    rawState = String(app.playerState() || "").toLowerCase();',
  '  } catch (err) {',
  '    if (isPermErr(err)) return { permissionDenied: true, appName: appName };',
  '    return { running: true, appName: appName, state: "stopped", track: null };',
  '  }',
  '  var state = rawState === "playing" ? "playing" : (rawState === "paused" ? "paused" : "stopped");',
  '  if (state === "stopped") {',
  '    return { running: true, appName: appName, state: "stopped", track: null };',
  '  }',
  '  try {',
  '    var t = app.currentTrack;',
  '    var title = String(t.name() || "");',
  '    if (!title) {',
  '      return { running: true, appName: appName, state: state, track: null };',
  '    }',
  '    var artist = "";',
  '    var album = "";',
  '    var durationSec;',
  '    var positionSec;',
  '    var artworkUrl;',
  '    try { artist = String(t.artist() || ""); } catch (e) {}',
  '    try { album = String(t.album() || ""); } catch (e) {}',
  '    try {',
  '      var rawDur = Number(t.duration());',
  '      if (isFinite(rawDur) && rawDur > 0) {',
  '        durationSec = durationIsMs ? rawDur / 1000 : rawDur;',
  '      }',
  '    } catch (e) {}',
  '    try {',
  '      var rawPos = Number(app.playerPosition());',
  '      if (isFinite(rawPos) && rawPos >= 0) {',
  '        positionSec = rawPos;',
  '      }',
  '    } catch (e) {}',
  '    if (appName === "Spotify") {',
  '      try {',
  '        var rawArt = String(t.artworkUrl() || "");',
  '        if (rawArt) artworkUrl = rawArt;',
  '      } catch (e) {}',
  '    }',
  '    return {',
  '      running: true,',
  '      appName: appName,',
  '      playerId: appName,',
  '      state: state,',
  '      track: {',
  '        playing: state === "playing",',
  '        state: state,',
  '        title: title,',
  '        artist: artist || undefined,',
  '        album: album || undefined,',
  '        appName: appName,',
  '        playerId: appName,',
  '        artworkUrl: artworkUrl,',
  '        positionSec: positionSec,',
  '        durationSec: durationSec,',
  '        canPrevious: true,',
  '        canNext: true',
  '      }',
  '    };',
  '  } catch (err) {',
  '    if (isPermErr(err)) return { permissionDenied: true, appName: appName };',
  '    return { running: true, appName: appName, state: state, track: null };',
  '  }',
  '}',
  'function run(argv) {',
  '  var preferred = argv && argv[0] ? String(argv[0]) : "";',
  '  var players = [',
  '    { appName: "Music", bundleId: "com.apple.Music", durationIsMs: false },',
  '    { appName: "Spotify", bundleId: "com.spotify.client", durationIsMs: true }',
  '  ];',
  '  var results = [];',
  '  for (var i = 0; i < players.length; i++) {',
  '    var p = players[i];',
  '    var r = probePlayer(p.appName, p.bundleId, p.durationIsMs);',
  '    if (r) results.push(r);',
  '  }',
  '  if (results.length === 0) {',
  '    return JSON.stringify({ status: "empty" });',
  '  }',
  '  for (var j = 0; j < results.length; j++) {',
  '    if (results[j].track && results[j].state === "playing") {',
  '      return JSON.stringify({ status: "ready", track: results[j].track, activePlayerId: results[j].appName, activePlayerName: results[j].appName });',
  '    }',
  '  }',
  '  if (preferred) {',
  '    for (var k = 0; k < results.length; k++) {',
  '      if (results[k].track && results[k].appName === preferred) {',
  '        return JSON.stringify({ status: "ready", track: results[k].track, activePlayerId: results[k].appName, activePlayerName: results[k].appName });',
  '      }',
  '    }',
  '  }',
  '  for (var m = 0; m < results.length; m++) {',
  '    if (results[m].track) {',
  '      return JSON.stringify({ status: "ready", track: results[m].track, activePlayerId: results[m].appName, activePlayerName: results[m].appName });',
  '    }',
  '  }',
  '  for (var n = 0; n < results.length; n++) {',
  '    if (results[n].permissionDenied) {',
  '      return JSON.stringify({ status: "permission-required", code: "MAC_AUTOMATION_PERMISSION_DENIED", activePlayerId: results[n].appName, activePlayerName: results[n].appName });',
  '    }',
  '  }',
  '  return JSON.stringify({ status: "empty", activePlayerId: results[0].appName, activePlayerName: results[0].appName });',
  '}'
].join('\n')

/**
 * Static macOS JXA transport command script.
 * Player name (`Music` | `Spotify`) and verb (`play-pause` | `previous` | `next` | `open-player`)
 * arrive strictly via `argv` and are checked against static allowlists.
 */
export const MAC_MEDIA_COMMAND_JXA_SCRIPT = [
  'ObjC.import("AppKit");',
  'function isPermErr(err) {',
  '  var msg = String(err || "");',
  '  return msg.indexOf("-1743") !== -1 || msg.indexOf("Not authorized to send Apple events") !== -1 || msg.indexOf("errAEEventNotPermitted") !== -1;',
  '}',
  'function run(argv) {',
  '  var target = argv && argv[0] ? String(argv[0]) : "";',
  '  var action = argv && argv[1] ? String(argv[1]) : "";',
  '  var bundleMap = { "Music": "com.apple.Music", "Spotify": "com.spotify.client" };',
  '  var bundleId = bundleMap[target];',
  '  if (!bundleId) {',
  '    return JSON.stringify({ ok: false, code: "INVALID_PLAYER" });',
  '  }',
  '  var apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundleId);',
  '  var running = apps ? Number(apps.count) > 0 : false;',
  '  if (!running && action !== "open-player") {',
  '    return JSON.stringify({ ok: false, code: "NO_ACTIVE_PLAYER" });',
  '  }',
  '  try {',
  '    var app = Application(target);',
  '    if (action === "play-pause") {',
  '      app.playpause();',
  '    } else if (action === "previous") {',
  '      app.previousTrack();',
  '    } else if (action === "next") {',
  '      app.nextTrack();',
  '    } else if (action === "open-player") {',
  '      app.activate();',
  '    } else {',
  '      return JSON.stringify({ ok: false, code: "INVALID_COMMAND" });',
  '    }',
  '    return JSON.stringify({ ok: true });',
  '  } catch (err) {',
  '    if (isPermErr(err)) {',
  '      return JSON.stringify({ ok: false, code: "MAC_AUTOMATION_PERMISSION_DENIED" });',
  '    }',
  '    return JSON.stringify({ ok: false, code: "MAC_MEDIA_COMMAND_FAILED" });',
  '  }',
  '}'
].join('\n')

const WIN_GSMTC_HELPER_PREAMBLE = [
  "$ErrorActionPreference = 'Stop'",
  'try {',
  '  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null',
  '  $mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]',
  '} catch {',
  '  Write-Output \'{"status":"unavailable","code":"WIN_GSMTC_UNAVAILABLE"}\'',
  '  exit 0',
  '}',
  "$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
  'function Await-WinRt($op, $resultType) {',
  '  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))',
  '  $task.Wait(1500) | Out-Null',
  '  return $task.Result',
  '}',
  'function Resolve-GsmtcSession($mgr, [string]$targetAumid, [bool]$strictTarget) {',
  '  $current = $mgr.GetCurrentSession()',
  '  $sessions = $mgr.GetSessions()',
  '  if (-not [string]::IsNullOrEmpty($targetAumid)) {',
  '    if ($null -ne $current -and ([string]$current.SourceAppUserModelId) -ieq $targetAumid) {',
  '      return $current',
  '    }',
  '    $matchedFallback = $null',
  '    if ($sessions) {',
  '      foreach ($candidate in $sessions) {',
  '        if (([string]$candidate.SourceAppUserModelId) -ieq $targetAumid) {',
  '          $pInfo = $null',
  '          try { $pInfo = $candidate.GetPlaybackInfo() } catch {}',
  "          $st = if ($pInfo) { $pInfo.PlaybackStatus.ToString() } else { '' }",
  "          if ($st -eq 'Playing') {",
  '            return $candidate',
  '          }',
  "          if ($null -eq $matchedFallback -or $st -eq 'Paused') {",
  '            $matchedFallback = $candidate',
  '          }',
  '        }',
  '      }',
  '    }',
  '    if ($null -ne $matchedFallback) {',
  '      return $matchedFallback',
  '    }',
  '    if ($strictTarget) {',
  '      return $null',
  '    }',
  '  }',
  '  if ($null -ne $current) {',
  '    return $current',
  '  }',
  '  $pausedCandidate = $null',
  '  if ($sessions) {',
  '    foreach ($candidate in $sessions) {',
  '      $pInfo = $null',
  '      try { $pInfo = $candidate.GetPlaybackInfo() } catch {}',
  "      $st = if ($pInfo) { $pInfo.PlaybackStatus.ToString() } else { '' }",
  "      if ($st -eq 'Playing') {",
  '        return $candidate',
  '      }',
  "      if ($null -eq $pausedCandidate -and $st -eq 'Paused') {",
  '        $pausedCandidate = $candidate',
  '      }',
  '    }',
  '  }',
  '  return $pausedCandidate',
  '}'
].join('\n')

/**
 * Static Windows PowerShell GSMTC read-only probe.
 * Returns compact UTF-8 JSON with honest `unavailable` when WinRT GSMTC projection is absent.
 */
export const WIN_GSMTC_PROBE_SCRIPT = [
  WIN_GSMTC_HELPER_PREAMBLE,
  'try {',
  '  $mgr = Await-WinRt ($mgrType::RequestAsync()) $mgrType',
  "  $session = Resolve-GsmtcSession $mgr '' $false",
  '  if ($null -eq $session) {',
  '    Write-Output \'{"status":"empty"}\'',
  '    exit 0',
  '  }',
  '  $pb = $session.GetPlaybackInfo()',
  "  $pbStatus = if ($pb) { $pb.PlaybackStatus.ToString().ToLowerInvariant() } else { 'stopped' }",
  '  $propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]',
  '  $props = Await-WinRt ($session.TryGetMediaPropertiesAsync()) $propsType',
  '  $timeline = $session.GetTimelineProperties()',
  "  $title = if ($props -and $props.Title) { [string]$props.Title } else { '' }",
  '  if (-not $title) {',
  "    Write-Output (@{ status = 'empty'; activePlayerId = [string]$session.SourceAppUserModelId } | ConvertTo-Json -Compress)",
  '    exit 0',
  '  }',
  '  $artworkUrl = $null',
  '  try {',
  '    if ($props.Thumbnail) {',
  '      $streamType = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime]',
  '      $stream = Await-WinRt ($props.Thumbnail.OpenReadAsync()) $streamType',
  '      if ($stream -and $stream.Size -gt 0 -and $stream.Size -le 11500) {',
  '        $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)',
  '        $ms = New-Object System.IO.MemoryStream',
  '        $netStream.CopyTo($ms)',
  '        $bytes = $ms.ToArray()',
  '        $ms.Dispose()',
  '        $netStream.Dispose()',
  '        $mime = $null',
  "        if ($bytes.Length -ge 8 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47) { $mime = 'image/png' }",
  "        elseif ($bytes.Length -ge 3 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xD8 -and $bytes[2] -eq 0xFF) { $mime = 'image/jpeg' }",
  "        elseif ($bytes.Length -ge 4 -and $bytes[0] -eq 0x47 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x46 -and $bytes[3] -eq 0x38) { $mime = 'image/gif' }",
  "        elseif ($bytes.Length -ge 12 -and $bytes[0] -eq 0x52 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x46 -and $bytes[3] -eq 0x46 -and $bytes[8] -eq 0x57 -and $bytes[9] -eq 0x45 -and $bytes[10] -eq 0x42 -and $bytes[11] -eq 0x50) { $mime = 'image/webp' }",
  '        if ($mime) { $artworkUrl = "data:$mime;base64," + [Convert]::ToBase64String($bytes) }',
  '      }',
  '    }',
  '  } catch {}',
  '  $durationSec = if ($timeline -and $timeline.EndTime.TotalSeconds -gt 0) { [double]$timeline.EndTime.TotalSeconds } else { $null }',
  '  $positionSec = if ($timeline -and $timeline.Position.TotalSeconds -ge 0) { [double]$timeline.Position.TotalSeconds } else { $null }',
  '  $payload = @{',
  "    status = 'ready'",
  '    activePlayerId = [string]$session.SourceAppUserModelId',
  '    track = @{',
  "      playing = ($pbStatus -eq 'playing')",
  "      state = if ($pbStatus -eq 'playing') { 'playing' } elseif ($pbStatus -eq 'paused') { 'paused' } else { 'stopped' }",
  '      title = $title',
  '      artist = if ($props.Artist) { [string]$props.Artist } else { $null }',
  '      album = if ($props.AlbumTitle) { [string]$props.AlbumTitle } else { $null }',
  '      playerId = [string]$session.SourceAppUserModelId',
  '      artworkUrl = $artworkUrl',
  '      positionSec = $positionSec',
  '      durationSec = $durationSec',
  '      canPrevious = if ($pb -and $pb.Controls) { [bool]$pb.Controls.IsPreviousEnabled } else { $true }',
  '      canNext = if ($pb -and $pb.Controls) { [bool]$pb.Controls.IsNextEnabled } else { $true }',
  '    }',
  '  }',
  '  Write-Output ($payload | ConvertTo-Json -Compress -Depth 3)',
  '} catch {',
  '  Write-Output \'{"status":"degraded","code":"WIN_GSMTC_READ_FAILED"}\'',
  '}'
].join('\n')

function buildWinGsmtcCommandScript(methodCall: string): string {
  return [
    WIN_GSMTC_HELPER_PREAMBLE,
    'try {',
    '  $mgr = Await-WinRt ($mgrType::RequestAsync()) $mgrType',
    "  $targetAumid = if ($env:TUFF_MEDIA_TARGET_AUMID) { [string]$env:TUFF_MEDIA_TARGET_AUMID } else { '' }",
    '  $session = Resolve-GsmtcSession $mgr $targetAumid $true',
    '  if ($null -eq $session) {',
    '    Write-Output \'{"ok":false,"code":"NO_ACTIVE_PLAYER"}\'',
    '    exit 0',
    '  }',
    `  $ok = Await-WinRt ($session.${methodCall}()) ([bool])`,
    "  Write-Output (@{ ok = [bool]$ok; code = if ($ok) { $null } else { 'WIN_GSMTC_COMMAND_FAILED' } } | ConvertTo-Json -Compress)",
    '} catch {',
    '  Write-Output \'{"ok":false,"code":"WIN_GSMTC_COMMAND_FAILED"}\'',
    '}'
  ].join('\n')
}

export const WIN_GSMTC_COMMAND_SCRIPTS: Readonly<
  Record<'play-pause' | 'previous' | 'next', string>
> = Object.freeze({
  'play-pause': buildWinGsmtcCommandScript('TryTogglePlayPauseAsync'),
  previous: buildWinGsmtcCommandScript('TrySkipPreviousAsync'),
  next: buildWinGsmtcCommandScript('TrySkipNextAsync')
})

export type MediaControlPlatform = LauncherWidgetPlatform
export type MediaCommand = 'play-pause' | 'previous' | 'next' | 'open-player'
export type MediaPlaybackState = 'playing' | 'paused' | 'stopped'
export type MediaProbeStatus =
  | 'ready'
  | 'empty'
  | 'permission-required'
  | 'unavailable'
  | 'degraded'

export interface MediaTrackSnapshot {
  readonly playing: boolean
  readonly state: MediaPlaybackState
  readonly title: string
  readonly artist?: string
  readonly album?: string
  readonly appName?: string
  readonly playerId?: string
  readonly artworkUrl?: string
  readonly progress?: number
  readonly positionSec?: number
  readonly durationSec?: number
  readonly canPrevious?: boolean
  readonly canNext?: boolean
}

export interface MediaProbeResult {
  readonly status: MediaProbeStatus
  readonly track: MediaTrackSnapshot | null
  readonly retained?: boolean
  readonly activePlayerId?: string
  readonly activePlayerName?: string
  readonly reasonCode?: string
  readonly reasonMessageKey?: string
  readonly updatedAt: number
}

export interface MediaCommandResult {
  readonly ok: boolean
  readonly code?: string
  readonly messageKey?: string
  readonly probe?: MediaProbeResult
}

export interface ExternalMediaSessionProvider {
  /** Probe active media session via external/native bridge. Return `null` to fall back to OS probe. */
  probe: () => Promise<MediaProbeResult | null>
  /** Execute a transport command via external/native bridge. Return `null` to fall back to OS command. */
  executeCommand?: (
    command: MediaCommand,
    targetPlayerId?: string
  ) => Promise<MediaCommandResult | null>
}

export interface MediaExecFileResult {
  stdout: string
  stderr: string
}

export interface MediaExecFileOptions {
  timeout: number
  maxBuffer: number
  killSignal: NodeJS.Signals
  windowsHide?: boolean
  env?: NodeJS.ProcessEnv
}

export type MediaExecFileFn = (
  file: string,
  args: readonly string[],
  options: MediaExecFileOptions
) => Promise<MediaExecFileResult>

export interface MediaControlServiceDeps {
  platform?: NodeJS.Platform
  execFileFn?: MediaExecFileFn
  openExternalUrl?: (url: string) => Promise<void>
  externalProvider?: ExternalMediaSessionProvider
  now?: () => number
  timeoutMs?: number
  retentionTtlMs?: number
}

export interface ParsedOsMediaProbe {
  status: MediaProbeStatus
  track: MediaTrackSnapshot | null
  activePlayerId?: string
  activePlayerName?: string
  reasonCode?: string
  reasonMessageKey?: string
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: MediaExecFileOptions
): Promise<MediaExecFileResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        killSignal: options.killSignal,
        windowsHide: options.windowsHide ?? true,
        encoding: 'utf8',
        ...(options.env ? { env: options.env } : {})
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(error)
          return
        }
        resolve({
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? '')
        })
      }
    )
  })
}

async function defaultOpenExternalUrl(url: string): Promise<void> {
  const { shell } = await import('electron')
  await shell.openExternal(url)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function readFiniteNonNegative(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined
  }
  return Number(value.toFixed(2))
}

function clampUnitInterval(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(4))))
}

function formatWindowsAppName(aumid: string | undefined): string | undefined {
  if (!aumid) return undefined
  const clean = sanitizeInlineText(aumid, 128)
  if (!clean) return undefined
  const lower = clean.toLowerCase()
  if (lower.includes('spotify')) return 'Spotify'
  if (lower.includes('applemusic') || lower.includes('apple.music')) return 'Apple Music'
  if (lower.includes('itunes')) return 'iTunes'
  if (lower.includes('msedge')) return 'Microsoft Edge'
  if (lower.includes('chrome')) return 'Google Chrome'
  if (lower.includes('firefox')) return 'Firefox'
  if (lower.includes('vlc')) return 'VLC'
  if (lower.includes('zunemusic') || lower.includes('mediaplayer')) return 'Media Player'
  const beforeBang = clean.split('!')[0] ?? clean
  const strippedExe = beforeBang.replace(/\.exe$/i, '')
  const tail = strippedExe.split(/[\\/]/).pop() ?? strippedExe
  const namePart = tail.split('_')[0] ?? tail
  return sanitizeInlineText(namePart, MAX_MEDIA_APP_NAME_CHARS) || undefined
}

function formatLinuxPlayerName(playerName: string | undefined): string | undefined {
  if (!playerName) return undefined
  const clean = sanitizeInlineText(playerName, 80)
  if (!clean) return undefined
  const base = clean.split('.')[0] ?? clean
  if (!base) return undefined
  const lower = base.toLowerCase()
  if (lower === 'spotify') return 'Spotify'
  if (lower === 'vlc') return 'VLC'
  if (lower === 'firefox') return 'Firefox'
  if (lower === 'chromium') return 'Chromium'
  if (lower === 'chrome') return 'Google Chrome'
  return sanitizeInlineText(base.charAt(0).toUpperCase() + base.slice(1), MAX_MEDIA_APP_NAME_CHARS)
}

/**
 * Validates and bounds `artworkUrl` strictly against `body-schema.ts` rules.
 * Accepts ONLY bounded base64 `data:image/(png|jpeg|jpg|webp|gif|avif)` or `tfile://` URIs
 * (`<= 16 KiB`, zero control chars). Strips `https://`, `http://`, `file://`, `javascript:`,
 * SVG data URIs, and oversized payloads safely so `validateLauncherWidgetSnapshot` never fails.
 */
export function sanitizeMediaArtworkUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MEDIA_MAX_ARTWORK_URI_CHARS || hasControlChar(trimmed)) {
    return undefined
  }
  if (SAFE_DATA_IMAGE_RE.test(trimmed) || SAFE_TFILE_URI_RE.test(trimmed)) {
    return trimmed
  }
  return undefined
}

/**
 * Normalizes and sanitizes raw player metadata into a schema-safe `MediaTrackSnapshot`.
 * Returns `null` when no usable display title can be produced after control-char stripping.
 */
export function normalizeMediaTrack(raw: unknown): MediaTrackSnapshot | null {
  if (!isRecord(raw)) return null

  const artist = sanitizeInlineText(raw.artist, MAX_MEDIA_META_CHARS) || undefined
  const album = sanitizeInlineText(raw.album, MAX_MEDIA_META_CHARS) || undefined
  const appName = sanitizeInlineText(raw.appName, MAX_MEDIA_APP_NAME_CHARS) || undefined
  const playerId = sanitizeInlineText(raw.playerId, 128) || undefined
  const title =
    sanitizeInlineText(raw.title, MAX_MEDIA_TITLE_CHARS) || artist || album || appName || ''

  if (!title) return null

  const rawState = typeof raw.state === 'string' ? raw.state.toLowerCase() : ''
  const playing = raw.playing === true || rawState === 'playing'
  const state: MediaPlaybackState = playing
    ? 'playing'
    : rawState === 'stopped'
      ? 'stopped'
      : 'paused'

  const artworkUrl = sanitizeMediaArtworkUrl(raw.artworkUrl)
  const positionSec = readFiniteNonNegative(raw.positionSec)
  const rawDuration = readFiniteNonNegative(raw.durationSec)
  const durationSec = rawDuration !== undefined && rawDuration > 0 ? rawDuration : undefined

  let progress: number | undefined
  if (typeof raw.progress === 'number' && Number.isFinite(raw.progress)) {
    progress = clampUnitInterval(raw.progress)
  } else if (positionSec !== undefined && durationSec !== undefined) {
    progress = clampUnitInterval(positionSec / durationSec)
  }

  return {
    playing,
    state,
    title,
    ...(artist ? { artist } : {}),
    ...(album ? { album } : {}),
    ...(appName ? { appName } : {}),
    ...(playerId ? { playerId } : {}),
    ...(artworkUrl ? { artworkUrl } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(positionSec !== undefined ? { positionSec } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(typeof raw.canPrevious === 'boolean' ? { canPrevious: raw.canPrevious } : {}),
    ...(typeof raw.canNext === 'boolean' ? { canNext: raw.canNext } : {})
  }
}

export function isMacAutomationPermissionError(text: string): boolean {
  if (!text) return false
  return (
    text.includes('-1743') ||
    /not authorized to send apple events/i.test(text) ||
    /errAEEventNotPermitted/i.test(text)
  )
}

function extractErrorDetails(error: unknown): {
  code?: string
  stderr: string
  message: string
  timedOut: boolean
} {
  if (isRecord(error)) {
    const code = typeof error.code === 'string' ? error.code : undefined
    const stderr = typeof error.stderr === 'string' ? error.stderr : ''
    const message = typeof error.message === 'string' ? error.message : String(error)
    const timedOut =
      error.killed === true || error.signal === 'SIGTERM' || error.code === 'ETIMEDOUT'
    return { code, stderr, message, timedOut }
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  return { stderr: '', message, timedOut: false }
}

function isSameTrackIdentity(a: MediaTrackSnapshot, b: MediaTrackSnapshot): boolean {
  return a.title === b.title && a.artist === b.artist && a.album === b.album
}

/**
 * Parses JSON output from `MAC_MEDIA_PROBE_JXA_SCRIPT`.
 */
export function parseMacMediaProbeOutput(stdout: string): ParsedOsMediaProbe {
  const trimmed = stdout.trim()
  if (!trimmed) {
    return {
      status: 'degraded',
      track: null,
      reasonCode: 'MAC_MEDIA_INVALID_RESPONSE',
      reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return {
      status: 'degraded',
      track: null,
      reasonCode: 'MAC_MEDIA_INVALID_RESPONSE',
      reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
    }
  }

  if (!isRecord(parsed)) {
    return {
      status: 'degraded',
      track: null,
      reasonCode: 'MAC_MEDIA_INVALID_RESPONSE',
      reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
    }
  }

  const activePlayerId =
    typeof parsed.activePlayerId === 'string' && ALLOWED_MAC_PLAYERS.has(parsed.activePlayerId)
      ? parsed.activePlayerId
      : undefined
  const activePlayerName =
    typeof parsed.activePlayerName === 'string'
      ? sanitizeInlineText(parsed.activePlayerName, MAX_MEDIA_APP_NAME_CHARS) || activePlayerId
      : activePlayerId

  if (
    parsed.status === 'permission-required' ||
    parsed.code === 'MAC_AUTOMATION_PERMISSION_DENIED'
  ) {
    return {
      status: 'permission-required',
      track: null,
      activePlayerId,
      activePlayerName,
      reasonCode: 'MAC_AUTOMATION_PERMISSION_DENIED',
      reasonMessageKey: 'corebox.widgets.permission.mediaAutomationRequired'
    }
  }

  if (parsed.status === 'empty') {
    return {
      status: 'empty',
      track: null,
      activePlayerId,
      activePlayerName
    }
  }

  if (parsed.status === 'ready') {
    const track = normalizeMediaTrack(parsed.track)
    if (track) {
      return {
        status: 'ready',
        track,
        activePlayerId: activePlayerId ?? track.playerId,
        activePlayerName: activePlayerName ?? track.appName
      }
    }
    return {
      status: 'empty',
      track: null,
      activePlayerId,
      activePlayerName
    }
  }

  return {
    status: 'degraded',
    track: null,
    reasonCode: 'MAC_MEDIA_READ_FAILED',
    reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
  }
}

/**
 * Parses JSON output from `WIN_GSMTC_PROBE_SCRIPT`.
 */
export function parseWindowsMediaProbeOutput(stdout: string): ParsedOsMediaProbe {
  const trimmed = stdout.trim()
  if (!trimmed) {
    return {
      status: 'degraded',
      track: null,
      reasonCode: 'WIN_GSMTC_INVALID_RESPONSE',
      reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return {
      status: 'degraded',
      track: null,
      reasonCode: 'WIN_GSMTC_INVALID_RESPONSE',
      reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
    }
  }

  if (!isRecord(parsed)) {
    return {
      status: 'degraded',
      track: null,
      reasonCode: 'WIN_GSMTC_INVALID_RESPONSE',
      reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
    }
  }

  const activePlayerId =
    typeof parsed.activePlayerId === 'string' && parsed.activePlayerId.trim()
      ? sanitizeInlineText(parsed.activePlayerId, 128) || undefined
      : undefined
  const activePlayerName = formatWindowsAppName(activePlayerId)

  if (parsed.status === 'unavailable' || parsed.code === 'WIN_GSMTC_UNAVAILABLE') {
    return {
      status: 'unavailable',
      track: null,
      reasonCode: 'WIN_GSMTC_UNAVAILABLE',
      reasonMessageKey: 'corebox.widgets.unavailable.mediaWindowsUnavailable'
    }
  }

  if (parsed.status === 'degraded') {
    return {
      status: 'degraded',
      track: null,
      reasonCode: typeof parsed.code === 'string' ? parsed.code : 'WIN_GSMTC_READ_FAILED',
      reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
    }
  }

  if (parsed.status === 'empty') {
    return {
      status: 'empty',
      track: null,
      activePlayerId,
      activePlayerName
    }
  }

  if (parsed.status === 'ready' && isRecord(parsed.track)) {
    const appName =
      typeof parsed.track.appName === 'string' && parsed.track.appName.trim()
        ? parsed.track.appName
        : activePlayerName
    const track = normalizeMediaTrack({
      ...parsed.track,
      ...(appName ? { appName } : {}),
      ...(activePlayerId && !parsed.track.playerId ? { playerId: activePlayerId } : {})
    })
    if (track) {
      return {
        status: 'ready',
        track,
        activePlayerId: activePlayerId ?? track.playerId,
        activePlayerName: activePlayerName ?? track.appName
      }
    }
    return {
      status: 'empty',
      track: null,
      activePlayerId,
      activePlayerName
    }
  }

  return {
    status: 'degraded',
    track: null,
    reasonCode: 'WIN_GSMTC_READ_FAILED',
    reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
  }
}

/**
 * Parses structured `playerctl metadata --format` output on Linux MPRIS.
 * Note: MPRIS `position` and `mpris:length` are reported in microseconds.
 */
export function parseLinuxPlayerctlOutput(stdout: string): ParsedOsMediaProbe {
  const firstLine = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)

  if (!firstLine) {
    return { status: 'empty', track: null }
  }

  const fields = firstLine.split(LINUX_PLAYERCTL_SEPARATOR)
  if (fields.length < 6) {
    return {
      status: 'degraded',
      track: null,
      reasonCode: 'LINUX_MPRIS_INVALID_RESPONSE',
      reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
    }
  }

  const [rawStatus, rawPlayer, rawTitle, rawArtist, rawAlbum, rawArtUrl, rawPosUs, rawLenUs] =
    fields
  const statusLower = (rawStatus ?? '').trim().toLowerCase()
  const rawPlayerTrimmed = (rawPlayer ?? '').trim()
  const activePlayerId = SAFE_MPRIS_PLAYER_RE.test(rawPlayerTrimmed) ? rawPlayerTrimmed : undefined
  const activePlayerName = formatLinuxPlayerName(rawPlayerTrimmed)

  if (statusLower === 'stopped') {
    return {
      status: 'empty',
      track: null,
      activePlayerId,
      activePlayerName
    }
  }

  const posUs = rawPosUs ? Number(rawPosUs.trim()) : Number.NaN
  const lenUs = rawLenUs ? Number(rawLenUs.trim()) : Number.NaN
  const positionSec = Number.isFinite(posUs) && posUs >= 0 ? posUs / 1_000_000 : undefined
  const durationSec = Number.isFinite(lenUs) && lenUs > 0 ? lenUs / 1_000_000 : undefined

  const track = normalizeMediaTrack({
    playing: statusLower === 'playing',
    state: statusLower === 'playing' ? 'playing' : 'paused',
    title: rawTitle ?? '',
    artist: rawArtist ?? '',
    album: rawAlbum ?? '',
    appName: activePlayerName,
    playerId: activePlayerId,
    artworkUrl: rawArtUrl ?? '',
    positionSec,
    durationSec,
    canPrevious: true,
    canNext: true
  })

  if (!track) {
    return {
      status: 'empty',
      track: null,
      activePlayerId,
      activePlayerName
    }
  }

  return {
    status: 'ready',
    track,
    activePlayerId: activePlayerId ?? track.playerId,
    activePlayerName: activePlayerName ?? track.appName
  }
}

/**
 * Cross-platform Now Playing media probe & transport control service.
 *
 * Architectural guarantees:
 * - Lazy / zero startup overhead: constructor allocates zero timers and executes zero commands.
 * - Bounded-timeout `execFile` subprocesses (never uses a shell, never blocks Electron main thread).
 * - In-memory track + validated artwork retention across pause / CoreBox hide & reopen;
 *   never writes media metadata or cover art to disk, localStorage, logs, or cloud sync.
 * - Immediate playback re-probe after transport commands so title + artwork + playing state publish together.
 */
export class MediaControlService {
  private readonly platform: NodeJS.Platform
  private readonly execFileFn: MediaExecFileFn
  private readonly openExternalUrlFn: (url: string) => Promise<void>
  private readonly externalProvider?: ExternalMediaSessionProvider
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly retentionTtlMs: number

  private lastKnownTrack: MediaTrackSnapshot | null = null
  private lastKnownTrackAt = 0
  private lastActivePlayerId: string | undefined
  private lastActivePlayerName: string | undefined
  private inFlightProbe: Promise<MediaProbeResult> | null = null

  constructor(deps: MediaControlServiceDeps = {}) {
    this.platform = deps.platform ?? process.platform
    this.execFileFn = deps.execFileFn ?? defaultExecFile
    this.openExternalUrlFn = deps.openExternalUrl ?? defaultOpenExternalUrl
    this.externalProvider = deps.externalProvider
    this.now = deps.now ?? Date.now
    this.timeoutMs = deps.timeoutMs ?? MEDIA_EXEC_TIMEOUT_MS
    this.retentionTtlMs = deps.retentionTtlMs ?? MEDIA_DEFAULT_RETENTION_TTL_MS
  }

  getPlatform(): NodeJS.Platform {
    return this.platform
  }

  getRetainedTrack(): MediaTrackSnapshot | null {
    return this.lastKnownTrack
  }

  clearRetainedTrack(): void {
    this.lastKnownTrack = null
    this.lastKnownTrackAt = 0
  }

  dispose(): void {
    this.clearRetainedTrack()
    this.lastActivePlayerId = undefined
    this.lastActivePlayerName = undefined
    this.inFlightProbe = null
  }

  /**
   * Probes current playback state on the host OS (or injected external MediaRemote bridge).
   * Retains last known track + validated artwork in memory across pauses and hide/reopen cycles.
   */
  async probe(options: { forceRefresh?: boolean } = {}): Promise<MediaProbeResult> {
    if (!options.forceRefresh && this.inFlightProbe) {
      return await this.inFlightProbe
    }

    const run = this.executeProbe()
    this.inFlightProbe = run
    try {
      return await run
    } finally {
      if (this.inFlightProbe === run) {
        this.inFlightProbe = null
      }
    }
  }

  /**
   * Executes a media transport command (`play-pause`, `previous`, `next`, `open-player`).
   * Transport commands immediately re-probe playback state so updated title, artwork, and
   * playing state are returned together.
   */
  async executeCommand(command: MediaCommand): Promise<MediaCommandResult> {
    const targetPlayerId = this.lastActivePlayerId ?? this.lastKnownTrack?.playerId

    if (this.externalProvider?.executeCommand) {
      try {
        const externalRes = await this.externalProvider.executeCommand(command, targetPlayerId)
        if (externalRes !== null) {
          if (externalRes.ok && command !== 'open-player' && !externalRes.probe) {
            const refreshed = await this.probe({ forceRefresh: true })
            return { ...externalRes, probe: refreshed }
          }
          if (externalRes.probe) {
            return {
              ...externalRes,
              probe: this.reconcileProbeResult(externalRes.probe)
            }
          }
          return externalRes
        }
      } catch (error) {
        mediaLog.warn('External media session provider executeCommand failed', {
          meta: { platform: this.platform, command },
          error
        })
      }
    }

    if (this.platform === 'darwin') {
      return await this.executeDarwinCommand(command)
    }
    if (this.platform === 'win32') {
      return await this.executeWin32Command(command)
    }
    if (this.platform === 'linux') {
      return await this.executeLinuxCommand(command)
    }

    return {
      ok: false,
      code: 'UNSUPPORTED_PLATFORM',
      messageKey: 'corebox.widgets.unavailable.mediaUnsupportedPlatform'
    }
  }

  /**
   * Opens macOS Privacy & Security -> Automation settings when AppleEvent access is denied.
   */
  async openPrivacySettings(): Promise<{ ok: boolean; code?: string; messageKey?: string }> {
    if (this.platform !== 'darwin') {
      return {
        ok: false,
        code: 'UNSUPPORTED_PLATFORM',
        messageKey: 'corebox.widgets.unavailable.mediaUnsupportedPlatform'
      }
    }
    try {
      await this.openExternalUrlFn(MAC_AUTOMATION_PRIVACY_SETTINGS_URL)
      return {
        ok: true,
        messageKey: 'corebox.widgets.feedback.mediaPermissionOpened'
      }
    } catch {
      return {
        ok: false,
        code: 'OPEN_SETTINGS_FAILED',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }
  }

  private async executeProbe(): Promise<MediaProbeResult> {
    if (this.externalProvider) {
      try {
        const external = await this.externalProvider.probe()
        if (external !== null) {
          return this.reconcileProbeResult(external)
        }
      } catch (error) {
        mediaLog.warn('External media session provider probe failed', {
          meta: { platform: this.platform },
          error
        })
      }
    }

    let raw: ParsedOsMediaProbe
    if (this.platform === 'darwin') {
      raw = await this.probeDarwin()
    } else if (this.platform === 'win32') {
      raw = await this.probeWin32()
    } else if (this.platform === 'linux') {
      raw = await this.probeLinux()
    } else {
      raw = {
        status: 'unavailable',
        track: null,
        reasonCode: 'UNSUPPORTED_PLATFORM',
        reasonMessageKey: 'corebox.widgets.unavailable.mediaUnsupportedPlatform'
      }
    }

    return this.reconcileProbeResult({
      ...raw,
      updatedAt: this.now()
    })
  }

  /**
   * Applies strict sanitization and in-memory track/artwork retention rules.
   * Never retains stale tracks over hard host permission-denied or unavailable states.
   */
  private reconcileProbeResult(raw: MediaProbeResult): MediaProbeResult {
    const timestamp = Number.isFinite(raw.updatedAt) ? raw.updatedAt : this.now()

    if (raw.activePlayerId) {
      this.lastActivePlayerId = raw.activePlayerId
    }
    if (raw.activePlayerName) {
      this.lastActivePlayerName = raw.activePlayerName
    }

    if (raw.status === 'permission-required' || raw.status === 'unavailable') {
      this.clearRetainedTrack()
      return {
        ...raw,
        track: null,
        updatedAt: timestamp
      }
    }

    const normalizedTrack =
      raw.status === 'ready' && raw.track ? normalizeMediaTrack(raw.track) : null

    if (normalizedTrack) {
      // If the same track is paused and the player temporarily omits artwork, keep the validated in-memory cover.
      const preservedArtwork =
        !normalizedTrack.artworkUrl &&
        this.lastKnownTrack?.artworkUrl &&
        isSameTrackIdentity(this.lastKnownTrack, normalizedTrack)
          ? this.lastKnownTrack.artworkUrl
          : normalizedTrack.artworkUrl

      const merged: MediaTrackSnapshot = preservedArtwork
        ? { ...normalizedTrack, artworkUrl: preservedArtwork }
        : normalizedTrack

      this.lastKnownTrack = merged
      this.lastKnownTrackAt = timestamp
      if (merged.playerId) {
        this.lastActivePlayerId = merged.playerId
      }
      if (merged.appName) {
        this.lastActivePlayerName = merged.appName
      }

      return {
        status: 'ready',
        track: merged,
        retained: false,
        activePlayerId: this.lastActivePlayerId,
        activePlayerName: this.lastActivePlayerName,
        updatedAt: timestamp
      }
    }

    if (raw.status === 'empty' || raw.status === 'ready') {
      if (
        this.lastKnownTrack &&
        this.retentionTtlMs > 0 &&
        timestamp - this.lastKnownTrackAt <= this.retentionTtlMs
      ) {
        const retainedTrack: MediaTrackSnapshot = {
          ...this.lastKnownTrack,
          playing: false,
          state: 'paused'
        }
        return {
          status: 'ready',
          track: retainedTrack,
          retained: true,
          activePlayerId: raw.activePlayerId ?? retainedTrack.playerId ?? this.lastActivePlayerId,
          activePlayerName:
            raw.activePlayerName ?? retainedTrack.appName ?? this.lastActivePlayerName,
          updatedAt: timestamp
        }
      }
      this.clearRetainedTrack()
      if (!raw.activePlayerId) {
        this.lastActivePlayerId = undefined
        this.lastActivePlayerName = undefined
      }
      return {
        status: 'empty',
        track: null,
        activePlayerId: raw.activePlayerId,
        activePlayerName: raw.activePlayerName,
        updatedAt: timestamp
      }
    }

    return {
      status: 'degraded',
      track: null,
      reasonCode: raw.reasonCode ?? 'MEDIA_READ_FAILED',
      reasonMessageKey: raw.reasonMessageKey ?? 'corebox.widgets.degraded.mediaReadFailed',
      updatedAt: timestamp
    }
  }

  // ==================== macOS (darwin) ====================

  private async probeDarwin(): Promise<ParsedOsMediaProbe> {
    const preferredPlayer =
      this.lastKnownTrack?.playerId && ALLOWED_MAC_PLAYERS.has(this.lastKnownTrack.playerId)
        ? this.lastKnownTrack.playerId
        : ''

    const args = ['-l', 'JavaScript', '-e', MAC_MEDIA_PROBE_JXA_SCRIPT]
    if (preferredPlayer) {
      args.push(preferredPlayer)
    }

    try {
      const { stdout } = await this.execFileFn('osascript', args, {
        timeout: this.timeoutMs,
        maxBuffer: MEDIA_EXEC_MAX_BUFFER,
        killSignal: 'SIGTERM'
      })
      return parseMacMediaProbeOutput(stdout)
    } catch (error) {
      const details = extractErrorDetails(error)
      if (isMacAutomationPermissionError(`${details.stderr}\n${details.message}`)) {
        return {
          status: 'permission-required',
          track: null,
          reasonCode: 'MAC_AUTOMATION_PERMISSION_DENIED',
          reasonMessageKey: 'corebox.widgets.permission.mediaAutomationRequired'
        }
      }
      if (details.code === 'ENOENT') {
        return {
          status: 'unavailable',
          track: null,
          reasonCode: 'MAC_OSASCRIPT_UNAVAILABLE',
          reasonMessageKey: 'corebox.widgets.unavailable.mediaUnsupportedPlatform'
        }
      }
      return {
        status: 'degraded',
        track: null,
        reasonCode: details.timedOut ? 'MAC_MEDIA_PROBE_TIMEOUT' : 'MAC_MEDIA_READ_FAILED',
        reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
      }
    }
  }

  private async executeDarwinCommand(command: MediaCommand): Promise<MediaCommandResult> {
    let targetPlayer =
      this.lastActivePlayerId && ALLOWED_MAC_PLAYERS.has(this.lastActivePlayerId)
        ? this.lastActivePlayerId
        : this.lastKnownTrack?.playerId && ALLOWED_MAC_PLAYERS.has(this.lastKnownTrack.playerId)
          ? this.lastKnownTrack.playerId
          : undefined

    if (!targetPlayer) {
      const preProbe = await this.probe({ forceRefresh: true })
      if (preProbe.status === 'permission-required') {
        return {
          ok: false,
          code: preProbe.reasonCode ?? 'MAC_AUTOMATION_PERMISSION_DENIED',
          messageKey:
            preProbe.reasonMessageKey ?? 'corebox.widgets.permission.mediaAutomationRequired',
          probe: preProbe
        }
      }
      targetPlayer =
        preProbe.activePlayerId && ALLOWED_MAC_PLAYERS.has(preProbe.activePlayerId)
          ? preProbe.activePlayerId
          : undefined
    }

    if (!targetPlayer) {
      return {
        ok: false,
        code: 'NO_ACTIVE_PLAYER',
        messageKey: 'corebox.widgets.feedback.mediaNoActivePlayer'
      }
    }

    const runDarwinScript = async (
      player: string
    ): Promise<
      { ok: true } | { ok: false; code: string; messageKey: string; probe?: MediaProbeResult }
    > => {
      let stdout: string
      try {
        const res = await this.execFileFn(
          'osascript',
          ['-l', 'JavaScript', '-e', MAC_MEDIA_COMMAND_JXA_SCRIPT, player, command],
          {
            timeout: this.timeoutMs,
            maxBuffer: MEDIA_EXEC_MAX_BUFFER,
            killSignal: 'SIGTERM'
          }
        )
        stdout = res.stdout
      } catch (error) {
        const details = extractErrorDetails(error)
        if (isMacAutomationPermissionError(`${details.stderr}\n${details.message}`)) {
          const permProbe = this.reconcileProbeResult({
            status: 'permission-required',
            track: null,
            activePlayerId: player,
            activePlayerName: player,
            reasonCode: 'MAC_AUTOMATION_PERMISSION_DENIED',
            reasonMessageKey: 'corebox.widgets.permission.mediaAutomationRequired',
            updatedAt: this.now()
          })
          return {
            ok: false,
            code: 'MAC_AUTOMATION_PERMISSION_DENIED',
            messageKey: 'corebox.widgets.permission.mediaAutomationRequired',
            probe: permProbe
          }
        }
        return {
          ok: false,
          code: details.timedOut ? 'MAC_MEDIA_COMMAND_TIMEOUT' : 'MAC_MEDIA_COMMAND_FAILED',
          messageKey: 'corebox.widgets.feedback.actionFailed'
        }
      }

      let parsed: unknown = null
      try {
        parsed = JSON.parse(stdout.trim())
      } catch {
        parsed = null
      }

      if (!isRecord(parsed) || parsed.ok !== true) {
        const code =
          isRecord(parsed) && typeof parsed.code === 'string'
            ? parsed.code
            : 'MAC_MEDIA_COMMAND_FAILED'
        if (code === 'MAC_AUTOMATION_PERMISSION_DENIED') {
          const permProbe = this.reconcileProbeResult({
            status: 'permission-required',
            track: null,
            activePlayerId: player,
            activePlayerName: player,
            reasonCode: 'MAC_AUTOMATION_PERMISSION_DENIED',
            reasonMessageKey: 'corebox.widgets.permission.mediaAutomationRequired',
            updatedAt: this.now()
          })
          return {
            ok: false,
            code,
            messageKey: 'corebox.widgets.permission.mediaAutomationRequired',
            probe: permProbe
          }
        }
        return {
          ok: false,
          code,
          messageKey:
            code === 'NO_ACTIVE_PLAYER'
              ? 'corebox.widgets.feedback.mediaNoActivePlayer'
              : 'corebox.widgets.feedback.actionFailed'
        }
      }

      return { ok: true }
    }

    let execResult = await runDarwinScript(targetPlayer)
    if (!execResult.ok && execResult.code === 'NO_ACTIVE_PLAYER') {
      const reprobe = await this.probe({ forceRefresh: true })
      const fallbackPlayer =
        reprobe.activePlayerId &&
        ALLOWED_MAC_PLAYERS.has(reprobe.activePlayerId) &&
        reprobe.activePlayerId !== targetPlayer
          ? reprobe.activePlayerId
          : undefined
      if (fallbackPlayer) {
        execResult = await runDarwinScript(fallbackPlayer)
      }
    }

    if (!execResult.ok) {
      return execResult
    }

    if (command === 'open-player') {
      return {
        ok: true,
        messageKey: 'corebox.widgets.feedback.mediaPlayerOpened'
      }
    }

    const refreshed = await this.probe({ forceRefresh: true })
    return {
      ok: true,
      probe: refreshed
    }
  }

  // ==================== Windows (win32) ====================

  private async probeWin32(): Promise<ParsedOsMediaProbe> {
    try {
      const { stdout } = await this.execFileFn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          WIN_GSMTC_PROBE_SCRIPT
        ],
        {
          timeout: this.timeoutMs,
          maxBuffer: MEDIA_EXEC_MAX_BUFFER,
          killSignal: 'SIGTERM',
          windowsHide: true
        }
      )
      return parseWindowsMediaProbeOutput(stdout)
    } catch (error) {
      const details = extractErrorDetails(error)
      if (details.code === 'ENOENT') {
        return {
          status: 'unavailable',
          track: null,
          reasonCode: 'WIN_GSMTC_UNAVAILABLE',
          reasonMessageKey: 'corebox.widgets.unavailable.mediaWindowsUnavailable'
        }
      }
      return {
        status: 'degraded',
        track: null,
        reasonCode: details.timedOut ? 'WIN_GSMTC_TIMEOUT' : 'WIN_GSMTC_READ_FAILED',
        reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
      }
    }
  }

  private async executeWin32Command(command: MediaCommand): Promise<MediaCommandResult> {
    if (command === 'open-player') {
      const candidateAumid = this.lastActivePlayerId ?? this.lastKnownTrack?.playerId
      if (
        !candidateAumid ||
        !SAFE_WIN_AUMID_RE.test(candidateAumid) ||
        !candidateAumid.includes('!')
      ) {
        return {
          ok: false,
          code: 'OPEN_PLAYER_UNAVAILABLE',
          messageKey: 'corebox.widgets.feedback.actionUnavailable'
        }
      }
      try {
        await this.execFileFn('explorer.exe', [`shell:AppsFolder\\${candidateAumid}`], {
          timeout: this.timeoutMs,
          maxBuffer: MEDIA_EXEC_MAX_BUFFER,
          killSignal: 'SIGTERM',
          windowsHide: true
        })
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.mediaPlayerOpened'
        }
      } catch {
        return {
          ok: false,
          code: 'OPEN_PLAYER_FAILED',
          messageKey: 'corebox.widgets.feedback.actionFailed'
        }
      }
    }

    const targetAumid = this.lastActivePlayerId ?? this.lastKnownTrack?.playerId
    const env: NodeJS.ProcessEnv = { ...process.env }
    if (targetAumid) {
      env.TUFF_MEDIA_TARGET_AUMID = targetAumid
    } else {
      delete env.TUFF_MEDIA_TARGET_AUMID
    }

    const script = WIN_GSMTC_COMMAND_SCRIPTS[command]
    let stdout: string
    try {
      const res = await this.execFileFn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        {
          timeout: this.timeoutMs,
          maxBuffer: MEDIA_EXEC_MAX_BUFFER,
          killSignal: 'SIGTERM',
          windowsHide: true,
          env
        }
      )
      stdout = res.stdout
    } catch (error) {
      const details = extractErrorDetails(error)
      if (details.code === 'ENOENT') {
        return {
          ok: false,
          code: 'WIN_GSMTC_UNAVAILABLE',
          messageKey: 'corebox.widgets.unavailable.mediaWindowsUnavailable'
        }
      }
      return {
        ok: false,
        code: details.timedOut ? 'WIN_GSMTC_TIMEOUT' : 'WIN_GSMTC_COMMAND_FAILED',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    let parsed: unknown = null
    try {
      parsed = JSON.parse(stdout.trim())
    } catch {
      parsed = null
    }

    if (isRecord(parsed) && parsed.status === 'unavailable') {
      return {
        ok: false,
        code: 'WIN_GSMTC_UNAVAILABLE',
        messageKey: 'corebox.widgets.unavailable.mediaWindowsUnavailable'
      }
    }

    if (!isRecord(parsed) || parsed.ok !== true) {
      const code =
        isRecord(parsed) && typeof parsed.code === 'string'
          ? parsed.code
          : 'WIN_GSMTC_COMMAND_FAILED'
      return {
        ok: false,
        code,
        messageKey:
          code === 'NO_ACTIVE_PLAYER'
            ? 'corebox.widgets.feedback.mediaNoActivePlayer'
            : 'corebox.widgets.feedback.actionFailed'
      }
    }

    const refreshed = await this.probe({ forceRefresh: true })
    return {
      ok: true,
      probe: refreshed
    }
  }

  // ==================== Linux (MPRIS / playerctl) ====================

  private async probeLinux(): Promise<ParsedOsMediaProbe> {
    try {
      const { stdout } = await this.execFileFn(
        'playerctl',
        ['metadata', '--format', LINUX_PLAYERCTL_FORMAT],
        {
          timeout: this.timeoutMs,
          maxBuffer: MEDIA_EXEC_MAX_BUFFER,
          killSignal: 'SIGTERM'
        }
      )
      return parseLinuxPlayerctlOutput(stdout)
    } catch (error) {
      const details = extractErrorDetails(error)
      if (details.code === 'ENOENT') {
        return {
          status: 'unavailable',
          track: null,
          reasonCode: 'LINUX_PLAYERCTL_MISSING',
          reasonMessageKey: 'corebox.widgets.unavailable.mediaLinuxMissingPlayerctl'
        }
      }
      const combined = `${details.stderr}\n${details.message}`
      if (/no players found|no player could handle/i.test(combined)) {
        return {
          status: 'empty',
          track: null
        }
      }
      return {
        status: 'degraded',
        track: null,
        reasonCode: details.timedOut ? 'LINUX_MPRIS_TIMEOUT' : 'LINUX_MPRIS_READ_FAILED',
        reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed'
      }
    }
  }

  private async executeLinuxCommand(command: MediaCommand): Promise<MediaCommandResult> {
    const rawPlayer = this.lastActivePlayerId ?? this.lastKnownTrack?.playerId
    const safePlayer = rawPlayer && SAFE_MPRIS_PLAYER_RE.test(rawPlayer) ? rawPlayer : undefined

    if (command === 'open-player') {
      if (!safePlayer) {
        return {
          ok: false,
          code: 'NO_ACTIVE_PLAYER',
          messageKey: 'corebox.widgets.feedback.mediaNoActivePlayer'
        }
      }
      try {
        await this.execFileFn(
          'dbus-send',
          [
            '--session',
            '--type=method_call',
            `--dest=org.mpris.MediaPlayer2.${safePlayer}`,
            '/org/mpris/MediaPlayer2',
            'org.mpris.MediaPlayer2.Raise'
          ],
          {
            timeout: this.timeoutMs,
            maxBuffer: MEDIA_EXEC_MAX_BUFFER,
            killSignal: 'SIGTERM'
          }
        )
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.mediaPlayerOpened'
        }
      } catch (error) {
        const details = extractErrorDetails(error)
        return {
          ok: false,
          code: details.code === 'ENOENT' ? 'OPEN_PLAYER_UNAVAILABLE' : 'OPEN_PLAYER_FAILED',
          messageKey:
            details.code === 'ENOENT'
              ? 'corebox.widgets.feedback.actionUnavailable'
              : 'corebox.widgets.feedback.actionFailed'
        }
      }
    }

    const args = safePlayer ? ['--player', safePlayer, command] : [command]
    try {
      await this.execFileFn('playerctl', args, {
        timeout: this.timeoutMs,
        maxBuffer: MEDIA_EXEC_MAX_BUFFER,
        killSignal: 'SIGTERM'
      })
    } catch (error) {
      const details = extractErrorDetails(error)
      if (details.code === 'ENOENT') {
        return {
          ok: false,
          code: 'LINUX_PLAYERCTL_MISSING',
          messageKey: 'corebox.widgets.unavailable.mediaLinuxMissingPlayerctl'
        }
      }
      const combined = `${details.stderr}\n${details.message}`
      if (/no players found|no player could handle/i.test(combined)) {
        return {
          ok: false,
          code: 'NO_ACTIVE_PLAYER',
          messageKey: 'corebox.widgets.feedback.mediaNoActivePlayer'
        }
      }
      return {
        ok: false,
        code: details.timedOut ? 'LINUX_MPRIS_TIMEOUT' : 'LINUX_MPRIS_COMMAND_FAILED',
        messageKey: 'corebox.widgets.feedback.actionFailed'
      }
    }

    const refreshed = await this.probe({ forceRefresh: true })
    return {
      ok: true,
      probe: refreshed
    }
  }
}
