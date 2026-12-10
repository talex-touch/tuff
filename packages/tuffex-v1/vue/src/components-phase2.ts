import type {
  AccordionItemSpec,
  BreadcrumbItemSpec,
  RadioItemSpec,
  StandardSchemaV1,
  TxAvatarStatus,
  TxCheckboxState,
  TxDrawerPlacement,
  TxSize,
  TxSkeletonShape,
  TxSpace,
  TxSurface,
  TxTextareaResize,
  TxTone,
  TxValidationState,
  TxVariant,
} from '@talex-touch/tuffex-v1-machines'
import type { PropType } from 'vue'
import {
  applyPinInputChar,
  connectAccordion,
  connectAlert,
  connectAppShell,
  connectAvatar,
  connectBadge,
  connectBreadcrumb,
  connectCheckbox,
  connectDivider,
  connectDrawer,
  connectForm,
  connectPinInput,
  connectPopover,
  connectProgress,
  connectRadioGroup,
  connectSkeleton,
  connectSlider,
  connectSpinner,
  connectTag,
  connectTextarea,
  connectTooltip,
  createTxId,
  focusDialogContainer,
  getDeepActiveElement,
  handleAccordionKeyDown,
  handleCheckboxKeyDown,
  handleDrawerKeyDown,
  handlePinInputKeyDown,
  handlePopoverKeyDown,
  handleRadioGroupKeyDown,
  handleSliderKeyDown,
  handleTooltipKeyDown,
  toggleAccordionValue,
  trapDialogTabKey,
  validateStandardSchema,
} from '@talex-touch/tuffex-v1-machines'
import { defineComponent, h, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useTxFieldContext, useTxSurface } from './context.js'

