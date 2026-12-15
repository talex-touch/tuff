# Tuff AI Stable TODO

> 更新时间：2026-12-15
> 范围：Roadmap R2 / AI 2.5.0 Stable。主验收矩阵以 `04-implementation/Evidence-Matrix-AI-Stable-2026-06-18.md` 为准；全局执行顺序服从 [`TODO.md`](./TODO.md)，本文件不单独抢占稳定化窗口。

## 当前口径

- Stable 只覆盖 CoreBox `text.chat`、显式 `vision.ocr -> text.chat`、provider routing 与固定失败路径。
- OmniPanel Writing Tools、Workflow、Review Queue、Skills、Automation、Assistant 继续按 Beta / Experimental evidence 追踪。
- focused tests、schema、mock provider、dry-run、CDP raw 诊断不能替代 packaged Electron 体验证据。

## Nexus 供应商配置简化（P1）

> 2026-10-10 老板定为 P1。现状来自 2026-10-08 的代码梳理和一次生产 D1 只读核对；下面的方向只是初稿，动手前先和老板对细节。

目标：后台配置收敛成三步——先添加供应商；在场景里为每个功能选供应商；供应商有模型时，再从该供应商的模型里选。

现状（历史记录：Provider Registry 后台与原 `apps/nexus/server/utils/providerSceneSeed.ts`；旧单体 `apps/nexus` 已于 `#2457` 删除，现役场景注册与路由由 `apps/nexus-api/server/utils/sceneRegistryStore.ts` 与 `providerRegistryStore.ts` 承接）：

- **添加供应商**：调用方式由 `vendor`（6 选 1，没有 Anthropic）、`metadata.adapterKey` 和 metadata 里的 `intelligenceType` 共同决定；能力要逐项手动声明，选到没有适配器支持的能力会被服务端拒绝。API Key 只能在新建时填，编辑页换不了；`authRef` 按名称生成，同名供应商的 Key 会互相覆盖。「拉取模型」会把模型列表整份替换成上游返回的全部模型。
- **场景**：后台叫「能力路由」，分两种：桌面端写死 ID 的产品场景，和按能力自动生成的 `nexus.intelligence.<能力>`。后者由种子在缺失时创建，只绑定当时已启用的系统供应商，之后新加的供应商不会自动绑进去。能力名要在供应商、场景、绑定三处写得完全一致，运行时叫 `text.chat`，表里却是 `chat.completion`。
- **选模型**：绑定的模型已经是从该供应商的模型列表里选，接近目标；但种子建场景时把当时的默认模型写死进了绑定，之后改供应商的默认模型，对这些场景不生效。
- **生产缺口**（2026-10-08 只读核对）：桌面端要用的 `corebox.selection.translate`、`corebox.fx.*` 和 `nexus.intelligence.text.translate` 场景都不存在，截图翻译场景里的翻译环节也没有绑定。

方向（初稿）：

- [x] 供应商只填名称、协议、地址、Key 和模型；模型拉取后勾选，不整份覆盖；Key 在编辑页可以更换（2026-10-18）。
- [x] 场景改成代码里固定的产品功能清单，后台只为每个场景选供应商和模型（2026-10-18）。
- [x] 能力声明和调用格式都由「协议」推导，不再手填能力名；种子不再把模型写进绑定（2026-10-18）。
- [x] 补上上面列出的生产场景缺口：种子已补齐 `corebox.selection.translate`、`corebox.fx.*` 等产品场景，并支持 degraded 状态显示（2026-10-18）。92 项单元测试通过。

## macOS 原生能力渠道化候选

目标：复用现有 Capability / Provider 路由，把通过运行时探针的 macOS 系统能力作为机器本地 provider 自动注入；不把机器可用性持久化或同步到其他设备，也不建立第二套同名能力路由。

- [ ] **原生 OCR / `vision.ocr`**：已确认（macOS `packages/tuff-native/native/src/platform/macos/vision_ocr.mm` 调用 `<Vision/Vision.h>` / `VNRequestTextRecognitionLevelAccurate`）并完成常驻 Rust 化升级（不重复注册）——`local-system-ocr`（`LocalProvider.visionOcr`）已通过 `@talex-touch/tuff-native` 封装 macOS Apple Vision（`apple-vision`，2026-12-03 起仅维护 Apple Silicon `arm64`）与 Windows WinRT（`windows-ocr`），支持 `blocks` 布局坐标、语言提示与 `AbortSignal` / 超时取消；现已升级为常驻 Rust `tuff-native-ocr` helper（`file` 直读与 ImageIO/WIC `<= 2000px` 原生缩放 + `utilityProcess` 降级，避免 `sharp` 主/子进程搬运与大图卡顿，并免除 `vision.ocr` 缓存 key 序列化）。**Windows CI 与三平台 `v2.4.15-beta.19` 发布包均已实证**：`#1517` 已关闭，`windows-2022`（`native-protocol.yml` run `45913147990`）`6/6` 通过；`2026-12-07` 对 `v2.4.15-beta.19` 三平台发布包实拆确认 Windows `tuff-native-ocr.exe`（`347,648 B`）、Linux `tuff-native-ocr`（`623,848 B`）与 macOS `arm64` `tuff_native_ocr.node` 均完整保留并可加载。**仍待补**：① 非沙盒 macOS `arm64` 桌面 `.accurate` 实图冒烟；② `apps/core-app/src/main/modules/ai/intelligence-config.ts` 已以 fail-closed `isNativeOcrAvailable()` 门控注入与放行，Linux 原生 OCR（仅 stub）与多语言评测边界仍开放。
- [x] **原生翻译 / `text.translate`**：已接入 macOS 26+ 的后台 `TranslationSession(installedSource:target:)`。`local-system-translation` 仅在实际会话就绪后注入，复用 Swift 进程与语言对会话；translation 插件优先使用本地路由。macOS 27 真机中英互译、插件宿主、测试进程禁网、缺包、取消和超时恢复已通过。语言包由系统设置安装，不自动下载；macOS 26 真机与正式安装包验收未覆盖。
- [x] **语言识别（翻译内部）**：已使用 `NLLanguageRecognizer` 自动识别源语言。简繁共用字短句按已安装的中文语言包提供识别提示；显式源语言不变。不新增独立渠道。
- [ ] **原生语音识别 / `audio.stt`**：2026-11-27 实查确认 `packages/tuff-native` 与 `apps/core-app` 当前针对 macOS `Speech.framework` / `SFSpeechRecognizer` / `SpeechAnalyzer` 为 **0 处钩子**（`native-audio` 仅负责麦克风采集/RNNoise、播放、AX 输入与 Fn/Esc HID 监听；本地 ASR 当前走 `packages/tuff-voice` 的 `whisper-cpp` 与 `sherpa-onnx`）。评估实时/批量、离线能力、语言覆盖、模型下载与权限恢复，只有真实流式延迟和稳定性达到现有语音会话要求时才进入渠道列表。
- [x] **OCR → 翻译组合**（2026-12-06，PR `#2419`）：已在 `ocr-translate-fallback.ts` 与 `intelligence-sdk.ts` 落地 `OCR -> translate` 显式降级链（`translationMode: 'ocr-text-fallback'`，严禁伪装为保留排版的 `image.translate.e2e`），支持 `languageHints -> language` 透传、基于已启用能力绑定的自动降级限定、`allowConfiguredFallback: false` 在本地不可用与失败双路径全阻断及本地通道隔离统计（7/7 单测通过；非沙盒真实图片 Apple Vision 与打包验收仍随上方 `vision.ocr` 追踪）。

