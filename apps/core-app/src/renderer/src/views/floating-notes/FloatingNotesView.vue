<script setup lang="ts">
import type {
  FloatingNoteDocument,
  FloatingNotesQuitGuardPromptPayload,
  FloatingNotesWindowState,
  FloatingNoteSummary
} from '../../../../shared/events/floating-notes'
import { TxButton } from '@talex-touch/tuffex/button'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  floatingNotesCreateEvent,
  floatingNotesDeleteEvent,
  floatingNotesFocusNoteEvent,
  floatingNotesGetStateEvent,
  floatingNotesHideEvent,
  floatingNotesListEvent,
  floatingNotesQuitGuardPromptEvent,
  floatingNotesReadEvent,
  floatingNotesSaveEvent,
  floatingNotesSetDraftStateEvent,
  floatingNotesSetPinnedEvent,
  floatingNotesStatePushEvent
} from '../../../../shared/events/floating-notes'
import { parseSafeMarkdownBlocks } from './markdown-preview'

const AUTOSAVE_DELAY_MS = 350

const { t } = useI18n()
const transport = useTuffTransport()

const notes = ref<FloatingNoteSummary[]>([])
const activeNote = ref<FloatingNoteDocument | null>(null)
const draftContent = ref('')
const searchQuery = ref('')
const pinned = ref(false)
const showPreview = ref(false)
const sidebarOpen = ref(true)
const saveStatus = ref<'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error'>('idle')
const conflictState = ref<{ currentMtimeMs: number; diskContent: string } | null>(null)
const quitGuardNotice = ref<string | null>(null)
const loading = ref(true)

let autosaveTimer: ReturnType<typeof setTimeout> | null = null
const disposers: Array<() => void> = []

const filteredNotes = computed(() => {
  const needle = searchQuery.value.trim().toLowerCase()
  if (!needle) return notes.value
  return notes.value.filter(
    (note) =>
      note.title.toLowerCase().includes(needle) ||
      note.excerpt.toLowerCase().includes(needle) ||
      note.fileName.toLowerCase().includes(needle)
  )
})

const previewBlocks = computed(() => parseSafeMarkdownBlocks(draftContent.value))

const statusLabel = computed(() => {
  switch (saveStatus.value) {
    case 'saving':
      return t('floatingNotes.status.saving')
    case 'dirty':
      return t('floatingNotes.status.unsaved')
    case 'conflict':
      return t('floatingNotes.status.conflict')
    case 'error':
      return t('floatingNotes.status.error')
    case 'saved':
      return t('floatingNotes.status.saved')
    default:
      return ''
  }
})

function clearAutosaveTimer(): void {
  if (autosaveTimer !== null) {
    clearTimeout(autosaveTimer)
    autosaveTimer = null
  }
}

function reportDraftDirty(dirty: boolean): void {
  void transport
    .send(floatingNotesSetDraftStateEvent, {
      dirty,
      activeNoteId: activeNote.value?.id ?? null
    })
    .catch(() => undefined)
}

async function refreshNotesList(selectNoteId?: string): Promise<void> {
  const list = await transport.send(floatingNotesListEvent, undefined)
  notes.value = Array.isArray(list) ? list : []

  const targetId = selectNoteId ?? activeNote.value?.id ?? notes.value[0]?.id
  if (targetId) {
    await openNote(targetId)
  } else {
    activeNote.value = null
    draftContent.value = ''
    saveStatus.value = 'idle'
    reportDraftDirty(false)
  }
}

async function openNote(id: string): Promise<void> {
  if (saveStatus.value === 'dirty' && activeNote.value && activeNote.value.id !== id) {
    await persistDraft(false)
  }
  clearAutosaveTimer()
  const doc = await transport.send(floatingNotesReadEvent, { id })
  if (!doc) return
  activeNote.value = doc
  draftContent.value = doc.content
  conflictState.value = null
  quitGuardNotice.value = null
  saveStatus.value = 'saved'
  reportDraftDirty(false)
}

async function handleCreateNote(): Promise<void> {
  if (saveStatus.value === 'dirty' && activeNote.value) {
    await persistDraft(false)
  }
  const created = await transport.send(floatingNotesCreateEvent, {})
  if (!created) return
  activeNote.value = created
  draftContent.value = created.content
  conflictState.value = null
  quitGuardNotice.value = null
  saveStatus.value = 'saved'
  reportDraftDirty(false)
  const list = await transport.send(floatingNotesListEvent, undefined)
  notes.value = Array.isArray(list) ? list : notes.value
}

async function handleDeleteActiveNote(): Promise<void> {
  const current = activeNote.value
  if (!current) return
  clearAutosaveTimer()
  const res = await transport.send(floatingNotesDeleteEvent, { id: current.id })
  if (!res?.ok) return
  activeNote.value = null
  draftContent.value = ''
  conflictState.value = null
  reportDraftDirty(false)
  await refreshNotesList()
}

