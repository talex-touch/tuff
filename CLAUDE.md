# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Project Workflow

Follow the confirmed scope, engineering knowledge entry points, and `Delivery self-check & Git autonomy` rules in `AGENTS.md`: proactively commit and push verified `task/<type>/<slug>` branches when green, and obtain explicit user authorization before merging into `master`/`stage`, force-pushing, deleting shared branches, or cutting/publishing releases. Check the current branch/worktree before writing and verify changed behavior in its actual runtime. Existing records under `docs/comet/` are read-only engineering history, not an active task lifecycle.

## Development Commands

### Core Application Development
- `pnpm core:dev` - Start development server for the main Electron app
- `pnpm build` - Build the main application for production
- `pnpm build:app --type=beta` - Package a beta build
- `pnpm build:app --type=snapshot` - Package a snapshot build
- `pnpm build:app --type=release` - Package a release build

### Platform-Specific Builds
`--target` selects the platform (default: host) and `--type` the channel (default: release).

- `pnpm build:app --target=win --type=snapshot` - Build Windows snapshot
- `pnpm build:app --target=mac --type=snapshot` - Build macOS Apple Silicon (`arm64`-only; Intel `darwin/x64` retired 2026-12-03) snapshot
- `pnpm build:app --target=linux --type=snapshot` - Build Linux snapshot

### Type Checking (within apps/core-app/)
- `npm run typecheck` - TypeScript validation for both main and renderer processes
- `npm run typecheck:node` - Main process type checking only
- `npm run typecheck:web` - Renderer process type checking only

### Database Operations (within apps/core-app/)
- `npm run db:generate` - Generate Drizzle ORM migrations
- `npm run db:migrate` - Run database migrations

### Documentation (Nexus site)
- `pnpm nexus:dev` - Start the docs / ecosystem site dev server
- `pnpm nexus:build` - Build the docs / ecosystem site

### Code Quality
- `pnpm lint` - Run ESLint on all code
- `pnpm lint:fix` - Run ESLint with auto-fix
- `pnpm check <gate> [--self-test]` - Run one static gate; `pnpm check --list` prints every gate
- `pnpm -F test run test` - Run the `packages/test` integration suite once and exit

### Publishing
- `pnpm utils:publish` - Publish @talex-touch/utils package to npm

## Architecture Overview

### Monorepo Structure
This is a pnpm workspace monorepo with the main Electron application in `apps/core-app/` (macOS Apple Silicon `arm64`-only; Intel `darwin/x64` retired 2026-12-03; Windows & Linux supported), utility and UI packages in `packages/`, plugins in `plugins/` (39 active plugin dirs), the standalone TuffEx docs site in `apps/tuffex-docs/`, and the Nexus ecosystem apps (`apps/nexus-api/`, `apps/tuff-web/`, `apps/nexus-console/` from the Razor Worker split alongside `apps/nexus/` as the live production rollback net until route parity is complete).

### Technology Stack
- **Electron**: ^43.8.13 (upgrading from `^41.10.6` in Wave 0/1 hardening to patch `GHSA-jr5w-w6x2-84p9` and eliminate the `.github/prod-audit-allowlist.json` exemption; macOS Apple Silicon `arm64`-only) with Node.js 26.0.0+
- **Vue**: ^3.5.42 with Vue Router ^5.5.0 and Pinia ^3.0.4
- **TypeScript**: 5.9.3
- **Build Tools**: Electron-Vite 4.0.1, Vite 7.3.6 (7.3.7 override), Electron-Builder 26.15.3
- **UI**: TuffEx (`0.9.15` + `tuffex-core`/`tuffex-react`/`tuffex-wc` `0.3.2`, 207/207 parity), UnoCSS 66.7.5, SASS 1.101.0
- **Database**: Drizzle ORM 0.45.2 with LibSQL ^0.18.0 (`@libsql/client`)
- **Utilities**: VueUse ^14.4.0, Dayjs 1.11.21, `@talex-touch/tuff-native` (native OCR / screenshot / audio / Everything / translation), `@xterm/xterm` 6.0.0 / `node-pty`
- **Logging**: log4js 6.9.1

### Core Application Architecture (apps/core-app/)

