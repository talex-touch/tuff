# Session Orchestration Contracts (Main Process)

> Status: Active（Phase 0–3 实施中，主进程工程硬契约）
> 关联 PRD：[tuffer-session-orchestration-prd.md](../../../plan-prd/03-features/tuffer-session-orchestration-prd.md)
> 关联实施计划：[tuffer-session-orchestration-plan.md](../../../plan-prd/04-implementation/tuffer-session-orchestration-plan.md)
> 关联契约：[pi-provider-contracts.md](./pi-provider-contracts.md)、[agent-tool-gateway-contracts.md](./agent-tool-gateway-contracts.md)、[a2a-protocol-contracts.md](./a2a-protocol-contracts.md)、[database-write-contracts.md](./database-write-contracts.md)、[secret-vault-contracts.md](./secret-vault-contracts.md)

## 1. Scope / Trigger

以下任意修改必须遵守本契约：

- 修改 `packages/utils/types/session-orchestration.ts`、`packages/utils/types/ai-orchestrator.ts` 或 `packages/utils/transport/sdk/domains/session-orchestration.ts` 中的会话编排类型、权限偏序工具或 Typed Transport 事件。
- 新增或修改 `apps/core-app/src/main/modules/session-orchestration/` 下的控制面存储、Task DAG 引擎、Reactive Wakeup、Session Bus、Human Inbox、Whiteboard、Artifact Store 或 Budget Guard。
- 修改 `apps/core-app/src/main/modules/mcp-host/` 中的 per-session 内存作用域 Token 注册表（`session-token-registry.ts`）或 Orchestrator MCP 工具与自举资源（`orchestrator-mcp-tools.ts`、`tuff://orchestration/guide`）。
- 修改 `apps/core-app/src/main/modules/ai/`、`apps/core-app/src/main/modules/local-ai-cli/` 或 `apps/core-app/src/main/modules/conversation/workspace-runner.ts` 中涉及 Lead/Worker 执行器路由、`PiAgentRuntimeHost` 就地审批、`CliAgentRuntimeHost` 租约/池化/steer、以及 Orchestrator MCP 注入的代码。
- 修改 `apps/core-app/resources/db/migrations/0060_session_orchestration.sql`、`apps/core-app/src/main/db/schema.ts` 或 `docs/engineering/sensitive-data-inventory.json` 中与编排数据及 Local-Only 边界相关的定义。

## 2. Topology（所有权与信任边界）

```text
Renderer (Home / Rail / Human Inbox)            CoreApp Main Process (Host-Only)
  useSessionOrchestrationSdk ──IPC(host-only)─▶ SessionOrchestrationModule (L2 Control Plane)
                                                  ├── session-bus-service      (spawn/send/steer/read/transfer)
                                                  ├── task-dag-engine          (async DAG + upstream inject + wakeup)
                                                  ├── budget-guard             (hop/auto-turn/concurrency/ping-pong)
                                                  ├── human-inbox-service      (permission_approval vs human_question)
                                                  ├── artifact-store           (StreamSecretRedactor + 2MiB/256MiB LRU)
                                                  └── session-orchestration-store (scheduleDbWrite, Local-Only SQLite)
                                                            ▲
                                  per-session memory token  │  127.0.0.1 loopback + timingSafeEqual
                                                            ▼
  Managed Sessions (L3 Execution Plane) ──MCP──▶ mcp-host (Orchestrator MCP + tuff://orchestration/guide)
    ├── PiAgentRuntimeHost  (Lead default · inline toolGatewayModule.requestConfirmation)
    ├── CliAgentRuntimeHost (8 external CLIs · nativeSessionLeaseRegistry · real steer)
    ├── GitWorktreeManager  (first-class isolated worktrees)
    └── HerdrCore PTY       (terminal dual-view & exclusive handoff only)
```

### 硬边界

