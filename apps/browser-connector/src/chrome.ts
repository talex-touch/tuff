import type {
  BrowserBookmarkCommand,
  BrowserBookmarkExpectation,
  BrowserChromeTabCommand,
  BrowserQaConsoleEntry,
  BrowserQaDomNodeSummary,
  BrowserQaNetworkFailure,
  BrowserTabQaSnapshotPayload,
  ChromeBookmarkNode,
  ChromeCookieFilter,
  ChromeCookieRecord,
  ChromeTab,
} from '../../../packages/utils/transport/sdk/domains/browser-connection'
import {
  BROWSER_CONNECTION_MAX_SNAPSHOT_BYTES,
  BROWSER_CONNECTION_MAX_SNAPSHOT_NODES,
  BROWSER_QA_SNAPSHOT_MAX_BYTES,
  BROWSER_QA_SNAPSHOT_MAX_CONSOLE_ENTRIES,
  BROWSER_QA_SNAPSHOT_MAX_DOM_NODES,
  BROWSER_QA_SNAPSHOT_MAX_NETWORK_FAILURES,
  BROWSER_QA_SNAPSHOT_PROTOCOL_VERSION,
} from '../../../packages/utils/transport/sdk/domains/browser-connection'

export interface RawBookmark {
  id: string
  parentId?: string
  index?: number
  title: string
  url?: string
  unmodifiable?: string
  folderType?: string
  children?: RawBookmark[]
}
export interface RawTab {
  id?: number
  windowId: number
  index: number
  title?: string
  url?: string
  active: boolean
  pinned: boolean
  groupId?: number
  incognito: boolean
}
export interface RawCookie {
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
interface ChromeEvent<T extends (...args: never[]) => unknown> {
  addListener: (listener: T) => void
}
export interface NativePort {
  postMessage: (message: unknown) => void
  disconnect: () => void
  onMessage: ChromeEvent<(message: unknown) => void>
  onDisconnect: ChromeEvent<() => void>
}
export interface ChromeApi {
  runtime: {
    connectNative: (name: string) => NativePort
    lastError?: { message?: string }
    onMessage: ChromeEvent<
      (message: unknown, sender: { id?: string, url?: string }, respond: (value: unknown) => void) => boolean
    >
    onStartup: ChromeEvent<() => void>
    onInstalled: ChromeEvent<() => void>
    sendMessage: (message: unknown) => Promise<unknown>
    id: string
    getURL: (path: string) => string
  }
  i18n: { getMessage: (key: string, substitutions?: string | string[]) => string, getUILanguage: () => string }
  permissions: {
    contains: (permission: { permissions: string[] }) => Promise<boolean>
    request: (permission: { permissions: string[] }) => Promise<boolean>
    onRemoved: ChromeEvent<() => void>
    onAdded: ChromeEvent<() => void>
  }
  alarms: {
    create: (name: string, info: { periodInMinutes: number }) => Promise<void>
    onAlarm: ChromeEvent<(alarm: { name: string }) => void>
  }
  bookmarks: {
    getTree: () => Promise<RawBookmark[]>
    create: (details: { parentId: string, title: string, url?: string, index?: number }) => Promise<RawBookmark>
    update: (id: string, details: { title: string, url?: string }) => Promise<RawBookmark>
    move: (id: string, details: { parentId: string, index?: number }) => Promise<RawBookmark>
    remove: (id: string) => Promise<void>
    removeTree: (id: string) => Promise<void>
    onCreated: ChromeEvent<() => void>
    onRemoved: ChromeEvent<() => void>
    onChanged: ChromeEvent<() => void>
    onMoved: ChromeEvent<() => void>
    onChildrenReordered: ChromeEvent<() => void>
    onImportEnded: ChromeEvent<() => void>
  }
  tabs: {
    query: (query: Record<string, unknown>) => Promise<RawTab[]>
    get: (id: number) => Promise<RawTab>
    create: (details: { url: string, windowId?: number }) => Promise<RawTab>
    update: (id: number, details: { active?: boolean, url?: string }) => Promise<RawTab>
    move: (id: number, details: { index: number, windowId?: number }) => Promise<RawTab | RawTab[]>
    remove: (id: number) => Promise<void>
    onCreated: ChromeEvent<() => void>
    onRemoved: ChromeEvent<() => void>
    onUpdated: ChromeEvent<() => void>
    onMoved: ChromeEvent<() => void>
    onActivated: ChromeEvent<() => void>
    onAttached: ChromeEvent<() => void>
    onDetached: ChromeEvent<() => void>
    onReplaced: ChromeEvent<() => void>
  }
  windows: {
    get: (id: number) => Promise<{ incognito: boolean }>
    update: (id: number, details: { focused: boolean }) => Promise<unknown>
  }
  cookies?: {
    getAll: (details: {
      domain?: string
      url?: string
      name?: string
      path?: string
      secure?: boolean
      session?: boolean
      storeId?: string
    }) => Promise<RawCookie[]>
    get: (details: { url: string, name: string, storeId?: string }) => Promise<RawCookie | null>
    set: (details: RawCookie & { url: string }) => Promise<RawCookie | null>
    remove: (details: { url: string, name: string, storeId?: string }) => Promise<{ url: string, name: string, storeId?: string } | null>
  }
  scripting?: {
    executeScript: <TResult>(injection: {
      target: { tabId: number }
      func: () => TResult
    }) => Promise<Array<{ result?: TResult }>>
  }
}
// Chrome supplies this API in the extension isolated world; it is not a remote payload.
const extensionGlobal = globalThis as unknown as { chrome: ChromeApi }
export const chromeApi = extensionGlobal.chrome

export function flattenBookmarks(roots: RawBookmark[]): ChromeBookmarkNode[] {
  const result: ChromeBookmarkNode[] = []
  const encoder = new TextEncoder()
  const stack = [{ items: roots, cursor: 0, depth: 0, managed: false }]
  let totalBytes = 0
  while (stack.length) {
    const frame = stack[stack.length - 1]
    if (frame.cursor === frame.items.length) {
      stack.pop()
      continue
    }
    if (result.length >= BROWSER_CONNECTION_MAX_SNAPSHOT_NODES || frame.depth >= 512)
      throw new Error('snapshotTooLarge')
    const position = frame.cursor++
    const node = frame.items[position]
    const readOnly = frame.managed || Boolean(node.unmodifiable)
    if (node.title.length + (node.url?.length ?? 0) > BROWSER_CONNECTION_MAX_SNAPSHOT_BYTES)
      throw new Error('snapshotTooLarge')
    const flattened: ChromeBookmarkNode = {
      id: node.id,
      parentId: node.parentId ?? null,
      index: node.index ?? position,
      title: node.title,
      url: node.url ?? null,
      modifiable: frame.depth > 1 && !readOnly && !node.folderType,
      canAddChildren: node.url === undefined && frame.depth > 0 && !readOnly,
      ...(readOnly ? { folderType: 'managed' } : node.folderType ? { folderType: node.folderType } : {}),
    }
    totalBytes += encoder.encode(JSON.stringify(flattened)).length + 1
    if (totalBytes > BROWSER_CONNECTION_MAX_SNAPSHOT_BYTES)
      throw new Error('snapshotTooLarge')
    result.push(flattened)
    if (node.children?.length)
      stack.push({ items: node.children, cursor: 0, depth: frame.depth + 1, managed: readOnly })
  }
  return result
}

export function flattenTabs(tabs: RawTab[]): ChromeTab[] {
  return tabs
    .filter(tab => !tab.incognito && tab.id !== undefined)
    .map(tab => ({
      id: tab.id!,
      windowId: tab.windowId,
      index: tab.index,
      title: tab.title ?? '',
      url: tab.url ?? '',
      active: tab.active,
      pinned: tab.pinned,
      groupId: tab.groupId ?? -1,
    }))
}

export function requireSafeUrl(value: string): void {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('unsafeUrl')
}

function sameNode(left: ChromeBookmarkNode, right: ChromeBookmarkNode): boolean {
  return (
    left.id === right.id
    && left.parentId === right.parentId
    && left.index === right.index
    && left.title === right.title
    && left.url === right.url
    && left.modifiable === right.modifiable
    && left.canAddChildren === right.canAddChildren
    && left.folderType === right.folderType
  )
}
export function compareExpectation(current: ChromeBookmarkNode[], expected: BrowserBookmarkExpectation): void {
  const byId = new Map(current.map(node => [node.id, node]))
  const children = new Map<string, ChromeBookmarkNode[]>()
  for (const node of current) {
    if (node.parentId === null)
      continue
    const siblings = children.get(node.parentId)
    if (siblings)
      siblings.push(node)
    else children.set(node.parentId, [node])
  }
  for (const node of expected.nodes) {
    const actual = byId.get(node.id)
    if (!actual || !sameNode(actual, node))
      throw new Error('bookmarkChanged')
  }
  for (const [parentId, ids] of Object.entries(expected.children)) {
    const actual = (children.get(parentId) ?? []).sort((a, b) => a.index - b.index).map(node => node.id)
    if (actual.length !== ids.length || actual.some((id, index) => id !== ids[index]))
      throw new Error('bookmarkChanged')
  }
}

export function validateBookmarkCommand(command: BrowserBookmarkCommand, nodes: ChromeBookmarkNode[]): void {
  const byId = new Map(nodes.map(node => [node.id, node]))
  if ('id' in command && !byId.get(command.id)?.modifiable)
    throw new Error('readOnlyBookmark')
  if ('parentId' in command) {
    const parent = byId.get(command.parentId)
    if (!parent || !parent.canAddChildren)
      throw new Error('readOnlyBookmark')
    // All descendants of managed roots are read-only, including folder destinations.
    let ancestor: ChromeBookmarkNode | undefined = parent
    while (ancestor) {
      if (ancestor.folderType === 'managed')
        throw new Error('readOnlyBookmark')
      if (command.kind === 'move' && ancestor.id === command.id)
        throw new Error('invalidFolderMove')
      ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined
    }
  }
  if ('url' in command && command.url !== undefined)
    requireSafeUrl(command.url)
  if (command.kind === 'remove' && !command.recursive && nodes.some(node => node.parentId === command.id))
    throw new Error('recursiveConfirmationRequired')
}

export async function mutateBookmark(command: BrowserBookmarkCommand): Promise<void> {
  switch (command.kind) {
    case 'create':
      await chromeApi.bookmarks.create({
        parentId: command.parentId,
        title: command.title,
        ...(command.url !== undefined ? { url: command.url } : {}),
        ...(command.index !== undefined ? { index: command.index } : {}),
      })
      break
    case 'update':
      await chromeApi.bookmarks.update(command.id, {
        title: command.title,
        ...(command.url !== undefined ? { url: command.url } : {}),
      })
      break
    case 'move':
      await chromeApi.bookmarks.move(command.id, {
        parentId: command.parentId,
        ...(command.index !== undefined ? { index: command.index } : {}),
      })
      break
    case 'remove':
      await (command.recursive ? chromeApi.bookmarks.removeTree(command.id) : chromeApi.bookmarks.remove(command.id))
      break
    default:
      throw new Error('invalidCommand')
  }
}

export async function mutateTab(command: BrowserChromeTabCommand, assertActive: () => void): Promise<void> {
  if ('url' in command)
    requireSafeUrl(command.url)
  if (
    'windowId' in command
    && command.windowId !== undefined
    && (await chromeApi.windows.get(command.windowId)).incognito
  ) {
    throw new Error('incognitoDenied')
  }
  if ('id' in command && (await chromeApi.tabs.get(command.id)).incognito)
    throw new Error('incognitoDenied')
  assertActive()
  switch (command.kind) {
    case 'create': {
      // Do not let Chrome's implicit current-window selection land in an incognito window.
      const windowId = command.windowId ?? (await chromeApi.tabs.query({})).find(tab => !tab.incognito)?.windowId
      if (windowId === undefined || (await chromeApi.windows.get(windowId)).incognito)
        throw new Error('normalWindowRequired')
      assertActive()
      await chromeApi.tabs.create({ url: command.url, windowId })
      break
    }
    case 'activate': {
      const tab = await chromeApi.tabs.update(command.id, { active: true })
      assertActive()
      await chromeApi.windows.update(tab.windowId, { focused: true })
      break
    }
    case 'navigate':
      await chromeApi.tabs.update(command.id, { url: command.url })
      break
    case 'move':
      await chromeApi.tabs.move(command.id, {
        index: command.index,
        ...(command.windowId !== undefined ? { windowId: command.windowId } : {}),
      })
      break
    case 'close':
      await chromeApi.tabs.remove(command.id)
      break
    default:
      throw new Error('invalidCommand')
  }
}

export async function fetchCookies(filter: ChromeCookieFilter): Promise<ChromeCookieRecord[]> {
  if (!chromeApi.cookies)
    throw new Error('cookiesApiUnavailable')
  const records: ChromeCookieRecord[] = []
  const seen = new Set<string>()

  const addCookie = (c: RawCookie) => {
    const key = `${c.domain}|${c.path}|${c.name}`
    if (seen.has(key))
      return
    seen.add(key)
    records.push({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
      sameSite: c.sameSite || 'lax',
      expirationDate: c.expirationDate,
      storeId: c.storeId,
    })
  }

  if (filter.domains && filter.domains.length > 0) {
    for (const domain of filter.domains) {
      const items = await chromeApi.cookies.getAll({ domain })
      for (const item of items) addCookie(item)
    }
  }
  else if (filter.url) {
    const items = await chromeApi.cookies.getAll({ url: filter.url })
    for (const item of items) addCookie(item)
  }
  else if (filter.domain) {
    const items = await chromeApi.cookies.getAll({ domain: filter.domain })
    for (const item of items) addCookie(item)
  }
  else {
    const items = await chromeApi.cookies.getAll({})
    for (const item of items) addCookie(item)
  }

  return records
}

export interface RawQaPageExtraction {
  viewport?: {
    width?: number
    height?: number
    devicePixelRatio?: number
    scrollX?: number
    scrollY?: number
  }
  consoleEntries?: Array<{
    level?: string
    message?: string
    source?: string
    line?: number
    timestamp?: number
  }>
  networkFailures?: Array<{
    url?: string
    method?: string
    status?: number
    errorText?: string
    resourceType?: string
    timestamp?: number
  }>
  domSummary?: Array<{
    tag?: string
    inputType?: string
    autocomplete?: string
    role?: string
    label?: string
    text?: string
    testId?: string
    disabled?: boolean
  }>
  redactedFieldCount?: number
}

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'auth',
  'authorization',
  'cookie',
  'password',
  'passwd',
  'pwd',
  'secret',
  'api_key',
  'apikey',
  'session',
  'session_id',
  'sid',
  'code',
])

