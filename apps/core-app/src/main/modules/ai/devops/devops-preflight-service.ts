import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  DevOpsError,
  DevOpsErrorCode,
  type BackgroundActivityProfile,
  type DevOpsEnvironmentPreferences,
  type SourceControlWritingMode
} from './types'

const execFileAsync = promisify(execFile)

const PROTECTED_BRANCHES = new Set(['master', 'main', 'stage'])
const TASK_BRANCH_PATTERN =
  /^task\/(feat|fix|ref|refactor|docs|chore|perf|test|ci|build)\/[a-z0-9][a-z0-9._-]{1,79}$/
const CLOSING_KEYWORD_PATTERN =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?#\d+\b/gi
const UNPINNED_ACTION_PATTERN = /^\s*-?\s*uses:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+)@([^\s#]+)/gm
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/i
const UNSAFE_WORKFLOW_EXPR_PATTERN =
  /\$\{\{\s*github\.event\.(?:issue|pull_request|comment|review|discussion|head_commit|commits)\.[^}]+\}\}/g

export const DEFAULT_DEVOPS_PREFERENCES: DevOpsEnvironmentPreferences = Object.freeze({
  backgroundActivity: Object.freeze({
    profile: 'balanced' as BackgroundActivityProfile
  }),
  defaultThreadEnvMode: 'local',
  enableProviderUpdateChecks: true,
  newWorktreesStartFromOrigin: true,
  sourceControlWritingStyle: Object.freeze({
    mode: 'conventional_commits' as SourceControlWritingMode,
    followChangeRequestTemplates: true,
    customInstructions: ''
  })
})

export interface DevOpsPreferencesPatch {
  readonly backgroundActivity?: {
    readonly profile: BackgroundActivityProfile
  }
  readonly defaultThreadEnvMode?: 'local' | 'worktree'
  readonly enableProviderUpdateChecks?: boolean
  readonly newWorktreesStartFromOrigin?: boolean
  readonly sourceControlWritingStyle?: {
    readonly mode?: SourceControlWritingMode
    readonly followChangeRequestTemplates?: boolean
    readonly customInstructions?: string
  }
}

export interface DevOpsCallerContext {
  readonly isHostOrFullAccess: boolean
  readonly isSubagent?: boolean
}

/**
 * Host-owned DevOps delivery preferences store (`L103`).
 * Mirrors T3 `t3_environment_preferences_update` fields (`sourceControlWritingStyle`,
 * `backgroundActivity.profile`, `enableProviderUpdateChecks`, `newWorktreesStartFromOrigin`)
 * and rejects restricted/subagent mutations with `DEVOPS_PREFERENCES_FORBIDDEN`.
 */
export class DevOpsPreferencesStore {
  private state: DevOpsEnvironmentPreferences
  private readonly onPersist?: (next: DevOpsEnvironmentPreferences) => Promise<void> | void

  constructor(options?: {
    initial?: Partial<DevOpsEnvironmentPreferences>
    onPersist?: (next: DevOpsEnvironmentPreferences) => Promise<void> | void
  }) {
    this.state = {
      backgroundActivity: {
        profile:
          options?.initial?.backgroundActivity?.profile ??
          DEFAULT_DEVOPS_PREFERENCES.backgroundActivity.profile
      },
      defaultThreadEnvMode:
        options?.initial?.defaultThreadEnvMode ?? DEFAULT_DEVOPS_PREFERENCES.defaultThreadEnvMode,
      enableProviderUpdateChecks:
        options?.initial?.enableProviderUpdateChecks ??
        DEFAULT_DEVOPS_PREFERENCES.enableProviderUpdateChecks,
      newWorktreesStartFromOrigin:
        options?.initial?.newWorktreesStartFromOrigin ??
        DEFAULT_DEVOPS_PREFERENCES.newWorktreesStartFromOrigin,
      sourceControlWritingStyle: {
        mode:
          options?.initial?.sourceControlWritingStyle?.mode ??
          DEFAULT_DEVOPS_PREFERENCES.sourceControlWritingStyle.mode,
        followChangeRequestTemplates:
          options?.initial?.sourceControlWritingStyle?.followChangeRequestTemplates ??
          DEFAULT_DEVOPS_PREFERENCES.sourceControlWritingStyle.followChangeRequestTemplates,
        customInstructions:
          options?.initial?.sourceControlWritingStyle?.customInstructions ??
          DEFAULT_DEVOPS_PREFERENCES.sourceControlWritingStyle.customInstructions
      }
    }
    this.onPersist = options?.onPersist
  }

  read(): DevOpsEnvironmentPreferences {
    return structuredClone(this.state)
  }

  async update(
    patch: DevOpsPreferencesPatch,
    caller: DevOpsCallerContext
  ): Promise<DevOpsEnvironmentPreferences> {
    if (!caller.isHostOrFullAccess || caller.isSubagent) {
      throw new DevOpsError(
        DevOpsErrorCode.PreferencesForbidden,
        'Updating environment-wide DevOps preferences requires a live host or full-access default thread'
      )
    }

    const nextProfile = patch.backgroundActivity?.profile
    if (
      nextProfile !== undefined &&
      nextProfile !== 'balanced' &&
      nextProfile !== 'performance' &&
      nextProfile !== 'battery-saver'
    ) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        `Invalid backgroundActivity.profile: ${String(nextProfile)}`
      )
    }

    const nextMode = patch.sourceControlWritingStyle?.mode
    if (
      nextMode !== undefined &&
      nextMode !== 'repo_conventions' &&
      nextMode !== 'conventional_commits' &&
      nextMode !== 'custom'
    ) {
      throw new DevOpsError(
        DevOpsErrorCode.InvalidInput,
        `Invalid sourceControlWritingStyle.mode: ${String(nextMode)}`
      )
    }

    const next: DevOpsEnvironmentPreferences = {
      backgroundActivity: {
        profile: nextProfile ?? this.state.backgroundActivity.profile
      },
      defaultThreadEnvMode: patch.defaultThreadEnvMode ?? this.state.defaultThreadEnvMode,
      enableProviderUpdateChecks:
        patch.enableProviderUpdateChecks ?? this.state.enableProviderUpdateChecks,
      newWorktreesStartFromOrigin:
        patch.newWorktreesStartFromOrigin ?? this.state.newWorktreesStartFromOrigin,
      sourceControlWritingStyle: {
        mode: nextMode ?? this.state.sourceControlWritingStyle.mode,
        followChangeRequestTemplates:
          patch.sourceControlWritingStyle?.followChangeRequestTemplates ??
          this.state.sourceControlWritingStyle.followChangeRequestTemplates,
        // Passing `customInstructions: ''` explicitly clears it (T3 parity).
        customInstructions:
          patch.sourceControlWritingStyle?.customInstructions !== undefined
            ? patch.sourceControlWritingStyle.customInstructions.slice(0, 4000)
            : this.state.sourceControlWritingStyle.customInstructions
      }
    }

    this.state = next
    await this.onPersist?.(next)
    return this.read()
  }
}

