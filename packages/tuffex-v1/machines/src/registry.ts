import type { TxComponentMeta, TxV1VerticalPackageMeta } from './meta.js'
import { TX_V1_DISPLAY_EXTRA_META } from './machines-display.js'
import { TX_V1_FORMS_EXTRA_META } from './machines-forms.js'
import { TX_V1_OVERLAY_EXTRA_META } from './machines-overlay.js'
import { TX_V1_PHASE2B_CONTROLS_META } from './machines-phase2b-controls.js'
import { TX_V1_PHASE2B_DATA_META } from './machines-phase2b-data.js'
import { TX_V1_PHASE2B_OVERLAYS_META } from './machines-phase2b-overlays.js'
import { TX_V1_PHASE1_COMPONENT_META } from './machines.js'
import {
  TX_FIELD_LAYOUTS,
  TX_SIZES,
  TX_SPACES,
  TX_SURFACES,
  TX_TONES,
  TX_VALIDATION_STATES,
  TX_VARIANTS,
} from './vocab.js'

export const TX_V1_COMPONENT_META: readonly TxComponentMeta[] = Object.freeze([
  ...TX_V1_PHASE1_COMPONENT_META,
  ...TX_V1_FORMS_EXTRA_META,
  ...TX_V1_DISPLAY_EXTRA_META,
  ...TX_V1_OVERLAY_EXTRA_META,
  ...TX_V1_PHASE2B_DATA_META,
  ...TX_V1_PHASE2B_CONTROLS_META,
  ...TX_V1_PHASE2B_OVERLAYS_META,
])

export interface TuffexV1Registry {
  readonly schemaVersion: '1.0.0'
  readonly count: number
  readonly enums: {
    readonly size: readonly string[]
    readonly tone: readonly string[]
    readonly variant: readonly string[]
    readonly validation: readonly string[]
    readonly surface: readonly string[]
    readonly space: readonly string[]
    readonly fieldLayout: readonly string[]
  }
  readonly components: readonly TxComponentMeta[]
}

export function buildTuffexV1Registry(): TuffexV1Registry {
  return {
    schemaVersion: '1.0.0',
    count: TX_V1_COMPONENT_META.length,
    enums: {
      size: TX_SIZES,
      tone: TX_TONES,
      variant: TX_VARIANTS,
      validation: TX_VALIDATION_STATES,
      surface: TX_SURFACES,
      space: TX_SPACES,
      fieldLayout: TX_FIELD_LAYOUTS,
    },
    components: TX_V1_COMPONENT_META,
  }
}

export interface TuffexV1FullRegistry extends TuffexV1Registry {
  readonly verticalPackageCount: number
  readonly verticalComponentCount: number
  readonly totalComponentCount: number
  readonly verticals: readonly TxV1VerticalPackageMeta[]
}

export function composeTuffexV1FullRegistry(
  verticals: readonly TxV1VerticalPackageMeta[],
): TuffexV1FullRegistry {
  const base = buildTuffexV1Registry()
  const verticalComponentCount = verticals.reduce((sum, pkg) => sum + pkg.components.length, 0)
  return {
    ...base,
    verticalPackageCount: verticals.length,
    verticalComponentCount,
    totalComponentCount: base.count + verticalComponentCount,
    verticals,
  }
}

export interface TuffexMarkupDiagnostic {
  readonly rule:
    | 'no-style-block'
    | 'no-hardcoded-hex'
    | 'invalid-enum-value'
    | 'chrome-only-refraction'
  readonly severity: 'error' | 'warning'
  readonly message: string
}

export interface TuffexMarkupValidationOptions {
  /**
   * When true, warns if a content-role component explicitly sets `surface="refraction"`
   * (opt-in audit mode for hosts enforcing `scope="chrome"` isolation).
   * Defaults to `false` since default surface across TuffEx is `'refraction'`.
   */
  readonly enforceChromeOnlyRefraction?: boolean
}

export interface TuffexMarkupValidationResult {
  readonly valid: boolean
  readonly diagnostics: readonly TuffexMarkupDiagnostic[]
}

