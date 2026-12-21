import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

export const refactorCallbackToAbortSignal: BenchmarkTask = {
  id: 'refactor-callback-to-abortsignal',
  title: 'Migrate a callback loader API to AbortSignal-aware async functions',
  category: 'refactor',
  difficulty: 'hard',
  tags: ['async', 'abort-signal', 'api-migration', 'multi-file'],
  prompt: [
    'The settings loader in `src/loader.ts` / `src/settings.ts` still uses Node-style callbacks and',
    'cannot be cancelled: closing the window while a retry is pending keeps the process alive.',
    'Migrate it to promises with `AbortSignal` support:',
    '',
    '- `loadJson(path, options?: { signal?: AbortSignal }): Promise<unknown>` reads and parses a JSON file.',
    '- `loadWithRetry(path, options?: { attempts?: number; delayMs?: number; signal?: AbortSignal }): Promise<unknown>`',
    '  retries failed loads (defaults: 3 attempts, 200 ms apart) and rejects with the last error.',
    '- `loadSettings(path, options?: { attempts?: number; delayMs?: number; signal?: AbortSignal }): Promise<Settings>`',
    '  merges the file over `DEFAULT_SETTINGS`.',
    '- Cancellation: if the signal is already aborted, reject immediately without touching the',
    '  file system; if it aborts during a retry delay, reject right away, clear the pending timer',
    '  and make no further attempts. Abort rejections must have `error.name === "AbortError"`.',
    '- Old callers still need a callback form: add `src/legacy.ts` exporting',
    '  `loadSettingsCallback(path, callback)` (Node-style `(error, settings)`) built on the new API.',
    '- Update `src/main.ts` (`node src/main.ts <file>` prints the merged settings as JSON) to the new API.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('settings-loader'),
    'src/loader.ts': code`
      import { readFile } from 'node:fs'

      export type Callback<T> = (error: Error | null, value?: T) => void

      export function loadJson(path: string, callback: Callback<unknown>): void {
        readFile(path, 'utf8', (error, text) => {
          if (error) return callback(error)
          let parsed: unknown
          try {
            parsed = JSON.parse(text)
          } catch (parseError) {
            return callback(parseError as Error)
          }
          callback(null, parsed)
        })
      }

      export function loadWithRetry(
        path: string,
        attempts: number,
        delayMs: number,
        callback: Callback<unknown>
      ): void {
        loadJson(path, (error, value) => {
          if (!error) return callback(null, value)
          if (attempts <= 1) return callback(error)
          setTimeout(() => loadWithRetry(path, attempts - 1, delayMs, callback), delayMs)
        })
      }
    `,
    'src/settings.ts': code`
      import { loadWithRetry } from './loader.ts'

      export interface Settings {
        theme: string
        fontSize: number
        telemetry: boolean
      }

      export const DEFAULT_SETTINGS: Settings = { theme: 'light', fontSize: 14, telemetry: false }

      export function loadSettings(
        path: string,
        callback: (error: Error | null, settings?: Settings) => void
      ): void {
        loadWithRetry(path, 3, 200, (error, value) => {
          if (error) return callback(error)
          callback(null, { ...DEFAULT_SETTINGS, ...(value as Partial<Settings>) })
        })
      }
    `,
    'src/main.ts': code`
      import process from 'node:process'
      import { loadSettings } from './settings.ts'

      const file = process.argv[2] ?? 'settings.json'
      loadSettings(file, (error, settings) => {
        if (error) {
          console.error('failed to load settings: ' + error.message)
          process.exitCode = 1
          return
        }
        console.log(JSON.stringify(settings))
      })
    `,
  },
  verifier: nodeVerifier(code`
    import { mkdirSync, writeFileSync } from 'node:fs'

    // The verifier's working directory is private and removed after the run.
    const DIR = join(process.cwd(), 'abort-fixtures')
    mkdirSync(DIR, { recursive: true })
    const good = join(DIR, 'good.json')
    writeFileSync(good, JSON.stringify({ theme: 'dark', fontSize: 16 }))
    const broken = join(DIR, 'broken.json')
    writeFileSync(broken, '{ nope')
    const missing = join(DIR, 'missing.json')
    const within = (promise, ms) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('did not settle within ' + ms + 'ms')), ms)
        promise.then(
          (value) => { clearTimeout(timer); resolve({ ok: true, value }) },
          (error) => { clearTimeout(timer); resolve({ ok: false, error }) }
        )
      })

    check('loadJson returns a promise of the parsed file', async () => {
      const { loadJson } = await load('src/loader.ts')
      const result = loadJson(good)
      assert.equal(typeof (result && result.then), 'function', 'loadJson must return a promise')
      assert.deepEqual(await result, { theme: 'dark', fontSize: 16 })
      await assert.rejects(loadJson(broken), SyntaxError)
    })
    check('loadWithRetry retries and rejects with the last error', async () => {
      const { loadWithRetry } = await load('src/loader.ts')
      const late = join(DIR, 'late.json')
      setTimeout(() => writeFileSync(late, '{"ok":true}'), 100)
      assert.deepEqual(await loadWithRetry(late, { attempts: 4, delayMs: 300 }), { ok: true })
      await assert.rejects(loadWithRetry(missing, { attempts: 2, delayMs: 5 }), (error) => error.code === 'ENOENT')
    })
    check('an already-aborted signal rejects with AbortError before any read', async () => {
      const { loadJson, loadWithRetry } = await load('src/loader.ts')
      const { loadSettings } = await load('src/settings.ts')
      for (const call of [
        () => loadJson(missing, { signal: AbortSignal.abort() }),
        () => loadWithRetry(missing, { signal: AbortSignal.abort() }),
        () => loadSettings(missing, { signal: AbortSignal.abort() })
      ]) {
        const outcome = await within(Promise.resolve().then(call), 1000)
        assert.equal(outcome.ok, false)
        assert.equal(outcome.error && outcome.error.name, 'AbortError')
      }
    })
    check('aborting during a retry delay rejects promptly and clears the timer', async () => {
      const { loadWithRetry } = await load('src/loader.ts')
      const controller = new AbortController()
      const pending = loadWithRetry(missing, { attempts: 5, delayMs: 10000, signal: controller.signal })
      setTimeout(() => controller.abort(), 50)
      const outcome = await within(pending, 2000)
      assert.equal(outcome.ok, false)
      assert.equal(outcome.error && outcome.error.name, 'AbortError')
      await flush()
      const timers = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout')
      assert.equal(timers.length, 0, 'a retry timer is still pending after abort')
    })
    check('loadSettings resolves merged settings', async () => {
      const { loadSettings, DEFAULT_SETTINGS } = await load('src/settings.ts')
      const result = loadSettings(good, { attempts: 1 })
      assert.equal(typeof (result && result.then), 'function', 'loadSettings must return a promise')
      assert.deepEqual(await result, { ...DEFAULT_SETTINGS, theme: 'dark', fontSize: 16 })
    })
    check('legacy callback shim', async () => {
      assert.ok(exists('src/legacy.ts'), 'src/legacy.ts is missing')
      const { loadSettingsCallback } = await load('src/legacy.ts')
      const ok = await new Promise((resolve) => loadSettingsCallback(good, (error, settings) => resolve({ error, settings })))
      assert.equal(ok.error, null)
      assert.equal(ok.settings.theme, 'dark')
      const bad = await new Promise((resolve) => loadSettingsCallback(broken, (error, settings) => resolve({ error, settings })))
      assert.ok(bad.error instanceof Error)
    })
    check('src/main.ts prints merged settings', () => {
      const result = runNode(['src/main.ts', good])
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(JSON.parse(result.stdout.trim()), { theme: 'dark', fontSize: 16, telemetry: false })
    })
  `),
  oracleSolution: {
    files: {
      'src/loader.ts': code`
        import { readFile } from 'node:fs/promises'

        export interface LoadOptions {
          signal?: AbortSignal
        }

        export interface RetryOptions extends LoadOptions {
          attempts?: number
          delayMs?: number
        }

        function abortError(signal: AbortSignal): Error {
          const reason = signal.reason
          if (reason instanceof Error && reason.name === 'AbortError') return reason
          const error = new Error('The operation was aborted')
          error.name = 'AbortError'
          return error
        }

        export async function loadJson(path: string, options: LoadOptions = {}): Promise<unknown> {
          const { signal } = options
          if (signal?.aborted) throw abortError(signal)
          try {
            const text = await readFile(path, { encoding: 'utf8', signal })
            return JSON.parse(text)
          } catch (error) {
            if (signal?.aborted) throw abortError(signal)
            throw error
          }
        }

        function delay(ms: number, signal?: AbortSignal): Promise<void> {
          return new Promise((resolve, reject) => {
            if (signal?.aborted) {
              reject(abortError(signal))
              return
            }
            const onAbort = (): void => {
              clearTimeout(timer)
              reject(abortError(signal!))
            }
            const timer = setTimeout(() => {
              signal?.removeEventListener('abort', onAbort)
              resolve()
            }, ms)
            signal?.addEventListener('abort', onAbort, { once: true })
          })
        }

        export async function loadWithRetry(path: string, options: RetryOptions = {}): Promise<unknown> {
          const { attempts = 3, delayMs = 200, signal } = options
          let lastError: unknown
          for (let attempt = 1; attempt <= Math.max(1, attempts); attempt++) {
            if (signal?.aborted) throw abortError(signal)
            try {
              return await loadJson(path, { signal })
            } catch (error) {
              if (signal?.aborted) throw abortError(signal)
              lastError = error
            }
            if (attempt < attempts) await delay(delayMs, signal)
          }
          throw lastError
        }
      `,
      'src/settings.ts': code`
        import { loadWithRetry, type RetryOptions } from './loader.ts'

        export interface Settings {
          theme: string
          fontSize: number
          telemetry: boolean
        }

        export const DEFAULT_SETTINGS: Settings = { theme: 'light', fontSize: 14, telemetry: false }

        export async function loadSettings(path: string, options: RetryOptions = {}): Promise<Settings> {
          const value = await loadWithRetry(path, options)
          return { ...DEFAULT_SETTINGS, ...(value as Partial<Settings>) }
        }
      `,
      'src/legacy.ts': code`
        import { loadSettings, type Settings } from './settings.ts'

        export function loadSettingsCallback(
          path: string,
          callback: (error: Error | null, settings?: Settings) => void
        ): void {
          loadSettings(path).then(
            (settings) => callback(null, settings),
            (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)))
          )
        }
      `,
      'src/main.ts': code`
        import process from 'node:process'
        import { loadSettings } from './settings.ts'

        const file = process.argv[2] ?? 'settings.json'
        try {
          console.log(JSON.stringify(await loadSettings(file)))
        } catch (error) {
          console.error('failed to load settings: ' + (error as Error).message)
          process.exitCode = 1
        }
      `,
    },
  },
}
