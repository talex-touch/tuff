import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import {
  assertValidVaultKeyName,
  SecretVaultError,
  SecretVaultErrorCode,
  VAULT_MAX_BINDINGS,
  type VaultWriteEnvOutput
} from './types'

const execFileAsync = promisify(execFile)

const ALLOWED_ENV_BASENAME_REGEX = /^\.env(?:\.[A-Za-z0-9._-]+)?$/
const FORBIDDEN_ENV_BASENAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
  '.env.defaults'
])

export interface EnvFileWriterOptions {
  filePath: string
  workspaceRoot: string
  resolvedBindings: Readonly<Record<string, string>>
}

function isPathWithinRoot(canonicalRoot: string, candidatePath: string): boolean {
  const relative = path.relative(canonicalRoot, candidatePath)
  if (!relative) return true
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

export function isAllowedEnvBasename(basename: string): boolean {
  if (!basename || basename.includes('..') || basename.endsWith('.')) return false
  const lower = basename.toLowerCase()
  if (FORBIDDEN_ENV_BASENAMES.has(lower)) return false
  return ALLOWED_ENV_BASENAME_REGEX.test(basename)
}

function formatEnvValue(rawValue: string): string {
  const needsQuotes =
    rawValue === '' ||
    /[\s#"'`$\\=\r\n]/.test(rawValue) ||
    rawValue.trim() !== rawValue
  if (!needsQuotes) return rawValue
  const escaped = rawValue
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
  return `"${escaped}"`
}

export function mergeEnvFileContent(
  existingContent: string | null,
  bindings: Readonly<Record<string, string>>
): { content: string; writtenKeys: string[] } {
  const eol = existingContent?.includes('\r\n') ? '\r\n' : '\n'
  const lines =
    existingContent && existingContent.length > 0
      ? existingContent.replace(/\r\n/g, '\n').split('\n')
      : []

  // Remove a single trailing empty line caused by final newline before processing.
  const hadTrailingNewline = lines.length > 0 && lines[lines.length - 1] === ''
  if (hadTrailingNewline) {
    lines.pop()
  }

  const remaining = new Map<string, string>(Object.entries(bindings))
  const writtenKeys: string[] = []
  const keyLineRegex = /^(\s*(?:export\s+)?)([A-Z][A-Z0-9_]{1,63})(\s*)=.*$/

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const trimmed = line.trimStart()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = keyLineRegex.exec(line)
    if (!match) continue
    const key = match[2]!
    if (!remaining.has(key)) continue
    const prefix = match[1] ?? ''
    const value = remaining.get(key)!
    lines[index] = `${prefix}${key}=${formatEnvValue(value)}`
    remaining.delete(key)
    writtenKeys.push(key)
  }

  for (const [key, value] of remaining.entries()) {
    lines.push(`${key}=${formatEnvValue(value)}`)
    writtenKeys.push(key)
  }

  return {
    content: `${lines.join(eol)}${eol}`,
    writtenKeys
  }
}

async function isInsideGitWorkTree(canonicalWorkspaceRoot: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: canonicalWorkspaceRoot,
      timeout: 5_000
    })
    return stdout.trim() === 'true'
  } catch {
    // If `.git` physically exists at the root but `git` failed, fail closed by treating as Git repo.
    try {
      await fs.lstat(path.join(canonicalWorkspaceRoot, '.git'))
      return true
    } catch {
      return false
    }
  }
}

async function assertGitIgnored(
  canonicalWorkspaceRoot: string,
  canonicalFilePath: string
): Promise<void> {
  const isGitRepo = await isInsideGitWorkTree(canonicalWorkspaceRoot)
  if (!isGitRepo) return

  const relativePath = path.relative(canonicalWorkspaceRoot, canonicalFilePath)
  try {
    await execFileAsync('git', ['check-ignore', '-q', '--', relativePath], {
      cwd: canonicalWorkspaceRoot,
      timeout: 5_000
    })
  } catch {
    throw new SecretVaultError(
      SecretVaultErrorCode.EnvNotIgnored,
      'Target .env file is not ignored by .gitignore; add it to .gitignore before writing secrets'
    )
  }
}

/**
 * Validates and resolves the canonical target path for `.env` writing without
 * touching target file contents. Used prior to prompting the user so forbidden
 * paths or unignored Git targets fail closed immediately.
 */
