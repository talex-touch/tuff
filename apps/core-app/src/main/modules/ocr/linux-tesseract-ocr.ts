import { Buffer } from 'node:buffer'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import {
  getNativeOcrSupport,
  type NativeOcrBlock,
  type NativeOcrResult,
  type NativeOcrSupport
} from '@talex-touch/tuff-native'

const execFileAsync = promisify(execFile)

export const LINUX_OCR_ENGINE = 'tesseract' as const
export const LINUX_OCR_MAX_IMAGE_BYTES = 16 * 1024 * 1024
export const LINUX_OCR_DEFAULT_TIMEOUT_MS = 30_000
export const LINUX_OCR_PROBE_TIMEOUT_MS = 2_000
export const LINUX_OCR_PROBE_CACHE_TTL_MS = 60_000
export const LINUX_OCR_DEFAULT_MAX_BLOCKS = 120
export const LINUX_OCR_MAX_BUFFER_BYTES = 10 * 1024 * 1024

export const LINUX_OCR_RECOVERY_HINT =
  'Install Tesseract OCR: sudo apt install tesseract-ocr tesseract-ocr-chi-sim (Ubuntu/Debian) or sudo dnf install tesseract tesseract-langpack-chi_sim (Fedora)'

export type LinuxOcrReasonCode =
  | 'OCR_DISABLED_BY_ENV'
  | 'LINUX_OCR_TESSERACT_MISSING'
  | 'LINUX_OCR_TESSDATA_MISSING'
  | 'LINUX_OCR_PROBE_FAILED'

export type CoreNativeOcrEngine = NativeOcrResult['engine'] | typeof LINUX_OCR_ENGINE

export interface CoreNativeOcrResult extends Omit<NativeOcrResult, 'engine'> {
  engine: CoreNativeOcrEngine
}

export interface CoreNativeOcrSupport extends NativeOcrSupport {
  engine?: CoreNativeOcrEngine
  binaryPath?: string
  availableLanguages?: string[]
  reasonCode?: string
  recovery?: string
}

export interface LinuxTesseractOcrError extends Error {
  code: string
  reasonCode?: string
  recovery?: string
}

export interface LinuxTesseractRequestOptions {
  filePath?: string
  image?: Buffer | Uint8Array
  languageHint?: string
  includeLayout?: boolean
  maxBlocks?: number
}

export interface LinuxTesseractInvocationOptions {
  timeoutMs?: number
  signal?: AbortSignal
  deps?: LinuxTesseractDeps
}

export type ExecFileLike = (
  command: string,
  args: readonly string[],
  options: {
    timeout?: number
    killSignal?: NodeJS.Signals | number
    maxBuffer?: number
    signal?: AbortSignal
    encoding?: BufferEncoding
  }
) => Promise<{ stdout: string; stderr: string }>

export type ExecFileSyncLike = (
  command: string,
  args: readonly string[],
  options: {
    timeout?: number
    maxBuffer?: number
    encoding: 'utf8'
  }
) => string

export interface LinuxTesseractDeps {
  execFile?: ExecFileLike
  execFileSync?: ExecFileSyncLike
  env?: NodeJS.ProcessEnv
  now?: () => number
  platform?: NodeJS.Platform
  getNativeSupport?: () => NativeOcrSupport
}

interface ProbeCacheEntry {
  value: CoreNativeOcrSupport
  expiresAt: number
  envKey: string
}

let probeCache: ProbeCacheEntry | null = null

const VALID_TESSERACT_LANG_PATTERN = /^[a-zA-Z0-9_]{1,32}$/

const LANGUAGE_HINT_MAP: Record<string, string> = {
  'zh-hans': 'chi_sim',
  'zh-cn': 'chi_sim',
  'zh-sg': 'chi_sim',
  zh: 'chi_sim',
  'chi-sim': 'chi_sim',
  'zh-hant': 'chi_tra',
  'zh-tw': 'chi_tra',
  'zh-hk': 'chi_tra',
  'zh-mo': 'chi_tra',
  'chi-tra': 'chi_tra',
  en: 'eng',
  'en-us': 'eng',
  'en-gb': 'eng',
  'en-au': 'eng',
  'en-ca': 'eng',
  eng: 'eng',
  ja: 'jpn',
  'ja-jp': 'jpn',
  jpn: 'jpn',
  ko: 'kor',
  'ko-kr': 'kor',
  kor: 'kor',
  fr: 'fra',
  'fr-fr': 'fra',
  'fr-ca': 'fra',
  fra: 'fra',
  de: 'deu',
  'de-de': 'deu',
  'de-at': 'deu',
  'de-ch': 'deu',
  deu: 'deu',
  es: 'spa',
  'es-es': 'spa',
  'es-mx': 'spa',
  spa: 'spa',
  ru: 'rus',
  'ru-ru': 'rus',
  rus: 'rus',
  pt: 'por',
  'pt-br': 'por',
  'pt-pt': 'por',
  por: 'por',
  it: 'ita',
  'it-it': 'ita',
  ita: 'ita',
  ar: 'ara',
  'ar-sa': 'ara',
  ara: 'ara'
}

