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
  ChromeTab
} from '@talex-touch/utils/transport/sdk/domains/browser-connection'
import {
  BROWSER_QA_SNAPSHOT_MAX_BYTES,
  BROWSER_QA_SNAPSHOT_MAX_CONSOLE_ENTRIES,
  BROWSER_QA_SNAPSHOT_MAX_DOM_NODES,
  BROWSER_QA_SNAPSHOT_MAX_NETWORK_FAILURES,
  BROWSER_QA_SNAPSHOT_MAX_TTL_MS,
  BROWSER_QA_SNAPSHOT_PROTOCOL_VERSION
} from '@talex-touch/utils/transport/sdk/domains/browser-connection'
import { Buffer } from 'node:buffer'
import { isAllowedBrowserUrl } from '../browser/policy'

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('BROWSER_INVALID_OBJECT')
  return value as Record<string, unknown>
}
export function text(value: unknown, maximum = 8192): string {
  if (typeof value !== 'string' || value.length > maximum || value.includes('\u0000'))
    throw new Error('BROWSER_INVALID_TEXT')
  return value
}
export function identifier(value: unknown): string {
  const result = text(value, 128)
  if (!result || !/^[\w-]+$/.test(result)) throw new Error('BROWSER_INVALID_ID')
  return result
}
function integer(value: unknown, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum)
    throw new Error('BROWSER_INVALID_INTEGER')
  return value as number
}
function url(value: unknown): string {
  if (!isAllowedBrowserUrl(value)) throw new Error('BROWSER_URL_BLOCKED')
  return value
}
export function validateBookmarkCommand(input: unknown): BrowserBookmarkCommand {
  const command = object(input)
  const kind = command.kind
  if (kind === 'create')
    return {
      kind,
      parentId: identifier(command.parentId),
      title: text(command.title),
      ...(command.url === undefined ? {} : { url: url(command.url) }),
      ...(command.index === undefined ? {} : { index: integer(command.index) })
    }
  if (kind === 'update')
    return {
      kind,
      id: identifier(command.id),
      title: text(command.title),
      ...(command.url === undefined ? {} : { url: url(command.url) })
    }
  if (kind === 'move')
    return {
      kind,
      id: identifier(command.id),
      parentId: identifier(command.parentId),
      ...(command.index === undefined ? {} : { index: integer(command.index) })
    }
  if (kind === 'remove') {
    if (command.recursive !== undefined && typeof command.recursive !== 'boolean')
      throw new Error('BROWSER_INVALID_RECURSIVE')
    return { kind, id: identifier(command.id), recursive: command.recursive === true }
  }
  throw new Error('BROWSER_INVALID_BOOKMARK_COMMAND')
}
export function validateTabCommand(input: unknown, tabs: ChromeTab[]): BrowserChromeTabCommand {
  const command = object(input)
  const kind = command.kind
  const windowId = command.windowId === undefined ? undefined : integer(command.windowId)
  if (kind === 'create')
    return { kind, url: url(command.url), ...(windowId === undefined ? {} : { windowId }) }
  const id = integer(command.id)
  if (!tabs.some((tab) => tab.id === id)) throw new Error('BROWSER_TAB_NOT_FOUND')
  if (kind === 'navigate') return { kind, id, url: url(command.url) }
  if (kind === 'activate' || kind === 'close') return { kind, id }
  if (kind === 'move')
    return {
      kind,
      id,
      index: integer(command.index),
      ...(windowId === undefined ? {} : { windowId })
    }
  throw new Error('BROWSER_INVALID_TAB_COMMAND')
}
export function validateBookmarkNode(input: unknown): ChromeBookmarkNode {
  const node = object(input)
  if (typeof node.modifiable !== 'boolean' || typeof node.canAddChildren !== 'boolean')
    throw new Error('BROWSER_INVALID_MODIFIABLE')
  if (
    node.canAddChildren &&
    (node.url !== null || node.parentId === null || node.folderType === 'managed')
  )
    throw new Error('BROWSER_INVALID_FOLDER_CAPABILITY')
  return {
    id: identifier(node.id),
    parentId: node.parentId === null ? null : identifier(node.parentId),
    index: integer(node.index),
    title: text(node.title),
    url: node.url === null ? null : text(node.url, 65536),
    modifiable: node.modifiable,
    canAddChildren: node.canAddChildren,
    ...(node.folderType === undefined ? {} : { folderType: text(node.folderType, 128) })
  }
}
export function validateChromeTab(input: unknown): ChromeTab {
  const tab = object(input)
  if (typeof tab.active !== 'boolean' || typeof tab.pinned !== 'boolean' || tab.incognito === true)
    throw new Error('BROWSER_INVALID_TAB')
  return {
    id: integer(tab.id),
    windowId: integer(tab.windowId),
    index: integer(tab.index),
    title: text(tab.title),
    url: text(tab.url, 65536),
    active: tab.active,
    pinned: tab.pinned,
    groupId: integer(tab.groupId, -1)
  }
}
export function validateTree(nodes: ChromeBookmarkNode[], tabs: ChromeTab[]): void {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  if (byId.size !== nodes.length || new Set(tabs.map((tab) => tab.id)).size !== tabs.length)
    throw new Error('BROWSER_SNAPSHOT_DUPLICATE')
  const depths = new Map<string, number>()
  for (const node of nodes) {
    let current: ChromeBookmarkNode | undefined = node
    const chain: ChromeBookmarkNode[] = []
    const visiting = new Set<string>()
    let depth = 0
    while (current) {
      const cachedDepth = depths.get(current.id)
      if (cachedDepth !== undefined) {
        depth = cachedDepth
        break
      }
      if (visiting.has(current.id)) throw new Error('BROWSER_SNAPSHOT_CYCLE')
      visiting.add(current.id)
      chain.push(current)
      if (chain.length > 512) throw new Error('BROWSER_SNAPSHOT_DEPTH')
      if (current.parentId === null) break
      const parent = byId.get(current.parentId)
      if (!parent || parent.url !== null) throw new Error('BROWSER_SNAPSHOT_PARENT')
      current = parent
    }
    if (depth + chain.length > 512) throw new Error('BROWSER_SNAPSHOT_DEPTH')
    for (let index = chain.length - 1; index >= 0; index -= 1) depths.set(chain[index].id, ++depth)
  }
}
export function bookmarkExpectation(
  command: BrowserBookmarkCommand,
  nodes: ChromeBookmarkNode[]
): BrowserBookmarkExpectation {
  const selected = new Set<string>()
  const parents = new Set<string>()
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const childrenByParent = new Map<string, ChromeBookmarkNode[]>()
  for (const node of nodes) {
    if (node.parentId !== null) {
      const siblings = childrenByParent.get(node.parentId) ?? []
      siblings.push(node)
      childrenByParent.set(node.parentId, siblings)
    }
  }
  if (command.kind !== 'create') {
    const target = byId.get(command.id)
    if (!target || !target.modifiable || target.parentId === null || target.folderType)
      throw new Error('BROWSER_BOOKMARK_READ_ONLY')
    selected.add(target.id)
    if (command.kind === 'remove' && target.url === null) {
      const descendants = new Set([target.id])
      for (const id of descendants) {
        parents.add(id)
        for (const child of childrenByParent.get(id) ?? []) {
          if (!child.modifiable || child.folderType) throw new Error('BROWSER_BOOKMARK_READ_ONLY')
          descendants.add(child.id)
          selected.add(child.id)
        }
      }
      if (descendants.size > 1 && command.recursive !== true)
        throw new Error('BROWSER_RECURSIVE_CONFIRMATION_REQUIRED')
    }
  }
  if (command.kind === 'create' || command.kind === 'move') {
    const parent = byId.get(command.parentId)
    // Chrome's special roots cannot themselves be renamed/moved, but accept ordinary children.
    if (
      !parent ||
      parent.url !== null ||
      parent.parentId === null ||
      parent.folderType === 'managed' ||
      !parent.canAddChildren
    )
      throw new Error('BROWSER_FOLDER_READ_ONLY')
    selected.add(parent.id)
    // Append is identity/capability-based; our earlier queued additions may change siblings.
    if (command.index !== undefined) parents.add(parent.id)
    if (command.kind === 'move') {
      let ancestor: ChromeBookmarkNode | undefined = parent
      while (ancestor) {
        if (ancestor.id === command.id) throw new Error('BROWSER_BOOKMARK_CYCLE')
        ancestor = ancestor.parentId === null ? undefined : byId.get(ancestor.parentId)
      }
    }
  }
  const children: Record<string, string[]> = Object.create(null)
  for (const parentId of parents)
    children[parentId] = (childrenByParent.get(parentId) ?? [])
      .sort((a, b) => a.index - b.index)
      .map((node) => node.id)
  return { nodes: nodes.filter((node) => selected.has(node.id)), children }
}
export function validateCookieFilter(input: unknown): ChromeCookieFilter {
  const obj = object(input)
  const filter: ChromeCookieFilter = {}
  if (obj.domain !== undefined) filter.domain = text(obj.domain, 256)
  if (obj.url !== undefined) filter.url = text(obj.url, 4096)
  if (obj.domains !== undefined) {
    if (!Array.isArray(obj.domains) || obj.domains.length > 50)
      throw new Error('BROWSER_INVALID_COOKIE_DOMAINS')
    filter.domains = obj.domains.map((d) => text(d, 256))
  }
  return filter
}

