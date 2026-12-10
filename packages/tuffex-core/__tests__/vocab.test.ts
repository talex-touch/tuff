import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defineTxVariants,
  isTxSize,
  isTxTone,
  isTxValidationState,
  isTxVariant,
  normalizeTxSize,
  normalizeTxTone,
  normalizeTxValidationState,
  normalizeTxVariant,
  resetTxVocabWarnings,
  TX_SIZES,
  TX_TONES,
  TX_VALIDATION_STATES,
  TX_VARIANTS,
} from '../src/vocab'

describe('canonical prop vocabularies', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    resetTxVocabWarnings()
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
    vi.unstubAllEnvs()
  })

  it('exposes the 4 canonical orthogonal vocabulary tuples and type guards', () => {
    expect(TX_SIZES).toEqual(['xs', 'sm', 'md', 'lg'])
    expect(TX_TONES).toEqual(['neutral', 'primary', 'success', 'warning', 'danger', 'info'])
    expect(TX_VARIANTS).toEqual(['solid', 'soft', 'outline', 'ghost'])
    expect(TX_VALIDATION_STATES).toEqual(['default', 'error', 'warning', 'success'])

    expect(isTxSize('md')).toBe(true)
    expect(isTxSize('medium')).toBe(false)
    expect(isTxSize(16)).toBe(false)

    expect(isTxTone('danger')).toBe(true)
    expect(isTxTone('error')).toBe(false)

    expect(isTxVariant('soft')).toBe(true)
    expect(isTxVariant('filled')).toBe(false)

    expect(isTxValidationState('error')).toBe(true)
    expect(isTxValidationState('danger')).toBe(false)
  })

  it('normalizes canonical sizes without warning and maps legacy sizes with dev-only deduped warnings', () => {
    expect(normalizeTxSize('xs', 'TxButton')).toBe('xs')
    expect(normalizeTxSize('sm', 'TxButton')).toBe('sm')
    expect(normalizeTxSize('md', 'TxButton')).toBe('md')
    expect(normalizeTxSize('lg', 'TxButton')).toBe('lg')
    expect(normalizeTxSize(undefined, 'TxButton')).toBe('md')
    expect(normalizeTxSize(null, 'TxButton', 'sm')).toBe('sm')
    expect(normalizeTxSize('', 'TxButton', 'lg')).toBe('lg')
    expect(warnSpy).not.toHaveBeenCalled()

    expect(normalizeTxSize('small', 'TxEmptyState')).toBe('sm')
    expect(normalizeTxSize('small', 'TxEmptyState')).toBe('sm') // deduped
    expect(normalizeTxSize('medium', 'TxEmptyState')).toBe('md')
    expect(normalizeTxSize('default', 'TxEmptyState')).toBe('md')
    expect(normalizeTxSize('large', 'TxEmptyState')).toBe('lg')
    expect(normalizeTxSize('xlarge', 'TxEmptyState')).toBe('lg')
    expect(normalizeTxSize('xl', 'TxEmptyState')).toBe('lg')
    expect(normalizeTxSize('mini', 'TxEmptyState')).toBe('xs')
    expect(normalizeTxSize('xsmall', 'TxEmptyState')).toBe('xs')

    // 8 distinct legacy values warned once each
    expect(warnSpy).toHaveBeenCalledTimes(8)
    expect(warnSpy).toHaveBeenNthCalledWith(
      1,
      '[TxEmptyState] Legacy size="small" is deprecated; use "sm" instead.',
    )

    // Different component warns independently
    expect(normalizeTxSize('small', 'TxCard')).toBe('sm')
    expect(warnSpy).toHaveBeenCalledTimes(9)

    // Unknown string warns once and falls back
    expect(normalizeTxSize('gigantic', 'TxCard', 'lg')).toBe('lg')
    expect(normalizeTxSize('gigantic', 'TxCard', 'lg')).toBe('lg')
    expect(warnSpy).toHaveBeenCalledTimes(10)
    expect(warnSpy).toHaveBeenLastCalledWith(
      '[TxCard] Unknown size="gigantic"; falling back to "lg".',
    )
  })

  it('suppresses deprecation warnings in production mode', () => {
    vi.stubEnv('NODE_ENV', 'production')
    expect(normalizeTxSize('small', 'TxCard')).toBe('sm')
    expect(normalizeTxTone('error', 'TxBadge')).toBe('danger')
    expect(normalizeTxVariant('outlined', 'TxButton')).toBe('outline')
    expect(normalizeTxValidationState('invalid', 'TxField')).toBe('error')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('normalizes canonical and legacy tones, variants, and validation states', () => {
    expect(normalizeTxTone('primary', 'TxBadge')).toBe('primary')
    expect(normalizeTxTone(undefined, 'TxBadge')).toBe('neutral')
    expect(warnSpy).not.toHaveBeenCalled()

    expect(normalizeTxTone('error', 'TxBadge')).toBe('danger')
    expect(normalizeTxTone('destructive', 'TxBadge')).toBe('danger')
    expect(normalizeTxTone('default', 'TxBadge')).toBe('neutral')
    expect(normalizeTxTone('brand', 'TxBadge')).toBe('primary')
    expect(normalizeTxTone('warn', 'TxBadge')).toBe('warning')
    expect(warnSpy).toHaveBeenCalledTimes(5)

    expect(normalizeTxVariant('ghost', 'TxButton')).toBe('ghost')
    expect(normalizeTxVariant('filled', 'TxButton')).toBe('solid')
    expect(normalizeTxVariant('subtle', 'TxButton')).toBe('soft')
    expect(normalizeTxVariant('outlined', 'TxButton')).toBe('outline')
    expect(normalizeTxVariant('text', 'TxButton')).toBe('ghost')
    expect(warnSpy).toHaveBeenCalledTimes(9)

    expect(normalizeTxValidationState('warning', 'TxField')).toBe('warning')
    expect(normalizeTxValidationState(undefined, 'TxField')).toBe('default')
    expect(normalizeTxValidationState('valid', 'TxField')).toBe('success')
    expect(normalizeTxValidationState('invalid', 'TxField')).toBe('error')
    expect(normalizeTxValidationState('danger', 'TxField')).toBe('error')
    expect(normalizeTxValidationState('none', 'TxField')).toBe('default')
    expect(warnSpy).toHaveBeenCalledTimes(13)
  })

  it('defineTxVariants creates frozen Kumo-style variant contracts and resolves classes', () => {
    const spec = defineTxVariants(
      {
        size: {
          sm: { classes: 'tx-demo--sm', description: 'Compact spacing' },
          md: { classes: 'tx-demo--md', description: 'Default spacing' },
        },
        tone: {
          neutral: 'tx-demo--neutral',
          danger: 'tx-demo--danger',
        },
      },
      {
        size: 'md',
        tone: 'neutral',
      },
    )

    expect(Object.isFrozen(spec)).toBe(true)
    expect(Object.isFrozen(spec.defaults)).toBe(true)
    expect(spec.defaults).toEqual({ size: 'md', tone: 'neutral' })
    expect(spec.resolveClasses()).toEqual(['tx-demo--md', 'tx-demo--neutral'])
    expect(spec.resolveClasses({ size: 'sm', tone: 'danger' })).toEqual([
      'tx-demo--sm',
      'tx-demo--danger',
    ])
  })
})
