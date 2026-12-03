/**
 * Provisioning the engine executables a bundle needs.
 *
 * A speech bundle is useless without the binary that runs it: `whisper-cpp` models need
 * `whisper-cli`, `sherpa-onnx` models need `sherpa-onnx-offline`. Until now Tuff looked for
 * those on `PATH` and in the Homebrew prefixes, which works only for a user who already
 * installed them — and sherpa-onnx has no Homebrew formula at all, so an on-device sherpa
 * model could be downloaded, verified, installed, and still refuse to run.
 *
 * So the runtime is treated exactly like the model: fetched from the catalog, digest-verified,
 * and unpacked into a directory Tuff owns. Three guarantees, the same three as the model store:
 *
 * 1. an archive is verified *before* it is unpacked, and the executable is required to exist
 *    afterwards at the path the catalog names;
 * 2. a runtime is only visible once its manifest is written, so an interrupted extraction
 *    leaves nothing that resolution will pick up;
 * 3. an already-installed runtime is not fetched again.
 *
 * Extraction uses the system `tar`, which handles the `tar.bz2`/`tar.gz` archives the upstream
 * releases publish and also reads zip. Node has no bzip2 decoder, and pulling one in would buy
 * nothing: `tar` is present on every host this ships to (bsdtar on macOS and Windows, GNU tar
 * on Linux).
 */

import type { Buffer } from 'node:buffer'
import type { DnsLookupFn } from '../http'
import type { SpeechRuntimeEntryV1 } from './model-catalog'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, createWriteStream, readdirSync, readFileSync } from 'node:fs'
import { access, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import { isSafeRemoteUrl, safeFetchWithRedirects } from '../http'

const run = promisify(execFile)
const ARCHIVE_EXTRACT_TIMEOUT_MS = 120_000
const MAX_ARCHIVE_ENTRIES = 10_000
const MAX_ARCHIVE_LISTING_BUFFER = 16 * 1024 * 1024
const ALLOWED_RUNTIME_IDS = new Set(['whisper-cpp', 'sherpa-onnx'])
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const ALLOWED_ARCHIVES = new Set(['tar.bz2', 'tar.gz', 'zip'])
const WINDOWS_DRIVE_PREFIX = /^[a-z]:/i
const STAGING_DIR_NAME = '.extract'

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

export const ENGINE_MANIFEST_FILE = 'runtime.json'

/** Where provisioned runtimes live. Same override rules as the model store. */
export function resolveEngineRoot(explicit?: string): string {
  if (explicit)
    return resolve(explicit)
  const fromEnv = process.env.TUFF_SPEECH_ENGINE_DIR?.trim()
  if (fromEnv)
    return resolve(fromEnv)
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'Tuff', 'speech-engine')
  const dataHome = process.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share')
  return join(dataHome, 'Tuff', 'speech-engine')
}

/** Host identity a runtime entry is matched against. */
export function currentPlatformTag(): string {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  if (process.platform === 'darwin')
    return `darwin-${arch}`
  if (process.platform === 'win32')
    return `win32-${arch}`
  return `linux-${arch}`
}

export class SpeechRuntimeInstallError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'SpeechRuntimeInstallError'
    this.code = code
  }
}

function versionDirectory(root: string, runtimeId: string, version: string): string {
  return join(root, runtimeId, version)
}

/** Absolute path of the executable inside an installed runtime, if it is there. */
export function runtimeBinaryPath(
  root: string,
  runtimeId: string,
  version: string,
  binary: string,
): string {
  return resolveInside(versionDirectory(root, runtimeId, version), binary)
}

function resolveInside(directory: string, relative: string): string {
  if (isAbsolute(relative))
    throw new SpeechRuntimeInstallError('SPEECH_RUNTIME_INVALID', `binary path "${relative}" must be relative`)
  const target = resolve(directory, relative)
  if (!target.startsWith(directory + sep))
    throw new SpeechRuntimeInstallError('SPEECH_RUNTIME_INVALID', `path "${relative}" escapes its runtime directory`)
  return target
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  }
  catch {
    return false
  }
}

function isExecutableSync(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  }
  catch {
    return false
  }
}

/**
 * Newest installed runtime for an engine, when one is present and complete.
 *
 * Newest-first rather than first-found: a newer runtime that failed to install must not
 * shadow an older one that works, so a version is only a candidate once its manifest is
 * readable and its executable is there.
 *
 * Synchronous on purpose. The engine's own binary lookup runs inside a synchronous host path,
 * and it has to see the same answer: a runtime that this function can find but
 * `findSherpaBinary` cannot leaves a downloaded, digest-verified engine unused while the
 * model reports a missing binary the user has no way to install.
 */
