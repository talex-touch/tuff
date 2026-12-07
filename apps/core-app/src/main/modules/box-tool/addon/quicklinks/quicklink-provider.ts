import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  TuffAction,
  TuffItem
} from '@talex-touch/utils'
import type { ProviderContext, TuffQuery, TuffSearchResult } from '../../search-engine/types'
import { performance } from 'node:perf_hooks'
import { TuffInputType, TuffItemBuilder, TuffSearchResultBuilder } from '@talex-touch/utils'
import { clipboard } from 'electron'
import { launchQuicklinkUrl, type QuicklinkLauncherOptions } from './quicklink-launcher'
import { QuicklinkStore } from './quicklink-store'
import {
  hasDynamicQuicklinkParameters,
  parseInlineQuicklinkArguments,
  parseQuicklinkPlaceholders,
  resolveQuicklinkTemplate
} from './quicklink-template'
import type { QuicklinkEntry } from './quicklink-types'

const SOURCE_ID = 'quicklinks-provider'
const ACTION_OPEN_ID = 'quicklink-open'
const ACTION_COPY_URL_ID = 'quicklink-copy-url'
const ACTION_DUPLICATE_ID = 'quicklink-duplicate'
const ACTION_EXPORT_JSON_ID = 'quicklink-export-json'
const ACTION_DELETE_ID = 'quicklink-delete'

interface MatchedQuicklink {
  entry: QuicklinkEntry
  inlineArg: string
  score: number
}

export class QuicklinksProvider implements ISearchProvider<ProviderContext> {
  readonly id = SOURCE_ID
  readonly type = 'system' as const
  readonly name = 'Quicklinks'
  readonly supportedInputTypes = [TuffInputType.Text]
  readonly priority = 'fast' as const

  private activeQuicklinkId: string | null = null

  constructor(
    private readonly store: QuicklinkStore = new QuicklinkStore(),
    private readonly launcherOptions: QuicklinkLauncherOptions = {}
  ) {}

  public getStore(): QuicklinkStore {
    return this.store
  }

