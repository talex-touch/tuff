import type { ITuffIcon } from '@talex-touch/utils'
import type {
  IFeatureCommand,
  IFeatureInteraction,
  IPlatform,
  IPluginDev,
  IPluginFeature
} from '@talex-touch/utils/plugin'
import type { FeatureSearchTokenInput } from '@talex-touch/utils/search'
import { TuffItemBuilder } from '@talex-touch/utils/core-box'
import { TuffIconImpl } from '../../core/tuff-icon'

/**
 * Create TuffItemBuilder with plugin context
 * @param pluginName - Plugin name to inject into meta
 * @returns TuffItemBuilder subclass with plugin context
 */
export function createBuilderWithPluginContext(pluginName: string): typeof TuffItemBuilder {
  return class TuffItemBuilderWithPlugin extends TuffItemBuilder {
    constructor(id: string) {
      super(id, 'plugin', 'plugin-features')
      this.setMeta({ pluginName })
    }
  }
}

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

export function snapshotLifecycleFeature(feature: IPluginFeature): IPluginFeature {
  const serializer = (feature as IPluginFeature & { toJSONObject?: () => object }).toJSONObject
  const source = typeof serializer === 'function' ? serializer.call(feature) : feature
  const serialized = JSON.stringify(source)
  if (!serialized) {
    throw new Error('PLUGIN_FEATURE_SNAPSHOT_INVALID')
  }
  return JSON.parse(serialized) as IPluginFeature
}

/**
 * Plugin feature implementation
 */
export class PluginFeature implements IPluginFeature {
  id: string
  name: string
  desc: string
  icon: ITuffIcon
  keywords?: string[]
  push: boolean
  platform: IPlatform
  commands: IFeatureCommand[]
  interaction?: IFeatureInteraction
  priority: number
  experimental?: boolean
  acceptedInputTypes?: IPluginFeature['acceptedInputTypes']
  omniTransfer?: IPluginFeature['omniTransfer']
  footerHints?: IPluginFeature['footerHints']
  dev: IPluginDev
  searchTokens?: FeatureSearchTokenInput[]

  constructor(pluginPath: string, options: IPluginFeature, dev: IPluginDev) {
    this.id = options.id
    this.name = options.name
    this.desc = options.desc
    this.icon = new TuffIconImpl(
      pluginPath,
      options.icon.type,
      options.icon.value,
      dev,
      options.icon.colorful,
      options.icon.color
    )
    this.keywords = options.keywords
    this.push = options.push
    this.platform = options.platform
    this.commands = [...options.commands]
    this.interaction = options.interaction
    this.priority = options.priority ?? 0
    this.experimental = options.experimental ?? false
    this.acceptedInputTypes = options.acceptedInputTypes
      ? [...options.acceptedInputTypes]
      : undefined
    this.omniTransfer = options.omniTransfer
      ? {
          ...options.omniTransfer,
          payload: options.omniTransfer.payload ? { ...options.omniTransfer.payload } : undefined
        }
      : undefined
    this.footerHints = options.footerHints
      ? JSON.parse(JSON.stringify(options.footerHints))
      : undefined
    this.dev = dev
    if (options.searchTokens) {
      this.searchTokens = options.searchTokens
    }
  }

  /**
   * Serialize feature to JSON object
   * @returns Plain object representation of the feature
   */
  toJSONObject(): object {
    return {
      id: this.id,
      name: this.name,
      desc: this.desc,
      icon: {
        type: this.icon.type,
        value: this.icon.value,
        status: this.icon.status,
        color: this.icon.color,
        colorful: this.icon.colorful
      },
      keywords: this.keywords,
      push: this.push,
      platform: this.platform,
      commands: this.commands,
      interaction: this.interaction,
      priority: this.priority,
      experimental: this.experimental,
      acceptedInputTypes: this.acceptedInputTypes,
      omniTransfer: this.omniTransfer,
      footerHints: this.footerHints
    }
  }
}
