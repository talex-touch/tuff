# Wave 2 发布就绪度审计与打包验收操作手册（2026-12-01）

> 审计日期：2026-12-01
> 审计基线：`task/feat/wave2-convergence`（`8a7f89389`，基于 `origin/master` `9a6beae0e` 叠加 5 笔 Wave 2A 整合提交：`21633a64d`、`2dc63c76e`、`14674c7a2`、`1c372568e`、`8a7f89389`）
> 当前包版本：`package.json` 与 `apps/core-app/package.json` 均为 `2.4.15-beta.15`
> 执行环境：macOS（`darwin`），Node `v24.9.0`，pnpm `11.24.0`，全部重型任务使用 `nice -n 10` 与 `pnpm_config_verify_deps_before_run=false`
> 运行约束：审计时本机 `127.0.0.1:5173` 存在活跃的 `pnpm core:dev` 监听进程（`node` PID `83440`），遵照 `AGENTS.md` 共享工作站纪律，本轮**未启动任何隔离或打包 Electron 实例**，也未执行 `pnpm install`、Git 推送或标签修改。

## 0. 结论摘要

1. **非 Electron 自动化门禁（11/11 全绿）**：在 `task/feat/wave2-convergence`（`8a7f89389`）上，隐私清册、插件包校验、Drizzle 快照漂移、`tuff-intelligence`、`utils`（`launcher-import`）、`nexus`（单元与守卫 + 文档双语结构）及 `core-app`（Node / Web 类型检查）全部以 `exit 0` 通过。
2. **只读发布清单实查（2 项预期失败）**：
   - `visible:experience:verify --requireCurrentVersion` 返回 `exit 1`（5 项失败）：除清单基线版本漂移（`manifest=2.4.12-beta.8` vs `current=2.4.15-beta.15`）外，清单引用的 4 个历史文件在当前工作树磁盘上已缺失，且仍保留 2 个已退役 Assistant surface。
   - `apps/nexus` 的 `check:runtime-evidence:deployed` 返回 `exit 1`：当前工作树缺少 `output/playwright` 下的 deployed Cloudflare Pages preview 证据包。
3. **发布说明与 Git 卫生现状**：`notes/update_2.4.15-beta.15.{zh,en}.md` 已包含浏览器工作区默认开启勘误且与已存在的 `v2.4.15-beta.15` 标签（`a6c086289`）一致；本地 `master` 已与 `origin/master` 对齐（`9a6beae0e`，领先 `stage`/`v2.4.15-beta.15` 42 笔提交）；本地存在 2 个带未提交改动的旧 worktree 与 7 条远端已删除的 `[gone]` 分支，均需用户审阅并明确授权后处置。

---

## 1. 非 Electron 自动化门禁矩阵

### 1.1 必跑自动化门禁实测结果（`8a7f89389`）

以下命令均在 `task/feat/wave2-convergence`（`8a7f89389`）检出分支上以 `pnpm_config_verify_deps_before_run=false` 与 `nice -n 10` 实际执行：

| # | 门禁项 | 执行命令 | 结果 | 实测计数与摘要 |
| ---: | --- | --- | --- | --- |
| 1 | 敏感数据清册校验 | `corepack pnpm privacy:inventory:verify` | PASS（`exit 0`） | `schema=talex.touch.sensitive-data-inventory/v1`；`entries=19`（`portableEntries=3`，`nonPortableEntries=16`）；`evidenceReferences=84`；`evidenceAnchors=structural`；`sourceVerification=typescript-ast` |
| 2 | 官方插件清单与策略校验 | `pnpm plugins:validate` | PASS（`exit 0`） | `41/41` 插件通过包策略与清单校验；搜索提供者覆盖率 `35/35` push 插件声明 `manifest.searchProviders` |
| 3 | Drizzle 快照漂移棘轮 | `node scripts/check-drizzle-snapshot-drift.mjs` | PASS（`exit 0`） | `journalEntries=59`（`0000`–`0058`），`snapshots=14`，缺失快照数精确等于 `KNOWN_MISSING_SNAPSHOTS=45`（无未登记漂移） |
| 4 | `tuff-intelligence` 单元测试 | `pnpm -C packages/tuff-intelligence exec vitest run` | PASS（`exit 0`） | `16/16` 测试文件，`92/92` 用例通过（4.07s） |
| 5 | `tuff-intelligence` 类型检查 | `pnpm -C packages/tuff-intelligence exec tsc --noEmit` | PASS（`exit 0`） | 0 处类型错误 |
| 6 | `utils` 启动器导入测试 | `pnpm -C packages/utils exec vitest run launcher-import/` | PASS（`exit 0`） | `1/1` 测试文件（`__tests__/launcher-import/launcher-import.test.ts`），`18/18` 用例通过（279ms） |
| 7 | `utils` 构建类型检查 | `pnpm -C packages/utils exec tsc --noEmit -p tsconfig.build.json` | PASS（`exit 0`） | 0 处类型错误 |
| 8 | `nexus` 应用与守卫测试 | `pnpm -C apps/nexus exec vitest run app/ test/guards/` | PASS（`exit 0`） | `95/95` 测试文件，`841/841` 用例通过（4.53s；含 `i18n-key-existence.test.ts` `13/13` 与 `i18n-cjk-fallback-coverage.test.ts`） |
| 9 | `nexus` 双语文档结构对齐 | `pnpm -C apps/nexus run check:doc-parity` | PASS（`exit 0`） | `105/105` 组 `.zh.mdc` / `.en.mdc` 标题层级一致，0 漂移 |
| 10 | `core-app` 主进程类型检查 | `pnpm -C apps/core-app run typecheck:node` | PASS（`exit 0`） | `tsc --noEmit -p tsconfig.node.json --composite false`，0 处错误 |
| 11 | `core-app` 渲染层类型检查 | `TUFF_SKIP_TUFFEX_BUILD=1 pnpm -C apps/core-app run typecheck:web` | PASS（`exit 0`） | `vue-tsc --noEmit -p tsconfig.web.json --composite false`（复用预构建 `@talex-touch/tuffex` 产物），0 处错误 |

