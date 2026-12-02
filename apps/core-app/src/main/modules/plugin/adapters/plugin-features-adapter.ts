import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  ITuffIcon,
  TuffIconType,
  TuffFooterHints,
  TuffItem,
  TuffQuery,
  TuffSearchResult,
  TuffSourceType
} from '@talex-touch/utils'
import type {
  IFeatureCommand,
  IFeatureTriggerResult,
  IPluginFeature,
  ITouchPlugin
} from '@talex-touch/utils/plugin'
import type { FeatureMatchAlias, MatchRange } from '@talex-touch/utils/search'
import type { CoreBoxInputChangeRequest } from '@talex-touch/utils/transport/events/types'
import type { ProviderContext } from '../../box-tool/search-engine/types'
import type { TouchPlugin } from '../plugin'
import { TuffFactory, TuffInputType } from '@talex-touch/utils'
import { getLogger } from '@talex-touch/utils/common/logger'
import { PluginStatus } from '@talex-touch/utils/plugin'
import { matchFeature } from '@talex-touch/utils/search'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { getRegisteredMainRuntime } from '../../../core/runtime-accessor'
import { resolveClipboardInputs } from '../../box-tool/search-engine/utils/resolve-clipboard-inputs'
import {
  recordAcceptedExecute,
  resolveExecuteEventId
} from '../../box-tool/search-engine/execute-recorder'

import { pluginModule } from '../plugin-module'
import { PluginViewLoader } from '../view/plugin-view-loader'
import { buildFeatureSearchTokens } from './feature-search-tokens'
import { showItemActionHint } from './item-action-hint'

const pluginFeaturesLog = getLogger('plugin-system')

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/**
 * Statuses a plugin's structured `onItemAction` result uses to mean "the action did not happen".
 *
 * The official plugins return these as `{ success: false, status: 'blocked', reason }` shapes; the
 * adapter must treat them as failures rather than counting every non-throwing return. A result
 * without `success`/`status` (the older `void | { shouldActivate }` contract) is not a failure.
 * A boolean `success` decides on its own; `status` is read only when `success` is missing, so
 * `{ success: true, status: 'cancelled' }` (touch-intelligence's stop) is a finished action.
 */
const ITEM_ACTION_FAILURE_STATUSES: Record<string, true> = {
  blocked: true,
  error: true,
  failed: true,
  cancelled: true,
  canceled: true
}

function isItemActionFailure(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false
  const record = result as { success?: unknown; status?: unknown }
  if (typeof record.success === 'boolean') return !record.success
  return typeof record.status === 'string' && ITEM_ACTION_FAILURE_STATUSES[record.status] === true
}

/** Exported for direct branch coverage; the search path reaches it via matchesCommand. */
export function isCommandMatch(command: IFeatureCommand, queryText: string): boolean {
  if (!command.type) {
    return true
  }
  if (!queryText && command.type !== 'over') {
    return false
  }

  switch (command.type) {
    case 'over': {
      if (!command.value || (Array.isArray(command.value) && command.value.length === 0)) {
        return true
      }
      const trimmedQuery = queryText.trim().toLowerCase()
      if (!trimmedQuery) {
        return false
      }
      const values = Array.isArray(command.value) ? command.value : [command.value]
      return values.some((val) => {
        if (typeof val !== 'string') return false
        const target = val.trim().toLowerCase()
        return target ? trimmedQuery === target || trimmedQuery.startsWith(`${target} `) : false
      })
    }
    case 'match':
      if (Array.isArray(command.value)) {
        return command.value.some((value) => queryText.startsWith(value))
      }
      return queryText.startsWith(command.value as string)
    case 'contain':
      if (Array.isArray(command.value)) {
        return command.value.some((value) => queryText.includes(value))
      }
      return queryText.includes(command.value as string)
    case 'regex':
      // A manifest can only carry the pattern as a string, so the old `as RegExp` cast threw
      // `command.value.test is not a function` on every real declaration (#885). Compile here.
      if (Array.isArray(command.value)) {
        return command.value.some((value) => testRegexCommand(value, queryText))
      }
      return testRegexCommand(command.value as string, queryText)
    case 'function':
      // Declared in the public type but unreachable: a matcher function cannot survive
      // manifest JSON or IPC. It used to fall through to `false`, so a plugin declaring it saw
      // its feature silently never match with nothing to explain why.
      pluginFeaturesLog.warn(
        'command type "function" cannot be declared in manifest.json - a matcher function does not survive JSON or IPC. Use "regex" or "match".'
      )
      return false
    default:
      return false
  }
}

