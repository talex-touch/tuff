import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { HostRedactionPipeline } from '../../secret-vault/host-redaction-pipeline'
import {
  createDevOpsToolDispatcher,
  DEVOPS_CATALOG_TOOLS,
  DEVOPS_MCP_TOOLS,
  DevOpsErrorCode,
  DevOpsPreferencesStore,
  formatPullRequestDraft,
  GitForgeService,
  GitHubForgeHttpClient,
  GitHubIssueTrackerClient,
  IssueTrackerService,
  PrGuideService,
  PrWatchCoordinator,
  runDevOpsPreflight,
  scanWorkflowYamlSecurity,
  T3_TO_TUFF_DEVOPS_TOOL_MAP,
  type PrWatchWakeEvent
} from './index'

const execFileAsync = promisify(execFile)

interface MockGitHubState {
  prs: Map<
    number,
    {
      number: number
      title: string
      body: string
      state: 'open' | 'closed'
      merged_at: string | null
      draft: boolean
      head: { ref: string; sha: string }
      base: { ref: string }
      user: { login: string }
      labels: Array<{ name: string }>
      mergeable: boolean
      updated_at: string
      checks: Array<{
        id: number
        name: string
        status: string
        conclusion: string | null
        required: boolean
        check_suite: { id: number }
      }>
      comments: Array<{ id: number; user: { login: string }; body: string; created_at: string }>
      reviewComments: Array<{
        id: number
        path: string
        line: number
        resolved: boolean
        user: { login: string }
        body: string
        created_at: string
      }>
      diff: string
    }
  >
  jobLogs: Map<number, string>
  reruns: number[]
  mergedOrder: number[]
  issues: Map<
    number,
    {
      number: number
      title: string
      body: string
      state: string
      valid_states: string[]
      labels: Array<{ name: string }>
      assignees: Array<{ login: string }>
      updated_at: string
      comments: Array<{ id: number; user: { login: string }; body: string; created_at: string }>
      linked_pull_requests: Array<{ url: string; number: number; state: string }>
    }
  >
}

