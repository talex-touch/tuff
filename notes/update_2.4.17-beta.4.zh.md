# Tuff v2.4.17-beta.4 更新说明

## 摘要

- CoreBox 打包样式全量修复与 UnoCSS 单一事实源统一（`#2480`）：将 CoreBox 与主窗口统一到同一份 UnoCSS 配置并通过 Rollup 模块图自动扫描全部依赖组件，在 CoreBox 生产构建中启用 `tuffexOnDemandStylePlugin`、移除精简版替代壳组件以恢复完整 TuffEx 组件与统一基础样式，并恢复 `<TxBaseSurface mode="refraction">` 75% 半透明系统毛玻璃遮罩。
- 全量 9,714 图标 Brotli 运行时图集与 `TxIcon` 掩码渲染（`#2480`）：在构建期将 `@iconify-json/{ri,carbon,simple-icons}` 编译为按需懒解压的 Brotli 图标图集（约 2.2 MB 磁盘、空闲 0 内存），通过强类型 `AppEvents.icon.resolveGlyph` IPC 批量解析并由 `TxIcon` `maskUrl` 安全渲染，兼顾零静态膨胀与插件动态图标 100% 覆盖。
- 打包样式构建门禁与 Vite 安全升级（`#2480`）：在 CoreBox 生产构建链路中内置 `verify-corebox-packaged-styles` 门禁校验工具类、静态图标、TuffEx 组件样式与图标图集完整性，同时将 `vite` 升级至 `7.3.8` 以修复 `GHSA-p4f5-76q4-ffq7`。

## 变更内容

- CoreBox 打包样式回归修复、UnoCSS 统一与 TuffEx 一致性（`#2480`）：
  - **UnoCSS 单一事实源**：从 `apps/core-app/uno.config.ts` 导出共享主题、预设（含 `presetAttributify`）、转换器与 `createCoreBoxUnoConfig()`，移除硬编码文件扫描白名单与自研虚拟图标 CSS 加载器，彻底消除生产构建中丢失 87+ 工具类与静态图标的问题。
  - **真实 TuffEx 组件与统一基础样式**：为 CoreBox 生产构建挂载 `tuffexOnDemandStylePlugin` 并保护 CSS side-effects，删除 `entries/corebox/ui/*` 精简壳与 `corebox-tokens.scss`，恢复 `<TxBaseSurface class="CoreBox-Mask" mode="refraction" system-backdrop fake :opacity="0.75" />`，将 KaTeX 样式隔离至主窗口入口，并在 `entries/corebox/main.ts` 中统一加载 `@talex-touch/tuffex/base.css`、`styles/index.scss`、`styles/shell-tokens.scss`、`styles/accessibility.scss` 以及 `registerTuffexFxSurface()` / `configureZIndex({ seed: 10000 })`。
  - **Brotli 运行时图标图集**：新增构建期图集编译（`out/main/icon-atlas/{ri,carbon,simple-icons}.json.br`）、主进程懒解压查询模块（`src/main/modules/icon-atlas`，带原型属性安全隔离）、强类型 `AppEvents.icon.resolveGlyph` 传输事件、`TxIconGlyph.maskUrl` 渲染支持，以及渲染进程 `classGlyph` 解析器（全局样式表 0-IPC 快路径、微任务合并批查、有界缓存与已挂载 `TxIcon` 瞬时传输失败有界重试恢复）。
  - **构建验证门禁与依赖加固**：将基于 `@vue/compiler-sfc` 完整模板解析的 `scripts/verify-corebox-packaged-styles.mjs` 接入 CoreBox 生产构建与契约测试；将 `vite` 由 `7.3.7` 升级至 `7.3.8` 以消除高危安全通告 `GHSA-p4f5-76q4-ffq7`。
