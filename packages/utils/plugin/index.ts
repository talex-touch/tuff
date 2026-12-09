import type { FSWatcher } from 'chokidar'
import type { TuffFooterHints } from '../core-box/tuff/tuff-dsl'
import type { LocalizedListValue, LocalizedTextValue } from '../i18n'
import type { ManifestPermissionReasons, ManifestPermissions } from '../permission/types'
import type {
  FeatureSearchTokenInput,
  IndexedSourceDescriptor,
  IndexedSourceManifestDescriptor,
  SearchProviderDescriptor,
  SearchProviderManifestDescriptor,
  SemanticAliasManifestEntry,
} from '../search'
import type { ITuffIcon } from '../types/icon'
import type { PluginApiUninstallRequest, PluginApiUninstallResponse } from '../transport/events/types/plugin-uninstall'
import type { Arch, SupportOS } from './../base/index'

import type { IPluginLogger } from './log/types'
import type { PluginInstallRequest, PluginInstallSummary } from './providers/types'

import type { PluginPreferenceField } from './preferences'
import type { WidgetPrecompiledManifestEntry, WidgetRuntime } from './widget'

export * from './signing'

export enum PluginStatus {
  DISABLED,
  DISABLING,

  CRASHED,

  ENABLED,
  ACTIVE,

  LOADING,
  LOADED,
  LOAD_FAILED,

  DEV_DISCONNECTED, // Dev Server 断连
  DEV_RECONNECTING, // 正在重连
}

export interface PluginIssue {
  id?: string
  type: 'error' | 'warning'
  message: string
  source?: string // e.g., 'manifest.json', 'feature:feature-id', 'icon'
  meta?: any
  code?: string
  suggestion?: string
  timestamp?: number
}

export interface PluginMeta {
  /**
   * Internal plugins are created in code (no manifest / scanning).
   * They should be hidden in UI unless developer mode is enabled.
   */
  internal?: boolean
}
export type PluginStorageSyncKind = 'settings' | 'data'

export interface PluginStorageSyncFile {
  readonly path: string
  readonly kind: PluginStorageSyncKind
  readonly displayName?: LocalizedTextValue
}

export interface PluginStorageSyncManifest {
  readonly files: readonly PluginStorageSyncFile[]
}


export interface DevServerHealthCheckResult {
  healthy: boolean
  version?: string
  timestamp: number
  error?: string
}

export interface IPlatformInfo {
  enable: boolean
  arch: Arch[]
  os: SupportOS[]
}

export type PlatformKey = 'win' | 'darwin' | 'linux'

export type IPlatform = {
  [key in PlatformKey]?: IPlatformInfo
}

export interface IPluginBaseInfo {
  name: string
  /**
   * User-facing plugin name resolved from manifest display metadata.
   */
  displayName?: string
  /**
   * Raw localized display metadata from manifest.
   */
  localizedName?: LocalizedTextValue
  /**
   * Raw localized description metadata from manifest.
   */
  localizedDescription?: LocalizedTextValue
  readme: string
  version: string
  desc: string
  icon: ITuffIcon
  platforms: IPlatform
  _uniqueChannelKey: string
}

export interface IPluginDev {
  enable: boolean
  address: string
  /**
   * Enable loading manifest/view/readme from dev server.
   */
  source?: boolean
}

export type IPluginWebview<TWindow = unknown> = Map<number, TWindow>

export interface IPluginBuildInfo {
  widgets?: WidgetPrecompiledManifestEntry[]
  [key: string]: unknown
}

/**
 * SDK API version for plugin hard-cut runtime gating.
 * Format: YYMMDD (e.g., 251212 = 2025-12-12)
 *
 * Rules:
 * - Not declared / invalid / < PERMISSION_ENFORCEMENT_MIN_VERSION: blocked by runtime gate
 * - >= PERMISSION_ENFORCEMENT_MIN_VERSION: permissions enforced
 */
