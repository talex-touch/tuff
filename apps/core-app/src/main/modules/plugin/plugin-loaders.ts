import type { ITuffIcon, ManifestDivisionBoxConfig } from '@talex-touch/utils'
import type { AppLocale, LocalizedListValue, LocalizedTextValue } from '@talex-touch/utils/i18n'
import type { ManifestPermissionReasons, ManifestPermissions } from '@talex-touch/utils/permission'
import type {
  IPluginBuildInfo,
  IPluginDev,
  IPluginFeature,
  PluginPreferenceField,
  PluginStorageSyncManifest,
  SdkApiVersion
} from '@talex-touch/utils/plugin'
import type {
  FeatureSearchToken,
  IndexedSourceDescriptor,
  IndexedSourceManifestDescriptor,
  IndexedSourceManifestResolutionIssue,
  SearchProviderDescriptor,
  SearchProviderManifestResolutionIssue,
  SearchProviderManifestDescriptor
} from '@talex-touch/utils/search'
import path from 'node:path'
import { isFeatureUnavailableOnPlatform } from './feature-platform'
import {
  isLocalizedList,
  isLocalizedText,
  normalizeLocale,
  resolveLocalizedList,
  resolveLocalizedText
} from '@talex-touch/utils/i18n'
import {
  generatePermissionIssue,
  getPluginPermissionStatus,
  parseManifestPermissions,
  permissionRegistry
} from '@talex-touch/utils/permission'
import {
  CATEGORY_REQUIRED_MIN_VERSION,
  CURRENT_SDK_VERSION,
  INTERACTION_EXCLUSIVITY_STRICT_MIN_VERSION,
  OMNI_TRANSFER_DECLARATIVE_MIN_VERSION,
  resolveSdkApiVersion,
  validatePluginPreferencesSchema
} from '@talex-touch/utils/plugin'
import {
  resolveIndexedSourceManifestDescriptors,
  resolveSearchProviderManifestDescriptors
} from '@talex-touch/utils/search'
import fse from 'fs-extra'
import { TuffIconImpl } from '../../core/tuff-icon'
import { parseManifestDivisionBoxConfig } from '../../shared/division-box-manifest-parser'
import { getNetworkService } from '../network'
import { getLocale } from '../../utils/i18n-helper'
import { TouchPlugin } from './plugin'
import type { CompiledPluginIndexEntry } from './plugin-manifest-index'
import { setPluginStorageSyncPolicy } from './plugin-storage-sync'
import { PluginFeature } from './plugin-feature'
import { type PackagedManifest, ensurePluginRuntimeIntegrity } from './plugin-runtime-integrity'
import { getPluginSdkHardCutGate, SDKAPI_BLOCKED_CODE } from './sdkapi-hard-cut-gate'

/**
 * Plugin manifest structure from manifest.json
 */
export interface PluginManifest {
  id?: string
  name: string | LocalizedTextValue
  displayName?: LocalizedTextValue
  version: string
  description: LocalizedTextValue
  /**
   * Category id synced with Nexus (e.g., 'utilities', 'productivity').
   */
  category?: string
  icon: ITuffIcon
  dev?: IPluginDev
  main?: string
  build?: IPluginBuildInfo
  platforms?: Record<string, boolean>
  features?: LocalizedPluginFeature[]
  searchProviders?: SearchProviderManifestDescriptor[]
  indexedSources?: IndexedSourceManifestDescriptor[]
  divisionBox?: ManifestDivisionBoxConfig
  /**
   * Explicit activation triggers (e.g., ['onStartup']). Plugins without 'onStartup' stay
   * dormant at boot until first use.
   */
  activationEvents?: string[]
  /**
   * SDK API version for hard-cut runtime gating.
   * Format: YYMMDD (e.g., 251212)
   */
  sdkapi?: SdkApiVersion
  /**
   * Permission declarations
   */
  permissions?: ManifestPermissions
  /**
   * Permission reasons for user display
   */
  permissionReasons?: ManifestPermissionReasons
  storageSync?: PluginStorageSyncManifest
  preferences?: PluginPreferenceField[]
  helpFile?: string
}

type StorageSyncManifestResolution =
  | { mode: 'legacy' }
  | { mode: 'allowlist'; manifest: PluginStorageSyncManifest }
  | { mode: 'invalid'; reason: string }

