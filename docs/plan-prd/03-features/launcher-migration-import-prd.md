# PRD：多启动器迁移导入引擎（Alfred / Raycast / uTools / Rubick / HapiGo）

> 创建时间：2026-12-01
> 状态：Wave 2A 核心引擎 + Wave 2B 主进程注册、Host-Only Typed Transport SDK 与设置页导入面板已落地并通过密封单测与双端类型检查（打包态 Electron 实机与真实第三方启动器用户目录 L3 冒烟验证待在无并发 `core:dev` 环境下补齐）
> 目标形态：跨平台纯解析库（`@talex-touch/utils/launcher-import`）+ CoreApp 主进程显式按需导入引擎（`apps/core-app/src/main/modules/launcher-import/`）
> 关联工程契约：[launcher-import-contracts.md](../../engineering/specs/main-process/launcher-import-contracts.md)
> 参考基线：[PRD-QUALITY-BASELINE.md](../PRD-QUALITY-BASELINE.md)

## 1. 背景与最终目标

桌面启动器用户在切换到 Tuff 时，通常已在 Alfred、Raycast、uTools、Rubick 或 HapiGo 中积累了自定义网页搜索、快速链接、文本片段和常用插件。如果迁移只能靠手工逐条录入，切换成本高；如果导入器直接盲扫本地目录、读取加密数据库或将含凭据的配置原样写入普通存储，又会破坏隐私与安全底线。

本项目建设一套严格只读、显式授权、失败关闭（fail-closed）的多启动器迁移导入引擎，采用“先预览确认、脱敏清洗、后幂等写入”的两段式流程，把可迁移数据直接落入 Tuff 现有真实目标存储，并为插件与工作流产出结构化兼容性评估清册。

### 北极星目标

- **业务目标**：支持从 Alfred、Raycast、uTools、Rubick、HapiGo 五款启动器导入快捷链接、自定义网页搜索、文本片段，并生成包含 Tuff `manifest` 骨架与适配提示的插件兼容性清单；同一来源重复导入不产生重复条目。
- **工程目标**：
  - **纯解析层与宿主层解耦**：五款启动器的格式解析、纯 JS XML Plist 解析、敏感信息脱敏与确定性指纹收敛在 `@talex-touch/utils/launcher-import`，零 Electron 依赖、零网络调用、可在纯 Node 单测验证。
  - **零启动扫描与只读边界**：应用启动阶段不扫描任何外部启动器目录；仅在用户显式触发发现或选择导入路径时以只读方式遍历，强制校验符号链接逃逸、`10 MiB` 单文件上限与 `2,000` 条目上限。
  - **零明文密钥入库**：API Key、Bearer Token、私钥、口令字段及 URL 认证查询参数在进入预览载荷前即被清除或丢弃；遇到加密配置文件或专有加密库时返回明确降级码，不猜测密码、不伪报成功。

## 2. 范围与非目标

### Wave 2A：核心引擎与契约层（本轮已落地）

1. **跨平台纯解析包（`packages/utils/launcher-import/`）**：
   - 统一模型：`LauncherSourceId`（`alfred | raycast | utools | rubick | hapigo`）、`ImportedQuicklink`、`ImportedSnippet`、`ImportedPluginCompatibility`（`portable-direct | needs-adapter | unsupported-native` + Tuff `manifest` 骨架）、`ImportPreviewReport` 与 `ImportDegradedReason`。
   - 敏感信息脱敏器（`redactor.ts`）：识别并清理 `sk-*`、`ghp_*`、`github_pat_*`、`AKIA*`、`AIza*`、JWT、`Bearer`/`Basic` 令牌、PEM 私钥、`Cookie:`、口令键值及 URL 认证查询参数（`token`/`api_key`/`key`/`password` 等）与内嵌 `user:pass@` 凭据。
   - 纯 JS 迭代式 XML Plist 解析器（`plist.ts`）：无第三方或原生依赖，检测 `bplist00` 二进制格式并返回 `unsupported-binary-plist`，限制最大嵌套深度与节点数。
   - 五款启动器专用解析器（`parsers/{alfred,raycast,utools,rubick,hapigo}.ts`），其中 uTools 与 Rubick 复用同一套特性命令与预加载 API 分析模型，并保留各自生态来源信息。
