import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  TuffAction,
  TuffItem,
  TuffQuery,
  TuffSearchResult
} from '@talex-touch/utils'
import type { MarkdownSnippet } from '../../../shared/events/snippets'
import type { ProviderContext } from '../box-tool/search-engine/types'
import { performance } from 'node:perf_hooks'
import { TuffInputType, TuffItemBuilder, TuffSearchResultBuilder } from '@talex-touch/utils'
import { createLogger } from '../../utils/logger'

const snippetsProviderLog = createLogger('SnippetsProvider')

const ITEM_PREFIX = 'md-snippet:'
const CREATE_FROM_SELECTION_ITEM_ID = 'md-snippet:create-from-selection'
const CREATE_FROM_SELECTION_ACTION_ID = 'md-snippet:action:create-from-selection'
const EXPAND_ACTION_PREFIX = 'md-snippet:action:expand:'
const PIN_ACTION_PREFIX = 'md-snippet:action:toggle-pin:'

const SNIPPET_ICON = 'i-ri-markdown-line'
const PINNED_ICON = 'i-ri-pushpin-2-line'
const SELECTION_ICON = 'i-ri-file-add-line'

const SELECTION_TRIGGER_TERMS = [
  'create snippet from selected text',
  'create snippet from selection',
  'snippet from selection',
  'new snippet from selection',
  'save selection as snippet',
  '从选中文本创建片段',
  '创建片段',
  '保存选中片段'
]

export interface SnippetsProviderActions {
  searchSnippets: (query: string) => Promise<MarkdownSnippet[]>
  expandAndCopySnippet: (id: string, argument?: string) => Promise<boolean>
  togglePinSnippet: (id: string) => Promise<MarkdownSnippet | null>
  createSnippetFromSelection: (title?: string) => Promise<boolean>
}

function matchesSelectionCommand(query: string): boolean {
  const lower = query.trim().toLowerCase()
  if (lower.length < 2) return false
  return SELECTION_TRIGGER_TERMS.some((term) => term.includes(lower) || lower.startsWith(term))
}

function extractArgumentForSnippet(snippet: MarkdownSnippet, query: string): string | undefined {
  const trimmed = query.trim()
  if (!trimmed) return undefined

  if (snippet.keyword) {
    const kwLower = snippet.keyword.toLowerCase()
    const qLower = trimmed.toLowerCase()
    if (qLower.startsWith(`${kwLower} `)) {
      const arg = trimmed.slice(snippet.keyword.length).trim()
      if (arg) return arg
    }
  }

  const sepIdx = trimmed.indexOf('::')
  if (sepIdx >= 0) {
    const arg = trimmed.slice(sepIdx + 2).trim()
    if (arg) return arg
  }

  return undefined
}

export class SnippetsSearchProvider implements ISearchProvider<ProviderContext> {
  readonly id = 'snippets-markdown-provider'
  readonly type = 'plugin' as const
  readonly name = 'Markdown Snippets'
  readonly supportedInputTypes = [TuffInputType.Text]
  readonly priority = 'fast' as const

  private readonly actions: SnippetsProviderActions

  constructor(actions: SnippetsProviderActions) {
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

    const items: TuffItem[] = []

    if (matchesSelectionCommand(rawText)) {
      items.push(this.buildCreateFromSelectionItem())
    }

    const sepIdx = rawText.indexOf('::')
    const searchNeedle = sepIdx >= 0 ? rawText.slice(0, sepIdx).trim() : rawText
    const strippedNeedle = searchNeedle.replace(/^(?:snippet|snippets|片段)\s+/i, '').trim()

    let matches: MarkdownSnippet[] = []
    try {
      const effectiveQuery = /^(?:snippet|snippets|片段)(?:\s+|$)/i.test(searchNeedle)
        ? strippedNeedle
        : searchNeedle
      if (effectiveQuery.length > 0 || /^(?:snippet|snippets|片段)$/i.test(searchNeedle)) {
        matches = await this.actions.searchSnippets(effectiveQuery)
      }
    } catch (error) {
      snippetsProviderLog.warn('Markdown snippets search failed', { error })
      return this.createResult(query, items, startedAt, 'error')
    }

    if (signal.aborted) {
      return this.createResult(query, [], startedAt, 'success')
    }

    for (const snippet of matches.slice(0, 20)) {
      const argument = extractArgumentForSnippet(snippet, rawText)
      items.push(this.buildSnippetItem(snippet, argument))
    }

    return this.createResult(query, items, startedAt, 'success')
  }

