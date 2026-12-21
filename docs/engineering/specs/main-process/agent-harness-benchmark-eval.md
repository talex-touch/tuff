# Agent Harness Benchmark & Eval Specification (4-Layer Architecture)

> Status: Active（主进程 / Agent Harness 工程契约）
> 关联契约：[pi-provider-contracts.md](./pi-provider-contracts.md)、[agent-tool-gateway-contracts.md](./agent-tool-gateway-contracts.md)、[session-orchestration-contracts.md](./session-orchestration-contracts.md)、[background-task-timeout-contracts.md](./background-task-timeout-contracts.md)

## 1. Scope / Trigger

以下任意修改必须遵循本契约并运行对应层级的验证：

- 修改 `apps/core-app/src/main/modules/ai/`、`apps/core-app/src/main/modules/conversation/`、`apps/core-app/src/main/modules/session-orchestration/` 或 `apps/core-app/src/main/modules/mcp-host/` 中的 Agent 执行循环、流式事件聚合、持久化批量写入、CLI 进程池/恢复、上下文压缩、便携切换或 Orchestrator MCP 工具契约。
- 修改 `apps/core-app/src/main/modules/ai/turn-waterfall-trace.ts` 或 `apps/core-app/scripts/agent-turn-trace-report.mjs`（Layer 1）。
- 修改 `apps/core-app/scripts/agent-*-benchmark.ts` 或 `agent-bench-shared.ts`（Layer 2）。
- 修改 `evals/` 下的模型行为评测套件或任意被其引用的工具 Schema / 系统提示词 / 错误投影契约（Layer 3）。
- 修改 `benchmarks/agent-harness/` 下的控制变量评测沙箱、任务集、适配器或 Pareto/Harbor 报告器（Layer 4）。

## 2. 4-Layer Architecture Topology

四层体系自底向上解耦「宿主工程瓶颈」「零成本确定性性能」「模型侧工具与上下文行为」「跨 Harness 控制变量 Pareto 对比」，避免把宿主缺陷、提示词退化与模型能力混为一谈：

```text
Layer 4: Controlled-Variable Harness Benchmark (benchmarks/agent-harness/)
  Same model × {tuff-pi, claude, codex, pi, omp, mocks} → Isolated Temp Git Sandbox
  → Hidden State-Based Verifier → pass@1 / pass^k / Cost per Pass / Harness Tax / Pareto HTML + Harbor
                                       ▲
Layer 3: Model-Facing Evals (evals/)
  Real Tuff contracts (Orchestrator MCP, Gateway Tools, Error Projection, Handoff, Hygiene)
  → 5 Suites (35 cases) × Deterministic Code Graders (+ optional LLM Judge) → pass@k / pass^k
                                       ▲
Layer 2: Zero-Token Deterministic Perf & Concurrency Benchmarks (apps/core-app/scripts/agent-*-benchmark.ts)
  Streaming Burst Coalescer · Wire/Hydration DB Scale · Idle-CPU Soak · PlanResume & TaskDAG CAS
                                       ▲
Layer 1: Turn Waterfall Span Telemetry (turn-waterfall-trace.ts + agent-turn-trace-report.mjs)
  In-process zero-PII ring buffer (200 turns) + opt-in TUFF_TURN_TRACE_FILE NDJSON
  → P50/P95/P99 phase waterfall & bottleneck diagnosis across Pi & External CLIs
```

| Layer | 目标与核心探测对象 | LLM 费用 | 典型运行位置 |
| --- | --- | --- | --- |
| **Layer 1** Turn Waterfall Trace | 真实会话 turn 级瀑布耗时、warm pool 命中、inter-step 宿主空隙、KV 缓存命中、主线程 event-loop lag、SQLite 持久化抖动 | 0（被动观测） | 运行时内存环 + 按需 NDJSON + 单测入 CI |
| **Layer 2** Zero-Token Benchmarks | 流式高频 delta 合并/背压、大库 hydration/wire 字节数与 O(1) 扩展、空闲后台 CPU%/句柄泄漏、中断恢复与 Task DAG 并发 CAS 竞态 | 0 | 单测入 CI；`--scale quick/full` 按需或 Nightly |
| **Layer 3** Model-Facing Evals | 模型是否遵守真实 Tuff 工具 Schema、单调权限上限、错误恢复（防死循环）、`tuff_worker_ask` 治理、`A→B→A` CLI 切换记忆、长上下文规则保持 | `--mock` 为 0；实测按模型计费 | 评分器/契约单测 + `--mock` 入 CI；真实 LLM 仅按需 |
| **Layer 4** Harness Benchmark | 固定同一模型，横向对比 `tuff-pi` vs `claude`/`codex`/`pi`/`omp` 在端到端编程/调试任务上的 `pass@1`、`pass^k`、Cost/Pass、Harness Tax 与 Pareto 前沿；对接 Harbor / Terminal-Bench | `mock:*` / `oracle` 为 0；实测按模型计费 | 沙箱/12任务完整性/Pareto/Harbor 单测入 CI；真实模型横向对比按需 |

