// src/db/schema.ts

import type { SQL } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import { encodeVectorBlob, readStoredVector } from './embedding-vector-codec'
import {
  customType,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex
} from 'drizzle-orm/sqlite-core'

// --- 自定义类型 (Custom Types) ---

/**
 * 自定义向量类型，用于在应用代码中的 number[] 数组和
 * SQLite TEXT 列中的 JSON 字符串之间进行转换。
 */
const vectorType = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'text' // 在数据库中以 TEXT 类型存储
  },
  toDriver(value: number[]): string {
    // 将数组序列化为 JSON 字符串以便存储
    return JSON.stringify(value)
  },
  fromDriver(value: string): number[] {
    // 从数据库读取时，将 JSON 字符串解析回数组
    return JSON.parse(value)
  }
})

/**
 * 文件/笔记内容向量：新行存小端 float32 BLOB（768 维约 3 KB），旧行仍是 JSON 文本，两种都能读。
 * 列声明保持 TEXT：SQLite 的 TEXT 亲和性不会改写 BLOB 值，所以无需重建表。
 */
const embeddingVectorType = customType<{
  data: number[]
  driverData: string | ArrayBuffer | ArrayBufferView
}>({
  dataType() {
    return 'text'
  },
  toDriver(value: number[]) {
    return encodeVectorBlob(value)
  },
  fromDriver(value) {
    if (typeof value === 'string') return JSON.parse(value)
    return Array.from(
      readStoredVector(value, value.byteLength / Float32Array.BYTES_PER_ELEMENT) ?? []
    )
  }
})

// =============================================================================
// 1. 闪电层 (Lightning Layer) - 快速关键词映射
// =============================================================================

/**
 * 存储关键词到具体项目的直接映射，用于极速的、非语义的查询。
 * 这是系统性能和响应速度的关键保障。
 * 数据来源: 插件定义的 keywords、应用别名、用户自定义。
 * e.g., '聊天' -> 'app:core-app-plugin/app/com.tencent.qq'
 */
export const keywordMappings = sqliteTable('keyword_mappings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  keyword: text('keyword').notNull(), // 搜索关键词、标签或别名, e.g., '聊天', 'ps'

  // 映射的目标项目ID，采用 URI 格式，保证全局唯一
  itemId: text('item_id').notNull(),

  // 来源 provider，便于按提供者过滤与排查
  providerId: text('provider_id').notNull().default(''),

  // 用于排序的静态权重，可由插件或用户定义
  priority: real('priority').notNull().default(1.0)
})

/**
 * 搜索文档元数据，保存 FTS rowid 定位和完整文档 hash。
 * keyword_hash 独立用于避免重复写 keyword_mappings 热页。
 */
export const searchIndexMeta = sqliteTable(
  'search_index_meta',
  {
    providerId: text('provider_id').notNull(),
    itemId: text('item_id').notNull(),
    keywordHash: text('keyword_hash').notNull(),
    ftsRowId: integer('fts_rowid'),
    documentHash: text('document_hash'),
    // 关键词倒排里指代本文档的 id
    docId: integer('doc_id'),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.providerId, table.itemId] }),
    // `idx_search_index_meta_updated_at` (from historical migration 0021) has zero query callers
    // and is retired asynchronously by `SearchIndexWriter.retireRedundantIndexes`.
    docIdUnique: uniqueIndex('idx_search_index_meta_doc_id')
      .on(table.docId)
      .where(sql`${table.docId} IS NOT NULL`)
  })
)

/**
 * 关键词倒排：每行一个 (provider, keyword, 文档)，文档用 search_index_meta.doc_id 指代，
 * 不再像 keyword_mappings 那样每行重复存整条 item_id。
 * 实际的表是 WITHOUT ROWID（见迁移 0055），Drizzle 这里只描述列。
 */
export const searchKeywordPostings = sqliteTable(
  'search_keyword_postings',
  {
    providerId: text('provider_id').notNull(),
    keyword: text('keyword').notNull(),
    docId: integer('doc_id').notNull(),
    priority: real('priority').notNull().default(1.0)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.providerId, table.keyword, table.docId] }),
    docIdx: index('idx_search_keyword_postings_doc').on(table.docId, table.priority)
  })
)

// Derived maintenance cursors advance with the corresponding single-writer transaction.
export const searchIndexMaintenanceProgress = sqliteTable('search_index_maintenance_progress', {
  task: text('task').primaryKey().notNull(),
  cursor: integer('cursor').notNull().default(0)
})

// Actual deletions awaiting cache/reader acknowledgement; never replay physical deletion.
export const searchIndexPendingCommits = sqliteTable(
  'search_index_pending_commits',
  {
    commitId: text('commit_id').primaryKey().notNull(),
    sourceId: text('source_id').notNull(),
    deletedRecords: text('deleted_records').notNull(),
    removedIndexedItems: integer('removed_indexed_items').notNull()
  },
  (table) => ({ sourceIdx: index('idx_search_index_pending_commits_source').on(table.sourceId) })
)

export const searchIndexFileMaintenance = sqliteTable(
  'search_index_file_maintenance',
  {
    taskId: text('task_id').primaryKey().notNull(),
    sourceId: text('source_id').notNull(),
    reason: text('reason').notNull(),
    filePath: text('file_path').notNull(),
    expectedRecord: text('expected_record'),
    cursor: integer('cursor').notNull().default(0)
  },
  (table) => ({
    sourceIdx: index('idx_search_index_file_maintenance_source').on(table.sourceId),
    reasonIdx: index('idx_search_index_file_maintenance_reason').on(table.sourceId, table.reason)
  })
)

// =============================================================================
// 2. 核心内容与实体存储 (Core Content & Entities)
// =============================================================================

/**
 * 存储文件系统的核心元数据。
 * 这是文件搜索、FTS全文检索和内容向量化的基础。
 */
export const files = sqliteTable(
  'files',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    path: text('path').notNull().unique(), // 文件的绝对路径
    name: text('name').notNull(),
    displayName: text('display_name'),
    extension: text('extension'),
    size: integer('size'),
    mtime: integer('mtime', { mode: 'timestamp' }).notNull(),
    ctime: integer('ctime', { mode: 'timestamp' }).notNull(),
    lastIndexedAt: integer('last_indexed_at', { mode: 'timestamp' }).notNull().default(new Date(0)),
    isDir: integer('is_dir', { mode: 'boolean' }).notNull().default(false),
    type: text('type').notNull().default('file'), // 'file', 'app', 'url', etc.

    // [AI] 可选的文件内容和向量化状态，用于智能层处理
    content: text('content'), // 仅对需要深度索引的文件类型存储内容
    embeddingStatus: text('embedding_status', { enum: ['none', 'pending', 'completed'] })
      .notNull()
      .default('none')
  },
  (table) => ({
    // `getIndexStats` counts `type='file'` and `(type, embedding_status)` on every
    // diagnostics poll. Without these the planner did a full SCAN of a 106k-row
    // table inside a 6 GB database — measured 8.1s per diagnostics request, which
    // is what made the IPC handler block for seconds (#index-stats-scan).
    // A query that pairs the type with a more selective key filters with `fileTypeIs` instead.
    typeIdx: index('idx_files_type').on(table.type),
    typeEmbeddingIdx: index('idx_files_type_embedding_status').on(
      table.type,
      table.embeddingStatus
    ),
    // `getRecentlyCreatedFiles` (the empty query's newly-added-file candidates) filters
    // `is_dir = 0 AND ctime >= ?` and orders by ctime. Unindexed it was a SCAN plus a temp B-tree
    // sort, run synchronously on the main thread: the first empty query after launch froze it for
    // 6.6s in that step against a cold 5 GB file (2026-10-07).
    isDirCtimeIdx: index('idx_files_is_dir_ctime').on(table.isDir, table.ctime),
    // `file-provider-search-result-service` answers an extension query with
    // `type = 'file' AND extension IN (…) ORDER BY mtime DESC LIMIT 50`. Through `idx_files_type`
    // that fetched every file row: 5.4s cold on a 5 GB dev index, 1ms as a covering range here
    // (2026-10-08). Created at runtime like its siblings; the index is 1.1 MB for 52k rows.
    typeExtensionMtimeIdx: index('idx_files_type_extension_mtime').on(
      table.type,
      table.extension,
      table.mtime
    )
  })
)

/**
 * `files.type = <type>` that the query planner cannot answer from `idx_files_type`.
 *
 * Nearly every row is `type = 'file'`, but with no table statistics SQLite guesses an equality on
 * that index matches about ten rows. So a query that also carries a selective key — `path IN (…)`
 * of ten paths or more, a `file_extensions` id range — was planned through it and visited every
 * file row: 5.7s for one 500-path reconcile batch against a cold 5 GB index, 68ms by path
 * (2026-10-07). The unary `+` only removes the term from index selection; the filter is unchanged.
 */
export function fileTypeIs(type: string): SQL {
  return sql`+${files.type} = ${type}`
}

/**
 * 存储文件的扩展属性，如应用的 bundleId, icon 等
 */
export const fileExtensions = sqliteTable(
  'file_extensions',
  {
    fileId: integer('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: text('value')
  },
  (table) => ({
    pk: primaryKey({ columns: [table.fileId, table.key] })
  })
)

export const fileIndexProgress = sqliteTable(
  'file_index_progress',
  {
    fileId: integer('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    status: text('status', {
      enum: ['pending', 'processing', 'completed', 'truncated', 'skipped', 'failed']
    })
      .notNull()
      .default('pending'),
    progress: integer('progress').notNull().default(0),
    processedBytes: integer('processed_bytes'),
    totalBytes: integer('total_bytes'),
    lastError: text('last_error'),
    startedAt: integer('started_at', { mode: 'timestamp' }),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(new Date(0))
  },
  (table) => ({
    pk: primaryKey({ columns: [table.fileId] }),
    // Diagnostics counts failed/skipped/completed separately on every poll; the
    // primary key is on file_id, so each count was a full table SCAN.
    statusIdx: index('idx_file_index_progress_status').on(table.status)
  })
)

// =============================================================================
// 3. 智能层 (Intelligence Layer) - 语义向量存储
// =============================================================================

/**
 * 内容向量表: 存储静态内容的语义向量，用于“语义搜索”。
 * 处理的是 "相关是什么" 的问题。
 */
export const embeddings = sqliteTable(
  'embeddings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sourceId: text('source_id').notNull(), // 多态关联ID, e.g., files.id
    sourceType: text('source_type').notNull(), // 源类型, e.g., 'file', 'note'
    embedding: embeddingVectorType('embedding').notNull(), // 内容的向量表示（float32 BLOB，兼容旧 JSON）
    model: text('model').notNull(), // e.g., 'bge-base-zh-v1.5'
    contentHash: text('content_hash'), // 源内容的哈希，用于检测变化以决定是否更新向量
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    sourceIdx: index('idx_embeddings_source').on(table.sourceType, table.sourceId),
    sourceModelIdIdx: index('idx_embeddings_source_model_id').on(
      table.sourceType,
      table.model,
      table.id
    ),
    sourceModelHashIdx: index('idx_embeddings_source_model_hash').on(
      table.sourceType,
      table.model,
      table.contentHash
    )
  })
)

/**
 * 行为上下文向量表: 存储用户行为序列的语义向量，用于“意图预测”和“主动推荐”。
 * 处理的是 "在什么场景下，想做什么事" 的问题。
 */
