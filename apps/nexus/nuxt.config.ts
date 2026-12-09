import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { config as loadEnv } from 'dotenv'
import { defineNuxtConfig } from 'nuxt/config'
import { pwa } from './app/config/pwa'
import { appDescription } from './app/constants/index'
import { globalSearchBootScript } from './app/utils/global-search-boot'
import { remarkCloseComponentTags } from './app/utils/remark-close-component-tags'
import { remarkMath } from './app/utils/remark-math'
import { remarkMermaid } from './app/utils/remark-mermaid'
import { resolveTuffexDevMode } from './build/tuffex-dev-mode'
import { filterContentComponentsTemplate } from './build/nexus-content-components'
import { nexusPageMetaFastPathPlugin } from './build/nexus-page-meta-fast-path'
import { removeRouteLocalPageComponents } from './build/nexus-page-routes'
import { createNexusPrerenderRoutes } from './build/nexus-prerender-routes'
import { contentApiRouteExcludes, createStaticCacheRouteRules } from './build/nexus-static-routes.mjs'
import { tuffexOnDemandStylePlugin } from '../../packages/tuffex/packages/script/build/on-demand-style-plugin'
import { createNexusCodeSplittingConfig } from './build/nexus-manual-chunks'

loadEnv({ path: '.env' })
loadEnv({ path: `.env.${process.env.NODE_ENV ?? 'development'}` })
loadEnv({ path: '.env.sentry-build-plugin' })
loadEnv({ path: '.env.local', override: true })
loadEnv({ path: `.env.${process.env.NODE_ENV ?? 'development'}.local`, override: true })

const isDev = process.env.NODE_ENV !== 'production'
const useCloudflareDev = isDev && (process.env.NUXT_USE_CLOUDFLARE_DEV === 'true' || process.env.NITRO_PRESET === 'cloudflare-pages')
const currentDir = dirname(fileURLToPath(import.meta.url))
const DEFERRED_CHUNK_PRELOAD_RE = /(?:^|\/)(?:sentry|vendor-three|mermaid|echarts|workbox|avatar-editor|AvatarEditor)/i
const CRITICAL_PRELOAD_CHUNK_NAMES = new Set([
  'nuxt-vue-core',
  'docs-layout',
  'nexus-header-controls',
  'tuffex-utils',
])
const CRITICAL_PRELOAD_KEY_RE = /^(?:pages\/|layouts\/)|(?:MDCRenderer|ContentRenderer|TuffCodeBlock)\.vue$/
const workspaceRoot = resolve(currentDir, '../..')
const tuffBusinessSourceEntry = resolve(currentDir, '../../packages/tuff-business/src/index.ts')
const tuffexComponentsSourceRoot = resolve(currentDir, '../../packages/tuffex/packages/components/src')
const tuffexDistRoot = resolve(currentDir, '../../packages/tuffex/dist/es')
const tuffexDistEntry = resolve(tuffexDistRoot, 'index.js')
const tuffexDevMode = resolveTuffexDevMode({
  // Vitest imports nuxt.config.ts for static config assertions without starting a dev server;
  // do not make those config-only tests depend on an ignored build artifact.
  isDev: isDev && process.env.NODE_ENV !== 'test',
  env: process.env,
  distEntryExists: existsSync(tuffexDistEntry),
  autoFallback: true,
})
const useTuffexSource = tuffexDevMode === 'source'
const tuffexSourceEntry = resolve(currentDir, '../../packages/tuffex/packages/components/src/index.ts')
const tuffexBaseStyleEntry = useTuffexSource
  ? resolve(currentDir, '../../packages/tuffex/packages/components/style/index.scss')
  : resolve(tuffexDistRoot, 'base.css')
const tuffexComponentSourceEntry = `${tuffexComponentsSourceRoot}/$1/index.ts`
const tuffexComponentDistEntry = `${tuffexDistRoot}/$1/index.js`
const tuffexComponentEntry = useTuffexSource ? tuffexComponentSourceEntry : tuffexComponentDistEntry
const tuffexComponentAutoImportEntry = tuffexComponentEntry
const tuffexComponentStyleEntry = resolve(tuffexDistRoot, '$1/style.css')
const tuffexComponentSourceTypePathEntry = `${tuffexComponentsSourceRoot}/*/index.ts`
const tuffexComponentDistTypePathEntry = `${tuffexDistRoot}/*/index.d.ts`
const tuffexComponentTypePathEntry = useTuffexSource
  ? tuffexComponentSourceTypePathEntry
  : tuffexComponentDistTypePathEntry
const tuffexComponentStyleTypePathEntry = resolve(tuffexDistRoot, '*/style.css')
const tuffexUtilsSourceRoot = resolve(currentDir, '../../packages/tuffex/packages/utils')
const tuffexUtilsEntry = resolve(tuffexUtilsSourceRoot, 'index.ts')
const tuffexDistUtilsEntry = useTuffexSource
  ? tuffexUtilsEntry
  : resolve(tuffexDistRoot, 'utils/index.js')
