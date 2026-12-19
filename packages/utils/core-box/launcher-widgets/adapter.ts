/**
 * @fileoverview Unified Launcher Widget Adapter SDK (`defineLauncherWidget`) and snapshot helpers.
 *
 * Unifies catalog metadata, platform availability, refresh interval, `readSnapshot(ctx)`,
 * `invokeAction(ctx, actionId, payload)`, privacy `maskTitles`, and `dispose()` across all
 * built-in host widgets and Phase 3 plugin adapters.
 */

import type { LauncherWidgetDeclarativeBody } from './body-schema'
import type {
  BuiltinLauncherWidgetType,
  LauncherWidgetActionResult,
  LauncherWidgetAvailability,
  LauncherWidgetCatalogItem,
  LauncherWidgetCategory,
  LauncherWidgetDensityTier,
  LauncherWidgetLayoutConstraints,
  LauncherWidgetPhase,
  LauncherWidgetPlatform,
  LauncherWidgetSnapshot,
  LauncherWidgetSource,
  LauncherWidgetSpan,
} from './types'
import {
  DEFAULT_FALLBACK_WIDGET_CONSTRAINTS,
  getBuiltinLauncherWidgetSpec,
} from './catalog'
import { resolveWidgetConstraints } from './layout'
import { normalizeLauncherWidgetCardSettings } from './normalizers'
import {
  getDensityTierForSpan,
  LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS,
  LAUNCHER_WIDGET_PLATFORMS,
} from './types'

export interface LauncherWidgetRuntimeContext<
  TSettings extends Record<string, unknown> = Record<string, unknown>,
> {
  cardId: string
  widgetType: string
  span: LauncherWidgetSpan
  density: LauncherWidgetDensityTier
  pageIndex: number
  maskTitles: boolean
  settings: Readonly<TSettings>
  platform: LauncherWidgetPlatform
  locale: string
  signal?: AbortSignal
}

export interface LauncherWidgetAvailabilityReport {
  availability: LauncherWidgetAvailability
  reasonKey?: string
}

export interface LauncherWidgetAdapterSpec<
  TWidgetType extends string = BuiltinLauncherWidgetType | string,
  TSettings extends Record<string, unknown> = Record<string, unknown>,
> {
  widgetType: TWidgetType
  source?: LauncherWidgetSource
  category?: LauncherWidgetCategory
  titleKey?: string
  descriptionKey?: string
  title?: string
  description?: string
  icon?: string
  minSpan?: LauncherWidgetSpan
  defaultSpan?: LauncherWidgetSpan
  maxSpan?: LauncherWidgetSpan
  allowedSpans?: readonly LauncherWidgetSpan[]
  supportsPaging?: boolean
  supportsPrivacyMask?: boolean
  configurable?: boolean
  allowMultiple?: boolean
  platforms?: readonly LauncherWidgetPlatform[]
  phase?: LauncherWidgetPhase
  pluginId?: string
  refreshIntervalMs?: number
  previewBody?: LauncherWidgetDeclarativeBody
  checkAvailability?: (platform: LauncherWidgetPlatform) => LauncherWidgetAvailabilityReport
  normalizeSettings?: (raw: unknown) => TSettings
  onSubscribe?: (cardId: string) => void | Promise<void>
  onUnsubscribe?: (cardId: string) => void | Promise<void>
  readSnapshot: (
    ctx: LauncherWidgetRuntimeContext<TSettings>,
  ) => Promise<LauncherWidgetSnapshot> | LauncherWidgetSnapshot
  invokeAction?: (
    ctx: LauncherWidgetRuntimeContext<TSettings>,
    actionId: string,
    payload?: Readonly<Record<string, unknown>>,
  ) => Promise<LauncherWidgetActionResult> | LauncherWidgetActionResult
  dispose?: () => void | Promise<void>
}

export interface LauncherWidgetAdapter<
  TWidgetType extends string = BuiltinLauncherWidgetType | string,
  TSettings extends Record<string, unknown> = Record<string, unknown>,
