import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  MAC_AX_SET_FRAME_SCRIPT,
  MAC_AX_SNAPSHOT_SCRIPT,
  parseAxActionResult,
  parseAxSnapshot,
  WindowAxPermissionError,
  WindowAxService,
  type WindowAxExecRunner
} from './index'

const SNAPSHOT_JSON = JSON.stringify({
  displays: [
    {
      id: 'cg-1',
      index: 0,
      isPrimary: true,
      frame: { x: 0, y: 0, width: 1920, height: 1080 },
      visibleFrame: { x: 0, y: 25, width: 1920, height: 1005 }
    }
  ],
  windows: [
    {
      nativeId: '42:id:101',
      pid: 42,
      startTime: '1700000',
      appName: 'Safari',
      bundleId: 'com.apple.Safari',
      appPath: '/Applications/Safari.app',
      title: 'Docs',
      frame: { x: 200, y: 120, width: 1000, height: 700 },
      isFront: true,
      isMinimized: false,
      hasUnsavedDocument: false
    }
  ]
})

describe('WindowAxService end-to-end & JXA sandbox verification', () => {
  it('executes geometry commands, records history, restores previous frame, and manages layouts', async () => {
    const calls: Array<{ executable: string; args: readonly string[] }> = []
    const execRunner: WindowAxExecRunner = vi.fn(async (executable, args) => {
      calls.push({ executable, args })
      const script = String(args[3] ?? '')
      if (script.includes("TuffWindowAxOperation = 'snapshot'")) {
        return { stdout: SNAPSHOT_JSON, stderr: '' }
      }
      return { stdout: '{"success":true}', stderr: '' }
    })

    const service = new WindowAxService({
      platform: 'darwin',
      execRunner,
      layoutFilePath: null
    })

    // 1. Apply left-half -> verifies argv carries target rect without shell interpolation
    const leftResult = await service.executeGeometryCommand('left-half')
    expect(leftResult).toEqual({
      command: 'left-half',
      status: 'completed',
      windowNativeId: '42:id:101',
      frame: { x: 0, y: 25, width: 960, height: 1005 }
    })
    expect(calls[1]?.executable).toBe('/usr/bin/osascript')
    expect(calls[1]?.args.slice(-8)).toEqual([
      '42',
      '1700000',
      'com.apple.Safari',
      '42:id:101',
      '0',
      '25',
      '960',
      '1005'
    ])

    // 2. Restore previous frame pops (200, 120, 1000, 700)
    const restoreResult = await service.executeGeometryCommand('restore-frame')
    expect(restoreResult).toEqual({
      command: 'restore-frame',
      status: 'completed',
      windowNativeId: '42:id:101',
      frame: { x: 200, y: 120, width: 1000, height: 700 }
    })
    // Second restore with empty history returns honest 'no-history'
    const emptyRestore = await service.executeGeometryCommand('restore-frame')
    expect(emptyRestore.status).toBe('no-history')

    // 3. Space switch passes fixed direction via argv
    const spaceRes = await service.executeGeometryCommand('next-space')
    expect(spaceRes.status).toBe('completed')
    expect(calls.at(-1)?.args.at(-1)).toBe('next')

    // 4. Save, list, apply, delete layout
    const saved = await service.saveLayout('Workstation')
    expect(saved.name).toBe('Workstation')
    expect(await service.listLayouts()).toHaveLength(1)

    const applied = await service.applyLayout(saved.id)
    expect(applied).toEqual({
      layoutId: saved.id,
      layoutName: 'Workstation',
      applied: 1,
      skipped: 0,
      failed: 0,
      total: 1
    })
    expect(await service.deleteLayout(saved.id)).toBe(true)
    expect(await service.listLayouts()).toHaveLength(0)
  })

  it('verifies MAC_AX_SNAPSHOT_SCRIPT and MAC_AX_SET_FRAME_SCRIPT enforce stable :id: and Accessibility fail-closed', () => {
    const setOps: Array<{ prop: string; value: number[] }> = []
    const makeWindow = (id: number | null, title: string) => {
      const win = {
        name: () => title,
        position: () => [100, 80],
        size: () => [900, 600],
        attributes: {
          byName: (name: string) => {
            if (name === 'AXWindowNumber' && id !== null) return { value: () => id }
            if (name === 'AXMain') return { value: () => id === 101 }
            if (name === 'AXMinimized') return { value: () => false }
            if (name === 'AXModified') return { value: () => id === 101 }
            return null
          }
        }
      }
      return new Proxy(win, {
        set(target, prop, value) {
          if (prop === 'position' || prop === 'size') {
            setOps.push({ prop, value })
            return true
          }
          return Reflect.set(target, prop, value)
        }
      })
    }

    const sandbox = {
      ObjC: { import: vi.fn(), unwrap: (v: unknown) => v },
      $: {
        AXIsProcessTrusted: () => true,
        NSScreen: {
          screens: {
            count: 1,
            objectAtIndex: () => ({
              frame: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
              visibleFrame: { origin: { x: 0, y: 50 }, size: { width: 1920, height: 1005 } },
              deviceDescription: { objectForKey: () => 42 }
            })
          }
        },
        NSRunningApplication: {
          runningApplicationWithProcessIdentifier: () => ({
            launchDate: { timeIntervalSince1970: 1700 },
            bundleIdentifier: 'com.apple.Safari'
          })
        }
      },
      Application: () => ({
        applicationProcesses: {
          whose: () => () => [
            {
              unixId: () => 42,
              name: () => 'Safari',
              applicationFile: () => ({ posixPath: () => '/Applications/Safari.app' }),
              frontmost: () => true,
              windows: () => [makeWindow(101, 'Stable'), makeWindow(null, 'Unidentifiable')]
            }
          ]
        }
      })
    }

    const snapOut = String(vm.runInNewContext(MAC_AX_SNAPSHOT_SCRIPT, sandbox))
    const parsed = parseAxSnapshot(snapOut, 'darwin')
    expect(parsed.displays[0]?.visibleFrame).toEqual({ x: 0, y: 25, width: 1920, height: 1005 })
    // Unidentifiable window skipped (never bound to positional index!)
    expect(parsed.windows).toHaveLength(1)
    expect(parsed.windows[0]?.nativeId).toBe('42:id:101')
    expect(parsed.windows[0]?.hasUnsavedDocument).toBe(true)

    // Set frame performs size -> position -> size on matched stable window
    const setOut = String(
      vm.runInNewContext(`${MAC_AX_SET_FRAME_SCRIPT}\n;run(argv);`, {
        ...sandbox,
        argv: ['42', '1700000', 'com.apple.Safari', '42:id:101', '0', '25', '960', '1005']
      })
    )
    expect(() => parseAxActionResult(setOut, 'darwin')).not.toThrow()
    expect(setOps).toEqual([
      { prop: 'size', value: [960, 1005] },
      { prop: 'position', value: [0, 25] },
      { prop: 'size', value: [960, 1005] }
    ])

    // Accessibility denied fails closed
    const deniedOut = String(
      vm.runInNewContext(MAC_AX_SNAPSHOT_SCRIPT, {
        ...sandbox,
        $: { ...sandbox.$, AXIsProcessTrusted: () => false }
      })
    )
    expect(() => parseAxSnapshot(deniedOut, 'darwin')).toThrow(WindowAxPermissionError)
  })
})