**Main Process (src/main/):**
- **TouchApp**: Core application class managing window, modules, and configuration
- **TouchWindow**: Wrapper around Electron BrowserWindow with platform-specific enhancements (Vibrancy on macOS, Mica on Windows)
- **ModuleManager**: Manages lifecycle of application modules with hot-reloading support
- **TouchCore**: Entry point that initializes the application and loads all modules

**Key Modules:**
- **CoreBox** ([modules/box-tool/core-box.ts](apps/core-app/src/main/modules/box-tool/core-box.ts)): Main search/launcher interface with global shortcut (Alt+Space, i.e. ⌥Space on macOS)
- **PluginManager** ([modules/plugin/plugin-provider.ts](apps/core-app/src/main/modules/plugin/plugin-provider.ts)): Handles plugin loading, lifecycle, and feature registration
- **Storage** ([modules/storage/](apps/core-app/src/main/modules/storage/)): Configuration and data persistence with 100MB per-plugin limits
- **Channel System** ([core/channel-core.ts](apps/core-app/src/main/core/channel-core.ts)): IPC communication between main/renderer/plugin processes
- **Database** ([modules/database/](apps/core-app/src/main/modules/database/)): Drizzle ORM with LibSQL for structured data storage
- **Terminal** ([modules/terminal/](apps/core-app/src/main/modules/terminal/)): Piped-stdio command runner (XTerm.js renderer UI; not a full PTY — no TTY semantics)
- **OCR** ([modules/ocr/](apps/core-app/src/main/modules/ocr/)): Native OCR via @talex-touch/tuff-native (Apple Vision / Windows OCR) with AI-provider fallback
- **Clipboard** ([modules/clipboard/](apps/core-app/src/main/modules/clipboard/)): System clipboard operations
- **SecretVault** ([modules/secret-vault/](apps/core-app/src/main/modules/secret-vault/)): Main-process Secret Vault Broker (`0059_secret_vault`, encrypted store, loopback bridge, blind runner, redactor, isolated approval prompt, `tuff vault` CLI)
- **A2AHost** ([modules/a2a-host/](apps/core-app/src/main/modules/a2a-host/)): Agent-to-Agent interoperability host, typed SDK, and settings
- **SessionOrchestration** ([modules/session-orchestration/](apps/core-app/src/main/modules/session-orchestration/)): Primary Tuffer (Lead) + Worker session control plane, Task DAG engine, Human Inbox, artifact store, and scoped loopback MCP bus (`betaFeatures.sessionOrchestration`)
- **LauncherImport** ([modules/launcher-import/](apps/core-app/src/main/modules/launcher-import/)): Local migration importer for Alfred, Raycast, uTools, Rubick, and HapiGo

**Module Loading Order**

The order is defined by `tier1CoreModules`, `tier2DeferredModules`, and `tier3LazyModuleSpecs` in [src/main/index.ts](apps/core-app/src/main/index.ts) — read those arrays rather than a list here, which goes stale as modules are added. Currently 20 Tier-1 core, 17 Tier-2 deferred, and 22 Tier-3 lazy modules.

What the arrays alone don't tell you:

- **Three tiers.** Tier-1 core modules load sequentially once Electron is ready so CoreBox, shortcuts, storage, and plugins become interactive immediately. Tier-2 deferred modules (`trayManagerModule`, `catalogModule`, `analyticsModule`, `screenshotSessionModule`, `tdsCaptureModule`, `notificationModule`, `quickOpsModule`, `sentryModule`, `buildVerificationModule`, `updateServiceModule`, `systemUpdateModule`, `assistantModule`, `tuffDashboardModule`, `performanceReportModule`, `downloadCenterModule`, `extensionLoaderModule`, `FileSystemWatcher`) are scheduled via `setImmediate` after CoreBox is live. Tier-3 lazy modules are dynamically imported on demand (MainWindow open or feature trigger), keeping heavy modules out of the cold startup bundle.
- **Optional modules.** Members of `optionalModulesToLoad` (currently `trayManagerModule`, `extensionLoaderModule`, `FileSystemWatcher`) plus all Tier-3 lazy modules log a warning and report into the analytics message store if they fail, letting startup continue. Every other Tier-1/Tier-2 module failing to load aborts startup.
- **Ordering constraints that are load-bearing**, and are marked as such in the array: `permissionModule` must precede `pluginModule`, and `flowBusModule` must follow it; `clipboardModule` must precede `coreBoxModule`; `databaseModule` is first because storage and everything downstream reads through it.

