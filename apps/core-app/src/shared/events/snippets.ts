import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'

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

export const snippetsListEvent = defineRawEvent<{ query?: string } | undefined, MarkdownSnippet[]>(
  'snippets:list'
)

export const snippetsGetEvent = defineRawEvent<{ id: string }, MarkdownSnippet | null>(
  'snippets:get'
)

export const snippetsCreateEvent = defineRawEvent<SnippetCreateInput, MarkdownSnippet>(
  'snippets:create'
)

export const snippetsUpdateEvent = defineRawEvent<SnippetUpdateInput, MarkdownSnippet | null>(
  'snippets:update'
)

export const snippetsDeleteEvent = defineRawEvent<{ id: string }, { ok: boolean }>(
  'snippets:delete'
)

export const snippetsTogglePinEvent = defineRawEvent<{ id: string }, MarkdownSnippet | null>(
  'snippets:toggle-pin'
)

export const snippetsExpandEvent = defineRawEvent<SnippetExpandRequest, SnippetExpandResponse>(
  'snippets:expand'
)

export const snippetsCreateFromSelectionEvent = defineRawEvent<
  SnippetCreateFromSelectionRequest | undefined,
  SnippetCreateFromSelectionResponse
>('snippets:create-from-selection')

export const snippetsGetConfigEvent = defineRawEvent<void, SnippetsConfigSnapshot>(
  'snippets:config:get'
)

export const snippetsUpdateConfigEvent = defineRawEvent<
  SnippetsConfigPatch,
  SnippetsConfigSnapshot
>('snippets:config:update')