2. **CoreApp 主进程导入引擎（`apps/core-app/src/main/modules/launcher-import/`）**：
   - `discovery.ts`：覆盖 macOS / Windows / Linux 默认安装路径（仅显式调用时探测）与用户自定义导出文件/目录；强制 `realpath` 目录包含校验、`O_NOFOLLOW` 只读打开、`10 MiB` 文件上限、gzip 解压上限防炸弹与深度/文件数上限。
   - `target-writer.ts`：直接写入 Tuff 真实插件存储（`touch-snippets`、`touch-browser-open`、`touch-browser-bookmarks`），不新建平行假存储，并提供 `QuicklinkIndexedSourceItem` 投影函数。
   - `index.ts`：`LauncherImportService` 与 `LauncherImportModule` 提供 `discoverSources()`、`previewImport(sourceId, customPath?)`、`applyImport(previewId, selectedIds, targetWriter)`，支持基于 `launcher:<sourceId>:<hash>` 确定性指纹的跨实例幂等写入与失败关闭保护。
3. **当前诚实边界**：
   - Wave 2A 解析包与主进程核心服务、Wave 2B 主进程注册（`apps/core-app/src/main/index.ts`）、host-only Typed Transport SDK（`LauncherImportEvents` / `useLauncherImportSdk`）与设置页显式触发导入面板（`SettingLauncherImport.vue`）均已落地并通过密封临时目录单测与双端类型检查；
   - 打包态 Electron 运行时与真实第三方启动器安装目录的端到端 L3 实机冒烟验证仍在无并发 `core:dev` 环境下待补齐。

### Wave 2B：主进程装配与迁移向导 UI（本轮已落地，打包态实机验证待补齐）

1. 在 `apps/core-app/src/main/index.ts` 非阻塞挂载 `launcherImportModule`，并新增 host-only Typed Transport domain SDK（`assertHostOwnedLauncherImport`）。
2. 在设置页新增 `SettingLauncherImport.vue` 迁移面板：默认零自动扫盘，用户显式点击“探测”或选择自定义文件/目录后展示分类预览、脱敏计数与降级提示，按条目勾选后执行幂等写入，并展示插件兼容性清册。
3. 已补齐 `SettingLauncherImport.test.ts` 与 `launcher-import.test.ts` host-only transport 单测及双端 `typecheck`；真实第三方启动器导出样本与打包态 Electron 实机回归待后续独立验证窗口补齐。

### 明确非目标（Non-goals）

- **不做启动自动扫盘**：禁止在应用启动、窗口激活或后台定时任务中自动扫描第三方启动器目录。
- **不改写源启动器数据**：所有源目录和导出文件均以严格只读模式访问，不修改、不加锁、不清理原启动器配置。
- **不破解或绕过加密存储**：不尝试自动解密加密 `.rayconfig`、HapiGo 本地加密库或访问系统钥匙串 / Credential Locker / libsecret / Electron `safeStorage`（严格遵守 `PRD-QUALITY-BASELINE.md` §4.3）。
- **不直接执行外部插件代码**：工作流脚本、Raycast 扩展、uTools/Rubick `preload.js` 仅作静态元数据分析，绝不加载运行。
- **不引入第三方原生依赖**：XML Plist 解析与 SHA-256 指纹全部使用纯 TypeScript 实现，不新增 npm 依赖。

## 3. 五大启动器支持范围与降级口径

