# Tuff v2.4.17-beta.11 更新说明

## 摘要

- 未登录时隐藏「AI 积分」卡片（`#2501`）：未登录状态下不再在设置总览展示冗余的 AI 积分占位卡片，同时将 `useCreditsSummary()` 的登录态监听迁入独立 `effectScope`，支持直接切换账号立即刷新并清理过期在途请求。
- 默认壁纸来源改为 `none`（`#2501`）：将默认壁纸配置与归一化回退从 `auto` 调整为 `none`，新配置不再默认回退拉取 Bing 每日壁纸导致半透明侧栏出现意外底色。
- CoreBox 列表项垂直居中与副标题裁切修复（`#2501`）：清零 `.BoxItemTitle` 上 `<h5>` 的浏览器默认外边距、为 `.BoxItem__content` 补齐纵向居中布局，并在无副标题内容时不渲染空 `ItemSubtitle` 容器，修复单行标题偏上与副标题被 44px 行高裁切的问题。

## 变更内容

- 设置总览与积分生命周期（`#2501`）：
  - **未登录状态收口**：在 `SettingUser.vue` 与 `CreditsSummaryBlock.vue` 中统一按 `isLoggedIn` 控制渲染，未登录时不展示积分区块。
  - **账号切换与竞态防护**：将 `useCreditsSummary()` 的认证监听器运行于独立 `effectScope(true)`，监听账号身份变化并在切换账号或登出时立即失效缓存、释放过期在途 Promise，同时在 `response.json()` 后复检 `requestId`。
- 默认主题壁纸配置（`#2501`）：
  - **纯净默认背景**：将 `appSettingOriginData.background.source`、`normalizeWallpaperSource()` 及 `ThemeStyle.vue` 的默认回退值从 `'auto'` 调整为 `'none'`。
- CoreBox 列表项排版（`#2501`）：
  - **标题居中与副标题完整显示**：为 `.BoxItemTitle` 增加 `margin: 0`、为 `.BoxItem__content` 设置纵向居中 flex 布局、收口空 `BoxItemNoticeMeta`，并让 `ItemSubtitle.vue` 仅在存在副标题、文件元信息或推荐徽章时渲染。
