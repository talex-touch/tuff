import type { TuffQuery } from '@talex-touch/utils'
import {
  PluginStatus,
  type IFeatureLifeCycle,
  type IFeatureTriggerResult,
  type IPluginFeature,
  type ITargetFeatureLifeCycle
} from '@talex-touch/utils/plugin'
import type { PluginLogger } from '@talex-touch/utils/plugin/node'
import type { TouchPlugin } from '../plugin'
import { isPromiseLike, snapshotLifecycleFeature } from '../plugin-feature'
import { PluginViewLoader } from '../view/plugin-view-loader'
import { widgetManager } from '../widget/widget-manager'
import type { PluginActivationCapabilityManager } from './plugin-activation-capability-service'

const TRIGGER_REFUSAL_STATUSES: Record<string, true> = {
  blocked: true,
  error: true,
  failed: true,
  cancelled: true,
  canceled: true
}

function isStructuredTriggerFailure(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false
  const record = result as { accepted?: unknown; success?: unknown; status?: unknown }
  if (record.accepted === false) return true
  if (record.success === false) return true
  return typeof record.status === 'string' && TRIGGER_REFUSAL_STATUSES[record.status] === true
}

function getRuntimeErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

export interface PluginFeatureTriggerHost {
  readonly plugin: TouchPlugin
  readonly name: string
  readonly status: PluginStatus
  readonly logger: PluginLogger
  readonly getLifecycle: () => IFeatureLifeCycle | null
  readonly getFeature: (id: string) => IPluginFeature | null | undefined
  readonly featureControllers: Map<string, AbortController>
  readonly featureEvents: Map<string, ITargetFeatureLifeCycle[]>
  readonly activationCapabilities: PluginActivationCapabilityManager
  readonly recordActivity: () => void
  readonly ensureRuntimeActive: () => Promise<boolean>
  readonly handleRuntimeError: (stage: string, error: unknown) => Promise<void>
  readonly notifyWidgetLoadFailure: (feature: IPluginFeature) => void
}

