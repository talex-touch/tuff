import type { WcElementManifestEntry } from './manifest'

export type WcAiComponentId
  // AI tier A (8)
  = | 'bot-avatar'
    | 'context-indicator'
    | 'inline-citation'
    | 'matrix-loader'
    | 'miko'
    | 'mode-chip'
    | 'thinking-orb'
    | 'working-indicator'
    // AI tier B (18)
    | 'approval-card'
    | 'attachment-tray'
    | 'chain-of-thought'
    | 'choice-card'
    | 'context-cards'
    | 'fine-tune-card'
    | 'insight-cards'
    | 'message-actions'
    | 'prompt-bar'
    | 'reasoning-disclosure'
    | 'recommendation-card'
    | 'sources'
    | 'suggestion-chips'
    | 'task-rows'
    | 'tool-call-card'
    | 'tool-chips'
    | 'tool-confirmation'
    | 'voice-clip'
    // AI tier C (1)
    | 'code-stream'
    // AI tier D (9)
    | 'agent-screen'
    | 'agent-trace'
    | 'agents'
    | 'ai-elements'
    | 'chat'
    | 'conversation-stream'
    | 'flowchart'
    | 'stream-element'
    | 'stream-markdown'

export type TuffexAiElementTagName
  // AI tier A (8 tags)
  = | 'tx-bot-avatar'
    | 'tx-context-indicator'
    | 'tx-inline-citation'
    | 'tx-matrix-loader'
    | 'tx-miko'
    | 'tx-mode-chip'
    | 'tx-thinking-orb'
    | 'tx-working-indicator'
    // AI tier B & C (23 tags)
    | 'tx-approval-card'
    | 'tx-attachment-tray'
    | 'tx-attachment-chip'
    | 'tx-chain-of-thought'
    | 'tx-choice-card'
    | 'tx-code-stream'
    | 'tx-context-cards'
    | 'tx-context-chunk'
    | 'tx-fine-tune-card'
    | 'tx-insight-cards'
    | 'tx-insight-metric'
    | 'tx-message-actions'
    | 'tx-prompt-bar'
    | 'tx-reasoning-disclosure'
    | 'tx-recommendation-card'
    | 'tx-sources'
    | 'tx-suggestion-chips'
    | 'tx-task-rows'
    | 'tx-tool-call-card'
    | 'tx-tool-chips'
    | 'tx-diff-chips'
    | 'tx-tool-confirmation'
    | 'tx-voice-clip'
    // AI tier D (16 tags)
    | 'tx-agent-screen'
    | 'tx-agent-trace'
    | 'tx-agents-list'
    | 'tx-agent-item'
    | 'tx-ai-conversation'
    | 'tx-ai-message'
    | 'tx-chat-list'
    | 'tx-chat-message'
    | 'tx-chat-composer'
    | 'tx-typing-indicator'
    | 'tx-conversation-stream'
    | 'tx-flowchart'
    | 'tx-stream-element'
    | 'tx-stream-markdown'
    | 'tx-code-block'
    | 'tx-mermaid-block'

