import type { CSSProperties, HTMLAttributes, KeyboardEvent, ReactNode } from 'react'
import type { TxIconSource } from '../base-a/primitives'
import type { TxAutoSizerHandle } from '../pro/auto-sizer'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxIcon } from '../base-a/primitives'
import { TxAutoSizer } from '../pro/auto-sizer'
import { TxButton } from '../TxButton'
import { TxCard } from '../TxCard'
import { TxSkeleton } from '../TxSkeleton'
import { readReducedMotion } from './hooks'

export interface ChoiceOption {
  id: string
  label: string
  description?: string
  icon?: TxIconSource | string
  disabled?: boolean
}

export interface ChoiceStep {
  id: string
  title: string
  options: ChoiceOption[]
}

export interface ChoiceSelectPayload {
  step: ChoiceStep
  stepIndex: number
  option: ChoiceOption
}

export type ChoiceCardColumns = 1 | 2

export type ChoiceStepLabelFormatter = (current: number, total: number) => string

export interface ChoiceCardProps {
  steps: ChoiceStep[]
  step?: number
  defaultStep?: number
  selected?: string
  loading?: boolean
  loadingRows?: number
  columns?: ChoiceCardColumns
  appear?: boolean
  selectAdvanceDelay?: number
  prevLabel?: string
  nextLabel?: string
  stepLabel?: ChoiceStepLabelFormatter
}

export interface TxChoiceCardProps
  extends ChoiceCardProps,
  Omit<HTMLAttributes<HTMLElement>, keyof ChoiceCardProps | 'children' | 'onSelect'> {
  onStepChange?: (index: number) => void
  onSelect?: (payload: ChoiceSelectPayload) => void
  renderHeader?: (ctx: { step: ChoiceStep, stepIndex: number, total: number }) => ReactNode
}

const SKELETON_LABEL_WIDTHS = ['46%', '38%', '54%', '42%']
const SKELETON_DESC_WIDTHS = ['72%', '60%', '80%', '66%']
const MAX_SKELETON_ROWS = 24
const MAX_STAGGER_INDEX = 8

function stepLinear(from: number, delta: 1 | -1, enabled: boolean[]): number {
  const count = enabled.length
  for (let offset = 1; offset <= count; offset++) {
    const index = (((from + delta * offset) % count) + count) % count
    if (enabled[index])
      return index
  }
  return from
}

function stepVertical(from: number, delta: 1 | -1, enabled: boolean[], columns: number): number {
  if (columns <= 1)
    return stepLinear(from, delta, enabled)

  const column: number[] = []
  for (let index = from % columns; index < enabled.length; index += columns)
    column.push(index)

  const at = column.indexOf(from)
  for (let offset = 1; offset <= column.length; offset++) {
    const index = column[(((at + delta * offset) % column.length) + column.length) % column.length]!
    if (enabled[index])
      return index
  }
  return from
}

function iconSource(icon: TxIconSource | string): TxIconSource {
  return typeof icon === 'string' ? { type: 'class', value: icon } : icon
}