export async function runTriggerFeature(
  host: PluginFeatureTriggerHost,
  feature: IPluginFeature,
  query?: TuffQuery
): Promise<IFeatureTriggerResult> {
  const executeStart = Date.now()
  const logFeatureBreadcrumb = (
    stage: string,
    extra?: { errorCode?: string; durationMs?: number }
  ) => {
    host.logger.debug('[Breadcrumb] feature execute', {
      pluginName: host.name,
      featureId: feature.id,
      stage,
      durationMs: extra?.durationMs,
      errorCode: extra?.errorCode
    })
  }

  host.recordActivity()
  logFeatureBreadcrumb('start')

  if (
    !host.getLifecycle() &&
    (host.status === PluginStatus.ENABLED || host.status === PluginStatus.ACTIVE)
  ) {
    if (!(await host.ensureRuntimeActive())) {
      logFeatureBreadcrumb('runtime-wake-failed', { durationMs: Date.now() - executeStart })
      return { accepted: false, shouldActivate: false }
    }
  }

  host.featureControllers.get(feature.id)?.abort()
  const controller = new AbortController()
  host.featureControllers.set(feature.id, controller)

  try {
    if (feature.interaction?.type === 'webcontent') {
      const interactionPath = feature.interaction.path
      if (!interactionPath) {
        host.logger.error(
          `Security Alert: Aborted loading view with invalid path: ${interactionPath}`
        )
        return { accepted: false, shouldActivate: false }
      }

      host.logger.info(`Trigger feature with WebContent interaction: ${feature.id}`)

      if (!host.getLifecycle()) {
        host.logger.warn(
          `Plugin lifecycle not initialized before triggering feature. This may indicate an issue.`
        )
      }
      try {
        await PluginViewLoader.loadPluginView(host.plugin, feature, query)
        logFeatureBreadcrumb('webcontent-ready', { durationMs: Date.now() - executeStart })
      } catch (error) {
        logFeatureBreadcrumb('webcontent-failed', {
          durationMs: Date.now() - executeStart,
          errorCode: getRuntimeErrorCode(error)
        })
        await host.handleRuntimeError('loadPluginView', error)
        return { accepted: false, shouldActivate: false }
      }
      return { accepted: true, shouldActivate: true }
    }

    if (feature.interaction?.type === 'widget') {
      const rendererFeatureId = feature.interaction.rendererFeatureId?.trim()
      const registrationFeature = rendererFeatureId ? host.getFeature(rendererFeatureId) : feature
      const needsRegistration = Boolean(feature.interaction.path || rendererFeatureId)
      if (needsRegistration) {
        logFeatureBreadcrumb('widget-register-start')
        if (
          !registrationFeature ||
          registrationFeature.interaction?.type !== 'widget' ||
          !registrationFeature.interaction.path
        ) {
          logFeatureBreadcrumb('widget-register-failed', {
            durationMs: Date.now() - executeStart
          })
          host.logger.warn(
            `Widget renderer feature unavailable for feature: ${feature.id} (rendererFeatureId=${rendererFeatureId || feature.id})`
          )
          host.notifyWidgetLoadFailure(feature)
          return { accepted: false, shouldActivate: false }
        }

        let registration: Awaited<ReturnType<typeof widgetManager.registerWidget>>
        try {
          registration = await widgetManager.registerWidget(host.plugin, registrationFeature)
        } catch (error) {
          logFeatureBreadcrumb('widget-register-error', {
            durationMs: Date.now() - executeStart,
            errorCode: getRuntimeErrorCode(error)
          })
          await host.handleRuntimeError('registerWidget', error)
          host.notifyWidgetLoadFailure(feature)
          return { accepted: false, shouldActivate: false }
        }
        if (!registration) {
          logFeatureBreadcrumb('widget-register-failed', {
            durationMs: Date.now() - executeStart
          })
          host.logger.warn(`Widget interaction failed to load for feature: ${feature.id}`)
          host.notifyWidgetLoadFailure(feature)
          return { accepted: false, shouldActivate: false }
        }
        logFeatureBreadcrumb('widget-register-ready', {
          durationMs: Date.now() - executeStart
        })
        host.logger.info(
          `Widget interaction ready for feature: ${feature.id} (rendererFeature=${registrationFeature.id}, id=${registration.widgetId}, file=${registration.filePath})`
        )
      }
    }

    let result: boolean | void = void 0
    let handlerFailed = false
    const lifecycle = host.getLifecycle()
    const handler = lifecycle?.onFeatureTriggered
    if (typeof handler !== 'function') {
      handlerFailed = true
      logFeatureBreadcrumb('lifecycle-missing', { durationMs: Date.now() - executeStart })
    } else {
      try {
        await host.activationCapabilities.batchRenameFilesystem?.approveLifecycleFileInputs(query)
        const lifecycleQuery =
          (await host.activationCapabilities.classicUtilityBundle?.imageTools?.prepareLifecycleQuery(
            query,
            controller.signal
          )) as TuffQuery | undefined
        result = handler.call(
          lifecycle,
          feature.id,
          lifecycleQuery ?? query,
          snapshotLifecycleFeature(feature),
          controller.signal
        )
        if (isPromiseLike(result)) {
          result = (await result) as boolean | void
        }
      } catch (error) {
        handlerFailed = true
        logFeatureBreadcrumb('lifecycle-error', {
          durationMs: Date.now() - executeStart,
          errorCode: getRuntimeErrorCode(error)
        })
        await host.handleRuntimeError('onFeatureTriggered', error)
      }
    }
    try {
      host.featureEvents.get(feature.id)?.forEach((fn) => fn.onLaunch?.(feature))
    } catch (error) {
      logFeatureBreadcrumb('on-launch-error', {
        durationMs: Date.now() - executeStart,
        errorCode: getRuntimeErrorCode(error)
      })
      await host.handleRuntimeError('onLaunch', error)
    }
    logFeatureBreadcrumb('complete', { durationMs: Date.now() - executeStart })

    if (handlerFailed || isStructuredTriggerFailure(result)) {
      return { accepted: false, shouldActivate: false }
    }
    return { accepted: true, shouldActivate: result === true }
  } finally {
    if (host.featureControllers.get(feature.id) === controller) {
      host.featureControllers.delete(feature.id)
    }
  }
}

