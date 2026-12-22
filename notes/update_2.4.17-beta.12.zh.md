# Tuff v2.4.17-beta.12 更新说明

## 摘要

- 120 项 T3 / IntelligentUI / Tuffer-Miko / 手机端 / 工程门禁闭环扩展（`#2507`）：落地 120 项差距闭环的核心实现与自动化测试覆盖，涵盖多 Agent 调度编排（对齐上游 T3 91/91 MCP 协议）、IntelligentUI 流式增量渲染与实时预览、Tuffer × Miko 协议模块与伴侣能力原语、手机端 E2EE 跨端指挥体验以及 DevOps/SecretVault/Harness 治理（其中 8 项依赖外部签名/三端实机打包门禁单独追踪）。
- TuffIntelligenceUI 流式沙盒与 T3 预览体验打磨（`#2505`）：引入双轨 `TuffIntelligenceUI` 流式生成式界面沙盒、主题与安全通信桥及 T3 风格预览面板。
- 四层 Agent Harness 遥测、性能基准与模型评测套件（`#2506`）：上线零 PII 单轮瀑布流遥测、零 Token 确定性性能基准、模型侧 Eval 评测集与 Harbor 基准套件。
- CoreBox 与生态稳定性修复（`#2503`、`#2504`）：修复 CoreBox 插件视图展开卡滞与共享会话崩溃，统一默认折射材质，精简 Nexus 双 Worker 架构并清退移动端 Mock 数据。

## 变更内容

- 多 Agent 调度与会话编排（`#2507`）：
  - **会话队列与 Worktree 生命周期（`L001`–`L010`）**：新增 SQLite `0063_session_orchestration_v2.sql` 迁移，支持 MCP 排队编辑/Steer 提升、运行中精准中断、批量会话孵化、置顶/归档/休眠组织治理、Checkpoint 分叉，以及 Worktree 状态自省、`startFromOrigin`、Setup 脚本、三方冲突合入与多仓编排。
  - **持久化定时触发与 Swarm 自愈流水线（`L011`–`L026`）**：收口外部 CLI 执行面并严格保持调度器决定执行器不变量，新增持久化 Cron/Webhook 编排调度、Swarm 白板与 Author→Verifier→AutoFix 自愈 DAG、Token/成本硬预算熔断、结构化输出契约、项目生命周期工具及 A2A 跨机联邦。
- IntelligentUI 流式生成式界面与实时预览（`#2505`、`#2507`）：
  - **流式增量渲染与纵深安全桥（`L027`–`L038`）**：以增量 DOM Morph 替代 500ms 全量 `srcdoc` 重建消除闪烁，补齐协议版本化与截断自愈、TuffEx 高阶组件与离线可视化运行时、跨刷新状态持久化、原生 `userActivation` 快照防伪造与 `ToolGateway` 门控 `invokeAction`，支持 Side Canvas 活态联动、DivisionBox 分离、CoreBox 钉选与 SHA-256 独立导出。
  - **实时预览、设备模拟与附件对齐（`L039`–`L050`）**：实现主进程 `html_preview` 视觉自检、多标签 `preview_*`（含无障碍树快照与 8 项 DOM 动作）、`device_*`（`simctl`/`adb`）、`t3_theme_*`、两阶段非图附件传输及 `evals/intelligence-ui` 质量评测集。
- Tuffer × Miko 集成基础设施与伴侣能力原语（`#2507`）：
  - **协议桥接与 IM 协调模块（`L051`–`L066`）**：实现模块化 `tuffer-miko` v2 WS/SecretVault 适配器、MikoBot A2A/ACP/WS 网关与 Sidecar 生命周期管理、`ImMultimodalAndOutboxCoordinator`（`DeliveryOutbox`、交互式审批卡与 OIU 摘要渲染）、Dream Markdown ↔ SQLite `ContextHygiene` 双向记忆同步、Skills/MCP 去重及 0-Hz 事件心跳并通过单测/集成测试验证（核心 MCP 工具已接线；`ImMultimodalAndOutboxCoordinator` 生产接线与实网外部 IM 发送链路待外部 Bot 运行时启用后接入）。
  - **桌面 Miko 伴侣原语（`L067`–`L074`）**：新增可停靠多 Agent 遥测状态支持、快捷动作原语及 `useMikoVoiceDualBrain` 双脑 ASR/TTS 组合式函数（均含单测覆盖；生产页 `HomePet` 目前仍保持空白会话 `petVisible` 条件下挂载，待后续接入 Home 宿主实时遥测与语音链路）。
- 手机端交互与跨端协同（`#2504`、`#2507`）：
  - **E2EE 持久身份与中继稳健性（`L075`–`L083`）**：实现持久化 ECDSA-P256 设备身份、多宿主切换、吊销与离线 Outbox，修复 Cloudflare `CompanionRelayRoom` 流式限流断链与休眠 Socket 恢复，补齐真实多轮历史、Parent→Child DAG 树、Kill-Switch、队列 Steer 与动态模型切换。
  - **审批、移动端 OIU 与原生能力桥（`L084`–`L098`）**：新增真实 Git Worktree Diff 行级审阅、原生设备生物识别高危审批门禁（当未注册原生生物识别插件时，如 Web 运行时，高危审批会直接降级返回 `confirm_fallback` 而跳过生物识别与额外弹窗校验）、无 `unsafe-inline` 的 `blob:`-CSP 移动端 OIU 沙盒与触控图表/表单、按住说话流式 ASR、加密二进制附件、远程桌面预览标注及 Swift/Kotlin 原生桥接模块。
- 工程闭环、安全评测与 CoreBox 修复（`#2503`、`#2504`、`#2506`、`#2507`）：
  - **研发工具链、凭据与治理（`L099`–`L120`）**：新增原生 PR/Issue/CI Watch 与 Review Guide 工具、多字段 JIT `request_secret`、ASKPASS 与零明文 HTTP 代理、全域流式密钥脱敏、插件宿主能力熔断、四层 Harness CI 门禁、Turn Waterfall 端内诊断、Pareto 自适应路由、云同步冲突归档/密钥轮换、原子配额与 Nexus 管理员审计控制台。
  - **CoreBox 与折射体系（`#2503`、`#2504`）**：修复 CoreBox 插件视图展开卡滞和共享会话崩溃，并统一工作区默认折射表面表现。
