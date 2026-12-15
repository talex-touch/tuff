import type {
  IntelligenceCapabilityRoutingConfig,
  IntelligencePromptBinding,
  IntelligencePromptRecord,
  IntelligenceProviderConfig,
  IntelligenceSDKPersistedConfig
} from '@talex-touch/tuff-intelligence'
import process from 'node:process'
import {
  DEFAULT_CAPABILITIES,
  DEFAULT_GLOBAL_CONFIG,
  DEFAULT_PROVIDERS,
  IntelligenceProviderType,
  NEXUS_AUDIO_TRANSCRIBE_MODEL,
  resolveIntelligencePromptTemplate,
  toRuntimeCapabilityId
} from '@talex-touch/tuff-intelligence'
import { StorageList } from '@talex-touch/utils'
import { getNativeOcrSupport } from '@talex-touch/tuff-native'
import { isSystemTranslationAvailable } from '@talex-touch/tuff-native/translation'
import { getCoreNativeOcrSupport } from '../ocr/linux-tesseract-ocr'
import {
  DASHSCOPE_QWEN_ASR_REALTIME_MODELS,
  getVoiceCapabilityRecommendedModels,
  ON_DEVICE_ASR_CHANNEL_TYPE,
  TUFF_LOCAL_ASR_PROVIDER_ID
} from '@talex-touch/utils/intelligence/voice-asr'
import {
  needsModelBindingMigration,
  normalizeModelBindings
} from '@talex-touch/utils/intelligence/model-binding'
import { getLogger } from '@talex-touch/utils/common/logger'
import { getMainConfig, saveMainConfig, subscribeMainConfig } from '../storage'
import { getAiAuthPort, subscribeAiAuthState } from './ai-ports'
import { tuffIntelligence } from './intelligence-sdk'
import { normalizeProviderForRuntime, TUFF_NEXUS_PROVIDER_ID } from './provider-runtime'
import { fetchProviderModels } from './provider-models'
import {
  ANTIGRAVITY_CLI_ORIGIN,
  ANTIGRAVITY_CLI_PROVIDER_ID,
  CLAUDE_CLI_ORIGIN,
  CLAUDE_CLI_PROVIDER_ID,
  CODEX_CLI_ORIGIN,
  CODEX_CLI_PROVIDER_ID,
  CURSOR_CLI_ORIGIN,
  CURSOR_CLI_PROVIDER_ID,
  GEMINI_CLI_ORIGIN,
  GEMINI_CLI_PROVIDER_ID,
  KIRO_CLI_ORIGIN,
  KIRO_CLI_PROVIDER_ID,
  OMP_CLI_ORIGIN,
  OMP_CLI_PROVIDER_ID,
  OPENCODE_CLI_ORIGIN,
  OPENCODE_CLI_PROVIDER_ID,
  PI_CLI_ORIGIN,
  PI_CLI_PROVIDER_ID,
  getResolvedAntigravityExecutable,
  getResolvedClaudeExecutable,
  getResolvedCodexExecutable,
  getResolvedCursorExecutable,
  getResolvedGeminiExecutable,
  getResolvedKiroExecutable,
  getResolvedOmpExecutable,
  getResolvedOpencodeExecutable,
  getResolvedPiExecutable
} from './providers/pi-cli-runtime'
const intelligenceConfigLog = getLogger('intelligence-config')
import { setImportedModelProviderReconciler } from './ai-imported-config-runtime'

const SUPPORTED_PROVIDER_TYPES = new Set([
  'openai',
  'anthropic',
  'deepseek',
  'siliconflow',
  'local',
  'custom'
])
const INTELLIGENCE_DEFAULT_VERSION = 2
const DEFAULT_PROMPT_VERSION = '1.0.0'

export const INTERNAL_SYSTEM_OCR_PROVIDER_ID = 'local-system-ocr'

const INTERNAL_SYSTEM_OCR_PROVIDER: IntelligenceProviderConfig = {
  id: INTERNAL_SYSTEM_OCR_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'System OCR',
  enabled: true,
  priority: 0,
  models: [{ id: 'system-ocr' }],
  timeout: 30000,
  capabilities: ['vision.ocr'],
  metadata: {
    internal: true,
    engine: 'system-ocr'
  }
}

const INTERNAL_SYSTEM_OCR_CAPABILITY_ID = 'vision.ocr'
const INTERNAL_SYSTEM_OCR_MODEL = 'system-ocr'

/**
 * Fails closed so disabled env flags, unsupported platforms, missing native bindings, or probe
 * errors never expose `local-system-ocr`.
 */
function isNativeOcrAvailable(): boolean {
  if (process.env.TUFF_DISABLE_NATIVE_OCR === '1') {
    return false
  }

  try {
    return Boolean(getCoreNativeOcrSupport({ getNativeSupport: getNativeOcrSupport })?.supported)
  } catch {
    return false
  }
}

const INTERNAL_SYSTEM_TRANSLATION_PROVIDER_ID = 'local-system-translation'
const INTERNAL_SYSTEM_TRANSLATION_PROVIDER: IntelligenceProviderConfig = {
  id: INTERNAL_SYSTEM_TRANSLATION_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'macOS Translation',
  enabled: true,
  priority: 0,
  models: [{ id: 'system-translation' }],
  defaultModel: 'system-translation',
  timeout: 30_000,
  capabilities: ['text.translate'],
  metadata: { internal: true, engine: 'system-translation' }
}

/**
 * The locally installed `pi` CLI, exposed as a provider so a machine with it needs no API key to
 * chat. Injected at runtime rather than persisted, for the same reason as the OCR provider above:
 * availability is a property of the machine, and a stored `enabled: true` would follow a synced
 * config onto a machine where the binary does not exist.
 *
 * Only `text.chat` is declared. `pi` could serve the other text capabilities through the same chat
 * call, but declaring them would silently re-route surfaces like translation onto a local agent that
 * the user never chose for that job.
 */
/** Below every seeded binding (the default set tops out at 5), so `pi` sorts last in routing. */
const PI_CLI_BINDING_PRIORITY = 99

const OMP_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: OMP_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'OMP (local CLI)',
  enabled: true,
  priority: 10,
  models: [],
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: OMP_CLI_ORIGIN
  }
}

const PI_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: PI_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'Pi (local CLI)',
  enabled: true,
  priority: 10,
  models: [],
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: PI_CLI_ORIGIN
  }
}

const CODEX_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: CODEX_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'Codex (local CLI)',
  enabled: false,
  priority: 10,
  models: [],
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: CODEX_CLI_ORIGIN
  }
}

const CLAUDE_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: CLAUDE_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'Claude Code (local CLI)',
  enabled: false,
  priority: 10,
  models: [],
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: CLAUDE_CLI_ORIGIN
  }
}

const ANTIGRAVITY_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: ANTIGRAVITY_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'Antigravity (local CLI)',
  enabled: false,
  priority: 10,
  models: [{ id: 'antigravity-acp' }],
  defaultModel: 'antigravity-acp',
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: ANTIGRAVITY_CLI_ORIGIN
  }
}

const OPENCODE_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: OPENCODE_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'OpenCode (local CLI)',
  enabled: false,
  priority: 10,
  models: [{ id: 'opencode-acp' }],
  defaultModel: 'opencode-acp',
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: OPENCODE_CLI_ORIGIN
  }
}

const GEMINI_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: GEMINI_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'Gemini CLI (local CLI)',
  enabled: false,
  priority: 10,
  models: [{ id: 'gemini-acp' }],
  defaultModel: 'gemini-acp',
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: GEMINI_CLI_ORIGIN
  }
}

const KIRO_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: KIRO_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'Kiro CLI (local CLI)',
  enabled: false,
  priority: 10,
  models: [{ id: 'kiro-acp' }],
  defaultModel: 'kiro-acp',
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: KIRO_CLI_ORIGIN
  }
}

const CURSOR_CLI_PROVIDER: IntelligenceProviderConfig = {
  id: CURSOR_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'Cursor CLI (local CLI)',
  enabled: false,
  priority: 10,
  models: [{ id: 'cursor-acp' }],
  defaultModel: 'cursor-acp',
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: {
    internal: true,
    isLocalCli: true,
    origin: CURSOR_CLI_ORIGIN
  }
}

interface LocalCliProviderCatalogEntry {
  readonly provider: IntelligenceProviderConfig
  readonly getExecutable: () => string | null | undefined
}