const ENUM_ATTR_ALLOWLIST: Readonly<Record<string, ReadonlySet<string>>> = {
  size: new Set(TX_SIZES),
  tone: new Set(TX_TONES),
  variant: new Set(TX_VARIANTS),
  validation: new Set(TX_VALIDATION_STATES),
  surface: new Set(TX_SURFACES),
}

const CORE_COMPONENT_LOOKUP: ReadonlyMap<
  string,
  Pick<TxComponentMeta, 'name' | 'tagName' | 'surfaceRole' | 'propEnums'>
> = new Map(
  TX_V1_COMPONENT_META.flatMap(meta => [
    [meta.name, meta] as const,
    [meta.tagName, meta] as const,
  ]),
)

/**
 * Zero-dependency AI guardrail & MCP validator for TuffEx 1.0 templates (Vue / React / HTML WC).
 * Detects hand-written <style> blocks, raw hex literals in markup, invalid enum props,
 * and (when `options.enforceChromeOnlyRefraction` is enabled) opt-in chrome-only surface isolation violations.
 */
interface ParsedOpeningTag {
  readonly tagName: string
  readonly attrs: readonly { readonly name: string, readonly value: string }[]
}

const VALIDATED_ATTR_NAMES = new Set(['size', 'tone', 'variant', 'validation', 'surface', 'role', 'blur'])

function scanOpeningTags(source: string): ParsedOpeningTag[] {
  const tags: ParsedOpeningTag[] = []
  const len = source.length
  let i = 0

  while (i < len) {
    const lt = source.indexOf('<', i)
    const mustache = source.indexOf('{{', i)
    if (mustache !== -1 && (lt === -1 || mustache < lt)) {
      // Match @vue/compiler-core's stateInterpolation tokenizer: Vue terminates `{{ ... }}`
      // at the first `}}` regardless of JS quotes, regexes, or comments inside the expression.
      const mustacheEnd = source.indexOf('}}', mustache + 2)
      i = mustacheEnd === -1 ? mustache + 2 : mustacheEnd + 2
      continue
    }
    if (lt === -1)
      break
    if (source.startsWith('<!--', lt)) {
      const commentEnd = source.indexOf('-->', lt + 4)
      i = commentEnd === -1 ? len : commentEnd + 3
      continue
    }
    const nextCh = source[lt + 1]
    if (!nextCh || nextCh === '/' || nextCh === '!' || nextCh === '?') {
      i = lt + 1
      continue
    }

    let cursor = lt + 1
    while (cursor < len && /[\w:-]/.test(source[cursor]!)) {
      cursor += 1
    }
    const tagName = source.slice(lt + 1, cursor)
    const afterTag = source[cursor]
    const validTagBoundary = afterTag === '>'
      || (afterTag === '/' && source[cursor + 1] === '>')
      || (afterTag !== undefined && /\s/.test(afterTag))
    if (!/^[A-Z][\w:-]*$/i.test(tagName) || !validTagBoundary) {
      i = Math.max(lt + 1, cursor)
      continue
    }
    const isTuffexTag = /^(?:Tx[A-Z][A-Za-z0-9]*|tx-[a-z0-9-]+)$/.test(tagName)

    const attrs: Array<{ readonly name: string, readonly value: string }> = []
    let selfClosing = false
    while (cursor < len) {
      while (cursor < len && /\s/.test(source[cursor]!)) {
        cursor += 1
      }
      if (cursor >= len)
        break
      const ch = source[cursor]!
      if (ch === '>') {
        cursor += 1
        break
      }
      if (ch === '/' && source[cursor + 1] === '>') {
        selfClosing = true
        cursor += 2
        break
      }

      const nameStart = cursor
      while (cursor < len && !/[\s=/>]/.test(source[cursor]!)) {
        cursor += 1
      }
      const attrName = source.slice(nameStart, cursor)
      if (!attrName) {
        cursor += 1
        continue
      }

      while (cursor < len && /\s/.test(source[cursor]!)) {
        cursor += 1
      }
      if (source[cursor] !== '=') {
        continue
      }
      cursor += 1
      while (cursor < len && /\s/.test(source[cursor]!)) {
        cursor += 1
      }
      if (cursor >= len)
        break

      const quote = source[cursor]
      let attrValue = ''
      if (quote === '"' || quote === '\'') {
        cursor += 1
        const valStart = cursor
        while (cursor < len && source[cursor] !== quote) {
          cursor += 1
        }
        attrValue = source.slice(valStart, cursor)
        if (cursor < len && source[cursor] === quote) {
          cursor += 1
        }
      }
      else {
        const valStart = cursor
        while (cursor < len && !/[\s/>]/.test(source[cursor]!)) {
          cursor += 1
        }
        attrValue = source.slice(valStart, cursor)
      }
      if (isTuffexTag) {
        attrs.push({ name: attrName, value: attrValue })
      }
    }

    if (isTuffexTag) {
      tags.push({ tagName, attrs })
    }
    else if (!selfClosing && (tagName.toLowerCase() === 'script' || tagName.toLowerCase() === 'style')) {
      const closePattern = new RegExp(`</${tagName}\\s*>`, 'i')
      const closeMatch = closePattern.exec(source.slice(cursor))
      cursor = closeMatch ? cursor + closeMatch.index + closeMatch[0].length : len
    }
    i = cursor
  }

  return tags
}

