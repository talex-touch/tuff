import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
  MAC_AX_MENUBAR_LIST_SCRIPT,
  MAC_AX_MENUBAR_PRESS_SCRIPT,
  MenuBarAxService,
  parseAxActionResult,
  parseMacMenuBarSnapshot,
  searchMenuBarItems,
  WindowAxIdentityChangedError,
  WindowAxPermissionError,
  WindowAxUnsupportedError
} from './index'

interface MockMenuNode {
  title: string
  enabled?: boolean
  cmdChar?: string
  cmdModifiers?: number
  children?: MockMenuNode[]
  onPress?: () => void
}

function makeJxaMenuItem(node: MockMenuNode) {
  return {
    name: () => node.title,
    enabled: () => node.enabled !== false,
    attributes: {
      byName: (attrName: string) => {
        if (attrName === 'AXTitle') return { value: () => node.title }
        if (attrName === 'AXEnabled') return { value: () => node.enabled !== false }
        if (attrName === 'AXMenuItemCmdChar' && node.cmdChar) return { value: () => node.cmdChar }
        if (attrName === 'AXMenuItemCmdModifiers' && node.cmdModifiers !== undefined) {
          return { value: () => node.cmdModifiers }
        }
        return null
      }
    },
    menus: () =>
      node.children && node.children.length > 0
        ? [{ menuItems: () => node.children!.map(makeJxaMenuItem) }]
        : [],
    actions: {
      byName: (actionName: string) => ({
        exists: () => actionName === 'AXPress',
        perform: () => node.onPress?.()
      })
    },
    click: () => node.onPress?.()
  }
}

function createMenuBarSandbox(options: {
  trusted?: boolean
  pid?: number
  startTimeSec?: number
  bundleId?: string
  appName?: string
  topMenus?: MockMenuNode[]
  throwError?: Error
}) {
  const topMenus = options.topMenus ?? []
  return {
    ObjC: { import: vi.fn(), unwrap: (v: unknown) => v },
    $: {
      AXIsProcessTrusted: () => options.trusted !== false,
      NSRunningApplication: {
        runningApplicationWithProcessIdentifier: () => ({
          launchDate: { timeIntervalSince1970: options.startTimeSec ?? 1700 },
          bundleIdentifier: options.bundleId ?? 'com.apple.Preview'
        })
      }
    },
    Application: () => ({
      applicationProcesses: {
        whose: () => () => {
          if (options.throwError) throw options.throwError
          return [
            {
              unixId: () => options.pid ?? 55,
              name: () => options.appName ?? 'Preview',
              menuBars: () => [
                {
                  menuBarItems: () =>
                    topMenus.map((top) => ({
                      name: () => top.title,
                      menus: () => [{ menuItems: () => (top.children ?? []).map(makeJxaMenuItem) }]
                    }))
                }
              ]
            }
          ]
        }
      }
    })
  }
}