const LOCAL_CLI_PROVIDER_CATALOG: readonly LocalCliProviderCatalogEntry[] = Object.freeze([
  { provider: OMP_CLI_PROVIDER, getExecutable: getResolvedOmpExecutable },
  { provider: PI_CLI_PROVIDER, getExecutable: getResolvedPiExecutable },
  { provider: CODEX_CLI_PROVIDER, getExecutable: getResolvedCodexExecutable },
  { provider: CLAUDE_CLI_PROVIDER, getExecutable: getResolvedClaudeExecutable },
  { provider: ANTIGRAVITY_CLI_PROVIDER, getExecutable: getResolvedAntigravityExecutable },
  { provider: OPENCODE_CLI_PROVIDER, getExecutable: getResolvedOpencodeExecutable },
  { provider: GEMINI_CLI_PROVIDER, getExecutable: getResolvedGeminiExecutable },
  { provider: KIRO_CLI_PROVIDER, getExecutable: getResolvedKiroExecutable },
  { provider: CURSOR_CLI_PROVIDER, getExecutable: getResolvedCursorExecutable }
])

/**
 * The bare names the local CLI providers were seeded with before they carried the `(local CLI)`
 * suffix. Seeded providers are persisted and only added when absent, so an install that seeded them
 * earlier would keep the old label forever; these map it forward, matching only that exact old value
 * so a name the user edited is left alone.
 */
const CLI_PROVIDER_NAME_MIGRATIONS: Array<{ id: string; from: string; to: string }> = [
  { id: OMP_CLI_PROVIDER_ID, from: 'OMP', to: OMP_CLI_PROVIDER.name },
  { id: CODEX_CLI_PROVIDER_ID, from: 'Codex', to: CODEX_CLI_PROVIDER.name },
  { id: CLAUDE_CLI_PROVIDER_ID, from: 'Claude Code', to: CLAUDE_CLI_PROVIDER.name }
]

let lastAppliedRuntimeConfigSignature: string | null = null
let teardownConfigUpdateListener: (() => void) | null = null
let teardownAuthStateListener: (() => void) | null = null
let cachedStoredConfig: IntelligenceSDKPersistedConfig | null = null
let cachedRuntimeConfigRef: IntelligenceSDKPersistedConfig | null = null
let cachedRuntimeProbeSignature: string | null = null
let cachedRuntimeAuthToken: string | null = null
let batchReadDepth = 0
let batchStoredConfig: IntelligenceSDKPersistedConfig | null = null

export function invalidateIntelligenceConfigCache(): void {
  cachedStoredConfig = null
  cachedRuntimeConfigRef = null
  cachedRuntimeProbeSignature = null
  cachedRuntimeAuthToken = null
  batchStoredConfig = null
}

function persistStoredConfig(config: IntelligenceSDKPersistedConfig): void {
  saveMainConfig(StorageList.IntelligenceConfig, config)
  cachedRuntimeConfigRef = null
  cachedRuntimeProbeSignature = null
  cachedRuntimeAuthToken = null
  if (typeof teardownConfigUpdateListener === 'function') {
    cachedStoredConfig = config
  }
  if (batchReadDepth > 0) {
    batchStoredConfig = config
  }
}

/**
 * Shares a single storage snapshot across synchronous nested reads (for example
 * `getProviderModelOptions` calling `ensureIntelligenceConfigLoaded`,
 * `getCapabilityOptions`, and `getEffectiveCapabilityRoutingConfig`) so one IPC
 * request never multiplies `aisdk-config` storage reads.
 */
export function withIntelligenceConfigReadBatch<T>(fn: () => T): T {
  batchReadDepth += 1
  try {
    return fn()
  } finally {
    batchReadDepth -= 1
    if (batchReadDepth === 0) {
      batchStoredConfig = null
    }
  }
}

/**
 * Signed-in value this module last acted on, or `null` before the first observation.
 *
 * Auth notifications also fire for token refreshes and profile updates that leave `isSignedIn`
 * unchanged, so Nexus enablement keys off transitions only: a refresh must never reopen a provider
 * the user just turned off mid-session.
 *
 * Committed only after the reconciliation write landed, so a storage failure leaves it unset and
 * the next notification retries the transition instead of being treated as already applied.
 */
let lastAppliedAuthSignedIn: boolean | null = null

/**
 * Key under the Nexus provider's `metadata` recording that the user switched the route off.
 *
 * The provider's `enabled` flag cannot tell a click on the channels page apart from this module's
 * auth-managed writes: both persist the same boolean, and sign-out writes `false` on its own. The
 * override is stored beside the flag so a restart or a re-login cannot reopen a route the user
 * closed, while a route that was only auth-managed still comes back on the next sign-in.
 */
const NEXUS_ROUTE_USER_DISABLED_KEY = 'nexusRouteUserDisabled'

/**
 * The persisted Nexus `enabled` value this module last knew about: the value it wrote itself, the
 * value it read on the last load, or `null` before the config was read. A move away from it is the
 * user's own decision, because nothing else writes this flag.
 */
let observedNexusEnabled: boolean | null = null

function findNexusProvider(
  config: IntelligenceSDKPersistedConfig
): IntelligenceProviderConfig | undefined {
  return (config.providers ?? []).find((provider) => provider.id === TUFF_NEXUS_PROVIDER_ID)
}

function isNexusRouteDisabledByUser(config: IntelligenceSDKPersistedConfig): boolean {
  return findNexusProvider(config)?.metadata?.[NEXUS_ROUTE_USER_DISABLED_KEY] === true
}

/** Records (or clears) the user's override, returning whether the persisted metadata changed. */
function setNexusRouteDisabledByUser(
  config: IntelligenceSDKPersistedConfig,
  disabled: boolean
): boolean {
  const provider = findNexusProvider(config)
  if (!provider) return false

  const metadata = { ...(provider.metadata ?? {}) }
  if (disabled) {
    if (metadata[NEXUS_ROUTE_USER_DISABLED_KEY] === true) return false
    metadata[NEXUS_ROUTE_USER_DISABLED_KEY] = true
  } else {
    if (!(NEXUS_ROUTE_USER_DISABLED_KEY in metadata)) return false
    delete metadata[NEXUS_ROUTE_USER_DISABLED_KEY]
  }

  provider.metadata = metadata
  return true
}

/**
 * Records the user's decision when the persisted flag moved without this module writing it.
 *
 * Called from the config listener before the reload refreshes `observedNexusEnabled`, so the
 * comparison still sees the value from before the change.
 */
function applyNexusRouteUserPreference(): boolean {
  const stored = getLatestConfig()
  if (!stored) return false

  const provider = findNexusProvider(stored)
  if (!provider) return false

  const enabled = provider.enabled === true
  const previous = observedNexusEnabled
  observedNexusEnabled = enabled
  if (previous === null || previous === enabled) return false

  if (!setNexusRouteDisabledByUser(stored, !enabled)) return false
  persistStoredConfig(stored)
  intelligenceConfigLog.info('Nexus route preference recorded', { enabled })
  return true
}

/**
 * The on-device ASR channel this module seeds.
 *
 * Downloading a model only writes weights to disk; routing is decided by capability bindings. A
 * machine holding three models and no `audio.asr` binding reports `VOICE_ASR_NOT_CONFIGURED` — the
 * weights it paid for are never consulted. Seeding the channel and its binding is what turns an
 * install into something dictation can run.
 *
 * The channel is program-owned: it is reconciled from the model store alone and never appears on the
 * channels page, so none of the writes below wait on a user preference about it.
 */
const LOCAL_ASR_PROVIDER_ID = TUFF_LOCAL_ASR_PROVIDER_ID

/**
 * An earlier version let the user switch this channel off and remembered the click under this key.
 * Nothing writes it now, and the row that could have cleared it is gone, so the route follows the
 * model store again and the stale key is dropped on the next write rather than read.
 */
const LOCAL_ASR_LEGACY_USER_DISABLED_KEY = 'localAsrRouteUserDisabled'

function findLocalAsrProvider(
  config: IntelligenceSDKPersistedConfig
): IntelligenceProviderConfig | undefined {
  return (config.providers ?? []).find((provider) => provider.id === LOCAL_ASR_PROVIDER_ID)
}

/** The `audio.asr` entry for the on-device channel. */
function findLocalAsrBinding(config: IntelligenceSDKPersistedConfig) {
  const bindings = config.capabilities?.['audio.asr']?.providers
  return Array.isArray(bindings)
    ? bindings.find((binding) => binding.providerId === LOCAL_ASR_PROVIDER_ID)
    : undefined
}