1. **Host-Only 传输治理**：所有 `session-orchestration/*` 主进程 handler 必须执行 `assertHostOwned` 拦截插件调用；新增跨进程通道必须走 Typed Transport Builder（`packages/utils/transport/sdk/domains/session-orchestration.ts`），严禁裸 `ipcMain` / `ipcRenderer` / `fetch` / `console.*`。
2. **默认关闭与非阻塞启动**：`betaFeatures.sessionOrchestration` 默认 `false`；关闭态不注入 Orchestrator MCP 工具、不改变既有单会话体验。`SessionOrchestrationModule.onInit` 必须在 CoreApp 启动关键路径保持 **0 个串行 `await`**，历史恢复与孤儿 worktree 清理异步延迟执行，且遵循 `IdleBudgetCoordinator`（隐藏/休眠态 0 Hz，禁止后台轮询）。
3. **单一执行面与会话租约**：8 类外部 CLI（`omp` / `codex` / `claude` / `antigravity` / `opencode` / `gemini` / `kiro` / `cursor`）统一经 `CliAgentRuntimeHost` 与共享驱动注册表运行，共享 `nativeSessionLeaseRegistry` 与 `(conversation_id, provider)` 复合唯一键；并发占用同一原生会话文件必须以 `NATIVE_SESSION_BUSY` fail-closed 拒绝。单轮取消或可恢复业务报错保留健康池化会话，仅进程崩溃、协议损坏或 15 分钟空闲超限时销毁重建。不支持协议级轮中插话的 driver 必须诚实上报 `supportsSteering: false`。
4. **Lead 默认执行策略（已确认决策）**：主 Tuffer（Lead）默认运行在内置 `PiAgentRuntimeHost`（`default-pi`），复用用户配置的 HTTP 或 `cli-config` 端点；用户在设置中显式配置时允许覆盖为指定外部 CLI（`profile:cli:*`），仍完全服从第 3 节调度器不变式。

## 3. 调度器决定执行器不变式（Scheduler-Decides-Executor）

严格延续 `AGENTS.md` 运行时红线，并将其扩展至全部多会话编排入口：

1. **显式 `executorProfileId` + 主进程权威标记**：
   - `tuff_session_spawn`、`tuff_task_delegate` 及 Lead 外部 CLI 覆盖必须显式传入目标 `executorProfileId`（`default-pi` 或 `profile:cli:<kind>`），由主进程查表并附加仅主进程可签发的 `markSchedulerProfileAuthority` 权限标记。
   - **禁止**仅根据 `model` 名称或 `provider` 字符串隐式拉起任何第三方 CLI 二进制（`codex`、`claude`、`omp`、`antigravity`、`opencode`、`gemini`、`kiro`、`cursor`）。
2. **内置 Pi 严格复用 `cli-config` 端点**：
   - 在 `default-pi`（或其他非对应调度器、未命名调度器）下使用 `codex`/`claude`/`omp` 模型时，仍仅通过 `providers/cli-config-provider.ts` 读取 `~/.codex/config.toml`、`~/.claude/settings.json`、`~/.omp/agent/models.yml` 复用 HTTP 端点（chunk provider 标记为 `codex-config` / `claude-config` / `omp-config`），绝不 spawn 外部 CLI 进程。
3. **禁止 `default-pi → pi-cli` 套娃派生**：
   - `PiAgentRuntimeHost` 在缺失 `workspace.providerId` 时，严禁隐式回退 `CLI_PROFILE_PROVIDER_MAP['default-pi'] = 'pi-cli'` 而每步推理 spawn 外部 `pi --print`。
   - 未显式指定 `providerId` 时，仅允许解析用户已配置的默认 HTTP / `cli-config` 模型；若均未配置，必须显式失败并返回可恢复错误码 `MODEL_PROVIDER_UNCONFIGURED`（仅当调用方显式指定 `pi-cli` 渠道时才可路由 `pi-cli`）。

## 4. 权限单调递减上限与就地审批契约

### 4.1 权限单调递减（Monotonic Permission Ceiling）

在 `packages/utils/types/session-orchestration.ts` 中定义严格全序权限等级：

```text
read-only (0)  <  review (1)  <  workspace-write (2)  <  full (3)
```

- 统一通过共享纯函数 `comparePermissionLevel(a, b)` 与 `clampPermissionCeiling(requested, callerCeiling)` 计算有效权限，禁止在各调用点散写字符串比对。
- **单调上限约束**：任意受管会话调用 `tuff_task_delegate`、`tuff_session_spawn`、`tuff_session_send` 或 `tuff_session_transfer` 时：
  - `callerCeiling` 只能从服务端验证后的作用域 Token 映射表中读取（绝不信任参数自报）。
  - 请求的目标权限或目标会话既有权限高于 `callerCeiling` 时，必须 fail-closed 拒绝并返回 `PERMISSION_ESCALATION_FORBIDDEN`（禁止静默降权放行跨权发送指令，也禁止提权创建子会话）。
  - 未显式传 `permissionMode` 派生子会话时，默认继承不超过 `callerCeiling` 的安全档位（默认向下收敛或等于 `callerCeiling`）。

