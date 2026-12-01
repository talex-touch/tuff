# 多启动器迁移导入主进程契约（launcher-import）

本契约定义 `packages/utils/launcher-import/`（纯解析与脱敏层）与 `apps/core-app/src/main/modules/launcher-import/`（主进程只读发现、预览与幂等写入层）的运行边界、安全不变式、降级错误码与测试门禁。

## 1. 分层边界与零启动扫描不变式

1. **纯解析层（`@talex-touch/utils/launcher-import`）**：
   - 不依赖 Electron、不调用 `node:fs`、不发起网络请求。
   - 仅接收内存中的 `VirtualInputFile[]` 与可选受限 `gunzip` 回调，输出规范化的 `LauncherParseResult`。
   - XML Property List 解析（`plist.ts`）与 SHA-256 指纹计算（`fingerprint.ts`）均为纯 TypeScript 实现，禁止引入外部原生模块。
2. **宿主执行层（`apps/core-app/src/main/modules/launcher-import/`）**：
   - 仅运行在 CoreApp 主进程，由 `LauncherImportModule`（继承 `BaseModule`）与 `LauncherImportService` 封装。
   - **零启动自动扫描**：`LauncherImportModule.onInit` 不得调用 `discoverSources`、不得访问任何第三方启动器默认目录或用户文件系统；磁盘读取只能在用户显式触发 `discoverSources()` 或 `previewImport()` 后发生。
   - 严禁触碰系统钥匙串、Credential Locker、libsecret 或 Electron `safeStorage`（符合 `PRD-QUALITY-BASELINE.md` §4.3）。
   - 严禁新增裸 `console.*`、裸 `ipcMain` 或直接 `fetch`/`axios`。

## 2. 显式发现与只读文件系统 containment 契约

`discovery.ts` 负责默认安装路径解析与有界只读遍历，必须满足以下硬约束：

1. **跨平台默认路径声明**：
   - `alfred`、`hapigo`：仅 `darwin` 具备默认安装路径；`win32`/`linux` 返回 `platform-default-unavailable`（仍允许用户显式传入 `customPath` 导入导出文件）。
   - `raycast`：`darwin` 与 `win32` 具备默认路径；`linux` 返回 `platform-default-unavailable`。
   - `utools`、`rubick`：支持 `darwin`、`win32`、`linux` 默认路径。
2. **严格只读与符号链接逃逸防护**：
   - 所有文件句柄仅以 `O_RDONLY | O_NOFOLLOW` 打开，绝不对源路径执行写、改名或创建锁文件。
   - 拒绝将符号链接本身作为 `customPath` 根路径（返回 `symlink-escape-rejected`）。
   - 对非符号链接根路径调用一次 `fs.realpath` 得到 `canonicalRoot`（兼容 macOS `/var` -> `/private/var` 系统别名）；遍历目录内每一项先检查 `Dirent.isSymbolicLink()` 与 `fs.lstat()`，任何符号链接文件或目录均直接跳过并记录 `symlink-escape-rejected`，绝不读取外部目标。
   - 读取普通文件前再次以 `fs.realpath` 校验 `isPathWithinRoot(canonicalRoot, realFilePath)`，阻断路径穿越与 TOCTOU 替换。
3. **体积、深度与条目上界**：
   - 单文件硬上限 `DEFAULT_MAX_IMPORT_FILE_BYTES = 10 MiB`（`10 * 1024 * 1024` 字节）：打开前检查 `lstat.size`，打开后检查 `fd.stat().size`，分块读取时最多读取 `maxFileSizeBytes + 1` 字节以防读取期间文件增长；超限跳过并记录 `file-size-limit-exceeded`。
   - `.rayconfig` gzip 解压经由 `gunzipBounded`（`zlib.gunzipSync(..., { maxOutputLength })`）受同一 `10 MiB` 上限保护；解压超限记录 `file-size-limit-exceeded`，防止 gzip 炸弹耗尽内存。
   - 目录遍历硬上限：最大深度 `8`、最大扫描文件数 `1,000`、每来源最大预览条目数 `DEFAULT_MAX_IMPORT_ITEMS = 2,000`（超限置 `truncated: true` 并记录 `item-count-limit-exceeded`）；自动跳过 `.git`、`node_modules` 与各类缓存/日志目录。

## 3. 敏感信息脱敏不变式