/**
 * Makes `audio.asr` follow the on-device model store.
 *
 * Called once per launch with what the store holds, and again whenever an install or a removal
 * changes it. Weights on disk decide the route: a bundle nobody is bound to is hundreds of megabytes
 * dictation never consults, and a binding that outlives its model reports the route ready and then
 * fails the decode.
 *
 * The model store is the whole input. Nothing else is consulted: the channel is seeded, enabled, and
 * released by this function alone, and other channels keep their own bindings, their own priorities,
 * and never see this one.
 */
export function ensureLocalAsrRoute(installedModelIds: string[]): void {
  const installed = installedModelIds.filter((id) => typeof id === 'string' && id.length > 0)

  try {
    ensureIntelligenceConfigLoaded()
  } catch (error) {
    intelligenceConfigLog.warn('On-device ASR route adoption skipped', { error })
    return
  }

  const stored = getLatestConfig()
  const capability = stored?.capabilities?.['audio.asr']
  if (!stored || !Array.isArray(capability?.providers)) return

  const provider = findLocalAsrProvider(stored)
  const bindings = capability.providers
  const binding = findLocalAsrBinding(stored)

  if (installed.length === 0) {
    if (!binding) return
    // A binding that outlives its model is wrong however it got there: leaving it would point
    // `audio.asr` at weights that are gone and fail the decode instead of reporting the route
    // unconfigured. The provider record is left alone, so the channel is still there for the next
    // install.
    capability.providers = bindings.filter(
      (candidate) => candidate.providerId !== LOCAL_ASR_PROVIDER_ID
    )
    persistStoredConfig(stored)
    intelligenceConfigLog.info('Released the on-device ASR route: no model is installed')
    return
  }

  /*
   * A model that is already bound stays bound while it is still on disk. Re-picking on every launch
   * would move dictation off the model that was chosen for this machine, and the tie-break only has
   * to be stable: with several models installed there is no server-side recommendation to consult
   * offline.
   */
  const boundModel = binding?.models?.find((model) => installed.includes(model))
  const modelId = boundModel ?? [...installed].sort()[0]!

  // The marker an older version wrote to remember a user switching this channel off. The control
  // that could have cleared it no longer exists, so it is dropped here instead of being honoured.
  const { [LOCAL_ASR_LEGACY_USER_DISABLED_KEY]: _legacyUserDisabled, ...providerMetadata } =
    provider?.metadata ?? {}

  const nextProvider: IntelligenceProviderConfig = {
    ...(provider ?? {}),
    id: LOCAL_ASR_PROVIDER_ID,
    type: IntelligenceProviderType.CUSTOM,
    name: provider?.name ?? 'Local Speech',
    enabled: true,
    capabilities: ['audio.asr'],
    // The installed model keeps whatever binding the user gave it; a new one starts bare.
    models: [provider?.models?.find((candidate) => candidate.id === modelId) ?? { id: modelId }],
    defaultModel: modelId,
    metadata: {
      ...providerMetadata,
      channelType: ON_DEVICE_ASR_CHANNEL_TYPE,
      voiceAsr: { protocol: 'local-offline' }
    }
  }
  const nextBinding = {
    ...(binding ?? {}),
    providerId: LOCAL_ASR_PROVIDER_ID,
    models: [modelId],
    priority: binding?.priority ?? 1,
    enabled: true
  }
  const unchanged =
    Boolean(provider && binding) &&
    safeJsonStringify({ provider, binding }) ===
      safeJsonStringify({ provider: nextProvider, binding: nextBinding })

  if (unchanged) return

  stored.providers = provider
    ? stored.providers.map((candidate) =>
        candidate.id === LOCAL_ASR_PROVIDER_ID ? nextProvider : candidate
      )
    : [...stored.providers, nextProvider]
  capability.providers = binding
    ? bindings.map((candidate) =>
        candidate.providerId === LOCAL_ASR_PROVIDER_ID ? nextBinding : candidate
      )
    : [...bindings, nextBinding]
  persistStoredConfig(stored)
  intelligenceConfigLog.info('Bound the installed on-device model to audio.asr', { modelId })
}

/**
 * The signed cloud route this module seeds, and the marker that remembers the user closing it.
 *
 * Activating a voice pack delivers a signed descriptor and a place to send audio; it does not bind a
 * channel. A machine that has synced the pack and signed in therefore holds a usable route that no
 * capability points at, and the cloud option in the recognition source has nothing to select — the
 * pack is installed and unusable at the same time. Binding it is what makes "cloud" mean anything.
 */
const NEXUS_ASR_PROVIDER_ID = TUFF_NEXUS_PROVIDER_ID
const NEXUS_ASR_USER_DISABLED_KEY = 'nexusAsrRouteUserDisabled'

/** The route's usable state as this module last left or found it; see the on-device twin above. */
let observedNexusAsrEnabled: boolean | null = null

function findNexusAsrProvider(
  config: IntelligenceSDKPersistedConfig
): IntelligenceProviderConfig | undefined {
  return (config.providers ?? []).find((provider) => provider.id === NEXUS_ASR_PROVIDER_ID)
}

/** The `audio.asr` entry for the signed route; its absence is itself a user decision. */
function findNexusAsrBinding(config: IntelligenceSDKPersistedConfig) {
  const bindings = config.capabilities?.['audio.asr']?.providers
  return Array.isArray(bindings)
    ? bindings.find((binding) => binding.providerId === NEXUS_ASR_PROVIDER_ID)
    : undefined
}

function isNexusAsrRouteUsable(config: IntelligenceSDKPersistedConfig): boolean {
  const binding = findNexusAsrBinding(config)
  return Boolean(binding) && binding?.enabled !== false
}

/** Records the user switching the signed route off, so no later sync switches it back on. */
function applyNexusAsrRouteUserPreference(): boolean {
  const stored = getLatestConfig()
  if (!stored) return false

  const usable = isNexusAsrRouteUsable(stored)
  const previous = observedNexusAsrEnabled
  observedNexusAsrEnabled = usable
  if (previous !== true || usable) return false

  const provider = findNexusAsrProvider(stored)
  if (!provider) return false
  const metadata = { ...(provider.metadata ?? {}) }
  if (metadata[NEXUS_ASR_USER_DISABLED_KEY] === true) return false
  metadata[NEXUS_ASR_USER_DISABLED_KEY] = true
  provider.metadata = metadata
  persistStoredConfig(stored)
  intelligenceConfigLog.info('Signed cloud ASR route closed by the user')
  return true
}

/**
 * Binds the active signed voice pack to `audio.asr` as a route the cloud source can select.
 *
 * `packModelIds` are the models the signed descriptor actually offers; the caller reads them from
 * the verified catalog, because a binding naming a model the pack does not carry resolves to
 * `VOICE_ASR_PACK_UNSUPPORTED` rather than to a route. It stays out of the way of everything it does
 * not own: no pack, no signed-in account, no channel, a channel switched off, a route the user
 * closed. Priority keeps the on-device channel ahead of it, so `hybrid` still resolves locally.
 */
export function ensureNexusAsrRoute(packModelIds: string[]): void {
  const models = [...new Set(packModelIds.filter((id) => typeof id === 'string' && id.length > 0))]
  if (models.length === 0) return
  if (getAiAuthPort().getSanitizedAuthSessionState().isSignedIn !== true) return

  try {
    ensureIntelligenceConfigLoaded()
  } catch (error) {
    intelligenceConfigLog.warn('Signed cloud ASR route adoption skipped', { error })
    return
  }

  const stored = getLatestConfig()
  const capability = stored?.capabilities?.['audio.asr']
  if (!stored || !Array.isArray(capability?.providers)) return

  const provider = findNexusAsrProvider(stored)
  if (!provider || provider.enabled === false) return
  if (provider.metadata?.[NEXUS_ASR_USER_DISABLED_KEY] === true) return

  const bindings = capability.providers
  const binding = findNexusAsrBinding(stored)
  // A model the pack still offers stays bound: re-picking per sync would move dictation off a model
  // the user chose whenever the descriptor is re-ordered.
  const boundModel = binding?.models?.find((model) => models.includes(model))
  const modelId = boundModel ?? models[0]!
  const nextBinding = {
    ...(binding ?? {}),
    providerId: NEXUS_ASR_PROVIDER_ID,
    models: [modelId],
    priority: binding?.priority ?? 2,
    enabled: true
  }

  // Set before the write, exactly as the on-device path does: the listener compares against it.
  observedNexusAsrEnabled = true
  if (binding && safeJsonStringify(binding) === safeJsonStringify(nextBinding)) return

  capability.providers = binding
    ? bindings.map((candidate) =>
        candidate.providerId === NEXUS_ASR_PROVIDER_ID ? nextBinding : candidate
      )
    : [...bindings, nextBinding]
  persistStoredConfig(stored)
  intelligenceConfigLog.info('Bound the signed cloud voice route to audio.asr', { modelId })
}

