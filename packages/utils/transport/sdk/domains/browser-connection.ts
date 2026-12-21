import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

export const BROWSER_CONNECTION_DOMAIN = 'browser-connection'
export const BROWSER_CONNECTION_EVENT_PREFIX = `${BROWSER_CONNECTION_DOMAIN}:`
export const BROWSER_PROTOCOL_VERSION = 1
export const BROWSER_QA_SNAPSHOT_PROTOCOL_VERSION = 2
export const BROWSER_MAX_FRAME_BYTES = 768 * 1024
export const BROWSER_QA_SNAPSHOT_MAX_BYTES = 256 * 1024
export const BROWSER_QA_SNAPSHOT_MAX_TTL_MS = 60_000
export const BROWSER_QA_SNAPSHOT_MAX_CONSOLE_ENTRIES = 50
export const BROWSER_QA_SNAPSHOT_MAX_NETWORK_FAILURES = 50
export const BROWSER_QA_SNAPSHOT_MAX_DOM_NODES = 200
export const BROWSER_CONNECTION_MAX_SNAPSHOT_NODES = 100_000
export const BROWSER_CONNECTION_MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024
export const BROWSER_NATIVE_HOST_NAME = 'com.talex.tuff.browser'
// This manifest identity is the sole allowed Native Messaging caller.
export const BROWSER_EXTENSION_ID = 'dalmacfpdfmbedbaamfinhaikanpafcl'
export function browserAuthenticationChallenge(profileId: string, nonce: string): string {
  return `tuff-browser-connection:1\n${profileId}\n${nonce}`
}
/** Binds an ephemeral Main server identity to this fresh extension handshake. */
export function browserServerAuthenticationChallenge(clientNonce: string, nonce: string): string {
  return `tuff-browser-server:1\n${clientNonce}\n${nonce}`
}
export interface ChromeBookmarkNode {
  id: string
  parentId: string | null
  index: number
  title: string
  url: string | null
  modifiable: boolean
  /** Special roots can accept children even though their own identity is immutable. */
  canAddChildren: boolean
  folderType?: string
}
export interface ChromeTab {
  id: number
  windowId: number
  index: number
  title: string
  url: string
  active: boolean
  pinned: boolean
  groupId: number
}
export type BrowserBookmarkCommand =
  | { kind: 'create'; parentId: string; title: string; url?: string; index?: number }
  | { kind: 'update'; id: string; title: string; url?: string }
  | { kind: 'move'; id: string; parentId: string; index?: number }
  | { kind: 'remove'; id: string; recursive?: boolean }
export type BrowserChromeTabCommand =
  | { kind: 'create'; url: string; windowId?: number }
  | { kind: 'activate'; id: number }
  | { kind: 'navigate'; id: number; url: string }
  | { kind: 'move'; id: number; index: number; windowId?: number }
  | { kind: 'close'; id: number }
