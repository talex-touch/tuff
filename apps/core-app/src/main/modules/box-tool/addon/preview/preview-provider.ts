import type {
  IExecuteArgs,
  ISearchProvider,
  PreviewAbilityResult,
  PreviewCardPayload,
  PreviewSdk,
  TuffAction,
  TuffItem
} from '@talex-touch/utils'
import type { ProviderContext, TuffQuery, TuffSearchResult } from '../../search-engine/types'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import {
  localizePreviewPayload,
  normalizeLocale,
  TuffInputType,
  TuffItemBuilder,
  TuffSearchResultBuilder
} from '@talex-touch/utils'
import { DEFAULT_WIDGET_RENDERERS } from '@talex-touch/utils/plugin'
import { clipboard } from 'electron'
import { getLocale, t } from '../../../../utils/i18n-helper'
import { CalculationHistoryStore, type CalculationHistoryEntry } from './calculation-history'
import type { ColorPreviewCardMeta } from './color-engine'

const PREVIEW_COMPONENT_NAME = DEFAULT_WIDGET_RENDERERS.CORE_PREVIEW_CARD
const SOURCE_ID = 'preview-provider'
const PREVIEW_COPY_PRIMARY_ACTION_ID = 'preview-copy-primary'
const PREVIEW_COPY_EXPRESSION_ACTION_ID = 'preview-copy-expression'
const PREVIEW_COPY_EQUATION_ACTION_ID = 'preview-copy-equation'
const PREVIEW_DELETE_HISTORY_ACTION_ID = 'preview-delete-history-entry'
const PREVIEW_CLEAR_HISTORY_ACTION_ID = 'preview-clear-history'
const HISTORY_ABILITY_ID = 'preview.calculation.history'
const NON_HISTORY_ABILITY_IDS = new Set(['preview.quickops.developer', HISTORY_ABILITY_ID])

const HISTORY_CLEAR_PATTERN =
  /^(?:calc(?:ulator)?\s+history\s+clear|clear\s+calc(?:ulator)?\s+history|清空计算历史)$/i
const HISTORY_BROWSE_PATTERN =
  /^(?:calc(?:ulator)?(?:\s*[:：]\s*|\s+)history|calchistory|计算历史|计算记录)(?:\s+(.*))?$/i

interface PreparedPreviewQuery {
  originalQuery: TuffQuery
  sdkQuery: TuffQuery
  explicitCommand?: string
  recalledFromExpression?: string
}

function extractExplicitCalculatorQuery(query: TuffQuery): PreparedPreviewQuery {
  const originalText = query.text?.trim() ?? ''
  const match = /^(calc(?:ulator)?|calculate|计算|换算)(?:\s*(?::|：)\s*|\s+)(.+)$/i.exec(
    originalText
  )
  if (!match) {
    return {
      originalQuery: query,
      sdkQuery: query
    }
  }

  return {
    originalQuery: query,
    sdkQuery: {
      ...query,
      text: match[2].trim()
    },
    explicitCommand: match[1].toLowerCase()
  }
}

function readActionPayloadText(item: TuffItem, actionId: string): string | null {
  const action = item.actions?.find((candidate) => candidate.id === actionId)
  const text =
    action?.payload && typeof action.payload === 'object'
      ? (action.payload as { text?: unknown }).text
      : undefined
  return typeof text === 'string' && text.length > 0 ? text : null
}

function readActionPayloadString(item: TuffItem, actionId: string, key: string): string | null {
  const action = item.actions?.find((candidate) => candidate.id === actionId)
  const value =
    action?.payload && typeof action.payload === 'object'
      ? (action.payload as Record<string, unknown>)[key]
      : undefined
  return typeof value === 'string' && value.length > 0 ? value : null
}

export class PreviewProvider implements ISearchProvider<ProviderContext> {
  readonly id = SOURCE_ID
  readonly type = 'system' as const
  readonly name = '即时预览'
  readonly supportedInputTypes = [TuffInputType.Text, TuffInputType.Html]
  readonly priority = 'fast' as const

  constructor(
    private readonly sdk: PreviewSdk,
    private readonly historyStore: CalculationHistoryStore = new CalculationHistoryStore()
  ) {}

  public getHistoryStore(): CalculationHistoryStore {
    return this.historyStore
  }

