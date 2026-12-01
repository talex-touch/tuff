import type {
  AppIndexEntryMutationResult,
  AppIndexLaunchResult,
  AppIndexManagedEntry,
  AppIndexSummariesResult,
  AppIndexUsageResult
} from '@talex-touch/utils/transport/events/types'
import type { DbUtils } from '../../../../../db/utils'
import { files as filesSchema } from '../../../../../db/schema'
import type { UsageEntryPoint } from '../../../search-engine/usage-entry-point'
import type { AppUserAliasService } from './app-user-alias-service'
import type { AppIndexPersistencePort } from './app-index-persistence-service'
import { AppShortcutService } from './app-shortcut-service'
import { AppUsageQueryService } from './app-usage-query-service'
import type { ScannedAppInfo } from '../app-types'
import {
  AppLaunchRecorder,
  resolvePreviousAppContext
} from '../../../search-engine/app-launch-recorder'
import { resolveExecuteEventId } from '../../../search-engine/execute-recorder'
import { resolveManagedEntryItemId } from '../app-index-metadata'
import { launchApp } from '../app-launcher'
import { putAwayApplicationInFront } from '../app-hide-adapter'
import { normalizeOptionalString } from '../app-provider-path-utils'

type DbAppRecord = typeof filesSchema.$inferSelect
type DbAppWithExtensions = DbAppRecord & { extensions: Record<string, string | null> }

/**
 * Everything the applications settings page asks of one already-indexed entry.
 *
 * Separate from `AppManagedEntryService`, which owns whether an entry exists at all — adding one,
 * removing it, toggling whether it is indexed. This owns what an entry *does*: how it is summoned,
 * how often it has been, and under which names.
 *
 * Beside the provider rather than inside it, for the reason `app-user-alias-service` gives: none
 * of this needs the scan, the writer or the projection, and `app-provider.ts` is under a ceiling
 * that may fall and may not rise (#343).
 */
export interface AppManagedEntryActionsServiceOptions {
  getDbUtils: () => DbUtils | null
  setConfigValue?: AppIndexPersistencePort['setConfigValue']
  listEntries: () => Promise<AppIndexManagedEntry[]>
  aliases: AppUserAliasService
  /** The provider's projection writer: where an alias change has to land to be searchable. */
  mapDbAppToScannedInfo: (app: DbAppWithExtensions) => ScannedAppInfo
  toExtensionMap: (
    records: Array<{ key: string; value: string | null }>
  ) => Record<string, string | null>
  publishUpsert: (appInfo: ScannedAppInfo, reason: string) => Promise<void>
  /** Serialises a write against the running scan, the same guard the lifecycle actions use. */
  runMutation: <T>(operation: () => Promise<T>) => Promise<T>
}

export class AppManagedEntryActionsService {
  private readonly shortcuts: AppShortcutService
  private readonly usage: AppUsageQueryService
  private readonly launchRecorder: AppLaunchRecorder

  constructor(private readonly options: AppManagedEntryActionsServiceOptions) {
    this.usage = new AppUsageQueryService({ getDbUtils: options.getDbUtils })
    this.launchRecorder = new AppLaunchRecorder()
    this.shortcuts = new AppShortcutService({
      getDbUtils: options.getDbUtils,
      setConfigValue: options.setConfigValue,
      press: async (path) => {
        await this.pressShortcut(path)
      }
    })
  }

  /**
   * Every managed entry with the facts the list orders and narrows itself by.
   *
   * Composed from three sources that are each cheap in bulk but were only reachable per entry:
   * the usage aggregate table, the shortcut store, and the in-memory alias map.
   *
   * A failed usage read is returned as a failure rather than as an empty map: the caller renders
   * these as per-app totals, so a zero here is indistinguishable from a real "never launched".
   */
  public async listSummaries(): Promise<AppIndexSummariesResult> {
    const entries = await this.options.listEntries()
    const paths = entries.map((entry) => entry.path)

    const [usage, shortcuts] = await Promise.all([
      this.usage.countAll(),
      this.shortcuts.getAccelerators(paths)
    ])

    if (!usage.ok) return { success: false, reason: usage.reason }

    return {
      success: true,
      summaries: entries.map((entry) => ({
        path: entry.path,
        executeCount: usage.counts.get(this.itemId(entry)) ?? 0,
        hasShortcut: Boolean(shortcuts.get(entry.path)),
        hasAliases: this.getAliases(entry).length > 0
      }))
    }
  }

