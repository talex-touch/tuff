# PRD：Personal Agent 开放协议互通（Tuff & Tuffer 四协议栈）

> 创建时间：2026-11-29（最近更新：2026-12-01）
> 状态：Phase 1 基础层 + Phase 2A CoreApp 接入已落地（共享 SDK + `a2a-host` 启动装配 + host-only typed transport SDK + `SettingA2aHost` 设置页 UI + 回环 `A2AClient` 互通测试通过；Secret Vault 浮窗联动 / Tuffer 伴侣端 / 打包态 Electron 真机冒烟 / 跨端云中继待后续迭代）
> 目标形态：共享协议 SDK（`packages/tuff-intelligence/src/a2a/`）+ Typed Transport SDK（`packages/utils/transport/sdk/domains/a2a-host.ts` / `useA2aHostSdk`）+ CoreApp 主进程宿主模块（`apps/core-app/src/main/modules/a2a-host/`）+ 设置页（`SettingA2aHost.vue`）
> 关联工程契约：[a2a-protocol-contracts.md](../../engineering/specs/main-process/a2a-protocol-contracts.md)
> 参考基线：[PRD-QUALITY-BASELINE.md](../PRD-QUALITY-BASELINE.md)、[agent-tool-gateway-contracts.md](../../engineering/specs/main-process/agent-tool-gateway-contracts.md)（后续 Phase 2 联动规划中的 `secret-vault-broker-prd.md`）

## 1. 背景与最终目标

当前桌面与随身个人智能体生态存在明显的协议割裂：不同产品各自维护私有 Gateway RPC、私有会话模型和私有插件格式。如果 Tuff 与 Tuffer 绑定某一家第三方个人 Agent 的私有网关协议（例如 OpenClaw 私有 Gateway），不仅会引入高昂的适配与升级成本，还会把用户的本机能力、上下文与凭据边界绑定到不可控的外部实现。

本项目采用 **开放四协议栈（MCP + ACP + A2A + `SKILL.md`）**，在 `packages/tuff-intelligence` 落地统一的 A2A（Agent2Agent Protocol，Linux Foundation AAIF）SDK，并在 CoreApp 主进程落地默认关闭的 `a2a-host` 模块。由此，Tuff（桌面宿主）与 Tuffer（轻量/伴侣运行时）共用一套标准协议内核，可直接与 OpenClaw 及任意符合开放标准的 Personal Agent 互通，同时完全守住本机审批门禁与零明文密钥边界。

### 开放四协议栈职责边界

| 协议层 | 职责边界 | 在 Tuff / Tuffer 中的落点 |
| --- | --- | --- |
| **MCP**（Model Context Protocol） | Agent 调用结构化工具与读取资源 | `apps/core-app/src/main/modules/mcp-host/`（Tuff 对外提供工具）与 `intelligence-mcp-registry`（Tuff 调用外部工具） |
| **ACP**（Agent Client Protocol） | 宿主驱动本地编码 CLI（`omp`、`codex`、`claude` 等）的会话与权限审批 | `packages/tuff-intelligence/src/acp/`（严格服从 `AGENTS.md` “由调度器决定执行器”规则） |
| **A2A**（Agent2Agent Protocol） | Agent 之间的能力发现（`AgentCard`）、任务委派、长任务状态机（含 `input-required`）与 SSE 流式回传 | `packages/tuff-intelligence/src/a2a/`（Tuff 与 Tuffer 共享 SDK）+ `apps/core-app/src/main/modules/a2a-host/` |
| **`SKILL.md`**（AgentSkills） | 可移植的文本化技能与操作规程，跨客户端复用 | `apps/core-app/src/main/modules/ai/skill-local-sources.ts`、`aiOrchestratorStore` 与 `tuff.skills.catalog` |

### 北极星指标

- **业务目标**：用户无需安装私有桥接插件，即可让 OpenClaw 或任意标准 Personal Agent 通过 `/.well-known/agent-card.json` 发现 Tuff / Tuffer 能力、委派受审批保护的本地任务，并在需要人工确认或敏感凭据时按标准 `input-required` 状态暂停并交由 Tuff 本地处理。
- **工程目标**：
  - **Tuff 与 Tuffer 单一协议内核**：客户端、服务端、状态机与校验器 100% 收敛在 `@talex-touch/tuff-intelligence`（及 `@talex-touch/tuff-intelligence/a2a`），零重复实现。
  - **默认关闭与失败关闭（fail-closed）**：新装实例默认不监听端口、不生成凭据；写文件/执行类技能默认关闭；审批界面不可用、用户拒绝、鉴权失败或非法状态跃迁一律拒绝执行。
  - **零明文凭据外泄**：Bearer Token 仅写入 CoreApp `secure-store`（`local-secret`），Agent Card、普通 JSON 配置与 A2A 任务响应不出现 Token 或业务密钥明文。