const SENSITIVE_TEXT_PATTERNS: RegExp[] = [
  /(?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic|token|digest)\s+[^\s;,]+/gi,
  /(?:set-)?cookie\s*[:=]\s*[^\r\n]+/gi,
  /\bbearer\s+[a-z0-9._~+/-]{8,}=*/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[a-z0-9]{16,}\b/gi,
  /\bsk-[a-z0-9_-]{16,}\b/gi,
]

export function sanitizeQaUrl(rawUrl: string): { url: string, redacted: number } {
  const parsed = new URL(rawUrl)
  if (!['http:', 'https:'].includes(parsed.protocol))
    throw new Error('unsafeUrl')
  let redacted = 0
  if (parsed.username || parsed.password) {
    parsed.username = ''
    parsed.password = ''
    redacted += 1
  }
  const keys = Array.from(parsed.searchParams.keys())
  for (const key of keys) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      parsed.searchParams.set(key, '[REDACTED]')
      redacted += 1
    }
  }
  parsed.hash = ''
  return { url: parsed.toString(), redacted }
}

export function sanitizeQaText(value: string, maxLength: number): { text: string, redacted: number } {
  let result = value.replace(/\u0000/g, '')
  let redacted = 0
  for (const pattern of SENSITIVE_TEXT_PATTERNS) {
    result = result.replace(pattern, () => {
      redacted += 1
      return '[REDACTED]'
    })
  }
  if (result.length > maxLength)
    result = result.slice(0, maxLength)
  return { text: result, redacted }
}

