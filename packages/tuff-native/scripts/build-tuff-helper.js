'use strict'

const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const process = require('node:process')

const workspaceDir = path.resolve(__dirname, '..')
const crateDir = path.join(workspaceDir, 'tuff-helper')
const manifestPath = path.join(crateDir, 'Cargo.toml')
const packagedOutDir = path.join(workspaceDir, 'build', 'Release')
const macosDeploymentTarget = '12.3'
const macosSigningIdentifier = 'com.tagzxia.app.tuff.helper'

const args = process.argv.slice(2)
let explicitTarget = null
let explicitFeatures = null

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === '--universal') {
    throw new Error(
      'macOS tuff-helper targets Apple Silicon (aarch64-apple-darwin) only; --universal is no longer supported',
    )
  }
  if (arg === '--target') {
    const val = args[i + 1]
    if (!val || val.startsWith('--')) {
      throw new Error('--target requires a Rust target triple')
    }
    explicitTarget = val
    i += 1
    continue
  }
  if (arg === '--features') {
    const val = args[i + 1]
    if (!val || val.startsWith('--')) {
      throw new Error('--features requires a comma-separated feature list')
    }
    explicitFeatures = val
    i += 1
    continue
  }
  throw new Error('Usage: build-tuff-helper.js [--target <rust-target>] [--features <list>]')
}

if (explicitTarget === 'x86_64-apple-darwin') {
  throw new Error(
    'macOS Intel (x86_64-apple-darwin) is no longer supported; use aarch64-apple-darwin',
  )
}
if (process.platform === 'darwin' && !explicitTarget && process.arch !== 'arm64') {
  throw new Error(
    `Unsupported macOS host architecture "${process.arch}": macOS builds support Apple Silicon (arm64) only`,
  )
}

const isWindowsTarget = explicitTarget
  ? explicitTarget.includes('windows')
  : process.platform === 'win32'
const isMacTarget = explicitTarget
  ? explicitTarget.includes('apple-darwin')
  : process.platform === 'darwin'
const binaryName = isWindowsTarget ? 'tuff-helper.exe' : 'tuff-helper'
const packagedBinaryPath = path.join(packagedOutDir, binaryName)

function resolveCargoTargetRoot() {
  const envTargetDir = process.env.CARGO_TARGET_DIR
  if (typeof envTargetDir === 'string' && envTargetDir.trim().length > 0) {
    return path.resolve(envTargetDir.trim())
  }
  return path.join(crateDir, 'target')
}

function runCargoBuild() {
  const cargoArgs = ['build', '--release', '--manifest-path', manifestPath]
  if (fs.existsSync(path.join(crateDir, 'Cargo.lock'))) {
    cargoArgs.push('--locked')
  }
  if (explicitTarget) {
    cargoArgs.push('--target', explicitTarget)
  }
  if (explicitFeatures) {
    cargoArgs.push('--features', explicitFeatures)
  }

  const cargoEnv = { ...process.env }
  if (isMacTarget && !cargoEnv.MACOSX_DEPLOYMENT_TARGET) {
    cargoEnv.MACOSX_DEPLOYMENT_TARGET = macosDeploymentTarget
  }

  const result = spawnSync('cargo', cargoArgs, {
    cwd: workspaceDir,
    stdio: 'inherit',
    env: cargoEnv,
  })
  if (result.error) {
    throw new Error(`Unable to run cargo: ${result.error.message}`)
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }

  const targetRoot = resolveCargoTargetRoot()
  return explicitTarget
    ? path.join(targetRoot, explicitTarget, 'release', binaryName)
    : path.join(targetRoot, 'release', binaryName)
}

fs.mkdirSync(packagedOutDir, { recursive: true })
const stagingDir = fs.mkdtempSync(path.join(packagedOutDir, '.tuff-helper-'))
try {
  const stagedBinaryPath = path.join(stagingDir, binaryName)
  const builtBinary = runCargoBuild()
  if (!fs.existsSync(builtBinary)) {
    throw new Error(`Expected built tuff-helper binary at ${builtBinary}`)
  }
  fs.copyFileSync(builtBinary, stagedBinaryPath)

  if (!isWindowsTarget) {
    fs.chmodSync(stagedBinaryPath, 0o755)
  }
  if (process.platform === 'darwin' && isMacTarget) {
    execFileSync('lipo', [stagedBinaryPath, '-verify_arch', 'arm64'], { stdio: 'pipe' })
    execFileSync(
      'codesign',
      ['--force', '--sign', '-', '--identifier', macosSigningIdentifier, stagedBinaryPath],
      { stdio: 'inherit' },
    )
  }

  // Atomic rename prevents truncating a binary currently mapped by a live daemon.
  fs.renameSync(stagedBinaryPath, packagedBinaryPath)
}
finally {
  fs.rmSync(stagingDir, { recursive: true, force: true })
}