function createOcrError(
  code: string,
  message: string,
  extra?: { reasonCode?: string; recovery?: string }
): LinuxTesseractOcrError {
  return Object.assign(new Error(message), {
    code,
    ...(extra?.reasonCode ? { reasonCode: extra.reasonCode } : {}),
    ...(extra?.recovery ? { recovery: extra.recovery } : {})
  })
}

function defaultExecFile(
  command: string,
  args: readonly string[],
  options: {
    timeout?: number
    killSignal?: NodeJS.Signals | number
    maxBuffer?: number
    signal?: AbortSignal
    encoding?: BufferEncoding
  }
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(command, [...args], {
    ...options,
    encoding: options.encoding ?? 'utf8'
  }) as Promise<{ stdout: string; stderr: string }>
}

function defaultExecFileSync(
  command: string,
  args: readonly string[],
  options: {
    timeout?: number
    maxBuffer?: number
    encoding: 'utf8'
  }
): string {
  return execFileSync(command, [...args], {
    ...options,
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

export function resetLinuxTesseractProbeCache(): void {
  probeCache = null
}

export function resolveTesseractBinaryOverride(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.TUFF_TESSERACT_PATH?.trim()
  if (!raw) return 'tesseract'
  if (/[\r\n\0]/.test(raw)) {
    throw createOcrError(
      'ERR_OCR_INVALID_REQUEST',
      'TUFF_TESSERACT_PATH contains invalid control characters',
      { reasonCode: 'LINUX_OCR_PROBE_FAILED', recovery: LINUX_OCR_RECOVERY_HINT }
    )
  }
  if (raw !== 'tesseract' && !path.isAbsolute(raw)) {
    throw createOcrError(
      'ERR_OCR_INVALID_REQUEST',
      'TUFF_TESSERACT_PATH must be "tesseract" or an absolute path',
      { reasonCode: 'LINUX_OCR_PROBE_FAILED', recovery: LINUX_OCR_RECOVERY_HINT }
    )
  }
  return raw
}

export function parseTesseractListLangs(output: string): string[] {
  const langs: string[] = []
  for (const rawLine of output.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('List of available languages') || trimmed.endsWith(':')) {
      continue
    }
    if (VALID_TESSERACT_LANG_PATTERN.test(trimmed) && !langs.includes(trimmed)) {
      langs.push(trimmed)
    }
  }
  return langs
}

function usableRecognitionLanguages(availableLanguages: readonly string[]): string[] {
  return availableLanguages.filter((lang) => lang !== 'osd')
}

function mapSingleLanguageToken(raw: string): string | null {
  const normalized = raw.trim().toLowerCase().replace(/_/g, '-')
  if (!normalized) return null
  const direct = LANGUAGE_HINT_MAP[normalized]
  if (direct) return direct
  if (normalized.startsWith('zh-hans-') || normalized.startsWith('zh-cn-')) return 'chi_sim'
  if (
    normalized.startsWith('zh-hant-') ||
    normalized.startsWith('zh-tw-') ||
    normalized.startsWith('zh-hk-')
  ) {
    return 'chi_tra'
  }
  if (normalized.startsWith('en-')) return 'eng'
  if (normalized.startsWith('ja-')) return 'jpn'
  if (normalized.startsWith('ko-')) return 'kor'
  if (normalized.startsWith('fr-')) return 'fra'
  if (normalized.startsWith('de-')) return 'deu'
  if (normalized.startsWith('es-')) return 'spa'
  if (normalized.startsWith('ru-')) return 'rus'
  if (normalized.startsWith('pt-')) return 'por'
  if (normalized.startsWith('it-')) return 'ita'
  if (normalized.startsWith('ar-')) return 'ara'
  return null
}

export function mapLanguageHintToTesseract(
  languageHint?: string,
  availableLanguages: readonly string[] = []
): string {
  const usable = usableRecognitionLanguages(availableLanguages)
  const mapped: string[] = []

  if (typeof languageHint === 'string' && languageHint.trim().length > 0) {
    for (const part of languageHint.split(/[,+;\s]+/)) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const known = mapSingleLanguageToken(trimmed)
      const candidate = known ?? (VALID_TESSERACT_LANG_PATTERN.test(trimmed) ? trimmed : null)
      if (candidate && !mapped.includes(candidate)) {
        mapped.push(candidate)
      }
    }
  }

  if (usable.length > 0) {
    const matched = mapped.filter((lang) => usable.includes(lang))
    if (matched.length > 0) {
      return matched.join('+')
    }
    if (usable.includes('eng')) {
      return 'eng'
    }
    return usable[0]!
  }

  if (mapped.length > 0) {
    return mapped.join('+')
  }

  return 'eng'
}

export function buildTesseractArgs(inputPath: string, language?: string): string[] {
  const args = [inputPath, 'stdout']
  const trimmedLang = language?.trim()
  if (trimmedLang) {
    args.push('-l', trimmedLang)
  }
  args.push('--psm', '3', 'tsv')
  return args
}

function isCjkCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x3000 && codePoint <= 0x303f) ||
    (codePoint >= 0x3040 && codePoint <= 0x30ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff00 && codePoint <= 0xffef)
  )
}