function resolveStorageSyncManifest(value: unknown): StorageSyncManifestResolution {
  if (value === undefined) {
    return { mode: 'legacy' }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { mode: 'invalid', reason: 'storageSync must be an object.' }
  }

  const storageSyncRecord = value as Record<string, unknown>
  const rawFiles = storageSyncRecord.files
  if (!Array.isArray(rawFiles) || rawFiles.length > 64) {
    return { mode: 'invalid', reason: 'storageSync.files must contain at most 64 entries.' }
  }

  const seen = new Set<string>()
  const files: Array<PluginStorageSyncManifest['files'][number]> = []
  for (const rawFile of rawFiles) {
    if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
      return { mode: 'invalid', reason: 'Every storageSync.files entry must be an object.' }
    }

    const record = rawFile as Record<string, unknown>
    const pathValue = record.path
    const kind = record.kind
    const displayName = record.displayName
    const rawPath = typeof pathValue === 'string' ? pathValue.trim() : ''
    const normalizedPath = rawPath.replaceAll('\\', '/')
    const segments = normalizedPath.split('/')
    if (
      !normalizedPath ||
      normalizedPath.length > 256 ||
      normalizedPath.includes('\0') ||
      normalizedPath.startsWith('/') ||
      /^[A-Za-z]:\//.test(normalizedPath) ||
      !normalizedPath.toLowerCase().endsWith('.json') ||
      segments.some((segment) => !segment || segment === '.' || segment === '..') ||
      seen.has(normalizedPath)
    ) {
      return {
        mode: 'invalid',
        reason: `Invalid or duplicate storageSync path: ${rawPath || '<empty>'}.`
      }
    }
    if (kind !== 'settings' && kind !== 'data') {
      return { mode: 'invalid', reason: `Invalid storageSync kind for ${normalizedPath}.` }
    }
    if (
      displayName !== undefined &&
      typeof displayName !== 'string' &&
      !isLocalizedText(displayName)
    ) {
      return { mode: 'invalid', reason: `Invalid storageSync displayName for ${normalizedPath}.` }
    }

    const normalizedDisplayName =
      displayName === undefined ? undefined : (displayName as LocalizedTextValue)
    seen.add(normalizedPath)
    files.push({
      path: normalizedPath,
      kind,
      ...(normalizedDisplayName === undefined ? {} : { displayName: normalizedDisplayName })
    })
  }

  return {
    mode: 'allowlist',
    manifest: Object.freeze({ files: Object.freeze(files) })
  }
}

type LocalizedPluginFeature = Omit<IPluginFeature, 'name' | 'desc' | 'keywords'> & {
  name: LocalizedTextValue
  desc: LocalizedTextValue
  keywords?: LocalizedListValue
}

function getCurrentAppLocale(): AppLocale {
  return normalizeLocale(getLocale()) ?? 'en-US'
}

function resolveManifestPluginName(pluginInfo: PluginManifest, fallbackName: string): string {
  if (typeof pluginInfo.name === 'string' && pluginInfo.name.trim()) {
    return pluginInfo.name.trim()
  }

  if (typeof pluginInfo.id === 'string' && pluginInfo.id.trim()) {
    return pluginInfo.id.trim()
  }

  return fallbackName
}

function resolveManifestDisplayName(pluginInfo: PluginManifest, locale: AppLocale): string {
  const value = pluginInfo.displayName ?? pluginInfo.name
  if (typeof value === 'string') {
    return value.trim() || resolveManifestPluginName(pluginInfo, '')
  }
  if (isLocalizedText(value)) {
    return resolveLocalizedText(value, locale)
  }
  return resolveManifestPluginName(pluginInfo, '')
}

function resolveManifestDescription(pluginInfo: PluginManifest, locale: AppLocale): string {
  const value = pluginInfo.description
  if (typeof value === 'string') {
    return value || 'No description.'
  }
  if (isLocalizedText(value)) {
    return resolveLocalizedText(value, locale)
  }
  return 'No description.'
}

function resolveBuildIndexEntry(build: IPluginBuildInfo | undefined): string | undefined {
  const index = build?.index
  if (!index || typeof index !== 'object' || Array.isArray(index)) return undefined
  const entry = (index as { entry?: unknown }).entry
  return typeof entry === 'string' ? entry : undefined
}

function resolveManifestPermissionReasons(
  reasons: ManifestPermissionReasons | undefined,
  locale: AppLocale
): Record<string, string> {
  const resolved: Record<string, string> = {}
  for (const [permissionId, reason] of Object.entries(reasons ?? {})) {
    resolved[permissionId] = isLocalizedText(reason) ? resolveLocalizedText(reason, locale) : reason
  }
  return resolved
}

function resolveManifestFeature(
  feature: LocalizedPluginFeature,
  locale: AppLocale
): IPluginFeature {
  const name = isLocalizedText(feature.name)
    ? resolveLocalizedText(feature.name, locale)
    : feature.name
  const desc = isLocalizedText(feature.desc)
    ? resolveLocalizedText(feature.desc, locale)
    : feature.desc
  const keywords = isLocalizedList(feature.keywords)
    ? resolveLocalizedList(feature.keywords, locale)
    : feature.keywords

  return {
    ...feature,
    name,
    desc,
    keywords
  }
}

/**
 * Plugin loader interface
 */
export interface IPluginLoader {
  load: () => Promise<TouchPlugin>
  getLoadedManifest?: () => PluginManifest | undefined
}

abstract class BasePluginLoader {
  protected readonly pluginName: string
  protected readonly pluginPath: string
  protected readonly touchPlugin: TouchPlugin
  protected loadedManifest: PluginManifest | undefined

  constructor(pluginName: string, pluginPath: string) {
    this.pluginName = pluginName
    this.pluginPath = pluginPath
    this.touchPlugin = createPluginLoadShell(this.pluginName, this.pluginPath, {
      skipDataInit: true
    })
  }

  getLoadedManifest(): PluginManifest | undefined {
    return this.loadedManifest
  }

