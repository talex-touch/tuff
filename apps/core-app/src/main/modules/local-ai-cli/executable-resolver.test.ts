import type { AppSetting } from '@talex-touch/utils/common/storage/entity/app-settings'
import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import { LOCAL_AI_CLI_PROVIDER_IDS } from '@talex-touch/utils/transport/events/local-ai-cli'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Real files, real processes: the resolver's job is which program it runs and what that program
 * answers to `--version`, and a stubbed filesystem or child process would only test the stub.
 *
 * All nine lookups are swapped for synthetic command names (the lookup itself is the chat
 * providers' and has its own suite), so no machine can have them in the fixed roots
 * (`/opt/homebrew/bin`, `/usr/local/bin`) the search also walks. HOME is redirected so the
 * version-manager and `~/.local/bin` roots resolve inside the workspace too.
 */
const mocks = vi.hoisted(() => ({
  getMainConfig: vi.fn()
}))

vi.mock('../storage', () => ({ getMainConfig: mocks.getMainConfig }))

vi.mock('../ai/providers/pi-cli-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ai/providers/pi-cli-runtime')>()
  return {
    ...actual,
    PI_CLI_LOOKUP: {
      command: 'tuff-probe-pi',
      fallbackCommands: ['tuff-probe-pie'],
      envOverride: 'TUFF_PROBE_PI_PATH'
    },
    OMP_CLI_LOOKUP: { command: 'tuff-probe-omp', envOverride: 'TUFF_PROBE_OMP_PATH' },
    CODEX_CLI_LOOKUP: { command: 'tuff-probe-codex', envOverride: 'TUFF_PROBE_CODEX_PATH' },
    CLAUDE_CLI_LOOKUP: { command: 'tuff-probe-claude', envOverride: 'TUFF_PROBE_CLAUDE_PATH' },
    ANTIGRAVITY_CLI_LOOKUP: {
      command: 'tuff-probe-agy',
      envOverride: 'TUFF_ANTIGRAVITY_CLI_PATH'
    },
    OPENCODE_CLI_LOOKUP: {
      command: 'tuff-probe-opencode',
      envOverride: 'TUFF_OPENCODE_CLI_PATH'
    },
    GEMINI_CLI_LOOKUP: { command: 'tuff-probe-gemini', envOverride: 'TUFF_GEMINI_CLI_PATH' },
    KIRO_CLI_LOOKUP: {
      command: 'tuff-probe-kiro-cli',
      fallbackCommands: ['tuff-probe-kiro'],
      envOverride: 'TUFF_KIRO_CLI_PATH'
    },
    CURSOR_CLI_LOOKUP: {
      command: 'tuff-probe-cursor-agent',
      fallbackCommands: ['tuff-probe-agent'],
      envOverride: 'TUFF_CURSOR_CLI_PATH'
    }
  }
})

import {
  getResolvedCliExecutable,
  resetCliExecutableCache
} from '../ai/providers/cli/cli-executable'
import {
  probeCliVersion,
  readLocalAiCliExecutableOverride,
  refreshLocalAiCliExecutables,
  resolveLocalAiCliProviderStatus,
  stopLocalAiCliVersionProbes
} from './executable-resolver'

const ENV_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'TUFF_PROBE_RUNS',
  'TUFF_PROBE_PID',
  'TUFF_PROBE_MARKER',
  'TUFF_ANTIGRAVITY_CLI_PATH',
  'TUFF_OPENCODE_CLI_PATH',
  'TUFF_GEMINI_CLI_PATH',
  'TUFF_KIRO_CLI_PATH',
  'TUFF_CURSOR_CLI_PATH'
] as const

let workDir: string
let binDir: string
let runsLog: string
let savedEnv: Array<string | undefined> = []

/** A program that records each run and prints `output`. */
async function writeProgram(directory: string, name: string, output: string): Promise<string> {
  await mkdir(directory, { recursive: true })
  const path = join(directory, name)
  await writeFile(path, `#!/bin/sh\necho run >> "$TUFF_PROBE_RUNS"\necho '${output}'\n`, 'utf8')
  await chmod(path, 0o755)
  return path
}

