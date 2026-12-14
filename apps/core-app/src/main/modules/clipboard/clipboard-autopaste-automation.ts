import type {
  ClipboardActionResult,
  ClipboardApplyRequest,
  ClipboardCopyAndPasteRequest
} from '@talex-touch/utils/transport/events/types'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type { NativeImage } from 'electron'
import type { ClipboardApplyPayload } from './clipboard-request-normalizer'
import type { IClipboardItem } from './clipboard-history-persistence'
import type { LogOptions } from '../../utils/logger'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  osAdapterDegraded,
  osAdapterUnsupported,
  withOSAdapterResult,
  type OSAdapterHandlerResult,
  type OSAdapterResult
} from '@talex-touch/utils/electron'
import { clipboard } from 'electron'
import { t } from '../../utils/i18n-helper'
import { notificationModule } from '../notification'
import { getAutoPasteCapabilityPatch } from '../platform/capability-adapter'
import { sendPlatformShortcut } from '../system/desktop-shortcut'
import { getClipboardPorts } from './clipboard-ports'
import {
  autoPasteFailedMessage,
  ClipboardActionRuntimeError,
  normalizeClipboardActionError,
  summarizeClipboardApplyPayload
} from './clipboard-action-diagnostics'
import { createNativeImageFromClipboardSource } from './clipboard-image-persistence'
import { buildApplyPayloadFromCopyAndPaste } from './clipboard-request-normalizer'
import { withClipboardCaptureSuppressed } from './clipboard-capture-suppression'
import { restoreClipboard, snapshotClipboard } from './clipboard-snapshot'

export const CLIPBOARD_AUTOPASTE_UNSUPPORTED_REASON_CODE =
  'CLIPBOARD_AUTOPASTE_UNSUPPORTED_PLATFORM'
export const CLIPBOARD_AUTOPASTE_CAPABILITY_UNSUPPORTED_REASON_CODE =
  'CLIPBOARD_AUTOPASTE_CAPABILITY_UNSUPPORTED'
export const CLIPBOARD_AUTOPASTE_DEGRADED_REASON_CODE = 'CLIPBOARD_AUTOPASTE_DEGRADED'

export interface ClipboardAutoPastePlatformPolicy {
  method: 'applescript-keystroke' | 'powershell-sendkeys' | 'xdotool-key'
  requiresCapabilityCheck: boolean
  defaultDelayMs: number
}

export interface ResolveClipboardAutoPastePolicyOptions {
  platform?: NodeJS.Platform
  capabilitySupportLevel?: 'supported' | 'best_effort' | 'unsupported'
  capabilityIssueCode?: string
  capabilityReason?: string
  capabilityRecovery?: string
}

export function resolveClipboardAutoPastePolicy(
  options?: ResolveClipboardAutoPastePolicyOptions
): OSAdapterResult<ClipboardAutoPastePlatformPolicy> {
  const capabilityLevel = options?.capabilitySupportLevel
  const resolvePlatformOutcome = (
    policy: ClipboardAutoPastePlatformPolicy,
    defaultRecovery: string
  ): OSAdapterHandlerResult<ClipboardAutoPastePlatformPolicy> => {
    if (capabilityLevel === 'unsupported') {
      return osAdapterUnsupported(
        options?.capabilityIssueCode || CLIPBOARD_AUTOPASTE_CAPABILITY_UNSUPPORTED_REASON_CODE,
        options?.capabilityReason || options?.capabilityRecovery || defaultRecovery
      )
    }
    if (capabilityLevel === 'best_effort') {
      return osAdapterDegraded(
        options?.capabilityIssueCode || CLIPBOARD_AUTOPASTE_DEGRADED_REASON_CODE,
        {
          value: policy,
          recovery: options?.capabilityReason || options?.capabilityRecovery || defaultRecovery
        }
      )
    }
    return policy
  }

  return withOSAdapterResult<void, ClipboardAutoPastePlatformPolicy>({
    platform: options?.platform,
    darwin: () =>
      resolvePlatformOutcome(
        {
          method: 'applescript-keystroke',
          requiresCapabilityCheck: true,
          defaultDelayMs: 150
        },
        'Grant macOS Accessibility and Automation permissions for System Events to enable auto-paste.'
      ),
    win32: () =>
      resolvePlatformOutcome(
        {
          method: 'powershell-sendkeys',
          requiresCapabilityCheck: true,
          defaultDelayMs: 150
        },
        'Ensure Windows PowerShell is available and not blocked by execution policy to enable auto-paste.'
      ),
    linux: () =>
      resolvePlatformOutcome(
        {
          method: 'xdotool-key',
          requiresCapabilityCheck: true,
          defaultDelayMs: 150
        },
        'Install xdotool in PATH on Linux to enable auto-paste.'
      ),
    unsupportedReasonCode: CLIPBOARD_AUTOPASTE_UNSUPPORTED_REASON_CODE,
    unsupportedRecovery:
      'Clipboard auto-paste is only supported on macOS, Windows, and Linux; copy-only mode remains available.'
  })
}