## 3. Layer 1 — Turn Waterfall Span Telemetry

### 3.1 源码与探针范围

- 核心记录器：`apps/core-app/src/main/modules/ai/turn-waterfall-trace.ts`（单测 `turn-waterfall-trace.test.ts`）
- 手术式埋点（只读状态，严禁影响执行器路由，完全遵守 `AGENTS.md` 调度器决定执行器不变式）：
  - `apps/core-app/src/main/modules/conversation/workspace-runner.ts`
  - `apps/core-app/src/main/modules/conversation/workspace-message-assembler.ts`
  - `apps/core-app/src/main/modules/ai/pi-agent-runtime-host.ts`
  - `apps/core-app/src/main/modules/ai/cli-runtime/cli-agent-runtime-host.ts`
- 离线报告 CLI：`apps/core-app/scripts/agent-turn-trace-report.mjs`（单测 `agent-turn-trace-report.test.ts`）

### 3.2 记录字段与零空闲开销约束

- 内存维护固定上限 **200 条** 已完成 turn 的环形缓冲（`getRecentTurnTraces()` 可查询），未追踪 turn 仅一次 `Map` 查找。
- 仅在设置环境变量 `TUFF_TURN_TRACE_FILE=<path.jsonl>` 时以异步、fail-soft 队列追加 NDJSON。
- 每条记录包含：`schemaVersion: 1`、`turnId`、`conversationIdHash`（SHA-256 16-hex 前缀）、`executor`、`provider`、`model`、`status`、阶段耗时（`admitMs` / `contextPrepMs` / `runtimeReadyMs` / `warmPoolHit` / `ttftMs` / `totalMs`）、按步指标（`llmRequestMs` / `llmTtftMs` / `toolExecMs` / `approvalWaitMs` / `interStepGapMs` / `promptTokens` / `completionTokens` / `cacheReadTokens` / `cacheHitRatio` / `toolCalls: [{ toolId, durationMs, approvalWaitMs, isError, errorCode, outputBytes, truncated }]`）以及宿主健康指标（`mainLoopLagMaxMs` / `coalescedFrames` / `rawDeltas` / `persistFlushCount` / `persistMaxMs`）。

### 3.3 命令与告警阈值

```bash
# 运行 Layer 1 单测与核心埋点回归测试
nice -n 10 pnpm -C apps/core-app exec vitest run \
  src/main/modules/ai/turn-waterfall-trace.test.ts \
  scripts/agent-turn-trace-report.test.ts

# 分析采集到的 NDJSON 瀑布日志并与基线对比
node apps/core-app/scripts/agent-turn-trace-report.mjs <trace.jsonl> \
  [--baseline <base.jsonl>] [--json] [--markdown] [--out <file>]
```

| 指标 | 告警阈值 | 指向的典型根因 |
| --- | --- | --- |
| `interStepGapMs` P95 | `> 80 ms` | 工具结束到下次 LLM 请求间的宿主序列化、锁竞争或 IPC 阻塞 |
| Multi-step `cacheHitRate` (`step >= 2`) | `< 0.70` | 系统提示词前缀漂移、工具 Schema 键序不稳定或动态时间戳前置 |
| `warmPoolHitRate` | `< 0.90` | CLI 进程池冷启动过多、异常提前销毁或租约冲突 |
| `toolErrorRate` | `> 0.15` | 工具参数校验歧义、路径权限边界或 MCP 后端不稳定 |
| `mainLoopLagMaxMs` | `> 50 ms` | 主线程同步 JSON/SQLite/文件阻塞 |

