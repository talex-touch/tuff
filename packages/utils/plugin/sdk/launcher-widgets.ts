/**
 * @fileoverview Unified Plugin-facing Launcher Widgets SDK facade.
 * @module @talex-touch/utils/plugin/sdk/launcher-widgets
 *
 * Reuses the EXACT same declarative card body (`LauncherWidgetDeclarativeBody`) and action
 * contracts (`LauncherWidgetActionDescriptor` / `LauncherWidgetActionResult`) as built-in
 * host widgets, while enforcing fail-closed validation (structured-clone safety, byte ceiling,
 * refresh floor, and error-isolated action callbacks) at the plugin boundary.
 */

import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetActionResult,
  LauncherWidgetCategory,
  LauncherWidgetDeclarativeBody,
  LauncherWidgetPrimaryAction,
  LauncherWidgetSpan,
  LauncherWidgetStatus,
} from '../../core-box/launcher-widgets'
import type {
  PluginLauncherWidgetActionPayload,
  PluginLauncherWidgetOperationResult,
  PluginLauncherWidgetPushSnapshotRequest,
  PluginLauncherWidgetRegisterRequest,
  PluginLauncherWidgetVisibilityPayload,
} from '../../transport/sdk/domains/launcher-widgets'
import type { ITuffTransport } from '../../transport/types'
import {
  isLauncherWidgetCategory,
  isLauncherWidgetSpan,
  isLauncherWidgetStatus,
  LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS,
  LAUNCHER_WIDGET_SNAPSHOT_MAX_BYTES,
  LAUNCHER_WIDGET_SPANS,
  validateLauncherWidgetBody,
  validateLauncherWidgetSnapshot,
  validateStructuredCloneSafe,
} from '../../core-box/launcher-widgets'
import { createPluginTuffTransport } from '../../transport'
import { PluginLauncherWidgetEvents } from '../../transport/sdk/domains/launcher-widgets'
import { ensureRendererChannel } from './channel'
import { tryGetPluginSdkApi } from './plugin-info'

export type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetActionResult,
  LauncherWidgetCategory,
  LauncherWidgetDeclarativeBody,
  LauncherWidgetPrimaryAction,
  LauncherWidgetSpan,
  LauncherWidgetStatus,
  PluginLauncherWidgetActionPayload,
  PluginLauncherWidgetOperationResult,
  PluginLauncherWidgetVisibilityPayload,
}

const PLUGIN_WIDGET_ID_RE = /^[a-z0-9][\w.-]{0,63}$/i
const SAFE_ICON_TOKEN_RE = /^[\w:-]{1,80}$/
const MAX_TITLE_CHARS = 80
const MAX_DESCRIPTION_CHARS = 240
const MAX_ACTION_RESULT_BYTES = 8 * 1024

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

function validateWidgetId(widgetId: unknown): string | null {
  if (typeof widgetId !== 'string')
    return null
  const trimmed = widgetId.trim()
  if (!trimmed || !PLUGIN_WIDGET_ID_RE.test(trimmed))
    return null
  return trimmed
}

export interface PluginLauncherWidgetDefinition {
  widgetId: string
  title: string
  description?: string
  icon: string
  category?: LauncherWidgetCategory
  minSpan?: LauncherWidgetSpan
  defaultSpan?: LauncherWidgetSpan
  maxSpan?: LauncherWidgetSpan
  allowedSpans?: readonly LauncherWidgetSpan[]
  supportsPaging?: boolean
  supportsPrivacyMask?: boolean
  configurable?: boolean
  /** Minimum refresh interval in ms (`0` for push-only, or `>= 5000`). */
  refreshIntervalMs?: number
  previewBody?: LauncherWidgetDeclarativeBody
}

export interface PluginLauncherWidgetSnapshotInput {
  widgetId: string
  cardId?: string
  status: LauncherWidgetStatus
  body: LauncherWidgetDeclarativeBody
  reasonCode?: string
  reasonMessageKey?: string
  title?: string
  icon?: string
  pageIndex?: number
  pageCount?: number
  masked?: boolean
  primaryAction?: LauncherWidgetPrimaryAction
  actions?: LauncherWidgetActionDescriptor[]
  data?: Record<string, unknown>
  updatedAt?: number
}

