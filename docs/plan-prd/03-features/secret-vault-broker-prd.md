# PRD：Tuff 内置零明文密钥库与代理（Secret Vault Broker）

> 创建时间：2026-11-29\
> 状态：Phase 1 已落地（主进程 `secret-vault` 模块、DB 迁移 `0059`、4 个零明文 MCP 工具、`tuff vault` 薄 CLI、Settings Beta/管理页、隐私清册与密封 L1/L2/PBT 单测均已实现并通过类型检查与单测；打包态/独立 Electron 实机浮窗视觉、Touch ID 与真实外部 Agent 端到端 L3 冒烟待在无并发 `core:dev` 环境下补齐）\
> 目标形态：Tuff CoreApp 内置模块（含设置管理页、独立顶层安全浮窗、`mcp-host` 扩展工具与极薄 `tuff vault` CLI）\
> 关联工程契约：[secret-vault-contracts.md](../../engineering/specs/main-process/secret-vault-contracts.md)\
> 参考基线：[PRD-QUALITY-BASELINE.md](../PRD-QUALITY-BASELINE.md)、[agent-tool-gateway-contracts.md](../../engineering/specs/main-process/agent-tool-gateway-contracts.md)

## 1. 背景与最终目标

开发者使用 Claude Code、Codex、OpenCode、Cursor 或 Tuff 内置 Agent 执行部署、配置环境变量、调用外部 API 或运行系统命令时，经常遇到两类阻塞：

1. 在对话窗口直接粘贴密码、API Key 或 Token，容易触发模型安全护栏拒收，并把明文永久留在聊天记录与上游服务日志里。
2. 终端或工具执行到一半卡在缺少 Token 或需要认证，用户不得不中断流程、手工复制粘贴或绕回终端处理。

本项目在 Tuff 主进程内建设零明文密钥代理（Secret Vault Broker），让 Agent 只传递逻辑键名或待执行任务，由 Tuff 在本机完成安全弹窗采集、加密存储、受控注入与输出脱敏。

### 北极星指标

- **业务目标**：日常开发需要向 Agent 提供 API Key、Token 或服务密码时，用户可在独立安全浮窗中 1 次输入完成注入或写入 `.env`，全程不在模型对话框输入明文，消除模型拒收。
- **工程目标**：
  - 零明文泄漏：任意 MCP 工具返回、CLI 标准输出与审计日志均不出现密钥明文及常见编码变体。
  - 失败关闭（fail-closed）：浮窗不可用、用户取消、超时、触发全局急停或校验失败时一律拒绝执行。
  - 启动零回归：不向 CoreApp 启动关键路径增加串行 `await`；功能受 Beta 门禁开关控制，关闭态零 UI 与运行残留。

## 2. 范围与非目标

### Phase 1：核心可用版（首期交付，macOS 优先）

1. **内置 Secret Vault 内核与管理界面**：
   - 在 `apps/core-app` 内新增 `secret-vault` 主进程模块与管理页面（挂在设置或独立安全入口，受 `betaFeatures.secretVault` 门禁控制）。
   - 密钥条目与审计日志均采用**表格 + 分页**展示，配齐新增、更新、删除、策略切换与空状态。
   - 界面只显示条目是否“已设置”、敏感级别与最后使用时间，不回显明文。
   - 提供**全局急停（Kill-Switch）**开关：开启后立即拒绝全部外部与内置请求、取消等待中的弹窗并清零内存态密钥与活跃租约。
2. **独立顶层安全弹窗（JIT，Just-in-Time 按需即时）**：
   - 独立于 Tuff 主窗口的原生安全浮窗，Tuff 隐藏或在后台托盘运行时仍可直接弹出。
   - 展示不可伪造的调用上下文：调用方身份（MCP / CLI / 内置 Agent）、请求的逻辑键名、调用方申报的用途，以及待执行命令或目标 `.env` 路径原文。
   - 缺失密钥时弹出掩码输入框，支持用户二选一：“仅本次使用（内存态，用完即焚）”或“加密存入 Vault”；已存密钥按策略展示放行确认或触发 Touch ID 人工验证。
3. **四项零明文核心能力**：
   - `vault.list`：列出已登记的逻辑键名、标签、敏感级别与授权策略（不含任何值）。
   - `vault.ensure`：校验键名是否就绪；缺失时弹出安全浮窗采集，仅向调用方返回状态（`ready` / `ephemeral_ready` / `denied` / `unavailable`）。
   - `vault.run`：在宿主进程内把逻辑键名绑定为子进程环境变量执行，对 stdout 和 stderr 做流式脱敏后返回结果。
   - `vault.write_env`：校验目标文件位于工作区内且已被 `.gitignore` 覆盖，由宿主直接原子写入指定键值，只向调用方返回写入结果。
