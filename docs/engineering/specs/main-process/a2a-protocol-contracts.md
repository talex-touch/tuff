# A2A Protocol & Host Contracts

> Status: Phase 1 Landed（共享 SDK 与 `a2a-host` 主进程模块及密封测试已落地；Phase 2 渲染层设置页与启动挂载待接入）
> 关联 PRD：[personal-agent-interop-prd.md](../../../plan-prd/03-features/personal-agent-interop-prd.md)
> 关联契约：[agent-tool-gateway-contracts.md](./agent-tool-gateway-contracts.md)（后续 Phase 2 联动规划中的 `secret-vault-contracts.md`）

## 1. Scope / Trigger

以下任意修改必须遵守本契约：

- 修改 `packages/tuff-intelligence/src/a2a/` 下的协议类型、运行时校验、状态机守卫、`A2AClient` 或 `startA2AServer`。
- 修改 `apps/core-app/src/main/modules/a2a-host/` 下的 Agent Card 构造、技能白名单、任务执行器、凭据存储或监听生命周期。
- 修改 Tuff / Tuffer 通过 A2A 与外部 Personal Agent（含 OpenClaw）互通时的鉴权、审批流转或 `input-required` 交接语义。

## 2. Topology（所有权与信任边界）

```text
External Personal Agent / Tuffer            CoreApp Main Process (Host-Only)
  OpenClaw / A2AClient ──GET──▶ /.well-known/agent-card.json (or /agent.json)
                       ──POST─▶ /a2a (127.0.0.1 + timing-safe Bearer + 256 KiB cap)
                                  │  (JSON-RPC 2.0 unary + SSE tasks/sendSubscribe)
                                  ▼
                                a2a-host (A2AHostModule)
                                  ├── a2a-host-card     (hand-written skill catalog + 4-protocol metadata)
                                  ├── a2a-host-executor (intent parse -> input-required / shared gate)
                                  │     ├── toolGatewayModule.requestConfirmation (ONE shared gate)
                                  │     ├── ToolRegistry (read/write/execute backing tools)
                                  │     └── listEnabledLocalSkills / active imported SKILL.md
                                  ├── secure-store.ts   (local-secret AES-256-GCM; NEVER safeStorage)
                                  └── StorageModule     (non-secret settings only: enabled, port, skills)
```

### 硬边界

1. **单一共享协议内核**：A2A wire 类型、校验器、状态机、客户端与服务端位于 `packages/tuff-intelligence/src/a2a/`（通过 `@talex-touch/tuff-intelligence` 与 `@talex-touch/tuff-intelligence/a2a` 导出），Tuff 与 Tuffer 必须共用，禁止在应用层私自复制协议实现。
2. **一套审批门禁，绝不分叉**：外部 A2A 任务与本地代理、MCP Host 共用 `toolGatewayModule.requestConfirmation`，禁止绕过门禁直接调用 `ToolRegistry` 或在审批界面不可用时静默放行。
3. **默认关闭（Off means off）**：`DEFAULT_A2A_HOST_SETTINGS.enabled === false`；关闭态不监听端口、不签发 Token。写/执行类技能默认 `defaultEnabled: false`。
4. **调度器不变式**：严格遵守 `AGENTS.md` “The scheduler decides the executor”；`a2a-host` 只调度显式声明的本地宿主技能，不得更改或绕过 `PiCliProvider` 调度器策略。

## 3. Agent Card 与四协议栈发现契约

### 3.1 发现路径与回退

- 服务端同时响应 `GET /.well-known/agent-card.json`（A2A v0.3+/1.0 标准）与 `GET /.well-known/agent.json`（v0.2 兼容别名），匹配时剥离查询参数（`pathname` 精确匹配）；非 `GET` 返回 `405`。
- `A2AClient.discoverAgentCard()` 先请求 `/.well-known/agent-card.json`，仅在收到 HTTP `404` 或 `405` 时回退 `/.well-known/agent.json`，并用 `validateA2AAgentCard` 校验响应结构及 `card.url` 协议安全性。

### 3.2 Agent Card 结构与脱敏硬规则