export const contextualEmbeddings = sqliteTable(
  'contextual_embeddings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull().unique(), // 一次完整用户交互会话的ID

    // 将行为序列转换成的自然语言描述，便于理解、调试和向量化
    // e.g., "用户在 VS Code 中，刚复制了一段代码，然后搜索了'JSON格式化'"
    contextText: text('context_text').notNull(),

    embedding: vectorType('embedding').notNull(), // 行为上下文的向量表示
    model: text('model').notNull(),
    timestamp: integer('timestamp', { mode: 'timestamp' }).notNull()
  },
  (table) => ({
    retentionIdx: index('contextual_embeddings_retention_idx').on(table.timestamp, table.id)
  })
)

// =============================================================================
// 4. 用户行为原始日志与配置 (Usage Logs & Config)
// =============================================================================

/**
 * 存储每一次具体的用户交互，作为最原始、最详细的流水记录。
 * 这是生成 `usageSummary` 和 `contextualEmbeddings` 的数据源。
 */
export const usageLogs = sqliteTable(
  'usage_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id'), // 关联到 contextualEmbeddings
    itemId: text('item_id').notNull(), // 全局唯一的项目ID
    source: text('source').notNull(), // e.g., 'files', 'clipboard_history'
    action: text('action').notNull(), // e.g., 'click', 'execute'
    keyword: text('keyword'),
    timestamp: integer('timestamp', { mode: 'timestamp' }).notNull(),
    // 以JSON字符串形式存储更多上下文信息
    context: text('context'), // e.g. { "prev_app": "com.figma.Desktop", "window_title": "..." }
    // Identifier of the user action this row belongs to. Compare with `executeEvents.eventId`.
    // Null for non-execute rows and legacy rows; the `usage_logs_event_idx` partial unique index
    // (migration 0051) enforces one log row per accepted execute.
    eventId: text('event_id')
  },
  (table) => ({
    retentionIdx: index('usage_logs_retention_idx').on(table.timestamp, table.id)
  })
)

/**
 * One accepted major action, keyed by `eventId`.
 *
 * This is the durable dedupe + accepted-marker for effective usage: a retried or re-notified
 * action carries the same `eventId`, so the interaction transaction inserts here and everything
 * else (usage_logs row, item_usage_stats increment, usage_summary, usage_trend_daily) is applied
 * only when that insert actually created a row. A failure inside the transaction rolls back all of
 * it together — there is no half-written count, and no row here means the write never landed.
 *
 * `timestamp` is the authoritative execution instant for behaviour windows (local
 * day/week/hour/slot) and decay; the column is intentionally the only event-time source so a
 * distribution can never be inferred from lifetime aggregates.
 */
export const executeEvents = sqliteTable(
  'usage_execute_events',
  {
    eventId: text('event_id').primaryKey(),
    sourceId: text('source_id').notNull(),
    itemId: text('item_id').notNull(),
    sourceType: text('source_type').notNull(),
    timestamp: integer('timestamp', { mode: 'timestamp' }).notNull(),
    /**
     * UTC day bucket (`floor(epoch_ms / 86400000)`), mirroring `usage_trend_daily.day`.
     *
     * Explicit rather than a retention-time expression so the owner's day-cutoff sweep uses an
     * indexable integer column it can sort/paginate like every other target. It is a purge key,
     * not a habit signal — the behaviour windows read `timestamp` through the local calendar.
     */
    day: integer('day').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    sourceItemIdx: index('idx_usage_execute_events_source_item').on(table.sourceId, table.itemId),
    retainedIdx: index('idx_usage_execute_events_retained').on(table.timestamp, table.eventId),
    dayIdx: index('idx_usage_execute_events_day').on(table.day)
  })
)

/**
 * When each app was last the frontmost application, from OS activation events.
 *
 * Deliberately outside the accepted-execution ledger: switching to an app is evidence it was in
 * use, not a launch, so this dates "last used" and the recency term but never a count, a habit or
 * a time distribution. Keyed by the lower-cased bundle id the OS reports; one row per app.
 */
export const appForegroundActivity = sqliteTable(
  'app_foreground_activity',
  {
    appKey: text('app_key').primaryKey(),
    lastActiveAt: integer('last_active_at', { mode: 'timestamp' }).notNull()
  },
  (table) => ({
    lastActiveIdx: index('idx_app_foreground_activity_last_active').on(table.lastActiveAt)
  })
)

/**
 * 按天聚合的执行统计，用于趋势计算，避免扫描 usage_logs。
 */
export const usageTrendDaily = sqliteTable(
  'usage_trend_daily',
  {
    sourceId: text('source_id').notNull(),
    itemId: text('item_id').notNull(),
    day: integer('day').notNull(),
    executeCount: integer('execute_count').notNull().default(0),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sourceId, table.itemId, table.day] }),
    dayIdx: index('idx_usage_trend_daily_day').on(table.day),
    sourceItemIdx: index('idx_usage_trend_daily_source_item').on(table.sourceId, table.itemId)
  })
)

/**
 * 行为频率汇总表，用于聚合与重排层快速获取常用项和最近使用项。
 * 避免了实时计算，是性能优化的关键。
 */
export const usageSummary = sqliteTable(
  'usage_summary',
  {
    itemId: text('item_id').primaryKey(),
    clickCount: integer('click_count').notNull().default(0),
    lastUsed: integer('last_used', { mode: 'timestamp' }).notNull()
  },
  (table) => ({
    retentionIdx: index('usage_summary_retention_idx').on(table.lastUsed)
  })
)

/**
 * 基于 source + item 组合键的使用统计表。
 * 用于更精确地统计不同来源下相同项目的使用频率，支持搜索和执行的独立统计。
 * 这是智能排序和推荐的核心数据基础。
 */
export const itemUsageStats = sqliteTable(
  'item_usage_stats',
  {
    sourceId: text('source_id').notNull(), // 来源标识符 (source.id)
    itemId: text('item_id').notNull(), // 项目标识符 (item.id)
    sourceType: text('source_type').notNull(), // 来源类型 (source.type)
    searchCount: integer('search_count').notNull().default(0), // 搜索次数
    executeCount: integer('execute_count').notNull().default(0), // 执行次数
    cancelCount: integer('cancel_count').notNull().default(0), // 取消/失败次数
    lastSearched: integer('last_searched', { mode: 'timestamp' }), // 最后搜索时间
    lastExecuted: integer('last_executed', { mode: 'timestamp' }), // 最后执行时间
    lastCancelled: integer('last_cancelled', { mode: 'timestamp' }), // 最后取消时间
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sourceId, table.itemId] }),
    retentionIdx: index('item_usage_stats_retention_idx').on(
      sql`MAX(COALESCE(${table.lastSearched}, 0), COALESCE(${table.lastExecuted}, 0), COALESCE(${table.lastCancelled}, 0), ${table.updatedAt})`
    ),
    // The recommendation candidate queries order by these and take a small
    // LIMIT. Unindexed they were `SCAN item_usage_stats` + `USE TEMP B-TREE FOR
    // ORDER BY` over a table that grows by one row per distinct item ever seen
    // (#677). Plain indexes are enough — SQLite scans them backwards for DESC.
    executeCountIdx: index('item_usage_stats_execute_count_idx').on(table.executeCount),
    lastExecutedIdx: index('item_usage_stats_last_executed_idx').on(table.lastExecuted)
  })
)

/**
 * 查询前缀完成表
 * 存储用户的查询前缀与实际执行的项目的映射关系
 * 用于自动完成优化和动态匹配权重调整
 */
export const queryCompletions = sqliteTable(
  'query_completions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    prefix: text('prefix').notNull(), // 查询前缀（规范化后）
    sourceId: text('source_id').notNull(), // 执行项的来源ID
    itemId: text('item_id').notNull(), // 执行项的ID
    completionCount: integer('completion_count').notNull().default(1), // 完成次数
    lastCompleted: integer('last_completed', { mode: 'timestamp' }).notNull(), // 最后完成时间
    avgQueryLength: real('avg_query_length').notNull().default(0), // 平均查询长度
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    retentionIdx: index('query_completions_retention_idx').on(table.lastCompleted)
  })
)

/**
 * 为插件提供统一的、隔离的持久化键值对存储能力。
 */
export const pluginData = sqliteTable(
  'plugin_data',
  {
    pluginId: text('plugin_id').notNull(),
    key: text('key').notNull(),
    value: text('value') // 存储为 JSON string
  },
  (table) => ({
    pk: primaryKey({ columns: [table.pluginId, table.key] })
  })
)

/**
 * 存储 Tuff 自身的全局配置项。
 */
export const config = sqliteTable('config', {
  key: text('key').primaryKey(),
  value: text('value') // 存储为 JSON string
})

export const wallpaperAssets = sqliteTable(
  'wallpaper_assets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    hash: text('hash').notNull().unique(),
    originalPath: text('original_path').notNull(),
    storedPath: text('stored_path').notNull(),
    type: text('type').notNull(),
    size: integer('size').notNull(),
    ext: text('ext').notNull(),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    hashIdx: index('idx_wallpaper_assets_hash').on(table.hash),
    createdAtIdx: index('idx_wallpaper_assets_created_at').on(table.createdAt)
  })
)

/**
 * 记录全量扫描的进度，用于断点续传。
 */
export const scanProgress = sqliteTable(
  'scan_progress',
  {
    sourceId: text('source_id').notNull().default('file-provider'),
    path: text('path').notNull(), // 已经完成全量扫描的目录路径
    lastScanned: integer('last_scanned', { mode: 'timestamp' }).notNull().default(new Date(0))
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sourceId, table.path] }),
    pathIdx: index('idx_scan_progress_path').on(table.path)
  })
)

/**
 * Indexed Source 运行时任务状态。
 * 用于保留 scan/watch/reconcile/reset 最近结果，避免应用重启后诊断面板丢失任务历史。
 */
export const indexedSourceTaskState = sqliteTable(
  'indexed_source_task_state',
  {
    sourceId: text('source_id').primaryKey(),
    stateJson: text('state_json').notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull()
  },
  (table) => ({
    updatedIdx: index('idx_indexed_source_task_state_updated_at').on(table.updatedAt)
  })
)

/**
 * 存储剪贴板历史记录。
 * 这是剪贴板增强功能（如历史搜索、自动粘贴）的核心数据来源。
 */
export const clipboardHistory = sqliteTable(
  'clipboard_history',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),

    // 内容核心
    type: text('type', { enum: ['text', 'image', 'files'] }).notNull(),
    content: text('content').notNull(), // 纯文本内容, 或文件路径的 JSON 数组
    rawContent: text('raw_content'), // 可选的原始富文本内容 (e.g., HTML)
    thumbnail: text('thumbnail'), // 可选的图片 Base64 缩略图 (Data URL)

    // 上下文信息
    timestamp: integer('timestamp', { mode: 'timestamp' }).notNull(),
    sourceApp: text('source_app'), // 来源应用 (macOS only, best-effort)

    // 用户交互与元数据
    isFavorite: integer('is_favorite', { mode: 'boolean' }).default(false),
    retentionProtected: integer('retention_protected', { mode: 'boolean' })
      .notNull()
      .default(false),
    /**
     * 单条记录自己的过期时刻，为空则按类别策略走。
     * 验证码用它：一次性码被粘贴的那一刻就作废了，留满类别的 90 天等于让一个
     * 还能用的凭据在明文表里躺三个月。
     */
    retentionExpiresAt: integer('retention_expires_at', { mode: 'timestamp' }),
    metadata: text('metadata') // 存储其他元数据 (JSON string)
  },
  (table) => ({
    retentionIdx: index('clipboard_history_retention_idx')
      .on(table.timestamp, table.id)
      .where(
        sql`COALESCE(${table.isFavorite}, 0) = 0 AND COALESCE(${table.retentionProtected}, 0) = 0`
      ),
    expiryIdx: index('clipboard_history_expiry_idx')
      .on(table.retentionExpiresAt)
      .where(sql`${table.retentionExpiresAt} IS NOT NULL AND COALESCE(${table.isFavorite}, 0) = 0`)
  })
)

