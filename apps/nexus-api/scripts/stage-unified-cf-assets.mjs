import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stageUnifiedCfAssets } from '../build/stage-unified-cf-assets.mjs'

const currentDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(currentDir, '../../..')

const result = stageUnifiedCfAssets({ repoRoot })
console.log(
  `[stage-unified-cf-assets] staged ${result.outputDir}: `
  + `${result.totalFiles} total files (${result.consoleFiles} under _console/), `
  + `${result.headerRuleCount} _headers rules, ${result.redirectRuleCount} _redirects rules.`,
)
