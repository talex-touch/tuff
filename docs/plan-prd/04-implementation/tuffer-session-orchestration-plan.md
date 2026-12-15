# 工程实施计划：主 Tuffer 与统一会话编排控制面（Phase 0 – Phase 4）

> **状态**：已批准 · 实施中
> **落盘路径**：`docs/plan-prd/04-implementation/tuffer-session-orchestration-plan.md`
> **对应 PRD**：[`tuffer-session-orchestration-prd.md`](../03-features/tuffer-session-orchestration-prd.md)
> **关联主进程契约**：[`session-orchestration-contracts.md`](../../engineering/specs/main-process/session-orchestration-contracts.md)
> **日期**：2026-12-15
> **分支纪律（`AGENTS.md`）**：每个可独立交付切片均从 `origin/master` 切出 `task/<type>/<slug>` 分支，单独过门禁并通过 PR 合入 `master`；严禁把多个无关阶段混在同一个巨型 PR 中。

---

## 1. 阶段依赖图与里程碑总览

```mermaid
flowchart LR
    P0["Phase 0\n契约冻结与 Schema 迁移\n(1 PR)"]
    P1A["Phase 1A\nSession 复合键 + 租约 + 模型目录"]
    P1B["Phase 1B\nPi 就地审批 + 断套娃 + 工具收口"]
    P1C["Phase 1C\nACP Steer + Home 接线 + 收编 OmniPanel"]
    P2A["Phase 2A\nSession Control Plane 内核\n(DAG / Wakeup / Inbox / Board / Artifact)"]
    P2B["Phase 2B\nOrchestrator MCP 总线 + 自举 SKILL"]
    P2C["Phase 2C\n跨 CLI 编排回环集成验证"]
    P3A["Phase 3A\nTyped SDK + 前端 Composables"]
    P3B["Phase 3B\n主 Tuffer Home + Rail + Human Inbox UI"]
    P4["Phase 4 (后续迭代)\nA2A 跨机联邦 + Miko 语音双脑 + IM 通道"]

    P0 --> P1A
    P0 --> P1B
    P1A --> P1C
    P1B --> P1C
    P1C --> P2A
    P2A --> P2B
    P2B --> P2C
    P2B --> P3A
    P3A --> P3B
    P2C --> P3B
    P3B --> P4
```

| 阶段 | 核心交付目标 | 预计 PR 数 | 独立可验证价值 |
| --- | --- | --- | --- |
| **Phase 0** | 冻结共享 TypeScript 协议、Typed Transport 契约、SQLite `0060` 迁移与隐私清单（Local-Only 声明） | 1 PR | 零运行时回归，为并行开发锁定类型边界 |
| **Phase 1** | **执行面止血 & 5 栈收口**：修掉现有全部体感裂缝（审批毁父 run、假 steer、套娃、锁冲突、未接线） | 3 PR（1A/1B 可并行） | **立即改善当前单会话稳定度与体验**，不依赖新 UI |
| **Phase 2** | **L2 会话控制面 & Orchestrator MCP 总线**：异步委派、自动唤醒、对等通信、白板/产物、预算守卫 | 3 PR | 后端具备完整“主 Tuffer 调度多 CLI 协作”能力并通过真回环测试 |
| **Phase 3** | **主 Tuffer 交互面**：Home 重构为 Lead（默认内置 Pi + 可选外部 CLI 覆盖）+ Session/Board Rail + Human Inbox，同时 `HomePage.vue` 瘦身 ≤ 800 行，并完成 `workmac` 实机测试验证 | 2 PR | 端到端产品闭环，灰度开启 `betaFeatures.sessionOrchestration` |
| **Phase 4** | **生态延伸**：A2A 跨机/伴侣端联邦、Miko 双脑语音接入、飞书/微信 IM Inbox 桥接 | 独立子项目 | 形成个人多设备 + 多模态 Personal Agent 网络 |

---

## 2. Phase 0：协议契约冻结与 SQLite Schema 准备（1 PR）

> 建议分支：`task/feat/session-orchestration-contracts`

### 2.1 共享类型与协议层（`packages/utils` & `packages/tuff-intelligence`）

1. **修正运行时枚举**（`packages/utils/types/ai-orchestrator.ts`）：
   - 将 `AiRuntimeProviderId` 从单一 `'pi-core'` 扩展为：
     ```ts
     export type AiRuntimeProviderId =
       | 'pi-core'
       | 'cli-acp'
       | 'cli-codex-app-server'
       | 'cli-claude-stream'
       | 'a2a-remote'
     ```