When inserting a module, place it by the dependency you actually have — the array position is the whole contract, and getting it wrong reproduces only at startup.

**Renderer Process (src/renderer/):**
- Vue 3 application with TypeScript
- Component-based architecture in [src/components/](apps/core-app/src/renderer/src/components/)
- View layouts in [src/views/](apps/core-app/src/renderer/src/views/)
- State management via Pinia stores and composables in [src/modules/hooks/](apps/core-app/src/renderer/src/modules/hooks/)

### Module System Architecture

**Module Lifecycle Phases:**
1. **Create**: Module instantiation with directory setup
2. **Init**: Initialization (required) - module directory is now available
3. **Start**: Module activation (optional)
4. **Stop**: Module deactivation (optional)
5. **Destroy**: Cleanup and resource release (required)

**Base Module Interface** ([abstract-base-module.ts](apps/core-app/src/main/modules/abstract-base-module.ts)):
```typescript
abstract class BaseModule<E = TalexEvents> implements TalexTouch.IModule<E> {
  readonly name: ModuleKey        // = symbol; the singleton id ModuleManager registers under
  readonly file?: ModuleFileConfig
  readonly env?: ModuleEnvFlag
  filePath?: string               // set by init() from ctx.file.dirPath

  protected constructor(key: ModuleKey, file?: ModuleFileConfig, env?: ModuleEnvFlag)

  abstract onInit(ctx: ModuleInitContext<E>): MaybePromise<void>
  abstract onDestroy(ctx: ModuleDestroyContext<E>): MaybePromise<void>
  created?(ctx: ModuleCreateContext<E>): MaybePromise<void>
  start?(ctx: ModuleStartContext<E>): MaybePromise<void>
  stop?(ctx: ModuleStopContext<E>): MaybePromise<void>
}
```

`init` and `destroy` are concrete wrappers — override `onInit` / `onDestroy`, never those. The constructor argument is what gives a module its identity, so a subclass that omits it has no key to be registered under:

```typescript
export class MyModule extends BaseModule {
  static key: symbol = Symbol.for('my-module')

  constructor() {
    super(MyModule.key, { create: false })
  }

  onInit(): void {}
  onDestroy(): void {}
}
```

- Modules loaded sequentially after Electron ready event
- Each module gets an isolated storage directory
- Modules maintained as singletons via symbol keys
- Supports module-specific event subscriptions via TouchEventBus

### Plugin System
Plugins are loaded from the user data directory at runtime, not bundled with the application. As of 2026-02, 7 previously built-in CoreBox capabilities have been extracted into independent plugins in `plugins/`:

**Extracted Plugins** (in `plugins/` directory):
- `touch-browser-open` - Browser URL opening / URL system
- `touch-browser-bookmarks` - Manual quick links (pinned / recent URLs; does not read browser bookmarks)
- `touch-quick-actions` - Quick actions
- `touch-window-presets` - Window presets
- `touch-workspace-scripts` - Workspace scripts (split from dev toolbox)
- `touch-system-actions` - System actions
- `touch-intelligence` - AI intelligence actions

**Plugin Three-Layer Architecture**:

| Layer | English Name | Chinese Name | File | Description |
|-------|--------------|--------------|------|-------------|
| Declaration | **Manifest** | **清单文件** | `manifest.json` | Plugin metadata, feature declarations, permission config |
| Script | **Prelude** | **先导脚本** | `index.js` | Lightweight entry, capability registration, callback handling |
| Display | **Surface** | **展面** | `attachUIView` | Heavy UI rendering (WebContents) |

**Loading Flow**: Manifest → Prelude → (on-demand) Surface

**Plugin Architecture:**
- Manifest-driven: Each plugin has `manifest.json` defining features, metadata, and permissions
- Features can be triggered via CoreBox search interface
- Plugins register search results dynamically via `pushItems()` API
- Hot-reloading supported during development via file system watchers
- Isolated storage (100MB limit per plugin)

