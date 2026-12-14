import { Buffer } from 'node:buffer'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildTesseractArgs,
  getCoreNativeOcrSupport,
  LINUX_OCR_MAX_IMAGE_BYTES,
  LINUX_OCR_RECOVERY_HINT,
  mapLanguageHintToTesseract,
  parseTesseractListLangs,
  parseTesseractTsv,
  probeLinuxTesseractOcr,
  probeLinuxTesseractOcrSync,
  recognizeImageWithLinuxTesseract,
  resetLinuxTesseractProbeCache,
  type ExecFileLike,
  type ExecFileSyncLike
} from './linux-tesseract-ocr'

const temporaryRoots: string[] = []

afterEach(async () => {
  resetLinuxTesseractProbeCache()
  await Promise.all(
    temporaryRoots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  )
})

const SAMPLE_TSV = [
  'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t800\t600\t-1\t',
  '4\t1\t1\t1\t1\t0\t10\t20\t200\t30\t-1\t',
  '5\t1\t1\t1\t1\t1\t10\t20\t80\t30\t96\tHello',
  '5\t1\t1\t1\t1\t2\t100\t22\t110\t28\t92\tTuff',
  '5\t1\t1\t1\t2\t1\t12\t60\t40\t32\t88\t你',
  '5\t1\t1\t1\t2\t2\t54\t60\t42\t32\t90\t好'
].join('\n')

describe('Linux Tesseract OCR language mapping & TSV parsing', () => {
  it('parses tesseract --list-langs output across Tesseract 4/5 formats', () => {
    const langs = parseTesseractListLangs(
      'List of available languages in "/usr/share/tesseract-ocr/5/tessdata/" (4):\nchi_sim\neng\njpn\nosd\n'
    )
    expect(langs).toEqual(['chi_sim', 'eng', 'jpn', 'osd'])
  })

  it('maps BCP-47 language hints to Tesseract codes and strips unsafe tokens', () => {
    const installed = ['chi_sim', 'eng', 'osd']
    expect(mapLanguageHintToTesseract('zh-Hans', installed)).toBe('chi_sim')
    expect(mapLanguageHintToTesseract('zh-CN', installed)).toBe('chi_sim')
    expect(mapLanguageHintToTesseract('en', installed)).toBe('eng')
    expect(mapLanguageHintToTesseract('en-US', installed)).toBe('eng')
    expect(mapLanguageHintToTesseract('zh-Hans,en', installed)).toBe('chi_sim+eng')
    // Falls back to installed eng when requested language pack is absent.
    expect(mapLanguageHintToTesseract('ja-JP', installed)).toBe('eng')
    // Drops shell/flag injection payloads cleanly.
    expect(mapLanguageHintToTesseract('eng;rm -rf /', installed)).toBe('eng')
    expect(mapLanguageHintToTesseract('--tessdata-dir=/tmp', installed)).toBe('eng')
    // Without installed list, maps direct BCP-47 hints cleanly.
    expect(mapLanguageHintToTesseract('zh-TW', [])).toBe('chi_tra')
    expect(mapLanguageHintToTesseract(undefined, [])).toBe('eng')
  })

  it('parses TSV word rows into merged line text, confidence, and pixel bounding boxes', () => {
    const parsed = parseTesseractTsv(SAMPLE_TSV, { includeLayout: true, maxBlocks: 120 })
    expect(parsed.text).toBe('Hello Tuff\n你好')
    expect(parsed.confidence).toBeCloseTo(0.915, 5)
    expect(parsed.blocks).toHaveLength(2)
    expect(parsed.blocks?.[0]).toEqual({
      text: 'Hello Tuff',
      confidence: 0.94,
      boundingBox: [10, 20, 200, 30]
    })
    expect(parsed.blocks?.[1]).toEqual({
      text: '你好',
      confidence: 0.89,
      boundingBox: [12, 60, 84, 32]
    })

    const noLayout = parseTesseractTsv(SAMPLE_TSV, { includeLayout: false })
    expect(noLayout.blocks).toBeUndefined()

    const capped = parseTesseractTsv(SAMPLE_TSV, { includeLayout: true, maxBlocks: 1 })
    expect(capped.blocks).toHaveLength(1)
  })

  it('fails closed when TSV contains no recognized text', () => {
    expect(() =>
      parseTesseractTsv(
        'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n1\t1\t0\t0\t0\t0\t0\t0\t100\t100\t-1\t\n'
      )
    ).toThrow(/Linux Tesseract OCR recognized no text/)
  })

  it('builds safe argv arrays without shell metacharacters', () => {
    expect(buildTesseractArgs('/tmp/test.png', 'chi_sim+eng')).toEqual([
      '/tmp/test.png',
      'stdout',
      '-l',
      'chi_sim+eng',
      '--psm',
      '3',
      'tsv'
    ])
  })
})