export type SdkApiVersion = number

/**
 * What running a feature produced, with execution and activation kept apart.
 *
 * A plugin's legacy `onFeatureTriggered` returns `boolean | void`, where `false` means "do not
 * enter the activation state" — explicitly *not* a failure (`plugin/index.ts` documents "just opens
 * browser and exits"). Counting that as a failure both contradicts the public SDK contract and
 * under-counts a successful launch. The host therefore normalises the lifecycle result once, here,
 * into two independent facts:
 *
 * - `accepted`: the plugin performed the major action (regardless of whether it wants a surface).
 * - `shouldActivate`: the plugin asked to enter its activation state.
 *
 * A legacy `false` maps to `{ accepted: true, shouldActivate: false }`; a `true` to
 * `{ accepted: true, shouldActivate: true }`; a resolved `undefined` to
 * `{ accepted: true, shouldActivate: false }`.
 */
export interface IFeatureTriggerResult {
  /** The feature ran and the plugin accepted the action; the host counts one execution. */
  accepted: boolean
  /** Whether the feature should enter its activation state (webcontent/widget/push surface). */
  shouldActivate: boolean
}

export interface ITouchPlugin extends IPluginBaseInfo {
  /** Safe public identity used to bind destructive lifecycle requests. */
  readonly pluginInstanceId?: string
  readonly activationGeneration?: number
  dev: IPluginDev
  pluginPath: string
  logger: IPluginLogger<any>
  /**
   * Category id synced with Nexus (e.g., 'utilities', 'productivity').
   * Used for UI grouping and marketplace filtering.
   */
  category?: string
  meta?: PluginMeta
  build?: IPluginBuildInfo
  features: IPluginFeature[]
  searchProviders?: SearchProviderDescriptor[]
  indexedSources?: IndexedSourceDescriptor[]
  issues: PluginIssue[]
  divisionBoxConfig?: import('../types/division-box').ManifestDivisionBoxConfig
  /**
   * SDK API version declared by the plugin.
   * Used for hard-cut runtime gating and permission enforcement.
   * Format: YYMMDD (e.g., 251212)
   */
  sdkapi?: SdkApiVersion
  /**
   * Declared permissions from manifest.
   * Used for permission checking and UI display.
   */
  declaredPermissions?: {
    required: string[]
    optional: string[]
    reasons: Record<string, string>
    localizedReasons?: ManifestPermissionReasons
  }
  loadState?: 'loading' | 'ready' | 'load_failed'
  loadError?: {
    code: string
    message: string
  }
  /**
   * Declarative plugin preferences schema serialized from manifest.json.
   */
  preferences?: PluginPreferenceField[]
  /**
   * Optional relative Markdown help file path from manifest.json.
   */
  helpFile?: string

  addFeature: (feature: IPluginFeature) => boolean
  delFeature: (featureId: string) => boolean
  getFeature: (featureId: string) => IPluginFeature | null
  getFeatures: () => IPluginFeature[]
  triggerFeature: (feature: IPluginFeature, query: any) => Promise<IFeatureTriggerResult>
  triggerInputChanged: (feature: IPluginFeature, query: any) => void

  get status(): PluginStatus
  set status(v: PluginStatus)

  enable: () => Promise<boolean>
  disable: () => Promise<boolean>

  /**
   * Get the plugin file.
   * @param fileName The name of the file.
   * @returns The content of the file.
   */
  getPluginFile: (fileName: string) => object

  /**
   * Save the plugin file.
   * @param fileName The name of the file.
   * @param content The content of the file.
   * @returns The result of the save operation.
   */
  savePluginFile: (
    fileName: string,
    content: object,
    options?: { broadcast?: boolean },
  ) => { success: boolean; error?: string }

  /**
   * Delete the plugin file.
   * @param fileName The name of the file.
   * @returns The result of the delete operation.
   */
  deletePluginFile: (fileName: string, options?: { broadcast?: boolean }) => { success: boolean; error?: string }

