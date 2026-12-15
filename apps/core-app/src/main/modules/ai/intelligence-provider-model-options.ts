import type {
  IntelligenceProviderConfig,
  IntelligenceProviderModelOption
} from '@talex-touch/tuff-intelligence'
import {
  IntelligenceProviderType,
  NEXUS_AUDIO_TRANSCRIBE_MODEL
} from '@talex-touch/tuff-intelligence'
import { intelligenceCapabilityRegistry } from './intelligence-capability-registry'
import {
  ensureIntelligenceConfigLoaded,
  getCapabilityOptions,
  getEffectiveCapabilityRoutingConfig,
  withIntelligenceConfigReadBatch
} from './intelligence-config'
import { getIntelligenceProviderManager, providerSupportsCapability } from './intelligence-sdk'
import {
  isNexusManagedProvider,
  TUFF_NEXUS_PROVIDER_ID
} from '@talex-touch/utils/intelligence/nexus-provider'
import { providerModelIds } from '@talex-touch/utils/intelligence/model-binding'
import { resolveProviderEffectiveModel } from './model-request-plan'
import {
  getVoiceAsrMetadata,
  getVoiceCapabilityRecommendedModels
} from '@talex-touch/utils/intelligence/voice-asr'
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
  getResolvedAntigravityExecutable,
  getResolvedClaudeExecutable,
  getResolvedCodexExecutable,
  getResolvedCursorExecutable,
  getResolvedGeminiExecutable,
  getResolvedKiroExecutable,
  getResolvedOmpExecutable,
  getResolvedOpencodeExecutable,
  getResolvedPiExecutable,
  isPiCliProviderConfig
} from './providers/pi-cli-runtime'
import {
  listClaudeCliModels,
  listCodexCliModels,
  listOmpCliModels,
  listPiCliModels
} from './providers/pi-model-catalog'

const CAPABILITY_FALLBACK_MODELS: Record<
  string,
  Partial<Record<IntelligenceProviderType, string[]>>
> = {
  'embedding.generate': {
    [IntelligenceProviderType.OPENAI]: ['text-embedding-3-small', 'text-embedding-3-large'],
    [IntelligenceProviderType.SILICONFLOW]: ['netease-youdao/bce-embedding-base_v1', 'BAAI/bge-m3']
  },
  'search.semantic': {
    [IntelligenceProviderType.OPENAI]: ['text-embedding-3-small', 'text-embedding-3-large'],
    [IntelligenceProviderType.SILICONFLOW]: ['netease-youdao/bce-embedding-base_v1', 'BAAI/bge-m3']
  },
  'search.rerank': {
    [IntelligenceProviderType.OPENAI]: ['text-embedding-3-small', 'text-embedding-3-large'],
    [IntelligenceProviderType.SILICONFLOW]: ['netease-youdao/bce-embedding-base_v1', 'BAAI/bge-m3']
  },
  'audio.tts': {
    [IntelligenceProviderType.OPENAI]: ['tts-1', 'tts-1-hd'],
    [IntelligenceProviderType.SILICONFLOW]: ['fnlp/MOSS-TTSD-v0.5']
  },
  'audio.stt': {
    [IntelligenceProviderType.OPENAI]: ['whisper-1', 'gpt-4o-transcribe'],
    [IntelligenceProviderType.SILICONFLOW]: ['FunAudioLLM/SenseVoiceSmall']
  },
  'audio.asr': {},
  'audio.transcribe': {
    [IntelligenceProviderType.OPENAI]: ['whisper-1', 'gpt-4o-transcribe'],
    [IntelligenceProviderType.SILICONFLOW]: ['FunAudioLLM/SenseVoiceSmall']
  },
  'image.generate': {
    [IntelligenceProviderType.OPENAI]: ['gpt-image-1'],
    [IntelligenceProviderType.SILICONFLOW]: ['Kwai-Kolors/Kolors']
  },
  'image.edit': {
    [IntelligenceProviderType.OPENAI]: ['gpt-image-1']
  }
}

function resolveCapabilityFallbackModels(
  capabilityId: string,
  providerType: IntelligenceProviderType
): string[] {
  return CAPABILITY_FALLBACK_MODELS[capabilityId]?.[providerType] ?? []
}

