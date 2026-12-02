import type { PluginPreferenceField, PluginPreferencesSchema } from '../../plugin/preferences'
import { describe, expect, it } from 'vitest'
import {
  applyPreferenceDefaults,
  getApplicablePreferences,
  getMissingRequiredPreferences,
  hasSecretPreferences,
  partitionPreferenceValues,
  PLUGIN_PREFERENCE_FIELD_TYPES,
  PLUGIN_PREFERENCE_MAX_PRIMARY_FIELDS,
  PLUGIN_PREFERENCE_SECRET_MAX_BYTES,
  sanitizePreferenceValue,
  validatePluginPreferencesSchema,
} from '../../plugin/preferences'

function sampleSchema(): PluginPreferencesSchema {
  return [
    {
      key: 'apiKey',
      type: 'secret',
      title: 'API Key',
      description: 'Stored securely in OS Keychain',
      required: true,
    },
    {
      key: 'provider',
      type: 'select',
      title: { default: 'Provider', locales: { 'zh-CN': '服务商' } },
      default: 'openai',
      options: [
        { label: 'OpenAI', value: 'openai' },
        { label: 'DeepL', value: 'deepl' },
      ],
    },
    {
      key: 'timeoutMs',
      type: 'number',
      title: 'Timeout (ms)',
      default: 5000,
      min: 500,
      max: 30000,
      step: 500,
    },
    {
      key: 'autoCopy',
      type: 'boolean',
      title: 'Auto copy result',
      label: 'Copy immediately on Enter',
      default: true,
    },
    {
      key: 'baseUrl',
      type: 'text',
      title: 'Custom Endpoint',
      default: 'https://api.example.com',
      advanced: true,
      maxLength: 200,
    },
    {
      key: 'systemPrompt',
      type: 'textarea',
      title: 'System Prompt',
      advanced: true,
      maxLength: 2000,
    },
    {
      key: 'dictionaryFile',
      type: 'file',
      title: 'Glossary File',
      extensions: ['json', 'csv'],
      advanced: true,
    },
    {
      key: 'exportDir',
      type: 'directory',
      title: 'Export Folder',
      scope: 'feature',
      featureId: 'export-notes',
      required: true,
    },
  ]
}