async function persistDraft(force: boolean): Promise<void> {
  const current = activeNote.value
  if (!current) return
  clearAutosaveTimer()
  saveStatus.value = 'saving'

  try {
    const response = await transport.send(floatingNotesSaveEvent, {
      id: current.id,
      content: draftContent.value,
      expectedMtimeMs: current.mtimeMs,
      force
    })
    if (response.ok) {
      activeNote.value = response.note
      conflictState.value = null
      quitGuardNotice.value = null
      saveStatus.value = 'saved'
      reportDraftDirty(false)
      const list = await transport.send(floatingNotesListEvent, undefined)
      if (Array.isArray(list)) {
        notes.value = list
      }
      return
    }
    if (response.conflict) {
      conflictState.value = {
        currentMtimeMs: response.currentMtimeMs,
        diskContent: response.diskContent
      }
      saveStatus.value = 'conflict'
      reportDraftDirty(true)
      return
    }
    saveStatus.value = 'error'
    reportDraftDirty(true)
  } catch {
    saveStatus.value = 'error'
    reportDraftDirty(true)
  }
}

function handleDraftInput(event: Event): void {
  const target = event.target as HTMLTextAreaElement | null
  if (!target) return
  draftContent.value = target.value
  quitGuardNotice.value = null
  if (!activeNote.value) return

  saveStatus.value = 'dirty'
  reportDraftDirty(true)
  clearAutosaveTimer()
  autosaveTimer = setTimeout(() => {
    void persistDraft(false)
  }, AUTOSAVE_DELAY_MS)
}

async function handleReloadFromDisk(): Promise<void> {
  if (!activeNote.value) return
  conflictState.value = null
  await openNote(activeNote.value.id)
}

async function handleForceOverwrite(): Promise<void> {
  await persistDraft(true)
}

async function handleTogglePin(): Promise<void> {
  const next = await transport.send(floatingNotesSetPinnedEvent, { pinned: !pinned.value })
  if (next) {
    pinned.value = next.pinned
  }
}

function handleHideWindow(): void {
  void transport.send(floatingNotesHideEvent, undefined).catch(() => undefined)
}

function handleKeydown(event: KeyboardEvent): void {
  const primary = event.metaKey || event.ctrlKey
  if (!primary) return
  const key = event.key.toLowerCase()
  if (key === 's') {
    event.preventDefault()
    void persistDraft(false)
  } else if (key === 'n') {
    event.preventDefault()
    void handleCreateNote()
  } else if (key === 'p' && event.shiftKey) {
    event.preventDefault()
    void handleTogglePin()
  } else if (key === 'p') {
    event.preventDefault()
    showPreview.value = !showPreview.value
  }
}

function applyWindowState(state: FloatingNotesWindowState | null | undefined): void {
  if (!state) return
  pinned.value = state.pinned
}

