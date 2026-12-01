// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { ChangeEvent, HTMLAttributes, ReactNode } from 'react'
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxButton } from '../TxButton'
import { TxCheckbox } from '../TxCheckbox'
import { readReducedMotion } from './hooks'

export type ApprovalQuestionType = 'radio' | 'check'

export interface ApprovalOption {
  value: string
  label: string
}

export interface ApprovalQuestion {
  id: string
  question: string
  /** @default 'radio' */
  type?: ApprovalQuestionType
  options: ApprovalOption[]
  /** Set false to drop the free-text row. @default true */
  allowCustom?: boolean
  customPlaceholder?: string
}

export interface ApprovalAnswer {
  questionId: string
  values: string[]
  custom?: string
}

export type ApprovalAnswerMap = Record<string, ApprovalAnswer>

export interface ApprovalCardProps {
  questions: ApprovalQuestion[]
  /** Controlled answer map. */
  value?: ApprovalAnswerMap
  defaultValue?: ApprovalAnswerMap
  /** Controlled active question index. */
  index?: number
  defaultIndex?: number
  /** Controlled submitted state. */
  sent?: boolean
  defaultSent?: boolean
  /** Controlled open/collapsed state. */
  open?: boolean
  defaultOpen?: boolean
  /** Advance after a single-choice pick. @default true */
  autoAdvance?: boolean
  /** Delay before auto-advance (ms). @default 480 */
  autoAdvanceDelay?: number
  /** Render the dismiss control. @default true */
  dismissible?: boolean
  /** Accessible name of the card. @default 'Approval questions' */
  ariaLabel?: string
  sendLabel?: string
  nextQuestionLabel?: string
  nextLabel?: string
  prevLabel?: string
  dismissLabel?: string
  reopenLabel?: string
  sentLabel?: string
  startOverLabel?: string
  customPlaceholder?: string
  customLabel?: string
  pagerLabelFormatter?: (position: number) => string
  /** Render a skip control. @default false */
  skippable?: boolean
  /** @default 'Skip' */
  skipLabel?: string
}

export interface TxApprovalCardHandle {
  next: () => void
  prev: () => void
  goTo: (index: number) => void
  submit: () => void
  reset: () => void
}

export interface TxApprovalCardProps
  extends ApprovalCardProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof ApprovalCardProps | 'children' | 'onChange' | 'onSubmit'> {
  onChange?: (answers: ApprovalAnswerMap) => void
  onIndexChange?: (index: number) => void
  onSentChange?: (sent: boolean) => void
  onOpenChange?: (open: boolean) => void
  onAnswer?: (answer: ApprovalAnswer) => void
  onSubmit?: (answers: ApprovalAnswer[]) => void
  onSkip?: (payload: { questionId: string, index: number }) => void
  onDismiss?: () => void
  onReopen?: () => void
  renderQuestion?: (ctx: { question: ApprovalQuestion, index: number }) => ReactNode
  renderSent?: (ctx: { answers: ApprovalAnswer[] }) => ReactNode
  footerExtra?: ReactNode
}

