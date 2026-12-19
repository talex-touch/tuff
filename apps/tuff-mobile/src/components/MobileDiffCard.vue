<script setup lang="ts">
import type { DiffSummaryPayload } from '@/protocol/types'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(defineProps<{
  diff: DiffSummaryPayload
  defaultExpanded?: boolean
}>(), {
  defaultExpanded: false,
})

const { t } = useI18n()
const expanded = ref(props.defaultExpanded)
const selectedFileIdx = ref(0)

const activeFile = computed(() => props.diff.files[selectedFileIdx.value] ?? props.diff.files[0])

function toggleExpanded(): void {
  expanded.value = !expanded.value
}
</script>

<template>
  <section class="tm-surface-card overflow-hidden" data-testid="mobile-diff-card">
    <button
      type="button"
      class="w-full min-h-[48px] px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-left bg-transparent border-0 cursor-pointer tm-pressable tm-hover-surface"
      :aria-expanded="expanded"
      @click="toggleExpanded"
    >
      <div class="flex items-center gap-2.5 min-w-0 flex-1">
        <span class="w-7 h-7 rounded-lg bg-tx-recessed flex items-center justify-center shrink-0 text-tx-primary">
          <span class="i-carbon-compare text-sm" aria-hidden="true" />
        </span>
        <div class="min-w-0 flex-1">
          <div class="text-sm font-semibold text-tx-primary truncate">
            {{ diff.title }}
          </div>
          <div class="text-xs text-tx-subtle flex items-center gap-1.5 mt-0.5 min-w-0">
            <span class="shrink-0">
              {{ diff.files.length === 1 ? t('stream.diffFileSingle') : t('stream.diffFiles', { count: diff.files.length }) }}
            </span>
            <span v-if="diff.branch" class="font-mono opacity-80 truncate min-w-0">· {{ diff.branch }}</span>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-1.5 shrink-0">
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-mono font-medium bg-tx-recessed">
          <span class="text-tx-success">+{{ diff.additions }}</span>
          <span class="text-tx-danger">-{{ diff.deletions }}</span>
        </span>
        <span
          class="text-tx-subtle text-sm transition-transform duration-150"
          :class="expanded ? 'i-carbon-chevron-up' : 'i-carbon-chevron-down'"
          aria-hidden="true"
        />
      </div>
    </button>

    <div v-if="expanded" class="border-t border-tx-subtle">
      <!-- File selector pills when multiple files changed -->
      <div
        v-if="diff.files.length > 1"
        class="flex items-center gap-1.5 px-3 py-2 overflow-x-auto bg-tx-recessed border-b border-tx-subtle"
      >
        <button
          v-for="(file, idx) in diff.files"
          :key="file.path"
          type="button"
          class="shrink-0 min-h-[44px] px-3 py-1 rounded-full text-xs font-mono border-0 cursor-pointer flex items-center gap-1.5 tm-pressable"
          :class="idx === selectedFileIdx
            ? 'bg-tx-base text-tx-primary ring-tx-strong font-medium'
            : 'bg-transparent text-tx-subtle'"
          @click="selectedFileIdx = idx"
        >
          <span class="truncate max-w-[170px]">{{ file.path.split('/').pop() }}</span>
          <span class="text-tx-success">+{{ file.additions }}</span>
          <span class="text-tx-danger">-{{ file.deletions }}</span>
        </button>
      </div>

      <!-- Active file header + unified diff hunk lines -->
      <div v-if="activeFile" class="bg-tx-canvas">
        <div class="px-3 py-1.5 flex items-center justify-between gap-2 border-b border-tx-subtle text-xs">
          <span class="font-mono text-tx-regular truncate min-w-0">{{ activeFile.path }}</span>
          <TxTag
            :label="activeFile.status"
            size="sm"
            variant="soft"
            pill
            :color="activeFile.status === 'added' ? 'var(--tx-color-success)' : activeFile.status === 'deleted' ? 'var(--tx-color-danger)' : 'var(--tx-color-primary)'"
          />
        </div>

        <div class="overflow-x-auto py-1 font-mono text-[11.5px] leading-[1.55]">
          <div
            v-for="(line, i) in activeFile.lines"
            :key="`${activeFile.path}-${i}`"
            class="flex items-start px-3 whitespace-pre"
            :style="line.type === 'add'
              ? { backgroundColor: 'var(--tm-diff-add-bg)', color: 'var(--tm-diff-add-ink)' }
              : line.type === 'del'
                ? { backgroundColor: 'var(--tm-diff-del-bg)', color: 'var(--tm-diff-del-ink)' }
                : undefined"
            :class="line.type === 'hunk' ? 'text-tx-subtle bg-tx-recessed py-0.5' : line.type === 'context' ? 'text-tx-regular' : ''"
          >
            <span class="w-8 shrink-0 select-none text-right pr-2 opacity-55">
              {{ line.type === 'hunk' ? '' : (line.newLine ?? line.oldLine ?? '') }}
            </span>
            <span class="w-4 shrink-0 select-none opacity-80">
              {{ line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'hunk' ? '' : ' ' }}
            </span>
            <span class="flex-1">{{ line.content }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