| 启动器 | 支持的输入形态 | 可直接导入 Tuff | 插件/工作流兼容性分级 | 明确降级场景与错误码 |
| --- | --- | --- | --- | --- |
| **Alfred** | `Alfred.alfredpreferences` 目录、导出的 JSON/XML Plist | `snippets/*/*.json`（`{clipboard}` 转 `{{clipboard}}`）、`websearch/prefs.plist` 自定义网页搜索、纯 `keyword -> openurl` 工作流 | `portable-direct`（纯 URL 触发）、`needs-adapter`（Script Filter / 脚本动作）、`unsupported-native`（AppleScript / NSAppleScript）；自动剔除 `variables` 环境变量 | 二进制 `bplist00` -> `unsupported-binary-plist`；非 macOS 无默认路径 -> `platform-default-unavailable`；单文件 JSON 损坏 -> `partial-parse-errors` |
| **Raycast** | 明文 JSON 导出、未加密/gzip 压缩 `.rayconfig`、含 `@raycast.*` 头的 Script Commands | `quicklinks`（`{argument}` 归一化为 `{query}` 网页搜索或静态快速链接）、`snippets`（`{clipboard}` 转 `{{clipboard}}`） | `@raycast/api` 扩展与 Shell/Python/Node 脚本 -> `needs-adapter`；`.applescript`/`.swift` -> `unsupported-native` | 密码加密或二进制 `.rayconfig` -> `encrypted-rayconfig`；解压超 `10 MiB` -> `file-size-limit-exceeded`；Linux 无默认路径 -> `platform-default-unavailable` |
| **uTools** | 插件目录 `plugin.json`（及同目录只读 `preload`/`main` 静态扫描）、导出 JSON | 导出 JSON 中的 `quicklinks` / `snippets` | 纯静态 HTML 页面（无 `preload`、无 `utools.*` 调用）-> `portable-direct`；含 `preload` 或调用 `utools.*`/Node API -> `needs-adapter`；`.node` 原生模块或 `system` 类型 -> `unsupported-native` | `plugin.json` 格式错误 -> `malformed-config`；默认目录不存在 -> `source-not-found` |
| **Rubick** | 插件 `package.json`（`pluginName`/`features`/`cmds`/`preload`/`pluginType`）、`local-plugins.json` 清单 | 导出 JSON 中的 `quicklinks` / `snippets` | 与 uTools 共享特性映射与兼容分级，保留 `ecosystem: 'rubick-npm'` 与 npm 包名提示；`pluginType: 'system'` -> `unsupported-native` | `package.json` 损坏 -> `malformed-config`；默认目录不存在 -> `source-not-found` |
| **HapiGo** | 导出的 JSON 与 XML Plist 配置 | `webSearches`/`customSearches`（`%s`/`{query}` 归一化）、`quicklinks`/`shortcuts`、`snippets`/`textExpansions` | `web`/`url` 扩展 -> `portable-direct`；常规扩展 -> `needs-adapter`；`native`/`swift`/`applescript` 扩展 -> `unsupported-native` | 专有本地 SQLite/Realm/加密库（`.sqlite`/`.db`/`.realm`/加密 JSON）-> `encrypted-hapigo-store`；二进制 Plist -> `unsupported-binary-plist`；非 macOS 无默认路径 -> `platform-default-unavailable` |

## 4. Tuff 真实目标存储映射

导入引擎不建立独立平行数据库，而是经由 `createTuffPluginTargetWriter` 写入 Tuff 现有真实落点：

1. **文本片段（`ImportedSnippet`）** -> `touch-snippets` 插件 `snippets.json`（`{ version: 1, snippets: [...] }`，遵循 `MAX_SNIPPETS = 256`、`title <= 120`、`content <= 64 KiB` 与敏感内容拦截）。
2. **自定义网页搜索（`ImportedQuicklink` 且 `kind === 'web-search'`）** -> `touch-browser-open` 插件 `search-settings.json` 的 `engines[]`（`id` 采用 `imp-<source>-<hash16>`，满足 `/^[a-z][a-z0-9-]{0,31}$/`，`name <= 32`、`keyword <= 32`、`urlTemplate <= 512` 且含 `{query}`，遵循 `MAX_ENGINES = 16`）。
3. **静态快速链接（`ImportedQuicklink` 且 `kind === 'quicklink'`）** -> `touch-browser-bookmarks` 插件 `bookmarks.json` 的 `items[]`（保留 `launcher:<sourceId>` 与 `kw:<keyword>` 标签，遵循 `MAX_BOOKMARKS = 200`，自然汇入 `touch-browser-bookmarks.quicklinks` -> `QUICKLINKS_INDEXED_SOURCE_ID` 索引流）。
4. **插件兼容性清册（`ImportedPluginCompatibility`）** -> 返回给预览及调用方回调持久化，附带合法的 Tuff `manifest` 骨架（`sdkapi: 261130`），不自动安装或启用外部代码。

## 5. 质量与安全约束

