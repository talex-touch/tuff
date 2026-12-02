import type {
  AiElementMessage,
  ChatMessageModel,
  FlowEdge,
  FlowNode,
  TxChatComposerHandle,
  TxCodeStreamHandle,
  TxConversationStreamHandle,
  TxFlowchartHandle,
  TxStreamElementHandle,
  TxToolChipsHandle,
} from '../components/ai-agent'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createRef } from 'react'
import { compile } from 'sass'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as AiAgentModule from '../components/ai-agent'
import {
  AI_AGENT_REACT_COMPONENT_IDS,
  AI_AGENT_REACT_MANIFEST,
  allowRemoteImageOnce,
  barCountFor,
  claimPlayback,
  clipWidthFor,
  codeWordEnds,
  completeInlineMarkup,
  completeTable,
  computeEdgeGeometry,
  computeFitViewport,
  computeMinimapProjection,
  computePeaks,
  computeSnapGuides,
  createPositionCache,
  currentPlaybackOwner,
  formatClipTime,
  isRemoteImage,
  isRemoteImageAllowed,
  isRunnableShellLanguage,
  parseStreamMarkdown,
  releasePlayback,
  resamplePeaks,
  resetRemoteImagePolicy,
  TxAgentItem,
  TxAgentScreen,
  TxAgentsList,
  TxAgentTrace,
  TxAiConversation,
  TxAiMessage,
  TxChatComposer,
  TxChatList,
  TxChatMessage,
  TxCodeBlock,
  TxCodeStream,
  TxConversationStream,
  TxDiffChips,
  TxFlowchart,
  TxMermaidBlock,
  TxStreamCode,
  TxStreamElement,
  TxStreamMarkdown,
  TxToolCallCard,
  TxToolChips,
  TxToolConfirmation,
  TxTypingIndicator,
  TxVoiceClip,
} from '../components/ai-agent'
import { cleanupAll, mount } from './render-helper'

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

afterEach(() => {
  cleanupAll()
  resetRemoteImagePolicy()
  vi.useRealTimers()
  document.documentElement.classList.remove('dark')
  document.documentElement.removeAttribute('data-theme')
})

describe('1. code-stream (TxCodeStream / TxStreamCode)', () => {
  it('renders static code, exposes TxStreamCode alias, and supports line reveal', () => {
    expect(TxStreamCode).toBe(TxCodeStream)
    expect(codeWordEnds('const x = 1\nreturn x').length).toBeGreaterThan(2)

    const onComplete = vi.fn()
    const { container, rerender } = mount(
      <TxCodeStream
        code={'const a = 1\nconst b = 2\nconst c = 3'}
        lang="ts"
        filename="math.ts"
        revealedLines={2}
        onComplete={onComplete}
      />,
    )

    expect(container.querySelector('.tx-bui-code-stream__filename')?.textContent).toBe('math.ts')
    expect(container.querySelectorAll('.tx-bui-code-stream__line')).toHaveLength(2)
    expect(onComplete).not.toHaveBeenCalled()

    rerender(
      <TxCodeStream
        code={'const a = 1\nconst b = 2\nconst c = 3'}
        lang="ts"
        filename="math.ts"
        revealedLines={3}
        onComplete={onComplete}
      />,
    )
    expect(container.querySelectorAll('.tx-bui-code-stream__line')).toHaveLength(3)
    expect(onComplete).toHaveBeenCalledTimes(1)
  })

  it('supports streaming pacer skip/replay, settled shell runnable, diff toggle, and HTML previewable', () => {
    const ref = createRef<TxCodeStreamHandle>()
    const onDone = vi.fn()
    const onRun = vi.fn()

    const { container, rerender, unmount } = mount(
      <TxCodeStream
        ref={ref}
        code={'echo "hello"\necho "world"'}
        lang="bash"
        streaming
        runnable
        onDone={onDone}
        onRun={onRun}
      />,
    )

    expect(isRunnableShellLanguage('bash')).toBe(true)
    // Run button is held back while actively streaming so partial commands cannot run
    expect(container.querySelector('.tx-bui-code-stream__run')).toBeNull()

    rerender(
      <TxCodeStream
        ref={ref}
        code={'echo "hello"\necho "world"'}
        lang="bash"
        streaming={false}
        runnable
        onDone={onDone}
        onRun={onRun}
      />,
    )

    act(() => {
      ref.current?.skip()
    })
    expect(onDone).toHaveBeenCalled()

    const runBtn = container.querySelector<HTMLButtonElement>('.tx-bui-code-stream__run')!
    expect(runBtn).toBeTruthy()
    act(() => {
      runBtn.click()
    })
    expect(onRun).toHaveBeenCalledTimes(1)
    expect(onRun.mock.calls[0]?.[0]).toMatchObject({ lang: 'bash' })

    act(() => {
      ref.current?.replay()
    })
    unmount()

    const diffTree = mount(
      <TxCodeStream
        code={'const a = 1\nconst b = 3'}
        diff={[
          { kind: 'context', text: 'const a = 1', lineno: 1 },
          { kind: 'removed', text: 'const b = 2', lineno: 2 },
          { kind: 'added', text: 'const b = 3', lineno: 2 },
        ]}
        lang="ts"
        diffToggle
      />,
    )
    expect(diffTree.container.querySelector('.tx-bui-code-stream__tally')).toBeTruthy()
    const modeButtons = diffTree.container.querySelectorAll<HTMLButtonElement>('.tx-bui-code-stream__mode-btn')
    expect(modeButtons).toHaveLength(2)
    act(() => {
      modeButtons[0]?.click()
    })
    expect(diffTree.container.querySelectorAll('.tx-bui-code-stream__line.is-removed')).toHaveLength(0)

    const htmlTree = mount(
      <TxCodeStream
        code="<div>Preview</div>"
        lang="html"
        previewable
      />,
    )
    const previewToggle = htmlTree.container.querySelector<HTMLButtonElement>('.tx-bui-code-stream__toggle')!
    expect(previewToggle).toBeTruthy()
    act(() => {
      previewToggle.click()
    })
    const iframe = htmlTree.container.querySelector<HTMLIFrameElement>('iframe.tx-bui-code-stream__preview')
    expect(iframe).toBeTruthy()
    expect(iframe?.getAttribute('sandbox')).toBe('')
  })
})

