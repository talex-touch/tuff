import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import {
  AttachmentStagingService,
  createMemoryAttachmentBlobStorage
} from './attachment-staging-service'
import { DeviceSimulatorManager, type DeviceCommandRunner } from './device-simulator-manager'
import { HtmlPreviewService, type OffscreenCaptureRendererLike } from './html-preview-service'
import {
  createIntelligenceUiToolDispatcher,
  INTELLIGENCE_UI_CANONICAL_TO_UPSTREAM,
  INTELLIGENCE_UI_CATALOG_TOOLS,
  INTELLIGENCE_UI_MCP_MAX_OUTPUT_BYTES,
  INTELLIGENCE_UI_MCP_TOOLS,
  INTELLIGENCE_UI_UPSTREAM_ALIASES,
  resolveIntelligenceUiToolName
} from './preview-mcp-tools'
import {
  PreviewTabManager,
  type PreviewCdpEventListener,
  type PreviewTabDriver
} from './preview-tab-manager'
import { IntelligenceUiThemeService } from './theme-service'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01
])

const EXPECTED_UPSTREAM_NAMES = [
  'html_preview',
  'html_render',
  'preview_open',
  'preview_act',
  'preview_snapshot',
  'preview_evaluate',
  'preview_navigate',
  'preview_resize',
  'preview_set_appearance',
  'preview_dialog',
  'preview_wait_for',
  'preview_recording_start',
  'preview_recording_stop',
  'preview_status',
  't3_preview_list',
  't3_preview_close',
  'device_list',
  'device_open',
  'device_screenshot',
  'device_close',
  't3_theme_read',
  't3_theme_set',
  't3_attachment_prepare_upload',
  't3_attachment_discard',
  't3_thread_send_attachments'
] as const