任何外部启动器配置中的凭据明文不得进入 `ImportPreviewReport`、告警消息、日志或目标插件存储：

1. **敏感模式覆盖（`redactor.ts`）**：
   - API Key / Token：`sk-*`（含 `sk-ant-`/`sk-proj-`/`sk-live-`/`sk-test-`）、`sk_live_*`/`sk_test_*`、`gh[pousr]_*`/`github_pat_*`、`AKIA*`/`ASIA*`、`AIza*`、`xox[baprs]-*`、`npm_*`、JWT。
   - 认证头与口令：`Bearer <token>`、`Basic <b64>`、`Cookie:` / `Set-Cookie:`、PEM 私钥块、`password`/`api_key`/`secret`/`token`/`session_id` 等键值赋值。
   - 对象敏感键剥离：`stripSensitiveObjectFields` 在进入解析前递归删除 `password`/`secret`/`apiKey`/`token`/`cookie`/`authorization` 等敏感字段；Alfred 工作流 `variables` 环境变量全量剥离并计入脱敏统计。
   - URL 清洗（`scrubUrlSecrets`）：仅允许 `http:`/`https:` 协议（拒收 `javascript:`/`data:`/`file:`），剥离 `user:pass@` 内嵌凭据，删除 `token`/`access_token`/`api_key`/`key`/`password`/`secret`/`auth`/`sig` 等查询参数与 fragment 敏感参数，同时无损保留 `{query}` 占位符与普通业务参数。
2. **文本片段处置规则（`sanitizeSnippetPayload`）**：
   - 含 PEM 私钥、或脱敏后剩余有效非敏感文本不足（纯密钥/纯口令片段）的条目直接跳过，计入 `redaction.skippedSecretItemCount`，告警中仅保留脱敏后标题。
   - 含内联令牌的普通模板片段（如示例 `curl` 命令）将敏感段替换为 `[REDACTED]`，计入 `redaction.redactedFieldCount` 并标记 `hadRedactedSecrets: true`。
   - 脱敏规则具备幂等性：`containsSecret(redactTextSecrets(s).text) === false`。
3. **双层防线**：
   - `LauncherImportService.previewImport` 输出前执行二次 `containsSecret` 过滤；
   - `applyImport` 与 `createTuffPluginTargetWriter` 写入前再次校验，发现异常即阻断（`SENSITIVE_PAYLOAD_BLOCKED`）。

## 4. 降级原因码与五启动器格式契约

| `ImportDegradedReason` | 触发条件 | 预期行为 |
| --- | --- | --- |
| `source-not-found` | 指定路径或平台默认路径不存在 | `previewImport` 返回 `status: 'failed'`（0 条目）；`discoverSources` 标为 `missing` |
| `path-not-readable` | 路径无读权限或 I/O 读取异常 | 跳过不可读项并记录告警，不抛出未捕获异常 |
| `symlink-escape-rejected` | 根路径为符号链接，或树内存在符号链接/指向根外路径 | 跳过链接目标且不读取内容；根链接直接 `failed` |
| `file-size-limit-exceeded` | 单文件或 `.rayconfig` 解压结果大于 `10 MiB` | 跳过该文件，其余合法文件继续解析，`status: 'degraded'` |
| `item-count-limit-exceeded` | 扫描文件超 `1,000` 或解析条目超 `2,000` | 截断剩余条目，置 `stats.truncated = true` |
| `encrypted-rayconfig` | 密码加密的二进制 `.rayconfig` 或含 `encrypted`/`ciphertext` 信封 | 不猜测密码、不伪报成功，返回明确告警提示用户导出明文 JSON |
| `encrypted-hapigo-store` | HapiGo `.sqlite`/`.db`/`.realm`/`.hapigodb` 或 `SQLite format 3` 头或加密 JSON | 诚实降级并提示从 HapiGo 导出 JSON/XML Plist |
| `unsupported-binary-plist` | 遇到 `bplist00`/`bplist1*` 二进制属性列表 | 跳过二进制 Plist 并提示转为 XML Plist |
| `unsupported-archive-format` | 传入 gzip 压缩 `.rayconfig` 但调用方未提供解压回调 | 诚实降级，不将压缩二进制当 JSON 强行解析 |
| `malformed-config` / `partial-parse-errors` | JSON/XML Plist 语法错误、未闭合标签或超过 64 层嵌套 | 单文件失败隔离，不阻塞同目录其他合法文件 |
| `platform-default-unavailable` | 非 macOS 探测 Alfred/HapiGo，或 Linux 探测 Raycast | `discoverSources` 明确说明需手动指定导出路径 |

