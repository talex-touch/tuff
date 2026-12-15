import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { describe, expect, it } from 'vitest'
import {
  buildV1McpToolsPayload,
  buildV1RegistryPayload,
} from '../scripts/generate-v1-discovery.mjs'

const currentDir = dirname(fileURLToPath(import.meta.url))
const appRoot = resolve(currentDir, '..')

describe('tuffex-docs /v1 discovery JSONs and SFC dogfooding contract', () => {
  it('keeps public/v1/registry.json and public/v1/mcp-tools.json in sync with live v1 packages', () => {
    const registryPath = join(appRoot, 'public/v1/registry.json')
    const mcpToolsPath = join(appRoot, 'public/v1/mcp-tools.json')

    expect(existsSync(registryPath)).toBe(true)
    expect(existsSync(mcpToolsPath)).toBe(true)

    const diskRegistry = JSON.parse(readFileSync(registryPath, 'utf8'))
    const diskMcpTools = JSON.parse(readFileSync(mcpToolsPath, 'utf8'))

    const freshRegistry = buildV1RegistryPayload()
    const freshMcpTools = buildV1McpToolsPayload()

    expect(diskRegistry).toEqual(freshRegistry)
    expect(diskMcpTools).toEqual(freshMcpTools)

    expect(diskRegistry.coreCount).toBe(64)
    expect(diskRegistry.verticalCount).toBe(5)
    expect(diskRegistry.verticalComponentCount).toBe(13)
    expect(diskRegistry.totalComponentCount).toBe(77)
    expect(diskMcpTools.toolCount).toBe(4)
  })

  it('compiles app/pages/v1.vue cleanly and dogfoods real L1 Vue + all 5 L2 vertical packages', () => {
    const v1Path = join(appRoot, 'app/pages/v1.vue')
    const source = readFileSync(v1Path, 'utf8')

    const parsed = parse(source, { filename: 'v1.vue' })
    expect(parsed.errors).toEqual([])
    expect(parsed.descriptor.scriptSetup).not.toBeNull()
    expect(parsed.descriptor.template).not.toBeNull()

    const compiledScript = compileScript(parsed.descriptor, { id: 'v1-dogfood-test' })
    expect(compiledScript.content.length).toBeGreaterThan(0)

    const compiledTemplate = compileTemplate({
      id: 'v1-dogfood-test',
      filename: 'v1.vue',
      source: parsed.descriptor.template!.content,
      compilerOptions: {
        bindingMetadata: compiledScript.bindings,
      },
    })
    expect(compiledTemplate.errors).toEqual([])

    for (const pkg of [
      '@talex-touch/tuffex-v1-vue',
      '@talex-touch/tuffex-v1-machines',
      '@talex-touch/tuffex-v1-fx',
      '@talex-touch/tuffex-v1-ai',
      '@talex-touch/tuffex-v1-charts',
      '@talex-touch/tuffex-v1-editors',
      '@talex-touch/tuffex-v1-terminal',
    ]) {
      expect(source).toContain(pkg)
    }

    expect(source).toContain('validateTuffexV1Markup')
    expect(source).toContain('handleTuffexV1McpToolCall')
    expect(source).toContain('TxV1SurfaceProvider')

    const styleCss = parsed.descriptor.styles.map(s => s.content).join('\n')
    expect(styleCss).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(styleCss).not.toMatch(/\brgba?\s*\(/i)
  })
})