### 1.2 只读发布阻断校验器实测结果（预期 FAIL）

以下两项为纯文件/清单只读校验（不启动 Electron、不访问外网），用于核对当前发布阻断的精确失败原因：

| 门禁项 | 执行命令 | 结果 | 实测失败原因 |
| --- | --- | --- | --- |
| AI Stable 可见体验清单（严格当前版本） | `corepack pnpm -C apps/core-app run visible:experience:verify -- --input "../../docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/coreapp-visible-experience-manifest.json" --requireAllPassed --requireArtifactPaths --requireVisualArtifacts --requireCheckedEvidence --requireEvidenceTags --requireExistingArtifacts --requireNonEmptyArtifacts --requireCurrentVersion --compact` | FAIL（`exit 1`） | 5 项失败：① `baselineVersion` 失配（`manifest=2.4.12-beta.8`，`current=2.4.15-beta.15`）；② 4 个清单引用文件在当前工作树磁盘上不存在（`../startup-packaged-hot-runs-2026-06-21/第10次运行报告.md`、`../startup-packaged-cold-runs-2026-06-21/第01次运行报告.md`、`raw/packaged-ai-ask-ocr-forced-feature-updated-plugin-after-wait-probe.json`、`raw/packaged-ai-ask-ocr-forced-feature-updated-plugin-after-wait.png`）。去掉 `--requireCurrentVersion` 后仍因后 4 项缺件返回 `exit 1`。 |
| Nexus 线上 Preview 运行时证据门禁 | `pnpm -C apps/nexus run check:runtime-evidence:deployed` | FAIL（`exit 1`） | 当前工作树缺少 `output/playwright` 目录及当前版本的 `nexus-cloudflare-pages-preview-runtime-smoke-YYYY-MM-DD.{json,md,har}` 证据包。 |

### 1.3 诚实边界与工作树复现注记

- **已证明范围**：上述 11 项全绿仅证明 `task/feat/wave2-convergence`（`8a7f89389`）的静态类型、插件包策略、隐私清册结构锚点、Drizzle 迁移日志棘轮、Nexus 双语文档结构与非 Electron 单测/守卫全部通过。
- **未证明范围**：不证明任何打包 Electron 运行时行为、原生 `.node` / Rust helper 在签名包内的加载与权限（TCC / AppArmor / UAC）、跨平台物理真机安装/更新、空闲态 CPU 与能耗、真实用户 profile SQLite 迁移、以及 Cloudflare Pages 线上部署态表现。
- **独立 worktree 零拷贝依赖注记**：在通过软链复刻主仓 `node_modules` 的独立 worktree 中，直接软链 `<pkg>/node_modules` 会导致包内 `@talex-touch/*` 相对软链回指主仓（`master` `9a6beae0e`）而非当前 worktree（`8a7f89389`），从而在 `core-app` 类型检查中误报缺失 Wave 2A 新增导出。复现时须为含 `@talex-touch/*` 的工作区包建立指向当前 worktree `packages/*` 的本地软链林，并补链 `packages/tuffex-core/dist`，切勿 `git add` 任何软链。
- **与 Wave 2B 并行轨道的关系**：本账本锚定 Wave 2A 收敛基线 `8a7f89389`。待 Wave 2B 的 Secret Vault（含 `0059_secret_vault.sql`、`KNOWN_MISSING_SNAPSHOTS` 45 → 46、敏感数据清册更新）与 `AppProvider` R9 收敛合入后，应复跑第 1、3、7、10、11 项门禁刷新合流后计数。

---

## 2. 受 Electron / 实机 / 外部部署阻塞的验收门禁与执行手册

> **执行前置检查（强制）**：启动任何本地 Electron 或打包应用探针前，必须先停止用户的 `pnpm core:dev`，并确认端口 `5173` 无监听、默认 `@talex-touch/core-app` profile 无存活的 `Electron Helper` 进程。同一时间只允许运行 1 个隔离 Electron 实例，证据落盘后立即关闭进程。

```bash
# 确认无活跃的 pnpm core:dev 或默认 profile Electron 实例（两行均应无输出）
lsof -nP -iTCP:5173 -sTCP:LISTEN
pgrep -fl "Electron Helper.*@talex-touch/core-app"
```

若待测目标为当前源码而非已安装的 `/Applications/Tuff.app`，先构建未打包应用目录：

```bash
nice -n 10 corepack pnpm -C plugins/touch-intelligence run build
nice -n 10 corepack pnpm -C apps/core-app run build:unpack
```