接入门禁：

1. provider 仅在平台、系统版本、框架和运行时可用性探针全部通过时注入；不支持的机器不显示可选渠道。
2. 自动注入沿用 `local-system-ocr` 的 runtime-only 模式；配置同步不得产生另一台机器上的假可用状态。
3. 每项能力必须定义权限、模型/语言包未安装、用户取消、系统不支持和执行失败的稳定错误语义及云端 fallback。
4. 明确本地处理与可能触发的系统下载/提示，不因“原生”标签弱化隐私和网络行为说明。
5. 先完成真实 Mac smoke 与目标系统版本矩阵，再进入默认启用或发布验收。

## 2026-10 ~ 12 AI 运行时与 UI 增量落地

> 注：本节补录 2026-10-10 以后已合入主线的非 Stable-manifest 运行时能力，不改变上方 `R2 AI Stable` 的 `--requireCurrentVersion` 当前版本重采要求（manifest baseline 仍为 `2.4.12-beta.8`，相对当前 CoreApp 版本仍需重采，版本号以 `apps/core-app/package.json` 为准）。

- **`local-ai-cli` 与调度器路由不变量（已落地）**：`localAiCliModule`（`local_ai_cli_sessions`、`pi` / `omp` / `codex` / `claude` 可执行探测、工作区隔离与 `--version` 探测进程回收）已合入；`providers/pi-cli-provider.ts` 与 `providers/cli-config-provider.ts` 确立“调度器决定执行器”不变量——第三方 CLI 仅在其对应调度器配置（`profile:cli:{codex,claude,omp}`）下启动进程，其他调度器或未指定调度器仅复用 `~/.codex/config.toml`、`~/.claude/settings.json`、`~/.omp/agent/models.{yml,yaml,json}` 端点（分别标记为 `codex-config` / `claude-config` / `omp-config`）。
- **`models.dev` 定价目录与 `usage-ledger` 全局账本（已落地）**：`pricing/models-dev-catalog.ts`、`pricing/model-pricing.ts` 与 `usage-ledger/`（含全局 backfill、配额拒绝与限额校验）已接入主进程。
- **OpenAI Responses API 与 `pi-agent-core@0.85.1`（已落地）**：`ai-import-config-parser.ts` 与 `langchain-openai-compatible-provider.ts` 支持 `openai-responses`（`transport: 'responses'`）；内置智能体运行宿主使用 `@earendil-works/pi-agent-core@0.85.1`（`PiAgentRuntimeHost`），并接入 `tool-gateway` / `mcp-host` 与 `0056_ai_orchestrator_run_messages.sql` 运行日志持久化。
- **`omp` ACP 底座与 orchestrator 接线（2026-11-23 已接线，PR `#2254`，`282ae52cc`）**：`OmpAcpClient`（`packages/tuff-intelligence/src/omp/omp-acp-client.ts`）与 `OmpAgentRuntimeHost`（`apps/core-app/src/main/modules/ai/omp/omp-agent-runtime-host.ts`）已正式接入 `ai-cli-orchestrator.ts`，严格守住 `AGENTS.md`“调度器决定执行器”不变量——仅 `profile:cli:omp` 路由至 `OmpAgentRuntimeHost`，内置 Tuff 调度、未指定调度及 `profile:cli:{codex,claude}` 均保持不变；同步打通 MCP Host 环回桥接、fail-closed `session/request_permission` 工具确认门禁、有界 SIGTERM→SIGKILL 进程回收、重启安全恢复（运行中标记 `interrupted`、排队任务续跑）与实时 text/reasoning 增量流式透出。`packages/tuff-intelligence` 11 files / 46 tests 与 `apps/core-app` AI/MCP/conversation 153 files / 1,871 tests 通过（单测与集成验证；真实本机 `omp` 二进制与打包 Electron 端到端实测另行单独验收；详情见 [`omp-runtime-and-tern-gui-integration-analysis-2026-11-01.md`](../engineering/reports/omp-runtime-and-tern-gui-integration-analysis-2026-11-01.md)）。
- **Home AI UI 与 `intelligence-uikit` 演进进展（2026-11-23 同步）**：**第一阶段**（PR `#2226` / `#2227`）已完成 `@talex-touch/tuffex` 与 `@talex-touch/intelligence-uikit` 对齐升级；**第二阶段已全部完成**（PR `#2261` `b4cc1d762` + PR `#2264` `7d3df3c1f`）——在完整保留 `TuffAIComposer.vue`（397 行 + `composer/*`）与 `HomeMessageRow.vue` 生产体验的前提下，完成 `HomeRunDock`（替代重复 `HomeContextMeter`/`HomeRunStatus`）与 `HomeMessageRail.vue`（`279 -> 62` 行）向 `@talex-touch/intelligence-uikit` 收敛，将 `HomePage.vue` 从 `1,943 -> 1,162 -> 781` 行（达成 `<= 800` 目标），并修复 `HomePage.submit-race.test.ts` 偶发抖动（`4,317ms -> 181ms`）。上述收敛已通过单测与类型检查，实机打包 Electron 交互验收另行追踪，继续坚持不降级迁向占位壳原则。
- **统一 ACP 多 CLI 持久宿主、Herdr Space 与 Pi 轮中 steering（2026-11-23 ~ 11-26 已入 `origin/master`）**：泛化 ACP & 多 CLI 持久运行宿主与可选 Git worktree 隔离（PR `#2282` `e65408ab4`、PR `#2289` `0ba9e1559`），集成 `herdr-core` 运行平面、ToolGateway herdr 工具与 Herdr Space 主舞台/项目标签组/停靠右侧栏（PR `#2290`/`#2294`/`#2295`/`#2308`/`#2314`/`#2317`），落地 Pi 轮中 steering 与默认开启的会话/编排/CLI 启动自动恢复（PR `#2288` `4d4338f6b`、PR `#2292` `dd175ae68`），继续严守 `AGENTS.md` 调度器决定执行器不变量；不替代 R2 Stable `--requireCurrentVersion` 打包重采。
- **Packaged `omp` 与 Tern Daemon Phase 4 实查现状（2026-11-27）**：`OmpAgentRuntimeHost` 仅从宿主 `PATH` 解析 `omp` 二进制（`electron-builder.yml` 未随应用内置打包 `omp`，打包 Electron 端到端实测仍开放）；Tern Daemon Phase 4（`daemon.sock` / `tern ctl` / `carly`）当前仓库 **0 行代码**。
- **`#1880` 语音转写历史与词库进展（2026-11-27，Option A 已随 PR `#2339` 合入，实机/打包验收仍开放）**：
  - **已入 `origin/master`（PR `#2339` `9cde7c34c`，`Refs #1880`）**：在既有 SQLite `voice_recognition_records`、HUD `retryLastFailure`、Composer `VoiceKeptRecordings` 与 `voiceInput.customWords` 基础上，落地 Option A（本地保留音频重转写）——失败/取消/空会话落盘显式来源（`dictate` vs `ask`）与规范目录内 WAV 路径；新增 host-only `retryRecord` / `deleteRecognitionRecord` / `updateRecognitionRecordText` 与并发重试去重；新增可配置 `voiceInput.historyRetention`（`7d` / `30d` / `off`，默认 `30d`）与启动后/每 6 小时自动清理，并对齐隐私文案与敏感数据清册；新增按日分组、`All`/`Dictate`/`Ask` 来源筛选与自定义词库 CRUD 及编辑自动学习。
  - **仍开放**：`v2.4.15-beta.16+` 打包实机语音录制/历史重试/TTL 清理验收、百炼 DashScope 异步 `vocabulary_id` 同步后续支持（当前已透传 `providerOptions` 并文档化其异步约束），以及 Nexus `speechCatalogStore.ts` 为 Windows / Linux 补齐 `sherpa-onnx` 自动下发条目（当前仅发布 `darwin-arm64`；`darwin-x64` 已于 2026-12-03 随 macOS Intel 退役移除范围）。
