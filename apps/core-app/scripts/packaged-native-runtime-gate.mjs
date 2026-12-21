#!/usr/bin/env node
import { createHash, createPublicKey, verify } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const LINUX_SEARCH_BACKENDS = Object.freeze(['plocate', 'fd', 'tracker', 'baloo'])
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i

export function sha256File(filePath) {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

export function canonicalizeManifestForSigning(manifest) {
  const clone = { ...manifest }
  delete clone.signature
  const sortedKeys = Object.keys(clone).sort()
  const ordered = {}
  for (const key of sortedKeys) {
    if (key === 'modelFiles' && clone.modelFiles && typeof clone.modelFiles === 'object') {
      const sortedModels = {}
      for (const modelKey of Object.keys(clone.modelFiles).sort()) {
        sortedModels[modelKey] = clone.modelFiles[modelKey]
      }
      ordered[key] = sortedModels
    } else {
      ordered[key] = clone[key]
    }
  }
  return JSON.stringify(ordered)
}

/**
 * Verifies B1 local EmbeddingGemma 2 helper signed release manifest & SHA-256 checksums on disk.
 */
export function verifyLocalEmbeddingManifest(options) {
  const { manifest, publicKeyPem, signatureBase64, verifyFilesOnDisk = true } = options ?? {}
  const failures = []

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { passed: false, failures: ['EMBEDDING_MANIFEST_INVALID_OBJECT'] }
  }
  if (manifest.version !== 1)
    failures.push(`EMBEDDING_MANIFEST_VERSION:${String(manifest.version)}`)
  if (typeof manifest.helperVersion !== 'string' || !manifest.helperVersion.trim()) {
    failures.push('EMBEDDING_MANIFEST_MISSING_HELPER_VERSION')
  }
  if (!['darwin', 'linux', 'win32'].includes(manifest.platform)) {
    failures.push(`EMBEDDING_MANIFEST_INVALID_PLATFORM:${String(manifest.platform)}`)
  }
  if (manifest.platform === 'darwin' && manifest.arch === 'x64') {
    failures.push('EMBEDDING_MANIFEST_RETIRED_DARWIN_X64')
  }
  if (!['arm64', 'x64'].includes(manifest.arch)) {
    failures.push(`EMBEDDING_MANIFEST_INVALID_ARCH:${String(manifest.arch)}`)
  }
  if (typeof manifest.helper !== 'string' || !path.isAbsolute(manifest.helper)) {
    failures.push('EMBEDDING_MANIFEST_HELPER_NOT_ABSOLUTE')
  }
  if (
    typeof manifest.helperSha256 !== 'string' ||
    !SHA256_HEX_PATTERN.test(manifest.helperSha256)
  ) {
    failures.push('EMBEDDING_MANIFEST_INVALID_HELPER_SHA256')
  }
  if (typeof manifest.modelDirectory !== 'string' || !path.isAbsolute(manifest.modelDirectory)) {
    failures.push('EMBEDDING_MANIFEST_MODEL_DIR_NOT_ABSOLUTE')
  }

  const effectiveSig = signatureBase64 ?? manifest.signature
  if (publicKeyPem) {
    if (typeof effectiveSig !== 'string' || !effectiveSig.trim()) {
      failures.push('EMBEDDING_MANIFEST_SIGNATURE_MISSING')
    } else {
      try {
        const key = createPublicKey(publicKeyPem)
        const payload = Buffer.from(canonicalizeManifestForSigning(manifest), 'utf8')
        const sigBuf = Buffer.from(effectiveSig, 'base64')
        const algo = key.asymmetricKeyType === 'ed25519' ? null : 'sha256'
        const ok = verify(algo, payload, key, sigBuf)
        if (!ok) failures.push('EMBEDDING_MANIFEST_SIGNATURE_INVALID')
      } catch {
        failures.push('EMBEDDING_MANIFEST_SIGNATURE_INVALID')
      }
    }
  }

  if (
    verifyFilesOnDisk &&
    typeof manifest.helper === 'string' &&
    path.isAbsolute(manifest.helper)
  ) {
    if (!fs.existsSync(manifest.helper)) {
      failures.push(`EMBEDDING_HELPER_MISSING:${manifest.helper}`)
    } else {
      const actualSha = sha256File(manifest.helper)
      if (actualSha.toLowerCase() !== String(manifest.helperSha256 ?? '').toLowerCase()) {
        failures.push(`EMBEDDING_HELPER_SHA256_MISMATCH:${actualSha}`)
      }
    }
    if (manifest.modelFiles && typeof manifest.modelFiles === 'object') {
      for (const [relFile, expectedHash] of Object.entries(manifest.modelFiles)) {
        if (typeof expectedHash !== 'string' || !SHA256_HEX_PATTERN.test(expectedHash)) {
          failures.push(`EMBEDDING_MODEL_INVALID_HASH:${relFile}`)
          continue
        }
        const resolvedModel = path.resolve(manifest.modelDirectory, relFile)
        const rel = path.relative(manifest.modelDirectory, resolvedModel)
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          failures.push(`EMBEDDING_MODEL_PATH_TRAVERSAL:${relFile}`)
          continue
        }
        if (!fs.existsSync(resolvedModel)) {
          failures.push(`EMBEDDING_MODEL_MISSING:${relFile}`)
        } else {
          const actualModelSha = sha256File(resolvedModel)
          if (actualModelSha.toLowerCase() !== expectedHash.toLowerCase()) {
            failures.push(`EMBEDDING_MODEL_SHA256_MISMATCH:${relFile}`)
          }
        }
      }
    }
  }

  return {
    passed: failures.length === 0,
    helperVersion: manifest.helperVersion ?? null,
    platform: manifest.platform ?? null,
    arch: manifest.arch ?? null,
    signatureVerified: Boolean(publicKeyPem) && !failures.some((f) => f.includes('SIGNATURE')),
    failures
  }
}

