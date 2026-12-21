import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  hostRedactionPipeline,
  type HostRedactionPipeline
} from '../../secret-vault/host-redaction-pipeline'
import {
  DevOpsError,
  DevOpsErrorCode,
  type ParsedPullRequestRef,
  type PullRequestCheckSummary,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestIncludeSection,
  type PullRequestLocator,
  type PullRequestMergeMethod,
  type PullRequestReviewLineComment,
  type PullRequestReviewThread,
  type PullRequestReviewVerdict,
  type PullRequestState,
  type PullRequestSummary,
  type ThreadPullRequestLink
} from './types'

const execFileAsync = promisify(execFile)

const DEFAULT_GITHUB_HOST = 'github.com'
const DEFAULT_GITHUB_API_BASE = 'https://api.github.com'
const PR_URL_PATTERN =
  /^https?:\/\/([^/]+)\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const MAX_PR_LIST_LIMIT = 100
const MAX_LABELS_PER_MUTATION = 25
const MAX_REVIEWERS_PER_MUTATION = 25
const MAX_REVIEW_COMMENTS = 50

export function parsePullRequestUrl(rawUrl: string): ParsedPullRequestRef | null {
  const trimmed = rawUrl.trim()
  const match = PR_URL_PATTERN.exec(trimmed)
  if (!match) return null
  const host = match[1]!.toLowerCase()
  const repository = match[2]!
  const number = Number.parseInt(match[3]!, 10)
  if (!Number.isSafeInteger(number) || number < 1) return null
  return {
    host,
    repository,
    number,
    url: `https://${host}/${repository}/pull/${number}`
  }
}

export function resolvePullRequestRef(
  locator: PullRequestLocator,
  fallback?: { host?: string; repository?: string; number?: number }
): ParsedPullRequestRef {
  if (locator.url) {
    const parsed = parsePullRequestUrl(locator.url)
    if (!parsed) {
      throw new DevOpsError(
        DevOpsErrorCode.PrInvalidUrl,
        `Invalid pull request URL: ${locator.url}`
      )
    }
    return parsed
  }
  const host = (locator.host || fallback?.host || DEFAULT_GITHUB_HOST).trim().toLowerCase()
  const repository = (locator.repository || fallback?.repository || '').trim()
  const number = locator.number ?? fallback?.number
  if (!REPO_PATTERN.test(repository)) {
    throw new DevOpsError(
      DevOpsErrorCode.InvalidInput,
      'Valid repository ("owner/repo") or pull request url is required'
    )
  }
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
    throw new DevOpsError(
      DevOpsErrorCode.InvalidInput,
      'Valid positive pull request number or url is required'
    )
  }
  return {
    host,
    repository,
    number,
    url: `https://${host}/${repository}/pull/${number}`
  }
}

export interface GitForgeClient {
  createPullRequest(input: {
    host: string
    repository: string
    head: string
    base: string
    title: string
    body: string
    draft?: boolean
    private?: boolean
  }): Promise<{ pr: PullRequestSummary; created: boolean }>
  listPullRequests(input: {
    host: string
    repository: string
    state?: 'all' | PullRequestState
    involvement?: 'all' | 'reviewing' | 'authored'
    query?: string
    limit?: number
    cursor?: string
  }): Promise<{ items: PullRequestSummary[]; nextCursor: string | null }>
  readPullRequest(input: {
    ref: ParsedPullRequestRef
    include?: readonly PullRequestIncludeSection[]
    includeResolved?: boolean
    cursor?: string
  }): Promise<PullRequestDetail>
  updatePullRequest(input: {
    ref: ParsedPullRequestRef
    title?: string
    body?: string
    addLabels?: readonly string[]
    removeLabels?: readonly string[]
    requestReviewers?: readonly string[]
    state?: 'open' | 'closed'
    ready?: boolean
  }): Promise<PullRequestSummary>
  reviewPullRequest(input: {
    ref: ParsedPullRequestRef
    verdict: PullRequestReviewVerdict
    body?: string
    comments?: readonly PullRequestReviewLineComment[]
    expectedHeadSha?: string
  }): Promise<{ reviewId: string; verdict: PullRequestReviewVerdict; headSha: string }>
  respondToPullRequest(input: {
    ref: ParsedPullRequestRef
    reviewThreadId?: string
    body?: string
    resolved?: boolean
  }): Promise<{ commentId?: string; reviewThreadId?: string; resolved?: boolean }>
  mergePullRequest(input: {
    ref: ParsedPullRequestRef
    expectedHeadSha: string
    method?: PullRequestMergeMethod
    auto?: boolean
  }): Promise<{ merged: boolean; autoMergeEnabled?: boolean; sha: string }>
  fetchCheckRunLogs(input: {
    ref: ParsedPullRequestRef
    check?: string
  }): Promise<{ checkName: string; rawLog: string; runId?: number; jobId?: number }>
  rerunCheckRuns(input: {
    ref: ParsedPullRequestRef
    check?: string
  }): Promise<{ rerunCount: number; checks: string[] }>
}

export interface GitHubForgeHttpClientOptions {
  readonly apiBaseUrl?: string
  readonly resolveToken: () => Promise<string | null>
  readonly fetchImpl?: typeof fetch
  readonly redactor?: HostRedactionPipeline
}

/**
 * Production GitHub REST/GraphQL client backed by host-owned credentials (never exposed
 * to models or renderer) and bounded redacted output.
 */
export class GitHubForgeHttpClient implements GitForgeClient {
  private readonly apiBaseUrl: string
  private readonly resolveToken: () => Promise<string | null>
  private readonly fetchImpl: typeof fetch
  private readonly redactor: HostRedactionPipeline

