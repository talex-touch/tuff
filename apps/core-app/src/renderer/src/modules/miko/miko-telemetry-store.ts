/**
 * L067 & L070: Reactive Miko Companion Telemetry Store, 7-level deterministic priority
 * pose resolver, docked companion layout selector, and 0-Hz event-driven Proactive Nudge Queue.
 *
 * Strictly zero background `setInterval` timers — updates occur purely reactively when
 * orchestration, Human Inbox, Tuffer IM, or MikoBot events arrive.
 */

import type { MikoState } from '@talex-touch/tuffex-ai/miko'
import { computed, reactive, ref, type Ref } from 'vue'

export type MikoTelemetryPose =
  | 'error'
  | 'dizzy'
  | 'alert'
  | 'hacking'
  | 'juggle'
  | 'writing'
  | 'thinking'
  | 'celebrate'
  | 'peeking'
  | 'listening'
  | 'speaking'
  | 'sit'
  | 'sleep'

export interface MikoInboxSummaryItem {
  id: string
  title: string
  kind: 'permission_approval' | 'human_question' | 'budget_escalation'
  sessionTitle?: string
}

export interface MikoCompanionTelemetry {
  workingCount: number
  waitingHumanCount: number
  pendingInboxCount: number
  pendingInboxPreview: readonly MikoInboxSummaryItem[]
  errorCount: number
  reconciliationCount: number
  repeatedErrorCount?: number
  recentImPulseAt: number
  lastWaveCompletedAt: number
  tufferConnected: boolean
  tufferPaused: boolean
  mikobotConnected: boolean
  activeWorkerNames: readonly string[]
  voiceMode?: 'idle' | 'listening' | 'thinking' | 'speaking'
  voiceCaption?: string
}

export interface MikoTelemetryResolution {
  priorityLevel: 1 | 2 | 3 | 4 | 5 | 6 | 7
  pose: MikoTelemetryPose
  mikoState: MikoState
  badgeCount: number
  badgeVariant: 'error' | 'warning' | 'primary' | null
  reason:
    | 'error_or_reconciliation'
    | 'pending_inbox'
    | 'multi_worker_parallel'
    | 'single_worker_active'
    | 'voice_active'
    | 'wave_completed'
    | 'im_pulse'
    | 'idle'
}

export const WAVE_CELEBRATE_WINDOW_MS = 3_000
export const IM_PULSE_WINDOW_MS = 2_500

export function createEmptyMikoTelemetry(): MikoCompanionTelemetry {
  return {
    workingCount: 0,
    waitingHumanCount: 0,
    pendingInboxCount: 0,
    pendingInboxPreview: [],
    errorCount: 0,
    reconciliationCount: 0,
    repeatedErrorCount: 0,
    recentImPulseAt: 0,
    lastWaveCompletedAt: 0,
    tufferConnected: false,
    tufferPaused: false,
    mikobotConnected: false,
    activeWorkerNames: [],
    voiceMode: 'idle',
    voiceCaption: ''
  }
}

/**
 * Deterministic 7-level priority pose mapper (L067):
 * 1. errorCount > 0 || reconciliationCount > 0 -> error / dizzy
 * 2. pendingInboxCount > 0 -> alert + unread badge
 * 3. workingCount >= 2 -> hacking / juggle (multi-worker coding)
 * 4. voice active OR workingCount === 1 || waitingHumanCount > 0 -> listening/speaking/writing/thinking
 * 5. wave completed within 3s -> celebrate
 * 6. recent Tuffer/MikoBot IM pulse within 2.5s -> peeking
 * 7. idle -> sit
 */
