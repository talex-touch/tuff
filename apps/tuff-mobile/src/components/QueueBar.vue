<script setup lang="ts">
import type { CompanionQueueItem } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxTag } from '@talex-touch/tuffex/tag'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  items: CompanionQueueItem[]
}>()

const emit = defineEmits<{
  edit: [payload: { queuedRunId: string, text: string }]
  cancel: [queuedRunId: string]
  reorder: [payload: { queuedRunId: string, beforeRunId: string | null }]
  promote: [queuedRunId: string]
}>()

const { t } = useI18n()
const expanded = ref(false)
const editingId = ref<string | null>(null)
const editDraft = ref('')

function startEdit(item: CompanionQueueItem): void {
  editingId.value = item.id
  editDraft.value = item.text
}

function saveEdit(item: CompanionQueueItem): void {
  const clean = editDraft.value.trim()
  if (clean && clean !== item.text) {
    emit('edit', { queuedRunId: item.id, text: clean })
  }
  editingId.value = null
  editDraft.value = ''
}

function moveUp(index: number): void {
  if (index <= 0)
    return
  const item = props.items[index]
  const prev = props.items[index - 1]
  if (item && prev)
    emit('reorder', { queuedRunId: item.id, beforeRunId: prev.id })
}
</script>

<template>
  <section
    v-if="items.length > 0"
    class="px-3 pt-1.5 pb-1 bg-tx-base border-t border-tx-subtle"
    data-testid="mobile-queue-bar"
  >
    <button
      type="button"
      class="w-full min-h-[44px] px-2.5 py-1.5 rounded-xl bg-tx-recessed border-0 flex items-center justify-between gap-2 text-left cursor-pointer tm-pressable"
      :aria-expanded="expanded"
      data-testid="queue-bar-toggle"
      @click="expanded = !expanded"
    >
      <div class="flex items-center gap-2 min-w-0">
        <span class="i-carbon-list text-sm text-tx-brand shrink-0" aria-hidden="true" />
        <span class="text-xs font-semibold text-tx-primary truncate">
          {{ t('queue.barTitle', { count: items.length }) }}
        </span>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <TxTag :label="String(items.length)" variant="soft" size="sm" pill color="var(--tx-color-primary)" />
        <span :class="expanded ? 'i-carbon-chevron-down' : 'i-carbon-chevron-up'" class="text-xs text-tx-subtle" aria-hidden="true" />
      </div>
    </button>

    <div v-if="expanded" class="mt-2 space-y-1.5 max-h-[190px] overflow-y-auto pb-1">
      <article
        v-for="(item, idx) in items"
        :key="item.id"
        class="tm-surface-recessed px-3 py-2 space-y-2"
        :data-testid="`queue-item-${item.id}`"
      >
        <div v-if="editingId === item.id" class="space-y-1.5">
          <textarea
            v-model="editDraft"
            rows="2"
            class="w-full rounded-xl bg-tx-base ring-tx-line border-0 px-2.5 py-2 text-xs text-tx-primary resize-none outline-none"
            data-testid="queue-edit-input"
          />
          <div class="flex justify-end gap-1.5">
            <TxButton variant="ghost" size="sm" @click="editingId = null">
              {{ t('newSession.cancel') }}
            </TxButton>
            <TxButton variant="primary" size="sm" data-testid="queue-edit-save" @click="saveEdit(item)">
              {{ t('queue.save') }}
            </TxButton>
          </div>
        </div>

        <template v-else>
          <p class="text-xs text-tx-primary m-0 leading-snug break-words">
            <span class="font-mono text-tx-subtle mr-1">#{{ idx + 1 }}</span>{{ item.text }}
          </p>
          <div class="flex items-center justify-between gap-1.5">
            <div class="flex items-center gap-1">
              <button
                v-if="idx > 0"
                type="button"
                class="min-h-[36px] px-2 rounded-lg bg-tx-base ring-tx-line border-0 text-[11px] text-tx-subtle cursor-pointer"
                :aria-label="t('queue.moveUp')"
                @click="moveUp(idx)"
              >
                <span class="i-carbon-arrow-up text-xs" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="min-h-[36px] px-2.5 rounded-lg bg-tx-base ring-tx-line border-0 text-[11px] text-tx-regular cursor-pointer"
                @click="startEdit(item)"
              >
                {{ t('queue.edit') }}
              </button>
              <button
                type="button"
                class="min-h-[36px] px-2.5 rounded-lg bg-tx-base ring-tx-line border-0 text-[11px] text-tx-danger cursor-pointer"
                @click="emit('cancel', item.id)"
              >
                {{ t('queue.cancel') }}
              </button>
            </div>
            <TxButton
              variant="warning"
              size="sm"
              round
              :data-testid="`queue-promote-${item.id}`"
              @click="emit('promote', item.id)"
            >
              {{ t('queue.promoteSteer') }}
            </TxButton>
          </div>
        </template>
      </article>
    </div>
  </section>
</template>