2. **新增编排域类型**（`packages/utils/types/session-orchestration.ts`）：
   - `SessionPermissionLevel = 'read-only' | 'review' | 'workspace-write' | 'full'` + 严格偏序比较函数 `comparePermissionLevel` / `clampPermissionCeiling`。
   - `OrchestrationSessionRole = 'lead' | 'worker' | 'peer'`
   - `OrchestrationTaskStatus = 'pending' | 'ready' | 'dispatched' | 'waiting_human' | 'completed' | 'failed' | 'cancelled'`
   - `OrchestrationTaskRecord`、`OrchestrationInboxItem`、`OrchestrationBoardItem`、`OrchestrationArtifactMeta`、`OrchestrationBudgetPolicy`、`OrchestrationCapabilitiesSnapshot`。
3. **新增 Typed Transport SDK**（`packages/utils/transport/sdk/domains/session-orchestration.ts`）：
   - `SessionOrchestrationEvents`（全部用 typed builder，命名空间 `session-orchestration:*`）：
     - `getCapabilities` / `listSessions` / `spawnSession` / `sendSession` / `cancelTask` / `transferSession`
     - `listBoard` / `updateBoard` / `readArtifact`
     - `listInbox` / `answerInboxQuestion` / `withdrawInboxQuestion` / `extendBudget`
     - Push 推送：`push.sessionUpdated` / `push.taskUpdated` / `push.inboxUpdated` / `push.boardUpdated`
   - 导出 renderer hook `useSessionOrchestrationSdk`（`packages/utils/renderer/hooks/`）。
4. **新增 Beta Feature Flag**（`apps/core-app/src/shared/beta-features.ts`）：
   - 注册 `sessionOrchestration`（默认 `false`），供 Phase 2–3 控制面工具注入与新 UI 门控。

### 2.2 SQLite 手写迁移（遵循 `database-write-contracts.md`）

1. 新增 `apps/core-app/resources/db/migrations/0060_session_orchestration.sql` 并同步登记 `apps/core-app/resources/db/migrations/meta/_journal.json`（确保 `when` 严格大于 `0059`）：
   - 重建 `local_ai_cli_sessions` 索引：`DROP INDEX IF EXISTS uniq_local_ai_cli_sessions_conversation;` → `CREATE UNIQUE INDEX uniq_local_ai_cli_sessions_conv_provider ON local_ai_cli_sessions(conversation_id, provider) WHERE conversation_id IS NOT NULL;`
   - `ALTER TABLE conversation_workspaces` 增列（均带安全默认值）：`session_role TEXT NOT NULL DEFAULT 'peer'`、`parent_session_id TEXT`、`root_run_group_id TEXT`、`executor_kind TEXT`、`permission_ceiling TEXT NOT NULL DEFAULT 'review'`、`worktree_id TEXT`、`environment_id TEXT NOT NULL DEFAULT 'local'`。
   - `CREATE TABLE` 建 `orchestration_tasks`、`orchestration_inbox_items`、`orchestration_board_items`、`orchestration_artifacts` 及必要索引（含 `(parent_session_id, client_request_id)` 幂等唯一索引、活跃 `claim_repo_branch` 部分唯一索引）。全部新表与 Artifact 目录明确声明为 **Local-Only**，不接入云同步。
2. 同步 `apps/core-app/src/main/db/schema.ts` 与 `docs/engineering/sensitive-data-inventory.json`。

### 2.3 Phase 0 验证门禁
- `nice -n 10 pnpm --filter @talex-touch/utils typecheck`
- `nice -n 10 pnpm --filter @talex-touch/core-app typecheck:node`
- `nice -n 10 pnpm --filter @talex-touch/core-app exec vitest run src/main/db/`（新增迁移幂等性 & 复合键迁移单测）
- `nice -n 10 corepack pnpm privacy:inventory:verify`

---

## 3. Phase 1：执行面止血与 5 栈收口（3 个 PR，1A/1B 可并行）

### PR 1A：Session 复合键 + 租约锁 + 8 CLI 模型目录对齐
> 建议分支：`task/fix/cli-session-lease-and-catalog`

