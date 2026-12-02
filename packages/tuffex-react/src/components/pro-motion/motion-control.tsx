import type { HTMLAttributes, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import type { TxSelectModelValue } from '../TxSelect'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { TxPagination } from '../base-a/navigation'
import { TxContextMenu, TxContextMenuItem, TxDropdownItem, TxDropdownMenu } from '../base-b/menus'
import { TxSelect } from '../TxSelect'
import { TxTabItem, TxTabs } from '../TxTabs'
import { TxTooltip } from '../TxTooltip'
import { cssVars, resolveMotionTransition, useMotionActivity } from './_shared'

export const MOTION_CONTROL_VARIANTS = [
  'yui-category-select',
  'yui-filter-tag-pill',
  'yui-submenu-flyout',
  'yui-hover-link',
  'yui-magnetic-icon-btn',
  'yui-morph-action-pill',
  'yui-plus-minus-toggle',
  'yui-light-dark-toggle',
  'yui-ab-tabs',
  'yui-progress-stepper',
  'yui-segmented-arc-meter',
  'yui-segmented-step-bar',
  'yui-multi-tab-close',
  'yui-date-position',
  'yui-stepper-dots',
  'yui-context-menu',
  'yui-glance-preview',
  'yui-download-icons',
  'yui-wheel-counter',
  'yui-perspective-layout',
  'yui-save-pill',
  'frequency-selector',
  'tab-bar',
  'radial-progress-ring',
  'pagination-numbered-bubble',
  'back-forward-nav',
  'question-tooltip',
  'pip-mode-icons',
  'simple-plus-minus-btn',
  'quantity-counter',
  'list-column-toggle',
  'follow-check-button',
  'menu-dots-expand',
  'compact-mode-switch',
] as const

export type MotionControlVariant = typeof MOTION_CONTROL_VARIANTS[number]
export type MotionControlValue = string | number | boolean
export type MotionControlStatus = 'idle' | 'loading' | 'success' | 'error'

export interface MotionControlItem {
  value: string | number
  label: string
  disabled?: boolean
  icon?: string
  description?: string
  closable?: boolean
  danger?: boolean
  children?: MotionControlItem[]
}

export interface MotionControlLabels {
  control: string
  choose: string
  frequency: string
  confirm: string
  add: string
  close: string
  increase: string
  decrease: string
  back: string
  forward: string
  actions: string
  details: string
  action: string
  launch: string
  link: string
  preview: string
  help: string
  download: string
  downloading: string
  downloaded: string
  downloadError: string
  pip: string
  pipOff: string
  save: string
  saved: string
  follow: string
  following: string
  grid: string
  list: string
  stack: string
  light: string
  dark: string
  progress: string
  page: string
}

export const MOTION_CONTROL_DEFAULT_LABELS: MotionControlLabels = {
  control: 'Motion control',
  choose: 'Choose an option',
  frequency: 'Frequency',
  confirm: 'Confirm selection',
  add: 'Add tab',
  close: 'Close',
  increase: 'Increase',
  decrease: 'Decrease',
  back: 'Back',
  forward: 'Forward',
  actions: 'Actions',
  details: 'View details',
  action: 'Action',
  launch: 'Launch',
  link: 'Open link',
  preview: 'Preview',
  help: 'Help',
  download: 'Download',
  downloading: 'Downloading',
  downloaded: 'Downloaded',
  downloadError: 'Download failed',
  pip: 'Enter picture in picture',
  pipOff: 'Exit picture in picture',
  save: 'Save item',
  saved: 'Saved',
  follow: 'Follow',
  following: 'Following',
  grid: 'Grid view',
  list: 'List view',
  stack: 'Stack view',
  light: 'Light mode',
  dark: 'Dark mode',
  progress: 'Progress',
  page: 'Page',
}

export interface MotionControlSource {
  variant: MotionControlVariant
  exportName: string
  source: string
  startLine: number
  endLine: number
  model: 'selection' | 'number' | 'boolean' | 'layout' | 'action' | 'download'
}

const rootPath = 'src/components/css-animations/'
const kit1 = `${rootPath}yui-components/YuiUiKit1.tsx`
const kit2 = `${rootPath}yui-components/YuiUiKit2.tsx`
const trios = `${rootPath}yui-components/UiKitTrios.tsx`
const redesigned = `${rootPath}yui-components/RedesignedUiTrios.tsx`

export const MOTION_CONTROL_SOURCES: readonly MotionControlSource[] = [
  { variant: 'yui-category-select', exportName: 'CategorySelect', source: kit1, startLine: 9, endLine: 63, model: 'selection' },
  { variant: 'yui-filter-tag-pill', exportName: 'FilterTagPill', source: trios, startLine: 10, endLine: 38, model: 'selection' },
  { variant: 'yui-submenu-flyout', exportName: 'SubmenuFlyout', source: trios, startLine: 41, endLine: 74, model: 'selection' },
  { variant: 'yui-hover-link', exportName: 'HoverLinkCard', source: kit1, startLine: 66, endLine: 107, model: 'action' },
  { variant: 'yui-magnetic-icon-btn', exportName: 'MagneticIconButton', source: trios, startLine: 81, endLine: 94, model: 'action' },
  { variant: 'yui-morph-action-pill', exportName: 'MorphActionPill', source: trios, startLine: 97, endLine: 124, model: 'action' },
  { variant: 'yui-plus-minus-toggle', exportName: 'PlusMinusToggle', source: kit1, startLine: 110, endLine: 142, model: 'selection' },
  { variant: 'yui-light-dark-toggle', exportName: 'LightDarkMorphToggle', source: kit1, startLine: 145, endLine: 169, model: 'boolean' },
  { variant: 'yui-ab-tabs', exportName: 'SegmentedABTabs', source: kit2, startLine: 202, endLine: 238, model: 'selection' },
  { variant: 'yui-progress-stepper', exportName: 'ProgressStepper', source: kit1, startLine: 172, endLine: 216, model: 'selection' },
  { variant: 'yui-segmented-arc-meter', exportName: 'SegmentedArcMeter', source: redesigned, startLine: 10, endLine: 30, model: 'number' },
  { variant: 'yui-segmented-step-bar', exportName: 'SegmentedStepBar', source: trios, startLine: 159, endLine: 174, model: 'number' },
  { variant: 'yui-multi-tab-close', exportName: 'MultiTabCloseBar', source: kit1, startLine: 219, endLine: 287, model: 'selection' },
  { variant: 'yui-date-position', exportName: 'DatePositionSelector', source: kit1, startLine: 290, endLine: 328, model: 'selection' },
  { variant: 'yui-stepper-dots', exportName: 'SegmentedStepperDots', source: redesigned, startLine: 35, endLine: 61, model: 'number' },
  { variant: 'yui-context-menu', exportName: 'ContextMenuEditDelete', source: kit2, startLine: 9, endLine: 56, model: 'selection' },
  { variant: 'yui-glance-preview', exportName: 'CardGlancePreview', source: redesigned, startLine: 66, endLine: 100, model: 'action' },
  { variant: 'yui-download-icons', exportName: 'DownloadAnimatedIcons', source: kit2, startLine: 99, endLine: 138, model: 'download' },
  { variant: 'yui-wheel-counter', exportName: 'VerticalWheelCounter', source: redesigned, startLine: 105, endLine: 143, model: 'number' },
  { variant: 'yui-perspective-layout', exportName: 'PerspectiveLayoutSwitcher', source: redesigned, startLine: 148, endLine: 170, model: 'layout' },
  { variant: 'yui-save-pill', exportName: 'BookmarkSavePill', source: redesigned, startLine: 175, endLine: 193, model: 'boolean' },
  { variant: 'frequency-selector', exportName: 'FrequencySelector', source: `${rootPath}FrequencySelector.tsx`, startLine: 12, endLine: 126, model: 'selection' },
  { variant: 'tab-bar', exportName: 'TabBar', source: `${rootPath}TabBar.tsx`, startLine: 16, endLine: 72, model: 'selection' },
  { variant: 'radial-progress-ring', exportName: 'RadialProgressRing', source: trios, startLine: 131, endLine: 156, model: 'number' },
  { variant: 'pagination-numbered-bubble', exportName: 'PaginationNumberedBubble', source: kit1, startLine: 331, endLine: 366, model: 'number' },
  { variant: 'back-forward-nav', exportName: 'BackForwardNav', source: kit1, startLine: 369, endLine: 397, model: 'action' },
  { variant: 'question-tooltip', exportName: 'QuestionTooltip', source: kit2, startLine: 59, endLine: 97, model: 'action' },
  { variant: 'pip-mode-icons', exportName: 'PipModeIcons', source: kit2, startLine: 141, endLine: 168, model: 'boolean' },
  { variant: 'simple-plus-minus-btn', exportName: 'SimplePlusMinusBtn', source: kit2, startLine: 171, endLine: 199, model: 'number' },
  { variant: 'quantity-counter', exportName: 'QuantityCounter', source: kit2, startLine: 241, endLine: 274, model: 'number' },
  { variant: 'list-column-toggle', exportName: 'ListColumnToggle', source: kit2, startLine: 277, endLine: 301, model: 'layout' },
  { variant: 'follow-check-button', exportName: 'FollowCheckButton', source: kit2, startLine: 304, endLine: 322, model: 'boolean' },
  { variant: 'menu-dots-expand', exportName: 'MenuDotsExpand', source: kit2, startLine: 325, endLine: 347, model: 'selection' },
  { variant: 'compact-mode-switch', exportName: 'CompactModeSwitch', source: kit2, startLine: 350, endLine: 386, model: 'layout' },
]

export interface TxMotionControlProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'onSelect' | 'defaultValue'> {
  variant?: MotionControlVariant
  value?: MotionControlValue
  modelValue?: MotionControlValue
  defaultValue?: MotionControlValue
  onChange?: (value: MotionControlValue) => void
  onSelect?: (item: MotionControlItem) => void
  onItemsChange?: (items: MotionControlItem[]) => void
  onOpenChange?: (open: boolean) => void
  onCloseItem?: (item: MotionControlItem) => void
  onAddItem?: (item?: MotionControlItem) => void
  onAction?: (payload: { variant: MotionControlVariant, value: MotionControlValue | undefined, item?: MotionControlItem }) => void
  onNavigate?: (direction: 'back' | 'forward') => void
  onDownload?: () => void
  options?: MotionControlItem[]
  items?: MotionControlItem[]
  count?: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  size?: 'xs' | 'sm' | 'md' | 'lg'
  status?: MotionControlStatus
  progress?: number
  open?: boolean
  animated?: boolean
  label?: string
  tooltip?: string
  href?: string
  target?: '_self' | '_blank'
  newItem?: MotionControlItem
  maxItems?: number
  minItems?: number
  canBack?: boolean
  canForward?: boolean
  labels?: Partial<MotionControlLabels>
  renderItem?: (ctx: { item: MotionControlItem, active: boolean }) => ReactNode
  renderPanel?: (ctx: { item: MotionControlItem, active: boolean }) => ReactNode
  renderPreview?: () => ReactNode
  renderValue?: (ctx: { value: MotionControlValue, item?: MotionControlItem }) => ReactNode
}

const CONTROL_ICON_PATHS: Record<string, string> = {
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  external: 'M14 4h6v6M20 4 10 14M10 4H4v16h16v-6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'm6 6 12 12M18 6 6 18',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  back: 'm15 5-7 7 7 7',
  forward: 'm9 5 7 7-7 7',
  check: 'm5 12 4 4L19 6',
  bookmark: 'M6 4h12v16l-6-4-6 4Z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon: 'M19 14a8 8 0 0 1-9-9 8.5 8.5 0 1 0 9 9Z',
  grid: 'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z',
  list: 'M8 5h12M8 12h12M8 19h12M4 5h.01M4 12h.01M4 19h.01',
  stack: 'm12 3 9 5-9 5-9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  pip: 'M3 4h18v16H3ZM12 12h7v6h-7Z',
  help: 'M9 9a3 3 0 0 1 6 0c0 2-3 2-3 4m0 4h.01',
  info: 'M12 10v7m0-10h.01',
}

function ControlIcon({ name = 'arrow' }: { name?: string }) {
  return (
    <svg
      className="tx-motion-control__icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'dots'
        ? (
            <>
              <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
            </>
          )
        : (
            <>
              {name === 'sun' && <circle cx="12" cy="12" r="4" />}
              {(name === 'info' || name === 'help') && <circle cx="12" cy="12" r="9" />}
              <path d={CONTROL_ICON_PATHS[name] ?? CONTROL_ICON_PATHS.arrow} />
            </>
          )}
    </svg>
  )
}

