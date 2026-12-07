import { defineEvent } from '@talex-touch/utils/transport/event/builder'

export interface MarkdownSnippet {
  readonly id: string
  readonly fileName: string
  readonly title: string
  readonly keyword?: string
  readonly tags: readonly string[]
  readonly pinned: boolean
  readonly content: string
  readonly updatedAt: number
  readonly mtimeMs: number
}

export interface SnippetCreateInput {
  title: string
  content: string
  keyword?: string
  tags?: string[]
  pinned?: boolean
}

export interface SnippetUpdateInput {
  id: string
  title?: string
  content?: string
  keyword?: string | null
  tags?: string[]
  pinned?: boolean
}

export interface SnippetExpandRequest {
  id: string
  argument?: string
}

export interface SnippetExpandResponse {
  ok: boolean
  text?: string
  cursorOffset?: number | null
  cursorLeftSteps?: number
  reason?: string
}

export interface SnippetCreateFromSelectionRequest {
  title?: string
  keyword?: string
  tags?: string[]
  pinned?: boolean
}

export interface SnippetCreateFromSelectionResponse {
  ok: boolean
  snippet?: MarkdownSnippet
  reason?: 'empty-selection' | 'permission-denied' | 'unsupported' | 'failed'
  message?: string
}

export type KeywordExpansionStatusReason =
  | 'disabled'
  | 'active'
  | 'accessibility-permission-denied'
  | 'input-hook-unavailable'
  | 'stopped'

export interface SnippetsConfigSnapshot {
  snippetsDir: string
  keywordExpansionEnabled: boolean
  keywordExpansionActive: boolean
  keywordExpansionReason: KeywordExpansionStatusReason
}

export interface SnippetsConfigPatch {
  snippetsDir?: string
  keywordExpansionEnabled?: boolean
}

export const snippetsListEvent = defineEvent('snippets')
  .module('store')
  .event('list')
  .define<{ query?: string } | undefined, MarkdownSnippet[]>()

export const snippetsGetEvent = defineEvent('snippets')
  .module('store')
  .event('get')
  .define<{ id: string }, MarkdownSnippet | null>()

export const snippetsCreateEvent = defineEvent('snippets')
  .module('store')
  .event('create')
  .define<SnippetCreateInput, MarkdownSnippet>()

export const snippetsUpdateEvent = defineEvent('snippets')
  .module('store')
  .event('update')
  .define<SnippetUpdateInput, MarkdownSnippet | null>()

export const snippetsDeleteEvent = defineEvent('snippets')
  .module('store')
  .event('delete')
  .define<{ id: string }, { ok: boolean }>()

export const snippetsTogglePinEvent = defineEvent('snippets')
  .module('store')
  .event('toggle-pin')
  .define<{ id: string }, MarkdownSnippet | null>()

export const snippetsExpandEvent = defineEvent('snippets')
  .module('store')
  .event('expand')
  .define<SnippetExpandRequest, SnippetExpandResponse>()

export const snippetsCreateFromSelectionEvent = defineEvent('snippets')
  .module('store')
  .event('create-from-selection')
  .define<SnippetCreateFromSelectionRequest | undefined, SnippetCreateFromSelectionResponse>()

export const snippetsGetConfigEvent = defineEvent('snippets')
  .module('config')
  .event('get')
  .define<void, SnippetsConfigSnapshot>()

export const snippetsUpdateConfigEvent = defineEvent('snippets')
  .module('config')
  .event('update')
  .define<SnippetsConfigPatch, SnippetsConfigSnapshot>()
