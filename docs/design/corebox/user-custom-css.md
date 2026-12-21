# 用户自定义 CSS 约定与安全限制（已归档 / Superseded）

> **状态**：已移除（Superseded）。此文档曾描述的 `sanitizeUserCss.ts` 与向 `LayoutShell.vue` / `CoreBox.vue` 注入用户原始 `<style>` 的机制已移除，当前运行时不再支持任意用户自定义 CSS 注入。

## 当前约束

- 样式统一通过语义令牌（`--tx-*` / `--shell-*`）与主题模式（Light / Dark / Contrast）控制，以确保可访问性对比度、CSP 策略和打包态一致性。