export type PluginLauncherWidgetActionHandler = (
  event: PluginLauncherWidgetActionPayload,
) => Promise<LauncherWidgetActionResult> | LauncherWidgetActionResult

export type PluginLauncherWidgetVisibilityHandler = (
  payload: PluginLauncherWidgetVisibilityPayload,
) => void

export interface PluginLauncherWidgetsSdkOptions {
  sdkapi?: number
  maxSnapshotBytes?: number
}

export interface PluginLauncherWidgetsSdk {
  registerWidget: (
    definition: PluginLauncherWidgetDefinition,
  ) => Promise<PluginLauncherWidgetOperationResult>
  unregisterWidget: (widgetId: string) => Promise<PluginLauncherWidgetOperationResult>
  pushSnapshot: (
    snapshot: PluginLauncherWidgetSnapshotInput,
  ) => Promise<PluginLauncherWidgetOperationResult>
  onAction: {
    (handler: PluginLauncherWidgetActionHandler): () => void
    (widgetId: string, handler: PluginLauncherWidgetActionHandler): () => void
  }
  onVisibilityChange: (handler: PluginLauncherWidgetVisibilityHandler) => () => void
}

export type PluginLauncherWidgetsTransport = Pick<ITuffTransport, 'send' | 'on'>

function validateDefinition(
  definition: unknown,
): { ok: true, request: PluginLauncherWidgetRegisterRequest } | { ok: false, code: string, reason: string } {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition))
    return { ok: false, code: 'INVALID_DEFINITION', reason: 'definition-not-object' }

  const raw = definition as Record<string, unknown>
  const widgetId = validateWidgetId(raw.widgetId)
  if (!widgetId)
    return { ok: false, code: 'INVALID_WIDGET_ID', reason: 'widgetId-must-match-slug' }

  if (typeof raw.title !== 'string' || hasControlChar(raw.title))
    return { ok: false, code: 'INVALID_TITLE', reason: 'title-must-be-clean-string' }
  const title = raw.title.trim()
  if (!title || title.length > MAX_TITLE_CHARS)
    return { ok: false, code: 'INVALID_TITLE', reason: 'title-length-out-of-bounds' }

  let description: string | undefined
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string' || hasControlChar(raw.description))
      return { ok: false, code: 'INVALID_DESCRIPTION', reason: 'description-must-be-clean-string' }
    const trimmedDesc = raw.description.trim()
    if (trimmedDesc.length > MAX_DESCRIPTION_CHARS)
      return { ok: false, code: 'INVALID_DESCRIPTION', reason: 'description-too-long' }
    if (trimmedDesc)
      description = trimmedDesc
  }

  if (typeof raw.icon !== 'string' || !SAFE_ICON_TOKEN_RE.test(raw.icon.trim()))
    return { ok: false, code: 'INVALID_ICON', reason: 'icon-token-invalid' }
  const icon = raw.icon.trim()

  let category: LauncherWidgetCategory | undefined
  if (raw.category !== undefined) {
    if (!isLauncherWidgetCategory(raw.category))
      return { ok: false, code: 'INVALID_CATEGORY', reason: 'unsupported-category' }
    category = raw.category
  }

  let allowedSpans: LauncherWidgetSpan[] | undefined
  if (raw.allowedSpans !== undefined) {
    if (!Array.isArray(raw.allowedSpans) || raw.allowedSpans.length === 0)
      return { ok: false, code: 'INVALID_SPANS', reason: 'allowedSpans-must-be-non-empty' }
    const parsed: LauncherWidgetSpan[] = []
    for (const s of raw.allowedSpans) {
      if (!isLauncherWidgetSpan(s))
        return { ok: false, code: 'INVALID_SPANS', reason: 'allowedSpans-contains-invalid-span' }
      if (!parsed.includes(s))
        parsed.push(s)
    }
    parsed.sort((a, b) => a - b)
    allowedSpans = parsed
  }

  if (raw.minSpan !== undefined && !isLauncherWidgetSpan(raw.minSpan))
    return { ok: false, code: 'INVALID_SPANS', reason: 'invalid-minSpan' }
  if (raw.defaultSpan !== undefined && !isLauncherWidgetSpan(raw.defaultSpan))
    return { ok: false, code: 'INVALID_SPANS', reason: 'invalid-defaultSpan' }
  if (raw.maxSpan !== undefined && !isLauncherWidgetSpan(raw.maxSpan))
    return { ok: false, code: 'INVALID_SPANS', reason: 'invalid-maxSpan' }

  const minSpan = (raw.minSpan as LauncherWidgetSpan | undefined) ?? allowedSpans?.[0] ?? 3
  const maxSpan = (raw.maxSpan as LauncherWidgetSpan | undefined) ?? allowedSpans?.[allowedSpans.length - 1] ?? 6
  const effectiveAllowed = allowedSpans ?? LAUNCHER_WIDGET_SPANS.filter(s => s >= minSpan && s <= maxSpan)
  const defaultSpan = (raw.defaultSpan as LauncherWidgetSpan | undefined) ?? effectiveAllowed[0] ?? 4

  if (
    minSpan > maxSpan
    || defaultSpan < minSpan
    || defaultSpan > maxSpan
    || !effectiveAllowed.includes(defaultSpan)
    || effectiveAllowed.some(s => s < minSpan || s > maxSpan)
  ) {
    return { ok: false, code: 'INVALID_SPANS', reason: 'span-bounds-inconsistent' }
  }

  let refreshIntervalMs: number | undefined
  if (raw.refreshIntervalMs !== undefined) {
    if (typeof raw.refreshIntervalMs !== 'number' || !Number.isFinite(raw.refreshIntervalMs) || raw.refreshIntervalMs < 0)
      return { ok: false, code: 'INVALID_REFRESH_INTERVAL', reason: 'refreshIntervalMs-must-be-non-negative' }
    if (raw.refreshIntervalMs > 0 && raw.refreshIntervalMs < LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS) {
      return {
        ok: false,
        code: 'INVALID_REFRESH_INTERVAL',
        reason: `refreshIntervalMs-below-minimum:${LAUNCHER_WIDGET_MIN_PLUGIN_REFRESH_MS}`,
      }
    }
    refreshIntervalMs = Math.floor(raw.refreshIntervalMs)
  }

  let previewBody: LauncherWidgetDeclarativeBody | undefined
  if (raw.previewBody !== undefined) {
    const bodyCheck = validateLauncherWidgetBody(raw.previewBody)
    if (!bodyCheck.ok)
      return { ok: false, code: 'INVALID_PREVIEW_BODY', reason: bodyCheck.reason }
    previewBody = bodyCheck.body
  }

  return {
    ok: true,
    request: {
      widgetId,
      title,
      ...(description !== undefined ? { description } : {}),
      icon,
      ...(category !== undefined ? { category } : {}),
      minSpan,
      defaultSpan,
      maxSpan,
      allowedSpans: effectiveAllowed,
      ...(typeof raw.supportsPaging === 'boolean' ? { supportsPaging: raw.supportsPaging } : {}),
      ...(typeof raw.supportsPrivacyMask === 'boolean' ? { supportsPrivacyMask: raw.supportsPrivacyMask } : {}),
      ...(typeof raw.configurable === 'boolean' ? { configurable: raw.configurable } : {}),
      ...(refreshIntervalMs !== undefined ? { refreshIntervalMs } : {}),
      ...(previewBody !== undefined ? { previewBody } : {}),
    },
  }
}