> extends LauncherWidgetLayoutConstraints {
  readonly widgetType: TWidgetType
  readonly source: LauncherWidgetSource
  readonly category: LauncherWidgetCategory
  readonly titleKey: string
  readonly descriptionKey: string
  readonly title?: string
  readonly description?: string
  readonly icon: string
  readonly supportsPaging: boolean
  readonly supportsPrivacyMask: boolean
  readonly configurable: boolean
  readonly allowMultiple: boolean
  readonly platforms: readonly LauncherWidgetPlatform[]
  readonly phase: LauncherWidgetPhase
  readonly pluginId?: string
  readonly refreshIntervalMs: number
  readonly previewBody?: LauncherWidgetDeclarativeBody
  getCatalogItem: (platform: LauncherWidgetPlatform) => LauncherWidgetCatalogItem
  checkAvailability: (platform: LauncherWidgetPlatform) => LauncherWidgetAvailabilityReport
  normalizeSettings: (raw: unknown) => TSettings
  onSubscribe?: (cardId: string) => void | Promise<void>
  onUnsubscribe?: (cardId: string) => void | Promise<void>
  readSnapshot: (ctx: LauncherWidgetRuntimeContext) => Promise<LauncherWidgetSnapshot>
  invokeAction: (
    ctx: LauncherWidgetRuntimeContext,
    actionId: string,
    payload?: Readonly<Record<string, unknown>>,
  ) => Promise<LauncherWidgetActionResult>
  dispose: () => Promise<void>
}

/**
 * Helper to build a well-formed degraded/error status snapshot for single-adapter isolation.
 */
export function createStatusWidgetSnapshot(params: {
  cardId: string
  widgetType: string
  source?: LauncherWidgetSource
  status: 'loading' | 'empty' | 'degraded' | 'unavailable' | 'permission-required'
  reasonCode: string
  reasonMessageKey: string
  reasonMessageParams?: Record<string, string | number>
  titleKey?: string
  title?: string
  icon?: string
  ctaActionId?: string
  ctaLabelKey?: string
  updatedAt?: number
}): LauncherWidgetSnapshot {
  const tone = params.status === 'degraded' || params.status === 'permission-required'
    ? 'warning'
    : 'default'

  return {
    cardId: params.cardId,
    widgetType: params.widgetType,
    ...(params.source ? { source: params.source } : {}),
    status: params.status,
    reasonCode: params.reasonCode,
    reasonMessageKey: params.reasonMessageKey,
    ...(params.reasonMessageParams ? { reasonMessageParams: params.reasonMessageParams } : {}),
    updatedAt: params.updatedAt ?? Date.now(),
    ...(params.titleKey ? { titleKey: params.titleKey } : {}),
    ...(params.title ? { title: params.title } : {}),
    ...(params.icon ? { icon: params.icon } : {}),
    body: {
      kind: 'status',
      state: params.status,
      messageKey: params.reasonMessageKey,
      ...(params.reasonMessageParams ? { messageParams: params.reasonMessageParams } : {}),
      ...(params.icon ? { icon: params.icon } : {}),
      ...(params.ctaActionId ? { ctaActionId: params.ctaActionId } : {}),
      ...(params.ctaLabelKey ? { ctaLabelKey: params.ctaLabelKey } : {}),
      tone,
    },
    ...(params.ctaActionId && params.ctaLabelKey
      ? {
          primaryAction: {
            id: params.ctaActionId,
            labelKey: params.ctaLabelKey,
          },
        }
      : {}),
  }
}

/**
 * Defines a canonical `LauncherWidgetAdapter`, inheriting built-in catalog defaults when
 * `widgetType` is a built-in widget and enforcing refresh & constraint invariants.
 */
export function defineLauncherWidget<
  TWidgetType extends string = BuiltinLauncherWidgetType | string,
  TSettings extends Record<string, unknown> = Record<string, unknown>,