  /**
   * Load common plugin information from manifest
   * @param pluginInfo - Plugin manifest data
   */
  protected async loadCommon(
    pluginInfo: PluginManifest,
    precomputed?: {
      entitySearchTokens?: FeatureSearchToken[]
      featureSearchTokensById?: Record<string, FeatureSearchToken[]>
    }
  ): Promise<void> {
    this.loadedManifest = pluginInfo
    const locale = getCurrentAppLocale()
    const manifestPluginName = resolveManifestPluginName(pluginInfo, this.pluginName)
    const manifestDisplayName = resolveManifestDisplayName(pluginInfo, locale)
    const manifestDescription = resolveManifestDescription(pluginInfo, locale)
    const localizedName =
      pluginInfo.displayName ?? (isLocalizedText(pluginInfo.name) ? pluginInfo.name : undefined)
    const localizedDescription = isLocalizedText(pluginInfo.description)
      ? pluginInfo.description
      : undefined
    const resolvedFeatures = pluginInfo.features?.map((feature) =>
      resolveManifestFeature(feature, locale)
    )

    if (manifestPluginName !== this.pluginName) {
      this.touchPlugin.issues.push({
        type: 'error',
        message: `Plugin name in manifest ('${manifestPluginName}') does not match directory name ('${this.pluginName}').`,
        source: 'manifest.json',
        code: 'NAME_MISMATCH',
        suggestion: 'Ensure the plugin directory name matches the "name" field in manifest.json.',
        meta: { expected: this.pluginName, actual: manifestPluginName },
        timestamp: Date.now()
      })
    }

    // B.3: Validate required manifest fields
    if (!manifestPluginName) {
      this.touchPlugin.issues.push({
        type: 'error',
        message: 'Missing required "name" field in manifest.json.',
        source: 'manifest.json',
        code: 'MANIFEST_MISSING_NAME',
        timestamp: Date.now()
      })
    }
    if (!pluginInfo.version) {
      this.touchPlugin.issues.push({
        type: 'warning',
        message: 'Missing "version" field in manifest.json. Defaulting to "0.0.0".',
        source: 'manifest.json',
        code: 'MANIFEST_MISSING_VERSION',
        timestamp: Date.now()
      })
    }

    this.touchPlugin.name = manifestPluginName || this.pluginName
    this.touchPlugin.pluginId =
      typeof pluginInfo.id === 'string' && pluginInfo.id.trim()
        ? pluginInfo.id.trim()
        : this.touchPlugin.name
    this.touchPlugin.displayName = manifestDisplayName || this.touchPlugin.name
    this.touchPlugin.localizedName = localizedName
    this.touchPlugin.localizedDescription = localizedDescription
    this.touchPlugin.version = pluginInfo.version || '0.0.0'
    this.touchPlugin.desc = manifestDescription
    const rawDevConfig = pluginInfo.dev || { enable: false, address: '', source: false }
    const normalizedDevConfig: IPluginDev = {
      enable: rawDevConfig.enable === true,
      source: rawDevConfig.source === true,
      address: typeof rawDevConfig.address === 'string' ? rawDevConfig.address.trim() : ''
    }
    this.touchPlugin.dev = normalizedDevConfig
    this.touchPlugin.build = Array.isArray(pluginInfo.build?.widgets)
      ? { widgets: [...pluginInfo.build.widgets] }
      : undefined
    const buildIndexEntry = resolveBuildIndexEntry(pluginInfo.build)
    this.touchPlugin.setPreludeContract({
      ...(pluginInfo.main === undefined ? {} : { main: pluginInfo.main }),
      ...(buildIndexEntry === undefined ? {} : { buildIndexEntry })
    })
    this.touchPlugin.platforms = pluginInfo.platforms || {}
    this.touchPlugin.activationEvents = Array.isArray(pluginInfo.activationEvents)
      ? pluginInfo.activationEvents.filter((entry): entry is string => typeof entry === 'string')
      : undefined
    if (precomputed?.entitySearchTokens) {
      this.touchPlugin.precomputedEntitySearchTokens = precomputed.entitySearchTokens
    }

    // Category (for UI grouping)
    this.touchPlugin.category =
      typeof pluginInfo.category === 'string' && pluginInfo.category.trim()
        ? pluginInfo.category.trim()
        : undefined
    const storageSyncResolution = resolveStorageSyncManifest(pluginInfo.storageSync)
    setPluginStorageSyncPolicy(
      this.touchPlugin,
      storageSyncResolution.mode,
      storageSyncResolution.mode === 'allowlist' ? storageSyncResolution.manifest : undefined
    )
    if (storageSyncResolution.mode === 'invalid') {
      this.touchPlugin.issues.push({
        type: 'error',
        message: storageSyncResolution.reason,
        source: 'manifest.json',
        code: 'PLUGIN_STORAGE_SYNC_MANIFEST_INVALID',
        suggestion:
          'Declare exact JSON paths under storageSync.files, or omit storageSync for legacy compatibility.',
        timestamp: Date.now()
      })
    }

    // SDK version hard-cut gate
    const resolvedSdkapi = resolveSdkApiVersion(pluginInfo.sdkapi)
    this.touchPlugin.sdkapi = resolvedSdkapi
    const sdkHardCutGate = getPluginSdkHardCutGate(this.pluginName, pluginInfo.sdkapi)
    const sdkBlocked = sdkHardCutGate.blocked

    if (sdkBlocked) {
      const blockedMessage =
        sdkHardCutGate.message ||
        `Plugin "${this.pluginName}" is blocked by the sdkapi hard-cut gate.`
      this.touchPlugin.issues.push({
        type: 'error',
        message: blockedMessage,
        source: 'manifest.json',
        code: SDKAPI_BLOCKED_CODE,
        suggestion: sdkHardCutGate.suggestion,
        meta: {
          declaredVersion: pluginInfo.sdkapi,
          resolvedVersion: sdkHardCutGate.resolvedSdkapi,
          currentVersion: CURRENT_SDK_VERSION,
          reason: sdkHardCutGate.reason
        },
        timestamp: Date.now()
      })
      this.touchPlugin.setLoadState('load_failed', {
        code: SDKAPI_BLOCKED_CODE,
        message: blockedMessage
      })
    }

    // Require category for sdkapi >= 260114
    if (
      resolvedSdkapi !== undefined &&
      resolvedSdkapi >= CATEGORY_REQUIRED_MIN_VERSION &&
      !this.touchPlugin.category
    ) {
      this.touchPlugin.logger.error(
        `[PluginLoader] Missing required manifest.json.category (sdkapi >= ${CATEGORY_REQUIRED_MIN_VERSION})`,
        { declaredSdkapi: pluginInfo.sdkapi, resolvedSdkapi }
      )
      this.touchPlugin.issues.push({
        type: 'error',
        message: `Missing required "category" in manifest.json (required when sdkapi >= ${CATEGORY_REQUIRED_MIN_VERSION}).`,
        source: 'manifest.json',
        code: 'CATEGORY_MISSING',
        suggestion: 'Add a category id (synced with Nexus), e.g. "category": "utilities".',
        meta: {
          requiredMinSdk: CATEGORY_REQUIRED_MIN_VERSION,
          resolvedSdkapi,
          declaredSdkapi: pluginInfo.sdkapi
        },
        timestamp: Date.now()
      })
    }

    // C.1: Validate permission IDs against registry before parsing
    if (pluginInfo.permissions) {
      const rawIds: string[] = Array.isArray(pluginInfo.permissions)
        ? pluginInfo.permissions
        : [...(pluginInfo.permissions.required || []), ...(pluginInfo.permissions.optional || [])]
      const unknownIds = rawIds.filter(
        (id) => typeof id === 'string' && !permissionRegistry.has(id)
      )
      if (unknownIds.length > 0) {
        this.touchPlugin.issues.push({
          type: 'warning',
          message: `Unknown permission IDs in manifest: ${unknownIds.join(', ')}`,
          source: 'manifest.json',
          code: 'UNKNOWN_PERMISSION_IDS',
          suggestion: 'Check permission IDs against the Permission Registry documentation.',
          meta: { unknownIds },
          timestamp: Date.now()
        })
      }
    }

    // Parse permissions from manifest
    const parsedPermissions = parseManifestPermissions({
      permissions: pluginInfo.permissions,
      permissionReasons: pluginInfo.permissionReasons
    })
    const resolvedPermissionReasons = resolveManifestPermissionReasons(
      parsedPermissions.reasons,
      locale
    )

    // Store permission info on plugin for later reference (use copies to avoid circular refs)
    this.touchPlugin.declaredPermissions = {
      required: [...parsedPermissions.required],
      optional: [...parsedPermissions.optional],
      reasons: resolvedPermissionReasons,
      localizedReasons: { ...parsedPermissions.reasons }
    }

    this.touchPlugin.searchProviders = this.resolveSearchProviders(
      pluginInfo.searchProviders,
      resolvedFeatures,
      parsedPermissions
    )
    this.touchPlugin.indexedSources = this.resolveIndexedSources(
      pluginInfo.indexedSources,
      parsedPermissions
    )

    // Generate permission status (granted permissions will be loaded by PermissionModule)
    if (!sdkBlocked) {
      const permissionStatus = getPluginPermissionStatus(
        this.pluginName,
        resolvedSdkapi,
        { required: parsedPermissions.required, optional: parsedPermissions.optional },
        [] // No grants loaded yet at this stage
      )

      // Add permission-related issue if needed
      const permissionIssue = generatePermissionIssue(permissionStatus)
      if (permissionIssue) {
        this.touchPlugin.issues.push({
          type: permissionIssue.type,
          message: permissionIssue.message,
          source: 'manifest.json',
          code: permissionIssue.code,
          suggestion: permissionIssue.suggestion,
          meta: {
            // Use spread to create copies and avoid circular references
            required: [...parsedPermissions.required],
            optional: [...parsedPermissions.optional],
            enforcePermissions: permissionStatus.enforcePermissions
          },
          timestamp: Date.now()
        })
      }
    }

    // Parse and store DivisionBox configuration from manifest
    if (pluginInfo.divisionBox) {
      this.touchPlugin.divisionBoxConfig = parseManifestDivisionBoxConfig(
        pluginInfo.divisionBox,
        this.pluginName
      )
    }

    // Store validated declarative preferences & helpFile from manifest for host Settings UI
    if (Array.isArray(pluginInfo.preferences) && pluginInfo.preferences.length > 0) {
      const prefCheck = validatePluginPreferencesSchema(pluginInfo.preferences)
      if (prefCheck.valid) {
        this.touchPlugin.preferences = pluginInfo.preferences.map((field) => ({ ...field }))
      }
    }
    if (typeof pluginInfo.helpFile === 'string' && pluginInfo.helpFile.trim().length > 0) {
      this.touchPlugin.helpFile = pluginInfo.helpFile.trim()
    }

    // README loading is handled by specific loader implementations (LocalPluginLoader or DevPluginLoader)

    const icon = new TuffIconImpl(
      this.pluginPath,
      pluginInfo.icon.type,
      pluginInfo.icon.value,
      this.touchPlugin.dev,
      pluginInfo.icon.colorful,
      pluginInfo.icon.color
    )
    await icon.init()
    this.touchPlugin.icon = icon
    if (icon.status === 'error') {
      this.touchPlugin.issues.push({
        type: 'warning',
        message: 'Icon loading failed',
        source: 'icon',
        code: 'PLUGIN_ICON_LOAD_FAILED',
        timestamp: Date.now()
      })
    }

    if (sdkBlocked) return

    if (resolvedFeatures) {
      const iconInitPromises: Promise<void>[] = []
      ;[...resolvedFeatures].forEach((feature: IPluginFeature) => {
        if (
          feature.omniTransfer?.enabled === true &&
          (resolvedSdkapi === undefined || resolvedSdkapi < OMNI_TRANSFER_DECLARATIVE_MIN_VERSION)
        ) {
          this.touchPlugin.issues.push({
            type: 'warning',
            message: `Feature '${feature.name || feature.id}' declares omniTransfer but sdkapi is below ${OMNI_TRANSFER_DECLARATIVE_MIN_VERSION}. Declaration will be ignored.`,
            source: `feature:${feature.id}`,
            code: 'OMNI_TRANSFER_SDK_TOO_LOW',
            meta: {
              featureId: feature.id,
              declaredSdkapi: pluginInfo.sdkapi,
              resolvedSdkapi,
              requiredSdkapi: OMNI_TRANSFER_DECLARATIVE_MIN_VERSION
            },
            timestamp: Date.now()
          })
        }

        // C.1.5: Honour the manifest's platform declaration
        if (isFeatureUnavailableOnPlatform(feature, process.platform)) {
          this.touchPlugin.issues.push({
            type: 'warning',
            message: `Feature '${feature.name || feature.id}' is not registered: its manifest declares it unavailable on ${process.platform}.`,
            source: `feature:${feature.id}`,
            code: 'FEATURE_PLATFORM_EXCLUDED',
            meta: { featureId: feature.id, platform: process.platform },
            timestamp: Date.now()
          })
          return
        }

        // Validate mutual exclusivity: push: true cannot coexist with exclusive interaction (webcontent)
        const isExclusiveInteraction = feature.interaction?.type === 'webcontent'
        const isPush = feature.push === true
        if (isPush && isExclusiveInteraction) {
          const sdkapi = this.touchPlugin.sdkapi
          if (sdkapi && sdkapi >= INTERACTION_EXCLUSIVITY_STRICT_MIN_VERSION) {
            this.touchPlugin.issues.push({
              type: 'error',
              message: `Feature '${feature.name || feature.id}' declares both 'push: true' and 'interaction.type: "webcontent"'. Starting from sdkapi ${INTERACTION_EXCLUSIVITY_STRICT_MIN_VERSION}, these modes are strictly mutually exclusive.`,
              source: `feature:${feature.id}`,
              code: 'PLUGIN_MANIFEST_INTERACTION_CONFLICT',
              meta: { featureId: feature.id, interactionType: feature.interaction?.type },
              timestamp: Date.now()
            })
            return
          } else {
            this.touchPlugin.issues.push({
              type: 'warning',
              message: `Feature '${feature.name || feature.id}' declares both 'push: true' and 'interaction.type: "webcontent"'. These modes are mutually exclusive; future sdkapi ${INTERACTION_EXCLUSIVITY_STRICT_MIN_VERSION} will reject this.`,
              source: `feature:${feature.id}`,
              code: 'PLUGIN_MANIFEST_INTERACTION_CONFLICT_WARN',
              meta: { featureId: feature.id, interactionType: feature.interaction?.type },
              timestamp: Date.now()
            })
          }
        }

        // C.2: Validate feature commands structure
        if (!feature.commands || !Array.isArray(feature.commands)) {
          this.touchPlugin.issues.push({
            type: 'warning',
            message: `Feature '${feature.name || feature.id}' has missing or invalid "commands" (expected array).`,
            source: `feature:${feature.id}`,
            code: 'INVALID_FEATURE_COMMANDS',
            meta: { featureId: feature.id },
            timestamp: Date.now()
          })
        }

        const precomputedTokens = precomputed?.featureSearchTokensById?.[feature.id]
        const pluginFeature = new PluginFeature(
          this.pluginPath,
          precomputedTokens ? { ...feature, searchTokens: precomputedTokens } : feature,
          this.touchPlugin.dev
        )
        if (!this.touchPlugin.addFeature(pluginFeature)) {
          this.touchPlugin.issues.push({
            type: 'warning',
            message: `Feature '${feature.name}' could not be added. It might be a duplicate or have an invalid format.`,
            source: `feature:${feature.id}`,
            code: 'FEATURE_ADD_FAILED',
            meta: { feature },
            timestamp: Date.now()
          })
        }

        if (pluginFeature.icon instanceof TuffIconImpl) {
          iconInitPromises.push(pluginFeature.icon.init())
        }
      })

      await Promise.allSettled(iconInitPromises)

      this.touchPlugin.features.forEach((pluginFeature) => {
        if (pluginFeature.icon.status === 'error') {
          this.touchPlugin.issues.push({
            type: 'warning',
            message: `Icon for feature '${pluginFeature.name}' failed to load`,
            source: `feature:${pluginFeature.id}`,
            code: 'FEATURE_ICON_LOAD_FAILED',
            timestamp: Date.now()
          })
        }
      })
    }
  }