export function validateTuffexV1Markup(
  source: string,
  extraComponents: readonly Pick<TxComponentMeta, 'name' | 'tagName' | 'surfaceRole' | 'propEnums'>[] = [],
  options: TuffexMarkupValidationOptions = {},
): TuffexMarkupValidationResult {
  const diagnostics: TuffexMarkupDiagnostic[] = []
  const componentLookup = extraComponents.length > 0
    ? new Map([
        ...CORE_COMPONENT_LOOKUP.entries(),
        ...extraComponents.flatMap(meta => [
          [meta.name, meta] as const,
          [meta.tagName, meta] as const,
        ]),
      ])
    : CORE_COMPONENT_LOOKUP

  if (/<style\b/i.test(source)) {
    diagnostics.push({
      rule: 'no-style-block',
      severity: 'error',
      message: 'Custom <style> blocks are disallowed in TuffEx 1.0 compositions; compose via Layout Kit, props, and semantic tokens.',
    })
  }

  const hexMatches = source.match(/#[0-9a-f]{3,8}\b/gi)
  if (hexMatches && hexMatches.length > 0) {
    diagnostics.push({
      rule: 'no-hardcoded-hex',
      severity: 'error',
      message: `Hardcoded hex color literal detected (${hexMatches[0]}). Use semantic --tx-* tokens or TxTone props instead.`,
    })
  }

  for (const { tagName: tag, attrs } of scanOpeningTags(source)) {
    const componentMeta = componentLookup.get(tag)
    if (!componentMeta)
      continue

    const declaredRoles = componentMeta.propEnums?.role
    const explicitRole = attrs.find(attr => attr.name === 'role')?.value
    const effectiveRole = declaredRoles && explicitRole && declaredRoles.includes(explicitRole)
      ? explicitRole
      : componentMeta.surfaceRole

    for (const { name: attrName, value: attrValue } of attrs) {
      if (!VALIDATED_ATTR_NAMES.has(attrName))
        continue
      const componentEnum = componentMeta.propEnums?.[attrName]
      const allowed = componentEnum
        ? new Set(componentEnum)
        : ENUM_ATTR_ALLOWLIST[attrName]
      if (allowed && !allowed.has(attrValue)) {
        diagnostics.push({
          rule: 'invalid-enum-value',
          severity: 'error',
          message: `Invalid ${attrName}="${attrValue}" on <${tag}>. Allowed: ${Array.from(allowed).join(', ')}.`,
        })
      }
      if (
        options.enforceChromeOnlyRefraction === true
        && attrName === 'surface'
        && attrValue === 'refraction'
        && effectiveRole !== 'chrome'
      ) {
        diagnostics.push({
          rule: 'chrome-only-refraction',
          severity: 'warning',
          message: `Content component <${tag}> should stay solid/elevated/recessed under scope="chrome" isolation; reserve surface="refraction" for chrome overlays.`,
        })
      }
    }
  }

  return {
    valid: diagnostics.every(d => d.severity !== 'error'),
    diagnostics,
  }
}