- **改动清单**：
  1. `apps/core-app/src/main/modules/local-ai-cli/session-store.ts`：
     - 所有按 `conversationId` 查/写原生会话的方法强制带 `provider` 维（保留旧签名薄兼容），匹配 `0060` 复合唯一索引；同一会话切 CLI 不再相互覆盖。
  2. `apps/core-app/src/main/modules/ai/cli-runtime/cli-agent-runtime-host.ts`：
     - 在 `execute()` 占用原生会话前统一申请 `nativeSessionLeaseRegistry.acquire(...)`，`finally` 释放；与 OmniPanel / `PiCliProvider` 彻底互斥防写坏 JSONL。
     - 修复错误/取消清理策略（`:2182-2269`）：区分「可复用取消/单轮业务报错」与「进程异常退出/协议损坏」，前者保持池化会话存活，消除冷重启抖动。
     - 清理 `:1798-1817` 冗余 `loadSession` 死分支。
  3. `apps/core-app/src/main/modules/ai/ai-orchestrator-store.ts`：
     - 根据 `CLI_DRIVER_REGISTRY` 写入真实 `runtimeProvider`，不再对所有 profile 硬编码 `'pi-core'`；外部 CLI profile 不再种子化被丢弃的 19 个 Pi `allowedToolIds` 与 `systemPrompt`。
  4. `apps/core-app/src/main/modules/ai/intelligence-config.ts` & `native-session-discovery.ts`：
     - 补齐 `antigravity` / `opencode` / `gemini` / `kiro` / `cursor` 5 个外部 CLI 的默认 provider 种子与会话发现注册表条目。
- **验收测试**：
  - 同一会话 `claude` ↔ `codex` 切换后双原生指针均保留；
  - `CliAgentRuntimeHost` 与 `LocalAiCliModule` 同会话并发触发 `NATIVE_SESSION_BUSY` fail-closed；
  - 取消单轮运行后下轮复用热会话进程（零重复 spawn）。

### PR 1B：`PiAgentRuntimeHost` 就地审批 + 斩断套娃 + 工具注册表收敛
> 建议分支：`task/fix/pi-inline-approval-and-tool-unify`

- **改动清单**：
  1. `apps/core-app/src/main/modules/ai/pi-agent-runtime-host.ts` & `pi-agent-runtime-worker.ts`：
     - **就地挂起审批**：在 `handleToolRequest` 中，当工具需人工审批时直接 `await toolGatewayModule.requestConfirmation({ tool, risk, summary, input, origin }, context.controller.signal)`，批准后原地执行工具并将结果回传 worker，拒绝或确认界面不可用时返回结构化 `isError` 文本结果给模型；**不再抛 `APPROVAL_REQUIRED` 销毁父 run**（严格自动化策略仍保持既有 fail-closed 契约）。
     - **斩断套娃**：移除 `:946-950` 中 `default-pi → pi-cli` 的隐式回退；当非 Home 场景未指定 `providerId` 时，按用户默认已配置的 HTTP/`cli-config` 模型解析，否则显式失败 `MODEL_PROVIDER_UNCONFIGURED`（带可恢复引导）。
  2. `apps/core-app/src/main/modules/tool-gateway/tool-registry.ts` + `apps/core-app/src/main/modules/ai/agents/tool-registry.ts`：
     - 建立统一工具适配器桥（`UnifiedToolCatalog`），使 `PiAgentRuntimeHost` 能安全消费 `tool-gateway` 中符合当前 surface 的工具（如 `tuff_herdr_*`、`tuff_list_features`、`tuff_invoke_feature`、`tuff_vault_*`），统一经过同一 `toolGatewayModule.requestConfirmation` 门禁与 64 KiB 截断。
     - 删除死代码 `apps/core-app/src/main/modules/ai/agents/builtin/{file,search,data,workflow}-agent.ts` 及其无效注册，修正 `agentManager.getTaskStatus()` 对未知/失败任务误报 `'completed'` 的 bug。
- **验收测试**：
  - `default-pi` 在 workspace 模式下调用高危工具触发确认卡 → 批准后在同一 run 原地完成（LLM 请求计数不重跑第 1 轮）；拒绝后模型收到结构化拒绝信息且 run 正常收尾；
  - 无 `providerId` 的自动化任务不再 spawn 外部 `pi` 二进制。

### PR 1C：真实 ACP `steer` + Home 外部 CLI 接线 + 收编 OmniPanel 重复执行栈
> 建议分支：`task/feat/cli-steer-and-execution-consolidation`

