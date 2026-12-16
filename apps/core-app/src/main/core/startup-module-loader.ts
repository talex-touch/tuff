export interface StartupModuleLike {
  name?: string | symbol
}

export interface StartupModuleLoadMetric {
  name: string
  loadTime: number
  order: number
}

export type StartupTier = 0 | 1 | 2 | 3

export interface LazyTier3ModuleSpec<T extends StartupModuleLike = StartupModuleLike> {
  readonly id: string
  readonly loader: () => Promise<T>
  readonly optional?: boolean
  readonly triggerOnMainWindow?: boolean
}

interface StartupModuleLoaderOptions<T extends StartupModuleLike> {
  modules: readonly T[]
  loadModule: (module: T) => Promise<boolean>
  optionalModules?: ReadonlySet<T>
  shouldSkip?: (module: T, index: number) => boolean
  onLoaded?: (module: T, metric: StartupModuleLoadMetric) => void | Promise<void>
  onOptionalModuleLoadFailed?: (module: T, metric: StartupModuleLoadMetric) => void | Promise<void>
  now?: () => number
}

export function resolveStartupModuleName(module: StartupModuleLike, fallbackIndex: number): string {
  return typeof module.name === 'string'
    ? module.name
    : typeof module.name === 'symbol'
      ? module.name.toString()
      : `Module${fallbackIndex}`
}

export async function loadStartupModules<T extends StartupModuleLike>(
  options: StartupModuleLoaderOptions<T>
): Promise<StartupModuleLoadMetric[]> {
  const now = options.now ?? Date.now
  const metrics: StartupModuleLoadMetric[] = []
  const optionalModules = options.optionalModules

  for (let i = 0; i < options.modules.length; i++) {
    const module = options.modules[i]
    if (options.shouldSkip?.(module, i)) {
      continue
    }

    const startedAt = now()
    const loaded = await options.loadModule(module)
    const loadTime = now() - startedAt
    const moduleName = resolveStartupModuleName(module, i)

    if (!loaded) {
      if (optionalModules?.has(module)) {
        const metric: StartupModuleLoadMetric = {
          name: moduleName,
          loadTime,
          order: i
        }
        await options.onOptionalModuleLoadFailed?.(module, metric)
        continue
      }
      throw new Error(`Required module failed to load: ${moduleName}`)
    }

    const metric: StartupModuleLoadMetric = {
      name: moduleName,
      loadTime,
      order: i
    }
    metrics.push(metric)
    await options.onLoaded?.(module, metric)
  }

  return metrics
}

/**
 * Executes independent Tier-0 bootstrap tasks concurrently.
 */
export async function runTier0Parallel<T extends readonly (() => unknown)[]>(
  tasks: T
): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  return (await Promise.all(tasks.map((task) => Promise.resolve(task())))) as {
    [K in keyof T]: Awaited<ReturnType<T[K]>>
  }
}

export interface Tier3ModuleRegistryOptions<T extends StartupModuleLike> {
  specs: readonly LazyTier3ModuleSpec<T>[]
  loadModule: (module: T, spec: LazyTier3ModuleSpec<T>) => Promise<boolean>
  onLoaded?: (
    module: T,
    metric: StartupModuleLoadMetric,
    spec: LazyTier3ModuleSpec<T>
  ) => void | Promise<void>
  onOptionalModuleLoadFailed?: (
    spec: LazyTier3ModuleSpec<T>,
    error?: unknown
  ) => void | Promise<void>
  now?: () => number
}

/**
 * Tier-3 dynamic `import()` on-demand module loader.
 *
 * Modules registered here are excluded from static main-bundle evaluation and are loaded only
 * when demanded (e.g. MainWindow reveal, user-enabled feature setting, or direct IPC trigger),
 * with per-module deduplication across concurrent callers.
 */
export class Tier3LazyModuleLoader<T extends StartupModuleLike = StartupModuleLike> {
  private readonly specById = new Map<string, LazyTier3ModuleSpec<T>>()
  private readonly loadedModules = new Map<string, T>()
  private readonly inflightLoads = new Map<string, Promise<T | null>>()
  private readonly orderById = new Map<string, number>()

  constructor(private readonly options: Tier3ModuleRegistryOptions<T>) {
    options.specs.forEach((spec, index) => {
      this.specById.set(spec.id, spec)
      this.orderById.set(spec.id, index)
    })
  }

  public isLoaded(id: string): boolean {
    return this.loadedModules.has(id)
  }

  public getLoaded(id: string): T | undefined {
    return this.loadedModules.get(id)
  }

  public listIds(): string[] {
    return Array.from(this.specById.keys())
  }

  public async ensureLoaded(id: string): Promise<T | null> {
    const existing = this.loadedModules.get(id)
    if (existing) return existing

    const inflight = this.inflightLoads.get(id)
    if (inflight) return inflight

    const spec = this.specById.get(id)
    if (!spec) return null

    const now = this.options.now ?? Date.now
    const order = this.orderById.get(id) ?? 0

    const task = (async (): Promise<T | null> => {
      const startedAt = now()
      try {
        const mod = await spec.loader()
        const ok = await this.options.loadModule(mod, spec)
        const loadTime = now() - startedAt
        if (!ok) {
          if (spec.optional !== false) {
            await this.options.onOptionalModuleLoadFailed?.(spec)
            return null
          }
          throw new Error(`Tier-3 module failed to load: ${spec.id}`)
        }
        this.loadedModules.set(id, mod)
        const metric: StartupModuleLoadMetric = {
          name: resolveStartupModuleName(mod, order),
          loadTime,
          order
        }
        await this.options.onLoaded?.(mod, metric, spec)
        return mod
      } catch (error) {
        if (spec.optional !== false) {
          await this.options.onOptionalModuleLoadFailed?.(spec, error)
          return null
        }
        throw error
      } finally {
        this.inflightLoads.delete(id)
      }
    })()

    this.inflightLoads.set(id, task)
    return task
  }

  public async ensureMainWindowModules(): Promise<void> {
    const mainWindowSpecs = this.options.specs.filter((spec) => spec.triggerOnMainWindow !== false)
    for (const spec of mainWindowSpecs) {
      await this.ensureLoaded(spec.id)
    }
  }
}