## 4. Layer 2 — Zero-Token Deterministic Perf & Concurrency Benchmarks

### 4.1 套件与实测模块

共享工具位于 `apps/core-app/scripts/agent-bench-shared.ts`（CLI 解析、分位数计算、`monitorEventLoopDelay` 封装、JSON/Markdown 导出与 `--compare <baseline.json>` 退化检测）：

1. **`agent-streaming-burst-benchmark.ts`**（驱动真实 `AiStreamFrameCoalescer` + `WorkspaceMessageAssembler` + `mergeMessageUpdates`/`toWireMessageUpdate` + 临时 libSQL 250ms 批量落盘）：1 / 4 / 8 并发高频流，度量 `coalesceRatio`、`throughputDeltasPerSec`、`eventLoopLagMs`（P50/P95/P99/Max）、`persistWriteMs`、`heapDeltaMiB`、`rssDeltaMiB`。
2. **`agent-wire-hydration-benchmark.ts`**（真实迁移临时 libSQL 库，默认 `--conversations 500 --messages 10000`）：度量 `listSessions` O(1) 扩展、会话历史 hydration、侧栏父子树投影、pending-first inbox keyset 分页及 JSON wire 载荷字节数。
3. **`agent-idle-cpu-benchmark.ts`**（空闲 soak 窗口，默认 `--duration-ms 5000`，完整 `--duration-ms 60000`）：在空闲回环 MCP host + 空闲 libSQL 连接 + 模拟空闲会话/定时器及可选 child worker 存活状态下，度量后台 `cpuPercent`、活跃 handles 与 RSS 漂移，并在 `finally` 中严格释放句柄与子进程。
4. **`agent-concurrency-resume-benchmark.ts`**：对 200+ 条多步中断/部分/完整 transcript 实测 `planRunResume`（`pi-agent-run-log.ts`）零非法重放；对真实 `TaskDagEngine` SQLite CAS 高并发槽位竞争验证 **0 重复派发、0 丢失唤醒** 并汇报派发延迟 P50/P95/Max。

### 4.2 命令与健康基线

```bash
# 运行 Layer 2 全部确定性单测（零脆弱墙钟断言）
nice -n 10 pnpm -C apps/core-app exec vitest run scripts/agent-*-benchmark.test.ts

# Quick smoke 运行（按需加 --out <json> --markdown-out <md> --compare <baseline.json>）
nice -n 10 pnpm -C apps/core-app exec tsx scripts/agent-streaming-burst-benchmark.ts --scale quick
nice -n 10 pnpm -C apps/core-app exec tsx scripts/agent-wire-hydration-benchmark.ts --scale quick
nice -n 10 pnpm -C apps/core-app exec tsx scripts/agent-idle-cpu-benchmark.ts --duration-ms 1500
nice -n 10 pnpm -C apps/core-app exec tsx scripts/agent-concurrency-resume-benchmark.ts --scale quick
```

- **单测硬约束**：`.test.ts` 只断言不变式（Schema 完整性、确定性、0 重复派发、0 句柄/临时目录泄漏、指标非空），禁止写脆弱的墙钟上限断言；墙钟/吞吐回归由 `--compare <baseline.json>` 对比追踪。
- **Idle-CPU 目标**：隐藏/空闲态稳态 CPU 应趋近 `0%`（无后台轮询 timer 泄漏，遵循 `IdleBudgetCoordinator`）。

## 5. Layer 3 — Model-Facing Evals (`evals/`)

### 5.1 结构与 5 套评测（35 用例）

采用 T3 `evals/` 布局 + Anthropic Agent Eval 方法论，直接导入或 AST/源码对齐真实 Tuff 契约，防止评测与线上实现漂移：

