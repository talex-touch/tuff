# Tuff v2.4.17-beta.4 Release Notes

## Summary Notes

- CoreBox Packaged Styles & UnoCSS SSOT Restoration (`#2480`): unifies CoreBox and MainWindow onto a single UnoCSS configuration using Rollup module-graph extraction instead of hardcoded file globs, mounts `tuffexOnDemandStylePlugin` for CoreBox production builds, removes stripped CoreBox UI shims in favor of real TuffEx components, and restores `<TxBaseSurface mode="refraction">` over system vibrancy/Mica with unified base tokens.
- Runtime Brotli Icon Atlas & `TxIcon` Mask Rendering (`#2480`): compiles all 9,714 `@iconify-json/{ri,carbon,simple-icons}` glyphs into compact Brotli atlases (~2.2 MB on disk, zero idle RAM) resolved on demand via typed `AppEvents.icon.resolveGlyph` IPC and rendered safely via `TxIcon` `maskUrl` without expanding CoreBox's eager CSS bundle or adding custom URL schemes.
- Packaged Style Verification Gate & Vite Security Update (`#2480`): adds `verify-corebox-packaged-styles` into the CoreBox production build pipeline to fail CI whenever utility classes, static icons, TuffEx component styles, or Icon Atlas artifacts regress, and upgrades `vite` to `7.3.8` to resolve `GHSA-p4f5-76q4-ffq7`.

## What's Changed

- CoreBox packaged styles, UnoCSS SSOT, and TuffEx parity (`#2480`):
  - **UnoCSS Single Source of Truth**: exports shared theme, presets (including `presetAttributify`), transformers, and icon collections from `apps/core-app/uno.config.ts` via `createCoreBoxUnoConfig()`, eliminating production-only stripped utility classes and bespoke virtual icon CSS loaders.
  - **Real TuffEx Components & Unified Base Styles**: mounts `tuffexOnDemandStylePlugin` inside CoreBox production builds, deletes the 14 stripped `entries/corebox/ui/*` shim components, restores `<TxBaseSurface class="CoreBox-Mask" mode="refraction" system-backdrop fake :opacity="0.75" />`, moves KaTeX CSS exclusively to MainWindow, and loads `@talex-touch/tuffex/base.css`, `styles/index.scss`, `styles/shell-tokens.scss`, and `styles/accessibility.scss` in `entries/corebox/main.ts` alongside `registerTuffexFxSurface()` and `configureZIndex({ seed: 10000 })`.
  - **Brotli Runtime Icon Atlas**: adds build-time Brotli compilation (`out/main/icon-atlas/{ri,carbon,simple-icons}.json.br`), main-process lazy decompressor with own-property lookup guards (`src/main/modules/icon-atlas`), typed `AppEvents.icon.resolveGlyph` transport event, `TxIconGlyph.maskUrl` support, and a renderer `classGlyph` resolver with global stylesheet fast path, microtask batching, bounded cache, and bounded one-shot retry recovery for mounted `TxIcon` instances.
  - **Build Gate & Dependency Hardening**: wires `scripts/verify-corebox-packaged-styles.mjs` (using `@vue/compiler-sfc` full template parsing) into CoreBox production builds and contract tests, and upgrades `vite` from `7.3.7` to `7.3.8` (`GHSA-p4f5-76q4-ffq7`).