const tuffexUtilsSubpathEntry = useTuffexSource
  ? `${tuffexUtilsSourceRoot}/$1.ts`
  : `${resolve(tuffexDistRoot, 'utils/internal')}/$1.js`
const tuffexUtilsSubpathTypePathEntry = useTuffexSource
  ? `${tuffexUtilsSourceRoot}/*.ts`
  : `${resolve(tuffexDistRoot, 'packages/tuffex/packages/utils')}/*.d.ts`
const tuffexUtilsDirectNitroAliases = Object.fromEntries(
  [
    'form-host',
    'z-index-manager',
    'use-indicator-box',
    'use-jelly-indicator',
    'animation/jelly',
    'animation/spring',
  ].map(subpath => [
    `@talex-touch/tuffex/utils/${subpath}`,
    useTuffexSource
      ? resolve(tuffexUtilsSourceRoot, `${subpath}.ts`)
      : resolve(tuffexDistRoot, `utils/internal/${subpath}.js`),
  ]),
)
const tuffexLayer2Specs = [
  { slug: 'tuffex-fx', alias: '@tuffex-fx-components' },
  { slug: 'tuffex-charts', alias: '@tuffex-charts-components' },
] as const

const tuffexLayer2ViteAliases = tuffexLayer2Specs.flatMap(({ slug, alias }) => {
  const srcRoot = resolve(currentDir, `../../packages/${slug}/src`)
  const distRoot = resolve(currentDir, `../../packages/${slug}/dist`)
  const entryBase = useTuffexSource ? `${srcRoot}/$1/index.ts` : `${distRoot}/$1/index.js`
  return [
    { find: new RegExp(`^${alias}/(.+)$`), replacement: entryBase },
    { find: new RegExp(`^@talex-touch/${slug}$`), replacement: useTuffexSource ? resolve(srcRoot, 'index.ts') : resolve(distRoot, 'index.js') },
    { find: new RegExp(`^@talex-touch/${slug}/style\\.css$`), replacement: resolve(distRoot, 'style.css') },
    { find: new RegExp(`^@talex-touch/${slug}/([^/]+)/style\\.css$`), replacement: resolve(distRoot, '$1/style.css') },
    { find: new RegExp(`^@talex-touch/${slug}/([a-z0-9-]+)$`), replacement: entryBase },
  ]
})

const tuffexLayer2TsPaths: Record<string, string[]> = Object.fromEntries(
  tuffexLayer2Specs.flatMap(({ slug, alias }) => {
    const srcRoot = resolve(currentDir, `../../packages/${slug}/src`)
    const distRoot = resolve(currentDir, `../../packages/${slug}/dist`)
    const compType = useTuffexSource ? `${srcRoot}/*/index.ts` : `${distRoot}/*/index.d.ts`
    return [
      [`${alias}/*`, [compType]],
      [`@talex-touch/${slug}`, [useTuffexSource ? resolve(srcRoot, 'index.ts') : resolve(distRoot, 'index.d.ts')]],
      [`@talex-touch/${slug}/style.css`, [resolve(distRoot, 'style.css')]],
      [`@talex-touch/${slug}/*/style.css`, [resolve(distRoot, '*/style.css')]],
      [`@talex-touch/${slug}/*`, [compType]],
    ]
  }),
)

const requireFromConfig = createRequire(import.meta.url)

/**
 * Both aliases deliberately reach past a package's own resolution, and must keep doing so:
 *
 * - @panva/hkdf's exports map sends `worker`/`workerd` to dist/web/index.js. The Cloudflare build
 *   needs the node/cjs build instead (44c406d2a), so resolving the bare specifier here would undo
 *   that fix rather than tidy it up.
 * - next-auth v4 does not export ./core at all — the alias exists precisely to reach an internal.
 *
 * What they must not do is assume `shamefully-hoist=true` has placed the package at a literal
 * path. Locating the package through the resolver and joining the subpath keeps the intent while
 * working under a strict pnpm layout too (#597).
 */
const hkdfCompatEntry = resolve(
  dirname(requireFromConfig.resolve('@panva/hkdf/package.json')),
  'dist/node/cjs/index.js',
)
const nextAuthCoreEntry = resolve(
  dirname(requireFromConfig.resolve('next-auth')),
  'core/index.js',
)
const vueDevtoolsApiNoopEntry = resolve(currentDir, 'app/utils/vue-devtools-api-noop.ts')
const isProd = process.env.NODE_ENV === 'production'
const isNuxtDevCli = process.argv.includes('dev')
const enableEslintModule = !isDev || !isNuxtDevCli || isEnvFlagEnabled(process.env.NUXT_ENABLE_ESLINT_MODULE)
const useVueDevtoolsApiNoop = isDev && process.env.NUXT_DISABLE_VUE_DEVTOOLS_API_NOOP !== 'true'
const enablePwaModule = isProd || process.env.VITE_PLUGIN_PWA === 'true'
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN
const enableSentry = isProd || isEnvFlagEnabled(process.env.NUXT_ENABLE_SENTRY)
const disableSentry = !enableSentry || process.env.NUXT_DISABLE_SENTRY === 'true'
const enableSentrySourceMaps = Boolean(sentryAuthToken)
  && !disableSentry
  && isEnvFlagEnabled(process.env.NUXT_ENABLE_SENTRY_SOURCEMAPS)
