<script lang="ts" name="TurnReviewCommentsTray" setup>
import type { TurnReviewComment } from './git-turn-review'
import { computed, ref } from 'vue'
import { formatLineRangeAnchor } from './git-turn-review'

const props = withDefaults(
  defineProps<{
    comments: TurnReviewComment[]
    sending?: boolean
    activeFilePath?: string
  }>(),
  {
    sending: false,
    activeFilePath: ''
  }
)

const emit = defineEmits<{
  (event: 'edit', id: string, body: string): void
  (event: 'delete', id: string): void
  (event: 'clear'): void
  (event: 'send'): void
  (event: 'select-comment', comment: TurnReviewComment): void
}>()

const editingId = ref<string | null>(null)
const editDraft = ref('')

const sendLabel = computed(() => {
  const n = props.comments.length
  return n === 1 ? 'Send 1 comment to AI' : `Send ${n} comments to AI`
})

function startEdit(comment: TurnReviewComment): void {
  editingId.value = comment.id
  editDraft.value = comment.body
}

function cancelEdit(): void {
  editingId.value = null
  editDraft.value = ''
}

function saveEdit(id: string): void {
  const clean = editDraft.value.trim()
  if (!clean) return
  emit('edit', id, clean)
  cancelEdit()
}

function onEditKeydown(event: KeyboardEvent, id: string): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelEdit()
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    saveEdit(id)
  }
}
</script>

<template>
  <section
    v-if="comments.length > 0"
    class="TurnReviewTray"
    data-testid="turn-review-comments-tray"
    aria-label="Pending review comments"
  >
    <div class="TurnReviewTray-Head">
      <span class="TurnReviewTray-Title">
        <span class="i-ri-chat-3-line" aria-hidden="true" />
        <span>Review comments</span>
        <span class="TurnReviewTray-Badge" data-testid="turn-review-pending-count">
          {{ comments.length }}
        </span>
      </span>
      <div class="TurnReviewTray-HeadActions">
        <button
          type="button"
          class="TurnReviewTray-TextBtn"
          data-testid="turn-review-clear-all"
          :disabled="sending"
          @click="emit('clear')"
        >
          Clear
        </button>
        <button
          type="button"
          class="TurnReviewTray-SendBtn"
          data-testid="turn-review-send-all"
          :disabled="sending"
          @click="emit('send')"
        >
          <span class="i-ri-send-plane-2-line" aria-hidden="true" />
          <span>{{ sendLabel }}</span>
        </button>
      </div>
    </div>

    <ul class="TurnReviewTray-List">
      <li
        v-for="comment in comments"
        :key="comment.id"
        class="TurnReviewTray-Item"
        :class="{ 'is-current-file': activeFilePath === comment.filePath }"
        :data-comment-id="comment.id"
      >
        <div class="TurnReviewTray-ItemHead">
          <button
            type="button"
            class="TurnReviewTray-AnchorBtn"
            :title="formatLineRangeAnchor(comment, { includeSideSuffix: true })"
            @click="emit('select-comment', comment)"
          >
            <code>{{ formatLineRangeAnchor(comment, { includeSideSuffix: true }) }}</code>
          </button>
          <div class="TurnReviewTray-ItemActions">
            <button
              v-if="editingId !== comment.id"
              type="button"
              class="TurnReviewTray-IconBtn"
              aria-label="Edit comment"
              title="Edit comment"
              data-testid="turn-review-comment-edit"
              @click="startEdit(comment)"
            >
              <span class="i-ri-edit-line" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="TurnReviewTray-IconBtn is-danger"
              aria-label="Delete comment"
              title="Delete comment"
              data-testid="turn-review-comment-delete"
              @click="emit('delete', comment.id)"
            >
              <span class="i-ri-delete-bin-6-line" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div v-if="editingId === comment.id" class="TurnReviewTray-EditBox">
          <textarea
            v-model="editDraft"
            class="TurnReviewTray-EditInput"
            rows="2"
            data-testid="turn-review-comment-edit-input"
            aria-label="Edit review comment"
            @keydown="onEditKeydown($event, comment.id)"
          />
          <div class="TurnReviewTray-EditActions">
            <button type="button" class="TurnReviewTray-MiniBtn" @click="cancelEdit">Cancel</button>
            <button
              type="button"
              class="TurnReviewTray-MiniBtn is-primary"
              data-testid="turn-review-comment-edit-save"
              :disabled="!editDraft.trim()"
              @click="saveEdit(comment.id)"
            >
              Save
            </button>
          </div>
        </div>
        <p v-else class="TurnReviewTray-Body">{{ comment.body }}</p>
      </li>
    </ul>
  </section>
</template>

<style lang="scss" scoped>
.TurnReviewTray {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  padding: 8px 10px;
  border-top: 1px solid var(--shell-primary-border);
  background: var(--shell-surface);
}

.TurnReviewTray-Head {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  justify-content: space-between;
}

.TurnReviewTray-Title {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-semibold);
}

.TurnReviewTray-Badge {
  padding: 0 6px;
  border-radius: var(--shell-radius-full);
  background: var(--shell-primary-soft);
  color: var(--shell-primary);
  font-size: var(--shell-fs-caption);
  font-variant-numeric: tabular-nums;
}

.TurnReviewTray-HeadActions {
  display: inline-flex;
  gap: 6px;
  align-items: center;
}

.TurnReviewTray-TextBtn {
  height: 24px;
  padding: 0 7px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-bg);
  color: var(--shell-text-secondary);
  font: inherit;
  font-size: var(--shell-fs-caption);
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}

.TurnReviewTray-SendBtn {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--shell-primary);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-primary);
  color: var(--shell-on-primary);
  font: inherit;
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  cursor: pointer;

  &:hover:not(:disabled) {
    opacity: 0.92;
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}

.TurnReviewTray-List {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
  overscroll-behavior: contain;
}

.TurnReviewTray-Item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-bg);

  &.is-current-file {
    border-color: var(--shell-primary-border);
  }
}

.TurnReviewTray-ItemHead {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: space-between;
}

.TurnReviewTray-AnchorBtn {
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--shell-primary);
  font-family: var(--shell-font-mono);
  font-size: var(--shell-fs-caption);
  text-align: left;
  cursor: pointer;

  code {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &:hover {
    text-decoration: underline;
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    border-radius: 3px;
  }
}

.TurnReviewTray-ItemActions {
  display: inline-flex;
  flex: none;
  gap: 2px;
  align-items: center;
}

.TurnReviewTray-IconBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--shell-text-muted);
  font-size: 12px;
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &.is-danger:hover {
    color: var(--shell-danger);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
  }
}

.TurnReviewTray-Body {
  margin: 0;
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}

.TurnReviewTray-EditBox {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.TurnReviewTray-EditInput {
  width: 100%;
  padding: 5px 7px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface);
  color: var(--shell-text-primary);
  font: inherit;
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
  resize: vertical;
  box-sizing: border-box;

  &:focus-visible {
    border-color: var(--shell-primary);
    outline: 2px solid var(--shell-primary-soft);
  }
}

.TurnReviewTray-EditActions {
  display: flex;
  gap: 4px;
  justify-content: flex-end;
}

.TurnReviewTray-MiniBtn {
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-bg);
  color: var(--shell-text-primary);
  font: inherit;
  font-size: var(--shell-fs-caption);
  cursor: pointer;

  &.is-primary {
    border-color: var(--shell-primary);
    background: var(--shell-primary);
    color: var(--shell-on-primary);
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}
</style>
