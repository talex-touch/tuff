import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  applyPinInputChar,
  buildTuffexV1Registry,
  connectAccordion,
  connectAlert,
  connectAppShell,
  connectAvatar,
  connectBadge,
  connectBreadcrumb,
  connectButton,
  connectCard,
  connectCheckbox,
  connectDialog,
  connectDivider,
  connectDrawer,
  connectField,
  connectForm,
  connectInput,
  connectPinInput,
  connectPopover,
  connectProgress,
  connectRadioGroup,
  connectSelect,
  connectSkeleton,
  connectSlider,
  connectSpinner,
  connectSwitch,
  connectTabs,
  connectTag,
  connectTextarea,
  connectTooltip,
  handleAccordionKeyDown,
  handleCheckboxKeyDown,
  handleDialogKeyDown,
  handleDrawerKeyDown,
  handlePinInputKeyDown,
  handlePopoverKeyDown,
  handleRadioGroupKeyDown,
  handleSelectKeyDown,
  handleSliderKeyDown,
  handleSwitchKeyDown,
  handleTabsKeyDown,
  handleTooltipKeyDown,
  handleTuffexV1McpToolCall,
  isStandardSchema,
  resolveSurface,
  toggleAccordionValue,
  TUFFEX_V1_MCP_TOOLS,
  TX_V1_COMPONENT_META,
  TX_V1_PHASE1_COMPONENT_META,
  validateStandardSchema,
  validateTuffexV1Markup,
} from '../index.js'

