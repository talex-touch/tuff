import type {
  BenchmarkTask,
  DiffStats,
  FileMap,
  HarnessRunStatus,
  OracleSolution,
  TaskCategory,
  TaskDifficulty,
  TranscriptEvent,
  TrialTraceMetrics,
} from '../types'
import { createHash } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { TASK_CATEGORIES } from '../types'

/**
 * Harbor (laude-institute/harbor) and legacy Terminal-Bench 2 interoperability adapter.
 *
 * Bridges Tuff's Layer 4 benchmark suite with Harbor's task directory layout (`task.toml`,
 * `instruction.md`, `environment/`, `solution/solve.sh`, `tests/test.sh`), legacy Terminal-Bench
 * tasks (`task.yaml`, `run-tests.sh`, `solution.sh`), ATIF trajectories (`ATIF-v1.8`), and Harbor
 * `result.json` trial results.
 *
 * Privacy: ATIF trajectories and Harbor trial results emitted here are strictly structural — they
 * never carry prompt text, model replies, tool arguments, tool outputs, or local host paths.
 */

const VALID_DIFFICULTIES: readonly TaskDifficulty[] = ['easy', 'medium', 'hard']
const VALID_STATUSES: readonly HarnessRunStatus[] = [
  'completed',
  'failed',
  'timeout',
  'cancelled',
  'unavailable',
]
const IGNORED_DIRS = new Set(['.git', 'node_modules'])
const IGNORED_FILES = new Set(['.DS_Store'])
const ENVIRONMENT_BUILD_FILES = new Set([
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
])
const LEGACY_NON_WORKSPACE_FILES = new Set([
  'task.yaml',
  'run-tests.sh',
  'solution.sh',
  'solution.yaml',
  ...ENVIRONMENT_BUILD_FILES,
])

// ---------------------------------------------------------------------------
// Minimal TOML parser & serializer (no external dependencies)
// ---------------------------------------------------------------------------

type TomlValue = string | number | boolean | TomlValue[] | TomlTable
export interface TomlTable { [key: string]: TomlValue }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatTomlKey(key: string): string {
  return /^[\w-]+$/.test(key) ? key : formatTomlString(key)
}

function formatTomlString(value: string): string {
  let out = '"'
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!
    const code = value.charCodeAt(i)
    if (ch === '\\')
      out += '\\\\'
    else if (ch === '"')
      out += '\\"'
    else if (ch === '\n')
      out += '\\n'
    else if (ch === '\r')
      out += '\\r'
    else if (ch === '\t')
      out += '\\t'
    else if (ch === '\b')
      out += '\\b'
    else if (ch === '\f')
      out += '\\f'
    else if (code < 0x20 || code === 0x7F)
      out += `\\u${code.toString(16).padStart(4, '0')}`
    else out += ch
  }
  return `${out}"`
}