**Plugin Manifest Example:**
```json
{
  "id": "com.example.plugin",
  "name": "plugin-name",
  "version": "1.0.0",
  "sdkapi": 260713,
  "category": "utilities",
  "features": [
    {
      "id": "feature-id",
      "name": "Feature Name",
      "commands": [
        { "type": "over", "value": ["keyword", "关键词"] }
      ],
      "interaction": {
        "type": "webcontent",
        "path": "/route-path"
      }
    }
  ],
  "dev": {
    "enable": true,
    "address": "http://localhost:3333/",
    "source": "/absolute/plugin/path"
  }
}
```

**Development Mode:** Set `dev.enable: true` to load plugin from local dev server with hot-reloading.

**Clipboard Support:**

Plugins can receive clipboard data (images, files, rich text) automatically when a feature is triggered. The system detects clipboard content and passes it via the `query` parameter.

**Declaring Input Type Support:**

Features can declare which input types they accept via `acceptedInputTypes`:

```json
{
  "id": "image-processor",
  "name": "Image Processor",
  "acceptedInputTypes": ["text", "image"],
  "commands": [{ "type": "over", "value": ["process"] }]
}
```

Supported types (TuffInputType enum): `text`, `image`, `files`, `html`

**Handling Clipboard Data in Plugins:**

```typescript
import { TuffInputType } from '@talex-touch/utils'

onFeatureTriggered(featureId, query, feature) {
  // Backward compatible: handle string query
  if (typeof query === 'string') {
    console.log('Text query:', query)
    return
  }

  // New: query is TuffQuery object with inputs
  const textQuery = query.text
  const inputs = query.inputs || []

  // Find image input from clipboard
  const imageInput = inputs.find(i => i.type === TuffInputType.Image)
  if (imageInput) {
    // imageInput.content is a data URL
    console.log('Processing image:', imageInput.content)
    console.log('Thumbnail:', imageInput.thumbnail)
  }

  // Find files input
  const filesInput = inputs.find(i => i.type === TuffInputType.Files)
  if (filesInput) {
    // filesInput.content is JSON string of file paths
    const files = JSON.parse(filesInput.content)
    console.log('Processing files:', files)
  }

  // Find HTML input (rich text)
  const htmlInput = inputs.find(i => i.type === TuffInputType.Html)
  if (htmlInput) {
    console.log('Plain text:', htmlInput.content)
    console.log('HTML:', htmlInput.rawContent)
  }
}
```

**Smart Routing:**

When clipboard contains non-text data (images/files), the search engine automatically:
- Filters out providers that don't support those input types
- Only shows features that declare support via `acceptedInputTypes`
- Passes complete query object with inputs to the plugin

If `acceptedInputTypes` is not declared, the feature only receives text-only queries (default behavior).

### Channel Communication

The application uses a custom channel system abstracting Electron IPC:

**Channel Types:**
- `ChannelType.MAIN`: Main process ↔ renderer communication
- `ChannelType.PLUGIN`: Plugin-specific isolated communication

**Key APIs** — two classes, not one surface. Every main-process call carries a `ChannelType`; no renderer call does.

Main process ([core/channel-core.ts](apps/core-app/src/main/core/channel-core.ts)):
```typescript
regChannel(type: ChannelType, eventName: string, callback: ChannelCallback): () => void

send(type: ChannelType, eventName: string, arg: unknown): Promise<unknown>
sendTo(win: Electron.BrowserWindow, type: ChannelType, eventName: string, arg: unknown): Promise<unknown>
sendPlugin(pluginName: string, eventName: string, arg?: unknown): Promise<unknown>

// Key management (per-activation capability tokens for plugin isolation)
requestKey(name: string, activation?: Pick<PluginActivationIdentity, 'pluginInstanceId' | 'activationGeneration'>): string
revokeKey(key: string): boolean
```

