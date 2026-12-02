import type {
  WorkspaceFileEntry,
  WorkspaceOpenFileExternalRequest,
  WorkspaceOpenFileExternalResult,
  WorkspacePickFileRequest,
  WorkspacePickFileResult,
  WorkspaceReadFileRequest,
  WorkspaceReadFileResult,
  WorkspaceWriteFileRequest,
  WorkspaceWriteFileResult
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, dialog, shell } from 'electron'
import { getProject, listProjects } from '../project/project-store'
import {
  getTemporarySpacesRoot,
  peekConversationWorkspaceRoot
} from '../local-ai-cli/workspace-root'
import { getConversation } from './conversation-store'
import { PathLockRegistry, writeFileAtomically } from './file-review-fs'

const DEFAULT_TEXT_MAX_BYTES = 2 * 1024 * 1024
const HARD_TEXT_MAX_BYTES = 4 * 1024 * 1024
const BINARY_PREVIEW_MAX_BYTES = 10 * 1024 * 1024
const OFFICE_PREVIEW_MAX_BYTES = 25 * 1024 * 1024
const MEDIA_PREVIEW_MAX_BYTES = 25 * 1024 * 1024
const DIRECTORY_ENTRY_LIMIT = 500
const BINARY_SNIFF_BYTES = 8192

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif'
}

const OFFICE_MIME_BY_EXT: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
}

const LEGACY_OFFICE_MIME_BY_EXT: Record<string, string> = {
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint'
}

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  weba: 'audio/webm'
}

const VIDEO_MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  m4v: 'video/x-m4v'
}

const TEXT_MIME_BY_EXT: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  svg: 'image/svg+xml',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  css: 'text/css',
  scss: 'text/x-scss',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  vue: 'text/x-vue',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  csv: 'text/csv',
  txt: 'text/plain',
  log: 'text/plain'
}

const KNOWN_TEXT_EXTS = new Set([
  ...Object.keys(TEXT_MIME_BY_EXT),
  'py',
  'rs',
  'go',
  'java',
  'c',
  'cpp',
  'h',
  'hpp',
  'cs',
  'rb',
  'php',
  'swift',
  'kt',
  'kts',
  'dart',
  'sh',
  'bash',
  'zsh',
  'fish',
  'toml',
  'ini',
  'conf',
  'cfg',
  'env',
  'sql',
  'graphql',
  'gql',
  'dockerfile',
  'makefile',
  'gitignore',
  'editorconfig',
  'eslintrc',
  'prettierrc',
  'npmrc',
  'lock',
  'mdc',
  'mdx',
  'less',
  'sass',
  'svelte',
  'astro',
  'lua',
  'r',
  'm',
  'mm',
  'zig',
  'nim',
  'ex',
  'exs',
  'erl',
  'hs',
  'scala',
  'clj',
  'tex',
  'rst',
  'diff',
  'patch'
])

/** Extensions that OS openPath would execute instead of merely viewing. */
const EXECUTABLE_EXTENSIONS = new Set([
  'app',
  'command',
  'sh',
  'bash',
  'zsh',
  'bat',
  'cmd',
  'exe',
  'msi',
  'pkg',
  'dmg',
  'vbs',
  'vbe',
  'wsf',
  'wsh',
  'ps1',
  'psm1',
  'scpt',
  'workflow',
  'action',
  'jar',
  'com',
  'scr',
  'cpl',
  'reg',
  'msc',
  'out',
  'bin',
  'run',
  'appimage',
  'deb',
  'rpm',
  'desktop',
  'lnk',
  'pif',
  'hta'
])

/** Safe viewer/document/media extensions permitted for direct OS `shell.openPath`. */
const SAFE_EXTERNAL_OPEN_EXTENSIONS = new Set([
  ...Object.keys(IMAGE_MIME_BY_EXT),
  'svg',
  'pdf',
  'html',
  'htm',
  'md',
  'markdown',
  'mdx',
  'mdc',
  'txt',
  'log',
  'json',
  'csv',
  'yaml',
  'yml',
  'xml',
  'css',
  'scss',
  'less',
  'sass',
  'ts',
  'tsx',
  'vue',
  'toml',
  'ini',
  'diff',
  'patch',
  'rtf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'epub',
  'mp3',
  'wav',
  'ogg',
  'm4a',
  'flac',
  'aac',
  'weba',
  'mp4',
  'mov',
  'webm',
  'mkv',
  'm4v',
  'avi'
])