export async function runTriggerInputChanged(
  host: PluginFeatureTriggerHost,
  feature: IPluginFeature,
  query: TuffQuery | undefined
): Promise<void> {
  host.recordActivity()

  if (
    !host.getLifecycle() &&
    (host.status === PluginStatus.ENABLED || host.status === PluginStatus.ACTIVE)
  ) {
    if (!(await host.ensureRuntimeActive())) {
      return
    }
  }

  host.featureControllers.get(feature.id)?.abort()
  const controller = new AbortController()
  host.featureControllers.set(feature.id, controller)

  try {
    try {
      await host.activationCapabilities.batchRenameFilesystem?.approveLifecycleFileInputs(query)
      const lifecycleQuery =
        (await host.activationCapabilities.classicUtilityBundle?.imageTools?.prepareLifecycleQuery(
          query,
          controller.signal
        )) as TuffQuery | undefined
      if (controller.signal.aborted || host.featureControllers.get(feature.id) !== controller)
        return
      const result = host
        .getLifecycle()
        ?.onFeatureTriggered(
          feature.id,
          lifecycleQuery ?? query,
          snapshotLifecycleFeature(feature),
          controller.signal
        )
      if (isPromiseLike(result)) await result
    } catch (error) {
      if (!controller.signal.aborted) await host.handleRuntimeError('onFeatureTriggered', error)
    }

    if (controller.signal.aborted || host.featureControllers.get(feature.id) !== controller) return
    try {
      host.featureEvents.get(feature.id)?.forEach((fn) => fn.onInputChanged?.(query?.text ?? ''))
    } catch (error) {
      await host.handleRuntimeError('onInputChanged', error)
    }
  } finally {
    if (host.featureControllers.get(feature.id) === controller) {
      host.featureControllers.delete(feature.id)
    }
  }
}

export async function runTriggerActiveFeatureInput(
  host: PluginFeatureTriggerHost,
  feature: IPluginFeature,
  query: TuffQuery | undefined
): Promise<IFeatureTriggerResult> {
  host.recordActivity()

  if (
    !host.getLifecycle() &&
    (host.status === PluginStatus.ENABLED || host.status === PluginStatus.ACTIVE)
  ) {
    if (!(await host.ensureRuntimeActive())) {
      return { accepted: false, shouldActivate: false }
    }
  }

  host.featureControllers.get(feature.id)?.abort()
  const controller = new AbortController()
  host.featureControllers.set(feature.id, controller)

  try {
    let result: boolean | void = void 0
    let handlerFailed = false
    const lifecycle = host.getLifecycle()
    const handler = lifecycle?.onFeatureTriggered
    if (typeof handler !== 'function') {
      handlerFailed = true
    } else {
      try {
        await host.activationCapabilities.batchRenameFilesystem?.approveLifecycleFileInputs(query)
        const lifecycleQuery =
          (await host.activationCapabilities.classicUtilityBundle?.imageTools?.prepareLifecycleQuery(
            query,
            controller.signal
          )) as TuffQuery | undefined
        if (controller.signal.aborted || host.featureControllers.get(feature.id) !== controller) {
          return { accepted: true, shouldActivate: false }
        }
        result = handler.call(
          lifecycle,
          feature.id,
          lifecycleQuery ?? query,
          snapshotLifecycleFeature(feature),
          controller.signal
        )
        if (isPromiseLike(result)) {
          result = (await result) as boolean | void
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          handlerFailed = true
          await host.handleRuntimeError('onFeatureTriggered', error)
        }
      }
    }

    if (!controller.signal.aborted && host.featureControllers.get(feature.id) === controller) {
      try {
        host.featureEvents.get(feature.id)?.forEach((fn) => fn.onInputChanged?.(query?.text ?? ''))
      } catch (error) {
        await host.handleRuntimeError('onInputChanged', error)
      }
    }

    if (handlerFailed || isStructuredTriggerFailure(result)) {
      return { accepted: false, shouldActivate: false }
    }
    return { accepted: true, shouldActivate: result === true }
  } finally {
    if (host.featureControllers.get(feature.id) === controller) {
      host.featureControllers.delete(feature.id)
    }
  }
}
