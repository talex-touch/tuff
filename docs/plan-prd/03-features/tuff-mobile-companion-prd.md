# PRD：Tuff Mobile Companion v1

> **状态**：实现中 · Shared Protocol / CoreApp Host / Blind Relay / Loopback Demo 已落地
> **日期**：2026-12-19
> **负责人范围**：移动伴侣共享协议、CoreApp Desktop Host Bridge、Cloudflare Blind E2EE Relay、loopback demo host
> **关联基线**：[`PRD-QUALITY-BASELINE.md`](../PRD-QUALITY-BASELINE.md)
> **关联契约**：[`tuffer-session-orchestration-prd.md`](./tuffer-session-orchestration-prd.md)、[`personal-agent-interop-prd.md`](./personal-agent-interop-prd.md)、[`a2a-protocol-contracts.md`](../../engineering/specs/main-process/a2a-protocol-contracts.md)、[`session-orchestration-contracts.md`](../../engineering/specs/main-process/session-orchestration-contracts.md)

## 1. 北极星目标

让用户在 iPhone、Android 手机或 PWA 上安全地观察和引导桌面 Tuff 会话。移动端可以查看会话列表、读取消息、实时订阅流、发送普通消息、`steer`、排队消息、创建会话、取消会话、处理 Human Inbox，以及快速捕获笔记。桌面端始终拥有执行权、凭据和本地控制面，移动端是一层受限的实时伴侣界面。

成功标准包括以下结果。

- 用户通过一次二维码配对，在局域网优先的条件下进入桌面实时会话。
- 局域网不可达时，客户端自动切换到 Cloudflare blind relay，业务 payload 仍由端到端密文承载。
- 桌面进程关闭 Remote Companion 时不监听端口，不创建 relay 连接，不产生后台网络活动。
- 移动端可恢复断线前的事件游标，避免刷新后丢失未读流事件。
- `permission_approval`、`budget_escalation` 与 `secret_vault_handoff` 均保持 fail-closed 语义。

## 2. 目标用户与非目标

### 2.1 目标用户

- 在桌面运行 Tuff，并希望离开电脑后查看编码、研究或自动化会话的用户。
- 需要在手机上批准低频的人类决策，但希望命令执行仍留在桌面宿主的用户。
- 需要通过浏览器快速录制移动端体验或做产品演示的开发者。

### 2.2 非目标

- 移动端执行任意 shell、直接读取桌面文件、访问插件 API 或读取本地凭据。
- 将 `orchestration_*` 表同步到云端。
- 让 Cloudflare 看到会话标题、消息、diff、命令、Inbox 内容或密钥。
- 用移动端替代 CoreApp 的本地 Host UI、Tool Gateway 或权限门禁。

## 3. 总体架构

```mermaid
flowchart LR
  Mobile["iOS / Android / PWA\nRemoteCompanionClient"] -->|LAN WebSocket\nE2EE frames| Host["CoreApp Main\nRemoteCompanionModule"]
  Mobile -. "LAN failed" .-> Relay["Cloudflare Durable Object\nCompanionRelayRoom"]
  Host -. "opaque E2EE frames" .-> Relay
  Host --> SDK["Shared Protocol + Crypto SDK"]
  Host --> Orch["SessionOrchestrationModule\nHumanInboxService\nFloatingNotes"]
  Mobile --> SDK
  Relay -->|forward only| Mobile
```

### 3.1 组件职责

| 组件 | 责任 | 明确禁止 |
| --- | --- | --- |
| `packages/utils/remote-companion` | wire contract、URI 校验、ECDH/HKDF/AES-GCM、重放保护、LAN→Relay reconnect | 引用 Electron、访问文件系统、保存私钥 |
| `remote-companion` transport domain | CoreApp Renderer 到主进程的 typed API | 插件调用 host-only API |
| `RemoteCompanionModule` | 配置、密钥生命周期、配对设备、IPC host ownership、监听器生命周期 | 使用系统钥匙串、`safeStorage` 或普通 JSON 保存秘密 |
| `CompanionServer` | loopback WebSocket、握手、RPC、事件 ring、256 KiB cap | 在握手前处理业务 payload |
| `CompanionRelayRoom` | 验证 room membership、限速、转发密文、短期内存缓存 | 解密、落 D1、落 R2、记录会话 payload |
| 移动端 | 展示和发起受限 RPC | 裸 shell、Secret Vault 明文、绕过 Human Inbox |

## 4. Shared Wire Contract v1