  async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const startedAt = performance.now()
    const rawText = query.text?.trim() ?? ''
    if (!rawText) {
      return this.createEmptyResult(query, startedAt)
    }

    if (HISTORY_CLEAR_PATTERN.test(rawText)) {
      return this.buildClearHistoryResult(query, startedAt)
    }

    const historyMatch = HISTORY_BROWSE_PATTERN.exec(rawText)
    if (historyMatch) {
      return this.buildHistorySearchResult(query, historyMatch[1]?.trim() ?? '', startedAt)
    }

    const prepared = extractExplicitCalculatorQuery(query)
    const normalized = prepared.sdkQuery.text?.trim() ?? ''
    if (!normalized) {
      return this.createEmptyResult(query, startedAt)
    }

    const recall = this.historyStore.resolveRecallReferences(normalized)
    const preparedQuery: PreparedPreviewQuery = recall.substituted
      ? {
          ...prepared,
          sdkQuery: {
            ...prepared.sdkQuery,
            text: recall.resolved
          },
          recalledFromExpression: normalized
        }
      : prepared

    const result = await this.sdk.resolve({
      query: preparedQuery.sdkQuery,
      signal,
      locale: normalizeLocale(getLocale()) ?? 'en-US'
    })
    if (!result) {
      return this.createEmptyResult(query, startedAt)
    }

    const item = this.buildPreviewItem(preparedQuery, result)
    const duration = performance.now() - startedAt

