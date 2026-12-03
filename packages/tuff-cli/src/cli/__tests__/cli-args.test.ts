import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  formatCliError,
  formatCreateHelp,
  isDebugEnabled,
  parseCreateArgs,
  parseGlobalFlags,
  parseSetupMcpArgs,
} from '../cli-args'

const tuffEntrypoint = fileURLToPath(new URL('../../bin/tuff.ts', import.meta.url))
const viteNodeEntrypoint = createRequire(import.meta.url).resolve('vite-node/vite-node.mjs')
const temporaryRoots: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temporaryRoots.push(dir)
  return dir
}

async function runCli(
  args: string[],
  options: {
    cwd?: string
    env?: Record<string, string | undefined>
  } = {},
): Promise<{ code: number | null, stdout: string, stderr: string }> {
  return await new Promise((resolveRun, rejectRun) => {
    const mergedEnv: NodeJS.ProcessEnv = { ...process.env }
    delete mergedEnv.DEBUG
    delete mergedEnv.TUFF_DEBUG
    delete mergedEnv.TUFF_NON_INTERACTIVE
    for (const [key, value] of Object.entries(options.env ?? {})) {
      if (value === undefined)
        delete mergedEnv[key]
      else
        mergedEnv[key] = value
    }

    const child = spawn(process.execPath, [viteNodeEntrypoint, tuffEntrypoint, ...args], {
      cwd: options.cwd ?? process.cwd(),
      env: mergedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.once('error', rejectRun)
    child.once('close', (code) => {
      resolveRun({ code, stdout, stderr })
    })
  })
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('parseCreateArgs & CLI option parsing', () => {
  it('parses and forwards all CreateOptions flags in both space-separated and equals forms', () => {
    const parsed = parseCreateArgs([
      'focus-timer',
      '--type',
      'live',
      '--template=default',
      '--language',
      'ts',
      '--ui-framework=vue',
      '--package-name',
      '@acme/focus-timer',
      '--output-dir=/tmp/plugins',
      '--official',
      '--skip-install',
      '--yes',
    ], { env: {} })

    expect(parsed.help).toBe(false)
    expect(parsed.options).toEqual({
      name: 'focus-timer',
      type: 'live',
      template: 'default',
      language: 'typescript',
      uiFramework: 'vue',
      packageName: '@acme/focus-timer',
      outputDir: '/tmp/plugins',
      official: true,
      skipInstall: true,
      yes: true,
    })
  })

  it('supports short aliases, flag-before-name order, and --help/-h', () => {
    const parsed = parseCreateArgs(['-t', 'surface', '-o', './out', '--language=js', '-y', 'canvas-kit'], { env: {} })
    expect(parsed.help).toBe(false)
    expect(parsed.options).toEqual({
      name: 'canvas-kit',
      type: 'surface',
      outputDir: './out',
      language: 'javascript',
      yes: true,
    })

    expect(parseCreateArgs(['--help'], { env: {} }).help).toBe(true)
    expect(parseCreateArgs(['my-plugin', '-h'], { env: {} }).help).toBe(true)
    expect(formatCreateHelp()).toContain('--type, -t <tier>')
    expect(formatCreateHelp()).toContain('--official')
  })

  it('maps TUFF_NON_INTERACTIVE=1 and global nonInteractive flag to yes: true', () => {
    expect(parseCreateArgs(['demo-plugin'], { env: { TUFF_NON_INTERACTIVE: '1' } }).options.yes).toBe(true)
    expect(parseCreateArgs(['demo-plugin'], { env: {}, nonInteractive: true }).options.yes).toBe(true)
    expect(parseCreateArgs(['demo-plugin'], { env: {} }).options.yes).toBeUndefined()
  })

  it('rejects invalid create option values, missing values, unknown flags, and extra positionals', () => {
    expect(() => parseCreateArgs(['demo', '--type', 'bogus'], { env: {} })).toThrow(/Invalid --type value/)
    expect(() => parseCreateArgs(['demo', '--template', 'bogus'], { env: {} })).toThrow(/Invalid --template value/)
    expect(() => parseCreateArgs(['demo', '--language', 'rust'], { env: {} })).toThrow(/Invalid --language value/)
    expect(() => parseCreateArgs(['demo', '--ui-framework', 'svelte'], { env: {} })).toThrow(/Invalid --ui-framework value/)
    expect(() => parseCreateArgs(['demo', '--output-dir'], { env: {} })).toThrow(/Missing value for --output-dir/)
    expect(() => parseCreateArgs(['demo', '--unknown'], { env: {} })).toThrow(/Unknown create option/)
    expect(() => parseCreateArgs(['one', 'two'], { env: {} })).toThrow(/Unexpected argument for create/)
  })

  it('parses global --debug flag and setup mcp flags strictly', () => {
    const globals = parseGlobalFlags(['--non-interactive', '--debug', 'create', 'demo'])
    expect(globals.nonInteractive).toBe(true)
    expect(globals.debug).toBe(true)
    expect(globals.args).toEqual(['create', 'demo'])

    expect(parseSetupMcpArgs([])).toEqual({ help: false, status: false, json: false })
    expect(parseSetupMcpArgs(['--status'])).toEqual({ help: false, status: true, json: false })
    expect(parseSetupMcpArgs(['--json'])).toEqual({ help: false, status: true, json: true })
    expect(() => parseSetupMcpArgs(['--install'])).toThrow(/Unknown setup mcp option/)
  })
})

describe('formatCliError', () => {
  it('hides raw JS stack traces by default and reveals them under --debug or DEBUG=1', () => {
    const err = new Error('Unknown command: nope')

    const clean = formatCliError(err, { debug: false, env: {} })
    expect(clean).toBe('Error: Unknown command: nope')
    expect(clean).not.toContain('    at ')

    expect(isDebugEnabled(false, {})).toBe(false)
    expect(isDebugEnabled(false, { DEBUG: '0' })).toBe(false)
    expect(isDebugEnabled(false, { DEBUG: 'false' })).toBe(false)
    expect(isDebugEnabled(true, {})).toBe(true)
    expect(isDebugEnabled(false, { DEBUG: '1' })).toBe(true)

    const withFlag = formatCliError(err, { debug: true, env: {} })
    expect(withFlag).toContain('Unknown command: nope')
    expect(withFlag).toContain('at ')

    const withEnv = formatCliError(err, { debug: false, env: { DEBUG: '1' } })
    expect(withEnv).toContain('Unknown command: nope')
    expect(withEnv).toContain('at ')
  })
})

// Each case spawns 1-3 vite-node CLI subprocesses (~1.5-2s each, longer under `nice` / on CI),
// so the 5s unit-test default reads a slow spawn as a failure.
describe('tuff CLI entrypoint behavior', { timeout: 60_000 }, () => {
  it('prints create help without prompting on `tuff create --help`', async () => {
    const result = await runCli(['create', '--help'])
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('Usage: tuff create [name] [options]')
    expect(result.stdout).toContain('--type, -t <tier>')
    expect(result.stdout).toContain('--template <name>')
    expect(result.stdout).toContain('--language <lang>')
    expect(result.stdout).toContain('--official')
    expect(result.stdout).toContain('--yes, -y')
  })

  it('forwards create flags cleanly in non-interactive mode and scaffolds the requested tier', async () => {
    const root = await makeTempDir('tuff-cli-create-e2e-')
    const result = await runCli(
      ['--non-interactive', 'create', 'pulse-live', '--type', 'live', '--official', '--language', 'javascript', '--output-dir', root],
      { cwd: root },
    )

    expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0)
    const pluginDir = join(root, 'pulse-live')
    expect(existsSync(join(pluginDir, 'manifest.json'))).toBe(true)
    expect(existsSync(join(pluginDir, 'package.json'))).toBe(true)

    const manifest = JSON.parse(readFileSync(join(pluginDir, 'manifest.json'), 'utf8'))
    const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'))
    expect(manifest.permissions.optional).toContain('system.tray')
    expect(manifest.searchProviders[0].owner).toBe('official-plugin')
    expect(pkg.name).toBe('@talex-touch/pulse-live-plugin')
  })

  it('includes vault in `tuff about`', async () => {
    const result = await runCli(['about'])
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('vault:')
  })

  it('formats ordinary CLI errors without stack traces unless --debug or DEBUG=1 is set', async () => {
    const normal = await runCli(['definitely-not-a-command'])
    expect(normal.code).toBe(1)
    expect(normal.stderr).toContain('Error: Unknown command: definitely-not-a-command')
    expect(normal.stderr).not.toMatch(/\n\s+at\s+/)

    const withDebugFlag = await runCli(['--debug', 'definitely-not-a-command'])
    expect(withDebugFlag.code).toBe(1)
    expect(withDebugFlag.stderr).toContain('Unknown command: definitely-not-a-command')
    expect(withDebugFlag.stderr).toMatch(/\n\s+at\s+/)

    const withDebugEnv = await runCli(['definitely-not-a-command'], { env: { DEBUG: '1' } })
    expect(withDebugEnv.code).toBe(1)
    expect(withDebugEnv.stderr).toContain('Unknown command: definitely-not-a-command')
    expect(withDebugEnv.stderr).toMatch(/\n\s+at\s+/)
  })

  it('handles `tuff setup mcp` honestly (non-zero default, exit 0 for --status and --json)', async () => {
    const bare = await runCli(['setup', 'mcp'])
    expect(bare.code).toBe(1)
    expect(bare.stdout).toContain('Persistent MCP profile installation is not supported')

    const status = await runCli(['setup', 'mcp', '--status'])
    expect(status.code, status.stderr).toBe(0)
    expect(status.stdout).toContain('MCP status')
    expect(status.stdout).toContain('read-only')

    const jsonRes = await runCli(['setup', 'mcp', '--json'])
    expect(jsonRes.code, jsonRes.stderr).toBe(0)
    const parsed = JSON.parse(jsonRes.stdout)
    expect(parsed.persistentProfileInstallSupported).toBe(false)
    expect(parsed.coreAppRuntimeRegistryAvailable).toBe(true)
  })
})
