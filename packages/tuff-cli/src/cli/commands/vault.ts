import type { LocalCapabilityEnvironmentOptions } from '../local-capabilities'
import { Buffer } from 'node:buffer'
import { constants } from 'node:fs'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { getLocalCapabilityEnvironment } from '../local-capabilities'

/**
 * Thin `tuff vault` CLI client.
 *
 * Strictly zero-plaintext and zero local-store access:
 * - Never reads `secure-store.json` or `local-secret.v1.key`.
 * - Sends authenticated requests exclusively over loopback (`127.0.0.1`) to
 *   CoreApp's `SecretVaultModule` bridge.
 */

export const VAULT_SKILL_ID = 'tuff-secret-vault'
export const VAULT_SKILL_MARKER = '<!-- managed-by: tuff-vault-sync-skill -->'

export interface VaultBridgeConfig {
  url: string
  token: string
}

export interface VaultCommandIo {
  stdout: (line: string) => void
  stderr: (line: string) => void
}

export interface VaultCommandOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  homeDir?: string
  bridge?: VaultBridgeConfig
  io?: VaultCommandIo
  signal?: AbortSignal
  capabilityOptions?: LocalCapabilityEnvironmentOptions
}

export interface VaultCommandResult {
  exitCode: number
}

interface BridgeApiResponse<T> {
  ok: boolean
  data?: T
  errorCode?: string
  message?: string
}

interface VaultListData {
  killSwitchActive: boolean
  locked: boolean
  entries: Array<{
    keyName: string
    label: string
    sensitivity: 'standard' | 'locked'
    approvalPolicy: 'always_ask' | 'touch_id' | 'lease'
    lastUsedAt: number | null
  }>
}

interface VaultEnsureData {
  results: Array<{
    keyName: string
    state: 'ready' | 'ephemeral_ready' | 'denied' | 'timeout' | 'unavailable'
    expiresAt?: number
  }>
}

interface VaultRunData {
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  redactedCount: number
  truncated: boolean
  timedOut?: boolean
}

interface VaultWriteEnvData {
  filePath: string
  writtenKeys: string[]
  skippedKeys: string[]
}

interface VaultAskpassData {
  approved: boolean
  secret: string
  authMethod: string
  keyName: string
}

export interface VaultSkillSyncTarget {
  tool: string
  skillsRoot: string
  manifestPath: string
  action: 'create' | 'update' | 'skip'
  reason?: 'already-exists'
}

export interface VaultSkillSyncResult {
  dryRun: boolean
  targets: VaultSkillSyncTarget[]
  written: VaultSkillSyncTarget[]
  skipped: VaultSkillSyncTarget[]
}