  private resolveSearchProviders(
    manifestProviders: SearchProviderManifestDescriptor[] | undefined,
    features: IPluginFeature[] | undefined,
    parsedPermissions: { required: string[]; optional: string[] }
  ): SearchProviderDescriptor[] | undefined {
    const result = resolveSearchProviderManifestDescriptors({
      manifestProviders,
      features,
      defaults: {
        pluginName: this.touchPlugin.name,
        displayName: this.touchPlugin.name,
        owner: 'third-party-plugin',
        defaultOrder: 100
      },
      declaredPermissionIds: [...parsedPermissions.required, ...parsedPermissions.optional]
    })

    result.issues.forEach((issue) => this.pushSearchProviderIssue(issue))
    if (
      result.coverage.hasExplicitProviders ||
      result.derivedFromPushFeatures ||
      result.issues.length > 0
    ) {
      return result.descriptors
    }

    return undefined
  }

  private pushSearchProviderIssue(issue: SearchProviderManifestResolutionIssue): void {
    if (issue.code === 'SEARCH_PROVIDER_DERIVED_FROM_PUSH_FEATURE') {
      this.touchPlugin.issues.push({
        type: 'warning',
        message: issue.message,
        source: 'manifest.json',
        code: issue.code,
        suggestion:
          'Declare manifest.searchProviders with mode "push" and permissionScopes ["root-results"].',
        meta: { featureIds: issue.featureIds ?? [] },
        timestamp: Date.now()
      })
      return
    }

    if (issue.code === 'SEARCH_PROVIDER_PARTIAL_PUSH_FEATURE_COVERAGE') {
      this.touchPlugin.issues.push({
        type: 'warning',
        message: issue.message,
        source: 'manifest.json',
        code: issue.code,
        suggestion:
          "Declare a searchProvider carrying each push feature's featureId, or drop push from the features that should not reach root results.",
        meta: { featureIds: issue.featureIds ?? [] },
        timestamp: Date.now()
      })
      return
    }

    if (issue.code === 'SEARCH_PROVIDER_PERMISSION_MISSING') {
      this.touchPlugin.issues.push({
        type: 'error',
        message: issue.message,
        source: `searchProvider:${issue.providerId ?? '<unknown>'}`,
        code: issue.code,
        suggestion: 'Add the missing permissions to manifest.json permissions.required.',
        meta: {
          providerId: issue.providerId,
          missingPermissionIds: issue.missingPermissionIds ?? [],
          permissionScopes: issue.permissionScopes ?? []
        },
        timestamp: Date.now()
      })
      return
    }

    if (issue.code === 'SEARCH_PROVIDER_POLICY_BLOCKED') {
      this.touchPlugin.issues.push({
        type: 'error',
        message: issue.message,
        source: `searchProvider:${issue.providerId ?? '<unknown>'}`,
        code: issue.code,
        meta: {
          providerId: issue.providerId,
          status: issue.status,
          issues: issue.issues ?? []
        },
        timestamp: Date.now()
      })
      return
    }

    this.touchPlugin.issues.push({
      type: issue.type,
      message: issue.message,
      source: 'manifest.json',
      code: issue.code,
      meta: { index: issue.index },
      timestamp: Date.now()
    })
  }