describe('2. tool-call-card (TxToolCallCard)', () => {
  it('renders states, auto-expands after delay, folds long input, retries errors, and cleans timers', () => {
    vi.useFakeTimers()
    const onToggle = vi.fn()
    const onRetry = vi.fn()

    const { container, rerender, unmount } = mount(
      <TxToolCallCard
        toolCall={{
          type: 'tool-call',
          id: 'tc-1',
          name: 'run_tests',
          status: 'running',
          input: 'line1\nline2\nline3\nline4\nline5\nline6',
          logs: 'step 1\nstep 2',
        }}
        autoExpandDelayMs={150}
        onToggle={onToggle}
        onRetry={onRetry}
      />,
    )

    expect(container.querySelector('.tx-tool-call-card')?.getAttribute('data-status')).toBe('running')
    expect(container.querySelector('.tx-tool-call-card__collapse')?.classList.contains('is-open')).toBe(false)

    act(() => {
      vi.advanceTimersByTime(160)
    })
    expect(container.querySelector('.tx-tool-call-card__collapse')?.classList.contains('is-open')).toBe(true)

    const linesToggle = container.querySelector<HTMLButtonElement>('.tx-tool-call-card__lines')!
    expect(linesToggle).toBeTruthy()
    act(() => {
      linesToggle.click()
    })
    expect(container.querySelector('.tx-tool-call-card__pre')?.textContent).toContain('line6')

    const headerBtn = container.querySelector<HTMLButtonElement>('.tx-tool-call-card__header')!
    act(() => {
      headerBtn.click()
    })
    expect(onToggle).toHaveBeenCalledWith(false)

    rerender(
      <TxToolCallCard
        toolCall={{
          type: 'tool-call',
          id: 'tc-1',
          name: 'run_tests',
          status: 'error',
          error: 'Process exited with code 1',
        }}
        defaultExpanded
        onToggle={onToggle}
        onRetry={onRetry}
      />,
    )
    expect(container.querySelector('.tx-tool-call-card')?.getAttribute('data-status')).toBe('error')
    const retryBtn = container.querySelector<HTMLButtonElement>('.tx-tool-call-card__retry')
    expect(retryBtn).toBeTruthy()
    act(() => {
      retryBtn?.click()
    })
    expect(onRetry).toHaveBeenCalledWith('tc-1')
    unmount()
  })
})

