/**
 * Security-hardened Git Turn Review backend:
 * - Captures bounded, in-memory pre-turn worktree snapshots (status + SHA-256 hashes + optional
 *   baseline text bytes for already-dirty files so per-file revert never clobbers pre-turn edits).
 * - Diffs the live worktree against a captured baseline snapshot (gracefully falling back to live
 *   `git status` when no baseline exists or has been evicted).
 * - Performs strict, non-destructive per-file revert with repo-root path containment, symlink
 *   escape rejection, explicit confirmation guards for newly created untracked files, and
 *   `execFile('git', [..., '--', path])` without shell interpolation.
 */

import type {
  WorkspaceGitFileEntry,
  WorkspaceGitTarget,
  WorkspaceGitTurnDiffFileEntry,
  WorkspaceGitTurnDiffRequest,
  WorkspaceGitTurnDiffResult,
  WorkspaceGitTurnRevertErrorCode,
  WorkspaceGitTurnRevertRequest,
  WorkspaceGitTurnRevertResult,
  WorkspaceGitTurnRevertStrategy,
  WorkspaceGitTurnSnapshotCaptureRequest,
  WorkspaceGitTurnSnapshotCaptureResult,
  WorkspaceGitTurnSnapshotFileEntry,
  WorkspaceGitTurnSnapshotSummary
} from '@talex-touch/utils/transport/sdk/domains/workspace-git'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { peekConversationWorkspaceRoot } from '../local-ai-cli/workspace-root'
import { getProject } from '../project/project-store'
import { getConversation } from './conversation-store'
import { isCredentialPath } from './file-review-fs'
import { readWorkspaceGitStatus } from './workspace-git-service'

const execFileAsync = promisify(execFile)

const LOCAL_GIT_TIMEOUT_MS = 15_000
const GIT_MAX_BUFFER_BYTES = 4 * 1024 * 1024
const BINARY_SNIFF_BYTES = 8192
const MAX_BASELINE_FILE_BYTES = 2 * 1024 * 1024
const MAX_SNAPSHOT_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_STORED_SNAPSHOTS = 32

interface GitExecResult {
  stdout: string
  stderr: string
  exitCode: number
  missingBinary?: boolean
}

interface StoredSnapshotFile extends WorkspaceGitTurnSnapshotFileEntry {
  /** Retained strictly in Main memory for non-destructive pre-turn restore; never sent over IPC. */
  baselineBytes?: Buffer
}

interface StoredTurnSnapshot {
  id: string
  /** Canonical realpath of the git repository root. */
  repoRoot: string
  branch: string
  headOid?: string
  capturedAt: number
  files: Map<string, StoredSnapshotFile>
}

class TurnReviewPathError extends Error {
  readonly code: WorkspaceGitTurnRevertErrorCode

  constructor(code: WorkspaceGitTurnRevertErrorCode, message: string) {
    super(message)
    this.name = 'TurnReviewPathError'
    this.code = code
  }
}

const snapshotStore = new Map<string, StoredTurnSnapshot>()

export function clearTurnSnapshotsForTests(): void {
  snapshotStore.clear()
}

function buildGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0'
  }
}

