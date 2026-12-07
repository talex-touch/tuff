# Windows Everything Packaged CoreBox UI Acceptance Evidence (`v2.4.15-beta.19`)

- **Captured date**: `2026-12-06` (`15:56–15:58 UTC`)
- **App version**: `2.4.15-beta.19` (`win32`, `x64`, `packaged: true`, `profileIsolated: true`)
- **Provenance**: GitHub Actions `Windows Everything Production Gate` (`windows-everything-production.yml`), [run `47666822632`](https://github.com/talex-touch/tuff/actions/runs/47666822632) (`9fff701`), artifact `windows-everything-production-evidence` (`102,012 B`).
- **Redaction**: `queryIncluded: false`, `resultPathsIncluded: false`, `resultTitlesIncluded: false`, `userHomeIncluded: false`; only synthetic CI marker `tuff-everything-ci-marker.txt` and empty-state probe query appear in DOM snapshots.

## Verified Evidence Summary

| Surface / Check | Artifact | Observed Result |
| --- | --- | --- |
| Live SDK CoreBox UI (`normal`, `@file`, `ext:txt`, empty) | `corebox-ui/corebox-ui.json` + 4 PNGs + 3 DOM JSONs | `gate.passed: true` (`sdk-napi` `1.4.1.1032`, `everything-provider` / `file-provider`, `markerMatchCount=1`) |
| Degraded Unavailable CoreBox UI | `corebox-ui/corebox-ui-degraded.json` + 4 PNGs + 3 DOM JSONs | `gate.passed: true` (`backend: unavailable`, `degradedState.observed=true`, `noticeVisible=true`, `zeroResultRows=true`) |
| SDK Backend Self-check | `everything-sdk.json` | `ok: true`, `200/200` samples, `p50: 3ms`, `p95: 4ms`, `max: 7ms` |
| CLI Backend Self-check | `everything-cli.json` | `ok: true`, `200/200` samples, `p50: 9ms`, `p95: 11ms`, `max: 14ms` |
| Unavailable Fallback Self-check | `everything-unavailable.json` | `ok: true`, `sdkUnavailable: true`, `cliUnavailable: true`, `sdkErrorCode: ERR_EVERYTHING_QUERY_FAILED`, `cliErrorCode: 8` |
| Packaged Native Addon | `packaged-native.json` | `ok: true`, `tuff_native_everything.node` (`189,440 B`, `sha256: e4896435a6e89e4ef1360b1b84548172cfc265c671ceb2b5351d772734d8d74f`) |

## Strict Re-Verification Commands

```bash
pnpm -C "apps/core-app" run everything:corebox-ui:verify -- \
  --input "../../docs/engineering/reports/windows-everything-acceptance-2026-12-06/corebox-ui/corebox-ui.json" \
  --requirePlatform win32 --requireModes normal,explicit-file,structured-filter \
  --requireBackend sdk-napi,cli --requireAvailable --requireResultRows --requireMarkerMatches \
  --requireScreenshots --requireEmptyState

pnpm -C "apps/core-app" run everything:corebox-ui:verify -- \
  --input "../../docs/engineering/reports/windows-everything-acceptance-2026-12-06/corebox-ui/corebox-ui-degraded.json" \
  --requirePlatform win32 --requireModes normal,explicit-file,structured-filter \
  --requireBackend unavailable --requireDegraded --requireScreenshots --requireResultRows
```

## Boundary (Not Claimed)

- This directory proves the packaged Windows Everything CoreBox UI and backend matrix required by `#308`.
- It does **not** substitute for the other 5 non-Everything Windows cases in `windows-acceptance-manifest/v1` (`windows-app-scan-uwp`, `windows-copied-app-path-index`, `windows-third-party-app-launch`, `windows-shortcut-launch-args`, `windows-tray-update-plugin-install-exit`), `search-trace` / `clipboard-stress` traces, or manual Windows desktop checks (`commonAppLaunch`, `updateInstall`, `divisionBoxDetachedWidget`, `timeAwareRecommendation`).