describe('3. tool-chips (TxToolChips & TxDiffChips)', () => {
  it('toggles run and row disclosures, supports imperative handle, and renders DiffChips popover', () => {
    const ref = createRef<TxToolChipsHandle>()
    const onToggle = vi.fn()
    const onMore = vi.fn()

    const { container } = mount(
      <TxToolChips
        ref={ref}
        rows={[
          { id: 'r1', icon: 'read', label: 'Read', chip: 'src/index.ts', detail: [{ text: 'lines 1-40' }] },
          { id: 'r2', icon: 'write', label: 'Edit', chip: 'src/app.tsx', detail: [{ text: '+const ok = true', tone: 'add' }] },
        ]}
        diffs={[
          { file: 'src/app.tsx', add: 5, del: 2, lines: [{ text: 'const ok = true', kind: 'add' }] },
        ]}
        moreCount={2}
        onToggle={onToggle}
        onMore={onMore}
      />,
    )

    const rowButtons = container.querySelectorAll<HTMLButtonElement>('.tx-bui-tool-chips__row-button')
    expect(rowButtons).toHaveLength(2)

    act(() => {
      rowButtons[0]?.click()
    })
    expect(onToggle).toHaveBeenCalledWith('r1', true)

    act(() => {
      ref.current?.expandAll()
    })
    expect(container.querySelectorAll('.tx-bui-tool-chips__row-button.is-expanded')).toHaveLength(2)

    act(() => {
      ref.current?.collapseAll()
    })
    expect(container.querySelectorAll('.tx-bui-tool-chips__row-button.is-expanded')).toHaveLength(0)

    const diffChip = container.querySelector<HTMLButtonElement>('.tx-bui-diff-chips__chip')!
    act(() => {
      diffChip.click()
    })
    expect(document.body.querySelector('.tx-bui-diff-chips__popover')?.textContent).toContain('const ok = true')

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('.tx-bui-diff-chips__popover')).toBeNull()

    const moreBtn = container.querySelector<HTMLButtonElement>('.tx-bui-diff-chips__more')!
    act(() => {
      moreBtn.click()
    })
    expect(onMore).toHaveBeenCalledTimes(1)

    const standalone = mount(
      <TxDiffChips diffs={[{ file: 'README.md', add: 3, del: 0 }]} />,
    )
    expect(standalone.container.querySelector('.tx-bui-diff-chips__file')?.textContent).toBe('README.md')
  })
})

describe('4. tool-confirmation (TxToolConfirmation — strict safety gate)', () => {
  it('never auto-approves, defaults remember=false, and emits explicit user approve/deny decisions', () => {
    vi.useFakeTimers()
    const onApprove = vi.fn()
    const onDeny = vi.fn()

    const { container } = mount(
      <TxToolConfirmation
        toolName="rm_workspace"
        summary="Delete temporary build artifacts"
        input="rm -rf dist/"
        risk="execute"
        onApprove={onApprove}
        onDeny={onDeny}
      />,
    )

    // Safety invariant: advancing timers must NEVER auto-approve or auto-deny
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(onApprove).not.toHaveBeenCalled()
    expect(onDeny).not.toHaveBeenCalled()

    const root = container.querySelector<HTMLElement>('.tx-tool-confirmation')!
    expect(root.getAttribute('data-risk')).toBe('execute')
    expect(container.querySelector('.tx-tool-confirmation__input')?.textContent).toBe('rm -rf dist/')

    const buttons = container.querySelectorAll<HTMLButtonElement>('.tx-tool-confirmation__buttons button')
    expect(buttons).toHaveLength(2)
    // Dangerous risk keeps Allow button plain (not aggressively solid primary)
    expect(buttons[1]?.classList.contains('plain')).toBe(true)

    act(() => {
      buttons[0]?.click()
    })
    expect(onDeny).toHaveBeenCalledWith({ remember: false })

    act(() => {
      buttons[1]?.click()
    })
    expect(onApprove).toHaveBeenCalledWith({ remember: false })

    const checkbox = container.querySelector<HTMLElement>('.tx-tool-confirmation__remember')!
    act(() => {
      checkbox.click()
    })
    act(() => {
      buttons[1]?.click()
    })
    expect(onApprove).toHaveBeenLastCalledWith({ remember: true })
  })
})