  /**
   * List all files in the plugin.
   * @returns The list of files.
   */
  listPluginFiles: () => string[]

  /**
   * Get the plugin configuration.
   * @returns The configuration content.
   */
  getPluginConfig: () => object

  /**
   * Save the plugin configuration.
   * @param content The configuration content.
   * @returns The result of the save operation.
   */
  savePluginConfig: (content: object) => { success: boolean; error?: string }
}

export interface IFeatureCommand {
  type: 'match' | 'contain' | 'regex' | 'function' | 'over' | 'image' | 'files' | 'directory' | 'window'
  /**
   * Always a string pattern. Features are declared in `manifest.json` and cross IPC, so a
   * `RegExp` or a matcher function cannot reach a consumer -- JSON degrades them to `{}` or
   * drops them. The union used to admit both, which let the matcher cast unsoundly to `RegExp`
   * and throw on the string a manifest actually carries (#885).
   *
   * For `type: 'regex'` this is the pattern source; the host compiles it.
   */
  value: string | string[]
  /** Optional trigger callback - not serialized over IPC */
  onTrigger?: () => void
}

/**
 * @deprecated Never reachable. A feature command is declared in `manifest.json` and crosses
 * IPC, so a function value cannot survive to the host. Nothing constructs one, and the
 * `'function'` command type has no matcher branch. Kept only so existing imports still resolve.
 */
export type FeatureCommandMatcher = (queryText: string) => boolean

export type OmniTransferTarget = 'plugin' | 'corebox' | 'system'

export interface IFeatureOmniTransfer {
  /**
   * Whether this feature should be exposed in OmniPanel by declaration.
   */
  enabled?: boolean
  /**
   * Optional display title override in OmniPanel.
   */
  title?: string
  /**
   * Optional display subtitle override in OmniPanel.
   */
  subtitle?: string
  /**
   * Transfer target. Defaults to plugin execution.
   */
  target?: OmniTransferTarget
  /**
   * Optional default payload template for OmniPanel execution.
   */
  payload?: Record<string, unknown>
}

export interface IPluginFeature {
  id: string
  name: string
  desc: string
  icon: ITuffIcon
  keywords?: string[]
  push: boolean
  platform: IPlatform
  commands: IFeatureCommand[]
  interaction?: IFeatureInteraction
  /**
   * Experimental features are hidden unless the plugin runs in dev mode.
   */
  experimental?: boolean
  /**
   * Internal search tokens generated at runtime for better matching
   */
  searchTokens?: FeatureSearchTokenInput[]
  /**
   * Priority of the feature for sorting in search results
   * Higher numbers have higher priority (displayed first)
   * Default is 0
   */
  priority?: number
  /**
   * Accepted input types for this feature
   * @description Declares which types of inputs this feature can accept and process.
   * If not specified, defaults to ['text'] only (backward compatible).
   * When query contains inputs, only features accepting those input types will be shown.
   * @example ['text', 'image'] - Feature accepts both text and images
   * @example ['image', 'files'] - Feature only accepts images and files (no text-only queries)
   */
  acceptedInputTypes?: Array<'text' | 'image' | 'files' | 'html'>
  /**
   * OmniPanel transfer declaration.
   * Effective only when plugin sdkapi reaches the Omni transfer baseline.
   */
  omniTransfer?: IFeatureOmniTransfer
  /**
   * CoreBox footer hint declaration for this feature entry.
   */
  footerHints?: TuffFooterHints
  /**
   * How pressing a user-bound global shortcut behaves for this feature:
   * - `'toggle'` (default for `webcontent` and box-showing features): open when inactive, close when already active.
   * - `'activate'`: always open/focus this feature on press.
   * - `'event'` (default for headless actions): emit the trigger event with shortcut context without toggling CoreBox,
   *   letting the plugin drive its own SDK behavior.
   */
  shortcutMode?: FeatureShortcutMode
}

