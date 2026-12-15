# PRD：主 Tuffer 与统一会话编排控制面架构（Tuff Session Orchestration v1）

> **状态**：已确认架构方案 · 实施中（Phase 0–3 并行推进）
> **落盘路径**：`docs/plan-prd/03-features/tuffer-session-orchestration-prd.md`
> **配套实施计划**：[`tuffer-session-orchestration-plan.md`](../04-implementation/tuffer-session-orchestration-plan.md)
> **主进程工程契约**：[`session-orchestration-contracts.md`](../../engineering/specs/main-process/session-orchestration-contracts.md)
> **日期**：2026-12-15
> **关联契约**：
> - `AGENTS.md`（Runtime Invariants：`The scheduler decides the executor`）
> - [`PRD-QUALITY-BASELINE.md`](../PRD-QUALITY-BASELINE.md)
> - [`personal-agent-interop-prd.md`](./personal-agent-interop-prd.md)（开放四协议栈：`MCP + ACP + A2A + SKILL.md`）
> - [`session-orchestration-contracts.md`](../../engineering/specs/main-process/session-orchestration-contracts.md)
> - [`agent-tool-gateway-contracts.md`](../../engineering/specs/main-process/agent-tool-gateway-contracts.md)
> - [`a2a-protocol-contracts.md`](../../engineering/specs/main-process/a2a-protocol-contracts.md)
> - [`database-write-contracts.md`](../../engineering/specs/main-process/database-write-contracts.md)
> - [`secret-vault-contracts.md`](../../engineering/specs/main-process/secret-vault-contracts.md)
> - [`3.0-runtime-and-energy-decision-2026-10-21.md`](../../engineering/reports/3.0-runtime-and-energy-decision-2026-10-21.md)
> - [`dessa-moshi-stepaudio-realtime-speech-survey-2026-10-25.md`](../../engineering/reports/dessa-moshi-stepaudio-realtime-speech-survey-2026-10-25.md)

---

## 0. 已确认架构决策（2026-12-15 评审定案）

以下 3 项核心决策已获确认，作为 Phase 0 – Phase 3 实施与验收的强制口径：

1. **主 Tuffer（Lead）默认执行器策略**：主 Tuffer 默认运行在内置 `PiAgentRuntimeHost`（复用用户首选 HTTP 模型或 `cli-config` 端点），同时在设置中提供可选的外部 CLI 覆盖能力（允许用户显式指定某个 `profile:cli:*` 作为 Lead 执行器，且严格遵循 `AGENTS.md` 调度器决定执行器不变式）。
2. **编排控制面数据仅存本机（Local-Only）**：编排域数据表（`orchestration_tasks`、`orchestration_inbox_items`、`orchestration_board_items`、`orchestration_artifacts`）及落盘产物目录（`userData/orchestration-artifacts/`）**强制仅存本机（Local-Only）**，绝不进入 `/api/v1/sync/*` 云同步载荷；仅主对话消息 `conversations` 延续既有端到端加密云同步规则，防止大 diff、工作目录路径与临时协作状态外泄。
3. **交付范围与实机验收策略**：本轮完整推进 **Phase 0 – Phase 3 并行实施**（契约与 `0060` 迁移、执行面 5 栈收口、L2 会话编排控制面 + Orchestrator MCP 总线、主 Tuffer Home / Rail / Human Inbox UI），并在完成自动化密封测试后安排 **`workmac` 实机测试验证**，严禁以单测或 mock 替代实机运行时验收。

---

## 1. 背景、现状根因与北极星目标（Final Goal / North Star）

### 1.1 现状核心痛点（基于当前仓库源码审计）

当前 `talex-touch` 已具备丰富的底层能力模块（`PiAgentRuntimeHost`、`CliAgentRuntimeHost`、`gitWorktreeManager`、`herdr-core`、`tool-gateway`、`mcp-host`、`a2a-host`、`TxMiko`），但整体架构停留在**“单会话执行器切换”**阶段，存在四类结构性问题：

1. **控制面与执行面错位**：Home 页面将内置 `default-pi` 与 8 个 `profile:cli:*`（`omp` / `codex` / `claude` / `antigravity` / `opencode` / `gemini` / `kiro` / `cursor`）并排放在 `HomeSchedulerRow.vue` 做互斥单选（切一次即强制 fork 会话），缺乏独立于具体执行器之上的**主控入口**与**多会话编排总线**。
2. **执行栈分裂为 5 套平行实现，工具宇宙割裂为 2 套**：
   - `PiAgentRuntimeHost`、`CliAgentRuntimeHost`、`PiCliProvider`（旧单次 CLI spawn）、`LocalAiCliModule`（OmniPanel 2,648 行独立 ACP/Claude/Codex/Pi-RPC 运行时）与遗留 `TuffIntelligenceRuntime` 并存，甚至同一 CLI 的启动参数已经漂移（如 `antigravity` 在 `driver-resolver.ts` 为 `['acp', '--process-per-session']`，在 `local-ai-cli/provider-registry.ts` 为 `['acp']`）。
   - `PiAgentRuntimeHost` 只可见 `ai/agents/tool-registry.ts`，看不到 `tool-gateway` 的 `tuff_herdr_*` / `tuff_render_*` / `tuff_invoke_feature`；而 `mcp-host` / `a2a-host` 只可见 `tool-gateway`，无任何会话编排原语。