describe('5. voice-clip (TxVoiceClip + layout/peaks/playback helpers)', () => {
  it('computes layout/peaks helpers, coordinates single active playback, and renders accessible slider', () => {
    expect(clipWidthFor(0)).toBeGreaterThanOrEqual(140)
    expect(clipWidthFor(120_000)).toBeLessThanOrEqual(300)
    expect(barCountFor(100)).toBeGreaterThanOrEqual(4)
    expect(formatClipTime(65)).toBe('1:05')

    const samples = new Float32Array([0, 0.2, -0.8, 0.5, 0.1, -0.3, 0.9, 0.4])
    const peaks = computePeaks(samples, 4)
    expect(peaks).toHaveLength(4)
    expect(resamplePeaks(peaks, 8)).toHaveLength(8)

    const pauseA = vi.fn()
    const pauseB = vi.fn()
    const ownerA = { pause: pauseA }
    const ownerB = { pause: pauseB }
    claimPlayback(ownerA)
    expect(currentPlaybackOwner()).toBe(ownerA)
    claimPlayback(ownerB)
    expect(pauseA).toHaveBeenCalledTimes(1)
    expect(currentPlaybackOwner()).toBe(ownerB)
    releasePlayback(ownerB)
    expect(currentPlaybackOwner()).toBeNull()

    const missing = mount(<TxVoiceClip src="" unavailableLabel="Audio expired" />)
    expect(missing.container.querySelector('.tx-voice-clip__note')?.textContent).toBe('Audio expired')

    const { container } = mount(
      <TxVoiceClip
        src="https://example.com/clip.ogg"
        durationMs={10_000}
        peaks={[0.2, 0.6, 0.9, 0.4, 0.7]}
        label="Standup note"
      />,
    )
    const slider = container.querySelector<HTMLElement>('[role="slider"]')!
    expect(slider).toBeTruthy()
    expect(slider.getAttribute('aria-valuemax')).toBe('10')
    act(() => {
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(Number(slider.getAttribute('aria-valuenow'))).toBeGreaterThan(0)
    act(() => {
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(slider.getAttribute('aria-valuenow')).toBe('0')
  })
})

describe('6. agent-screen (TxAgentScreen)', () => {
  it('renders frame + clamped cursor, loading status, expandable modal, and teachable toggle', () => {
    const onTeachingChange = vi.fn()
    const { container, rerender } = mount(
      <TxAgentScreen
        src="https://example.com/screen.png"
        alt="Browser"
        caption="Inspecting dashboard"
        cursor={{ x: 120, y: -10, label: 'Agent' }}
        expandable
        teachable
        onTeachingChange={onTeachingChange}
      />,
    )

    const cursor = container.querySelector<HTMLElement>('.tx-bui-agent-screen__cursor')!
    expect(cursor).toBeTruthy()
    expect(cursor.style.left).toBe('100%')
    expect(cursor.style.top).toBe('0%')

    const frame = container.querySelector<HTMLElement>('.tx-bui-agent-screen__frame')!
    act(() => {
      frame.click()
    })
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).toBeTruthy()

    const teachBtn = dialog.querySelector<HTMLButtonElement>('.tx-bui-agent-screen__teach-btn')!
    act(() => {
      teachBtn.click()
    })
    expect(onTeachingChange).toHaveBeenCalledWith(true)

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    rerender(<TxAgentScreen state="loading" loadingLabel="Capturing screen..." />)
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Capturing screen...')
  })
})

describe('7. agent-trace (TxAgentTrace)', () => {
  it('supports steps, reasoning, search link onOpen, and coding row selection', () => {
    const onOpen = vi.fn()
    const onSelect = vi.fn()

    const searchTree = mount(
      <TxAgentTrace
        variant="search"
        title="Searched docs"
        query="tuffex streaming"
        rows={[
          { id: 's1', primary: 'Streaming Guide', secondary: 'docs.local', href: 'https://example.com/guide' },
        ]}
        defaultOpen
        onOpen={onOpen}
      />,
    )
    const link = searchTree.container.querySelector<HTMLAnchorElement>('a.tx-bui-agent-trace__row')!
    expect(link).toBeTruthy()
    act(() => {
      link.click()
    })
    expect(onOpen).toHaveBeenCalledTimes(1)

    const codingTree = mount(
      <TxAgentTrace
        variant="coding"
        title="Edited files"
        working
        rows={[
          { id: 'f1', primary: 'parser.ts', added: 18, removed: 4, status: 'done' },
          { id: 'f2', primary: 'render.tsx', added: 9, removed: 1, status: 'active' },
        ]}
        defaultOpen
        onSelect={onSelect}
      />,
    )
    expect(codingTree.container.querySelector('.tx-bui-agent-trace__label')?.classList.contains('is-working')).toBe(true)
    const buttons = codingTree.container.querySelectorAll<HTMLButtonElement>('button.tx-bui-agent-trace__row')
    expect(buttons).toHaveLength(2)
    act(() => {
      buttons[1]?.click()
    })
    expect(onSelect).toHaveBeenCalledWith('f2')
  })
})

describe('8. agents (TxAgentsList & TxAgentItem)', () => {
  it('groups enabled/disabled agents, handles selection, loading, and empty states', () => {
    const onSelect = vi.fn()
    const { container, rerender } = mount(
      <TxAgentsList
        agents={[
          { id: 'a1', name: 'Architect', description: 'Plans work', disabled: false },
          { id: 'a2', name: 'Legacy', description: 'Disabled agent', disabled: true },
        ]}
        selectedId="a1"
        onSelect={onSelect}
      />,
    )

    const groups = container.querySelectorAll('.tx-agents-list__group')
    expect(groups).toHaveLength(2)

    const items = container.querySelectorAll<HTMLElement>('.tx-agent-item')
    expect(items).toHaveLength(2)

    act(() => {
      items[1]?.click()
    })
    expect(onSelect).not.toHaveBeenCalled()

    act(() => {
      items[0]?.click()
    })
    expect(onSelect).toHaveBeenCalledWith('a1')

    rerender(<TxAgentsList agents={[]} loading />)
    expect(container.querySelector('.tx-agents-list__loading')).toBeTruthy()

    rerender(<TxAgentsList agents={[]} emptyText="No configured agents" />)
    expect(container.querySelector('.tx-agents-list__empty-text')?.textContent).toBe('No configured agents')

    const itemTree = mount(<TxAgentItem id="solo" name="Solo" description="Standalone" selected />)
    expect(itemTree.container.querySelector('.tx-agent-item--selected')).toBeTruthy()
  })
})

describe('9. ai-elements (TxAiConversation & TxAiMessage)', () => {
  it('renders conversation empty state, filters blank messages, renders parts, sources callback, and pending typing', () => {
    const onOpenSource = vi.fn()
    const emptyTree = mount(<TxAiConversation messages={[]} emptyText="Start a thread" />)
    expect(emptyTree.container.querySelector('.tx-ai-conversation__empty')?.textContent).toBe('Start a thread')

    const messages: AiElementMessage[] = [
      { id: 'blank', role: 'assistant', content: '   ' },
      {
        id: 'm1',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: 'Checking files first', durationMs: 1200 },
          { type: 'tool-call', id: 't1', name: 'grep', status: 'done', result: 'ok' },
          { type: 'attachment', attachments: [{ id: 'f1', kind: 'file', name: 'spec.md' }] },
          { type: 'text', text: 'Found the root cause.' },
          { type: 'sources', sources: [{ id: 'src1', title: 'Design Rules', url: 'https://example.com' }] },
        ],
      },
      { id: 'm2', role: 'assistant', status: 'pending' },
    ]

    const { container } = mount(
      <TxAiConversation messages={messages} />,
    )
    // Blank non-streaming message filtered out; m1 and pending m2 rendered
    expect(container.querySelectorAll('.tx-ai-message')).toHaveLength(2)
    expect(container.querySelector('.tx-tool-call-card')).toBeTruthy()
    expect(container.querySelector('.tx-ai-message__typing')).toBeTruthy()

    const msgTree = mount(
      <TxAiMessage
        message={messages[1]!}
        onOpenSource={onOpenSource}
      />,
    )
    const srcChip = msgTree.container.querySelector<HTMLButtonElement>('.tx-ai-agent-sources__chip')!
    act(() => {
      srcChip.click()
    })
    expect(onOpenSource).toHaveBeenCalledWith(expect.objectContaining({ id: 'src1' }))
  })
})

describe('10. chat (TxTypingIndicator, TxChatMessage, TxChatList, TxChatComposer)', () => {
  it('renders all 6 TxTypingIndicator variants and SR fallback when showText=false', () => {
    const variants = ['dots', 'pure', 'ring', 'bars', 'circle-dash', 'ai'] as const
    for (const variant of variants) {
      const { container } = mount(<TxTypingIndicator variant={variant} showText={false} text="Working" />)
      expect(container.querySelector('.tx-typing-indicator__sr-text')?.textContent).toBe('Working')
    }
  })

  it('renders TxChatMessage, TxChatList (list & stream), and submits via TxChatComposer', () => {
    const onRetry = vi.fn()
    const messages: ChatMessageModel[] = [
      { id: '1', role: 'user', content: 'Hello assistant' },
      { id: '2', role: 'assistant', content: 'Hi there!', status: 'error', error: 'Timeout' },
    ]

    const listTree = mount(
      <TxChatList messages={messages} mode="list" onRetry={onRetry} />,
    )
    expect(listTree.container.querySelectorAll('.tx-chat-message')).toHaveLength(2)
    const retryBtn = listTree.container.querySelector<HTMLButtonElement>('.tx-chat-message__retry')!
    act(() => {
      retryBtn.click()
    })
    expect(onRetry).toHaveBeenCalledWith('2')

    const streamTree = mount(
      <TxChatList messages={messages} mode="stream" />,
    )
    expect(streamTree.container.querySelector('.tx-conversation-stream')).toBeTruthy()

    const msgTree = mount(<TxChatMessage message={messages[0]!} variant="hybrid" actions="always" />)
    expect(msgTree.container.querySelector('.tx-chat-message--user.is-variant-hybrid')).toBeTruthy()

    const composerRef = createRef<TxChatComposerHandle>()
    const onSend = vi.fn()
    const onStop = vi.fn()
    const onRemoveAttachment = vi.fn()
    const onMicCancel = vi.fn()

    const composerTree = mount(
      <TxChatComposer
        ref={composerRef}
        attachments={[{ id: 'att1', label: 'log.txt', kind: 'text' }]}
        attachmentRemovable
        onSend={onSend}
        onStop={onStop}
        onAttachmentRemove={onRemoveAttachment}
        onDictateCancel={onMicCancel}
      />,
    )

    const textarea = composerTree.container.querySelector<HTMLTextAreaElement>('textarea.tx-chat-composer__textarea')!
    act(() => {
      setInputValue(textarea, 'Ship the release')
    })
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    })
    expect(onSend).toHaveBeenCalledWith({ text: 'Ship the release' })

    const removeBtn = composerTree.container.querySelector<HTMLButtonElement>('.tx-chat-composer__attachment-remove')!
    act(() => {
      removeBtn.click()
    })
    expect(onRemoveAttachment).toHaveBeenCalledWith('att1')

    composerTree.rerender(
      <TxChatComposer
        ref={composerRef}
        sendState="streaming"
        micState="listening"
        onSend={onSend}
        onStop={onStop}
        onDictateCancel={onMicCancel}
      />,
    )
    const stopBtn = composerTree.container.querySelector<HTMLButtonElement>('.tx-chat-composer__send.is-stop')!
    act(() => {
      stopBtn.click()
    })
    expect(onStop).toHaveBeenCalledTimes(1)

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onMicCancel).toHaveBeenCalledTimes(1)
  })
})

