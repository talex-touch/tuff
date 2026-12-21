import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Loads modules from `apps/core-app/src` at runtime.
 *
 * `apps/core-app/package.json` has no `"type": "module"`, so under plain `tsx` its `.ts` files load
 * as CommonJS and named exports reach an ES module only through the namespace's `default`; under
 * Vitest they are ES modules. This flattens both shapes so callers get the real exports either way
 * — the benchmark imports Tuff's actual code instead of copying it.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(HERE, '../../..')
export const CORE_APP_DIR = join(REPO_ROOT, 'apps/core-app')
export const CORE_APP_AI_DIR = join(CORE_APP_DIR, 'src/main/modules/ai')

export async function importCoreAppModule<T>(relativeToAiDir: string): Promise<T> {
  const mod = (await import(pathToFileURL(join(CORE_APP_AI_DIR, relativeToAiDir)).href)) as Record<string, unknown>
  const cjs = mod.default
  return (cjs && typeof cjs === 'object' ? { ...(cjs as Record<string, unknown>), ...mod } : mod) as T
}