describe('@talex-touch/tuffex-v1-machines', () => {
  it('defaults surface to refraction everywhere and supports opt-in chrome/content isolation or solid mode', () => {
    expect(resolveSurface(undefined, 'content', undefined)).toBe('refraction')
    expect(resolveSurface(undefined, 'chrome', undefined, 'elevated')).toBe('refraction')
    expect(connectCard({}).resolvedSurface).toBe('refraction')
    expect(connectSelect({ open: true, highlightedIndex: 0, options: [] }).resolvedSurface).toBe('refraction')
    expect(connectDialog({ open: true }).resolvedSurface).toBe('refraction')

    // Explicit mode="solid" restores fallback surfaces
    const solidProvider = { mode: 'solid', scope: 'all' } as const
    expect(resolveSurface(undefined, 'content', solidProvider)).toBe('solid')
    expect(resolveSurface(undefined, 'chrome', solidProvider, 'elevated')).toBe('elevated')

    // Provider with scope="chrome" upgrades ONLY chrome (Dialog/Select), never content (Card)
    const provider = { mode: 'refraction', scope: 'chrome' } as const
    expect(connectCard({}, provider).resolvedSurface).toBe('solid')
    expect(connectSelect({ open: true, highlightedIndex: 0, options: [] }, provider).resolvedSurface).toBe('refraction')
    expect(connectDialog({ open: true }, provider).resolvedSurface).toBe('refraction')

    // Explicit per-component override wins
    expect(connectCard({ surface: 'recessed' }, provider).resolvedSurface).toBe('recessed')
    expect(connectDialog({ open: true, surface: 'solid' }, provider).resolvedSurface).toBe('solid')
  })

  it('connects button states with strict aria-busy / aria-disabled semantics', () => {
    const idle = connectButton()
    expect(idle.rootProps['data-variant']).toBe('solid')
    expect(idle.rootProps['data-state']).toBe('idle')
    expect(idle.rootProps['aria-busy']).toBeUndefined()

    const loading = connectButton({ loading: true, tone: 'primary' })
    expect(loading.rootProps['data-state']).toBe('loading')
    expect(loading.rootProps['aria-busy']).toBe('true')
    expect(loading.rootProps['aria-disabled']).toBe('true')
    expect(loading.rootProps.disabled).toBe(true)
  })

  it('connects field & input accessibility wiring cleanly', () => {
    const field = connectField({ id: 'api-key', layout: 'setting-row', hasHint: true, error: 'Required' })
    expect(field.validation).toBe('error')
    expect(field.describedBy).toBe('api-key-hint api-key-error')
    const input = connectInput({ id: field.ids.controlId, validation: field.validation, describedBy: field.describedBy })
    expect(input.controlProps['aria-invalid']).toBe('true')
    expect(input.controlProps['aria-describedby']).toBe('api-key-hint api-key-error')
  })

  it('handles switch, tabs, select, and dialog keyboard transitions deterministically', () => {
    expect(connectSwitch({ checked: true }).rootProps['aria-checked']).toBe('true')
    expect(handleSwitchKeyDown(' ', { checked: false })).toEqual({ toggled: true, nextChecked: true })
    expect(handleSwitchKeyDown('Enter', { checked: true, disabled: true })).toEqual({ toggled: false, nextChecked: true })

    const tabItems = [
      { value: 'general', label: 'General' },
      { value: 'disabled', label: 'Disabled', disabled: true },
      { value: 'security', label: 'Security' },
    ] as const
    const tabs = connectTabs({ id: 'prefs', value: 'general', items: tabItems })
    expect(tabs.getTriggerProps(tabItems[0])['aria-selected']).toBe('true')
    expect(tabs.getPanelProps(tabItems[2]).hidden).toBe(true)
    expect(handleTabsKeyDown('ArrowRight', tabItems, 'general')).toBe('security')
    expect(handleTabsKeyDown('ArrowLeft', tabItems, 'general')).toBe('security')
    expect(handleTabsKeyDown('End', tabItems, 'general')).toBe('security')
    expect(handleTabsKeyDown('Home', tabItems, 'security')).toBe('general')

    const options = [
      { value: 'solid', label: 'Solid' },
      { value: 'disabled', label: 'Disabled', disabled: true },
      { value: 'refraction', label: 'Refraction' },
    ] as const
    const opened = handleSelectKeyDown('ArrowDown', { open: false, highlightedIndex: -1 }, options)
    expect(opened).toEqual({ open: true, highlightedIndex: 0, handled: true })
    const moved = handleSelectKeyDown('ArrowDown', { open: true, highlightedIndex: 0 }, options)
    expect(moved).toEqual({ open: true, highlightedIndex: 2, handled: true })
    const chosen = handleSelectKeyDown('Enter', { open: true, highlightedIndex: 2 }, options)
    expect(chosen.selectedValue).toBe('refraction')
    expect(chosen.open).toBe(false)

    expect(handleDialogKeyDown('Escape', true).shouldClose).toBe(true)
    expect(handleDialogKeyDown('Escape', false).shouldClose).toBe(false)
  })

  it('validates real Zod v4 schemas through zero-dep Standard Schema v1', async () => {
    const schema = z.object({
      endpoint: z.string().url('Invalid URL'),
      retries: z.number().int().min(1, 'At least 1 retry'),
    })
    expect(isStandardSchema(schema)).toBe(true)

    const bad = await validateStandardSchema(schema, { endpoint: 'not-a-url', retries: 0 })
    expect(bad.ok).toBe(false)
    expect(bad.fieldErrors.endpoint).toBe('Invalid URL')
    expect(bad.fieldErrors.retries).toBe('At least 1 retry')

    const good = await validateStandardSchema(schema, { endpoint: 'https://tuffex.tagzxia.com', retries: 3 })
    expect(good.ok).toBe(true)
    if (good.ok)
      expect(good.value.retries).toBe(3)
  })

  it('registers all 64 core component metadata entries and serves MCP tools', () => {
    expect(TX_V1_PHASE1_COMPONENT_META).toHaveLength(16)
    expect(TX_V1_COMPONENT_META).toHaveLength(64)
    const registry = buildTuffexV1Registry()
    expect(registry.count).toBe(64)
    expect(registry.enums.surface).toContain('solid')
    expect(registry.components.map(c => c.name)).toContain('TxPinInput')
    expect(registry.components.map(c => c.name)).toContain('TxAppShell')
    expect(registry.components.map(c => c.name)).toContain('TxDataTable')
    expect(registry.components.map(c => c.name)).toContain('TxCommandPalette')
    expect(registry.components.map(c => c.name)).toContain('TxSplitter')

    // Zero-dependency MCP tool server contract
    expect(TUFFEX_V1_MCP_TOOLS.map(t => t.name)).toEqual([
      'tuffex_list_components',
      'tuffex_get_component',
      'tuffex_validate_sfc',
      'tuffex_check_surface_isolation',
    ])
    const chromeList = handleTuffexV1McpToolCall('tuffex_list_components', { surfaceRole: 'chrome' })
    expect(Number(chromeList.total)).toBeGreaterThanOrEqual(10)
    const cmdMeta = handleTuffexV1McpToolCall('tuffex_get_component', { name: 'tx-command-palette' })
    expect(cmdMeta.found).toBe(true)
    const iso = handleTuffexV1McpToolCall('tuffex_check_surface_isolation', {
      source: '<TxStatCard surface="refraction" />',
    })
    expect(iso.isolated).toBe(false)
  })

  it('handles Phase 2 form, display, overlay machines and chrome/content surface isolation', () => {
    const provider = { mode: 'refraction', scope: 'chrome' } as const

    // Forms
    expect(connectTextarea({ validation: 'error', rows: 4 }).controlProps['aria-invalid']).toBe('true')
    expect(connectCheckbox({ checked: 'indeterminate' }).controlProps['aria-checked']).toBe('mixed')
    expect(handleCheckboxKeyDown(' ', { checked: 'indeterminate' })).toEqual({ toggled: true, nextChecked: true })

    const radios = [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B', disabled: true },
      { value: 'c', label: 'C' },
    ] as const
    expect(connectRadioGroup({ items: radios, value: 'a' }).getItemProps(radios[0])['aria-checked']).toBe('true')
    expect(handleRadioGroupKeyDown('ArrowRight', radios, 'a')).toBe('c')

    expect(connectSlider({ value: 50, min: 0, max: 100 }).thumbProps['aria-valuenow']).toBe(50)
    expect(handleSliderKeyDown('PageUp', { value: 50, min: 0, max: 100, step: 2 }).nextValue).toBe(70)
    expect(handleSliderKeyDown('End', { value: 50, min: 0, max: 100 }).nextValue).toBe(100)

    const pin = connectPinInput({ length: 4, value: '12' })
    expect(pin.cells).toEqual(['1', '2', '', ''])
    expect(applyPinInputChar('', 0, '4829', 4)).toEqual({ nextValue: '4829', nextFocusIndex: 3, completed: true })
    expect(handlePinInputKeyDown('Backspace', 2, '12', 4)).toEqual({ handled: true, nextValue: '1', nextFocusIndex: 1 })
    expect(connectForm().rootProps.novalidate).toBe(true)

    // Display & Layout
    expect(connectBadge({ tone: 'success', dot: true }).rootProps['data-tone']).toBe('success')
    expect(connectTag({ removable: true }).closeProps['aria-label']).toBe('Remove')
    expect(connectAlert({ tone: 'danger' }).rootProps.role).toBe('alert')
    expect(connectAlert({ tone: 'info' }).rootProps.role).toBe('status')
    expect(connectProgress({ value: 40, max: 80 }).percent).toBe(50)
    expect(connectSpinner({ ariaLabel: 'Syncing' }).rootProps['aria-label']).toBe('Syncing')
    expect(connectSkeleton({ shape: 'circle' }).rootProps['aria-hidden']).toBe('true')
    expect(connectAvatar({ name: 'Talex Dream' }).initials).toBe('TD')
    expect(connectDivider({ orientation: 'vertical' }).rootProps['aria-orientation']).toBe('vertical')
    expect(connectAppShell({ sidebarCollapsed: true, hasAside: true }).rootProps['data-sidebar-collapsed']).toBe('true')

    // Navigation & Chrome Overlays
    const accItems = [
      { value: 's1', title: 'One' },
      { value: 's2', title: 'Two', disabled: true },
      { value: 's3', title: 'Three' },
    ] as const
    expect(connectAccordion({ items: accItems, value: ['s1'] }).getTriggerProps(accItems[0])['aria-expanded']).toBe('true')
    expect(toggleAccordionValue(['s1'], 's3', { multiple: false })).toEqual(['s3'])
    expect(toggleAccordionValue(['s1'], 's3', { multiple: true })).toEqual(['s1', 's3'])
    expect(handleAccordionKeyDown('ArrowDown', accItems, 's1')).toBe('s3')

    const crumbs = [{ label: 'Home', href: '/' }, { label: 'Settings' }] as const
    expect(connectBreadcrumb({ items: crumbs }).getLinkProps(crumbs[1], 1)['aria-current']).toBe('page')

    // Chrome overlays upgrade under scope="chrome"
    expect(connectDrawer({ open: true }, provider).resolvedSurface).toBe('refraction')
    expect(connectPopover({ open: true }, provider).resolvedSurface).toBe('refraction')
    expect(connectTooltip({ open: true }, provider).resolvedSurface).toBe('refraction')
    expect(handleDrawerKeyDown('Escape', true).shouldClose).toBe(true)
    expect(handlePopoverKeyDown('Escape', true).shouldClose).toBe(true)
    expect(handleTooltipKeyDown('Escape', true).shouldClose).toBe(true)
  })

  it('validates TuffEx 1.0 markup with zero-dependency AI guardrail rules', () => {
    const clean = validateTuffexV1Markup('<TxPage><TxCard surface="refraction"><TxButton tone="primary" size="md">Save</TxButton></TxCard></TxPage>')
    expect(clean.valid).toBe(true)
    expect(clean.diagnostics).toEqual([])

    const dirty = validateTuffexV1Markup('<TxCard surface="refraction" tone="magenta"><style>.x{color:#409eff}</style></TxCard>')
    expect(dirty.valid).toBe(false)
    expect(dirty.diagnostics.map(d => d.rule)).toEqual([
      'no-style-block',
      'no-hardcoded-hex',
      'invalid-enum-value',
    ])

    // Opt-in strict scope="chrome" audit still detects refraction on content components
    const strictIso = validateTuffexV1Markup('<TxCard surface="refraction" />', [], {
      enforceChromeOnlyRefraction: true,
    })
    expect(strictIso.valid).toBe(true)
    expect(strictIso.diagnostics.map(d => d.rule)).toEqual(['chrome-only-refraction'])
  })
})
