import type { StreamMarkdownCodePreview } from '@talex-touch/tuffex-ai/stream-markdown'
import type { Ref } from 'vue'
import { hasWindow } from '@talex-touch/utils/env'
import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue'
import { basenameOfPath } from '~/modules/browser-workspace/preview-url'

export type SidePanelWorkspaceKind =
  | 'files'
  | 'git'
  | 'canvas'
  | 'review'
  | 'terminal'
  | 'outputs'
  | 'sources'
  | 'work'
  | 'context'
  | 'plugins'

export type SidePanelTab =
  | {
      id: string
      kind: 'file'
      title: string
      path: string
      displayPath: string
      line?: number
      refreshToken: number
    }
  | {
      id: string
      kind: 'web'
      title: string
      url: string
      favicon?: string | null
    }
  | {
      id: string
      kind: 'code'
      title: string
      lang: string
      srcdoc: string
    }
  | {
      id: string
      kind: SidePanelWorkspaceKind
      title: string
    }

export type SidePanelRecentItem =
  | {
      id: string
      kind: 'file'
      title: string
      path: string
      displayPath: string
      updatedAt: number
    }
  | {
      id: string
      kind: 'web'
      title: string
      url: string
      updatedAt: number
    }

export const SIDE_PANEL_DEFAULT_WIDTH = 460
export const SIDE_PANEL_MIN_WIDTH = 320
export const SIDE_PANEL_MAX_WIDTH = 840
/**
 * Minimum width reserved for the conversation column beside the docked side panel so the header,
 * message lane, and composer toolbar never get crushed or push controls out of the composer box.
 */
export const HOME_BODY_MIN_WIDTH = 480
const WIDTH_STORAGE_KEY = 'tuff.home.sidePanelWidth'
const STATE_BY_SPACE_STORAGE_KEY = 'tuff.home.sidePanelStateBySpace.v1'
const RECENTS_BY_SPACE_STORAGE_KEY = 'tuff.home.sidePanelRecentsBySpace.v1'
const DEFAULT_SPACE_KEY = 'space:default'
const MAX_PERSISTED_SPACES = 40
const MAX_PERSISTED_TABS = 20
const MAX_RECENT_ITEMS = 8
const TITLE_PATTERN = /<title[^>]*>([^<]*)<\/title>/i
const SENSITIVE_URL_PARAM_RE =
  /^(?:access_token|id_token|refresh_token|token|auth|auth_token|api_?key|secret|client_secret|password|passwd|pwd|code|session|session_id|signature|sig|credential|jwt|bearer|key|x-api-key)$/i

const WORKSPACE_KINDS = new Set<SidePanelWorkspaceKind>([
  'files',
  'git',
  'canvas',
  'review',
  'terminal',
  'outputs',
  'sources',
  'work',
  'context',
  'plugins'
])

const DEFAULT_WORKSPACE_TITLES: Record<SidePanelWorkspaceKind, string> = {
  files: 'Files',
  git: 'Git',
  canvas: 'Canvas',
  review: 'Review',
  terminal: 'Terminal',
  outputs: 'Outputs',
  sources: 'Sources',
  work: 'Activity',
  context: 'Context',
  plugins: 'Plugins'
}

export function resolveWorkspaceTabTitle(kind: SidePanelWorkspaceKind, title?: string): string {
  const normalized = typeof title === 'string' ? title.trim() : ''
  return normalized || DEFAULT_WORKSPACE_TITLES[kind]
}

function isWorkspaceKind(value: unknown): value is SidePanelWorkspaceKind {
  return typeof value === 'string' && WORKSPACE_KINDS.has(value as SidePanelWorkspaceKind)
}

function hasUrlCredentials(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.username || parsed.password) return true
    for (const [paramKey, paramValue] of parsed.searchParams.entries()) {
      if (paramValue && SENSITIVE_URL_PARAM_RE.test(paramKey)) {
        return true
      }
    }
    const rawHash = parsed.hash.replace(/^#/, '')
    if (rawHash.includes('=')) {
      const hashQuery = rawHash.includes('?') ? rawHash.slice(rawHash.indexOf('?') + 1) : rawHash
      const hashParams = new URLSearchParams(hashQuery)
      for (const [hashKey, hashValue] of hashParams.entries()) {
        if (hashValue && SENSITIVE_URL_PARAM_RE.test(hashKey)) {
          return true
        }
      }
    }
    return false
  } catch {
    return false
  }
}

