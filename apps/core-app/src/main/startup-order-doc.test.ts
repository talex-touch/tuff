import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * CLAUDE.md must not contradict the startup arrays (#611).
 *
 * The doc used to carry a hand-written 15-step order. By the time it was found it was missing 24
 * modules, named one that does not exist, and had the relative order of the rest wrong — so a
 * developer using it to pick an insertion point would land a module before permissionModule and get
 * an ordering bug that reproduces only at startup.
 *
 * The list is now a pointer to index.ts plus the handful of facts the arrays do not state. Those
 * facts are what this pins: prose cannot be typechecked, and the previous version drifted for long
 * enough to grow 24 modules out of date without anyone noticing.
 */

const REPO_ROOT = path.resolve(__dirname, '../../../..')
const INDEX = readFileSync(path.join(__dirname, 'index.ts'), 'utf8')
const CLAUDE_MD = readFileSync(path.join(REPO_ROOT, 'CLAUDE.md'), 'utf8')

function moduleList(name: string): string[] {
  const block = new RegExp(`const ${name} = \\[(.*?)\\n?\\]`, 's').exec(INDEX)?.[1]
  if (!block) throw new Error(`${name} not found in index.ts`)
  return block
    .replace(/\/\/[^\n]*/g, '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function tier3Ids(): string[] {
  const block = /const tier3LazyModuleSpecs[^=]*=\s*\[(.*?)\n\]/s.exec(INDEX)?.[1] ?? ''
  if (!block) throw new Error('tier3LazyModuleSpecs not found in index.ts')
  return [...block.matchAll(/\bid:\s*'([^']+)'/g)].map((match) => match[1]!)
}

const tier1 = moduleList('tier1CoreModules')
const tier2 = moduleList('tier2DeferredModules')
const tier3 = tier3Ids()

describe('startup arrays', () => {
  it('parses all three startup tiers', () => {
    // Positive control. Every count and ordering assertion below is vacuous against an empty list.
    expect(tier1.length).toBeGreaterThanOrEqual(15)
    expect(tier2).toEqual([
      'trayManagerModule',
      'catalogModule',
      'analyticsModule',
      'screenshotSessionModule',
      'tdsCaptureModule',
      'notificationModule',
      'quickOpsModule',
      'sentryModule',
      'buildVerificationModule',
      'updateServiceModule',
      'systemUpdateModule',
      'assistantModule',
      'tuffDashboardModule',
      'performanceReportModule',
      'downloadCenterModule',
      'extensionLoaderModule',
      'FileSystemWatcher'
    ])
    expect(tier3.length).toBeGreaterThanOrEqual(20)
    expect(tier1[0]).toBe('databaseModule')
  })

  it('keeps the constraints the array comments call out', () => {
    // Not stylistic: permissions must be registered before plugins can be granted them, and the
    // flow bus binds to plugin-provided transports.
    expect(tier1.indexOf('permissionModule')).toBeLessThan(tier1.indexOf('pluginModule'))
    expect(tier1.indexOf('flowBusModule')).toBeGreaterThan(tier1.indexOf('pluginModule'))
    // CoreBox creates its renderer during initialization, and that renderer starts the clipboard
    // change stream on mount. Register the main stream handler before the renderer can request it.
    expect(tier1.indexOf('clipboardModule')).toBeLessThan(tier1.indexOf('coreBoxModule'))
    // Both HerdrCore and fallback PTY terminal stay registered in Tier-3 lazy specs.
    expect(tier3).toContain('herdr-core')
    expect(tier3).toContain('terminal')
  })
})

describe('CLAUDE.md startup section', () => {
  it('quotes the current module counts', () => {
    // This is the assertion that fails when a module is added — which is the point. Update the
    // sentence in CLAUDE.md; do not delete the count and leave the prose vague.
    expect(CLAUDE_MD).toContain(
      `Currently ${tier1.length} Tier-1 core, ${tier2.length} Tier-2 deferred, and ${tier3.length} Tier-3 lazy modules.`
    )
  })

  it('names only modules that exist', () => {
    // 'TrayHolderModule' is what the old list called trayManagerModule; no such symbol has ever
    // existed. Any *Module identifier the doc mentions in this section must be resolvable.
    const section = /\*\*Module Loading Order\*\*([\s\S]*?)\n\*\*/.exec(CLAUDE_MD)?.[1] ?? ''
    expect(section).not.toBe('')

    const mentioned = [...section.matchAll(/`([A-Za-z]+(?:Module|Watcher))`/g)].map(
      (match) => match[1]!
    )
    expect(mentioned.length).toBeGreaterThan(3)
    for (const name of mentioned) expect(INDEX).toContain(name)
  })

  it('still describes the optional-module escape hatch', () => {
    const optionalBlock =
      /optionalModulesToLoad = new Set(?:<[^>]+>)?\(\[(.*?)\]/s.exec(INDEX)?.[1] ?? ''
    const optional = optionalBlock
      .replace(/\/\/[^\n]*/g, '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)

    expect(optional).toEqual(['trayManagerModule', 'extensionLoaderModule', 'FileSystemWatcher'])
    expect(CLAUDE_MD).toContain('optionalModulesToLoad')
  })
})