export interface PreflightCheckViolation {
  readonly guard: 'branch-policy' | 'closing-keywords' | 'diff-check' | 'workflow-security'
  readonly severity: 'error' | 'warning'
  readonly message: string
  readonly remediation: string
}

export interface DevOpsPreflightReport {
  readonly ok: boolean
  readonly branch: string
  readonly durationMs: number
  readonly checksRun: readonly string[]
  readonly violations: readonly PreflightCheckViolation[]
}

export function checkBranchNamePolicy(branch: string): PreflightCheckViolation | null {
  const trimmed = branch.trim()
  if (!trimmed || trimmed === 'HEAD') {
    return {
      guard: 'branch-policy',
      severity: 'error',
      message: 'Detached HEAD cannot be pushed for a pull request',
      remediation: 'Create a task branch first: git checkout -b task/<type>/<slug>'
    }
  }
  if (PROTECTED_BRANCHES.has(trimmed)) {
    return {
      guard: 'branch-policy',
      severity: 'error',
      message: `Direct push/PR from protected branch "${trimmed}" is forbidden`,
      remediation: 'Branch from origin/master using `git checkout -b task/<type>/<slug>`'
    }
  }
  if (!TASK_BRANCH_PATTERN.test(trimmed)) {
    return {
      guard: 'branch-policy',
      severity: 'error',
      message: `Branch "${trimmed}" does not match required pattern task/<type>/<slug>`,
      remediation: 'Rename branch to task/feat/<slug>, task/fix/<slug>, task/chore/<slug>, etc.'
    }
  }
  return null
}