function joinLineWords(words: readonly string[]): string {
  let result = ''
  for (const word of words) {
    if (!word) continue
    if (result.length > 0) {
      const prevChar = Array.from(result).at(-1)
      const nextChar = Array.from(word)[0]
      const prevIsCjk = prevChar ? isCjkCodePoint(prevChar.codePointAt(0) ?? 0) : false
      const nextIsCjk = nextChar ? isCjkCodePoint(nextChar.codePointAt(0) ?? 0) : false
      if (!(prevIsCjk && nextIsCjk)) {
        result += ' '
      }
    }
    result += word
  }
  return result
}

interface LineAccumulator {
  sortKey: [number, number, number, number]
  words: string[]
  minX: number
  minY: number
  maxX: number
  maxY: number
  hasBox: boolean
  confSum: number
  confCount: number
}

export interface ParsedTesseractTsv {
  text: string
  confidence?: number
  blocks?: NativeOcrBlock[]
}

export function parseTesseractTsv(
  tsv: string,
  options: { includeLayout?: boolean; maxBlocks?: number } = {}
): ParsedTesseractTsv {
  const includeLayout = Boolean(options.includeLayout)
  const maxBlocks =
    typeof options.maxBlocks === 'number' && Number.isFinite(options.maxBlocks)
      ? Math.max(0, Math.floor(options.maxBlocks))
      : LINUX_OCR_DEFAULT_MAX_BLOCKS

  const linesByKey = new Map<string, LineAccumulator>()
  const rawLines = tsv.split(/\r?\n/)

  for (let index = 0; index < rawLines.length; index += 1) {
    const rawLine = rawLines[index]!
    if (!rawLine.trim()) continue
    if (index === 0 && rawLine.startsWith('level\t')) continue

    const cols = rawLine.split('\t')
    if (cols.length < 12) continue

    const level = Number.parseInt(cols[0]!.trim(), 10)
    if (level !== 5) continue

    const wordText = cols.slice(11).join('\t').trim()
    if (!wordText) continue

    const pageNum = Number.parseInt(cols[1]!.trim(), 10) || 0
    const blockNum = Number.parseInt(cols[2]!.trim(), 10) || 0
    const parNum = Number.parseInt(cols[3]!.trim(), 10) || 0
    const lineNum = Number.parseInt(cols[4]!.trim(), 10) || 0
    const left = Number.parseFloat(cols[6]!.trim()) || 0
    const top = Number.parseFloat(cols[7]!.trim()) || 0
    const width = Math.max(0, Number.parseFloat(cols[8]!.trim()) || 0)
    const height = Math.max(0, Number.parseFloat(cols[9]!.trim()) || 0)
    const conf = Number.parseFloat(cols[10]!.trim())

    const key = `${pageNum}:${blockNum}:${parNum}:${lineNum}`
    let acc = linesByKey.get(key)
    if (!acc) {
      acc = {
        sortKey: [pageNum, blockNum, parNum, lineNum],
        words: [],
        minX: 0,
        minY: 0,
        maxX: 0,
        maxY: 0,
        hasBox: false,
        confSum: 0,
        confCount: 0
      }
      linesByKey.set(key, acc)
    }

    acc.words.push(wordText)
    const right = left + width
    const bottom = top + height
    if (!acc.hasBox) {
      acc.minX = left
      acc.minY = top
      acc.maxX = right
      acc.maxY = bottom
      acc.hasBox = true
    } else {
      acc.minX = Math.min(acc.minX, left)
      acc.minY = Math.min(acc.minY, top)
      acc.maxX = Math.max(acc.maxX, right)
      acc.maxY = Math.max(acc.maxY, bottom)
    }

    if (Number.isFinite(conf) && conf >= 0) {
      acc.confSum += Math.max(0, Math.min(1, conf / 100))
      acc.confCount += 1
    }
  }

  const orderedLines = Array.from(linesByKey.values()).sort((a, b) => {
    for (let i = 0; i < 4; i += 1) {
      if (a.sortKey[i]! !== b.sortKey[i]!) {
        return a.sortKey[i]! - b.sortKey[i]!
      }
    }
    return 0
  })

  const textLines: string[] = []
  const blocks: NativeOcrBlock[] = []
  let totalConfSum = 0
  let totalConfCount = 0

  for (const acc of orderedLines) {
    const lineText = joinLineWords(acc.words)
    if (!lineText) continue

    const lineConfidence = acc.confCount > 0 ? acc.confSum / acc.confCount : undefined
    totalConfSum += acc.confSum
    totalConfCount += acc.confCount
    textLines.push(lineText)

    if (includeLayout && (maxBlocks === 0 || blocks.length < maxBlocks)) {
      blocks.push({
        text: lineText,
        ...(lineConfidence !== undefined ? { confidence: lineConfidence } : {}),
        boundingBox: [
          acc.minX,
          acc.minY,
          Math.max(0, acc.maxX - acc.minX),
          Math.max(0, acc.maxY - acc.minY)
        ]
      })
    }
  }

  if (textLines.length === 0) {
    throw createOcrError(
      'ERR_OCR_RECOGNIZE_FAILED',
      'Linux Tesseract OCR recognized no text in the image'
    )
  }

  return {
    text: textLines.join('\n'),
    ...(totalConfCount > 0 ? { confidence: totalConfSum / totalConfCount } : {}),
    ...(includeLayout && blocks.length > 0 ? { blocks } : {})
  }
}

