import type {
  BenchmarkTask,
  DiffStats,
  ExecOptions,
  ExecResult,
  SandboxContext,
  VerifierResult,
} from './types'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { devNull, homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'

/**
 * One isolated temp git repository per trial.
 *
 * Lifecycle: `mkdtemp` → `git init` → write the task fixture → initial commit (fixed author and
 * date, so the same fixture always yields the same commit id) → the adapter runs inside `repoDir`
 * → the hidden verifier is materialised in a *separate* temp directory and run against the final
 * state → `diffStats()` → `cleanup()` removes both directories. `withSandbox` guarantees the
 * cleanup in a `finally`, whatever the adapter or verifier did.
 */

const SANDBOX_PREFIX = 'tuff-harness-'
const VERIFIER_PREFIX = 'tuff-harness-verify-'
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024
const DEFAULT_VERIFIER_TIMEOUT_MS = 60_000
const FAILURE_SUMMARY_LIMIT = 400

/** Git without the user's global/system config: no hooks, no signing, no templates. */
const GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: devNull,
  GIT_AUTHOR_NAME: 'Tuff Harness Bench',
  GIT_AUTHOR_EMAIL: 'bench@tuff.invalid',
  GIT_COMMITTER_NAME: 'Tuff Harness Bench',
  GIT_COMMITTER_EMAIL: 'bench@tuff.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  GIT_TERMINAL_PROMPT: '0',
}

function appendCapped(current: string, chunk: string, limit: number): string {
  if (current.length >= limit)
    return current
  const next = current + chunk
  return next.length > limit ? next.slice(0, limit) : next
}

/**
 * Runs a command without a shell. On timeout the whole process group is killed (POSIX), so a
 * verifier that spawned its own children leaves nothing behind.
 */
export function execCommand(
  command: string,
  args: readonly string[],
  options: ExecOptions = {},
): Promise<ExecResult> {
  const started = performance.now()
  const limit = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  const executable = command === 'node' ? process.execPath : command
  return new Promise((resolvePromise) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const useGroup = process.platform !== 'win32'
    const child = spawn(executable, [...args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env } as NodeJS.ProcessEnv,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      detached: useGroup,
      shell: false,
    })
    const kill = (): void => {
      try {
        if (useGroup && child.pid)
          process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      }
      catch {
        // Already gone.
      }
    }
    const timer
      = options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            kill()
          }, options.timeoutMs)
        : null
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout = appendCapped(stdout, chunk, limit)
    })
    child.stderr?.on('data', (chunk: string) => {
      stderr = appendCapped(stderr, chunk, limit)
    })
    if (options.input !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined)
      child.stdin.end(options.input)
    }
    const finish = (exitCode: number | null, signal: string | null): void => {
      if (settled)
        return
      settled = true
      if (timer)
        clearTimeout(timer)
      // A detached group may still hold grandchildren after the leader exits on timeout.
      if (timedOut)
        kill()
      resolvePromise({
        exitCode,
        signal,
        stdout,
        stderr,
        timedOut,
        durationMs: performance.now() - started,
      })
    }
    child.on('error', (error) => {
      stderr = appendCapped(stderr, String(error.message), limit)
      finish(null, null)
    })
    child.on('close', (code, signal) => finish(code, signal))
  })
}

async function git(repoDir: string, args: readonly string[]): Promise<ExecResult> {
  const result = await execCommand(
    'git',
    ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
    { cwd: repoDir, env: GIT_ENV, timeoutMs: 30_000 },
  )
  if (result.exitCode !== 0) {
    throw new Error(`git ${args[0]} failed (${result.exitCode}): ${result.stderr.trim().slice(0, 300)}`)
  }
  return result
}

function assertRelativeFixturePath(path: string): void {
  if (!path || isAbsolute(path) || path.split(/[\\/]/).includes('..')) {
    throw new Error(`Fixture path must be repository-relative: ${JSON.stringify(path)}`)
  }
}

async function writeTree(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    assertRelativeFixturePath(path)
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content, 'utf8')
  }
}

function substitute(arg: string, values: Readonly<Record<string, string>>): string {
  return arg.replace(/\{(repo|verifierDir|logsDir)\}/g, (_, key: string) => values[key] ?? '')
}