3. **跨会话协作机制空转或有硬伤**：
   - `workspace-runner.ts` 调用 `aiCliOrchestrator.executeWorkspace` 时未透传 `bridgeTuffMcp`、`worktree`、`claudePermissionMode`，导致 Home 外部 CLI 的 MCP 桥接与 Worktree 隔离处于未接线状态。
   - 现有 `agent.delegate`（`ai-cli-orchestrator.ts`）仅限 Pi 使用、采用同步阻塞 `Promise.all`、拓扑排序却**未将上游节点输出注入下游节点**、且触发审批时会抛 `APPROVAL_REQUIRED` 销毁父 run（又因 workspace run 不落 `run_messages` 日志导致批准后只能从零重跑 LLM）。
   - 会话之间无法互发消息、无法读写彼此进展、无法提问/回复（ask/reply）、无法合并上下文。
4. **运行时裂缝影响日常体感**：
   - `CliAgentRuntimeHost` 广播了 `supportsSteering: true` 但 `AiCliOrchestrator.syncRunSteers` 仅下发给 `PiAgentRuntimeHost`，ACP 外部 CLI 的中途插话静默失效。
   - `default-pi` 在缺少显式 `workspace.providerId` 时回退 `CLI_PROFILE_PROVIDER_MAP['default-pi'] = 'pi-cli'`，触发进程内 `pi-agent-core` 每步推理都 `spawn` 外部 `pi --print` 的套娃行为。
   - `local_ai_cli_sessions` 存在 `conversationId` 1:1 唯一索引（切换 CLI 会覆盖旧绑定），且 `CliAgentRuntimeHost` 未接入 `nativeSessionLeaseRegistry`，与 OmniPanel 存在会话文件并发抢写风险。

### 1.2 业界参考模型提炼与取舍边界

本架构综合吸纳四家成熟实践的关键原语，同时明确剔除与 Tuff 桌面宿主定位冲突的部分：

| 参考对象 | 明确吸纳的设计模式 | 明确不照搬的部分 |
| --- | --- | --- |
| **T3 Code** | 控制面/执行器解耦；向每个受管会话注入带作用域的 **Orchestrator MCP**；层级委派 + 对等会话总线（`send`/`read`/`transfer`/`outputSchema`）；**权限单调递减**；跨机 `environmentId` 透明路由。 | 不引入独立外部 Web Server 替代 Electron 主进程控制权。 |
| **Orca ADE** | `Run → Task DAG → Dispatch → Worker → Inbox` 领域分层；Worktree 作为一等隔离单元；`ask/reply` 阻塞提问与 `worker_done` 权威交付；版本化自举 `SKILL.md`。 | 不把终端屏幕 scrape（VT 屏检）作为主要状态源（仅作 PTY 兜底），主路径仍走结构化协议事件。 |
| **SuperHive** | **主 Agent（Lead Agent）**作为唯一自然语言接话与统筹入口；**异步 `invoke` + 服务端自动回执（Invocation Continuation）**；协作白板（带 repo/branch claim 租约）+ 产物通道（Artifact 降低广播上下文税）；防死循环硬预算；移动端/IM 注意力路由。 | 不把所有 Agent 塞进单一广播聊天室强迫全员消费全部上下文；远程节点不提供远程裸 Shell。 |
| **Miko（双线参考）** | ① 开源 `mikoagents/miko`（Hub + Daemon）：**控制面 Hub 与执行面 Daemon 硬切分**、单一会话权威与标准化 Timeline；② 仓库内 `TxMiko` + `Native Miko` 双脑调研：以 **Miko 人格/伴侣交互 + 声学外脑/认知内脑** 作为主 Tuffer 的用户入口形态。 | 不把重型模型推理或完整插件宿主塞入轻量伴侣端。 |

### 1.3 北极星目标（North Star）

- **业务目标（User Experience）**：
  1. 用户打开 Tuff 只需面对**一个主 Tuffer（Miko 交互面）**：日常问答直接回应，复杂工程/研究/自动化任务由主 Tuffer 自动拆解、选择最合适的本地或远端会话执行器（内置 Pi / Claude Code / Codex / OMP / Antigravity / OpenCode 等），在隔离 Git Worktree 中并行推进，并在完成后自动汇总交付。
  2. 任意后台会话需要权限确认、凭据或方案拍板时，全部汇聚到统一的 **Human Inbox（注意力收件箱）**，用户永不需要在十几个窗口里“找哪个 Agent 卡住了”。
  3. 用户可随时对任意工作会话执行查看实时流、插话引导（`steer`）、一键交接进 Herdr 交互终端（`handoffToTerminal`）或将子会话上下文合并回主线。
- **工程目标（Architecture & Reliability）**：
  1. **单一执行面（5 → 1 收口）**：消除 `LocalAiCliModule`、`PiCliProvider` 遗留单次 CLI spawn 与死代码 `agents/builtin/*` 的执行分裂；全部本地 CLI 会话共享唯一的驱动注册表、会话租约锁（`nativeSessionLeaseRegistry`）与 `(conversationId, provider)` 持久化模型。
  2. **单一工具门禁与编排总线**：`PiAgentRuntimeHost` 与 `CliAgentRuntimeHost` 统一经过 `toolGatewayModule.requestConfirmation` 实现**就地挂起审批**（零“审批即毁父 run”）；跨会话编排 100% 经由带权限上限的 **Tuff Orchestrator MCP**（本机）与 **A2A**（跨机/伴侣端）完成。
  3. **严守运行时红线**：100% 保持 `AGENTS.md` “**The scheduler decides the executor**” 不变量、零启动关键路径串行 `await`、后台隐藏态 0 Hz 空闲预算、零明文凭据外泄。

---

## 2. 目标架构设计（三层解耦 + 开放四协议栈）

### 2.1 总体分层拓扑

