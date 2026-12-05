import type { IProviderActivate, ISearchProvider } from '@talex-touch/utils'
import type {
  IndexedSourceDiagnostics,
  SearchProviderDescriptor,
  SearchProviderRegistryIssue,
  SearchProviderRuntimeConfig,
  SearchProviderUserConfig
} from '@talex-touch/utils/search'
import type { TouchApp } from '../../../core/touch-app'
import type { ProviderContext } from './types'
import {
  getSearchProviderIdsForIndexedSource,
  getSearchProviderUserConfigSignature,
  normalizeSearchProviderUserConfigs
} from '@talex-touch/utils'
import { getLogger } from '@talex-touch/utils/common/logger'
import { enterPerfContext } from '../../../utils/perf-context'
import { databaseModule } from '../../database'
import type { OnboardingGateDecision } from '../../storage'
import { onboardingGate, storageModule } from '../../storage'
import { getActivationKey } from './search-core-utils'
import { getSearchProviderUserConfigs } from './search-provider-config'
import type { SearchIndexService } from './search-index-service'

const log = getLogger('search-engine')

const PROVIDER_LOAD_RETRY_BASE_MS = 1_000
const PROVIDER_LOAD_RETRY_MAX_MS = 30_000

export interface SearchProviderRegistryPluginIssue {
  type: 'error' | 'warning'
  code?: string
  message: string
  source?: string
  meta?: unknown
}

export interface SearchProviderRegistryPlugin {
  name: string
  searchProviders?: readonly SearchProviderDescriptor[]
  issues?: readonly SearchProviderRegistryPluginIssue[]
}

export interface SearchProviderRegistrySnapshotInput {
  indexedSources: readonly IndexedSourceDiagnostics[]
  plugins?: Iterable<SearchProviderRegistryPlugin>
  userConfigs?: SearchProviderUserConfig[]
}

export interface SearchProviderRegistrySnapshot {
  availableProviders: SearchProviderDescriptor[]
  providers: SearchProviderRuntimeConfig[]
  sourceLinks: Array<{ sourceId: string; providerIds: string[] }>
  issues: SearchProviderRegistryIssue[]
}

