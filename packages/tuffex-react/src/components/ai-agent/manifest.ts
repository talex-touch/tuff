import type { ReactComponentManifestEntry } from '../../manifest'

/**
 * Locked 14-module manifest of AI Suite Tooling, Streaming, Orchestration & Flowchart
 * native React components in `@talex-touch/tuffex-react`.
 * Tiers match `packages/tuffex-core/src/compat-registry.ts`.
 */
export const AI_AGENT_REACT_MANIFEST: Readonly<Record<string, ReactComponentManifestEntry>> = {
  // Tier B (4)
  'tool-call-card': {
    id: 'tool-call-card',
    exports: ['TxToolCallCard'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxToolCallCard toolCall={{ type: 'tool-call', id: 'tc-1', name: 'search_docs', status: 'done', input: '{"query":"tuffex"}', result: '3 matches found' }} />`,
  },
  'tool-chips': {
    id: 'tool-chips',
    exports: ['TxToolChips', 'TxDiffChips'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxToolChips rows={[{ id: 'r1', icon: 'read', label: 'Read', chip: 'README.md' }, { id: 'r2', icon: 'write', label: 'Edit', chip: 'button.scss' }]} diffs={[{ file: 'button.scss', add: 12, del: 4 }]} />`,
  },
  'tool-confirmation': {
    id: 'tool-confirmation',
    exports: ['TxToolConfirmation'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxToolConfirmation toolName="run_shell" summary="Execute unit test suite" risk="execute" input="pnpm test" onApprove={() => {}} onDeny={() => {}} />`,
  },
  'voice-clip': {
    id: 'voice-clip',
    exports: ['TxVoiceClip'],
    status: 'ready',
    tier: 'B',
    sampleTsx: `<TxVoiceClip src="/audio/note.ogg" durationMs={12400} peaks={[0.2, 0.5, 0.85, 0.4, 0.7, 0.3]} label="Voice note" />`,
  },

  // Tier C (1)
  'code-stream': {
    id: 'code-stream',
    exports: ['TxCodeStream', 'TxStreamCode'],
    status: 'ready',
    tier: 'C',
    sampleTsx: `<TxCodeStream code={"export function greet(name: string) {\n  return \`Hello, \${name}!\`\n}"} lang="ts" filename="greet.ts" streaming />`,
  },

  // Tier D (9)
  'agent-screen': {
    id: 'agent-screen',
    exports: ['TxAgentScreen'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxAgentScreen src="/screenshots/browser.png" alt="Agent workspace" caption="Navigating settings" cursor={{ x: 48, y: 62, label: 'Agent' }} expandable />`,
  },
  'agent-trace': {
    id: 'agent-trace',
    exports: ['TxAgentTrace'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxAgentTrace variant="steps" title="Investigating test failure" rows={[{ id: '1', primary: 'Inspect logs', status: 'done' }, { id: '2', primary: 'Patch parser', status: 'active' }]} working />`,
  },
  'agents': {
    id: 'agents',
    exports: ['TxAgentsList', 'TxAgentItem'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxAgentsList agents={[{ id: 'planner', name: 'Planner', description: 'Breaks down tasks', disabled: false }]} selectedId="planner" onSelect={() => {}} />`,
  },
  'ai-elements': {
    id: 'ai-elements',
    exports: ['TxAiConversation', 'TxAiMessage'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxAiConversation messages={[{ id: 'm1', role: 'assistant', parts: [{ type: 'text', text: 'Ready to help with your codebase.' }] }]} />`,
  },
  'chat': {
    id: 'chat',
    exports: ['TxChatList', 'TxChatMessage', 'TxChatComposer', 'TxTypingIndicator'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<><TxChatList messages={[{ id: '1', role: 'user', content: 'Summarize recent commits' }, { id: '2', role: 'assistant', content: 'Here are the highlights.' }]} /><TxChatComposer placeholder="Ask anything..." onSend={() => {}} /></>`,
  },
  'conversation-stream': {
    id: 'conversation-stream',
    exports: ['TxConversationStream'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxConversationStream items={[{ id: '1', text: 'Hello' }, { id: '2', text: 'Hi there!' }]} itemKey="id" renderItem={({ item }) => <div>{item.text}</div>} />`,
  },
  'flowchart': {
    id: 'flowchart',
    exports: ['TxFlowchart'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxFlowchart nodes={[{ id: 'a', title: 'Prompt', x: 60, y: 40, status: 'success' }, { id: 'b', title: 'Tool Call', x: 60, y: 180, status: 'running' }]} edges={[{ from: 'a', to: 'b', pulse: true }]} controls ports />`,
  },
  'stream-element': {
    id: 'stream-element',
    exports: ['TxStreamElement'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxStreamElement content={"## Summary\n\nAll checks passed [1]."} streaming={false} sources={[{ title: 'CI Run', url: 'https://example.com' }]} />`,
  },
  'stream-markdown': {
    id: 'stream-markdown',
    exports: ['TxStreamMarkdown', 'TxCodeBlock', 'TxMermaidBlock'],
    status: 'ready',
    tier: 'D',
    sampleTsx: `<TxStreamMarkdown content={"### Architecture\n\n- Native React 18/19\n- Paced streaming reveal"} streaming />`,
  },
}

export const AI_AGENT_REACT_COMPONENT_IDS: readonly string[] = Object.keys(AI_AGENT_REACT_MANIFEST)
