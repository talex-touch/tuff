<script setup lang="ts">
import type { SessionExecutor } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useCompanionStore } from '@/stores/companion'

const store = useCompanionStore()
const router = useRouter()
const { t } = useI18n()

const visible = computed({
  get: () => store.newSessionOpen,
  set: (v: boolean) => { store.newSessionOpen = v },
})

const executorOptions = computed(() => {
  if (store.capabilities.length > 0) {
    return store.capabilities.map(cap => ({
      profileId: cap.profileId,
      label: cap.label as SessionExecutor,
      available: cap.available,
      models: cap.models,
      defaultModel: cap.defaultModel,
    }))
  }
  return [
    { profileId: 'default-pi', label: 'Pi · Lead' as SessionExecutor, available: true, models: [], defaultModel: undefined },
    { profileId: 'profile:cli:claude', label: 'Claude Code' as SessionExecutor, available: true, models: [], defaultModel: undefined },
    { profileId: 'profile:cli:codex', label: 'Codex' as SessionExecutor, available: true, models: [], defaultModel: undefined },
  ]
})

const selectedProfileId = ref('default-pi')
const selectedModel = ref('')
const selectedProjectId = ref('')
const isolatedWorktree = ref(false)
const title = ref('')
const branch = ref('')
const prompt = ref('')
const creating = ref(false)

const currentExec = computed(() =>
  executorOptions.value.find(e => e.profileId === selectedProfileId.value) ?? executorOptions.value[0],
)

watch(visible, (open) => {
  if (!open)
    return
  void store.refreshCapabilities()
  void store.refreshProjects()
  if (!selectedProjectId.value && store.projects[0])
    selectedProjectId.value = store.projects[0].id
})

function pickExecutor(profileId: string): void {
  selectedProfileId.value = profileId
  const exec = executorOptions.value.find(e => e.profileId === profileId)
  selectedModel.value = exec?.defaultModel || exec?.models[0]?.id || ''
}

async function submit(): Promise<void> {
  if (creating.value)
    return
  creating.value = true
  try {
    const exec = currentExec.value
    const created = await store.createSession({
      executor: (exec?.label ?? 'Pi · Lead') as SessionExecutor,
      executorProfileId: exec?.profileId,
      model: selectedModel.value || undefined,
      projectId: selectedProjectId.value || undefined,
      workspaceStrategy: isolatedWorktree.value ? 'new_worktree' : 'reuse',
      title: title.value.trim() || undefined,
      branch: branch.value.trim() || undefined,
      prompt: prompt.value.trim() || undefined,
    })
    title.value = ''
    branch.value = ''
    prompt.value = ''
    isolatedWorktree.value = false
    store.newSessionOpen = false
    if (created)
      await router.push({ name: 'session', params: { id: created.id } })
  }
  finally {
    creating.value = false
  }
}
</script>

<template>
  <TxDrawer
    v-model:visible="visible"
    direction="bottom"
    size="80%"
    surface="refraction"
    :title="t('newSession.title')"
    :show-footer="false"
    :close-label="t('newSession.cancel')"
  >
    <div
      class="flex flex-col gap-4 pb-5"
      style="padding-bottom: calc(20px + var(--tx-safe-bottom));"
    >
      <div>
        <div class="text-xs font-semibold text-tx-subtle mb-2">
          {{ t('newSession.executorLabel') }}
        </div>
        <div class="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-tx-recessed">
          <button
            v-for="item in executorOptions"
            :key="item.profileId"
            type="button"
            :disabled="!item.available"
            class="min-h-[44px] rounded-xl text-xs font-medium border-0 cursor-pointer tm-pressable"
            :class="[
              !item.available ? 'opacity-45 cursor-not-allowed' : '',
              selectedProfileId === item.profileId
                ? 'bg-tx-base text-tx-primary ring-tx-line font-semibold'
                : 'bg-transparent text-tx-subtle',
            ]"
            @click="pickExecutor(item.profileId)"
          >
            {{ item.label }}
          </button>
        </div>
      </div>

      <div v-if="store.projects.length > 0">
        <div class="text-xs font-semibold text-tx-subtle mb-1.5">
          {{ t('newSession.projectLabel') }}
        </div>
        <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <button
            v-for="proj in store.projects"
            :key="proj.id"
            type="button"
            class="shrink-0 min-h-[38px] px-3 rounded-xl border-0 text-xs font-medium cursor-pointer"
            :class="selectedProjectId === proj.id ? 'bg-tx-base ring-tx-strong text-tx-primary' : 'bg-tx-recessed text-tx-subtle'"
            @click="selectedProjectId = proj.id"
          >
            {{ proj.name }}
          </button>
        </div>
      </div>

      <div class="tm-surface-recessed px-3.5 py-2.5 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-semibold text-tx-primary">
            {{ t('newSession.worktreeLabel') }}
          </div>
          <div class="text-[11px] text-tx-subtle">
            {{ t('newSession.worktreeHint') }}
          </div>
        </div>
        <TxSwitch v-model="isolatedWorktree" size="small" :aria-label="t('newSession.worktreeLabel')" />
      </div>

      <div>
        <label class="block text-xs font-semibold text-tx-subtle mb-1.5">
          {{ t('newSession.titleLabel') }}
        </label>
        <TxInput v-model="title" :placeholder="t('newSession.titlePlaceholder')" />
      </div>

      <div>
        <label class="block text-xs font-semibold text-tx-subtle mb-1.5">
          {{ t('newSession.branchLabel') }}
        </label>
        <TxInput v-model="branch" :placeholder="t('newSession.branchPlaceholder')" />
      </div>

      <div>
        <label class="block text-xs font-semibold text-tx-subtle mb-1.5">
          {{ t('newSession.promptLabel') }}
        </label>
        <textarea
          v-model="prompt"
          rows="3"
          :placeholder="t('newSession.promptPlaceholder')"
          class="w-full rounded-2xl bg-tx-recessed ring-tx-line border-0 p-3 text-[16px] text-tx-primary placeholder:text-tx-muted resize-none outline-none"
        />
      </div>

      <div class="grid grid-cols-2 gap-2.5 pt-1">
        <TxButton variant="ghost" size="lg" block @click="store.newSessionOpen = false">
          {{ t('newSession.cancel') }}
        </TxButton>
        <TxButton variant="primary" size="lg" block :loading="creating" @click="submit">
          {{ t('newSession.create') }}
        </TxButton>
      </div>
    </div>
  </TxDrawer>
</template>
