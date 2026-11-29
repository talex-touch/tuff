# PRD: Tuff 2.5.3 本地知识检索与上下文构建

> 更新时间：2026-11-29
> 状态：In Progress / Hybrid Local Retrieval Landed (Packaged Helper Acceptance Pending)
> 目标版本：2.5.3

## 1. 最终目标

2.5.3 将本地知识检索作为 Tuff Intelligence 的独立能力线：用户可以把本地文档、网页摘录、插件知识与桌面上下文转换为可检索的结构化知识，并由 Context Builder 只把最相关片段送入模型上下文。

工程目标是先复用 SQLite / FTS5 / metadata 建立稳定本地索引，不把 embeddings 或向量数据库作为第一优先级；后续再把 `embedding.generate`、`search.rerank` 作为增强能力接入。

## 2. 产品方向

- 检索先于生成：先解决资料解析、分块、索引、过滤、引用与上下文拼接，再接入更重的语义召回。
- SQLite 为本地 SoT：`documents` / `chunks` / metadata / FTS5 作为 MVP 主路径。
- Hybrid search 分阶段落地：关键词 / FTS5 / metadata 先稳定，embeddings 和 rerank 后续增强。
- Context Builder 独立于模型运行时：本能力不依赖 2.5.5 本地模型 runtime，可服务 Nexus / 云端 / 本地模型。
- 输出必须可引用：回答使用的上下文片段要带来源、标题、路径/URL、chunk id 与时间信息。

## 3. 范围与非目标

### Stable 范围

- 本地知识 schema：`documents`、`chunks`、chunk metadata、来源类型、权限标签、时间戳与内容 hash。
- FTS5 全文索引：支持关键词、短语、前缀召回与 metadata 过滤。
- Context Builder：按 token 预算、来源去重、时间/权限过滤拼接上下文。
- 引用片段输出：检索结果和模型上下文都保留 source/chunk/citation metadata。
- 最近路径接入：优先服务 CoreBox AI Ask、Workflow `Use Model`、OmniPanel Writing Tools。

### Beta / Experimental

- Embeddings 语义召回（2026-11-29 已接入本地 runtime）：已通过 `KnowledgeEmbeddingPort` 复用本地 `EmbeddingGemma 2`（`local-embedding-runtime`）为知识 chunks 生成可选 float32 BLOB 向量并支持 FTS5 + 语义混合召回；packaged helper 发布包端到端验收仍待单独收口。
- Rerank：复用 `search.rerank` capability 对候选 chunk 重排（尚未接入）。
- 权限图 / 引用图：记录文档之间的引用关系、插件来源与访问策略。
- Tantivy / HNSW / sqlite-vss：仅在 FTS5 + embeddings 应用层扫描不能满足规模和性能时评估。

### 非目标

- 不把上传即 embedding 即 vector db 作为 MVP。
- 不在 2.5.3 引入独立向量数据库服务。
- 不把模型权重、业务明文上下文或检索结果写入同步 JSON。
- 不实现 ASR、TTS、图片/音频/视频生成。

## 4. 接口方向

接口与实现口径如下；CoreApp foundation 已先落地 SQLite / FTS5 / metadata / citation 主路径，后续仍按该合同继续补最近路径和真实数据 evidence：

```ts
interface LocalKnowledgeEngine {
  indexDocument(input: IndexDocumentInput): Promise<IndexDocumentResult>
  indexChunk(input: IndexChunkInput): Promise<IndexChunkResult>
  search(input: KnowledgeSearchInput): Promise<KnowledgeSearchResult>
  buildContext(input: BuildContextInput): Promise<BuildContextResult>
}
```

MVP `search` 必须支持 query、limit、sourceType、timeRange、permissionScope 与 metadata filters；`buildContext` 必须支持 token budget、dedupe、citation 与 maxChunks。

2026-06-24 进展：

- `LocalKnowledgeEngine` metadata filters 已支持 dotted nested path 与数组 scalar 包含匹配。
- ContextHygiene `retrieval` scope 已消费 `buildContext()` 返回的 citation，把 citation、document id、source type/uri、retrieval status 与 degraded reason 写入 `ContextPackage.items[].metadata`。
- `ContextPackage.metadata.retrieval` 记录 status、degradedReason、chunkCount 与 citationCount，metadata-only `contextListPackageLogs` typed SDK / CoreApp channel 可按 session/trace 读取 package log；这不代表 embeddings/rerank 或最近 UI explain drawer 已完成。
- 2026-07-13 token-budget hardening：`buildContext()` 现将 normalized `tokenBudget` 作为严格聚合上限，跳过超限 chunk 后继续尝试较小候选；检索有命中但全部超限时返回 `degraded / token-budget-exhausted` 与空上下文，不截断 citation 对应的索引正文。本项只闭合 Context Builder 预算合同，不代表 embeddings/rerank、真实 profile 或 production evidence 已完成。
- 2026-07-13 multilingual token-estimate hardening：ContextHygiene 与 LocalKnowledgeEngine 已统一使用 tokenizer-independent Unicode-aware estimator；连续 ASCII 仍按 `ceil(codePoints / 4)` 近似，CJK 等非 ASCII 至少各计 1、emoji 更保守。旧 knowledge row 在读取/预算打包时使用 `max(stored, current-content estimate)`，不改写 SQLite 且不允许遗留低值绕过预算；该 estimate 不宣称等同任何 Provider 的实际 token/计费结果。
- 2026-07-13 runtime budget normalization：`buildContext()` 不再通过 `Number(...)` 强制转换 untrusted runtime 值；有限 number 向下取整且最小为 1，非 number、`NaN` 与正负无穷统一 fail-closed 到预算 1。数字字符串不能把 typed SDK 外输入变成更大预算，valid finite caller budget 与 SDK/API 类型保持不变。

