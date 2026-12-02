import type { ReactComponentManifestEntry } from '../../manifest'

/**
 * 22-module AI Suite UI Primitives, Indicators, Cards & Controls manifest for `@talex-touch/tuffex-react`.
 * Tiers match `packages/tuffex-core/src/compat-registry.ts`.
 */
export const AI_UI_REACT_MANIFEST: Readonly<Record<string, ReactComponentManifestEntry>> = {
  // Tier A (8)
  'bot-avatar': {
    id: 'bot-avatar',
    exports: ['TxBotAvatar'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxBotAvatar type="clover" state="working" size={64} />`,
  },
  'context-indicator': {
    id: 'context-indicator',
    exports: ['TxContextIndicator'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxContextIndicator usedTokens={48200} maxTokens={200000} />`,
  },
  'inline-citation': {
    id: 'inline-citation',
    exports: ['TxInlineCitation'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxInlineCitation source={{ id: 's1', url: 'https://tuff.tagzxia.com/docs', title: 'Tuff Docs' }} />`,
  },
  'matrix-loader': {
    id: 'matrix-loader',
    exports: ['TxMatrixLoader'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxMatrixLoader state="thinking" era="oled" size="md" showLabel />`,
  },
  'miko': {
    id: 'miko',
    exports: ['TxMiko'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxMiko state="working" size="md" interactive />`,
  },
  'mode-chip': {
    id: 'mode-chip',
    exports: ['TxModeChip'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxModeChip label="Request approval" tone="warning" />`,
  },
  'thinking-orb': {
    id: 'thinking-orb',
    exports: ['TxThinkingOrb'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxThinkingOrb state="weaving" size={20} variant="gradient" />`,
  },
  'working-indicator': {
    id: 'working-indicator',
    exports: ['TxWorkingIndicator'],
    status: 'ready',
    tier: 'A',
    sampleTsx: `<TxWorkingIndicator label="Analyzing workspace" variant="drive" />`,
  },

  // Tier B (14)
  'approval-card': {
    id: 'approval-card',
    exports: ['TxApprovalCard'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxApprovalCard questions={[{ id: 'q1', question: 'Select target environment', options: [{ value: 'staging', label: 'Staging' }, { value: 'prod', label: 'Production' }] }]} />`,
  },
  'attachment-tray': {
    id: 'attachment-tray',
    exports: ['TxAttachmentTray', 'TxAttachmentChip'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxAttachmentTray removable attachments={[{ kind: 'file', id: 'f1', name: 'spec.pdf', size: 24576 }]} />`,
  },
  'chain-of-thought': {
    id: 'chain-of-thought',
    exports: ['TxChainOfThought'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxChainOfThought steps={[{ id: '1', kind: 'thinking', title: 'Inspect plan', body: 'Checking **dependencies**.', status: 'done', durationMs: 1400 }]} />`,
  },
  'choice-card': {
    id: 'choice-card',
    exports: ['TxChoiceCard'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxChoiceCard steps={[{ id: 's1', title: 'Choose rollout strategy', options: [{ id: 'canary', label: 'Canary', description: '5% traffic first' }, { id: 'full', label: 'Full rollout', description: 'Deploy everywhere' }] }]} />`,
  },
  'context-cards': {
    id: 'context-cards',
    exports: ['TxContextCards', 'TxContextChunk'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxContextCards title="All chunks" total={12} chunks={[{ id: 'c1', title: 'Deployment SOP', body: 'Run preflight checks before publish.', chars: '37 characters', source: { name: 'SOP.pdf', badge: 'PDF', tone: 'red', href: 'https://example.com/sop.pdf' } }]} />`,
  },
  'fine-tune-card': {
    id: 'fine-tune-card',
    exports: ['TxFineTuneCard'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxFineTuneCard values={{ layout: 'row', width: 320, height: 180, radius: 12, opacity: 100, type: 'card' }} typeOptions={[{ value: 'card', label: 'Card' }, { value: 'panel', label: 'Panel' }]} />`,
  },
  'insight-cards': {
    id: 'insight-cards',
    exports: ['TxInsightCards', 'TxInsightMetric'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxInsightCards pages={[{ key: 'p1', prose: 'Latency improved across regions.', suggestion: 'Compare p99 by region' }]}>{() => <TxInsightMetric label="P95 Latency" value={-14.2} detail="−42ms" />}</TxInsightCards>`,
  },
  'message-actions': {
    id: 'message-actions',
    exports: ['TxMessageActions'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxMessageActions copyText="Copied reply" regenerable speakable />`,
  },
  'prompt-bar': {
    id: 'prompt-bar',
    exports: ['TxPromptBar'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxPromptBar placeholder="Ask anything..." models={[{ key: 'pro', name: 'Tuff Pro' }]} sources={[{ key: 'docs', name: 'Docs', desc: 'Workspace docs' }]} />`,
  },
  'reasoning-disclosure': {
    id: 'reasoning-disclosure',
    exports: ['TxReasoningDisclosure'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxReasoningDisclosure text="Verifying edge cases before responding." durationMs={2300} />`,
  },
  'recommendation-card': {
    id: 'recommendation-card',
    exports: ['TxRecommendationCard'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxRecommendationCard title="Apply index optimization?" options={[{ key: 'opt1', short: 'Add composite index', text: 'Reduces query latency by 62%.', confidence: 'high', label: 'High confidence' }]} />`,
  },
  'sources': {
    id: 'sources',
    exports: ['TxSources'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxSources sources={[{ id: 's1', url: 'https://tuff.tagzxia.com', title: 'TuffEx Documentation' }]} />`,
  },
  'suggestion-chips': {
    id: 'suggestion-chips',
    exports: ['TxSuggestionChips'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxSuggestionChips suggestions={[{ id: '1', text: 'Summarize key risks' }, { id: '2', text: 'Draft migration plan' }]} />`,
  },
  'task-rows': {
    id: 'task-rows',
    exports: ['TxTaskRows'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxTaskRows rows={[{ id: 't1', label: 'Scan repository', status: 'done', amount: '42 files', details: [{ label: 'Indexed symbols', meta: '1,284' }] }]} />`,
  },
}

export const AI_UI_REACT_COMPONENT_IDS: readonly string[] = Object.keys(AI_UI_REACT_MANIFEST)