### 2.1 Browser 2.5.2 现代浏览器工作区生命周期与选区 AI 右键菜单

- **当前现状**（来源：`docs/plan-prd/03-features/browser-workspace-2.5.2-plan-prd.md`、`docs/plan-prd/TODO.md`）：
  - Phase 1 与 Phase 2 全部代码能力已落地：`betaFeatures.browserWorkspace` 自 `73e6a1b8c` 起默认开启（含一次性迁移），Space 隔离标签、LRU 挂起（`maxWarmGuests=6`、`idleDiscardMs=10m`）、前进/后退快捷键（`Alt+ArrowLeft/Right` 与 macOS `Cmd+[/]`）以及主/侧栏访客视图网页选区 CoreBox AI 解释/翻译原生右键菜单（`apps/core-app/src/main/modules/browser/context-menu.ts`）均已有单元测试覆盖。
  - Phase 3（`adblock-rust`、智能暗色模式）已按产品决策搁置延后，不纳入 2.5.2 验收范围。
  - **开放缺口**：真实打包 Electron 下的窗口缩放视口对齐、关闭/挂起标签后 `WebContentsView` 与 `context-menu` 监听器释放、网页选区触发右键 AI 解释/翻译直达 CoreBox、以及手动关闭开关后顶栏 `BrowserTabStrip` 退场与 `/browser` 路由拦截的实机验收。
- **验收命令**（先跑无 Electron 回归基线，再在停止 `core:dev` 后以隔离 profile 启动打包应用实测）：

```bash
# 1. 非 Electron 浏览器模块与侧栏/视图回归基线
nice -n 10 pnpm -C apps/core-app exec vitest run \
  src/main/modules/browser/ \
  src/renderer/src/views/base/browser/ \
  src/renderer/src/components/shell/ShellSidebar.test.ts

# 2. 停止 core:dev 后，以隔离 userData 启动打包版实测（验证缩放、LRU 挂起、选区右键 AI 解释/翻译、关闭开关零回归）
mkdir -p /tmp/tuff-browser-252-profile
TUFF_STARTUP_BENCHMARK_USER_DATA_DIR=/tmp/tuff-browser-252-profile \
  TUFF_PACKAGED_ACCEPTANCE_ISOLATED=1 \
  nice -n 10 apps/core-app/dist/mac-arm64/tuff.app/Contents/MacOS/tuff \
  --remote-debugging-port=9491
```

### 2.2 AI 2.5.0 Stable `--requireCurrentVersion` 全量重采与 `AI-STABLE-06`

- **当前现状**（来源：`docs/plan-prd/TODO-AI.md`、`docs/plan-prd/04-implementation/Evidence-Matrix-AI-Stable-2026-06-18.md`、`docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/coreapp-visible-experience-manifest.json`）：
  - 清单 `baselineVersion` 仍为 `2.4.12-beta.8`，与当前 `apps/core-app/package.json`（`2.4.15-beta.15`）不匹配。
  - 实测 `visible:experience:verify` 还暴露 4 个引用文件缺失（`startup-packaged-{hot,cold}-runs-2026-06-21` 逐次报告已移除，且 `raw/packaged-ai-ask-ocr-forced-feature-updated-plugin-after-wait-*` 未入库），且清单仍保留已于 `2026-10-08` 退役的 `assistant-floating-ball-entry` 与 `assistant-screenshot-translate` 两项 surface。
  - `AI-STABLE-06`（model/capability unsupported）当前仍指向 2026-06-18 旧客户端硬编码 `NEXUS_STREAM_UNSUPPORTED` 截图；2026-07-13 已接通已认证 token SSE，必须按真实 server/model capability denial 复采。
- **验收命令**（停止 `core:dev` 后在当前版本打包产物上顺序执行，切勿并行启动多个 Electron）：

```bash
# 1. 重采打包版冷/热启动基准（替代缺失的 2026-06-21 逐次报告引用）
nice -n 10 corepack pnpm -C apps/core-app run startup:bench:packaged:hot
nice -n 10 corepack pnpm -C apps/core-app run startup:bench:packaged:cold

# 2. 运行打包版 AI Provider、固定失败矩阵（含 unsupported-model / AI-STABLE-06）与辅助生命周期验收
nice -n 10 corepack pnpm -C apps/core-app run acceptance:packaged:ai-provider -- \
  --appBundle dist/mac-arm64/tuff.app \
  --output /tmp/tuff-ai-provider-2.4.15-beta.15.json

nice -n 10 corepack pnpm -C apps/core-app run acceptance:packaged:ai-failure-matrix -- \
  --appBundle dist/mac-arm64/tuff.app \
  --output /tmp/tuff-ai-failure-matrix-2.4.15-beta.15.json

nice -n 10 corepack pnpm -C apps/core-app run acceptance:packaged:ai-auxiliary -- \
  --appBundle dist/mac-arm64/tuff.app \
  --liveMcpOutput /tmp/tuff-ai-live-mcp-2.4.15-beta.15.json \
  --privacyLifecycleOutput /tmp/tuff-ai-privacy-lifecycle-2.4.15-beta.15.json

# 3. 挂载到已准备好的打包实例 CDP（端口 9342）采集 AI-STABLE-06 及各 AI-STABLE-* 截图与探针 JSON
nice -n 10 corepack pnpm -C apps/core-app run visible:experience:ai-ask-probe -- \
  --remoteDebuggingUrl http://127.0.0.1:9342/json/list \
  --expectEvidenceTag AI-STABLE-06 \
  --screenshot /tmp/tuff-ai-stable-06.png \
  --output /tmp/tuff-ai-stable-06-probe.json

# 4. 补齐全部现役 surface 证据、清理已退役两项并更新 baselineVersion 后，执行严格当前版本门禁
corepack pnpm -C apps/core-app run visible:experience:verify -- \
  --input "../../docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/coreapp-visible-experience-manifest.json" \
  --requireAllPassed \
  --requireArtifactPaths \
  --requireVisualArtifacts \
  --requireCheckedEvidence \
  --requireEvidenceTags \
  --requireExistingArtifacts \
  --requireNonEmptyArtifacts \
  --requireCurrentVersion
```

