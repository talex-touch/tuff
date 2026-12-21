import type { SandboxContext } from '../types'
import { Buffer } from 'node:buffer'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'

/**
 * The coding tool profile the in-process Tuff Pi harness exposes inside a sandbox, in Tuff's tool
 * vocabulary (`tuff_*` names, JSON Schema inputs, 64 KiB model-facing truncation identical to
 * `tool-gateway/tool-registry.ts#truncateForModel`). Every path is resolved through
 * `SandboxContext.resolveInRepo`, so a call can never read or write outside the trial repository.
 *
 * Unlike the desktop `tuff_write_file` (create-only, absolute paths), the benchmark profile
 * overwrites and takes repository-relative paths: the agent's job here is to edit a repository.
 */

/** Same ceiling and wording as Tuff's `truncateForModel`. */
export const MAX_TOOL_TEXT_CHARS = 64 * 1024

export function truncateForModel(text: string): string {
  return text.length > MAX_TOOL_TEXT_CHARS
    ? `${text.slice(0, MAX_TOOL_TEXT_CHARS)}\n… truncated at ${MAX_TOOL_TEXT_CHARS} characters.`
    : text
}

export interface SandboxToolSpec {
  id: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const PATH = { type: 'string', description: 'Path relative to the repository root' } as const

export const SANDBOX_TOOL_SPECS: readonly SandboxToolSpec[] = [
  {
    id: 'tuff_list_files',
    name: 'Tuff: list files',
    description: 'List files under a directory of the repository (recursive, .git excluded, at most 500 entries).',
    inputSchema: { type: 'object', properties: { path: PATH }, additionalProperties: false },
  },
  {
    id: 'tuff_read_file',
    name: 'Tuff: read file',
    description: 'Read a UTF-8 text file from the repository.',
    inputSchema: { type: 'object', properties: { path: PATH }, required: ['path'], additionalProperties: false },
  },
  {
    id: 'tuff_write_file',
    name: 'Tuff: write file',
    description: 'Create or overwrite a UTF-8 text file in the repository with the full content given.',
    inputSchema: {
      type: 'object',
      properties: { path: PATH, content: { type: 'string', description: 'Full UTF-8 file content' } },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    id: 'tuff_edit_file',
    name: 'Tuff: edit file',
    description: 'Replace exactly one occurrence of old_text with new_text in a repository file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH,
        old_text: { type: 'string', description: 'Exact text to replace; must occur exactly once' },
        new_text: { type: 'string', description: 'Replacement text' },
      },
      required: ['path', 'old_text', 'new_text'],
      additionalProperties: false,
    },
  },
  {
    id: 'tuff_exec',
    name: 'Tuff: run command',
    description: 'Run a shell command (bash -c) in the repository root and return its exit code, stdout and stderr.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command' },
        timeout_ms: { type: 'number', description: 'Timeout in milliseconds (default 60000, max 300000)' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
]

export class ToolError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(`${code}: ${message}`)
    this.code = code
    this.name = 'ToolError'
  }
}

function requireString(input: Record<string, unknown>, key: string): string {
  const value = input[key]
  if (typeof value !== 'string')
    throw new ToolError('TOOL_VALIDATION_ERROR', `"${key}" must be a string`)
  return value
}

function resolvePath(sandbox: SandboxContext, path: string): string {
  try {
    return sandbox.resolveInRepo(path)
  }
  catch {
    throw new ToolError('PERMISSION_DENIED', 'path is outside the repository')
  }
}

async function listFiles(root: string, dir: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (out.length >= 500)
      return
    if (entry.name === '.git' || entry.name === 'node_modules')
      continue
    const full = join(dir, entry.name)
    if (entry.isDirectory())
      await listFiles(root, full, out)
    else out.push(relative(root, full).split('\\').join('/'))
  }
}

/** Executes one tool call against the sandbox; throws {@link ToolError} for a failed call. */
export async function executeSandboxTool(
  sandbox: SandboxContext,
  toolId: string,
  rawInput: unknown,
  signal?: AbortSignal,
): Promise<string> {
  const input = rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {}
  switch (toolId) {
    case 'tuff_list_files': {
      const base = resolvePath(sandbox, typeof input.path === 'string' && input.path ? input.path : '.')
      const out: string[] = []
      try {
        await listFiles(sandbox.repoDir, base, out)
      }
      catch {
        throw new ToolError('NOT_FOUND', 'directory does not exist')
      }
      return out.sort().join('\n') || '(empty)'
    }
    case 'tuff_read_file': {
      const target = resolvePath(sandbox, requireString(input, 'path'))
      let info
      try {
        info = await stat(target)
      }
      catch {
        throw new ToolError('NOT_FOUND', 'file does not exist')
      }
      if (info.isDirectory())
        throw new ToolError('TOOL_VALIDATION_ERROR', 'path is a directory')
      return truncateForModel(await readFile(target, 'utf8'))
    }
    case 'tuff_write_file': {
      const path = requireString(input, 'path')
      const content = requireString(input, 'content')
      resolvePath(sandbox, path)
      await sandbox.writeFile(path, content)
      return `wrote ${Buffer.byteLength(content)} bytes`
    }
    case 'tuff_edit_file': {
      const path = requireString(input, 'path')
      const oldText = requireString(input, 'old_text')
      const newText = requireString(input, 'new_text')
      const target = resolvePath(sandbox, path)
      let current: string
      try {
        current = await readFile(target, 'utf8')
      }
      catch {
        throw new ToolError('NOT_FOUND', 'file does not exist')
      }
      if (!oldText)
        throw new ToolError('TOOL_VALIDATION_ERROR', 'old_text must not be empty')
      const first = current.indexOf(oldText)
      if (first < 0)
        throw new ToolError('NOT_FOUND', 'old_text does not occur in the file')
      if (current.includes(oldText, first + oldText.length)) {
        throw new ToolError('TOOL_VALIDATION_ERROR', 'old_text occurs more than once')
      }
      await sandbox.writeFile(path, current.slice(0, first) + newText + current.slice(first + oldText.length))
      return 'edited 1 occurrence'
    }
    case 'tuff_exec': {
      const command = requireString(input, 'command')
      const requested = typeof input.timeout_ms === 'number' ? input.timeout_ms : 60_000
      const timeoutMs = Math.min(300_000, Math.max(1_000, requested))
      if (signal?.aborted)
        throw new ToolError('CANCELLED', 'run was cancelled')
      const result = await sandbox.exec('bash', ['-c', command], { timeoutMs, maxOutputBytes: 256 * 1024 })
      const status = result.timedOut ? `timed out after ${timeoutMs} ms` : `exit_code: ${result.exitCode ?? 'null'}`
      return truncateForModel(`${status}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`)
    }
    default:
      throw new ToolError('NOT_FOUND', `unknown tool ${toolId}`)
  }
}