function handleBeforeUnload(event: BeforeUnloadEvent): void {
  if (saveStatus.value === 'dirty' || saveStatus.value === 'conflict') {
    event.preventDefault()
    event.returnValue = ''
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('beforeunload', handleBeforeUnload)

  disposers.push(
    transport.on(floatingNotesStatePushEvent, (state) => {
      applyWindowState(state)
    }),
    transport.on(floatingNotesFocusNoteEvent, (payload) => {
      if (typeof payload?.searchQuery === 'string') {
        searchQuery.value = payload.searchQuery
      }
      if (payload?.noteId) {
        void refreshNotesList(payload.noteId)
      }
    }),
    transport.on(
      floatingNotesQuitGuardPromptEvent,
      (payload: FloatingNotesQuitGuardPromptPayload) => {
        quitGuardNotice.value =
          payload.reason === 'cmd-q'
            ? t('floatingNotes.quitGuard.cmdQBlocked')
            : t('floatingNotes.quitGuard.closeBlocked')
      }
    )
  )

  try {
    const state = await transport.send(floatingNotesGetStateEvent, undefined)
    applyWindowState(state)
    await refreshNotesList(state?.activeNoteId ?? undefined)
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  clearAutosaveTimer()
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('beforeunload', handleBeforeUnload)
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
})
</script>

<template>
  <section class="FloatingNotes" :aria-label="t('floatingNotes.title')">
    <header class="FloatingNotes-Header">
      <div class="FloatingNotes-HeaderLeft">
        <TxButton
          size="sm"
          variant="ghost"
          :aria-label="t('floatingNotes.actions.toggleSidebar')"
          :aria-pressed="sidebarOpen"
          @click="sidebarOpen = !sidebarOpen"
        >
          <span class="i-ri-side-bar-line" aria-hidden="true" />
        </TxButton>
        <h1 class="FloatingNotes-Title">{{ t('floatingNotes.title') }}</h1>
        <span v-if="statusLabel" class="FloatingNotes-Status" :data-status="saveStatus">
          {{ statusLabel }}
        </span>
      </div>

      <div class="FloatingNotes-HeaderActions">
        <TxButton size="sm" variant="ghost" @click="handleCreateNote">
          {{ t('floatingNotes.actions.newNote') }}
        </TxButton>
        <TxButton
          size="sm"
          variant="ghost"
          :aria-pressed="showPreview"
          @click="showPreview = !showPreview"
        >
          {{ showPreview ? t('floatingNotes.actions.edit') : t('floatingNotes.actions.preview') }}
        </TxButton>
        <TxButton
          size="sm"
          :variant="pinned ? 'primary' : 'ghost'"
          :aria-pressed="pinned"
          @click="handleTogglePin"
        >
          {{ pinned ? t('floatingNotes.actions.pinned') : t('floatingNotes.actions.pin') }}
        </TxButton>
        <TxButton
          size="sm"
          variant="ghost"
          :aria-label="t('floatingNotes.actions.close')"
          @click="handleHideWindow"
        >
          <span class="i-ri-close-line" aria-hidden="true" />
        </TxButton>
      </div>
    </header>

    <div
      v-if="quitGuardNotice"
      class="FloatingNotes-Banner FloatingNotes-Banner--warn"
      role="alert"
    >
      <span>{{ quitGuardNotice }}</span>
      <TxButton size="sm" variant="primary" @click="persistDraft(false)">
        {{ t('floatingNotes.actions.saveNow') }}
      </TxButton>
    </div>

    <div
      v-if="conflictState"
      class="FloatingNotes-Banner FloatingNotes-Banner--conflict"
      role="alert"
    >
      <span>{{ t('floatingNotes.conflict.message') }}</span>
      <div class="FloatingNotes-BannerActions">
        <TxButton size="sm" variant="ghost" @click="handleReloadFromDisk">
          {{ t('floatingNotes.conflict.reloadDisk') }}
        </TxButton>
        <TxButton size="sm" variant="primary" @click="handleForceOverwrite">
          {{ t('floatingNotes.conflict.overwrite') }}
        </TxButton>
      </div>
    </div>

    <div class="FloatingNotes-Body">
      <aside v-if="sidebarOpen" class="FloatingNotes-Sidebar">
        <div class="FloatingNotes-SearchWrap">
          <input
            v-model="searchQuery"
            type="search"
            class="FloatingNotes-Search"
            :placeholder="t('floatingNotes.searchPlaceholder')"
            :aria-label="t('floatingNotes.searchPlaceholder')"
          />
        </div>

        <ul v-if="filteredNotes.length > 0" class="FloatingNotes-List" role="listbox">
          <li v-for="item in filteredNotes" :key="item.id">
            <button
              type="button"
              class="FloatingNotes-ListItem"
              :class="{ 'is-active': activeNote?.id === item.id }"
              :aria-selected="activeNote?.id === item.id"
              @click="openNote(item.id)"
            >
              <span class="FloatingNotes-ItemTitle">{{ item.title }}</span>
              <span class="FloatingNotes-ItemExcerpt">{{ item.excerpt || item.fileName }}</span>
            </button>
          </li>
        </ul>

        <p v-else-if="!loading" class="FloatingNotes-EmptyList">
          {{ t('floatingNotes.emptyList') }}
        </p>
      </aside>

      <main class="FloatingNotes-EditorPane">
        <template v-if="activeNote">
          <textarea
            v-if="!showPreview"
            :value="draftContent"
            class="FloatingNotes-Textarea"
            :placeholder="t('floatingNotes.editorPlaceholder')"
            :aria-label="t('floatingNotes.editorPlaceholder')"
            spellcheck="false"
            @input="handleDraftInput"
          />

          <article v-else class="FloatingNotes-Preview">
            <template v-for="(block, index) in previewBlocks" :key="index">
              <hr v-if="block.kind === 'hr'" class="FloatingNotes-PreviewHr" />
              <pre
                v-else-if="block.kind === 'code-block'"
                class="FloatingNotes-PreviewCode"
              ><code>{{ block.code }}</code></pre>
              <component
                :is="
                  block.kind === 'heading'
                    ? `h${block.level}`
                    : block.kind === 'blockquote'
                      ? 'blockquote'
                      : block.kind === 'list-item'
                        ? 'li'
                        : 'p'
                "
                v-else
                class="FloatingNotes-PreviewBlock"
                :data-kind="block.kind"
              >
                <template v-for="(inline, inlineIndex) in block.inlines" :key="inlineIndex">
                  <strong v-if="inline.kind === 'strong'">{{ inline.text }}</strong>
                  <em v-else-if="inline.kind === 'em'">{{ inline.text }}</em>
                  <code v-else-if="inline.kind === 'code'" class="FloatingNotes-InlineCode">{{
                    inline.text
                  }}</code>
                  <a
                    v-else-if="inline.kind === 'link'"
                    :href="inline.href"
                    target="_blank"
                    rel="noopener noreferrer"
                    >{{ inline.text }}</a
                  >
                  <template v-else>{{ inline.text }}</template>
                </template>
              </component>
            </template>
          </article>

          <footer class="FloatingNotes-Footer">
            <span class="FloatingNotes-FileMeta">{{ activeNote.fileName }}</span>
            <TxButton size="sm" variant="ghost" @click="handleDeleteActiveNote">
              {{ t('floatingNotes.actions.delete') }}
            </TxButton>
          </footer>
        </template>

        <div v-else-if="!loading" class="FloatingNotes-EmptyEditor">
          <p>{{ t('floatingNotes.emptyEditor') }}</p>
          <TxButton size="sm" variant="primary" @click="handleCreateNote">
            {{ t('floatingNotes.actions.newNote') }}
          </TxButton>
        </div>
      </main>
    </div>
  </section>
</template>

<style scoped lang="scss">
.FloatingNotes {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: var(--tx-bg-color, #16181d);
  color: var(--tx-text-color-primary, #f1f5f9);
  font-size: 13px;
}

.FloatingNotes-Header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 10px 76px;
  border-bottom: 1px solid var(--tx-border-color-lighter, rgba(255, 255, 255, 0.08));
  -webkit-app-region: drag;
}

.FloatingNotes-HeaderLeft,
.FloatingNotes-HeaderActions {
  display: flex;
  align-items: center;
  gap: 6px;
  -webkit-app-region: no-drag;
}

.FloatingNotes-Title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.FloatingNotes-Status {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #94a3b8);

  &[data-status='conflict'],
  &[data-status='error'] {
    color: var(--tx-color-danger, #f87171);
  }

  &[data-status='dirty'] {
    color: var(--tx-color-warning, #fbbf24);
  }
}

.FloatingNotes-Banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  font-size: 12px;
  border-bottom: 1px solid var(--tx-border-color-lighter, rgba(255, 255, 255, 0.08));

  &--warn {
    background: var(--tx-color-warning-light-9, rgba(251, 191, 36, 0.14));
  }

  &--conflict {
    background: var(--tx-color-danger-light-9, rgba(248, 113, 113, 0.14));
  }
}

.FloatingNotes-BannerActions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.FloatingNotes-Body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
}

.FloatingNotes-Sidebar {
  display: flex;
  flex-direction: column;
  width: 210px;
  flex: 0 0 210px;
  border-right: 1px solid var(--tx-border-color-lighter, rgba(255, 255, 255, 0.08));
  min-height: 0;
}

.FloatingNotes-SearchWrap {
  padding: 8px;
}

.FloatingNotes-Search {
  width: 100%;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--tx-border-color, rgba(255, 255, 255, 0.12));
  background: var(--tx-fill-color-lighter, rgba(255, 255, 255, 0.04));
  color: inherit;
  font-size: 13px;
  box-sizing: border-box;
}

.FloatingNotes-List {
  list-style: none;
  margin: 0;
  padding: 0 6px 8px;
  overflow-y: auto;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.FloatingNotes-ListItem {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;

  &:hover,
  &.is-active {
    background: var(--tx-fill-color, rgba(255, 255, 255, 0.08));
  }
}

.FloatingNotes-ItemTitle {
  font-weight: 500;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.FloatingNotes-ItemExcerpt {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #94a3b8);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.FloatingNotes-EmptyList {
  padding: 12px;
  color: var(--tx-text-color-secondary, #94a3b8);
  font-size: 12px;
}

.FloatingNotes-EditorPane {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.FloatingNotes-Textarea {
  flex: 1 1 auto;
  width: 100%;
  resize: none;
  border: 0;
  outline: none;
  padding: 14px 16px;
  background: transparent;
  color: inherit;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 13px;
  line-height: 1.6;
  box-sizing: border-box;
}

.FloatingNotes-Preview {
  flex: 1 1 auto;
  padding: 14px 16px;
  overflow-y: auto;
  line-height: 1.6;
}

.FloatingNotes-PreviewCode {
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--tx-fill-color-darker, rgba(0, 0, 0, 0.25));
  overflow-x: auto;
}

.FloatingNotes-InlineCode {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--tx-fill-color-darker, rgba(0, 0, 0, 0.25));
}

.FloatingNotes-Footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-top: 1px solid var(--tx-border-color-lighter, rgba(255, 255, 255, 0.08));
}

.FloatingNotes-FileMeta {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #94a3b8);
}

.FloatingNotes-EmptyEditor {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--tx-text-color-secondary, #94a3b8);
}
</style>
