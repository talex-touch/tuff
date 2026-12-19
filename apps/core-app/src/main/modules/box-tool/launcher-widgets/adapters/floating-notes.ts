import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter,
  LauncherWidgetListItem
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  FloatingNotesShowRequest,
  FloatingNoteSummary
} from '../../../../../shared/events/floating-notes'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'

const NOTES_PAGE_SIZE = 2
const NOTES_MAX_TRACKED = 8
const MASKED_PLACEHOLDER = '••••••'

export interface FloatingNotesBackend {
  listNotes: () => Promise<FloatingNoteSummary[]>
  showWindow: (request?: FloatingNotesShowRequest) => Promise<unknown>
}

export interface FloatingNotesAdapterDeps {
  backend?: FloatingNotesBackend
  now?: () => number
}

function createDefaultFloatingNotesBackend(): FloatingNotesBackend {
  return {
    async listNotes() {
      const { floatingNotesModule } = await import('../../../floating-notes')
      return await floatingNotesModule.listNotes()
    },
    async showWindow(request) {
      const { floatingNotesModule } = await import('../../../floating-notes')
      return await floatingNotesModule.showWindow(request)
    }
  }
}

function formatRelativeAge(updatedAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAt) / 1000))
  if (diffSec < 60) return 'now'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return `${days}d`
}

export function createFloatingNotesAdapter(
  deps: FloatingNotesAdapterDeps = {}
): LauncherWidgetAdapter<'floating-notes'> {
  const backend = deps.backend ?? createDefaultFloatingNotesBackend()
  const now = deps.now ?? Date.now

  return defineLauncherWidget({
    widgetType: 'floating-notes',
    async readSnapshot(ctx) {
      const timestamp = now()
      let notes: FloatingNoteSummary[]
      try {
        notes = (await backend.listNotes()).slice(0, NOTES_MAX_TRACKED)
      } catch {
        return createStatusWidgetSnapshot({
          cardId: ctx.cardId,
          widgetType: 'floating-notes',
          source: 'builtin',
          status: 'degraded',
          reasonCode: 'FLOATING_NOTES_READ_FAILED',
          reasonMessageKey: 'corebox.widgets.degraded.notesReadFailed',
          ctaActionId: 'open-notes-window',
          ctaLabelKey: 'corebox.widgets.actions.openNotesWindow',
          updatedAt: timestamp
        })
      }

      if (notes.length === 0) {
        return {
          cardId: ctx.cardId,
          widgetType: 'floating-notes',
          status: 'empty',
          updatedAt: timestamp,
          pageIndex: 0,
          pageCount: 1,
          body: {
            kind: 'list',
            items: [],
            emptyMessageKey: 'corebox.widgets.body.noItems'
          },
          primaryAction: {
            id: 'new-note',
            labelKey: 'corebox.widgets.actions.newNote'
          },
          actions: [
            {
              id: 'new-note',
              labelKey: 'corebox.widgets.actions.newNote',
              icon: 'i-ri-file-add-line'
            },
            {
              id: 'open-notes-window',
              labelKey: 'corebox.widgets.actions.openNotesWindow',
              icon: 'i-ri-sticky-note-line'
            }
          ]
        }
      }

      const pageCount = Math.max(1, Math.ceil(notes.length / NOTES_PAGE_SIZE))
      const safePage = ((Math.floor(ctx.pageIndex) % pageCount) + pageCount) % pageCount
      const pageNotes = notes.slice(
        safePage * NOTES_PAGE_SIZE,
        safePage * NOTES_PAGE_SIZE + NOTES_PAGE_SIZE
      )

      const items: LauncherWidgetListItem[] = pageNotes.map((note) => ({
        id: note.id,
        title: ctx.maskTitles ? MASKED_PLACEHOLDER : note.title || note.id,
        ...(ctx.maskTitles
          ? { maskedTitleKey: 'corebox.widgets.labels.maskedNote' }
          : note.excerpt
            ? { subtitle: note.excerpt.slice(0, 120) }
            : {}),
        metaText: formatRelativeAge(note.updatedAt, timestamp),
        icon: 'i-ri-sticky-note-line',
        actionId: 'open-note',
        actionPayload: { noteId: note.id }
      }))

      const first = pageNotes[0]!
      const actions: LauncherWidgetActionDescriptor[] = [
        ...pageNotes.map((note, idx) => ({
          id: 'open-note',
          labelKey: 'corebox.widgets.actions.openNote',
          ...(ctx.maskTitles
            ? { label: `#${safePage * NOTES_PAGE_SIZE + idx + 1}` }
            : { label: note.title.slice(0, 80) }),
          icon: 'i-ri-sticky-note-line',
          payload: { noteId: note.id }
        })),
        {
          id: 'new-note',
          labelKey: 'corebox.widgets.actions.newNote',
          icon: 'i-ri-file-add-line'
        },
        {
          id: 'open-notes-window',
          labelKey: 'corebox.widgets.actions.openNotesWindow',
          icon: 'i-ri-external-link-line'
        }
      ]

      return {
        cardId: ctx.cardId,
        widgetType: 'floating-notes',
        status: 'ready',
        updatedAt: timestamp,
        pageIndex: safePage,
        pageCount,
        body: {
          kind: 'list',
          items
        },
        primaryAction: {
          id: 'open-note',
          labelKey: 'corebox.widgets.actions.openNote',
          payload: { noteId: first.id }
        },
        actions
      }
    },
    async invokeAction(_ctx, actionId, payload) {
      try {
        if (actionId === 'open-note') {
          const noteId = typeof payload?.noteId === 'string' ? payload.noteId.trim() : ''
          await backend.showWindow(noteId ? { noteId } : undefined)
          return { ok: true, closeCoreBox: true }
        }
        if (actionId === 'new-note') {
          await backend.showWindow({ createTitle: '' })
          return { ok: true, closeCoreBox: true }
        }
        if (actionId === 'open-notes-window') {
          await backend.showWindow()
          return { ok: true, closeCoreBox: true }
        }
        return {
          ok: false,
          code: 'ACTION_UNAVAILABLE',
          messageKey: 'corebox.widgets.feedback.actionUnavailable'
        }
      } catch {
        return {
          ok: false,
          code: 'FLOATING_NOTES_ACTION_FAILED',
          messageKey: 'corebox.widgets.feedback.actionFailed'
        }
      }
    }
  })
}