describe('preview-mcp-tools', () => {
  it('exposes all 25 upstream tools with strict additionalProperties: false and matching catalog/alias maps', () => {
    expect(INTELLIGENCE_UI_MCP_TOOLS).toHaveLength(25)
    expect(INTELLIGENCE_UI_CATALOG_TOOLS).toHaveLength(25)
    expect(Object.keys(INTELLIGENCE_UI_UPSTREAM_ALIASES)).toHaveLength(25)
    expect(Object.keys(INTELLIGENCE_UI_CANONICAL_TO_UPSTREAM)).toHaveLength(25)

    for (const upstream of EXPECTED_UPSTREAM_NAMES) {
      const canonical = INTELLIGENCE_UI_UPSTREAM_ALIASES[upstream]
      expect(canonical).toBeTruthy()
      expect(INTELLIGENCE_UI_CANONICAL_TO_UPSTREAM[canonical!]).toBe(upstream)
      expect(resolveIntelligenceUiToolName(upstream)).toBe(canonical)
      expect(resolveIntelligenceUiToolName(canonical!)).toBe(canonical)
    }

    for (const tool of INTELLIGENCE_UI_MCP_TOOLS) {
      expect(tool.inputSchema.additionalProperties).toBe(false)
      expect(tool.inputSchema.type).toBe('object')
    }
  })

  it('dispatches all 25 tools end-to-end across both canonical and upstream names with validation and 64 KiB cap', async () => {
    // 1. HtmlPreviewService mock
    const renderer: OffscreenCaptureRendererLike = {
      renderFrame: vi.fn(async (req) => ({
        ok: true,
        bitmapDataUrl: `data:image/png;base64,${VALID_PNG.toString('base64')}`,
        width: req.width,
        height: req.height,
        durationMs: 12,
        domProbeResult: { contentHeight: 280, consoleLogs: [], consoleErrors: [] }
      }))
    }
    const htmlPreview = new HtmlPreviewService({ renderer })

    // 2. PreviewTabManager with mock driver
    const listenersByTab = new Map<string, Set<PreviewCdpEventListener>>()
    const previewTabs = new PreviewTabManager({
      driverFactory: ({ tabId }) => {
        const listeners = new Set<PreviewCdpEventListener>()
        listenersByTab.set(tabId, listeners)
        let url = 'about:blank'
        const driver: PreviewTabDriver = {
          id: tabId,
          async sendCommand<T = Record<string, unknown>>(method: string): Promise<T> {
            if (method === 'Accessibility.getFullAXTree') {
              return {
                nodes: [
                  {
                    nodeId: '1',
                    role: { value: 'button' },
                    name: { value: 'Go' },
                    backendDOMNodeId: 7
                  }
                ]
              } as T
            }
            if (method === 'DOM.getBoxModel') {
              return { model: { border: [0, 0, 20, 0, 20, 20, 0, 20] } } as T
            }
            if (method === 'DOM.resolveNode') {
              return { object: { objectId: 'obj-7' } } as T
            }
            if (method === 'Runtime.evaluate') {
              return { result: { value: true } } as T
            }
            return {} as T
          },
          onEvent(l) {
            listeners.add(l)
            return () => listeners.delete(l)
          },
          async navigate(u) {
            url = u
            return { url: u, title: 'Demo' }
          },
          async capturePng() {
            return VALID_PNG
          },
          getUrl: () => url,
          getTitle: () => 'Demo',
          isLoading: () => false,
          setVisible: () => undefined,
          isDestroyed: () => false,
          destroy: () => {
            listeners.clear()
          }
        }
        return driver
      },
      writeFileAtomic: async () => undefined
    })

    // 3. DeviceSimulatorManager with mock runner
    const deviceRunner: DeviceCommandRunner = {
      async execFile(cmd, args) {
        if (cmd === 'xcrun' && args[1] === 'list') {
          return {
            stdout: Buffer.from(
              JSON.stringify({
                devices: {
                  'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
                    { udid: 'UDID-1', name: 'iPhone 16', state: 'Booted', isAvailable: true }
                  ]
                }
              })
            ),
            stderr: '',
            exitCode: 0
          }
        }
        if (cmd === 'xcrun' && args[1] === 'io') {
          return { stdout: VALID_PNG, stderr: '', exitCode: 0 }
        }
        if (cmd === 'xcrun' && args[1] === 'shutdown') {
          return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 }
        }
        return { stdout: Buffer.alloc(0), stderr: 'not installed', exitCode: 1, enoent: true }
      }
    }
    const devices = new DeviceSimulatorManager({ hostPlatform: 'darwin', runner: deviceRunner })

    // 4. ThemeService & AttachmentStagingService
    const themes = new IntelligenceUiThemeService()
    const attachments = new AttachmentStagingService({
      storage: createMemoryAttachmentBlobStorage()
    })

    const dispatcher = createIntelligenceUiToolDispatcher({
      htmlPreview,
      previewTabs,
      devices,
      themes,
      attachments,
      defaultThreadId: 'thread-e2e'
    })

    const ctx = { threadId: 'thread-e2e', runId: 'run-1' }

    // 1. html_preview
    const r1 = await dispatcher.dispatch(
      'html_preview',
      { html: '<div>Hello</div>', width: 728 },
      ctx
    )
    expect(r1.isError).toBe(false)
    expect(JSON.parse(r1.output).contentHeight).toBe(280)

    // 2. html_render
    const r2 = await dispatcher.dispatch(
      'html_render',
      { title: 'Summary', height: 280, html: '<div>Hello</div>' },
      ctx
    )
    expect(r2.isError).toBe(false)
    expect(r2.output.startsWith('tuff:sandbox-ui:')).toBe(true)

    // 3. preview_open
    const r3 = await dispatcher.dispatch(
      'preview_open',
      { target: { kind: 'environment-port', port: 5173 } },
      ctx
    )
    expect(r3.isError).toBe(false)
    const tabId = JSON.parse(r3.output).tab.tabId as string

    // 4. preview_status
    const r4 = await dispatcher.dispatch('preview_status', { tabId }, ctx)
    expect(r4.isError).toBe(false)

    // 5. t3_preview_list
    const r5 = await dispatcher.dispatch('t3_preview_list', { cursor: 0, limit: 10 }, ctx)
    expect(r5.isError).toBe(false)
    expect(JSON.parse(r5.output).tabs).toHaveLength(1)

    // 6. preview_navigate
    const r6 = await dispatcher.dispatch(
      'preview_navigate',
      { tabId, url: 'http://127.0.0.1:5173/home', readiness: 'load' },
      ctx
    )
    expect(r6.isError).toBe(false)

    // 7. preview_snapshot
    const r7 = await dispatcher.dispatch('preview_snapshot', { tabId, includeImage: true }, ctx)
    expect(r7.isError).toBe(false)
    expect(JSON.parse(r7.output).accessibilityTree).toContain('[ref=g3-e1]')

    // 8. preview_act
    const r8 = await dispatcher.dispatch(
      'preview_act',
      { tabId, action: 'click', locator: 'aria-ref=g3-e1' },
      ctx
    )
    expect(r8.isError).toBe(false)

    // 9. preview_evaluate
    const r9 = await dispatcher.dispatch(
      'preview_evaluate',
      { tabId, expression: 'document.title' },
      ctx
    )
    expect(r9.isError).toBe(false)

    // 10. preview_wait_for
    const r10 = await dispatcher.dispatch(
      'preview_wait_for',
      { tabId, urlIncludes: '/home', text: 'Demo', timeoutMs: 1000 },
      ctx
    )
    expect(r10.isError).toBe(false)

    // 11. preview_dialog (trigger dialog via mock listener first)
    for (const l of listenersByTab.get(tabId)!) {
      l('Page.javascriptDialogOpening', { type: 'confirm', message: 'Proceed?' })
    }
    const r11 = await dispatcher.dispatch('preview_dialog', { tabId, accept: true }, ctx)
    expect(r11.isError).toBe(false)

    // 12. preview_resize
    const r12 = await dispatcher.dispatch(
      'preview_resize',
      { tabId, mode: 'preset', preset: 'iphone-14-pro-max', orientation: 'portrait' },
      ctx
    )
    expect(r12.isError).toBe(false)

    // 13. preview_set_appearance
    const r13 = await dispatcher.dispatch(
      'preview_set_appearance',
      { tabId, colorScheme: 'dark' },
      ctx
    )
    expect(r13.isError).toBe(false)

    // 14. preview_recording_start
    const r14 = await dispatcher.dispatch('preview_recording_start', { tabId }, ctx)
    expect(r14.isError).toBe(false)

    // 15. preview_recording_stop
    const r15 = await dispatcher.dispatch('preview_recording_stop', { tabId }, ctx)
    expect(r15.isError).toBe(false)

    // 16. t3_preview_close
    const r16 = await dispatcher.dispatch('t3_preview_close', { tabId }, ctx)
    expect(r16.isError).toBe(false)

    // 17. device_list
    const r17 = await dispatcher.dispatch('device_list', {}, ctx)
    expect(r17.isError).toBe(false)

    // 18. device_open
    const r18 = await dispatcher.dispatch('device_open', { deviceId: 'UDID-1' }, ctx)
    expect(r18.isError).toBe(false)

    // 19. device_screenshot
    const r19 = await dispatcher.dispatch('device_screenshot', { deviceId: 'UDID-1' }, ctx)
    expect(r19.isError).toBe(false)

    // 20. device_close
    const r20 = await dispatcher.dispatch(
      'device_close',
      { deviceId: 'UDID-1', shutdown: true },
      ctx
    )
    expect(r20.isError).toBe(false)

    // 21. t3_theme_read
    const r21 = await dispatcher.dispatch('t3_theme_read', {}, ctx)
    expect(r21.isError).toBe(false)

    // 22. t3_theme_set
    const r22 = await dispatcher.dispatch(
      't3_theme_set',
      { themeId: 'tds-obsidian-cobalt', appearance: 'dark' },
      ctx
    )
    expect(r22.isError).toBe(false)

    // 23. t3_attachment_prepare_upload (create two: one to discard, one to send)
    const r23a = await dispatcher.dispatch(
      't3_attachment_prepare_upload',
      { upload: { type: 'file', name: 'drop.txt', mimeType: 'text/plain', sizeBytes: 4 } },
      ctx
    )
    expect(r23a.isError).toBe(false)
    const dropId = JSON.parse(r23a.output).attachmentId as string

    // 24. t3_attachment_discard
    const r24 = await dispatcher.dispatch('t3_attachment_discard', { attachmentId: dropId }, ctx)
    expect(r24.isError).toBe(false)

    const r23b = await dispatcher.dispatch(
      'tuff_attachment_prepare_upload',
      { upload: { type: 'file', name: 'note.md', mimeType: 'text/markdown', sizeBytes: 5 } },
      ctx
    )
    const sendPrep = JSON.parse(r23b.output)
    await attachments.writeUploadBytes(sendPrep.attachmentId, Buffer.from('# Hi\n'), {
      uploadToken: sendPrep.uploadToken
    })

    // 25. t3_thread_send_attachments
    const r25 = await dispatcher.dispatch(
      't3_thread_send_attachments',
      {
        message: 'Attached markdown',
        attachments: [
          {
            type: 'file',
            id: sendPrep.attachmentId,
            name: 'note.md',
            mimeType: 'text/markdown',
            sizeBytes: 5
          }
        ]
      },
      ctx
    )
    expect(r25.isError).toBe(false)
    expect(JSON.parse(r25.output).modelPayloads[0].kind).toBe('text')

    // Validation & guard tests
    const badExtraProp = await dispatcher.dispatch(
      'tuff_preview_status',
      { unexpectedKey: true },
      ctx
    )
    expect(badExtraProp.isError).toBe(true)
    expect(JSON.parse(badExtraProp.output).errorCode).toBe('TOOL_INPUT_INVALID')

    const unknownTool = await dispatcher.dispatch('does_not_exist', {}, ctx)
    expect(unknownTool.isError).toBe(true)
    expect(JSON.parse(unknownTool.output).errorCode).toBe('TOOL_NOT_FOUND')

    // Missing service returns TOOL_SERVICE_UNAVAILABLE
    const emptyDispatcher = createIntelligenceUiToolDispatcher({})
    const unavail = await emptyDispatcher.dispatch('tuff_theme_read', {}, ctx)
    expect(unavail.isError).toBe(true)
    expect(JSON.parse(unavail.output).errorCode).toBe('TOOL_SERVICE_UNAVAILABLE')

    // 64 KiB hard output cap test (oversized inline PNG data URL omitted cleanly while keeping JSON valid)
    const bigPngRenderer: OffscreenCaptureRendererLike = {
      renderFrame: async (req) => ({
        ok: true,
        bitmapDataUrl: `data:image/png;base64,${'A'.repeat(120 * 1024)}`,
        width: req.width,
        height: req.height,
        durationMs: 5,
        domProbeResult: { contentHeight: 300, consoleLogs: [], consoleErrors: [] }
      })
    }
    const cappedDispatcher = createIntelligenceUiToolDispatcher({
      htmlPreview: new HtmlPreviewService({ renderer: bigPngRenderer })
    })
    const cappedOut = await cappedDispatcher.dispatch('tuff_html_preview', {
      html: '<div>big</div>'
    })
    expect(cappedOut.isError).toBe(false)
    expect(Buffer.byteLength(cappedOut.output, 'utf8')).toBeLessThanOrEqual(
      INTELLIGENCE_UI_MCP_MAX_OUTPUT_BYTES
    )
    const parsedCapped = JSON.parse(cappedOut.output)
    expect(parsedCapped.contentHeight).toBe(300)
    expect(parsedCapped.outputTruncated).toBe(true)

    await previewTabs.dispose()
    devices.dispose()
    attachments.dispose()
  })
})