```mermaid
flowchart TD
    subgraph L1["L1 · 主 Tuffer 意图总控面 (Lead Agent & Companion Surface)"]
        UIHome["Home 主对话面 & CoreBox"]
        MikoVoice["Miko 语音双脑接口 (Phase 4 可选)"]
        IMBridge["飞书 / 微信 / 伴侣端推送 (Phase 4 可选)"]
        LeadBrain["主 Tuffer Lead Agent (默认内置 Pi · 支持可选外部 CLI 覆盖)"]
        HumanInbox["Human Inbox (权限审批 + worker_ask 阻塞提问收件箱)"]
    end

    subgraph L2["L2 · Tuff Session Control Plane (事件溯源会话编排控制面)"]
        OrchMCP["Tuff Orchestrator MCP (per-session scoped token + 权限上限)"]
        SessionBus["Session Bus (spawn / send / steer / read / fork / merge_back)"]
        TaskDAG["Task DAG & Continuation Engine (异步委派 + Reactive Wakeup)"]
        BoardArt["Whiteboard Claim 租约 & Artifact 内容寻址通道"]
        Guard["防循环硬预算 & 权限单调递减守卫 & 定时调度器"]
        SQLiteSoT["SQLite SoT (单写者 scheduleDbWrite · Local-Only)"]
    end

    subgraph L3["L3 · Unified Execution Plane (收口后的统一执行面)"]
        PiHost["PiAgentRuntimeHost (内置 Pi · 统一 tool-gateway 就地审批)"]
        CliHost["CliAgentRuntimeHost (8 类外部 CLI · ACP / App-Server / Stream-JSON)"]
        WorktreeMgr["GitWorktreeManager (一等隔离目录 & 租约)"]
        HerdrPTY["HerdrCore PTY Plane (纯终端双视图 & 互斥 Handoff)"]
        A2AFed["A2A Federation (a2a-host + A2AClient 跨机/伴侣端)"]
    end

    UIHome --> LeadBrain
    MikoVoice --> LeadBrain
    IMBridge --> LeadBrain
    HumanInbox <--> TaskDAG
    HumanInbox <--> PiHost
    HumanInbox <--> CliHost

    LeadBrain <--> OrchMCP
    OrchMCP <--> SessionBus
    OrchMCP <--> TaskDAG
    OrchMCP <--> BoardArt
    SessionBus --> Guard
    TaskDAG --> Guard
    Guard --> SQLiteSoT

    SessionBus <--> PiHost
    SessionBus <--> CliHost
    SessionBus <--> A2AFed
    TaskDAG --> WorktreeMgr
    CliHost <--> HerdrPTY
    PiHost -. "注入同源 MCP" .-> OrchMCP
    CliHost -. "注入同源 MCP" .-> OrchMCP
```

### 2.2 L1：主 Tuffer（Lead Agent & Companion Surface）

1. **定位**：主 Tuffer 是用户的**个人主理 Agent（Personal Lead Agent）**，在视觉和交互人格上延续 `TxMiko`（并在未来通过双脑模型衔接 `Tuff Native Miko` 语音链路）。
2. **已确认执行策略（默认内置 Pi + 可选外部 CLI 覆盖）**：
   - **默认执行器**：主 Tuffer 默认运行在内置 `PiAgentRuntimeHost`（`default-pi`，复用用户首选 HTTP 模型或 `cli-config` 端点），具备最低启动开销与完整宿主工具访问能力。
   - **可选外部 CLI 覆盖**：用户可在 Settings 中显式将 Lead 覆盖为已安装的外部 CLI（如 `profile:cli:claude`、`profile:cli:codex`、`profile:cli:omp` 等）；切换后依然由主进程显式授权对应 `profile:cli:*`，严守调度器决定执行器不变式。
3. **默认行为**：
   - 普通提问、桌面检索、剪贴板/窗口上下文辅助：主 Tuffer 经内置轻量模型 + `tool-gateway` 直接完成。
   - 多步骤研发、代码修改、深度调研、跨仓库对比：主 Tuffer 通过 `tuff_orch_capabilities` 感知本机与远端可用执行器，使用 `tuff_task_delegate` 或 `tuff_session_spawn` 将子任务派发给合适的编码会话（例如让 `profile:cli:claude` 在独立 worktree 实现功能、让 `profile:cli:codex` 独立 review），自身结束当前 turn 释放推理资源；待子会话完成或阻塞时由控制面自动唤醒主 Tuffer 向用户汇报或推进下一步。
4. **显式直连逃生舱**：用户仍可在 Session Rail 中直接打开/新建任意外部 CLI 独立会话（如直接和 Claude Code / Codex 对话），不强制所有对话都经过主 Tuffer 中转；该直连会话同样接入 L2 控制面，因此必要时也可跨会话读取或委派。

### 2.3 L2：Tuff Session Control Plane（统一会话编排控制面）

#### 2.3.1 六大核心域实体

