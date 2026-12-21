import { Buffer } from 'node:buffer'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  analyzeAndNeutralizePreviewHtml,
  detectRasterImageMime,
  HTML_PREVIEW_MAX_IMAGE_BYTES,
  HtmlPreviewService,
  inlineWorkspaceImagesInHtml,
  type OffscreenCaptureRendererLike
} from './html-preview-service'

// Minimal valid 1x1 PNG header + bytes
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01
])
const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01
])
const VALID_GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00', 'binary')
const VALID_WEBP = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 ', 'binary')

describe('html-preview-service', () => {
  const tempDirs: string[] = []

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'tuff-html-preview-test-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('detectRasterImageMime validates PNG, JPEG, GIF, WebP magic bytes and rejects others', () => {
    expect(detectRasterImageMime(VALID_PNG)).toBe('image/png')
    expect(detectRasterImageMime(VALID_JPEG)).toBe('image/jpeg')
    expect(detectRasterImageMime(VALID_GIF)).toBe('image/gif')
    expect(detectRasterImageMime(VALID_WEBP)).toBe('image/webp')
    expect(
      detectRasterImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))
    ).toBeNull()
    expect(detectRasterImageMime(Buffer.from('not-an-image-payload'))).toBeNull()
    expect(detectRasterImageMime(Buffer.from([0x89, 0x50]))).toBeNull()
  })

  it('inlineWorkspaceImagesInHtml inlines valid workspace images and blocks escapes/sensitive/oversized/invalid files', async () => {
    const workspace = await makeTempDir()
    const outsideDir = await makeTempDir()
    const pngPath = join(workspace, 'chart.png')
    const webpPath = join(workspace, 'bg.webp')
    const fakePngPath = join(workspace, 'fake.png')
    const hugePngPath = join(workspace, 'huge.png')
    const outsidePngPath = join(outsideDir, 'secret.png')
    const escapeLinkPath = join(workspace, 'escape-link.png')
    const sshDir = join(workspace, '.ssh')
    await mkdir(sshDir, { recursive: true })
    const sshKeyImg = join(sshDir, 'id_rsa')

    await writeFile(pngPath, VALID_PNG)
    await writeFile(webpPath, VALID_WEBP)
    await writeFile(fakePngPath, Buffer.from('<script>alert(1)</script>'))
    await writeFile(hugePngPath, Buffer.concat([VALID_PNG, Buffer.alloc(64)]))
    await writeFile(outsidePngPath, VALID_PNG)
    await writeFile(sshKeyImg, VALID_PNG)
    await symlink(outsidePngPath, escapeLinkPath)

    const html = [
      `<img src="${pngPath}" alt="ok" />`,
      `<div style="background: url('${webpPath}')"></div>`,
      `<img src="${fakePngPath}" />`,
      `<img src="${hugePngPath}" />`,
      `<img src="${outsidePngPath}" />`,
      `<img src="${escapeLinkPath}" />`,
      `<img src="${sshKeyImg}" />`
    ].join('\n')

    const result = await inlineWorkspaceImagesInHtml(html, {
      workspaceRoot: workspace,
      maxImageBytes: 40 // hugePngPath is 88 bytes > 40, while VALID_PNG (24) & VALID_WEBP (16) pass
    })

    expect(result.inlinedCount).toBe(2)
    expect(result.html).toContain(`data:image/png;base64,${VALID_PNG.toString('base64')}`)
    expect(result.html).toContain(`data:image/webp;base64,${VALID_WEBP.toString('base64')}`)
    // Blocked paths remain untouched and emit explicit warnings
    expect(result.html).toContain(fakePngPath)
    expect(result.html).toContain(outsidePngPath)
    expect(result.html).toContain(escapeLinkPath)
    expect(result.html).toContain(sshKeyImg)
    expect(result.warnings.some((w) => w.includes('magic bytes'))).toBe(true)
    expect(result.warnings.some((w) => w.includes('outside workspace root'))).toBe(true)
    expect(result.warnings.some((w) => w.includes('sensitive path'))).toBe(true)
    expect(result.warnings.some((w) => w.includes('exceeding 40 byte limit'))).toBe(true)
  })

  it('inlineWorkspaceImagesInHtml fails closed when no workspaceRoot is configured', async () => {
    const dir = await makeTempDir()
    const pngPath = join(dir, 'pic.png')
    await writeFile(pngPath, VALID_PNG)

    const res = await inlineWorkspaceImagesInHtml(`<img src="${pngPath}">`, {})
    expect(res.inlinedCount).toBe(0)
    expect(res.warnings[0]).toContain('no workspaceRoot')
  })

  it('analyzeAndNeutralizePreviewHtml neutralizes 100vh/root 100% and flags remote asset URLs', () => {
    const raw = `
      <style>
        html, body { height: 100%; }
        .hero { min-height: 100vh; border: 4px solid red; }
      </style>
      <img src="https://cdn.example.com/banner.png">
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
      <div style="height: 50dvh">Hello</div>
    `
    const res = analyzeAndNeutralizePreviewHtml(raw)
    expect(res.html).not.toContain('100vh')
    expect(res.html).toContain('height: auto')
    expect(res.lintIssues.some((i) => i.ruleId === 'viewport-height')).toBe(true)
    expect(res.lintIssues.some((i) => i.ruleId === 'remote-asset-url')).toBe(true)
    expect(res.lintIssues.some((i) => i.ruleId === 'thick-border')).toBe(true)
    expect(res.warnings.length).toBeGreaterThanOrEqual(3)
  })

  it('HtmlPreviewService.preview captures PNG, natural contentHeight, console logs/errors, and refits tall pages', async () => {
    const renderFrame = vi.fn(async (req) => {
      if (req.domProbeScript) {
        return {
          ok: true,
          bitmapDataUrl: 'data:image/png;base64,PASS1',
          width: req.width,
          height: req.height,
          durationMs: 25,
          domProbeResult: {
            contentHeight: 1240,
            horizontalOverflow: true,
            consoleLogs: [{ level: 'log', message: 'chart mounted' }],
            consoleErrors: [
              { level: 'error', message: 'ReferenceError: foo is not defined', line: 12 }
            ]
          }
        }
      }
      return {
        ok: true,
        bitmapDataUrl: 'data:image/png;base64,PASS2_FITTED',
        width: req.width,
        height: req.height,
        durationMs: 18
      }
    })

    const renderer: OffscreenCaptureRendererLike = { renderFrame }
    const service = new HtmlPreviewService({ renderer })

    const res = await service.preview({
      html: '<style>.box{height:1240px}</style><div class="box">Tall content</div>',
      width: 600,
      appearance: 'light'
    })

    expect(res.ok).toBe(true)
    expect(res.width).toBe(600)
    expect(res.appearance).toBe('light')
    expect(res.contentHeight).toBe(1240)
    expect(res.pngDataUrl).toBe('data:image/png;base64,PASS2_FITTED')
    expect(res.consoleLogs).toEqual([{ level: 'log', message: 'chart mounted' }])
    expect(res.consoleErrors).toEqual([
      { level: 'error', message: 'ReferenceError: foo is not defined', line: 12 }
    ])
    expect(res.horizontalOverflow).toBe(true)
    expect(res.warnings.some((w) => w.includes('Horizontal overflow'))).toBe(true)
    expect(renderFrame).toHaveBeenCalledTimes(2)
    expect(renderFrame.mock.calls[1]![0].height).toBe(1240)
    // Verify base stylesheet and console shim were injected into srcdoc
    expect(renderFrame.mock.calls[0]![0].srcdoc).toContain('data-tuff-html-preview-console')
    expect(renderFrame.mock.calls[0]![0].srcdoc).toContain('color-scheme: light;')
  })

  it('HtmlPreviewService.preview validates width, appearance, input exclusivity, and workspace .html path loading', async () => {
    const workspace = await makeTempDir()
    const htmlFile = join(workspace, 'demo.html')
    const txtFile = join(workspace, 'notes.txt')
    const pngFile = join(workspace, 'logo.png')
    await writeFile(pngFile, VALID_PNG)
    await writeFile(htmlFile, `<html><body><img src="./logo.png"><p>Loaded</p></body></html>`)
    await writeFile(txtFile, 'not html')

    const renderer: OffscreenCaptureRendererLike = {
      renderFrame: vi.fn(async (req) => ({
        ok: true,
        bitmapDataUrl: 'data:image/png;base64,OK',
        width: req.width,
        height: req.height,
        durationMs: 10,
        domProbeResult: { contentHeight: 320, consoleLogs: [], consoleErrors: [] }
      }))
    }
    const service = new HtmlPreviewService({ renderer, defaultWorkspaceRoot: workspace })

    expect((await service.preview({ html: '<div></div>', width: 100 })).ok).toBe(false)
    expect((await service.preview({ html: '<div></div>', width: 2000 })).ok).toBe(false)
    expect((await service.preview({ html: '<div></div>', appearance: 'neon' as 'dark' })).ok).toBe(
      false
    )
    expect((await service.preview({})).ok).toBe(false)
    expect((await service.preview({ html: '<p>a</p>', path: htmlFile })).ok).toBe(false)
    expect((await service.preview({ path: txtFile })).ok).toBe(false)

    const fromPath = await service.preview({ path: htmlFile })
    expect(fromPath.ok).toBe(true)
    expect(fromPath.width).toBe(728)
    expect(fromPath.appearance).toBe('dark')
    expect(fromPath.inlinedImages).toBe(1)
    expect(fromPath.contentHeight).toBe(320)
  })

  it('prepareRenderEnvelope builds a valid tuff:sandbox-ui: envelope with neutralized CSS and inlined images', async () => {
    const workspace = await makeTempDir()
    const imgPath = join(workspace, 'thumb.jpg')
    await writeFile(imgPath, VALID_JPEG)

    const renderer: OffscreenCaptureRendererLike = {
      renderFrame: vi.fn(async () => ({ ok: true, width: 728, height: 400, durationMs: 5 }))
    }
    const service = new HtmlPreviewService({ renderer, defaultWorkspaceRoot: workspace })

    expect(HTML_PREVIEW_MAX_IMAGE_BYTES).toBe(4 * 1024 * 1024)

    const badHeight = await service.prepareRenderEnvelope({
      title: 'Test',
      height: 50,
      html: '<div>Hi</div>'
    })
    expect(badHeight.ok).toBe(false)

    const rendered = await service.prepareRenderEnvelope({
      title: 'Revenue Chart',
      height: 420,
      html: `<style>html { height: 100%; } .card { min-height: 100vh; }</style><div class="card"><img src="${imgPath}"></div><script>window.x = 1;</script>`
    })
    expect(rendered.ok).toBe(true)
    expect(rendered.envelope?.startsWith('tuff:sandbox-ui:')).toBe(true)
    expect(rendered.inlinedImages).toBe(1)
    expect(rendered.spec?.title).toBe('Revenue Chart')
    expect(rendered.spec?.initialHeight).toBe(420)
    expect(rendered.spec?.css).not.toContain('100vh')
    expect(rendered.spec?.html).toContain('data:image/jpeg;base64,')
    expect(rendered.spec?.jsExpressions).toEqual(['window.x = 1;'])
  })
})