### 2.3 B1 本地 EmbeddingGemma 2 打包 helper 发布验收

- **当前现状**（来源：`docs/engineering/reports/search-crossplatform-audit.md`、`docs/engineering/reports/file-search-integration-2.5.1-2026-10-11.md`、`apps/core-app/src/main/modules/ai/local-embedding-assets.ts`）：
  - 开发态与隔离模型的 PDF 页级（2026-10-11）和图片（2026-10-12）写入/召回验收已通过，不重开 dev 验收。
  - **开放缺口**：签名发布包（`/Applications/Tuff.app`）中受控安装清单（`~/Library/Application Support/Tuff/intelligence/local-embedding.json` 或显式 `TUFF_LOCAL_EMBEDDING_HELPER` + `TUFF_LOCAL_EMBEDDING_HELPER_SHA256` + `TUFF_LOCAL_EMBEDDING_MODEL_DIR`）的真实打包运行时加载、SHA-256 强制校验、PDF/PNG 768 维向量写入（split 单写者）与 CoreBox 召回闭环（验证无隐式模型下载、无失败回云 fallback）。
- **验收命令**：

```bash
# 1. 非 Electron 本地嵌入运行时与单写者拆分契约回归
nice -n 10 pnpm -C apps/core-app exec vitest run \
  src/main/modules/ai/local-embedding-digest.test.ts \
  src/main/modules/ai/local-embedding-model.test.ts \
  src/main/modules/ai/local-embedding-runtime.test.ts \
  src/main/modules/ai/local-knowledge-embedding-port.test.ts \
  src/main/modules/box-tool/addon/files/embedding-service.split.test.ts

# 2. 核对受控本地安装清单格式（version=1、platform/arch、绝对路径、64 位 hex helperSha256）
cat "$HOME/Library/Application Support/Tuff/intelligence/local-embedding.json"

# 3. 停止 core:dev 后，以隔离 userData 启动签名打包版验证真实 PDF/PNG 索引与 CoreBox 语义召回
mkdir -p /tmp/tuff-b1-packaged-profile
TUFF_STARTUP_BENCHMARK_USER_DATA_DIR=/tmp/tuff-b1-packaged-profile \
  TUFF_PACKAGED_ACCEPTANCE_ISOLATED=1 \
  nice -n 10 /Applications/Tuff.app/Contents/MacOS/tuff \
  --remote-debugging-port=9492
```

### 2.4 R1 原生截图与 OCR 跨平台打包资源及实机捕获验收（`#321`、`#322`）

- **当前现状**（来源：`docs/engineering/reports/search-crossplatform-audit.md`、`docs/plan-prd/TODO-AI.md`）：
  - `native-protocol.yml` 三平台构建契约已绿；macOS `darwin/arm64` 官方签名包（`v2.4.15-beta.13`）已完成 `ScreenCaptureKit` 实拍（`4112x2658` PNG）及 `tuff_native_audio.node` / `tuff_native_ocr.node` 加载实证。
  - PR `#2333`（`9c75810aa`）已修复 `electron-builder install-app-deps` 剥离 `tuff_native_screenshot.node` 与 `tuff-native-ocr(.exe)` 的问题。
  - **开放缺口**：核验 `v2.4.15-beta.15+` 发布 CI 产出的 Windows / Linux 打包产物确含上述二进制，并在有桌面会话的 Windows / Linux 物理机完成真实截图捕获与 OCR 冒烟后关闭 `#321` / `#322`。
- **验收命令**：

```bash
# 1. 本机/CI 原生模块生产契约校验（无 Electron）
nice -n 10 pnpm -C packages/tuff-native run verify:screenshot-production
nice -n 10 pnpm -C packages/tuff-native run verify:audio-production
nice -n 10 pnpm -C packages/tuff-native run test:ocr-helper

# 2. 核验打包后解包目录的原生二进制完整性（macOS 示例；Windows/Linux 替换为对应解包目录）
ls -la "/Applications/Tuff.app/Contents/Resources/node_modules/@talex-touch/tuff-native/build/Release/"

# 3. 在目标平台的签名/发布包内以 ELECTRON_RUN_AS_NODE=1 执行真实截图载体握手与探针（停止 core:dev 后执行）
ELECTRON_RUN_AS_NODE=1 /Applications/Tuff.app/Contents/MacOS/tuff -e '
const sp = require("/Applications/Tuff.app/Contents/Resources/node_modules/@talex-touch/tuff-native/screenshot-protocol.js");
const loaded = sp.loadScreenshotCarrier({ clientName: "release-gate-probe", clientVersion: "2.4.15-beta.15" });
console.log("loaded:", Boolean(loaded.carrier), loaded.reason || "ok");
if (loaded.carrier) {
  console.log(JSON.stringify(loaded.carrier.handshake(), null, 2));
  loaded.carrier.dispose();
}
'
```