interface StoredSidePanelState {
  panelOpen: boolean
  activeTabId: string | null
  tabs: SidePanelTab[]
}

function emptyStoredPanelState(): StoredSidePanelState {
  return { panelOpen: false, activeTabId: null, tabs: [] }
}

function sanitizeStoredTab(raw: unknown): SidePanelTab | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const title = typeof item.title === 'string' ? item.title.trim() : ''
  const kind = item.kind
  if (!id || !title || typeof kind !== 'string') return null

  if (kind === 'file') {
    const filePath = typeof item.path === 'string' ? item.path.trim() : ''
    if (!filePath) return null
    const displayPath =
      typeof item.displayPath === 'string' && item.displayPath.trim()
        ? item.displayPath.trim()
        : filePath
    const line = typeof item.line === 'number' && Number.isFinite(item.line) ? item.line : undefined
    return {
      id,
      kind: 'file',
      title,
      path: filePath,
      displayPath,
      ...(line !== undefined ? { line } : {}),
      refreshToken: 0
    }
  }

  if (kind === 'web') {
    const url = typeof item.url === 'string' ? item.url.trim() : ''
    if (url && hasUrlCredentials(url)) return null
    const favicon = typeof item.favicon === 'string' ? item.favicon : null
    return {
      id,
      kind: 'web',
      title,
      url,
      favicon
    }
  }

  if (isWorkspaceKind(kind)) {
    return {
      id,
      kind,
      title
    }
  }

  return null
}

function sanitizeStoredPanelState(raw: unknown): StoredSidePanelState {
  if (!raw || typeof raw !== 'object') return emptyStoredPanelState()
  const parsed = raw as Partial<StoredSidePanelState>
  const seenIds = new Set<string>()
  const tabs: SidePanelTab[] = []
  if (Array.isArray(parsed.tabs)) {
    for (const candidate of parsed.tabs) {
      const clean = sanitizeStoredTab(candidate)
      if (!clean || seenIds.has(clean.id)) continue
      seenIds.add(clean.id)
      tabs.push(clean)
      if (tabs.length >= MAX_PERSISTED_TABS) break
    }
  }
  const rawActiveId = typeof parsed.activeTabId === 'string' ? parsed.activeTabId : null
  const activeTabId = rawActiveId && seenIds.has(rawActiveId) ? rawActiveId : null
  const panelOpen = parsed.panelOpen === true
  return { panelOpen, activeTabId, tabs }
}

function readAllStoredPanelStates(): Record<string, StoredSidePanelState> {
  if (!hasWindow()) return {}
  try {
    const raw = window.localStorage.getItem(STATE_BY_SPACE_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, StoredSidePanelState> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (!key.trim()) continue
      result[key] = sanitizeStoredPanelState(value)
    }
    return result
  } catch {
    return {}
  }
}

function readStoredPanelStateForSpace(spaceKey: string): StoredSidePanelState {
  const all = readAllStoredPanelStates()
  return all[spaceKey] ?? emptyStoredPanelState()
}

function writeStoredPanelStateForSpace(spaceKey: string, state: StoredSidePanelState): void {
  if (!hasWindow() || !spaceKey.trim()) return
  try {
    const serializableTabs = state.tabs
      .filter((tab) => tab.kind !== 'code' && !(tab.kind === 'web' && hasUrlCredentials(tab.url)))
      .slice(0, MAX_PERSISTED_TABS)
    const activeTabId =
      state.activeTabId && serializableTabs.some((tab) => tab.id === state.activeTabId)
        ? state.activeTabId
        : null
    const all = readAllStoredPanelStates()
    delete all[spaceKey]
    all[spaceKey] = {
      panelOpen: state.panelOpen,
      activeTabId,
      tabs: serializableTabs
    }
    const keys = Object.keys(all)
    if (keys.length > MAX_PERSISTED_SPACES) {
      for (const staleKey of keys.slice(0, keys.length - MAX_PERSISTED_SPACES)) {
        delete all[staleKey]
      }
    }
    window.localStorage.setItem(STATE_BY_SPACE_STORAGE_KEY, JSON.stringify(all))
  } catch {
    // ignore storage failures
  }
}

