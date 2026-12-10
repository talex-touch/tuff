import type {
  SelectOptionSpec,
  TabItemSpec,
  TxFieldLayout,
  TxSize,
  TxSpace,
  TxSurface,
  TxTone,
  TxValidationState,
  TxVariant,
} from '@talex-touch/tuffex-v1-machines'
import type { PropType } from 'vue'
import {
  connectButton,
  connectCard,
  connectDialog,
  connectEmptyState,
  connectField,
  connectGrid,
  connectHeading,
  connectInput,
  connectPage,
  connectPageHeader,
  connectSection,
  connectSelect,
  connectStack,
  connectSwitch,
  connectTabs,
  connectText,
  createTxId,
  focusDialogContainer,
  handleDialogKeyDown,
  handleSelectKeyDown,
  handleSwitchKeyDown,
  handleTabsKeyDown,
  trapDialogTabKey,
} from '@talex-touch/tuffex-v1-machines'
import { computed, defineComponent, h, nextTick, onBeforeUnmount, provide, ref, watch } from 'vue'
import { TX_FIELD_KEY, useTxFieldContext, useTxSurface } from './context.js'

export const TxButton = defineComponent({
  name: 'TxButton',
  props: {
    variant: { type: String as PropType<TxVariant>, default: 'solid' },
    tone: { type: String as PropType<TxTone>, default: 'neutral' },
    size: { type: String as PropType<TxSize>, default: 'md' },
    type: { type: String as PropType<'button' | 'submit' | 'reset'>, default: 'button' },
    disabled: { type: Boolean, default: false },
    loading: { type: Boolean, default: false },
    block: { type: Boolean, default: false },
    ariaLabel: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    return () => {
      const api = connectButton(props)
      return h('button', api.rootProps, slots.default?.())
    }
  },
})

export const TxCard = defineComponent({
  name: 'TxCard',
  props: {
    surface: { type: String as PropType<TxSurface>, default: undefined },
    padding: { type: String as PropType<TxSpace>, default: 'lg' },
    interactive: { type: Boolean, default: false },
    as: { type: String, default: 'div' },
  },
  setup(props, { slots }) {
    const surfaceConfig = useTxSurface()
    return () => {
      const api = connectCard(
        { surface: props.surface, padding: props.padding, interactive: props.interactive },
        surfaceConfig.value,
      )
      return h(props.as, api.rootProps, slots.default?.())
    }
  },
})

export const TxInput = defineComponent({
  name: 'TxInput',
  props: {
    id: { type: String, default: undefined },
    name: { type: String, default: undefined },
    type: { type: String, default: 'text' },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: '' },
    size: { type: String as PropType<TxSize>, default: 'md' },
    validation: { type: String as PropType<TxValidationState>, default: undefined },
    placeholder: { type: String, default: undefined },
    disabled: { type: Boolean, default: false },
    readonly: { type: Boolean, default: false },
    required: { type: Boolean, default: false },
    describedBy: { type: String, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'input', 'change'],
  setup(props, { emit }) {
    const fieldCtx = useTxFieldContext()
    const innerValue = ref(props.defaultValue)

    return () => {
      const currentValue = props.modelValue !== undefined ? props.modelValue : innerValue.value
      const api = connectInput({
        id: props.id ?? fieldCtx?.value.controlId,
        name: props.name,
        type: props.type,
        size: props.size,
        validation: props.validation ?? fieldCtx?.value.validation ?? 'default',
        placeholder: props.placeholder,
        disabled: props.disabled,
        readonly: props.readonly,
        required: props.required,
        describedBy: props.describedBy ?? fieldCtx?.value.describedBy,
        ariaLabel: props.ariaLabel,
      })

      return h('div', api.rootProps, [
        h('input', {
          ...api.controlProps,
          value: currentValue,
          onInput: (event: Event) => {
            const next = (event.target as HTMLInputElement).value
            innerValue.value = next
            emit('update:modelValue', next)
            emit('input', next)
          },
          onChange: (event: Event) => {
            const next = (event.target as HTMLInputElement).value
            emit('change', next)
          },
        }),
      ])
    }
  },
})