### 2.5 R2 macOS `darwin/x64`（Intel）物理真机安装、启动与 OTA 验收

- **当前现状**（来源：`docs/engineering/reports/search-crossplatform-audit.md`）：
  - `darwin/arm64` 签名/公证/Gatekeeper 验签通过；PR `#2318`（`67ea177c0`）修复双架构归档覆盖；PR `#2333`（`9c75810aa`）补齐 `update-system.test.ts` 架构失配拒绝单测。
  - **开放缺口**：物理 Intel（`darwin/x64`）Mac 安装、启动与 OTA 升级实机验收（严禁以 `arm64` 验签冒充 `x64` 运行验收）。
- **验收命令**（在物理 Intel `x86_64` Mac 上安装对应 `macos-x64.dmg` 后执行）：

```bash
# 1. 确认宿主与安装包二进制均为 x86_64 架构
uname -m
file /Applications/Tuff.app/Contents/MacOS/tuff

# 2. 校验 Developer ID 签名、Gatekeeper 与公证装订
node apps/core-app/scripts/verify-macos-release-signing.mjs \
  --mode developer-id \
  --app-bundle /Applications/Tuff.app \
  --output /tmp/tuff-macos-x64-signing.json

# 3. 隔离冷启动并核验更新诊断（导出更新诊断 JSON 后传入校验器）
mkdir -p /tmp/tuff-x64-profile
TUFF_STARTUP_BENCHMARK_USER_DATA_DIR=/tmp/tuff-x64-profile \
  TUFF_PACKAGED_ACCEPTANCE_ISOLATED=1 \
  /Applications/Tuff.app/Contents/MacOS/tuff --remote-debugging-port=9493

corepack pnpm -C apps/core-app run update:diagnostic:verify -- --input /tmp/tuff-x64-update-diagnostic.json
```

### 2.6 R8 Linux（Ubuntu 24.04）FUSE3/AppArmor 发布实测与能力缺口（`#213`）

- **当前现状**（来源：`docs/engineering/reports/search-crossplatform-audit.md`）：
  - PR `#2333`（`9c75810aa`）已切换 FUSE3 `toolsets.appimage: '1.0.3'`、显式配置 `.deb` `appArmorProfile`（`userns`）与 Ubuntu 24.04 `t64` OR 依赖，并补齐 `scripts/classify-app-launch.mjs` 对 `missing-fuse` / `extract-timeout` 的分类。
  - **开放缺口**：`v2.4.15-beta.15+` 发布 CI 与真实 Ubuntu 24.04 桌面实测 AppImage + `.deb` 启动；此外 Linux 原生 OCR（stub）、更新安装（仅 `shell.openPath`）、应用图标缓存与统一 Linux 验收框架仍为中长期开放缺口。
- **验收命令**：

```bash
# 1. 启动失败分类器自检（可在任意平台无 Electron 运行）
node scripts/classify-app-launch.mjs --self-test

# 2. 在 Ubuntu 24.04 目标机安装 .deb 并核验 AppArmor 配置与实际启动分类
sudo dpkg -i /path/to/tuff_*_amd64.deb || sudo apt-get install -f -y
test -f /etc/apparmor.d/tuff && head -n 20 /etc/apparmor.d/tuff
timeout 45s /opt/tuff/tuff > /tmp/deb-launch.log 2>&1; DEB_CODE=$?
if [ "$DEB_CODE" -eq 124 ]; then DEB_STATE=alive; else DEB_STATE=dead; fi
node scripts/classify-app-launch.mjs /tmp/deb-launch.log "$DEB_CODE" "$DEB_STATE"

# 3. 在 Ubuntu 24.04 目标机核验 FUSE3 AppImage 启动分类
chmod +x /path/to/tuff-*.AppImage
timeout 45s /path/to/tuff-*.AppImage > /tmp/appimage-launch.log 2>&1; CODE=$?
if [ "$CODE" -eq 124 ]; then STATE=alive; else STATE=dead; fi
node scripts/classify-app-launch.mjs /tmp/appimage-launch.log "$CODE" "$STATE"
```

### 2.7 R12 搜索内核进程化与 R13 打包 10 分钟空闲能耗长稳（Phase 0 Metric 2）

- **当前现状**（来源：`docs/engineering/reports/3.0-runtime-and-energy-decision-2026-10-21.md`、`docs/engineering/reports/search-crossplatform-audit.md`）：
  - Phase 0 在 `v2.4.15-beta.13` 仅完成了 Metric 1（冷启动 `3,429ms`）与 Metric 3（10 分钟空闲按进程 RSS/CPU），Metric 2（`sudo powermetrics` + Activity Monitor Energy Impact）仍为 `requires-sudo` / `pending-manual-import`，故 `baselineClaimable: false`。
  - Phase 1 `utilityProcess` 搜索内核（`TUFF_SEARCH_KERNEL_UTILITY_PROCESS=1`，默认仍为 `worker_threads`）、Phase 2 `IdleBudgetCoordinator`（PR `#2322`）与 Phase 3 后台渲染 0 Hz 停帧（PR `#2281`）代码均已入主线，但 `v2.4.15-beta.15+` 正式打包 10 分钟空闲能耗复测与 `utilityProcess` 打包 Electron soak 仍开放。
