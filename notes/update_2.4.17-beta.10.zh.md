# Tuff v2.4.17-beta.10 更新说明

## 摘要

- Tuff Mobile Companion 端到端加密移动端（`#2499`）：新增基于 Capacitor + Vue 3 的 `apps/tuff-mobile`，支持在 iOS、Android 与 PWA 上以 X25519 + AES-256-GCM 端到端加密接续桌面端 AI 会话，并提供加密 RPC 会话列表/读取、插话（Steer）、审批操作与流式订阅视图（生产环境会话事件实时推送尚待接入，当前仅在 Demo Host 启用）。
- 桌面端远程伴侣桥接与扫码配对界面（`#2499`）：在主进程新增 `remote-companion` 模块（`DP8 Cloud`），支持加密 RPC 会话桥接、保险库守卫、设备吊销、有界事件重放（`eventRing`），以及基于纯 SVG 二维码编码器的设置页配对面板。
- 盲中继服务与统一传输契约（`#2499`）：新增 `@talex-touch/utils/remote-companion` 共享协议契约并在 `apps/nexus-api` 中提供盲中继路由，配对握手完成后仅中继加密会话载荷，中继端无法读取会话明文。
- 移动端 TuffEx 体验加固与自动发布流水线（`#2499`）：加固 WebKit 毛玻璃降级、44px 粗指针触控热区与灵动岛安全区 Toast 层级，并新增 `.github/workflows/mobile-release.yml` 支持 TestFlight、Android APK/AAB 与 PWA 自动发布。

## 变更内容

- Tuff 移动端伴侣与 E2EE 协议（`#2499`）：
  - **移动端客户端（`apps/tuff-mobile`）**：提供跨端会话接续、加密会话读取、运行中插话、人工审批卡片、流式订阅视图（生产会话事件推送待与桌面会话总线接通）、移动端导航栏/抽屉/标签栏适配、灵动岛安全区 Toast 避让，并接入仓库级 lint 与测试门禁。
  - **共享加密传输契约（`@talex-touch/utils/remote-companion`）**：统一传输信封与配对载荷格式，补齐 Node 与 WebCrypto 跨运行时 E2EE 互通测试。
- 桌面端配对桥接与盲中继（`#2499`）：
  - **桌面端远程伴侣模块（`apps/core-app`）**：实现加密会话桥接、Vault 守卫、设备吊销、有界 WebSocket 重放、纯 SVG 二维码设置页配对面板，并完成 DP8 架构矩阵登记。
  - **盲中继路由（`apps/nexus-api`）**：落地配对握手与加密会话中继接口，支撑跨网络桌面端与移动端远程会话接续（配对建立后仅转发会话密文）。
- 移动端 TuffEx 加固与发布自动化（`#2499`）：
  - **TuffEx 移动端交互优化**：完善移动端 WebKit 玻璃态回退、触摸滚动回弹控制，以及抽屉、Toast 与流式胶囊的 44px 触控热区标准。
  - **移动端 CI 与发布流水线**：新增 `.github/workflows/mobile-ci.yml` 与 `.github/workflows/mobile-release.yml`，覆盖 Web/E2EE 互通验证、iOS/Android 原生准备、TestFlight 分发、Android APK/AAB 构建与 PWA 发布。
