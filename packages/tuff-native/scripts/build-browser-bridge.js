'use strict'

const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const process = require('node:process')

const workspaceDir = path.resolve(__dirname, '..')
const sourcePath = path.join(workspaceDir, 'native-browser-bridge', 'main.rs')
const outputDir = path.join(workspaceDir, 'build', 'Release')
const metadataPath = path.join(outputDir, '.browser-bridge-build.json')
const args = process.argv.slice(2)
const targetIndex = args.indexOf('--target')
if (args.includes('--universal')) {
  throw new Error('macOS browser bridge targets Apple Silicon (aarch64-apple-darwin) only; --universal is no longer supported')
}
if (
  args.some(
    (arg, index) => arg !== '--target' && !(targetIndex !== -1 && index === targetIndex + 1),
  )
) {
  throw new Error('Usage: build-browser-bridge.js [--target <rust-target>]')
}
if (targetIndex !== -1 && !args[targetIndex + 1])
  throw new Error('--target requires a Rust target')
const targets = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'win32-x64': 'x86_64-pc-windows-msvc',
}
const target = targetIndex === -1 ? targets[`${process.platform}-${process.arch}`] : args[targetIndex + 1]
if (!target || !Object.values(targets).includes(target))
  throw new Error('Unsupported browser bridge platform/target (macOS supports Apple Silicon arm64 only)')
const outputPath = path.join(outputDir, `tuff-browser-bridge${target.includes('windows') ? '.exe' : ''}`)
const sourceHash = crypto
  .createHash('sha256')
  .update(fs.readFileSync(sourcePath))
  .update(fs.readFileSync(__filename))
  .digest('hex')
let previous
try {
  previous = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
}
catch {}
const buildTargets = [target]
const targetKey = buildTargets.join(',')
if (previous?.sourceHash === sourceHash && previous?.targetKey === targetKey && fs.existsSync(outputPath)) {
  const artifactHash = crypto.createHash('sha256').update(fs.readFileSync(outputPath)).digest('hex')
  if (artifactHash === previous.artifactHash) {
    process.stdout.write(`${outputPath}\n`)
    process.exit(0)
  }
}

function run(binary, commandArgs) {
  const result = spawnSync(binary, commandArgs, { cwd: workspaceDir, stdio: 'inherit', env: process.env })
  if (result.error) {
    throw new Error(
      `Unable to run ${binary}: ${result.error.message}. Install/provision the toolchain explicitly; this script never downloads targets.`,
    )
  }
  if (result.status !== 0) {
    throw new Error(
      `${binary} failed (${result.status ?? result.signal}). Required Rust targets: ${buildTargets.join(', ')}. Provision them before building; no targets are downloaded automatically.`,
    )
  }
}

fs.mkdirSync(outputDir, { recursive: true })
const stem = path.join(outputDir, `.browser-bridge-${process.pid}`)
const temporary = []
try {
  const staged = `${stem}-0${target.includes('windows') ? '.exe' : ''}`
  temporary.push(staged)
  run(process.env.RUSTC || 'rustc', [
    '--edition=2021',
    '--crate-name',
    'tuff_browser_bridge',
    '--target',
    target,
    '-C',
    'opt-level=2',
    '-C',
    'panic=abort',
    '-C',
    'strip=symbols',
    '-C',
    'codegen-units=1',
    sourcePath,
    '-o',
    staged,
  ])
  if (process.platform === 'darwin' && target === 'aarch64-apple-darwin') {
    run('lipo', [staged, '-verify_arch', 'arm64'])
    run('codesign', ['--force', '--sign', '-', staged])
  }
  fs.chmodSync(staged, 0o755)
  const artifactHash = crypto.createHash('sha256').update(fs.readFileSync(staged)).digest('hex')
  fs.renameSync(staged, outputPath)
  const metadataStage = `${stem}-metadata.json`
  temporary.push(metadataStage)
  fs.writeFileSync(metadataStage, JSON.stringify({ sourceHash, targetKey, artifactHash }))
  fs.renameSync(metadataStage, metadataPath)
  process.stdout.write(`${outputPath}\n`)
}
finally {
  for (const file of temporary) fs.rmSync(file, { force: true })
}