- **改动清单**：
  1. `packages/tuff-intelligence/src/acp/{acp-client,codex-app-server-client,claude-stream-client}.ts` + `apps/core-app/src/main/modules/ai/cli-runtime/cli-agent-runtime-host.ts` + `ai-cli-orchestrator.ts`：
     - 在 `ExtendedCliRuntimeSession` 新增可选 `steer(items)` 接口；为支持 steering 的协议（ACP `_meta.steering.supported` / Codex `app-server` turn steer）落地真实实现；不支持的 driver 一律上报 `supportsSteering: false`。
     - `AiCliOrchestrator.syncRunSteers` 根据活跃 run 归属正确分发到 `cliRuntimeHost.syncSteers` 或 `runtimeHost.syncSteers`。
  2. `apps/core-app/src/main/modules/conversation/workspace-runner.ts`：
     - 正式向 `aiCliOrchestrator.executeWorkspace` 透传经过策略校验的 `metadata: { bridgeTuffMcp, worktree, claudePermissionMode }`（`bridgeTuffMcp` 受 `betaFeatures.sessionOrchestration` 或用户显式开关控制，默认 fail-closed）。
  3. 收编重复执行栈：
     - `apps/core-app/src/main/modules/local-ai-cli/index.ts`：将重复的 `runAcpTask` / `runClaudeSdkTask` / `codex app-server` 执行分支收口为调用 `CliAgentRuntimeHost`（保持 `LocalAiCliEvents` IPC 协议不变），删除重复的 `executable-resolver` 与 `provider-registry` 漂移参数。
     - `apps/core-app/src/main/modules/ai/providers/pi-cli-provider.ts`：删除已由 `CliAgentRuntimeHost` 接管的遗留单次 `omp`/`codex`/`claude` CLI spawn 分支，只保留 `cli-config-provider` HTTP 复用与 `pi` Home Chat 路径。
     - 删除未使用的孤立目录 `packages/tuff-intelligence/src/runtime/`（或标记迁移清退，确保零死代码负担）。
- **验收测试**：
  - ACP 会话中发送 steer 消息真实到达运行中的外部 CLI 会话；不支持的 CLI 前端不再伪显示 steer；
  - Home 外部 CLI 开启 worktree 后真实在隔离分支执行并产出 diff；
  - OmniPanel 现有测试套在底层切换至 `CliAgentRuntimeHost` 后全量通过。

---

## 4. Phase 2：Tuff Session Control Plane 与 Orchestrator MCP 总线（3 个 PR）

### PR 2A：Session Control Plane 核心服务
> 建议分支：`task/feat/session-control-plane-core`

- **新建模块**：`apps/core-app/src/main/modules/session-orchestration/`
  - `session-orchestration-store.ts`：基于 `scheduleDbWrite` 的 Local-Only Task / Inbox / Board / Artifact 持久化访问层。
  - `artifact-store.ts`：SHA-256 内容寻址落盘（`userData/orchestration-artifacts/`）、写入前经 `StreamSecretRedactor` 脱敏、单文件 2 MiB & 总容量 256 MiB LRU 配额治理、分段 UTF-16 读取（单次 ≤ 64 KiB）。
  - `budget-guard.ts`：实现 `maxHopDepth`、`maxAutoTurnsWithoutHuman`、`maxConcurrentChildren`、`pingPongGuard` 与 `extendBudget` 人工放行。
  - `human-inbox-service.ts`：统一聚合 `toolGatewayModule.requestConfirmation` 挂起项与 `worker_ask` 阻塞提问；支持 `answer`、`withdraw`、超时/窗口不可用 fail-closed 转 `waiting_human`（与 running stale 超时分离）。
  - `task-dag-engine.ts`：
    - 维护 Task 状态机（`pending → ready → dispatched → waiting_human → completed/failed/cancelled`）。
    - **上游结果注入**：当 `dependsOn` 全部 `completed`，组装 `{ upstreamTasks: [{ taskId, summary, structuredOutput, artifactIds }] }` 注入下游目标。
    - **Reactive Wakeup / Invocation Continuation**：监听 Dispatch 终态与 `worker_ask(target='parent')` 事件，自动向 `awaitsParentSessionId` 投递结构化回执并唤醒父会话（过 `budget-guard` 守卫）。
  - `session-bus-service.ts`：
    - 实现 `spawnSession`、`listSessions`、`readSession`、`sendSession`（`auto`/`queue`/`steer`/`restart` + `outputSchema` 校验闭环）、`transferSession`（`fork` / `merge_back`）。
    - 强制执行**权限单调递减校验**与 **`AGENTS.md` 调度器决定执行器校验**。
  - `index.ts`：`SessionOrchestrationModule` 注册至 `apps/core-app/src/main/index.ts`（非阻塞 `onInit`，零启动串行 `await`，遵循 `IdleBudgetCoordinator`）。

