import type { FineTuneValues, PromptBarCommand, PromptBarModel, PromptBarSource, TaskRowItem } from '../components/ai-ui'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as aiUi from '../components/ai-ui'
import {
  AI_UI_REACT_MANIFEST,
  autoInk,
  botAvatarPresets,
  formatElapsed,
  formatSize,
  MATRIX_LOADER_ERAS,
  MATRIX_LOADER_STATES,
  MIKO_DEFAULT_LABELS,
  ORB_PALETTES,
  ORB_STATE_PALETTES,
  ORB_STATES,
  parseToken,
  TxApprovalCard,
  TxAttachmentChip,
  TxAttachmentTray,
  TxBotAvatar,
  TxChainOfThought,
  TxChoiceCard,
  TxContextCards,
  TxContextChunk,
  TxContextIndicator,
  TxFineTuneCard,
  TxInlineCitation,
  TxInsightCards,
  TxInsightMetric,
  TxMatrixLoader,
  TxMessageActions,
  TxMiko,
  TxModeChip,
  TxPromptBar,
  TxReasoningDisclosure,
  TxRecommendationCard,
  TxSources,
  TxSuggestionChips,
  TxTaskRows,
  TxThinkingOrb,
  TxWorkingIndicator,
} from '../components/ai-ui'
import { resolvePalette } from '../components/ai-ui/thinking-orb/palettes'
import { DEFAULT_ORB_SIZE, DEFAULT_ORB_STATE, resolvePreset } from '../components/ai-ui/thinking-orb/presets'
import { cleanupAll, mount } from './render-helper'

function setReducedMotion(matches: boolean): () => void {
  const original = window.matchMedia
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? matches : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
  return () => {
    Object.defineProperty(window, 'matchMedia', { writable: true, value: original })
  }
}

