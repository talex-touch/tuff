import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  dealDesignDirections,
  formatDirectionPromptBlock,
  formatDirectionProposal,
  getDesignDirectionById,
  listDesignDirectionIds,
  TDS_DESIGN_DIRECTIONS,
} from '../tds-direction-dealer'
import {
  TDS_DESIGN_DIRECTIONS as catalogFromPromptSubpath,
  dealDesignDirections as dealFromPromptSubpath,
  formatDirectionProposal as formatFromPromptSubpath,
} from '../prompt'

interface TdsTokensCatalog {
  themes: {
    light: { shell: Record<string, string> }
    dark: { shell: Record<string, string> }
    highContrastLight: { shell: Record<string, string> }
    highContrastDark: { shell: Record<string, string> }
  }
  scales: {
    radius: { shell: Record<string, string> }
    spacing: { shell: Record<string, string> }
    chrome: {
      shell: Record<string, string>
      nonMacOverride: { tokens: Record<string, string> }
    }
    motion: { shell: Record<string, string> }
  }
  typography: {
    sizes: { shell: Record<string, string> }
    families: { shell: Record<string, string> }
    weights: { shell: Record<string, string> }
  }
}

const TOKENS_JSON_PATH = resolve(__dirname, '../../../../../../docs/design/tds/tokens.json')
const BUILTIN_THEME_PACK_IDS = new Set([
  'tds-apple-neutral',
  'tds-obsidian-cobalt',
  'tds-paper-ink',
  'tds-graphite-emerald',
])

function loadCanonicalShellTokens(): Set<string> {
  const catalog = JSON.parse(readFileSync(TOKENS_JSON_PATH, 'utf8')) as TdsTokensCatalog
  return new Set<string>([
    ...Object.keys(catalog.themes.light.shell),
    ...Object.keys(catalog.themes.dark.shell),
    ...Object.keys(catalog.themes.highContrastLight.shell),
    ...Object.keys(catalog.themes.highContrastDark.shell),
    ...Object.keys(catalog.scales.radius.shell),
    ...Object.keys(catalog.scales.spacing.shell),
    ...Object.keys(catalog.scales.chrome.shell),
    ...Object.keys(catalog.scales.chrome.nonMacOverride.tokens),
    ...Object.keys(catalog.scales.motion.shell),
    ...Object.keys(catalog.typography.sizes.shell),
    ...Object.keys(catalog.typography.families.shell),
    ...Object.keys(catalog.typography.weights.shell),
  ])
}

describe('tds-direction-dealer catalog', () => {
  it('curates >= 12 distinct, TDS-aligned directions with unique (archetype, surfaceStyle) pairs', () => {
    expect(TDS_DESIGN_DIRECTIONS.length).toBeGreaterThanOrEqual(12)
    expect(catalogFromPromptSubpath).toBe(TDS_DESIGN_DIRECTIONS)
    expect(dealFromPromptSubpath).toBe(dealDesignDirections)
    expect(formatFromPromptSubpath).toBe(formatDirectionProposal)

    const canonicalTokens = loadCanonicalShellTokens()
    const seenIds = new Set<string>()
    const seenPairs = new Set<string>()

    for (const dir of TDS_DESIGN_DIRECTIONS) {
      expect(seenIds.has(dir.id), `Duplicate direction id: ${dir.id}`).toBe(false)
      seenIds.add(dir.id)

      const pairKey = `${dir.layoutArchetype}|${dir.surfaceStyle}`
      expect(seenPairs.has(pairKey), `Duplicate (archetype, surfaceStyle) pair: ${pairKey}`).toBe(false)
      seenPairs.add(pairKey)

      expect(dir.name.length).toBeGreaterThan(2)
      expect(dir.tagline.length).toBeGreaterThan(10)
      expect(dir.industries.length).toBeGreaterThanOrEqual(4)
      expect(dir.antiPatterns.length).toBeGreaterThanOrEqual(3)
      expect(BUILTIN_THEME_PACK_IDS.has(dir.paletteHint.themePack)).toBe(true)

      // Palette hints must stay anchored to TDS tokens and never suggest purple gradients.
      const paletteText = [
        dir.paletteHint.canvasRole,
        dir.paletteHint.surfaceRole,
        dir.paletteHint.accentRole,
        dir.paletteHint.contrastNote,
      ].join(' ')
      expect(paletteText).toContain('--shell-')
      expect(paletteText.toLowerCase()).not.toMatch(/linear-gradient|purple|indigo|magenta/)

      // Every referenced --shell-* token across the entire direction block must exist in tokens.json.
      const promptBlock = formatDirectionPromptBlock(dir)
      const tokens = [...new Set(promptBlock.match(/--shell-[a-z0-9-]+/g) ?? [])]
      expect(tokens.length).toBeGreaterThanOrEqual(4)
      for (const token of tokens) {
        expect(canonicalTokens.has(token), `Unknown token ${token} in ${dir.id}`).toBe(true)
      }
    }

    expect(listDesignDirectionIds()).toHaveLength(TDS_DESIGN_DIRECTIONS.length)
    expect(getDesignDirectionById('  OBSIDIAN-INSTRUMENT ')).toBe(
      TDS_DESIGN_DIRECTIONS.find(d => d.id === 'obsidian-instrument'),
    )
    expect(getDesignDirectionById('does-not-exist')).toBeUndefined()
  })
})

