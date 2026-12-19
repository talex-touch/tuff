import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { verifyPackagedCoreBoxStyles } from '../../../../scripts/verify-corebox-packaged-styles.mjs'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const CORE_APP_ROOT = path.resolve(DIR, '../../../..')
const RENDERER_SRC = path.resolve(DIR, '..')

describe('CoreBox packaged styles & UnoCSS SSOT contract', () => {
  it('shares UnoCSS SSOT config, mounts tuffexOnDemandStylePlugin, builds Icon Atlas, and drops shims', () => {
    const configSource = readFileSync(path.join(CORE_APP_ROOT, 'electron.vite.config.ts'), 'utf8')
    expect(configSource).toContain("import { createCoreBoxUnoConfig } from './uno.config'")
    expect(configSource).toContain(
      "import { buildIconAtlas } from './scripts/build-icon-atlas.mjs'"
    )
    expect(configSource).toContain('buildIconAtlasPlugin()')

    const coreboxPluginStart = configSource.indexOf('function buildCoreBoxEntryPlugin')
    const coreboxPluginEnd = configSource.indexOf('export default defineConfig')
    expect(coreboxPluginStart).toBeGreaterThan(-1)
    expect(coreboxPluginEnd).toBeGreaterThan(coreboxPluginStart)

    const coreboxSection = configSource.slice(coreboxPluginStart, coreboxPluginEnd)
    expect(coreboxSection).toContain('Unocss(createCoreBoxUnoConfig())')
    expect(coreboxSection).not.toContain('content:')
    expect(coreboxSection).not.toContain('renderIconifyExtraCss')
    expect(coreboxSection).not.toContain('extra-icons-loader')
    expect(coreboxSection).toContain(
      'tuffexOnDemandStylePlugin({ enabled: options.useTuffexDist })'
    )
    expect(coreboxSection).not.toContain('entries/corebox/ui')
    expect(coreboxSection).not.toContain('coreboxUiDir')
    expect(coreboxSection).toContain("id.includes('type=style')")
    expect(existsSync(path.join(RENDERER_SRC, 'entries/corebox/ui'))).toBe(false)
    expect(existsSync(path.join(RENDERER_SRC, 'entries/corebox/corebox-tokens.scss'))).toBe(false)
    expect(existsSync(path.join(RENDERER_SRC, 'views/box/extra-icons-loader.ts'))).toBe(false)
  })

  it('loads shared base stylesheets, runtime providers, and classGlyph Icon Atlas resolver', () => {
    const entrySource = readFileSync(path.join(RENDERER_SRC, 'entries/corebox/main.ts'), 'utf8')
    expect(entrySource).toContain("import '@talex-touch/tuffex/base.css'")
    expect(entrySource).toContain("import '~/styles/index.scss'")
    expect(entrySource).toContain("import '~/styles/shell-tokens.scss'")
    expect(entrySource).toContain("import '~/styles/accessibility.scss'")
    expect(entrySource).toContain('registerTuffexFxSurface()')
    expect(entrySource).toContain('configureZIndex({ seed: 10000 })')

    const iconConfigSource = readFileSync(
      path.join(RENDERER_SRC, 'modules/tuffex/icon-config.ts'),
      'utf8'
    )
    expect(iconConfigSource).toContain('classGlyph: resolveCoreAppClassGlyph')

    // KaTeX stays main-entry only so CoreBox shares styles/index.scss without shipping KaTeX fonts.
    const indexScss = readFileSync(path.join(RENDERER_SRC, 'styles/index.scss'), 'utf8')
    expect(indexScss).not.toContain('katex')
    const mainEntry = readFileSync(path.join(RENDERER_SRC, 'main.ts'), 'utf8')
    expect(mainEntry).toContain("import 'katex/dist/katex.min.css'")
  })

  it('keeps TxBaseSurface mask and widget-mode layout styles in CoreBox.vue', () => {
    const coreBoxSource = readFileSync(path.join(RENDERER_SRC, 'views/box/CoreBox.vue'), 'utf8')
    expect(coreBoxSource).toContain("from '@talex-touch/tuffex-fx/base-surface'")
    expect(coreBoxSource).toContain('<TxBaseSurface')
    expect(coreBoxSource).toContain('mode="refraction"')
    expect(coreBoxSource).not.toContain('CoreBox-Mask--surface')
    expect(coreBoxSource).toContain('div.CoreBoxRes.CoreBoxRes--widget')
  })

  it('verifies built out/renderer/corebox.html CSS, UnoCSS parity, and Icon Atlas when artifacts exist', () => {
    const outRendererDir = path.join(CORE_APP_ROOT, 'out/renderer')
    const outMainDir = path.join(CORE_APP_ROOT, 'out/main')
    if (!existsSync(path.join(outRendererDir, 'corebox.html'))) {
      return
    }
    const result = verifyPackagedCoreBoxStyles(outRendererDir, outMainDir)
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })
})
