<script setup lang="ts">
import { TxAlert } from '@talex-touch/tuffex/alert'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TuffInput } from '@talex-touch/tuffex/input'
import { TxSelect } from '@talex-touch/tuffex/select'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { TxTag } from '@talex-touch/tuffex/tag'
import { TxTextarea } from '@talex-touch/tuffex/textarea'
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { consoleApi } from '@/api/endpoints'
import { resolveErrorMessage } from '@/api/http'
import type {
  AdminAiAdapterProtocol,
  AdminAiProvider,
  AdminAiProviderTestResult,
} from '@/api/types'
import ConsoleFormField from '@/components/ConsoleFormField.vue'

const props = defineProps<{
  open: boolean
  provider: AdminAiProvider | null
  adapters?: AdminAiAdapterProtocol[]
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  saved: []
}>()

const FALLBACK_ADAPTERS: AdminAiAdapterProtocol[] = [
  {
    key: 'llm-auto',
    label: 'Auto (Completions / Responses / Messages)',
    vendor: 'custom',
    authType: 'api_key',
    capabilities: ['text.chat', 'chat.completion', 'text.translate', 'text.summarize', 'text.rewrite', 'content.extract', 'keywords.extract', 'intent.detect', 'code.explain', 'code.review', 'vision.ocr'],
    supportsStreaming: true,
  },
  {
    key: 'openai-compatible',
    label: 'OpenAI Chat Completions (/chat/completions)',
    vendor: 'custom',
    authType: 'api_key',
    capabilities: ['text.chat', 'chat.completion', 'text.translate', 'text.summarize', 'text.rewrite', 'content.extract', 'keywords.extract', 'intent.detect', 'code.explain', 'code.review', 'vision.ocr'],
    supportsStreaming: true,
  },
  {
    key: 'openai-responses',
    label: 'OpenAI Responses (/responses)',
    vendor: 'custom',
    authType: 'api_key',
    capabilities: ['text.chat', 'chat.completion', 'text.translate', 'text.summarize', 'text.rewrite', 'content.extract', 'keywords.extract', 'intent.detect', 'code.explain', 'code.review', 'vision.ocr'],
    supportsStreaming: true,
  },
  {
    key: 'anthropic-messages',
    label: 'Anthropic Messages (/messages)',
    vendor: 'anthropic',
    authType: 'api_key',
    capabilities: ['text.chat', 'chat.completion', 'text.translate', 'text.summarize', 'text.rewrite', 'content.extract', 'keywords.extract', 'intent.detect', 'code.explain', 'code.review', 'vision.ocr'],
    supportsStreaming: true,
  },
  {
    key: 'tencent-translation',
    label: 'Tencent Cloud Translation',
    vendor: 'tencent-cloud',
    authType: 'secret_pair',
    capabilities: ['text.translate', 'image.translate', 'image.translate.e2e'],
    supportsStreaming: false,
  },
  {
    key: 'dashscope-filetrans-asr',
    label: 'DashScope Filetrans ASR',
    vendor: 'dashscope',
    authType: 'api_key',
    capabilities: ['audio.transcribe'],
    supportsStreaming: false,
  },
  {
    key: 'dashscope-qwen-audio-asr',
    label: 'DashScope Qwen Audio ASR',
    vendor: 'dashscope',
    authType: 'api_key',
    capabilities: ['audio.stt', 'audio.transcribe'],
    supportsStreaming: false,
  },
  {
    key: 'local-overlay',
    label: 'Local Screenshot Overlay',
    vendor: 'custom',
    authType: 'none',
    capabilities: ['overlay.render'],
    supportsStreaming: false,
  },
]

const LLM_ADAPTER_SET = new Set(['llm-auto', 'openai-compatible', 'openai-responses', 'anthropic-messages'])

const PROTOCOL_DISPLAY_LABELS: Record<string, string> = {
  'openai-compatible': 'Chat Completions (/chat/completions)',
  'openai-responses': 'Responses (/responses)',
  'anthropic-messages': 'Anthropic Messages (/messages)',
}