### 4.2 `PiAgentRuntimeHost` 就地挂起审批

- 交互式 run 触发需确认工具时，`PiAgentRuntimeHost.handleToolRequest` 必须直接 `await toolGatewayModule.requestConfirmation({ tool, risk, summary, input, origin }, context.controller.signal)` 在当前 run 内原地挂起等待，与 `CliAgentRuntimeHost` 共用同一把审批门禁；**严禁**再通过抛出 `APPROVAL_REQUIRED` 销毁整个父 run 迫使用户批准后从第 1 轮重跑 LLM。
- 批准后原地执行工具并经 64 KiB `truncateForModel` 回传 worker；用户拒绝或确认界面不可用（`ToolConfirmationUnavailableError`）时绝不执行工具，向模型返回结构化 `isError` 结果并显式区分 `confirmation-denied` 与 `confirmation-unavailable`。
- 严格自动化/非交互策略中显式要求阻断的场景继续保持 fail-closed 契约不变。
- `UnifiedToolCatalog` 将 `tool-gateway` 中符合当前 surface 的工具桥接入 `PiAgentRuntimeHost` 时，所有调用仍须强制过 `toolGatewayModule.requestConfirmation` 门禁与 64 KiB 截断。
- **与 Secret Vault 隔离**：即使会话处于 `full` 权限上限，Secret Vault 授权策略（见 `secret-vault-contracts.md`）仍完全独立生效，绝不自动绕过 JIT 浮窗或 `tuff_vault_*` 确认。

## 5. Per-Session 内存作用域 Orchestrator MCP Token 契约

`apps/core-app/src/main/modules/mcp-host/session-token-registry.ts` 管理所有受管会话的编排接入凭据：

1. **纯内存短生命周期**：
   - 每个受管会话（无论内置 Pi 还是外部 CLI）启动执行时，主进程在内存 `Map` 中签发高熵随机 Bearer Token，绑定不可伪造的服务端上下文：
     `{ tokenHash/value, callerSessionId, callerRunId, runGroupId, permissionCeiling, hopDepth, issuedAt }`。
   - 会话结束、取消、崩溃或应用退出时**立即吊销并从内存删除**；重启后旧 Token 自动失效。
2. **零落盘、零钥匙串、零日志**：
   - 严禁写入 SQLite、普通 JSON、`localStorage`、日志文件、Artifact、Agent Card、渲染进程状态或 OS Keychain / `safeStorage`。
   - 仅通过回环注入配置传递给目标受管子进程，且禁止在错误消息或诊断日志中回显 Token 原文。
3. **回环监听与常量时间鉴权**：
   - Orchestrator MCP 仅绑定 `127.0.0.1`，所有请求在进入编排工具前必须通过基于 `crypto.timingSafeEqual` 的常量时间 Bearer 校验；缺失、未知或已吊销 Token 直接返回 HTTP `401`（`UNAUTHORIZED_SESSION_TOKEN`）。
4. **身份权威与工具可见性门控**：
   - 所有编排工具仅从服务端 Token 绑定读取 `callerSessionId` / `callerRunId` / `permissionCeiling` / `hopDepth`，忽略并拒绝调用方载荷中伪造身份字段。
   - Orchestrator MCP 工具集（`tuff_orch_capabilities`、`tuff_task_delegate`、`tuff_task_status`、`tuff_task_cancel`、`tuff_session_spawn`、`tuff_session_list`、`tuff_session_read`、`tuff_session_send`、`tuff_session_submit_output`、`tuff_session_transfer`、`tuff_worker_ask`、`tuff_question_withdraw`、`tuff_board_read`、`tuff_board_update`、`tuff_artifact_put`、`tuff_artifact_get`、`tuff_worktree_handoff`、`tuff_schedule_create`）与版本化只读自举资源 `tuff://orchestration/guide` **仅对持有合法 per-session Token 且 `betaFeatures.sessionOrchestration === true` 的连接可见**；外部通用 MCP 客户端默认不可见。

## 6. 非阻塞异步委派、DAG 上游注入与事件唤醒契约

