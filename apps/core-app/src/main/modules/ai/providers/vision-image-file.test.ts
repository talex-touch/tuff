import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const tempState = vi.hoisted(() => ({
  allowedRoot: ''
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => tempState.allowedRoot || os.tmpdir())
  }
}))

import { markPluginInvocation } from '../intelligence-invoke-purpose'
import { detectImageSignature, readSafeVisionImageFile } from './vision-image-file'

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64'
)

describe('readSafeVisionImageFile', () => {
  let userDataRoot: string
  let allowedDir: string
  let outsideDir: string

  beforeEach(async () => {
    userDataRoot = await mkdtemp(path.join(os.tmpdir(), 'vision-userdata-'))
    allowedDir = path.join(userDataRoot, 'temp')
    await mkdir(allowedDir, { recursive: true })
    outsideDir = await mkdtemp(path.join(os.tmpdir(), 'vision-outside-'))
    tempState.allowedRoot = userDataRoot
  })

  afterEach(async () => {
    await rm(userDataRoot, { recursive: true, force: true })
    await rm(outsideDir, { recursive: true, force: true })
  })

  it('rejects plugin callers even for a valid image inside allowed roots', async () => {
    const imgPath = path.join(allowedDir, 'sample.png')
    await writeFile(imgPath, ONE_PIXEL_PNG)

    const pluginOptions = markPluginInvocation({ metadata: {} }, 'evil-plugin', false)
    await expect(readSafeVisionImageFile(imgPath, pluginOptions)).rejects.toThrow(
      'VISION_FILE_SOURCE_FORBIDDEN'
    )

    await expect(
      readSafeVisionImageFile(imgPath, { metadata: { caller: 'plugin:another' } })
    ).rejects.toThrow('VISION_FILE_SOURCE_FORBIDDEN')
  })

  it('rejects symlinks, credential files, and non-image payloads', async () => {
    const realImg = path.join(allowedDir, 'real.png')
    await writeFile(realImg, ONE_PIXEL_PNG)

    const linkImg = path.join(allowedDir, 'link.png')
    await symlink(realImg, linkImg)
    await expect(readSafeVisionImageFile(linkImg)).rejects.toThrow()

    const fakeImg = path.join(allowedDir, 'not-an-image.png')
    await writeFile(fakeImg, Buffer.from('SECRET_API_KEY=12345'))
    await expect(readSafeVisionImageFile(fakeImg)).rejects.toThrow()

    const envFile = path.join(allowedDir, '.env')
    await writeFile(envFile, ONE_PIXEL_PNG)
    await expect(readSafeVisionImageFile(envFile)).rejects.toThrow()

    // Raw os.tmpdir() paths outside Tuff's dedicated userData/temp subdir must be rejected.
    const rawTempImg = path.join(outsideDir, 'raw-temp.png')
    await writeFile(rawTempImg, ONE_PIXEL_PNG)
    await expect(readSafeVisionImageFile(rawTempImg)).rejects.toThrow(
      'VISION_FILE_SOURCE_FORBIDDEN'
    )

    await expect(readSafeVisionImageFile('/etc/passwd')).rejects.toThrow()
  })

  it('reads a valid non-symlink image inside allowed roots and detects signature', async () => {
    const validImg = path.join(allowedDir, 'ok.png')
    await writeFile(validImg, ONE_PIXEL_PNG)

    const result = await readSafeVisionImageFile(validImg)
    expect(result.mimeType).toBe('image/png')
    expect(result.extension).toBe('png')
    expect(result.buffer.equals(ONE_PIXEL_PNG)).toBe(true)
    expect(detectImageSignature(Buffer.from('not-image'))).toBeNull()
  })
})