/** Directory bundle suffixes that macOS treats as launchable packages rather than folders. */
const LAUNCHABLE_BUNDLE_EXTENSIONS = new Set([
  'app',
  'workflow',
  'action',
  'pkg',
  'mpkg',
  'scptd',
  'prefpane',
  'bundle',
  'plugin'
])

const BLOCKED_HOME_SUBPATHS = [
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.kube',
  path.join('Library', 'Keychains')
]

const approvedPickedPaths = new Set<string>()
const workspaceWriteLocks = new PathLockRegistry()

export interface WorkspaceConversationRootContext {
  isProject: boolean
  root: string | null
}

export interface WorkspaceFileServicePorts {
  resolveConversationRoot?: (conversationId: string) => Promise<string | null>
  resolveConversationContext?: (conversationId: string) => Promise<WorkspaceConversationRootContext>
  getConversation?: (conversationId: string) => Promise<{ projectId?: string | null } | null>
  listProjectRoots?: () => Promise<string[]>
  allowedRoots?: string[]
  openDialog?: typeof dialog.showOpenDialog
  openPath?: (target: string) => Promise<string>
  showItemInFolder?: (target: string) => void
  homedir?: () => string
}

function normalizeComparable(value: string): string {
  const resolved = path.resolve(value)
  if (process.platform === 'darwin' && resolved.startsWith('/private/')) {
    return resolved.slice('/private'.length)
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isWithinDir(target: string, root: string): boolean {
  const compTarget = normalizeComparable(target)
  const compRoot = normalizeComparable(root)
  if (compTarget === compRoot) return true
  const sep = process.platform === 'win32' ? '\\' : '/'
  const prefix = compRoot.endsWith(sep) ? compRoot : `${compRoot}${sep}`
  return compTarget.startsWith(prefix)
}

export function isBlockedSensitivePath(targetPath: string, homeDir = os.homedir()): boolean {
  const normalizedHome = path.resolve(homeDir)
  for (const sub of BLOCKED_HOME_SUBPATHS) {
    if (isWithinDir(targetPath, path.join(normalizedHome, sub))) {
      return true
    }
  }
  if (process.platform !== 'win32') {
    const comp = normalizeComparable(targetPath)
    if (comp === '/etc/shadow' || comp === '/etc/master.passwd') {
      return true
    }
  }
  return false
}

export function isExecutableFilePath(targetPath: string): boolean {
  const ext = path.extname(targetPath).replace(/^\./, '').toLowerCase()
  return Boolean(ext && EXECUTABLE_EXTENSIONS.has(ext))
}

export function isSafeExternalOpenPath(targetPath: string): boolean {
  const ext = path.extname(targetPath).replace(/^\./, '').toLowerCase()
  return Boolean(ext && SAFE_EXTERNAL_OPEN_EXTENSIONS.has(ext))
}

function isLaunchableBundleDir(targetPath: string): boolean {
  const ext = path.extname(targetPath).replace(/^\./, '').toLowerCase()
  return Boolean(ext && LAUNCHABLE_BUNDLE_EXTENSIONS.has(ext))
}

async function defaultResolveConversationContext(
  conversationId: string,
  lookupConversation: NonNullable<WorkspaceFileServicePorts['getConversation']> = getConversation
): Promise<WorkspaceConversationRootContext> {
  // Keep lookup failures distinct from missing/temporary conversations so a DB error on a
  // project conversation never falls through to authorize the shared `tuff-spaces` root.
  const conversation = await lookupConversation(conversationId)
  if (conversation?.projectId) {
    const project = await getProject(conversation.projectId).catch(() => null)
    return { isProject: true, root: project?.rootPath ?? null }
  }
  const root = await peekConversationWorkspaceRoot(conversationId).catch(() => null)
  return { isProject: false, root }
}

async function resolveConversationRootForPorts(
  conversationId: string,
  ports: WorkspaceFileServicePorts
): Promise<string | null> {
  if (ports.resolveConversationRoot) {
    return ports.resolveConversationRoot(conversationId)
  }
  if (ports.resolveConversationContext) {
    return (await ports.resolveConversationContext(conversationId)).root
  }
  return (await defaultResolveConversationContext(conversationId, ports.getConversation)).root
}

async function defaultListProjectRoots(): Promise<string[]> {
  const projects = await listProjects().catch(() => [])
  return projects.filter((project) => !project.archived && project.rootPath).map((p) => p.rootPath)
}

async function resolveAllowedRoots(
  conversationId: string | null | undefined,
  ports: WorkspaceFileServicePorts
): Promise<string[]> {
  const roots: string[] = []
  if (ports.allowedRoots?.length) {
    roots.push(...ports.allowedRoots)
  }
  if (conversationId) {
    if (ports.resolveConversationRoot) {
      const root = await ports.resolveConversationRoot(conversationId)
      if (root) roots.push(root)
    } else {
      const resolveContext =
        ports.resolveConversationContext ??
        ((id: string) => defaultResolveConversationContext(id, ports.getConversation))
      const ctx = await resolveContext(conversationId)
      if (ctx.root) roots.push(ctx.root)
      // All non-project conversations share the Temporary Space (`tuff-spaces`), so forked or
      // sibling temporary conversations and persisted Space tabs can access files across it.
      if (!ctx.isProject) {
        roots.push(getTemporarySpacesRoot())
      }
    }
  } else if (!ports.allowedRoots?.length && !ports.resolveConversationRoot) {
    // Blank Space tabs (conversationId is null) and tuff://preview without conversationId can still
    // view/edit files inside Tuff's managed Temporary Spaces and active registered project roots.
    roots.push(getTemporarySpacesRoot())
    const listRoots = ports.listProjectRoots ?? defaultListProjectRoots
    roots.push(...(await listRoots()))
  }
  return roots
}

async function assertWithinAllowedRoots(
  canonical: string,
  roots: string[],
  options: { allowPickedPreview?: boolean } = {}
): Promise<void> {
  const compCanonical = normalizeComparable(canonical)
  for (const root of roots) {
    const realRoot = await fs.realpath(root).catch(() => null)
    if (!realRoot) continue
    const compRoot = normalizeComparable(realRoot)
    const rel = path.relative(compRoot, compCanonical)
    const escapes = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
    if (!escapes) return
  }
  if (options.allowPickedPreview !== false && isApprovedPickedWorkspacePath(canonical)) return
  throw new Error('WORKSPACE_FILE_FORBIDDEN')
}

function normalizeInputPath(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('WORKSPACE_FILE_PATH_INVALID')
  }
  if (/^file:\/\//i.test(trimmed)) {
    return fileURLToPath(trimmed)
  }
  return trimmed
}

async function resolveTargetPath(
  rawPath: string,
  conversationId: string | null | undefined,
  ports: WorkspaceFileServicePorts
): Promise<string> {
  const normalized = normalizeInputPath(rawPath)
  if (path.isAbsolute(normalized)) {
    return path.resolve(normalized)
  }
  if (normalized.startsWith('~/') || normalized === '~') {
    const home = (ports.homedir ?? os.homedir)()
    return path.resolve(path.join(home, normalized.slice(1)))
  }
  if (conversationId) {
    const root = await resolveConversationRootForPorts(conversationId, ports)
    if (root) {
      return path.resolve(root, normalized)
    }
  }
  if (ports.allowedRoots?.length) {
    return path.resolve(ports.allowedRoots[0]!, normalized)
  }
  throw new Error('WORKSPACE_FILE_FORBIDDEN')
}

function hasBinaryNullByte(buffer: Uint8Array): boolean {
  const limit = Math.min(buffer.length, BINARY_SNIFF_BYTES)
  for (let index = 0; index < limit; index += 1) {
    if (buffer[index] === 0) return true
  }
  return false
}

function fileExtensionOf(filePath: string): string {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase()
  if (ext) return ext
  const base = path.basename(filePath).toLowerCase()
  if (base === 'dockerfile' || base === 'makefile') return base
  return ''
}

export async function readWorkspaceFile(
  request: WorkspaceReadFileRequest,
  ports: WorkspaceFileServicePorts = {}
): Promise<WorkspaceReadFileResult> {
  const candidate = await resolveTargetPath(request?.path ?? '', request?.conversationId, ports)
  const homeDir = (ports.homedir ?? os.homedir)()

  let canonical: string
  try {
    canonical = await fs.realpath(candidate)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new Error(`ENOENT: ${candidate}`)
    }
    throw error
  }

  if (isBlockedSensitivePath(canonical, homeDir) || isBlockedSensitivePath(candidate, homeDir)) {
    throw new Error('WORKSPACE_FILE_FORBIDDEN')
  }

  const allowedRoots = await resolveAllowedRoots(request?.conversationId, ports)
  await assertWithinAllowedRoots(canonical, allowedRoots)

  const name = path.basename(canonical) || canonical
  const ext = fileExtensionOf(canonical)

  const lstat = await fs.lstat(canonical)
  if (lstat.isSymbolicLink()) {
    throw new Error('WORKSPACE_FILE_FORBIDDEN')
  }

  if (lstat.isDirectory()) {
    const dirEntries = await fs.readdir(canonical, { withFileTypes: true })
    const filtered = dirEntries
      .filter((entry) => entry.name !== '.DS_Store')
      .slice(0, DIRECTORY_ENTRY_LIMIT)

    const entries: WorkspaceFileEntry[] = await Promise.all(
      filtered.map(async (entry) => {
        const entryPath = path.join(canonical, entry.name)
        let size: number | undefined
        if (!entry.isDirectory() && !entry.isSymbolicLink()) {
          const entryStat = await fs.lstat(entryPath).catch(() => null)
          if (entryStat?.isFile()) {
            size = entryStat.size
          }
        }
        return {
          name: entry.name,
          path: entryPath,
          isDirectory: entry.isDirectory(),
          ...(size !== undefined ? { size } : {})
        }
      })
    )

    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })

    return {
      path: canonical,
      name,
      ext: '',
      kind: 'directory',
      mimeType: 'inode/directory',
      size: entries.length,
      truncated: dirEntries.length > DIRECTORY_ENTRY_LIMIT,
      mtimeMs: lstat.mtimeMs,
      entries
    }
  }

  // Bind type checks and content reads to one no-follow file descriptor so the object cannot
  // be swapped via symlink between authorization and read.
  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  let handle: fs.FileHandle
  try {
    handle = await fs.open(canonical, openFlags)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ELOOP') {
      throw new Error('WORKSPACE_FILE_FORBIDDEN')
    }
    throw error
  }

  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      throw new Error('WORKSPACE_FILE_UNSUPPORTED')
    }

    const readHandleBytes = async (maxLen: number): Promise<Buffer> => {
      const targetLen = Math.min(stats.size, maxLen)
      if (targetLen <= 0) return Buffer.alloc(0)
      const buf = Buffer.alloc(targetLen)
      let offset = 0
      while (offset < targetLen) {
        const { bytesRead } = await handle.read(buf, offset, targetLen - offset, offset)
        if (bytesRead === 0) break
        offset += bytesRead
      }
      return buf.subarray(0, offset)
    }

    // Images (non-SVG)
    if (ext && Object.hasOwn(IMAGE_MIME_BY_EXT, ext)) {
      if (stats.size > BINARY_PREVIEW_MAX_BYTES) {
        return {
          path: canonical,
          name,
          ext,
          kind: 'binary',
          mimeType: IMAGE_MIME_BY_EXT[ext]!,
          size: stats.size,
          truncated: true,
          mtimeMs: stats.mtimeMs
        }
      }
      const raw = await readHandleBytes(BINARY_PREVIEW_MAX_BYTES)
      return {
        path: canonical,
        name,
        ext,
        kind: 'image',
        mimeType: IMAGE_MIME_BY_EXT[ext]!,
        size: stats.size,
        truncated: false,
        mtimeMs: stats.mtimeMs,
        base64: raw.toString('base64')
      }
    }

    // PDF
    if (ext === 'pdf') {
      if (stats.size > BINARY_PREVIEW_MAX_BYTES) {
        return {
          path: canonical,
          name,
          ext,
          kind: 'binary',
          mimeType: 'application/pdf',
          size: stats.size,
          truncated: true,
          mtimeMs: stats.mtimeMs
        }
      }
      const raw = await readHandleBytes(BINARY_PREVIEW_MAX_BYTES)
      return {
        path: canonical,
        name,
        ext,
        kind: 'pdf',
        mimeType: 'application/pdf',
        size: stats.size,
        truncated: false,
        mtimeMs: stats.mtimeMs,
        base64: raw.toString('base64')
      }
    }

    // OOXML Office documents (.docx / .xlsx / .pptx) — bounded binary preview payload
    if (ext && Object.hasOwn(OFFICE_MIME_BY_EXT, ext)) {
      const mimeType = OFFICE_MIME_BY_EXT[ext]!
      if (stats.size > OFFICE_PREVIEW_MAX_BYTES) {
        return {
          path: canonical,
          name,
          ext,
          kind: 'binary',
          mimeType,
          size: stats.size,
          truncated: true,
          mtimeMs: stats.mtimeMs
        }
      }
      const raw = await readHandleBytes(OFFICE_PREVIEW_MAX_BYTES)
      return {
        path: canonical,
        name,
        ext,
        kind: 'binary',
        mimeType,
        size: stats.size,
        truncated: false,
        mtimeMs: stats.mtimeMs,
        base64: raw.toString('base64')
      }
    }

    // Legacy binary Office formats (.doc / .xls / .ppt) — metadata only for fallback banner
    if (ext && Object.hasOwn(LEGACY_OFFICE_MIME_BY_EXT, ext)) {
      return {
        path: canonical,
        name,
        ext,
        kind: 'binary',
        mimeType: LEGACY_OFFICE_MIME_BY_EXT[ext]!,
        size: stats.size,
        truncated: false,
        mtimeMs: stats.mtimeMs
      }
    }

    // Native Audio / Video media previews — bounded binary payload
    if (ext && (Object.hasOwn(AUDIO_MIME_BY_EXT, ext) || Object.hasOwn(VIDEO_MIME_BY_EXT, ext))) {
      const mimeType = AUDIO_MIME_BY_EXT[ext] ?? VIDEO_MIME_BY_EXT[ext]!
      if (stats.size > MEDIA_PREVIEW_MAX_BYTES) {
        return {
          path: canonical,
          name,
          ext,
          kind: 'binary',
          mimeType,
          size: stats.size,
          truncated: true,
          mtimeMs: stats.mtimeMs
        }
      }
      const raw = await readHandleBytes(MEDIA_PREVIEW_MAX_BYTES)
      return {
        path: canonical,
        name,
        ext,
        kind: 'binary',
        mimeType,
        size: stats.size,
        truncated: false,
        mtimeMs: stats.mtimeMs,
        base64: raw.toString('base64')
      }
    }

    // Read bounded head for text/code or binary classification
    const requestedMax =
      typeof request?.maxBytes === 'number' && Number.isFinite(request.maxBytes)
        ? Math.max(1024, Math.min(HARD_TEXT_MAX_BYTES, Math.trunc(request.maxBytes)))
        : DEFAULT_TEXT_MAX_BYTES
    const buffer = await readHandleBytes(requestedMax)

    if (!KNOWN_TEXT_EXTS.has(ext) && hasBinaryNullByte(buffer)) {
      return {
        path: canonical,
        name,
        ext,
        kind: 'binary',
        mimeType: 'application/octet-stream',
        size: stats.size,
        truncated: stats.size > buffer.length,
        mtimeMs: stats.mtimeMs
      }
    }

    return {
      path: canonical,
      name,
      ext,
      kind: 'text',
      mimeType: TEXT_MIME_BY_EXT[ext] ?? 'text/plain',
      size: stats.size,
      truncated: stats.size > buffer.length,
      mtimeMs: stats.mtimeMs,
      text: buffer.toString('utf-8')
    }
  } finally {
    await handle.close()
  }
}