4. **双通道薄入口与外部 Agent 同步**：
   - 复用 `apps/core-app/src/main/modules/mcp-host` 注册上述 4 个零明文 MCP 工具（默认关闭，用户按需开启）。
   - 提供极薄的 `tuff vault` CLI 子命令（`list` / `ensure` / `run` / `write-env` / `sync-skill`），通过本机受鉴权通道调用 Tuff 主进程。
   - 复用 `packages/tuff-cli/src/cli/local-capabilities.ts` 扫描本机 Codex、Claude Code、OpenCode 等配置目录，一键同步标准 `SKILL.md`，约束模型统一通过 Vault 获取凭据而不在对话中索要明文。

### Phase 2：系统提权与能力扩展（后续迭代）

1. **系统密码与提权代理（`tuff vault askpass`）**：
   - 接入 `SUDO_ASKPASS`、`SSH_ASKPASS` 与 `GIT_ASKPASS`，支持“每次授权”与“预存高敏凭据（主密码包裹 + 命令摘要确认 / 短时租约）”双模式。
   - 为 macOS 提供原生 `pam_tid.so`（Touch ID 过 `sudo`）配置引导，默认避免落盘系统开机密码。
2. **零明文 HTTP 请求代理（`vault.http`）**：在宿主侧替换请求头模板占位符并脱敏响应体。
3. **跨平台补齐**：为 Windows 与 Linux 补齐生物识别/认证门禁与 `ASKPASS` 适配（Phase 1 保留接口抽象与显式 `unsupported` 提示）。

### 明确非目标（Non-goals）

- 不做独立隔离 CDP 浏览器、网页登录态托管、网页自动填表、扫码实时接管与声明式站点爬虫插件（该方向不纳入本项目首期）。
- 不向任何 LLM、MCP 客户端或外部 CLI 暴露 `get_plaintext` 或导出明文的工具接口。
- 不修改 CoreApp 现有 `secure-store` 禁止访问系统钥匙串 / `safeStorage` 的现行存储政策。
- 首期不合并或移除官方插件 `plugins/touch-totp-vault`：内置 Vault 负责 Agent 零明文代理与弹窗采集，`touch-totp-vault` 继续负责人工查阅与复制 2FA 验证码。

## 3. 核心用户旅程

### 3.1 旅程一：缺少 Token 时现场弹窗并盲注入执行

1. 终端中的 Claude Code 或 Codex 需要部署服务，运行 `tuff vault run --with CF_API_TOKEN -- wrangler deploy`（或调用 MCP 工具 `tuff_vault_ensure` + `tuff_vault_run`）。
2. Tuff 主进程查不到 `CF_API_TOKEN`，立即在桌面顶层弹出安全浮窗，展示调用方、用途说明与待执行命令 `wrangler deploy`。
3. 用户在掩码框输入 Token，勾选“仅本次使用”或“存入 Vault”，按 Enter 确认（按 Esc 立即拒绝）。
4. Tuff 在宿主侧把 `CF_API_TOKEN` 注入子进程环境变量执行命令，实时过滤 stdout/stderr 中的明文及编码变体，把脱敏输出返回给 Agent。

### 3.2 旅程二：零明文写入项目 `.env`

1. Agent 需要初始化本地项目的 `DATABASE_URL` 和 `OPENAI_API_KEY`，调用 `tuff_vault_write_env`（或 `tuff vault write-env`），指定 `.env` 路径、键映射与用途。
2. Tuff 核验目标路径在当前项目工作区内且命中 `.gitignore` 忽略规则；未命中 `.gitignore` 时默认拒绝并提示风险。
3. 缺失键通过顶层浮窗采集，已存键按策略放行后，宿主原子更新目标 `.env` 文件，只向 Agent 返回各键写入状态，不回显任何值。

### 3.3 旅程三：Vault 管理、主密码解锁与全局急停

1. 用户打开 Tuff 内置 Vault 管理页，分页表格中仅列出键名、备注、敏感等级（标准 / 高敏锁定）、授权模式（每次确认 / Touch ID / N 分钟租约）与最近调用时间。
2. 针对高敏条目，用户可启用 Vault 主密码二次加密；锁屏或空闲超时后自动锁定并清零内存派生密钥。
3. 发现异常调用时，用户可在 Vault 页或托盘菜单触发一键全局急停，所有进行中与后续调用立刻终止。

## 4. 质量、安全与合规约束

### 4.1 存储加密边界与诚实威胁模型

严格遵循 `docs/plan-prd/PRD-QUALITY-BASELINE.md` 第 4.3 节与 `docs/engineering/specs/frontend/privacy-data-lifecycle.md`：

- **禁止触碰系统钥匙串与 `safeStorage`**：CoreApp `secure-store` 继续只用本机随机根密钥 `config/local-secret.v1.key` 做 AES-256-GCM 加密，不引入 macOS Keychain、Windows Credential Locker、libsecret 或 Electron `safeStorage`。
- **三档存储分层**：
  - **仅本次内存态（`ephemeral`）**：仅存放于主进程内存缓冲区，单次执行结束或超时后立即清零，不写磁盘。
  - **标准加密态（`standard`）**：复用 CoreApp `secure-store` 加密存储（键前缀 `vault.`，purpose 为 `secret-vault-entry`）。
  - **高敏主密码锁定态（`locked`）**：在 `local-secret` 加密之外，再用用户主密码经 `scrypt` 派生的包裹密钥（KEK，Key Encryption Key）做 AES-256-GCM 二次加密；主密码不落盘，解锁态超时或系统锁屏时立即清零内存。
