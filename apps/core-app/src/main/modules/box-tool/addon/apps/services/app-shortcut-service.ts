import type { DbUtils } from '../../../../../db/utils'
import type {
  AppShortcutBindResult as ShortcutBindVerdict,
  AppShortcutHolder
} from '../../../../global-shortcon'
import { eq } from 'drizzle-orm'
import { getLogger } from '@talex-touch/utils/common/logger'
import { scheduleDbWrite } from '../../../../../db/db-write'
import { config as configSchema } from '../../../../../db/schema'
import {
  APP_INDEX_PERSISTENCE_LABELS,
  type AppIndexPersistencePort
} from './app-index-persistence-service'

/**
 * Resolved on demand rather than imported at module scope.
 *
 * `global-shortcon` pulls in Electron's `ipcMain` through the transport, and a static import here
 * drags that into every module graph that reaches AppProvider — including its unit tests, which
 * mock `electron` without `ipcMain` and died on import alone. The shortcut module is only needed
 * when a binding is actually touched.
 */
async function resolveShortcutModule(): Promise<AppShortcutModule> {
  const module = await import('../../../../global-shortcon')
  return module.shortcutModule
}

/** The slice of the shortcut module this service drives, named so a helper can take one. */
export interface AppShortcutModule {
  getShortcutAccelerator(id: string): string | null
  setAppShortcut(
    id: string,
    accelerator: string,
    callback: () => void,
    options?: { force?: boolean }
  ): ShortcutBindVerdict
  removeAppShortcut(id: string): boolean
}

/**
 * What came of a rebind. The three failures are kept apart because they leave the user in
 * different places: a refused accelerator never took hold, while a failed write is a live binding
 * that will not survive the restart.
 *
 * `holders` names the shortcuts that held the key when the bind was refused — empty when nothing
 * in this app did and the OS turned the key down instead. A surface asks the user with them, then
 * writes again with `force`.
 */
export interface AppShortcutBindOutcome {
  outcome: 'bound' | 'conflict' | 'persist-failed'
  holders?: AppShortcutHolder[]
}
const log = getLogger('app-shortcut')

/**
 * Stores the path each app shortcut launches.
 *
 * The shortcut store already persists accelerators, but it holds no idea what a shortcut *does* —
 * `registerMainShortcut` takes a live callback, which cannot be serialized. So the accelerator
 * survives a restart and the callback does not, and the binding has to be rebuilt at startup from
 * this map.
 */
const APP_SHORTCUTS_CONFIG_KEY = 'app_provider_shortcuts'

/** Namespaced so a binding can never collide with a built-in shortcut id. */
const SHORTCUT_ID_PREFIX = 'app-launch:'

export interface AppShortcutServiceOptions {
  getDbUtils: () => DbUtils | null
  setConfigValue?: AppIndexPersistencePort['setConfigValue']
  /**
   * What pressing the bound key does. Named for the key rather than for a launch: a press summons
   * the application when it is elsewhere, and puts it away when it is already in front.
   */
  press: (path: string) => Promise<void>
}

export class AppShortcutService {
  /** App path keyed by shortcut id. Mirrors what is persisted under the config key. */
  private bindings: Record<string, string> = {}

  constructor(private readonly options: AppShortcutServiceOptions) {}

  /**
   * Rebuilds every stored binding's callback.
   *
   * Runs at startup: without it the accelerators are still registered with the OS from the
   * shortcut store but resolve to no callback, so the key does nothing.
   */
  async restore(): Promise<void> {
    await this.load()
    if (Object.keys(this.bindings).length === 0) return

    const shortcutModule = await resolveShortcutModule()
    for (const [shortcutId, path] of Object.entries(this.bindings)) {
      const accelerator = shortcutModule.getShortcutAccelerator(shortcutId)
      if (!accelerator) {
        // The accelerator was removed from the shortcut store; the binding is orphaned.
        delete this.bindings[shortcutId]
        continue
      }
      shortcutModule.setAppShortcut(shortcutId, accelerator, () => this.pressBinding(path))
    }
  }

  async get(path: string): Promise<string | null> {
    const shortcutModule = await resolveShortcutModule()
    return shortcutModule.getShortcutAccelerator(toShortcutId(path))
  }

  /**
   * Stored accelerators for a whole list, so a caller that needs presence per row does not await
   * one round trip per application. Reads the same store {@link get} reads, so a row and the detail
   * panel can never disagree about whether a binding exists.
   */
  async getAccelerators(paths: string[]): Promise<Map<string, string | null>> {
    if (paths.length === 0) return new Map()

    const shortcutModule = await resolveShortcutModule()
    return new Map(
      paths.map((path) => [path, shortcutModule.getShortcutAccelerator(toShortcutId(path))])
    )
  }

