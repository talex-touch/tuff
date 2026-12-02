// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyPluginViewThemeToDocument,
  buildPluginViewThemePreloadCss,
  PLUGIN_VIEW_THEME_STYLE_ID,
  resolvePluginViewThemeState,
  sanitizePluginViewCssColor
} from './plugin-view-theme'

describe('plugin-view-theme', () => {
  beforeEach(() => {
    document.documentElement.className = ''
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.style.cssText = ''
    document.getElementById(PLUGIN_VIEW_THEME_STYLE_ID)?.remove()
  })

  it('resolves explicit dark, auto system dark fallback, and safe primary color', () => {
    expect(resolvePluginViewThemeState({ dark: true }, false)).toEqual({
      dark: true,
      blur: false,
      coloring: false,
      primaryColor: undefined
    })

    expect(
      resolvePluginViewThemeState(
        { theme: { style: { auto: true, dark: false }, palette: { primary: '#3b82f6' } } },
        true
      )
    ).toEqual({
      dark: true,
      blur: false,
      coloring: false,
      primaryColor: '#3b82f6'
    })

    expect(sanitizePluginViewCssColor('red; background:url(javascript:alert(1))')).toBeUndefined()
    expect(sanitizePluginViewCssColor('rgb(59, 130, 246)')).toBe('rgb(59, 130, 246)')
  })

  it('injects --tuff-* CSS tokens and syncs html.dark / html.light without flicker', () => {
    applyPluginViewThemeToDocument(document, {
      dark: true,
      blur: true,
      coloring: false,
      primaryColor: '#6366f1'
    })

    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.classList.contains('light')).toBe(false)
    expect(document.documentElement.classList.contains('touch-blur')).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(document.documentElement.style.getPropertyValue('--tuff-color-primary')).toBe('#6366f1')

    const styleEl = document.getElementById(PLUGIN_VIEW_THEME_STYLE_ID)
    expect(styleEl).not.toBeNull()
    expect(styleEl?.textContent).toContain('--tuff-bg-color: #141414;')
    expect(styleEl?.textContent).toContain('--tuff-color-primary: #6366f1;')

    // Switching back to light flips classes cleanly without duplicating <style>
    applyPluginViewThemeToDocument(document, {
      dark: false,
      blur: false,
      coloring: false
    })
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.querySelectorAll(`#${PLUGIN_VIEW_THEME_STYLE_ID}`)).toHaveLength(1)
    expect(buildPluginViewThemePreloadCss('#10b981')).toContain('--tuff-color-primary: #10b981;')
  })
})
