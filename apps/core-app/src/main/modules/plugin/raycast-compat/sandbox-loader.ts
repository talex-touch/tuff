import type { Plugin as EsbuildPlugin } from 'esbuild'
import type {
  RaycastActionExecutionResult,
  RaycastCapabilityPolicy,
  RaycastClipboardHost,
  RaycastCommandMode,
  RaycastExtensionManifest,
  RaycastManifestCommand,
  RaycastNode,
  RaycastNotificationHost,
  RaycastOpenHost,
  RaycastRenderResult,
  RaycastStorageHost
} from './types'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { createDeclarativeUiHelpers, redactFormValuesForLog } from '@talex-touch/utils/core-box'
import { build } from 'esbuild'
import {
  createRaycastApiBridge,
  type RaycastApiBridgeContext,
  type RaycastNavigationController
} from './api-bridge'
import { loadRaycastExtensionManifestFromDir } from './manifest'
import { renderRaycastNodeToTuffView } from './renderer'
import { RaycastSecurityError } from './types'
import { RaycastVmMembrane } from './vm-membrane'

export const RAYCAST_COMMAND_MAX_SOURCE_BYTES = 1024 * 1024 // 1 MiB
export const RAYCAST_COMMAND_MAX_BUNDLE_BYTES = 2 * 1024 * 1024 // 2 MiB
export const RAYCAST_SANDBOX_TIMEOUT_MS = 2_000

const ALLOWED_VIRTUAL_MODULES = new Set([
  '@raycast/api',
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime'
])

const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => (mod.startsWith('node:') ? mod : `node:${mod}`))
])

const COMMAND_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.cjs', '.mjs'] as const

export interface RaycastSourceSecurityViolation {
  readonly code: string
  readonly message: string
}

