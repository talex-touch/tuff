import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CURRENT_SDK_VERSION } from '@talex-touch/utils/plugin'
import fse from 'fs-extra'
import { afterEach, describe, expect, it } from 'vitest'
import { SDKAPI_BLOCKED_CODE } from './sdkapi-hard-cut-gate'
import {
  inspectTpexPackage,
  isTpexPackagePath,
  TpexPackageInspectorError
} from './tpex-package-inspector'

const TAR_BLOCK_SIZE = 512

function writeOctal(buffer: Buffer, offset: number, length: number, value: number): void {
  const str = value.toString(8).padStart(length - 1, '0')
  buffer.write(`${str}\0`, offset, length, 'ascii')
}

function finalizeTarHeader(header: Buffer): Buffer {
  header.fill(0x20, 148, 156)
  let checksum = 0
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    checksum += header[i]!
  }
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

function createTarEntry(
  name: string,
  content: string | Buffer,
  options?: { typeFlag?: string; linkName?: string }
): Buffer {
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0)
  header.write(name, 0, Math.min(Buffer.byteLength(name, 'utf8'), 100), 'utf8')
  writeOctal(header, 100, 8, 0o644)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, body.length)
  writeOctal(header, 136, 12, 1_700_000_000)
  header.write(options?.typeFlag ?? '0', 156, 1, 'ascii')
  if (options?.linkName) {
    header.write(
      options.linkName,
      157,
      Math.min(Buffer.byteLength(options.linkName, 'utf8'), 100),
      'utf8'
    )
  }
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  finalizeTarHeader(header)

  const paddingLen = (TAR_BLOCK_SIZE - (body.length % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE
  return Buffer.concat([header, body, Buffer.alloc(paddingLen, 0)])
}

function createPaxPathHeader(longPath: string): Buffer {
  const body = `path=${longPath}\n`
  let length = Buffer.byteLength(body, 'utf8') + 2
  while (String(length).length + 1 + Buffer.byteLength(body, 'utf8') !== length) {
    length = String(length).length + 1 + Buffer.byteLength(body, 'utf8')
  }
  return createTarEntry('PaxHeader/entry', `${length} ${body}`, { typeFlag: 'x' })
}

function createGnuLongNameHeader(longPath: string): Buffer {
  return createTarEntry('././@LongLink', Buffer.from(`${longPath}\0`, 'utf8'), { typeFlag: 'L' })
}

function buildStampedTpex(options?: {
  files?: Record<string, string>
  manifestOverrides?: Record<string, unknown>
  signatureAlgo?: 'sha256' | 'md5' | 'tampered' | 'omit'
  omitFilesMap?: boolean
  extraTarChunks?: Buffer[]
}): Buffer {
  const files = options?.files ?? {
    'index.js': 'module.exports = { onFeatureTriggered() { return true } }\n'
  }
  const fileHashes: Record<string, string> = {}
  for (const [relPath, content] of Object.entries(files)) {
    fileHashes[relPath] = `sha256-${createHash('sha256').update(content).digest('hex')}`
  }

  const sigAlgo = options?.signatureAlgo ?? 'sha256'
  let signature: string | undefined
  if (sigAlgo === 'sha256') {
    signature = createHash('sha256').update(JSON.stringify(fileHashes)).digest('base64')
  } else if (sigAlgo === 'md5') {
    signature = createHash('md5').update(JSON.stringify(fileHashes)).digest('base64')
  } else if (sigAlgo === 'tampered') {
    signature = 'dGFtcGVyZWQtc2lnbmF0dXJl=='
  }

  const manifest: Record<string, unknown> = {
    id: 'com.thirdparty.sample-plugin',
    name: 'thirdparty-sample',
    version: '1.0.0',
    description: 'Third-party sample plugin',
    author: 'Community Dev',
    main: 'index.js',
    sdkapi: CURRENT_SDK_VERSION,
    category: 'utilities',
    permissions: {
      required: ['storage.plugin'],
      optional: []
    },
    ...(options?.omitFilesMap ? {} : { _files: fileHashes }),
    ...(signature !== undefined ? { _signature: signature } : {}),
    ...(options?.manifestOverrides ?? {})
  }

  const chunks: Buffer[] = []
  for (const [relPath, content] of Object.entries(files)) {
    chunks.push(createTarEntry(relPath, content))
  }
  if (options?.extraTarChunks) {
    chunks.push(...options.extraTarChunks)
  }
  chunks.push(createTarEntry('manifest.json', JSON.stringify(manifest)))
  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0))
  return Buffer.concat(chunks)
}