export const TxChoiceCard = forwardRef<HTMLElement, TxChoiceCardProps>((
  {
    steps,
    step,
    defaultStep = 0,
    selected,
    loading = false,
    loadingRows = 3,
    columns = 1,
    appear = true,
    selectAdvanceDelay = 320,
    prevLabel = 'Previous',
    nextLabel = 'Next',
    stepLabel = (current: number, total: number) => `${current} / ${total}`,
    onStepChange,
    onSelect,
    renderHeader,
    className,
    ...rest
  },
  ref,
) => {
  const baseId = useId()
  const headingId = `${baseId}-heading`

  const listRef = useRef<HTMLUListElement | null>(null)
  const autoSizerRef = useRef<TxAutoSizerHandle | null>(null)
  const prevButtonRef = useRef<HTMLButtonElement | null>(null)
  const nextButtonRef = useRef<HTMLButtonElement | null>(null)

  const [internalStep, setInternalStep] = useState<number>(defaultStep)
  const total = steps.length
  const rawStep = step ?? internalStep
  const stepIndex = Math.min(Math.max(0, total - 1), Math.max(0, Number.isFinite(rawStep) ? Math.trunc(rawStep) : 0))

  const [displayedStepIndex, setDisplayedStepIndex] = useState<number>(stepIndex)
  const [confirmingOptionId, setConfirmingOptionId] = useState<string | null>(null)
  const [entrance, setEntrance] = useState<'appear' | 'step' | 'none'>(() => (appear ? 'appear' : 'none'))
  const [activeIndex, setActiveIndex] = useState<number>(-1)

  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingChoiceRef = useRef<{ stepIndex: number, stepId: string, optionId: string } | null>(null)
  const confirmingStepIdRef = useRef<string | null>(null)

  const cancelPendingAdvance = useCallback((): void => {
    if (advanceTimerRef.current !== null) {
      clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = null
    }
    setConfirmingOptionId(null)
    confirmingStepIdRef.current = null
    pendingChoiceRef.current = null
  }, [])

  const resolvedSelectAdvanceDelay = useCallback((): number => {
    if (readReducedMotion())
      return 0
    const raw = Number(selectAdvanceDelay)
    if (!Number.isFinite(raw) || raw <= 0)
      return 0
    return Math.trunc(raw)
  }, [selectAdvanceDelay])

  useEffect(() => {
    if (loading) {
      cancelPendingAdvance()
      setDisplayedStepIndex(stepIndex)
      return
    }
    const chosen = pendingChoiceRef.current
    pendingChoiceRef.current = null

    if (stepIndex === displayedStepIndex) {
      cancelPendingAdvance()
      return
    }

    const heldStep = steps[displayedStepIndex]
    const heldValid = Boolean(
      chosen
      && chosen.stepIndex === displayedStepIndex
      && heldStep
      && heldStep.id === chosen.stepId
      && heldStep.options.some(option => option.id === chosen.optionId),
    )
    const delay = heldValid ? resolvedSelectAdvanceDelay() : 0

    if (delay > 0 && chosen) {
      if (advanceTimerRef.current !== null)
        clearTimeout(advanceTimerRef.current)
      setConfirmingOptionId(chosen.optionId)
      confirmingStepIdRef.current = chosen.stepId
      advanceTimerRef.current = setTimeout(() => {
        advanceTimerRef.current = null
        setConfirmingOptionId(null)
        confirmingStepIdRef.current = null
        setDisplayedStepIndex(stepIndex)
      }, delay)
      return
    }

    cancelPendingAdvance()
    setDisplayedStepIndex(stepIndex)
  }, [stepIndex, loading, steps, displayedStepIndex, cancelPendingAdvance, resolvedSelectAdvanceDelay])

  useEffect(() => cancelPendingAdvance, [cancelPendingAdvance])

  const current = steps[displayedStepIndex]
  const options = current?.options ?? []
  const hasPrev = displayedStepIndex > 0
  const hasNext = displayedStepIndex < total - 1
  const counter = stepLabel(displayedStepIndex + 1, total)
  const hasIcons = options.some(option => Boolean(option.icon))
  const pageKey = current ? `${displayedStepIndex}:${current.id}` : ''

  const prevPageKeyRef = useRef<string>(pageKey)
  useEffect(() => {
    const previous = prevPageKeyRef.current
    prevPageKeyRef.current = pageKey
    if (previous === pageKey)
      return
    setActiveIndex(-1)
    setEntrance(previous ? 'step' : (appear ? 'appear' : 'none'))
    void autoSizerRef.current?.refresh()
  }, [pageKey, appear])

  const prevLoadingRef = useRef(loading)
  useEffect(() => {
    const was = prevLoadingRef.current
    prevLoadingRef.current = loading
    if (was && !loading)
      setEntrance(appear ? 'appear' : 'none')
  }, [loading, appear])

  const skeletonRows = useMemo(() => {
    const requested = Math.floor(Number(loadingRows) || 0)
    const count = Math.min(MAX_SKELETON_ROWS, Math.max(1, requested))
    return Array.from({ length: count }, (_, index) => ({
      label: SKELETON_LABEL_WIDTHS[index % SKELETON_LABEL_WIDTHS.length]!,
      desc: SKELETON_DESC_WIDTHS[index % SKELETON_DESC_WIDTHS.length]!,
    }))
  }, [loadingRows])

  const effectiveSelected = confirmingOptionId !== null ? confirmingOptionId : selected

  const rovingIndex = useMemo(() => {
    const focused = options[activeIndex]
    if (focused && !focused.disabled)
      return activeIndex
    const chosen = effectiveSelected === undefined
      ? -1
      : options.findIndex(option => option.id === effectiveSelected && !option.disabled)
    return chosen >= 0 ? chosen : options.findIndex(option => !option.disabled)
  }, [options, activeIndex, effectiveSelected])

  const isSelected = (option: ChoiceOption): boolean =>
    effectiveSelected !== undefined && option.id === effectiveSelected

  const goTo = (index: number): void => {
    if (index < 0 || index >= total || index === displayedStepIndex)
      return
    cancelPendingAdvance()
    if (index === stepIndex) {
      setDisplayedStepIndex(index)
      return
    }
    setInternalStep(index)
    onStepChange?.(index)
  }

  const choose = (option: ChoiceOption, index: number): void => {
    if (!current || option.disabled || confirmingOptionId !== null)
      return
    setActiveIndex(index)
    pendingChoiceRef.current = { stepIndex: displayedStepIndex, stepId: current.id, optionId: option.id }
    onSelect?.({ step: current, stepIndex: displayedStepIndex, option })
  }

  const focusOption = (index: number): void => {
    const list = listRef.current
    const buttons = list ? Array.from(list.querySelectorAll<HTMLButtonElement>('.tx-choice-card__option')) : []
    buttons[index]?.focus()
  }

  const renderedColumns = (): number => {
    const list = listRef.current
    if (columns !== 2 || !list || !hasWindow() || typeof window.getComputedStyle !== 'function')
      return columns === 2 ? 2 : 1
    const tracks = window.getComputedStyle(list).gridTemplateColumns.trim()
    if (!tracks || tracks === 'none' || tracks.includes('('))
      return 2
    return Math.max(1, tracks.split(/\s+/).length)
  }

  const handleOptionKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.altKey || event.ctrlKey || event.metaKey)
      return

    const enabled = options.map(option => !option.disabled)
    const cols = renderedColumns()
    let target = -1

    switch (event.key) {
      case 'ArrowDown':
        target = stepVertical(index, 1, enabled, cols)
        break
      case 'ArrowUp':
        target = stepVertical(index, -1, enabled, cols)
        break
      case 'ArrowRight':
        if (cols > 1)
          target = stepLinear(index, 1, enabled)
        break
      case 'ArrowLeft':
        if (cols > 1)
          target = stepLinear(index, -1, enabled)
        break
      case 'Home':
        target = enabled.indexOf(true)
        break
      case 'End':
        target = enabled.lastIndexOf(true)
        break
    }

    if (target < 0)
      return

    event.preventDefault()
    focusOption(target)
  }

  if (!current && !loading)
    return null

  return (
    <section
      ref={ref}
      className={cn('tx-choice-card', { 'is-two-columns': columns === 2 }, className)}
      aria-labelledby={headingId}
      aria-busy={loading || undefined}
      {...rest}
    >
      <TxCard
        className="tx-choice-card__card"
        variant="solid"
        background="refraction"
        shadow="soft"
        padding={12}
        radius={24}
      >
        <header className="tx-choice-card__head">
          <div id={headingId} className="tx-choice-card__heading-viewport">
            <div
              key={pageKey || 'placeholder'}
              className={cn('tx-choice-card__heading', { 'is-stepping': entrance === 'step' })}
            >
              {current
                ? (renderHeader
                    ? renderHeader({ step: current, stepIndex: displayedStepIndex, total })
                    : <h3 className="tx-choice-card__title">{current.title}</h3>)
                : (
                    <div className="tx-choice-card__title tx-choice-card__bar is-placeholder" aria-hidden="true">
                      <TxSkeleton width="56%" height={12} radius={4} />
                    </div>
                  )}
            </div>
          </div>

          {total > 1 && (
            <div className="tx-choice-card__pager">
              <TxButton
                ref={prevButtonRef}
                variant="bare"
                border={false}
                className="tx-choice-card__nav"
                aria-label={prevLabel}
                disabled={!hasPrev}
                onClick={() => goTo(displayedStepIndex - 1)}
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </TxButton>
              <span className="tx-choice-card__count" role="status">{counter}</span>
              <TxButton
                ref={nextButtonRef}
                variant="bare"
                border={false}
                className="tx-choice-card__nav"
                aria-label={nextLabel}
                disabled={!hasNext}
                onClick={() => goTo(displayedStepIndex + 1)}
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 6l6 6-6 6" />
                </svg>
              </TxButton>
            </div>
          )}
        </header>

        {loading
          ? (
              <div className="tx-choice-card__options is-placeholder" aria-hidden="true">
                {skeletonRows.map((row, index) => (
                  <div key={index} className="tx-choice-card__item">
                    <div className="tx-choice-card__option is-placeholder">
                      <span className="tx-choice-card__icon">
                        <TxSkeleton variant="rect" width={16} height={16} radius={5} />
                      </span>
                      <span className="tx-choice-card__text">
                        <span className="tx-choice-card__label tx-choice-card__bar">
                          <TxSkeleton width={row.label} height={10} radius={4} />
                        </span>
                        <span className="tx-choice-card__desc tx-choice-card__bar">
                          <TxSkeleton width={row.desc} height={8} radius={4} />
                        </span>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )
          : (
              <TxAutoSizer
                ref={autoSizerRef}
                width={false}
                height
                durationMs={280}
                easing="cubic-bezier(0.22, 1, 0.36, 1)"
                outerClass="tx-choice-card__viewport"
              >
                <ul
                  ref={listRef}
                  key={pageKey}
                  className={cn('tx-choice-card__options', {
                    'is-appearing': entrance === 'appear',
                    'is-stepping': entrance === 'step',
                  })}
                  role="list"
                  aria-labelledby={headingId}
                >
                  {options.map((option, index) => {
                    const selectedRow = isSelected(option)
                    return (
                      <li
                        key={option.id}
                        className="tx-choice-card__item"
                        style={{ '--tx-choice-card-index': Math.min(index, MAX_STAGGER_INDEX) } as CSSProperties}
                      >
                        <TxButton
                          variant="bare"
                          border={false}
                          className={cn('tx-choice-card__option', {
                            'is-selected': selectedRow,
                            'is-confirming': confirmingOptionId === option.id,
                          })}
                          disabled={option.disabled}
                          tabIndex={index === rovingIndex ? 0 : -1}
                          aria-current={selectedRow ? 'true' : undefined}
                          aria-labelledby={`${baseId}-o${index}`}
                          aria-describedby={option.description ? `${baseId}-o${index}-desc` : undefined}
                          onClick={() => choose(option, index)}
                          onFocus={() => setActiveIndex(index)}
                          onKeyDown={event => handleOptionKeyDown(event, index)}
                        >
                          {hasIcons && (
                            <span className="tx-choice-card__icon" aria-hidden="true">
                              {option.icon && <TxIcon icon={iconSource(option.icon)} />}
                            </span>
                          )}
                          <span className="tx-choice-card__text">
                            <span id={`${baseId}-o${index}`} className="tx-choice-card__label">{option.label}</span>
                            {option.description && (
                              <span id={`${baseId}-o${index}-desc`} className="tx-choice-card__desc">
                                {option.description}
                              </span>
                            )}
                          </span>
                          {selectedRow
                            ? (
                                <span className="tx-choice-card__check" aria-hidden="true">
                                  <TxIcon name="check" />
                                </span>
                              )
                            : (
                                <span className="tx-choice-card__arrow" aria-hidden="true">
                                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M9 6l6 6-6 6" />
                                  </svg>
                                </span>
                              )}
                        </TxButton>
                      </li>
                    )
                  })}
                </ul>
              </TxAutoSizer>
            )}
      </TxCard>
    </section>
  )
})

TxChoiceCard.displayName = 'TxChoiceCard'
