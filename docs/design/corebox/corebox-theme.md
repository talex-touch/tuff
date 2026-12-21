# CoreBox 主题与自定义样式（已归档 / Superseded）

> **状态**：已移除（Superseded）。此文档曾描述的旧版 `useCoreBoxTheme.ts`、自定义 CSS 注入（`sanitizeUserCss`）与 `CoreBoxThemeConfig` 主题解析链路已在早期架构清理中移除。

## 当前实现

- CoreBox 外观表面统一由 `@talex-touch/tuffex-fx/base-surface`（`TxBaseSurface`，默认 `mode="refraction"` + `system-backdrop`）与共享设计令牌（`apps/core-app/src/renderer/src/styles/shell-tokens.scss`）驱动。
- 深浅色与高对比度主题状态由 `apps/core-app/src/renderer/src/modules/storage/theme-style.ts` 同步到 `html.dark` / `html.contrast`。
- 折射材质设计细节见 [base-surface-refraction-rendering.md](./base-surface-refraction-rendering.md)。
