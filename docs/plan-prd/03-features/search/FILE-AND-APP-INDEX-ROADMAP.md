# 文件与应用索引 Roadmap

> 状态：Roadmap / 未排期
> 更新时间：2026-11-29
> 范围：应用发现、文件扫描与过滤、名字查询、索引存储
> 非目标：全局执行顺序（服从 [`TODO.md`](../../TODO.md)）；Windows Everything 路径；正文语义召回的 Provider 验收（活审计 B1）

## 1. 基线：2026-10-20 已交付

| 项 | 改动 | 实测 |
| --- | --- | --- |
| 应用发现 | Spotlight 结果与有界目录遍历取并集。遍历深度 2，与 `/Applications` 的监听深度一致；symlink 的目标在搜索根之外才按链接收录；mdfind 失败时只用遍历结果 | Spotlight 正常时 199 个，与线上一致、0 重复；Spotlight 失败时 179 个（改前为 0） |
| fd 剪枝 | `fileFilterService.getTraversalPruneGlobs(root)` 交给 fd 的 `--exclude`，只剪任何上下文都会排除的目录 | 同一个工作区：fd 枚举 1,892,378 → 110,257 条，收录集合 70,464 条不变 |
| #1727 生效 | 入库检查不再在没有兄弟目录的情况下二次判定 `build`、`tmp` 这类名字；规则改为「旁边或上层（不含 home）有项目标记即为项目」 | 同一个工作区新增收录 83 个，全在项目外；fd 后端与 legacy walker 逐条一致，均为 70,616 个 |
| 冗余关键词索引 | 不再新建 `idx_keyword_mappings_provider_item`；writer 就绪 60 秒后以后台优先级 DROP | dev 库释放 419 MB，查询计划不变 |
| 索引大小上限 | `search-index.db` 不超过 8 GiB 与所在卷容量 2% 中的较小者。两条写连接都设 `PRAGMA max_page_count`；启动时主库文件已超限就删掉重建；扫描撞满记为 `FILE_INDEX_STORAGE_FULL`，文件源继续处理删改；设置页显示占用与上限。契约见[数据库写入契约](../../../engineering/specs/main-process/database-write-contracts.md) | 起因：一台机器的索引长到 47.2 GB，磁盘只剩 3.8 GiB。隔离实例实测：9 GiB 的旧库启动即删并重建；10 MiB 上限下主库停在 2621/2621 页，删 50 个文件 5 秒内出索引并腾出 216 页，随后 30 个新文件补进；再灌 2,000 个只收 12 个，没有重扫；修改照常；重启后满库保留 |
| 文件关键词只来自文件名 | 文件条目不再为描述、路径、祖先目录和类型词写关键词行；目录名交给 FTS `path` 列，类型词并入 FTS `tags`。关键词规则版本 3 → 4，存量数据靠回填重写。契约见搜索字符集与标识契约第 4 节 | 同一批 4,232 个文件：112.5 MB → 58.5 MB，关键词行 231,495 → 115,356。17 个查询里按名字搜第一名不变；按目录或类型搜改为 bm25 排序；混合查询变好（`core app` 的第一名变成 `touch-app-core.ts`） |
| 空间回收 | 新库开 WAL 前设 `auto_vacuum = INCREMENTAL`；老库第一次完整 VACUUM 时转换。完整 VACUUM 的磁盘门槛改为「2 × 存活数据 + 1 GiB」；增量回收每步最多 64 MiB；每次开机关键词回填后自动检查一次 | 旧库 425.9 MB（其中 308 MB 空闲页）开机后自动压到 56.7 MB，用时 0.85 s；之后 102.6 MB 空闲页分两步增量回收 |
| 不收录 worktree | 监听根之下的 linked worktree（`.git` 是指向 `<仓库>/worktrees/<名字>` 的文件）不再收录：全量扫描、按子目录分块的扫描、监听事件、子树对账和原生搜索结果都按同一条规则跳过，清理时淘汰已有的行，以 worktree 的 `.git` 为证据。用户直接选为根的 worktree 和 submodule 照常收录。契约见[索引提交与刷新契约](../../../engineering/specs/main-process/index-commit-refresh-contracts.md)的 linked worktree 一节 | 7 + 7 个文件的测试目录，隔离实例：新 profile 只收主仓库的 7 个；运行中新建 worktree 收 0 个；旧代码建的库换新代码后 10 秒内淘汰 worktree 的 7 行。第一版漏了按子目录分块的扫描（分块从 worktree 本身开始走，而一次遍历从不检查自己的起点），新 profile 里 14 个全收，补上后为 7 个 |
| `file-provider.ts` 拆分 | 开机一次性任务、搜索结果条目、扫描流、`files` 行写入和日志各自成模块（`services/file-provider-boot-pass-service.ts` 等 5 个），行为不变 | 代码行 3,551 → 2,851，棘轮同步收紧。core-app 全量测试除缺 corepack 的脚本测试和原生截图集成测试外全部通过（同样的失败在 master 上一致复现）；隔离实例里启动、扫描、搜索、监听增删改、开机任务和关停均正常（搜索之后退出会卡满 8 秒，拆分前的代码同样如此，见 E3） |
| 关键词改用整数文档 id（A10，10-21） | 关键词行从 `keyword_mappings` 挪到 `search_keyword_postings`，用整数文档 id 代替完整路径，路径只在 `search_index_meta` 存一份。读取同时读两种布局；旧行在维护轮里按行 id 区间先删后插地搬空，上限下也搬得动。随之修了两处上限问题：部分唯一索引放进迁移 0055，writer 初始化在迁移过的库上不再需要新页；初始化撞满时删库重建（`SEARCH_INDEX_SETUP_STORAGE_FULL`），不退回主库。契约见[数据库写入契约](../../../engineering/specs/main-process/database-write-contracts.md)的 A10 场景 | 同一批 4,251 个文件：关键词表连索引 55.39 MB → 10.05 MB（−81.8%），文件 67.2 MB → 19.8 MB（−70.5%），每个文件约 4.7 KB（改前 15.8 KB）。全新建库与由旧快照升级两条路径的 122,737 行都与改前逐行相同，17 个查询的完整结果一致。升级后开机约 2 分钟开始搬，不到 12 秒搬完，同一次开机回收 47.4 MB。上限附近的升级（余量 0–8 页、三种旧行排列）由真实 libSQL 用例覆盖，没有在隔离实例里跑 |
| 删除预留（10-21） | 新数据（`files` 里还没有的路径，以及给还没有正文的文件写正文）在剩余页降到预留时就被拒，报 `SQLITE_FULL: SEARCH_INDEX_RESERVE_REACHED`，按满库处理。预留取上限的 2%，限定在 256–16,384 页，且不超过上限的四分之一；已收录文件的修改、替换正文和删除照常可用。契约见[数据库写入契约](../../../engineering/specs/main-process/database-write-contracts.md)的 A18 场景 | 起因：一页不剩时，64 个分散文件的删除批次失败，磁盘上删掉的文件一直留在满库里；真实 libSQL 实测 4,000 个文件的库要 32 个空闲页，20,000 个要 64 个。2,000 页上限的用例：写满后剩余页停在预留之内，已收录文件照常更新，之后每 64 个一批删掉散布全表的文件，全部成功。没有在隔离实例里跑 |
| 容量模式（A18，10-21） | 扫描因预留被拒时抬一次地平线：抽样取最旧的一成，且不晚于 30 天前。维护轮按行 id 分窗清扫修改与创建时间都不晚于地平线的文件，在 Tuff 里打开过或固定过的保留；清扫删掉文件后重新扫描。全量扫描、对账、子树对账和监听事件都不再收地平线之前的文件，手动添加不受限。清空索引时一并清掉地平线。设置页提示哪个日期之前的文件已移出。契约同上 | 真实 writer 写满 6 MiB 上限（1,170 个文件，60–2,000 天前）：一次抬升把地平线放在约 1,805 天前，清掉 117 个，之后 50 个新文件收下 40 个（分散删除腾出的整页少于删掉的字节）；打开过、固定过的保留，只搜索过的照样清掉。14 种改法各有用例失败。没有在隔离实例里跑：验证时本机开着 dev 实例 |
| 维护轮与空闲退出撞车（E1，10-31） | 空闲维护片先等 worker 终止确认再发 RPC（`awaitRetirementBeforeMaintenance`，上限 3 秒 = 优雅关闭 2 秒 + 终止 1 秒），不再撞上正在关闭的 worker 报 `SEARCH_INDEX_WORKER_TERMINATION_UNCONFIRMED:pending` 后 250 ms 重排。等待可被维护轮取消信号打断；屏障始终不结束仍按原样报 `pending`；非维护写入的立即拒绝契约不变 | `search-index-worker-client.test.ts` 新增 3 个用例：屏障未结束时维护片不落地、解除后才在新 worker 上发一次、屏障不结束时 3000 ms 后仍报 `pending`、等待中取消立即返回。去掉等待后第一个用例立即 settle（`settled` 为 true）失败；该文件 32 个用例全过。没有在隔离实例里复测日志噪音是否消失 |
| 删掉零调用方索引（A14，11-22） | PR `#2248`（`4cfad6a87`）：停止在 `SearchIndexService`、`SearchIndexDocumentStore` 与 `db/schema.ts` 新建 `idx_keyword_mappings_keyword`、`idx_keyword_mappings_provider_cursor`、`idx_search_index_meta_updated_at`（历史迁移 `0021_search_index_meta.sql` 与 `file_fts` 保持不动），并在 `SearchIndexWriter` 就绪 60 秒后后台 `DROP INDEX IF EXISTS`；保留 `keyword_mappings` 及 `idx_keyword_mappings_provider_keyword`、`idx_keyword_mappings_provider_item_keyword` 以兼容 A10 双读、`INDEXED BY` 与降级回写；移除 `db/utils.ts` 3 个无调用方关键词辅助函数，并让 `search-index-migration-preflight`、`search-split-topology-verify` 与 `check-search-index-writers` 同步覆盖 `search_keyword_postings` | 真实 libSQL 与契约回归共 21 个测试套件 / 229 个用例通过，`legacyFileFtsMigrationPolicy.status=retained`。验证时本机运行着 `/Applications/Tuff.app`，没有启动隔离 Electron 实例量实库回收体积 |
| 停写未读扩展与分窗清理遗留项（A15，11-22） | PR `#2250`（`5693e3b8a`）：全仓核实 `file_extensions` 的 `key = 'keywords'` 无任何搜索、UI 或推荐读取方（FTS `tags` 与文件名关键词来自 `mapFileToIndexedSourceRecord` 与 `file-index-worker.ts`，类型过滤读 `files.extension`），`FileProviderExtensionService.processFileExtensions` 退役为空操作；新增开机任务 `FileProviderLegacyExtensionsCleanupService`（版本门控 `v1`，排在 `compactSearchIndex('boot-check')` 之前），先完成合规 PNG `data:` 图标落盘迁移，再按主键 `file_id` 分窗（`LIMIT 500`，不触碰 `content_chunks` 溢出页）经单写者边界清掉孤儿 `file_extensions`、`type = 'file'` 的 `keywords` 与残留 `data:` 图标/缩略图，不动 `type = 'app'`；`file_fts` 按 R3 契约保留不改 | 真实 libSQL 用例（`file-provider-legacy-extensions-cleanup-service.test.ts` 4 个用例，验证分窗清理、合规 PNG 先转文件、`content_chunks` 零读取与 `type = 'app'` 保护）及 `addon/files/` 全量 91 个套件 / 914 个用例通过。验证时本机运行着 `/Applications/Tuff.app`，未在隔离 Electron 实例跑实库测量 |
| 清理孤儿与旧模型文件向量（A16，11-22） | PR `#2250`（`5693e3b8a`）：`cleanupFileIndex` 在 split 开启时严格经 `searchIndexWriter.execWrite` 执行（writer 不可用时 fail-closed，不退回主线程直写 `search-index.db`），清理非 `app` 及孤儿 `file_extensions`，并在 UI 未传 `includeEmbeddings` 时默认清掉 `source_type = 'file'` 向量（显式传 `false` 时仍清掉无存活 `files` 行的孤儿文件向量），不动 `source_type != 'file'` 与 `type = 'app'`；`EmbeddingService` 新增 `cleanupStaleEmbeddings()` 与 `onActiveModelChanged` 钩子（接入开机流水线），按 `id` 分窗删除孤儿及非当前文本/图像模型的文件向量，并把受影响存活文件的 `embedding_status` 与 `file_index_progress.status` 重置为 `'pending'` | 真实 libSQL 双拓扑用例通过（`storage-maintenance.test.ts` 8 个用例含 split fail-closed，`embedding-service.split.test.ts` 35 个用例含模型切换重排与并发写入栅栏）。验证时本机运行着 `/Applications/Tuff.app`，未在隔离 Electron 实例跑实库测量 |
| `SQLITE_BUSY` 不再锁死文件源（E2，11-22） | PR `#2250`（`5693e3b8a`）：`classifyRunFailure` 对 `SQLITE_BUSY`（`FILE_INDEX_DATABASE_BUSY`，`retryable: true`）置 `halts: false`，保持 `initializationFailed = false`（`FileIndexedSource.getStatus()` 同步报告 `health = 'degraded'`），使瞬时锁竞争不再阻断后续监听事件、启动重试与手动重建，真正不可重试的扫描错误（`FILE_INDEX_SCAN_FAILED`）仍置 `initializationFailed = true`；同时在 `resetIndexedSourceRuntimeState` 成功后及 `rebuildIndex` 触发 `scanSource(ManualRebuild)` 前清零 `initializationFailed` 与 `initializationFailure` | `file-provider-startup.test.ts`（55 个用例）与 `file-indexed-source.test.ts`（19 个用例）覆盖 `SQLITE_BUSY` 瞬时失败、自动重试恢复、致命错误停机与手动重建/重置前解除锁死。验证时本机运行着 `/Applications/Tuff.app`，未在隔离 Electron 实例复测 |
| 搜索推送改单向通知消除退出卡顿（E3，11-22） | PR `#2249`（`1591d7717`）：`core-box/ipc.ts` 的 `createSenderSearchSink` 将 `CoreBoxEvents.search.{update,noResults,end}` 三条 `void` 通知从等待回包的 `await transport.sendTo(...)`（每条挂 60 秒 `CHANNEL_DEFAULT_TIMEOUT` 并串行排在 `SearchSession.deliveryTail` 上）改为单向 `transport.notifyTo(sender, event, payload, plugin)`，消除阻塞 `SearchEngineCore.destroy()` → `sessionRegistry.destroy()` 超出 8 秒退出预算的悬空会话，同时保留索引排空失败时的 `SEARCH_CORE_INDEX_DRAIN_FAILED` `AggregateError` fail-closed 契约 | `search-core.contracts.test.ts` 与 `core-box/ipc.test.ts`（共 8 个套件 / 152 个用例）用确定性假时钟复现修复前卡满退出预算并验证修复后立即结算（含 60 秒窗口后、空查询 `noResults` 与采集中途退出）。验证时本机运行着 `/Applications/Tuff.app`，未在隔离 Electron 实例复测 |
| 维护片连续失败指数退避（E5，11-22） | PR `#2247`（`9762f3e24`）：`IndexMaintenanceRunner` 记录连续非取消失败次数（覆盖维护片执行、提交发布与提交确认），退避延迟按 `1s → 2s → 4s → 8s → 16s → 32s → 60s` 封顶；在重新 `start()`/`stop()` 或非 `deferred` 维护片（含待确认通知链路）完整成功后清零退避，空闲/未就绪跳过与 `result.deferred` 保持既有计数且正常推进仍维持 `250ms`（全部完成时 `60_000ms`） | `index-maintenance-runner.test.ts` 新增 7 个确定性假时钟用例（连同 `app-index-maintenance-service.test.ts` 共 9/9 通过），覆盖 `1s..60s` 阶梯、发布/确认失败退避、`deferred` 保序与成功复位。验证时本机运行着 `/Applications/Tuff.app`，未在隔离 Electron 实例复测 |
| `file-provider.ts` F1 纯记录映射与 F3 清理（11-23） | PR `#2263`（`f22d7f9c6`）：将 F1 纯记录映射抽离至 `file-provider-record-mapper.ts`（批量发布逻辑与变更租约顺序保持原处不动），并完成 F3 清理（删除 4 个无生产调用方的公开成员、抽离重复 yield/abort 异步辅助函数至 `file-provider-async-utils.ts`） | `file-provider.ts` 降至 **2,650 代码行**（`.github/module-size-ratchet.json` 棘轮同步收紧 `2,790 -> 2,650`）；单测与契约回归通过，验证时本机运行着 `/Applications/Tuff.app`，未在隔离 Electron 实例实测 |
| 索引上限暂停与磁盘不足区分（A6，11-23） | PR `#2268`（`813446aac`）：在 `FileIndexContentStorage['status']` 与 `projectContentStorage` 新增 `'index-full'` 状态；`FileProviderContentCapacityService` 将 `SEARCH_INDEX_RESERVE_REACHED`、`FILE_INDEX_STORAGE_FULL` 以及磁盘剩余 `>= 3 GiB` 时的裸 `SQLITE_FULL` 归类为 `'index-full'`，不再在 30 秒轮询下因磁盘有空而反复恢复撞满，同时保持 `ENOSPC` / 磁盘 `< 3 GiB` / 设置写盘失败走 `'low-space'`；通过 `notifyIndexSpaceFreed()` / `clearIndexFullPause()`（接入容量淘汰 `onCapacityEvicted`、压缩 `compactSearchIndex`、配置清理、索引重建/清空与关闭正文索引清理）及 `getIndexStorage` 低于基线且留出双倍预留余量检测触发恢复并复核磁盘空间；`SettingFileIndex.vue` 与 `en-US.json`/`zh-CN.json` 展示独立的索引已满标题、占用摘要、恢复说明与确认提示，不再误报「磁盘空间不足」 | `packages/utils` `file-index-projection.test.ts`（18/18）与 `apps/core-app` `addon/files/` 全量 + `SettingFileIndex.capacity.test.ts` + `translation-coverage.test.ts` 共 95 个套件 / 956 个用例、`typecheck:node`/`typecheck:web` 与棘轮校验（`file-provider.ts` 保持 `2,650 / 2,650`）全通过；验证时本机运行着 `/Applications/Tuff.app`，未启动隔离 Electron 实例实测 |
| 应用目录未稳定进入重试阶梯（B1，11-23） | PR `#2267`（`74680997e`）：从 `app-provider.ts` 抽离 `_waitForItemStable` 及探针/稳定窗口常量（`300ms` / `250ms`）至 `apps/core-app/src/main/modules/box-tool/addon/apps/app-provider-item-stability.ts`，提供支持 `AbortSignal` 的结构化 `ItemStabilityResult`（`stable \| changing \| missing \| error \| aborted`）；`AppProvider.processAppPath` 将 `changing` 与非缺失 `error` 接入既有有界、按路径去重的重试阶梯（`2s/8s/30s` + 有界 3 轮死信），保持 `missing`（`ENOENT`/`ENOTDIR`）终止态并在关停时清理在途等待与定时器 | `app-provider.ts` 降至 **3,868 代码行**（`.github/module-size-ratchet.json` 棘轮由 `3,878` 收紧至 `3,868`）；`addon/apps/` 26 个套件 / 298 个用例（含 `app-provider-item-stability.test.ts` 12 项与 `app-provider.realtime-freshness.test.ts` 6 项新增 B1 用例）与 `typecheck:node` 全通过；验证时本机运行着 `/Applications/Tuff.app`，未启动隔离 Electron 实例实测 |
| 向量改为 Float32 BLOB 存储（A2，已落地 `d4bd5f915`） | `apps/core-app/src/main/db/schema.ts:39-58,290` 与 `embedding-vector-codec.ts` 将 `embeddings.embedding` 新写入改为小端 `float32 BLOB`（768 维 3,072 字节，列亲和性保持 `TEXT` 免重建表），读写两端及 `search-index-read-worker.ts` 均兼容旧 JSON 文本；`file-provider-embedding-blob-migration-service.ts` 在开机任务中分批将存量 JSON 行转为 BLOB（同步记录见 [`TODO.md`](../../TODO.md#L50)） | `embedding-vector-codec.test.ts`、`file-provider-embedding-blob-migration-service.test.ts`、`embedding-service.split.test.ts` 与 `search-index-read-worker.integration.test.ts` 覆盖编解码、分批迁移与双格式读取（未单列线上大库召回 p50/p95 对比数据） |
| 100k 分页对账与持久化内存基准（R3，11-27） | PR `#2333`（`9c75810aa`）：新增真实 Node + 真实 libSQL 基准 `apps/core-app/scripts/file-reconcile-memory-benchmark.mjs`（驱动 `scanDirectoryBatches`、对账服务、`SqliteFileIndexPersistenceRepository` 与 keyset 分页，`batch=500`、`page=64`、5% 增/改/删） | `25k` steady（`pages=411, peakRSS=202.8 MiB, peakHeap=56.1 MiB, retained=1.4 MiB`）、`25k@64MiB`（`peakRSS=180.1 MiB, peakHeap=54.7 MiB, retained=-0.7 MiB`）、`100k` steady（`pages=1641, peakRSS=241.5 MiB, peakHeap=89.1 MiB, retained=-1.7 MiB`）、`100k@128MiB`（`peakRSS=169.6 MiB, peakHeap=61.4 MiB, retained=-0.6 MiB`）与中途取消（`25k`, `--cancel-at 5000`, `pages=0` 零破坏性删除）全数 `fds=1->1`、`parity=OK`，对账/持久化路径未发现无界分配缺陷；`#318` / `#480` 仍保持开放，待后续发布与真实大目录复核后收口 |

## 2. 实测：索引为什么这么大（2026-10-20）

测法：对两个 profile 的 `search-index.db` 做 APFS 克隆（`cp -c`），用 `dbstat` 按表和索引汇总。

| | 正式版（只索引文件名） | dev（开过正文索引） |
| --- | --- | --- |
| 文件大小 | 1,926 MB | 7,271 MB，其中空闲页 1,208 MB |
| 收录文件 | 65,642 | 58,814 |
| `keyword_mappings` 及其 5 个索引 | 1,788 MB（93%） | 1,534 MB |
| FTS（内容表加倒排） | 75 MB | 2,076 MB |
| `files` | 12 MB | 1,346 MB，其中正文 1,308 MB |
| `embeddings` | 0 | 745 MB，46,196 行 JSON，每行约 16 KB |
| `file_extensions` | 7 MB | 316 MB，其中 `content_chunks` 290 MB |

只索引名字时每个文件约 29 KB，几乎全花在关键词上：每个文件约 49 行，每行用完整路径（平均 108 字节）作 `item_id`，`(provider, item, keyword)` 和 `(provider, item)` 两个索引又各存一遍路径。按来源拆分 321 万行（脚本把每行与所属文件的文件名、祖先目录比对）：

| 来源 | 行数占比 | 说明 |
| --- | --- | --- |
| 文件名的 n-gram | 32.5% | 只在精确、前缀和 FTS 都零命中时才读，且只取 8 个种子 × LIMIT 80、无排序 |
| 不在文件名里的 n-gram | 22.3% | 来自类型标签：`code`、`typescript` 作为别名进入 n-gram 来源 |
| 祖先目录分词 | 15.7% | `users`、`talexdreamsoul` 各 65,742 行，即每个文件一行 |
| 路径短语 | 13.2% | 包括把整条路径当成一个关键词，只有查询等于整串时才命中 |
| 文件名分词 | 9.2% | |
| 类型标签、首字母缩写 | 7.1% | |

被 1,000 个以上文件共享的关键词占全部行数的 71.8%。

其他事实：

- 文件只增不缩。`auto_vacuum` 关闭；VACUUM 只在关闭正文索引之后、且磁盘剩余达到文件 2.5 倍时运行；FTS5 从不 optimize；「清理」只做 DELETE。所以文件停在历史峰值上，峰值里包括 09-26 之前每个文件一份的 base64 图标、开过的正文和向量、旧规则收录的行、重建时的暂存。
- 设置里的存储视图只统计主库，看不到 `search-index.db` 的构成。
- 收录不等于使用：dev profile 三周里有 1,297 个文件进过结果，打开过的只有 1 个；同期应用有 26 个、共 48 次。
- 同名且同大小的文件有 15,712 个副本（占 24%），多数来自 worktree 和多份检出。过滤策略本身没漏：`node_modules`、`.git`、隐藏目录、`~/Library` 下都是 0 个。
- 推算：只索引名字时每个文件 23–29 KB，8 GiB 上限约能放 30 万个文件。47.2 GB 相当于约 160 万个文件，或者文件更少但历史上开过正文索引。没拿到那台机器的库，这条是推测。

全量扫描时，新文件按每块最多 10 条写入，每块之后至少停 250 ms。2 万个新文件光节流就要 8 分钟以上，枚举耗时不到总耗时的千分之一。

## 3. 待办

按主题分组，不代表全局优先级。

### A. 存储

| ID | 事项 | 证据 | 前置与验收 |
| --- | --- | --- | --- |
| A1 | 正文只存一份 | 正文同时存在 `files.content`、FTS 内容表和 `content_chunks` | 先查清三份各自的读者（片段、向量、FTS）。FTS 改为 external content 需要迁移和重建。验收：同一组查询的结果与片段不变，体积下降 |
| A2 | 向量改为 Float32 二进制存储（已完成，`d4bd5f915`，见上方「向量改为 Float32 BLOB 存储」） | 768 维向量原先每行存成 16 KB 的 JSON，换成小端 Float32 BLOB 为 3,072 字节 | 已在 `apps/core-app/src/main/db/schema.ts:39-58,290`、`embedding-vector-codec.ts`、`search-index-read-worker.ts` 与 `file-provider-embedding-blob-migration-service.ts` 落地读写双格式兼容与开机分批迁移（见 [`TODO.md`](../../TODO.md#L50)）；单测与读 worker 集成回归通过，线上大库语义召回 p50/p95 对比未单列采集 |
| A3 | 收缩 n-gram 关键词 | 已并入 A12，那里有 2026-10-20 的实测和读取路径 | — |
| A4 | VACUUM 门槛（已完成 10-21，见上方「空间回收」） | 要求空闲空间达到文件大小的 2.5 倍（19 GB），本机只有 14 GB，所以 1.27 GB 空闲页一直回收不了（冗余索引退役后是 1.69 GB）。用户侧的表现：「清理」只做 DELETE，47.2 GB 的那台机器清理几次文件都没变小 | 改为按「2 ×（文件 − 空闲页）+ 余量」计算，或一次性切到 `auto_vacuum = INCREMENTAL` 后用 `incremental_vacuum` 分批回收 |
| A5 | legacy（非 split）库里的冗余索引 | 在主线程 DROP 会卡住 UI，所以没处理 | split 默认开启，只影响回滚到 `=0` 的用户 |
| A6 | 索引满时正文索引每 30 秒撞一次（已完成 11-23，见上方「索引上限暂停与磁盘不足区分」） | 原先正文写入遇到 `SQLITE_FULL` 只暂停 30 秒并按磁盘剩余 ≥ 3 GiB 自动恢复，索引到上限而磁盘有空时每 30 秒循环撞满且设置页误报「磁盘空间不足」 | 已通过 PR `#2268`（`813446aac`）将索引上限暂停独立为 `'index-full'` 状态，停止 30 秒自动恢复循环，待淘汰/压缩/清理/重建或索引占用回落至安全余量后复核磁盘空间再恢复，设置页显示索引已满提示；单测与类型检查通过（未在运行 `Tuff.app` 的本机另启隔离 Electron 实例） |
| A7 | 到上限后首轮扫描永远完成不了 | 根没有完成记录，所以每次启动都全量走一遍（只增不删），撞满即止（已实测）；也进不了按过期触发的对账，离线删除只在过期结果被展示时才清掉（代码追踪）。10-21 容量模式之后：撞满会抬地平线并清扫，清扫删掉文件后扫描重跑并跳过地平线之前的文件，按代码几轮之后能走完（未在隔离实例实测）；满库全是近 30 天的文件时仍然走不完 | 不能把没走完的扫描当成删除授权（数据库写入契约）。先定上限下的覆盖记录该怎么写 |
| A8 | 上限不计 `.corrupt` 隔离副本 | 损坏库会保留一份 `.corrupt`，最坏情况下占用是上限的两倍 | 决定超限时删掉副本还是计入上限 |
| A9 | legacy（非 split）模式没有上限 | 索引表在 `database.db` 里，不能整库删掉重建 | 只影响 `TUFF_DB_SEARCH_SPLIT_ENABLED=0` 的应急回退 |
| A10 | 关键词的 `item_id` 改用整数文档 id（已完成 10-21，见上方「关键词改用整数文档 id」） | 每行省掉两份路径（平均 108 字节），预估为关键词表加索引的 40–55% | 实测省 81.8%，搜索结果不变。库里没有统计信息，三条按文档 id 取行的语句一度把整个来源走一遍，已改为 `+provider_id`。残留：上限下、旧表搬空之前，关键词有变化的旧文档仍按文档整份搬，旧行分散时这次写入可能撞满；关键词回填下次开机重试，维护轮的按行搬迁不受影响 |
| A11 | 不再给每个文件写路径类关键词（已完成 10-21） | 祖先目录分词 15.7%，路径短语 13.2%；FTS 的 `path` 列已经覆盖目录名匹配 | 目录名命中改由 FTS 计分（权重 0.3，原来精确关键词加成 0.45），先对一组查询比较排序 |
| A12 | n-gram 改造（类型词的 n-gram 已于 10-21 去掉，文件名的 n-gram 保留） | 占 54.8% 的行，其中 22.3% 不在文件名里；只在其他通道全部零命中时才读，且读法近似随机 | 先停掉类型标签的 n-gram；再决定换成只针对文件名的 FTS5 trigram，或者干脆不要 |
| A13 | 类型词不再作为每个文件的别名（已完成 10-21） | `code`、`typescript` 这类词每个文件一行，还会进 n-gram | 类型查询改用 `files.extension` 和 FTS 的 `tags` |
| A14 | 删掉没人用的索引（已完成 11-22，见上方「删掉零调用方索引」） | `idx_keyword_mappings_keyword`（正式版 65 MB）和 `idx_search_index_meta_updated_at` 没有查询使用；`idx_keyword_mappings_provider_cursor`（76 MB）只给孤儿清理翻页用。A10 之后旧表搬空，它的 4 个索引各只剩一个根页，已经不占空间 | 已停建并在 `SearchIndexWriter` 就绪 60 秒后后台 `DROP INDEX IF EXISTS`；保留 `keyword_mappings` 及 `idx_keyword_mappings_provider_keyword`、`idx_keyword_mappings_provider_item_keyword` 以兼容 A10 双读、`INDEXED BY` 与降级回写；迁移预检、split 拓扑校验已补齐 `search_keyword_postings` 覆盖，并删掉 `db/utils.ts` 3 个无调用方函数 |
| A15 | 不再写没人读的数据（除 `file_fts` 外已完成 11-22，见上方「停写未读扩展与分窗清理遗留项」） | `file_extensions.keywords` 每个文件写一行，搜索从不读；`file_fts` 表建了从不使用；旧的 `data:` base64 图标 | 已停写 `file_extensions.keywords`，并在开机任务中先迁移合规 PNG 图标再按主键分窗清理孤儿扩展、`type = 'file'` 的 `keywords` 与残留 `data:` 图标/缩略图；`file_fts` 按 R3 契约保留不改（`legacyFileFtsMigrationPolicy.status=retained`），若需退役须另立高风险迁移批 |
| A16 | 清掉孤儿向量（已完成 11-22，见上方「清理孤儿与旧模型文件向量」） | 「清理」从不传 `includeEmbeddings`，文件 id 又不复用，这些行永远成了孤儿；换模型后旧模型的向量也不会删 | `cleanupFileIndex` 默认经单写者边界清掉 `source_type = 'file'` 向量（显式保留时仍清孤儿）；`EmbeddingService` 在开机与激活模型变更时分窗清理孤儿及旧模型文件向量并重排 `'pending'` |
| A17 | 收录范围是产品取舍（worktree 已于 10-21 跳过） | 24% 是重复检出；一半以上是源代码；三周里只打开过 1 个文件 | 剩下的重复检出是各自有 `.git` 目录的多份 clone，无法和「不同的仓库」区分；代码文件是否只收文件名需要产品拍板 |
| A18 | 到上限时淘汰低价值条目（按时间淘汰已完成 10-21，见上方「容量模式」） | 原来到上限只是不再收新文件 | 已按「最近时间」淘汰：修改与创建时间较晚的那个不晚于地平线、且没在 Tuff 里打开过或固定过的文件。没做先淘汰重复检出：多份 clone 无法和不同的仓库区分（同 A17）。已知局限见契约：只有扫描被拒才抬地平线，30 天下限，保护跟不上重命名，legacy 模式不生效 |

### B. 应用索引

| ID | 事项 | 证据 | 前置与验收 |
| --- | --- | --- | --- |
| B1 | 「目录还在变」时不进重试阶梯（已完成 11-23，见上方「应用目录未稳定进入重试阶梯」） | 原先 `app-provider.ts` 的 `processAppPath` 直接返回且仅剩 1 行棘轮额度（`3,877/3,878`） | 已通过 PR `#2267`（`74680997e`）将 `_waitForItemStable` 抽离至 `app-provider-item-stability.ts`（`app-provider.ts` 棘轮收紧 `3,878 -> 3,868`），并将 `changing` / 非缺失 `error` 接入有界去重重试阶梯；单测与类型检查通过（未启动隔离 Electron 实例） |
| B2 | Spotlight 关闭时找不到深层应用 | 遍历深度 2，漏掉 20 个：Xcode 内嵌应用、Adobe 辅助应用、`~/Applications/CrossOver/Steam/*` | 若要加深，监听深度必须同步加深，保证快照和监听覆盖一致 |
| B3 | 「微信搜不到」 | 两个 profile 的库里都复现不了 | 需要具体的查询词和截图再定 |

### C. 扫描

| ID | 事项 | 证据 | 前置与验收 |
| --- | --- | --- | --- |
| C1 | fd 后端的 stat 并发是 2 | 剪枝后热缓存下 fd 后端 2.1 s，legacy walker 1.1 s | 先量 libuv 线程池共享给主线程带来的 fs 延迟，再决定调高并发，或者直接改用 legacy walker |
| C2 | Rust 原生扫描器 | 全量扫描由节流主导；对账枚举剪枝后约 1–2 s | 搁置。只有 C1 之后的端到端分解证明枚举是瓶颈才重启；届时必须做成可终止的 helper 进程，并复用 `native-core` 的流协议 |

### D. 查询

| ID | 事项 | 证据 | 前置与验收 |
| --- | --- | --- | --- |
| D1 | Rust 内存模糊匹配（nucleo）与 rusqlite | 2.5.1 报告 P2 未完成 | 先用同一组查询量首帧和稳定结果的 p50/p95。nucleo 不支持拼音，高亮偏移要换算成 UTF-16；rusqlite 仍受 SQLite 文件锁约束，也不能引入第二个写者 |

### E. 运行时（旁路发现）

| ID | 事项 | 证据 | 前置与验收 |
| --- | --- | --- | --- |
| E2 | 扫描遇到 `SQLITE_BUSY` 会停住文件源一整个会话（已完成 11-22，见上方「`SQLITE_BUSY` 不再锁死文件源」） | 除存储满以外的扫描失败都置 `initializationFailed`，health 变为 `error`，runtime 随后跳过这个源的全部监听事件和扫描；手动重建会先清空索引，扫描却被跳过（代码追踪，未实测） | `SQLITE_BUSY` 置 `halts: false`（`health = 'degraded'`），不阻断监听、自动重试与手动重建；`resetIndexedSourceRuntimeState` 与 `rebuildIndex` 在重扫前清零 `initializationFailed` |
| E3 | 搜索之后退出要等满 8 秒（已完成 11-22，见上方「搜索推送改单向通知消除退出卡顿」） | 隔离实例从主窗口发一次 `core-box:search:query` 后退出，`search-engine-core` 的卸载会卡到 8 秒退出预算耗尽（`before-quit handlers timed out`）；等推送请求超时之后再退出也一样；不搜索时 2 秒退出。拆分前的代码同样复现 | 根因是 `createSenderSearchSink` 用 60 秒 RPC `sendTo` 发送无监听回包的 `void` 搜索通知，串行挂在 `SearchSession.deliveryTail` 上；已改为 `notifyTo` 单向通知并由假时钟回归锁死 |
| E4 | 用户加的索引路径在基础根之下时，目录规则照样生效 | 嵌套的根会并进外层的根（`resolveIndexedWatchRootSet`），macOS 的基础根是 home，所以 home 下用户加的路径都不会单独成根。扫描和监听对它照常套用目录规则（`node_modules`、项目里的 `build`、worktree），只有清理对「用户监控的路径」豁免。结果：用户没法靠加路径把这些目录收回来（代码追踪） | 先定产品语义：用户显式加的路径是否应当绕过目录规则。若是，扫描选项要能带上这些路径 |
| E5 | 维护片失败后每 250 ms 重试一次，没有退避（已完成 11-22，见上方「维护片连续失败指数退避」） | `index-maintenance-runner.ts` 失败时记一条 warn，然后 250 ms 后重排。A10 的上限修正之前，旧行分散的满库每一片都撞满（探针用例复现），照这个节奏就是每 250 ms 一次失败和一条 warn，排在后面的孤儿清理也跑不到（代码追踪）。搬迁现在不会这样失败，其他持续失败的片仍会这样 | 已按连续失败次数做 `1s..60s` 指数退避，非 `deferred` 维护片完整成功后复位 |
| E6 | A10 首次实测时主进程崩溃过一次 | 隔离实例启动健康检查后约 0.4 s，CrBrowserMain 线程在 JIT 代码里 SIGSEGV（minidump 手工解析）。之后 4 次启动没有复现，其中 2 次是由旧快照升级。转储留在本机，没有入库 | 再出现时对照这份转储；目前没有证据指向 A10 |

### F. `file-provider.ts` 拆分（续）

| ID | 事项 | 证据 | 前置与验收 |
| --- | --- | --- | --- |
| F1 | 批量发布和记录映射（纯记录映射已于 11-23 落地，PR `#2263` `f22d7f9c6`；批量发布保留原处） | 约 290 行。纯记录映射已抽离至 `file-provider-record-mapper.ts`；剩余批量发布依赖变更租约分片和「租约内提交、租约外发布进度」的顺序，还有一处中止竞态 | 批量发布暂留原处，后续若拆须锁死租约提交与进度发布顺序 |
| F2 | 索引运行流水线 `_initialize` | 约 90 行，需要约 14 个惰性依赖，测试会替换其中几个 | 保留 `runIntegrityCheck` 和 `startIndexing` 在原处 |
| F3 | 没有调用方的公开成员和重复的构造写法（已完成 11-23，PR `#2263` `f22d7f9c6`） | 4 个无生产调用方的公开成员已移除，重复 yield 闭包与可中止 sleep 辅助函数已抽离至 `file-provider-async-utils.ts` | `file-provider.ts` 降至 `2,650` 代码行，棘轮收紧至 `2,650`（未在隔离 Electron 实例复测） |

关停顺序、正文补全和排空这几块共享可变状态，测试又直接替换内部成员，风险高，暂不拆。

## 4. 验收原则

- 每项先给同机基线，再给改动后的数字；不引用上游 README 里的数字。
- 快照扫描和实时监听共享覆盖策略：根、深度、规范化、排除规则（[跨层指南 Mistake 9](../../../engineering/specs/guides/cross-layer-thinking-guide.md)）。
- 涉及 schema 或数据迁移的项，按[数据库写入契约](../../../engineering/specs/main-process/database-write-contracts.md)单独确认影响范围后再动。
