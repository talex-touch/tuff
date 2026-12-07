import { describe, expect, it } from 'vitest'
import {
  assessQuitRisk,
  fuzzyScoreText,
  QUIT_APP_SHORTCUT_HINT,
  searchSwitchableWindows,
  WindowMruTracker,
  type AxWindowInfo
} from './index'

const WINDOWS: readonly AxWindowInfo[] = Object.freeze([
  {
    nativeId: '10:id:1',
    pid: 10,
    startTime: '1700',
    appName: 'Visual Studio Code',
    bundleId: 'com.microsoft.VSCode',
    appPath: '/Applications/Visual Studio Code.app',
    title: '• auth-service.ts — tuff',
    frame: { x: 0, y: 25, width: 1200, height: 900 },
    isFront: true,
    isMinimized: false,
    hasUnsavedDocument: true
  },
  {
    nativeId: '20:id:2',
    pid: 20,
    startTime: '1701',
    appName: 'Safari',
    bundleId: 'com.apple.Safari',
    appPath: '/Applications/Safari.app',
    title: 'Pull Requests — GitHub',
    frame: { x: 200, y: 50, width: 1200, height: 900 },
    isFront: false,
    isMinimized: false,
    hasUnsavedDocument: false
  },
  {
    nativeId: '30:id:3',
    pid: 30,
    startTime: '1702',
    appName: 'Terminal',
    bundleId: 'com.apple.Terminal',
    appPath: '/System/Applications/Utilities/Terminal.app',
    title: 'zsh — ~/workspace',
    frame: { x: 400, y: 100, width: 900, height: 700 },
    isFront: false,
    isMinimized: false,
    hasUnsavedDocument: false
  }
])

describe('window-ax switcher & unsaved quit safety', () => {
  it('orders non-frontmost MRU windows first in forward mode and reverses in backward mode', () => {
    const tracker = new WindowMruTracker()
    tracker.recordFocus('20:id:2')
    tracker.recordFocus('30:id:3')
    tracker.recordFocus('10:id:1') // currently frontmost

    const forward = searchSwitchableWindows(WINDOWS, '', {
      direction: 'forward',
      mruIds: tracker.snapshot()
    })
    // Terminal (most recent non-frontmost) -> Safari -> VS Code (current frontmost last)
    expect(forward.map((c) => c.window.nativeId)).toEqual(['30:id:3', '20:id:2', '10:id:1'])

    const backward = searchSwitchableWindows(WINDOWS, '', {
      direction: 'backward',
      mruIds: tracker.snapshot()
    })
    expect(backward.map((c) => c.window.nativeId)).toEqual(['20:id:2', '30:id:3', '10:id:1'])
  })

  it('fuzzy searches across app names, titles, acronyms, and multi-token queries', () => {
    expect(fuzzyScoreText('vsc', 'Visual Studio Code')).toBeGreaterThan(0)
    expect(fuzzyScoreText('sf gh', 'Safari Pull Requests — GitHub')).toBeGreaterThan(0)
    expect(fuzzyScoreText('zzz', 'Safari')).toBe(0)

    const hits = searchSwitchableWindows(WINDOWS, 'vsc auth')
    expect(hits).toHaveLength(1)
    expect(hits[0]?.window.nativeId).toBe('10:id:1')
  })

  it('flags unsaved-document and editor quit risks with ⌃⇧Q confirmation requirement', () => {
    const dirty = assessQuitRisk(WINDOWS[0]!)
    expect(dirty.highRisk).toBe(true)
    expect(dirty.requiresConfirmation).toBe(true)
    expect(dirty.shortcutHint).toBe(QUIT_APP_SHORTCUT_HINT)

    const editedTitle = assessQuitRisk({
      appName: 'Preview',
      title: 'Contract.pdf — Edited',
      bundleId: 'com.apple.Preview',
      hasUnsavedDocument: false
    })
    expect(editedTitle.highRisk).toBe(true)
    expect(editedTitle.requiresConfirmation).toBe(true)

    const browser = assessQuitRisk(WINDOWS[1]!)
    expect(browser.highRisk).toBe(false)
    expect(browser.requiresConfirmation).toBe(true)
  })
})
