export const WORKSPACE_SCAN_ROOTS = [
  'apps/core-app',
  'apps/nexus-api',
  'apps/nexus-console',
  'apps/tuff-web',
  'packages',
  'plugins',
]

export const LEGACY_SCAN_ROOTS = [
  'apps/core-app/src',
  'apps/core-app/scripts',
  'apps/nexus-api/server',
  'apps/nexus-console/src',
  'apps/tuff-web/app',
  'packages',
  'plugins',
]

export const SCOPE_GUARD_ROOTS = [...WORKSPACE_SCAN_ROOTS]

export const SCOPE_GUARD_EXEMPT_FILES = new Set([
  'apps/core-app/drizzle.config.ts',
  'apps/core-app/electron.vite.config.ts',
  'apps/core-app/eslint.config.mjs',
  'apps/core-app/generator-information.ts',
  'apps/core-app/uno.config.ts',
])

export const DEFAULT_IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  '.nuxt',
  '.wrangler',
  '.output',
  '.vitepress',
  '--port',
  'coverage',
  'tuff',
  '.workflow',
  '.spec-workflow',
  '.serena',
  '.cursor',
  '.cache',
])

export const TARGET_CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.vue',
  '.mjs',
  '.cjs',
])