if (process.env.CF_PAGES === '1') {
  // A Pages build log lists its plain variables but never its secrets, so this line is the only
  // record of whether the source maps were uploaded and, if not, which half was missing.
  console.info(`[sentry] source map upload ${enableSentrySourceMaps ? 'on' : 'off'} (auth token ${sentryAuthToken ? 'set' : 'unset'}, NUXT_ENABLE_SENTRY_SOURCEMAPS ${isEnvFlagEnabled(process.env.NUXT_ENABLE_SENTRY_SOURCEMAPS) ? 'on' : 'off'})`)
}
/**
 * Which deployment Sentry events come from, and the commit they were built from, for client and
 * server alike. Without them, Preview and production errors were indistinguishable and no release
 * tied an event to its source. Pages builds report their branch and commit; the local Preview deploy
 * names its environment (`build/preview-deploy.mjs`).
 */
const sentryEnvironment = process.env.NUXT_PUBLIC_SENTRY_ENVIRONMENT
  || (process.env.CF_PAGES === '1'
    ? (['master', 'main'].includes(process.env.CF_PAGES_BRANCH ?? '') ? 'production' : 'preview')
    : (isProd ? 'production' : 'development'))
const sentryRelease = process.env.NUXT_PUBLIC_SENTRY_RELEASE
  || process.env.CF_PAGES_COMMIT_SHA
  || readGitCommit()

function readGitCommit(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: currentDir, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  }
  catch {
    return ''
  }
}
const disableNitroMinify = process.env.NUXT_DISABLE_NITRO_MINIFY === 'true'
const disableSsr = process.env.NUXT_DISABLE_SSR === 'true'
const disablePrerender = process.env.NUXT_DISABLE_PRERENDER === 'true'
const ssrEnabled = isProd ? true : !disableSsr
const enablePayloadExtraction = process.env.NUXT_ENABLE_PAYLOAD_EXTRACTION === 'true'
const enableNitroSourceMap = isEnvFlagEnabled(process.env.NUXT_ENABLE_NITRO_SOURCEMAP)
const disableNitroSourceMap = process.env.NUXT_DISABLE_NITRO_SOURCEMAP === 'true'
const nitroSourceMap = disableNitroSourceMap
  ? false
  : enableNitroSourceMap
    ? true
    : enableSentrySourceMaps
      ? undefined
      : false
const authSecret = process.env.AUTH_SECRET || (isDev ? 'tuff-dev-secret' : undefined)

function isNexusAutoImportScannable(file: string) {
  const normalized = file.replace(/\\/g, '/')
  return !normalized.endsWith('/server/utils/billing/index.ts')
    && !normalized.endsWith('/shared/utils/docs-path.ts')
    && !normalized.endsWith('/server/utils/telemetryRetentionCore.ts')
}

function isSidebaseAuthClientPlugin(file: string | undefined) {
  if (!file)
    return false

  const normalized = file.replace(/\\/g, '/').replace(/\.js$/, '')
  return normalized.endsWith('/@sidebase/nuxt-auth/dist/runtime/plugin')
    || (normalized.includes('/@sidebase+nuxt-auth') && normalized.endsWith('/dist/runtime/plugin'))
}

function isSidebaseAuthMiddleware(name: string | undefined, file: string | undefined) {
  if ((name !== 'auth' && name !== 'sidebase-auth') || !file)
    return false

  const normalized = file.replace(/\\/g, '/').replace(/\.js$/, '')
  return normalized.endsWith('/@sidebase/nuxt-auth/dist/runtime/middleware/auth')
    || normalized.endsWith('/@sidebase/nuxt-auth/dist/runtime/middleware/sidebase-auth')
    || (normalized.includes('/@sidebase+nuxt-auth') && (
      normalized.endsWith('/dist/runtime/middleware/auth')
      || normalized.endsWith('/dist/runtime/middleware/sidebase-auth')
    ))
}

function removeSidebaseAuthAppRuntime(app: {
  plugins: Array<{ src?: string }>
  middleware: Array<{ name?: string, path?: string }>
}) {
  for (let index = app.plugins.length - 1; index >= 0; index -= 1) {
    if (isSidebaseAuthClientPlugin(app.plugins[index]?.src))
      app.plugins.splice(index, 1)
  }

  for (let index = app.middleware.length - 1; index >= 0; index -= 1) {
    const middleware = app.middleware[index]
    if (isSidebaseAuthMiddleware(middleware?.name, middleware?.path))
      app.middleware.splice(index, 1)
  }
}

function isEnvFlagEnabled(value?: string) {
  if (!value)
    return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on'
}

/** Short content hash of a file, for a cache key that has to change whenever the file does. */
function fileRevision(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12)
}

/**
 * The two client plugins `@sentry/nuxt` registers: a template that `await import`s
 * `sentry.client.config.ts`, and the integrations plugin that depends on it. Both run before
 * the app mounts, which put the SDK download on the hydration critical path of every page.
 * `app/plugins/sentry-deferred.client.ts` does their job after mount instead, so they are
 * dropped here. Server-side Sentry (source maps, request handler) is untouched.
 */
