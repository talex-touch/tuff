import { execFile } from 'node:child_process'
import type { WindowAxExecOptions, WindowAxExecResult, WindowAxExecRunner } from './types'

export const DEFAULT_WINDOW_AX_MAX_BUFFER_BYTES = 512 * 1024
export const DEFAULT_WINDOW_AX_TIMEOUT_MS = 5_000
export const MAX_WINDOW_AX_TIMEOUT_MS = 15_000

function clampTimeout(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return DEFAULT_WINDOW_AX_TIMEOUT_MS
  return Math.min(Math.max(Math.trunc(timeoutMs), 250), MAX_WINDOW_AX_TIMEOUT_MS)
}

function clampMaxBuffer(maxBufferBytes: number | undefined): number {
  if (!Number.isFinite(maxBufferBytes) || !maxBufferBytes || maxBufferBytes <= 0) {
    return DEFAULT_WINDOW_AX_MAX_BUFFER_BYTES
  }
  return Math.min(Math.max(Math.trunc(maxBufferBytes), 8 * 1024), 1024 * 1024)
}

/**
 * Runs a fixed native helper binary via `execFile` with `shell: false`, bounded timeout,
 * bounded stdout/stderr buffer, and explicit `AbortSignal` termination.
 */
export function createExecFileRunner(): WindowAxExecRunner {
  return (
    executable: string,
    args: readonly string[],
    options: WindowAxExecOptions
  ): Promise<WindowAxExecResult> => {
    const timeout = clampTimeout(options.timeoutMs)
    const maxBuffer = clampMaxBuffer(options.maxBufferBytes)
    const signal = options.signal

    return new Promise<WindowAxExecResult>((resolve, reject) => {
      if (signal?.aborted) {
        reject(Object.assign(new Error('WINDOW_AX_EXEC_ABORTED'), { code: 'ABORT_ERR' }))
        return
      }

      const child = execFile(
        executable,
        [...args],
        {
          cwd: options.cwd,
          env: options.env ? { ...options.env } : undefined,
          timeout,
          maxBuffer,
          windowsHide: true,
          encoding: 'utf8'
        },
        (error, stdout, stderr) => {
          cleanupAbort()
          if (error) {
            reject(error)
            return
          }
          resolve({
            stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
            stderr: typeof stderr === 'string' ? stderr : String(stderr ?? '')
          })
        }
      )

      let killTimer: ReturnType<typeof setTimeout> | null = null
      const onAbort = (): void => {
        try {
          child.kill('SIGTERM')
        } catch {
          // Ignore already exited child.
        }
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // Ignore already exited child.
          }
        }, 500)
        killTimer.unref?.()
      }

      const cleanupAbort = (): void => {
        if (killTimer) {
          clearTimeout(killTimer)
          killTimer = null
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort)
        }
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }
}

export const defaultWindowAxExecRunner: WindowAxExecRunner = createExecFileRunner()