async function runGit(
  cwd: string,
  args: string[],
  options: { literalPathspecs?: boolean; timeoutMs?: number } = {}
): Promise<GitExecResult> {
  const prefix = options.literalPathspecs
    ? ['--literal-pathspecs', '-c', 'core.quotepath=false']
    : ['-c', 'core.quotepath=false']
  try {
    const { stdout, stderr } = await execFileAsync('git', [...prefix, ...args], {
      cwd,
      env: buildGitEnv(),
      timeout: options.timeoutMs ?? LOCAL_GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      windowsHide: true,
      encoding: 'utf8'
    })
    return {
      stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
      stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
      exitCode: 0
    }
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      stdout?: string | Buffer
      stderr?: string | Buffer
      code?: string | number
      killed?: boolean
    }
    if (err.code === 'ENOENT') {
      return {
        stdout: '',
        stderr: 'Git executable not found',
        exitCode: 127,
        missingBinary: true
      }
    }
    const stdout =
      typeof err.stdout === 'string' ? err.stdout : (err.stdout?.toString('utf8') ?? '')
    const rawStderr =
      typeof err.stderr === 'string' ? err.stderr : (err.stderr?.toString('utf8') ?? '')
    const stderr =
      rawStderr.trim() ||
      (err.killed ? 'Git command timed out' : err.message || 'Git command failed')
    return {
      stdout,
      stderr,
      exitCode: typeof err.code === 'number' ? err.code : 1
    }
  }
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function isPathContained(root: string, target: string): boolean {
  const compRoot = process.platform === 'win32' ? root.toLowerCase() : root
  const compTarget = process.platform === 'win32' ? target.toLowerCase() : target
  const rel = path.relative(compRoot, compTarget)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function isPathSelfOrContained(root: string, target: string): boolean {
  const compRoot = process.platform === 'win32' ? root.toLowerCase() : root
  const compTarget = process.platform === 'win32' ? target.toLowerCase() : target
  const rel = path.relative(compRoot, compTarget)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function isMissingErr(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Validates that a candidate repo-relative path is lexically confined to `repoRoot` and cannot
 * traverse outside the workspace or touch `.git` internals.
 */
export function assertSafeTurnReviewPath(repoRoot: string, rawPath: string): string {
  if (!rawPath || hasControlChar(rawPath) || rawPath.includes('\0')) {
    throw new TurnReviewPathError('GIT_PATH_INVALID', 'Invalid repository-relative path')
  }
  if (rawPath.endsWith('/') || rawPath.endsWith('\\')) {
    throw new TurnReviewPathError(
      'GIT_UNTRACKED_DIR_REFUSED',
      'Refused to operate on directory path'
    )
  }
  const normalized = rawPath.replace(/\\/g, '/')
  if (
    path.isAbsolute(rawPath) ||
    path.isAbsolute(normalized) ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new TurnReviewPathError('GIT_PATH_OUTSIDE_REPO', 'Absolute paths are not permitted')
  }
  const segments = normalized.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new TurnReviewPathError('GIT_PATH_OUTSIDE_REPO', 'Path traversal is not permitted')
  }
  if (segments.some((seg) => seg.toLowerCase() === '.git')) {
    throw new TurnReviewPathError('GIT_PATH_OUTSIDE_REPO', 'Refused to modify .git metadata')
  }

  const resolvedRoot = path.resolve(repoRoot)
  const resolvedTarget = path.resolve(resolvedRoot, ...segments)
  if (!isPathContained(resolvedRoot, resolvedTarget)) {
    throw new TurnReviewPathError('GIT_PATH_OUTSIDE_REPO', 'Resolved path escapes repository root')
  }
  return normalized
}

async function resolveSymlinkTargetInsideCheck(
  realRepo: string,
  symlinkAbsPath: string
): Promise<boolean> {
  try {
    const resolved = await fs.realpath(symlinkAbsPath)
    return isPathSelfOrContained(realRepo, resolved)
  } catch {
    // Broken symlink: inspect its raw target and resolve relative to its parent directory.
    try {
      const linkTarget = await fs.readlink(symlinkAbsPath)
      const parentReal = await fs.realpath(path.dirname(symlinkAbsPath))
      const candidate = path.resolve(parentReal, linkTarget)
      return isPathSelfOrContained(realRepo, candidate)
    } catch {
      return false
    }
  }
}

/**
 * Confirms that `safeRelPath` stays strictly inside canonical `realRepo` and that no existing
 * directory component or leaf symlink escapes the repository root.
 */
export async function assertContainedRepoTarget(
  repoRoot: string,
  rawPath: string
): Promise<{
  realRepo: string
  safeRelPath: string
  absPath: string
  leafExists: boolean
  leafIsSymlink: boolean
  leafIsDirectory: boolean
}> {
  const realRepo = await fs.realpath(repoRoot)
  const safeRelPath = assertSafeTurnReviewPath(realRepo, rawPath)
  const segments = safeRelPath.split('/')
  const absPath = path.resolve(realRepo, ...segments)

  if (!isPathContained(realRepo, absPath)) {
    throw new TurnReviewPathError('GIT_PATH_OUTSIDE_REPO', 'Resolved path escapes repository root')
  }

  let current = realRepo
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i]!)
    const isLeaf = i === segments.length - 1
    let stat: Awaited<ReturnType<typeof fs.lstat>>
    try {
      stat = await fs.lstat(current)
    } catch (error) {
      if (isMissingErr(error)) {
        return {
          realRepo,
          safeRelPath,
          absPath,
          leafExists: false,
          leafIsSymlink: false,
          leafIsDirectory: false
        }
      }
      throw error
    }

    if (stat.isSymbolicLink()) {
      const staysInside = await resolveSymlinkTargetInsideCheck(realRepo, current)
      if (!staysInside) {
        throw new TurnReviewPathError(
          'GIT_SYMLINK_OUTSIDE_REPO',
          'Refused to follow symlink escaping repository root'
        )
      }
      if (isLeaf) {
        return {
          realRepo,
          safeRelPath,
          absPath,
          leafExists: true,
          leafIsSymlink: true,
          leafIsDirectory: false
        }
      }
      // Intermediate symlink pointing inside repo could still redirect writes unexpectedly;
      // check its canonical path stays strictly contained.
      const resolvedDir = await fs.realpath(current)
      if (!isPathSelfOrContained(realRepo, resolvedDir)) {
        throw new TurnReviewPathError(
          'GIT_SYMLINK_OUTSIDE_REPO',
          'Intermediate symlink escapes repository root'
        )
      }
      continue
    }

    if (isLeaf) {
      return {
        realRepo,
        safeRelPath,
        absPath,
        leafExists: true,
        leafIsSymlink: false,
        leafIsDirectory: stat.isDirectory()
      }
    }

    if (!stat.isDirectory()) {
      throw new TurnReviewPathError(
        'GIT_PATH_INVALID',
        'Non-directory ancestor encountered in target path'
      )
    }
  }

  return {
    realRepo,
    safeRelPath,
    absPath,
    leafExists: false,
    leafIsSymlink: false,
    leafIsDirectory: false
  }
}

