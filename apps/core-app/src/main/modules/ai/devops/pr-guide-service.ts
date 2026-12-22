import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  hostRedactionPipeline,
  type HostRedactionPipeline
} from '../../secret-vault/host-redaction-pipeline'
import { resolvePullRequestRef, type GitForgeService } from './git-forge-service'
import {
  DevOpsError,
  DevOpsErrorCode,
  type ParsedPullRequestRef,
  type PullRequestDetail,
  type PullRequestGuideRunRecord,
  type PullRequestGuideSection,
  type PullRequestLocator,
  type PullRequestReviewGuide
} from './types'

const execFileAsync = promisify(execFile)

export const PR_GUIDE_MAX_BATCH_SIZE = 20
export const PR_GUIDE_MAX_DIFF_BYTES = 128 * 1024

interface ParsedDiffFile {
  readonly path: string
  readonly additions: number
  readonly deletions: number
  readonly anchorLine: number
  readonly hunksSummary: string
}

/**
 * Parses unified diff text into per-file change metrics and first changed line anchor
 * so Review Guides can jump directly to exact diff lines.
 */
export function parseUnifiedDiffFiles(diffText: string): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = []
  const sections = diffText.split(/^diff --git /m).slice(1)
  for (const section of sections) {
    const lines = section.split(/\r?\n/)
    const header = lines[0] ?? ''
    const pathMatch = / b\/(.+)$/.exec(header)
    const filePath = pathMatch ? pathMatch[1]!.trim() : ''
    if (!filePath) continue

    let additions = 0
    let deletions = 0
    let anchorLine = 1
    let foundAnchor = false
    const hunkHeaders: string[] = []

    for (const line of lines.slice(1)) {
      if (line.startsWith('@@')) {
        hunkHeaders.push(line)
        if (!foundAnchor) {
          const lineMatch = /\+(\d+)/.exec(line)
          if (lineMatch) {
            anchorLine = Math.max(1, Number.parseInt(lineMatch[1]!, 10) || 1)
            foundAnchor = true
          }
        }
      } else if (line.startsWith('+') && !line.startsWith('+++')) {
        additions += 1
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        deletions += 1
      }
    }

    files.push({
      path: filePath,
      additions,
      deletions,
      anchorLine,
      hunksSummary: hunkHeaders.slice(0, 3).join(' | ')
    })
  }
  return files
}

function classifyIntentGroup(filePath: string): {
  title: string
  intent: string
  riskLevel: 'low' | 'medium' | 'high'
} {
  const lower = filePath.toLowerCase()
  if (
    /(auth|secret|vault|crypto|security|permission|policy|workflow|\.github\/workflows)/.test(lower)
  ) {
    return {
      title: 'Security, Credentials & CI Boundaries',
      intent: 'Changes touching authentication, secrets, permissions, or CI/CD trust boundaries',
      riskLevel: 'high'
    }
  }
  if (/(migration|schema\.ts|database|sqlite|sync|store)/.test(lower)) {
    return {
      title: 'Persistence, Schema & State Integrity',
      intent: 'Changes affecting durable storage, state transitions, or synchronization',
      riskLevel: 'high'
    }
  }
  if (/(\.test\.|\.spec\.|__tests__|evals\/|benchmarks\/)/.test(lower)) {
    return {
      title: 'Verification & Regression Tests',
      intent: 'Automated unit, integration, and evaluation test coverage',
      riskLevel: 'low'
    }
  }
  if (/(docs\/|\.md$|readme|notes\/)/.test(lower)) {
    return {
      title: 'Documentation & Contracts',
      intent: 'Specifications, PRDs, and engineering documentation updates',
      riskLevel: 'low'
    }
  }
  return {
    title: 'Core Implementation & Runtime Behavior',
    intent: 'Primary application logic and service/UI runtime changes',
    riskLevel: 'medium'
  }
}

