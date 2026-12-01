import type {
  PluginCompatibilityLevel,
  TuffFeatureCommandType,
  TuffPluginFeatureSkeleton,
} from '../types'
import { normalizeSingleLine, normalizeTags, sanitizeSlug } from '../fingerprint'

export interface RawUtoolsFeature {
  code?: unknown
  explain?: unknown
  cmds?: unknown
  platform?: unknown
}

export interface RawUtoolsLikeManifest {
  pluginName?: unknown
  name?: unknown
  description?: unknown
  version?: unknown
  author?: unknown
  main?: unknown
  preload?: unknown
  logo?: unknown
  pluginType?: unknown
  features?: unknown
}

const UTOOLS_API_REGEX = /\b(utools|rubick)\s*\.\s*([a-zA-Z0-9_]+)/g
const NODE_PRELOAD_API_REGEX = /\brequire\s*\(\s*['"](child_process|fs|electron|ffi-napi|robotjs|ref-napi)['"]\s*\)/g
const NATIVE_ADDON_REGEX = /\.node\b|\bffi-napi\b|\brobotjs\b|\bref-napi\b|\bnode-ffi\b/i

export function extractUtoolsLikeFeatures(rawFeatures: unknown): {
  features: TuffPluginFeatureSkeleton[]
  keywords: string[]
  warnings: string[]
} {
  if (!Array.isArray(rawFeatures)) {
    return { features: [], keywords: [], warnings: [] }
  }

  const features: TuffPluginFeatureSkeleton[] = []
  const allKeywords: string[] = []
  const warnings: string[] = []

  for (let index = 0; index < rawFeatures.length && features.length < 32; index += 1) {
    const entry = rawFeatures[index]
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as RawUtoolsFeature

    const code = normalizeSingleLine(raw.code, 64) || `feature-${index + 1}`
    const explain = normalizeSingleLine(raw.explain, 160) || code
    const rawCmds = Array.isArray(raw.cmds) ? raw.cmds : []

    const textCmds: string[] = []
    const commands: TuffPluginFeatureSkeleton['commands'] = []

    for (const cmd of rawCmds) {
      if (typeof cmd === 'string') {
        const kw = normalizeSingleLine(cmd, 64)
        if (kw) {
          textCmds.push(kw)
          allKeywords.push(kw)
        }
        continue
      }
      if (!cmd || typeof cmd !== 'object') continue
      const cmdObj = cmd as Record<string, unknown>
      const rawType = normalizeSingleLine(cmdObj.type, 24).toLowerCase()
      const label = normalizeSingleLine(cmdObj.label, 64)
      if (label) allKeywords.push(label)

      let mappedType: TuffFeatureCommandType | null = null
      let value: string | string[] = label || code

      if (rawType === 'regex') {
        mappedType = 'regex'
        value = normalizeSingleLine(cmdObj.match, 256) || label || '.*'
      }
      else if (rawType === 'over') {
        mappedType = 'over'
        value = label ? [label] : [code]
      }
      else if (rawType === 'files') {
        mappedType = 'files'
        value = normalizeSingleLine(cmdObj.match, 128) || '*'
      }
      else if (rawType === 'img' || rawType === 'image') {
        mappedType = 'image'
        value = 'image/*'
      }
      else if (rawType === 'window') {
        mappedType = 'window'
        const matchObj = cmdObj.match && typeof cmdObj.match === 'object'
          ? (cmdObj.match as Record<string, unknown>)
          : null
        const apps = Array.isArray(matchObj?.app)
          ? matchObj.app.map(item => normalizeSingleLine(item, 64)).filter(Boolean)
          : []
        value = apps.length > 0 ? apps : [label || code]
      }
      else if (rawType) {
        warnings.push(`Unsupported command type "${rawType}" in feature "${code}" requires manual mapping`)
      }

      if (mappedType) {
        commands.push({ type: mappedType, value })
      }
    }

    if (textCmds.length > 0) {
      commands.unshift({ type: 'over', value: normalizeTags(textCmds, 24) })
    }

    const featureKeywords = normalizeTags(
      textCmds.length > 0 ? textCmds : [code],
      16,
    )

    features.push({
      id: sanitizeSlug(code, `feature-${index + 1}`, 40),
      name: explain.slice(0, 64),
      desc: explain,
      keywords: featureKeywords,
      commands:
        commands.length > 0
          ? commands
          : [{ type: 'over', value: featureKeywords }],
    })
  }

  return {
    features,
    keywords: normalizeTags(allKeywords, 32),
    warnings,
  }
}

export function analyzeUtoolsLikeCode(sourceTexts: readonly string[]): {
  detectedApis: string[]
  hasUtoolsApi: boolean
  hasNodeNativeAddon: boolean
  hasNodePrivilegeApi: boolean
} {
  const apis = new Set<string>()
  let hasUtoolsApi = false
  let hasNodeNativeAddon = false
  let hasNodePrivilegeApi = false

  for (const text of sourceTexts) {
    if (!text) continue
    const bounded = text.slice(0, 256 * 1024)
    if (NATIVE_ADDON_REGEX.test(bounded)) {
      hasNodeNativeAddon = true
    }

    for (const match of bounded.matchAll(UTOOLS_API_REGEX)) {
      hasUtoolsApi = true
      apis.add(`${match[1]}.${match[2]}`)
      if (apis.size >= 24) break
    }

    for (const match of bounded.matchAll(NODE_PRELOAD_API_REGEX)) {
      hasNodePrivilegeApi = true
      apis.add(`node:${match[1]}`)
      if (apis.size >= 24) break
    }
  }

  return {
    detectedApis: Array.from(apis).sort(),
    hasUtoolsApi,
    hasNodeNativeAddon,
    hasNodePrivilegeApi,
  }
}

export function classifyUtoolsLikeCompatibility(input: {
  sourceName: 'utools' | 'rubick'
  hasPreload: boolean
  pluginType?: string
  hasMainEntry: boolean
  codeAnalysis: ReturnType<typeof analyzeUtoolsLikeCode>
}): {
  compatibility: PluginCompatibilityLevel
  reasons: string[]
  warnings: string[]
} {
  const reasons: string[] = []
  const warnings: string[] = []

  if (input.pluginType === 'system' || input.codeAnalysis.hasNodeNativeAddon) {
    reasons.push(
      input.pluginType === 'system'
        ? `${input.sourceName}-system-plugin`
        : 'native-node-addon',
    )
    warnings.push(
      input.pluginType === 'system'
        ? `System plugin type relies on ${input.sourceName} host hooks not portable to Tuff plugin sandbox`
        : 'Native binary addon (.node / ffi / robotjs) cannot run inside Tuff plugin sandbox',
    )
    return {
      compatibility: 'unsupported-native',
      reasons,
      warnings,
    }
  }

  if (
    input.hasPreload ||
    input.codeAnalysis.hasUtoolsApi ||
    input.codeAnalysis.hasNodePrivilegeApi ||
    input.pluginType === 'adapter'
  ) {
    if (input.hasPreload) {
      reasons.push(`${input.sourceName}-preload-api`)
      warnings.push('Electron preload script requires migration to Tuff SDK capabilities and declared permissions')
    }
    if (input.codeAnalysis.hasUtoolsApi) {
      reasons.push('utools-runtime-api')
      warnings.push('Uses utools.*/rubick.* runtime APIs that require a compatibility adapter or Tuff SDK rewrite')
    }
    if (input.codeAnalysis.hasNodePrivilegeApi) {
      reasons.push('node-host-api')
      warnings.push('Uses Node/Electron APIs outside Tuff isolated plugin prelude')
    }
    return {
      compatibility: 'needs-adapter',
      reasons: Array.from(new Set(reasons)),
      warnings,
    }
  }

  if (input.hasMainEntry) {
    reasons.push('static-web-ui')
    return {
      compatibility: 'portable-direct',
      reasons,
      warnings,
    }
  }

  reasons.push('manifest-metadata-only')
  return {
    compatibility: 'needs-adapter',
    reasons,
    warnings: ['No web UI entry declared; feature triggers mapped as manifest skeleton'],
  }
}