async function resolveTargetCwd(target: WorkspaceGitTarget): Promise<string | null> {
  let candidate = target.cwd?.trim()
  if (!candidate && target.conversationId?.trim()) {
    const conversation = await getConversation(target.conversationId.trim())
    if (conversation?.projectId) {
      const project = await getProject(conversation.projectId)
      candidate = project?.rootPath?.trim()
    }
    if (!candidate) {
      candidate = await peekConversationWorkspaceRoot(target.conversationId.trim())
    }
  }
  if (!candidate) return null

  const resolved = path.resolve(candidate)
  try {
    const stat = await fs.stat(resolved)
    return stat.isDirectory() ? resolved : path.dirname(resolved)
  } catch {
    return null
  }
}

async function resolveCanonicalRepoContext(
  target: WorkspaceGitTarget
): Promise<{ ok: true; cwd: string; repoRoot: string } | { ok: false; error: string }> {
  const cwd = await resolveTargetCwd(target)
  if (!cwd) {
    return { ok: false, error: 'Workspace directory not found' }
  }
  const probe = await runGit(cwd, ['rev-parse', '--show-toplevel'])
  if (probe.missingBinary) {
    return { ok: false, error: 'Git is not installed on this machine' }
  }
  if (probe.exitCode !== 0 || !probe.stdout.trim()) {
    return { ok: false, error: 'Not a git repository' }
  }
  try {
    const repoRoot = await fs.realpath(path.resolve(probe.stdout.trim()))
    return { ok: true, cwd, repoRoot }
  } catch {
    return { ok: false, error: 'Failed to resolve repository root' }
  }
}

async function inspectWorktreeFile(
  realRepo: string,
  relPath: string,
  options: { captureBytes: boolean; remainingBudgetBytes: number }
): Promise<{
  exists: boolean
  size?: number
  contentHash?: string
  binary?: boolean
  oversized?: boolean
  baselineBytes?: Buffer
}> {
  let check: Awaited<ReturnType<typeof assertContainedRepoTarget>>
  try {
    check = await assertContainedRepoTarget(realRepo, relPath)
  } catch {
    return { exists: false }
  }
  if (!check.leafExists || check.leafIsDirectory || check.leafIsSymlink) {
    return { exists: check.leafExists }
  }

  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    const lstat = await fs.lstat(check.absPath)
    if (!lstat.isFile()) {
      return { exists: true }
    }
    const size = lstat.size
    if (size > MAX_BASELINE_FILE_BYTES) {
      return { exists: true, size, oversized: true }
    }

    handle = await fs.open(check.absPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    const buffer = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const { bytesRead } = await handle.read(buffer, offset, size - offset, offset)
      if (bytesRead <= 0) break
      offset += bytesRead
    }
    const content = offset === size ? buffer : buffer.subarray(0, offset)
    const contentHash = createHash('sha256').update(content).digest('hex')

    const sniffEnd = Math.min(content.length, BINARY_SNIFF_BYTES)
    let binary = false
    for (let i = 0; i < sniffEnd; i += 1) {
      if (content[i] === 0) {
        binary = true
        break
      }
    }

    const allowBytes =
      options.captureBytes &&
      !binary &&
      !isCredentialPath(check.safeRelPath, check.absPath, null) &&
      content.length <= options.remainingBudgetBytes

    return {
      exists: true,
      size: content.length,
      contentHash,
      ...(binary ? { binary: true } : {}),
      ...(allowBytes ? { baselineBytes: Buffer.from(content) } : {})
    }
  } catch {
    return { exists: false }
  } finally {
    await handle?.close().catch(() => {})
  }
}