describe('window-ax macOS AXMenuBar enumeration, budgets, fuzzy search & AXPress', () => {
  it('enumerates breadcrumbs with shortcuts, skips Apple/disabled/separators, and invokes AXPress safely', () => {
    const exportPdfPress = vi.fn()
    const tree: MockMenuNode[] = [
      { title: '', children: [{ title: 'About This Mac' }] },
      {
        title: 'File',
        children: [
          { title: 'New Window', cmdChar: 'n', cmdModifiers: 0 },
          { title: '' }, // separator
          { title: 'Revert To Saved', enabled: false },
          {
            title: 'Export',
            children: [
              { title: 'PDF…', cmdChar: 'e', cmdModifiers: 1, onPress: exportPdfPress },
              { title: 'PNG…' }
            ]
          }
        ]
      }
    ]

    const listOut = String(
      vm.runInNewContext(`${MAC_AX_MENUBAR_LIST_SCRIPT}\n;run(argv);`, {
        ...createMenuBarSandbox({ topMenus: tree }),
        argv: ['4', '400', '250', '60', '600']
      })
    )
    const snapshot = parseMacMenuBarSnapshot(listOut, 10_000)
    expect(snapshot.appName).toBe('Preview')
    expect(snapshot.truncated).toBe(false)
    expect(snapshot.items.map((i) => [i.breadcrumb, i.shortcut])).toEqual([
      ['File > New Window', '⌘N'],
      ['File > Export > PDF…', '⇧⌘E'],
      ['File > Export > PNG…', '']
    ])

    // Fuzzy search supports breadcrumb terms and acronyms (`fep` -> File > Export > PDF…)
    expect(searchMenuBarItems(snapshot.items, 'fep')[0]?.item.breadcrumb).toBe(
      'File > Export > PDF…'
    )
    expect(searchMenuBarItems(snapshot.items, 'export pdf')[0]?.item.title).toBe('PDF…')

    // AXPress verifies identity and invokes AXPress.perform()
    const pressOut = String(
      vm.runInNewContext(`${MAC_AX_MENUBAR_PRESS_SCRIPT}\n;run(argv);`, {
        ...createMenuBarSandbox({ topMenus: tree, pid: 55, startTimeSec: 1700 }),
        argv: ['55', '1700000', 'com.apple.Preview', JSON.stringify(['File', 'Export', 'PDF…'])]
      })
    )
    expect(() => parseAxActionResult(pressOut, 'darwin')).not.toThrow()
    expect(exportPdfPress).toHaveBeenCalledOnce()

    // TOCTOU app-switch guard refuses to press in wrong frontmost app
    const switchedOut = String(
      vm.runInNewContext(`${MAC_AX_MENUBAR_PRESS_SCRIPT}\n;run(argv);`, {
        ...createMenuBarSandbox({
          topMenus: tree,
          pid: 99,
          startTimeSec: 1800,
          bundleId: 'com.other'
        }),
        argv: ['55', '1700000', 'com.apple.Preview', JSON.stringify(['File', 'Export', 'PDF…'])]
      })
    )
    expect(() => parseAxActionResult(switchedOut, 'darwin')).toThrow(WindowAxIdentityChangedError)
    expect(exportPdfPress).toHaveBeenCalledOnce()
  })

  it('strictly enforces depth, node, and item budgets on deep Xcode/Photoshop-scale menu trees', () => {
    // Build a huge menu tree: 5 top menus x 80 items = 400+ nodes, plus a depth-7 chain
    const deepChain: MockMenuNode = {
      title: 'L1',
      children: [
        {
          title: 'L2',
          children: [
            {
              title: 'L3',
              children: [{ title: 'L4', children: [{ title: 'TooDeepLeaf' }] }]
            }
          ]
        }
      ]
    }
    const hugeMenu: MockMenuNode[] = [
      { title: 'Deep', children: [deepChain] },
      ...Array.from({ length: 6 }, (_, m) => ({
        title: `Menu${m}`,
        children: Array.from({ length: 80 }, (_, i) => ({ title: `Action ${m}-${i}` }))
      }))
    ]

    // Strict depth limit (maxDepth=2) stops before TooDeepLeaf
    const depthOut = String(
      vm.runInNewContext(`${MAC_AX_MENUBAR_LIST_SCRIPT}\n;run(argv);`, {
        ...createMenuBarSandbox({ topMenus: [hugeMenu[0]!] }),
        argv: ['2', '400', '250', '60', '600']
      })
    )
    const depthSnap = parseMacMenuBarSnapshot(depthOut)
    expect(depthSnap.truncated).toBe(true)
    expect(depthSnap.truncateReason).toBe('depth-limit')
    expect(depthSnap.items.some((i) => i.title === 'TooDeepLeaf')).toBe(false)

    // Strict node/item budget bounds total work on huge trees
    const budgetOut = String(
      vm.runInNewContext(`${MAC_AX_MENUBAR_LIST_SCRIPT}\n;run(argv);`, {
        ...createMenuBarSandbox({ topMenus: hugeMenu }),
        argv: ['4', '50', '25', '20', '600']
      })
    )
    const budgetSnap = parseMacMenuBarSnapshot(budgetOut)
    expect(budgetSnap.truncated).toBe(true)
    expect(budgetSnap.items.length).toBeLessThanOrEqual(25)
    expect(budgetSnap.visitedNodes).toBeLessThanOrEqual(50)
  })

  it('fails closed on Accessibility denial and caches within TTL on MenuBarAxService', async () => {
    const deniedOut = String(
      vm.runInNewContext(`${MAC_AX_MENUBAR_LIST_SCRIPT}\n;run(argv);`, {
        ...createMenuBarSandbox({ trusted: false }),
        argv: ['4', '400', '250', '60', '600']
      })
    )
    expect(() => parseMacMenuBarSnapshot(deniedOut)).toThrow(WindowAxPermissionError)

    const appleEventsDenied = Object.assign(new Error('Not authorized'), { errorNumber: -1743 })
    const aeDeniedOut = String(
      vm.runInNewContext(`${MAC_AX_MENUBAR_LIST_SCRIPT}\n;run(argv);`, {
        ...createMenuBarSandbox({ throwError: appleEventsDenied }),
        argv: ['4', '400', '250', '60', '600']
      })
    )
    expect(() => parseMacMenuBarSnapshot(aeDeniedOut)).toThrow(WindowAxPermissionError)

    // Non-macOS degrades cleanly
    const winService = new MenuBarAxService({ platform: 'win32' })
    await expect(winService.enumerateFrontmost()).rejects.toThrow(WindowAxUnsupportedError)

    // TTL cache avoids re-spawning osascript on rapid CoreBox typing
    let now = 1000
    const execRunner = vi.fn(async () => ({
      stdout: JSON.stringify({
        appName: 'Xcode',
        bundleId: 'com.apple.dt.Xcode',
        pid: 77,
        startTime: '1700000',
        items: [{ title: 'Build', path: ['Product', 'Build'], shortcut: '⌘B', enabled: true }],
        truncated: false,
        truncateReason: 'none',
        visitedNodes: 5,
        elapsedMs: 12
      }),
      stderr: ''
    }))
    const macService = new MenuBarAxService({
      platform: 'darwin',
      execRunner,
      cacheTtlMs: 2500,
      now: () => now
    })
    const first = await macService.searchFrontmost('build')
    expect(first.hits).toHaveLength(1)
    now += 500
    const second = await macService.searchFrontmost('prod')
    expect(second.hits).toHaveLength(1)
    expect(execRunner).toHaveBeenCalledTimes(1)

    now += 3000
    await macService.searchFrontmost('build')
    expect(execRunner).toHaveBeenCalledTimes(2)
  })
})