async function startMockGitHubServer(): Promise<{
  baseUrl: string
  state: MockGitHubState
  close: () => Promise<void>
}> {
  const state: MockGitHubState = {
    prs: new Map(),
    jobLogs: new Map(),
    reruns: [],
    mergedOrder: [],
    issues: new Map()
  }

  let nextId = 100
  const readJson = async (
    req: import('node:http').IncomingMessage
  ): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathname = urlObj.pathname
      const method = req.method ?? 'GET'
      const send = (status: number, body: unknown, contentType = 'application/json'): void => {
        const text = contentType === 'application/json' ? JSON.stringify(body) : String(body)
        res.writeHead(status, { 'content-type': contentType })
        res.end(text)
      }

      // PR list / create
      if (pathname === '/repos/acme/tuff/pulls' && method === 'GET') {
        const headFilter = urlObj.searchParams.get('head')
        const stateFilter = urlObj.searchParams.get('state') ?? 'open'
        const list = Array.from(state.prs.values()).filter((p) => {
          if (stateFilter !== 'all' && p.state !== stateFilter) return false
          if (headFilter && !headFilter.endsWith(`:${p.head.ref}`)) return false
          return true
        })
        return send(200, list)
      }
      if (pathname === '/repos/acme/tuff/pulls' && method === 'POST') {
        const body = await readJson(req)
        const num = state.prs.size + 1
        const pr = {
          number: num,
          title: String(body.title ?? ''),
          body: String(body.body ?? ''),
          state: 'open' as const,
          merged_at: null,
          draft: Boolean(body.draft),
          head: { ref: String(body.head ?? 'task/feat/demo'), sha: `sha_pr_${num}` },
          base: { ref: String(body.base ?? 'master') },
          user: { login: 'dev' },
          labels: [],
          mergeable: true,
          updated_at: new Date().toISOString(),
          checks: [],
          comments: [],
          reviewComments: [],
          diff: 'diff --git a/src/auth/token.ts b/src/auth/token.ts\n@@ -1,2 +1,4 @@\n+const ok = true\n+export { ok }\n'
        }
        state.prs.set(num, pr)
        return send(201, pr)
      }

      // Single PR read / update
      const prMatch = /^\/repos\/acme\/tuff\/pulls\/(\d+)$/.exec(pathname)
      if (prMatch) {
        const pr = state.prs.get(Number(prMatch[1]))
        if (!pr) return send(404, { message: 'Not Found' })
        if (method === 'GET') {
          if (req.headers.accept === 'application/vnd.github.v3.diff') {
            return send(200, pr.diff, 'text/plain')
          }
          return send(200, pr)
        }
        if (method === 'PATCH') {
          const body = await readJson(req)
          if (typeof body.title === 'string') pr.title = body.title
          if (typeof body.body === 'string') pr.body = body.body
          if (body.state === 'open' || body.state === 'closed') pr.state = body.state
          if (typeof body.draft === 'boolean') pr.draft = body.draft
          return send(200, pr)
        }
      }

      // PR checks
      const checksMatch = /^\/repos\/acme\/tuff\/commits\/([^/]+)\/check-runs$/.exec(pathname)
      if (checksMatch && method === 'GET') {
        const sha = decodeURIComponent(checksMatch[1]!)
        const pr = Array.from(state.prs.values()).find((p) => p.head.sha === sha)
        return send(200, { check_runs: pr?.checks ?? [] })
      }

      // PR comments / review comments / reviews / merge / labels / reviewers
      const prCommentsMatch = /^\/repos\/acme\/tuff\/pulls\/(\d+)\/comments$/.exec(pathname)
      if (prCommentsMatch && method === 'GET') {
        const pr = state.prs.get(Number(prCommentsMatch[1]))
        return send(200, pr?.reviewComments ?? [])
      }
      const prReplyMatch = /^\/repos\/acme\/tuff\/pulls\/(\d+)\/comments\/([^/]+)\/replies$/.exec(
        pathname
      )
      if (prReplyMatch && method === 'POST') {
        const body = await readJson(req)
        const id = ++nextId
        return send(201, { id, body: body.body })
      }
      const prResolveMatch =
        /^\/repos\/acme\/tuff\/pulls\/(\d+)\/threads\/([^/]+)\/resolution$/.exec(pathname)
      if (prResolveMatch && method === 'POST') {
        const body = await readJson(req)
        return send(200, { resolved: Boolean(body.resolved) })
      }
      const prReviewMatch = /^\/repos\/acme\/tuff\/pulls\/(\d+)\/reviews$/.exec(pathname)
      if (prReviewMatch && method === 'POST') {
        return send(200, { id: ++nextId })
      }
      const prMergeMatch = /^\/repos\/acme\/tuff\/pulls\/(\d+)\/merge$/.exec(pathname)
      if (prMergeMatch && method === 'PUT') {
        const num = Number(prMergeMatch[1])
        const pr = state.prs.get(num)
        if (!pr) return send(404, { message: 'Not Found' })
        pr.state = 'closed'
        pr.merged_at = new Date().toISOString()
        state.mergedOrder.push(num)
        return send(200, { merged: true, sha: pr.head.sha })
      }
      const prLabelsMatch = /^\/repos\/acme\/tuff\/issues\/(\d+)\/labels$/.exec(pathname)
      if (prLabelsMatch && method === 'POST') {
        const pr = state.prs.get(Number(prLabelsMatch[1]))
        const body = await readJson(req)
        if (pr && Array.isArray(body.labels)) {
          for (const l of body.labels) pr.labels.push({ name: String(l) })
        }
        return send(200, pr?.labels ?? [])
      }
      const prReviewersMatch = /^\/repos\/acme\/tuff\/pulls\/(\d+)\/requested_reviewers$/.exec(
        pathname
      )
      if (prReviewersMatch && method === 'POST') {
        return send(201, {})
      }

      // CI job logs & rerun
      const jobLogMatch = /^\/repos\/acme\/tuff\/actions\/jobs\/(\d+)\/logs$/.exec(pathname)
      if (jobLogMatch && method === 'GET') {
        const log = state.jobLogs.get(Number(jobLogMatch[1]))
        if (log === undefined) return send(404, { message: 'Not Found' })
        return send(200, log, 'text/plain')
      }
      const jobRerunMatch = /^\/repos\/acme\/tuff\/actions\/jobs\/(\d+)\/rerun$/.exec(pathname)
      if (jobRerunMatch && method === 'POST') {
        state.reruns.push(Number(jobRerunMatch[1]))
        return send(201, {})
      }

      // Issues endpoints (also shared issue comments for PRs)
      if (pathname === '/repos/acme/tuff/issues' && method === 'GET') {
        const page = Number(urlObj.searchParams.get('page') ?? '1')
        const perPage = Number(urlObj.searchParams.get('per_page') ?? '30')
        const all = Array.from(state.issues.values())
        const slice = all.slice((page - 1) * perPage, page * perPage)
        return send(200, slice)
      }
      if (pathname === '/repos/acme/tuff/issues' && method === 'POST') {
        const body = await readJson(req)
        const num = state.issues.size + 10
        const issue = {
          number: num,
          title: String(body.title ?? ''),
          body: String(body.body ?? ''),
          state: 'open',
          valid_states: ['open', 'in_progress', 'closed'],
          labels: (Array.isArray(body.labels) ? body.labels : []).map((l) => ({ name: String(l) })),
          assignees: (Array.isArray(body.assignees) ? body.assignees : []).map((a) => ({
            login: String(a)
          })),
          updated_at: new Date().toISOString(),
          comments: [],
          linked_pull_requests: []
        }
        state.issues.set(num, issue)
        return send(201, issue)
      }
      const issueMatch = /^\/repos\/acme\/tuff\/issues\/(\d+)$/.exec(pathname)
      if (issueMatch) {
        const num = Number(issueMatch[1])
        const issue = state.issues.get(num)
        if (!issue) return send(404, { message: 'Not Found' })
        if (method === 'GET') return send(200, issue)
        if (method === 'PATCH') {
          const body = await readJson(req)
          if (typeof body.state === 'string') issue.state = body.state
          return send(200, issue)
        }
      }
      const issueCommentsMatch = /^\/repos\/acme\/tuff\/issues\/(\d+)\/comments$/.exec(pathname)
      if (issueCommentsMatch) {
        const num = Number(issueCommentsMatch[1])
        const pr = state.prs.get(num)
        const issue = state.issues.get(num)
        if (method === 'GET') {
          return send(200, issue?.comments ?? pr?.comments ?? [])
        }
        if (method === 'POST') {
          const body = await readJson(req)
          const comment = {
            id: ++nextId,
            user: { login: 'bot' },
            body: String(body.body ?? ''),
            created_at: new Date().toISOString()
          }
          issue?.comments.push(comment)
          pr?.comments.push(comment)
          return send(201, comment)
        }
      }

      return send(404, { message: `Unhandled ${method} ${pathname}` })
    })()
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as { port: number }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    state,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

