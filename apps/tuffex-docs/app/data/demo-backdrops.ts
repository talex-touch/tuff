export type DemoBackdropId = 'sonoma' | 'ventura' | 'sky' | 'aurora' | 'plain'

export interface DemoBackdropPreset {
  id: DemoBackdropId
  /** Relative path under `public/`, or `null` for the theme-aware plain studio canvas. */
  imagePath: string | null
  /** Fallback background fill shown before the WebP image decodes (or permanently for `plain`). */
  fallbackColor: string
  /** Miniature swatch preview gradient shown in the stage switcher pill. */
  swatch: string
  /** True when the wallpaper is rich/dark enough that stage chrome text should render light. */
  darkChrome: boolean
  label: {
    zh: string
    en: string
  }
}

export const DEMO_BACKDROP_IDS: readonly DemoBackdropId[] = [
  'sonoma',
  'ventura',
  'sky',
  'aurora',
  'plain',
] as const

export const DEMO_BACKDROP_PRESETS: Record<DemoBackdropId, DemoBackdropPreset> = {
  sonoma: {
    id: 'sonoma',
    imagePath: 'demo-backdrops/sonoma.webp',
    fallbackColor: '#1f4b6e',
    swatch: 'linear-gradient(135deg, #25589c 0%, #37a98a 100%)',
    darkChrome: true,
    label: { zh: '碧浪壁纸', en: 'Sonoma' },
  },
  ventura: {
    id: 'ventura',
    imagePath: 'demo-backdrops/ventura.webp',
    fallbackColor: '#3b4a9a',
    swatch: 'linear-gradient(135deg, #f07d52 0%, #4158b8 100%)',
    darkChrome: true,
    label: { zh: '晚霞壁纸', en: 'Ventura' },
  },
  sky: {
    id: 'sky',
    imagePath: 'demo-backdrops/sky.webp',
    fallbackColor: '#dceeff',
    swatch: 'linear-gradient(135deg, #a8dcff 0%, #dcd2ff 100%)',
    darkChrome: false,
    label: { zh: '晴空壁纸', en: 'Sky' },
  },
  aurora: {
    id: 'aurora',
    imagePath: 'demo-backdrops/aurora.webp',
    fallbackColor: '#0c1228',
    swatch: 'linear-gradient(135deg, #0d1530 0%, #38bdf8 55%, #a855f7 100%)',
    darkChrome: true,
    label: { zh: '极光暗幕', en: 'Aurora' },
  },
  plain: {
    id: 'plain',
    imagePath: null,
    fallbackColor: 'var(--tx-fill-color-lighter, #fafafa)',
    swatch: 'linear-gradient(135deg, #f3f4f6 0%, #cbd5e1 100%)',
    darkChrome: false,
    label: { zh: '纯色画布', en: 'Studio' },
  },
}

export function resolveDemoBackdropUrl(baseURL: string, imagePath: string | null): string | null {
  if (!imagePath)
    return null
  const normalizedBase = baseURL.endsWith('/') ? baseURL : `${baseURL}/`
  const normalizedPath = imagePath.replace(/^\/+/, '')
  return `${normalizedBase}${normalizedPath}`
}