function toPublicSnapshotSummary(snapshot: StoredTurnSnapshot): WorkspaceGitTurnSnapshotSummary {
  const files: WorkspaceGitTurnSnapshotFileEntry[] = []
  for (const entry of snapshot.files.values()) {
    files.push({
      path: entry.path,
      tracked: entry.tracked,
      exists: entry.exists,
      status: entry.status,
      staged: entry.staged,
      unstaged: entry.unstaged,
      untracked: entry.untracked,
      ...(entry.contentHash ? { contentHash: entry.contentHash } : {}),
      ...(entry.size !== undefined ? { size: entry.size } : {}),
      ...(entry.binary ? { binary: true } : {}),
      ...(entry.oversized ? { oversized: true } : {}),
      hasBaselineContent: entry.hasBaselineContent
    })
  }
  return {
    id: snapshot.id,
    repoRoot: snapshot.repoRoot,
    branch: snapshot.branch,
    ...(snapshot.headOid ? { headOid: snapshot.headOid } : {}),
    capturedAt: snapshot.capturedAt,
    files
  }
}

function storeSnapshot(snapshot: StoredTurnSnapshot): void {
  snapshotStore.delete(snapshot.id)
  snapshotStore.set(snapshot.id, snapshot)
  while (snapshotStore.size > MAX_STORED_SNAPSHOTS) {
    const oldestKey = snapshotStore.keys().next().value
    if (!oldestKey) break
    snapshotStore.delete(oldestKey)
  }
}

function getSnapshotForRepo(
  snapshotId: string | undefined,
  realRepo: string
): StoredTurnSnapshot | null {
  const cleanId = snapshotId?.trim()
  if (!cleanId) return null
  const found = snapshotStore.get(cleanId)
  if (!found || found.repoRoot !== realRepo) return null
  return found
}

/**
 * Captures a baseline worktree snapshot before (or at the boundary of) an agent turn.
 */
export async function captureWorkspaceGitTurnSnapshot(
  request: WorkspaceGitTurnSnapshotCaptureRequest
): Promise<WorkspaceGitTurnSnapshotCaptureResult> {
  const ctx = await resolveCanonicalRepoContext(request)
  if (!ctx.ok) {
    return { ok: false, error: ctx.error }
  }

  const [status, headRes] = await Promise.all([
    readWorkspaceGitStatus({ cwd: ctx.repoRoot }),
    runGit(ctx.repoRoot, ['rev-parse', '--verify', 'HEAD'])
  ])
  if (!status.isRepo || status.error) {
    return { ok: false, error: status.error || 'Failed to read git status' }
  }

  const headOid = headRes.exitCode === 0 ? headRes.stdout.trim() || undefined : undefined
  const fileMap = new Map<string, StoredSnapshotFile>()
  let remainingBudget = MAX_SNAPSHOT_TOTAL_BYTES

  for (const file of status.files) {
    const inspected = await inspectWorktreeFile(ctx.repoRoot, file.path, {
      captureBytes: true,
      remainingBudgetBytes: remainingBudget
    })
    if (inspected.baselineBytes) {
      remainingBudget = Math.max(0, remainingBudget - inspected.baselineBytes.length)
    }
    fileMap.set(file.path, {
      path: file.path,
      tracked: !file.untracked,
      exists: inspected.exists,
      status: file.status,
      staged: file.staged,
      unstaged: file.unstaged,
      untracked: file.untracked,
      ...(inspected.contentHash ? { contentHash: inspected.contentHash } : {}),
      ...(inspected.size !== undefined ? { size: inspected.size } : {}),
      ...(inspected.binary ? { binary: true } : {}),
      ...(inspected.oversized ? { oversized: true } : {}),
      hasBaselineContent: Boolean(inspected.baselineBytes),
      ...(inspected.baselineBytes ? { baselineBytes: inspected.baselineBytes } : {})
    })
  }

  const id = request.turnId?.trim()
    ? `turn-${request.turnId.trim()}-${randomUUID().slice(0, 8)}`
    : `turn-${randomUUID()}`

  const stored: StoredTurnSnapshot = {
    id,
    repoRoot: ctx.repoRoot,
    branch: status.branch,
    ...(headOid ? { headOid } : {}),
    capturedAt: Date.now(),
    files: fileMap
  }
  storeSnapshot(stored)

  return {
    ok: true,
    snapshot: toPublicSnapshotSummary(stored)
  }
}