### PR 2B：升级 `mcp-host` 为 Tuff Orchestrator MCP + 自举 `SKILL.md`
> 建议分支：`task/feat/orchestrator-mcp-bus`

- **改动清单**：
  1. `apps/core-app/src/main/modules/mcp-host/session-token-registry.ts`（新建）：
     - 为每个受管会话签发仅存内存的短生命周期回环 Bearer Token，映射 `{ callerSessionId, callerRunId, permissionCeiling, hopDepth, runGroupId }`，会话结束/中止立即吊销；常量时间校验（`timingSafeEqual`）。
  2. `apps/core-app/src/main/modules/mcp-host/orchestrator-mcp-tools.ts`（新建）：
     - 注册 PRD §2.3.3 定义的 13 个编排原语（仅对持有合法会话作用域 Token 且 `betaFeatures.sessionOrchestration === true` 的连接可见；外部通用 MCP 客户端默认看不到内部会话编排工具，除非用户显式开启）。
     - `tuff_session_submit_output` 接入严格 JSON Schema 校验；失败返回精确路径错误引导模型重交。
  3. `apps/core-app/src/main/modules/session-orchestration/orchestration-skill-doc.ts`（新建）：
     - 生成版本化自举 `SKILL.md`（暴露为 MCP Resource `tuff://orchestration/guide`），包含异步委派纪律、白板/Artifact 规范、禁止轮询约束与 `worker_ask` 规则。
  4. `apps/core-app/src/main/modules/ai/ai-cli-orchestrator.ts`：
     - 启动受管会话时（`PiAgentRuntimeHost` 与 `CliAgentRuntimeHost` 均适用），若开启 `sessionOrchestration`，自动注入回环 Orchestrator MCP URL + 该会话专属内存 Token。
     - 将旧 `agent.delegate` 工具内部改造为调用 `taskDagEngine` 的薄兼容层，消除阻塞 `Promise.all` 与依赖断流。

### PR 2C：跨执行器回环集成验收套件
> 建议分支：`task/test/session-orchestration-interop`

- **密封集成测试矩阵**（零外网、动态端口 `0`、假驱动 + 真实 `mcp-host` + 真实 `SQLite` + 真实 `GitWorktreeManager` 临时 repo）：
  1. **跨 CLI 异步接力**：`Lead(Pi) → T1(Claude + worktree) → T2(Codex dependsOn=[T1] + outputSchema) → 自动唤醒 Lead` 全链路（验证上游 Artifact + 摘要正确注入 T2、T2 校验 JSON Schema、Lead 零阻塞被自动唤醒）。
  2. **阻塞提问恢复**：Worker 调 `tuff_worker_ask(target='human')` → 进入 `waiting_human`（不受 running timeout 杀掉）→ Inbox 回答 → Worker 解除阻塞完成；以及 `tuff_question_withdraw` 撤回后点击无效。
  3. **对等会话互操作**：`session_send(mode='steer')`、`session_read` 分页、`session_transfer(fork / merge_back)`、`claimRepoBranch` 白板冲突拒收。
  4. **安全与预算红线**：低权限会话尝试向高权限会话发送/派生返回 `PERMISSION_ESCALATION_FORBIDDEN`；尝试代批 `permission_approval` 被拒绝；超过 `maxHopDepth` / `pingPongGuard` 自动熔断进 Inbox；重复 `clientRequestId` 幂等不重复 spawn。

---

## 5. Phase 3：主 Tuffer 交互面与 Home 瘦身（2 个 PR）

### PR 3A：Renderer 状态层与 Transport 清理
> 建议分支：`task/feat/session-orchestration-renderer-state`

