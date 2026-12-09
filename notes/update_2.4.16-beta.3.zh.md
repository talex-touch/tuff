# Tuff v2.4.16-beta.3 更新说明

## 摘要

- Rust `<100ms` 搜索引擎热路径（`#2433`）：新增 `NativeUnifiedCatalog`、SIMD `NativeVectorStore`（配合 CoreApp `NativeSemanticVectorCache` 的 256 MiB 缓存上限与 LRU 淘汰）、`NativeContentIndex`（BM25 + 中文摘要）、`TUFFIDX4` 快照配套 `TWL1` Delta WAL 压缩、多音字拼音、Damerau-Levenshtein 拼写容错，以及 `SharedTierBudget` 与按目录缓存路径评分；235 万合成条目实测 `p50=1.30ms / p95=1.71ms / max=27.98ms`，169 万真实工作区文件端到端查询 `p50=7.73ms / p95=44.72ms / max=45.23ms`。
- 独立进程 `tuff-helper` 基础设施与跨平台 IPC（`#2433`）：落盘并随包构建独立 Rust 守护进程 `tuff-helper`（`search-daemon` / `version` / `capabilities`）与 `TuffHelperClient`（含拉起/降级端到端验证与三端 CI/打包保留链），支持 `0600` UDS 与 Windows 全双工重叠命名管道、独立嵌入线程池与进程组超时清理、父进程存活看门狗（本版 CoreApp 文件搜索主路径仍沿用进程内原生 addon）。
- CoreBox 搜索所有权、排序与无阻塞热路径（`#2433`）：清除 `SearchCore`、`TuffSorter`、`SearchUsageService`、`QueryCompletionService` 与 `AppSearchCatalogService` 中的按键期主进程同步阻塞 I/O 与 SQLite 争用，加固非 FSEvents 平台及 watcher 失败时的安全回退与 iCloud Drive 覆盖补齐，核心搜索热路径基准实测 `p50=0.36ms / p95=0.47ms / max=0.83ms`。

## 变更内容

- Rust `packages/tuff-native/native-file-index` 搜索与索引引擎（`#2433`）：
  - 在 `scorer.rs` 新增 `SharedTierBudget` 跨线程层级下界与按目录缓存路径评分，将 235 万条目下宽查询（`re` / `pkg-` / `repo-1/`）耗时由 `102–245 ms` 降至 `4.9–7.8 ms`；统一归一化 Windows/POSIX `\` 与 `/` 路径分隔符查询，修复第 9+ token 丢弃及 `limit=500 + verifyExists` 边界问题。
  - 新增 `NativeUnifiedCatalog`（多源置顶/频次/拼音/容错统一目录）、`NativeVectorStore`（SIMD 余弦 Top-K 与截断前按 `sourceId` 去重）、`NativeContentIndex`（BM25 全文块与中文片段提取、按 `docId` 去重）以及与 `TUFFIDX4` 快照配套的 `TWL1` Delta WAL 追加/重放/半截尾帧截断恢复与诚实落盘状态回报（`walAppended` / `persisted` / `persistError`）。
- 独立进程 `packages/tuff-native/tuff-helper` 基础设施与客户端（`#2433`）：
  - 交付基于 `NativeFileIndexBackend` 的独立二进制 `tuff-helper(.exe)` 与 `TuffHelperClient`（本版作为已打包验证的守护进程基础设施，CoreApp 实时文件搜索仍沿用进程内原生 addon），提供长度前缀帧协议 RPC（`file.*` / `catalog.*` / `vector.*` / `content.*` / `embedding.*`）、全量扫描期并发 delta 重放缓冲与拒绝最终路径组件为符号链接（`O_NOFOLLOW` / 重解析点校验，不校验父目录符号链接）的 PDF/文本分块解析；真实 UDS 往返延迟 `file_20k p95=0.094ms`、`catalog_1k p95=0.027ms`、`vector_500x768 p95=0.105ms`。
  - 将 `llama.cpp` 嵌入调用隔离至独立工作池并增加 Unix 进程组 `SIGKILL` 服务端超时守卫，防止嵌入阻塞拖垮交互搜索；Windows 命名管道采用 `FILE_FLAG_OVERLAPPED` 重叠 `ReadFile`/`WriteFile`/`ConnectNamedPipe` 与 `CancelIoEx`，彻底消除同步管道读写死锁。
  - 在 `.github/workflows/native-protocol.yml`、`.github/workflows/build-and-release.yml` 与 `apps/core-app/scripts/build-target/native-addons.js` 接入三端 `build:tuff-helper`、`test:tuff-helper`、`TUFF_REQUIRE_NATIVE_HELPER=1` 校验与打包制品保留。
- CoreApp 搜索热路径、文件/应用提供器与架构合规（`#2433`）：
  - `AppSearchCatalogService` 接入 `NativeUnifiedCatalog` 并保留确定性精确/前缀/FTS 兜底合流；`NativeSemanticVectorCache` 增设 256 MiB 字节预算、`COUNT(*)` 预检与分页 JS 回退；`SearchUsageService` 改用原子批量落库；应用图标与本地资产渲染探针异步缓存化。
  - 加固 `FileProviderNativeIndexService` 与 `NativeIndexFsEventsController`：按 `hasNativeFsevents && !watcherStartFailed` 精确判定原生索引所有权、接通 `reconcileNow` 补漏、修复 macOS/Windows 大小写根匹配与 iCloud Drive Spotlight 覆盖兜底、支持切换 `contentIndexingEnabled` 时无残留释放/注册监听器，并全面通过 8×8 Axiomatic Design 架构矩阵与模块行数棘轮（`file-provider.ts` `2650/2650`）。
