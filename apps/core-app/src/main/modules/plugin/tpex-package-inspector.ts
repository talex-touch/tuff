import type {
  IManifest,
  PluginPackageEntry,
  PluginPackageExpectedIdentity,
  PluginPackagePolicyResult,
  PluginSecurityScanFile,
  PluginSecurityScanReport
} from '@talex-touch/utils/plugin'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import {
  formatPluginPackageViolation,
  isPluginSecurityScanTextPath,
  PLUGIN_PACKAGE_MAX_ARCHIVE_BYTES,
  PLUGIN_PACKAGE_MAX_ENTRY_BYTES,
  PLUGIN_PACKAGE_MAX_ENTRY_COUNT,
  PLUGIN_PACKAGE_MAX_EXPANDED_BYTES,
  PLUGIN_SECURITY_MAX_FILE_INSPECTION_BYTES,
  scanPluginPackage,
  validatePluginPackagePolicy
} from '@talex-touch/utils/plugin'
import fse from 'fs-extra'
import { verifyManifestFileMapIntegrity } from './npm-tarball-inspector'
import { getPluginSdkHardCutGate, SDKAPI_BLOCKED_CODE } from './sdkapi-hard-cut-gate'

const TAR_BLOCK_SIZE = 512
const TAR_NAME_BYTES = 100
const TAR_PREFIX_OFFSET = 345
const TAR_PREFIX_BYTES = 155
const TAR_MAX_METADATA_BLOCK_BYTES = 64 * 1024

export class TpexPackageInspectorError extends Error {
  readonly code: string

  constructor(code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'TpexPackageInspectorError'
    this.code = code
  }
}

export interface InspectTpexPackageInput {
  filePath?: string
  buffer?: Buffer
  expected?: PluginPackageExpectedIdentity
  expectedArtifactSha256?: string
}

export function isTpexPackagePath(filePath?: string | null): boolean {
  return typeof filePath === 'string' && filePath.trim().toLowerCase().endsWith('.tpex')
}

export interface TpexPackageInspectionResult {
  manifest: IManifest
  artifactSha256: string
  archiveSize: number
  fileMapSha256?: string
  packagePolicy: Extract<PluginPackagePolicyResult, { ok: true }>
  securityScan: PluginSecurityScanReport
  entries: readonly PluginPackageEntry[]
}