export type FeatureShortcutMode = 'toggle' | 'activate' | 'event'

export interface IFeatureInteraction {
  type: 'webcontent' | 'widget'
  /**
   * Widget renderer runtime. `arrow` and `webcomponent` are beta runtimes.
   */
  runtime?: WidgetRuntime
  /**
   * The relative path to the html file from the plugin root.
   */
  path?: string
  /**
   * Optional same-plugin feature id whose widget renderer should be reused.
   * The host resolves this id within the owning plugin and requires the target
   * feature to declare a widget interaction with a concrete path.
   */
  rendererFeatureId?: string

  /**
   * Whether to show the input field in CoreBox when this feature is active.
   * Defaults to true for webcontent type.
   */
  showInput?: boolean
  /**
   * Whether to automatically enable input monitoring for this feature.
   * If true, plugin will receive input change events without calling allowInput().
   * Defaults to true for webcontent features.
   */
  allowInput?: boolean
  /**
   * Whether CoreBox should treat the input action as a send action while this feature is active.
   * When enabled, the CoreBox window pin action is replaced by a send button.
   * Defaults to true for widget features and false for other interaction types.
   */
  sendMode?: boolean
  /**
   * Whether CoreBox should expand to its maximum height when this feature is active.
   */
  forceMax?: boolean
}

/**
 * What a plugin's `onItemAction` may resolve with. Every field is optional, and `void` stays valid.
 */
export interface IItemActionResult {
  /** Whether the action executed an external operation (e.g., opened browser) */
  externalAction?: boolean
  /** Whether the feature should be activated after this action */
  shouldActivate?: boolean
  /** Activation data if shouldActivate is true */
  activation?: any
  /** `false` marks the action as not done, and the host then does not count it as a use; `true` marks it as done whatever `status` says. */
  success?: boolean
  /** Read only when `success` is missing: `blocked`, `error`, `failed`, `cancelled` and `canceled` mark the action as not done, like `success: false`. */
  status?: string
  /**
   * A one-line outcome the host shows the user as a system notification once the action returns:
   * a success hint, or an error hint when the action is marked as not done. Plain text, or a
   * `$i18n:` message from `context.utils.i18n.createMessage()`. Control characters are stripped, and
   * text over 200 characters is cut. No `message`, no notification.
   */
  message?: string
}

/**
 * Lifecycle hooks for a feature's behavior within the launcher environment.
 * These hooks are triggered based on real user interaction and system events.
 */
export interface IFeatureLifeCycle {
  /**
   * onInit is called when the feature is initialized.
   * Can be used to prepare data or UI specific to this session.
   */
  onInit?: () => void

  /**
   * Called when a message is received from the main application.
   * @param key - The key of the message
   * @param info - The information of the message
   */
  onMessage?: (key: string, info: any) => void
  /**
   * Called when a feature is actively launched from the launcher.
   * Can be used to prepare data or UI specific to this session.
   * @param feature - The feature instance being launched
   */
  onLaunch?: (feature: IPluginFeature) => void

  /**
   * Called when a feature is triggered via a matching command.
   * @param id - Feature ID
   * @param data - The triggering payload. Can be:
   *   - string: Plain text query (backward compatible)
   *   - TuffQuery object: Complete query with text and optional inputs array containing clipboard data (images, files, HTML)
   * @param feature - The full feature definition
   * @param signal - An AbortSignal to cancel the operation
   * @returns If returns false, the feature will not enter activation state (e.g., just opens browser and exits)
   */
  onFeatureTriggered: (id: string, data: any, feature: IPluginFeature, signal?: AbortSignal) => boolean | void

