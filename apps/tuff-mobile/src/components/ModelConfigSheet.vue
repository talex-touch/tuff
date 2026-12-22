<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCompanionStore } from '@/stores/companion'

const store = useCompanionStore()
const { t } = useI18n()

const visible = computed({
  get: () => store.modelConfigOpen,
  set: (v: boolean) => { store.modelConfigOpen = v },
})

const selectedProfileId = ref('default-pi')
const selectedModel = ref('')
const selectedEffort = ref('medium')
const saving = ref(false)

const executorList = computed(() => {
  if (store.capabilities.length > 0)
    return store.capabilities
  return [
    {
      profileId: 'default-pi',
      kind: 'pi',
      label: 'Pi · Lead',
      available: true,
      defaultModel: 'claude-sonnet-4-5',
      models: [
        { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', reasoningEfforts: ['low', 'medium', 'high'] },
        { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex (Endpoint)', reasoningEfforts: ['low', 'medium', 'high'] },
      ],
    },
  ]
})

const currentExecutor = computed(() =>
  executorList.value.find(e => e.profileId === selectedProfileId.value) ?? executorList.value[0],
)

const availableEfforts = computed(() => {
  const modelObj = currentExecutor.value?.models.find(m => m.id === selectedModel.value)
  return modelObj?.reasoningEfforts?.length ? modelObj.reasoningEfforts : ['low', 'medium', 'high']
})

watch(visible, (open) => {
  if (!open)
    return
  void store.refreshCapabilities()
  selectedProfileId.value = store.activeSession?.executorProfileId || executorList.value[0]?.profileId || 'default-pi'
  selectedModel.value = store.activeSession?.model || currentExecutor.value?.defaultModel || currentExecutor.value?.models[0]?.id || ''
  selectedEffort.value = store.activeSession?.reasoningEffort || 'medium'
})

function pickExecutor(profileId: string): void {
  selectedProfileId.value = profileId
  const exec = executorList.value.find(e => e.profileId === profileId)
  selectedModel.value = exec?.defaultModel || exec?.models[0]?.id || ''
}

async function applyConfig(): Promise<void> {
  if (saving.value)
    return
  saving.value = true
  try {
    await store.configureActiveSession({
      executorProfileId: selectedProfileId.value,
      ...(selectedModel.value ? { model: selectedModel.value } : {}),
      reasoningEffort: selectedEffort.value,
    })
    store.modelConfigOpen = false
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <TxDrawer
    v-model:visible="visible"
    direction="bottom"
    size="74%"
    surface="refraction"
    :title="t('modelConfig.title')"
    :show-footer="false"
    :close-label="t('scanner.close')"
  >
    <div
      class="flex flex-col gap-4 pb-5"
      style="padding-bottom: calc(20px + var(--tx-safe-bottom));"
      data-testid="model-config-sheet"
    >
      <p class="text-xs text-tx-subtle m-0 leading-relaxed">
        {{ t('modelConfig.invariantNote') }}
      </p>

      <section class="space-y-2">
        <div class="text-xs font-semibold text-tx-subtle">
          {{ t('modelConfig.executorLabel') }}
        </div>
        <div class="space-y-1.5">
          <button
            v-for="exec in executorList"
            :key="exec.profileId"
            type="button"
            :disabled="!exec.available"
            class="w-full min-h-[48px] px-3.5 py-2 rounded-xl border-0 text-left flex items-center justify-between gap-2 cursor-pointer tm-pressable"
            :class="[
              !exec.available ? 'opacity-50 cursor-not-allowed bg-tx-recessed' : '',
              selectedProfileId === exec.profileId ? 'bg-tx-base ring-tx-strong text-tx-primary' : 'bg-tx-recessed text-tx-regular',
            ]"
            @click="pickExecutor(exec.profileId)"
          >
            <div class="min-w-0">
              <div class="text-xs font-semibold truncate">
                {{ exec.label }}
              </div>
              <div class="text-[11px] font-mono text-tx-subtle truncate">
                {{ exec.available ? exec.profileId : (exec.unavailableReason || t('modelConfig.unavailable')) }}
              </div>
            </div>
            <TxTag
              :label="exec.available ? t('modelConfig.ready') : t('modelConfig.unavailable')"
              :color="exec.available ? 'var(--tx-color-success)' : 'var(--tx-color-danger)'"
              variant="soft"
              size="sm"
              pill
            />
          </button>
        </div>
      </section>

      <section v-if="currentExecutor?.models?.length" class="space-y-2">
        <div class="text-xs font-semibold text-tx-subtle">
          {{ t('modelConfig.modelLabel') }}
        </div>
        <div class="space-y-1.5">
          <button
            v-for="model in currentExecutor.models"
            :key="model.id"
            type="button"
            class="w-full min-h-[44px] px-3.5 py-2 rounded-xl border-0 text-left flex items-center justify-between text-xs cursor-pointer tm-pressable"
            :class="selectedModel === model.id ? 'bg-tx-base ring-tx-strong text-tx-primary font-semibold' : 'bg-tx-recessed text-tx-regular'"
            @click="selectedModel = model.id"
          >
            <span class="truncate">{{ model.label }}</span>
            <span v-if="selectedModel === model.id" class="i-carbon-checkmark text-tx-brand" aria-hidden="true" />
          </button>
        </div>
      </section>

      <section class="space-y-2">
        <div class="text-xs font-semibold text-tx-subtle">
          {{ t('modelConfig.effortLabel') }}
        </div>
        <div class="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-tx-recessed">
          <button
            v-for="effort in availableEfforts"
            :key="effort"
            type="button"
            class="min-h-[44px] rounded-xl text-xs font-medium border-0 cursor-pointer tm-pressable capitalize"
            :class="selectedEffort === effort ? 'bg-tx-base text-tx-primary ring-tx-line font-semibold' : 'bg-transparent text-tx-subtle'"
            @click="selectedEffort = effort"
          >
            {{ effort }}
          </button>
        </div>
      </section>

      <TxButton variant="primary" size="lg" block :loading="saving" data-testid="model-config-apply" @click="applyConfig">
        {{ t('modelConfig.apply') }}
      </TxButton>
    </div>
  </TxDrawer>
</template>