export type PrGuideSynthesizer = (input: {
  detail: PullRequestDetail
  parsedFiles: readonly ParsedDiffFile[]
  redactedDiff: string
  checkoutDir: string | null
}) => Promise<PullRequestReviewGuide>

function defaultDeterministicSynthesizer(input: {
  detail: PullRequestDetail
  parsedFiles: readonly ParsedDiffFile[]
}): PullRequestReviewGuide {
  const groups = new Map<
    string,
    {
      title: string
      intent: string
      riskLevel: 'low' | 'medium' | 'high'
      files: Array<{
        path: string
        additions: number
        deletions: number
        anchorLine: number
        notes: string
      }>
    }
  >()

  let totalAdditions = 0
  let totalDeletions = 0
  const riskHighlights: string[] = []

  for (const file of input.parsedFiles) {
    totalAdditions += file.additions
    totalDeletions += file.deletions
    const group = classifyIntentGroup(file.path)
    let bucket = groups.get(group.title)
    if (!bucket) {
      bucket = { ...group, files: [] }
      groups.set(group.title, bucket)
    }
    const notes = file.hunksSummary
      ? `Changed +${file.additions}/-${file.deletions} (${file.hunksSummary})`
      : `Changed +${file.additions}/-${file.deletions}`
    bucket.files.push({
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
      anchorLine: file.anchorLine,
      notes
    })
    if (group.riskLevel === 'high') {
      riskHighlights.push(
        `High-risk surface modified: ${file.path} (+${file.additions}/-${file.deletions} at L${file.anchorLine})`
      )
    }
  }

  const sections: PullRequestGuideSection[] = Array.from(groups.values()).sort((a, b) => {
    const rank = { high: 0, medium: 1, low: 2 }
    return rank[a.riskLevel] - rank[b.riskLevel]
  })

  return {
    host: input.detail.host,
    repository: input.detail.repository,
    number: input.detail.number,
    url: input.detail.url,
    headSha: input.detail.headSha,
    summary: `PR #${input.detail.number} (${input.detail.title}): ${input.parsedFiles.length} file(s), +${totalAdditions}/-${totalDeletions} across ${sections.length} review section(s).`,
    generatedAt: new Date().toISOString(),
    sections,
    riskHighlights: riskHighlights.slice(0, 10),
    totalFiles: input.parsedFiles.length,
    totalAdditions,
    totalDeletions
  }
}

export interface PrGuideServiceOptions {
  readonly forgeService: GitForgeService
  readonly isEnabled?: () => boolean
  readonly localRepoDir?: string
  readonly synthesizer?: PrGuideSynthesizer
  readonly redactor?: HostRedactionPipeline
  readonly now?: () => number
  readonly tempRootDir?: string
}

/**
 * Local isolated PR Review Guide Generator & Reader (`L101`).
 *
 * Parity with T3 `write_pull_request_guides` / `read_pull_request_guide`:
 * - Fails closed with `PR_GUIDE_DISABLED` when guides are disabled.
 * - Accepts 1..20 PR locators per batch.
 * - Deduplicates concurrent runs for the same `(host, repository, number, headSha)` (single-flight join).
 * - Creates an isolated temporary checkout directory (cleaned up in `finally` on success/error).
 * - `readPullRequestGuide` is strictly read-only and NEVER starts a run (`guide: null` when absent).
 */
export class PrGuideService {
  private readonly forgeService: GitForgeService
  private readonly isEnabled: () => boolean
  private readonly localRepoDir?: string
  private readonly synthesizer: PrGuideSynthesizer
  private readonly redactor: HostRedactionPipeline
  private readonly now: () => number
  private readonly tempRootDir: string

  private readonly latestByPr = new Map<string, PullRequestGuideRunRecord>()
  private readonly inFlightByHead = new Map<string, Promise<PullRequestGuideRunRecord>>()

