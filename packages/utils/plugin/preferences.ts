import type { LocalizedTextValue } from '../i18n/localized'

/**
 * Curated 8-type preference control catalog for `manifest.json#preferences`.
 *
 * Intentionally flat and bounded (never arbitrary nested JSON Schema) so host
 * Settings UI and the Lazy Onboarding Gate can render native controls cleanly.
 */
export const PLUGIN_PREFERENCE_FIELD_TYPES = [
  'text',
  'secret',
  'boolean',
  'select',
  'number',
  'file',
  'directory',
  'textarea',
] as const

export type PluginPreferenceFieldType = (typeof PLUGIN_PREFERENCE_FIELD_TYPES)[number]

export type PluginPreferenceScope = 'plugin' | 'feature'

export type PluginPreferencePrimitiveValue = string | number | boolean

export type PluginPreferenceValues = Record<string, PluginPreferencePrimitiveValue>

export const PLUGIN_PREFERENCE_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/

/** Restraint visibility budget: >5 primary (non-advanced) fields emit a warning. */
export const PLUGIN_PREFERENCE_MAX_PRIMARY_FIELDS = 5

/** Maximum UTF-8 byte length for a single secret preference value (matches Plugin Secret SDK). */
export const PLUGIN_PREFERENCE_SECRET_MAX_BYTES = 64 * 1024

const ALLOWED_FIELD_TYPES = new Set<string>(PLUGIN_PREFERENCE_FIELD_TYPES)
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'prototype', 'constructor'])
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

export interface PluginPreferenceOption {
  /** Human-readable option label */
  label: LocalizedTextValue
  /** Persisted option value */
  value: string
  /** Optional helper description for dropdown entries */
  description?: LocalizedTextValue
}

export interface PluginPreferenceField {
  /** Stable preference key matching `/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/` */
  key: string
  /** Curated input control type */
  type: PluginPreferenceFieldType
  /** Human-readable field title shown in Settings UI and onboarding cards */
  title: LocalizedTextValue
  /** Optional helper description */
  description?: LocalizedTextValue
  /** Optional input placeholder */
  placeholder?: LocalizedTextValue
  /** Optional inline checkbox label (for `type: 'boolean'`) */
  label?: LocalizedTextValue
  /** Triggers the Lazy Onboarding Gate when missing on feature invocation */
  required?: boolean
  /** Folds this field into the collapsed "Advanced" section */
  advanced?: boolean
  /** Preference scope: `'plugin'` (default) or `'feature'` */
  scope?: PluginPreferenceScope
  /** Feature id when `scope === 'feature'` */
  featureId?: string
  /**
   * Default value for non-secret fields.
   * Non-empty defaults are strictly forbidden on `type: 'secret'`.
   */
  default?: PluginPreferencePrimitiveValue
  /** Selectable choices (required and non-empty when `type === 'select'`) */
  options?: PluginPreferenceOption[]
  /** Minimum numeric value (for `type: 'number'`) */
  min?: number
  /** Maximum numeric value (for `type: 'number'`) */
  max?: number
  /** Numeric step increment > 0 (for `type: 'number'`) */
  step?: number
  /** Maximum character length (for `type: 'text'` | `'textarea'`) */
  maxLength?: number
  /** Optional allowed file extensions without path separators (for `type: 'file'`) */
  extensions?: string[]
  /** Optional deprecation note rendered in Settings UI */
  deprecationMessage?: LocalizedTextValue
}

export type PluginPreferencesSchema = PluginPreferenceField[]