| 实体 | 职责与边界 | 与现有表/模块关系 |
| --- | --- | --- |
| **Session（会话/线程）** | 具备独立对话历史、绑定唯一 `executorKind`（`pi-core` 或某个 `profile:cli:*`）、`environmentId`（默认 `local`）、`role`（`lead` / `worker` / `peer`）、`parentSessionId`、`permissionCeiling` 与可选 `worktreeId`。 | 扩展 `conversations` + `conversation_workspaces`；本地 CLI 原生指针统一挂在 `(conversationId, provider)` 复合键下的 `local_ai_cli_sessions`。 |
| **Task（持久任务节点 / DAG）** | 表达一项可跨多次执行尝试的目标单元：`taskId`、`runGroupId`、`dependsOn[]`、`awaitsTaskIds[]`（父回执关联）、`outputSchema`、`status`（`pending` / `ready` / `dispatched` / `waiting_human` / `completed` / `failed` / `cancelled`）、`resultSummary`、`artifactIds[]`。 | 新增 Local-Only 表 `orchestration_tasks`，替代原 `ai_orchestrator_runs.delegation_plan` 里的静态同步 JSON 批处理。 |
| **Dispatch（单次执行尝试）** | Task 的一次具体运行实例（对应一个 `ai_orchestrator_runs` 记录）；Task 失败/中断可重新 Dispatch，不丢失任务规格与上下游关系。 | 直接复用 `ai_orchestrator_runs` + `ai_orchestrator_events`，补充 `task_id` 与 `dispatch_attempt` 关联。 |
| **Whiteboard & Artifact（共享白板与产物通道）** | **白板**：面向人类与多 Agent 的结构化状态卡（`key`、`slot`、`status`、`summary`、`unblocks[]`、`claimRepoBranch` 独占写租约）。<br>**产物**：内容寻址（SHA-256）的大文本/diff/测试报告存储，消息与回执仅传递 `artifactId` + 一句话摘要，避免上下文爆炸。 | 新增 Local-Only 表 `orchestration_board_items`、`orchestration_artifacts`（正文落受控应用数据目录 `userData/orchestration-artifacts/`，受大小上限与留存策略治理，绝不上云同步）。 |
| **Human Inbox（人类注意力收件箱）** | 统一汇聚两类需要人介入的阻塞事件，且严格区分语义：<br>① **`permission_approval`**（高危工具/写文件/执行命令确认，路由自 `toolGatewayModule.requestConfirmation`）；<br>② **`human_question`**（Agent 发起的方案拍板、选项点选、外部操作提示，路由自 `tuff_worker_ask`）。 | 新增 Local-Only 表 `orchestration_inbox_items`；AI 永不得审批 `permission_approval`，但授权协调者可按策略回答子 Worker 的技术澄清提问。 |
| **Environment（执行环境节点）** | 标识会话所在的机器/伴侣端（`local` 或通过 A2A 配对的远端环境 `env:<id>`），所有控制面原语透传 `environmentId`。 | Phase 1–3 默认 `local`；Phase 4 对接 `a2a-host` / `A2AClient`。 |

#### 2.3.2 不可违背的四条架构不变量

1. **调度器决定执行器（`AGENTS.md` 硬约束）**：
   - `tuff_session_spawn` / `tuff_task_delegate` 必须显式指定 `executorProfileId`（如 `default-pi`、`profile:cli:claude`、`profile:cli:codex` 等），由主进程查表并附加 Main-only `markSchedulerProfileAuthority` 令牌；**绝不允许凭模型名称或 provider 字符串隐式拉起第三方 CLI 二进制**。
   - 在 `default-pi` 会话内选用 `codex`/`claude`/`omp` 模型时，仍严格经 `cli-config-provider.ts` 复用 HTTP 端点，绝不派生外部 CLI 进程。
2. **权限单调递减与审批不可代签**：
   - 定义严格全序权限等级：`read-only < review < workspace-write < full`。
   - 任意会话通过 Orchestrator MCP 派生子会话或向对等会话发送指令时，目标权限上限满足：`effectiveMode(target) <= effectiveMode(caller)`。
   - `permission_approval`（含 Secret Vault 授权）只能由真实用户通过主机 UI 确认完成，任何 Agent 工具无权代批。
3. **异步优先与事件唤醒（Reactive Wakeup / Invocation Continuation）**：
   - 派发子任务默认异步返回 `{ taskId, childSessionId, status: 'dispatched' }`，父会话立即正常结束本轮 turn，**不阻塞持有 Provider 进程或 worker 线程**。
   - 当被等待的一个或多个子任务全部进入终态（`completed`/`failed`/`cancelled`），或子任务调用 `tuff_worker_ask` 需要父协调者裁决时，控制面写入一条结构化回执事件并**自动唤醒父会话**开启下一轮 turn（受防循环预算管控）。
4. **上游数据显式传递 + 产物引用优先**：
   - DAG 中下游节点 `dependsOn: [A, B]` 进入 `ready` 时，控制面自动将上游终态的 `{ taskId, status, summary, structuredOutput, artifactIds }` 作为结构化上游输入注入下游上下文，彻底修复原 `executeDelegationPlan` 依赖断流缺陷。

#### 2.3.3 Tuff Orchestrator MCP 原语规范（会话间通信协议）

在现有 `mcp-host` 之上扩展内部作用域会话令牌（`Authorization: Bearer <per-session-ephemeral-token>`），启动受管会话（无论内置 Pi 还是外部 ACP/Codex/Claude CLI）时注入该回环 MCP 端点。服务端从令牌反查 `{ callerSessionId, callerRunId, permissionCeiling, hopDepth }`（**不信任模型自报的身份参数**）。