describe('Linux Tesseract OCR runtime probe', () => {
  it('detects available tesseract via which + --list-langs', async () => {
    const execFileMock = vi.fn<ExecFileLike>(async (cmd, args) => {
      if (cmd === 'which' && args[0] === 'tesseract') {
        return { stdout: '/usr/bin/tesseract\n', stderr: '' }
      }
      if (cmd === '/usr/bin/tesseract' && args[0] === '--list-langs') {
        return {
          stdout: '',
          // Older Tesseract 4 prints --list-langs to stderr.
          stderr: 'List of available languages (3):\nchi_sim\neng\nosd\n'
        }
      }
      throw new Error(`unexpected command: ${cmd}`)
    })

    const status = await probeLinuxTesseractOcr({ execFile: execFileMock, env: {} })
    expect(status).toEqual({
      supported: true,
      platform: 'linux',
      engine: 'tesseract',
      binaryPath: '/usr/bin/tesseract',
      availableLanguages: ['chi_sim', 'eng', 'osd']
    })
  })

  it('fails closed with structured reasonCode and recovery hint when tesseract is missing', async () => {
    const enoent = Object.assign(new Error('spawn tesseract ENOENT'), { code: 'ENOENT' })
    const execFileMock = vi.fn<ExecFileLike>(async () => {
      throw enoent
    })

    const status = await probeLinuxTesseractOcr({ execFile: execFileMock, env: {} })
    expect(status).toEqual({
      supported: false,
      platform: 'linux',
      engine: 'tesseract',
      reason: 'tesseract-not-installed',
      reasonCode: 'LINUX_OCR_TESSERACT_MISSING',
      availableLanguages: [],
      recovery: LINUX_OCR_RECOVERY_HINT
    })
  })

  it('fails closed when tesseract has no usable recognition languages (osd only)', async () => {
    const execFileMock = vi.fn<ExecFileLike>(async (cmd) => {
      if (cmd === 'which') return { stdout: '/usr/bin/tesseract\n', stderr: '' }
      return { stdout: 'List of available languages (1):\nosd\n', stderr: '' }
    })

    const status = await probeLinuxTesseractOcr({ execFile: execFileMock, env: {} })
    expect(status).toMatchObject({
      supported: false,
      platform: 'linux',
      engine: 'tesseract',
      reason: 'tesseract-no-languages',
      reasonCode: 'LINUX_OCR_TESSDATA_MISSING',
      recovery: LINUX_OCR_RECOVERY_HINT
    })
  })

  it('supports synchronous probing and unified getCoreNativeOcrSupport on Linux', () => {
    const execFileSyncMock = vi.fn<ExecFileSyncLike>((cmd) => {
      if (cmd === 'which') return '/usr/bin/tesseract\n'
      return 'List of available languages (2):\nchi_sim\neng\n'
    })

    const syncStatus = probeLinuxTesseractOcrSync({ execFileSync: execFileSyncMock, env: {} })
    expect(syncStatus.supported).toBe(true)
    expect(syncStatus.availableLanguages).toEqual(['chi_sim', 'eng'])

    const coreOnLinux = getCoreNativeOcrSupport({
      platform: 'linux',
      env: {},
      execFileSync: execFileSyncMock,
      getNativeSupport: () => ({
        supported: false,
        platform: 'unsupported',
        reason: 'platform-not-supported'
      })
    })
    expect(coreOnLinux).toMatchObject({
      supported: true,
      platform: 'linux',
      engine: 'tesseract'
    })

    const disabledOnLinux = getCoreNativeOcrSupport({
      platform: 'linux',
      env: { TUFF_DISABLE_NATIVE_OCR: '1' },
      execFileSync: execFileSyncMock
    })
    expect(disabledOnLinux).toMatchObject({
      supported: false,
      reason: 'disabled-by-env',
      reasonCode: 'OCR_DISABLED_BY_ENV'
    })
  })

  it('rejects relative or control-char TUFF_TESSERACT_PATH overrides cleanly', async () => {
    const status = await probeLinuxTesseractOcr({
      env: { TUFF_TESSERACT_PATH: './relative/tesseract' }
    })
    expect(status).toMatchObject({
      supported: false,
      reasonCode: 'LINUX_OCR_PROBE_FAILED',
      recovery: LINUX_OCR_RECOVERY_HINT
    })
  })
})