interface PaxAttributes {
  path?: string
  size?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

function readTarString(block: Buffer, start: number, length: number): string {
  return block
    .subarray(start, start + length)
    .toString('utf8')
    .replace(/\0.*$/s, '')
}

function readTarSize(block: Buffer): number {
  const field = block.subarray(124, 136)
  if ((field[0]! & 0x80) !== 0) {
    if ((field[0]! & 0x40) !== 0) return -1
    let value = field[0]! & 0x7f
    for (let index = 1; index < field.length; index += 1) {
      value = value * 256 + field[index]!
      if (!Number.isSafeInteger(value)) return -1
    }
    return value
  }
  const raw = readTarString(block, 124, 12).trim()
  if (!raw) return 0
  if (!/^[0-7]+$/.test(raw)) return -1
  const value = Number.parseInt(raw, 8)
  return Number.isSafeInteger(value) ? value : -1
}

function isEmptyBlock(block: Buffer): boolean {
  for (let index = 0; index < block.length; index += 1) {
    if (block[index] !== 0) return false
  }
  return true
}

function verifyTarHeaderChecksum(block: Buffer): boolean {
  const rawChecksum = readTarString(block, 148, 8).trim()
  if (!rawChecksum || !/^[0-7]+$/.test(rawChecksum)) return false
  const expected = Number.parseInt(rawChecksum, 8)
  let unsignedSum = 0
  let signedSum = 0
  for (let index = 0; index < TAR_BLOCK_SIZE; index += 1) {
    const byte = index >= 148 && index < 156 ? 0x20 : block[index]!
    unsignedSum += byte
    signedSum += byte >= 128 ? byte - 256 : byte
  }
  return expected === unsignedSum || expected === signedSum
}

function mapTarEntryType(typeFlag: string): PluginPackageEntry['type'] {
  if (typeFlag === '' || typeFlag === '0' || typeFlag === '7') return 'file'
  if (typeFlag === '5') return 'directory'
  if (typeFlag === '1') return 'hardlink'
  if (typeFlag === '2') return 'symlink'
  if (typeFlag === '3' || typeFlag === '4') return 'device'
  if (typeFlag === '6') return 'fifo'
  return 'other'
}

function parsePaxRecords(data: Buffer): PaxAttributes {
  const attrs: PaxAttributes = {}
  let offset = 0
  while (offset < data.length) {
    const spaceIndex = data.indexOf(0x20, offset)
    if (spaceIndex <= offset) {
      throw new TpexPackageInspectorError('PLUGIN_PACKAGE_UNREADABLE', 'Malformed PAX header')
    }
    const lenStr = data.subarray(offset, spaceIndex).toString('ascii')
    if (!/^\d+$/.test(lenStr)) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_UNREADABLE',
        'Malformed PAX record length'
      )
    }
    const recordLength = Number.parseInt(lenStr, 10)
    if (
      !Number.isSafeInteger(recordLength) ||
      recordLength <= 0 ||
      offset + recordLength > data.length
    ) {
      throw new TpexPackageInspectorError('PLUGIN_PACKAGE_UNREADABLE', 'Out-of-bounds PAX record')
    }
    const recordEnd = offset + recordLength
    const body = data.subarray(spaceIndex + 1, recordEnd).toString('utf8')
    if (!body.endsWith('\n')) {
      throw new TpexPackageInspectorError('PLUGIN_PACKAGE_UNREADABLE', 'Unterminated PAX record')
    }
    const trimmed = body.slice(0, -1)
    const eqIndex = trimmed.indexOf('=')
    if (eqIndex > 0) {
      const key = trimmed.slice(0, eqIndex)
      const value = trimmed.slice(eqIndex + 1)
      if (key === 'path') {
        attrs.path = value
      } else if (key === 'size' && /^\d+$/.test(value)) {
        const parsedSize = Number.parseInt(value, 10)
        if (Number.isSafeInteger(parsedSize) && parsedSize >= 0) {
          attrs.size = parsedSize
        }
      }
    }
    offset = recordEnd
  }
  return attrs
}

function hasNodeModulesSegment(rawPath: string): boolean {
  return rawPath.split('/').some((segment) => segment.trim().toLowerCase() === 'node_modules')
}