function formatTomlValue(value: unknown): string {
  if (typeof value === 'string')
    return formatTomlString(value)
  if (typeof value === 'boolean')
    return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new Error(`Cannot serialize non-finite TOML number: ${value}`)
    return String(value)
  }
  if (Array.isArray(value)) {
    const items = value
      .filter(item => item !== undefined && item !== null)
      .map(item => formatTomlValue(item))
    return `[${items.join(', ')}]`
  }
  if (isPlainRecord(value)) {
    const pairs = Object.entries(value)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${formatTomlKey(k)} = ${formatTomlValue(v)}`)
    return `{ ${pairs.join(', ')} }`
  }
  throw new Error(`Unsupported TOML value type: ${typeof value}`)
}

function serializeTomlSection(
  table: Record<string, unknown>,
  path: readonly string[],
  blocks: string[],
): void {
  const scalarLines: string[] = []
  const subtables: Array<[string, Record<string, unknown>]> = []
  for (const [key, value] of Object.entries(table)) {
    if (value === undefined || value === null)
      continue
    if (isPlainRecord(value)) {
      subtables.push([key, value])
    }
    else {
      scalarLines.push(`${formatTomlKey(key)} = ${formatTomlValue(value)}`)
    }
  }
  if (path.length === 0) {
    if (scalarLines.length > 0)
      blocks.push(scalarLines.join('\n'))
  }
  else if (scalarLines.length > 0 || subtables.length === 0) {
    const header = `[${path.map(formatTomlKey).join('.')}]`
    blocks.push(scalarLines.length > 0 ? `${header}\n${scalarLines.join('\n')}` : header)
  }
  for (const [key, sub] of subtables) {
    serializeTomlSection(sub, [...path, key], blocks)
  }
}

/** Serializes a plain object hierarchy into valid TOML 1.0 text ending in a newline. */
export function serializeToml(doc: Record<string, unknown>): string {
  const blocks: string[] = []
  serializeTomlSection(doc, [], blocks)
  return blocks.length > 0 ? `${blocks.join('\n\n')}\n` : ''
}

class TomlParser {
  private readonly src: string
  private pos = 0

  constructor(input: string) {
    this.src = input.startsWith('\uFEFF') ? input.slice(1) : input
  }

  parse(): Record<string, unknown> {
    const root: Record<string, unknown> = {}
    let current = root
    while (true) {
      this.skipWsAndComments(true)
      if (this.eof())
        break
      const ch = this.peek()
      if (ch === '[') {
        if (this.src.startsWith('[[', this.pos)) {
          this.pos += 2
          const keys = this.parseKeyPath()
          this.skipInlineWs()
          if (!this.src.startsWith(']]', this.pos))
            this.fail('Expected ]] closing array table')
          this.pos += 2
          this.expectLineEnd()
          current = this.ensureArrayTable(root, keys)
        }
        else {
          this.pos += 1
          const keys = this.parseKeyPath()
          this.skipInlineWs()
          if (this.peek() !== ']')
            this.fail('Expected ] closing table header')
          this.pos += 1
          this.expectLineEnd()
          current = this.ensureTable(root, keys)
        }
        continue
      }
      const keys = this.parseKeyPath()
      this.skipInlineWs()
      if (this.peek() !== '=')
        this.fail('Expected = after key')
      this.pos += 1
      this.skipInlineWs()
      const value = this.parseValue()
      this.expectLineEnd()
      this.assignKeyPath(current, keys, value)
    }
    return root
  }

  private eof(): boolean {
    return this.pos >= this.src.length
  }

  private peek(offset = 0): string {
    return this.src[this.pos + offset] ?? ''
  }

  private fail(message: string): never {
    const before = this.src.slice(0, this.pos)
    const line = before.split('\n').length
    const col = this.pos - before.lastIndexOf('\n')
    throw new Error(`TOML parse error at ${line}:${col}: ${message}`)
  }

  private skipInlineWs(): void {
    while (!this.eof()) {
      const ch = this.peek()
      if (ch === ' ' || ch === '\t')
        this.pos += 1
      else break
    }
  }

  private skipWsAndComments(allowNewlines: boolean): void {
    while (!this.eof()) {
      const ch = this.peek()
      if (ch === ' ' || ch === '\t') {
        this.pos += 1
      }
      else if (allowNewlines && (ch === '\n' || ch === '\r')) {
        this.pos += 1
      }
      else if (ch === '#') {
        while (!this.eof() && this.peek() !== '\n') this.pos += 1
      }
      else {
        break
      }
    }
  }

  private expectLineEnd(): void {
    this.skipInlineWs()
    if (this.peek() === '#') {
      while (!this.eof() && this.peek() !== '\n') this.pos += 1
    }
    if (this.eof())
      return
    if (this.peek() === '\r')
      this.pos += 1
    if (this.peek() === '\n') {
      this.pos += 1
      return
    }
    this.fail(`Unexpected trailing character ${JSON.stringify(this.peek())}`)
  }

  private parseKeyPath(): string[] {
    const keys: string[] = []
    while (true) {
      this.skipInlineWs()
      keys.push(this.parseKeySegment())
      this.skipInlineWs()
      if (this.peek() === '.') {
        this.pos += 1
        continue
      }
      break
    }
    return keys
  }

  private parseKeySegment(): string {
    const ch = this.peek()
    if (ch === '"')
      return this.parseBasicString(false)
    if (ch === '\'')
      return this.parseLiteralString(false)
    const start = this.pos
    while (!this.eof() && /[\w-]/.test(this.peek())) this.pos += 1
    if (this.pos === start)
      this.fail(`Expected key, got ${JSON.stringify(ch)}`)
    return this.src.slice(start, this.pos)
  }

  private parseValue(): unknown {
    const ch = this.peek()
    if (ch === '"') {
      return this.src.startsWith('"""', this.pos)
        ? this.parseBasicString(true)
        : this.parseBasicString(false)
    }
    if (ch === '\'') {
      return this.src.startsWith('\'\'\'', this.pos)
        ? this.parseLiteralString(true)
        : this.parseLiteralString(false)
    }
    if (ch === '[')
      return this.parseArray()
    if (ch === '{')
      return this.parseInlineTable()
    return this.parseBareValue()
  }

  private parseBasicString(multiline: boolean): string {
    this.pos += multiline ? 3 : 1
    if (multiline) {
      if (this.peek() === '\r' && this.peek(1) === '\n')
        this.pos += 2
      else if (this.peek() === '\n')
        this.pos += 1
    }
    let out = ''
    while (!this.eof()) {
      const ch = this.peek()
      if (multiline && this.src.startsWith('"""', this.pos)) {
        let quotes = 0
        while (this.peek(quotes) === '"') quotes += 1
        if (quotes <= 5) {
          out += '"'.repeat(quotes - 3)
          this.pos += quotes
          return out
        }
      }
      if (!multiline && ch === '"') {
        this.pos += 1
        return out
      }
      if (!multiline && (ch === '\n' || ch === '\r'))
        this.fail('Unterminated basic string')
      if (ch === '\\') {
        this.pos += 1
        const esc = this.peek()
        if (multiline && (esc === ' ' || esc === '\t' || esc === '\r' || esc === '\n')) {
          while (!this.eof() && /[ \t\r\n]/.test(this.peek())) this.pos += 1
          continue
        }
        this.pos += 1
        if (esc === '"') {
          out += '"'
        }
        else if (esc === '\\') {
          out += '\\'
        }
        else if (esc === 'n') {
          out += '\n'
        }
        else if (esc === 'r') {
          out += '\r'
        }
        else if (esc === 't') {
          out += '\t'
        }
        else if (esc === 'b') {
          out += '\b'
        }
        else if (esc === 'f') {
          out += '\f'
        }
        else if (esc === 'u' || esc === 'U') {
          const len = esc === 'u' ? 4 : 8
          const hex = this.src.slice(this.pos, this.pos + len)
          if (!/^[0-9A-F]+$/i.test(hex) || hex.length !== len) {
            this.fail(`Invalid unicode escape \\${esc}${hex}`)
          }
          this.pos += len
          out += String.fromCodePoint(Number.parseInt(hex, 16))
        }
        else {
          this.fail(`Unknown escape \\${esc}`)
        }
      }
      else {
        out += ch
        this.pos += 1
      }
    }
    this.fail('Unterminated basic string')
  }

  private parseLiteralString(multiline: boolean): string {
    this.pos += multiline ? 3 : 1
    if (multiline) {
      if (this.peek() === '\r' && this.peek(1) === '\n')
        this.pos += 2
      else if (this.peek() === '\n')
        this.pos += 1
    }
    let out = ''
    while (!this.eof()) {
      const ch = this.peek()
      if (multiline && this.src.startsWith('\'\'\'', this.pos)) {
        let quotes = 0
        while (this.peek(quotes) === '\'') quotes += 1
        if (quotes <= 5) {
          out += '\''.repeat(quotes - 3)
          this.pos += quotes
          return out
        }
      }
      if (!multiline && ch === '\'') {
        this.pos += 1
        return out
      }
      if (!multiline && (ch === '\n' || ch === '\r'))
        this.fail('Unterminated literal string')
      out += ch
      this.pos += 1
    }
    this.fail('Unterminated literal string')
  }

  private parseArray(): unknown[] {
    this.pos += 1
    const items: unknown[] = []
    while (true) {
      this.skipWsAndComments(true)
      if (this.eof())
        this.fail('Unterminated array')
      if (this.peek() === ']') {
        this.pos += 1
        return items
      }
      items.push(this.parseValue())
      this.skipWsAndComments(true)
      const next = this.peek()
      if (next === ',') {
        this.pos += 1
        continue
      }
      if (next === ']') {
        this.pos += 1
        return items
      }
      this.fail(`Expected , or ] in array, got ${JSON.stringify(next)}`)
    }
  }

  private parseInlineTable(): Record<string, unknown> {
    this.pos += 1
    const table: Record<string, unknown> = {}
    this.skipInlineWs()
    if (this.peek() === '}') {
      this.pos += 1
      return table
    }
    while (true) {
      const keys = this.parseKeyPath()
      this.skipInlineWs()
      if (this.peek() !== '=')
        this.fail('Expected = in inline table')
      this.pos += 1
      this.skipInlineWs()
      const value = this.parseValue()
      this.assignKeyPath(table, keys, value)
      this.skipInlineWs()
      const next = this.peek()
      if (next === ',') {
        this.pos += 1
        this.skipInlineWs()
        continue
      }
      if (next === '}') {
        this.pos += 1
        return table
      }
      this.fail(`Expected , or } in inline table, got ${JSON.stringify(next)}`)
    }
  }

  private parseBareValue(): unknown {
    const start = this.pos
    while (!this.eof()) {
      const ch = this.peek()
      if (ch === '\n' || ch === '\r' || ch === '#' || ch === ',' || ch === ']' || ch === '}')
        break
      this.pos += 1
    }
    const raw = this.src.slice(start, this.pos).trim()
    if (!raw)
      this.fail('Expected value')
    if (raw === 'true')
      return true
    if (raw === 'false')
      return false
    const clean = raw.replace(/_/g, '')
    if (/^[+-]?0x[0-9a-f]+$/i.test(clean))
      return Number.parseInt(clean, 16)
    if (/^[+-]?0o[0-7]+$/i.test(clean))
      return Number.parseInt(clean.replace(/0o/i, ''), 8)
    if (/^[+-]?0b[01]+$/i.test(clean))
      return Number.parseInt(clean.replace(/0b/i, ''), 2)
    if (/^[+-]?\d+$/.test(clean))
      return Number(clean)
    if (/^[+-]?(?:\d+\.\d*|\d*\.\d+|\d+)(?:e[+-]?\d+)?$/i.test(clean))
      return Number(clean)
    if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(raw)) {
      return raw
    }
    this.fail(`Invalid TOML value ${JSON.stringify(raw)}`)
  }

  private ensureTable(root: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    let node: Record<string, unknown> = root
    for (const key of keys) {
      const existing = node[key]
      if (existing === undefined) {
        const next: Record<string, unknown> = {}
        node[key] = next
        node = next
      }
      else if (Array.isArray(existing) && existing.length > 0 && isPlainRecord(existing[existing.length - 1])) {
        node = existing[existing.length - 1] as Record<string, unknown>
      }
      else if (isPlainRecord(existing)) {
        node = existing
      }
      else {
        this.fail(`Key ${JSON.stringify(key)} is not a table`)
      }
    }
    return node
  }

  private ensureArrayTable(root: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    const parent = this.ensureTable(root, keys.slice(0, -1))
    const last = keys[keys.length - 1]!
    const existing = parent[last]
    const entry: Record<string, unknown> = {}
    if (existing === undefined) {
      parent[last] = [entry]
    }
    else if (Array.isArray(existing)) {
      existing.push(entry)
    }
    else {
      this.fail(`Key ${JSON.stringify(last)} is not an array of tables`)
    }
    return entry
  }

  private assignKeyPath(target: Record<string, unknown>, keys: readonly string[], value: unknown): void {
    const parent = this.ensureTable(target, keys.slice(0, -1))
    parent[keys[keys.length - 1]!] = value
  }
}

/** Parses a TOML 1.0 document (tables, dotted keys, arrays, strings, numbers, booleans). */
export function parseToml(text: string): Record<string, unknown> {
  return new TomlParser(text).parse()
}

// ---------------------------------------------------------------------------
// Shell / filesystem helpers
// ---------------------------------------------------------------------------

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, '\'"\'"\'')}'`
}

