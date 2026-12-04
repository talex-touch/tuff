import type {
  PluginPackageEntry,
  PluginPackagePolicyResult,
  PluginPackageViolation,
  PluginSecurityScanFile,
} from '@talex-touch/utils/plugin'
import type { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import {
  isPluginSecurityScanTextPath,
  PLUGIN_PACKAGE_MAX_ARCHIVE_BYTES,
  PLUGIN_PACKAGE_MAX_ENTRY_COUNT,
  PLUGIN_PACKAGE_MAX_EXPANDED_BYTES,
  PLUGIN_SECURITY_MAX_FILE_INSPECTION_BYTES,
  validatePluginPackagePolicy,
} from '@talex-touch/utils/plugin'
import fs from 'fs-extra'
import { generateLegacySignature, generateSignature } from './security-util'

const TAR_BLOCK_SIZE = 512
const TAR_NAME_BYTES = 100
const TAR_PREFIX_OFFSET = 345
const TAR_PREFIX_BYTES = 155
const TAR_MAX_METADATA_BLOCK_BYTES = 64 * 1024

export interface TpexSecurityScanInput {
  artifactSha256: string
  manifest: unknown
  policy: PluginPackagePolicyResult
  integrityPassed: boolean
  integrityReason?: string
  files: PluginSecurityScanFile[]
}

interface PaxAttributes {
  path?: string
  size?: number
}

function readTarString(block: Buffer, start: number, length: number): string {
  return block.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '').trim()
}

function readTarSize(block: Buffer): number {
  const field = block.subarray(124, 136)
  if ((field[0]! & 0x80) !== 0) {
    if ((field[0]! & 0x40) !== 0)
      return -1
    let value = field[0]! & 0x7F
    for (let index = 1; index < field.length; index += 1) {
      value = value * 256 + field[index]!
      if (!Number.isSafeInteger(value))
        return -1
    }
    return value
  }
  const value = readTarString(block, 124, 12).replace(/^0+/, '')
  if (!value)
    return 0
  if (!/^[0-7]+$/.test(value))
    return -1
  const parsed = Number.parseInt(value, 8)
  return Number.isSafeInteger(parsed) ? parsed : -1
}

function parsePaxRecords(data: Buffer): PaxAttributes {
  const attrs: PaxAttributes = {}
  let offset = 0
  while (offset < data.length) {
    const spaceIndex = data.indexOf(0x20, offset)
    if (spaceIndex <= offset)
      throw new Error('TPEX archive contains a malformed PAX header.')
    const lenStr = data.subarray(offset, spaceIndex).toString('ascii')
    if (!/^\d+$/.test(lenStr))
      throw new Error('TPEX archive contains a malformed PAX record length.')
    const recordLength = Number.parseInt(lenStr, 10)
    if (!Number.isSafeInteger(recordLength) || recordLength <= 0 || offset + recordLength > data.length)
      throw new Error('TPEX archive contains an out-of-bounds PAX record.')
    const recordEnd = offset + recordLength
    const body = data.subarray(spaceIndex + 1, recordEnd).toString('utf8')
    if (!body.endsWith('\n'))
      throw new Error('TPEX archive contains an unterminated PAX record.')
    const trimmed = body.slice(0, -1)
    const eqIndex = trimmed.indexOf('=')
    if (eqIndex > 0) {
      const key = trimmed.slice(0, eqIndex)
      const value = trimmed.slice(eqIndex + 1)
      if (key === 'path') {
        attrs.path = value
      }
      else if (key === 'size' && /^\d+$/.test(value)) {
        const parsedSize = Number.parseInt(value, 10)
        if (Number.isSafeInteger(parsedSize) && parsedSize >= 0)
          attrs.size = parsedSize
      }
    }
    offset = recordEnd
  }
  return attrs
}

function entryType(typeFlag: string): PluginPackageEntry['type'] {
  if (!typeFlag || typeFlag === '0' || typeFlag === '7')
    return 'file'
  if (typeFlag === '5')
    return 'directory'
  if (typeFlag === '1')
    return 'hardlink'
  if (typeFlag === '2')
    return 'symlink'
  if (typeFlag === '3' || typeFlag === '4')
    return 'device'
  if (typeFlag === '6')
    return 'fifo'
  return 'other'
}

function isEmptyBlock(block: Buffer): boolean {
  return block.every(byte => byte === 0)
}