function normalizeStrategyId(value?: string) {
  if (!value) return undefined
  if (value === 'priority') return 'rule-based-default'
  if (value === 'adaptive') return 'adaptive-default'
  return value
}

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return '[unserializable]'
  }
}

function buildCapabilityPromptId(capabilityId: string): string {
  return `capability.${capabilityId}.default`
}

function normalizePromptBindingCapability(
  capabilityId: string,
  binding: IntelligencePromptBinding
): IntelligencePromptBinding {
  const { capabilityId: _ignored, ...rest } = binding
  return {
    capabilityId,
    ...rest
  }
}

function upsertPromptBinding(
  list: IntelligencePromptBinding[],
  binding: IntelligencePromptBinding
): boolean {
  const idx = list.findIndex(
    (item) =>
      item.capabilityId === binding.capabilityId &&
      (item.providerId ?? null) === (binding.providerId ?? null)
  )
  if (idx >= 0) {
    const current = list[idx]!
    const next = {
      ...current,
      ...binding
    }
    if (JSON.stringify(current) !== JSON.stringify(next)) {
      list[idx] = next
      return true
    }
    return false
  }
  list.push(binding)
  return true
}

function upsertPromptRecord(
  list: IntelligencePromptRecord[],
  record: IntelligencePromptRecord
): boolean {
  const idx = list.findIndex(
    (item) =>
      item.id === record.id &&
      item.version === record.version &&
      (item.providerId ?? null) === (record.providerId ?? null)
  )
  if (idx >= 0) {
    const current = list[idx]!
    const preservedUpdatedAt = Number.isFinite(current.updatedAt)
      ? current.updatedAt
      : record.updatedAt
    const comparableNext = {
      ...current,
      ...record,
      updatedAt: preservedUpdatedAt
    }
    if (JSON.stringify(current) === JSON.stringify(comparableNext)) {
      return false
    }
    list[idx] = {
      ...comparableNext,
      updatedAt: record.updatedAt
    }
    return true
  }
  list.push(record)
  return true
}

function syncPromptSchema(config: IntelligenceSDKPersistedConfig): boolean {
  let changed = false
  const capabilities = config.capabilities ?? {}
  const promptRegistry = Array.isArray(config.promptRegistry) ? [...config.promptRegistry] : []
  const promptBindings = Array.isArray(config.promptBindings) ? [...config.promptBindings] : []
  const nowTs = Date.now()

  for (const [capabilityId, capabilityConfig] of Object.entries(capabilities)) {
    const promptTemplate =
      typeof capabilityConfig.promptTemplate === 'string'
        ? capabilityConfig.promptTemplate.trim()
        : ''

    const candidateBinding = capabilityConfig.promptBinding
      ? normalizePromptBindingCapability(capabilityId, capabilityConfig.promptBinding)
      : promptBindings.find((item) => item.capabilityId === capabilityId)

    // Every binding written below is its own copy. One object in both `promptBindings` and
    // `capability.promptBinding` is what the channel serializer used to send as
    // `"[Circular ~…]"` in its second position, and the renderer saved that string back.
    if (!promptTemplate) {
      if (candidateBinding && !capabilityConfig.promptBinding) {
        capabilityConfig.promptBinding = cloneValue(candidateBinding)
        changed = true
      }
      continue
    }

    const binding: IntelligencePromptBinding = candidateBinding ?? {
      capabilityId,
      promptId: buildCapabilityPromptId(capabilityId),
      promptVersion: DEFAULT_PROMPT_VERSION,
      channel: 'stable'
    }

    if (!binding.promptVersion) {
      binding.promptVersion = DEFAULT_PROMPT_VERSION
      changed = true
    }

    if (upsertPromptBinding(promptBindings, cloneValue(binding))) {
      changed = true
    }

    if (!capabilityConfig.promptBinding) {
      capabilityConfig.promptBinding = cloneValue(binding)
      changed = true
    }

    const record: IntelligencePromptRecord = {
      id: binding.promptId,
      version: binding.promptVersion || DEFAULT_PROMPT_VERSION,
      name: `${capabilityId} prompt`,
      template: promptTemplate,
      scope: 'capability',
      status: 'active',
      capabilityId,
      providerId: binding.providerId,
      channel: binding.channel ?? 'stable',
      updatedAt: nowTs
    }
    if (upsertPromptRecord(promptRegistry, record)) {
      changed = true
    }
  }

  if (!Array.isArray(config.promptRegistry)) {
    changed = true
  }
  if (!Array.isArray(config.promptBindings)) {
    changed = true
  }

  config.promptRegistry = promptRegistry
  config.promptBindings = promptBindings
  return changed
}

/** What the channel serializer used to send in place of an object it had already sent once. */
function isCircularPlaceholder(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('[Circular ~') && value.endsWith(']')
}

type DroppedPlaceholder = { at: string; placeholder: string }

function withoutCircularPlaceholders<T>(list: T[], at: string, dropped: DroppedPlaceholder[]): T[] {
  const kept = list.filter((entry, index) => {
    if (!isCircularPlaceholder(entry)) return true
    dropped.push({ at: `${at}[${index}]`, placeholder: entry })
    return false
  })
  return kept.length === list.length ? list : kept
}

/**
 * Drops `"[Circular ~…]"` strings from the places that hold objects.
 *
 * The channel serializer used to send every second reference to one object as such a string, and
 * the renderer saved the config back with it in place: `promptBindings` carried
 * `"[Circular ~root.data.data.capabilities.text.chat.promptBinding]"` because `syncPromptSchema`
 * had put one binding object in two places. The string only stood for an object that is still
 * present where it was first referenced, so nothing is lost; `syncPromptSchema` re-adds a binding
 * that survived only as a placeholder.
 */
function dropCircularPlaceholders(config: IntelligenceSDKPersistedConfig): boolean {
  const dropped: DroppedPlaceholder[] = []

  config.providers = withoutCircularPlaceholders(config.providers, 'providers', dropped)
  if (Array.isArray(config.promptRegistry)) {
    config.promptRegistry = withoutCircularPlaceholders(
      config.promptRegistry,
      'promptRegistry',
      dropped
    )
  }
  if (Array.isArray(config.promptBindings)) {
    config.promptBindings = withoutCircularPlaceholders(
      config.promptBindings,
      'promptBindings',
      dropped
    )
  }
  for (const [capabilityId, capability] of Object.entries(config.capabilities ?? {})) {
    if (!capability || typeof capability !== 'object') continue
    if (Array.isArray(capability.providers)) {
      capability.providers = withoutCircularPlaceholders(
        capability.providers,
        `capabilities.${capabilityId}.providers`,
        dropped
      )
    }
    if (isCircularPlaceholder(capability.promptBinding)) {
      dropped.push({
        at: `capabilities.${capabilityId}.promptBinding`,
        placeholder: capability.promptBinding
      })
      delete capability.promptBinding
    }
  }

  if (dropped.length === 0) return false

  intelligenceConfigLog.warn('Dropped serializer placeholders from the intelligence config', {
    dropped
  })
  return true
}

/** Dot-separated lowercase identifier segments, the shape every capability id has. */
const IDENTIFIER_ONLY_PROMPT = /^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+$/

/**
 * The identifier a prompt consists of, or `null` when it is a real prompt. An identifier is a known
 * capability id, or anything shaped like one with no whitespace: nobody writes `text.translate` as a
 * system prompt.
 */
function identifierOnlyPrompt(value: unknown, capabilityIds: ReadonlySet<string>): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return capabilityIds.has(trimmed) || IDENTIFIER_ONLY_PROMPT.test(trimmed) ? trimmed : null
}

/**
 * Undoes capability prompts that were overwritten with a capability id.
 *
 * On 2026-09-15 a stale settings page (KeepAlive-cached across an HMR change of the prompt editor's
 * emit signature) wrote `text.translate` into `text.chat`'s prompt and `text.chat` into
 * `text.translate`'s, and the model then received the literal id as its system prompt — chat turned
 * into a translator. Such a capability gets its default prompt back, or none when it has no default.
 *
 * The registry is repaired too: a record takes precedence over `promptTemplate` when a binding
 * resolves, and `syncPromptSchema` never touches the record of a capability left without a prompt,
 * so a bad record would keep answering for `text.chat` on its own. Bad records are dropped;
 * `syncPromptSchema` recreates those of capabilities that still have a prompt.
 *
 * Only this shape of damage is touched: anything with whitespace, or any character an id cannot
 * contain, is a prompt someone wrote and is left alone.
 */