const SEARCH_PROVIDER_ISSUE_CODES: Record<SearchProviderRegistryIssue['code'], true> = {
  SEARCH_PROVIDER_DERIVED_FROM_PUSH_FEATURE: true,
  SEARCH_PROVIDER_PARTIAL_PUSH_FEATURE_COVERAGE: true,
  SEARCH_PROVIDER_INVALID: true,
  SEARCH_PROVIDER_POLICY_BLOCKED: true,
  SEARCH_PROVIDER_PERMISSION_MISSING: true,
  SEARCH_PROVIDER_ID_COLLISION: true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toIndexedSourceProviderDescriptor(
  source: IndexedSourceDiagnostics,
  index: number
): SearchProviderDescriptor | null {
  const admission = source.descriptor.admission
  if (!admission) return null
  return {
    id: source.descriptor.id,
    displayName: source.descriptor.displayName,
    kind: source.descriptor.kind,
    owner: admission.owner,
    mode: 'indexed',
    priority: source.descriptor.priority,
    defaultOrder: index,
    policy: {
      owner: admission.owner,
      mode: 'indexed',
      permissionScopes: admission.permissionScopes,
      defaultState: admission.defaultState,
      requiresUserConsent: admission.requiresUserConsent
    }
  }
}

/** Creates the settings-facing provider registry from runtime sources and plugin descriptors. */
export function buildSearchProviderRegistrySnapshot(
  input: SearchProviderRegistrySnapshotInput
): SearchProviderRegistrySnapshot {
  const descriptors: SearchProviderDescriptor[] = []
  const issues: SearchProviderRegistryIssue[] = []
  const knownIds = new Set<string>()

  for (const [index, source] of input.indexedSources.entries()) {
    const descriptor = toIndexedSourceProviderDescriptor(source, index)
    if (!descriptor || knownIds.has(descriptor.id)) continue
    knownIds.add(descriptor.id)
    descriptors.push(descriptor)
  }

  for (const plugin of input.plugins ?? []) {
    for (const issue of plugin.issues ?? []) {
      if (!issue.code || !(issue.code in SEARCH_PROVIDER_ISSUE_CODES)) continue
      const code = issue.code as SearchProviderRegistryIssue['code']
      const providerId =
        isRecord(issue.meta) && typeof issue.meta.providerId === 'string'
          ? issue.meta.providerId
          : issue.source?.startsWith('searchProvider:')
            ? issue.source.slice('searchProvider:'.length)
            : undefined
      const meta = isRecord(issue.meta) ? issue.meta : undefined
      issues.push({
        type: issue.type,
        code,
        message: issue.message,
        pluginName: plugin.name,
        ...(providerId ? { providerId } : {}),
        ...(issue.source ? { source: issue.source } : {}),
        ...(meta ? { meta } : {})
      })
    }

    for (const descriptor of plugin.searchProviders ?? []) {
      if (knownIds.has(descriptor.id)) {
        issues.push({
          type: 'error',
          code: 'SEARCH_PROVIDER_ID_COLLISION',
          message: `Search provider '${descriptor.id}' was ignored because the provider id is already registered.`,
          providerId: descriptor.id,
          owner: descriptor.owner,
          mode: descriptor.mode,
          meta: { displayName: descriptor.displayName }
        })
        continue
      }
      knownIds.add(descriptor.id)
      descriptors.push(descriptor)
    }
  }

  return {
    availableProviders: descriptors,
    providers: normalizeSearchProviderUserConfigs(descriptors, input.userConfigs),
    sourceLinks: input.indexedSources.map((source) => ({
      sourceId: source.descriptor.id,
      providerIds: getSearchProviderIdsForIndexedSource(source.descriptor.id, descriptors)
    })),
    issues
  }
}

/** Resolves every registered provider associated with a runtime indexed source. */
export function collectSearchProviderIdsForIndexedSource(
  sourceId: string,
  input: Omit<SearchProviderRegistrySnapshotInput, 'userConfigs'>
): string[] {
  return (
    buildSearchProviderRegistrySnapshot(input).sourceLinks.find(
      (link) => link.sourceId === sourceId
    )?.providerIds ?? []
  )
}

export type SearchProviderLifecycleState =
  | 'registered'
  | 'loading'
  | 'ready'
  | 'degraded'
  | 'stopped'
  | 'destroyed'

export interface SearchProviderLifecycleEntry {
  state: SearchProviderLifecycleState
  reasonCode?: string
  errorMessage?: string
  updatedAt: number
}

export class SearchProviderIdCollisionError extends Error {
  readonly code = 'SEARCH_PROVIDER_ID_COLLISION' as const
  readonly providerId: string

  constructor(providerId: string) {
    super(`Search provider '${providerId}' is already registered`)
    this.name = 'SearchProviderIdCollisionError'
    this.providerId = providerId
  }
}

export class SearchProviderNotFoundError extends Error {
  readonly code = 'SEARCH_PROVIDER_NOT_FOUND' as const
  readonly providerId: string

  constructor(providerId: string) {
    super(`Search provider '${providerId}' is not registered`)
    this.name = 'SearchProviderNotFoundError'
    this.providerId = providerId
  }
}

const INELIGIBLE_SEARCH_STATES = new Set<SearchProviderLifecycleState>([
  'degraded',
  'stopped',
  'destroyed'
])

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? 'Unknown error')
}

function resolveLoadFailureReasonCode(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code
  }
  const message = toErrorMessage(error)
  if (message.startsWith('SEARCH_PROVIDER_CONTEXT_UNAVAILABLE')) {
    return 'SEARCH_PROVIDER_CONTEXT_UNAVAILABLE'
  }
  return 'SEARCH_PROVIDER_LOAD_FAILED'
}