export async function writeWorkspaceFile(
  request: WorkspaceWriteFileRequest,
  ports: WorkspaceFileServicePorts = {}
): Promise<WorkspaceWriteFileResult> {
  if (typeof request?.content !== 'string') {
    throw new Error('WORKSPACE_FILE_CONTENT_INVALID')
  }
  const encoded = Buffer.from(request.content, 'utf-8')
  if (encoded.byteLength > HARD_TEXT_MAX_BYTES) {
    throw new Error('WORKSPACE_FILE_TOO_LARGE')
  }

  const candidate = await resolveTargetPath(request?.path ?? '', request?.conversationId, ports)
  const homeDir = (ports.homedir ?? os.homedir)()

  let canonical: string
  try {
    canonical = await fs.realpath(candidate)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new Error(`ENOENT: ${candidate}`)
    }
    throw error
  }

  if (isBlockedSensitivePath(canonical, homeDir) || isBlockedSensitivePath(candidate, homeDir)) {
    throw new Error('WORKSPACE_FILE_FORBIDDEN')
  }

  const allowedRoots = await resolveAllowedRoots(request?.conversationId, ports)
  // Preview-picked paths are read/reveal only; writes require containment under an allowed root.
  await assertWithinAllowedRoots(canonical, allowedRoots, { allowPickedPreview: false })

  const lockKey = normalizeComparable(canonical)
  return workspaceWriteLocks.withLocks([lockKey], async () => {
    const lstat = await fs.lstat(canonical)
    if (lstat.isSymbolicLink()) {
      throw new Error('WORKSPACE_FILE_FORBIDDEN')
    }
    if (!lstat.isFile()) {
      throw new Error('WORKSPACE_FILE_UNSUPPORTED')
    }

    if (
      typeof request.expectedMtimeMs === 'number' &&
      Number.isFinite(request.expectedMtimeMs) &&
      Math.abs(lstat.mtimeMs - request.expectedMtimeMs) > 2
    ) {
      throw new Error('WORKSPACE_FILE_CONFLICT')
    }

    const committed = await writeFileAtomically(canonical, encoded, lstat.mode & 0o777, {
      // Ensure sequential guarded writes advance mtime past the 2ms tolerance so a concurrent
      // second writer queued on the same expectedMtimeMs deterministically observes a conflict.
      minMtimeMs: Math.ceil(lstat.mtimeMs) + 5
    })
    return {
      path: canonical,
      size: committed.size,
      mtimeMs: committed.mtimeMs
    }
  })
}