## 2. 范围与非目标

### Phase 1：开放协议基础层（本轮已落地）

1. **共享 A2A v0.3/1.0 SDK（`packages/tuff-intelligence/src/a2a/`）**：
   - `types.ts`：定义标准 `A2AAgentCard`、`A2AAgentSkill`、`A2ATaskState`（`submitted` / `working` / `input-required` / `completed` / `failed` / `canceled`）、`A2APart`（`text` / `data` / `file`）、`A2AMessage`、`A2AArtifact`、`A2ATask`、JSON-RPC 2.0 请求/响应信封及 SSE 事件类型。
   - `protocol.ts`：运行时结构校验器、任务状态机显式白名单守卫（拒绝终态跳出及非法跃迁）、256 KiB 载荷上限检查、严格 HTTPS/回环 URL 校验、常量时间 Bearer 鉴权（`timingSafeEqual`）与跨分片 SSE 解析器。
   - `client.ts`：`A2AClient` 支持 `/.well-known/agent-card.json` 自动回退 `/.well-known/agent.json`、`tasks/send`、`tasks/get`、`tasks/cancel` 与 `tasks/sendSubscribe`（SSE + `AbortSignal` + 超时控制），网络调用走 `@talex-touch/utils/network` 或注入客户端（零裸 `fetch`）。
   - `server.ts`：默认绑定 `127.0.0.1` 的轻量 HTTP/JSON-RPC + SSE 服务端 `startA2AServer`，提供发现端点、常量时间鉴权、256 KiB 请求体上限（413 + 断连防 keep-alive 污染）、有界内存任务存储、`input-required` 恢复与幂等 `close()`。
   - 通过 `@talex-touch/tuff-intelligence` 与 `@talex-touch/tuff-intelligence/a2a` 同步导出，供 Tuff 与 Tuffer 直接复用。
2. **CoreApp 主进程 `a2a-host` 模块（`apps/core-app/src/main/modules/a2a-host/`）**：
   - 默认关闭（`enabled: false`），首次显式开启时经 `secure-store.ts`（`local-secret`）签发并加密保存 64 位十六进制 Bearer Token，拒绝回退明文 JSON。
   - 动态发布 Tuff `A2AAgentCard`，内置开放四协议栈发现元数据（含存活 MCP 回环 URL，绝不含 MCP Token；ACP 支持声明；`SKILL.md` 目录技能索引；Secret Vault `input-required` 交接声明）。
   - 全部本地技能执行强制经过 `toolGatewayModule.requestConfirmation` 共享门禁：审批界面不可用时 fail-closed 转入 `input-required`（不伪报“用户拒绝”且绝不静默放行）；用户拒绝时转入 `failed`；仅读类技能允许按精确参数摘要记忆当次会话审批，写/执行类技能默认关闭且每次重问。
   - 支持凭据交接契约：带 `secretRef` 的任务直接转入 `input-required`（`reason: 'secret-input-required'`、`handoff: 'tuff-local-vault'`、`plaintextInChatForbidden: true`），阻止外部 Agent 在聊天或 RPC 载荷里向用户索要明文。
3. **Phase 2A：CoreApp 启动装配、Typed Transport、设置页 UI 与回环互通验收（2026-12-01 已落地）**：
   - **Typed Transport SDK**：新增 `packages/utils/transport/sdk/domains/a2a-host.ts`（`A2aHostEvents`：`getState` / `setEnabled` / `setSkillEnabled` / `setPort` / `rotateToken`、`A2aHostState` 与 `A2aHostFailureCode`）并通过 `@talex-touch/utils/renderer` 导出 `useA2aHostSdk`。
   - **主进程装配与边界**：`a2aHostModule` 在 `apps/core-app/src/main/index.ts` 与 `mcpHostModule` 并列注册（默认关闭，启动关键路径零串行 `await`），所有传输处理器统一经 `assertHostOwned` 拦截插件调用；Bearer Token 仍严格保存在 `local-secret` 加密存储，绝不写入普通 JSON 配置。
   - **设置页 UI 与双语词条**：新增 `apps/core-app/src/renderer/src/views/base/settings/SettingA2aHost.vue` 并挂载于 `IntelligenceMcpPage.vue`（与 `SettingMcpHost.vue` 并列、节间隔离），采用 TuffEx 原生组件与 `TxRowSkeleton` + `useDeferredLoading`，支持总开关、端口保存、单技能风险标记与开关、掩码 Token 显示/复制/轮换、实时 Agent Card URL 复制、一键复制 OpenClaw / Tuffer A2A 客户端配置 JSON，且补齐 `en-US.json` 与 `zh-CN.json`（零硬编码中文回退）。
   - **密封回环与界面测试**：新增 `apps/core-app/src/main/modules/a2a-host/a2a-host.interop.test.ts`（动态端口 `0` 真回环 HTTP/SSE，使用真实 `A2AClient` 覆盖 `/.well-known/agent-card.json` 发现、`tasks/send` 与 `tasks/sendSubscribe` SSE、`input-required` 确认暂停与批准恢复、`401` 鉴权拒收与拒绝执行 fail-closed，以及 `assertHostOwned` 插件拒收）与 `apps/core-app/src/renderer/src/views/base/settings/SettingA2aHost.test.ts`。
   - **诚实边界**：尚未在交互式 Electron 实机/打包态安装包上执行真机冒烟与启动耗时采集（待无交互 `pnpm core:dev` 占用时补采）。