export interface SearchProviderRegistryDeps {
  getTouchApp: () => TouchApp | null
  /**
   * Interactive reads are selected by provider priority. Without a provider, returns the existing
   * non-interactive reader for maintenance that must not occupy a fast provider's queue.
   */
  getSearchIndexService: (provider?: ISearchProvider<ProviderContext>) => SearchIndexService | null
  beforeProvidersLoad?: (reason: string) => Promise<void>
  onProvidersReady: () => Promise<void> | void
  onProviderDeactivated: (key: string, pluginFeature: boolean, allDeactivated: boolean) => void
  /** Optional clock override for deterministic unit tests. */
  now?: () => number
}

export class SearchProviderRegistry {
  private readonly providers = new Map<string, ISearchProvider<ProviderContext>>()
  private readonly lifecycleStates = new Map<string, SearchProviderLifecycleEntry>()
  private readonly inFlightLoads = new Map<string, Promise<SearchProviderLifecycleEntry>>()
  private readonly inFlightStops = new Map<string, Promise<SearchProviderLifecycleEntry>>()
  private readonly providerOperationGenerations = new Map<string, number>()
  private providersToLoad: ISearchProvider<ProviderContext>[] = []
  private activatedProviders: Map<string, IProviderActivate> | null = null
  private providersLoaded = false
  private providerLoadPromise: Promise<void> | null = null
  private onboardingReadyUnsubscribe: (() => void) | null = null
  private providerLoadRetryTimer: NodeJS.Timeout | null = null
  private providerLoadRetryAttempt = 0
  private destroyed = false
  private lifecycleGeneration = 0
  private readonly ensureLoadedOperations = new Set<Promise<void>>()