function resolveRevertStrategy(
  file: WorkspaceGitFileEntry,
  baseline: StoredSnapshotFile | undefined,
  introducedUntracked: boolean
): WorkspaceGitTurnRevertStrategy {
  if (baseline?.hasBaselineContent) return 'restore-baseline'
  const isNewFile = file.untracked || file.status === 'added'
  if (isNewFile) {
    // Only allow removing newly created files (untracked or newly staged additions) that were
    // introduced in this turn (or in fallback mode without a pre-turn baseline protecting them).
    if (introducedUntracked || !baseline) return 'remove-untracked'
    return 'unavailable'
  }
  return 'git-checkout'
}

/**
 * Compares the live worktree against a previously captured TurnSnapshot, gracefully falling back
 * to live `git status` when no baseline snapshot is provided or available.
 */
export async function diffWorkspaceGitTurnSnapshot(
  request: WorkspaceGitTurnDiffRequest
): Promise<WorkspaceGitTurnDiffResult> {
  const ctx = await resolveCanonicalRepoContext(request)
  if (!ctx.ok) {
    return { ok: false, hasBaseline: false, files: [], error: ctx.error }
  }

  const status = await readWorkspaceGitStatus({ cwd: ctx.repoRoot })
  if (!status.isRepo || status.error) {
    return {
      ok: false,
      hasBaseline: false,
      files: [],
      status,
      error: status.error || 'Failed to read git status'
    }
  }

  const snapshot = getSnapshotForRepo(request.snapshotId, ctx.repoRoot)
  const entries: WorkspaceGitTurnDiffFileEntry[] = []

  for (const file of status.files) {
    const baseline = snapshot?.files.get(file.path)
    const inspected = await inspectWorktreeFile(ctx.repoRoot, file.path, {
      captureBytes: false,
      remainingBudgetBytes: 0
    })

    const isNewFile = file.untracked || file.status === 'added'
    let changedInTurn = true
    let introducedUntracked = isNewFile
    if (snapshot) {
      if (!baseline) {
        changedInTurn = true
        introducedUntracked = isNewFile
      } else {
        introducedUntracked = false
        const statusChanged =
          baseline.status !== file.status ||
          baseline.staged !== file.staged ||
          baseline.unstaged !== file.unstaged ||
          baseline.untracked !== file.untracked
        const existenceChanged = baseline.exists !== inspected.exists
        const hashChanged =
          Boolean(baseline.contentHash || inspected.contentHash) &&
          baseline.contentHash !== inspected.contentHash
        changedInTurn = statusChanged || existenceChanged || hashChanged
      }
    }

    entries.push({
      path: file.path,
      ...(file.oldPath ? { oldPath: file.oldPath } : {}),
      status: file.status,
      staged: file.staged,
      unstaged: file.unstaged,
      untracked: file.untracked,
      conflicted: file.conflicted,
      changedInTurn,
      introducedUntracked,
      hasBaselineContent: Boolean(baseline?.hasBaselineContent),
      ...(inspected.contentHash ? { currentHash: inspected.contentHash } : {}),
      ...(baseline?.contentHash ? { baselineHash: baseline.contentHash } : {}),
      revertStrategy: resolveRevertStrategy(file, baseline, introducedUntracked)
    })
  }

  return {
    ok: true,
    hasBaseline: Boolean(snapshot),
    ...(snapshot ? { snapshotId: snapshot.id, capturedAt: snapshot.capturedAt } : {}),
    files: entries,
    status
  }
}