/**
 * 扩展的剪贴板元数据表。
 * 每条记录代表一个 key-value 元数据项，用于存储 OCR 结果等扩展信息。
 */
export const clipboardHistoryMeta = sqliteTable('clipboard_history_meta', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clipboardId: integer('clipboard_id')
    .notNull()
    .references(() => clipboardHistory.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  value: text('value'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(strftime('%s', 'now'))`)
})

/**
 * OCR 任务队列表，用于跟踪后台识别的生命周期。
 */
export const ocrJobs = sqliteTable(
  'ocr_jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    clipboardId: integer('clipboard_id').references(() => clipboardHistory.id, {
      onDelete: 'cascade'
    }),
    status: text('status', {
      enum: ['pending', 'processing', 'completed', 'failed', 'cancelled']
    })
      .notNull()
      .default('pending'),
    priority: integer('priority').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    nextRetryAt: integer('next_retry_at', { mode: 'timestamp' }), // 下次重试时间
    payloadHash: text('payload_hash'),
    meta: text('meta'),
    queuedAt: integer('queued_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    startedAt: integer('started_at', { mode: 'timestamp' }),
    finishedAt: integer('finished_at', { mode: 'timestamp' })
  },
  (table) => ({
    retentionIdx: index('ocr_jobs_retention_idx')
      .on(sql`COALESCE(${table.finishedAt}, ${table.queuedAt})`, table.id)
      .where(sql`${table.status} IN ('completed', 'failed', 'cancelled')`)
  })
)

/**
 * OCR 结果表，存储识别文本和置信度等信息。
 */
export const ocrResults = sqliteTable('ocr_results', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id')
    .notNull()
    .references(() => ocrJobs.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  confidence: real('confidence'),
  language: text('language'),
  checksum: text('checksum'),
  extra: text('extra'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(strftime('%s', 'now'))`)
})

// =============================================================================
// 7. 下载管理 (Download Management) - 文件下载任务和历史记录
// =============================================================================

/**
 * 下载任务表，用于管理文件下载队列。
 */
export const downloadTasks = sqliteTable(
  'download_tasks',
  {
    id: text('id').primaryKey(),
    url: text('url').notNull(),
    destination: text('destination').notNull(),
    filename: text('filename').notNull(),
    priority: integer('priority').notNull(),
    module: text('module').notNull(),
    status: text('status').notNull(),
    totalSize: integer('total_size'),
    downloadedSize: integer('downloaded_size').default(0),
    checksum: text('checksum'),
    metadata: text('metadata'), // JSON string
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    completedAt: integer('completed_at'),
    error: text('error')
  },
  (table) => ({
    statusIdx: index('idx_tasks_status').on(table.status),
    createdAtIdx: index('idx_tasks_created').on(table.createdAt),
    priorityIdx: index('idx_tasks_priority').on(table.priority),
    statusPriorityIdx: index('idx_tasks_status_priority').on(table.status, table.priority)
  })
)

/**
 * 下载分块表，用于支持分块下载和断点续传。
 */
export const downloadChunks = sqliteTable(
  'download_chunks',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => downloadTasks.id),
    index: integer('index').notNull(),
    start: integer('start').notNull(),
    end: integer('end').notNull(),
    size: integer('size').notNull(),
    downloaded: integer('downloaded').default(0),
    status: text('status').notNull(),
    filePath: text('file_path').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    taskIdIdx: index('idx_chunks_task').on(table.taskId),
    taskIdIndexIdx: index('idx_chunks_task_index').on(table.taskId, table.index)
  })
)

/**
 * 下载历史记录表，用于保存已完成下载的统计信息。
 */
export const downloadHistory = sqliteTable(
  'download_history',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id').notNull(),
    url: text('url').notNull(),
    filename: text('filename').notNull(),
    module: text('module').notNull(),
    status: text('status').notNull(),
    totalSize: integer('total_size'),
    downloadedSize: integer('downloaded_size'),
    duration: integer('duration'), // seconds
    averageSpeed: integer('average_speed'), // bytes/s
    createdAt: integer('created_at').notNull(),
    completedAt: integer('completed_at')
  },
  (table) => ({
    createdAtIdx: index('idx_history_created').on(table.createdAt),
    completedAtIdx: index('idx_history_completed').on(table.completedAt)
  })
)

// =============================================================================
// 8. 智能推荐系统 (Intelligent Recommendation System)
// =============================================================================

/**
 * 项目时间维度统计表
 * 存储项目在不同时段的使用分布,用于时间上下文推荐
 */
export const itemTimeStats = sqliteTable(
  'item_time_stats',
  {
    sourceId: text('source_id').notNull(), // 来源标识符 (source.id)
    itemId: text('item_id').notNull(), // 项目标识符 (item.id)
    hourDistribution: text('hour_distribution').notNull(), // JSON array[24]: 每小时使用次数
    dayOfWeekDistribution: text('day_of_week_distribution').notNull(), // JSON array[7]: 每天使用次数
    timeSlotDistribution: text('time_slot_distribution').notNull(), // JSON object: { morning, afternoon, evening, night }
    lastUpdated: integer('last_updated', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sourceId, table.itemId] }),
    updatedIdx: index('idx_item_time_stats_updated').on(table.lastUpdated)
  })
)

/**
 * 推荐缓存表
 * 缓存推荐结果,避免高频重复计算
 */
export const recommendationCache = sqliteTable(
  'recommendation_cache',
  {
    cacheKey: text('cache_key').primaryKey(), // 上下文哈希 (time_slot + day + context_hash)
    recommendedItems: text('recommended_items').notNull(), // JSON array of { sourceId, itemId, score }
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull() // 过期时间
  },
  (table) => ({
    expiresIdx: index('idx_recommendation_cache_expires').on(table.expiresAt),
    retentionIdx: index('recommendation_cache_retention_idx').on(table.createdAt)
  })
)

/**
 * 推荐曝光指标表 (aux-homed)
 *
 * Local-only evaluation groundwork: per-day impressions and clicks per top-k
 * bucket, so recommendation changes can be judged by hit-rate@k instead of
 * intuition. Counts only — no item ids, no content, never leaves the device.
 */
export const recommendationExposureDaily = sqliteTable(
  'recommendation_exposure_daily',
  {
    day: integer('day').notNull(), // 天桶 (epoch days)
    surface: text('surface').notNull(), // 'core-box' | 'division-box' | ...
    k: integer('k').notNull(), // top-k 位置桶
    impressions: integer('impressions').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.day, table.surface, table.k] }),
    dayIdx: index('idx_recommendation_exposure_daily_day').on(table.day)
  })
)

/**
 * Main-owned voice aggregates and optional detailed recognition records. Aggregate tables keep
 * only counters and opaque successful-capture ids; detailed transcript/audio rows live separately
 * and are written while voiceInput.historyEnabled is on (the default; the user can turn it off).
 */
export const voiceInsightsState = sqliteTable('voice_insights_state', {
  id: integer('id').primaryKey(),
  generation: integer('generation').notNull().default(0),
  startedAt: integer('started_at'),
  updatedAt: integer('updated_at').notNull(),
  timezone: text('timezone').notNull(),
  totalCharacters: integer('total_characters').notNull().default(0),
  totalDurationMs: integer('total_duration_ms').notNull().default(0),
  sessionCount: integer('session_count').notNull().default(0),
  polishedSessionCount: integer('polished_session_count').notNull().default(0),
  estimatedSavedMs: integer('estimated_saved_ms').notNull().default(0)
})

export const voiceInsightDays = sqliteTable(
  'voice_insight_days',
  {
    day: text('day').primaryKey(),
    characters: integer('characters').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    sessionCount: integer('session_count').notNull().default(0)
  },
  (table) => ({
    dayIdx: index('idx_voice_insight_days_day').on(table.day)
  })
)

export const voiceInsightCaptures = sqliteTable(
  'voice_insight_captures',
  {
    captureId: text('capture_id').primaryKey(),
    generation: integer('generation').notNull(),
    capturedAt: integer('captured_at').notNull()
  },
  (table) => ({
    capturedAtIdx: index('idx_voice_insight_captures_captured_at').on(table.capturedAt)
  })
)

/**
 * Content-free tidy-up telemetry: one row per polish decision (including the decisions that ran
 * no pass at all). It exists so the length gate can be re-tuned from real usage instead of
 * opinion, and so that usage can be reported anonymously later: sizes, the chosen tier, the
 * outcome and the provider latency only. No transcript, no polished text, no audio, no
 * active-app identity, no provider credential — the raw and polished character counts are the
 * whole signal.
 */
export const voicePolishTelemetry = sqliteTable(
  'voice_polish_telemetry',
  {
    id: text('id').primaryKey(),
    day: text('day').notNull(),
    capturedAt: integer('captured_at').notNull(),
    /** `short` = below the gate, `light` = capped to natural editing, `full` = the user's choice. */
    tier: text('tier').notNull(),
    /** CJK characters plus Latin words: the language-neutral size the gate is measured in. */
    units: integer('units').notNull(),
    characters: integer('characters').notNull(),
    outcome: text('outcome').notNull(),
    /** Effective editing scope of the pass that ran, or null when the gate skipped it. */
    strength: text('strength'),
    /** The scope the caller asked for, so a gate downgrade is visible rather than inferred. */
    requestedStrength: text('requested_strength'),
    latencyMs: integer('latency_ms').notNull().default(0),
    polishedCharacters: integer('polished_characters').notNull().default(0),
    generation: integer('generation').notNull()
  },
  (table) => ({
    dayIdx: index('idx_voice_polish_telemetry_day').on(table.day),
    capturedAtIdx: index('idx_voice_polish_telemetry_captured_at').on(table.capturedAt)
  })
)

/**
 * Detailed host-only voice recognition records. Audio remains in the main-owned
 * temp namespace; the table stores only its opaque path and bounded metadata.
 */
