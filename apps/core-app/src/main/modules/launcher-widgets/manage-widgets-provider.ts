import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  TuffAction,
  TuffItem,
  TuffQuery,
  TuffSearchResult
} from '@talex-touch/utils'
import type { ProviderContext } from '../box-tool/search-engine/types'
import { performance } from 'node:perf_hooks'
import { TuffInputType, TuffItemBuilder, TuffSearchResultBuilder } from '@talex-touch/utils'
import { t } from '../../utils/i18n-helper'

export const MANAGE_WIDGETS_PROVIDER_ID = 'launcher-widgets-manage-provider'
export const MANAGE_WIDGETS_ITEM_ID = 'launcher-widgets:manage'
export const MANAGE_WIDGETS_ACTION_ID = 'launcher-widgets:action:manage'

const MANAGE_WIDGETS_ICON = 'i-ri-layout-grid-line'

const MANAGE_WIDGETS_KEYWORDS: readonly string[] = Object.freeze([
  'manage widgets',
  'widgets',
  'widget gallery',
  'launcher widgets',
  'corebox widgets',
  '管理小组件',
  '小组件',
  '小组件画廊',
  '顶栏小组件',
  'guanlixiaozujian',
  'glxzj',
  'xiaozujian',
  'xzj'
])

export interface ManageWidgetsProviderOptions {
  isEnabled: () => boolean
  openManageWidgets: () => boolean | Promise<boolean>
}

function matchesManageWidgetsQuery(rawText: string): boolean {
  const normalized = rawText.trim().toLowerCase()
  if (normalized.length < 2) return false
  const compact = normalized.replace(/[\s_-]+/g, '')
  return MANAGE_WIDGETS_KEYWORDS.some((keyword) => {
    const kwLower = keyword.toLowerCase()
    const kwCompact = kwLower.replace(/[\s_-]+/g, '')
    return (
      kwLower.includes(normalized) ||
      normalized.startsWith(kwLower) ||
      kwCompact.includes(compact) ||
      compact.startsWith(kwCompact)
    )
  })
}

/**
 * Built-in CoreBox command provider for "Manage Widgets".
 *
 * Strictly gated behind `betaFeatures.coreBoxWidgets`: when disabled, returns zero items
 * and performs zero disk/storage scans.
 */
export class ManageWidgetsSearchProvider implements ISearchProvider<ProviderContext> {
  readonly id = MANAGE_WIDGETS_PROVIDER_ID
  readonly type = 'system' as const
  readonly name = 'Launcher Widgets'
  readonly supportedInputTypes = [TuffInputType.Text]
  readonly priority = 'fast' as const

  constructor(private readonly options: ManageWidgetsProviderOptions) {}

  async onLoad(_context: ProviderContext): Promise<void> {
    // Strictly lazy: zero startup scan or I/O.
  }

  async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const startedAt = performance.now()
    if (signal.aborted || !this.options.isEnabled()) {
      return this.createResult(query, [], startedAt)
    }

    const rawText = query.text?.trim() ?? ''
    if (!rawText || !matchesManageWidgetsQuery(rawText)) {
      return this.createResult(query, [], startedAt)
    }

    return this.createResult(query, [this.buildManageItem()], startedAt)
  }

  async onExecute(args: IExecuteArgs): Promise<IProviderActivate | null> {
    if (!this.options.isEnabled()) {
      return null
    }

    const actionId = typeof args.actionId === 'string' ? args.actionId : ''
    const itemId = typeof args.item?.id === 'string' ? args.item.id : ''
    if (actionId === MANAGE_WIDGETS_ACTION_ID || itemId === MANAGE_WIDGETS_ITEM_ID) {
      await this.options.openManageWidgets()
    }
    return null
  }

  private buildManageItem(): TuffItem {
    const title = t('corebox.widgets.manageCommand.title')
    const subtitle = t('corebox.widgets.manageCommand.subtitle')
    const actionLabel = t('corebox.widgets.manageCommand.action')
    const action: TuffAction = {
      id: MANAGE_WIDGETS_ACTION_ID,
      type: 'execute',
      label: actionLabel,
      primary: true
    }

    return new TuffItemBuilder(MANAGE_WIDGETS_ITEM_ID, this.type, this.id)
      .setKind('command')
      .setTitle(title)
      .setSubtitle(subtitle)
      .setIcon({ type: 'class', value: MANAGE_WIDGETS_ICON })
      .setActions([action])
      .setMeta({
        extension: {
          searchTokens: [...MANAGE_WIDGETS_KEYWORDS]
        }
      })
      .build()
  }

  private createResult(query: TuffQuery, items: TuffItem[], startedAt: number): TuffSearchResult {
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
