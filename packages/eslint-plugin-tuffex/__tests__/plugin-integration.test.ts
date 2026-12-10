import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import tuffexPlugin from '../src/index.mjs'
import { createStrictEslint } from './helpers'

const testDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(testDir, '..', '..', '..')
const blocksRoot = join(repoRoot, 'packages', 'tuffex', 'packages', 'blocks')

describe('@talex-touch/eslint-plugin-tuffex flat-config integration', () => {
  it('exposes all 6 rules and recommended/strict flat configs', () => {
    expect(Object.keys(tuffexPlugin.rules).sort()).toEqual([
      'no-cross-layer-imports',
      'no-dark-variant',
      'no-deprecated-components',
      'no-deprecated-props',
      'no-nested-cards',
      'no-primitive-colors',
    ])
    expect(tuffexPlugin.configs.recommended.plugins?.tuffex).toBe(tuffexPlugin)
    expect(tuffexPlugin.configs.strict.plugins?.tuffex).toBe(tuffexPlugin)
  })

  it('produces zero errors and zero warnings across all 4 zero-CSS Layout Blocks', async () => {
    const eslint = createStrictEslint(repoRoot)
    const blockFiles = [
      join(blocksRoot, 'page-crud', 'CrudResourcePage.vue'),
      join(blocksRoot, 'settings-page', 'SettingsPage.vue'),
      join(blocksRoot, 'detail-drawer', 'DetailDrawer.vue'),
      join(blocksRoot, 'ai-workspace', 'AiWorkspacePage.vue'),
    ]

    const results = await eslint.lintFiles(blockFiles)
    expect(results).toHaveLength(4)
    for (const res of results) {
      expect(res.messages, `Unexpected lint messages in ${res.filePath}`).toEqual([])
      expect(res.errorCount).toBe(0)
      expect(res.warningCount).toBe(0)
    }
  })

  it('fires all 6 rules together on a dirty consumer SFC', async () => {
    const eslint = createStrictEslint(repoRoot)
    const dirtyVue = `
<script setup lang="ts">
import { TxBlowDialog } from '@talex-touch/tuffex'
import { TxGlassSurface } from '@talex-touch/tuffex-fx/src/glass-surface'
</script>
<template>
  <TxCard class="bg-blue-500 dark:bg-slate-900" background="refraction" size="large">
    <TxCard>
      <TxBlowDialog />
    </TxCard>
  </TxCard>
</template>
`
    const [result] = await eslint.lintText(dirtyVue, { filePath: 'apps/demo/src/Dirty.vue' })
    const ruleIds = new Set(result.messages.map(m => m.ruleId))
    expect(ruleIds.has('tuffex/no-primitive-colors')).toBe(true)
    expect(ruleIds.has('tuffex/no-dark-variant')).toBe(true)
    expect(ruleIds.has('tuffex/no-deprecated-components')).toBe(true)
    expect(ruleIds.has('tuffex/no-deprecated-props')).toBe(true)
    expect(ruleIds.has('tuffex/no-nested-cards')).toBe(true)
    expect(ruleIds.has('tuffex/no-cross-layer-imports')).toBe(true)
  })
})
