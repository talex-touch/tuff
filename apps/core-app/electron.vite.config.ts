import { readFileSync } from 'node:fs'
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
import type { Plugin } from 'vite'
import Unocss from 'unocss/vite'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import VueSetupExtend from 'vite-plugin-vue-setup-extend'
import generatorInformation from './generator-information'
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
// Disable sourcemap in production/release builds to reduce package size
const isProduction =
  process.env.BUILD_TYPE === 'release' ||
  (!process.env.BUILD_TYPE && process.env.NODE_ENV === 'production')
const enableSourcemap = !isProduction
const isTruthyEnv = (value: string | undefined): boolean => {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on'
}
const disableSentry = isTruthyEnv(process.env.SENTRY_DISABLE)
const uploadSentrySourcemaps =
  isTruthyEnv(process.env.SENTRY_UPLOAD_SOURCEMAPS) && Boolean(process.env.SENTRY_AUTH_TOKEN)
const tuffexLayer2Packages = [
  'tuffex-fx',
  'tuffex-ai',
  'tuffex-charts',
  'tuffex-editors',
  'tuffex-terminal'
]
const tuffexLayer2Aliases = isProduction
  ? []
  : tuffexLayer2Packages.flatMap((pkg) => {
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
const tuffexAliases = isProduction
  ? []
  : [
      {
        find: /^@talex-touch\/tuffex-core\/compat$/,
        replacement: path.join(
          workspaceRoot,
          'packages',
          'tuffex-core',
          'src',
          'compat-registry.ts'
        )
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
const tuffexDevPlugins: Plugin[] = isProduction
  ? []
  : [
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
          outfile: standalonePath,
          platform: 'node',
          sourcemap: enableSourcemap ? 'inline' : false,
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

async function resolveSentryRendererPlugins(): Promise<Plugin[]> {
  // Dev server阶段不加载 Sentry bundler plugin，避免拉起 @sentry/cli 旧依赖链触发 DEP0040。
  if (disableSentry || !isProduction || !uploadSentrySourcemaps) {
    return []
  }
  const { sentryVitePlugin } = await import('@sentry/vite-plugin')
  return [
    sentryVitePlugin({
      org: 'quotawish',
      project: 'tuff',
      telemetry: false,
      disable: disableSentry
    }) as unknown as Plugin
  ]
}

const sentryRendererPlugins = await resolveSentryRendererPlugins()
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

export default defineConfig({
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
          index: 'src/main/index.ts',
          'plugin-host': 'src/main/modules/plugin/host/plugin-host-process.ts',
          'plugin-image-tools-worker': 'src/main/modules/plugin/host/plugin-image-tools-worker.ts',
          'plugin-sqlite-worker': 'src/main/modules/plugin/runtime/plugin-sqlite-worker.ts',
          'ocr-process': 'src/main/modules/ocr/ocr-process.ts',
          'file-scan-worker': 'src/main/modules/box-tool/addon/files/workers/file-scan-worker.ts',
          'file-reconcile-worker':
            'src/main/modules/box-tool/addon/files/workers/file-reconcile-worker.ts',
          'file-index-worker': 'src/main/modules/box-tool/addon/files/workers/file-index-worker.ts',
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
          entryFileNames: (chunkInfo) => {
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
          'plugin-view': path.join(basePath, 'preload', 'plugin-view.ts')
        },
        output: {
          entryFileNames: '[name].js'
        }
      }
    }
  },

  renderer: {
    resolve: {
      alias: [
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
      sourcemap: enableSourcemap,
      rollupOptions: {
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
      tuffexOnDemandStylePlugin({ enabled: isProduction }),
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
      piDesktopReuseLegal.plugin('renderer')
    ] as unknown as ElectronVitePlugins
  }
})