describe('dealDesignDirections', () => {
  it('is 100% deterministic for a given seed and varies across different seeds', () => {
    const first = dealDesignDirections({
      prompt: 'Build a SaaS analytics workspace',
      industry: 'saas',
      seed: 'session-42',
    })
    const second = dealDesignDirections({
      prompt: 'Build a SaaS analytics workspace',
      industry: 'saas',
      seed: 'session-42',
    })
    const numSeedA = dealDesignDirections({ seed: 1337 })
    const numSeedB = dealDesignDirections({ seed: 1337 })

    expect(first.map(d => d.id)).toEqual(second.map(d => d.id))
    expect(numSeedA.map(d => d.id)).toEqual(numSeedB.map(d => d.id))
    expect(first).toHaveLength(3)

    // Across 20 distinct seeds with no prompt bias, the dealer produces genuine anti-monotony variety.
    const uniqueHands = new Set<string>()
    const seenDirectionIds = new Set<string>()
    for (let s = 0; s < 20; s += 1) {
      const hand = dealDesignDirections({ seed: `variety-${s}` })
      expect(hand).toHaveLength(3)
      uniqueHands.add(hand.map(d => d.id).join(','))
      for (const dir of hand)
        seenDirectionIds.add(dir.id)
    }
    expect(uniqueHands.size).toBeGreaterThanOrEqual(12)
    expect(seenDirectionIds.size).toBeGreaterThanOrEqual(10)
  })

  it('guarantees mutually distinct layoutArchetype and surfaceStyle across returned options', () => {
    const prompts = [
      '',
      'dark telemetry analytics dashboard workbench',
      'minimalist editorial paper publishing blog',
      'consumer mobile bento app with refraction glass',
      'technical cloud architecture schematic blueprint',
      '帮我设计一个暗黑数据看板工作台',
      '做一个极简电商商品页',
    ]

    for (const prompt of prompts) {
      for (let seed = 0; seed < 15; seed += 1) {
        const dealt = dealDesignDirections({ prompt, seed })
        expect(dealt).toHaveLength(3)

        const archetypes = new Set(dealt.map(d => d.layoutArchetype))
        const surfaces = new Set(dealt.map(d => d.surfaceStyle))
        expect(archetypes.size, `Duplicate archetype for "${prompt}" seed=${seed}`).toBe(3)
        expect(surfaces.size, `Duplicate surfaceStyle for "${prompt}" seed=${seed}`).toBe(3)
      }
    }

    // Even when requesting 6 directions (full archetype/surface capacity), all 6 remain distinct.
    const six = dealDesignDirections({ count: 6, seed: 'six-way-distinct' })
    expect(six).toHaveLength(6)
    expect(new Set(six.map(d => d.layoutArchetype)).size).toBe(6)
    expect(new Set(six.map(d => d.surfaceStyle)).size).toBe(6)
  })

  it('enforces anti-repetition via excludeIds across consecutive rounds', () => {
    const history: string[] = []

    for (let round = 1; round <= 4; round += 1) {
      const dealt = dealDesignDirections({
        prompt: 'SaaS product showcase',
        count: 3,
        excludeIds: history,
        seed: `round-${round}`,
      })
      expect(dealt).toHaveLength(3)

      for (const dir of dealt) {
        expect(history.includes(dir.id), `Repeated direction ${dir.id} in round ${round}`).toBe(false)
      }
      if (round <= 3) {
        expect(new Set(dealt.map(d => d.layoutArchetype)).size).toBe(3)
        expect(new Set(dealt.map(d => d.surfaceStyle)).size).toBe(3)
      }

      history.push(...dealt.map(d => d.id))
    }

    // All 12 directions dealt across 4 non-overlapping rounds.
    expect(new Set(history).size).toBe(12)

    // Excluding all 12 yields an empty array rather than repeating an excluded direction.
    const exhausted = dealDesignDirections({
      count: 3,
      excludeIds: history.map(id => ` ${id.toUpperCase()} `),
      seed: 'round-5',
    })
    expect(exhausted).toEqual([])
  })

  it('scores domain relevance accurately for both English and Chinese briefs', () => {
    const telemetryDeal = dealDesignDirections({
      prompt: 'Build an observability analytics dashboard for fintech telemetry',
      industry: 'observability',
      seed: 'rel-1',
    })
    expect(telemetryDeal.some(d => d.id === 'obsidian-instrument')).toBe(true)

    const zhBlueprintDeal = dealDesignDirections({
      prompt: '画一个微服务基础设施架构图和拓扑原理图',
      seed: 'rel-2',
    })
    expect(zhBlueprintDeal.some(d => d.id === 'technical-blueprint')).toBe(true)

    const zhEditorialDeal = dealDesignDirections({
      prompt: '设计一个温暖纸张质感的博客阅读和专栏写作页面',
      seed: 'rel-3',
    })
    expect(zhEditorialDeal.some(d => d.id === 'warm-paper-studio')).toBe(true)

    const zhMobileDeal = dealDesignDirections({
      prompt: '做一个移动端手机 App 首页便当格原型',
      seed: 'rel-4',
    })
    expect(zhMobileDeal.some(d => d.id === 'soft-bento-consumer')).toBe(true)
  })

  it('handles count edge cases cleanly without duplicates', () => {
    expect(dealDesignDirections({ count: 0, seed: 'edge' })).toEqual([])
    expect(dealDesignDirections({ count: -3, seed: 'edge' })).toEqual([])
    expect(dealDesignDirections({ count: 1, seed: 'edge' })).toHaveLength(1)

    const eight = dealDesignDirections({ count: 8, seed: 'edge-8' })
    expect(eight).toHaveLength(8)
    expect(new Set(eight.map(d => d.id)).size).toBe(8)

    const clamped = dealDesignDirections({ count: 99, seed: 'edge-99' })
    expect(clamped).toHaveLength(TDS_DESIGN_DIRECTIONS.length)
  })
})