export async function pickWorkspaceFile(
  request: WorkspacePickFileRequest = {},
  ports: WorkspaceFileServicePorts = {}
): Promise<WorkspacePickFileResult> {
  let defaultPath = request?.defaultPath?.trim()
  if (!defaultPath && request?.conversationId) {
    defaultPath =
      (await resolveConversationRootForPorts(request.conversationId, ports).catch(() => null)) ??
      undefined
  }
  if (defaultPath) {
    const exists = await fs
      .stat(defaultPath)
      .then((s) => s.isDirectory())
      .catch(() => false)
    if (!exists) defaultPath = undefined
  }

  const openDialog = ports.openDialog ?? dialog.showOpenDialog.bind(dialog)
  const focused = BrowserWindow?.getFocusedWindow?.() ?? null
  const dialogOptions = {
    ...(defaultPath ? { defaultPath } : {}),
    properties: ['openFile' as const]
  }
  const result = focused
    ? await openDialog(focused, dialogOptions)
    : await openDialog(dialogOptions)

  if (result.canceled || !result.filePaths.length) {
    return { path: null }
  }

  const picked = path.resolve(result.filePaths[0]!)
  let realPicked: string
  try {
    realPicked = await fs.realpath(picked)
  } catch {
    return { path: null }
  }
  const homeDir = (ports.homedir ?? os.homedir)()
  if (isBlockedSensitivePath(picked, homeDir) || isBlockedSensitivePath(realPicked, homeDir)) {
    return { path: null }
  }
  approvedPickedPaths.add(normalizeComparable(realPicked))
  return { path: realPicked }
}