function repairIdentifierOnlyPrompts(config: IntelligenceSDKPersistedConfig): boolean {
  const capabilities = config.capabilities ?? {}
  const capabilityIds = new Set([
    ...Object.keys(DEFAULT_CAPABILITIES),
    ...Object.keys(capabilities)
  ])

  const repairedCapabilities: Array<{
    capabilityId: string
    prompt: string
    restored: 'default' | 'cleared'
  }> = []
  for (const [capabilityId, capability] of Object.entries(capabilities)) {
    const prompt = identifierOnlyPrompt(capability?.promptTemplate, capabilityIds)
    if (!prompt) continue

    const defaultTemplate = DEFAULT_CAPABILITIES[capabilityId]?.promptTemplate
    if (defaultTemplate) {
      capability.promptTemplate = defaultTemplate
    } else {
      delete capability.promptTemplate
    }
    repairedCapabilities.push({
      capabilityId,
      prompt,
      restored: defaultTemplate ? 'default' : 'cleared'
    })
  }

  const keptRecords: IntelligencePromptRecord[] = []
  const droppedRecords: Array<{ promptId: string; template: string }> = []
  for (const record of Array.isArray(config.promptRegistry) ? config.promptRegistry : []) {
    const template = identifierOnlyPrompt(record?.template, capabilityIds)
    if (template) {
      droppedRecords.push({ promptId: record.id, template })
    } else {
      keptRecords.push(record)
    }
  }
  if (droppedRecords.length > 0) {
    config.promptRegistry = keptRecords
  }

  if (repairedCapabilities.length === 0 && droppedRecords.length === 0) return false

  intelligenceConfigLog.warn('Repaired capability prompts that had been overwritten with an id', {
    capabilities: repairedCapabilities,
    droppedPromptRecords: droppedRecords
  })
  return true
}

function resolveCapabilityPromptTemplate(
  config: IntelligenceSDKPersistedConfig | undefined,
  capabilityId: string
): string | undefined {
  const normalizedCapabilityId = toRuntimeCapabilityId(capabilityId)
  if (!config || !normalizedCapabilityId) {
    return undefined
  }

  return resolveIntelligencePromptTemplate({
    capabilityId: normalizedCapabilityId,
    capability: config.capabilities?.[normalizedCapabilityId],
    promptRegistry: config.promptRegistry,
    promptBindings: config.promptBindings
  })
}

function createDefaultPersistedConfig(): IntelligenceSDKPersistedConfig {
  const config: IntelligenceSDKPersistedConfig = {
    providers: cloneValue(DEFAULT_PROVIDERS),
    globalConfig: {
      defaultStrategy: DEFAULT_GLOBAL_CONFIG.defaultStrategy,
      enableAudit: DEFAULT_GLOBAL_CONFIG.enableAudit,
      enableCache: DEFAULT_GLOBAL_CONFIG.enableCache,
      enableQuota: DEFAULT_GLOBAL_CONFIG.enableQuota ?? true,
      cacheExpiration: DEFAULT_GLOBAL_CONFIG.cacheExpiration
    },
    capabilities: cloneValue(DEFAULT_CAPABILITIES),
    promptRegistry: [],
    promptBindings: [],
    version: INTELLIGENCE_DEFAULT_VERSION
  }
  syncPromptSchema(config)
  return config
}

function patchStoredConfigDefaults(config: IntelligenceSDKPersistedConfig): boolean {
  let changed = false

  if (!Array.isArray(config.providers)) {
    config.providers = []
    changed = true
  }

  if (!config.globalConfig || typeof config.globalConfig !== 'object') {
    config.globalConfig = {
      defaultStrategy: DEFAULT_GLOBAL_CONFIG.defaultStrategy,
      enableAudit: DEFAULT_GLOBAL_CONFIG.enableAudit,
      enableCache: DEFAULT_GLOBAL_CONFIG.enableCache,
      enableQuota: DEFAULT_GLOBAL_CONFIG.enableQuota ?? true,
      cacheExpiration: DEFAULT_GLOBAL_CONFIG.cacheExpiration
    }
    changed = true
  }

  if (config.globalConfig.enableQuota === undefined) {
    config.globalConfig.enableQuota = DEFAULT_GLOBAL_CONFIG.enableQuota ?? true
    changed = true
  }

  if (!config.capabilities || typeof config.capabilities !== 'object') {
    config.capabilities = {}
    changed = true
  }

  if (!Number.isFinite(config.version)) {
    config.version = INTELLIGENCE_DEFAULT_VERSION
    changed = true
  }

  // Before anything below walks these arrays expecting objects.
  if (dropCircularPlaceholders(config)) {
    changed = true
  }

  // One-time, lossless: a legacy `models: string[]` becomes bare bindings (id only, every other
  // field unknown) in the same order; ids, defaultModel, authRef and metadata are untouched.
  for (const provider of config.providers) {
    if (needsModelBindingMigration(provider.models)) {
      provider.models = normalizeModelBindings(provider.models)
      changed = true
    }
  }

  const nexusDefault = DEFAULT_PROVIDERS.find((provider) => provider.id === TUFF_NEXUS_PROVIDER_ID)
  if (
    nexusDefault &&
    !config.providers.some((provider) => provider.id === TUFF_NEXUS_PROVIDER_ID)
  ) {
    config.providers.unshift(cloneValue(nexusDefault))
    changed = true
  }

  const nexusProvider = config.providers.find((provider) => provider.id === TUFF_NEXUS_PROVIDER_ID)
  if (nexusProvider) {
    const defaultCapabilities = nexusDefault?.capabilities ?? []
    const capabilities = new Set([...(nexusProvider.capabilities ?? []), ...defaultCapabilities])
    capabilities.delete('audio.tts')
    if (!capabilities.has('image.translate.e2e')) {
      capabilities.add('image.translate.e2e')
    }
    if (JSON.stringify(nexusProvider.capabilities ?? []) !== JSON.stringify([...capabilities])) {
      nexusProvider.capabilities = [...capabilities]
      changed = true
    }
  }

  // Settings and requests share the persisted channel authority. Runtime-only
  // disabled channels cannot be selected or explicitly enabled by a new install.
  for (const entry of LOCAL_CLI_PROVIDER_CATALOG) {
    if (
      entry.getExecutable() &&
      !config.providers.some((candidate) => candidate.id === entry.provider.id)
    ) {
      config.providers.push(cloneValue(entry.provider))
      changed = true
    }
  }

  for (const migration of CLI_PROVIDER_NAME_MIGRATIONS) {
    const provider = config.providers.find((candidate) => candidate.id === migration.id)
    if (provider && provider.name === migration.from) {
      provider.name = migration.to
      changed = true
    }
  }

  for (const [capabilityId, defaultCapability] of Object.entries(DEFAULT_CAPABILITIES)) {
    if (!config.capabilities[capabilityId]) {
      config.capabilities[capabilityId] = cloneValue(defaultCapability)
      changed = true
    }
  }
  for (const capabilityId of ['audio.asr', 'audio.stt']) {
    const capability = config.capabilities[capabilityId]
    if (!Array.isArray(capability?.providers)) continue

    for (const binding of capability.providers) {
      if (binding.enabled === false) continue
      const provider = config.providers.find((candidate) => candidate.id === binding.providerId)
      if (!provider) continue
      const currentVoiceProtocol =
        provider.metadata?.voiceAsr &&
        typeof provider.metadata.voiceAsr === 'object' &&
        !Array.isArray(provider.metadata.voiceAsr)
          ? (provider.metadata.voiceAsr as Record<string, unknown>).protocol
          : undefined
      const hasQwenRealtimeModel = (binding.models ?? []).some((model) =>
        DASHSCOPE_QWEN_ASR_REALTIME_MODELS.includes(
          model as (typeof DASHSCOPE_QWEN_ASR_REALTIME_MODELS)[number]
        )
      )
      if (hasQwenRealtimeModel && currentVoiceProtocol !== 'dashscope-qwen-asr-realtime') {
        provider.metadata = {
          ...(provider.metadata ?? {}),
          voiceAsr: { protocol: 'dashscope-qwen-asr-realtime' }
        }
        changed = true
      }
      const recommendations = getVoiceCapabilityRecommendedModels(capabilityId, {
        ...(provider.metadata ?? {}),
        baseUrl: provider.baseUrl
      })
      if (!recommendations.length) continue

      const supportedModels = (binding.models ?? []).filter((model) =>
        recommendations.includes(model)
      )
      const nextModels = supportedModels.length > 0 ? supportedModels : [recommendations[0]]
      if (
        nextModels.length === (binding.models ?? []).length &&
        nextModels.every((model, index) => model === binding.models?.[index])
      ) {
        continue
      }
      binding.models = nextModels
      changed = true
    }
  }

  const ttsCapability = config.capabilities['audio.tts']
  if (Array.isArray(ttsCapability?.providers)) {
    const providers = ttsCapability.providers.filter(
      (binding) => binding.providerId !== TUFF_NEXUS_PROVIDER_ID
    )
    if (providers.length !== ttsCapability.providers.length) {
      ttsCapability.providers = providers
      changed = true
    }
  }

  if (nexusProvider?.enabled !== true) {
    for (const capability of Object.values(config.capabilities)) {
      if (!Array.isArray(capability.providers)) {
        continue
      }

      for (const binding of capability.providers) {
        if (binding.providerId === TUFF_NEXUS_PROVIDER_ID && binding.enabled !== false) {
          binding.enabled = false
          changed = true
        }
      }
    }
  }

  const textChatCapability = config.capabilities['text.chat']
  if (
    Array.isArray(textChatCapability?.providers) &&
    !textChatCapability.providers.some((binding) => binding.providerId === TUFF_NEXUS_PROVIDER_ID)
  ) {
    textChatCapability.providers.unshift({
      providerId: TUFF_NEXUS_PROVIDER_ID,
      priority: 1,
      enabled: false
    })
    changed = true
  }

  const sttCapability = config.capabilities['audio.stt']
  if (sttCapability && !Array.isArray(sttCapability.providers)) {
    sttCapability.providers = []
    changed = true
  }
  if (Array.isArray(sttCapability?.providers)) {
    const nexusBinding = sttCapability.providers.find(
      (binding) => binding.providerId === TUFF_NEXUS_PROVIDER_ID
    )
    if (!nexusBinding) {
      sttCapability.providers.push({
        providerId: TUFF_NEXUS_PROVIDER_ID,
        models: [NEXUS_AUDIO_TRANSCRIBE_MODEL],
        priority: 3,
        enabled: false
      })
      changed = true
    } else if (
      !Array.isArray(nexusBinding.models) ||
      nexusBinding.models.length !== 1 ||
      nexusBinding.models[0] !== NEXUS_AUDIO_TRANSCRIBE_MODEL
    ) {
      nexusBinding.models = [NEXUS_AUDIO_TRANSCRIBE_MODEL]
      changed = true
    }
  }

  if (isNativeOcrAvailable()) {
    if (!config.capabilities[INTERNAL_SYSTEM_OCR_CAPABILITY_ID]) {
      config.capabilities[INTERNAL_SYSTEM_OCR_CAPABILITY_ID] = cloneValue(
        DEFAULT_CAPABILITIES[INTERNAL_SYSTEM_OCR_CAPABILITY_ID]
      )
      changed = true
    }

    const visionOcrCapability = config.capabilities[INTERNAL_SYSTEM_OCR_CAPABILITY_ID]
    if (visionOcrCapability) {
      if (!Array.isArray(visionOcrCapability.providers)) {
        visionOcrCapability.providers = []
        changed = true
      }

      if (
        !visionOcrCapability.providers.some(
          (binding) => binding.providerId === INTERNAL_SYSTEM_OCR_PROVIDER_ID
        )
      ) {
        visionOcrCapability.providers.unshift({
          providerId: INTERNAL_SYSTEM_OCR_PROVIDER_ID,
          priority: 0,
          enabled: true,
          models: [INTERNAL_SYSTEM_OCR_MODEL]
        })
        changed = true
      }
    }
  }

  // Before the prompt sync: it rebuilds the registry from the repaired prompts.
  if (repairIdentifierOnlyPrompts(config)) {
    changed = true
  }

  if (syncPromptSchema(config)) {
    changed = true
  }

  return changed
}