function isSensitiveDomNode(node: { tag?: string, inputType?: string, autocomplete?: string }): boolean {
  const tag = (node.tag ?? '').toLowerCase()
  const inputType = (node.inputType ?? '').toLowerCase()
  const autocomplete = (node.autocomplete ?? '').toLowerCase()
  if (tag === 'input' && inputType === 'password')
    return true
  if (autocomplete.includes('password') || autocomplete.includes('one-time-code') || autocomplete.includes('cc-'))
    return true
  return false
}

export function buildSanitizedQaSnapshot(
  tabId: number,
  rawUrl: string,
  rawTitle: string,
  extraction: RawQaPageExtraction,
  maxBytes = BROWSER_QA_SNAPSHOT_MAX_BYTES,
  capturedAt = Date.now(),
): BrowserTabQaSnapshotPayload {
  const byteLimit = Math.min(Math.max(1024, Math.floor(maxBytes)), BROWSER_QA_SNAPSHOT_MAX_BYTES)
  const sanitizedUrl = sanitizeQaUrl(rawUrl)
  const sanitizedTitle = sanitizeQaText(rawTitle, 512)
  let redactedFieldCount = (extraction.redactedFieldCount ?? 0) + sanitizedUrl.redacted + sanitizedTitle.redacted
  let truncated = false

  const consoleEntries: BrowserQaConsoleEntry[] = []
  const rawConsole = extraction.consoleEntries ?? []
  if (rawConsole.length > BROWSER_QA_SNAPSHOT_MAX_CONSOLE_ENTRIES)
    truncated = true
  for (const entry of rawConsole.slice(0, BROWSER_QA_SNAPSHOT_MAX_CONSOLE_ENTRIES)) {
    const level = entry.level === 'warn' ? 'warn' : entry.level === 'error' ? 'error' : null
    if (!level || typeof entry.message !== 'string')
      continue
    const msg = sanitizeQaText(entry.message, 1024)
    redactedFieldCount += msg.redacted
    const src = typeof entry.source === 'string' ? sanitizeQaText(entry.source, 512) : null
    if (src)
      redactedFieldCount += src.redacted
    consoleEntries.push({
      level,
      message: msg.text,
      ...(src && src.text ? { source: src.text } : {}),
      ...(typeof entry.line === 'number' && Number.isSafeInteger(entry.line) && entry.line >= 0
        ? { line: entry.line }
        : {}),
      timestamp:
        typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
          ? Math.max(0, Math.floor(entry.timestamp))
          : capturedAt,
    })
  }

  const networkFailures: BrowserQaNetworkFailure[] = []
  const rawNetwork = extraction.networkFailures ?? []
  if (rawNetwork.length > BROWSER_QA_SNAPSHOT_MAX_NETWORK_FAILURES)
    truncated = true
  for (const failure of rawNetwork.slice(0, BROWSER_QA_SNAPSHOT_MAX_NETWORK_FAILURES)) {
    if (typeof failure.url !== 'string')
      continue
    let safeFailureUrl: string
    try {
      const cleaned = sanitizeQaUrl(failure.url)
      safeFailureUrl = cleaned.url
      redactedFieldCount += cleaned.redacted
    }
    catch {
      continue
    }
    const errText = typeof failure.errorText === 'string' ? sanitizeQaText(failure.errorText, 512) : null
    if (errText)
      redactedFieldCount += errText.redacted
    networkFailures.push({
      url: safeFailureUrl,
      method: typeof failure.method === 'string' ? failure.method.toUpperCase().slice(0, 16) : 'GET',
      ...(typeof failure.status === 'number' && Number.isSafeInteger(failure.status) && failure.status >= 0
        ? { status: failure.status }
        : {}),
      ...(errText && errText.text ? { errorText: errText.text } : {}),
      ...(typeof failure.resourceType === 'string' ? { resourceType: failure.resourceType.slice(0, 64) } : {}),
      timestamp:
        typeof failure.timestamp === 'number' && Number.isFinite(failure.timestamp)
          ? Math.max(0, Math.floor(failure.timestamp))
          : capturedAt,
    })
  }

  const domSummary: BrowserQaDomNodeSummary[] = []
  const rawDom = extraction.domSummary ?? []
  if (rawDom.length > BROWSER_QA_SNAPSHOT_MAX_DOM_NODES)
    truncated = true
  for (const node of rawDom) {
    if (isSensitiveDomNode(node)) {
      redactedFieldCount += 1
      continue
    }
    if (domSummary.length >= BROWSER_QA_SNAPSHOT_MAX_DOM_NODES) {
      truncated = true
      break
    }
    const tag = typeof node.tag === 'string' ? node.tag.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32) : ''
    if (!tag)
      continue
    const label = typeof node.label === 'string' ? sanitizeQaText(node.label, 256) : null
    const textVal = typeof node.text === 'string' ? sanitizeQaText(node.text, 256) : null
    if (label)
      redactedFieldCount += label.redacted
    if (textVal)
      redactedFieldCount += textVal.redacted
    domSummary.push({
      tag,
      ...(typeof node.role === 'string' && node.role ? { role: node.role.slice(0, 64) } : {}),
      ...(label && label.text ? { label: label.text } : {}),
      ...(textVal && textVal.text ? { text: textVal.text } : {}),
      ...(typeof node.testId === 'string' && node.testId ? { testId: node.testId.slice(0, 128) } : {}),
      ...(typeof node.disabled === 'boolean' ? { disabled: node.disabled } : {}),
    })
  }

  const viewport = {
    width: Math.max(0, Math.floor(Number(extraction.viewport?.width) || 0)),
    height: Math.max(0, Math.floor(Number(extraction.viewport?.height) || 0)),
    devicePixelRatio: Number.isFinite(extraction.viewport?.devicePixelRatio) && Number(extraction.viewport?.devicePixelRatio) > 0
      ? Number(extraction.viewport?.devicePixelRatio)
      : 1,
    ...(typeof extraction.viewport?.scrollX === 'number' && Number.isFinite(extraction.viewport.scrollX)
      ? { scrollX: Math.max(0, Math.floor(extraction.viewport.scrollX)) }
      : {}),
    ...(typeof extraction.viewport?.scrollY === 'number' && Number.isFinite(extraction.viewport.scrollY)
      ? { scrollY: Math.max(0, Math.floor(extraction.viewport.scrollY)) }
      : {}),
  }

  const payload: BrowserTabQaSnapshotPayload = {
    protocolVersion: BROWSER_QA_SNAPSHOT_PROTOCOL_VERSION,
    tabId,
    capturedAt,
    url: sanitizedUrl.url,
    title: sanitizedTitle.text,
    viewport,
    consoleEntries,
    networkFailures,
    domSummary,
    redactedFieldCount,
    truncated,
  }

  const encoder = new TextEncoder()
  while (encoder.encode(JSON.stringify(payload)).length > byteLimit) {
    payload.truncated = true
    if (payload.domSummary.length > 0) {
      payload.domSummary.pop()
    }
    else if (payload.networkFailures.length > 0) {
      payload.networkFailures.pop()
    }
    else if (payload.consoleEntries.length > 0) {
      payload.consoleEntries.pop()
    }
    else {
      throw new Error('qaSnapshotTooLarge')
    }
  }
  return payload
}

