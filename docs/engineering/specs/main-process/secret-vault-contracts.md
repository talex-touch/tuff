# Secret Vault Broker Contracts

> Status: Draft（设计定案与工程契约，尚未开始编码）\
> 关联 PRD：[secret-vault-broker-prd.md](../../../plan-prd/03-features/secret-vault-broker-prd.md)\
> 关联契约：[agent-tool-gateway-contracts.md](./agent-tool-gateway-contracts.md)、[privacy-data-lifecycle.md](../frontend/privacy-data-lifecycle.md)、[database-write-contracts.md](./database-write-contracts.md)

## 1. Scope / Trigger

以下任意改动必须遵守本契约：

- 新增或修改 `apps/core-app/src/main/modules/secret-vault/` 主进程模块、加密封装、租约状态机或独立安全浮窗。
- 在 `apps/core-app/src/main/modules/mcp-host/` 新增或调整 `tuff_vault_*` 工具。
- 在 `packages/tuff-cli` 新增或修改 `tuff vault` 子命令、`ASKPASS` 辅助入口与 `SKILL.md` 同步逻辑。
- 修改 Vault 相关 SQLite 表结构、`secure-store` 键命名空间、脱敏算法或 `docs/engineering/sensitive-data-inventory.json`。

## 2. Topology（所有权与信任边界）

```text
External Agent / Terminal                  CoreApp Main Process (Host-Only)
  MCP Client (Cursor / Desktop) ─HTTP──▶ mcp-host (127.0.0.1 + Bearer) ──┐
  Coding CLI (Codex / Claude)   ─CLI───▶ vault-bridge (127.0.0.1 / 0600) ┼─▶ secret-vault-service
  Home Agent (pi)               ─HTTP──▶ tool-gateway                    ┘     ├── policy-engine & kill-switch
                                                                               ├── prompt-window (dedicated BrowserWindow)
                                                                               ├── crypto-store (local-secret + optional KEK)
                                                                               ├── blind-runner (env inject + stream redactor)
                                                                               ├── env-file-writer (.gitignore + atomic write)
                                                                               └── vault-repository (SQLite metadata + audit)
```

### 硬边界

1. **Host-only 所有权**：所有密文读写、浮窗拉起、子进程注入、`.env` 写入与策略修改仅在 CoreApp 主进程执行。任意外部 IPC 或 transport handler 必须执行 `assertHostOwned` 检查，禁止插件调用或放宽策略。
2. **明文单向流转**：明文只能从“用户安全浮窗 / 主进程解密缓冲”流向“受控子进程环境变量 / 原子落盘的 `.env` / Phase 2 `ASKPASS` 管道”，禁止以任何形式返回给 MCP 响应、CLI stdout、渲染进程列表态或日志文件。
3. **单一真相源**：`mcp-host` 与 `tuff vault` CLI 共享同一套 `SecretVaultService`、同一把策略门禁、同一张 SQLite 元数据/审计表与同一个全局 Kill-Switch 状态，禁止为 CLI 单独维护本地状态文件。

## 3. 数据模型与加密契约

### 3.1 SQLite 表结构（仅元数据与审计，严禁明文）

表创建遵循 `database-write-contracts.md` 规范，写入走单写者队列：

- **`secret_vault_entries`**：
  - `id`（TEXT PK，UUID）
  - `key_name`（TEXT UNIQUE NOT NULL，正则 `^[A-Z][A-Z0-9_]{1,63}$`）
  - `label`（TEXT NOT NULL，用户可读备注，最长 120 字符）
  - `sensitivity`（TEXT NOT NULL：`'standard' | 'locked'`）
  - `approval_policy`（TEXT NOT NULL：`'always_ask' | 'touch_id' | 'lease'`）
  - `lease_ttl_seconds`（INTEGER NOT NULL DEFAULT 0，仅 `approval_policy = 'lease'` 时有效，范围 `60～1800`）
  - `storage_backend`（TEXT NOT NULL：`'local-secret' | 'local-secret+passphrase'`）
  - `created_at` / `updated_at` / `last_used_at`（INTEGER，epoch ms）
- **`secret_vault_audit_logs`**：
  - `id`（TEXT PK）、`call_id`（TEXT NOT NULL）
  - `caller`（TEXT NOT NULL：`'mcp-host' | 'cli' | 'home-agent' | 'askpass'`）
  - `action`（TEXT NOT NULL：`'list' | 'ensure' | 'run' | 'write_env' | 'askpass' | 'admin'`）
  - `key_names_json`（TEXT NOT NULL，仅逻辑键名数组）
  - `decision`（TEXT NOT NULL：`'approved' | 'denied' | 'timeout' | 'kill_switch' | 'blocked'`）
  - `status`（TEXT NOT NULL：`'success' | 'error'`）
  - `error_code`（TEXT，固定稳定错误码，禁止存原始异常文本或路径明文）
  - `duration_ms`（INTEGER NOT NULL）
  - `created_at`（INTEGER NOT NULL）

