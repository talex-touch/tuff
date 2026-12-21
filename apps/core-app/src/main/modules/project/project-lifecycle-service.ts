import type { MainDatabase } from '../../db/db-write'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import {
  comparePermissionLevel,
  SessionOrchestrationErrorCode,
  type OrchestrationProjectCloneRequest,
  type OrchestrationProjectConfigRecord,
  type OrchestrationProjectCreateRequest,
  type OrchestrationProjectDefaultEnvMode,
  type OrchestrationProjectDeleteRequest,
  type OrchestrationProjectDeleteResult,
  type OrchestrationProjectModelSelection,
  type OrchestrationProjectReadRequest,
  type OrchestrationProjectScript,
  type OrchestrationProjectUpdateRequest
} from '@talex-touch/utils/types/session-orchestration'
import { conversations, projects } from '../../db/schema'
import {
  redactOrchestrationText,
  SessionOrchestrationError,
  systemOrchestrationClock,
  type OrchestrationCallerContext,
  type OrchestrationClock
} from '../session-orchestration/errors'

const execFileAsync = promisify(execFile)

const MAX_TRACKED_FOLDERS = 128
const MAX_SCRIPTS = 32
const GIT_TIMEOUT_MS = 60_000
const SCRIPT_TIMEOUT_MS = 60_000

const SAFE_HTTPS_REPO_REGEX = /^https:\/\/[^\s@]+(?:@[^\s/]+)?\/[^\s]+$/
const SAFE_SSH_SCHEME_REGEX = /^ssh:\/\/[^\s]+\/[^\s]+$/
const SAFE_SCP_SSH_REGEX = /^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+:[a-zA-Z0-9._/-]+$/
const SAFE_BRANCH_REGEX = /^[a-zA-Z0-9._/-]{1,128}$/

