export const publishPackages = [
  {
    name: '@talex-touch/tuffex-core',
    path: 'packages/tuffex-core',
    access: 'public',
    buildCommand: 'pnpm -C "packages/tuffex-core" run build',
    testCommand: 'pnpm -C "packages/tuffex-core" test',
  },
  {
    name: '@talex-touch/tuffex',
    path: 'packages/tuffex',
    access: 'public',
    preBuildCommands: [
      'pnpm -C "packages/tuffex-core" run build',
    ],
    buildCommand: 'pnpm -C "packages/tuffex" run build',
    waitForPackages: ['@talex-touch/utils', '@talex-touch/tuffex-core'],
  },
  {
    name: '@talex-touch/tuffex-fx',
    path: 'packages/tuffex-fx',
    access: 'public',
    preBuildCommands: [
      'pnpm -C "packages/tuffex-core" run build',
      'pnpm -C "packages/tuffex" run build',
    ],
    buildCommand: 'pnpm -C "packages/tuffex-fx" run build',
    testCommand: 'pnpm -C "packages/tuffex-fx" test',
    waitForPackages: ['@talex-touch/utils', '@talex-touch/tuffex-core', '@talex-touch/tuffex'],
  },
  {
    name: '@talex-touch/tuffex-ai',
    path: 'packages/tuffex-ai',
    access: 'public',
    preBuildCommands: [
      'pnpm -C "packages/tuffex-core" run build',
      'pnpm -C "packages/tuffex" run build',
    ],
    buildCommand: 'pnpm -C "packages/tuffex-ai" run build',
    testCommand: 'pnpm -C "packages/tuffex-ai" test',
    waitForPackages: ['@talex-touch/utils', '@talex-touch/tuffex-core', '@talex-touch/tuffex'],
  },
  {
    name: '@talex-touch/tuffex-charts',
    path: 'packages/tuffex-charts',
    access: 'public',
    preBuildCommands: [
      'pnpm -C "packages/tuffex-core" run build',
      'pnpm -C "packages/tuffex" run build',
    ],
    buildCommand: 'pnpm -C "packages/tuffex-charts" run build',
    testCommand: 'pnpm -C "packages/tuffex-charts" test',
    waitForPackages: ['@talex-touch/utils', '@talex-touch/tuffex-core', '@talex-touch/tuffex'],
  },
  {
    name: '@talex-touch/tuffex-editors',
    path: 'packages/tuffex-editors',
    access: 'public',
    preBuildCommands: [
      'pnpm -C "packages/tuffex-core" run build',
      'pnpm -C "packages/tuffex" run build',
    ],
    buildCommand: 'pnpm -C "packages/tuffex-editors" run build',
    testCommand: 'pnpm -C "packages/tuffex-editors" test',
    waitForPackages: ['@talex-touch/utils', '@talex-touch/tuffex-core', '@talex-touch/tuffex'],
  },
  {
    name: '@talex-touch/tuffex-terminal',
    path: 'packages/tuffex-terminal',
    access: 'public',
    preBuildCommands: [
      'pnpm -C "packages/tuffex-core" run build',
      'pnpm -C "packages/tuffex" run build',
    ],
    buildCommand: 'pnpm -C "packages/tuffex-terminal" run build',
    testCommand: 'pnpm -C "packages/tuffex-terminal" test',
    waitForPackages: ['@talex-touch/tuffex-core', '@talex-touch/tuffex'],
  },
  {
    name: '@talex-touch/tuffex-react',
    path: 'packages/tuffex-react',
    access: 'public',
    preBuildCommands: [
      'pnpm -C "packages/tuffex-core" run build',
    ],
    buildCommand: 'pnpm -C "packages/tuffex-react" run build',
    testCommand: 'pnpm -C "packages/tuffex-react" test',
    waitForPackages: ['@talex-touch/tuffex-core'],
  },
  {
    name: '@talex-touch/tuffex-wc',
    path: 'packages/tuffex-wc',
    access: 'public',
    preBuildCommands: [
      'pnpm -C "packages/tuffex-core" run build',
      'pnpm -C "packages/tuffex" run build',
      'pnpm -C "packages/tuffex-fx" run build',
      'pnpm -C "packages/tuffex-ai" run build',
      'pnpm -C "packages/tuffex-charts" run build',
      'pnpm -C "packages/tuffex-editors" run build',
      'pnpm -C "packages/tuffex-terminal" run build',
    ],
    buildCommand: 'pnpm -C "packages/tuffex-wc" run build',
    testCommand: 'pnpm -C "packages/tuffex-wc" test',
    waitForPackages: [
      '@talex-touch/utils',
      '@talex-touch/tuffex-core',
      '@talex-touch/tuffex',
      '@talex-touch/tuffex-fx',
      '@talex-touch/tuffex-ai',
      '@talex-touch/tuffex-charts',
      '@talex-touch/tuffex-editors',
      '@talex-touch/tuffex-terminal',
    ],
  },
  {
    name: '@talex-touch/utils',
    path: 'packages/utils',
    access: 'public',
    testCommand: 'pnpm -C "packages/utils" test',
  },
  {
    name: '@talex-touch/unplugin-export-plugin',
    path: 'packages/unplugin-export-plugin',
    access: 'public',
    buildCommand: 'pnpm --filter "@talex-touch/unplugin-export-plugin" run build',
    waitForPackages: ['@talex-touch/utils'],
  },
  {
    name: '@talex-touch/tuff-cli',
    path: 'packages/tuff-cli',
    access: 'public',
    preBuildCommands: [
      'pnpm --filter "@talex-touch/tuff-cli-core" run build',
      'pnpm --filter "@talex-touch/unplugin-export-plugin" run build',
    ],
    buildCommand: 'pnpm --filter "@talex-touch/tuff-cli" run build',
  },
  {
    name: '@talex-touch/tuff-intelligence',
    path: 'packages/tuff-intelligence',
    access: 'public',
    buildCommand: 'pnpm --filter "@talex-touch/tuff-intelligence" run build',
    waitForPackages: ['@talex-touch/utils'],
  },
]

export const ignoredPackages = [
  'apps/core-app',
  'apps/nexus-api',
  'apps/nexus-console',
  'apps/tuff-web',
  'apps/tuffex-docs',
  'packages/test',
  'packages/tuff-business',
  'packages/tuff-cli-core',
  'packages/tuff-native',
  'packages/intelligence-uikit',
  'packages/tuffex/packages/components',
  'plugins/*',
]

export const dependencyFieldPaths = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
  'bundleDependencies',
  'bundledDependencies',
  'overrides',
  'resolutions',
  'pnpm.overrides',
]

/**
 * `workspace:` was always allowed here and `catalog:` was not, which was never a difference
 * in the protocols — pnpm rewrites both when it packs. The asymmetry was a guard against the
 * one package that did not pack with pnpm: `packages/utils` published with a bare
 * `npm publish`, and npm passes `catalog:` through verbatim (#1137, #551).
 *
 * That publish path now goes through publish-package.mjs like every other package, so the
 * guard has nothing left to protect and was rejecting the supported way to use a catalog.
 * `packedForbiddenProtocols` below still forbids `catalog:`, checked against the real
 * tarball — a strictly stronger assertion than reading the source manifest.
 */
export const sourceForbiddenProtocols = [
  'file:',
  'link:',
]

export const packedForbiddenProtocols = [
  'catalog:',
  'workspace:',
  'file:',
  'link:',
]