- 必须声明 `capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: true }` 与 `authentication: { schemes: ['Bearer'] }`。
- `skills[]` 来自手工维护的 `A2A_HOST_SKILL_SPECS`，按请求实时过滤：仅列出当前启用且底层工具实际存在的技能。UI-only 工具（chart/form/widget）、Tuff 客户端侧 MCP 代理与任何返回密钥明文的能力按构造排除。
- `metadata.interop` 声明四协议栈发现信息：
  - `protocolStack: ['mcp', 'acp', 'a2a', 'agent-skills']`
  - `mcp: { enabled, endpoint, transport: 'streamable-http' }` — 仅暴露回环 URL（`mcpHostModule.getActiveServerConfig()?.url ?? null`），**严禁包含 MCP Bearer Token**。
  - `acp: { supported: true, transport: 'stdio-jsonrpc', role: 'host-client' }`
  - `agentSkills: { spec: 'SKILL.md', discoverySkillId: 'tuff.skills.catalog' }`
  - `secretHandoff: { mode: 'input-required', plaintextExposure: 'forbidden' }`
- **零泄密不变式**：Agent Card 任何字段均不得出现 A2A Bearer Token、MCP Token、业务密钥或用户本机私有目录绝对路径。

## 4. 任务状态机与 `input-required` 契约

### 4.1 合法跃迁白名单（`A2A_ALLOWED_TASK_TRANSITIONS`）

| 当前状态 | 允许跃迁目标 | 拒绝语义 |
| --- | --- | --- |
| `submitted` | `working`, `input-required`, `completed`, `failed`, `canceled` | 其他目标抛 `-32006` |
| `working` | `working`, `input-required`, `completed`, `failed`, `canceled` | 回退 `submitted` 抛 `-32006` |
| `input-required` | `working`, `failed`, `canceled` | 跳过 `working` 直达 `completed` 或回退 `submitted` 抛 `-32006` |
| `completed`（终态） | 无（`[]`） | 任意跃迁、追加 Artifact 或继续 `tasks/send` 抛 `-32006`；`tasks/cancel` 抛 `-32002` |
| `failed`（终态） | 无（`[]`） | 任意跃迁、追加 Artifact 或继续 `tasks/send` 抛 `-32006`；`tasks/cancel` 抛 `-32002` |
| `canceled`（终态） | 无（`[]`） | 任意跃迁、追加 Artifact 或继续 `tasks/send` 抛 `-32006`；`tasks/cancel` 抛 `-32002` |

### 4.2 `input-required` 暂停与恢复语义

任务仅在 `input-required` 状态允许调用方携带同一 `task.id` 通过 `tasks/send` 或 `tasks/sendSubscribe` 恢复；恢复后必须先进入 `working` 再执行后续动作。`a2a-host` 定义四类结构化 `data` 原因码：

| `reason` | 触发条件 | 恢复方式 |
| --- | --- | --- |
| `skill-required` | 消息中未提供有效 `skill` 标识 | 补充 `{ skill, arguments }` 恢复任务 |
| `missing-input` | 缺少技能声明的必填参数（附带 `missingFields[]`） | 补充缺失字段恢复任务；校验前不触发审批窗 |
| `confirmation-unavailable` | `toolGatewayModule.requestConfirmation` 抛出 `ToolConfirmationUnavailableError` | 用户打开 Tuff 审批界面后用同一 `task.id` 恢复；绝不静默批准，也绝不伪报“用户拒绝” |
| `secret-input-required` | 任务携带 `secretRef`（匹配 `^[A-Z][A-Z0-9_]{1,63}$`）且宿主侧 `isSecretAvailable(keyName)` 返回非 `true`（默认 fail-closed `false`，禁止信任调用方载荷伪造已就绪标记） | 引导用户在 Tuff 本地 Vault 完成注入（`handoff: 'tuff-local-vault'`，`plaintextInChatForbidden: true`） |

### 4.3 流式传输（`tasks/sendSubscribe`）与取消

- 服务端先校验鉴权、请求体上限、JSON-RPC 信封、参数与任务状态前置条件，通过后才下发 `Content-Type: text/event-stream; charset=utf-8`。
- 每个状态变更或 Artifact 产出封装为单帧 `data: {"jsonrpc":"2.0","id":<id>,"result":<A2AStreamEvent>}\n\n`。
- 客户端取消 `AbortSignal`、超时或断开连接时立即触发服务端 `taskController.abort()` 并释放订阅者与底层 reader；`tasks/cancel` 立即中止进行中的执行器并推送终态 `canceled` 事件。

