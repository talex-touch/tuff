# PRD: 跨平台内置软件索引目录、区域/画像先验权重与两阶段排序（App Prior Catalog & Two-Stage Ranking）

> 状态：Active — Phase 0–3 实施中（方案 A 已锁定：独立公开仓 `talex-touch/tuff-app-catalog` + 多镜像签名 CDN 热更新）
> 创建时间：2026-12-19
> 质量基线：[PRD-QUALITY-BASELINE.md](../../PRD-QUALITY-BASELINE.md)
> 维护治理：[app-prior-catalog-maintenance.md](../../../engineering/specs/main-process/app-prior-catalog-maintenance.md)（月度 30 天 AI 刷新机制）
> 关联规范与活审计：
> - [app-semantic-catalog-contracts.md](../../../engineering/specs/main-process/app-semantic-catalog-contracts.md)
> - [recommendation-freshness-contracts.md](../../../engineering/specs/main-process/recommendation-freshness-contracts.md)
> - [search-hotpath-contracts.md](../../../engineering/specs/main-process/search-hotpath-contracts.md)
> - [catalog-service-boundary.md](../../../engineering/catalog-service-boundary.md)
> - [search-crossplatform-audit.md](../../../engineering/reports/search-crossplatform-audit.md)

---

## 0. 核心产品原则（已确认）

1. **用户实际体验优先**：
   - **零打扰冷启动**：不靠繁琐问卷卡住新用户，默认 100% 本地静默识别平台、区域与已装软件角色画像；新装首次唤起 CoreBox，首行 5 宫格直接展示最可能马上用到的主力已装应用（如中国用户首屏即见微信/Chrome/VS Code/飞书/终端或 Figma），默认设置项顺延至下方 `proposed` 列表，而非霸占黄金槽位。
   - **真实习惯瞬间接管**：先验权重只做“暖启动与平局破冰”；用户只要真正启动某款软件 **1 次**，真实行为分立刻压过静态先验，绝不与用户习惯拧着来。
2. **离线内置打底 + GitHub/CDN 静默热更新**：
   - 客户端随包**内置一份完整离线基线**（`packages/utils/search/app-catalog/`），断网/首次启动毫秒可用；
   - 同时以 **独立公开 GitHub 数据仓 `talex-touch/tuff-app-catalog` + 多镜像签名 CDN** 承载高频热更新，新爆款软件、更名（如 `WeChat.exe` → `Weixin.exe`）、区域趋势调整**无需等桌面端发版、无需登录账号、无需重启客户端**即可后台验签热生效；网络异常时静默兜底内置基线，永不弹错误打扰用户。

---

## 1. 最终目标（Final Goal / North Star）

### 业务目标
1. **开箱即懂用户的冷启动与同分排序**：Tuff 首次安装或搜索尚无历史记录的应用时，能基于用户的 **操作系统（macOS / Windows / Linux）× 国家/语言区域（CN / US_GLOBAL / HK_TW / JP / KR / EU 等）× 职业画像（通用 / 开发者 / 设计师 / 产品办公 / 创作者 / 学术 / 娱乐）**，直接给出符合直觉的基础先验排序。
   - 例：中国大陆用户搜 `聊天` / `im` / `w` 或打开空态推荐，**微信 / QQ / 飞书 / 钉钉** 自然排在 WhatsApp / Word 之前；
   - 例：美国开发者用户打开空态推荐或搜 `s` / `chat`，**Slack / VS Code / Cursor / Terminal / Chrome** 优先浮现；
   - 例：设计师用户搜 `设计` / `f` / 空态推荐，**Figma / Photoshop / Sketch / Blender** 获得清晰前置。
2. **两阶段排序平滑交接（先验打底 → 行为接管）**：内置权重仅作 **第一阶段基础先验（Prior）**；一旦用户产生真实执行行为（`item_usage_stats` 有效执行记录 + `QueryCompletionService` 前缀补全学习），**第二阶段个性化重排** 迅速接管，绝不让静态内置表压制用户的真实习惯（例如习惯用 Telegram 的中国用户，启动 1 次后即可在同匹配层反超未启动的微信）。
3. **最大化软件跨平台索引覆盖与可维护性**：收敛当前代码库中分散在 4 处的硬编码应用清单，建立统一的跨平台软件知识目录（覆盖 macOS `bundleId`/`.app`、Windows `AUMID`/`.exe`/快捷方式名、Linux `.desktop`/`WMClass`/Flatpak/Snap），补充丰富的多语名称、简称、俗称、拼音与分类语义词；并建立 **月度（30 天）AI 协同更新治理机制** 写入仓库 Markdown 入口，确保内置软件清单不随生态演进而陈旧。

### 工程目标（可验证）
1. **单一事实源（Single Source of Truth）**：将现有的 4 份分裂目录（[app-semantic-catalog.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-semantic-catalog.ts)、[app-tool-source-catalog.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-tool-source-catalog.ts)、[app-category-rules.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/app-category-rules.ts)、[semantic-profile.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/semantic-profile.ts)）统一为一份零运行时依赖的声明式模块化目录，核心数据层落地于 `@talex-touch/utils`（`packages/utils/search/app-catalog/`）。
2. **热路径零回退**：
   - 先验权重在 `AppSearchCatalogService` 加载/画像变更时**预计算一次**，单次击键搜索增量耗时 **< 1 ms**（严守 80 ms Fast 层预算与 [search-hotpath-contracts.md](../../../engineering/specs/main-process/search-hotpath-contracts.md)）。
   - 启动关键路径 **0 新增串行 `await`**，**0 新增磁盘扫描**。
3. **排序与证据不变量 100% 守恒**：
   - 先验分严格有界，绝不破坏 `pinned` 分区、`pathAction` 专属段、匹配等级阶梯（精确标题 > 前缀 > 子串 > 别名 > 模糊）；
   - 冷启动推荐严格不伪造 `executeCount` / `lastExecutedAt` / `frequent` 习惯证据（严守 [recommendation-freshness-contracts.md](../../../engineering/specs/main-process/recommendation-freshness-contracts.md)）。
4. **隐私与离线优先**：所有区域识别、已安装软件画像推断、先验打分全部 100% 本地完成；不采集/不上报已安装软件列表；离线内置基线完整可用。

---

## 2. 现状盘点与核心问题（基于当前代码库实测）

调研当前仓库，发现已有良好基础，但也存在四个明显缺口：

