import { describe, expect, it } from 'vitest'
import {
  isShortLocale,
  isZhLocale,
  normalizeNexusLocale,
  resolveNexusAppLocale,
  resolveNexusShortLocale,
} from './locale'

describe('nexus locale helpers', () => {
  it('normalizes valid zh and en variants to short locales', () => {
    expect(normalizeNexusLocale('zh')).toBe('zh')
    expect(normalizeNexusLocale('zh-CN')).toBe('zh')
    expect(normalizeNexusLocale('zh-Hant')).toBe('zh')
    expect(normalizeNexusLocale(' zh_TW ')).toBe('zh')
    expect(normalizeNexusLocale('en')).toBe('en')
    expect(normalizeNexusLocale('en-US')).toBe('en')
    expect(normalizeNexusLocale('EN_gb')).toBe('en')
  })

  it('returns null on unrecognized, empty, or missing values', () => {
    expect(normalizeNexusLocale('')).toBeNull()
    expect(normalizeNexusLocale('   ')).toBeNull()
    expect(normalizeNexusLocale('ja-JP')).toBeNull()
    expect(normalizeNexusLocale('fr')).toBeNull()
    expect(normalizeNexusLocale(null)).toBeNull()
    expect(normalizeNexusLocale(undefined)).toBeNull()
  })

  it('resolves BCP-47 app locales and short locales with deterministic en-US/en defaults', () => {
    expect(resolveNexusAppLocale('zh')).toBe('zh-CN')
    expect(resolveNexusAppLocale('zh-Hant')).toBe('zh-CN')
    expect(resolveNexusAppLocale('en')).toBe('en-US')
    expect(resolveNexusAppLocale('de-DE')).toBe('en-US')
    expect(resolveNexusAppLocale(undefined)).toBe('en-US')

    expect(resolveNexusShortLocale('zh-CN')).toBe('zh')
    expect(resolveNexusShortLocale('en-GB')).toBe('en')
    expect(resolveNexusShortLocale('ja')).toBe('en')
    expect(resolveNexusShortLocale(null)).toBe('en')
  })

  it('detects Chinese locales and validates strict short locales', () => {
    expect(isZhLocale('zh')).toBe(true)
    expect(isZhLocale('zh-CN')).toBe(true)
    expect(isZhLocale('ZH_hk')).toBe(true)
    expect(isZhLocale('en')).toBe(false)
    expect(isZhLocale('ja')).toBe(false)
    expect(isZhLocale(null)).toBe(false)

    expect(isShortLocale('zh')).toBe(true)
    expect(isShortLocale('en')).toBe(true)
    expect(isShortLocale('zh-CN')).toBe(false)
    expect(isShortLocale('none')).toBe(false)
  })
})