async function writeHangingProgram(directory: string, name: string): Promise<string> {
  await mkdir(directory, { recursive: true })
  const path = join(directory, name)
  await writeFile(
    path,
    [
      `#!${process.execPath}`,
      "const fs = require('node:fs')",
      "fs.appendFileSync(process.env.TUFF_PROBE_RUNS, 'run\\n')",
      'fs.writeFileSync(process.env.TUFF_PROBE_PID, String(process.pid))',
      "process.on('SIGTERM', () => {})",
      'setInterval(() => {}, 1000)',
      ''
    ].join('\n'),
    'utf8'
  )
  await chmod(path, 0o755)
  return path
}

function nextImmediate(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setImmediate(resolve)
  return promise
}

/**
 * How long a helper polls before failing with what it waited for. Under the 5 s test timeout, as a
 * timeout does not cancel the loop: it would go on polling after the test has failed. `Date.now`,
 * which the fake-timer tests leave real.
 */
const POLL_DEADLINE_MS = 4_000

/**
 * The file's content once it has some. The child creates the file before it writes the PID, and
 * an empty read parsed as PID 0 would make `process.kill(0, 0)` probe the whole process group.
 */
async function waitForFile(path: string): Promise<string> {
  const deadline = Date.now() + POLL_DEADLINE_MS
  while (Date.now() < deadline) {
    const text = await readFile(path, 'utf8').catch(() => '')
    if (text.trim()) return text
    await nextImmediate()
  }
  throw new Error(`${path} still empty after ${POLL_DEADLINE_MS} ms: the probe never wrote its PID`)
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForProcessExit(pid: number): Promise<void> {
  const deadline = Date.now() + POLL_DEADLINE_MS
  while (isProcessAlive(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`process ${pid} still alive after ${POLL_DEADLINE_MS} ms`)
    }
    await nextImmediate()
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path)
    return true
  } catch {
    return false
  }
}

async function runCount(): Promise<number> {
  try {
    return (await readFile(runsLog, 'utf8')).split('\n').filter(Boolean).length
  } catch {
    return 0
  }
}

function settings(
  overrides: Partial<Record<LocalAiCliProviderId, string>> = {}
): AppSetting['localAiCli'] {
  return {
    enabled: true,
    defaultProvider: null,
    terminalFontFamily: '',
    providers: Object.fromEntries(
      LOCAL_AI_CLI_PROVIDER_IDS.map((id) => [
        id,
        {
          enabled: true,
          executableOverride: overrides[id] ?? ''
        }
      ])
    ) as AppSetting['localAiCli']['providers']
  }
}

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'local-ai-cli-resolver-'))
  binDir = join(workDir, 'bin')
  runsLog = join(workDir, 'runs.log')
  await mkdir(binDir)
  savedEnv = ENV_KEYS.map((key) => process.env[key])
  process.env.PATH = binDir
  process.env.HOME = workDir
  process.env.USERPROFILE = workDir
  process.env.TUFF_PROBE_RUNS = runsLog
  // Both memos are module state. The refresh is the one way to forget the `--version` answers; the
  // reset after it leaves every lookup unprobed, as at startup.
  await refreshLocalAiCliExecutables(settings())
  resetCliExecutableCache()
})