function parseReward(text: string): number | null {
  const value = Number.parseFloat(text.trim())
  if (!Number.isFinite(value))
    return null
  return Math.min(1, Math.max(0, value))
}

function summarizeFailure(output: string): string | undefined {
  const lines = output
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  const failing = lines.filter(line => /^not ok\b/i.test(line) || /error/i.test(line))
  const picked = (failing.length ? failing : lines.slice(-3)).join(' | ')
  if (!picked)
    return undefined
  return picked.length > FAILURE_SUMMARY_LIMIT
    ? `${picked.slice(0, FAILURE_SUMMARY_LIMIT - 1)}…`
    : picked
}

export interface SandboxOptions {
  /** Parent directory for the temp dirs (default `os.tmpdir()`). */
  tmpRoot?: string
}

export class Sandbox implements SandboxContext {
  readonly task: BenchmarkTask
  readonly root: string
  readonly repoDir: string
  readonly initialCommit: string
  private readonly redactions: Array<[string, string]>
  private readonly tmpRoot: string
  private cleaned = false

  private constructor(
    task: BenchmarkTask,
    root: string,
    initialCommit: string,
    redactions: Array<[string, string]>,
    tmpRoot: string,
  ) {
    this.task = task
    this.root = root
    this.repoDir = join(root, 'repo')
    this.initialCommit = initialCommit
    this.redactions = redactions
    this.tmpRoot = tmpRoot
  }

  static async create(task: BenchmarkTask, options: SandboxOptions = {}): Promise<Sandbox> {
    const tmpRoot = options.tmpRoot ?? tmpdir()
    const created = await mkdtemp(join(tmpRoot, SANDBOX_PREFIX))
    try {
      const root = await realpath(created)
      const repoDir = join(root, 'repo')
      await mkdir(repoDir)
      await git(repoDir, ['init', '--quiet'])
      await writeTree(repoDir, task.files)
      await git(repoDir, ['add', '-A'])
      await git(repoDir, ['commit', '--quiet', '--no-verify', '-m', `fixture: ${task.id}`])
      const head = await git(repoDir, ['rev-parse', 'HEAD'])
      const redactions: Array<[string, string]> = [
        [root, '<sandbox>'],
        [created, '<sandbox>'],
      ]
      const home = homedir()
      if (home && home !== '/')
        redactions.push([home, '~'])
      return new Sandbox(task, root, head.stdout.trim(), redactions, tmpRoot)
    }
    catch (error) {
      await rm(created, { recursive: true, force: true })
      throw error
    }
  }

  resolveInRepo(path: string): string {
    const target = isAbsolute(path) ? resolve(path) : resolve(this.repoDir, path)
    const rel = relative(this.repoDir, target)
    if (rel === '')
      return target
    if (rel.startsWith('..') || isAbsolute(rel) || rel.split(sep)[0] === '.git') {
      throw new Error(`PATH_OUTSIDE_SANDBOX: ${this.redact(path)}`)
    }
    return target
  }

  exec(command: string, args: readonly string[], options: ExecOptions = {}): Promise<ExecResult> {
    return execCommand(command, args, { cwd: this.repoDir, ...options })
  }

  async readFile(relativePath: string): Promise<string> {
    return await readFile(this.resolveInRepo(relativePath), 'utf8')
  }

