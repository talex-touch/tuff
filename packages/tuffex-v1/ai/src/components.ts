import type { TxSurface } from '@talex-touch/tuffex-v1-machines'
import type { PropType } from 'vue'
import type {
  TxV1ChatRole,
  TxV1ChatStatus,
  TxV1ThinkingStatus,
  TxV1ToolCallStatus,
} from './helpers.js'
import { compactAttrs, createTxId, resolveSurface } from '@talex-touch/tuffex-v1-machines'
import { TxBadge, TxButton, useTxSurface } from '@talex-touch/tuffex-v1-vue'
import { defineComponent, h, ref } from 'vue'
import {
  formatDurationMs,
  formatToolPayload,
  resolveChatRoleTone,
  resolveComposerKeyAction,
  resolveToolStatusTone,
} from './helpers.js'

// ---------------------------------------------------------------------------
// TxV1ChatMessage
// ---------------------------------------------------------------------------
export const TxV1ChatMessage = defineComponent({
  name: 'TxV1ChatMessage',
  props: {
    role: {
      type: String as PropType<TxV1ChatRole>,
      default: 'assistant',
    },
    author: {
      type: String,
      default: undefined,
    },
    timestamp: {
      type: String,
      default: undefined,
    },
    status: {
      type: String as PropType<TxV1ChatStatus>,
      default: 'complete',
    },
    model: {
      type: String,
      default: undefined,
    },
    tokens: {
      type: Number,
      default: undefined,
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
  },
  setup(props, { slots }) {
    const surfaceConfig = useTxSurface()

    return () => {
      const resolvedSurface = resolveSurface(props.surface, 'content', surfaceConfig.value, 'solid')
      const isStreaming = props.status === 'streaming'
      const label = props.author ?? (
        props.role === 'user'
          ? 'You'
          : props.role === 'assistant'
            ? 'Assistant'
            : props.role === 'tool'
              ? 'Tool'
              : 'System'
      )

      return h(
        'article',
        compactAttrs({
          'data-tx-component': 'chat-message',
          'data-tx-part': 'root',
          'data-tx-squircle': '',
          'data-role': props.role,
          'data-status': props.status,
          'data-surface': resolvedSurface,
          'aria-busy': isStreaming ? 'true' : undefined,
        }),
        [
          h('header', { 'data-tx-part': 'header' }, [
            h('div', { 'data-tx-part': 'author' }, [
              h(
                TxBadge,
                {
                  tone: resolveChatRoleTone(props.role),
                  variant: 'soft',
                  size: 'xs',
                  dot: isStreaming,
                },
                () => props.role,
              ),
              h('span', { 'data-tx-part': 'name' }, label),
              props.model
                ? h(TxBadge, { tone: 'neutral', variant: 'outline', size: 'xs' }, () => props.model)
                : null,
            ]),
            props.timestamp || props.tokens !== undefined
              ? h('div', { 'data-tx-part': 'timestamp' }, [
                  props.tokens !== undefined ? h('span', `${props.tokens} tok`) : null,
                  props.timestamp ? h('time', props.timestamp) : null,
                ])
              : null,
          ]),
          h(
            'div',
            compactAttrs({
              'data-tx-part': 'body',
              'aria-live': isStreaming ? 'polite' : undefined,
            }),
            [
              slots.default?.(),
              isStreaming ? h('span', { 'data-tx-part': 'cursor', 'aria-hidden': 'true' }) : null,
            ],
          ),
          slots.footer ? h('footer', { 'data-tx-part': 'footer' }, slots.footer()) : null,
        ],
      )
    }
  },
})

// ---------------------------------------------------------------------------
// TxV1ToolCallCard
// ---------------------------------------------------------------------------
export const TxV1ToolCallCard = defineComponent({
  name: 'TxV1ToolCallCard',
  props: {
    id: {
      type: String,
      default: undefined,
    },
    name: {
      type: String,
      required: true,
    },
    callId: {
      type: String,
      default: undefined,
    },
    status: {
      type: String as PropType<TxV1ToolCallStatus>,
      default: 'pending',
    },
    durationMs: {
      type: Number,
      default: undefined,
    },
    input: {
      type: [Object, Array, String, Number, Boolean] as PropType<Record<string, unknown> | readonly unknown[] | string | number | boolean | null>,
      default: undefined,
    },
    output: {
      type: [Object, Array, String, Number, Boolean] as PropType<Record<string, unknown> | readonly unknown[] | string | number | boolean | null>,
      default: undefined,
    },
    error: {
      type: String,
      default: undefined,
    },
    expanded: {
      type: Boolean as PropType<boolean | undefined>,
      default: undefined,
    },
    defaultExpanded: {
      type: Boolean,
      default: false,
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
  },
  emits: ['update:expanded', 'toggle'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('tool-call', props.id)
    const innerExpanded = ref(props.defaultExpanded)

    const toggle = () => {
      const current = props.expanded !== undefined ? props.expanded : innerExpanded.value
      const next = !current
      innerExpanded.value = next
      emit('update:expanded', next)
      emit('toggle', next)
    }

    return () => {
      const isExpanded = props.expanded !== undefined ? props.expanded : innerExpanded.value
      const resolvedSurface = resolveSurface(props.surface, 'content', surfaceConfig.value, 'solid')
      const panelId = `${props.id ?? generatedId}-details`
      const durationText = formatDurationMs(props.durationMs)
      const formattedInput = formatToolPayload(props.input)
      const formattedOutput = formatToolPayload(props.output)

      return h(
        'section',
        compactAttrs({
          'data-tx-component': 'tool-call-card',
          'data-tx-part': 'root',
          'data-tx-squircle': '',
          'data-status': props.status,
          'data-state': isExpanded ? 'open' : 'closed',
          'data-surface': resolvedSurface,
        }),
        [
          h(
            'button',
            {
              ...compactAttrs({
                'type': 'button',
                'data-tx-part': 'trigger',
                'aria-expanded': isExpanded ? 'true' : 'false',
                'aria-controls': panelId,
              }),
              onClick: toggle,
            },
            [
              h('span', { 'data-tx-part': 'name' }, props.name),
              props.callId ? h('code', { 'data-tx-part': 'call-id' }, props.callId) : null,
              h('span', { 'data-tx-part': 'meta' }, [
                durationText ? h('span', { 'data-tx-part': 'duration' }, durationText) : null,
                h(
                  TxBadge,
                  {
                    tone: resolveToolStatusTone(props.status),
                    variant: 'soft',
                    size: 'xs',
                    dot: props.status === 'running',
                  },
                  () => props.status,
                ),
                h('span', { 'data-tx-part': 'chevron', 'aria-hidden': 'true' }, isExpanded ? '▾' : '▸'),
              ]),
            ],
          ),
          h(
            'div',
            compactAttrs({
              'id': panelId,
              'data-tx-part': 'details',
              'hidden': !isExpanded || undefined,
            }),
            [
              formattedInput
                ? h('div', { 'data-tx-part': 'section' }, [
                    h('div', { 'data-tx-part': 'section-label' }, 'Input'),
                    h('pre', { 'data-tx-part': 'payload' }, h('code', formattedInput)),
                  ])
                : null,
              formattedOutput
                ? h('div', { 'data-tx-part': 'section' }, [
                    h('div', { 'data-tx-part': 'section-label' }, 'Output'),
                    h('pre', { 'data-tx-part': 'payload' }, h('code', formattedOutput)),
                  ])
                : null,
              props.error
                ? h('div', { 'data-tx-part': 'error', 'role': 'alert' }, props.error)
                : null,
              slots.default?.(),
            ],
          ),
        ],
      )
    }
  },
})

// ---------------------------------------------------------------------------
// TxV1ThinkingBlock
// ---------------------------------------------------------------------------
export const TxV1ThinkingBlock = defineComponent({
  name: 'TxV1ThinkingBlock',
  props: {
    id: {
      type: String,
      default: undefined,
    },
    title: {
      type: String,
      default: 'Reasoning',
    },
    status: {
      type: String as PropType<TxV1ThinkingStatus>,
      default: 'done',
    },
    durationMs: {
      type: Number,
      default: undefined,
    },
    steps: {
      type: Array as PropType<readonly string[]>,
      default: () => [],
    },
    expanded: {
      type: Boolean as PropType<boolean | undefined>,
      default: undefined,
    },
    defaultExpanded: {
      type: Boolean,
      default: false,
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
  },
  emits: ['update:expanded', 'toggle'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('thinking', props.id)
    const innerExpanded = ref(props.defaultExpanded)

    const toggle = () => {
      const current = props.expanded !== undefined ? props.expanded : innerExpanded.value
      const next = !current
      innerExpanded.value = next
      emit('update:expanded', next)
      emit('toggle', next)
    }

    return () => {
      const isExpanded = props.expanded !== undefined ? props.expanded : innerExpanded.value
      const isThinking = props.status === 'thinking'
      const resolvedSurface = resolveSurface(props.surface, 'content', surfaceConfig.value, 'recessed')
      const contentId = `${props.id ?? generatedId}-content`
      const durationText = formatDurationMs(props.durationMs)

      return h(
        'section',
        compactAttrs({
          'data-tx-component': 'thinking-block',
          'data-tx-part': 'root',
          'data-tx-squircle': '',
          'data-status': props.status,
          'data-state': isExpanded ? 'open' : 'closed',
          'data-surface': resolvedSurface,
          'aria-busy': isThinking ? 'true' : undefined,
        }),
        [
          h(
            'button',
            {
              ...compactAttrs({
                'type': 'button',
                'data-tx-part': 'trigger',
                'aria-expanded': isExpanded ? 'true' : 'false',
                'aria-controls': contentId,
              }),
              onClick: toggle,
            },
            [
              h('span', { 'data-tx-part': 'indicator', 'aria-hidden': 'true' }),
              h('span', { 'data-tx-part': 'title' }, props.title),
              props.steps.length > 0
                ? h(TxBadge, { tone: 'neutral', variant: 'outline', size: 'xs' }, () => `${props.steps.length} steps`)
                : null,
              durationText ? h('span', { 'data-tx-part': 'duration' }, durationText) : null,
              h('span', { 'data-tx-part': 'chevron', 'aria-hidden': 'true' }, isExpanded ? '▾' : '▸'),
            ],
          ),
          h(
            'div',
            compactAttrs({
              'id': contentId,
              'data-tx-part': 'content',
              'hidden': !isExpanded || undefined,
            }),
            [
              props.steps.length > 0
                ? h(
                    'ol',
                    { 'data-tx-part': 'steps' },
                    props.steps.map((step, index) => h('li', { key: `${index}-${step}` }, step)),
                  )
                : null,
              slots.default?.(),
            ],
          ),
        ],
      )
    }
  },
})

// ---------------------------------------------------------------------------
// TxV1AiComposer
// ---------------------------------------------------------------------------
export const TxV1AiComposer = defineComponent({
  name: 'TxV1AiComposer',
  props: {
    id: {
      type: String,
      default: undefined,
    },
    modelValue: {
      type: String,
      default: undefined,
    },
    defaultValue: {
      type: String,
      default: '',
    },
    placeholder: {
      type: String,
      default: 'Ask anything…',
    },
    rows: {
      type: Number,
      default: 2,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    streaming: {
      type: Boolean,
      default: false,
    },
    maxLength: {
      type: Number,
      default: undefined,
    },
    submitOnEnter: {
      type: Boolean,
      default: true,
    },
    submitLabel: {
      type: String,
      default: 'Send',
    },
    stopLabel: {
      type: String,
      default: 'Stop',
    },
    ariaLabel: {
      type: String,
      default: 'AI prompt composer',
    },
    surface: {
      type: String as PropType<TxSurface>,
      default: undefined,
    },
  },
  emits: ['update:modelValue', 'submit', 'stop'],
  setup(props, { emit, slots }) {
    const surfaceConfig = useTxSurface()
    const generatedId = createTxId('ai-composer', props.id)
    const innerValue = ref(props.defaultValue)

    const getCurrent = () => (props.modelValue !== undefined ? props.modelValue : innerValue.value)

    const setCurrent = (next: string) => {
      innerValue.value = next
      emit('update:modelValue', next)
    }

    const triggerSubmit = () => {
      const trimmed = getCurrent().trim()
      if (!trimmed || props.disabled || props.streaming)
        return
      emit('submit', trimmed)
      if (props.modelValue === undefined)
        innerValue.value = ''
    }

    return () => {
      const current = getCurrent()
      const resolvedSurface = resolveSurface(props.surface, 'content', surfaceConfig.value, 'solid')
      const canSubmit = !props.disabled && !props.streaming && current.trim().length > 0

      return h(
        'form',
        {
          ...compactAttrs({
            'data-tx-component': 'ai-composer',
            'data-tx-part': 'root',
            'data-tx-squircle': '',
            'data-surface': resolvedSurface,
            'data-streaming': props.streaming ? 'true' : undefined,
            'data-disabled': props.disabled ? 'true' : undefined,
          }),
          onSubmit: (event: Event) => {
            event.preventDefault()
            triggerSubmit()
          },
        },
        [
          h('textarea', {
            ...compactAttrs({
              'id': props.id ?? generatedId,
              'data-tx-part': 'textarea',
              'rows': props.rows,
              'placeholder': props.placeholder,
              'disabled': props.disabled || undefined,
              'maxlength': props.maxLength,
              'aria-label': props.ariaLabel,
            }),
            value: current,
            onInput: (event: Event) => {
              setCurrent((event.target as HTMLTextAreaElement).value)
            },
            onKeydown: (event: KeyboardEvent) => {
              const action = resolveComposerKeyAction({
                key: event.key,
                shiftKey: event.shiftKey,
                isComposing: event.isComposing,
                submitOnEnter: props.submitOnEnter,
                streaming: props.streaming,
                disabled: props.disabled,
                text: current,
              })
              if (action === 'submit') {
                event.preventDefault()
                triggerSubmit()
              }
              else if (action === 'stop') {
                event.preventDefault()
                emit('stop')
              }
            },
          }),
          h('div', { 'data-tx-part': 'toolbar' }, [
            h('div', { 'data-tx-part': 'tools' }, [
              slots.tools?.(),
              props.maxLength !== undefined
                ? h('span', { 'data-tx-part': 'counter' }, `${current.length} / ${props.maxLength}`)
                : null,
            ]),
            h('div', { 'data-tx-part': 'actions' }, [
              props.streaming
                ? h(
                    TxButton,
                    {
                      type: 'button',
                      variant: 'soft',
                      tone: 'danger',
                      size: 'sm',
                      onClick: () => emit('stop'),
                    },
                    () => props.stopLabel,
                  )
                : h(
                    TxButton,
                    {
                      type: 'submit',
                      variant: 'solid',
                      tone: 'primary',
                      size: 'sm',
                      disabled: !canSubmit,
                    },
                    () => props.submitLabel,
                  ),
            ]),
          ]),
        ],
      )
    }
  },
})
