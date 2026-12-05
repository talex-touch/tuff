import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import fse from 'fs-extra'
import { isLocalizedText, normalizeLocale, resolveLocalizedText } from '@talex-touch/utils/i18n'
import { normalizePermissionId } from '@talex-touch/utils/permission'
import type { ITouchPlugin, PluginIssue } from '@talex-touch/utils/plugin'
import { QuickOpsEvents } from '@talex-touch/utils/transport/events'
import type {
  PluginApiGetFileTreeResponse,
  QuickOpsDeveloperPreviewRequest,
  QuickOpsDeveloperPreviewSaveRequest
} from '@talex-touch/utils/transport/events/types'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { getLocale } from '../../../utils/i18n-helper'
import {
  createQuickOpsDeveloperPreviewResponse,
  saveQuickOpsDeveloperPreview
} from '../../quick-ops'
import type { PluginQuickOpsOperationId } from '../host/plugin-host-request-reply'
import type { TouchPlugin } from '../plugin'
import { isWidgetFeatureEnabled } from '../widget/widget-issue'
import { widgetManager } from '../widget/widget-manager'

const WIDGET_ROOT_DIR = 'widgets'
const WIDGET_ALLOWED_EXTENSIONS = new Set(['.vue', '.tsx', '.jsx', '.ts', '.js'])
const PLUGIN_FILE_TREE_MAX_DEPTH = 5
const PLUGIN_FILE_TREE_MAX_ENTRIES = 500
const PLUGIN_FILE_TREE_IGNORED_DIRS = new Set(['.git', '.vite', 'dist', 'logs', 'node_modules'])

/** Awaits completion of a fixed child process spawned for a privileged host capability. */
export function waitForFixedChildProcess(
  child: ChildProcess,
  signal: AbortSignal,
  failureCode: string
): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  let settled = false
  let aborted = false
  const finish = (error?: Error): void => {
    if (settled) return
    settled = true
    signal.removeEventListener('abort', onAbort)
    if (error) reject(error)
    else resolve()
  }
  const onAbort = (): void => {
    aborted = true
    child.kill()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  child.once('error', () =>
    finish(new Error(aborted ? 'PLUGIN_HOST_CAPABILITY_CANCELLED' : failureCode))
  )
  child.once('exit', (code) => {
    if (aborted) {
      finish(new Error('PLUGIN_HOST_CAPABILITY_CANCELLED'))
      return
    }
    finish(code === 0 ? undefined : new Error(failureCode))
  })
  return promise
}

/** Awaits initial spawn confirmation for a detached fixed child process. */
export function waitForFixedChildSpawn(
  child: ChildProcess,
  signal: AbortSignal,
  failureCode: string
): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  let settled = false
  const finish = (error?: Error): void => {
    if (settled) return
    settled = true
    signal.removeEventListener('abort', onAbort)
    if (error) reject(error)
    else resolve()
  }
  const onAbort = (): void => {
    child.kill()
    finish(new Error('PLUGIN_HOST_CAPABILITY_CANCELLED'))
  }
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  child.once('error', () =>
    finish(new Error(signal.aborted ? 'PLUGIN_HOST_CAPABILITY_CANCELLED' : failureCode))
  )
  child.once('spawn', () => finish())
  return promise
}

/** Reads structured commit/conflict stdout verdict from a fixed host-helper child process. */
export function waitForFixedChildOutcome(
  child: ChildProcess,
  signal: AbortSignal,
  failureCode: string
): Promise<'committed' | 'revision-conflict'> {
  const stdout = child.stdout
  if (!stdout) return Promise.reject(new Error(failureCode))
  const { promise, resolve, reject } = Promise.withResolvers<'committed' | 'revision-conflict'>()
  let settled = false
  let output = ''
  let overflow = false
  const finish = (value?: 'committed' | 'revision-conflict', error?: Error): void => {
    if (settled) return
    settled = true
    signal.removeEventListener('abort', onAbort)
    if (error) reject(error)
    else if (value) resolve(value)
    else reject(new Error(failureCode))
  }
  const onAbort = (): void => {
    child.kill()
  }
  stdout.on('data', (chunk: Buffer | string) => {
    if (overflow) return
    output += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk
    if (Buffer.byteLength(output, 'utf8') > 64) overflow = true
  })
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  child.once('error', () =>
    finish(undefined, new Error(signal.aborted ? 'PLUGIN_HOST_CAPABILITY_CANCELLED' : failureCode))
  )
  child.once('close', (code) => {
    const outcome = overflow ? '' : output.trim()
    if (code === 0 && (outcome === 'committed' || outcome === 'revision-conflict')) {
      finish(outcome)
      return
    }
    if (signal.aborted) {
      finish(undefined, new Error('PLUGIN_HOST_CAPABILITY_CANCELLED'))
      return
    }
    finish(undefined, new Error(failureCode))
  })
  return promise
}