export const voiceRecognitionRecords = sqliteTable(
  'voice_recognition_records',
  {
    id: text('id').primaryKey(),
    capturedAt: integer('captured_at').notNull(),
    source: text('source').notNull(),
    recognitionLocation: text('recognition_location'),
    status: text('status').notNull(),
    audioPath: text('audio_path'),
    audioBytes: integer('audio_bytes'),
    audioDurationMs: integer('audio_duration_ms'),
    recognitionDurationMs: integer('recognition_duration_ms'),
    /**
     * The provider request round-trip alone, when the path has one.
     *
     * Kept beside `recognition_duration_ms` rather than folded into it: that column is end-to-end
     * elapsed time (capture on microphone paths, decode on the file path), so on a 60-second
     * dictation it reports ~60s and says nothing about how long recognition itself took. Nullable,
     * because the streaming paths have no single request to time.
     */
    providerLatencyMs: integer('provider_latency_ms'),
    rawText: text('raw_text'),
    text: text('text'),
    providerId: text('provider_id'),
    model: text('model'),
    channel: text('channel'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    totalTokens: integer('total_tokens'),
    errorCode: text('error_code'),
    deliveryMethod: text('delivery_method')
  },
  (table) => ({
    capturedAtIdx: index('idx_voice_recognition_records_captured_at').on(table.capturedAt),
    statusIdx: index('idx_voice_recognition_records_status').on(table.status)
  })
)

// =============================================================================
// 9. 固定项目 (Pinned Items)
// =============================================================================

/**
 * 固定项目表
 * 存储用户手动固定的项目，用于在推荐列表中优先展示
 */
export const pinnedItems = sqliteTable(
  'pinned_items',
  {
    sourceId: text('source_id').notNull(),
    itemId: text('item_id').notNull(),
    sourceType: text('source_type').notNull(),
    pinnedAt: integer('pinned_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    order: integer('order').notNull().default(0)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sourceId, table.itemId] }),
    orderIdx: index('idx_pinned_items_order').on(table.order)
  })
)

// =============================================================================
// 10. Intelligence 审计与配额 (Intelligence Audit & Quota)
// =============================================================================

/**
 * Intelligence 调用审计日志表
 * 记录每次 AI 调用的详细信息，用于用量统计、成本分析和问题排查
 */
export const intelligenceAuditLogs = sqliteTable(
  'intelligence_audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    traceId: text('trace_id').notNull().unique(),
    timestamp: integer('timestamp').notNull(),
    capabilityId: text('capability_id').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    promptHash: text('prompt_hash'),
    caller: text('caller'), // pluginId or 'system'
    userId: text('user_id'),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    estimatedCost: real('estimated_cost'),
    latency: integer('latency').notNull(),
    success: integer('success', { mode: 'boolean' }).notNull(),
    error: text('error'),
    metadata: text('metadata') // JSON string for additional info
  },
  (table) => ({
    timestampIdx: index('idx_audit_timestamp').on(table.timestamp),
    callerIdx: index('idx_audit_caller').on(table.caller),
    capabilityIdx: index('idx_audit_capability').on(table.capabilityId),
    providerIdx: index('idx_audit_provider').on(table.provider)
  })
)

/**
 * Intelligence 配额配置表
 * 存储每个调用者（插件/用户）的配额限制
 */
export const intelligenceQuotas = sqliteTable(
  'intelligence_quotas',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    callerId: text('caller_id').notNull(), // pluginId or userId
    callerType: text('caller_type', { enum: ['plugin', 'user', 'system'] }).notNull(),
    // 请求次数限制
    requestsPerMinute: integer('requests_per_minute'),
    requestsPerDay: integer('requests_per_day'),
    requestsPerMonth: integer('requests_per_month'),
    // Token 限制
    tokensPerMinute: integer('tokens_per_minute'),
    tokensPerDay: integer('tokens_per_day'),
    tokensPerMonth: integer('tokens_per_month'),
    // 成本限制
    costLimitPerDay: real('cost_limit_per_day'),
    costLimitPerMonth: real('cost_limit_per_month'),
    // 配置状态
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    callerIdx: index('idx_quota_caller').on(table.callerId, table.callerType)
  })
)

/**
 * Intelligence 用量统计表
 * 存储每个调用者的累计用量，定期从 audit_logs 聚合
 * 使用复合主键 (caller_id, caller_type, period)
 */
export const intelligenceUsageStats = sqliteTable(
  'intelligence_usage_stats',
  {
    callerId: text('caller_id').notNull(),
    callerType: text('caller_type', { enum: ['plugin', 'user', 'system'] }).notNull(),
    period: text('period').notNull(), // 'minute:2025-12-10T12:30', 'day:2025-12-10', 'month:2025-12'
    periodType: text('period_type', { enum: ['minute', 'day', 'month'] }).notNull(),
    requestCount: integer('request_count').notNull().default(0),
    successCount: integer('success_count').notNull().default(0),
    failureCount: integer('failure_count').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalCost: real('total_cost').notNull().default(0),
    avgLatency: real('avg_latency').notNull().default(0),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    pk: primaryKey({ columns: [table.callerId, table.callerType, table.period] }),
    periodIdx: index('idx_usage_period').on(table.periodType, table.period)
  })
)

// =============================================================================
// 11. Intelligence Workflow Runtime
// =============================================================================

export const intelligenceWorkflowDefinitions = sqliteTable(
  'intelligence_workflow_definitions',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    version: text('version'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    triggers: text('triggers').notNull().default('[]'),
    contextSources: text('context_sources').notNull().default('[]'),
    toolSources: text('tool_sources').notNull().default('[]'),
    approvalPolicy: text('approval_policy'),
    metadata: text('metadata'),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    enabledIdx: index('idx_intelligence_workflow_definitions_enabled').on(table.enabled),
    updatedIdx: index('idx_intelligence_workflow_definitions_updated').on(table.updatedAt)
  })
)

export const intelligenceWorkflowSteps = sqliteTable(
  'intelligence_workflow_steps',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => intelligenceWorkflowDefinitions.id, { onDelete: 'cascade' }),
    stepOrder: integer('step_order').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    description: text('description'),
    prompt: text('prompt'),
    toolId: text('tool_id'),
    toolSource: text('tool_source'),
    agentId: text('agent_id'),
    input: text('input'),
    continueOnError: integer('continue_on_error', { mode: 'boolean' }).notNull().default(false),
    metadata: text('metadata'),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    updatedAt: integer('updated_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`)
  },
  (table) => ({
    workflowOrderIdx: index('idx_intelligence_workflow_steps_workflow_order').on(
      table.workflowId,
      table.stepOrder
    )
  })
)

export const intelligenceWorkflowRuns = sqliteTable(
  'intelligence_workflow_runs',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => intelligenceWorkflowDefinitions.id, { onDelete: 'cascade' }),
    workflowName: text('workflow_name'),
    triggerType: text('trigger_type'),
    status: text('status').notNull(),
    inputs: text('inputs'),
    outputs: text('outputs'),
    error: text('error'),
    contextSnapshot: text('context_snapshot'),
    metadata: text('metadata'),
    startedAt: integer('started_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(strftime('%s', 'now'))`),
    completedAt: integer('completed_at', { mode: 'timestamp' })
  },
  (table) => ({
    workflowStartedIdx: index('idx_intelligence_workflow_runs_workflow_started').on(
      table.workflowId,
      table.startedAt
    ),
    statusStartedIdx: index('idx_intelligence_workflow_runs_status_started').on(
      table.status,
      table.startedAt
    )
  })
)

export const intelligenceWorkflowRunSteps = sqliteTable(
  'intelligence_workflow_run_steps',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => intelligenceWorkflowRuns.id, { onDelete: 'cascade' }),
    workflowStepId: text('workflow_step_id').notNull(),
    stepOrder: integer('step_order').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull(),
    toolId: text('tool_id'),
    toolSource: text('tool_source'),
    input: text('input'),
    output: text('output'),
    error: text('error'),
    metadata: text('metadata'),
    startedAt: integer('started_at', { mode: 'timestamp' }),
    completedAt: integer('completed_at', { mode: 'timestamp' })
  },
  (table) => ({
    runOrderIdx: index('idx_intelligence_workflow_run_steps_run_order').on(
      table.runId,
      table.stepOrder
    )
  })
)

// =============================================================================
// 12. Intelligence Local Knowledge & Context Hygiene
// =============================================================================

export const intelligenceKnowledgeDocuments = sqliteTable(
  'intelligence_knowledge_documents',
  {
    id: text('id').primaryKey(),
    sourceType: text('source_type', {
      enum: ['file', 'clipboard', 'web', 'plugin', 'manual', 'session']
    }).notNull(),
    sourceUri: text('source_uri'),
    title: text('title').notNull(),
    contentHash: text('content_hash').notNull(),
    permissionScope: text('permission_scope').notNull().default('default'),
    metadata: text('metadata'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    sourceIdx: index('idx_intelligence_knowledge_documents_source').on(table.sourceType),
    permissionIdx: index('idx_intelligence_knowledge_documents_permission').on(
      table.permissionScope
    ),
    updatedIdx: index('idx_intelligence_knowledge_documents_updated').on(table.updatedAt)
  })
)

export const intelligenceKnowledgeChunks = sqliteTable(
  'intelligence_knowledge_chunks',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => intelligenceKnowledgeDocuments.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    contentHash: text('content_hash').notNull(),
    tokenEstimate: integer('token_estimate').notNull().default(0),
    metadata: text('metadata'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    documentIdx: index('idx_intelligence_knowledge_chunks_document').on(
      table.documentId,
      table.chunkIndex
    ),
    updatedIdx: index('idx_intelligence_knowledge_chunks_updated').on(table.updatedAt)
  })
)

export const intelligenceContextSessions = sqliteTable(
  'intelligence_context_sessions',
  {
    id: text('id').primaryKey(),
    owner: text('owner', { enum: ['corebox', 'workflow', 'assistant', 'system'] }).notNull(),
    status: text('status', { enum: ['active', 'archived', 'expired'] }).notNull(),
    objective: text('objective'),
    summary: text('summary'),
    metadata: text('metadata'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    archivedAt: integer('archived_at'),
    isPinned: integer('is_pinned', { mode: 'boolean' }).notNull().default(false)
  },
  (table) => ({
    ownerStatusIdx: index('idx_intelligence_context_sessions_owner_status').on(
      table.owner,
      table.status
    ),
    updatedIdx: index('idx_intelligence_context_sessions_updated').on(table.updatedAt),
    retentionIdx: index('intelligence_context_sessions_retention_idx')
      .on(table.updatedAt, table.id)
      .where(sql`${table.status} IN ('archived', 'expired') AND COALESCE(${table.isPinned}, 0) = 0`)
  })
)

export const intelligenceContextTurns = sqliteTable(
  'intelligence_context_turns',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => intelligenceContextSessions.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant', 'system', 'tool'] }).notNull(),
    content: text('content').notNull(),
    privacyLevel: text('privacy_level', { enum: ['normal', 'sensitive', 'secret'] }).notNull(),
    tokenEstimate: integer('token_estimate').notNull().default(0),
    metadata: text('metadata'),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    sessionIdx: index('idx_intelligence_context_turns_session').on(
      table.sessionId,
      table.createdAt
    ),
    privacyIdx: index('idx_intelligence_context_turns_privacy').on(table.privacyLevel)
  })
)

export const intelligenceContextCheckpoints = sqliteTable(
  'intelligence_context_checkpoints',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => intelligenceContextSessions.id, { onDelete: 'cascade' }),
    type: text('type', {
      enum: [
        'session_start',
        'session_end',
        'task_switch',
        'auto_prune',
        'manual_reset',
        'memory_snapshot',
        'compression_snapshot'
      ]
    }).notNull(),
    reason: text('reason').notNull(),
    summary: text('summary'),
    contextScope: text('context_scope', { enum: ['none', 'light', 'session', 'retrieval'] })
      .notNull()
      .default('light'),
    metadata: text('metadata'),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    sessionIdx: index('idx_intelligence_context_checkpoints_session').on(
      table.sessionId,
      table.createdAt
    ),
    typeIdx: index('idx_intelligence_context_checkpoints_type').on(table.type)
  })
)

export const intelligenceCompressionSnapshots = sqliteTable(
  'intelligence_compression_snapshots',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => intelligenceContextSessions.id, { onDelete: 'cascade' }),
    goal: text('goal'),
    currentState: text('current_state'),
    decisions: text('decisions').notNull().default('[]'),
    constraints: text('constraints').notNull().default('[]'),
    artifacts: text('artifacts').notNull().default('[]'),
    openQuestions: text('open_questions').notNull().default('[]'),
    sourceTurnFrom: text('source_turn_from'),
    sourceTurnTo: text('source_turn_to'),
    metadata: text('metadata'),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    sessionIdx: index('idx_intelligence_compression_snapshots_session').on(
      table.sessionId,
      table.createdAt
    )
  })
)