## 5. 安全与鉴权不变式

1. **回环监听与客户端 URL 白名单**：
   - `startA2AServer` 默认绑定 `127.0.0.1`。
   - `assertValidA2AUrl` 仅允许 `https:` 或回环 `http:`（`127.0.0.1`、`localhost`、`::1`），禁止非回环明文 `http:`、内嵌 `user:pass@` 凭据与 `file:`/`javascript:`/`data:` 等非 HTTP 协议。
2. **常量时间 Bearer 鉴权**：
   - `POST /a2a` 在读取请求体之前执行 `verifyBearerAuth`（基于 `crypto.timingSafeEqual`）。
   - 服务端 Token 为空字符串时启动即拒绝；比对空预期 Token 恒返回 `false`。
3. **256 KiB 载荷硬上限与连接回收**：
   - 声明 `Content-Length > 262144` 在消费字节前即回 `413`；分块上传累计超过 `262144` 字节立即中止读取并回 `413`。
   - `413` 响应 `finish` 后主动 `request.destroy()`，防止未读完字节污染复用的 HTTP keep-alive 连接。
4. **凭据存储（严守 `PRD-QUALITY-BASELINE.md` §4.3）**：
   - Bearer Token 仅通过 `apps/core-app/src/main/utils/secure-store.ts`（`local-secret` 根密钥 AES-256-GCM）写入 `a2a.host.token`（purpose：`a2a-host-token`）。
   - 禁止引入 OS Keychain / Credential Locker / libsecret / Electron `safeStorage`。
   - `normalizeA2AHostSettings` 严禁输出 `token` 字段；安全存储不可用或写入失败时拒绝开启，绝不降级写明文 JSON。
5. **审批记忆收敛规则**：
   - 仅 `risk === 'read'` 允许会话内记忆，键为 `${skillId}:${sha256(stableStringify(args))}`（精确参数摘要，顺序无关）。
   - `write` 与 `execute` 无论用户是否勾选记住，每次调用均强制重新询问。
   - 关闭服务、禁用技能、修改端口或轮换 Token 时必须清空对应或全部记忆审批。
6. **网络客户端约束**：`A2AClient` 默认走 `@talex-touch/utils/network`（支持依赖注入），禁止直接调用裸 `fetch` 或引入 `axios`。

## 6. 校验与错误矩阵

| 场景 | HTTP 状态 | JSON-RPC 错误码 / 任务状态 | 行为约束 |
| --- | --- | --- | --- |
| 缺失、错误或截断的 Bearer Token | `401` | `-32000`（`Unauthorized`） | 不读取正文，不触发执行器，不回显 Token 或技能列表 |
| 非法路径 / 非法 HTTP 方法 | `404` / `405` | `-32000` | 不暴露内部结构 |
| 请求体 > 256 KiB（声明或分块） | `413` | `-32000`（`Request body too large`） | 响应完成后销毁连接 |
| JSON 语法错误 | `200` | `-32700`（`Parse error`） | 不断链 |
| 批处理数组、缺失 `id`、`id: null`、非 `2.0` | `200` | `-32600`（`Invalid Request`） | 拒绝静默吞掉 |
| 未知方法 | `200` | `-32601`（`Method not found`） | 不触达任务存储 |
| 参数非法（空 `parts`、非法 `id` 等） | `200` | `-32602`（`Invalid params`） | 提前拦截 |
| 任务不存在（`tasks/get` / `tasks/cancel`） | `200` | `-32001`（`TASK_NOT_FOUND`） | — |
| 取消已终态任务 | `200` | `-32002`（`TASK_NOT_CANCELABLE`） | 终态不可变 |
| 非流式路径调用 `tasks/sendSubscribe` | `200` | `-32004`（`UNSUPPORTED_OPERATION`） | 仅 SSE 路由处理 |
| 非法状态跃迁或向终态任务续发消息 | `200` | `-32006`（`INVALID_STATE_TRANSITION`） | fail-closed |
| 未知技能 / 已关闭技能 | `200` | 任务终态 `failed` | 不触达确认门禁与工具 |
| 用户拒绝确认 | `200` | 任务终态 `failed`（`reason: 'confirmation-denied'`） | 不执行工具 |
| 确认界面不可用 | `200` | 任务暂停 `input-required`（`reason: 'confirmation-unavailable'`） | 不执行工具；不伪报用户拒绝 |
| 确认门禁抛非预期异常 | `200` | 任务终态 `failed`（`reason: 'confirmation-error'`） | fail-closed，不泄漏内部堆栈 |

