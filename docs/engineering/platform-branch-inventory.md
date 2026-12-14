# 平台分支归类清单

> 2026-08-07 对 `apps/core-app/src/main` 的实测归类，服务于 [#349](https://github.com/talex-touch/tuff/issues/349)。
> 该 issue 明确要求「每一处受审分支都要归类；**不得使用只看数量的迁移目标**」，本文档因此按用途分类，而非按文件计数排序。

## 先纠正一个数字

`process.platform` 在 `src/main`（不含测试）共出现 **296** 次，但其中不是分支的占相当比例：

| 用途 | 次数 | 说明 |
|---|--:|---|
| 比较（`===` / `!==`） | **209** | 真正的分支 |
| `switch (process.platform)` | **2** | 真正的分支 |
| 作为数据传递（`platform: process.platform`） | **53** | 遥测/诊断字段，不是决策 |
| 模板字符串、日志、类型默认值 | 32 | 同样不是决策 |

**把 296 当作迁移目标会高估 41%。** 有 11 个文件的全部出现都属于数据传递，其中 `screenshot-service.ts` 一个就有 8 处——它们出现在「平台分支」统计里纯属统计口径问题，不该进任何迁移计划。

## 分类

### A. 原生/后端边界 —— 保持显式

平台切换发生在能力本身只存在于某个系统的地方。验收条 3 要求这类**保持显式并留档**。

- `modules/box-tool/addon/files/everything-provider.ts`（32）：Everything 是 Windows 独有产品，全部分支为 `=== 'win32'`，其余平台返回 `unsupported`。
- `modules/box-tool/addon/apps/{darwin,win,linux}.ts`：按平台拆分的应用扫描后端。
- `modules/native-capabilities/*`：原生 addon 的可用性判定。

**但其中混有可去除的重复**：`everything-provider.ts:325-330` 连续六行各自重新求值 `process.platform === 'win32'` 来拼一个状态对象。那是**一个**决策被写了六遍，属 D 类，不是六处边界。

### B. 策略/能力决策 —— 应归入具名 adapter

同一个三路判断在多处重复，且需要类型化结果。这是验收条 2 的目标。

- `modules/system/platform-permission-service.ts`（25）：darwin/win32/linux 三路权限判定，是**最典型的候选**。
- `modules/system/desktop-shortcut.ts`（4）、`modules/quick-ops/quick-ops-system-service.ts`（5）、`modules/clipboard/clipboard-autopaste-automation.ts`（5）：同型的三路能力判定。

### C. adapter 层自身 —— 位置正确

- `modules/platform/capability-adapter.ts`（22）：它**就是** adapter，分支写在这里是对的。注意它用的是裸 `process.platform` 而非 `withOSAdapter`。

### D. 偶发重复 —— 一个决策被写多遍

不是策略问题，是同一个布尔值没有提取。

- `everything-provider.ts:325-330`（6 处 → 1 个 `isWindows` 常量）
- `modules/box-tool/addon/apps/app-provider.ts`：已有 `private readonly isMac`（440 行，好写法），但 1469 / 1586 行仍重复 `!this.isMac && process.platform !== 'win32'`。

### E. 数据传递 —— 不是分支

上表 53 处。`plugin-module.ts` 的 14 处**全部**属于此类，它在「平台分支」排行里位列第六完全是误读。

## 类型化 Adapter 契约与当前采用情况

`packages/utils/electron/env-tool.ts` 已在保留向后兼容的 `withOSAdapter<R, T>()` 之外，新增类型化三态结果契约 `withOSAdapterResult<R, T>(options)`（输出 `OSAdapterStatus = 'supported' | 'degraded' | 'unsupported'`、`OSAdapterResult<T>` 联合类型，以及 `reasonCode` / `recovery`、可选 `onBeforeExecute` 和纯单测 `platform` 覆盖），并从 `packages/utils/electron/index.ts` 重新导出。

### 2026-12-15 实测复盘（`apps/core-app/src/main` 非测试文件，共扫描 1,205 个文件 / 143 个含 `process.platform`）

| 用途 | 次数 | 说明 |
|---|--:|---|
| 比较（`===` / `!==`） | **301** | 条件分支判定（含原生/后端边界与剩余策略分支） |
| `switch (process.platform)` | **2** | 显式 switch 分支 |
| 数据传递 / 参数转发 | **125** | telemetry、平台元数据与参数透传（如 `platform: process.platform`） |
| 模板字符串 / 日志 / 类型注解 | **2** | 日志与类型表达，非运行期分支 |
| **合计** | **430** | （较 2026-12-06 新增 74 个非测试文件后，总量仍持平 430；本次 4 个 B 类文件共消除 20 处 `process.platform`，其中 12 处比较分支归零） |

> 历史对照（2026-12-06）：1,131 非测试文件 / 132 个含 `process.platform`，合计 430 处（302 比较 + 2 switch + 121 数据传递 + 5 模板/日志/类型注解），`withOSAdapterResult` 采用 2 个文件。

- **`withOSAdapter`（5 个文件）**：`core/startup-version-guard.ts`、`modules/box-tool/addon/apps/app-launch-adapter.ts`、`modules/box-tool/addon/apps/app-scanner.ts`、`modules/system/active-app.ts`、`modules/system/wallpaper-adapter.ts`。
- **`withOSAdapterResult`（6 个文件）**：
  - `modules/system/platform-permission-service.ts`：三路权限判定（`checkAccessibility`、`checkNotifications`、`checkMicrophone`、`checkScreenRecording`、`checkAdminPrivileges`、`checkFileAccess`、`checkFullDiskAccess`、`checkFileAccessRoots`、`requestPermission`、`openSystemSettings`、`resolveDefaultFileAccessPath`）已收敛至 `withOSAdapterResult` / `osAdapterUnsupported`，非测试代码 `process.platform` 出现次数从 **26** 降至 **5**（保留 macOS TCC/mdutil、Windows 管理员检查、默认值读取与参数转发等真实原生边界）。
  - `modules/box-tool/addon/apps/services/app-index-evidence-service.ts`：`getPlatformEvidenceKeys()` 已通过 `withOSAdapterResult` 统一 darwin/win32/linux 与未知平台降级键列表（从 `app-provider.ts` 拆出）；`app-provider.ts` 现余 **12** 处（`isMac` 字段 + macOS mdls/Windows 扫描边界）。
  - `modules/system/desktop-shortcut.ts`：`resolvePlatformShortcutCommand()` / `sendPlatformShortcutResult()` / `sendPlatformShortcut()` 已收敛至 `withOSAdapterResult`（显式 `supported` / `degraded` / `unsupported` + `reasonCode` / `recovery` + 未知平台 fail-closed），`process.platform` 从 **4** 降至 **0**（新增纯单测 `desktop-shortcut.test.ts`）。
  - `modules/quick-ops/quick-ops-system-service.ts`：电池探测 `resolveBatteryStatusProbe()` / `readBatteryStatusResult()` / `createBatteryStatusInfo()` 已收敛至 `withOSAdapterResult`，策略比较分支从 **3** 降至 **0**，文件总计从 **5** 降至 **2**（仅保留 `createDiagnosticsInfo` / `createSystemInfo` 的 E 类元数据透传；新增 `quick-ops-system-service.test.ts`）。
  - `modules/quick-ops/quick-ops-network-service.ts`：系统代理探测 `resolveSystemProxyProbe()` / `readSystemProxyResult()` 与端口进程探测 `resolvePortProcessProbe()` / `getPortProcessInfoResult()` 已收敛至 `withOSAdapterResult`（未知平台 fail-closed 返回 `unsupported` / `degraded`，非法端口返回 `degraded`），`process.platform` 从 **8** 降至 **0**（新增 `quick-ops-network-service.test.ts`）。
  - `modules/clipboard/clipboard-autopaste-automation.ts`：新增 `resolveClipboardAutoPastePolicy()` 并在 `simulatePasteCommand()` 中先于能力探测执行 `withOSAdapterResult` 策略守卫（`darwin` / `win32` / `linux` / 能力降级 / 未知平台 fail-closed），`process.platform` 从 **6** 降至 **1**（仅保留 `getPlatform()` 默认诊断元数据回退；补齐 `clipboard-autopaste-automation.test.ts` 平台矩阵单测）。

### 后续 B 类迁移优先级

- 保持 A 类显式原生边界不动（`everything-provider.ts`、`addon/apps/{darwin,win,linux}.ts`、`native-capabilities/*`）。
- 上述清单中的核心 B 类三路策略文件（`platform-permission-service.ts`、`desktop-shortcut.ts`、`quick-ops-system-service.ts`、`quick-ops-network-service.ts`、`clipboard-autopaste-automation.ts`）已完成 `withOSAdapterResult` 收敛；后续可按需评估 `modules/box-tool/addon/system/system-actions-provider.ts`（12 处比较）、`modules/flow-bus/native-share.ts`（7 处比较）与 `modules/tray/tray-manager.ts`（14 处比较）等三路交互动作。
- `plugin-module.ts`（当前 29 处中 16 处为数据传递）与 `native-capabilities/screenshot-service.ts`（8 处全为数据传递）继续按 E 类/平台元数据透传处理，不强行改写为策略分支。