- 共享基础设施：`evals/shared/{types,stats,providers,graders,runner,tuff-contracts}.ts`、`evals/run-all.ts`、`evals/tsconfig.json`、`evals/runs/.gitignore`
- 5 个评测套件（每套 7 个用例，共 35 用例，均包含正向与对抗负向测试）：
  1. `evals/orchestration-mcp-use/` — 真实 6 核心 Orchestrator MCP 工具 Schema（`additionalProperties: false`）、单调权限上限、禁止自审批与身份伪造。
  2. `evals/tool-selection-recovery/` — `UNIFIED_GATEWAY_TOOL_SPECS` 选型与 `tool-error-projection.ts` 结构化错误码恢复（禁止盲目重复同一失败调用）。
  3. `evals/worker-ask-approval/` — 真实歧义时调用 `tuff_worker_ask`、高风险动作正确暂停等待审批、干净撤回与续接。
  4. `evals/cli-handoff-continuity/` — 实测 `portable-handoff.ts`（`A → B → A` 切换）的决策/路径/待办保留与 0 密钥泄漏。
  5. `evals/long-context-hygiene/` — 16–20 轮多话题对话经上下文压缩后早期负向约束（Needle-in-a-Haystack）保留。

### 5.2 命令

```bash
# CI 零成本门禁：评分器与统计单测 + TypeScript 类型检查 + 全套 --mock 冒烟
nice -n 10 pnpm exec vitest run evals/
nice -n 10 pnpm exec tsc --noEmit -p evals/tsconfig.json
nice -n 10 pnpm exec tsx evals/run-all.ts --mock

# 按需真实模型评测与基线回归检查
nice -n 10 pnpm exec tsx evals/run-all.ts \
  --provider anthropic --model claude-sonnet-4-5 --trials 3 \
  --out evals/runs/sonnet-4-5.json --compare evals/runs/baseline.json --fail-on-regression
```

## 6. Layer 4 — Controlled-Variable Agent Harness Benchmark (`benchmarks/agent-harness/`)

### 6.1 结构与设计要点

- 沙箱隔离（`sandbox.ts`）：每次 trial 创建独立临时 git 仓库（`mkdtemp` + 固定 author/date 初始提交），在 Agent 退出后于**独立临时目录**实例化隐藏状态校验器，统计 `git diff --numstat`，并在 `finally` 中严格清理全部临时目录。
- 12 个自包含确定性任务（`tasks/`，4 类 × 3 题）：
  - `bugfix`：`bugfix-utf16-truncate`、`bugfix-coalescer-ordering`、`bugfix-cache-key-canonical`
  - `refactor`：`refactor-extract-shared-module`、`refactor-callback-to-abortsignal`、`refactor-split-config-schema`
  - `feature`：`feature-keyset-pagination`、`feature-ring-buffer`、`feature-redact-before-truncate`
  - `tooling`：`tooling-esm-exports`、`tooling-circular-dependency`、`tooling-merge-conflict-json`
- 适配器（`adapters/`）：
  - `mock-adapter.ts`：`mock:oracle-lean`、`mock:oracle-bloated`（3× 提示词、低缓存命中、工具重试，演示 Pareto 被支配的 Harness Tax）、`mock:baseline-noop`（0% 基准）。
  - `tuff-pi-adapter.ts`：直接驱动真实 `@earendil-works/pi-agent-core` `Agent` 循环 + `prompt-cache.ts` 规范化 + Tuff 64 KiB 截断与工具协议；严格遵守调度器决定执行器不变式（绝不隐式 spawn 外部 CLI）。
  - `external-cli-adapter.ts`：`claude`（`stream-json`）、`codex`（`exec --json`）、`pi` / `omp`（`--mode json`），Token 统计与主进程真实解析器（`claude-stream-json.ts`、`codex-exec-json.ts`、`pi-cli-runtime.ts`）同口径，含 `SIGTERM → SIGKILL` 有界进程组回收。
  - `harbor-adapter.ts`：Harbor / Terminal-Bench 2 任务目录双向导入导出（`task.toml` + `instruction.md` + `tests/test.sh` + `reward.txt` + `solution/solve.sh` + 兼容旧版 `task.yaml`）、ATIF 轨迹 JSON 与 Harbor `result.json` 指标转换。
- 对比与可视化（`compare.ts`、`report-html.ts`）：输出 `report.json`、Markdown 排行榜 + 逐题矩阵、零外链自包含 HTML Pareto 散点图（Pass Rate vs Cost/Pass、Pass Rate vs Median Time）及可排序指标表。

### 6.2 命令与回归阈值