export async function validateEnvWriteTarget(params: {
  filePath: string
  workspaceRoot: string
}): Promise<{ canonicalWorkspaceRoot: string; canonicalTargetPath: string }> {
  if (
    typeof params.filePath !== 'string' ||
    typeof params.workspaceRoot !== 'string' ||
    !path.isAbsolute(params.filePath) ||
    !path.isAbsolute(params.workspaceRoot)
  ) {
    throw new SecretVaultError(
      SecretVaultErrorCode.EnvPathForbidden,
      'Both filePath and workspaceRoot must be absolute paths'
    )
  }

  const basename = path.basename(params.filePath)
  if (!isAllowedEnvBasename(basename)) {
    throw new SecretVaultError(
      SecretVaultErrorCode.EnvPathForbidden,
      'Target filename must be .env or .env.<suffix> and cannot be .env.example/.sample/.template'
    )
  }

  let canonicalWorkspaceRoot: string
  let canonicalTargetDir: string
  try {
    canonicalWorkspaceRoot = await fs.realpath(params.workspaceRoot)
    canonicalTargetDir = await fs.realpath(path.dirname(params.filePath))
  } catch {
    throw new SecretVaultError(
      SecretVaultErrorCode.EnvPathForbidden,
      'Workspace root or target directory does not exist'
    )
  }

  const workspaceStat = await fs.stat(canonicalWorkspaceRoot).catch(() => null)
  const dirStat = await fs.stat(canonicalTargetDir).catch(() => null)
  if (!workspaceStat?.isDirectory() || !dirStat?.isDirectory()) {
    throw new SecretVaultError(
      SecretVaultErrorCode.EnvPathForbidden,
      'Workspace root and target parent must be directories'
    )
  }

  if (!isPathWithinRoot(canonicalWorkspaceRoot, canonicalTargetDir)) {
    throw new SecretVaultError(
      SecretVaultErrorCode.EnvPathForbidden,
      'Target .env directory escapes workspaceRoot'
    )
  }

  // Reject symlinked target files (prevents symlink escape or clobbering arbitrary files).
  const candidatePath = path.join(canonicalTargetDir, basename)
  try {
    const targetLstat = await fs.lstat(candidatePath)
    if (targetLstat.isSymbolicLink() || !targetLstat.isFile()) {
      throw new SecretVaultError(
        SecretVaultErrorCode.EnvPathForbidden,
        'Target .env path cannot be a symbolic link or directory'
      )
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      if (error instanceof SecretVaultError) throw error
      throw new SecretVaultError(
        SecretVaultErrorCode.EnvPathForbidden,
        'Target .env path cannot be inspected'
      )
    }
  }

  if (!isPathWithinRoot(canonicalWorkspaceRoot, candidatePath)) {
    throw new SecretVaultError(
      SecretVaultErrorCode.EnvPathForbidden,
      'Target .env file escapes workspaceRoot'
    )
  }

  await assertGitIgnored(canonicalWorkspaceRoot, candidatePath)

  return {
    canonicalWorkspaceRoot,
    canonicalTargetPath: candidatePath
  }
}

/**
 * Safely writes secret bindings into a workspace-contained, `.gitignore`-covered `.env` file
 * via atomic `0600` temp-file rename while preserving existing comments and unrelated lines.
 */
export async function writeVaultEnvFile(options: EnvFileWriterOptions): Promise<VaultWriteEnvOutput> {
  const entries = Object.entries(options.resolvedBindings)
  if (entries.length === 0 || entries.length > VAULT_MAX_BINDINGS) {
    throw new SecretVaultError(
      SecretVaultErrorCode.InvalidInput,
      `Bindings must contain between 1 and ${VAULT_MAX_BINDINGS} entries`
    )
  }

  const validatedBindings: Record<string, string> = {}
  for (const [envKey, secretValue] of entries) {
    const validKey = assertValidVaultKeyName(envKey)
    if (typeof secretValue !== 'string') {
      throw new SecretVaultError(
        SecretVaultErrorCode.SecretMissing,
        `Resolved value for ${validKey} is missing`
      )
    }
    validatedBindings[validKey] = secretValue
  }

  const { canonicalTargetPath } = await validateEnvWriteTarget({
    filePath: options.filePath,
    workspaceRoot: options.workspaceRoot
  })

  let existingContent: string | null = null
  try {
    existingContent = await fs.readFile(canonicalTargetPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw new SecretVaultError(
        SecretVaultErrorCode.StorageError,
        'Failed to read existing .env file'
      )
    }
  }

  const { content, writtenKeys } = mergeEnvFileContent(existingContent, validatedBindings)
  const tempPath = `${canonicalTargetPath}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`

  let handle: Awaited<ReturnType<typeof fs.open>> | undefined
  try {
    handle = await fs.open(tempPath, 'wx', 0o600)
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined

    // Re-check target is still not a symlink immediately before atomic rename.
    try {
      const targetStat = await fs.lstat(canonicalTargetPath)
      if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
        throw new SecretVaultError(
          SecretVaultErrorCode.EnvPathForbidden,
          'Target .env path changed into a symbolic link or directory'
        )
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw error
      }
    }

    await fs.rename(tempPath, canonicalTargetPath)
    if (process.platform !== 'win32') {
      await fs.chmod(canonicalTargetPath, 0o600).catch(() => undefined)
    }
  } finally {
    await handle?.close().catch(() => undefined)
    await fs.unlink(tempPath).catch(() => undefined)
  }

  return {
    filePath: canonicalTargetPath,
    writtenKeys,
    skippedKeys: []
  }
}