  async onExecute(args: IExecuteArgs): Promise<IProviderActivate | null> {
    const actionId = typeof args.actionId === 'string' ? args.actionId : ''
    const itemId = typeof args.item?.id === 'string' ? args.item.id : ''

    if (actionId === CREATE_FROM_SELECTION_ACTION_ID || itemId === CREATE_FROM_SELECTION_ITEM_ID) {
      await this.actions.createSnippetFromSelection()
      return null
    }

    if (actionId.startsWith(PIN_ACTION_PREFIX)) {
      const snippetId = actionId.slice(PIN_ACTION_PREFIX.length)
      if (snippetId) {
        await this.actions.togglePinSnippet(snippetId)
      }
      return null
    }

    const snippetId = actionId.startsWith(EXPAND_ACTION_PREFIX)
      ? actionId.slice(EXPAND_ACTION_PREFIX.length)
      : itemId.startsWith(ITEM_PREFIX)
        ? itemId.slice(ITEM_PREFIX.length)
        : ''

    if (!snippetId) return null

    const ext = args.item?.meta?.extension as { snippetArgument?: unknown } | undefined
    const argument = typeof ext?.snippetArgument === 'string' ? ext.snippetArgument : undefined
    await this.actions.expandAndCopySnippet(snippetId, argument)
    return null
  }

  private buildCreateFromSelectionItem(): TuffItem {
    const action: TuffAction = {
      id: CREATE_FROM_SELECTION_ACTION_ID,
      type: 'execute',
      label: 'Create Snippet from Selected Text',
      primary: true
    }

    return new TuffItemBuilder(CREATE_FROM_SELECTION_ITEM_ID, this.type, this.id)
      .setKind('command')
      .setTitle('Create Snippet from Selected Text')
      .setSubtitle('Capture selected text in the frontmost app and save as a Markdown snippet')
      .setIcon({ type: 'class', value: SELECTION_ICON })
      .setActions([action])
      .build()
  }

  private buildSnippetItem(snippet: MarkdownSnippet, argument?: string): TuffItem {
    const actions: TuffAction[] = [
      {
        id: `${EXPAND_ACTION_PREFIX}${snippet.id}`,
        type: 'execute',
        label: 'Copy Expanded Snippet',
        primary: true
      },
      {
        id: `${PIN_ACTION_PREFIX}${snippet.id}`,
        type: 'execute',
        label: snippet.pinned ? 'Unpin Snippet' : 'Pin Snippet'
      }
    ]

    const prefixParts: string[] = []
    if (snippet.pinned) prefixParts.push('Pinned')
    if (snippet.keyword) prefixParts.push(snippet.keyword)
    if (snippet.tags.length > 0) prefixParts.push(snippet.tags.map((tag) => `#${tag}`).join(' '))

    const previewLine = snippet.content.replace(/\s+/g, ' ').trim().slice(0, 100)
    const subtitle =
      prefixParts.length > 0 ? `${prefixParts.join(' · ')} — ${previewLine}` : previewLine

    return new TuffItemBuilder(`${ITEM_PREFIX}${snippet.id}`, this.type, this.id)
      .setKind('command')
      .setTitle(snippet.title)
      .setSubtitle(subtitle)
      .setIcon({ type: 'class', value: snippet.pinned ? PINNED_ICON : SNIPPET_ICON })
      .setActions(actions)
      .setMeta({
        extension: {
          snippetId: snippet.id,
          pinned: snippet.pinned,
          ...(snippet.keyword ? { keyword: snippet.keyword } : {}),
          ...(argument ? { snippetArgument: argument } : {})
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