describe('11. conversation-stream (TxConversationStream + createPositionCache)', () => {
  it('computes position cache offsets/lookup and renders virtualized items with imperative scroll', () => {
    const cache = createPositionCache(50)
    cache.syncKeys(['k0', 'k1', 'k2', 'k3', 'k4'])
    expect(cache.totalHeight()).toBe(250)
    expect(cache.setHeight('k1', 80)).toBe(30)
    expect(cache.offsetOf(2)).toBe(130)
    const range = cache.visibleRange(100, 120, 1)
    expect(range.start).toBeLessThanOrEqual(2)
    expect(range.end).toBeGreaterThanOrEqual(3)

    const ref = createRef<TxConversationStreamHandle>()
    const items = [
      { id: 'a', text: 'First turn' },
      { id: 'b', text: 'Second turn' },
      { id: 'c', text: 'Live streaming turn' },
    ]
    const loadOlder = vi.fn().mockRejectedValueOnce(new Error('Network offline'))

    const { container, unmount } = mount(
      <TxConversationStream
        ref={ref}
        items={items}
        itemKey="id"
        hasMoreInitial
        loadOlder={loadOlder}
        renderItem={({ item }) => <div className="turn">{item.text}</div>}
      />,
    )

    expect(container.querySelectorAll('.turn').length).toBeGreaterThanOrEqual(1)
    expect(container.querySelector('.tx-conversation-stream__live')?.textContent).toContain('Live streaming turn')

    act(() => {
      ref.current?.scrollToIndex(0)
      ref.current?.scrollToBottom('instant')
    })

    unmount()
  })
})