export const TxField = defineComponent({
  name: 'TxField',
  props: {
    id: { type: String, default: undefined },
    label: { type: String, default: undefined },
    hint: { type: String, default: undefined },
    error: { type: String, default: undefined },
    layout: { type: String as PropType<TxFieldLayout>, default: 'stacked' },
    validation: { type: String as PropType<TxValidationState>, default: undefined },
    required: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    const generatedId = createTxId('field', props.id)
    const api = computed(() =>
      connectField({
        id: props.id ?? generatedId,
        layout: props.layout,
        hasHint: Boolean(props.hint),
        error: props.error,
        validation: props.validation,
        required: props.required,
      }),
    )

    provide(
      TX_FIELD_KEY,
      computed(() => ({
        controlId: api.value.ids.controlId,
        validation: api.value.validation,
        describedBy: api.value.describedBy,
      })),
    )

    return () => {
      const current = api.value
      return h('div', current.rootProps, [
        props.label ? h('label', current.labelProps, props.label) : null,
        slots.default?.({
          controlId: current.ids.controlId,
          describedBy: current.describedBy,
          validation: current.validation,
        }),
        props.hint ? h('p', current.hintProps, props.hint) : null,
        props.error ? h('p', current.errorProps, props.error) : null,
      ])
    }
  },
})

export const TxSwitch = defineComponent({
  name: 'TxSwitch',
  props: {
    id: { type: String, default: undefined },
    modelValue: { type: Boolean as PropType<boolean | undefined>, default: undefined },
    defaultChecked: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    ariaLabel: { type: String, default: undefined },
    ariaLabelledBy: { type: String, default: undefined },
    describedBy: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const fieldCtx = useTxFieldContext()
    const innerChecked = ref(props.defaultChecked)

    const toggle = () => {
      if (props.disabled)
        return
      const current = props.modelValue !== undefined ? props.modelValue : innerChecked.value
      const next = !current
      innerChecked.value = next
      emit('update:modelValue', next)
      emit('change', next)
    }

    return () => {
      const current = props.modelValue !== undefined ? props.modelValue : innerChecked.value
      const api = connectSwitch({
        id: props.id ?? fieldCtx?.value.controlId,
        checked: current,
        disabled: props.disabled,
        ariaLabel: props.ariaLabel,
        ariaLabelledBy: props.ariaLabelledBy,
        describedBy: props.describedBy ?? fieldCtx?.value.describedBy,
      })

      return h(
        'button',
        {
          ...api.rootProps,
          onClick: toggle,
          onKeydown: (event: KeyboardEvent) => {
            const res = handleSwitchKeyDown(event.key, { checked: current, disabled: props.disabled })
            if (res.toggled) {
              event.preventDefault()
              innerChecked.value = res.nextChecked
              emit('update:modelValue', res.nextChecked)
              emit('change', res.nextChecked)
            }
          },
        },
        [h('span', api.thumbProps)],
      )
    }
  },
})

export const TxTabs = defineComponent({
  name: 'TxTabs',
  props: {
    id: { type: String, default: undefined },
    items: { type: Array as PropType<readonly TabItemSpec[]>, required: true },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: undefined },
    orientation: { type: String as PropType<'horizontal' | 'vertical'>, default: 'horizontal' },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit, slots }) {
    const generatedId = createTxId('tabs', props.id)
    const innerValue = ref(props.defaultValue ?? props.items.find(i => !i.disabled)?.value ?? '')
    const triggerRefs = new Map<string, HTMLButtonElement>()
    let latestActiveValue = ''

    const selectTab = (next: string, moveFocus = false) => {
      const previousActive = latestActiveValue
      innerValue.value = next
      emit('update:modelValue', next)
      emit('change', next)
      if (moveFocus) {
        void nextTick(() => {
          if (latestActiveValue && (latestActiveValue !== previousActive || latestActiveValue === next))
            triggerRefs.get(latestActiveValue)?.focus()
        })
      }
    }

    return () => {
      const currentValue = props.modelValue !== undefined ? props.modelValue : innerValue.value
      const api = connectTabs({
        id: props.id ?? generatedId,
        items: props.items,
        value: currentValue,
        orientation: props.orientation,
      })
      latestActiveValue = api.activeValue

      return h('div', api.rootProps, [
        h(
          'div',
          {
            ...api.listProps,
            onKeydown: (event: KeyboardEvent) => {
              const next = handleTabsKeyDown(event.key, props.items, api.activeValue, props.orientation)
              if (next) {
                event.preventDefault()
                selectTab(next, true)
              }
            },
          },
          props.items.map(item =>
            h(
              'button',
              {
                ...api.getTriggerProps(item),
                key: item.value,
                ref: (el: unknown) => {
                  if (el)
                    triggerRefs.set(item.value, el as HTMLButtonElement)
                  else
                    triggerRefs.delete(item.value)
                },
                onClick: () => {
                  if (!item.disabled)
                    selectTab(item.value)
                },
              },
              item.label,
            ),
          ),
        ),
        ...props.items.map((item) => {
          const panelSlot = slots[`panel-${item.value}`] ?? slots.panel
          return h(
            'div',
            {
              ...api.getPanelProps(item),
              key: `panel-${item.value}`,
            },
            panelSlot ? panelSlot({ item, active: item.value === api.activeValue }) : item.label,
          )
        }),
      ])
    }
  },
})