- **改动清单**：
  1. 新建 `apps/core-app/src/renderer/src/modules/orchestration/useSessionOrchestration.ts`（订阅 `SessionOrchestrationEvents.push.*`，管理会话列表、Task DAG 投影、白板条目、产物拉取）。
  2. 新建 `apps/core-app/src/renderer/src/modules/orchestration/useHumanInbox.ts`（聚合权限审批与 `worker_ask` 阻塞提问，提供未读角标计数与快捷响应）。
  3. 清理 `apps/core-app/src/renderer/src/modules/conversation/useAgentWorkspace.ts:151-168` 与 `HomePage.vue:102-105` 中手工重复声明的 raw event，统一消费 `@talex-touch/utils/transport/sdk`。

### PR 3B：主 Tuffer Home 工作台 + Session & Board Rail + Human Inbox UI
> 建议分支：`task/feat/tuffer-home-orchestration-ui`

- **改动清单**：
  1. **主 Tuffer 入口重构**（`HomePage.vue`、`HomeSchedulerRow.vue`、`HomeEmptyHead.vue`、`HomePet.vue`）：
     - `betaFeatures.sessionOrchestration` 开启时，默认以「主 Tuffer（Miko，默认内置 Pi，支持设置内显式外部 CLI 覆盖）」作为 Lead 对话面；底部胶囊区展示当前主线活跃子会话胶囊（含 Miko 实时状态联动），同时保留「新建直连执行器会话」入口。
     - 借本次重构将 `HomePage.vue` 从 `1,733` 行重新拆解收口至 **`<= 800` 行**（独立抽出 `HomeOrchestrationRail.vue`、`HomeHumanInboxDrawer.vue`、`HomeWorktreeBadge.vue`）。
  2. **Session & Board Rail**（`apps/core-app/src/renderer/src/views/base/home/orchestration/`）：
     - 实时呈现每个子会话的五态徽章（`idle` / `working` / `waiting_human` / `completed` / `failed`）、绑定执行器、Worktree 分支与 Diff 入口、协作白板进度卡、Artifact 展开预览；提供一键 `Steer`、`Handoff to Herdr PTY`、`Cancel`、`Merge Back` 操作。
     - 加载态统一使用 `TxRowSkeleton` / `TxSkeleton` + `useDeferredLoading`，后台窗口隐藏时停止全部非必要动画（对齐 3.0 Phase 3）。
  3. **Human Inbox 抽屉/浮层**（`HomeHumanInboxDrawer.vue`）：
     - 分区展示「高危权限确认（严禁 AI 代批）」与「Agent 方案提问（支持单选/多选选项直点 + 补充文本）」，每张卡带来源会话跳转链接。
  4. **i18n 与设置开关**：
     - 同步补齐 `en-US.json` 与 `zh-CN.json` 全部词条并通过 `translation-coverage.test.ts`；在 Settings → Labs/AI 增加 `sessionOrchestration` 实验开关、Lead 执行器覆盖选项（默认内置 Pi / 可选外部 CLI）与预算配置项。
- **验收**：`typecheck:web` + 组件单测（`HomeOrchestrationRail.test.ts`, `HomeHumanInboxDrawer.test.ts`, `HomePage.external-cli.test.ts`）+ **`workmac` 实机测试验证**及隔离打包态 Electron 视觉/交互冒烟（遵循 `AGENTS.md` Shared-machine discipline，在用户无 `pnpm core:dev` 占用时单实例采证并即用即关）。

---

## 6. Phase 4：跨机联邦、Miko 语音双脑与多端触达（后续独立立项）

> 严格放在 Phase 3 稳定之后，每个子项独立立项验收，不阻塞核心桌面编排交付：

1. **A2A 跨机 / 伴侣端联邦**：
   - 将 `apps/core-app/src/main/modules/a2a-host/` 从仅执行 7 个静态本地工具升级为桥接 `SessionOrchestrationModule`（受单独开关与显式技能授权控制）；
   - 启用 `@talex-touch/tuff-intelligence/a2a` 的 `A2AClient` 作为 `environmentId !== 'local'` 的出站执行传输层，支持“本机主 Tuffer 调度另一台电脑/服务器上的编码会话”，凭据交接沿用 Secret Vault `input-required` 契约。
2. **Miko 语音双脑接入 L1**：
   - 按 `dessa-moshi-stepaudio-realtime-speech-survey-2026-10-25.md` 结论，将本地语音双脑管线（声学外脑 Moshi/Dessa + 认知内脑 Sherpa-ASR）作为 L1 语音适配器挂到主 Tuffer：用户口头下达任务 → 主 Tuffer 异步派给后台编码会话 → 会话完成/阻塞时由声学外脑主动口头播报或通过语音确认 `worker_ask`。
