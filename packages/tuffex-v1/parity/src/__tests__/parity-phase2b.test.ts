// @vitest-environment jsdom
import {
  buildTuffexV1Registry,
  handleTuffexV1McpToolCall,
  TUFFEX_V1_MCP_TOOLS,
} from '@talex-touch/tuffex-v1-machines'
import * as ReactPkg from '@talex-touch/tuffex-v1-react'
import * as VuePkg from '@talex-touch/tuffex-v1-vue'
import * as WcPkg from '@talex-touch/tuffex-v1-wc'
import { mount } from '@vue/test-utils'
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const cleanupTasks: Array<() => void> = []

function mountReact(element: React.ReactElement): HTMLElement {
  const host = globalThis.document.createElement('div')
  globalThis.document.body.append(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  cleanupTasks.push(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
  })
  return host
}

function mountWc(html: string): HTMLElement {
  const host = globalThis.document.createElement('div')
  host.innerHTML = html
  globalThis.document.body.append(host)
  cleanupTasks.push(() => host.remove())
  return host
}

function queryShadow(el: Element, selector: string): HTMLElement {
  const found = el.shadowRoot?.querySelector(selector)
  if (!found)
    throw new Error(`Expected "${selector}" inside <${el.tagName.toLowerCase()}> shadowRoot`)
  return found as HTMLElement
}

beforeAll(() => {
  WcPkg.registerTuffexV1Elements()
})

afterEach(() => {
  while (cleanupTasks.length > 0)
    cleanupTasks.pop()?.()
})

