import { describe, expect, it } from 'vitest'
import { presetTuffex, TX_UNOCSS_SEMANTIC_TOKENS } from '../unocss-preset'

const REQUIRED_UTILITIES: Record<string, Record<string, string>> = {
  'bg-tx-canvas': { 'background-color': 'var(--tx-bg-color-page)' },
  'bg-tx-base': { 'background-color': 'var(--tx-bg-color)' },
  'bg-tx-elevated': { 'background-color': 'var(--tx-bg-color-overlay)' },
  'bg-tx-recessed': { 'background-color': 'var(--tx-fill-color-lighter)' },
  'bg-tx-tint': { 'background-color': 'var(--tx-fill-color-light)' },
  'text-tx-primary': { color: 'var(--tx-text-color-primary)' },
  'text-tx-regular': { color: 'var(--tx-text-color-regular)' },
  'text-tx-subtle': { color: 'var(--tx-text-color-secondary)' },
  'text-tx-muted': { color: 'var(--tx-text-color-placeholder)' },
  'text-tx-danger': { color: 'var(--tx-color-danger)' },
  'text-tx-success': { color: 'var(--tx-color-success)' },
  'text-tx-warning': { color: 'var(--tx-color-warning)' },
  'text-tx-info': { color: 'var(--tx-color-info)' },
  'border-tx-line': { 'border-color': 'var(--tx-border-color-light)' },
  'border-tx-strong': { 'border-color': 'var(--tx-border-color)' },
  'ring-tx-line': { 'box-shadow': 'inset 0 0 0 1px var(--tx-border-color-light)' },
  'ring-tx-focus': { 'box-shadow': 'inset 0 0 0 1.5px var(--tx-color-primary), var(--tx-focus-ring-shadow)' },
}

describe('presetTuffex UnoCSS semantic preset', () => {
  it('generates every required semantic surface, text, border, and ring rule mapped strictly to --tx-* tokens', () => {
    const preset = presetTuffex()
    expect(preset.name).toBe('tuffex')

    const ruleMap = new Map(preset.rules)
    for (const [utility, expectedDecl] of Object.entries(REQUIRED_UTILITIES)) {
      expect(ruleMap.get(utility)).toEqual(expectedDecl)
    }

    // Every generated CSS declaration value must reference --tx-* tokens and never raw hex literals
    for (const [, declarations] of preset.rules) {
      for (const value of Object.values(declarations)) {
        expect(value).toContain('var(--tx-')
        expect(value).not.toMatch(/#[0-9a-f]{3,8}\b/i)
      }
    }
  })

  it('supports custom prefix and exposes semantic theme colors and shortcuts', () => {
    const preset = presetTuffex({ prefix: 'tuff' })
    const ruleMap = new Map(preset.rules)

    expect(ruleMap.get('bg-tuff-base')).toEqual({ 'background-color': 'var(--tx-bg-color)' })
    expect(ruleMap.get('text-tuff-primary')).toEqual({ color: 'var(--tx-text-color-primary)' })
    expect(ruleMap.get('border-tuff-line')).toEqual({ 'border-color': 'var(--tx-border-color-light)' })
    expect(ruleMap.get('ring-tuff-focus')).toEqual({
      'box-shadow': 'inset 0 0 0 1.5px var(--tx-color-primary), var(--tx-focus-ring-shadow)',
    })
    expect(preset.theme.colors.tuff.base).toBe('var(--tx-bg-color)')
    expect(preset.shortcuts['tuff-surface-solid']).toBe('bg-tuff-base ring-tuff-line')
    expect(TX_UNOCSS_SEMANTIC_TOKENS.surface.canvas).toBe('var(--tx-bg-color-page)')
  })
})