function renderShellCommandArg(arg: string): string {
  const parts = arg.split(/(\{(?:verifierDir|repo|logsDir)\})/g)
  const rendered: string[] = []
  for (const part of parts) {
    if (!part)
      continue
    if (part === '{verifierDir}')
      rendered.push('"$TESTS_DIR"')
    else if (part === '{repo}')
      rendered.push('"$REPO"')
    else if (part === '{logsDir}')
      rendered.push('"$LOGS"')
    else rendered.push(shellQuote(part))
  }
  return rendered.length > 0 ? rendered.join('') : '\'\''
}

function pickHeredocDelimiter(content: string): string {
  let candidate = '__TUFF_ORACLE_EOF__'
  let counter = 1
  const lines = new Set(content.split(/\r?\n/))
  while (lines.has(candidate)) {
    candidate = `__TUFF_ORACLE_EOF_${counter++}__`
  }
  return candidate
}

function assertSafeRelativePath(relPath: string): void {
  if (!relPath || isAbsolute(relPath) || relPath.split(/[\\/]/).includes('..')) {
    throw new Error(`Path must be relative and stay inside the target directory: ${JSON.stringify(relPath)}`)
  }
}

function assertSafeTaskId(taskId: string): void {
  if (!taskId || taskId === '.' || taskId === '..' || /[\\/]/.test(taskId)) {
    throw new Error(`Invalid task id for directory export: ${JSON.stringify(taskId)}`)
  }
}

async function pathKind(target: string): Promise<'file' | 'dir' | null> {
  try {
    const info = await stat(target)
    if (info.isDirectory())
      return 'dir'
    if (info.isFile())
      return 'file'
    return null
  }
  catch {
    return null
  }
}

async function writeTree(root: string, files: FileMap): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    assertSafeRelativePath(relPath)
    const target = join(root, relPath)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content, 'utf8')
  }
}

async function readTree(
  root: string,
  options: {
    prefix?: string
    skipTopLevelFiles?: ReadonlySet<string>
    skipTopLevelDirs?: ReadonlySet<string>
  } = {},
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const walk = async (dir: string, relDir: string, depth: number): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name))
          continue
        if (depth === 0 && options.skipTopLevelDirs?.has(entry.name))
          continue
        const nextRel = relDir ? posix.join(relDir, entry.name) : entry.name
        await walk(join(dir, entry.name), nextRel, depth + 1)
      }
      else if (entry.isFile()) {
        if (IGNORED_FILES.has(entry.name))
          continue
        if (depth === 0 && options.skipTopLevelFiles?.has(entry.name))
          continue
        if (depth === 0 && entry.name.startsWith('Dockerfile.'))
          continue
        const rel = relDir ? posix.join(relDir, entry.name) : entry.name
        const key = options.prefix ? posix.join(options.prefix, rel) : rel
        out[key] = await readFile(join(dir, entry.name), 'utf8')
      }
    }
  }
  await walk(root, '', 0)
  return out
}

function normalizeCategory(value: unknown): TaskCategory {
  if (typeof value === 'string') {
    const candidate = value.trim().toLowerCase() as TaskCategory
    if (TASK_CATEGORIES.includes(candidate))
      return candidate
  }
  return 'tooling'
}

function normalizeDifficulty(value: unknown): TaskDifficulty {
  if (typeof value === 'string') {
    const candidate = value.trim().toLowerCase() as TaskDifficulty
    if (VALID_DIFFICULTIES.includes(candidate))
      return candidate
  }
  return 'medium'
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value))
    return []
  return value.filter((item): item is string => typeof item === 'string')
}