- **验收命令**（停止 `core:dev` 后在 macOS 宿主机执行）：

```bash
# 1. R13 / Phase 0 Metric 2 + 空闲 10 分钟能耗复测（先在双终端采 powermetrics，再把离线文本与 Activity Monitor 读数导入非 dry-run 探针以闭合 baselineClaimable）
# 终端 A（需要 sudo 授权，与待测 10 分钟空闲窗口同步采样）：
sudo powermetrics --samplers tasks -i 5000 -n 120 > /tmp/tuff-powermetrics-tasks.txt

# 终端 B（先完成一次带 --outputDir 的 10 分钟隔离基线采集，或直接把已采完的 --powermetricsInput 与 Activity Monitor Energy Impact 一并传入非 dry-run 探针；注意 --dryRun 会跳过 powermetrics 解析）：
nice -n 10 node apps/core-app/scripts/coreapp-energy-baseline-probe.mjs \
  --appPath /Applications/Tuff.app \
  --idleSeconds 600 \
  --sampleIntervalMs 5000 \
  --powermetricsInput /tmp/tuff-powermetrics-tasks.txt \
  --activityMonitorEnergyImpact <实测数值> \
  --outputDir /tmp/tuff-energy-baseline

# 2. R12 打包版 utilityProcess 搜索内核三阶段隔离验收（bootstrap / split / rollback / parity）
TUFF_SEARCH_KERNEL_UTILITY_PROCESS=1 \
  nice -n 10 corepack pnpm -C apps/core-app run search-split:app-evidence -- \
  --launch packaged \
  --appBundle /Applications/Tuff.app \
  --profile /tmp/tuff-split-utility-evidence \
  --seedAppCatalog
```

### 2.8 `#308` Windows Everything 严格验收清单回填

- **当前现状**（来源：`docs/plan-prd/TODO.md`、`docs/plan-prd/TODO-R3.md`、`docs/engineering/reports/search-crossplatform-audit.md`）：
  - 托管 `windows-2022` CI `Windows Everything Production Gate` 已于 PR `#2319`（`6022abdce`，run `45913177460`）实现 `26/26` 通过（覆盖 SDK 与 unavailable 降级 CoreBox UI）。
  - **开放缺口**：在 Windows 真机补齐完整交互证据与人工核验清单并回填 `windows-acceptance-manifest.json`，通过严格门禁后方可关闭 `#308`。
- **验收命令**（在 Windows 真机按序执行）：

```bash
# 1. 生成 Windows 严格验收清单模板、人工核验 Markdown 模板与采集计划
pnpm -C apps/core-app run windows:acceptance:template -- \
  --evidenceDir evidence/windows \
  --output evidence/windows/windows-acceptance-manifest.json \
  --writeManualEvidenceTemplates \
  --writeCollectionPlan

# 2. 在 Windows 真机补齐各项探针/人工证据后，运行完整严格校验门禁
pnpm -C apps/core-app run windows:acceptance:verify -- \
  --input "evidence/windows/windows-acceptance-manifest.json" \
  --strict \
  --requireEvidencePath \
  --requireExistingEvidenceFiles \
  --requireNonEmptyEvidenceFiles \
  --requireCompletedManualEvidence \
  --requireEvidenceGatePassed \
  --requireCaseEvidenceSchemas \
  --requireVerifierCommand \
  --requireVerifierCommandGateFlags \
  --requireRecommendedCommandGateFlags \
  --requireRecommendedCommandInputMatch \
  --requireSearchTrace \
  --requireClipboardStress \
  --requireEverythingSearchManualChecks \
  --requireEverythingSearchUiEvidence \
  --requireCommonAppLaunchDetails \
  --requireCopiedAppPathManualChecks \
  --requireUpdateInstallManualChecks \
  --requireDivisionBoxDetachedWidgetManualChecks \
  --requireTimeAwareRecommendationManualChecks \
  --requireCommonAppTargets ChatApp,Codex,"Apple Music"
```

### 2.9 Nexus Deployed Cloudflare Pages Preview HAR 与线上门禁

- **当前现状**（来源：`docs/plan-prd/TODO-nexus.md`、`apps/nexus/scripts/collect-deployed-preview-evidence.mjs`）：
  - 代码侧构建/预算门禁与本地 Wrangler 复验已清零，2026-11-23 曾在 `https://tuff.tagzxia.com` 完成一次 deployed 采证（`8/8` 路由 HTTP `200`、真实 `bfcache` 命中、GitHub OAuth 回调通过）。
  - **开放缺口**：当前版本（含 Nuxt 4.5.2 升级与 Wave 2A `nexus-i18n` 改动）尚无对应的 Cloudflare Pages preview HAR/JSON 证据包，本地 `check:runtime-evidence:deployed` 保持 fail-closed；此外 `#1788` 的 Preview/生产原子写入长稳验收仍开放。采集涉及外部 HTTPS preview 主机与真实登录会话，需操作员确认后执行。