export const intelligenceMemoryItems = sqliteTable(
  'intelligence_memory_items',
  {
    id: text('id').primaryKey(),
    type: text('type', {
      enum: ['preference', 'project', 'task', 'knowledge', 'temporary']
    }).notNull(),
    scope: text('scope', { enum: ['global', 'workspace', 'project', 'session'] }).notNull(),
    scopeRef: text('scope_ref'),
    content: text('content').notNull(),
    summary: text('summary').notNull(),
    tags: text('tags').notNull().default('[]'),
    confidence: real('confidence').notNull().default(1),
    sourceSessionId: text('source_session_id'),
    sourceTurnId: text('source_turn_id'),
    privacyLevel: text('privacy_level', { enum: ['normal', 'sensitive', 'secret'] }).notNull(),
    ttl: integer('ttl'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastUsedAt: integer('last_used_at'),
    usageCount: integer('usage_count').notNull().default(0)
  },
  (table) => ({
    scopeTypeIdx: index('idx_intelligence_memory_items_scope_type').on(table.scope, table.type),
    scopeRefIdx: index('idx_intelligence_memory_items_scope_ref').on(table.scope, table.scopeRef),
    enabledIdx: index('idx_intelligence_memory_items_enabled').on(table.enabled),
    sourceSessionIdx: index('idx_intelligence_memory_items_source_session').on(
      table.sourceSessionId
    )
  })
)

export const intelligenceMemoryTombstones = sqliteTable(
  'intelligence_memory_tombstones',
  {
    id: text('id').primaryKey(),
    memoryId: text('memory_id').notNull(),
    reason: text('reason').notNull(),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    memoryIdx: index('idx_intelligence_memory_tombstones_memory').on(table.memoryId),
    createdIdx: index('idx_intelligence_memory_tombstones_created').on(table.createdAt)
  })
)

export const intelligenceContextPackageLogs = sqliteTable(
  'intelligence_context_package_logs',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => intelligenceContextSessions.id, { onDelete: 'cascade' }),
    scope: text('scope', { enum: ['none', 'light', 'session', 'retrieval'] }).notNull(),
    traceId: text('trace_id'),
    tokenBudget: integer('token_budget').notNull(),
    tokenEstimate: integer('token_estimate').notNull(),
    items: text('items').notNull().default('[]'),
    metadata: text('metadata'),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    sessionIdx: index('idx_intelligence_context_package_logs_session').on(
      table.sessionId,
      table.createdAt
    ),
    traceIdx: index('idx_intelligence_context_package_logs_trace').on(table.traceId)
  })
)

// =============================================================================
// 13. Analytics (Performance & Telemetry)
// =============================================================================

export const analyticsSnapshots = sqliteTable(
  'analytics_snapshots',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    windowType: text('window_type').notNull(),
    timestamp: integer('timestamp').notNull(),
    metrics: text('metrics').notNull(),
    createdAt: integer('created_at').default(sql`(unixepoch())`)
  },
  (table) => ({
    windowTimeIdx: index('idx_analytics_snapshots_window_time').on(
      table.windowType,
      table.timestamp
    ),
    retentionIdx: index('analytics_snapshots_retention_idx').on(table.timestamp, table.id)
  })
)

export const pluginAnalytics = sqliteTable(
  'plugin_analytics',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    pluginName: text('plugin_name').notNull(),
    pluginVersion: text('plugin_version'),
    featureId: text('feature_id'),
    eventType: text('event_type').notNull(),
    count: integer('count').default(1),
    metadata: text('metadata'),
    timestamp: integer('timestamp').notNull()
  },
  (table) => ({
    pluginIdx: index('idx_plugin_analytics_plugin_time').on(table.pluginName, table.timestamp),
    pluginVersionIdx: index('idx_plugin_analytics_plugin_version_time').on(
      table.pluginName,
      table.pluginVersion,
      table.timestamp
    ),
    retentionIdx: index('plugin_analytics_retention_idx').on(table.timestamp, table.id)
  })
)

export const analyticsReportQueue = sqliteTable(
  'analytics_report_queue',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    endpoint: text('endpoint').notNull(),
    payload: text('payload').notNull(),
    createdAt: integer('created_at').notNull(),
    retryCount: integer('retry_count').notNull().default(0),
    lastAttemptAt: integer('last_attempt_at'),
    lastError: text('last_error')
  },
  (table) => ({
    createdAtIdx: index('idx_analytics_report_queue_created_at').on(table.createdAt)
  })
)

export const telemetryUploadStats = sqliteTable(
  'telemetry_upload_stats',
  {
    id: integer('id').primaryKey(),
    searchCount: integer('search_count').notNull().default(0),
    totalUploads: integer('total_uploads').notNull().default(0),
    failedUploads: integer('failed_uploads').notNull().default(0),
    lastUploadTime: integer('last_upload_time'),
    lastFailureAt: integer('last_failure_at'),
    lastFailureMessage: text('last_failure_message'),
    updatedAt: integer('updated_at').notNull().default(0)
  },
  (table) => ({
    retentionIdx: index('telemetry_upload_stats_retention_idx').on(table.lastFailureAt, table.id)
  })
)

// =============================================================================
// 13. 应用更新记录 (App Update Records)
// =============================================================================

export const appUpdateRecords = sqliteTable(
  'app_update_records',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tag: text('tag').notNull().unique(),
    channel: text('channel').notNull(),
    name: text('name'),
    source: text('source').notNull().default('github'),
    publishedAt: integer('published_at'),
    fetchedAt: integer('fetched_at').notNull(),
    payload: text('payload').notNull(),
    status: text('status', {
      enum: ['pending', 'skipped', 'snoozed', 'acknowledged']
    })
      .notNull()
      .default('pending'),
    snoozeUntil: integer('snooze_until'),
    lastActionAt: integer('last_action_at')
  },
  (table) => ({
    channelIdx: index('idx_app_update_records_channel').on(table.channel, table.fetchedAt)
  })
)

export const appReleaseNotesState = sqliteTable('app_release_notes_state', {
  id: integer('id').primaryKey(),
  lastAcknowledgedVersion: text('last_acknowledged_version').notNull(),
  updatedAt: integer('updated_at').notNull()
})

export const appUpdateAttempts = sqliteTable(
  'app_update_attempts',
  {
    id: text('id').primaryKey(),
    revision: integer('revision').notNull().default(0),
    phase: text('phase').notNull(),
    currentVersion: text('current_version').notNull(),
    targetVersion: text('target_version'),
    source: text('source'),
    channel: text('channel').notNull(),
    releaseTag: text('release_tag'),
    downloadTaskId: text('download_task_id'),
    installMode: text('install_mode'),
    installOnNormalQuit: integer('install_on_normal_quit', { mode: 'boolean' })
      .notNull()
      .default(true),
    rollbackCompatible: integer('rollback_compatible', { mode: 'boolean' })
      .notNull()
      .default(false),
    rollbackFromVersion: text('rollback_from_version'),
    previousVersion: text('previous_version'),
    recoveryAvailable: integer('recovery_available', { mode: 'boolean' }).notNull().default(false),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    errorRetryable: integer('error_retryable', { mode: 'boolean' }),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    terminalAt: integer('terminal_at')
  },
  (table) => ({
    phaseUpdatedIdx: index('idx_app_update_attempts_phase_updated').on(
      table.phase,
      table.updatedAt
    ),
    releaseTagIdx: index('idx_app_update_attempts_release_tag').on(table.releaseTag),
    downloadTaskIdx: index('idx_app_update_attempts_download_task').on(table.downloadTaskId)
  })
)

// =============================================================================
// 14. System Updates & Hot Data
// =============================================================================

export const systemUpdateState = sqliteTable('system_update_state', {
  id: text('id').primaryKey(),
  etag: text('etag'),
  lastFetchedAt: integer('last_fetched_at').notNull().default(0),
  lastProcessedId: text('last_processed_id'),
  updatedAt: integer('updated_at').notNull().default(0)
})

export const systemConfig = sqliteTable('system_config', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull().default(0)
})

export const appConfigEntries = sqliteTable('app_config_entries', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  revision: integer('revision').notNull().default(0),
  deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
  updatedAt: integer('updated_at').notNull().default(0)
})

export const appConfigMigrationState = sqliteTable('app_config_migration_state', {
  id: text('id').primaryKey(),
  phase: text('phase', { enum: ['pending', 'completed', 'failed'] }).notNull(),
  backupPath: text('backup_path'),
  importedCount: integer('imported_count').notNull().default(0),
  skippedCount: integer('skipped_count').notNull().default(0),
  failedCount: integer('failed_count').notNull().default(0),
  completedAt: integer('completed_at'),
  updatedAt: integer('updated_at').notNull().default(0)
})

export const fxRates = sqliteTable(
  'fx_rates',
  {
    base: text('base').notNull(),
    quote: text('quote').notNull(),
    rate: real('rate').notNull(),
    updatedAt: integer('updated_at').notNull(),
    source: text('source').notNull(),
    providerUpdatedAt: integer('provider_updated_at'),
    fetchedAt: integer('fetched_at').notNull()
  },
  (table) => ({
    pk: primaryKey({ columns: [table.base, table.quote] }),
    baseIdx: index('idx_fx_rates_base').on(table.base),
    updatedIdx: index('idx_fx_rates_updated').on(table.updatedAt)
  })
)

// =============================================================================
// 9. Flow Transfer 审计日志 (Flow Transfer Audit Logs)
// =============================================================================

/**
 * Flow Transfer 审计日志表
 * 记录每次插件间数据流转的详细信息，用于审计、问题排查和使用统计
 */
export const flowAuditLogs = sqliteTable(
  'flow_audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: text('session_id').notNull(),
    timestamp: integer('timestamp').notNull(),

    // 发送方信息
    senderId: text('sender_id').notNull(), // pluginId or 'corebox'
    senderType: text('sender_type', { enum: ['plugin', 'corebox', 'system'] }).notNull(),

    // 接收方信息
    targetId: text('target_id'), // fullTargetId (pluginId:targetId)
    targetPluginId: text('target_plugin_id'),
    targetType: text('target_type', { enum: ['plugin', 'native'] }).notNull(),

    // 载荷信息
    payloadType: text('payload_type', {
      enum: ['text', 'image', 'files', 'json', 'html', 'custom']
    }).notNull(),
    payloadSize: integer('payload_size'), // 估算的字节大小

    // 结果信息
    state: text('state', { enum: ['DELIVERED', 'FAILED', 'CANCELLED', 'TIMEOUT'] }).notNull(),
    errorCode: text('error_code'), // FlowErrorCode
    errorMessage: text('error_message'),

    // 性能信息
    latency: integer('latency'), // 毫秒

    // 元数据
    metadata: text('metadata') // JSON string for additional info
  },
  (table) => ({
    sessionIdx: index('idx_flow_audit_session').on(table.sessionId),
    timestampIdx: index('idx_flow_audit_timestamp').on(table.timestamp),
    senderIdx: index('idx_flow_audit_sender').on(table.senderId),
    targetIdx: index('idx_flow_audit_target').on(table.targetPluginId),
    stateIdx: index('idx_flow_audit_state').on(table.state)
  })
)

// =============================================================================
// 15. CatalogService
// =============================================================================

export const catalogPacks = sqliteTable(
  'catalog_packs',
  {
    type: text('type', {
      enum: ['domain-lexicon', 'voice-provider', 'app-prior-catalog']
    }).notNull(),
    packId: text('pack_id').notNull(),
    version: text('version').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    payloadSha256: text('payload_sha256').notNull(),
    payloadBytes: integer('payload_bytes').notNull(),
    entryCount: integer('entry_count').notNull(),
    localesJson: text('locales_json').notNull(),
    minSdkapi: integer('min_sdkapi').notNull(),
    source: text('source', { enum: ['builtin', 'remote'] }).notNull(),
    signatureStatus: text('signature_status', { enum: ['builtin', 'verified'] }).notNull(),
    status: text('status', { enum: ['ready', 'active', 'previous'] }).notNull(),
    createdAt: integer('created_at').notNull(),
    importedAt: integer('imported_at').notNull(),
    activatedAt: integer('activated_at')
  },
  (table) => ({
    pk: primaryKey({ columns: [table.type, table.packId, table.version] }),
    statusIdx: index('idx_catalog_packs_type_status').on(table.type, table.status)
  })
)

