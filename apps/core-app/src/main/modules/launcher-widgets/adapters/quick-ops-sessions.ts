import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter,
  LauncherWidgetRuntimeContext,
  LauncherWidgetSessionBody,
  LauncherWidgetSnapshot
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  QuickOpsPomodoroMode,
  QuickOpsSession,
  QuickOpsSessionKind
} from '../../quick-ops/quick-ops-session-manager'
import { defineLauncherWidget } from '@talex-touch/utils/core-box/launcher-widgets'
import { quickOpsRuntime } from '../../quick-ops/quick-ops-runtime-host'
import {
  DEFAULT_KEEP_AWAKE_DURATION_MS,
  DEFAULT_POMODORO_DURATION_MS,
  DEFAULT_TIMER_EXTEND_DURATION_MS,
  getSessionDisplayDurationMs
} from '../../quick-ops/quick-ops-session-manager'

const EXTEND_FIVE_MINUTES_MS = DEFAULT_TIMER_EXTEND_DURATION_MS

export interface QuickOpsSessionsBackend {
  listSessions: () => QuickOpsSession[]
  startPomodoro: (
    durationMs?: number,
    mode?: QuickOpsPomodoroMode,
    breakDurationMs?: number,
    totalCycles?: number,
    longBreakDurationMs?: number,
    longBreakEveryCycles?: number
  ) => QuickOpsSession
  pausePomodoro: () => QuickOpsSession | null
  resumePomodoro: () => QuickOpsSession | null
  extendPomodoro: (durationMs: number) => QuickOpsSession | null
  stopPomodoro: (reason?: string) => boolean
  startTimer: (durationMs?: number) => QuickOpsSession
  pauseTimer: () => QuickOpsSession | null
  resumeTimer: () => QuickOpsSession | null
  extendTimer: (durationMs: number) => QuickOpsSession | null
  stopTimer: (reason?: string) => boolean
  startKeepAwake: (durationMs?: number) => QuickOpsSession
  extendKeepAwake: (durationMs: number) => QuickOpsSession | null
  stopKeepAwake: (reason?: string) => boolean
  startSystemAwake: (durationMs?: number) => QuickOpsSession
  extendSystemAwake: (durationMs: number) => QuickOpsSession | null
  stopSystemAwake: (reason?: string) => boolean
  pauseStopwatch: () => QuickOpsSession | null
  resumeStopwatch: () => QuickOpsSession | null
  resetStopwatch: (reason?: string) => boolean
}

export interface QuickOpsSessionsAdapterDeps {
  backend?: QuickOpsSessionsBackend
  now?: () => number
}

