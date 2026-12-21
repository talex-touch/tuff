/**
 * Layer 4 of Tuff's agent harness benchmark: the controlled-variable comparison of agent harnesses
 * (Tuff Pi, Claude Code, Codex, pi, omp, mocks) on the same tasks with the same model.
 *
 * Every type here is the contract between four parts that never see each other's internals:
 * tasks (fixtures + hidden verifier + oracle), the sandbox (an isolated temp git repository per
 * trial), harness adapters (which only ever touch the sandbox through its directory), and the
 * comparator/reporters. A trial's `passed` comes from the verifier's state checks run after the
 * agent has exited — never from anything the agent said.
 *
 * Privacy: nothing in a {@link TrialTraceMetrics} or {@link BenchmarkReport} carries prompt text,
 * model text, tool input/output, or local paths. Transcripts are structural (kinds, sizes, counts).
 */

export type TaskCategory = 'bugfix' | 'refactor' | 'feature' | 'tooling'

export const TASK_CATEGORIES: readonly TaskCategory[] = ['bugfix', 'refactor', 'feature', 'tooling']

export type TaskDifficulty = 'easy' | 'medium' | 'hard'

/** Repository-relative POSIX path → UTF-8 file content. */
export type FileMap = Readonly<Record<string, string>>

export interface TaskVerifierSpec {
  /**
   * Hidden verifier files. They are written to a private directory outside the repository only
   * after the agent has finished, so an agent can neither read nor edit them (Terminal-Bench rule).
   */
  files: FileMap
  /**
   * argv run with cwd = the verifier directory. Placeholders: `{repo}`, `{verifierDir}`,
   * `{logsDir}`. A leading `node` resolves to the running Node binary. The repository path is also
   * exported as `TUFF_BENCH_REPO`, the logs directory as `HARBOR_VERIFIER_LOGS_DIR`.
   */
  command: readonly string[]
  /**
   * Harbor reward contract: a file (relative to the logs directory) holding `1`/`0` or a float in
   * [0, 1]. When absent, the exit code decides (0 = pass).
   */
  rewardFile?: string
  timeoutMs?: number
}

export interface OracleSolution {
  /** Files to write (string) or delete (`null`), repository-relative. Applied first. */
  files?: Readonly<Record<string, string | null>>
  /** Optional bash script run in the repository after `files` (Harbor `solution/solve.sh`). */
  shell?: string
}

export interface BenchmarkTask {
  /** Stable id, `<category>-<slug>`; used as the Harbor task directory name. */
  id: string
  title: string
  category: TaskCategory
  difficulty: TaskDifficulty
  tags: readonly string[]
  /** The instruction the agent receives, verbatim (Harbor `instruction.md`). */
  prompt: string
  /** Initial repository content, committed as the sandbox's first commit. */
  files: FileMap
  verifier: TaskVerifierSpec
  /** A verified reference solution: the task suite's own proof that the task is solvable. */
  oracleSolution: OracleSolution
  /** Wall-clock budget for the agent; the runner kills the attempt past it. */
  agentTimeoutMs?: number
  source?: 'tuff' | 'harbor' | 'terminal-bench'
}

export interface ExecOptions {
  cwd?: string
  env?: Readonly<Record<string, string | undefined>>
  timeoutMs?: number
  input?: string
  /** Bytes kept per stream; the rest is dropped (default 1 MiB). */
  maxOutputBytes?: number
}

export interface ExecResult {
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  timedOut: boolean
  durationMs: number
}

export interface DiffStats {
  filesChanged: number
  insertions: number
  deletions: number
  /** Repository-relative paths the agent changed (task fixture names, never user paths). */
  files: string[]
}

/**
 * What a harness adapter is handed for one trial. The repository is a fresh git checkout of the
 * task fixture; everything the adapter does must stay inside `repoDir`.
 */
