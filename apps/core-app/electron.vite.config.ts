import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import VueI18nPlugin from '@intlify/unplugin-vue-i18n/vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { UserConfig } from 'electron-vite'
import { build as esbuildBuild } from 'esbuild'
import { build as viteBuild, type Alias, type Plugin } from 'vite'
import Unocss from 'unocss/vite'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import VueSetupExtend from 'vite-plugin-vue-setup-extend'
import generatorInformation from './generator-information'
import { buildIconAtlas } from './scripts/build-icon-atlas.mjs'
import { createCoreBoxUnoConfig } from './uno.config'
import { tuffexOnDemandStylePlugin } from '../../packages/tuffex/packages/script/build/on-demand-style-plugin'
import type * as PiDesktopReuseLegal from './scripts/legal/pi-desktop-reuse-legal.cjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const workspaceRoot = path.resolve(__dirname, '..', '..')
const basePath = path.join(__dirname, 'src')
const rendererPath = path.join(basePath, 'renderer', 'src')
const tuffexRoot = path.join(workspaceRoot, 'packages', 'tuffex')
const tuffBusinessRoot = path.join(workspaceRoot, 'packages', 'tuff-business')
const tuffIntelligenceRoot = path.join(workspaceRoot, 'packages', 'tuff-intelligence')
const intelligenceUIKitRoot = path.join(workspaceRoot, 'packages', 'intelligence-uikit')
const intelligenceUIKitPromptEntry = path.join(
  intelligenceUIKitRoot,
  'src',
  'components',
  'openui',
  'prompt.ts'
)
const tuffVoiceRoot = path.join(workspaceRoot, 'packages', 'tuff-voice')
const piDesktopReuseRoot = path.join(workspaceRoot, 'packages', 'pi-desktop-reuse', 'src')
const utilsRoot = path.join(workspaceRoot, 'packages', 'utils')
const tuffexSourceEntry = path.join(tuffexRoot, 'packages', 'components', 'src', 'index.ts')
const tuffexBaseStyleEntry = path.join(tuffexRoot, 'packages', 'components', 'style', 'index.scss')
const tuffexComponentStyleEntry = path.join(tuffexRoot, 'dist', 'es', '$1', 'style.css')
const tuffexUtilsEntry = path.join(tuffexRoot, 'packages', 'utils', 'index.ts')
const tuffBusinessSourceEntry = path.join(tuffBusinessRoot, 'src', 'index.ts')
const tuffIntelligenceRendererEntry = path.join(tuffIntelligenceRoot, 'src', 'renderer.ts')
const tuffVoiceSourceEntry = path.join(tuffVoiceRoot, 'src', 'index.ts')
const utilsRendererEntry = path.join(utilsRoot, 'renderer', 'index.ts')
const devServerHost = process.env.TUFF_DEV_SERVER_HOST ?? '127.0.0.1'
const devServerPortValue = Number(process.env.TUFF_DEV_SERVER_PORT)
const devServerPort = Number.isFinite(devServerPortValue) ? devServerPortValue : 5173
const isTruthyEnv = (value: string | undefined): boolean => {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on'
}
const disableSentry = isTruthyEnv(process.env.SENTRY_DISABLE)
const uploadSentrySourcemaps =
  isTruthyEnv(process.env.SENTRY_UPLOAD_SOURCEMAPS) && Boolean(process.env.SENTRY_AUTH_TOKEN)
const coreboxPreloadEntry = path.join(basePath, 'preload', 'corebox.ts')
const tuffexLayer2Packages = [
  'tuffex-fx',
  'tuffex-ai',
  'tuffex-charts',
  'tuffex-editors',
  'tuffex-terminal'
]
const hasBuiltTuffexDist =
  existsSync(path.join(tuffexRoot, 'dist', 'es', 'index.js')) &&
  tuffexLayer2Packages.every((pkg) =>
    existsSync(path.join(workspaceRoot, 'packages', pkg, 'dist', 'index.js'))
  )

function resolveBuildFlags(command: 'build' | 'serve', mode: string) {
  const buildType = process.env.BUILD_TYPE?.trim().toLowerCase()
  const isPackagedBuild =
    buildType === 'release' || buildType === 'beta' || buildType === 'snapshot'
  const isProduction =
    isPackagedBuild ||
    (command === 'build' && mode !== 'development') ||
    (!buildType && process.env.NODE_ENV === 'production')
  const enableSourcemap = !isProduction
  const useTuffexDist = isProduction && hasBuiltTuffexDist
  return { isProduction, enableSourcemap, useTuffexDist }
}

