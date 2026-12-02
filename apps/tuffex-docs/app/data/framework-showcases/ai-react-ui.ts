import type { ReactShowcasePart } from './types'
import { pickReactComponent } from './types'

export type AiReactUiShowcaseId
  = | 'approval-card'
    | 'attachment-tray'
    | 'bot-avatar'
    | 'chain-of-thought'
    | 'choice-card'
    | 'context-cards'
    | 'context-indicator'
    | 'fine-tune-card'
    | 'inline-citation'
    | 'insight-cards'
    | 'matrix-loader'
    | 'message-actions'
    | 'miko'
    | 'mode-chip'
    | 'prompt-bar'
    | 'reasoning-disclosure'
    | 'recommendation-card'
    | 'sources'
    | 'suggestion-chips'
    | 'task-rows'
    | 'thinking-orb'
    | 'working-indicator'

export const AI_REACT_UI_SHOWCASES: Readonly<Record<AiReactUiShowcaseId, ReactShowcasePart>> = {
  'approval-card': {
    reactCode: locale => `import { TxApprovalCard } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ApprovalCardDemo() {
  return (
    <TxApprovalCard
      questions={[
        {
          id: 'env',
          question: '${locale === 'zh' ? '选择目标部署环境' : 'Select target environment'}',
          options: [
            { value: 'staging', label: '${locale === 'zh' ? '预发环境' : 'Staging'}' },
            { value: 'prod', label: '${locale === 'zh' ? '生产环境' : 'Production'}' },
          ],
        },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxApprovalCard = pickReactComponent(TuffexReact, 'TxApprovalCard')
      return React.createElement(TxApprovalCard, {
        questions: [
          {
            id: 'env',
            question: locale === 'zh' ? '选择目标部署环境' : 'Select target environment',
            options: [
              { value: 'staging', label: locale === 'zh' ? '预发环境' : 'Staging' },
              { value: 'prod', label: locale === 'zh' ? '生产环境' : 'Production' },
            ],
          },
        ],
      })
    },
  },

  'attachment-tray': {
    reactCode: locale => `import { TxAttachmentTray } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function AttachmentTrayDemo() {
  return (
    <TxAttachmentTray
      removable
      attachments={[
        { kind: 'file', id: 'f1', name: '${locale === 'zh' ? '架构设计.md' : 'spec.md'}', size: 24576 },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxAttachmentTray = pickReactComponent(TuffexReact, 'TxAttachmentTray')
      return React.createElement(TxAttachmentTray, {
        removable: true,
        attachments: [
          { kind: 'file', id: 'f1', name: locale === 'zh' ? '架构设计.md' : 'spec.md', size: 24576 },
        ],
      })
    },
  },

  'bot-avatar': {
    reactCode: () => `import { TxBotAvatar } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function BotAvatarDemo() {
  return (
    <div className="tuff-demo-row">
      <TxBotAvatar type="clover" state="idle" size={56} />
      <TxBotAvatar type="clover" state="working" size={56} />
    </div>
  )
}`,
    renderReact: (React, TuffexReact) => {
      const TxBotAvatar = pickReactComponent(TuffexReact, 'TxBotAvatar')
      return React.createElement(
        'div',
        { className: 'tuff-fw-stage__row' },
        React.createElement(TxBotAvatar, { type: 'clover', state: 'idle', size: 56 }),
        React.createElement(TxBotAvatar, { type: 'clover', state: 'working', size: 56 }),
      )
    },
  },

  'chain-of-thought': {
    reactCode: locale => `import { TxChainOfThought } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ChainOfThoughtDemo() {
  return (
    <TxChainOfThought
      defaultOpen
      steps={[
        {
          id: '1',
          kind: 'thinking',
          title: '${locale === 'zh' ? '检查执行计划' : 'Inspect plan'}',
          body: '${locale === 'zh' ? '正在核对 **依赖项**。' : 'Checking **dependencies**.'}',
          status: 'done',
          durationMs: 1400,
        },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxChainOfThought = pickReactComponent(TuffexReact, 'TxChainOfThought')
      return React.createElement(TxChainOfThought, {
        defaultOpen: true,
        steps: [
          {
            id: '1',
            kind: 'thinking',
            title: locale === 'zh' ? '检查执行计划' : 'Inspect plan',
            body: locale === 'zh' ? '正在核对 **依赖项**。' : 'Checking **dependencies**.',
            status: 'done',
            durationMs: 1400,
          },
        ],
      })
    },
  },

  'choice-card': {
    reactCode: locale => `import { TxChoiceCard } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ChoiceCardDemo() {
  return (
    <TxChoiceCard
      steps={[
        {
          id: 's1',
          title: '${locale === 'zh' ? '选择发布策略' : 'Choose rollout strategy'}',
          options: [
            { id: 'canary', label: '${locale === 'zh' ? '灰度发布' : 'Canary'}', description: '${locale === 'zh' ? '先放量 5% 流量' : '5% traffic first'}' },
            { id: 'full', label: '${locale === 'zh' ? '全量发布' : 'Full rollout'}', description: '${locale === 'zh' ? '直接全量上线' : 'Deploy everywhere'}' },
          ],
        },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxChoiceCard = pickReactComponent(TuffexReact, 'TxChoiceCard')
      return React.createElement(TxChoiceCard, {
        steps: [
          {
            id: 's1',
            title: locale === 'zh' ? '选择发布策略' : 'Choose rollout strategy',
            options: [
              { id: 'canary', label: locale === 'zh' ? '灰度发布' : 'Canary', description: locale === 'zh' ? '先放量 5% 流量' : '5% traffic first' },
              { id: 'full', label: locale === 'zh' ? '全量发布' : 'Full rollout', description: locale === 'zh' ? '直接全量上线' : 'Deploy everywhere' },
            ],
          },
        ],
      })
    },
  },

  'context-cards': {
    reactCode: locale => `import { TxContextCards } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ContextCardsDemo() {
  return (
    <TxContextCards
      title="${locale === 'zh' ? '上下文片段' : 'All chunks'}"
      total={12}
      chunks={[
        {
          id: 'c1',
          title: '${locale === 'zh' ? '部署规范' : 'Deployment SOP'}',
          body: '${locale === 'zh' ? '发布前执行完整检查。' : 'Run preflight checks before publish.'}',
          chars: '${locale === 'zh' ? '12 字符' : '37 characters'}',
          source: { name: 'SOP.pdf', badge: 'PDF', tone: 'red', href: 'https://tuff.tagzxia.com' },
        },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxContextCards = pickReactComponent(TuffexReact, 'TxContextCards')
      return React.createElement(TxContextCards, {
        title: locale === 'zh' ? '上下文片段' : 'All chunks',
        total: 12,
        chunks: [
          {
            id: 'c1',
            title: locale === 'zh' ? '部署规范' : 'Deployment SOP',
            body: locale === 'zh' ? '发布前执行完整检查。' : 'Run preflight checks before publish.',
            chars: locale === 'zh' ? '12 字符' : '37 characters',
            source: { name: 'SOP.pdf', badge: 'PDF', tone: 'red', href: 'https://tuff.tagzxia.com' },
          },
        ],
      })
    },
  },

  'context-indicator': {
    reactCode: () => `import { TxContextIndicator } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ContextIndicatorDemo() {
  return <TxContextIndicator usedTokens={48200} maxTokens={200000} />
}`,
    renderReact: (React, TuffexReact) => {
      const TxContextIndicator = pickReactComponent(TuffexReact, 'TxContextIndicator')
      return React.createElement(TxContextIndicator, {
        usedTokens: 48200,
        maxTokens: 200000,
      })
    },
  },

  'fine-tune-card': {
    reactCode: locale => `import { TxFineTuneCard } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function FineTuneCardDemo() {
  return (
    <TxFineTuneCard
      values={{ layout: 'row', width: 320, height: 180, radius: 12, opacity: 100, type: 'card' }}
      typeOptions={[
        { value: 'card', label: '${locale === 'zh' ? '卡片' : 'Card'}' },
        { value: 'panel', label: '${locale === 'zh' ? '面板' : 'Panel'}' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxFineTuneCard = pickReactComponent(TuffexReact, 'TxFineTuneCard')
      return React.createElement(TxFineTuneCard, {
        values: { layout: 'row', width: 320, height: 180, radius: 12, opacity: 100, type: 'card' },
        typeOptions: [
          { value: 'card', label: locale === 'zh' ? '卡片' : 'Card' },
          { value: 'panel', label: locale === 'zh' ? '面板' : 'Panel' },
        ],
      })
    },
  },

  'inline-citation': {
    reactCode: locale => `import { TxInlineCitation } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function InlineCitationDemo() {
  return (
    <TxInlineCitation
      source={{ id: 's1', url: 'https://tuff.tagzxia.com', title: '${locale === 'zh' ? 'TuffEx 文档' : 'TuffEx Docs'}' }}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxInlineCitation = pickReactComponent(TuffexReact, 'TxInlineCitation')
      return React.createElement(TxInlineCitation, {
        source: { id: 's1', url: 'https://tuff.tagzxia.com', title: locale === 'zh' ? 'TuffEx 文档' : 'TuffEx Docs' },
      })
    },
  },

  'insight-cards': {
    reactCode: locale => `import { TxInsightCards, TxInsightMetric } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function InsightCardsDemo() {
  return (
    <TxInsightCards
      pages={[
        {
          key: 'p1',
          prose: '${locale === 'zh' ? '多区域构建延迟持续下降。' : 'Latency improved across regions.'}',
          suggestion: '${locale === 'zh' ? '按区域对比 P99' : 'Compare p99 by region'}',
        },
      ]}
    >
      {() => <TxInsightMetric label="${locale === 'zh' ? 'P95 延迟' : 'P95 Latency'}" value={-14.2} detail="−42ms" />}
    </TxInsightCards>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxInsightCards = pickReactComponent(TuffexReact, 'TxInsightCards')
      const TxInsightMetric = pickReactComponent(TuffexReact, 'TxInsightMetric')
      return React.createElement(
        TxInsightCards,
        {
          pages: [
            {
              key: 'p1',
              prose: locale === 'zh' ? '多区域构建延迟持续下降。' : 'Latency improved across regions.',
              suggestion: locale === 'zh' ? '按区域对比 P99' : 'Compare p99 by region',
            },
          ],
        },
        () => React.createElement(TxInsightMetric, {
          label: locale === 'zh' ? 'P95 延迟' : 'P95 Latency',
          value: -14.2,
          detail: '−42ms',
        }),
      )
    },
  },

  'matrix-loader': {
    reactCode: () => `import { TxMatrixLoader } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MatrixLoaderDemo() {
  return <TxMatrixLoader state="thinking" era="oled" size="md" showLabel />
}`,
    renderReact: (React, TuffexReact) => {
      const TxMatrixLoader = pickReactComponent(TuffexReact, 'TxMatrixLoader')
      return React.createElement(TxMatrixLoader, {
        state: 'thinking',
        era: 'oled',
        size: 'md',
        showLabel: true,
      })
    },
  },

  'message-actions': {
    reactCode: locale => `import { TxMessageActions } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MessageActionsDemo() {
  return <TxMessageActions copyText="${locale === 'zh' ? '已复制回复' : 'Copied reply'}" regenerable speakable />
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxMessageActions = pickReactComponent(TuffexReact, 'TxMessageActions')
      return React.createElement(TxMessageActions, {
        copyText: locale === 'zh' ? '已复制回复' : 'Copied reply',
        regenerable: true,
        speakable: true,
      })
    },
  },

  miko: {
    reactCode: () => `import { TxMiko } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function MikoDemo() {
  return <TxMiko state="working" size="md" interactive />
}`,
    renderReact: (React, TuffexReact) => {
      const TxMiko = pickReactComponent(TuffexReact, 'TxMiko')
      return React.createElement(TxMiko, {
        state: 'working',
        size: 'md',
        interactive: true,
      })
    },
  },

  'mode-chip': {
    reactCode: locale => `import { TxModeChip } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ModeChipDemo() {
  return (
    <div className="tuff-demo-row">
      <TxModeChip label="${locale === 'zh' ? '需要审批' : 'Request approval'}" tone="warning" />
      <TxModeChip label="${locale === 'zh' ? '自动规划' : 'Auto plan'}" tone="primary" />
    </div>
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxModeChip = pickReactComponent(TuffexReact, 'TxModeChip')
      return React.createElement(
        'div',
        { className: 'tuff-fw-stage__row' },
        React.createElement(TxModeChip, { label: locale === 'zh' ? '需要审批' : 'Request approval', tone: 'warning' }),
        React.createElement(TxModeChip, { label: locale === 'zh' ? '自动规划' : 'Auto plan', tone: 'primary' }),
      )
    },
  },

  'prompt-bar': {
    reactCode: locale => `import { TxPromptBar } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function PromptBarDemo() {
  return (
    <TxPromptBar
      placeholder="${locale === 'zh' ? '输入任意问题…' : 'Ask anything...'}"
      models={[{ key: 'pro', name: 'Tuff Pro' }]}
      sources={[{ key: 'docs', name: 'Docs', desc: '${locale === 'zh' ? '工作区文档' : 'Workspace docs'}' }]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxPromptBar = pickReactComponent(TuffexReact, 'TxPromptBar')
      return React.createElement(TxPromptBar, {
        placeholder: locale === 'zh' ? '输入任意问题…' : 'Ask anything...',
        models: [{ key: 'pro', name: 'Tuff Pro' }],
        sources: [{ key: 'docs', name: 'Docs', desc: locale === 'zh' ? '工作区文档' : 'Workspace docs' }],
      })
    },
  },

  'reasoning-disclosure': {
    reactCode: locale => `import { TxReasoningDisclosure } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ReasoningDisclosureDemo() {
  return (
    <TxReasoningDisclosure
      text="${locale === 'zh' ? '响应前已校验所有边界条件。' : 'Verifying edge cases before responding.'}"
      durationMs={2300}
      defaultOpen
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxReasoningDisclosure = pickReactComponent(TuffexReact, 'TxReasoningDisclosure')
      return React.createElement(TxReasoningDisclosure, {
        text: locale === 'zh' ? '响应前已校验所有边界条件。' : 'Verifying edge cases before responding.',
        durationMs: 2300,
        defaultOpen: true,
      })
    },
  },

  'recommendation-card': {
    reactCode: locale => `import { TxRecommendationCard } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function RecommendationCardDemo() {
  return (
    <TxRecommendationCard
      title="${locale === 'zh' ? '应用索引优化建议？' : 'Apply index optimization?'}"
      options={[
        {
          key: 'opt1',
          short: '${locale === 'zh' ? '新增组合索引' : 'Add composite index'}',
          text: '${locale === 'zh' ? '查询延迟预计降低 62%。' : 'Reduces query latency by 62%.'}',
          confidence: 'high',
          label: '${locale === 'zh' ? '高置信度' : 'High confidence'}',
        },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxRecommendationCard = pickReactComponent(TuffexReact, 'TxRecommendationCard')
      return React.createElement(TxRecommendationCard, {
        title: locale === 'zh' ? '应用索引优化建议？' : 'Apply index optimization?',
        options: [
          {
            key: 'opt1',
            short: locale === 'zh' ? '新增组合索引' : 'Add composite index',
            text: locale === 'zh' ? '查询延迟预计降低 62%。' : 'Reduces query latency by 62%.',
            confidence: 'high',
            label: locale === 'zh' ? '高置信度' : 'High confidence',
          },
        ],
      })
    },
  },

  sources: {
    reactCode: locale => `import { TxSources } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function SourcesDemo() {
  return (
    <TxSources
      defaultOpen
      sources={[
        { id: 's1', url: 'https://tuff.tagzxia.com', title: '${locale === 'zh' ? 'TuffEx 官方文档' : 'TuffEx Documentation'}' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxSources = pickReactComponent(TuffexReact, 'TxSources')
      return React.createElement(TxSources, {
        defaultOpen: true,
        sources: [
          { id: 's1', url: 'https://tuff.tagzxia.com', title: locale === 'zh' ? 'TuffEx 官方文档' : 'TuffEx Documentation' },
        ],
      })
    },
  },

  'suggestion-chips': {
    reactCode: locale => `import { TxSuggestionChips } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function SuggestionChipsDemo() {
  return (
    <TxSuggestionChips
      suggestions={[
        { id: '1', text: '${locale === 'zh' ? '总结核心风险' : 'Summarize key risks'}' },
        { id: '2', text: '${locale === 'zh' ? '拟定迁移计划' : 'Draft migration plan'}' },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxSuggestionChips = pickReactComponent(TuffexReact, 'TxSuggestionChips')
      return React.createElement(TxSuggestionChips, {
        suggestions: [
          { id: '1', text: locale === 'zh' ? '总结核心风险' : 'Summarize key risks' },
          { id: '2', text: locale === 'zh' ? '拟定迁移计划' : 'Draft migration plan' },
        ],
      })
    },
  },

  'task-rows': {
    reactCode: locale => `import { TxTaskRows } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function TaskRowsDemo() {
  return (
    <TxTaskRows
      rows={[
        {
          id: 't1',
          label: '${locale === 'zh' ? '扫描工作区' : 'Scan repository'}',
          status: 'done',
          amount: '${locale === 'zh' ? '42 个文件' : '42 files'}',
          details: [{ label: '${locale === 'zh' ? '索引符号数' : 'Indexed symbols'}', meta: '1,284' }],
        },
      ]}
    />
  )
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxTaskRows = pickReactComponent(TuffexReact, 'TxTaskRows')
      return React.createElement(TxTaskRows, {
        rows: [
          {
            id: 't1',
            label: locale === 'zh' ? '扫描工作区' : 'Scan repository',
            status: 'done',
            amount: locale === 'zh' ? '42 个文件' : '42 files',
            details: [{ label: locale === 'zh' ? '索引符号数' : 'Indexed symbols', meta: '1,284' }],
          },
        ],
      })
    },
  },

  'thinking-orb': {
    reactCode: () => `import { TxThinkingOrb } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function ThinkingOrbDemo() {
  return <TxThinkingOrb state="weaving" size={64} displaySize={48} variant="gradient" />
}`,
    renderReact: (React, TuffexReact) => {
      const TxThinkingOrb = pickReactComponent(TuffexReact, 'TxThinkingOrb')
      return React.createElement(TxThinkingOrb, {
        state: 'weaving',
        size: 64,
        displaySize: 48,
        variant: 'gradient',
      })
    },
  },

  'working-indicator': {
    reactCode: locale => `import { TxWorkingIndicator } from '@talex-touch/tuffex-react'
import '@talex-touch/tuffex-react/style.css'

export function WorkingIndicatorDemo() {
  return <TxWorkingIndicator label="${locale === 'zh' ? '正在分析工作区' : 'Analyzing workspace'}" variant="drive" />
}`,
    renderReact: (React, TuffexReact, locale) => {
      const TxWorkingIndicator = pickReactComponent(TuffexReact, 'TxWorkingIndicator')
      return React.createElement(TxWorkingIndicator, {
        label: locale === 'zh' ? '正在分析工作区' : 'Analyzing workspace',
        variant: 'drive',
      })
    },
  },
}
