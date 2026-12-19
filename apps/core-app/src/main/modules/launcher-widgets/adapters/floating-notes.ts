import type {
  LauncherWidgetActionDescriptor,
  LauncherWidgetAdapter,
  LauncherWidgetListItem
} from '@talex-touch/utils/core-box/launcher-widgets'
import type {
  FloatingNotesShowRequest,
  FloatingNoteSummary
} from '../../../../shared/events/floating-notes'
import {
  createStatusWidgetSnapshot,
  defineLauncherWidget
} from '@talex-touch/utils/core-box/launcher-widgets'
import { buildScopedActionId, extractScopedActionSuffix, sanitizeInlineText } from '../text-utils'

const NOTES_PAGE_SIZE = 2
const NOTES_MAX_TRACKED = 8
const MASKED_PLACEHOLDER = '••••••'

export interface FloatingNotesBackend {
  listNotes: () => Promise<FloatingNoteSummary[]>
  listRecentNotes?: (limit: number) => Promise<FloatingNoteSummary[]>
  showWindow: (request?: FloatingNotesShowRequest) => Promise<unknown>
}

export interface FloatingNotesAdapterDeps {
  backend?: FloatingNotesBackend
  now?: () => number
}

function createDefaultFloatingNotesBackend(): FloatingNotesBackend {
  return {
    async listNotes() {
      const { floatingNotesModule } = await import('../../floating-notes')
      return await floatingNotesModule.listNotes()
    },
    async listRecentNotes(limit) {
      const { floatingNotesModule } = await import('../../floating-notes')
      return await floatingNotesModule.listRecentNotes(limit)
    },
    async showWindow(request) {
      const { floatingNotesModule } = await import('../../floating-notes')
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
        notes = backend.listRecentNotes
          ? (await backend.listRecentNotes(NOTES_MAX_TRACKED)).slice(0, NOTES_MAX_TRACKED)
          : (await backend.listNotes()).slice(0, NOTES_MAX_TRACKED)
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

      const items: LauncherWidgetListItem[] = pageNotes.map((note, idx) => {
        const safeId =
          sanitizeInlineText(note.id, 120) || `note-${safePage * NOTES_PAGE_SIZE + idx + 1}`
        const safeTitle = sanitizeInlineText(note.title, 120) || safeId
        const safeExcerpt = sanitizeInlineText(note.excerpt, 120)
        const actionId = buildScopedActionId('open-note', note.id, safePage * NOTES_PAGE_SIZE + idx)
        return {
          id: safeId,
          title: ctx.maskTitles ? MASKED_PLACEHOLDER : safeTitle,
          ...(ctx.maskTitles
            ? { maskedTitleKey: 'corebox.widgets.labels.maskedNote' }
            : safeExcerpt
              ? { subtitle: safeExcerpt }
              : {}),
          metaText: formatRelativeAge(note.updatedAt, timestamp),
          icon: 'i-ri-sticky-note-line',
          actionId,
          actionPayload: { noteId: note.id }
        }
      })

      const first = pageNotes[0]!
      const firstActionId = buildScopedActionId('open-note', first.id, safePage * NOTES_PAGE_SIZE)
      const actions: LauncherWidgetActionDescriptor[] = [
        ...pageNotes.map((note, idx) => {
          const fallbackNumber = `#${safePage * NOTES_PAGE_SIZE + idx + 1}`
          const actionLabel = ctx.maskTitles
            ? fallbackNumber
            : sanitizeInlineText(note.title, 80) ||
              sanitizeInlineText(note.id, 80) ||
              fallbackNumber
          return {
            id: buildScopedActionId('open-note', note.id, safePage * NOTES_PAGE_SIZE + idx),
            labelKey: 'corebox.widgets.actions.openNote',
            label: actionLabel,
            icon: 'i-ri-sticky-note-line',
            payload: { noteId: note.id }
          }
        }),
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
          id: firstActionId,
          labelKey: 'corebox.widgets.actions.openNote',
          payload: { noteId: first.id }
        },
        actions
      }
    },
    async invokeAction(_ctx, actionId, payload) {
      try {
        const openNoteSuffix = extractScopedActionSuffix(actionId, 'open-note')
        if (openNoteSuffix !== null) {
          const noteId =
            typeof payload?.noteId === 'string' && payload.noteId.trim()
              ? payload.noteId.trim()
              : openNoteSuffix.trim()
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
