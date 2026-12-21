import type { UsageLimits } from '@talex-touch/utils/transport/sdk/domains/intelligence'
import type { QuotaInfo } from '@talex-touch/utils/types/cloud-sync'
import type {
  CurrentUsage,
  IntelligenceQuotaManager,
  QuotaConfig
} from './intelligence-quota-manager'
import { GLOBAL_USAGE_CALLER_ID, GLOBAL_USAGE_CALLER_TYPE } from './usage-ledger/constants'

export type QuotaWatermarkLevel = 'ok' | 'warn_80' | 'critical_95' | 'exceeded_100'

export type QuotaRecoveryAction = 'revoke_stale_device' | 'adjust_plugin_quota' | 'upgrade_plan'

export type QuotaGovernanceErrorCode =
  | 'QUOTA_LOCAL_GLOBAL_EXCEEDED'
  | 'QUOTA_LOCAL_PLUGIN_EXCEEDED'
  | 'QUOTA_LOCAL_PLUGIN_DISABLED'
  | 'QUOTA_CLOUD_STORAGE_EXCEEDED'
  | 'QUOTA_CLOUD_OBJECTS_EXCEEDED'
  | 'QUOTA_CLOUD_DEVICES_EXCEEDED'
  | 'QUOTA_CLOUD_CREDITS_EXCEEDED'
  | 'QUOTA_WATERMARK_CRITICAL'
  | 'QUOTA_WATERMARK_WARNING'

export interface CloudCreditsSnapshot {
  planTier?: string | null
  quota: number
  used: number
  remaining?: number
}

export interface LocalGlobalQuotaSnapshot {
  limits: UsageLimits
  usage: CurrentUsage
}

export interface LocalPluginQuotaSnapshot {
  callerId: string
  config: QuotaConfig | null
  usage: CurrentUsage
}

export interface QuotaPreflightDeltas {
  estimatedRequests?: number
  estimatedTokens?: number
  estimatedCostUsd?: number
  estimatedCredits?: number
  storageDeltaBytes?: number
  objectsDelta?: number
  devicesDelta?: number
}

export interface QuotaGovernanceEvaluationInput {
  localGlobal?: LocalGlobalQuotaSnapshot | null
  localPlugin?: LocalPluginQuotaSnapshot | null
  cloudSyncQuota?: QuotaInfo | null
  cloudCredits?: CloudCreditsSnapshot | null
  deltas?: QuotaPreflightDeltas
  nowIso?: string
}

export interface QuotaDimensionStatus {
  id: string
  scope: 'local_global' | 'local_plugin' | 'cloud_sync' | 'cloud_credits'
  metric: string
  used: number
  projectedUsed: number
  limit: number
  ratio: number
  percent: number
  watermark: QuotaWatermarkLevel
  errorCode: QuotaGovernanceErrorCode | null
}

export interface QuotaRecoveryRecommendation {
  action: QuotaRecoveryAction
  priority: number
  reasonCode: QuotaGovernanceErrorCode
  targetId?: string
  currentPlan?: string
  suggestedPlan?: string
  details: string
}

export interface QuotaGovernanceEvaluation {
  allowed: boolean
  overallWatermark: QuotaWatermarkLevel
  blockingErrorCode: QuotaGovernanceErrorCode | null
  advisoryCode: QuotaGovernanceErrorCode | null
  dimensions: QuotaDimensionStatus[]
  recommendations: QuotaRecoveryRecommendation[]
  evaluatedAt: string
}

const WATERMARK_RANK: Record<QuotaWatermarkLevel, number> = {
  ok: 0,
  warn_80: 1,
  critical_95: 2,
  exceeded_100: 3
}

const PLAN_UPGRADE_LADDER = ['FREE', 'PLUS', 'PRO', 'TEAM', 'ENTERPRISE'] as const

const WARN_RATIO_THRESHOLD = 0.8
const CRITICAL_RATIO_THRESHOLD = 0.95