export type PluginPreferenceValidationCode
  = | 'SCHEMA_NOT_ARRAY'
    | 'FIELD_NOT_OBJECT'
    | 'INVALID_KEY'
    | 'DUPLICATE_KEY'
    | 'INVALID_TYPE'
    | 'MISSING_TITLE'
    | 'INVALID_LOCALIZED_TEXT'
    | 'INVALID_BOOLEAN_FLAG'
    | 'INVALID_SCOPE'
    | 'MISSING_FEATURE_ID'
    | 'INVALID_FEATURE_ID'
    | 'SECRET_DEFAULT_FORBIDDEN'
    | 'SELECT_OPTIONS_REQUIRED'
    | 'SELECT_OPTION_INVALID'
    | 'SELECT_OPTION_DUPLICATE'
    | 'INVALID_NUMBER_CONSTRAINT'
    | 'INVALID_NUMBER_RANGE'
    | 'INVALID_MAX_LENGTH'
    | 'INVALID_EXTENSIONS'
    | 'INVALID_DEFAULT_VALUE'
    | 'DEFAULT_OUT_OF_RANGE'
    | 'TOO_MANY_PRIMARY_FIELDS'
    | 'REQUIRED_FIELD_IN_ADVANCED'

export interface PluginPreferenceValidationIssue {
  code: PluginPreferenceValidationCode
  message: string
  fieldKey?: string
  index?: number
}

export interface PluginPreferencesValidationResult {
  valid: boolean
  errors: PluginPreferenceValidationIssue[]
  warnings: PluginPreferenceValidationIssue[]
  primaryCount: number
  advancedCount: number
}

export interface PartitionedPreferenceValues {
  /** Syncable non-secret preference values routed to plugin settings storage */
  settings: PluginPreferenceValues
  /** Local-only secret mutations routed strictly to safeStorage / Keychain (`null` clears secret) */
  secrets: Record<string, string | null>
  /** Input keys not declared in schema (ignored) */
  unknownKeys: string[]
  /** Declared keys whose raw values failed sanitization (ignored) */
  invalidKeys: string[]
}

export type SecretPresenceMap = Readonly<Record<string, boolean>> | ReadonlySet<string>

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function isValidLocalizedText(value: unknown, requireNonEmpty: boolean): boolean {
  if (typeof value === 'string') {
    return requireNonEmpty ? value.trim().length > 0 : true
  }
  if (!isPlainRecord(value))
    return false
  if (typeof value.default !== 'string')
    return false
  if (requireNonEmpty && value.default.trim().length === 0)
    return false
  if (value.locales !== undefined) {
    if (!isPlainRecord(value.locales))
      return false
    for (const localeVal of Object.values(value.locales)) {
      if (localeVal !== undefined && typeof localeVal !== 'string')
        return false
    }
  }
  return true
}

function isSafeKey(key: unknown): key is string {
  return typeof key === 'string' && !FORBIDDEN_KEYS.has(key) && PLUGIN_PREFERENCE_KEY_REGEX.test(key)
}

function isFeatureScoped(field: PluginPreferenceField): boolean {
  return field.scope === 'feature' || (typeof field.featureId === 'string' && field.featureId.trim().length > 0)
}

function hasSecretPresent(secretPresence: SecretPresenceMap | null | undefined, key: string): boolean {
  if (!secretPresence)
    return false
  if (secretPresence instanceof Set)
    return secretPresence.has(key)
  return Object.hasOwn(secretPresence, key) && Boolean((secretPresence as Record<string, boolean>)[key])
}

/**
 * Returns the subset of preference fields applicable to the plugin (and optional feature).
 * Plugin-scoped preferences are inherited by every feature.
 */
export function getApplicablePreferences(
  schema: readonly PluginPreferenceField[] | null | undefined,
  featureId?: string,
): PluginPreferenceField[] {
  if (!Array.isArray(schema) || schema.length === 0)
    return []
  const normalizedFeatureId = typeof featureId === 'string' ? featureId.trim() : ''
  return schema.filter((field) => {
    if (!isFeatureScoped(field))
      return true
    if (!normalizedFeatureId)
      return false
    return field.featureId?.trim() === normalizedFeatureId
  })
}

/**
 * Returns true if the schema declares at least one `type: 'secret'` field.
 */