const { t } = useI18n()

const visible = computed({
  get: () => props.open,
  set: (value: boolean) => emit('update:open', value),
})

const adapterCatalog = computed<AdminAiAdapterProtocol[]>(() =>
  props.adapters && props.adapters.length > 0 ? props.adapters : FALLBACK_ADAPTERS,
)

const adapterOptions = computed(() =>
  adapterCatalog.value.map(item => ({
    value: item.key,
    label: item.label,
  })),
)

function findAdapter(key: string | null | undefined): AdminAiAdapterProtocol | undefined {
  if (!key)
    return undefined
  return adapterCatalog.value.find(item => item.key === key)
}

function inferAdapterKeyFromProvider(provider: AdminAiProvider): string {
  const explicit = typeof provider.metadata?.adapterKey === 'string'
    ? provider.metadata.adapterKey.trim().toLowerCase()
    : ''
  if (explicit && findAdapter(explicit))
    return explicit

  const transport = typeof provider.metadata?.transport === 'string'
    ? provider.metadata.transport.trim().toLowerCase()
    : ''
  const caps = (provider.capabilities ?? []).map(item =>
    typeof item === 'string' ? item : item.capability,
  )

  if (provider.vendor === 'tencent-cloud')
    return 'tencent-translation'
  if (provider.vendor === 'anthropic')
    return 'anthropic-messages'
  if (provider.vendor === 'dashscope')
    return transport === 'filetrans' ? 'dashscope-filetrans-asr' : 'dashscope-qwen-audio-asr'
  if (provider.vendor === 'custom' && caps.includes('overlay.render'))
    return 'local-overlay'
  if (transport === 'responses')
    return 'openai-responses'
  return 'openai-compatible'
}