function normalizeNonNegative(value: unknown): number {
  const num = Number(value ?? 0)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function resolveSuggestedUpgradePlan(currentPlan?: string | null): string | undefined {
  const normalized = (currentPlan || 'FREE').trim().toUpperCase()
  const idx = PLAN_UPGRADE_LADDER.indexOf(normalized as (typeof PLAN_UPGRADE_LADDER)[number])
  if (idx < 0) return 'PLUS'
  if (idx >= PLAN_UPGRADE_LADDER.length - 1) return undefined
  return PLAN_UPGRADE_LADDER[idx + 1]
}

export function classifyQuotaWatermark(
  used: number,
  limit: number,
  delta = 0
): { watermark: QuotaWatermarkLevel; ratio: number; percent: number; projectedUsed: number } {
  const safeUsed = normalizeNonNegative(used)
  const safeDelta = normalizeNonNegative(delta)
  const safeLimit = normalizeNonNegative(limit)
  const projectedUsed = safeUsed + safeDelta

  if (safeLimit <= 0) {
    return {
      watermark: 'exceeded_100',
      ratio: 1,
      percent: 100,
      projectedUsed
    }
  }

  const ratio = projectedUsed / safeLimit
  const percent = Math.round(ratio * 1000) / 10

  // Request-like or strict capacity checks exceed when projected usage strictly exceeds limit
  // OR when current usage has already reached/exceeded limit and another unit is being evaluated.
  if (projectedUsed > safeLimit || (safeDelta === 0 && safeUsed >= safeLimit)) {
    return { watermark: 'exceeded_100', ratio, percent, projectedUsed }
  }
  if (ratio >= CRITICAL_RATIO_THRESHOLD) {
    return { watermark: 'critical_95', ratio, percent, projectedUsed }
  }
  if (ratio >= WARN_RATIO_THRESHOLD) {
    return { watermark: 'warn_80', ratio, percent, projectedUsed }
  }
  return { watermark: 'ok', ratio, percent, projectedUsed }
}

function worstWatermark(a: QuotaWatermarkLevel, b: QuotaWatermarkLevel): QuotaWatermarkLevel {
  return WATERMARK_RANK[a] >= WATERMARK_RANK[b] ? a : b
}

function pushDimensionIfLimited(
  dimensions: QuotaDimensionStatus[],
  params: {
    id: string
    scope: QuotaDimensionStatus['scope']
    metric: string
    used: number
    limit: number | null | undefined
    delta: number
    exceededCode: QuotaGovernanceErrorCode
  }
): void {
  if (params.limit == null || !Number.isFinite(params.limit) || params.limit < 0) {
    return
  }
  const evaluated = classifyQuotaWatermark(params.used, params.limit, params.delta)
  let errorCode: QuotaGovernanceErrorCode | null = null
  if (evaluated.watermark === 'exceeded_100') {
    errorCode = params.exceededCode
  } else if (evaluated.watermark === 'critical_95') {
    errorCode = 'QUOTA_WATERMARK_CRITICAL'
  } else if (evaluated.watermark === 'warn_80') {
    errorCode = 'QUOTA_WATERMARK_WARNING'
  }

  dimensions.push({
    id: params.id,
    scope: params.scope,
    metric: params.metric,
    used: normalizeNonNegative(params.used),
    projectedUsed: evaluated.projectedUsed,
    limit: params.limit,
    ratio: evaluated.ratio,
    percent: evaluated.percent,
    watermark: evaluated.watermark,
    errorCode
  })
}

function addRecommendationUnique(
  map: Map<string, QuotaRecoveryRecommendation>,
  rec: QuotaRecoveryRecommendation
): void {
  const key = `${rec.action}:${rec.targetId ?? ''}`
  const existing = map.get(key)
  if (!existing || rec.priority < existing.priority) {
    map.set(key, rec)
  }
}

/**
 * Pure pre-flight evaluator combining local Intelligence quotas (`__global__` + per-plugin)
 * with Nexus cloud sync quotas and monthly AI credits into unified watermarks, stable error
 * codes, and actionable recovery recommendations.
 */
export function evaluateQuotaGovernance(
  input: QuotaGovernanceEvaluationInput
): QuotaGovernanceEvaluation {
  const dimensions: QuotaDimensionStatus[] = []
  const recommendationsMap = new Map<string, QuotaRecoveryRecommendation>()
  const deltas = input.deltas ?? {}
  const reqDelta = normalizeNonNegative(deltas.estimatedRequests ?? 0)
  const tokDelta = normalizeNonNegative(deltas.estimatedTokens ?? 0)
  const costDelta = normalizeNonNegative(deltas.estimatedCostUsd ?? 0)
  const creditDelta = normalizeNonNegative(deltas.estimatedCredits ?? 0)
  const storageDelta = normalizeNonNegative(deltas.storageDeltaBytes ?? 0)
  const objectsDelta = normalizeNonNegative(deltas.objectsDelta ?? 0)
  const devicesDelta = normalizeNonNegative(deltas.devicesDelta ?? 0)

  let blockingErrorCode: QuotaGovernanceErrorCode | null = null
  let overallWatermark: QuotaWatermarkLevel = 'ok'

  // 1. Local global quota (`__global__`)
  if (input.localGlobal) {
    const { limits, usage } = input.localGlobal
    pushDimensionIfLimited(dimensions, {
      id: 'local_global:requests_day',
      scope: 'local_global',
      metric: 'requestsPerDay',
      used: usage.requestsToday,
      limit: limits.requestsPerDay,
      delta: reqDelta,
      exceededCode: 'QUOTA_LOCAL_GLOBAL_EXCEEDED'
    })
    pushDimensionIfLimited(dimensions, {
      id: 'local_global:requests_month',
      scope: 'local_global',
      metric: 'requestsPerMonth',
      used: usage.requestsThisMonth,
      limit: limits.requestsPerMonth,
      delta: reqDelta,
      exceededCode: 'QUOTA_LOCAL_GLOBAL_EXCEEDED'
    })
    pushDimensionIfLimited(dimensions, {
      id: 'local_global:tokens_day',
      scope: 'local_global',
      metric: 'tokensPerDay',
      used: usage.tokensToday,
      limit: limits.tokensPerDay,
      delta: tokDelta,
      exceededCode: 'QUOTA_LOCAL_GLOBAL_EXCEEDED'
    })
    pushDimensionIfLimited(dimensions, {
      id: 'local_global:tokens_month',
      scope: 'local_global',
      metric: 'tokensPerMonth',
      used: usage.tokensThisMonth,
      limit: limits.tokensPerMonth,
      delta: tokDelta,
      exceededCode: 'QUOTA_LOCAL_GLOBAL_EXCEEDED'
    })
    pushDimensionIfLimited(dimensions, {
      id: 'local_global:cost_day',
      scope: 'local_global',
      metric: 'costUsdPerDay',
      used: usage.costToday,
      limit: limits.costUsdPerDay,
      delta: costDelta,
      exceededCode: 'QUOTA_LOCAL_GLOBAL_EXCEEDED'
    })
    pushDimensionIfLimited(dimensions, {
      id: 'local_global:cost_month',
      scope: 'local_global',
      metric: 'costUsdPerMonth',
      used: usage.costThisMonth,
      limit: limits.costUsdPerMonth,
      delta: costDelta,
      exceededCode: 'QUOTA_LOCAL_GLOBAL_EXCEEDED'
    })
  }

  // 2. Local per-plugin quota
  if (input.localPlugin?.config) {
    const { callerId, config, usage } = input.localPlugin
    if (config.enabled === false) {
      blockingErrorCode = 'QUOTA_LOCAL_PLUGIN_DISABLED'
      overallWatermark = 'exceeded_100'
      addRecommendationUnique(recommendationsMap, {
        action: 'adjust_plugin_quota',
        priority: 1,
        reasonCode: 'QUOTA_LOCAL_PLUGIN_DISABLED',
        targetId: callerId,
        details: `Re-enable or adjust local quota policy for plugin "${callerId}".`
      })
    } else {
      pushDimensionIfLimited(dimensions, {
        id: `local_plugin:${callerId}:rpm`,
        scope: 'local_plugin',
        metric: 'requestsPerMinute',
        used: usage.requestsThisMinute,
        limit: config.requestsPerMinute,
        delta: reqDelta,
        exceededCode: 'QUOTA_LOCAL_PLUGIN_EXCEEDED'
      })
      pushDimensionIfLimited(dimensions, {
        id: `local_plugin:${callerId}:rpd`,
        scope: 'local_plugin',
        metric: 'requestsPerDay',
        used: usage.requestsToday,
        limit: config.requestsPerDay,
        delta: reqDelta,
        exceededCode: 'QUOTA_LOCAL_PLUGIN_EXCEEDED'
      })
      pushDimensionIfLimited(dimensions, {
        id: `local_plugin:${callerId}:rpmonth`,
        scope: 'local_plugin',
        metric: 'requestsPerMonth',
        used: usage.requestsThisMonth,
        limit: config.requestsPerMonth,
        delta: reqDelta,
        exceededCode: 'QUOTA_LOCAL_PLUGIN_EXCEEDED'
      })
      pushDimensionIfLimited(dimensions, {
        id: `local_plugin:${callerId}:tpd`,
        scope: 'local_plugin',
        metric: 'tokensPerDay',
        used: usage.tokensToday,
        limit: config.tokensPerDay,
        delta: tokDelta,
        exceededCode: 'QUOTA_LOCAL_PLUGIN_EXCEEDED'
      })
      pushDimensionIfLimited(dimensions, {
        id: `local_plugin:${callerId}:cost_day`,
        scope: 'local_plugin',
        metric: 'costLimitPerDay',
        used: usage.costToday,
        limit: config.costLimitPerDay,
        delta: costDelta,
        exceededCode: 'QUOTA_LOCAL_PLUGIN_EXCEEDED'
      })
    }
  }

  // 3. Nexus Cloud Sync quota
  const currentPlan = input.cloudSyncQuota?.plan_tier ?? input.cloudCredits?.planTier ?? 'FREE'
  const suggestedPlan = resolveSuggestedUpgradePlan(currentPlan)

  if (input.cloudSyncQuota) {
    const { limits, usage } = input.cloudSyncQuota
    pushDimensionIfLimited(dimensions, {
      id: 'cloud_sync:storage_bytes',
      scope: 'cloud_sync',
      metric: 'storage_limit_bytes',
      used: usage.used_storage_bytes,
      limit: limits.storage_limit_bytes,
      delta: storageDelta,
      exceededCode: 'QUOTA_CLOUD_STORAGE_EXCEEDED'
    })
    pushDimensionIfLimited(dimensions, {
      id: 'cloud_sync:objects',
      scope: 'cloud_sync',
      metric: 'object_limit',
      used: usage.used_objects,
      limit: limits.object_limit,
      delta: objectsDelta,
      exceededCode: 'QUOTA_CLOUD_OBJECTS_EXCEEDED'
    })
    pushDimensionIfLimited(dimensions, {
      id: 'cloud_sync:devices',
      scope: 'cloud_sync',
      metric: 'device_limit',
      used: usage.used_devices,
      limit: limits.device_limit,
      delta: devicesDelta,
      exceededCode: 'QUOTA_CLOUD_DEVICES_EXCEEDED'
    })
  }

  // 4. Nexus Cloud AI credits
  if (input.cloudCredits) {
    pushDimensionIfLimited(dimensions, {
      id: 'cloud_credits:monthly',
      scope: 'cloud_credits',
      metric: 'credits',
      used: input.cloudCredits.used,
      limit: input.cloudCredits.quota,
      delta: creditDelta,
      exceededCode: 'QUOTA_CLOUD_CREDITS_EXCEEDED'
    })
  }

  // Aggregate watermarks, blocking code, and actionable recommendations
  for (const dim of dimensions) {
    overallWatermark = worstWatermark(overallWatermark, dim.watermark)
    if (dim.watermark === 'exceeded_100' && !blockingErrorCode && dim.errorCode) {
      blockingErrorCode = dim.errorCode
    }

    if (dim.watermark === 'ok') continue

    const reasonCode = dim.errorCode ?? 'QUOTA_WATERMARK_WARNING'
    const basePriority =
      dim.watermark === 'exceeded_100' ? 1 : dim.watermark === 'critical_95' ? 2 : 3

    if (dim.scope === 'local_plugin' || dim.scope === 'local_global') {
      const targetId =
        dim.scope === 'local_plugin' ? input.localPlugin?.callerId : GLOBAL_USAGE_CALLER_ID
      addRecommendationUnique(recommendationsMap, {
        action: 'adjust_plugin_quota',
        priority: basePriority,
        reasonCode,
        targetId,
        details: `Local quota (${dim.metric}) reached ${dim.percent}% (${dim.projectedUsed}/${dim.limit}).`
      })
    } else if (dim.scope === 'cloud_sync' && dim.metric === 'device_limit') {
      addRecommendationUnique(recommendationsMap, {
        action: 'revoke_stale_device',
        priority: basePriority,
        reasonCode,
        details: `Connected devices reached ${dim.percent}% (${dim.projectedUsed}/${dim.limit}). Revoke stale devices to free slots.`
      })
      if (suggestedPlan) {
        addRecommendationUnique(recommendationsMap, {
          action: 'upgrade_plan',
          priority: basePriority + 1,
          reasonCode,
          currentPlan,
          suggestedPlan,
          details: `Upgrade from ${currentPlan} to ${suggestedPlan} for a higher device limit.`
        })
      }
    } else if (dim.scope === 'cloud_sync' || dim.scope === 'cloud_credits') {
      if (suggestedPlan) {
        addRecommendationUnique(recommendationsMap, {
          action: 'upgrade_plan',
          priority: basePriority,
          reasonCode,
          currentPlan,
          suggestedPlan,
          details: `Cloud ${dim.metric} reached ${dim.percent}% (${dim.projectedUsed}/${dim.limit}). Upgrade from ${currentPlan} to ${suggestedPlan}.`
        })
      }
    }
  }

  const allowed = blockingErrorCode === null && overallWatermark !== 'exceeded_100'
  const advisoryCode: QuotaGovernanceErrorCode | null = !allowed
    ? blockingErrorCode
    : overallWatermark === 'critical_95'
      ? 'QUOTA_WATERMARK_CRITICAL'
      : overallWatermark === 'warn_80'
        ? 'QUOTA_WATERMARK_WARNING'
        : null

  const recommendations = Array.from(recommendationsMap.values()).sort(
    (a, b) => a.priority - b.priority || a.action.localeCompare(b.action)
  )

  return {
    allowed,
    overallWatermark,
    blockingErrorCode,
    advisoryCode,
    dimensions,
    recommendations,
    evaluatedAt: input.nowIso ?? new Date().toISOString()
  }
}

export type QuotaManagerReader = Pick<
  IntelligenceQuotaManager,
  'getGlobalLimits' | 'getQuota' | 'getCurrentUsage'
>

export interface AdvisorPreflightRequest {
  callerId?: string
  callerType?: 'plugin' | 'user' | 'system'
  cloudSyncQuota?: QuotaInfo | null
  cloudCredits?: CloudCreditsSnapshot | null
  deltas?: QuotaPreflightDeltas
}

/**
 * Stateful advisor that reads live local limits/usage from `IntelligenceQuotaManager`
 * and merges them with the latest Nexus cloud quota and credit snapshots.
 */
export class QuotaGovernanceAdvisor {
  private latestCloudSyncQuota: QuotaInfo | null = null
  private latestCloudCredits: CloudCreditsSnapshot | null = null

  constructor(private readonly quotaManager: QuotaManagerReader) {}

  updateCloudSnapshots(snapshots: {
    cloudSyncQuota?: QuotaInfo | null
    cloudCredits?: CloudCreditsSnapshot | null
  }): void {
    if ('cloudSyncQuota' in snapshots) {
      this.latestCloudSyncQuota = snapshots.cloudSyncQuota ?? null
    }
    if ('cloudCredits' in snapshots) {
      this.latestCloudCredits = snapshots.cloudCredits ?? null
    }
  }

  async evaluatePreflight(
    request: AdvisorPreflightRequest = {}
  ): Promise<QuotaGovernanceEvaluation> {
    const [globalLimits, globalUsage] = await Promise.all([
      this.quotaManager.getGlobalLimits(),
      this.quotaManager.getCurrentUsage(GLOBAL_USAGE_CALLER_ID, GLOBAL_USAGE_CALLER_TYPE)
    ])

    let localPlugin: LocalPluginQuotaSnapshot | null = null
    if (request.callerId) {
      const callerType = request.callerType ?? 'plugin'
      const [config, usage] = await Promise.all([
        this.quotaManager.getQuota(request.callerId, callerType),
        this.quotaManager.getCurrentUsage(request.callerId, callerType)
      ])
      localPlugin = {
        callerId: request.callerId,
        config,
        usage
      }
    }

    return evaluateQuotaGovernance({
      localGlobal: { limits: globalLimits, usage: globalUsage },
      localPlugin,
      cloudSyncQuota:
        request.cloudSyncQuota !== undefined ? request.cloudSyncQuota : this.latestCloudSyncQuota,
      cloudCredits:
        request.cloudCredits !== undefined ? request.cloudCredits : this.latestCloudCredits,
      deltas: request.deltas
    })
  }
}
