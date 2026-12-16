import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => '/nonexistent-app-root'
  }
}))

import { resolvePluginRuntimeTier } from './plugin-runtime-tier'

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('resolvePluginRuntimeTier', () => {
  it('grants official-shared only when manifest and prelude script cryptographically match the bundled seed', () => {
    const seedRoot = makeTempDir('tuff-seed-')
    const runtimeRoot = makeTempDir('tuff-runtime-')

    const pluginName = 'touch-browser-open'
    const manifestJson = JSON.stringify({ name: pluginName, version: '1.0.0', main: 'index.js' })
    const scriptContent = 'module.exports = { onInit() {} }\n'

    const seedDir = path.join(seedRoot, pluginName)
    const localDir = path.join(runtimeRoot, pluginName)
    mkdirSync(seedDir, { recursive: true })
    mkdirSync(localDir, { recursive: true })
    writeFileSync(path.join(seedDir, 'manifest.json'), manifestJson)
    writeFileSync(path.join(seedDir, 'index.js'), scriptContent)
    writeFileSync(path.join(localDir, 'manifest.json'), manifestJson)
    writeFileSync(path.join(localDir, 'index.js'), scriptContent)

    expect(
      resolvePluginRuntimeTier({
        pluginName,
        pluginPath: localDir,
        scriptContent,
        seedRoot
      })
    ).toBe('official-shared')

    // 1-byte tampered script -> fail-closed isolated
    expect(
      resolvePluginRuntimeTier({
        pluginName,
        pluginPath: localDir,
        scriptContent: `${scriptContent}// tampered`,
        seedRoot
      })
    ).toBe('isolated')

    // 1-byte tampered manifest -> fail-closed isolated
    writeFileSync(path.join(localDir, 'manifest.json'), `${manifestJson} `)
    expect(
      resolvePluginRuntimeTier({
        pluginName,
        pluginPath: localDir,
        scriptContent,
        seedRoot
      })
    ).toBe('isolated')
  })

  it('always isolates dev plugins, third-party plugins, symlinks, and traversal names', () => {
    const seedRoot = makeTempDir('tuff-seed-')
    const runtimeRoot = makeTempDir('tuff-runtime-')

    const pluginName = 'touch-quick-actions'
    const manifestJson = JSON.stringify({ name: pluginName, version: '1.0.0' })
    const scriptContent = 'module.exports = {}'

    const seedDir = path.join(seedRoot, pluginName)
    const localDir = path.join(runtimeRoot, pluginName)
    mkdirSync(seedDir, { recursive: true })
    mkdirSync(localDir, { recursive: true })
    writeFileSync(path.join(seedDir, 'manifest.json'), manifestJson)
    writeFileSync(path.join(seedDir, 'index.js'), scriptContent)
    writeFileSync(path.join(localDir, 'manifest.json'), manifestJson)
    writeFileSync(path.join(localDir, 'index.js'), scriptContent)

    // Dev mode -> isolated
    expect(
      resolvePluginRuntimeTier({
        pluginName,
        pluginPath: localDir,
        dev: { enable: true, address: 'http://127.0.0.1:5173', source: false },
        scriptContent,
        seedRoot
      })
    ).toBe('isolated')

    // Third-party plugin not in seed -> isolated
    const thirdPartyDir = path.join(runtimeRoot, 'community-plugin')
    mkdirSync(thirdPartyDir, { recursive: true })
    writeFileSync(
      path.join(thirdPartyDir, 'manifest.json'),
      JSON.stringify({ name: 'community-plugin', version: '1.0.0' })
    )
    writeFileSync(path.join(thirdPartyDir, 'index.js'), scriptContent)
    expect(
      resolvePluginRuntimeTier({
        pluginName: 'community-plugin',
        pluginPath: thirdPartyDir,
        scriptContent,
        seedRoot
      })
    ).toBe('isolated')

    // Symlinked plugin directory -> isolated
    const symlinkDir = path.join(runtimeRoot, 'symlinked-plugin')
    symlinkSync(seedDir, symlinkDir)
    expect(
      resolvePluginRuntimeTier({
        pluginName,
        pluginPath: symlinkDir,
        scriptContent,
        seedRoot
      })
    ).toBe('isolated')

    // Traversal name -> isolated
    expect(
      resolvePluginRuntimeTier({
        pluginName: '../touch-quick-actions',
        pluginPath: localDir,
        scriptContent,
        seedRoot
      })
    ).toBe('isolated')
  })
})
