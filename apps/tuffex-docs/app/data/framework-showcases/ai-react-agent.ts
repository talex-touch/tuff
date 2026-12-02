import type { ReactShowcasePart } from './types'
import { pickReactComponent } from './types'

export type AiReactAgentShowcaseId
  = | 'agent-screen'
    | 'agent-trace'
    | 'agents'
    | 'ai-elements'
    | 'chat'
    | 'code-stream'
    | 'conversation-stream'
    | 'flowchart'
    | 'stream-element'
    | 'stream-markdown'
    | 'tool-call-card'
    | 'tool-chips'
    | 'tool-confirmation'
    | 'voice-clip'

export const AI_REACT_AGENT_SHOWCASES: Readonly<Record<AiReactAgentShowcaseId, ReactShowcasePart>> = {
  'agent-screen': {
    reactCode: locale => `import { TxAgentScreen } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function AgentScreenDemo() {
  return (
    <TxAgentScreen
      state="loading"
      label="${locale === 'zh' ? '工作区画面预览' : 'Agent workspace'}"
      cursor={{ x: 48, y: 62, label: 'Agent' }}
      expandable
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxAgentScreen = pickReactComponent(TuffexReact, 'TxAgentScreen')
      return React.createElement(TxAgentScreen, {
        state: 'loading',
        label: locale === 'zh' ? '工作区画面预览' : 'Agent workspace',
        cursor: { x: 48, y: 62, label: 'Agent' },
        expandable: true,
      })
    },
  },

  'agent-trace': {
    reactCode: locale => `import { TxAgentTrace } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function AgentTraceDemo() {
  return (
    <TxAgentTrace
      variant="steps"
      defaultOpen
      rows={[
        { id: '1', primary: '${locale === 'zh' ? '检查构建日志' : 'Inspect logs'}', status: 'done' },
        { id: '2', primary: '${locale === 'zh' ? '修复解析逻辑' : 'Patch parser'}', status: 'active' },
      ]}
      working
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxAgentTrace = pickReactComponent(TuffexReact, 'TxAgentTrace')
      return React.createElement(TxAgentTrace, {
        variant: 'steps',
        defaultOpen: true,
        rows: [
          { id: '1', primary: locale === 'zh' ? '检查构建日志' : 'Inspect logs', status: 'done' },
          { id: '2', primary: locale === 'zh' ? '修复解析逻辑' : 'Patch parser', status: 'active' },
        ],
        working: true,
      })
    },
  },

  agents: {
    reactCode: locale => `import { useState } from 'react'
import { TxAgentsList } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function AgentsDemo() {
  const [selectedId, setSelectedId] = useState('planner')
  return (
    <TxAgentsList
      selectedId={selectedId}
      onSelect={agent => setSelectedId(agent.id)}
      agents={[
        { id: 'planner', name: '${locale === 'zh' ? '规划器' : 'Planner'}', description: '${locale === 'zh' ? '拆解复杂任务' : 'Breaks down tasks'}', disabled: false },
        { id: 'verifier', name: '${locale === 'zh' ? '验证员' : 'Verifier'}', description: '${locale === 'zh' ? '核验构建与测试' : 'Verifies builds and tests'}', disabled: false },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxAgentsList = pickReactComponent(TuffexReact, 'TxAgentsList')
      function Demo() {
        const [selectedId, setSelectedId] = React.useState('planner')
        return React.createElement(TxAgentsList, {
          selectedId,
          onSelect: (agent: { id: string }) => setSelectedId(agent.id),
          agents: [
            { id: 'planner', name: locale === 'zh' ? '规划器' : 'Planner', description: locale === 'zh' ? '拆解复杂任务' : 'Breaks down tasks', disabled: false },
            { id: 'verifier', name: locale === 'zh' ? '验证员' : 'Verifier', description: locale === 'zh' ? '核验构建与测试' : 'Verifies builds and tests', disabled: false },
          ],
        })
      }
      return React.createElement(Demo)
    },
  },

  'ai-elements': {
    reactCode: locale => `import { TxAiConversation } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function AiElementsDemo() {
  return (
    <TxAiConversation
      messages={[
        {
          id: 'm1',
          role: 'assistant',
          parts: [{ type: 'text', text: '${locale === 'zh' ? '已就绪，可协助分析代码库。' : 'Ready to help with your codebase.'}' }],
        },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxAiConversation = pickReactComponent(TuffexReact, 'TxAiConversation')
      return React.createElement(TxAiConversation, {
        messages: [
          {
            id: 'm1',
            role: 'assistant',
            parts: [{ type: 'text', text: locale === 'zh' ? '已就绪，可协助分析代码库。' : 'Ready to help with your codebase.' }],
          },
        ],
      })
    },
  },

  chat: {
    reactCode: locale => `import { TxChatComposer, TxChatList } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ChatDemo() {
  return (
    <div className="tuff-demo-stack">
      <TxChatList
        messages={[
          { id: '1', role: 'user', content: '${locale === 'zh' ? '总结最近提交' : 'Summarize recent commits'}' },
          { id: '2', role: 'assistant', content: '${locale === 'zh' ? '全部 200 个组件已完成跨框架适配。' : 'All 200 modules reached cross-framework parity.'}' },
        ]}
      />
      <TxChatComposer placeholder="${locale === 'zh' ? '输入消息…' : 'Ask anything...'}" onSend={() => {}} />
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxChatList = pickReactComponent(TuffexReact, 'TxChatList')
      const TxChatComposer = pickReactComponent(TuffexReact, 'TxChatComposer')
      return React.createElement(
        'div',
        { className: 'tuff-fw-stage__stack' },
        React.createElement(TxChatList, {
          messages: [
            { id: '1', role: 'user', content: locale === 'zh' ? '总结最近提交' : 'Summarize recent commits' },
            { id: '2', role: 'assistant', content: locale === 'zh' ? '全部 200 个组件已完成跨框架适配。' : 'All 200 modules reached cross-framework parity.' },
          ],
        }),
        React.createElement(TxChatComposer, {
          placeholder: locale === 'zh' ? '输入消息…' : 'Ask anything...',
          onSend: () => {},
        }),
      )
    },
  },

  'code-stream': {
    reactCode: () => `import { TxCodeStream } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function CodeStreamDemo() {
  return (
    <TxCodeStream
      code={'export const parity = { vue: 200, react: 200, wc: 200 }'}
      lang="ts"
      filename="parity.ts"
      streaming={false}
    />
  )
}`,
    renderReact: (React, TuffexReact) => {
      const TxCodeStream = pickReactComponent(TuffexReact, 'TxCodeStream')
      return React.createElement(TxCodeStream, {
        code: 'export const parity = { vue: 200, react: 200, wc: 200 }',
        lang: 'ts',
        filename: 'parity.ts',
        streaming: false,
      })
    },
  },

  'conversation-stream': {
    reactCode: locale => `import { TxConversationStream } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ConversationStreamDemo() {
  return (
    <TxConversationStream
      style={{ height: 200 }}
      items={[
        { id: '1', text: '${locale === 'zh' ? '第一条流式消息' : 'Hello from the stream'}' },
        { id: '2', text: '${locale === 'zh' ? '第二条流式消息' : 'Pinned smoothly to the bottom.'}' },
      ]}
      itemKey="id"
      renderItem={({ item }) => <div style={{ padding: '6px 10px' }}>{item.text}</div>}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxConversationStream = pickReactComponent(TuffexReact, 'TxConversationStream')
      return React.createElement(TxConversationStream, {
        style: { height: 200 },
        items: [
          { id: '1', text: locale === 'zh' ? '第一条流式消息' : 'Hello from the stream' },
          { id: '2', text: locale === 'zh' ? '第二条流式消息' : 'Pinned smoothly to the bottom.' },
        ],
        itemKey: 'id',
        renderItem: ({ item }: { item: { text: string } }) =>
          React.createElement('div', { style: { padding: '6px 10px' } }, item.text),
      })
    },
  },

  flowchart: {
    reactCode: locale => `import { TxFlowchart } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function FlowchartDemo() {
  return (
    <TxFlowchart
      height={240}
      nodes={[
        { id: 'a', title: '${locale === 'zh' ? '指令输入' : 'Prompt'}', x: 60, y: 32, status: 'success' },
        { id: 'b', title: '${locale === 'zh' ? '工具调用' : 'Tool Call'}', x: 60, y: 148, status: 'running' },
      ]}
      edges={[{ from: 'a', to: 'b', pulse: true }]}
      controls
      ports
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxFlowchart = pickReactComponent(TuffexReact, 'TxFlowchart')
      return React.createElement(TxFlowchart, {
        height: 240,
        nodes: [
          { id: 'a', title: locale === 'zh' ? '指令输入' : 'Prompt', x: 60, y: 32, status: 'success' },
          { id: 'b', title: locale === 'zh' ? '工具调用' : 'Tool Call', x: 60, y: 148, status: 'running' },
        ],
        edges: [{ from: 'a', to: 'b', pulse: true }],
        controls: true,
        ports: true,
      })
    },
  },

  'stream-element': {
    reactCode: locale => `import { TxStreamElement } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function StreamElementDemo() {
  return (
    <TxStreamElement
      content="${locale === 'zh' ? '## 摘要\\n\\n全部检查已通过 [1]。' : '## Summary\\n\\nAll checks passed [1].'}"
      streaming={false}
      sources={[{ title: 'CI Run', url: 'https://tuff.tagzxia.com' }]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxStreamElement = pickReactComponent(TuffexReact, 'TxStreamElement')
      return React.createElement(TxStreamElement, {
        content: locale === 'zh' ? '## 摘要\n\n全部检查已通过 [1]。' : '## Summary\n\nAll checks passed [1].',
        streaming: false,
        sources: [{ title: 'CI Run', url: 'https://tuff.tagzxia.com' }],
      })
    },
  },

  'stream-markdown': {
    reactCode: locale => `import { TxStreamMarkdown } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function StreamMarkdownDemo() {
  return (
    <TxStreamMarkdown
      content="${locale === 'zh' ? '### 架构特性\\n\\n- 原生 React 18/19\\n- 平滑流式输出' : '### Architecture\\n\\n- Native React 18/19\\n- Paced streaming reveal'}"
      streaming={false}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxStreamMarkdown = pickReactComponent(TuffexReact, 'TxStreamMarkdown')
      return React.createElement(TxStreamMarkdown, {
        content: locale === 'zh' ? '### 架构特性\n\n- 原生 React 18/19\n- 平滑流式输出' : '### Architecture\n\n- Native React 18/19\n- Paced streaming reveal',
        streaming: false,
      })
    },
  },

  'tool-call-card': {
    reactCode: locale => `import { TxToolCallCard } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ToolCallCardDemo() {
  return (
    <TxToolCallCard
      defaultExpanded
      toolCall={{
        type: 'tool-call',
        id: 'tc-1',
        name: 'search_docs',
        status: 'done',
        input: '{"query":"tuffex"}',
        result: '${locale === 'zh' ? '找到 3 条匹配记录' : '3 matches found'}',
      }}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxToolCallCard = pickReactComponent(TuffexReact, 'TxToolCallCard')
      return React.createElement(TxToolCallCard, {
        defaultExpanded: true,
        toolCall: {
          type: 'tool-call',
          id: 'tc-1',
          name: 'search_docs',
          status: 'done',
          input: '{"query":"tuffex"}',
          result: locale === 'zh' ? '找到 3 条匹配记录' : '3 matches found',
        },
      })
    },
  },

  'tool-chips': {
    reactCode: locale => `import { TxToolChips } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ToolChipsDemo() {
  return (
    <TxToolChips
      rows={[
        { id: 'r1', icon: 'read', label: '${locale === 'zh' ? '读取' : 'Read'}', chip: 'README.md' },
        { id: 'r2', icon: 'write', label: '${locale === 'zh' ? '修改' : 'Edit'}', chip: 'button.scss' },
      ]}
      diffs={[{ file: 'button.scss', add: 12, del: 4 }]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxToolChips = pickReactComponent(TuffexReact, 'TxToolChips')
      return React.createElement(TxToolChips, {
        rows: [
          { id: 'r1', icon: 'read', label: locale === 'zh' ? '读取' : 'Read', chip: 'README.md' },
          { id: 'r2', icon: 'write', label: locale === 'zh' ? '修改' : 'Edit', chip: 'button.scss' },
        ],
        diffs: [{ file: 'button.scss', add: 12, del: 4 }],
      })
    },
  },

  'tool-confirmation': {
    reactCode: locale => `import { TxToolConfirmation } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ToolConfirmationDemo() {
  return (
    <TxToolConfirmation
      toolName="run_shell"
      summary="${locale === 'zh' ? '执行单元测试套件' : 'Execute unit test suite'}"
      risk="execute"
      input="pnpm test"
      onApprove={() => {}}
      onDeny={() => {}}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxToolConfirmation = pickReactComponent(TuffexReact, 'TxToolConfirmation')
      return React.createElement(TxToolConfirmation, {
        toolName: 'run_shell',
        summary: locale === 'zh' ? '执行单元测试套件' : 'Execute unit test suite',
        risk: 'execute',
        input: 'pnpm test',
        onApprove: () => {},
        onDeny: () => {},
      })
    },
  },

  'voice-clip': {
    reactCode: locale => `import { TxVoiceClip } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function VoiceClipDemo() {
  return (
    <TxVoiceClip
      src="/audio/note.ogg"
      durationMs={12400}
      peaks={[0.2, 0.5, 0.85, 0.4, 0.7, 0.3]}
      label="${locale === 'zh' ? '语音便签' : 'Voice note'}"
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxVoiceClip = pickReactComponent(TuffexReact, 'TxVoiceClip')
      return React.createElement(TxVoiceClip, {
        src: '/audio/note.ogg',
        durationMs: 12400,
        peaks: [0.2, 0.5, 0.85, 0.4, 0.7, 0.3],
        label: locale === 'zh' ? '语音便签' : 'Voice note',
      })
    },
  },
}
