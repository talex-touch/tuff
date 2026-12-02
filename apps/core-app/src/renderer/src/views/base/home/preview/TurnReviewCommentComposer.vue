<script lang="ts" name="TurnReviewCommentComposer" setup>
import type { DiffLineRangeSelection } from './git-turn-review'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { formatLineRangeAnchor } from './git-turn-review'

const props = withDefaults(
  defineProps<{
    selection: DiffLineRangeSelection
    initialBody?: string
    submitLabel?: string
    cancelLabel?: string
    placeholder?: string
  }>(),
  {
    initialBody: '',
    submitLabel: 'Add comment',
    cancelLabel: 'Cancel',
    placeholder:
      'Write a review comment for this line range… (⌘/Ctrl + Enter to add, Esc to cancel)'
  }
)

const emit = defineEmits<{
  (event: 'submit', body: string): void
  (event: 'cancel'): void
}>()

const body = ref(props.initialBody)
const textareaRef = ref<HTMLTextAreaElement | null>(null)

const anchorLabel = computed(() =>
  formatLineRangeAnchor(props.selection, { includeSideSuffix: true })
)
const canSubmit = computed(() => body.value.trim().length > 0)

watch(
  () => [
    props.selection.filePath,
    props.selection.side,
    props.selection.startLine,
    props.selection.endLine
  ],
  () => {
    void nextTick(() => {
      textareaRef.value?.focus()
    })
  }
)

onMounted(() => {
  void nextTick(() => {
    textareaRef.value?.focus()
  })
})

function handleSubmit(): void {
  const clean = body.value.trim()
  if (!clean) return
  emit('submit', clean)
  body.value = ''
}

function handleCancel(): void {
  body.value = ''
  emit('cancel')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    handleCancel()
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    handleSubmit()
  }
}
</script>

<template>
  <div
    class="TurnReviewComposer"
    data-testid="turn-review-composer"
    role="region"
    :aria-label="`Comment on ${anchorLabel}`"
  >
    <div class="TurnReviewComposer-Head">
      <span class="TurnReviewComposer-Anchor">
        <span class="i-ri-chat-new-line" aria-hidden="true" />
        <code>{{ anchorLabel }}</code>
      </span>
      <span class="TurnReviewComposer-Hint">Shift+Click to extend · Esc to cancel</span>
    </div>

    <textarea
      ref="textareaRef"
      v-model="body"
      class="TurnReviewComposer-Input"
      rows="2"
      data-testid="turn-review-composer-input"
      :placeholder="placeholder"
      :aria-label="`Review comment for ${anchorLabel}`"
      @keydown="onKeydown"
    />

    <div class="TurnReviewComposer-Actions">
      <button
        type="button"
        class="TurnReviewComposer-Btn"
        data-testid="turn-review-composer-cancel"
        @click="handleCancel"
      >
        {{ cancelLabel }}
      </button>
      <button
        type="button"
        class="TurnReviewComposer-Btn is-primary"
        data-testid="turn-review-composer-submit"
        :disabled="!canSubmit"
        @click="handleSubmit"
      >
        <span class="i-ri-add-line" aria-hidden="true" />
        <span>{{ submitLabel }}</span>
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.TurnReviewComposer {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 4px 8px;
  padding: 8px;
  border: 1px solid var(--shell-primary-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface);
  font-family: var(--shell-font-sans);
  white-space: normal;
}

.TurnReviewComposer-Head {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  justify-content: space-between;
}

.TurnReviewComposer-Anchor {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
  padding: 1px 6px;
  border-radius: var(--shell-radius-full);
  background: var(--shell-primary-soft);
  color: var(--shell-primary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);

  code {
    overflow: hidden;
    font-family: var(--shell-font-mono);
    font-size: var(--shell-fs-caption);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.TurnReviewComposer-Hint {
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-caption);
}

.TurnReviewComposer-Input {
  width: 100%;
  min-height: 48px;
  max-height: 140px;
  padding: 6px 8px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-bg);
  color: var(--shell-text-primary);
  font-family: var(--shell-font-sans);
  font-size: var(--shell-fs-sm);
  line-height: 1.5;
  resize: vertical;
  box-sizing: border-box;

  &::placeholder {
    color: var(--shell-text-muted);
  }

  &:focus-visible {
    border-color: var(--shell-primary);
    outline: 2px solid var(--shell-primary-soft);
    outline-offset: 0;
  }
}

.TurnReviewComposer-Actions {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: flex-end;
}

.TurnReviewComposer-Btn {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-bg);
  color: var(--shell-text-primary);
  font-family: var(--shell-font-sans);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--shell-surface-2);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }

  &.is-primary {
    border-color: var(--shell-primary);
    background: var(--shell-primary);
    color: var(--shell-on-primary);

    &:hover:not(:disabled) {
      opacity: 0.92;
    }
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}
</style>