### Phase 2B：Vault 联动、Tuffer 伴侣端与跨端中继（后续迭代）

1. **Secret Vault 独立浮窗联动**：对接 `secret-vault-broker-prd.md` 的独立顶层安全浮窗，外部 A2A 任务进入 `secret-input-required` 或 `confirmation-unavailable` 时可唤醒原生安全浮窗直接放行。
2. **Tuffer 客户端/伴侣端接入**：Tuffer 消费 `@talex-touch/tuff-intelligence/a2a` 实现与本机或远端 Tuff 的任务委派与流式进度展示。
3. **跨设备云中继（可选）**：在显式配对授权、端到端加密与限流保护下，允许移动/远端 Personal Agent 经安全中继访问本机 A2A 端点（默认不开放公网直连）。

### 明确非目标（Non-goals）

- **不做 OpenClaw 私有 Gateway 适配**：兼容 OpenClaw 只走开放标准（A2A + MCP + `SKILL.md`），不依赖任何私有 WebSocket/RPC 协议或私有鉴权格式。
- **不触碰系统钥匙串 / `safeStorage`**：严格遵守 `PRD-QUALITY-BASELINE.md` §4.3，禁止在 CoreApp 主进程引入 macOS Keychain、Windows Credential Locker、libsecret 或 Electron `safeStorage`。
- **不改写调度器归属不变式**：严格遵守 `AGENTS.md` “The scheduler decides the executor”，A2A 仅作为开放任务互通面，不得借由 provider 或模型名绕过 Tuff 调度器拉起第三方 CLI。
- **不暴露明文密钥接口**：任何 A2A 技能、Agent Card 或错误消息均禁止返回用户密钥、Bearer Token 或原始内部异常栈。

## 3. 核心互通场景

### 3.1 外部 Personal Agent（如 OpenClaw）发现并调用 Tuff

1. 用户在 Tuff 中显式开启本地 A2A Host，获取回环地址 `http://127.0.0.1:43120` 与一次性复制的 Bearer Token。
2. OpenClaw 或任意标准 A2A 客户端访问 `GET /.well-known/agent-card.json`（旧版客户端可回退 `/.well-known/agent.json`），读取 Tuff 技能列表与 `metadata.interop`（感知 MCP 端点、ACP 能力与 `SKILL.md` 目录）。
3. 外部 Agent 携带 `Authorization: Bearer <token>` 调用 `POST /a2a`（`tasks/send` 或 SSE `tasks/sendSubscribe`）请求 `tuff.search.files`。
4. Tuff 主进程经 `toolGatewayModule.requestConfirmation` 弹出统一审批卡片；用户批准后执行检索并返回有界 Artifact；若审批界面未挂载，任务暂停为 `input-required`，待用户打开 Tuff 后使用同一 `task.id` 恢复执行。

### 3.2 Secret Vault `input-required` 零明文交接

1. 外部 Personal Agent 委派需要凭据的任务，传入逻辑键名 `secretRef`（如 `CF_API_TOKEN`），不传明文。
2. `a2a-host` 识别未就绪的 `secretRef` 后不执行工具，立即将任务转为 `input-required` 并返回 `{ reason: 'secret-input-required', keyName: 'CF_API_TOKEN', handoff: 'tuff-local-vault', plaintextInChatForbidden: true }`。
3. 外部 Agent 向用户展示引导提示；用户在 Tuff 本地完成 Vault 注入（Phase 2 衔接独立安全浮窗）后再恢复任务，全链路聊天记录与 A2A 传输层零明文出现。

## 4. 质量与安全约束