function sanitizeStoredRecentsList(raw: unknown): SidePanelRecentItem[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const recents: SidePanelRecentItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : 0
    if (item.kind === 'file') {
      const filePath = typeof item.path === 'string' ? item.path.trim() : ''
      if (!filePath) continue
      const key = `file:${filePath}`
      if (seen.has(key)) continue
      seen.add(key)
      const displayPath =
        typeof item.displayPath === 'string' && item.displayPath.trim()
          ? item.displayPath.trim()
          : filePath
      const title =
        typeof item.title === 'string' && item.title.trim()
          ? item.title.trim()
          : basenameOfPath(displayPath)
      recents.push({ id: key, kind: 'file', title, path: filePath, displayPath, updatedAt })
    } else if (item.kind === 'web') {
      const url = typeof item.url === 'string' ? item.url.trim() : ''
      if (!url || hasUrlCredentials(url)) continue
      const key = `web:${url}`
      if (seen.has(key)) continue
      seen.add(key)
      const title =
        typeof item.title === 'string' && item.title.trim()
          ? item.title.trim()
          : formatHostTitle(url)
      recents.push({ id: key, kind: 'web', title, url, updatedAt })
    }
    if (recents.length >= MAX_RECENT_ITEMS) break
  }
  return recents
}

function readAllStoredRecents(): Record<string, SidePanelRecentItem[]> {
  if (!hasWindow()) return {}
  try {
    const raw = window.localStorage.getItem(RECENTS_BY_SPACE_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, SidePanelRecentItem[]> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (!key.trim()) continue
      result[key] = sanitizeStoredRecentsList(value)
    }
    return result
  } catch {
    return {}
  }
}

function readStoredRecentsForSpace(spaceKey: string): SidePanelRecentItem[] {
  const all = readAllStoredRecents()
  return all[spaceKey] ?? []
}

function writeStoredRecentsForSpace(spaceKey: string, items: SidePanelRecentItem[]): void {
  if (!hasWindow() || !spaceKey.trim()) return
  try {
    const safeItems = items
      .filter((item) => !(item.kind === 'web' && hasUrlCredentials(item.url)))
      .slice(0, MAX_RECENT_ITEMS)
    const all = readAllStoredRecents()
    delete all[spaceKey]
    all[spaceKey] = safeItems
    const keys = Object.keys(all)
    if (keys.length > MAX_PERSISTED_SPACES) {
      for (const staleKey of keys.slice(0, keys.length - MAX_PERSISTED_SPACES)) {
        delete all[staleKey]
      }
    }
    window.localStorage.setItem(RECENTS_BY_SPACE_STORAGE_KEY, JSON.stringify(all))
  } catch {
    // ignore storage failures
  }
}

function computeInitialSequence(tabs: SidePanelTab[]): number {
  let maxSeq = 0
  for (const tab of tabs) {
    const match = /^side-(?:file|web|code)-(\d+)$/.exec(tab.id)
    if (match?.[1]) {
      const value = Number(match[1])
      if (Number.isFinite(value) && value > maxSeq) maxSeq = value
    }
  }
  return maxSeq
}

export function clampSidePanelWidth(value: number, containerWidth?: number): number {
  const hasContainer =
    typeof containerWidth === 'number' && Number.isFinite(containerWidth) && containerWidth > 0
  const maxByContainer = hasContainer
    ? Math.max(
        SIDE_PANEL_MIN_WIDTH,
        Math.min(
          Math.floor(containerWidth * 0.68),
          Math.floor(containerWidth - HOME_BODY_MIN_WIDTH)
        )
      )
    : SIDE_PANEL_MAX_WIDTH
  const upper = Math.min(SIDE_PANEL_MAX_WIDTH, maxByContainer)
  if (!Number.isFinite(value)) return Math.min(SIDE_PANEL_DEFAULT_WIDTH, upper)
  return Math.max(SIDE_PANEL_MIN_WIDTH, Math.min(upper, Math.round(value)))
}

function readStoredWidth(): number {
  if (!hasWindow()) return SIDE_PANEL_DEFAULT_WIDTH
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY)
    if (!raw) return SIDE_PANEL_DEFAULT_WIDTH
    const parsed = Number(raw)
    return Number.isFinite(parsed)
      ? clampSidePanelWidth(parsed, window.innerWidth)
      : SIDE_PANEL_DEFAULT_WIDTH
  } catch {
    return SIDE_PANEL_DEFAULT_WIDTH
  }
}