| 分类 | 工具名 | 核心参数 | 行为与返回契约 |
| --- | --- | --- | --- |
| **能力发现** | `tuff_orch_capabilities` | `{ environmentId? }` | 返回可用执行器列表（`profileId`、`executorKind`、`available`、`models`、`supportsWorktree`、`supportsSteer`）与当前调用方权限上限。 |
| **层级委派** | `tuff_task_delegate` | `{ objective, executorProfileId, model?, worktree?: boolean \| { baseRef, slug }, dependsOn?, outputSchema?, permissionMode?, clientRequestId }` | 幂等创建持久 Task + 干净上下文子会话（不拷贝父历史）；默认异步返回 `{ taskId, childSessionId, status }`；子任务终态自动触发父会话 Continuation 唤醒。 |
| | `tuff_task_status` | `{ taskId }` | 读取单个 Task 的权威状态、交付摘要、`structuredOutput` 与 `artifactIds`（仅供唤醒后核验，明确禁止轮询）。 |
| | `tuff_task_cancel` | `{ taskId, reason? }` | 级联中止该 Task 及其所有后代子任务与进行中的 run，安全释放非脏 worktree。 |
| **对等总线** | `tuff_session_spawn` | `{ title, executorProfileId, model?, cwd?, worktree?, initialPrompt?, permissionMode?, environmentId?, clientRequestId }` | 创建独立顶层/工作会话（类似 T3 `t3_thread_launch`），返回 `{ sessionId, worktreePath? }`。 |
| | `tuff_session_list` | `{ projectId?, status?, role?, limit? }` | 列出可见会话及其运行状态、绑定执行器、worktree 分支与未决收件箱数。 |
| | `tuff_session_read` | `{ sessionId, view?: 'messages' \| 'activity', cursor?, maxChars? }` | 分页读取目标会话消息或活动流（按 64 KiB 截断边界与 UTF-16 offset 续读）。 |
| | `tuff_session_send` | `{ sessionId, message, mode?: 'auto' \| 'queue' \| 'steer' \| 'restart', outputSchema?, clientRequestId }` | 向另一会话发消息/插话/排队；目标权限不得高于调用方；支持指定 `outputSchema` 要求结构化返回。 |
| | `tuff_session_submit_output` | `{ json }` | 当本轮被要求满足 `outputSchema` 时提交经 Zod/JSON-Schema 校验的结构化结果；校验失败返回具体字段错误供重试。 |
| | `tuff_session_transfer` | `{ action: 'fork' \| 'merge_back', sourceSessionId, targetSessionId?, checkpointSeq?, summary? }` | 从指定检查点分叉新会话，或将子会话结论与引用产物合并回目标主线。 |
| **协同与白板** | `tuff_worker_ask` | `{ question, options?: string[], multiple?: boolean, target: 'parent' \| 'human', blocking?: boolean }` | 将当前任务转入 `waiting_human`（与 stale 超时时钟解耦），写入 Human Inbox 或唤醒父协调者；支持 `tuff_question_withdraw` 撤回。 |
| | `tuff_board_read` / `tuff_board_update` | `{ scopeId, key, status, summary, unblocks?, claimRepoBranch?, artifactIds? }` | 读写协作白板；`claimRepoBranch` 对同一仓库分支实施原子互斥租约（已被其他活跃任务占用时返回冲突详情，拒绝覆盖）。 |
| | `tuff_artifact_put` / `tuff_artifact_get` | `{ kind, title, content }` / `{ artifactId, offset?, maxChars? }` | 写入/分段读取内容寻址产物（单产物上限 2 MiB，返回前过流式敏感词脱敏与 64 KiB 单次读上限）。 |
| **隔离与定时** | `tuff_worktree_handoff` / `tuff_schedule_create` | `{ slug, baseRef?, continuationPrompt? }` / `{ runAt \| cron, targetSessionId, memo }` | 在新 worktree 切换工作目录并续接；或在控制面持久化定时唤醒任务（不依赖易失子进程 timer）。 |

#### 2.3.4 异步委派与 `worker_ask` 时序

```mermaid
sequenceDiagram
    autonumber
    participant User as 用户 (Home / Inbox)
    participant Lead as 主 Tuffer (L1)
    participant CP as Session Control Plane (L2)
    participant W1 as Claude Worktree 会话 (L3)
    participant W2 as Codex Review 会话 (L3)

    User->>Lead: "帮我重构检索缓存并做代码审查"
    Lead->>CP: tuff_task_delegate(T1: Claude + worktree, T2: Codex dependsOn=[T1])
    CP-->>Lead: { T1: dispatched, T2: pending }
    Note over Lead: 主 Tuffer 本轮结束，释放推理连接

    CP->>W1: 启动隔离 Worktree 会话执行 T1
    W1->>CP: tuff_worker_ask("淘汰策略选 LRU 还是 LFU?", options=[LRU, LFU], target=human)
    CP->>User: Human Inbox 推送阻塞选项卡片 (状态: waiting_human)
    User->>CP: 点选 "LRU"
    CP->>W1: 注入回答并解除阻塞
    W1->>CP: tuff_artifact_put(diff + 测试报告) -> T1 completed

    CP->>W2: 自动注入 T1 摘要 + artifactId，唤醒 T2 执行审查
    W2->>CP: tuff_session_submit_output({ approved: true, findings: [] }) -> T2 completed
    CP->>Lead: Invocation Continuation 自动唤醒主 Tuffer (附 T1/T2 结构化回执)
    Lead->>User: 汇总改动、测试证据与合并建议
```

#### 2.3.5 防失控硬预算与循环守卫

借鉴 SuperHive 的硬预算治理，所有由控制面触发的自动唤醒（`invocation_continuation` / `session_send`）强制过以下硬门槛（默认值可配置，但设系统绝对上限）：

- **`maxHopDepth`**：单条委派链最大深度默认 `4`（上限 `8`）。
- **`maxAutoTurnsWithoutHuman`**：无人类新输入情况下，同一 RunGroup 连续自动互相唤醒最大轮数默认 `12`，触顶后自动暂停进入 Human Inbox 等待用户点击「放行延伸（Extend Budget）」。
- **`maxConcurrentChildren`**：单父会话并行子会话默认上限 `4`（与本机 Shared-machine discipline 对齐，避免压垮宿主机 CPU/内存）。
- **`pingPongGuard`**：检测 `A ↔ B` 连续无新产物的往返互发超过 `3` 次时立即熔断并上报人工。
- **幂等性**：`tuff_task_delegate` / `tuff_session_spawn` / `tuff_session_send` 均支持 `clientRequestId`，同一 `(callerSessionId, clientRequestId)` 重试返回既有结果，杜绝重复拉起子会话。