async function expectInspectorError(
  promise: Promise<unknown>,
  expectedCode: string
): Promise<TpexPackageInspectorError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(TpexPackageInspectorError)
    const typed = error as TpexPackageInspectorError
    expect(typed.code).toBe(expectedCode)
    return typed
  }
  throw new Error(`Expected TpexPackageInspectorError(${expectedCode}), but promise resolved`)
}

describe('inspectTpexPackage', () => {
  const createdRoots: string[] = []

  afterEach(async () => {
    await Promise.all(createdRoots.splice(0).map((dir) => fse.remove(dir)))
  })

  it('recognizes .tpex paths case-insensitively', () => {
    expect(isTpexPackagePath('/tmp/plugin.tpex')).toBe(true)
    expect(isTpexPackagePath('  /tmp/PLUGIN.TPEX  ')).toBe(true)
    expect(isTpexPackagePath('/tmp/plugin.tgz')).toBe(false)
    expect(isTpexPackagePath(null)).toBe(false)
    expect(isTpexPackagePath(undefined)).toBe(false)
  })

  it('passes valid .tpex packages with SHA-256 and legacy MD5 _signature digests', async () => {
    const shaBuffer = buildStampedTpex({ signatureAlgo: 'sha256' })
    const expectedSha = createHash('sha256').update(shaBuffer).digest('hex')
    const shaResult = await inspectTpexPackage({
      buffer: shaBuffer,
      expectedArtifactSha256: expectedSha,
      expected: {
        pluginId: 'com.thirdparty.sample-plugin',
        pluginName: 'thirdparty-sample',
        version: '1.0.0'
      }
    })
    expect(shaResult.manifest.name).toBe('thirdparty-sample')
    expect(shaResult.artifactSha256).toBe(expectedSha)
    expect(shaResult.securityScan.decision).toBe('passed')
    expect(shaResult.packagePolicy.ok).toBe(true)

    const md5Buffer = buildStampedTpex({ signatureAlgo: 'md5' })
    const root = await fse.mkdtemp(path.join(tmpdir(), 'tpex-inspector-'))
    createdRoots.push(root)
    const filePath = path.join(root, 'legacy-md5.tpex')
    await fse.writeFile(filePath, md5Buffer)

    const md5Result = await inspectTpexPackage({ filePath })
    expect(md5Result.manifest.version).toBe('1.0.0')
    expect(md5Result.securityScan.decision).toBe('passed')
  })

  it('resolves PAX extended headers and GNU LongName paths beyond 100 bytes', async () => {
    const paxLongPath = `assets/${'pax-nested-folder/'.repeat(6)}data.json`
    const gnuLongPath = `assets/${'gnu-nested-folder/'.repeat(6)}info.json`
    expect(paxLongPath.length).toBeGreaterThan(100)
    expect(gnuLongPath.length).toBeGreaterThan(100)

    const indexSrc = 'module.exports = { ready: true }\n'
    const paxContent = '{"kind":"pax"}'
    const gnuContent = '{"kind":"gnu"}'
    const rawFileHashes: Record<string, string> = {
      'index.js': `sha256-${createHash('sha256').update(indexSrc).digest('hex')}`,
      [paxLongPath]: `sha256-${createHash('sha256').update(paxContent).digest('hex')}`,
      [gnuLongPath]: `sha256-${createHash('sha256').update(gnuContent).digest('hex')}`
    }
    const fileHashes = Object.fromEntries(
      Object.keys(rawFileHashes)
        .sort()
        .map((key) => [key, rawFileHashes[key]!])
    )
    const manifest = {
      id: 'com.thirdparty.longpath',
      name: 'thirdparty-longpath',
      version: '1.0.0',
      description: 'long path plugin',
      author: 'Community Dev',
      main: 'index.js',
      sdkapi: CURRENT_SDK_VERSION,
      category: 'utilities',
      permissions: { required: [], optional: [] },
      _files: fileHashes,
      _signature: createHash('sha256').update(JSON.stringify(fileHashes)).digest('base64')
    }

    const archive = Buffer.concat([
      createTarEntry('index.js', indexSrc),
      createPaxPathHeader(paxLongPath),
      createTarEntry('pax-placeholder', paxContent),
      createGnuLongNameHeader(gnuLongPath),
      createTarEntry('gnu-placeholder', gnuContent),
      createTarEntry('manifest.json', JSON.stringify(manifest)),
      Buffer.alloc(TAR_BLOCK_SIZE * 2, 0)
    ])

    const result = await inspectTpexPackage({ buffer: archive })
    expect(result.entries.some((entry) => entry.path === paxLongPath)).toBe(true)
    expect(result.entries.some((entry) => entry.path === gnuLongPath)).toBe(true)
    expect(result.securityScan.decision).toBe('passed')
  })

  it('rejects empty, missing, truncated, corrupted-checksum, and trailing-garbage archives', async () => {
    const root = await fse.mkdtemp(path.join(tmpdir(), 'tpex-inspector-malformed-'))
    createdRoots.push(root)

    await expectInspectorError(
      inspectTpexPackage({ buffer: Buffer.alloc(0) }),
      'PLUGIN_PACKAGE_ARCHIVE_SIZE_INVALID'
    )

    const emptyFile = path.join(root, 'empty.tpex')
    await fse.writeFile(emptyFile, Buffer.alloc(0))
    await expectInspectorError(
      inspectTpexPackage({ filePath: emptyFile }),
      'PLUGIN_PACKAGE_ARCHIVE_SIZE_INVALID'
    )

    await expectInspectorError(
      inspectTpexPackage({ filePath: path.join(root, 'does-not-exist.tpex') }),
      'PLUGIN_PACKAGE_UNREADABLE'
    )

    const valid = buildStampedTpex()

    await expectInspectorError(
      inspectTpexPackage({ buffer: valid.subarray(0, valid.length - 13) }),
      'PLUGIN_PACKAGE_UNREADABLE'
    )

    const badChecksum = Buffer.from(valid)
    badChecksum[0] = badChecksum[0]! ^ 0x01
    await expectInspectorError(
      inspectTpexPackage({ buffer: badChecksum }),
      'PLUGIN_PACKAGE_UNREADABLE'
    )

    const trailingGarbage = Buffer.from(valid)
    trailingGarbage[trailingGarbage.length - 1] = 0x55
    await expectInspectorError(
      inspectTpexPackage({ buffer: trailingGarbage }),
      'PLUGIN_PACKAGE_UNREADABLE'
    )

    const noManifest = Buffer.concat([
      createTarEntry('index.js', 'module.exports = {}'),
      Buffer.alloc(TAR_BLOCK_SIZE * 2, 0)
    ])
    await expectInspectorError(
      inspectTpexPackage({ buffer: noManifest }),
      'PLUGIN_MANIFEST_NOT_FOUND'
    )

    const invalidJsonManifest = Buffer.concat([
      createTarEntry('manifest.json', '{not-valid-json'),
      Buffer.alloc(TAR_BLOCK_SIZE * 2, 0)
    ])
    await expectInspectorError(
      inspectTpexPackage({ buffer: invalidJsonManifest }),
      'PLUGIN_PACKAGE_MANIFEST_INVALID'
    )
  })

  it('rejects TOCTOU artifact digest mismatch before parsing', async () => {
    const buffer = buildStampedTpex()
    await expectInspectorError(
      inspectTpexPackage({
        buffer,
        expectedArtifactSha256: '0'.repeat(64)
      }),
      'PLUGIN_PACKAGE_ARTIFACT_DIGEST_MISMATCH'
    )
  })

  it('rejects symlinks, hardlinks, traversal paths, and bundled node_modules', async () => {
    const withSymlink = buildStampedTpex({
      extraTarChunks: [createTarEntry('evil-link', '', { typeFlag: '2', linkName: '/etc/passwd' })]
    })
    await expectInspectorError(
      inspectTpexPackage({ buffer: withSymlink }),
      'PLUGIN_PACKAGE_ENTRY_TYPE_DENIED'
    )

    const withHardlink = buildStampedTpex({
      extraTarChunks: [createTarEntry('evil-hardlink', '', { typeFlag: '1', linkName: 'index.js' })]
    })
    await expectInspectorError(
      inspectTpexPackage({ buffer: withHardlink }),
      'PLUGIN_PACKAGE_ENTRY_TYPE_DENIED'
    )

    const withTraversal = buildStampedTpex({
      extraTarChunks: [createTarEntry('../outside.js', 'module.exports = 1')]
    })
    await expectInspectorError(
      inspectTpexPackage({ buffer: withTraversal }),
      'PLUGIN_PACKAGE_ENTRY_PATH_INVALID'
    )

    const withNodeModules = buildStampedTpex({
      files: {
        'index.js': 'module.exports = { ok: true }\n',
        'node_modules/pkg/index.js': 'module.exports = 1\n'
      }
    })
    await expectInspectorError(
      inspectTpexPackage({ buffer: withNodeModules }),
      'PLUGIN_PACKAGE_NODE_MODULES_FORBIDDEN'
    )
  })

  it('enforces sdkapi hard-cut gate, _files/_signature integrity, and static security scan fail-closed', async () => {
    const belowFloor = buildStampedTpex({
      manifestOverrides: { sdkapi: 251211 }
    })
    await expectInspectorError(inspectTpexPackage({ buffer: belowFloor }), SDKAPI_BLOCKED_CODE)

    const unstamped = buildStampedTpex({ omitFilesMap: true, signatureAlgo: 'omit' })
    await expectInspectorError(
      inspectTpexPackage({ buffer: unstamped }),
      'PLUGIN_PACKAGE_FILE_MAP_REQUIRED'
    )

    const tamperedSig = buildStampedTpex({ signatureAlgo: 'tampered' })
    await expectInspectorError(
      inspectTpexPackage({ buffer: tamperedSig }),
      'PLUGIN_PACKAGE_INTEGRITY_INVALID'
    )

    const tamperedFileHash = buildStampedTpex({
      manifestOverrides: {
        _files: { 'index.js': `sha256-${'f'.repeat(64)}` }
      }
    })
    await expectInspectorError(
      inspectTpexPackage({ buffer: tamperedFileHash }),
      'PLUGIN_PACKAGE_INTEGRITY_INVALID'
    )

    const electronEscape = buildStampedTpex({
      files: { 'index.js': 'import { app } from "electron"\nexport const x = app\n' }
    })
    const electronErr = await expectInspectorError(
      inspectTpexPackage({ buffer: electronEscape }),
      'PLUGIN_SCAN_BLOCKED'
    )
    expect(electronErr.message).toContain('PLUGIN_SCAN_RAW_RUNTIME_ESCAPE')

    const dynamicEval = buildStampedTpex({
      files: { 'index.js': 'export const run = (src) => eval(src)\n' }
    })
    const evalErr = await expectInspectorError(
      inspectTpexPackage({ buffer: dynamicEval }),
      'PLUGIN_SCAN_BLOCKED'
    )
    expect(evalErr.message).toContain('PLUGIN_SCAN_DYNAMIC_EXECUTION')
  })
})
