import type { BrowserTabState } from '@talex-touch/utils/transport/sdk/domains/browser'
import { computed, ref } from 'vue'
import { parseBrowserFilePreviewUrl } from '~/modules/browser-workspace/preview-url'

export const BROWSER_SCOPE_KEY = 'browser'
export const TEMPORARY_SPACE_KEY = 'space:temporary'
export const HERDR_SPACE_KEY = 'space:herdr'
export const HERDR_SPACE_PREFIX = 'space:herdr:'

const STORAGE_KEY = 'tuff:shell-workspace-tabs:v1'
const MAX_TABS_PER_SPACE = 24

export type SpaceWorkspaceTab =
  | {
      id: string
      kind: 'conversation'
      conversationId: string
      spaceKey: string
    }
  | {
      id: string
      kind: 'herdr'
      address: string
      spaceKey: string
    }
  | {
      id: string
      kind: 'draft'
      spaceKey: string
    }
  | {
      id: string
      kind: 'browser'
      browserTabId: string
      spaceKey: string
      conversationId?: string
    }

interface BrowserTabScopeBinding {
  spaceKey: string
  conversationId?: string
}

interface PersistedWorkspaceTabs {
  lastScope?: string
  hasExplicitScope?: boolean
  spaceTabs?: Record<string, SpaceWorkspaceTab[]>
  browserTabBindings?: Record<string, BrowserTabScopeBinding>
}

export function isDeprecatedInternalBrowserUrl(url: string | null | undefined): boolean {
  if (!url) return false
  const normalized = url.trim().toLowerCase()
  return normalized.startsWith('tuff://store') || normalized.startsWith('tuff://setting')
}

export function projectSpaceKey(projectId: string | null | undefined): string {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : ''
  return trimmed ? `space:project:${trimmed}` : TEMPORARY_SPACE_KEY
}

export function isSpaceScopeKey(scopeKey: string): boolean {
  return scopeKey.startsWith('space:')
}

export function herdrProjectSpaceKey(groupKey: string): string {
  const trimmed = groupKey.trim()
  return trimmed ? `${HERDR_SPACE_PREFIX}${trimmed}` : HERDR_SPACE_KEY
}

export function isHerdrSpaceKey(scopeKey: string): boolean {
  return scopeKey === HERDR_SPACE_KEY || scopeKey.startsWith(HERDR_SPACE_PREFIX)
}

export function herdrGroupKeyFromSpaceKey(scopeKey: string): string | null {
  if (!scopeKey.startsWith(HERDR_SPACE_PREFIX)) return null
  const key = scopeKey.slice(HERDR_SPACE_PREFIX.length).trim()
  return key || null
}

export function projectIdFromSpaceKey(scopeKey: string): string | null {
  if (!scopeKey.startsWith('space:project:')) return null
  const id = scopeKey.slice('space:project:'.length).trim()
  return id || null
}

export function conversationTabId(conversationId: string): string {
  return `conv:${conversationId}`
}

export function herdrTabId(address: string): string {
  return `herdr:${address}`
}

export function draftTabId(spaceKey: string): string {
  return `draft:${spaceKey}`
}

export function spaceBrowserTabId(browserTabId: string): string {
  return `browser:${browserTabId}`
}

function isValidPersistedTab(candidate: unknown, spaceKey: string): candidate is SpaceWorkspaceTab {
  if (!candidate || typeof candidate !== 'object') return false
  const tab = candidate as Record<string, unknown>
  if (tab.kind === 'conversation' && typeof tab.conversationId === 'string' && tab.conversationId) {
    return true
  }
  if (tab.kind === 'herdr' && typeof tab.address === 'string' && tab.address) {
    return true
  }
  if (tab.kind === 'draft') {
    return true
  }
  if (tab.kind === 'browser' && typeof tab.browserTabId === 'string' && tab.browserTabId) {
    return typeof tab.spaceKey === 'string' ? tab.spaceKey === spaceKey : true
  }
  return false
}