// ---------------------------------------------------------------------------
// TxTextarea
// ---------------------------------------------------------------------------
export const TxTextarea = defineComponent({
  name: 'TxTextarea',
  props: {
    id: { type: String, default: undefined },
    name: { type: String, default: undefined },
    modelValue: { type: String, default: '' },
    size: { type: String as PropType<TxSize>, default: undefined },
    rows: { type: Number, default: 3 },
    resize: { type: String as PropType<TxTextareaResize>, default: undefined },
    validation: { type: String as PropType<TxValidationState>, default: undefined },
    disabled: { type: Boolean, default: false },
    readonly: { type: Boolean, default: false },
    required: { type: Boolean, default: false },
    placeholder: { type: String, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'input'],
  setup(props, { emit }) {
    const fieldCtx = useTxFieldContext()
    return () => {
      const api = connectTextarea({
        id: props.id ?? fieldCtx?.value.controlId,
        name: props.name,
        size: props.size,
        rows: props.rows,
        resize: props.resize,
        validation: props.validation ?? fieldCtx?.value.validation,
        disabled: props.disabled,
        readonly: props.readonly,
        required: props.required,
        placeholder: props.placeholder,
        describedBy: fieldCtx?.value.describedBy,
        ariaLabel: props.ariaLabel,
      })
      return h('div', api.rootProps, [
        h('textarea', {
          ...api.controlProps,
          value: props.modelValue,
          onInput: (event: Event) => {
            const next = (event.target as HTMLTextAreaElement).value
            emit('update:modelValue', next)
            emit('input', next)
          },
        }),
      ])
    }
  },
})

// ---------------------------------------------------------------------------
// TxCheckbox
// ---------------------------------------------------------------------------
export const TxCheckbox = defineComponent({
  name: 'TxCheckbox',
  props: {
    id: { type: String, default: undefined },
    modelValue: { type: [Boolean, String] as PropType<TxCheckboxState>, default: undefined },
    defaultChecked: { type: [Boolean, String] as PropType<TxCheckboxState>, default: false },
    disabled: { type: Boolean, default: false },
    required: { type: Boolean, default: false },
    size: { type: String as PropType<TxSize>, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    const fieldCtx = useTxFieldContext()
    const innerChecked = ref<TxCheckboxState>(props.defaultChecked)
    const getCurrent = (): TxCheckboxState => (props.modelValue !== undefined ? props.modelValue : innerChecked.value)
    const commit = (next: boolean) => {
      innerChecked.value = next
      emit('update:modelValue', next)
      emit('change', next)
    }

    return () => {
      const current = getCurrent()
      const api = connectCheckbox({
        id: props.id ?? fieldCtx?.value.controlId,
        checked: current,
        disabled: props.disabled,
        required: props.required,
        size: props.size,
        ariaLabel: props.ariaLabel,
        describedBy: fieldCtx?.value.describedBy,
      })
      return h('span', api.rootProps, [
        h(
          'button',
          {
            ...api.controlProps,
            onClick: () => {
              if (!props.disabled)
                commit(current === 'indeterminate' ? true : !current)
            },
            onKeydown: (event: KeyboardEvent) => {
              const res = handleCheckboxKeyDown(event.key, { checked: current, disabled: props.disabled })
              if (res.toggled) {
                event.preventDefault()
                commit(res.nextChecked)
              }
            },
          },
          h('span', api.indicatorProps, api.state === 'checked' ? '✓' : api.state === 'indeterminate' ? '−' : ''),
        ),
        slots.default ? h('span', { 'data-tx-part': 'label' }, slots.default()) : null,
      ])
    }
  },
})

// ---------------------------------------------------------------------------
// TxRadioGroup
// ---------------------------------------------------------------------------
export const TxRadioGroup = defineComponent({
  name: 'TxRadioGroup',
  props: {
    id: { type: String, default: undefined },
    items: { type: Array as PropType<readonly RadioItemSpec[]>, required: true },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: undefined },
    orientation: { type: String as PropType<'horizontal' | 'vertical'>, default: 'vertical' },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const generatedId = createTxId('radiogroup', props.id)
    const innerValue = ref(props.defaultValue ?? props.items.find(i => !i.disabled)?.value ?? '')
    const itemRefs = new Map<string, HTMLButtonElement>()
    let latestSelected = ''

    const select = (next: string, moveFocus = false) => {
      if (props.disabled)
        return
      const prev = latestSelected
      innerValue.value = next
      emit('update:modelValue', next)
      emit('change', next)
      if (moveFocus) {
        void nextTick(() => {
          if (latestSelected && (latestSelected !== prev || latestSelected === next))
            itemRefs.get(latestSelected)?.focus()
        })
      }
    }

    return () => {
      const current = props.modelValue !== undefined ? props.modelValue : innerValue.value
      const api = connectRadioGroup({
        id: props.id ?? generatedId,
        items: props.items,
        value: current,
        orientation: props.orientation,
        disabled: props.disabled,
        ariaLabel: props.ariaLabel,
      })
      latestSelected = api.selectedValue

      return h(
        'div',
        {
          ...api.rootProps,
          onKeydown: (event: KeyboardEvent) => {
            const next = handleRadioGroupKeyDown(event.key, props.items, api.selectedValue, props.disabled)
            if (next) {
              event.preventDefault()
              select(next, true)
            }
          },
        },
        props.items.map(item =>
          h(
            'button',
            {
              ...api.getItemProps(item),
              key: item.value,
              ref: (el: unknown) => {
                if (el)
                  itemRefs.set(item.value, el as HTMLButtonElement)
                else
                  itemRefs.delete(item.value)
              },
              onClick: () => {
                if (!item.disabled && !props.disabled)
                  select(item.value)
              },
            },
            [
              h('span', { 'data-tx-part': 'indicator', 'aria-hidden': 'true' }),
              h('span', { 'data-tx-part': 'label' }, item.label),
            ],
          ),
        ),
      )
    }
  },
})

// ---------------------------------------------------------------------------
// TxSlider
// ---------------------------------------------------------------------------
export const TxSlider = defineComponent({
  name: 'TxSlider',
  props: {
    id: { type: String, default: undefined },
    modelValue: { type: Number, default: undefined },
    defaultValue: { type: Number, default: 0 },
    min: { type: Number, default: 0 },
    max: { type: Number, default: 100 },
    step: { type: Number, default: 1 },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const fieldCtx = useTxFieldContext()
    const innerValue = ref(props.defaultValue)

    return () => {
      const current = props.modelValue !== undefined ? props.modelValue : innerValue.value
      const api = connectSlider({
        id: props.id ?? fieldCtx?.value.controlId,
        value: current,
        min: props.min,
        max: props.max,
        step: props.step,
        disabled: props.disabled,
        ariaLabel: props.ariaLabel,
        describedBy: fieldCtx?.value.describedBy,
      })

      return h('div', api.rootProps, [
        h('div', api.trackProps, [
          h('div', { ...api.rangeProps, style: { width: `${api.percent}%` } }),
          h('div', {
            ...api.thumbProps,
            style: { insetInlineStart: `${api.percent}%` },
            onKeydown: (event: KeyboardEvent) => {
              const res = handleSliderKeyDown(event.key, {
                value: api.value,
                min: api.min,
                max: api.max,
                step: api.step,
                disabled: props.disabled,
              })
              if (res.handled) {
                event.preventDefault()
                innerValue.value = res.nextValue
                emit('update:modelValue', res.nextValue)
                emit('change', res.nextValue)
              }
            },
          }),
        ]),
      ])
    }
  },
})

// ---------------------------------------------------------------------------
// TxPinInput
// ---------------------------------------------------------------------------
export const TxPinInput = defineComponent({
  name: 'TxPinInput',
  props: {
    id: { type: String, default: undefined },
    length: { type: Number, default: 6 },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: '' },
    mask: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change', 'complete'],
  setup(props, { emit }) {
    const generatedId = createTxId('pin', props.id)
    const innerValue = ref(props.defaultValue)
    const cellRefs: Array<HTMLInputElement | null> = []

    return () => {
      const current = props.modelValue !== undefined ? props.modelValue : innerValue.value
      const api = connectPinInput({
        id: props.id ?? generatedId,
        length: props.length,
        value: current,
        mask: props.mask,
        disabled: props.disabled,
        ariaLabel: props.ariaLabel,
      })

      return h(
        'div',
        api.rootProps,
        api.cells.map((cellVal, idx) =>
          h('input', {
            ...api.getCellProps(idx),
            key: idx,
            value: cellVal,
            ref: (el: unknown) => {
              cellRefs[idx] = (el as HTMLInputElement | null) ?? null
            },
            onInput: (event: Event) => {
              const res = applyPinInputChar(current, idx, (event.target as HTMLInputElement).value, api.length)
              innerValue.value = res.nextValue
              emit('update:modelValue', res.nextValue)
              emit('change', res.nextValue)
              if (res.completed)
                emit('complete', res.nextValue)
              void nextTick(() => cellRefs[res.nextFocusIndex]?.focus())
            },
            onKeydown: (event: KeyboardEvent) => {
              const res = handlePinInputKeyDown(event.key, idx, current, api.length, props.disabled)
              if (res.handled) {
                event.preventDefault()
                if (res.nextValue !== undefined) {
                  innerValue.value = res.nextValue
                  emit('update:modelValue', res.nextValue)
                  emit('change', res.nextValue)
                }
                if (res.nextFocusIndex !== undefined)
                  void nextTick(() => cellRefs[res.nextFocusIndex!]?.focus())
              }
            },
          }),
        ),
      )
    }
  },
})

// ---------------------------------------------------------------------------
// TxForm
// ---------------------------------------------------------------------------
export const TxForm = defineComponent({
  name: 'TxForm',
  props: {
    id: { type: String, default: undefined },
    schema: { type: Object as PropType<StandardSchemaV1<unknown, unknown>>, default: undefined },
    values: { type: Object as PropType<Record<string, unknown>>, default: undefined },
    disabled: { type: Boolean, default: false },
  },
  emits: ['submit', 'validationError'],
  setup(props, { emit, slots }) {
    return () => {
      const api = connectForm({ id: props.id, disabled: props.disabled })
      return h(
        'form',
        {
          ...api.rootProps,
          onSubmit: async (event: Event) => {
            event.preventDefault()
            if (props.disabled)
              return
            if (props.schema) {
              const res = await validateStandardSchema(props.schema, props.values)
              if (res.ok)
                emit('submit', res.value)
              else
                emit('validationError', res.fieldErrors)
            }
            else {
              emit('submit', props.values)
            }
          },
        },
        slots.default?.(),
      )
    }
  },
})

// ---------------------------------------------------------------------------
// Display & Feedback: Badge, Tag, Alert, Progress, Spinner, Skeleton, Avatar, Divider, AppShell
// ---------------------------------------------------------------------------
export const TxBadge = defineComponent({
  name: 'TxBadge',
  props: {
    tone: { type: String as PropType<TxTone>, default: undefined },
    variant: { type: String as PropType<Extract<TxVariant, 'solid' | 'soft' | 'outline'>>, default: undefined },
    size: { type: String as PropType<Extract<TxSize, 'xs' | 'sm' | 'md'>>, default: undefined },
    dot: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    return () => {
      const api = connectBadge(props)
      return h('span', api.rootProps, [
        props.dot ? h('span', api.dotProps) : null,
        slots.default?.(),
      ])
    }
  },
})

export const TxTag = defineComponent({
  name: 'TxTag',
  props: {
    tone: { type: String as PropType<TxTone>, default: undefined },
    variant: { type: String as PropType<Extract<TxVariant, 'solid' | 'soft' | 'outline'>>, default: undefined },
    size: { type: String as PropType<Extract<TxSize, 'xs' | 'sm' | 'md'>>, default: undefined },
    removable: { type: Boolean, default: false },
    removeLabel: { type: String, default: undefined },
  },
  emits: ['remove'],
  setup(props, { emit, slots }) {
    return () => {
      const api = connectTag(props)
      return h('span', api.rootProps, [
        h('span', { 'data-tx-part': 'label' }, slots.default?.()),
        props.removable
          ? h('button', { ...api.closeProps, onClick: () => emit('remove') }, '×')
          : null,
      ])
    }
  },
})

export const TxAlert = defineComponent({
  name: 'TxAlert',
  props: {
    tone: { type: String as PropType<TxTone>, default: undefined },
    title: { type: String, default: undefined },
    description: { type: String, default: undefined },
    dismissible: { type: Boolean, default: false },
    dismissLabel: { type: String, default: undefined },
  },
  emits: ['dismiss'],
  setup(props, { emit, slots }) {
    return () => {
      const api = connectAlert(props)
      return h('div', api.rootProps, [
        h('div', [
          props.title ? h('p', api.titleProps, props.title) : null,
          props.description ? h('p', api.descriptionProps, props.description) : null,
          slots.default?.(),
        ]),
        props.dismissible
          ? h('button', { ...api.closeProps, onClick: () => emit('dismiss') }, '×')
          : null,
      ])
    }
  },
})

export const TxProgress = defineComponent({
  name: 'TxProgress',
  props: {
    value: { type: Number, default: 0 },
    max: { type: Number, default: 100 },
    indeterminate: { type: Boolean, default: false },
    tone: { type: String as PropType<TxTone>, default: undefined },
    size: { type: String as PropType<Extract<TxSize, 'xs' | 'sm' | 'md'>>, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  setup(props) {
    return () => {
      const api = connectProgress(props)
      return h('div', api.rootProps, [
        h('div', api.trackProps, [
          h('div', {
            ...api.indicatorProps,
            style: api.percent !== undefined ? { width: `${api.percent}%` } : { width: '40%' },
          }),
        ]),
      ])
    }
  },
})

export const TxSpinner = defineComponent({
  name: 'TxSpinner',
  props: {
    size: { type: String as PropType<TxSize>, default: undefined },
    tone: { type: String as PropType<TxTone>, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  setup(props) {
    return () => {
      const api = connectSpinner(props)
      return h('span', api.rootProps, [h('span', api.ringProps)])
    }
  },
})

export const TxSkeleton = defineComponent({
  name: 'TxSkeleton',
  props: {
    shape: { type: String as PropType<TxSkeletonShape>, default: undefined },
  },
  setup(props) {
    return () => h('span', connectSkeleton({ shape: props.shape }).rootProps)
  },
})

export const TxAvatar = defineComponent({
  name: 'TxAvatar',
  props: {
    name: { type: String, default: undefined },
    src: { type: String, default: undefined },
    alt: { type: String, default: undefined },
    size: { type: String as PropType<TxSize>, default: undefined },
    status: { type: String as PropType<TxAvatarStatus>, default: undefined },
  },
  setup(props) {
    const imgError = ref(false)
    watch(() => props.src, () => {
      imgError.value = false
    })
    return () => {
      const api = connectAvatar(props)
      return h('span', api.rootProps, [
        props.src && !imgError.value
          ? h('img', {
              ...api.imageProps,
              onError: () => {
                imgError.value = true
              },
            })
          : h('span', api.fallbackProps, api.initials),
        props.status ? h('span', api.statusProps) : null,
      ])
    }
  },
})

export const TxDivider = defineComponent({
  name: 'TxDivider',
  props: {
    orientation: { type: String as PropType<'horizontal' | 'vertical'>, default: undefined },
    spacing: { type: String as PropType<TxSpace>, default: undefined },
  },
  setup(props) {
    return () => h('div', connectDivider(props).rootProps)
  },
})

export const TxAppShell = defineComponent({
  name: 'TxAppShell',
  props: {
    sidebarCollapsed: { type: Boolean, default: false },
    sidebarLabel: { type: String, default: undefined },
    asideLabel: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    return () => {
      const api = connectAppShell({
        sidebarCollapsed: props.sidebarCollapsed,
        hasAside: Boolean(slots.aside),
        sidebarLabel: props.sidebarLabel,
        asideLabel: props.asideLabel,
      })
      return h('div', api.rootProps, [
        slots.header ? h('header', api.headerProps, slots.header()) : null,
        slots.sidebar ? h('nav', api.sidebarProps, slots.sidebar()) : null,
        h('main', api.mainProps, slots.default?.()),
        slots.aside ? h('aside', api.asideProps, slots.aside()) : null,
      ])
    }
  },
})

// ---------------------------------------------------------------------------
// Navigation & Overlays: Accordion, Breadcrumb, Drawer, Popover, Tooltip
// ---------------------------------------------------------------------------
export const TxAccordion = defineComponent({
  name: 'TxAccordion',
  props: {
    id: { type: String, default: undefined },
    items: { type: Array as PropType<readonly AccordionItemSpec[]>, required: true },
    modelValue: { type: Array as PropType<readonly string[]>, default: undefined },
    defaultValue: { type: Array as PropType<readonly string[]>, default: () => [] },
    multiple: { type: Boolean, default: false },
    collapsible: { type: Boolean, default: true },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const generatedId = createTxId('accordion', props.id)
    const innerValue = ref<string[]>([...props.defaultValue])
    const triggerRefs = new Map<string, HTMLButtonElement>()

    return () => {
      const current = props.modelValue ?? innerValue.value
      const api = connectAccordion({
        id: props.id ?? generatedId,
        items: props.items,
        value: current,
        multiple: props.multiple,
        collapsible: props.collapsible,
      })
      return h(
        'div',
        api.rootProps,
        props.items.map(item =>
          h('div', { ...api.getItemProps(item), key: item.value }, [
            h(
              'button',
              {
                ...api.getTriggerProps(item),
                ref: (el: unknown) => {
                  if (el)
                    triggerRefs.set(item.value, el as HTMLButtonElement)
                  else
                    triggerRefs.delete(item.value)
                },
                onClick: () => {
                  if (item.disabled)
                    return
                  const next = toggleAccordionValue(current, item.value, {
                    multiple: props.multiple,
                    collapsible: props.collapsible,
                  })
                  innerValue.value = next
                  emit('update:modelValue', next)
                  emit('change', next)
                },
                onKeydown: (event: KeyboardEvent) => {
                  const target = handleAccordionKeyDown(event.key, props.items, item.value)
                  if (target) {
                    event.preventDefault()
                    triggerRefs.get(target)?.focus()
                  }
                },
              },
              item.title,
            ),
            h('div', api.getContentProps(item), item.content ?? undefined),
          ]),
        ),
      )
    }
  },
})

export const TxBreadcrumb = defineComponent({
  name: 'TxBreadcrumb',
  props: {
    items: { type: Array as PropType<readonly BreadcrumbItemSpec[]>, required: true },
    separator: { type: String, default: '/' },
    ariaLabel: { type: String, default: undefined },
  },
  setup(props) {
    return () => {
      const api = connectBreadcrumb({ items: props.items, ariaLabel: props.ariaLabel })
      return h('nav', api.rootProps, [
        h(
          'ol',
          api.listProps,
          props.items.map((item, idx) =>
            h('li', { ...api.getItemProps(idx), key: item.value ?? item.label }, [
              idx < props.items.length - 1 && item.href
                ? h('a', api.getLinkProps(item, idx), item.label)
                : h('span', api.getLinkProps(item, idx), item.label),
              idx < props.items.length - 1 ? h('span', api.separatorProps, props.separator) : null,
            ]),
          ),
        ),
      ])
    }
  },
})

export const TxDrawer = defineComponent({
  name: 'TxDrawer',
  props: {
    id: { type: String, default: undefined },
    open: { type: Boolean, default: false },
    placement: { type: String as PropType<TxDrawerPlacement>, default: 'right' },
    title: { type: String, default: undefined },
    description: { type: String, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
  },
  emits: ['update:open', 'close'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('drawer', props.id)
    const panelRef = ref<HTMLElement | null>(null)
    let previouslyFocused: HTMLElement | null = null

    const close = () => {
      emit('update:open', false)
      emit('close')
    }

    const restoreFocus = () => {
      const target = previouslyFocused
      previouslyFocused = null
      if (target && target.isConnected)
        target.focus()
    }

    watch(
      () => props.open,
      (isOpen, wasOpen) => {
        if (isOpen && !wasOpen) {
          const active = getDeepActiveElement(globalThis.document)
          previouslyFocused = active instanceof globalThis.HTMLElement ? active : null
          void nextTick(() => focusDialogContainer(panelRef.value))
        }
        else if (!isOpen && wasOpen) {
          void nextTick(restoreFocus)
        }
      },
      { immediate: true },
    )

    onBeforeUnmount(() => {
      if (props.open)
        restoreFocus()
    })

    return () => {
      const api = connectDrawer(
        {
          id: props.id ?? generatedId,
          open: props.open,
          placement: props.placement,
          surface: props.surface,
          hasTitle: Boolean(props.title),
          hasDescription: Boolean(props.description),
        },
        surfaceConfig.value,
      )
      return h('div', api.rootProps, props.open
        ? [
            h(
              'div',
              {
                ...api.backdropProps,
                onClick: (event: MouseEvent) => {
                  if (event.target === event.currentTarget)
                    close()
                },
                onKeydown: (event: KeyboardEvent) => {
                  if (handleDrawerKeyDown(event.key, props.open).shouldClose) {
                    event.preventDefault()
                    close()
                    return
                  }
                  const domRoot = (panelRef.value?.getRootNode?.() ?? globalThis.document) as Document | ShadowRoot | null
                  trapDialogTabKey(event, panelRef.value, getDeepActiveElement(domRoot))
                },
              },
              [
                h(
                  'div',
                  {
                    ...api.panelProps,
                    ref: (el: unknown) => {
                      panelRef.value = (el as HTMLElement | null) ?? null
                    },
                  },
                  [
                    props.title ? h('h2', api.titleProps, props.title) : null,
                    props.description ? h('p', api.descriptionProps, props.description) : null,
                    slots.default?.(),
                  ],
                ),
              ],
            ),
          ]
        : [])
    }
  },
})

export const TxPopover = defineComponent({
  name: 'TxPopover',
  props: {
    id: { type: String, default: undefined },
    open: { type: Boolean, default: undefined },
    defaultOpen: { type: Boolean, default: false },
    triggerLabel: { type: String, default: 'Open' },
    surface: { type: String as PropType<TxSurface>, default: undefined },
    disabled: { type: Boolean, default: false },
  },
  emits: ['update:open'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('popover', props.id)
    const innerOpen = ref(props.defaultOpen)

    const setOpen = (next: boolean) => {
      innerOpen.value = next
      emit('update:open', next)
    }

    return () => {
      const isOpen = props.open !== undefined ? props.open : innerOpen.value
      const api = connectPopover(
        {
          id: props.id ?? generatedId,
          open: isOpen,
          surface: props.surface,
          disabled: props.disabled,
        },
        surfaceConfig.value,
      )
      return h(
        'div',
        {
          ...api.rootProps,
          onKeydown: (event: KeyboardEvent) => {
            if (handlePopoverKeyDown(event.key, isOpen).shouldClose) {
              event.preventDefault()
              setOpen(false)
            }
          },
        },
        [
          h(
            'button',
            {
              ...api.triggerProps,
              onClick: () => {
                if (!props.disabled)
                  setOpen(!isOpen)
              },
            },
            slots.trigger ? slots.trigger() : props.triggerLabel,
          ),
          h('div', api.contentProps, slots.default?.()),
        ],
      )
    }
  },
})

export const TxTooltip = defineComponent({
  name: 'TxTooltip',
  props: {
    id: { type: String, default: undefined },
    content: { type: String, required: true },
    open: { type: Boolean, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
  },
  setup(props, { slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('tooltip', props.id)
    const innerOpen = ref(false)

    return () => {
      const isOpen = props.open !== undefined ? props.open : innerOpen.value
      const api = connectTooltip(
        {
          id: props.id ?? generatedId,
          open: isOpen,
          surface: props.surface,
        },
        surfaceConfig.value,
      )
      return h(
        'span',
        {
          ...api.rootProps,
          onMouseenter: () => {
            innerOpen.value = true
          },
          onMouseleave: () => {
            innerOpen.value = false
          },
          onFocusin: () => {
            innerOpen.value = true
          },
          onFocusout: () => {
            innerOpen.value = false
          },
          onKeydown: (event: KeyboardEvent) => {
            if (handleTooltipKeyDown(event.key, isOpen).shouldClose) {
              event.preventDefault()
              innerOpen.value = false
            }
          },
        },
        [
          h('span', api.triggerProps, slots.default?.()),
          h('span', api.contentProps, props.content),
        ],
      )
    }
  },
})
