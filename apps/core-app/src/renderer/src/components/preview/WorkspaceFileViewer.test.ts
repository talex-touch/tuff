// @vitest-environment jsdom

import type { SelectionPayload } from '@talex-touch/tuffex/selection-actions'
import { TdsCaptureEvents } from '@talex-touch/utils/transport/sdk/domains/tds-capture'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { clearCaptureCache } from '~/modules/tds-lint/live-capture-client'

enableAutoUnmount(afterEach)

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  on: vi.fn(),
  reviewListeners: [] as Array<
    (payload: { conversationId: string; reviewId: string; updatedAt: number }) => void
  >,
  selection: null as null | { value: SelectionPayload | null },
  clearSelection: vi.fn(),
  registerSelectionHighlight: vi.fn(),
  disposeSelectionHighlight: vi.fn()
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn()
  }
}))

vi.mock('@talex-touch/utils/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/utils/env')>()
  return {
    ...actual,
    isElectronRenderer: () => true
  }
})

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: mocks.send,
    on: (
      event: unknown,
      handler: (payload: { conversationId: string; reviewId: string; updatedAt: number }) => void
    ) => {
      mocks.on(event, handler)
      mocks.reviewListeners.push(handler)
      return () => {
        const idx = mocks.reviewListeners.indexOf(handler)
        if (idx >= 0) mocks.reviewListeners.splice(idx, 1)
      }
    }
  })
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  useAppSdk: () => ({ showInFolder: vi.fn(async () => {}) })
}))

vi.mock('@talex-touch/tuffex-fx/border-beam', () => ({
  TxBorderBeam: {
    props: ['active', 'size', 'theme', 'colorVariant', 'borderRadius', 'strength'],
    template:
      '<div :data-beam-active="active ? \'true\' : \'false\'" :data-beam-size="size"><slot /></div>'
  }
}))

vi.mock('@talex-touch/tuffex-fx/touch-surface', () => ({
  TxTouchSurface: {
    props: ['surface', 'engine'],
    template: '<div :data-touch-surface="surface" :data-glass-engine="engine"><slot /></div>'
  }
}))

vi.mock('@talex-touch/tuffex-editors/markdown-editor', () => ({
  TxMarkdownEditor: {
    props: ['modelValue', 'mode', 'theme', 'readonly', 'toolbar', 'statusBar', 'bubble', 'slash'],
    emits: ['update:modelValue', 'blur'],
    template: `
      <div
        class="tx-md-stub"
        :data-mode="mode"
        :data-readonly="readonly ? 'true' : 'false'"
      >
        <textarea
          data-testid="md-editor-input"
          :value="modelValue"
          :readonly="readonly"
          @input="$emit('update:modelValue', $event.target.value)"
          @blur="$emit('blur')"
        />
        <div class="tx-md-content markdown-body">
          <p
            v-for="(blk, idx) in String(modelValue || '').split(/\\n{2,}/).filter(Boolean)"
            :key="idx"
          >{{ blk }}</p>
        </div>
      </div>
    `
  }
}))

vi.mock('@talex-touch/tuffex/skeleton', () => ({
  TxSkeleton: { template: '<div data-testid="skeleton" />' }
}))

vi.mock('@talex-touch/tuffex/button', () => ({
  TxButton: {
    emits: ['click'],
    template: '<button type="button" @click="$emit(\'click\')"><slot /></button>'
  }
}))

vi.mock('@talex-touch/tuffex/dropdown-menu', () => ({
  TxDropdownMenu: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<div><div @click="$emit(\'update:modelValue\', !modelValue)"><slot name="trigger" /></div><div v-if="modelValue"><slot /></div></div>'
  },
  TxDropdownItem: {
    props: ['disabled', 'checked', 'checkType'],
    emits: ['select'],
    template:
      '<button type="button" :disabled="disabled" :aria-checked="checked !== undefined ? String(checked) : undefined" @click="!disabled && $emit(\'select\')"><slot /><slot name="right" /></button>'
  }
}))

vi.mock('@talex-touch/tuffex/popover', () => ({
  TxPopover: {
    props: ['modelValue'],
    emits: ['update:modelValue'],
    template:
      '<div><div @click="$emit(\'update:modelValue\', !modelValue)"><slot name="reference" /></div><div v-if="modelValue"><slot /></div></div>'
  }
}))

vi.mock('@talex-touch/tuffex/spinner', () => ({
  TxSpinner: {
    props: ['size', 'strokeWidth', 'label'],
    template: '<span role="status" :aria-label="label" />'
  }
}))

vi.mock('@talex-touch/tuffex/selection-actions', () => ({
  registerSelectionHighlight: (range: Range | null | undefined) => {
    mocks.registerSelectionHighlight(range)
    return () => {
      mocks.disposeSelectionHighlight(range)
    }
  },
  useSelectionAnchor: () => {
    const sel = ref<SelectionPayload | null>(null)
    mocks.selection = sel
    return {
      selection: sel,
      clear: () => {
        mocks.clearSelection()
        sel.value = null
      }
    }
  },
  TxSelectionActions: {
    props: ['selection', 'actions', 'prompt', 'state', 'activeActionId'],
    emits: ['action', 'submit', 'update:prompt', 'keep', 'discard', 'retry'],
    template: `
      <div data-testid="md-selection-actions" :data-state="state || 'idle'">
        <button
          v-for="item in actions"
          :key="item.id"
          type="button"
          :data-testid="'sel-action-' + item.id"
          @click="$emit('action', { id: item.id, action: item, selection })"
        >{{ item.label }}</button>
        <button
          type="button"
          data-testid="sel-submit-custom"
          @click="$emit('submit', { prompt: '请补充风险点', selection })"
        >submit</button>
        <button type="button" data-testid="sel-keep" @click="$emit('keep')">keep</button>
        <button type="button" data-testid="sel-discard" @click="$emit('discard')">discard</button>
        <button type="button" data-testid="sel-retry" @click="$emit('retry')">retry</button>
      </div>
    `
  }
}))

import { deflateRawSync } from 'node:zlib'
import { AgentWorkspaceEvents } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { toast } from 'vue-sonner'
import { resetSessionReviewCommentsForTests } from './workspace-file-tree'
import WorkspaceFileViewer from './WorkspaceFileViewer.vue'