afterEach(async () => {
  stopLocalAiCliVersionProbes?.()
  vi.useRealTimers()
  ENV_KEYS.forEach((key, index) => {
    const previous = savedEnv[index]
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
  await rm(workDir, { recursive: true, force: true })
})

describe('local agent CLI status', () => {
  it('runs a mise shim by its own name instead of resolving it to mise', async () => {
    // A shim is a link to mise, which picks the tool by the name it was run as. Resolved to its
    // target it is mise itself: `mise --version` passed for every CLI, and tasks ran `mise …`.
    const mise = join(workDir, 'mise-install', 'bin', 'mise')
    await mkdir(join(workDir, 'mise-install', 'bin'), { recursive: true })
    await writeFile(
      mise,
      [
        '#!/bin/sh',
        // `${0##*/}`, not `basename`: PATH here is the workspace's bin only.
        'case "${0##*/}" in',
        "  tuff-probe-codex) echo 'codex-cli 0.158.0' ;;",
        "  *) echo '2025.10.8 macos-arm64 (2025-10-13)' ;;",
        'esac',
        ''
      ].join('\n'),
      'utf8'
    )
    await chmod(mise, 0o755)
    const shim = join(binDir, 'tuff-probe-codex')
    await symlink(mise, shim)

    await expect(resolveLocalAiCliProviderStatus('codex', settings())).resolves.toMatchObject({
      installed: true,
      executablePath: shim,
      version: '0.158.0'
    })
  })

  it("reads a version only from the CLI's own --version output", async () => {
    const mise = await writeProgram(
      join(workDir, 'mise-install', 'bin'),
      'mise',
      '2025.10.8 macos-arm64 (2025-10-13)'
    )
    for (const provider of [
      'codex',
      'claude',
      'oh-my-pi',
      'antigravity',
      'opencode',
      'gemini',
      'kiro',
      'cursor'
    ] as const) {
      await expect(probeCliVersion(provider, mise)).resolves.toBeUndefined()
    }

    // What each CLI prints on this machine still reads, as the bare version.
    const samples: Array<[LocalAiCliProviderId, string, string]> = [
      ['pi', '0.84.3', '0.84.3'],
      ['codex', 'codex-cli 0.158.0', '0.158.0'],
      ['claude', '2.1.280 (Claude Code)', '2.1.280'],
      ['oh-my-pi', 'omp/18.4.4', '18.4.4'],
      ['antigravity', '1.5.15', '1.5.15'],
      ['opencode', '1.18.30', '1.18.30'],
      ['gemini', '0.1.22', '0.1.22'],
      ['kiro', 'kiro-cli 1.9.0 (abc123)', '1.9.0'],
      ['cursor', '2026.10.01-e373342', '2026.10.01-e373342']
    ]
    for (const [provider, output, version] of samples) {
      const program = await writeProgram(join(workDir, `sample-${provider}`), 'cli', output)
      await expect(probeCliVersion(provider, program)).resolves.toBe(version)
    }
  }, 15_000)

  it('goes on past a pick that is no longer executable, and says so', async () => {
    const found = await writeProgram(binDir, 'tuff-probe-claude', '2.1.280 (Claude Code)')
    const movedAway = join(workDir, 'moved-away')

    await expect(
      resolveLocalAiCliProviderStatus('claude', settings({ claude: movedAway }))
    ).resolves.toMatchObject({
      installed: true,
      executablePath: found,
      version: '2.1.280',
      settingsOverrideRejected: true
    })
    // Nothing else to find: unavailable, and still saying the pick was refused.
    await expect(
      resolveLocalAiCliProviderStatus('oh-my-pi', settings({ 'oh-my-pi': movedAway }))
    ).resolves.toMatchObject({
      installed: false,
      issueCode: 'PROVIDER_UNAVAILABLE',
      settingsOverrideRejected: true
    })
  })

  it('answers a second read from memory without running --version again', async () => {
    await writeProgram(binDir, 'tuff-probe-omp', 'omp/18.4.4')

    await resolveLocalAiCliProviderStatus('oh-my-pi', settings())
    await expect(resolveLocalAiCliProviderStatus('oh-my-pi', settings())).resolves.toMatchObject({
      installed: true,
      version: '18.4.4'
    })

    expect(await runCount()).toBe(1)
  })

  it('asks again after a --version run that failed, rather than remembering the failure', async () => {
    // Caught mid-update or slow to start, a CLI fails once; that is not its answer for the session.
    const omp = join(binDir, 'tuff-probe-omp')
    await writeFile(omp, '#!/bin/sh\necho run >> "$TUFF_PROBE_RUNS"\nexit 1\n', 'utf8')
    await chmod(omp, 0o755)
    await expect(resolveLocalAiCliProviderStatus('oh-my-pi', settings())).resolves.toMatchObject({
      installed: false
    })

    await writeProgram(binDir, 'tuff-probe-omp', 'omp/18.4.4')
    await expect(resolveLocalAiCliProviderStatus('oh-my-pi', settings())).resolves.toMatchObject({
      installed: true,
      version: '18.4.4'
    })
  })

  it('probes again after a refresh', async () => {
    await writeProgram(binDir, 'tuff-probe-pi', '0.84.3')
    await expect(resolveLocalAiCliProviderStatus('pi', settings())).resolves.toMatchObject({
      version: '0.84.3'
    })
    // An update in place: the memo still answers with what it read.
    await writeProgram(binDir, 'tuff-probe-pi', '0.85.0')
    await expect(resolveLocalAiCliProviderStatus('pi', settings())).resolves.toMatchObject({
      version: '0.84.3'
    })

    await refreshLocalAiCliExecutables(settings())

    await expect(resolveLocalAiCliProviderStatus('pi', settings())).resolves.toMatchObject({
      version: '0.85.0'
    })
    expect(await runCount()).toBe(2)
  })

  it('keeps the previous lookup readable until the refreshed one replaces it', async () => {
    const before = await writeProgram(binDir, 'tuff-probe-codex', 'codex-cli 0.158.0')
    await resolveLocalAiCliProviderStatus('codex', settings())
    // Moved: the next look finds it in ~/.local/bin.
    await rm(before)
    const after = await writeProgram(
      join(workDir, '.local', 'bin'),
      'tuff-probe-codex',
      'codex-cli 0.158.0'
    )

    const refreshing = refreshLocalAiCliExecutables(settings())
    // The chat providers' memo: config assembly reads it synchronously on every invoke and drops a
    // CLI it finds unprobed, so mid-refresh it still answers with what it had.
    expect(getResolvedCliExecutable('tuff-probe-codex')).toMatchObject({ path: before })
    await refreshing

    expect(getResolvedCliExecutable('tuff-probe-codex')).toMatchObject({ path: after })
  })

  it('shares a hanging probe across refresh without starting a second process', async () => {
    const pidFile = join(workDir, 'probe.pid')
    process.env.TUFF_PROBE_PID = pidFile
    const program = await writeHangingProgram(binDir, 'tuff-probe-omp')

    const first = probeCliVersion('oh-my-pi', program)
    const pid = Number((await waitForFile(pidFile)).trim())
    await refreshLocalAiCliExecutables(settings())
    const second = probeCliVersion('oh-my-pi', program)
    for (let i = 0; i < 10_000; i++) await nextImmediate()
    expect(await runCount()).toBe(1)

    stopLocalAiCliVersionProbes()
    await expect(first).resolves.toBeUndefined()
    await expect(second).resolves.toBeUndefined()
    await waitForProcessExit(pid)
  })

  it('re-probes with a new answer after a pre-refresh probe exits', async () => {
    const pidFile = join(workDir, 'probe.pid')
    const releaseFile = join(workDir, 'release.probe')
    process.env.TUFF_PROBE_PID = pidFile
    process.env.TUFF_PROBE_MARKER = releaseFile
    const program = join(binDir, 'tuff-probe-omp')
    await writeFile(
      program,
      [
        `#!${process.execPath}`,
        `const fs = require('node:fs')`,
        `fs.appendFileSync(process.env.TUFF_PROBE_RUNS, 'run\\n')`,
        `fs.writeFileSync(process.env.TUFF_PROBE_PID, String(process.pid))`,
        'const poll = setInterval(() => {',
        '  if (fs.existsSync(process.env.TUFF_PROBE_MARKER)) {',
        '    clearInterval(poll)',
        `    process.stdout.write('omp/18.4.3\\n')`,
        '  }',
        '}, 1)',
        ''
      ].join('\n'),
      'utf8'
    )
    await chmod(program, 0o755)

    const first = probeCliVersion('oh-my-pi', program)
    const pid = Number((await waitForFile(pidFile)).trim())
    await refreshLocalAiCliExecutables(settings())
    const second = probeCliVersion('oh-my-pi', program)
    for (let i = 0; i < 10_000; i++) await nextImmediate()
    expect(await runCount()).toBe(1)

    await writeFile(releaseFile, 'release', 'utf8')
    await expect(first).resolves.toBe('18.4.3')
    await expect(second).resolves.toBe('18.4.3')
    await waitForProcessExit(pid)

    await writeProgram(binDir, 'tuff-probe-omp', 'omp/18.4.4')
    await expect(probeCliVersion('oh-my-pi', program)).resolves.toBe('18.4.4')
    expect(await runCount()).toBe(2)
  })

  it('stops a stuck version probe and leaves no child process behind', async () => {
    const pidFile = join(workDir, 'probe.pid')
    process.env.TUFF_PROBE_PID = pidFile
    const program = await writeHangingProgram(binDir, 'tuff-probe-omp')

    const probing = probeCliVersion('oh-my-pi', program)
    const pid = Number((await waitForFile(pidFile)).trim())
    expect(isProcessAlive(pid)).toBe(true)

    stopLocalAiCliVersionProbes()
    await expect(probing).resolves.toBeUndefined()
    await waitForProcessExit(pid)
    expect(isProcessAlive(pid)).toBe(false)
  })

  it('returns unavailable at timeout and kills a probe that ignores SIGTERM', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pidFile = join(workDir, 'probe.pid')
    process.env.TUFF_PROBE_PID = pidFile
    await writeHangingProgram(binDir, 'tuff-probe-omp')

    const status = resolveLocalAiCliProviderStatus('oh-my-pi', settings())
    const pid = Number((await waitForFile(pidFile)).trim())
    vi.advanceTimersByTime(5_000)
    await expect(status).resolves.toMatchObject({ installed: false })

    vi.advanceTimersByTime(1_000)
    await waitForProcessExit(pid)
    expect(isProcessAlive(pid)).toBe(false)
  })

  it('shares a timed-out probe until exit, then probes the path again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const pidFile = join(workDir, 'probe.pid')
    const marker = join(workDir, 'first-run.marker')
    process.env.TUFF_PROBE_PID = pidFile
    process.env.TUFF_PROBE_MARKER = marker
    const program = join(binDir, 'tuff-probe-omp')
    await writeFile(
      program,
      [
        `#!${process.execPath}`,
        "const fs = require('node:fs')",
        "fs.appendFileSync(process.env.TUFF_PROBE_RUNS, 'run\\n')",
        'if (!fs.existsSync(process.env.TUFF_PROBE_MARKER)) {',
        "  fs.writeFileSync(process.env.TUFF_PROBE_MARKER, 'first')",
        '  fs.writeFileSync(process.env.TUFF_PROBE_PID, String(process.pid))',
        "  process.on('SIGTERM', () => {})",
        '  setInterval(() => {}, 1000)',
        '} else {',
        "  process.stdout.write('omp/18.4.4\\n')",
        '}',
        ''
      ].join('\n'),
      'utf8'
    )
    await chmod(program, 0o755)

    const first = probeCliVersion('oh-my-pi', program)
    const pid = Number((await waitForFile(pidFile)).trim())
    vi.advanceTimersByTime(5_000)
    await expect(first).resolves.toBeUndefined()

    await expect(probeCliVersion('oh-my-pi', program)).resolves.toBeUndefined()
    expect(await runCount()).toBe(1)
    vi.advanceTimersByTime(1_000)
    await waitForProcessExit(pid)
    await nextImmediate()
    await expect(probeCliVersion('oh-my-pi', program)).resolves.toBe('18.4.4')
    expect(await runCount()).toBe(2)
  })

  it('disables mise auto-install for a version probe', async () => {
    const marker = join(workDir, 'mise-installed.marker')
    const pidFile = join(workDir, 'probe.pid')
    process.env.TUFF_PROBE_MARKER = marker
    process.env.TUFF_PROBE_PID = pidFile
    const shim = join(binDir, 'tuff-probe-omp')
    await writeFile(
      shim,
      [
        `#!${process.execPath}`,
        "const fs = require('node:fs')",
        "fs.appendFileSync(process.env.TUFF_PROBE_RUNS, 'run\\n')",
        "if (process.env.MISE_AUTO_INSTALL !== 'false' || process.env.MISE_NOT_FOUND_AUTO_INSTALL !== 'false') {",
        "  fs.writeFileSync(process.env.TUFF_PROBE_MARKER, 'installed')",
        '  fs.writeFileSync(process.env.TUFF_PROBE_PID, String(process.pid))',
        "  process.on('SIGTERM', () => {})",
        '  setInterval(() => {}, 1000)',
        '}',
        "process.stdout.write('omp/18.4.4\\n')",
        ''
      ].join('\n'),
      'utf8'
    )
    await chmod(shim, 0o755)

    await expect(resolveLocalAiCliProviderStatus('oh-my-pi', settings())).resolves.toMatchObject({
      installed: true,
      version: '18.4.4'
    })
    expect(await fileExists(marker)).toBe(false)
  })

  it('maps settings overrides by lookup command and fallbackCommands for all 9 providers', () => {
    mocks.getMainConfig.mockReturnValue({
      localAiCli: settings({
        antigravity: '/custom/agy',
        opencode: '/custom/opencode',
        gemini: '/custom/gemini',
        kiro: '/custom/kiro-cli',
        cursor: '/custom/cursor-agent'
      })
    })

    expect(
      readLocalAiCliExecutableOverride({
        command: 'tuff-probe-agy',
        envOverride: 'TUFF_ANTIGRAVITY_CLI_PATH'
      })
    ).toBe('/custom/agy')
    expect(
      readLocalAiCliExecutableOverride({
        command: 'tuff-probe-opencode',
        envOverride: 'TUFF_OPENCODE_CLI_PATH'
      })
    ).toBe('/custom/opencode')
    expect(
      readLocalAiCliExecutableOverride({
        command: 'tuff-probe-gemini',
        envOverride: 'TUFF_GEMINI_CLI_PATH'
      })
    ).toBe('/custom/gemini')
    expect(
      readLocalAiCliExecutableOverride({
        command: 'tuff-probe-kiro-cli',
        fallbackCommands: ['tuff-probe-kiro'],
        envOverride: 'TUFF_KIRO_CLI_PATH'
      })
    ).toBe('/custom/kiro-cli')
    expect(
      readLocalAiCliExecutableOverride({
        command: 'tuff-probe-kiro',
        envOverride: 'TUFF_KIRO_CLI_PATH'
      })
    ).toBe('/custom/kiro-cli')
    expect(
      readLocalAiCliExecutableOverride({
        command: 'tuff-probe-cursor-agent',
        fallbackCommands: ['tuff-probe-agent'],
        envOverride: 'TUFF_CURSOR_CLI_PATH'
      })
    ).toBe('/custom/cursor-agent')
    expect(
      readLocalAiCliExecutableOverride({
        command: 'tuff-probe-agent',
        envOverride: 'TUFF_CURSOR_CLI_PATH'
      })
    ).toBe('/custom/cursor-agent')
    expect(
      readLocalAiCliExecutableOverride({ command: 'codex-acp', envOverride: 'TUFF_CODEX_ACP_PATH' })
    ).toBeUndefined()
  })

  it('resolves new ACP providers via envOverride, fallback commands, and legacy 4-key settings safely', async () => {
    const customAgy = await writeProgram(join(workDir, 'env-bins'), 'tuff-probe-agy', '1.5.15')
    process.env.TUFF_ANTIGRAVITY_CLI_PATH = customAgy
    const kiroFallback = await writeProgram(binDir, 'tuff-probe-kiro', 'kiro 1.9.0')
    const cursorFallback = await writeProgram(binDir, 'tuff-probe-agent', '2026.10.01-e373342')

    // Legacy 4-key settings missing the 5 new providers must never throw.
    const legacySettings = {
      enabled: true,
      defaultProvider: null,
      terminalFontFamily: '',
      providers: {
        pi: { enabled: true, executableOverride: '' },
        codex: { enabled: false, executableOverride: '' },
        claude: { enabled: false, executableOverride: '' },
        'oh-my-pi': { enabled: false, executableOverride: '' }
      }
    } as unknown as AppSetting['localAiCli']

    await expect(
      resolveLocalAiCliProviderStatus('antigravity', legacySettings)
    ).resolves.toMatchObject({
      id: 'antigravity',
      enabled: false,
      installed: true,
      executablePath: customAgy,
      version: '1.5.15'
    })
    await expect(resolveLocalAiCliProviderStatus('kiro', settings())).resolves.toMatchObject({
      id: 'kiro',
      installed: true,
      executablePath: kiroFallback,
      version: '1.9.0'
    })
    await expect(resolveLocalAiCliProviderStatus('cursor', settings())).resolves.toMatchObject({
      id: 'cursor',
      installed: true,
      executablePath: cursorFallback,
      version: '2026.10.01-e373342'
    })
  })
})