### 4.1 Pairing URI

URI 形式为 `tuff://pair?d=<base64url(JSON)>`。payload 包括 `hostId`、`hostName`、`platform`、可选 `lanUrl` / `relayUrl`、`roomId`、`hostPublicKeyB64`、短期 `pairingCode` 和 `expiresAt`。解析器拒绝未知 scheme、缺失字段、非法 base64、非法平台、非法标识符和过期 payload。

### 4.2 事件与实体

- `CompanionSessionSummary` 映射 Lead、Worker、Peer 会话，以及 `idle`、`working`、`waiting_human`、`completed`、`failed` 状态。
- `CompanionStreamEvent` 使用宿主递增 `seq`，用于 `sessions.subscribe(afterSeq)` 的回放。
- `CompanionInboxItem` 映射 permission approval、human question、budget escalation 和 desktop-only secret handoff。
- RPC 方法固定为 `host.info`、`sessions.list`、`sessions.read`、`sessions.subscribe`、`sessions.send`、`sessions.create`、`sessions.cancel`、`inbox.list`、`inbox.resolve`、`notes.quickCapture`。

### 4.3 加密边界

1. 双端优先尝试 Web Crypto `X25519`，运行时不支持时回退 `P-256`，key envelope 显式携带曲线。
2. ECDH shared secret 经过 HKDF-SHA256 派生，salt 绑定 `roomId + pairingCode`，info 固定为协议版本字符串。
3. 每个业务 frame 使用 AES-256-GCM，AAD 绑定版本、序号和发送者，frame 形态为 `{ v, iv, ct, seq, sender }`。
4. 接收端按 sender 维护单调序号。重复、倒退或认证失败的 frame 被拒绝并关闭连接。
5. `hostPublicKeyB64` 只用于握手身份确认和指纹展示。私钥只存在运行内存或 `secure-store.ts` 的 `local-secret` 加密值中。

### 4.4 Relay 零知识边界

Cloudflare Durable Object 仅看到 WebSocket upgrade、room id、role、membership token 和不透明 frame bytes。它可以执行 frame byte size、membership token、每 token rate limit、连接数量和内存 TTL 检查。它不得解析 `ct`，不得将 frame 写入 D1、R2、KV 或日志。

## 5. CoreApp Desktop Host

### 5.1 生命周期

- `enabled`、`lanEnabled`、`relayEnabled` 均持久化到主存储配置。
- host id、host ECDH key envelope、paired device records 只保存到 `secure-store.ts`。
- `onInit` 只注册 typed transport handler，并异步 hydration。它不阻塞启动，不绑定 socket，不生成网络连接。
- 只有 `enabled && lanEnabled` 同时成立时才启动 loopback listener。
- `onDestroy` 关闭 WebSocket、清理 pairing、释放所有 transport disposer。

### 5.2 Host-only IPC

以下事件均调用 `assertHostOwned(context)`。

- `remote-companion:api:get-state`
- `remote-companion:api:set-enabled`
- `remote-companion:api:set-lan-enabled`
- `remote-companion:api:set-relay-enabled`
- `remote-companion:api:set-port`
- `remote-companion:api:create-pairing`
- `remote-companion:api:revoke-device`

### 5.3 RPC 安全策略

- `executorProfileId` 默认显式为 `default-pi`，外部 CLI 只能使用明确的 `profile:cli:*`。
- orchestration 表保持 Local-Only，移动端只能经实时 E2EE live channel 访问。
- permission approval 继续通过 `HumanInboxService.resolvePermissionApprovalFromHost`，移动端不能伪造批准身份。
- secret vault handoff 在移动端直接返回 `DESKTOP_ONLY_SECRET_VAULT`，不发送 secret reference 的明文价值或可兑换 token。
- 所有 RPC frame 受 256 KiB 上限，事件 ring 受固定条数上限。

## 6. 移动端平台架构

### 6.1 iOS

- 原生 SwiftUI 壳或 Capacitor 壳承载 WKWebView。
- Web Crypto 使用 WKWebView 的标准 `globalThis.crypto.subtle`。
- QR 扫描只向 JS bridge 传入 pairing URI，不把 host secret 写入剪贴板或系统共享历史。
- App 进入后台时断开活跃 socket，恢复前台后用 `afterSeq` 重新订阅。推送只携带通用提醒，不携带会话 payload。

### 6.2 Android