export const TxMotionControl = forwardRef<HTMLDivElement, TxMotionControlProps>(
  (
    {
      variant = 'yui-category-select',
      value: valueProp,
      modelValue,
      defaultValue,
      onChange,
      onSelect,
      onItemsChange,
      onOpenChange,
      onCloseItem,
      onAddItem,
      onAction,
      onNavigate,
      onDownload,
      options = [],
      items = [],
      count,
      min = 0,
      max,
      step = 1,
      disabled = false,
      size = 'md',
      status = 'idle',
      progress = 0,
      open: openProp,
      animated = true,
      label = '',
      tooltip = '',
      href = '',
      target = '_self',
      newItem,
      maxItems,
      minItems = 0,
      canBack = true,
      canForward = true,
      labels: labelsProp,
      renderItem,
      renderPanel,
      renderPreview,
      renderValue,
      className,
      style,
      children,
      ...rest
    },
    ref,
  ) => {
    const rootRef = useRef<HTMLDivElement | null>(null)
    const activity = useMotionActivity(rootRef, animated)
    const motion = activity.active && !activity.reduced
    const labels = useMemo(() => ({ ...MOTION_CONTROL_DEFAULT_LABELS, ...labelsProp }), [labelsProp])
    const spring = useMemo(() => resolveMotionTransition({ stiffness: 320, damping: 22, mass: 1 }, !motion), [motion])

    const [internalValue, setInternalValue] = useState<MotionControlValue | undefined>(defaultValue)
    const [internalOpen, setInternalOpen] = useState(false)
    const [dotsPulse, setDotsPulse] = useState<0 | 1 | 2>(0)

    useEffect(() => {
      setInternalValue(defaultValue)
      setInternalOpen(false)
      setDotsPulse(0)
    }, [defaultValue, variant])

    const choices = options.length > 0 ? options : items
    const total = Math.max(
      1,
      Math.trunc(
        typeof count === 'number' && Number.isFinite(count)
          ? count
          : (['yui-segmented-step-bar', 'yui-progress-stepper'].includes(variant) ? 3 : 4),
      ),
    )

    const controlled = valueProp ?? modelValue
    const resolvedValue: MotionControlValue = (() => {
      if (controlled !== undefined)
        return controlled
      if (internalValue !== undefined)
        return internalValue
      if (['yui-save-pill', 'follow-check-button', 'pip-mode-icons', 'yui-light-dark-toggle'].includes(variant))
        return false
      if (variant === 'yui-plus-minus-toggle')
        return 'plus'
      if (['yui-perspective-layout', 'list-column-toggle', 'compact-mode-switch'].includes(variant))
        return 'grid'
      if (choices.length > 0)
        return choices.find(i => !i.disabled)?.value ?? ''
      return ['yui-stepper-dots', 'pagination-numbered-bubble', 'yui-progress-stepper'].includes(variant) ? 1 : min
    })()

    const expanded = openProp ?? internalOpen
    const setOpen = (next: boolean) => {
      if (disabled && next)
        return
      if (expanded === next)
        return
      setInternalOpen(next)
      onOpenChange?.(next)
    }

    const setValue = (next: MotionControlValue) => {
      if (disabled || resolvedValue === next)
        return
      setInternalValue(next)
      onChange?.(next)
    }

    const selectItem = (item: MotionControlItem) => {
      if (disabled || item.disabled)
        return
      setValue(item.value)
      onSelect?.(item)
    }

    const fireAction = (nextVal: MotionControlValue = resolvedValue, item?: MotionControlItem) => {
      if (!disabled)
        onAction?.({ variant, value: nextVal, item })
    }

    const isCounter = ['quantity-counter', 'simple-plus-minus-btn', 'yui-wheel-counter'].includes(variant)
    const numeric = typeof resolvedValue === 'number' && Number.isFinite(resolvedValue) ? resolvedValue : min
    const pages = Math.min(total, Math.max(1, Math.trunc(numeric)))
    const level = Math.min(total, Math.max(0, Math.trunc(numeric)))
    const percent = Math.min(100, Math.max(0, numeric))

    const changeCount = (dir: number) => {
      const inc = Number.isFinite(step) && step > 0 ? step : 1
      const next = Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min, Number((numeric + dir * inc).toPrecision(12))))
      setValue(next)
    }

    const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
      rest.onKeyDown?.(event)
      if (!isCounter || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key))
        return
      event.preventDefault()
      if (event.key === 'Home')
        setValue(min)
      else if (event.key === 'End' && max !== undefined)
        setValue(max)
      else if (event.key === 'ArrowUp')
        changeCount(1)
      else if (event.key === 'ArrowDown')
        changeCount(-1)
    }

    const selectedItem = choices.find(i => i.value === resolvedValue)
    const selectedText = selectedItem?.label ?? label
    const tabsVariant = ['yui-filter-tag-pill', 'yui-ab-tabs', 'yui-date-position', 'tab-bar', 'compact-mode-switch'].includes(variant)
    const tabChoices: MotionControlItem[] = variant === 'compact-mode-switch' && choices.length === 0
      ? [{ value: 'grid', label: labels.grid, icon: 'grid' }, { value: 'list', label: labels.list, icon: 'list' }]
      : choices

    const steps: MotionControlItem[] = choices.length > 0
      ? choices
      : Array.from({ length: total }, (_, idx) => ({ value: idx + 1, label: String(idx + 1) }))
    const activeStep = Math.max(0, steps.findIndex(s => s.value === resolvedValue))
    const lineScale = steps.length <= 1 ? 0 : activeStep / (steps.length - 1)
    const layout = String(resolvedValue)
    const layoutLabel = layout === 'stack' ? labels.stack : layout === 'list' ? labels.list : labels.grid
    const toggleText = variant === 'yui-save-pill'
      ? (resolvedValue ? labels.saved : labels.save)
      : (resolvedValue ? labels.following : labels.follow)
    const downloadText = ({
      idle: labels.download,
      loading: labels.downloading,
      success: labels.downloaded,
      error: labels.downloadError,
    })[status]

    const closeTab = (item: MotionControlItem) => {
      if (disabled || item.disabled || items.length <= minItems)
        return
      const nextItems = items.filter(t => t.value !== item.value)
      onCloseItem?.(item)
      onItemsChange?.(nextItems)
      if (resolvedValue === item.value && nextItems.length > 0)
        setValue(nextItems[0]!.value)
    }

    const addTab = () => {
      if (disabled || (maxItems !== undefined && items.length >= maxItems))
        return
      if (newItem && !items.some(t => t.value === newItem.value)) {
        const nextItems = [...items, newItem]
        onItemsChange?.(nextItems)
        setValue(newItem.value)
        onAddItem?.(newItem)
      }
      else {
        onAddItem?.()
      }
    }

    const renderMenuItems = (menuItems: MotionControlItem[], contextMode: boolean) =>
      menuItems.map(item =>
        contextMode
          ? (
              <TxContextMenuItem
                key={item.value}
                disabled={disabled || item.disabled}
                danger={item.danger}
                onSelect={() => {
                  selectItem(item)
                  fireAction(item.value, item)
                }}
              >
                {item.label}
              </TxContextMenuItem>
            )
          : (
              <TxDropdownItem
                key={item.value}
                disabled={disabled || item.disabled}
                danger={item.danger}
                onSelect={() => {
                  selectItem(item)
                  fireAction(item.value, item)
                }}
              >
                {item.label}
              </TxDropdownItem>
            ),
      )

    return (
      <div
        {...rest}
        ref={mergeRefs(rootRef, ref)}
        className={cn(
          'tx-motion-control',
          `tx-motion-control--${variant}`,
          `tx-motion-control--${size}`,
          {
            'is-motion': motion,
            'is-disabled': disabled,
            'is-selected': Boolean(resolvedValue),
            'is-loading': status === 'loading',
            'has-panels': Boolean(renderPanel),
            'is-dots-a': dotsPulse === 1,
            'is-dots-b': dotsPulse === 2,
          },
          className,
        )}
        style={cssVars({ '--tx-mc-duration': `${spring.duration}ms`, '--tx-mc-ease': spring.easing }, style)}
        data-variant={variant}
        onKeyDown={handleKeyDown}
      >
        {variant === 'yui-category-select' && (
          <TxSelect
            value={typeof resolvedValue === 'boolean' ? '' : resolvedValue}
            options={choices.map(c => ({ value: c.value, label: c.label, disabled: c.disabled }))}
            disabled={disabled}
            placeholder={label || labels.choose}
            aria-label={label || labels.choose}
            emptyText={labels.choose}
            onChange={(next: TxSelectModelValue) => {
              if (Array.isArray(next))
                return
              const item = choices.find(c => c.value === next)
              if (item)
                selectItem(item)
            }}
          />
        )}

        {variant === 'frequency-selector' && (
          <div
            className={cn('tx-motion-control__frequency', { 'is-expanded': expanded })}
            onKeyDown={e => e.key === 'Escape' && setOpen(false)}
          >
            <span className="tx-motion-control__frequency-label">{label || labels.frequency}</span>
            {expanded
              ? (
                  <div className="tx-motion-control__frequency-options">
                    <TxTabs
                      value={String(resolvedValue)}
                      placement="top"
                      borderless
                      contentPadding={0}
                      indicatorVariant="pill"
                      onChange={(name) => {
                        const found = choices.find(c => String(c.value) === name)
                        if (found)
                          selectItem(found)
                      }}
                    >
                      {choices.map(item => (
                        <TxTabItem key={item.value} name={String(item.value)} label={item.label} disabled={disabled || item.disabled} />
                      ))}
                    </TxTabs>
                    <button
                      type="button"
                      className="tx-motion-control__button tx-motion-control__icon-button"
                      disabled={disabled}
                      aria-label={labels.confirm}
                      onClick={() => {
                        setOpen(false)
                        fireAction()
                      }}
                    >
                      <ControlIcon name="check" />
                    </button>
                  </div>
                )
              : (
                  <button
                    type="button"
                    className="tx-motion-control__button tx-motion-control__frequency-trigger"
                    disabled={disabled}
                    aria-expanded={expanded}
                    aria-label={`${label || labels.frequency}: ${selectedText}`}
                    onClick={() => setOpen(true)}
                  >
                    <span>{selectedText || labels.choose}</span>
                    <ControlIcon name="down" />
                  </button>
                )}
          </div>
        )}

        {tabsVariant && (
          <TxTabs
            value={String(resolvedValue)}
            placement="top"
            borderless
            contentPadding={0}
            showIndicator={variant !== 'tab-bar'}
            indicatorVariant="pill"
            onChange={(name) => {
              const found = tabChoices.find(c => String(c.value) === name)
              if (found)
                selectItem(found)
            }}
          >
            {tabChoices.map(item => (
              <TxTabItem
                key={item.value}
                name={String(item.value)}
                disabled={disabled || item.disabled}
                aria-label={item.label}
                icon={item.icon ? (variant === 'compact-mode-switch' ? <ControlIcon name={item.icon} /> : <span aria-hidden="true">{item.icon}</span>) : undefined}
                label={renderItem
                  ? renderItem({ item, active: item.value === resolvedValue })
                  : <span className={cn('tx-motion-control__tab-label', { 'is-current': item.value === resolvedValue || !item.icon })}>{item.label}</span>}
              >
                {renderPanel?.({ item, active: item.value === resolvedValue })}
              </TxTabItem>
            ))}
          </TxTabs>
        )}

        {variant === 'yui-multi-tab-close' && (
          <div className="tx-motion-control__close-tabs">
            <TxTabs
              value={String(resolvedValue)}
              placement="top"
              borderless
              contentPadding={0}
              indicatorVariant="pill"
              onChange={(name) => {
                const found = items.find(c => String(c.value) === name)
                if (found)
                  selectItem(found)
              }}
            >
              {items.map(item => (
                <TxTabItem key={item.value} name={String(item.value)} label={item.label} disabled={disabled || item.disabled}>
                  {renderPanel?.({ item, active: item.value === resolvedValue })}
                </TxTabItem>
              ))}
            </TxTabs>
            <div className="tx-motion-control__tab-actions" aria-label={labels.close}>
              <div className="tx-motion-control__close-list">
                {items.filter(e => e.closable !== false).map(item => (
                  <button
                    key={item.value}
                    type="button"
                    className="tx-motion-control__button tx-motion-control__close-button"
                    disabled={disabled || item.disabled || items.length <= minItems}
                    aria-label={`${labels.close} ${item.label}`}
                    onClick={() => closeTab(item)}
                  >
                    <span>{item.label}</span>
                    <ControlIcon name="close" />
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="tx-motion-control__button tx-motion-control__icon-button"
                disabled={disabled || (maxItems !== undefined && items.length >= maxItems)}
                aria-label={labels.add}
                onClick={addTab}
              >
                <ControlIcon name="plus" />
              </button>
            </div>
          </div>
        )}

        {variant === 'yui-context-menu' && (
          <TxContextMenu
            open={expanded}
            onOpenChange={setOpen}
            disabled={disabled}
            width={180}
            menu={renderMenuItems(items, true)}
          >
            <button type="button" className="tx-motion-control__button" disabled={disabled} onClick={() => setOpen(!expanded)}>
              {label || labels.actions}
              <ControlIcon name="down" />
            </button>
          </TxContextMenu>
        )}

        {(variant === 'yui-submenu-flyout' || variant === 'menu-dots-expand') && (
          <TxDropdownMenu
            open={expanded}
            onOpenChange={setOpen}
            placement={variant === 'yui-submenu-flyout' ? 'right-start' : 'bottom-start'}
            minWidth={160}
            disabled={disabled}
            reference={(
              <button
                type="button"
                className={cn('tx-motion-control__button', { 'tx-motion-control__icon-button': variant === 'menu-dots-expand' })}
                disabled={disabled}
                aria-label={label || labels.actions}
                aria-haspopup="menu"
                aria-expanded={expanded}
                onClick={() => {
                  if (!disabled && motion && variant === 'menu-dots-expand')
                    setDotsPulse(p => (p === 1 ? 2 : 1))
                }}
              >
                {variant === 'yui-submenu-flyout' && <span>{label || labels.details}</span>}
                <ControlIcon name={variant === 'menu-dots-expand' ? 'dots' : 'forward'} />
              </button>
            )}
          >
            {renderMenuItems(items, false)}
          </TxDropdownMenu>
        )}

        {variant === 'yui-hover-link' && (
          <TxTooltip open={expanded} onOpenChange={setOpen} content={tooltip || href} disabled={disabled}>
            {href && !disabled
              ? (
                  <a
                    className="tx-motion-control__button tx-motion-control__link"
                    href={href}
                    target={target}
                    rel={target === '_blank' ? 'noopener noreferrer' : undefined}
                    onClick={() => fireAction()}
                  >
                    {children ?? (label || labels.link)}
                    <ControlIcon name="external" />
                  </a>
                )
              : (
                  <button type="button" className="tx-motion-control__button tx-motion-control__link" disabled={disabled} onClick={() => fireAction()}>
                    {children ?? (label || labels.link)}
                    <ControlIcon name="external" />
                  </button>
                )}
          </TxTooltip>
        )}

        {(variant === 'question-tooltip' || variant === 'yui-glance-preview') && (
          <TxTooltip
            open={expanded}
            onOpenChange={setOpen}
            disabled={disabled}
            content={renderPreview
              ? renderPreview()
              : (
                  <>
                    {variant === 'yui-glance-preview' && <span className="tx-motion-control__status-dot" aria-hidden="true" />}
                    {tooltip || label || (variant === 'question-tooltip' ? labels.help : labels.preview)}
                  </>
                )}
          >
            <button
              type="button"
              className="tx-motion-control__button tx-motion-control__icon-button tx-motion-control__hint"
              disabled={disabled}
              aria-label={label || (variant === 'question-tooltip' ? labels.help : labels.preview)}
              onClick={() => fireAction()}
            >
              <ControlIcon name={variant === 'question-tooltip' ? 'help' : 'info'} />
            </button>
          </TxTooltip>
        )}

        {variant === 'yui-magnetic-icon-btn' && (
          <button type="button" className="tx-motion-control__button tx-motion-control__magnetic" disabled={disabled} onClick={() => fireAction()}>
            {children ?? (label || labels.action)}
            <ControlIcon name="arrow" />
          </button>
        )}

        {variant === 'yui-morph-action-pill' && (
          <button type="button" className="tx-motion-control__button tx-motion-control__morph-action" disabled={disabled} onClick={() => fireAction()}>
            {children ?? (label || labels.action)}
            <span className="tx-motion-control__launch">
              <ControlIcon name="arrow" />
              {labels.launch}
            </span>
          </button>
        )}

        {variant === 'yui-plus-minus-toggle' && (
          <div className="tx-motion-control__plus-minus" role="group" aria-label={label || labels.control}>
            {(['plus', 'minus'] as const).map(sign => (
              <button
                key={sign}
                type="button"
                className={cn('tx-motion-control__button tx-motion-control__square', { 'is-active': resolvedValue === sign })}
                disabled={disabled}
                aria-label={sign === 'plus' ? labels.increase : labels.decrease}
                aria-pressed={resolvedValue === sign}
                onClick={() => {
                  setValue(sign)
                  fireAction(sign)
                }}
              >
                <ControlIcon name={sign} />
              </button>
            ))}
          </div>
        )}

        {variant === 'yui-light-dark-toggle' && (
          <button
            type="button"
            className={cn('tx-motion-control__button tx-motion-control__theme-toggle', { 'is-dark': Boolean(resolvedValue) })}
            disabled={disabled}
            aria-pressed={Boolean(resolvedValue)}
            aria-label={resolvedValue ? labels.dark : labels.light}
            onClick={() => {
              const next = !resolvedValue
              setValue(next)
              fireAction(next)
            }}
          >
            <span className="tx-motion-control__theme-icon">
              <ControlIcon name={resolvedValue ? 'moon' : 'sun'} />
            </span>
          </button>
        )}

        {variant === 'yui-progress-stepper' && (
          <div className="tx-motion-control__stepper">
            <div className="tx-motion-control__step-track" role="group" aria-label={label || labels.progress}>
              <span className="tx-motion-control__step-fill" style={{ scale: `${lineScale} 1` }} />
              {steps.map((item, idx) => (
                <button
                  key={item.value}
                  type="button"
                  className={cn('tx-motion-control__step-node', { 'is-done': idx <= activeStep, 'is-current': item.value === resolvedValue })}
                  disabled={disabled || item.disabled}
                  aria-current={item.value === resolvedValue ? 'step' : undefined}
                  aria-label={item.label}
                  onClick={() => selectItem(item)}
                >
                  {renderItem ? renderItem({ item, active: item.value === resolvedValue }) : idx + 1}
                </button>
              ))}
            </div>
            <output className="tx-motion-control__readout">
              {`${labels.progress} ${activeStep + 1} / ${steps.length}`}
            </output>
          </div>
        )}

        {(variant === 'yui-segmented-arc-meter' || variant === 'yui-segmented-step-bar') && (
          <button
            type="button"
            className={cn('tx-motion-control__meter', { 'is-horizontal': variant === 'yui-segmented-step-bar' })}
            disabled={disabled}
            aria-label={`${label || labels.progress}: ${level} / ${total}`}
            onClick={() => setValue(level >= total ? 1 : level + 1)}
          >
            {Array.from({ length: total }, (_, idx) => (
              <span key={idx + 1} className={cn('tx-motion-control__segment', { 'is-filled': idx + 1 <= level })} />
            ))}
            {variant === 'yui-segmented-arc-meter' && <output>{`${Math.round((level / total) * 100)}%`}</output>}
          </button>
        )}

        {variant === 'radial-progress-ring' && (
          <button
            type="button"
            className="tx-motion-control__radial"
            disabled={disabled}
            aria-label={`${label || labels.progress}: ${percent}%`}
            onClick={() => {
              const inc = Number.isFinite(step) && step > 0 ? step : 1
              setValue(percent >= 100 ? 0 : Math.min(100, percent + inc))
            }}
          >
            <svg viewBox="0 0 36 36" aria-hidden="true">
              <circle className="tx-motion-control__ring-track" cx="18" cy="18" r="14" />
              <circle className="tx-motion-control__ring-fill" cx="18" cy="18" r="14" pathLength={100} strokeDasharray="100" strokeDashoffset={100 - percent} />
            </svg>
            <span>{`${percent}%`}</span>
          </button>
        )}

        {(variant === 'yui-stepper-dots' || variant === 'pagination-numbered-bubble') && (
          <TxPagination
            className="tx-motion-control__pagination"
            currentPage={pages}
            totalPages={total}
            ariaLabel={label || labels.page}
            prevLabel={labels.back}
            nextLabel={labels.forward}
            onPageChange={page => setValue(page)}
          />
        )}

        {variant === 'back-forward-nav' && (
          <div className="tx-motion-control__navigation" role="group" aria-label={label || labels.control}>
            <button type="button" className="tx-motion-control__button tx-motion-control__square" disabled={disabled || !canBack} aria-label={labels.back} onClick={() => onNavigate?.('back')}>
              <ControlIcon name="back" />
            </button>
            <button type="button" className="tx-motion-control__button tx-motion-control__square" disabled={disabled || !canForward} aria-label={labels.forward} onClick={() => onNavigate?.('forward')}>
              <ControlIcon name="forward" />
            </button>
          </div>
        )}

        {isCounter && (
          <div
            className={cn('tx-motion-control__counter', {
              'is-wheel': variant === 'yui-wheel-counter',
              'is-simple': variant === 'simple-plus-minus-btn',
            })}
            role="group"
            aria-label={label || labels.control}
          >
            {variant !== 'yui-wheel-counter' && (
              <button
                type="button"
                className="tx-motion-control__button tx-motion-control__counter-button"
                disabled={disabled || numeric <= min}
                aria-label={labels.decrease}
                onClick={() => changeCount(-1)}
              >
                <ControlIcon name="minus" />
              </button>
            )}
            {variant !== 'simple-plus-minus-btn' && (
              <output className="tx-motion-control__number" aria-live="polite">{numeric}</output>
            )}
            {variant === 'yui-wheel-counter'
              ? (
                  <div className="tx-motion-control__wheel-buttons">
                    <button
                      type="button"
                      className="tx-motion-control__button"
                      disabled={disabled || (max !== undefined && numeric >= max)}
                      aria-label={labels.increase}
                      onClick={() => changeCount(1)}
                    >
                      <ControlIcon name="up" />
                    </button>
                    <button
                      type="button"
                      className="tx-motion-control__button"
                      disabled={disabled || numeric <= min}
                      aria-label={labels.decrease}
                      onClick={() => changeCount(-1)}
                    >
                      <ControlIcon name="down" />
                    </button>
                  </div>
                )
              : (
                  <button
                    type="button"
                    className="tx-motion-control__button tx-motion-control__counter-button"
                    disabled={disabled || (max !== undefined && numeric >= max)}
                    aria-label={labels.increase}
                    onClick={() => changeCount(1)}
                  >
                    <ControlIcon name="plus" />
                  </button>
                )}
          </div>
        )}

        {(variant === 'yui-perspective-layout' || variant === 'list-column-toggle') && (
          <button
            type="button"
            className="tx-motion-control__button tx-motion-control__layout-toggle"
            disabled={disabled}
            aria-label={label || layoutLabel}
            onClick={() => {
              const next = layout === 'grid' ? (variant === 'yui-perspective-layout' ? 'stack' : 'list') : 'grid'
              setValue(next)
              fireAction(next)
            }}
          >
            <ControlIcon name={layout} />
            <span>{layoutLabel}</span>
          </button>
        )}

        {(variant === 'yui-save-pill' || variant === 'follow-check-button') && (
          <button
            type="button"
            className={cn('tx-motion-control__button tx-motion-control__state-pill', { 'is-active': Boolean(resolvedValue) })}
            disabled={disabled}
            aria-pressed={Boolean(resolvedValue)}
            onClick={() => {
              const next = !resolvedValue
              setValue(next)
              fireAction(next)
            }}
          >
            <ControlIcon name={resolvedValue ? 'check' : (variant === 'yui-save-pill' ? 'bookmark' : 'plus')} />
            <span>{toggleText}</span>
          </button>
        )}

        {variant === 'pip-mode-icons' && (
          <button
            type="button"
            className={cn('tx-motion-control__button tx-motion-control__pip', { 'is-pip': Boolean(resolvedValue) })}
            disabled={disabled}
            aria-label={label || (resolvedValue ? labels.pipOff : labels.pip)}
            aria-pressed={Boolean(resolvedValue)}
            onClick={() => {
              const next = !resolvedValue
              setValue(next)
              fireAction(next)
            }}
          >
            <ControlIcon name="stack" />
            {Boolean(resolvedValue) && <span className="tx-motion-control__pip-window" />}
          </button>
        )}

        {variant === 'yui-download-icons' && (
          <div className="tx-motion-control__downloads" data-status={status}>
            <button
              type="button"
              className="tx-motion-control__button tx-motion-control__square"
              disabled={disabled || status === 'loading'}
              aria-label={downloadText}
              onClick={() => !disabled && status !== 'loading' && onDownload?.()}
            >
              <span className="tx-motion-control__download-arrow">
                <ControlIcon name="download" />
              </span>
            </button>
            <button
              type="button"
              className={cn('tx-motion-control__button tx-motion-control__square', { 'is-active': status === 'success' })}
              disabled={disabled || status === 'loading'}
              aria-label={downloadText}
              onClick={() => !disabled && status !== 'loading' && onDownload?.()}
            >
              <ControlIcon name={status === 'success' ? 'check' : 'download'} />
            </button>
            <span className="tx-motion-control__download-status" role="status" aria-live="polite">
              {downloadText}
              {status === 'loading' && ` ${Math.round(Math.max(0, Math.min(100, progress)))}%`}
            </span>
          </div>
        )}

        {renderValue?.({ value: resolvedValue, item: selectedItem })}
      </div>
    )
  },
)
