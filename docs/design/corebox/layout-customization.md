# 布局选择、预览与原子编辑器（已归档 / Superseded）

> **状态**：已移除（Superseded）。此文档曾描述的 Settings → Styles 布局卡片选择器（`LayoutSection.vue`、`LayoutAtomEditor.vue`、`LayoutPreviewFrame.vue`）与 `appSettingsData.layout` / `layoutAtomConfig` 配置项已随动态布局系统一并移除。

## 当前实现

- 外观设置集中管理主题模式、表面材质（默认 `refraction`）与动效偏好，不再提供多套壳层布局切换或原子布局编辑器。
- CoreBox 的主界面的展示形态由 `CoreBox.vue`（列表 / 网格结果、Launcher Widgets、侧边预览与内联 ⌘K 面板）统一管理。
