import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import type { LauncherWidgetNavigator } from '../host-navigation'
import type { LauncherWidgetLocalConfigStore } from '../local-widget-config-store'
import type { FlightLookupResult, FlightService } from '../services/flight-service'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'
import { clipboard, shell } from 'electron'
import { openValidatedExternalUrl } from '../../../../utils/external-url-policy'
import { buildFlightTrackerWebUrl } from '../services/flight-service'

export interface FlightTrackerAdapterDeps {
  localConfigStore: LauncherWidgetLocalConfigStore
  flightService: FlightService
  navigator: LauncherWidgetNavigator
  writeClipboardText?: (text: string) => void
  openExternal?: (url: string) => Promise<void>
  now?: () => number
}

function buildFlightActions(flightNumber: string): LauncherWidgetActionDescriptor[] {
  return [
    {
      id: 'open-tracker',
      labelKey: 'corebox.widgets.actions.openFlightTracker',
      labelParams: { flight: flightNumber },
      icon: 'i-ri-external-link-line'
    },
    {
      id: 'copy-flight-number',
      labelKey: 'corebox.widgets.actions.copyFlightNumber',
      labelParams: { flight: flightNumber },
      icon: 'i-ri-file-copy-line'
    },
    {
      id: 'refresh',
      labelKey: 'corebox.widgets.actions.refresh',
      icon: 'i-ri-refresh-line'
    },
    {
      id: 'configure-flight',
      labelKey: 'corebox.widgets.actions.configureFlight',
      icon: 'i-ri-flight-takeoff-line'
    }
  ]
}

function buildFlightLookupSnapshot(params: {
  cardId: string
  flightNumber: string
  lookup: FlightLookupResult
  updatedAt: number
}): LauncherWidgetSnapshot {
  const { cardId, flightNumber, lookup, updatedAt } = params
  const actions = buildFlightActions(flightNumber)
  const primaryAction = {
    id: 'open-tracker',
    labelKey: 'corebox.widgets.actions.openFlightTracker',
    labelParams: { flight: flightNumber }
  }

  if (lookup.kind === 'found') {
    const data = lookup.data
    return {
      cardId,
      widgetType: 'flight-tracker',
      source: 'builtin',
      status: 'ready',
      updatedAt,
      body: {
        kind: 'flight',
        flightNumber: data.flightNumber,
        originCode: data.originCode,
        destinationCode: data.destinationCode,
        ...(data.originTimeText ? { originTimeText: data.originTimeText } : {}),
        ...(data.destinationTimeText ? { destinationTimeText: data.destinationTimeText } : {}),
        statusKey: data.statusKey,
        ...(data.gate ? { gate: data.gate } : {}),
        ...(data.terminal ? { terminal: data.terminal } : {}),
        ...(data.etaText ? { etaText: data.etaText } : {}),
        ...(data.remainingText ? { remainingText: data.remainingText } : {}),
        ...(data.progress !== undefined ? { progress: data.progress } : {}),
        tone: data.tone
      },
      primaryAction,
      actions
    }
  }

  if (lookup.kind === 'not-found') {
    const base = createStatusWidgetSnapshot({
      cardId,
      widgetType: 'flight-tracker',
      source: 'builtin',
      status: 'empty',
      reasonCode: 'FLIGHT_NOT_FOUND',
      reasonMessageKey: 'corebox.widgets.empty.flightNotFound',
      reasonMessageParams: { flight: flightNumber },
      title: flightNumber,
      icon: 'i-ri-flight-takeoff-line',
      ctaActionId: 'open-tracker',
      updatedAt
    })
    return {
      ...base,
      body:
        base.body.kind === 'status'
          ? { ...base.body, title: flightNumber, ctaLabel: 'FlightAware' }
          : base.body,
      primaryAction,
      actions
    }
  }

  // Honest fail-closed status when feed is unconfigured or unreachable — NEVER fabricate mock flights.
  const reasonMessageKey =
    lookup.reasonCode === 'FLIGHT_FEED_UNCONFIGURED'
      ? 'corebox.widgets.unavailable.flightFeedUnconfigured'
      : 'corebox.widgets.unavailable.flightFeedUnavailable'

  const base = createStatusWidgetSnapshot({
    cardId,
    widgetType: 'flight-tracker',
    source: 'builtin',
    status: 'unavailable',
    reasonCode: lookup.reasonCode,
    reasonMessageKey,
    reasonMessageParams: { flight: flightNumber },
    title: flightNumber,
    icon: 'i-ri-flight-takeoff-line',
    ctaActionId: 'open-tracker',
    updatedAt
  })

  return {
    ...base,
    body:
      base.body.kind === 'status'
        ? { ...base.body, title: flightNumber, ctaLabel: 'FlightAware' }
        : base.body,
    primaryAction,
    actions
  }
}