export const TxSelect = defineComponent({
  name: 'TxSelect',
  props: {
    id: { type: String, default: undefined },
    options: { type: Array as PropType<readonly SelectOptionSpec[]>, required: true },
    modelValue: { type: String, default: undefined },
    defaultValue: { type: String, default: undefined },
    placeholder: { type: String, default: 'Select...' },
    disabled: { type: Boolean, default: false },
    surface: { type: String as PropType<TxSurface>, default: undefined },
    ariaLabel: { type: String, default: undefined },
  },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('select', props.id)
    const innerValue = ref(props.defaultValue)
    const open = ref(false)
    const highlightedIndex = ref(-1)

    const choose = (val: string) => {
      innerValue.value = val
      open.value = false
      emit('update:modelValue', val)
      emit('change', val)
    }

    return () => {
      const currentValue = props.modelValue !== undefined ? props.modelValue : innerValue.value
      const api = connectSelect(
        {
          id: props.id ?? generatedId,
          options: props.options,
          value: currentValue,
          open: open.value,
          highlightedIndex: highlightedIndex.value,
          placeholder: props.placeholder,
          disabled: props.disabled,
          surface: props.surface,
          ariaLabel: props.ariaLabel,
        },
        surfaceConfig.value,
      )

      return h('div', api.rootProps, [
        h(
          'button',
          {
            ...api.triggerProps,
            onClick: () => {
              if (props.disabled)
                return
              open.value = !open.value
              if (open.value) {
                const idx = props.options.findIndex(o => o.value === currentValue && !o.disabled)
                highlightedIndex.value = idx >= 0 ? idx : props.options.findIndex(o => !o.disabled)
              }
            },
            onKeydown: (event: KeyboardEvent) => {
              const res = handleSelectKeyDown(
                event.key,
                {
                  open: open.value,
                  highlightedIndex: highlightedIndex.value,
                  value: currentValue,
                  disabled: props.disabled,
                },
                props.options,
              )
              if (res.handled) {
                event.preventDefault()
                open.value = res.open
                highlightedIndex.value = res.highlightedIndex
                if (res.selectedValue !== undefined)
                  choose(res.selectedValue)
              }
            },
          },
          api.displayLabel,
        ),
        h(
          'div',
          api.contentProps,
          props.options.map((opt, idx) =>
            h(
              'div',
              {
                ...api.getOptionProps(opt, idx),
                key: opt.value,
                onMouseenter: () => {
                  if (!opt.disabled)
                    highlightedIndex.value = idx
                },
                onClick: () => {
                  if (!opt.disabled)
                    choose(opt.value)
                },
              },
              opt.label,
            ),
          ),
        ),
      ])
    }
  },
})