#### 2.3.6 版本化自举契约（`SKILL.md`）

- 借鉴 Orca `skills get` 与 SuperHive `GET /agent.md`，在控制面新增只读资源端点 `tuff://orchestration/guide`（并通过 `tuff_orch_capabilities` 返回协议版本号与引导摘要）。
- 每次主 Tuffer 或外部 CLI 挂载 Tuff Orchestrator MCP 时，仅注入极薄的规则头（告诉其按需读取当前版本协作契约），彻底避免编排规则硬编码在多个文件导致版本漂移。

### 2.4 L3：Unified Execution Plane（统一执行面收口）

1. **5 栈收口为 1 套执行平面**：
   - **`CliAgentRuntimeHost`** 成为所有外部编码 CLI（8 类 `profile:cli:*`）的**唯一执行宿主**：
     - 吸收 `LocalAiCliModule`（OmniPanel）的 ACP / Claude / Codex / Pi-RPC 运行逻辑；OmniPanel 退化为消费统一 Session Control Plane / `CliAgentRuntimeHost` 的 UI 入口，不再维护第二套 binary resolver 和 approval broker。
     - 删除 `PiCliProvider` 中遗留的 `omp`/`codex`/`claude` 单次 CLI spawn 分支（仅保留 `cli-config-provider.ts` HTTP 端点复用及独立的 `pi-cli` Chat 适配）。
     - 全量接入 `nativeSessionLeaseRegistry` 与复合唯一键 `(conversationId, provider)`；单轮取消/一般错误保留健康池化会话，仅在进程崩溃/协议损坏时销毁重建。
     - 实现真实的 ACP / `codex-app-server` / `claude-stream-json` **mid-turn `steer`**，未支持 steer 的 driver 诚实上报 `supportsSteering: false`（杜绝假支持）。
     - 在 `intelligence-config.ts` 补齐 8 类外部 CLI 的完整目录元数据，避免首次打开模型下拉为空。
   - **`PiAgentRuntimeHost`** 专注内置 Tuff Pi（主 Tuffer 与轻量桌面代理）：
     - 审批路径改造为直接 `await toolGatewayModule.requestConfirmation(...)` 就地挂起，彻底废除抛 `APPROVAL_REQUIRED` 销毁父 run 后从零重跑的破坏性路径。
     - 斩断 `default-pi` 无 `providerId` 时回退 `pi-cli` 套娃 spawn 外部 `pi` 的行为：无显式 HTTP/配置端点模型时显式返回 `MODEL_PROVIDER_UNCONFIGURED` 引导用户配置或选用已登录 CLI 端点，绝不套娃。
     - **工具注册表收口**：以 `tool-gateway/tool-registry.ts` 为主进程唯一工具注册与审批执行层；将 `ai/agents/tool-registry.ts` 中的有效本地工具（`browser.*`, `clipboard.*`, `desktop.context.*`, `file.*`, `system.exec` 等）逐步统一适配到单一声明模型，清理零调用方的 `agents/builtin/*-agent.ts` 与孤立 `packages/tuff-intelligence/src/runtime/`。
   - **`herdr-core` 纯化**：定界为纯粹的本地 PTY 宿主 + ACP `fs/*`/`terminal/*` 能力桥 + `ExternalCliHandoffService` 互斥终端交接层，不承担上层任务 DAG、跨会话消息或权限编排。
   - **`a2a-host` + `A2AClient` 升级为跨机联邦层（Phase 4）**：沿用 `personal-agent-interop-prd.md` 的四协议栈与零明文凭据边界，把远端机器与伴侣端 Tuffer 映射为 L2 的 `Environment`。

---

## 3. 数据模型与 SQLite 持久化设计

遵循 `docs/engineering/specs/main-process/database-write-contracts.md`（SQLite 本地 SoT、全写操作走 `scheduleDbWrite`、手写增量迁移 `0060+`、不依赖 0014 已断链的 drizzle snapshot），且按已确认架构决策**全部新增编排表与产物目录严格 Local-Only，不参与云同步**：

1. **既有表修正（迁移 `0060`）**：
   - `local_ai_cli_sessions`：将 `uniq_local_ai_cli_sessions_conversation(conversation_id)` 重建为 `uniq_local_ai_cli_sessions_conv_provider(conversation_id, provider)`，允许同一会话按不同执行器各自保留原生指针而不互相覆盖。
   - `ai_agent_profiles`：`runtime_provider` 字段允许真实值（`pi-core` / `cli-acp` / `cli-codex-app-server` / `cli-claude-stream` / `a2a-remote`），使持久化元数据与真实路由一致。
   - `conversation_workspaces`：增列 `session_role`（`'lead' | 'worker' | 'peer'`）、`parent_session_id`、`root_run_group_id`、`executor_kind`、`permission_ceiling`、`worktree_id`、`environment_id`。
