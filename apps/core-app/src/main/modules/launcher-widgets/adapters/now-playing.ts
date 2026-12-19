import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter,
  LauncherWidgetMediaBody,
  LauncherWidgetRuntimeContext,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  MediaCommand,
  MediaCommandResult,
  MediaControlServiceDeps,
  MediaProbeResult
} from '../services/media-control-service'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'
import { MediaControlService, normalizeMediaTrack } from '../services/media-control-service'

export const NOW_PLAYING_REFRESH_INTERVAL_MS = 3_000

export interface NowPlayingBackend {
  probe: (options?: { forceRefresh?: boolean }) => Promise<MediaProbeResult>
  executeCommand: (command: MediaCommand) => Promise<MediaCommandResult>
  openPrivacySettings: () => Promise<{ ok: boolean; code?: string; messageKey?: string }>
  dispose?: () => void
}

export interface NowPlayingAdapterDeps {
  service?: NowPlayingBackend
  serviceDeps?: MediaControlServiceDeps
  now?: () => number
}

function buildRefreshAction(): LauncherWidgetActionDescriptor {
  return {
    id: 'refresh',
    labelKey: 'corebox.widgets.actions.refresh',
    icon: 'i-ri-refresh-line'
  }
}

function buildOpenPlayerAction(): LauncherWidgetActionDescriptor {
  return {
    id: 'open-player',
    labelKey: 'corebox.widgets.actions.openPlayer',
    icon: 'i-ri-external-link-line'
  }
}

