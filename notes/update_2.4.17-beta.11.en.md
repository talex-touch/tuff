# Tuff v2.4.17-beta.11 Release Notes

## Summary Notes

- Hide AI Credits Card When Signed Out (`#2501`): removes the redundant signed-out AI Credits card in Settings Overview while moving `useCreditsSummary()` auth observation into a detached `effectScope` that tracks account switches and cancels obsolete in-flight fetches cleanly.
- Default Wallpaper Source Changed to `none` (`#2501`): updates default wallpaper source normalization and initial app settings from `auto` to `none` so new profiles no longer fall back to Bing daily wallpaper behind the translucent sidebar.
- CoreBox Result Row Vertical Alignment & Subtitle Fix (`#2501`): resets Chromium's default `<h5>` margin on `.BoxItemTitle`, vertically centers `.BoxItem__content`, and omits empty `ItemSubtitle` markup so single-line titles align cleanly with icons and subtitles are no longer clipped outside the 44px row.

## What's Changed

- Settings Overview & Credits Lifecycle (`#2501`):
  - **Signed-Out Visibility**: hides `CreditsSummaryBlock` in `SettingUser.vue` and inside `CreditsSummaryBlock.vue` when `isLoggedIn` is `false`.
  - **Auth & Account-Switch Safety**: runs the `useCreditsSummary()` auth watcher inside a detached `effectScope(true)`, refreshes immediately when the signed-in account changes, releases invalidated in-flight promises, and guards `response.json()` commits by `requestId`.
- Default Theme Wallpaper (`#2501`):
  - **Clean Default Background**: changes `appSettingOriginData.background.source`, `normalizeWallpaperSource()`, and `ThemeStyle.vue` fallbacks from `'auto'` to `'none'`.
- CoreBox List Item Layout (`#2501`):
  - **Title Alignment & Subtitle Clipping**: adds `margin: 0` to `.BoxItemTitle`, centers `.BoxItem__content` vertically with flex column layout, guards empty `BoxItemNoticeMeta`, and renders `ItemSubtitle.vue` only when subtitle text, file info, or a recommendation badge is present.
