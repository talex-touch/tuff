import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'
import { BoundedRedactingCollector } from './redactor'
import {
  SecretVaultError,
  SecretVaultErrorCode,
  VAULT_DEFAULT_RUN_TIMEOUT_MS,
  VAULT_MAX_RUN_TIMEOUT_MS,
  VAULT_OUTPUT_MAX_BYTES,
  type VaultRunOutput
} from './types'

export interface BlindRunnerOptions {
  argv: readonly string[]
  cwd: string
  resolvedBindings: Readonly<Record<string, string>>
  timeoutMs?: number
  killGraceMs?: number
  maxOutputBytes?: number
  baseEnv?: NodeJS.ProcessEnv
  signal?: AbortSignal
}

const DEFAULT_KILL_GRACE_MS = 3_000
const MIN_TIMEOUT_MS = 50

function terminateProcessTree(pid: number | undefined, sig: NodeJS.Signals): void {
  if (!pid || pid <= 0) return
  try {
    if (process.platform !== 'win32') {
      // Negative PID targets the entire detached process group so child/grandchild
      // processes holding injected secrets cannot survive as orphans.
      process.kill(-pid, sig)
    } else {
      process.kill(pid, sig)
    }
  } catch {
    try {
      process.kill(pid, sig)
    } catch {
      // Process already exited.
    }
  }
}

/**
 * Validates command `argv` and `cwd` up front before any user authorization prompt,
 * lease grant, or ephemeral secret consumption occurs.
 */
export function validateBlindCommandInput(
  argv: unknown,
  cwd: unknown
): { argv: string[]; cwd: string } {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      'Command argv must be a non-empty string array'
    )
  }

  const normalizedArgv: string[] = []
  for (const part of argv) {
    if (typeof part !== 'string' || part.includes('\0')) {
      throw new SecretVaultError(
        SecretVaultErrorCode.InvalidInput,
        'Command argv must contain valid strings without NUL bytes'
      )
    }
    normalizedArgv.push(part)
  }

  const executable = normalizedArgv[0]?.trim()
  if (!executable) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      'Command executable (argv[0]) must be non-empty'
    )
  }

  if (typeof cwd !== 'string' || cwd.includes('\0') || !path.isAbsolute(cwd)) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      'Command cwd must be an absolute path'
    )
  }

  return { argv: normalizedArgv, cwd }
}

/**
 * Executes a child process with `shell: false`, minimal injected environment
 * bindings, process-group SIGTERM -> SIGKILL cleanup on timeout/abort, and
 * cross-chunk streaming redaction applied BEFORE 64 KiB truncation.
 */
export async function runBlindCommand(options: BlindRunnerOptions): Promise<VaultRunOutput> {
  const { argv: normalizedArgv, cwd: validatedCwd } = validateBlindCommandInput(
    options.argv,
    options.cwd
  )
  const executable = normalizedArgv[0]!

  const timeoutMs = Math.min(
    VAULT_MAX_RUN_TIMEOUT_MS,
    Math.max(
      MIN_TIMEOUT_MS,
      typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
        ? Math.floor(options.timeoutMs)
        : VAULT_DEFAULT_RUN_TIMEOUT_MS
    )
  )
  const killGraceMs = Math.max(
    20,
    typeof options.killGraceMs === 'number' && Number.isFinite(options.killGraceMs)
      ? Math.floor(options.killGraceMs)
      : DEFAULT_KILL_GRACE_MS
  )
  const maxOutputBytes = options.maxOutputBytes ?? VAULT_OUTPUT_MAX_BYTES

  const secretValues = Object.values(options.resolvedBindings)
  const stdoutCollector = new BoundedRedactingCollector(secretValues, maxOutputBytes)
  const stderrCollector = new BoundedRedactingCollector(secretValues, maxOutputBytes)
  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')

  if (options.signal?.aborted) {
    return {
      exitCode: null,
      signal: 'SIGTERM',
      stdout: '',
      stderr: '',
      redactedCount: 0,
      truncated: false
    }
  }

  const childEnv: NodeJS.ProcessEnv = {
    ...(options.baseEnv ?? process.env),
    ...options.resolvedBindings
  }

  return await new Promise<VaultRunOutput>((resolve, reject) => {
    let settled = false
    let timedOut = false
    let killTimer: ReturnType<typeof setTimeout> | null = null
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null
    let terminationStarted = false

    const child = spawn(executable, normalizedArgv.slice(1), {
      shell: false,
      cwd: validatedCwd,
      env: childEnv,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    })

    const startTermination = (): void => {
      if (terminationStarted) return
      terminationStarted = true
      terminateProcessTree(child.pid, 'SIGTERM')
      killTimer = setTimeout(() => {
        terminateProcessTree(child.pid, 'SIGKILL')
      }, killGraceMs)
      killTimer.unref?.()
    }

    const onAbort = (): void => {
      startTermination()
    }

    const cleanup = (): void => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
      options.signal?.removeEventListener('abort', onAbort)
    }

    const finalize = (exitCode: number | null, exitSignal: NodeJS.Signals | null): void => {
      if (settled) return
      settled = true
      cleanup()
      const restOut = stdoutDecoder.end()
      if (restOut) stdoutCollector.write(restOut)
      const restErr = stderrDecoder.end()
      if (restErr) stderrCollector.write(restErr)

      const stdout = stdoutCollector.finish()
      const stderr = stderrCollector.finish()
      resolve({
        exitCode,
        signal: exitSignal,
        stdout: stdout.text,
        stderr: stderr.text,
        redactedCount: stdout.redactedCount + stderr.redactedCount,
        truncated: stdout.truncated || stderr.truncated,
        ...(timedOut ? { timedOut: true } : {})
      })
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutCollector.write(stdoutDecoder.write(chunk))
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrCollector.write(stderrDecoder.write(chunk))
    })

    child.once('error', (error: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      cleanup()
      reject(
        new SecretVaultError(
          SecretVaultErrorCode.InvalidInput,
          `Failed to spawn command: ${error.code || 'SPAWN_ERROR'}`
        )
      )
    })

    child.once('close', (code, exitSignal) => {
      finalize(code, exitSignal)
    })

    timeoutTimer = setTimeout(() => {
      timedOut = true
      startTermination()
    }, timeoutMs)
    timeoutTimer.unref?.()

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true })
      if (options.signal.aborted) {
        onAbort()
      }
    }
  })
}
