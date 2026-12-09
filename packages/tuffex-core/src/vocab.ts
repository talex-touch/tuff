/**
 * Canonical TuffEx prop vocabularies & Kumo-style variant schema helper.
 *
 * Four orthogonal global enums govern new and migrated TuffEx components:
 * - `TxSize`: `'xs' | 'sm' | 'md' | 'lg'`
 * - `TxTone`: `'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info'`
 * - `TxVariant`: `'solid' | 'soft' | 'outline' | 'ghost'`
 * - `TxValidationState`: `'default' | 'error' | 'warning' | 'success'`
 */

export const TX_SIZES = ['xs', 'sm', 'md', 'lg'] as const
export type TxSize = (typeof TX_SIZES)[number]
export type TxLegacySize = 'mini' | 'xsmall' | 'small' | 'medium' | 'default' | 'large' | 'xlarge' | 'xl'
export type TxSizeInput = TxSize | TxLegacySize

export const TX_TONES = ['neutral', 'primary', 'success', 'warning', 'danger', 'info'] as const
export type TxTone = (typeof TX_TONES)[number]
export type TxLegacyTone = 'default' | 'secondary' | 'muted' | 'brand' | 'accent' | 'error' | 'destructive' | 'warn'
export type TxToneInput = TxTone | TxLegacyTone

export const TX_VARIANTS = ['solid', 'soft', 'outline', 'ghost'] as const
export type TxVariant = (typeof TX_VARIANTS)[number]
export type TxLegacyVariant
  = | 'filled'
    | 'primary'
    | 'default'
    | 'subtle'
    | 'tinted'
    | 'tonal'
    | 'light'
    | 'secondary'
    | 'outlined'
    | 'bordered'
    | 'plain'
    | 'text'
    | 'link'
    | 'bare'
    | 'minimal'
export type TxVariantInput = TxVariant | TxLegacyVariant

export const TX_VALIDATION_STATES = ['default', 'error', 'warning', 'success'] as const
export type TxValidationState = (typeof TX_VALIDATION_STATES)[number]
export type TxLegacyValidationState = 'valid' | 'invalid' | 'danger' | 'warn' | 'none'
export type TxValidationStateInput = TxValidationState | TxLegacyValidationState

const SIZE_SET: ReadonlySet<string> = new Set(TX_SIZES)
const TONE_SET: ReadonlySet<string> = new Set(TX_TONES)
const VARIANT_SET: ReadonlySet<string> = new Set(TX_VARIANTS)
const VALIDATION_STATE_SET: ReadonlySet<string> = new Set(TX_VALIDATION_STATES)

const LEGACY_SIZE_MAP: Readonly<Record<string, TxSize>> = {
  mini: 'xs',
  xsmall: 'xs',
  small: 'sm',
  medium: 'md',
  default: 'md',
  large: 'lg',
  xlarge: 'lg',
  xl: 'lg',
}

const LEGACY_TONE_MAP: Readonly<Record<string, TxTone>> = {
  default: 'neutral',
  secondary: 'neutral',
  muted: 'neutral',
  brand: 'primary',
  accent: 'primary',
  error: 'danger',
  destructive: 'danger',
  warn: 'warning',
}

const LEGACY_VARIANT_MAP: Readonly<Record<string, TxVariant>> = {
  filled: 'solid',
  primary: 'solid',
  default: 'solid',
  subtle: 'soft',
  tinted: 'soft',
  tonal: 'soft',
  light: 'soft',
  secondary: 'soft',
  outlined: 'outline',
  bordered: 'outline',
  plain: 'outline',
  text: 'ghost',
  link: 'ghost',
  bare: 'ghost',
  minimal: 'ghost',
}

const LEGACY_VALIDATION_STATE_MAP: Readonly<Record<string, TxValidationState>> = {
  valid: 'success',
  invalid: 'error',
  danger: 'error',
  warn: 'warning',
  none: 'default',
}

const warnedKeys = new Set<string>()

function isDevEnvironment(): boolean {
  const proc = Reflect.get(globalThis, 'process') as { env?: { NODE_ENV?: string } } | undefined
  if (typeof proc?.env?.NODE_ENV === 'string')
    return proc.env.NODE_ENV !== 'production'

  const devFlag = Reflect.get(globalThis, '__DEV__')
  if (typeof devFlag === 'boolean')
    return devFlag

  const metaEnv = Reflect.get(import.meta, 'env') as { DEV?: boolean, PROD?: boolean, MODE?: string } | undefined
  if (metaEnv?.PROD === true || metaEnv?.MODE === 'production')
    return false
  if (typeof metaEnv?.DEV === 'boolean')
    return metaEnv.DEV
  return false
}

function warnOnce(prop: string, value: string, canonical: string, componentName?: string, unknownValue = false): void {
  if (!isDevEnvironment())
    return
  const owner = componentName || 'TuffEx'
  const key = `${prop}:${owner}:${value}`
  if (warnedKeys.has(key))
    return
  warnedKeys.add(key)

  if (unknownValue) {
    console.warn(`[${owner}] Unknown ${prop}="${value}"; falling back to "${canonical}".`)
    return
  }
  console.warn(`[${owner}] Legacy ${prop}="${value}" is deprecated; use "${canonical}" instead.`)
}

/**
 * Clears the deduplicated dev warning cache. Intended for unit tests.
 */
export function resetTxVocabWarnings(): void {
  warnedKeys.clear()
}

