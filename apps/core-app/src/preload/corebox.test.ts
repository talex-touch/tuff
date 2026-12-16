import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = readFileSync(fileURLToPath(new URL('./corebox.ts', import.meta.url)), 'utf8')

describe('corebox lean preload contract', () => {
  it('excludes Sentry, splash overlay, SVG assets, Vue, and WebGL probes', () => {
    expect(source).not.toContain('@sentry/electron')
    expect(source).not.toContain('logo.svg')
    expect(source).not.toContain('useLoading')
    expect(source).not.toContain('useInitialize')
    expect(source).not.toContain("from '@talex-touch/utils/transport'")
    expect(source).not.toContain("from 'vue'")
  })

  it('installs the transport port handoff and tears it down on pagehide', () => {
    expect(source).toContain('installTransportPortHandoff(ipcRenderer, window)')
    expect(source).toContain("window.addEventListener('pagehide', disposeTransportPortHandoff")
  })

  it('exposes only the narrow IPC shim with no invoke or sendSync escape', () => {
    const shim = source.slice(
      source.indexOf('const bridgedElectronAPI'),
      source.indexOf('if (process.contextIsolated)')
    )
    expect(shim).not.toMatch(/\binvoke\s*\(/)
    expect(shim).not.toMatch(/\bsendSync\s*\(/)
    const methods = shim.match(/^\s{4}(send|on|removeListener)\(/gm) ?? []
    expect(methods.length).toBeGreaterThanOrEqual(3)
    expect((shim.match(/assertBridgedChannel\(channel\)/g) ?? []).length).toBe(methods.length)
    expect(source).toContain("exposeInMainWorld('electron', bridgedElectronAPI)")
    expect(source).toContain("exposeInMainWorld('api', api)")
  })
})