function fireChange(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

afterEach(() => {
  cleanupAll()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('ai-ui manifest & companion exports', () => {
  it('lists all 22 modules with accurate exports and ready status', () => {
    const ids = Object.keys(AI_UI_REACT_MANIFEST)
    expect(ids).toHaveLength(22)
    for (const entry of Object.values(AI_UI_REACT_MANIFEST)) {
      expect(entry.status).toBe('ready')
      expect(entry.sampleTsx.length).toBeGreaterThan(5)
      for (const symbol of entry.exports)
        expect((aiUi as Record<string, unknown>)[symbol]).toBeDefined()
    }
    expect(botAvatarPresets.clover.label).toBe('Clover')
    expect(autoInk('#000000')).toBeTruthy()
    expect(ORB_STATES.length).toBe(9)
    expect(ORB_PALETTES.amber).toBeDefined()
    expect(MATRIX_LOADER_STATES.length).toBe(8)
    expect(MATRIX_LOADER_ERAS.length).toBe(5)
    expect(MIKO_DEFAULT_LABELS.working).toBe('执行中')
  })
})

describe('1. TxApprovalCard', () => {
  const questions = [
    {
      id: 'env',
      question: 'Target environment?',
      options: [
        { value: 'staging', label: 'Staging' },
        { value: 'prod', label: 'Production' },
      ],
    },
    {
      id: 'flags',
      question: 'Enable flags?',
      type: 'check' as const,
      options: [
        { value: 'trace', label: 'Tracing' },
        { value: 'metrics', label: 'Metrics' },
      ],
    },
  ]

  it('selects options, skips without recording, submits answers, and dismisses/reopens', () => {
    const onAnswer = vi.fn()
    const onSubmit = vi.fn()
    const onSkip = vi.fn()
    const onDismiss = vi.fn()
    const onReopen = vi.fn()

    const { container } = mount(
      <TxApprovalCard
        questions={questions}
        autoAdvance={false}
        skippable
        onAnswer={onAnswer}
        onSubmit={onSubmit}
        onSkip={onSkip}
        onDismiss={onDismiss}
        onReopen={onReopen}
      />,
    )

    expect(container.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Approval questions')
    const optionBtn = container.querySelector<HTMLButtonElement>('.tx-bui-approval-card__option')!
    act(() => {
      optionBtn.click()
    })
    expect(onAnswer).toHaveBeenCalledWith({ questionId: 'env', values: ['staging'], custom: '' })
    expect(optionBtn.getAttribute('aria-pressed')).toBe('true')

    const sendBtn = container.querySelector<HTMLButtonElement>('.tx-bui-approval-card__send')!
    expect(sendBtn.disabled).toBe(false)
    act(() => {
      sendBtn.click()
    })
    expect(container.textContent).toContain('Enable flags?')

    const skipBtn = container.querySelector<HTMLButtonElement>('.tx-bui-approval-card__skip')!
    act(() => {
      skipBtn.click()
    })
    expect(onSkip).toHaveBeenCalledWith({ questionId: 'flags', index: 1 })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Answers sent')

    const restartBtn = container.querySelector<HTMLButtonElement>('.tx-bui-approval-card__restart')!
    act(() => {
      restartBtn.click()
    })
    expect(container.textContent).toContain('Target environment?')

    const dismissBtn = container.querySelector<HTMLButtonElement>('.tx-bui-approval-card__dismiss')!
    act(() => {
      dismissBtn.click()
    })
    expect(onDismiss).toHaveBeenCalledTimes(1)

    const reopenBtn = container.querySelector<HTMLButtonElement>('.tx-bui-approval-card__reopen')!
    act(() => {
      reopenBtn.click()
    })
    expect(onReopen).toHaveBeenCalledTimes(1)
  })

  it('suppresses auto-advance under prefers-reduced-motion', () => {
    vi.useFakeTimers()
    const restore = setReducedMotion(true)
    try {
      const { container } = mount(<TxApprovalCard questions={questions} autoAdvance autoAdvanceDelay={200} />)
      const optionBtn = container.querySelector<HTMLButtonElement>('.tx-bui-approval-card__option')!
      act(() => {
        optionBtn.click()
      })
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(container.textContent).toContain('Target environment?')
    }
    finally {
      restore()
    }
  })
})

describe('2. TxAttachmentTray & TxAttachmentChip', () => {
  it('formats sizes, renders image thumbs and file chips, and emits remove/cancel/open', () => {
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(2048)).toBe('2.0 KB')

    const onRemove = vi.fn()
    const onCancel = vi.fn()
    const onOpen = vi.fn()
    const { container } = mount(
      <TxAttachmentTray
        removable
        attachments={[
          { kind: 'image', id: 'img-1', url: 'https://example.com/a.png', name: 'chart.png' },
          { kind: 'file', id: 'file-1', name: 'report.pdf', size: 15360 },
          { kind: 'file', id: 'file-2', name: 'upload.csv', uploading: true, progress: 0.5 },
        ]}
        onRemove={onRemove}
        onCancel={onCancel}
        onOpen={onOpen}
      />,
    )

    expect(container.querySelectorAll('.tx-attachment-tray__cell')).toHaveLength(1)
    expect(container.querySelectorAll('.tx-attachment-chip')).toHaveLength(2)

    const chipBody = container.querySelector<HTMLButtonElement>('.tx-attachment-chip__body')!
    act(() => {
      chipBody.click()
    })
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'file-1', name: 'report.pdf' }))

    const actions = container.querySelectorAll<HTMLButtonElement>('.tx-attachment-chip__action')
    act(() => {
      actions[0]!.click()
    })
    expect(onRemove).toHaveBeenCalledWith('file-1')
    act(() => {
      actions[1]!.click()
    })
    expect(onCancel).toHaveBeenCalledWith('file-2')

    const standalone = mount(
      <TxAttachmentChip attachment={{ kind: 'file', id: 'solo', name: 'notes.md', size: 1024 }} />,
    )
    expect(standalone.container.textContent).toContain('notes.md')
    expect(standalone.container.textContent).toContain('1.0 KB')
  })
})