const ACP_CLI_MODEL_RESOLVERS: ReadonlyArray<{
  readonly providerId: string
  readonly origin: string
  readonly defaultModelId: string
  readonly getExecutable: () => string | null | undefined
}> = Object.freeze([
  {
    providerId: ANTIGRAVITY_CLI_PROVIDER_ID,
    origin: ANTIGRAVITY_CLI_ORIGIN,
    defaultModelId: 'antigravity-acp',
    getExecutable: getResolvedAntigravityExecutable
  },
  {
    providerId: OPENCODE_CLI_PROVIDER_ID,
    origin: OPENCODE_CLI_ORIGIN,
    defaultModelId: 'opencode-acp',
    getExecutable: getResolvedOpencodeExecutable
  },
  {
    providerId: GEMINI_CLI_PROVIDER_ID,
    origin: GEMINI_CLI_ORIGIN,
    defaultModelId: 'gemini-acp',
    getExecutable: getResolvedGeminiExecutable
  },
  {
    providerId: KIRO_CLI_PROVIDER_ID,
    origin: KIRO_CLI_ORIGIN,
    defaultModelId: 'kiro-acp',
    getExecutable: getResolvedKiroExecutable
  },
  {
    providerId: CURSOR_CLI_PROVIDER_ID,
    origin: CURSOR_CLI_ORIGIN,
    defaultModelId: 'cursor-acp',
    getExecutable: getResolvedCursorExecutable
  }
])

function resolveDeclaredModels(
  provider: IntelligenceProviderConfig,
  capabilityId: string,
  defaultModel: string | null
): string[] {
  if (provider.id === OMP_CLI_PROVIDER_ID || provider.metadata?.origin === OMP_CLI_ORIGIN) {
    return getResolvedOmpExecutable() === null ? [] : listOmpCliModels()
  }

  if (isPiCliProviderConfig(provider)) {
    return getResolvedPiExecutable() === null ? [] : listPiCliModels()
  }

  if (provider.id === CODEX_CLI_PROVIDER_ID || provider.metadata?.origin === CODEX_CLI_ORIGIN) {
    return getResolvedCodexExecutable() === null ? [] : listCodexCliModels()
  }

  if (provider.id === CLAUDE_CLI_PROVIDER_ID || provider.metadata?.origin === CLAUDE_CLI_ORIGIN) {
    return getResolvedClaudeExecutable() === null ? [] : listClaudeCliModels()
  }

  for (const acpSpec of ACP_CLI_MODEL_RESOLVERS) {
    if (provider.id === acpSpec.providerId || provider.metadata?.origin === acpSpec.origin) {
      if (acpSpec.getExecutable() === null) return []
      return normalizeStringList([
        ...providerModelIds(provider),
        defaultModel,
        acpSpec.defaultModelId
      ])
    }
  }

  const fallbackModels = resolveCapabilityFallbackModels(capabilityId, provider.type)
  if (fallbackModels.length > 0) {
    return fallbackModels
  }
  return normalizeStringList([...providerModelIds(provider), defaultModel])
}

