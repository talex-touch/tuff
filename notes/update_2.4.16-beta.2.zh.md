# Tuff v2.4.16-beta.2 更新说明

## 摘要

- 原生文件索引 CPU 与内存热循环根治（`#2431`）：修复 `v2.4.16-beta.1` 实机出现的后台 500–624% CPU 与 1 GB RSS 永动扫描问题；在 FSEvents 入口丢弃排除目录（`~/Library`、`.git`、`node_modules`）与自身快照原子写抖动，引入一级目录风暴收敛、10 分钟 watch-root 冷却与跨重启持久化恢复（`deferredMustScanRoots`），并将 Rust 扫描器未显式指定 `maxWorkers` 时的默认并发收敛为冷扫 `2..=4` / 后台 `reconcile` `2`（显式传参支持 `1..=8`）且支持原地复用与收缩内存回收。
- Beta 同版本自更新误报修复（`#2431`）：修复运行 `2.4.16-beta.1` 时 `UpdateService` 对远端同版本 `v2.4.16-beta.1` 误报 `hasUpdate=true` 的问题，将 `isUpdateCandidate` 判定前置到日志、遥测与落库之前，落库后再校验忽略/跳过状态拦截通知，并补强 SemVer `+build` 元数据与多连字符预发布版本解析。
- 语音隐私保留期收敛与日志卫生治理（`#2431`）：将语音转写与音频过期清理迁入应用级 `PrivacyLifecycle`（关闭态 0 计时器 / 0 轮询 / 0 `StartupLazyGuard` 违例，具备独立 Phase 2 预算、未升格 aux DB 孤儿 WAV 保护与删除失败上报），补齐 `app-provider` 索引源 `reset: true` 契约，并放宽 `network:request` 外部网络 I/O 的慢 IPC 报错阈值。

## 变更内容

- 原生文件索引与 FSEvents 稳定性治理（`#2431`）：
  - 在 `NativeIndexFsEventsController` 入口过滤 Tuff 自身 `storageDir` 写入（`file-index.arena.bin.tmp` / `checkpoint.json.tmp`）与未入库的排除目录 `removed`/`renamed` 抖动，同时对 `.git`、`.gitignore`、`.hg`、`.svn` 等项目标记保留 `scanPolicy.invalidatePaths()` 缓存失效。
  - 风暴收敛改为先按平台 `path.sep` 归并至监听根下 1 级子目录再兜底回退根目录；新增 10 分钟 watch-root `must-scan` 冷却、单调 `rootInvalidationSeq` 防旧扫描覆盖新失效、`BigInt` 游标待 flush 成功后推进、有界退避重试、fallback 逐根 `errorCount` 归因以及向后兼容的 `deferredMustScanRoots` 跨重启恢复（非根目录与新建文件/截图快车道保持即时响应）。
  - 为传统 `FileWatchSubtreeService` / `FileProviderWatchSubtreeReconcileService` 增加 10 分钟宽根冷却、到期延迟调度、有界指数退避重试与 `FileProvider` 关闭排空，并在零变更重算时跳过脏快照写入。
  - 更新 Rust `packages/tuff-native/native-file-index`：新增可选 `maxWorkers`（显式传参支持 `1..=8`，缺省时冷扫默认 `2..=4`、后台 `reconcileSubtrees` 默认 `2`）、目录内连续文件名打包、`FLAG_RECONCILE_PENDING` 零分配原地复用与精确变更计数、压缩前释放扫描缓存，以及增量插入保留 `Vec` 扩容余量、收缩路径自动回收超额容量。
- 自更新、语音隐私清理与运行时日志卫生（`#2431`）：
  - 修复 `UpdateService.checkForUpdates()`，在写入日志、遥测与持久化前先执行 `isUpdateCandidate(tag, targetChannel)` 检查，并在 `persistRelease` 落库后检查忽略与跳过状态以抑制消息与通知，同时在 `apps/core-app/src/shared/update/version.ts` 加固 SemVer 比较。
  - 移除 `VoiceModule` 自有保留期定时器与轮询任务（消除关闭态 `StartupLazyGuard` 违例），在 `PrivacyLifecycle` 实现 `VoiceInsightsPrivacyOwner.applyRetention()`（含独立 Phase 2 子预算、`SELECT` 后取消复查、未升格 aux DB 时跳过 primary 孤儿 WAV 扫描、区分已删除与删除失败并回报部分可重试失败），并同步更新 `docs/engineering/sensitive-data-inventory.json`。
  - 在 `app-indexed-source.ts` 声明 `reset: true` 消除 `handler-provided-without-capability` 契约告警；在 `perf-monitor` 为外部网络 I/O `network:request` 单独设定 `{ warn: 1000, error: 10000 }` 阈值，所有本地 IPC 保持原有 `{ warn: 200, error: 1000 }` 阈值不变。