- **生物识别仅作人工门禁**：macOS 上调用 `systemPreferences.promptTouchID` 仅用于验证操作者本人并放行本次操作或解锁租约，不向系统钥匙串写入任何密钥材料。
- **威胁模型声明**：
  - **有效防护**：防止明文进入大模型上下文、聊天历史、上游模型供应商、模型拒收拦截、终端 stdout/stderr 日志、普通 JSON 配置文件与 Git 提交。
  - **不防护边界**：`standard` 档在未开启主密码二次包裹时，无法防止本机同用户且具备文件系统读权限的恶意进程同时读取 `local-secret.v1.key` 与 `secure-store.json`；高敏凭据与 Phase 2 预存系统密码必须强制使用 `locked` 档。如未来确需接入 OS Keychain，须单独修订 `PRD-QUALITY-BASELINE.md` 第 4.3 节。
- **隐私清册同步**：落地时必须同步更新 `docs/engineering/sensitive-data-inventory.json`，并通过 `corepack pnpm privacy:inventory:verify`。

### 4.2 跨层通信、UI 与性能约束

- **类型与传输**：主进程与渲染进程全部走 typed transport 与 domain SDK，禁止新增裸 `ipcMain` / `ipcRenderer` 或明文存储于 Pinia 持久化与 Web Storage。
- **前端与 i18n**：管理页与安全浮窗使用 TuffEx 原语，遵守 `tuffex-design-rules.md`；等待数据使用 `TxRowSkeleton` 与 `useDeferredLoading`；全部用户文案纳入 i18n message catalog，禁止硬编码中文回退或双语三元表达式。
- **性能预算**：CoreApp 启动关键路径新增 0 个串行 `await`；安全浮窗按需创建、关闭后销毁；流式脱敏器内存占用受单次滑窗上限约束，单次命令输出上限 64 KiB（与 `tool-gateway` 的 `truncateForModel` 一致）。

## 5. 验收标准

### 5.1 功能验收

1. **Beta 开关零回归**：`betaFeatures.secretVault` 关闭时，导航栏不展示入口、路由拦截跳回主页、`mcp-host` 不列出 Vault 工具，CLI 请求返回明确关闭原因。
2. **JIT 采集与盲注入**：在 Tuff 主窗口隐藏状态下，通过 `tuff vault run` 或 MCP 调用缺失键，桌面顶层弹出安全浮窗；用户输入并选“仅本次”后，命令正常拿到环境变量执行，返回输出不含明文，且 Vault 磁盘与列表中不留该条目。
3. **`.env` 写入保护**：对已在 `.gitignore` 中的 `.env` 执行 `vault.write_env` 成功更新指定键位且保留其他行；对未忽略文件或工作区外路径执行时明确拒绝。
4. **急停与审批隔离**：开启全局急停后，正在等待的弹窗立即取消，后续 MCP 与 CLI 请求全部返回拒绝错误码；即使 `tool-gateway` 处于 `full` 模式，Vault 的 JIT 采集、高敏锁定条目和写盘动作依然强制弹窗确认。
5. **外部 Agent 同步**：执行 `tuff vault sync-skill` 能按检测结果写入 `SKILL.md`，不篡改用户已有无关配置。

### 5.2 安全与质量验收

1. 全量验证命令、MCP 响应、审计记录与日志文件均通过明文泄漏扫描（覆盖原串、Base64、URL 编码与跨 chunk 切分）。
2. 核心规则与状态机通过密封单测（覆盖正常、零空、临界跳变与异常拒绝四象限，无硬编码 `sleep`，无固定端口或固定 `/tmp` 路径）。
3. 通过 `corepack pnpm privacy:inventory:verify`、对应包 `typecheck`、scoped lint 与 focused Vitest，并留存打包或独立运行态的人工端到端验证记录（如实区分单测与实机验证边界）。

### 5.3 文档验收

- 本 PRD 与 [secret-vault-contracts.md](../../engineering/specs/main-process/secret-vault-contracts.md) 口径一致；功能实现合入后同步登记至 `docs/engineering/specs/main-process/index.md` 与 `docs/plan-prd/01-project/CHANGES.md`。

## 6. 回滚、兼容与分期退场

- **配置门禁回滚**：通过 `appSetting.betaFeatures.secretVault`（Phase 1 初始默认 `false`）控制整体开关；出现严重问题时关闭开关即可彻底停用外部入口与 UI，不影响 CoreApp 其他功能。
- **存量数据零破坏**：Secret Vault 使用独立 SQLite 元数据/审计表与 `vault.` 专属 `secure-store` 键前缀，不改动现有 `auth.token`、AI Provider 凭据和插件 Secret，不会触发存量用户重新登录或重填密钥。
- **可逆清理**：用户可在设置页一键清空全部 Vault 条目与审计日志，同时物理删除对应 `secure-store` 密文键并清零内存态缓存。
