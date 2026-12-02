import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validatePluginPreferencesSchema } from '@talex-touch/utils/plugin'
import { describe, expect, it } from 'vitest'

const pluginDir = path.dirname(fileURLToPath(import.meta.url))

describe('touch-translation declarative manifest preferences', () => {
  it('declares valid preferences schema with Keychain-routed secrets, advanced fold, and help.md', () => {
    const manifest = JSON.parse(readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'))
    expect(manifest.helpFile).toBe('help.md')

    const helpMarkdown = readFileSync(path.join(pluginDir, 'help.md'), 'utf8')
    expect(helpMarkdown).toContain('defaultTargetLang')
    expect(helpMarkdown).toContain('customEndpoint')

    const validation = validatePluginPreferencesSchema(manifest.preferences)
    expect(validation.valid).toBe(true)
    expect(validation.errors).toEqual([])
    expect(validation.warnings).toEqual([])
    expect(validation.primaryCount).toBe(4)
    expect(validation.advancedCount).toBe(1)

    const byKey = new Map<string, any>(manifest.preferences.map((f: any) => [f.key, f]))
    expect(byKey.get('defaultTargetLang')?.type).toBe('select')
    expect(byKey.get('defaultTargetLang')?.default).toBe('zh-CN')
    expect(byKey.get('openaiApiKey')?.type).toBe('secret')
    expect(byKey.get('deeplApiKey')?.type).toBe('secret')
    expect(byKey.get('googleApiKey')?.type).toBe('secret')
    expect(byKey.get('openaiApiKey')?.default).toBeUndefined()
    expect(byKey.get('deeplApiKey')?.default).toBeUndefined()
    expect(byKey.get('googleApiKey')?.default).toBeUndefined()
    expect(byKey.get('customEndpoint')?.advanced).toBe(true)
  })
})