export function validateCookieRecord(input: unknown): ChromeCookieRecord {
  const obj = object(input)
  const sameSite =
    obj.sameSite === 'no_restriction' || obj.sameSite === 'strict' || obj.sameSite === 'lax'
      ? obj.sameSite
      : 'unspecified'
  return {
    name: text(obj.name, 4096),
    value: text(obj.value, 65536),
    domain: text(obj.domain, 256),
    path: text(obj.path, 1024),
    secure: Boolean(obj.secure),
    httpOnly: Boolean(obj.httpOnly),
    sameSite,
    ...(typeof obj.expirationDate === 'number' && Number.isFinite(obj.expirationDate)
      ? { expirationDate: obj.expirationDate }
      : {}),
    ...(typeof obj.storeId === 'string' ? { storeId: text(obj.storeId, 128) } : {})
  }
}

const QA_SENSITIVE_QUERY_KEYS = new Set([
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
  'code'
])

const QA_SENSITIVE_TEXT_PATTERNS: RegExp[] = [
  /(?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic|token|digest)\s+[^\s;,]+/gi,
  /(?:set-)?cookie\s*[:=]\s*[^\r\n]+/gi,
  /\bbearer\s+[a-z0-9._~+/-]{8,}=*/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[a-z0-9]{16,}\b/gi,
  /\bsk-[a-z0-9_-]{16,}\b/gi
]