function buildDockerfile(taskId: string): string {
  return [
    'FROM node:24-bookworm-slim',
    '',
    'RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \\',
    '  && rm -rf /var/lib/apt/lists/*',
    '',
    'WORKDIR /app',
    'COPY workspace/ /app/',
    '',
    'RUN git init --quiet \\',
    '  && git config user.name "Tuff Harness Bench" \\',
    '  && git config user.email "bench@tuff.invalid" \\',
    '  && git add -A \\',
    `  && git commit --quiet --no-verify -m ${JSON.stringify(`fixture: ${taskId}`)}`,
    '',
  ].join('\n')
}

function buildSolveScript(oracle: OracleSolution): string {
  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `cd "\${TUFF_BENCH_REPO:-/app}"`,
    '',
  ]
  for (const [relPath, content] of Object.entries(oracle.files ?? {})) {
    assertSafeRelativePath(relPath)
    if (content === null) {
      lines.push(`rm -rf -- ${shellQuote(relPath)}`)
      continue
    }
    const parent = posix.dirname(relPath)
    if (parent && parent !== '.') {
      lines.push(`mkdir -p -- ${shellQuote(parent)}`)
    }
    if (content.length === 0) {
      lines.push(`: > ${shellQuote(relPath)}`)
    }
    else if (content.endsWith('\n')) {
      const delim = pickHeredocDelimiter(content)
      lines.push(`cat <<'${delim}' > ${shellQuote(relPath)}`)
      lines.push(content.slice(0, -1))
      lines.push(delim)
    }
    else {
      lines.push(`printf '%s' ${shellQuote(content)} > ${shellQuote(relPath)}`)
    }
  }
  if (oracle.shell) {
    lines.push('')
    lines.push(oracle.shell.replace(/\n+$/, ''))
  }
  lines.push('')
  return lines.join('\n')
}

function buildTestScript(task: BenchmarkTask): string {
  const renderedCommand = task.verifier.command.map((arg, index) =>
    index === 0 && arg === 'node' ? 'node' : renderShellCommandArg(arg),
  )
  if (renderedCommand.length === 0) {
    throw new Error(`Task ${task.id} has an empty verifier command`)
  }
  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -uo pipefail',
    `TESTS_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"`,
    `REPO="\${TUFF_BENCH_REPO:-/app}"`,
    `LOGS="\${HARBOR_VERIFIER_LOGS_DIR:-/logs/verifier}"`,
    'mkdir -p "$LOGS"',
    'export TUFF_BENCH_REPO="$REPO"',
    'export HARBOR_VERIFIER_LOGS_DIR="$LOGS"',
    'export NODE_NO_WARNINGS=1',
    '',
    'set +e',
    renderedCommand.join(' '),
    'EXIT_CODE=$?',
    'set -e',
    '',
  ]
  if (task.verifier.rewardFile && task.verifier.rewardFile !== 'reward.txt') {
    const customReward = shellQuote(task.verifier.rewardFile)
    lines.push(`if [ -f "$LOGS/"${customReward} ] && [ ! -f "$LOGS/reward.txt" ]; then`)
    lines.push(`  cp -- "$LOGS/"${customReward} "$LOGS/reward.txt"`)
    lines.push('fi')
  }
  lines.push(
    'if [ ! -f "$LOGS/reward.txt" ]; then',
    '  if [ "$EXIT_CODE" -eq 0 ]; then',
    '    echo 1 > "$LOGS/reward.txt"',
    '  else',
    '    echo 0 > "$LOGS/reward.txt"',
    '  fi',
    'fi',
    'exit "$EXIT_CODE"',
    '',
  )
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Export & Import
// ---------------------------------------------------------------------------

/**
 * Exports tasks in Harbor directory layout (`<outDir>/<task.id>/`).
 * Returns the list of written task directory paths.
 */
export async function exportHarborTasks(
  tasks: readonly BenchmarkTask[],
  outDir: string,
): Promise<string[]> {
  await mkdir(outDir, { recursive: true })
  const written: string[] = []
  for (const task of tasks) {
    assertSafeTaskId(task.id)
    const taskDir = join(outDir, task.id)
    await rm(taskDir, { recursive: true, force: true })
    await mkdir(taskDir, { recursive: true })

    await writeFile(join(taskDir, 'instruction.md'), task.prompt, 'utf8')

    const tomlDoc: Record<string, unknown> = {
      version: '1.0',
      metadata: {
        author_name: 'tuff-agent-harness-benchmark',
        difficulty: task.difficulty,
        category: task.category,
        tags: [...task.tags],
        tuff_task_id: task.id,
        title: task.title,
      },
      verifier: {
        timeout_sec: (task.verifier.timeoutMs ?? 60_000) / 1000,
      },
      agent: {
        timeout_sec: (task.agentTimeoutMs ?? 300_000) / 1000,
      },
      environment: {
        build_timeout_sec: 600,
        cpus: 1,
        memory_mb: 2048,
        storage_mb: 4096,
      },
    }
    await writeFile(join(taskDir, 'task.toml'), serializeToml(tomlDoc), 'utf8')

    const envDir = join(taskDir, 'environment')
    await mkdir(join(envDir, 'workspace'), { recursive: true })
    await writeFile(join(envDir, 'Dockerfile'), buildDockerfile(task.id), 'utf8')
    await writeTree(join(envDir, 'workspace'), task.files)

    const solutionDir = join(taskDir, 'solution')
    await mkdir(solutionDir, { recursive: true })
    const solvePath = join(solutionDir, 'solve.sh')
    await writeFile(solvePath, buildSolveScript(task.oracleSolution), 'utf8')
    await chmod(solvePath, 0o755)

    const testsDir = join(taskDir, 'tests')
    await mkdir(testsDir, { recursive: true })
    await writeTree(testsDir, task.verifier.files)

    const testShPath = join(testsDir, 'test.sh')
    const alreadyRunsTestSh
      = Object.prototype.hasOwnProperty.call(task.verifier.files, 'test.sh')
        && task.verifier.command.some(arg => arg === '{verifierDir}/test.sh' || arg === 'test.sh')
    if (!alreadyRunsTestSh) {
      await writeFile(testShPath, buildTestScript(task), 'utf8')
    }
    await chmod(testShPath, 0o755)

    written.push(taskDir)
  }
  return written
}

