<script setup lang="ts">
import type { DiffLine, DiffSummaryPayload } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(defineProps<{
  diff: DiffSummaryPayload
  defaultExpanded?: boolean
  showWorktreeActions?: boolean
}>(), {
  defaultExpanded: false,
  showWorktreeActions: false,
})

const emit = defineEmits<{
  'load-file': [filePath: string]
  'comment-line': [payload: { filePath: string, lineNumber: number | null, comment: string }]
  'merge-back': []
  'discard': []
}>()

const { t } = useI18n()
const expanded = ref(props.defaultExpanded)
const selectedFileIdx = ref(0)
const commentingLine = ref<{ filePath: string, lineNumber: number | null, preview: string } | null>(null)
const lineCommentDraft = ref('')

const activeFile = computed(() => props.diff.files[selectedFileIdx.value] ?? props.diff.files[0])

function toggleExpanded(): void {
  expanded.value = !expanded.value
  if (expanded.value && activeFile.value && activeFile.value.lines.length === 0)
    emit('load-file', activeFile.value.path)
}

watch(selectedFileIdx, () => {
  commentingLine.value = null
  lineCommentDraft.value = ''
  if (expanded.value && activeFile.value && activeFile.value.lines.length === 0)
    emit('load-file', activeFile.value.path)
})

function openLineComment(line: DiffLine): void {
  if (!activeFile.value || line.type === 'hunk')
    return
  commentingLine.value = {
    filePath: activeFile.value.path,
    lineNumber: line.newLine ?? line.oldLine ?? null,
    preview: line.content.trim().slice(0, 80),
  }
  lineCommentDraft.value = ''
}

function submitLineComment(): void {
  if (!commentingLine.value || !lineCommentDraft.value.trim())
    return
  emit('comment-line', {
    filePath: commentingLine.value.filePath,
    lineNumber: commentingLine.value.lineNumber,
    comment: lineCommentDraft.value.trim(),
  })
  commentingLine.value = null
  lineCommentDraft.value = ''
}
</script>

<template>
  <section class="tm-surface-card overflow-hidden" data-testid="mobile-diff-card" data-no-edge-swipe="true">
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

        <div v-if="activeFile.lines.length === 0" class="px-3 py-4 text-center">
          <TxButton variant="ghost" size="sm" data-testid="diff-load-file-btn" @click="emit('load-file', activeFile.path)">
            {{ t('diff.loadFile') }}
          </TxButton>
        </div>

        <div v-else class="overflow-x-auto py-1 font-mono text-[11.5px] leading-[1.55]">
          <div
            v-for="(line, i) in activeFile.lines"
            :key="`${activeFile.path}-${i}`"
            class="flex items-start px-3 whitespace-pre"
            :style="line.type === 'add'
              ? { backgroundColor: 'var(--tm-diff-add-bg)', color: 'var(--tm-diff-add-ink)' }
              : line.type === 'del'
                ? { backgroundColor: 'var(--tm-diff-del-bg)', color: 'var(--tm-diff-del-ink)' }
                : undefined"
            :class="[
              line.type === 'hunk' ? 'text-tx-subtle bg-tx-recessed py-0.5' : line.type === 'context' ? 'text-tx-regular' : '',
              line.type !== 'hunk' ? 'cursor-pointer' : '',
            ]"
            :data-testid="`diff-line-${i}`"
            @click="openLineComment(line)"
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

        <!-- Inline line-level comment -> steer box (L086) -->
        <div
          v-if="commentingLine"
          class="px-3 py-2.5 border-t border-tx-subtle bg-tx-base space-y-2"
          data-testid="diff-inline-comment-box"
        >
          <div class="text-[11px] font-mono text-tx-subtle truncate">
            {{ commentingLine.filePath }}<span v-if="commentingLine.lineNumber">:{{ commentingLine.lineNumber }}</span>
          </div>
          <TxInput
            v-model="lineCommentDraft"
            :placeholder="t('diff.commentPlaceholder')"
            data-testid="diff-inline-comment-input"
          />
          <div class="flex justify-end gap-1.5">
            <TxButton variant="ghost" size="sm" @click="commentingLine = null">
              {{ t('newSession.cancel') }}
            </TxButton>
            <TxButton
              variant="warning"
              size="sm"
              :disabled="!lineCommentDraft.trim()"
              data-testid="diff-inline-comment-submit"
              @click="submitLineComment"
            >
              {{ t('diff.sendReviewSteer') }}
            </TxButton>
          </div>
        </div>

        <!-- Biometric-gated Worktree Merge Back / Discard controls (L086) -->
        <div
          v-if="showWorktreeActions"
          class="px-3 py-2 border-t border-tx-subtle bg-tx-recessed flex items-center justify-end gap-2"
        >
          <TxButton variant="danger" plain size="sm" data-testid="diff-discard-btn" @click="emit('discard')">
            {{ t('diff.discardWorktree') }}
          </TxButton>
          <TxButton variant="primary" size="sm" data-testid="diff-merge-btn" @click="emit('merge-back')">
            <span class="i-carbon-locked mr-1 text-xs" aria-hidden="true" />
            {{ t('diff.mergeBack') }}
          </TxButton>
        </div>
      </div>
    </div>
  </section>
</template>