  constructor(options: PrGuideServiceOptions) {
    this.forgeService = options.forgeService
    this.isEnabled = options.isEnabled ?? (() => true)
    this.localRepoDir = options.localRepoDir
    this.synthesizer =
      options.synthesizer ??
      (async ({ detail, parsedFiles }) => defaultDeterministicSynthesizer({ detail, parsedFiles }))
    this.redactor = options.redactor ?? hostRedactionPipeline
    this.now = options.now ?? (() => Date.now())
    this.tempRootDir = options.tempRootDir ?? os.tmpdir()
  }

  private prKey(ref: ParsedPullRequestRef): string {
    return `${ref.host.toLowerCase()}/${ref.repository.toLowerCase()}#${ref.number}`
  }

  private headKey(ref: ParsedPullRequestRef, headSha: string): string {
    return `${this.prKey(ref)}@${headSha}`
  }

  /**
   * Starts (or joins existing same-head) review guide runs for up to 20 PRs.
   * Returns once runs have started (matches T3 `write_pull_request_guides` semantics).
   */
  async writePullRequestGuides(input: {
    pullRequests: readonly PullRequestLocator[]
    defaultRepo?: { host: string; repository: string }
    awaitCompletion?: boolean
  }): Promise<{
    runs: Array<{
      url: string
      headSha: string
      status: 'running' | 'ready' | 'failed'
      joined: boolean
    }>
  }> {
    if (!this.isEnabled()) {
      throw new DevOpsError(
        DevOpsErrorCode.PrGuideDisabled,
        'PR Review Guides are disabled by host settings'
      )
    }
    if (!Array.isArray(input.pullRequests) || input.pullRequests.length === 0) {
      throw new DevOpsError(DevOpsErrorCode.InvalidInput, 'At least 1 pull request is required')
    }
    if (input.pullRequests.length > PR_GUIDE_MAX_BATCH_SIZE) {
      throw new DevOpsError(
        DevOpsErrorCode.PrGuideLimitExceeded,
        `write_pull_request_guides accepts at most ${PR_GUIDE_MAX_BATCH_SIZE} pull requests per call`
      )
    }

    const startedRuns: Array<{
      url: string
      headSha: string
      status: 'running' | 'ready' | 'failed'
      joined: boolean
      promise: Promise<PullRequestGuideRunRecord>
    }> = []

    for (const locator of input.pullRequests) {
      const ref = resolvePullRequestRef(locator, input.defaultRepo)
      const detail = await this.forgeService.readPullRequest({
        locator: { url: ref.url },
        include: ['body', 'diff']
      })
      const runKey = this.headKey(ref, detail.headSha)
      const existingInFlight = this.inFlightByHead.get(runKey)
      if (existingInFlight) {
        startedRuns.push({
          url: ref.url,
          headSha: detail.headSha,
          status: 'running',
          joined: true,
          promise: existingInFlight
        })
        continue
      }

      const cached = this.latestByPr.get(this.prKey(ref))
      if (
        cached &&
        cached.headSha === detail.headSha &&
        cached.status === 'ready' &&
        cached.guide
      ) {
        startedRuns.push({
          url: ref.url,
          headSha: detail.headSha,
          status: 'ready',
          joined: true,
          promise: Promise.resolve(cached)
        })
        continue
      }

      const initialRecord: PullRequestGuideRunRecord = {
        key: runKey,
        ref,
        headSha: detail.headSha,
        status: 'running',
        startedAt: this.now(),
        completedAt: null,
        errorCode: null,
        guide: null
      }
      this.latestByPr.set(this.prKey(ref), initialRecord)

      const runPromise = this.executeSingleGuideRun(ref, detail, runKey)
      this.inFlightByHead.set(runKey, runPromise)
      void runPromise.finally(() => {
        if (this.inFlightByHead.get(runKey) === runPromise) {
          this.inFlightByHead.delete(runKey)
        }
      })

      startedRuns.push({
        url: ref.url,
        headSha: detail.headSha,
        status: 'running',
        joined: false,
        promise: runPromise
      })
    }

    if (input.awaitCompletion) {
      const settled = await Promise.all(startedRuns.map((item) => item.promise))
      return {
        runs: startedRuns.map((item, idx) => ({
          url: item.url,
          headSha: item.headSha,
          status: settled[idx]!.status,
          joined: item.joined
        }))
      }
    }

    return {
      runs: startedRuns.map(({ url, headSha, status, joined }) => ({
        url,
        headSha,
        status,
        joined
      }))
    }
  }

