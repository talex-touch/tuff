import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const qaRunner = require('../../screenshot-acceptance/qa-runner.cjs')

describe('screenshot-acceptance headless visual & OCR QA pipeline', () => {
  it('encodes/decodes PNG cleanly and validates SDF rounded corners, transparent corners, and shadow bands', () => {
    const png = qaRunner.generateSdfRoundedCardPng({
      width: 160,
      height: 120,
      shadowMargin: 12,
      cornerRadius: 18,
      borderWidth: 2
    })
    expect(png.subarray(0, 8).equals(qaRunner.PNG_SIGNATURE)).toBe(true)

    const inspection = qaRunner.inspectComposedPng(png)
    expect(inspection.passed).toBe(true)
    expect(inspection.width).toBe(160)
    expect(inspection.height).toBe(120)
    expect(inspection.centerAlpha).toBe(255)
    expect(inspection.antialiasedPixels).toBeGreaterThan(20)
    expect(inspection.shadowBandPixels).toBeGreaterThan(24)
    expect(inspection.failures).toEqual([])
  })

  it('flags broken rounded corners or opaque alpha corruption', () => {
    const width = 64
    const height = 64
    const opaqueRgba = new Uint8Array(width * height * 4)
    for (let i = 0; i < opaqueRgba.length; i += 4) {
      opaqueRgba[i] = 40
      opaqueRgba[i + 1] = 40
      opaqueRgba[i + 2] = 40
      opaqueRgba[i + 3] = 255
    }
    const corruptPng = qaRunner.encodeRgbaToPng(width, height, opaqueRgba)
    const inspection = qaRunner.inspectComposedPng(corruptPng)
    expect(inspection.passed).toBe(false)
    expect(inspection.failures.some((f: string) => f.startsWith('CORNER_NOT_TRANSPARENT'))).toBe(
      true
    )
    expect(
      inspection.failures.some((f: string) => f.startsWith('SDF_ANTIALIASING_INSUFFICIENT'))
    ).toBe(true)

    expect(() => qaRunner.decodePngToRgba(Buffer.from('not-a-png'))).toThrow('PNG_INVALID_MAGIC')
  })

  it('computes deterministic golden pixel diffs and emits a valid diff PNG artifact on regression', () => {
    const golden = qaRunner.generateSdfRoundedCardPng({ width: 96, height: 80 })
    const identicalDiff = qaRunner.comparePngBuffers(golden, golden)
    expect(identicalDiff.passed).toBe(true)
    expect(identicalDiff.mismatchedPixels).toBe(0)

    const decoded = qaRunner.decodePngToRgba(golden)
    const mutated = new Uint8Array(decoded.rgba)
    for (let y = 30; y < 50; y += 1) {
      for (let x = 30; x < 60; x += 1) {
        const idx = (y * decoded.width + x) * 4
        mutated[idx] = 255
        mutated[idx + 1] = 0
        mutated[idx + 2] = 0
        mutated[idx + 3] = 255
      }
    }
    const mutatedPng = qaRunner.encodeRgbaToPng(decoded.width, decoded.height, mutated)
    const regressionDiff = qaRunner.comparePngBuffers(mutatedPng, golden, {
      maxMismatchRatio: 0.01
    })
    expect(regressionDiff.passed).toBe(false)
    expect(regressionDiff.mismatchedPixels).toBe(600)
    expect(regressionDiff.diffPng).toBeInstanceOf(Buffer)
    expect(qaRunner.decodePngToRgba(regressionDiff.diffPng).width).toBe(96)
  })

  it('evaluates OCR recall and runs end-to-end headless QA with JSON + diff PNG artifact output', async () => {
    expect(
      qaRunner.evaluateOcrRecall(['Tuff', 'Screenshot', 'QA'], 'Tuff Screenshot QA passed', 0.95)
        .passed
    ).toBe(true)
    expect(qaRunner.evaluateOcrRecall(['Tuff', 'Screenshot', 'QA'], 'Tuff only', 0.95).passed).toBe(
      false
    )

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-screenshot-qa-test-'))
    try {
      const goldenPng = qaRunner.generateSdfRoundedCardPng({ width: 120, height: 90 })
      const reportOut = path.join(tmpDir, 'qa-report.json')
      const diffOut = path.join(tmpDir, 'diff.png')

      const deterministicAddon = {
        handshake: () => ({ ok: true, protocolVersion: 1 }),
        probe: () => ({ ok: true, engine: 'screencapturekit', permissionStatus: 'granted' }),
        refresh: () => ({ ok: true, displayCount: 1 }),
        capture: () => ({ png: goldenPng }),
        frozenCompose: ({ sourcePng }: { sourcePng: Buffer }) => ({ png: sourcePng })
      }
      const deterministicOcr = {
        recognize: () => ({ text: 'Tuff Screenshot QA Acceptance Build' })
      }

      const report = await qaRunner.runHeadlessQa({
        buildSha: 'sha-test-110',
        screenshotAddon: deterministicAddon,
        ocrAddon: deterministicOcr,
        goldenPng,
        diffOut,
        out: reportOut
      })

      expect(report.passed).toBe(true)
      expect(report.engine).toBe('screencapturekit')
      expect(report.permissionStatus).toBe('granted')
      expect(report.checks.sdfInspection.passed).toBe(true)
      expect(report.checks.ocrRecall.passed).toBe(true)
      expect(report.checks.goldenDiff.passed).toBe(true)
      expect(fs.existsSync(reportOut)).toBe(true)
      expect(fs.existsSync(diffOut)).toBe(true)
      const persisted = JSON.parse(fs.readFileSync(reportOut, 'utf8'))
      expect(persisted.buildSha).toBe('sha-test-110')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
