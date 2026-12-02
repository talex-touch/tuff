export const PLUGIN_VIEW_THEME_STYLE_ID = '__tuff_surface_theme_preload__'

export interface ResolvedPluginViewThemeState {
  dark: boolean
  blur: boolean
  coloring: boolean
  primaryColor?: string
}

const SAFE_CSS_COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch)\([0-9a-z.,%\s/+-]+\))$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function sanitizePluginViewCssColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64) return undefined
  return SAFE_CSS_COLOR_RE.test(trimmed) ? trimmed : undefined
}

export function extractPluginViewPrimaryColor(themeStyle: unknown): string | undefined {
  if (!isRecord(themeStyle)) return undefined
  const nestedTheme = isRecord(themeStyle.theme) ? themeStyle.theme : undefined
  const nestedPalette =
    nestedTheme && isRecord(nestedTheme.palette) ? nestedTheme.palette : undefined
  const nestedColors = nestedTheme && isRecord(nestedTheme.colors) ? nestedTheme.colors : undefined
  const rootPalette = isRecord(themeStyle.palette) ? themeStyle.palette : undefined
  const rootColors = isRecord(themeStyle.colors) ? themeStyle.colors : undefined

  const candidates = [
    nestedPalette?.primary,
    nestedColors?.primary,
    nestedTheme?.primaryColor,
    rootPalette?.primary,
    rootColors?.primary,
    themeStyle.primaryColor
  ]

  for (const candidate of candidates) {
    const valid = sanitizePluginViewCssColor(candidate)
    if (valid) return valid
  }
  return undefined
}

export function resolvePluginViewThemeState(
  themeStyle: unknown,
  prefersSystemDark = false
): ResolvedPluginViewThemeState {
  if (!isRecord(themeStyle)) {
    return { dark: Boolean(prefersSystemDark), blur: false, coloring: false }
  }
  const nestedTheme = isRecord(themeStyle.theme) ? themeStyle.theme : undefined
  const nestedStyle = nestedTheme && isRecord(nestedTheme.style) ? nestedTheme.style : undefined

  let dark: boolean
  if (typeof themeStyle.dark === 'boolean') {
    dark = themeStyle.dark
  } else if (nestedStyle?.auto === true) {
    dark = Boolean(prefersSystemDark)
  } else if (typeof nestedStyle?.dark === 'boolean') {
    dark = nestedStyle.dark
  } else {
    dark = false
  }

  return {
    dark,
    blur: themeStyle.blur === true,
    coloring: themeStyle.coloring === true,
    primaryColor: extractPluginViewPrimaryColor(themeStyle)
  }
}

