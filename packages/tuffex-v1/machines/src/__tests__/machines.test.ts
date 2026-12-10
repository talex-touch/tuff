import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  connectButton,
  connectCard,
  connectDialog,
  connectField,
  connectInput,
  connectSelect,
  connectSwitch,
  connectTabs,
  handleDialogKeyDown,
  handleSelectKeyDown,
  handleSwitchKeyDown,
  handleTabsKeyDown,
  isStandardSchema,
  resolveSurface,
  TX_V1_COMPONENT_META,
  validateStandardSchema,
} from '../index.js'

describe('@talex-touch/tuffex-v1-machines', () => {
  it('defaults surface to solid and enforces chrome/content structural isolation', () => {
    expect(resolveSurface(undefined, 'content', undefined)).toBe('solid')
    expect(resolveSurface(undefined, 'chrome', undefined, 'elevated')).toBe('elevated')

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

  it('registers all 16 phase-1 component metadata entries', () => {
    expect(TX_V1_COMPONENT_META).toHaveLength(16)
  })
})