- 原生 Compose 壳或 Capacitor 壳承载 WebView。
- 通过 Android 系统扫码能力获得 pairing URI，密钥材料保持在 Web Crypto 内存或平台安全容器的受控包装层。
- 前台恢复时优先尝试局域网地址，失败后使用 relay。
- WorkManager 只负责有限的连接恢复提示，不在后台执行桌面命令。

### 6.3 PWA

- Service Worker 缓存静态资源，实时通道由页面生命周期控制。
- PWA 不把 pairing payload 写入 IndexedDB。若产品需要“记住设备”，只能保存经过用户确认的受控加密 envelope。
- 浏览器关闭后默认丢失会话密钥，重新扫码或使用用户批准的设备恢复流程。

### 6.4 Capacitor 统一层

Capacitor 只提供扫码、分享、通知和生命周期桥接。RPC、协议解析与 E2EE 仍来自同一份 `packages/utils/remote-companion`，避免 iOS、Android、PWA 三份 wire implementation 漂移。

## 7. 可观测性与隐私

- 允许记录连接状态、错误 code、协议版本、host id hash、设备指纹 hash 和事件 seq 范围。
- 禁止记录 pairing code、membership token、密文 frame、RPC params、会话消息、diff、命令、cwd 与密钥材料。
- Relay 指标只保留连接数、拒绝原因、frame bytes、rate-limit 次数和延迟分位数。
- 所有错误向移动端返回稳定 code，详细内部异常只进入脱敏的主进程日志。

## 8. 验收清单

### 8.1 自动化验收

- [x] Pairing URI 编解码、严格字段校验和过期拒绝。
- [x] X25519/P-256 ECDH、HKDF-SHA256、AES-256-GCM frame round-trip。
- [x] 单调 replay guard 拒绝重复 frame 与倒退序号。
- [x] CoreApp loopback WebSocket 实际握手与加密 RPC。
- [x] `sessions.subscribe(afterSeq)` 事件回放与 ring cursor。
- [x] `steer`、Human Inbox approval 和 secret vault fail-closed。
- [x] 插件 transport context 被 `assertHostOwned` 拒绝。
- [x] Relay frame cap、内存 ring 上限、TTL 和 per-token rate limit。
- [ ] Cloudflare preview worker 的真实 Durable Object WebSocket upgrade。
- [ ] iOS 真机局域网断网恢复与后台恢复。
- [ ] Android 真机扫码、后台恢复与通知权限路径。

### 8.2 产品验收

- [ ] 新安装默认无监听端口。
- [ ] 用户启用 LAN 后能生成二维码，二维码过期后无法继续配对。
- [ ] 断开局域网后客户端能切换 relay，移动端看不到切换造成的业务数据缺口。
- [ ] 手机无法执行 shell、读取明文 secret、调用插件 API 或写入 orchestration sync payload。
- [ ] 撤销设备后，旧设备的下一次握手失败，其他设备保持可用。
- [ ] CoreApp 退出时 listener、relay socket 和定时器均释放。

## 9. 回滚策略

### 9.1 功能开关回滚

将 `remoteCompanion.enabled` 设置为 `false`，主进程关闭 listener 并清除内存中的 active pairing。该操作不删除本地 orchestration 数据，也不影响桌面会话。

### 9.2 Relay 回滚

停止发布 `CompanionRelayRoom` binding，客户端保留 LAN-first 能力。服务端返回 503 时客户端直接展示“局域网可用性”提示，不把任何 payload 降级到 HTTP 明文。

### 9.3 协议回滚

协议版本固定在 `v: 1`。若发现兼容性或安全问题，桌面端可拒绝所有移动握手并保留本地会话。新版本使用新的 URI 版本或 room namespace，不复用旧 pairing code。

### 9.4 数据清理

撤销设备只标记 secure-store 中的设备记录，必要时可轮换 host identity key。Relay 缓存为内存态，实例销毁后自然消失。禁止通过回滚脚本触碰 `orchestration_*` Local-Only 表。

## 10. 发布门槛

- Shared SDK 测试、CoreApp loopback 测试、Nexus relay 测试全部通过。
- `packages/utils`、CoreApp node typecheck、Nexus API typecheck 通过。
- `git diff --check` 通过，变更中不包含 token、密钥、运行日志或临时录屏。
- 在 macOS Apple Silicon、Windows、Linux 至少完成桌面 listener 的 off-by-default 与 close teardown smoke。
- iOS/Android 真实设备验收完成后，才开放 relay 默认开关。初始版本保持 `relayEnabled: false`。