function createTuffexAliases(useTuffexDist: boolean) {
  if (useTuffexDist) return []
  const tuffexLayer2Aliases = tuffexLayer2Packages.flatMap((pkg) => {
    const pkgRoot = path.join(workspaceRoot, 'packages', pkg)
    return [
      {
        find: new RegExp(`^@talex-touch/${pkg}/style\\.css$`),
        replacement: path.join(pkgRoot, 'dist', 'style.css')
      },
      {
        find: new RegExp(`^@talex-touch/${pkg}/([^/]+)/style\\.css$`),
        replacement: path.join(pkgRoot, 'dist', '$1', 'style.css')
      },
      ...(pkg === 'tuffex-fx'
        ? [
            {
              find: /^@talex-touch\/tuffex-fx\/surface-provider$/,
              replacement: path.join(pkgRoot, 'src', 'surface-provider.ts')
            },
            {
              find: /^@talex-touch\/tuffex-fx\/device-mockup\/(presets|scenes|export)$/,
              replacement: path.join(pkgRoot, 'src', 'device-mockup', '$1', 'index.ts')
            },
            {
              find: /^@talex-touch\/tuffex-fx\/device-mockup\/presets\/([a-z0-9-]+)$/,
              replacement: path.join(pkgRoot, 'src', 'device-mockup', 'presets', '$1.ts')
            }
          ]
        : []),
      {
        find: new RegExp(`^@talex-touch/${pkg}/charts/src/([a-z0-9-]+)$`),
        replacement: path.join(pkgRoot, 'src', 'charts', 'src', '$1', 'index.ts')
      },
      {
        find: new RegExp(`^@talex-touch/${pkg}/([a-z0-9-]+)$`),
        replacement: path.join(pkgRoot, 'src', '$1', 'index.ts')
      },
      {
        find: new RegExp(`^@talex-touch/${pkg}$`),
        replacement: path.join(pkgRoot, 'src', 'index.ts')
      }
    ]
  })
  return [
    {
      find: /^@talex-touch\/tuffex-core\/compat$/,
      replacement: path.join(workspaceRoot, 'packages', 'tuffex-core', 'src', 'compat-registry.ts')
    },
    {
      find: /^@talex-touch\/tuffex-core\/(react|wc)$/,
      replacement: path.join(workspaceRoot, 'packages', 'tuffex-core', 'src', '$1.ts')
    },
    {
      find: /^@talex-touch\/tuffex-core$/,
      replacement: path.join(workspaceRoot, 'packages', 'tuffex-core', 'src', 'index.ts')
    },
    { find: /^@talex-touch\/tuffex\/base\.css$/, replacement: tuffexBaseStyleEntry },
    {
      find: /^@talex-touch\/tuffex\/mixins\.scss$/,
      replacement: path.join(tuffexRoot, 'packages', 'components', 'style', 'mixins.scss')
    },
    {
      find: /^@talex-touch\/tuffex\/([^/]+)\/style\.css$/,
      replacement: tuffexComponentStyleEntry
    },
    {
      find: /^@talex-touch\/tuffex\/unocss$/,
      replacement: path.join(tuffexRoot, 'packages', 'utils', 'unocss-preset.ts')
    },
    {
      find: /^@talex-touch\/tuffex\/utils\/([a-z0-9-]+)$/,
      replacement: path.join(tuffexRoot, 'packages', 'utils', '$1.ts')
    },
    { find: /^@talex-touch\/tuffex\/utils$/, replacement: tuffexUtilsEntry },
    {
      find: /^@talex-touch\/tuffex\/([a-z0-9-]+)$/,
      replacement: path.join(tuffexRoot, 'packages', 'components', 'src', '$1', 'index.ts')
    },
    { find: /^@talex-touch\/tuffex$/, replacement: tuffexSourceEntry },
    ...tuffexLayer2Aliases
  ]
}
const tuffBusinessAliases = [
  { find: /^@talex-touch\/tuff-business$/, replacement: tuffBusinessSourceEntry }
]
const tuffIntelligenceAliases = [
  { find: /^@talex-touch\/tuff-intelligence$/, replacement: tuffIntelligenceRendererEntry }
]
const utilsAliases = [{ find: /^@talex-touch\/utils\/renderer$/, replacement: utilsRendererEntry }]

/**
 * The arrow runtime is injected into the widget sandbox as *source text*, not
 * imported as a module: the sandbox is a separate document with an opaque
 * origin and cannot reach anything in this bundle.
 *
 * Resolved through Node rather than written as a path so a version bump does
 * not silently point the alias at a file that no longer exists. No trailing `$`
 * on the pattern — the `?raw` suffix has to survive the rewrite.
 */
const arrowPackagePath = createRequire(import.meta.url).resolve('@arrow-js/core/package.json')
const arrowPackage = JSON.parse(readFileSync(arrowPackagePath, 'utf8')) as {
  exports?: { '.'?: { import?: string } }
  module?: string
  main?: string
}
// Resolved off the package's own `import` entry, not with `require.resolve`:
// @arrow-js/core is ESM-only, so its exports map has no `require` condition and
// `require.resolve('@arrow-js/core')` fails outright with ERR_PACKAGE_PATH_NOT_EXPORTED.
// `./package.json` is the one subpath the map does expose.
const arrowEntry = arrowPackage.exports?.['.']?.import ?? arrowPackage.module ?? arrowPackage.main
if (!arrowEntry) {
  throw new Error('@arrow-js/core has no resolvable ESM entry for the widget sandbox runtime')
}
const arrowRuntimeEntry = path.join(path.dirname(arrowPackagePath), arrowEntry)

const WIDGET_SANDBOX_RUNTIME_ID = 'virtual:widget-sandbox-runtime'

/**
 * Aligns the fallback `<meta http-equiv="Content-Security-Policy">` with the main process's
 * scoped dev response header during Vite `serve` only (#689).
 *
 * Production builds skip this plugin (`apply: 'serve'`), so `out/renderer/index.html` keeps the
 * exact strict production `<meta>` CSP with zero localhost/WebSocket allowances.
 */
function rendererDevCspPlugin(): Plugin {
  const devConnectExtras = [
    `http://${devServerHost}:${devServerPort}`,
    `ws://${devServerHost}:${devServerPort}`,
    'http://127.0.0.1:*',
    'ws://127.0.0.1:*',
    'http://localhost:*',
    'ws://localhost:*'
  ]
  const uniqueExtras = Array.from(new Set(devConnectExtras)).join(' ')

  return {
    name: 'tuff:renderer-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(/(connect-src\s+'self')([^;]*;)/, `$1 ${uniqueExtras}$2`)
    }
  }
}