1. **类型安全与零违规调用**：全链路启用 TypeScript `strict`；主进程日志统一使用 `@talex-touch/utils/common/logger`，禁止裸 `console.*`、裸 `ipcMain`、直接 `fetch`/`axios` 或系统钥匙串/`safeStorage`。
2. **文件系统安全边界**：只读打开（`O_RDONLY | O_NOFOLLOW`）、`realpath` 包含验证、拒绝符号链接根与逃逸链接、单文件硬上限 `10 MiB`（含分块读取长度守卫与 gzip 解压长度上限）、最大遍历深度 `8`、最大扫描文件数 `1,000`、每来源最大预览条目 `2,000`；跳过 `node_modules`/`.git`/各类浏览器缓存目录。
3. **双层脱敏守卫**：解析器收集阶段执行第一层脱敏与纯密钥片段跳过；`LauncherImportService` 输出预览前与 `applyImport` / `target-writer` 写入前执行第二层 `containsSecret` 校验，阻断任何残留明文进入预览或磁盘。
4. **失败关闭与幂等性**：
   - `previewId` 默认 15 分钟过期且缓存上限 32 份；未知 `previewId`、已过期预览、空选择或含非法条目的 `selectedIds` 一律拒绝且零写入。
   - 目标插件未安装或 `savePluginFile` 失败时返回 `success: false` 与明确错误码，且不将该批次指纹记为已导入，允许修复后安全重试。
   - 已成功条目通过确定性指纹 `launcher:<sourceId>:<sha256_24>` 在内存与目标存储双层去重，二次导入或重启后重导入均准确跳过重复项。
5. **启动与性能预算**：`LauncherImportModule.onInit` 不执行任何磁盘探测或文件读取，启动关键路径增量 0 ms、0 次串行 `await`。

## 6. 验收清单

- [x] **功能验收（Wave 2A）**：Alfred、Raycast、uTools、Rubick、HapiGo 五款启动器解析器、纯 JS XML Plist 解析器、Tuff 真实插件目标写入器及跨重启幂等去重均通过密封单测与真实 `fs.mkdtemp` 夹具验证。
- [x] **安全验收（Wave 2A）**：API Key / Bearer Token / 私钥 / URL 认证参数清洗、符号链接逃逸拒收、`10 MiB` 文件上限、gzip 炸弹拒收、加密 `.rayconfig` 与 HapiGo SQLite 诚实降级、零启动扫描、零 `safeStorage`/Keychain 均已验证。
- [x] **质量验收（Wave 2A）**：`packages/utils` `launcher-import/` 与 `import-cycles.test.ts` 单测、`apps/core-app` `src/main/modules/launcher-import/` 单测、`typecheck:node`、Scoped ESLint 与 `git diff --check` 全部通过（注：打包态 Electron 与真实第三方软件本机目录验收留待 Wave 2B 接线后补齐）。
- [x] **产品界面与接线验收（Wave 2B 密封测试）**：已完成 `main/index.ts` 非阻塞装配、Host-Only Typed Transport SDK（`LauncherImportEvents` / `useLauncherImportSdk`）、设置页显式导入面板（`SettingLauncherImport.vue`）及单测/双端 `typecheck`。
- [ ] **打包态实机与真实样本验收（L3 待补齐）**：打包态 Electron 启动增量实测与真实 Alfred/Raycast/uTools/Rubick/HapiGo 用户目录实机验证（因本机 `core:dev` 正在运行，留待独立实机验收窗口执行）。
- [x] **文档验收（Wave 2A/2B）**：本 PRD 与 [launcher-import-contracts.md](../../engineering/specs/main-process/launcher-import-contracts.md) 口径一致，并已登记至 `docs/engineering/specs/main-process/index.md`。
- [x] **回滚验收**：Wave 2A 独立模块默认未挂入启动链且零 DB migration，随时可无损隔离或移除。

## 7. 回滚、兼容与退场策略

- **零影响隔离**：Wave 2A 不改动 `apps/core-app/src/main/index.ts`、数据库 `schema.ts` 或现有搜索热路径；Wave 2B 上线后，用户不触发迁移向导即完全不运行导入逻辑。
- **可逆数据标记**：导入至 `touch-snippets` 与 `touch-browser-bookmarks` 的条目均带有 `launcher:<sourceId>` 标签和 `launcher:<sourceId>:<hash>` 前缀 ID，导入至 `touch-browser-open` 的引擎带有 `imp-<prefix>-` ID 前缀，用户或后续维护脚本可精确筛选回滚导入数据，不影响原有手工数据。
- **格式演进策略**：若上游启动器调整导出结构，仅需在 `packages/utils/launcher-import/parsers/<source>.ts` 增量适配，未识别结构继续走显式 `malformed-config` 或加密降级码，不破坏既有稳定格式。