export function evaluateB1SemanticRecallEvidence(evidence) {
  const failures = []
  if (evidence?.pdfWritePassed !== true) failures.push('B1_PDF_WRITE_FAILED')
  if (evidence?.imageWritePassed !== true) failures.push('B1_IMAGE_WRITE_FAILED')
  if (evidence?.reopenPersistenceVerified !== true) failures.push('B1_REOPEN_PERSISTENCE_FAILED')
  if (Number(evidence?.pdfRecallTopRank ?? 999) !== 1) {
    failures.push(`B1_PDF_RECALL_RANK:${String(evidence?.pdfRecallTopRank)}`)
  }
  if (Number(evidence?.imageRecallTopRank ?? 999) !== 1) {
    failures.push(`B1_IMAGE_RECALL_RANK:${String(evidence?.imageRecallTopRank)}`)
  }
  if (Number(evidence?.cloudFallbackCount ?? -1) !== 0) {
    failures.push(`B1_CLOUD_FALLBACK_NONZERO:${String(evidence?.cloudFallbackCount)}`)
  }
  return {
    passed: failures.length === 0,
    failures
  }
}

/**
 * Evaluates R1/R8 Linux desktop session acceptance (screenshot, OCR, AppImage update rollback,
 * and plocate/fd/tracker/baloo search backend degradation diagnostics).
 */