  /**
   * Called when user input changes within this feature’s input box.
   * For example, search text or commands typed.
   *
   * @deprecated Not invoked on a Prelude. `triggerInputChanged` calls {@link onFeatureTriggered}
   * again and then the per-feature listeners registered as {@link ITargetFeatureLifeCycle}, which
   * declares an identically named hook that *is* called. A Prelude implementing this one gets a
   * handler that never runs (#823) — handle input changes in `onFeatureTriggered`, which is
   * re-entered on every keystroke.
   *
   * @param input - The new input value
   */
  onInputChanged?: (input: string) => void

  /**
   * Called when a user selects or clicks an actionable item inside the feature.
   * For example, selecting a suggestion or executing an option.
   * @param actionId - A string identifier for the clicked action
   * @param data - Optional payload associated with that action
   */
  onActionClick?: (actionId: string, data?: any) => void

  /**
   * Called when the feature is manually closed by the user or by the system.
   * Useful for cleanup or state saving.
   * @param feature - The feature instance being closed
   */
  onClose?: (feature: IPluginFeature) => void

  /**
   * Called when an item generated by this feature is executed.
   * This is used for handling actions on the items themselves,
   * rather than triggering a new feature.
   * @param item The TuffItem that was executed.
   * @param context Optional execution context, including the selected action id.
   * @returns Object indicating whether to activate the feature, any activation data, and an
   * optional `message` the host shows the user
   */
  onItemAction?: (
    item: any,
    context?: { actionId?: string },
  ) => Promise<IItemActionResult | void>

  /**
   * Called when plugin storage changes.
   * @param key - The storage key that changed
   * @param value - The new value (undefined if key was removed)
   */
  onStorageChange?: (key: string, value: any) => void
}

/**
 * Lifecycle hooks for the feature's behavior within the launcher environment.
 * These hooks are triggered based on real user interaction and system events.
 */
export interface ITargetFeatureLifeCycle {
  /**
   * Called when the feature is actively launched from the launcher.
   * Can be used to prepare data or UI specific to this session.
   * @param feature - The feature instance being launched
   */
  onLaunch?: (feature: IPluginFeature) => void

  /**
   * Called when the feature is triggered via a matching command.
   * @param data - The triggering payload. Can be:
   *   - string: Plain text query (backward compatible)
   *   - TuffQuery object: Complete query with text and optional inputs array containing clipboard data (images, files, HTML)
   * @param feature - The full feature definition
   * @returns If returns false, the feature will not enter activation state (e.g., just opens browser and exits)
   */
  onFeatureTriggered: (data: any, feature: IPluginFeature) => boolean | void

  /**
   * Called when user input changes within this feature’s input box.
   * For example, search text or commands typed.
   * @param input - The new input value
   */
  onInputChanged?: (input: string) => void

  /**
   * Called when a user selects or clicks an actionable item inside the feature.
   * For example, selecting a suggestion or executing an option.
   * @param actionId - A string identifier for the clicked action
   * @param data - Optional payload associated with that action
   */
  onActionClick?: (actionId: string, data?: any) => void

  /**
   * Called when the feature is manually closed by the user or by the system.
   * Useful for cleanup or state saving.
   * @param feature - The feature instance being closed
   */
  onClose?: (feature: IPluginFeature) => void

  /**
   * Called when an item generated by this feature is executed.
   * This is used for handling actions on the items themselves,
   * rather than triggering a new feature.
   * @param item The TuffItem that was executed.
   * @param context Optional execution context, including the selected action id.
   * @returns Object indicating whether to activate the feature, any activation data, and an
   * optional `message` the host shows the user
   */
  onItemAction?: (
    item: any,
    context?: { actionId?: string },
  ) => Promise<IItemActionResult | void>
}

/**
 * Defines the types of plugin sources supported by the system.
 * This enum allows for clear identification and selection of different plugin resolution and download mechanisms.
 */
export enum PluginSourceType {
  /**
   * Represents the proprietary TPEX plugin format, typically a compressed package.
   */
  TPEX = 'tpex',
  /**
   * Represents plugins distributed as standard npm packages.
   */
  NPM = 'npm',
  /**
   * Represents a local file system plugin source, typically used for development or manual installation.
   */
  FILE_SYSTEM = 'file_system',
}