async function importSingleHarborTask(taskDir: string): Promise<BenchmarkTask> {
  const parsed = parseToml(await readFile(join(taskDir, 'task.toml'), 'utf8'))
  const metadata = isPlainRecord(parsed.metadata) ? parsed.metadata : {}
  const verifierCfg = isPlainRecord(parsed.verifier) ? parsed.verifier : {}
  const agentCfg = isPlainRecord(parsed.agent) ? parsed.agent : {}

  const prompt = await readFile(join(taskDir, 'instruction.md'), 'utf8')
  const id
    = typeof metadata.tuff_task_id === 'string' && metadata.tuff_task_id.trim()
      ? metadata.tuff_task_id.trim()
      : basename(taskDir)
  const title
    = typeof metadata.title === 'string' && metadata.title.trim() ? metadata.title.trim() : id

  let files: Record<string, string> = {}
  const envWorkspace = join(taskDir, 'environment', 'workspace')
  const envDir = join(taskDir, 'environment')
  if ((await pathKind(envWorkspace)) === 'dir') {
    files = await readTree(envWorkspace)
  }
  else if ((await pathKind(envDir)) === 'dir') {
    files = await readTree(envDir, { skipTopLevelFiles: ENVIRONMENT_BUILD_FILES })
  }

  const testsDir = join(taskDir, 'tests')
  const verifierFiles = (await pathKind(testsDir)) === 'dir' ? await readTree(testsDir) : {}
  if (!Object.prototype.hasOwnProperty.call(verifierFiles, 'test.sh')) {
    throw new Error(`Harbor task ${id} is missing tests/test.sh`)
  }

  const solvePath = join(taskDir, 'solution', 'solve.sh')
  const oracleSolution: OracleSolution
    = (await pathKind(solvePath)) === 'file' ? { shell: await readFile(solvePath, 'utf8') } : {}

  const verifierTimeoutMs
    = typeof verifierCfg.timeout_sec === 'number' && Number.isFinite(verifierCfg.timeout_sec)
      ? Math.round(verifierCfg.timeout_sec * 1000)
      : 60_000
  const agentTimeoutMs
    = typeof agentCfg.timeout_sec === 'number' && Number.isFinite(agentCfg.timeout_sec)
      ? Math.round(agentCfg.timeout_sec * 1000)
      : undefined

  return {
    id,
    title,
    category: normalizeCategory(metadata.category),
    difficulty: normalizeDifficulty(metadata.difficulty),
    tags: normalizeTags(metadata.tags),
    prompt,
    files,
    verifier: {
      files: verifierFiles,
      command: ['bash', '{verifierDir}/test.sh'],
      rewardFile: 'reward.txt',
      timeoutMs: verifierTimeoutMs,
    },
    oracleSolution,
    ...(agentTimeoutMs !== undefined ? { agentTimeoutMs } : {}),
    source: 'harbor',
  }
}

async function importSingleTerminalBenchTask(taskDir: string): Promise<BenchmarkTask> {
  const rawYaml = await readFile(join(taskDir, 'task.yaml'), 'utf8')
  const parsed = parseYaml(rawYaml)
  const doc = isPlainRecord(parsed) ? parsed : {}
  const prompt = typeof doc.instruction === 'string' ? doc.instruction : ''
  if (!prompt) {
    throw new Error(`Terminal-Bench task in ${basename(taskDir)} is missing instruction in task.yaml`)
  }
  const id = typeof doc.id === 'string' && doc.id.trim() ? doc.id.trim() : basename(taskDir)
  const title = typeof doc.title === 'string' && doc.title.trim() ? doc.title.trim() : id

  let files: Record<string, string> = {}
  const workspaceCandidates = [
    join(taskDir, 'workspace'),
    join(taskDir, 'environment', 'workspace'),
    join(taskDir, 'files'),
  ]
  let foundWorkspace = false
  for (const candidate of workspaceCandidates) {
    if ((await pathKind(candidate)) === 'dir') {
      files = await readTree(candidate)
      foundWorkspace = true
      break
    }
  }
  if (!foundWorkspace) {
    files = await readTree(taskDir, {
      skipTopLevelFiles: LEGACY_NON_WORKSPACE_FILES,
      skipTopLevelDirs: new Set(['tests', 'solution', 'environment']),
    })
  }

  const verifierFiles: Record<string, string> = {}
  const runTestsPath = join(taskDir, 'run-tests.sh')
  if ((await pathKind(runTestsPath)) !== 'file') {
    throw new Error(`Terminal-Bench task ${id} is missing run-tests.sh`)
  }
  verifierFiles['run-tests.sh'] = await readFile(runTestsPath, 'utf8')
  const testsDir = join(taskDir, 'tests')
  if ((await pathKind(testsDir)) === 'dir') {
    Object.assign(verifierFiles, await readTree(testsDir, { prefix: 'tests' }))
  }

  let oracleSolution: OracleSolution = {}
  const legacySolve = join(taskDir, 'solution.sh')
  const nestedSolve = join(taskDir, 'solution', 'solve.sh')
  if ((await pathKind(legacySolve)) === 'file') {
    oracleSolution = { shell: await readFile(legacySolve, 'utf8') }
  }
  else if ((await pathKind(nestedSolve)) === 'file') {
    oracleSolution = { shell: await readFile(nestedSolve, 'utf8') }
  }

  const verifierTimeoutMs
    = typeof doc.max_test_timeout_sec === 'number' && Number.isFinite(doc.max_test_timeout_sec)
      ? Math.round(doc.max_test_timeout_sec * 1000)
      : 60_000
  const agentTimeoutMs
    = typeof doc.max_agent_timeout_sec === 'number' && Number.isFinite(doc.max_agent_timeout_sec)
      ? Math.round(doc.max_agent_timeout_sec * 1000)
      : undefined

  return {
    id,
    title,
    category: normalizeCategory(doc.category),
    difficulty: normalizeDifficulty(doc.difficulty),
    tags: normalizeTags(doc.tags),
    prompt,
    files,
    verifier: {
      files: verifierFiles,
      command: ['env', 'TEST_DIR={verifierDir}/tests', 'bash', '{verifierDir}/run-tests.sh'],
      timeoutMs: verifierTimeoutMs,
    },
    oracleSolution,
    ...(agentTimeoutMs !== undefined ? { agentTimeoutMs } : {}),
    source: 'terminal-bench',
  }
}

/**
 * Imports one Harbor (`task.toml`) or legacy Terminal-Bench (`task.yaml`) task directory, or every
 * task directory directly inside a parent directory (sorted by directory name).
 */
