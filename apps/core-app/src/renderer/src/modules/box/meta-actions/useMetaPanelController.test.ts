// @vitest-environment jsdom
import type { TuffItem } from '@talex-touch/utils'
import type { MetaShowRequest } from '@talex-touch/utils/transport/events/types/meta-overlay'
import { AppEvents, FlowEvents } from '@talex-touch/utils/transport/events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref, shallowRef } from 'vue'
import { COREBOX_FLOW_TRANSFER_ACTION_ID } from '../../../../../shared/events/corebox-scenes'
import { buildMetaShowRequest } from './meta-action-model'
import { useMetaPanelController } from './useMetaPanelController'

const FILE_ITEM = {
  id: '/Users/me/notes.txt',
  kind: 'file',
  source: { type: 'file', id: 'file-provider', name: 'Files' },
  render: { mode: 'default', basic: { title: 'notes.txt' } },
  actions: [
    { id: 'open-file', type: 'open', label: 'Open', primary: true, payload: { path: '/x' } },
    { id: 'file-copy-path', type: 'copy', label: 'Copy Path', payload: { text: '/x' } }
  ],
  meta: { file: { path: '/Users/me/notes.txt' } }
} as TuffItem

function keyOf(event: { toEventName?: () => string } | string): string {
  return typeof event === 'string' ? event : event.toEventName?.() || String(event)
}