function loadPersistedState(): {
  lastScope: string
  hasExplicitScope: boolean
  spaceTabs: Record<string, SpaceWorkspaceTab[]>
  browserTabBindings: Record<string, BrowserTabScopeBinding>
} {
  const fallback = {
    lastScope: TEMPORARY_SPACE_KEY,
    hasExplicitScope: false,
    spaceTabs: {} as Record<string, SpaceWorkspaceTab[]>,
    browserTabBindings: {} as Record<string, BrowserTabScopeBinding>
  }
  if (typeof localStorage === 'undefined') return fallback
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as PersistedWorkspaceTabs
    const spaceTabs: Record<string, SpaceWorkspaceTab[]> = {}
    if (parsed.spaceTabs && typeof parsed.spaceTabs === 'object') {
      for (const [spaceKey, list] of Object.entries(parsed.spaceTabs)) {
        if (!isSpaceScopeKey(spaceKey) || !Array.isArray(list)) continue
        const seen = new Set<string>()
        const clean: SpaceWorkspaceTab[] = []
        for (const item of list) {
          if (!isValidPersistedTab(item, spaceKey)) continue
          const normalized: SpaceWorkspaceTab =
            item.kind === 'conversation'
              ? {
                  id: conversationTabId(item.conversationId),
                  kind: 'conversation',
                  conversationId: item.conversationId,
                  spaceKey
                }
              : item.kind === 'herdr'
                ? {
                    id: herdrTabId(item.address),
                    kind: 'herdr',
                    address: item.address,
                    spaceKey
                  }
                : item.kind === 'draft'
                  ? {
                      id: draftTabId(spaceKey),
                      kind: 'draft',
                      spaceKey
                    }
                  : {
                      id: spaceBrowserTabId(item.browserTabId),
                      kind: 'browser',
                      browserTabId: item.browserTabId,
                      spaceKey,
                      ...(typeof item.conversationId === 'string' && item.conversationId
                        ? { conversationId: item.conversationId }
                        : {})
                    }
          if (seen.has(normalized.id)) continue
          seen.add(normalized.id)
          clean.push(normalized)
          if (clean.length >= MAX_TABS_PER_SPACE) break
        }
        if (clean.length > 0) spaceTabs[spaceKey] = clean
      }
    }

    const browserTabBindings: Record<string, BrowserTabScopeBinding> = {}
    if (parsed.browserTabBindings && typeof parsed.browserTabBindings === 'object') {
      for (const [tabId, binding] of Object.entries(parsed.browserTabBindings)) {
        if (
          tabId &&
          binding &&
          typeof binding.spaceKey === 'string' &&
          isSpaceScopeKey(binding.spaceKey)
        ) {
          browserTabBindings[tabId] = {
            spaceKey: binding.spaceKey,
            ...(typeof binding.conversationId === 'string' && binding.conversationId
              ? { conversationId: binding.conversationId }
              : {})
          }
        }
      }
    }

    const lastScope =
      typeof parsed.lastScope === 'string' && isSpaceScopeKey(parsed.lastScope)
        ? parsed.lastScope
        : TEMPORARY_SPACE_KEY
    const hasExplicitScope =
      typeof parsed.hasExplicitScope === 'boolean'
        ? parsed.hasExplicitScope
        : lastScope !== TEMPORARY_SPACE_KEY

    return { lastScope, hasExplicitScope, spaceTabs, browserTabBindings }
  } catch {
    return fallback
  }
}

const initial = loadPersistedState()
const lastWorkspaceScope = ref<string>(initial.lastScope)
const hasExplicitWorkspaceScope = ref<boolean>(initial.hasExplicitScope)
const spaceTabsMap = ref<Record<string, SpaceWorkspaceTab[]>>(initial.spaceTabs)
const browserTabBindings = ref<Record<string, BrowserTabScopeBinding>>(initial.browserTabBindings)
/** In-memory per-project memory of dismissed Herdr tabs so closing a tab hides it without killing the terminal. */
const dismissedHerdrTabsByScope = ref<Record<string, string[]>>({})
/** In-memory memory of the last opened terminal address per Herdr project key. */
const lastHerdrAddressByGroup = ref<Record<string, string>>({})