export async function importHarborTasks(dir: string): Promise<BenchmarkTask[]> {
  if ((await pathKind(dir)) !== 'dir') {
    throw new Error(`Harbor task directory does not exist: ${dir}`)
  }
  if ((await pathKind(join(dir, 'task.toml'))) === 'file') {
    return [await importSingleHarborTask(dir)]
  }
  if ((await pathKind(join(dir, 'task.yaml'))) === 'file') {
    return [await importSingleTerminalBenchTask(dir)]
  }
  const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )
  const tasks: BenchmarkTask[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name))
      continue
    const childDir = join(dir, entry.name)
    if ((await pathKind(join(childDir, 'task.toml'))) === 'file') {
      tasks.push(await importSingleHarborTask(childDir))
    }
    else if ((await pathKind(join(childDir, 'task.yaml'))) === 'file') {
      tasks.push(await importSingleTerminalBenchTask(childDir))
    }
  }
  if (tasks.length === 0) {
    throw new Error(`No Harbor (task.toml) or Terminal-Bench (task.yaml) tasks found in ${dir}`)
  }
  return tasks
}

// ---------------------------------------------------------------------------
// ATIF Trajectory conversion (harbor/models/trajectories, ATIF-v1.8)
// ---------------------------------------------------------------------------

export interface AtifAgent {
  name: string
  version: string
  model_name?: string
  extra?: Record<string, unknown>
}

export interface AtifToolCall {
  tool_call_id: string
  function_name: string
  arguments: Record<string, unknown>
  extra?: Record<string, unknown>
}

export interface AtifObservationResult {
  source_call_id?: string
  content: string
  extra?: Record<string, unknown>
}

export interface AtifObservation {
  results: AtifObservationResult[]
}

export interface AtifStepMetrics {
  prompt_tokens?: number
  completion_tokens?: number
  cached_tokens?: number
  cost_usd?: number
  extra?: Record<string, unknown>
}

export interface AtifStep {
  step_id: number
  timestamp?: string
  source: 'system' | 'user' | 'agent'
  model_name?: string
  message: string
  tool_calls?: AtifToolCall[]
  observation?: AtifObservation
  metrics?: AtifStepMetrics
  extra?: Record<string, unknown>
}

export interface AtifFinalMetrics {
  total_prompt_tokens: number
  total_completion_tokens: number
  total_cached_tokens: number
  total_cost_usd: number | null
  total_steps: number
  extra?: Record<string, unknown>
}

export interface AtifTrajectory {
  schema_version: 'ATIF-v1.8'
  session_id: string
  agent: AtifAgent
  steps: AtifStep[]
  notes?: string
  final_metrics: AtifFinalMetrics
  extra?: Record<string, unknown>
}

export interface AtifTrajectoryOptions {
  sessionId?: string
  agentName?: string
  agentVersion?: string
  modelName?: string
  startedAt?: Date | string
}

function toTimestamp(baseMs: number | null, offsetMs: number): string | undefined {
  if (baseMs === null)
    return undefined
  return new Date(baseMs + Math.max(0, Math.round(offsetMs))).toISOString()
}

/**
 * Converts a privacy-preserving Tuff {@link TrialTraceMetrics} into an ATIF-v1.8 trajectory object.
 * Messages and tool arguments/outputs remain empty (structural-only) to preserve privacy.
 */
export function toAtifTrajectory(
  trial: TrialTraceMetrics,
  options: AtifTrajectoryOptions = {},
): AtifTrajectory {
  const startedAtMs
    = options.startedAt !== undefined
      ? (options.startedAt instanceof Date ? options.startedAt : new Date(options.startedAt)).getTime()
      : null
  const validStartMs = startedAtMs !== null && Number.isFinite(startedAtMs) ? startedAtMs : null

  // Group transcript events by step index (preserving chronological appearance order).
  const stepOrder: number[] = []
  const byStep = new Map<number, TranscriptEvent[]>()
  let implicitStep = 0
  for (const event of trial.transcript) {
    let key: number
    if (event.step !== undefined && Number.isFinite(event.step)) {
      key = event.step
    }
    else if (event.kind === 'model_request' || implicitStep === 0) {
      implicitStep += 1
      key = implicitStep
    }
    else {
      key = implicitStep
    }
    let bucket = byStep.get(key)
    if (!bucket) {
      bucket = []
      byStep.set(key, bucket)
      stepOrder.push(key)
    }
    bucket.push(event)
  }

  const modelName = options.modelName ?? trial.model
  const steps: AtifStep[] = []
  for (const rawStep of stepOrder) {
    const events = byStep.get(rawStep) ?? []
    const stepId = steps.length + 1
    const firstT = events[0]?.tMs ?? 0
    const lastT = events[events.length - 1]?.tMs ?? firstT

    const toolCalls: AtifToolCall[] = []
    const pendingCallIds: string[] = []
    const results: AtifObservationResult[] = []
    let promptTokens = 0
    let completionTokens = 0
    let cachedTokens = 0
    let hasTokens = false
    let responseBytes: number | undefined
    let hasError = false

    for (const ev of events) {
      if (ev.kind === 'model_response') {
        if (ev.promptTokens !== undefined) {
          promptTokens += ev.promptTokens
          hasTokens = true
        }
        if (ev.completionTokens !== undefined) {
          completionTokens += ev.completionTokens
          hasTokens = true
        }
        if (ev.cacheReadTokens !== undefined) {
          cachedTokens += ev.cacheReadTokens
          hasTokens = true
        }
        if (ev.bytes !== undefined)
          responseBytes = (responseBytes ?? 0) + ev.bytes
      }
      else if (ev.kind === 'tool_call') {
        const callId = `call_${stepId}_${toolCalls.length + 1}`
        toolCalls.push({
          tool_call_id: callId,
          function_name: ev.tool ?? 'tool',
          arguments: {},
          extra: { t_ms: ev.tMs },
        })
        pendingCallIds.push(callId)
      }
      else if (ev.kind === 'tool_result') {
        const sourceCallId = pendingCallIds.shift()
        results.push({
          ...(sourceCallId ? { source_call_id: sourceCallId } : {}),
          content: '',
          extra: {
            t_ms: ev.tMs,
            ...(ev.tool ? { tool: ev.tool } : {}),
            is_error: Boolean(ev.isError),
            ...(ev.bytes !== undefined ? { bytes: ev.bytes } : {}),
          },
        })
      }
      else if (ev.kind === 'error') {
        hasError = true
      }
    }

    const timestamp = toTimestamp(validStartMs, firstT)
    const stepObj: AtifStep = {
      step_id: stepId,
      ...(timestamp ? { timestamp } : {}),
      source: 'agent',
      ...(modelName ? { model_name: modelName } : {}),
      message: '',
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      ...(results.length > 0 ? { observation: { results } } : {}),
      ...(hasTokens
        ? {
            metrics: {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              cached_tokens: cachedTokens,
            },
          }
        : {}),
      extra: {
        t_start_ms: firstT,
        t_end_ms: lastT,
        ...(responseBytes !== undefined ? { response_bytes: responseBytes } : {}),
        ...(hasError ? { error: true } : {}),
      },
    }
    steps.push(stepObj)
  }

  // ATIF requires at least one step.
  if (steps.length === 0) {
    const timestamp = toTimestamp(validStartMs, 0)
    steps.push({
      step_id: 1,
      ...(timestamp ? { timestamp } : {}),
      source: 'agent',
      ...(modelName ? { model_name: modelName } : {}),
      message: '',
      extra: {
        status: trial.status,
        ...(trial.errorCode ? { error_code: trial.errorCode } : {}),
      },
    })
  }

  const notes
    = trial.modelSteps > 0 && trial.modelSteps !== steps.length
      ? `Structural trajectory with ${steps.length} grouped step(s); trial reported ${trial.modelSteps} model step(s).`
      : undefined

  return {
    schema_version: 'ATIF-v1.8',
    session_id: options.sessionId ?? `${trial.harnessId}:${trial.taskId}:t${trial.trial}`,
    agent: {
      name: options.agentName ?? trial.harnessId,
      version: options.agentVersion ?? '1.0.0',
      ...(modelName ? { model_name: modelName } : {}),
      ...(trial.provider ? { extra: { provider: trial.provider } } : {}),
    },
    steps,
    ...(notes ? { notes } : {}),
    final_metrics: {
      total_prompt_tokens: trial.promptTokens,
      total_completion_tokens: trial.completionTokens,
      total_cached_tokens: trial.cacheReadTokens,
      total_cost_usd: trial.costUsd,
      total_steps: steps.length,
      extra: {
        wall_clock_ms: trial.wallClockMs,
        ttft_ms: trial.ttftMs,
        inter_step_gap_p95_ms: trial.interStepGapP95Ms,
        tool_calls: trial.toolCalls,
        tool_errors: trial.toolErrors,
        cache_hit_rate: trial.cacheHitRate,
      },
    },
    extra: {
      harness_id: trial.harnessId,
      task_id: trial.taskId,
      category: trial.category,
      trial: trial.trial,
      status: trial.status,
      ...(trial.errorCode ? { error_code: trial.errorCode } : {}),
      passed: trial.passed,
      reward: trial.reward,
      simulated: trial.simulated,
      privacy: 'structural-only',
    },
  }
}

