import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  TuffAction,
  TuffItem,
  TuffQuery,
  TuffSearchResult
} from '@talex-touch/utils'
import type { FloatingNoteSearchResult } from '../../../shared/events/floating-notes'
import type { ProviderContext } from '../box-tool/search-engine/types'
import { performance } from 'node:perf_hooks'
import { TuffInputType, TuffItemBuilder, TuffSearchResultBuilder } from '@talex-touch/utils'
import { createLogger } from '../../utils/logger'

const notesProviderLog = createLogger('FloatingNotesProvider')

const SHOW_NOTES_ID = 'floating-notes:show'
const CREATE_NOTE_ID = 'floating-notes:create'
const SEARCH_NOTES_ID = 'floating-notes:search'
const OPEN_NOTE_PREFIX = 'floating-notes:note:'

const SHOW_NOTES_ACTION = 'floating-notes:action:show'
const CREATE_NOTE_ACTION = 'floating-notes:action:create'
const SEARCH_NOTES_ACTION = 'floating-notes:action:search'
const OPEN_NOTE_ACTION_PREFIX = 'floating-notes:action:open:'

const NOTES_ICON = 'i-ri-sticky-note-line'
const CREATE_ICON = 'i-ri-file-add-line'
const SEARCH_ICON = 'i-ri-file-search-line'

export interface FloatingNotesProviderActions {
  showNotes: (options?: {
    noteId?: string
    createTitle?: string
    searchQuery?: string
  }) => Promise<void>
  searchNotes: (query: string) => Promise<FloatingNoteSearchResult[]>
}

function matchesAnyPrefixOrSubstr(queryLower: string, terms: readonly string[]): boolean {
  if (queryLower.length < 2) return false
  return terms.some((term) => term.includes(queryLower) || queryLower.startsWith(term))
}

function parseCreateTitle(rawText: string): string | undefined {
  const match = /^(?:create\s+note|new\s+note|新建笔记|创建笔记|记笔记)\s+(.+)$/i.exec(rawText)
  return match?.[1]?.trim() || undefined
}

function parseSearchQuery(rawText: string): string | null {
  const exact = /^(?:search\s+notes|find\s+notes?|搜索笔记|查找笔记)(?:\s+(.*))?$/i.exec(rawText)
  if (exact) return (exact[1] ?? '').trim()
  const short = /^(?:note|notes|笔记|便签)\s+(.+)$/i.exec(rawText)
  if (short) return (short[1] ?? '').trim()
  return null
}

export class FloatingNotesSearchProvider implements ISearchProvider<ProviderContext> {
  readonly id = 'floating-notes-provider'
  readonly type = 'plugin' as const
  readonly name = 'Floating Notes'
  readonly supportedInputTypes = [TuffInputType.Text]
  readonly priority = 'fast' as const

  private readonly actions: FloatingNotesProviderActions

  constructor(actions: FloatingNotesProviderActions) {
    this.actions = actions
  }

  async onLoad(_context: ProviderContext): Promise<void> {
    // Strictly lazy: zero startup disk scan.
  }

  async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const startedAt = performance.now()
    const rawText = query.text?.trim() ?? ''
    if (signal.aborted || !rawText) {
      return this.createResult(query, [], startedAt, 'success')
    }

    const lower = rawText.toLowerCase()
    const items: TuffItem[] = []

    const showMatched = matchesAnyPrefixOrSubstr(lower, [
      'show notes',
      'floating notes',
      'notes',
      '笔记',
      '便签',
      '打开笔记'
    ])
    const createMatched = matchesAnyPrefixOrSubstr(lower, [
      'create note',
      'new note',
      'notes',
      '新建笔记',
      '创建笔记',
      '记笔记'
    ])
    const searchMatched = matchesAnyPrefixOrSubstr(lower, [
      'search notes',
      'find note',
      'notes',
      '搜索笔记',
      '查找笔记'
    ])

    if (showMatched) {
      items.push(this.buildShowNotesItem())
    }
    if (createMatched) {
      items.push(this.buildCreateNoteItem(parseCreateTitle(rawText)))
    }

    const inlineSearchQuery = parseSearchQuery(rawText)
    if (searchMatched) {
      items.push(this.buildSearchNotesItem(inlineSearchQuery ?? ''))
    }

    if (inlineSearchQuery !== null) {
      try {
        const hits = await this.actions.searchNotes(inlineSearchQuery)
        if (signal.aborted) {
          return this.createResult(query, [], startedAt, 'success')
        }
        for (const hit of hits.slice(0, 12)) {
          items.push(this.buildNoteResultItem(hit))
        }
      } catch (error) {
        notesProviderLog.warn('Floating notes search failed', { error })
        return this.createResult(query, items, startedAt, 'error')
      }
    }