- **2026-11-29 ~ 12-03 Wave 2 智能体能力落地与 Stable 门禁核对（PR `#2374` / `#2377` / `#2389` / `#2400`）**：
  - **已入 `origin/master` & Wave 0/1 加固**：有界 Working 轨迹面板（`#2374`）、A2A Host（`#2377`/`#2389`）、Secret Vault Broker Phase 1（`0059_secret_vault`，`#2389`）、`LocalKnowledgeEngine` 本地嵌入混合检索（`#2377`）、ContextHygiene Memory P2 作用域隔离（`0058`，`#2389`）及 `intelligence-uikit` UX 工作流同步（`#2400`）已入主线；Wave 0/1 已落地 `A2AClient` 同源/SSRF/流读边界、Tool Gateway 凭据路径拒绝与 `pi-cli-provider` / `chatLangChain` 契约加固。
  - **R2 Stable 严格门禁现状（2026-12-07 `v2.4.15-beta.19` 复核，2026-12-15 决策同步，仍 FAIL）**：`COREAPP_VISIBLE_EXPERIENCE_SURFACES` 已收口为 **11 个现役 surface**（2 个已退役 Assistant surface 已从校验器移除，仅保留在 2026-06-18 历史 manifest 中）；`visible:experience:verify --requireCurrentVersion`（见下方完整严格命令）在干净检出下存在 **5 项失败**——`baselineVersion=2.4.12-beta.8` vs 当前 `apps/core-app/package.json`（已推进至 `2.4.17-beta.2`）、`0905547c2` 删除的 `startup-packaged-{hot,cold}-runs-2026-06-21` 两份单次运行报告缺失，以及 manifest 引用的 2 份未入库本地 OCR 产物 `raw/packaged-ai-ask-ocr-forced-feature-updated-plugin-after-wait{-probe.json,.png}` 缺失（仅在留有未跟踪 `raw/` 的本机工作区表现 3 项失败）。`2026-12-07` 已在官方签名 `/Applications/Tuff.app`（`2.4.15-beta.19`）实跑通过 `app-index-workbench`（4/4）、`browser-login-recovery`（`browser-open-failure` `ok=true`）与 `workflow-use-model-review-queue`（4/4）。**`2026-12-15` 用户决策已明确**：`#337` AI visible-experience strict gate **继续跟踪滚动 beta（保持 `--requireCurrentVersion` 校验，不退回只绑定旧稳定版）**，待配齐本地 Ollama 环境后按最新滚动 beta（当前 `2.4.17-beta.2`）整批重采闭环（含 `corebox-ai-ask` `AI-STABLE-01/02/08`、`omnipanel-writing-tools` 与 Nexus `provider-registry-observability`）。