function buildMissingBinarySupport(reason = 'tesseract-not-installed'): CoreNativeOcrSupport {
  return {
    supported: false,
    platform: 'linux',
    engine: LINUX_OCR_ENGINE,
    reason,
    reasonCode: 'LINUX_OCR_TESSERACT_MISSING',
    availableLanguages: [],
    recovery: LINUX_OCR_RECOVERY_HINT
  }
}

function buildSupportFromListLangs(
  binaryPath: string,
  combinedOutput: string
): CoreNativeOcrSupport {
  const availableLanguages = parseTesseractListLangs(combinedOutput)
  if (usableRecognitionLanguages(availableLanguages).length === 0) {
    return {
      supported: false,
      platform: 'linux',
      engine: LINUX_OCR_ENGINE,
      binaryPath,
      reason: 'tesseract-no-languages',
      reasonCode: 'LINUX_OCR_TESSDATA_MISSING',
      availableLanguages,
      recovery: LINUX_OCR_RECOVERY_HINT
    }
  }

  return {
    supported: true,
    platform: 'linux',
    engine: LINUX_OCR_ENGINE,
    binaryPath,
    availableLanguages
  }
}

function extractProcessOutput(error: unknown): string {
  if (!error || typeof error !== 'object') return ''
  const record = error as { stdout?: unknown; stderr?: unknown }
  const parts: string[] = []
  if (typeof record.stdout === 'string') parts.push(record.stdout)
  else if (Buffer.isBuffer(record.stdout)) parts.push(record.stdout.toString('utf8'))
  if (typeof record.stderr === 'string') parts.push(record.stderr)
  else if (Buffer.isBuffer(record.stderr)) parts.push(record.stderr.toString('utf8'))
  return parts.join('\n')
}

function readErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return ''
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : ''
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (!error || typeof error !== 'object') return false
  const record = error as { name?: unknown; code?: unknown }
  return record.name === 'AbortError' || record.code === 'ABORT_ERR'
}

function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as { name?: unknown; code?: unknown; killed?: unknown; signal?: unknown }
  return (
    record.name === 'TimeoutError' ||
    record.code === 'ETIMEDOUT' ||
    (record.killed === true && (record.signal === 'SIGKILL' || record.signal === 'SIGTERM'))
  )
}

function cacheKeyForEnv(env: NodeJS.ProcessEnv): string {
  return `${env.TUFF_DISABLE_NATIVE_OCR ?? ''}\0${env.TUFF_TESSERACT_PATH ?? ''}\0${env.PATH ?? ''}`
}

export async function probeLinuxTesseractOcr(
  deps: LinuxTesseractDeps = {}
): Promise<CoreNativeOcrSupport> {
  const env = deps.env ?? process.env
  if (env.TUFF_DISABLE_NATIVE_OCR === '1') {
    return {
      supported: false,
      platform: 'linux',
      engine: LINUX_OCR_ENGINE,
      reason: 'disabled-by-env',
      reasonCode: 'OCR_DISABLED_BY_ENV'
    }
  }

  let binary: string
  try {
    binary = resolveTesseractBinaryOverride(env)
  } catch (error) {
    return {
      supported: false,
      platform: 'linux',
      engine: LINUX_OCR_ENGINE,
      reason: error instanceof Error ? error.message : String(error),
      reasonCode: 'LINUX_OCR_PROBE_FAILED',
      availableLanguages: [],
      recovery: LINUX_OCR_RECOVERY_HINT
    }
  }

  const runExecFile = deps.execFile ?? defaultExecFile
  let resolvedBinary = binary

  if (binary === 'tesseract') {
    try {
      const whichOut = await runExecFile('which', ['tesseract'], {
        timeout: LINUX_OCR_PROBE_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024,
        encoding: 'utf8'
      })
      const candidate = whichOut.stdout.trim().split(/\r?\n/)[0]?.trim()
      if (candidate && path.isAbsolute(candidate)) {
        resolvedBinary = candidate
      }
    } catch (error) {
      // `which` exits 1 when tesseract is absent; still fall through if `which` itself is missing,
      // and let the direct `tesseract --list-langs` probe decide authoritatively.
      const code = readErrorCode(error)
      if (code !== 'ENOENT') {
        // `which` ran and reported not found; fail fast only if no direct binary answers below.
      }
    }
  }

  try {
    const { stdout, stderr } = await runExecFile(resolvedBinary, ['--list-langs'], {
      timeout: LINUX_OCR_PROBE_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 256 * 1024,
      encoding: 'utf8'
    })
    return buildSupportFromListLangs(resolvedBinary, `${stdout}\n${stderr}`)
  } catch (error) {
    const code = readErrorCode(error)
    if (code === 'ENOENT') {
      return buildMissingBinarySupport('tesseract-not-installed')
    }
    if (code === 'EACCES') {
      return buildMissingBinarySupport('tesseract-not-executable')
    }
    const output = extractProcessOutput(error)
    const parsed = parseTesseractListLangs(output)
    if (usableRecognitionLanguages(parsed).length > 0) {
      return {
        supported: true,
        platform: 'linux',
        engine: LINUX_OCR_ENGINE,
        binaryPath: resolvedBinary,
        availableLanguages: parsed
      }
    }
    return {
      supported: false,
      platform: 'linux',
      engine: LINUX_OCR_ENGINE,
      binaryPath: resolvedBinary,
      reason: 'tesseract-list-langs-failed',
      reasonCode: 'LINUX_OCR_TESSDATA_MISSING',
      availableLanguages: parsed,
      recovery: LINUX_OCR_RECOVERY_HINT
    }
  }
}