const STATIC_SECURITY_RULES: ReadonlyArray<{
  readonly code: string
  readonly pattern: RegExp
  readonly message: string
}> = [
  {
    code: 'forbidden-eval',
    pattern: /\beval\s*\(/,
    message: 'Direct eval() is prohibited in Tuff Raycast sandbox'
  },
  {
    code: 'forbidden-function-constructor',
    pattern: /\bnew\s+Function\s*\(/,
    message: 'Dynamic Function() code generation is prohibited in Tuff Raycast sandbox'
  },
  {
    code: 'forbidden-electron-access',
    pattern: /['"`](?:node:)?electron(?:\/[^'"`]*)?['"`]/,
    message: 'Direct Electron host access is prohibited in Tuff Raycast sandbox'
  },
  {
    code: 'forbidden-credential-access',
    pattern: /\b(?:keytar|safeStorage|find-generic-password|find-internet-password)\b/,
    message: 'Host keychain / credential access is prohibited in Tuff Raycast sandbox'
  },
  {
    code: 'forbidden-child-process',
    pattern: /['"`](?:node:)?child_process['"`]/,
    message: 'Unsandboxed child_process execution is prohibited in Tuff Raycast sandbox'
  },
  {
    code: 'forbidden-vm-escape',
    pattern: /['"`](?:node:)?(?:vm|inspector|worker_threads|v8|cluster|module)['"`]/,
    message: 'Host VM / inspector / worker module escapes are prohibited'
  },
  {
    code: 'forbidden-native-addon',
    pattern: /require\s*\(\s*['"`][^'"`]+\.node['"`]\s*\)/,
    message: 'Loading native .node addons is prohibited in Tuff Raycast sandbox'
  },
  {
    code: 'forbidden-process-env',
    pattern: /\bprocess\.env\b/,
    message: 'Reading host process.env is prohibited; use getPreferenceValues() instead'
  },
  {
    code: 'forbidden-constructor-escape',
    pattern: /\.constructor\s*\.\s*constructor\b|\[\s*['"`]constructor['"`]\s*\]/,
    message: 'Prototype constructor chain escapes are prohibited in Tuff Raycast sandbox'
  }
]

/**
 * Performs static security scanning on a Raycast command source file before bundling/loading.
 */
export function scanRaycastCommandSource(source: string): RaycastSourceSecurityViolation[] {
  const violations: RaycastSourceSecurityViolation[] = []
  for (const rule of STATIC_SECURITY_RULES) {
    if (rule.pattern.test(source)) {
      violations.push({ code: rule.code, message: rule.message })
    }
  }
  return violations
}

function isWithinCanonicalRoot(canonicalRoot: string, candidateReal: string): boolean {
  const rootCmp =
    process.platform === 'darwin' || process.platform === 'win32'
      ? canonicalRoot.toLowerCase()
      : canonicalRoot
  const candCmp =
    process.platform === 'darwin' || process.platform === 'win32'
      ? candidateReal.toLowerCase()
      : candidateReal
  const rel = path.relative(rootCmp, candCmp)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function createRaycastBundleConfinementPlugin(canonicalRoot: string): EsbuildPlugin {
  return {
    name: 'tuff-raycast-compat-confinement',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData?.confinedCheck) return null

        if (ALLOWED_VIRTUAL_MODULES.has(args.path)) {
          return { path: args.path, external: true }
        }

        if (
          args.path === 'electron' ||
          args.path.startsWith('electron/') ||
          NODE_BUILTINS.has(args.path) ||
          args.path.toLowerCase().endsWith('.node')
        ) {
          return {
            errors: [
              {
                text: `RAYCAST_SANDBOX_DENIED_MODULE:${args.path}`
              }
            ]
          }
        }

        // Only relative imports inside the extension directory are permitted in the compat bundle
        if (
          !args.path.startsWith('./') &&
          !args.path.startsWith('../') &&
          args.kind !== 'entry-point'
        ) {
          return {
            errors: [
              {
                text: `RAYCAST_SANDBOX_DENIED_MODULE:${args.path}`
              }
            ]
          }
        }

        const resolved = await pluginBuild.resolve(args.path, {
          kind: args.kind,
          resolveDir: args.resolveDir,
          importer: args.importer,
          pluginData: { confinedCheck: true }
        })
        if (resolved.errors.length > 0) return { errors: resolved.errors }
        if (!resolved.path) return null

        let realTarget: string
        try {
          const stat = await fs.lstat(resolved.path)
          if (stat.isSymbolicLink()) {
            return {
              errors: [{ text: `RAYCAST_SANDBOX_SYMLINK_REJECTED:${args.path}` }]
            }
          }
          realTarget = await fs.realpath(resolved.path)
        } catch {
          return {
            errors: [{ text: `RAYCAST_SANDBOX_UNRESOLVABLE:${args.path}` }]
          }
        }

        if (!isWithinCanonicalRoot(canonicalRoot, realTarget)) {
          return {
            errors: [{ text: `RAYCAST_SANDBOX_ROOT_ESCAPE:${args.path}` }]
          }
        }

        return { path: realTarget, namespace: resolved.namespace }
      })
    }
  }
}

async function resolveCommandEntryPath(
  canonicalRoot: string,
  commandName: string
): Promise<string | null> {
  const candidates: string[] = []
  for (const dir of ['src', 'dist', '.']) {
    for (const ext of COMMAND_EXTENSIONS) {
      candidates.push(
        dir === '.'
          ? path.join(canonicalRoot, `${commandName}${ext}`)
          : path.join(canonicalRoot, dir, `${commandName}${ext}`)
      )
    }
  }

  for (const candidate of candidates) {
    let lstat: Awaited<ReturnType<typeof fs.lstat>>
    try {
      lstat = await fs.lstat(candidate)
    } catch {
      continue
    }
    if (lstat.isSymbolicLink()) {
      throw new RaycastSecurityError(
        'RAYCAST_SANDBOX_SYMLINK_REJECTED',
        `Command entrypoint "${commandName}" cannot be a symbolic link`
      )
    }
    if (!lstat.isFile()) continue
    if (lstat.size > RAYCAST_COMMAND_MAX_SOURCE_BYTES) {
      throw new RaycastSecurityError(
        'RAYCAST_COMMAND_TOO_LARGE',
        `Command entrypoint "${commandName}" exceeds ${RAYCAST_COMMAND_MAX_SOURCE_BYTES} byte limit`
      )
    }
    const real = await fs.realpath(candidate)
    if (!isWithinCanonicalRoot(canonicalRoot, real)) {
      throw new RaycastSecurityError(
        'RAYCAST_SANDBOX_ROOT_ESCAPE',
        `Command entrypoint "${commandName}" resolves outside extension root`
      )
    }
    return real
  }

  return null
}

export interface CompiledRaycastCommand {
  readonly manifest: RaycastExtensionManifest
  readonly command: RaycastManifestCommand
  readonly canonicalRoot: string
  readonly entryPath: string
  readonly bundledCjs: string
}

/**
 * Validates a local Raycast extension directory, locates and statically audits the requested
 * command entrypoint, and bundles it into a confined CommonJS artifact with JSX transformed to
 * `__raycastCreateElement`. Never executes code during loading.
 */
export async function loadAndCompileRaycastCommand(
  extensionDir: string,
  commandName: string
): Promise<CompiledRaycastCommand> {
  const manifestResult = await loadRaycastExtensionManifestFromDir(extensionDir)
  if (!manifestResult.valid || !manifestResult.manifest || !manifestResult.canonicalRoot) {
    const firstIssue = manifestResult.issues[0]
    throw new RaycastSecurityError(
      firstIssue?.code ?? 'INVALID_RAYCAST_MANIFEST',
      firstIssue?.message ?? 'Invalid Raycast extension manifest'
    )
  }

  const command = manifestResult.manifest.commands.find((cmd) => cmd.name === commandName)
  if (!command) {
    throw new RaycastSecurityError(
      'RAYCAST_COMMAND_NOT_FOUND',
      `Command "${commandName}" not found in Raycast extension "${manifestResult.manifest.name}"`
    )
  }

  const entryPath = await resolveCommandEntryPath(manifestResult.canonicalRoot, commandName)
  if (!entryPath) {
    throw new RaycastSecurityError(
      'RAYCAST_COMMAND_ENTRY_MISSING',
      `Entrypoint file for command "${commandName}" not found under src/ or dist/`
    )
  }

  const openFlags =
    fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  let rawSource: string
  try {
    handle = await fs.open(entryPath, openFlags)
    const fdStat = await handle.stat()
    if (!fdStat.isFile() || fdStat.size > RAYCAST_COMMAND_MAX_SOURCE_BYTES) {
      throw new RaycastSecurityError(
        'RAYCAST_COMMAND_TOO_LARGE',
        `Command "${commandName}" is not a regular file or exceeds ${RAYCAST_COMMAND_MAX_SOURCE_BYTES} byte limit`
      )
    }
    const buf = await handle.readFile()
    if (buf.byteLength > RAYCAST_COMMAND_MAX_SOURCE_BYTES) {
      throw new RaycastSecurityError(
        'RAYCAST_COMMAND_TOO_LARGE',
        `Command "${commandName}" exceeds maximum size limit`
      )
    }
    rawSource = buf.toString('utf8')
  } finally {
    await handle?.close().catch(() => undefined)
  }

  const violations = scanRaycastCommandSource(rawSource)
  if (violations.length > 0) {
    throw new RaycastSecurityError(
      violations[0]!.code,
      `Blocked unsafe Raycast command "${commandName}": ${violations.map((v) => v.message).join('; ')}`
    )
  }

  let buildOutput: string | undefined
  try {
    const result = await build({
      entryPoints: [entryPath],
      bundle: true,
      write: false,
      platform: 'neutral',
      mainFields: ['module', 'main'],
      format: 'cjs',
      target: 'es2022',
      jsx: 'transform',
      jsxFactory: '__raycastCreateElement',
      jsxFragment: '__raycastFragment',
      absWorkingDir: manifestResult.canonicalRoot,
      logLevel: 'silent',
      plugins: [createRaycastBundleConfinementPlugin(manifestResult.canonicalRoot)]
    })
    buildOutput = result.outputFiles?.[0]?.text
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new RaycastSecurityError('RAYCAST_COMMAND_BUNDLE_FAILED', msg)
  }

  if (!buildOutput) {
    throw new RaycastSecurityError(
      'RAYCAST_COMMAND_BUNDLE_FAILED',
      `Bundling command "${commandName}" produced empty output`
    )
  }

  if (Buffer.byteLength(buildOutput, 'utf8') > RAYCAST_COMMAND_MAX_BUNDLE_BYTES) {
    throw new RaycastSecurityError(
      'RAYCAST_COMMAND_BUNDLE_TOO_LARGE',
      `Bundled command "${commandName}" exceeds ${RAYCAST_COMMAND_MAX_BUNDLE_BYTES} byte limit`
    )
  }

  // Re-scan bundled output so imported helper files inside the folder cannot sneak forbidden APIs
  const postViolations = scanRaycastCommandSource(buildOutput)
  if (postViolations.length > 0) {
    throw new RaycastSecurityError(
      postViolations[0]!.code,
      `Blocked unsafe code in bundled command "${commandName}": ${postViolations.map((v) => v.message).join('; ')}`
    )
  }

  return {
    manifest: manifestResult.manifest,
    command,
    canonicalRoot: manifestResult.canonicalRoot,
    entryPath,
    bundledCjs: buildOutput
  }
}

export interface RaycastSessionOptions {
  readonly policy: RaycastCapabilityPolicy
  readonly preferences?: Readonly<Record<string, string | number | boolean>>
  readonly commandArguments?: Readonly<Record<string, string>>
  readonly appearance?: 'light' | 'dark'
  readonly clipboard?: RaycastClipboardHost
  readonly storage?: RaycastStorageHost
  readonly notifications?: RaycastNotificationHost
  readonly openHost?: RaycastOpenHost
  readonly timeoutMs?: number
}

export interface RaycastNoViewRunResult {
  readonly ok: boolean
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly toasts: ReturnType<RaycastApiBridgeContext['getToasts']>
  readonly huds: ReturnType<RaycastApiBridgeContext['getHuds']>
}

function collectMissingRequiredPreferences(
  manifest: RaycastExtensionManifest,
  command: RaycastManifestCommand,
  provided: Readonly<Record<string, string | number | boolean>> | undefined
): string[] {
  const requiredDefs = [...(manifest.preferences ?? []), ...(command.preferences ?? [])].filter(
    (pref) => pref.required
  )

  const missing: string[] = []
  for (const pref of requiredDefs) {
    const val = provided?.[pref.name] ?? pref.default
    if (val === undefined || val === null || val === '') {
      missing.push(pref.title || pref.name)
    }
  }
  return missing
}

function buildEffectivePreferences(
  manifest: RaycastExtensionManifest,
  command: RaycastManifestCommand,
  provided: Readonly<Record<string, string | number | boolean>> | undefined
): Record<string, string | number | boolean> {
  const merged: Record<string, string | number | boolean> = {}
  for (const pref of [...(manifest.preferences ?? []), ...(command.preferences ?? [])]) {
    if (pref.type !== 'password' && pref.default !== undefined) {
      merged[pref.name] = pref.default
    }
  }
  if (provided) {
    for (const [k, v] of Object.entries(provided)) {
      if (k !== '__proto__' && k !== 'prototype' && k !== 'constructor') {
        merged[k] = v
      }
    }
  }
  return merged
}

/**
 * Sandboxed execution session for a compiled Raycast extension command.
 * Runs exclusively through `RaycastVmMembrane`:
 * - Zero host-realm objects, functions, Promises, or Errors cross into the VM realm.
 * - `codeGeneration: { strings: false, wasm: false }` + `microtaskMode: 'afterEvaluate'`.
 * - Bounded V8 `{ timeout }` enforced on module load, `Command()` render, `runNoView()`,
 *   `onAction()`, `onSubmit()`, `onSearchTextChange()`, and post-`await` continuations.
 */
export class RaycastCommandSession {
  private readonly compiled: CompiledRaycastCommand
  private readonly options: RaycastSessionOptions
  private readonly bridge: RaycastApiBridgeContext
  private readonly navigation: RaycastNavigationController
  private readonly logs: string[] = []
  private membrane: RaycastVmMembrane | null = null
  private lastRender: RaycastRenderResult | null = null
  private disposed = false

  constructor(compiled: CompiledRaycastCommand, options: RaycastSessionOptions) {
    this.compiled = compiled
    this.options = options

    this.navigation = {
      push: (target: RaycastNode) => {
        if (
          target &&
          typeof target === 'object' &&
          '__tuffPushId' in target &&
          typeof (target as { __tuffPushId?: unknown }).__tuffPushId === 'string'
        ) {
          this.ensureMembrane().pushTargetById((target as { __tuffPushId: string }).__tuffPushId)
        } else {
          throw new RaycastSecurityError(
            'RAYCAST_PUSH_TARGET_INVALID',
            'Invalid Action.Push target reference'
          )
        }
      },
      pop: () => {
        this.ensureMembrane().popNavigation()
      }
    }

    const effectivePreferences = buildEffectivePreferences(
      compiled.manifest,
      compiled.command,
      options.preferences
    )

    this.bridge = createRaycastApiBridge({
      environment: {
        extensionName: compiled.manifest.name,
        commandName: compiled.command.name,
        commandMode: compiled.command.mode as RaycastCommandMode,
        assetsPath: path.join(compiled.canonicalRoot, 'assets'),
        supportPath: `tuff-sandbox://raycast/${compiled.manifest.name}`,
        isDevelopment: false,
        appearance: options.appearance ?? 'dark',
        launchType: 'userInitiated',
        raycastVersion: '1.80.0-tuff-compat',
        tuffVersion: '2.4.15'
      },
      policy: options.policy,
      preferences: effectivePreferences,
      clipboard: options.clipboard,
      storage: options.storage,
      notifications: options.notifications,
      openHost: options.openHost,
      navigation: this.navigation
    })
  }

  private ensureMembrane(): RaycastVmMembrane {
    if (this.membrane) return this.membrane
    const timeoutMs = Math.min(
      Math.max(100, this.options.timeoutMs ?? RAYCAST_SANDBOX_TIMEOUT_MS),
      10_000
    )
    this.membrane = new RaycastVmMembrane({
      contextName: `tuff-raycast:${this.compiled.manifest.name}/${this.compiled.command.name}`,
      bundledCjs: this.compiled.bundledCjs,
      filename: `${this.compiled.manifest.name}/${this.compiled.command.name}.cjs`,
      timeoutMs,
      bridge: this.bridge,
      preferencesAllowed: this.options.policy.granted.has('preferences.read'),
      onLog: (entry) => {
        if (this.logs.length < 100) this.logs.push(entry)
      }
    })
    return this.membrane
  }

  /**
   * Renders a `view` Raycast command into a sanitized `TuffDeclarativeView` payload.
   * Fails closed into a Tuff `setup` empty state if required preferences are missing.
   */
  render(): RaycastRenderResult {
    this.assertNotDisposed()

    const missingPrefs = collectMissingRequiredPreferences(
      this.compiled.manifest,
      this.compiled.command,
      this.options.preferences
    )
    if (missingPrefs.length > 0) {
      const ui = createDeclarativeUiHelpers({
        sourceId: `raycast:${this.compiled.manifest.name}`,
        pluginName: `raycast:${this.compiled.manifest.name}`,
        featureId: this.compiled.command.name
      })
      const setupView = ui.list([], {
        emptyState: {
          kind: 'setup',
          title: `Configure ${this.compiled.manifest.title}`,
          description: `Missing required preference(s): ${missingPrefs.join(', ')}`,
          openPreferences: true
        }
      })
      const result: RaycastRenderResult = {
        view: setupView,
        rootKind: 'empty',
        navigationTitle: this.compiled.command.title,
        isLoading: false,
        actions: [],
        actionsById: new Map(),
        diagnostics: [
          {
            severity: 'warning',
            code: 'missing-required-preferences',
            message: `Missing required preferences: ${missingPrefs.join(', ')}`
          }
        ]
      }
      this.lastRender = result
      return result
    }

    const renderedNode = this.ensureMembrane().renderTree(this.options.commandArguments ?? {})
    const result = renderRaycastNodeToTuffView(renderedNode, {
      extensionName: this.compiled.manifest.name,
      commandName: this.compiled.command.name,
      appearance: this.options.appearance ?? 'dark',
      bridge: this.bridge,
      navigation: this.navigation
    })
    this.lastRender = result
    return result
  }

  /**
   * Executes a `no-view` Raycast command inside the locked-down VM membrane under bounded timeout.
   */
  async runNoView(): Promise<RaycastNoViewRunResult> {
    this.assertNotDisposed()
    const missingPrefs = collectMissingRequiredPreferences(
      this.compiled.manifest,
      this.compiled.command,
      this.options.preferences
    )
    if (missingPrefs.length > 0) {
      return {
        ok: false,
        errorCode: 'MISSING_REQUIRED_PREFERENCES',
        errorMessage: `Missing required preference(s): ${missingPrefs.join(', ')}`,
        toasts: this.bridge.getToasts(),
        huds: this.bridge.getHuds()
      }
    }

    const outcome = await this.ensureMembrane().runNoView(this.options.commandArguments ?? {})
    return outcome.ok
      ? {
          ok: true,
          toasts: this.bridge.getToasts(),
          huds: this.bridge.getHuds()
        }
      : {
          ok: false,
          errorCode: outcome.code ?? 'RAYCAST_NO_VIEW_FAILED',
          errorMessage: outcome.message ?? 'Command execution failed',
          toasts: this.bridge.getToasts(),
          huds: this.bridge.getHuds()
        }
  }

  /**
   * Updates search text on the active `List`/`Grid` component under bounded timeout and re-renders.
   */
  setSearchText(text: string): RaycastRenderResult {
    this.assertNotDisposed()
    const current = this.lastRender ?? this.render()
    if (current.onSearchTextChange) {
      current.onSearchTextChange(String(text ?? ''))
    }
    return this.render()
  }

  /**
   * Executes a registered declarative action by id, enforcing capability boundaries
   * and bounded VM execution timeout.
   */
  async executeAction(
    actionId: string,
    formValues?: Record<string, unknown>
  ): Promise<RaycastActionExecutionResult> {
    this.assertNotDisposed()
    const current = this.lastRender ?? this.render()
    const reg = current.actionsById.get(actionId)
    if (!reg) {
      return {
        ok: false,
        actionId,
        kind: 'custom',
        errorCode: 'RAYCAST_ACTION_NOT_FOUND',
        errorMessage: `Action "${actionId}" does not exist in current rendered view`
      }
    }

    const depthBefore = this.getNavigationDepth()
    const result = await reg.execute({ formValues })
    const dirty = this.membrane?.consumeCallbackDirty() ?? false
    if (
      result.ok &&
      (result.navigated || result.popped || this.getNavigationDepth() !== depthBefore || dirty)
    ) {
      const next = this.render()
      return { ...result, view: next.view }
    }
    return result
  }

  /**
   * Submits values for a rendered `Form` view, redacting secret fields for audit logging
   * before invoking the command's `Action.SubmitForm` handler inside the VM membrane.
   */
  async submitForm(values: Record<string, unknown>): Promise<RaycastActionExecutionResult> {
    this.assertNotDisposed()
    const current = this.lastRender ?? this.render()
    if (current.rootKind !== 'form' || !current.view || current.view.kind !== 'form') {
      return {
        ok: false,
        actionId: '',
        kind: 'submit-form',
        errorCode: 'NOT_A_FORM_VIEW',
        errorMessage: 'Active Raycast view is not a Form'
      }
    }
    if (!current.formSubmitActionId) {
      return {
        ok: false,
        actionId: '',
        kind: 'submit-form',
        errorCode: 'NO_SUBMIT_ACTION',
        errorMessage: 'Form has no Action.SubmitForm handler'
      }
    }

    const redactedForAudit = redactFormValuesForLog(current.view, values)
    this.logs.push(`[form-submit] ${JSON.stringify(redactedForAudit)}`)
    return await this.executeAction(current.formSubmitActionId, values)
  }

  popNavigation(): RaycastRenderResult {
    this.assertNotDisposed()
    this.ensureMembrane().popNavigation()
    return this.render()
  }

  getNavigationDepth(): number {
    return this.membrane ? this.membrane.getNavigationDepth() : 0
  }

  getToasts(): ReturnType<RaycastApiBridgeContext['getToasts']> {
    return this.bridge.getToasts()
  }

  getHuds(): ReturnType<RaycastApiBridgeContext['getHuds']> {
    return this.bridge.getHuds()
  }

  getLogs(): readonly string[] {
    return [...this.logs]
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.membrane?.dispose()
    this.membrane = null
    this.lastRender = null
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new RaycastSecurityError(
        'RAYCAST_SESSION_DISPOSED',
        'Raycast session has been disposed'
      )
    }
  }
}

/**
 * Convenience loader that validates, compiles, and creates a ready-to-render `RaycastCommandSession`
 * for a command inside a local Raycast extension directory.
 */
export async function createRaycastCommandSessionFromDir(
  extensionDir: string,
  commandName: string,
  options: RaycastSessionOptions
): Promise<RaycastCommandSession> {
  const compiled = await loadAndCompileRaycastCommand(extensionDir, commandName)
  return new RaycastCommandSession(compiled, options)
}