const defaultIo: VaultCommandIo = {
  stdout: (text) => {
    process.stdout.write(text)
  },
  stderr: (text) => {
    process.stderr.write(text)
  },
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export function assertLoopbackBridgeUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    throw new Error(`Invalid Tuff Secret Vault bridge URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error('Tuff Secret Vault bridge URL must use http://127.0.0.1 (loopback only)')
  }
  return parsed
}

export function resolveVaultBridgeDescriptorPath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir = homedir(),
): string {
  const explicit = env.TUFF_VAULT_BRIDGE_FILE?.trim()
  if (explicit) {
    return path.resolve(explicit)
  }
  const configDir = env.TUFF_CONFIG_DIR?.trim() || path.join(homeDir, '.tuff')
  return path.join(configDir, 'run', 'vault-bridge.json')
}

export async function resolveVaultBridgeConfig(
  options: Pick<VaultCommandOptions, 'bridge' | 'env' | 'homeDir'> = {},
): Promise<VaultBridgeConfig> {
  if (options.bridge) {
    assertLoopbackBridgeUrl(options.bridge.url)
    return options.bridge
  }

  const env = options.env ?? process.env
  const envUrl = env.TUFF_VAULT_URL?.trim()
  const envToken = env.TUFF_VAULT_TOKEN?.trim()
  if (envUrl && envToken) {
    assertLoopbackBridgeUrl(envUrl)
    return { url: envUrl, token: envToken }
  }

  const descriptorPath = resolveVaultBridgeDescriptorPath(env, options.homeDir ?? homedir())
  let raw: string
  try {
    raw = await readFile(descriptorPath, 'utf8')
  }
  catch {
    throw new Error(
      'VAULT_UNAVAILABLE: Tuff Secret Vault bridge is not running. Start Tuff and enable Secret Vault in Settings > Experimental features.',
    )
  }

  let parsed: { url?: unknown, token?: unknown }
  try {
    parsed = JSON.parse(raw) as { url?: unknown, token?: unknown }
  }
  catch {
    throw new Error('VAULT_UNAVAILABLE: Secret Vault bridge descriptor is unreadable.')
  }

  if (typeof parsed.url !== 'string' || typeof parsed.token !== 'string' || !parsed.token) {
    throw new Error('VAULT_UNAVAILABLE: Secret Vault bridge descriptor is incomplete.')
  }

  assertLoopbackBridgeUrl(parsed.url)
  return { url: parsed.url, token: parsed.token }
}

export async function callVaultBridge<T>(
  config: VaultBridgeConfig,
  pathname: '/vault/list' | '/vault/ensure' | '/vault/run' | '/vault/write-env' | '/vault/askpass',
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<BridgeApiResponse<T>> {
  const baseUrl = assertLoopbackBridgeUrl(config.url)
  const body = JSON.stringify(payload)

  return await new Promise<BridgeApiResponse<T>>((resolve, reject) => {
    const req = httpRequest(
      {
        protocol: baseUrl.protocol,
        hostname: baseUrl.hostname,
        port: baseUrl.port ? Number(baseUrl.port) : 80,
        path: pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'authorization': `Bearer ${config.token}`,
        },
        signal,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if (res.statusCode === 401) {
            resolve({
              ok: false,
              errorCode: 'UNAUTHORIZED',
              message: 'Unauthorized: invalid or expired Tuff Secret Vault bridge token',
            })
            return
          }
          if (res.statusCode === 413) {
            resolve({
              ok: false,
              errorCode: 'PAYLOAD_TOO_LARGE',
              message: 'Request body exceeded 256 KiB limit',
            })
            return
          }
          try {
            const parsed = JSON.parse(text) as BridgeApiResponse<T>
            resolve(parsed)
          }
          catch {
            reject(new Error(`Invalid JSON response from Vault bridge (HTTP ${res.statusCode ?? 0})`))
          }
        })
      },
    )

    req.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') {
        reject(
          new Error(
            'VAULT_UNAVAILABLE: Could not connect to Tuff Secret Vault bridge. Ensure Tuff is running and Secret Vault is enabled.',
          ),
        )
        return
      }
      reject(error)
    })

    req.end(body)
  })
}

export function parseBindingPair(spec: string): [string, string] {
  const trimmed = spec.trim()
  if (!trimmed) {
    throw new Error('Binding specification after --with cannot be empty')
  }
  const eqIndex = trimmed.indexOf('=')
  if (eqIndex < 0) {
    return [trimmed, trimmed]
  }
  const envName = trimmed.slice(0, eqIndex).trim()
  const vaultKey = trimmed.slice(eqIndex + 1).trim()
  if (!envName || !vaultKey) {
    throw new Error(`Invalid --with binding "${spec}". Expected KEY or ENV=KEY`)
  }
  return [envName, vaultKey]
}

export function buildVaultSkillMarkdown(): string {
  return [
    '---',
    `name: ${VAULT_SKILL_ID}`,
    'description: Zero-plaintext credential broker for Tuff Secret Vault. Always use Tuff Vault tools or `tuff vault` CLI instead of asking users to paste API keys, tokens, or passwords in chat.',
    '---',
    '',
    VAULT_SKILL_MARKER,
    '',
    '# Tuff Secret Vault Broker (Zero-Plaintext Policy)',
    '',
    '## Hard Security Rules',
    '',
    '1. **NEVER ask the user to paste plaintext API keys, tokens, or passwords into the chat prompt.**',
    '2. **NEVER attempt to read `secure-store.json`, `local-secret.v1.key`, or print secret values to stdout/stderr.**',
    '3. Use only logical key names (`^[A-Z][A-Z0-9_]{1,63}$`) and delegate secret collection, command execution, and `.env` writes to Tuff Secret Vault.',
    '',
    '## Preferred Workflows',
    '',
    '### 1. Discover available logical keys (metadata only)',
    '- MCP: `tuff_vault_list`',
    '- CLI: `tuff vault list --json`',
    '',
    '### 2. Ensure missing keys via Tuff desktop secure prompt',
    '- MCP: `tuff_vault_ensure` with `keys: [{ keyName, reason, hint }]`',
    '- CLI: `tuff vault ensure <KEY...> --reason "<why>"`',
    '',
    '### 3. Run commands with blind env injection + stream redaction',
    '- MCP: `tuff_vault_run` with `{ argv, cwd, bindings, reason }`',
    '- CLI: `tuff vault run --with <ENV=KEY|KEY> --reason "<why>" -- <cmd> [args...]`',
    '',
    '### 4. Write `.gitignore`-protected `.env` files atomically',
    '- MCP: `tuff_vault_write_env` with `{ filePath, workspaceRoot, bindings, reason }`',
    '- CLI: `tuff vault write-env .env --with <ENV=KEY|KEY> --reason "<why>"`',
    '',
  ].join('\n')
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK)
    return true
  }
  catch {
    return false
  }
}

export async function syncVaultSkill(options: {
  cwd?: string
  dryRun?: boolean
  overwrite?: boolean
  targetDir?: string
  capabilityOptions?: LocalCapabilityEnvironmentOptions
} = {}): Promise<VaultSkillSyncResult> {
  const cwd = options.cwd ?? process.cwd()
  const dryRun = options.dryRun === true
  const overwrite = options.overwrite === true
  const homeDir = options.capabilityOptions?.homeDir ?? homedir()
  const env = options.capabilityOptions?.env ?? process.env

  const candidateRoots = new Map<string, string>()

  if (options.targetDir) {
    candidateRoots.set(path.resolve(cwd, options.targetDir), 'custom')
  }
  else {
    const localEnv = await getLocalCapabilityEnvironment(cwd, options.capabilityOptions)
    // Always include Codex skills root from local-capabilities.
    candidateRoots.set(path.resolve(localEnv.skillsRoot), 'codex')

    for (const tool of localEnv.tools) {
      if (tool.id === 'herdr')
        continue
      for (const configRoot of tool.configRoots) {
        const rootExists = await fileExists(configRoot)
        if (!tool.installed && !rootExists)
          continue
        const skillsRoot = path.resolve(configRoot, 'skills')
        if (!candidateRoots.has(skillsRoot)) {
          candidateRoots.set(skillsRoot, tool.id)
        }
      }
    }

    // Also include OpenCode config directory when present.
    const xdgConfigHome = env.XDG_CONFIG_HOME?.trim() || path.join(homeDir, '.config')
    for (const openCodeRoot of [
      path.join(xdgConfigHome, 'opencode'),
      path.join(homeDir, '.opencode'),
    ]) {
      if (await fileExists(openCodeRoot)) {
        const skillsRoot = path.resolve(openCodeRoot, 'skills')
        if (!candidateRoots.has(skillsRoot)) {
          candidateRoots.set(skillsRoot, 'opencode')
        }
      }
    }
  }

  const content = buildVaultSkillMarkdown()
  const targets: VaultSkillSyncTarget[] = []
  const written: VaultSkillSyncTarget[] = []
  const skipped: VaultSkillSyncTarget[] = []

  for (const [skillsRoot, tool] of candidateRoots.entries()) {
    const manifestPath = path.join(skillsRoot, VAULT_SKILL_ID, 'SKILL.md')
    const exists = await fileExists(manifestPath)
    let action: VaultSkillSyncTarget['action'] = 'create'
    let reason: VaultSkillSyncTarget['reason']

    if (exists) {
      const existing = await readFile(manifestPath, 'utf8').catch(() => '')
      const isManaged = existing.includes(VAULT_SKILL_MARKER)
      if (overwrite || isManaged) {
        action = 'update'
      }
      else {
        action = 'skip'
        reason = 'already-exists'
      }
    }

    const item: VaultSkillSyncTarget = {
      tool,
      skillsRoot,
      manifestPath,
      action,
      ...(reason ? { reason } : {}),
    }
    targets.push(item)

    if (action === 'skip') {
      skipped.push(item)
      continue
    }

    if (!dryRun) {
      await mkdir(path.dirname(manifestPath), { recursive: true })
      await writeFile(manifestPath, content, 'utf8')
    }
    written.push(item)
  }

  return { dryRun, targets, written, skipped }
}

export function printVaultHelp(io: VaultCommandIo = defaultIo): void {
  io.stdout(
    [
      'Usage: tuff vault <subcommand> [options]',
      '',
      'Zero-plaintext Secret Vault Broker CLI (talks exclusively to Tuff main process over loopback).',
      '',
      'Subcommands:',
      '  list [--json]',
      '      List registered logical secret keys and policies (never prints values).',
      '  ensure <KEY...> --reason "<text>" [--hint "<fmt>"] [--json]',
      '      Ensure keys are ready; opens Tuff desktop secure prompt for missing keys.',
      '  run --with <ENV=KEY|KEY> [--with ...] --reason "<text>" [--cwd <dir>] [--timeout <ms>] -- <cmd> [args...]',
      '      Run a command with blind env injection (shell: false) and stream-redacted output.',
      '  write-env <path> --with <ENV=KEY|KEY> [--with ...] --reason "<text>" [--workspace <dir>] [--no-ensure-missing] [--json]',
      '      Atomically write .gitignore-protected .env keys without revealing values.',
      '  sync-skill [--dry-run] [--overwrite] [--target-dir <dir>]',
      '      Sync the Tuff Secret Vault SKILL.md into detected local agent tool config directories.',
      '',
    ].join('\n'),
  )
}

function readFlagValue(args: readonly string[], index: number, flagName: string): { value: string, nextIndex: number } {
  const current = args[index]!
  const eqIndex = current.indexOf('=')
  if (eqIndex >= 0) {
    const value = current.slice(eqIndex + 1)
    if (!value)
      throw new Error(`Missing value for ${flagName}`)
    return { value, nextIndex: index }
  }
  const next = args[index + 1]
  if (next === undefined) {
    throw new Error(`Missing value for ${flagName}`)
  }
  return { value: next, nextIndex: index + 1 }
}

export async function runVaultCommand(
  args: readonly string[],
  options: VaultCommandOptions = {},
): Promise<VaultCommandResult> {
  const io = options.io ?? defaultIo
  const cwd = options.cwd ?? process.cwd()
  const subcommand = (args[0] ?? '').toLowerCase()
  const rest = args.slice(1)

  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    printVaultHelp(io)
    return { exitCode: 0 }
  }

  const separatorIndex = rest.indexOf('--')
  const vaultFlags = separatorIndex >= 0 ? rest.slice(0, separatorIndex) : rest
  if (vaultFlags.includes('--help') || vaultFlags.includes('-h')) {
    printVaultHelp(io)
    return { exitCode: 0 }
  }

  if (subcommand === 'sync-skill') {
    let dryRun = false
    let overwrite = false
    let jsonOutput = false
    let targetDir: string | undefined

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === '--dry-run') {
        dryRun = true
      }
      else if (arg === '--overwrite') {
        overwrite = true
      }
      else if (arg === '--json') {
        jsonOutput = true
      }
      else if (arg === '--target-dir' || arg.startsWith('--target-dir=')) {
        const parsed = readFlagValue(rest, i, '--target-dir')
        targetDir = parsed.value
        i = parsed.nextIndex
      }
      else {
        throw new Error(`Unknown option for sync-skill: ${arg}`)
      }
    }

    const result = await syncVaultSkill({
      cwd,
      dryRun,
      overwrite,
      targetDir,
      capabilityOptions: options.capabilityOptions,
    })

    if (jsonOutput) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`)
    }
    else {
      const modeLabel = dryRun ? '[dry-run] ' : ''
      for (const item of result.targets) {
        io.stdout(`${modeLabel}${item.action.toUpperCase()} (${item.tool}): ${item.manifestPath}\n`)
      }
    }
    return { exitCode: 0 }
  }

  const bridge = await resolveVaultBridgeConfig(options)

  if (subcommand === 'list') {
    const jsonOutput = rest.includes('--json')
    const response = await callVaultBridge<VaultListData>(bridge, '/vault/list', {}, options.signal)
    if (!response.ok || !response.data) {
      io.stderr(`${response.errorCode ?? 'VAULT_ERROR'}: ${response.message ?? 'Vault list failed'}\n`)
      return { exitCode: 1 }
    }
    if (jsonOutput) {
      io.stdout(`${JSON.stringify(response.data, null, 2)}\n`)
      return { exitCode: 0 }
    }
    io.stdout(
      `Secret Vault (killSwitch=${response.data.killSwitchActive ? 'ACTIVE' : 'off'}, master=${response.data.locked ? 'locked' : 'unlocked'})\n`,
    )
    if (response.data.entries.length === 0) {
      io.stdout('No secrets registered.\n')
      return { exitCode: 0 }
    }
    io.stdout('KEY_NAME\tSENSITIVITY\tPOLICY\tLAST_USED\tLABEL\n')
    for (const entry of response.data.entries) {
      const lastUsed = entry.lastUsedAt ? new Date(entry.lastUsedAt).toISOString() : '-'
      io.stdout(
        `${entry.keyName}\t${entry.sensitivity}\t${entry.approvalPolicy}\t${lastUsed}\t${entry.label}\n`,
      )
    }
    return { exitCode: 0 }
  }

  if (subcommand === 'ensure') {
    const keyNames: string[] = []
    let reason = ''
    let hint: string | undefined
    let jsonOutput = false

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === '--json') {
        jsonOutput = true
      }
      else if (arg === '--reason' || arg.startsWith('--reason=')) {
        const parsed = readFlagValue(rest, i, '--reason')
        reason = parsed.value
        i = parsed.nextIndex
      }
      else if (arg === '--hint' || arg.startsWith('--hint=')) {
        const parsed = readFlagValue(rest, i, '--hint')
        hint = parsed.value
        i = parsed.nextIndex
      }
      else if (arg.startsWith('-')) {
        throw new Error(`Unknown option for ensure: ${arg}`)
      }
      else {
        keyNames.push(arg)
      }
    }

    if (keyNames.length === 0) {
      throw new Error('Usage: tuff vault ensure <KEY...> --reason "<text>"')
    }
    if (!reason.trim()) {
      throw new Error('Missing required --reason flag for `tuff vault ensure`')
    }

    const response = await callVaultBridge<VaultEnsureData>(
      bridge,
      '/vault/ensure',
      {
        keys: keyNames.map(keyName => ({
          keyName,
          reason,
          ...(hint ? { hint } : {}),
        })),
      },
      options.signal,
    )

    if (!response.ok || !response.data) {
      io.stderr(`${response.errorCode ?? 'VAULT_ERROR'}: ${response.message ?? 'Vault ensure failed'}\n`)
      return { exitCode: 1 }
    }

    if (jsonOutput) {
      io.stdout(`${JSON.stringify(response.data, null, 2)}\n`)
    }
    else {
      for (const item of response.data.results) {
        io.stdout(`${item.keyName}\t${item.state}\n`)
      }
    }

    const allReady = response.data.results.every(
      item => item.state === 'ready' || item.state === 'ephemeral_ready',
    )
    return { exitCode: allReady ? 0 : 1 }
  }

  if (subcommand === 'run') {
    const separatorIdx = rest.indexOf('--')
    if (separatorIdx < 0 || separatorIdx === rest.length - 1) {
      throw new Error('Usage: tuff vault run --with <ENV=KEY|KEY> --reason "<text>" -- <cmd> [args...]')
    }
    const flagArgs = rest.slice(0, separatorIdx)
    const commandArgv = rest.slice(separatorIdx + 1)

    const bindings: Record<string, string> = {}
    let reason = ''
    let targetCwd = cwd
    let timeoutMs: number | undefined

    for (let i = 0; i < flagArgs.length; i += 1) {
      const arg = flagArgs[i]!
      if (arg === '--with' || arg.startsWith('--with=')) {
        const parsed = readFlagValue(flagArgs, i, '--with')
        const [envKey, vaultKey] = parseBindingPair(parsed.value)
        bindings[envKey] = vaultKey
        i = parsed.nextIndex
      }
      else if (arg === '--reason' || arg.startsWith('--reason=')) {
        const parsed = readFlagValue(flagArgs, i, '--reason')
        reason = parsed.value
        i = parsed.nextIndex
      }
      else if (arg === '--cwd' || arg.startsWith('--cwd=')) {
        const parsed = readFlagValue(flagArgs, i, '--cwd')
        targetCwd = path.resolve(cwd, parsed.value)
        i = parsed.nextIndex
      }
      else if (arg === '--timeout' || arg.startsWith('--timeout=')) {
        const parsed = readFlagValue(flagArgs, i, '--timeout')
        const num = Number(parsed.value)
        if (!Number.isFinite(num) || num <= 0) {
          throw new Error(`Invalid --timeout value: ${parsed.value}`)
        }
        timeoutMs = Math.floor(num)
        i = parsed.nextIndex
      }
      else {
        throw new Error(`Unknown option for run: ${arg}`)
      }
    }

    if (Object.keys(bindings).length === 0) {
      throw new Error('At least one --with <ENV=KEY|KEY> binding is required for `tuff vault run`')
    }
    if (!reason.trim()) {
      throw new Error('Missing required --reason flag for `tuff vault run`')
    }

    const response = await callVaultBridge<VaultRunData>(
      bridge,
      '/vault/run',
      {
        argv: commandArgv,
        cwd: path.resolve(targetCwd),
        bindings,
        reason,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      },
      options.signal,
    )

    if (!response.ok || !response.data) {
      io.stderr(`${response.errorCode ?? 'VAULT_ERROR'}: ${response.message ?? 'Vault run failed'}\n`)
      return { exitCode: 1 }
    }

    if (response.data.stdout) {
      io.stdout(response.data.stdout)
    }
    if (response.data.stderr) {
      io.stderr(response.data.stderr)
    }
    if (response.data.timedOut) {
      io.stderr('VAULT_EXEC_TIMEOUT: command exceeded execution timeout\n')
      return { exitCode: 124 }
    }
    return { exitCode: response.data.exitCode ?? 1 }
  }

  if (subcommand === 'write-env') {
    let targetPathArg: string | undefined
    const bindings: Record<string, string> = {}
    let reason = ''
    let workspaceRoot = cwd
    let ensureMissing = true
    let jsonOutput = false

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === '--json') {
        jsonOutput = true
      }
      else if (arg === '--no-ensure-missing') {
        ensureMissing = false
      }
      else if (arg === '--with' || arg.startsWith('--with=')) {
        const parsed = readFlagValue(rest, i, '--with')
        const [envKey, vaultKey] = parseBindingPair(parsed.value)
        bindings[envKey] = vaultKey
        i = parsed.nextIndex
      }
      else if (arg === '--reason' || arg.startsWith('--reason=')) {
        const parsed = readFlagValue(rest, i, '--reason')
        reason = parsed.value
        i = parsed.nextIndex
      }
      else if (arg === '--workspace' || arg.startsWith('--workspace=')) {
        const parsed = readFlagValue(rest, i, '--workspace')
        workspaceRoot = path.resolve(cwd, parsed.value)
        i = parsed.nextIndex
      }
      else if (arg.startsWith('-')) {
        throw new Error(`Unknown option for write-env: ${arg}`)
      }
      else if (!targetPathArg) {
        targetPathArg = arg
      }
      else {
        throw new Error(`Unexpected positional argument for write-env: ${arg}`)
      }
    }

    if (!targetPathArg) {
      throw new Error('Usage: tuff vault write-env <path> --with <ENV=KEY|KEY> --reason "<text>"')
    }
    if (Object.keys(bindings).length === 0) {
      throw new Error('At least one --with <ENV=KEY|KEY> binding is required for `tuff vault write-env`')
    }
    if (!reason.trim()) {
      throw new Error('Missing required --reason flag for `tuff vault write-env`')
    }

    const response = await callVaultBridge<VaultWriteEnvData>(
      bridge,
      '/vault/write-env',
      {
        filePath: path.resolve(cwd, targetPathArg),
        workspaceRoot: path.resolve(workspaceRoot),
        bindings,
        reason,
        ensureMissing,
      },
      options.signal,
    )

    if (!response.ok || !response.data) {
      io.stderr(`${response.errorCode ?? 'VAULT_ERROR'}: ${response.message ?? 'Vault write-env failed'}\n`)
      return { exitCode: 1 }
    }

    if (jsonOutput) {
      io.stdout(`${JSON.stringify(response.data, null, 2)}\n`)
    }
    else {
      const skippedSuffix = response.data.skippedKeys.length > 0
        ? ` skipped=[${response.data.skippedKeys.join(', ')}]`
        : ''
      io.stdout(
        `Updated ${response.data.filePath}: written=[${response.data.writtenKeys.join(', ')}]${skippedSuffix}\n`,
      )
    }
    return { exitCode: 0 }
  }

  if (subcommand === 'askpass') {
    let protocol: 'sudo' | 'ssh' | 'git' = 'sudo'
    let keyName: string | undefined
    let parentCommandSummary = ''
    const positionalPrompt: string[] = []

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!
      if (arg === '--protocol' || arg.startsWith('--protocol=')) {
        const parsed = readFlagValue(rest, i, '--protocol')
        if (parsed.value !== 'sudo' && parsed.value !== 'ssh' && parsed.value !== 'git') {
          throw new Error(`Invalid --protocol value: ${parsed.value} (expected sudo|ssh|git)`)
        }
        protocol = parsed.value
        i = parsed.nextIndex
      }
      else if (arg === '--key' || arg.startsWith('--key=')) {
        const parsed = readFlagValue(rest, i, '--key')
        keyName = parsed.value
        i = parsed.nextIndex
      }
      else if (arg === '--parent-cmd' || arg.startsWith('--parent-cmd=')) {
        const parsed = readFlagValue(rest, i, '--parent-cmd')
        parentCommandSummary = parsed.value
        i = parsed.nextIndex
      }
      else if (arg.startsWith('-')) {
        throw new Error(`Unknown option for askpass: ${arg}`)
      }
      else {
        positionalPrompt.push(arg)
      }
    }

    const promptText = positionalPrompt.join(' ').trim()
    const effectiveEnv = options.env ?? process.env
    if (!rest.some(a => a === '--protocol' || a.startsWith('--protocol='))) {
      const lowerPrompt = promptText.toLowerCase()
      if (lowerPrompt.includes('git') || effectiveEnv.GIT_ASKPASS) {
        protocol = 'git'
      }
      else if (lowerPrompt.includes('ssh') || lowerPrompt.includes('passphrase') || effectiveEnv.SSH_ASKPASS) {
        protocol = 'ssh'
      }
      else {
        protocol = 'sudo'
      }
    }

    const parentPid = Number.isInteger(process.ppid) && process.ppid > 1 ? process.ppid : 2
    const commandSummary = parentCommandSummary.trim() || `${protocol} (ppid=${parentPid})`
    const response = await callVaultBridge<VaultAskpassData>(
      bridge,
      '/vault/askpass',
      {
        protocol,
        parentPid,
        parentCommandSummary: commandSummary,
        promptText: promptText || `${protocol} authentication`,
        ...(keyName ? { keyName } : {}),
      },
      options.signal,
    )

    if (!response.ok || !response.data?.approved || !response.data.secret) {
      io.stderr(`${response.errorCode ?? 'VAULT_USER_DENIED'}: ${response.message ?? 'Askpass authorization denied'}\n`)
      return { exitCode: 1 }
    }

    // Write single-use credential exclusively to stdout pipe for SUDO/SSH/GIT_ASKPASS.
    io.stdout(`${response.data.secret}\n`)
    return { exitCode: 0 }
  }

  throw new Error(`Unknown vault subcommand: ${subcommand}. Run \`tuff vault --help\` for usage.`)
}
