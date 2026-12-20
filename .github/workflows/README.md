# GitHub Actions Workflows

This directory contains GitHub Actions workflows for CI/CD automation.

## Workflows Overview

### Main Application Workflows

- **`ci.yml`** - Main CI workflow for pull requests
  - Checks for disallowed file changes (lock files)
  - Runs the canonical read-only `mise run docs:verify` documentation gate after a frozen dependency install
  - Runs typecheck on the entire monorepo
  - Uses read-only `pull_request` on `main` / `master`; workflows that execute PR code must not use `pull_request_target`

- **`native-protocol.yml`** - Rust native protocol matrix
  - Runs only when native protocol, CoreApp native transport, or native facade files change
  - Checks the shared Cargo workspace with rustfmt, clippy `-D warnings`, tests, and release builds on macOS, Windows, and Linux
  - Builds and dlopens the ordinary screenshot addon, verifies its protocol-only exports, then builds the deterministic backend for CoreApp `NativeTransport` attachment/stream integration and restores the ordinary addon
  - Builds the protocol fixture addon and runs Node carrier/package contracts
  - Installs Linux ALSA plus xcap PipeWire/XCB/XRandR/Wayland/EGL/Clang development libraries explicitly instead of relying on runner image accidents

- **`build-and-release.yml`** - Build and release workflow for Electron app
  - Builds the application for multiple platforms
  - Creates releases and uploads artifacts
  - Generates `tuff-release-manifest.json` for updater validation
  - Syncs Release metadata/assets to Nexus APIs (tag push only)
  - Follows the GitHub manifest asset redirect, skips updater/debug YAML metadata from the Nexus platform asset matrix, and backfills sha256 from `tuff-release-manifest.json` for all tags
  - Supports explicit `beta`, `snapshot`, and `release` manual build types; `v*-beta*` tags are published as pre-releases with BETA runtime metadata and snapshot packaging policy
  - Uploads only release assets and updater metadata from each platform job, not the full unpacked `dist`
  - Generates concise GitHub release notes from the previous same-channel tag range, including merged PR metadata and bilingual summaries
  - Appends a "Download Based on Your Device" matrix to the end of generated GitHub/Nexus release notes; desktop rows point to current release/download surfaces, mobile rows stay marked as planned until mobile build assets exist
  - Notes sync priority (tag push): committed `notes/update_<version>.zh.md` + `notes/update_<version>.en.md` → `notes/update_<version>.md` → generated bilingual notes → GitHub release body fallback
  - 若配置 `NEXUS_SYNC_BASE_URL` 或 `ADMIN_CF_ACCESS_CLIENT_ID` / `ADMIN_CF_ACCESS_CLIENT_SECRET`，则仍会正常执行完整 Nexus 同步链路
  - `sync-nexus-release` 仅在 `POST /api/releases` 返回精确的重复 tag 错误时才转 `PATCH`；其余非 2xx 会按真实错误失败
  - Nexus `create / patch / get / link-github / publish` 成功响应会额外校验最小 JSON 结构，避免 HTML 错页或错误代理页被误判为成功
  - Gate D remote manifest check validates `tuff-release-manifest.json` on the GitHub Release; Nexus assets remain the downloadable platform matrix and should not use fake platform/arch slots for metadata

- **`mobile-ci.yml`** - Tuff Mobile Companion CI (`apps/tuff-mobile`)
  - Runs on `pull_request` and `push` to `master` / `stage` when `apps/tuff-mobile`, `packages/tuffex*`, or `remote-companion` protocol/bridge/relay files change
  - Runs shared protocol/bridge/relay tests, `apps/tuff-mobile` lint, typecheck, unit & real LAN/Blind-Relay E2EE interop tests, production bundle build, bundle hygiene check (zero desktop heavy peers), and `macos-26` iOS overlay/plist lint