  constructor(options: GitHubForgeHttpClientOptions) {
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_GITHUB_API_BASE).replace(/\/+$/, '')
    this.resolveToken = options.resolveToken
    this.fetchImpl = options.fetchImpl ?? fetch
    this.redactor = options.redactor ?? hostRedactionPipeline
  }

  private async requestJson<T>(
    method: string,
    endpointPath: string,
    options?: {
      body?: unknown
      accept?: string
      headers?: Record<string, string>
    }
  ): Promise<{ status: number; data: T; headers: Headers }> {
    const token = await this.resolveToken()
    if (!token) {
      throw new DevOpsError(
        DevOpsErrorCode.AuthUnavailable,
        'GitHub authentication token is not available in host Secret Vault or gh auth'
      )
    }
    const url = `${this.apiBaseUrl}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`
    const headers: Record<string, string> = {
      accept: options?.accept ?? 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'tuff-devops-forge/1.0',
      ...(options?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...options?.headers
    }

    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: options?.body !== undefined ? JSON.stringify(options.body) : undefined
      })
    } catch (error) {
      throw new DevOpsError(
        DevOpsErrorCode.NetworkError,
        `GitHub API request failed: ${error instanceof Error ? error.message : 'network error'}`
      )
    }

    if (response.status === 404) {
      throw new DevOpsError(
        DevOpsErrorCode.PrNotFound,
        `GitHub resource not found: ${endpointPath}`
      )
    }
    if (response.status === 401 || response.status === 403) {
      throw new DevOpsError(
        DevOpsErrorCode.AuthUnavailable,
        `GitHub API authorization failed with HTTP ${response.status}`
      )
    }
    if (response.status === 409) {
      throw new DevOpsError(
        DevOpsErrorCode.PrHeadMoved,
        'Pull request head SHA moved or merge conflict detected (HTTP 409)'
      )
    }
    if (!response.ok) {
      const rawErr = await response.text().catch(() => '')
      const scrubbed = this.redactor.redactText(rawErr, { channel: 'ci-logs', maxBytes: 512 }).text
      throw new DevOpsError(
        DevOpsErrorCode.NetworkError,
        `GitHub API HTTP ${response.status}: ${scrubbed}`
      )
    }

    if (options?.accept === 'application/vnd.github.v3.diff' || options?.accept === 'text/plain') {
      const text = await response.text()
      return { status: response.status, data: text as unknown as T, headers: response.headers }
    }
    if (response.status === 204) {
      return { status: response.status, data: {} as T, headers: response.headers }
    }
    const json = (await response.json()) as T
    return { status: response.status, data: json, headers: response.headers }
  }

  private mapPullRequest(
    host: string,
    repository: string,
    raw: Record<string, unknown>,
    checks?: readonly PullRequestCheckSummary[]
  ): PullRequestSummary {
    const number = Number(raw.number ?? 0)
    const mergedAt = raw.merged_at
    const rawState = String(raw.state ?? 'open').toLowerCase()
    const state: PullRequestState =
      mergedAt || rawState === 'merged' ? 'merged' : rawState === 'closed' ? 'closed' : 'open'
    const head = (raw.head ?? {}) as Record<string, unknown>
    const base = (raw.base ?? {}) as Record<string, unknown>
    const user = (raw.user ?? {}) as Record<string, unknown>
    const labels = Array.isArray(raw.labels)
      ? raw.labels
          .map((item) =>
            typeof item === 'string'
              ? item
              : typeof (item as Record<string, unknown>)?.name === 'string'
                ? String((item as Record<string, unknown>).name)
                : ''
          )
          .filter(Boolean)
      : []

    const checkList = checks ?? []
    const passed = checkList.filter(
      (c) => c.conclusion === 'success' || c.conclusion === 'neutral' || c.conclusion === 'skipped'
    ).length
    const failed = checkList.filter(
      (c) =>
        c.conclusion === 'failure' ||
        c.conclusion === 'timed_out' ||
        c.conclusion === 'action_required'
    ).length
    const pending = checkList.filter((c) => c.status !== 'completed').length

    return {
      host,
      repository,
      number,
      url:
        typeof raw.html_url === 'string'
          ? raw.html_url
          : `https://${host}/${repository}/pull/${number}`,
      title: String(raw.title ?? ''),
      state,
      draft: Boolean(raw.draft),
      headRef: String(head.ref ?? ''),
      baseRef: String(base.ref ?? ''),
      headSha: String(head.sha ?? ''),
      author: String(user.login ?? ''),
      mergeable: typeof raw.mergeable === 'boolean' ? raw.mergeable : null,
      mergeStateStatus: typeof raw.mergeable_state === 'string' ? raw.mergeable_state : undefined,
      updatedAt: String(raw.updated_at ?? new Date().toISOString()),
      labels,
      checkCounts: {
        total: checkList.length,
        passed,
        failed,
        pending
      }
    }
  }

  private async fetchChecksForSha(
    repository: string,
    headSha: string
  ): Promise<PullRequestCheckSummary[]> {
    if (!headSha) return []
    const { data } = await this.requestJson<{
      check_runs?: Array<Record<string, unknown>>
    }>('GET', `/repos/${repository}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`)
    const runs = Array.isArray(data.check_runs) ? data.check_runs : []
    return runs.map((run) => ({
      name: String(run.name ?? 'unknown'),
      status: run.status === 'queued' || run.status === 'in_progress' ? run.status : 'completed',
      conclusion:
        typeof run.conclusion === 'string'
          ? (run.conclusion as PullRequestCheckSummary['conclusion'])
          : null,
      required: Boolean(run.required ?? true),
      runId:
        typeof run.check_suite === 'object' &&
        run.check_suite !== null &&
        typeof (run.check_suite as Record<string, unknown>).id === 'number'
          ? Number((run.check_suite as Record<string, unknown>).id)
          : undefined,
      jobId: typeof run.id === 'number' ? run.id : undefined,
      htmlUrl: typeof run.html_url === 'string' ? run.html_url : undefined
    }))
  }

  async createPullRequest(input: {
    host: string
    repository: string
    head: string
    base: string
    title: string
    body: string
    draft?: boolean
    private?: boolean
  }): Promise<{ pr: PullRequestSummary; created: boolean }> {
    if (input.private) {
      throw new DevOpsError(
        DevOpsErrorCode.PrPrivateUnsupported,
        `Host ${input.host} does not support private pull requests`
      )
    }
    const owner = input.repository.split('/')[0] ?? ''
    const existing = await this.requestJson<Array<Record<string, unknown>>>(
      'GET',
      `/repos/${input.repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${input.head}`)}`
    )
    if (Array.isArray(existing.data) && existing.data.length > 0) {
      return {
        pr: this.mapPullRequest(input.host, input.repository, existing.data[0]!),
        created: false
      }
    }
    const created = await this.requestJson<Record<string, unknown>>(
      'POST',
      `/repos/${input.repository}/pulls`,
      {
        body: {
          title: input.title,
          body: input.body,
          head: input.head,
          base: input.base,
          draft: Boolean(input.draft)
        }
      }
    )
    return {
      pr: this.mapPullRequest(input.host, input.repository, created.data),
      created: true
    }
  }

  async listPullRequests(input: {
    host: string
    repository: string
    state?: 'all' | PullRequestState
    involvement?: 'all' | 'reviewing' | 'authored'
    query?: string
    limit?: number
    cursor?: string
  }): Promise<{ items: PullRequestSummary[]; nextCursor: string | null }> {
    const limit = Math.min(MAX_PR_LIST_LIMIT, Math.max(1, input.limit ?? 30))
    const page = input.cursor ? Math.max(1, Number.parseInt(input.cursor, 10) || 1) : 1
    const apiState = input.state === 'merged' ? 'closed' : (input.state ?? 'open')
    const { data } = await this.requestJson<Array<Record<string, unknown>>>(
      'GET',
      `/repos/${input.repository}/pulls?state=${apiState}&sort=updated&direction=desc&per_page=${limit}&page=${page}`
    )
    let items = (Array.isArray(data) ? data : []).map((row) =>
      this.mapPullRequest(input.host, input.repository, row)
    )
    if (input.state === 'merged') {
      items = items.filter((item) => item.state === 'merged')
    } else if (input.state === 'closed') {
      items = items.filter((item) => item.state === 'closed')
    }
    if (input.query?.trim()) {
      const needle = input.query.trim().toLowerCase()
      items = items.filter(
        (item) =>
          item.title.toLowerCase().includes(needle) ||
          item.headRef.toLowerCase().includes(needle) ||
          String(item.number) === needle
      )
    }
    const nextCursor = Array.isArray(data) && data.length >= limit ? String(page + 1) : null
    return { items, nextCursor }
  }

  async readPullRequest(input: {
    ref: ParsedPullRequestRef
    include?: readonly PullRequestIncludeSection[]
    includeResolved?: boolean
    cursor?: string
  }): Promise<PullRequestDetail> {
    const { data: raw } = await this.requestJson<Record<string, unknown>>(
      'GET',
      `/repos/${input.ref.repository}/pulls/${input.ref.number}`
    )
    const headSha = String(((raw.head ?? {}) as Record<string, unknown>).sha ?? '')
    const checks = await this.fetchChecksForSha(input.ref.repository, headSha)
    const baseSummary = this.mapPullRequest(input.ref.host, input.ref.repository, raw, checks)
    const includeSet = new Set(input.include ?? [])

    let threads: PullRequestReviewThread[] | undefined
    if (includeSet.has('threads')) {
      const { data: rawReviewComments } = await this.requestJson<Array<Record<string, unknown>>>(
        'GET',
        `/repos/${input.ref.repository}/pulls/${input.ref.number}/comments?per_page=100`
      )
      const grouped = new Map<string, PullRequestReviewThread>()
      for (const c of Array.isArray(rawReviewComments) ? rawReviewComments : []) {
        const rootId = String(c.in_reply_to_id ?? c.id ?? '')
        const isResolved = Boolean(c.resolved)
        if (!input.includeResolved && isResolved) continue
        const existing = grouped.get(rootId)
        const commentEntry = {
          id: String(c.id ?? ''),
          author: String(((c.user ?? {}) as Record<string, unknown>).login ?? ''),
          body: String(c.body ?? ''),
          createdAt: String(c.created_at ?? '')
        }
        if (existing) {
          grouped.set(rootId, {
            ...existing,
            comments: [...existing.comments, commentEntry]
          })
        } else {
          grouped.set(rootId, {
            id: rootId,
            path: String(c.path ?? ''),
            line: typeof c.line === 'number' ? c.line : null,
            isResolved,
            comments: [commentEntry]
          })
        }
      }
      threads = Array.from(grouped.values())
    }

    let comments: PullRequestComment[] | undefined
    if (includeSet.has('comments')) {
      const { data: rawComments } = await this.requestJson<Array<Record<string, unknown>>>(
        'GET',
        `/repos/${input.ref.repository}/issues/${input.ref.number}/comments?per_page=100`
      )
      comments = (Array.isArray(rawComments) ? rawComments : []).map((c) => ({
        id: String(c.id ?? ''),
        author: String(((c.user ?? {}) as Record<string, unknown>).login ?? ''),
        body: String(c.body ?? ''),
        createdAt: String(c.created_at ?? '')
      }))
    }

    let diff: string | undefined
    let diffTruncated: boolean | undefined
    if (includeSet.has('diff')) {
      const { data: rawDiff } = await this.requestJson<string>(
        'GET',
        `/repos/${input.ref.repository}/pulls/${input.ref.number}`,
        { accept: 'application/vnd.github.v3.diff' }
      )
      const redacted = this.redactor.redactText(rawDiff, {
        channel: 'artifacts',
        maxBytes: 48 * 1024
      })
      diff = redacted.text
      diffTruncated = redacted.truncated
    }

    return {
      ...baseSummary,
      ...(includeSet.has('body') ? { body: String(raw.body ?? '') } : {}),
      ...(includeSet.has('checks') ? { checks } : {}),
      ...(threads !== undefined ? { threads } : {}),
      ...(comments !== undefined ? { comments } : {}),
      ...(diff !== undefined ? { diff, diffTruncated } : {})
    }
  }

  async updatePullRequest(input: {
    ref: ParsedPullRequestRef
    title?: string
    body?: string
    addLabels?: readonly string[]
    removeLabels?: readonly string[]
    requestReviewers?: readonly string[]
    state?: 'open' | 'closed'
    ready?: boolean
  }): Promise<PullRequestSummary> {
    if (input.addLabels && input.addLabels.length > MAX_LABELS_PER_MUTATION) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        `addLabels exceeds limit of ${MAX_LABELS_PER_MUTATION}`
      )
    }
    if (input.removeLabels && input.removeLabels.length > MAX_LABELS_PER_MUTATION) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        `removeLabels exceeds limit of ${MAX_LABELS_PER_MUTATION}`
      )
    }
    if (input.requestReviewers && input.requestReviewers.length > MAX_REVIEWERS_PER_MUTATION) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        `requestReviewers exceeds limit of ${MAX_REVIEWERS_PER_MUTATION}`
      )
    }

    const patchBody: Record<string, unknown> = {}
    if (input.title !== undefined) patchBody.title = input.title
    if (input.body !== undefined) patchBody.body = input.body
    if (input.state !== undefined) patchBody.state = input.state
    if (input.ready !== undefined) patchBody.draft = !input.ready

    let latestRaw: Record<string, unknown> | null = null
    if (Object.keys(patchBody).length > 0) {
      const patched = await this.requestJson<Record<string, unknown>>(
        'PATCH',
        `/repos/${input.ref.repository}/pulls/${input.ref.number}`,
        { body: patchBody }
      )
      latestRaw = patched.data
    }

    if (input.addLabels && input.addLabels.length > 0) {
      await this.requestJson(
        'POST',
        `/repos/${input.ref.repository}/issues/${input.ref.number}/labels`,
        { body: { labels: input.addLabels } }
      )
    }

    if (input.removeLabels && input.removeLabels.length > 0) {
      for (const label of input.removeLabels) {
        await this.requestJson(
          'DELETE',
          `/repos/${input.ref.repository}/issues/${input.ref.number}/labels/${encodeURIComponent(label)}`
        )
      }
    }

    if (input.requestReviewers && input.requestReviewers.length > 0) {
      const reviewers: string[] = []
      const teamReviewers: string[] = []
      for (const entry of input.requestReviewers) {
        if (entry.includes('/')) {
          teamReviewers.push(entry.split('/')[1] ?? entry)
        } else {
          reviewers.push(entry)
        }
      }
      await this.requestJson(
        'POST',
        `/repos/${input.ref.repository}/pulls/${input.ref.number}/requested_reviewers`,
        { body: { reviewers, team_reviewers: teamReviewers } }
      )
    }

    if (!latestRaw) {
      const fetched = await this.requestJson<Record<string, unknown>>(
        'GET',
        `/repos/${input.ref.repository}/pulls/${input.ref.number}`
      )
      latestRaw = fetched.data
    }
    return this.mapPullRequest(input.ref.host, input.ref.repository, latestRaw)
  }

  async reviewPullRequest(input: {
    ref: ParsedPullRequestRef
    verdict: PullRequestReviewVerdict
    body?: string
    comments?: readonly PullRequestReviewLineComment[]
    expectedHeadSha?: string
  }): Promise<{ reviewId: string; verdict: PullRequestReviewVerdict; headSha: string }> {
    if (input.comments && input.comments.length > MAX_REVIEW_COMMENTS) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        `Review comments exceed maximum of ${MAX_REVIEW_COMMENTS}`
      )
    }
    const current = await this.readPullRequest({ ref: input.ref })
    if (input.verdict === 'approve' && !input.expectedHeadSha) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        'Approving a pull request requires expectedHeadSha from pull_request_read'
      )
    }
    if (input.expectedHeadSha && current.headSha !== input.expectedHeadSha) {
      throw new DevOpsError(
        DevOpsErrorCode.PrHeadMoved,
        `Pull request head moved: expected ${input.expectedHeadSha}, actual ${current.headSha}`,
        { expectedHeadSha: input.expectedHeadSha, actualHeadSha: current.headSha }
      )
    }

    const event =
      input.verdict === 'approve'
        ? 'APPROVE'
        : input.verdict === 'request-changes'
          ? 'REQUEST_CHANGES'
          : 'COMMENT'

    const { data } = await this.requestJson<Record<string, unknown>>(
      'POST',
      `/repos/${input.ref.repository}/pulls/${input.ref.number}/reviews`,
      {
        body: {
          commit_id: current.headSha,
          event,
          body: input.body ?? '',
          ...(input.comments?.length
            ? {
                comments: input.comments.map((c) => ({
                  path: c.path,
                  line: c.line,
                  ...(c.startLine !== undefined ? { start_line: c.startLine } : {}),
                  side: c.side === 'old' ? 'LEFT' : 'RIGHT',
                  body: c.body
                }))
              }
            : {})
        }
      }
    )

    return {
      reviewId: String(data.id ?? ''),
      verdict: input.verdict,
      headSha: current.headSha
    }
  }

  async respondToPullRequest(input: {
    ref: ParsedPullRequestRef
    reviewThreadId?: string
    body?: string
    resolved?: boolean
  }): Promise<{ commentId?: string; reviewThreadId?: string; resolved?: boolean }> {
    if (!input.reviewThreadId) {
      if (!input.body?.trim()) {
        throw new DevOpsError(
          DevOpsErrorCode.InvalidInput,
          'body is required when posting a top-level pull request comment'
        )
      }
      const { data } = await this.requestJson<Record<string, unknown>>(
        'POST',
        `/repos/${input.ref.repository}/issues/${input.ref.number}/comments`,
        { body: { body: input.body } }
      )
      return { commentId: String(data.id ?? '') }
    }

    let commentId: string | undefined
    if (input.body?.trim()) {
      const { data } = await this.requestJson<Record<string, unknown>>(
        'POST',
        `/repos/${input.ref.repository}/pulls/${input.ref.number}/comments/${encodeURIComponent(input.reviewThreadId)}/replies`,
        { body: { body: input.body } }
      )
      commentId = String(data.id ?? '')
    }

    if (typeof input.resolved === 'boolean') {
      await this.requestJson(
        'POST',
        `/repos/${input.ref.repository}/pulls/${input.ref.number}/threads/${encodeURIComponent(input.reviewThreadId)}/resolution`,
        { body: { resolved: input.resolved } }
      )
    }

    return {
      ...(commentId ? { commentId } : {}),
      reviewThreadId: input.reviewThreadId,
      ...(typeof input.resolved === 'boolean' ? { resolved: input.resolved } : {})
    }
  }

  async mergePullRequest(input: {
    ref: ParsedPullRequestRef
    expectedHeadSha: string
    method?: PullRequestMergeMethod
    auto?: boolean
  }): Promise<{ merged: boolean; autoMergeEnabled?: boolean; sha: string }> {
    if (!input.expectedHeadSha?.trim()) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        'expectedHeadSha is required to merge a pull request'
      )
    }
    const current = await this.readPullRequest({ ref: input.ref })
    if (current.headSha !== input.expectedHeadSha) {
      throw new DevOpsError(
        DevOpsErrorCode.PrHeadMoved,
        `Pull request head moved: expected ${input.expectedHeadSha}, actual ${current.headSha}`,
        { expectedHeadSha: input.expectedHeadSha, actualHeadSha: current.headSha }
      )
    }

    const mergeMethod = input.method === 'fast-forward' ? 'rebase' : (input.method ?? 'squash')
    if (input.auto) {
      await this.requestJson(
        'PUT',
        `/repos/${input.ref.repository}/pulls/${input.ref.number}/auto-merge`,
        {
          body: {
            sha: input.expectedHeadSha,
            merge_method: mergeMethod
          }
        }
      )
      return { merged: false, autoMergeEnabled: true, sha: input.expectedHeadSha }
    }

    const { data } = await this.requestJson<Record<string, unknown>>(
      'PUT',
      `/repos/${input.ref.repository}/pulls/${input.ref.number}/merge`,
      {
        body: {
          sha: input.expectedHeadSha,
          merge_method: mergeMethod
        }
      }
    )
    return {
      merged: Boolean(data.merged ?? true),
      sha: String(data.sha ?? input.expectedHeadSha)
    }
  }

  async fetchCheckRunLogs(input: {
    ref: ParsedPullRequestRef
    check?: string
  }): Promise<{ checkName: string; rawLog: string; runId?: number; jobId?: number }> {
    const detail = await this.readPullRequest({ ref: input.ref, include: ['checks'] })
    const checks = detail.checks ?? []
    const target = input.check
      ? checks.find((c) => c.name.toLowerCase() === input.check!.toLowerCase())
      : checks.find(
          (c) =>
            c.conclusion === 'failure' ||
            c.conclusion === 'timed_out' ||
            c.conclusion === 'action_required'
        )
    if (!target || !target.jobId) {
      throw new DevOpsError(
        DevOpsErrorCode.CiLogUnavailable,
        input.check
          ? `No check run found matching "${input.check}"`
          : 'No failing check runs found for this pull request'
      )
    }
    const { data: rawLog } = await this.requestJson<string>(
      'GET',
      `/repos/${input.ref.repository}/actions/jobs/${target.jobId}/logs`,
      { accept: 'text/plain' }
    )
    return {
      checkName: target.name,
      rawLog,
      runId: target.runId,
      jobId: target.jobId
    }
  }

  async rerunCheckRuns(input: {
    ref: ParsedPullRequestRef
    check?: string
  }): Promise<{ rerunCount: number; checks: string[] }> {
    const detail = await this.readPullRequest({ ref: input.ref, include: ['checks'] })
    const checks = detail.checks ?? []
    const targets = input.check
      ? checks.filter((c) => c.name.toLowerCase() === input.check!.toLowerCase())
      : checks.filter(
          (c) =>
            c.conclusion === 'failure' ||
            c.conclusion === 'timed_out' ||
            c.conclusion === 'action_required'
        )
    if (targets.length === 0) {
      return { rerunCount: 0, checks: [] }
    }
    const rerunNames: string[] = []
    for (const target of targets) {
      if (!target.jobId && !target.runId) continue
      const endpoint = target.jobId
        ? `/repos/${input.ref.repository}/actions/jobs/${target.jobId}/rerun`
        : `/repos/${input.ref.repository}/actions/runs/${target.runId}/rerun-failed-jobs`
      await this.requestJson('POST', endpoint)
      rerunNames.push(target.name)
    }
    return { rerunCount: rerunNames.length, checks: rerunNames }
  }
}

/**
 * Local-only durable thread↔PR link store (never cloud-synced).
 * Preserves bottom-to-top stack ordering and last-known PR state.
 */
export class ThreadPrLinkStore {
  private readonly linksByThread = new Map<string, Map<string, ThreadPullRequestLink>>()
  private readonly now: () => number

  constructor(options?: { now?: () => number }) {
    this.now = options?.now ?? (() => Date.now())
  }

  private linkKey(ref: Pick<ParsedPullRequestRef, 'host' | 'repository' | 'number'>): string {
    return `${ref.host.toLowerCase()}/${ref.repository.toLowerCase()}#${ref.number}`
  }

  link(
    threadId: string,
    ref: ParsedPullRequestRef,
    meta?: {
      lastKnownState?: PullRequestState | null
      lastHeadSha?: string | null
      stackOrder?: number
    }
  ): ThreadPullRequestLink {
    let threadMap = this.linksByThread.get(threadId)
    if (!threadMap) {
      threadMap = new Map()
      this.linksByThread.set(threadId, threadMap)
    }
    const key = this.linkKey(ref)
    const existing = threadMap.get(key)
    const timestamp = this.now()
    const nextOrder =
      meta?.stackOrder ??
      existing?.stackOrder ??
      (threadMap.size === 0
        ? 0
        : Math.max(...Array.from(threadMap.values()).map((v) => v.stackOrder)) + 1)

    const record: ThreadPullRequestLink = {
      threadId,
      host: ref.host,
      repository: ref.repository,
      number: ref.number,
      url: ref.url,
      stackOrder: nextOrder,
      lastKnownState:
        meta?.lastKnownState !== undefined
          ? meta.lastKnownState
          : (existing?.lastKnownState ?? null),
      lastHeadSha:
        meta?.lastHeadSha !== undefined ? meta.lastHeadSha : (existing?.lastHeadSha ?? null),
      linkedAt: existing?.linkedAt ?? timestamp,
      updatedAt: timestamp
    }
    threadMap.set(key, record)
    return record
  }

  linkMany(
    threadId: string,
    urls: readonly string[]
  ): { linked: ThreadPullRequestLink[]; invalidUrls: string[] } {
    const linked: ThreadPullRequestLink[] = []
    const invalidUrls: string[] = []
    for (const rawUrl of urls) {
      const parsed = parsePullRequestUrl(rawUrl)
      if (!parsed) {
        invalidUrls.push(rawUrl)
        continue
      }
      linked.push(this.link(threadId, parsed))
    }
    return { linked, invalidUrls }
  }

  unlink(threadId: string, ref: ParsedPullRequestRef): { wasLinked: boolean } {
    const threadMap = this.linksByThread.get(threadId)
    if (!threadMap) return { wasLinked: false }
    const removed = threadMap.delete(this.linkKey(ref))
    if (threadMap.size === 0) {
      this.linksByThread.delete(threadId)
    }
    return { wasLinked: removed }
  }

  /**
   * Unlinks PRs whose `lastKnownState` is in `states`.
   * PRs with `lastKnownState === null` (no known state) strictly remain linked (T3 parity).
   */
  unlinkByStates(
    threadId: string,
    states: readonly PullRequestState[]
  ): { unlinkedUrls: string[]; remainingCount: number } {
    const threadMap = this.linksByThread.get(threadId)
    if (!threadMap) return { unlinkedUrls: [], remainingCount: 0 }
    const stateSet = new Set(states)
    const unlinkedUrls: string[] = []
    for (const [key, item] of threadMap.entries()) {
      if (item.lastKnownState !== null && stateSet.has(item.lastKnownState)) {
        unlinkedUrls.push(item.url)
        threadMap.delete(key)
      }
    }
    if (threadMap.size === 0) {
      this.linksByThread.delete(threadId)
    }
    return { unlinkedUrls, remainingCount: threadMap.size }
  }

  list(
    threadId: string,
    options?: { states?: readonly PullRequestState[]; cursor?: string; limit?: number }
  ): { items: ThreadPullRequestLink[]; nextCursor: string | null } {
    const threadMap = this.linksByThread.get(threadId)
    if (!threadMap) return { items: [], nextCursor: null }
    let all = Array.from(threadMap.values()).sort((a, b) => a.stackOrder - b.stackOrder)
    if (options?.states && options.states.length > 0) {
      const filterSet = new Set(options.states)
      all = all.filter((item) => item.lastKnownState !== null && filterSet.has(item.lastKnownState))
    }
    const offset = options?.cursor ? Math.max(0, Number.parseInt(options.cursor, 10) || 0) : 0
    const limit = Math.min(100, Math.max(1, options?.limit ?? 50))
    const slice = all.slice(offset, offset + limit)
    const nextCursor = offset + slice.length < all.length ? String(offset + slice.length) : null
    return { items: slice, nextCursor }
  }

  updateKnownState(
    threadId: string,
    ref: ParsedPullRequestRef,
    state: PullRequestState,
    headSha?: string
  ): void {
    const threadMap = this.linksByThread.get(threadId)
    if (!threadMap) return
    const key = this.linkKey(ref)
    const existing = threadMap.get(key)
    if (!existing) return
    threadMap.set(key, {
      ...existing,
      lastKnownState: state,
      lastHeadSha: headSha ?? existing.lastHeadSha,
      updatedAt: this.now()
    })
  }

  deleteThread(threadId: string): void {
    this.linksByThread.delete(threadId)
  }
}