1. **默认异步委派（Non-Blocking Delegation）**：
   - `tuff_task_delegate` 在 SQLite 持久化 `orchestration_tasks` 记录并创建隔离上下文子会话（不拷贝父会话原始历史），立即返回 `{ taskId, childSessionId, status: 'dispatched' | 'pending' }`；父会话随即正常结束当前 turn 并释放推理连接。
   - **禁止**在工具执行期内以 `Promise.all` 同步阻塞挂死父会话 turn 或持有外部 CLI 进程空等；旧 `agent.delegate` 兼容层同样下沉到异步 DAG 引擎。
   - 重复携带相同 `(callerSessionId, clientRequestId)` 的 `tuff_task_delegate` / `tuff_session_spawn` / `tuff_session_send` 请求必须幂等返回既有结果，杜绝重复拉起子会话。
2. **Task 状态机合法跃迁**：

| 当前状态 | 允许跃迁目标 | 约束说明 |
| --- | --- | --- |
| `pending` | `ready`, `cancelled`, `failed` | 仅当全部 `dependsOn` 进入 `completed` 时跃迁至 `ready`；上游失败/取消按 fail-closed 阻断下游 |
| `ready` | `dispatched`, `cancelled`, `failed` | 受 `maxConcurrentChildren` 并发槽位与 `budget-guard` 准入 |
| `dispatched` | `waiting_human`, `completed`, `failed`, `cancelled` | 关联唯一活跃 `latest_run_id` 与递增 `attempt_count` |
| `waiting_human` | `dispatched`, `cancelled`, `failed` | **与 running stale 超时时钟解耦**；仅收到合法回答或取消后退出 |
| `completed` / `failed` / `cancelled`（终态） | 无（`[]`） | 终态不可变；非法跃迁抛 `INVALID_TASK_TRANSITION` |

3. **上游结果显式注入**：
   - 当下游任务 `dependsOn` 全部 `completed` 进入 `ready` 时，控制面必须自动组装结构化上游输入 `{ upstreamTasks: [{ taskId, status, summary, structuredOutput, artifactIds }] }` 注入下游初始上下文，大体积输出仅传 `artifactId` + 摘要。
   - 若任务声明了 `outputSchema`，子会话必须调用 `tuff_session_submit_output({ json })` 并通过严格 JSON Schema 校验后方可完成；校验失败返回字段级错误路径供重试，不直接标为 `completed`。
4. **事件唤醒（Reactive Wakeup / Invocation Continuation）**：
   - 当被等待子任务进入终态（`completed` / `failed` / `cancelled`），或子任务发起 `tuff_worker_ask(target: 'parent')` 时，控制面持久化结构化回执并经 `budget-guard` 自动唤醒 `awaits_parent_session_id` 开启续接 turn。
   - **禁止轮询**：自举契约与工具说明明确禁止模型循环调用 `tuff_task_status` 轮询；`tuff_task_status` 仅用于唤醒后核验。
5. **级联中止与 Worktree 安全清理**：
   - `tuff_task_cancel` 必须级联中止所有后代任务与运行中的 dispatch、立即吊销关联 per-session Token；仅自动清理干净（无未提交改动）的临时 worktree，保留存在脏改动的 worktree 并回传显式状态。

## 7. `human_question` 与 `permission_approval` 严格隔离契约

Human Inbox（`orchestration_inbox_items`）必须对三类阻塞项实施**语义与通道硬隔离**：

| `kind` | 唯一来源 | 允许谁裁决 | 禁止行为 |
| --- | --- | --- | --- |
| `permission_approval` | `toolGatewayModule.requestConfirmation`（含 Secret Vault 独立门禁） | **仅限真实人类通过本机 CoreApp Host UI（`assertHostOwned`）** | **任何 AI / MCP 工具绝对无权审批、拒绝或伪造解决**；不暴露任何 MCP 写接口，任何越权尝试以 `APPROVAL_HUMAN_ONLY` fail-closed 拒绝。 |
| `human_question` | `tuff_worker_ask`（`target: 'human' \| 'parent'`） | `target: 'human'` 仅限本机人类 via Host UI；`target: 'parent'` 允许授权父协调者或人类回答 | 不得借提问回答绕过或提升目标会话的权限上限；问题经 `tuff_question_withdraw` 撤回或已解决后成为终态，迟到点击必须拒收（`QUESTION_ALREADY_RESOLVED` / `QUESTION_WITHDRAWN`）。 |
| `budget_escalation` | `budget-guard` 熔断器 | **仅限真实人类通过 Host UI `extendBudget`（`assertHostOwned`）** | 任何 Agent 不得自我扩容或重置循环预算计数器。 |