function buildNowPlayingSnapshot(
  ctx: LauncherWidgetRuntimeContext,
  probe: MediaProbeResult,
  fallbackTimestamp: number
): LauncherWidgetSnapshot {
  const updatedAt = Number.isFinite(probe.updatedAt) ? probe.updatedAt : fallbackTimestamp

  if (probe.status === 'permission-required') {
    const base = createStatusWidgetSnapshot({
      cardId: ctx.cardId,
      widgetType: 'now-playing',
      source: 'builtin',
      status: 'permission-required',
      reasonCode: probe.reasonCode ?? 'MAC_AUTOMATION_PERMISSION_DENIED',
      reasonMessageKey:
        probe.reasonMessageKey ?? 'corebox.widgets.permission.mediaAutomationRequired',
      icon: 'i-ri-lock-line',
      ctaActionId: 'open-media-permission',
      ctaLabelKey: 'corebox.widgets.actions.openMediaPermission',
      updatedAt
    })
    return {
      ...base,
      actions: [
        {
          id: 'open-media-permission',
          labelKey: 'corebox.widgets.actions.openMediaPermission',
          icon: 'i-ri-shield-keyhole-line'
        },
        buildRefreshAction()
      ]
    }
  }

  if (probe.status === 'unavailable') {
    const base = createStatusWidgetSnapshot({
      cardId: ctx.cardId,
      widgetType: 'now-playing',
      source: 'builtin',
      status: 'unavailable',
      reasonCode: probe.reasonCode ?? 'MEDIA_UNAVAILABLE',
      reasonMessageKey:
        probe.reasonMessageKey ?? 'corebox.widgets.unavailable.mediaUnsupportedPlatform',
      icon: 'i-ri-music-2-line',
      ctaActionId: 'refresh',
      ctaLabelKey: 'corebox.widgets.actions.refresh',
      updatedAt
    })
    return {
      ...base,
      actions: [buildRefreshAction()]
    }
  }

  if (probe.status === 'degraded') {
    const base = createStatusWidgetSnapshot({
      cardId: ctx.cardId,
      widgetType: 'now-playing',
      source: 'builtin',
      status: 'degraded',
      reasonCode: probe.reasonCode ?? 'MEDIA_READ_FAILED',
      reasonMessageKey: probe.reasonMessageKey ?? 'corebox.widgets.degraded.mediaReadFailed',
      ctaActionId: 'refresh',
      ctaLabelKey: 'corebox.widgets.actions.refresh',
      updatedAt
    })
    return {
      ...base,
      actions: [buildRefreshAction()]
    }
  }

  const track = probe.status === 'ready' && probe.track ? normalizeMediaTrack(probe.track) : null
  if (!track) {
    const base = createStatusWidgetSnapshot({
      cardId: ctx.cardId,
      widgetType: 'now-playing',
      source: 'builtin',
      status: 'empty',
      reasonCode: 'NOTHING_PLAYING',
      reasonMessageKey: 'corebox.widgets.body.nothingPlaying',
      icon: 'i-ri-music-2-line',
      ctaActionId: 'refresh',
      ctaLabelKey: 'corebox.widgets.actions.refresh',
      updatedAt
    })
    return {
      ...base,
      actions: [...(probe.activePlayerId ? [buildOpenPlayerAction()] : []), buildRefreshAction()]
    }
  }

  const body: LauncherWidgetMediaBody = {
    kind: 'media',
    playing: track.playing,
    title: track.title,
    ...(track.artist ? { artist: track.artist } : {}),
    ...(track.album ? { album: track.album } : {}),
    ...(track.appName ? { appName: track.appName } : {}),
    ...(track.artworkUrl ? { artworkUrl: track.artworkUrl } : {}),
    ...(track.progress !== undefined ? { progress: track.progress } : {}),
    ...(track.positionSec !== undefined ? { positionSec: track.positionSec } : {}),
    ...(track.durationSec !== undefined ? { durationSec: track.durationSec } : {}),
    ...(track.canPrevious !== undefined ? { canPrevious: track.canPrevious } : {}),
    ...(track.canNext !== undefined ? { canNext: track.canNext } : {})
  }

  const toggleLabelKey = track.playing
    ? 'corebox.widgets.actions.pauseMedia'
    : 'corebox.widgets.actions.playMedia'
  const toggleIcon = track.playing ? 'i-ri-pause-fill' : 'i-ri-play-fill'

  const actions: LauncherWidgetActionDescriptor[] = [
    {
      id: 'toggle-play-pause',
      labelKey: toggleLabelKey,
      icon: toggleIcon
    },
    {
      id: 'previous-track',
      labelKey: 'corebox.widgets.actions.previousTrack',
      icon: 'i-ri-skip-back-line',
      ...(track.canPrevious === false ? { disabled: true } : {})
    },
    {
      id: 'next-track',
      labelKey: 'corebox.widgets.actions.nextTrack',
      icon: 'i-ri-skip-forward-line',
      ...(track.canNext === false ? { disabled: true } : {})
    },
    buildOpenPlayerAction(),
    buildRefreshAction()
  ]

  return {
    cardId: ctx.cardId,
    widgetType: 'now-playing',
    source: 'builtin',
    status: 'ready',
    updatedAt,
    body,
    primaryAction: {
      id: 'toggle-play-pause',
      labelKey: toggleLabelKey
    },
    actions
  }
}