  /**
   * The aliases stored for an entry, read under the same catalog item id the usage and search
   * sides use — an alias saved under a different id than the one the surface reads back is an
   * alias the user cannot see.
   */
  public getAliases(
    entry: Pick<AppIndexManagedEntry, 'path' | 'bundleId' | 'appIdentity'>
  ): string[] {
    return this.options.aliases.get(resolveManagedEntryItemId(entry))
  }

  /**
   * Replaces the whole alias map. For callers holding the complete set only — the settings surface
   * uses {@link setEntryAliases}, which cannot clobber a concurrent edit to another app.
   */
  public async replaceAliases(aliases: Record<string, string[]>): Promise<void> {
    await this.options.runMutation(async () => {
      await this.options.aliases.replace(aliases)
    })
  }

  /**
   * Sets the aliases for one entry, leaving every other app's untouched.
   *
   * Republishes that app's search projection immediately rather than waiting for the next scan:
   * an alias the user just typed has to be searchable now, and a full scan is minutes away.
   */
  public async setEntryAliases(
    pathValue: string,
    aliases: string[]
  ): Promise<AppIndexEntryMutationResult> {
    const target = normalizeOptionalString(pathValue)
    if (!target) return { success: false, status: 'invalid', reason: 'path-empty' }

    const entry = await this.resolveEntry(target)
    if (!entry) return { success: false, status: 'not-found', reason: 'entry-missing' }

    return await this.options.runMutation(async () => {
      await this.options.aliases.setForEntry(this.itemId(entry), aliases)
      await this.republishEntry(entry)
      return { success: true, status: 'updated' }
    })
  }

  public async getShortcut(pathValue: string): Promise<string | null> {
    return await this.shortcuts.get(pathValue)
  }

  /**
   * Binds or clears the launch shortcut for one entry. An empty accelerator clears it.
   *
   * Reports `shortcut-conflict` when the key cannot be had — another binding holds it, or the OS
   * reserved it — rather than a success the key will not honour, and names the holders so the
   * caller can ask the user before writing it anyway with `force`.
   */
  public async setShortcut(
    pathValue: string,
    accelerator: string,
    force = false
  ): Promise<AppIndexEntryMutationResult> {
    const target = normalizeOptionalString(pathValue)
    if (!target) return { success: false, status: 'invalid', reason: 'path-empty' }

    const entries = await this.options.listEntries()
    if (!entries.some((candidate) => candidate.path === target)) {
      return { success: false, status: 'not-found', reason: 'entry-missing' }
    }

    const normalized = accelerator.trim()
    if (!normalized) {
      const cleared = await this.shortcuts.remove(target)
      return cleared
        ? { success: true, status: 'updated' }
        : { success: false, status: 'error', reason: 'shortcut-persist-failed' }
    }

    const bound = await this.shortcuts.set(target, normalized, { force })
    if (bound.outcome === 'bound') return { success: true, status: 'updated' }
    return bound.outcome === 'conflict'
      ? {
          success: false,
          status: 'invalid',
          reason: 'shortcut-conflict',
          shortcutConflict: { holders: bound.holders ?? [] }
        }
      : { success: false, status: 'error', reason: 'shortcut-persist-failed' }
  }

  /** Rebuilds every stored binding's callback after a restart. */
  public async restoreShortcuts(): Promise<void> {
    await this.shortcuts.restore()
  }