  /**
   * Pure read-only lookup of a PR's stored review guide and run state.
   * NEVER starts a run; returns `{ guide: null, runState: 'none' }` if absent.
   */
  readPullRequestGuide(input: {
    locator: PullRequestLocator
    defaultRepo?: { host: string; repository: string; number?: number }
  }): {
    url: string
    runState: 'none' | 'running' | 'ready' | 'failed'
    headSha: string | null
    errorCode: string | null
    guide: PullRequestReviewGuide | null
  } {
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    const record = this.latestByPr.get(this.prKey(ref))
    if (!record) {
      return {
        url: ref.url,
        runState: 'none',
        headSha: null,
        errorCode: null,
        guide: null
      }
    }
    return {
      url: ref.url,
      runState: record.status,
      headSha: record.headSha,
      errorCode: record.errorCode,
      guide: record.guide
    }
  }

  /** Awaits all currently running guide jobs (useful in graceful shutdown & tests). */
  async waitForAllRuns(): Promise<void> {
    await Promise.allSettled(Array.from(this.inFlightByHead.values()))
  }

  private async executeSingleGuideRun(
    ref: ParsedPullRequestRef,
    detail: PullRequestDetail,
    runKey: string
  ): Promise<PullRequestGuideRunRecord> {
    const tempDir = await fs.mkdtemp(path.join(this.tempRootDir, 'tuff-pr-guide-'))
    let worktreeCreated = false
    let checkoutDir: string | null = null

    try {
      if (this.localRepoDir) {
        const worktreePath = path.join(tempDir, 'checkout')
        try {
          await execFileAsync(
            'git',
            ['worktree', 'add', '--detach', worktreePath, detail.headSha],
            { cwd: this.localRepoDir, timeout: 15_000 }
          )
          worktreeCreated = true
          checkoutDir = worktreePath
        } catch {
          // Commit may only exist remotely; proceed cleanly with fetched redacted diff.
          checkoutDir = null
        }
      }

      const rawDiff = detail.diff ?? ''
      const redacted = this.redactor.redactText(rawDiff, {
        channel: 'artifacts',
        maxBytes: PR_GUIDE_MAX_DIFF_BYTES
      })
      const parsedFiles = parseUnifiedDiffFiles(redacted.text)

      const guide = await this.synthesizer({
        detail,
        parsedFiles,
        redactedDiff: redacted.text,
        checkoutDir
      })

      const readyRecord: PullRequestGuideRunRecord = {
        key: runKey,
        ref,
        headSha: detail.headSha,
        status: 'ready',
        startedAt: this.latestByPr.get(this.prKey(ref))?.startedAt ?? this.now(),
        completedAt: this.now(),
        errorCode: null,
        guide
      }
      this.latestByPr.set(this.prKey(ref), readyRecord)
      return readyRecord
    } catch (error) {
      const errorCode = error instanceof DevOpsError ? error.code : DevOpsErrorCode.NetworkError
      const failedRecord: PullRequestGuideRunRecord = {
        key: runKey,
        ref,
        headSha: detail.headSha,
        status: 'failed',
        startedAt: this.latestByPr.get(this.prKey(ref))?.startedAt ?? this.now(),
        completedAt: this.now(),
        errorCode,
        guide: null
      }
      this.latestByPr.set(this.prKey(ref), failedRecord)
      return failedRecord
    } finally {
      if (worktreeCreated && this.localRepoDir && checkoutDir) {
        await execFileAsync('git', ['worktree', 'remove', '--force', checkoutDir], {
          cwd: this.localRepoDir,
          timeout: 10_000
        }).catch(() => undefined)
      }
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