export function resolveInstalledRuntimeSync(
  runtimeId: string,
  binary: string,
  root = resolveEngineRoot(),
): string | null {
  let versions: string[]
  try {
    versions = readdirSync(join(root, runtimeId))
  }
  catch {
    return null
  }
  const ordered = versions
    .filter(version => /^\d+\.\d+\.\d+$/.test(version))
    .sort((a, b) => {
      const left = a.split('.').map(Number)
      const right = b.split('.').map(Number)
      for (let index = 0; index < 3; index += 1) {
        if (left[index] !== right[index])
          return right[index]! - left[index]!
      }
      return 0
    })

  for (const version of ordered) {
    const directory = versionDirectory(root, runtimeId, version)
    try {
      const manifest = JSON.parse(readFileSync(join(directory, ENGINE_MANIFEST_FILE), 'utf8')) as {
        binary?: string
      }
      const candidate = resolveInside(directory, manifest.binary ?? binary)
      if (isExecutableSync(candidate))
        return candidate
    }
    catch {
      continue
    }
  }
  return null
}

/** Promise-shaped wrapper, for callers that already live in an async context. */
export async function resolveInstalledRuntime(
  runtimeId: string,
  binary: string,
  root = resolveEngineRoot(),
): Promise<string | null> {
  return resolveInstalledRuntimeSync(runtimeId, binary, root)
}

export interface InstallSpeechRuntimeOptions {
  root?: string
  fetchImpl?: typeof fetch
  onProgress?: (progress: { received: number, total: number }) => void
  signal?: AbortSignal
  lookup?: DnsLookupFn
  /** Explicit test-only opt-out for skipping DNS SSRF checks; keep unset/false in production. */
  skipDnsLookup?: boolean
}

function validateRuntimeEntry(entry: SpeechRuntimeEntryV1, directory: string): void {
  if (!ALLOWED_RUNTIME_IDS.has(entry.id)) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `unknown runtime id "${String(entry.id)}"`,
    )
  }
  if (typeof entry.version !== 'string' || !VERSION_PATTERN.test(entry.version)) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `runtime ${entry.id}: version "${String(entry.version)}" is not valid semver`,
    )
  }
  if (!Number.isInteger(entry.bytes) || entry.bytes <= 0) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `${entry.id}@${entry.version}: bytes must be a positive integer`,
    )
  }
  if (typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `${entry.id}@${entry.version}: sha256 is malformed`,
    )
  }
  if (!ALLOWED_ARCHIVES.has(entry.archive)) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `${entry.id}@${entry.version}: unsupported archive format "${String(entry.archive)}"`,
    )
  }
  if (typeof entry.binary !== 'string' || !entry.binary.trim()) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `${entry.id}@${entry.version}: binary path is required`,
    )
  }
  resolveInside(directory, entry.binary)
  if (typeof entry.url !== 'string' || !isSafeRemoteUrl(entry.url, ['https:'])) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `${entry.id}@${entry.version}: url must be a safe remote HTTPS URL`,
    )
  }
}