/** Races an image host operation against capability cancellation. */
export function abortablePluginImageOperation<T>(
  operation: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('PLUGIN_HOST_CAPABILITY_CANCELLED'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('PLUGIN_HOST_CAPABILITY_CANCELLED'))
    signal.addEventListener('abort', onAbort, { once: true })
    operation.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function quotePosixShellArgument(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

export function quotePowerShellLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/** Invokes a QuickOps host transport operation for the plugin nexus bridge. */
export async function invokeQuickOpsHostOperation(
  transport: ITuffTransportMain,
  operation: PluginQuickOpsOperationId,
  payload: unknown,
  signal: AbortSignal
): Promise<unknown> {
  if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
  let result: unknown
  switch (operation) {
    case 'capabilities.get':
      result = await transport.invoke(QuickOpsEvents.capabilities.get, undefined)
      break
    case 'sessions.get':
      result = await transport.invoke(QuickOpsEvents.sessions.get, undefined)
      break
    case 'audit.get':
      result = await transport.invoke(QuickOpsEvents.audit.get, payload as never)
      break
    case 'system-info.get':
      result = await transport.invoke(QuickOpsEvents.systemInfo.get, undefined)
      break
    case 'tuff-diagnostics.get':
      result = await transport.invoke(QuickOpsEvents.tuffDiagnostics.get, undefined)
      break
    case 'disk-space.get':
      result = await transport.invoke(QuickOpsEvents.diskSpace.get, undefined)
      break
    case 'directory-usage.get':
      result = await transport.invoke(QuickOpsEvents.directoryUsage.get, payload as never)
      break
    case 'query-local-ip.get':
      result = await transport.invoke(QuickOpsEvents.queryLocalIp.get, undefined)
      break
    case 'port-status.get':
      result = await transport.invoke(QuickOpsEvents.portStatus.get, payload as never)
      break
    case 'dns-query.get':
      result = await transport.invoke(QuickOpsEvents.dnsQuery.get, payload as never)
      break
    case 'file-hash.get':
      result = await transport.invoke(QuickOpsEvents.fileHash.get, payload as never)
      break
    case 'file-base64.get':
      result = await transport.invoke(QuickOpsEvents.fileBase64.get, payload as never)
      break
    case 'recent-download.get':
      result = await transport.invoke(QuickOpsEvents.recentDownload.get, undefined)
      break
    case 'common-directory.get':
      result = await transport.invoke(QuickOpsEvents.commonDirectory.get, payload as never)
      break
    case 'path-format.get':
      result = await transport.invoke(QuickOpsEvents.pathFormat.get, payload as never)
      break
    case 'format-text.get':
      result = await transport.invoke(QuickOpsEvents.formatText.get, payload as never)
      break
    case 'network-status.get':
      result = await transport.invoke(QuickOpsEvents.networkStatus.get, undefined)
      break
    case 'battery-status.get':
      result = await transport.invoke(QuickOpsEvents.batteryStatus.get, undefined)
      break
    case 'system-proxy.get':
      result = await transport.invoke(QuickOpsEvents.systemProxy.get, undefined)
      break
    case 'developer-preview.get':
      result = await createQuickOpsDeveloperPreviewResponse(
        payload as QuickOpsDeveloperPreviewRequest,
        signal
      )
      break
    case 'developer-preview.save':
      result = await saveQuickOpsDeveloperPreview(
        payload as QuickOpsDeveloperPreviewSaveRequest,
        signal
      )
      break
  }
  if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
  return result
}

export function resolveInstallPermissionReasons(
  reasons: Record<string, unknown> | undefined
): Record<string, string> {
  const locale = normalizeLocale(getLocale()) ?? 'en-US'
  const resolved: Record<string, string> = {}
  for (const [permissionId, reason] of Object.entries(reasons ?? {})) {
    resolved[permissionId] = isLocalizedText(reason)
      ? resolveLocalizedText(reason, locale)
      : typeof reason === 'string'
        ? reason
        : ''
  }
  return resolved
}

export async function buildPluginFileTree(rootPath: string): Promise<PluginApiGetFileTreeResponse> {
  let entryCount = 0

  async function readDirectory(
    currentPath: string,
    depth: number
  ): Promise<PluginApiGetFileTreeResponse> {
    if (depth > PLUGIN_FILE_TREE_MAX_DEPTH || entryCount >= PLUGIN_FILE_TREE_MAX_ENTRIES) {
      return []
    }

    const dirents = await fse.readdir(currentPath, { withFileTypes: true })
    const nodes: PluginApiGetFileTreeResponse = []

    for (const dirent of dirents) {
      if (entryCount >= PLUGIN_FILE_TREE_MAX_ENTRIES) break
      if (dirent.name.startsWith('.') && dirent.name !== '.env.example') continue
      if (dirent.isDirectory() && PLUGIN_FILE_TREE_IGNORED_DIRS.has(dirent.name)) continue

      const absolutePath = path.join(currentPath, dirent.name)
      const relativePath = path.relative(rootPath, absolutePath).replace(/\\/g, '/')
      const stats = await fse.lstat(absolutePath)
      entryCount += 1

      if (dirent.isDirectory()) {
        nodes.push({
          name: dirent.name,
          path: relativePath,
          type: 'directory',
          size: 0,
          modified: stats.mtimeMs,
          children: await readDirectory(absolutePath, depth + 1)
        })
        continue
      }

      if (dirent.isFile()) {
        nodes.push({
          name: dirent.name,
          path: relativePath,
          type: 'file',
          size: stats.size,
          modified: stats.mtimeMs
        })
      }
    }

    return nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
  }

  return readDirectory(rootPath, 1)
}

function resolveWidgetFeaturePath(plugin: TouchPlugin, widgetPath: string): string | null {
  const trimmed = widgetPath.trim()
  if (!trimmed) return null
  const normalized = trimmed.replace(/\\/g, '/').replace(/^\/+/, '')
  const withoutRoot = normalized.replace(/^widgets\//, '')
  if (!withoutRoot || withoutRoot.split('/').some((segment) => segment === '..')) return null

  const widgetsDir = path.resolve(plugin.pluginPath, WIDGET_ROOT_DIR)
  const candidate = path.resolve(widgetsDir, withoutRoot)
  const relative = path.relative(widgetsDir, candidate)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null

  const finalPath = path.extname(candidate) ? candidate : `${candidate}.vue`
  const ext = path.extname(finalPath).toLowerCase()
  if (!WIDGET_ALLOWED_EXTENSIONS.has(ext)) return null
  return finalPath
}

async function collectWidgetFiles(rootDir: string): Promise<string[]> {
  const entries = await fse.readdir(rootDir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    const fullPath = path.resolve(rootDir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collectWidgetFiles(fullPath)))
      continue
    }
    if (!entry.isFile()) continue
    const ext = path.extname(entry.name).toLowerCase()
    if (WIDGET_ALLOWED_EXTENSIONS.has(ext)) {
      files.push(fullPath)
    }
  }

  return files
}

export async function precompilePluginWidgets(plugin: TouchPlugin): Promise<void> {
  const widgetFeatures = plugin.features.filter(
    (feature) =>
      isWidgetFeatureEnabled(plugin, feature) &&
      feature.interaction?.type === 'widget' &&
      typeof feature.interaction?.path === 'string' &&
      feature.interaction.path.trim().length > 0
  )

  if (!widgetFeatures.length) return
  plugin.logger.info(`[Widget] Precompiling ${widgetFeatures.length} widget(s)`)

  for (const feature of widgetFeatures) {
    try {
      const result = await widgetManager.registerWidget(plugin, feature)
      if (!result) {
        const hasWidgetIssue = plugin.issues.some(
          (issue) => issue.source === `feature:${feature.id}` && issue.code?.startsWith('WIDGET_')
        )
        if (!hasWidgetIssue) {
          plugin.issues.push({
            type: 'warning',
            message: `Widget compile skipped for feature "${feature.id}" (${feature.interaction?.path ?? 'unknown'})`,
            source: `feature:${feature.id}`,
            code: 'WIDGET_COMPILE_SKIPPED',
            suggestion: 'Check widget interaction.path and widget source file.',
            timestamp: Date.now()
          })
        }
        plugin.logger.debug(
          `[Widget] Compile skipped for feature "${feature.id}" (${feature.interaction?.path})`
        )
      }
    } catch (error) {
      plugin.issues.push({
        type: 'warning',
        message: `Widget compile failed for feature "${feature.id}": ${(error as Error).message}`,
        source: `feature:${feature.id}`,
        code: 'WIDGET_COMPILE_FAILED',
        suggestion: 'Check widget source syntax and dependencies.',
        timestamp: Date.now()
      })
      plugin.logger.debug(
        `[Widget] Compile failed for feature "${feature.id}" (${(error as Error).message})`
      )
    }
  }
}

export async function warnUnusedWidgets(plugin: TouchPlugin): Promise<void> {
  const widgetsDir = path.resolve(plugin.pluginPath, WIDGET_ROOT_DIR)
  try {
    if (!(await fse.pathExists(widgetsDir))) return
    const widgetFiles = await collectWidgetFiles(widgetsDir)
    if (!widgetFiles.length) return

    const usedWidgetFiles = new Set<string>()
    plugin.features.forEach((feature) => {
      if (!isWidgetFeatureEnabled(plugin, feature)) return
      if (feature.interaction?.type !== 'widget') return
      if (typeof feature.interaction?.path !== 'string') return
      const resolved = resolveWidgetFeaturePath(plugin, feature.interaction.path)
      if (resolved) {
        usedWidgetFiles.add(resolved)
      }
    })

    const unused = widgetFiles.filter((filePath) => !usedWidgetFiles.has(filePath))
    if (!unused.length) return

    const displayPaths = unused.map((filePath) =>
      path.relative(widgetsDir, filePath).split(path.sep).join('/')
    )
    plugin.issues.push({
      type: 'warning',
      message: `Unused widget files: ${displayPaths.join(', ')}`,
      source: 'widgets',
      code: 'WIDGET_UNUSED_FILES',
      suggestion: 'Remove unused files or reference them in manifest feature interaction.path.',
      timestamp: Date.now()
    })
    plugin.logger.debug(`[Widget] Unused widget files tracked as issue: ${displayPaths.join(', ')}`)
  } catch (error) {
    plugin.issues.push({
      type: 'warning',
      message: `Failed to scan widgets directory: ${(error as Error).message}`,
      source: 'widgets',
      code: 'WIDGET_SCAN_FAILED',
      timestamp: Date.now()
    })
    plugin.logger.debug(`[Widget] Failed to scan widgets directory: ${(error as Error).message}`)
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function hasDeclaredPluginPermission(
  plugin: Pick<ITouchPlugin, 'declaredPermissions'>,
  permissionId: string
): boolean {
  const normalizedPermissionId = normalizePermissionId(permissionId)
  const declared = [
    ...(plugin.declaredPermissions?.required ?? []),
    ...(plugin.declaredPermissions?.optional ?? [])
  ]
  return declared.some((value) => normalizePermissionId(value) === normalizedPermissionId)
}

function buildIssueId(issue: PluginIssue): string {
  const rawId = typeof issue.id === 'string' ? issue.id.trim() : ''
  if (rawId) return rawId

  const code = typeof issue.code === 'string' ? issue.code.trim() : ''
  const source = typeof issue.source === 'string' ? issue.source.trim() : ''
  if (code || source) {
    return `${code || 'NO_CODE'}::${source || 'NO_SOURCE'}`
  }

  const hashSeed = `${issue.type}|${issue.message}|${source}|${code}`
  const hash = createHash('sha1').update(hashSeed).digest('hex').slice(0, 12)
  return `ISSUE::${hash}`
}

export function normalizeIssue(issue: PluginIssue): PluginIssue {
  const id = buildIssueId(issue)
  if (issue.id === id) return issue
  return { ...issue, id }
}

function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

export function getIssueFingerprint(issue: PluginIssue): string {
  return [
    issue.type,
    issue.code || '',
    issue.source || '',
    issue.message || '',
    issue.suggestion || '',
    String(issue.timestamp || 0),
    stableStringify(issue.meta ?? null)
  ].join('|')
}

export function normalizePluginIssues(plugin: ITouchPlugin): boolean {
  const sourceIssues = Array.isArray(plugin.issues) ? plugin.issues : []
  const nextIssuesById = new Map<string, PluginIssue>()
  let changed = false

  sourceIssues.forEach((issue) => {
    const normalized = normalizeIssue(issue)
    if (normalized.id !== issue.id) changed = true

    const id = normalized.id as string
    const existing = nextIssuesById.get(id)
    if (!existing) {
      nextIssuesById.set(id, normalized)
      return
    }

    const nextTs = normalized.timestamp || 0
    const currentTs = existing.timestamp || 0
    if (nextTs >= currentTs) {
      nextIssuesById.set(id, normalized)
    }
    changed = true
  })

  const nextIssues = Array.from(nextIssuesById.values())
  if (!changed && nextIssues.length === sourceIssues.length) return false
  plugin.issues = nextIssues
  return true
}