function withSdkApi<T extends object>(
  payload: T,
  sdkapi: number | undefined,
): T & { _sdkapi?: number } {
  return typeof sdkapi === 'number' ? { ...payload, _sdkapi: sdkapi } : payload
}

const FORBIDDEN_PARAM_KEYS = new Set<string>(['__proto__', 'prototype', 'constructor'])

function sanitizeActionMessageParams(
  raw: unknown,
): Record<string, string | number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return undefined
  const proto = Object.getPrototypeOf(raw)
  if (proto !== Object.prototype && proto !== null)
    return undefined
  const record = raw as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0 || keys.length > 16)
    return undefined
  const out: Record<string, string | number> = {}
  for (const key of keys) {
    if (FORBIDDEN_PARAM_KEYS.has(key) || hasControlChar(key) || key.length > 64)
      return undefined
    const entry = record[key]
    if (typeof entry === 'string') {
      if (hasControlChar(entry) || entry.length > 120)
        return undefined
      out[key] = entry
    }
    else if (typeof entry === 'number' && Number.isFinite(entry)) {
      out[key] = entry
    }
    else {
      return undefined
    }
  }
  return out
}

function sanitizeActionResult(result: unknown): LauncherWidgetActionResult {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return {
      ok: false,
      code: 'INVALID_ACTION_RESULT',
      messageKey: 'corebox.widgets.feedback.actionFailed',
    }
  }
  const cloneCheck = validateStructuredCloneSafe(result, { maxBytes: MAX_ACTION_RESULT_BYTES })
  if (!cloneCheck.ok) {
    return {
      ok: false,
      code: 'INVALID_ACTION_RESULT',
      messageKey: 'corebox.widgets.feedback.actionFailed',
    }
  }
  const raw = result as Record<string, unknown>
  if (typeof raw.ok !== 'boolean') {
    return {
      ok: false,
      code: 'INVALID_ACTION_RESULT',
      messageKey: 'corebox.widgets.feedback.actionFailed',
    }
  }
  const safeCode = typeof raw.code === 'string' && !hasControlChar(raw.code) && raw.code.trim()
    ? raw.code.trim().slice(0, 64)
    : undefined
  const safeMessageKey = typeof raw.messageKey === 'string' && !hasControlChar(raw.messageKey) && raw.messageKey.trim()
    ? raw.messageKey.trim().slice(0, 120)
    : undefined
  const safeMessageParams = sanitizeActionMessageParams(raw.messageParams)
  const sanitized: LauncherWidgetActionResult = {
    ok: raw.ok,
    ...(safeCode !== undefined ? { code: safeCode } : {}),
    ...(safeMessageKey !== undefined ? { messageKey: safeMessageKey } : {}),
    ...(safeMessageParams !== undefined ? { messageParams: safeMessageParams } : {}),
    ...(typeof raw.closeCoreBox === 'boolean' ? { closeCoreBox: raw.closeCoreBox } : {}),
  }
  if (raw.snapshot !== undefined) {
    const snapCheck = validateLauncherWidgetSnapshot(raw.snapshot)
    if (snapCheck.ok)
      sanitized.snapshot = snapCheck.snapshot
  }
  return sanitized
}