function collectQaDomInPage(): RawQaPageExtraction {
  const doc = (globalThis as unknown as {
    document?: {
      querySelectorAll: (selector: string) => Iterable<{
        tagName?: string
        getAttribute: (name: string) => string | null
        textContent?: string | null
        type?: string
        disabled?: boolean
      }>
    }
    window?: {
      innerWidth?: number
      innerHeight?: number
      devicePixelRatio?: number
      scrollX?: number
      scrollY?: number
      __tuffQaConsoleBuffer?: RawQaPageExtraction['consoleEntries']
      __tuffQaNetworkFailures?: RawQaPageExtraction['networkFailures']
    }
  }).document
  const win = (globalThis as unknown as {
    window?: {
      innerWidth?: number
      innerHeight?: number
      devicePixelRatio?: number
      scrollX?: number
      scrollY?: number
      __tuffQaConsoleBuffer?: RawQaPageExtraction['consoleEntries']
      __tuffQaNetworkFailures?: RawQaPageExtraction['networkFailures']
    }
  }).window
  const domSummary: NonNullable<RawQaPageExtraction['domSummary']> = []
  let redactedFieldCount = 0
  if (doc) {
    const elements = doc.querySelectorAll('h1,h2,h3,main,nav,header,footer,button,a,input,select,textarea,[role],[data-testid]')
    for (const el of elements) {
      const tag = (el.tagName ?? '').toLowerCase()
      const inputType = typeof el.type === 'string' ? el.type.toLowerCase() : (el.getAttribute('type') ?? '').toLowerCase()
      const autocomplete = (el.getAttribute('autocomplete') ?? '').toLowerCase()
      if (tag === 'input' && inputType === 'password') {
        redactedFieldCount += 1
        continue
      }
      if (autocomplete.includes('password') || autocomplete.includes('one-time-code') || autocomplete.includes('cc-')) {
        redactedFieldCount += 1
        continue
      }
      if (domSummary.length >= 200)
        break
      const label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || undefined
      const text = tag === 'input' || tag === 'textarea' || tag === 'select'
        ? undefined
        : (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || undefined
      domSummary.push({
        tag,
        inputType: inputType || undefined,
        autocomplete: autocomplete || undefined,
        role: el.getAttribute('role') || undefined,
        label,
        text,
        testId: el.getAttribute('data-testid') || undefined,
        disabled: typeof el.disabled === 'boolean' ? el.disabled : undefined,
      })
    }
  }
  return {
    viewport: {
      width: win?.innerWidth ?? 0,
      height: win?.innerHeight ?? 0,
      devicePixelRatio: win?.devicePixelRatio ?? 1,
      scrollX: win?.scrollX ?? 0,
      scrollY: win?.scrollY ?? 0,
    },
    consoleEntries: Array.isArray(win?.__tuffQaConsoleBuffer) ? win.__tuffQaConsoleBuffer : [],
    networkFailures: Array.isArray(win?.__tuffQaNetworkFailures) ? win.__tuffQaNetworkFailures : [],
    domSummary,
    redactedFieldCount,
  }
}

export async function captureTabQaSnapshot(
  tabId: number,
  maxBytes = BROWSER_QA_SNAPSHOT_MAX_BYTES,
): Promise<BrowserTabQaSnapshotPayload> {
  const tab = await chromeApi.tabs.get(tabId)
  if (!tab || tab.incognito)
    throw new Error('incognitoDenied')
  if (!tab.url)
    throw new Error('unsafeUrl')
  requireSafeUrl(tab.url)
  let extraction: RawQaPageExtraction = {}
  if (chromeApi.scripting) {
    const results = await chromeApi.scripting.executeScript({
      target: { tabId },
      func: collectQaDomInPage,
    })
    if (results[0]?.result)
      extraction = results[0].result
  }
  return buildSanitizedQaSnapshot(tabId, tab.url, tab.title ?? '', extraction, maxBytes)
}
