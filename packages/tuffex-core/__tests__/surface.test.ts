import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isTxCoreSurfaceMode,
  isTxFxSurfaceMode,
  isTxSurfaceMode,
  normalizeTxSurfaceMode,
  resetTxSurfaceWarnings,
  resolveEffectiveTxSurfaceMode,
  resolveTxSurfaceConfig,
  TX_CORE_SURFACE_MODES,
  TX_DEFAULT_SURFACE_CONFIG,
  TX_DEFAULT_SURFACE_MODE,
  TX_FX_SURFACE_MODES,
  TX_SURFACE_MODES,
  TX_SURFACE_PRESETS,
} from '../src/surface'

describe('surface contract', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    resetTxSurfaceWarnings()
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
    vi.unstubAllEnvs()
  })

  it('locks default surface mode to refraction with solid fallback and partitions core vs fx modes', () => {
    expect(TX_DEFAULT_SURFACE_MODE).toBe('refraction')
    expect(TX_DEFAULT_SURFACE_CONFIG).toEqual({ mode: 'refraction', fallbackMode: 'solid' })
    expect(TX_CORE_SURFACE_MODES).toEqual(['solid', 'elevated', 'recessed', 'plain', 'mask'])
    expect(TX_FX_SURFACE_MODES).toEqual(['refraction', 'glass', 'blur', 'acrylic', 'mica'])
    expect(TX_SURFACE_MODES).toEqual([...TX_CORE_SURFACE_MODES, ...TX_FX_SURFACE_MODES])
    expect(TX_SURFACE_PRESETS).toContain('card')
    expect(TX_SURFACE_PRESETS).toContain('section')

    expect(isTxCoreSurfaceMode('solid')).toBe(true)
    expect(isTxCoreSurfaceMode('refraction')).toBe(false)
    expect(isTxFxSurfaceMode('refraction')).toBe(true)
    expect(isTxFxSurfaceMode('solid')).toBe(false)
    expect(isTxSurfaceMode('elevated')).toBe(true)
    expect(isTxSurfaceMode('pure')).toBe(false)
  })

  it('normalizes legacy pure/flat modes to solid with deduped dev warning', () => {
    expect(normalizeTxSurfaceMode('solid', 'TxCard')).toBe('solid')
    expect(normalizeTxSurfaceMode('refraction', 'TxCard')).toBe('refraction')
    expect(normalizeTxSurfaceMode(undefined, 'TxCard')).toBe('refraction')
    expect(warnSpy).not.toHaveBeenCalled()

    expect(normalizeTxSurfaceMode('pure', 'TxCard')).toBe('solid')
    expect(normalizeTxSurfaceMode('pure', 'TxCard')).toBe('solid')
    expect(normalizeTxSurfaceMode('flat', 'TxCard')).toBe('solid')
    expect(warnSpy).toHaveBeenCalledTimes(2)

    expect(normalizeTxSurfaceMode('unknown-surface', 'TxCard', 'elevated')).toBe('elevated')
    expect(warnSpy).toHaveBeenCalledTimes(3)
  })

  it('suppresses warnings in production mode', () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect(normalizeTxSurfaceMode('pure', 'TxCard')).toBe('solid')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('resolves inherited surface provider configs and degrades fx modes cleanly without a renderer', () => {
    expect(resolveTxSurfaceConfig()).toEqual({ mode: 'refraction', fallbackMode: 'solid' })

    const parent = resolveTxSurfaceConfig({ mode: 'refraction', fx: 'balanced', preset: 'card' })
    expect(parent).toEqual({
      mode: 'refraction',
      fallbackMode: 'solid',
      preset: 'card',
      fx: 'balanced',
    })

    const child = resolveTxSurfaceConfig({ preset: 'section' }, parent)
    expect(child).toEqual({
      mode: 'refraction',
      fallbackMode: 'solid',
      preset: 'section',
      fx: 'balanced',
    })

    const explicitSolid = resolveTxSurfaceConfig({ mode: 'solid' }, parent)
    expect(explicitSolid.mode).toBe('solid')

    expect(resolveEffectiveTxSurfaceMode('solid', false)).toEqual({ mode: 'solid', degraded: false })
    expect(resolveEffectiveTxSurfaceMode('refraction', true)).toEqual({ mode: 'refraction', degraded: false })
    expect(resolveEffectiveTxSurfaceMode('refraction', false)).toEqual({ mode: 'solid', degraded: true })
    expect(resolveEffectiveTxSurfaceMode('glass', false, 'elevated')).toEqual({ mode: 'elevated', degraded: true })
  })
})
