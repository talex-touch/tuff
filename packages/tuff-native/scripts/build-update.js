'use strict'

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const process = require('node:process')

if (process.platform !== 'darwin') {
  throw new Error('The native macOS update helper must be built on macOS')
}
if (process.argv.includes('--universal')) {
  throw new Error('macOS atomic update helper targets Apple Silicon (arm64) only; --universal is no longer supported')
}
const root = path.resolve(__dirname, '..')
const source = path.join(root, 'native-update', 'update.c')
const output = path.join(root, 'build', 'Release', 'tuff-native-update')
const architectures = ['arm64']
const newestInput = Math.max(fs.statSync(source).mtimeMs, fs.statSync(__filename).mtimeMs)
if (fs.existsSync(output) && fs.lstatSync(output).isFile() && fs.statSync(output).mtimeMs >= newestInput) {
  try {
    execFileSync('lipo', [output, '-verify_arch', ...architectures], { stdio: 'pipe' })
    execFileSync('codesign', ['--verify', '--strict', output], { stdio: 'pipe' })
    fs.accessSync(output, fs.constants.X_OK)
    console.log(`[build-update] Reusing ${architectures.join('+')} helper`)
    process.exit(0)
  }
  catch {}
}
fs.mkdirSync(path.dirname(output), { recursive: true })
const temporary = fs.mkdtempSync(path.join(path.dirname(output), '.tuff-update-build-'))
try {
  const staged = path.join(temporary, 'tuff-native-update')
  execFileSync('xcrun', [
    'clang',
    '-std=c11',
    '-O2',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-target',
    'arm64-apple-macos11.0',
    source,
    '-o',
    staged,
  ], { stdio: 'inherit' })
  execFileSync('lipo', [staged, '-verify_arch', ...architectures], { stdio: 'pipe' })
  fs.chmodSync(staged, 0o755)
  execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', staged], { stdio: 'inherit' })
  // Replace rather than truncate an executable a detached updater may still be running.
  fs.renameSync(staged, output)
  console.log(`[build-update] Built ${architectures.join('+')} helper: ${output}`)
}
finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
