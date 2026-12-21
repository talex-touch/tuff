<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCompanionStore } from '@/stores/companion'

const store = useCompanionStore()
const { t } = useI18n()

const visible = computed({
  get: () => store.quickCaptureOpen,
  set: (v: boolean) => { store.quickCaptureOpen = v },
})

const QUICK_TAGS = ['idea', 'todo', 'bug', 'follow-up']
const noteText = ref('')
const selectedTags = ref<string[]>(['idea'])
const linkSession = ref(true)
const saving = ref(false)

function toggleTag(tag: string): void {
  if (selectedTags.value.includes(tag))
    selectedTags.value = selectedTags.value.filter(item => item !== tag)
  else
    selectedTags.value = [...selectedTags.value, tag]
}

async function saveNote(): Promise<void> {
  if (!noteText.value.trim() || saving.value)
    return
  saving.value = true
  try {
    await store.captureQuickNote(noteText.value, selectedTags.value, linkSession.value)
    noteText.value = ''
  }
  finally {
    saving.value = false
  }
}

function formatTime(ts: number): string {
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000))
  if (diffMin < 1)
    return 'now'
  if (diffMin < 60)
    return `${diffMin}m`
  return `${Math.round(diffMin / 60)}h`
}
</script>

<template>
  <TxDrawer
    v-model:visible="visible"
    direction="bottom"
    size="78%"
    surface="refraction"
    :title="t('capture.title')"
    :show-footer="false"
    :close-label="t('scanner.close')"
  >
    <div
      class="flex flex-col gap-4 pb-4"
      style="padding-bottom: calc(16px + var(--tx-safe-bottom));"
      data-testid="quick-capture-sheet"
    >
      <textarea
        v-model="noteText"
        rows="4"
        :placeholder="t('capture.placeholder')"
        class="w-full rounded-2xl bg-tx-recessed ring-tx-line border-0 p-3.5 text-[16px] leading-relaxed text-tx-primary placeholder:text-tx-muted resize-none outline-none"
        data-testid="quick-capture-input"
      />

      <!-- Quick tags -->
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-xs text-tx-subtle">{{ t('capture.tagsLabel') }}</span>
        <button
          v-for="tag in QUICK_TAGS"
          :key="tag"
          type="button"
          class="min-h-[44px] min-w-[44px] px-3.5 py-1 rounded-full text-xs font-medium border-0 cursor-pointer tm-pressable"
          :class="selectedTags.includes(tag)
            ? 'bg-tx-primary-soft text-tx-brand ring-tx-line'
            : 'bg-tx-recessed text-tx-subtle'"
          @click="toggleTag(tag)"
        >
          #{{ tag }}
        </button>
      </div>

      <!-- Link session toggle + submit -->
      <div class="flex items-center justify-between gap-3 pt-1">
        <div class="flex items-center gap-2 min-w-0">
          <TxSwitch v-model="linkSession" size="small" :aria-label="t('capture.linkSession')" />
          <span class="text-xs text-tx-regular truncate">{{ t('capture.linkSession') }}</span>
        </div>

        <TxButton
          variant="primary"
          size="md"
          round
          :loading="saving"
          :disabled="!noteText.trim()"
          data-testid="quick-capture-save-btn"
          @click="saveNote"
        >
          {{ t('capture.save') }}
        </TxButton>
      </div>

      <!-- Recent Captures -->
      <div class="pt-3 border-t border-tx-subtle">
        <div class="text-xs font-semibold text-tx-subtle mb-2.5">
          {{ t('capture.recentTitle') }}
        </div>

        <div v-if="store.quickNotes.length === 0" class="text-xs text-tx-subtle py-4 text-center">
          {{ t('capture.emptyRecent') }}
        </div>

        <div v-else class="space-y-2">
          <article
            v-for="note in store.quickNotes"
            :key="note.id"
            class="tm-surface-recessed px-3.5 py-2.5"
            data-testid="quick-capture-item"
          >
            <p class="text-sm text-tx-primary m-0 leading-snug">
              {{ note.text }}
            </p>
            <div class="mt-2 flex items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-1">
                <span
                  v-for="tag in note.tags"
                  :key="tag"
                  class="text-[11px] font-mono text-tx-subtle"
                >
                  #{{ tag }}
                </span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <TxTag :label="t('capture.syncedBadge')" color="var(--tx-color-success)" variant="soft" size="sm" pill />
                <span class="text-[11px] text-tx-subtle font-mono">{{ formatTime(note.createdAt) }}</span>
              </div>
            </div>
          </article>
        </div>
      </div>
    </div>
  </TxDrawer>
</template>
