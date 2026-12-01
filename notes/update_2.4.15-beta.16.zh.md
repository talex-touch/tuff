# Tuff v2.4.15-beta.16 更新说明

## 摘要

- Secret Vault Broker Phase 1、A2A Host 与五款启动器导入（`#2377`、`#2389`）：落地主进程密钥代理 Secret Vault Broker（`0059_secret_vault`、加密存储、回环桥接、无明文执行器、输出脱敏、设置页与零明文 `tuff vault` CLI），将 `a2a-host` 接入启动流、类型化 SDK 与设置页并补齐回环联调测试，同时支持从 Alfred、Raycast、uTools、Rubick、HapiGo 导入数据。
- 记忆治理 P2、运行时启动恢复与主进程公理化矩阵解耦（`#2349`、`#2368`、`#2374`、`#2386`、`#2389`）：新增 `0058_intelligence_memory_scope_ref` 工作区/项目作用域隔离，将 `AppProvider` 持久化收敛至 `AppIndexPersistenceService`（R9），主进程模块完成严格下三角 8x8 公理化矩阵解耦，新增有界 Working 轨迹面板，并加固 Agent 运行时启动恢复与文件索引监听防风暴。
- 全仓安全加固、Store 重构与 CoreBox M3（`#2355`–`#2361`、`#2366`–`#2367`、`#2370`、`#2372`–`#2373`、`#2385`）：系统性收紧插件、IPC、SSRF、SQLite、原生能力、Widget 沙箱/CSP 与 Nexus 鉴权边界；统一 CoreBox M3 底部栏（MetaK + 插件 README 面板）；重构插件商店并默认启用 GitHub/NPM 源；按 Space 隔离浏览器工作区标签；升级 `cross-spawn` 至 `7.1.0`。
- Nexus Razor 拆包、控制台与 i18n 收口（`#2362`、`#2369`、`#2371`、`#2389`）：将 Nexus 解耦为 `nexus-api`、`tuff-web` 与 `nexus-console` 三个 Worker，升级 AI 供应商抽屉配置与协议自适应探测，修复带查询参数控制台路由的 404 语言重定向循环，并清空 Nexus 中文 `t()` 回退字面量且启用守卫。
- TuffEx 多框架套件（`0.9.7`–`0.9.11`）、独立 SSG 文档站与 OIDC 发包（`#2343`–`#2348`、`#2350`–`#2353`、`#2363`–`#2365`、`#2378`–`#2384`、`#2387`–`#2388`）：交付 React/Web Components 全量 99/99 Basics 与 Pro Suite，新增 `TxDeviceMockup`、`TxMetricCard`、`TxNeonText`、`TxDataMosaic` 等组件，将 TuffEx 文档拆分为 `/tuffex/*` Nuxt SSG，将 TuffEx npm 发布切至纯 OIDC 受信发布，并修复 Linux 发版 AppImage 冒烟提取的相对路径问题。

## 变更内容

- Wave 2 收敛：Secret Vault Broker Phase 1、A2A Host、五款启动器导入、记忆治理 P2、Nexus i18n 与索引 R9（`#2377`、`#2389`）：
  - 落地 Secret Vault Broker Phase 1（`0059_secret_vault` 数据表、加密存储 `crypto-store`、本地回环 `bridge-server`、隔离审批窗 `prompt-window`、无明文执行 `blind-runner`、`.env` 写入器、输出脱敏 `redactor`、`SettingSecretVault.vue`、MCP 隔离测试及零明文 `tuff vault` CLI）；打包实机交互验收仍在 `docs/engineering/reports/wave2-release-readiness-2026-12-01.md` 持续跟进。
  - 将 `a2a-host` 接入 CoreApp 启动序列、渲染端类型化 SDK（`use-a2a-host-sdk`）、`SettingA2aHost.vue` 与回环互通测试；同步收敛外部 CLI 会话状态、轮次指标统计与 `LocalKnowledgeEngine` 本地嵌入混合检索。
  - 交付 Alfred、Raycast、uTools、Rubick、HapiGo 五款启动器的本地发现、解析、目标写入、SDK 与 `SettingLauncherImport.vue` 界面。
  - 新增 `0058_intelligence_memory_scope_ref` 迁移，强制工作区/项目级记忆 fail-closed 作用域隔离、原子替换与墓碑保留。
  - 清除 Nexus 中的中文 `t()` 内联回退文案，补齐中英语言键并接入 CJK 回退覆盖守卫。
  - 将 `AppProvider` 数据库变更收敛至类型化 `AppIndexPersistenceService`（R9），保持 `app-provider.ts` 位于模块行数棘轮上限之下。
- CoreApp 架构解耦、启动恢复与运行时稳定性（`#2349`、`#2366`–`#2368`、`#2372`–`#2374`、`#2386`）：
  - 主进程模块收敛至严格下三角 8x8 MIT 公理化设计矩阵（`secret-vault` 归入 DP2 Security、`launcher-import` 归入 DP5 Plugin，零上三角依赖）。
  - 增强 Agent 运行时 SQLite 忙锁启动恢复并保留已安装 CLI 配置，抑制构建产物目录触发的文件索引监听风暴，消除 `beforeunload` 期间的存储写入风暴并丰富事件循环卡顿归因。
  - 新增有界 Working 轨迹面板并修复流式工具/Markdown/推理强度显示，按 Space 隔离浏览器工作区标签并加固工作区文件预览，统一 CoreBox M3 底部栏（MetaK、全宽错误横幅与 `TxTabs` README 面板），上线新版插件商店及默认 GitHub/NPM 源。
- 全仓安全边界加固（`#2355`–`#2361`、`#2385`）：
  - 覆盖插件隔离、网络 SSRF 校验、更新器交接、归档解压、IPC 守卫、AI/CLI/MCP 边界、SQLite/WAL、BoxTool 检索启动链路、原生能力、语音运行时、剪贴板、Widget 沙箱/CSP/SVG 清洗，以及 Nexus 认证、设备绑定、计费与后台管理控制。
  - 升级 `cross-spawn` 至 `7.1.0` 以响应 `GHSA-ghv9-86vm-4v8m`。
- Nexus Razor Worker 拆分与控制台修复（`#2362`、`#2369`、`#2371`）：
  - 将 Nexus 拆分为 `nexus-api`、`tuff-web` 与 `nexus-console` 三个独立 Cloudflare Worker；AI 供应商配置改为抽屉交互并支持模型拉取、在线连通性测试及 Completions/Responses/Messages 协议自适应；修复带查询参数的控制台路由 404 语言重定向循环。
- TuffEx（`0.9.7`–`0.9.11`）、TDS 门禁、独立文档站与发版链路加固（`#2324`、`#2343`–`#2348`、`#2350`–`#2353`、`#2363`–`#2365`、`#2378`–`#2384`、`#2387`–`#2389`）：
  - 在 `tuffex-core`、`tuffex-react` 与 `tuffex-wc` 交付 99/99 Basics Suite 与 Pro Suite，并新增 `TxDeviceMockup`、`TxDistortionWave`、`TxVoiceRing`、`TxPixelField`、`TxMotionButton`、`TxMetricCard`、`TxNeonText`（`0.9.10`）与 `TxDataMosaic`（`0.9.11`）。
  - 将 TuffEx 文档独立为 `/tuffex/*` Nuxt SSG 站点，补齐 TDS CI 令牌门禁与共享主题 SDK，将 TuffEx npm 发布切为纯 OIDC 受信发布并支持令牌告警自动关闭，并在 Linux 发版冒烟步骤中提取 AppImage 前以 `realpath` 解析绝对路径。