/**
 * 读取最新配置：已注册 `subscribeMainConfig` 监听时复用内存快照，在配置变更或强制刷新时立即失效，
 * 避免热路径在 10 秒内重复触发几十次 storage 读告警。
 */
function getLatestConfig(bypassCache = false): IntelligenceSDKPersistedConfig | undefined {
  const canUseListenerCache = !bypassCache && typeof teardownConfigUpdateListener === 'function'
  if (canUseListenerCache && cachedStoredConfig) {
    return cachedStoredConfig
  }
  if (!bypassCache && batchReadDepth > 0 && batchStoredConfig) {
    return batchStoredConfig
  }

  const stored = getMainConfig(StorageList.IntelligenceConfig) as
    | IntelligenceSDKPersistedConfig
    | undefined
  if (!stored || Object.keys(stored).length === 0) {
    const seeded = createDefaultPersistedConfig()
    persistStoredConfig(seeded)
    return seeded
  }
  if (typeof teardownConfigUpdateListener === 'function') {
    cachedStoredConfig = stored
  }
  if (batchReadDepth > 0) {
    batchStoredConfig = stored
  }
  return stored
}

/**
 * Adds the `pi` binding to `text.chat` routing, returning a copy so the stored config is never
 * mutated by a runtime-only decision.
 *
 * Injecting the provider is not enough on its own: once a capability has any enabled binding,
 * `allowedProviderIds` is narrowed to exactly those provider ids, and an unbound provider is
 * filtered out before the credential check ever runs.
 *
 * The priority is deliberately the lowest of any binding, so `pi` only ever answers when every
 * provider the user configured themselves is unusable — it is a floor, not a preference.
 */
function withCliChatBindings(
  capabilities: Record<string, IntelligenceCapabilityRoutingConfig>,
  availableProviderIds: string[]
): Record<string, IntelligenceCapabilityRoutingConfig> {
  if (availableProviderIds.length === 0) return capabilities

  const chatRouting = capabilities['text.chat']
  const bindings = chatRouting?.providers ?? []
  const existingIds = new Set(bindings.map((binding) => binding.providerId))
  const newBindings = availableProviderIds
    .filter((id) => !existingIds.has(id))
    .map((id) => ({
      providerId: id,
      priority: id === PI_CLI_PROVIDER_ID ? PI_CLI_BINDING_PRIORITY : PI_CLI_BINDING_PRIORITY + 1,
      enabled: true
    }))

  if (newBindings.length === 0) {
    return capabilities
  }

  return {
    ...capabilities,
    'text.chat': {
      ...(chatRouting ?? { id: 'text.chat', providers: [] }),
      providers: [...bindings, ...newBindings]
    }
  }
}

/** The local CLIs probed present on this machine — the ones `withCliChatBindings` binds. */
function availableCliProviderIds(): string[] {
  const ids: string[] = []
  for (const entry of LOCAL_CLI_PROVIDER_CATALOG) {
    if (entry.getExecutable()) ids.push(entry.provider.id)
  }
  return ids
}

function withSystemTranslationBinding(
  capabilities: Record<string, IntelligenceCapabilityRoutingConfig>
): Record<string, IntelligenceCapabilityRoutingConfig> {
  if (!isSystemTranslationAvailable()) return capabilities
  const routing = capabilities['text.translate'] ?? { id: 'text.translate', providers: [] }
  return {
    ...capabilities,
    'text.translate': {
      ...routing,
      providers: [
        {
          providerId: INTERNAL_SYSTEM_TRANSLATION_PROVIDER_ID,
          priority: 0,
          enabled: true,
          models: ['system-translation']
        },
        ...routing.providers.filter(
          (binding) => binding.providerId !== INTERNAL_SYSTEM_TRANSLATION_PROVIDER_ID
        )
      ]
    }
  }
}

