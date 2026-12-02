import type { ShowcaseLocale, WcShowcasePart } from './types'

interface AiWcSample {
  /** The tag the live stage waits for before it mounts the markup. */
  tag: string
  markup: Readonly<Record<ShowcaseLocale, string>>
}

/** Markup of the Web Components showcase of the 36 AI Suite modules (`stream-text` lives in `tuffex-framework-showcases.ts`). */
const AI_WC_SAMPLES: Readonly<Record<string, AiWcSample>> = {
  'agent-screen': {
    tag: 'tx-agent-screen',
    markup: {
      en: `<tx-agent-screen label="Workspace preview" state="loading" expandable></tx-agent-screen>`,
      zh: `<tx-agent-screen label="工作区画面预览" state="loading" expandable></tx-agent-screen>`,
    },
  },
  'agent-trace': {
    tag: 'tx-agent-trace',
    markup: {
      en: `<tx-agent-trace variant="steps" default-open rows='[
  {"id":"1","primary":"Read workspace","secondary":"packages/tuffex-wc","mono":true,"status":"done"},
  {"id":"2","primary":"Verify parity","secondary":"200 / 200 modules","mono":true,"status":"active"}
]'></tx-agent-trace>`,
      zh: `<tx-agent-trace variant="steps" default-open rows='[
  {"id":"1","primary":"读取工作区","secondary":"packages/tuffex-wc","mono":true,"status":"done"},
  {"id":"2","primary":"校验三端覆盖","secondary":"200 / 200 模块","mono":true,"status":"active"}
]'></tx-agent-trace>`,
    },
  },
  agents: {
    tag: 'tx-agents-list',
    markup: {
      en: `<tx-agents-list selected-id="architect" agents='[
  {"id":"architect","name":"Architect","description":"Designs cross-framework contracts","badgeText":"Active"},
  {"id":"verifier","name":"Verifier","description":"Runs typecheck, lint, and tests"}
]'></tx-agents-list>`,
      zh: `<tx-agents-list selected-id="architect" agents='[
  {"id":"architect","name":"架构师","description":"负责跨框架契约设计","badgeText":"运行中"},
  {"id":"verifier","name":"验证员","description":"执行类型检查、Lint 与测试"}
]'></tx-agents-list>`,
    },
  },
  'ai-elements': {
    tag: 'tx-ai-conversation',
    markup: {
      en: `<tx-ai-conversation messages='[
  {"id":"m1","role":"user","content":"Are Vue, React, and WC in parity?"},
  {"id":"m2","role":"assistant","content":"Yes — all 200 modules ship across Vue, React, and Web Components."}
]'></tx-ai-conversation>`,
      zh: `<tx-ai-conversation messages='[
  {"id":"m1","role":"user","content":"Vue、React 与 WC 已全量对齐吗？"},
  {"id":"m2","role":"assistant","content":"是的，全部 200 个组件模块已在三端完整适配。"}
]'></tx-ai-conversation>`,
    },
  },
  'approval-card': {
    tag: 'tx-approval-card',
    markup: {
      en: `<tx-approval-card questions='[
  {"id":"env","question":"Target deployment environment?","options":[{"value":"staging","label":"Staging"},{"value":"prod","label":"Production"}]}
]'></tx-approval-card>`,
      zh: `<tx-approval-card questions='[
  {"id":"env","question":"选择目标部署环境？","options":[{"value":"staging","label":"预发环境"},{"value":"prod","label":"生产环境"}]}
]'></tx-approval-card>`,
    },
  },
  'attachment-tray': {
    tag: 'tx-attachment-tray',
    markup: {
      en: `<tx-attachment-tray removable attachments='[
  {"kind":"file","id":"f1","name":"architecture.md","size":14320},
  {"kind":"file","id":"f2","name":"release-notes.pdf","size":48200}
]'></tx-attachment-tray>`,
      zh: `<tx-attachment-tray removable attachments='[
  {"kind":"file","id":"f1","name":"架构说明.md","size":14320},
  {"kind":"file","id":"f2","name":"发布说明.pdf","size":48200}
]'></tx-attachment-tray>`,
    },
  },
  'bot-avatar': {
    tag: 'tx-bot-avatar',
    markup: {
      en: `<div class="tuff-fw-stage__row">
  <tx-bot-avatar type="clover" state="idle" size="56"></tx-bot-avatar>
  <tx-bot-avatar type="clover" state="working" size="56"></tx-bot-avatar>
  <tx-bot-avatar type="clover" state="happy" size="56"></tx-bot-avatar>
</div>`,
      zh: `<div class="tuff-fw-stage__row">
  <tx-bot-avatar type="clover" state="idle" size="56"></tx-bot-avatar>
  <tx-bot-avatar type="clover" state="working" size="56"></tx-bot-avatar>
  <tx-bot-avatar type="clover" state="happy" size="56"></tx-bot-avatar>
</div>`,
    },
  },
  'chain-of-thought': {
    tag: 'tx-chain-of-thought',
    markup: {
      en: `<tx-chain-of-thought default-open steps='[
  {"id":"1","kind":"thinking","title":"Inspecting workspace","status":"done","durationMs":420},
  {"id":"2","kind":"tool","title":"Running test suite","status":"done","durationMs":680}
]'></tx-chain-of-thought>`,
      zh: `<tx-chain-of-thought default-open steps='[
  {"id":"1","kind":"thinking","title":"检查工作区依赖","status":"done","durationMs":420},
  {"id":"2","kind":"tool","title":"运行单元测试套件","status":"done","durationMs":680}
]'></tx-chain-of-thought>`,
    },
  },
  chat: {
    tag: 'tx-chat-list',
    markup: {
      en: `<tx-chat-list messages='[
  {"id":"1","role":"user","content":"Summarize the latest parity milestone."},
  {"id":"2","role":"assistant","content":"All 200 TuffEx modules now run natively across Vue, React, and Web Components."}
]'></tx-chat-list>`,
      zh: `<tx-chat-list messages='[
  {"id":"1","role":"user","content":"总结本次跨框架适配里程碑。"},
  {"id":"2","role":"assistant","content":"全部 200 个 TuffEx 模块现已支持 Vue、React 与 Web Components。"}
]'></tx-chat-list>`,
    },
  },
  'choice-card': {
    tag: 'tx-choice-card',
    markup: {
      en: `<tx-choice-card steps='[
  {"id":"s1","title":"Choose build target","options":[
    {"id":"esm","label":"ES Modules","description":"Tree-shakeable modern output"},
    {"id":"wc","label":"Web Components","description":"Framework-agnostic Light DOM"}
  ]}
]'></tx-choice-card>`,
      zh: `<tx-choice-card steps='[
  {"id":"s1","title":"选择构建目标","options":[
    {"id":"esm","label":"ES Modules","description":"支持 Tree-shaking 的现代产物"},
    {"id":"wc","label":"Web Components","description":"跨框架 Light DOM 自定义元素"}
  ]}
]'></tx-choice-card>`,
    },
  },
  'code-stream': {
    tag: 'tx-code-stream',
    markup: {
      en: `<tx-code-stream lang="typescript" filename="parity.ts" lang-label="TypeScript" code="export const parity = { vue: 200, react: 200, wc: 200 }"></tx-code-stream>`,
      zh: `<tx-code-stream lang="typescript" filename="parity.ts" lang-label="TypeScript" code="export const parity = { vue: 200, react: 200, wc: 200 }"></tx-code-stream>`,
    },
  },
  'context-cards': {
    tag: 'tx-context-cards',
    markup: {
      en: `<tx-context-cards total="12" chunks='[
  {"id":"c1","title":"Runtime invariants","body":"The scheduler decides the executor.","chars":"34 chars","source":{"name":"AGENTS.md","badge":"MD"}}
]'></tx-context-cards>`,
      zh: `<tx-context-cards title="上下文片段" total="12" chunks='[
  {"id":"c1","title":"运行时约束","body":"由调度器统一决定执行器与配置。","chars":"16 字符","source":{"name":"AGENTS.md","badge":"MD"}}
]'></tx-context-cards>`,
    },
  },
  'context-indicator': {
    tag: 'tx-context-indicator',
    markup: {
      en: `<tx-context-indicator used-tokens="48200" max-tokens="200000"></tx-context-indicator>`,
      zh: `<tx-context-indicator used-tokens="48200" max-tokens="200000" label="上下文占用"></tx-context-indicator>`,
    },
  },
  'conversation-stream': {
    tag: 'tx-conversation-stream',
    markup: {
      en: `<tx-conversation-stream style="display: block; height: 200px" item-key="id" items='[
  {"id":"1","content":"First turn in the stream."},
  {"id":"2","content":"Second turn pinned smoothly to the bottom."}
]'></tx-conversation-stream>`,
      zh: `<tx-conversation-stream style="display: block; height: 200px" item-key="id" items='[
  {"id":"1","content":"第一轮对话内容。"},
  {"id":"2","content":"第二轮对话，平滑吸附底部。"}
]'></tx-conversation-stream>`,
    },
  },
  'fine-tune-card': {
    tag: 'tx-fine-tune-card',
    markup: {
      en: `<tx-fine-tune-card values='{"layout":"row","width":320,"height":180,"radius":12,"opacity":100,"type":"card"}' type-options='[{"value":"card","label":"Card"},{"value":"panel","label":"Panel"}]'></tx-fine-tune-card>`,
      zh: `<tx-fine-tune-card title="参数微调" values='{"layout":"row","width":320,"height":180,"radius":12,"opacity":100,"type":"card"}' type-options='[{"value":"card","label":"卡片"},{"value":"panel","label":"面板"}]'></tx-fine-tune-card>`,
    },
  },
  flowchart: {
    tag: 'tx-flowchart',
    markup: {
      en: `<tx-flowchart controls height="260" nodes='[
  {"id":"n1","label":"Trigger","tone":"violet","x":160,"y":24,"title":"Prompt"},
  {"id":"n2","label":"Action","tone":"green","x":160,"y":148,"title":"Deploy"}
]' edges='[{"from":"n1","to":"n2","markerEnd":"arrow","pulse":true}]'></tx-flowchart>`,
      zh: `<tx-flowchart controls height="260" nodes='[
  {"id":"n1","label":"触发器","tone":"violet","x":160,"y":24,"title":"指令输入"},
  {"id":"n2","label":"动作","tone":"green","x":160,"y":148,"title":"执行发布"}
]' edges='[{"from":"n1","to":"n2","markerEnd":"arrow","pulse":true}]'></tx-flowchart>`,
    },
  },
  'inline-citation': {
    tag: 'tx-inline-citation',
    markup: {
      en: `<tx-inline-citation source='{"id":"s1","url":"https://tuff.tagzxia.com","title":"TuffEx Docs"}'></tx-inline-citation>`,
      zh: `<tx-inline-citation source='{"id":"s1","url":"https://tuff.tagzxia.com","title":"TuffEx 文档"}'></tx-inline-citation>`,
    },
  },
  'insight-cards': {
    tag: 'tx-insight-cards',
    markup: {
      en: `<tx-insight-cards pages='[{"key":"p1","prose":"Latency dropped across p95 builds.","suggestion":"Show breakdown"}]'>
  <tx-insight-metric label="Build Time" value="-18.4" detail="-4.2s"></tx-insight-metric>
</tx-insight-cards>`,
      zh: `<tx-insight-cards pages='[{"key":"p1","prose":"P95 构建耗时显著下降。","suggestion":"查看细分耗时"}]'>
  <tx-insight-metric label="构建耗时" value="-18.4" detail="-4.2s"></tx-insight-metric>
</tx-insight-cards>`,
    },
  },
  'matrix-loader': {
    tag: 'tx-matrix-loader',
    markup: {
      en: `<tx-matrix-loader state="thinking" era="oled" size="md" show-label></tx-matrix-loader>`,
      zh: `<tx-matrix-loader state="thinking" era="oled" size="md" show-label label="思考中"></tx-matrix-loader>`,
    },
  },
  'message-actions': {
    tag: 'tx-message-actions',
    markup: {
      en: `<tx-message-actions copy-text="Copied response" regenerable speakable></tx-message-actions>`,
      zh: `<tx-message-actions copy-text="已复制回复" copy-label="复制" copied-label="已复制" regenerate-label="重新生成" speak-label="朗读" regenerable speakable></tx-message-actions>`,
    },
  },
  miko: {
    tag: 'tx-miko',
    markup: {
      en: `<tx-miko state="working" size="md" interactive></tx-miko>`,
      zh: `<tx-miko state="working" size="md" interactive></tx-miko>`,
    },
  },
  'mode-chip': {
    tag: 'tx-mode-chip',
    markup: {
      en: `<div class="tuff-fw-stage__row">
  <tx-mode-chip label="Request approval" tone="warning"></tx-mode-chip>
  <tx-mode-chip label="Auto plan" tone="primary"></tx-mode-chip>
</div>`,
      zh: `<div class="tuff-fw-stage__row">
  <tx-mode-chip label="需要审批" tone="warning"></tx-mode-chip>
  <tx-mode-chip label="自动规划" tone="primary"></tx-mode-chip>
</div>`,
    },
  },
  'prompt-bar': {
    tag: 'tx-prompt-bar',
    markup: {
      en: `<tx-prompt-bar placeholder="Ask anything..." dictatable models='[{"key":"pro","name":"Tuff Pro","tag":"Fast"}]' model="pro"></tx-prompt-bar>`,
      zh: `<tx-prompt-bar placeholder="输入任意问题…" dictatable models='[{"key":"pro","name":"Tuff Pro","tag":"快速"}]' model="pro"></tx-prompt-bar>`,
    },
  },
  'reasoning-disclosure': {
    tag: 'tx-reasoning-disclosure',
    markup: {
      en: `<tx-reasoning-disclosure text="Verified all 200 modules across Vue, React, and Web Components." duration-ms="1400" default-open></tx-reasoning-disclosure>`,
      zh: `<tx-reasoning-disclosure text="已完成 Vue、React 与 Web Components 全部 200 个模块的校验。" duration-ms="1400" default-open></tx-reasoning-disclosure>`,
    },
  },
  'recommendation-card': {
    tag: 'tx-recommendation-card',
    markup: {
      en: `<tx-recommendation-card title="Recommended migration" options='[
  {"key":"wc","text":"Wrap components in Light DOM custom elements.","short":"Light DOM WC","confidence":"high","label":"High confidence","cta":"Apply"}
]'></tx-recommendation-card>`,
      zh: `<tx-recommendation-card title="推荐迁移方案" options='[
  {"key":"wc","text":"使用 Light DOM 自定义元素共享主题变量。","short":"Light DOM WC","confidence":"high","label":"高置信度","cta":"采纳"}
]'></tx-recommendation-card>`,
    },
  },
  sources: {
    tag: 'tx-sources',
    markup: {
      en: `<tx-sources variant="stack" default-open sources='[
  {"id":"1","url":"https://tuff.tagzxia.com","title":"TuffEx Guide"},
  {"id":"2","url":"https://tuff.tagzxia.com/tuffex","title":"Component Matrix"}
]'></tx-sources>`,
      zh: `<tx-sources variant="stack" default-open sources='[
  {"id":"1","url":"https://tuff.tagzxia.com","title":"TuffEx 指南"},
  {"id":"2","url":"https://tuff.tagzxia.com/tuffex","title":"组件兼容矩阵"}
]'></tx-sources>`,
    },
  },
  'stream-element': {
    tag: 'tx-stream-element',
    markup: {
      en: `<tx-stream-element content="### Answer&#10;&#10;Streamed directly inside a Light DOM custom element."></tx-stream-element>`,
      zh: `<tx-stream-element content="### 回答&#10;&#10;在 Light DOM 自定义元素内流式渲染结构化内容。"></tx-stream-element>`,
    },
  },
  'stream-markdown': {
    tag: 'tx-stream-markdown',
    markup: {
      en: `<tx-stream-markdown content="## Stream Markdown&#10;&#10;Renders **incremental** markdown safely with XSS sanitization."></tx-stream-markdown>`,
      zh: `<tx-stream-markdown content="## 流式 Markdown&#10;&#10;安全增量渲染 **Markdown** 内容，内置 XSS 清洗。"></tx-stream-markdown>`,
    },
  },
  'suggestion-chips': {
    tag: 'tx-suggestion-chips',
    markup: {
      en: `<tx-suggestion-chips suggestions='[
  {"id":"1","text":"Summarize diff"},
  {"id":"2","text":"Run unit tests"}
]'></tx-suggestion-chips>`,
      zh: `<tx-suggestion-chips suggestions='[
  {"id":"1","text":"总结变更差异"},
  {"id":"2","text":"运行单元测试"}
]'></tx-suggestion-chips>`,
    },
  },
  'task-rows': {
    tag: 'tx-task-rows',
    markup: {
      en: `<tx-task-rows rows='[
  {"id":"t1","label":"Audit AI exports","status":"done","amount":"36 modules"},
  {"id":"t2","label":"Run verification","status":"running"}
]'></tx-task-rows>`,
      zh: `<tx-task-rows rows='[
  {"id":"t1","label":"核对 AI 导出","status":"done","amount":"36 个模块"},
  {"id":"t2","label":"执行回归验证","status":"running"}
]'></tx-task-rows>`,
    },
  },
  'thinking-orb': {
    tag: 'tx-thinking-orb',
    markup: {
      en: `<tx-thinking-orb state="weaving" size="64" variant="gradient" palette="violet"></tx-thinking-orb>`,
      zh: `<tx-thinking-orb state="weaving" size="64" variant="gradient" palette="violet"></tx-thinking-orb>`,
    },
  },
  'tool-call-card': {
    tag: 'tx-tool-call-card',
    markup: {
      en: `<tx-tool-call-card default-expanded tool-call='{"type":"tool-call","id":"tc1","name":"search_code","status":"done","summary":"12 matches","output":"Found 12 matches","durationMs":180}'></tx-tool-call-card>`,
      zh: `<tx-tool-call-card default-expanded tool-call='{"type":"tool-call","id":"tc1","name":"search_code","status":"done","summary":"12 处匹配","output":"共找到 12 处匹配","durationMs":180}'></tx-tool-call-card>`,
    },
  },
  'tool-chips': {
    tag: 'tx-tool-chips',
    markup: {
      en: `<tx-tool-chips rows='[{"id":"r1","label":"Read","chip":"src/manifest.ts","icon":"read","mono":true}]' diffs='[{"file":"src/manifest-ai.ts","add":42,"del":0}]'></tx-tool-chips>`,
      zh: `<tx-tool-chips rows='[{"id":"r1","label":"读取","chip":"src/manifest.ts","icon":"read","mono":true}]' diffs='[{"file":"src/manifest-ai.ts","add":42,"del":0}]'></tx-tool-chips>`,
    },
  },
  'tool-confirmation': {
    tag: 'tx-tool-confirmation',
    markup: {
      en: `<tx-tool-confirmation tool-name="run_command" summary="Run package tests" input="pnpm test" risk="execute"></tx-tool-confirmation>`,
      zh: `<tx-tool-confirmation tool-name="run_command" summary="运行包测试套件" input="pnpm test" risk="execute" allow-label="允许" deny-label="拒绝"></tx-tool-confirmation>`,
    },
  },
  'voice-clip': {
    tag: 'tx-voice-clip',
    markup: {
      en: `<tx-voice-clip duration-ms="14500" peaks='[0.2,0.5,0.8,0.6,0.3,0.7,0.4]'></tx-voice-clip>`,
      zh: `<tx-voice-clip duration-ms="14500" peaks='[0.2,0.5,0.8,0.6,0.3,0.7,0.4]'></tx-voice-clip>`,
    },
  },
  'working-indicator': {
    tag: 'tx-working-indicator',
    markup: {
      en: `<tx-working-indicator label="Analyzing workspace" variant="drive"></tx-working-indicator>`,
      zh: `<tx-working-indicator label="正在分析工作区" variant="drive"></tx-working-indicator>`,
    },
  },
}

function toShowcase({ tag, markup }: AiWcSample): WcShowcasePart {
  return {
    wcTag: tag,
    wcCode: locale => markup[locale],
    mountWc(container, locale) {
      const host = document.createElement('div')
      host.innerHTML = markup[locale]
      container.append(host)
      return () => host.remove()
    },
  }
}

/** Web Components showcases for all 36 AI Suite modules beyond `stream-text`. */
export const AI_WC_SHOWCASES: Readonly<Record<string, WcShowcasePart>> = Object.fromEntries(
  Object.entries(AI_WC_SAMPLES).map(([id, sample]) => [id, toShowcase(sample)]),
)
