import type { TuffItem } from '@talex-touch/utils'
import type { UseBoxItemsReturn } from './types'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import {
  computed,
  getCurrentInstance,
  getCurrentScope,
  onMounted,
  onScopeDispose,
  onUnmounted,
  readonly,
  shallowRef,
  type Ref
} from 'vue'

/**
 * BoxItem SDK Channel 常量（与主进程保持一致）
 */
const BOX_ITEM_EVENTS = {
  CREATE: defineRawEvent<{ item: TuffItem }, void>('box-item:create'),
  UPDATE: defineRawEvent<{ id: string; updates: Partial<TuffItem> }, void>('box-item:update'),
  UPSERT: defineRawEvent<{ item: TuffItem }, void>('box-item:upsert'),
  DELETE: defineRawEvent<{ id: string }, void>('box-item:delete'),
  BATCH_UPSERT: defineRawEvent<{ items: TuffItem[] }, void>('box-item:batch-upsert'),
  BATCH_DELETE: defineRawEvent<{ ids: string[] }, void>('box-item:batch-delete'),
  CLEAR: defineRawEvent<{ source?: string }, void>('box-item:clear'),
  SYNC: defineRawEvent<void, void>('box-item:sync'),
  SYNC_RESPONSE: defineRawEvent<{ items: TuffItem[] }, void>('box-item:sync-response')
} as const

/**
 * BoxItems Composable
 * 管理 CoreBox items 的响应式状态
 *
 * @example
 * ```ts
 * const { items, upsert, remove, clear } = useBoxItems()
 *
 * // 添加或更新 item
 * upsert(myItem)
 *
 * // 删除 item
 * remove(itemId)
 *
 * // 清空所有
 * clear()
 * ```
 */
