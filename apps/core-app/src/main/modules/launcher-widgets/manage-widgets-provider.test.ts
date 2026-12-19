import type { IExecuteArgs, TuffQuery } from '@talex-touch/utils'
import { describe, expect, it, vi } from 'vitest'
import {
  MANAGE_WIDGETS_ACTION_ID,
  MANAGE_WIDGETS_ITEM_ID,
  ManageWidgetsSearchProvider
} from './manage-widgets-provider'

function makeQuery(text: string): TuffQuery {
  return { text }
}

describe('ManageWidgetsSearchProvider', () => {
  it('returns zero items when betaFeatures.coreBoxWidgets is disabled', async () => {
    const openManageWidgets = vi.fn(() => true)
    const provider = new ManageWidgetsSearchProvider({
      isEnabled: () => false,
      openManageWidgets
    })

    const result = await provider.onSearch(
      makeQuery('Manage Widgets'),
      new AbortController().signal
    )
    expect(result.items).toHaveLength(0)

    await provider.onExecute({
      item: { id: MANAGE_WIDGETS_ITEM_ID }
    } as unknown as IExecuteArgs)
    expect(openManageWidgets).not.toHaveBeenCalled()
  })

  it('matches English, Chinese, and pinyin queries when enabled and opens Widget Gallery', async () => {
    const openManageWidgets = vi.fn(() => true)
    const provider = new ManageWidgetsSearchProvider({
      isEnabled: () => true,
      openManageWidgets
    })

    for (const term of ['Manage Widgets', 'widgets', '管理小组件', '小组件', 'xzj']) {
      const result = await provider.onSearch(makeQuery(term), new AbortController().signal)
      expect(result.items).toHaveLength(1)
      expect(result.items[0]?.id).toBe(MANAGE_WIDGETS_ITEM_ID)
    }

    const unrelated = await provider.onSearch(makeQuery('calculator'), new AbortController().signal)
    expect(unrelated.items).toHaveLength(0)

    const empty = await provider.onSearch(makeQuery(''), new AbortController().signal)
    expect(empty.items).toHaveLength(0)

    await provider.onExecute({
      actionId: MANAGE_WIDGETS_ACTION_ID,
      item: { id: MANAGE_WIDGETS_ITEM_ID }
    } as unknown as IExecuteArgs)
    expect(openManageWidgets).toHaveBeenCalledTimes(1)
  })
})
