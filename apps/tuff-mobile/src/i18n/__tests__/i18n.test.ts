import { describe, expect, it } from 'vitest'
import enUS from '@/i18n/en-US.json'
import zhCN from '@/i18n/zh-CN.json'

function flattenKeys(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenKeys(v as Record<string, unknown>, key))
    }
    else {
      out[key] = String(v ?? '')
    }
  }
  return out
}

function extractPlaceholders(text: string): string[] {
  return Array.from(text.matchAll(/\{(\w+)\}/g), m => m[1]!).sort()
}

describe('bilingual i18n parity (zh-CN <-> en-US)', () => {
  it('has identical key sets, non-empty translations, and matching interpolation tokens', () => {
    const zh = flattenKeys(zhCN as unknown as Record<string, unknown>)
    const en = flattenKeys(enUS as unknown as Record<string, unknown>)

    const zhKeys = Object.keys(zh).sort()
    const enKeys = Object.keys(en).sort()
    expect(zhKeys).toEqual(enKeys)

    for (const key of zhKeys) {
      expect(zh[key]?.trim().length, `Empty zh-CN key: ${key}`).toBeGreaterThan(0)
      expect(en[key]?.trim().length, `Empty en-US key: ${key}`).toBeGreaterThan(0)
      expect(extractPlaceholders(zh[key]!), `Placeholder mismatch for ${key}`)
        .toEqual(extractPlaceholders(en[key]!))
    }
  })
})