| 现有落点 | 当前能力 | 核心缺口 |
| --- | --- | --- |
| [app-semantic-catalog.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-semantic-catalog.ts) (`v6`, ~140 应用) | 具备 `en`/`zh` 分类词组、英文自动复数、安全 token 匹配器（[app-catalog-matching.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-catalog-matching.ts)） | ① 无 `canonicalId`；② 无平台区分（macOS/Win/Linux 混在一起且缺 Win `AUMID`/Linux `.desktop`）；③ **无任何权重字段**（无基础分/区域分/角色分）；④ 覆盖量偏小且缺大量 Windows/Linux 及日韩欧高频软件；⑤ 版本递增后 [app-provider.ts:1402-1407](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-provider.ts#L1402-L1407) 的 `syncExistingAppKeywordsForSemanticAliasCatalog` 目前仅打日志未主动触发重索引 |
| [app-tool-source-catalog.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-tool-source-catalog.ts) / [app-category-rules.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/app-category-rules.ts) / [semantic-profile.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/semantic-profile.ts) | 分别维护了工具来源、推荐上下文分类规则和本地语义向量 needles | **4 份清单各自为政、严重重复与漂移**（例如终端列表在 3 个文件里各抄了一遍，新增软件极易遗漏） |
| [tuff-sorter.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/sort/tuff-sorter.ts) | `matchScore * 20_000 * completionBoost + log1p(behaviorScore) * 120_000 + recency * 500 + kindBias * 300 + intentBonus` | 两个应用匹配同档且均无历史使用时，**无内置先验打破平局**，常退化为目录扫描顺序或字母序（如 `WhatsApp` / `Word` 排在 `微信` 前，`Font Book` 排在 `Figma` 前） |
| [recommendation-catalog-candidates.ts:382-423](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/recommendation-catalog-candidates.ts#L382-L423) | `collectColdStartRecommendations()` 在冷启动/历史稀疏时补位 | **仅按 `installedAt / ctime` 倒序截断**，新用户首次唤起 CoreBox 看到的是“最近更新过的杂项软件/驱动面板”，而非其系统/地区/角色下的高频主力应用 |

---

## 3. 范围与非目标（Scope / Non-goals）

### 本 PRD 覆盖范围（In Scope）
1. **统一软件知识目录与内置基线（`AppPriorCatalog`）**：
   - 标准化 Schema（跨平台标识、多语种名称/简称/别名、分类标签、多维先验权重、生命周期元信息）；
   - 按领域分片存储（首批覆盖 **350–500 款** macOS / Windows / Linux 跨平台高频与区域热门软件）；
   - 随 CoreApp 打包内置离线快照，并收口现有 4 处历史清单。
2. **GitHub 仓库 + 多镜像签名 CDN 热更新体系（核心能力）**：
   - 独立公开 GitHub 数据仓库 `talex-touch/tuff-app-catalog` 承载社区/AI/维护者 PR，GitHub Actions 自动校验、编译并做 RSA 签名发布；
   - CoreApp 复用既有 [PinnedCatalogVerifier](../../../../apps/core-app/src/main/modules/catalog/catalog-verifier.ts)（内置公钥 [release-signing-public.pem](../../../../apps/core-app/resources/keys/release-signing-public.pem)）与 SQLite 原子落盘，通过 **多镜像公开 CDN（免登录、ETag 304、国内+海外双可达）** 静默拉取并**免重启内存热切换**，具备防降级与自动回滚能力。
3. **本地上下文与用户画像解析器（`UserRankingContextResolver`）**：
   - 自动识别平台（`darwin` / `win32` / `linux`）与区域市场（`CN` / `HK_TW` / `US_GLOBAL` / `JP` / `KR` / `EU` / `GLOBAL`，支持双区域混合）；
   - 默认零打扰自动推断（OS 区域 + 本机已装软件指纹 + 真实使用演进），并在 Settings 提供轻量可选微调。
4. **两阶段排序引擎集成（体验优先口径）**：
   - **Typed Search（[tuff-sorter.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/sort/tuff-sorter.ts)）**：注入有界、随真实使用平滑衰减的 `appPriorBonus`；
   - **Empty-State Recommendation（[recommendation-engine.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/recommendation-engine.ts)）**：冷启动首行 5 宫格由按地区+角色优选的已装主力应用领衔（带品类多样性限流），默认设置项自然顺延至下方 `proposed` 列表区，同时严守零证据伪造红线；
   - **索引与热重载闭环**：无论内置版本升级还是 CDN 热更新生效，均在后台 idle 窗口自动刷新 `AppSearchCatalogService` 关键词/先验分并失效推荐缓存。
5. **月度（30 天）AI 维护治理机制**：
   - 在 [AGENTS.md](../../../../AGENTS.md) 与专项维护手册 [app-prior-catalog-maintenance.md](../../../engineering/specs/main-process/app-prior-catalog-maintenance.md) 中写入明确周期规则、元信息日期字段与非阻塞新鲜度检查脚本 [scripts/check-app-catalog-freshness.mjs](../../../../scripts/check-app-catalog-freshness.mjs)，直接驱动 GitHub 清单仓月度迭代 + 同步客户端内置基线。

### 明确非目标（Non-goals）
- **不上传用户已安装软件清单或角色画像至任何云端服务**（100% 本机推理，CDN 请求为纯静态只读 GET，不携带用户身份或设备指纹）。
- **不信任未签名的第三方 CDN 裸 JSON**（任何远端热更新必须通过内置固定 RSA 公钥验签 + SHA-256 校验 + Schema 归一化，否则 fail-closed 静默丢弃）。
- **不用先验权重伪造用户行为数据**（严禁写入假 `executeCount` / `lastExecutedAt` 或冒充「常用 / 最近使用」标签）。
- **不在 CoreApp 内引入未安装软件的广告/下载推广位**（内置与 CDN 目录只对**用户本机已扫描到的真实已安装软件**生效，绝不推荐未安装软件）。
- **不要求登录账号才能拉取公开软件权重目录**（公开目录与需登录鉴权的付费/私有 `voice-provider` 通道明确分层）。
- **不把应用目录词条塞进 UI 翻译文件 `en-US.json` / `zh-CN.json`**（遵循 [i18n-lexicon-catalog-2.6.0-prd.md](../i18n-lexicon-catalog-2.6.0-prd.md) 的 Domain Lexicon 分层规则）。
- **不做重型 ML 模型训练或跨设备协同过滤**（保持轻量、确定性、可解释、可单测）。

---

## 4. 核心架构与数据模型设计

### 4.1 系统总览（双层数据流）

```mermaid
flowchart TD
    subgraph Remote["GitHub 独立目录仓 + 多镜像签名 CDN（热更新源）"]
        GH["GitHub Repo (talex-touch/tuff-app-catalog)<br/>shards/*.json + 月度 AI / 社区 PR"]
        CI["GitHub Actions CI<br/>Schema校验 / 防冲突单测 / 编译 / RSA签名"]
        CDN["多镜像静态 CDN（免登录 / ETag 304）<br/>1. Tuff/Cloudflare CDN  2. jsDelivr  3. GitHub Raw"]
        GH --> CI --> CDN
    end

    subgraph CatalogStore["客户端目录底座（离线优先 + 验签热切换）"]
        Builtin["随包内置离线基线<br/>（毫秒可用 / 断网兜底）"]
        Verify["PinnedCatalogVerifier<br/>固定 RSA 公钥验签 + SHA-256 + 体积/Schema 门禁"]
        DB["SQLite Catalog SoT<br/>max(builtin, verifiedRemote) + 自动回滚"]
        CDN -. "后台静默检查<br/>(启动+60s / 24h 冷却)" .-> Verify --> DB
        Builtin --> DB
    end

    subgraph LocalCtx["本地上下文与画像解析（100% 端侧）"]
        OS["平台: darwin / win32 / linux"]
        Region["区域混合向量: 显式设置 > OS Country/TZ/Locale<br/>CN / HK_TW / US_GLOBAL / JP / KR / EU / GLOBAL"]
        Persona["多角色画像向量（Σα=1）<br/>默认本地已装软件+真实行为推断 ⊕ Settings 可选覆盖"]
    end

    subgraph Runtime["运行时编译与内存热交换（非击键路径）"]
        Matcher["AppCatalogIdentityMatcher<br/>bundleId / AUMID / .exe / .desktop / qualified name"]
        PriorCalc["AppPriorWeightResolver<br/>预计算 P(app) ∈ [0..100] + aliases + categories"]
        CatalogMem["AppSearchCatalogService（内存快照 / 免重启热切换）"]
    end

    subgraph Rankers["两阶段排序消费端"]
        Search["阶段一(先验) + 阶段二(真实行为/补全)<br/>tuff-sorter.ts（有界先验 ≤ 140k + 行为衰减）"]
        Reco["冷启动首行 5 宫格（先验 + 品类多样性）<br/>RecommendationEngine（≤ 8.6k，首次执行即交接）"]
    end

    DB --> Matcher
    LocalCtx --> PriorCalc
    Matcher --> PriorCalc
    PriorCalc --> CatalogMem
    CatalogMem --> Search
    CatalogMem --> Reco
```

### 4.2 统一软件目录 Schema（`AppPriorCatalogEntry` & `AppPriorCatalogPackV1`）

遵循 [app-semantic-catalog-contracts.md](../../../engineering/specs/main-process/app-semantic-catalog-contracts.md) 的“零运行时依赖、独立于 Node/Electron”约束，纯数据与类型独立组织于 `packages/utils/search/app-catalog/`（仅允许引用同层 `packages/utils/search/search-charset.ts`）：

```ts
export type AppCatalogPlatform = 'darwin' | 'win32' | 'linux'

export type AppRegionBucket =
  | 'GLOBAL'
  | 'CN'        // 中国大陆（zh-CN / Asia/Shanghai）
  | 'HK_TW'     // 港澳台（zh-HK / zh-TW）
  | 'US_GLOBAL' // 北美与主流英语市场（US / CA / GB / AU / NZ）
  | 'JP'        // 日本（ja-JP）
  | 'KR'        // 韩国（ko-KR）
  | 'EU'        // 欧洲主要市场（DE / FR / ES / IT / NL / SE / PL 等）

export type UserPersonaId =
  | 'general'            // 日常通用（默认基线）
  | 'developer'          // 开发者 / 工程师
  | 'designer'           // 设计师（UI/UX / 平面 / 3D）
  | 'product_ops'        // 产品 / 项目管理 / 办公协作
  | 'creator'            // 视频 / 音频 / 内容创作者
  | 'student_researcher' // 学生 / 科研 / 知识管理
  | 'gamer_entertainment'// 游戏 / 影音娱乐

export type AppCatalogCategoryId =
  | 'im' | 'meeting' | 'email'
  | 'browser'
  | 'dev.ide' | 'dev.ai_coding' | 'dev.terminal' | 'dev.git'
  | 'dev.api' | 'dev.db' | 'dev.devops' | 'dev.remote' | 'dev.vm'
  | 'design.ui' | 'design.graphic' | 'design.3d' | 'design.asset'
  | 'office.suite' | 'office.notes' | 'office.task' | 'office.mindmap'
  | 'cloud.drive'
  | 'ai.assistant' | 'ai.local_llm'
  | 'media.music' | 'media.video' | 'media.editor' | 'media.stream'
  | 'utility.screenshot' | 'utility.archive' | 'utility.download'
  | 'utility.security' | 'utility.network' | 'utility.transfer' | 'utility.launcher'
  | 'system.core' | 'system.file_manager'
  | 'gaming'

export interface AppPlatformIdentifiers {
  darwin?: {
    bundleIds?: readonly string[]     // 精确 reverse-DNS，如 'com.tencent.xinWeChat'
    appNames?: readonly string[]      // 带 .app 后缀基名，如 'WeChat.app', '微信.app'
  }
  win32?: {
    aumids?: readonly string[]        // UWP / MSIX AppUserModelID 前缀或完整 ID
    executables?: readonly string[]   // 精确 .exe 基名，如 'WeChat.exe', 'Weixin.exe', 'Code.exe'
    shortcutNames?: readonly string[] // Start Menu 快捷方式名，如 'Visual Studio Code'
  }
  linux?: {
    desktopIds?: readonly string[]    // XDG / Flatpak / Snap desktop ID，如 'com.slack.Slack', 'code'
    binaries?: readonly string[]      // 可执行文件名，如 'code', 'wechat', 'firefox'
  }
  /** 跨平台兜底身份针脚（严禁裸放高冲突词如 'mail' / 'warp' / 'spark' / 'arc'） */
  commonNeedles?: readonly string[]
  /** 显式负向排除针脚，防止误匹配（如 Warp 排除 'cloudflare warp'） */
  excludeNeedles?: readonly string[]
}

export interface AppPriorWeights {
  /** 全球跨平台基础日常热度 (0..100) */
  globalBase: number
  /** 各平台原生匹配度与常见度 (0..100；未声明平台默认按 0 处理或不可用) */
  platforms: Partial<Record<AppCatalogPlatform, number>>
  /** 区域/语言市场加成 (0..100；未声明区域回退至 GLOBAL ?? 0) */
  regions?: Partial<Record<AppRegionBucket, number>>
  /** 职业/角色画像亲和度 (0..100) */
  personas?: Partial<Record<UserPersonaId, number>>
}

export interface AppPriorCatalogEntry {
  /** 稳定规范 ID，格式: app.<domain>.<slug>，如 'app.im.wechat' */
  id: string
  /** 规范英文/品牌展示名（仅作目录可读性与诊断标签，不覆盖系统本地化显示名） */
  canonicalName: string
  /** 所属品类（首项为主品类，用于冷启动多样性限流；全项自动展开多语分类别名） */
  categories: readonly [AppCatalogCategoryId, ...AppCatalogCategoryId[]]
  /** 跨平台身份匹配规则 */
  identifiers: AppPlatformIdentifiers
  /** 跨语言别名与常见缩写/俗称（除分类通用词外的专有索引词） */
  aliases: {
    common: readonly string[] // 专有英文名/缩写，如 ['wechat', 'weixin', 'wx']
    zh?: readonly string[]    // 中文名称/俗称，如 ['微信']
    ja?: readonly string[]    // 日文名称/片假名，如 ['ライン']
    ko?: readonly string[]    // 韩文名称/如 ['카카오톡', '카톡']
  }
  /** 多维先验权重 */
  weights: AppPriorWeights
  /** 兼容映射到既有 Recommendation 上下文分类（替代 app-category-rules.ts / semantic-profile.ts） */
  contextTags?: readonly string[]
  /** 生命周期状态（用于改名/停运软件平滑退场与别名重定向） */
  status?: 'active' | 'deprecated'
  replacedBy?: string
}

export interface AppPriorCatalogMeta {
  schemaVersion: number       // 当前 1
  catalogVersion: number      // 单调递增，触发后台索引刷新
  revision: string            // 如 '2026-12'
  lastReviewedAt: string      // ISO 日期 '2026-12-19'
  reviewCycleDays: number     // 固定 30（月度）
  nextReviewDueAt: string     // ISO 日期 '2027-01-18'
}

export interface AppPriorCatalogPackV1 {
  contractVersion: 1
  type: 'app-prior-catalog'
  packId: string
  version: string
  catalogVersion: number
  schemaVersion: 1
  revision: string
  lastReviewedAt: string
  reviewCycleDays: number
  nextReviewDueAt: string
  createdAt: string
  entries: readonly AppPriorCatalogEntry[]
}
```

### 4.3 匹配安全规则（零误伤约束）
复用并扩展现有 [app-catalog-matching.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-catalog-matching.ts) 的身份证据匹配机制，新增三层置信度优先级：
1. **Tier 1（强身份精确匹配）**：macOS `bundleId`、Windows `AUMID`、Linux `desktopId`（忽略大小写，精确相等或已声明前缀）→ 立即命中。
2. **Tier 2（平台可执行体精确基名匹配）**：macOS `.app` 基名、Windows `.exe` 基名、Linux binary 名 → 仅匹配当前运行平台对应的标识符集合，避免不同平台短名串味。
3. **Tier 3（跨平台针脚匹配 + 负向排除）**：先检 `excludeNeedles`（命中即淘汰），再按 `createAppCatalogNeedleMatcher` 的单拉丁词全等 / 多词连续段 / CJK 连续包含规则匹配；严禁读取父目录路径或自由文本 `description`（防止 `/Users/tim/...` 误命中 `TIM`）。

### 4.4 目录分片结构（遵循 SRP / Size 约束）
避免再造数千行巨石文件，内置目录按领域拆分为纯数据分片，统一落位于 `packages/utils/search/app-catalog/` 供主进程、测试与热更新校验共享：

| 分片文件 | 覆盖范围（跨 macOS / Windows / Linux） | 首期目标条目数 |
| --- | --- | --- |
| `catalog-meta.ts` | 版本、审核日期、月度到期日与统计口径 | 1 元文件 |
| `category-vocabulary.ts` | 多语分类词库（`en`/`zh`/`ja`/`ko`）与 `expandEnglishPlural` | ~30 分类词组 |
| `shards/communication.ts` | IM、会议、邮箱（WeChat/QQ/TIM/WeCom/Feishu/DingTalk/Slack/Discord/Telegram/WhatsApp/LINE/KakaoTalk/Teams/Zoom/腾讯会议/Mail/Outlook/Thunderbird/Foxmail/Spark 等） | ~45 |
| `shards/browsers.ts` | Chrome/Safari/Edge/Firefox/Arc/Brave/Vivaldi/Opera/Zen/Dia/夸克/QQ浏览器/360/搜狗/Naver Whale 等 | ~25 |
| `shards/dev-engineering.ts` | IDE/AI Coding（VS Code/Cursor/Windsurf/Trae/Zed/Xcode/JetBrains 全家桶/Visual Studio/Neovim/Android Studio/Codex/Claude Code UI）、终端（Terminal/iTerm2/Ghostty/Warp/WezTerm/Kitty/Alacritty/Windows Terminal/PowerShell/Konsole/Tilix）、Git/API/DB/DevOps/Remote/VM | ~110 |
| `shards/design-creative.ts` | Figma/Sketch/MasterGo/Pixso/即时设计/Framer/Penpot/Adobe CC 全家桶（PS/AI/AE/PR/XD/LR/ID/AU）/Affinity/Pixelmator/Blender/C4D/Canva/Clip Studio Paint/GIMP/Inkscape/Krita/Eagle/蓝湖/墨刀 | ~55 |
| `shards/office-productivity.ts` | WPS/Microsoft Office/iWork/LibreOffice/Hancom/Notion/Obsidian/Logseq/Typora/OneNote/Yuque 语雀/Linear/Jira/Trello/Asana/TickTick 滴答清单/Things/Todoist/XMind/Miro/Zotero/Anki/云盘（iCloud/OneDrive/Google Drive/Dropbox/百度/阿里/夸克/坚果云/Nextcloud） | ~70 |
| `shards/ai-assistants.ts` | ChatGPT/Claude/Gemini/Perplexity/DeepSeek/Kimi/豆包/通义千问/元宝/Ollama/LM Studio/Cherry Studio/Jan/Raycast/Alfred 等 | ~25 |
| `shards/media-gaming.ts` | Spotify/Apple Music/网易云音乐/QQ音乐/酷狗/Melon/VLC/IINA/PotPlayer/mpv/QuickTime/剪映 CapCut/DaVinci Resolve/Final Cut Pro/OBS/Screen Studio/Logic Pro/Audacity/Steam/Epic/Battle.net/WeGame/Lutris/Heroic | ~50 |
| `shards/utilities-system.ts` | Snipaste/Shottr/CleanShot/ShareX/Flameshot/Keka/7-Zip/WinRAR/Bandizip/The Unarchiver/1Password/Bitwarden/KeePassXC/Tailscale/Clash/Mihomo/Surge/Motrix/迅雷/FDM/FileZilla/Transmit/Finder/Explorer/Nautilus/Dolphin/Everything/系统设置/计算器/日历/备忘录等 | ~70 |
| **合计** | **全平台主流 + 区域主力 + 垂类高频** | **~450 条** |

### 4.5 历史 4 份清单的收口策略
- [app-semantic-catalog.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-semantic-catalog.ts)：改为薄兼容门面，底层直接从 `AppPriorCatalog` 投影 `resolveAppSemanticAliases()`，**机械校验 `old-set ⊆ new-set`（零词条回退）**。
- [app-tool-source-catalog.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-tool-source-catalog.ts)：从 `AppPriorCatalog` 的 `categories`（`dev.*` → `dev`, `im`/`meeting` → `im`, `design.*` → `design`）动态映射，彻底消除仅 6 条硬编码的局限。
- [app-category-rules.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/app-category-rules.ts) 与 [semantic-profile.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/semantic-profile.ts)：共享 `AppPriorCatalog` 导出的 `contextTags` / `identifiers` 投影，保留既有精确终端名保护（`warp`/`hyper`/`rio`/`cmd`/`wt`/`kitty`）。

---

## 5. 上下文识别与用户画像解析（Region × Persona）

### 5.1 区域市场桶识别（`resolveEffectiveRegionBucket`）
痛点：大量中国开发者将 macOS / Windows 系统语言设为英文（`en-US`），若仅看 UI 语言会误判为美国用户。因此采用 **本地多信号融合 + 显式覆盖**（零网络请求、零定位权限）：

| 优先级 | 信号来源 | 判定逻辑示例 |
| --- | --- | --- |
| **1（最高）** | 用户显式偏好 `appSetting.search.ranking.region` | 若非 `'auto'`，直接使用用户选定值（`CN` / `US_GLOBAL` / `HK_TW` / `JP` / `KR` / `EU` / `GLOBAL`） |
| **2** | OS 区域国家码 `app.getLocaleCountryCode()`（Electron 原生） | `CN` → `CN`；`HK`/`TW`/`MO` → `HK_TW`；`US`/`CA`/`GB`/`AU`/`NZ` → `US_GLOBAL`；`JP` → `JP`；`KR` → `KR`；欧盟/EEA 国家码 → `EU` |
| **3** | 系统时区 `Intl.DateTimeFormat().resolvedOptions().timeZone` | `Asia/Shanghai` / `Asia/Chongqing` / `Asia/Urumqi` → `CN`；`Asia/Hong_Kong` / `Asia/Taipei` → `HK_TW`；`Asia/Tokyo` → `JP`；`Asia/Seoul` → `KR`；`America/*` → `US_GLOBAL`；`Europe/*` → `EU` |
| **4** | 应用 / 系统语言 `app.getSystemLocale()` / `appLocale` | `zh-CN`/`zh-Hans` → `CN`；`zh-TW`/`zh-HK`/`zh-Hant` → `HK_TW`；`ja*` → `JP`；`ko*` → `KR`；`en-US` → `US_GLOBAL` |
| **5（软辅助，冷启动纠偏）** | 已安装区域强特征应用计数（仅在 2–4 冲突或缺失时生效） | 若同时装有 ≥ 2 款强区域特征应用（如微信 + QQ + 飞书/钉钉/WPS），可为 `CN` 贡献次级区域权重（支持“双区域混合”，如身在海外的华人：`0.65 US_GLOBAL + 0.35 CN`） |

> **关键设计：支持主/副区域混合向量（Region Mix）**
> 例如一位使用英文系统、人在美国的华人开发者，OS 地区是 `US`（主区域 `US_GLOBAL` 权重 `0.7`），但本机同时安装了微信 + 飞书 + 网易云音乐（副区域 `CN` 权重 `0.3`）。混合区域向量既不会漏掉 Slack/Chrome，也能让微信在搜 `im`/`w` 时高于从未装过/少用的工具。

### 5.2 用户职业/角色画像解析（`UserPersonaProfile`）
采用 **多角色权重向量** $\alpha = \{\alpha_r \ge 0, \sum_r \alpha_r = 1\}$，支持复合身份（例如“会设计的全栈开发”或“写代码的研究生”）：

1. **模式 A：`auto`（默认，零打扰）**
   - **冷启动推断（已安装软件指纹）**：扫描本机已索引应用，按每款已装应用在目录中的 `weights.personas` 累加（排除全员都装的通用软件如浏览器/系统计算器，只对具有角色区分度的应用计分，如 IDE/终端/Docker → `developer`，Figma/PS/Sketch/Blender → `designer`，Zotero/Anki → `student_researcher`）。
   - 取 Top 2 显著角色经 Softmax/归一化得到画像向量，若无显著专业软件则回落至 `{ general: 1.0 }`。
   - **随使用演进**：当用户有真实 `item_usage_stats`（近 30 天有效执行 ≥ 5 次）时，已执行应用的角色信号权重逐步高于仅安装未打开的软件（防止“装了 Xcode 只为装命令行工具，但其实不是 iOS 开发”）。
2. **模式 B：显式选择（Settings 可随时切换）**
   - 用户可手动勾选 1–2 个角色标签（如 `[开发者, 设计师]`）：
     - 显式选中的角色平分 `0.85` 权重，`general` 保留 `0.15` 兜底基线（防止选了 `developer` 后搜通用软件完全失衡）；
     - 显式选择后立即失效推荐缓存与先验内存表，无需重启即可生效。

---

## 6. 两阶段排序数学模型与现有代码精准对齐

### 6.1 第一阶段：单应用有效先验分 $P(a) \in [0, 100]$

对于已安装且命中目录条目 $c$ 的应用 $a$（未命中目录的应用 $P(a) = 0$）：

$$P_{\text{raw}}(a) = 0.30 \cdot \text{globalBase}(c) + 0.15 \cdot \text{platform}(c, \text{os}) + 0.30 \cdot \sum_{g} \beta_g \cdot \text{region}(c, g) + 0.25 \cdot \sum_{r} \alpha_r \cdot \text{persona}(c, r)$$

$$P(a) = \text{clamp}\big(P_{\text{raw}}(a),\, 0,\, 100\big)$$

- 其中：
  - $\beta_g$ 为归一化区域权重向量（纯单一区域时如中国大陆 $\beta_{\text{CN}} = 1$）；若条目未配置目标区域分，回退读取 `regions.GLOBAL ?? 0`；
  - $\alpha_r$ 为归一化角色权重向量；若条目未配置目标角色分，回退读取 `personas.general ?? 0`；
  - 若当前运行平台在 `c.weights.platforms` 中显式为 `0`，该条目在当前平台不做正向加成（防止跨平台错配）。
- **性能约束**：$P(a)$ 在 `AppSearchCatalogService` 构建快照或用户更改区域/角色设置时一次性计算并缓存在 `AppCatalogEntry.priorScore`，**搜索击键时纯 O(1) 数值读取**。

### 6.2 典型场景先验分预览矩阵（定性 + 定量验证）

| 应用（Canonical ID） | 中国大陆 · 通用 (`CN` + `general`, macOS) | 中国大陆 · 开发者 (`CN` + `developer`, macOS) | 美国 · 开发者 (`US_GLOBAL` + `developer`, macOS) | 全球 · 设计师 (`US_GLOBAL` + `designer`, macOS) | Windows · 中国大陆 (`CN` + `general`, win32) | Linux · 开发者 (`US_GLOBAL` + `developer`, linux) |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **微信 WeChat** (`app.im.wechat`) | **91** | **78** | 26 | 24 | **92** | 58 |
| **QQ** (`app.im.qq`) | **82** | 64 | 15 | 15 | **85** | 45 |
| **飞书 Feishu** (`app.im.feishu`) | 72 | **79** | 28 | 52 | 72 | 48 |
| **Slack** (`app.im.slack`) | 34 | 54 | **88** | 68 | 30 | **82** |
| **Discord** (`app.im.discord`) | 32 | 46 | **74** | 55 | 38 | **70** |
| **WhatsApp** (`app.im.whatsapp`) | 24 | 22 | **72** | 56 | 24 | 42 |
| **VS Code** (`app.dev.vscode`) | 48 | **92** | **93** | 54 | 48 | **94** |
| **Cursor** (`app.dev.cursor`) | 38 | **86** | **88** | 45 | 38 | **84** |
| **Figma** (`app.design.figma`) | 36 | 52 | 56 | **95** | 34 | 50 |
| **Photoshop** (`app.design.photoshop`) | 38 | 32 | 35 | **90** | 42 | — (0) |
| **Google Chrome** (`app.browser.chrome`) | **86** | **88** | **88** | **85** | **86** | **85** |
| **WPS Office** (`app.office.wps`) | **78** | 52 | 18 | 28 | **82** | 62 |
| **Notion** (`app.office.notion`) | 56 | 66 | **78** | **76** | 52 | 60 |
| **Everything / Konsole / iTerm2** | iTerm2: 34 | iTerm2: **84** | iTerm2: **85** | iTerm2: 32 | Everything: **80** | Konsole: **82** |

### 6.3 阶段二融合：Typed Search（[tuff-sorter.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/sort/tuff-sorter.ts)）

对照当前 `tuff-sorter.ts` 真实量纲：
- 标题完全精确命中：`1000 × 20,000 = 20,000,000`
- 标题前缀命中：`500 × 20,000 + 480,000 = 10,480,000`
- 标题子串命中：`300 × 20,000 + 180,000 = 6,180,000`
- 精确 Token 别名命中：`260 × 20,000 + 6,200,000 = 11,400,000`
- 前缀 Token 别名命中：`240 × 20,000 + 5,700,000 = 10,500,000`
- **真实用户行为分**：`log1p(behaviorScore) × 120,000`
  - 0 次使用：`0`
  - **仅执行 1 次**（`behaviorScore ≈ 8.2`）：**`≈ 266,000`**
  - 3 天执行 5 次（`behaviorScore ≈ 32`）：`≈ 420,000`
  - 稳定习惯（`behaviorScore = 80`）：`≈ 527,000`
- 插件 `meta.priority` 上限：`500 × 300 = 150,000`

**新增有界先验项（`appPriorBonus`）：**

$$\text{decay}(a) = 0.25 + 0.75 \cdot \exp\left(-\frac{\text{behaviorScore}(a)}{15}\right)$$

$$\text{matchConfidenceFactor} = \begin{cases} 0.25 & \text{if } \text{matchSource} = \text{'name-fuzzy'} \\ 1.0 & \text{otherwise} \end{cases}$$

$$\text{appPriorBonus}(a) = \frac{P(a)}{100} \cdot \underbrace{140{,}000}_{\text{APP\_PRIOR\_SCORE\_MAX}} \cdot \text{decay}(a) \cdot \text{matchConfidenceFactor}$$

**为什么 `APP_PRIOR_SCORE_MAX = 140,000` 是黄金边界？**
1. **严格低于最小 App 意图阶梯**（`140,000 < APP_TITLE_SUBSTRING_INTENT_BONUS = 180,000`）：绝不会让“只命中别名的微信”越过“标题直接命中的其他软件”，也绝不会越过 `exact / prefix` 档位。
2. **严格低于单次真实用户执行分**（`140,000 < ~266,000`）：用户哪怕只主动启动过 1 次 Telegram（$P=30$），下次搜 `聊天` 或 `im` 时，Telegram（行为分 `~266,000` + 衰减后先验 `~29,000` ≈ `295,000`）立刻反超 0 次启动的微信（先验 `127,400`）——**第二阶段用户行为 100% 统治排序！**
3. **同档平局清晰破局**：0 次历史时，中国用户搜 `w` 或 `聊天`，微信（`+127,400`）稳稳排在 WhatsApp（`+33,600`）与 Word 之前；设计师搜 `f` 或 `设计`，Figma（`+133,000`）稳稳排在 Font Book（`+28,000`）之前。
4. **习惯成型后退居温和破平**：当用户长期使用多款应用（`behaviorScore → 80`）时，先验衰减至 `25%`（`≤ 35,000`），仅在完全同分时提供合理顺序，不干扰用户习惯。

### 6.4 阶段二融合：Empty-State Recommendation（[recommendation-engine.ts](../../../../apps/core-app/src/main/modules/box-tool/search-engine/recommendation/recommendation-engine.ts)）

对照当前推荐引擎量纲（[recommendation-freshness-contracts.md](../../../engineering/specs/main-process/recommendation-freshness-contracts.md)）：
- 置顶（Pinned）：独立顶部区域。
- 真实行为项：`behaviorScore (0..100) × 10,000` → 1 次执行即 `≥ 82,000`，稳定习惯达 `1,000,000`。
- 7 天内新装应用（Novelty 双门禁）：最高 `900,000`。
- 默认宿主设置入口（`settings-general` 等 3 项）：`BUILTIN_DESTINATION_SCORE_MAX = 5,000`。
- 当前冷启动应用段：`COLD_START_BASE_SCORE = 1,000`。

**升级 `collectColdStartRecommendations()`（以用户实际体验为主：首行 5 宫格由高频已装应用领衔）：**
1. **先验打分取代纯安装时间倒序，并让高频已装主力软件优先占据首行 5 宫格**：
   $$\text{coldStartScore}(a) = \underbrace{1{,}000}_{\text{COLD\_START\_BASE\_SCORE}} + \frac{P(a)}{100} \cdot \underbrace{7{,}500}_{\text{COLD\_START\_PRIOR\_SPAN}} + \text{installRecencyTieBreak}(a) \in [1{,}000,\, 8{,}600]$$
   - **体验导向顺位设计**：
     - 高先验已装主力应用（$P \ge 55$，如中国用户的微信/Chrome/VS Code/飞书/QQ/WPS，美国开发者的 Slack/Chrome/VS Code/Cursor/Terminal，设计师的 Figma/PS/Chrome）得分落在 **`[5,125 .. 8,600]`**，**自然越过默认设置项（`5,000`）占据首行 5 宫格（`habitual` 视觉位）**；
     - 默认 3 个设置项（`5,000`）自然顺延到下方 `proposed` 列表区，既不丢失新手引导可达性，又不抢占首屏主力应用位置；
     - 低先验/未命中目录的应用落在 `[1,000 .. 4,999]`，排在默认设置项之后。
   - **同步契约更新**：在实施 Phase 2 时同步修订 [recommendation-freshness-contracts.md:180-190](../../../engineering/specs/main-process/recommendation-freshness-contracts.md#L180-L190) 及对应单测，明确“已装高先验应用冷启动段 `[5,125 .. 8,600]` > 默认设置建议 `5,000` > 普通未定权冷启动应用 `[1,000 .. 4,999]`”，而**三者全部严格低于任一真实行为执行（`≥ 82,000`）与置顶分区**。
2. **冷启动品类多样性限流（Diversity Cap）**：
   - 在前 5 宫格（`habitual` 视觉位）的冷启动候选中，**同一主品类最多占 2 席**（如浏览器最多 1 席、IM 最多 2 席、IDE 最多 2 席），保证新用户首屏看到均衡的主力组合（如 `[微信, Chrome, VS Code, 飞书, 终端/Figma]`），而不是 5 个浏览器或 5 个 JetBrains IDE。
3. **严格遵守零证据伪造红线**：
   - 先验冷启动候选项继续标记 `source: 'cold-start'`、`usageStats: EMPTY_USAGE_STATS`、不生成虚假次数/时间证据；
   - 用户任一应用执行 1 次后，其真实行为分（`≥ 82,000`）立即将它提升到冷启动段（`≤ 8,600`）之上，自动完成“先验推荐 → 行为推荐”交接。
   - `recommendation-engine.ts` 的 `RECOMMENDATION_CACHE_SCHEMA_VERSION` 递增（4 → 5），并将 `regionBucket + personaSignature + catalogVersion` 纳入缓存键，确保切换区域/角色或 CDN 热更新落地后空态推荐即时刷新。

---

## 7. 跨平台软件扫描与索引覆盖增强

为了让“内置表尽可能索引软件”在三端真实落地，必须保证扫描器产出稳定标识符并与目录对齐：

| 平台 | 扫描源与身份字段现状 | 本 PRD 增强点 |
| --- | --- | --- |
| **macOS (`arm64`)** | `mdfind` + `Info.plist` + `.lproj` 本地化名；输出 `bundleId`, `path`, `displayName`, `alternateNames`（[darwin.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/darwin.ts)） | ① 补齐 Setapp / Homebrew Cask / `~/Applications` 常见软件的 `bundleId`；② 目录补全中英文双语名与俗称（如 `访达/Finder`、`备忘录/Notes`、`微信/WeChat`、`网易云音乐`） |
| **Windows** | 5 源并行（Start Menu `.lnk`、Registry、`Get-StartApps` UWP、`reg.exe` 回退，[win.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/win.ts)） | ① 目录逐条补齐 Windows `executables`（如 `WeChat.exe` / `Weixin.exe` / `QQ.exe` / `Code.exe` / `Figma.exe` / `wt.exe` / `Everything.exe`）与热门 Store 应用 `aumids`；② 解决 Windows 下很多中文软件只有中文快捷方式或英文 `.exe` 导致搜不到另一语种的问题 |
| **Linux** | XDG `.desktop` + Snap + Flatpak + AppImage（[linux.ts](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/linux.ts)） | ① 目录补齐主流 Linux `.desktop` ID 与 Flatpak reverse-DNS ID（如 `com.slack.Slack`、`com.discordapp.Discord`、`org.mozilla.firefox`、`md.obsidian.Obsidian`、`com.visualstudio.code`、`org.kde.konsole`、`org.gnome.Nautilus`）；② 补齐 Linux 原生高频软件（GIMP、Inkscape、Krita、LibreOffice、Thunderbird、Konsole、Tilix、Ghostty、Lutris、Steam、WeChat/QQ Linux 版） |

**目录版本更新自动重索引闭环**：
- 当前 [app-provider.ts:1402-1407](../../../../apps/core-app/src/main/modules/box-tool/addon/apps/app-provider.ts#L1402-L1407) 在检测到版本升级时仅打印日志，导致旧用户要等下次完整扫描才生效。
- 改造：当 `storedVersion < APP_PRIOR_CATALOG_VERSION` 时，在 `waitForIndexMaintenanceIdle()` 空闲门禁之后，分片重算已入库 App 行的关键词映射并调用 `searchCatalog.scheduleReload('prior-catalog-upgrade')` 与 `recommendationEngine.invalidateCache()`（严守 [search-hotpath-contracts.md](../../../engineering/specs/main-process/search-hotpath-contracts.md) Contract #6 与 #8，不阻断首帧、不触发磁盘重扫）。

---

## 8. GitHub 仓库 + 多镜像签名 CDN 热更新架构（方案 A 已锁定）

为了兼顾 **更新速度（无需等桌面端发版）**、**国内+海外双可达（体验优先）** 与 **防篡改供应链安全**，采用“内置离线基线 + 独立公开 GitHub 仓 `talex-touch/tuff-app-catalog` + 多镜像签名 CDN”双轨热更新架构：

### 8.1 仓库组织与发布流水线（GitHub 作为数据源）
独立公开数据仓 `talex-touch/tuff-app-catalog` 承载社区/AI/维护者 PR，主仓 `packages/utils/search/app-catalog/` 保留同步后的内置离线基线快照：

```text
tuff-app-catalog/
├── schema/app-prior-catalog.v1.schema.json   # 严格 JSON Schema
├── catalog-meta.json                         # revision / catalogVersion / lastReviewedAt / nextReviewDueAt
├── vocabulary/categories.json                # 多语分类词库（en / zh / ja / ko ...）
├── shards/                                   # 按领域分片，便于人工/AI/社区 PR 审阅
│   ├── communication.json
│   ├── browsers.json
│   ├── dev-engineering.json
│   ├── design-creative.json
│   ├── office-productivity.json
│   ├── ai-assistants.json
│   ├── media-gaming.json
│   └── utilities-system.json
├── scripts/
│   ├── validate-and-test.mjs                 # Schema + 词条零丢失 + 负向防冲突校验
│   └── build-and-sign.mjs                    # 打包压缩 + SHA-256 + RSA 签名生成 dist/
└── .github/workflows/
    ├── pr-check.yml                          # PR 自动拦截非法权重/冲突词/格式错误
    ├── publish-catalog.yml                   # 合并 main 后自动构建、RSA 签名并推送至 dist 分支 + Cloudflare Pages/R2
    └── monthly-refresh-reminder.yml          # 每月定时检查 nextReviewDueAt（--strict），到期自动提提醒 Issue
```

**编译产物（发布到 `dist` 分支 / Release / Cloudflare R2，全量内容寻址）：**
- `v1/latest.json`（Manifest，≤ 8 KiB）：含 `contractVersion`、`type: 'app-prior-catalog'`、`schemaVersion`、`minSdkApi`、`catalogVersion`、`revision`、`payloadSha256`、`payloadBytes`、`entryCount`、`createdAt`、`signature`（RSA-SHA256 签名，复用既有 `keyId: 'release-v1'`）。
- `v1/packs/<catalogVersion>/<payloadSha256>.json`（压缩后的纯数据 Pack，原始约 120–250 KiB，CDN 开启 Brotli/Gzip 传输约 **25–45 KiB**）。

### 8.2 多镜像公开 CDN 容灾链（解决中国大陆可达性）
严禁只依赖 `raw.githubusercontent.com`（国内直连丢包/超时率高）。客户端内置有序镜像链，经统一 `@talex-touch/utils/network`（`NetworkService`）发起纯只读 GET，按超时快速降级：

| 优先级 | 镜像地址示例 | 优势与定位 |
| --- | --- | --- |
| **Mirror 1（主）** | `https://cdn.tuff.tagzxia.com/catalog/app-prior/v1/...`（Tuff / Cloudflare R2 / Pages 公开静态边缘节点） | **国内与海外均低延迟、高稳定**，GitHub Actions 发版时同步推送，支持 `ETag` / `Cache-Control` 精准缓存 |
| **Mirror 2（备）** | `https://cdn.jsdelivr.net/gh/talex-touch/tuff-app-catalog@dist/v1/...` | GitHub 零运维全球 CDN 镜像，按 commit/tag 内容寻址，主域名异常时自动接管 |
| **Mirror 3（兜底）** | `https://raw.githubusercontent.com/talex-touch/tuff-app-catalog/dist/v1/...` | GitHub 官方源直连兜底 |

> **地址安全边界**：镜像域名白名单硬编码在客户端代码中，Manifest 内不得携带任意外部 `artifactUrl` 重定向，客户端始终根据已验签 Manifest 中的 `(catalogVersion, payloadSha256)` 自行拼接内容寻址路径（与 [catalog-service-boundary.md:28](../../../engineering/catalog-service-boundary.md#L28) 完全一致）。

### 8.3 体验优先的静默热更新生命周期
1. **零阻塞启动**：CoreApp 启动阶段直接从本地 SQLite（若已有已验签热更新包）或随包内置基线加载，**0 网络等待**。
2. **后台静默检查**：
   - 应用启动后延迟 **60 秒**（避开启动高峰与 `startupDegradeWindow`），且距上次成功检查 **≥ 24 小时** 时，在后台发起一次轻量 `GET v1/latest.json`（携带 `If-None-Match: <etag>`）；
   - 若命中 `304 Not Modified` 或 `remote.catalogVersion <= active.catalogVersion`，当即结束，流量 < 1 KiB。
3. **严格 Fail-Closed 验签与校验**：
   - 复用既有 [PinnedCatalogVerifier](../../../../apps/core-app/src/main/modules/catalog/catalog-verifier.ts) 与内置固定公钥 [release-signing-public.pem](../../../../apps/core-app/resources/keys/release-signing-public.pem) 验证 Manifest 签名；
   - 校验 `schemaVersion` 兼容当前客户端（不兼容的高版本 Schema 静默忽略，等待客户端升级）；
   - 流式下载 Pack（硬上限 `≤ 512 KiB`），验证 `SHA-256(bytes) === manifest.payloadSha256`，再经纯 TS typed normalizer 校验全部条目字段与权重区间 `[0..100]`。
4. **原子入库 + 免重启内存热切换**：
   - 通过 DB 写调度器原子写入 SQLite（复用 `catalog_packs` / `catalog_active` 生命周期模式，保留 `previous` 上一版本以便回滚）；
   - 提交成功后，在 `waitForIndexMaintenanceIdle()` 窗口内调用 `AppSearchCatalogService.reloadWithPriorCatalog(activeCatalog)` 与 `RecommendationEngine.invalidateCache()` —— **用户下一次呼出 CoreBox 即刻生效，全程零重启、零弹窗打扰**。
5. **防降级与静默回滚机制**：
   - **升级 CoreApp 不倒退**：每次启动取 `effectiveCatalog = compare(builtinBaseline, sqliteActiveRemote)` 中 `catalogVersion` 更高者（且 `schemaVersion` 匹配），保证新版客户端自带的更新基线不会被旧缓存覆盖；
   - **异常静默自愈**：网络断开、CDN 超时、签名失败或解析异常全部静默记录 debug/warn 日志，继续使用当前可用版本，永不向用户弹失败错误框；若热更新激活后在重建阶段抛错，自动回滚至 `previous` 或 `builtinBaseline`。

### 8.4 与 [PRD-QUALITY-BASELINE.md](../../PRD-QUALITY-BASELINE.md) §4.10 的安全口径对齐
基线 §4.10 已同步明确两类 Catalog 分发边界，彼此隔离、互不削弱：
- **Authenticated / Encrypted Cloud Packs（如 `voice-provider`）**：继续强制登录态（未登录在 network/verifier/persistence 前返回稳定 `CATALOG_AUTH_REQUIRED`）与每包独立 A256GCM 密钥解密；
- **Public Read-Only Signed Catalog Packs（如 `app-prior-catalog`）**：公开开源只读数据、免登录、零用户凭证与零设备指纹（含 `deviceId`）上传、强制固定 RSA 信任根验签 + SHA-256 内容寻址 + 硬体积/schema 边界、离线基线始终完整可用，且不得开启任何 OS 权限或伪造使用记录。

---

## 9. 轻量交互入口（以零打扰体验为主）

坚持“开箱零弹窗打扰，设置页随时可微调”原则，严格遵循 TuffEx 语义 Token 与全量双语 `en-US` / `zh-CN` message catalog（零硬编码中文、零 `window.$t`）：

1. **Onboarding（默认不增加必选步骤）**：
   - 坚持以实际体验为主，**不强加额外角色问卷页拖慢新手首屏进入速度**；依靠 OS 地区/时区 + 本机已装软件指纹自动生效。
   - 若后续需要极简引导，仅在 `LanguageSetup.vue` 或 `Done.vue` 放一行非阻断的默认角色标签预览（可一键点选切换，不阻塞继续）。
2. **Settings（设置 → 搜索与排序 / 应用索引）**：
   - **区域排序偏好**：下拉选择 `自动识别（当前：中国大陆）` 或手动指定区域桶（CN / HK_TW / US_GLOBAL / JP / KR / EU / GLOBAL）。
   - **职业/角色画像**：多选芯片（最多 2 项），默认 `自动识别`（只读展示本地识别到的角色，如「根据已装应用识别：开发者」），支持随时切换手动或一键还原自动。
   - **热更新软件目录卡片（透明可控）**：
     - 展示当前生效版本（如 `v2026.12 · 来源：云端热更新 / 内置离线基线`）、上次检查时间、已匹配本机应用数（如 `已匹配 42 / 128 款已安装应用`）；
     - 提供 **「立即检查更新」** 按钮（走多镜像 CDN 验签热更新）、**「恢复内置默认」**（一键 rollback 回内置基线）以及 **「自动热更新」** 开关（默认开启，离线/内网用户可关闭）。
   - **总开关兜底**：提供「启用内置先验排序权重」开关（默认开启；关闭后等价于 $P(a) = 0$，纯按字面匹配 + 历史行为排序）。
3. **跨层通信契约**：
   - 全部通过 typed transport（`search/ranking-profile/*`、`catalog/app-prior/*` + `assertHostOwned` 校验）读写，严禁裸 IPC 或渲染层直读目录大对象。

---

## 10. 内置清单维护治理与「月度 AI 更新提醒」机制

为确保内置与热更新软件目录长期保鲜，建立 **“主仓 MD 提醒 + GitHub 清单仓月度发布 + 内置快照同步”三层防遗忘闭环**：

### 10.1 仓库 Markdown 锚点（让 AI 每次会话都能感知）
1. **第一锚点：[AGENTS.md](../../../../AGENTS.md)**（所有 AI 会话必读的最高层项目指令）
   - 在 `## Standing Maintenance Cadences` 章节中明确写入月度（30 天）检查规则：当当前日期 `>= nextReviewDueAt` 时，AI 主动简短提醒用户执行 App Prior & Semantic Catalog 月度刷新并发布签名包至 `talex-touch/tuff-app-catalog`，获得确认后再开 `task/chore/app-catalog-refresh-YYYY-MM` 分支执行更新。
2. **第二锚点：专项维护手册 [app-prior-catalog-maintenance.md](../../../engineering/specs/main-process/app-prior-catalog-maintenance.md)**（已注册于 [docs/engineering/specs/main-process/index.md](../../../engineering/specs/main-process/index.md)）
   - 顶部固定维护状态看板表（`catalogVersion`、`revision`、`lastReviewedAt`、`nextReviewDueAt`、`reviewCycleDays`、`hotUpdateRepo`）；
   - 固定 **8 步月度 AI 刷新 SOP**（增量采集 → 更名/标识漂移检查 → 权重再校准 → 零词条丢失校验 → 负向防冲突回归 → 版本与日期推进 → 发布 `talex-touch/tuff-app-catalog` 签名热更新包 → 同步主仓内置离线基线）；
   - 底部持续维护 Revision Log 审计记录。
3. **第三锚点：自动化非阻塞新鲜度脚本（`pnpm check:app-catalog-freshness` → [scripts/check-app-catalog-freshness.mjs](../../../../scripts/check-app-catalog-freshness.mjs)）+ 月度定时 CI**
   - 解析 `docs/engineering/specs/main-process/app-prior-catalog-maintenance.md` 并在 `packages/utils/search/app-catalog/catalog-meta.ts` 存在时执行双向一致性校验（防文档与代码日期漂移）；
   - 当 `today >= nextReviewDueAt` 时输出醒目 `[CatalogRefreshDue]` 警告（**默认 exit 0**，不阻断无关 PR；传入 `--strict` 时 exit 1，供每月定时 CI 创建提醒 Issue 使用）。

---

## 11. 实施分期路线（Phased Delivery Plan）

| 阶段 | 核心交付 | 主要落点 | 验证重点 |
| --- | --- | --- | --- |
| **Phase 0：目录 Schema + 首批 350–500 软件内置基线 + 月度治理文档** | 定义 `AppPriorCatalogEntry` 与 `AppPriorCatalogPackV1`、完成 8 个分片清单（macOS/Win/Linux × 7 区域 × 7 角色）、落地正式 PRD + `AGENTS.md` + `app-prior-catalog-maintenance.md` + `check:app-catalog-freshness` | `packages/utils/search/app-catalog/*`、`docs/plan-prd/03-features/search/app-prior-catalog-ranking-prd.md`、`AGENTS.md`、`docs/engineering/specs/main-process/app-prior-catalog-maintenance.md`、`scripts/check-app-catalog-freshness.mjs` | Schema 完整性单测、零词条丢失校验、负向防碰撞测试、日期一致性与 `--strict` 新鲜度检查 |
| **Phase 1：本地上下文/画像解析 + `tuff-sorter` 两阶段排序** | 实现 `UserRankingContextResolver`（区域混合向量 + 已装软件/行为本地角色推断）、`AppSearchCatalogService` 预计算 `priorScore`、`tuff-sorter.ts` 接入有界+衰减 `appPriorBonus`、收口 `app-semantic-catalog.ts` 兼容层、目录升级自动后台刷新 | `addon/apps/services/app-prior-resolver.ts`、`app-search-catalog-service.ts`、`app-semantic-catalog.ts`、`search-processing-service.ts`、`tuff-sorter.ts`、`app-provider.ts` | 同档平局（CN vs US / Dev vs Designer）、单次执行即反超先验、match 层级与 pin 守恒、单次击键性能基准（< 0.5ms 增量） |
| **Phase 2：冷启动首屏 5 宫格升级 + 剩余 3 份清单收口** | `collectColdStartRecommendations()` 接入体验优先先验段（`[5,125..8,600]` 领衔 5 宫格 + 品类多样性限流，设置项顺延下方列表）；`RECOMMENDATION_CACHE_SCHEMA_VERSION` 升至 5；收口 `app-tool-source-catalog.ts` / `app-category-rules.ts` / `semantic-profile.ts` | `recommendation-catalog-candidates.ts`、`recommendation-engine.ts`、`app-category-rules.ts`、`semantic-profile.ts`、`app-tool-source-catalog.ts`、`recommendation-freshness-contracts.md` | 冷启动首屏多样性与区域/角色差异单测、零伪造证据回归、首次执行交接回归、`rec-100` 基准通过 |
| **Phase 3：GitHub 仓 + 多镜像签名 CDN 热更新 + Settings 透明控制面** | 搭建 `talex-touch/tuff-app-catalog` 构建签名流水线与多镜像 CDN 容灾链；扩展 `CatalogService` 支持免登录公开签名 `app-prior-catalog`（RSA 验签 + SHA-256 + SQLite 原子落盘 + 免重启热交换 + 防降级/回滚）；Settings 增加区域/角色偏好与热更新状态卡片 | `modules/catalog/*`、`packages/utils/i18n/catalog.ts`、`talex-touch/tuff-app-catalog`、Settings 搜索/索引页、`en-US.json`/`zh-CN.json` | 镜像切换容灾测试、篡改签名/hash 拒绝测试、防降级测试、免重启热生效测试、离线兜底测试、i18n 覆盖门禁 |

---

## 12. 质量约束、回滚与兼容性

### 质量约束（对齐 [PRD-QUALITY-BASELINE.md](../../PRD-QUALITY-BASELINE.md) §4）
- **类型与跨层**：偏好与热更新控制面走 typed transport + `assertHostOwned`；无裸 IPC、无 `console.*`、业务层无直连 `fetch/axios`（统一走 `NetworkService`）。
- **热路径与缓存一致**：`buildAppSearchDerivedKey` 与 `AppSearchCatalogService` 快照失效键必须包含 `catalogVersion + regionSignature + personaSignature`（严守 [search-hotpath-contracts.md](../../../engineering/specs/main-process/search-hotpath-contracts.md) Contract #2）。
- **性能预算**：
  - 预计算 500 款已安装应用的先验映射与分数：**≤ 15 ms**（一次性后台完成，非首屏阻塞）；
  - 击键搜索路径额外开销：**≤ 0.5 ms / query**；
  - CDN 热更新包压缩传输体积：**≤ 45 KiB**（原始 JSON 硬上限 `512 KiB`），`304` 轮询 `< 1 KiB`。
- **隐私与安全**：
  - 不把已安装应用列表、推断角色或区域指纹写入日志、普通同步明文 JSON 或任何外发网络请求；
  - CDN 热更新请求不携带 Cookie/Token/设备 ID，必须经固定 RSA 公钥验签与 SHA-256 校验后方可导入 SQLite。

### 回滚与兼容性
- **运行时 Kill Switch**：
  - 设置项 `appSetting.search.ranking.priorEnabled`（默认 `true`）及环境变量 `TUFF_APP_PRIOR_RANKING_ENABLED=0` 可一键将 `appPriorBonus` 归零；
  - 设置项 `appSetting.search.ranking.catalogAutoUpdate`（默认 `true`）及「恢复内置默认」按钮可一键停止远程热更新并回滚至内置离线基线。
- **无破坏性 DB 变更**：Phase 0–2 不改 `files` / `item_usage_stats` 表结构；Phase 3 直接复用既有 `0026_catalog_service.sql` 的 `catalog_packs` / `catalog_active` 架构模式；推荐缓存通过递增 `RECOMMENDATION_CACHE_SCHEMA_VERSION` 自动平滑失效旧缓存。
- **语义词表向后兼容**：保留 `APP_SEMANTIC_ALIAS_CATALOG_VERSION` 导出（映射到新的 `APP_PRIOR_CATALOG_VERSION`），保证既有测试与诊断接口不中断。

---

## 13. 验收清单（按 [PRD-QUALITY-BASELINE.md](../../PRD-QUALITY-BASELINE.md) §5）

- [ ] **功能验收**：
  - macOS / Windows / Linux 三端典型身份（`bundleId` / `.exe` / `AUMID` / `.desktop`）均能正确命中目录并补齐跨语别名；
  - `CN + general`、`CN + developer`、`US_GLOBAL + developer`、`US_GLOBAL + designer` 四类画像在相同搜索词与冷启动首行 5 宫格产出符合直觉的差异排序；
  - 任一低先验应用经真实执行 1 次后，在同匹配层搜索与空态推荐中稳定反超未执行的高先验应用；
  - GitHub 仓库发布新签名包后，客户端后台静默经 CDN 拉取、验签并免重启热生效；主镜像不可达时自动切备镜像；断网/验签失败时无感保留当前目录。
- [ ] **质量验收**：
  - `pnpm --filter @talex-touch/utils test`、`apps/core-app` apps/sorter/recommendation/catalog 回归套件、`typecheck:node`、`typecheck:web`、scoped ESLint 全绿；
  - 零词条丢失测试（`old-set ⊆ new-set`）与负向冲突测试（`Cloudflare WARP` / `Spark AR` / `Mailchimp` 等）通过；
  - `en-US.json` / `zh-CN.json` 双语覆盖门禁通过（零内联中文 fallback）。
- [ ] **性能验收**：
  - 500 款应用先验预计算 ≤ 15 ms；150 款应用热搜索 P95 增量 ≤ 1 ms；CoreApp 启动关键路径 0 新增串行 `await`；热更新包体 ≤ 45 KiB（gzip/br）。
- [ ] **安全与隐私验收**：
  - 0 外发已装应用列表、角色画像或用户凭证；未签名/篡改包 100% 拒绝且不污染当前生效目录；0 伪造 `executeCount` / `lastExecutedAt` / 习惯标签；未安装软件永不出现在搜索或推荐结果中。
- [ ] **文档与治理验收**：
  - 正式 PRD 落位 `docs/plan-prd/03-features/search/app-prior-catalog-ranking-prd.md`，并同步 `docs/plan-prd/README.md`、`docs/INDEX.md`、`docs/plan-prd/PRD-QUALITY-BASELINE.md`、`docs/engineering/specs/main-process/index.md`（以及 Phase 2 实施时同步 `recommendation-freshness-contracts.md`）；
  - 月度维护提醒规则写入 `AGENTS.md` 与 `docs/engineering/specs/main-process/app-prior-catalog-maintenance.md`，且 `pnpm check:app-catalog-freshness` 与 `--strict` 验证通过。
- [ ] **回滚验收**：
  - 先验排序开关、环境变量 Kill Switch、CDN 热更新开关与「恢复内置默认」回滚路径全部验证生效。

---

## 14. 已锁定架构与产品决策（Locked Decisions）

| 决策编号 | 决策主题 | 已锁定方案 | 确认日期 |
| --- | --- | --- | --- |
| **LD-1** | 热更新数据仓与分发形态 | **方案 A 已锁定**：在 `talex-touch` 组织下采用独立公开数据仓 `talex-touch/tuff-app-catalog` + 随包内置离线基线（`packages/utils/search/app-catalog/`）+ 多镜像签名 CDN 热更新（主 Tuff/Cloudflare CDN → 备 jsDelivr `@dist` → 兜底 GitHub Raw）。 | 2026-12-19 |
| **LD-2** | 冷启动首屏体验与行为交接 | **用户体验优先**：零强制问卷；冷启动首行 5 宫格由高先验、品类多样化的已装主力应用领衔（`[5,125 .. 8,600]`），默认设置入口（`5,000`）自然顺延至下方 `proposed` 列表；真实执行 1 次立即压过静态先验（搜索 `≈ 266k > 140k`，推荐 `≥ 82k > 8.6k`）。 | 2026-12-19 |
| **LD-3** | 目录保鲜治理周期 | **月度（30 天）AI 协同更新提醒** 写入仓库 Markdown（[AGENTS.md](../../../../AGENTS.md) + [app-prior-catalog-maintenance.md](../../../engineering/specs/main-process/app-prior-catalog-maintenance.md)），配套非阻塞新鲜度脚本 `pnpm check:app-catalog-freshness`（支持 `--strict` 定时月度巡检）。 | 2026-12-19 |
| **LD-4** | Public Signed Catalog 安全分层 | 在 [PRD-QUALITY-BASELINE.md](../../PRD-QUALITY-BASELINE.md) §4.10 中将公开只读签名目录（`app-prior-catalog`，免登录、零凭证/设备指纹、固定 RSA 验签 + SHA-256 + 硬边界）与认证加密云控包（`voice-provider`，保持 `CATALOG_AUTH_REQUIRED` + 每包 A256GCM 密钥）显式隔离。 | 2026-12-19 |