export const TxApprovalCard = forwardRef<TxApprovalCardHandle, TxApprovalCardProps>((
  {
    questions,
    value,
    defaultValue,
    index,
    defaultIndex = 0,
    sent,
    defaultSent = false,
    open,
    defaultOpen = true,
    autoAdvance = true,
    autoAdvanceDelay = 480,
    dismissible = true,
    ariaLabel = 'Approval questions',
    sendLabel = 'Send answers',
    nextQuestionLabel = 'Next question',
    nextLabel = 'Next',
    prevLabel = 'Previous',
    dismissLabel = 'Dismiss',
    reopenLabel = 'Open approval',
    sentLabel = 'Answers sent',
    startOverLabel = 'Start over',
    customPlaceholder = 'Type something…',
    customLabel = 'Custom answer',
    pagerLabelFormatter = (position: number) => `Go to question ${position}`,
    skippable = false,
    skipLabel = 'Skip',
    onChange,
    onIndexChange,
    onSentChange,
    onOpenChange,
    onAnswer,
    onSubmit,
    onSkip,
    onDismiss,
    onReopen,
    renderQuestion,
    renderSent,
    footerExtra,
    className,
    ...rest
  },
  ref,
) => {
  const questionId = useId()

  const [internalAnswers, setInternalAnswers] = useState<ApprovalAnswerMap>(() => defaultValue ?? {})
  const [internalIndex, setInternalIndex] = useState<number>(defaultIndex)
  const [internalSent, setInternalSent] = useState<boolean>(defaultSent)
  const [internalOpen, setInternalOpen] = useState<boolean>(defaultOpen)

  const answers = value ?? internalAnswers
  const isSent = sent ?? internalSent
  const isOpen = open ?? internalOpen
  const lastIndex = Math.max(0, questions.length - 1)
  const rawIndex = index ?? internalIndex
  const currentIndex = Math.min(lastIndex, Math.max(0, rawIndex))
  const question = questions[currentIndex]
  const isLast = currentIndex >= lastIndex

  const currentAnswer = question ? answers[question.id] : undefined
  const selectedValues = currentAnswer?.values ?? []
  const customText = currentAnswer?.custom ?? ''
  const hasAnswer = selectedValues.length > 0 || customText.trim().length > 0

  const orderedAnswers = useMemo(
    () => questions.map(item => answers[item.id]).filter((item): item is ApprovalAnswer => Boolean(item)),
    [questions, answers],
  )

  const isAnswered = (item: ApprovalQuestion): boolean => {
    const ans = answers[item.id]
    if (!ans)
      return false
    return ans.values.length > 0 || Boolean(ans.custom?.trim())
  }

  const advanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const orderedAnswersRef = useRef(orderedAnswers)
  orderedAnswersRef.current = orderedAnswers

  const clearAdvance = useCallback((): void => {
    if (advanceTimerRef.current !== null) {
      clearTimeout(advanceTimerRef.current)
      advanceTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    clearAdvance()
  }, [currentIndex, clearAdvance])

  useEffect(() => clearAdvance, [clearAdvance])

  const setAnswers = useCallback((next: ApprovalAnswerMap): void => {
    setInternalAnswers(next)
    onChange?.(next)
  }, [onChange])

  const setSentState = useCallback((next: boolean, latestAnswers?: ApprovalAnswer[]): void => {
    if (isSent === next)
      return
    setInternalSent(next)
    onSentChange?.(next)
    if (next)
      onSubmit?.(latestAnswers ?? orderedAnswersRef.current)
  }, [isSent, onSentChange, onSubmit])

  const setOpenState = useCallback((next: boolean): void => {
    if (isOpen === next)
      return
    setInternalOpen(next)
    onOpenChange?.(next)
    if (next)
      onReopen?.()
    else
      onDismiss?.()
  }, [isOpen, onOpenChange, onReopen, onDismiss])

  const goTo = useCallback((next: number): void => {
    const clamped = Math.min(lastIndex, Math.max(0, next))
    if (clamped === currentIndex)
      return
    clearAdvance()
    setInternalIndex(clamped)
    onIndexChange?.(clamped)
  }, [lastIndex, currentIndex, clearAdvance, onIndexChange])

  const commit = (answer: ApprovalAnswer): ApprovalAnswerMap => {
    const nextMap = { ...answers, [answer.questionId]: answer }
    setAnswers(nextMap)
    onAnswer?.(answer)
    return nextMap
  }

  const scheduleAdvance = (nextMap: ApprovalAnswerMap): void => {
    if (!autoAdvance || readReducedMotion())
      return
    clearAdvance()
    const nextOrdered = questions
      .map(item => nextMap[item.id])
      .filter((item): item is ApprovalAnswer => Boolean(item))
    advanceTimerRef.current = setTimeout(() => {
      advanceTimerRef.current = null
      if (isLast)
        setSentState(true, nextOrdered)
      else
        goTo(currentIndex + 1)
    }, autoAdvanceDelay)
  }

  const toggleOption = (optionValue: string): void => {
    if (!question || isSent)
      return
    if ((question.type ?? 'radio') === 'radio') {
      const nextMap = commit({ questionId: question.id, values: [optionValue], custom: '' })
      scheduleAdvance(nextMap)
      return
    }
    const nextValues = selectedValues.includes(optionValue)
      ? selectedValues.filter(item => item !== optionValue)
      : [...selectedValues, optionValue]
    commit({ questionId: question.id, values: nextValues, custom: customText })
  }

  const handleCustomInput = (event: ChangeEvent<HTMLInputElement>): void => {
    if (!question)
      return
    const custom = event.target.value
    const isRadio = (question.type ?? 'radio') === 'radio'
    commit({ questionId: question.id, values: isRadio ? [] : selectedValues, custom })
  }

  const submit = useCallback((): void => {
    if (!hasAnswer || isSent)
      return
    clearAdvance()
    if (isLast)
      setSentState(true)
    else
      goTo(currentIndex + 1)
  }, [hasAnswer, isSent, clearAdvance, isLast, setSentState, goTo, currentIndex])

  const skip = (): void => {
    if (isSent)
      return
    clearAdvance()
    onSkip?.({ questionId: question?.id ?? '', index: currentIndex })
    if (isLast)
      setSentState(true)
    else
      goTo(currentIndex + 1)
  }

  const reset = useCallback((): void => {
    clearAdvance()
    setAnswers({})
    setInternalIndex(0)
    onIndexChange?.(0)
    setSentState(false)
    setOpenState(true)
  }, [clearAdvance, setAnswers, onIndexChange, setSentState, setOpenState])

  useImperativeHandle(ref, () => ({
    next: () => goTo(currentIndex + 1),
    prev: () => goTo(currentIndex - 1),
    goTo,
    submit,
    reset,
  }))

  if (!isOpen) {
    return (
      <TxButton
        className={cn('tx-bui-approval-card__reopen', className)}
        size="sm"
        variant="secondary"
        onClick={() => setOpenState(true)}
      >
        {reopenLabel}
      </TxButton>
    )
  }

  return (
    <div
      className={cn('tx-bui-approval-card', className)}
      role="group"
      aria-label={ariaLabel}
      {...rest}
    >
      <div className="tx-bui-approval-card__shell">
        {isSent
          ? (
              <div className="tx-bui-approval-card__sent">
                {renderSent
                  ? renderSent({ answers: orderedAnswers })
                  : (
                      <>
                        <span className="tx-bui-approval-card__sent-mark" aria-hidden="true">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M20 6L9 17l-5-5" />
                          </svg>
                        </span>
                        <span className="tx-bui-approval-card__sent-text">{sentLabel}</span>
                        <TxButton className="tx-bui-approval-card__restart" size="sm" variant="bare" onClick={reset}>
                          {startOverLabel}
                        </TxButton>
                      </>
                    )}
              </div>
            )
          : question
            ? (
                <div key={currentIndex} className="tx-bui-approval-card__body">
                  <div className="tx-bui-approval-card__prompt">
                    <span id={questionId} className="tx-bui-approval-card__question">
                      {renderQuestion ? renderQuestion({ question, index: currentIndex }) : question.question}
                    </span>
                    {dismissible && (
                      <TxButton
                        className="tx-bui-approval-card__dismiss"
                        size="sm"
                        variant="bare"
                        aria-label={dismissLabel}
                        onClick={() => setOpenState(false)}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                          <path d="M18 6L6 18M6 6l12 12" />
                        </svg>
                      </TxButton>
                    )}
                  </div>

                  <div className="tx-bui-approval-card__options" role="group" aria-labelledby={questionId}>
                    {question.options.map(option => (
                      (question.type ?? 'radio') === 'radio'
                        ? (
                            <button
                              key={option.value}
                              type="button"
                              className={cn('tx-bui-approval-card__option', {
                                'is-selected': selectedValues.includes(option.value),
                              })}
                              aria-pressed={selectedValues.includes(option.value)}
                              onClick={() => toggleOption(option.value)}
                            >
                              <span className="tx-bui-approval-card__indicator is-radio" aria-hidden="true">
                                <span className="tx-bui-approval-card__dot" />
                              </span>
                              <span className="tx-bui-approval-card__option-label">{option.label}</span>
                            </button>
                          )
                        : (
                            <TxCheckbox
                              key={option.value}
                              checked={selectedValues.includes(option.value)}
                              className={cn('tx-bui-approval-card__option tx-bui-approval-card__option--check', {
                                'is-selected': selectedValues.includes(option.value),
                              })}
                              onChange={() => toggleOption(option.value)}
                            >
                              <span className="tx-bui-approval-card__option-label">{option.label}</span>
                            </TxCheckbox>
                          )
                    ))}

                    {question.allowCustom !== false && (
                      <label className="tx-bui-approval-card__custom">
                        <span className="tx-bui-approval-card__indicator is-spacer" aria-hidden="true" />
                        <input
                          className="tx-bui-approval-card__custom-input"
                          value={customText}
                          placeholder={question.customPlaceholder ?? customPlaceholder}
                          aria-label={customLabel}
                          onChange={handleCustomInput}
                        />
                      </label>
                    )}
                  </div>
                </div>
              )
            : null}

        <div className="tx-bui-approval-card__footer">
          <span className="tx-bui-approval-card__pager">
            <TxButton
              className="tx-bui-approval-card__nav"
              size="sm"
              variant="bare"
              aria-label={prevLabel}
              disabled={currentIndex === 0 || isSent}
              onClick={() => goTo(currentIndex - 1)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </TxButton>

            <span className="tx-bui-approval-card__dots">
              {questions.map((item, position) => (
                <button
                  key={item.id}
                  type="button"
                  className={cn('tx-bui-approval-card__dot-button', {
                    'is-current': position === currentIndex && !isSent,
                    'is-answered': isSent || isAnswered(item),
                  })}
                  aria-label={pagerLabelFormatter(position + 1)}
                  aria-current={position === currentIndex && !isSent ? 'step' : undefined}
                  disabled={isSent}
                  onClick={() => goTo(position)}
                />
              ))}
            </span>

            <TxButton
              className="tx-bui-approval-card__nav"
              size="sm"
              variant="bare"
              aria-label={nextLabel}
              disabled={isLast || isSent}
              onClick={() => goTo(currentIndex + 1)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </TxButton>
          </span>

          <span className="tx-bui-approval-card__actions">
            {footerExtra}
            {skippable && !isSent && (
              <TxButton
                className="tx-bui-approval-card__skip"
                size="sm"
                variant="bare"
                onClick={skip}
              >
                {skipLabel}
              </TxButton>
            )}
            {!isSent && (
              <TxButton
                className="tx-bui-approval-card__send"
                size="sm"
                variant="primary"
                aria-label={isLast ? sendLabel : nextQuestionLabel}
                disabled={!hasAnswer}
                onClick={submit}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
              </TxButton>
            )}
          </span>
        </div>
      </div>
    </div>
  )
})

TxApprovalCard.displayName = 'TxApprovalCard'
