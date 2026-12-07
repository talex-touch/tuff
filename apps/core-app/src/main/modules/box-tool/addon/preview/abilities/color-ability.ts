import type {
  PreviewAbilityResult,
  PreviewAbilitySafetyPolicy,
  PreviewCardPayload
} from '@talex-touch/utils'
import type { PreviewAbilityContext } from '../preview-ability'
import { i18nMsg } from '@talex-touch/utils/i18n'
import { BasePreviewAbility } from '../preview-ability'
import {
  buildColorPreviewCardMeta,
  parseColorLiteral,
  type ParsedColorValue
} from '../color-engine'

type TargetColorFormat = 'hex' | 'rgb' | 'hsl' | 'oklch'

const COLOR_CONVERSION_PATTERN = /^(.+?)\s+(?:to|in|as|->|转|换成)\s+(hex|rgba?|hsla?|oklch)\s*$/i

interface ParsedColorQuery {
  parsed: ParsedColorValue
  targetFormat?: TargetColorFormat
}

function normalizeTargetFormat(raw: string): TargetColorFormat {
  const lower = raw.trim().toLowerCase()
  if (lower.startsWith('rgb')) return 'rgb'
  if (lower.startsWith('hsl')) return 'hsl'
  if (lower === 'oklch') return 'oklch'
  return 'hex'
}

function parseColorQuery(text: string): ParsedColorQuery | null {
  const trimmed = text.trim()
  if (!trimmed) return null

  const conversionMatch = COLOR_CONVERSION_PATTERN.exec(trimmed)
  if (conversionMatch) {
    const parsed = parseColorLiteral(conversionMatch[1])
    if (!parsed) return null
    return {
      parsed,
      targetFormat: normalizeTargetFormat(conversionMatch[2])
    }
  }

  const parsed = parseColorLiteral(trimmed)
  return parsed ? { parsed } : null
}

function formatGamutLabel(gamut: ParsedColorValue['gamut'], isZh: boolean): string {
  if (gamut === 'srgb') return 'sRGB'
  if (gamut === 'display-p3')
    return isZh ? 'Display P3（超出 sRGB，已色域映射）' : 'Display P3 (mapped to sRGB)'
  return isZh ? '超出 P3/sRGB 色域（已映射）' : 'Wide gamut (mapped to sRGB)'
}

export class ColorPreviewAbility extends BasePreviewAbility {
  readonly id = 'preview.color'
  override readonly label = 'Color'
  readonly priority = 20
  override readonly safety: PreviewAbilitySafetyPolicy = {
    input: {
      maxLength: 140,
      syntax:
        'named colors, #rgb/#rgba/#rrggbb/#rrggbbaa, rgb(a), hsl(a), oklch(), or "<color> to <format>"',
      notes:
        'Pure deterministic color parser and bidirectional sRGB/HSL/OKLCH converter with WCAG contrast.'
    },
    dependencies: ['parser'],
    usesDynamicExecution: false,
    usesNetwork: false,
    usesCache: false
  }

  override canHandle(query: { text?: string }): boolean {
    if (!query.text || query.text.length > this.safety.input.maxLength) {
      return false
    }
    return parseColorQuery(query.text) !== null
  }

  override async execute(context: PreviewAbilityContext): Promise<PreviewAbilityResult | null> {
    const startedAt = Date.now()
    const original = this.getNormalizedQuery(context.query)
    if (!original || !this.isInputWithinLimit(context)) return null

    const queryResult = parseColorQuery(original)
    if (!queryResult) return null
    this.throwIfAborted(context.signal)

    const { parsed, targetFormat } = queryResult
    const isZh = (context.locale ?? 'zh-CN').startsWith('zh')
    const primaryFormat: TargetColorFormat = targetFormat ?? 'hex'
    const primaryValue = parsed.formats[primaryFormat]
    const secondaryFormat: TargetColorFormat = primaryFormat === 'oklch' ? 'hex' : 'oklch'
    const secondaryLabel = secondaryFormat.toUpperCase()
    const secondaryValue = parsed.formats[secondaryFormat]
    const colorPreview = buildColorPreviewCardMeta(parsed)

    const badges: string[] = [parsed.sourceFormat.toUpperCase()]
    if (parsed.rgb.alpha < 1) {
      badges.push(`α ${Math.round(parsed.rgb.alpha * 100)}%`)
    }
    if (!parsed.inSrgbGamut) {
      badges.push(parsed.inP3Gamut ? 'P3' : 'Wide Gamut')
    }

    const warnings = parsed.inSrgbGamut
      ? undefined
      : [
          isZh
            ? '输入 OKLCH 颜色超出 sRGB 色域，HEX/RGB/HSL 已按保亮度色域映射输出。'
            : 'Input OKLCH color exceeds sRGB gamut; HEX/RGB/HSL values are chroma-mapped into sRGB.'
        ]

    const payload: PreviewCardPayload = {
      abilityId: this.id,
      title: original,
      subtitle: i18nMsg('previewCard.color.subtitle'),
      primaryLabel: targetFormat ? primaryFormat.toUpperCase() : i18nMsg('previewCard.color.color'),
      primaryValue,
      secondaryLabel,
      secondaryValue,
      badges,
      chips: [
        { label: 'HEX', value: parsed.formats.hex },
        { label: 'RGB', value: parsed.formats.rgb },
        { label: 'HSL', value: parsed.formats.hsl },
        { label: 'OKLCH', value: parsed.formats.oklch }
      ],
      sections: [
        {
          title: i18nMsg('previewCard.common.details'),
          rows: [
            {
              label: isZh ? '白底对比度' : 'On White',
              value: `${parsed.contrast.onWhite.ratio}:1 (${parsed.contrast.onWhite.grade})`,
              emphasize: parsed.contrast.onWhite.ratio >= 4.5
            },
            {
              label: isZh ? '黑底对比度' : 'On Black',
              value: `${parsed.contrast.onBlack.ratio}:1 (${parsed.contrast.onBlack.grade})`,
              emphasize: parsed.contrast.onBlack.ratio >= 4.5
            },
            {
              label: isZh ? '色域' : 'Gamut',
              value: formatGamutLabel(parsed.gamut, isZh)
            },
            {
              label: isZh ? '相对亮度' : 'Luminance',
              value: `${(parsed.relativeLuminance * 100).toFixed(1)}%`
            }
          ]
        }
      ],
      warnings,
      accentColor: parsed.formats.hex.slice(0, 7),
      meta: {
        colorPreview
      }
    }

    return {
      abilityId: this.id,
      confidence: 0.9,
      payload,
      durationMs: Date.now() - startedAt
    }
  }
}