export function isTxSize(value: unknown): value is TxSize {
  return typeof value === 'string' && SIZE_SET.has(value)
}

export function isTxTone(value: unknown): value is TxTone {
  return typeof value === 'string' && TONE_SET.has(value)
}

export function isTxVariant(value: unknown): value is TxVariant {
  return typeof value === 'string' && VARIANT_SET.has(value)
}

export function isTxValidationState(value: unknown): value is TxValidationState {
  return typeof value === 'string' && VALIDATION_STATE_SET.has(value)
}

/**
 * Normalizes canonical and legacy size values into `TxSize` (`xs | sm | md | lg`).
 * Maps `'small' -> 'sm'`, `'medium' | 'default' -> 'md'`, `'large' | 'xlarge' | 'xl' -> 'lg'`,
 * `'mini' | 'xsmall' -> 'xs'`, emitting a dev-only `console.warn` once per `(componentName, value)`.
 */
export function normalizeTxSize(
  value: TxSizeInput | string | null | undefined,
  componentName?: string,
  fallback: TxSize = 'md',
): TxSize {
  if (value === undefined || value === null || value === '')
    return fallback
  if (isTxSize(value))
    return value
  const mapped = LEGACY_SIZE_MAP[value]
  if (mapped) {
    warnOnce('size', value, mapped, componentName)
    return mapped
  }
  warnOnce('size', value, fallback, componentName, true)
  return fallback
}

/**
 * Normalizes canonical and legacy tone values into `TxTone`
 * (`neutral | primary | success | warning | danger | info`).
 */
export function normalizeTxTone(
  value: TxToneInput | string | null | undefined,
  componentName?: string,
  fallback: TxTone = 'neutral',
): TxTone {
  if (value === undefined || value === null || value === '')
    return fallback
  if (isTxTone(value))
    return value
  const mapped = LEGACY_TONE_MAP[value]
  if (mapped) {
    warnOnce('tone', value, mapped, componentName)
    return mapped
  }
  warnOnce('tone', value, fallback, componentName, true)
  return fallback
}

/**
 * Normalizes canonical and legacy visual variant values into `TxVariant`
 * (`solid | soft | outline | ghost`).
 */
export function normalizeTxVariant(
  value: TxVariantInput | string | null | undefined,
  componentName?: string,
  fallback: TxVariant = 'solid',
): TxVariant {
  if (value === undefined || value === null || value === '')
    return fallback
  if (isTxVariant(value))
    return value
  const mapped = LEGACY_VARIANT_MAP[value]
  if (mapped) {
    warnOnce('variant', value, mapped, componentName)
    return mapped
  }
  warnOnce('variant', value, fallback, componentName, true)
  return fallback
}

/**
 * Normalizes canonical and legacy validation states into `TxValidationState`
 * (`default | error | warning | success`).
 */
export function normalizeTxValidationState(
  value: TxValidationStateInput | string | null | undefined,
  componentName?: string,
  fallback: TxValidationState = 'default',
): TxValidationState {
  if (value === undefined || value === null || value === '')
    return fallback
  if (isTxValidationState(value))
    return value
  const mapped = LEGACY_VALIDATION_STATE_MAP[value]
  if (mapped) {
    warnOnce('validation', value, mapped, componentName)
    return mapped
  }
  warnOnce('validation', value, fallback, componentName, true)
  return fallback
}

export interface TxVariantOptionSpec {
  readonly classes?: string
  readonly description?: string
  readonly deprecated?: boolean
}

export type TxVariantGroupSpec = Readonly<Record<string, TxVariantOptionSpec | string>>
export type TxVariantSchema = Readonly<Record<string, TxVariantGroupSpec>>

export type TxVariantValues<TSchema extends TxVariantSchema> = {
  [K in keyof TSchema]: keyof TSchema[K] & string
}

export interface TxVariantDefinition<
  TSchema extends TxVariantSchema,
  TDefaults extends Partial<TxVariantValues<TSchema>> = Partial<TxVariantValues<TSchema>>,
> {
  readonly variants: TSchema
  readonly defaults: Readonly<TDefaults>
  readonly resolveClasses: (selected?: Partial<TxVariantValues<TSchema>>) => string[]
}

/**
 * Defines a Kumo-style single-source-of-truth variant contract (`TX_*_VARIANTS` / `TX_*_DEFAULTS`).
 */
export function defineTxVariants<
  const TSchema extends TxVariantSchema,
  const TDefaults extends Partial<TxVariantValues<TSchema>> = Partial<TxVariantValues<TSchema>>,
>(
  variants: TSchema,
  defaults?: TDefaults,
): TxVariantDefinition<TSchema, TDefaults> {
  const frozenDefaults = Object.freeze({ ...(defaults ?? {}) }) as Readonly<TDefaults>

  const resolveClasses = (selected?: Partial<TxVariantValues<TSchema>>): string[] => {
    const classes: string[] = []
    for (const groupKey of Object.keys(variants) as Array<keyof TSchema>) {
      const group = variants[groupKey]
      if (!group)
        continue
      const chosen = selected?.[groupKey] ?? frozenDefaults[groupKey]
      if (!chosen)
        continue
      const entry = group[chosen as string]
      if (!entry)
        continue
      const className = typeof entry === 'string' ? entry : entry.classes
      if (className)
        classes.push(className)
    }
    return classes
  }

  return Object.freeze({
    variants,
    defaults: frozenDefaults,
    resolveClasses,
  })
}