function resolveCapabilityModels(
  capabilityId: string,
  provider: IntelligenceProviderConfig,
  capabilityModels: string[],
  defaultModel: string | null
): string[] {
  if (capabilityModels.length > 0) return capabilityModels

  const declaredModels = resolveDeclaredModels(provider, capabilityId, defaultModel)
  const recommendedModels = getVoiceCapabilityRecommendedModels(capabilityId, provider.metadata)
  if (recommendedModels.length === 0) return declaredModels

  const declaredRecommendedModels = declaredModels.filter((model) =>
    recommendedModels.includes(model)
  )
  return declaredRecommendedModels.length > 0 ? declaredRecommendedModels : recommendedModels
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeStringList(values: unknown): string[] {
  if (!Array.isArray(values)) {
    return []
  }

  const seen = new Set<string>()
  const normalized: string[] = []

  for (const value of values) {
    const item = normalizeString(value)
    if (!item || seen.has(item)) {
      continue
    }
    seen.add(item)
    normalized.push(item)
  }

  return normalized
}

function sortModels(models: string[], defaultModel: string | null): string[] {
  return [...models].sort((a, b) => {
    if (defaultModel && a === defaultModel) return -1
    if (defaultModel && b === defaultModel) return 1
    return a.localeCompare(b)
  })
}

function hasUsableRuntimeCredential(provider: IntelligenceProviderConfig): boolean {
  if (provider.type === IntelligenceProviderType.LOCAL) {
    return true
  }

  const apiKey = normalizeString(provider.apiKey)
  return Boolean(apiKey) && apiKey !== 'guest' && provider.metadata?.tokenMode !== 'guest'
}

export interface ProviderModelOptionsQuery {
  providerId?: string
}

export function getProviderModelOptions(
  capabilityId = 'text.chat',
  query: ProviderModelOptionsQuery = {}
): IntelligenceProviderModelOption[] {
  return withIntelligenceConfigReadBatch(() => {
    ensureIntelligenceConfigLoaded()

    const capability = intelligenceCapabilityRegistry.get(capabilityId)
    if (!capability) {
      return []
    }

    const filterProviderId = normalizeString(query.providerId)
    const options = getCapabilityOptions(capabilityId, { withCliChatBindings: true })
    const allowedProviderIds = new Set(options.allowedProviderIds ?? [])
    const capabilityBindings = getEffectiveCapabilityRoutingConfig(capabilityId)?.providers ?? []
    const systemTranslationProviderId =
      capabilityId === 'text.translate'
        ? capabilityBindings.find(
            (binding) =>
              binding.enabled !== false && binding.providerId === 'local-system-translation'
          )?.providerId
        : undefined

    return getIntelligenceProviderManager()
      .getEnabled()
      .filter((provider) =>
        providerSupportsCapability(provider, capabilityId, capability.type, false)
      )
      .map((provider) => provider.getConfig())
      .filter((provider) => provider.enabled !== false)
      .filter((provider) => !filterProviderId || provider.id === filterProviderId)
      .filter(
        (provider) =>
          capabilityId !== 'audio.asr' || Boolean(getVoiceAsrMetadata(provider.metadata))
      )
      .filter((provider) => capability.supportedProviders.includes(provider.type))
      .filter((provider) => allowedProviderIds.size === 0 || allowedProviderIds.has(provider.id))
      .map((provider) => {
        const capabilityModels = normalizeStringList(
          capabilityBindings
            .filter((binding) => binding.providerId === provider.id && binding.enabled !== false)
            .flatMap((binding) => binding.models ?? [])
        )
        const isNexusStt = capabilityId === 'audio.stt' && isNexusManagedProvider(provider)
        const configuredDefaultModel = normalizeString(provider.defaultModel)
        const fallbackModels = normalizeStringList(
          resolveCapabilityFallbackModels(capabilityId, provider.type)
        )
        const recommendedModels = getVoiceCapabilityRecommendedModels(capabilityId, {
          ...(provider.metadata ?? {}),
          baseUrl: provider.baseUrl
        })
        const defaultModel = isNexusStt
          ? NEXUS_AUDIO_TRANSCRIBE_MODEL
          : (capabilityModels[0] ??
            recommendedModels[0] ??
            fallbackModels[0] ??
            (configuredDefaultModel || null))
        const models = isNexusStt
          ? [NEXUS_AUDIO_TRANSCRIBE_MODEL]
          : sortModels(
              resolveCapabilityModels(capabilityId, provider, capabilityModels, defaultModel),
              defaultModel
            )
        const available = hasUsableRuntimeCredential(provider) && models.length > 0

        return {
          providerId: provider.id,
          providerName: normalizeString(provider.name) || provider.id,
          providerType: provider.type,
          models,
          // The same resolution the request planner applies, so the picker cannot promise a window,
          // effort or image input the request then does not get.
          effectiveModels: models.map((model) => resolveProviderEffectiveModel(provider, model)),
          defaultModel,
          capabilities: normalizeStringList(provider.capabilities ?? []),
          available
        }
      })
      .filter((provider) => provider.models.length > 0)
      .sort((a, b) => {
        if (a.available !== b.available) return a.available ? -1 : 1
        if (systemTranslationProviderId) {
          const aIsSystem = a.providerId === systemTranslationProviderId
          const bIsSystem = b.providerId === systemTranslationProviderId
          if (aIsSystem !== bIsSystem) return aIsSystem ? -1 : 1
        }
        const aIsNexus =
          a.providerId === TUFF_NEXUS_PROVIDER_ID || isNexusManagedProvider({ id: a.providerId })
        const bIsNexus =
          b.providerId === TUFF_NEXUS_PROVIDER_ID || isNexusManagedProvider({ id: b.providerId })
        if (aIsNexus !== bIsNexus) return aIsNexus ? -1 : 1
        return a.providerName.localeCompare(b.providerName)
      })
  })
}
