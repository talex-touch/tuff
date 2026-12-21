import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../index.mjs'

const testDir = dirname(fileURLToPath(import.meta.url))
const tuffexDir = resolve(testDir, '..', '..', '..')
const binPath = join(tuffexDir, 'bin', 'tuffex.mjs')

const tempDirs: string[] = []

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'tuffex-cli-test-'))
  tempDirs.push(dir)
  return dir
}

function invokeInProcess(argv: string[], cwd?: string) {
  let stdout = ''
  let stderr = ''
  const code = runCli(argv, {
    cwd,
    stdout: (chunk: string) => { stdout += chunk },
    stderr: (chunk: string) => { stderr += chunk },
  })
  return { code, stdout, stderr }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('tuffex consumer CLI', () => {
  it('shows help and version cleanly', () => {
    const helpRes = invokeInProcess(['--help'])
    expect(helpRes.code).toBe(0)
    expect(helpRes.stdout).toContain('tuffex ls')
    expect(helpRes.stdout).toContain('tuffex doc')
    expect(helpRes.stdout).toContain('tuffex blocks')
    expect(helpRes.stdout).toContain('tuffex add')

    const verRes = invokeInProcess(['--version'])
    expect(verRes.code).toBe(0)
    expect(verRes.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('defaults `tuffex ls` to the curated core tier', () => {
    const res = invokeInProcess(['ls', '--json'])
    expect(res.code).toBe(0)
    const parsed = JSON.parse(res.stdout)
    expect(parsed.tier).toBe('core')
    expect(parsed.defaultSurface).toBe('refraction')
    expect(parsed.count).toBeGreaterThanOrEqual(40)
    expect(parsed.count).toBeLessThanOrEqual(50)
    expect(parsed.components.every((c: { tier: string, deprecated: boolean }) => c.tier === 'core' && !c.deprecated)).toBe(true)

    const textRes = invokeInProcess(['ls'])
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('TxCard')
    expect(textRes.stdout).toContain('TxButton')
    expect(textRes.stdout).toContain('Optional packages:')
  })

  it('filters `tuffex ls --tier` for fx, ai, charts, editors, terminal, and all', () => {
    for (const tier of ['fx', 'ai', 'charts', 'editors', 'terminal']) {
      const res = invokeInProcess(['ls', '--tier', tier, '--json'])
      expect(res.code).toBe(0)
      const parsed = JSON.parse(res.stdout)
      expect(parsed.tier).toBe(tier)
      expect(parsed.count).toBeGreaterThan(0)
      expect(parsed.components.every((c: { tier: string }) => c.tier === tier)).toBe(true)
    }

    const allRes = invokeInProcess(['ls', '--tier', 'all', '--json'])
    expect(allRes.code).toBe(0)
    const allParsed = JSON.parse(allRes.stdout)
    expect(allParsed.count).toBeGreaterThan(200)

    const invalidRes = invokeInProcess(['ls', '--tier', 'bogus'])
    expect(invalidRes.code).toBe(1)
    expect(invalidRes.stderr).toContain('Unknown tier')
  })

  it('prints complete component documentation via `tuffex doc` including aliases & deprecations', () => {
    const cardRes = invokeInProcess(['doc', 'TxCard'])
    expect(cardRes.code).toBe(0)
    expect(cardRes.stdout).toContain('TxCard')
    expect(cardRes.stdout).toContain('Package: @talex-touch/tuffex')
    expect(cardRes.stdout).toContain('Props (')
    expect(cardRes.stdout).toContain('Slots:')
    expect(cardRes.stdout).toContain('Example:')

    // Alias lookup (without Tx prefix / lowercase)
    const aliasRes = invokeInProcess(['doc', 'card', '--json'])
    expect(aliasRes.code).toBe(0)
    const cardJson = JSON.parse(aliasRes.stdout)
    expect(cardJson.name).toBe('TxCard')
    expect(Array.isArray(cardJson.props)).toBe(true)

    // Deprecated component prints warning and exact canonical replacement
    const depRes = invokeInProcess(['doc', 'TxBlowDialog'])
    expect(depRes.code).toBe(0)
    expect(depRes.stdout).toContain('DEPRECATED')
    expect(depRes.stdout).toContain('TxModal')

    // Missing component exits 1 with fuzzy suggestion
    const missingRes = invokeInProcess(['doc', 'TxCrdd'])
    expect(missingRes.code).toBe(1)
    expect(missingRes.stderr).toContain('not found')
    expect(missingRes.stderr).toContain('TxCard')
  })

  it('lists all 4 zero-CSS layout blocks via `tuffex blocks`', () => {
    const res = invokeInProcess(['blocks', '--json'])
    expect(res.code).toBe(0)
    const parsed = JSON.parse(res.stdout)
    const names = parsed.blocks.map((b: { name: string }) => b.name)
    expect(names).toEqual(['page-crud', 'settings-page', 'detail-drawer', 'ai-workspace'])
    for (const block of parsed.blocks) {
      for (const fileMeta of block.filesMeta || [])
        expect(fileMeta.hasCustomStyle).toBe(false)
    }

    const textRes = invokeInProcess(['blocks'])
    expect(textRes.code).toBe(0)
    expect(textRes.stdout).toContain('page-crud')
    expect(textRes.stdout).toContain('ai-workspace')
  })

  it('copies layout blocks into consumer target dir via `tuffex add` and guards overwrites', () => {
    const cwd = makeTempDir()

    const addRes = invokeInProcess(['add', 'page-crud', '--dir', 'src/components/tuffex-blocks', '--json'], cwd)
    expect(addRes.code).toBe(0)
    const parsed = JSON.parse(addRes.stdout)
    expect(parsed.block).toBe('page-crud')
    expect(parsed.copiedFiles).toEqual(['src/components/tuffex-blocks/CrudResourcePage.vue'])

    const copiedPath = join(cwd, 'src/components/tuffex-blocks/CrudResourcePage.vue')
    expect(existsSync(copiedPath)).toBe(true)
    const copiedContent = readFileSync(copiedPath, 'utf8')
    expect(copiedContent).toContain('TxPageShell')
    expect(copiedContent).not.toMatch(/<style\b/i)

    // Second add without --force refuses to overwrite
    const clashRes = invokeInProcess(['add', 'page-crud', '--dir', 'src/components/tuffex-blocks'], cwd)
    expect(clashRes.code).toBe(1)
    expect(clashRes.stderr).toContain('already exists')

    // With --force succeeds
    const forceRes = invokeInProcess(['add', 'page-crud', '--dir', 'src/components/tuffex-blocks', '--force'], cwd)
    expect(forceRes.code).toBe(0)
    expect(forceRes.stdout).toContain('Added block "page-crud"')

    // Unknown block fails cleanly
    const unknownRes = invokeInProcess(['add', 'nonexistent-block'], cwd)
    expect(unknownRes.code).toBe(1)
    expect(unknownRes.stderr).toContain('Unknown block')
  })

  it('runs end-to-end as an executable Node bin script', () => {
    const cwd = makeTempDir()
    const lsOut = execFileSync(process.execPath, [binPath, 'ls', '--tier', 'core', '--json'], {
      cwd,
      encoding: 'utf8',
    })
    expect(JSON.parse(lsOut).tier).toBe('core')

    const addOut = execFileSync(process.execPath, [binPath, 'add', 'detail-drawer', '--dir', 'blocks-out'], {
      cwd,
      encoding: 'utf8',
    })
    expect(addOut).toContain('DetailDrawer.vue')
    expect(existsSync(join(cwd, 'blocks-out', 'DetailDrawer.vue'))).toBe(true)
  })
})