export function probeLinuxTesseractOcrSync(deps: LinuxTesseractDeps = {}): CoreNativeOcrSupport {
  const env = deps.env ?? process.env
  const now = deps.now ?? Date.now
  const useCache = !deps.execFileSync && !deps.env && !deps.now
  const envKey = cacheKeyForEnv(env)

  if (env.TUFF_DISABLE_NATIVE_OCR === '1') {
    return {
      supported: false,
      platform: 'linux',
      engine: LINUX_OCR_ENGINE,
      reason: 'disabled-by-env',
      reasonCode: 'OCR_DISABLED_BY_ENV'
    }
  }

  if (useCache && probeCache && probeCache.envKey === envKey && probeCache.expiresAt > now()) {
    return probeCache.value
  }

  const recordCache = (result: CoreNativeOcrSupport): CoreNativeOcrSupport => {
    if (useCache) {
      probeCache = {
        value: result,
        expiresAt: now() + LINUX_OCR_PROBE_CACHE_TTL_MS,
        envKey
      }
    }
    return result
  }

  let binary: string
  try {
    binary = resolveTesseractBinaryOverride(env)
  } catch (error) {
    return recordCache({
      supported: false,
      platform: 'linux',
      engine: LINUX_OCR_ENGINE,
      reason: error instanceof Error ? error.message : String(error),
      reasonCode: 'LINUX_OCR_PROBE_FAILED',
      availableLanguages: [],
      recovery: LINUX_OCR_RECOVERY_HINT
    })
  }

  const runExecFileSync = deps.execFileSync ?? defaultExecFileSync
  let resolvedBinary = binary

  if (binary === 'tesseract') {
    try {
      const whichOut = runExecFileSync('which', ['tesseract'], {
        timeout: LINUX_OCR_PROBE_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
        encoding: 'utf8'
      })
      const candidate = whichOut.trim().split(/\r?\n/)[0]?.trim()
      if (candidate && path.isAbsolute(candidate)) {
        resolvedBinary = candidate
      }
    } catch {
      // Fall through to direct `tesseract --list-langs` probe.
    }
  }

  try {
    const stdout = runExecFileSync(resolvedBinary, ['--list-langs'], {
      timeout: LINUX_OCR_PROBE_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      encoding: 'utf8'
    })
    return recordCache(buildSupportFromListLangs(resolvedBinary, stdout))
  } catch (error) {
    const code = readErrorCode(error)
    if (code === 'ENOENT') {
      return recordCache(buildMissingBinarySupport('tesseract-not-installed'))
    }
    if (code === 'EACCES') {
      return recordCache(buildMissingBinarySupport('tesseract-not-executable'))
    }
    const output = extractProcessOutput(error)
    const parsed = parseTesseractListLangs(output)
    if (usableRecognitionLanguages(parsed).length > 0) {
      return recordCache({
        supported: true,
        platform: 'linux',
        engine: LINUX_OCR_ENGINE,
        binaryPath: resolvedBinary,
        availableLanguages: parsed
      })
    }
    return recordCache({
      supported: false,
      platform: 'linux',
      engine: LINUX_OCR_ENGINE,
      binaryPath: resolvedBinary,
      reason: 'tesseract-list-langs-failed',
      reasonCode: 'LINUX_OCR_TESSDATA_MISSING',
      availableLanguages: parsed,
      recovery: LINUX_OCR_RECOVERY_HINT
    })
  }
}

/**
 * Unified CoreApp native OCR availability check.
 * Preserves macOS/Windows N-API probing and activates the Linux system `tesseract` probe when
 * running on Linux where the native C++ stub reports `platform-not-supported`.
 */
export function getCoreNativeOcrSupport(deps: LinuxTesseractDeps = {}): CoreNativeOcrSupport {
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform

  if (env.TUFF_DISABLE_NATIVE_OCR === '1') {
    return {
      supported: false,
      platform,
      reason: 'disabled-by-env',
      reasonCode: 'OCR_DISABLED_BY_ENV'
    }
  }

  const readNativeSupport = deps.getNativeSupport ?? getNativeOcrSupport
  let nativeSupport: NativeOcrSupport | null = null
  try {
    nativeSupport = readNativeSupport()
  } catch {
    if (platform !== 'linux') {
      return {
        supported: false,
        platform,
        reason: 'native-ocr-probe-failed',
        reasonCode: 'LINUX_OCR_PROBE_FAILED'
      }
    }
  }

  if (nativeSupport?.supported) {
    return {
      ...nativeSupport,
      engine:
        nativeSupport.platform === 'darwin'
          ? 'apple-vision'
          : nativeSupport.platform === 'win32'
            ? 'windows-ocr'
            : undefined
    }
  }

  if (platform === 'linux') {
    if (nativeSupport?.reason === 'disabled-by-env') {
      return nativeSupport
    }
    return probeLinuxTesseractOcrSync(deps)
  }

  return nativeSupport ?? { supported: false, platform, reason: 'unsupported' }
}