export function resolveMikoTelemetryPose(
  telemetry: MikoCompanionTelemetry,
  nowMs: number = Date.now()
): MikoTelemetryResolution {
  if (telemetry.errorCount > 0 || telemetry.reconciliationCount > 0) {
    const totalFaults = telemetry.errorCount + telemetry.reconciliationCount
    const isDizzy = (telemetry.repeatedErrorCount ?? 0) >= 2
    return {
      priorityLevel: 1,
      pose: isDizzy ? 'dizzy' : 'error',
      mikoState: isDizzy ? 'dizzy' : 'error',
      badgeCount: totalFaults,
      badgeVariant: 'error',
      reason: 'error_or_reconciliation'
    }
  }

  if (telemetry.pendingInboxCount > 0) {
    return {
      priorityLevel: 2,
      pose: 'alert',
      mikoState: 'alert',
      badgeCount: telemetry.pendingInboxCount,
      badgeVariant: 'warning',
      reason: 'pending_inbox'
    }
  }

  if (telemetry.voiceMode === 'listening' || telemetry.voiceMode === 'speaking') {
    const listening = telemetry.voiceMode === 'listening'
    return {
      priorityLevel: 4,
      pose: listening ? 'listening' : 'speaking',
      mikoState: listening ? 'curious' : 'cheering',
      badgeCount: 0,
      badgeVariant: 'primary',
      reason: 'voice_active'
    }
  }

  if (telemetry.workingCount >= 2) {
    const pose: MikoTelemetryPose = telemetry.workingCount >= 3 ? 'juggle' : 'hacking'
    return {
      priorityLevel: 3,
      pose,
      mikoState: pose === 'juggle' ? 'juggling' : 'hacking',
      badgeCount: telemetry.workingCount,
      badgeVariant: 'primary',
      reason: 'multi_worker_parallel'
    }
  }

  if (telemetry.workingCount === 1 || telemetry.waitingHumanCount > 0) {
    const thinking = telemetry.waitingHumanCount > 0 && telemetry.workingCount === 0
    return {
      priorityLevel: 4,
      pose: thinking ? 'thinking' : 'writing',
      mikoState: thinking ? 'thinking' : 'working',
      badgeCount: telemetry.workingCount > 0 ? 1 : 0,
      badgeVariant: telemetry.workingCount > 0 ? 'primary' : null,
      reason: 'single_worker_active'
    }
  }

  if (
    telemetry.lastWaveCompletedAt > 0 &&
    nowMs - telemetry.lastWaveCompletedAt >= 0 &&
    nowMs - telemetry.lastWaveCompletedAt <= WAVE_CELEBRATE_WINDOW_MS
  ) {
    return {
      priorityLevel: 5,
      pose: 'celebrate',
      mikoState: 'celebrating',
      badgeCount: 0,
      badgeVariant: null,
      reason: 'wave_completed'
    }
  }

  if (
    telemetry.recentImPulseAt > 0 &&
    nowMs - telemetry.recentImPulseAt >= 0 &&
    nowMs - telemetry.recentImPulseAt <= IM_PULSE_WINDOW_MS
  ) {
    return {
      priorityLevel: 6,
      pose: 'peeking',
      mikoState: 'peeking',
      badgeCount: 0,
      badgeVariant: null,
      reason: 'im_pulse'
    }
  }

  return {
    priorityLevel: 7,
    pose: 'sit',
    mikoState: 'idle',
    badgeCount: 0,
    badgeVariant: null,
    reason: 'idle'
  }
}

export interface CompanionPresenceDecision {
  visible: boolean
  mode: 'hidden' | 'roaming' | 'docked'
  suppressRunDockMiko: boolean
}

/**
 * Decides HomePet presence mode so Miko persists into active conversations as a non-blocking
 * edge-docked companion (never disappearing on first message) while deduplicating RunDock Miko.
 */
export function resolveCompanionPresence(input: {
  petEnabled: boolean
  isEmptyHome: boolean
  dockedCompanionEnabled: boolean
  hasActiveTelemetry: boolean
}): CompanionPresenceDecision {
  if (!input.petEnabled) {
    return { visible: false, mode: 'hidden', suppressRunDockMiko: false }
  }
  if (input.isEmptyHome) {
    return { visible: true, mode: 'roaming', suppressRunDockMiko: true }
  }
  if (input.dockedCompanionEnabled || input.hasActiveTelemetry) {
    return { visible: true, mode: 'docked', suppressRunDockMiko: true }
  }
  return { visible: false, mode: 'hidden', suppressRunDockMiko: false }
}

/* -------------------------------------------------------------------------- */
/* L070: Renderer Proactive Nudge Queue (0 Hz, Event-Driven Only)             */
/* -------------------------------------------------------------------------- */