function isSentryClientPlugin(file: string | undefined) {
  if (!file)
    return false

  const normalized = file.replace(/\\/g, '/').replace(/\.m?(?:js|ts)$/, '')
  return normalized.endsWith('/sentry-client-config')
    || normalized.endsWith('/@sentry/nuxt/build/module/runtime/plugins/sentry.client')
    || (normalized.includes('/@sentry+nuxt') && normalized.endsWith('/runtime/plugins/sentry.client'))
    || (disableSentry && normalized.endsWith('/app/plugins/sentry-deferred.client'))
}

function removeSentryClientPlugins(app: { plugins: Array<{ src?: string }> }) {
  for (let index = app.plugins.length - 1; index >= 0; index -= 1) {
    if (isSentryClientPlugin(app.plugins[index]?.src))
      app.plugins.splice(index, 1)
  }
}

const riskControlFeatureEnabled = isEnvFlagEnabled(
  process.env.NUXT_PUBLIC_RISK_CONTROL_ENABLED || process.env.NEXUS_EXPERIMENTAL_RISK_ENABLED,
)
const nitroTypegenRouteExcludes = [
  '/api/dashboard/provider-registry/providers/:id/capabilities',
  '/api/dashboard/provider-registry/providers/:id/capabilities/:capabilityId',
]
const nexusPrerenderRoutes = (isDev || disablePrerender)
  ? []
  : createNexusPrerenderRoutes(currentDir)

