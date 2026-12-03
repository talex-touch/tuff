'use strict'

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const process = require('node:process')

if (process.argv.includes('--universal')) {
  throw new Error('macOS translation helper targets Apple Silicon (arm64) only; --universal is no longer supported')
}
if (process.platform !== 'darwin' || Number.parseInt(os.release(), 10) < 25) {
  console.log('[build-translation] macOS 26 or newer is required; skipping on this host')
  process.exit(0)
}
const root = path.resolve(__dirname, '..')
const source = path.join(root, 'native-translation', 'TranslationHelper.swift')
const output = path.join(root, 'build', 'Release', 'tuff-native-translation')
const architectures = ['arm64']
const newestInput = Math.max(fs.statSync(source).mtimeMs, fs.statSync(__filename).mtimeMs)
if (fs.existsSync(output) && fs.lstatSync(output).isFile() && fs.statSync(output).mtimeMs >= newestInput) {
  try {
    execFileSync('lipo', [output, '-verify_arch', ...architectures], { stdio: 'pipe' })
    execFileSync('codesign', ['--verify', '--strict', output], { stdio: 'pipe' })
    fs.accessSync(output, fs.constants.X_OK)
    console.log(`[build-translation] Reusing ${architectures.join('+')} helper`)
    process.exit(0)
  }
  catch {}
}
const sdkVersion = execFileSync('xcrun', ['--show-sdk-version'], { encoding: 'utf8' }).trim()
if (Number.parseInt(sdkVersion, 10) < 26)
  throw new Error('Apple Translation helper requires the macOS 26 SDK or newer')
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-translation-build-'))
try {
  fs.mkdirSync(path.dirname(output), { recursive: true })
  const binary = path.join(temporary, 'translation-arm64')
  execFileSync('xcrun', ['swiftc', '-parse-as-library', '-O', '-target', 'arm64-apple-macos26.0', '-module-cache-path', path.join(temporary, 'modules'), source, '-o', binary], { stdio: 'inherit' })
  execFileSync('lipo', [binary, '-verify_arch', ...architectures], { stdio: 'pipe' })
  fs.copyFileSync(binary, output)
  fs.chmodSync(output, 0o755)
  execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', output], { stdio: 'inherit' })
  console.log(`[build-translation] Built ${architectures.join('+')} helper: ${output}`)
}
finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