export function evaluateLinuxDesktopRuntimeGate(evidence) {
  const failures = []
  const sessionType = evidence?.sessionType
  if (sessionType !== 'x11' && sessionType !== 'wayland') {
    failures.push(`LINUX_SESSION_TYPE_INVALID:${String(sessionType)}`)
  }

  const screenshot = evidence?.screenshot ?? {}
  if (
    screenshot.captured !== true ||
    Number(screenshot.width ?? 0) <= 0 ||
    Number(screenshot.height ?? 0) <= 0
  ) {
    failures.push('LINUX_SCREENSHOT_CAPTURE_FAILED')
  }
  if (screenshot.pngMagicValid !== true) {
    failures.push('LINUX_SCREENSHOT_PNG_INVALID')
  }

  const ocr = evidence?.ocr ?? {}
  const ocrRecall = Number(ocr.textRecall ?? 0)
  if (ocr.executed !== true || !Number.isFinite(ocrRecall) || ocrRecall < 0.9) {
    failures.push(`LINUX_OCR_RECALL_FAILED:${ocrRecall}`)
  }

  const update = evidence?.updateRollback ?? {}
  if (update.appImageReplaced !== true) failures.push('LINUX_UPDATE_REPLACE_FAILED')
  if (update.rollbackVerified !== true) failures.push('LINUX_UPDATE_ROLLBACK_FAILED')

  const backends = evidence?.searchBackends ?? {}
  const availableBackends = []
  const degradedBackends = []
  for (const name of LINUX_SEARCH_BACKENDS) {
    const status = backends[name]
    if (!status || typeof status !== 'object') {
      failures.push(`LINUX_BACKEND_STATUS_MISSING:${name}`)
      continue
    }
    if (status.state === 'available') {
      availableBackends.push(name)
    } else if (status.state === 'degraded' || status.state === 'unavailable') {
      degradedBackends.push(name)
      if (typeof status.diagnosticCode !== 'string' || !status.diagnosticCode.trim()) {
        failures.push(`LINUX_BACKEND_MISSING_DIAGNOSTIC_CODE:${name}`)
      }
      if (typeof status.recoveryHint !== 'string' || !status.recoveryHint.trim()) {
        failures.push(`LINUX_BACKEND_MISSING_RECOVERY_HINT:${name}`)
      }
    } else {
      failures.push(`LINUX_BACKEND_INVALID_STATE:${name}:${String(status.state)}`)
    }
  }
  if (availableBackends.length === 0) {
    failures.push('LINUX_NO_AVAILABLE_SEARCH_BACKEND')
  }

  return {
    passed: failures.length === 0,
    sessionType: sessionType ?? null,
    availableBackends,
    degradedBackends,
    failures
  }
}

export function evaluatePackagedNativeRuntimeGate(input) {
  const b1Manifest = input.b1Manifest ? verifyLocalEmbeddingManifest(input.b1Manifest) : null
  const b1Recall = input.b1Recall ? evaluateB1SemanticRecallEvidence(input.b1Recall) : null
  const linuxDesktop = input.linuxDesktop
    ? evaluateLinuxDesktopRuntimeGate(input.linuxDesktop)
    : null

  const checks = {
    ...(b1Manifest ? { b1Manifest } : {}),
    ...(b1Recall ? { b1Recall } : {}),
    ...(linuxDesktop ? { linuxDesktop } : {})
  }
  const failedChecks = Object.entries(checks)
    .filter(([, result]) => !result.passed)
    .map(([name]) => name)

  return {
    schemaVersion: 1,
    gate: 'packaged-native-runtime-b1-r1-r8',
    timestamp: input.timestamp ?? new Date().toISOString(),
    passed: Object.keys(checks).length > 0 && failedChecks.length === 0,
    failedChecks,
    checks
  }
}

function parseCliArgs(argv) {
  const args = { input: null, out: null }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--input' && argv[i + 1]) args.input = argv[++i]
    else if (token === '--out' && argv[i + 1]) args.out = argv[++i]
  }
  return args
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (!args.input) {
    throw new Error('USAGE: provide --input <gate-evidence.json> [--out <report.json>]')
  }
  const parsed = JSON.parse(fs.readFileSync(args.input, 'utf8'))
  const report = evaluatePackagedNativeRuntimeGate(parsed)
  const serialized = `${JSON.stringify(report, null, 2)}\n`
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
    fs.writeFileSync(args.out, serialized, 'utf8')
  }
  process.stdout.write(serialized)
  if (!report.passed) process.exitCode = 1
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isEntrypoint) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