export function hasSecretPreferences(schema: readonly PluginPreferenceField[] | null | undefined): boolean {
  return Array.isArray(schema) && schema.some(field => field?.type === 'secret')
}

/**
 * Validates a declarative `manifest.json#preferences` array.
 *
 * Enforces:
 * - Curated 8-type control allowlist
 * - Safe, unique field keys (`/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/`)
 * - Hard rejection of non-empty hardcoded `default` values on `type: 'secret'`
 * - Valid `select` options, numeric `min`/`max`/`step`, and feature scoping
 * - Restraint warning when >5 primary (non-`advanced`) fields are declared
 */
export function validatePluginPreferencesSchema(prefs: unknown): PluginPreferencesValidationResult {
  const errors: PluginPreferenceValidationIssue[] = []
  const warnings: PluginPreferenceValidationIssue[] = []

  if (!Array.isArray(prefs)) {
    errors.push({
      code: 'SCHEMA_NOT_ARRAY',
      message: 'Preferences schema must be an array of preference field descriptors.',
    })
    return { valid: false, errors, warnings, primaryCount: 0, advancedCount: 0 }
  }

  const seenKeys = new Set<string>()
  let primaryCount = 0
  let advancedCount = 0

  for (let index = 0; index < prefs.length; index += 1) {
    const rawField = prefs[index]
    if (!isPlainRecord(rawField)) {
      errors.push({
        code: 'FIELD_NOT_OBJECT',
        message: `Preference at index ${index} must be a plain object.`,
        index,
      })
      continue
    }

    const rawKey = rawField.key
    const fieldKey = typeof rawKey === 'string' ? rawKey : undefined

    if (!isSafeKey(rawKey)) {
      errors.push({
        code: 'INVALID_KEY',
        message: `Preference key at index ${index} must match ${PLUGIN_PREFERENCE_KEY_REGEX.source} and not be a reserved property name.`,
        fieldKey,
        index,
      })
    }
    else if (seenKeys.has(rawKey)) {
      errors.push({
        code: 'DUPLICATE_KEY',
        message: `Duplicate preference key "${rawKey}".`,
        fieldKey: rawKey,
        index,
      })
    }
    else {
      seenKeys.add(rawKey)
    }

    const rawType = rawField.type
    const typeValid = typeof rawType === 'string' && ALLOWED_FIELD_TYPES.has(rawType)
    if (!typeValid) {
      errors.push({
        code: 'INVALID_TYPE',
        message: `Preference "${fieldKey ?? `#${index}`}" has unsupported type "${String(rawType)}". Allowed: ${PLUGIN_PREFERENCE_FIELD_TYPES.join(', ')}.`,
        fieldKey,
        index,
      })
    }

    if (!isValidLocalizedText(rawField.title, true)) {
      errors.push({
        code: 'MISSING_TITLE',
        message: `Preference "${fieldKey ?? `#${index}`}" must define a non-empty title.`,
        fieldKey,
        index,
      })
    }

    for (const textProp of ['description', 'placeholder', 'label', 'deprecationMessage'] as const) {
      if (rawField[textProp] !== undefined && !isValidLocalizedText(rawField[textProp], false)) {
        errors.push({
          code: 'INVALID_LOCALIZED_TEXT',
          message: `Preference "${fieldKey ?? `#${index}`}" has invalid localized text for "${textProp}".`,
          fieldKey,
          index,
        })
      }
    }

    for (const boolProp of ['required', 'advanced'] as const) {
      if (rawField[boolProp] !== undefined && typeof rawField[boolProp] !== 'boolean') {
        errors.push({
          code: 'INVALID_BOOLEAN_FLAG',
          message: `Preference "${fieldKey ?? `#${index}`}" flag "${boolProp}" must be a boolean.`,
          fieldKey,
          index,
        })
      }
    }

    if (rawField.advanced === true) {
      advancedCount += 1
      if (rawField.required === true) {
        warnings.push({
          code: 'REQUIRED_FIELD_IN_ADVANCED',
          message: `Required preference "${fieldKey ?? `#${index}`}" is marked advanced; consider keeping required preferences visible in the primary section.`,
          fieldKey,
          index,
        })
      }
    }
    else {
      primaryCount += 1
    }

    if (rawField.scope !== undefined && rawField.scope !== 'plugin' && rawField.scope !== 'feature') {
      errors.push({
        code: 'INVALID_SCOPE',
        message: `Preference "${fieldKey ?? `#${index}`}" scope must be "plugin" or "feature".`,
        fieldKey,
        index,
      })
    }

    if (rawField.featureId !== undefined) {
      if (typeof rawField.featureId !== 'string' || rawField.featureId.trim().length === 0 || rawField.featureId.length > 128) {
        errors.push({
          code: 'INVALID_FEATURE_ID',
          message: `Preference "${fieldKey ?? `#${index}`}" featureId must be a non-empty string (<= 128 chars).`,
          fieldKey,
          index,
        })
      }
    }
    else if (rawField.scope === 'feature') {
      errors.push({
        code: 'MISSING_FEATURE_ID',
        message: `Feature-scoped preference "${fieldKey ?? `#${index}`}" must specify a non-empty featureId.`,
        fieldKey,
        index,
      })
    }

    if (!typeValid)
      continue

    const fieldType = rawType as PluginPreferenceFieldType
    const rawDefault = rawField.default

    if (fieldType === 'secret') {
      if (rawDefault !== undefined && rawDefault !== null && rawDefault !== '') {
        errors.push({
          code: 'SECRET_DEFAULT_FORBIDDEN',
          message: `Secret preference "${fieldKey ?? `#${index}`}" must not declare a hardcoded non-empty default value.`,
          fieldKey,
          index,
        })
      }
      continue
    }

    if (fieldType === 'select') {
      const optionValues = new Set<string>()
      if (!Array.isArray(rawField.options) || rawField.options.length === 0) {
        errors.push({
          code: 'SELECT_OPTIONS_REQUIRED',
          message: `Select preference "${fieldKey ?? `#${index}`}" must provide a non-empty options array.`,
          fieldKey,
          index,
        })
      }
      else {
        for (let optIndex = 0; optIndex < rawField.options.length; optIndex += 1) {
          const opt = rawField.options[optIndex]
          if (
            !isPlainRecord(opt)
            || typeof opt.value !== 'string'
            || opt.value.length === 0
            || !isValidLocalizedText(opt.label, true)
            || (opt.description !== undefined && !isValidLocalizedText(opt.description, false))
          ) {
            errors.push({
              code: 'SELECT_OPTION_INVALID',
              message: `Select preference "${fieldKey ?? `#${index}`}" has an invalid option at index ${optIndex}.`,
              fieldKey,
              index,
            })
            continue
          }
          if (optionValues.has(opt.value)) {
            errors.push({
              code: 'SELECT_OPTION_DUPLICATE',
              message: `Select preference "${fieldKey ?? `#${index}`}" contains duplicate option value "${opt.value}".`,
              fieldKey,
              index,
            })
          }
          else {
            optionValues.add(opt.value)
          }
        }
      }

      if (rawDefault !== undefined) {
        if (typeof rawDefault !== 'string' || (optionValues.size > 0 && !optionValues.has(rawDefault))) {
          errors.push({
            code: 'INVALID_DEFAULT_VALUE',
            message: `Select preference "${fieldKey ?? `#${index}`}" default must match one of its option values.`,
            fieldKey,
            index,
          })
        }
      }
      continue
    }

    if (fieldType === 'number') {
      const minValid = rawField.min === undefined || (typeof rawField.min === 'number' && Number.isFinite(rawField.min))
      const maxValid = rawField.max === undefined || (typeof rawField.max === 'number' && Number.isFinite(rawField.max))
      const stepValid = rawField.step === undefined || (typeof rawField.step === 'number' && Number.isFinite(rawField.step) && rawField.step > 0)

      if (!minValid) {
        errors.push({
          code: 'INVALID_NUMBER_CONSTRAINT',
          message: `Number preference "${fieldKey ?? `#${index}`}" min must be a finite number.`,
          fieldKey,
          index,
        })
      }
      if (!maxValid) {
        errors.push({
          code: 'INVALID_NUMBER_CONSTRAINT',
          message: `Number preference "${fieldKey ?? `#${index}`}" max must be a finite number.`,
          fieldKey,
          index,
        })
      }
      if (!stepValid) {
        errors.push({
          code: 'INVALID_NUMBER_CONSTRAINT',
          message: `Number preference "${fieldKey ?? `#${index}`}" step must be a positive finite number.`,
          fieldKey,
          index,
        })
      }

      const minNum = typeof rawField.min === 'number' && Number.isFinite(rawField.min) ? rawField.min : undefined
      const maxNum = typeof rawField.max === 'number' && Number.isFinite(rawField.max) ? rawField.max : undefined
      if (minNum !== undefined && maxNum !== undefined && minNum > maxNum) {
        errors.push({
          code: 'INVALID_NUMBER_RANGE',
          message: `Number preference "${fieldKey ?? `#${index}`}" min (${minNum}) cannot be greater than max (${maxNum}).`,
          fieldKey,
          index,
        })
      }

      if (rawDefault !== undefined) {
        if (typeof rawDefault !== 'number' || !Number.isFinite(rawDefault)) {
          errors.push({
            code: 'INVALID_DEFAULT_VALUE',
            message: `Number preference "${fieldKey ?? `#${index}`}" default must be a finite number.`,
            fieldKey,
            index,
          })
        }
        else if ((minNum !== undefined && rawDefault < minNum) || (maxNum !== undefined && rawDefault > maxNum)) {
          errors.push({
            code: 'DEFAULT_OUT_OF_RANGE',
            message: `Number preference "${fieldKey ?? `#${index}`}" default (${rawDefault}) is outside [${minNum ?? '-Infinity'}, ${maxNum ?? 'Infinity'}].`,
            fieldKey,
            index,
          })
        }
      }
      continue
    }

    if (fieldType === 'boolean') {
      if (rawDefault !== undefined && typeof rawDefault !== 'boolean') {
        errors.push({
          code: 'INVALID_DEFAULT_VALUE',
          message: `Boolean preference "${fieldKey ?? `#${index}`}" default must be a boolean.`,
          fieldKey,
          index,
        })
      }
      continue
    }

    // text | textarea | file | directory
    if (rawField.maxLength !== undefined) {
      if (typeof rawField.maxLength !== 'number' || !Number.isInteger(rawField.maxLength) || rawField.maxLength <= 0) {
        errors.push({
          code: 'INVALID_MAX_LENGTH',
          message: `Preference "${fieldKey ?? `#${index}`}" maxLength must be a positive integer.`,
          fieldKey,
          index,
        })
      }
    }

    if (fieldType === 'file' && rawField.extensions !== undefined) {
      const validExts = Array.isArray(rawField.extensions)
        && rawField.extensions.every(
          ext =>
            typeof ext === 'string'
            && ext.trim().length > 0
            && !ext.includes('/')
            && !ext.includes('\\')
            && !ext.includes('..')
            && !hasControlChar(ext),
        )
      if (!validExts) {
        errors.push({
          code: 'INVALID_EXTENSIONS',
          message: `File preference "${fieldKey ?? `#${index}`}" extensions must be an array of safe extension strings.`,
          fieldKey,
          index,
        })
      }
    }

    if (rawDefault !== undefined) {
      if (typeof rawDefault !== 'string') {
        errors.push({
          code: 'INVALID_DEFAULT_VALUE',
          message: `Preference "${fieldKey ?? `#${index}`}" default must be a string.`,
          fieldKey,
          index,
        })
      }
      else if ((fieldType === 'file' || fieldType === 'directory') && hasControlChar(rawDefault)) {
        errors.push({
          code: 'INVALID_DEFAULT_VALUE',
          message: `Path preference "${fieldKey ?? `#${index}`}" default must not contain control characters.`,
          fieldKey,
          index,
        })
      }
      else if (
        typeof rawField.maxLength === 'number'
        && Number.isInteger(rawField.maxLength)
        && rawField.maxLength > 0
        && rawDefault.length > rawField.maxLength
      ) {
        errors.push({
          code: 'DEFAULT_OUT_OF_RANGE',
          message: `Preference "${fieldKey ?? `#${index}`}" default exceeds maxLength (${rawField.maxLength}).`,
          fieldKey,
          index,
        })
      }
    }
  }

  if (primaryCount > PLUGIN_PREFERENCE_MAX_PRIMARY_FIELDS) {
    warnings.push({
      code: 'TOO_MANY_PRIMARY_FIELDS',
      message: `Schema declares ${primaryCount} primary preferences (recommended <= ${PLUGIN_PREFERENCE_MAX_PRIMARY_FIELDS}). Mark secondary options with "advanced: true".`,
    })
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    primaryCount,
    advancedCount,
  }
}

