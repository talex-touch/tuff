import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import {
  AI_A_BUNDLES,
  AI_BC_BUNDLES,
  AI_D_BUNDLES,
  registerTuffexElements,
  WC_AI_ELEMENT_TAGS,
  WC_AI_ELEMENTS_MANIFEST,
} from '../index'

const ALL_AI_BUNDLES = [...AI_A_BUNDLES, ...AI_BC_BUNDLES, ...AI_D_BUNDLES]

beforeAll(() => {
  registerTuffexElements()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('ai suite custom elements (36 modules / 47 tags)', () => {
  it('registers all 47 AI custom elements and matches WC_AI_ELEMENTS_MANIFEST', () => {
    expect(Object.keys(WC_AI_ELEMENTS_MANIFEST)).toHaveLength(36)
    expect(AI_A_BUNDLES).toHaveLength(8)
    expect(AI_BC_BUNDLES).toHaveLength(23)
    expect(AI_D_BUNDLES).toHaveLength(16)
    expect(ALL_AI_BUNDLES).toHaveLength(47)
    expect(WC_AI_ELEMENT_TAGS).toHaveLength(47)

    const bundleTags = ALL_AI_BUNDLES.map(bundle => bundle.tag).sort()
    expect(bundleTags).toEqual([...WC_AI_ELEMENT_TAGS].sort())

    for (const tag of WC_AI_ELEMENT_TAGS) {
      expect(customElements.get(tag), `Expected ${tag} to be registered`).toBeDefined()
    }
  })

  it('mounts every AI tag without attributes (propDefaults safety) in Light DOM with zero Vue warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const container = document.createElement('div')
      for (const bundle of ALL_AI_BUNDLES) {
        const el = document.createElement(bundle.tag)
        container.appendChild(el)
      }
      document.body.appendChild(container)
      await nextTick()
      await nextTick()

      for (const bundle of ALL_AI_BUNDLES) {
        const el = container.querySelector(bundle.tag)
        expect(el, `Expected ${bundle.tag} to mount`).not.toBeNull()
        expect(el?.shadowRoot, `Expected ${bundle.tag} to render in Light DOM`).toBeNull()
      }

      const warnings = warnSpy.mock.calls.map(args => args.map(String).join(' '))
      const errors = errorSpy.mock.calls.map(args => args.map(String).join(' '))
      expect(warnings).toEqual([])
      expect(errors).toEqual([])
    }
    finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })

  it('renders AI Tier A primitives with prop coercion, slots, events, and exposed methods', async () => {
    const container = document.createElement('div')
    container.innerHTML = `
      <tx-bot-avatar type="clover" state="working" size="48" paused></tx-bot-avatar>
      <tx-context-indicator used-tokens="90000" max-tokens="100000" label="Token budget"></tx-context-indicator>
      <tx-inline-citation source='{"id":"s1","url":"https://tuff.tagzxia.com/docs","title":"Tuff Docs"}'></tx-inline-citation>
      <tx-matrix-loader state="searching" era="crt" size="sm" show-label paused></tx-matrix-loader>
      <tx-miko state="working" size="32" interactive></tx-miko>
      <tx-mode-chip label="Request approval" tone="warning"></tx-mode-chip>
      <tx-thinking-orb state="weaving" size="20" variant="gradient" palette="violet" paused></tx-thinking-orb>
      <tx-working-indicator label="Analyzing" variant="orbit" show-elapsed="false"></tx-working-indicator>
    `
    document.body.appendChild(container)
    await nextTick()

    const bot = container.querySelector('tx-bot-avatar') as (HTMLElement & { canvas?: () => unknown }) | null
    expect(bot?.querySelector('canvas.tx-bot-avatar')).not.toBeNull()
    expect(typeof bot?.canvas).toBe('function')

    const ctx = container.querySelector('tx-context-indicator')!
    const meter = ctx.querySelector('.tx-context-indicator')
    expect(meter?.getAttribute('data-level')).toBe('warning')
    expect(meter?.getAttribute('aria-label')).toBe('Token budget')
    expect(ctx.textContent).toContain('90.0K / 100.0K')

    const citation = container.querySelector('tx-inline-citation')!
    const openSpy = vi.fn()
    citation.addEventListener('open', (e: Event) => openSpy((e as CustomEvent).detail))
    citation.querySelector<HTMLAnchorElement>('a.tx-bui-inline-citation')?.click()
    await nextTick()
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy.mock.calls[0]?.[0]).toMatchObject({ id: 's1', title: 'Tuff Docs' })

    const loader = container.querySelector('tx-matrix-loader') as (HTMLElement & { renderFrame?: () => void }) | null
    expect(loader?.querySelector('.tx-matrix-loader')?.getAttribute('data-era')).toBe('crt')
    expect(loader?.textContent).toContain('Searching')
    expect(typeof loader?.renderFrame).toBe('function')

    const miko = container.querySelector('tx-miko')!
    const mikoClickSpy = vi.fn()
    miko.addEventListener('click', (e: Event) => {
      if (e instanceof CustomEvent)
        mikoClickSpy(e.detail)
    })
    miko.querySelector<HTMLElement>('.tx-miko')?.click()
    await nextTick()
    expect(mikoClickSpy).toHaveBeenCalledTimes(1)

    const chip = container.querySelector('tx-mode-chip')!
    expect(chip.querySelector('button.tx-mode-chip.is-warning')).not.toBeNull()
    expect(chip.textContent).toContain('Request approval')

    const orb = container.querySelector('tx-thinking-orb')!
    expect(orb.querySelector('canvas.tx-thinking-orb')).not.toBeNull()

    const working = container.querySelector('tx-working-indicator')!
    expect(working.querySelector('.tx-bui-working-indicator.is-orbit')).not.toBeNull()
    expect(working.textContent).toContain('Analyzing')
  })

  it('supports AI Tier B interactive cards, disclosures, confirmations, and chips', async () => {
    const container = document.createElement('div')
    container.innerHTML = `
      <tx-approval-card
        auto-advance="false"
        questions='[{"id":"env","question":"Target env?","options":[{"value":"staging","label":"Staging"},{"value":"prod","label":"Prod"}]}]'
      ></tx-approval-card>
      <tx-attachment-tray
        removable
        attachments='[{"kind":"file","id":"f1","name":"spec.md","size":2048}]'
      ></tx-attachment-tray>
      <tx-attachment-chip
        removable
        attachment='{"kind":"file","id":"f2","name":"notes.txt","size":512}'
      ></tx-attachment-chip>
      <tx-chain-of-thought
        default-open="false"
        steps='[{"id":"s1","kind":"thinking","title":"Analyze","status":"done"}]'
      ></tx-chain-of-thought>
      <tx-choice-card
        steps='[{"id":"st1","title":"Pick runtime","options":[{"id":"wc","label":"Web Components","description":"Light DOM"}]}]'
      ></tx-choice-card>
      <tx-context-cards
        total="8"
        chunks='[{"id":"c1","title":"Doc A","body":"Body A","source":{"name":"README.md","badge":"MD"}}]'
      ></tx-context-cards>
      <tx-context-chunk
        chunk='{"id":"c2","title":"Doc B","body":"Body B","source":{"name":"GUIDE.md","badge":"MD"}}'
      ></tx-context-chunk>
      <tx-fine-tune-card
        values='{"layout":"grid","width":400,"height":200,"radius":8,"opacity":90,"type":"card"}'
        type-options='[{"value":"card","label":"Card"}]'
      ></tx-fine-tune-card>
      <tx-message-actions copy-text="Hello" regenerable speakable>
        <span class="custom-action">Extra</span>
      </tx-message-actions>
      <tx-reasoning-disclosure text="Thought trace" duration-ms="1200"></tx-reasoning-disclosure>
      <tx-recommendation-card
        title="Adopt WC"
        options='[{"key":"wc","text":"Wrap all 36 AI modules.","short":"WC","confidence":"high","label":"High","cta":"Confirm"}]'
      ></tx-recommendation-card>
      <tx-sources default-open sources='[{"id":"src1","url":"https://example.com","title":"Example"}]'></tx-sources>
      <tx-suggestion-chips suggestions='[{"id":"sg1","text":"Explain diff"}]'></tx-suggestion-chips>
      <tx-task-rows rows='[{"id":"tr1","label":"Build","status":"done","details":[{"label":"Chunks","meta":"4"}]}]'></tx-task-rows>
      <tx-tool-call-card
        default-expanded
        show-retry
        tool-call='{"type":"tool-call","id":"tc1","name":"search","status":"error","error":"Timeout"}'
      ></tx-tool-call-card>
      <tx-tool-chips
        rows='[{"id":"r1","label":"Read","chip":"index.ts","icon":"read","detail":[{"text":"line 1"}]}]'
        diffs='[{"file":"a.ts","add":3,"del":1}]'
      ></tx-tool-chips>
      <tx-diff-chips diffs='[{"file":"b.ts","add":5,"del":0}]'></tx-diff-chips>
      <tx-tool-confirmation tool-name="exec_shell" summary="Run tests" risk="execute"></tx-tool-confirmation>
      <tx-voice-clip duration-ms="8000" peaks='[0.2,0.7,0.4]'></tx-voice-clip>
    `
    document.body.appendChild(container)
    await nextTick()

    // approval-card answer & submit
    const approval = container.querySelector('tx-approval-card')!
    const answerSpy = vi.fn()
    const submitSpy = vi.fn()
    approval.addEventListener('answer', (e: Event) => answerSpy((e as CustomEvent).detail))
    approval.addEventListener('submit', (e: Event) => submitSpy((e as CustomEvent).detail))
    approval.querySelector<HTMLButtonElement>('.tx-bui-approval-card__option')?.click()
    await nextTick()
    expect(answerSpy).toHaveBeenCalledTimes(1)
    expect(answerSpy.mock.calls[0]?.[0]).toMatchObject({ questionId: 'env', values: ['staging'] })

    // attachment-tray & chip
    const tray = container.querySelector('tx-attachment-tray')!
    expect(tray.textContent).toContain('spec.md')
    const chipRemoveSpy = vi.fn()
    const chipEl = container.querySelector('tx-attachment-chip')!
    chipEl.addEventListener('remove', (e: Event) => chipRemoveSpy((e as CustomEvent).detail))
    chipEl.querySelector<HTMLButtonElement>('.tx-attachment-chip__action')?.click()
    await nextTick()
    expect(chipRemoveSpy).toHaveBeenCalledWith('f2')

    // chain-of-thought toggle
    const cot = container.querySelector('tx-chain-of-thought')!
    const cotToggle = vi.fn()
    cot.addEventListener('toggle', (e: Event) => cotToggle((e as CustomEvent).detail))
    cot.querySelector<HTMLButtonElement>('.tx-chain-of-thought__header')?.click()
    await nextTick()
    expect(cotToggle).toHaveBeenCalledWith(true)

    // choice-card select
    const choice = container.querySelector('tx-choice-card')!
    const choiceSelect = vi.fn()
    choice.addEventListener('select', (e: Event) => choiceSelect((e as CustomEvent).detail))
    choice.querySelector<HTMLButtonElement>('.tx-choice-card__option')?.click()
    await nextTick()
    expect(choiceSelect).toHaveBeenCalledTimes(1)
    expect(choiceSelect.mock.calls[0]?.[0]?.option?.id).toBe('wc')

    // context-cards & context-chunk
    expect(container.querySelector('tx-context-cards')?.textContent).toContain('Doc A')
    expect(container.querySelector('tx-context-chunk')?.textContent).toContain('Doc B')

    // fine-tune-card
    expect(container.querySelector('tx-fine-tune-card .tx-bui-fine-tune-card')).not.toBeNull()

    // message-actions
    const actions = container.querySelector('tx-message-actions')!
    expect(actions.querySelector('.custom-action')?.textContent).toBe('Extra')
    const regenSpy = vi.fn()
    actions.addEventListener('regenerate', regenSpy)
    actions.querySelector<HTMLButtonElement>('button[aria-label="Regenerate"]')?.click()
    await nextTick()
    expect(regenSpy).toHaveBeenCalledTimes(1)

    // reasoning-disclosure
    const reasoning = container.querySelector('tx-reasoning-disclosure')!
    const reasoningToggle = vi.fn()
    reasoning.addEventListener('toggle', (e: Event) => reasoningToggle((e as CustomEvent).detail))
    reasoning.querySelector<HTMLButtonElement>('.tx-reasoning-disclosure__header')?.click()
    await nextTick()
    expect(reasoningToggle).toHaveBeenCalledWith(true)

    // recommendation-card
    const rec = container.querySelector('tx-recommendation-card')!
    const acceptSpy = vi.fn()
    rec.addEventListener('accept', (e: Event) => acceptSpy((e as CustomEvent).detail))
    const ctaBtn = Array.from(rec.querySelectorAll('button')).find(b => b.textContent?.includes('Confirm'))
    ctaBtn?.click()
    await nextTick()
    expect(acceptSpy).toHaveBeenCalledTimes(1)
    expect(acceptSpy.mock.calls[0]?.[0]?.key).toBe('wc')

    // sources
    const sources = container.querySelector('tx-sources')!
    const sourceOpen = vi.fn()
    sources.addEventListener('open', (e: Event) => sourceOpen((e as CustomEvent).detail))
    sources.querySelector<HTMLAnchorElement>('a')?.click()
    await nextTick()
    expect(sourceOpen).toHaveBeenCalledTimes(1)

    // suggestion-chips
    const suggestions = container.querySelector('tx-suggestion-chips')!
    const sugSpy = vi.fn()
    suggestions.addEventListener('select', (e: Event) => sugSpy((e as CustomEvent).detail))
    suggestions.querySelector<HTMLButtonElement>('button')?.click()
    await nextTick()
    expect(sugSpy.mock.calls[0]?.[0]).toMatchObject({ id: 'sg1', text: 'Explain diff' })

    // task-rows
    const taskRows = container.querySelector('tx-task-rows')!
    expect(taskRows.textContent).toContain('Build')

    // tool-call-card retry
    const toolCard = container.querySelector('tx-tool-call-card')!
    const retrySpy = vi.fn()
    toolCard.addEventListener('retry', (e: Event) => retrySpy((e as CustomEvent).detail))
    const retryBtn = Array.from(toolCard.querySelectorAll('button')).find(b => b.textContent?.includes('Retry'))
    retryBtn?.click()
    await nextTick()
    expect(retrySpy).toHaveBeenCalledWith('tc1')

    // tool-chips & diff-chips
    const toolChips = container.querySelector('tx-tool-chips') as (HTMLElement & { expandAll?: () => void }) | null
    expect(typeof toolChips?.expandAll).toBe('function')
    const diffChips = container.querySelector('tx-diff-chips')!
    const diffSelect = vi.fn()
    diffChips.addEventListener('select', (e: Event) => diffSelect((e as CustomEvent).detail))
    diffChips.querySelector<HTMLButtonElement>('.tx-bui-diff-chips__chip')?.click()
    await nextTick()
    expect(diffSelect.mock.calls[0]?.[0]?.file).toBe('b.ts')

    // tool-confirmation never auto-approves; emits approve/deny on explicit click
    const confirm = container.querySelector('tx-tool-confirmation')!
    const approveSpy = vi.fn()
    const denySpy = vi.fn()
    confirm.addEventListener('approve', (e: Event) => approveSpy((e as CustomEvent).detail))
    confirm.addEventListener('deny', (e: Event) => denySpy((e as CustomEvent).detail))
    expect(approveSpy).not.toHaveBeenCalled()
    expect(denySpy).not.toHaveBeenCalled()
    const allowBtn = Array.from(confirm.querySelectorAll('button')).find(b => b.textContent?.includes('Allow'))
    allowBtn?.click()
    await nextTick()
    expect(approveSpy).toHaveBeenCalledWith({ remember: false })

    // voice-clip
    const voice = container.querySelector('tx-voice-clip') as (HTMLElement & { play?: () => void, pause?: () => void, toggle?: () => void }) | null
    expect(voice?.querySelector('.tx-voice-clip')).not.toBeNull()
    expect(typeof voice?.toggle).toBe('function')
  })

  it('supports tx-insight-cards renderPage adapter, tx-prompt-bar two-way model, and tx-code-stream slot fallback', async () => {
    const insight = document.createElement('tx-insight-cards') as HTMLElement & {
      pages?: unknown[]
      renderPage?: (page: unknown, index: number) => unknown
      next?: () => void
    }
    insight.pages = [
      { key: 'p1', prose: 'First insight', suggestion: 'Dig deeper' },
      { key: 'p2', prose: 'Second insight', suggestion: 'Compare' },
    ]
    insight.renderPage = (page, index) => {
      const div = document.createElement('div')
      div.className = 'rendered-page'
      div.textContent = `Page ${index + 1}: ${(page as { key: string }).key}`
      return div
    }
    document.body.appendChild(insight)
    await nextTick()
    expect(insight.querySelector('.rendered-page')?.textContent).toBe('Page 1: p1')

    const followUpSpy = vi.fn()
    insight.addEventListener('follow-up', (e: Event) => followUpSpy((e as CustomEvent).detail))
    insight.querySelector<HTMLButtonElement>('.tx-bui-insight-cards__follow-up')?.click()
    await nextTick()
    expect(followUpSpy.mock.calls[0]?.[0]).toMatchObject({ key: 'p1' })

    insight.next?.()
    await nextTick()
    expect(insight.querySelector('.rendered-page')?.textContent).toBe('Page 2: p2')

    const metric = document.createElement('tx-insight-metric')
    metric.setAttribute('label', 'Throughput')
    metric.setAttribute('value', '14.5')
    metric.setAttribute('detail', '+120 req/s')
    document.body.appendChild(metric)
    await nextTick()
    expect(metric.textContent).toContain('Throughput')
    expect(metric.textContent).toContain('14.50%')

    // tx-prompt-bar
    const promptBar = document.createElement('tx-prompt-bar') as HTMLElement & {
      modelValue?: string
      insert?: (text: string) => void
    }
    promptBar.setAttribute('placeholder', 'Ask AI')
    promptBar.innerHTML = `<span slot="toolbar-left" class="left-slot">Mode</span>`
    document.body.appendChild(promptBar)
    await nextTick()
    expect(promptBar.querySelector('.left-slot')?.textContent).toBe('Mode')

    const sendSpy = vi.fn()
    promptBar.addEventListener('send', (e: Event) => sendSpy((e as CustomEvent).detail))
    promptBar.insert?.('Ship AI Suite')
    await nextTick()
    expect(promptBar.modelValue).toBe('Ship AI Suite')
    const sendBtn = promptBar.querySelector<HTMLButtonElement>('button[aria-label="Send"]')
    sendBtn?.click()
    await nextTick()
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy.mock.calls[0]?.[0]?.text).toBe('Ship AI Suite')

    // tx-code-stream with Light DOM code text fallback
    const codeStream = document.createElement('tx-code-stream') as HTMLElement & {
      skip?: () => void
      replay?: () => void
    }
    codeStream.setAttribute('lang', 'ts')
    codeStream.setAttribute('filename', 'demo.ts')
    codeStream.textContent = '\nconst answer = 42\n'
    document.body.appendChild(codeStream)
    await nextTick()
    expect(codeStream.textContent).toContain('demo.ts')
    expect(codeStream.textContent).toContain('const answer = 42')
    expect(typeof codeStream.skip).toBe('function')
    expect(typeof codeStream.replay).toBe('function')
  })

  it('supports Tier D adapters and composite AI surfaces (conversation-stream, flowchart, chat, agents, ai-elements, agent-screen, agent-trace, stream-element, stream-markdown)', async () => {
    // 1. tx-conversation-stream with renderItem returning DOM nodes
    const convStream = document.createElement('tx-conversation-stream') as HTMLElement & {
      items?: unknown[]
      renderItem?: (item: unknown, index: number) => unknown
      scrollToBottom?: () => void
      atBottom?: () => boolean
    }
    convStream.items = [
      { id: '1', content: 'First message' },
      { id: '2', content: 'Second message' },
    ]
    convStream.renderItem = (item, idx) => {
      const node = document.createElement('p')
      node.className = 'stream-row'
      node.textContent = `#${idx}: ${(item as { content: string }).content}`
      return node
    }
    document.body.appendChild(convStream)
    await nextTick()
    expect(convStream.querySelectorAll('.stream-row').length).toBeGreaterThanOrEqual(1)
    expect(convStream.textContent).toContain('#0: First message')
    expect(typeof convStream.scrollToBottom).toBe('function')
    expect(typeof convStream.atBottom?.()).toBe('boolean')

    // 2. tx-flowchart built-in card rendering + renderNode adapter + exposed methods
    const flowchart = document.createElement('tx-flowchart') as HTMLElement & {
      nodes?: unknown[]
      edges?: unknown[]
      getViewport?: () => { x: number, y: number, zoom: number }
      renderNode?: (node: unknown, index: number) => unknown
    }
    flowchart.nodes = [
      { id: 'n1', label: 'Start', x: 120, y: 20, title: 'Ingest' },
      { id: 'n2', label: 'End', x: 120, y: 160, title: 'Emit' },
    ]
    flowchart.edges = [{ from: 'n1', to: 'n2', markerEnd: 'arrow' }]
    document.body.appendChild(flowchart)
    await nextTick()
    expect(flowchart.textContent).toContain('Ingest')
    expect(flowchart.textContent).toContain('Emit')
    expect(flowchart.getViewport?.()).toEqual({ x: 0, y: 0, zoom: 1 })

    const customFlow = document.createElement('tx-flowchart') as HTMLElement & {
      nodes?: unknown[]
      renderNode?: (node: unknown) => unknown
    }
    customFlow.nodes = [{ id: 'c1', x: 100, y: 20, title: 'Custom' }]
    customFlow.renderNode = (node) => {
      const span = document.createElement('span')
      span.className = 'custom-flow-node'
      span.textContent = `Node:${(node as { id: string }).id}`
      return span
    }
    document.body.appendChild(customFlow)
    await nextTick()
    expect(customFlow.querySelector('.custom-flow-node')?.textContent).toBe('Node:c1')

    // 3. tx-agent-screen + tx-agent-trace
    const screen = document.createElement('tx-agent-screen')
    screen.setAttribute('src', 'https://example.com/screen.png')
    screen.setAttribute('alt', 'Workspace')
    screen.setAttribute('label', 'Live view')
    screen.innerHTML = `<span slot="overlay" class="screen-badge">REC</span>`
    document.body.appendChild(screen)
    await nextTick()
    expect(screen.querySelector('img')?.getAttribute('alt')).toBe('Workspace')
    expect(screen.querySelector('.screen-badge')?.textContent).toBe('REC')

    const trace = document.createElement('tx-agent-trace')
    trace.setAttribute('variant', 'steps')
    trace.setAttribute('default-open', 'true')
    trace.setAttribute('rows', JSON.stringify([{ id: 'r1', primary: 'Inspect code', status: 'done' }]))
    document.body.appendChild(trace)
    await nextTick()
    expect(trace.textContent).toContain('Inspect code')

    // 4. tx-agents-list & tx-agent-item (native `id` attr observation)
    const agentsList = document.createElement('tx-agents-list')
    agentsList.setAttribute('agents', JSON.stringify([{ id: 'ag1', name: 'Verifier', description: 'Audits PRs' }]))
    const agentSelect = vi.fn()
    agentsList.addEventListener('select', (e: Event) => agentSelect((e as CustomEvent).detail))
    document.body.appendChild(agentsList)
    await nextTick()
    expect(agentsList.textContent).toContain('Verifier')
    agentsList.querySelector<HTMLElement>('.tx-agent-item')?.click()
    await nextTick()
    expect(agentSelect).toHaveBeenCalledWith('ag1')

    const agentItem = document.createElement('tx-agent-item')
    agentItem.setAttribute('id', 'standalone-agent')
    agentItem.setAttribute('name', 'Solo Bot')
    const itemSelect = vi.fn()
    agentItem.addEventListener('select', (e: Event) => itemSelect((e as CustomEvent).detail))
    document.body.appendChild(agentItem)
    await nextTick()
    agentItem.querySelector<HTMLElement>('.tx-agent-item')?.click()
    await nextTick()
    expect(itemSelect).toHaveBeenCalledWith('standalone-agent')

    // 5. tx-ai-conversation & tx-ai-message
    const aiConv = document.createElement('tx-ai-conversation')
    aiConv.setAttribute('markdown', 'false')
    aiConv.setAttribute('messages', JSON.stringify([
      { id: 'm1', role: 'user', content: 'Hello AI' },
      { id: 'm2', role: 'assistant', content: 'Hello human' },
    ]))
    document.body.appendChild(aiConv)
    await nextTick()
    expect(aiConv.textContent).toContain('Hello AI')
    expect(aiConv.textContent).toContain('Hello human')

    const aiMsg = document.createElement('tx-ai-message')
    aiMsg.setAttribute('markdown', 'false')
    aiMsg.setAttribute('message', JSON.stringify({
      id: 'm3',
      role: 'assistant',
      content: 'Fallback',
      parts: [
        { type: 'text', text: 'Part text' },
        { type: 'sources', sources: [{ id: 's1', url: 'https://tuff.tagzxia.com', title: 'Tuff' }] },
      ],
    }))
    document.body.appendChild(aiMsg)
    await nextTick()
    expect(aiMsg.textContent).toContain('Part text')

    // 6. tx-chat-list, tx-chat-message, tx-chat-composer, tx-typing-indicator
    const chatList = document.createElement('tx-chat-list') as HTMLElement & {
      messages?: unknown[]
      markdown?: boolean
      renderItem?: (message: unknown, index: number) => unknown
    }
    chatList.markdown = false
    chatList.messages = [{ id: 'cm1', role: 'assistant', content: 'Chat reply' }]
    document.body.appendChild(chatList)
    await nextTick()
    expect(chatList.textContent).toContain('Chat reply')

    const customChat = document.createElement('tx-chat-list') as HTMLElement & {
      messages?: unknown[]
      renderItem?: (message: unknown, index: number) => unknown
    }
    customChat.messages = [{ id: 'cm2', role: 'user', content: 'Custom row' }]
    customChat.renderItem = msg => `Rendered: ${(msg as { content: string }).content}`
    document.body.appendChild(customChat)
    await nextTick()
    expect(customChat.textContent).toContain('Rendered: Custom row')

    const composer = document.createElement('tx-chat-composer')
    composer.setAttribute('model-value', 'Draft prompt')
    const composerSend = vi.fn()
    composer.addEventListener('send', (e: Event) => composerSend((e as CustomEvent).detail))
    document.body.appendChild(composer)
    await nextTick()
    composer.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.click()
    await nextTick()
    expect(composerSend).toHaveBeenCalledWith({ text: 'Draft prompt' })

    const typing = document.createElement('tx-typing-indicator')
    typing.setAttribute('variant', 'bars')
    typing.setAttribute('text', 'Generating…')
    document.body.appendChild(typing)
    await nextTick()
    expect(typing.textContent).toContain('Generating…')

    // 7. tx-stream-element (Light DOM fallback + part-* dynamic slot)
    const streamEl = document.createElement('tx-stream-element') as HTMLElement & {
      parts?: unknown[]
      skip?: () => void
    }
    streamEl.parts = [
      { type: 'paragraph', inlines: [{ type: 'text', text: 'Streamed paragraph' }] },
      { type: 'custom', name: 'banner', props: { text: 'Banner' } },
    ]
    streamEl.innerHTML = `<div slot="part-banner" class="custom-part-banner">Custom Slot Part</div>`
    document.body.appendChild(streamEl)
    await nextTick()
    streamEl.skip?.()
    await nextTick()
    expect(streamEl.textContent).toContain('Streamed paragraph')
    expect(streamEl.querySelector('.custom-part-banner')?.textContent).toBe('Custom Slot Part')

    // 8. tx-stream-markdown, tx-code-block, tx-mermaid-block
    const streamMd = document.createElement('tx-stream-markdown')
    streamMd.setAttribute('sanitize', 'false')
    streamMd.textContent = '## Stream Heading\n\nHello **AI**'
    document.body.appendChild(streamMd)
    await nextTick()
    expect(streamMd.querySelector('h2')?.textContent).toBe('Stream Heading')
    expect(streamMd.querySelector('strong')?.textContent).toBe('AI')

    const codeBlock = document.createElement('tx-code-block')
    codeBlock.setAttribute('lang', 'bash')
    codeBlock.setAttribute('runnable', 'true')
    codeBlock.textContent = '\necho "hi"\n'
    const runSpy = vi.fn()
    codeBlock.addEventListener('run', (e: Event) => runSpy((e as CustomEvent).detail))
    document.body.appendChild(codeBlock)
    await nextTick()
    expect(codeBlock.textContent).toContain('echo "hi"')
    const runBtn = Array.from(codeBlock.querySelectorAll('button')).find(b => b.textContent?.includes('Run'))
    runBtn?.click()
    await nextTick()
    expect(runSpy).toHaveBeenCalledTimes(1)

    const mermaidBlock = document.createElement('tx-mermaid-block')
    mermaidBlock.setAttribute('code', 'graph TD; A-->B;')
    document.body.appendChild(mermaidBlock)
    await nextTick()
    expect(mermaidBlock.querySelector('.tx-mermaid-block')).not.toBeNull()
  })
})