describe('Linux Tesseract OCR execution', () => {
  it('stages image bytes, runs execFile without shell, parses TSV blocks, and cleans up temp dir', async () => {
    let observedInputPath = ''
    let inputExistedDuringRun = false
    const execFileMock = vi.fn<ExecFileLike>(async (cmd, args) => {
      if (cmd === 'which') return { stdout: '/usr/bin/tesseract\n', stderr: '' }
      if (args[0] === '--list-langs') {
        return { stdout: 'List of available languages (2):\nchi_sim\neng\n', stderr: '' }
      }
      observedInputPath = args[0]!
      const stat = await fs.stat(observedInputPath)
      inputExistedDuringRun = stat.isFile() && stat.size === 9
      return { stdout: SAMPLE_TSV, stderr: '' }
    })

    const result = await recognizeImageWithLinuxTesseract(
      {
        image: Buffer.from('png-bytes'),
        languageHint: 'zh-Hans,en',
        includeLayout: true,
        maxBlocks: 50
      },
      { timeoutMs: 5_000, deps: { execFile: execFileMock, env: {} } }
    )

    expect(inputExistedDuringRun).toBe(true)
    await expect(fs.stat(observedInputPath)).rejects.toThrow()
    expect(result).toMatchObject({
      text: 'Hello Tuff\n你好',
      language: 'chi_sim+eng',
      engine: 'tesseract',
      blocks: [
        { text: 'Hello Tuff', confidence: 0.94, boundingBox: [10, 20, 200, 30] },
        { text: '你好', confidence: 0.89, boundingBox: [12, 60, 84, 32] }
      ]
    })
    expect(execFileMock).toHaveBeenLastCalledWith(
      '/usr/bin/tesseract',
      [observedInputPath, 'stdout', '-l', 'chi_sim+eng', '--psm', '3', 'tsv'],
      expect.objectContaining({ timeout: 5_000, killSignal: 'SIGKILL' })
    )
  })

  it('reads regular file paths and rejects symlinks, relative paths, and oversized buffers', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-linux-ocr-test-'))
    temporaryRoots.push(dir)
    const imageFile = path.join(dir, 'sample.png')
    const symlinkFile = path.join(dir, 'link.png')
    await fs.writeFile(imageFile, Buffer.from('regular-image-data'))
    await fs.symlink(imageFile, symlinkFile)

    const execFileMock = vi.fn<ExecFileLike>(async (cmd, args) => {
      if (cmd === 'which') return { stdout: '/usr/bin/tesseract\n', stderr: '' }
      if (args[0] === '--list-langs') {
        return { stdout: 'List of available languages (1):\neng\n', stderr: '' }
      }
      return { stdout: SAMPLE_TSV, stderr: '' }
    })

    const fileResult = await recognizeImageWithLinuxTesseract(
      { filePath: imageFile, languageHint: 'en', includeLayout: false },
      { deps: { execFile: execFileMock, env: {} } }
    )
    expect(fileResult.text).toBe('Hello Tuff\n你好')
    expect(fileResult.blocks).toBeUndefined()

    await expect(
      recognizeImageWithLinuxTesseract(
        { filePath: symlinkFile },
        { deps: { execFile: execFileMock, env: {} } }
      )
    ).rejects.toMatchObject({ code: 'ERR_OCR_FILE_READ_FAILED' })

    await expect(
      recognizeImageWithLinuxTesseract(
        { filePath: 'relative/sample.png' },
        { deps: { execFile: execFileMock, env: {} } }
      )
    ).rejects.toMatchObject({ code: 'ERR_OCR_INVALID_REQUEST' })

    await expect(
      recognizeImageWithLinuxTesseract(
        { image: Buffer.alloc(LINUX_OCR_MAX_IMAGE_BYTES + 1) },
        { deps: { execFile: execFileMock, env: {} } }
      )
    ).rejects.toMatchObject({ code: 'ERR_OCR_DECODE_FAILED' })
  })

  it('maps timeout, AbortSignal, decode errors, and missing binary cleanly', async () => {
    // 1. Pre-aborted signal fails immediately before probing.
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(
      recognizeImageWithLinuxTesseract({ image: Buffer.from('abc') }, { signal: preAborted.signal })
    ).rejects.toMatchObject({ code: 'OCR_PROCESS_ABORTED' })

    // 2. Missing binary fails closed with structured reasonCode + recovery hint.
    const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    await expect(
      recognizeImageWithLinuxTesseract(
        { image: Buffer.from('abc') },
        {
          deps: {
            env: {},
            execFile: async () => {
              throw enoent
            }
          }
        }
      )
    ).rejects.toMatchObject({
      code: 'ERR_OCR_ENGINE_UNAVAILABLE',
      reasonCode: 'LINUX_OCR_TESSERACT_MISSING',
      recovery: LINUX_OCR_RECOVERY_HINT
    })

    // 3. Timeout maps to OCR_PROCESS_TIMEOUT.
    const timeoutExec: ExecFileLike = async (cmd, args) => {
      if (cmd === 'which') return { stdout: '/usr/bin/tesseract\n', stderr: '' }
      if (args[0] === '--list-langs') return { stdout: 'eng\n', stderr: '' }
      throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT', killed: true })
    }
    await expect(
      recognizeImageWithLinuxTesseract(
        { image: Buffer.from('abc') },
        { timeoutMs: 250, deps: { execFile: timeoutExec, env: {} } }
      )
    ).rejects.toMatchObject({ code: 'OCR_PROCESS_TIMEOUT' })

    // 4. Mid-flight abort maps to OCR_PROCESS_ABORTED.
    const midAbort = new AbortController()
    const abortExec: ExecFileLike = async (cmd, args) => {
      if (cmd === 'which') return { stdout: '/usr/bin/tesseract\n', stderr: '' }
      if (args[0] === '--list-langs') return { stdout: 'eng\n', stderr: '' }
      midAbort.abort()
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
    }
    await expect(
      recognizeImageWithLinuxTesseract(
        { image: Buffer.from('abc') },
        { signal: midAbort.signal, deps: { execFile: abortExec, env: {} } }
      )
    ).rejects.toMatchObject({ code: 'OCR_PROCESS_ABORTED' })

    // 5. Image decode failure maps to ERR_OCR_DECODE_FAILED.
    const decodeExec: ExecFileLike = async (cmd, args) => {
      if (cmd === 'which') return { stdout: '/usr/bin/tesseract\n', stderr: '' }
      if (args[0] === '--list-langs') return { stdout: 'eng\n', stderr: '' }
      throw Object.assign(new Error('exit 1'), {
        stderr: 'Error in pixReadStream: Unknown format: no pix returned'
      })
    }
    await expect(
      recognizeImageWithLinuxTesseract(
        { image: Buffer.from('not-an-image') },
        { deps: { execFile: decodeExec, env: {} } }
      )
    ).rejects.toMatchObject({ code: 'ERR_OCR_DECODE_FAILED' })
  })

  it('discovers Linux Tesseract even when tuff-native returns a raw addon load error or throws', () => {
    const execFileSyncMock = vi.fn((cmd: string, args: readonly string[]) => {
      if (cmd === 'which') return '/usr/bin/tesseract\n'
      if (args[0] === '--list-langs') return 'List of available languages (2):\nchi_sim\neng\n'
      throw new Error(`unexpected ${cmd}`)
    })

    const rawErrorResult = getCoreNativeOcrSupport({
      platform: 'linux',
      env: {},
      getNativeSupport: () => ({
        supported: false,
        platform: 'linux',
        reason: 'Cannot find module ./tuff_native_ocr.linux-x64-gnu.node'
      }),
      execFileSync: execFileSyncMock
    })
    expect(rawErrorResult).toMatchObject({
      supported: true,
      platform: 'linux',
      engine: 'tesseract',
      availableLanguages: ['chi_sim', 'eng']
    })

    const thrownResult = getCoreNativeOcrSupport({
      platform: 'linux',
      env: {},
      getNativeSupport: () => {
        throw new Error('dlopen failed')
      },
      execFileSync: execFileSyncMock
    })
    expect(thrownResult).toMatchObject({
      supported: true,
      platform: 'linux',
      engine: 'tesseract'
    })

    // Explicit env disable still overrides Tesseract discovery.
    const disabledResult = getCoreNativeOcrSupport({
      platform: 'linux',
      env: {},
      getNativeSupport: () => ({
        supported: false,
        platform: 'linux',
        reason: 'disabled-by-env'
      }),
      execFileSync: execFileSyncMock
    })
    expect(disabledResult).toMatchObject({
      supported: false,
      reason: 'disabled-by-env'
    })
  })
})