function writeStoredWidth(width: number): void {
  if (!hasWindow()) return
  try {
    window.localStorage.setItem(WIDTH_STORAGE_KEY, String(width))
  } catch {
    // ignore storage failures
  }
}

function formatHostTitle(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.hostname.replace(/^www\./, '') || url
  } catch {
    return url
  }
}

export interface UseHomeSidePanelOptions {
  /**
   * Owning Space scope key (e.g. `space:project:<id>`, `space:temporary`, `space:herdr`).
   * Sidebar open state, tabs, active tab, and recent items are isolated per Space.
   */
  spaceKey?: Ref<string>
  /**
   * Combined horizontal width (px) shared by the conversation pane and the docked side panel.
   * Falls back to `window.innerWidth` when omitted or unavailable.
   */
  getAvailableWidth?: () => number | undefined
}

interface SpaceSidePanelSnapshot {
  panelOpen: boolean
  activeTabId: string | null
  tabs: SidePanelTab[]
  recentItems: SidePanelRecentItem[]
}

export function useHomeSidePanel(
  conversationId: Ref<string | null>,
  options: UseHomeSidePanelOptions = {}
) {
  const activeSpaceKey = computed(() => options.spaceKey?.value?.trim() || DEFAULT_SPACE_KEY)
  const spaceMemoryCache = new Map<string, SpaceSidePanelSnapshot>()

  const initialSpace = activeSpaceKey.value
  const initialState = readStoredPanelStateForSpace(initialSpace)
  const panelOpen = ref(initialState.panelOpen)
  const panelWidth = ref<number>(readStoredWidth())
  const isResizing = ref(false)
  const tabs = ref<SidePanelTab[]>(initialState.tabs)
  /** `null` displays the Launcher / New Tab hub inside the docked right sidebar. */
  const activeTabId = ref<string | null>(initialState.activeTabId)
  const recentItems = ref<SidePanelRecentItem[]>(readStoredRecentsForSpace(initialSpace))

  const codeNumbering = new Map<string, number>()
  let sequence = computeInitialSequence(initialState.tabs)
  let isSwitchingSpace = false

  const activeTab = computed(() => tabs.value.find((tab) => tab.id === activeTabId.value) ?? null)

  function syncSpaceMemorySnapshot(spaceKey: string): void {
    spaceMemoryCache.set(spaceKey, {
      panelOpen: panelOpen.value,
      activeTabId: activeTabId.value,
      tabs: [...tabs.value],
      recentItems: [...recentItems.value]
    })
  }

  function recordRecentFile(path: string, displayPath: string): void {
    const cleanPath = path.trim()
    if (!cleanPath) return
    const cleanDisplay = displayPath.trim() || cleanPath
    const entry: SidePanelRecentItem = {
      id: `file:${cleanPath}`,
      kind: 'file',
      title: basenameOfPath(cleanDisplay),
      path: cleanPath,
      displayPath: cleanDisplay,
      updatedAt: Date.now()
    }
    recentItems.value = [entry, ...recentItems.value.filter((item) => item.id !== entry.id)].slice(
      0,
      MAX_RECENT_ITEMS
    )
    const spaceKey = activeSpaceKey.value
    syncSpaceMemorySnapshot(spaceKey)
    writeStoredRecentsForSpace(spaceKey, recentItems.value)
  }

  function recordRecentWeb(url: string, title?: string): void {
    const cleanUrl = url.trim()
    if (!cleanUrl || hasUrlCredentials(cleanUrl)) return
    const entry: SidePanelRecentItem = {
      id: `web:${cleanUrl}`,
      kind: 'web',
      title: title?.trim() || formatHostTitle(cleanUrl),
      url: cleanUrl,
      updatedAt: Date.now()
    }
    recentItems.value = [entry, ...recentItems.value.filter((item) => item.id !== entry.id)].slice(
      0,
      MAX_RECENT_ITEMS
    )
    const spaceKey = activeSpaceKey.value
    syncSpaceMemorySnapshot(spaceKey)
    writeStoredRecentsForSpace(spaceKey, recentItems.value)
  }

  function removeRecentItem(id: string): void {
    recentItems.value = recentItems.value.filter((item) => item.id !== id)
    const spaceKey = activeSpaceKey.value
    syncSpaceMemorySnapshot(spaceKey)
    writeStoredRecentsForSpace(spaceKey, recentItems.value)
  }

  function clearRecentItems(): void {
    recentItems.value = []
    const spaceKey = activeSpaceKey.value
    syncSpaceMemorySnapshot(spaceKey)
    writeStoredRecentsForSpace(spaceKey, [])
  }

  function resolveContainerWidth(): number | undefined {
    const width = options.getAvailableWidth?.()
    if (typeof width === 'number' && Number.isFinite(width) && width > 0) {
      return width
    }
    return hasWindow() ? window.innerWidth : undefined
  }

  function openLauncher(): void {
    activeTabId.value = null
    panelOpen.value = true
  }

  function openFileTab(payload: { path: string; displayPath?: string; line?: number }): string {
    const normalizedPath = payload.path.trim()
    if (!normalizedPath) return ''
    const displayPath = payload.displayPath?.trim() || normalizedPath
    recordRecentFile(normalizedPath, displayPath)
    const existing = tabs.value.find(
      (tab): tab is Extract<SidePanelTab, { kind: 'file' }> =>
        tab.kind === 'file' && tab.path === normalizedPath
    )
    if (existing) {
      tabs.value = tabs.value.map((tab) =>
        tab.id === existing.id && tab.kind === 'file'
          ? {
              ...tab,
              displayPath,
              ...(payload.line !== undefined ? { line: payload.line } : {}),
              refreshToken: tab.refreshToken + 1
            }
          : tab
      )
      activeTabId.value = existing.id
      panelOpen.value = true
      return existing.id
    }
    const id = `side-file-${++sequence}`
    const title = basenameOfPath(displayPath)
    tabs.value = [
      ...tabs.value,
      {
        id,
        kind: 'file',
        title,
        path: normalizedPath,
        displayPath,
        ...(payload.line !== undefined ? { line: payload.line } : {}),
        refreshToken: 0
      }
    ]
    activeTabId.value = id
    panelOpen.value = true
    return id
  }

  function openWebTab(payload: { url: string; title?: string }): string {
    const url = payload.url.trim()
    if (!url) return ''
    recordRecentWeb(url, payload.title)
    const existing = tabs.value.find(
      (tab): tab is Extract<SidePanelTab, { kind: 'web' }> => tab.kind === 'web' && tab.url === url
    )
    if (existing) {
      activeTabId.value = existing.id
      panelOpen.value = true
      return existing.id
    }
    const id = `side-web-${++sequence}`
    tabs.value = [
      ...tabs.value,
      {
        id,
        kind: 'web',
        title: payload.title?.trim() || formatHostTitle(url),
        url,
        favicon: null
      }
    ]
    activeTabId.value = id
    panelOpen.value = true
    return id
  }

  function openBlankWebTab(title = 'Browser'): string {
    const existingBlank = tabs.value.find(
      (tab): tab is Extract<SidePanelTab, { kind: 'web' }> => tab.kind === 'web' && !tab.url
    )
    if (existingBlank) {
      activeTabId.value = existingBlank.id
      panelOpen.value = true
      return existingBlank.id
    }
    const id = `side-web-${++sequence}`
    tabs.value = [
      ...tabs.value,
      {
        id,
        kind: 'web',
        title,
        url: '',
        favicon: null
      }
    ]
    activeTabId.value = id
    panelOpen.value = true
    return id
  }

  function openCodeTab(preview: StreamMarkdownCodePreview): string {
    const existing = tabs.value.find(
      (tab): tab is Extract<SidePanelTab, { kind: 'code' }> =>
        tab.kind === 'code' && tab.lang === preview.lang && tab.srcdoc === preview.srcdoc
    )
    if (existing) {
      activeTabId.value = existing.id
      panelOpen.value = true
      return existing.id
    }
    const declared = TITLE_PATTERN.exec(preview.code)?.[1]?.trim()
    let title = declared
    if (!title) {
      const next = (codeNumbering.get(preview.lang) ?? 0) + 1
      codeNumbering.set(preview.lang, next)
      title = `${preview.lang.toUpperCase()} ${next}`
    }
    const id = `side-code-${++sequence}`
    tabs.value = [
      ...tabs.value,
      {
        id,
        kind: 'code',
        title,
        lang: preview.lang,
        srcdoc: preview.srcdoc
      }
    ]
    activeTabId.value = id
    panelOpen.value = true
    return id
  }

  function openWorkspaceTab(kind: SidePanelWorkspaceKind, title?: string): string {
    const resolvedTitle = resolveWorkspaceTabTitle(kind, title)
    const existing = tabs.value.find((tab) => tab.kind === kind)
    if (existing) {
      if (title && title.trim() && existing.title !== resolvedTitle) {
        tabs.value = tabs.value.map((tab) =>
          tab.id === existing.id && tab.kind === kind ? { ...tab, title: resolvedTitle } : tab
        )
      }
      activeTabId.value = existing.id
      panelOpen.value = true
      return existing.id
    }
    const id = `side-${kind}`
    tabs.value = [...tabs.value, { id, kind, title: resolvedTitle }]
    activeTabId.value = id
    panelOpen.value = true
    return id
  }

  function updateWebTab(
    id: string,
    patch: { url?: string; title?: string; favicon?: string | null }
  ): void {
    let recordedUrl = ''
    let recordedTitle = ''
    tabs.value = tabs.value.map((tab) => {
      if (tab.id !== id || tab.kind !== 'web') return tab
      const nextUrl = patch.url !== undefined ? patch.url : tab.url
      const nextTitle =
        patch.title !== undefined && patch.title.trim()
          ? patch.title.trim()
          : nextUrl
            ? formatHostTitle(nextUrl)
            : tab.title
      if (nextUrl.trim()) {
        recordedUrl = nextUrl
        recordedTitle = nextTitle
      }
      return {
        ...tab,
        url: nextUrl,
        title: nextTitle,
        favicon: patch.favicon !== undefined ? patch.favicon : tab.favicon
      }
    })
    if (recordedUrl) {
      recordRecentWeb(recordedUrl, recordedTitle)
    }
  }

  function updateFileTab(id: string, patch: { path: string; displayPath?: string }): void {
    const nextPath = patch.path.trim()
    if (!nextPath) return
    const displayPath = patch.displayPath?.trim() || nextPath
    recordRecentFile(nextPath, displayPath)
    tabs.value = tabs.value.map((tab) => {
      if (tab.id !== id || tab.kind !== 'file') return tab
      return {
        ...tab,
        path: nextPath,
        displayPath,
        title: basenameOfPath(displayPath),
        line: undefined,
        refreshToken: tab.refreshToken + 1
      }
    })
  }

  function selectTab(id: string | null): void {
    if (id === null) {
      activeTabId.value = null
      return
    }
    if (tabs.value.some((tab) => tab.id === id)) {
      activeTabId.value = id
    }
  }

  function closeTab(id: string): void {
    const index = tabs.value.findIndex((tab) => tab.id === id)
    if (index < 0) return
    tabs.value = tabs.value.filter((tab) => tab.id !== id)
    if (activeTabId.value === id) {
      activeTabId.value = tabs.value[Math.min(index, tabs.value.length - 1)]?.id ?? null
    }
  }

  function closeOtherTabs(keepId: string): void {
    const kept = tabs.value.find((tab) => tab.id === keepId)
    if (!kept) return
    tabs.value = [kept]
    activeTabId.value = kept.id
  }

  function closeAllTabs(): void {
    tabs.value = []
    activeTabId.value = null
  }

  function closeTabsByKind(kind: SidePanelWorkspaceKind): void {
    if (!tabs.value.some((tab) => tab.kind === kind)) return
    const nextTabs = tabs.value.filter((tab) => tab.kind !== kind)
    tabs.value = nextTabs
    if (activeTabId.value && !nextTabs.some((tab) => tab.id === activeTabId.value)) {
      activeTabId.value = nextTabs[0]?.id ?? null
    }
  }

  function resetWidth(): void {
    panelWidth.value = clampSidePanelWidth(SIDE_PANEL_DEFAULT_WIDTH, resolveContainerWidth())
    writeStoredWidth(panelWidth.value)
  }

  let stopActiveResize: (() => void) | null = null

  function startResize(event: PointerEvent): void {
    if (!hasWindow()) return
    stopActiveResize?.()
    event.preventDefault()
    isResizing.value = true

    const handle = event.currentTarget
    if (handle instanceof HTMLElement) {
      try {
        handle.setPointerCapture(event.pointerId)
      } catch {
        // best-effort pointer capture
      }
    }

    const startX = event.clientX
    // Start from the visually clamped width so dragging back after a container shrink has no dead zone.
    const startWidth = clampSidePanelWidth(panelWidth.value, resolveContainerWidth())
    panelWidth.value = startWidth
    let pendingX: number | null = null
    let frame: number | null = null

    const flush = (): void => {
      frame = null
      if (pendingX === null) return
      const delta = startX - pendingX
      panelWidth.value = clampSidePanelWidth(startWidth + delta, resolveContainerWidth())
    }

    const onMove = (moveEvent: PointerEvent): void => {
      pendingX = moveEvent.clientX
      if (frame === null) {
        frame = requestAnimationFrame(flush)
      }
    }

    const cleanupListeners = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      pendingX = null
      isResizing.value = false
      if (stopActiveResize === cleanupListeners) {
        stopActiveResize = null
      }
    }

    const onEnd = (endEvent: PointerEvent): void => {
      cleanupListeners()
      const delta = startX - endEvent.clientX
      panelWidth.value = clampSidePanelWidth(startWidth + delta, resolveContainerWidth())
      writeStoredWidth(panelWidth.value)
    }

    stopActiveResize = cleanupListeners
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopActiveResize?.()
    })
  }

  watch(
    [panelOpen, activeTabId, tabs],
    ([open, activeId, currentTabs]) => {
      if (isSwitchingSpace) return
      const spaceKey = activeSpaceKey.value
      syncSpaceMemorySnapshot(spaceKey)
      writeStoredPanelStateForSpace(spaceKey, {
        panelOpen: open,
        activeTabId: activeId,
        tabs: currentTabs
      })
    },
    { flush: 'sync' }
  )

  watch(
    activeSpaceKey,
    (nextSpace, prevSpace) => {
      if (nextSpace === prevSpace) return
      if (prevSpace) {
        syncSpaceMemorySnapshot(prevSpace)
        writeStoredPanelStateForSpace(prevSpace, {
          panelOpen: panelOpen.value,
          activeTabId: activeTabId.value,
          tabs: tabs.value
        })
        writeStoredRecentsForSpace(prevSpace, recentItems.value)
      }

      isSwitchingSpace = true
      try {
        const cached = spaceMemoryCache.get(nextSpace)
        if (cached) {
          panelOpen.value = cached.panelOpen
          tabs.value = [...cached.tabs]
          activeTabId.value = cached.activeTabId
          recentItems.value = [...cached.recentItems]
        } else {
          const stored = readStoredPanelStateForSpace(nextSpace)
          panelOpen.value = stored.panelOpen
          tabs.value = stored.tabs
          activeTabId.value = stored.activeTabId
          recentItems.value = readStoredRecentsForSpace(nextSpace)
        }
        sequence = Math.max(sequence, computeInitialSequence(tabs.value))
        codeNumbering.clear()
      } finally {
        isSwitchingSpace = false
      }
    },
    { flush: 'sync' }
  )

  watch([activeSpaceKey, conversationId], ([nextSpace, next], [prevSpace, previous]) => {
    if (nextSpace !== prevSpace) return
    if (next === previous) return
    // Initial hydration (null -> first active conversation) preserves persisted tabs.
    if (previous === null) return
    // Switching conversations within the SAME Space clears thread-bound preview tabs while
    // preserving Space workspace tools, web tabs, plugins, and sidebar layout.
    tabs.value = tabs.value.filter(
      (tab) =>
        tab.kind === 'web' ||
        tab.kind === 'plugins' ||
        tab.kind === 'files' ||
        tab.kind === 'git' ||
        tab.kind === 'canvas' ||
        tab.kind === 'terminal'
    )
    if (activeTabId.value && !tabs.value.some((tab) => tab.id === activeTabId.value)) {
      activeTabId.value = tabs.value[0]?.id ?? null
    }
    codeNumbering.clear()
  })

  return {
    panelOpen,
    panelWidth,
    isResizing,
    tabs,
    activeTabId,
    activeTab,
    recentItems,
    removeRecentItem,
    clearRecentItems,
    openLauncher,
    openFileTab,
    openWebTab,
    openBlankWebTab,
    openCodeTab,
    openWorkspaceTab,
    updateWebTab,
    updateFileTab,
    selectTab,
    closeTab,
    closeOtherTabs,
    closeAllTabs,
    closeTabsByKind,
    startResize,
    resetWidth
  }
}