export const catalogDomainLexiconEntries = sqliteTable(
  'catalog_domain_lexicon_entries',
  {
    packType: text('pack_type', { enum: ['domain-lexicon', 'voice-provider'] }).notNull(),
    packId: text('pack_id').notNull(),
    packVersion: text('pack_version').notNull(),
    entryId: text('entry_id').notNull(),
    domain: text('domain').notNull(),
    labelsJson: text('labels_json').notNull(),
    aliasesJson: text('aliases_json').notNull(),
    searchBoostJson: text('search_boost_json'),
    deprecated: integer('deprecated', { mode: 'boolean' }).notNull().default(false),
    replacedBy: text('replaced_by'),
    metadataJson: text('metadata_json')
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.packType, table.packId, table.packVersion, table.entryId]
    }),
    packFk: foreignKey({
      columns: [table.packType, table.packId, table.packVersion],
      foreignColumns: [catalogPacks.type, catalogPacks.packId, catalogPacks.version]
    }).onDelete('cascade'),
    packIdx: index('idx_catalog_domain_lexicon_entries_pack').on(
      table.packType,
      table.packId,
      table.packVersion
    )
  })
)

export const catalogState = sqliteTable('catalog_state', {
  type: text('type', {
    enum: ['domain-lexicon', 'voice-provider', 'app-prior-catalog']
  }).primaryKey(),
  activePackId: text('active_pack_id').notNull(),
  activePackVersion: text('active_pack_version').notNull(),
  previousPackId: text('previous_pack_id'),
  previousPackVersion: text('previous_pack_version'),
  lastCheckedAt: integer('last_checked_at'),
  lastUpdatedAt: integer('last_updated_at').notNull(),
  rollbackReason: text('rollback_reason'),
  updatedAt: integer('updated_at').notNull()
})

/**
 * Declarative voice-provider descriptors for a stored `voice-provider` catalog pack.
 *
 * `expiry_at` is pack-level but stamped on every row so activation and rollback can rebuild the
 * active pack from SQLite alone (no in-memory reuse of the verified pack).
 */
export const voiceProviderEntries = sqliteTable(
  'voice_provider_entries',
  {
    packType: text('pack_type', { enum: ['voice-provider'] }).notNull(),
    packId: text('pack_id').notNull(),
    packVersion: text('pack_version').notNull(),
    providerId: text('provider_id').notNull(),
    protocol: text('protocol').notNull(),
    transport: text('transport').notNull(),
    displayNameJson: text('display_name_json').notNull(),
    baseUrl: text('base_url').notNull(),
    submitPath: text('submit_path').notNull(),
    pollPath: text('poll_path'),
    authMode: text('auth_mode').notNull(),
    authRef: text('auth_ref'),
    requestBody: text('request_body').notNull(),
    contentTypePolicy: text('content_type_policy').notNull(),
    headersJson: text('headers_json'),
    idempotencyHeader: text('idempotency_header'),
    modelsJson: text('models_json').notNull(),
    limitsJson: text('limits_json').notNull(),
    expiryAt: integer('expiry_at')
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.packType, table.packId, table.packVersion, table.providerId]
    }),
    packFk: foreignKey({
      columns: [table.packType, table.packId, table.packVersion],
      foreignColumns: [catalogPacks.type, catalogPacks.packId, catalogPacks.version]
    }).onDelete('cascade'),
    packIdx: index('idx_voice_provider_entries_pack').on(
      table.packType,
      table.packId,
      table.packVersion
    )
  })
)

/**
 * Verified normalized `app-prior-catalog` pack snapshots stored per version so activation and
 * rollback always reconstruct the active registry strictly from SQLite without reusing in-memory
 * verified packs.
 */
export const appPriorCatalogPacks = sqliteTable(
  'catalog_app_prior_packs',
  {
    packType: text('pack_type', { enum: ['app-prior-catalog'] }).notNull(),
    packId: text('pack_id').notNull(),
    packVersion: text('pack_version').notNull(),
    catalogVersion: integer('catalog_version').notNull(),
    revision: text('revision').notNull(),
    lastReviewedAt: text('last_reviewed_at').notNull(),
    reviewCycleDays: integer('review_cycle_days').notNull(),
    nextReviewedDueAt: text('next_reviewed_due_at').notNull(),
    etag: text('etag'),
    payloadJson: text('payload_json').notNull()
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.packType, table.packId, table.packVersion]
    }),
    packFk: foreignKey({
      columns: [table.packType, table.packId, table.packVersion],
      foreignColumns: [catalogPacks.type, catalogPacks.packId, catalogPacks.version]
    }).onDelete('cascade'),
    catalogVersionIdx: index('idx_catalog_app_prior_packs_version').on(table.catalogVersion)
  })
)
// 15. AI CLI Orchestration Runtime
// =============================================================================

export const aiImportScans = sqliteTable(
  'ai_import_scans',
  {
    id: text('id').primaryKey(),
    cwd: text('cwd').notNull(),
    sources: text('sources').notNull().default('[]'),
    candidates: text('candidates').notNull().default('[]'),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    createdIdx: index('idx_ai_import_scans_created').on(table.createdAt)
  })
)

export const aiImportSources = sqliteTable(
  'ai_import_sources',
  {
    id: text('id').primaryKey(),
    scanId: text('scan_id')
      .notNull()
      .references(() => aiImportScans.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    label: text('label').notNull(),
    scope: text('scope').notNull(),
    rootPath: text('root_path').notNull(),
    executablePath: text('executable_path'),
    installed: integer('installed', { mode: 'boolean' }).notNull().default(false),
    fingerprint: text('fingerprint').notNull(),
    warnings: text('warnings').notNull().default('[]'),
    scannedAt: integer('scanned_at').notNull()
  },
  (table) => ({
    scanIdx: index('idx_ai_import_sources_scan').on(table.scanId),
    providerIdx: index('idx_ai_import_sources_provider').on(table.provider, table.scope)
  })
)

export const aiImportRevisions = sqliteTable(
  'ai_import_revisions',
  {
    id: text('id').primaryKey(),
    scanId: text('scan_id')
      .notNull()
      .references(() => aiImportScans.id, { onDelete: 'cascade' }),
    importedCount: integer('imported_count').notNull().default(0),
    unchangedCount: integer('unchanged_count').notNull().default(0),
    removedCount: integer('removed_count').notNull().default(0),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    scanIdx: index('idx_ai_import_revisions_scan').on(table.scanId),
    createdIdx: index('idx_ai_import_revisions_created').on(table.createdAt)
  })
)

export const aiImportItems = sqliteTable(
  'ai_import_items',
  {
    id: text('id').primaryKey(),
    candidateId: text('candidate_id').notNull(),
    sourceId: text('source_id').notNull(),
    provider: text('provider').notNull(),
    scope: text('scope').notNull(),
    targetScope: text('target_scope').notNull().default('global'),
    workspaceRoot: text('workspace_root'),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    alias: text('alias'),
    sourceKey: text('source_key').notNull(),
    path: text('path').notNull(),
    fingerprint: text('fingerprint').notNull(),
    snapshot: text('snapshot').notNull(),
    contentRef: text('content_ref'),
    projection: text('projection'),
    secrets: text('secrets').notNull().default('[]'),
    state: text('state').notNull().default('active'),
    revisionId: text('revision_id')
      .notNull()
      .references(() => aiImportRevisions.id, { onDelete: 'cascade' }),
    current: integer('current', { mode: 'boolean' }).notNull().default(true),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    sourceIdx: index('idx_ai_import_items_source').on(table.sourceId, table.active),
    providerKindIdx: index('idx_ai_import_items_provider_kind').on(
      table.provider,
      table.kind,
      table.active
    ),
    revisionIdx: index('idx_ai_import_items_revision').on(table.revisionId)
  })
)

export const aiAgentProfiles = sqliteTable(
  'ai_agent_profiles',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    runtimeProvider: text('runtime_provider').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    systemPrompt: text('system_prompt'),
    modelPreference: text('model_preference').notNull().default('[]'),
    allowedToolIds: text('allowed_tool_ids').notNull().default('[]'),
    enabledSkillIds: text('enabled_skill_ids').notNull().default('[]'),
    permissionPolicy: text('permission_policy').notNull(),
    timeoutMs: integer('timeout_ms').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    enabledIdx: index('idx_ai_agent_profiles_enabled').on(table.enabled, table.updatedAt)
  })
)

export const aiOrchestratorRuns = sqliteTable(
  'ai_orchestrator_runs',
  {
    id: text('id').primaryKey(),
    automationId: text('automation_id'),
    sessionId: text('session_id').notNull(),
    objective: text('objective').notNull(),
    profileId: text('profile_id').notNull(),
    runtimeProvider: text('runtime_provider').notNull(),
    cwd: text('cwd').notNull(),
    status: text('status').notNull(),
    output: text('output'),
    error: text('error'),
    usage: text('usage'),
    metadata: text('metadata'),
    parentRunId: text('parent_run_id'),
    delegationPlan: text('delegation_plan'),
    approvalReason: text('approval_reason'),
    createdAt: integer('created_at').notNull(),
    startedAt: integer('started_at'),
    completedAt: integer('completed_at'),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    statusIdx: index('idx_ai_orchestrator_runs_status').on(table.status, table.updatedAt),
    retentionIdx: index('idx_ai_orchestrator_runs_retention')
      .on(table.updatedAt, table.id)
      .where(sql`${table.status} IN ('completed', 'failed', 'cancelled', 'interrupted')`),
    automationIdx: index('idx_ai_orchestrator_runs_automation').on(
      table.automationId,
      table.createdAt
    ),
    sessionIdx: index('idx_ai_orchestrator_runs_session').on(table.sessionId)
  })
)

export const aiOrchestratorEvents = sqliteTable(
  'ai_orchestrator_events',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => aiOrchestratorRuns.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    level: text('level').notNull(),
    payload: text('payload'),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    runSeqIdx: index('idx_ai_orchestrator_events_run_seq').on(table.runId, table.seq),
    createdIdx: index('idx_ai_orchestrator_events_created').on(table.createdAt)
  })
)

export const aiOrchestratorRunMessages = sqliteTable(
  'ai_orchestrator_run_messages',
  {
    runId: text('run_id')
      .notNull()
      .references(() => aiOrchestratorRuns.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    envelope: text('envelope').notNull(),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    pk: primaryKey({ columns: [table.runId, table.seq] })
  })
)

export const aiAutomations = sqliteTable(
  'ai_automations',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    objective: text('objective').notNull(),
    input: text('input'),
    profileId: text('profile_id').notNull(),
    trigger: text('trigger').notNull(),
    approvalMode: text('approval_mode').notNull(),
    cwd: text('cwd'),
    timeoutMs: integer('timeout_ms'),
    metadata: text('metadata'),
    policy: text('policy').notNull().default('{}'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    enabledIdx: index('idx_ai_automations_enabled').on(table.enabled, table.updatedAt),
    profileIdx: index('idx_ai_automations_profile').on(table.profileId)
  })
)

