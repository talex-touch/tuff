<script setup lang="ts">
import type { SessionExecutor } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxInput } from '@talex-touch/tuffex/input'
import { computed, ref } from 'vue'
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

const EXECUTORS: SessionExecutor[] = ['Pi · Lead', 'Claude Code', 'Codex']
const executor = ref<SessionExecutor>('Claude Code')
const title = ref('')
const branch = ref('')
const prompt = ref('')
const creating = ref(false)

async function submit(): Promise<void> {
  if (creating.value)
    return
  creating.value = true
  try {
    const created = await store.createSession({
      executor: executor.value,
      title: title.value.trim() || undefined,
      branch: branch.value.trim() || undefined,
      prompt: prompt.value.trim() || undefined,
    })
    title.value = ''
    branch.value = ''
    prompt.value = ''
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
    size="72%"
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
            v-for="item in EXECUTORS"
            :key="item"
            type="button"
            class="min-h-[44px] rounded-xl text-xs font-medium border-0 cursor-pointer tm-pressable"
            :class="executor === item
              ? 'bg-tx-base text-tx-primary ring-tx-line font-semibold'
              : 'bg-transparent text-tx-subtle'"
            @click="executor = item"
          >
            {{ item }}
          </button>
        </div>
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
