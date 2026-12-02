import type { HTMLAttributes, ClipboardEvent as ReactClipboardEvent, FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import type { TxFileUploaderFile } from '../base-b/media'
import type { TxSelectModelValue, TxSelectOption, TxSelectValue } from '../TxSelect'
import { hasWindow } from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { cn } from '../../utils/cn'
import { TxFileUploader } from '../base-b/media'
import { TxButton } from '../TxButton'
import { TxCheckbox } from '../TxCheckbox'
import { TxInput } from '../TxInput'
import { TxRadio, TxRadioGroup } from '../TxRadio'
import { TxSelect } from '../TxSelect'
import { TxSlider } from '../TxSlider'
import { TxTextarea } from '../TxTextarea'
import { cssVars, resolveMotionTransition, useMotionActivity } from './_shared'

export const MOTION_FORM_VARIANTS = [
  'floating-label-input',
  'input-focus-glow',
  'password-toggle',
  'search-expand',
  'checkbox-draw',
  'radio-scale',
  'error-shake',
  'success-check',
  'select-dropdown',
  'multi-select-chips',
  'textarea-auto-grow',
  'otp-input',
  'file-upload-dropzone',
  'range-slider',
  'form-submit-button',
] as const

export type MotionFormVariant = typeof MOTION_FORM_VARIANTS[number]
export type MotionFormStatus = 'default' | 'loading' | 'success' | 'error'
export type MotionFormValue = string | number | boolean | TxSelectValue[] | TxFileUploaderFile[]
export type MotionFormOption = TxSelectOption

export interface MotionFormLabels {
  field: string
  showPassword: string
  hidePassword: string
  capsLock: string
  validate: string
  validating: string
  verified: string
  validationError: string
  submit: string
  submitting: string
  submitted: string
  submitError: string
  chooseFiles: string
  dropFiles: string
  fileHint: string
  searchOptions: string
  noOptions: string
  otpDigit: (index: number) => string
  removeOption: (label: string) => string
  removeFile: (name: string) => string
}

export const MOTION_FORM_DEFAULT_LABELS: MotionFormLabels = {
  field: 'Field',
  showPassword: 'Show password',
  hidePassword: 'Hide password',
  capsLock: 'CapsLock is on',
  validate: 'Validate',
  validating: 'Validating…',
  verified: 'Verified',
  validationError: 'Validation failed',
  submit: 'Submit',
  submitting: 'Submitting…',
  submitted: 'Submitted',
  submitError: 'Submission failed',
  chooseFiles: 'Choose files',
  dropFiles: 'Drop files here',
  fileHint: 'or click to browse',
  searchOptions: 'Search options',
  noOptions: 'No options',
  otpDigit: index => `Digit ${index} of 4`,
  removeOption: label => `Remove ${label}`,
  removeFile: name => `Remove ${name}`,
}

export interface TxMotionFormHandle {
  focus: () => void
  blur: () => void
}

export interface TxMotionFormProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'onFocus' | 'onBlur' | 'onSubmit' | 'defaultValue' | 'prefix'> {
  variant?: MotionFormVariant
  value?: MotionFormValue
  modelValue?: MotionFormValue
  defaultValue?: MotionFormValue
  onChange?: (value: MotionFormValue) => void
  onPasswordVisibleChange?: (visible: boolean) => void
  onFocus?: (event: ReactFocusEvent<HTMLDivElement>) => void
  onBlur?: (event: ReactFocusEvent<HTMLDivElement>) => void
  onSearch?: (query: string) => void
  onValidate?: (value: MotionFormValue) => void
  onSubmit?: (value: MotionFormValue | undefined, event: ReactMouseEvent<HTMLButtonElement>) => void
  onOtpComplete?: (value: string) => void
  onFilesSelected?: (files: TxFileUploaderFile[]) => void
  onFileRemove?: (payload: { id: string, value: TxFileUploaderFile[] }) => void
  label?: string
  placeholder?: string
  description?: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  disabled?: boolean
  readonly?: boolean
  required?: boolean
  status?: MotionFormStatus
  error?: string
  validationKey?: string | number
  labels?: Partial<MotionFormLabels>
  options?: MotionFormOption[]
  inputType?: 'text' | 'email' | 'number' | 'date'
  autoComplete?: string
  passwordVisible?: boolean
  rows?: number
  maxRows?: number
  maxLength?: number
  accept?: string
  multiple?: boolean
  maxFiles?: number
  min?: number
  max?: number
  step?: number
  formatValue?: (value: number) => string
  nativeType?: 'button' | 'submit'
  motion?: boolean
  renderLabel?: () => ReactNode
  prefix?: ReactNode
  suffix?: ReactNode
  renderChip?: (ctx: { option: MotionFormOption }) => ReactNode
  renderFile?: (ctx: { file: TxFileUploaderFile, remove: () => void }) => ReactNode
  renderSubmit?: (ctx: { status: MotionFormStatus, label: string }) => ReactNode
  renderStatus?: (ctx: { status: MotionFormStatus, error: string, value: MotionFormValue | undefined }) => ReactNode
}

function normalizeDigits(val: unknown): string {
  return typeof val === 'string' ? val.replace(/\D/g, '').slice(0, 4) : ''
}

export const TxMotionForm = forwardRef<TxMotionFormHandle, TxMotionFormProps>(
  (
    {
      variant = 'floating-label-input',
      value: valueProp,
      modelValue,
      defaultValue,
      onChange,
      onPasswordVisibleChange,
      onFocus,
      onBlur,
      onSearch,
      onValidate,
      onSubmit,
      onOtpComplete,
      onFilesSelected,
      onFileRemove,
      label = '',
      placeholder = '',
      description = '',
      size = 'md',
      disabled = false,
      readonly = false,
      required = false,
      status = 'default',
      error = '',
      validationKey,
      labels: labelsProp,
      options = [],
      inputType = 'text',
      autoComplete,
      passwordVisible,
      rows = 2,
      maxRows = 8,
      maxLength,
      accept = '*/*',
      multiple = true,
      maxFiles = 10,
      min = 0,
      max = 100,
      step = 1,
      formatValue,
      nativeType = 'button',
      motion = true,
      renderLabel,
      prefix,
      suffix,
      renderChip,
      renderFile,
      renderSubmit,
      renderStatus,
      className,
      style,
      ...rest
    },
    ref,
  ) => {
    const rootRef = useRef<HTMLDivElement | null>(null)
    const { active } = useMotionActivity(rootRef, motion)
    const id = useId()
    const controlId = `${id}-control`
    const labelId = `${id}-label`
    const messageId = `${id}-message`

    const controlled = valueProp ?? modelValue
    const [uncontrolled, setUncontrolled] = useState<MotionFormValue | undefined>(defaultValue)
    const currentValue = controlled !== undefined ? controlled : uncontrolled

    const [focused, setFocused] = useState(false)
    const [revealed, setRevealed] = useState(passwordVisible ?? false)
    const [errorBeat, setErrorBeat] = useState(false)
    const [pickerValue, setPickerValue] = useState<TxSelectValue>('')
    const [digits, setDigits] = useState<string[]>(() => {
      const norm = normalizeDigits(currentValue)
      return Array.from({ length: 4 }, (_, i) => norm[i] ?? '')
    })

    const copy = useMemo(() => ({ ...MOTION_FORM_DEFAULT_LABELS, ...labelsProp }), [labelsProp])
    const accessibleLabel = label || copy.field
    const isError = Boolean(error) || status === 'error'
    const isTextField = [
      'floating-label-input',
      'input-focus-glow',
      'password-toggle',
      'search-expand',
      'error-shake',
      'success-check',
    ].includes(variant)
    const hasNativeLabel = isTextField || ['textarea-auto-grow', 'select-dropdown', 'multi-select-chips'].includes(variant)

    const textValue = typeof currentValue === 'string' || typeof currentValue === 'number' ? currentValue : ''
    const selectedValues = useMemo<TxSelectValue[]>(
      () => Array.isArray(currentValue)
        ? currentValue.filter((v): v is TxSelectValue => typeof v === 'string' || typeof v === 'number')
        : [],
      [currentValue],
    )
    const selectedOptions = useMemo(
      () => selectedValues.map(v => options.find(o => o.value === v) ?? { value: v, label: String(v) }),
      [options, selectedValues],
    )
    const availableOptions = useMemo(
      () => options.map(o => ({ ...o, disabled: o.disabled || selectedValues.includes(o.value) })),
      [options, selectedValues],
    )
    const files = useMemo<TxFileUploaderFile[]>(
      () => Array.isArray(currentValue)
        ? currentValue.filter((v): v is TxFileUploaderFile => typeof v === 'object' && v !== null && 'file' in v)
        : [],
      [currentValue],
    )
    const selectedValue: TxSelectValue = typeof currentValue === 'string' || typeof currentValue === 'number' ? currentValue : ''
    const numericValue = typeof currentValue === 'number' ? currentValue : min

    useEffect(() => {
      if (passwordVisible !== undefined)
        setRevealed(passwordVisible)
    }, [passwordVisible])

    useEffect(() => {
      if (isError)
        setErrorBeat(b => !b)
    }, [error, isError, status, validationKey])

    useEffect(() => {
      if (variant !== 'otp-input')
        return
      const next = normalizeDigits(currentValue)
      setDigits(prev => (prev.join('') === next ? prev : Array.from({ length: 4 }, (_, i) => next[i] ?? '')))
    }, [currentValue, variant])

    const growTextarea = useCallback(() => {
      if (variant !== 'textarea-auto-grow' || !hasWindow())
        return
      const field = rootRef.current?.querySelector<HTMLTextAreaElement>('textarea')
      if (!field)
        return
      const cs = window.getComputedStyle(field)
      const lineHeight = Number.parseFloat(cs.lineHeight) || 20
      const pad = (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0)
      const minR = Math.max(1, rows)
      const maxR = Math.max(minR, maxRows)
      field.style.height = 'auto'
      const h = Math.min(maxR * lineHeight + pad, Math.max(minR * lineHeight + pad, field.scrollHeight))
      field.style.height = `${h}px`
      field.style.overflowY = field.scrollHeight > h ? 'auto' : 'hidden'
    }, [maxRows, rows, variant])

    useEffect(() => {
      growTextarea()
    }, [currentValue, growTextarea])

    const focusControl = useCallback(() => {
      if (disabled)
        return
      rootRef.current?.querySelector<HTMLElement>('input:not([type="file"]):not(:disabled), textarea:not(:disabled), button:not(:disabled)')?.focus()
    }, [disabled])

    useImperativeHandle(ref, () => ({
      focus: focusControl,
      blur: () => {
        rootRef.current?.querySelector<HTMLElement>(':focus')?.blur()
      },
    }), [focusControl])

    const update = useCallback((next: MotionFormValue) => {
      if (disabled)
        return
      if (controlled === undefined)
        setUncontrolled(next)
      onChange?.(next)
      if (variant === 'search-expand')
        onSearch?.(String(next))
    }, [controlled, disabled, onChange, onSearch, variant])

    const spring = useMemo(() => {
      const cfg = variant === 'radio-scale' || variant === 'otp-input'
        ? { stiffness: 500, damping: 25 }
        : { stiffness: 400, damping: variant === 'search-expand' ? 28 : 25 }
      return resolveMotionTransition(cfg, !active)
    }, [active, variant])

    const statusLabel = (() => {
      if (variant === 'form-submit-button') {
        if (status === 'loading')
          return copy.submitting
        if (status === 'success')
          return copy.submitted
        if (isError)
          return copy.submitError
        return copy.submit
      }
      if (status === 'loading')
        return copy.validating
      return status === 'success' ? copy.verified : copy.validate
    })()

    const message = error
      || (isError ? (variant === 'form-submit-button' ? copy.submitError : copy.validationError) : '')
      || (status !== 'default' ? statusLabel : description)

    const focusDigit = (index: number) => {
      const inputs = Array.from(rootRef.current?.querySelectorAll<HTMLInputElement>('[data-tx-mf-otp]') ?? [])
      const target = inputs[Math.max(0, Math.min(3, index))]
      target?.focus()
      target?.select()
    }

    const commitDigits = (nextDigits: string[]) => {
      setDigits(nextDigits)
      const joined = nextDigits.join('')
      update(joined)
      if (nextDigits.every(d => /^\d$/.test(d)))
        onOtpComplete?.(joined)
    }

    const handleDigitInput = (index: number, raw: string | number) => {
      if (disabled || readonly)
        return
      const clean = String(raw).replace(/\D/g, '')
      const nextDigits = [...digits]
      if (!clean) {
        nextDigits[index] = ''
        commitDigits(nextDigits)
        return
      }
      const incoming = clean.slice(0, 4 - index)
      for (let offset = 0; offset < incoming.length; offset++)
        nextDigits[index + offset] = incoming[offset] ?? ''
      commitDigits(nextDigits)
      focusDigit(Math.min(3, index + incoming.length))
    }

    const handleDigitPaste = (index: number, event: ReactClipboardEvent<HTMLInputElement>) => {
      event.preventDefault()
      if (!disabled && !readonly)
        handleDigitInput(index, event.clipboardData?.getData('text') ?? '')
    }

    const handleDigitKeyDown = (index: number, event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (disabled)
        return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        focusDigit(index + (event.key === 'ArrowLeft' ? -1 : 1))
      }
      else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        focusDigit(event.key === 'Home' ? 0 : 3)
      }
      else if (event.key === 'Backspace' && !readonly) {
        event.preventDefault()
        const nextDigits = [...digits]
        if (nextDigits[index]) {
          nextDigits[index] = ''
        }
        else if (index > 0) {
          nextDigits[index - 1] = ''
          focusDigit(index - 1)
        }
        commitDigits(nextDigits)
      }
      else if (event.key === 'Delete' && !readonly) {
        event.preventDefault()
        const nextDigits = [...digits]
        nextDigits[index] = ''
        commitDigits(nextDigits)
      }
    }

    return (
      <div
        {...rest}
        ref={rootRef}
        className={cn(
          'tx-motion-form',
          `tx-motion-form--${variant}`,
          `tx-motion-form--${size}`,
          {
            'is-active': active,
            'is-focused': focused,
            'is-filled': textValue !== '',
            'is-disabled': disabled,
            'is-error': isError,
            'is-success': status === 'success',
            'is-loading': status === 'loading',
            'is-error-a': errorBeat,
            'is-error-b': !errorBeat,
          },
          className,
        )}
        style={cssVars({ '--tx-mf-duration': `${spring.duration}ms`, '--tx-mf-easing': spring.easing }, style)}
        onFocus={(e) => {
          if (!focused) {
            setFocused(true)
            onFocus?.(e)
          }
        }}
        onBlur={(e) => {
          if (e.relatedTarget && rootRef.current?.contains(e.relatedTarget as Node))
            return
          setFocused(false)
          onBlur?.(e)
        }}
      >
        {variant !== 'floating-label-input' && variant !== 'checkbox-draw' && (
          hasNativeLabel
            ? (
                <label id={labelId} htmlFor={controlId} className="tx-motion-form__label">
                  {renderLabel ? renderLabel() : accessibleLabel}
                  {required && <span aria-hidden="true"> *</span>}
                </label>
              )
            : (
                <span id={labelId} className="tx-motion-form__label">
                  {renderLabel ? renderLabel() : accessibleLabel}
                  {required && <span aria-hidden="true"> *</span>}
                </span>
              )
        )}

        <div className="tx-motion-form__control">
          {variant === 'floating-label-input' && (
            <label id={labelId} htmlFor={controlId} className="tx-motion-form__floating">
              {renderLabel ? renderLabel() : accessibleLabel}
              {required && <span aria-hidden="true"> *</span>}
            </label>
          )}

          {isTextField && (
            <TxInput
              id={controlId}
              aria-labelledby={labelId}
              aria-describedby={messageId}
              aria-invalid={isError || undefined}
              aria-required={required || undefined}
              value={textValue}
              type={variant === 'password-toggle' ? (revealed ? 'text' : 'password') : inputType}
              placeholder={variant === 'floating-label-input' && !focused && textValue === '' ? '' : placeholder}
              disabled={disabled}
              readOnly={readonly}
              required={required}
              autoComplete={autoComplete}
              maxLength={maxLength}
              capsLockText={copy.capsLock}
              onChange={update}
              prefix={prefix ?? (variant === 'search-expand'
                ? (
                    <svg className="tx-motion-form__search" viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="10" cy="10" r="6" />
                      <path d="m15 15 5 5" />
                    </svg>
                  )
                : undefined)}
              suffix={suffix ?? (variant === 'password-toggle'
                ? (
                    <button
                      type="button"
                      className={cn('tx-motion-form__eye', { 'is-revealed': revealed })}
                      disabled={disabled}
                      aria-label={revealed ? copy.hidePassword : copy.showPassword}
                      aria-pressed={revealed}
                      aria-controls={controlId}
                      onClick={() => {
                        if (disabled)
                          return
                        const next = !revealed
                        setRevealed(next)
                        onPasswordVisibleChange?.(next)
                      }}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                        <circle cx="12" cy="12" r="3" />
                        {!revealed && <path d="m3 3 18 18" />}
                      </svg>
                    </button>
                  )
                : undefined)}
            />
          )}

          {variant === 'checkbox-draw' && (
            <TxCheckbox
              id={controlId}
              aria-labelledby={labelId}
              aria-describedby={messageId}
              checked={currentValue === true}
              disabled={disabled}
              onChange={checked => update(checked)}
            >
              <span id={labelId}>
                {renderLabel ? renderLabel() : accessibleLabel}
                {required && <span aria-hidden="true"> *</span>}
              </span>
            </TxCheckbox>
          )}

          {variant === 'radio-scale' && (
            <TxRadioGroup
              aria-labelledby={labelId}
              aria-describedby={messageId}
              value={selectedValue}
              disabled={disabled}
              type="standard"
              direction="column"
              onChange={val => update(val)}
            >
              {options.map(option => (
                <TxRadio key={option.value} value={option.value} disabled={option.disabled} label={option.label}>
                  {option.label}
                </TxRadio>
              ))}
            </TxRadioGroup>
          )}

          {variant === 'select-dropdown' && (
            <TxSelect
              id={controlId}
              aria-labelledby={labelId}
              aria-describedby={messageId}
              value={selectedValue}
              options={options}
              placeholder={placeholder}
              disabled={disabled}
              status={isError ? 'error' : 'default'}
              emptyText={copy.noOptions}
              onChange={(val: TxSelectModelValue) => {
                if (!Array.isArray(val))
                  update(val)
              }}
            />
          )}

          {variant === 'multi-select-chips' && (
            <div className="tx-motion-form__multi" role="group" aria-labelledby={labelId} aria-describedby={messageId}>
              <ul className="tx-motion-form__chips">
                {selectedOptions.map(option => (
                  <li key={option.value} className="tx-motion-form__chip">
                    {renderChip ? renderChip({ option }) : option.label}
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={copy.removeOption(option.label)}
                      onClick={() => update(selectedValues.filter(v => v !== option.value))}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
                    </button>
                  </li>
                ))}
              </ul>
              <TxSelect
                id={controlId}
                aria-labelledby={labelId}
                aria-describedby={messageId}
                value={pickerValue}
                options={availableOptions}
                disabled={disabled}
                placeholder={placeholder || copy.searchOptions}
                emptyText={copy.noOptions}
                onChange={(val: TxSelectModelValue) => {
                  if (Array.isArray(val) || disabled)
                    return
                  const opt = options.find(o => o.value === val)
                  if (!opt || opt.disabled || selectedValues.includes(val))
                    return
                  setPickerValue('')
                  update([...selectedValues, val])
                }}
              />
            </div>
          )}

          {variant === 'textarea-auto-grow' && (
            <TxTextarea
              id={controlId}
              aria-labelledby={labelId}
              aria-describedby={messageId}
              aria-invalid={isError || undefined}
              value={String(textValue)}
              placeholder={placeholder}
              disabled={disabled}
              readOnly={readonly}
              required={required}
              rows={rows}
              maxLength={maxLength}
              status={isError ? 'error' : 'default'}
              resize="none"
              onChange={val => update(val)}
            />
          )}

          {variant === 'otp-input' && (
            <div className="tx-motion-form__otp" role="group" aria-labelledby={labelId} aria-describedby={messageId}>
              {digits.map((digit, index) => (
                <TxInput
                  key={index}
                  id={`${controlId}-${index}`}
                  data-tx-mf-otp=""
                  value={digit}
                  disabled={disabled}
                  readOnly={readonly}
                  required={required}
                  aria-label={`${accessibleLabel}: ${copy.otpDigit(index + 1)}`}
                  aria-invalid={isError || undefined}
                  aria-describedby={messageId}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete={index === 0 ? 'one-time-code' : 'off'}
                  maxLength={4}
                  onChange={val => handleDigitInput(index, val)}
                  onPaste={e => handleDigitPaste(index, e as ReactClipboardEvent<HTMLInputElement>)}
                  onKeyDown={e => handleDigitKeyDown(index, e)}
                />
              ))}
            </div>
          )}

          {variant === 'file-upload-dropzone' && (
            <div className="tx-motion-form__files" role="group" aria-labelledby={labelId} aria-describedby={messageId} aria-invalid={isError || undefined}>
              <svg className="tx-motion-form__upload" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5" />
              </svg>
              <TxFileUploader
                value={files}
                disabled={disabled}
                accept={accept}
                multiple={multiple}
                max={maxFiles}
                buttonText={copy.chooseFiles}
                dropText={copy.dropFiles}
                hintText={copy.fileHint}
                onChange={nextFiles => update(nextFiles)}
                onAdd={added => !disabled && onFilesSelected?.(added)}
              />
              {files.length > 0 && (
                <ul className="tx-motion-form__file-list">
                  {files.map(file => (
                    <li key={file.id} className="tx-motion-form__file">
                      {renderFile
                        ? renderFile({
                            file,
                            remove: () => {
                              const next = files.filter(f => f.id !== file.id)
                              update(next)
                              onFileRemove?.({ id: file.id, value: next })
                            },
                          })
                        : (
                            <>
                              <span>{file.name}</span>
                              <span>{`${file.size} B`}</span>
                            </>
                          )}
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={copy.removeFile(file.name)}
                        onClick={() => {
                          const next = files.filter(f => f.id !== file.id)
                          update(next)
                          onFileRemove?.({ id: file.id, value: next })
                        }}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {variant === 'range-slider' && (
            <TxSlider
              value={numericValue}
              disabled={disabled}
              aria-labelledby={labelId}
              min={min}
              max={max}
              step={step}
              formatValue={formatValue}
              showValue
              onChange={val => update(val)}
            />
          )}

          {variant === 'form-submit-button' && (
            <TxButton
              className="tx-motion-form__submit"
              size={size === 'xs' ? 'sm' : size}
              disabled={disabled || status === 'loading'}
              nativeType={nativeType}
              variant={isError ? 'danger' : status === 'success' ? 'success' : 'primary'}
              aria-busy={status === 'loading' || undefined}
              aria-describedby={messageId}
              block
              onClick={e => !disabled && status !== 'loading' && onSubmit?.(currentValue, e)}
            >
              {status === 'loading' && <span className="tx-motion-form__spinner" aria-hidden="true" />}
              {status === 'success' && (
                <svg className="tx-motion-form__check" viewBox="0 0 24 24" aria-hidden="true">
                  <path pathLength={1} d="M20 6 9 17l-5-5" />
                </svg>
              )}
              {renderSubmit ? renderSubmit({ status, label: statusLabel }) : <span>{statusLabel}</span>}
            </TxButton>
          )}

          {(variant === 'error-shake' || variant === 'success-check') && (
            <TxButton
              className="tx-motion-form__validate"
              size={size === 'xs' ? 'sm' : size}
              disabled={disabled || status === 'loading'}
              aria-busy={status === 'loading' || undefined}
              variant="secondary"
              onClick={() => !disabled && status !== 'loading' && onValidate?.(currentValue ?? '')}
            >
              {variant === 'success-check' && status === 'success' && (
                <svg className="tx-motion-form__check" viewBox="0 0 24 24" aria-hidden="true">
                  <path pathLength={1} d="M20 6 9 17l-5-5" />
                </svg>
              )}
              {status === 'loading' && <span className="tx-motion-form__spinner" aria-hidden="true" />}
              <span>{statusLabel}</span>
            </TxButton>
          )}
        </div>

        <div id={messageId} className="tx-motion-form__message" role="status" aria-live="polite" aria-atomic="true">
          {renderStatus ? renderStatus({ status, error, value: currentValue }) : message}
        </div>
      </div>
    )
  },
)
