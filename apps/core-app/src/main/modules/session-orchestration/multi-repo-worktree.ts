import type {
  OrchestrationMultiRepoDiffEntry,
  OrchestrationMultiRepoWorktreeDiffResult,
  OrchestrationSessionWorktreeRecord
} from '@talex-touch/utils/types/session-orchestration'
import path from 'node:path'
import { SessionOrchestrationErrorCode } from '@talex-touch/utils/types/session-orchestration'
import {
  type GitWorktreeManager,
  gitWorktreeManager as defaultGitWorktreeManager,
  isGitWorktreeError
} from '../ai/worktree'
import { redactOrchestrationText, SessionOrchestrationError } from './errors'
import type { SessionOrchestrationStore } from './session-orchestration-store'

export const MAX_MULTI_REPO_TRACKED_FOLDERS = 128
export const DEFAULT_AUTO_MULTI_REPO_LIMIT = 8

export interface AcquireMultiRepoWorktreesInput {
  sessionId: string
  runId: string
  repositories: readonly string[]
  baseRef?: string
  slug?: string
  startFromOrigin?: boolean
}

export interface AcquireMultiRepoWorktreesResult {
  records: OrchestrationSessionWorktreeRecord[]
  primary: OrchestrationSessionWorktreeRecord
  promptMappingSection: string
  envMapping: Record<string, string>
}

export interface ReleaseMultiRepoWorktreesResult {
  released: string[]
  preservedDirty: string[]
  failed: string[]
}

/**
 * Resolves the target repository list for multi-repo worktree acquisition (L010):
 * - Validates `trackedFolders <= 128`
 * - If `explicitRepositories` is omitted, defaults to all `trackedFolders` ONLY when `<= 8`
 *   (prevents accidental disk explosion on huge workspace collections).
 */
export function resolveTargetMultiRepoList(
  trackedFolders: readonly string[],
  explicitRepositories?: readonly string[]
): string[] {
  const normalizedTracked = Array.from(
    new Set(
      trackedFolders
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0 && path.isAbsolute(entry))
    )
  )
  if (normalizedTracked.length > MAX_MULTI_REPO_TRACKED_FOLDERS) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Project trackedFolders (${normalizedTracked.length}) exceeds maximum of ${MAX_MULTI_REPO_TRACKED_FOLDERS}`
    )
  }

  if (explicitRepositories && explicitRepositories.length > 0) {
    const normalizedExplicit = Array.from(
      new Set(explicitRepositories.map((entry) => entry.trim()).filter((entry) => entry.length > 0))
    )
    if (normalizedExplicit.length > MAX_MULTI_REPO_TRACKED_FOLDERS) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Requested repositories (${normalizedExplicit.length}) exceeds maximum of ${MAX_MULTI_REPO_TRACKED_FOLDERS}`
      )
    }
    for (const repo of normalizedExplicit) {
      if (!path.isAbsolute(repo)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Repository path must be absolute: '${repo}'`
        )
      }
      if (normalizedTracked.length > 0 && !normalizedTracked.includes(repo)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Repository '${repo}' is not registered in project trackedFolders`
        )
      }
    }
    return normalizedExplicit
  }

  if (normalizedTracked.length === 0) {
    return []
  }

  if (normalizedTracked.length > DEFAULT_AUTO_MULTI_REPO_LIMIT) {
    throw new SessionOrchestrationError(
      SessionOrchestrationErrorCode.InvalidInput,
      `Project has ${normalizedTracked.length} trackedFolders (> ${DEFAULT_AUTO_MULTI_REPO_LIMIT}); specify workspaceStrategy.repositories explicitly to prevent unintended worktree proliferation`
    )
  }

  return normalizedTracked
}

export function formatMultiRepoPromptSection(
  records: readonly OrchestrationSessionWorktreeRecord[]
): string {
  if (records.length === 0) return ''
  const lines = [
    'Multi-repository isolated worktree mapping (always edit files inside the isolated worktreePath, never the primary repoRoot):'
  ]
  for (const record of records) {
    const role = record.primaryFlag ? 'primary' : 'linked'
    lines.push(
      `- [${role}] repo=${path.basename(record.repoRoot)} branch=${record.branch} worktreePath=${record.worktreePath}`
    )
  }
  return lines.join('\n')
}

export function buildMultiRepoEnvMapping(
  records: readonly OrchestrationSessionWorktreeRecord[]
): Record<string, string> {
  const env: Record<string, string> = {}
  if (records.length === 0) return env
  env.TUFF_MULTI_REPO_WORKTREES = JSON.stringify(
    records.map((record) => ({
      repoRoot: record.repoRoot,
      worktreePath: record.worktreePath,
      branch: record.branch,
      primary: record.primaryFlag
    }))
  )
  return env
}

/**
 * Coordinates atomic multi-repository worktree acquisition, rollback on partial failure,
 * aggregated cross-repo diffing, and independent per-repo dirty-preserving release (L010).
 */
export class MultiRepoWorktreeCoordinator {
  private readonly store: SessionOrchestrationStore
  private readonly worktreeManager: GitWorktreeManager
  private readonly getSecrets: () => readonly string[]

  constructor(options: {
    store: SessionOrchestrationStore
    worktreeManager?: GitWorktreeManager
    getSecrets?: () => readonly string[]
  }) {
    this.store = options.store
    this.worktreeManager = options.worktreeManager ?? defaultGitWorktreeManager
    this.getSecrets = options.getSecrets ?? (() => [])
  }