### 3.2 密文存储与加密分层（遵守 `PRD-QUALITY-BASELINE.md` §4.3）

- **不访问系统钥匙串与 `safeStorage`**：禁止在主进程引入 macOS Keychain、Windows Credential Locker、libsecret 或 Electron `safeStorage`。
- **底层密文键规范**：落盘条目统一通过 `apps/core-app/src/main/utils/secure-store.ts` 写入，键名为 `vault.<entryId>`，purpose 固定为 `secret-vault-entry`。
- **三档存储语义**：

| 档位 | 存储形态 | 内存与清理策略 | 适用场景 |
| --- | --- | --- | --- |
| `ephemeral` | 仅驻留主进程 `Map<string, EphemeralSecret>`（`Buffer`） | 单次消费或超过 TTL（默认 180 s，最长 600 s）后立即 `Buffer.fill(0)` 并删除 | 临时一次性 Token、用户勾选“仅本次使用” |
| `standard` | `secure-store`（`local-secret.v1.key` AES-256-GCM） | 每次读取按需解密，执行结束后立即丢弃引用 | 日常开发 API Key、测试 Token |
| `locked` | 内层由用户主密码经 `scrypt`（随机 16 字节 salt，N=32768，r=8，p=1）派生 32 字节 KEK（Key Encryption Key，密钥加密密钥）做 AES-256-GCM 加密，外层再写入 `secure-store` | KEK 仅驻留主进程内存，空闲超时（默认 15 min）、系统锁屏或触发急停时 `Buffer.fill(0)` 清零 | 生产环境高敏 Token、Phase 2 预存系统密码 |

- **原子写与回滚**：新增条目必须先写密文再写 SQLite 元数据；若元数据写入失败，立即删除对应 `secure-store` 键（fail-closed，防止孤儿密文或空元数据）。
- **隐私清册同步**：上线前必须在 `docs/engineering/sensitive-data-inventory.json` 登记 `vault.*` 键空间、主密码 KEK 内存生命周期与 `secret_vault_audit_logs` 保留策略，并确保 `corepack pnpm privacy:inventory:verify` 通过。

## 4. 独立安全浮窗与授权门禁契约

现有 `toolGatewayModule.requestConfirmation` 依赖主窗口对话页挂载（`apps/core-app/src/main/modules/tool-gateway/index.ts:167`）。Secret Vault 必须在后台独立响应外部 Agent，因此单独定义一个受控的顶层浮窗通道：

### 4.1 窗口安全配置

- 使用 `buildWindowWebPreferences` 的严格配置：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`，禁止加载任意外部 URL。
- 创建后立即调用 `win.setContentProtection(true)`（防录屏/截屏工具窃取用户正在输入的明文），设置 `alwaysOnTop: true`（`modal-panel` 层级）并获取焦点。
- **按需创建、用完销毁**：平时不常驻后台隐藏窗口；用户提交、取消、关闭或超时后销毁窗口，并清零渲染层输入表单状态。

### 4.2 排队、超时与防伪造展示

- **串行排队（FIFO）**：同一时刻屏幕上最多展示 1 个安全浮窗；后续请求排队等待（队列上限 8，超限直接返回 `VAULT_QUEUE_FULL`）。
- **有界超时**：默认等待 120 s，支持调用方通过 `AbortSignal` 提前取消；超时或取消立即关闭浮窗并返回明确原因（不伪报“用户拒绝”）。
- **反 Prompt Injection 展示规范**：浮窗把“宿主验证过的事实”与“调用方声明”物理分区展示：
  - 宿主事实区：调用方通道（`mcp-host` / `cli` / `home-agent`）、动作类型、逻辑键名、待执行 `argv` 完整原文或目标 `.env` 真实绝对路径。
  - 调用方声明区：以弱化样式标明“调用方填写的用途（未核验）”，防止恶意模型用伪造理由误导用户。
- **Touch ID 门禁（macOS）**：当条目策略为 `touch_id` 或需要解锁短时租约时，主进程调用 `systemPreferences.promptTouchID(reason)`；设备不支持 Touch ID 或验证失败时回退到浮窗人工确认或直接 fail-closed，绝不静默放行。
- **与 `tool-gateway` 模式隔离**：即使 `tool-gateway` 处于 `mode: 'full'`，Secret Vault 仍强制执行自身策略门禁，绝不因 `full` 模式跳过 JIT 采集、高敏条目解锁或命令/`write_env` 确认。
- **全局急停（Kill-Switch）**：内存态 + 持久化布尔标志。触发时立即：1）拒绝所有新调用返回 `VAULT_KILL_SWITCH_ACTIVE`；2）取消当前与排队中的全部浮窗；3）清零全部 `ephemeral` 缓冲、活跃租约与主密码 KEK。

## 5. 对外接口契约（MCP Tools + CLI + `SKILL.md`）

### 5.1 MCP Tools（注册于 `apps/core-app/src/main/modules/mcp-host/mcp-host-tools.ts`）

所有工具默认 `defaultEnabled: false`，仅在 `betaFeatures.secretVault === true` 且用户在 `SettingMcpHost` 显式开启后列出。**严禁新增任何返回明文的工具。**

```ts
// 1. tuff_vault_list (risk: 'read')
interface VaultListOutput {
  killSwitchActive: boolean
  locked: boolean
  entries: Array<{
    keyName: string
    label: string
    sensitivity: 'standard' | 'locked'
    approvalPolicy: 'always_ask' | 'touch_id' | 'lease'
    lastUsedAt: number | null
  }>
}