export async function openWorkspaceFileExternal(
  request: WorkspaceOpenFileExternalRequest,
  ports: WorkspaceFileServicePorts = {}
): Promise<WorkspaceOpenFileExternalResult> {
  const candidate = await resolveTargetPath(request?.path ?? '', request?.conversationId, ports)
  const homeDir = (ports.homedir ?? os.homedir)()

  let canonical: string
  try {
    canonical = await fs.realpath(candidate)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new Error(`ENOENT: ${candidate}`)
    }
    throw error
  }

  if (isBlockedSensitivePath(canonical, homeDir) || isBlockedSensitivePath(candidate, homeDir)) {
    throw new Error('WORKSPACE_FILE_FORBIDDEN')
  }

  const allowedRoots = await resolveAllowedRoots(request?.conversationId, ports)
  await assertWithinAllowedRoots(canonical, allowedRoots)

  const stats = await fs.stat(canonical)
  const showItemInFolder =
    ports.showItemInFolder ?? ((target: string) => shell.showItemInFolder(target))
  const openPath = ports.openPath ?? ((target: string) => shell.openPath(target))

  if (!stats.isFile() && !stats.isDirectory()) {
    throw new Error('WORKSPACE_FILE_UNSUPPORTED')
  }

  // Only open regular non-package directories or allowlisted viewer document types via OS
  // association; reveal scripts, binaries, extensionless files, and macOS document packages/bundles instead.
  const hasPackageExtension = process.platform === 'darwin' && path.extname(canonical) !== ''
  const isSafeDir =
    stats.isDirectory() &&
    !isLaunchableBundleDir(canonical) &&
    (!hasPackageExtension || isSafeExternalOpenPath(canonical))
  if (!isSafeDir && !isSafeExternalOpenPath(canonical)) {
    showItemInFolder(canonical)
    return { opened: false, revealed: true }
  }

  const errorMessage = await openPath(canonical)
  if (errorMessage) {
    throw new Error(errorMessage)
  }
  return { opened: true }
}

export function isApprovedPickedWorkspacePath(targetPath: string): boolean {
  return approvedPickedPaths.has(normalizeComparable(targetPath))
}