- **确认界面不可用语义**：当 `permission_approval` 无法展示主机审批界面（`ToolConfirmationUnavailableError`）时，任务必须 fail-closed 挂起在 `waiting_human` / `confirmation-unavailable`，绝不静默批准，也绝不伪报“用户拒绝”。
- **时钟解耦**：处于 `waiting_human` 状态的任务不得被运行期 stale/idle watchdog 误杀。

## 8. Local-Only SQLite 持久化、白板租约与 Artifact 脱敏/容量边界

### 8.1 Local-Only 与单写者 SQLite 契约

1. **强制 Local-Only（已确认决策）**：
   - `orchestration_tasks`、`orchestration_inbox_items`、`orchestration_board_items`、`orchestration_artifacts` 与磁盘目录 `userData/orchestration-artifacts/` **永久仅存本机（Local-Only）**，严禁接入 `/api/v1/sync/*` 云同步管线或同步 outbox；仅主对话 `conversations` 延续既有加密同步规则。
   - 上述表与目录必须在 `docs/engineering/sensitive-data-inventory.json` 登记并通过 `corepack pnpm privacy:inventory:verify`，且支持一键隐私清除与过期清理。
2. **单写者与手写迁移纪律（对齐 `database-write-contracts.md`）**：
   - 所有主进程写入必须经过 `scheduleDbWrite`（主库 `database.db`），严禁在 `scheduleDbWrite` 回调内嵌套 `withSqliteRetry`，严禁开启第二个写连接。
   - 手写迁移 `0060_session_orchestration.sql`（`_journal.json` 的 `when` 严格大于 `0059`）须保持幂等、向后兼容：
     - 将 `uniq_local_ai_cli_sessions_conversation` 放宽为 `uniq_local_ai_cli_sessions_conv_provider(conversation_id, provider) WHERE conversation_id IS NOT NULL`；
     - `conversation_workspaces` 增列均带安全默认值；
     - 为 `orchestration_tasks(parent_session_id, client_request_id) WHERE client_request_id IS NOT NULL` 建幂等唯一索引；
     - 为 `orchestration_board_items(claim_repo_branch)` 在活跃态建部分唯一索引，实施原子互斥写租约：若分支已被其他活跃任务占领，`tuff_board_update` 必须 fail-closed 返回 `BOARD_CLAIM_CONFLICT`（附当前持有者摘要），绝不静默覆盖。

### 8.2 Artifact 脱敏与硬容量边界

1. **受控目录与防路径穿越**：正文落盘限定在 `userData/orchestration-artifacts/`，ID 格式为 `art_<sha256前16位>_<rand>`，所有文件读写必须做 `realpath` 容器归属校验（禁止 `..` 与符号链接逃逸）。
2. **写入前强制脱敏**：
   - 任何写入 Artifact 的正文在落盘前、以及 `orchestration_inbox_items.payload_json` 与 `orchestration_board_items.summary` 在持久化前，**必须经过 `StreamSecretRedactor` 脱敏**，确保磁盘与工具返回值零明文凭据。
3. **三重容量硬上限**：
   - **单 Artifact 写入上限**：**≤ 2 MiB**（`2,097,152` 字节）；超限直接拒绝写入并返回 `ARTIFACT_TOO_LARGE`。
   - **总存储配额上限**：默认 **≤ 256 MiB**，超过配额时按确定性 LRU 策略淘汰已过期或最久未访问的非活跃产物，并同步清理元数据行。
   - **单次读取与工具返回上限**：**≤ 64 KiB**（`65,536` 字节 / `truncateForModel`），支持基于 UTF-16 `offset` + `maxChars` 分段续读，并在截断时附带显式截断提示。

## 9. 防失控硬预算与循环守卫（Hard Loop Budgets）

`apps/core-app/src/main/modules/session-orchestration/budget-guard.ts` 对全部自动触发动作（`tuff_task_delegate`、`tuff_session_spawn`、`tuff_session_send`、`invocation_continuation`）执行前置拦截：