export interface BrowserBookmarkConflict {
  operationId: string
  title: string
  reason: string
}
export interface ChromeCookieRecord {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: 'no_restriction' | 'lax' | 'strict' | 'unspecified'
  expirationDate?: number
  storeId?: string
}
export interface ChromeCookieFilter {
  domain?: string
  domains?: string[]
  url?: string
}
export interface BrowserQaViewport {
  width: number
  height: number
  devicePixelRatio: number
  scrollX?: number
  scrollY?: number
}
export interface BrowserQaConsoleEntry {
  level: 'error' | 'warn'
  message: string
  source?: string
  line?: number
  timestamp: number
}
export interface BrowserQaNetworkFailure {
  url: string
  method: string
  status?: number
  errorText?: string
  resourceType?: string
  timestamp: number
}
export interface BrowserQaDomNodeSummary {
  tag: string
  role?: string
  label?: string
  text?: string
  testId?: string
  disabled?: boolean
}
export interface BrowserTabQaSnapshotPayload {
  protocolVersion: 2
  tabId: number
  capturedAt: number
  url: string
  title: string
  viewport: BrowserQaViewport
  consoleEntries: BrowserQaConsoleEntry[]
  networkFailures: BrowserQaNetworkFailure[]
  domSummary: BrowserQaDomNodeSummary[]
  redactedFieldCount: number
  truncated: boolean
}
export interface BrowserTabQaSnapshot extends BrowserTabQaSnapshotPayload {
  profileId: string
}
export interface BrowserQaSnapshotGrant {
  grantId: string
  profileId: string
  tabId: number
  issuedAt: number
  expiresAt: number
  confirmedBy: 'host-user' | 'extension-click'
}
export interface BrowserConnectedProfile {
  id: string
  label: string
  status: 'offline' | 'connected' | 'paused' | 'conflict'
  lastSeenAt: number | null
  lastSyncedAt: number | null
  bookmarks: ChromeBookmarkNode[]
  tabs: ChromeTab[]
  pendingCount: number
  conflicts: BrowserBookmarkConflict[]
  error: string | null
}
export interface BrowserConnectionState {
  revision: number
  activeProfileId: string | null
  installation: { installed: boolean; extensionId: string; extensionDirectory: string | null; supported: boolean }
  pairing: { code: string; expiresAt: number } | null
  profiles: BrowserConnectedProfile[]
}
/** Ephemeral tab-only push; applying it must not replace bookmarks or other profiles. */
export interface BrowserConnectionTabsChanged {
  revision: number
  profileId: string
  tabs: ChromeTab[]
  lastSeenAt: number
}
export interface BrowserBookmarkExpectation {
  nodes: ChromeBookmarkNode[]
  children: Record<string, string[]>
}
export interface BrowserBookmarkOperation {
  id: string
  command: BrowserBookmarkCommand
  expected: BrowserBookmarkExpectation
}
export type BrowserConnectionClientMessage =
  | { type: 'origin'; origin: string }
  | { type: 'hello'; clientNonce: string }
  | {
      type: 'authenticate'
      version: 1
      profileId: string
      label: string
      publicKey: JsonWebKey
      signature: string
      pairingCode?: string
    }
  | {
      type: 'snapshot-start'
      snapshotId: string
      scope?: 'all' | 'bookmarks' | 'tabs'
      bookmarkCount: number
      tabCount: number
    }
  | { type: 'snapshot-chunk'; snapshotId: string; bookmarks: ChromeBookmarkNode[]; tabs: ChromeTab[] }
  | { type: 'snapshot-end'; snapshotId: string }
  | { type: 'snapshot-error'; reason: string }
  | {
      type: 'bookmark-result'
      operationId: string
      status: 'applied' | 'conflict' | 'indeterminate' | 'error'
      reason?: string
    }
  | { type: 'tab-result'; requestId: string; ok: boolean; error?: string }
  | {
      type: 'cookies-result'
      requestId: string
      ok: boolean
      cookies?: ChromeCookieRecord[]
      error?: string
    }
  | {
      type: 'qa-snapshot-result'
      protocolVersion: 2
      requestId: string
      grantId: string
      tabId: number
      ok: boolean
      snapshot?: BrowserTabQaSnapshotPayload
      error?: string
    }
  | { type: 'error'; error: string }
export type BrowserConnectionServerMessage =
  /** Injected by the trusted native helper, never emitted by the TCP server. */
  | { type: 'native-host-info'; serverPublicKey: string }
  | { type: 'challenge'; nonce: string; clientNonce: string; signature: string; version: 1 }
  | { type: 'authenticated'; profileId: string }
  | { type: 'snapshot-accepted'; snapshotId: string; scope: 'all' | 'bookmarks' | 'tabs' }
  | { type: 'bookmark'; operation: BrowserBookmarkOperation }
  | { type: 'tab'; requestId: string; command: BrowserChromeTabCommand }
  | { type: 'refresh' }
  | { type: 'cookies'; requestId: string; filter: ChromeCookieFilter }
  | {
      type: 'qa-snapshot'
      protocolVersion: 2
      requestId: string
      grantId: string
      tabId: number
      expiresAt: number
      maxBytes: number
    }
  | { type: 'error'; error: string }