describe('12. flowchart (TxFlowchart + geometry helpers)', () => {
  it('renders nodes, edges, statuses, HUD pan/zoom controls, minimap, and selection', () => {
    const nodes: FlowNode[] = [
      { id: 'n1', title: 'Input', label: 'Trigger', x: 100, y: 40, status: 'success', tone: 'green' },
      { id: 'n2', title: 'Agent', label: 'LLM', x: 100, y: 200, status: 'running', tone: 'accent' },
    ]
    const edges: FlowEdge[] = [
      { id: 'e1', from: 'n1', to: 'n2', label: 'tokens', pulse: true, type: 'bezier' },
    ]

    const boxA = { id: 'n1', x: 100, y: 40, width: 200, height: 60 }
    const boxB = { id: 'n2', x: 100, y: 200, width: 200, height: 60 }
    const edgeGeo = computeEdgeGeometry(boxA, boxB, 'vertical', 'bezier', 'arrow')
    expect(edgeGeo.d).toContain('M ')
    expect(edgeGeo.arrowPath).toBeTruthy()

    const fit = computeFitViewport([boxA, boxB], 800, 500, 0.4, 2)
    expect(fit.zoom).toBeGreaterThan(0)

    expect(
      computeSnapGuides(
        { id: 'n1', x: 100, y: 40, width: 200, height: 60 },
        [{ id: 'n2', x: 102, y: 200, width: 200, height: 60 }],
      ).length,
    ).toBeGreaterThan(0)

    const proj = computeMinimapProjection([boxA, boxB], { x: 0, y: 0, zoom: 1 }, 800, 500)
    expect(proj.viewBox).toBeTruthy()

    const ref = createRef<TxFlowchartHandle>()
    const onNodeClick = vi.fn()
    const onViewportChange = vi.fn()

    const { container } = mount(
      <TxFlowchart
        ref={ref}
        nodes={nodes}
        edges={edges}
        selectedId="n1"
        controls
        minimap
        ports
        onNodeClick={onNodeClick}
        onViewportChange={onViewportChange}
      />,
    )

    const renderedNodes = container.querySelectorAll<HTMLElement>('[data-flow-node]')
    expect(renderedNodes).toHaveLength(2)
    expect(renderedNodes[0]?.classList.contains('is-selected')).toBe(true)
    expect(renderedNodes[0]?.classList.contains('is-status-success')).toBe(true)
    expect(renderedNodes[1]?.classList.contains('is-status-running')).toBe(true)
    expect(container.querySelectorAll('.tx-bui-flowchart__edge')).toHaveLength(1)
    expect(container.querySelector('.tx-bui-flowchart__minimap')).toBeTruthy()

    act(() => {
      renderedNodes[1]?.click()
    })
    expect(onNodeClick).toHaveBeenCalledWith(expect.objectContaining({ id: 'n2' }))

    const hudButtons = container.querySelectorAll<HTMLButtonElement>('.tx-bui-flowchart__hud-btn')
    expect(hudButtons.length).toBeGreaterThanOrEqual(4)
    act(() => {
      ref.current?.zoomIn()
      ref.current?.fitView()
      ref.current?.resetView()
    })
    expect(onViewportChange).toHaveBeenCalled()
  })
})

