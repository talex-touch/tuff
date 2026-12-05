import { describe, expect, it } from 'vitest'
import {
  OPEN_MANAGER_EVALUATE_TIMEOUT_MS,
  OPEN_MANAGER_EXPRESSION_TIMEOUT_MS,
  buildDiagnosticRefreshExpression,
  buildIsolatedAppSetting,
  buildSeedExpression,
  inspectTargetExpression,
  openManagerExpression,
  selectSettingsTarget,
  waitForAppIndexReadyExpression,
  type DevToolsTarget,
  type TargetProbeSnapshot
} from './coreapp-visible-app-index-workbench-probe'
import { RAW_MAIN_PROCESS_CHANNEL } from '../src/shared/ipc/raw-channel'

function makeTarget(id: string, url: string, title = 'Tuff'): DevToolsTarget {
  return {
    id,
    title,
    type: 'page',
    url,
    webSocketDebuggerUrl: `ws://127.0.0.1/${id}`
  }
}

function makeSnapshot(overrides: Partial<TargetProbeSnapshot> = {}): TargetProbeSnapshot {
  return {
    href: 'app://tuff/renderer/index.html#/home',
    readyState: 'complete',
    hasRouter: true,
    hasChannelBridge: true,
    hasSettingsShell: false,
    isOverlayWindow: false,
    text: 'Home Settings',
    ...overrides
  }
}

describe('visible app index workbench probe helpers', () => {
  it('writes dev.developerMode in isolated app-setting.ini rather than retired advancedSettings', () => {
    expect(buildIsolatedAppSetting()).toEqual({
      beginner: { init: true },
      dev: { developerMode: true }
    })
  })

  it('uses RAW_MAIN_PROCESS_CHANNEL send/on instead of missing ipcRenderer.invoke (#1775)', () => {
    const inspectExpr = inspectTargetExpression()
    expect(inspectExpr).toContain('hasChannelBridge')
    expect(inspectExpr).toContain('.SettingsPage')
    expect(inspectExpr).not.toContain('hasIpcInvoke')
    expect(inspectExpr).not.toContain('.AppSettings-Container')

    for (const expr of [
      waitForAppIndexReadyExpression(),
      buildSeedExpression([]),
      buildDiagnosticRefreshExpression([])
    ]) {
      expect(expr).toContain(RAW_MAIN_PROCESS_CHANNEL)
      expect(expr).not.toContain('ipcRenderer?.invoke')
      expect(expr).not.toContain('ipcRenderer.invoke')
    }
  })

  it('selects main/settings shell targets via channel bridge while excluding overlays and devtools', () => {
    const selectedColdBoot = selectSettingsTarget(
      [
        {
          target: makeTarget('devtools', 'devtools://devtools/bundled/inspector.html', 'DevTools'),
          snapshot: makeSnapshot({ href: 'devtools://devtools/bundled/inspector.html' })
        },
        {
          target: makeTarget('corebox', 'app://tuff/renderer/index.html#/core-box', 'CoreBox'),
          snapshot: makeSnapshot({
            href: 'app://tuff/renderer/index.html#/core-box',
            isOverlayWindow: true,
            text: 'App Settings'
          })
        },
        {
          target: makeTarget('home', 'app://tuff/renderer/index.html#/home', 'Tuff'),
          snapshot: makeSnapshot({ href: 'app://tuff/renderer/index.html#/home' })
        }
      ],
      { allowAppShell: true }
    )
    expect(selectedColdBoot?.id).toBe('home')

    const bridge = { send: () => {}, on: () => () => {} }
    const selectedSettings = selectSettingsTarget([
      {
        target: makeTarget(
          'settings',
          'app://tuff/renderer/index.html#/setting/file-index',
          'Tuff'
        ),
        snapshot: makeSnapshot({
          href: 'app://tuff/renderer/index.html#/setting/file-index',
          hasChannelBridge: typeof bridge.send === 'function' && typeof bridge.on === 'function',
          hasSettingsShell: true,
          text: 'File Index'
        })
      }
    ])
    expect(selectedSettings?.id).toBe('settings')

    expect(
      selectSettingsTarget([
        {
          target: makeTarget('overlay', 'app://tuff/renderer/index.html#/division-box', 'Division'),
          snapshot: makeSnapshot({
            href: 'app://tuff/renderer/index.html#/division-box',
            hasSettingsShell: true,
            isOverlayWindow: true
          })
        }
      ])
    ).toBeUndefined()
  })

  it('routes through /setting/file-index -> /setting/applications to open the launch-zone drawer', () => {
    expect(OPEN_MANAGER_EVALUATE_TIMEOUT_MS).toBeGreaterThan(OPEN_MANAGER_EXPRESSION_TIMEOUT_MS)
    const expr = openManagerExpression()
    expect(expr).toContain('const deadline = Date.now() +')
    expect(expr).toContain('Math.min(deadline, Date.now() + stepMaxMs)')
    expect(expr).toContain('/setting/file-index')
    expect(expr).toContain('/setting/applications')
    expect(expr).toContain('[data-testid="app-index-launch-zone"] .app-index-manager')
    expect(expr).not.toContain('[data-settings-section="file-index"]')
  })
})