// 2. tuff_vault_ensure (risk: 'write')
interface VaultEnsureInput {
  keys: Array<{
    keyName: string         // 校验 ^[A-Z][A-Z0-9_]{1,63}$
    reason: string          // 必填，最长 200 字符
    hint?: string           // 可选格式提示，如 "sk-..."，最长 80 字符
  }>                        // 1～8 项
}
interface VaultEnsureOutput {
  results: Array<{
    keyName: string
    state: 'ready' | 'ephemeral_ready' | 'denied' | 'timeout' | 'unavailable'
    expiresAt?: number      // 仅 ephemeral_ready 返回
  }>
}

// 3. tuff_vault_run (risk: 'execute')
interface VaultRunInput {
  argv: string[]            // 必填非空数组，argv[0] 为可执行文件名，禁止经由 shell 字符串拼接
  cwd: string               // 必填绝对路径
  bindings: Record<string, string> // 目标 env 名 -> Vault keyName，至少 1 项，最多 16 项
  reason: string            // 必填，最长 200 字符
  timeoutMs?: number        // 默认 60_000，上限 300_000
}
interface VaultRunOutput {
  exitCode: number | null
  signal: string | null
  stdout: string            // 经流式脱敏 + 64 KiB 截断
  stderr: string            // 经流式脱敏 + 64 KiB 截断
  redactedCount: number
  truncated: boolean
}