  private resolveIndexedSources(
    manifestSources: IndexedSourceManifestDescriptor[] | undefined,
    parsedPermissions: { required: string[]; optional: string[] }
  ): IndexedSourceDescriptor[] | undefined {
    const result = resolveIndexedSourceManifestDescriptors({
      manifestSources,
      defaults: {
        pluginName: this.touchPlugin.name,
        owner: 'third-party-plugin'
      },
      declaredPermissionIds: [...parsedPermissions.required, ...parsedPermissions.optional]
    })

    result.issues.forEach((issue) => this.pushIndexedSourceIssue(issue))
    if (manifestSources !== undefined || result.issues.length > 0) {
      return result.descriptors
    }

    return undefined
  }

  private pushIndexedSourceIssue(issue: IndexedSourceManifestResolutionIssue): void {
    if (issue.code === 'INDEXED_SOURCE_PERMISSION_MISSING') {
      this.touchPlugin.issues.push({
        type: 'error',
        message: issue.message,
        source: `indexedSource:${issue.sourceId ?? '<unknown>'}`,
        code: issue.code,
        suggestion: 'Add the missing permissions to manifest.json permissions.required.',
        meta: {
          sourceId: issue.sourceId,
          missingPermissionIds: issue.missingPermissionIds ?? [],
          permissionScopes: issue.permissionScopes ?? []
        },
        timestamp: Date.now()
      })
      return
    }

    if (issue.code === 'INDEXED_SOURCE_ADMISSION_BLOCKED') {
      this.touchPlugin.issues.push({
        type: 'error',
        message: issue.message,
        source: `indexedSource:${issue.sourceId ?? '<unknown>'}`,
        code: issue.code,
        meta: {
          sourceId: issue.sourceId,
          admissionIssues: issue.admissionIssues ?? []
        },
        timestamp: Date.now()
      })
      return
    }

    this.touchPlugin.issues.push({
      type: issue.type,
      message: issue.message,
      source: 'manifest.json',
      code: issue.code,
      meta: { index: issue.index, sourceId: issue.sourceId },
      timestamp: Date.now()
    })
  }
}