## 7. 测试与验证契约

全部自动化测试必须满足密封隔离（动态端口 `0`、独占 `mkdtemp`、零 `sleep`、零外网、零启动 Electron 实例）并覆盖四象限（正常、零空、边界 `n-1/n/n+1`、异常拒收）：

1. **`packages/tuff-intelligence/src/a2a/a2a.test.ts`**：
   - Agent Card 发现（`/.well-known/agent-card.json` + 404 回退 `/.well-known/agent.json`）与不安全 URL 拒收。
   - `tasks/send` -> `working` -> `input-required` -> 恢复 -> `completed` 与 `historyLength` 切片（`0`/`1`/`n`）。
   - `tasks/cancel` 取消暂停任务与运行中任务（Promise 屏障，零 `sleep`），拒绝重复取消终态任务。
   - `tasks/sendSubscribe` SSE 流式状态与 Artifact 推送、`AbortSignal` 中断传播、分片 SSE 解析器。
   - 常量时间 401 鉴权、256 KiB 精确边界（`262144` 通过、`262145` 声明/分块均 413 且关闭 keep-alive 连接）、非法 JSON-RPC 与非法状态跃迁拒收、幂等 `close()`。
2. **`apps/core-app/src/main/modules/a2a-host/a2a-host.test.ts`**：
   - 默认关闭态校验（不绑端口、不签发 Token）、`local-secret` 加密落盘校验（普通设置无 Token、无 `safeStorage`）、持久化或安全存储失败回滚。
   - Agent Card 准确性（四协议元数据、默认隐藏写/执行技能、动态启用可见、绝不含 Token）。
   - 确认界面不可用 fail-closed 转 `input-required` 并支持恢复完成；用户拒绝转 `failed`；缺参转 `input-required`；`secretRef` 交接转 `input-required`；读技能精确参数记忆与写技能永不记忆；Token 轮换与 `onDestroy` 彻底释放监听。

### 固定验证命令

```bash
nice -n 10 pnpm -C packages/tuff-intelligence exec vitest run src/a2a/ src/package-exports.test.ts
nice -n 10 pnpm -C packages/tuff-intelligence exec tsc --noEmit
nice -n 10 pnpm -C apps/core-app exec vitest run src/main/modules/a2a-host/
nice -n 10 pnpm -C apps/core-app run typecheck:node
git diff --check
```

## 8. Wrong vs Correct

### 8.1 确认界面不可用时禁止静默放行或伪报用户拒绝

```ts
// Wrong: swallowing unavailability as approval or lying that the user clicked Deny
try {
  decision = await toolGatewayModule.requestConfirmation(req, signal)
} catch {
  return await tool.execute(args) // bypasses gate!
}

// Correct: fail closed to input-required so caller knows user must open Tuff
try {
  decision = await deps.requestConfirmation(req, signal)
} catch (error) {
  if (error instanceof ToolConfirmationUnavailableError) {
    rememberIntent(taskId, intent)
    context.updateStatus('input-required', unavailableMessage, { final: true })
    return
  }
  context.updateStatus('failed', errorMessage, { final: true })
  return
}
```

### 8.2 Bearer Token 禁止落盘明文 JSON 或调用 `safeStorage`

```ts
// Wrong: storing bearer token in plain settings JSON or touching OS Keychain via safeStorage
settings.token = mintA2AHostToken()
await storage.saveConfigDurable('a2a-host', settings)

// Correct: local-secret encrypted secure-store only, settings holds non-secret fields
const stored = await setSecureStoreValue(root, A2A_HOST_TOKEN_REF, candidate, A2A_HOST_TOKEN_PURPOSE)
if (!stored) throw new Error(`${A2AHostFailureCode.TokenNotStored}: ...`)
```