1. **类型安全与跨层边界**：全链路采用 TypeScript 严格模式；客户端网络层统一经由 `@talex-touch/utils/network`（支持注入），禁止新增裸 `fetch`/`axios`、裸 `console.*` 或裸 `ipcMain`。
2. **安全与存储（`PRD-QUALITY-BASELINE.md` §4.3）**：
   - Bearer Token 仅经 `apps/core-app/src/main/utils/secure-store.ts`（`local-secret` AES-256-GCM）持久化，键为 `a2a.host.token`、purpose 为 `a2a-host-token`。
   - 普通设置文档只存 `{ enabled, port, skills }`，归一化器丢弃任意残留 `token` 字段；安全存储不可用或持久化失败时立即 fail-closed 报错并回滚内存态。
   - HTTP 请求体上限 256 KiB，前置校验 `Content-Length` 并约束分块流读取，超限返回 `413` 并关闭底层连接防 keep-alive 管道错位。
3. **性能预算**：
   - CoreApp 启动关键路径新增 0 个串行 `await`；`onInit` 异步等待存储就绪且默认关闭态不创建 Socket、不分配 Token。
   - 单次工具输出沿用 `truncateForModel` 64 KiB 上限；内存任务存储受 `maxTasks`（默认 500）上界保护，优先淘汰最早终态任务。
4. **回归验证要求**：SDK 与 `a2a-host` 均需通过密封单测与回环集成测试（动态端口 `0`、临时目录、零 `sleep`、零外网），并过对应包 `typecheck` 与 `git diff --check`。

## 5. 验收清单

- [x] **功能验收（Phase 1 + Phase 2A）**：Agent Card 发现（含 `/.well-known/agent.json` 回退）、`tasks/send` -> `working` -> `input-required` -> 恢复 -> `completed`、`tasks/cancel`、SSE `tasks/sendSubscribe` 流式传输与 `AbortSignal` 中断、CoreApp 启动非阻塞挂载、Typed Transport SDK、设置页 UI（开关/端口/技能/掩码 Token/Agent Card URL/客户端配置片段）及真实 `A2AClient` <-> `a2aHostModule` 回环互通均已通过密封测试。
- [x] **安全验收（Phase 1 + Phase 2A）**：401 常量时间鉴权、256 KiB 边界 413 拒收与连接回收、非法状态跃迁 `-32006` 拒收、默认关闭态不监听/不签发凭据、`local-secret` 加密存储（零 `safeStorage`/Keychain、零明文 JSON）、全量传输通道 `assertHostOwned` 拦截插件调用、审批不可用转 `input-required` 与拒绝转 `failed`、写技能绝不记忆审批均已验证。
- [x] **质量验收（Phase 1 + Phase 2A）**：`packages/utils` 类型检查、`apps/core-app` `a2a-host` 单测/回环互通测试、`SettingA2aHost.test.ts`、`translation-coverage.test.ts`、`typecheck:node`、`typecheck:web` 及 `git diff --check` 均通过（注：打包态 Electron 真机冒烟待无交互 dev 实例时补齐）。
- [ ] **性能验收（实机启动采集待补齐）**：已完成 `main/index.ts` 非阻塞挂载（`onInit` 同步返回、零启动串行 `await`），实机/打包态启动耗时增量（目标关闭态 < 1 ms）待独立验收环境补采。
- [x] **文档验收（Phase 1 + Phase 2A）**：本 PRD、[a2a-protocol-contracts.md](../../engineering/specs/main-process/a2a-protocol-contracts.md) 与 [docs/engineering/specs/main-process/index.md](../../engineering/specs/main-process/index.md) 口径一致。
- [x] **回滚验收**：默认关闭门禁与独立存储键设计完备，随时可无损停用。

## 6. 回滚、兼容与退场策略

- **零影响关闭**：`a2a-host` 默认关闭且启动初始化非阻塞（关闭态不绑端口、不签发凭据）；关闭开关即刻停止监听、清空会话态读审批记忆并拒绝外部连接，不影响 MCP Host、Tool Gateway 或内置 AI 会话。
- **独立数据与凭据命名空间**：配置键 `a2a-host` 与安全存储键 `a2a.host.token` 均与既有 `mcp-host`、`auth`、AI Provider 凭据完全隔离，不会引发存量用户重新登录或配置覆盖。
- **协议兼容退场**：发现层同时支持 A2A v0.3+/1.0 标准路径 `/.well-known/agent-card.json` 与 v0.2 遗留路径 `/.well-known/agent.json`；后续如标准演进，仅在 `packages/tuff-intelligence/src/a2a/` 做版本协商升级，无需改动上层调用方。