2026-11-29 进展（LocalKnowledgeEngine + 本地语义运行时融合）：

- 统一本地 Embedding 端口：`apps/core-app/src/main/modules/ai/local-knowledge-embedding-port.ts` 定义可注入、fail-soft 的 `KnowledgeEmbeddingPort` 及默认宿主适配器 `createLocalRuntimeKnowledgeEmbeddingPort()`，复用已落地的 `local-embedding-runtime`（`EmbeddingGemma 2` / `localEmbeddingRuntime: 'llama.cpp'`），由 `IntelligenceModule.onInit()` 注入并在 `onDestroy()` 解除；检索查询走 `interactive` 优先级队列并附带检索提示词，分块索引走 `background` 优先级队列，严格离线且绝不隐式回退到云端 Provider。
- 零迁移 float32 BLOB 持久化：直接复用主库 `database.db` 既有 `embeddings` 表（独立 `source_type = 'knowledge_chunk'`、`source_id = chunk.id`、`model = spaceKey`、`content_hash = chunk.contentHash`）与 `embedding-vector-codec.ts` 小端 float32 BLOB 编解码，不与 `source_type = 'file'` 冲突；`indexDocument` / `indexChunk` 在 DB 写锁外异步推理、写入时带 `content_hash` 围栏防并发脏写，重索引及 `deleteDocument` / `deleteChunk` 同步清理旧向量。
- Hybrid Retrieval（FTS5 BM25 + 余弦相似度 RRF 融合）：`search()` 与 `buildContext()` 支持 FTS5 与语义候选有界融合（`(0, 1]` 区间），在 SQL 与评分阶段对两路检索同时强制 `permissionScope`、`sourceType`、`timeRange`、dotted nested metadata 过滤与 `model` 向量空间隔离；当本地 embedder 不可用或抛错时自动降级回 FTS5 并显式暴露 `status: 'degraded'` + `degradedReason`（如 `semantic-unavailable` / `semantic-embedding-failed` / `semantic-search-failed`），绝不伪造语义成功。
- 宿主有界摄入：`apps/core-app/src/main/modules/ai/local-knowledge-ingestion.ts` 提供 host-only 本地 Markdown/文本文件及 ContextHygiene artifact 摄入能力，包含确定性段落/字符重叠分块、最大字节上限、二进制/扩展名校验，以及 canonical root 路径越界与符号链接（`lstat` + `O_NOFOLLOW`）拒绝。
- 验证与未收口边界：已通过 L1 纯内存单测与 L2 隔离 tempdir 真实 libSQL 测试覆盖混合排序提升、跨插件 `permissionScope` 双路隔离、不可用/抛错降级、float32 BLOB 往返与模型空间隔离及摄入边界；**packaged Electron `local-embedding` helper 发布包端到端验收仍未完成**（与 `docs/engineering/reports/search-crossplatform-audit.md` B1 packaged helper 边界一致，且本轮遵守共享开发机纪律未在交互 dev 运行期间另起 Electron），`search.rerank` 与 UI explain drawer 仍留待后续收口。

## 5. 质量与安全约束

- Storage：SQLite 是唯一权威源；JSON 只允许密文同步载荷或引用。
- Security：权限标签必须在检索和 Context Builder 两层生效，禁止把无权限 chunk 拼入上下文。
- Runtime：检索失败必须返回明确 `unavailable/degraded + reason`，不得返回伪成功空上下文。
- Performance：索引、embedding 与 rerank 不得进入首屏 critical path；批处理必须有 backoff 与进度状态。
- Privacy：审计记录 source/chunk/provider/model/trace 等元数据，不记录完整业务明文。
- Transport：新增接口必须使用 typed transport / domain SDK，不新增 raw channel。

## 6. 验收清单

- [x] 未配置 embeddings 或本地 runtime 不可用时，FTS5 + metadata 检索可独立完成召回，并显式返回 `degraded / semantic-unavailable`。
- [x] Context Builder 可在 token budget 内返回带 citation 的上下文片段。
- [x] 权限/来源/时间与嵌套 metadata 过滤在 search（FTS5 + 语义向量双路）和 buildContext 两层生效。
- [x] embeddings 不可用或抛错时系统降级为 FTS5 关键词检索，并显式暴露 degraded reason（`search.rerank` 接入待后续迭代）。
- [ ] packaged Electron `local-embedding` helper 发布包端到端运行验收（与 B1 packaged helper 边界对齐）。
- [ ] 索引与检索性能有可观测日志且完成大库实测，不阻塞 CoreApp 启动。
- [ ] README/TODO/CHANGES/INDEX/Roadmap/Quality Baseline 按影响同步。

## 7. 关联入口

- AI 2.5.0 主线：`./ai-2.5.0-plan-prd.md`
- 本地模型运行时：`./ai-2.5.5-local-model-runtime-prd.md`
- ASR Provider Runtime：`./ai-2.5.8-asr-provider-runtime-prd.md`
- 当前执行清单：`../TODO.md`
- 产品路线图：`../04-implementation/Roadmap-vNext-2026-06-18.md`
- 质量基线：`../PRD-QUALITY-BASELINE.md`
