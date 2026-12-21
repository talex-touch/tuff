import {
  hostRedactionPipeline,
  type HostRedactionPipeline
} from '../../secret-vault/host-redaction-pipeline'
import {
  DevOpsError,
  DevOpsErrorCode,
  type IssueDetail,
  type IssueSummary,
  type PullRequestState,
  type ThreadIssueLink
} from './types'

export const ISSUE_MAX_LIST_LIMIT = 100
export const ISSUE_MAX_BODY_LENGTH = 65_536
export const ISSUE_MAX_LABELS = 50
export const ISSUE_MAX_ASSIGNEES = 25

const GITHUB_ISSUE_URL_PATTERN =
  /^https?:\/\/([^/]+)\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(\d+)(?:[/?#].*)?$/i

export function parseIssueReference(input: {
  url?: string
  key?: string
  defaultRepository?: string
  defaultHost?: string
}): { host: string; repository: string; number: number; key: string; url: string } {
  if (input.url) {
    const match = GITHUB_ISSUE_URL_PATTERN.exec(input.url.trim())
    if (!match) {
      throw new DevOpsError(DevOpsErrorCode.InvalidInput, `Invalid issue URL: ${input.url}`)
    }
    const host = match[1]!.toLowerCase()
    const repository = match[2]!
    const number = Number.parseInt(match[3]!, 10)
    return {
      host,
      repository,
      number,
      key: `${repository}#${number}`,
      url: `https://${host}/${repository}/issues/${number}`
    }
  }

  const rawKey = input.key?.trim() ?? ''
  if (!rawKey) {
    throw new DevOpsError(DevOpsErrorCode.InvalidInput, 'Either issue url or key is required')
  }

  const host = (input.defaultHost ?? 'github.com').trim().toLowerCase()
  const qualified = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/.exec(rawKey)
  if (qualified) {
    const repository = qualified[1]!
    const number = Number.parseInt(qualified[2]!, 10)
    return {
      host,
      repository,
      number,
      key: `${repository}#${number}`,
      url: `https://${host}/${repository}/issues/${number}`
    }
  }

  const shortNum = /^#?(\d+)$/.exec(rawKey)
  if (shortNum && input.defaultRepository) {
    const number = Number.parseInt(shortNum[1]!, 10)
    return {
      host,
      repository: input.defaultRepository,
      number,
      key: `${input.defaultRepository}#${number}`,
      url: `https://${host}/${input.defaultRepository}/issues/${number}`
    }
  }

  throw new DevOpsError(
    DevOpsErrorCode.InvalidInput,
    `Cannot resolve issue key "${rawKey}" without a valid repository`
  )
}

export interface IssueTrackerClient {
  listIssues(input: {
    repository: string
    state?: 'all' | 'open' | 'closed'
    query?: string
    limit?: number
    cursors?: Record<string, string>
  }): Promise<{ items: IssueSummary[]; nextCursors: Record<string, string> }>
  readIssue(input: { repository: string; number: number; host: string }): Promise<IssueDetail>
  createIssue(input: {
    repository: string
    host: string
    title: string
    body?: string
    labels?: readonly string[]
    assignees?: readonly string[]
  }): Promise<IssueSummary>
  commentOnIssue(input: {
    repository: string
    number: number
    body: string
  }): Promise<{ commentId: string }>
  setIssueState(input: {
    repository: string
    number: number
    state: string
  }): Promise<{ state: string }>
}

export interface GitHubIssueTrackerClientOptions {
  readonly apiBaseUrl?: string
  readonly resolveToken: () => Promise<string | null>
  readonly fetchImpl?: typeof fetch
  readonly redactor?: HostRedactionPipeline
}

/**
 * Production GitHub Issues REST adapter implementing cursor pagination, comment posting,
 * linked PR inspection, and strict state transition validation.
 */
export class GitHubIssueTrackerClient implements IssueTrackerClient {
  private readonly apiBaseUrl: string
  private readonly resolveToken: () => Promise<string | null>
  private readonly fetchImpl: typeof fetch
  private readonly redactor: HostRedactionPipeline

  constructor(options: GitHubIssueTrackerClientOptions) {
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '')
    this.resolveToken = options.resolveToken
    this.fetchImpl = options.fetchImpl ?? fetch
    this.redactor = options.redactor ?? hostRedactionPipeline
  }

  private async request<T>(method: string, endpointPath: string, body?: unknown): Promise<T> {
    const token = await this.resolveToken()
    if (!token) {
      throw new DevOpsError(
        DevOpsErrorCode.AuthUnavailable,
        'Issue tracker authentication token is unavailable'
      )
    }
    const url = `${this.apiBaseUrl}${endpointPath}`
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'tuff-devops-issues/1.0',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
      })
    } catch (error) {
      throw new DevOpsError(
        DevOpsErrorCode.NetworkError,
        `Issue API request failed: ${error instanceof Error ? error.message : 'network error'}`
      )
    }
    if (response.status === 404) {
      throw new DevOpsError(DevOpsErrorCode.IssueNotFound, `Issue not found: ${endpointPath}`)
    }
    if (response.status === 401 || response.status === 403) {
      throw new DevOpsError(
        DevOpsErrorCode.AuthUnavailable,
        `Issue API authorization failed (HTTP ${response.status})`
      )
    }
    if (!response.ok) {
      const raw = await response.text().catch(() => '')
      const safe = this.redactor.redactText(raw, { channel: 'ci-logs', maxBytes: 512 }).text
      throw new DevOpsError(
        DevOpsErrorCode.NetworkError,
        `Issue API HTTP ${response.status}: ${safe}`
      )
    }
    return (await response.json()) as T
  }

  private mapSummary(repository: string, host: string, raw: Record<string, unknown>): IssueSummary {
    const num = Number(raw.number ?? 0)
    const state = String(raw.state ?? 'open').toLowerCase()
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
    const assignees = Array.isArray(raw.assignees)
      ? raw.assignees
          .map((a) => String((a as Record<string, unknown>)?.login ?? ''))
          .filter(Boolean)
      : []
    return {
      key: `${repository}#${num}`,
      url:
        typeof raw.html_url === 'string'
          ? raw.html_url
          : `https://${host}/${repository}/issues/${num}`,
      title: String(raw.title ?? ''),
      state,
      stateCategory: state === 'closed' ? 'closed' : 'open',
      labels,
      assignees,
      updatedAt: String(raw.updated_at ?? new Date().toISOString())
    }
  }

  async listIssues(input: {
    repository: string
    state?: 'all' | 'open' | 'closed'
    query?: string
    limit?: number
    cursors?: Record<string, string>
  }): Promise<{ items: IssueSummary[]; nextCursors: Record<string, string> }> {
    const limit = Math.min(ISSUE_MAX_LIST_LIMIT, Math.max(1, input.limit ?? 30))
    const cursorKey = `github:${input.repository}`
    const page = input.cursors?.[cursorKey]
      ? Math.max(1, Number.parseInt(input.cursors[cursorKey]!, 10) || 1)
      : 1
    const state = input.state ?? 'open'

    const raw = await this.request<Array<Record<string, unknown>>>(
      'GET',
      `/repos/${input.repository}/issues?state=${state}&sort=updated&direction=desc&per_page=${limit}&page=${page}`
    )
    // GitHub's /issues endpoint includes pull requests; filter them out cleanly.
    let items = (Array.isArray(raw) ? raw : [])
      .filter((row) => !row.pull_request)
      .map((row) => this.mapSummary(input.repository, 'github.com', row))

    if (input.query?.trim()) {
      const needle = input.query.trim().toLowerCase()
      items = items.filter(
        (item) =>
          item.title.toLowerCase().includes(needle) ||
          item.key.toLowerCase().includes(needle) ||
          item.labels.some((l) => l.toLowerCase().includes(needle))
      )
    }

    const nextCursors: Record<string, string> = {}
    if (Array.isArray(raw) && raw.length >= limit) {
      nextCursors[cursorKey] = String(page + 1)
    }
    return { items, nextCursors }
  }

  async readIssue(input: {
    repository: string
    number: number
    host: string
  }): Promise<IssueDetail> {
    const raw = await this.request<Record<string, unknown>>(
      'GET',
      `/repos/${input.repository}/issues/${input.number}`
    )
    const rawComments = await this.request<Array<Record<string, unknown>>>(
      'GET',
      `/repos/${input.repository}/issues/${input.number}/comments?per_page=50`
    )
    const summary = this.mapSummary(input.repository, input.host, raw)
    const linkedPullRequests: Array<{ url: string; number: number; state: PullRequestState }> = []
    if (Array.isArray(raw.linked_pull_requests)) {
      for (const lp of raw.linked_pull_requests as Array<Record<string, unknown>>) {
        linkedPullRequests.push({
          url: String(lp.url ?? ''),
          number: Number(lp.number ?? 0),
          state: (lp.state === 'merged' || lp.state === 'closed'
            ? lp.state
            : 'open') as PullRequestState
        })
      }
    }
    const states = Array.isArray(raw.valid_states)
      ? raw.valid_states.map((s) => String(s))
      : ['open', 'closed']

    return {
      ...summary,
      body: String(raw.body ?? ''),
      states,
      comments: (Array.isArray(rawComments) ? rawComments : []).map((c) => ({
        id: String(c.id ?? ''),
        author: String(((c.user ?? {}) as Record<string, unknown>).login ?? ''),
        body: String(c.body ?? ''),
        createdAt: String(c.created_at ?? '')
      })),
      linkedPullRequests
    }
  }

  async createIssue(input: {
    repository: string
    host: string
    title: string
    body?: string
    labels?: readonly string[]
    assignees?: readonly string[]
  }): Promise<IssueSummary> {
    const created = await this.request<Record<string, unknown>>(
      'POST',
      `/repos/${input.repository}/issues`,
      {
        title: input.title,
        body: input.body ?? '',
        labels: input.labels ?? [],
        assignees: input.assignees ?? []
      }
    )
    return this.mapSummary(input.repository, input.host, created)
  }

  async commentOnIssue(input: {
    repository: string
    number: number
    body: string
  }): Promise<{ commentId: string }> {
    const created = await this.request<Record<string, unknown>>(
      'POST',
      `/repos/${input.repository}/issues/${input.number}/comments`,
      { body: input.body }
    )
    return { commentId: String(created.id ?? '') }
  }

  async setIssueState(input: {
    repository: string
    number: number
    state: string
  }): Promise<{ state: string }> {
    const patched = await this.request<Record<string, unknown>>(
      'PATCH',
      `/repos/${input.repository}/issues/${input.number}`,
      { state: input.state }
    )
    return { state: String(patched.state ?? input.state) }
  }
}