2. **新增 Local-Only 控制面表（迁移 `0060`，禁止进入 `/api/v1/sync/*`）**：
   - `orchestration_tasks`：`id`, `run_group_id`, `parent_session_id`, `child_session_id`, `awaits_parent_session_id`, `objective`, `executor_profile_id`, `model_preference`, `depends_on_json`, `output_schema_json`, `structured_output_json`, `summary`, `artifact_ids_json`, `status`, `hop_depth`, `client_request_id`, `latest_run_id`, `attempt_count`, `created_at`, `updated_at`, `completed_at`（对 `(parent_session_id, client_request_id)` 建唯一索引实现幂等）。
   - `orchestration_inbox_items`：`id`, `session_id`, `task_id`, `kind`（`'permission_approval' | 'human_question' | 'budget_escalation'`）, `status`（`'pending' | 'answered' | 'withdrawn' | 'expired'`）, `payload_json`（脱敏摘要/选项，绝不含明文秘钥）, `answer_json`, `created_at`, `resolved_at`。
   - `orchestration_board_items`：`scope_id`, `key`（联合主键）, `status`, `summary`, `owner_session_id`, `claim_repo_branch`, `unblocks_json`, `artifact_ids_json`, `updated_at`（对活跃态 `claim_repo_branch` 建部分唯一索引防止双写冲突）。
   - `orchestration_artifacts`：`id`（`art_<sha256前16位>_<rand>`）, `session_id`, `task_id`, `kind`, `title`, `relative_path`, `byte_size`, `sha256`, `created_at`, `expires_at`（正文落受控目录 `userData/orchestration-artifacts/`，仅本机保存）。

---

## 4. 核心交互与前端体验设计

1. **主 Tuffer 聚焦视口（Home）**：
   - 默认空白态与主线程聚焦 **主 Tuffer（Miko）**，原有“调度器切换芯片”从高干扰的互斥切换重构为两层语义：
     - **默认模式（Lead Orchestrator）**：直接向主 Tuffer 下达意图，展示主 Tuffer 当前调度的活跃子会话胶囊条；Lead 默认运行内置 Pi，支持在设置中显式覆盖外部 CLI。
     - **直连执行器模式（Direct Session）**：在新建会话或侧栏明确选择某外部 CLI（Claude / Codex / OMP 等）直接对话，模型与权限模式忠实反映该执行器自身能力。
2. **Session & Board Rail（右侧/可折叠工作台面板）**：
   - 聚合展示当前项目/主线关联的全部活跃子会话（`idle / working / waiting_human / completed / failed`）、所属执行器、绑定 Worktree 分支、协作白板进度卡与产物下载/Diff 预览，支持一键 **查看会话流**、**发送 Steer 插话**、**移交 Herdr 交互终端（`handoffToTerminal`）** 或 **中止/重试**。
3. **Human Inbox（统一注意力收件箱）**：
   - 顶栏与侧栏显示待处理角标，点开集中展示所有子会话的：
     - **高危审批卡**（复用现有 `tool-gateway` 审批卡片，标注来源子会话与工作目录）；
     - **阻塞提问卡**（展示 `worker_ask` 文本与可点选 `options`，回答后即时解除对应子会话阻塞）；
     - **预算超限放行卡**（展示调用链摘要，由用户决定继续或终止）。
4. **前端工程硬约束**：
   - 全部新增 UI 使用 `@talex-touch/tuffex` 原语、`--tx-*` 语义 Token、`TxSkeleton` + `useDeferredLoading` 骨架屏，以及 `zh-CN.json` / `en-US.json` 双语完整词条（零硬编码中文回退）。
   - 全部新增跨进程交互走 `packages/utils/transport/sdk/domains/session-orchestration.ts`（Typed Builder），同步清理 `useAgentWorkspace.ts` / `HomePage.vue` 中手工重复声明的 raw event。
   - `HomePage.vue` 通过抽离编排侧栏与收件箱子模块，从当前 `1,733` 行回落至 **`<= 800` 行**目标。

---

## 5. 范围界定与明确非目标（Scope & Non-Goals）

### 本期范围（v1：Phase 0 – Phase 3）
- 执行面 5 栈收口、会话租约与复合索引修复、`default-pi` 就地审批、真实 ACP `steer`、`bridgeTuffMcp`/`worktree`/`claudePermissionMode` 全量接线。
- L2 Session Control Plane（Local-Only SQLite SoT + 异步 Task DAG + Reactive Wakeup + 权限递减 + 防循环预算 + 白板 Claim + Artifact 通道 + Human Inbox）。
- Tuff Orchestrator MCP 13 个编排原语 + 版本化自举 `SKILL.md`。
- Home 主 Tuffer 体验升级（默认内置 Pi + 可选外部 CLI 覆盖设置）+ Session & Board Rail + Human Inbox UI + `workmac` 实机测试验证。

### 明确非目标（Non-Goals）
- **不做公网裸端口暴露**：本机 Orchestrator MCP 与 A2A 仅绑定 `127.0.0.1` 回环并强制常量时间 Bearer 鉴权；跨机云中继留至 Phase 4 在端到端加密配对后开启。
- **不将编排控制面数据接入云同步**：`orchestration_*` 表与 Artifact 文件永久 Local-Only，避免大 diff 与本地目录信息进入云同步载荷。
- **不引入 OS Keychain / `safeStorage`**：严守 `PRD-QUALITY-BASELINE.md` §4.3，全部令牌与加密载荷仅走 `local-secret` AES-256-GCM 或进程内存态。
- **不破坏 `2.5.0` CoreBox AI Ask Stable 路径**：CoreBox 文本/OCR 独立快路径保持零回归，不强行路由到多会话编排引擎。
- **不将语音全双工（Miko 双脑）或飞书/微信 IM 渠道作为 Phase 1–3 阻塞项**：架构上预留 L1 入口适配器接口，业务落地划入 Phase 4。
- **不在 Electron 主进程内嵌 Bun 或强嵌第三方原生窗口**：严守 `3.0-runtime-and-energy-decision` 与 `omp-runtime-and-tern-gui-integration-analysis` 底线。

---

## 6. 质量、安全、隐私与性能约束（Quality Constraints）