// 4. tuff_vault_write_env (risk: 'write')
interface VaultWriteEnvInput {
  filePath: string          // 必填绝对路径，文件名必须匹配 .env 或 .env.*
  workspaceRoot: string     // 必填绝对路径
  bindings: Record<string, string> // .env 键名 -> Vault keyName，1～16 项
  reason: string
  ensureMissing?: boolean   // 默认 true：缺失键按顺序弹出安全浮窗采集
}
interface VaultWriteEnvOutput {
  filePath: string
  writtenKeys: string[]     // 仅返回写入的键名，绝不返回键值
  skippedKeys: string[]
}
```

### 5.2 极薄 `tuff vault` CLI 与本机桥接

CLI 本身不读 `secure-store` 也不持密文，仅向 Tuff 主进程本机受鉴权 HTTP / `0600` Socket 端点发起调用：

- `tuff vault list`：打印键名与状态表（支持 `--json`）。
- `tuff vault ensure <KEY...> --reason "..."`：触发顶层安全弹窗确保键就绪。
- `tuff vault run --with <ENV=KEY|KEY> --reason "..." -- <cmd> [args...]`：把命令参数数组与绑定关系交由 Tuff 主进程执行，实时接收已脱敏的输出并按子进程退出码退出。
- `tuff vault write-env <path> --with <ENV=KEY|KEY> --reason "..."`：调用宿主安全写入 `.env`。
- `tuff vault sync-skill [--dry-run]`：复用 `packages/tuff-cli/src/cli/local-capabilities.ts` 检测到的客户端配置根目录，写入/更新 Tuff Secret Vault `SKILL.md`。
- **Phase 2 预留**：`tuff vault askpass` 仅限本机进程通过 `SUDO_ASKPASS` / `SSH_ASKPASS` / `GIT_ASKPASS` 调用，绝不注册到 `mcp-host`；请求必须附带父进程 PID 与命令行摘要供浮窗校验。

### 5.3 认证与并发安全

- 本机桥接端口仅绑定 `127.0.0.1`（或 `0600` 权限 Unix Domain Socket），请求头携带 `Authorization: Bearer <token>`，使用 `constantTimeEquals`（`crypto.timingSafeEqual`）比对。
- 请求体硬上限 256 KiB（与 `mcp-host-server.ts:20` 一致），超限返回 `413` 并正常关闭连接。

## 6. 盲注入、`.env` 写入与流式脱敏契约

### 6.1 `blind-runner` 执行规则

1. **禁止默认启 Shell**：使用 `child_process.spawn(argv[0], argv.slice(1), { shell: false, cwd, env })`，阻断 `;`、`|`、`$()` 等 Shell 注入。
2. **最小环境变量注入**：子进程继承宿主环境后，仅覆盖本次授权的 `bindings` 键；若 `bindings` 中存在缺失键，默认 fail-closed（不空串替换）。
3. **进程树回收**：超时或 `AbortSignal` 触发时，先向进程组发 `SIGTERM`，宽限 3 s 后对存活子进程发 `SIGKILL`，防止孤儿进程持有已注入的环境变量。

### 6.2 跨 Chunk 滑窗流式脱敏器（`StreamSecretRedactor`）

直接对单个 `data` 事件做字符串替换会在密钥恰好跨两个 chunk 边界时泄漏。脱敏器必须满足以下契约：

1. **派生变体集**：对本次注入的每个明文（长度 >= 4 字节，过滤极短噪声串并在采集时给出弱密钥警告），构建匹配词典：原文、`trim()` 原文、UTF-8 Base64、URL 百分号编码（`encodeURIComponent`）与 JSON 转义形式。
2. **滑窗缓冲**：维护长度为 `maxPatternLength - 1` 的尾部保留缓冲区；每次收到新 chunk，拼接旧尾巴并扫描替换，仅把安全前缀输出给下游，流结束（`flush()`）时再输出最终脱敏后的尾部。
3. **单次截断顺序**：必须**先脱敏、再做 64 KiB 截断**，避免截断把半截密钥切在末尾逃过匹配。

### 6.3 `.env` 安全写入器（`env-file-writer`）

1. **路径与符号链接防逃逸**：分别对 `workspaceRoot` 与 `path.dirname(filePath)` 执行 `fs.realpath`，校验目标文件真实路径位于 `workspaceRoot` 之内，且目标文件自身不是指向工作区外的符号链接。
2. **文件名白名单**：basename 仅允许 `.env` 或 `.env.<suffix>`（禁止写入 `.env.example` / `.env.sample` / `.env.template`）。
3. **`.gitignore` 强制校验**：调用 `git check-ignore -q -- <filePath>`（在 `workspaceRoot` 为 Git 仓库时）；若未被 Git 忽略，拒绝写入并返回 `VAULT_ENV_NOT_IGNORED`（防止密钥误提交）。
4. **原子更新**：保留文件中既有注释与无关行，仅更新或追加目标键位；写到同目录 `0600` 临时文件后 `fs.rename` 原子替换，不泄露其他已有键值给调用方。

## 7. 校验与错误矩阵

| 场景 | 返回码 / 行为 | 说明 |
| --- | --- | --- |
| Beta 开关关闭 | `VAULT_DISABLED` | 工具不在 MCP 列出；CLI 明确提示去设置开启 |
| 全局急停已激活 | `VAULT_KILL_SWITCH_ACTIVE` | 拒绝新请求，立即取消全部排队浮窗 |
| Bearer Token 缺失或错误 | HTTP `401` | 常量时间比对，不返回细节 |
| `keyName` 非法或超长 | `VAULT_INVALID_KEY_NAME` | 不拉起浮窗 |
| 浮窗队列满（> 8） | `VAULT_QUEUE_FULL` | fail-closed |
| 浮窗无法创建或渲染异常 | `VAULT_PROMPT_UNAVAILABLE` | 禁止伪报“用户拒绝” |
| 用户点击拒绝 / 按 Esc | `VAULT_USER_DENIED` | 对 MCP 返回 `isError: true` 的可读文本 |
| 浮窗等待超过 120 s | `VAULT_PROMPT_TIMEOUT` | 关闭浮窗并记审计 |
| 高敏条目未解锁主密码 | `VAULT_MASTER_LOCKED` | 先要求用户在浮窗输入主密码解锁 |
| `write_env` 路径越界或为 `.env.example` | `VAULT_ENV_PATH_FORBIDDEN` | 不触碰文件系统 |
| `write_env` 未被 `.gitignore` 忽略 | `VAULT_ENV_NOT_IGNORED` | 防止密钥进版本库 |
| `run` 绑定键缺失且未走 `ensure` | `VAULT_SECRET_MISSING` | 不以空字符串降级执行 |
| `run` 超时 | `VAULT_EXEC_TIMEOUT` | 终止进程组并返回已脱敏的截断输出 |
| 非 macOS 请求 Touch ID | `VAULT_BIOMETRIC_UNSUPPORTED` | 降级为浮窗人工确认，不静默放行 |

## 8. 测试与验证契约

遵循密封隔离与四象限覆盖原则（正常典型值、零/空极端边界、临界跳变 `n-1/n/n+1`、显式异常拒绝），禁止测试中写硬编码 `sleep`、共享固定端口或固定 `/tmp` 路径：

| 层级 | 测试目标 | 密封实现方式 | 必测用例要点 |
| --- | --- | --- | --- |
| **L1 纯内存密封** | 策略状态机、租约过期、Kill-Switch、主密码 KEK 锁定 | 注入 `FakeClock`（毫秒级推进超时与 120 s / 15 min 边界） | `n-1/n/n+1` 租约跳变；急停清空所有内存态与排队请求；`tool-gateway full` 不绕过 Vault 门禁；高敏逻辑至少 1 次投毒证红 |
| **L1 轻 PBT** | `StreamSecretRedactor` 跨 chunk 流式脱敏器 | 随机生成密钥与任意 chunk 切分点（每次 200 组） | 守恒定律：任意切割组合下，最终输出永不包含原串、Base64 与 URL 编码变体；先脱敏后截断 |
| **L2 独占临时依赖** | `env-file-writer`、`blind-runner`、`vault-repository`、回滚原子性 | 每次测试创建独占 `fs.mkdtemp` 真实目录、真实 `git init`、真实 symlink 与动态端口 `0` | 真实 symlink 逃逸拦截；未加 `.gitignore` 拒绝；`.env.example` 拒绝；SQLite 失败时回滚 `secure-store` 密文 |
| **L2 契约联调** | `mcp-host` 与 `tuff vault` CLI 协议一致性 | 内存假浮窗替身 + 动态端口 loopback | 无 `get_plaintext` 工具；错误 Token 401；`AbortSignal` 取消同步关窗；审计表无明文 |
| **L3 人工/真机冒烟** | 独立顶层浮窗、`setContentProtection`、macOS Touch ID、主窗口隐藏态唤起 | 独立隔离 profile 运行 CoreApp（遵守共享机器纪律） | 明确标注为实机冒烟证据，不与 L1/L2 单测混报 |

### 合并前固定检查命令（实现阶段执行）

```bash
corepack pnpm privacy:inventory:verify
nice -n 10 pnpm -C apps/core-app run typecheck:node
nice -n 10 pnpm -C apps/core-app exec vitest run src/main/modules/secret-vault/ src/main/modules/mcp-host/
git diff --check
```

## 9. Wrong vs Correct

### 9.1 执行命令时禁止拼 Shell 字符串

```ts
// Wrong：把用户或模型输入拼进 shell 字符串，存在命令注入和 ps 参数暴露风险
spawn('sh', ['-c', `CF_API_TOKEN=${secret} ${command}`])

// Correct：参数数组直跑，密钥仅走环境变量表，进程命令行不可见
spawn(argv[0], argv.slice(1), { shell: false, cwd, env: { ...process.env, ...resolvedEnv } })
```

### 9.2 脱敏器禁止逐 Chunk 独立替换

```ts
// Wrong：密钥刚好被切在 chunk1 末尾和 chunk2 开头时直接漏网
child.stdout.on('data', (chunk) => out.push(chunk.toString().replaceAll(secret, '[REDACTED]')))

// Correct：使用带 maxPatternLength - 1 尾缓冲的滑窗脱敏器，并在 end 时 flush
child.stdout.on('data', (chunk) => out.push(redactor.write(chunk.toString('utf8'))))
child.stdout.on('end', () => out.push(redactor.flush()))
```

### 9.3 禁止复用 `tool-gateway` 的 `full` 放行覆盖 Secret Vault

```ts
// Wrong：外部开启 full 模式后直接跳过密钥门禁
if (toolGatewayModule.getGatewayState().mode === 'full') return { approved: true }

// Correct：Secret Vault 独立评估自身条目策略、主密码解锁态与 Kill-Switch
const verdict = await secretVaultGate.evaluate(request, signal)
```