- **`mobile-release.yml`** - Tuff Mobile Automated Release (iOS TestFlight · Android APK/AAB · PWA)
  - Automatically triggers on official `v*.*.*` release tags (compliant with `branch-policy.yml`) and supports one-click manual `workflow_dispatch` (`testflight-beta`, `testflight-release`, `dry-run`)
  - Derives Apple-compliant 3-part `MARKETING_VERSION` and strictly monotonic `CURRENT_PROJECT_VERSION` / Android `versionCode` via `apps/tuff-mobile/scripts/sync-mobile-version.mjs`
  - Builds signed iOS `.ipa` on `macos-26`, uploads to TestFlight reusing existing `APPLE_API_KEY_*` secrets, and publishes bilingual What's New notes + beta group assignment via `apps/tuff-mobile/scripts/asc-testflight-distribute.mjs` (or runs unsigned iOS Simulator build verification on `dry-run` / before signing secrets are added)
  - Builds Android `.apk` + `.aab` on `ubuntu-24.04`, deploys PWA to Cloudflare Pages when configured, and attaches Android/PWA artifacts + `SHA256SUMS.txt` to the matching GitHub Release tag
  - See `docs/engineering/specs/guides/mobile-release-and-testflight.md` for full setup and secret checklist

- **`sync-nexus-release-notes.yml`** - Push corrected release notes of a shipped tag to Nexus
  - Manual `workflow_dispatch` with `tag` (e.g. `v2.4.15-beta.9`); reads `notes/update_<version>.{zh,en}.md` from the dispatched branch, so notes fixed after the tag shipped are what Nexus gets
  - Same generator and arguments as `sync-nexus-release`, so the strict bilingual contract still applies; HTML comes from the GitHub Markdown API and a failed render fails the run
  - Only `PATCH /api/releases/<tag>` with `notes` + `notesHtml`: no create, asset re-link, publish, rebuild, or release quality gate, and the GitHub Release is untouched
  - Reads the release back and fails unless the notes match what was sent and every other release field (status, publishedAt, rollback fields…) is unchanged; assets are not compared, since `PATCH` cannot change them and each asset's signed `downloadUrl` differs on every read
  - Needs `NEXUS_API_KEY` with `release:write`; CF Access credentials as in `sync-nexus-release`

- **`pr-flags.yml`** - PR flag management
  - Runs on `pull_request` for same-repo non-Dependabot PRs (plus manual `workflow_dispatch` with `pr_number` for fork/arbitrary PRs) and never checks out or executes PR code
  - Adds/removes `needs-release-note` and `needs-ai-review` labels based on PR template checkboxes using least-privilege `pull-requests: write` and `issues: write`

- **`ai-review.yml`** - Opt-in AI pull-request review
  - Runs on `pull_request` gated to same-repo non-Dependabot PRs (avoiding `pull_request_target` startup failures), and still checks out only the trusted base commit without installing or executing pull-request head code
  - Uses `contents: read`, `pull-requests: read`, and `issues: write`; repository secrets are exposed only to the trusted `scripts/ci/ai-review.mjs`
  - Accepts checked Chinese or English PR-template requests, skips drafts, missing provider credentials, and author associations outside the configured allowlist
  - Cancels superseded runs per pull request so only the latest event can create or update the bot review comment

- **`release-drafter.yml`** - Release draft automation
  - Updates the release draft on `main` / `master` pushes and merged PRs
  - The final GitHub Release body is generated by `build-and-release.yml`; release-drafter remains a draft signal, not the publish-time source of truth

- Contributors README automation was retired on `2026-04-22`
  - The previous `readme-contributors.yml` workflow kept generating duplicate README PRs on `master` pushes, so it was disabled and removed to keep the official PR queue stable

- OmniPanel Gate automation was retired on `2026-05-18`
  - The previous `omnipanel-gate.yml` workflow ran OmniPanel scoped typecheck/lint/unit/build/smoke as an independent GitHub Actions gate. It has been removed; OmniPanel regressions now rely on ordinary nearest-path validation or explicit local commands instead of an automatic standalone gate.

### Package CI Workflows

#### Reusable Workflow

**`package-ci.yml`** - Reusable workflow for package CI/CD

This is a reusable workflow that can be called by other workflows to standardize package CI/CD processes.

**Inputs:**

- `package-name` (required) - Package name for identification
- `package-path` (required) - Path to package relative to repo root
- `run-lint` (optional, default: `false`) - Enable linting
- `run-test` (optional, default: `false`) - Enable tests
- `run-build` (optional, default: `false`) - Enable build
- `run-typecheck` (optional, default: `false`) - Enable typecheck
- `build-command` (optional, default: `pnpm build`) - Custom build command
- `test-command` (optional, default: `pnpm test`) - Custom test command
- `lint-command` (optional, default: `pnpm lint`) - Custom lint command
- `typecheck-command` (optional, default: `pnpm typecheck`) - Custom typecheck command