export const WC_AI_ELEMENTS_MANIFEST: Record<WcAiComponentId, WcElementManifestEntry> = {
  // --- AI Tier A (8) ---
  'bot-avatar': {
    id: 'bot-avatar',
    tag: 'tx-bot-avatar',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxBotAvatarElement',
    defineHelper: 'defineTxBotAvatar',
    props: ['type', 'face', 'state', 'size', 'color', 'ink', 'brightness', 'saturation', 'speed', 'paused', 'seed', 'shading', 'shadow', 'highlight', 'depth', 'light', 'rim', 'spread', 'interactive', 'theme', 'turn', 'whirl', 'whirlSize', 'whirlWidth', 'whirlLength', 'whirlTilt', 'jumpHeight', 'jumpTime', 'jumpStretch', 'jumpSquash', 'jumpSquashTime', 'jumpSquashEase', 'jumpGroundTime', 'jumpGroundEase', 'jumpRiseTime', 'jumpRiseEase', 'jumpClickSquashTime', 'jumpSpin', 'jumpLean', 'jumpEvery', 'jumpLand', 'ariaLabel'],
    events: [],
    slots: [],
    sampleHtml: `<tx-bot-avatar type="clover" state="working" size="64"></tx-bot-avatar>`,
  },
  'context-indicator': {
    id: 'context-indicator',
    tag: 'tx-context-indicator',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxContextIndicatorElement',
    defineHelper: 'defineTxContextIndicator',
    props: ['usedTokens', 'maxTokens', 'label', 'formatter'],
    events: [],
    slots: ['detail'],
    sampleHtml: `<tx-context-indicator used-tokens="24500" max-tokens="128000"></tx-context-indicator>`,
  },
  'inline-citation': {
    id: 'inline-citation',
    tag: 'tx-inline-citation',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxInlineCitationElement',
    defineHelper: 'defineTxInlineCitation',
    props: ['source', 'label', 'appear'],
    events: ['open'],
    slots: ['default', 'icon'],
    sampleHtml: `<tx-inline-citation source='{"id":"s1","url":"https://tuff.tagzxia.com","title":"Tuff Docs"}'></tx-inline-citation>`,
  },
  'matrix-loader': {
    id: 'matrix-loader',
    tag: 'tx-matrix-loader',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxMatrixLoaderElement',
    defineHelper: 'defineTxMatrixLoader',
    props: ['state', 'size', 'displaySize', 'era', 'shape', 'gridSize', 'bulge', 'taper', 'fill', 'speed', 'intensity', 'noise', 'noiseFrequency', 'fxStrength', 'theme', 'color', 'transitionDuration', 'paused', 'time', 'label', 'labels', 'showLabel'],
    events: [],
    slots: [],
    sampleHtml: `<tx-matrix-loader state="thinking" era="oled" size="md" show-label></tx-matrix-loader>`,
  },
  'miko': {
    id: 'miko',
    tag: 'tx-miko',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxMikoElement',
    defineHelper: 'defineTxMiko',
    props: ['state', 'size', 'color', 'labels', 'ariaLabel', 'interactive', 'random', 'randomInterval', 'demon', 'mutationChance'],
    events: ['click', 'state-change', 'update:state', 'mutate'],
    slots: [],
    sampleHtml: `<tx-miko state="working" size="md" interactive></tx-miko>`,
  },
  'mode-chip': {
    id: 'mode-chip',
    tag: 'tx-mode-chip',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxModeChipElement',
    defineHelper: 'defineTxModeChip',
    props: ['label', 'icon', 'tone', 'disabled'],
    events: [],
    slots: [],
    sampleHtml: `<tx-mode-chip label="Request approval" tone="warning"></tx-mode-chip>`,
  },
  'thinking-orb': {
    id: 'thinking-orb',
    tag: 'tx-thinking-orb',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxThinkingOrbElement',
    defineHelper: 'defineTxThinkingOrb',
    props: ['state', 'size', 'displaySize', 'speed', 'paused', 'theme', 'variant', 'palette', 'label'],
    events: [],
    slots: [],
    sampleHtml: `<tx-thinking-orb state="weaving" size="64" variant="gradient" palette="violet"></tx-thinking-orb>`,
  },
  'working-indicator': {
    id: 'working-indicator',
    tag: 'tx-working-indicator',
    status: 'ready',
    tier: 'A',
    elementClass: 'TxWorkingIndicatorElement',
    defineHelper: 'defineTxWorkingIndicator',
    props: ['label', 'variant', 'startedAt', 'showElapsed', 'elapsedFormatter', 'ariaLabel'],
    events: [],
    slots: ['label'],
    sampleHtml: `<tx-working-indicator label="Analyzing workspace" variant="drive"></tx-working-indicator>`,
  },

  // --- AI Tier B & C (19) ---
  'approval-card': {
    id: 'approval-card',
    tag: 'tx-approval-card',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxApprovalCardElement',
    defineHelper: 'defineTxApprovalCard',
    props: ['questions', 'modelValue', 'value', 'index', 'sent', 'open', 'autoAdvance', 'autoAdvanceDelay', 'dismissible', 'ariaLabel', 'sendLabel', 'nextQuestionLabel', 'nextLabel', 'prevLabel', 'dismissLabel', 'reopenLabel', 'sentLabel', 'startOverLabel', 'customPlaceholder', 'customLabel', 'pagerLabelFormatter', 'skippable', 'skipLabel'],
    events: ['update:model-value', 'update:index', 'update:sent', 'update:open', 'answer', 'submit', 'skip', 'dismiss', 'reopen'],
    slots: ['question', 'sent', 'footer-extra'],
    sampleHtml: `<tx-approval-card questions='[{"id":"env","question":"Target deployment environment?","options":[{"value":"staging","label":"Staging"},{"value":"prod","label":"Production"}]}]'></tx-approval-card>`,
  },
  'attachment-tray': {
    id: 'attachment-tray',
    tag: 'tx-attachment-tray',
    relatedTags: ['tx-attachment-chip'],
    status: 'ready',
    tier: 'B',
    elementClass: 'TxAttachmentTrayElement',
    defineHelper: 'defineTxAttachmentTray',
    props: ['attachments', 'removable', 'previewTitle', 'previousLabel', 'nextLabel', 'previousText', 'nextText', 'closeLabel', 'zoomInLabel', 'zoomOutLabel', 'resetLabel', 'failedText', 'removeLabel', 'cancelLabel', 'sizeFormatter', 'openLabelFormatter', 'previewProps'],
    events: ['remove', 'cancel', 'open', 'action'],
    slots: [],
    sampleHtml: `<tx-attachment-tray removable attachments='[{"kind":"file","id":"f1","name":"architecture.md","size":14320}]'></tx-attachment-tray>`,
  },
  'chain-of-thought': {
    id: 'chain-of-thought',
    tag: 'tx-chain-of-thought',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxChainOfThoughtElement',
    defineHelper: 'defineTxChainOfThought',
    props: ['steps', 'streaming', 'defaultOpen', 'label', 'userOpen', 'collapseDelayMs', 'bullets'],
    events: ['toggle'],
    slots: [],
    sampleHtml: `<tx-chain-of-thought default-open steps='[{"id":"1","kind":"thinking","title":"Inspecting workspace","status":"done","durationMs":420},{"id":"2","kind":"tool","title":"Running test suite","status":"done"}]'></tx-chain-of-thought>`,
  },
  'choice-card': {
    id: 'choice-card',
    tag: 'tx-choice-card',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxChoiceCardElement',
    defineHelper: 'defineTxChoiceCard',
    props: ['steps', 'step', 'selected', 'loading', 'loadingRows', 'columns', 'appear', 'selectAdvanceDelay', 'prevLabel', 'nextLabel', 'stepLabel'],
    events: ['update:step', 'select'],
    slots: ['header'],
    sampleHtml: `<tx-choice-card steps='[{"id":"s1","title":"Choose build target","options":[{"id":"esm","label":"ES Modules","description":"Tree-shakeable modern output"},{"id":"wc","label":"Web Components","description":"Framework-agnostic Light DOM"}]}]'></tx-choice-card>`,
  },
  'code-stream': {
    id: 'code-stream',
    tag: 'tx-code-stream',
    status: 'ready',
    tier: 'C',
    elementClass: 'TxCodeStreamElement',
    defineHelper: 'defineTxCodeStream',
    props: ['code', 'lang', 'filename', 'langLabel', 'diff', 'diffToggle', 'defaultView', 'diffLabel', 'revealedLines', 'streaming', 'reveal', 'wordMs', 'maxLagMs', 'drainMs', 'pauseMs', 'reserve', 'paced', 'appear', 'caret', 'lineNumbers', 'theme', 'copyable', 'copyLabel', 'copiedLabel', 'runnable', 'runLabel', 'ranLabel', 'runTitle', 'previewable', 'autoPreview', 'previewScripts', 'previewLabel', 'codeLabel', 'frameLabelFormatter', 'minHeight'],
    events: ['copy', 'run', 'complete', 'state-change', 'done'],
    slots: ['header', 'actions', 'caret'],
    sampleHtml: `<tx-code-stream lang="typescript" filename="index.ts" lang-label="TypeScript" code="export const ready = true"></tx-code-stream>`,
  },
  'context-cards': {
    id: 'context-cards',
    tag: 'tx-context-cards',
    relatedTags: ['tx-context-chunk'],
    status: 'ready',
    tier: 'B',
    elementClass: 'TxContextCardsElement',
    defineHelper: 'defineTxContextCards',
    props: ['chunks', 'title', 'total', 'appear', 'staggerStep', 'chipDelay', 'chipStaggerStep'],
    events: ['open'],
    slots: ['header', 'default', 'chunk', 'chunk-title', 'chunk-body', 'chunk-source'],
    sampleHtml: `<tx-context-cards total="12" chunks='[{"id":"c1","title":"Runtime invariants","body":"The scheduler decides the executor.","chars":"34 chars","source":{"name":"AGENTS.md","badge":"MD"}}]'></tx-context-cards>`,
  },
  'fine-tune-card': {
    id: 'fine-tune-card',
    tag: 'tx-fine-tune-card',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxFineTuneCardElement',
    defineHelper: 'defineTxFineTuneCard',
    props: ['values', 'defaults', 'edited', 'title', 'layoutLabel', 'layoutLabels', 'typeLabel', 'typeOptions', 'typePlaceholder', 'adjustLabel', 'editedLabel', 'fieldLabels', 'valueLabelFormatter', 'ranges', 'disabled'],
    events: ['update:values', 'change'],
    slots: [],
    sampleHtml: `<tx-fine-tune-card values='{"layout":"row","width":320,"height":180,"radius":12,"opacity":100,"type":"card"}' type-options='[{"value":"card","label":"Card"},{"value":"panel","label":"Panel"}]'></tx-fine-tune-card>`,
  },
  'insight-cards': {
    id: 'insight-cards',
    tag: 'tx-insight-cards',
    relatedTags: ['tx-insight-metric'],
    status: 'ready',
    tier: 'B',
    elementClass: 'TxInsightCardsElement',
    defineHelper: 'defineTxInsightCards',
    props: ['pages', 'activeIndex', 'title', 'showCount', 'loop', 'previousLabel', 'nextLabel', 'renderPage'],
    events: ['update:active-index', 'change', 'follow-up'],
    slots: ['default', 'prose', 'follow-up'],
    sampleHtml: `<tx-insight-cards pages='[{"key":"p1","prose":"Latency dropped across p95 builds.","suggestion":"Show breakdown"}]'><tx-insight-metric label="Build Time" value="-18.4" detail="-4.2s"></tx-insight-metric></tx-insight-cards>`,
  },
  'message-actions': {
    id: 'message-actions',
    tag: 'tx-message-actions',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxMessageActionsElement',
    defineHelper: 'defineTxMessageActions',
    props: ['copyText', 'regenerable', 'speakable', 'speakState', 'appear', 'copyLabel', 'copiedLabel', 'regenerateLabel', 'label', 'speakLabel', 'stopSpeakLabel'],
    events: ['copy', 'regenerate', 'speak'],
    slots: ['default'],
    sampleHtml: `<tx-message-actions copy-text="Copied response" regenerable speakable></tx-message-actions>`,
  },
  'prompt-bar': {
    id: 'prompt-bar',
    tag: 'tx-prompt-bar',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxPromptBarElement',
    defineHelper: 'defineTxPromptBar',
    props: ['modelValue', 'value', 'variant', 'placeholder', 'ariaLabel', 'disabled', 'submitting', 'sources', 'commands', 'attachments', 'models', 'model', 'dictatable', 'listening', 'listeningPlaceholder', 'minHeight', 'maxHeight', 'sendOnEnter', 'allowEmptySend', 'clearOnSend', 'sourcesHintText', 'commandsHintText', 'emptyTextFormatter', 'connectText', 'connectedText', 'sendLabel', 'attachLabel', 'modelLabel', 'startDictationLabel', 'stopDictationLabel', 'attachmentFallbackLabel', 'removeAttachmentLabelFormatter', 'surface', 'conversing', 'beamActive', 'voiceGlow', 'voiceLevel', 'trayPlacement', 'trayLabel', 'menuPlacement', 'contextUsage', 'runStatus', 'streaming', 'sendState', 'sendQueues', 'stopLabel', 'stopText', 'queueLabel', 'dictationState', 'dictationBlocked', 'dictationElapsedMs', 'dictationStatusText', 'dictationEscHint', 'readonlyWhileListening'],
    events: ['update:model-value', 'update:model', 'update:listening', 'send', 'stop', 'dictation-cancel', 'attach', 'attachment-remove', 'attachment-add', 'source-select', 'command-select', 'connect-toggle', 'paste', 'focus', 'blur'],
    slots: ['source-icon', 'attachments', 'tray', 'status', 'voice-draft', 'voice-beam', 'toolbar-left', 'mode', 'model', 'actions'],
    sampleHtml: `<tx-prompt-bar placeholder="Ask anything..." dictatable models='[{"key":"flash","name":"Gemini Flash","tag":"Fast"}]' model="flash"></tx-prompt-bar>`,
  },
  'reasoning-disclosure': {
    id: 'reasoning-disclosure',
    tag: 'tx-reasoning-disclosure',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxReasoningDisclosureElement',
    defineHelper: 'defineTxReasoningDisclosure',
    props: ['text', 'streaming', 'durationMs', 'defaultOpen', 'label', 'thinkingLabel', 'durationFormatter'],
    events: ['toggle'],
    slots: [],
    sampleHtml: `<tx-reasoning-disclosure text="Checked all 36 modules and verified slot projection." duration-ms="1400" default-open></tx-reasoning-disclosure>`,
  },
  'recommendation-card': {
    id: 'recommendation-card',
    tag: 'tx-recommendation-card',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxRecommendationCardElement',
    defineHelper: 'defineTxRecommendationCard',
    props: ['title', 'options', 'modelValue', 'value', 'open', 'accepted', 'alternativesLabel', 'otherOptionsLabel', 'acceptedLabel', 'acceptLabel'],
    events: ['update:model-value', 'update:open', 'update:accepted', 'accept', 'select'],
    slots: ['body', 'meter', 'footer-extra'],
    sampleHtml: `<tx-recommendation-card title="Recommended migration" options='[{"key":"wc","text":"Wrap components in Light DOM custom elements.","short":"Light DOM WC","confidence":"high","label":"High confidence","cta":"Apply"}]'></tx-recommendation-card>`,
  },
  'sources': {
    id: 'sources',
    tag: 'tx-sources',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxSourcesElement',
    defineHelper: 'defineTxSources',
    props: ['sources', 'labelFormatter', 'defaultOpen', 'variant'],
    events: ['open'],
    slots: [],
    sampleHtml: `<tx-sources variant="stack" default-open sources='[{"id":"1","url":"https://tuff.tagzxia.com","title":"TuffEx Guide"}]'></tx-sources>`,
  },
  'suggestion-chips': {
    id: 'suggestion-chips',
    tag: 'tx-suggestion-chips',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxSuggestionChipsElement',
    defineHelper: 'defineTxSuggestionChips',
    props: ['suggestions', 'layout'],
    events: ['select'],
    slots: [],
    sampleHtml: `<tx-suggestion-chips suggestions='[{"id":"1","text":"Summarize diff"},{"id":"2","text":"Run unit tests"}]'></tx-suggestion-chips>`,
  },
  'task-rows': {
    id: 'task-rows',
    tag: 'tx-task-rows',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxTaskRowsElement',
    defineHelper: 'defineTxTaskRows',
    props: ['rows', 'variant', 'defaultOpenIds', 'openIds', 'doneText', 'errorText', 'runningText', 'pendingText'],
    events: ['toggle', 'update:open-ids'],
    slots: ['badge', 'detail', 'trailing'],
    sampleHtml: `<tx-task-rows rows='[{"id":"t1","label":"Audit AI exports","status":"done","amount":"36 modules"},{"id":"t2","label":"Run verification","status":"running"}]'></tx-task-rows>`,
  },
  'tool-call-card': {
    id: 'tool-call-card',
    tag: 'tx-tool-call-card',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxToolCallCardElement',
    defineHelper: 'defineTxToolCallCard',
    props: ['toolCall', 'defaultExpanded', 'userOpen', 'autoExpandDelayMs', 'retryLabel', 'pendingLabel', 'runningLabel', 'doneLabel', 'errorLabel', 'inputLabel', 'emptyResultLabel', 'showRetry', 'linesToggleFormatter'],
    events: ['retry', 'toggle'],
    slots: ['icon', 'summary', 'result'],
    sampleHtml: `<tx-tool-call-card default-expanded tool-call='{"type":"tool-call","id":"tc1","name":"search_code","status":"done","summary":"12 matches","output":"Found 12 matches","durationMs":180}'></tx-tool-call-card>`,
  },
  'tool-chips': {
    id: 'tool-chips',
    tag: 'tx-tool-chips',
    relatedTags: ['tx-diff-chips'],
    status: 'ready',
    tier: 'B',
    elementClass: 'TxToolChipsElement',
    defineHelper: 'defineTxToolChips',
    props: ['rows', 'diffs', 'summary', 'summaryFormatter', 'open', 'defaultOpen', 'expandedRows', 'defaultExpandedRows', 'moreCount', 'moreLabelFormatter'],
    events: ['update:open', 'update:expanded-rows', 'toggle', 'row-click', 'diff-click', 'more'],
    slots: ['row-icon', 'chip', 'detail', 'diffs'],
    sampleHtml: `<tx-tool-chips rows='[{"id":"r1","label":"Read","chip":"src/manifest.ts","icon":"read","mono":true}]' diffs='[{"file":"src/manifest-ai.ts","add":42,"del":0}]'></tx-tool-chips>`,
  },
  'tool-confirmation': {
    id: 'tool-confirmation',
    tag: 'tx-tool-confirmation',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxToolConfirmationElement',
    defineHelper: 'defineTxToolConfirmation',
    props: ['toolName', 'summary', 'input', 'risk', 'allowLabel', 'denyLabel', 'rememberLabel', 'riskLabels'],
    events: ['approve', 'deny'],
    slots: [],
    sampleHtml: `<tx-tool-confirmation tool-name="run_command" summary="Run package tests" input="pnpm test" risk="execute"></tx-tool-confirmation>`,
  },
  'voice-clip': {
    id: 'voice-clip',
    tag: 'tx-voice-clip',
    status: 'ready',
    tier: 'B',
    elementClass: 'TxVoiceClipElement',
    defineHelper: 'defineTxVoiceClip',
    props: ['src', 'durationMs', 'peaks', 'disabled', 'playLabel', 'pauseLabel', 'seekLabel', 'unavailableLabel'],
    events: ['play', 'pause', 'ended', 'error'],
    slots: [],
    sampleHtml: `<tx-voice-clip duration-ms="14500" peaks='[0.2,0.5,0.8,0.6,0.3,0.7,0.4]'></tx-voice-clip>`,
  },

  // --- AI Tier D (9) ---
  'agent-screen': {
    id: 'agent-screen',
    tag: 'tx-agent-screen',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxAgentScreenElement',
    defineHelper: 'defineTxAgentScreen',
    props: ['src', 'alt', 'label', 'state', 'cursor', 'ratio', 'ariaLabel', 'loadingLabel', 'expandable', 'teachable', 'teaching', 'expandLabel', 'closeLabel', 'teachLabel', 'stopTeachLabel'],
    events: ['update:teaching', 'expand', 'close'],
    slots: ['default', 'overlay', 'label'],
    sampleHtml: `<tx-agent-screen label="Desktop preview" state="loading" expandable></tx-agent-screen>`,
  },
  'agent-trace': {
    id: 'agent-trace',
    tag: 'tx-agent-trace',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxAgentTraceElement',
    defineHelper: 'defineTxAgentTrace',
    props: ['variant', 'rows', 'query', 'working', 'activeLabel', 'doneLabel', 'moreLabel', 'defaultOpen', 'userOpen', 'selectedId'],
    events: ['toggle', 'open', 'select'],
    slots: ['icon', 'label', 'row'],
    sampleHtml: `<tx-agent-trace variant="steps" default-open rows='[{"id":"1","primary":"Read workspace","secondary":"packages/tuffex-wc","mono":true,"status":"done"}]'></tx-agent-trace>`,
  },
  'agents': {
    id: 'agents',
    tag: 'tx-agents-list',
    relatedTags: ['tx-agent-item'],
    status: 'ready',
    tier: 'D',
    elementClass: 'TxAgentsListElement',
    defineHelper: 'defineTxAgentsList',
    props: ['agents', 'selectedId', 'loading', 'enabledTitle', 'disabledTitle', 'emptyText'],
    events: ['select'],
    slots: [],
    sampleHtml: `<tx-agents-list selected-id="a1" agents='[{"id":"a1","name":"Architect","description":"Designs systems","badgeText":"Active"}]'></tx-agents-list>`,
  },
  'ai-elements': {
    id: 'ai-elements',
    tag: 'tx-ai-conversation',
    relatedTags: ['tx-ai-message'],
    status: 'ready',
    tier: 'D',
    elementClass: 'TxAiConversationElement',
    defineHelper: 'defineTxAiConversation',
    props: ['messages', 'markdown', 'compact', 'emptyText', 'showAvatar', 'typingLabel'],
    events: ['open-source'],
    slots: ['empty', 'default'],
    sampleHtml: `<tx-ai-conversation messages='[{"id":"m1","role":"user","content":"Status?"},{"id":"m2","role":"assistant","content":"All 200 modules wrapped."}]'></tx-ai-conversation>`,
  },
  'chat': {
    id: 'chat',
    tag: 'tx-chat-list',
    relatedTags: ['tx-chat-message', 'tx-chat-composer', 'tx-typing-indicator'],
    status: 'ready',
    tier: 'D',
    elementClass: 'TxChatListElement',
    defineHelper: 'defineTxChatList',
    props: ['messages', 'markdown', 'stagger', 'attachmentLabel', 'mode', 'itemKey', 'estimatedItemHeight', 'overscan', 'loadOlder', 'hasMoreInitial', 'streaming', 'topPadding', 'bottomClearance', 'itemGap', 'pillBottom', 'scrollToBottomLabel', 'emptyText', 'emptyAlign', 'messageVariant', 'showAvatar', 'streamMarkdown', 'actions', 'copyable', 'regenerable', 'speakable', 'speakStateOf', 'renderItem'],
    events: ['image-click', 'copy', 'regenerate', 'speak', 'retry', 'at-bottom-change', 'following-change', 'active-index-change', 'load-error'],
    slots: ['header', 'empty', 'top-loading', 'top-error', 'top-done', 'item', 'message', 'message-avatar', 'message-header', 'message-content', 'message-voice', 'message-attachments', 'message-status', 'message-error', 'message-actions', 'message-footer', 'footer', 'scroll-to-bottom', 'rail', 'overlay'],
    sampleHtml: `<tx-chat-list messages='[{"id":"1","role":"user","content":"Hello"},{"id":"2","role":"assistant","content":"Hi! Ready to help."}]'></tx-chat-list>`,
  },
  'conversation-stream': {
    id: 'conversation-stream',
    tag: 'tx-conversation-stream',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxConversationStreamElement',
    defineHelper: 'defineTxConversationStream',
    props: ['items', 'itemKey', 'estimatedItemHeight', 'overscan', 'loadOlder', 'hasMoreInitial', 'streaming', 'topPadding', 'bottomClearance', 'itemGap', 'pillBottom', 'scrollToBottomLabel', 'emptyAlign', 'renderItem'],
    events: ['at-bottom-change', 'following-change', 'active-index-change', 'load-error'],
    slots: ['header', 'empty', 'footer', 'top-loading', 'top-error', 'top-done', 'scroll-to-bottom', 'rail', 'overlay'],
    sampleHtml: `<tx-conversation-stream style="height:240px" item-key="id" items='[{"id":"1","content":"First turn"},{"id":"2","content":"Second turn"}]'></tx-conversation-stream>`,
  },
  'flowchart': {
    id: 'flowchart',
    tag: 'tx-flowchart',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxFlowchartElement',
    defineHelper: 'defineTxFlowchart',
    props: ['nodes', 'edges', 'height', 'nodeWidth', 'grid', 'dots', 'background', 'direction', 'edgeType', 'edgeMarker', 'ports', 'selectedId', 'draggable', 'snap', 'snapGuides', 'pannable', 'zoomable', 'minZoom', 'maxZoom', 'controls', 'minimap', 'ariaLabel', 'labels', 'renderNode'],
    events: ['node-move', 'node-click', 'edge-click', 'canvas-click', 'viewport-change'],
    slots: ['empty', 'toolbar'],
    sampleHtml: `<tx-flowchart controls nodes='[{"id":"n1","label":"Trigger","tone":"violet","x":180,"y":24,"title":"Start"},{"id":"n2","label":"Action","tone":"green","x":180,"y":156,"title":"Deploy"}]' edges='[{"from":"n1","to":"n2","markerEnd":"arrow"}]'></tx-flowchart>`,
  },
  'stream-element': {
    id: 'stream-element',
    tag: 'tx-stream-element',
    status: 'ready',
    tier: 'D',
    elementClass: 'TxStreamElementElement',
    defineHelper: 'defineTxStreamElement',
    props: ['content', 'parts', 'streaming', 'sources', 'wordMs', 'maxLagMs', 'drainMs', 'pauseMs', 'reveal', 'caret', 'reserve', 'renderers', 'copyLabel', 'copiedLabel', 'runnable', 'runLabel', 'ranLabel', 'runTitle', 'previewable', 'autoPreview', 'previewScripts', 'previewLabel', 'codeLabel', 'codeFrameLabelFormatter', 'markdownProps', 'locale'],
    events: ['state-change', 'done', 'cite', 'code-run'],
    slots: ['caret', 'citation', 'inline', 'code', 'footer'],
    sampleHtml: `<tx-stream-element content="### Answer&#10;&#10;Streamed directly inside a Light DOM custom element."></tx-stream-element>`,
  },
  'stream-markdown': {
    id: 'stream-markdown',
    tag: 'tx-stream-markdown',
    relatedTags: ['tx-code-block', 'tx-mermaid-block'],
    status: 'ready',
    tier: 'D',
    elementClass: 'TxStreamMarkdownElement',
    defineHelper: 'defineTxStreamMarkdown',
    props: ['content', 'streaming', 'reveal', 'paced', 'wordMs', 'maxLagMs', 'drainMs', 'pauseMs', 'locale', 'caret', 'sanitize', 'theme', 'renderers', 'blockRemoteImages', 'blockedImageText', 'loadImageOnceText', 'allowSessionImagesText', 'copyTableText', 'copiedTableText', 'codePreviewText', 'codeSourceText', 'inlineCodePreview', 'codeFrameLabelFormatter', 'copyCodeText', 'copiedCodeText', 'runnableCode', 'runCodeText', 'ranCodeText', 'runCodeTitle', 'diagramZoomLabel', 'diagramPreviewLabel', 'diagramCloseLabel', 'diagramErrorText', 'diagramDownloadLabel', 'diagramCopyFailedText'],
    events: ['code-preview', 'code-run'],
    slots: [],
    sampleHtml: `<tx-stream-markdown content="## Stream Markdown&#10;&#10;Renders **incremental** markdown safely."></tx-stream-markdown>`,
  },
} as const