export function ensureIntelligenceConfigLoaded(force = false): void {
  if (force) {
    invalidateIntelligenceConfigCache()
  }
  const stored = getLatestConfig(force)

  if (!stored) {
    return
  }

  const probeSignature = [
    isNativeOcrAvailable() ? '1' : '0',
    isSystemTranslationAvailable() ? '1' : '0',
    ...LOCAL_CLI_PROVIDER_CATALOG.map((entry) => entry.getExecutable() ?? '')
  ].join('|')

  const currentAuthToken = getAiAuthPort().getAuthToken() ?? ''

  if (
    !force &&
    typeof teardownConfigUpdateListener === 'function' &&
    cachedRuntimeConfigRef === stored &&
    cachedRuntimeProbeSignature === probeSignature &&
    cachedRuntimeAuthToken === currentAuthToken &&
    lastAppliedRuntimeConfigSignature !== null
  ) {
    return
  }

  // Refresh the baseline the user-preference check compares against. The listener calls that check
  // before this reload precisely because this line moves it.
  observedNexusEnabled = findNexusProvider(stored)?.enabled === true

  const patched = patchStoredConfigDefaults(stored)
  if (patched) {
    persistStoredConfig(stored)
  }

  const normalizedStrategy =
    normalizeStrategyId(stored.globalConfig?.defaultStrategy) ?? 'adaptive-default'

  const providers = (stored.providers ?? [])
    .filter((provider) => {
      if (!SUPPORTED_PROVIDER_TYPES.has(provider.type)) {
        return false
      }
      return true
    })
    .map(normalizeProviderForRuntime)

  const hasInternalProvider = providers.some(
    (provider) => provider.id === INTERNAL_SYSTEM_OCR_PROVIDER_ID
  )
  if (isNativeOcrAvailable() && !hasInternalProvider) {
    providers.unshift({ ...INTERNAL_SYSTEM_OCR_PROVIDER })
  }
  if (isSystemTranslationAvailable()) {
    providers.unshift({ ...INTERNAL_SYSTEM_TRANSLATION_PROVIDER })
  }

  for (const entry of LOCAL_CLI_PROVIDER_CATALOG) {
    const available = Boolean(entry.getExecutable())
    const hasProvider = providers.some((provider) => provider.id === entry.provider.id)
    if (available && !hasProvider) {
      providers.push(cloneValue(entry.provider))
    }
  }

  const availableCliIds = availableCliProviderIds()
  const nextRuntimeConfig = {
    providers,
    defaultStrategy: normalizedStrategy,
    enableAudit: stored.globalConfig?.enableAudit ?? true,
    enableCache: stored.globalConfig?.enableCache ?? false,
    enableQuota: stored.globalConfig?.enableQuota ?? true,
    cacheExpiration: stored.globalConfig?.cacheExpiration,
    capabilities: withSystemTranslationBinding(
      withCliChatBindings(stored.capabilities ?? {}, availableCliIds)
    ),
    promptRegistry: stored.promptRegistry ?? [],
    promptBindings: stored.promptBindings ?? []
  }

  const signature = safeJsonStringify(nextRuntimeConfig)
  if (!force && signature === lastAppliedRuntimeConfigSignature) {
    if (typeof teardownConfigUpdateListener === 'function') {
      cachedRuntimeConfigRef = stored
      cachedRuntimeProbeSignature = probeSignature
      cachedRuntimeAuthToken = currentAuthToken
    }
    return
  }

  lastAppliedRuntimeConfigSignature = signature
  if (typeof teardownConfigUpdateListener === 'function') {
    cachedRuntimeConfigRef = stored
    cachedRuntimeProbeSignature = probeSignature
    cachedRuntimeAuthToken = currentAuthToken
  }
  tuffIntelligence.updateConfig(nextRuntimeConfig)
}

function resolveEffectiveCapabilityRoutingConfig(
  capabilityMap: Record<string, IntelligenceCapabilityRoutingConfig>,
  capabilityId: string
): IntelligenceCapabilityRoutingConfig | undefined {
  const capabilityRouting = capabilityMap[capabilityId]
  const fallbackCapabilityId =
    capabilityId === 'search.semantic' || capabilityId === 'search.rerank'
      ? 'embedding.generate'
      : capabilityId === 'workflow.execute' || capabilityId === 'agent.run'
        ? 'text.chat'
        : undefined

  if (!fallbackCapabilityId) {
    return capabilityRouting
  }

  const hasEnabledCapabilityBinding = capabilityRouting?.providers?.some(
    (binding) => binding.enabled !== false
  )
  return hasEnabledCapabilityBinding
    ? capabilityRouting
    : (capabilityMap[fallbackCapabilityId] ?? capabilityRouting)
}

export function getEffectiveCapabilityRoutingConfig(
  capabilityId: string
): IntelligenceCapabilityRoutingConfig | undefined {
  const normalizedCapabilityId = toRuntimeCapabilityId(capabilityId)
  if (!normalizedCapabilityId) {
    return undefined
  }
  return resolveEffectiveCapabilityRoutingConfig(
    withSystemTranslationBinding(getLatestConfig()?.capabilities ?? {}),
    normalizedCapabilityId
  )
}

export interface CapabilityOptionsQuery {
  /**
   * Narrow by the routing the runtime actually holds: the stored bindings plus the `text.chat`
   * bindings `withCliChatBindings` injects for the local CLIs it found. Without it, the stored
   * bindings alone drop every enabled CLI as soon as any other bound provider is enabled.
   *
   * Only the model options opt in. Capability tests and status still narrow by the stored bindings
   * alone, so a CLI is not counted there — left as it was, outside the model menu fix.
   */
  withCliChatBindings?: boolean
}

export function getCapabilityOptions(
  capabilityId: string,
  query: CapabilityOptionsQuery = {}
): {
  allowedProviderIds?: string[]
  modelPreference?: string[]
  promptTemplate?: string
} {
  // 实时从 storage 读取
  const stored = getLatestConfig()
  const normalizedCapabilityId = toRuntimeCapabilityId(capabilityId)
  const storedCapabilities = stored?.capabilities ?? {}
  const capabilityMap = withSystemTranslationBinding(
    query.withCliChatBindings
      ? withCliChatBindings(storedCapabilities, availableCliProviderIds())
      : storedCapabilities
  )
  const config = normalizedCapabilityId
    ? resolveEffectiveCapabilityRoutingConfig(capabilityMap, normalizedCapabilityId)
    : undefined

  if (!config) {
    return {}
  }

  const enabledProviderIds = new Set(
    (stored?.providers ?? [])
      .filter((provider) => provider.enabled !== false)
      .map((provider) => provider.id)
  )
  if (normalizedCapabilityId === INTERNAL_SYSTEM_OCR_CAPABILITY_ID && isNativeOcrAvailable()) {
    enabledProviderIds.add(INTERNAL_SYSTEM_OCR_PROVIDER_ID)
  }
  if (normalizedCapabilityId === 'text.translate' && isSystemTranslationAvailable()) {
    enabledProviderIds.add(INTERNAL_SYSTEM_TRANSLATION_PROVIDER_ID)
  }
  const enabledBindings =
    config.providers?.filter(
      (binding) => binding.enabled !== false && enabledProviderIds.has(binding.providerId)
    ) ?? []
  return {
    allowedProviderIds: enabledBindings.length
      ? enabledBindings.map((binding) => binding.providerId)
      : undefined,
    modelPreference: enabledBindings
      .flatMap((binding) => binding.models ?? [])
      .filter((model): model is string => Boolean(model)),
    promptTemplate: resolveCapabilityPromptTemplate(stored, normalizedCapabilityId)
  }
}

export function getCapabilityPrompt(capabilityId: string): string | undefined {
  // 实时从 storage 读取
  const stored = getLatestConfig()
  return resolveCapabilityPromptTemplate(stored, toRuntimeCapabilityId(capabilityId))
}

export function listCapabilities(): IntelligenceCapabilityRoutingConfig[] {
  // 实时从 storage 读取
  const stored = getLatestConfig()
  const capabilityMap = withSystemTranslationBinding(stored?.capabilities ?? {})
  return Object.values(capabilityMap)
}

export function getCapabilitiesMap(): Record<string, IntelligenceCapabilityRoutingConfig> {
  // 实时从 storage 读取
  const stored = getLatestConfig()
  return withSystemTranslationBinding(stored?.capabilities ?? {})
}

/**
 * Mirrors a sign-in transition onto the Nexus provider flag.
 *
 * Signing in is what makes the injected access token usable, so the provider the user never
 * explicitly trusted gets enabled for them. Signing out takes it back off, which is also why the
 * seeded default stays `enabled: false`: a guest machine must not advertise a Nexus route.
 *
 * Only the Nexus provider is touched. Bindings for other providers keep their flags and priorities,
 * so Nexus (already priority 1 in `text.chat`) simply becomes the preferred route whenever nothing
 * else the user configured is enabled.
 */
