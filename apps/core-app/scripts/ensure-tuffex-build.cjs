const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { resolvePnpmBuildInvocation } = require('./lib/touch-translation-runtime-sync')

const TUFFEX_PACKAGE_NAME = '@talex-touch/tuffex'
const REQUIRED_TUFFEX_ARTIFACTS = ['dist/es/index.d.ts', 'dist/es/index.js']
const REQUIRED_TUFFEX_PACKAGES = [
  {
    name: '@talex-touch/tuffex-core',
    dir: path.join('packages', 'tuffex-core'),
    artifacts: ['dist/index.d.ts', 'dist/index.js']
  },
  {
    name: TUFFEX_PACKAGE_NAME,
    dir: path.join('packages', 'tuffex'),
    artifacts: REQUIRED_TUFFEX_ARTIFACTS
  },
  {
    name: '@talex-touch/tuffex-fx',
    dir: path.join('packages', 'tuffex-fx'),
    artifacts: ['dist/index.d.ts', 'dist/index.js']
  },
  {
    name: '@talex-touch/tuffex-ai',
    dir: path.join('packages', 'tuffex-ai'),
    artifacts: ['dist/index.d.ts', 'dist/index.js']
  },
  {
    name: '@talex-touch/tuffex-charts',
    dir: path.join('packages', 'tuffex-charts'),
    artifacts: ['dist/index.d.ts', 'dist/index.js']
  },
  {
    name: '@talex-touch/tuffex-editors',
    dir: path.join('packages', 'tuffex-editors'),
    artifacts: ['dist/index.d.ts', 'dist/index.js']
  },
  {
    name: '@talex-touch/tuffex-terminal',
    dir: path.join('packages', 'tuffex-terminal'),
    artifacts: ['dist/index.d.ts', 'dist/index.js']
  }
]

function isTruthyFlag(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
  return normalized === '1' || normalized === 'true'
}

function hasBuiltPackageArtifacts(workspaceRoot, pkgSpec) {
  const pkgRoot = path.join(workspaceRoot, pkgSpec.dir)
  return pkgSpec.artifacts.every((relativePath) => {
    const fullPath = path.join(pkgRoot, relativePath)
    try {
      const stats = fs.statSync(fullPath)
      return stats.isFile() && stats.size > 0
    } catch {
      return false
    }
  })
}

function hasBuiltTuffexArtifacts(workspaceRoot) {
  return REQUIRED_TUFFEX_PACKAGES.every((pkgSpec) =>
    hasBuiltPackageArtifacts(workspaceRoot, pkgSpec)
  )
}

function shouldSkipTuffexBuild(options = {}) {
  const env = options.env || process.env
  const workspaceRoot = options.workspaceRoot || path.resolve(__dirname, '..', '..', '..')
  if (!isTruthyFlag(env.TUFF_SKIP_TUFFEX_BUILD)) {
    return { skip: false, reason: 'flag-not-set' }
  }
  if (!hasBuiltTuffexArtifacts(workspaceRoot)) {
    return { skip: false, reason: 'artifacts-missing' }
  }
  return { skip: true, reason: 'prebuilt-artifacts-present' }
}

function ensureTuffexBuild(options = {}) {
  const env = options.env || process.env
  const workspaceRoot = options.workspaceRoot || path.resolve(__dirname, '..', '..', '..')
  const decision = shouldSkipTuffexBuild({ env, workspaceRoot })
  if (decision.skip) {
    console.log(
      `[typecheck:web] Reusing prebuilt ${TUFFEX_PACKAGE_NAME} suite artifacts (TUFF_SKIP_TUFFEX_BUILD=1)`
    )
    return { built: false, skipped: true, reason: decision.reason }
  }

  const runPackageBuild =
    options.runPackageBuild ||
    ((packageName) => {
      const { executable, args } = resolvePnpmBuildInvocation(packageName, {
        comSpec: env.ComSpec,
        platform: options.platform
      })
      execFileSync(executable, args, {
        cwd: workspaceRoot,
        env,
        stdio: 'inherit'
      })
    })

  for (const pkgSpec of REQUIRED_TUFFEX_PACKAGES) {
    runPackageBuild(pkgSpec.name)
  }
  return { built: true, skipped: false, reason: decision.reason }
}

module.exports = {
  REQUIRED_TUFFEX_ARTIFACTS,
  REQUIRED_TUFFEX_PACKAGES,
  TUFFEX_PACKAGE_NAME,
  ensureTuffexBuild,
  hasBuiltTuffexArtifacts,
  shouldSkipTuffexBuild
}

if (require.main === module) {
  ensureTuffexBuild()
}
