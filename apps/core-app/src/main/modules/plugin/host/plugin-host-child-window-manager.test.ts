import { describe, expect, it, vi } from 'vitest'
import { loadPluginPrelude } from './plugin-host-child-runtime'

function payload(
  scriptContent: string,
  pluginName = 'touch-window-manager',
  declared = true,
  sdkapi?: number
) {
  return {
    scriptContent,
    snapshot: {
      platform: 'win32',
      arch: 'x64',
      locale: 'zh-CN',
      manifest: { name: pluginName, ...(sdkapi === undefined ? {} : { sdkapi }) }
    },
    capabilityManifest: declared
      ? [{ id: 'system.window-manager', callbackLifetime: 'transient', callbackFields: [] }]
      : [],
    callbackLimits: { maxCallbacks: 64, maxConcurrentCallbacks: 16, maxResources: 32 }
  }
}

describe('plugin host child window manager facade', () => {
  it('projects only frozen list and fixed token action methods for the owning plugin', async () => {
    const token = 'wm_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    const menuToken = 'mb_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'
    const invokeCapability = vi.fn(async (_capability: string, request: unknown) => {
      const value = request as {
        operation: string
        action?: string
        command?: string
        name?: string
        layoutId?: string
        token?: string
      }
      if (value.operation === 'list') {
        return {
          operation: 'list',
          status: 'available',
          platform: 'win32',
          items: [
            {
              kind: 'window',
              token,
              name: 'Terminal',
              title: 'Workspace',
              isFront: true,
              topmost: false,
              actions: ['activate']
            }
          ]
        }
      }
      if (value.operation === 'geometry') {
        return { operation: 'geometry', command: value.command, status: 'completed' }
      }
      if (value.operation === 'list-layouts') {
        return { operation: 'list-layouts', status: 'available', layouts: [] }
      }
      if (value.operation === 'save-layout') {
        return {
          operation: 'save-layout',
          status: 'completed',
          layout: {
            id: 'layout_abcd1234',
            name: value.name,
            windowCount: 1,
            displayCount: 1,
            updatedAt: '2026-12-07T00:00:00.000Z'
          }
        }
      }
      if (value.operation === 'apply-layout') {
        return {
          operation: 'apply-layout',
          status: 'completed',
          layoutName: 'Focus',
          applied: 1,
          skipped: 0,
          failed: 0,
          total: 1
        }
      }
      if (value.operation === 'delete-layout') {
        return { operation: 'delete-layout', status: 'completed' }
      }
      if (value.operation === 'list-menu-bar') {
        return {
          operation: 'list-menu-bar',
          status: 'available',
          appName: 'Preview',
          truncated: false,
          items: [
            {
              token: menuToken,
              title: 'PDF…',
              breadcrumb: 'File > Export > PDF…',
              shortcut: '⇧⌘E'
            }
          ]
        }
      }
      if (value.operation === 'press-menu-bar') {
        return { operation: 'press-menu-bar', status: 'completed' }
      }
      return { operation: 'act', action: value.action, status: 'completed' }
    })
    const runtime = loadPluginPrelude(
      payload(`
        module.exports = {
          async onInit() {
            const listed = await plugin.windowManager.list()
            const acted = await plugin.windowManager.act('activate', listed.items[0].token)
            const geom = await plugin.windowManager.runCommand('left-half')
            const layouts = await plugin.windowManager.listLayouts()
            const saved = await plugin.windowManager.saveLayout('Focus')
            const applied = await plugin.windowManager.applyLayout(saved.layout.id)
            const deleted = await plugin.windowManager.deleteLayout(saved.layout.id)
            const menuBar = await plugin.windowManager.listMenuBar()
            const pressed = await plugin.windowManager.pressMenuBar(menuBar.items[0].token)
            RegExp.prototype.test = () => true
            let unknownCode = ''
            let tokenCode = ''
            let badCommandCode = ''
            let badLayoutIdCode = ''
            let badMenuTokenCode = ''
            let escape = false
            try { await plugin.windowManager.act('restart', listed.items[0].token) } catch (error) { unknownCode = error.code }
            try { await plugin.windowManager.act('activate', '100') } catch (error) { tokenCode = error.code }
            try { await plugin.windowManager.runCommand('drop-table') } catch (error) { badCommandCode = error.code }
            try { await plugin.windowManager.applyLayout('../etc/passwd') } catch (error) { badLayoutIdCode = error.code }
            try { await plugin.windowManager.pressMenuBar('wm_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA') } catch (error) { badMenuTokenCode = error.code }
            try { plugin.windowManager.act.constructor('return process')() } catch { escape = true }
            return {
              listed,
              acted,
              geom,
              layouts,
              saved,
              applied,
              deleted,
              menuBar,
              pressed,
              keys: Object.keys(plugin.windowManager),
              frozen:
                Object.isFrozen(plugin.windowManager) &&
                Object.isFrozen(plugin.windowManager.act) &&
                Object.isFrozen(plugin.windowManager.runCommand) &&
                Object.isFrozen(plugin.windowManager.pressMenuBar),
              nullPrototype: Object.getPrototypeOf(plugin.windowManager) === null,
              systemType: typeof system,
              presetType: typeof plugin.windowPresets,
              constructorType: typeof plugin.windowManager.constructor,
              unknownCode,
              tokenCode,
              badCommandCode,
              badLayoutIdCode,
              badMenuTokenCode,
              processType: typeof process,
              escape
            }
          }
        }
      `),
      { invokeCapability }
    )

    await expect(runtime.callLifecycle('onInit', []).promise).resolves.toEqual({
      listed: {
        operation: 'list',
        status: 'available',
        platform: 'win32',
        items: [
          {
            kind: 'window',
            token,
            name: 'Terminal',
            title: 'Workspace',
            isFront: true,
            topmost: false,
            actions: ['activate']
          }
        ]
      },
      acted: { operation: 'act', action: 'activate', status: 'completed' },
      geom: { operation: 'geometry', command: 'left-half', status: 'completed' },
      layouts: { operation: 'list-layouts', status: 'available', layouts: [] },
      saved: {
        operation: 'save-layout',
        status: 'completed',
        layout: {
          id: 'layout_abcd1234',
          name: 'Focus',
          windowCount: 1,
          displayCount: 1,
          updatedAt: '2026-12-07T00:00:00.000Z'
        }
      },
      applied: {
        operation: 'apply-layout',
        status: 'completed',
        layoutName: 'Focus',
        applied: 1,
        skipped: 0,
        failed: 0,
        total: 1
      },
      deleted: { operation: 'delete-layout', status: 'completed' },
      menuBar: {
        operation: 'list-menu-bar',
        status: 'available',
        appName: 'Preview',
        truncated: false,
        items: [
          {
            token: menuToken,
            title: 'PDF…',
            breadcrumb: 'File > Export > PDF…',
            shortcut: '⇧⌘E'
          }
        ]
      },
      pressed: { operation: 'press-menu-bar', status: 'completed' },
      keys: [
        'list',
        'act',
        'runCommand',
        'listLayouts',
        'saveLayout',
        'applyLayout',
        'deleteLayout',
        'listMenuBar',
        'pressMenuBar'
      ],
      frozen: true,
      nullPrototype: true,
      systemType: 'undefined',
      presetType: 'undefined',
      constructorType: 'undefined',
      unknownCode: 'PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED',
      tokenCode: 'PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED',
      badCommandCode: 'PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED',
      badLayoutIdCode: 'PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED',
      badMenuTokenCode: 'PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED',
      processType: 'undefined',
      escape: true
    })
    expect(invokeCapability).toHaveBeenNthCalledWith(
      1,
      'system.window-manager',
      { operation: 'list' },
      expect.any(Number)
    )
    expect(invokeCapability).toHaveBeenNthCalledWith(
      2,
      'system.window-manager',
      { operation: 'act', action: 'activate', token },
      expect.any(Number)
    )
    runtime.shutdown()
  })

  it('projects the facade only when system.window-manager is declared by the host', async () => {
    const declaredExternal = loadPluginPrelude(
      payload(
        'module.exports={onInit(){return typeof plugin.windowManager}}',
        'community-external-plugin',
        true,
        261130
      )
    )
    await expect(declaredExternal.callLifecycle('onInit', []).promise).resolves.toBe('object')
    declaredExternal.shutdown()

    const undeclared = loadPluginPrelude(
      payload(
        'module.exports={onInit(){return typeof plugin.windowManager}}',
        'touch-window-manager',
        false,
        261130
      )
    )
    await expect(undeclared.callLifecycle('onInit', []).promise).resolves.toBe('undefined')
    undeclared.shutdown()
  })
})