function parseTpexTarArchive(buffer: Buffer): {
  entries: PluginPackageEntry[]
  files: Map<string, Buffer>
} {
  if (buffer.length < TAR_BLOCK_SIZE || buffer.length % TAR_BLOCK_SIZE !== 0) {
    throw new TpexPackageInspectorError(
      'PLUGIN_PACKAGE_UNREADABLE',
      'TPEX tar archive is truncated or not 512-byte aligned'
    )
  }

  const entries: PluginPackageEntry[] = []
  const files = new Map<string, Buffer>()
  let expandedBytes = 0
  let globalPax: PaxAttributes = {}
  let nextPax: PaxAttributes | null = null
  let nextLongName: string | null = null

  for (let offset = 0; offset + TAR_BLOCK_SIZE <= buffer.length; ) {
    const header = buffer.subarray(offset, offset + TAR_BLOCK_SIZE)
    offset += TAR_BLOCK_SIZE

    if (isEmptyBlock(header)) {
      const remainder = buffer.subarray(offset)
      for (let idx = 0; idx < remainder.length; idx += 1) {
        if (remainder[idx] !== 0) {
          throw new TpexPackageInspectorError(
            'PLUGIN_PACKAGE_UNREADABLE',
            'Unexpected non-zero data after tar end-of-archive block'
          )
        }
      }
      break
    }

    if (!verifyTarHeaderChecksum(header)) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_UNREADABLE',
        'Invalid tar header checksum'
      )
    }

    const baseName = readTarString(header, 0, TAR_NAME_BYTES)
    const prefix = readTarString(header, TAR_PREFIX_OFFSET, TAR_PREFIX_BYTES)
    const headerPath = prefix
      ? prefix.endsWith('/')
        ? `${prefix}${baseName}`
        : `${prefix}/${baseName}`
      : baseName
    const headerSize = readTarSize(header)
    const typeFlag = readTarString(header, 156, 1)

    if (headerSize < 0) {
      throw new TpexPackageInspectorError('PLUGIN_PACKAGE_UNREADABLE', 'Invalid tar entry size')
    }

    const resolvedSize =
      typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L' || typeFlag === 'K'
        ? headerSize
        : (nextPax?.size ?? globalPax.size ?? headerSize)

    if (!Number.isSafeInteger(resolvedSize) || resolvedSize < 0) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_UNREADABLE',
        'Invalid resolved tar entry size'
      )
    }

    const dataEnd = offset + resolvedSize
    const padding = (TAR_BLOCK_SIZE - (resolvedSize % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE
    const nextOffset = dataEnd + padding
    if (!Number.isSafeInteger(nextOffset) || nextOffset > buffer.length) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_UNREADABLE',
        'Tar entry payload exceeds archive bounds'
      )
    }

    const payload = buffer.subarray(offset, dataEnd)
    offset = nextOffset

    if (typeFlag === 'x' || typeFlag === 'g') {
      if (resolvedSize > TAR_MAX_METADATA_BLOCK_BYTES) {
        throw new TpexPackageInspectorError(
          'PLUGIN_PACKAGE_UNREADABLE',
          'PAX extended header exceeds safety limit'
        )
      }
      const paxAttrs = parsePaxRecords(payload)
      if (typeFlag === 'g') {
        globalPax = { ...globalPax, ...paxAttrs }
      } else {
        nextPax = { ...(nextPax ?? {}), ...paxAttrs }
      }
      continue
    }

    if (typeFlag === 'L') {
      if (resolvedSize > TAR_MAX_METADATA_BLOCK_BYTES) {
        throw new TpexPackageInspectorError(
          'PLUGIN_PACKAGE_UNREADABLE',
          'GNU LongName header exceeds safety limit'
        )
      }
      nextLongName = payload.toString('utf8').replace(/\0.*$/s, '')
      continue
    }

    if (typeFlag === 'K') {
      if (resolvedSize > TAR_MAX_METADATA_BLOCK_BYTES) {
        throw new TpexPackageInspectorError(
          'PLUGIN_PACKAGE_UNREADABLE',
          'GNU LongLink header exceeds safety limit'
        )
      }
      continue
    }

    const rawPath = nextLongName ?? nextPax?.path ?? globalPax.path ?? headerPath
    nextLongName = null
    nextPax = null

    const entryType = mapTarEntryType(typeFlag)
    entries.push({
      path: rawPath,
      type: entryType,
      size: resolvedSize
    })

    if (entries.length > PLUGIN_PACKAGE_MAX_ENTRY_COUNT) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_ENTRY_COUNT_EXCEEDED',
        `TPEX entry count exceeds limit (${PLUGIN_PACKAGE_MAX_ENTRY_COUNT})`
      )
    }

    if (hasNodeModulesSegment(rawPath)) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_NODE_MODULES_FORBIDDEN',
        `TPEX archive must not bundle node_modules ("${rawPath}")`
      )
    }

    if (entryType === 'file') {
      if (resolvedSize > PLUGIN_PACKAGE_MAX_ENTRY_BYTES) {
        throw new TpexPackageInspectorError(
          'PLUGIN_PACKAGE_ENTRY_TOO_LARGE',
          `Entry "${rawPath}" exceeds max file size (${PLUGIN_PACKAGE_MAX_ENTRY_BYTES})`
        )
      }
      expandedBytes += resolvedSize
      if (expandedBytes > PLUGIN_PACKAGE_MAX_EXPANDED_BYTES) {
        throw new TpexPackageInspectorError(
          'PLUGIN_PACKAGE_EXPANDED_SIZE_EXCEEDED',
          `TPEX expanded bytes exceed limit (${PLUGIN_PACKAGE_MAX_EXPANDED_BYTES})`
        )
      }
      if (!files.has(rawPath)) {
        files.set(rawPath, Buffer.from(payload))
      }
    }
  }

  return { entries, files }
}

