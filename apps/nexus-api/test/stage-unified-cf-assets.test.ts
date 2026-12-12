import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  countCloudflareHeaderRules,
  stageUnifiedCfAssets,
} from '../build/stage-unified-cf-assets.mjs'

function createFixtureDirs() {
  const root = mkdtempSync(join(tmpdir(), 'nexus-unified-stage-'))
  const tuffWebDir = join(root, 'apps/tuff-web/.dist-cf')
  const consoleDir = join(root, 'apps/nexus-console/dist')
  const outputDir = join(root, 'apps/nexus-api/.dist-cf-unified')

  mkdirSync(join(tuffWebDir, '_tuff-web'), { recursive: true })
  mkdirSync(join(consoleDir, '_console'), { recursive: true })

  writeFileSync(join(tuffWebDir, 'index.html'), '<!doctype html><html><body>Home</body></html>')
  writeFileSync(join(tuffWebDir, 'en.html'), '<!doctype html><html><body>EN</body></html>')
  writeFileSync(join(tuffWebDir, 'zh.html'), '<!doctype html><html><body>ZH</body></html>')
  writeFileSync(join(tuffWebDir, '404.html'), '<!doctype html><html><body>404</body></html>')
  writeFileSync(join(tuffWebDir, '_tuff-web/entry.abc.js'), 'export default 1;')
  writeFileSync(
    join(tuffWebDir, '_headers'),
    '# tuff-web headers\n/_tuff-web/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/\n  Cache-Control: public, max-age=60\n',
  )
  writeFileSync(
    join(tuffWebDir, '_redirects'),
    '# tuff-web redirects\n/tuffex https://tuffex.tagzxia.com/ 301\n/tuffex/* https://tuffex.tagzxia.com/:splat 301\n',
  )

  writeFileSync(
    join(consoleDir, 'index.html'),
    '<!doctype html><html><head><script type="module" src="/_console/index-xyz.js"></script></head><body><div id="app"></div></body></html>',
  )
  writeFileSync(join(consoleDir, '_console/index-xyz.js'), 'console.log("console");')

  return { root, tuffWebDir, consoleDir, outputDir }
}

describe('stageUnifiedCfAssets', () => {
  it('merges tuff-web SSG and nexus-console SPA assets cleanly without collisions', () => {
    const { root, tuffWebDir, consoleDir, outputDir } = createFixtureDirs()
    try {
      const result = stageUnifiedCfAssets({ repoRoot: root, tuffWebDir, consoleDir, outputDir })
      expect(existsSync(join(outputDir, 'index.html'))).toBe(true)
      expect(existsSync(join(outputDir, '404.html'))).toBe(true)
      expect(existsSync(join(outputDir, '_tuff-web/entry.abc.js'))).toBe(true)
      expect(existsSync(join(outputDir, '_console/index-xyz.js'))).toBe(true)
      expect(existsSync(join(outputDir, '_console/index.html'))).toBe(true)
      expect(readFileSync(join(outputDir, '_console/index.html'), 'utf8')).toContain('/_console/index-xyz.js')

      const headers = readFileSync(join(outputDir, '_headers'), 'utf8')
      expect(headers).toContain('/_tuff-web/*')
      expect(headers).toContain('/_console/*')
      expect(headers).toContain('/_console/index.html')
      expect(headers).toContain('no-cache, no-store, must-revalidate')
      expect(countCloudflareHeaderRules(headers)).toBe(result.headerRuleCount)
      expect(result.headerRuleCount).toBeLessThanOrEqual(100)
      expect(result.consoleFiles).toBe(2)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects path collisions if tuff-web unexpectedly emits a _console directory', () => {
    const { root, tuffWebDir, consoleDir, outputDir } = createFixtureDirs()
    try {
      mkdirSync(join(tuffWebDir, '_console'), { recursive: true })
      writeFileSync(join(tuffWebDir, '_console/clash.js'), '')
      expect(() => stageUnifiedCfAssets({ repoRoot: root, tuffWebDir, consoleDir, outputDir }))
        .toThrow(/path collision/i)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
