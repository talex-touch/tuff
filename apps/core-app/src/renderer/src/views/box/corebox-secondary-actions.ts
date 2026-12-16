import type { IProviderActivate, TuffItem } from '@talex-touch/utils'
import type { CoreBoxPreviewCopyRequest } from '@talex-touch/utils/transport/events/types'
import type { ITuffTransport } from '@talex-touch/utils/transport/types'
import { AppEvents, ClipboardEvents, CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { showCoreBoxFooterFeedback } from '~/modules/box/meta-actions/footer-feedback'
import { devLog } from '~/utils/dev-log'

export function isPluginWidgetRenderItem(item: TuffItem | null | undefined): item is TuffItem {
  const render = item?.render
  if (render?.mode !== 'custom') return false
  const custom = render.custom
  if (!custom || !['vue', 'webcomponent', 'arrow'].includes(custom.type) || !custom.content) {
    return false
  }
  return custom.content !== 'core-preview-card' && custom.content !== 'core-intelligence-answer'
}

function getCoreBoxPluginActivationKey(activation: IProviderActivate): string | null {
  if (activation.id !== 'plugin-features') return null
  const meta = activation.meta as Record<string, unknown> | null | undefined
  const pluginName = typeof meta?.pluginName === 'string' ? meta.pluginName : ''
  const featureId = typeof meta?.featureId === 'string' ? meta.featureId : ''
  return pluginName && featureId ? `${pluginName}:${featureId}` : null
}

function mergeCoreBoxWidgetActivationState(
  next: IProviderActivate[] | null,
  previous: IProviderActivate[] | null
): IProviderActivate[] | null {
  if (!next?.length || !previous?.length) return next

  return next.map((activation) => {
    const activationKey = getCoreBoxPluginActivationKey(activation)
    if (!activationKey) return activation
    const previousActivation = previous.find(
      (candidate) => getCoreBoxPluginActivationKey(candidate) === activationKey
    )
    if (!previousActivation) return activation

    const nextMeta = (activation.meta ?? {}) as Record<string, unknown>
    const previousMeta = (previousActivation.meta ?? {}) as Record<string, unknown>
    const nextFeature = nextMeta.feature as TuffItem | undefined
    const previousFeature = previousMeta.feature as TuffItem | undefined
    const widgetFeature = isPluginWidgetRenderItem(nextFeature)
      ? nextFeature
      : isPluginWidgetRenderItem(previousFeature)
        ? previousFeature
        : null
    if (!widgetFeature) return activation
    const activationFeature = isPluginWidgetRenderItem(nextFeature)
      ? (nextMeta.activationFeature ?? previousMeta.activationFeature ?? previousFeature)
      : nextFeature

    return {
      ...previousActivation,
      ...activation,
      meta: {
        ...previousMeta,
        ...nextMeta,
        ...(activationFeature ? { activationFeature } : {}),
        feature: widgetFeature
      }
    }
  })
}

export function normalizeCoreBoxActivationState(state: unknown): IProviderActivate[] | null {
  if (!state) return null
  if (Array.isArray(state)) return state.length > 0 ? (state as IProviderActivate[]) : null
  if (typeof state !== 'object') return null

  const activeProviders = (state as { activeProviders?: unknown }).activeProviders
  if (!Array.isArray(activeProviders) || activeProviders.length === 0) return null

  return activeProviders
    .map<IProviderActivate | null>((provider) => {
      if (
        provider &&
        typeof provider === 'object' &&
        typeof (provider as { id?: unknown }).id === 'string'
      ) {
        return provider as IProviderActivate
      }

      if (typeof provider !== 'string' || provider.length === 0) {
        return null
      }

      if (provider.startsWith('plugin-features:')) {
        const pluginName = provider.slice('plugin-features:'.length)
        return {
          id: 'plugin-features',
          meta: pluginName ? { pluginName } : undefined
        }
      }
      return { id: provider }
    })
    .filter((activation): activation is IProviderActivate => Boolean(activation))
}

export function resolveNextCoreBoxActivations(
  state: unknown,
  previous: IProviderActivate[] | null
): { activations: IProviderActivate[] | null; widgetFeature: TuffItem | null } {
  const activations = mergeCoreBoxWidgetActivationState(
    normalizeCoreBoxActivationState(state),
    previous
  )
  const widgetFeature =
    activations
      ?.map((activation) => {
        const feature = (activation.meta as { feature?: TuffItem } | undefined)?.feature
        return isPluginWidgetRenderItem(feature) ? feature : null
      })
      .find((feature): feature is TuffItem => Boolean(feature)) ?? null
  return { activations, widgetFeature }
}

export async function executeWidgetHostAction(options: {
  payload: { actionId: string; payload?: Record<string, unknown> }
  item: TuffItem
  transport: Pick<ITuffTransport, 'send'>
  executeAction: (actionId: string, item: TuffItem) => Promise<void>
  applyActivationState: (state: unknown) => void
}): Promise<void> {
  const { payload, item, transport, executeAction, applyActivationState } = options
  if (!payload?.actionId) return

  const meta = (item.meta ?? {}) as NonNullable<TuffItem['meta']> & {
    payload?: Record<string, unknown>
  }
  const actionItem = {
    ...item,
    meta: {
      ...meta,
      actionId: payload.actionId,
      payload: {
        ...(meta.payload ?? {}),
        ...(payload.payload ?? {})
      }
    }
  }

  const declaredAction = actionItem.actions?.find((action) => action.id === payload.actionId)
  if (declaredAction?.type === 'navigate') {
    await executeAction(payload.actionId, actionItem)
    return
  }

  const activationState = await transport.send(CoreBoxEvents.item.execute, {
    eventId: crypto.randomUUID(),
    item: JSON.parse(JSON.stringify(actionItem)),
    actionId: payload.actionId
  })
  if (activationState !== null && activationState !== undefined) {
    applyActivationState(activationState)
  }
}

export async function copyCoreBoxPreview(options: {
  payload: CoreBoxPreviewCopyRequest
  transport: Pick<ITuffTransport, 'send'>
  t: (key: string) => string
}): Promise<void> {
  const { payload, transport, t } = options
  if (payload.item) {
    try {
      await transport.send(CoreBoxEvents.item.execute, { item: payload.item })
      showCoreBoxFooterFeedback(t('corebox.previewCopied'))
    } catch {
      showCoreBoxFooterFeedback(t('corebox.copyFailed'), 'error')
    }
    return
  }

  if (!payload.value) return
  try {
    await transport.send(ClipboardEvents.write, { text: payload.value })
    showCoreBoxFooterFeedback(t('corebox.previewCopied'))
  } catch {
    showCoreBoxFooterFeedback(t('corebox.copyFailed'), 'error')
  }
}

export async function openCoreBoxPreviewWith(options: {
  item: TuffItem | undefined
  applicationId: string
  transport: Pick<ITuffTransport, 'send'>
  t: (key: string) => string
}): Promise<void> {
  const { item, applicationId, transport, t } = options
  const filePath = item?.meta?.file?.path
  if (!filePath) return

  if (!applicationId) {
    showCoreBoxFooterFeedback(t('fileInfo.deepMatchNavigationUnsupported'), 'error')
    return
  }
  try {
    const match = item?.meta?.deepMatch
    const result = await transport.send(AppEvents.fileIndex.openWith, {
      path: filePath,
      applicationId,
      lineNumber: match?.lineNumber,
      pageNumber: match?.pageNumber
    })
    if (!result.success) {
      showCoreBoxFooterFeedback(
        t(
          result.errorCode === 'FILE_INDEX_OPEN_WITH_NAVIGATION_UNSUPPORTED'
            ? 'fileInfo.deepMatchNavigationUnsupported'
            : 'corebox.actions.failed'
        ),
        'error'
      )
      return
    }
  } catch {
    devLog('[CoreBox] Preview open-with failed')
    showCoreBoxFooterFeedback(t('corebox.actions.failed'), 'error')
    return
  }

  void transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
}

export function navigateFromCoreBox(transport: Pick<ITuffTransport, 'send'>, path: string): void {
  void transport.send(CoreBoxEvents.ui.hide, undefined).catch(() => {})
  const routerInstance = (
    window as Window & { __VUE_ROUTER__?: { push: (p: string) => Promise<unknown> } }
  ).__VUE_ROUTER__
  if (routerInstance) {
    void routerInstance.push(path).catch(() => {})
  } else {
    void transport.send(AppEvents.window.navigate, { path }).catch(() => {})
  }
}