| 维度 | 默认值 | 系统绝对硬上限 | 触顶动作 |
| --- | --- | --- | --- |
| `maxHopDepth` | `4` | `8`（配置不可突破） | 拒绝继续派生，返回 `BUDGET_EXCEEDED` |
| `maxAutoTurnsWithoutHuman` | `12`（按 `runGroupId` 累计） | 可配置但须有界 | 暂停自动唤醒，向 Human Inbox 写入 `budget_escalation`，等待人类显式调用 `extendBudget` |
| `maxConcurrentChildren` | `4`（单父会话并发子会话） | 对齐共享机器纪律 | 超出并发上限的 `ready` 任务排队等待槽位释放，禁止无界派生进程 |
| `pingPongGuard` | 连续 `3` 次无新产物/状态增量的 `A ↔ B` 互发 | 固定开启 | 立即熔断互发链路并返回 `PING_PONG_DETECTED`，上报 Human Inbox |
| `maxPooledSessions` / 空闲回收 | `8` 池化 CLI 会话 / `15 min` 空闲回收 | 内存有界 | 超限按 LRU 回收空闲会话，隐藏态由 `IdleBudgetCoordinator` 降至 0 Hz |

## 10. 错误码与拒收矩阵

| 场景 | 稳定错误码 | 行为约束 |
| --- | --- | --- |
| 越权提权派生或向高权限会话发送指令 | `PERMISSION_ESCALATION_FORBIDDEN` | fail-closed 拒绝，不创建会话、不投递消息 |
| 非人类 / MCP 尝试审批 `permission_approval` | `APPROVAL_HUMAN_ONLY` | fail-closed 拒绝，不改变确认状态、不执行工具 |
| `default-pi` 缺失可用 HTTP/`cli-config` 模型 | `MODEL_PROVIDER_UNCONFIGURED` | 显式失败并引导配置，绝不回退 spawn `pi --print` |
| 并发占用同一外部 CLI 原生会话文件 | `NATIVE_SESSION_BUSY` | `nativeSessionLeaseRegistry` fail-closed 拒收 |
| 缺失、错误或已吊销 per-session Token | `UNAUTHORIZED_SESSION_TOKEN`（HTTP `401`） | 不触达控制面工具，不回显 Token |
| 插件尝试调用宿主控制面通道 | `HOST_ONLY_CAPABILITY` | `assertHostOwned` 拦截 |
| 委派深度或连续无人类自动轮次触顶 | `BUDGET_EXCEEDED` | 熔断自动调度，写入 `budget_escalation` 待人工放行 |
| 双会话无增量往返超过 3 次 | `PING_PONG_DETECTED` | 立即终止互发循环并上报 Human Inbox |
| 白板活跃分支写租约冲突 | `BOARD_CLAIM_CONFLICT` | 返回当前持有任务与会话信息，拒绝覆盖 |
| Artifact 单文件超 2 MiB | `ARTIFACT_TOO_LARGE` | 拒绝写盘，不留残缺临时文件 |
| 非法 Task 状态跃迁或向终态续写 | `INVALID_TASK_TRANSITION` | fail-closed 拒收，保持原状态不变 |
| 回答已撤回或已解决的提问 | `QUESTION_WITHDRAWN` / `QUESTION_ALREADY_RESOLVED` | 拒收迟到回答，不重复唤醒 Worker |

## 11. 测试与验证契约

全部自动化测试必须密封隔离（动态端口 `0`、独占 `mkdtemp`、零 `sleep`、零外网、所有重型命令带 `nice -n 10`、严禁启动默认 profile 或占用 5173 端口的 Electron 实例）：

1. **Phase 0 契约与迁移验证**：`0060_session_orchestration.sql` 全链迁移 + 幂等性 + `(conversation_id, provider)` 复合唯一性 + `(parent_session_id, client_request_id)` 幂等唯一性 + 活跃 `claim_repo_branch` 冲突拒收 + `privacy:inventory:verify`。
2. **Phase 1 执行面验证**：`default-pi` 就地挂起审批（批准不重跑第 1 轮 LLM，拒绝/不可用 fail-closed）、零 `pi-cli` 套娃派生、`nativeSessionLeaseRegistry` 并发互斥、取消后热会话复用、ACP/Codex 真实 `steer` 与诚实 `supportsSteering: false`。
3. **Phase 2 控制面与回环集成验证**：`Lead(Pi) → T1(Claude + worktree) → T2(Codex dependsOn=[T1] + outputSchema) → Reactive Wakeup Lead` 全链路；`worker_ask` `waiting_human` 恢复与撤回；权限单调递减拒收；`APPROVAL_HUMAN_ONLY` 拒收；Token 常量时间 401 与即时吊销；Artifact 脱敏 + `2 MiB` / `64 KiB` / `256 MiB` 边界；`maxHopDepth` / `maxAutoTurnsWithoutHuman` / `pingPongGuard` 熔断。
4. **实机验收边界**：单测与密封回环测试不能替代实机验收；Phase 3 收口与去除 Beta 门控前必须在 **`workmac`** 完成真实多 CLI 编排与隔离打包态 Electron 冒烟验收。