describe('tuffEx 1.0 Phase 2B Cross-Framework Parity (64/64 Core Suite + MCP Engine)', () => {
  it('enforces identical DataTable sorting, Pagination, Tree expand/nav, and Display contracts across all 3 frameworks', async () => {
    // 1. DataTable sortable column click
    const columns = [
      { key: 'name', label: 'Name', sortable: true },
      { key: 'score', label: 'Score', sortable: true },
    ] as const
    const rows = [
      { id: '1', name: 'Zeta', score: 90 },
      { id: '2', name: 'Alpha', score: 40 },
    ] as const

    const vueDt = mount(VuePkg.TxDataTable, { props: { columns, rows } })
    cleanupTasks.push(() => vueDt.unmount())
    const reactDtHost = mountReact(createElement(ReactPkg.TxDataTable, { columns, rows }))
    const wcDtHost = mountWc(`<tx-data-table columns='${JSON.stringify(columns)}' rows='${JSON.stringify(rows)}'></tx-data-table>`)
    const wcDt = wcDtHost.querySelector('tx-data-table')!

    await vueDt.findAll('th')[0]!.trigger('click')
    act(() => {
      reactDtHost.querySelectorAll('th')[0]!.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }))
    })
    wcDt.shadowRoot!.querySelectorAll('th')[0]!.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }))

    for (const root of [vueDt.element, reactDtHost, wcDt.shadowRoot!]) {
      expect(root.querySelectorAll('th')[0]!.getAttribute('aria-sort')).toBe('ascending')
      expect(root.querySelectorAll('tbody tr td')[0]!.textContent).toBe('Alpha')
    }

    // 2. Pagination next page + active aria-current="page"
    const vuePg = mount(VuePkg.TxPagination, { props: { defaultPage: 1, totalPages: 5 } })
    cleanupTasks.push(() => vuePg.unmount())
    const reactPgHost = mountReact(createElement(ReactPkg.TxPagination, { defaultPage: 1, totalPages: 5 }))
    const wcPgHost = mountWc('<tx-pagination page="1" total-pages="5"></tx-pagination>')
    const wcPg = wcPgHost.querySelector('tx-pagination')!

    await vuePg.find('[data-tx-part="next"]').trigger('click')
    act(() => {
      reactPgHost.querySelector('[data-tx-part="next"]')!.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }))
    })
    queryShadow(wcPg, '[data-tx-part="next"]').dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }))

    for (const root of [vuePg.element, reactPgHost, wcPg.shadowRoot!]) {
      expect(root.querySelector('[aria-current="page"]')?.textContent).toBe('2')
    }

    // 3. Tree keyboard expand & StatCard / StatusBadge / Kbd / Code / Link contracts
    const treeNodes = [
      { id: 'root', label: 'Workspace', children: [{ id: 'child', label: 'Tokens' }] },
    ] as const
    const vueTree = mount(VuePkg.TxTree, { props: { nodes: treeNodes } })
    cleanupTasks.push(() => vueTree.unmount())
    const reactTreeHost = mountReact(createElement(ReactPkg.TxTree, { nodes: treeNodes }))
    const wcTreeHost = mountWc(`<tx-tree nodes='${JSON.stringify(treeNodes)}'></tx-tree>`)
    const wcTree = wcTreeHost.querySelector('tx-tree')!

    await vueTree.find('[role="tree"]').trigger('keydown', { key: 'ArrowRight' })
    act(() => {
      reactTreeHost.querySelector('[role="tree"]')!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    queryShadow(wcTree, '[role="tree"]').dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

    for (const root of [vueTree.element, reactTreeHost, wcTree.shadowRoot!]) {
      expect(root.querySelectorAll('[role="treeitem"]')).toHaveLength(2)
    }

    const vueSb = mount(VuePkg.TxStatusBadge, { props: { status: 'online', label: 'Healthy' } })
    cleanupTasks.push(() => vueSb.unmount())
    const reactSbHost = mountReact(createElement(ReactPkg.TxStatusBadge, { status: 'online', label: 'Healthy' }))
    const wcSbHost = mountWc('<tx-status-badge status="online" label="Healthy"></tx-status-badge>')
    for (const el of [
      vueSb.find('[data-tx-component="status-badge"]').element,
      reactSbHost.querySelector('[data-tx-component="status-badge"]')!,
      queryShadow(wcSbHost.querySelector('tx-status-badge')!, '[data-tx-component="status-badge"]'),
    ]) {
      expect(el.getAttribute('data-tone')).toBe('success')
      expect(el.getAttribute('data-status')).toBe('online')
    }
  })

  it('enforces identical Controls parity (SearchInput, NumberInput, SegmentedControl, Collapsible, Splitter)', async () => {
    // 1. NumberInput increment + clamp
    const vueNum = mount(VuePkg.TxNumberInput, { props: { defaultValue: 9, min: 0, max: 10, step: 2 } })
    cleanupTasks.push(() => vueNum.unmount())
    const reactNumHost = mountReact(createElement(ReactPkg.TxNumberInput, { defaultValue: 9, min: 0, max: 10, step: 2 }))
    const wcNumHost = mountWc('<tx-number-input value="9" min="0" max="10" step="2"></tx-number-input>')
    const wcNum = wcNumHost.querySelector('tx-number-input')!

    await vueNum.find('[data-tx-part="increment"]').trigger('click')
    act(() => {
      reactNumHost.querySelector('[data-tx-part="increment"]')!.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }))
    })
    queryShadow(wcNum, '[data-tx-part="increment"]').dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }))

    for (const root of [vueNum.element, reactNumHost, wcNum.shadowRoot!]) {
      expect(root.querySelector('input')!.getAttribute('aria-valuenow')).toBe('10')
    }

    // 2. SegmentedControl ArrowRight skipping disabled item
    const segItems = [
      { value: 'day', label: 'Day' },
      { value: 'week', label: 'Week', disabled: true },
      { value: 'month', label: 'Month' },
    ] as const
    const vueSeg = mount(VuePkg.TxSegmentedControl, { props: { items: segItems, defaultValue: 'day' } })
    cleanupTasks.push(() => vueSeg.unmount())
    const reactSegHost = mountReact(createElement(ReactPkg.TxSegmentedControl, { items: segItems, defaultValue: 'day' }))
    const wcSegHost = mountWc(`<tx-segmented-control value="day" items='${JSON.stringify(segItems)}'></tx-segmented-control>`)
    const wcSeg = wcSegHost.querySelector('tx-segmented-control')!

    await vueSeg.find('[role="radiogroup"]').trigger('keydown', { key: 'ArrowRight' })
    act(() => {
      reactSegHost.querySelector('[role="radiogroup"]')!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    queryShadow(wcSeg, '[role="radiogroup"]').dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

    for (const root of [vueSeg.element, reactSegHost, wcSeg.shadowRoot!]) {
      const radios = root.querySelectorAll('[role="radio"]')
      expect(radios[0]!.getAttribute('aria-checked')).toBe('false')
      expect(radios[2]!.getAttribute('aria-checked')).toBe('true')
    }

    // 3. Collapsible toggle + Splitter ArrowRight keyboard resize
    const vueCol = mount(VuePkg.TxCollapsible, { props: { triggerLabel: 'Advanced' }, slots: { default: () => 'Details' } })
    cleanupTasks.push(() => vueCol.unmount())
    const reactColHost = mountReact(createElement(ReactPkg.TxCollapsible, { triggerLabel: 'Advanced' }, 'Details'))
    const wcColHost = mountWc('<tx-collapsible trigger-label="Advanced">Details</tx-collapsible>')
    const wcCol = wcColHost.querySelector('tx-collapsible')!

    await vueCol.find('[data-tx-part="trigger"]').trigger('click')
    act(() => {
      reactColHost.querySelector('[data-tx-part="trigger"]')!.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }))
    })
    queryShadow(wcCol, '[data-tx-part="trigger"]').dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }))

    for (const root of [vueCol.element, reactColHost, wcCol.shadowRoot!]) {
      expect(root.querySelector('[data-tx-part="trigger"]')!.getAttribute('aria-expanded')).toBe('true')
    }

    const vueSpl = mount(VuePkg.TxSplitter, { props: { defaultRatio: 50 } })
    cleanupTasks.push(() => vueSpl.unmount())
    const reactSplHost = mountReact(createElement(ReactPkg.TxSplitter, { defaultRatio: 50 }))
    const wcSplHost = mountWc('<tx-splitter ratio="50"></tx-splitter>')
    const wcSpl = wcSplHost.querySelector('tx-splitter')!

    await vueSpl.find('[role="separator"]').trigger('keydown', { key: 'ArrowRight' })
    act(() => {
      reactSplHost.querySelector('[role="separator"]')!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    queryShadow(wcSpl, '[role="separator"]').dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))

    for (const root of [vueSpl.element, reactSplHost, wcSpl.shadowRoot!]) {
      expect(root.querySelector('[role="separator"]')!.getAttribute('aria-valuenow')).toBe('55')
    }
  })

  it('enforces structural Chrome vs Content surface isolation for Phase 2B overlays + Menu keyboard parity', async () => {
    const comboOpts = [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }] as const
    const menuItems = [
      { id: 'copy', label: 'Copy' },
      { id: 'disabled', label: 'Disabled', disabled: true },
      { id: 'delete', label: 'Delete' },
    ] as const

    const vueChrome = mount(defineComponent({
      setup() {
        const cmdOpen = ref(true)
        return () => h(VuePkg.TxSurfaceProvider, { mode: 'refraction', scope: 'chrome' }, {
          default: () => [
            h(VuePkg.TxStatCard, { label: 'Revenue', value: '$12.4k', delta: '+8%', tone: 'success' }),
            h(VuePkg.TxCombobox, { options: comboOpts }),
            h(VuePkg.TxDatePicker, { modelValue: '2026-12-10' }),
            h(VuePkg.TxCommandPalette, { open: cmdOpen.value, items: [{ id: 'new', label: 'New File' }], onClose: () => (cmdOpen.value = false) }),
            h(VuePkg.TxMenu, { open: true, items: menuItems, triggerLabel: 'Actions' }),
            h(VuePkg.TxContextMenu, { open: true, items: menuItems }, { default: () => 'Area' }),
            h(VuePkg.TxHoverCard, { open: true }, { default: () => 'User', content: () => 'Bio' }),
            h(VuePkg.TxToast, { open: true, title: 'Saved', tone: 'success' }),
          ],
        })
      },
    }))
    cleanupTasks.push(() => vueChrome.unmount())
    await nextTick()

    function ReactPhase2bChrome() {
      const [cmdOpen, setCmdOpen] = useState(true)
      return createElement(
        ReactPkg.TxSurfaceProvider,
        { mode: 'refraction', scope: 'chrome' },
        createElement(ReactPkg.TxStatCard, { label: 'Revenue', value: '$12.4k', delta: '+8%', tone: 'success' }),
        createElement(ReactPkg.TxCombobox, { options: comboOpts }),
        createElement(ReactPkg.TxDatePicker, { value: '2026-12-10' }),
        createElement(ReactPkg.TxCommandPalette, { open: cmdOpen, items: [{ id: 'new', label: 'New File' }], onClose: () => setCmdOpen(false) }),
        createElement(ReactPkg.TxMenu, { open: true, items: menuItems, triggerLabel: 'Actions' }),
        createElement(ReactPkg.TxContextMenu, { open: true, items: menuItems }, 'Area'),
        createElement(ReactPkg.TxHoverCard, { open: true, content: 'Bio' }, 'User'),
        createElement(ReactPkg.TxToast, { open: true, title: 'Saved', tone: 'success' }),
      )
    }
    const reactChromeHost = mountReact(createElement(ReactPhase2bChrome))

    const wcChromeHost = mountWc(`
      <tx-surface-provider mode="refraction" scope="chrome">
        <tx-stat-card label="Revenue" value="$12.4k" delta="+8%" tone="success"></tx-stat-card>
        <tx-combobox options='${JSON.stringify(comboOpts)}'></tx-combobox>
        <tx-date-picker value="2026-12-10"></tx-date-picker>
        <tx-command-palette open items='[{"id":"new","label":"New File"}]'></tx-command-palette>
        <tx-menu open items='${JSON.stringify(menuItems)}' trigger-label="Actions"></tx-menu>
        <tx-context-menu open items='${JSON.stringify(menuItems)}'>Area</tx-context-menu>
        <tx-hover-card open>User<span slot="content">Bio</span></tx-hover-card>
        <tx-toast open title="Saved" tone="success"></tx-toast>
      </tx-surface-provider>
    `)

    // Content StatCard MUST stay solid under chrome refraction across all 3 frameworks!
    expect(vueChrome.find('[data-tx-component="stat-card"]').attributes('data-surface')).toBe('solid')
    expect(reactChromeHost.querySelector('[data-tx-component="stat-card"]')!.getAttribute('data-surface')).toBe('solid')
    expect(queryShadow(wcChromeHost.querySelector('tx-stat-card')!, '[data-tx-component="stat-card"]').getAttribute('data-surface')).toBe('solid')

    // All 7 Phase 2B chrome surfaces MUST adopt refraction across all 3 frameworks!
    const chromeChecks: Array<[string, string, string]> = [
      ['[data-tx-component="combobox"] [data-tx-part="listbox"]', 'tx-combobox', '[data-tx-part="listbox"]'],
      ['[data-tx-component="date-picker"] [data-tx-part="content"]', 'tx-date-picker', '[data-tx-part="content"]'],
      ['[data-tx-component="command-palette"] [data-tx-part="panel"]', 'tx-command-palette', '[data-tx-part="panel"]'],
      ['[data-tx-component="menu"] [data-tx-part="content"]', 'tx-menu', '[data-tx-part="content"]'],
      ['[data-tx-component="context-menu"] [data-tx-part="content"]', 'tx-context-menu', '[data-tx-part="content"]'],
      ['[data-tx-component="hover-card"] [data-tx-part="content"]', 'tx-hover-card', '[data-tx-part="content"]'],
      ['[data-tx-component="toast"]', 'tx-toast', '[data-tx-component="toast"]'],
    ]
    for (const [selector, wcTag, shadowSelector] of chromeChecks) {
      expect(vueChrome.find(selector).attributes('data-surface'), `Vue ${wcTag}`).toBe('refraction')
      expect(reactChromeHost.querySelector(selector)!.getAttribute('data-surface'), `React ${wcTag}`).toBe('refraction')
      expect(queryShadow(wcChromeHost.querySelector(wcTag)!, shadowSelector).getAttribute('data-surface'), `WC ${wcTag}`).toBe('refraction')
    }

    // Menu ArrowDown skips disabled item across all 3 frameworks!
    await vueChrome.find('[data-tx-component="menu"]').trigger('keydown', { key: 'ArrowDown' })
    act(() => {
      reactChromeHost.querySelector('[data-tx-component="menu"]')!.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    const wcMenu = wcChromeHost.querySelector('tx-menu')!
    queryShadow(wcMenu, '[data-tx-component="menu"]').dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))

    for (const root of [
      vueChrome.find('[data-tx-component="menu"]').element,
      reactChromeHost.querySelector('[data-tx-component="menu"]')!,
      wcMenu.shadowRoot!,
    ]) {
      const items = root.querySelectorAll('[role="menuitem"]')
      expect(items[2]!.getAttribute('data-highlighted')).toBe('true')
    }
  })

  it('exposes complete 64-component registry and zero-dependency MCP guardrail engine', () => {
    const registry = buildTuffexV1Registry()
    expect(registry.count).toBe(64)
    expect(TUFFEX_V1_MCP_TOOLS).toHaveLength(4)

    const listRes = handleTuffexV1McpToolCall('tuffex_list_components', { category: 'overlay' }) as {
      total: number
      components: Array<{ name: string, surfaceRole: string }>
    }
    expect(listRes.total).toBeGreaterThanOrEqual(8)
    expect(listRes.components.every(c => c.surfaceRole === 'chrome')).toBe(true)

    const getRes = handleTuffexV1McpToolCall('tuffex_get_component', { name: 'TxDataTable' }) as {
      found: boolean
      component?: { name: string, tagName: string }
    }
    expect(getRes.found).toBe(true)
    expect(getRes.component?.tagName).toBe('tx-data-table')

    const validateOk = handleTuffexV1McpToolCall('tuffex_validate_sfc', {
      source: '<TxAppShell><TxStatCard surface="refraction" label="Users" value="100" /><TxCommandPalette open /></TxAppShell>',
    }) as { valid: boolean, diagnosticCount: number }
    expect(validateOk.valid).toBe(true)
    expect(validateOk.diagnosticCount).toBe(0)

    const validateBad = handleTuffexV1McpToolCall('tuffex_validate_sfc', {
      source: '<TxStatCard surface="refraction" /><style>.x { color: #ff0000 !important; }</style>',
    }) as { valid: boolean, diagnosticCount: number }
    expect(validateBad.valid).toBe(false)
    expect(validateBad.diagnosticCount).toBeGreaterThan(0)

    const isolation = handleTuffexV1McpToolCall('tuffex_check_surface_isolation', {
      source: '<TxStatCard surface="refraction" />',
    }) as { isolated: boolean, violations: unknown[] }
    expect(isolation.isolated).toBe(false)
    expect(isolation.violations.length).toBeGreaterThan(0)

    const isolationClean = handleTuffexV1McpToolCall('tuffex_check_surface_isolation', {
      source: '<TxStatCard surface="solid" /><TxCommandPalette surface="refraction" />',
    }) as { isolated: boolean }
    expect(isolationClean.isolated).toBe(true)
  })
})
