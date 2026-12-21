# 布局原子化与动态布局系统（已归档 / Superseded）

> **状态**：已移除（Superseded）。此文档曾描述的动态布局系统（`DynamicLayout.vue`、`useDynamicTuffLayout.ts`、`layouts-definition.ts`、`LayoutShell.vue`、`SimpleLayout.vue` 等多预设布局与 `layoutAtomConfig`）已在主壳层重构中移除。

## 当前实现

- 主窗口使用统一的 `AppShell` 壳层布局；CoreBox 独立入口使用 `apps/core-app/src/renderer/src/views/box/CoreBoxShell.vue` 与 `CoreBox.vue`。
- 视觉令牌和默认折射表面由 TuffEx / TDS 统一定义（见 [base-surface-refraction-rendering.md](./base-surface-refraction-rendering.md) 与 `docs/design/tds/README.md`）。