/**
 * Creates a fail-closed Plugin Launcher Widgets SDK bound to the given plugin transport.
 */
export function createPluginLauncherWidgetsSdk(
  transport: PluginLauncherWidgetsTransport,
  options: PluginLauncherWidgetsSdkOptions = {},
): PluginLauncherWidgetsSdk {
  const sdkapi = options.sdkapi
  const maxSnapshotBytes = options.maxSnapshotBytes ?? LAUNCHER_WIDGET_SNAPSHOT_MAX_BYTES

  const registerWidget = async (
    definition: PluginLauncherWidgetDefinition,
  ): Promise<PluginLauncherWidgetOperationResult> => {
    const validated = validateDefinition(definition)
    if (!validated.ok)
      return { ok: false, code: validated.code, reason: validated.reason }
    return transport.send(
      PluginLauncherWidgetEvents.register,
      withSdkApi(validated.request, sdkapi),
    )
  }

  const unregisterWidget = async (
    widgetId: string,
  ): Promise<PluginLauncherWidgetOperationResult> => {
    const safeId = validateWidgetId(widgetId)
    if (!safeId)
      return { ok: false, code: 'INVALID_WIDGET_ID', reason: 'widgetId-must-match-slug' }
    return transport.send(
      PluginLauncherWidgetEvents.unregister,
      withSdkApi({ widgetId: safeId }, sdkapi),
    )
  }

  const pushSnapshot = async (
    input: PluginLauncherWidgetSnapshotInput,
  ): Promise<PluginLauncherWidgetOperationResult> => {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return { ok: false, code: 'INVALID_SNAPSHOT', reason: 'snapshot-not-object' }

    const safeWidgetId = validateWidgetId(input.widgetId)
    if (!safeWidgetId)
      return { ok: false, code: 'INVALID_WIDGET_ID', reason: 'widgetId-must-match-slug' }

    if (!isLauncherWidgetStatus(input.status))
      return { ok: false, code: 'INVALID_STATUS', reason: 'invalid-snapshot-status' }

    const candidateSnapshot = {
      cardId: typeof input.cardId === 'string' && input.cardId.trim()
        ? input.cardId.trim()
        : `plugin:${safeWidgetId}`,
      widgetType: safeWidgetId,
      source: 'plugin' as const,
      status: input.status,
      body: input.body,
      updatedAt: typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
        ? Math.floor(input.updatedAt)
        : Date.now(),
      ...(input.reasonCode !== undefined ? { reasonCode: input.reasonCode } : {}),
      ...(input.reasonMessageKey !== undefined ? { reasonMessageKey: input.reasonMessageKey } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.icon !== undefined ? { icon: input.icon } : {}),
      ...(input.pageIndex !== undefined ? { pageIndex: input.pageIndex } : {}),
      ...(input.pageCount !== undefined ? { pageCount: input.pageCount } : {}),
      ...(input.masked !== undefined ? { masked: input.masked } : {}),
      ...(input.primaryAction !== undefined ? { primaryAction: input.primaryAction } : {}),
      ...(input.actions !== undefined ? { actions: input.actions } : {}),
      ...(input.data !== undefined ? { data: input.data } : {}),
    }

    const validated = validateLauncherWidgetSnapshot(candidateSnapshot, { maxBytes: maxSnapshotBytes })
    if (!validated.ok)
      return { ok: false, code: 'INVALID_SNAPSHOT', reason: validated.reason }

    const request: PluginLauncherWidgetPushSnapshotRequest = {
      widgetId: safeWidgetId,
      ...(input.cardId !== undefined ? { cardId: validated.snapshot.cardId } : {}),
      status: validated.snapshot.status,
      body: validated.snapshot.body,
      updatedAt: validated.snapshot.updatedAt,
      ...(validated.snapshot.reasonCode !== undefined ? { reasonCode: validated.snapshot.reasonCode } : {}),
      ...(validated.snapshot.reasonMessageKey !== undefined ? { reasonMessageKey: validated.snapshot.reasonMessageKey } : {}),
      ...(validated.snapshot.title !== undefined ? { title: validated.snapshot.title } : {}),
      ...(validated.snapshot.icon !== undefined ? { icon: validated.snapshot.icon } : {}),
      ...(validated.snapshot.pageIndex !== undefined ? { pageIndex: validated.snapshot.pageIndex } : {}),
      ...(validated.snapshot.pageCount !== undefined ? { pageCount: validated.snapshot.pageCount } : {}),
      ...(validated.snapshot.masked !== undefined ? { masked: validated.snapshot.masked } : {}),
      ...(validated.snapshot.primaryAction !== undefined ? { primaryAction: validated.snapshot.primaryAction } : {}),
      ...(validated.snapshot.actions !== undefined ? { actions: validated.snapshot.actions } : {}),
      ...(validated.snapshot.data !== undefined ? { data: validated.snapshot.data } : {}),
    }

    return transport.send(
      PluginLauncherWidgetEvents.pushSnapshot,
      withSdkApi(request, sdkapi),
    )
  }

  const widgetActionHandlers = new Map<string, Set<PluginLauncherWidgetActionHandler>>()
  const wildcardActionHandlers = new Set<PluginLauncherWidgetActionHandler>()
  let actionTransportDisposer: (() => void) | null = null

  const hasAnyActionHandler = (): boolean =>
    wildcardActionHandlers.size > 0 || widgetActionHandlers.size > 0

  const ensureActionTransportSubscription = (): void => {
    if (actionTransportDisposer)
      return
    actionTransportDisposer = transport.on(
      PluginLauncherWidgetEvents.actionRequested,
      async (payload) => {
        const specific = widgetActionHandlers.get(payload.widgetId)
        const target = specific && specific.size > 0
          ? [...specific][specific.size - 1]
          : wildcardActionHandlers.size > 0
            ? [...wildcardActionHandlers][wildcardActionHandlers.size - 1]
            : undefined

        if (!target) {
          return {
            ok: false,
            code: 'ACTION_UNAVAILABLE',
            messageKey: 'corebox.widgets.feedback.actionUnavailable',
          }
        }
        try {
          const result = await target(payload)
          return sanitizeActionResult(result)
        }
        catch {
          return {
            ok: false,
            code: 'PLUGIN_ACTION_ERROR',
            messageKey: 'corebox.widgets.feedback.actionFailed',
          }
        }
      },
    )
  }

  const releaseActionTransportIfIdle = (): void => {
    if (!hasAnyActionHandler() && actionTransportDisposer) {
      actionTransportDisposer()
      actionTransportDisposer = null
    }
  }

  function onAction(handler: PluginLauncherWidgetActionHandler): () => void
  function onAction(widgetId: string, handler: PluginLauncherWidgetActionHandler): () => void
  function onAction(
    widgetIdOrHandler: string | PluginLauncherWidgetActionHandler,
    maybeHandler?: PluginLauncherWidgetActionHandler,
  ): () => void {
    const filterWidgetId = typeof widgetIdOrHandler === 'string'
      ? validateWidgetId(widgetIdOrHandler)
      : null
    const handler = typeof widgetIdOrHandler === 'function' ? widgetIdOrHandler : maybeHandler

    if (typeof widgetIdOrHandler === 'string' && !filterWidgetId)
      return () => {}
    if (typeof handler !== 'function')
      return () => {}

    if (filterWidgetId) {
      let set = widgetActionHandlers.get(filterWidgetId)
      if (!set) {
        set = new Set()
        widgetActionHandlers.set(filterWidgetId, set)
      }
      set.add(handler)
    }
    else {
      wildcardActionHandlers.add(handler)
    }

    ensureActionTransportSubscription()

    let disposed = false
    return () => {
      if (disposed)
        return
      disposed = true
      if (filterWidgetId) {
        const set = widgetActionHandlers.get(filterWidgetId)
        set?.delete(handler)
        if (set && set.size === 0)
          widgetActionHandlers.delete(filterWidgetId)
      }
      else {
        wildcardActionHandlers.delete(handler)
      }
      releaseActionTransportIfIdle()
    }
  }

  const onVisibilityChange = (handler: PluginLauncherWidgetVisibilityHandler): () => void => {
    if (typeof handler !== 'function')
      return () => {}
    return transport.on(PluginLauncherWidgetEvents.visibilityChanged, (payload) => {
      try {
        handler(payload)
      }
      catch {
        // Isolate plugin visibility listener failures so transport never throws.
      }
    })
  }

  return {
    registerWidget,
    unregisterWidget,
    pushSnapshot,
    onAction,
    onVisibilityChange,
  }
}

/**
 * Convenience hook for plugins running inside a Tuff plugin renderer context.
 * Fails closed if the plugin channel bridge is unavailable.
 */
export function useLauncherWidgetsSdk(
  options?: Omit<PluginLauncherWidgetsSdkOptions, 'sdkapi'>,
): PluginLauncherWidgetsSdk {
  const channel = ensureRendererChannel(
    '[Plugin Launcher Widgets SDK] Channel not available. Make sure this runs in a plugin renderer context.',
  )
  const transport = createPluginTuffTransport(channel)
  return createPluginLauncherWidgetsSdk(transport, {
    ...options,
    sdkapi: tryGetPluginSdkApi(),
  })
}

export const usePluginLauncherWidgetsSdk = useLauncherWidgetsSdk