describe('useMetaPanelController', () => {
  const scopes: Array<ReturnType<typeof effectScope>> = []

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    for (const scope of scopes.splice(0)) scope.stop()
  })

  function setup(options: { isolateHostKeyboard?: boolean } = {}) {
    const send = vi.fn(async (_event: unknown, _payload?: unknown): Promise<unknown> => undefined)
    const visible = ref(false)
    const request = shallowRef<MetaShowRequest | null>(null)
    const onPageChange = vi.fn()
    const onClose = vi.fn()
    const onExecuteAction = vi.fn()
    const onExecuteFlowTransfer = vi.fn()

    const scope = effectScope()
    scopes.push(scope)
    const controller = scope.run(() =>
      useMetaPanelController({
        listId: 'test-meta-list',
        transport: { send } as never,
        t: (key: string, params?: Record<string, unknown>) =>
          params?.app ? `${key}:${String(params.app)}` : key,
        platform: 'darwin',
        isMac: true,
        visible,
        request,
        isolateHostKeyboard: options.isolateHostKeyboard,
        onPageChange,
        onClose,
        onExecuteAction,
        onExecuteFlowTransfer
      })
    )!

    return {
      send,
      visible,
      request,
      onPageChange,
      onClose,
      onExecuteAction,
      onExecuteFlowTransfer,
      controller
    }
  }

  it('navigates page stack between actions and flow, and pops back on Escape', async () => {
    const ctx = setup()
    ctx.send.mockImplementation(async (event: unknown) => {
      if (keyOf(event as { toEventName?: () => string }) === FlowEvents.getTargets.toEventName()) {
        return {
          success: true,
          data: [
            {
              fullId: 'notes.append',
              pluginId: 'notes',
              pluginName: 'Notes',
              name: 'Append to Note',
              isEnabled: true
            }
          ]
        }
      }
      return undefined
    })

    const req = buildMetaShowRequest(FILE_ITEM)
    ctx.request.value = req
    ctx.controller.openRequest(req)
    ctx.visible.value = true
    await nextTick()

    expect(ctx.controller.page.value).toBe('actions')
    expect(ctx.controller.canGoBack.value).toBe(false)

    const flowRow = ctx.controller.flatRows.value.find(
      (entry) => entry.row.id === COREBOX_FLOW_TRANSFER_ACTION_ID
    )
    expect(flowRow).toBeDefined()

    ctx.controller.handleEntryExecute(flowRow!)
    await nextTick()

    expect(ctx.controller.page.value).toBe('flow')
    expect(ctx.controller.canGoBack.value).toBe(true)
    expect(ctx.onPageChange).toHaveBeenCalledWith(
      expect.objectContaining({ page: 'flow', canGoBack: true })
    )

    // Escape returns to actions instead of closing
    const backEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    ctx.controller.handleKeyDown(backEsc)
    expect(ctx.controller.page.value).toBe('actions')
    expect(ctx.controller.canGoBack.value).toBe(false)
    expect(ctx.onClose).not.toHaveBeenCalled()

    // Second Escape from root page closes the panel
    const closeEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    ctx.controller.handleKeyDown(closeEsc)
    expect(ctx.onClose).toHaveBeenCalledTimes(1)
  })

  it('drops stale Open-With responses after hiding or switching requests', async () => {
    const ctx = setup()
    const deferred = Promise.withResolvers<unknown>()
    ctx.send.mockImplementation((event: unknown) => {
      if (
        keyOf(event as { toEventName?: () => string }) ===
        AppEvents.fileIndex.defaultApplication.toEventName()
      ) {
        return deferred.promise
      }
      return Promise.resolve(undefined)
    })

    const req = buildMetaShowRequest(FILE_ITEM)
    ctx.request.value = req
    ctx.controller.openRequest(req)
    ctx.visible.value = true

    // Hide before lookup settles
    ctx.visible.value = false
    ctx.controller.resetOnHide()

    deferred.resolve({
      success: true,
      candidates: [{ identifier: 'com.apple.TextEdit', displayName: 'TextEdit', icon: null }]
    })
    await Promise.resolve()
    await nextTick()

    expect(
      ctx.controller.flatRows.value.some((entry) => entry.row.id === 'open-with:com.apple.TextEdit')
    ).toBe(false)
  })

  it('isolates underlying host shortcuts when isolateHostKeyboard is enabled', () => {
    const ctx = setup({ isolateHostKeyboard: true })
    const req = buildMetaShowRequest(FILE_ITEM)
    ctx.request.value = req
    ctx.controller.openRequest(req)
    ctx.visible.value = true

    const stopPropagation = vi.fn()
    const event = new KeyboardEvent('keydown', { key: 'x', metaKey: true, cancelable: true })
    Object.defineProperty(event, 'stopPropagation', { value: stopPropagation })

    ctx.controller.handleKeyDown(event)

    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(ctx.onExecuteAction).not.toHaveBeenCalled()
  })

  it('supports custom mode sections and custom entry execution', () => {
    const send = vi.fn(async () => undefined)
    const visible = ref(true)
    const request = shallowRef<MetaShowRequest | null>(null)
    const onPageChange = vi.fn()
    const onCustomExecute = vi.fn(() => true)

    const scope = effectScope()
    scopes.push(scope)
    const controller = scope.run(() =>
      useMetaPanelController({
        listId: 'widget-meta-list',
        transport: { send } as never,
        t: (key: string) => key,
        platform: 'darwin',
        isMac: true,
        visible,
        request,
        customMode: {
          active: computed(() => true),
          buildSections: () => [
            {
              key: 'widget-layout',
              title: 'Layout',
              titleId: 'widget-meta-list-section-0',
              rows: [
                {
                  row: {
                    id: 'layout:widen',
                    origin: 'builtin',
                    slot: 'open',
                    section: 'widget-layout',
                    label: { text: 'Widen' },
                    icon: { glyph: 'settings' },
                    chord: null,
                    role: null,
                    runsFromList: false,
                    disabled: false,
                    danger: false
                  },
                  label: 'Widen',
                  shortcuts: ['⌘+'],
                  index: 0,
                  domId: 'widget-meta-list-option-0'
                }
              ]
            }
          ],
          panelHeight: computed(() => 240),
          title: computed(() => 'Clock Widget'),
          icon: computed(() => ({ type: 'class' as const, value: 'i-ri-global-line' })),
          anchor: computed(() => 'footer' as const),
          onExecuteEntry: onCustomExecute
        },
        onPageChange,
        onClose: vi.fn(),
        onExecuteAction: vi.fn(),
        onExecuteFlowTransfer: vi.fn()
      })
    )!

    controller.openCustomMode()
    expect(controller.headerTitle.value).toBe('Clock Widget')
    expect(onPageChange).toHaveBeenCalledWith({
      page: 'actions',
      canGoBack: false,
      desiredPanelHeight: 240
    })

    controller.handleEntryExecute(controller.flatRows.value[0]!)
    expect(onCustomExecute).toHaveBeenCalledTimes(1)
  })
})