const regexCommandCache = new Map<string, RegExp | null>()

/** Compiles once per pattern; an invalid pattern must not match rather than throw. */
function testRegexCommand(pattern: string, queryText: string): boolean {
  if (typeof pattern !== 'string') return false

  let compiled = regexCommandCache.get(pattern)
  if (compiled === undefined) {
    try {
      compiled = new RegExp(pattern)
    } catch {
      pluginFeaturesLog.warn(`ignoring invalid regex command pattern: ${pattern}`)
      compiled = null
    }
    regexCommandCache.set(pattern, compiled)
  }

  return compiled ? compiled.test(queryText) : false
}

function normalizeClassIconValue(value: string): string {
  if (value.startsWith('ri:')) return `i-ri-${value.slice(3)}`
  if (value.startsWith('ri-')) return `i-${value}`
  return value
}

function mapIconType(type: string): TuffIconType {
  switch (type) {
    case 'file':
      return 'file'
    case 'url':
      return 'url'
    case 'class':
    case 'remixicon':
      return 'class'
    case 'builtin':
      return 'builtin'
    case 'emoji':
    default:
      return 'emoji'
  }
}

/** A manifest icon as a CoreBox row draws it; shared by feature rows and plugin rows. */
export function toCoreBoxIcon(icon: ITuffIcon): ITuffIcon {
  const type = mapIconType(icon.type)
  return {
    type,
    value: type === 'class' ? normalizeClassIconValue(icon.value) : icon.value,
    color: icon.color,
    colorful: icon.colorful
  }
}

