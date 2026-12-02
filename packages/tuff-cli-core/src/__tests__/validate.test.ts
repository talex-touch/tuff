import os from 'node:os'
import path from 'node:path'
import { CURRENT_SDK_VERSION } from '@talex-touch/utils/plugin/sdk-version'
import fs from 'fs-extra'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runValidate } from '../validate'

async function withTempDir(prefix: string, fn: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  try {
    await fn(root)
  }
  finally {
    await fs.remove(root)
  }
}

async function writeManifest(root: string, manifest: Record<string, unknown>): Promise<string> {
  const manifestPath = path.join(root, 'manifest.json')
  await fs.writeJson(
    manifestPath,
    {
      id: 'com.tuffex.validate-demo',
      name: 'validate-demo',
      version: '1.0.0',
      sdkapi: CURRENT_SDK_VERSION,
      category: 'utilities',
      permissions: {
        required: ['clipboard.read'],
        optional: [],
      },
      ...manifest,
    },
    { spaces: 2 },
  )
  return manifestPath
}

describe('manifest validate', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>
  let consoleLogSpy: ReturnType<typeof vi.spyOn>
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects non-canonical sdkapi markers instead of warning only', async () => {
    await withTempDir('tuff-validate-', async (root) => {
      const manifestPath = await writeManifest(root, { sdkapi: 260421 })

      await expect(runValidate(['--manifest', manifestPath])).rejects.toThrow(
        'Manifest validation failed',
      )

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '✖ PLUGIN_PACKAGE_MANIFEST_SDKAPI_INCOMPATIBLE at manifest.sdkapi',
      )
    })
  })

  it('rejects future sdkapi markers until runtime support is explicit', async () => {
    await withTempDir('tuff-validate-', async (root) => {
      const manifestPath = await writeManifest(root, { sdkapi: 260701 })

      await expect(runValidate(['--manifest', manifestPath])).rejects.toThrow(
        'Manifest validation failed',
      )

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '✖ PLUGIN_PACKAGE_MANIFEST_SDKAPI_INCOMPATIBLE at manifest.sdkapi',
      )
    })
  })

  it('accepts supported historical markers with an upgrade warning', async () => {
    await withTempDir('tuff-validate-', async (root) => {
      const manifestPath = await writeManifest(root, { sdkapi: 260228 })

      await expect(runValidate(['--manifest', manifestPath])).resolves.toBeUndefined()

      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('Manifest is valid'))
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Outdated sdkapi (260228). Recommended: ${CURRENT_SDK_VERSION}`),
      )
    })
  })

  it('rejects invalid manifest.preferences schemas and hardcoded secret defaults', async () => {
    await withTempDir('tuff-validate-prefs-invalid-', async (root) => {
      const manifestPath = await writeManifest(root, {
        preferences: [
          { key: 'apiKey', type: 'secret', title: 'API Key', default: 'hardcoded-secret' },
          { key: 'badField', type: 'color', title: 'Invalid Type' },
        ],
      })

      await expect(runValidate(['--manifest', manifestPath])).rejects.toThrow(
        'Manifest validation failed',
      )

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('PLUGIN_PACKAGE_MANIFEST_PREFERENCE_SECRET_DEFAULT_FORBIDDEN'),
      )
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('PLUGIN_PACKAGE_MANIFEST_PREFERENCES_INVALID'),
      )
    })
  })

  it('warns on >5 primary preferences and fails under --strict', async () => {
    await withTempDir('tuff-validate-prefs-warn-', async (root) => {
      const manifestPath = await writeManifest(root, {
        preferences: Array.from({ length: 6 }, (_, index) => ({
          key: `option${index + 1}`,
          type: 'text',
          title: `Option ${index + 1}`,
        })),
      })

      await expect(runValidate(['--manifest', manifestPath])).resolves.toBeUndefined()
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('PLUGIN_PACKAGE_MANIFEST_PREFERENCES_TOO_MANY_PRIMARY'),
      )

      await expect(runValidate(['--manifest', manifestPath, '--strict'])).rejects.toThrow(
        'Manifest validation failed',
      )
    })
  })

  it('checks that declared manifest.helpFile exists and stays inside the plugin directory', async () => {
    await withTempDir('tuff-validate-helpfile-', async (root) => {
      const missingManifest = await writeManifest(root, { helpFile: 'help.md' })
      await expect(runValidate(['--manifest', missingManifest])).rejects.toThrow(
        'Manifest validation failed',
      )
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Declared manifest.helpFile not found: help.md'),
      )

      await fs.writeFile(path.join(root, 'help.md'), '# Help\n\nSetup guide.\n')
      await expect(runValidate(['--manifest', missingManifest, '--strict'])).resolves.toBeUndefined()

      await fs.writeFile(path.join(root, 'help.md'), 'a'.repeat(64 * 1024))
      await expect(runValidate(['--manifest', missingManifest, '--strict'])).resolves.toBeUndefined()

      await fs.writeFile(path.join(root, 'help.md'), 'a'.repeat(64 * 1024 + 1))
      await expect(runValidate(['--manifest', missingManifest])).rejects.toThrow(
        'Manifest validation failed',
      )
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Declared manifest.helpFile exceeds 65536 bytes (65537 bytes): help.md'),
      )

      const escapeManifest = await writeManifest(root, { helpFile: '../outside.md' })
      await expect(runValidate(['--manifest', escapeManifest])).rejects.toThrow(
        'Manifest validation failed',
      )
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '✖ PLUGIN_PACKAGE_MANIFEST_HELP_FILE_INVALID at manifest.helpFile',
      )
    })
  })
})