function buildSecurityScanFiles(files: ReadonlyMap<string, Buffer>): PluginSecurityScanFile[] {
  const scanFiles: PluginSecurityScanFile[] = []
  for (const [filePath, content] of files.entries()) {
    const isText = isPluginSecurityScanTextPath(filePath)
    const truncated = isText && content.length > PLUGIN_SECURITY_MAX_FILE_INSPECTION_BYTES
    scanFiles.push({
      path: filePath,
      size: content.length,
      sha256: sha256Hex(content),
      kind: isText ? 'text' : 'binary',
      ...(isText
        ? {
            text: content.subarray(0, PLUGIN_SECURITY_MAX_FILE_INSPECTION_BYTES).toString('utf8'),
            ...(truncated ? { truncated: true } : {})
          }
        : {})
    })
  }
  return scanFiles
}

/**
 * Inspects a `.tpex` plugin archive strictly in memory before any files are extracted to disk.
 *
 * Fail-closed verification pipeline:
 * 1. Archive existence and size bounds
 * 2. Bounded POSIX/ustar/PAX/GNU-LongName tar parsing (rejecting symlinks/links/traversal/node_modules)
 * 3. `manifest.json` JSON parsing and `validatePluginPackagePolicy({ profile: 'staged-package' })`
 * 4. Host `sdkapi` hard-cut gate
 * 5. Strict `manifest._files` per-file SHA-256 and `manifest._signature` digest check
 * 6. Static security scan (`scanPluginPackage`) failing closed on `blocked` / `unavailable`
 */