describe('WorkspaceFileViewer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearCaptureCache()
    mocks.reviewListeners.length = 0
    window.sessionStorage.clear()
    resetSessionReviewCommentsForTests()
    mocks.send.mockResolvedValue({
      path: '/repo/docs/plan-prd/TODO-AI.md',
      name: 'TODO-AI.md',
      ext: 'md',
      kind: 'text',
      mimeType: 'text/markdown',
      size: 37683,
      truncated: false,
      mtimeMs: Date.now(),
      text: '# Tuff AI Stable TODO\n\n## 当前口径\n\nStable 只覆盖 CoreBox text.chat。'
    })
  })

  it('hides the redundant top header for Markdown and hosts breadcrumbs, actions, and preview/source menu in the bottom statusbar', async () => {
    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/docs/plan-prd/TODO-AI.md',
        displayPath: 'docs/plan-prd/TODO-AI.md',
        workspaceRoot: '/repo',
        aiActionsEnabled: true,
        preferTreeForBreadcrumbs: true
      }
    })
    await flushPromises()

    // No redundant top header bar for Markdown documents.
    expect(wrapper.find('[data-testid="file-viewer-header"]').exists()).toBe(false)

    // Bottom statusbar displays interactive breadcrumbs, file size, and bottom-right actions (outline, refresh, more).
    const statusBar = wrapper.get('[data-testid="file-viewer-statusbar"]')
    expect(statusBar.get('[data-testid="file-viewer-status-size"]').text()).toBe('36.8 KB')
    expect(statusBar.find('[data-testid="file-viewer-outline-btn"]').exists()).toBe(true)
    expect(statusBar.find('[data-testid="file-viewer-refresh"]').exists()).toBe(true)
    expect(statusBar.find('[data-testid="file-viewer-more"]').exists()).toBe(true)
    const crumbs = statusBar.findAll('.WorkspaceFileViewer-CrumbBtn')
    expect(crumbs.map((c) => c.text())).toEqual(['repo', 'docs', 'plan-prd', 'TODO-AI.md'])

    // Preview / Source view switch lives inside the bottom-right three-dots menu.
    await statusBar.get('[data-testid="file-viewer-more"]').trigger('click')
    await flushPromises()
    expect(
      statusBar.get('[data-testid="file-viewer-mode-preview"]').attributes('aria-checked')
    ).toBe('true')
    await statusBar.get('[data-testid="file-viewer-mode-source"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-markdown"]').exists()).toBe(false)

    // Clicking an ancestor breadcrumb reveals the folder in the file tree.
    await crumbs[2]!.trigger('click')
    expect(wrapper.emitted('reveal-dir')).toEqual([['/repo/docs/plan-prd']])
  })

  it('supports Markdown text selection quick AI actions and batched review comments', async () => {
    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/docs/plan-prd/TODO-AI.md',
        displayPath: 'docs/plan-prd/TODO-AI.md',
        workspaceRoot: '/repo',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    // Simulate user selecting text in rendered Markdown.
    mocks.selection!.value = {
      text: 'Stable 只覆盖 CoreBox text.chat。',
      rects: [{ left: 10, right: 120, top: 20, bottom: 40, width: 110, height: 20 } as DOMRect]
    }
    await flushPromises()

    expect(wrapper.find('[data-testid="md-selection-actions"]').exists()).toBe(true)

    // 1. Custom free-text prompt emits immediate send action.
    await wrapper.get('[data-testid="sel-submit-custom"]').trigger('click')
    const firstEmit = wrapper.emitted('ai-action')?.[0]?.[0] as { mode: string; prompt: string }
    expect(firstEmit.mode).toBe('send')
    expect(firstEmit.prompt).toContain('docs/plan-prd/TODO-AI.md')
    expect(firstEmit.prompt).toContain('> Stable 只覆盖 CoreBox text.chat。')
    expect(firstEmit.prompt).toContain('请补充风险点')

    // 2. Adding a review comment stores it in the comments dock and sends all comments to AI.
    mocks.selection!.value = {
      text: 'Stable 只覆盖 CoreBox text.chat。',
      rects: [{ left: 10, right: 120, top: 20, bottom: 40, width: 110, height: 20 } as DOMRect]
    }
    await flushPromises()

    await wrapper.get('[data-testid="sel-action-comment"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-comment-composer"]').exists()).toBe(true)

    await wrapper
      .get('[data-testid="file-viewer-comment-input"]')
      .setValue('这里口径需要补充 OCR 边界')
    await wrapper.get('[data-testid="file-viewer-comment-save"]').trigger('click')
    await flushPromises()

    // Review comments remain strictly in memory and never touch sessionStorage.
    expect(window.sessionStorage.length).toBe(0)
    expect(wrapper.find('[data-testid="file-viewer-comments-dock"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="file-viewer-comment-item"]')).toHaveLength(1)

    await wrapper.get('[data-testid="file-viewer-comments-send-all"]').trigger('click')
    await flushPromises()

    const batchEmit = wrapper.emitted('ai-action')?.[1]?.[0] as { mode: string; prompt: string }
    expect(batchEmit.mode).toBe('send')
    expect(batchEmit.prompt).toContain('这里口径需要补充 OCR 边界')
    expect(wrapper.find('[data-testid="file-viewer-comments-dock"]').exists()).toBe(false)
  })

  it('preserves unsent draft and queued review comments when host rejects the ai-action', async () => {
    let shouldAccept = false
    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/docs/plan-prd/TODO-AI.md',
        displayPath: 'docs/plan-prd/TODO-AI.md',
        workspaceRoot: '/repo',
        aiActionsEnabled: true,
        onAiAction: (payload: { settle?: (result: boolean | Promise<boolean>) => void }) => {
          payload.settle?.(Promise.resolve(shouldAccept))
        }
      }
    })
    await flushPromises()

    // 1. Draft "send now" stays open and preserves text when host rejects.
    mocks.selection!.value = {
      text: 'Stable 只覆盖 CoreBox text.chat。',
      rects: [{ left: 10, right: 120, top: 20, bottom: 40, width: 110, height: 20 } as DOMRect]
    }
    await flushPromises()
    await wrapper.get('[data-testid="sel-action-comment"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-comment-input"]').setValue('请先补单测')
    await wrapper.get('[data-testid="file-viewer-comment-send-now"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="file-viewer-comment-composer"]').exists()).toBe(true)
    expect(
      (wrapper.get('[data-testid="file-viewer-comment-input"]').element as HTMLTextAreaElement)
        .value
    ).toBe('请先补单测')

    // 2. Save to queue, then reject batch send -> queued comment stays intact.
    await wrapper.get('[data-testid="file-viewer-comment-save"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="file-viewer-comment-item"]')).toHaveLength(1)

    await wrapper.get('[data-testid="file-viewer-comments-send-all"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="file-viewer-comment-item"]')).toHaveLength(1)

    // 3. Once host accepts, queued comments clear cleanly.
    shouldAccept = true
    await wrapper.get('[data-testid="file-viewer-comments-send-all"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-comments-dock"]').exists()).toBe(false)
    expect(window.sessionStorage.length).toBe(0)
  })

  it('keeps Responsive HTML preview full-bleed by default and supports device frame switcher, rotation, and shell toggle', async () => {
    mocks.send.mockResolvedValue({
      path: '/repo/demo/landing.html',
      name: 'landing.html',
      ext: 'html',
      kind: 'text',
      mimeType: 'text/html',
      size: 128,
      truncated: false,
      mtimeMs: Date.now(),
      text: '<!doctype html><html><body><h1>Hello Device</h1></body></html>'
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/demo/landing.html',
        displayPath: 'demo/landing.html',
        workspaceRoot: '/repo'
      }
    })
    await flushPromises()

    // Responsive is the default: full-bleed iframe directly without TdsDeviceFrame, strict CSP intact
    expect(wrapper.find('[data-testid="file-viewer-viewport-controls"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="file-viewer-device-frame"]').exists()).toBe(false)
    const defaultIframe = wrapper.get('iframe.WorkspaceFileViewer-Frame')
    expect(defaultIframe.attributes('sandbox')).toBe('allow-scripts allow-forms allow-modals')
    expect(defaultIframe.attributes('srcdoc')).toContain('Content-Security-Policy')
    expect(defaultIframe.attributes('srcdoc')).toContain("default-src 'none'")
    expect(defaultIframe.attributes('srcdoc')).toContain('script-src blob:')
    expect(defaultIframe.attributes('srcdoc')).not.toMatch(/script-src[^;"]*'unsafe-inline'/)

    // Open viewport picker, search with Chinese keyword, pick iPhone 17 Pro
    await wrapper.get('[data-testid="file-viewer-viewport-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-viewport-search"]').setValue('手机')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-viewport-option-iphone-17-pro"]').exists()).toBe(
      true
    )
    expect(wrapper.find('[data-testid="file-viewer-viewport-option-desktop-hd"]').exists()).toBe(
      false
    )

    await wrapper.get('[data-testid="file-viewer-viewport-option-iphone-17-pro"]').trigger('click')
    await flushPromises()

    // Sandboxed iframe is now wrapped inside TdsDeviceFrame with strict CSP preserved
    const frame = wrapper.get('[data-testid="file-viewer-device-frame"]')
    expect(frame.attributes('data-preset-id')).toBe('iphone-17-pro')
    expect(frame.attributes('data-orientation')).toBe('portrait')
    expect(frame.attributes('data-show-shell')).toBe('true')
    const framedIframe = frame.get('iframe.WorkspaceFileViewer-Frame')
    expect(framedIframe.attributes('sandbox')).toBe('allow-scripts allow-forms allow-modals')
    expect(framedIframe.attributes('srcdoc')).toContain("default-src 'none'")

    // Flip portrait -> landscape
    await wrapper.get('[data-testid="file-viewer-viewport-rotate"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.get('[data-testid="file-viewer-device-frame"]').attributes('data-orientation')
    ).toBe('landscape')

    // Toggle device shell off and back on
    await wrapper.get('[data-testid="file-viewer-viewport-shell"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.get('[data-testid="file-viewer-device-frame"]').attributes('data-show-shell')
    ).toBe('false')

    // Switching back to Responsive removes TdsDeviceFrame and restores full-bleed iframe
    await wrapper.get('[data-testid="file-viewer-viewport-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-viewport-option-responsive"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-device-frame"]').exists()).toBe(false)
    expect(wrapper.find('iframe.WorkspaceFileViewer-Frame').exists()).toBe(true)

    // Switching to source mode via the bottom-right more menu hides device viewport controls & top bar
    await wrapper.get('[data-testid="file-viewer-more"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-mode-source"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-viewport-controls"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-viewer-header"]').exists()).toBe(false)
  })

  it('enables device viewport switcher for SVG preview while preserving empty iframe sandbox', async () => {
    mocks.send.mockResolvedValue({
      path: '/repo/demo/icon.svg',
      name: 'icon.svg',
      ext: 'svg',
      kind: 'text',
      mimeType: 'image/svg+xml',
      size: 64,
      truncated: false,
      mtimeMs: Date.now(),
      text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>'
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/demo/icon.svg',
        displayPath: 'demo/icon.svg',
        workspaceRoot: '/repo'
      }
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="file-viewer-viewport-controls"]').exists()).toBe(true)
    await wrapper.get('[data-testid="file-viewer-viewport-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-viewport-option-apple-watch-46"]').trigger('click')
    await flushPromises()

    const frame = wrapper.get('[data-testid="file-viewer-device-frame"]')
    expect(frame.attributes('data-preset-id')).toBe('apple-watch-46')
    // Watch is non-orientable so rotate button is hidden
    expect(wrapper.find('[data-testid="file-viewer-viewport-rotate"]').exists()).toBe(false)
    // SVG sandbox remains strictly empty
    expect(frame.get('iframe.WorkspaceFileViewer-Frame').attributes('sandbox')).toBe('')
  })

  it('runs live TDS static lint in HTML preview, toggles anti-slop rules, and sends structured fix prompts to AI', async () => {
    mocks.send.mockResolvedValue({
      path: '/repo/demo/sloppy.html',
      name: 'sloppy.html',
      ext: 'html',
      kind: 'text',
      mimeType: 'text/html',
      size: 320,
      truncated: false,
      mtimeMs: Date.now(),
      text: [
        '<!doctype html>',
        '<html><head><style>',
        '  body { min-height: 100vh; color: var(--shell-primry); }',
        '  h1 { background-clip: text; }',
        '</style></head>',
        '<body><img src="https://cdn.example.com/hero.png" /><h1>Hello</h1></body></html>'
      ].join('\n')
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/demo/sloppy.html',
        displayPath: 'demo/sloppy.html',
        workspaceRoot: '/repo',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    // Lint trigger pill reports live count (remote-asset-url + undefined-tds-token + viewport-unit-canvas + thick-border-or-glow = 4)
    expect(wrapper.get('[data-testid="tds-lint-count"]').text()).toBe('4')
    expect(wrapper.get('[data-testid="tds-lint-trigger"]').classes()).toContain('is-error')

    // Open popover and verify issues + rule ids
    await wrapper.get('[data-testid="tds-lint-trigger"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="tds-lint-popover"]').exists()).toBe(true)
    const ruleIdsBefore = wrapper
      .findAll('[data-testid="tds-lint-issue"]')
      .map((node) => node.attributes('data-rule-id'))
    expect(ruleIdsBefore).toEqual([
      'remote-asset-url',
      'undefined-tds-token',
      'viewport-unit-canvas',
      'thick-border-or-glow'
    ])

    // Toggling anti-slop off drops thick-border-or-glow immediately
    await wrapper.get('[data-testid="tds-lint-antislop-toggle"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="tds-lint-count"]').text()).toBe('3')
    const ruleIdsAfter = wrapper
      .findAll('[data-testid="tds-lint-issue"]')
      .map((node) => node.attributes('data-rule-id'))
    expect(ruleIdsAfter).toEqual([
      'remote-asset-url',
      'undefined-tds-token',
      'viewport-unit-canvas'
    ])

    // Clicking "Send to AI to fix" reuses dispatchAiAction('send', ...) with formatted fix prompt
    await wrapper.get('[data-testid="tds-lint-send-ai"]').trigger('click')
    await flushPromises()
    const aiAction = wrapper.emitted('ai-action')?.[0]?.[0] as {
      mode: string
      displayPath: string
      prompt: string
    }
    expect(aiAction.mode).toBe('send')
    expect(aiAction.displayPath).toBe('demo/sloppy.html')
    expect(aiAction.prompt).toContain('remote-asset-url')
    expect(aiAction.prompt).toContain('undefined-tds-token')
    expect(aiAction.prompt).toContain('viewport-unit-canvas')

    // Strict CSP sandbox remains untouched
    const iframe = wrapper.get('iframe.WorkspaceFileViewer-Frame')
    expect(iframe.attributes('sandbox')).toBe('allow-scripts allow-forms allow-modals')
    expect(iframe.attributes('srcdoc')).toContain("default-src 'none'")
  })

  it('auto-applies Markdown improve revisions back to the file with GPT Canvas states, inline diff, and one-click undo', async () => {
    const initialText = '# 无名\n\n醒来时，名字丢了。\n\n系统沉默了三秒。\n\n继续向无。\n'
    let diskText = initialText
    let diskMtime = 1000

    mocks.send.mockImplementation(async (event: unknown, payload: Record<string, unknown>) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/无名.md',
          name: '无名.md',
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: diskText.length,
          truncated: false,
          mtimeMs: diskMtime,
          text: diskText
        }
      }
      if (event === AgentWorkspaceEvents.writeFile) {
        diskText = String(payload.content ?? '')
        diskMtime += 500
        return {
          path: '/tmp/space/无名.md',
          size: diskText.length,
          mtimeMs: diskMtime
        }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/无名.md',
        displayPath: '无名.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-canvas-1',
        messages: [{ id: 'u1', role: 'user', content: '写个故事', status: 'complete' }],
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    // Select passage and click "优化" (improve).
    mocks.selection!.value = {
      text: '系统沉默了三秒。\n\n继续向无。',
      rects: [{ left: 10, right: 200, top: 60, bottom: 100, width: 190, height: 40 } as DOMRect]
    }
    await flushPromises()

    await wrapper.get('[data-testid="sel-action-improve"]').trigger('click')
    await flushPromises()

    // Clicking "优化" opens the bottom floating liquid-glass Suggestion Composer first.
    expect(wrapper.find('[data-testid="file-viewer-canvas-compose"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="md-selection-actions"]').exists()).toBe(false)
    await wrapper
      .get('[data-testid="file-viewer-canvas-compose-input"]')
      .setValue('节奏再克制一点，结尾更有留白感')
    await wrapper.get('[data-testid="file-viewer-canvas-compose-send"]').trigger('click')
    await flushPromises()

    // Triggers kinetic launch flight pill, locks editing with active TxBorderBeam + dot/ASCII ripple.
    expect(document.body.querySelector('[data-testid="file-viewer-launch-flight"]')).not.toBeNull()
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('thinking')
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-locked')
    ).toBe('true')
    const beam = wrapper.get('[data-testid="file-viewer-canvas-beam"]')
    expect(beam.attributes('data-beam-active')).toBe('true')
    expect(beam.attributes('data-beam-size')).toBe('pulse-inner')
    expect(wrapper.get('[data-testid="file-viewer-canvas-ripple"]').attributes('data-active')).toBe(
      'true'
    )
    expect(wrapper.find('[data-testid="file-viewer-canvas-bar"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-viewer-canvas-dock"]').exists()).toBe(true)
    expect(
      wrapper.get('[data-testid="file-viewer-canvas-glass"]').attributes('data-touch-surface')
    ).toBe('glass')
    expect(
      wrapper.get('[data-testid="file-viewer-canvas-glass"]').attributes('data-glass-engine')
    ).toBe('lens')
    // Selection pill is hidden, editor is readonly, and reload / view-mode actions are locked while AI is editing.
    expect(wrapper.find('[data-testid="md-selection-actions"]').exists()).toBe(false)
    expect(wrapper.get('.tx-md-stub').attributes('data-readonly')).toBe('true')
    expect(
      (wrapper.get('[data-testid="file-viewer-refresh"]').element as HTMLButtonElement).disabled
    ).toBe(true)
    await wrapper.get('[data-testid="file-viewer-more"]').trigger('click')
    await flushPromises()
    expect(
      (wrapper.get('[data-testid="file-viewer-mode-source"]').element as HTMLButtonElement).disabled
    ).toBe(true)
    const emitted = wrapper.emitted('ai-action')?.[0]?.[0] as {
      actionKind?: string
      autoApply?: boolean
      prompt?: string
    }
    expect(emitted.actionKind).toBe('improve')
    expect(emitted.autoApply).toBe(true)
    expect(emitted.prompt).toContain('节奏再克制一点，结尾更有留白感')

    // AI starts streaming a markdown revision block -> stays locked with BorderBeam active.
    await wrapper.setProps({
      aiStreaming: true,
      messages: [
        { id: 'u1', role: 'user', content: '写个故事', status: 'complete' },
        { id: 'u2', role: 'user', content: emitted.prompt ?? '优化', status: 'complete' },
        {
          id: 'a2',
          role: 'assistant',
          content: '### 润色后完整文本\n\n```markdown\n> 系统沉默三秒。',
          status: 'streaming'
        }
      ]
    })
    await flushPromises()
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('streaming')
    expect(beam.attributes('data-beam-active')).toBe('true')

    // AI finishes reply with blockquote-prefixed fenced markdown -> auto-extracts, strips `>`, writes disk,
    // releases BorderBeam lock, and displays bottom floating glass Accept/Undo/Diff capsule!
    await wrapper.setProps({
      aiStreaming: false,
      messages: [
        { id: 'u1', role: 'user', content: '写个故事', status: 'complete' },
        { id: 'u2', role: 'user', content: emitted.prompt ?? '优化', status: 'complete' },
        {
          id: 'a2',
          role: 'assistant',
          content: [
            '### 润色后完整文本',
            '```markdown',
            '> 系统沉默三秒。',
            '>',
            '> 继续，向无。',
            '```',
            '### 修改效果总结',
            '- 更克制。'
          ].join('\n'),
          status: 'complete'
        }
      ]
    })
    await flushPromises()

    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('applied')
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-locked')
    ).toBe('false')
    expect(beam.attributes('data-beam-active')).toBe('false')
    expect(wrapper.get('[data-testid="file-viewer-canvas-ripple"]').attributes('data-active')).toBe(
      'false'
    )
    expect(wrapper.find('[data-testid="file-viewer-canvas-dock"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="file-viewer-canvas-keep"]').text()).toContain(
      'home.sidePanel.canvasAccept'
    )
    expect(wrapper.find('[data-testid="file-viewer-canvas-sweep"]').exists()).toBe(true)
    expect(diskText).toBe('# 无名\n\n醒来时，名字丢了。\n\n系统沉默三秒。\n\n继续，向无。\n')
    expect(wrapper.get('.tx-md-content').text()).toContain('继续，向无。')
    expect(wrapper.get('.tx-md-stub').attributes('data-readonly')).toBe('false')

    // Toggle inline diff view from the bottom glass capsule.
    await wrapper.get('[data-testid="file-viewer-canvas-diff-toggle"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-canvas-diff"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="file-viewer-canvas-diff"]').text()).toContain('继续，向无。')

    // One-click undo restores exact previous content back to disk.
    await wrapper.get('[data-testid="file-viewer-canvas-undo"]').trigger('click')
    await flushPromises()
    expect(diskText).toBe(initialText)
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('idle')
    expect(wrapper.find('[data-testid="file-viewer-canvas-dock"]').exists()).toBe(false)
    expect(wrapper.get('.tx-md-content').text()).toContain('继续向无。')
  })

  it('allows direct click-to-edit Markdown editing with debounced auto-save and Cmd+S persistence', async () => {
    vi.useFakeTimers()
    try {
      let diskText = '# 无名\n\n第一段正文。\n'
      let diskMtime = 4000

      mocks.send.mockImplementation(async (event: unknown, payload: Record<string, unknown>) => {
        if (event === AgentWorkspaceEvents.readFile) {
          return {
            path: '/tmp/space/无名.md',
            name: '无名.md',
            ext: 'md',
            kind: 'text',
            mimeType: 'text/markdown',
            size: diskText.length,
            truncated: false,
            mtimeMs: diskMtime,
            text: diskText
          }
        }
        if (event === AgentWorkspaceEvents.writeFile) {
          diskText = String(payload.content ?? '')
          diskMtime += 500
          return {
            path: '/tmp/space/无名.md',
            size: diskText.length,
            mtimeMs: diskMtime
          }
        }
        return null
      })

      const wrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/tmp/space/无名.md',
          displayPath: '无名.md',
          workspaceRoot: '/tmp/space',
          conversationId: 'conv-edit-1',
          aiActionsEnabled: true
        }
      })
      await flushPromises()

      // Renders editable WYSIWYG Markdown editor by default.
      expect(wrapper.get('.tx-md-stub').attributes('data-mode')).toBe('wysiwyg')
      expect(wrapper.get('.tx-md-stub').attributes('data-readonly')).toBe('false')

      // Typing updates live content and marks unsaved before debounce elapses.
      const input = wrapper.get('[data-testid="md-editor-input"]')
      await input.setValue('# 无名\n\n第一段正文，加上手写修改。\n')
      await flushPromises()
      expect(wrapper.get('[data-testid="file-viewer-save-status"]').text()).toContain(
        'home.sidePanel.editorUnsaved'
      )

      // After 550ms debounce, auto-saves cleanly via AgentWorkspaceEvents.writeFile.
      await vi.advanceTimersByTimeAsync(600)
      await flushPromises()
      expect(diskText).toBe('# 无名\n\n第一段正文，加上手写修改。\n')
      expect(wrapper.get('[data-testid="file-viewer-save-status"]').text()).toContain(
        'home.sidePanel.editorSaved'
      )

      // Cmd+S saves immediately without waiting for debounce.
      await input.setValue('# 无名\n\n快捷键立刻落盘。\n')
      await flushPromises()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }))
      await flushPromises()
      expect(diskText).toBe('# 无名\n\n快捷键立刻落盘。\n')
    } finally {
      vi.useRealTimers()
    }
  })

  it('locks editing with BorderBeam during ambient chat edits targeting the open file and adopts disk changes', async () => {
    let diskText = '# 无名\n\n原文内容。\n'
    let diskMtime = 2000

    mocks.send.mockImplementation(async (event: unknown) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/无名.md',
          name: '无名.md',
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: diskText.length,
          truncated: false,
          mtimeMs: diskMtime,
          text: diskText
        }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/无名.md',
        displayPath: '无名.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-sync-1',
        messages: [],
        aiStreaming: false,
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    // User asks AI directly in left chat to polish 无名.md -> right pane locks + BorderBeam glows!
    await wrapper.setProps({
      aiStreaming: true,
      messages: [
        { id: 'u1', role: 'user', content: '帮我润色一下 无名.md', status: 'complete' },
        { id: 'a1', role: 'assistant', content: '', status: 'streaming' }
      ]
    })
    await flushPromises()

    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-locked')
    ).toBe('true')
    expect(
      wrapper.get('[data-testid="file-viewer-canvas-beam"]').attributes('data-beam-active')
    ).toBe('true')
    expect(wrapper.get('[data-testid="file-viewer-canvas-ripple"]').attributes('data-active')).toBe(
      'true'
    )
    expect(wrapper.find('[data-testid="file-viewer-canvas-dock"]').exists()).toBe(true)

    // Simulate agent calling file.write which updates disk and broadcasts ConversationReviewEvents.changed.
    diskText = '# 无名\n\n由 Agent 直接写入的润色文本。\n'
    diskMtime = 3000
    for (const listener of mocks.reviewListeners) {
      listener({ conversationId: 'conv-sync-1', reviewId: 'rev-1', updatedAt: Date.now() })
    }
    await flushPromises()

    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('applied')
    // Lock releases once the file update lands and no further write is running.
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-locked')
    ).toBe('false')
    expect(
      wrapper.get('[data-testid="file-viewer-canvas-beam"]').attributes('data-beam-active')
    ).toBe('false')
    expect(wrapper.get('.tx-md-stub').text()).toContain('由 Agent 直接写入的润色文本。')
    // Clicking "同意" (Accept) commits cleanly and dismisses the floating glass capsule.
    await wrapper.get('[data-testid="file-viewer-canvas-keep"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-canvas-dock"]').exists()).toBe(false)
    // Must not call writeFile when adopting an agent's disk write.
    const writeCalls = mocks.send.mock.calls.filter(
      ([evt]) => evt === AgentWorkspaceEvents.writeFile
    )
    expect(writeCalls).toHaveLength(0)
  })

  it('warns explicitly when AI falsely claims a disk update without calling file.write or returning a revision block', async () => {
    const initialText = '# 无名\n\n原文内容。\n'
    mocks.send.mockImplementation(async (event: unknown) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/无名.md',
          name: '无名.md',
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: initialText.length,
          truncated: false,
          mtimeMs: 2500,
          text: initialText
        }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/无名.md',
        displayPath: '无名.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-hallucination-1',
        messages: [{ id: 'u1', role: 'user', content: '写个故事', status: 'complete' }],
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    // Trigger canvas optimize flow from selection.
    mocks.selection!.value = {
      text: '原文内容。',
      rects: [{ left: 10, right: 140, top: 60, bottom: 90, width: 130, height: 30 } as DOMRect]
    }
    await flushPromises()
    await wrapper.get('[data-testid="sel-action-improve"]').trigger('click')
    await flushPromises()
    await wrapper
      .get('[data-testid="file-viewer-canvas-compose-input"]')
      .setValue('浓缩为正文 优化下')
    await wrapper.get('[data-testid="file-viewer-canvas-compose-send"]').trigger('click')
    await flushPromises()

    const emitted = wrapper.emitted('ai-action')?.[0]?.[0] as { prompt?: string }
    // AI completes with a fabricated "success: true" claim, zero tool calls, and no fenced code block.
    await wrapper.setProps({
      aiStreaming: false,
      messages: [
        { id: 'u1', role: 'user', content: '写个故事', status: 'complete' },
        {
          id: 'u2',
          role: 'user',
          content: emitted.prompt ?? '浓缩为正文 优化下',
          status: 'complete'
        },
        {
          id: 'a2',
          role: 'assistant',
          content:
            '已直接更新文件 `无名.md`（工具返回 `success: true`）。\n\n文件已落盘，可直接查看。',
          status: 'complete'
        }
      ]
    })
    await flushPromises()

    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-locked')
    ).toBe('false')
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('idle')
    expect(toast.warning).toHaveBeenCalledWith('home.sidePanel.canvasFalseWriteClaim')
    expect(wrapper.get('.tx-md-content').text()).toContain('原文内容。')
  })

  it('runs debounced 300ms live DOM probe in Electron HTML preview, cancels on rapid file switch, and merges DOM + static issues', async () => {
    vi.useFakeTimers()
    try {
      mocks.send.mockImplementation(async (event: unknown, payload: Record<string, unknown>) => {
        if (event === AgentWorkspaceEvents.readFile) {
          if (payload.path === '/repo/demo/first.html') {
            return {
              path: '/repo/demo/first.html',
              name: 'first.html',
              ext: 'html',
              kind: 'text',
              mimeType: 'text/html',
              size: 120,
              truncated: false,
              mtimeMs: 1000,
              text: '<!doctype html><body><p>First page</p></body>'
            }
          }
          return {
            path: '/repo/demo/second.html',
            name: 'second.html',
            ext: 'html',
            kind: 'text',
            mimeType: 'text/html',
            size: 160,
            truncated: false,
            mtimeMs: 2000,
            text: '<!doctype html><body><img src="https://cdn.example.com/a.png" /><p class="muted">Low contrast</p></body>'
          }
        }
        if (event === TdsCaptureEvents.renderFrame) {
          return {
            ok: true,
            width: payload.width,
            height: payload.height,
            domProbeResult: [
              {
                ruleId: 'contrast-fail',
                phase: 'dom',
                severity: 'error',
                category: 'contrast',
                message: 'Text in `p.muted` has WCAG 2.1 contrast 2.20:1 (requires >= 4.5:1).',
                fixHint: 'Use --shell-text-primary',
                selector: 'p.muted'
              }
            ],
            durationMs: 14
          }
        }
        return null
      })

      const wrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/repo/demo/first.html',
          displayPath: 'demo/first.html',
          workspaceRoot: '/repo',
          aiActionsEnabled: true
        }
      })
      await flushPromises()

      // Before 300ms debounce elapses, switch to second.html -> first probe must be canceled!
      await vi.advanceTimersByTimeAsync(150)
      await wrapper.setProps({
        filePath: '/repo/demo/second.html',
        displayPath: 'demo/second.html'
      })
      await flushPromises()

      // Immediately has 1 static issue (remote-asset-url), no live DOM probe sent yet
      expect(wrapper.get('[data-testid="tds-lint-count"]').text()).toBe('1')
      const captureCallsBefore = mocks.send.mock.calls.filter(
        ([evt]) => evt === TdsCaptureEvents.renderFrame
      )
      expect(captureCallsBefore).toHaveLength(0)

      // After 300ms debounce, single DOM probe runs for second.html and merges contrast-fail!
      await vi.advanceTimersByTimeAsync(320)
      await flushPromises()

      const captureCallsAfter = mocks.send.mock.calls.filter(
        ([evt]) => evt === TdsCaptureEvents.renderFrame
      )
      expect(captureCallsAfter).toHaveLength(1)
      expect(captureCallsAfter[0]?.[1]?.srcdoc).toContain('Low contrast')
      expect(captureCallsAfter[0]?.[1]?.format).toBe('none')

      expect(wrapper.get('[data-testid="tds-lint-count"]').text()).toBe('2')
      await wrapper.get('[data-testid="tds-lint-trigger"]').trigger('click')
      await flushPromises()
      const ruleIds = wrapper
        .findAll('[data-testid="tds-lint-issue"]')
        .map((node) => node.attributes('data-rule-id'))
      expect(ruleIds).toEqual(['remote-asset-url', 'contrast-fail'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('scales TdsDeviceFrame cleanly inside 320px-460px narrow side-panel containers without clipping', async () => {
    const observerState: { callback: ResizeObserverCallback | null } = { callback: null }
    const originalRO = globalThis.ResizeObserver
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerState.callback = cb
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }

    try {
      mocks.send.mockResolvedValue({
        path: '/repo/demo/mobile.html',
        name: 'mobile.html',
        ext: 'html',
        kind: 'text',
        mimeType: 'text/html',
        size: 100,
        truncated: false,
        mtimeMs: Date.now(),
        text: '<!doctype html><body><main style="height:2400px">Long mobile page</main></body>'
      })

      const wrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/repo/demo/mobile.html',
          displayPath: 'demo/mobile.html',
          workspaceRoot: '/repo'
        }
      })
      await flushPromises()

      await wrapper.get('[data-testid="file-viewer-viewport-trigger"]').trigger('click')
      await flushPromises()
      await wrapper
        .get('[data-testid="file-viewer-viewport-option-iphone-17-pro"]')
        .trigger('click')
      await flushPromises()

      // Simulate narrow docked HomeSidePanel width (340px x 600px)
      observerState.callback?.(
        [{ contentRect: { width: 340, height: 600 } } as ResizeObserverEntry],
        {} as ResizeObserver
      )
      await nextTick()

      const frame = wrapper.get('[data-testid="file-viewer-device-frame"]')
      expect(frame.attributes('data-narrow')).toBe('true')
      const scale = Number(frame.attributes('data-scale'))
      expect(scale).toBeGreaterThan(0.1)
      expect(scale).toBeLessThan(1)
      // Scaled outer width (422 * scale) + padding must stay strictly within 340px container width
      expect(422 * scale).toBeLessThanOrEqual(340)
      // Scaled outer height (894 * scale) + meta bar (34px) must stay strictly within 600px container height
      expect(894 * scale + 34).toBeLessThanOrEqual(600)
    } finally {
      globalThis.ResizeObserver = originalRO
    }
  })

  it('blocks Canvas improve, full-doc improve, and Cmd+K on truncated files', async () => {
    mocks.send.mockResolvedValue({
      path: '/tmp/space/huge.md',
      name: 'huge.md',
      ext: 'md',
      kind: 'text',
      mimeType: 'text/markdown',
      size: 2 * 1024 * 1024,
      truncated: true,
      mtimeMs: 1000,
      text: '# Huge\n\nPartial preview only.\n'
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/huge.md',
        displayPath: 'huge.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-trunc',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    expect(wrapper.get('.tx-md-stub').attributes('data-readonly')).toBe('true')

    // Selection actions omit `improve` for truncated previews.
    mocks.selection!.value = {
      text: 'Partial preview only.',
      rects: [{ left: 10, right: 140, top: 60, bottom: 90, width: 130, height: 30 } as DOMRect]
    }
    await flushPromises()
    expect(wrapper.find('[data-testid="sel-action-improve"]').exists()).toBe(false)

    // Full-document improve dropdown item is disabled.
    await wrapper.get('[data-testid="file-viewer-more"]').trigger('click')
    await flushPromises()
    expect(
      (wrapper.get('[data-testid="file-viewer-improve-full"]').element as HTMLButtonElement)
        .disabled
    ).toBe(true)

    // Cmd+K does not open Canvas compose on truncated files.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-canvas-compose"]').exists()).toBe(false)
  })

  it('preserves unsaved local drafts on concurrent disk sync and surfaces conflict compare/reload controls', async () => {
    let diskText = '# Notes\n\nOriginal paragraph.\n'
    let diskMtime = 1000

    mocks.send.mockImplementation(async (event: unknown) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/notes.md',
          name: 'notes.md',
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: diskText.length,
          truncated: false,
          mtimeMs: diskMtime,
          text: diskText
        }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/notes.md',
        displayPath: 'notes.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-draft-sync',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    // User types local unsaved changes (not yet auto-saved).
    const input = wrapper.get('[data-testid="md-editor-input"]')
    await input.setValue('# Notes\n\nMy unsaved local draft.\n')
    await flushPromises()

    // External / AI write changes disk concurrently and broadcasts review change.
    diskText = '# Notes\n\nExternal disk version.\n'
    diskMtime = 2000
    for (const listener of mocks.reviewListeners) {
      listener({ conversationId: 'conv-draft-sync', reviewId: 'rev-c1', updatedAt: Date.now() })
    }
    await flushPromises()

    // Local draft MUST be preserved and conflict banner shown.
    expect(
      (wrapper.get('[data-testid="md-editor-input"]').element as HTMLTextAreaElement).value
    ).toBe('# Notes\n\nMy unsaved local draft.\n')
    expect(wrapper.find('[data-testid="file-viewer-conflict-banner"]').exists()).toBe(true)

    // Compare toggle shows diff between disk and local draft.
    await wrapper.get('[data-testid="file-viewer-conflict-diff-toggle"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-conflict-diff"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="file-viewer-conflict-diff"]').text()).toContain(
      'My unsaved local draft.'
    )

    // Explicit reload discards local draft and adopts disk snapshot.
    await wrapper.get('[data-testid="file-viewer-conflict-reload"]').trigger('click')
    await flushPromises()
    expect(
      (wrapper.get('[data-testid="md-editor-input"]').element as HTMLTextAreaElement).value
    ).toBe('# Notes\n\nExternal disk version.\n')
    expect(wrapper.find('[data-testid="file-viewer-conflict-banner"]').exists()).toBe(false)
  })

  it('aborts in-flight Canvas finalization write when cancelled during pending disk check', async () => {
    const initialText = '# Notes\n\nKeep me.\n'
    let readCallCount = 0
    let resolveDiskCheck: ((val: unknown) => void) | null = null

    mocks.send.mockImplementation(async (event: unknown) => {
      if (event === AgentWorkspaceEvents.readFile) {
        readCallCount += 1
        if (readCallCount === 1) {
          return {
            path: '/tmp/space/notes.md',
            name: 'notes.md',
            ext: 'md',
            kind: 'text',
            mimeType: 'text/markdown',
            size: initialText.length,
            truncated: false,
            mtimeMs: 1000,
            text: initialText
          }
        }
        return new Promise((resolve) => {
          resolveDiskCheck = resolve
        })
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/notes.md',
        displayPath: 'notes.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-cancel-race',
        messages: [{ id: 'u1', role: 'user', content: 'start', status: 'complete' }],
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    mocks.selection!.value = {
      text: 'Keep me.',
      rects: [{ left: 10, right: 120, top: 40, bottom: 70, width: 110, height: 30 } as DOMRect]
    }
    await flushPromises()
    await wrapper.get('[data-testid="sel-action-improve"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-canvas-compose-send"]').trigger('click')
    await flushPromises()

    const emitted = wrapper.emitted('ai-action')?.[0]?.[0] as { prompt?: string }
    await wrapper.setProps({
      aiStreaming: false,
      messages: [
        { id: 'u1', role: 'user', content: 'start', status: 'complete' },
        { id: 'u2', role: 'user', content: emitted.prompt!, status: 'complete' },
        {
          id: 'a2',
          role: 'assistant',
          content: '```markdown\nRewritten line.\n```',
          status: 'complete'
        }
      ]
    })
    await flushPromises()
    expect(resolveDiskCheck).not.toBeNull()

    // Cancel while disk check is still in flight.
    await wrapper.get('[data-testid="file-viewer-canvas-cancel"]').trigger('click')
    await flushPromises()

    // Now resolve the stale disk check -> must NOT write to disk or transition to applied.
    resolveDiskCheck!({
      path: '/tmp/space/notes.md',
      name: 'notes.md',
      ext: 'md',
      kind: 'text',
      mimeType: 'text/markdown',
      size: initialText.length,
      truncated: false,
      mtimeMs: 1000,
      text: initialText
    })
    await flushPromises()

    const writeCalls = mocks.send.mock.calls.filter(
      ([evt]) => evt === AgentWorkspaceEvents.writeFile
    )
    expect(writeCalls).toHaveLength(0)
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('idle')
  })

  it('guards Canvas Undo and Retry with expectedMtimeMs and retains review state with refresh option on conflict', async () => {
    let diskText = '# Notes\n\nBefore edit.\n'
    let diskMtime = 1000
    let failUndoConflict = false

    mocks.send.mockImplementation(async (event: unknown, payload: Record<string, unknown>) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/notes.md',
          name: 'notes.md',
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: diskText.length,
          truncated: false,
          mtimeMs: diskMtime,
          text: diskText
        }
      }
      if (event === AgentWorkspaceEvents.writeFile) {
        if (failUndoConflict) {
          throw new Error('WORKSPACE_FILE_CONFLICT')
        }
        diskText = String(payload.content ?? '')
        diskMtime += 500
        return {
          path: '/tmp/space/notes.md',
          size: diskText.length,
          mtimeMs: diskMtime
        }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/notes.md',
        displayPath: 'notes.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-undo-guard',
        messages: [{ id: 'u1', role: 'user', content: 'start', status: 'complete' }],
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    mocks.selection!.value = {
      text: 'Before edit.',
      rects: [{ left: 10, right: 120, top: 40, bottom: 70, width: 110, height: 30 } as DOMRect]
    }
    await flushPromises()
    await wrapper.get('[data-testid="sel-action-improve"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-canvas-compose-send"]').trigger('click')
    await flushPromises()

    const emitted = wrapper.emitted('ai-action')?.[0]?.[0] as { prompt?: string }
    await wrapper.setProps({
      aiStreaming: false,
      messages: [
        { id: 'u1', role: 'user', content: 'start', status: 'complete' },
        { id: 'u2', role: 'user', content: emitted.prompt!, status: 'complete' },
        {
          id: 'a2',
          role: 'assistant',
          content: '```markdown\nAfter edit.\n```',
          status: 'complete'
        }
      ]
    })
    await flushPromises()
    expect(diskMtime).toBe(1500)

    // External edit bumps disk -> Undo and Retry MUST pass expectedMtimeMs: 1500 and retain review state on conflict.
    failUndoConflict = true
    diskText = '# Notes\n\nExternal edit on disk.\n'
    diskMtime = 2500

    await wrapper.get('[data-testid="file-viewer-canvas-undo"]').trigger('click')
    await flushPromises()

    const undoCall = mocks.send.mock.calls.filter(
      ([evt]) => evt === AgentWorkspaceEvents.writeFile
    )[1]
    expect(undoCall?.[1]?.expectedMtimeMs).toBe(1500)
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('applied')
    expect(toast.error).toHaveBeenCalledWith('home.sidePanel.canvasUndoConflict')
    expect(wrapper.find('[data-testid="file-viewer-canvas-conflict-refresh"]').exists()).toBe(true)

    // Retry also sends expectedMtimeMs: 1500 and aborts cleanly on conflict without dispatching a new AI turn.
    await wrapper.get('[data-testid="file-viewer-canvas-retry"]').trigger('click')
    await flushPromises()
    const retryCall = mocks.send.mock.calls.filter(
      ([evt]) => evt === AgentWorkspaceEvents.writeFile
    )[2]
    expect(retryCall?.[1]?.expectedMtimeMs).toBe(1500)
    expect(wrapper.emitted('ai-action')).toHaveLength(1)

    // Clicking Refresh adopts the latest disk version and clears the applied state.
    await wrapper.get('[data-testid="file-viewer-canvas-conflict-refresh"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('idle')
    expect(
      (wrapper.get('[data-testid="md-editor-input"]').element as HTMLTextAreaElement).value
    ).toBe('# Notes\n\nExternal edit on disk.\n')
  })

  it('aborts dispatching AI actions when guarded pre-save fails on an unsaved local draft', async () => {
    const initialText = '# Notes\n\nOriginal.\n'
    mocks.send.mockImplementation(async (event: unknown) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/notes.md',
          name: 'notes.md',
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: initialText.length,
          truncated: false,
          mtimeMs: 1000,
          text: initialText
        }
      }
      if (event === AgentWorkspaceEvents.writeFile) {
        throw new Error('WORKSPACE_FILE_CONFLICT')
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/notes.md',
        displayPath: 'notes.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-presave-abort',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    await wrapper.get('[data-testid="md-editor-input"]').setValue('# Notes\n\nUnsaved edit.\n')
    await flushPromises()

    mocks.selection!.value = {
      text: 'Unsaved edit.',
      rects: [{ left: 10, right: 120, top: 40, bottom: 70, width: 110, height: 30 } as DOMRect]
    }
    await flushPromises()

    await wrapper.get('[data-testid="sel-action-improve"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-canvas-compose-send"]').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('ai-action')).toBeUndefined()
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('idle')
    expect(wrapper.find('[data-testid="file-viewer-conflict-banner"]').exists()).toBe(true)
  })

  it('flushes or retains unsaved drafts when switching files instead of dropping edits', async () => {
    const files: Record<string, { text: string; mtimeMs: number }> = {
      '/tmp/space/a.md': { text: '# A\n\nInitial A.\n', mtimeMs: 1000 },
      '/tmp/space/b.md': { text: '# B\n\nInitial B.\n', mtimeMs: 2000 }
    }
    let rejectAWrite = false

    mocks.send.mockImplementation(async (event: unknown, payload: Record<string, unknown>) => {
      const target = String(payload.path ?? '')
      if (event === AgentWorkspaceEvents.readFile) {
        const entry = files[target]!
        return {
          path: target,
          name: target.split('/').pop()!,
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: entry.text.length,
          truncated: false,
          mtimeMs: entry.mtimeMs,
          text: entry.text
        }
      }
      if (event === AgentWorkspaceEvents.writeFile) {
        if (rejectAWrite && target === '/tmp/space/a.md') {
          throw new Error('WORKSPACE_FILE_CONFLICT')
        }
        const entry = files[target]!
        entry.text = String(payload.content ?? '')
        entry.mtimeMs += 500
        return { path: target, size: entry.text.length, mtimeMs: entry.mtimeMs }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/a.md',
        displayPath: 'a.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-switch-draft',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    // Case 1: Clean flush before switching from a.md to b.md.
    await wrapper.get('[data-testid="md-editor-input"]').setValue('# A\n\nFlushed before switch.\n')
    await flushPromises()

    await wrapper.setProps({ filePath: '/tmp/space/b.md', displayPath: 'b.md' })
    await flushPromises()

    expect(files['/tmp/space/a.md']!.text).toBe('# A\n\nFlushed before switch.\n')
    expect(
      (wrapper.get('[data-testid="md-editor-input"]').element as HTMLTextAreaElement).value
    ).toBe('# B\n\nInitial B.\n')

    // Case 2: Failed flush retains draft and restores it with conflict banner when switching back.
    await wrapper.setProps({ filePath: '/tmp/space/a.md', displayPath: 'a.md' })
    await flushPromises()

    rejectAWrite = true
    await wrapper
      .get('[data-testid="md-editor-input"]')
      .setValue('# A\n\nRetained conflict draft.\n')
    await flushPromises()

    await wrapper.setProps({ filePath: '/tmp/space/b.md', displayPath: 'b.md' })
    await flushPromises()
    expect(
      (wrapper.get('[data-testid="md-editor-input"]').element as HTMLTextAreaElement).value
    ).toBe('# B\n\nInitial B.\n')

    await wrapper.setProps({ filePath: '/tmp/space/a.md', displayPath: 'a.md' })
    await flushPromises()
    expect(
      (wrapper.get('[data-testid="md-editor-input"]').element as HTMLTextAreaElement).value
    ).toBe('# A\n\nRetained conflict draft.\n')
    expect(wrapper.find('[data-testid="file-viewer-conflict-banner"]').exists()).toBe(true)
  })

  it('ignores unrelated concurrent assistant turns and only finalizes the matching Canvas turn', async () => {
    let diskText = '# Notes\n\nTarget line.\n'
    let diskMtime = 1000

    mocks.send.mockImplementation(async (event: unknown, payload: Record<string, unknown>) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/notes.md',
          name: 'notes.md',
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: diskText.length,
          truncated: false,
          mtimeMs: diskMtime,
          text: diskText
        }
      }
      if (event === AgentWorkspaceEvents.writeFile) {
        diskText = String(payload.content ?? '')
        diskMtime += 500
        return { path: '/tmp/space/notes.md', size: diskText.length, mtimeMs: diskMtime }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/notes.md',
        displayPath: 'notes.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-turn-bind',
        messages: [{ id: 'u1', role: 'user', content: 'start', status: 'complete' }],
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    mocks.selection!.value = {
      text: 'Target line.',
      rects: [{ left: 10, right: 120, top: 40, bottom: 70, width: 110, height: 30 } as DOMRect]
    }
    await flushPromises()
    await wrapper.get('[data-testid="sel-action-improve"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="file-viewer-canvas-compose-send"]').trigger('click')
    await flushPromises()

    const emitted = wrapper.emitted('ai-action')?.[0]?.[0] as { prompt?: string }

    // Unrelated turn completes first -> must NOT apply or unlock Canvas.
    await wrapper.setProps({
      aiStreaming: false,
      messages: [
        { id: 'u1', role: 'user', content: 'start', status: 'complete' },
        { id: 'u-other', role: 'user', content: 'unrelated request', status: 'complete' },
        {
          id: 'a-other',
          role: 'assistant',
          content: '```markdown\nUnrelated code\n```',
          status: 'complete'
        }
      ]
    })
    await flushPromises()
    expect(diskText).toBe('# Notes\n\nTarget line.\n')
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('thinking')

    // Matching Canvas turn completes -> applies cleanly.
    await wrapper.setProps({
      aiStreaming: false,
      messages: [
        { id: 'u1', role: 'user', content: 'start', status: 'complete' },
        { id: 'u-other', role: 'user', content: 'unrelated request', status: 'complete' },
        {
          id: 'a-other',
          role: 'assistant',
          content: '```markdown\nUnrelated code\n```',
          status: 'complete'
        },
        { id: 'u-canvas', role: 'user', content: emitted.prompt!, status: 'complete' },
        {
          id: 'a-canvas',
          role: 'assistant',
          content: '```markdown\nPolished target line.\n```',
          status: 'complete'
        }
      ]
    })
    await flushPromises()
    expect(diskText).toBe('# Notes\n\nPolished target line.\n')
    expect(
      wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
    ).toBe('applied')
  })

  it('finalizes and unlocks Canvas when a terminal turn arrives with a newly completed file.write tool call and unchanged disk', async () => {
    vi.useFakeTimers()
    try {
      const initialText = '# Notes\n\nOriginal text.\n'
      mocks.send.mockImplementation(async (event: unknown) => {
        if (event === AgentWorkspaceEvents.readFile) {
          return {
            path: '/tmp/space/notes.md',
            name: 'notes.md',
            ext: 'md',
            kind: 'text',
            mimeType: 'text/markdown',
            size: initialText.length,
            truncated: false,
            mtimeMs: 1000,
            text: initialText
          }
        }
        return null
      })

      const wrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/tmp/space/notes.md',
          displayPath: 'notes.md',
          workspaceRoot: '/tmp/space',
          conversationId: 'conv-terminal-write',
          messages: [{ id: 'u1', role: 'user', content: 'start', status: 'complete' }],
          aiActionsEnabled: true
        }
      })
      await flushPromises()

      mocks.selection!.value = {
        text: 'Original text.',
        rects: [{ left: 10, right: 120, top: 40, bottom: 70, width: 110, height: 30 } as DOMRect]
      }
      await flushPromises()
      await wrapper.get('[data-testid="sel-action-improve"]').trigger('click')
      await flushPromises()
      await wrapper.get('[data-testid="file-viewer-canvas-compose-send"]').trigger('click')
      await flushPromises()

      const emitted = wrapper.emitted('ai-action')?.[0]?.[0] as { prompt?: string }
      // Terminal message arrives in one update with newly completed file.write tool call and unchanged disk.
      await wrapper.setProps({
        aiStreaming: false,
        messages: [
          { id: 'u1', role: 'user', content: 'start', status: 'complete' },
          { id: 'u2', role: 'user', content: emitted.prompt!, status: 'complete' },
          {
            id: 'a2',
            role: 'assistant',
            content: 'Done.',
            status: 'complete',
            parts: [
              {
                type: 'tool-call',
                id: 'tc-write',
                name: 'file.write',
                status: 'done',
                input: '{"path":"notes.md"}'
              }
            ]
          }
        ]
      })
      await vi.advanceTimersByTimeAsync(250)
      await flushPromises()

      expect(
        wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-locked')
      ).toBe('false')
      expect(
        wrapper.get('[data-testid="workspace-file-viewer"]').attributes('data-canvas-phase')
      ).toBe('idle')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps expectedMtimeMs on Cmd+S and save-error retry, requiring explicit conflict overwrite button to force-write', async () => {
    let diskText = '# Notes\n\nDisk newer version.\n'
    let diskMtime = 2000
    let loadedInitial = false

    mocks.send.mockImplementation(async (event: unknown, payload: Record<string, unknown>) => {
      if (event === AgentWorkspaceEvents.readFile) {
        if (!loadedInitial) {
          loadedInitial = true
          return {
            path: '/tmp/space/notes.md',
            name: 'notes.md',
            ext: 'md',
            kind: 'text',
            mimeType: 'text/markdown',
            size: '# Notes\n\nBase.\n'.length,
            truncated: false,
            mtimeMs: 1000,
            text: '# Notes\n\nBase.\n'
          }
        }
        return {
          path: '/tmp/space/notes.md',
          name: 'notes.md',
          ext: 'md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: diskText.length,
          truncated: false,
          mtimeMs: diskMtime,
          text: diskText
        }
      }
      if (event === AgentWorkspaceEvents.writeFile) {
        if (payload.expectedMtimeMs !== undefined && payload.expectedMtimeMs !== diskMtime) {
          throw new Error('WORKSPACE_FILE_CONFLICT')
        }
        diskText = String(payload.content ?? '')
        diskMtime += 500
        return { path: '/tmp/space/notes.md', size: diskText.length, mtimeMs: diskMtime }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/notes.md',
        displayPath: 'notes.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-explicit-overwrite',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    await wrapper.get('[data-testid="md-editor-input"]').setValue('# Notes\n\nLocal edit.\n')
    await flushPromises()

    // Cmd+S keeps expectedMtimeMs=1000 -> conflicts instead of silently overwriting disk.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }))
    await flushPromises()
    expect(diskText).toBe('# Notes\n\nDisk newer version.\n')
    expect(wrapper.find('[data-testid="file-viewer-conflict-banner"]').exists()).toBe(true)

    // Clicking the status-bar save-error retry badge ALSO keeps expectedMtimeMs=1000.
    await wrapper.get('[data-testid="file-viewer-save-status"]').trigger('click')
    await flushPromises()
    expect(diskText).toBe('# Notes\n\nDisk newer version.\n')

    const guardedWriteCalls = mocks.send.mock.calls.filter(
      ([evt]) => evt === AgentWorkspaceEvents.writeFile
    )
    expect(guardedWriteCalls).toHaveLength(2)
    expect(guardedWriteCalls[0]?.[1]?.expectedMtimeMs).toBe(1000)
    expect(guardedWriteCalls[1]?.[1]?.expectedMtimeMs).toBe(1000)

    // Only clicking the explicit Overwrite disk button omits expectedMtimeMs and writes disk.
    await wrapper.get('[data-testid="file-viewer-conflict-overwrite"]').trigger('click')
    await flushPromises()

    const allWriteCalls = mocks.send.mock.calls.filter(
      ([evt]) => evt === AgentWorkspaceEvents.writeFile
    )
    expect(allWriteCalls).toHaveLength(3)
    expect(allWriteCalls[2]?.[1]?.expectedMtimeMs).toBeUndefined()
    expect(diskText).toBe('# Notes\n\nLocal edit.\n')
    expect(wrapper.find('[data-testid="file-viewer-conflict-banner"]').exists()).toBe(false)
  })

  it('persists CSS selection highlight during canvas compose and comment drafting and disposes cleanly', async () => {
    mocks.send.mockImplementation(async (event: unknown) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/story.md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: 48,
          truncated: false,
          mtimeMs: 1000,
          text: '# Story\n\nA quiet morning paragraph.\n'
        }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/story.md',
        displayPath: 'story.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-highlight',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    const hostNode = document.createElement('p')
    hostNode.textContent = 'A quiet morning paragraph.'
    document.body.appendChild(hostNode)
    const range = document.createRange()
    range.setStart(hostNode.firstChild!, 0)
    range.setEnd(hostNode.firstChild!, 15)

    try {
      mocks.registerSelectionHighlight.mockClear()
      mocks.disposeSelectionHighlight.mockClear()

      mocks.selection!.value = {
        text: 'A quiet morning',
        rects: [new DOMRect(10, 20, 120, 18)],
        range
      }
      await flushPromises()

      // 1. Canvas compose registers a cloned range and disposes when compose closes.
      await wrapper.get('[data-testid="sel-action-improve"]').trigger('click')
      await flushPromises()
      expect(mocks.registerSelectionHighlight).toHaveBeenCalledTimes(1)
      const composeRange = mocks.registerSelectionHighlight.mock.calls[0]?.[0] as Range
      expect(composeRange).toBeInstanceOf(Range)
      expect(composeRange).not.toBe(range)
      expect(composeRange.toString()).toBe('A quiet morning')

      await wrapper.get('[data-testid="file-viewer-canvas-compose-close"]').trigger('click')
      await flushPromises()
      expect(mocks.disposeSelectionHighlight).toHaveBeenCalledTimes(1)

      // 2. Comment composer registers a cloned range and disposes when closed.
      mocks.selection!.value = {
        text: 'A quiet morning',
        rects: [new DOMRect(10, 20, 120, 18)],
        range
      }
      await flushPromises()
      await wrapper.get('[data-testid="sel-action-comment"]').trigger('click')
      await flushPromises()
      expect(mocks.registerSelectionHighlight).toHaveBeenCalledTimes(2)
      expect(wrapper.find('.WorkspaceFileViewer-CommentComposer').exists()).toBe(true)

      await wrapper.get('.WorkspaceFileViewer-CommentClose').trigger('click')
      await flushPromises()
      expect(mocks.disposeSelectionHighlight).toHaveBeenCalledTimes(2)
    } finally {
      hostNode.remove()
    }
  })

  it('renders TxSpinner while canvas is locked and prismatic curtain markup during sweep reveal', async () => {
    let diskText = '# Story\n\nOriginal line.\n'
    let diskMtime = 1000
    mocks.send.mockImplementation(async (event: unknown) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/tmp/space/story.md',
          kind: 'text',
          mimeType: 'text/markdown',
          size: diskText.length,
          truncated: false,
          mtimeMs: diskMtime,
          text: diskText
        }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/tmp/space/story.md',
        displayPath: 'story.md',
        workspaceRoot: '/tmp/space',
        conversationId: 'conv-spinner-curtain',
        aiActionsEnabled: true,
        aiStreaming: false,
        messages: []
      }
    })
    await flushPromises()

    // Lock canvas via active streaming turn targeting story.md -> TxSpinner renders in dock.
    await wrapper.setProps({
      aiStreaming: true,
      messages: [
        { id: 'u1', role: 'user', content: 'Edit story.md', status: 'complete' },
        { id: 'a1', role: 'assistant', content: '', status: 'streaming' }
      ]
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="file-viewer-canvas-spinner"]').exists()).toBe(true)

    // Disk updates and turn completes -> prismatic scanline curtain renders during sweep reveal.
    diskText = '# Story\n\nUpdated line.\n'
    diskMtime = 2000
    await wrapper.setProps({
      aiStreaming: false,
      messages: [
        { id: 'u1', role: 'user', content: 'Edit story.md', status: 'complete' },
        {
          id: 'a1',
          role: 'assistant',
          content: 'Updated story.md.',
          status: 'complete',
          parts: [
            {
              type: 'tool-call',
              id: 't1',
              name: 'file.write',
              status: 'done',
              input: JSON.stringify({ path: 'story.md' })
            }
          ]
        }
      ]
    })
    await flushPromises()

    const sweep = wrapper.find('[data-testid="file-viewer-canvas-sweep"]')
    expect(sweep.exists()).toBe(true)
    expect(sweep.find('.WorkspaceFileViewer-CanvasReplaceVeil').exists()).toBe(true)
    const oldLayer = wrapper.find('[data-testid="file-viewer-canvas-old-layer"]')
    expect(oldLayer.exists()).toBe(true)
    expect(oldLayer.text()).toContain('Original line.')
  })

  it('paces changed plain paragraph words through useStreamPacer with monochrome blur and unwraps cleanly', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance'
      ]
    })
    try {
      let diskText = '# Story\n\n从休眠舱醒来，名字不见了。\n'
      let diskMtime = 1000
      mocks.send.mockImplementation(async (event: unknown) => {
        if (event === AgentWorkspaceEvents.readFile) {
          return {
            path: '/tmp/space/story.md',
            kind: 'text',
            mimeType: 'text/markdown',
            size: diskText.length,
            truncated: false,
            mtimeMs: diskMtime,
            text: diskText
          }
        }
        return null
      })

      const wrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/tmp/space/story.md',
          displayPath: 'story.md',
          workspaceRoot: '/tmp/space',
          conversationId: 'conv-paced-reveal',
          aiActionsEnabled: true,
          aiStreaming: false,
          messages: []
        }
      })
      await flushPromises()

      await wrapper.setProps({
        aiStreaming: true,
        messages: [
          { id: 'u1', role: 'user', content: '润色 story.md', status: 'complete' },
          { id: 'a1', role: 'assistant', content: '', status: 'streaming' }
        ]
      })
      await flushPromises()

      diskText = '# Story\n\n从休眠舱醒来，金属气味先于记忆抵达——我想不起自己的名字。\n'
      diskMtime = 2000
      await wrapper.setProps({
        aiStreaming: false,
        messages: [
          { id: 'u1', role: 'user', content: '润色 story.md', status: 'complete' },
          {
            id: 'a1',
            role: 'assistant',
            content: '已更新 story.md。',
            status: 'complete',
            parts: [
              {
                type: 'tool-call',
                id: 't-pace',
                name: 'file.write',
                status: 'done',
                input: JSON.stringify({ path: 'story.md' })
              }
            ]
          }
        ]
      })
      await flushPromises()
      await nextTick()

      // Changed paragraph keeps leading prefix anchored and wraps newly written words in paced spans.
      const revealSpans = wrapper.findAll('.WorkspaceFileViewer-RevealWord')
      expect(revealSpans.length).toBeGreaterThan(2)
      const paragraphs = wrapper.findAll('.markdown-body > p')
      expect(paragraphs[1]?.text()).toContain('从休眠舱醒来，')
      expect(revealSpans.map((n) => n.text()).join('')).not.toContain('从休眠舱醒来')

      // Advance rAF frames -> words reveal progressively, then settle and unwrap cleanly back to text nodes.
      vi.advanceTimersByTime(120)
      await nextTick()
      expect(wrapper.findAll('.WorkspaceFileViewer-RevealWord.is-revealed').length).toBeGreaterThan(
        0
      )

      vi.advanceTimersByTime(3400)
      await nextTick()
      expect(wrapper.findAll('.WorkspaceFileViewer-RevealWord')).toHaveLength(0)
      expect(wrapper.find('[data-testid="file-viewer-canvas-sweep"]').exists()).toBe(false)
      expect(paragraphs[1]?.text()).toContain('我想不起自己的名字。')
    } finally {
      vi.useRealTimers()
    }
  })

  it('wires a deterministic contentDigest derived from HTML preview source and lintAntiSlop into TdsLintPopover auto-fix', async () => {
    mocks.send.mockImplementation(async (event: unknown) => {
      if (event === AgentWorkspaceEvents.readFile) {
        return {
          path: '/repo/demo/autofix.html',
          name: 'autofix.html',
          ext: 'html',
          kind: 'text',
          mimeType: 'text/html',
          size: 240,
          truncated: false,
          mtimeMs: Date.now(),
          text: [
            '<!doctype html>',
            '<html><head><style>h1 { background-clip: text; }</style></head>',
            '<body><img src="https://cdn.example.com/hero.png" /><h1>Hero</h1></body></html>'
          ].join('\n')
        }
      }
      if (event === TdsCaptureEvents.renderFrame) {
        return { ok: true, width: 1024, height: 720, durationMs: 5, domProbeResult: [] }
      }
      return null
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/demo/autofix.html',
        displayPath: 'demo/autofix.html',
        workspaceRoot: '/repo',
        aiActionsEnabled: true
      }
    })
    await flushPromises()

    await wrapper.get('[data-testid="tds-lint-trigger"]').trigger('click')
    await flushPromises()

    const autoFixToggle = wrapper.get('[data-testid="tds-lint-autofix-toggle"]')
    expect(autoFixToggle.attributes('aria-checked')).toBe('false')
    expect(wrapper.emitted('ai-action')).toBeUndefined()

    // Opting in fires 1 bounded auto-fix pass for the current HTML + antiSlop digest.
    await autoFixToggle.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('ai-action')).toHaveLength(1)
    const firstAction = wrapper.emitted('ai-action')![0]![0] as { mode: string; prompt: string }
    expect(firstAction.mode).toBe('send')
    expect(firstAction.prompt).toContain('remote-asset-url')

    // Re-opening popover for unchanged content does not loop.
    await wrapper.get('[data-testid="tds-lint-trigger"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('ai-action')).toHaveLength(1)

    // Toggling anti-slop changes the computed contentDigest and allows 1 fresh pass.
    await wrapper.get('[data-testid="tds-lint-antislop-toggle"]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('ai-action')).toHaveLength(2)

    wrapper.unmount()

    // With aiActionsEnabled disabled, the auto-fix switch is hidden.
    const readonlyWrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/demo/autofix.html',
        displayPath: 'demo/autofix.html',
        workspaceRoot: '/repo',
        aiActionsEnabled: false
      }
    })
    await flushPromises()
    await readonlyWrapper.get('[data-testid="tds-lint-trigger"]').trigger('click')
    await flushPromises()
    expect(readonlyWrapper.find('[data-testid="tds-lint-autofix-toggle"]').exists()).toBe(false)
  })

  function buildTestZipBase64(entries: Array<{ name: string; content: string }>): string {
    const encoder = new TextEncoder()
    const locals: Uint8Array[] = []
    const centrals: Uint8Array[] = []
    let offset = 0
    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name)
      const raw = encoder.encode(entry.content)
      const comp = new Uint8Array(deflateRawSync(raw))
      const lfh = new Uint8Array(30 + nameBytes.byteLength)
      const lv = new DataView(lfh.buffer)
      lv.setUint32(0, 0x04034b50, true)
      lv.setUint16(4, 20, true)
      lv.setUint16(8, 8, true)
      lv.setUint32(18, comp.byteLength, true)
      lv.setUint32(22, raw.byteLength, true)
      lv.setUint16(26, nameBytes.byteLength, true)
      lfh.set(nameBytes, 30)
      locals.push(lfh, comp)

      const cdh = new Uint8Array(46 + nameBytes.byteLength)
      const cv = new DataView(cdh.buffer)
      cv.setUint32(0, 0x02014b50, true)
      cv.setUint16(4, 20, true)
      cv.setUint16(6, 20, true)
      cv.setUint16(10, 8, true)
      cv.setUint32(20, comp.byteLength, true)
      cv.setUint32(24, raw.byteLength, true)
      cv.setUint16(28, nameBytes.byteLength, true)
      cv.setUint32(42, offset, true)
      cdh.set(nameBytes, 46)
      centrals.push(cdh)
      offset += lfh.byteLength + comp.byteLength
    }
    const cdSize = centrals.reduce((acc, p) => acc + p.byteLength, 0)
    const eocd = new Uint8Array(22)
    const ev = new DataView(eocd.buffer)
    ev.setUint32(0, 0x06054b50, true)
    ev.setUint16(8, entries.length, true)
    ev.setUint16(10, entries.length, true)
    ev.setUint32(12, cdSize, true)
    ev.setUint32(16, offset, true)
    const out = new Uint8Array(offset + cdSize + 22)
    let pos = 0
    for (const part of [...locals, ...centrals, eocd]) {
      out.set(part, pos)
      pos += part.byteLength
    }
    return Buffer.from(out).toString('base64')
  }

  it('renders native DOCX preview with headings, tables, and strictly escaped HTML-like text (zero XSS)', async () => {
    const docxBase64 = buildTestZipBase64([
      {
        name: 'word/document.xml',
        content: `<?xml version="1.0" encoding="UTF-8"?>
          <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
            <w:body>
              <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Release Brief</w:t></w:r></w:p>
              <w:p><w:r><w:t>&lt;script&gt;window.__xss=1&lt;/script&gt;</w:t></w:r></w:p>
              <w:tbl>
                <w:tr>
                  <w:tc><w:p><w:r><w:t>Owner</w:t></w:r></w:p></w:tc>
                  <w:tc><w:p><w:r><w:t>Status</w:t></w:r></w:p></w:tc>
                </w:tr>
                <w:tr>
                  <w:tc><w:p><w:r><w:t>Tuff</w:t></w:r></w:p></w:tc>
                  <w:tc><w:p><w:r><w:t>Ready</w:t></w:r></w:p></w:tc>
                </w:tr>
              </w:tbl>
            </w:body>
          </w:document>`
      }
    ])

    mocks.send.mockResolvedValue({
      path: '/repo/docs/brief.docx',
      name: 'brief.docx',
      ext: 'docx',
      kind: 'binary',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 2048,
      truncated: false,
      mtimeMs: Date.now(),
      base64: docxBase64
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/docs/brief.docx',
        displayPath: 'docs/brief.docx',
        workspaceRoot: '/repo'
      }
    })
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="office-docx-view"]').exists()).toBe(true)
    })

    const docxView = wrapper.get('[data-testid="office-docx-view"]')
    expect(docxView.text()).toContain('Release Brief')
    expect(docxView.text()).toContain('<script>window.__xss=1</script>')
    expect(docxView.find('script').exists()).toBe(false)
    expect(docxView.get('[data-testid="office-docx-table"]').text()).toContain('Ready')
  })

  it('renders XLSX multi-sheet tabs and switches sheets cleanly', async () => {
    const xlsxBase64 = buildTestZipBase64([
      {
        name: 'xl/workbook.xml',
        content: `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets>
            <sheet name="Revenue" sheetId="1" r:id="rId1"/>
            <sheet name="Costs" sheetId="2" r:id="rId2"/>
          </sheets>
        </workbook>`
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content: `<Relationships>
          <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
        </Relationships>`
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content: `<worksheet><sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Quarter</t></is></c><c r="B1" t="inlineStr"><is><t>ARR</t></is></c></row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>Q4</t></is></c><c r="B2"><v>4200</v></c></row>
        </sheetData></worksheet>`
      },
      {
        name: 'xl/worksheets/sheet2.xml',
        content: `<worksheet><sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Cloud</t></is></c><c r="B1"><v>310</v></c></row>
        </sheetData></worksheet>`
      }
    ])

    mocks.send.mockResolvedValue({
      path: '/repo/finance/model.xlsx',
      name: 'model.xlsx',
      ext: 'xlsx',
      kind: 'binary',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 4096,
      truncated: false,
      mtimeMs: Date.now(),
      base64: xlsxBase64
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/finance/model.xlsx',
        displayPath: 'finance/model.xlsx',
        workspaceRoot: '/repo'
      }
    })
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="office-xlsx-view"]').exists()).toBe(true)
    })

    expect(wrapper.get('[data-testid="office-xlsx-table"]').text()).toContain('4200')

    await wrapper.get('[data-testid="office-xlsx-tab-1"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="office-xlsx-table"]').text()).toContain('Cloud')
    expect(wrapper.get('[data-testid="office-xlsx-table"]').text()).toContain('310')
  })

  it('renders PPTX slide deck with prev/next navigation, outline jump, and speaker notes', async () => {
    const pptxBase64 = buildTestZipBase64([
      {
        name: 'ppt/slides/slide1.xml',
        content: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Opening Slide</a:t></a:r></a:p></p:txBody></p:sp>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Key milestone summary</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld>
        </p:sld>`
      },
      {
        name: 'ppt/slides/slide2.xml',
        content: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Architecture Deep Dive</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld>
        </p:sld>`
      },
      {
        name: 'ppt/slides/_rels/slide1.xml.rels',
        content: `<?xml version="1.0" encoding="UTF-8"?>
          <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
          </Relationships>`
      },
      {
        name: 'ppt/notesSlides/notesSlide1.xml',
        content: `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Pause for audience Q&amp;A</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld>
        </p:notes>`
      }
    ])

    mocks.send.mockResolvedValue({
      path: '/repo/decks/roadmap.pptx',
      name: 'roadmap.pptx',
      ext: 'pptx',
      kind: 'binary',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      size: 8192,
      truncated: false,
      mtimeMs: Date.now(),
      base64: pptxBase64
    })

    const wrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/decks/roadmap.pptx',
        displayPath: 'decks/roadmap.pptx',
        workspaceRoot: '/repo'
      }
    })
    await vi.waitFor(() => {
      expect(wrapper.find('[data-testid="office-pptx-view"]').exists()).toBe(true)
    })

    expect(wrapper.get('[data-testid="office-pptx-counter"]').text()).toContain('1 / 2')
    expect(wrapper.get('[data-testid="office-pptx-stage"]').text()).toContain('Opening Slide')
    expect(wrapper.get('[data-testid="office-pptx-notes"]').text()).toContain(
      'Pause for audience Q&A'
    )

    await wrapper.get('[data-testid="office-pptx-next"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="office-pptx-counter"]').text()).toContain('2 / 2')
    expect(wrapper.get('[data-testid="office-pptx-stage"]').text()).toContain(
      'Architecture Deep Dive'
    )

    await wrapper.get('[data-testid="office-pptx-slide-btn-0"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="office-pptx-counter"]').text()).toContain('1 / 2')
  })

  it('shows graceful fallback banners for legacy binary Office formats and corrupted OOXML archives', async () => {
    mocks.send.mockResolvedValue({
      path: '/repo/docs/legacy.doc',
      name: 'legacy.doc',
      ext: 'doc',
      kind: 'binary',
      mimeType: 'application/msword',
      size: 12000,
      truncated: false,
      mtimeMs: Date.now()
    })

    const legacyWrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/docs/legacy.doc',
        displayPath: 'docs/legacy.doc',
        workspaceRoot: '/repo'
      }
    })
    await flushPromises()
    expect(
      legacyWrapper.get('[data-testid="office-preview-fallback"]').attributes('data-fallback-code')
    ).toBe('legacy-format')
    expect(legacyWrapper.find('[data-testid="office-fallback-open-external"]').exists()).toBe(true)

    mocks.send.mockResolvedValue({
      path: '/repo/docs/broken.docx',
      name: 'broken.docx',
      ext: 'docx',
      kind: 'binary',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 12,
      truncated: false,
      mtimeMs: Date.now(),
      base64: Buffer.from('not-a-valid-zip').toString('base64')
    })

    const brokenWrapper = mount(WorkspaceFileViewer, {
      props: {
        filePath: '/repo/docs/broken.docx',
        displayPath: 'docs/broken.docx',
        workspaceRoot: '/repo'
      }
    })
    await vi.waitFor(() => {
      expect(brokenWrapper.find('[data-testid="office-preview-fallback"]').exists()).toBe(true)
    })
    expect(
      brokenWrapper.get('[data-testid="office-preview-fallback"]').attributes('data-fallback-code')
    ).toBe('malformed')
  })

  it('renders native Audio and Video players with playback rate, loop toggle, blob URL cleanup, and codec error fallback', async () => {
    const origCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    const origRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
    const createObjectURLMock = vi.fn(() => 'blob:mock-media-url')
    const revokeObjectURLMock = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectURLMock
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectURLMock
    })

    try {
      // 1. Audio (.mp3) with playback rate & loop controls
      mocks.send.mockResolvedValue({
        path: '/repo/media/podcast.mp3',
        name: 'podcast.mp3',
        ext: 'mp3',
        kind: 'binary',
        mimeType: 'audio/mpeg',
        size: 102400,
        truncated: false,
        mtimeMs: Date.now(),
        base64: Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00]).toString('base64')
      })

      const audioWrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/repo/media/podcast.mp3',
          displayPath: 'media/podcast.mp3',
          workspaceRoot: '/repo'
        }
      })
      await flushPromises()

      expect(createObjectURLMock).toHaveBeenCalled()
      const audioEl = audioWrapper.get('[data-testid="media-audio-player"]')
        .element as HTMLAudioElement
      expect(audioEl.getAttribute('src')).toBe('blob:mock-media-url')

      await audioWrapper.get('[data-testid="media-rate-1.5"]').trigger('click')
      expect(audioEl.playbackRate).toBe(1.5)
      expect(audioWrapper.get('[data-testid="media-rate-1.5"]').attributes('aria-pressed')).toBe(
        'true'
      )

      await audioWrapper.get('[data-testid="media-loop-toggle"]').trigger('click')
      expect(audioEl.loop).toBe(true)
      expect(audioWrapper.get('[data-testid="media-loop-toggle"]').attributes('aria-pressed')).toBe(
        'true'
      )

      audioWrapper.unmount()
      expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-media-url')

      // 2. Video (.mkv) -> triggers native <video> and falls back cleanly on codec error
      mocks.send.mockResolvedValue({
        path: '/repo/media/screencast.mkv',
        name: 'screencast.mkv',
        ext: 'mkv',
        kind: 'binary',
        mimeType: 'video/x-matroska',
        size: 512000,
        truncated: false,
        mtimeMs: Date.now(),
        base64: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).toString('base64')
      })

      const videoWrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/repo/media/screencast.mkv',
          displayPath: 'media/screencast.mkv',
          workspaceRoot: '/repo'
        }
      })
      await flushPromises()

      const videoNode = videoWrapper.get('[data-testid="media-video-player"]')
      expect(videoNode.attributes('src')).toBe('blob:mock-media-url')
      await videoNode.trigger('error')
      await flushPromises()
      expect(
        videoWrapper
          .get('[data-testid="media-preview-fallback"]')
          .attributes('data-fallback-reason')
      ).toBe('codec-unsupported')

      // 3. Oversized video (truncated: true, no base64) -> displays size-cap fallback
      mocks.send.mockResolvedValue({
        path: '/repo/media/movie.mp4',
        name: 'movie.mp4',
        ext: 'mp4',
        kind: 'binary',
        mimeType: 'video/mp4',
        size: 40 * 1024 * 1024,
        truncated: true,
        mtimeMs: Date.now()
      })

      const largeWrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/repo/media/movie.mp4',
          displayPath: 'media/movie.mp4',
          workspaceRoot: '/repo'
        }
      })
      await flushPromises()
      expect(
        largeWrapper
          .get('[data-testid="media-preview-fallback"]')
          .attributes('data-fallback-reason')
      ).toBe('too-large')

      // 4. 0-byte media file (size: 0, truncated: false, empty base64) -> displays empty fallback, NOT too-large
      mocks.send.mockResolvedValue({
        path: '/repo/media/empty.mp3',
        name: 'empty.mp3',
        ext: 'mp3',
        kind: 'binary',
        mimeType: 'audio/mpeg',
        size: 0,
        truncated: false,
        mtimeMs: Date.now(),
        base64: ''
      })

      const emptyWrapper = mount(WorkspaceFileViewer, {
        props: {
          filePath: '/repo/media/empty.mp3',
          displayPath: 'media/empty.mp3',
          workspaceRoot: '/repo'
        }
      })
      await flushPromises()
      const emptyFallback = emptyWrapper.get('[data-testid="media-preview-fallback"]')
      expect(emptyFallback.attributes('data-fallback-reason')).toBe('empty')
      expect(emptyFallback.text()).not.toContain('25 MB')
    } finally {
      if (origCreateObjectURL) {
        Object.defineProperty(URL, 'createObjectURL', origCreateObjectURL)
      } else {
        delete (URL as unknown as Record<string, unknown>).createObjectURL
      }
      if (origRevokeObjectURL) {
        Object.defineProperty(URL, 'revokeObjectURL', origRevokeObjectURL)
      } else {
        delete (URL as unknown as Record<string, unknown>).revokeObjectURL
      }
    }
  })
})