export function useBoxItems(): UseBoxItemsReturn {
  const transport = useTuffTransport()
  // ==================== 状态管理 ====================

  const items = shallowRef<TuffItem[]>([])
  const itemsMap = new Map<string, number>() // id -> index 映射，优化查找

  // ==================== 辅助方法 ====================

  /**
   * 重建索引映射
   * 在删除或大量修改后调用
   */
  const rebuildIndex = (): void => {
    itemsMap.clear()
    items.value.forEach((item, idx) => {
      itemsMap.set(item.id, idx)
    })
  }

  /**
   * 根据 id 查找 item
   */
  const getById = (id: string): TuffItem | undefined => {
    const index = itemsMap.get(id)
    return index !== undefined ? items.value[index] : undefined
  }

  const matchesSource = (item: TuffItem, source: string): boolean => {
    return item.source?.id === source || item.meta?.pluginName === source
  }

  // ==================== 主进程通信 ====================

  /**
   * 创建新 item
   */
  const create = (item: TuffItem): void => {
    void transport.send(BOX_ITEM_EVENTS.CREATE, { item }).catch(() => {})
  }

  /**
   * 更新 item 部分字段
   */
  const update = (id: string, updates: Partial<TuffItem>): void => {
    void transport.send(BOX_ITEM_EVENTS.UPDATE, { id, updates }).catch(() => {})
  }

  /**
   * 创建或更新 item（推荐）
   */
  const upsert = (item: TuffItem): void => {
    void transport.send(BOX_ITEM_EVENTS.UPSERT, { item }).catch(() => {})
  }

  /**
   * 删除 item
   */
  const remove = (id: string): void => {
    void transport.send(BOX_ITEM_EVENTS.DELETE, { id }).catch(() => {})
  }

  /**
   * 批量 upsert
   */
  const batchUpsert = (itemsToUpsert: TuffItem[]): void => {
    void transport.send(BOX_ITEM_EVENTS.BATCH_UPSERT, { items: itemsToUpsert }).catch(() => {})
  }

  /**
   * 批量删除
   */
  const batchDelete = (ids: string[]): void => {
    void transport.send(BOX_ITEM_EVENTS.BATCH_DELETE, { ids }).catch(() => {})
  }

  /**
   * 清空所有或指定来源
   */
  const clear = (source?: string): void => {
    void transport.send(BOX_ITEM_EVENTS.CLEAR, { source }).catch(() => {})
  }

  /**
   * 请求同步
   */
  const sync = (): void => {
    void transport.send(BOX_ITEM_EVENTS.SYNC).catch(() => {})
  }

  // ==================== 事件处理器 ====================

  /**
   * 处理 upsert 事件
   */
  const handleUpsert = (payload?: { item?: TuffItem } | null): void => {
    const item = payload?.item
    if (!item || typeof item.id !== 'string' || !item.id) return
    const index = itemsMap.get(item.id)

    if (index !== undefined) {
      // 更新：将更新项移动到最前（最新结果置顶），触发列表 FLIP
      const next = items.value.slice()
      next.splice(index, 1)
      next.unshift(item)
      items.value = next
      rebuildIndex()
    } else {
      // 新增：插入到最前（最新结果置顶），触发列表 FLIP
      items.value = [item, ...items.value]
      rebuildIndex()
    }
  }

  /**
   * 处理 create 事件（与 upsert 逻辑相同）
   */
  const handleCreate = handleUpsert

  /**
   * 处理 update 事件
   */
  const handleUpdate = (payload?: { id?: string; updates?: Partial<TuffItem> } | null): void => {
    const id = payload?.id
    const updates = payload?.updates
    if (typeof id !== 'string' || !id || !updates || typeof updates !== 'object') return
    const index = itemsMap.get(id)

    if (index !== undefined) {
      const existing = items.value[index]
      if (!existing) return
      // 深度合并（简化版）
      const updated = { ...existing, ...updates }
      const next = items.value.slice()
      next[index] = updated
      items.value = next
    }
  }

  /**
   * 处理 delete 事件
   */
  const handleDelete = (payload?: { id?: string } | null): void => {
    const id = payload?.id
    if (typeof id !== 'string' || !id) return
    const index = itemsMap.get(id)

    if (index !== undefined) {
      const next = items.value.slice()
      next.splice(index, 1)
      items.value = next
      // 删除后需要重建索引，因为后续 item 的 index 都变了
      rebuildIndex()
    }
  }

  /**
   * 处理 batch-upsert 事件
   */
  const handleBatchUpsert = (payload?: { items?: TuffItem[] } | null): void => {
    const batchItems = payload?.items
    if (!Array.isArray(batchItems) || batchItems.length === 0) return

    const latestById = new Map<string, TuffItem>()
    for (const item of batchItems) {
      if (!item || typeof item.id !== 'string' || !item.id) continue
      latestById.set(item.id, item)
    }
    if (latestById.size === 0) return

    items.value = [
      ...latestById.values(),
      ...items.value.filter((item) => !latestById.has(item.id))
    ]
    rebuildIndex()
  }

  /**
   * 处理 batch-delete 事件
   */
  const handleBatchDelete = (payload?: { ids?: string[] } | null): void => {
    const ids = payload?.ids
    if (!Array.isArray(ids) || ids.length === 0) return
    // 批量删除需要重建索引
    const idsToDelete = new Set(
      ids.filter((id): id is string => typeof id === 'string' && id.length > 0)
    )
    if (idsToDelete.size === 0) return
    items.value = items.value.filter((item) => !idsToDelete.has(item.id))
    rebuildIndex()
  }

  /**
   * 处理 clear 事件
   */
  const handleClear = (payload?: { source?: string } | null): void => {
    const source = payload?.source
    if (source) {
      // 清空指定来源
      items.value = items.value.filter((item) => !matchesSource(item, source))
    } else {
      // 清空所有
      items.value = []
    }

    rebuildIndex()
  }

  /**
   * 处理 sync-response 事件
   */
  const handleSyncResponse = (payload?: { items?: TuffItem[] } | null): void => {
    const syncedItems = payload?.items
    if (!Array.isArray(syncedItems)) return
    items.value = syncedItems.filter((item): item is TuffItem =>
      Boolean(item && typeof item.id === 'string' && item.id)
    )
    rebuildIndex()
  }

  // ==================== 生命周期 ====================

  const unregFns: Array<() => void> = []
  let started = false
  let stopped = false

  const start = (): void => {
    if (started || stopped) return
    started = true
    unregFns.push(
      transport.on(BOX_ITEM_EVENTS.CREATE, handleCreate),
      transport.on(BOX_ITEM_EVENTS.UPDATE, handleUpdate),
      transport.on(BOX_ITEM_EVENTS.UPSERT, handleUpsert),
      transport.on(BOX_ITEM_EVENTS.DELETE, handleDelete),
      transport.on(BOX_ITEM_EVENTS.BATCH_UPSERT, handleBatchUpsert),
      transport.on(BOX_ITEM_EVENTS.BATCH_DELETE, handleBatchDelete),
      transport.on(BOX_ITEM_EVENTS.CLEAR, handleClear),
      transport.on(BOX_ITEM_EVENTS.SYNC_RESPONSE, handleSyncResponse)
    )

    sync()
  }

  const stop = (): void => {
    if (stopped) return
    stopped = true
    for (const unreg of unregFns) unreg()
    unregFns.length = 0
    items.value = []
    itemsMap.clear()
  }

  if (getCurrentInstance()) {
    onMounted(start)
    onUnmounted(stop)
  } else {
    start()
    if (getCurrentScope()) {
      onScopeDispose(stop)
    }
  }

  // ==================== Computed ====================

  const count = computed(() => items.value.length)

  // ==================== 返回 ====================

  return {
    items: readonly(items) as Readonly<Ref<TuffItem[]>>,
    create,
    update,
    upsert,
    remove,
    batchUpsert,
    batchDelete,
    clear,
    sync,
    count,
    getById
  }
}
