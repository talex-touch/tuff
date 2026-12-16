# Tuff v2.4.17-beta.3 Release Notes

## Summary Notes

- First-Principles Core Architecture & Performance Overhaul (`#2478`): introduces a dedicated ultra-lean CoreBox entry (`corebox.html`, ~76 KB gz eager) and preload (`preload/corebox.ts`), a 3-tier lazy main-process startup model with 0 Hz idle polling, a unified Rust search kernel (`UnifiedSearchArena`) with zero-copy `TUFFIDX4` mmap snapshots, persistent multiplexed `MessagePort` + lock-free `SharedArrayBuffer` transport, dormant-first plugin runtime with declarative `TuffView` IR for official plugins, and zero-copy native screenshot/OCR/local voice pipelines.
- Linux Parity, Tuffer Orchestration & Search Infrastructure (`#2465`): completes Linux Tesseract OCR, desktop scanning, and updater parity, wires `TuffHelperRuntime` and search-kernel dispatch contracts, ships browser Phase 3 adblock & smart dark mode, introduces TuffEx v1 L2 packages, and decomposes core provider services (`app-provider`, `file-provider`, `plugin`, `quick-ops`).
- Overview, Performance UI & Offline Changelog Polish (`#2464`): removes legacy CoreBox customization plumbing, redesigns the Overview AI credits card and Performance settings page with AA contrast, shows feature/plugin shortcuts inside CoreBox plugin previews, and enables browsing offline bundled release notes in Update History.

## What's Changed

- First-principles architecture overhaul across Search, Indexing, Startup, AI/Vision, and Plugins (`#2478`):
  - **CoreBox & Startup**: splits CoreBox into a dedicated `corebox.html` entry and lean preload without main-window splash/Sentry overhead, introduces Tier-1 / Tier-2 / Tier-3 on-demand main-process module loading, and replaces idle polling loops with demand-scheduled timers.
  - **Search & File Indexing**: unifies App/File/Plugin search into Rust `UnifiedSearchArena` with `TUFFIDX4` mmap snapshots, parallelizes Rust native filename/pinyin recall alongside SQLite FTS content search, retires redundant SQLite `file-provider` keyword postings, and adds binary-quantized pre-filtering with SIMD cosine re-ranking for vector recall.
  - **Transport & Plugin Runtime**: enables persistent per-WebContents multiplexed `MessagePort` and `SharedArrayBuffer` ring transport, introduces dormant-first plugin activation with tiered host pooling and deterministic per-plugin partitions (cleared cleanly on uninstall), and migrates `json-formatter`, `touch-browser-open`, and `clipboard-history` quick-browse onto declarative `TuffView` IR.
  - **AI, Vision & Voice**: adds zero-copy `tuff-native-ocr` binary framing with concurrent slots and per-request cancellation, zero-re-capture cached screenshot region cropping, resident local `sherpa-onnx` voice workers, parallel context-hygiene reads with epoch caching, and prompt-cache/stream coalescing.
- v2.4.17 platform parity, Tuffer orchestration & SRP decomposition (`#2465`):
  - Closes Linux parity gaps across native Tesseract OCR, desktop app indexing, search diagnostics, and updater flows.
  - Wires `TuffHelperRuntime`, hardens search kernel & persistence port generation tracking, adds browser Phase 3 adblock/smart dark mode controls, and lands TuffEx v1 L2 vertical packages and SRP Wave C service extractions.
- Desktop UI & update history polish (`#2464`):
  - Removes CoreBox customization editor plumbing, refreshes the Overview credits card and Performance settings page, surfaces feature/plugin shortcuts in CoreBox plugin preview, scopes Herdr Space visibility to detected local `herdr`, and adds offline release-notes browsing in Update History.