### 固定验证命令

```bash
nice -n 10 pnpm --filter @talex-touch/utils typecheck
nice -n 10 pnpm --filter @talex-touch/tuff-intelligence typecheck
nice -n 10 pnpm --filter @talex-touch/core-app typecheck:node
nice -n 10 pnpm --filter @talex-touch/core-app exec vitest run src/main/db/ src/main/modules/session-orchestration/ src/main/modules/mcp-host/
nice -n 10 corepack pnpm privacy:inventory:verify
git diff --check
```

## 12. Wrong vs Correct

### 12.1 绝不凭模型/参数隐式拉起第三方 CLI 或让 `default-pi` 套娃派生 `pi-cli`

```ts
// Wrong: inferring CLI binary from model/provider name or falling back default-pi to pi-cli
const providerId = workspace?.providerId ?? CLI_PROFILE_PROVIDER_MAP[profile.id] // 'default-pi' -> 'pi-cli' spawns external pi!
if (model.includes('claude')) spawnExternalCli('claude', prompt)

// Correct: explicit Main-authorized executorProfileId only; default-pi resolves HTTP/cli-config or fails clearly
const executorProfile = resolveMainAuthorizedProfile(req.executorProfileId) // requires markSchedulerProfileAuthority
if (executorProfile.id === 'default-pi' && !resolvedHttpOrCliConfigModel) {
  throw new OrchestrationError('MODEL_PROVIDER_UNCONFIGURED', 'Configure a default HTTP or CLI-config endpoint.')
}
```

### 12.2 权限上限与调用方身份只认服务端内存 Token，绝不信工具参数自报

```ts
// Wrong: trusting caller identity / permission ceiling from model-supplied MCP tool arguments
async function handleSessionSend(args: { callerSessionId: string; permissionMode: SessionPermissionLevel }) {
  return sessionBus.send(args) // prompt injection can forge callerSessionId or escalate to 'full'!
}

// Correct: derive caller context solely from verified per-session memory token and enforce monotonic ceiling
async function handleSessionSend(args: SessionSendInput, tokenCtx: VerifiedSessionTokenContext) {
  const target = await sessionBus.getSession(args.sessionId)
  if (comparePermissionLevel(target.permissionCeiling, tokenCtx.permissionCeiling) > 0) {
    throw new OrchestrationError('PERMISSION_ESCALATION_FORBIDDEN', 'Target session exceeds caller ceiling.')
  }
  return sessionBus.sendAs(tokenCtx.callerSessionId, args)
}
```

### 12.3 异步委派 + 事件唤醒，禁止阻塞等待或轮询死循环

```ts
// Wrong: blocking parent turn in Promise.all or polling task status in a loop
const results = await Promise.all(children.map((child) => runChildToCompletion(child)))

// Correct: persist task + dispatch asynchronously, return immediately, and let DAG continuation wake parent
const { taskId, childSessionId, status } = await taskDagEngine.delegateAsync(tokenCtx, {
  objective,
  executorProfileId,
  dependsOn,
  clientRequestId
})
return { taskId, childSessionId, status } // parent finishes turn; reactive wakeup delivers terminal summary
```

### 12.4 `permission_approval` 严禁 AI 代批，与 `human_question` 彻底分离

```ts
// Wrong: allowing an orchestrator MCP tool to resolve any inbox item by id
async function mcpResolveInboxItem(itemId: string, decision: unknown) {
  return humanInboxService.resolve(itemId, decision) // lets an agent approve its own permission_approval!
}

// Correct: MCP can only answer parent-targeted human_question; permission_approval is host-UI human-only
async function mcpAnswerChildQuestion(tokenCtx: VerifiedSessionTokenContext, itemId: string, answer: QuestionAnswer) {
  const item = await humanInboxService.getOrThrow(itemId)
  if (item.kind !== 'human_question') {
    throw new OrchestrationError('APPROVAL_HUMAN_ONLY', 'Permission approvals and budget escalations require host human confirmation.')
  }
  return humanInboxService.answerAsParent(tokenCtx.callerSessionId, itemId, answer)
}
```