export const PLUGIN_VIEW_BASE_THEME_CSS = `:root,
html.light {
  color-scheme: light;
  --tuff-color-white: #ffffff;
  --tuff-color-black: #000000;
  --tuff-color-primary: #409eff;
  --tuff-color-primary-rgb: 64, 158, 255;
  --tuff-color-primary-light-3: rgb(121, 187, 255);
  --tuff-color-primary-light-5: rgb(160, 207, 255);
  --tuff-color-primary-light-7: rgb(198, 226, 255);
  --tuff-color-primary-light-8: rgb(217, 236, 255);
  --tuff-color-primary-light-9: rgb(236, 245, 255);
  --tuff-color-primary-dark-2: rgb(51, 126, 204);
  --tuff-color-success: #67c23a;
  --tuff-color-warning: #e6a23c;
  --tuff-color-danger: #f56c6c;
  --tuff-color-error: #f56c6c;
  --tuff-color-info: #909399;
  --tuff-bg-color-page: #f2f3f5;
  --tuff-bg-color: #ffffff;
  --tuff-bg-color-overlay: #ffffff;
  --tuff-text-color-primary: #303133;
  --tuff-text-color-regular: #606266;
  --tuff-text-color-secondary: #909399;
  --tuff-text-color-placeholder: #a8abb2;
  --tuff-text-color-disabled: #c0c4cc;
  --tuff-border-color: #dcdfe6;
  --tuff-border-color-light: #e4e7ed;
  --tuff-border-color-lighter: #ebeef5;
  --tuff-border-color-extra-light: #f2f6fc;
  --tuff-border-color-dark: #d4d7de;
  --tuff-border-color-darker: #cdd0d6;
  --tuff-fill-color: #f0f2f5;
  --tuff-fill-color-light: #f5f7fa;
  --tuff-fill-color-lighter: #fafafa;
  --tuff-fill-color-extra-light: #fafcff;
  --tuff-fill-color-dark: #ebedf0;
  --tuff-fill-color-darker: #e6e8eb;
  --tuff-fill-color-blank: #ffffff;
  --tuff-disabled-bg-color: var(--tuff-fill-color-light);
  --tuff-disabled-text-color: var(--tuff-text-color-placeholder);
  --tuff-disabled-border-color: var(--tuff-border-color-light);
  --tuff-overlay-color: rgba(0, 0, 0, 0.8);
  --tuff-overlay-color-light: rgba(0, 0, 0, 0.7);
  --tuff-overlay-color-lighter: rgba(0, 0, 0, 0.5);
  --tuff-mask-color: rgba(255, 255, 255, 0.9);
  --tuff-mask-color-extra-light: rgba(255, 255, 255, 0.3);
}

html.dark {
  color-scheme: dark;
  --tuff-color-primary: #409eff;
  --tuff-color-primary-rgb: 64, 158, 255;
  --tuff-color-primary-light-3: rgb(51, 117, 185);
  --tuff-color-primary-light-5: rgb(42, 89, 138);
  --tuff-color-primary-light-7: rgb(33, 61, 91);
  --tuff-color-primary-light-8: rgb(29, 48, 67);
  --tuff-color-primary-light-9: rgb(24, 34, 43);
  --tuff-color-primary-dark-2: rgb(102, 177, 255);
  --tuff-color-success: #67c23a;
  --tuff-color-warning: #e6a23c;
  --tuff-color-danger: #f56c6c;
  --tuff-color-error: #f56c6c;
  --tuff-color-info: #909399;
  --tuff-bg-color-page: #0a0a0a;
  --tuff-bg-color: #141414;
  --tuff-bg-color-overlay: #1d1e1f;
  --tuff-text-color-primary: #e5eaf3;
  --tuff-text-color-regular: #cfd3dc;
  --tuff-text-color-secondary: #a3a6ad;
  --tuff-text-color-placeholder: #8d9095;
  --tuff-text-color-disabled: #6c6e72;
  --tuff-border-color-darker: #636466;
  --tuff-border-color-dark: #58585b;
  --tuff-border-color: #4c4d4f;
  --tuff-border-color-light: #414243;
  --tuff-border-color-lighter: #363637;
  --tuff-border-color-extra-light: #2b2b2c;
  --tuff-fill-color-darker: #424243;
  --tuff-fill-color-dark: #39393a;
  --tuff-fill-color: #303030;
  --tuff-fill-color-light: #262727;
  --tuff-fill-color-lighter: #1d1d1d;
  --tuff-fill-color-extra-light: #191919;
  --tuff-fill-color-blank: transparent;
  --tuff-disabled-bg-color: var(--tuff-fill-color-light);
  --tuff-disabled-text-color: var(--tuff-text-color-placeholder);
  --tuff-disabled-border-color: var(--tuff-border-color-light);
  --tuff-overlay-color: rgba(0, 0, 0, 0.8);
  --tuff-overlay-color-light: rgba(0, 0, 0, 0.7);
  --tuff-overlay-color-lighter: rgba(0, 0, 0, 0.5);
  --tuff-mask-color: rgba(0, 0, 0, 0.8);
  --tuff-mask-color-extra-light: rgba(0, 0, 0, 0.3);
}
`

export function buildPluginViewThemePreloadCss(primaryColor?: string): string {
  const safePrimary = sanitizePluginViewCssColor(primaryColor)
  if (!safePrimary) return PLUGIN_VIEW_BASE_THEME_CSS
  return `${PLUGIN_VIEW_BASE_THEME_CSS}
:root, html.light, html.dark {
  --tuff-color-primary: ${safePrimary};
}
`
}

export function applyPluginViewThemeToDocument(
  doc: Document,
  state: ResolvedPluginViewThemeState
): void {
  const root = doc.documentElement
  if (!root) return

  const mode = state.dark ? 'dark' : 'light'
  root.classList.toggle('dark', state.dark)
  root.classList.toggle('light', !state.dark)
  root.classList.toggle('touch-blur', state.blur)
  root.classList.toggle('coloring', state.coloring)
  root.dataset.theme = mode
  root.style.colorScheme = mode

  if (state.primaryColor) {
    root.style.setProperty('--tuff-color-primary', state.primaryColor)
  }

  let styleEl = doc.getElementById(PLUGIN_VIEW_THEME_STYLE_ID) as HTMLStyleElement | null
  if (!styleEl) {
    styleEl = doc.createElement('style')
    styleEl.id = PLUGIN_VIEW_THEME_STYLE_ID
    ;(doc.head || root).prepend(styleEl)
  }
  const nextCss = buildPluginViewThemePreloadCss(state.primaryColor)
  if (styleEl.textContent !== nextCss) {
    styleEl.textContent = nextCss
  }
}
