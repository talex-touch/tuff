import type {
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type {
  MarkdownSnippet,
  SnippetCreateFromSelectionRequest,
  SnippetCreateFromSelectionResponse,
  SnippetCreateInput,
  SnippetExpandRequest,
  SnippetExpandResponse,
  SnippetsConfigPatch,
  SnippetsConfigSnapshot,
  SnippetUpdateInput
} from '../../../shared/events/snippets'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import path from 'node:path'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { app, clipboard } from 'electron'
import {
  snippetsCreateEvent,
  snippetsCreateFromSelectionEvent,
  snippetsDeleteEvent,
  snippetsExpandEvent,
  snippetsGetConfigEvent,
  snippetsGetEvent,
  snippetsListEvent,
  snippetsTogglePinEvent,
  snippetsUpdateConfigEvent,
  snippetsUpdateEvent
} from '../../../shared/events/snippets'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import searchEngineCore from '../box-tool/search-engine/search-core'
import { selectionCaptureService } from '../system/selection-capture'
import {
  SnippetKeywordExpansionEngine,
  type KeywordExpansionEngineOptions
} from './keyword-expander'
import { expandSnippetPlaceholders } from './placeholders'
import { SnippetsSearchProvider } from './provider'
import { MarkdownSnippetRepository } from './repository'

const snippetsLog = createLogger('SnippetsModule')

export function assertHostOwnedSnippets(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[Snippets] Plugin '${pluginId}' cannot access host snippets control plane`)
  }
}

export interface SnippetsModuleOptions {
  snippetsDir?: string
  readClipboard?: () => Promise<string> | string
  writeClipboard?: (text: string) => void
  captureSelection?: () => Promise<{
    text: string
    issueCode?: 'disabled' | 'empty' | 'failed' | 'unsupported'
    issueMessage?: string
  }>
  keywordEngineOptions?: Partial<KeywordExpansionEngineOptions>
  registerSearchProvider?: boolean
}

function defaultSnippetsDirectory(): string {
  try {
    return path.join(app.getPath('userData'), 'snippets')
  } catch {
    return path.resolve(process.cwd(), 'snippets')
  }
}

function deriveTitleFromSelection(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? 'Selected Snippet'
  return firstLine.slice(0, 60)
}

/**
 * Main-process Plain Markdown-File-Backed Snippets Module.
 *
 * Resource & privacy discipline:
 * - Zero startup disk scan: `<userData>/snippets/` is touched lazily on first read/write.
 * - Zero startup timers or polling loops.
 * - Keyword expansion is strictly opt-in (default OFF) and fail-closed on Accessibility permission.
 */
export class SnippetsModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('Snippets')
  name: ModuleKey = SnippetsModule.key

  private readonly repository: MarkdownSnippetRepository
  private readonly keywordEngine: SnippetKeywordExpansionEngine
  private readonly readClipboardFn: () => Promise<string> | string
  private readonly writeClipboardFn: (text: string) => void
  private readonly captureSelectionFn: NonNullable<SnippetsModuleOptions['captureSelection']>
  private readonly shouldRegisterSearchProvider: boolean

  private transport: ITuffTransportMain | null = null
  private transportDisposers: Array<() => void> = []
  private searchProvider: SnippetsSearchProvider | null = null

  constructor(options: SnippetsModuleOptions = {}) {
    super(SnippetsModule.key, { create: false })
    this.repository = new MarkdownSnippetRepository(
      options.snippetsDir ?? defaultSnippetsDirectory()
    )
    this.readClipboardFn = options.readClipboard ?? (() => clipboard.readText())
    this.writeClipboardFn = options.writeClipboard ?? ((text) => clipboard.writeText(text))
    this.captureSelectionFn =
      options.captureSelection ?? (() => selectionCaptureService.capture({ enabled: true }))
    this.shouldRegisterSearchProvider = options.registerSearchProvider !== false

    this.keywordEngine = new SnippetKeywordExpansionEngine({
      listSnippets: () => this.repository.list(),
      readClipboard: this.readClipboardFn,
      ...options.keywordEngineOptions
    })
  }

  getRepository(): MarkdownSnippetRepository {
    return this.repository
  }

  getKeywordEngine(): SnippetKeywordExpansionEngine {
    return this.keywordEngine
  }

  getConfigSnapshot(): SnippetsConfigSnapshot {
    const status = this.keywordEngine.getStatus()
    return {
      snippetsDir: this.repository.getDirectory(),
      keywordExpansionEnabled: status.enabled,
      keywordExpansionActive: status.active,
      keywordExpansionReason: status.reason
    }
  }

  updateConfig(patch: SnippetsConfigPatch): SnippetsConfigSnapshot {
    if (typeof patch.snippetsDir === 'string' && patch.snippetsDir.trim()) {
      this.repository.setDirectory(patch.snippetsDir.trim())
    }
    if (typeof patch.keywordExpansionEnabled === 'boolean') {
      this.keywordEngine.setEnabled(patch.keywordExpansionEnabled)
    }
    return this.getConfigSnapshot()
  }

  async listSnippets(query?: string): Promise<MarkdownSnippet[]> {
    return query && query.trim()
      ? await this.repository.search(query)
      : await this.repository.list()
  }

  async getSnippet(id: string): Promise<MarkdownSnippet | null> {
    return await this.repository.get(id)
  }

  async createSnippet(input: SnippetCreateInput): Promise<MarkdownSnippet> {
    return await this.repository.create(input)
  }

  async updateSnippet(input: SnippetUpdateInput): Promise<MarkdownSnippet | null> {
    return await this.repository.update(input)
  }

  async deleteSnippet(id: string): Promise<{ ok: boolean }> {
    const deleted = await this.repository.delete(id)
    return { ok: deleted }
  }

  async togglePin(id: string): Promise<MarkdownSnippet | null> {
    return await this.repository.togglePin(id)
  }

  async expandSnippet(request: SnippetExpandRequest): Promise<SnippetExpandResponse> {
    const snippet = await this.repository.get(request.id)
    if (!snippet) {
      return { ok: false, reason: 'not-found' }
    }
    try {
      const expanded = await expandSnippetPlaceholders(snippet.content, {
        argument: request.argument,
        readClipboard: this.readClipboardFn
      })
      return {
        ok: true,
        text: expanded.text,
        cursorOffset: expanded.cursorOffset,
        cursorLeftSteps: expanded.cursorLeftSteps
      }
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      return {
        ok: false,
        reason: typeof code === 'string' ? code : 'expand-failed'
      }
    }
  }

  async expandAndCopySnippet(id: string, argument?: string): Promise<boolean> {
    const expanded = await this.expandSnippet({ id, argument })
    if (!expanded.ok || typeof expanded.text !== 'string') {
      return false
    }
    this.writeClipboardFn(expanded.text)
    return true
  }

  async createSnippetFromSelection(
    request?: SnippetCreateFromSelectionRequest
  ): Promise<SnippetCreateFromSelectionResponse> {
    try {
      const captured = await this.captureSelectionFn()
      const content = captured.text.trim()
      if (!content) {
        if (captured.issueCode === 'disabled' || captured.issueCode === 'unsupported') {
          return {
            ok: false,
            reason: captured.issueCode === 'disabled' ? 'permission-denied' : 'unsupported',
            message: captured.issueMessage ?? 'Selection capture is unavailable.'
          }
        }
        return {
          ok: false,
          reason: 'empty-selection',
          message: captured.issueMessage ?? 'No selected text was captured.'
        }
      }

      const snippet = await this.repository.create({
        title: request?.title?.trim() || deriveTitleFromSelection(content),
        content,
        keyword: request?.keyword,
        tags: request?.tags ?? ['selection'],
        pinned: request?.pinned === true
      })
      return { ok: true, snippet }
    } catch {
      return {
        ok: false,
        reason: 'failed',
        message: 'Failed to create snippet from selected text.'
      }
    }
  }

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    const channel =
      ctx.runtime?.channel ?? (ctx.app as { channel?: unknown } | null | undefined)?.channel
    const keyManager =
      (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel
    if (channel) {
      this.transport = getTuffTransportMain(channel, keyManager)
      this.registerTransportHandlers()
    }

    if (this.shouldRegisterSearchProvider) {
      this.searchProvider = new SnippetsSearchProvider({
        searchSnippets: (query) => this.listSnippets(query),
        expandAndCopySnippet: (id, argument) => this.expandAndCopySnippet(id, argument),
        togglePinSnippet: (id) => this.togglePin(id),
        createSnippetFromSelection: async (title) => {
          const result = await this.createSnippetFromSelection(title ? { title } : undefined)
          return result.ok
        }
      })
      searchEngineCore.registerProvider(this.searchProvider)
    }

    snippetsLog.info('Snippets module initialized (lazy, keyword expansion disabled by default)')
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): MaybePromise<void> {
    this.keywordEngine.dispose()

    for (const dispose of this.transportDisposers) {
      try {
        dispose()
      } catch {
        // Ignore teardown errors.
      }
    }
    this.transportDisposers = []
    this.transport = null

    if (this.searchProvider) {
      searchEngineCore.unregisterProvider(this.searchProvider.id)
      this.searchProvider = null
    }
  }

  private registerTransportHandlers(): void {
    if (!this.transport) return

    this.transportDisposers.push(
      this.transport.on(snippetsListEvent, async (payload, context) => {
        assertHostOwnedSnippets(context)
        return await this.listSnippets(payload?.query)
      }),
      this.transport.on(snippetsGetEvent, async (payload, context) => {
        assertHostOwnedSnippets(context)
        return await this.getSnippet(payload.id)
      }),
      this.transport.on(snippetsCreateEvent, async (payload, context) => {
        assertHostOwnedSnippets(context)
        return await this.createSnippet(payload)
      }),
      this.transport.on(snippetsUpdateEvent, async (payload, context) => {
        assertHostOwnedSnippets(context)
        return await this.updateSnippet(payload)
      }),
      this.transport.on(snippetsDeleteEvent, async (payload, context) => {
        assertHostOwnedSnippets(context)
        return await this.deleteSnippet(payload.id)
      }),
      this.transport.on(snippetsTogglePinEvent, async (payload, context) => {
        assertHostOwnedSnippets(context)
        return await this.togglePin(payload.id)
      }),
      this.transport.on(snippetsExpandEvent, async (payload, context) => {
        assertHostOwnedSnippets(context)
        return await this.expandSnippet(payload)
      }),
      this.transport.on(snippetsCreateFromSelectionEvent, async (payload, context) => {
        assertHostOwnedSnippets(context)
        return await this.createSnippetFromSelection(payload)
      }),
      this.transport.on(snippetsGetConfigEvent, (_payload, context) => {
        assertHostOwnedSnippets(context)
        return this.getConfigSnapshot()
      }),
      this.transport.on(snippetsUpdateConfigEvent, (payload, context) => {
        assertHostOwnedSnippets(context)
        return this.updateConfig(payload)
      })
    )
  }
}

export const snippetsModule = new SnippetsModule()

export { parseMarkdownSnippet, serializeMarkdownSnippet } from './frontmatter'
export { expandSnippetPlaceholders, formatSnippetDate } from './placeholders'
export { MarkdownSnippetRepository } from './repository'
export { SnippetKeywordExpansionEngine } from './keyword-expander'
export { SnippetsSearchProvider } from './provider'