/**
 * Serves the arrow runtime's source text as a virtual module.
 *
 * An alias into node_modules was the obvious first try and is wrong: the dev
 * server's dependency optimizer sees a node_modules path, tries to pre-bundle
 * it, and the request dies with `504 (Outdated Optimize Dep)` — which takes the
 * whole route down, because the importing chunk never loads. Production builds
 * have no optimizer and hid this completely.
 *
 * A virtual id never reaches resolution against node_modules at all, so there
 * is nothing for the optimizer to claim.
 *
 * The source is bundled into one module, not read from the entry file: the
 * entry imports a chunk beside it by relative path (`./chunks/internal-….mjs`),
 * and the frame imports the runtime from a `blob:` URL, against which no
 * relative path resolves. Read as it was, every widget failed to start with
 * "Failed to resolve module specifier".
 */
function widgetSandboxRuntimePlugin(): Plugin {
  return {
    name: 'tuff:widget-sandbox-runtime',
    resolveId(source) {
      if (source !== WIDGET_SANDBOX_RUNTIME_ID) return null
      // The `\0` marker is the convention that tells every other plugin, and
      // the dev server's file watcher, that this id is not a real file.
      return `\0${WIDGET_SANDBOX_RUNTIME_ID}`
    },
    async load(id) {
      if (id !== `\0${WIDGET_SANDBOX_RUNTIME_ID}`) return null
      const result = await esbuildBuild({
        entryPoints: [arrowRuntimeEntry],
        bundle: true,
        format: 'esm',
        logLevel: 'silent',
        platform: 'browser',
        write: false
      })
      const [runtime] = result.outputFiles
      if (!runtime) throw new Error('Failed to bundle the arrow runtime for the widget sandbox.')
      return `export default ${JSON.stringify(runtime.text)}`
    }
  }
}
const TUFFEX_WORKSPACE_PACKAGE_RE = /\/packages\/tuffex(?:-[a-z0-9-]+)?\//
function createTuffexDevPlugins(useTuffexDist: boolean): Plugin[] {
  if (useTuffexDist) return []
  return [
    {
      name: 'tuffex-fs-id-normalize',
      enforce: 'pre',
      resolveId(source) {
        if (!source.startsWith('/@fs/')) return
        const normalized = source.replaceAll('\\', '/')
        if (!TUFFEX_WORKSPACE_PACKAGE_RE.test(normalized)) return
        const queryIndex = source.indexOf('?')
        const pathPart = queryIndex === -1 ? source : source.slice(0, queryIndex)
        const suffix = queryIndex === -1 ? '' : source.slice(queryIndex)
        return `${pathPart.slice('/@fs/'.length)}${suffix}`
      }
    }
  ]
}
const vueSetupExtendPlugin = VueSetupExtend() as Plugin
const shouldSkipSetupExtend = (id: string) => {
  const cleanId = id.split('?', 1)[0].replaceAll('\\', '/')
  return (
    TUFFEX_WORKSPACE_PACKAGE_RE.test(cleanId) ||
    cleanId.includes('/packages/tuff-business/') ||
    cleanId.includes('/packages/intelligence-uikit/')
  )
}
const filteredVueSetupExtend: Plugin = {
  name: 'vite:setup-name-support-filter',
  enforce: 'pre',
  transform(code, id, options) {
    if (shouldSkipSetupExtend(id)) return null
    const hook = vueSetupExtendPlugin.transform
    if (!hook) return null
    if (typeof hook === 'function') {
      return hook.call(this, code, id, options)
    }
    if (typeof hook.handler === 'function') {
      return hook.handler.call(this, code, id, options)
    }
    return null
  }
}

function standaloneSandboxedPreloadPlugin(): Plugin {
  return {
    name: 'tuff:standalone-sandboxed-preloads',
    apply: 'build',
    async writeBundle(options, bundle) {
      if (!options.dir) {
        throw new Error('Sandboxed preload output directory is required.')
      }

      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk' || !output.isEntry) continue

        const entryPath = path.resolve(options.dir, output.fileName)
        const standalonePath = `${entryPath}.standalone.js`
        const result = await esbuildBuild({
          entryPoints: [entryPath],
          bundle: true,
          external: ['electron'],
          format: 'cjs',
          logLevel: 'silent',
          minify: true,
          outfile: standalonePath,
          platform: 'node',
          sourcemap: false,
          target: 'node22',
          write: false
        })
        const bundledEntry = result.outputFiles.find((file) => file.path === standalonePath)
        if (!bundledEntry) {
          throw new Error(`Failed to create standalone preload bundle for ${output.fileName}.`)
        }
        await writeFile(entryPath, bundledEntry.contents)
      }
    }
  }
}

function resolveSentryRendererPlugins(isProduction: boolean): Plugin[] {
  // Dev server阶段不加载 Sentry bundler plugin，避免拉起 @sentry/cli 旧依赖链触发 DEP0040。
  if (disableSentry || !isProduction || !uploadSentrySourcemaps) {
    return []
  }
  const { sentryVitePlugin } = createRequire(import.meta.url)('@sentry/vite-plugin') as {
    sentryVitePlugin: (options: Record<string, unknown>) => unknown
  }
  return [
    sentryVitePlugin({
      org: 'quotawish',
      project: 'tuff',
      telemetry: false,
      disable: disableSentry
    }) as unknown as Plugin
  ]
}

type ElectronVitePlugins = NonNullable<UserConfig['renderer']>['plugins']

/**
 * LGPL-3.0 delivery for @talex-touch/pi-desktop-reuse: every build target reports the modules it
 * actually loaded, and once main, preload and renderer are written the corresponding-source
 * bundle is produced under out/legal/pi-desktop-reuse; missing legal files or mappings fail the
 * build. Loaded through createRequire so the config bundler keeps it a plain CommonJS script.
 */