export interface RendererProactiveNudge {
  id: string
  source: 'cron' | 'heartbeat' | 'local_trigger'
  sourceKey: string
  title: string
  summary: string
  severity: 'info' | 'warning' | 'alert'
  actionable: boolean
  receivedAt: number
  coalescedCount: number
  deepLink?: string
}

export interface RendererNudgePolicy {
  dnd: boolean
  fullscreenFocus: boolean
  quietHours?: { startHour: number; endHour: number } | null
  coalesceWindowMs: number
}

export function createMikoTelemetryStore(options: { now?: () => number } = {}) {
  const now = options.now ?? (() => Date.now())
  const telemetry = reactive<MikoCompanionTelemetry>(createEmptyMikoTelemetry())
  const activeNudge: Ref<RendererProactiveNudge | null> = ref(null)
  const nudgeHistory: Ref<RendererProactiveNudge[]> = ref([])
  const snoozedUntil = new Map<string, number>()
  const lastBySource = new Map<string, { at: number; count: number }>()
  const nudgePolicy = reactive<RendererNudgePolicy>({
    dnd: false,
    fullscreenFocus: false,
    quietHours: null,
    coalesceWindowMs: 10 * 60 * 1000
  })

  const resolution = computed(() => resolveMikoTelemetryPose(telemetry, now()))

  function updateTelemetry(patch: Partial<MikoCompanionTelemetry>): void {
    Object.assign(telemetry, patch)
  }

  function recordImPulse(): void {
    telemetry.recentImPulseAt = now()
  }

  function recordWaveCompleted(): void {
    telemetry.lastWaveCompletedAt = now()
  }

  function isQuietNow(nowMs: number): boolean {
    const qh = nudgePolicy.quietHours
    if (!qh || qh.startHour === qh.endHour) return false
    const hour = new Date(nowMs).getHours()
    return qh.startHour < qh.endHour
      ? hour >= qh.startHour && hour < qh.endHour
      : hour >= qh.startHour || hour < qh.endHour
  }

  function pushNudge(input: Omit<RendererProactiveNudge, 'receivedAt' | 'coalescedCount'>): {
    accepted: boolean
    reason: string
  } {
    if (!input.actionable) return { accepted: false, reason: 'non_actionable' }
    const nowMs = now()
    if (nudgePolicy.dnd) return { accepted: false, reason: 'dnd' }
    if (nudgePolicy.fullscreenFocus) return { accepted: false, reason: 'fullscreen' }
    if (isQuietNow(nowMs)) return { accepted: false, reason: 'quiet_hours' }
    if ((snoozedUntil.get(input.sourceKey) ?? 0) > nowMs) {
      return { accepted: false, reason: 'snoozed' }
    }

    const prev = lastBySource.get(input.sourceKey)
    if (prev && nowMs - prev.at < nudgePolicy.coalesceWindowMs) {
      prev.count += 1
      if (activeNudge.value?.sourceKey === input.sourceKey) {
        activeNudge.value = { ...activeNudge.value, coalescedCount: prev.count }
      }
      return { accepted: false, reason: 'coalesced' }
    }

    lastBySource.set(input.sourceKey, { at: nowMs, count: 1 })
    const item: RendererProactiveNudge = {
      ...input,
      receivedAt: nowMs,
      coalescedCount: 1
    }
    activeNudge.value = item
    nudgeHistory.value = [item, ...nudgeHistory.value].slice(0, 20)
    return { accepted: true, reason: 'delivered' }
  }

  function dismissActiveNudge(): void {
    activeNudge.value = null
  }

  function snoozeActiveNudge(durationMs = 60 * 60 * 1000): void {
    if (!activeNudge.value) return
    snoozedUntil.set(activeNudge.value.sourceKey, now() + durationMs)
    activeNudge.value = null
  }

  function snoozeSource(sourceKey: string, durationMs = 60 * 60 * 1000): void {
    snoozedUntil.set(sourceKey, now() + durationMs)
    if (activeNudge.value?.sourceKey === sourceKey) {
      activeNudge.value = null
    }
  }

  return {
    telemetry,
    resolution,
    activeNudge,
    nudgeHistory,
    nudgePolicy,
    updateTelemetry,
    recordImPulse,
    recordWaveCompleted,
    pushNudge,
    dismissActiveNudge,
    snoozeActiveNudge,
    snoozeSource
  }
}