  /**
   * Binds a key to an application.
   *
   * `force` writes a key another binding already holds, which the caller may only pass after
   * asking the user — the refusal in the other case is what the question is asked about.
   */
  async set(
    path: string,
    accelerator: string,
    options?: { force?: boolean }
  ): Promise<AppShortcutBindOutcome> {
    const shortcutModule = await resolveShortcutModule()
    const shortcutId = toShortcutId(path)
    // Snapshot before the rebind: `setAppShortcut` overwrites the accelerator in the shortcut
    // store, so this is the last moment the binding being replaced is still readable.
    const previousAccelerator = shortcutModule.getShortcutAccelerator(shortcutId)
    const previousPath = this.bindings[shortcutId]

    const verdict = shortcutModule.setAppShortcut(
      shortcutId,
      accelerator,
      () => this.pressBinding(path),
      options
    )
    if (!verdict.ok) {
      // A refusal wrote nothing — `setAppShortcut` leaves the previous binding exactly as it was,
      // so the store must not be touched again here: removing it would discard the accelerator the
      // user had before this failed rebind. An `unavailable` verdict is the OS turning the key
      // down rather than a binding holding it, which is why it names no holder.
      return {
        outcome: 'conflict',
        holders: verdict.reason === 'conflict' ? verdict.holders : []
      }
    }
    this.bindings[shortcutId] = path
    if (await this.save()) return { outcome: 'bound' }

    this.restoreBinding(shortcutModule, shortcutId, previousAccelerator, previousPath)
    return { outcome: 'persist-failed' }
  }

  async remove(path: string): Promise<boolean> {
    const shortcutModule = await resolveShortcutModule()
    const shortcutId = toShortcutId(path)
    // Same snapshot, for the same reason: the clearing below deletes what a rollback needs.
    const clearedAccelerator = shortcutModule.getShortcutAccelerator(shortcutId)
    const previousPath = this.bindings[shortcutId]

    shortcutModule.removeAppShortcut(shortcutId)
    delete this.bindings[shortcutId]
    if (await this.save()) return true

    this.restoreBinding(shortcutModule, shortcutId, clearedAccelerator, previousPath)
    return false
  }

  /**
   * Puts the OS binding and the in-memory map back the way they were before a mutation whose
   * persist failed.
   *
   * A binding is the pair, not either half: the shortcut store keeps the accelerator and the OS
   * keeps the key, so a map that failed to persist leaves the two out of step — the shortcut is
   * live for this session and silently dead (set) or silently resurrected (removed) after a
   * restart.
   */
  private restoreBinding(
    shortcutModule: AppShortcutModule,
    shortcutId: string,
    accelerator: string | null,
    path: string | undefined
  ): void {
    if (path === undefined) delete this.bindings[shortcutId]
    else this.bindings[shortcutId] = path

    if (!accelerator || path === undefined) {
      shortcutModule.removeAppShortcut(shortcutId)
      return
    }
    shortcutModule.setAppShortcut(shortcutId, accelerator, () => this.pressBinding(path))
  }

  /**
   * The callback the OS invokes for a bound key.
   *
   * Returned rather than dropped so one press can be awaited; the failure is logged here because
   * nothing else is left holding the promise, and a press that raises silently would read as a key
   * that does nothing.
   */
  private pressBinding(path: string): Promise<void> {
    return this.options.press(path).catch((error) => {
      log.warn('App shortcut press failed', { error, meta: { path } })
    })
  }

  private async load(): Promise<void> {
    const dbUtils = this.options.getDbUtils()
    if (!dbUtils) return
    try {
      const [row] = await dbUtils
        .getDb()
        .select({ value: configSchema.value })
        .from(configSchema)
        .where(eq(configSchema.key, APP_SHORTCUTS_CONFIG_KEY))
        .limit(1)
      if (!row?.value) return

      const parsed: unknown = JSON.parse(row.value)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return

      const restored: Record<string, string> = {}
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === 'string' && value) restored[key] = value
      }
      this.bindings = restored
    } catch (error) {
      log.warn('Failed to load app shortcut bindings', { error })
    }
  }

  /**
   * Writes the map as it will be held.
   *
   * False rather than a swallowed log: the accelerator is already live with the OS and in the
   * shortcut store, so a caller that cannot tell a failed write from a successful one reports a
   * binding the next restart will not rebuild.
   */
  private async save(): Promise<boolean> {
    const dbUtils = this.options.getDbUtils()
    if (!dbUtils) return false
    try {
      const value = JSON.stringify(this.bindings)
      if (this.options.setConfigValue) {
        return await this.options.setConfigValue(APP_SHORTCUTS_CONFIG_KEY, value, {
          priority: 'interactive',
          label: APP_INDEX_PERSISTENCE_LABELS.shortcutSave
        })
      }
      const db = dbUtils.getDb()
      await scheduleDbWrite(
        APP_INDEX_PERSISTENCE_LABELS.shortcutSave,
        async () => {
          await db
            .insert(configSchema)
            .values({ key: APP_SHORTCUTS_CONFIG_KEY, value })
            .onConflictDoUpdate({ target: configSchema.key, set: { value } })
        },
        { priority: 'interactive' }
      )
      return true
    } catch (error) {
      log.error('Failed to persist app shortcut bindings', { error })
      return false
    }
  }
}

/**
 * The shortcut id for an application path.
 *
 * Keyed by path rather than by catalog item id: the id is derived from identity columns that a
 * rescan can revise, and a binding whose id drifts silently stops matching its stored accelerator.
 */
export function toShortcutId(path: string): string {
  return `${SHORTCUT_ID_PREFIX}${path}`
}
