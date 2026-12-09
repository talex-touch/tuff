import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  auditVersionChangelog,
  collectWorkspaceExportedSlugs,
  TUFFEX_PACKAGE_BARRELS,
} from '../../../../scripts/audit-version-changelog.mjs'

const TUFFEX_ROOT = process.cwd()

function exportDirsFromBarrel(barrelPath: string): string[] {
  const source = readFileSync(barrelPath, 'utf-8')
  return [...source.matchAll(/^export \* from '\.\/([a-z0-9-]+)\/index'/gm)].map(match => match[1]!)
}

describe('tuffex version bump and component lifecycle gate', () => {
  it('covers all exported components across Layer 1 and Layer 2 packages in components-lifecycle.json with valid since versions and package ownership', () => {
    const exportedSlugs = collectWorkspaceExportedSlugs()
    const lifecyclePath = join(TUFFEX_ROOT, 'components-lifecycle.json')
    expect(existsSync(lifecyclePath)).toBe(true)

    const lifecycle = JSON.parse(readFileSync(lifecyclePath, 'utf-8'))
    const registeredSlugs = Object.keys(lifecycle.components || {})

    expect(registeredSlugs.sort()).toEqual([...exportedSlugs].sort())

    const slugToPackage = new Map<string, string>()
    for (const entry of TUFFEX_PACKAGE_BARRELS) {
      expect(existsSync(entry.barrel), `missing barrel for ${entry.pkg}`).toBe(true)
      for (const slug of exportDirsFromBarrel(entry.barrel)) {
        expect(slugToPackage.has(slug), `duplicate component slug ${slug}`).toBe(false)
        slugToPackage.set(slug, entry.pkg)
      }
    }

    for (const [slug, meta] of Object.entries<any>(lifecycle.components)) {
      expect(meta.since, `${slug} must have a valid since version`).toMatch(/^\d+\.\d+\.\d+$/)
      expect(meta.package, `${slug} must match its owning modular package`).toBe(slugToPackage.get(slug))
    }
  })

  it('passes the version changelog gate for the current package release', () => {
    const pkg = JSON.parse(readFileSync(join(TUFFEX_ROOT, 'package.json'), 'utf-8'))
    const lifecycle = JSON.parse(readFileSync(join(TUFFEX_ROOT, 'components-lifecycle.json'), 'utf-8'))
    const changelogText = readFileSync(join(TUFFEX_ROOT, 'CHANGELOG.md'), 'utf-8')
    const exportedSlugs = collectWorkspaceExportedSlugs()

    const problems = auditVersionChangelog({
      currentVersion: pkg.version,
      exportedSlugs,
      lifecycleData: lifecycle,
      changelogText,
    })

    expect(problems).toEqual([])
  })
})