export const WC_AI_ELEMENT_TAGS: readonly TuffexAiElementTagName[] = [
  // AI tier A (8)
  'tx-bot-avatar',
  'tx-context-indicator',
  'tx-inline-citation',
  'tx-matrix-loader',
  'tx-miko',
  'tx-mode-chip',
  'tx-thinking-orb',
  'tx-working-indicator',
  // AI tier B & C (23)
  'tx-approval-card',
  'tx-attachment-tray',
  'tx-attachment-chip',
  'tx-chain-of-thought',
  'tx-choice-card',
  'tx-code-stream',
  'tx-context-cards',
  'tx-context-chunk',
  'tx-fine-tune-card',
  'tx-insight-cards',
  'tx-insight-metric',
  'tx-message-actions',
  'tx-prompt-bar',
  'tx-reasoning-disclosure',
  'tx-recommendation-card',
  'tx-sources',
  'tx-suggestion-chips',
  'tx-task-rows',
  'tx-tool-call-card',
  'tx-tool-chips',
  'tx-diff-chips',
  'tx-tool-confirmation',
  'tx-voice-clip',
  // AI tier D (16)
  'tx-agent-screen',
  'tx-agent-trace',
  'tx-agents-list',
  'tx-agent-item',
  'tx-ai-conversation',
  'tx-ai-message',
  'tx-chat-list',
  'tx-chat-message',
  'tx-chat-composer',
  'tx-typing-indicator',
  'tx-conversation-stream',
  'tx-flowchart',
  'tx-stream-element',
  'tx-stream-markdown',
  'tx-code-block',
  'tx-mermaid-block',
] as const