async function writeBaselineBytesSafely(
  realRepo: string,
  safeRelPath: string,
  bytes: Buffer
): Promise<void> {
  const check = await assertContainedRepoTarget(realRepo, safeRelPath)
  if (check.leafIsDirectory) {
    throw new TurnReviewPathError(
      'GIT_UNTRACKED_DIR_REFUSED',
      'Refused to overwrite directory with baseline file content'
    )
  }
  if (check.leafIsSymlink) {
    throw new TurnReviewPathError(
      'GIT_SYMLINK_OUTSIDE_REPO',
      'Refused to write baseline bytes through a symbolic link'
    )
  }

  const parentDir = path.dirname(check.absPath)
  await fs.mkdir(parentDir, { recursive: true })
  const realParent = await fs.realpath(parentDir)
  if (!isPathSelfOrContained(realRepo, realParent)) {
    throw new TurnReviewPathError(
      'GIT_SYMLINK_OUTSIDE_REPO',
      'Parent directory resolves outside repository root'
    )
  }

  const tmpPath = path.join(realParent, `.tuff-turn-restore-${randomUUID()}.tmp`)
  const targetInRealParent = path.join(realParent, path.basename(check.absPath))
  try {
    await fs.writeFile(tmpPath, bytes, { flag: 'wx' })
    await fs.rename(tmpPath, targetInRealParent)
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {})
    throw error
  }
}

async function isExactUntrackedFile(repoRoot: string, safeRelPath: string): Promise<boolean> {
  const verify = await runGit(
    repoRoot,
    ['ls-files', '--others', '--exclude-standard', '-z', '--', safeRelPath],
    { literalPathspecs: true }
  )
  if (verify.exitCode !== 0) return false
  return verify.stdout.split('\0').filter(Boolean).includes(safeRelPath)
}

async function isTrackedInIndex(repoRoot: string, safeRelPath: string): Promise<boolean> {
  const res = await runGit(repoRoot, ['ls-files', '--error-unmatch', '-z', '--', safeRelPath], {
    literalPathspecs: true
  })
  return res.exitCode === 0
}

async function existsInHead(repoRoot: string, safeRelPath: string): Promise<boolean> {
  const res = await runGit(repoRoot, ['cat-file', '-e', `HEAD:${safeRelPath}`])
  return res.exitCode === 0
}

/**
 * Safely reverts a single file within a Git repository:
 * - Strictly enforces repo-root containment and rejects escaping symlinks before touching disk/git.
 * - Restores pre-turn baseline bytes when captured in the active TurnSnapshot.
 * - Restores tracked files cleanly via `execFile('git', ['checkout', ..., '--', relPath])`.
 * - Removes newly created untracked files ONLY when `confirmDeleteUntracked: true` is provided and
 *   Git confirms the path is an untracked regular file (never directories, never escaping symlinks).
 */