export default defineNuxtConfig({
  modules: [
    '@unocss/nuxt',
    '@pinia/nuxt',
    '@nuxtjs/color-mode',
    ...(enablePwaModule ? ['@vite-pwa/nuxt'] : []),
    ...(enableEslintModule ? ['@nuxt/eslint'] : []),
    '@nuxt/content',
    '@nuxtjs/i18n',
    '@sidebase/nuxt-auth',
    ...(disableSentry ? [] : ['@sentry/nuxt/module']),
    ...(useCloudflareDev ? ['nitro-cloudflare-dev'] : []),
  ],
  ssr: ssrEnabled,

  components: {
    dirs: [
      {
        path: '~/components/global',
        global: true,
      },
      {
        path: '~/components',
        ignore: [
          'content/TuffCodeBlockRenderer.vue',
          'store/**',
          'tuff/**',
        ],
      },
    ],
  },

  imports: {
    dirsScanOptions: {
      fileFilter: isNexusAutoImportScannable,
    },
  },

  devtools: {
    enabled: false,
  },

  app: {
    head: {
      viewport: 'width=device-width,initial-scale=1',
      link: [
        { rel: 'icon', href: '/favicon.ico', sizes: 'any' },
        { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      ],
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'description', content: appDescription },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'theme-color', media: '(prefers-color-scheme: light)', content: 'white' },
        { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: '#222222' },
      ],
      script: [
        // Answers the search trigger and shortcuts until the app has mounted.
        { key: 'nexus-search-boot', innerHTML: globalSearchBootScript },
      ],
    },
  },

  css: [tuffexBaseStyleEntry],

  colorMode: {
    classSuffix: '',
  },

  content: {
    experimental: {
      // Prefer better-sqlite3 over node:sqlite. nativeSqlite hangs content
      // indexing on this host (100% CPU microtask loop while parsing .mdc).
      sqliteConnector: 'better-sqlite3',
      nativeSqlite: false,
    },
    build: {
      markdown: {
        remarkPlugins: {
          'remark-mermaid': {
            src: resolve(currentDir, './app/utils/remark-mermaid'),
            instance: remarkMermaid,
          },
          // `<TuffDocSourceLink />` stays open in the HTML parse and swallows every section after
          // it; this closes such tags first (see the plugin). A remark plugin rather than a
          // `content:file:beforeParse` hook on purpose: @nuxt/content keys its parse cache on these
          // markdown options plus the file, so a hook would never reach a page that was already
          // cached. The key sees a function only by its own source text, so `revision` hashes the
          // whole plugin file: an edit anywhere in it re-parses every page on the next start.
          // `src` also hands the plugin to MDC's runtime `parseMarkdown`, which a hook never sees.
          'remark-close-component-tags': {
            src: resolve(currentDir, './app/utils/remark-close-component-tags'),
            instance: remarkCloseComponentTags,
            options: { revision: fileRevision(resolve(currentDir, './app/utils/remark-close-component-tags.ts')) },
          },
          // `$…$` and `$$…$$` rendered by KaTeX at parse time; `revision` as above.
          'remark-math': {
            src: resolve(currentDir, './app/utils/remark-math'),
            instance: remarkMath,
            options: { revision: fileRevision(resolve(currentDir, './app/utils/remark-math.ts')) },
          },
        },
        highlight: false,
        toc: {
          depth: 4,
          searchDepth: 4,
        },
      },
    },
  },

  runtimeConfig: {
    auth: {
      secret: authSecret,
      origin: process.env.AUTH_ORIGIN,
      github: {
        clientId: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET,
      },
      linuxdo: {
        clientId: process.env.LINUXDO_CLIENT_ID,
        clientSecret: process.env.LINUXDO_CLIENT_SECRET,
        issuer: process.env.LINUXDO_ISSUER,
      },
      email: {
        from: process.env.AUTH_EMAIL_FROM,
      },
    },
    riskControl: {
      enabled: riskControlFeatureEnabled,
    },
    exchangeRate: {
      apiKey: process.env.EXCHANGE_RATE_API_KEY,
      baseUrl: process.env.EXCHANGE_RATE_BASE_URL || 'https://v6.exchangerate-api.com/v6',
      ttlMs: Number(process.env.EXCHANGE_RATE_TTL_MS || 8 * 60 * 60 * 1000),
      timeoutMs: Number(process.env.EXCHANGE_RATE_TIMEOUT_MS || 10000),
      historyRetentionDays: Number(process.env.EXCHANGE_RATE_HISTORY_RETENTION_DAYS || 0),
      storeRateRows: process.env.EXCHANGE_RATE_STORE_RATE_ROWS !== 'false',
    },
    providerRegistry: {
      secureStoreKey: process.env.PROVIDER_REGISTRY_SECURE_STORE_KEY,
    },
    notificationCredentials: {
      secureStoreKey: process.env.NOTIFICATION_SECURE_STORE_KEY,
    },
    notificationWebPush: {
      publicKey: process.env.NOTIFICATION_WEB_PUSH_PUBLIC_KEY,
    },
    storageCredentials: {
      secureStoreKey: process.env.STORAGE_SECURE_STORE_KEY,
    },
    releaseDownload: {
      // Two distinct provenances, kept distinct: a dedicated secret is used verbatim so operators
      // can rotate it predictably, while the AUTH_SECRET fallback is domain-separated in
      // releaseDownloadSignature.ts rather than signing downloads with session-signing bytes.
      secret: process.env.RELEASE_DOWNLOAD_SIGNING_SECRET || '',
      fallbackSecret: authSecret,
      signedTtlSeconds: Number(process.env.RELEASE_DOWNLOAD_SIGNED_TTL_SECONDS || 15 * 60),
      // Deliberate availability tradeoff, not an oversight. attachSignatureUrls
      // (server/utils/releaseSignature.ts:22) publishes the unsigned path as `fallbackDownloadUrl`,
      // and the desktop updater retries it once the 15-minute signed URL expires
      // (apps/core-app/src/main/modules/update/update-system.ts:226). Failing closed here would
      // break slow and resumed downloads of Nexus-hosted assets.
      allowUnsignedFallback: process.env.RELEASE_DOWNLOAD_ALLOW_UNSIGNED_FALLBACK !== 'false',
    },
    appAuthJwtSecret: process.env.APP_AUTH_JWT_SECRET,
    adminBootstrap: {
      secret: process.env.ADMINSECRET || process.env.ADMIN_SECRET,
    },
    adminControl: {
      breakglassEnabled: process.env.ADMIN_BREAKGLASS_ENABLED !== 'false',
      controlPlaneProtectedEnabled: process.env.ADMIN_CONTROL_PLANE_PROTECTED_ENABLED !== 'false',
      dualControlEnabled: process.env.ADMIN_DUAL_CONTROL_ENABLED !== 'false',
      preserveInExtremeEnabled: process.env.ADMIN_PRESERVE_IN_EXTREME_ENABLED !== 'false',
      emergencyJwtSecret: process.env.ADMIN_EMERGENCY_JWT_SECRET,
      pepper: process.env.ADMIN_CONTROL_PLANE_PEPPER,
      emergencyIssuerVersion: process.env.ADMIN_EMERGENCY_ISSUER_VERSION || 'v1',
      oobAccessClientId: process.env.ADMIN_CF_ACCESS_CLIENT_ID,
      oobAccessClientSecret: process.env.ADMIN_CF_ACCESS_CLIENT_SECRET,
      oobMtlsEnabled: process.env.ADMIN_OOB_MTLS_ENABLED === 'true',
      oobMtlsFingerprints: process.env.ADMIN_OOB_MTLS_FINGERPRINTS || '',
      defaultDefenseMode: process.env.ADMIN_DEFAULT_DEFENSE_MODE || 'NORMAL',
    },
    public: {
      // Read by `app/plugins/sentry-deferred.client.ts`: the module's own client plugins are
      // removed in `app:resolve`, so this is what tells the deferred loader whether Sentry is
      // on for this build at all.
      sentryClientEnabled: !disableSentry,
      sentryEnvironment,
      sentryRelease,
      docs: {
        asideCardChrome: process.env.NUXT_PUBLIC_DOCS_ASIDE_CARD_CHROME,
      },
      riskControl: {
        enabled: riskControlFeatureEnabled,
      },
      notificationWebPush: {
        publicKey: process.env.NOTIFICATION_WEB_PUSH_PUBLIC_KEY,
      },
      // Absolute origin for canonical / og:url / hreflang / JSON-LD. These must not
      // come from the request: during Nitro prerender there is no real host, so
      // useRequestURL() yields http://localhost and every prerendered page shipped
      // that as its canonical (#679).
      siteUrl: process.env.NUXT_PUBLIC_SITE_URL || 'https://tuff.tagzxia.com',
    },
  },

  build: {
    transpile: [
      '@talex-touch/tuff-business',
      '@talex-touch/utils',
      '@talex-touch/tuffex',
      '@talex-touch/tuffex-core',
      '@talex-touch/tuffex-fx',
      '@talex-touch/tuffex-charts',
    ],
  },

  routeRules: {
    '/terms': { redirect: '/license' },
    '/updates': { disableServerSideAuth: true },
    '/updates/**': { disableServerSideAuth: true },
    '/admin': { ssr: false },
    '/admin/**': { ssr: false },
    '/dashboard': { ssr: false },
    '/dashboard/**': { ssr: false },
    // Edge cache headers for prerendered docs HTML/JSON and i18n messages; see the
    // constants for the window and why. Static responses only — the Worker keeps its own.
    ...createStaticCacheRouteRules(),
  } as Record<string, Record<string, unknown>>,

  future: {
    compatibilityVersion: 4,
  },

  experimental: {
    // When using generate, payload JS assets are included in the SW precache manifest
    // but missing on offline; keep payload extraction disabled until that is fixed.
    defaults: {
      nuxtLink: {
        prefetch: true,
        prefetchOn: {
          visibility: false,
          interaction: true,
        },
      },
    },
    lazyHydration: true,
    emitRouteChunkError: 'automatic-immediate',
    payloadExtraction: enablePayloadExtraction,
    renderJsonPayloads: true,
    typedPages: true,
  },

  compatibilityDate: '2024-09-23',

  nitro: {
    minify: !disableNitroMinify,
    sourceMap: nitroSourceMap,
    imports: {
      dirsScanOptions: {
        fileFilter: isNexusAutoImportScannable,
      },
    },
    hooks: {
      'types:extend'(types) {
        for (const route of nitroTypegenRouteExcludes)
          delete types.routes[route]
      },
    },
    alias: {
      '@panva/hkdf': hkdfCompatEntry,
      'next-auth/core': nextAuthCoreEntry,
      ...tuffexUtilsDirectNitroAliases,
      '@talex-touch/tuffex/utils': tuffexDistUtilsEntry,
    },
    preset: isDev && !useCloudflareDev ? 'node-server' : 'cloudflare-pages',
    cloudflare: {
      pages: {
        routes: {
          // Pages caps _routes.json at 100 entries and nitro fills it with one entry per
          // prerendered file; the static docs JSON twins alone are over a thousand, so they
          // must be covered by a pattern or most of them silently fall back to the Worker.
          // `/en/docs/*` also covers the nested raw-Markdown twins; the root ones
          // (`/en/docs.md`) sit outside it and need their own entry, or they reach a Worker
          // that has no filesystem to read the source from.
          //
          // The unprefixed docs entry points are answered by `_redirects` (see
          // `docsStaticRedirects`), and Pages only applies that file to requests it serves
          // itself. Left in the Worker's share, `/docs/*` reached `docs-legacy-redirect.ts`
          // first and the static rules never fired — measured 3–5 s per redirect from CN.
          exclude: [
            '/assets/*',
            '/shots/*',
            '/videos/*',
            '/vendor/*',
            '/geo/*',
            '/_i18n/*',
            '/__nuxt_content/*',
            '/llms.txt',
            '/docs',
            '/docs/*',
            '/en/docs',
            '/en/docs.md',
            '/en/docs/*',
            '/zh/docs',
            '/zh/docs.md',
            '/zh/docs/*',
            '/api/docs/page/*',
            '/api/docs/navigation/*',
            '/api/docs/search/*',
            '/api/docs/sidebar-components/*',
            // The prerendered policy documents, one pattern each (see `contentApiRouteExcludes`).
            ...contentApiRouteExcludes,
          ],
        },
      },
    },
    ...(useCloudflareDev
      ? {
        cloudflareDev: {
          environment: process.env.CLOUDFLARE_DEV_ENVIRONMENT,
          configPath: resolve(workspaceRoot, 'wrangler.toml'),
          persistDir: resolve(workspaceRoot, '.wrangler/state/v3'),
        },
        }
      : {}),
    esbuild: {
      options: {
        target: 'esnext',
      },
    },
    prerender: disablePrerender
      ? {
          autoSubfolderIndex: false,
          crawlLinks: false,
          ignore: ['/**'],
          routes: [],
        }
      : {
          // Emit `<route>.html`, not `<route>/index.html`. Cloudflare Pages serves the
          // subfolder form only at `/route/` and answers the slash-less URL — the one
          // every in-app link, canonical and alternate tag uses — with a 308. Measured
          // from CN that redirect alone cost 1.8s before the first byte of a docs page.
          autoSubfolderIndex: false,
          crawlLinks: false,
          routes: nexusPrerenderRoutes,
          ignore: ['/hi'],
        },
  },

  vite: {
    define: {
      __SENTRY_DEBUG__: false,
      __SENTRY_TRACING__: false,
      __RRWEB_EXCLUDE_IFRAME__: true,
      __RRWEB_EXCLUDE_SHADOW_DOM__: true,
      __SENTRY_EXCLUDE_REPLAY_WORKER__: true,
    },
    build: {
      // Preload critical boot and route chunks while keeping deferred heavy libraries strictly lazy.
      modulePreload: {
        polyfill: false,
        resolveDependencies(_filename, deps) {
          return deps.filter(d => d.endsWith('.css') || !DEFERRED_CHUNK_PRELOAD_RE.test(d))
        },
      },
      // Vite 8 defaults CSS minification to lightningcss, which rejects UnoCSS-generated
      // attribute selectors containing unquoted `=""` values; keep esbuild CSS minification
      // matching the Vite 7 pipeline.
      cssMinify: 'esbuild',
      chunkSizeWarningLimit: 600,
    },
    optimizeDeps: {
      include: [
        '@vueuse/core',
        '@talex-touch/tuffex > @floating-ui/vue',
        // Nested specifier so pnpm strict layout resolves @floating-ui/dom cleanly
        // and Vite's tryOptimizedResolve satisfies tuffex-core / tuffex-react overlays without a cold reload.
        '@talex-touch/tuffex-core > @floating-ui/dom',
      ],
    },
    resolve: {
      alias: [
        { find: /^@panva\/hkdf$/, replacement: hkdfCompatEntry },
        { find: /^next-auth\/core$/, replacement: nextAuthCoreEntry },
        ...(useVueDevtoolsApiNoop ? [{ find: /^@vue\/devtools-api$/, replacement: vueDevtoolsApiNoopEntry }] : []),
        { find: /^@talex-touch\/tuff-business$/, replacement: tuffBusinessSourceEntry },
        ...tuffexLayer2ViteAliases,
        { find: /^@tuffex-components\/(.+)$/, replacement: tuffexComponentAutoImportEntry },
        { find: /^@talex-touch\/tuffex$/, replacement: useTuffexSource ? tuffexSourceEntry : tuffexDistEntry },
        { find: /^@talex-touch\/tuffex\/mixins\.scss$/, replacement: resolve(currentDir, '../../packages/tuffex/packages/components/style/mixins.scss') },
        { find: /^@talex-touch\/tuffex\/utils\/(.+)$/, replacement: tuffexUtilsSubpathEntry },
        { find: /^@talex-touch\/tuffex\/utils$/, replacement: tuffexDistUtilsEntry },
        { find: /^@talex-touch\/tuffex\/base\.css$/, replacement: tuffexBaseStyleEntry },
        { find: /^@talex-touch\/tuffex\/([^/]+)\/style\.css$/, replacement: tuffexComponentStyleEntry },
        { find: /^@talex-touch\/tuffex\/([a-z0-9-]+)$/, replacement: tuffexComponentEntry },
      ],
    },
    plugins: [
      nexusPageMetaFastPathPlugin(resolve(currentDir, 'app/pages')),
      tuffexOnDemandStylePlugin({
        enabled: tuffexDevMode === 'dist',
        componentDistRoot: tuffexDevMode === 'dist' ? tuffexDistRoot : undefined,
      }),
    ],
    server: {
      fs: {
        allow: [workspaceRoot],
      },
      hmr: {
        overlay: false,
      },
    },
  },

  typescript: {
    tsConfig: {
      compilerOptions: {
        paths: {
          '@talex-touch/tuff-business': [tuffBusinessSourceEntry],
          ...tuffexLayer2TsPaths,
          '@tuffex-components/*': [tuffexComponentTypePathEntry],
          '@talex-touch/tuffex': [useTuffexSource ? tuffexSourceEntry : tuffexDistEntry],
          '@talex-touch/tuffex/base.css': [tuffexBaseStyleEntry],
          '@talex-touch/tuffex/*/style.css': [tuffexComponentStyleTypePathEntry],
          '@talex-touch/tuffex/utils/*': [tuffexUtilsSubpathTypePathEntry],
          '@talex-touch/tuffex/utils': [tuffexDistUtilsEntry],
          '@talex-touch/tuffex/*': [tuffexComponentTypePathEntry],
        },
      },
    },
  },

  debug: false,

  hooks: {
    // Configure Rolldown `codeSplitting` (minSize: 8192, non-recursive explicit groups) on
    // client builds only so tiny shared chunks coalesce without ever grouping `vendor-*` chunks
    // that absorb Vue runtime or folding landing assets into shared runtime chunks.
    'vite:extendConfig'(config, { isClient }) {
      if (!isClient)
        return
      const mutableConfig = config as {
        build?: {
          rolldownOptions?: Record<string, unknown>
          rollupOptions?: Record<string, unknown>
        }
      }
      mutableConfig.build ??= {}
      const rolldown = mutableConfig.build.rolldownOptions ?? mutableConfig.build.rollupOptions ?? {}
      const existingOutput = (rolldown.output && !Array.isArray(rolldown.output)
        ? { ...(rolldown.output as Record<string, unknown>) }
        : {}) as Record<string, unknown>
      delete existingOutput.manualChunks
      mutableConfig.build.rolldownOptions = {
        ...rolldown,
        preserveEntrySignatures: false,
        output: {
          ...existingOutput,
          codeSplitting: createNexusCodeSplittingConfig(),
        },
      }
    },
    // vue-bundle-renderer 2.5 (Nuxt 4.5.2+) sets `prefetch: true` on every non-font chunk and
    // `preload: true` on every transitive JS chunk in normalizeViteManifest(), spamming `<head>`
    // with 30–60 tiny leaf/secondary `<link rel="modulepreload">` tags (including deferred libs
    // and secondary widgets like AvatarEditor / floating-ui). Keep `prefetch = false` everywhere
    // and restrict JS `<link rel="modulepreload">` strictly to critical boot, core runtime,
    // layout, route page, header, TuffEx utility, and core docs prose chunks so Wave-1 parallel
    // fetch collapses waterfalls without blowing page initial JS budgets (styles stay untouched).
    'build:manifest'(manifest) {
      for (const [key, entry] of Object.entries(manifest)) {
        entry.prefetch = false
        const isScript = entry.resourceType === 'script' || Boolean(entry.file?.endsWith('.js'))
        if (!isScript)
          continue

        const isDeferred = [key, entry.name, entry.file].some(
          part => typeof part === 'string' && DEFERRED_CHUNK_PRELOAD_RE.test(part),
        )
        const isCritical = !isDeferred && (
          Boolean(entry.isEntry)
          || (typeof entry.name === 'string' && CRITICAL_PRELOAD_CHUNK_NAMES.has(entry.name))
          || CRITICAL_PRELOAD_KEY_RE.test(key)
        )
        entry.preload = isCritical
      }
    },
    'app:resolve'(app) {
      removeSidebaseAuthAppRuntime(app)
      removeSentryClientPlugins(app)
    },
    'app:templates'(app) {
      removeSidebaseAuthAppRuntime(app)
      removeSentryClientPlugins(app)
      filterContentComponentsTemplate(app)
    },
    'components:extend'(components) {
      const ignoredContentComponentPatterns = [
        '/app/components/content/TuffCodeBlockRenderer.vue',
        '/app/components/store/',
        '/app/components/tuff/',
        '/@nuxtjs/mdc/dist/runtime/components/prose/',
        '/node_modules/@nuxtjs/mdc/dist/runtime/components/prose/',
      ]

      for (let index = components.length - 1; index >= 0; index -= 1) {
        const filePath = components[index]?.filePath?.replace(/\\/g, '/') ?? ''
        if (ignoredContentComponentPatterns.some(pattern => filePath.includes(pattern)))
          components.splice(index, 1)
      }
    },
    'pages:extend'(pages) {
      removeRouteLocalPageComponents(pages)

      const docsCatchAll = pages.find(page => page.file?.replace(/\\/g, '/').endsWith('/app/pages/docs/[...slug].vue'))
      if (!docsCatchAll?.file)
        return

      pages.push(
        {
          name: 'docs-locale-slug',
          path: '/:docsLocale(en|zh)/docs/:slug(.*)*',
          file: docsCatchAll.file,
        },
        {
          name: 'docs-locale-index',
          path: '/:docsLocale(en|zh)/docs',
          file: docsCatchAll.file,
        },
      )
    },
  },

  auth: {
    isEnabled: true,
    baseURL: '/api/auth',
    provider: {
      type: 'authjs',
      trustHost: true,
    },
  },

  eslint: {
    config: {
      standalone: false,
      nuxt: {
        sortConfigKeys: true,
      },
    },
  },

  i18n: {
    locales: [
      { code: 'en', file: 'en.ts' },
      { code: 'zh', file: 'zh.ts' },
    ],
    restructureDir: 'i18n',
    langDir: 'locales',
    defaultLocale: 'en',
    strategy: 'no_prefix',
    detectBrowserLanguage: false,
    experimental: {
      // Without preload the client fetched `/_i18n/<hash>/<locale>/messages.json` after
      // DOMContentLoaded and hydration waited for it — one full round trip on the critical
      // path of every page, and a second, identical fetch followed from the locale
      // orchestrator. Preloading puts the keys the SSR render used into the HTML instead;
      // stripping keeps that payload to those keys rather than both whole locales.
      preload: true,
      stripMessagesPayload: true,
    },
  },

  pwa,

  sentry: {
    sourcemaps: {
      disable: !enableSentrySourceMaps,
      // The module's own cleanup globs expect `.output/public` and `.output/server`. This preset
      // builds into `dist` — client chunks are copied into `dist/_nuxt`, the Worker goes to
      // `dist/_worker.js` — so without this the uploaded maps would ship with the deployment. The
      // Nitro upload runs last, after the client chunks are copied, so one glob covers both.
      filesToDeleteAfterUpload: ['./dist/**/*.map'],
    },
    sourceMapsUploadOptions: enableSentrySourceMaps
      ? {
          // Sentry slugs are lowercase: `QuotaWish` is how the name is written, not the slug.
          org: 'quotawish',
          project: 'tuff-nexus',
          authToken: sentryAuthToken,
          telemetry: false,
        }
      : {
          enabled: false,
        },
  },
})
