/**
 * Zero-Knowledge Push Wake & Live Activity Notification Store/Dispatcher (L084, L093).
 *
 * Security Invariant:
 * Push payloads NEVER carry prompt text, command lines, diffs, titles, paths, or secrets.
 * Only opaque metadata (`eventKind`, `hostIdHash`, `pendingCount`, `activeWorkerCount`, `phaseTag`,
 * `badge`) is permitted across APNs / FCM / Web Push gateways.
 */

export type CompanionPushPlatform = 'ios' | 'android' | 'web'

export type CompanionPushEventKind =
  | 'inbox_pending'
  | 'run_completed'
  | 'run_failed'
  | 'badge_clear'
  | 'live_activity_update'

export type CompanionLivePhaseTag =
  | 'idle'
  | 'working'
  | 'thinking'
  | 'waiting_approval'
  | 'completed'
  | 'error'

export interface CompanionPushQuietHours {
  enabled: boolean
  startHour: number
  endHour: number
  tzOffsetMinutes?: number
}

export interface CompanionPushRegistration {
  userId: string
  hostId: string
  deviceId: string
  platform: CompanionPushPlatform
  pushToken?: string
  activityPushToken?: string
  webPushEndpoint?: string
  quietHours?: CompanionPushQuietHours
  updatedAt: number
}

export interface CompanionZeroKnowledgeWakePayload {
  eventKind: CompanionPushEventKind
  hostIdHash: string
  pendingCount: number
  activeWorkerCount?: number
  phaseTag?: CompanionLivePhaseTag
  badge: number
  timestamp: number
}

export interface CompanionPushDispatchRecord {
  deviceId: string
  platform: CompanionPushPlatform
  channel: 'apns' | 'apns_activity' | 'fcm' | 'web_push'
  payload: CompanionZeroKnowledgeWakePayload
  delivered: boolean
  suppressedByQuietHours?: boolean
}

const FORBIDDEN_PLAINTEXT_KEYS = new Set([
  'message',
  'prompt',
  'command',
  'commandinput',
  'diff',
  'content',
  'text',
  'title',
  'summary',
  'question',
  'cwd',
  'secret',
  'token',
  'pairingcode',
  'privatekey',
  'body',
  'payload'
])

const VALID_EVENT_KINDS = new Set<CompanionPushEventKind>([
  'inbox_pending',
  'run_completed',
  'run_failed',
  'badge_clear',
  'live_activity_update'
])

const VALID_PHASE_TAGS = new Set<CompanionLivePhaseTag>([
  'idle',
  'working',
  'thinking',
  'waiting_approval',
  'completed',
  'error'
])

export function assertZeroKnowledgePushBody(raw: unknown): CompanionZeroKnowledgeWakePayload & {
  hostId: string
  targetDeviceIds?: string[]
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('COMPANION_PUSH_INVALID_PAYLOAD')
  }
  const obj = raw as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PLAINTEXT_KEYS.has(key.toLowerCase())) {
      throw new Error(`COMPANION_PUSH_ZERO_KNOWLEDGE_VIOLATION:${key}`)
    }
  }
  const hostId = typeof obj.hostId === 'string' ? obj.hostId.trim() : ''
  const hostIdHash = typeof obj.hostIdHash === 'string' ? obj.hostIdHash.trim() : ''
  const eventKind = obj.eventKind as CompanionPushEventKind
  if (!hostId || !hostIdHash || !/^[a-f0-9]{16,64}$/i.test(hostIdHash)) {
    throw new Error('COMPANION_PUSH_INVALID_HOST')
  }
  if (!VALID_EVENT_KINDS.has(eventKind)) {
    throw new Error('COMPANION_PUSH_INVALID_EVENT_KIND')
  }
  const pendingCount =
    typeof obj.pendingCount === 'number' && Number.isSafeInteger(obj.pendingCount) && obj.pendingCount >= 0
      ? Math.min(obj.pendingCount, 999)
      : 0
  const badge =
    typeof obj.badge === 'number' && Number.isSafeInteger(obj.badge) && obj.badge >= 0
      ? Math.min(obj.badge, 999)
      : pendingCount
  const activeWorkerCount =
    typeof obj.activeWorkerCount === 'number' &&
    Number.isSafeInteger(obj.activeWorkerCount) &&
    obj.activeWorkerCount >= 0
      ? Math.min(obj.activeWorkerCount, 99)
      : undefined
  const phaseTag =
    typeof obj.phaseTag === 'string' && VALID_PHASE_TAGS.has(obj.phaseTag as CompanionLivePhaseTag)
      ? (obj.phaseTag as CompanionLivePhaseTag)
      : undefined
  const targetDeviceIds = Array.isArray(obj.targetDeviceIds)
    ? obj.targetDeviceIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : undefined

  return {
    hostId,
    ...(targetDeviceIds && targetDeviceIds.length > 0 ? { targetDeviceIds } : {}),
    eventKind,
    hostIdHash,
    pendingCount,
    ...(activeWorkerCount !== undefined ? { activeWorkerCount } : {}),
    ...(phaseTag ? { phaseTag } : {}),
    badge,
    timestamp: Date.now()
  }
}

