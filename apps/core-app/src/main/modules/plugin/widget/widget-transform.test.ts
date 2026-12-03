import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findDynamicSourceViolation } from '../../../../renderer/src/modules/plugin/widget-sandbox-policy'
import {
  classifyWidgetCompileError,
  resolvePackagedEsbuildBinaryPathForTest,
  transformWidgetSource
} from './widget-transform'

const tempRoots: string[] = []
const originalResourcesPath = process.resourcesPath

function createTempRoot(): string {
  const root = path.join(tmpdir(), `tuff-widget-transform-${Date.now()}-${Math.random()}`)
  tempRoots.push(root)
  mkdirSync(root, { recursive: true })
  return root
}

afterEach(() => {
  vi.unstubAllGlobals()
  tempRoots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true })
  })
  Object.defineProperty(process, 'resourcesPath', {
    configurable: true,
    value: originalResourcesPath
  })
})

describe('widget esbuild transform helpers', () => {
  it('classifies esbuild spawn failures as binary unavailable', () => {
    const error = Object.assign(new Error('spawn ENOTDIR'), { code: 'ENOTDIR' })

    expect(classifyWidgetCompileError(error)).toBe('WIDGET_COMPILER_BINARY_UNAVAILABLE')
  })

  it('keeps ordinary compile failures under the generic compile code', () => {
    expect(classifyWidgetCompileError(new Error('Unexpected token'))).toBe('WIDGET_COMPILE_FAILED')
  })

  it('classifies stopped esbuild service failures explicitly', () => {
    const error = Object.assign(new Error('The service is no longer running: write EPIPE'), {
      code: 'EPIPE'
    })

    expect(classifyWidgetCompileError(error)).toBe('WIDGET_COMPILER_SERVICE_UNAVAILABLE')
  })

  it('resolves packaged esbuild binary from resources node_modules', () => {
    const root = createTempRoot()
    const platformPackage =
      process.platform === 'win32'
        ? '@esbuild/win32-x64'
        : process.platform === 'darwin'
          ? `@esbuild/darwin-${process.arch}`
          : `@esbuild/linux-${process.arch}`
    const binarySubpath = process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild'
    const binaryPath = path.join(root, 'node_modules', platformPackage, binarySubpath)
    mkdirSync(path.dirname(binaryPath), { recursive: true })
    writeFileSync(binaryPath, '')
    Object.defineProperty(process, 'resourcesPath', {
      configurable: true,
      value: root
    })

    expect(resolvePackagedEsbuildBinaryPathForTest()).toBe(binaryPath)
  })

  it('compiles all real first-party official Vue widgets cleanly past sandbox preflight', async () => {
    const widgetFiles = [
      'plugins/touch-intelligence/widgets/ask-panel.vue',
      'plugins/touch-intelligence/widgets/command-registry.vue',
      'plugins/touch-translation/widgets/image-translate-result.vue',
      'plugins/touch-translation/widgets/translate-panel.vue',
      'plugins/touch-translation/widgets/screenshot-translate.vue'
    ]
    const repoRoot = path.resolve(process.cwd(), '../..')

    for (const relPath of widgetFiles) {
      const fullPath = path.join(repoRoot, relPath)
      const source = readFileSync(fullPath, 'utf8')
      const descriptor = parse(source, { filename: fullPath }).descriptor
      const scriptCode =
        descriptor.script || descriptor.scriptSetup
          ? compileScript(descriptor, { id: relPath, inlineTemplate: false }).content
          : 'export default {}'
      const templateCode = descriptor.template
        ? compileTemplate({
            id: relPath,
            filename: fullPath,
            source: descriptor.template.content,
            compilerOptions: { mode: 'module' }
          }).code
        : ''
      const bundle = `${scriptCode}\n${templateCode}\nconst __component = exports.default || module.exports || {};\nmodule.exports = __component;`
      const transformed = await transformWidgetSource(bundle, {
        loader: 'ts',
        format: 'cjs',
        target: 'node24'
      })

      expect(findDynamicSourceViolation(transformed.code), relPath).toBeNull()
    }
  })
})