export interface IPluginManager {
  plugins: Map<string, ITouchPlugin>
  active: string | null
  reloadingPlugins: Set<string>
  enabledPlugins: Set<string>
  dbUtils: any // Temporarily any, as DbUtils is internal to core-app
  initialLoadPromises: Promise<boolean>[]
  pluginPath: string
  watcher: FSWatcher | null
  devWatcher: any // Temporarily any, as DevPluginWatcher is internal to core-app
  healthMonitor: any | null // DevServerHealthMonitor instance, set by PluginModule

  getPluginList: () => Array<object>
  setActivePlugin: (pluginName: string) => boolean
  hasPlugin: (name: string) => boolean
  getPluginByName: (name: string) => ITouchPlugin | undefined
  enablePlugin: (pluginName: string) => Promise<boolean>
  disablePlugin: (pluginName: string) => Promise<boolean>
  reloadPlugin: (pluginName: string) => Promise<void>
  persistEnabledPlugins: () => Promise<void>
  listPlugins: () => Promise<Array<string>>
  loadPlugin: (pluginName: string) => Promise<boolean>
  unloadPlugin: (pluginName: string) => Promise<boolean>
  installFromSource: (request: PluginInstallRequest) => Promise<PluginInstallSummary>
  uninstallPlugin: (request: PluginApiUninstallRequest) => Promise<PluginApiUninstallResponse>
  /**
   * Register an internal plugin that is created in code (no manifest / scanning).
   * Internal plugins are always hidden from user-facing plugin lists.
   */
  registerInternalPlugin: (plugin: ITouchPlugin) => void
}

/**
 * Interface representing a unified plugin manifest.
 * This interface combines fields from the original `IManifest` and `IPluginManifest`
 * to provide a comprehensive and consistent metadata structure for all plugin types (tpex and npm).
 */