>(
  spec: LauncherWidgetAdapterSpec<TWidgetType, TSettings>,
): LauncherWidgetAdapter<TWidgetType, TSettings> {
  const widgetType = spec.widgetType?.trim() as TWidgetType
  if (!widgetType)
    throw new Error('[LauncherWidgetSDK] widgetType must be a non-empty string')

  const builtinSpec = getBuiltinLauncherWidgetSpec(widgetType)
  const source: LauncherWidgetSource = spec.source ?? (builtinSpec ? 'builtin' : 'plugin')
  const category: LauncherWidgetCategory = spec.category ?? builtinSpec?.category ?? 'plugin'
  const titleKey = spec.titleKey ?? builtinSpec?.titleKey ?? 'corebox.widgets.unknownWidget'
  const descriptionKey = spec.descriptionKey ?? builtinSpec?.descriptionKey ?? 'corebox.widgets.unknownWidget'
  const icon = spec.icon ?? builtinSpec?.icon ?? 'i-ri-apps-line'
  const platforms: readonly LauncherWidgetPlatform[] = Object.freeze(
    spec.platforms && spec.platforms.length > 0
      ? [...spec.platforms]
      : builtinSpec
        ? [...builtinSpec.platforms]
        : [...LAUNCHER_WIDGET_PLATFORMS],
  )
  const phase: LauncherWidgetPhase = spec.phase ?? (builtinSpec ? builtinSpec.phase : 'plugin')
  const supportsPaging = spec.supportsPaging ?? builtinSpec?.supportsPaging ?? false
  const supportsPrivacyMask = spec.supportsPrivacyMask ?? builtinSpec?.supportsPrivacyMask ?? false
  const configurable = spec.configurable ?? builtinSpec?.configurable ?? false
  const allowMultiple = spec.allowMultiple ?? false
  const previewBody = spec.previewBody ?? builtinSpec?.previewBody

  const constraints = resolveWidgetConstraints(widgetType, {
    [widgetType]: {
      minSpan: spec.minSpan ?? builtinSpec?.minSpan ?? DEFAULT_FALLBACK_WIDGET_CONSTRAINTS.minSpan,
      defaultSpan: spec.defaultSpan ?? builtinSpec?.defaultSpan ?? DEFAULT_FALLBACK_WIDGET_CONSTRAINTS.defaultSpan,
      maxSpan: spec.maxSpan ?? builtinSpec?.maxSpan ?? DEFAULT_FALLBACK_WIDGET_CONSTRAINTS.maxSpan,
      allowedSpans: spec.allowedSpans ?? builtinSpec?.allowedSpans,
    },
  })

  const rawRefreshMs = spec.refreshIntervalMs ?? builtinSpec?.refreshIntervalMs ?? 0
  let refreshIntervalMs = Number.isFinite(rawRefreshMs) && rawRefreshMs > 0
    ? Math.floor(rawRefreshMs)
    : 0
  if (source === 'plugin' && refreshIntervalMs > 0 && refreshIntervalMs < LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS) {
    refreshIntervalMs = LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS
  }

  const normalizeSettings = (raw: unknown): TSettings => {
    if (spec.normalizeSettings)
      return spec.normalizeSettings(raw)
    return (normalizeLauncherWidgetCardSettings(raw) ?? {}) as TSettings
  }

  const checkAvailability = (platform: LauncherWidgetPlatform): LauncherWidgetAvailabilityReport => {
    if (spec.checkAvailability)
      return spec.checkAvailability(platform)
    if (!platforms.includes(platform)) {
      return {
        availability: 'unsupported',
        reasonKey: 'corebox.widgets.status.unavailable',
      }
    }
    return { availability: 'available' }
  }

  const getCatalogItem = (platform: LauncherWidgetPlatform): LauncherWidgetCatalogItem => {
    const report = checkAvailability(platform)
    return {
      widgetType,
      source,
      category,
      titleKey,
      descriptionKey,
      ...(spec.title ? { title: spec.title } : {}),
      ...(spec.description ? { description: spec.description } : {}),
      icon,
      minSpan: constraints.minSpan,
      defaultSpan: constraints.defaultSpan,
      maxSpan: constraints.maxSpan,
      allowedSpans: [...constraints.allowedSpans],
      supportsPaging,
      supportsPrivacyMask,
      configurable,
      availability: report.availability,
      ...(report.reasonKey ? { availabilityReasonKey: report.reasonKey } : {}),
      platforms: [...platforms],
      refreshIntervalMs,
      phase,
      ...(spec.pluginId ? { pluginId: spec.pluginId } : {}),
      allowMultiple,
      ...(previewBody ? { previewBody } : {}),
    }
  }

  const readSnapshot = async (
    ctx: LauncherWidgetRuntimeContext,
  ): Promise<LauncherWidgetSnapshot> => {
    const normalizedSettings = normalizeSettings(ctx.settings)
    const runtimeCtx: LauncherWidgetRuntimeContext<TSettings> = {
      ...ctx,
      widgetType,
      density: ctx.density ?? getDensityTierForSpan(ctx.span),
      maskTitles: supportsPrivacyMask && ctx.maskTitles === true,
      settings: Object.freeze(normalizedSettings),
    }

    const rawSnapshot = await spec.readSnapshot(runtimeCtx)
    return {
      ...rawSnapshot,
      cardId: rawSnapshot.cardId || ctx.cardId,
      widgetType,
      source,
      updatedAt: Number.isFinite(rawSnapshot.updatedAt) ? rawSnapshot.updatedAt : Date.now(),
      ...(supportsPrivacyMask ? { masked: runtimeCtx.maskTitles } : {}),
    }
  }

  const invokeAction = async (
    ctx: LauncherWidgetRuntimeContext,
    actionId: string,
    payload?: Readonly<Record<string, unknown>>,
  ): Promise<LauncherWidgetActionResult> => {
    if (!spec.invokeAction) {
      return {
        ok: false,
        code: 'ACTION_UNAVAILABLE',
        messageKey: 'corebox.widgets.feedback.actionUnavailable',
      }
    }
    const normalizedSettings = normalizeSettings(ctx.settings)
    const runtimeCtx: LauncherWidgetRuntimeContext<TSettings> = {
      ...ctx,
      widgetType,
      density: ctx.density ?? getDensityTierForSpan(ctx.span),
      maskTitles: supportsPrivacyMask && ctx.maskTitles === true,
      settings: Object.freeze(normalizedSettings),
    }
    return await spec.invokeAction(runtimeCtx, actionId, payload)
  }

  let disposed = false
  const dispose = async (): Promise<void> => {
    if (disposed)
      return
    disposed = true
    if (spec.dispose)
      await spec.dispose()
  }

  return Object.freeze({
    widgetType,
    source,
    category,
    titleKey,
    descriptionKey,
    ...(spec.title ? { title: spec.title } : {}),
    ...(spec.description ? { description: spec.description } : {}),
    icon,
    minSpan: constraints.minSpan,
    defaultSpan: constraints.defaultSpan,
    maxSpan: constraints.maxSpan,
    allowedSpans: Object.freeze([...constraints.allowedSpans]),
    supportsPaging,
    supportsPrivacyMask,
    configurable,
    allowMultiple,
    platforms,
    phase,
    ...(spec.pluginId ? { pluginId: spec.pluginId } : {}),
    refreshIntervalMs,
    ...(previewBody ? { previewBody } : {}),
    getCatalogItem,
    checkAvailability,
    normalizeSettings,
    ...(spec.onSubscribe ? { onSubscribe: spec.onSubscribe } : {}),
    ...(spec.onUnsubscribe ? { onUnsubscribe: spec.onUnsubscribe } : {}),
    readSnapshot,
    invokeAction,
    dispose,
  })
}