const cleanupDirs: string[] = []
afterEach(async () => {
  for (const dir of cleanupDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('DevOps Engineering Loops L099-L103', () => {
  it('L099: handles PR lifecycle, expectedHeadSha CAS guard, stack merge, and thread link filtering', async () => {
    const gh = await startMockGitHubServer()
    try {
      const client = new GitHubForgeHttpClient({
        apiBaseUrl: gh.baseUrl,
        resolveToken: async () => 'ghp_testTokenForLoopbackIntegration00001'
      })
      const badgeEvents: number[] = []
      const forge = new GitForgeService({
        client,
        gitHelper: {
          getCurrentBranch: async () => 'task/feat/pr-demo',
          getDefaultBaseBranch: async () => 'master',
          getOriginRepository: async () => ({ host: 'github.com', repository: 'acme/tuff' }),
          pushBranch: async () => undefined
        },
        onThreadBadgeUpdate: (_tid, links) => badgeEvents.push(links.length)
      })

      // Create PR #1 and verify idempotent reuse on second call
      const created = await forge.createPullRequest({
        threadId: 'thread-1',
        cwd: '/tmp',
        title: 'feat(devops): stack layer 1',
        body: 'Base layer'
      })
      expect(created.created).toBe(true)
      expect(created.pr.number).toBe(1)

      const reused = await forge.createPullRequest({
        threadId: 'thread-1',
        cwd: '/tmp',
        title: 'feat(devops): stack layer 1',
        body: 'Base layer'
      })
      expect(reused.created).toBe(false)
      expect(reused.pr.number).toBe(1)

      // Link many URLs including invalid URL classification
      const linkedMany = forge.linkPullRequests('thread-1', [
        'https://github.com/acme/tuff/pull/2',
        'https://github.com/acme/tuff/issues/99'
      ])
      expect(linkedMany.linked).toHaveLength(1)
      expect(linkedMany.invalidUrls).toEqual(['https://github.com/acme/tuff/issues/99'])

      // Seed PR #2 for stacked merge & test head SHA CAS failure
      gh.state.prs.set(2, {
        ...gh.state.prs.get(1)!,
        number: 2,
        head: { ref: 'task/feat/layer-2', sha: 'sha_pr_2_current' },
        title: 'feat(devops): stack layer 2'
      })
      await forge.readPullRequest({
        threadId: 'thread-1',
        locator: { url: 'https://github.com/acme/tuff/pull/2' },
        include: ['body', 'diff']
      })

      // Approve with stale expectedHeadSha MUST fail with PR_HEAD_MOVED
      await expect(
        forge.reviewPullRequest({
          locator: { url: 'https://github.com/acme/tuff/pull/2' },
          verdict: 'approve',
          expectedHeadSha: 'sha_stale_000'
        })
      ).rejects.toMatchObject({ code: DevOpsErrorCode.PrHeadMoved })

      // Merge with stale expectedHeadSha MUST fail with PR_HEAD_MOVED
      await expect(
        forge.mergePullRequest({
          threadId: 'thread-1',
          locator: { url: 'https://github.com/acme/tuff/pull/2' },
          expectedHeadSha: 'sha_stale_000'
        })
      ).rejects.toMatchObject({ code: DevOpsErrorCode.PrHeadMoved })

      // Valid approval + stack merge merges #1 then #2 bottom-to-top
      const approval = await forge.reviewPullRequest({
        locator: { url: 'https://github.com/acme/tuff/pull/2' },
        verdict: 'approve',
        expectedHeadSha: 'sha_pr_2_current',
        comments: [{ path: 'src/auth/token.ts', line: 2, body: 'Looks solid' }]
      })
      expect(approval.verdict).toBe('approve')

      const merged = await forge.mergePullRequest({
        threadId: 'thread-1',
        locator: { url: 'https://github.com/acme/tuff/pull/2' },
        expectedHeadSha: 'sha_pr_2_current',
        stack: true
      })
      expect(merged.merged).toBe(true)
      expect(merged.mergedStackNumbers).toEqual([1, 2])
      expect(gh.state.mergedOrder).toEqual([1, 2])

      // Link an unknown-state PR #3 and unlink merged PRs: #3 MUST stay linked
      forge.linkPullRequest('thread-1', { url: 'https://github.com/acme/tuff/pull/3' })
      const unlinked = forge.unlinkPullRequests('thread-1', ['merged'])
      expect(unlinked.unlinkedUrls).toHaveLength(2)
      expect(unlinked.remainingCount).toBe(1)
      expect(badgeEvents.length).toBeGreaterThan(0)
    } finally {
      await gh.close()
    }
  })

  it('L100: watches PR without duplicate wakes, redacts CI logs before truncation, reruns checks, and restores snapshots', async () => {
    const gh = await startMockGitHubServer()
    try {
      const redactor = new HostRedactionPipeline()
      const injectedSecret = 'super_secret_ci_token_XYZ987654'
      redactor.registerActiveSecret('ci-test', injectedSecret)

      const client = new GitHubForgeHttpClient({
        apiBaseUrl: gh.baseUrl,
        resolveToken: async () => 'ghp_testTokenForWatchLoop00000002',
        redactor
      })
      const forge = new GitForgeService({ client })

      gh.state.prs.set(5, {
        number: 5,
        title: 'fix: ci pipeline',
        body: 'body',
        state: 'open',
        merged_at: null,
        draft: false,
        head: { ref: 'task/fix/ci', sha: 'sha_v1' },
        base: { ref: 'master' },
        user: { login: 'dev' },
        labels: [],
        mergeable: true,
        updated_at: new Date().toISOString(),
        checks: [
          {
            id: 501,
            name: 'PR Quality',
            status: 'in_progress',
            conclusion: null,
            required: true,
            check_suite: { id: 9001 }
          }
        ],
        comments: [
          {
            id: 1,
            user: { login: 'old' },
            body: 'Pre-existing comment',
            created_at: '2026-12-20T00:00:00Z'
          }
        ],
        reviewComments: [],
        diff: ''
      })

      let profile: 'balanced' | 'battery-saver' = 'balanced'
      const wakes: PrWatchWakeEvent[] = []
      const coordinator = new PrWatchCoordinator({
        forgeService: forge,
        onWake: (events) => {
          wakes.push(...events)
        },
        getActivityProfile: () => profile,
        redactor,
        timerApi: {
          setTimeout: () => 1 as unknown as ReturnType<typeof setTimeout>,
          clearTimeout: () => undefined
        }
      })

      const started = await coordinator.watchPullRequest({
        threadId: 'thread-ci',
        locator: { url: 'https://github.com/acme/tuff/pull/5' },
        until: 'checks'
      })
      expect(started.alreadyWatching).toBe(false)

      // Unchanged poll MUST produce zero wakes and respect battery-saver throttling (>=50% reduction)
      expect(await coordinator.pollWatchOnce(started.watchId)).toEqual([])
      const balancedDelay = coordinator.computePollDelayMs(0)
      profile = 'battery-saver'
      const saverDelay = coordinator.computePollDelayMs(0)
      expect(saverDelay).toBeGreaterThanOrEqual(balancedDelay * 2)

      // Fail check + inject secret inside CI logs
      gh.state.prs.get(5)!.checks[0]!.status = 'completed'
      gh.state.prs.get(5)!.checks[0]!.conclusion = 'failure'
      gh.state.jobLogs.set(
        501,
        `line1\nAuthorization: Bearer ${injectedSecret}\nFAIL test/foo.test.ts\n`
      )

      const failEvents = await coordinator.pollWatchOnce(started.watchId)
      expect(failEvents.map((e) => e.kind)).toContain('check_failed')

      const ciLogRes = await coordinator.readCiLogs({
        locator: { url: 'https://github.com/acme/tuff/pull/5' },
        tailLines: 10
      })
      expect(ciLogRes.logs).not.toContain(injectedSecret)
      expect(ciLogRes.logs).toContain('[REDACTED]')
      expect(ciLogRes.redactedCount).toBeGreaterThanOrEqual(1)

      // Rerun failed check
      const rerun = await coordinator.rerunCi({
        locator: { url: 'https://github.com/acme/tuff/pull/5' }
      })
      expect(rerun.rerunCount).toBe(1)
      expect(gh.state.reruns).toEqual([501])

      // Snapshot restore across cold restart
      const snapshot = coordinator.exportSnapshot()
      coordinator.dispose()

      const restoredCoordinator = new PrWatchCoordinator({
        forgeService: forge,
        onWake: (events) => {
          wakes.push(...events)
        },
        redactor,
        timerApi: {
          setTimeout: () => 1 as unknown as ReturnType<typeof setTimeout>,
          clearTimeout: () => undefined
        }
      })
      expect(restoredCoordinator.restoreSnapshot(snapshot)).toBe(1)

      // Check passes -> wakes required_checks_passed and auto-unwatches (`until: 'checks'`)
      gh.state.prs.get(5)!.checks[0]!.conclusion = 'success'
      const passEvents = await restoredCoordinator.pollWatchOnce(started.watchId)
      expect(passEvents.map((e) => e.kind)).toContain('required_checks_passed')
      expect(restoredCoordinator.listActiveWatches()).toHaveLength(0)
      restoredCoordinator.dispose()
    } finally {
      await gh.close()
    }
  })

  it('L101: enforces PR Review Guide fail-closed gate, >20 limit, same-head single-flight join, and read-only queries', async () => {
    const gh = await startMockGitHubServer()
    const tempBase = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-guide-test-'))
    cleanupDirs.push(tempBase)
    try {
      const client = new GitHubForgeHttpClient({
        apiBaseUrl: gh.baseUrl,
        resolveToken: async () => 'ghp_testTokenForGuidesLoop0000003'
      })
      const forge = new GitForgeService({ client })
      gh.state.prs.set(7, {
        number: 7,
        title: 'feat(security): harden token verifier',
        body: 'hardening',
        state: 'open',
        merged_at: null,
        draft: false,
        head: { ref: 'task/feat/sec', sha: 'sha_guide_7' },
        base: { ref: 'master' },
        user: { login: 'dev' },
        labels: [],
        mergeable: true,
        updated_at: new Date().toISOString(),
        checks: [],
        comments: [],
        reviewComments: [],
        diff: 'diff --git a/apps/core-app/src/main/modules/secret-vault/auth.ts b/apps/core-app/src/main/modules/secret-vault/auth.ts\n@@ -10,2 +10,5 @@\n+export const verified = true\n'
      })

      let enabled = false
      let synthesizerCalls = 0
      const guideService = new PrGuideService({
        forgeService: forge,
        isEnabled: () => enabled,
        tempRootDir: tempBase,
        synthesizer: async ({ detail, parsedFiles }) => {
          synthesizerCalls += 1
          await new Promise((r) => setTimeout(r, 25))
          return {
            host: detail.host,
            repository: detail.repository,
            number: detail.number,
            url: detail.url,
            headSha: detail.headSha,
            summary: `Guide for #${detail.number}`,
            generatedAt: new Date().toISOString(),
            sections: [
              {
                title: 'Security',
                intent: 'Verify security diff',
                riskLevel: 'high',
                files: parsedFiles.map((f) => ({
                  path: f.path,
                  additions: f.additions,
                  deletions: f.deletions,
                  anchorLine: f.anchorLine,
                  notes: 'Reviewed'
                }))
              }
            ],
            riskHighlights: ['High-risk auth surface'],
            totalFiles: parsedFiles.length,
            totalAdditions: 1,
            totalDeletions: 0
          }
        }
      })

      // Read-only returns null and never triggers a run
      const emptyRead = guideService.readPullRequestGuide({
        locator: { url: 'https://github.com/acme/tuff/pull/7' }
      })
      expect(emptyRead.guide).toBeNull()
      expect(emptyRead.runState).toBe('none')
      expect(synthesizerCalls).toBe(0)

      // Disabled fails closed
      await expect(
        guideService.writePullRequestGuides({
          pullRequests: [{ url: 'https://github.com/acme/tuff/pull/7' }]
        })
      ).rejects.toMatchObject({ code: DevOpsErrorCode.PrGuideDisabled })

      enabled = true
      // Batch > 20 fails closed
      const tooMany = Array.from({ length: 21 }, (_, i) => ({
        url: `https://github.com/acme/tuff/pull/${i + 1}`
      }))
      await expect(
        guideService.writePullRequestGuides({ pullRequests: tooMany })
      ).rejects.toMatchObject({
        code: DevOpsErrorCode.PrGuideLimitExceeded
      })

      // Concurrent same-head calls join into 1 single-flight execution
      const [runA, runB] = await Promise.all([
        guideService.writePullRequestGuides({
          pullRequests: [{ url: 'https://github.com/acme/tuff/pull/7' }]
        }),
        guideService.writePullRequestGuides({
          pullRequests: [{ url: 'https://github.com/acme/tuff/pull/7' }]
        })
      ])
      expect(runA.runs[0]!.joined || runB.runs[0]!.joined).toBe(true)
      await guideService.waitForAllRuns()
      expect(synthesizerCalls).toBe(1)

      const loaded = guideService.readPullRequestGuide({
        locator: { url: 'https://github.com/acme/tuff/pull/7' }
      })
      expect(loaded.runState).toBe('ready')
      expect(loaded.guide?.sections[0]?.files[0]?.anchorLine).toBe(10)

      // Zero temp directories left behind
      const leftover = await fs.readdir(tempBase)
      expect(leftover).toEqual([])
    } finally {
      await gh.close()
    }
  })

  it('L102: runs Issue Tracker CRUD, cursor pagination, valid state guard, and thread linking', async () => {
    const gh = await startMockGitHubServer()
    try {
      const client = new GitHubIssueTrackerClient({
        apiBaseUrl: gh.baseUrl,
        resolveToken: async () => 'ghp_testTokenForIssuesLoop0000004'
      })
      const service = new IssueTrackerService({
        client,
        resolveProjectRepository: () => 'acme/tuff'
      })

      // Limit enforcement
      await expect(
        service.createIssue({
          title: 'Too many labels',
          labels: Array.from({ length: 51 }, (_, i) => `l-${i}`)
        })
      ).rejects.toMatchObject({ code: DevOpsErrorCode.IssueLimitExceeded })

      const i1 = await service.createIssue({
        title: 'Bug: vault crash',
        body: 'Details',
        labels: ['bug'],
        threadId: 'thread-issue'
      })
      await service.createIssue({ title: 'Feat: PR watch', body: 'Details' })

      const page1 = await service.listIssues({ limit: 1 })
      expect(page1.items).toHaveLength(1)
      expect(Object.keys(page1.nextCursors)).toHaveLength(1)

      const page2 = await service.listIssues({ limit: 1, cursors: page1.nextCursors })
      expect(page2.items).toHaveLength(1)

      // Invalid state rejected; valid state accepted
      await expect(
        service.setIssueState({ url: i1.url, state: 'invalid_xyz' })
      ).rejects.toMatchObject({
        code: DevOpsErrorCode.IssueInvalidState
      })
      const transitioned = await service.setIssueState({ url: i1.url, state: 'closed' })
      expect(transitioned.state).toBe('closed')

      // Comment & thread link/unlink without altering remote issue
      const comment = await service.commentOnIssue({ url: i1.url, body: 'Fixed in PR #7' })
      expect(comment.commentId).toBeTruthy()
      expect(service.listThreadIssues('thread-issue')).toHaveLength(1)

      const unlinkRes = service.unlinkIssue({ threadId: 'thread-issue', url: i1.url })
      expect(unlinkRes.wasLinked).toBe(true)
      expect(service.listThreadIssues('thread-issue')).toHaveLength(0)
      const remoteAfterUnlink = await service.readIssue({ url: i1.url })
      expect(remoteAfterUnlink.state).toBe('closed')
      expect(remoteAfterUnlink.comments).toHaveLength(1)
    } finally {
      await gh.close()
    }
  })

  it('L103: enforces DevOps writing style preferences, subagent denial, pre-push CI policy guards, and MCP tool schema parity', async () => {
    const store = new DevOpsPreferencesStore()

    // Subagent cannot update environment preferences
    await expect(
      store.update(
        { backgroundActivity: { profile: 'battery-saver' } },
        { isHostOrFullAccess: true, isSubagent: true }
      )
    ).rejects.toMatchObject({ code: DevOpsErrorCode.PreferencesForbidden })

    // Host updates preferences & clears customInstructions with ''
    await store.update(
      {
        sourceControlWritingStyle: {
          mode: 'conventional_commits',
          followChangeRequestTemplates: true,
          customInstructions: 'Always add tests'
        },
        backgroundActivity: { profile: 'battery-saver' }
      },
      { isHostOrFullAccess: true }
    )
    expect(store.read().sourceControlWritingStyle.customInstructions).toBe('Always add tests')

    const cleared = await store.update(
      { sourceControlWritingStyle: { customInstructions: '' } },
      { isHostOrFullAccess: true }
    )
    expect(cleared.sourceControlWritingStyle.customInstructions).toBe('')

    // Temp git repo for real pre-push preflight check
    const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-devops-preflight-'))
    cleanupDirs.push(repoDir)
    await execFileAsync('git', ['init', '-b', 'master'], { cwd: repoDir })
    await execFileAsync('git', ['config', 'user.email', 'test@tuff.local'], { cwd: repoDir })
    await execFileAsync('git', ['config', 'user.name', 'Tuff Test'], { cwd: repoDir })
    await fs.mkdir(path.join(repoDir, '.github'), { recursive: true })
    await fs.writeFile(path.join(repoDir, '.github', 'pull_request_template.md'), '## Summary\n- ')
    await execFileAsync('git', ['add', '.'], { cwd: repoDir })
    await execFileAsync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir })

    const draft = await formatPullRequestDraft({
      cwd: repoDir,
      title: 'add preflight check',
      body: 'Implements preflight',
      preferences: store.read()
    })
    expect(draft.title).toBe('chore: add preflight check')
    expect(draft.appliedTemplate).toBe(true)

    // Fail on protected branch + accidental closing keyword + unpinned action + script injection
    const badReport = await runDevOpsPreflight({
      cwd: repoDir,
      branch: 'master',
      title: 'fix: closes #42',
      body: 'Work in progress',
      changedWorkflowFiles: [
        {
          path: '.github/workflows/bad.yml',
          content:
            'steps:\n  - uses: thirdparty/action@v1\n  - run: echo "${{ github.event.pull_request.title }}"\n'
        }
      ]
    })
    expect(badReport.ok).toBe(false)
    const guards = new Set(badReport.violations.map((v) => v.guard))
    expect(guards.has('branch-policy')).toBe(true)
    expect(guards.has('closing-keywords')).toBe(true)
    expect(guards.has('workflow-security')).toBe(true)

    // Clean task branch passes all 4 preflight guards
    const goodReport = await runDevOpsPreflight({
      cwd: repoDir,
      branch: 'task/feat/devops-preflight',
      title: 'feat(devops): add local preflight checks',
      body: 'Related to #42',
      changedWorkflowFiles: [
        {
          path: '.github/workflows/good.yml',
          content:
            'steps:\n  - uses: actions/checkout@v7\n  - uses: pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115\n  - run: echo "safe"\n'
        }
      ]
    })
    expect(goodReport.ok).toBe(true)
    expect(scanWorkflowYamlSecurity('x.yml', 'steps:\n  - uses: actions/checkout@v7\n')).toEqual([])

    // Verify all 29 MCP & Catalog tools enforce additionalProperties: false and full T3 mapping
    expect(DEVOPS_MCP_TOOLS).toHaveLength(29)
    expect(DEVOPS_CATALOG_TOOLS).toHaveLength(29)
    expect(Object.keys(T3_TO_TUFF_DEVOPS_TOOL_MAP)).toHaveLength(27)
    const toolNames = new Set(DEVOPS_MCP_TOOLS.map((t) => t.name))
    for (const mapped of Object.values(T3_TO_TUFF_DEVOPS_TOOL_MAP)) {
      expect(toolNames.has(mapped)).toBe(true)
    }
    for (const spec of DEVOPS_MCP_TOOLS) {
      expect(spec.inputSchema.additionalProperties).toBe(false)
    }

    // Dispatcher smoke for preferences read
    const dummyClient = new GitHubForgeHttpClient({
      apiBaseUrl: 'http://127.0.0.1:1',
      resolveToken: async () => null
    })
    const forge = new GitForgeService({ client: dummyClient })
    const dispatcher = createDevOpsToolDispatcher({
      forgeService: forge,
      watchCoordinator: new PrWatchCoordinator({ forgeService: forge, onWake: () => undefined }),
      guideService: new PrGuideService({ forgeService: forge }),
      issueService: new IssueTrackerService({
        client: new GitHubIssueTrackerClient({
          apiBaseUrl: 'http://127.0.0.1:1',
          resolveToken: async () => null
        })
      }),
      preferencesStore: store,
      getDefaultContext: () => ({
        threadId: 't1',
        cwd: repoDir,
        caller: { isHostOrFullAccess: true }
      })
    })
    expect(dispatcher.canHandle('tuff_pr_create')).toBe(true)
    const prefRes = await dispatcher.dispatch('tuff_devops_preferences_read', {})
    expect(prefRes.isError).toBe(false)
    expect(JSON.parse(prefRes.output).backgroundActivity.profile).toBe('battery-saver')
  })
})