## 5. 预览缓存、确定性指纹与失败关闭写入契约

1. **预览缓存生命周期**：
   - `previewImport` 成功或降级（且根路径有效）时缓存预览，生成随机 UUID `previewId`、`expiresAt = createdAt + 15min`，缓存上限 `32` 条（超限按 FIFO 淘汰最旧条目），`onDestroy()` 清空全部缓存。
   - `status === 'failed'` 的预览不入缓存。
2. **确定性来源指纹与目标 ID**：
   - 规范指纹格式：`launcher:<sourceId>:<sha256Hex.slice(0, 24)>`，基于 `(sourceId, category, canonicalKeyParts)` 确定性计算。
   - 网页搜索写入 `touch-browser-open` 时，引擎 ID 固定映射为 `imp-<prefix>-<hash16>`（`af`/`rc`/`ut`/`rb`/`hg`），严格满足 `plugins/touch-browser-open/index.js` 的 `/^[a-z][a-z0-9-]{0,31}$/` 约束。
3. **目标插件真实写入（`target-writer.ts`）**：
   - `writeSnippets` -> `touch-snippets` `snippets.json`（上限 `256`，按指纹 ID 与 `(title, content)` 去重）。
   - `writeWebSearches` -> `touch-browser-open` `search-settings.json` `engines[]`（上限 `16`，校验 `{query}` 与 512 字符长度，按引擎 ID 与 `(keyword, urlTemplate)` 去重）。
   - `writeQuicklinks` -> `touch-browser-bookmarks` `bookmarks.json` `items[]`（上限 `200`，按指纹 ID 与规范化 URL 去重，与 `touch-browser-bookmarks.quicklinks` / `QUICKLINKS_INDEXED_SOURCE_ID` 对齐）。
   - 达到插件容量上限时返回 `skippedCapacity` 与 `target-capacity-exceeded` 告警，绝不截断覆盖用户既有数据。
4. **失败关闭的 `applyImport` 语义**：
   - 缺失或未知 `previewId` -> `PREVIEW_NOT_FOUND`（零写入）。
   - `now() > preview.expiresAt` -> 删除缓存并返回 `PREVIEW_EXPIRED`（零写入）。
   - 缺少 `targetWriter` -> `TARGET_WRITER_REQUIRED`；空 `selectedIds` -> `NO_ITEMS_SELECTED`；任意 `selectedIds` 不在对应预览中 -> `UNKNOWN_SELECTION_ID`（整批拒绝，零部分写入）。
   - 目标插件缺失或 `savePluginFile` 返回 `{ success: false }` -> 返回 `success: false` 与 `APPLY_WRITE_FAILED`，且**不将失败批次指纹写入 `appliedFingerprints`**，保证修复后重试不会误判为重复跳过。

## 6. 验证覆盖与当前边界

- **已验证（密封 L1/L2，零 `sleep`、零 Electron、零外网）**：
  - `packages/utils/__tests__/launcher-import/launcher-import.test.ts`：脱敏器幂等性、XML/二进制/畸形/超深 Plist、五大启动器解析与兼容性分级、gzip 炸弹拒收、指纹稳定性与条目上限截断。
  - `packages/utils/__tests__/import-cycles.test.ts`：确认新增代码零循环依赖。
  - `apps/core-app/src/main/modules/launcher-import/launcher-import.test.ts`：macOS/Windows/Linux 发现路径、五启动器真实 `fs.mkdtemp` 夹具树、符号链接文件/目录/根逃逸拒收、精确 `n`/`n+1` 与 `10 MiB + 1` 文件上限、加密 `.rayconfig` 与 HapiGo SQLite 降级、真实插件存储写入与跨实例幂等重导入、失败重试、过期预览（注入时钟）、只读不改源文件、`onInit` 零磁盘扫描。
- **未覆盖（留待 Wave 2B）**：
  - `apps/core-app/src/main/index.ts` 启动装配、host-only Typed Transport 通道、设置页向导交互，以及打包态 Electron 对本机真实已安装第三方启动器目录的端到端验收；在 Wave 2B 补齐前不得宣称 UI 或打包态实机已完成。