export const TxDialog = defineComponent({
  name: 'TxDialog',
  props: {
    id: { type: String, default: undefined },
    open: { type: Boolean, default: false },
    title: { type: String, default: undefined },
    description: { type: String, default: undefined },
    surface: { type: String as PropType<TxSurface>, default: undefined },
  },
  emits: ['update:open', 'close'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('dialog', props.id)
    const panelRef = ref<HTMLElement | null>(null)
    let previouslyFocused: HTMLElement | null = null

    const restoreFocus = () => {
      const target = previouslyFocused
      previouslyFocused = null
      if (target && target.isConnected && typeof target.focus === 'function')
        target.focus()
    }

    watch(
      () => props.open,
      (isOpen, wasOpen) => {
        if (isOpen) {
          const doc = globalThis.document
          if (doc?.activeElement instanceof globalThis.HTMLElement)
            previouslyFocused = doc.activeElement
          void nextTick(() => {
            focusDialogContainer(panelRef.value)
          })
        }
        else if (wasOpen) {
          restoreFocus()
        }
      },
      { immediate: true },
    )

    onBeforeUnmount(() => {
      if (props.open)
        restoreFocus()
    })

    const close = () => {
      emit('update:open', false)
      emit('close')
    }

    return () => {
      const api = connectDialog(
        {
          id: props.id ?? generatedId,
          open: props.open,
          surface: props.surface,
          hasTitle: Boolean(props.title),
          hasDescription: Boolean(props.description),
        },
        surfaceConfig.value,
      )

      return h('div', api.rootProps, [
        props.open
          ? h(
              'div',
              {
                ...api.backdropProps,
                onClick: (event: MouseEvent) => {
                  if (event.target === event.currentTarget)
                    close()
                },
                onKeydown: (event: KeyboardEvent) => {
                  if (handleDialogKeyDown(event.key, props.open).shouldClose) {
                    event.preventDefault()
                    close()
                    return
                  }
                  trapDialogTabKey(event, panelRef.value, globalThis.document?.activeElement ?? null)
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
            )
          : null,
      ])
    }
  },
})

export const TxEmptyState = defineComponent({
  name: 'TxEmptyState',
  props: {
    title: { type: String, default: undefined },
    description: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    return () => {
      const api = connectEmptyState()
      return h('div', api.rootProps, [
        props.title ? h('h3', { 'data-tx-component': 'heading', 'data-level': '3' }, props.title) : null,
        props.description ? h('p', { 'data-tx-component': 'text', 'data-size': 'sm', 'data-tone': 'neutral' }, props.description) : null,
        slots.default?.(),
      ])
    }
  },
})

export const TxPage = defineComponent({
  name: 'TxPage',
  setup(_, { slots }) {
    return () => h('main', connectPage().rootProps, slots.default?.())
  },
})

export const TxPageHeader = defineComponent({
  name: 'TxPageHeader',
  setup(_, { slots }) {
    return () => h('header', connectPageHeader().rootProps, slots.default?.())
  },
})

export const TxSection = defineComponent({
  name: 'TxSection',
  setup(_, { slots }) {
    return () => h('section', connectSection().rootProps, slots.default?.())
  },
})

export const TxGrid = defineComponent({
  name: 'TxGrid',
  props: {
    cols: { type: Number, default: 1 },
    gap: { type: String as PropType<TxSpace>, default: 'md' },
  },
  setup(props, { slots }) {
    return () => {
      const api = connectGrid({ cols: props.cols, gap: props.gap })
      return h('div', { ...api.rootProps, style: { '--tx-grid-cols': String(api.cols) } }, slots.default?.())
    }
  },
})

export const TxStack = defineComponent({
  name: 'TxStack',
  props: {
    direction: { type: String as PropType<'vertical' | 'horizontal'>, default: 'vertical' },
    gap: { type: String as PropType<TxSpace>, default: 'md' },
  },
  setup(props, { slots }) {
    return () => h('div', connectStack({ direction: props.direction, gap: props.gap }).rootProps, slots.default?.())
  },
})

export const TxHeading = defineComponent({
  name: 'TxHeading',
  props: {
    level: { type: Number as PropType<1 | 2 | 3>, default: 2 },
  },
  setup(props, { slots }) {
    return () => {
      const api = connectHeading({ level: props.level })
      return h(`h${api.level}`, api.rootProps, slots.default?.())
    }
  },
})

export const TxText = defineComponent({
  name: 'TxText',
  props: {
    size: { type: String as PropType<'xs' | 'sm' | 'md'>, default: 'md' },
    tone: { type: String as PropType<TxTone>, default: undefined },
    as: { type: String, default: 'p' },
  },
  setup(props, { slots }) {
    return () => h(props.as, connectText({ size: props.size, tone: props.tone }).rootProps, slots.default?.())
  },
})
