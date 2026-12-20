# Tuff Mobile Companion — Automated Release & TestFlight CI/CD Guide

> **Workflows**: [`.github/workflows/mobile-ci.yml`](../../../../.github/workflows/mobile-ci.yml) · [`.github/workflows/mobile-release.yml`](../../../../.github/workflows/mobile-release.yml)
> **App Manifest**: [`apps/tuff-mobile/package.json`](../../../../apps/tuff-mobile/package.json)
> **Bundle ID / Application ID**: `com.talextouch.tuff.mobile`

---

## 1. Release Model (Aligned with `branch-and-release.md`)

Tuff Mobile follows the repository's single tag policy (`pnpm check branch-policy`):

| Trigger | Channel | iOS Output | Android Output | PWA Output |
| --- | --- | --- | --- | --- |
| `vX.Y.Z-beta.N` tag on `stage` | `beta` | Signed `.ipa` → **TestFlight** + bilingual What's New + Beta Group | Signed `.apk` + `.aab` + `SHA256SUMS.txt` attached to GitHub pre-release | Cloudflare Pages (`stage` branch) + tarball |
| `vX.Y.Z` tag on `master` | `release` | Signed `.ipa` → **TestFlight / App Store Connect** Release Candidate | Signed `.apk` + `.aab` + `SHA256SUMS.txt` attached to GitHub release | Cloudflare Pages (`master` production) + tarball |
| Manual `workflow_dispatch` (`dry-run`) | `dry-run` | Unsigned iOS Simulator `xcodebuild` verification (zero signing secrets needed) | Unsigned Gradle `assembleRelease` + `bundleRelease` verification | Bundle hygiene + archive check |
| Manual `workflow_dispatch` (`testflight-beta` / `testflight-release`) | `beta` / `release` | Full TestFlight build & upload for chosen target(s) | Full Android release build | Full Cloudflare Pages deploy |

### Version & Monotonic Build Number Mapping

Handled deterministically by [`apps/tuff-mobile/scripts/sync-mobile-version.mjs`](../../../../apps/tuff-mobile/scripts/sync-mobile-version.mjs):

- **iOS `MARKETING_VERSION` / `CFBundleShortVersionString`**: strict 3-part `MAJOR.MINOR.PATCH` (prerelease suffix `-beta.N` is stripped to satisfy App Store Connect validation).
- **Android `versionName`**: full `MAJOR.MINOR.PATCH` or `MAJOR.MINOR.PATCH-beta.N`.
- **iOS `CURRENT_PROJECT_VERSION` & Android `versionCode`**: monotonic integer `MAJOR * 10_000_000 + MINOR * 100_000 + PATCH * 1_000 + slot` (beta builds occupy `001..899`, stable releases occupy `900..999`, guaranteed `< 2,100,000,000`).

---

## 2. GitHub Secrets Checklist

### Already Configured in This Repository (Reused Automatically)

| Secret | Used By | Purpose |
| --- | --- | --- |
| `APPLE_API_KEY_ID` | iOS TestFlight (`altool` + ASC API) | App Store Connect API Key ID |
| `APPLE_API_ISSUER` | iOS TestFlight (`altool` + ASC API) | App Store Connect Issuer UUID |
| `APPLE_API_KEY_CONTENT` | iOS TestFlight (`altool` + ASC API) | App Store Connect `.p8` private key (raw PEM or base64) |
| `CLOUDFLARE_ACCOUNT_ID` | PWA Deploy | Cloudflare account ID |
| `CLOUDFLARE_API_TOKEN` | PWA Deploy | Cloudflare Pages deploy token |

### New Secrets to Add Once for Signed Mobile Releases

| Secret | Platform | How to Generate |
| --- | --- | --- |
| `IOS_DIST_CERT_P12_BASE64` | iOS TestFlight | Export `Apple Distribution` cert + private key from Keychain Access as `.p12`, then `base64 -i ios-dist.p12 \| pbcopy` |
| `IOS_DIST_CERT_PASSWORD` | iOS TestFlight | Passphrase set when exporting `.p12` |
| `IOS_PROVISIONING_PROFILE_BASE64` | iOS TestFlight | Create App Store Distribution profile for `com.talextouch.tuff.mobile` in Apple Developer Portal, then `base64 -i profile.mobileprovision \| pbcopy` |
| `IOS_TEAM_ID` *(optional)* | iOS TestFlight | Auto-extracted from provisioning profile if omitted |
| `ANDROID_KEYSTORE_BASE64` | Android Release | Generate upload keystore via `keytool -genkeypair`, then `base64 -i release.jks \| pbcopy` |
| `ANDROID_KEYSTORE_PASSWORD` | Android Release | Keystore store password |
| `ANDROID_KEY_ALIAS` | Android Release | Key alias inside keystore |
| `ANDROID_KEY_PASSWORD` | Android Release | Key password |

### Optional Repository Variable

- `TUFF_MOBILE_CF_PAGES_PROJECT`: Cloudflare Pages project name (defaults to `tuff-mobile`).

---

## 3. One-Time Apple Developer & App Store Connect Setup

1. Register App ID **`com.talextouch.tuff.mobile`** in Apple Developer Portal (enable **Push Notifications** and **Associated Domains** if using `https://tuff.tagzxia.com/pair` Universal Links).
2. Create an **App Store Connect** app record bound to `com.talextouch.tuff.mobile`.
3. Create an **App Store Distribution** provisioning profile for `com.talextouch.tuff.mobile` and upload it as `IOS_PROVISIONING_PROFILE_BASE64`.
4. Ensure the existing App Store Connect API Key (`APPLE_API_KEY_ID`) has **App Manager** (or **Admin**) role so both `altool` upload and `betaBuildLocalizations` / `betaGroups` TestFlight distribution succeed.
5. `ITSAppUsesNonExemptEncryption` is already set to `false` in [`apps/tuff-mobile/native/ios/Info.plist.overlay.json`](../../../../apps/tuff-mobile/native/ios/Info.plist.overlay.json), so TestFlight skips manual export compliance holds.

---

## 4. Local Release Verification Commands

```bash
# 1. Lint, typecheck, test, build & verify zero heavy desktop peer leakage
pnpm -C apps/tuff-mobile run lint
pnpm -C apps/tuff-mobile run typecheck
pnpm -C apps/tuff-mobile run test
pnpm -C apps/tuff-mobile run build
pnpm -C apps/tuff-mobile run verify:bundle

# 2. Check resolved mobile version & build number for a release tag
node apps/tuff-mobile/scripts/sync-mobile-version.mjs --version v2.4.18-beta.1

# 3. Prepare local Capacitor iOS or Android native shell (applies Info.plist / Manifest / icons / versions)
pnpm -C apps/tuff-mobile run native:prepare:ios
pnpm -C apps/tuff-mobile run native:prepare:android
```
