# Release Notes Visual Acceptance Evidence (`#482`, `v2.4.15-beta.19`)

- **Captured date**: `2026-12-07`
- **Environment**: Official signed & notarized `/Applications/Tuff.app` (`v2.4.15-beta.19`, `darwin/arm64`, commit `19c6ab5ef`, `sha256:a7f0987d8f083bc75d0de169b11caf39968fc9fc1b082f6974497e2f02d15b36`, Developer ID `2L5YC85FQ7`).
- **Profile**: Fresh isolated `TUFF_STARTUP_BENCHMARK_USER_DATA_DIR` under `/tmp` seeded only with `{"beginner":{"init":true}}` (`app-setting.ini`), terminated and deleted immediately after capture.
- **Evidence boundary**: Packaged Electron visual-runtime capture via CDP (`apps/core-app/scripts/coreapp-visible-release-notes-probe.ts`), visually inspected at both `1440x1050` (desktop) and `720x900` (narrow) viewports. Distinct from workflow syntax (`actionlint`, exit `0`) and automated tests.

## Probe Checks (`5/5 passed`)

- `dialog-shown`: `.whats-changed-dialog` is in the document
- `dialog-has-entries`: `1` version block (`v2.4.15-beta.19 Beta`), `3` summary items
- `dialog-dismissible`: `.whats-changed-dialog__actions` (`Close`) present
- `dialog-dismissed-before-update-page`: `.whats-changed-dialog` dismissed via its action button before capturing `#/setting/update`
- `update-page-reached`: `#/setting/update` with `.SettingsPage` mounted and unobstructed

## Captured Artifacts (`4 PNGs`)

| Surface | Viewport | File |
| --- | --- | --- |
| `WhatsChangedDialog` | Desktop (`1440x1050`) | `release-notes-dialog-desktop-1440x1050.png` |
| `WhatsChangedDialog` | Narrow (`720x900`) | `release-notes-dialog-narrow-720x900.png` |
| `Settings -> Update` (`#/setting/update`) | Desktop (`1440x1050`) | `release-notes-update-page-desktop-1440x1050.png` |
| `Settings -> Update` (`#/setting/update`) | Narrow (`720x900`) | `release-notes-update-page-narrow-720x900.png` |