- **2026-12-15 Browser Workspace 2.5.2 决策同步**：此前暂缓的 Browser Workspace Phase 3（`adblock-rust`、智能暗色模式）已按用户决策**恢复推进**（同步记录于 [`TODO.md`](./TODO.md)）；本条不改变 R2 AI Stable 与全局执行顺序。
- **2026-12-06 PR `#2419`（macOS 原生窗口 / MCP 可观测 / ContextHygiene P3 / AI Wave B）**：
  - **MCP 断连端到端 UI 呈现实闭环（`#971`）**：`ToolRegistry`（读取 `result.error.detail` 保留 `MCP_*` 错误码）-> `PiAgentRuntimeHost`/worker/protocol -> `HomeMessageRow.vue`（`mcp-tool-failure.ts`）、`HomePreviewActivity.vue` 与中英文 i18n，端到端向用户暴露断连原因与可操作修复动作。
  - **ContextHygiene P2/P3 记忆治理与 `#970` 重试观测**：落地 P2/P3 TTL 与使用频率衰减、显式 `supersedes` 与 `conflictKey` 持久化（不含 `topic:*` 误替换、排除 URL 误提取、拒绝已 tombstone ID 覆盖活记忆及 `shouldSupersede: false` 保留显式取代），并在 `tuff-intelligence-runtime.ts` 补齐 `#970` 工具重试日志可观测性；同步补齐 `intelligence-wave-b.regression.test.ts`（SSE 断线、鉴权与渠道矩阵集成回归，严守“调度器决定执行器”不变量）。
  - **macOS AX 单窗聚焦 & 规范权限阻断原因**：`plugin-window-manager-capabilities.ts` 实现基于稳定原生窗口 ID（`:id:`）的逐窗枚举与 `AXRaise` 聚焦（完全移除不安全的 `:ax:` 位次替补并在无稳定身份时 fail-closed），同时将 `System Events` Apple Event 拒绝纳入 `permission-required`（注册于 `@talex-touch/utils` `PLUGIN_BLOCKED_REASONS.PERMISSION_REQUIRED`）并接入 `touch-window-manager` 授权引导态；真实 macOS 物理窗口实测仍待人工窗口复核。
- **2026-12-15 Tuffer Session Orchestration v1（已确认架构 · Phase 0–3 实施中，不改变 CoreBox AI Ask Stable 路径与上方 R2 门禁）**：
  - PRD：[`tuffer-session-orchestration-prd.md`](./03-features/tuffer-session-orchestration-prd.md) ｜ 实施计划：[`tuffer-session-orchestration-plan.md`](./04-implementation/tuffer-session-orchestration-plan.md) ｜ 主进程工程契约：[`session-orchestration-contracts.md`](../engineering/specs/main-process/session-orchestration-contracts.md)。
  - 已确认三项架构口径：① 主 Tuffer（Lead）默认内置 `PiAgentRuntimeHost`，支持设置内可选外部 CLI 覆盖；② 编排控制面表（`0060` 迁移）与 Artifact 存储强制 Local-Only（不入云同步）；③ 受 `betaFeatures.sessionOrchestration`（默认 `false`）门控，按 Phase 0–3 并行推进并在收口前执行 `workmac` 实机测试验证。

## 已完成