**Features:**

- Automatic dependency caching
- Conditional job execution based on inputs
- Build artifact upload with 7-day retention
- Consistent Node.js and PNPM setup across packages

#### Package-Specific Workflows

- **`package-utils-ci.yml`** - CI for `@talex-touch/utils`
  - Triggers on changes to `packages/utils/**`
  - Runs lint and tests; TypeScript source package has no build step

- **`package-utils-publish.yml`** - Publish for `@talex-touch/utils`
  - Triggers on version changes in `packages/utils/package.json` (push to `main` / `master`), or when the workflow itself changes
  - Publishes when the current version is missing from npm, even if the pushed `package.json` version did not change relative to the previous commit
  - Runs `packages/utils` tests before publish
  - Publishes to npm with `latest` for stable versions and `next` for prereleases
  - If npm reports the target version was already published, the workflow re-probes the registry and treats the run as success when the version is already visible
  - Requires repository secret `NPM_TOKEN` with publish permission for the `@talex-touch` scope

- **`package-tuffex-ci.yml`** - CI for `@talex-touch/tuffex`
  - Triggers on changes to `packages/tuffex/**`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, or package CI workflow files
  - Runs build process

- **`package-tuffex-publish.yml`** - Publish for `@talex-touch/tuffex-core`, `@talex-touch/tuffex`, `@talex-touch/tuffex-react`, and `@talex-touch/tuffex-wc`
  - Triggers on `packages/tuffex/**`, `packages/tuffex-core/**`, `packages/tuffex-react/**`, `packages/tuffex-wc/**`, `pnpm-lock.yaml`, workspace catalog, publish scripts (`check-package-publish-bump.mjs` / `publish-package.mjs`), workflow changes (push to `main` / `master`), or manual `workflow_dispatch`
  - Runs `publish-core` first, then `publish` and `publish-react` (waiting for `@talex-touch/utils` and `@talex-touch/tuffex-core` as needed), and finally `publish-wc` after both `publish-core` and `publish`
  - Uses `scripts/check-package-publish-bump.mjs` so a package publishes when its version bumped or the current version is missing from npm
  - Builds, tests, type-checks, lints, and publishes to npm with `latest` / `next` dist-tag selection
  - Skips when the target version is unchanged and already exists on npm
  - Publishes through npm trusted publishing (OIDC) only: each TuffEx package has a trusted publisher bound to this workflow file, and `NPM_TOKEN` is not passed to these jobs

- **`package-tuff-cli-ci.yml`** - CI for CLI packages
  - Triggers on `packages/tuff-cli/**`, `packages/tuff-cli-core/**`, or `packages/unplugin-export-plugin/**`
  - Runs `tuff-cli-core` lint/test/build, then `tuff-cli` lint/build

- **`package-tuff-cli-publish.yml`** - Publish for CLI/build-tool packages
  - Publishes `@talex-touch/unplugin-export-plugin` and `@talex-touch/tuff-cli`
  - Publishes when a package version changed or the current version is missing from npm
  - Does not publish internal `@talex-touch/tuff-cli-core`
  - Does not publish the removed `@talex-touch/tuffcli` compatibility package or the removed `@talex-touch/tuff-core` stub
  - Waits for the current `@talex-touch/utils` version before publishing `@talex-touch/unplugin-export-plugin`
  - Uses `latest` for stable versions and `next` for prereleases
  - Syncs publish summary to Nexus dashboard updates API

- **`package-unplugin-ci.yml`** - CI for `@talex-touch/unplugin-export-plugin`
  - Triggers on changes to `packages/unplugin-export-plugin/**`
  - Runs lint, tests, and build

- **`package-tuff-intelligence-ci.yml`** - CI for `@talex-touch/tuff-intelligence`
  - Triggers on `packages/tuff-intelligence/**` or `packages/utils/**`
  - Runs lint and build

- **`package-tuff-intelligence-publish.yml`** - Publish for `@talex-touch/tuff-intelligence`
  - Triggers on `packages/tuff-intelligence/package.json`, `packages/utils/package.json`, or workflow changes (push to `main` / `master`)
  - Publishes when the current package version is missing from npm, even if the package version did not change relative to the pushed base
  - Waits for the current `@talex-touch/utils` version to be visible on npm before publishing
  - Publishes to npm with `latest` / `next` dist-tag selection
  - Requires repository secret `NPM_TOKEN` with publish permission for the `@talex-touch` scope