export function scanAccidentalClosingKeywords(input: {
  title?: string
  body?: string
  commitMessages?: readonly string[]
  allowClosingIssues?: boolean
}): PreflightCheckViolation[] {
  if (input.allowClosingIssues) return []
  const violations: PreflightCheckViolation[] = []
  const surfaces: Array<{ label: string; text: string }> = [
    { label: 'PR title', text: input.title ?? '' },
    { label: 'PR body', text: input.body ?? '' },
    ...(input.commitMessages ?? []).map((msg, idx) => ({ label: `commit[${idx}]`, text: msg }))
  ]

  for (const surface of surfaces) {
    if (!surface.text) continue
    CLOSING_KEYWORD_PATTERN.lastIndex = 0
    const matches = surface.text.match(CLOSING_KEYWORD_PATTERN)
    if (matches && matches.length > 0) {
      violations.push({
        guard: 'closing-keywords',
        severity: 'error',
        message: `Accidental GitHub closing keyword(s) detected in ${surface.label}: ${matches.join(', ')}`,
        remediation:
          'Replace closing keywords ("fixes #N"/"closes #N") with neutral references ("refs #N" or "related to #N") unless issue closure is intended'
      })
    }
  }
  return violations
}

export function scanWorkflowYamlSecurity(
  filePath: string,
  yamlContent: string
): PreflightCheckViolation[] {
  const violations: PreflightCheckViolation[] = []

  // 1. Third-party actions must be pinned to a full 40-char commit SHA (`actions/*` exempt).
  UNPINNED_ACTION_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = UNPINNED_ACTION_PATTERN.exec(yamlContent)) !== null) {
    const action = match[1]!
    const ref = match[2]!
    if (action.startsWith('actions/') || action.startsWith('./')) continue
    if (!FULL_SHA_PATTERN.test(ref)) {
      violations.push({
        guard: 'workflow-security',
        severity: 'error',
        message: `Unpinned third-party action "${action}@${ref}" in ${filePath}`,
        remediation: `Pin ${action} to its exact 40-character commit SHA`
      })
    }
  }

  // 2. Detect untrusted caller-controlled `${{ github.event.* }}` interpolation inside `run:` blocks.
  const lines = yamlContent.split(/\r?\n/)
  let inRunBlock = false
  let runIndent = 0
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const runMatch = /^(\s*)(?:-\s*)?run:\s*(.*)$/.exec(line)
    if (runMatch) {
      const inlineBody = runMatch[2]!.trim()
      if (inlineBody === '|' || inlineBody === '|-' || inlineBody === '>' || inlineBody === '>-') {
        inRunBlock = true
        runIndent = runMatch[1]!.length
      } else {
        inRunBlock = false
        UNSAFE_WORKFLOW_EXPR_PATTERN.lastIndex = 0
        if (UNSAFE_WORKFLOW_EXPR_PATTERN.test(inlineBody)) {
          violations.push({
            guard: 'workflow-security',
            severity: 'error',
            message: `Potential workflow script injection at ${filePath}:${i + 1}`,
            remediation:
              'Pass github.event.* values via an `env:` binding rather than inline ${{ }} in run:'
          })
        }
      }
      continue
    }
    if (inRunBlock) {
      if (line.trim().length > 0 && line.search(/\S/) <= runIndent) {
        inRunBlock = false
      } else {
        UNSAFE_WORKFLOW_EXPR_PATTERN.lastIndex = 0
        if (UNSAFE_WORKFLOW_EXPR_PATTERN.test(line)) {
          violations.push({
            guard: 'workflow-security',
            severity: 'error',
            message: `Potential workflow script injection at ${filePath}:${i + 1}`,
            remediation:
              'Pass github.event.* values via an `env:` binding rather than inline ${{ }} in run:'
          })
        }
      }
    }
  }

  return violations
}

/**
 * Formats PR title/body guidance based on active `sourceControlWritingStyle` preferences
 * and optional repository `.github/pull_request_template.md`.
 */
export async function formatPullRequestDraft(input: {
  cwd?: string
  title: string
  body: string
  preferences: DevOpsEnvironmentPreferences
}): Promise<{
  title: string
  body: string
  appliedTemplate: boolean
  appliedStyle: SourceControlWritingMode
}> {
  let title = input.title.trim()
  let body = input.body.trim()
  let appliedTemplate = false
  const style = input.preferences.sourceControlWritingStyle

  if (
    style.mode === 'conventional_commits' &&
    !/^(feat|fix|chore|docs|refactor|perf|test|ci|build)(\([^)]+\))?!?:\s/.test(title)
  ) {
    title = `chore: ${title}`
  }

  if (style.followChangeRequestTemplates && input.cwd) {
    const templateCandidates = [
      path.join(input.cwd, '.github', 'pull_request_template.md'),
      path.join(input.cwd, '.github', 'PULL_REQUEST_TEMPLATE.md')
    ]
    for (const candidate of templateCandidates) {
      try {
        const template = await fs.readFile(candidate, 'utf8')
        if (template.trim().length > 0 && !body.includes('## ')) {
          body = `${body}\n\n${template.trim()}`
          appliedTemplate = true
        }
        break
      } catch {
        // Template not present at this candidate path; try next.
      }
    }
  }

  return {
    title,
    body,
    appliedTemplate,
    appliedStyle: style.mode
  }
}