- `AI-STABLE-01/02/03/04/05/06/07/08` 已绑定独立 packaged probe JSON + PNG artifact。
- CoreBox AI Ask packaged surface 已标记 `passed`。
- `corebox-search-states` packaged surface 已标记 `passed`：R2D 覆盖 idle、searching/warm-up、no-result retry/File Index settings 可接受截图；R2I 覆盖真实 result source/status/reason pills。
- `app-index-workbench` packaged surface 已标记 `passed`：Settings -> File Index -> App Index Manager 覆盖 summary counts、6 类 source filters、found/unchecked/disabled/attention diagnostic filters 与 filtered-empty state。
- `browser-login-recovery` packaged surface 已标记 `passed`：覆盖 browser-open failure waiting session、manual login URL copy、short code copy、timeout retry 文案与 network failure copy JSON。
- `omnipanel-writing-tools` packaged surface 已标记 `passed`：覆盖 selected-text context / recovery hint、writing actions、AI result preview、Retry / Copy / Replace Clipboard 与 replace confirmation。
- `provider-migration-evidence` surface 已标记 `passed`：覆盖 Nexus local-only dry-run migration summary、readiness/blockers/counts、secret redaction 与 dry-run 不声明 registry-primary readiness 边界。
- `assistant-floating-ball-entry` surface 已标记 `passed`：packaged evidence 覆盖 Settings 中 Assistant enabled + voice wake disabled、悬浮球可见且不抢焦点、拖动位置重启后持久化、点击打开 Voice Panel。2026-10-08 浮球已移除，该 surface 随之退役。
- `assistant-screenshot-translate` surface 已标记 `passed`：packaged evidence 覆盖 Settings 开关、剪贴板图片翻译入口、翻译结果窗口、空剪贴板与 provider fallback。2026-10-08 Assistant 截图/翻译入口与处理函数已移除，该 surface 随之退役。
- `workflow-use-model-review-queue` surface 已标记 `passed`：packaged evidence 覆盖 Review Queue pending/failed 队列态、Use Model 输出、成本/trace 信号与失败恢复。
- `provider-registry-observability` surface 已标记 `passed`：packaged evidence 覆盖 provider health、scene latest run/recent failure、状态 filter 与 next-action hint。
- 2026-07-13 默认 Nexus provider 的 CoreBox stream 已从 buffered compatibility 升级为已认证 `/api/v1/intelligence/stream` token SSE：CoreApp 解析 split UTF-8 SSE，逐 delta 保留实际 `traceId/provider/model/latency`，terminal usage 只发一次；Nexus 继续执行 provider quota/request audit、credits billing 与 usage ledger。provider retry/fallback 只允许发生在首个可见 delta 前，输出后失败直接 fail-closed，避免重复回放；guest 仍在网络前返回 `NEXUS_AUTH_REQUIRED`。当前只有 focused contract，不替代登录态 packaged success recapture。
- 2026-07-13 CoreApp Intelligence quota guard 已移除存储异常时的 fail-open：`checkQuota()` 失败统一抛出 `QUOTA_CHECK_UNAVAILABLE`，带稳定 reason/recovery；caller-scoped `invoke()` / `stream()` 在 provider 执行前阻断。CoreBox / OmniPanel recovery classifier 优先识别该基础设施故障，展示“配额校验暂不可用 + 检查存储/配置”，不再误导用户检查 credits/team quota；普通 `quota_exceeded` 仍保持原恢复语义。focused contract 已覆盖 direct check、invoke、stream、normalizer 与 renderer recovery。
- 2026-07-13 Assistant image translation 已补 shared `IntelligenceErrorCode` 端到端合同：scene、clipboard、screenshot degraded reason、OCR/text fallback 均保留 typed `code/reason/recovery`，VoicePanel 按本地化 recovery 展示登录/quota/provider 等语义；`INVALID_REQUEST` / `UNKNOWN` 保持可见但不误导用户打开 Intelligence settings。opaque stage error 继续使用兼容错误码。
- Official `touch-intelligence@1.2.0` 与 CoreBox signal metadata 已切换 canonical AI failure codes：移除 plugin `AUTH_REQUIRED` / `QUOTA_EXCEEDED` 输出别名，保留 quota verification 与 quota exhausted 优先级，补齐 network/invalid/capability 映射和中英文 next-action。plugin packaged build 已验证。
- Nexus Intelligence transport 已统一 canonical `code/message/reason/recovery`：SSE error frame 覆盖 pre/post-delta；`/invoke` 将 auth/validation/quota/provider/network 等失败映射为语义 HTTP status + canonical body，并显式 opt in `captureErrorResponseData` 后从 `NetworkHttpStatusError.responseData` 恢复 typed Error。guest/tokenMode guest preflight 也在零网络请求下保留 exact auth code/reason/recovery，不再只抛 message。generic network request 默认不解析/保留远端 error body，malformed legacy body 保留原始 HTTP error；retry/cooldown 失败语义不变。
- Dashboard Agent 流式路径已按当前仓库纠偏并补 smoke：实际入口是 `/api/admin/intelligence-agent/session/stream`，首个 graph event 在后续 gate 与 graph completion 前即可从真实 `Response.body` 读取，后续 event + 唯一 done 保持顺序；historical `/api/chat/sessions/:sessionId/stream` 与 `fromSeq + follow` 均不属于当前实现，历史恢复使用 trace GET 的 `fromSeq + limit`。（2026-10-02 已退役：该入口与后台 Agent 运行时一并删除，见 CHANGES 2026-10-02。）
- Admin Intelligence 7 天 analytics 的 runtime source 漂移已修复：所有当前 writer 使用 `intelligence-agent-runtime`，但 store 仍只查询 legacy `intelligence-lab-runtime`，导致当前 Agent runs 从 Dashboard 消失；`listRuntimeAudits()` 现同时读取 current + legacy source，保留历史数据。`AIAPP_STRICT_MODE_UNAVAILABLE` 在当前仓库无 producer，后续 observability 应基于 canonical `errorCode`，不再围绕失效 label 建告警。（2026-10-02 已退役：分析页 AI 面板、该接口与 `listRuntimeAudits()` 一并删除，见 CHANGES 2026-10-02。）
- `/api/admin/analytics/intelligence?days=N` 现从 current/legacy runtime audits 的 explicit `metadata.errorCode` 或结构化 `metadata.error` 派生 canonical `errorCodeDistribution`，仅统计 failed runs，按 count/code 稳定排序，并在 recent failed run 附 code；成功记录中的 stale error metadata 不计入，response 不暴露 raw message/stack。告警 threshold 与 Dashboard 分布可视化仍保持开放。（2026-10-02 已退役：分析页 AI 面板、该接口与 `listRuntimeAudits()` 一并删除，上述告警 threshold 与分布可视化随之关闭，见 CHANGES 2026-10-02。）
- Nexus buffered/stream provider attempt 失败 audit 已显式写入 canonical `metadata.errorCode`，复用 HTTP/SSE 同一 normalizer；generic provider failure 为 `UNKNOWN`，provider request quota 为 `QUOTA_EXHAUSTED`，retry/fallback 与原始 errorMessage 行为不变。成功调用的 usage ledger 与 failed attempt audit 职责在 PRD 中已明确区分，不再笼统声称失败一定进入 usage ledger。
- Agent graph 与 legacy runtime model failure 已统一通过 Nexus canonical normalizer 输出 `code/message/reason/recovery`，并在 failed audit metadata 显式记录 `errorCode`；新 SSE frame、持久化 runtime trace 与 audit 不再复制 Error stack/cause/name/任意 enumerable secret。outer Admin Agent stream rejection与 historical trace GET 的 legacy root/nested error 都在 response boundary 清洗；历史存储保持只读、不做写回。（2026-10-02 已退役：Agent graph 运行时、Admin Agent stream 与 trace GET 一并删除，见 CHANGES 2026-10-02。）
- Plugin Intelligence quota/usage control plane 已收紧为 host-owned：facade 隐藏 `get/set/delete/getAll/checkQuota` 与 `getCurrentUsage`，raw typed event 在 storage/validation 前返回 `INTELLIGENCE_HOST_ONLY_CAPABILITY`；普通 plugin `invoke/stream` 的 caller 强制绑定为 `plugin:<transport plugin id>`，不能靠缺失/伪造 metadata caller 绕过或跨插件计费。宿主 domain SDK 与内部 invoke-time quota check 保持不变。
- Plugin autonomous Intelligence execution 已从 `intelligence.basic` 分离：generic `agent.run` / `workflow.execute` invoke/stream、`autoRunGraph` session 与 direct workflow run 在 runtime/provider/tool 前统一 fail-closed 检查 `intelligence.agents`；普通 chat、inert session 与 host path 保持。permission runtime unavailable/denied 使用稳定 `INTELLIGENCE_AGENTS_PERMISSION_UNAVAILABLE` / `INTELLIGENCE_AGENTS_PERMISSION_DENIED`。
- Plugin Intelligence provider/admin surface 已收紧：facade 与 raw typed handlers 都阻断 provider test、capability smoke、model fetch、cross-caller audit/usage stats 和 local environment scan，避免 network/cost bypass 与本机路径泄露；`getCapabilityStatus` / `getProviderModelOptions` / `getCapabilityTestMeta` 仍为 plugin-safe read-only discovery，host domain SDK 不变。
- Plugin alternate provider paths 已补 caller governance：`chatLangChain` / `ttsSpeak` 与 generic invoke/stream 一样覆盖缺失或伪造 caller 为 verified `plugin:<id>`，host metadata 保持原样；TTS cache key 额外包含 caller，避免跨 caller 复用 trace/result 或把插件成本归到 system/anonymous。
- Plugin local knowledge 已补 actor namespace：四个 index/search/build typed handlers 都覆盖 payload `permissionScope` 为 verified `plugin:<id>`，explicit/implicit document 与 chunk references deterministic 按插件隔离，返回 document id 可安全用于追加 chunk；host payload identity 与显式 scope 语义不变，插件不能再用 omitted/default/other scope 搜索全部 FTS rows 或覆盖 host/其他插件 id。
- DeepAgent token usage 不再硬编码为 0：adapter 归一 OpenAI Responses root usage 与 LangChain AIMessage `usage_metadata`（含 kwargs/response metadata 常见形态且不重复计数），`agent.run`、prompt/agent step output 与 workflow 顶层 aggregate 逐层保留，stable model step usage 也纳入；仅所有 step 都无 usage 时显式为零。
- Intelligence usage period aggregation 已移除 `key.split(':')`：caller/period type/period 使用 structured buckets，`plugin:<id>` 与包含多个冒号的 id 都逐字进入 day/month rows；请求、成功/失败、tokens、cost 与 weighted latency 保持精确，修复插件日/月 quota 永远看不到已发生调用的问题。
- Plugin autonomous caller 只从受治理 high-level `agent.run` / `workflow.execute` 进入：verified `plugin:<id>` 贯穿内部 graph、workflow model/context 与 DeepAgent config/adapter/state；低层 Agent session 与 persisted workflow channel 现为 host-only，host caller/metadata 与 internal fallback 语义不变。
- Host-owned persisted/direct workflow DeepAgent provider path 保留 self-governance：当内部执行携带 canonical non-host caller 时，fresh/resumed run 的 prompt/agent step 在 config/adapter 前检查 caller quota 并写 prompt-free usage/failure audit；这不是 plugin registry API，generic outer Agent/Workflow 仍避免重复 inner quota/audit。
- Plugin ContextHygiene observability 已收紧：`contextListCheckpoints` / `contextListPackageLogs` 的 summary/reason/trace/source/item/arbitrary metadata 没有 plugin owner/namespace，因此 facade 与 raw handlers 均 host-only；`contextInvoke` / `contextStream` 与纯策略 `contextEvaluateMemory` 保持 plugin-safe。
- `video.generate` backlog 已按代码事实扩展：当前 `IntelligenceCapabilityType`、payload/result、typed SDK domains、Nexus/CoreApp provider runtime 与 UI 均无该 capability；这不是单一 provider adapter 缺口。视频生成通常是异步长任务，后续必须把 job status/progress/cancel/artifact 与 quota/audit 一起设计并完成真实 provider 成功路径后再公开 SDK，不能先交付 unsupported wrapper。
- Default Nexus TTS 假阳性已移除：shared/provider defaults 曾同时把 `audio.tts` 声明为 `tuff-nexus-default` capability 并设为首选 binding，但 Nexus server 的显式合同会在 provider 调用前以 unsupported fail-closed。fresh defaults 与 persisted config migration 现都移除 Nexus TTS capability/binding，保留 OpenAI/SiliconFlow 的真实 `/audio/speech` runtime；避免 UI 显示 available 后稳定失败。
- 已覆盖：
  - text.chat success
  - OCR handoff success
  - logged-out fail-closed
  - provider unavailable
  - quota exhausted
  - model / capability unsupported
  - copy failure remains visible
  - Local/Ollama routing