export interface ClipboardAutopasteAutomationOptions {
  hasDatabase: () => boolean
  getItemById: (id: number) => Promise<IClipboardItem | null>
  rememberFreshness: (item: IClipboardItem) => void
  primeImage?: (image: NativeImage) => void
  primeFiles?: (files: string[]) => void
  markText?: (text: string) => void
  onWrite?: () => void
  platform?: NodeJS.Platform
  logWarn: (message: string, data?: LogOptions) => void
  logError: (message: string, data?: LogOptions) => void
  logDebug: (message: string, data?: LogOptions) => void
}

export function parseClipboardFileList(content?: string | null): string[] {
  if (!content) return []
  try {
    const parsed = JSON.parse(content)
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (entry): entry is string => typeof entry === 'string' && entry.length > 0
      )
    }
  } catch {
    return []
  }
  return []
}

function wait(ms: number): Promise<void> {
  if (!ms || ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class ClipboardAutopasteAutomation {
  constructor(private readonly options: ClipboardAutopasteAutomationOptions) {}

  private getPlatform(): NodeJS.Platform {
    return this.options.platform ?? process.platform
  }

  public toActionFailureResult(
    error: unknown,
    logMessage: string,
    meta: Record<string, unknown> = {},
    fallbackMessage?: string,
    options: { notify?: boolean } = {}
  ): ClipboardActionResult {
    const failure = normalizeClipboardActionError(error, fallbackMessage)
    this.options.logWarn(logMessage, {
      error: failure.originalError,
      meta: {
        ...meta,
        code: failure.code,
        message: failure.message
      }
    })

    if (options.notify) {
      this.notifyAutoPasteFailure(failure)
    }

    return {
      success: false,
      message: failure.message,
      code: failure.code
    }
  }

  public async handleApplyRequest(
    request: ClipboardApplyRequest,
    context: HandlerContext
  ): Promise<ClipboardActionResult> {
    if (!this.options.hasDatabase()) {
      return this.toActionFailureResult(
        new ClipboardActionRuntimeError(
          'CLIPBOARD_DATABASE_UNAVAILABLE',
          t('clipboardActions.databaseUnavailable')
        ),
        'Clipboard apply failed',
        {
          platform: this.getPlatform(),
          itemId: request?.id,
          pluginName: context.plugin?.name ?? null,
          autoPaste: request?.autoPaste !== false
        },
        t('clipboardActions.databaseUnavailable')
      )
    }

    let item: IClipboardItem | null = null
    try {
      item = await this.options.getItemById(request.id)
    } catch (error) {
      return this.toActionFailureResult(error, 'Clipboard apply lookup failed', {
        platform: this.getPlatform(),
        itemId: request?.id,
        pluginName: context.plugin?.name ?? null,
        autoPaste: request?.autoPaste !== false
      })
    }

    if (!item) {
      return this.toActionFailureResult(
        new ClipboardActionRuntimeError(
          'CLIPBOARD_ITEM_NOT_FOUND',
          t('clipboardActions.itemNotFound')
        ),
        'Clipboard apply failed',
        {
          platform: this.getPlatform(),
          itemId: request?.id,
          pluginName: context.plugin?.name ?? null,
          autoPaste: request?.autoPaste !== false
        },
        t('clipboardActions.itemNotFound')
      )
    }

    const applyPayload: ClipboardApplyPayload = { item }
    try {
      if (request.autoPaste === false) {
        this.writeItemToClipboard(item, applyPayload)
        return { success: true }
      }

      await this.applyToActiveApp(applyPayload)
      return { success: true }
    } catch (error) {
      return this.toActionFailureResult(
        error,
        'Clipboard apply failed',
        {
          ...summarizeClipboardApplyPayload(applyPayload),
          pluginName: context.plugin?.name ?? null,
          autoPaste: request?.autoPaste !== false
        },
        autoPasteFailedMessage(),
        { notify: true }
      )
    }
  }

  public async handleCopyAndPasteRequest(
    request: ClipboardCopyAndPasteRequest,
    context: HandlerContext
  ): Promise<ClipboardActionResult> {
    const applyPayload = buildApplyPayloadFromCopyAndPaste(request)
    try {
      await this.applyToActiveApp(applyPayload, { allowLocalFilePath: !context?.plugin })
      return { success: true }
    } catch (error) {
      return this.toActionFailureResult(
        error,
        'Clipboard copy-and-paste failed',
        {
          ...summarizeClipboardApplyPayload(applyPayload),
          pluginName: context.plugin?.name ?? null
        },
        autoPasteFailedMessage(),
        { notify: true }
      )
    }
  }
  /** Delivers voice text and restores the user's prior clipboard formats. */
  public async handleVoiceTextRequest(text: string): Promise<ClipboardActionResult> {
    const trimmed = text.trim()
    if (!trimmed)
      return {
        success: false,
        code: 'AUTO_PASTE_FAILED',
        message: t('clipboardActions.voiceTextEmpty')
      }

    return await withClipboardCaptureSuppressed(async () => {
      const snapshot = snapshotClipboard()
      try {
        await this.applyToActiveApp({ text: trimmed })
        if (!restoreClipboard(snapshot)) {
          return {
            success: false,
            code: 'AUTO_PASTE_FAILED',
            message: t('clipboardActions.voiceClipboardNotRestored')
          }
        }
        return { success: true }
      } catch (error) {
        restoreClipboard(snapshot)
        return this.toActionFailureResult(
          error,
          'Voice text auto-paste failed',
          { platform: this.getPlatform() },
          autoPasteFailedMessage()
        )
      }
    })
  }

  public normalizeApplyPayload(payload: ClipboardApplyPayload): IClipboardItem {
    if (!payload) {
      throw new Error('Clipboard apply payload is missing.')
    }

    const base = payload.item ?? {}
    const derivedType = payload.type ?? base.type ?? (payload.files ? 'files' : undefined)
    let resolvedType: IClipboardItem['type'] | null = derivedType ?? null

    if (!resolvedType) {
      if (payload.text !== undefined || payload.html !== undefined) {
        resolvedType = 'text'
      }
    }

    if (!resolvedType) {
      throw new Error('Unable to resolve clipboard content type for auto paste.')
    }

    if (resolvedType === 'text') {
      const content = payload.text ?? base.content ?? ''
      const rawContent = payload.html ?? base.rawContent ?? null
      return {
        type: 'text',
        content,
        rawContent
      }
    }

    if (resolvedType === 'image') {
      const content = base.content ?? payload.text
      if (!content) {
        throw new Error('Image clipboard item is missing data URL content.')
      }
      return {
        type: 'image',
        content
      }
    }

    const files = payload.files ?? parseClipboardFileList(base.content)
    if (!files.length) {
      throw new Error('File clipboard item has no file paths to apply.')
    }

    return {
      type: 'files',
      content: JSON.stringify(files)
    }
  }

  public writeItemToClipboard(
    item: IClipboardItem,
    payload: ClipboardApplyPayload,
    options?: { allowLocalFilePath?: boolean }
  ): void {
    if (item.type === 'text') {
      const html = item.rawContent ?? payload.html ?? undefined
      clipboard.write({
        text: item.content ?? '',
        html: html ?? undefined
      })
      this.options.markText?.(item.content ?? '')
      this.options.onWrite?.()
      return
    }

    if (item.type === 'image') {
      const source = item.content ?? ''
      const image = createNativeImageFromClipboardSource(source, {
        allowLocalFilePath: options?.allowLocalFilePath
      })
      if (image.isEmpty()) {
        throw new Error('Image clipboard item could not be reconstructed.')
      }
      clipboard.writeImage(image)
      this.options.primeImage?.(image)
      this.options.onWrite?.()
      return
    }

    const files = parseClipboardFileList(item.content)
    if (!files.length) {
      throw new Error('File clipboard item is empty.')
    }

    const resolvedPaths = files.map((filePath) => {
      try {
        return path.isAbsolute(filePath) ? filePath : path.resolve(filePath)
      } catch {
        return filePath
      }
    })

    const fileUrlContent = resolvedPaths
      .map((filePath) => pathToFileURL(filePath).toString())
      .join('\n')
    const buffer = Buffer.from(fileUrlContent, 'utf8')

    // Text first, then the file formats on top. clipboard.write() replaces the whole clipboard,
    // so writing the file URLs before it discarded all three and a paste into Finder or Explorer
    // got a plain string instead of the files (#782). writeBuffer sets one format without
    // clearing the others, so this order keeps both.
    clipboard.write({ text: resolvedPaths[0] ?? '' })

    try {
      for (const format of ['public.file-url', 'public.file-url-multiple', 'text/uri-list']) {
        clipboard.writeBuffer(format, buffer)
      }
    } catch (error) {
      this.options.logWarn('Failed to populate file clipboard formats', { error })
    }
    this.options.primeFiles?.(resolvedPaths)
    this.options.onWrite?.()
  }

  public async applyToActiveApp(
    payload: ClipboardApplyPayload,
    options?: { allowLocalFilePath?: boolean }
  ): Promise<void> {
    const item = this.normalizeApplyPayload(payload)

    if (typeof item.id === 'number') {
      this.options.rememberFreshness(item)
    }
    this.writeItemToClipboard(item, payload, options)

    if (payload.hideCoreBox !== false) {
      try {
        getClipboardPorts().coreBox.hideCoreBox()
      } catch (error) {
        this.options.logDebug('Failed to hide CoreBox before auto paste', { error })
      }
    }

    const delay = Number.isFinite(payload.delayMs) ? Math.max(0, Number(payload.delayMs)) : 150
    await wait(delay)

    await this.simulatePasteCommand()
  }

  private notifyAutoPasteFailure(failure: {
    code: ClipboardActionResult['code']
    message: string
  }): void {
    const code = failure.code ?? 'AUTO_PASTE_FAILED'
    notificationModule.showInternalSystemNotification({
      id: `clipboard-auto-paste-failed:${code}`,
      title: t('clipboardActions.notificationTitle'),
      message: failure.message,
      level: 'error',
      dedupeKey: `clipboard-auto-paste-failed:${code}`,
      system: { silent: false }
    })
  }

  private async simulatePasteCommand(): Promise<void> {
    const platformPolicy = resolveClipboardAutoPastePolicy({ platform: this.options.platform })
    try {
      if (platformPolicy.status === 'unsupported') {
        throw Object.assign(
          new Error(
            platformPolicy.recovery ||
              `Auto paste is not supported on platform: ${platformPolicy.platform}`
          ),
          {
            code: platformPolicy.reasonCode,
            recovery: platformPolicy.recovery
          }
        )
      }

      const autoPasteCapability = await getAutoPasteCapabilityPatch()
      const effectivePolicy = resolveClipboardAutoPastePolicy({
        platform: this.options.platform,
        capabilitySupportLevel: autoPasteCapability.supportLevel,
        capabilityIssueCode: autoPasteCapability.issueCode,
        capabilityReason: autoPasteCapability.reason,
        capabilityRecovery: autoPasteCapability.recovery
      })
      if (effectivePolicy.status === 'unsupported') {
        throw Object.assign(
          new Error(
            effectivePolicy.recovery ||
              `Auto paste is not supported on platform: ${effectivePolicy.platform}`
          ),
          {
            code: effectivePolicy.reasonCode,
            recovery: effectivePolicy.recovery
          }
        )
      }

      if (effectivePolicy.status === 'degraded') {
        this.options.logDebug('Simulating paste command under degraded platform capability', {
          meta: {
            platform: effectivePolicy.platform,
            reasonCode: effectivePolicy.reasonCode,
            recovery: effectivePolicy.recovery
          }
        })
      }

      if (this.options.platform) {
        await sendPlatformShortcut('paste', { platform: this.options.platform })
      } else {
        await sendPlatformShortcut('paste')
      }
    } catch (error) {
      const failure = normalizeClipboardActionError(error, autoPasteFailedMessage())
      this.options.logError('Failed to simulate paste command', {
        error: failure.originalError,
        meta: {
          code: failure.code,
          message: failure.message,
          platform: platformPolicy.platform
        }
      })
      throw new ClipboardActionRuntimeError(failure.code, failure.message, failure.originalError)
    }
  }
}