function persistState(): void {
  if (typeof localStorage === 'undefined') return
  try {
    const payload: PersistedWorkspaceTabs = {
      lastScope: lastWorkspaceScope.value,
      hasExplicitScope: hasExplicitWorkspaceScope.value,
      spaceTabs: spaceTabsMap.value,
      browserTabBindings: browserTabBindings.value
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Storage quota or private mode: in-memory state still drives the UI cleanly.
  }
}

function setSpaceList(spaceKey: string, tabs: SpaceWorkspaceTab[]): void {
  const next = { ...spaceTabsMap.value }
  if (tabs.length === 0) {
    delete next[spaceKey]
  } else {
    next[spaceKey] = tabs.slice(-MAX_TABS_PER_SPACE)
  }
  spaceTabsMap.value = next
  persistState()
}

export function setLastWorkspaceScope(
  scopeKey: string,
  options: { explicit?: boolean } = {}
): void {
  if (!isSpaceScopeKey(scopeKey)) return
  const markExplicit = options.explicit ?? true
  const scopeChanged = lastWorkspaceScope.value !== scopeKey
  const explicitChanged = markExplicit && !hasExplicitWorkspaceScope.value
  if (!scopeChanged && !explicitChanged) return
  lastWorkspaceScope.value = scopeKey
  if (markExplicit) {
    hasExplicitWorkspaceScope.value = true
  } else if (scopeChanged && scopeKey === TEMPORARY_SPACE_KEY) {
    hasExplicitWorkspaceScope.value = false
  }
  persistState()
}

export function resolvePreferredSpaceKey(activeProjectId?: string | null): string {
  if (isSpaceScopeKey(lastWorkspaceScope.value)) {
    // Only fall back to the active project when Temporary Space is the implicit default;
    // an explicit Temporary Space selection stays pinned even while activeProjectId is still set.
    if (
      lastWorkspaceScope.value === TEMPORARY_SPACE_KEY &&
      !hasExplicitWorkspaceScope.value &&
      typeof activeProjectId === 'string' &&
      activeProjectId.trim()
    ) {
      return projectSpaceKey(activeProjectId)
    }
    return lastWorkspaceScope.value
  }
  return projectSpaceKey(activeProjectId)
}

export function getSpaceTabs(spaceKey: string): SpaceWorkspaceTab[] {
  return spaceTabsMap.value[spaceKey] ?? []
}

export function ensureDraftTab(spaceKey: string): SpaceWorkspaceTab {
  const id = draftTabId(spaceKey)
  const existingList = getSpaceTabs(spaceKey)
  const found = existingList.find((tab) => tab.id === id)
  if (found) return found
  const tab: SpaceWorkspaceTab = { id, kind: 'draft', spaceKey }
  setSpaceList(spaceKey, [...existingList, tab])
  return tab
}

export function ensureConversationTab(
  spaceKey: string,
  conversationId: string,
  options: { promoteDraft?: boolean } = {}
): SpaceWorkspaceTab {
  const id = conversationTabId(conversationId)

  // If this conversation previously lived under a tentative space (e.g. before history loaded),
  // move its tab cleanly into its authoritative space so it never duplicates across spaces.
  let migrated = false
  const nextMap: Record<string, SpaceWorkspaceTab[]> = { ...spaceTabsMap.value }
  for (const [otherSpace, list] of Object.entries(nextMap)) {
    if (otherSpace === spaceKey) continue
    const filtered = list.filter(
      (tab) => !(tab.kind === 'conversation' && tab.conversationId === conversationId)
    )
    if (filtered.length !== list.length) {
      migrated = true
      if (filtered.length === 0) delete nextMap[otherSpace]
      else nextMap[otherSpace] = filtered
    }
  }
  if (migrated) {
    spaceTabsMap.value = nextMap
  }

  const currentList = getSpaceTabs(spaceKey)
  const existing = currentList.find((tab) => tab.id === id)
  if (existing) {
    if (migrated) persistState()
    return existing
  }

  const created: SpaceWorkspaceTab = {
    id,
    kind: 'conversation',
    conversationId,
    spaceKey
  }

  if (options.promoteDraft) {
    const draftIndex = currentList.findIndex((tab) => tab.kind === 'draft')
    if (draftIndex >= 0) {
      const updated = currentList.slice()
      updated[draftIndex] = created
      setSpaceList(spaceKey, updated)
      return created
    }
  }

  setSpaceList(spaceKey, [...currentList, created])
  return created
}

export function ensureHerdrTab(
  address: string,
  spaceKey: string = HERDR_SPACE_KEY
): SpaceWorkspaceTab {
  const normalizedAddress = address.trim()
  const id = herdrTabId(normalizedAddress)

  // Clear dismissed state when explicitly opening this terminal.
  const dismissed = dismissedHerdrTabsByScope.value[spaceKey]
  if (dismissed?.includes(normalizedAddress)) {
    const remainingDismissed = dismissed.filter((item) => item !== normalizedAddress)
    const nextDismissed = { ...dismissedHerdrTabsByScope.value }
    if (remainingDismissed.length === 0) delete nextDismissed[spaceKey]
    else nextDismissed[spaceKey] = remainingDismissed
    dismissedHerdrTabsByScope.value = nextDismissed
  }

  // If this terminal previously lived under a different Herdr scope (e.g. fallback `space:herdr`),
  // move it cleanly into its authoritative project scope so it never duplicates.
  let migrated = false
  const nextMap: Record<string, SpaceWorkspaceTab[]> = { ...spaceTabsMap.value }
  for (const [otherSpace, list] of Object.entries(nextMap)) {
    if (otherSpace === spaceKey) continue
    const filtered = list.filter(
      (tab) => !(tab.kind === 'herdr' && tab.address === normalizedAddress)
    )
    if (filtered.length !== list.length) {
      migrated = true
      if (filtered.length === 0) delete nextMap[otherSpace]
      else nextMap[otherSpace] = filtered
    }
  }
  if (migrated) {
    spaceTabsMap.value = nextMap
  }

  const currentList = getSpaceTabs(spaceKey)
  const existing = currentList.find((tab) => tab.id === id)
  if (existing) {
    if (migrated) persistState()
    return existing
  }

  const created: SpaceWorkspaceTab = {
    id,
    kind: 'herdr',
    address: normalizedAddress,
    spaceKey
  }
  setSpaceList(spaceKey, [...currentList, created])
  return created
}

/**
 * Synchronizes a Herdr project's top tab strip with its live terminals:
 * keeps existing tab order (preserving drag-and-drop and interleaved browser tabs), appends newly
 * discovered terminals that weren't explicitly closed, and prunes addresses that left the project.
 */
export function syncHerdrProjectTabs(
  spaceKey: string,
  liveAddresses: readonly string[],
  options: { activeAddress?: string | null; restoreDismissed?: boolean } = {}
): void {
  const normalizedLive = liveAddresses.map((addr) => addr.trim()).filter(Boolean)
  const liveSet = new Set(normalizedLive)
  const activeAddress = options.activeAddress?.trim() || null

  if (options.restoreDismissed && dismissedHerdrTabsByScope.value[spaceKey]) {
    const nextDismissed = { ...dismissedHerdrTabsByScope.value }
    delete nextDismissed[spaceKey]
    dismissedHerdrTabsByScope.value = nextDismissed
  }

  // Prune dismissed entries that are no longer live, or restore the active address if targeted.
  const rawDismissed = dismissedHerdrTabsByScope.value[spaceKey] ?? []
  const cleanedDismissed = rawDismissed.filter(
    (addr) => liveSet.has(addr) && addr !== activeAddress
  )
  if (cleanedDismissed.length !== rawDismissed.length) {
    const nextDismissed = { ...dismissedHerdrTabsByScope.value }
    if (cleanedDismissed.length === 0) delete nextDismissed[spaceKey]
    else nextDismissed[spaceKey] = cleanedDismissed
    dismissedHerdrTabsByScope.value = nextDismissed
  }
  const dismissedSet = new Set(cleanedDismissed)

  const currentList = getSpaceTabs(spaceKey)
  const kept: SpaceWorkspaceTab[] = []
  const seenHerdr = new Set<string>()

  for (const tab of currentList) {
    if (tab.kind !== 'herdr') {
      kept.push(tab)
      continue
    }
    if (liveSet.has(tab.address) && !dismissedSet.has(tab.address)) {
      kept.push(tab)
      seenHerdr.add(tab.address)
    } else if (tab.address === activeAddress) {
      kept.push(tab)
      seenHerdr.add(tab.address)
    }
  }

  for (const addr of normalizedLive) {
    if (seenHerdr.has(addr) || dismissedSet.has(addr)) continue
    kept.push({
      id: herdrTabId(addr),
      kind: 'herdr',
      address: addr,
      spaceKey
    })
    seenHerdr.add(addr)
  }

  if (activeAddress && !seenHerdr.has(activeAddress)) {
    kept.push({
      id: herdrTabId(activeAddress),
      kind: 'herdr',
      address: activeAddress,
      spaceKey
    })
  }

  const unchanged =
    kept.length === currentList.length && kept.every((tab, idx) => tab.id === currentList[idx]?.id)
  if (!unchanged) {
    setSpaceList(spaceKey, kept)
  }
}

export function setLastHerdrAddressForGroup(groupKey: string, address: string): void {
  const key = groupKey.trim()
  const addr = address.trim()
  if (!key || !addr) return
  if (lastHerdrAddressByGroup.value[key] === addr) return
  lastHerdrAddressByGroup.value = {
    ...lastHerdrAddressByGroup.value,
    [key]: addr
  }
}

export function getLastHerdrAddressForGroup(groupKey: string): string | null {
  return lastHerdrAddressByGroup.value[groupKey.trim()] ?? null
}

export function closeHerdrTabEverywhere(address: string): void {
  const normalizedAddress = address.trim()
  const targetId = herdrTabId(normalizedAddress)
  let changed = false
  const nextMap: Record<string, SpaceWorkspaceTab[]> = {}
  for (const [spaceKey, list] of Object.entries(spaceTabsMap.value)) {
    const filtered = list.filter((tab) => tab.id !== targetId)
    if (filtered.length !== list.length) changed = true
    if (filtered.length > 0) nextMap[spaceKey] = filtered
  }
  if (changed) {
    spaceTabsMap.value = nextMap
    persistState()
  }
}

export function attachBrowserTabToSpace(
  browserTabId: string,
  spaceKey: string,
  conversationId?: string | null
): SpaceWorkspaceTab {
  const normalizedConv =
    typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim() : undefined
  const binding: BrowserTabScopeBinding = {
    spaceKey,
    ...(normalizedConv ? { conversationId: normalizedConv } : {})
  }
  browserTabBindings.value = {
    ...browserTabBindings.value,
    [browserTabId]: binding
  }

  // Ensure the browser tab is owned by only one space.
  const nextMap: Record<string, SpaceWorkspaceTab[]> = { ...spaceTabsMap.value }
  for (const [otherSpace, list] of Object.entries(nextMap)) {
    if (otherSpace === spaceKey) continue
    const filtered = list.filter(
      (tab) => !(tab.kind === 'browser' && tab.browserTabId === browserTabId)
    )
    if (filtered.length !== list.length) {
      if (filtered.length === 0) delete nextMap[otherSpace]
      else nextMap[otherSpace] = filtered
    }
  }
  spaceTabsMap.value = nextMap

  const id = spaceBrowserTabId(browserTabId)
  const currentList = getSpaceTabs(spaceKey)
  const existing = currentList.find((tab) => tab.id === id)
  if (existing) {
    persistState()
    return existing
  }

  const created: SpaceWorkspaceTab = {
    id,
    kind: 'browser',
    browserTabId,
    spaceKey,
    ...(normalizedConv ? { conversationId: normalizedConv } : {})
  }
  setSpaceList(spaceKey, [...currentList, created])
  return created
}

export function resolveBrowserTabSpaceKey(
  tab: Pick<BrowserTabState, 'id' | 'url'>,
  resolveConversationSpace?: (conversationId: string) => string | null
): string | null {
  const explicit = browserTabBindings.value[tab.id]
  if (explicit && isSpaceScopeKey(explicit.spaceKey)) {
    return explicit.spaceKey
  }
  const preview = parseBrowserFilePreviewUrl(tab.url)
  if (preview?.conversationId && resolveConversationSpace) {
    return resolveConversationSpace(preview.conversationId)
  }
  return null
}

export function syncBrowserTabsWithSpaces(
  liveTabs: readonly BrowserTabState[],
  resolveConversationSpace?: (conversationId: string) => string | null
): void {
  const liveIds = new Set(liveTabs.map((tab) => tab.id))
  let bindingsChanged = false
  const nextBindings: Record<string, BrowserTabScopeBinding> = {}

  for (const [tabId, binding] of Object.entries(browserTabBindings.value)) {
    if (liveIds.has(tabId)) {
      nextBindings[tabId] = binding
    } else {
      bindingsChanged = true
    }
  }

  // Auto-bind any live tuff://preview tab that carries a conversationId so reloads stay scoped.
  for (const tab of liveTabs) {
    if (isDeprecatedInternalBrowserUrl(tab.url)) continue
    if (nextBindings[tab.id]) continue
    const preview = parseBrowserFilePreviewUrl(tab.url)
    if (preview?.conversationId && resolveConversationSpace) {
      const inferredSpace = resolveConversationSpace(preview.conversationId)
      if (inferredSpace && isSpaceScopeKey(inferredSpace)) {
        nextBindings[tab.id] = {
          spaceKey: inferredSpace,
          conversationId: preview.conversationId
        }
        bindingsChanged = true
      }
    }
  }

  if (bindingsChanged) {
    browserTabBindings.value = nextBindings
  }

  let mapChanged = false
  const nextMap: Record<string, SpaceWorkspaceTab[]> = {}
  for (const [spaceKey, list] of Object.entries(spaceTabsMap.value)) {
    const filtered = list.filter((tab) => {
      if (tab.kind !== 'browser') return true
      if (!liveIds.has(tab.browserTabId)) return false
      const binding = nextBindings[tab.browserTabId]
      return !binding || binding.spaceKey === spaceKey
    })
    if (filtered.length !== list.length) mapChanged = true
    if (filtered.length > 0) nextMap[spaceKey] = filtered
  }

  // Ensure every space-bound live browser tab appears in its owning space tab list.
  for (const [browserTabId, binding] of Object.entries(nextBindings)) {
    const list = nextMap[binding.spaceKey] ?? []
    const id = spaceBrowserTabId(browserTabId)
    if (!list.some((tab) => tab.id === id)) {
      const appended: SpaceWorkspaceTab = {
        id,
        kind: 'browser',
        browserTabId,
        spaceKey: binding.spaceKey,
        ...(binding.conversationId ? { conversationId: binding.conversationId } : {})
      }
      nextMap[binding.spaceKey] = [...list, appended].slice(-MAX_TABS_PER_SPACE)
      mapChanged = true
    }
  }

  if (mapChanged) {
    spaceTabsMap.value = nextMap
  }
  if (bindingsChanged || mapChanged) {
    persistState()
  }
}

export function removeSpaceTab(
  spaceKey: string,
  tabId: string
): { removed: SpaceWorkspaceTab | null; nextTab: SpaceWorkspaceTab | null } {
  const list = getSpaceTabs(spaceKey)
  const index = list.findIndex((tab) => tab.id === tabId)
  if (index < 0) return { removed: null, nextTab: null }

  const removed = list[index]!
  const remaining = list.filter((tab) => tab.id !== tabId)
  setSpaceList(spaceKey, remaining)

  if (removed.kind === 'herdr' && isHerdrSpaceKey(spaceKey)) {
    const existing = dismissedHerdrTabsByScope.value[spaceKey] ?? []
    if (!existing.includes(removed.address)) {
      dismissedHerdrTabsByScope.value = {
        ...dismissedHerdrTabsByScope.value,
        [spaceKey]: [...existing, removed.address]
      }
    }
  }

  if (removed.kind === 'browser' && browserTabBindings.value[removed.browserTabId]) {
    const nextBindings = { ...browserTabBindings.value }
    delete nextBindings[removed.browserTabId]
    browserTabBindings.value = nextBindings
    persistState()
  }

  const nextTab = remaining[index] ?? remaining[index - 1] ?? null
  return { removed, nextTab }
}

export function closeConversationTabEverywhere(conversationId: string): void {
  const targetId = conversationTabId(conversationId)
  let changed = false
  const nextMap: Record<string, SpaceWorkspaceTab[]> = {}
  for (const [spaceKey, list] of Object.entries(spaceTabsMap.value)) {
    const filtered = list.filter((tab) => tab.id !== targetId)
    if (filtered.length !== list.length) changed = true
    if (filtered.length > 0) nextMap[spaceKey] = filtered
  }
  if (changed) {
    spaceTabsMap.value = nextMap
    persistState()
  }
}

export function closeSpaceTabsBulk(
  spaceKey: string,
  targetTabId: string,
  mode: 'close-others' | 'close-left' | 'close-right'
): { removedBrowserTabIds: string[]; keptTabs: SpaceWorkspaceTab[] } {
  const list = getSpaceTabs(spaceKey)
  const index = list.findIndex((tab) => tab.id === targetTabId)
  if (index < 0) return { removedBrowserTabIds: [], keptTabs: list }

  const keptTabs: SpaceWorkspaceTab[] = []
  const removedBrowserTabIds: string[] = []
  const removedHerdrAddresses: string[] = []

  list.forEach((tab, currentIndex) => {
    const remove =
      mode === 'close-others'
        ? currentIndex !== index
        : mode === 'close-left'
          ? currentIndex < index
          : currentIndex > index
    if (remove) {
      if (tab.kind === 'browser') removedBrowserTabIds.push(tab.browserTabId)
      if (tab.kind === 'herdr') removedHerdrAddresses.push(tab.address)
    } else {
      keptTabs.push(tab)
    }
  })

  if (keptTabs.length !== list.length) {
    setSpaceList(spaceKey, keptTabs)
    if (removedHerdrAddresses.length > 0 && isHerdrSpaceKey(spaceKey)) {
      const existing = new Set(dismissedHerdrTabsByScope.value[spaceKey] ?? [])
      for (const addr of removedHerdrAddresses) existing.add(addr)
      dismissedHerdrTabsByScope.value = {
        ...dismissedHerdrTabsByScope.value,
        [spaceKey]: [...existing]
      }
    }
    if (removedBrowserTabIds.length > 0) {
      const nextBindings = { ...browserTabBindings.value }
      for (const id of removedBrowserTabIds) delete nextBindings[id]
      browserTabBindings.value = nextBindings
      persistState()
    }
  }

  return { removedBrowserTabIds, keptTabs }
}

export function reorderSpaceTab(
  spaceKey: string,
  tabId: string,
  beforeTabId: string | null
): boolean {
  const list = getSpaceTabs(spaceKey)
  const fromIndex = list.findIndex((tab) => tab.id === tabId)
  if (fromIndex < 0) return false
  if (beforeTabId === tabId) return false

  const next = list.slice()
  const [moved] = next.splice(fromIndex, 1)
  if (!moved) return false

  if (beforeTabId === null) {
    next.push(moved)
  } else {
    const targetIndex = next.findIndex((tab) => tab.id === beforeTabId)
    if (targetIndex < 0) next.push(moved)
    else next.splice(targetIndex, 0, moved)
  }

  setSpaceList(spaceKey, next)
  return true
}

export function resetShellWorkspaceTabsForTests(): void {
  lastWorkspaceScope.value = TEMPORARY_SPACE_KEY
  hasExplicitWorkspaceScope.value = false
  spaceTabsMap.value = {}
  browserTabBindings.value = {}
  dismissedHerdrTabsByScope.value = {}
  lastHerdrAddressByGroup.value = {}
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY)
    } catch {
      // ignore
    }
  }
}

export function useShellWorkspaceTabs() {
  return {
    lastWorkspaceScope: computed(() => lastWorkspaceScope.value),
    spaceTabsMap: computed(() => spaceTabsMap.value),
    browserTabBindings: computed(() => browserTabBindings.value),
    setLastWorkspaceScope,
    getSpaceTabs,
    ensureDraftTab,
    ensureConversationTab,
    ensureHerdrTab,
    syncHerdrProjectTabs,
    setLastHerdrAddressForGroup,
    getLastHerdrAddressForGroup,
    attachBrowserTabToSpace,
    resolveBrowserTabSpaceKey,
    syncBrowserTabsWithSpaces,
    removeSpaceTab,
    closeConversationTabEverywhere,
    closeHerdrTabEverywhere,
    closeSpaceTabsBulk,
    reorderSpaceTab
  }
}