describe('13. stream-element (TxStreamElement + parseStreamMarkdown)', () => {
  it('parses markdown into parts and streams with citations, skip/replay, and custom part rendering', () => {
    const parsed = parseStreamMarkdown('## Title\n\nBody text [1]\n\n- Item A\n\n```ts\nconst n = 1\n```')
    expect(parsed.some(p => p.type === 'heading')).toBe(true)
    expect(parsed.some(p => p.type === 'list')).toBe(true)
    expect(parsed.some(p => p.type === 'code')).toBe(true)

    const ref = createRef<TxStreamElementHandle>()
    const onDone = vi.fn()
    const onCite = vi.fn()

    const { container, rerender } = mount(
      <TxStreamElement
        ref={ref}
        parts={[
          { type: 'heading', depth: 2, inlines: ['Answer'] },
          { type: 'paragraph', inlines: ['Verified by docs ', { cite: 1 }, '.'] },
          { type: 'custom', name: 'card-1', data: { badge: 'OK' } },
        ]}
        sources={[{ title: 'Spec', url: 'https://example.com/spec' }]}
        streaming
        renderPart={({ part }) => <div className="custom-part">{String((part.data as { badge: string }).badge)}</div>}
        renderFooter={({ done }) => <span className="footer-state">{done ? 'settled' : 'live'}</span>}
        onDone={onDone}
        onCite={onCite}
      />,
    )

    rerender(
      <TxStreamElement
        ref={ref}
        parts={[
          { type: 'heading', depth: 2, inlines: ['Answer'] },
          { type: 'paragraph', inlines: ['Verified by docs ', { cite: 1 }, '.'] },
          { type: 'custom', name: 'card-1', data: { badge: 'OK' } },
        ]}
        sources={[{ title: 'Spec', url: 'https://example.com/spec' }]}
        streaming={false}
        renderPart={({ part }) => <div className="custom-part">{String((part.data as { badge: string }).badge)}</div>}
        renderFooter={({ done }) => <span className="footer-state">{done ? 'settled' : 'live'}</span>}
        onDone={onDone}
        onCite={onCite}
      />,
    )

    act(() => {
      ref.current?.skip()
    })
    expect(onDone).toHaveBeenCalled()
    expect(container.querySelector('.custom-part')?.textContent).toBe('OK')
    expect(container.querySelector('.footer-state')?.textContent).toBe('settled')

    const citeBtn = container.querySelector<HTMLButtonElement>('.tx-stream-text__cite')
    if (citeBtn) {
      act(() => {
        citeBtn.click()
      })
      expect(onCite).toHaveBeenCalled()
    }
  })
})