/**
 * Sanitizes and coerces a single raw preference value against its field descriptor.
 * Returns `undefined` when the raw input is invalid or incompatible with the field type.
 */
export function sanitizePreferenceValue(
  field: PluginPreferenceField,
  raw: unknown,
): PluginPreferencePrimitiveValue | undefined {
  if (raw === undefined || raw === null)
    return undefined

  switch (field.type) {
    case 'boolean':
      return typeof raw === 'boolean' ? raw : undefined

    case 'number': {
      let num: number
      if (typeof raw === 'number') {
        num = raw
      }
      else if (typeof raw === 'string' && raw.trim().length > 0) {
        num = Number(raw.trim())
      }
      else {
        return undefined
      }
      if (!Number.isFinite(num))
        return undefined

      const hasMin = typeof field.min === 'number' && Number.isFinite(field.min)
      const hasMax = typeof field.max === 'number' && Number.isFinite(field.max)
      if (hasMin && hasMax && field.min! > field.max!)
        return undefined
      if (hasMin && num < field.min!)
        num = field.min!
      if (hasMax && num > field.max!)
        num = field.max!
      return num
    }

    case 'select': {
      if (typeof raw !== 'string' || !Array.isArray(field.options))
        return undefined
      return field.options.some(opt => opt.value === raw) ? raw : undefined
    }

    case 'secret': {
      if (typeof raw !== 'string')
        return undefined
      if (raw.includes('\u0000') || raw.trim().length === 0)
        return undefined
      if (utf8ByteLength(raw) > PLUGIN_PREFERENCE_SECRET_MAX_BYTES)
        return undefined
      return raw
    }

    case 'file':
    case 'directory': {
      if (typeof raw !== 'string')
        return undefined
      const trimmed = raw.trim()
      if (hasControlChar(trimmed))
        return undefined
      return trimmed
    }

    case 'text':
    case 'textarea': {
      if (typeof raw !== 'string')
        return undefined
      let cleaned = raw.split('\u0000').join('')
      if (typeof field.maxLength === 'number' && Number.isInteger(field.maxLength) && field.maxLength > 0) {
        cleaned = cleaned.slice(0, field.maxLength)
      }
      return cleaned
    }

    default:
      return undefined
  }
}