async function readBoundedImageFile(rawPath: string): Promise<Buffer> {
  const trimmed = rawPath.trim()
  if (!trimmed) {
    throw createOcrError('ERR_OCR_DECODE_FAILED', 'Image filePath is empty')
  }
  if (/[\r\n\0]/.test(trimmed) || !path.isAbsolute(trimmed)) {
    throw createOcrError('ERR_OCR_INVALID_REQUEST', 'Image filePath must be a valid absolute path')
  }

  let linkStat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    linkStat = await fs.lstat(trimmed)
  } catch (error) {
    throw createOcrError(
      'ERR_OCR_FILE_READ_FAILED',
      `Failed to stat image file: ${error instanceof Error ? error.message : String(error)}`
    )
  }

  if (linkStat.isSymbolicLink()) {
    throw createOcrError('ERR_OCR_FILE_READ_FAILED', 'OCR image path must not be a symbolic link')
  }
  if (!linkStat.isFile()) {
    throw createOcrError('ERR_OCR_FILE_READ_FAILED', 'OCR image path is not a regular file')
  }
  if (linkStat.size === 0) {
    throw createOcrError('ERR_OCR_DECODE_FAILED', 'Image payload is empty')
  }
  if (linkStat.size > LINUX_OCR_MAX_IMAGE_BYTES) {
    throw createOcrError(
      'ERR_OCR_DECODE_FAILED',
      `Image file exceeds byte limit: ${linkStat.size} > ${LINUX_OCR_MAX_IMAGE_BYTES}`
    )
  }

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    handle = await fs.open(trimmed, openFlags)
    const fileStat = await handle.stat()
    if (!fileStat.isFile()) {
      throw createOcrError('ERR_OCR_FILE_READ_FAILED', 'OCR image path is not a regular file')
    }
    if (fileStat.dev !== linkStat.dev || fileStat.ino !== linkStat.ino) {
      throw createOcrError('ERR_OCR_FILE_READ_FAILED', 'OCR image file changed during open')
    }
    if (fileStat.size === 0) {
      throw createOcrError('ERR_OCR_DECODE_FAILED', 'Image payload is empty')
    }
    if (fileStat.size > LINUX_OCR_MAX_IMAGE_BYTES) {
      throw createOcrError(
        'ERR_OCR_DECODE_FAILED',
        `Image file exceeds byte limit: ${fileStat.size} > ${LINUX_OCR_MAX_IMAGE_BYTES}`
      )
    }

    const buffer = Buffer.allocUnsafe(fileStat.size)
    let offset = 0
    while (offset < fileStat.size) {
      const { bytesRead } = await handle.read(buffer, offset, fileStat.size - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    const sliced = buffer.subarray(0, offset)
    if (sliced.byteLength === 0) {
      throw createOcrError('ERR_OCR_DECODE_FAILED', 'Image payload is empty')
    }
    return sliced
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
      if (error.code.startsWith('ERR_OCR_')) {
        throw error
      }
    }
    throw createOcrError(
      'ERR_OCR_FILE_READ_FAILED',
      `Failed to read image file: ${error instanceof Error ? error.message : String(error)}`
    )
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

async function resolveImageBytes(options: LinuxTesseractRequestOptions): Promise<Buffer> {
  if (typeof options.filePath === 'string' && options.filePath.trim().length > 0) {
    return await readBoundedImageFile(options.filePath)
  }
  if (options.image instanceof Uint8Array) {
    if (options.image.byteLength === 0) {
      throw createOcrError('ERR_OCR_DECODE_FAILED', 'Image payload is empty')
    }
    if (options.image.byteLength > LINUX_OCR_MAX_IMAGE_BYTES) {
      throw createOcrError(
        'ERR_OCR_DECODE_FAILED',
        `Image payload exceeds byte limit: ${options.image.byteLength} > ${LINUX_OCR_MAX_IMAGE_BYTES}`
      )
    }
    return Buffer.isBuffer(options.image)
      ? options.image
      : Buffer.from(options.image.buffer, options.image.byteOffset, options.image.byteLength)
  }
  throw createOcrError('ERR_OCR_INVALID_REQUEST', 'OCR request requires filePath or image Buffer')
}

export async function recognizeImageWithLinuxTesseract(
  options: LinuxTesseractRequestOptions,
  invocation: LinuxTesseractInvocationOptions = {}
): Promise<CoreNativeOcrResult> {
  const signal = invocation.signal
  if (signal?.aborted) {
    throw createOcrError('OCR_PROCESS_ABORTED', 'OCR process request was aborted before it started')
  }

  const deps = invocation.deps ?? {}
  const probe = await probeLinuxTesseractOcr(deps)
  if (!probe.supported) {
    const recovery = probe.recovery ?? LINUX_OCR_RECOVERY_HINT
    throw createOcrError(
      'ERR_OCR_ENGINE_UNAVAILABLE',
      `Native OCR unavailable on linux: ${probe.reason ?? 'tesseract-not-installed'} (${recovery})`,
      {
        reasonCode: probe.reasonCode ?? 'LINUX_OCR_TESSERACT_MISSING',
        recovery
      }
    )
  }

  const imageBytes = await resolveImageBytes(options)
  if (signal?.aborted) {
    throw createOcrError('OCR_PROCESS_ABORTED', 'OCR process request was aborted')
  }

  const timeoutMs =
    typeof invocation.timeoutMs === 'number' &&
    Number.isFinite(invocation.timeoutMs) &&
    invocation.timeoutMs > 0
      ? invocation.timeoutMs
      : LINUX_OCR_DEFAULT_TIMEOUT_MS
  const language = mapLanguageHintToTesseract(options.languageHint, probe.availableLanguages ?? [])
  const binaryPath = probe.binaryPath || 'tesseract'
  const runExecFile = deps.execFile ?? defaultExecFile
  const startedAt = Date.now()

  const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-linux-ocr-'))
  await fs.chmod(stagingDir, 0o700).catch(() => undefined)
  const stagedImagePath = path.join(stagingDir, 'input.img')

  try {
    await fs.writeFile(stagedImagePath, imageBytes, { mode: 0o600 })
    const args = buildTesseractArgs(stagedImagePath, language)

    let stdout: string
    try {
      const result = await runExecFile(binaryPath, args, {
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: LINUX_OCR_MAX_BUFFER_BYTES,
        signal,
        encoding: 'utf8'
      })
      stdout = result.stdout
    } catch (error) {
      if (isAbortError(error, signal)) {
        throw createOcrError('OCR_PROCESS_ABORTED', 'OCR process request was aborted')
      }
      if (isTimeoutError(error)) {
        throw createOcrError('OCR_PROCESS_TIMEOUT', `OCR process timed out after ${timeoutMs}ms`)
      }
      const code = readErrorCode(error)
      if (code === 'ENOENT' || code === 'EACCES') {
        throw createOcrError(
          'ERR_OCR_ENGINE_UNAVAILABLE',
          `Native OCR unavailable on linux: tesseract execution failed (${LINUX_OCR_RECOVERY_HINT})`,
          {
            reasonCode: 'LINUX_OCR_TESSERACT_MISSING',
            recovery: LINUX_OCR_RECOVERY_HINT
          }
        )
      }
      const stderr = extractProcessOutput(error).trim()
      const lower = stderr.toLowerCase()
      if (
        lower.includes('pixread') ||
        lower.includes('failed to read') ||
        lower.includes('cannot read') ||
        lower.includes('unsupported image') ||
        lower.includes('error in pix')
      ) {
        throw createOcrError(
          'ERR_OCR_DECODE_FAILED',
          stderr || 'Linux Tesseract OCR failed to decode image'
        )
      }
      throw createOcrError(
        'ERR_OCR_RECOGNIZE_FAILED',
        stderr || (error instanceof Error ? error.message : 'Linux Tesseract OCR failed')
      )
    }

    const parsed = parseTesseractTsv(stdout, {
      includeLayout: options.includeLayout,
      maxBlocks: options.maxBlocks
    })

    return {
      text: parsed.text,
      ...(parsed.confidence !== undefined ? { confidence: parsed.confidence } : {}),
      language,
      ...(parsed.blocks ? { blocks: parsed.blocks } : {}),
      engine: LINUX_OCR_ENGINE,
      durationMs: Math.max(0, Date.now() - startedAt)
    }
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