export function createFlightTrackerAdapter(
  deps: FlightTrackerAdapterDeps
): LauncherWidgetAdapter<'flight-tracker'> {
  const now = deps.now ?? Date.now
  const writeClipboardText = deps.writeClipboardText ?? ((text) => clipboard.writeText(text))
  const openExternal = deps.openExternal ?? ((url) => shell.openExternal(url))

  return defineLauncherWidget<'flight-tracker'>({
    widgetType: 'flight-tracker',
    checkAvailability() {
      return { availability: 'available' }
    },
    async readSnapshot(ctx) {
      const timestamp = now()
      const flightConfig = deps.localConfigStore.read().flight

      if (!flightConfig) {
        const snapshot = createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'flight-tracker',
          source: 'builtin',
          status: 'empty',
          reasonCode: 'FLIGHT_NOT_CONFIGURED',
          reasonMessageKey: 'corebox.widgets.empty.flightUnconfigured',
          icon: 'i-ri-flight-takeoff-line',
          ctaActionId: 'configure-flight',
          ctaLabelKey: 'corebox.widgets.actions.configureFlight',
          updatedAt: timestamp
        })
        return {
          ...snapshot,
          actions: [
            {
              id: 'configure-flight',
              labelKey: 'corebox.widgets.actions.configureFlight',
              icon: 'i-ri-flight-takeoff-line'
            }
          ]
        }
      }

      const lookup = await deps.flightService.lookupFlight(flightConfig, { signal: ctx.signal })
      return buildFlightLookupSnapshot({
        cardId: ctx.cardId,
        flightNumber: flightConfig.flightNumber,
        lookup,
        updatedAt: timestamp
      })
    },
    async invokeAction(ctx, actionId) {
      const timestamp = now()

      if (actionId === 'configure-flight') {
        const opened = deps.navigator.openManageWidgets()
        return opened
          ? { ok: true, closeCoreBox: true }
          : {
              ok: false,
              code: 'WINDOW_UNAVAILABLE',
              messageKey: 'corebox.widgets.feedback.windowUnavailable'
            }
      }

      const flightConfig = deps.localConfigStore.read().flight
      if (!flightConfig) {
        return {
          ok: false,
          code: 'FLIGHT_NOT_CONFIGURED',
          messageKey: 'corebox.widgets.empty.flightUnconfigured'
        }
      }

      if (actionId === 'open-tracker') {
        const url = buildFlightTrackerWebUrl(flightConfig.flightNumber)
        if (!url) {
          return {
            ok: false,
            code: 'INVALID_FLIGHT_NUMBER',
            messageKey: 'corebox.widgets.feedback.invalidFlightNumber'
          }
        }
        try {
          const decision = await openValidatedExternalUrl(url, { opener: openExternal })
          if (!decision.allowed) {
            return {
              ok: false,
              code: 'OPEN_TRACKER_BLOCKED',
              messageKey: 'corebox.widgets.feedback.actionFailed'
            }
          }
          return { ok: true, closeCoreBox: true }
        } catch {
          return {
            ok: false,
            code: 'OPEN_TRACKER_FAILED',
            messageKey: 'corebox.widgets.feedback.actionFailed'
          }
        }
      }

      if (actionId === 'copy-flight-number') {
        writeClipboardText(flightConfig.flightNumber)
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.copied'
        }
      }

      if (actionId === 'refresh') {
        const lookup = await deps.flightService.lookupFlight(flightConfig, {
          forceRefresh: true,
          signal: ctx.signal
        })
        const snapshot = buildFlightLookupSnapshot({
          cardId: ctx.cardId,
          flightNumber: flightConfig.flightNumber,
          lookup,
          updatedAt: timestamp
        })

        if (lookup.rateLimited) {
          return {
            ok: false,
            code: 'FLIGHT_REFRESH_RATE_LIMITED',
            messageKey: 'corebox.widgets.feedback.rateLimited',
            snapshot
          }
        }

        if (lookup.kind === 'unavailable') {
          return {
            ok: false,
            code: lookup.reasonCode,
            messageKey:
              lookup.reasonCode === 'FLIGHT_FEED_UNCONFIGURED'
                ? 'corebox.widgets.unavailable.flightFeedUnconfigured'
                : 'corebox.widgets.unavailable.flightFeedUnavailable',
            messageParams: { flight: flightConfig.flightNumber },
            snapshot
          }
        }

        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.refreshed',
          snapshot
        }
      }

      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable'
      }
    }
  })
}