export async function inspectTpexPackage(
  input: InspectTpexPackageInput
): Promise<TpexPackageInspectionResult> {
  let archiveBuffer: Buffer
  if (input.buffer) {
    if (input.buffer.length === 0) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_ARCHIVE_SIZE_INVALID',
        'TPEX buffer is empty'
      )
    }
    if (input.buffer.length > PLUGIN_PACKAGE_MAX_ARCHIVE_BYTES) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_ARCHIVE_SIZE_EXCEEDED',
        `TPEX size ${input.buffer.length} exceeds limit ${PLUGIN_PACKAGE_MAX_ARCHIVE_BYTES}`
      )
    }
    archiveBuffer = input.buffer
  } else if (input.filePath) {
    const stat = await fse.stat(input.filePath).catch(() => null)
    if (!stat || !stat.isFile()) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_UNREADABLE',
        'TPEX file does not exist or is not a regular file'
      )
    }
    if (stat.size === 0) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_ARCHIVE_SIZE_INVALID',
        'TPEX file is empty'
      )
    }
    if (stat.size > PLUGIN_PACKAGE_MAX_ARCHIVE_BYTES) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_ARCHIVE_SIZE_EXCEEDED',
        `TPEX file size ${stat.size} exceeds limit ${PLUGIN_PACKAGE_MAX_ARCHIVE_BYTES}`
      )
    }
    archiveBuffer = await fse.readFile(input.filePath)
  } else {
    throw new TpexPackageInspectorError(
      'PLUGIN_PACKAGE_UNREADABLE',
      'Either filePath or buffer must be provided'
    )
  }

  const artifactSha256 = sha256Hex(archiveBuffer)
  if (typeof input.expectedArtifactSha256 === 'string' && input.expectedArtifactSha256.trim()) {
    const expectedSha = input.expectedArtifactSha256.trim().toLowerCase()
    if (artifactSha256 !== expectedSha) {
      throw new TpexPackageInspectorError(
        'PLUGIN_PACKAGE_ARTIFACT_DIGEST_MISMATCH',
        'TPEX package digest changed before extraction'
      )
    }
  }
  const parsedTar = parseTpexTarArchive(archiveBuffer)

  const manifestBuffer = parsedTar.files.get('manifest.json')
  if (!manifestBuffer) {
    throw new TpexPackageInspectorError(
      'PLUGIN_MANIFEST_NOT_FOUND',
      'TPEX archive does not contain a root manifest.json'
    )
  }

  let manifestObj: Record<string, unknown>
  try {
    const parsed = JSON.parse(manifestBuffer.toString('utf8')) as unknown
    if (!isRecord(parsed)) {
      throw new Error('manifest root is not an object')
    }
    manifestObj = parsed
  } catch {
    throw new TpexPackageInspectorError(
      'PLUGIN_PACKAGE_MANIFEST_INVALID',
      'manifest.json is not valid JSON'
    )
  }

  const declaredPluginName =
    typeof manifestObj.name === 'string' && manifestObj.name.trim().length > 0
      ? manifestObj.name.trim()
      : ''
  if (declaredPluginName) {
    const preGate = getPluginSdkHardCutGate(declaredPluginName, manifestObj.sdkapi)
    if (preGate.blocked) {
      throw new TpexPackageInspectorError(
        SDKAPI_BLOCKED_CODE,
        preGate.message || `Plugin "${declaredPluginName}" is blocked by the sdkapi hard-cut gate.`
      )
    }
  }

  const packagePolicy = validatePluginPackagePolicy({
    profile: 'staged-package',
    manifest: manifestObj,
    entries: parsedTar.entries,
    archiveSize: archiveBuffer.length,
    expected: input.expected
  })

  if (!packagePolicy.ok) {
    const first = packagePolicy.violations[0]
    throw new TpexPackageInspectorError(
      first?.code ?? 'PLUGIN_PACKAGE_POLICY_REJECTED',
      first ? formatPluginPackageViolation(first) : 'TPEX package policy validation failed'
    )
  }

  const pluginName = declaredPluginName || 'unknown'
  const sdkGate = getPluginSdkHardCutGate(pluginName, manifestObj.sdkapi)
  if (sdkGate.blocked) {
    throw new TpexPackageInspectorError(
      SDKAPI_BLOCKED_CODE,
      sdkGate.message || `Plugin "${pluginName}" is blocked by the sdkapi hard-cut gate.`
    )
  }

  const fileMapResult = verifyManifestFileMapIntegrity(manifestObj, parsedTar.files)
  if (!fileMapResult.valid || !fileMapResult.stamped) {
    throw new TpexPackageInspectorError(
      'PLUGIN_PACKAGE_INTEGRITY_INVALID',
      fileMapResult.reason ?? 'manifest._files and manifest._signature integrity check failed'
    )
  }

  const securityScan = scanPluginPackage({
    artifactSha256,
    policyVersion: packagePolicy.policyVersion,
    policyPassed: true,
    manifest: manifestObj,
    files: buildSecurityScanFiles(parsedTar.files)
  })

  if (securityScan.decision === 'unavailable') {
    throw new TpexPackageInspectorError(
      'PLUGIN_SCAN_UNAVAILABLE',
      securityScan.failure?.code ?? 'Security scan engine unavailable'
    )
  }
  if (securityScan.decision === 'blocked') {
    const firstFinding = securityScan.findings.find((finding) => !finding.waiver)
    throw new TpexPackageInspectorError(
      'PLUGIN_SCAN_BLOCKED',
      firstFinding
        ? `${firstFinding.code} at ${firstFinding.location.path}`
        : 'Package blocked by static security scan'
    )
  }

  return {
    manifest: manifestObj as unknown as IManifest,
    artifactSha256,
    archiveSize: archiveBuffer.length,
    ...(fileMapResult.fileMapSha256 ? { fileMapSha256: fileMapResult.fileMapSha256 } : {}),
    packagePolicy,
    securityScan,
    entries: parsedTar.entries
  }
}