function applyNexusProviderAuthState(signedIn: boolean): boolean {
  const stored = getLatestConfig()
  if (!stored) return false

  const provider = findNexusProvider(stored)
  if (!provider) return false

  if (!signedIn) {
    const providerChanged = provider.enabled !== false
    provider.enabled = false
    // Disabling Nexus is mirrored onto every Nexus binding by the patch pass, so the per-binding
    // flags stay owned by one place instead of being flipped twice.
    const changed = patchStoredConfigDefaults(stored) || providerChanged
    // Observed before the write, in both directions. The config listener runs on the storage
    // notification, and a value it has not yet seen switched off is indistinguishable from the user
    // switching it off — which is how the app's own sign-out mirror came to be recorded as the user
    // closing the route, permanently, the first time the app started before auth was ready.
    observedNexusEnabled = false
    if (!changed) return false
    persistStoredConfig(stored)
    return true
  }

  // A route the user closed stays closed. Signing in is what makes the injected token usable, not
  // a reason to overrule the channels page; only an explicit re-enable clears the override, and
  // the config listener records that.
  const userDisabled = isNexusRouteDisabledByUser(stored)
  let changed = false
  if (userDisabled && provider.enabled !== false) {
    provider.enabled = false
    changed = true
  }

  // Patch before enabling: the patch pass seeds the `text.chat` / `audio.stt` Nexus bindings with
  // `enabled: false`, which would otherwise undo the enablement below on the next reload.
  if (patchStoredConfigDefaults(stored)) changed = true

  const wasEnabled = provider.enabled === true
  if (!userDisabled) {
    if (!wasEnabled) {
      provider.enabled = true
      changed = true
    }

    for (const [capabilityId, capability] of Object.entries(stored.capabilities ?? {})) {
      const userReordered = capability.metadata?.userReordered === true
      for (const binding of capability.providers ?? []) {
        if (binding.providerId === TUFF_NEXUS_PROVIDER_ID && binding.enabled === false) {
          binding.enabled = true
          changed = true
        }
      }

      if (!wasEnabled && !userReordered && Array.isArray(capability.providers)) {
        const nexusBinding = capability.providers.find(
          (b) => b.providerId === TUFF_NEXUS_PROVIDER_ID
        )
        if (nexusBinding && capabilityId === 'text.chat') {
          if (nexusBinding.priority !== 1) {
            nexusBinding.priority = 1
            changed = true
          }
          for (const binding of capability.providers) {
            if (binding.providerId !== TUFF_NEXUS_PROVIDER_ID && (binding.priority ?? 999) <= 1) {
              binding.priority = 2
              changed = true
            }
          }
        }
      }
    }
  }
  if (!changed) return false

  persistStoredConfig(stored)
  return true
}

/**
 * Applies a sign-in state change once, recording it so repeat notifications stay inert.
 *
 * Cold start can finish auth initialization before this listener exists, so the caller also feeds
 * the startup session state through here rather than waiting for the next transition.
 */
function applyAuthSignedInTransition(signedIn: boolean): void {
  if (lastAppliedAuthSignedIn === signedIn) return

  const persisted = applyNexusProviderAuthState(signedIn)
  lastAppliedAuthSignedIn = signedIn
  intelligenceConfigLog.info('Nexus provider auth transition applied', {
    enabled: signedIn,
    persisted
  })
  if (signedIn) {
    void syncNexusModelsQuietly(true)
  }
}

/**
 * Setup storage update listener to reload config when it changes
 */
export function setupConfigUpdateListener(): void {
  if (!teardownConfigUpdateListener) {
    invalidateIntelligenceConfigCache()
    teardownConfigUpdateListener = subscribeMainConfig(StorageList.IntelligenceConfig, () => {
      try {
        invalidateIntelligenceConfigCache()
        // Before the reload refreshes the observed value: this is what tells the user's own
        // on/off click apart from a config write of ours.
        applyNexusRouteUserPreference()
        applyNexusAsrRouteUserPreference()
        ensureIntelligenceConfigLoaded()
      } catch {
        // ignore transient storage readiness issues during startup
      }
    })
  }

  if (!teardownAuthStateListener) {
    // Subscribe before reconciling. The startup reconciliation below writes config, and with the
    // subscription last a storage failure left this module without a listener, so every later
    // transition went unnoticed until the next restart.
    teardownAuthStateListener = subscribeAiAuthState((state) => {
      try {
        invalidateIntelligenceConfigCache()
        applyAuthSignedInTransition(state.isSignedIn === true)
        ensureIntelligenceConfigLoaded()
      } catch {
        // ignore transient storage readiness issues during auth transitions
      }
    })

    // Auth initialization is fire-and-forget, so its first notification can land before this
    // listener is registered. Adopt the session state already in place as the baseline. A failure
    // here is not fatal: `lastAppliedAuthSignedIn` stays unset, so the next notification retries.
    try {
      applyAuthSignedInTransition(getAiAuthPort().getSanitizedAuthSessionState().isSignedIn)
    } catch (error) {
      intelligenceConfigLog.warn('Nexus auth reconciliation deferred', { error })
    }
  }

  setImportedModelProviderReconciler((desiredProviders) => {
    const stored = getLatestConfig()
    if (!stored) return
    const currentProviders = Array.isArray(stored.providers) ? [...stored.providers] : []
    let changed = false

    const desiredMap = new Map(desiredProviders.map((p) => [p.id, p]))
    const nextProviders = currentProviders.map((existing) => {
      if (!existing.id.startsWith('cli-') && !existing.metadata?.importedCandidateId) {
        return existing
      }
      const desired = desiredMap.get(existing.id)
      if (!desired) {
        if (existing.enabled) {
          changed = true
          return { ...existing, enabled: false }
        }
        return existing
      }
      desiredMap.delete(existing.id)
      if (!existing.enabled) {
        changed = true
        return { ...desired, enabled: true }
      }
      return existing
    })

    for (const [, provider] of desiredMap) {
      if (!nextProviders.some((p) => p.id === provider.id)) {
        nextProviders.push(provider)
        changed = true
      }
    }

    if (changed) {
      stored.providers = nextProviders
      persistStoredConfig(stored)
      ensureIntelligenceConfigLoaded(true)
    }
  })
}

/**
 * Save Intelligence SDK config to storage
 */
export function saveIntelligenceConfig(config: IntelligenceSDKPersistedConfig): void {
  persistStoredConfig(config)
}

let lastNexusSyncAt = 0

/**
 * Periodically or reactively reconciles Nexus-managed provider models with the remote Nexus backend.
 * Falls back silently on network / auth errors so offline operation is uninterrupted.
 */
export async function syncNexusModelsQuietly(force = false): Promise<boolean> {
  const now = Date.now()
  if (!force && now - lastNexusSyncAt < 30_000) return false
  lastNexusSyncAt = now

  try {
    const stored = getLatestConfig()
    if (!stored) return false
    const nexus = stored.providers?.find((provider) => provider.id === TUFF_NEXUS_PROVIDER_ID)
    if (!nexus || nexus.enabled === false) return false

    const models = await fetchProviderModels(nexus, { allowStoredFallback: false })
    if (!models || models.length === 0) return false

    const currentIds = (nexus.models ?? []).map((binding) => binding.id)
    const isSame =
      models.length === currentIds.length && models.every((id, index) => currentIds[index] === id)

    if (!isSame) {
      const existingBindings = nexus.models ?? []
      const nextModels = models.map((id) => existingBindings.find((b) => b.id === id) ?? { id })
      nexus.models = nextModels
      if (!nexus.defaultModel || !nextModels.some((m) => m.id === nexus.defaultModel)) {
        nexus.defaultModel = nextModels[0]?.id
      }
      saveIntelligenceConfig(stored)
      intelligenceConfigLog.info('Dynamically updated Nexus models from upstream', {
        count: nextModels.length
      })
      return true
    }
  } catch (error) {
    intelligenceConfigLog.warn('Quiet Nexus model sync deferred', { error })
  }
  return false
}
/**
 * Log non-sensitive persisted config metadata for startup diagnostics.
 */
export function debugPrintConfig(): void {
  const stored = getLatestConfig()
  if (!stored) {
    intelligenceConfigLog.debug('No persisted intelligence config found')
    return
  }

  intelligenceConfigLog.debug('Persisted intelligence config loaded', {
    version: stored.version,
    providerCount: stored.providers.length,
    capabilityCount: Object.keys(stored.capabilities ?? {}).length,
    promptCount: stored.promptRegistry?.length ?? 0,
    promptBindingCount: stored.promptBindings?.length ?? 0
  })
}