  constructor(private readonly deps: SearchProviderRegistryDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private bumpProviderOperationGeneration(providerId: string): number {
    const next = (this.providerOperationGenerations.get(providerId) ?? 0) + 1
    this.providerOperationGenerations.set(providerId, next)
    return next
  }

  private getProviderOperationGeneration(providerId: string): number {
    return this.providerOperationGenerations.get(providerId) ?? 0
  }

  private setLifecycleEntry(
    providerId: string,
    entry: Omit<SearchProviderLifecycleEntry, 'updatedAt'>
  ): SearchProviderLifecycleEntry {
    const next: SearchProviderLifecycleEntry = {
      ...entry,
      updatedAt: this.now()
    }
    this.lifecycleStates.set(providerId, next)
    return { ...next }
  }

  private isProviderSearchEligible(providerId: string): boolean {
    const state = this.lifecycleStates.get(providerId)?.state
    return !state || !INELIGIBLE_SEARCH_STATES.has(state)
  }

  getLifecycleState(providerId: string): SearchProviderLifecycleEntry | undefined {
    const entry = this.lifecycleStates.get(providerId)
    return entry ? { ...entry } : undefined
  }

  getLifecycleSnapshot(): Record<string, SearchProviderLifecycleEntry> {
    const snapshot: Record<string, SearchProviderLifecycleEntry> = {}
    for (const [id, entry] of this.lifecycleStates.entries()) {
      snapshot[id] = { ...entry }
    }
    return snapshot
  }

  /**
   * Registers a provider in `'registered'` state.
   * Throws `SearchProviderIdCollisionError` when a provider with the same `id` is already registered.
   */
  register(provider: ISearchProvider<ProviderContext>): boolean {
    this.assertActive()
    if (this.providers.has(provider.id)) {
      log.warn(`Search provider '${provider.id}' is already registered`)
      throw new SearchProviderIdCollisionError(provider.id)
    }
    this.providers.set(provider.id, provider)
    this.setLifecycleEntry(provider.id, { state: 'registered' })
    log.info(`Search provider '${provider.id}' registered`)
    if (provider.onLoad) this.providersToLoad.push(provider)
    return true
  }

  /** @returns `true` when a provider was actually removed. */
  unregister(providerId: string): boolean {
    const provider = this.providers.get(providerId)
    if (!provider) {
      log.warn(`Search provider '${providerId}' is not registered`)
      return false
    }
    this.bumpProviderOperationGeneration(providerId)
    this.removeActivationsForProvider(providerId)
    void Promise.resolve(provider.onDeactivate?.()).catch((error) => {
      log.warn(`Provider '${providerId}' deactivation failed during unregister`, { error })
    })
    this.providers.delete(providerId)
    this.lifecycleStates.delete(providerId)
    this.inFlightLoads.delete(providerId)
    this.inFlightStops.delete(providerId)
    this.providersToLoad = this.providersToLoad.filter((candidate) => candidate.id !== providerId)
    log.info(`Search provider '${providerId}' unregistered`)
    return true
  }

  private removeActivationsForProvider(providerId: string): void {
    const activeMap = this.activatedProviders
    if (!activeMap) return
    const keysToRemove: string[] = []
    for (const [key, activation] of activeMap.entries()) {
      if (activation.id === providerId) {
        keysToRemove.push(key)
      }
    }
    if (keysToRemove.length === 0) return
    for (const key of keysToRemove) {
      activeMap.delete(key)
      const allDeactivated = activeMap.size === 0
      this.deps.onProviderDeactivated(key, providerId === 'plugin-features', allDeactivated)
      if (allDeactivated && this.activatedProviders === activeMap) {
        this.activatedProviders = null
      }
    }
  }

  private async invokeProviderActivate(providerId: string): Promise<void> {
    const provider = this.providers.get(providerId)
    if (!provider?.onActivate || !this.isProviderSearchEligible(providerId)) return
    try {
      await provider.onActivate()
    } catch (error) {
      log.warn(`Provider '${providerId}' onActivate failed`, { error })
    }
  }

  private async invokeProviderDeactivate(providerId: string): Promise<void> {
    const provider = this.providers.get(providerId)
    if (!provider?.onDeactivate) return
    try {
      await provider.onDeactivate()
    } catch (error) {
      log.warn(`Provider '${providerId}' onDeactivate failed`, { error })
    }
  }

  async activate(activations: IProviderActivate[] | null): Promise<void> {
    if (!activations?.length) {
      await this.deactivateAll()
      return
    }
    const previousIds = new Set(
      this.activatedProviders ? [...this.activatedProviders.values()].map((item) => item.id) : []
    )
    const uniqueProviders = new Map<string, IProviderActivate>()
    for (const activation of activations) {
      const key = getActivationKey(activation)
      if (!uniqueProviders.has(key)) uniqueProviders.set(key, activation)
    }
    this.activatedProviders = uniqueProviders.size > 0 ? uniqueProviders : null

    const nextIds = new Set([...uniqueProviders.values()].map((item) => item.id))
    for (const previousId of previousIds) {
      if (!nextIds.has(previousId)) {
        await this.invokeProviderDeactivate(previousId)
      }
    }
    for (const nextId of nextIds) {
      if (!previousIds.has(nextId)) {
        await this.invokeProviderActivate(nextId)
      }
    }
  }

  async deactivate(key: string): Promise<void> {
    const activation = this.activatedProviders?.get(key)
    if (!activation || !this.activatedProviders) return
    this.activatedProviders.delete(key)
    const allDeactivated = this.activatedProviders.size === 0
    this.deps.onProviderDeactivated(key, activation.id === 'plugin-features', allDeactivated)
    const stillActive =
      !allDeactivated &&
      [...this.activatedProviders.values()].some((candidate) => candidate.id === activation.id)
    if (allDeactivated) this.activatedProviders = null
    if (!stillActive) {
      await this.invokeProviderDeactivate(activation.id)
    }
  }

  async deactivateAll(): Promise<void> {
    const previousIds = new Set(
      this.activatedProviders ? [...this.activatedProviders.values()].map((item) => item.id) : []
    )
    this.activatedProviders = null
    this.deps.onProviderDeactivated('*', false, true)
    for (const providerId of previousIds) {
      await this.invokeProviderDeactivate(providerId)
    }
  }

  get(providerId: string): ISearchProvider<ProviderContext> | undefined {
    return this.providers.get(providerId)
  }

  getByIds(ids: string[]): ISearchProvider<ProviderContext>[] {
    return ids
      .map((id) => this.providers.get(id))
      .filter((provider): provider is ISearchProvider<ProviderContext> => Boolean(provider))
  }

  getActive(): ISearchProvider<ProviderContext>[] {
    return this.getActiveFor(this.activatedProviders)
  }

  getActiveFor(
    activations: ReadonlyMap<string, IProviderActivate> | null
  ): ISearchProvider<ProviderContext>[] {
    if (!activations) {
      return this.applyUserConfig(
        [...this.providers.values()].filter((provider) =>
          this.isProviderSearchEligible(provider.id)
        )
      )
    }
    return this.getByIds([
      ...new Set([...activations.values()].map((activation) => activation.id))
    ]).filter((provider) => this.isProviderSearchEligible(provider.id))
  }

  async loadProvider(providerId: string): Promise<SearchProviderLifecycleEntry> {
    return await this.loadProviderInternal(providerId, this.lifecycleGeneration)
  }

  private async loadProviderInternal(
    providerId: string,
    generation: number
  ): Promise<SearchProviderLifecycleEntry> {
    this.assertActive(generation)
    const provider = this.providers.get(providerId)
    if (!provider) {
      throw new SearchProviderNotFoundError(providerId)
    }

    const current = this.lifecycleStates.get(providerId)
    if (current?.state === 'destroyed') {
      throw new Error('SEARCH_PROVIDER_REGISTRY_DESTROYED')
    }
    if (current?.state === 'ready') {
      return { ...current }
    }
    const existingLoad = this.inFlightLoads.get(providerId)
    if (existingLoad) {
      return await existingLoad
    }

    const opGen = this.bumpProviderOperationGeneration(providerId)
    this.setLifecycleEntry(providerId, { state: 'loading' })

    const loadOperation = (async (): Promise<SearchProviderLifecycleEntry> => {
      try {
        if (provider.onLoad) {
          await this.load(provider)
        }
        if (this.destroyed || generation !== this.lifecycleGeneration) {
          throw new Error('SEARCH_PROVIDER_REGISTRY_DESTROYED')
        }
        if (
          this.getProviderOperationGeneration(providerId) !== opGen ||
          !this.providers.has(providerId)
        ) {
          return this.getLifecycleState(providerId) ?? { state: 'destroyed', updatedAt: this.now() }
        }
        this.providersToLoad = this.providersToLoad.filter(
          (candidate) => candidate.id !== providerId
        )
        return this.setLifecycleEntry(providerId, { state: 'ready' })
      } catch (error) {
        if (this.destroyed || generation !== this.lifecycleGeneration) {
          throw new Error('SEARCH_PROVIDER_REGISTRY_DESTROYED')
        }
        if (
          this.getProviderOperationGeneration(providerId) !== opGen ||
          !this.providers.has(providerId)
        ) {
          return this.getLifecycleState(providerId) ?? { state: 'destroyed', updatedAt: this.now() }
        }
        // Keep failed providers in `providersToLoad` so startup batch retries (`loadAll`)
        // re-attempt them on backoff instead of dropping them permanently in `degraded`.
        return this.setLifecycleEntry(providerId, {
          state: 'degraded',
          reasonCode: resolveLoadFailureReasonCode(error),
          errorMessage: toErrorMessage(error)
        })
      }
    })().finally(() => {
      if (this.inFlightLoads.get(providerId) === loadOperation) {
        this.inFlightLoads.delete(providerId)
      }
    })

    this.inFlightLoads.set(providerId, loadOperation)
    return await loadOperation
  }

  async stopProvider(providerId: string): Promise<SearchProviderLifecycleEntry> {
    this.assertActive()
    const provider = this.providers.get(providerId)
    if (!provider) {
      throw new SearchProviderNotFoundError(providerId)
    }

    const current = this.lifecycleStates.get(providerId)
    if (current?.state === 'destroyed') {
      throw new Error('SEARCH_PROVIDER_REGISTRY_DESTROYED')
    }
    if (current?.state === 'stopped') {
      return { ...current }
    }
    const existingStop = this.inFlightStops.get(providerId)
    if (existingStop) {
      return await existingStop
    }

    const generation = this.lifecycleGeneration
    const opGen = this.bumpProviderOperationGeneration(providerId)

    const stopOperation = (async (): Promise<SearchProviderLifecycleEntry> => {
      const pendingLoad = this.inFlightLoads.get(providerId)
      if (pendingLoad) {
        await pendingLoad.catch(() => undefined)
      }
      if (this.destroyed || generation !== this.lifecycleGeneration) {
        throw new Error('SEARCH_PROVIDER_REGISTRY_DESTROYED')
      }
      if (
        this.getProviderOperationGeneration(providerId) !== opGen ||
        !this.providers.has(providerId)
      ) {
        return this.getLifecycleState(providerId) ?? { state: 'destroyed', updatedAt: this.now() }
      }

      this.removeActivationsForProvider(providerId)
      this.providersToLoad = this.providersToLoad.filter((candidate) => candidate.id !== providerId)

      try {
        await provider.onDeactivate?.()
      } catch (error) {
        log.warn(`Provider '${providerId}' stop failed during deactivation`, { error })
        if (this.destroyed || generation !== this.lifecycleGeneration) {
          throw new Error('SEARCH_PROVIDER_REGISTRY_DESTROYED')
        }
        return this.setLifecycleEntry(providerId, {
          state: 'degraded',
          reasonCode: 'SEARCH_PROVIDER_STOP_FAILED',
          errorMessage: toErrorMessage(error)
        })
      }

      if (this.destroyed || generation !== this.lifecycleGeneration) {
        throw new Error('SEARCH_PROVIDER_REGISTRY_DESTROYED')
      }
      return this.setLifecycleEntry(providerId, { state: 'stopped' })
    })().finally(() => {
      if (this.inFlightStops.get(providerId) === stopOperation) {
        this.inFlightStops.delete(providerId)
      }
    })

    this.inFlightStops.set(providerId, stopOperation)
    return await stopOperation
  }

  getActivationState(): IProviderActivate[] | null {
    return this.activatedProviders ? [...this.activatedProviders.values()] : null
  }

  getActivationMap(): ReadonlyMap<string, IProviderActivate> | null {
    return this.activatedProviders
  }

  getConfigSignature(): string {
    return getSearchProviderUserConfigSignature(this.getUserConfigs())
  }

  private assertActive(generation = this.lifecycleGeneration): void {
    if (this.destroyed || generation !== this.lifecycleGeneration) {
      throw new Error('SEARCH_PROVIDER_REGISTRY_DESTROYED')
    }
  }

  ensureLoaded(reason: string): Promise<void> {
    const operation = this.ensureLoadedInternal(reason)
    this.ensureLoadedOperations.add(operation)
    operation.then(
      () => this.ensureLoadedOperations.delete(operation),
      () => this.ensureLoadedOperations.delete(operation)
    )
    return operation
  }

  private async ensureLoadedInternal(reason: string): Promise<void> {
    const generation = this.lifecycleGeneration
    this.assertActive(generation)
    if (this.providersLoaded) {
      await this.deps.onProvidersReady()
      this.assertActive(generation)
      this.providerLoadRetryAttempt = 0
      this.clearProviderLoadRetry()
      return
    }
    if (!this.providerLoadPromise) {
      this.providerLoadPromise = (async () => {
        await this.deps.beforeProvidersLoad?.(reason)
        this.assertActive(generation)
        await this.loadAll(reason, generation)
      })().finally(() => {
        this.providerLoadPromise = null
      })
    }
    await this.providerLoadPromise
    this.assertActive(generation)
    await this.deps.onProvidersReady()
    this.assertActive(generation)
    this.providerLoadRetryAttempt = 0
    this.clearProviderLoadRetry()
  }

  async loadWhenOnboardingAllows(reason: string): Promise<OnboardingGateDecision> {
    const decision = await onboardingGate.waitForDecision()
    if (decision.state === 'allowed') {
      this.clearOnboardingSubscription()
      // Containment (V1 2026-08-04): the only production caller is a
      // fire-and-forget ALL_MODULES_LOADED listener, so a provider-load
      // rejection here escaped as an UNHANDLED_REJECTION with no degrade path
      // (e.g. the search-index worker failing to init on a fresh
      // search-index.db). Route through the same warn-log + backoff-retry
      // containment the deferred onboarding path uses: CoreBox continues
      // degraded and search recovers if a later attempt succeeds.
      await this.ensureLoadedWithRetry(reason)
      return decision
    }

    this.deferUntilOnboardingReady()
    log.warn('Search provider startup deferred by onboarding gate', {
      meta: {
        state: decision.state,
        reason: decision.reason,
        recoverable: decision.recoverable
      }
    })
    return decision
  }

  deferUntilOnboardingReady(): void {
    if (this.onboardingReadyUnsubscribe) return

    this.onboardingReadyUnsubscribe = () => {}
    const unsubscribe = onboardingGate.subscribe((decision) => {
      if (decision.state !== 'allowed') return
      this.clearOnboardingSubscription()
      void this.ensureLoadedWithRetry('onboarding-complete')
    })

    if (this.onboardingReadyUnsubscribe) {
      this.onboardingReadyUnsubscribe = unsubscribe
    } else {
      unsubscribe()
    }
  }

  private async ensureLoadedWithRetry(reason: string): Promise<void> {
    try {
      await this.ensureLoaded(reason)
    } catch (error) {
      log.warn('Search provider startup failed; retry scheduled', { error })
      this.scheduleProviderLoadRetry()
    }
  }

  private scheduleProviderLoadRetry(): void {
    if (this.destroyed || this.providerLoadRetryTimer) return
    const delay = Math.min(
      PROVIDER_LOAD_RETRY_MAX_MS,
      PROVIDER_LOAD_RETRY_BASE_MS * 2 ** Math.min(this.providerLoadRetryAttempt, 5)
    )
    this.providerLoadRetryAttempt += 1
    this.providerLoadRetryTimer = setTimeout(() => {
      this.providerLoadRetryTimer = null
      void this.ensureLoadedWithRetry('provider-load-retry')
    }, delay)
    this.providerLoadRetryTimer.unref?.()
  }

  private clearProviderLoadRetry(): void {
    if (!this.providerLoadRetryTimer) return
    clearTimeout(this.providerLoadRetryTimer)
    this.providerLoadRetryTimer = null
  }

  clearOnboardingSubscription(): void {
    this.onboardingReadyUnsubscribe?.()
    this.onboardingReadyUnsubscribe = null
  }

  async destroy(): Promise<void> {
    this.destroyed = true
    this.lifecycleGeneration += 1
    this.clearProviderLoadRetry()
    this.clearOnboardingSubscription()
    const activeLoads = [
      ...this.ensureLoadedOperations,
      ...this.inFlightLoads.values(),
      ...this.inFlightStops.values()
    ]
    if (activeLoads.length > 0) await Promise.allSettled(activeLoads)
    // Sequential rather than Promise.all: teardown touches the shared index and the writer, and one
    // that rejects must not abort the rest -- which is why the catch is inside the loop.
    for (const provider of this.providers.values()) {
      try {
        // `onDestroy` and `onDeactivate` are declared as `() => void | Promise<void>`, so the
        // await settles async implementations rather than leaving a floating promise (#334).
        const currentState = this.lifecycleStates.get(provider.id)?.state
        if (provider.onDestroy) await provider.onDestroy()
        else if (currentState !== 'stopped' && currentState !== 'destroyed') {
          await provider.onDeactivate?.()
        }
      } catch (error) {
        log.warn(`Provider '${provider.id}' cleanup failed`, { error })
      }
      this.setLifecycleEntry(provider.id, { state: 'destroyed' })
    }
    for (const id of this.lifecycleStates.keys()) {
      if (this.lifecycleStates.get(id)?.state !== 'destroyed') {
        this.setLifecycleEntry(id, { state: 'destroyed' })
      }
    }
    this.providers.clear()
    this.inFlightLoads.clear()
    this.inFlightStops.clear()
    this.providersToLoad = []
    this.activatedProviders = null
    this.providersLoaded = false
  }

  private async loadAll(reason: string, generation: number): Promise<void> {
    const dispose = enterPerfContext('SearchEngine.loadProviders')
    try {
      this.assertActive(generation)
      log.debug(
        `Loading ${this.providersToLoad.length} providers sequentially (reason: ${reason})...`
      )
      const visited = new Set<string>()
      const failedErrors: Error[] = []
      const pendingToLoad = [...this.providersToLoad]
      while (pendingToLoad.length > 0) {
        const provider = pendingToLoad.shift()!
        if (visited.has(provider.id)) continue
        visited.add(provider.id)
        this.assertActive(generation)
        const stateBefore = this.lifecycleStates.get(provider.id)?.state
        if (
          !this.providers.has(provider.id) ||
          stateBefore === 'stopped' ||
          stateBefore === 'destroyed'
        ) {
          continue
        }
        const entry = await this.loadProviderInternal(provider.id, generation)
        if (entry.state === 'degraded') {
          failedErrors.push(
            new Error(entry.errorMessage ?? entry.reasonCode ?? 'SEARCH_PROVIDER_LOAD_FAILED')
          )
        }
        this.assertActive(generation)
        if (pendingToLoad.length > 0) {
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
      }
      for (const provider of this.providers.values()) {
        if (visited.has(provider.id)) continue
        visited.add(provider.id)
        this.assertActive(generation)
        const currentState = this.lifecycleStates.get(provider.id)?.state
        if (currentState === 'registered' || currentState === 'degraded') {
          const entry = await this.loadProviderInternal(provider.id, generation)
          if (entry.state === 'degraded') {
            failedErrors.push(
              new Error(entry.errorMessage ?? entry.reasonCode ?? 'SEARCH_PROVIDER_LOAD_FAILED')
            )
          }
        }
      }
      this.assertActive(generation)
      if (failedErrors.length > 0 || this.providersToLoad.length > 0) {
        const summaryError =
          failedErrors[0] ??
          new Error(`SEARCH_PROVIDER_LOAD_INCOMPLETE (${this.providersToLoad.length} pending)`)
        log.warn(
          `Search provider load finished incomplete (failed=${failedErrors.length}, pending=${this.providersToLoad.length}); deferring readiness for retry`
        )
        throw summaryError
      }
      this.providersLoaded = true
      log.info('All providers loaded successfully')
    } finally {
      dispose()
    }
  }

  private async load(provider: ISearchProvider<ProviderContext>): Promise<void> {
    const touchApp = this.deps.getTouchApp()
    const searchIndex = this.deps.getSearchIndexService(provider)
    const maintenanceSearchIndex = this.deps.getSearchIndexService()
    if (!touchApp || !searchIndex || !maintenanceSearchIndex) {
      throw new Error('SEARCH_PROVIDER_CONTEXT_UNAVAILABLE')
    }
    const startedAt = Date.now()
    try {
      await provider.onLoad?.({
        touchApp,
        databaseManager: databaseModule,
        storageManager: storageModule,
        searchIndex,
        maintenanceSearchIndex
      })
      log.info(`Provider '${provider.id}' loaded in ${Date.now() - startedAt}ms`)
    } catch (error) {
      log.error(`Failed to load provider '${provider.id}' after ${Date.now() - startedAt}ms`, {
        error
      })
      throw error
    }
  }

  private getUserConfigs() {
    return getSearchProviderUserConfigs()
  }

  private applyUserConfig(
    providers: ISearchProvider<ProviderContext>[]
  ): ISearchProvider<ProviderContext>[] {
    const configs = this.getUserConfigs()
    if (!configs.length) return providers
    const byId = new Map(configs.map((config) => [config.providerId, config]))
    return providers
      .filter((provider) => byId.get(provider.id)?.enabled !== false)
      .sort(
        (left, right) =>
          (byId.get(left.id)?.order ?? Number.MAX_SAFE_INTEGER) -
          (byId.get(right.id)?.order ?? Number.MAX_SAFE_INTEGER)
      )
  }
}