// ---------------------------------------------------------------------------
// Harbor TrialResult (result.json) conversion
// ---------------------------------------------------------------------------

export interface HarborTimingInfo {
  started_at: string | null
  finished_at: string | null
}

export interface HarborModelInfo {
  name: string
  provider: string | null
}

export interface HarborAgentInfo {
  name: string
  version: string
  model_info: HarborModelInfo | null
}

export interface HarborAgentResult {
  n_input_tokens: number | null
  n_cache_tokens: number | null
  n_output_tokens: number | null
  cost_usd: number | null
  metadata: Record<string, unknown> | null
}

export interface HarborVerifierResult {
  rewards: Record<string, number> | null
}

export interface HarborExceptionInfo {
  exception_type: string
  exception_message: string
  exception_traceback: string
  occurred_at: string
}

export interface HarborTrialResult {
  schema_version: 1
  id: string
  task_name: string
  trial_name: string
  trial_uri: string
  task_id: { path: string }
  source: string | null
  task_checksum: string
  config: {
    task: { path: string }
    agent: { name: string, model_name: string | null }
  }
  agent_info: HarborAgentInfo
  agent_result: HarborAgentResult | null
  verifier_result: HarborVerifierResult | null
  exception_info: HarborExceptionInfo | null
  started_at: string | null
  finished_at: string | null
  agent_execution: HarborTimingInfo | null
  verifier: HarborTimingInfo | null
}

export interface HarborTrialResultOptions {
  startedAt?: Date | string
  agentVersion?: string
}

function deterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function taskChecksum(task: Pick<BenchmarkTask, 'id' | 'title' | 'category' | 'difficulty'>): string {
  return createHash('sha256')
    .update(JSON.stringify([task.id, task.title, task.category, task.difficulty]))
    .digest('hex')
}

/** Converts a Tuff {@link TrialTraceMetrics} into Harbor's `result.json` (`TrialResult`) shape. */
export function toHarborTrialResult(
  trial: TrialTraceMetrics,
  task: Pick<BenchmarkTask, 'id' | 'title' | 'category' | 'difficulty'> & { source?: BenchmarkTask['source'] },
  options: HarborTrialResultOptions = {},
): HarborTrialResult {
  const startDate
    = options.startedAt !== undefined
      ? options.startedAt instanceof Date
        ? options.startedAt
        : new Date(options.startedAt)
      : new Date(0)
  const startMs = Number.isFinite(startDate.getTime()) ? startDate.getTime() : 0
  const agentEndMs = startMs + Math.max(0, Math.round(trial.wallClockMs))
  const verifierEndMs = agentEndMs + Math.max(0, Math.round(trial.verifier.durationMs))
  const startIso = new Date(startMs).toISOString()
  const agentEndIso = new Date(agentEndMs).toISOString()
  const verifierEndIso = new Date(verifierEndMs).toISOString()
  const trialName = `${task.id}__${trial.harnessId}__t${trial.trial}`

  const exceptionInfo: HarborExceptionInfo | null
    = trial.status !== 'completed'
      ? {
          exception_type: trial.errorCode ?? trial.status.toUpperCase(),
          exception_message: trial.errorCode ?? trial.status,
          exception_traceback: '',
          occurred_at: agentEndIso,
        }
      : null

  return {
    schema_version: 1,
    id: deterministicUuid(`${trial.harnessId}:${task.id}:${trial.trial}`),
    task_name: task.id,
    trial_name: trialName,
    trial_uri: `tuff://trials/${trialName}`,
    task_id: { path: task.id },
    source: task.source ?? 'tuff',
    task_checksum: taskChecksum(task),
    config: {
      task: { path: task.id },
      agent: { name: trial.harnessId, model_name: trial.model ?? null },
    },
    agent_info: {
      name: trial.harnessId,
      version: options.agentVersion ?? '1.0.0',
      model_info: trial.model ? { name: trial.model, provider: trial.provider ?? null } : null,
    },
    agent_result: {
      n_input_tokens: trial.promptTokens,
      n_cache_tokens: trial.cacheReadTokens,
      n_output_tokens: trial.completionTokens,
      cost_usd: trial.costUsd,
      metadata: {
        category: trial.category,
        trial: trial.trial,
        status: trial.status,
        ...(trial.errorCode ? { error_code: trial.errorCode } : {}),
        wall_clock_ms: trial.wallClockMs,
        ttft_ms: trial.ttftMs,
        inter_step_gap_p95_ms: trial.interStepGapP95Ms,
        model_steps: trial.modelSteps,
        tool_calls: trial.toolCalls,
        tool_errors: trial.toolErrors,
        context_peak_bytes: trial.contextPeakBytes,
        diff: trial.diff,
        verifier: trial.verifier,
        simulated: trial.simulated,
      },
    },
    verifier_result: {
      rewards: { reward: trial.reward },
    },
    exception_info: exceptionInfo,
    started_at: startIso,
    finished_at: verifierEndIso,
    agent_execution: { started_at: startIso, finished_at: agentEndIso },
    verifier: { started_at: agentEndIso, finished_at: verifierEndIso },
  }
}