export function isInQuietHours(quietHours: CompanionPushQuietHours | undefined, nowMs = Date.now()): boolean {
  if (!quietHours || !quietHours.enabled) return false
  const offsetMs = (quietHours.tzOffsetMinutes ?? 0) * 60_000
  const localHour = new Date(nowMs + offsetMs).getUTCHours()
  const start = ((quietHours.startHour % 24) + 24) % 24
  const end = ((quietHours.endHour % 24) + 24) % 24
  if (start === end) return false
  if (start < end) return localHour >= start && localHour < end
  return localHour >= start || localHour < end
}

export type CompanionPushTransport = (
  registration: CompanionPushRegistration,
  channel: CompanionPushDispatchRecord['channel'],
  payload: CompanionZeroKnowledgeWakePayload
) => Promise<boolean>

export class CompanionPushRegistry {
  private readonly registrations = new Map<string, CompanionPushRegistration>()

  private key(userId: string, hostId: string, deviceId: string): string {
    return `${userId}:${hostId}:${deviceId}`
  }

  register(reg: CompanionPushRegistration): CompanionPushRegistration {
    const normalized: CompanionPushRegistration = {
      ...reg,
      hostId: reg.hostId.trim(),
      deviceId: reg.deviceId.trim(),
      updatedAt: Date.now()
    }
    this.registrations.set(this.key(normalized.userId, normalized.hostId, normalized.deviceId), normalized)
    return normalized
  }

  unregister(userId: string, hostId: string, deviceId: string): boolean {
    return this.registrations.delete(this.key(userId, hostId.trim(), deviceId.trim()))
  }

  listForHost(userId: string, hostId: string, targetDeviceIds?: string[]): CompanionPushRegistration[] {
    const targetSet = targetDeviceIds ? new Set(targetDeviceIds) : null
    const out: CompanionPushRegistration[] = []
    for (const reg of this.registrations.values()) {
      if (reg.userId !== userId || reg.hostId !== hostId) continue
      if (targetSet && !targetSet.has(reg.deviceId)) continue
      out.push(reg)
    }
    return out
  }

  clear(): void {
    this.registrations.clear()
  }

  async dispatch(
    userId: string,
    hostId: string,
    payload: CompanionZeroKnowledgeWakePayload,
    options: {
      targetDeviceIds?: string[]
      nowMs?: number
      transport?: CompanionPushTransport
    } = {}
  ): Promise<CompanionPushDispatchRecord[]> {
    const targets = this.listForHost(userId, hostId, options.targetDeviceIds)
    const nowMs = options.nowMs ?? Date.now()
    const results: CompanionPushDispatchRecord[] = []

    for (const reg of targets) {
      const silentUpdate = payload.eventKind === 'badge_clear' || payload.eventKind === 'live_activity_update'
      if (!silentUpdate && isInQuietHours(reg.quietHours, nowMs)) {
        results.push({
          deviceId: reg.deviceId,
          platform: reg.platform,
          channel: reg.platform === 'ios' ? 'apns' : reg.platform === 'android' ? 'fcm' : 'web_push',
          payload,
          delivered: false,
          suppressedByQuietHours: true
        })
        continue
      }

      const channel: CompanionPushDispatchRecord['channel'] =
        payload.eventKind === 'live_activity_update' && reg.platform === 'ios' && reg.activityPushToken
          ? 'apns_activity'
          : reg.platform === 'ios'
            ? 'apns'
            : reg.platform === 'android'
              ? 'fcm'
              : 'web_push'

      const hasCredential =
        (channel === 'apns_activity' && Boolean(reg.activityPushToken)) ||
        ((channel === 'apns' || channel === 'fcm') && Boolean(reg.pushToken)) ||
        (channel === 'web_push' && Boolean(reg.webPushEndpoint))

      if (!hasCredential) continue

      const delivered = options.transport
        ? await options.transport(reg, channel, payload)
        : true

      results.push({
        deviceId: reg.deviceId,
        platform: reg.platform,
        channel,
        payload,
        delivered
      })
    }

    return results
  }
}

export const companionPushRegistry = new CompanionPushRegistry()