const piDesktopReuseLegal = (
  createRequire(import.meta.url)(
    './scripts/legal/pi-desktop-reuse-legal.cjs'
  ) as typeof PiDesktopReuseLegal
).createPiDesktopReuseLegalCollector({ appRoot: __dirname })

function buildIconAtlasPlugin(): Plugin {
  return {
    name: 'tuff:build-icon-atlas',
    apply: 'build',
    writeBundle() {
      buildIconAtlas(path.join(__dirname, 'out', 'main', 'icon-atlas'))
    }
  }
}

const COMPILED_ICON_GLOBAL_KEY = '__TUFF_COMPILED_ICON_CLASSES__'
const COMPILED_ICON_BLOCK_RE = /([^{};@]+)\{([^}]*)\}/g
const COMPILED_ICON_SELECTOR_RE = /^\.(i-(?:ri|carbon|simple-icons)-[a-z0-9-]+)$/
const COMPILED_ICON_SVG_URI_RE = /--un-icon|data:image\/svg\+xml/i

function appendLineBeforeSourceMap(source: string, statement: string): string {
  const sourceMapIdx = source.lastIndexOf('\n//# sourceMappingURL=')
  if (sourceMapIdx !== -1) {
    return `${source.slice(0, sourceMapIdx)}\n${statement}${source.slice(sourceMapIdx)}`
  }
  const trailingNewline = source.endsWith('\n') ? '' : '\n'
  return `${source}${trailingNewline}${statement}\n`
}

/**
 * Extracts every global `.i-(ri|carbon|simple-icons)-*` glyph class actually emitted into this
 * build's CSS assets by UnoCSS and appends a trailing `globalThis.__TUFF_COMPILED_ICON_CLASSES__`
 * assignment on a new line before `//# sourceMappingURL=` in entry chunks (preserving all existing
 * source-map line/column offsets).
 *
 * Packaged Electron windows load `file://` HTML with `webSecurity: true`, giving them an opaque
 * origin where `document.styleSheets[i].cssRules` throws `SecurityError`. Without this manifest,
 * `resolveCoreAppClassGlyph` would think zero CSS icons exist and push every built-in icon through
 * IPC + Brotli decompression.
 */
function injectCompiledIconClassesPlugin(): Plugin {
  return {
    name: 'tuff:inject-compiled-icon-classes',
    apply: 'build',
    async writeBundle(options, bundle) {
      if (!options.dir) return

      const compiledClasses = new Set<string>()
      for (const output of Object.values(bundle)) {
        if (output.type !== 'asset' || !output.fileName.endsWith('.css')) continue
        const cssPath = path.resolve(options.dir, output.fileName)
        if (!existsSync(cssPath)) continue
        const css = readFileSync(cssPath, 'utf8')
        COMPILED_ICON_BLOCK_RE.lastIndex = 0
        let blockMatch: RegExpExecArray | null
        while ((blockMatch = COMPILED_ICON_BLOCK_RE.exec(css)) !== null) {
          const selectorGroup = blockMatch[1]
          const body = blockMatch[2]
          if (!selectorGroup || !body || !selectorGroup.includes('.i-')) continue
          if (!COMPILED_ICON_SVG_URI_RE.test(body)) continue
          for (const rawSelector of selectorGroup.split(',')) {
            const selectorMatch = COMPILED_ICON_SELECTOR_RE.exec(rawSelector.trim())
            if (selectorMatch?.[1]) {
              compiledClasses.add(selectorMatch[1])
            }
          }
        }
      }

      const manifest = [...compiledClasses].sort().join(' ')
      const assignment = `globalThis.${COMPILED_ICON_GLOBAL_KEY}=${JSON.stringify(manifest)};`

      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk' || !output.isEntry) continue
        const chunkPath = path.resolve(options.dir, output.fileName)
        if (!existsSync(chunkPath)) continue
        const source = readFileSync(chunkPath, 'utf8')
        if (compiledClasses.size === 0) {
          throw new Error(
            `[tuff:inject-compiled-icon-classes] Extracted 0 compiled UnoCSS icon classes for entry ${output.fileName}.`
          )
        }
        await writeFile(chunkPath, appendLineBeforeSourceMap(source, assignment), 'utf8')
      }
    }
  }
}