function formatClockDuration(durationMs: number): string {
  const totalSec = Math.max(0, Math.ceil(durationMs / 1000))
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function mapSessionKind(kind: QuickOpsSessionKind): LauncherWidgetSessionBody['sessionKind'] {
  if (kind === 'pomodoro') return 'pomodoro'
  if (kind === 'keep-awake' || kind === 'system-awake') return 'keep-awake'
  return 'timer'
}

function isTrackableSession(session: QuickOpsSession): boolean {
  return session.kind !== 'screen-clean'
}

function buildQuickOpsSnapshot(
  ctx: LauncherWidgetRuntimeContext,
  backend: QuickOpsSessionsBackend,
  timestamp: number
): LauncherWidgetSnapshot {
  const sessions = backend.listSessions().filter(isTrackableSession)
  if (sessions.length === 0) {
    return {
      cardId: ctx.cardId,
      widgetType: 'quick-ops-sessions',
      status: 'empty',
      updatedAt: timestamp,
      pageIndex: 0,
      pageCount: 1,
      body: {
        kind: 'session',
        sessionKind: 'idle',
        state: 'idle',
        timeText: formatClockDuration(DEFAULT_POMODORO_DURATION_MS),
        activeCount: 0,
        toggleActionId: 'start-pomodoro',
        tone: 'default'
      },
      primaryAction: {
        id: 'start-pomodoro',
        labelKey: 'corebox.widgets.actions.startPomodoro'
      },
      actions: [
        {
          id: 'start-pomodoro',
          labelKey: 'corebox.widgets.actions.startPomodoro',
          icon: 'i-ri-timer-flash-line'
        },
        {
          id: 'start-keep-awake',
          labelKey: 'corebox.widgets.actions.startKeepAwake',
          icon: 'i-ri-sun-line'
        }
      ]
    }
  }

  const pageCount = sessions.length
  const safePage = ((Math.floor(ctx.pageIndex) % pageCount) + pageCount) % pageCount
  const session = sessions[safePage]!
  const isPaused = Boolean(session.pausedAt)
  const displayMs = getSessionDisplayDurationMs(session)
  const totalMs = Math.max(1_000, session.durationMs || DEFAULT_POMODORO_DURATION_MS)
  const progress =
    session.kind === 'stopwatch' ? undefined : Math.max(0, Math.min(1, 1 - displayMs / totalMs))

  const canPauseResume =
    session.kind === 'pomodoro' || session.kind === 'timer' || session.kind === 'stopwatch'
  const canExtend =
    session.kind === 'pomodoro' ||
    session.kind === 'timer' ||
    session.kind === 'keep-awake' ||
    session.kind === 'system-awake'

  const primaryActionId = canPauseResume ? (isPaused ? 'resume' : 'pause') : 'stop'
  const primaryLabelKey =
    primaryActionId === 'pause'
      ? 'corebox.widgets.actions.pauseSession'
      : primaryActionId === 'resume'
        ? 'corebox.widgets.actions.resumeSession'
        : 'corebox.widgets.actions.stopSession'

  const phaseLabelKey =
    session.kind === 'pomodoro'
      ? session.pomodoro?.phase === 'break'
        ? 'corebox.widgets.labels.breakPhase'
        : 'corebox.widgets.labels.focusPhase'
      : isPaused
        ? 'corebox.widgets.labels.paused'
        : 'corebox.widgets.labels.running'

  const sessionPayload = { sessionId: session.id, kind: session.kind }
  const actions: LauncherWidgetActionDescriptor[] = []
  if (canPauseResume) {
    actions.push({
      id: isPaused ? 'resume' : 'pause',
      labelKey: isPaused
        ? 'corebox.widgets.actions.resumeSession'
        : 'corebox.widgets.actions.pauseSession',
      icon: isPaused ? 'i-ri-play-circle-line' : 'i-ri-pause-circle-line',
      payload: { ...sessionPayload }
    })
  }
  if (canExtend) {
    actions.push({
      id: 'extend-5m',
      labelKey: 'corebox.widgets.actions.extendSession5m',
      icon: 'i-ri-add-circle-line',
      payload: { ...sessionPayload }
    })
  }
  actions.push({
    id: 'stop',
    labelKey: 'corebox.widgets.actions.stopSession',
    icon: 'i-ri-stop-circle-line',
    destructive: true,
    payload: { ...sessionPayload }
  })
  if (!sessions.some((item) => item.kind === 'keep-awake')) {
    actions.push({
      id: 'start-keep-awake',
      labelKey: 'corebox.widgets.actions.startKeepAwake',
      icon: 'i-ri-sun-line'
    })
  }

  return {
    cardId: ctx.cardId,
    widgetType: 'quick-ops-sessions',
    status: 'ready',
    updatedAt: timestamp,
    pageIndex: safePage,
    pageCount,
    body: {
      kind: 'session',
      sessionId: session.id,
      sessionKind: mapSessionKind(session.kind),
      state: isPaused ? 'paused' : 'running',
      timeText: formatClockDuration(displayMs),
      phaseLabelKey,
      ...(progress !== undefined ? { progress } : {}),
      activeCount: sessions.length,
      toggleActionId: primaryActionId,
      tone: isPaused ? 'warning' : session.pomodoro?.phase === 'break' ? 'success' : 'primary'
    },
    primaryAction: {
      id: primaryActionId,
      labelKey: primaryLabelKey,
      payload: { ...sessionPayload }
    },
    actions
  }
}

function stopSessionByKind(backend: QuickOpsSessionsBackend, kind: QuickOpsSessionKind): boolean {
  switch (kind) {
    case 'pomodoro':
      return backend.stopPomodoro('launcher-widget')
    case 'timer':
      return backend.stopTimer('launcher-widget')
    case 'keep-awake':
      return backend.stopKeepAwake('launcher-widget')
    case 'system-awake':
      return backend.stopSystemAwake('launcher-widget')
    case 'stopwatch':
      return backend.resetStopwatch('launcher-widget')
    default:
      return false
  }
}

export function createQuickOpsSessionsAdapter(
  deps: QuickOpsSessionsAdapterDeps = {}
): LauncherWidgetAdapter<'quick-ops-sessions'> {
  const backend: QuickOpsSessionsBackend = deps.backend ?? quickOpsRuntime
  const now = deps.now ?? Date.now

  return defineLauncherWidget({
    widgetType: 'quick-ops-sessions',
    readSnapshot(ctx) {
      return buildQuickOpsSnapshot(ctx, backend, now())
    },
    invokeAction(ctx, actionId, payload) {
      const sessions = backend.listSessions().filter(isTrackableSession)
      const requestedSessionId =
        typeof payload?.sessionId === 'string' && payload.sessionId.trim()
          ? payload.sessionId.trim()
          : undefined
      const requestedKind =
        typeof payload?.kind === 'string' ? (payload.kind as QuickOpsSessionKind) : undefined
      const pageIdx =
        sessions.length > 0 ? Math.abs(Math.floor(ctx.pageIndex)) % sessions.length : 0

      let target: QuickOpsSession | undefined
      if (requestedSessionId) {
        target = sessions.find((item) => item.id === requestedSessionId)
        if (target && requestedKind && target.kind !== requestedKind) {
          target = undefined
        }
      } else {
        target =
          (requestedKind ? sessions.find((item) => item.kind === requestedKind) : undefined) ??
          sessions[pageIdx]
      }

      if (actionId === 'start-pomodoro') {
        backend.startPomodoro(DEFAULT_POMODORO_DURATION_MS)
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.sessionStarted',
          snapshot: buildQuickOpsSnapshot(ctx, backend, now())
        }
      }

      if (actionId === 'start-keep-awake') {
        backend.startKeepAwake(DEFAULT_KEEP_AWAKE_DURATION_MS)
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.sessionStarted',
          snapshot: buildQuickOpsSnapshot(ctx, backend, now())
        }
      }

      if (!target) {
        return {
          ok: false,
          code: requestedSessionId ? 'SESSION_NOT_FOUND' : 'NO_ACTIVE_SESSION',
          messageKey: 'corebox.widgets.feedback.actionUnavailable',
          snapshot: buildQuickOpsSnapshot(ctx, backend, now())
        }
      }

      if (actionId === 'pause') {
        const paused =
          target.kind === 'pomodoro'
            ? backend.pausePomodoro()
            : target.kind === 'timer'
              ? backend.pauseTimer()
              : target.kind === 'stopwatch'
                ? backend.pauseStopwatch()
                : null
        if (!paused || paused.id !== target.id) {
          return {
            ok: false,
            code: 'PAUSE_UNAVAILABLE',
            messageKey: 'corebox.widgets.feedback.actionUnavailable'
          }
        }
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.sessionPaused',
          snapshot: buildQuickOpsSnapshot(ctx, backend, now())
        }
      }

      if (actionId === 'resume') {
        const resumed =
          target.kind === 'pomodoro'
            ? backend.resumePomodoro()
            : target.kind === 'timer'
              ? backend.resumeTimer()
              : target.kind === 'stopwatch'
                ? backend.resumeStopwatch()
                : null
        if (!resumed || resumed.id !== target.id) {
          return {
            ok: false,
            code: 'RESUME_UNAVAILABLE',
            messageKey: 'corebox.widgets.feedback.actionUnavailable'
          }
        }
        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.sessionResumed',
          snapshot: buildQuickOpsSnapshot(ctx, backend, now())
        }
      }

      if (actionId === 'extend-5m') {
        let extended: QuickOpsSession | null = null
        if (target.kind === 'timer') {
          extended = backend.extendTimer(EXTEND_FIVE_MINUTES_MS)
        } else if (target.kind === 'pomodoro') {
          extended = backend.extendPomodoro(EXTEND_FIVE_MINUTES_MS)
        } else if (target.kind === 'keep-awake') {
          extended = backend.extendKeepAwake(EXTEND_FIVE_MINUTES_MS)
        } else if (target.kind === 'system-awake') {
          extended = backend.extendSystemAwake(EXTEND_FIVE_MINUTES_MS)
        } else {
          return {
            ok: false,
            code: 'EXTEND_UNAVAILABLE',
            messageKey: 'corebox.widgets.feedback.actionUnavailable'
          }
        }

        if (!extended || extended.id !== target.id) {
          return {
            ok: false,
            code: 'EXTEND_FAILED',
            messageKey: 'corebox.widgets.feedback.actionUnavailable',
            snapshot: buildQuickOpsSnapshot(ctx, backend, now())
          }
        }

        return {
          ok: true,
          messageKey: 'corebox.widgets.feedback.sessionExtended',
          snapshot: buildQuickOpsSnapshot(ctx, backend, now())
        }
      }

      if (actionId === 'stop') {
        const stopped = stopSessionByKind(backend, target.kind)
        return stopped
          ? {
              ok: true,
              messageKey: 'corebox.widgets.feedback.sessionStopped',
              snapshot: buildQuickOpsSnapshot(ctx, backend, now())
            }
          : {
              ok: false,
              code: 'STOP_FAILED',
              messageKey: 'corebox.widgets.feedback.actionFailed'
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