function verifyTarHeaderChecksum(block: Buffer): boolean {
  const rawChecksum = readTarString(block, 148, 8).trim()
  if (!rawChecksum || !/^[0-7]+$/.test(rawChecksum))
    return false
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

function toScanFile(path: string, content: Buffer): PluginSecurityScanFile {
  const isText = isPluginSecurityScanTextPath(path)
  const truncated = isText && content.length > PLUGIN_SECURITY_MAX_FILE_INSPECTION_BYTES
  return {
    path,
    size: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
    kind: isText ? 'text' : 'binary',
    ...(isText
      ? {
          text: content
            .subarray(0, PLUGIN_SECURITY_MAX_FILE_INSPECTION_BYTES)
            .toString('utf8'),
          ...(truncated ? { truncated: true } : {}),
        }
      : {}),
  }
}

function verifyManifestIntegrity(
  manifest: unknown,
  files: Map<string, Buffer>,
): { ok: boolean, reason?: string } {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
    return { ok: false, reason: 'manifest.json is missing or not a JSON object.' }
  const record = manifest as Record<string, unknown>
  const rawFileMap = record._files
  if (!rawFileMap || typeof rawFileMap !== 'object' || Array.isArray(rawFileMap))
    return { ok: false, reason: 'manifest._files is missing or invalid.' }
  const rawSignature = record._signature
  if (typeof rawSignature !== 'string' || !rawSignature.trim())
    return { ok: false, reason: 'manifest._signature is missing or invalid.' }

  const expected = Object.entries(rawFileMap as Record<string, unknown>)
  const actualPaths = Array.from(files.keys())
    .filter(path => path !== 'manifest.json' && path !== 'key.talex')
    .sort()
  const expectedPaths = expected.map(([rawPath]) => rawPath).sort()
  if (actualPaths.length !== expectedPaths.length)
    return { ok: false, reason: 'manifest._files entry count does not match archive files.' }
  if (actualPaths.some((path, index) => path !== expectedPaths[index]))
    return { ok: false, reason: 'manifest._files paths do not match archive files.' }

  const validatedFileMap: Record<string, string> = {}
  for (const [rawPath, rawDigest] of expected) {
    if (typeof rawDigest !== 'string' || !/^sha256-[a-f0-9]{64}$/.test(rawDigest))
      return { ok: false, reason: `manifest._files digest for "${rawPath}" is invalid.` }
    const content = files.get(rawPath)
    if (!content)
      return { ok: false, reason: `Archive file "${rawPath}" listed in manifest._files is missing.` }
    const actualDigest = createHash('sha256').update(content).digest('hex')
    if (actualDigest !== rawDigest.slice('sha256-'.length))
      return { ok: false, reason: `SHA-256 mismatch for "${rawPath}".` }
    validatedFileMap[rawPath] = rawDigest
  }

  const trimmedSignature = rawSignature.trim()
  const validSignatures = new Set([
    generateSignature(validatedFileMap),
    generateLegacySignature(validatedFileMap),
  ])
  if (!validSignatures.has(trimmedSignature))
    return { ok: false, reason: 'manifest._signature does not match manifest._files.' }

  return { ok: true }
}

function hasNodeModulesSegment(rawPath: string): boolean {
  return rawPath
    .split('/')
    .some(segment => segment.trim().toLowerCase() === 'node_modules')
}

export function readTpexSecurityScanInput(packagePath: string): TpexSecurityScanInput {
  const stats = fs.statSync(packagePath)
  if (!stats.isFile())
    throw new Error('TPEX package path must be a regular file.')
  if (stats.size > PLUGIN_PACKAGE_MAX_ARCHIVE_BYTES) {
    throw new Error('TPEX package exceeds the package policy archive limit.')
  }

  const buffer = fs.readFileSync(packagePath)
  if (buffer.length < TAR_BLOCK_SIZE || buffer.length % TAR_BLOCK_SIZE !== 0) {
    throw new Error('TPEX archive is truncated or not 512-byte aligned.')
  }
  const entries: PluginPackageEntry[] = []
  const regularFiles = new Map<string, Buffer>()
  let manifest: unknown
  let expandedBytes = 0
  let globalPax: PaxAttributes = {}
  let nextPax: PaxAttributes | null = null
  let nextLongName: string | null = null

  for (let offset = 0; offset + TAR_BLOCK_SIZE <= buffer.length;) {
    const header = buffer.subarray(offset, offset + TAR_BLOCK_SIZE)
    offset += TAR_BLOCK_SIZE
    if (isEmptyBlock(header)) {
      const remainder = buffer.subarray(offset)
      for (let idx = 0; idx < remainder.length; idx += 1) {
        if (remainder[idx] !== 0)
          throw new Error('TPEX archive contains unexpected non-zero trailing data.')
      }
      break
    }

    if (!verifyTarHeaderChecksum(header)) {
      throw new Error('TPEX archive contains an invalid tar header checksum.')
    }

    const name = readTarString(header, 0, TAR_NAME_BYTES)
    const prefix = readTarString(header, TAR_PREFIX_OFFSET, TAR_PREFIX_BYTES)
    const headerPath = prefix
      ? (prefix.endsWith('/') ? `${prefix}${name}` : `${prefix}/${name}`)
      : name
    const headerSize = readTarSize(header)
    const typeFlag = readTarString(header, 156, 1)
    if (headerSize < 0) {
      throw new Error('TPEX archive contains an invalid entry size.')
    }

    const size = (typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L' || typeFlag === 'K')
      ? headerSize
      : (nextPax?.size ?? globalPax.size ?? headerSize)
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > buffer.length) {
      throw new Error('TPEX archive contains an invalid entry size.')
    }

    const content = buffer.subarray(offset, offset + size)
    const padding = (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE
    offset += size + padding

    if (typeFlag === 'x' || typeFlag === 'g') {
      if (size > TAR_MAX_METADATA_BLOCK_BYTES)
        throw new Error('TPEX archive PAX metadata header exceeds safety limit.')
      const paxAttrs = parsePaxRecords(content)
      if (typeFlag === 'g')
        globalPax = { ...globalPax, ...paxAttrs }
      else
        nextPax = { ...(nextPax ?? {}), ...paxAttrs }
      continue
    }

    if (typeFlag === 'L') {
      if (size > TAR_MAX_METADATA_BLOCK_BYTES)
        throw new Error('TPEX archive GNU LongName header exceeds safety limit.')
      nextLongName = content.toString('utf8').replace(/\0.*$/s, '')
      continue
    }

    if (typeFlag === 'K') {
      if (size > TAR_MAX_METADATA_BLOCK_BYTES)
        throw new Error('TPEX archive GNU LongLink header exceeds safety limit.')
      continue
    }

    const rawPath = nextLongName ?? nextPax?.path ?? globalPax.path ?? headerPath
    nextLongName = null
    nextPax = null

    const type = entryType(typeFlag)
    entries.push({ path: rawPath, type, size })
    if (entries.length > PLUGIN_PACKAGE_MAX_ENTRY_COUNT) {
      throw new Error('TPEX package exceeds the package policy entry-count limit.')
    }

    if (type === 'file') {
      expandedBytes += size
      if (expandedBytes > PLUGIN_PACKAGE_MAX_EXPANDED_BYTES) {
        throw new Error('TPEX package exceeds the package policy expanded-size limit.')
      }
      if (!regularFiles.has(rawPath))
        regularFiles.set(rawPath, content)
      if (rawPath === 'manifest.json' && manifest === undefined) {
        try {
          manifest = JSON.parse(content.toString('utf8')) as unknown
        }
        catch {
          throw new Error('TPEX manifest is not valid JSON.')
        }
      }
    }
  }

  const basePolicy = validatePluginPackagePolicy({
    profile: 'registry-admission',
    manifest,
    entries,
    archiveSize: buffer.length,
  })
  const nodeModulesViolations: PluginPackageViolation[] = []
  entries.forEach((entry, index) => {
    if (hasNodeModulesSegment(entry.path)) {
      nodeModulesViolations.push({
        code: 'PLUGIN_PACKAGE_NODE_MODULES_FORBIDDEN',
        location: `entries[${index}].path`,
        meta: { path: entry.path },
      })
    }
  })
  const policy: PluginPackagePolicyResult = nodeModulesViolations.length > 0
    ? {
        ok: false,
        policyVersion: basePolicy.policyVersion,
        violations: basePolicy.ok
          ? nodeModulesViolations
          : [...basePolicy.violations, ...nodeModulesViolations],
        ...(basePolicy.warnings ? { warnings: basePolicy.warnings } : {}),
      }
    : basePolicy
  const integrity = verifyManifestIntegrity(manifest, regularFiles)
  return {
    artifactSha256: createHash('sha256').update(buffer).digest('hex'),
    manifest,
    policy,
    integrityPassed: integrity.ok,
    ...(integrity.reason ? { integrityReason: integrity.reason } : {}),
    files: Array.from(regularFiles.entries()).map(([path, content]) =>
      toScanFile(path, content)),
  }
}