function parseList(raw: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const token of raw.split(/[\n,]/)) {
    const trimmed = token.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

function formatProtocolBadge(protocol: string | null | undefined): string {
  if (!protocol)
    return ''
  return PROTOCOL_DISPLAY_LABELS[protocol] ?? protocol
}

function toSlug(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || `provider-${Date.now().toString(36)}`
}

const form = reactive({
  name: '',
  adapterKey: 'llm-auto',
  vendor: 'custom',
  authType: 'api_key',
  endpoint: '',
  region: '',
  enabled: true,
  capabilitiesText: 'text.chat, chat.completion',
  modelsText: '',
  defaultModel: '',
  quotaRequestsPerDay: '',
  apiKey: '',
  secretId: '',
  secretKey: '',
  resolvedProtocol: '' as string,
  testModel: '',
  testPrompt: '',
})

const drawerError = ref<string | null>(null)
const drawerNotice = ref<string | null>(null)
const saving = ref(false)
const fetchingModels = ref(false)
const fetchedModels = ref<string[]>([])
const modelFilter = ref('')
const testing = ref(false)
const testResult = ref<AdminAiProviderTestResult | null>(null)

const isEditing = computed(() => Boolean(props.provider))
const isLlmAdapter = computed(() => LLM_ADAPTER_SET.has(form.adapterKey))
const isTestableAdapter = computed(() => isLlmAdapter.value || form.adapterKey === 'tencent-translation')
const hasExistingCredential = computed(() =>
  Boolean(props.provider && (props.provider.hasCredential ?? props.provider.credentialConfigured)),
)

const configuredModels = computed(() => parseList(form.modelsText))
const defaultModelOptions = computed(() =>
  configuredModels.value.map(model => ({ value: model, label: model })),
)

const filteredFetchedModels = computed(() => {
  const q = modelFilter.value.trim().toLowerCase()
  if (!q)
    return fetchedModels.value
  return fetchedModels.value.filter(model => model.toLowerCase().includes(q))
})

const endpointPlaceholder = computed(() => {
  if (form.adapterKey === 'anthropic-messages')
    return 'https://api.anthropic.com/v1'
  if (form.adapterKey === 'openai-responses')
    return 'https://api.openai.com/v1/responses'
  if (form.adapterKey === 'tencent-translation')
    return 'https://tmt.tencentcloudapi.com'
  return 'https://api.openai.com/v1'
})

const effectiveTestModel = computed(() =>
  form.testModel.trim() || form.defaultModel.trim() || configuredModels.value[0] || '',
)

function resetFromProps() {
  drawerError.value = null
  drawerNotice.value = null
  fetchedModels.value = []
  modelFilter.value = ''
  testResult.value = null

  if (!props.provider) {
    const defaultAdapter = findAdapter('llm-auto') ?? adapterCatalog.value[0]
    form.name = ''
    form.adapterKey = defaultAdapter?.key ?? 'llm-auto'
    form.vendor = defaultAdapter?.vendor ?? 'custom'
    form.authType = defaultAdapter?.authType ?? 'api_key'
    form.endpoint = ''
    form.region = ''
    form.enabled = true
    form.capabilitiesText = 'text.chat, chat.completion'
    form.modelsText = ''
    form.defaultModel = ''
    form.quotaRequestsPerDay = ''
    form.apiKey = ''
    form.secretId = ''
    form.secretKey = ''
    form.resolvedProtocol = ''
    form.testModel = ''
    form.testPrompt = ''
    return
  }

  const provider = props.provider
  const adapterKey = inferAdapterKeyFromProvider(provider)
  const adapterDef = findAdapter(adapterKey)
  const capabilities = (provider.capabilities ?? []).map(item =>
    typeof item === 'string' ? item : item.capability,
  )
  const models = Array.isArray(provider.metadata?.models)
    ? provider.metadata.models.map(String).filter(Boolean)
    : []
  const defaultModel = typeof provider.metadata?.defaultModel === 'string'
    ? provider.metadata.defaultModel
    : (models[0] ?? '')

  form.name = provider.displayName || provider.name
  form.adapterKey = adapterKey
  form.vendor = provider.vendor || adapterDef?.vendor || 'custom'
  form.authType = provider.authType || adapterDef?.authType || 'api_key'
  form.endpoint = provider.endpoint ?? (typeof provider.metadata?.baseUrl === 'string' ? provider.metadata.baseUrl : '')
  form.region = provider.region ?? ''
  form.enabled = provider.status !== 'disabled'
  form.capabilitiesText = capabilities.join(', ')
  form.modelsText = models.join('\n')
  form.defaultModel = defaultModel
  form.quotaRequestsPerDay = provider.quota?.requestsPerDay ? String(provider.quota.requestsPerDay) : ''
  // Write-only credentials: NEVER prefill or read raw secrets.
  form.apiKey = ''
  form.secretId = ''
  form.secretKey = ''
  form.resolvedProtocol = typeof provider.metadata?.resolvedProtocol === 'string'
    ? provider.metadata.resolvedProtocol
    : ''
  form.testModel = defaultModel
  form.testPrompt = ''
}

watch(
  () => [props.open, props.provider?.id] as const,
  ([isOpen]) => {
    if (isOpen)
      resetFromProps()
  },
  { immediate: true },
)

const selectedAdapterKey = computed({
  get: () => form.adapterKey,
  set: (value: string) => handleAdapterChange(value),
})

function handleAdapterChange(nextValue: unknown) {
  const key = String(nextValue || '').trim()
  const protocol = findAdapter(key)
  if (!protocol)
    return

  form.adapterKey = protocol.key
  form.authType = protocol.authType

  // Keep existing LLM vendor (e.g. openai / deepseek) when switching among LLM protocols,
  // unless switching specifically to anthropic-messages or a non-LLM protocol.
  const keepVendor = LLM_ADAPTER_SET.has(protocol.key)
    && protocol.key !== 'anthropic-messages'
    && ['openai', 'deepseek', 'dashscope', 'custom', 'anthropic'].includes(form.vendor)
  if (!keepVendor)
    form.vendor = protocol.vendor

  // Reconcile capabilities so saved capabilities always match the selected protocol
  const currentCaps = parseList(form.capabilitiesText)
  const supported = new Set(protocol.capabilities)
  const compatible = currentCaps.filter(cap => supported.has(cap))
  if (compatible.length > 0) {
    form.capabilitiesText = compatible.join(', ')
  }
  else {
    const defaults = LLM_ADAPTER_SET.has(protocol.key)
      ? ['text.chat', 'chat.completion']
      : [...protocol.capabilities]
    form.capabilitiesText = defaults.join(', ')
  }

  form.resolvedProtocol = ''
  testResult.value = null
  fetchedModels.value = []
}

function toggleModel(model: string) {
  const current = configuredModels.value
  const next = current.includes(model)
    ? current.filter(item => item !== model)
    : [...current, model]
  form.modelsText = next.join('\n')
  if (!next.includes(form.defaultModel))
    form.defaultModel = next[0] ?? ''
  if (!form.testModel || !next.includes(form.testModel))
    form.testModel = form.defaultModel || next[0] || ''
}

function selectAllFilteredModels() {
  const merged = Array.from(new Set([...configuredModels.value, ...filteredFetchedModels.value]))
  form.modelsText = merged.join('\n')
  if (!form.defaultModel && merged[0])
    form.defaultModel = merged[0]
  if (!form.testModel && merged[0])
    form.testModel = form.defaultModel || merged[0]
}

function clearAllModels() {
  form.modelsText = ''
  form.defaultModel = ''
  form.testModel = ''
}

async function handleFetchModels() {
  fetchingModels.value = true
  drawerError.value = null
  drawerNotice.value = null
  try {
    const res = await consoleApi.fetchAiProviderModels({
      providerId: props.provider?.id,
      adapterKey: form.adapterKey,
      vendor: form.vendor,
      endpoint: form.endpoint.trim() || undefined,
      apiKey: form.apiKey.trim() || undefined,
    })
    const models = Array.from(new Set((res.models ?? []).map(m => m.trim()).filter(Boolean)))
    fetchedModels.value = models
    if (res.detectedProtocolHint && form.adapterKey === 'llm-auto' && !form.resolvedProtocol)
      form.resolvedProtocol = res.detectedProtocolHint

    if (models.length === 0) {
      drawerNotice.value = t('admin.modelsFetchedEmpty')
    }
    else {
      drawerNotice.value = t('admin.modelsFetchedSuccess', { count: models.length })
      // If no models are configured yet, auto-seed defaultModel & testModel with first discovered model
      if (configuredModels.value.length === 0) {
        form.modelsText = models[0]!
        form.defaultModel = models[0]!
        form.testModel = models[0]!
      }
    }
  }
  catch (cause) {
    drawerError.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
  finally {
    fetchingModels.value = false
  }
}

async function handleRunTest() {
  testing.value = true
  drawerError.value = null
  testResult.value = null
  try {
    const credentials = form.authType === 'api_key' && form.apiKey.trim()
      ? { apiKey: form.apiKey.trim() }
      : form.authType === 'secret_pair' && form.secretId.trim() && form.secretKey.trim()
        ? { secretId: form.secretId.trim(), secretKey: form.secretKey.trim() }
        : undefined

    const res = await consoleApi.testAiProvider({
      providerId: props.provider?.id,
      adapterKey: form.adapterKey,
      vendor: form.vendor,
      authType: form.authType,
      endpoint: form.endpoint.trim() || undefined,
      credentials,
      model: effectiveTestModel.value || undefined,
      defaultModel: form.defaultModel.trim() || undefined,
      models: configuredModels.value,
      prompt: form.testPrompt.trim() || undefined,
      resolvedProtocol: form.resolvedProtocol || null,
    })

    testResult.value = res
    if ((res.success ?? res.ok) && res.protocol && form.adapterKey === 'llm-auto')
      form.resolvedProtocol = res.protocol
  }
  catch (cause) {
    const message = resolveErrorMessage(cause, t('admin.checkFail'))
    testResult.value = {
      success: false,
      latency: 0,
      message,
      error: { message },
    }
  }
  finally {
    testing.value = false
  }
}

async function handleSave() {
  if (!form.name.trim())
    return

  drawerError.value = null
  drawerNotice.value = null

  if (form.authType === 'secret_pair') {
    const hasId = Boolean(form.secretId.trim())
    const hasKey = Boolean(form.secretKey.trim())
    if (hasId !== hasKey) {
      drawerError.value = t('admin.secretPairRequired')
      return
    }
  }

  saving.value = true
  try {
    const capabilities = parseList(form.capabilitiesText)
    const models = [...configuredModels.value]
    const defaultModelInput = form.defaultModel.trim()
    if (defaultModelInput && !models.includes(defaultModelInput))
      models.unshift(defaultModelInput)
    const defaultModel = defaultModelInput || models[0] || undefined

    const existingQuota = props.provider?.quota ? { ...props.provider.quota } : {}
    const rpdRaw = form.quotaRequestsPerDay.trim()
    const rpdNum = rpdRaw ? Number(rpdRaw) : null
    if (rpdNum !== null && Number.isFinite(rpdNum) && rpdNum > 0)
      existingQuota.requestsPerDay = Math.floor(rpdNum)
    else
      delete existingQuota.requestsPerDay
    const quotaPayload = Object.keys(existingQuota).length > 0 ? existingQuota : null

    const existingMeta = props.provider?.metadata && typeof props.provider.metadata === 'object'
      ? { ...props.provider.metadata }
      : {}
    delete existingMeta.quota
    const metadata: Record<string, unknown> = {
      ...existingMeta,
      adapterKey: form.adapterKey,
      ...(isLlmAdapter.value
        ? {
            models,
            ...(defaultModel ? { defaultModel } : {}),
            ...(form.adapterKey === 'llm-auto' && form.resolvedProtocol
              ? { resolvedProtocol: form.resolvedProtocol }
              : { resolvedProtocol: null }),
          }
        : {}),
    }
    if (form.adapterKey !== 'llm-auto' || !form.resolvedProtocol)
      delete metadata.resolvedProtocol

    let credentials: Record<string, unknown> | undefined
    if (form.authType === 'api_key' && form.apiKey.trim()) {
      credentials = { apiKey: form.apiKey.trim() }
    }
    else if (form.authType === 'secret_pair' && form.secretId.trim() && form.secretKey.trim()) {
      credentials = { secretId: form.secretId.trim(), secretKey: form.secretKey.trim() }
    }

    const payload = {
      name: props.provider ? props.provider.name : toSlug(form.name),
      displayName: form.name.trim(),
      vendor: form.vendor,
      endpoint: form.endpoint.trim() || null,
      region: form.region.trim() || null,
      authType: form.authType,
      status: form.enabled ? ('enabled' as const) : ('disabled' as const),
      capabilities: capabilities.map(capability => ({ capability })),
      metadata,
      quota: quotaPayload,
      ...(credentials ? { credentials } : {}),
    }

    if (props.provider)
      await consoleApi.updateAiProvider(props.provider.id, payload)
    else
      await consoleApi.createAiProvider(payload)

    form.apiKey = ''
    form.secretId = ''
    form.secretKey = ''
    visible.value = false
    emit('saved')
  }
  catch (cause) {
    drawerError.value = resolveErrorMessage(cause, t('common.unknownError'))
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <TxDrawer
    v-model:visible="visible"
    :title="isEditing ? t('admin.editProvider') : t('admin.newProvider')"
    :close-label="t('common.close')"
    size="min(720px, 100vw)"
    direction="right"
  >
    <div class="ProviderDrawer">
      <TxAlert
        v-if="drawerError"
        type="error"
        :message="drawerError"
        closable
        @close="drawerError = null"
      />
      <TxAlert
        v-if="drawerNotice"
        type="success"
        :message="drawerNotice"
        closable
        @close="drawerNotice = null"
      />

      <!-- Section 1: Basic -->
      <section class="ProviderDrawer-Section">
        <div class="ProviderDrawer-SectionHead">
          <h3 class="ProviderDrawer-SectionTitle">
            {{ t('admin.providerBasicSection') }}
          </h3>
          <TxStatusBadge
            v-if="isEditing && form.authType !== 'none'"
            :text="hasExistingCredential ? t('common.configured') : t('common.notSet')"
            :status="hasExistingCredential ? 'success' : 'warning'"
            size="sm"
          />
        </div>

        <div class="console-form-grid">
          <ConsoleFormField :label="t('admin.providerName')" for-id="ai-drawer-name">
            <TuffInput id="ai-drawer-name" v-model="form.name" />
          </ConsoleFormField>
          <ConsoleFormField
            :label="t('admin.adapterKey')"
            :hint="form.adapterKey === 'llm-auto' ? t('admin.protocolAutoHint') : undefined"
          >
            <TxSelect
              v-model="selectedAdapterKey"
              :options="adapterOptions"
            />
          </ConsoleFormField>
        </div>

        <ConsoleFormField
          :label="t('admin.baseUrl')"
          :hint="isLlmAdapter ? t('admin.endpointAutoHint') : undefined"
          for-id="ai-drawer-url"
        >
          <TuffInput id="ai-drawer-url" v-model="form.endpoint" :placeholder="endpointPlaceholder" />
        </ConsoleFormField>

        <div v-if="form.authType === 'api_key'" class="console-form-grid">
          <ConsoleFormField
            :label="t('admin.credentialLabel')"
            :hint="t('admin.credentialHint')"
            for-id="ai-drawer-apikey"
          >
            <TuffInput
              id="ai-drawer-apikey"
              v-model="form.apiKey"
              type="password"
              autocomplete="new-password"
            />
          </ConsoleFormField>
        </div>

        <div v-else-if="form.authType === 'secret_pair'" class="console-form-grid">
          <ConsoleFormField :label="t('admin.regionLabel')" for-id="ai-drawer-region">
            <TuffInput id="ai-drawer-region" v-model="form.region" placeholder="ap-beijing" />
          </ConsoleFormField>
          <ConsoleFormField
            :label="t('admin.secretIdLabel')"
            :hint="t('admin.secretPairHint')"
            for-id="ai-drawer-secret-id"
          >
            <TuffInput id="ai-drawer-secret-id" v-model="form.secretId" autocomplete="off" />
          </ConsoleFormField>
          <ConsoleFormField :label="t('admin.secretKeyLabel')" for-id="ai-drawer-secret-key">
            <TuffInput
              id="ai-drawer-secret-key"
              v-model="form.secretKey"
              type="password"
              autocomplete="new-password"
            />
          </ConsoleFormField>
        </div>

        <p v-else class="console-muted">
          {{ t('admin.noAuthNeeded') }}
        </p>

        <div class="ProviderDrawer-SwitchRow">
          <span>{{ t('common.active') }}</span>
          <TxSwitch v-model="form.enabled" />
        </div>
      </section>

      <!-- Section 2: Models & Discovery -->
      <section v-if="isLlmAdapter" class="ProviderDrawer-Section">
        <div class="ProviderDrawer-SectionHead">
          <h3 class="ProviderDrawer-SectionTitle">
            {{ t('admin.providerModelsSection') }}
          </h3>
          <TxButton
            variant="secondary"
            size="sm"
            icon="i-carbon-download"
            :loading="fetchingModels"
            :disabled="fetchingModels || (!form.endpoint.trim() && !isEditing)"
            @click="handleFetchModels"
          >
            {{ fetchingModels ? t('admin.fetchingModels') : t('admin.fetchModels') }}
          </TxButton>
        </div>

        <div v-if="fetchedModels.length > 0" class="ModelPicker">
          <div class="ModelPicker-Head">
            <span class="ModelPicker-Title">
              {{ t('admin.fetchedModelsTitle', { count: fetchedModels.length }) }}
            </span>
            <div class="console-inline-actions">
              <TxButton variant="ghost" size="sm" @click="selectAllFilteredModels">
                {{ t('admin.selectAll') }}
              </TxButton>
              <TxButton variant="ghost" size="sm" @click="clearAllModels">
                {{ t('admin.clearAll') }}
              </TxButton>
            </div>
          </div>
          <TuffInput
            v-if="fetchedModels.length > 6"
            v-model="modelFilter"
            :placeholder="t('admin.filterModelsPlaceholder')"
          />
          <div class="ModelPicker-List">
            <label
              v-for="model in filteredFetchedModels"
              :key="model"
              class="ModelPicker-Item"
            >
              <input
                type="checkbox"
                :checked="configuredModels.includes(model)"
                @change="toggleModel(model)"
              >
              <span class="ModelPicker-Name console-mono">{{ model }}</span>
            </label>
          </div>
        </div>

        <div class="console-form-grid">
          <ConsoleFormField :label="t('admin.modelsLabel')" for-id="ai-drawer-models">
            <TxTextarea
              id="ai-drawer-models"
              v-model="form.modelsText"
              :rows="4"
              :placeholder="t('admin.modelsPlaceholder')"
            />
          </ConsoleFormField>
          <ConsoleFormField :label="t('admin.defaultModelLabel')" for-id="ai-drawer-def-model">
            <TxSelect
              v-if="defaultModelOptions.length > 0"
              v-model="form.defaultModel"
              :options="defaultModelOptions"
              searchable
            />
            <TuffInput
              v-else
              id="ai-drawer-def-model"
              v-model="form.defaultModel"
              placeholder="gpt-4o-mini"
            />
          </ConsoleFormField>
        </div>
      </section>

      <!-- Section 3: Connectivity Test & Auto-Protocol Probe -->
      <section v-if="isTestableAdapter" class="ProviderDrawer-Section">
        <div class="ProviderDrawer-SectionHead">
          <h3 class="ProviderDrawer-SectionTitle">
            {{ t('admin.providerTestSection') }}
          </h3>
          <div class="console-inline-actions">
            <TxTag
              v-if="form.adapterKey === 'llm-auto' && form.resolvedProtocol"
              :label="t('admin.autoDetectedLock', { protocol: formatProtocolBadge(form.resolvedProtocol) })"
              size="sm"
              variant="soft"
            />
            <TxButton
              variant="secondary"
              size="sm"
              icon="i-carbon-play"
              :loading="testing"
              :disabled="testing"
              @click="handleRunTest"
            >
              {{ testing ? t('admin.testing') : t('admin.runTest') }}
            </TxButton>
          </div>
        </div>

        <div v-if="isLlmAdapter" class="console-form-grid">
          <ConsoleFormField :label="t('admin.testModelLabel')" for-id="ai-drawer-test-model">
            <TxSelect
              v-if="defaultModelOptions.length > 0"
              v-model="form.testModel"
              :options="defaultModelOptions"
              searchable
            />
            <TuffInput
              v-else
              id="ai-drawer-test-model"
              v-model="form.testModel"
              :placeholder="form.defaultModel || 'gpt-4o-mini'"
            />
          </ConsoleFormField>
          <ConsoleFormField :label="t('admin.testPromptLabel')" for-id="ai-drawer-test-prompt">
            <TuffInput
              id="ai-drawer-test-prompt"
              v-model="form.testPrompt"
              :placeholder="t('admin.testPromptPlaceholder')"
            />
          </ConsoleFormField>
        </div>

        <div v-if="testResult" class="TestResultCard" :class="{ 'is-ok': Boolean(testResult.success ?? testResult.ok) }">
          <div class="TestResultCard-Head">
            <TxStatusBadge
              :text="(testResult.success ?? testResult.ok)
                ? t('admin.testSuccessTitle', { ms: testResult.latency ?? testResult.latencyMs ?? 0 })
                : t('admin.testFailedTitle')"
              :status="(testResult.success ?? testResult.ok) ? 'success' : 'danger'"
              size="sm"
            />
            <TxTag
              v-if="testResult.protocol"
              :label="`${t('admin.matchedProtocol')}: ${formatProtocolBadge(testResult.protocol)}`"
              size="sm"
              variant="soft"
            />
          </div>

          <div v-if="testResult.endpoint" class="TestResultCard-Row">
            <span class="console-muted">{{ t('admin.matchedEndpoint') }}</span>
            <code class="console-mono TestResultCard-Code">{{ testResult.endpoint }}</code>
          </div>

          <div v-if="testResult.output" class="TestResultCard-Row">
            <span class="console-muted">{{ t('admin.testOutput') }}</span>
            <span class="TestResultCard-Text">{{ testResult.output }}</span>
          </div>

          <div v-else-if="!(testResult.success ?? testResult.ok)" class="TestResultCard-Error">
            {{ typeof testResult.error === 'string' ? testResult.error : (testResult.error?.message || testResult.message) }}
          </div>

          <div v-if="testResult.attempts && testResult.attempts.length > 1" class="TestResultCard-Attempts">
            <span class="console-muted">{{ t('admin.protocolAttempts') }}</span>
            <ul class="TestResultCard-AttemptList">
              <li v-for="(attempt, idx) in testResult.attempts" :key="`${attempt.protocol}-${idx}`" class="TestResultCard-AttemptItem">
                <span class="console-mono">{{ attempt.protocol }}</span>
                <span>{{ attempt.ok ? `OK (${attempt.latencyMs} ms)` : `${attempt.status ?? 'ERR'}: ${attempt.error || 'failed'}` }}</span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      <!-- Section 4: Capabilities & Quota -->
      <section class="ProviderDrawer-Section">
        <div class="ProviderDrawer-SectionHead">
          <h3 class="ProviderDrawer-SectionTitle">
            {{ t('admin.providerCapabilitiesSection') }}
          </h3>
        </div>
        <div class="console-form-grid">
          <ConsoleFormField
            :label="t('admin.capabilitiesLabel')"
            :hint="t('admin.capabilitiesHint')"
            for-id="ai-drawer-caps"
          >
            <TuffInput id="ai-drawer-caps" v-model="form.capabilitiesText" />
          </ConsoleFormField>
          <ConsoleFormField :label="t('admin.quotaLimitLabel')" for-id="ai-drawer-quota">
            <TuffInput id="ai-drawer-quota" v-model="form.quotaRequestsPerDay" type="number" />
          </ConsoleFormField>
        </div>
      </section>
    </div>

    <template #footer>
      <div class="ProviderDrawer-Footer">
        <TxButton variant="secondary" size="sm" :disabled="saving" @click="visible = false">
          {{ t('common.cancel') }}
        </TxButton>
        <TxButton
          variant="primary"
          size="sm"
          :loading="saving"
          :disabled="saving || !form.name.trim()"
          @click="handleSave"
        >
          {{ t('common.save') }}
        </TxButton>
      </div>
    </template>
  </TxDrawer>
</template>

<style scoped>
.ProviderDrawer {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.ProviderDrawer-Section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
}

.ProviderDrawer-Section:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.ProviderDrawer-SectionHead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ProviderDrawer-SectionTitle {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.ProviderDrawer-SwitchRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 14px;
}

.ProviderDrawer-Footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.ModelPicker {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  background: var(--tx-fill-color-light);
}

.ModelPicker-Head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.ModelPicker-Title {
  font-weight: 500;
  color: var(--tx-text-color-primary);
}

.ModelPicker-List {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 6px 10px;
  max-height: 180px;
  overflow-y: auto;
}

.ModelPicker-Item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}

.ModelPicker-Name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.TestResultCard {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  background: var(--tx-fill-color-light);
}

.TestResultCard-Head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.TestResultCard-Row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.TestResultCard-Code {
  word-break: break-all;
  color: var(--tx-text-color-primary);
}

.TestResultCard-Text {
  font-size: 13px;
  color: var(--tx-text-color-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.TestResultCard-Error {
  font-size: 13px;
  color: var(--tx-color-danger);
  word-break: break-word;
}

.TestResultCard-Attempts {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 6px;
  border-top: 1px solid var(--tx-border-color-lighter);
}

.TestResultCard-AttemptList {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.TestResultCard-AttemptItem {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  color: var(--tx-text-color-regular);
}
</style>