/**
 * Runs all 4 local pre-push CI policy checks (`L103`) before pushing or opening a PR:
 * 1. Branch policy (`task/<type>/<slug>`, non-protected)
 * 2. Closing keyword scan (PR title, PR body, constituent commits)
 * 3. `git diff --check` whitespace/conflict hygiene
 * 4. Workflow supply-chain security scan when `.github/workflows/*.yml` changed
 */
export async function runDevOpsPreflight(input: {
  cwd: string
  branch?: string
  baseRef?: string
  title?: string
  body?: string
  allowClosingIssues?: boolean
  changedWorkflowFiles?: ReadonlyArray<{ path: string; content: string }>
}): Promise<DevOpsPreflightReport> {
  const startedAt = Date.now()
  const checksRun: string[] = []
  const violations: PreflightCheckViolation[] = []

  let branch = input.branch?.trim() ?? ''
  if (!branch) {
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: input.cwd,
        timeout: 10_000
      })
      branch = stdout.trim()
    } catch {
      branch = 'HEAD'
    }
  }

  // 1. Branch Policy
  checksRun.push('branch-policy')
  const branchViolation = checkBranchNamePolicy(branch)
  if (branchViolation) violations.push(branchViolation)

  // 2. Closing Keywords (title + body + commits since base)
  checksRun.push('closing-keywords')
  let commitMessages: string[] = []
  if (input.baseRef) {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['log', '--format=%B%x1e', `${input.baseRef}..HEAD`],
        { cwd: input.cwd, timeout: 10_000 }
      )
      commitMessages = stdout
        .split('\x1e')
        .map((m) => m.trim())
        .filter(Boolean)
    } catch {
      commitMessages = []
    }
  }
  violations.push(
    ...scanAccidentalClosingKeywords({
      title: input.title,
      body: input.body,
      commitMessages,
      allowClosingIssues: input.allowClosingIssues
    })
  )

  // 3. git diff --check
  checksRun.push('diff-check')
  try {
    await execFileAsync('git', ['diff', '--check'], { cwd: input.cwd, timeout: 10_000 })
  } catch (error) {
    const out =
      error && typeof error === 'object' && 'stdout' in error
        ? String((error as { stdout?: unknown }).stdout ?? '').trim()
        : ''
    violations.push({
      guard: 'diff-check',
      severity: 'error',
      message: `git diff --check reported hygiene issues${out ? `: ${out.slice(0, 240)}` : ''}`,
      remediation: 'Fix trailing whitespace or unresolved conflict markers before pushing'
    })
  }

  // 4. Workflow Security (changed .github/workflows/*.yml)
  checksRun.push('workflow-security')
  let workflowTargets = input.changedWorkflowFiles ? [...input.changedWorkflowFiles] : []
  if (workflowTargets.length === 0) {
    try {
      const diffArgs = input.baseRef
        ? ['diff', '--name-only', `${input.baseRef}...HEAD`, '--', '.github/workflows']
        : ['status', '--porcelain', '--', '.github/workflows']
      const { stdout } = await execFileAsync('git', diffArgs, { cwd: input.cwd, timeout: 10_000 })
      const relPaths = stdout
        .split(/\r?\n/)
        .map((line) => (input.baseRef ? line.trim() : line.slice(3).trim()))
        .filter((p) => p.endsWith('.yml') || p.endsWith('.yaml'))
      for (const rel of relPaths) {
        try {
          const content = await fs.readFile(path.join(input.cwd, rel), 'utf8')
          workflowTargets.push({ path: rel, content })
        } catch {
          // Deleted workflow file does not require content scan.
        }
      }
    } catch {
      workflowTargets = []
    }
  }
  for (const wf of workflowTargets) {
    violations.push(...scanWorkflowYamlSecurity(wf.path, wf.content))
  }

  return {
    ok: violations.filter((v) => v.severity === 'error').length === 0,
    branch,
    durationMs: Date.now() - startedAt,
    checksRun,
    violations
  }
}