- packaged startup hot/cold benchmark 已 passed。
- startup first-screen evidence 已 passed。
- historical artifact gate 仍为 `gate.passed=true`、13/13 required surfaces `passed`，且 72 个唯一 artifact 均存在/非空；但 manifest `baselineVersion=2.4.12-beta.8`，当前 CoreApp 版本以 `apps/core-app/package.json` 为准。2026-07-13 新增 `--requireCurrentVersion` 后当前版本门禁明确失败，必须 recapture/update baseline 后才能重新称为“当前 strict gate passed”。

## 状态明细

| 主题                              | 状态                   | 缺口                                                                                                                                                                                                                               |
| --------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `corebox-search-states`           | closed                 | 2026-06-22 R2D/R2I packaged evidence 已覆盖 idle、searching/warm-up、no-result retry/File Index settings 与 result source/status/reason pills；普通 `core-box` 从 `720x56` resize 到 `720x242`。                                   |
| `app-index-workbench`             | closed                 | 2026-06-24 packaged Settings UI evidence 已覆盖 summary counts、UWP/Store、Steam、shortcut、protocol、AppRef、path filters，found/unchecked/disabled/attention states 与 filtered-empty distinction；diagnostic JSON gate 已通过。 |
| `browser-login-recovery`          | closed                 | 2026-06-24 packaged evidence 已覆盖 browser-open failure waiting session、manual login URL copy、short code copy、timeout retry 文案与 network failure copy JSON。                                                                 |
| `omnipanel-writing-tools`         | closed                 | 2026-06-24 packaged evidence 已覆盖 selected-text context / recovery hint、5 个 writing actions、AI result preview metadata、Retry / Copy / Replace Clipboard 与 replace confirmation。                                            |
| `provider-migration-evidence`     | closed                 | 2026-06-24 Nexus local-only dry-run evidence 已覆盖 migration summary、planning readiness、blocker/counts、secret redaction 与 dry-run 不声明 registry-primary readiness；不代表生产 registry-primary ready。                      |
| `assistant-floating-ball-entry`   | retired                | 2026-10-08 浮球移除后退役。2026-06-24 packaged probe 已覆盖 Assistant enabled + voice wake disabled、悬浮球可见且不抢焦点、拖动位置重启后持久化、点击打开 Voice Panel。                                                                                       |
| `assistant-screenshot-translate`  | retired                | 2026-10-08 截图/翻译入口与处理函数移除后退役。2026-06-24 packaged evidence 已覆盖 Settings、clipboard image translate start/result、empty clipboard 与 provider fallback。                                                                        |
| `workflow-use-model-review-queue` | closed                 | 2026-06-24 packaged evidence 已覆盖 pending / failed queue、Use Model output、runtime cost/trace 与恢复文案。                                                                                                                      |
| `provider-registry-observability` | closed                 | 2026-06-24 packaged evidence 已覆盖 provider health、scene latest run/recent failure、状态 filter 与 next-action hint。                                                                                                            |
| Broader visible surfaces          | historical closed      | 2026-06-24 manifest 的 13/13 surfaces passed；不代表 `apps/core-app/package.json` 版本已复采。 |
| Global visible gate               | current recapture open | artifact/schema/tag/file gate 历史通过；`--requireCurrentVersion` 以 manifest baseline 与 `apps/core-app/package.json` 不一致时 fail-closed。 |
| AI Beta surfaces                  | open                   | Workflow Use Model、Review Queue、Assistant、Agent 工具执行等不反向阻塞 CoreBox Stable。                                                                                                                                           |