  async acquireMultiRepoWorktrees(
    input: AcquireMultiRepoWorktreesInput
  ): Promise<AcquireMultiRepoWorktreesResult> {
    if (input.repositories.length === 0) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'At least one repository is required for multi-repo worktree acquisition'
      )
    }
    if (input.repositories.length > MAX_MULTI_REPO_TRACKED_FOLDERS) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Cannot acquire more than ${MAX_MULTI_REPO_TRACKED_FOLDERS} worktrees for one session`
      )
    }

    const acquired: Array<{
      worktreeId: string
      repoRoot: string
      worktreePath: string
      branch: string
      primaryFlag: boolean
      createdAt: number
    }> = []

    const branchPrefix = input.slug?.trim() ? `tuff/${input.slug.trim()}` : undefined

    try {
      for (let i = 0; i < input.repositories.length; i += 1) {
        const repoRoot = input.repositories[i]!
        const lease = await this.worktreeManager.acquireWorktree({
          runId: `${input.runId}-r${i}`,
          conversationId: input.sessionId,
          repoRoot,
          ...(input.baseRef ? { baseRef: input.baseRef } : {}),
          ...(branchPrefix ? { branchPrefix } : {}),
          ...(input.startFromOrigin !== undefined ? { startFromOrigin: input.startFromOrigin } : {})
        })
        acquired.push({
          worktreeId: lease.worktreeId,
          repoRoot: lease.repoRoot,
          worktreePath: lease.worktreePath,
          branch: lease.branchName ?? lease.baseRef,
          primaryFlag: i === 0,
          createdAt: lease.createdAt
        })
      }
    } catch (error) {
      // All-or-nothing transactional rollback: clean up every previously acquired repo worktree.
      for (const created of acquired) {
        await this.worktreeManager
          .releaseWorktree(created.worktreeId, { force: true, deleteBranch: true })
          .catch(() => undefined)
      }
      const message = isGitWorktreeError(error)
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error)
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.WorktreeError,
        `Multi-repo worktree acquisition rolled back after failure: ${message}`
      )
    }

    const records: OrchestrationSessionWorktreeRecord[] = acquired.map((item) => ({
      sessionId: input.sessionId,
      repoRoot: item.repoRoot,
      worktreeId: item.worktreeId,
      worktreePath: item.worktreePath,
      branch: item.branch,
      primaryFlag: item.primaryFlag,
      createdAt: item.createdAt
    }))

    try {
      await this.store.saveSessionWorktrees(input.sessionId, records)
    } catch (dbError) {
      for (const created of acquired) {
        await this.worktreeManager
          .releaseWorktree(created.worktreeId, { force: true, deleteBranch: true })
          .catch(() => undefined)
      }
      throw dbError
    }

    return {
      records,
      primary: records[0]!,
      promptMappingSection: formatMultiRepoPromptSection(records),
      envMapping: buildMultiRepoEnvMapping(records)
    }
  }

  async getAggregatedDiff(
    sessionId: string,
    options?: { maxBytesPerRepo?: number }
  ): Promise<OrchestrationMultiRepoWorktreeDiffResult> {
    const records = await this.store.listSessionWorktrees(sessionId)
    const maxBytes =
      typeof options?.maxBytesPerRepo === 'number' && Number.isFinite(options.maxBytesPerRepo)
        ? Math.min(256 * 1024, Math.max(1024, Math.floor(options.maxBytesPerRepo)))
        : 64 * 1024

    const repositories: OrchestrationMultiRepoDiffEntry[] = []
    let totalChangedFiles = 0
    const secrets = this.getSecrets()

    for (const record of records) {
      const diff = await this.worktreeManager.getWorktreeDiff(record.worktreeId, { maxBytes })
      const changedFiles = diff.status.changedFiles.map((file) => ({
        path: file.path,
        status: `${file.indexStatus}${file.worktreeStatus}`.trim() || file.kind,
        untracked: file.untracked
      }))
      totalChangedFiles += changedFiles.length
      repositories.push({
        repoRoot: record.repoRoot,
        worktreeId: record.worktreeId,
        branch: diff.status.branchName ?? record.branch,
        dirty: diff.status.dirty,
        changedFiles,
        patch: redactOrchestrationText(diff.patch, secrets).text,
        truncated: diff.truncated
      })
    }

    return {
      sessionId,
      repositories,
      totalChangedFiles
    }
  }

  async releaseSessionWorktrees(
    sessionId: string,
    options?: { force?: boolean }
  ): Promise<ReleaseMultiRepoWorktreesResult> {
    const records = await this.store.listSessionWorktrees(sessionId)
    const force = options?.force === true
    const result: ReleaseMultiRepoWorktreesResult = {
      released: [],
      preservedDirty: [],
      failed: []
    }

    for (const record of records) {
      try {
        if (!force) {
          const status = await this.worktreeManager.inspectWorktree(record.worktreeId)
          if (status.dirty) {
            result.preservedDirty.push(record.worktreeId)
            continue
          }
        }
        await this.worktreeManager.releaseWorktree(record.worktreeId, {
          force,
          deleteBranch: true
        })
        await this.store.deleteSessionWorktree(sessionId, record.worktreeId)
        result.released.push(record.worktreeId)
      } catch (error) {
        if (isGitWorktreeError(error) && error.code === 'WORKTREE_DIRTY') {
          result.preservedDirty.push(record.worktreeId)
        } else {
          result.failed.push(record.worktreeId)
        }
      }
    }

    return result
  }
}