export const aiAutomationRuns = sqliteTable(
  'ai_automation_runs',
  {
    id: text('id').primaryKey(),
    automationId: text('automation_id')
      .notNull()
      .references(() => aiAutomations.id, { onDelete: 'cascade' }),
    orchestratorRunId: text('orchestrator_run_id'),
    triggerType: text('trigger_type').notNull(),
    status: text('status').notNull(),
    approved: integer('approved', { mode: 'boolean' }).notNull().default(false),
    missedCount: integer('missed_count').notNull().default(0),
    payload: text('payload'),
    error: text('error'),
    policyVersion: integer('policy_version').notNull().default(1),
    approvalReason: text('approval_reason'),
    createdAt: integer('created_at').notNull(),
    startedAt: integer('started_at'),
    completedAt: integer('completed_at'),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    automationStatusIdx: index('idx_ai_automation_runs_automation_status').on(
      table.automationId,
      table.status,
      table.createdAt
    ),
    orchestratorIdx: index('idx_ai_automation_runs_orchestrator').on(table.orchestratorRunId)
  })
)

// =============================================================================
// Folder projects and local AI CLI session pointers
// =============================================================================

export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    rootPath: text('root_path').notNull(),
    name: text('name').notNull(),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    scriptsJson: text('scripts_json').notNull().default('[]'),
    trackedFoldersJson: text('tracked_folders_json').notNull().default('[]'),
    defaultThreadEnvMode: text('default_thread_env_mode').notNull().default('local'),
    defaultModelSelectionJson: text('default_model_selection_json'),
    autoPull: integer('auto_pull', { mode: 'boolean' }).notNull().default(false),
    iconJson: text('icon_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastOpenedAt: integer('last_opened_at').notNull()
  },
  (table) => ({
    rootUnique: uniqueIndex('uniq_projects_root').on(table.rootPath),
    archivePinRecentIdx: index('idx_projects_archive_pin_recent').on(
      table.archived,
      table.pinned,
      table.lastOpenedAt
    )
  })
)

// =============================================================================
// Home conversations
// =============================================================================

/**
 * A home-surface conversation thread.
 *
 * The title is stored verbatim: the top bar and the sidebar both ellipsise on overflow, and a
 * string truncated on the way in could never be un-truncated once the display width changed.
 */
export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull().default(''),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    // The sidebar lists newest-first and buckets by project, so both access paths stay indexed.
    updatedIdx: index('idx_conversations_updated').on(table.updatedAt),
    projectUpdatedIdx: index('idx_conversations_project_updated').on(
      table.projectId,
      table.updatedAt
    )
  })
)

export const conversationMessages = sqliteTable(
  'conversation_messages',
  {
    /** Renderer-assigned, only unique within its thread ('user-1', 'assistant-2', …). */
    id: text('id').notNull(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull().default(''),
    status: text('status').notNull(),
    /** JSON `ConversationTurnMeta` — provider, model, token usage and latency for the turn. */
    meta: text('meta'),
    /**
     * Explicit ordering rather than `created_at`: two messages of one turn are written in the same
     * millisecond, and a retry rewrites a message without moving it in the thread.
     */
    seq: integer('seq').notNull(),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    // Ids repeat across threads, so the key must be scoped by conversation — a global id PK made
    // one thread's 'user-1' collide with every other thread's.
    pk: primaryKey({ columns: [table.conversationId, table.id] }),
    threadIdx: index('idx_conversation_messages_thread').on(table.conversationId, table.seq)
  })
)

/** Durable per-conversation dirty state retained until cloud sync acknowledges that revision. */
export const conversationSyncState = sqliteTable(
  'conversation_sync_state',
  {
    conversationId: text('conversation_id').primaryKey(),
    dirtyAt: integer('dirty_at').notNull(),
    deletedAt: integer('deleted_at')
  },
  (table) => ({
    dirtyIdx: index('idx_conversation_sync_state_dirty').on(table.dirtyAt)
  })
)

/** Local-only pointer to a provider-owned native CLI transcript. */
export const localAiCliSessions = sqliteTable(
  'local_ai_cli_sessions',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id'),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    provider: text('provider').notNull(),
    projectRoot: text('project_root').notNull(),
    nativeSessionId: text('native_session_id').notNull(),
    title: text('title').notNull().default(''),
    state: text('state').notNull().default('available'),
    origin: text('origin').notNull().default('tuff'),
    expectedHeadId: text('expected_head_id'),
    syncedThroughMessageSeq: integer('synced_through_message_seq'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull()
  },
  (table) => ({
    nativeUnique: uniqueIndex('uniq_local_ai_cli_sessions_native').on(
      table.provider,
      table.projectRoot,
      table.nativeSessionId
    ),
    conversationProviderUnique: uniqueIndex('uniq_local_ai_cli_sessions_conv_provider')
      .on(table.conversationId, table.provider)
      .where(sql`${table.conversationId} IS NOT NULL`),
    projectRecentIdx: index('idx_local_ai_cli_sessions_project_recent').on(
      table.projectId,
      table.lastSeenAt
    )
  })
)

/** Local execution authority is separate from portable conversation content. */
export const conversationWorkspaces = sqliteTable(
  'conversation_workspaces',
  {
    conversationId: text('conversation_id')
      .primaryKey()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    settingsJson: text('settings_json').notNull(),
    status: text('status').notNull().default('idle'),
    queueHeld: integer('queue_held', { mode: 'boolean' }).notNull().default(false),
    activeTurnId: text('active_turn_id'),
    runId: text('run_id'),
    contextJson: text('context_json'),
    pendingRunJson: text('pending_run_json'),
    revision: integer('revision').notNull().default(0),
    updatedAt: integer('updated_at').notNull(),
    sessionRole: text('session_role').notNull().default('peer'),
    parentSessionId: text('parent_session_id'),
    rootRunGroupId: text('root_run_group_id'),
    executorKind: text('executor_kind'),
    permissionCeiling: text('permission_ceiling').notNull().default('review'),
    worktreeId: text('worktree_id'),
    environmentId: text('environment_id').notNull().default('local'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    settled: integer('settled', { mode: 'boolean' }).notNull().default(false),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    unread: integer('unread', { mode: 'boolean' }).notNull().default(false),
    snoozedUntil: integer('snoozed_until'),
    pendingSettleOnTurnEnd: integer('pending_settle_on_turn_end', { mode: 'boolean' })
      .notNull()
      .default(false),
    interactionMode: text('interaction_mode').notNull().default('default'),
    providerOptionsJson: text('provider_options_json').notNull().default('{}'),
    providerInstanceId: text('provider_instance_id')
  },
  (table) => ({
    parentSessionIdx: index('idx_conversation_workspaces_parent_session').on(table.parentSessionId),
    runGroupIdx: index('idx_conversation_workspaces_run_group').on(table.rootRunGroupId),
    organizeIdx: index('idx_conversation_workspaces_organize').on(
      table.archived,
      table.settled,
      table.pinned,
      table.snoozedUntil
    )
  })
)

export const conversationQueuedInputs = sqliteTable(
  'conversation_queued_inputs',
  {
    id: text('id').notNull(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    inputJson: text('input_json').notNull(),
    inputHash: text('input_hash').notNull(),
    priority: integer('priority'),
    position: integer('position').notNull(),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    pk: primaryKey({ columns: [table.conversationId, table.id] }),
    orderIdx: index('idx_conversation_queue_order').on(table.conversationId, table.position)
  })
)

export const conversationWorkspaceReceipts = sqliteTable(
  'conversation_workspace_receipts',
  {
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    inputHash: text('input_hash').notNull(),
    status: text('status').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({ pk: primaryKey({ columns: [table.conversationId, table.id] }) })
)

export const conversationAttachments = sqliteTable(
  'conversation_attachments',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    relativePath: text('relative_path').notNull(),
    mimeType: text('mime_type').notNull(),
    name: text('name'),
    size: integer('size').notNull(),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({ ownerIdx: index('idx_conversation_attachments_owner').on(table.conversationId) })
)

export const conversationMessageAttachments = sqliteTable(
  'conversation_message_attachments',
  {
    conversationId: text('conversation_id').notNull(),
    messageId: text('message_id').notNull(),
    attachmentId: text('attachment_id')
      .notNull()
      .references(() => conversationAttachments.id, { onDelete: 'cascade' })
  },
  (table) => ({
    pk: primaryKey({ columns: [table.conversationId, table.messageId, table.attachmentId] }),
    messageFk: foreignKey({
      columns: [table.conversationId, table.messageId],
      foreignColumns: [conversationMessages.conversationId, conversationMessages.id]
    }).onDelete('cascade')
  })
)

/** Public JSON is selected separately; snapshot bytes never enter list/get/fork projections. */
export const conversationFileReviews = sqliteTable(
  'conversation_file_reviews',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    runId: text('run_id').notNull(),
    turnId: text('turn_id').notNull(),
    projectId: text('project_id').notNull(),
    publicJson: text('public_json').notNull(),
    recordJson: text('record_json').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    ownerIdx: index('idx_conversation_file_reviews_owner').on(table.conversationId, table.createdAt)
  })
)

/**
 * Encrypted local-only TDS Design Canvas sessions keyed by SHA-256(conversationId).
 *
 * Each row holds an AES-256-GCM envelope sealed via `wrapSecureStoreValue` under the machine root
 * secret (`local-secret.v1.key`) and authenticated against `keyHash` + purpose `tds-canvas-session`.
 * Raw conversation IDs and frame/note/history plaintext are never stored unencrypted.
 */
export const tdsCanvasSessions = sqliteTable(
  'tds_canvas_sessions',
  {
    keyHash: text('key_hash').primaryKey(),
    envelope: text('envelope').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    updatedIdx: index('idx_tds_canvas_sessions_updated').on(table.updatedAt)
  })
)

/**
 * Secret Vault metadata catalog (NEVER stores plaintext secrets).
 * Ciphertext lives in `secure-store.json` under `vault.<id>` (purpose `secret-vault-entry`),
 * with optional inner `scrypt` + AES-256-GCM wrapping for `locked` entries.
 */
export const secretVaultEntries = sqliteTable(
  'secret_vault_entries',
  {
    id: text('id').primaryKey(),
    keyName: text('key_name').notNull(),
    label: text('label').notNull(),
    sensitivity: text('sensitivity').notNull(),
    approvalPolicy: text('approval_policy').notNull(),
    leaseTtlSeconds: integer('lease_ttl_seconds').notNull().default(0),
    storageBackend: text('storage_backend').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    lastUsedAt: integer('last_used_at')
  },
  (table) => ({
    keyNameUnique: uniqueIndex('uniq_secret_vault_entries_key_name').on(table.keyName),
    updatedAtIdx: index('idx_secret_vault_entries_updated_at').on(table.updatedAt)
  })
)

/**
 * Secret Vault audit trail (metadata & stable error codes ONLY — NEVER stores plaintext or paths).
 */
export const secretVaultAuditLogs = sqliteTable(
  'secret_vault_audit_logs',
  {
    id: text('id').primaryKey(),
    callId: text('call_id').notNull(),
    caller: text('caller').notNull(),
    action: text('action').notNull(),
    keyNamesJson: text('key_names_json').notNull(),
    decision: text('decision').notNull(),
    status: text('status').notNull(),
    errorCode: text('error_code'),
    durationMs: integer('duration_ms').notNull(),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    createdAtIdx: index('idx_secret_vault_audit_logs_created_at').on(table.createdAt),
    callerIdx: index('idx_secret_vault_audit_logs_caller').on(table.caller)
  })
)

// =============================================================================
// Tuffer Session Orchestration Control Plane (Local-Only)
// =============================================================================