/**
 * Partitions raw preference values into:
 * - `settings`: syncable non-secret values (never contains `type: 'secret'` keys)
 * - `secrets`: local-only secret updates routed to safeStorage / Keychain (`null` signals deletion)
 */
export function partitionPreferenceValues(
  schema: readonly PluginPreferenceField[],
  values: Record<string, unknown> | null | undefined,
): PartitionedPreferenceValues {
  const settings: PluginPreferenceValues = {}
  const secrets: Record<string, string | null> = {}
  const unknownKeys: string[] = []
  const invalidKeys: string[] = []

  if (!Array.isArray(schema) || !isPlainRecord(values)) {
    return { settings, secrets, unknownKeys, invalidKeys }
  }

  const fieldByKey = new Map<string, PluginPreferenceField>()
  for (const field of schema) {
    if (field && isSafeKey(field.key) && !fieldByKey.has(field.key)) {
      fieldByKey.set(field.key, field)
    }
  }

  for (const key of Object.keys(values)) {
    if (FORBIDDEN_KEYS.has(key)) {
      unknownKeys.push(key)
      continue
    }
    const field = fieldByKey.get(key)
    if (!field) {
      unknownKeys.push(key)
      continue
    }

    const raw = values[key]
    if (raw === undefined)
      continue

    if (field.type === 'secret') {
      if (raw === null || raw === '') {
        secrets[key] = null
        continue
      }
      const sanitizedSecret = sanitizePreferenceValue(field, raw)
      if (typeof sanitizedSecret === 'string') {
        secrets[key] = sanitizedSecret
      }
      else {
        invalidKeys.push(key)
      }
      continue
    }

    const sanitized = sanitizePreferenceValue(field, raw)
    if (sanitized !== undefined) {
      settings[key] = sanitized
    }
    else {
      invalidKeys.push(key)
    }
  }

  return { settings, secrets, unknownKeys, invalidKeys }
}

