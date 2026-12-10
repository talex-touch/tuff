import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const STYLE_BLOCK_RE = /<style[^>]*>([\s\S]*?)<\/style>/g

const LAYER1_BUI_ANIMATED_COMPONENTS = [
  ['TxSidebarNav', resolve(here, '../src/TxSidebarNav.vue')],
  ['TxSearchPanel', resolve(here, '../../search-panel/src/TxSearchPanel.vue')],
] as const

function compileStyles(vuePath: string): string {
  const source = readFileSync(vuePath, 'utf8')
  const blocks = [...source.matchAll(STYLE_BLOCK_RE)].map(match => match[1] ?? '')
  expect(blocks.length).toBeGreaterThan(0)

  return blocks
    .map(block => sass.compileString(block, {
      url: pathToFileURL(vuePath),
      syntax: 'scss',
    }).css)
    .join('\n')
}

describe('layer 1 BUI motion contract', () => {
  it.each(LAYER1_BUI_ANIMATED_COMPONENTS)('%s guards its motion behind prefers-reduced-motion', (_name, path) => {
    const css = compileStyles(path)

    expect(css).toContain('prefers-reduced-motion: reduce')
    const animated = css.match(/animation:\s*tx-bui-[\w-]+/g) ?? []
    expect(animated.length).toBeGreaterThan(0)
    expect(css).toMatch(/animation:\s*none/)
  })

  it.each(LAYER1_BUI_ANIMATED_COMPONENTS)('%s never hides content inside the reduced-motion block', (_name, path) => {
    const css = compileStyles(path)
    const blocks = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/g) ?? []
    expect(blocks.length).toBeGreaterThan(0)

    for (const block of blocks) {
      expect(block).not.toMatch(/display:\s*none/)
      expect(block).not.toMatch(/visibility:\s*hidden/)
      expect(block).not.toMatch(/opacity:\s*0[;\s}]/)
    }
  })
})