## Strict gate 闭环分组

| Surface                           | Artifact count | 摘要                                                                                         |
| --------------------------------- | -------------: | -------------------------------------------------------------------------------------------- |
| `assistant-screenshot-translate`  |              6 | packaged Assistant image translate probe + Settings/start/result/empty/fallback PNG 已绑定；2026-10-08 退役。 |
| `workflow-use-model-review-queue` |              3 | Review Queue probe + pending/failed PNG 已绑定。                                             |
| `provider-registry-observability` |              3 | Provider registry probe + health/scene run PNG 已绑定。                                      |

## R2 artifact inventory

- Manifest artifact 总引用 72 次，去重后 72 个唯一文件，覆盖 13 个 passed surfaces：startup hot/cold、startup first-screen、CoreBox search states、app-index workbench、browser login recovery、CoreBox AI Ask、OmniPanel writing tools、provider migration evidence、Assistant floating ball entry、Assistant screenshot translate、Workflow review queue 与 Provider registry observability。
- `--requireExistingArtifacts --requireNonEmptyArtifacts` 已确认全部 manifest 引用存在且非空；JSON artifact 均可解析。
- `evidenceTagArtifacts` 没有 unknown artifact 引用；AI-STABLE tag artifact 均同时落在 `artifactPaths`。
- PNG / JSON 对应关系基本为同名 `*-dom.json` 或 `*-probe.json`；`packaged-corebox-hotkey-page-04.png` 由 `packaged-corebox-hotkey-capture.json` 的 `captures[].screenshotPath` 关联。

## 下一步

1. （2026-10-08 取消，以下为历史记录：Voice Panel 已没有截图/翻译入口，Assistant 截图/翻译处理函数与事件已删除）Assistant screenshot translate 进入灰度产品化：保留 Voice Panel 双入口；面板打开自动聚焦、Enter 发送、Shift+Enter/IME 保持编辑、in-flight 去重与 Escape 关闭，麦克风拒绝后的系统设置深链 + 显式语音重试、录屏 permission recovery、cursor/display/region 模式、image route metadata、OCR 文本降级、pin window host copy/close/work-area/zoom/opacity，以及 provider/login/quota/OCR/文本翻译失败后直达 Intelligence Channels 的一键恢复均已落 code path，后续补 current-version recapture 和多显示器/HiDPI 采证。
   - Assistant screenshot OCR/text fallback 已补统一 caller `core.assistant.screenshot-translate`，两阶段调用均进入 Intelligence quota governance；focused contract 保留 degraded result metadata，并验证 OCR 与 text.translate 不再遗漏 caller。