describe('3. TxBotAvatar', () => {
  it('renders canvas with accessible role, data attributes, and handles click', () => {
    const onClick = vi.fn()
    const { container } = mount(
      <TxBotAvatar type="ghost" state="working" face="mouth" size={48} onClick={onClick} />,
    )
    const canvas = container.querySelector<HTMLCanvasElement>('canvas.tx-bot-avatar')!
    expect(canvas).not.toBeNull()
    expect(canvas.getAttribute('role')).toBe('img')
    expect(canvas.getAttribute('data-bot-avatar')).toBe('ghost')
    expect(canvas.getAttribute('data-face')).toBe('mouth')
    expect(canvas.getAttribute('data-state')).toBe('working')
    act(() => {
      canvas.click()
    })
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('4. TxChainOfThought', () => {
  it('renders steps, markdown thinking body, and toggles expansion', () => {
    const onToggle = vi.fn()
    const { container } = mount(
      <TxChainOfThought
        defaultOpen
        onToggle={onToggle}
        steps={[
          { id: '1', kind: 'thinking', title: 'Plan', body: 'Check **schema**', status: 'done', durationMs: 1200 },
          { id: '2', kind: 'tool', title: 'Search', body: 'Found 3 files', status: 'done' },
        ]}
      />,
    )
    const header = container.querySelector<HTMLButtonElement>('.tx-chain-of-thought__header')!
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('.tx-chain-of-thought__count')?.textContent).toBe('2')
    expect(container.querySelector('.tx-chain-of-thought__md')?.innerHTML).toContain('<strong>schema</strong>')
    expect(container.textContent).toContain('Found 3 files')

    act(() => {
      header.click()
    })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(onToggle).toHaveBeenCalledWith(false)
  })
})

describe('5. TxChoiceCard', () => {
  const steps = [
    {
      id: 'step-1',
      title: 'Pick transport',
      options: [
        { id: 'http', label: 'HTTP', description: 'Standard REST' },
        { id: 'ws', label: 'WebSocket', description: 'Full-duplex' },
        { id: 'disabled', label: 'Legacy', disabled: true },
      ],
    },
    {
      id: 'step-2',
      title: 'Pick region',
      options: [{ id: 'us', label: 'US East' }],
    },
  ]

  it('supports selection, keyboard roving navigation, pagination, and loading skeletons', () => {
    const onSelect = vi.fn()
    const onStepChange = vi.fn()
    const { container } = mount(
      <TxChoiceCard steps={steps} selected="http" onSelect={onSelect} onStepChange={onStepChange} />,
    )

    const options = container.querySelectorAll<HTMLButtonElement>('.tx-choice-card__option')
    expect(options).toHaveLength(3)
    expect(options[0]!.getAttribute('aria-current')).toBe('true')
    expect(options[0]!.tabIndex).toBe(0)
    expect(options[1]!.tabIndex).toBe(-1)

    act(() => {
      options[0]!.focus()
      options[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(options[1])

    act(() => {
      options[1]!.click()
    })
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({
      stepIndex: 0,
      option: expect.objectContaining({ id: 'ws' }),
    }))

    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!
    act(() => {
      nextBtn.click()
    })
    expect(onStepChange).toHaveBeenCalledWith(1)
    expect(container.textContent).toContain('Pick region')

    const loadingTree = mount(<TxChoiceCard steps={steps} loading loadingRows={2} />)
    expect(loadingTree.container.querySelector('section')?.getAttribute('aria-busy')).toBe('true')
    expect(loadingTree.container.querySelectorAll('.tx-choice-card__option.is-placeholder')).toHaveLength(2)
  })
})

describe('6. TxContextCards & TxContextChunk', () => {
  it('renders header total, chunks, and emits open without default navigation', () => {
    const onOpen = vi.fn()
    const { container } = mount(
      <TxContextCards
        title="Retrieved"
        total={32}
        appear={false}
        onOpen={onOpen}
        chunks={[
          {
            id: 'c1',
            title: 'Pricing rules',
            body: 'Discount applies above 100 units.',
            chars: '34 characters',
            source: { name: 'Pricing.pdf', badge: 'PDF', tone: 'red', href: 'https://example.com/pricing.pdf' },
          },
        ]}
      />,
    )
    expect(container.textContent).toContain('Retrieved')
    expect(container.textContent).toContain('32')
    const link = container.querySelector<HTMLAnchorElement>('.tx-bui-context-chunk__source')!
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => {
      link.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({
      chunk: expect.objectContaining({ id: 'c1' }),
    }))

    const solo = mount(<TxContextChunk appear={false} chunk={{ id: 'c2', title: 'Solo chunk' }} />)
    expect(solo.container.textContent).toContain('Solo chunk')
  })
})

describe('7. TxContextIndicator', () => {
  it('renders meter ARIA semantics and threshold levels', () => {
    const { container, rerender } = mount(<TxContextIndicator usedTokens={12300} maxTokens={200000} />)
    const meter = container.querySelector('[role="meter"]')!
    expect(meter.getAttribute('data-level')).toBe('ok')
    expect(meter.getAttribute('aria-valuenow')).toBe('12300')
    expect(container.textContent).toContain('12.3K / 200.0K')

    rerender(<TxContextIndicator usedTokens={170000} maxTokens={200000} />)
    expect(container.querySelector('[role="meter"]')?.getAttribute('data-level')).toBe('warning')

    rerender(<TxContextIndicator usedTokens={196000} maxTokens={200000} />)
    expect(container.querySelector('[role="meter"]')?.getAttribute('data-level')).toBe('danger')
  })
})

describe('8. TxFineTuneCard', () => {
  it('renders inspector controls, edited indicator, and emits layout/value updates', () => {
    const baseValues: FineTuneValues = {
      layout: 'row',
      width: 240,
      height: 120,
      radius: 12,
      opacity: 100,
      type: 'card',
    }
    const onValuesChange = vi.fn()
    const onChange = vi.fn()

    const { container, rerender } = mount(
      <TxFineTuneCard
        values={baseValues}
        defaults={baseValues}
        typeOptions={[{ value: 'card', label: 'Card' }, { value: 'panel', label: 'Panel' }]}
        onValuesChange={onValuesChange}
        onChange={onChange}
      />,
    )
    expect(container.textContent).toContain('Adjust')

    const colBtn = container.querySelector<HTMLButtonElement>('button[aria-label="col layout"]')!
    act(() => {
      colBtn.click()
    })
    expect(onChange).toHaveBeenCalledWith('layout', 'col')
    expect(onValuesChange).toHaveBeenCalledWith(expect.objectContaining({ layout: 'col' }))

    rerender(
      <TxFineTuneCard
        values={{ ...baseValues, layout: 'col' }}
        defaults={baseValues}
        typeOptions={[{ value: 'card', label: 'Card' }]}
      />,
    )
    expect(container.textContent).toContain('Edited')
  })
})

describe('9. TxInlineCitation', () => {
  it('renders domain label and emits open while preventing navigation', () => {
    const onOpen = vi.fn()
    const { container } = mount(
      <TxInlineCitation
        source={{ id: 'src-1', url: 'https://www.example.com/guide' }}
        onOpen={onOpen}
      />,
    )
    const link = container.querySelector<HTMLAnchorElement>('a.tx-bui-inline-citation')!
    expect(link.textContent).toBe('example.com')
    const evt = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => {
      link.dispatchEvent(evt)
    })
    expect(evt.defaultPrevented).toBe(true)
    expect(onOpen).toHaveBeenCalledWith({ id: 'src-1', url: 'https://www.example.com/guide' })
  })
})

describe('10. TxInsightCards & TxInsightMetric', () => {
  it('pages through insights, loops, emits followUp, and formats U+2212 negative metrics', () => {
    const onChange = vi.fn()
    const onFollowUp = vi.fn()
    const pages = [
      { key: 'p1', prose: 'First finding', suggestion: 'Dig deeper' },
      { key: 'p2', prose: 'Second finding' },
    ]
    const { container } = mount(
      <TxInsightCards pages={pages} onChange={onChange} onFollowUp={onFollowUp}>
        {({ page }) => (
          <TxInsightMetric label={page.key} value={-3.5} detail="−$120" color="#189a4d" />
        )}
      </TxInsightCards>,
    )
    expect(container.textContent).toContain('First finding')
    expect(container.querySelector('.tx-bui-insight-metric__value')?.textContent).toBe('−3.50%')
    expect(container.querySelector('.tx-bui-insight-metric')?.classList.contains('is-negative')).toBe(true)

    const followBtn = container.querySelector<HTMLButtonElement>('.tx-bui-insight-cards__follow-up')!
    act(() => {
      followBtn.click()
    })
    expect(onFollowUp).toHaveBeenCalledWith(pages[0])

    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next insight"]')!
    act(() => {
      nextBtn.click()
    })
    expect(onChange).toHaveBeenCalledWith(pages[1], 1)
    expect(container.textContent).toContain('Second finding')
  })
})

describe('11. TxMatrixLoader', () => {
  it('renders status region, canvas, and visible or sr-only label', () => {
    const { container, rerender } = mount(
      <TxMatrixLoader state="searching" era="crt" size="sm" time={0.5} />,
    )
    const root = container.querySelector('[role="status"]')!
    expect(root.getAttribute('data-state')).toBe('searching')
    expect(root.getAttribute('data-era')).toBe('crt')
    expect(root.getAttribute('aria-label')).toBe('Searching')
    expect(container.querySelector('.tx-matrix-loader__label--sr')).not.toBeNull()

    rerender(<TxMatrixLoader state="generating" showLabel time={0.5} />)
    expect(container.querySelector('.tx-matrix-loader__label--sr')).toBeNull()
    expect(container.textContent).toContain('Generating')
  })
})

describe('12. TxMessageActions', () => {
  it('handles copy, speak, regenerate, and roving toolbar arrow navigation', async () => {
    const onCopy = vi.fn()
    const onSpeak = vi.fn()
    const onRegenerate = vi.fn()

    const { container } = mount(
      <TxMessageActions
        copyText="Hello world"
        speakable
        speakState="speaking"
        regenerable
        onCopy={onCopy}
        onSpeak={onSpeak}
        onRegenerate={onRegenerate}
      />,
    )

    const toolbar = container.querySelector('[role="toolbar"]')!
    const buttons = toolbar.querySelectorAll<HTMLButtonElement>('button')
    expect(buttons).toHaveLength(3)
    expect(buttons[0]!.tabIndex).toBe(0)
    expect(buttons[1]!.tabIndex).toBe(-1)
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('true')

    act(() => {
      buttons[0]!.focus()
      toolbar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(buttons[1])
    expect(buttons[1]!.tabIndex).toBe(0)

    await act(async () => {
      buttons[0]!.click()
      await Promise.resolve()
    })
    expect(onCopy).toHaveBeenCalledWith('Hello world')

    act(() => {
      buttons[1]!.click()
    })
    expect(onSpeak).toHaveBeenCalledTimes(1)

    act(() => {
      buttons[2]!.click()
    })
    expect(onRegenerate).toHaveBeenCalledTimes(1)
  })
})

describe('13. TxMiko', () => {
  it('renders pixel SVG states, demon mode, and interactive click reactions', () => {
    const onStateChange = vi.fn()
    const { container } = mount(
      <TxMiko state="working" size="lg" interactive mutationChance={0} onStateChange={onStateChange} />,
    )
    const root = container.querySelector<HTMLDivElement>('.tx-miko')!
    expect(root.classList.contains('state-working')).toBe(true)
    expect(root.getAttribute('role')).toBe('button')
    expect(root.querySelector('svg rect')).not.toBeNull()

    act(() => {
      root.click()
    })
    expect(onStateChange).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.miko-floating-particle')).not.toBeNull()
  })
})

describe('14. TxModeChip', () => {
  it('renders tone classes, updates label immediately under reduced motion, and triggers click', () => {
    const restore = setReducedMotion(true)
    try {
      const onClick = vi.fn()
      const { container, rerender } = mount(
        <TxModeChip label="Request approval" tone="warning" icon="i-carbon-shield" onClick={onClick} />,
      )
      const btn = container.querySelector<HTMLButtonElement>('button.tx-mode-chip')!
      expect(btn.classList.contains('is-warning')).toBe(true)
      expect(btn.classList.contains('has-icon')).toBe(true)
      expect(btn.textContent).toContain('Request approval')

      act(() => {
        btn.click()
      })
      expect(onClick).toHaveBeenCalledTimes(1)

      rerender(<TxModeChip label="Unrestricted access" tone="danger" />)
      expect(btn.classList.contains('is-danger')).toBe(true)
      expect(btn.textContent).toContain('Unrestricted access')
    }
    finally {
      restore()
    }
  })
})

describe('15. TxPromptBar & parseToken', () => {
  const sources: PromptBarSource[] = [
    { key: 'docs', name: 'Docs', desc: 'Project docs' },
    { key: 'slack', name: 'Slack', connectable: true, connected: false },
  ]
  const commands: PromptBarCommand[] = [
    { key: 'summarize', name: '/summarize', desc: 'Summarize thread' },
  ]
  const models: PromptBarModel[] = [
    { key: 'fast', name: 'Fast' },
    { key: 'pro', name: 'Pro', tag: 'Flagship' },
  ]

  it('parses @ and / tokens and handles mentions, commands, model picker, send, and stop', () => {
    expect(parseToken('ask @do')).toEqual({ kind: 'at', query: 'do', start: 4 })
    expect(parseToken('email you@host')).toBeNull()
    expect(parseToken('/sum')).toEqual({ kind: 'slash', query: 'sum', start: 0 })

    const onSend = vi.fn()
    const onStop = vi.fn()
    const onModelChange = vi.fn()
    const onSourceSelect = vi.fn()

    const { container, rerender } = mount(
      <TxPromptBar
        sources={sources}
        commands={commands}
        models={models}
        onSend={onSend}
        onStop={onStop}
        onModelChange={onModelChange}
        onSourceSelect={onSourceSelect}
      />,
    )

    const textarea = container.querySelector<HTMLTextAreaElement>('.tx-bui-prompt-bar__input')!
    act(() => {
      fireChange(textarea, 'check @doc')
    })
    expect(container.querySelector('.tx-bui-prompt-bar-menu')).not.toBeNull()
    const option = container.querySelector<HTMLLIElement>('.tx-bui-prompt-bar-menu__option')!
    act(() => {
      option.click()
    })
    expect(onSourceSelect).toHaveBeenCalledWith(sources[0])
    expect(textarea.value).toBe('check @Docs ')

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onSend).toHaveBeenCalledWith({ text: 'check @Docs ', attachments: [] })
    expect(textarea.value).toBe('')

    const modelBtn = container.querySelector<HTMLButtonElement>('.tx-bui-prompt-bar__model')!
    act(() => {
      modelBtn.click()
    })
    const modelOptions = container.querySelectorAll<HTMLLIElement>('.tx-bui-prompt-bar-menu__option')
    act(() => {
      modelOptions[1]!.click()
    })
    expect(onModelChange).toHaveBeenCalledWith('pro')

    rerender(<TxPromptBar streaming onStop={onStop} />)
    const stopBtn = container.querySelector<HTMLButtonElement>('.tx-bui-prompt-bar__send.is-stop')!
    act(() => {
      stopBtn.click()
    })
    expect(onStop).toHaveBeenCalledTimes(1)
  })
})

describe('16. TxReasoningDisclosure', () => {
  it('toggles reasoning disclosure and renders streaming orb vs settled duration', () => {
    const onToggle = vi.fn()
    const { container, rerender } = mount(
      <TxReasoningDisclosure text="Step 1" streaming onToggle={onToggle} />,
    )
    expect(container.querySelector('canvas.tx-thinking-orb')).not.toBeNull()
    const btn = container.querySelector<HTMLButtonElement>('.tx-reasoning-disclosure__header')!
    expect(btn.getAttribute('aria-expanded')).toBe('false')

    act(() => {
      btn.click()
    })
    expect(btn.getAttribute('aria-expanded')).toBe('true')
    expect(onToggle).toHaveBeenCalledWith(true)

    rerender(<TxReasoningDisclosure text="Step 1" streaming={false} durationMs={1800} />)
    expect(container.querySelector('.tx-reasoning-disclosure__duration')?.textContent).toBe('Thought for 1.8s')
  })
})

describe('17. TxRecommendationCard', () => {
  it('promotes alternatives from drawer and accepts active recommendation', () => {
    const onSelect = vi.fn()
    const onAccept = vi.fn()
    const options = [
      { key: 'a', short: 'Option A', text: 'Use cache layer', confidence: 'high' as const, label: 'High' },
      { key: 'b', short: 'Option B', text: 'Direct DB query', confidence: 'low' as const, label: 'Low' },
    ]
    const { container } = mount(
      <TxRecommendationCard title="Optimize reads?" options={options} onSelect={onSelect} onAccept={onAccept} />,
    )
    expect(container.textContent).toContain('Use cache layer')

    const altsBtn = container.querySelector<HTMLButtonElement>('.tx-bui-recommendation-card__alternatives')!
    act(() => {
      altsBtn.click()
    })
    expect(altsBtn.getAttribute('aria-expanded')).toBe('true')

    const altRow = container.querySelector<HTMLButtonElement>('.tx-bui-recommendation-card__alt')!
    act(() => {
      altRow.click()
    })
    expect(onSelect).toHaveBeenCalledWith(options[1])
    expect(container.textContent).toContain('Direct DB query')

    const acceptBtn = container.querySelector<HTMLButtonElement>('.tx-bui-recommendation-card__accept')!
    act(() => {
      acceptBtn.click()
    })
    expect(onAccept).toHaveBeenCalledWith(options[1])
    expect(acceptBtn.textContent).toContain('Accepted')
  })
})

describe('18. TxSources', () => {
  it('expands source list and emits open without default navigation', () => {
    const onOpen = vi.fn()
    const sources = [
      { id: '1', url: 'https://www.react.dev/reference', title: 'React Docs', favicon: 'https://react.dev/favicon.ico' },
      { id: '2', url: 'https://vite.dev', title: 'Vite' },
    ]
    const { container } = mount(<TxSources sources={sources} variant="stack" onOpen={onOpen} />)
    const header = container.querySelector<HTMLButtonElement>('.tx-sources__header')!
    expect(header.textContent).toContain('Used 2 sources')
    expect(header.getAttribute('aria-expanded')).toBe('false')

    act(() => {
      header.click()
    })
    expect(header.getAttribute('aria-expanded')).toBe('true')

    const firstLink = container.querySelector<HTMLAnchorElement>('.tx-sources__link')!
    const evt = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => {
      firstLink.dispatchEvent(evt)
    })
    expect(evt.defaultPrevented).toBe(true)
    expect(onOpen).toHaveBeenCalledWith(sources[0])
  })
})

describe('19. TxSuggestionChips', () => {
  it('renders wrap and list layouts, emits select, and returns null when empty', () => {
    const onSelect = vi.fn()
    const items = [
      { id: '1', text: 'Explain architecture' },
      { id: '2', text: 'Write tests' },
    ]
    const { container, rerender } = mount(<TxSuggestionChips suggestions={items} onSelect={onSelect} />)
    const chips = container.querySelectorAll<HTMLButtonElement>('.tx-suggestion-chips__chip')
    expect(chips).toHaveLength(2)
    act(() => {
      chips[1]!.click()
    })
    expect(onSelect).toHaveBeenCalledWith(items[1])

    rerender(<TxSuggestionChips suggestions={items} layout="list" />)
    expect(container.querySelector('.tx-suggestion-chips.is-list')).not.toBeNull()
    expect(container.querySelectorAll('.tx-suggestion-chips__glyph')).toHaveLength(2)

    rerender(<TxSuggestionChips suggestions={[]} />)
    expect(container.firstChild).toBeNull()
  })
})

describe('20. TxTaskRows', () => {
  it('toggles details disclosure and emits openIds changes', () => {
    const onToggle = vi.fn()
    const onOpenIdsChange = vi.fn()
    const rows: TaskRowItem[] = [
      {
        id: 't1',
        label: 'Index workspace',
        status: 'done',
        amount: '18 files',
        details: [{ label: 'Parsed AST', meta: '18 / 18' }],
      },
      {
        id: 't2',
        label: 'Run checks',
        status: 'error',
        retryable: true,
      },
    ]
    const { container } = mount(
      <TxTaskRows rows={rows} variant="capsules" onToggle={onToggle} onOpenIdsChange={onOpenIdsChange} />,
    )
    const toggles = container.querySelectorAll<HTMLButtonElement>('.tx-bui-task-rows__toggle')
    expect(toggles).toHaveLength(2)
    expect(toggles[0]!.getAttribute('aria-expanded')).toBe('false')

    act(() => {
      toggles[0]!.click()
    })
    expect(toggles[0]!.getAttribute('aria-expanded')).toBe('true')
    expect(onToggle).toHaveBeenCalledWith('t1', true)
    expect(onOpenIdsChange).toHaveBeenCalledWith(['t1'])
    expect(container.querySelector('.tx-bui-task-rows__retry')).not.toBeNull()
  })
})

describe('21. TxThinkingOrb', () => {
  function createMock2dContext() {
    let fillStyle = '#000'
    let strokeStyle = '#000'
    return {
      get fillStyle() {
        return fillStyle
      },
      set fillStyle(value: string) {
        fillStyle = value
      },
      get strokeStyle() {
        return strokeStyle
      },
      set strokeStyle(value: string) {
        strokeStyle = value
      },
      lineWidth: 1,
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([120, 180, 220, 255]) })),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
    }
  }

  it('renders canvas with state label and respects reduced motion', () => {
    const restore = setReducedMotion(true)
    try {
      const { container } = mount(<TxThinkingOrb state="searching" size={20} displaySize={24} variant="gradient" />)
      const canvas = container.querySelector<HTMLCanvasElement>('canvas.tx-thinking-orb')!
      expect(canvas).not.toBeNull()
      expect(canvas.getAttribute('role')).toBe('img')
      expect(canvas.getAttribute('aria-label')).toBe('Searching…')
      expect(canvas.style.width).toBe('24px')
    }
    finally {
      restore()
    }
  })

  it('falls back safely in resolvePreset and resolvePalette for non-preset sizes and unknown states', () => {
    // Exact showcase regression: state="weaving" with non-preset size=48 must map to tuned 64 preset without throwing
    expect(resolvePreset('weaving', 48 as never)).toEqual(resolvePreset('weaving', 64))
    expect(resolvePreset('weaving', 16 as never)).toEqual(resolvePreset('weaving', 20))

    // Unknown/custom and prototype-key states or invalid sizes fall back to defaults instead of throwing
    expect(resolvePreset('unknown-state' as never, 48 as never)).toEqual(resolvePreset(DEFAULT_ORB_STATE, 64))
    expect(resolvePreset('toString' as never, 'invalid' as never)).toEqual(resolvePreset(DEFAULT_ORB_STATE, DEFAULT_ORB_SIZE))
    expect(resolvePreset('__proto__' as never, 0 as never)).toEqual(resolvePreset(DEFAULT_ORB_STATE, DEFAULT_ORB_SIZE))

    expect(resolvePalette(undefined, 'unknown-state' as never)).toBe(ORB_PALETTES[ORB_STATE_PALETTES[DEFAULT_ORB_STATE]])
    expect(resolvePalette('__proto__' as never, 'toString' as never)).toBe(ORB_PALETTES[ORB_STATE_PALETTES[DEFAULT_ORB_STATE]])
  })

  it('paints without crashing on real 2D canvas for non-preset size=48 and unknown state props', () => {
    const ctx = createMock2dContext()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    const restore = setReducedMotion(true)
    try {
      const first = mount(<TxThinkingOrb state="weaving" size={48 as never} variant="gradient" />)
      const firstCanvas = first.container.querySelector<HTMLCanvasElement>('canvas.tx-thinking-orb')!
      expect(firstCanvas.getAttribute('aria-label')).toBe('Weaving…')
      expect(firstCanvas.style.width).toBe('48px')
      expect(firstCanvas.style.height).toBe('48px')
      expect(firstCanvas.width).toBeGreaterThanOrEqual(64)
      expect(ctx.clearRect).toHaveBeenCalled()
      expect(ctx.arc).toHaveBeenCalled()
      expect(ctx.fill).toHaveBeenCalled()

      ctx.clearRect.mockClear()
      ctx.arc.mockClear()

      const second = mount(<TxThinkingOrb state={'unknown' as never} size={'md' as never} variant="gradient" />)
      const secondCanvas = second.container.querySelector<HTMLCanvasElement>('canvas.tx-thinking-orb')!
      expect(secondCanvas.getAttribute('aria-label')).toBe('Thinking…')
      expect(secondCanvas.style.width).toBe('20px')
      expect(secondCanvas.style.height).toBe('20px')
      expect(ctx.clearRect).toHaveBeenCalled()
      expect(ctx.arc).toHaveBeenCalled()
    }
    finally {
      restore()
    }
  })
})

describe('22. TxWorkingIndicator & formatElapsed', () => {
  it('renders 9-cell grid, status role, and formats elapsed durations accurately', () => {
    expect(formatElapsed(0)).toBe('0.0s')
    expect(formatElapsed(12340)).toBe('12.3s')
    expect(formatElapsed(60000)).toBe('1m 0.0s')
    expect(formatElapsed(123450)).toBe('2m 3.4s')

    const { container } = mount(
      <TxWorkingIndicator label="Compiling" variant="orbit" startedAt={Date.now() - 2500} />,
    )
    const root = container.querySelector('[role="status"]')!
    expect(root.classList.contains('is-orbit')).toBe(true)
    expect(container.querySelectorAll('.tx-bui-working-indicator__cell')).toHaveLength(9)
    expect(container.querySelector('.tx-bui-working-indicator__label')?.textContent).toBe('Compiling')
    expect(container.querySelector('.tx-bui-working-indicator__elapsed')?.textContent).toMatch(/^\d+\.\ds$/)
  })
})