export function createPluginLoadShell(
  pluginName: string,
  pluginPath: string,
  options?: { skipDataInit?: boolean }
): TouchPlugin {
  const shellIcon = new TuffIconImpl(pluginPath, 'class', 'i-carbon-plug')
  const plugin = new TouchPlugin(
    pluginName,
    shellIcon,
    '0.0.0',
    '',
    '',
    { enable: false, address: '', source: false },
    pluginPath,
    undefined,
    options
  )
  plugin.setLoadState('loading')
  return plugin
}

/**
 * Loader for local plugins
 */
class LocalPluginLoader extends BasePluginLoader implements IPluginLoader {
  private readonly preloadedManifest?: PluginManifest
  private readonly indexEntry?: CompiledPluginIndexEntry

  constructor(
    pluginName: string,
    pluginPath: string,
    preloaded?: { manifest?: PluginManifest; indexEntry?: CompiledPluginIndexEntry }
  ) {
    super(pluginName, pluginPath)
    this.preloadedManifest = preloaded?.manifest
    this.indexEntry = preloaded?.indexEntry
  }

  async load(): Promise<TouchPlugin> {
    const manifestPath = path.resolve(this.pluginPath, 'manifest.json')
    try {
      let pluginInfo =
        (this.indexEntry?.manifest as unknown as PluginManifest | undefined) ??
        this.preloadedManifest ??
        (fse.readJSONSync(manifestPath) as PluginManifest)
      const integrity = await ensurePluginRuntimeIntegrity({
        pluginDir: this.pluginPath,
        manifest: pluginInfo as unknown as PackagedManifest
      })

      if (integrity.manifestUpdated || integrity.repairedFiles.length > 0) {
        pluginInfo = fse.readJSONSync(manifestPath) as PluginManifest
      }

      if (integrity.missingFiles.length > 0) {
        this.touchPlugin.issues.push({
          type: 'error',
          message: `Missing required webcontent entry files: ${integrity.missingFiles.join(', ')}.`,
          source: 'filesystem',
          code: 'MISSING_WEBCONTENT_ENTRY',
          suggestion: integrity.archivePath
            ? 'Restore the plugin package archive or reinstall the plugin to recover bundled UI files.'
            : 'Reinstall the plugin to recover bundled UI files.',
          meta: {
            archivePath: integrity.archivePath,
            repairedFiles: integrity.repairedFiles,
            repairError: integrity.repairError,
            requiredFiles: integrity.requiredFiles
          },
          timestamp: Date.now()
        })
      }

      await this.loadCommon(
        pluginInfo,
        this.indexEntry
          ? {
              entitySearchTokens: this.indexEntry.entitySearchTokens,
              featureSearchTokensById: this.indexEntry.featureSearchTokensById
            }
          : undefined
      )

      // Do NOT eagerly read README.md during startup load; track presence only and serve lazily via loadReadme().
      const readmePath = path.resolve(this.pluginPath, 'README.md')
      this.touchPlugin.hasReadme = this.indexEntry
        ? this.indexEntry.hasReadme
        : fse.existsSync(readmePath)
      this.touchPlugin.readme = ''
    } catch (error) {
      const err = error as Error
      this.touchPlugin.issues.push({
        type: 'error',
        message: `Failed to read or parse local manifest.json: ${err.message}`,
        source: 'manifest.json',
        code: 'INVALID_MANIFEST_JSON',
        meta: { error: err.stack },
        timestamp: Date.now()
      })
    }
    return this.touchPlugin
  }
}