export interface IssueTrackerServiceOptions {
  readonly client: IssueTrackerClient
  readonly resolveProjectRepository?: (projectId?: string) => string | null
  readonly now?: () => number
}

/**
 * Host-owned Issue Tracker & Thread Link Service (`L102`).
 *
 * Parity with T3 `list_issues`, `read_issue`, `create_issue`, `comment_on_issue`,
 * `set_issue_state`, `link_issue`, `unlink_issue`, `list_thread_issues`.
 */
export class IssueTrackerService {
  private readonly client: IssueTrackerClient
  private readonly resolveProjectRepository: (projectId?: string) => string | null
  private readonly now: () => number
  private readonly threadLinks = new Map<string, Map<string, ThreadIssueLink>>()

  constructor(options: IssueTrackerServiceOptions) {
    this.client = options.client
    this.resolveProjectRepository = options.resolveProjectRepository ?? (() => null)
    this.now = options.now ?? (() => Date.now())
  }

  private resolveRepo(projectId?: string, explicitRepo?: string): string {
    const repo = explicitRepo?.trim() || this.resolveProjectRepository(projectId) || ''
    if (!repo) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        'No issue tracker repository configured for this project'
      )
    }
    return repo
  }

  async listIssues(input: {
    projectId?: string
    repository?: string
    state?: 'all' | 'open' | 'closed'
    query?: string
    limit?: number
    cursors?: Record<string, string>
  }): Promise<{ items: IssueSummary[]; nextCursors: Record<string, string> }> {
    if (input.limit !== undefined && (input.limit < 1 || input.limit > ISSUE_MAX_LIST_LIMIT)) {
      throw new DevOpsError(
        DevOpsErrorCode.IssueLimitExceeded,
        `limit must be between 1 and ${ISSUE_MAX_LIST_LIMIT}`
      )
    }
    const repository = this.resolveRepo(input.projectId, input.repository)
    return this.client.listIssues({
      repository,
      state: input.state,
      query: input.query,
      limit: input.limit,
      cursors: input.cursors
    })
  }

  async readIssue(input: {
    url?: string
    key?: string
    projectId?: string
    repository?: string
  }): Promise<IssueDetail> {
    const defaultRepo =
      input.repository || this.resolveProjectRepository(input.projectId) || undefined
    const parsed = parseIssueReference({
      url: input.url,
      key: input.key,
      defaultRepository: defaultRepo
    })
    return this.client.readIssue({
      repository: parsed.repository,
      number: parsed.number,
      host: parsed.host
    })
  }

  async createIssue(input: {
    projectId?: string
    repository?: string
    title: string
    body?: string
    labels?: readonly string[]
    assignees?: readonly string[]
    threadId?: string
  }): Promise<IssueSummary> {
    const title = input.title?.trim() ?? ''
    if (!title) {
      throw new DevOpsError(DevOpsErrorCode.InvalidInput, 'Issue title is required')
    }
    if (input.body && input.body.length > ISSUE_MAX_BODY_LENGTH) {
      throw new DevOpsError(
        DevOpsErrorCode.IssueLimitExceeded,
        `Issue body exceeds max length of ${ISSUE_MAX_BODY_LENGTH}`
      )
    }
    if (input.labels && input.labels.length > ISSUE_MAX_LABELS) {
      throw new DevOpsError(
        DevOpsErrorCode.IssueLimitExceeded,
        `Issue labels exceed max count of ${ISSUE_MAX_LABELS}`
      )
    }
    if (input.assignees && input.assignees.length > ISSUE_MAX_ASSIGNEES) {
      throw new DevOpsError(
        DevOpsErrorCode.IssueLimitExceeded,
        `Issue assignees exceed max count of ${ISSUE_MAX_ASSIGNEES}`
      )
    }
    const repository = this.resolveRepo(input.projectId, input.repository)
    const created = await this.client.createIssue({
      repository,
      host: 'github.com',
      title,
      body: input.body,
      labels: input.labels,
      assignees: input.assignees
    })
    if (input.threadId) {
      this.linkIssue({
        threadId: input.threadId,
        projectId: input.projectId ?? repository,
        url: created.url,
        title: created.title,
        lastKnownState: created.state
      })
    }
    return created
  }

  async commentOnIssue(input: {
    url?: string
    key?: string
    projectId?: string
    repository?: string
    body: string
  }): Promise<{ commentId: string; key: string; url: string }> {
    if (typeof input.body !== 'string' || input.body.trim().length === 0) {
      throw new DevOpsError(DevOpsErrorCode.InvalidInput, 'Comment body must be non-empty')
    }
    if (input.body.length > ISSUE_MAX_BODY_LENGTH) {
      throw new DevOpsError(
        DevOpsErrorCode.IssueLimitExceeded,
        `Comment body exceeds max length of ${ISSUE_MAX_BODY_LENGTH}`
      )
    }
    const defaultRepo =
      input.repository || this.resolveProjectRepository(input.projectId) || undefined
    const parsed = parseIssueReference({
      url: input.url,
      key: input.key,
      defaultRepository: defaultRepo
    })
    const res = await this.client.commentOnIssue({
      repository: parsed.repository,
      number: parsed.number,
      body: input.body
    })
    return { commentId: res.commentId, key: parsed.key, url: parsed.url }
  }

  /**
   * Transitions issue state ONLY to one of the valid states reported by `readIssue().states`.
   */
  async setIssueState(input: {
    url?: string
    key?: string
    projectId?: string
    repository?: string
    state: string
  }): Promise<{ key: string; url: string; state: string }> {
    const targetState = input.state?.trim() ?? ''
    if (!targetState) {
      throw new DevOpsError(DevOpsErrorCode.InvalidInput, 'Target issue state is required')
    }
    const detail = await this.readIssue({
      url: input.url,
      key: input.key,
      projectId: input.projectId,
      repository: input.repository
    })
    const allowedNormalized = new Map(detail.states.map((s) => [s.toLowerCase(), s]))
    const canonicalState = allowedNormalized.get(targetState.toLowerCase())
    if (!canonicalState) {
      throw new DevOpsError(
        DevOpsErrorCode.IssueInvalidState,
        `State "${targetState}" is not valid for issue ${detail.key}. Allowed: ${detail.states.join(', ')}`,
        { allowedStates: detail.states }
      )
    }
    const parsed = parseIssueReference({ url: detail.url })
    const res = await this.client.setIssueState({
      repository: parsed.repository,
      number: parsed.number,
      state: canonicalState
    })
    return { key: parsed.key, url: parsed.url, state: res.state }
  }

  linkIssue(input: {
    threadId: string
    projectId?: string
    repository?: string
    url?: string
    key?: string
    title?: string
    lastKnownState?: string
  }): ThreadIssueLink {
    const defaultRepo =
      input.repository || this.resolveProjectRepository(input.projectId) || undefined
    const parsed = parseIssueReference({
      url: input.url,
      key: input.key,
      defaultRepository: defaultRepo
    })
    let map = this.threadLinks.get(input.threadId)
    if (!map) {
      map = new Map()
      this.threadLinks.set(input.threadId, map)
    }
    const existing = map.get(parsed.key)
    const link: ThreadIssueLink = {
      threadId: input.threadId,
      projectId: input.projectId ?? parsed.repository,
      key: parsed.key,
      url: parsed.url,
      title: input.title ?? existing?.title,
      lastKnownState: input.lastKnownState ?? existing?.lastKnownState,
      linkedAt: existing?.linkedAt ?? this.now()
    }
    map.set(parsed.key, link)
    return link
  }

  unlinkIssue(input: {
    threadId: string
    projectId?: string
    repository?: string
    url?: string
    key?: string
  }): { wasLinked: boolean; key: string } {
    const defaultRepo =
      input.repository || this.resolveProjectRepository(input.projectId) || undefined
    const parsed = parseIssueReference({
      url: input.url,
      key: input.key,
      defaultRepository: defaultRepo
    })
    const map = this.threadLinks.get(input.threadId)
    if (!map) return { wasLinked: false, key: parsed.key }
    const removed = map.delete(parsed.key)
    if (map.size === 0) {
      this.threadLinks.delete(input.threadId)
    }
    return { wasLinked: removed, key: parsed.key }
  }

  listThreadIssues(threadId: string): ThreadIssueLink[] {
    const map = this.threadLinks.get(threadId)
    if (!map) return []
    return Array.from(map.values()).sort((a, b) => a.linkedAt - b.linkedAt)
  }

  deleteThread(threadId: string): void {
    this.threadLinks.delete(threadId)
  }
}