export interface GitWorkspaceHelper {
  getCurrentBranch(cwd: string): Promise<string>
  getDefaultBaseBranch(cwd: string): Promise<string>
  getOriginRepository(cwd: string): Promise<{ host: string; repository: string }>
  pushBranch(cwd: string, branch: string): Promise<void>
}

export function parseGitRemoteUrl(remoteUrl: string): { host: string; repository: string } | null {
  const trimmed = remoteUrl.trim().replace(/\.git$/i, '')
  const sshMatch = /^git@([^:]+):([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(trimmed)
  if (sshMatch) {
    return { host: sshMatch[1]!.toLowerCase(), repository: sshMatch[2]! }
  }
  const httpsMatch = /^https?:\/\/(?:[^@]+@)?([^/]+)\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(
    trimmed
  )
  if (httpsMatch) {
    return { host: httpsMatch[1]!.toLowerCase(), repository: httpsMatch[2]! }
  }
  return null
}

export function createNodeGitWorkspaceHelper(): GitWorkspaceHelper {
  const runGit = async (cwd: string, args: string[]): Promise<string> => {
    try {
      const { stdout } = await execFileAsync('git', args, {
        cwd,
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024
      })
      return stdout.trim()
    } catch (error) {
      throw new DevOpsError(
        DevOpsErrorCode.GitCommandFailed,
        `git ${args[0] ?? ''} failed: ${error instanceof Error ? error.message : 'unknown error'}`
      )
    }
  }

  return {
    async getCurrentBranch(cwd: string): Promise<string> {
      const branch = await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
      if (!branch || branch === 'HEAD') {
        throw new DevOpsError(
          DevOpsErrorCode.GitCommandFailed,
          'Cannot create PR from detached HEAD'
        )
      }
      return branch
    },
    async getDefaultBaseBranch(cwd: string): Promise<string> {
      try {
        const ref = await runGit(cwd, ['symbolic-ref', 'refs/remotes/origin/HEAD'])
        const parts = ref.split('/')
        return parts[parts.length - 1] || 'main'
      } catch {
        return 'master'
      }
    },
    async getOriginRepository(cwd: string): Promise<{ host: string; repository: string }> {
      const remoteUrl = await runGit(cwd, ['remote', 'get-url', 'origin'])
      const parsed = parseGitRemoteUrl(remoteUrl)
      if (!parsed) {
        throw new DevOpsError(
          DevOpsErrorCode.GitCommandFailed,
          `Could not parse origin remote URL: ${remoteUrl}`
        )
      }
      return parsed
    },
    async pushBranch(cwd: string, branch: string): Promise<void> {
      await runGit(cwd, ['push', '-u', 'origin', branch])
    }
  }
}

export interface GitForgeServiceOptions {
  readonly client: GitForgeClient
  readonly linkStore?: ThreadPrLinkStore
  readonly gitHelper?: GitWorkspaceHelper
  readonly confirmDangerousAction?: (action: {
    kind: 'merge' | 'close'
    ref: ParsedPullRequestRef
    expectedHeadSha?: string
    stackCount?: number
  }) => Promise<boolean>
  readonly onThreadBadgeUpdate?: (threadId: string, links: readonly ThreadPullRequestLink[]) => void
}

/**
 * Host-owned Git Forge Service (`L099`): orchestrates PR create/list/read/update/review/respond/merge
 * with strict `expectedHeadSha` CAS guards, stack-order merging, thread link persistence, and
 * optional human confirmation gating.
 */
export class GitForgeService {
  readonly client: GitForgeClient
  readonly linkStore: ThreadPrLinkStore
  private readonly gitHelper: GitWorkspaceHelper
  private readonly confirmDangerousAction?: GitForgeServiceOptions['confirmDangerousAction']
  private readonly onThreadBadgeUpdate?: GitForgeServiceOptions['onThreadBadgeUpdate']

  constructor(options: GitForgeServiceOptions) {
    this.client = options.client
    this.linkStore = options.linkStore ?? new ThreadPrLinkStore()
    this.gitHelper = options.gitHelper ?? createNodeGitWorkspaceHelper()
    this.confirmDangerousAction = options.confirmDangerousAction
    this.onThreadBadgeUpdate = options.onThreadBadgeUpdate
  }

  private emitBadgeUpdate(threadId: string): void {
    if (!this.onThreadBadgeUpdate) return
    this.onThreadBadgeUpdate(threadId, this.linkStore.list(threadId).items)
  }

  async createPullRequest(input: {
    threadId: string
    cwd: string
    title: string
    body: string
    base?: string
    draft?: boolean
    private?: boolean
  }): Promise<{ pr: PullRequestSummary; created: boolean; link: ThreadPullRequestLink }> {
    if (!input.title.trim()) {
      throw new DevOpsError(DevOpsErrorCode.InvalidInput, 'Pull request title is required')
    }
    const { host, repository } = await this.gitHelper.getOriginRepository(input.cwd)
    const head = await this.gitHelper.getCurrentBranch(input.cwd)
    const base = input.base?.trim() || (await this.gitHelper.getDefaultBaseBranch(input.cwd))

    if (!input.private) {
      await this.gitHelper.pushBranch(input.cwd, head)
    }

    const result = await this.client.createPullRequest({
      host,
      repository,
      head,
      base,
      title: input.title.trim(),
      body: input.body,
      draft: input.draft,
      private: input.private
    })
    const link = this.linkStore.link(
      input.threadId,
      {
        host: result.pr.host,
        repository: result.pr.repository,
        number: result.pr.number,
        url: result.pr.url
      },
      { lastKnownState: result.pr.state, lastHeadSha: result.pr.headSha }
    )
    this.emitBadgeUpdate(input.threadId)
    return { ...result, link }
  }

  async listPullRequests(input: {
    cwd?: string
    host?: string
    repository?: string
    state?: 'all' | PullRequestState
    involvement?: 'all' | 'reviewing' | 'authored'
    query?: string
    limit?: number
    cursor?: string
  }): Promise<{ items: PullRequestSummary[]; nextCursor: string | null }> {
    let host = input.host ?? DEFAULT_GITHUB_HOST
    let repository = input.repository
    if (!repository && input.cwd) {
      const origin = await this.gitHelper.getOriginRepository(input.cwd)
      host = origin.host
      repository = origin.repository
    }
    if (!repository) {
      throw new DevOpsError(DevOpsErrorCode.InvalidInput, 'Repository or workspace cwd is required')
    }
    return this.client.listPullRequests({
      host,
      repository,
      state: input.state,
      involvement: input.involvement,
      query: input.query,
      limit: input.limit,
      cursor: input.cursor
    })
  }

  async readPullRequest(input: {
    threadId?: string
    locator: PullRequestLocator
    include?: readonly PullRequestIncludeSection[]
    includeResolved?: boolean
    cursor?: string
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<PullRequestDetail> {
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    const detail = await this.client.readPullRequest({
      ref,
      include: input.include,
      includeResolved: input.includeResolved,
      cursor: input.cursor
    })
    if (input.threadId) {
      this.linkStore.updateKnownState(input.threadId, ref, detail.state, detail.headSha)
      this.emitBadgeUpdate(input.threadId)
    }
    return detail
  }

  async updatePullRequest(input: {
    threadId?: string
    locator: PullRequestLocator
    title?: string
    body?: string
    addLabels?: readonly string[]
    removeLabels?: readonly string[]
    requestReviewers?: readonly string[]
    state?: 'open' | 'closed'
    ready?: boolean
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<PullRequestSummary> {
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    if (input.state === 'closed' && this.confirmDangerousAction) {
      const allowed = await this.confirmDangerousAction({ kind: 'close', ref })
      if (!allowed) {
        throw new DevOpsError(
          DevOpsErrorCode.PrApprovalRequired,
          'Closing pull request was denied by human confirmation gate'
        )
      }
    }
    const updated = await this.client.updatePullRequest({
      ref,
      title: input.title,
      body: input.body,
      addLabels: input.addLabels,
      removeLabels: input.removeLabels,
      requestReviewers: input.requestReviewers,
      state: input.state,
      ready: input.ready
    })
    if (input.threadId) {
      this.linkStore.updateKnownState(input.threadId, ref, updated.state, updated.headSha)
      this.emitBadgeUpdate(input.threadId)
    }
    return updated
  }

  async reviewPullRequest(input: {
    locator: PullRequestLocator
    verdict: PullRequestReviewVerdict
    body?: string
    comments?: readonly PullRequestReviewLineComment[]
    expectedHeadSha?: string
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<{ reviewId: string; verdict: PullRequestReviewVerdict; headSha: string }> {
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    return this.client.reviewPullRequest({
      ref,
      verdict: input.verdict,
      body: input.body,
      comments: input.comments,
      expectedHeadSha: input.expectedHeadSha
    })
  }

  async respondToPullRequest(input: {
    locator: PullRequestLocator
    reviewThreadId?: string
    body?: string
    resolved?: boolean
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<{ commentId?: string; reviewThreadId?: string; resolved?: boolean }> {
    const ref = resolvePullRequestRef(input.locator, input.defaultRepo)
    return this.client.respondToPullRequest({
      ref,
      reviewThreadId: input.reviewThreadId,
      body: input.body,
      resolved: input.resolved
    })
  }

  async mergePullRequest(input: {
    threadId?: string
    locator: PullRequestLocator
    expectedHeadSha: string
    method?: PullRequestMergeMethod
    auto?: boolean
    stack?: boolean
    defaultRepo?: { host: string; repository: string; number?: number }
  }): Promise<{
    merged: boolean
    autoMergeEnabled?: boolean
    sha: string
    mergedStackNumbers?: number[]
  }> {
    const targetRef = resolvePullRequestRef(input.locator, input.defaultRepo)
    const stackRefs: Array<{ ref: ParsedPullRequestRef; expectedHeadSha: string }> = []

    if (input.stack && input.threadId) {
      const threadLinks = this.linkStore.list(input.threadId, { states: ['open'] }).items
      const targetIndex = threadLinks.findIndex(
        (l) =>
          l.host === targetRef.host &&
          l.repository === targetRef.repository &&
          l.number === targetRef.number
      )
      if (targetIndex > 0) {
        for (let i = 0; i < targetIndex; i += 1) {
          const lower = threadLinks[i]!
          const lowerRef: ParsedPullRequestRef = {
            host: lower.host,
            repository: lower.repository,
            number: lower.number,
            url: lower.url
          }
          const lowerDetail = await this.client.readPullRequest({ ref: lowerRef })
          if (lowerDetail.state === 'open') {
            stackRefs.push({ ref: lowerRef, expectedHeadSha: lowerDetail.headSha })
          }
        }
      }
    }
    stackRefs.push({ ref: targetRef, expectedHeadSha: input.expectedHeadSha })

    if (this.confirmDangerousAction) {
      const allowed = await this.confirmDangerousAction({
        kind: 'merge',
        ref: targetRef,
        expectedHeadSha: input.expectedHeadSha,
        stackCount: stackRefs.length
      })
      if (!allowed) {
        throw new DevOpsError(
          DevOpsErrorCode.PrApprovalRequired,
          'Merging pull request was denied by human confirmation gate'
        )
      }
    }

    const mergedNumbers: number[] = []
    let finalOutcome: { merged: boolean; autoMergeEnabled?: boolean; sha: string } = {
      merged: false,
      sha: input.expectedHeadSha
    }

    for (const layer of stackRefs) {
      finalOutcome = await this.client.mergePullRequest({
        ref: layer.ref,
        expectedHeadSha: layer.expectedHeadSha,
        method: input.method,
        auto: input.auto
      })
      mergedNumbers.push(layer.ref.number)
      if (input.threadId && finalOutcome.merged) {
        this.linkStore.updateKnownState(input.threadId, layer.ref, 'merged', finalOutcome.sha)
      }
    }

    if (input.threadId) {
      this.emitBadgeUpdate(input.threadId)
    }

    return {
      ...finalOutcome,
      ...(input.stack ? { mergedStackNumbers: mergedNumbers } : {})
    }
  }

  linkPullRequest(
    threadId: string,
    locator: PullRequestLocator,
    defaultRepo?: { host: string; repository: string; number?: number }
  ): ThreadPullRequestLink {
    const ref = resolvePullRequestRef(locator, defaultRepo)
    const link = this.linkStore.link(threadId, ref)
    this.emitBadgeUpdate(threadId)
    return link
  }

  linkPullRequests(
    threadId: string,
    urls: readonly string[]
  ): { linked: ThreadPullRequestLink[]; invalidUrls: string[] } {
    const res = this.linkStore.linkMany(threadId, urls)
    this.emitBadgeUpdate(threadId)
    return res
  }

  unlinkPullRequest(
    threadId: string,
    locator: PullRequestLocator,
    defaultRepo?: { host: string; repository: string; number?: number }
  ): { wasLinked: boolean } {
    const ref = resolvePullRequestRef(locator, defaultRepo)
    const res = this.linkStore.unlink(threadId, ref)
    this.emitBadgeUpdate(threadId)
    return res
  }

  unlinkPullRequests(
    threadId: string,
    states: readonly PullRequestState[]
  ): { unlinkedUrls: string[]; remainingCount: number } {
    const res = this.linkStore.unlinkByStates(threadId, states)
    this.emitBadgeUpdate(threadId)
    return res
  }

  listThreadPullRequests(
    threadId: string,
    options?: { states?: readonly PullRequestState[]; cursor?: string }
  ): { items: ThreadPullRequestLink[]; nextCursor: string | null } {
    return this.linkStore.list(threadId, options)
  }
}