export async function revertWorkspaceGitTurnFile(
  request: WorkspaceGitTurnRevertRequest
): Promise<WorkspaceGitTurnRevertResult> {
  const ctx = await resolveCanonicalRepoContext(request)
  if (!ctx.ok) {
    return {
      ok: false,
      path: request.path,
      code: 'GIT_NOT_REPO',
      error: ctx.error
    }
  }

  let check: Awaited<ReturnType<typeof assertContainedRepoTarget>>
  try {
    check = await assertContainedRepoTarget(ctx.repoRoot, request.path)
  } catch (error) {
    if (error instanceof TurnReviewPathError) {
      return {
        ok: false,
        path: request.path,
        code: error.code,
        error: error.message
      }
    }
    return {
      ok: false,
      path: request.path,
      code: 'GIT_PATH_INVALID',
      error: error instanceof Error ? error.message : String(error)
    }
  }

  if (check.leafIsDirectory) {
    return {
      ok: false,
      path: check.safeRelPath,
      code: 'GIT_UNTRACKED_DIR_REFUSED',
      error: 'Refused to revert or remove a directory path'
    }
  }

  const snapshot = getSnapshotForRepo(request.snapshotId, check.realRepo)
  const baseline = snapshot?.files.get(check.safeRelPath)

  // 1. Non-destructive restore to captured pre-turn baseline bytes when available.
  if (baseline?.baselineBytes) {
    try {
      await writeBaselineBytesSafely(check.realRepo, check.safeRelPath, baseline.baselineBytes)
      if (baseline.tracked && !baseline.staged) {
        const inHead = await existsInHead(check.realRepo, check.safeRelPath)
        if (inHead) {
          await runGit(check.realRepo, ['reset', '-q', 'HEAD', '--', check.safeRelPath], {
            literalPathspecs: true
          })
        }
      }
      const status = await readWorkspaceGitStatus({ cwd: check.realRepo })
      return {
        ok: true,
        path: check.safeRelPath,
        mode: 'restored-baseline',
        summary: `Restored ${check.safeRelPath} to turn baseline`,
        status
      }
    } catch (error) {
      const code = error instanceof TurnReviewPathError ? error.code : 'GIT_REVERT_FAILED'
      return {
        ok: false,
        path: check.safeRelPath,
        code,
        error: error instanceof Error ? error.message : 'Failed to restore baseline file'
      }
    }
  }

  const [inHead, inIndex, untracked] = await Promise.all([
    existsInHead(check.realRepo, check.safeRelPath),
    isTrackedInIndex(check.realRepo, check.safeRelPath),
    isExactUntrackedFile(check.realRepo, check.safeRelPath)
  ])

  // 2. Tracked file present in HEAD: restore via safe `git checkout ... -- <relPath>`.
  if (inHead) {
    const args = request.restoreStaged
      ? ['checkout', 'HEAD', '--', check.safeRelPath]
      : ['checkout', '--', check.safeRelPath]
    const res = await runGit(check.realRepo, args, { literalPathspecs: true })
    if (res.exitCode !== 0) {
      return {
        ok: false,
        path: check.safeRelPath,
        code: 'GIT_REVERT_FAILED',
        error: res.stderr.trim() || 'Failed to revert tracked file'
      }
    }
    const status = await readWorkspaceGitStatus({ cwd: check.realRepo })
    return {
      ok: true,
      path: check.safeRelPath,
      mode: 'git-checkout',
      summary: `Reverted ${check.safeRelPath}`,
      status
    }
  }

  // 3. Untracked file (or newly staged file that does not exist in HEAD).
  if (untracked || inIndex) {
    if (baseline && baseline.exists && !baseline.hasBaselineContent) {
      return {
        ok: false,
        path: check.safeRelPath,
        code: 'GIT_REVERT_FAILED',
        error:
          'Pre-turn baseline content was not retained for this binary or large untracked file; refusing destructive delete'
      }
    }
    if (!request.confirmDeleteUntracked) {
      return {
        ok: false,
        path: check.safeRelPath,
        code: 'GIT_CONFIRM_DELETE_UNTRACKED_REQUIRED',
        error: 'Explicit confirmation is required before deleting an untracked file'
      }
    }

    if (inIndex) {
      const unstageRes = await runGit(
        check.realRepo,
        ['rm', '--cached', '-f', '-q', '--', check.safeRelPath],
        { literalPathspecs: true }
      )
      if (unstageRes.exitCode !== 0) {
        return {
          ok: false,
          path: check.safeRelPath,
          code: 'GIT_REVERT_FAILED',
          error: unstageRes.stderr.trim() || 'Failed to unstage newly added file'
        }
      }
    }

    // Re-verify containment right before unlinking so a symlink race cannot escape repo root.
    let latestCheck: Awaited<ReturnType<typeof assertContainedRepoTarget>>
    try {
      latestCheck = await assertContainedRepoTarget(check.realRepo, check.safeRelPath)
    } catch (error) {
      const code = error instanceof TurnReviewPathError ? error.code : 'GIT_PATH_OUTSIDE_REPO'
      return {
        ok: false,
        path: check.safeRelPath,
        code,
        error: error instanceof Error ? error.message : String(error)
      }
    }

    if (latestCheck.leafIsDirectory) {
      return {
        ok: false,
        path: check.safeRelPath,
        code: 'GIT_UNTRACKED_DIR_REFUSED',
        error: 'Refused to recursively delete untracked directory'
      }
    }

    if (latestCheck.leafExists) {
      try {
        await fs.unlink(latestCheck.absPath)
      } catch (error) {
        return {
          ok: false,
          path: check.safeRelPath,
          code: 'GIT_REVERT_FAILED',
          error: error instanceof Error ? error.message : 'Failed to remove untracked file'
        }
      }
    }

    const status = await readWorkspaceGitStatus({ cwd: check.realRepo })
    return {
      ok: true,
      path: check.safeRelPath,
      mode: 'removed-untracked',
      summary: `Removed untracked file ${check.safeRelPath}`,
      status
    }
  }

  return {
    ok: false,
    path: check.safeRelPath,
    code: 'GIT_REVERT_FAILED',
    error: 'No revertible changes found for this path'
  }
}