/**
 * Durable task DAG nodes owned by the local Session Control Plane.
 * Supports idempotent delegation via `(parent_session_id, client_request_id)` when present.
 */
export const orchestrationTasks = sqliteTable(
  'orchestration_tasks',
  {
    id: text('id').primaryKey(),
    runGroupId: text('run_group_id').notNull(),
    parentSessionId: text('parent_session_id').notNull(),
    childSessionId: text('child_session_id'),
    awaitsParentSessionId: text('awaits_parent_session_id'),
    objective: text('objective').notNull(),
    executorProfileId: text('executor_profile_id').notNull(),
    modelPreference: text('model_preference'),
    dependsOnJson: text('depends_on_json').notNull().default('[]'),
    outputSchemaJson: text('output_schema_json'),
    structuredOutputJson: text('structured_output_json'),
    summary: text('summary'),
    artifactIdsJson: text('artifact_ids_json').notNull().default('[]'),
    status: text('status').notNull().default('pending'),
    hopDepth: integer('hop_depth').notNull().default(0),
    clientRequestId: text('client_request_id'),
    latestRunId: text('latest_run_id'),
    attemptCount: integer('attempt_count').notNull().default(0),
    role: text('role'),
    deliveredAt: integer('delivered_at'),
    recoveryPolicy: text('recovery_policy').notNull().default('fail_closed'),
    verificationPolicyJson: text('verification_policy_json'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    completedAt: integer('completed_at')
  },
  (table) => ({
    parentClientRequestUnique: uniqueIndex('uniq_orchestration_tasks_parent_request')
      .on(table.parentSessionId, table.clientRequestId)
      .where(sql`${table.clientRequestId} IS NOT NULL`),
    runGroupStatusIdx: index('idx_orchestration_tasks_run_group_status').on(
      table.runGroupId,
      table.status,
      table.updatedAt
    ),
    parentStatusIdx: index('idx_orchestration_tasks_parent_status').on(
      table.parentSessionId,
      table.status,
      table.updatedAt
    ),
    childSessionIdx: index('idx_orchestration_tasks_child_session').on(table.childSessionId),
    awaitsParentIdx: index('idx_orchestration_tasks_awaits_parent').on(
      table.awaitsParentSessionId,
      table.status
    )
  })
)

/**
 * Human Inbox items aggregating permission approvals, blocking worker questions,
 * and loop-budget escalations. `payload_json` holds redacted summaries/options only.
 */
export const orchestrationInboxItems = sqliteTable(
  'orchestration_inbox_items',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    taskId: text('task_id'),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('pending'),
    payloadJson: text('payload_json').notNull(),
    answerJson: text('answer_json'),
    createdAt: integer('created_at').notNull(),
    resolvedAt: integer('resolved_at')
  },
  (table) => ({
    statusCreatedIdx: index('idx_orchestration_inbox_status_created').on(
      table.status,
      table.createdAt
    ),
    sessionStatusIdx: index('idx_orchestration_inbox_session_status').on(
      table.sessionId,
      table.status,
      table.createdAt
    ),
    taskStatusIdx: index('idx_orchestration_inbox_task_status').on(table.taskId, table.status)
  })
)

/**
 * Shared orchestration whiteboard cards with an atomic exclusive lease on active `claim_repo_branch`.
 */
export const orchestrationBoardItems = sqliteTable(
  'orchestration_board_items',
  {
    scopeId: text('scope_id').notNull(),
    key: text('key').notNull(),
    status: text('status').notNull().default('open'),
    summary: text('summary').notNull().default(''),
    ownerSessionId: text('owner_session_id'),
    claimRepoBranch: text('claim_repo_branch'),
    unblocksJson: text('unblocks_json').notNull().default('[]'),
    artifactIdsJson: text('artifact_ids_json').notNull().default('[]'),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    pk: primaryKey({ columns: [table.scopeId, table.key] }),
    activeClaimUnique: uniqueIndex('uniq_orchestration_board_active_claim')
      .on(table.claimRepoBranch)
      .where(
        sql`${table.claimRepoBranch} IS NOT NULL AND ${table.claimRepoBranch} != '' AND ${table.status} NOT IN ('completed', 'cancelled')`
      ),
    scopeUpdatedIdx: index('idx_orchestration_board_scope_updated').on(
      table.scopeId,
      table.updatedAt
    ),
    ownerIdx: index('idx_orchestration_board_owner').on(table.ownerSessionId)
  })
)

/**
 * Content-addressed metadata for redacted orchestration artifacts stored under
 * `userData/orchestration-artifacts/`.
 */
export const orchestrationArtifacts = sqliteTable(
  'orchestration_artifacts',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    taskId: text('task_id'),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    relativePath: text('relative_path').notNull(),
    byteSize: integer('byte_size').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at')
  },
  (table) => ({
    sessionCreatedIdx: index('idx_orchestration_artifacts_session_created').on(
      table.sessionId,
      table.createdAt
    ),
    taskIdx: index('idx_orchestration_artifacts_task').on(table.taskId),
    sha256Idx: index('idx_orchestration_artifacts_sha256').on(table.sha256),
    expiresIdx: index('idx_orchestration_artifacts_expires').on(table.expiresAt)
  })
)

/**
 * Local-only context transfer lineage (`fork` / `merge_back`) supporting `sourcePoint`
 * traceability and `tuff_session_transfer(action='status')`.
 */
export const orchestrationContextTransfers = sqliteTable(
  'orchestration_context_transfers',
  {
    id: text('id').primaryKey(),
    action: text('action').notNull(),
    sourceSessionId: text('source_session_id').notNull(),
    targetSessionId: text('target_session_id').notNull(),
    sourcePointJson: text('source_point_json'),
    checkpointSeq: integer('checkpoint_seq'),
    status: text('status').notNull().default('completed'),
    summary: text('summary'),
    artifactIdsJson: text('artifact_ids_json').notNull().default('[]'),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    sourceIdx: index('idx_orchestration_context_transfers_source').on(
      table.sourceSessionId,
      table.createdAt
    ),
    targetIdx: index('idx_orchestration_context_transfers_target').on(
      table.targetSessionId,
      table.createdAt
    )
  })
)

/**
 * Local-only multi-repository worktree bindings for sessions spanning multiple tracked repos.
 */
export const orchestrationSessionWorktrees = sqliteTable(
  'orchestration_session_worktrees',
  {
    sessionId: text('session_id').notNull(),
    repoRoot: text('repo_root').notNull(),
    worktreeId: text('worktree_id').notNull(),
    worktreePath: text('worktree_path').notNull(),
    branch: text('branch').notNull(),
    primaryFlag: integer('primary_flag', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull()
  },
  (table) => ({
    pk: primaryKey({ columns: [table.sessionId, table.repoRoot] }),
    worktreeIdx: index('idx_orchestration_session_worktrees_worktree').on(table.worktreeId)
  })
)

/**
 * Local-only persistent orchestration schedules (interval, fixed_time, once, webhook).
 */
export const orchestrationSchedules = sqliteTable(
  'orchestration_schedules',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id'),
    boundSessionId: text('bound_session_id'),
    title: text('title').notNull(),
    prompt: text('prompt').notNull(),
    scheduleType: text('schedule_type').notNull(),
    scheduleJson: text('schedule_json').notNull(),
    bindToCurrentThread: integer('bind_to_current_thread', { mode: 'boolean' })
      .notNull()
      .default(false),
    freshSession: integer('fresh_session', { mode: 'boolean' }).notNull().default(false),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    executorProfileId: text('executor_profile_id').notNull(),
    modelPreference: text('model_preference'),
    permissionCeiling: text('permission_ceiling').notNull().default('review'),
    environmentId: text('environment_id').notNull().default('local'),
    nextRunAt: integer('next_run_at'),
    lastRunAt: integer('last_run_at'),
    lastRunSessionId: text('last_run_session_id'),
    webhookId: text('webhook_id'),
    clientRequestId: text('client_request_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    sessionRequestUnique: uniqueIndex('uniq_orchestration_schedules_session_request')
      .on(table.boundSessionId, table.clientRequestId)
      .where(sql`${table.clientRequestId} IS NOT NULL`),
    webhookIdUnique: uniqueIndex('uniq_orchestration_schedules_webhook_id')
      .on(table.webhookId)
      .where(sql`${table.webhookId} IS NOT NULL`),
    enabledNextIdx: index('idx_orchestration_schedules_enabled_next').on(
      table.enabled,
      table.nextRunAt
    ),
    projectIdx: index('idx_orchestration_schedules_project').on(table.projectId, table.updatedAt)
  })
)

/**
 * Local-only webhook delivery replay & coalesce ledger (stores hashes only, never raw secrets).
 */
export const orchestrationWebhookDeliveries = sqliteTable(
  'orchestration_webhook_deliveries',
  {
    id: text('id').primaryKey(),
    scheduleId: text('schedule_id').notNull(),
    replayKey: text('replay_key'),
    coalesceKey: text('coalesce_key'),
    status: text('status').notNull(),
    payloadHash: text('payload_hash').notNull(),
    receivedAt: integer('received_at').notNull(),
    expiresAt: integer('expires_at')
  },
  (table) => ({
    replayUnique: uniqueIndex('uniq_orchestration_webhook_replay')
      .on(table.scheduleId, table.replayKey)
      .where(sql`${table.replayKey} IS NOT NULL`),
    coalesceIdx: index('idx_orchestration_webhook_coalesce').on(
      table.scheduleId,
      table.coalesceKey,
      table.receivedAt
    )
  })
)

/**
 * Local-only durable structured output contracts surviving restarts and multi-turn asks.
 */
export const orchestrationOutputContracts = sqliteTable(
  'orchestration_output_contracts',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    runId: text('run_id'),
    taskId: text('task_id'),
    schemaJson: text('schema_json').notNull(),
    submittedJson: text('submitted_json'),
    accepted: integer('accepted', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    sessionIdx: index('idx_orchestration_output_contracts_session').on(
      table.sessionId,
      table.updatedAt
    ),
    runIdx: index('idx_orchestration_output_contracts_run').on(table.runId)
  })
)

/**
 * Local-only durable RunGroup loop & token/cost budgets (replaces `.budget-epochs.json`).
 */
export const orchestrationRunGroupBudgets = sqliteTable('orchestration_run_group_budgets', {
  runGroupId: text('run_group_id').primaryKey(),
  epoch: integer('epoch').notNull().default(0),
  autoTurnCount: integer('auto_turn_count').notNull().default(0),
  pingPongJson: text('ping_pong_json').notNull().default('{}'),
  policyJson: text('policy_json'),
  totalInputTokens: integer('total_input_tokens').notNull().default(0),
  totalOutputTokens: integer('total_output_tokens').notNull().default(0),
  estimatedCostUsd: real('estimated_cost_usd').notNull().default(0),
  maxTokens: integer('max_tokens'),
  maxCostUsd: real('max_cost_usd'),
  updatedAt: integer('updated_at').notNull()
})

/**
 * Local-only federated remote execution environment registry.
 * Authentication tokens are NEVER stored here; only opaque `local-secret` key refs are kept.
 */
export const orchestrationEnvironments = sqliteTable(
  'orchestration_environments',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
    endpointUrl: text('endpoint_url'),
    accessCeiling: text('access_ceiling').notNull().default('read-only'),
    status: text('status').notNull().default('pending'),
    preferencesJson: text('preferences_json').notNull().default('{}'),
    tokenKeyRef: text('token_key_ref'),
    lastSeenAt: integer('last_seen_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull()
  },
  (table) => ({
    statusIdx: index('idx_orchestration_environments_status').on(table.status, table.updatedAt)
  })
)