  async onSearch(query: TuffQuery, _signal: AbortSignal): Promise<TuffSearchResult> {
    const startedAt = performance.now()
    const rawText = query.text?.trim() ?? ''

    if (this.activeQuicklinkId) {
      const activeEntry = this.store.getById(this.activeQuicklinkId)
      if (activeEntry && activeEntry.enabled) {
        const item = this.buildItem(activeEntry, rawText, 1)
        const duration = performance.now() - startedAt
        return new TuffSearchResultBuilder(query)
          .setItems([item])
          .setDuration(duration)
          .setSources([
            {
              providerId: this.id,
              providerName: this.name,
              duration,
              resultCount: 1,
              status: 'success'
            }
          ])
          .build()
      }
      this.activeQuicklinkId = null
    }

    if (!rawText) {
      return this.emptyResult(query, startedAt)
    }

    const matches = this.matchQuicklinks(rawText)
    if (matches.length === 0) {
      return this.emptyResult(query, startedAt)
    }

    const items = matches
      .slice(0, 12)
      .map((match) => this.buildItem(match.entry, match.inlineArg, match.score))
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

  onActivate(activation?: IProviderActivate): void {
    const quicklinkId =
      typeof activation?.meta?.quicklinkId === 'string' ? activation.meta.quicklinkId : null
    this.activeQuicklinkId = quicklinkId
  }

  onDeactivate(): void {
    this.activeQuicklinkId = null
  }

  async onExecute({ item, actionId }: IExecuteArgs): Promise<IProviderActivate | null> {
    const ext = item.meta?.extension as
      | {
          quicklinkId?: unknown
          resolvedUrl?: unknown
          targetApp?: unknown
          needsArgument?: unknown
          name?: unknown
        }
      | undefined
    const quicklinkId = typeof ext?.quicklinkId === 'string' ? ext.quicklinkId : null

    if (actionId === ACTION_EXPORT_JSON_ID) {
      clipboard.writeText(this.store.exportToJson())
      return null
    }

    if (actionId === ACTION_DUPLICATE_ID && quicklinkId) {
      this.store.duplicate(quicklinkId)
      return null
    }

    if (actionId === ACTION_DELETE_ID && quicklinkId) {
      this.store.remove(quicklinkId)
      return null
    }

    if (actionId === ACTION_COPY_URL_ID) {
      const url = typeof ext?.resolvedUrl === 'string' ? ext.resolvedUrl : null
      if (url) {
        clipboard.writeText(url)
      }
      return null
    }

    if (ext?.needsArgument === true && quicklinkId) {
      const entry = this.store.getById(quicklinkId)
      if (!entry) return null
      this.activeQuicklinkId = entry.id
      return {
        id: this.id,
        name: entry.name,
        meta: {
          quicklinkId: entry.id,
          keyword: entry.keyword,
          urlTemplate: entry.urlTemplate
        }
      }
    }

    const resolvedUrl = typeof ext?.resolvedUrl === 'string' ? ext.resolvedUrl : null
    if (!resolvedUrl) return null

    const targetApp = typeof ext?.targetApp === 'string' ? ext.targetApp : undefined
    await launchQuicklinkUrl(resolvedUrl, targetApp, this.launcherOptions)
    this.activeQuicklinkId = null
    return null
  }

  private matchQuicklinks(rawText: string): MatchedQuicklink[] {
    const lower = rawText.toLowerCase()
    const matches: MatchedQuicklink[] = []

    for (const entry of this.store.list()) {
      if (!entry.enabled) continue
      const kwLower = entry.keyword.toLowerCase()
      const nameLower = entry.name.toLowerCase()
      const tagsLower = (entry.tags ?? []).map((tag) => tag.toLowerCase())

      if (lower === kwLower) {
        matches.push({ entry, inlineArg: '', score: 1.0 })
        continue
      }

      if (lower.startsWith(`${kwLower} `) && hasDynamicQuicklinkParameters(entry.urlTemplate)) {
        const inlineArg = rawText.slice(entry.keyword.length).trim()
        matches.push({ entry, inlineArg, score: 0.98 })
        continue
      }

      if (nameLower === lower) {
        matches.push({ entry, inlineArg: '', score: 0.92 })
        continue
      }

      if (
        kwLower.startsWith(lower) ||
        nameLower.includes(lower) ||
        tagsLower.some((t) => t.includes(lower))
      ) {
        matches.push({ entry, inlineArg: '', score: 0.8 })
      }
    }

    return matches.sort((a, b) => b.score - a.score)
  }

  private buildItem(entry: QuicklinkEntry, inlineArg: string, score: number): TuffItem {
    const specs = parseQuicklinkPlaceholders(entry.urlTemplate)
    const parsedArgs = parseInlineQuicklinkArguments(inlineArg, specs)
    const resolved = resolveQuicklinkTemplate(entry.urlTemplate, {
      argument: parsedArgs.positional,
      namedArguments: parsedArgs.named
    })

    const needsArgument = !resolved.ok && resolved.missingPlaceholders.length > 0
    const missingNames = resolved.missingPlaceholders.map((p) => p.name).join(', ')
    const targetSuffix = entry.targetApp ? ` · ${entry.targetApp}` : ''
    const subtitle = needsArgument
      ? `Enter ${missingNames} (e.g. "${entry.keyword} <value>")${targetSuffix}`
      : `${resolved.url ?? entry.urlTemplate}${targetSuffix}`

    const actions: TuffAction[] = [
      {
        id: ACTION_OPEN_ID,
        type: 'open',
        label: needsArgument
          ? `Enter ${missingNames}`
          : entry.targetApp
            ? `Open in ${entry.targetApp}`
            : 'Open Quicklink',
        primary: true,
        payload: { url: resolved.url ?? entry.urlTemplate, targetApp: entry.targetApp }
      }
    ]

    if (resolved.ok && resolved.url) {
      actions.push({
        id: ACTION_COPY_URL_ID,
        type: 'copy',
        label: 'Copy Resolved URL',
        icon: { type: 'class', value: 'i-ri-file-copy-line' },
        payload: { text: resolved.url }
      })
    }

    actions.push(
      {
        id: ACTION_DUPLICATE_ID,
        type: 'custom',
        label: 'Duplicate Quicklink',
        icon: { type: 'class', value: 'i-ri-file-copy-2-line' },
        payload: { quicklinkId: entry.id }
      },
      {
        id: ACTION_EXPORT_JSON_ID,
        type: 'copy',
        label: 'Export Quicklinks JSON',
        icon: { type: 'class', value: 'i-ri-download-2-line' },
        payload: { quicklinkId: entry.id }
      },
      {
        id: ACTION_DELETE_ID,
        type: 'delete',
        label: 'Delete Quicklink',
        group: 'danger',
        icon: { type: 'class', value: 'i-ri-delete-bin-line' },
        payload: { quicklinkId: entry.id }
      }
    )

    const item = new TuffItemBuilder(`${this.id}:${entry.id}`)
      .setSource(this.type, this.id)
      .setKind('url')
      .setTitle(inlineArg && resolved.ok ? `${entry.name}: ${inlineArg}` : entry.name)
      .setSubtitle(subtitle)
      .setIcon({ type: 'class', value: entry.icon || 'i-ri-links-line' })
      .setMeta({
        extension: {
          quicklinkId: entry.id,
          name: entry.name,
          keyword: entry.keyword,
          urlTemplate: entry.urlTemplate,
          resolvedUrl: resolved.ok ? resolved.url : undefined,
          targetApp: entry.targetApp,
          needsArgument
        }
      })
      .setActions(actions)
      .setFinalScore(score)
      .build()

    item.render.completion = hasDynamicQuicklinkParameters(entry.urlTemplate)
      ? `${entry.keyword} `
      : entry.keyword
    return item
  }

  private emptyResult(query: TuffQuery, startedAt: number): TuffSearchResult {
    const duration = performance.now() - startedAt
    return new TuffSearchResultBuilder(query)
      .setDuration(duration)
      .setSources([
        {
          providerId: this.id,
          providerName: this.name,
          duration,
          resultCount: 0,
          status: 'success'
        }
      ])
      .build()
  }
}