  /**
   * Launches one indexed application and records the launch against the surface that asked.
   *
   * The applications settings page previously called the generic `system.openApp` shell handler,
   * which knows nothing about the catalog: it could not resolve an item id, so the launch was
   * invisible to every per-app statistic, and it bypassed the protocol allowlist and launch-args
   * handling that `launchApp` owns. Routing it here fixes both.
   */
  public async launch(
    pathValue: string,
    entryPoint: UsageEntryPoint,
    eventId?: string
  ): Promise<AppIndexLaunchResult> {
    const target = normalizeOptionalString(pathValue)
    if (!target) return { success: false, reason: 'invalid-path' }

    const entry = await this.resolveEntry(target)
    if (!entry) return { success: false, reason: 'not-found' }

    // Captured before the launch: once the target is frontmost, "what the user came from" is
    // gone. The recorder falls back to capturing it itself for callers that cannot.
    const previous = await resolvePreviousAppContext()

    const outcome = await launchApp({
      name: entry.displayName || entry.name,
      path: entry.path,
      launchKind: entry.launchKind,
      launchTarget: entry.launchTarget || entry.path,
      launchArgs: entry.launchArgs ?? undefined,
      workingDirectory: entry.workingDirectory ?? undefined
    })

    if (outcome.status === 'failed') {
      return { success: false, reason: 'error', error: outcome.error }
    }

    await this.launchRecorder.record({
      itemId: this.itemId(entry),
      entryPoint,
      // One press is one action: a caller-provided id is reused across a retry of that press, while
      // the next press is a new action and counts again.
      eventId: resolveExecuteEventId(eventId),
      previousApp: previous.prevApp ?? null
    })

    return { success: true }
  }

  /**
   * What the bound key does, as opposed to what the settings page's Open button does.
   *
   * A press summons the application when it is somewhere else, and puts it away when it is already
   * in front — one OS call answers both, so the key is a toggle rather than a summon followed by a
   * press that visibly does nothing.
   *
   * A press that puts the application away is deliberately not recorded: the usage table counts
   * summons, and counting the dismissal too would inflate "times launched" by however often the
   * user pressed the key twice.
   */
  private async pressShortcut(pathValue: string): Promise<void> {
    const target = normalizeOptionalString(pathValue)
    if (!target) return

    const entry = await this.resolveEntry(target)
    if (!entry) return

    const outcome = await putAwayApplicationInFront({
      bundleId: entry.bundleId,
      path: entry.path
    })
    if (outcome.hidden) return

    // Not in front, not running, or nothing on this platform could put it away: the press is a
    // summon, exactly as before.
    await this.launch(entry.path, 'shortcut')
  }

  public async queryUsage(pathValue: string): Promise<AppIndexUsageResult> {
    const target = normalizeOptionalString(pathValue)
    if (!target) return { success: false, reason: 'invalid-path' }

    const entry = await this.resolveEntry(target)
    if (!entry) return { success: false, reason: 'not-found' }

    return await this.usage.query(this.itemId(entry), entry.bundleId)
  }

  /** The catalog key an entry's usage and aliases are stored under. */
  /**
   * Republishes one entry's search projection after its aliases changed.
   *
   * Same lookup the managed-entry service uses to re-publish after a mutation: the row plus its
   * extension map is what the provider's mapper needs to rebuild the projection.
   */
  private async republishEntry(entry: AppIndexManagedEntry): Promise<void> {
    const dbUtils = this.options.getDbUtils()
    const existingFile = await dbUtils?.getFileByPath(entry.path)
    if (!existingFile) return

    const extensions = this.options.toExtensionMap(
      await dbUtils!.getFileExtensions(existingFile.id)
    )
    await this.options.publishUpsert(
      this.options.mapDbAppToScannedInfo({ ...existingFile, extensions }),
      'app-user-alias-update'
    )
  }

  private itemId(entry: AppIndexManagedEntry): string {
    return resolveManagedEntryItemId(entry)
  }

  /** The lookup every action here opens with: a path the catalog actually knows. */
  private async resolveEntry(target: string): Promise<AppIndexManagedEntry | null> {
    const entries = await this.options.listEntries()
    return entries.find((candidate) => candidate.path === target) ?? null
  }
}