function timingDurationMs(timing: HarborTimingInfo | null | undefined): number | null {
  if (!timing?.started_at || !timing?.finished_at)
    return null
  const delta = Date.parse(timing.finished_at) - Date.parse(timing.started_at)
  return Number.isFinite(delta) && delta >= 0 ? delta : null
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function parseDiffStats(value: unknown): DiffStats {
  if (!isPlainRecord(value))
    return { filesChanged: 0, insertions: 0, deletions: 0, files: [] }
  const files = Array.isArray(value.files)
    ? value.files.filter((item): item is string => typeof item === 'string')
    : []
  return {
    filesChanged: finiteOrZero(value.filesChanged),
    insertions: finiteOrZero(value.insertions),
    deletions: finiteOrZero(value.deletions),
    files,
  }
}

function inferStatus(
  metaStatus: unknown,
  exceptionInfo: HarborExceptionInfo | null | undefined,
): HarnessRunStatus {
  if (typeof metaStatus === 'string' && VALID_STATUSES.includes(metaStatus as HarnessRunStatus)) {
    return metaStatus as HarnessRunStatus
  }
  if (exceptionInfo) {
    return /timeout/i.test(exceptionInfo.exception_type) ? 'timeout' : 'failed'
  }
  return 'completed'
}

/**
 * Converts a Harbor `result.json` (`TrialResult`) object or JSON string back into Tuff's
 * {@link TrialTraceMetrics}. Handles both Tuff-exported results and external Harbor results.
 */
export function fromHarborTrialResult(json: HarborTrialResult | string): TrialTraceMetrics {
  const parsed = typeof json === 'string' ? (JSON.parse(json) as HarborTrialResult) : json
  if (!isPlainRecord(parsed)) {
    throw new Error('Invalid Harbor trial result: expected an object')
  }
  const meta = isPlainRecord(parsed.agent_result?.metadata) ? parsed.agent_result.metadata : {}
  const verifierMeta = isPlainRecord(meta.verifier) ? meta.verifier : {}

  const harnessId
    = parsed.agent_info?.name
      ?? parsed.config?.agent?.name
      ?? 'unknown'
  const taskId = typeof parsed.task_name === 'string' && parsed.task_name ? parsed.task_name : 'unknown'

  let trialNum = finiteOrNull(meta.trial)
  if (trialNum === null && typeof parsed.trial_name === 'string') {
    const match = parsed.trial_name.match(/__t(\d+)$/)
    if (match?.[1])
      trialNum = Number.parseInt(match[1], 10)
  }

  const rewards = parsed.verifier_result?.rewards
  let reward = 0
  if (isPlainRecord(rewards)) {
    if (typeof rewards.reward === 'number' && Number.isFinite(rewards.reward)) {
      reward = rewards.reward
    }
    else {
      const firstNumeric = Object.values(rewards).find(
        (v): v is number => typeof v === 'number' && Number.isFinite(v),
      )
      if (firstNumeric !== undefined)
        reward = firstNumeric
    }
  }
  reward = Math.min(1, Math.max(0, reward))

  const promptTokens = finiteOrZero(parsed.agent_result?.n_input_tokens)
  const cacheReadTokens = finiteOrZero(parsed.agent_result?.n_cache_tokens)
  const completionTokens = finiteOrZero(parsed.agent_result?.n_output_tokens)
  const costUsd = finiteOrNull(parsed.agent_result?.cost_usd)

  const wallClockMs
    = finiteOrNull(meta.wall_clock_ms)
      ?? timingDurationMs(parsed.agent_execution)
      ?? timingDurationMs({ started_at: parsed.started_at, finished_at: parsed.finished_at })
      ?? 0
  const verifierDurationMs
    = finiteOrNull(verifierMeta.durationMs)
      ?? timingDurationMs(parsed.verifier)
      ?? 0
  const verifierTimedOut = Boolean(verifierMeta.timedOut)
  const verifierExitCode
    = verifierMeta.exitCode === null
      ? null
      : finiteOrNull(verifierMeta.exitCode) ?? (reward >= 1 ? 0 : 1)
  const failureSummary
    = typeof verifierMeta.failureSummary === 'string' ? verifierMeta.failureSummary : undefined

  const status = inferStatus(meta.status, parsed.exception_info)
  const errorCode
    = typeof meta.error_code === 'string'
      ? meta.error_code
      : parsed.exception_info?.exception_type
  const model
    = parsed.agent_info?.model_info?.name
      ?? parsed.config?.agent?.model_name
      ?? undefined
  const provider = parsed.agent_info?.model_info?.provider ?? undefined

  return {
    harnessId,
    taskId,
    category: normalizeCategory(meta.category),
    trial: trialNum !== null && trialNum > 0 ? Math.floor(trialNum) : 1,
    status,
    ...(errorCode ? { errorCode } : {}),
    passed: !verifierTimedOut && reward >= 1,
    reward,
    wallClockMs,
    ttftMs: finiteOrNull(meta.ttft_ms),
    interStepGapP95Ms: finiteOrNull(meta.inter_step_gap_p95_ms),
    modelSteps: finiteOrZero(meta.model_steps),
    toolCalls: finiteOrZero(meta.tool_calls),
    toolErrors: finiteOrZero(meta.tool_errors),
    promptTokens,
    completionTokens,
    cacheReadTokens,
    cacheHitRate: promptTokens > 0 ? cacheReadTokens / promptTokens : null,
    costUsd,
    contextPeakBytes: finiteOrNull(meta.context_peak_bytes),
    diff: parseDiffStats(meta.diff),
    verifier: {
      exitCode: verifierExitCode,
      timedOut: verifierTimedOut,
      durationMs: verifierDurationMs,
      ...(failureSummary ? { failureSummary } : {}),
    },
    transcript: [],
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    simulated: Boolean(meta.simulated),
  }
}