Renderer ([modules/channel/channel-core.ts](apps/core-app/src/renderer/src/modules/channel/channel-core.ts)) — the whole surface is three methods; there is no `sendTo`, `sendPlugin`, `requestKey` or `revokeKey`:
```typescript
regChannel<TRequest = unknown>(eventName: string, callback: (data: TRequest) => Promise<unknown> | unknown): () => void
unRegChannel<TRequest = unknown>(eventName: string, callback: (data: TRequest) => Promise<unknown> | unknown): boolean

send<TRequest = unknown, TResponse = unknown>(eventName: string, arg?: TRequest, options?: { timeout?: number; fireAndForget?: boolean }): Promise<TResponse>
```

The two `regChannel` signatures are the trap: passing a `ChannelType` to the renderer's registers a handler under that value as the event name, which type-checks and then never fires.

**Implementation Notes:**
- Uses IPC listeners on `@main-process-message` and `@plugin-process-message`
- Supports both sync and async request-response patterns
- Plugin channels are addressed by a per-activation random capability token, not by plugin name

### Window Management
- **Main Window**: Primary application interface with Vibrancy (macOS) or Mica (Windows) effects
- **CoreBox Windows**: Popup search/launcher windows positioned based on cursor screen for multi-monitor support
- **Plugin Windows**: Created dynamically by plugins with injection of plugin APIs
- **TouchWindow**: Wrapper providing platform-specific enhancements and two-phase setup (creation vs rendering)

### Event System

**TouchEventBus** provides application-wide event dispatching:

```typescript
// String enum — 36 members total (apps/core-app/src/main/core/eventbus/touch-event.ts)
enum TalexEvents {
  BEFORE_APP_START = 'before-app-start',
  APP_START = 'app-start',
  APP_READY = 'app-ready',
  ALL_MODULES_LOADED = 'all-modules-loaded',
  BEFORE_MODULES_UNLOAD = 'before-modules-unload',
  // …plugin, search-engine/*, and permission/* lifecycle events…
  PERMISSION_GRANTED = 'permission/granted',
  PERMISSION_REVOKED = 'permission/revoked',
}
```

Modules subscribe to events: `touchEventBus.on(TalexEvents.ALL_MODULES_LOADED, () => { ... })`

### Storage Architecture

**StorageModule** provides persistent configuration:

**Application Config:**
- JSON file persistence under `<root>/config/`
- CRUDL operations via IPC channels

**Plugin Config:**
- Isolated per-plugin storage under `<root>/config/plugins/`
- 100MB size limit per plugin
- Safe filename sanitization (prevents path traversal)
- Update broadcast system for reactive UI updates across windows

**Channel Integration:**
- Main process: `storage:sqlite:query`, `storage:plugin:file`, `storage:plugin:secret`
- Plugin process: `plugin:storage:get-file`, `plugin:storage:set-file`, `plugin:storage:get-secret`, `plugin:storage:set-secret`

### Shared Utilities Package

**`@talex-touch/utils`** (npm package v3.1.0) provides shared types and utilities:

```
packages/utils/
├── account/           # AccountSDK (user info, subscription, quota)
├── base/              # Base types and enums
├── channel/           # IPC channel interfaces
├── common/            # Shared utilities (logger, etc.)
├── core-box/          # CoreBox SDK (result builder, search format)
├── eventbus/          # Event system interfaces
├── permission/        # Permission system types and registry
├── plugin/            # Plugin SDK & interfaces
│   ├── log/           # Plugin logging
│   ├── providers/     # Plugin discovery providers
│   └── sdk/           # Plugin runtime SDK
├── renderer/          # Renderer process composables
│   ├── hooks/         # Vue composables (SDK hooks)
│   └── storage/       # Storage client
├── transport/         # TuffTransport (typed domain SDKs, events)
└── types/             # TypeScript definitions
```

This package is shared between the main app, plugins, and published to npm for external plugin developers.

### AccountSDK

Provides user account information, subscription status, and quota management for plugins and Prelude scripts.

**Subscription Plans**, lowest tier first: `FREE`, `PLUS`, `PRO`, `TEAM`, `ENTERPRISE`