const api = defineEvent(BROWSER_CONNECTION_DOMAIN).module('profiles')
export const BrowserConnectionEvents = {
  getState: api.event('get').define<void, BrowserConnectionState>(),
  install: api.event('install').define<void, BrowserConnectionState>(),
  revealExtension: api.event('reveal-extension').define<void, void>(),
  beginPairing: api.event('begin-pairing').define<void, BrowserConnectionState>(),
  cancelPairing: api.event('cancel-pairing').define<void, BrowserConnectionState>(),
  selectProfile: api.event('select').define<{ profileId: string | null }, BrowserConnectionState>(),
  setPaused: api.event('pause').define<{ profileId: string; paused: boolean }, BrowserConnectionState>(),
  disconnect: api.event('disconnect').define<{ profileId: string }, BrowserConnectionState>(),
  bookmark: api
    .event('bookmark')
    .define<{ profileId: string; command: BrowserBookmarkCommand }, BrowserConnectionState>(),
  resolveConflict: api
    .event('resolve-conflict')
    .define<
      { profileId: string; operationId: string; resolution: 'useChrome' | 'retryTuff' },
      BrowserConnectionState
    >(),
  tab: api.event('tab').define<{ profileId: string; command: BrowserChromeTabCommand }, BrowserConnectionState>(),
  refresh: api.event('refresh').define<{ profileId: string }, BrowserConnectionState>(),
  getCookies: api
    .event('get-cookies')
    .define<{ profileId: string; filter: ChromeCookieFilter }, { cookies: ChromeCookieRecord[] }>(),
  importCookies: api
    .event('import-cookies')
    .define<
      { profileId: string; filter: ChromeCookieFilter; confirmationPassword?: string },
      { importedCount: number; domains: string[] }
    >(),
  grantQaSnapshot: api
    .event('grant-qa-snapshot')
    .define<
      { profileId: string; tabId: number; ttlMs?: number; confirmedBy?: 'host-user' | 'extension-click' },
      BrowserQaSnapshotGrant
    >(),
  requestTabQaSnapshot: api
    .event('request-qa-snapshot')
    .define<{ profileId: string; tabId: number; grantId: string }, BrowserTabQaSnapshot>(),
  changed: defineEvent('browser-connection').module('push').event('changed').define<BrowserConnectionState, void>(),
  tabsChanged: defineEvent('browser-connection')
    .module('push')
    .event('tabs-changed')
    .define<BrowserConnectionTabsChanged, void>(),
} as const
export function createBrowserConnectionSdk(transport: Pick<ITuffTransport, 'send' | 'on'>) {
  return {
    getState: () => transport.send(BrowserConnectionEvents.getState),
    install: () => transport.send(BrowserConnectionEvents.install),
    revealExtension: () => transport.send(BrowserConnectionEvents.revealExtension),
    beginPairing: () => transport.send(BrowserConnectionEvents.beginPairing),
    cancelPairing: () => transport.send(BrowserConnectionEvents.cancelPairing),
    selectProfile: (profileId: string | null) => transport.send(BrowserConnectionEvents.selectProfile, { profileId }),
    setPaused: (profileId: string, paused: boolean) =>
      transport.send(BrowserConnectionEvents.setPaused, { profileId, paused }),
    disconnect: (profileId: string) => transport.send(BrowserConnectionEvents.disconnect, { profileId }),
    bookmark: (profileId: string, command: BrowserBookmarkCommand) =>
      transport.send(BrowserConnectionEvents.bookmark, { profileId, command }),
    resolveConflict: (profileId: string, operationId: string, resolution: 'useChrome' | 'retryTuff') =>
      transport.send(BrowserConnectionEvents.resolveConflict, { profileId, operationId, resolution }),
    tab: (profileId: string, command: BrowserChromeTabCommand) =>
      transport.send(BrowserConnectionEvents.tab, { profileId, command }),
    refresh: (profileId: string) => transport.send(BrowserConnectionEvents.refresh, { profileId }),
    getCookies: (profileId: string, filter: ChromeCookieFilter) =>
      transport.send(BrowserConnectionEvents.getCookies, { profileId, filter }),
    importCookies: (
      profileId: string,
      filter: ChromeCookieFilter,
      confirmationPassword?: string
    ) =>
      transport.send(BrowserConnectionEvents.importCookies, {
        profileId,
        filter,
        confirmationPassword
      }),
    grantQaSnapshot: (
      profileId: string,
      tabId: number,
      options?: { ttlMs?: number; confirmedBy?: 'host-user' | 'extension-click' }
    ) =>
      transport.send(BrowserConnectionEvents.grantQaSnapshot, {
        profileId,
        tabId,
        ...(options?.ttlMs !== undefined ? { ttlMs: options.ttlMs } : {}),
        ...(options?.confirmedBy !== undefined ? { confirmedBy: options.confirmedBy } : {})
      }),
    requestTabQaSnapshot: (profileId: string, tabId: number, grantId: string) =>
      transport.send(BrowserConnectionEvents.requestTabQaSnapshot, {
        profileId,
        tabId,
        grantId
      }),
    onChanged: (listener: (state: BrowserConnectionState) => void) =>
      transport.on(BrowserConnectionEvents.changed, listener),
    onTabsChanged: (listener: (change: BrowserConnectionTabsChanged) => void) =>
      transport.on(BrowserConnectionEvents.tabsChanged, listener),
  }
}
