import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'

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

export const floatingNotesListEvent = defineRawEvent<void, FloatingNoteSummary[]>(
  'floating-notes:list'
)

export const floatingNotesReadEvent = defineRawEvent<{ id: string }, FloatingNoteDocument | null>(
  'floating-notes:read'
)

export const floatingNotesCreateEvent = defineRawEvent<
  FloatingNoteCreateRequest | undefined,
  FloatingNoteDocument
>('floating-notes:create')

export const floatingNotesSaveEvent = defineRawEvent<
  FloatingNoteSaveRequest,
  FloatingNoteSaveResponse
>('floating-notes:save')

export const floatingNotesDeleteEvent = defineRawEvent<{ id: string }, { ok: boolean }>(
  'floating-notes:delete'
)

export const floatingNotesSearchEvent = defineRawEvent<
  { query: string },
  FloatingNoteSearchResult[]
>('floating-notes:search')

export const floatingNotesShowEvent = defineRawEvent<
  FloatingNotesShowRequest | undefined,
  FloatingNotesWindowState
>('floating-notes:window:show')

export const floatingNotesHideEvent = defineRawEvent<void, void>('floating-notes:window:hide')

export const floatingNotesSetPinnedEvent = defineRawEvent<
  { pinned: boolean },
  FloatingNotesWindowState
>('floating-notes:window:set-pinned')

export const floatingNotesGetStateEvent = defineRawEvent<void, FloatingNotesWindowState>(
  'floating-notes:window:get-state'
)

export const floatingNotesSetDraftStateEvent = defineRawEvent<FloatingNotesDraftStateUpdate, void>(
  'floating-notes:draft:set-state'
)

export const floatingNotesStatePushEvent = defineRawEvent<FloatingNotesWindowState, void>(
  'floating-notes:window:state-push'
)

export const floatingNotesFocusNoteEvent = defineRawEvent<
  { noteId?: string; searchQuery?: string },
  void
>('floating-notes:window:focus-note')

export const floatingNotesQuitGuardPromptEvent = defineRawEvent<
  FloatingNotesQuitGuardPromptPayload,
  void
>('floating-notes:quit-guard:prompt')