export interface ProjectLifecycleServiceOptions {
  getDb: () => MainDatabase | null
  scheduleWrite?: <T>(label: string, op: () => Promise<T>) => Promise<T>
  clock?: OrchestrationClock
  getSecrets?: () => readonly string[]
  countActiveSessionsForProject?: (projectId: string) => Promise<number>
  runGit?: (args: string[], cwd?: string) => Promise<{ stdout: string; stderr: string }>
  runScript?: (
    command: string,
    cwd: string
  ) => Promise<{ ok: boolean; exitCode: number | null; output: string }>
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function normalizeScripts(
  raw: readonly OrchestrationProjectScript[] | undefined
): OrchestrationProjectScript[] {
  if (!raw) return []
  if (!Array.isArray(raw) || raw.length > MAX_SCRIPTS) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `scripts must be an array with at most ${MAX_SCRIPTS} entries`
    )
  }
  const seenIds = new Set<string>()
  const normalized: OrchestrationProjectScript[] = []
  for (const entry of raw) {
    const id = typeof entry?.id === 'string' ? entry.id.trim() : ''
    const name = typeof entry?.name === 'string' ? entry.name.trim() : ''
    const command = typeof entry?.command === 'string' ? entry.command.trim() : ''
    if (!id || !name || !command) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Each project script requires non-empty id, name, and command'
      )
    }
    if (seenIds.has(id)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Duplicate project script id '${id}'`
      )
    }
    seenIds.add(id)
    normalized.push({
      id,
      name,
      command,
      ...(entry.runOnWorktreeCreate ? { runOnWorktreeCreate: true } : {}),
      ...(entry.runOnSettle ? { runOnSettle: true } : {}),
      ...(entry.stopOnSettle ? { stopOnSettle: true } : {}),
      ...(entry.autoOpenPreview ? { autoOpenPreview: true } : {})
    })
  }
  return normalized
}

function normalizeTrackedFolders(raw: readonly string[] | undefined): string[] {
  if (!raw) return []
  if (!Array.isArray(raw)) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      'trackedFolders must be an array of paths'
    )
  }
  const deduped = Array.from(
    new Set(
      raw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  )
  if (deduped.length > MAX_TRACKED_FOLDERS) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `trackedFolders cannot exceed ${MAX_TRACKED_FOLDERS} entries`
    )
  }
  return deduped
}

function normalizeEnvMode(
  raw: OrchestrationProjectDefaultEnvMode | string | null | undefined
): OrchestrationProjectDefaultEnvMode {
  return raw === 'worktree' ? 'worktree' : 'local'
}

export function assertSafeCloneRepoUrl(rawUrl: string): string {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!trimmed || trimmed.startsWith('-') || /\s/.test(trimmed)) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ProjectCloneUrlForbidden,
      'Repository URL is empty, contains whitespace, or begins with a forbidden option prefix'
    )
  }
  const lower = trimmed.toLowerCase()
  if (
    lower.startsWith('file://') ||
    lower.startsWith('ext::') ||
    lower.startsWith('fd::') ||
    lower.startsWith('http://')
  ) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ProjectCloneUrlForbidden,
      `Repository URL protocol in '${trimmed}' is forbidden; only HTTPS and SSH URLs are permitted`
    )
  }
  if (
    !SAFE_HTTPS_REPO_REGEX.test(trimmed) &&
    !SAFE_SSH_SCHEME_REGEX.test(trimmed) &&
    !SAFE_SCP_SSH_REGEX.test(trimmed)
  ) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.ProjectCloneUrlForbidden,
      `Repository URL '${trimmed}' does not match allowed HTTPS or SSH syntax`
    )
  }
  return trimmed
}

function mapProjectConfigRow(
  row: typeof projects.$inferSelect,
  activeSessionCount?: number
): OrchestrationProjectConfigRecord {
  return {
    id: row.id,
    name: row.name,
    rootPath: row.rootPath,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    scripts: parseJsonSafe<OrchestrationProjectScript[]>(row.scriptsJson, []),
    trackedFolders: parseJsonSafe<string[]>(row.trackedFoldersJson, []),
    defaultThreadEnvMode: normalizeEnvMode(row.defaultThreadEnvMode),
    defaultModelSelection: parseJsonSafe<OrchestrationProjectModelSelection | null>(
      row.defaultModelSelectionJson,
      null
    ),
    autoPull: Boolean(row.autoPull),
    projectIcon: parseJsonSafe<{ type: 'emoji' | 'icon'; value: string } | null>(
      row.iconJson,
      null
    ),
    ...(activeSessionCount !== undefined ? { activeSessionCount } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

async function defaultRunGit(
  args: string[],
  cwd?: string
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync('git', args, {
    ...(cwd ? { cwd } : {}),
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0'
    }
  })
  return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }
}

async function defaultRunScript(
  command: string,
  cwd: string
): Promise<{ ok: boolean; exitCode: number | null; output: string }> {
  const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
  const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command]
  try {
    const { stdout, stderr } = await execFileAsync(shell, shellArgs, {
      cwd,
      timeout: SCRIPT_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024
    })
    return {
      ok: true,
      exitCode: 0,
      output: `${String(stdout ?? '')}${String(stderr ?? '')}`
    }
  } catch (error) {
    const err = error as {
      code?: number | string
      stdout?: string
      stderr?: string
      message?: string
    }
    return {
      ok: false,
      exitCode: typeof err.code === 'number' ? err.code : null,
      output: `${String(err.stdout ?? '')}${String(err.stderr ?? '') || err.message || 'Script failed'}`
    }
  }
}

/**
 * Full Project Lifecycle & Multi-Repo Configuration Service (L025).
 *
 * Manages SQLite `projects` metadata (`scripts`, `trackedFolders`, `defaultThreadEnvMode`,
 * `defaultModelSelection`, `autoPull`, `projectIcon`), safe Git repository init/clone,
 * non-destructive project removal (`diskPreserved: true`), and settle-time script hooks.
 */
export class ProjectLifecycleService {
  private readonly getDb: () => MainDatabase | null
  private readonly scheduleWrite: <T>(label: string, op: () => Promise<T>) => Promise<T>
  private readonly clock: OrchestrationClock
  private readonly getSecrets: () => readonly string[]
  private readonly countActiveSessionsFn?: (projectId: string) => Promise<number>
  private readonly runGit: (
    args: string[],
    cwd?: string
  ) => Promise<{ stdout: string; stderr: string }>
  private readonly runScript: (
    command: string,
    cwd: string
  ) => Promise<{ ok: boolean; exitCode: number | null; output: string }>

  constructor(options: ProjectLifecycleServiceOptions) {
    this.getDb = options.getDb
    this.scheduleWrite = options.scheduleWrite ?? (async (_label, op) => await op())
    this.clock = options.clock ?? systemOrchestrationClock
    this.getSecrets = options.getSecrets ?? (() => [])
    this.countActiveSessionsFn = options.countActiveSessionsForProject
    this.runGit = options.runGit ?? defaultRunGit
    this.runScript = options.runScript ?? defaultRunScript
  }

  private requireDb(): MainDatabase {
    const db = this.getDb()
    if (!db) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Database is not initialized for project lifecycle operations'
      )
    }
    return db
  }

  private assertWritePermission(caller: OrchestrationCallerContext, action: string): void {
    if (comparePermissionLevel(caller.permissionCeiling, 'workspace-write') < 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.PermissionEscalationForbidden,
        `Project ${action} requires at least 'workspace-write' permission (caller ceiling: '${caller.permissionCeiling}')`
      )
    }
  }

  private async countActiveSessions(projectId: string): Promise<number> {
    if (this.countActiveSessionsFn) {
      return await this.countActiveSessionsFn(projectId)
    }
    const db = this.requireDb()
    const rows = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.projectId, projectId))
    return rows.length
  }

  async getProjectConfigById(projectId: string): Promise<OrchestrationProjectConfigRecord | null> {
    const trimmed = projectId.trim()
    if (!trimmed) return null
    const db = this.getDb()
    if (!db) return null
    const rows = await db.select().from(projects).where(eq(projects.id, trimmed)).limit(1)
    if (!rows[0]) return null
    const activeSessionCount = await this.countActiveSessions(trimmed)
    return mapProjectConfigRow(rows[0], activeSessionCount)
  }

  async readProject(
    _caller: OrchestrationCallerContext,
    request: OrchestrationProjectReadRequest
  ): Promise<OrchestrationProjectConfigRecord> {
    const projectId = request.projectId?.trim()
    if (!projectId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'projectId is required'
      )
    }
    const found = await this.getProjectConfigById(projectId)
    if (!found) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ProjectNotFound,
        `Project '${projectId}' not found`
      )
    }
    return found
  }

  async createProject(
    caller: OrchestrationCallerContext,
    request: OrchestrationProjectCreateRequest
  ): Promise<OrchestrationProjectConfigRecord> {
    this.assertWritePermission(caller, 'create')

    const title = typeof request.title === 'string' ? request.title.trim() : ''
    if (!title || title.length > 80) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'title must be 1..80 characters'
      )
    }
    const rawRoot = request.workspaceRoot?.trim()
    if (!rawRoot) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'workspaceRoot is required'
      )
    }

    const scripts = normalizeScripts(request.scripts)
    const trackedFolders = normalizeTrackedFolders(request.trackedFolders)
    const defaultThreadEnvMode = normalizeEnvMode(request.defaultThreadEnvMode)

    const resolvedTarget = path.resolve(rawRoot)
    if (request.initGit) {
      await mkdir(resolvedTarget, { recursive: true })
    }
    let canonicalRoot: string
    try {
      canonicalRoot = await realpath(resolvedTarget)
      const info = await stat(canonicalRoot)
      if (!info.isDirectory()) {
        throw new Error('not a directory')
      }
    } catch {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `workspaceRoot '${rawRoot}' does not exist or is not a directory`
      )
    }

    const db = this.requireDb()
    const existing = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.rootPath, canonicalRoot))
      .limit(1)
    if (existing[0]) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ProjectAlreadyExists,
        `A project is already registered at '${canonicalRoot}'`
      )
    }

    if (request.initGit) {
      let hasGitDir = false
      try {
        const gitInfo = await stat(path.join(canonicalRoot, '.git'))
        hasGitDir = gitInfo.isDirectory() || gitInfo.isFile()
      } catch {
        hasGitDir = false
      }
      if (!hasGitDir) {
        await this.runGit(['init'], canonicalRoot)
        const readmePath = path.join(canonicalRoot, 'README.md')
        try {
          await stat(readmePath)
        } catch {
          await writeFile(readmePath, `# ${title}\n`, 'utf8')
        }
        await this.runGit(['add', 'README.md'], canonicalRoot)
        await this.runGit(
          [
            '-c',
            'user.name=Tuff',
            '-c',
            'user.email=tuff@local',
            'commit',
            '-m',
            'chore: initial commit'
          ],
          canonicalRoot
        )
      }
    }

    const now = this.clock.now()
    const id = `proj_${randomUUID()}`
    await this.scheduleWrite('project:create', async () => {
      await db.insert(projects).values({
        id,
        rootPath: canonicalRoot,
        name: title,
        pinned: false,
        archived: false,
        scriptsJson: JSON.stringify(scripts),
        trackedFoldersJson: JSON.stringify(trackedFolders),
        defaultThreadEnvMode,
        defaultModelSelectionJson: request.defaultModelSelection
          ? JSON.stringify(request.defaultModelSelection)
          : null,
        autoPull: Boolean(request.autoPull),
        iconJson: request.projectIcon ? JSON.stringify(request.projectIcon) : null,
        createdAt: now,
        updatedAt: now,
        lastOpenedAt: now
      })
    })

    const created = await this.getProjectConfigById(id)
    if (!created) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ProjectNotFound,
        `Newly created project '${id}' could not be loaded`
      )
    }
    return created
  }

  async cloneProject(
    caller: OrchestrationCallerContext,
    request: OrchestrationProjectCloneRequest
  ): Promise<OrchestrationProjectConfigRecord> {
    this.assertWritePermission(caller, 'clone')
    const safeUrl = assertSafeCloneRepoUrl(request.repoUrl)

    const rawDest = request.destinationPath?.trim()
    if (!rawDest) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'destinationPath is required for cloneProject'
      )
    }
    const resolvedDest = path.resolve(rawDest)

    // Destination must either not exist OR be an empty directory.
    try {
      const destStat = await stat(resolvedDest)
      if (!destStat.isDirectory()) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.ProjectCloneDestinationNotEmpty,
          `Clone destination '${resolvedDest}' exists and is not a directory`
        )
      }
      const entries = await readdir(resolvedDest)
      if (entries.length > 0) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.ProjectCloneDestinationNotEmpty,
          `Clone destination '${resolvedDest}' is not empty`
        )
      }
    } catch (error) {
      if (error instanceof SessionOrchestrationError) throw error
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Cannot access clone destination '${resolvedDest}'`
        )
      }
      await mkdir(path.dirname(resolvedDest), { recursive: true })
    }

    const cloneArgs = ['clone']
    if (request.branch?.trim()) {
      const branch = request.branch.trim()
      if (branch.startsWith('-') || !SAFE_BRANCH_REGEX.test(branch)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Invalid clone branch name '${branch}'`
        )
      }
      cloneArgs.push('-b', branch)
    }
    cloneArgs.push('--', safeUrl, resolvedDest)

    await this.runGit(cloneArgs)

    const inferredTitle =
      request.title?.trim() ||
      path.basename(resolvedDest).replace(/\.git$/i, '') ||
      'Cloned Project'

    return await this.createProject(caller, {
      title: inferredTitle.slice(0, 80),
      workspaceRoot: resolvedDest
    })
  }

  async updateProject(
    caller: OrchestrationCallerContext,
    request: OrchestrationProjectUpdateRequest
  ): Promise<OrchestrationProjectConfigRecord> {
    this.assertWritePermission(caller, 'update')

    const projectId = request.projectId?.trim()
    if (!projectId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'projectId is required'
      )
    }
    const db = this.requireDb()
    const existingRows = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1)
    if (!existingRows[0]) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ProjectNotFound,
        `Project '${projectId}' not found`
      )
    }

    const now = this.clock.now()
    const patch: Partial<typeof projects.$inferInsert> = {
      updatedAt: now
    }

    if (request.name !== undefined) {
      const name = request.name.trim()
      if (!name || name.length > 80) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          'Project name must be 1..80 characters'
        )
      }
      patch.name = name
    }
    if (request.scripts !== undefined) {
      patch.scriptsJson = JSON.stringify(normalizeScripts(request.scripts))
    }
    if (request.trackedFolders !== undefined) {
      patch.trackedFoldersJson = JSON.stringify(normalizeTrackedFolders(request.trackedFolders))
    }
    if (request.defaultThreadEnvMode !== undefined) {
      patch.defaultThreadEnvMode = normalizeEnvMode(request.defaultThreadEnvMode)
    }
    if (request.defaultModelSelection !== undefined) {
      patch.defaultModelSelectionJson = request.defaultModelSelection
        ? JSON.stringify(request.defaultModelSelection)
        : null
    }
    if (request.autoPull !== undefined) {
      patch.autoPull = Boolean(request.autoPull)
    }
    if (request.projectIcon !== undefined) {
      patch.iconJson = request.projectIcon ? JSON.stringify(request.projectIcon) : null
    }

    await this.scheduleWrite('project:update', async () => {
      await db.update(projects).set(patch).where(eq(projects.id, projectId))
    })

    const updated = await this.getProjectConfigById(projectId)
    if (!updated) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ProjectNotFound,
        `Project '${projectId}' not found after update`
      )
    }
    return updated
  }

  /**
   * Unregisters a project from SQLite WITHOUT deleting any user files on disk (`diskPreserved: true`).
   * Rejects with `PROJECT_NOT_EMPTY` when active sessions remain unless `force: true`.
   */
  async deleteProject(
    caller: OrchestrationCallerContext,
    request: OrchestrationProjectDeleteRequest
  ): Promise<OrchestrationProjectDeleteResult> {
    this.assertWritePermission(caller, 'delete')

    const projectId = request.projectId?.trim()
    if (!projectId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'projectId is required'
      )
    }

    const db = this.requireDb()
    const existingRows = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1)
    if (!existingRows[0]) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ProjectNotFound,
        `Project '${projectId}' not found`
      )
    }

    const activeCount = await this.countActiveSessions(projectId)
    if (activeCount > 0 && request.force !== true) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ProjectNotEmpty,
        `Project '${projectId}' still has ${activeCount} active session(s); pass force: true to unlink project record`
      )
    }

    await this.scheduleWrite('project:delete', async () => {
      await db.delete(projects).where(eq(projects.id, projectId))
    })

    return {
      projectId,
      deleted: true,
      diskPreserved: true
    }
  }

  /**
   * Runs configured `runOnSettle` or `stopOnSettle` lifecycle hooks for a project workspace.
   */
  async runProjectSettleScripts(
    projectId: string,
    cwd: string,
    phase: 'runOnSettle' | 'stopOnSettle'
  ): Promise<Array<{ scriptId: string; ok: boolean; exitCode: number | null; output: string }>> {
    const config = await this.getProjectConfigById(projectId)
    if (!config) return []
    const matched = config.scripts.filter((script) =>
      phase === 'runOnSettle' ? script.runOnSettle === true : script.stopOnSettle === true
    )
    const results: Array<{
      scriptId: string
      ok: boolean
      exitCode: number | null
      output: string
    }> = []
    const secrets = this.getSecrets()
    for (const script of matched) {
      const outcome = await this.runScript(script.command, cwd)
      results.push({
        scriptId: script.id,
        ok: outcome.ok,
        exitCode: outcome.exitCode,
        output: redactOrchestrationText(outcome.output.slice(0, 16_384), secrets).text
      })
    }
    return results
  }
}
