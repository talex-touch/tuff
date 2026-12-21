import { describe, expect, it, vi } from 'vitest'
import {
  IntelligenceUiThemeService,
  sanitizeCustomThemeCss,
  THEME_MAX_CUSTOM_CSS_BYTES,
  THEME_MAX_CUSTOM_THEMES,
  type ThemeChangedEvent
} from './theme-service'

describe('theme-service', () => {
  it('sanitizeCustomThemeCss accepts clean CSS and rejects unsafe constructs and >100KB payloads', () => {
    const ok = sanitizeCustomThemeCss(':root { --shell-radius-md: 8px; }')
    expect(ok.ok).toBe(true)
    expect(ok.css).toBe(':root { --shell-radius-md: 8px; }')

    expect(sanitizeCustomThemeCss('@import url("evil.css");').ok).toBe(false)
    expect(sanitizeCustomThemeCss('@\\69 mport "evil.css";').ok).toBe(false)
    expect(sanitizeCustomThemeCss('body { width: expression(alert(1)); }').ok).toBe(false)
    expect(sanitizeCustomThemeCss('a { background: url(javascript:alert(1)); }').ok).toBe(false)
    expect(sanitizeCustomThemeCss('a { background: url(https://evil.test/x.png); }').ok).toBe(false)
    expect(sanitizeCustomThemeCss('body {} </style><script>alert(1)</script>').ok).toBe(false)
    expect(sanitizeCustomThemeCss('a { color: red; }\x00').ok).toBe(false)
    expect(sanitizeCustomThemeCss('a'.repeat(THEME_MAX_CUSTOM_CSS_BYTES + 1)).ok).toBe(false)
  })

  it('readTheme returns all 4 built-in packs, guide, active CSS, and handles requested themeId', () => {
    const service = new IntelligenceUiThemeService()
    const read = service.readTheme()

    expect(read.ok).toBe(true)
    expect(read.activeThemeId).toBe('tds-apple-neutral')
    expect(read.appearance).toBe('system')
    expect(read.themes).toHaveLength(4)
    expect(read.themes.every((t) => t.builtIn)).toBe(true)
    expect(read.activeCss).toContain('--shell-bg')
    expect(read.guide.colorRoles.primary?.cssVar).toBe('--shell-primary')
    expect(read.guide.contrastRules.length).toBeGreaterThan(0)

    const detail = service.readTheme({ themeId: 'tds-obsidian-cobalt' })
    expect(detail.ok).toBe(true)
    expect(detail.requestedTheme?.id).toBe('tds-obsidian-cobalt')
    expect(detail.requestedTheme?.exportedCss).toContain('#12141a')

    const missing = service.readTheme({ themeId: 'does-not-exist' })
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('THEME_NOT_FOUND')
  })

  it('setTheme publishes WCAG-compliant custom themes, rejects low-contrast or built-in overrides, and supports rollback + broadcast', () => {
    const service = new IntelligenceUiThemeService()
    const events: ThemeChangedEvent[] = []
    const unsub = service.onThemeChanged((ev) => events.push(ev))

    // Register a throwing listener to verify subscriber isolation
    service.onThemeChanged(() => {
      throw new Error('subscriber bug')
    })

    // Rejects low-contrast dark theme (dark gray text on dark background)
    const lowContrast = service.setTheme({
      themeId: 'bad-contrast',
      theme: {
        name: 'Low Contrast',
        appearance: 'dark',
        colors: {
          background: '#141414',
          foreground: '#222222'
        }
      }
    })
    expect(lowContrast.ok).toBe(false)
    expect(lowContrast.errorCode).toBe('THEME_VALIDATION_FAILED')
    expect(lowContrast.contrastReport?.passed).toBe(false)

    // Rejects overwriting built-in ID
    const overwriteBuiltin = service.setTheme({
      themeId: 'tds-apple-neutral',
      theme: {
        name: 'Hijack',
        appearance: 'dark'
      }
    })
    expect(overwriteBuiltin.ok).toBe(false)
    expect(overwriteBuiltin.errorCode).toBe('THEME_BUILTIN_IMMUTABLE')

    // Rejects unsafe custom CSS
    const badCss = service.setTheme({
      themeId: 'xss-theme',
      theme: {
        name: 'XSS',
        appearance: 'dark',
        css: '</style><script>alert(1)</script>'
      }
    })
    expect(badCss.ok).toBe(false)
    expect(badCss.errorCode).toBe('THEME_CSS_REJECTED')

    // Publishes valid high-contrast custom theme
    const published = service.setTheme({
      themeId: 'midnight-violet',
      appearance: 'dark',
      theme: {
        name: 'Midnight Violet',
        appearance: 'dark',
        canvas: '#121118',
        accent: '#a78bfa',
        colors: {
          surface: '#1b1924',
          foreground: '#f5f3ff',
          textRegular: '#ddd6fe',
          primaryForeground: '#120829'
        },
        css: '[data-surface="home"] { letter-spacing: 0.01em; }'
      }
    })
    expect(published.ok).toBe(true)
    expect(published.activeThemeId).toBe('midnight-violet')
    expect(published.appearance).toBe('dark')
    expect(published.exportedCss).toContain('#121118')
    expect(published.exportedCss).toContain('letter-spacing: 0.01em;')
    expect(published.contrastReport?.passed).toBe(true)
    expect(events).toHaveLength(1)
    expect(events[0]!.reason).toBe('set')

    // Switch to built-in paper-ink light
    const switched = service.setTheme({ themeId: 'tds-paper-ink', appearance: 'light' })
    expect(switched.ok).toBe(true)
    expect(switched.activeThemeId).toBe('tds-paper-ink')
    expect(events).toHaveLength(2)

    // Rollback step 1 -> returns to midnight-violet dark
    const rb1 = service.rollbackTheme()
    expect(rb1.ok).toBe(true)
    expect(rb1.activeThemeId).toBe('midnight-violet')
    expect(rb1.appearance).toBe('dark')
    expect(events[2]!.reason).toBe('rollback')

    // Rollback step 2 -> returns to initial tds-apple-neutral system (and removes custom theme)
    const rb2 = service.rollbackTheme()
    expect(rb2.ok).toBe(true)
    expect(rb2.activeThemeId).toBe('tds-apple-neutral')
    expect(rb2.appearance).toBe('system')
    expect(service.readTheme({ themeId: 'midnight-violet' }).ok).toBe(false)

    // Rollback step 3 -> empty stack error
    const rb3 = service.rollbackTheme()
    expect(rb3.ok).toBe(false)
    expect(rb3.errorCode).toBe('THEME_ROLLBACK_EMPTY')

    unsub()
  })

  it('enforces max custom theme limit (24)', () => {
    const service = new IntelligenceUiThemeService()
    for (let i = 0; i < THEME_MAX_CUSTOM_THEMES; i += 1) {
      const res = service.setTheme({
        themeId: `custom-theme-${i}`,
        theme: { name: `Custom ${i}`, appearance: 'dark' }
      })
      expect(res.ok).toBe(true)
    }

    const overflow = service.setTheme({
      themeId: 'custom-theme-overflow',
      theme: { name: 'Overflow', appearance: 'dark' }
    })
    expect(overflow.ok).toBe(false)
    expect(overflow.errorCode).toBe('THEME_LIMIT_REACHED')
    vi.restoreAllMocks()
  })

  it('blocks CSS Level 3 non-hex backslash escape bypasses in custom theme CSS (Pass 3)', () => {
    const service = new IntelligenceUiThemeService()
    const escapedImport = service.setTheme({
      themeId: 'escaped-import',
      theme: {
        name: 'Escaped Import',
        appearance: 'dark',
        css: '@\\import "https://evil.example/leak.css";'
      }
    })
    expect(escapedImport.ok).toBe(false)
    expect(escapedImport.errorCode).toBe('THEME_CSS_REJECTED')

    const escapedUrl = service.setTheme({
      themeId: 'escaped-url',
      theme: {
        name: 'Escaped URL',
        appearance: 'dark',
        css: '.x { background: u\\rl(https://evil.example/pixel.png); }'
      }
    })
    expect(escapedUrl.ok).toBe(false)
    expect(escapedUrl.errorCode).toBe('THEME_CSS_REJECTED')
  })
})