/** Download, verify and unpack one runtime. Returns the executable's path. */
export async function installSpeechRuntime(
  entry: SpeechRuntimeEntryV1,
  options: InstallSpeechRuntimeOptions = {},
): Promise<{ binaryPath: string, directory: string, downloaded: boolean }> {
  const root = options.root ?? resolveEngineRoot()
  const directory = versionDirectory(root, entry.id, entry.version)
  validateRuntimeEntry(entry, directory)
  const manifestPath = join(directory, ENGINE_MANIFEST_FILE)

  // Already installed: the manifest is the completion marker, so this cannot see a
  // half-extracted runtime. It is also the authority on *where* the executable landed, because
  // an archive that unpacks to a top-level directory puts it one level below the path the
  // catalog names.
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      sha256?: string
      binary?: string
    }
    const recorded = resolveInside(directory, manifest.binary ?? entry.binary)
    if (manifest.sha256 === entry.sha256 && (await isExecutable(recorded)))
      return { binaryPath: recorded, directory, downloaded: false }
  }
  catch {
    // Not installed, or not readable: fall through and install it.
  }

  await mkdir(directory, { recursive: true })
  await rm(manifestPath, { force: true })

  const archive = join(directory, `.runtime.${entry.archive}`)
  await rm(archive, { force: true })

  const downloadAbort = new AbortController()
  const activeSignal = options.signal ? AbortSignal.any([options.signal, downloadAbort.signal]) : downloadAbort.signal

  const fetchImpl = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await safeFetchWithRedirects(
      { url: entry.url, method: 'GET', signal: activeSignal },
      {
        fetchImpl,
        allowedProtocols: ['https:'],
        lookup: options.lookup,
        skipDnsLookup: options.skipDnsLookup,
      },
    )
  }
  catch (error) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_DOWNLOAD_FAILED',
      `${entry.id}@${entry.version}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!response.ok) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_DOWNLOAD_FAILED',
      `${entry.id}@${entry.version}: HTTP ${response.status} ${response.statusText} from ${entry.url}`,
    )
  }
  if (!response.body) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_DOWNLOAD_FAILED',
      `${entry.id}@${entry.version}: the response carried no body`,
    )
  }
  const declaredLengthHeader = response.headers.get('content-length')
  if (declaredLengthHeader) {
    const declaredLength = Number(declaredLengthHeader)
    if (Number.isFinite(declaredLength) && declaredLength > entry.bytes) {
      downloadAbort.abort()
      await response.body.cancel().catch(() => {})
      throw new SpeechRuntimeInstallError(
        'SPEECH_RUNTIME_DIGEST_MISMATCH',
        `${entry.id}@${entry.version}: response Content-Length (${declaredLength}) exceeds declared size (${entry.bytes} bytes).`,
      )
    }
  }

  const hash = createHash('sha256')
  let received = 0
  const sink = createWriteStream(archive)
  const writeFailure = new Promise<never>((_finished, failed) => sink.once('error', failed))
  void writeFailure.catch(() => {})
  const bodyStream = Readable.fromWeb(response.body as never)
  try {
    for await (const chunk of bodyStream) {
      const buffer = chunk as Buffer
      received += buffer.byteLength
      if (received > entry.bytes) {
        downloadAbort.abort()
        bodyStream.destroy()
        throw new SpeechRuntimeInstallError(
          'SPEECH_RUNTIME_DIGEST_MISMATCH',
          `${entry.id}@${entry.version}: download exceeded declared size (${entry.bytes} bytes); aborted at ${received} bytes.`,
        )
      }
      hash.update(buffer)
      if (!sink.write(buffer))
        await Promise.race([new Promise<void>(done => sink.once('drain', () => done())), writeFailure])
      options.onProgress?.({ received, total: entry.bytes })
    }
    await new Promise<void>((finished, failed) => {
      sink.once('error', failed)
      sink.once('finish', () => finished())
      sink.end()
    })
  }
  catch (error) {
    downloadAbort.abort()
    bodyStream.destroy()
    sink.destroy()
    await rm(archive, { force: true })
    if (error instanceof SpeechRuntimeInstallError)
      throw error
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_WRITE_FAILED',
      `${entry.id}@${entry.version}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const digest = hash.digest('hex')
  if (digest !== entry.sha256 || received !== entry.bytes) {
    await rm(archive, { force: true })
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_DIGEST_MISMATCH',
      `${entry.id}@${entry.version}: refusing to install — expected ${entry.bytes} bytes / ${entry.sha256}, got ${received} bytes / ${digest}`,
    )
  }

  // Pre-inspect archive entries BEFORE extracting so Zip/Tar-Slip, symlinks, hardlinks,
  // or reserved names (.extract, runtime.json) can never touch the filesystem.
  const staging = join(directory, STAGING_DIR_NAME)
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  try {
    await inspectRuntimeArchiveBeforeExtract(entry.archive, archive, options.signal)
    await extractRuntimeArchive(entry.archive, archive, staging, options.signal)
  }
  catch (error) {
    await rm(staging, { recursive: true, force: true })
    await rm(archive, { force: true })
    if (error instanceof SpeechRuntimeInstallError)
      throw error
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_EXTRACT_FAILED',
      `${entry.id}@${entry.version}: archive extraction failed — ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const extracted = await readdir(staging)
  if (extracted.length === 0) {
    await rm(staging, { recursive: true, force: true })
    await rm(archive, { force: true })
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `${entry.id}@${entry.version}: archive extracted no files`,
    )
  }
  for (const name of extracted) {
    if (name === STAGING_DIR_NAME || name === ENGINE_MANIFEST_FILE || name.startsWith('.runtime.')) {
      await rm(staging, { recursive: true, force: true })
      await rm(archive, { force: true })
      throw new SpeechRuntimeInstallError(
        'SPEECH_RUNTIME_INVALID',
        `${entry.id}@${entry.version}: archive contains reserved entry "${name}"`,
      )
    }
  }
  const payload = extracted.length === 1 ? join(staging, extracted[0] as string) : staging
  const stagedBinary = resolveInside(payload, entry.binary)
  try {
    await assertExtractedTreeContained(staging)
    const stagingReal = await realpath(staging)
    const stagedBinaryReal = await realpath(stagedBinary)
    if (!stagedBinaryReal.startsWith(stagingReal + sep)) {
      throw new SpeechRuntimeInstallError(
        'SPEECH_RUNTIME_INVALID',
        `${entry.id}@${entry.version}: extracted binary symlink escapes staging directory`,
      )
    }
    const binaryStat = await stat(stagedBinaryReal)
    if (!binaryStat.isFile()) {
      throw new SpeechRuntimeInstallError(
        'SPEECH_RUNTIME_INVALID',
        `${entry.id}@${entry.version}: extracted binary is not a regular file`,
      )
    }
  }
  catch (error) {
    await rm(staging, { recursive: true, force: true })
    await rm(archive, { force: true })
    if (error instanceof SpeechRuntimeInstallError)
      throw error
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `${entry.id}@${entry.version}: the archive has no ${entry.binary} where the catalog says it is`,
    )
  }

  for (const name of extracted) {
    const from = join(staging, name)
    const to = join(directory, name)
    await rm(to, { recursive: true, force: true })
    await rename(from, to)
  }
  await rm(staging, { recursive: true, force: true })
  await rm(archive, { force: true })

  // A release tarball usually unpacks to a single top-level directory named after the release,
  // so the executable ends up one level deeper than the catalog's `bin/sherpa-onnx-offline`.
  // The manifest has to record where the file actually landed — relative to the version
  // directory — because that manifest is what decides "already installed" on the next start:
  // recording the catalog's own relative path made every start re-download the runtime and
  // never resolve the binary it had just unpacked.
  const nested = extracted.length === 1 ? (extracted[0] as string) : ''
  const relativeBinary = nested ? `${nested}/${entry.binary}` : entry.binary
  const installedBinary = resolveInside(directory, relativeBinary)
  const directoryReal = await realpath(directory)
  const installedBinaryReal = await realpath(installedBinary)
  if (!installedBinaryReal.startsWith(directoryReal + sep) || !(await isExecutable(installedBinaryReal))) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `${entry.id}@${entry.version}: ${entry.binary} was extracted but is not executable inside its runtime directory`,
    )
  }

  await writeFile(
    manifestPath,
    `${JSON.stringify({ id: entry.id, version: entry.version, platform: entry.platform, sha256: entry.sha256, binary: relativeBinary }, null, 2)}\n`,
    'utf8',
  )
  return { binaryPath: installedBinary, directory, downloaded: true }
}

function splitNonEmptyLines(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .filter(line => line.length > 0)
}

function validateArchiveEntryPath(rawPath: string): void {
  if (!rawPath || hasControlChar(rawPath)) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `Archive contains an invalid entry path: ${JSON.stringify(rawPath)}`,
    )
  }
  if (rawPath.startsWith('/') || rawPath.startsWith('\\') || WINDOWS_DRIVE_PREFIX.test(rawPath)) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `Archive entry "${rawPath}" must not be an absolute path.`,
    )
  }
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '')
  let stripped = normalized
  while (stripped.startsWith('./')) {
    stripped = stripped.slice(2)
  }
  if (!stripped || stripped === '.') {
    return
  }
  const segments = stripped.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new SpeechRuntimeInstallError(
        'SPEECH_RUNTIME_INVALID',
        `Archive entry "${rawPath}" contains a disallowed path traversal segment.`,
      )
    }
    if (segment === STAGING_DIR_NAME || segment === ENGINE_MANIFEST_FILE) {
      throw new SpeechRuntimeInstallError(
        'SPEECH_RUNTIME_INVALID',
        `Archive entry "${rawPath}" uses reserved path segment "${segment}".`,
      )
    }
  }
  if (segments[0]?.startsWith('.runtime.')) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `Archive entry "${rawPath}" uses reserved runtime archive prefix.`,
    )
  }
}

async function inspectRuntimeArchiveBeforeExtract(
  archiveType: SpeechRuntimeEntryV1['archive'],
  archivePath: string,
  signal?: AbortSignal,
): Promise<void> {
  const execOptions = {
    timeout: ARCHIVE_EXTRACT_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: MAX_ARCHIVE_LISTING_BUFFER,
    ...(signal ? { signal } : {}),
  }

  let verboseLines: string[]
  let nameLines: string[]

  if (archiveType === 'zip' && process.platform !== 'win32') {
    const [verboseRes, nameRes] = await Promise.all([
      run('unzip', ['-Z', archivePath], execOptions),
      run('unzip', ['-Z', '-1', archivePath], execOptions),
    ])
    verboseLines = splitNonEmptyLines(verboseRes.stdout).filter(
      line =>
        !line.startsWith('Archive:')
        && !line.startsWith('Zip file size:')
        && !/^\d+\s+files?,\s/.test(line),
    )
    nameLines = splitNonEmptyLines(nameRes.stdout)
  }
  else {
    const listVerboseFlag = archiveType === 'tar.gz'
      ? '-tzvf'
      : archiveType === 'tar.bz2'
        ? '-tjvf'
        : '-tvf'
    const listNamesFlag = archiveType === 'tar.gz'
      ? '-tzf'
      : archiveType === 'tar.bz2'
        ? '-tjf'
        : '-tf'
    const [verboseRes, nameRes] = await Promise.all([
      run('tar', [listVerboseFlag, archivePath], execOptions),
      run('tar', [listNamesFlag, archivePath], execOptions),
    ])
    verboseLines = splitNonEmptyLines(verboseRes.stdout)
    nameLines = splitNonEmptyLines(nameRes.stdout)
  }

  if (nameLines.length === 0 || nameLines.length > MAX_ARCHIVE_ENTRIES) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      `Archive entry count (${nameLines.length}) is outside allowed bounds.`,
    )
  }
  if (verboseLines.length !== nameLines.length) {
    throw new SpeechRuntimeInstallError(
      'SPEECH_RUNTIME_INVALID',
      'Archive listing mismatch (possible embedded newline or malformed header).',
    )
  }

  for (let i = 0; i < verboseLines.length; i += 1) {
    const modeChar = verboseLines[i]![0]
    if (modeChar !== '-' && modeChar !== 'd') {
      throw new SpeechRuntimeInstallError(
        'SPEECH_RUNTIME_INVALID',
        `Archive contains disallowed non-regular entry type "${modeChar ?? ''}" for "${nameLines[i]}".`,
      )
    }
    validateArchiveEntryPath(nameLines[i]!)
  }
}

async function extractRuntimeArchive(
  archiveType: SpeechRuntimeEntryV1['archive'],
  archivePath: string,
  stagingDir: string,
  signal?: AbortSignal,
): Promise<void> {
  const execOptions = {
    timeout: ARCHIVE_EXTRACT_TIMEOUT_MS,
    windowsHide: true,
    ...(signal ? { signal } : {}),
  }
  if (archiveType === 'zip') {
    if (process.platform === 'win32') {
      // Built-in Windows bsdtar supports .zip archives natively.
      await run('tar', ['-xf', archivePath, '-C', stagingDir], execOptions)
      return
    }
    // GNU tar on Linux does not read .zip; use unzip on POSIX hosts.
    await run('unzip', ['-o', '-q', archivePath, '-d', stagingDir], execOptions)
    return
  }
  const tarFlag = archiveType === 'tar.gz' ? '-xzf' : '-xjf'
  await run('tar', [tarFlag, archivePath, '-C', stagingDir], execOptions)
}

async function assertExtractedTreeContained(rootDir: string): Promise<void> {
  const rootReal = await realpath(rootDir)
  const queue = [rootDir]
  while (queue.length > 0) {
    const current = queue.pop()!
    const entries = await readdir(current)
    for (const entryName of entries) {
      const fullPath = join(current, entryName)
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        throw new SpeechRuntimeInstallError(
          'SPEECH_RUNTIME_INVALID',
          `Archive symlink "${entryName}" is not allowed inside runtime archive.`,
        )
      }
      const entryReal = await realpath(fullPath)
      if (entryReal === rootReal || !entryReal.startsWith(rootReal + sep)) {
        throw new SpeechRuntimeInstallError(
          'SPEECH_RUNTIME_INVALID',
          `Archive entry "${entryName}" resolves outside extraction root.`,
        )
      }
      if (info.isDirectory()) {
        queue.push(fullPath)
      }
      else if (!info.isFile()) {
        throw new SpeechRuntimeInstallError(
          'SPEECH_RUNTIME_INVALID',
          `Archive entry "${entryName}" is not a regular file or directory.`,
        )
      }
    }
  }
}