function normalizePluginQueryToken(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function sanitizeInitialPluginFeatureQuery(
  query: TuffQuery | undefined,
  plugin: ITouchPlugin
): TuffQuery | undefined {
  if (!query || typeof query.text !== 'string') {
    return query
  }
  const normalizedText = normalizePluginQueryToken(query.text)
  if (!normalizedText) {
    return query
  }
  const pluginRecord = plugin as ITouchPlugin & {
    displayName?: unknown
    localizedName?: unknown
  }
  const identityTokens = new Set<string>(
    [plugin.name, pluginRecord.displayName, pluginRecord.localizedName]
      .map(normalizePluginQueryToken)
      .filter(Boolean)
  )
  if (!identityTokens.has(normalizedText)) {
    return query
  }
  return {
    ...query,
    text: ''
  }
}

function resolveFeatureShowInput(feature: IPluginFeature): boolean {
  if (feature.interaction?.showInput === false) {
    return false
  }
  if (feature.interaction?.showInput === true) {
    return true
  }

  const hasAcceptedInputTypes = Boolean(feature.acceptedInputTypes?.length)
  const allowInput = feature.interaction?.allowInput === true
  return hasAcceptedInputTypes || allowInput
}

function resolveFeatureFooterHints(feature: IPluginFeature): TuffFooterHints | undefined {
  return feature.footerHints
}

/**
 * The slice of the search engine this adapter drives.
 *
 * Declared structurally rather than imported, so the adapter stays off search-core's import graph
 * (#523). search-core's `attach(this)` call is what type-checks that the real engine still
 * satisfies this shape, so the two cannot drift apart silently.
 */
export interface SearchEngineActivationHost {
  getActivationState: () => IProviderActivate[] | null
  activateProviders: (activations: IProviderActivate[] | null) => void
  deactivateProvider: (uniqueKey: string) => void
}

export class PluginFeaturesAdapter implements ISearchProvider<ProviderContext> {
  public readonly id = 'plugin-features'
  public readonly type: TuffSourceType = 'plugin'
  public readonly name = 'Plugin Features'
  public readonly supportedInputTypes = [
    TuffInputType.Text,
    TuffInputType.Image,
    TuffInputType.Files,
    TuffInputType.Html
  ]

  public readonly priority = 'fast' as const

  private host: SearchEngineActivationHost | null = null

  /** Called by the search engine as it registers this provider. */
  public attach(host: SearchEngineActivationHost): void {
    this.host = host
  }

  /**
   * Throws rather than no-oping: registering activations against a missing engine would leave
   * plugin features absent from CoreBox results with nothing in the logs to explain it, which is
   * the failure mode #523 describes.
   */
  private get engine(): SearchEngineActivationHost {
    if (!this.host)
      throw new Error('[PluginFeaturesAdapter] attach() must run before the adapter is used')
    return this.host
  }

  public async handleActiveFeatureInput(payload: CoreBoxInputChangeRequest): Promise<boolean> {
    const query = payload.query
    const activationState = this.engine.getActivationState()

    const activeFeatureActivation = activationState?.find((a) => a.id === this.id)
    if (!activeFeatureActivation?.meta?.pluginName) {
      return false
    }

    const { pluginName, featureId } = activeFeatureActivation.meta
    const plugin = pluginModule.pluginManager!.plugins.get(pluginName) as TouchPlugin | undefined
    const feature = plugin?.getFeature(featureId)

    if (!plugin || !feature || !this.isPluginActive(plugin)) {
      return false
    }

    // For webcontent features, initial query is already sent via attachUIView on dom-ready
    // Only forward subsequent input changes if plugin has enabled input monitoring
    if (feature.interaction?.type === 'webcontent') {
      // Skip initial activation - attachUIView already sends 'initial' source event
      // Subsequent changes will be forwarded via WindowManager.forwardInputChange if inputAllowed
      return true
    }

    const hasContent = query.text || (query.inputs && query.inputs.length > 0)

    const { transport } = getRegisteredMainRuntime('plugin-module')
    transport.broadcastPlugin(plugin.name, CoreBoxEvents.input.change, {
      input: payload.input,
      query,
      source: payload.source
    })

    if (!hasContent && !feature.push) {
      return true
    }

    try {
      const result = await plugin.triggerFeature(feature, query)
      await plugin.triggerInputChanged(feature, query)

      // `accepted` is the execution outcome here; the input handler keeps its boolean contract of
      // "did the feature handle this input", so a failed run is the only `false`.
      if (!result.accepted) {
        return false
      }

      return true
    } catch (error) {
      pluginFeaturesLog.error('[PluginFeaturesAdapter] handleActiveFeatureInput error:', error)
      return false
    }
  }

  public async onExecute(args: IExecuteArgs): Promise<IProviderActivate | null> {
    const { item } = args
    const searchQuery = args.searchResult?.query
    const itemMeta = item.meta as Record<string, unknown> | undefined

    if (args.actionId || typeof itemMeta?.actionId === 'string' || item.meta?.defaultAction) {
      const pluginName = item.meta?.pluginName
      if (!pluginName) {
        pluginFeaturesLog.error(
          '[PluginFeaturesAdapter] onExecute (Action): Missing pluginName in item.meta.'
        )
        return null
      }

      const plugin = pluginModule.pluginManager!.plugins.get(pluginName) as TouchPlugin | undefined

      if (plugin?.pluginLifecycle?.onItemAction) {
        const actionStartTime = Date.now()
        const itemActionId = typeof itemMeta?.actionId === 'string' ? itemMeta.actionId : undefined
        const actionItem =
          args.actionId && itemActionId !== args.actionId
            ? {
                ...item,
                meta: {
                  ...item.meta,
                  actionId: args.actionId
                }
              }
            : item

        try {
          const result = await plugin.pluginLifecycle.onItemAction(actionItem, {
            actionId: args.actionId
          })
          const executionTime = Date.now() - actionStartTime
          const isExternalAction = executionTime > 100 || result?.externalAction === true

          // Execution and activation are separate facts. The plugin executes the action itself
          // (that is the use) and independently decides `shouldActivate`; a `false` activation
          // decision is still a successful run. An adapter-visible refusal — a structured
          // `success: false` / `status: 'blocked' | 'error' | 'failed' | 'cancelled'` result — is a
          // failure and must not count. A thrown callback fell to the catch below and does not count.
          const failed = isItemActionFailure(result)
          if (!failed) {
            this.recordFeatureAccepted(item, args)
          }
          showItemActionHint(plugin, result, failed)

          if (result?.shouldActivate) {
            return result.activation || null
          }

          if (isExternalAction) {
            return null
          }
        } catch (error) {
          pluginFeaturesLog.error(
            `[PluginFeaturesAdapter] Error in onItemAction for ${pluginName}:`,
            error
          )
        }

        return null
      } else {
        pluginFeaturesLog.warn(
          `[PluginFeaturesAdapter] Plugin ${pluginName} has defaultAction but no onItemAction handler.`
        )
        return null
      }
    }

    const meta = item.meta || {}
    const extension = meta.extension || {}
    const pluginName =
      meta.pluginName || extension.pluginName || item.actions?.[0]?.payload?.pluginName
    const featureId = meta.featureId || extension.featureId || item.actions?.[0]?.payload?.featureId

    if (!pluginName || !featureId) {
      pluginFeaturesLog.error(
        '[PluginFeaturesAdapter] onExecute (Feature): Missing pluginName or featureId.'
      )
      return null
    }

    const plugin = pluginModule.pluginManager!.plugins.get(pluginName)
    if (!plugin || !this.isPluginActive(plugin)) {
      pluginFeaturesLog.error(
        `[PluginFeaturesAdapter] Plugin not found or not active: ${pluginName} (status: ${plugin?.status})`
      )
      return null
    }

    if (searchQuery && typeof searchQuery === 'object' && Array.isArray(searchQuery.inputs)) {
      const resolved = await resolveClipboardInputs(searchQuery.inputs)
      if (resolved.resolvedCount > 0) {
        pluginFeaturesLog.debug('Resolved clipboard inputs for feature execute', {
          meta: { resolvedCount: resolved.resolvedCount, clipboardIds: resolved.clipboardIds }
        })
      }
    }

    const feature = plugin.getFeature(featureId)
    if (!feature) {
      pluginFeaturesLog.error(
        `[PluginFeaturesAdapter] Feature not found: ${featureId} in plugin ${pluginName}`
      )
      return null
    }

    if (feature.interaction && feature.interaction.type === 'webcontent') {
      const query = sanitizeInitialPluginFeatureQuery(searchQuery, plugin)

      const shouldShowInput = resolveFeatureShowInput(feature)
      const pluginIconType = mapIconType((plugin.icon as ITuffIcon).type)
      const pluginIconValue = (plugin.icon as ITuffIcon).value

      // Lazy Onboarding gate: if the plugin declares required manifest preferences that are
      // missing, show the host setup card natively inside CoreBox instead of mounting a broken
      // or blank WebContentsView.
      const prefsBundle = pluginModule.getPreferencesAndUi?.()
      if (prefsBundle) {
        const requiredCheck = await prefsBundle.preferencesService.checkRequired(
          plugin.name,
          feature.id
        )
        if (!requiredCheck.ready) {
          const setupActivation: IProviderActivate = {
            id: this.id,
            name: plugin.name,
            icon: {
              type: pluginIconType,
              value:
                pluginIconType === 'class'
                  ? normalizeClassIconValue(pluginIconValue)
                  : pluginIconValue,
              color: (plugin.icon as ITuffIcon).color,
              colorful: (plugin.icon as ITuffIcon).colorful
            },
            meta: {
              pluginName,
              featureId,
              pluginIcon: plugin.icon,
              feature: item,
              pendingWebContentSetup: true
            },
            hideResults: false,
            showInput: shouldShowInput,
            forceMax: true
          }
          this.engine.activateProviders([setupActivation])
          await prefsBundle.preferencesService.requirePreference(plugin.name, undefined, feature.id)
          this.recordFeatureAccepted(item, args)
          return setupActivation
        }
      }

      // IMPORTANT: Pre-activate the provider BEFORE loading the plugin view
      // This ensures items pushed by the plugin during onFeatureTriggered
      // have the correct activation state for proper cleanup on exit
      const activation: IProviderActivate = {
        id: this.id,
        name: plugin.name,
        icon: {
          type: pluginIconType,
          value:
            pluginIconType === 'class' ? normalizeClassIconValue(pluginIconValue) : pluginIconValue,
          color: (plugin.icon as ITuffIcon).color,
          colorful: (plugin.icon as ITuffIcon).colorful
        },
        meta: {
          pluginName,
          featureId,
          pluginIcon: plugin.icon,
          feature: item
        },
        hideResults: true, // webcontent mode - hide results area for plugin UI view
        showInput: shouldShowInput,
        forceMax: feature.interaction?.forceMax === true
      }
      this.engine.activateProviders([activation])

      try {
        await PluginViewLoader.loadPluginView(plugin as TouchPlugin, feature, query)
      } catch (error) {
        pluginFeaturesLog.error('[PluginFeaturesAdapter] webcontent feature execute failed:', error)
        this.engine.deactivateProvider(`${this.id}:${pluginName}`)
        return null
      }

      if (
        plugin.issues.some(
          (issue) => issue.code === 'INVALID_VIEW_PATH' && issue.source === `feature:${feature.id}`
        )
      ) {
        // Deactivate if view loading failed
        this.engine.deactivateProvider(`${this.id}:${pluginName}`)
        return null
      }

      this.recordFeatureAccepted(item, args)
      // Return the same activation object (already activated above)
      return activation
    }

    const sanitizedSearchQuery = sanitizeInitialPluginFeatureQuery(searchQuery, plugin)
    const query: TuffQuery = sanitizedSearchQuery ? { ...sanitizedSearchQuery } : { text: '' }
    const executeStart = Date.now()
    const logExecuteBreadcrumb = (
      stage: string,
      extra?: { durationMs?: number; errorCode?: string }
    ) => {
      pluginFeaturesLog.debug('[Breadcrumb] feature execute adapter', {
        meta: {
          pluginName,
          featureId,
          stage,
          durationMs: extra?.durationMs,
          errorCode: extra?.errorCode
        }
      })
    }

    // For push-mode features, pre-activate BEFORE triggering to ensure
    // items pushed during onFeatureTriggered have correct activation state
    if (feature.push) {
      const shouldShowInput = resolveFeatureShowInput(feature)

      const activation: IProviderActivate = {
        id: this.id,
        meta: {
          pluginName,
          featureId,
          pluginIcon: plugin.icon,
          feature: item
        },
        hideResults: false, // push mode - show results area for pushed items
        showInput: shouldShowInput, // show input if feature accepts input types or has allowInput
        forceMax: feature.interaction?.forceMax === true
      }
      this.engine.activateProviders([activation])

      logExecuteBreadcrumb('push-trigger-start')
      let trigger: IFeatureTriggerResult
      try {
        trigger = await plugin.triggerFeature(feature, query)
      } catch (error) {
        pluginFeaturesLog.error('[PluginFeaturesAdapter] push feature execute failed:', error)
        logExecuteBreadcrumb('push-trigger-error', {
          durationMs: Date.now() - executeStart,
          errorCode: getErrorCode(error)
        })
        this.engine.deactivateProvider(`${this.id}:${pluginName}`)
        return null
      }

      // A failed run neither counts nor stays active; `shouldActivate: false` is a successful run
      // that pushed its items and does not need a surface, so it still counts.
      if (!trigger.accepted) {
        this.engine.deactivateProvider(`${this.id}:${pluginName}`)
        return null
      }

      logExecuteBreadcrumb('push-trigger-complete', { durationMs: Date.now() - executeStart })
      this.recordFeatureAccepted(item, args)
      return activation
    }

    // For non-push features, use original flow
    logExecuteBreadcrumb('trigger-start')
    let trigger: IFeatureTriggerResult
    try {
      trigger = await plugin.triggerFeature(feature, query)
    } catch (error) {
      pluginFeaturesLog.error('[PluginFeaturesAdapter] feature execute failed:', error)
      logExecuteBreadcrumb('trigger-error', {
        durationMs: Date.now() - executeStart,
        errorCode: getErrorCode(error)
      })
      return null
    }

    // A failed execution does not count and does not activate. `shouldActivate` is the activation
    // decision only: a legacy `false` (accepted, no surface) is a successful run and still counts.
    if (!trigger.accepted) {
      return null
    }

    logExecuteBreadcrumb('trigger-complete', { durationMs: Date.now() - executeStart })
    this.recordFeatureAccepted(item, args)

    if (trigger.shouldActivate) {
      logExecuteBreadcrumb('trigger-activate', { durationMs: Date.now() - executeStart })
      return {
        id: this.id,
        meta: {
          pluginName,
          featureId,
          pluginIcon: plugin.icon,
          feature: item
        }
      }
    }

    return null
  }

  /**
   * Counts one accepted feature execution.
   *
   * Reached only where the plugin actually ran the feature. Execution and activation are separate:
   * the plugin's `shouldActivate` decision — including a legacy `false` for "opened browser and
   * exited" — does not gate the count, and a structured refusal or a thrown handler never reaches
   * here. The identity is the catalogue one (the rebuilt item carries `_original*`), so a
   * recommended feature and its searched row share a count.
   */
  private recordFeatureAccepted(item: TuffItem, args: IExecuteArgs): void {
    recordAcceptedExecute({
      item,
      sessionId: args.searchResult?.sessionId ?? null,
      entryPoint: 'core-box',
      eventId: resolveExecuteEventId(args.eventId)
    }).catch((error) => {
      pluginFeaturesLog.error('[PluginFeaturesAdapter] Failed to record feature usage:', error)
    })
  }

  private isPluginActive(plugin: ITouchPlugin): boolean {
    return plugin.status === PluginStatus.ENABLED || plugin.status === PluginStatus.ACTIVE
  }

  /** Experimental features show only while the plugin runs in dev mode. */
  public isFeatureVisible(plugin: ITouchPlugin, feature: IPluginFeature): boolean {
    if (!feature.experimental) {
      return true
    }
    return Boolean(plugin.dev?.enable)
  }

  public createTuffItem(
    plugin: ITouchPlugin,
    feature: IPluginFeature,
    matchResult?: MatchRange[],
    matchSource?: string,
    matchAlias?: FeatureMatchAlias
  ): TuffItem {
    const searchTokens = feature.searchTokens ?? buildFeatureSearchTokens(feature)
    feature.searchTokens = searchTokens
    const icon = toCoreBoxIcon(feature.icon as ITuffIcon)

    return {
      id: `${plugin.name}/${feature.id}`,
      source: {
        type: this.type,
        id: this.id,
        name: this.name
      },
      kind: 'feature',
      render: {
        mode: 'default',
        basic: {
          title: feature.name,
          subtitle: feature.desc,
          icon
        }
      },
      actions: [
        {
          // No label: the action panel names an unlabeled `execute` action in the interface
          // language. Plugin rows show their labels as written, so a host-written 'Execute' was
          // shown in English on every feature.
          id: 'trigger-feature',
          type: 'execute',
          primary: true,
          payload: {
            pluginName: plugin.name,
            featureId: feature.id
          }
        }
      ],
      meta: {
        pluginName: plugin.name,
        featureId: feature.id,
        interaction:
          feature.interaction ?? (!feature.push ? { type: 'index', showInput: true } : undefined),
        footerHints: resolveFeatureFooterHints(feature),
        priority: feature.priority ?? 0,
        extension: {
          // Filter out non-serializable fields (functions, RegExp) from commands
          commands: feature.commands.map((cmd) => ({
            type: cmd.type,
            value:
              typeof cmd.value === 'function' || cmd.value instanceof RegExp
                ? String(cmd.value)
                : cmd.value
          })),
          searchTokens,
          // Match result for UI highlighting
          matchResult,
          matchAlias: matchAlias
            ? {
                text: matchAlias.text,
                matchResult: matchAlias.matchRanges
              }
            : undefined,
          source: matchSource,
          // Include acceptedInputTypes for frontend UI decisions
          acceptedInputTypes: feature.acceptedInputTypes
        }
      }
    }
  }

  public async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const activationState = this.engine.getActivationState()

    if (activationState) {
      const activeFeatureActivation = activationState.find((a) => a.id === this.id)
      if (activeFeatureActivation?.meta?.pluginName) {
        const { pluginName, featureId } = activeFeatureActivation.meta
        const plugin = pluginModule.pluginManager!.plugins.get(pluginName) as TouchPlugin
        const feature = plugin?.getFeature(featureId)

        if (plugin && feature && this.isPluginActive(plugin)) {
          if (feature.push) {
            return TuffFactory.createSearchResult(query).setActivate(activationState).build()
          }

          if (!query.text) {
            const allFeatures = plugin
              .getFeatures()
              .filter((feature) => this.isFeatureVisible(plugin, feature))
            const items = allFeatures
              .map((f) => this.createTuffItem(plugin, f))
              .sort((a, b) => (b.meta?.priority ?? 0) - (a.meta?.priority ?? 0))
            return TuffFactory.createSearchResult(query)
              .setItems(items)
              .setActivate(activationState)
              .build()
          }

          return TuffFactory.createSearchResult(query).setActivate(activationState).build()
        }
      }
    }

    const queryText = query.text.trim()
    const matchedItems: Array<{ item: TuffItem; matchScore: number }> = []
    const plugins = pluginModule.pluginManager!.plugins.values()

    const queryInputTypes = query.inputs?.map((i) => i.type) || []
    // Text and Html are considered as text-like inputs
    const isTextLike = (t: TuffInputType) => t === TuffInputType.Text || t === TuffInputType.Html
    const hasNonTextInput =
      queryInputTypes.length > 0 && queryInputTypes.some((t) => !isTextLike(t))

    // Get text content from clipboard inputs for command matching
    const clipboardTextContent = query.inputs?.find((i) => isTextLike(i.type))?.content ?? ''

    for (const plugin of plugins as Iterable<ITouchPlugin>) {
      if (signal.aborted) {
        return TuffFactory.createSearchResult(query).build()
      }

      if (!this.isPluginActive(plugin)) {
        continue
      }

      const features = plugin.getFeatures()
      for (const feature of features as IPluginFeature[]) {
        if (!this.isFeatureVisible(plugin, feature)) {
          continue
        }
        // Ensure search tokens are built
        if (!feature.searchTokens) {
          feature.searchTokens = buildFeatureSearchTokens(feature)
        }

        // Check if feature accepts the input types
        if (hasNonTextInput) {
          if (!feature.acceptedInputTypes) {
            continue
          }

          const acceptsAllInputs = queryInputTypes.every((type) =>
            feature.acceptedInputTypes?.includes(type as TuffInputType)
          )

          if (!acceptsAllInputs) {
            continue
          }
        }

        const hasInputs = queryInputTypes.length > 0
        const featureAcceptsInputs =
          hasInputs &&
          feature.acceptedInputTypes?.some((t) => queryInputTypes.includes(t as TuffInputType))

        const matchesCommand =
          queryText && feature.commands.some((cmd) => isCommandMatch(cmd, queryText))
        const matchesClipboardCommand =
          !queryText &&
          clipboardTextContent &&
          feature.commands.some((cmd) => isCommandMatch(cmd, clipboardTextContent))

        let matchResult: MatchRange[] | undefined
        let matchAlias: FeatureMatchAlias | undefined
        let matchScore = 0
        let matchSource: string | undefined

        if (queryText) {
          const result = matchFeature({
            title: feature.name,
            desc: feature.desc,
            searchTokens: feature.searchTokens,
            query: queryText,
            enableFuzzy: true
          })

          if (result.matched) {
            matchResult = result.matchRanges
            matchAlias = result.matchedAlias
            matchScore = result.score
            matchSource = result.matchedToken
              ? result.matchType === 'fuzzy'
                ? 'fuzzy-token'
                : 'token'
              : result.matchRanges.length > 0
                ? result.matchType === 'fuzzy'
                  ? 'name-fuzzy'
                  : 'name'
                : 'description'
          }
        }

        // Show feature if: command matches, OR feature accepts the input types (e.g., image)
        if (matchesCommand || matchesClipboardCommand || featureAcceptsInputs) {
          matchedItems.push({
            item: this.createTuffItem(
              plugin,
              feature,
              matchResult,
              matchSource || (matchesCommand || matchesClipboardCommand ? 'command' : 'input'),
              matchAlias
            ),
            matchScore: 1000 + (feature.priority ?? 0)
          })
          continue
        }

        // Fuzzy text match fallback
        if (matchResult && matchScore > 0) {
          matchedItems.push({
            item: this.createTuffItem(plugin, feature, matchResult, matchSource, matchAlias),
            matchScore: matchScore + (feature.priority ?? 0)
          })
        }
      }
    }

    // Sort by match score (highest first), then by priority
    const sortedItems = matchedItems.sort((a, b) => b.matchScore - a.matchScore).map((m) => m.item)

    return TuffFactory.createSearchResult(query).setItems(sortedItems).build()
  }

  /**
   * Rebuild recommendation items from stored `pluginName/featureId` ids.
   *
   * A candidate whose plugin was uninstalled or whose feature was removed is dropped silently —
   * disappearing from the grid is the correct outcome, not an error worth logging per item.
   */
  public async rebuildRecommendationItems(itemIds: readonly string[]): Promise<TuffItem[]> {
    const pluginManager = pluginModule.pluginManager
    if (!pluginManager) {
      pluginFeaturesLog.warn(
        `[PluginFeaturesAdapter] PluginManager not available for recommendation rebuild (${itemIds.length} items)`
      )
      return []
    }

    const items: TuffItem[] = []
    for (const itemId of itemIds) {
      const [pluginName, featureId] = itemId.split('/')
      if (!pluginName || !featureId) continue

      const plugin = pluginManager.plugins.get(pluginName)
      if (!plugin) continue

      const feature = plugin.getFeature(featureId)
      if (!feature) continue

      items.push(this.createTuffItem(plugin, feature))
    }

    return items
  }
}

export default new PluginFeaturesAdapter()
