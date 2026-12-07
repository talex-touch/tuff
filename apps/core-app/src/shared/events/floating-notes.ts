import { defineEvent } from '@talex-touch/utils/transport/event/builder'

export interface FloatingNoteSummary {
  readonly id: string
  readonly fileName: string
  readonly title: string
  readonly excerpt: string
  readonly updatedAt: number
  readonly mtimeMs: number
  readonly byteLength: number
}

export interface FloatingNoteDocument extends FloatingNoteSummary {
  readonly content: string
}

export interface FloatingNoteCreateRequest {
  title?: string
  content?: string
}

export interface FloatingNoteSaveRequest {
  id: string
  content: string
  expectedMtimeMs?: number
  force?: boolean
}

export type FloatingNoteSaveResponse =
  | {
      readonly ok: true
      readonly note: FloatingNoteDocument
    }
  | {
      readonly ok: false
      readonly conflict: true
      readonly currentMtimeMs: number
      readonly diskContent: string
    }
  | {
      readonly ok: false
      readonly conflict?: false
      readonly reason: string
    }

export interface FloatingNoteSearchResult {
  readonly note: FloatingNoteSummary
  readonly snippet: string
  readonly score: number
}

export interface FloatingNotesWindowState {
  readonly visible: boolean
  readonly pinned: boolean
  readonly notesDir: string
  readonly activeNoteId: string | null
  readonly hasUnsavedDraft: boolean
}

export interface FloatingNotesShowRequest {
  noteId?: string
  createTitle?: string
  searchQuery?: string
}

export interface FloatingNotesDraftStateUpdate {
  dirty: boolean
  activeNoteId?: string | null
}

export interface FloatingNotesQuitGuardPromptPayload {
  reason: 'cmd-q' | 'window-close'
  activeNoteId: string | null
}

export const floatingNotesListEvent = defineEvent('floating-notes')
  .module('notes')
  .event('list')
  .define<void, FloatingNoteSummary[]>()

export const floatingNotesReadEvent = defineEvent('floating-notes')
  .module('notes')
  .event('read')
  .define<{ id: string }, FloatingNoteDocument | null>()

export const floatingNotesCreateEvent = defineEvent('floating-notes')
  .module('notes')
  .event('create')
  .define<FloatingNoteCreateRequest | undefined, FloatingNoteDocument>()

export const floatingNotesSaveEvent = defineEvent('floating-notes')
  .module('notes')
  .event('save')
  .define<FloatingNoteSaveRequest, FloatingNoteSaveResponse>()

export const floatingNotesDeleteEvent = defineEvent('floating-notes')
  .module('notes')
  .event('delete')
  .define<{ id: string }, { ok: boolean }>()

export const floatingNotesSearchEvent = defineEvent('floating-notes')
  .module('notes')
  .event('search')
  .define<{ query: string }, FloatingNoteSearchResult[]>()

export const floatingNotesShowEvent = defineEvent('floating-notes')
  .module('window')
  .event('show')
  .define<FloatingNotesShowRequest | undefined, FloatingNotesWindowState>()

export const floatingNotesHideEvent = defineEvent('floating-notes')
  .module('window')
  .event('hide')
  .define<void, void>()

export const floatingNotesSetPinnedEvent = defineEvent('floating-notes')
  .module('window')
  .event('set-pinned')
  .define<{ pinned: boolean }, FloatingNotesWindowState>()

export const floatingNotesGetStateEvent = defineEvent('floating-notes')
  .module('window')
  .event('get-state')
  .define<void, FloatingNotesWindowState>()

export const floatingNotesSetDraftStateEvent = defineEvent('floating-notes')
  .module('draft')
  .event('set-state')
  .define<FloatingNotesDraftStateUpdate, void>()

export const floatingNotesStatePushEvent = defineEvent('floating-notes')
  .module('window')
  .event('state-push')
  .define<FloatingNotesWindowState, void>()

export const floatingNotesFocusNoteEvent = defineEvent('floating-notes')
  .module('window')
  .event('focus-note')
  .define<{ noteId?: string; searchQuery?: string }, void>()

export const floatingNotesQuitGuardPromptEvent = defineEvent('floating-notes')
  .module('quit-guard')
  .event('prompt')
  .define<FloatingNotesQuitGuardPromptPayload, void>()