  async writeFile(relativePath: string, content: string): Promise<void> {
    const target = this.resolveInRepo(relativePath)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content, 'utf8')
  }

  async removeFile(relativePath: string): Promise<void> {
    await rm(this.resolveInRepo(relativePath), { force: true, recursive: true })
  }

  redact(text: string): string {
    let out = text
    for (const [needle, replacement] of this.redactions) {
      if (needle)
        out = out.split(needle).join(replacement)
    }
    return out
      .replace(/~\/[^\s'":)]+/g, '<path>')
      .replace(/\/(?:Users|home|private\/var|var\/folders|tmp)\/[^\s'":)]+/g, '<path>')
  }

  /** Applies the task's reference solution: the oracle mock harnesses and the suite self-test use it. */
  async applyOracle(): Promise<void> {
    await applyOracleSolution(this)
  }

  /**
   * Runs the hidden verifier against the repository as the agent left it. The verifier files are
   * written only now, into a separate temp directory, and that directory is removed afterwards.
   */
  async verify(): Promise<VerifierResult> {
    const spec = this.task.verifier
    const verifierDir = await realpath(await mkdtemp(join(this.tmpRoot, VERIFIER_PREFIX)))
    try {
      const logsDir = join(verifierDir, 'logs')
      await mkdir(logsDir, { recursive: true })
      await writeTree(verifierDir, spec.files)
      const values = { repo: this.repoDir, verifierDir, logsDir }
      const [command, ...args] = spec.command.map(arg => substitute(arg, values))
      if (!command)
        throw new Error(`Task ${this.task.id} has an empty verifier command`)
      const result = await execCommand(command, args, {
        cwd: verifierDir,
        env: { TUFF_BENCH_REPO: this.repoDir, HARBOR_VERIFIER_LOGS_DIR: logsDir, NODE_NO_WARNINGS: '1' },
        timeoutMs: spec.timeoutMs ?? DEFAULT_VERIFIER_TIMEOUT_MS,
      })
      let reward: number | null = null
      if (spec.rewardFile) {
        try {
          reward = parseReward(await readFile(join(logsDir, spec.rewardFile), 'utf8'))
        }
        catch {
          reward = null
        }
      }
      if (reward === null)
        reward = result.exitCode === 0 && !result.timedOut ? 1 : 0
      const passed = !result.timedOut && reward >= 1
      const failureSummary = passed
        ? undefined
        : summarizeFailure(
            this.redact(`${result.stdout}\n${result.stderr}`.split(verifierDir).join('<verifier>')),
          )
      return {
        passed,
        reward,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        durationMs: result.durationMs,
        ...(failureSummary ? { failureSummary } : {}),
      }
    }
    finally {
      await rm(verifierDir, { recursive: true, force: true })
    }
  }

  /** What the agent changed relative to the fixture commit, untracked files included. */
  async diffStats(): Promise<DiffStats> {
    await git(this.repoDir, ['add', '-A'])
    const numstat = await git(this.repoDir, ['diff', '--cached', '--numstat', this.initialCommit])
    let insertions = 0
    let deletions = 0
    const files: string[] = []
    for (const line of numstat.stdout.split('\n')) {
      if (!line.trim())
        continue
      const [added, removed, ...rest] = line.split('\t')
      files.push(rest.join('\t'))
      insertions += Number.parseInt(added ?? '', 10) || 0
      deletions += Number.parseInt(removed ?? '', 10) || 0
    }
    return { filesChanged: files.length, insertions, deletions, files }
  }

  get isCleaned(): boolean {
    return this.cleaned
  }

  async cleanup(): Promise<void> {
    if (this.cleaned)
      return
    this.cleaned = true
    await rm(this.root, { recursive: true, force: true, maxRetries: 3 })
  }
}

/** Writes/deletes the oracle files, then runs the oracle shell script (if any) in the repo. */
export async function applyOracleSolution(sandbox: SandboxContext): Promise<void> {
  const solution = sandbox.task.oracleSolution
  for (const [path, content] of Object.entries(solution.files ?? {})) {
    if (content === null)
      await sandbox.removeFile(path)
    else await sandbox.writeFile(path, content)
  }
  if (solution.shell) {
    const result = await sandbox.exec('bash', ['-e', '-c', solution.shell], {
      timeoutMs: 60_000,
      env: { TUFF_BENCH_REPO: sandbox.repoDir },
    })
    if (result.exitCode !== 0) {
      throw new Error(`ORACLE_SHELL_FAILED: ${sandbox.redact(result.stderr.trim()).slice(0, 300)}`)
    }
  }
}

export function createSandbox(task: BenchmarkTask, options?: SandboxOptions): Promise<Sandbox> {
  return Sandbox.create(task, options)
}

/** Creates a sandbox, runs `fn`, and removes the sandbox whatever happened. */
export async function withSandbox<T>(
  task: BenchmarkTask,
  fn: (sandbox: Sandbox) => Promise<T>,
  options?: SandboxOptions,
): Promise<T> {
  const sandbox = await Sandbox.create(task, options)
  try {
    return await fn(sandbox)
  }
  finally {
    await sandbox.cleanup()
  }
}
