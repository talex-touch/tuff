import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureLayoutFromSnapshot,
  planLayoutApplication,
  WindowLayoutStore,
  type AxWindowInfo,
  type DisplayBounds
} from './index'

const DISPLAY_1: DisplayBounds = Object.freeze({
  id: 'cg-1',
  index: 0,
  isPrimary: true,
  frame: { x: 0, y: 0, width: 1920, height: 1080 },
  visibleFrame: { x: 0, y: 25, width: 1920, height: 1005 }
})

const DISPLAY_2: DisplayBounds = Object.freeze({
  id: 'cg-2',
  index: 1,
  isPrimary: false,
  frame: { x: 1920, y: 0, width: 2560, height: 1440 },
  visibleFrame: { x: 1920, y: 25, width: 2560, height: 1415 }
})

const SAMPLE_WINDOWS: readonly AxWindowInfo[] = Object.freeze([
  {
    nativeId: '101:id:10',
    pid: 101,
    startTime: '1700000',
    appName: 'Code',
    bundleId: 'com.microsoft.VSCode',
    appPath: '/Applications/Visual Studio Code.app',
    title: 'tuff — window-ax',
    frame: { x: 0, y: 25, width: 960, height: 1005 },
    isFront: true,
    isMinimized: false,
    hasUnsavedDocument: false
  },
  {
    nativeId: '202:id:20',
    pid: 202,
    startTime: '1700001',
    appName: 'Safari',
    bundleId: 'com.apple.Safari',
    appPath: '/Applications/Safari.app',
    title: 'API Docs',
    frame: { x: 960, y: 25, width: 960, height: 1005 },
    isFront: false,
    isMinimized: false,
    hasUnsavedDocument: false
  },
  {
    nativeId: '202:id:21',
    pid: 202,
    startTime: '1700001',
    appName: 'Safari',
    bundleId: 'com.apple.Safari',
    appPath: '/Applications/Safari.app',
    title: 'PR Review',
    frame: { x: 1920, y: 25, width: 1280, height: 1415 },
    isFront: false,
    isMinimized: false,
    hasUnsavedDocument: false
  },
  {
    nativeId: '303:id:30',
    pid: 303,
    startTime: '1700002',
    appName: 'Notes',
    bundleId: 'com.apple.Notes',
    appPath: '/System/Applications/Notes.app',
    title: 'Scratch',
    frame: { x: 100, y: 100, width: 600, height: 500 },
    isFront: false,
    isMinimized: true,
    hasUnsavedDocument: false
  }
])

describe('window-ax layouts / rooms', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('captures multi-display layout excluding minimized windows and restores per-display frames cleanly', () => {
    const layout = captureLayoutFromSnapshot('Coding Room', SAMPLE_WINDOWS, [DISPLAY_1, DISPLAY_2])
    expect(layout.name).toBe('Coding Room')
    expect(layout.displays).toHaveLength(2)
    expect(layout.windows).toHaveLength(3) // Notes minimized is excluded
    expect(layout.windows[2]?.displayIndex).toBe(1)

    // Match against shifted PIDs / swapped Safari window ordering + an unrelated Terminal window
    const runningNow: AxWindowInfo[] = [
      {
        ...SAMPLE_WINDOWS[2]!,
        nativeId: '999:id:88',
        pid: 999,
        frame: { x: 50, y: 50, width: 500, height: 500 }
      },
      {
        ...SAMPLE_WINDOWS[1]!,
        nativeId: '999:id:89',
        pid: 999,
        frame: { x: 100, y: 100, width: 500, height: 500 }
      },
      {
        nativeId: '777:id:77',
        pid: 777,
        startTime: '1700999',
        appName: 'Terminal',
        bundleId: 'com.apple.Terminal',
        appPath: '/System/Applications/Utilities/Terminal.app',
        title: 'zsh',
        frame: { x: 0, y: 25, width: 800, height: 600 },
        isFront: false,
        isMinimized: false,
        hasUnsavedDocument: false
      }
    ]

    const plan = planLayoutApplication(layout, runningNow, [DISPLAY_1, DISPLAY_2])
    // Code is not running -> skipped; Terminal must NOT be matched to Code!
    expect(plan.skippedEntries).toHaveLength(1)
    expect(plan.skippedEntries[0]?.appName).toBe('Code')
    expect(plan.moves).toHaveLength(2)

    const apiDocsMove = plan.moves.find((m) => m.entry.titleHint === 'API Docs')!
    const prReviewMove = plan.moves.find((m) => m.entry.titleHint === 'PR Review')!
    expect(apiDocsMove.targetWindow.nativeId).toBe('999:id:89')
    expect(apiDocsMove.targetFrame).toEqual({ x: 960, y: 25, width: 960, height: 1005 })
    expect(prReviewMove.targetWindow.nativeId).toBe('999:id:88')
    expect(prReviewMove.targetFrame).toEqual({ x: 1920, y: 25, width: 1280, height: 1415 })
  })

  it('scales relative frames gracefully when secondary monitor is unplugged or resolution changes', () => {
    const layout = captureLayoutFromSnapshot('Dual', SAMPLE_WINDOWS, [DISPLAY_1, DISPLAY_2])
    const laptopOnly: DisplayBounds = {
      id: 'cg-laptop',
      index: 0,
      isPrimary: true,
      frame: { x: 0, y: 0, width: 1440, height: 900 },
      visibleFrame: { x: 0, y: 25, width: 1440, height: 875 }
    }
    const plan = planLayoutApplication(layout, [SAMPLE_WINDOWS[2]!], [laptopOnly])
    expect(plan.moves).toHaveLength(1)
    // Originally left half of 2560x1415 -> restored as left half of 1440x875!
    expect(plan.moves[0]?.targetFrame).toEqual({ x: 0, y: 25, width: 720, height: 875 })
  })

  it('persists named layouts atomically to JSON on disk and supports save/list/update/delete', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-window-layouts-'))
    tempDirs.push(dir)
    const filePath = path.join(dir, 'layouts.json')

    const store = new WindowLayoutStore(filePath)
    const saved = await store.save('Focus', SAMPLE_WINDOWS, [DISPLAY_1, DISPLAY_2])
    expect(saved.id).toMatch(/^layout_/)
    expect(await store.list()).toHaveLength(1)

    // Updating same name preserves ID & createdAt
    const updated = await store.save('Focus', [SAMPLE_WINDOWS[0]!], [DISPLAY_1])
    expect(updated.id).toBe(saved.id)
    expect(updated.createdAt).toBe(saved.createdAt)
    expect(updated.windows).toHaveLength(1)

    // Reload from a fresh store instance to prove JSON durability
    const reloaded = new WindowLayoutStore(filePath)
    const loadedList = await reloaded.list()
    expect(loadedList).toHaveLength(1)
    expect(loadedList[0]?.name).toBe('Focus')
    expect(loadedList[0]?.windows).toHaveLength(1)

    expect(await reloaded.delete(saved.id)).toBe(true)
    expect(await reloaded.delete(saved.id)).toBe(false)
    expect(await reloaded.list()).toHaveLength(0)
  })
})