function sanitizeQaHostUrl(raw: string): { url: string; redacted: number } {
  if (!isAllowedBrowserUrl(raw)) throw new Error('BROWSER_URL_BLOCKED')
  const parsed = new URL(raw)
  let redacted = 0
  if (parsed.username || parsed.password) {
    parsed.username = ''
    parsed.password = ''
    redacted += 1
  }
  for (const key of Array.from(parsed.searchParams.keys())) {
    if (QA_SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      parsed.searchParams.set(key, '[REDACTED]')
      redacted += 1
    }
  }
  parsed.hash = ''
  return { url: parsed.toString(), redacted }
}

function sanitizeQaHostText(raw: string, maximum: number): { value: string; redacted: number } {
  let clean = text(raw, Math.max(maximum * 2, 4096))
  let redacted = 0
  for (const pattern of QA_SENSITIVE_TEXT_PATTERNS) {
    clean = clean.replace(pattern, () => {
      redacted += 1
      return '[REDACTED]'
    })
  }
  return { value: clean.length > maximum ? clean.slice(0, maximum) : clean, redacted }
}

export function validateQaSnapshotGrantInput(
  input: {
    tabId: unknown
    ttlMs?: unknown
    confirmedBy?: unknown
  },
  tabs: ChromeTab[]
): { tabId: number; ttlMs: number; confirmedBy: 'host-user' | 'extension-click' } {
  const tabId = integer(input.tabId)
  if (!tabs.some((tab) => tab.id === tabId)) throw new Error('BROWSER_TAB_NOT_FOUND')
  const ttlMs = input.ttlMs === undefined ? BROWSER_QA_SNAPSHOT_MAX_TTL_MS : integer(input.ttlMs, 1)
  if (ttlMs > BROWSER_QA_SNAPSHOT_MAX_TTL_MS) throw new Error('BROWSER_QA_GRANT_TTL_INVALID')
  const confirmedBy = input.confirmedBy ?? 'host-user'
  if (confirmedBy !== 'host-user' && confirmedBy !== 'extension-click')
    throw new Error('BROWSER_QA_CONFIRMATION_INVALID')
  return { tabId, ttlMs, confirmedBy }
}