    return this.createResult(query, items, startedAt, 'success')
  }

  async onExecute(args: IExecuteArgs): Promise<IProviderActivate | null> {
    const actionId = typeof args.actionId === 'string' ? args.actionId : ''
    const itemId = typeof args.item?.id === 'string' ? args.item.id : ''
    const ext = args.item?.meta?.extension as
      | { createTitle?: unknown; searchQuery?: unknown; noteId?: unknown }
      | undefined

    if (actionId === SHOW_NOTES_ACTION || itemId === SHOW_NOTES_ID) {
      await this.actions.showNotes()
      return null
    }

    if (actionId === CREATE_NOTE_ACTION || itemId === CREATE_NOTE_ID) {
      const createTitle = typeof ext?.createTitle === 'string' ? ext.createTitle : undefined
      await this.actions.showNotes({ createTitle: createTitle ?? '' })
      return null
    }

    if (actionId === SEARCH_NOTES_ACTION || itemId === SEARCH_NOTES_ID) {
      const searchQuery = typeof ext?.searchQuery === 'string' ? ext.searchQuery : ''
      await this.actions.showNotes({ searchQuery })
      return null
    }

    const noteId = actionId.startsWith(OPEN_NOTE_ACTION_PREFIX)
      ? actionId.slice(OPEN_NOTE_ACTION_PREFIX.length)
      : itemId.startsWith(OPEN_NOTE_PREFIX)
        ? itemId.slice(OPEN_NOTE_PREFIX.length)
        : typeof ext?.noteId === 'string'
          ? ext.noteId
          : ''

    if (noteId) {
      await this.actions.showNotes({ noteId })
    }
    return null
  }

  private buildShowNotesItem(): TuffItem {
    const action: TuffAction = {
      id: SHOW_NOTES_ACTION,
      type: 'execute',
      label: 'Show Notes',
      primary: true
    }
    return new TuffItemBuilder(SHOW_NOTES_ID, this.type, this.id)
      .setKind('command')
      .setTitle('Show Notes')
      .setSubtitle('Open the lightweight floating Markdown notes window')
      .setIcon({ type: 'class', value: NOTES_ICON })
      .setActions([action])
      .build()
  }

  private buildCreateNoteItem(title?: string): TuffItem {
    const action: TuffAction = {
      id: CREATE_NOTE_ACTION,
      type: 'execute',
      label: 'Create Note',
      primary: true
    }
    return new TuffItemBuilder(CREATE_NOTE_ID, this.type, this.id)
      .setKind('command')
      .setTitle(title ? `Create Note: ${title}` : 'Create Note')
      .setSubtitle('Create a new plain Markdown note file and open it')
      .setIcon({ type: 'class', value: CREATE_ICON })
      .setActions([action])
      .setMeta({
        extension: {
          ...(title ? { createTitle: title } : {})
        }
      })
      .build()
  }

  private buildSearchNotesItem(searchQuery: string): TuffItem {
    const action: TuffAction = {
      id: SEARCH_NOTES_ACTION,
      type: 'execute',
      label: 'Search Notes',
      primary: true
    }
    return new TuffItemBuilder(SEARCH_NOTES_ID, this.type, this.id)
      .setKind('command')
      .setTitle(searchQuery ? `Search Notes: ${searchQuery}` : 'Search Notes')
      .setSubtitle('Search plain Markdown notes in your local notes folder')
      .setIcon({ type: 'class', value: SEARCH_ICON })
      .setActions([action])
      .setMeta({
        extension: {
          searchQuery
        }
      })
      .build()
  }

  private buildNoteResultItem(hit: FloatingNoteSearchResult): TuffItem {
    const action: TuffAction = {
      id: `${OPEN_NOTE_ACTION_PREFIX}${hit.note.id}`,
      type: 'execute',
      label: 'Open Note',
      primary: true
    }
    return new TuffItemBuilder(`${OPEN_NOTE_PREFIX}${hit.note.id}`, this.type, this.id)
      .setKind('command')
      .setTitle(hit.note.title)
      .setSubtitle(hit.snippet || hit.note.fileName)
      .setIcon({ type: 'class', value: NOTES_ICON })
      .setActions([action])
      .setMeta({
        extension: {
          noteId: hit.note.id
        }
      })
      .build()
  }

  private createResult(
    query: TuffQuery,
    items: TuffItem[],
    startedAt: number,
    status: 'success' | 'error'
  ): TuffSearchResult {
    const duration = performance.now() - startedAt
    return new TuffSearchResultBuilder(query)
      .setItems(items)
      .setDuration(duration)
      .setSources([
        {
          providerId: this.id,
          providerName: this.name,
          duration,
          resultCount: items.length,
          status
        }
      ])
      .build()
  }
}