    return new TuffSearchResultBuilder(query)
      .setItems([item])
      .setDuration(duration)
      .setSources([
        {
          providerId: this.id,
          providerName: this.name ?? this.id,
          duration,
          resultCount: 1,
          status: 'success'
        }
      ])
      .build()
  }

  onActivate(): void {
    // Preview provider has no activation mode
  }

  onDeactivate(): void {
    // Preview provider does not keep activation state.
  }

  async onExecute({ item, actionId }: IExecuteArgs): Promise<null> {
    if (actionId === PREVIEW_CLEAR_HISTORY_ACTION_ID) {
      this.historyStore.clear()
      return null
    }

    if (actionId === PREVIEW_DELETE_HISTORY_ACTION_ID) {
      const historyId = readActionPayloadString(item, actionId, 'historyId')
      if (historyId) {
        this.historyStore.removeById(historyId)
      }
      return null
    }

    const payload = this.extractPayload(item)

    if (actionId && actionId !== PREVIEW_COPY_PRIMARY_ACTION_ID) {
      const actionText = readActionPayloadText(item, actionId)
      if (actionText) {
        clipboard.writeText(actionText)
        if (payload && actionId === PREVIEW_COPY_EXPRESSION_ACTION_ID) {
          this.recordPayloadHistory(payload)
        }
        return null
      }
    }

    const primaryText =
      payload?.primaryValue ?? readActionPayloadText(item, PREVIEW_COPY_PRIMARY_ACTION_ID)
    if (primaryText) {
      clipboard.writeText(primaryText)
      if (payload) {
        this.recordPayloadHistory(payload)
      }
    }
    return null
  }

  private recordPayloadHistory(payload: PreviewCardPayload): void {
    if (!payload.primaryValue || NON_HISTORY_ABILITY_IDS.has(payload.abilityId)) {
      return
    }
    const meta = payload.meta as Record<string, unknown> | undefined
    const expression =
      (typeof meta?.resolvedQuery === 'string' && meta.resolvedQuery.trim()) ||
      (typeof meta?.rawQuery === 'string' && meta.rawQuery.trim()) ||
      payload.title
    if (!expression) return

    this.historyStore.record({
      expression,
      result: payload.primaryValue,
      abilityId: payload.abilityId,
      title: payload.title,
      subtitle: payload.subtitle,
      primaryUnit: payload.primaryUnit,
      secondaryLabel: payload.secondaryLabel,
      secondaryValue: payload.secondaryValue,
      accentColor: payload.accentColor
    })
  }

  private buildHistorySearchResult(
    query: TuffQuery,
    filter: string,
    startedAt: number
  ): TuffSearchResult {
    const entries = this.historyStore.search(filter, 20)
    const locale = normalizeLocale(getLocale()) ?? 'en-US'
    const isZh = locale.startsWith('zh')

    const items: TuffItem[] = entries.map((entry, index) =>
      this.buildHistoryItem(entry, index, locale, isZh)
    )
    const duration = performance.now() - startedAt

    return new TuffSearchResultBuilder(query)
      .setItems(items)
      .setDuration(duration)
      .setSources([
        {
          providerId: this.id,
          providerName: this.name ?? this.id,
          duration,
          resultCount: items.length,
          status: 'success'
        }
      ])
      .build()
  }

  private buildClearHistoryResult(query: TuffQuery, startedAt: number): TuffSearchResult {
    const locale = normalizeLocale(getLocale()) ?? 'en-US'
    const isZh = locale.startsWith('zh')
    const count = this.historyStore.size()

    const item = new TuffItemBuilder(`${this.id}:history:clear`)
      .setSource(this.type, this.id)
      .setKind('preview')
      .setTitle(isZh ? '清空计算历史' : 'Clear Calculation History')
      .setSubtitle(
        isZh
          ? `将移除已保存的 ${count} 条本地计算记录`
          : `Remove ${count} saved local calculation entries`
      )
      .setIcon({ type: 'class', value: 'i-ri-delete-bin-line' })
      .setMeta({
        preview: {
          abilityId: HISTORY_ABILITY_ID,
          confidence: 0.98
        }
      })
      .setActions([
        {
          id: PREVIEW_CLEAR_HISTORY_ACTION_ID,
          type: 'delete',
          label: isZh ? '清空历史' : 'Clear History',
          group: 'danger',
          primary: true,
          payload: { count }
        }
      ])
      .setFinalScore(1)
      .build()

    const duration = performance.now() - startedAt
    return new TuffSearchResultBuilder(query)
      .setItems([item])
      .setDuration(duration)
      .setSources([
        {
          providerId: this.id,
          providerName: this.name ?? this.id,
          duration,
          resultCount: 1,
          status: 'success'
        }
      ])
      .build()
  }

  private buildHistoryItem(
    entry: CalculationHistoryEntry,
    index: number,
    locale: string,
    isZh: boolean
  ): TuffItem {
    const formattedResult = entry.primaryUnit
      ? `${entry.result} ${entry.primaryUnit}`
      : entry.result
    const timeText = new Date(entry.timestamp).toLocaleString(locale)
    const equation = `${entry.expression} = ${formattedResult}`

    const actions: TuffAction[] = [
      {
        id: PREVIEW_COPY_PRIMARY_ACTION_ID,
        type: 'copy',
        label: isZh ? '复制结果' : 'Copy Result',
        icon: { type: 'class', value: 'i-ri-file-copy-line' },
        payload: { text: entry.result }
      },
      {
        id: PREVIEW_COPY_EXPRESSION_ACTION_ID,
        type: 'copy',
        label: isZh ? '复制表达式' : 'Copy Expression',
        icon: { type: 'class', value: 'i-ri-code-line' },
        payload: { text: entry.expression }
      },
      {
        id: PREVIEW_COPY_EQUATION_ACTION_ID,
        type: 'copy',
        label: isZh ? '复制完整算式' : 'Copy Equation',
        icon: { type: 'class', value: 'i-ri-equalizer-line' },
        payload: { text: equation }
      },
      {
        id: PREVIEW_DELETE_HISTORY_ACTION_ID,
        type: 'delete',
        label: isZh ? '删除该条记录' : 'Delete Entry',
        group: 'danger',
        icon: { type: 'class', value: 'i-ri-delete-bin-line' },
        payload: { historyId: entry.id }
      }
    ]

    const item = new TuffItemBuilder(`${this.id}:history:${entry.id}`)
      .setSource(this.type, this.id)
      .setKind('preview')
      .setTitle(`${entry.expression} = ${formattedResult}`)
      .setSubtitle(`${entry.subtitle ?? entry.abilityId} · ${timeText}`)
      .setIcon({ type: 'class', value: 'i-ri-history-line' })
      .setMeta({
        preview: {
          abilityId: HISTORY_ABILITY_ID,
          confidence: Math.max(0.5, 0.95 - index * 0.01),
          expression: entry.expression
        }
      })
      .setActions(actions)
      .setFinalScore(Math.max(0.5, 1 - index * 0.01))
      .build()

    item.render.completion = entry.expression
    return item
  }

  private createEmptyResult(query: TuffQuery, startedAt: number): TuffSearchResult {
    const duration = performance.now() - startedAt
    return new TuffSearchResultBuilder(query)
      .setDuration(duration)
      .setSources([
        {
          providerId: this.id,
          providerName: this.name ?? this.id,
          duration,
          resultCount: 0,
          status: 'success'
        }
      ])
      .build()
  }

  private buildPreviewItem(query: PreparedPreviewQuery, abilityResult: PreviewAbilityResult) {
    const hash = crypto.createHash('sha1')
    hash.update(`${abilityResult.abilityId}:${query.originalQuery.text ?? ''}`)
    const id = `${this.id}:${hash.digest('hex')}`
    const previewMeta: NonNullable<NonNullable<TuffItem['meta']>['preview']> = {
      abilityId: abilityResult.abilityId,
      confidence: abilityResult.confidence
    }

    if (query.explicitCommand) {
      previewMeta.expression = query.sdkQuery.text
    }

    // Abilities emit `$i18n:` messages. They resolve here, in main, rather than in the card: the
    // payload outlives the card. It is also stored whole as calculation history and shown again
    // from there, where an unresolved message would appear verbatim.
    const abilityPayload = localizePreviewPayload(abilityResult.payload, t)
    const resolvedQueryText = query.sdkQuery.text ?? ''
    const payload: PreviewCardPayload = {
      ...abilityPayload,
      ...(query.explicitCommand
        ? { badges: [t('previewCard.common.calculator'), ...(abilityPayload.badges ?? [])] }
        : {}),
      meta: {
        ...abilityPayload.meta,
        rawQuery: query.originalQuery.text ?? '',
        resolvedQuery: resolvedQueryText,
        ...(query.recalledFromExpression
          ? { recalledFromExpression: query.recalledFromExpression }
          : {}),
        ...(query.explicitCommand ? { explicitCommand: query.explicitCommand } : {})
      }
    }

    const builder = new TuffItemBuilder(id)
      .setSource(this.type, this.id)
      .setKind('preview')
      .setCustomRender('vue', PREVIEW_COMPONENT_NAME, {
        ...payload,
        confidence: abilityResult.confidence
      })
      .setMeta({
        preview: previewMeta
      })
      .setClassName('core-preview-card')
      .setFinalScore(1)

    if (payload.primaryValue) {
      const actions: TuffAction[] = [
        {
          id: PREVIEW_COPY_PRIMARY_ACTION_ID,
          type: 'copy',
          label: '复制结果',
          icon: { type: 'class', value: 'i-ri-file-copy-line' },
          payload: { text: payload.primaryValue }
        }
      ]

      if (
        !NON_HISTORY_ABILITY_IDS.has(abilityResult.abilityId) &&
        resolvedQueryText &&
        resolvedQueryText !== payload.primaryValue
      ) {
        actions.push({
          id: PREVIEW_COPY_EXPRESSION_ACTION_ID,
          type: 'copy',
          label: '复制表达式',
          icon: { type: 'class', value: 'i-ri-code-line' },
          payload: { text: resolvedQueryText }
        })
      }

      const colorPreview = (payload.meta as { colorPreview?: ColorPreviewCardMeta } | undefined)
        ?.colorPreview
      if (colorPreview && Array.isArray(colorPreview.formats)) {
        for (const fmt of colorPreview.formats) {
          actions.push({
            id: `preview-copy-color-${fmt.id}`,
            type: 'copy',
            label: `Copy ${fmt.label}`,
            icon: { type: 'class', value: 'i-ri-palette-line' },
            payload: { text: fmt.value }
          })
        }
      }

      builder.setActions(actions)
    }

    if (payload.title) {
      builder.setTitle(payload.title)
    }

    const item = builder.build()
    // The title names the answer, not something to search for. Tab and the inline completion
    // read render.completion before the title, so they keep what the user typed.
    item.render.completion = query.originalQuery.text ?? ''
    return item
  }

  private extractPayload(item: TuffItem): PreviewCardPayload | undefined {
    if (item.render?.mode !== 'custom') return undefined
    const custom = item.render.custom
    if (custom?.type !== 'vue') return undefined
    return custom.data as PreviewCardPayload | undefined
  }
}