describe('formatDirectionProposal', () => {
  it('emits JSON/OpenUI-friendly structured data and compact EN/ZH markdown summaries', () => {
    const dealt = dealDesignDirections({
      prompt: 'SaaS billing dashboard',
      seed: 'proposal-test',
    })

    const enProposal = formatDirectionProposal(dealt)
    expect(enProposal.options).toHaveLength(3)
    expect(enProposal.options.map(o => o.choice)).toEqual([1, 2, 3])
    expect(enProposal.data.kind).toBe('tds-direction-proposal')
    expect(enProposal.data.optionCount).toBe(3)
    expect(JSON.parse(JSON.stringify(enProposal.data))).toEqual(enProposal.data)

    expect(enProposal.markdown).toContain('Choose 1 of 3 Visual Directions')
    expect(enProposal.markdown).toContain(`1. **${dealt[0]!.name}** (\`${dealt[0]!.id}\`)`)
    expect(enProposal.markdown).toContain(`2. **${dealt[1]!.name}** (\`${dealt[1]!.id}\`)`)
    expect(enProposal.markdown).toContain(`3. **${dealt[2]!.name}** (\`${dealt[2]!.id}\`)`)
    expect(enProposal.markdown).toContain('Theme Pack:')

    const zhProposal = formatDirectionProposal(dealt, { locale: 'zh' })
    expect(zhProposal.markdown).toContain('请选择一个视觉方向（共 3 项）')
    expect(zhProposal.markdown).toContain('请回复编号（1-3）')

    const emptyProposal = formatDirectionProposal([])
    expect(emptyProposal.options).toEqual([])
    expect(emptyProposal.data.optionCount).toBe(0)
    expect(emptyProposal.markdown).toContain('excludeIds')
  })
})