/**
 * Loader for plugins in development mode
 */
class DevPluginLoader extends BasePluginLoader implements IPluginLoader {
  private readonly devConfig: IPluginDev

  constructor(pluginName: string, pluginPath: string, devConfig: IPluginDev) {
    super(pluginName, pluginPath)
    this.devConfig = devConfig
    // Set dev config immediately so it's available even if remote fetch fails
    this.touchPlugin.dev = devConfig
  }

  private resolveDevResourceUrl(resourcePath: string): string | null {
    try {
      return new URL(resourcePath, this.devConfig.address).toString()
    } catch {
      return null
    }
  }

  private loadLocalManifest(): PluginManifest {
    const manifestPath = path.resolve(this.pluginPath, 'manifest.json')
    return fse.readJSONSync(manifestPath) as PluginManifest
  }

  private loadLocalReadme(): void {
    const readmePath = path.resolve(this.pluginPath, 'README.md')
    this.touchPlugin.readme = fse.existsSync(readmePath)
      ? fse.readFileSync(readmePath, 'utf-8')
      : ''
  }

  private async fallbackToLocalAssets(
    remoteManifestUrl: string,
    remoteError: Error
  ): Promise<boolean> {
    try {
      const localPluginInfo = this.loadLocalManifest()
      const localDevConfig: IPluginDev = {
        enable: this.devConfig.enable,
        source: false,
        address: this.devConfig.address
      }

      await this.loadCommon({
        ...localPluginInfo,
        dev: localDevConfig
      })
      this.loadLocalReadme()

      this.touchPlugin.issues.push({
        type: 'warning',
        message: `Failed to fetch remote manifest from ${remoteManifestUrl}: ${remoteError.message}. Falling back to local plugin assets for this session.`,
        source: 'dev-mode',
        code: 'DEV_SOURCE_FALLBACK_LOCAL',
        suggestion:
          'Ensure the dev server is running at the correct address if you want hot reload from dev source.',
        meta: {
          url: remoteManifestUrl,
          error: remoteError.message
        },
        timestamp: Date.now()
      })
      this.touchPlugin.logger.debug(
        `[Dev] Remote manifest unavailable, fell back to local assets: ${remoteError.message}`
      )
      return true
    } catch (localError) {
      const localManifestError =
        localError instanceof Error ? localError.message : String(localError)
      this.touchPlugin.issues.push({
        type: 'error',
        message: `Failed to fetch remote manifest from ${remoteManifestUrl}: ${remoteError.message}. In dev-source mode, this is a fatal error.`,
        source: 'dev-mode',
        code: 'REMOTE_MANIFEST_FAILED',
        suggestion:
          'Ensure the dev server is running at the correct address and the manifest.json is accessible.',
        meta: {
          url: remoteManifestUrl,
          localManifestError
        },
        timestamp: Date.now()
      })
      return false
    }
  }

