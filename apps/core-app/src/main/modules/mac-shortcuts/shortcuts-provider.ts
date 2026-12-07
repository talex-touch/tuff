import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  TuffItem,
  TuffQuery,
  TuffSearchResult
} from '@talex-touch/utils'
import { TuffInputType, TuffItemBuilder, TuffSearchResultBuilder } from '@talex-touch/utils'
import { performance } from 'node:perf_hooks'
import type { ProviderContext } from '../box-tool/search-engine/types'
import type {
  AppleShortcutEntry,
  MacShortcutsListResult,
  MacShortcutsRunResult,
  MacShortcutsSettings
} from './types'

interface MacShortcutActionMeta {
  shortcutName: string
}

export interface MacShortcutsProviderDeps {
  isSupportedPlatform: () => boolean
  getSettings: () => MacShortcutsSettings
  listShortcuts: (options?: { forceRefresh?: boolean }) => Promise<MacShortcutsListResult>
  runShortcut: (name: string) => Promise<MacShortcutsRunResult>
}

const SHORTCUTS_PREFIXES = ['shortcuts', 'shortcut', 'apple shortcuts', '快捷指令']
const MAX_RESULT_ITEMS = 12

function scoreShortcutMatch(shortcutName: string, query: string): number {
  const nameLower = shortcutName.toLowerCase()
  if (!query) return 10
  if (nameLower === query) return 100
  if (nameLower.startsWith(query)) return 85
  const wordIdx = nameLower.indexOf(` ${query}`)
  if (wordIdx >= 0) return 75
  if (nameLower.includes(query)) return 60

  const tokens = query.split(/\s+/).filter(Boolean)
  if (tokens.length > 1 && tokens.every((token) => nameLower.includes(token))) {
    return 50
  }

  // Lightweight ordered subsequence match for queries >= 2 chars.
  if (query.length >= 2) {
    let qi = 0
    for (let i = 0; i < nameLower.length && qi < query.length; i += 1) {
      if (nameLower[i] === query[qi]) qi += 1
    }
    if (qi === query.length) return 30
  }

  return 0
}

function stripShortcutsPrefix(rawQuery: string): { isExplicitPrefix: boolean; filterText: string } {
  const lower = rawQuery.trim().toLowerCase()
  for (const prefix of SHORTCUTS_PREFIXES) {
    if (lower === prefix) {
      return { isExplicitPrefix: true, filterText: '' }
    }
    if (lower.startsWith(`${prefix} `) || lower.startsWith(`${prefix}:`)) {
      return { isExplicitPrefix: true, filterText: lower.slice(prefix.length + 1).trim() }
    }
  }
  return { isExplicitPrefix: false, filterText: lower }
}

export class MacShortcutsSearchProvider implements ISearchProvider<ProviderContext> {
  readonly id = 'mac-shortcuts-provider'
  readonly type = 'system' as const
  readonly name = 'Apple Shortcuts'
  readonly supportedInputTypes = [TuffInputType.Text]
  readonly priority = 'fast' as const

  constructor(private readonly deps: MacShortcutsProviderDeps) {}

  async onLoad(_context: ProviderContext): Promise<void> {
    // Strict lazy-load invariant (#20): never spawn `shortcuts list` at app startup.
  }

  async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const startedAt = performance.now()
    if (signal.aborted) {
      return this.createResult(query, startedAt, [])
    }

    const rawText = (query.text ?? '').trim()
    if (!rawText) {
      return this.createResult(query, startedAt, [])
    }

    const settings = this.deps.getSettings()
    if (!settings.enabled) {
      return this.createResult(query, startedAt, [])
    }

    const { isExplicitPrefix, filterText } = stripShortcutsPrefix(rawText)

    if (!this.deps.isSupportedPlatform()) {
      if (!isExplicitPrefix) {
        return this.createResult(query, startedAt, [])
      }
      return this.createResult(query, startedAt, [
        new TuffItemBuilder(`${this.id}:unsupported`)
          .setSource(this.type, this.id, this.name, undefined, 'system')
          .setKind('action')
          .setTitle('Apple Shortcuts (macOS Only)')
          .setSubtitle('Apple Shortcuts integration is unsupported on this platform.')
          .setIcon({ type: 'class', value: 'i-carbon-workflow-automation' })
          .build()
      ])
    }

    // Avoid spawning `shortcuts list` on single-character noise unless explicitly prefixed.
    if (!isExplicitPrefix && filterText.length < 2) {
      return this.createResult(query, startedAt, [])
    }

    const listResult = await this.deps.listShortcuts()
    if (signal.aborted || !listResult.ok) {
      return this.createResult(query, startedAt, [])
    }

    const scored: Array<{ entry: AppleShortcutEntry; score: number }> = []
    for (const entry of listResult.shortcuts) {
      const score = scoreShortcutMatch(entry.name, filterText)
      if (score > 0) {
        scored.push({ entry, score })
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return a.entry.name.localeCompare(b.entry.name)
    })

    const items = scored
      .slice(0, MAX_RESULT_ITEMS)
      .map(({ entry }) => this.buildShortcutItem(entry))
    return this.createResult(query, startedAt, items)
  }

  async onExecute(args: IExecuteArgs): Promise<IProviderActivate | null> {
    const ext = args.item.meta?.extension as { macShortcut?: MacShortcutActionMeta } | undefined
    const name = ext?.macShortcut?.shortcutName
    if (!name) return null
    await this.deps.runShortcut(name)
    return null
  }

  private buildShortcutItem(entry: AppleShortcutEntry): TuffItem {
    return new TuffItemBuilder(`${this.id}:run:${entry.name}`)
      .setSource(this.type, this.id, this.name, undefined, 'system')
      .setKind('action')
      .setTitle(entry.name)
      .setSubtitle('Run Apple Shortcut')
      .setIcon({ type: 'class', value: 'i-carbon-workflow-automation' })
      .setActions([
        {
          id: 'mac-shortcut-run',
          type: 'execute',
          label: 'Run Shortcut',
          primary: true
        }
      ])
      .setMeta({
        extension: {
          macShortcut: {
            shortcutName: entry.name
          } satisfies MacShortcutActionMeta
        }
      })
      .build()
  }

  private createResult(query: TuffQuery, startedAt: number, items: TuffItem[]): TuffSearchResult {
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
          status: 'success'
        }
      ])
      .build()
  }
}
