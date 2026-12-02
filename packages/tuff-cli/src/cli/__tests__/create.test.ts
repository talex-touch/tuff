import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { runValidate } from '@talex-touch/tuff-cli-core'
import { createDeclarativeUiHelpers } from '@talex-touch/utils/core-box'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  configureManifest,
  normalizePluginTier,
  runCreate,
  scaffoldPlugin,
} from '../commands/create'

const require = createRequire(import.meta.url)
const repoRoot = path.resolve(import.meta.dirname, '../../../../..')
const validatePluginsScript = path.join(repoRoot, 'scripts', 'validate-plugins.mjs')

async function withTempDir(prefix: string, fn: (root: string) => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  try {
    await fn(root)
  }
  finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

describe('tuff create 3-tier UI ladder scaffolding', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as any).ui
    delete (globalThis as any).plugin
    delete (globalThis as any).clipboard
    process.exitCode = undefined
  })

  it('maps legacy and canonical plugin types cleanly to the 3 UI tiers', () => {
    expect(normalizePluginTier(undefined)).toBe('declarative')
    expect(normalizePluginTier('declarative')).toBe('declarative')
    expect(normalizePluginTier('basic')).toBe('declarative')
    expect(normalizePluginTier('live')).toBe('live')
    expect(normalizePluginTier('service')).toBe('live')
    expect(normalizePluginTier('surface')).toBe('surface')
    expect(normalizePluginTier('ui')).toBe('surface')
  })

  it('scaffolds Tier 1 declarative plugin without sqlite or Vite/Vue/CSS bloat and passes strict validation & tests', async () => {
    await withTempDir('tuff-create-declarative-', async (root) => {
      const targetDir = path.join(root, 'palette-kit')
      const result = await scaffoldPlugin(targetDir, { name: 'palette-kit' })

      expect(result.tier).toBe('declarative')
      expect(fs.existsSync(path.join(targetDir, 'manifest.json'))).toBe(true)
      expect(fs.existsSync(path.join(targetDir, 'help.md'))).toBe(true)
      expect(fs.existsSync(path.join(targetDir, 'index.js'))).toBe(true)
      expect(fs.existsSync(path.join(targetDir, 'index.test.cjs'))).toBe(true)
      expect(fs.existsSync(path.join(targetDir, 'vite.config.ts'))).toBe(false)
      expect(fs.existsSync(path.join(targetDir, 'index.html'))).toBe(false)
      expect(fs.existsSync(path.join(targetDir, 'sqlite-example.ts'))).toBe(false)
      expect(fs.existsSync(path.join(targetDir, 'sqlite-example.js'))).toBe(false)

      const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf-8'))
      expect(manifest.helpFile).toBe('help.md')
      expect(Array.isArray(manifest.preferences)).toBe(true)
      expect(manifest.preferences.length).toBeLessThanOrEqual(5)
      expect(manifest.permissions.required).not.toContain('storage.sqlite')
      expect(manifest.permissions.optional).not.toContain('storage.sqlite')

      const pkg = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf-8'))
      expect(pkg.dependencies).toEqual({})
      expect(pkg.devDependencies).toBeUndefined()

      // Passes tuff validate --strict and --npm --strict
      const manifestPath = path.join(targetDir, 'manifest.json')
      await expect(runValidate(['--manifest', manifestPath, '--strict'])).resolves.toBeUndefined()
      await expect(runValidate(['--manifest', manifestPath, '--npm', '--strict'])).resolves.toBeUndefined()

      // Generated index.test.cjs passes under node --test
      execFileSync(process.execPath, ['--test', 'index.test.cjs'], {
        cwd: targetDir,
        stdio: 'pipe',
      })

      // Generated index.js works against the real contract createDeclarativeUiHelpers()
      const state: { items: any[], layout: any, form: any } = { items: [], layout: null, form: null }
      ;(globalThis as any).ui = createDeclarativeUiHelpers({ pluginName: 'palette-kit' })
      ;(globalThis as any).plugin = {
        preferences: { async getAll() { return { defaultAccent: '#0ea5e9', viewMode: 'grid' } } },
        feature: {
          async setLayout(layout: unknown) { state.layout = layout },
          async clearItems() { state.items = [] },
          async pushItems(items: any[]) { state.items = items },
          async showForm(form: unknown) { state.form = form },
        },
      }
      const entryPath = path.join(targetDir, 'index.js')
      delete require.cache[entryPath]
      const mod = require(entryPath)
      await mod.onFeatureTriggered('main', { text: '' })
      expect(state.layout?.mode).toBe('grid')
      expect(state.items[0]?.render?.basic?.icon?.type).toBe('swatch')
      expect(state.items[0]?.render?.detail?.swatch?.color).toBe('#0ea5e9')
      expect(state.items[0]?.section?.id).toBe('palette')

      await mod.onItemAction(null, { id: 'add-swatch' })
      expect(state.form?.kind).toBe('form')
      const submitted = await mod.onFormSubmit('add-swatch', { label: 'Cyan', hex: '#06b6d4' })
      expect(submitted.ok).toBe(true)
    })
  })

  it('scaffolds Tier 2 live ticker plugin with countdown, menuBar, and preferences', async () => {
    await withTempDir('tuff-create-live-', async (root) => {
      const targetDir = path.join(root, 'focus-pulse')
      const result = await scaffoldPlugin(targetDir, { name: 'focus-pulse', type: 'live' })

      expect(result.tier).toBe('live')
      const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf-8'))
      expect(manifest.permissions.required).not.toContain('storage.sqlite')
      expect(manifest.helpFile).toBe('help.md')

      const manifestPath = path.join(targetDir, 'manifest.json')
      await expect(runValidate(['--manifest', manifestPath, '--strict'])).resolves.toBeUndefined()
      await expect(runValidate(['--manifest', manifestPath, '--npm', '--strict'])).resolves.toBeUndefined()

      execFileSync(process.execPath, ['--test', 'index.test.cjs'], {
        cwd: targetDir,
        stdio: 'pipe',
      })

      const state: { items: any[], menuBar: any } = { items: [], menuBar: null }
      ;(globalThis as any).ui = createDeclarativeUiHelpers({ pluginName: 'focus-pulse' })
      ;(globalThis as any).plugin = {
        preferences: { async getAll() { return { defaultMinutes: 10, sessionLabel: 'Sprint' } } },
        feature: {
          async clearItems() { state.items = [] },
          async pushItems(items: any[]) { state.items = items },
          async setMenuBar(spec: unknown) { state.menuBar = spec },
        },
      }
      const entryPath = path.join(targetDir, 'index.js')
      delete require.cache[entryPath]
      const mod = require(entryPath)
      await mod.onItemAction(null, { id: 'start-timer', payload: { minutes: 10, label: 'Sprint' } })
      expect(state.menuBar?.visible).toBe(true)
      expect(state.menuBar?.ticker?.kind).toBe('countdown')
      expect(state.items[0]?.render?.ticker?.kind).toBe('countdown')
    })
  })

  it('scaffolds Tier 3 lean Vue 3 + TuffEx Surface inheriting --tuff-* tokens & Esc without Vitesse bloat', async () => {
    await withTempDir('tuff-create-surface-', async (root) => {
      const targetDir = path.join(root, 'lean-canvas')
      const result = await scaffoldPlugin(targetDir, {
        name: 'lean-canvas',
        type: 'surface',
        language: 'typescript',
      })

      expect(result.tier).toBe('surface')
      const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf-8'))
      expect(manifest.permissions.required).not.toContain('storage.sqlite')
      expect(manifest.features[0].push).toBe(false)
      expect(manifest.features[0].interaction).toEqual({ type: 'webcontent', path: '/' })

      const pkg = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf-8'))
      expect(pkg.dependencies).toEqual({})
      expect(pkg.devDependencies).toHaveProperty('vue')
      expect(pkg.devDependencies).toHaveProperty('@talex-touch/tuffex')
      expect(pkg.devDependencies).not.toHaveProperty('vue-router')
      expect(pkg.devDependencies).not.toHaveProperty('unocss')
      expect(pkg.devDependencies).not.toHaveProperty('unplugin-auto-import')
      expect(pkg.devDependencies).not.toHaveProperty('unplugin-vue-components')

      const appVue = fs.readFileSync(path.join(targetDir, 'src/App.vue'), 'utf-8')
      expect(appVue).toContain('--tuff-bg-color-page')
      expect(appVue).toContain('--tuff-color-primary')
      expect(appVue).toContain('Escape')
      expect(appVue).not.toContain('initializePluginTheme')

      const manifestPath = path.join(targetDir, 'manifest.json')
      await expect(runValidate(['--manifest', manifestPath, '--strict'])).resolves.toBeUndefined()
      await expect(runValidate(['--manifest', manifestPath, '--npm', '--strict'])).resolves.toBeUndefined()

      // Also verify JavaScript surface avoids TS casts in App.vue
      const jsDir = path.join(root, 'lean-canvas-js')
      await scaffoldPlugin(jsDir, { name: 'lean-canvas-js', type: 'surface', language: 'javascript' })
      const jsAppVue = fs.readFileSync(path.join(jsDir, 'src/App.vue'), 'utf-8')
      expect(jsAppVue).not.toContain('as unknown')
      expect(fs.existsSync(path.join(jsDir, 'tsconfig.json'))).toBe(false)
    })
  })

  it('passes scripts/validate-plugins.mjs for all 3 generated tiers', async () => {
    await withTempDir('tuff-create-validate-plugins-', async (root) => {
      await scaffoldPlugin(path.join(root, 'demo-declarative'), {
        name: 'demo-declarative',
        type: 'declarative',
        official: true,
      })
      await scaffoldPlugin(path.join(root, 'demo-live'), {
        name: 'demo-live',
        type: 'live',
        official: true,
      })
      await scaffoldPlugin(path.join(root, 'demo-surface'), {
        name: 'demo-surface',
        type: 'surface',
        official: true,
      })

      const output = execFileSync(process.execPath, [validatePluginsScript], {
        env: { ...process.env, TUFF_PLUGINS_DIR: root },
        encoding: 'utf-8',
      })
      expect(output).toContain('3/3 plugins passed validation.')
    })
  })

  it('never injects storage.sqlite when configureManifest updates an existing manifest', async () => {
    await withTempDir('tuff-configure-manifest-', async (root) => {
      const manifestPath = path.join(root, 'manifest.json')
      fs.writeFileSync(manifestPath, JSON.stringify({
        id: 'com.example.template',
        name: 'template',
        version: '0.0.1',
        sdkapi: 260228,
        permissions: { required: ['clipboard.write'], optional: [] },
        features: [{ id: 'main', title: 'Template', description: 'Desc' }],
      }, null, 2))

      await configureManifest(root, { name: 'clean-plugin', type: 'declarative' })
      const updated = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
      expect(updated.permissions.required).not.toContain('storage.sqlite')
      expect(updated.permissions.optional).not.toContain('storage.sqlite')
      expect(updated.features[0].push).toBe(true)
      expect(Array.isArray(updated.searchProviders)).toBe(true)
    })
  })

  it('runs non-interactive runCreate cleanly using the built-in declarative default', async () => {
    await withTempDir('tuff-run-create-', async (root) => {
      await runCreate({
        name: 'quick-palette',
        type: 'declarative',
        outputDir: root,
        skipInstall: true,
        yes: true,
      })
      expect(process.exitCode).toBeUndefined()
      expect(fs.existsSync(path.join(root, 'quick-palette', 'manifest.json'))).toBe(true)
      expect(fs.existsSync(path.join(root, 'quick-palette', 'help.md'))).toBe(true)
      expect(consoleErrorSpy).not.toHaveBeenCalled()
      expect(consoleLogSpy).toHaveBeenCalled()
      expect(consoleWarnSpy).not.toHaveBeenCalled()
    })
  })
})
