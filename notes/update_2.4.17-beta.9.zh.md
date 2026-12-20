# Tuff v2.4.17-beta.9 更新说明

## 摘要

- 发布构建堆内存加固：为 `electron-vite build`、`vue-tsc` 及 `Build and Release` 工作流（`Release Quality` 与全平台打包）统一配置 8192 MB Node.js 堆上限，修复此前阻断 `beta.7` / `beta.8` 发布的 4 GB OOM 构建失败。
- CoreBox 顶栏小组件与统一 Widgets SDK（`#2490`、`#2492`）：交付可选开启的 Beta 空态顶栏小组件行（`betaFeatures.coreBoxWidgets`）、12 个内置宿主小组件、设置页小组件画廊（4 套预设与本机隐私隔离存储）及 `@talex-touch/utils` 三层统一 SDK。
- 文件索引路径大小写保留与剪贴板实时新鲜度（`#2493`）：全链路保留真实 NFC 路径大小写并自愈历史小写记录，为 Arena 实时图片补齐有界临时缩略图，留存带旧 `mtime` 的新下载文件，并修复 CoreBox 剪贴板 suffix 缩略图与连续截图捕获。
- 应用先验词典、跨空间 MCP 与双图标顶栏（`#2494`、`#2495`、`#2496`）：落地 507 款应用先验词典与签名 CDN 热更新两阶段排序、跨空间 MCP 编排与会话中 CLI 无缝切换，以及首页双图标工作区上下文与会话用量入口。

## 变更内容

- 发布构建稳定性修复：
  - **8 GB V8 堆内存配置**：在 `apps/core-app/package.json` 中为 `typecheck:web`、`build` 与 `build:vite` 显式启用 `--max-old-space-size=8192`，并在 `.github/workflows/build-and-release.yml` 的 `release-quality` 与全平台 `build-and-release` 任务中注入 `NODE_OPTIONS=--max-old-space-size=8192`，解决 CoreBox 二次打包阶段触发 Exit 134 OOM 的问题。
- CoreBox 顶栏小组件（`#2490`、`#2492`）：
  - **内置小组件与画廊**：包含 12 个内置宿主小组件（`DP7 Surface`）、小组件画廊（`/setting/general?panel=widgets`）及精简入口构建导出修复。
- 文件预览、实时索引与剪贴板附件（`#2493`）：
  - **真实大小写与 Arena 缩略图**：在 `NativeFileArena` FSEvents、原生桥接与推荐链路中分离真实路径与比较键，补充有界临时图片缩略图缓存与新下载文件观测缓冲，并保持静态历史文件的 `modifiedAfterMs` 门禁。
  - **剪贴板捕获与安全加固**：保留 `useClipboardChannel` 缩略图，修复连续复制图片及启动期 `image/tiff` 基线识别，保留实时变更合并基线时的自动粘贴资格与时间戳，并拦截软链祖先目录预览。
- 应用先验词典、跨空间编排与工作区顶栏（`#2494`、`#2495`、`#2496`）：
  - **应用先验词典（`#2495`）**：包含 SQLite 迁移 `0062_app_prior_catalog_packs.sql`、签名 CDN 后台热更新、`tuff-sorter` 两阶段排序、冷启动推荐网格与设置面板。
  - **跨空间 MCP 与工作区上下文（`#2494`、`#2496`）**：包含跨空间会话 MCP 工具集、可移植 CLI 交接包与历史清洗，以及双图标工作区上下文与会话 Token 总计菜单。