export function validateQaSnapshotPayload(
  input: unknown,
  expectedTabId: number
): BrowserTabQaSnapshotPayload {
  const obj = object(input)
  if (obj.incognito === true) throw new Error('BROWSER_QA_INCOGNITO_DENIED')
  if (obj.protocolVersion !== BROWSER_QA_SNAPSHOT_PROTOCOL_VERSION)
    throw new Error('BROWSER_QA_PROTOCOL_VERSION')
  const tabId = integer(obj.tabId)
  if (tabId !== expectedTabId) throw new Error('BROWSER_QA_TAB_MISMATCH')
  const byteSize = Buffer.byteLength(JSON.stringify(obj), 'utf8')
  if (byteSize > BROWSER_QA_SNAPSHOT_MAX_BYTES) throw new Error('BROWSER_QA_SNAPSHOT_TOO_LARGE')

  const sanitizedUrl = sanitizeQaHostUrl(text(obj.url, 4096))
  const sanitizedTitle = sanitizeQaHostText(text(obj.title, 1024), 512)
  let redactedFieldCount =
    (typeof obj.redactedFieldCount === 'number' &&
    Number.isSafeInteger(obj.redactedFieldCount) &&
    obj.redactedFieldCount >= 0
      ? obj.redactedFieldCount
      : 0) +
    sanitizedUrl.redacted +
    sanitizedTitle.redacted

  // Reject or count explicit forbidden top-level secret fields if a compromised peer attempts to attach them.
  if ('cookies' in obj || 'cookie' in obj || 'authorization' in obj || 'password' in obj) {
    redactedFieldCount += 1
  }

  const viewportObj = object(obj.viewport)
  const viewport = {
    width: integer(viewportObj.width),
    height: integer(viewportObj.height),
    devicePixelRatio:
      typeof viewportObj.devicePixelRatio === 'number' &&
      Number.isFinite(viewportObj.devicePixelRatio) &&
      viewportObj.devicePixelRatio > 0 &&
      viewportObj.devicePixelRatio <= 16
        ? viewportObj.devicePixelRatio
        : 1,
    ...(viewportObj.scrollX === undefined ? {} : { scrollX: integer(viewportObj.scrollX) }),
    ...(viewportObj.scrollY === undefined ? {} : { scrollY: integer(viewportObj.scrollY) })
  }

  if (!Array.isArray(obj.consoleEntries)) throw new Error('BROWSER_QA_SNAPSHOT_INVALID')
  const consoleEntries: BrowserQaConsoleEntry[] = []
  for (const rawEntry of obj.consoleEntries.slice(0, BROWSER_QA_SNAPSHOT_MAX_CONSOLE_ENTRIES)) {
    const entry = object(rawEntry)
    if (entry.level !== 'error' && entry.level !== 'warn') continue
    const msg = sanitizeQaHostText(text(entry.message, 2048), 1024)
    redactedFieldCount += msg.redacted
    const src =
      entry.source === undefined ? undefined : sanitizeQaHostText(text(entry.source, 1024), 512)
    if (src) redactedFieldCount += src.redacted
    consoleEntries.push({
      level: entry.level,
      message: msg.value,
      ...(src && src.value ? { source: src.value } : {}),
      ...(entry.line === undefined ? {} : { line: integer(entry.line) }),
      timestamp: integer(entry.timestamp)
    })
  }

  if (!Array.isArray(obj.networkFailures)) throw new Error('BROWSER_QA_SNAPSHOT_INVALID')
  const networkFailures: BrowserQaNetworkFailure[] = []
  for (const rawFailure of obj.networkFailures.slice(0, BROWSER_QA_SNAPSHOT_MAX_NETWORK_FAILURES)) {
    const failure = object(rawFailure)
    if ('headers' in failure || 'authorization' in failure || 'cookie' in failure) {
      redactedFieldCount += 1
    }
    const safeUrl = sanitizeQaHostUrl(text(failure.url, 4096))
    redactedFieldCount += safeUrl.redacted
    const errText =
      failure.errorText === undefined
        ? undefined
        : sanitizeQaHostText(text(failure.errorText, 1024), 512)
    if (errText) redactedFieldCount += errText.redacted
    networkFailures.push({
      url: safeUrl.url,
      method: text(failure.method, 16).toUpperCase(),
      ...(failure.status === undefined ? {} : { status: integer(failure.status) }),
      ...(errText && errText.value ? { errorText: errText.value } : {}),
      ...(failure.resourceType === undefined
        ? {}
        : { resourceType: text(failure.resourceType, 64) }),
      timestamp: integer(failure.timestamp)
    })
  }

  if (!Array.isArray(obj.domSummary)) throw new Error('BROWSER_QA_SNAPSHOT_INVALID')
  const domSummary: BrowserQaDomNodeSummary[] = []
  for (const rawNode of obj.domSummary.slice(0, BROWSER_QA_SNAPSHOT_MAX_DOM_NODES)) {
    const node = object(rawNode)
    const tag = text(node.tag, 32).toLowerCase()
    const inputType = typeof node.inputType === 'string' ? node.inputType.toLowerCase() : ''
    const autocomplete =
      typeof node.autocomplete === 'string' ? node.autocomplete.toLowerCase() : ''
    if (
      (tag === 'input' && inputType === 'password') ||
      autocomplete.includes('password') ||
      autocomplete.includes('one-time-code') ||
      autocomplete.includes('cc-')
    ) {
      redactedFieldCount += 1
      continue
    }
    const label =
      node.label === undefined ? undefined : sanitizeQaHostText(text(node.label, 512), 256)
    const nodeText =
      node.text === undefined ? undefined : sanitizeQaHostText(text(node.text, 512), 256)
    if (label) redactedFieldCount += label.redacted
    if (nodeText) redactedFieldCount += nodeText.redacted
    domSummary.push({
      tag,
      ...(node.role === undefined ? {} : { role: text(node.role, 64) }),
      ...(label && label.value ? { label: label.value } : {}),
      ...(nodeText && nodeText.value ? { text: nodeText.value } : {}),
      ...(node.testId === undefined ? {} : { testId: text(node.testId, 128) }),
      ...(typeof node.disabled === 'boolean' ? { disabled: node.disabled } : {})
    })
  }

  const sanitizedPayload: BrowserTabQaSnapshotPayload = {
    protocolVersion: BROWSER_QA_SNAPSHOT_PROTOCOL_VERSION,
    tabId,
    capturedAt: integer(obj.capturedAt),
    url: sanitizedUrl.url,
    title: sanitizedTitle.value,
    viewport,
    consoleEntries,
    networkFailures,
    domSummary,
    redactedFieldCount,
    truncated:
      Boolean(obj.truncated) ||
      obj.consoleEntries.length > BROWSER_QA_SNAPSHOT_MAX_CONSOLE_ENTRIES ||
      obj.networkFailures.length > BROWSER_QA_SNAPSHOT_MAX_NETWORK_FAILURES ||
      obj.domSummary.length > BROWSER_QA_SNAPSHOT_MAX_DOM_NODES
  }
  if (Buffer.byteLength(JSON.stringify(sanitizedPayload), 'utf8') > BROWSER_QA_SNAPSHOT_MAX_BYTES)
    throw new Error('BROWSER_QA_SNAPSHOT_TOO_LARGE')
  return sanitizedPayload
}
