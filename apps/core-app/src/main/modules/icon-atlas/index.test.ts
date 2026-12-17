import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildIconAtlas } from '../../../../scripts/build-icon-atlas.mjs'
import {
  MAX_ICON_GLYPH_BATCH_SIZE,
  parseIconClassName,
  resetIconAtlasCache,
  resolveIconGlyphs,
  setIconAtlasDirForTesting
} from './index'

describe('main icon-atlas runtime resolver', () => {
  afterEach(() => {
    setIconAtlasDirForTesting(null)
    resetIconAtlasCache()
  })

  it('parses allowlisted icon classes and rejects malformed or unsafe inputs', () => {
    expect(parseIconClassName('i-ri-apps-line')).toEqual({ prefix: 'ri', name: 'apps-line' })
    expect(parseIconClassName('i-carbon-circle-filled')).toEqual({
      prefix: 'carbon',
      name: 'circle-filled'
    })
    expect(parseIconClassName('i-simple-icons-github')).toEqual({
      prefix: 'simple-icons',
      name: 'github'
    })
    expect(parseIconClassName('ri-home-line')).toEqual({ prefix: 'ri', name: 'home-line' })

    expect(parseIconClassName('')).toBeNull()
    expect(parseIconClassName('../etc/passwd')).toBeNull()
    expect(parseIconClassName('i-ri-home<script>')).toBeNull()
    expect(parseIconClassName('i-mdi-home')).toBeNull()
    expect(parseIconClassName('i-ri-UPPER')).toBeNull()
  })

  it('resolves Remix, multi-element Carbon, and Simple Icons from compiled Brotli atlas files', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'tuff-icon-atlas-'))
    try {
      const summary = buildIconAtlas(tmpDir)
      expect(summary.collections).toHaveLength(3)
      for (const col of summary.collections) {
        expect(col.compressedBytes).toBeGreaterThan(100_000)
        expect(col.icons).toBeGreaterThan(2000)
      }

      setIconAtlasDirForTesting(tmpDir)

      const resolved = await resolveIconGlyphs([
        'i-ri-apps-line',
        'i-carbon-circle-filled',
        'i-carbon-ibm-watsonx-code-assistant-for-z-validation-assistant',
        'i-simple-icons-github',
        'i-ri-does-not-exist-9999',
        'invalid-class-name'
      ])

      expect(resolved['i-ri-apps-line']).toMatchObject({
        w: 24,
        h: 24,
        body: expect.stringContaining('<path')
      })
      expect(resolved['i-carbon-circle-filled']).toMatchObject({
        w: 32,
        h: 32,
        body: expect.stringContaining('<circle')
      })
      expect(
        resolved['i-carbon-ibm-watsonx-code-assistant-for-z-validation-assistant']?.body
      ).toBeTruthy()
      expect(resolved['i-simple-icons-github']).toMatchObject({
        w: 24,
        h: 24,
        body: expect.stringContaining('<path')
      })
      expect(resolved['i-ri-does-not-exist-9999']).toBeNull()
      expect(resolved['invalid-class-name']).toBeNull()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('caps single-request batch size at MAX_ICON_GLYPH_BATCH_SIZE and deduplicates entries', async () => {
    const inputs = Array.from(
      { length: MAX_ICON_GLYPH_BATCH_SIZE + 20 },
      (_, i) => `i-ri-missing-${i}`
    )
    const resolved = await resolveIconGlyphs(['i-ri-home-line', 'i-ri-home-line', ...inputs])
    expect(Object.keys(resolved).length).toBe(MAX_ICON_GLYPH_BATCH_SIZE)
    expect(resolved['i-ri-home-line']?.body).toContain('<path')
  })

  it('excludes Object.prototype inherited property names from glyph and alias lookups', async () => {
    const resolved = await resolveIconGlyphs([
      'i-ri-constructor',
      'i-ri-tostring',
      'i-ri-valueof',
      'i-ri-hasownproperty'
    ])
    expect(resolved['i-ri-constructor']).toBeNull()
    expect(resolved['i-ri-tostring']).toBeNull()
    expect(resolved['i-ri-valueof']).toBeNull()
    expect(resolved['i-ri-hasownproperty']).toBeNull()
  })
})