  async load(): Promise<TouchPlugin> {
    let pluginInfo: PluginManifest
    const remoteManifestUrl = this.resolveDevResourceUrl('manifest.json')

    if (!remoteManifestUrl) {
      this.touchPlugin.issues.push({
        type: 'error',
        message: `Invalid dev.address in manifest.json: "${this.devConfig.address}". Falling back to local plugin assets.`,
        source: 'dev-mode',
        code: 'DEV_ADDRESS_INVALID',
        suggestion: 'Set dev.address to a valid absolute URL (e.g. http://127.0.0.1:5173).',
        timestamp: Date.now()
      })
      return this.touchPlugin
    }

    try {
      this.touchPlugin.logger.debug(`[Dev] Fetching remote manifest from ${remoteManifestUrl}`)
      const response = await getNetworkService().request<PluginManifest>({
        method: 'GET',
        url: remoteManifestUrl,
        timeoutMs: 2000,
        responseType: 'json',
        retryPolicy: { maxRetries: 0 },
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36'
        }
      })
      pluginInfo = response.data
      this.touchPlugin.logger.debug(
        `[Dev] Remote manifest fetched successfully. Version: ${pluginInfo.version}`
      )
      // Note: manifest.json is NOT written here to avoid triggering file watchers
      // It will be synced by DevServerHealthMonitor when manifest changes are detected via heartbeat
      this.touchPlugin.issues.push({
        type: 'warning',
        message: `Plugin is running in development mode, loading from ${this.devConfig.address}.`,
        source: 'dev-mode',
        code: 'DEV_MODE_ACTIVE',
        timestamp: Date.now()
      })
    } catch (error) {
      const err = error as Error
      const fallbackSucceeded = await this.fallbackToLocalAssets(remoteManifestUrl, err)
      if (fallbackSucceeded) {
        return this.touchPlugin
      }
      return this.touchPlugin
    }

    await this.loadCommon({
      ...pluginInfo,
      dev: this.devConfig
    })

    // Load README from dev server
    try {
      const remoteReadmeUrl = this.resolveDevResourceUrl('README.md')
      if (!remoteReadmeUrl) {
        this.touchPlugin.readme = ''
        return this.touchPlugin
      }
      this.touchPlugin.logger.debug(`[Dev] Fetching remote README from ${remoteReadmeUrl}`)
      const response = await getNetworkService().request<string>({
        method: 'GET',
        url: remoteReadmeUrl,
        timeoutMs: 2000,
        responseType: 'text',
        retryPolicy: { maxRetries: 0 }
      })
      this.touchPlugin.readme = response.data || ''
      this.touchPlugin.logger.debug(`[Dev] Remote README fetched successfully`)
    } catch {
      this.touchPlugin.logger.debug(`[Dev] README not found or failed to load from dev server`)
      this.touchPlugin.readme = ''
      // README loading failure is not fatal, so we don't add it to issues
    }

    return this.touchPlugin
  }
}

/**
 * Create appropriate plugin loader based on manifest configuration
 * @param pluginName - Plugin directory name
 * @param pluginPath - Absolute path to plugin directory
 * @returns Plugin loader instance
 */
export function createPluginLoader(
  pluginName: string,
  pluginPath: string,
  options?: { indexEntry?: CompiledPluginIndexEntry }
): IPluginLoader {
  if (options?.indexEntry) {
    return new LocalPluginLoader(pluginName, pluginPath, { indexEntry: options.indexEntry })
  }

  const manifestPath = path.resolve(pluginPath, 'manifest.json')

  let localPluginInfo: PluginManifest
  try {
    localPluginInfo = fse.readJSONSync(manifestPath) as PluginManifest
  } catch {
    // Manifest unreadable/invalid JSON — fall back to LocalPluginLoader
    // which has its own error handling in load()
    return new LocalPluginLoader(pluginName, pluginPath)
  }

  const devConfig = localPluginInfo.dev || { enable: false, address: '', source: false }
  const devAddress = typeof devConfig.address === 'string' ? devConfig.address.trim() : ''
  const shouldUseDevSource = devConfig.enable === true && devConfig.source === true && !!devAddress
  if (!shouldUseDevSource) {
    return new LocalPluginLoader(pluginName, pluginPath, { manifest: localPluginInfo })
  }
  try {
    const parsed = new URL(devAddress)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return new LocalPluginLoader(pluginName, pluginPath, { manifest: localPluginInfo })
    }
  } catch {
    return new LocalPluginLoader(pluginName, pluginPath, { manifest: localPluginInfo })
  }

  return new DevPluginLoader(pluginName, pluginPath, { ...devConfig, address: devAddress })
}