1. **类型与跨层安全**：TypeScript 严格模式；新增事件统一采用 typed transport builder（`session-orchestration/*`），全部宿主控制面处理器强制 `assertHostOwned` 拦截插件越权调用；零裸 `ipcMain` / `ipcRenderer` / `fetch` / `console.*`。
2. **凭据与隐私边界**：
   - Per-session Orchestrator MCP Bearer Token 仅驻留内存（随会话创建签发、会话结束立即吊销），绝不落盘、绝不写入环境变量日志或普通 JSON。
   - Artifact 写入前必须经过 `StreamSecretRedactor` 脱敏；涉及 Secret Vault 的任务继续走 `tuff_vault_ensure` / `input-required` 本地独立浮窗交接，聊天与编排载荷零明文。
   - 编排控制面表与产物目录全部声明为 **Local-Only**，同步更新 `docs/engineering/sensitive-data-inventory.json` 并通过 `corepack pnpm privacy:inventory:verify`（确保支持一键隐私清除与留存策略）。
3. **启动与能耗预算（对齐 3.0 决策）**：
   - CoreApp 启动 critical path 新增 **0 个串行 `await`**；控制面恢复与孤儿 Worktree 清理异步延迟执行。
   - 窗口隐藏 / 系统休眠时联动 `IdleBudgetCoordinator` 将前端轮询与动画降至 **0 Hz**；所有控制面协作均采用事件推送/唤醒，**禁止定时轮询循环**。
   - 内存有界：活动会话池受 `maxPooledSessions`（默认 8）与 15 分钟空闲回收约束；Artifact 单文件 ≤ 2 MiB、总配额默认 ≤ 256 MiB（LRU 淘汰）；工具返回统一 ≤ 64 KiB 截断。

---

## 7. 验收清单与回滚策略

### 7.1 验收清单（遵循 `PRD-QUALITY-BASELINE.md` §5）

- [ ] **功能验收**：
  - 主 Tuffer（默认内置 Pi，并验证可选外部 CLI Lead 覆盖）异步委派跨 CLI 任务（如 `Pi → Claude(worktree) → Codex(review)`）自动流转上游产物与结构化输出并唤醒主 Tuffer 收口；
  - 对等会话 `session_send`（含 `steer` / `queue` / `outputSchema`）、`session_read`、`session_transfer(fork/merge_back)` 端到端通过；
  - `default-pi` 与外部 CLI 均实现就地挂起审批（零销毁父 run）；`worker_ask` 进入 Human Inbox 且回答后无缝续跑；
  - `handoffToTerminal` 互斥交接与 OmniPanel 共享同一租约无会话文件损坏。
- [ ] **质量与实机验收**：`packages/utils`、`packages/tuff-intelligence`、`apps/core-app` 的 `typecheck:node`、`typecheck:web`、scoped `lint`、新增单测与密封回环集成测试、`translation-coverage.test.ts` 与 `git diff --check` 全绿；完成 **`workmac` 实机测试验证**及隔离打包态 Electron 冒烟（在无交互 `pnpm core:dev` 占用时独立采证，不以单测替代实机验收）。
- [ ] **性能验收**：冷启动增量 < 1 ms（特性关闭态）且零新增启动串行 `await`；10 分钟后台隐藏态无新增空闲 CPU/定时器漂移；SQLite 写队列无 `SQLITE_BUSY` 重试积压。
- [ ] **安全验收**：权限越权提权被拒绝（`PERMISSION_ESCALATION_FORBIDDEN`）；AI 尝试代批 `permission_approval` 被 fail-closed 拒绝；插件调用控制面通道被 `assertHostOwned` 拦截；`hopDepth` / 连续无人类轮数 / ping-pong 循环预算触发自动暂停；`privacy:inventory:verify` 通过、确认编排表不进入云同步且 Artifact/日志零明文凭据。
- [ ] **文档验收**：落地并同步 `docs/plan-prd/03-features/tuffer-session-orchestration-prd.md`、`docs/plan-prd/04-implementation/tuffer-session-orchestration-plan.md`、`docs/engineering/specs/main-process/session-orchestration-contracts.md`、`docs/engineering/specs/main-process/index.md` 与 `docs/plan-prd/TODO-AI.md`（收口阶段同步更新 `docs/INDEX.md`）。
- [ ] **回滚验收**：受 `betaFeatures.sessionOrchestration` 开关保护（默认关闭），关闭后即刻退回既有单会话交互，不破坏存量 `conversations` / `local_ai_cli_sessions` 数据读取；迁移脚本只做向后兼容增列与索引放宽（1:1 → 复合键），无不可逆删表。

### 7.2 兼容与退场策略

- **Feature Flag 渐进放量**：Phase 1 执行面修复（就地审批、复合键、锁、真实 steer、斩断套娃）默认直接生效以消除存量缺陷；Phase 2–3 的多会话编排总线与主 Tuffer 工作台挂在 `betaFeatures.sessionOrchestration` 开关下渐进灰度，待 `workmac` 实机验证稳定后再设为默认。
- **旧 `agent.delegate` 平滑退场**：Phase 2 保留 `agent.delegate` 工具 ID 作为薄兼容适配器，内部转发至 `TaskDAG` 引擎（自动获得上游数据传递与非阻塞能力）；待旧工作流/自动化全部迁至 `tuff_task_delegate` 并完成回归后，再移除旧 `executeDelegationPlan` 代码。
- **OmniPanel 兼容退场**：Phase 1C 将 `LocalAiCliModule` 内部执行器替换为调用 `CliAgentRuntimeHost` 门面，对外保持 `LocalAiCliEvents` 契约不变，避免 UI 断层。