- **验收命令**：

```bash
# 1. Dry-run 核对采集计划与必需输入格式（无网络请求）
pnpm -C apps/nexus run collect:runtime-evidence:deployed

# 2. 针对已部署的 Cloudflare Pages HTTPS preview 采集路由、API、HAR 与 bfcache 证据
pnpm -C apps/nexus run collect:runtime-evidence:deployed -- \
  --base-url https://<cloudflare-pages-preview-host> \
  --output-dir output/playwright \
  --auth-state output/playwright/<storage-state>.json \
  --provider-callback-evidence output/playwright/<provider-callback-evidence>.json

# 3. 校验 deployed preview 最终生产门禁
pnpm -C apps/nexus run check:runtime-evidence:deployed
```

---

## 3. 发布跟进与本地 Git 卫生清单（全部须用户明确授权后再执行）

> **强制授权边界**：下列全部命令涉及 Git 分支移动、标签操作、远端 Workflow 触发或本地工作树/分支删除，**严禁未经用户明确授权自动执行**。

### 3.1 `v2.4.15-beta.15` 标签与双语发布说明核对及同步

**只读核对事实**：

- `package.json` 与 `apps/core-app/package.json` 当前版本均为 `2.4.15-beta.15`。
- 注解标签 `v2.4.15-beta.15` 已存在，指向 `a6c086289`（与 `stage`、`origin/stage` 一致，打标时间 `2026-11-27 16:36:45 +0800`）。
- `notes/update_2.4.15-beta.15.zh.md:18` 与 `notes/update_2.4.15-beta.15.en.md:18` **已包含** `betaFeatures.browserWorkspace` 自 `73e6a1b8c` 起默认开启（替代 `v2.4.15-beta.9` 历史“默认关闭”旧措辞）的勘误说明，且与标签内快照内容完全一致（`git diff v2.4.15-beta.15..HEAD -- notes/update_2.4.15-beta.15.{zh,en}.md` 为空）。
- `docs/plan-prd/TODO.md:60` 仍将该项标记为待勾选，等待确认 `v2.4.15-beta.15` 已完成 GitHub Release 与 Nexus 同步后勾除。
- `origin/master`（`9a6beae0e`）目前已领先 `stage` / `v2.4.15-beta.15`（`a6c086289`）**42 笔提交**（另加 `task/feat/wave2-convergence` 5 笔提交）。后续发布跟进应严格区分“补同步既有 `beta.15` 说明”与“切下一测试版 `beta.16`”两步：

```bash
# [需用户授权] 路径 A：若 Nexus 线上尚未同步 v2.4.15-beta.15 双语发布说明，触发既有同步工作流并回读校验
gh workflow run sync-nexus-release-notes.yml -f tag=v2.4.15-beta.15
# 确认 GitHub Release 与 https://tuff.tagzxia.com/api/releases/v2.4.15-beta.15?assets=false 一致后，再在独立 PR 中勾除 docs/plan-prd/TODO.md:60

# [需用户授权] 路径 B：待 Wave 2 PR 合入 origin/master 后，按 branch-and-release.md 切下一个测试版 v2.4.15-beta.16
# 1) 先让 stage 追平 origin/master 并通过分支策略 I1 门禁
git switch stage && git pull
git merge --ff-only origin/master
pnpm check branch-policy
# 2) 新增 notes/update_2.4.15-beta.16.{zh,en}.md，再用 bumpp 推进版本、打标并推送
npx bumpp --git-check --preid beta --release prerelease --push package.json apps/core-app/package.json
```

### 3.2 本地 `master` 与 `stage` 快进对齐

**只读核对事实**：

- 主工作树 `/Users/talexdreamsoul/Workspace/Projects/talex-touch` 当前位于 `master`，工作树干净。
- 当前 `master` 与 `origin/master` 同指向 `9a6beae0e`（`0 ahead / 0 behind`），**现阶段无需额外快进**；待 Wave 2 PR 经 CI 合入 `origin/master` 后再执行快进。
- `stage` 与 `origin/stage` 同指向 `a6c086289`（落后 `origin/master` 42 笔提交，属两次 beta 之间的正常状态；仅在准备发布新 beta 时追平）。

```bash
# [需用户授权] Wave 2 PR 合入 origin/master 后，在主工作树快进本地 master
git -C /Users/talexdreamsoul/Workspace/Projects/talex-touch fetch origin --prune
git -C /Users/talexdreamsoul/Workspace/Projects/talex-touch switch master
git -C /Users/talexdreamsoul/Workspace/Projects/talex-touch merge --ff-only origin/master
```

### 3.3 本地陈旧工作树（worktrees）与已合入分支清理清单

审计共检出 7 个工作树与 26 条本地分支（含 3 条长期分支 `master`/`stage`/`gh-pages`、2 条组 A、7 条组 B、11 条组 C、3 条组 D），按风险分级如下（**切勿未经检查直接 `--force` 删除**）：

#### A. 含未提交改动的过期 worktree（2 个，须先审阅 `git diff` 再决定丢弃或迁移）