#### npm trusted publishing

Publishing moves to npm trusted publishing (OIDC) one package at a time. TuffEx is done. `@talex-touch/utils`, `tuff-intelligence`, `tuff-cli`, `unplugin-export-plugin` and the `touch-*-plugin` packages still publish with `NPM_TOKEN`, a 2FA-bypass token that npm revokes in January 2027; `npm-token-watch.yml` checks it weekly.

A new trusted publisher expires unless a publish validates it within 2 days, so set one up right before that package's next release lands, or right after its publish fails for lack of a token and then re-run that run:

```bash
npm trust github @talex-touch/<package> --repo talex-touch/tuff --file <publish-workflow>.yml --allow-publish --yes
```

- Needs npm 11.15.0+ and an interactive `npm login` on an account with 2FA; a 2FA-bypass token is rejected. The first call asks for 2FA and offers to skip it for the next 5 minutes. `npm trust list @talex-touch/<package>` shows what is configured.
- After the release, `npm view @talex-touch/<package>@<version> _npmUser` shows `GitHub Actions` when the publish went through OIDC. Name the version: a bare package name reads the `latest` dist-tag, and these workflows publish prereleases under `next` (or whatever tag `plugin-npm-publish.yml` is given).
- Stop passing `NPM_TOKEN` to a workflow only once every package it publishes shows `GitHub Actions`, as `package-tuffex-publish.yml` does. `package-tuff-cli-publish.yml` and `plugin-npm-publish.yml` each publish several packages with the one token, so dropping it when the first of them moves breaks the next release of the rest.
- Once no workflow passes `NPM_TOKEN`: delete the secret, revoke the token on npmjs.com, and remove `npm-token-watch.yml`.

## Adding CI for a New Package

To add CI for a new package, create a new workflow file:

```yaml
name: Your Package CI

on:
  pull_request:
    branches:
      - main
    paths:
      - "packages/your-package/**"
      - ".github/workflows/package-your-package-ci.yml"
      - ".github/workflows/package-ci.yml"
  push:
    branches:
      - main
    paths:
      - "packages/your-package/**"

permissions:
  contents: read

jobs:
  ci:
    uses: ./.github/workflows/package-ci.yml
    with:
      package-name: your-package
      package-path: packages/your-package
      run-typecheck: true
      run-lint: true
      run-test: true
      run-build: true
      # Customize commands if needed
      build-command: pnpm build
      test-command: pnpm test
```

## Best Practices

1. **Path Filters**: Always include the workflow file itself in the path filter to trigger on workflow changes
2. **Reusable Workflow**: Include `package-ci.yml` in path filters so changes to the reusable workflow trigger all package CIs
3. **Conditional Steps**: Only enable steps (lint, test, build) that your package actually supports
4. **Custom Commands**: Override default commands if your package uses different script names
5. **Runtime Versions**: Read Node from `.node-version` and PNPM from the root `package.json#packageManager`; do not add workflow-local overrides
6. **Action Runtime**: Keep JavaScript actions on Node 24-compatible major versions; this is separate from the project runtime declared by `.node-version`
7. **Permissions**: Keep package validation read-only with `permissions: contents: read`

## Workflow Execution Order

For package workflows:

1. Checkout code
2. Setup PNPM and Node.js
3. Install dependencies (with caching)
4. Run typecheck (if enabled)
5. Run lint (if enabled)
6. Run tests (if enabled)
7. Run build (if enabled)
8. Upload build artifacts (if build enabled)

## Debugging Workflows

- Check the Actions tab in GitHub for workflow runs
- Review logs for each step
- Ensure package scripts exist in `package.json`
- Verify path filters match your file changes
- Test locally with the same commands before pushing

## Maintenance

When updating:

- Keep Node.js version in sync with Volta configuration
- Update PNPM version when upgrading in the project
- Review all `uses:` action majors against the current GitHub Actions runtime baseline; avoid `ACTIONS_ALLOW_USE_UNSECURE_NODE_VERSION` and do not use `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24` as a long-term fix
- Review and update path filters when restructuring packages
- Test workflow changes in a feature branch first