/**
 * Merges declared schema defaults with stored non-secret settings.
 * Secret fields are strictly excluded and never materialized in plaintext settings.
 */
export function applyPreferenceDefaults(
  schema: readonly PluginPreferenceField[],
  settings?: Record<string, unknown> | null,
): PluginPreferenceValues {
  const resolved: PluginPreferenceValues = {}
  if (!Array.isArray(schema))
    return resolved

  const source = isPlainRecord(settings) ? settings : undefined

  for (const field of schema) {
    if (!field || !isSafeKey(field.key) || field.type === 'secret')
      continue

    if (source && Object.hasOwn(source, field.key) && source[field.key] !== undefined) {
      const sanitizedUserValue = sanitizePreferenceValue(field, source[field.key])
      if (sanitizedUserValue !== undefined) {
        resolved[field.key] = sanitizedUserValue
        continue
      }
    }

    if (field.default !== undefined) {
      const sanitizedDefault = sanitizePreferenceValue(field, field.default)
      if (sanitizedDefault !== undefined) {
        resolved[field.key] = sanitizedDefault
      }
    }
  }

  return resolved
}

/**
 * Computes required preferences missing for the plugin (and optional `featureId`),
 * powering the host's Lazy Onboarding Gate.
 *
 * Secret presence is evaluated strictly from `secretPresence` (never from `settings` or `default`).
 */
export function getMissingRequiredPreferences(
  schema: readonly PluginPreferenceField[],
  settings?: Record<string, unknown> | null,
  secretPresence?: SecretPresenceMap | null,
  featureId?: string,
): PluginPreferenceField[] {
  const applicable = getApplicablePreferences(schema, featureId)
  if (applicable.length === 0)
    return []

  const effectiveSettings = applyPreferenceDefaults(applicable, settings)
  const missing: PluginPreferenceField[] = []

  for (const field of applicable) {
    if (field.required !== true)
      continue

    if (field.type === 'secret') {
      if (!hasSecretPresent(secretPresence, field.key)) {
        missing.push(field)
      }
      continue
    }

    const value = Object.hasOwn(effectiveSettings, field.key) ? effectiveSettings[field.key] : undefined
    if (value === undefined) {
      missing.push(field)
      continue
    }

    if (typeof value === 'string' && value.trim().length === 0) {
      missing.push(field)
    }
  }

  return missing
}