export function createNowPlayingAdapter(
  deps: NowPlayingAdapterDeps = {}
): LauncherWidgetAdapter<'now-playing'> {
  const now = deps.now ?? Date.now
  const service: NowPlayingBackend =
    deps.service ??
    new MediaControlService({
      ...deps.serviceDeps,
      ...(deps.now && !deps.serviceDeps?.now ? { now: deps.now } : {})
    })

  return defineLauncherWidget({
    widgetType: 'now-playing',
    refreshIntervalMs: NOW_PLAYING_REFRESH_INTERVAL_MS,
    checkAvailability(platform) {
      if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') {
        return {
          availability: 'unsupported',
          reasonKey: 'corebox.widgets.unavailable.mediaUnsupportedPlatform'
        }
      }
      return { availability: 'available' }
    },
    async readSnapshot(ctx) {
      const timestamp = now()
      let probe: MediaProbeResult
      try {
        probe = await service.probe()
      } catch {
        return {
          ...createStatusWidgetSnapshot({
            cardId: ctx.cardId,
            widgetType: 'now-playing',
            source: 'builtin',
            status: 'degraded',
            reasonCode: 'MEDIA_READ_FAILED',
            reasonMessageKey: 'corebox.widgets.degraded.mediaReadFailed',
            ctaActionId: 'refresh',
            ctaLabelKey: 'corebox.widgets.actions.refresh',
            updatedAt: timestamp
          }),
          actions: [buildRefreshAction()]
        }
      }
      return buildNowPlayingSnapshot(ctx, probe, timestamp)
    },
    async invokeAction(ctx, actionId) {
      const timestamp = now()

      if (actionId === 'toggle-play-pause') {
        const result = await service.executeCommand('play-pause')
        if (!result.ok) {
          return {
            ok: false,
            code: result.code ?? 'MEDIA_COMMAND_FAILED',
            messageKey: result.messageKey ?? 'corebox.widgets.feedback.actionFailed',
            ...(result.probe
              ? { snapshot: buildNowPlayingSnapshot(ctx, result.probe, timestamp) }
              : {})
          }
        }
        const refreshed = result.probe ?? (await service.probe({ forceRefresh: true }))
        const snapshot = buildNowPlayingSnapshot(ctx, refreshed, timestamp)
        const isPlaying = snapshot.body.kind === 'media' && snapshot.body.playing
        return {
          ok: true,
          messageKey: isPlaying
            ? 'corebox.widgets.feedback.mediaPlaying'
            : 'corebox.widgets.feedback.mediaPaused',
          snapshot
        }
      }

      if (actionId === 'previous-track' || actionId === 'next-track') {
        const command: MediaCommand = actionId === 'previous-track' ? 'previous' : 'next'
        const result = await service.executeCommand(command)
        if (!result.ok) {
          return {
            ok: false,
            code: result.code ?? 'MEDIA_COMMAND_FAILED',
            messageKey: result.messageKey ?? 'corebox.widgets.feedback.actionFailed',
            ...(result.probe
              ? { snapshot: buildNowPlayingSnapshot(ctx, result.probe, timestamp) }
              : {})
          }
        }
        const refreshed = result.probe ?? (await service.probe({ forceRefresh: true }))
        return {
          ok: true,
          messageKey:
            actionId === 'previous-track'
              ? 'corebox.widgets.feedback.mediaPreviousTrack'
              : 'corebox.widgets.feedback.mediaNextTrack',
          snapshot: buildNowPlayingSnapshot(ctx, refreshed, timestamp)
        }
      }

      if (actionId === 'open-player') {
        const result = await service.executeCommand('open-player')
        if (!result.ok) {
          return {
            ok: false,
            code: result.code ?? 'OPEN_PLAYER_FAILED',
            messageKey: result.messageKey ?? 'corebox.widgets.feedback.mediaNoActivePlayer',
            ...(result.probe
              ? { snapshot: buildNowPlayingSnapshot(ctx, result.probe, timestamp) }
              : {})
          }
        }
        return {
          ok: true,
          closeCoreBox: true,
          messageKey: result.messageKey ?? 'corebox.widgets.feedback.mediaPlayerOpened'
        }
      }

      if (actionId === 'open-media-permission') {
        const result = await service.openPrivacySettings()
        if (!result.ok) {
          return {
            ok: false,
            code: result.code ?? 'OPEN_SETTINGS_FAILED',
            messageKey: result.messageKey ?? 'corebox.widgets.feedback.actionFailed'
          }
        }
        return {
          ok: true,
          closeCoreBox: true,
          messageKey: result.messageKey ?? 'corebox.widgets.feedback.mediaPermissionOpened'
        }
      }

      if (actionId === 'refresh') {
        const refreshed = await service.probe({ forceRefresh: true })
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.refreshed',
          snapshot: buildNowPlayingSnapshot(ctx, refreshed, timestamp)
        }
      }

      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    },
    dispose() {
      service.dispose?.()
    }
  })
}