export interface SandboxContext {
  readonly task: BenchmarkTask
  readonly repoDir: string
  readonly initialCommit: string
  exec: (command: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>
  readFile: (relativePath: string) => Promise<string>
  writeFile: (relativePath: string, content: string) => Promise<void>
  removeFile: (relativePath: string) => Promise<void>
  /** Resolves a repository-relative (or absolute in-repo) path; throws when it escapes the repo. */
  resolveInRepo: (path: string) => string
  /** Replaces sandbox/home paths so text can leave the sandbox without local paths. */
  redact: (text: string) => string
}

export interface VerifierResult {
  passed: boolean
  /** Harbor reward in [0, 1]; 1/0 for exit-code verifiers. */
  reward: number
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  /** First failing check lines from the verifier, path-redacted, at most 400 chars. */
  failureSummary?: string
}

/** One structural event of an agent run. Never text, arguments, outputs or paths. */
export interface TranscriptEvent {
  /** Milliseconds since the trial started. */
  tMs: number
  kind:
    | 'model_request'
    | 'first_token'
    | 'model_response'
    | 'tool_call'
    | 'tool_result'
    | 'final'
    | 'error'
  step?: number
  /** Tool name as the harness names it (`tuff_read_file`, `Bash`, `command_execution`, …). */
  tool?: string
  isError?: boolean
  /** Size of the tool result or response, in bytes. */
  bytes?: number
  promptTokens?: number
  completionTokens?: number
  cacheReadTokens?: number
}

export type HarnessRunStatus = 'completed' | 'failed' | 'timeout' | 'cancelled' | 'unavailable'

/** What an adapter reports about its own run. `passed` is deliberately not here. */
export interface HarnessRunResult {
  status: HarnessRunStatus
  /** Short machine-readable reason (`TIMEOUT`, `CLI_NOT_FOUND`, `EXIT_1`, …). */
  errorCode?: string
  wallClockMs: number
  ttftMs: number | null
  /** Host-side gap between one step's end (model reply or last tool result) and the next request. */
  stepGapsMs: number[]
  modelSteps: number
  toolCalls: number
  toolErrors: number
  /** Whole prompt, cache buckets included (Anthropic's three buckets are summed). */
  promptTokens: number
  completionTokens: number
  cacheReadTokens: number
  costUsd: number | null
  /** Largest context the harness sent in one request, in bytes, when the harness exposes it. */
  contextPeakBytes: number | null
  transcript: TranscriptEvent[]
  provider?: string
  model?: string
  /** Timings and tokens synthesized by a mock rather than measured. */
  simulated?: boolean
}

export interface HarnessTrialInput {
  task: BenchmarkTask
  sandbox: SandboxContext
  trial: number
  model?: string
  timeoutMs: number
  signal: AbortSignal
}

export interface HarnessAvailability {
  ok: boolean
  reason?: string
}

export interface HarnessAdapter {
  /** `mock:oracle-lean`, `tuff-pi`, `claude`, `codex`, `pi`, `omp`. */
  readonly id: string
  readonly label: string
  readonly kind: 'mock' | 'tuff-pi' | 'external-cli'
  available: () => Promise<HarnessAvailability>
  runTrial: (input: HarnessTrialInput) => Promise<HarnessRunResult>
}

export interface TrialTraceMetrics {
  harnessId: string
  taskId: string
  category: TaskCategory
  trial: number
  status: HarnessRunStatus
  errorCode?: string
  /** From the state-based verifier only. */
  passed: boolean
  reward: number
  wallClockMs: number
  ttftMs: number | null
  interStepGapP95Ms: number | null
  modelSteps: number
  toolCalls: number
  toolErrors: number
  promptTokens: number
  completionTokens: number
  cacheReadTokens: number
  /** cacheReadTokens / promptTokens; null when no prompt tokens were reported. */
  cacheHitRate: number | null
  costUsd: number | null
  contextPeakBytes: number | null
  diff: DiffStats
  verifier: Omit<VerifierResult, 'passed' | 'reward'>
  transcript: TranscriptEvent[]
  provider?: string
  model?: string
  simulated: boolean
}

export interface HarnessTax {
  baselineHarnessId: string
  /** costPerPass(h) / costPerPass(baseline). */
  costMultiplier: number | null
  /** (prompt + completion tokens per pass)(h) / same for the baseline. */
  tokenMultiplier: number | null
  /** median wall clock(h) / median wall clock(baseline). */
  timeMultiplier: number | null
  /** passAt1(h) - passAt1(baseline). */
  passDelta: number
}

export interface HarnessSummary {
  harnessId: string
  label: string
  kind: HarnessAdapter['kind']
  model?: string
  tasks: number
  trials: number
  passes: number
  /** k = trials per task. */
  k: number
  /** Mean over tasks of c/n. */
  passAt1: number
  /** Mean over tasks of the unbiased pass@k = 1 - C(n-c,k)/C(n,k). */
  passAtK: number
  /** Mean over tasks of the unbiased pass^k = C(c,k)/C(n,k): all k trials pass. */
  passPowK: number
  totalCostUsd: number | null
  /** Total cost / passes; null when nothing passed or cost is unknown. */
  costPerPassUsd: number | null
  avgCostPerTrialUsd: number | null
  medianWallClockMs: number
  p95WallClockMs: number
  medianTtftMs: number | null
  interStepGapP95Ms: number | null
  avgSteps: number
  avgToolCalls: number
  /** toolErrors / toolCalls. */
  toolErrorRate: number
  /** Σ cacheRead / Σ prompt tokens. */
  cacheHitRate: number | null
  avgPromptTokens: number
  avgCompletionTokens: number
  tokensPerPass: number | null
  /** Non-dominated on (maximize passAt1, minimize costPerPass). */
  paretoOptimal: boolean
  /** Non-dominated on (maximize passAt1, minimize medianWallClockMs). */
  paretoOptimalTime: boolean
  /** Harnesses that dominate this one on the cost frontier. */
  dominatedBy: string[]
  harnessTax: HarnessTax | null
  unavailableReason?: string
  simulated: boolean
}

export interface BenchmarkTaskInfo {
  id: string
  title: string
  category: TaskCategory
  difficulty: TaskDifficulty
}

export interface BenchmarkReport {
  schemaVersion: 1
  kind: 'tuff-agent-harness-benchmark'
  generatedAt: string
  config: {
    harnesses: string[]
    model?: string
    trials: number
    taskIds: string[]
    baselineHarnessId: string | null
  }
  environment: { node: string, platform: string, arch: string }
  tasks: BenchmarkTaskInfo[]
  trials: TrialTraceMetrics[]
  summaries: HarnessSummary[]
  /** taskId → harnessId → passes / trials. */
  perTask: Record<string, Record<string, { passes: number, trials: number }>>
  pareto: { cost: string[], time: string[] }
}

export interface RegressionFinding {
  harnessId: string
  metric: 'passAt1' | 'costPerPassUsd' | 'medianWallClockMs' | 'cacheHitRate' | 'toolErrorRate'
  baseline: number | null
  candidate: number | null
  delta: number | null
  regression: boolean
}

export interface ReportComparison {
  findings: RegressionFinding[]
  regressions: RegressionFinding[]
}