function buildCoreBoxEntryPlugin(options: {
  enabled: boolean
  isProduction: boolean
  enableSourcemap: boolean
  useTuffexDist: boolean
  aliases: Alias[]
  tuffexDevPlugins: Plugin[]
  reportEnabled: boolean
}): Plugin | null {
  if (!options.enabled) return null

  return {
    name: 'tuff-build-corebox-entry',
    apply: 'build',
    // Run in writeBundle (awaited before any closeBundle hook) so CoreBox outputs land in
    // out/renderer BEFORE piDesktopReuseLegal.plugin('renderer').closeBundle() hashes out/renderer
    // and seals the LGPL corresponding-source archive.
    async writeBundle() {
      const coreboxEntryDir = path.join(rendererPath, 'entries', 'corebox')
      const coreboxShimsDir = path.join(coreboxEntryDir, 'shims')
      const coreboxI18nShimPath = path.join(coreboxEntryDir, 'vue-i18n-shim.ts')
      const eventsShimPath = path.join(coreboxShimsDir, 'events-shim.ts')
      const transportShimPath = path.join(coreboxShimsDir, 'transport-shim.ts')
      const envShimPath = path.join(coreboxShimsDir, 'env-shim.ts')
      const metaShortcutLoaderShimPath = path.join(
        coreboxShimsDir,
        'meta-action-shortcut-loader-shim.ts'
      )
      const metaShowRequestLoaderShimPath = path.join(
        coreboxShimsDir,
        'meta-show-request-loader-shim.ts'
      )
      const searchColdLoaderShimPath = path.join(coreboxShimsDir, 'search-cold-loader-shim.ts')
      const visibilityClipboardLoaderShimPath = path.join(
        coreboxShimsDir,
        'visibility-clipboard-loader-shim.ts'
      )
      const resultListLoaderShimPath = path.join(
        coreboxShimsDir,
        'corebox-result-list-loader-shim.ts'
      )
      const keyboardGridNavLoaderShimPath = path.join(
        coreboxShimsDir,
        'keyboard-grid-nav-loader-shim.ts'
      )
      const appSettingsShimPath = path.join(coreboxShimsDir, 'app-settings-shim.ts')
      const utilsI18nShimPath = path.join(coreboxShimsDir, 'utils-i18n-shim.ts')
      const utilsRendererShimPath = path.join(coreboxShimsDir, 'utils-renderer-shim.ts')
      const appStorageShimPath = path.join(coreboxShimsDir, 'app-storage-shim.ts')
      const themeStyleShimPath = path.join(coreboxShimsDir, 'theme-style-shim.ts')
      const fileIndexMonitorShimPath = path.join(coreboxShimsDir, 'file-index-monitor-shim.ts')
      const batteryOptimizerShimPath = path.join(coreboxShimsDir, 'battery-optimizer-shim.ts')
      const boxItemsShimPath = path.join(coreboxShimsDir, 'box-items-shim.ts')
      const networkShimPath = path.join(coreboxShimsDir, 'network-shim.ts')

      const pathRedirects = new Map<string, string>([
        [path.join(utilsRoot, 'transport', 'events', 'index.ts'), eventsShimPath],
        [path.join(utilsRoot, 'transport', 'events', 'meta-overlay.ts'), eventsShimPath],
        [path.join(utilsRoot, 'transport', 'event', 'builder.ts'), transportShimPath],
        [path.join(utilsRoot, 'transport', 'index.ts'), transportShimPath],
        [path.join(utilsRoot, 'transport', 'sdk', 'index.ts'), transportShimPath],
        [path.join(utilsRoot, 'env', 'index.ts'), envShimPath],
        [
          path.join(
            rendererPath,
            'modules',
            'box',
            'adapter',
            'hooks',
            'meta-action-shortcut-loader.ts'
          ),
          metaShortcutLoaderShimPath
        ],
        [
          path.join(
            rendererPath,
            'modules',
            'box',
            'adapter',
            'hooks',
            'meta-show-request-loader.ts'
          ),
          metaShowRequestLoaderShimPath
        ],
        [
          path.join(rendererPath, 'modules', 'box', 'adapter', 'hooks', 'search-cold-loader.ts'),
          searchColdLoaderShimPath
        ],
        [
          path.join(
            rendererPath,
            'modules',
            'box',
            'adapter',
            'hooks',
            'visibility-clipboard-loader.ts'
          ),
          visibilityClipboardLoaderShimPath
        ],
        [
          path.join(
            rendererPath,
            'modules',
            'box',
            'adapter',
            'hooks',
            'keyboard-grid-nav-loader.ts'
          ),
          keyboardGridNavLoaderShimPath
        ],
        [
          path.join(utilsRoot, 'common', 'storage', 'entity', 'app-settings.ts'),
          appSettingsShimPath
        ],
        [path.join(utilsRoot, 'i18n', 'index.ts'), utilsI18nShimPath],
        [path.join(utilsRoot, 'network', 'file.ts'), networkShimPath],
        [path.join(utilsRoot, 'renderer', 'index.ts'), utilsRendererShimPath],
        [path.join(rendererPath, 'modules', 'storage', 'app-storage.ts'), appStorageShimPath],
        [path.join(rendererPath, 'modules', 'storage', 'theme-style.ts'), themeStyleShimPath],
        [
          path.join(rendererPath, 'composables', 'useFileIndexMonitor.ts'),
          fileIndexMonitorShimPath
        ],
        [
          path.join(rendererPath, 'modules', 'hooks', 'useBatteryOptimizer.ts'),
          batteryOptimizerShimPath
        ],
        [
          path.join(rendererPath, 'views', 'box', 'corebox-result-list-loader.ts'),
          resultListLoaderShimPath
        ],
        [path.join(rendererPath, 'modules', 'box', 'item-sdk', 'index.ts'), boxItemsShimPath]
      ])

      const coreboxSlimResolverPlugin: Plugin = {
        name: 'tuff-corebox-slim-resolver',
        enforce: 'pre',
        async resolveId(source, importer, resolveOptions) {
          // Never pre-resolve UnoCSS virtual entries here, otherwise Vite invokes UnoCSS's
          // `resolveId` twice and warns that `uno.css` was imported multiple times.
          if (
            source === 'uno.css' ||
            source.startsWith('virtual:uno') ||
            source.startsWith('uno:')
          ) {
            return null
          }
          const normalizedImporter = importer ? path.normalize(importer) : ''
          if (
            normalizedImporter &&
            (normalizedImporter === path.normalize(eventsShimPath) ||
              normalizedImporter.includes(
                `${path.sep}packages${path.sep}utils${path.sep}plugin${path.sep}sdk${path.sep}`
              ) ||
              normalizedImporter.includes(
                `${path.sep}packages${path.sep}utils${path.sep}transport${path.sep}sdk${path.sep}domains${path.sep}`
              ) ||
              normalizedImporter === path.join(utilsRoot, 'transport', 'index.ts'))
          ) {
            return null
          }
          const resolved = await this.resolve(source, importer, {
            ...resolveOptions,
            skipSelf: true
          })
          if (!resolved) return null
          const cleanPath = resolved.id.split('?', 1)[0]
          const redirect = pathRedirects.get(path.normalize(cleanPath))
          if (redirect && path.normalize(importer ?? '') !== path.normalize(redirect)) {
            return redirect
          }
          return null
        }
      }

      await viteBuild({
        configFile: false,
        root: path.join(basePath, 'renderer'),
        base: './',
        logLevel: 'warn',
        resolve: {
          alias: [
            { find: /^vue-i18n$/, replacement: coreboxI18nShimPath },
            { find: /^@vueuse\/core$/, replacement: path.join(coreboxShimsDir, 'vueuse-shim.ts') },
            { find: /^path-browserify$/, replacement: path.join(coreboxShimsDir, 'path-shim.ts') },
            { find: /^@talex-touch\/utils\/env$/, replacement: envShimPath },
            { find: /^@talex-touch\/utils\/i18n$/, replacement: utilsI18nShimPath },
            { find: /^@talex-touch\/utils\/renderer$/, replacement: utilsRendererShimPath },
            {
              find: /^@talex-touch\/utils\/renderer\/hooks\/arg-mapper$/,
              replacement: utilsRendererShimPath
            },
            {
              find: /^@talex-touch\/utils\/transport\/event\/builder$/,
              replacement: transportShimPath
            },
            { find: /^@talex-touch\/utils\/transport$/, replacement: transportShimPath },
            { find: /^@talex-touch\/utils\/transport\/events$/, replacement: eventsShimPath },
            {
              find: /^@talex-touch\/utils\/transport\/events\/meta-overlay$/,
              replacement: eventsShimPath
            },
            {
              find: /^@talex-touch\/utils\/common\/storage\/entity\/app-settings$/,
              replacement: appSettingsShimPath
            },
            {
              find: /^@talex-touch\/utils$/,
              replacement: path.join(coreboxShimsDir, 'utils-core-shim.ts')
            },
            { find: /^~\/modules\/storage\/app-storage$/, replacement: appStorageShimPath },
            { find: /^~\/modules\/storage\/theme-style$/, replacement: themeStyleShimPath },
            {
              find: /^~\/composables\/useFileIndexMonitor$/,
              replacement: fileIndexMonitorShimPath
            },
            {
              find: /^~\/modules\/hooks\/useBatteryOptimizer$/,
              replacement: batteryOptimizerShimPath
            },
            { find: /^~\/modules\/box\/item-sdk$/, replacement: boxItemsShimPath },
            ...options.aliases
          ]
        },
        define: {
          __VUE_OPTIONS_API__: false,
          __VUE_PROD_DEVTOOLS__: false,
          __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false
        },
        esbuild: {
          pure: ['devLog'],
          drop: options.isProduction ? ['debugger'] : undefined
        },
        optimizeDeps: {
          exclude: ['electron', 'fs', 'child_process', 'original-fs']
        },
        build: {
          outDir: path.join(__dirname, 'out', 'renderer'),
          emptyOutDir: false,
          target: 'chrome130',
          minify: options.isProduction ? 'esbuild' : false,
          sourcemap: uploadSentrySourcemaps ? 'hidden' : options.enableSourcemap,
          cssCodeSplit: true,
          modulePreload: false,
          rollupOptions: {
            input: {
              corebox: path.join(basePath, 'renderer', 'corebox.html')
            },
            external: ['electron', 'fs', 'child_process', 'original-fs'],
            treeshake: {
              manualPureFunctions: [
                'defineEvent',
                'defineRawEvent',
                'defineStreamEvent',
                'group',
                'ev'
              ],
              moduleSideEffects(id) {
                const cleanId = id.split('?', 1)[0]
                if (
                  cleanId.endsWith('.css') ||
                  cleanId.endsWith('.scss') ||
                  cleanId.endsWith('.sass') ||
                  id.includes('type=style')
                ) {
                  return true
                }
                if (
                  id.includes('/packages/utils/') ||
                  id.includes('/packages/tuffex') ||
                  (id.includes('/entries/corebox/shims/') &&
                    !id.endsWith('app-storage-shim.ts') &&
                    !id.endsWith('theme-style-shim.ts'))
                ) {
                  return false
                }
                return true
              }
            },
            output: {
              assetFileNames: 'assets/corebox-[name]-[hash][extname]',
              chunkFileNames: 'assets/corebox-[name]-[hash].js',
              entryFileNames: 'assets/corebox-[hash].js'
            }
          }
        },
        plugins: [
          coreboxSlimResolverPlugin,
          ...options.tuffexDevPlugins,
          tuffexOnDemandStylePlugin({ enabled: options.useTuffexDist }),
          vue(),
          Unocss(createCoreBoxUnoConfig()),
          vueJsx(),
          AutoImport({
            imports: ['vue'],
            dts: false
          }),
          filteredVueSetupExtend,
          injectCompiledIconClassesPlugin(),
          piDesktopReuseLegal.supplementaryPlugin('renderer', {
            html: path.join(basePath, 'renderer', 'corebox.html')
          }),
          ...(options.reportEnabled
            ? [
                {
                  name: 'tuff-corebox-bundle-report',
                  generateBundle(
                    _opts: unknown,
                    bundle: Record<
                      string,
                      { type: string; modules?: Record<string, { renderedLength?: number }> }
                    >
                  ) {
                    const summary: Record<string, Array<{ id: string; bytes: number }>> = {}
                    for (const [fileName, output] of Object.entries(bundle)) {
                      if (output.type !== 'chunk') continue
                      summary[fileName] = Object.entries(output.modules || {})
                        .map(([id, m]) => ({
                          id: id.replace(workspaceRoot, ''),
                          bytes: m.renderedLength || 0
                        }))
                        .filter((m) => m.bytes > 0)
                        .sort((a, b) => b.bytes - a.bytes)
                        .slice(0, 120)
                    }
                    void writeFile(
                      path.join(__dirname, 'out', 'corebox-bundle-report.json'),
                      JSON.stringify(summary, null, 2)
                    )
                  }
                }
              ]
            : [])
        ]
      })
    }
  }
}