describe('14. stream-markdown (TxStreamMarkdown, TxCodeBlock, TxMermaidBlock + utilities)', () => {
  it('speculatively closes inline markup & tables, sanitizes XSS, and enforces remote image policy', () => {
    expect(completeInlineMarkup('Hello **bold')).toBe('Hello **bold**')
    expect(completeTable('| A | B |')).toContain('| --- | --- |')

    expect(isRemoteImage('https://evil.example/a.png')).toBe(true)
    expect(isRemoteImage('/local/a.png')).toBe(false)
    expect(isRemoteImageAllowed('https://evil.example/a.png')).toBe(false)

    const { container } = mount(
      <TxStreamMarkdown
        content={'Hello <script>window.__xss=1</script> **world**\n\n![Remote](https://cdn.example/pic.png)'}
        streaming={false}
      />,
    )

    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('strong')?.textContent).toBe('world')

    expect(container.querySelector('.tx-stream-md__blocked-image')).toBeTruthy()
    expect(container.querySelector('img[src="https://cdn.example/pic.png"]')).toBeNull()

    act(() => {
      allowRemoteImageOnce('https://cdn.example/pic.png')
    })
    expect(isRemoteImageAllowed('https://cdn.example/pic.png')).toBe(true)
    expect(container.querySelector('img[src="https://cdn.example/pic.png"]')).toBeTruthy()
  })

  it('renders TxCodeBlock (run + HTML preview) and TxMermaidBlock (skeleton, custom renderDiagram, fallback)', async () => {
    const onRun = vi.fn()
    const codeTree = mount(
      <TxCodeBlock code="ls -la" lang="sh" runnable onRun={onRun} />,
    )
    const runBtn = codeTree.container.querySelector<HTMLButtonElement>('.tx-code-block__run')!
    act(() => {
      runBtn.click()
    })
    expect(onRun).toHaveBeenCalledWith({ code: 'ls -la', lang: 'sh' })

    const skeletonTree = mount(
      <TxMermaidBlock code="graph TD\nA-->B" closed={false} />,
    )
    expect(skeletonTree.container.querySelector('.tx-mermaid-block__skeleton')).toBeTruthy()

    const renderDiagram = vi.fn().mockResolvedValue('<svg data-testid="diagram"><rect width="10" height="10" /></svg>')
    const diagramTree = mount(
      <TxMermaidBlock code="graph TD\nA-->B" closed renderDiagram={renderDiagram} />,
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(renderDiagram).toHaveBeenCalledTimes(1)
    expect(diagramTree.container.querySelector('svg[data-testid="diagram"]')).toBeTruthy()
  })
})

describe('manifest, SCSS design rules, and zero Vue runtime imports', () => {
  it('declares all 14 AI agent modules with matching tiers and valid exports', () => {
    expect(AI_AGENT_REACT_COMPONENT_IDS).toHaveLength(14)

    const expectedTiers: Record<string, string> = {
      'tool-call-card': 'B',
      'tool-chips': 'B',
      'tool-confirmation': 'B',
      'voice-clip': 'B',
      'code-stream': 'C',
      'agent-screen': 'D',
      'agent-trace': 'D',
      'agents': 'D',
      'ai-elements': 'D',
      'chat': 'D',
      'conversation-stream': 'D',
      'flowchart': 'D',
      'stream-element': 'D',
      'stream-markdown': 'D',
    }

    for (const [id, tier] of Object.entries(expectedTiers)) {
      const entry = AI_AGENT_REACT_MANIFEST[id]
      expect(entry, `Missing manifest entry for ${id}`).toBeDefined()
      expect(entry!.status).toBe('ready')
      expect(entry!.tier).toBe(tier)
      expect(entry!.sampleTsx.length).toBeGreaterThan(10)
      for (const symbol of entry!.exports) {
        expect(
          (AiAgentModule as Record<string, unknown>)[symbol],
          `Export ${symbol} for ${id} is missing`,
        ).toBeDefined()
      }
    }
  })

  it('compiles ai-agent SCSS cleanly, uses --tx-* tokens, keeps markdown selectable, and has zero Vue runtime imports', () => {
    const scssPath = resolve(__dirname, '../styles/ai-agent/index.scss')
    const compiled = compile(scssPath)
    expect(compiled.css.length).toBeGreaterThan(2000)
    expect(compiled.css).toContain('var(--tx-')
    expect(compiled.css).toContain('prefers-reduced-motion')
    expect(compiled.css).not.toMatch(/\.tx-stream-md[^{]*\{[^}]*user-select:\s*none/)

    const dir = resolve(__dirname, '../components/ai-agent')
    const files = readdirSync(dir).filter(f => f.endsWith('.ts') || f.endsWith('.tsx'))
    for (const file of files) {
      const src = readFileSync(resolve(dir, file), 'utf8')
      expect(src, `${file} must not import Vue runtime`).not.toMatch(/from\s+['"]vue['"]/)
      expect(src, `${file} must not import @vue/runtime`).not.toMatch(/from\s+['"]@vue\/runtime/)
    }
  })
})