2. OmniPanel / Assistant 性能优化：VoicePanel 首开竞态、悬浮球位置/显示器生命周期已闭合 focused contract；共享 `AppEntrance` 已将 FloatingBall、VoicePanel、ScreenshotRegionSelector 改为按 window mode 动态加载，production renderer build 分别生成约 8.36 / 44.16 / 6.03 kB 的独立 JS chunks。下一步继续聚焦其余窗口生命周期、非 Assistant packaged asset 排除、首屏不阻塞与 current-version 启动/多显示器/HiDPI/hot-plug 真实采证；本轮不声明已测得启动耗时改善。2026-10-08 浮球已移除，FloatingBall 分块随之消失。
3. 桌面烟花 MVP：feature flag 默认关闭，轻量 overlay/canvas，限制粒子数、帧率、自动退出与无障碍降级。
4. （2026-10-08 取消，以下为历史记录：Voice Panel 截图入口已撤下，Assistant 截图事件与处理函数已删除，截图能力以截图会话为准）截图功能逐步引入：已落地 Voice Panel `capture + preview + copy/save/translate`、cursor/display/region 来源、无副作用区域取消、permission denied / unsupported / unavailable 区分，以及翻译 provider 失败后前往 AI 渠道设置的 typed 恢复动作；下一步补多显示器/HiDPI 与 current-version packaged 采证。
5. AI Command 产品化：`promptTemplate` / `promptVariables` typed options、legacy metadata 兼容、provider fallback 保真、中英文 Plugin Workflow，以及 CoreBox `rewrite/改写`、`summarize/summary/总结/摘要`、`explain/解释` 三组 text-only stateless 内置命令已落。`touch-intelligence@1.2.0` 进一步新增 bounded `ai-commands.json` registry、动态 text/html command feature、按 id 原子 reload/reconcile，以及可视化 create/update/delete/import/export/open/reload editor；editor 已新增与 host simple Mustache 语义一致的 live System Prompt 预览，明确 nested key、缺失变量空文本与 invalid JSON 状态，并提供语法修正、专业语气、友好语气、代码审查四个 host-owned starter preset；命令输入按“显式后缀 > CoreBox 附带 text/html 剪贴板文本”解析，默认 AI Ask 不会隐式替换输入。2026-07-13 `2.4.13-beta.4` partial packaged capture 已覆盖 editor ready/save、missing registry 初始化、VM-safe 变量校验与 dynamic exact/suffix CoreBox result。下一步是 provider-backed current-version command invocation 与 share-link / one-click install preset 分发；全局 13-surface current-version gate 仍开放，不重复扩散 raw prompt IPC。
6. 保留 R2D idle、searching/warm-up、no-result 与 R2I result pills 作为最终 CoreBox Search evidence，避免旧 r2/r2b/r2c 或 `corebox-search-result-reasons.png` 被误用。
7. 后续每次产品化变更仍同步 `docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/`、Evidence Matrix、TODO 与 CHANGES；不使用旧 raw blocker artifact 冒充最终 evidence。

## R2 visible gate 执行梯队

| 梯队 | Surface                           | 目标时间 | 必须证明                                                                                                                                                          | 关账条件                                                                          |
| ---- | --------------------------------- | -------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| done | `browser-login-recovery`          |   closed | Browser-open failure 不丢 device authorization session；manual login URL copy、short code copy、timeout/network failure 文案可见                                  | 2026-06-24 packaged evidence 已绑定；strict verifier 不再列该 surface。           |
| done | `app-index-workbench`             |   closed | Summary counts、UWP/Store/Steam/shortcut/protocol/AppRef/path source filters、attention/found/unchecked/disabled filters、no entries vs filtered-out empty states | 2026-06-24 packaged evidence 已绑定；strict verifier 不再列该 surface。           |
| done | `omnipanel-writing-tools`         |   closed | Selected-text context / recovery hint、writing actions、AI result preview、copy / replace / retry / confirmation states                                           | 2026-06-24 packaged evidence 已绑定；strict verifier 不再列该 surface。           |
| done | `provider-migration-evidence`     |   closed | Dry-run migration summary、readiness/blockers/migrated/skipped/failed counts、secret redaction、dry-run 不声明 registry-primary readiness                         | 2026-06-24 local-only dry-run evidence 已绑定；strict verifier 不再列该 surface。 |
| done | `assistant-floating-ball-entry`   |  retired | Settings enabled + voice wake disabled、浮窗不抢焦点、拖动位置持久化、点击打开 Voice Panel                                                                        | 2026-06-24 packaged evidence 已绑定；2026-10-08 浮球移除，surface 退出登记表。           |
| done | `assistant-screenshot-translate`  |  retired | Clipboard image translate、result window、empty clipboard 与 provider fallback                                                                                    | 2026-06-24 packaged evidence 已绑定；2026-10-08 功能移除，surface 退出登记表。                        |
| done | `workflow-use-model-review-queue` |   closed | Use Model output 入 Review Queue、pending/failed queue、cost/trace signals、failed recovery                                                                       | 2026-06-24 packaged evidence 已绑定。                                             |
| done | `provider-registry-observability` |   closed | Provider health、latest usage、scene latest run、recent failure、filters、next-action hints                                                                       | 2026-06-24 packaged evidence 已绑定；不暴露 provider secret。                     |

每个 R2 follow-up 批次结束必须同步：

- `docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/README.md`
- `docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/coreapp-visible-experience-manifest.json`
- `docs/plan-prd/TODO-AI.md`
- `docs/plan-prd/01-project/CHANGES.md`
- 如 strict gate failure count 或总状态变化，再同步 `docs/plan-prd/TODO.md`

## 验证命令

```bash
corepack pnpm -C "apps/core-app" exec vitest run "scripts/coreapp-packaged-ai-ask-probe.test.ts" "src/main/modules/platform/coreapp-visible-experience-evidence.test.ts"
corepack pnpm -C "apps/core-app" exec vitest run "src/renderer/src/modules/box/adapter/hooks/clipboard-query-inputs.test.ts" "src/renderer/src/modules/box/adapter/hooks/useSearch.core.test.ts" "src/renderer/src/views/box/search-state.test.ts" "src/renderer/src/modules/box/adapter/hooks/useResize.test.ts"
corepack pnpm -C "apps/core-app" run typecheck
corepack pnpm -C "apps/core-app" run build:unpack
corepack pnpm -C "packages/test" exec vitest run "src/plugins/intelligence.test.ts"
corepack pnpm -C "plugins/touch-intelligence" run build
corepack pnpm -C "apps/core-app" run visible:experience:verify -- --input "../../docs/engineering/reports/coreapp-visible-ai-stable-2026-06-18/coreapp-visible-experience-manifest.json" --requireAllPassed --requireArtifactPaths --requireVisualArtifacts --requireCheckedEvidence --requireEvidenceTags --requireExistingArtifacts --requireNonEmptyArtifacts --requireCurrentVersion
git diff --check
```