export default defineConfig(({ command, mode }) => {
  const { isProduction, enableSourcemap, useTuffexDist } = resolveBuildFlags(command, mode)
  const tuffexAliases = createTuffexAliases(useTuffexDist)
  const tuffexDevPlugins = createTuffexDevPlugins(useTuffexDist)
  const sentryRendererPlugins = resolveSentryRendererPlugins(isProduction)
  const rendererAliases: Alias[] = [
    {
      find: /^~\//,
      replacement: `${rendererPath}/`
    },
    {
      find: /^assets\//,
      replacement: `${path.join(rendererPath, 'assets')}/`
    },
    {
      find: /^@talex-touch\/pi-desktop-reuse\/(.+)$/,
      replacement: path.join(piDesktopReuseRoot, '$1')
    },
    ...tuffexAliases,
    ...tuffBusinessAliases,
    ...tuffIntelligenceAliases,
    {
      find: /^@talex-touch\/intelligence-uikit$/,
      replacement: path.join(workspaceRoot, 'packages', 'intelligence-uikit', 'src', 'index.ts')
    },
    ...utilsAliases
  ]

  return {
    main: {
      plugins: [
        // 只保留必要的workspace包，其他依赖尽可能外部化以减小包体
        externalizeDepsPlugin({
          include: [
            // 原生 NAPI-RS 模块，位于 optionalDependencies。externalizeDepsPlugin 默认只外部化
            // dependencies，不外部化就会被 rollup 打包，进而把各平台 .node 摊平成顶层无条件 require
            // （darwin 上会先误加载 win32 的 .node，报 "slice is not valid mach-o file" 而回退到轮询）。
            // 外部化后交由 node_modules 里的运行时按平台加载正确的二进制。
            '@crosscopy/clipboard',
            'extract-file-icon',
            // fsevents wraps a native addon. Bundling its CommonJS loader converts that addon into
            // an ESM namespace and leaves `flags.SinceNow` undefined at watcher registration.
            'fsevents',
            // PDF.js resolves its ESM fake-worker next to the package at runtime.
            'pdfjs-dist'
          ],
          exclude: [
            'chalk', // Chalk 5 为 ESM-only，主进程 CJS 必须内联以保留 default export
            '@talex-touch/pi-desktop-reuse',
            '@talex-touch/utils', // workspace 包必须打包
            '@talex-touch/tuff-intelligence', // 避免运行时直接加载 TS ESM 源码导致导入解析失败
            '@talex-touch/intelligence-uikit', // OpenUI prompt entry is workspace TypeScript and must be bundled
            '@talex-touch/tuff-voice', // Provider protocol source must be bundled for Node ESM resolution
            '@earendil-works/pi-agent-core', // Pi 是 ESM-only，Utility Process worker 必须内联
            '@earendil-works/pi-ai', // Pi provider bridge 与 agent-core 一并内联
            // pi 模型目录（~/.omp/agent/models.yml）的解析器，随 pi bridge 一同内联；其声明
            // 归 apps/core-app 自己所有，见 package.json 的 dependencies
            'yaml'
          ]
        }),
        buildIconAtlasPlugin(),
        piDesktopReuseLegal.plugin('main')
      ],
      resolve: {
        alias: {
          // 强制 @libsql/isomorphic-ws 使用 web 版本而不是 node 版本
          // 这样就不会引入 ws 模块，避免原生依赖问题
          '@libsql/isomorphic-ws': '@libsql/isomorphic-ws/web.mjs',
          '@talex-touch/pi-desktop-reuse': piDesktopReuseRoot,
          '@talex-touch/tuff-voice': tuffVoiceSourceEntry,
          '@talex-touch/intelligence-uikit/openui-prompt': intelligenceUIKitPromptEntry
        }
      },
      define: {
        // 这些环境变量现在不再需要，因为我们完全避免了 ws
        // 'process.env.WS_NO_BUFFER_UTIL': 'true',
        // 'process.env.WS_NO_UTF_8_VALIDATE': 'true'
      },
      build: {
        sourcemap: enableSourcemap,
        commonjsOptions: {
          // libsql chooses native binding at runtime via dynamic require
          ignoreDynamicRequires: true
        },
        rollupOptions: {
          input: {
            index: 'src/main/bootstrap.ts',
            'main-runtime': 'src/main/index.ts',
            'plugin-host': 'src/main/modules/plugin/host/plugin-host-process.ts',
            'plugin-image-tools-worker':
              'src/main/modules/plugin/host/plugin-image-tools-worker.ts',
            'plugin-sqlite-worker': 'src/main/modules/plugin/runtime/plugin-sqlite-worker.ts',
            'ocr-process': 'src/main/modules/ocr/ocr-process.ts',
            'file-scan-worker': 'src/main/modules/box-tool/addon/files/workers/file-scan-worker.ts',
            'file-reconcile-worker':
              'src/main/modules/box-tool/addon/files/workers/file-reconcile-worker.ts',
            'file-index-worker':
              'src/main/modules/box-tool/addon/files/workers/file-index-worker.ts',
            'icon-worker': 'src/main/modules/box-tool/addon/files/workers/icon-worker.ts',
            'thumbnail-worker': 'src/main/modules/box-tool/addon/files/workers/thumbnail-worker.ts',
            'search-index-worker':
              'src/main/modules/box-tool/search-engine/workers/search-index-worker.ts',
            'search-index-read-worker':
              'src/main/modules/box-tool/search-engine/workers/search-index-read-worker.ts',
            'search-kernel-process':
              'src/main/modules/box-tool/search-engine/kernel/search-kernel-process.ts',
            'pi-agent-runtime-worker': 'src/main/modules/ai/pi-agent-runtime-worker.ts',
            'live-mcp-smoke': 'src/main/live-mcp-smoke.ts',
            'privacy-lifecycle-smoke': 'src/main/privacy-lifecycle-smoke.ts'
          },
          output: {
            entryFileNames: (chunkInfo: { name: string }) => {
              if (chunkInfo.name === 'ocr-process') {
                return 'ocr-process.js'
              } else if (chunkInfo.name === 'file-scan-worker') {
                return 'file-scan-worker.js'
              } else if (chunkInfo.name === 'file-reconcile-worker') {
                return 'file-reconcile-worker.js'
              } else if (chunkInfo.name === 'file-index-worker') {
                return 'file-index-worker.js'
              } else if (chunkInfo.name === 'icon-worker') {
                return 'icon-worker.js'
              } else if (chunkInfo.name === 'thumbnail-worker') {
                return 'thumbnail-worker.js'
              } else if (chunkInfo.name === 'search-index-worker') {
                return 'search-index-worker.js'
              } else if (chunkInfo.name === 'search-index-read-worker') {
                return 'search-index-read-worker.js'
              } else if (chunkInfo.name === 'search-kernel-process') {
                return 'search-kernel-process.js'
              } else if (chunkInfo.name === 'plugin-host') {
                return 'plugin-host.js'
              } else if (chunkInfo.name === 'plugin-image-tools-worker') {
                return 'plugin-image-tools-worker.js'
              } else if (chunkInfo.name === 'plugin-sqlite-worker') {
                return 'plugin-sqlite-worker.js'
              } else if (chunkInfo.name === 'pi-agent-runtime-worker') {
                return 'pi-agent-runtime-worker.js'
              } else if (chunkInfo.name === 'live-mcp-smoke') {
                return 'live-mcp-smoke.js'
              } else if (chunkInfo.name === 'privacy-lifecycle-smoke') {
                return 'privacy-lifecycle-smoke.js'
              } else if (chunkInfo.name === 'index') {
                return 'index.js'
              } else if (chunkInfo.name === 'main-runtime') {
                return 'main-runtime.js'
              }
              return '[name]-[hash].js'
            }
          }
        }
      }
    },

    preload: {
      plugins: [
        externalizeDepsPlugin({
          exclude: [
            '@electron-toolkit/preload',
            '@talex-touch/pi-desktop-reuse',
            '@talex-touch/utils', // workspace 包必须打包
            '@talex-touch/tuff-intelligence'
          ]
        }),
        standaloneSandboxedPreloadPlugin(),
        piDesktopReuseLegal.plugin('preload')
      ],
      build: {
        sourcemap: enableSourcemap,
        rollupOptions: {
          input: {
            index: path.join(basePath, 'preload', 'index.ts'),
            'plugin-view': path.join(basePath, 'preload', 'plugin-view.ts'),
            ...(existsSync(coreboxPreloadEntry) ? { corebox: coreboxPreloadEntry } : {})
          },
          output: {
            entryFileNames: '[name].js'
          }
        }
      }
    },

    renderer: {
      resolve: {
        alias: rendererAliases
      },
      server: {
        host: devServerHost,
        port: devServerPort,
        strictPort: true,
        fs: {
          // workspace packages (pnpm symlinks) may resolve outside renderer root
          allow: [workspaceRoot]
        }
      },
      define: {
        __VUE_OPTIONS_API__: true,
        __VUE_PROD_DEVTOOLS__: false
      },
      optimizeDeps: {
        exclude: ['electron', 'fs', 'child_process', 'original-fs']
      },
      build: {
        minify: isProduction ? 'esbuild' : false,
        sourcemap: uploadSentrySourcemaps ? 'hidden' : enableSourcemap,
        rollupOptions: {
          input: {
            main: path.join(basePath, 'renderer', 'index.html')
          },
          external: ['electron', 'fs', 'child_process', 'original-fs'],
          output: {
            assetFileNames: 'assets/[name]-[hash][extname]',
            chunkFileNames: 'assets/[name]-[hash].js',
            entryFileNames: 'assets/[name]-[hash].js'
          }
        }
      },
      plugins: [
        ...tuffexDevPlugins,
        rendererDevCspPlugin(),
        widgetSandboxRuntimePlugin(),
        tuffexOnDemandStylePlugin({ enabled: useTuffexDist }),
        generatorInformation(),
        vue(),
        Unocss(),
        vueJsx(),
        AutoImport({
          imports: ['vue', 'vue-router'],
          dts: true
        }),
        Components(),
        filteredVueSetupExtend,
        VueI18nPlugin({
          runtimeOnly: false
        }),
        ...sentryRendererPlugins,
        injectCompiledIconClassesPlugin(),
        piDesktopReuseLegal.plugin('renderer'),
        buildCoreBoxEntryPlugin({
          enabled: command === 'build',
          isProduction,
          enableSourcemap,
          useTuffexDist,
          aliases: rendererAliases,
          tuffexDevPlugins,
          reportEnabled: isTruthyEnv(process.env.TUFF_BUNDLE_REPORT)
        })
      ].filter(Boolean) as unknown as ElectronVitePlugins
    }
  }
})