describe('plugin/preferences contract', () => {
  it('exposes the exact curated 8-type preference catalog', () => {
    expect(PLUGIN_PREFERENCE_FIELD_TYPES).toEqual([
      'text',
      'secret',
      'boolean',
      'select',
      'number',
      'file',
      'directory',
      'textarea',
    ])
  })

  describe('validatePluginPreferencesSchema', () => {
    it('accepts a valid schema covering all 8 field types without warnings when <=5 primary fields', () => {
      const schema = sampleSchema()
      const result = validatePluginPreferencesSchema(schema)

      expect(result.valid).toBe(true)
      expect(result.errors).toEqual([])
      expect(result.warnings).toEqual([])
      expect(result.primaryCount).toBe(5)
      expect(result.advancedCount).toBe(3)
    })

    it('accepts an empty schema array', () => {
      const result = validatePluginPreferencesSchema([])
      expect(result.valid).toBe(true)
      expect(result.errors).toEqual([])
      expect(result.warnings).toEqual([])
      expect(result.primaryCount).toBe(0)
      expect(result.advancedCount).toBe(0)
    })

    it('rejects non-array schema and non-object entries', () => {
      expect(validatePluginPreferencesSchema(null).valid).toBe(false)
      expect(validatePluginPreferencesSchema({}).errors[0]?.code).toBe('SCHEMA_NOT_ARRAY')

      const badEntry = validatePluginPreferencesSchema(['not-an-object', null])
      expect(badEntry.valid).toBe(false)
      expect(badEntry.errors.map(e => e.code)).toEqual(['FIELD_NOT_OBJECT', 'FIELD_NOT_OBJECT'])
    })

    it('validates key syntax, reserved names, and uniqueness', () => {
      const result = validatePluginPreferencesSchema([
        { key: '1invalid', type: 'text', title: 'Bad Start' },
        { key: 'has space', type: 'text', title: 'Space' },
        { key: 'a'.repeat(49), type: 'text', title: 'Too Long' },
        { key: 'constructor', type: 'text', title: 'Reserved' },
        { key: 'prototype', type: 'text', title: 'Reserved' },
        { key: 'valid.key_1-ok', type: 'text', title: 'Good' },
        { key: 'valid.key_1-ok', type: 'text', title: 'Duplicate' },
      ])

      expect(result.valid).toBe(false)
      const codes = result.errors.map(e => e.code)
      expect(codes.filter(c => c === 'INVALID_KEY')).toHaveLength(5)
      expect(codes.filter(c => c === 'DUPLICATE_KEY')).toHaveLength(1)
    })

    it('rejects unsupported control types outside the curated 8-type set', () => {
      const result = validatePluginPreferencesSchema([
        { key: 'rawJson', type: 'object', title: 'Raw JSON' },
        { key: 'tags', type: 'array', title: 'Array' },
      ])
      expect(result.valid).toBe(false)
      expect(result.errors.map(e => e.code)).toEqual(['INVALID_TYPE', 'INVALID_TYPE'])
    })

    it('hard-rejects non-empty hardcoded defaults on type: secret while allowing empty/omitted', () => {
      const badSecret = validatePluginPreferencesSchema([
        { key: 'tokenA', type: 'secret', title: 'Token A', default: 'sk-live-12345' },
        { key: 'tokenB', type: 'secret', title: 'Token B', default: ' ' },
        { key: 'tokenC', type: 'secret', title: 'Token C', default: 12345 as any },
        { key: 'tokenD', type: 'secret', title: 'Token D', default: true as any },
      ])
      expect(badSecret.valid).toBe(false)
      expect(badSecret.errors.map(e => e.code)).toEqual([
        'SECRET_DEFAULT_FORBIDDEN',
        'SECRET_DEFAULT_FORBIDDEN',
        'SECRET_DEFAULT_FORBIDDEN',
        'SECRET_DEFAULT_FORBIDDEN',
      ])

      const goodSecret = validatePluginPreferencesSchema([
        { key: 'tokenA', type: 'secret', title: 'Token A' },
        { key: 'tokenB', type: 'secret', title: 'Token B', default: '' },
      ])
      expect(goodSecret.valid).toBe(true)
      expect(goodSecret.errors).toEqual([])
    })

    it('validates select options, duplicates, and default membership', () => {
      const res = validatePluginPreferencesSchema([
        { key: 'emptySelect', type: 'select', title: 'Empty', options: [] },
        {
          key: 'dupSelect',
          type: 'select',
          title: 'Dup',
          default: 'missing',
          options: [
            { label: 'One', value: 'a' },
            { label: 'Two', value: 'a' },
          ],
        },
      ])
      expect(res.valid).toBe(false)
      expect(res.errors.map(e => e.code)).toContain('SELECT_OPTIONS_REQUIRED')
      expect(res.errors.map(e => e.code)).toContain('SELECT_OPTION_DUPLICATE')
      expect(res.errors.map(e => e.code)).toContain('INVALID_DEFAULT_VALUE')
    })

    it('validates number min/max/step and default range', () => {
      const res = validatePluginPreferencesSchema([
        { key: 'inverted', type: 'number', title: 'Inverted', min: 100, max: 10 },
        { key: 'badStep', type: 'number', title: 'Bad Step', step: 0 },
        { key: 'outOfRange', type: 'number', title: 'OOR', min: 1, max: 5, default: 9 },
        { key: 'nanVal', type: 'number', title: 'NaN', min: Number.NaN, default: Number.POSITIVE_INFINITY },
      ])
      expect(res.valid).toBe(false)
      const codes = res.errors.map(e => e.code)
      expect(codes).toContain('INVALID_NUMBER_RANGE')
      expect(codes).toContain('INVALID_NUMBER_CONSTRAINT')
      expect(codes).toContain('DEFAULT_OUT_OF_RANGE')
      expect(codes).toContain('INVALID_DEFAULT_VALUE')
    })

    it('validates feature scope requirements', () => {
      const res = validatePluginPreferencesSchema([
        { key: 'badScope', type: 'text', title: 'Bad', scope: 'workspace' as any },
        { key: 'missingFeature', type: 'text', title: 'Missing', scope: 'feature' },
      ])
      expect(res.valid).toBe(false)
      expect(res.errors.map(e => e.code)).toEqual(['INVALID_SCOPE', 'MISSING_FEATURE_ID'])
    })

    it('emits restraint warning when >5 primary fields are declared, without failing validity', () => {
      const sixPrimary: PluginPreferencesSchema = Array.from({ length: PLUGIN_PREFERENCE_MAX_PRIMARY_FIELDS + 1 }, (_, i) => ({
        key: `field${i}`,
        type: 'text',
        title: `Field ${i}`,
      }))
      const res = validatePluginPreferencesSchema(sixPrimary)
      expect(res.valid).toBe(true)
      expect(res.primaryCount).toBe(6)
      expect(res.warnings.map(w => w.code)).toContain('TOO_MANY_PRIMARY_FIELDS')
    })

    it('warns if a required preference is hidden under advanced: true', () => {
      const res = validatePluginPreferencesSchema([
        { key: 'hiddenKey', type: 'secret', title: 'Hidden Secret', required: true, advanced: true },
      ])
      expect(res.valid).toBe(true)
      expect(res.warnings.map(w => w.code)).toContain('REQUIRED_FIELD_IN_ADVANCED')
    })
  })

  describe('sanitizePreferenceValue', () => {
    it('sanitizes all 8 field types with strict bounds and type checking', () => {
      const numField: PluginPreferenceField = { key: 'n', type: 'number', title: 'N', min: 10, max: 100 }
      expect(sanitizePreferenceValue(numField, 50)).toBe(50)
      expect(sanitizePreferenceValue(numField, '75')).toBe(75)
      expect(sanitizePreferenceValue(numField, 250)).toBe(100)
      expect(sanitizePreferenceValue(numField, -5)).toBe(10)
      expect(sanitizePreferenceValue(numField, 'abc')).toBeUndefined()
      expect(sanitizePreferenceValue(numField, Number.NaN)).toBeUndefined()
      expect(sanitizePreferenceValue(numField, true)).toBeUndefined()

      const boolField: PluginPreferenceField = { key: 'b', type: 'boolean', title: 'B' }
      expect(sanitizePreferenceValue(boolField, true)).toBe(true)
      expect(sanitizePreferenceValue(boolField, false)).toBe(false)
      expect(sanitizePreferenceValue(boolField, 'true')).toBeUndefined()

      const selectField: PluginPreferenceField = {
        key: 's',
        type: 'select',
        title: 'S',
        options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }],
      }
      expect(sanitizePreferenceValue(selectField, 'a')).toBe('a')
      expect(sanitizePreferenceValue(selectField, 'c')).toBeUndefined()

      const textField: PluginPreferenceField = { key: 't', type: 'text', title: 'T', maxLength: 5 }
      expect(sanitizePreferenceValue(textField, 'he\u0000llo world')).toBe('hello')
      expect(sanitizePreferenceValue(textField, 123)).toBeUndefined()

      const fileField: PluginPreferenceField = { key: 'f', type: 'file', title: 'F' }
      expect(sanitizePreferenceValue(fileField, '  /tmp/glossary.json  ')).toBe('/tmp/glossary.json')
      expect(sanitizePreferenceValue(fileField, '/tmp/bad\npath')).toBeUndefined()

      const secretField: PluginPreferenceField = { key: 'k', type: 'secret', title: 'K' }
      expect(sanitizePreferenceValue(secretField, 'sk-123')).toBe('sk-123')
      expect(sanitizePreferenceValue(secretField, '   ')).toBeUndefined()
      expect(sanitizePreferenceValue(secretField, 'a'.repeat(PLUGIN_PREFERENCE_SECRET_MAX_BYTES + 1))).toBeUndefined()
    })
  })

  describe('partitionPreferenceValues', () => {
    it('strictly separates secret values from syncable settings and handles clear/untouched/unknown keys', () => {
      const schema = sampleSchema()
      const partitioned = partitionPreferenceValues(schema, {
        apiKey: 'sk-super-secret',
        provider: 'deepl',
        timeoutMs: '12000',
        autoCopy: false,
        undeclaredKey: 'ignored',
        constructor: 'polluted',
        exportDir: '/Users/demo/notes',
      })

      expect(partitioned.settings).toEqual({
        provider: 'deepl',
        timeoutMs: 12000,
        autoCopy: false,
        exportDir: '/Users/demo/notes',
      })
      expect(Object.hasOwn(partitioned.settings, 'apiKey')).toBe(false)
      expect(partitioned.secrets).toEqual({ apiKey: 'sk-super-secret' })
      expect(partitioned.unknownKeys).toEqual(['undeclaredKey', 'constructor'])
      expect(partitioned.invalidKeys).toEqual([])
    })

    it('maps null or empty string on secret fields to explicit null deletion while skipping undefined', () => {
      const schema: PluginPreferencesSchema = [
        { key: 'secretClearNull', type: 'secret', title: 'A' },
        { key: 'secretClearEmpty', type: 'secret', title: 'B' },
        { key: 'secretUntouched', type: 'secret', title: 'C' },
        { key: 'secretWhitespace', type: 'secret', title: 'D' },
      ]

      const res = partitionPreferenceValues(schema, {
        secretClearNull: null,
        secretClearEmpty: '',
        secretUntouched: undefined,
        secretWhitespace: '   ',
      })

      expect(res.settings).toEqual({})
      expect(res.secrets).toEqual({
        secretClearNull: null,
        secretClearEmpty: null,
      })
      expect(Object.hasOwn(res.secrets, 'secretUntouched')).toBe(false)
      expect(res.invalidKeys).toEqual(['secretWhitespace'])
    })
  })

  describe('applyPreferenceDefaults', () => {
    it('applies schema defaults, overlays valid settings, and never leaks secrets', () => {
      const schema = sampleSchema()
      const resolved = applyPreferenceDefaults(schema, {
        apiKey: 'sk-should-never-appear',
        provider: 'invalid-provider',
        timeoutMs: 8000,
        extraKey: 'drop-me',
      })

      expect(resolved).toEqual({
        provider: 'openai', // fell back to default because stored value was invalid
        timeoutMs: 8000, // overridden by user setting
        autoCopy: true, // from default
        baseUrl: 'https://api.example.com', // from default
      })
      expect(Object.hasOwn(resolved, 'apiKey')).toBe(false)
      expect(Object.hasOwn(resolved, 'extraKey')).toBe(false)
    })
  })

  describe('getMissingRequiredPreferences & scoping helpers', () => {
    it('evaluates Lazy Onboarding Gate across plugin and feature scopes using secretPresence only', () => {
      const schema = sampleSchema()

      // Even if someone stuffed apiKey into plaintext settings, secret presence MUST come from secretPresence
      const missingPluginWide = getMissingRequiredPreferences(
        schema,
        { apiKey: 'plaintext-ignored' },
        {},
      )
      expect(missingPluginWide.map(f => f.key)).toEqual(['apiKey'])

      // Invoking feature 'export-notes' requires both plugin-scoped apiKey and feature-scoped exportDir
      const missingForExport = getMissingRequiredPreferences(
        schema,
        { exportDir: '   ' },
        { apiKey: false },
        'export-notes',
      )
      expect(missingForExport.map(f => f.key)).toEqual(['apiKey', 'exportDir'])

      // Once secret is in Keychain (Set form) and exportDir configured -> 0 missing
      const satisfied = getMissingRequiredPreferences(
        schema,
        { exportDir: '/tmp/out' },
        new Set(['apiKey']),
        'export-notes',
      )
      expect(satisfied).toEqual([])

      // Invoking another feature 'quick-translate' inherits plugin-scoped apiKey but not 'export-notes' exportDir
      const missingForOther = getMissingRequiredPreferences(
        schema,
        {},
        { apiKey: true },
        'quick-translate',
      )
      expect(missingForOther).toEqual([])
    })

    it('filters applicable preferences and detects secret presence', () => {
      const schema = sampleSchema()
      expect(hasSecretPreferences(schema)).toBe(true)
      expect(hasSecretPreferences([{ key: 'a', type: 'text', title: 'A' }])).toBe(false)

      const pluginOnly = getApplicablePreferences(schema)
      expect(pluginOnly.some(f => f.key === 'exportDir')).toBe(false)
      expect(pluginOnly).toHaveLength(7)

      const withExport = getApplicablePreferences(schema, 'export-notes')
      expect(withExport.some(f => f.key === 'exportDir')).toBe(true)
      expect(withExport).toHaveLength(8)
    })
  })
})