**Core API**:
```typescript
import { accountSDK, SubscriptionPlan } from '@talex-touch/utils'

// User info
await accountSDK.getProfile()        // Get user profile
await accountSDK.isLoggedIn()        // Check login status
await accountSDK.getDisplayName()    // Get display name

// Subscription checks
await accountSDK.getPlan()           // Current plan
await accountSDK.isPaidUser()        // Is paid user
await accountSDK.isProOrAbove()      // Pro or higher
await accountSDK.isPlusOrAbove()     // Plus or higher
await accountSDK.isTeamOrAbove()     // Team or higher

// Quota checks
await accountSDK.checkAiRequestQuota() // AI request quota
await accountSDK.checkAiTokenQuota()   // AI token quota
await accountSDK.getUsagePercentage('aiRequests') // Usage percentage

// Feature access
await accountSDK.hasApiAccess()           // API access
await accountSDK.hasCustomModelAccess()   // Custom model access
await accountSDK.hasPrioritySupport()     // Priority support
```

**Data Types**:
- `UserProfile` - User profile with email, avatar, social connections
- `Subscription` - Current plan, status, quota, usage
- `PlanQuota` - AI requests/tokens limits, storage, plugins count
- `UsageStats` - Current usage statistics
- `Team` - Team/organization info with role

## Development Notes

- Node.js version: 26.0.0+ (enforced by the `engines` field and Volta; the `preinstall` hook only enforces pnpm as the package manager, not the Node version)
- Uses Electron ^43.8.13 (upgrading from `^41.10.6` to eliminate the `prod-audit` allowlist exemption; macOS Apple Silicon `arm64`-only, Intel `darwin/x64` retired 2026-12-03) with Vue 3.5.42+
- Development uses hot-reloading with process cleanup via DevProcessManager
- Plugin development supports live reloading when Manifest (`manifest.json`) or Prelude (`index.js`) files change
- CoreBox positioning is screen-aware and adapts to multi-monitor setups
- Database uses Drizzle ORM with LibSQL for type-safe queries
- Logging via log4js with structured namespaces, timestamps, and colored output

## Important Architectural Concepts

### Concepts Not Obvious from File Names

1. **Module Directory Pattern**: Each module requests an isolated directory for persistent storage without knowing the root path

2. **Capability Tokens for Plugin Isolation**: Plugin channels are addressed by a 16-byte random token minted per activation, not by plugin name. Nothing is encrypted — the token is a bearer capability, and its security comes from being unguessable, from rotating when a plugin re-activates, and from being revoked on disable, crash and failed activation.

3. **Broadcast Storage Updates**: Storage module broadcasts updates to all windows to keep UI in sync across multiple renderer instances

4. **Safe Plugin Configuration Naming**: Plugin config files use sanitized names to prevent path traversal attacks

5. **Screen-Aware Window Positioning**: CoreBox remembers which screen it was opened on and repositions accordingly

6. **Two-Phase Window Setup**: TouchWindow wrapper separates creation from rendering (autoShow option)

7. **Graceful Development Shutdown**: DevProcessManager prevents app quit events in development, allowing custom cleanup

8. **Structured Logging with Namespaces**: Logger provides colored namespaces, timestamps, and metadata for better debugging

## Key File Locations

- Main entry: [apps/core-app/src/main/index.ts](apps/core-app/src/main/index.ts)
- Core app logic: [apps/core-app/src/main/core/touch-app.ts](apps/core-app/src/main/core/touch-app.ts)
- Module manager: [apps/core-app/src/main/core/module-manager.ts](apps/core-app/src/main/core/module-manager.ts)
- Plugin system: [apps/core-app/src/main/modules/plugin/index.ts](apps/core-app/src/main/modules/plugin/index.ts)
- CoreBox launcher: [apps/core-app/src/main/modules/box-tool/core-box/index.ts](apps/core-app/src/main/modules/box-tool/core-box/index.ts)
- Channel system: [apps/core-app/src/main/core/channel-core.ts](apps/core-app/src/main/core/channel-core.ts)
- Storage module: [apps/core-app/src/main/modules/storage/index.ts](apps/core-app/src/main/modules/storage/index.ts)
- Permission module: [apps/core-app/src/main/modules/permission/](apps/core-app/src/main/modules/permission/)
- Transport SDKs: [packages/utils/transport/](packages/utils/transport/)
- Extracted plugins: [plugins/](plugins/)
- Renderer entry: [apps/core-app/src/renderer/src/main.ts](apps/core-app/src/renderer/src/main.ts)
- Shared utilities: [packages/utils/](packages/utils/)