3. **可选 IM 渠道桥接（参考 SuperHive）**：
   - 将 `HumanInboxService` 的 `human_question` 卡片与最终回执通过可选机器人适配器推送到飞书/微信，手机点选后经鉴权回调 `answerInboxQuestion` 唤醒本机子会话（`permission_approval` 高危本地写/执行与 Secret Vault 仍默认限定本机桌面确认，禁止远端静默放行）。

---

## 7. 关键技术风险与缓解矩阵

| 风险项 | 触发场景 | 缓解与兜底措施 |
| --- | --- | --- |
| **外部 CLI 协议版本漂移** | Claude Code / Codex / Antigravity / OMP 升级导致 ACP/Stream-JSON 字段变化 | 所有协议解析集中在 `packages/tuff-intelligence/src/acp/` 单点维护；版本不匹配时记录诊断并优雅降级，不崩溃宿主；引导契约走动态自举 `SKILL.md`。 |
| **多子会话并行拖慢本机** | 同时拉起 4+ 个编码 CLI + 构建/测试压垮用户正在使用的电脑 | 默认 `maxConcurrentChildren = 4`；重型任务沿用 `AGENTS.md` 共享机器纪律（`nice -n 10`）；Artifact 限流与空闲 15 分钟池回收；`IdleBudgetCoordinator` 休眠降频。 |
| **Agent 间失控互发/死循环** | 两个会话反复 `session_send` 或无上限派生子任务烧干额度 | `budget-guard.ts` 强制校验 `maxHopDepth` / `maxAutoTurnsWithoutHuman` / `pingPongGuard`，触顶即熔断进 Human Inbox 等人工放行。 |
| **权限越权或提示词注入** | 外部不可信文本诱骗子会话通过 MCP 调高权限会话或自我审批 | 服务端仅从内存作用域 Token 读取调用方身份与权限上限，执行单调递减校验；`permission_approval` 与 `human_question` 物理分表、前者不暴露任何 MCP 写接口。 |
| **存量会话/SQLite 迁移失败** | 旧库中存在异常重复记录导致迁移索引创建失败 | `0060` 迁移仅将 `conversationId` 唯一约束**放宽**为 `(conversationId, provider)` 复合唯一约束，数学上恒为原约束超集，不会因历史数据冲突失败；新增表均为独立 `CREATE TABLE IF NOT EXISTS`。 |
| **OmniPanel 收编引起回归** | 切走 `LocalAiCliModule` 自建执行器后影响快捷终端或老面板 | PR 1C 保留 `LocalAiCliEvents` 传输契约不变，补齐 OmniPanel 专项回归测试，先保留 1 个版本灰度观察再清理旧代码。 |

---

## 8. 已确认架构决策与启动路线（2026-12-15 批准）

以下 3 项架构决策已全部确认并生效，指导当前并行推进与收口验收：

1. **主 Tuffer 默认执行模型策略（已确认）**：主 Tuffer（Lead）默认运行在内置 `PiAgentRuntimeHost`（复用用户首选 HTTP 模型或 `cli-config` 端点），同时在设置中提供可选的外部 CLI 覆盖项（允许显式指定某个 `profile:cli:*` 作为 Lead 执行器，仍严守调度器决定执行器不变式）。
2. **控制面数据仅存本机（已确认 · Local-Only）**：`orchestration_tasks` / `orchestration_inbox_items` / `orchestration_board_items` / `orchestration_artifacts` 与 `userData/orchestration-artifacts/` **强制仅存本机（Local-Only）**，绝不参与云同步；仅主对话消息 `conversations` 按现有规则走加密云同步。
3. **执行路线与实机验证（已确认）**：基于 `origin/master` 切出独立任务分支推进文档落盘与 **Phase 0 – Phase 3 全量并行实施**（Wave 1：文档 + Phase 0 契约/迁移 + Phase 1A/1B/1C 执行面收口；Wave 2：Phase 2 控制面与 Orchestrator MCP + 密封集成测试；Wave 3：Phase 3 Renderer 状态层与主 Tuffer UI 瘦身），收口阶段在 **`workmac` 执行完整实机测试验证**后再推进合入与灰度放量。