| Worktree 路径 | 分支与 HEAD | 与 `origin/master` 关系 | 实测未提交改动 |
| --- | --- | --- | --- |
| `/private/tmp/tuff-data-mosaic` | `task/feat/tuffex-data-mosaic`（`6da1962ee`） | 已是祖先（落后 4，PR `#2387` 已合入 `TxDataMosaic`） | 25 个已修改文件 + 6 个未跟踪路径（共 31 条，覆盖 `apps/tuffex-docs/`、`packages/tuffex/`、`packages/tuffex-core/`） |
| `/Users/talexdreamsoul/Workspace/Projects/.talex-touch-metric-card-wt` | `task/feat/tuffex-metric-card`（`6cb93ab18`） | 已是祖先（落后 13，PR `#2377` 已合入 `TxMetricCard`） | 20 个已修改文件 + 6 个未跟踪路径（共 26 条，覆盖 `apps/tuffex-docs/`、`packages/tuffex/`、`packages/tuffex-core/`） |

```bash
# [需用户授权] 第一步：只读检查两个旧 worktree 的未提交改动是否已被后续 PR 覆盖
git -C /private/tmp/tuff-data-mosaic status -sb && git -C /private/tmp/tuff-data-mosaic diff --stat
git -C /Users/talexdreamsoul/Workspace/Projects/.talex-touch-metric-card-wt status -sb && git -C /Users/talexdreamsoul/Workspace/Projects/.talex-touch-metric-card-wt diff --stat

# [需用户授权] 第二步：确认改动无需保留后移除 worktree 并删除已合入分支
git worktree remove --force /private/tmp/tuff-data-mosaic
git worktree remove --force /Users/talexdreamsoul/Workspace/Projects/.talex-touch-metric-card-wt
git branch -d task/feat/tuffex-data-mosaic task/feat/tuffex-metric-card
```

#### B. 远端已删除（`[origin/...: gone]`）的已合入本地分支（7 条）

以下 7 条分支对应的 PR 均已通过 squash-merge 合入 `origin/master`，因此 `git branch -d` 会提示非直接祖先，须在用户确认后使用 `git branch -D` 清理：

- `task/ci/publish-tuffex-core`（`bc5dc3d24`，对应 PR `#2378`）
- `task/ci/tuffex-react-wc-publish`（`69c09c92c`，对应 PR `#2379`）
- `task/feat/home-working-trace-and-fixes`（`a7a1acad8`，对应 PR `#2374`）
- `task/feat/tuffex-neon-text`（`792bc6a61`，对应 PR `#2383`）
- `task/feat/tuffex-pro-react-wc`（`233a84fc1`，对应 PR `#2384`）
- `task/fix/cross-spawn-710`（`32152ae82`，对应 PR `#2385`）
- `task/fix/runtime-startup-and-index-loop`（`db57b9e2d`，对应 PR `#2386`）

```bash
# [需用户授权] 确认上述 7 笔 PR 均已合入 origin/master 后清理本地 gone 分支
git branch -D \
  task/ci/publish-tuffex-core \
  task/ci/tuffex-react-wc-publish \
  task/feat/home-working-trace-and-fixes \
  task/feat/tuffex-neon-text \
  task/feat/tuffex-pro-react-wc \
  task/fix/cross-spawn-710 \
  task/fix/runtime-startup-and-index-loop
```

#### C. Wave 2A 已合入本地 swarm 分支与 Wave 2B 收口清理项

- **Wave 2A 本地分支（5 条，已全部整合至 `task/feat/wave2-convergence` `8a7f89389`，原 worktree 已销毁）**：`swarm/nexus-i18n`、`swarm/memory-p2`、`swarm/a2a-wire`、`swarm/launcher-import`、`swarm/integrator-w2a`。
- **Wave 2B 临时基底/工作分支（待 Wave 2B 全部验收并整合后清理）**：`swarm-indexing-r9-w2b-c1f1de54`、`swarm-release-gate-w2b-178316ca`、`swarm-secret-vault-w2b-cb0d8646` 以及 `swarm/indexing-r9-w2b`、`swarm/release-gate-w2b`、`swarm/secret-vault-w2b`。

```bash
# [需用户授权] Wave 2A 整合分支确认无误后可清理已收口的 5 条本地 swarm 分支
git branch -D \
  swarm/nexus-i18n \
  swarm/memory-p2 \
  swarm/a2a-wire \
  swarm/launcher-import \
  swarm/integrator-w2a
```

#### D. 仍活跃或含未合入提交的工作树与分支（当前必须保留，严禁顺手删除）

- `/private/tmp/tuff-npm-oidc`（分支 `task/ci/npm-trusted-publishing` @ `e8fa16ea9`，领先 `origin/master` 2 提交，仍跟踪活跃远端分支 `origin/task/ci/npm-trusted-publishing`）
- `task/ref/external-cli-orca-herdr`（`091c83b52`，领先 `origin/master` 6 提交，仍跟踪活跃远端分支 `origin/task/ref/external-cli-orca-herdr`）
- `task/feat/wave2-convergence`（Wave 2 集成目标分支，PR 合入前保留）
- 活跃中的 Wave 2B worktree（`swarm-secret-vault-w2b-cb0d8646`、`swarm-indexing-r9-w2b-c1f1de54`、`swarm-release-gate-w2b-178316ca`），待 Wave 2B 评审整合完毕后再由协调者销毁。
