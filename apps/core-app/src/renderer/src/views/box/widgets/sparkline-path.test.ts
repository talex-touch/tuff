import { describe, expect, it } from 'vitest'
import { buildRingGaugeGeometry, buildSparklineGeometry } from './sparkline-path'

describe('buildSparklineGeometry', () => {
  it('returns hasData=false for empty or non-finite samples', () => {
    expect(buildSparklineGeometry([])).toEqual({
      linePoints: '',
      areaPoints: '',
      hasData: false
    })
    expect(buildSparklineGeometry([Number.NaN, Number.POSITIVE_INFINITY])).toEqual({
      linePoints: '',
      areaPoints: '',
      hasData: false
    })
  })

  it('draws a horizontal segment for a single sample', () => {
    const geom = buildSparklineGeometry([50], { width: 100, height: 28, min: 0, max: 100 })
    expect(geom.hasData).toBe(true)
    expect(geom.linePoints).toBe('0.0,14.0 100.0,14.0')
    expect(geom.areaPoints).toBe('0,28.0 0.0,14.0 100.0,14.0 100.0,28.0')
  })

  it('normalizes multi-point 61-sample series within viewBox bounds without NaN', () => {
    const samples = Array.from({ length: 61 }, (_, i) => (i % 10) * 10)
    const geom = buildSparklineGeometry(samples, { width: 100, height: 28, min: 0, max: 100 })
    expect(geom.hasData).toBe(true)
    expect(geom.linePoints.includes('NaN')).toBe(false)
    expect(geom.linePoints.split(' ')).toHaveLength(61)
  })

  it('handles constant flat series and inverted min/max cleanly', () => {
    const flat = buildSparklineGeometry([42, 42, 42], { width: 100, height: 28 })
    expect(flat.hasData).toBe(true)
    expect(flat.linePoints).toBe('0.0,14.0 50.0,14.0 100.0,14.0')

    const inverted = buildSparklineGeometry([25, 75], { width: 100, height: 28, min: 100, max: 0 })
    expect(inverted.hasData).toBe(true)
    expect(inverted.linePoints.includes('NaN')).toBe(false)
  })
})

describe('buildRingGaugeGeometry', () => {
  it('preserves null when no limit is configured instead of fabricating a percentage', () => {
    const geom = buildRingGaugeGeometry(null, 14)
    expect(geom.clampedPercent).toBeNull()
    expect(geom.dashOffset).toBeCloseTo(geom.circumference, 5)
  })

  it('clamps valid percentages to [0, 100] and computes stroke-dashoffset', () => {
    const half = buildRingGaugeGeometry(50, 14)
    expect(half.clampedPercent).toBe(50)
    expect(half.dashOffset).toBeCloseTo(half.circumference * 0.5, 5)

    const over = buildRingGaugeGeometry(140, 14)
    expect(over.clampedPercent).toBe(100)
    expect(over.dashOffset).toBeCloseTo(0, 5)

    const under = buildRingGaugeGeometry(-15, 14)
    expect(under.clampedPercent).toBe(0)
    expect(under.dashOffset).toBeCloseTo(under.circumference, 5)
  })
})