export interface IManifest {
  /**
   * Unique identifier for the plugin.
   * This is typically the package name for npm plugins or a unique string for tpex plugins.
   */
  id?: string
  /**
   * Stable plugin identifier. Localized display names should use `displayName`.
   */
  name: string
  /**
   * Optional localized display name shown to users.
   */
  displayName?: LocalizedTextValue
  /**
   * Version of the plugin, following semantic versioning (e.g., "1.0.0").
   */
  version: string
  /**
   * SDK API version for hard-cut runtime gating.
   * Format: YYMMDD (e.g., 251212 = 2025-12-12)
   * Plugins without this field, with invalid markers, or with version < 251212 are blocked by runtime.
   */
  sdkapi?: SdkApiVersion
  /**
   * Category id synced with Nexus (e.g., 'utilities', 'productivity').
   */
  category?: string
  /**
   * Marks legacy manifest entries that remain for migration compatibility.
   */
  deprecated?: boolean
  /**
   * Hides the plugin from normal store and capability listings.
   */
  hidden?: boolean
  /**
   * Replacement plugin name or id shown by store/governance surfaces.
   */
  replacedBy?: string
  /**
   * Short description of the plugin's functionality.
   */
  description: LocalizedTextValue
  /**
   * Author of the plugin, typically a name or email.
   */
  author: string
  /**
   * Main entry file for the plugin logic, relative to the plugin's root directory.
   * This file will be loaded when the plugin is activated.
   */
  main: string
  /**
   * Optional icon path or definition for the plugin.
   * This could be a file path to an image or a specific icon class/identifier.
   */
  icon?: string
  /**
   * Optional keywords for activating the plugin, e.g., for search or command matching.
   * These keywords help users discover and launch the plugin.
   */
  activationKeywords?: LocalizedListValue
  /**
   * Optional supported runtime platforms declared by the manifest.
   */
  platforms?: Record<string, boolean>
  /**
   * Explicit allowlist for plugin files eligible for account sync.
   * Omitted means legacy top-level JSON compatibility mode.
   */
  storageSync?: PluginStorageSyncManifest
  /**
   * Optional feature declarations exposed by the plugin runtime.
   */
  features?: IPluginFeature[]
  /**
   * Optional Search Provider declarations exposed by this plugin.
   */
  searchProviders?: SearchProviderManifestDescriptor[]
  /**
   * Optional semantic aliases for plugin discoverability.
   * Requires sdkapi >= 260626 for new plugin templates.
   */
  semanticAliases?: SemanticAliasManifestEntry[]
  /**
   * Optional indexed source lifecycle declarations exposed by this plugin.
   * This is manifest metadata only; runtime registration still requires an explicit host bridge.
   */
  indexedSources?: IndexedSourceManifestDescriptor[]
  /**
   * Declarative plugin preferences schema rendered natively by host Settings UI
   * and the Lazy Onboarding Gate (`manifest.json#preferences`).
   */
  preferences?: PluginPreferenceField[]
  /**
   * Optional relative path (e.g. 'help.md') rendered alongside the preferences setup / onboarding card.
   */
  helpFile?: string
  /**
   * Optional permission declarations.
   */
  permissions?: ManifestPermissions
  /**
   * Optional display reasons for declared permissions.
   */
  permissionReasons?: ManifestPermissionReasons
  /**
   * Optional runtime development configuration, typically used when running plugins from a dev server.
   */
  dev?: {
    enable?: boolean
    address?: string
    source?: boolean
  }
  /**
   * Legacy checksum of the sorted `_files` map. This is content integrity metadata,
   * not publisher identity or Nexus admission trust.
   */
  _signature?: string
  /**
   * Optional list of files included in the plugin package.
   * This can be used for integrity checks or resource management.
   */
  _files?: string[] | Record<string, string>
  /**
   * Development-specific configuration for the plugin.
   * This section is used during plugin development and might not be present in production builds.
   */
  plugin?: {
    dev: {
      /**
       * Whether development mode is enabled for the plugin.
       * If true, specific development features or debugging tools might be activated.
       */
      enable: boolean
      /**
       * Address for development server or resources.
       * For example, a local URL where the plugin's frontend assets are served during development.
       */
      address: string
    }
  }
  /**
   * Build-specific configuration for the plugin.
   * This section defines how the plugin is built, packaged, and verified.
   */
  build?: {
    /**
     * List of files to include in the build.
     */
    files: string[]
    /**
     * Secret configuration for the build process.
     */
    secret: {
      pos: string
      addon: string[]
    }
    /**
     * Verification settings for the plugin build.
     * Defines how the authenticity and integrity of the plugin are checked.
     */
    verify?: {
      /**
       * Whether online verification is enabled.
       */
      enable: boolean
      /**
       * Online verification strategy.
       */
      online: 'custom' | 'always' | 'once'
    }
    /**
     * Version update settings for the plugin.
     * Defines how the plugin handles updates and downgrades.
     */
    version?: {
      /**
       * Update strategy for the plugin:
       * - 'auto': Automatically updates the plugin.
       * - 'ask': Prompts the user before updating.
       * - 'readable': Provides a readable update notification.
       */
      update: 'auto' | 'ask' | 'readable'
      /**
       * Whether downgrading the plugin version is allowed.
       */
      downgrade: boolean
    }
  }
}

export * from './blocked-reasons'
export * from './install'
export * from './npm-contract'
export * from './package-policy'
export * from './preferences'
export * from './security-scan'
export type { IPluginLogger, LogDataType, LogItem } from './log/types'
export * from './risk'
export * from './sdk-version'
export * from './translation'
// Plugin runtime SDK should be imported from `@talex-touch/utils/plugin/sdk` to avoid root export collisions.
export * from './widget'