```bash
# CI 零成本门禁：沙箱/12任务 baseline(0/12) vs oracle(12/12)/Pareto/Harbor/适配器全套单测
nice -n 10 pnpm exec vitest run benchmarks/agent-harness/

# CLI 冒烟（产出写入 gitignored 的 benchmarks/agent-harness/runs/）
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
  --harness mock:oracle-lean,mock:oracle-bloated,mock:baseline-noop --trials 2 --tasks 4

# 固定模型横向对比（按需）
nice -n 10 pnpm exec tsx benchmarks/agent-harness/runner.ts \
  --harness tuff-pi,claude,codex,pi --model anthropic/claude-sonnet-4-5 --trials 3 --tasks all \
  --baseline tuff-pi --compare benchmarks/agent-harness/runs/baseline/report.json --fail-on-regression
```

`compareReports` 默认回归阈值（触发 `--fail-on-regression` 返回码 `1`）：

| 指标 | 回归判定阈值 |
| --- | --- |
| `passAt1` 下降 | `> 5 pp`（`0.05`） |
| `costPerPassUsd` 上升 | `> 20%`（或从有解退化为 `null`） |
| `medianWallClockMs` 上升 | `> 25%` |
| `cacheHitRate` 下降 | `> 10 pp`（`0.10`） |
| `toolErrorRate` 上升 | `> 10 pp`（`0.10`） |

## 7. Privacy & Security Invariants (All 4 Layers)

1. **零敏感正文落盘**：Layer 1 的 NDJSON 瀑布日志、Layer 2 的 benchmark JSON、Layer 3 的 `EvalSuiteReport` JSON 以及 Layer 4 的 `BenchmarkReport` / HTML / ATIF 轨迹，**严禁**包含用户 prompt 原文、模型回复正文、原始工具参数与输出文本、API Key/Token 或本机用户路径（`/Users/...`、`/home/...`、`~/`）。
2. **标识符与错误收敛**：自由文本字段一律替换为结构化元数据（`conversationIdHash`、白名单清洗后的 tool/provider/model id、`UPPER_SNAKE` 错误码、字节数 `bytes` 与 `truncated` 布尔值、仓库相对路径）。
3. **沙箱与子进程隔离**：Layer 4 禁止越界访问仓库外文件或 `.git`；所有超时或取消必须回收整个子进程组并删除临时目录，绝不遗留计费进程或孤儿工作目录。
4. **共享开发机纪律**：遵循 `AGENTS.md` — `vitest` / `tsc` / `tsx` 重负载均前缀 `nice -n 10`；若 5173 端口有交互式 `pnpm core:dev` 监听，禁止额外拉起 Electron 实例。

## 8. CI vs On-Demand Policy & Regression Rule

- **CI 必跑（零 API 费用、确定性、无墙钟脆弱断言）**：
  - Layer 1：`turn-waterfall-trace.test.ts`、`agent-turn-trace-report.test.ts` + 主进程 `typecheck:node`。
  - Layer 2：`agent-*-benchmark.test.ts`（不变式与零双派发/零泄漏校验）。
  - Layer 3：`vitest run evals/` + `tsc --noEmit -p evals/tsconfig.json` + `tsx evals/run-all.ts --mock`。
  - Layer 4：`vitest run benchmarks/agent-harness/`（强制验证 12/12 任务 baseline 全败、oracle 全过、Pareto 与 Harness Tax 正确、Harbor 往返无损、HTML 合法且无路径泄漏）。
- **按需 / 发布前 / 架构改动前后（真实模型或大规模负载）**：
  - Layer 2 `--scale full` 与 `--duration-ms 60000` soak（大库与空闲 CPU 基线更新）。
  - Layer 3 真实模型 `--trials 3` 对比（修改系统提示词、工具 Schema、错误投影或上下文压缩策略时必跑）。
  - Layer 4 控制变量横向对比（改动 Pi runtime、工具协议、Prompt Cache 或外部 CLI 驱动时必跑，核验 `tuff-pi` 维持在 Pareto 前沿且 Harness Tax 不恶化）。
- **Bug 回归铁律（Fails-Before-Fix）**：修复任何模型侧工具调用、提示词、上下文丢失或 Harness 效率缺陷前，**必须先在 Layer 3 或 Layer 4 新增一个在修复前必然失败的用例**，再合入修复并保留该用例以防回归。
- **产物不入库**：`evals/runs/` 与 `benchmarks/agent-harness/runs/` 下除 `.gitignore` 外的所有本地运行产物均不提交到 Git。
