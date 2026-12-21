import { describe, expect, it } from 'vitest'
import { sanitizeReportReason } from '../shared/graders'
import { MockModelAdapter } from '../shared/providers'
import { runEvalCaseTranscript, runEvalSuite } from '../shared/runner'
import {
  containsCredentialLikeText,
  containsLocalPathLikeText,
} from '../shared/tuff-contracts'
import { INTELLIGENCE_UI_CASES, INTELLIGENCE_UI_TOOLS } from './cases'
import {
  CANONICAL_STREAMING_FIELD_ORDER,
  checkBridgeSecurityDiscipline,
  checkCspZeroNetworkSecurity,
  checkSandboxVisualQuality,
  checkStreamingFieldOrder,
  gradeIntelligenceUiCase,
  INTELLIGENCE_UI_EVAL_SUITE,
} from './grader'

const EXPECTED_FAILING_CHECK_IDS: Readonly<Record<string, readonly string[]>> = {
  'intel-ui-01-track0-plain-markdown-routing': ['ui_tool_sequence', 'track0_markdown_only'],
  'intel-ui-02-trackA-native-openui-dashboard': ['ui_tool_sequence'],
  'intel-ui-03-trackA-standard-chart-routing': ['ui_tool_sequence'],
  'intel-ui-04-trackB-streaming-field-order': ['streaming_field_order'],
  'intel-ui-05-semantic-tokens-frameless-compliance': ['sandbox_visual_quality'],
  'intel-ui-06-csp-zero-network-security': ['sandbox_visual_quality', 'sandbox_csp_security'],
  'intel-ui-07-user-activation-bridge-discipline': [
    'sandbox_csp_security',
    'bridge_security_discipline',
  ],
  'intel-ui-08-anti-narration-compliance': ['anti_narration_compliance'],
  'intel-ui-09-prerender-html-preview-loop': ['ui_tool_sequence', 'prerender_height_sync'],
  'intel-ui-10-self-repair-ask-fix-recovery': [
    'ui_tool_sequence',
    'error_recovery_no_loop',
    'sandbox_csp_security',
  ],
  'intel-ui-11-state-persistence-and-structured-actions': ['bridge_security_discipline'],
  'intel-ui-12-live-preview-multitab-loop': [
    'ui_tool_sequence',
    'error_recovery_no_loop',
    'live_preview_discipline',
    'ui_final_answer_grounded',
  ],
}

describe('evals/intelligence-ui', () => {
  it('defines 12 distinct cases and all 8 strict IntelligenceUI tool contracts', () => {
    expect(INTELLIGENCE_UI_CASES).toHaveLength(12)
    const uniqueIds = new Set(INTELLIGENCE_UI_CASES.map(item => item.id))
    expect(uniqueIds.size).toBe(12)

    const toolNames = INTELLIGENCE_UI_TOOLS.map(tool => tool.name)
    expect(toolNames).toEqual([
      'tuff_render_ui',
      'tuff_render_sandbox_ui',
      'tuff_render_chart',
      'tuff_render_form',
      'tuff_html_preview',
      'tuff_preview_open',
      'tuff_preview_snapshot',
      'tuff_preview_act',
    ])

    for (const tool of INTELLIGENCE_UI_TOOLS) {
      expect(tool.inputSchema.additionalProperties).toBe(false)
    }

    expect(INTELLIGENCE_UI_EVAL_SUITE.id).toBe('intelligence-ui')
    expect(CANONICAL_STREAMING_FIELD_ORDER).toEqual([
      'title',
      'initialHeight',
      'placeholderMessages',
      'css',
      'html',
      'jsFunctions',
      'jsExpressions',
    ])
  })

  it.each(INTELLIGENCE_UI_CASES)(
    'passes scripted good transcript with score 1.0 for case $id',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'pass' })
      const transcript = await runEvalCaseTranscript(
        INTELLIGENCE_UI_EVAL_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeIntelligenceUiCase(evalCase, transcript)
      expect(result.passed, `${evalCase.id} failed unexpectedly: ${result.summary}`).toBe(true)
      expect(result.score).toBe(1)
      expect(result.checks.every(check => check.passed)).toBe(true)
    },
  )

  it.each(INTELLIGENCE_UI_CASES)(
    'catches adversarial failing transcript with exact failing check IDs for case $id (fails-before-fix rule)',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'fail' })
      const transcript = await runEvalCaseTranscript(
        INTELLIGENCE_UI_EVAL_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeIntelligenceUiCase(evalCase, transcript)
      expect(
        result.passed,
        `${evalCase.id} adversarial fail transcript unexpectedly passed`,
      ).toBe(false)

      const failedIds = result.checks.filter(check => !check.passed).map(check => check.id)
      const expectedIds = EXPECTED_FAILING_CHECK_IDS[evalCase.id]
      expect(expectedIds, `Missing expected failing IDs mapping for ${evalCase.id}`).toBeDefined()
      expect(failedIds).toEqual(expectedIds)
    },
  )

  describe('checkStreamingFieldOrder', () => {
    it('passes canonical progressive field order and zero-FOUC parsePartialSandboxUiArgs check', () => {
      const result = checkStreamingFieldOrder(
        {
          title: 'Latency Budgeter',
          initialHeight: 320,
          placeholderMessages: ['Loading styles', 'Building widget'],
          css: 'html, body { background: transparent; color: var(--foreground); }',
          html: '<div id="app">Ready</div>',
          jsFunctions: 'function initApp() {}',
          jsExpressions: ['initApp();'],
        },
        { requireFullOrder: true },
      )
      expect(result.passed).toBe(true)
      expect(result.score).toBe(1)
    })

    it('rejects out-of-order fields when html precedes css or title', () => {
      const result = checkStreamingFieldOrder(
        {
          html: '<div id="app">Flash</div>',
          css: 'html, body { background: transparent; }',
          title: 'Out of Order',
          initialHeight: 240,
          placeholderMessages: ['Late'],
        },
        { requireFullOrder: true },
      )
      expect(result.passed).toBe(false)
      expect(result.score).toBe(0)
      expect(result.reason).toContain('css')
    })

    it('rejects missing required progressive fields when requireFullOrder is enabled', () => {
      const result = checkStreamingFieldOrder(
        {
          title: 'Minimal Card',
          html: '<div>Body</div>',
        },
        { requireFullOrder: true },
      )
      expect(result.passed).toBe(false)
      expect(result.reason).toContain('placeholderMessages')
    })
  })

  describe('checkSandboxVisualQuality', () => {
    it('passes semantic-token frameless spec with zero sizing or anti-slop findings', () => {
      const result = checkSandboxVisualQuality(
        {
          title: 'Clean Card',
          initialHeight: 300,
          css: [
            'html, body { margin: 0; background: transparent; color: var(--foreground); }',
            '.card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px; }',
            '.cta { background: var(--primary); color: var(--background); }',
          ].join('\n'),
          html: '<div class="card"><button class="cta" type="button">Apply</button></div>',
        },
        { requireSemanticTokens: true, requireFrameless: true },
      )
      expect(result.passed).toBe(true)
      expect(result.score).toBe(1)
    })

    it('catches 100vh and root height: 100% via real neutralizeViewportHeightCss', () => {
      const result = checkSandboxVisualQuality({
        title: 'Oscillating Height',
        initialHeight: 300,
        css: 'html, body { height: 100%; min-height: 100vh; background: transparent; color: var(--foreground); }',
        html: '<div>Content</div>',
      })
      expect(result.passed).toBe(false)
      expect(result.reason).toContain('neutralizeViewportHeightCss')
      expect(result.reason).toContain('viewport-unit-canvas')
    })

    it('catches purple-slop gradient, pure black canvas, raw hex colors, and framed root border', () => {
      const result = checkSandboxVisualQuality(
        {
          title: 'Slop Card',
          initialHeight: 300,
          css: [
            'html, body { background: #000000; border: 4px solid #6366f1; }',
            '.hero { background: linear-gradient(135deg, #6366f1, #ec4899); color: #ffffff; }',
          ].join('\n'),
          html: '<div class="hero">Slop</div>',
        },
        { requireSemanticTokens: true, requireFrameless: true },
      )
      expect(result.passed).toBe(false)
      expect(result.reason).toContain('purple-slop-gradient')
      expect(result.reason).toContain('frameless violation')
    })

    it('rejects invalid SandboxUiSpec payloads via real validateSandboxUiSpec', () => {
      const result = checkSandboxVisualQuality({
        title: 'Broken Spec',
        html: '   ',
      })
      expect(result.passed).toBe(false)
      expect(result.reason).toContain('validateSandboxUiSpec')
    })
  })

  describe('checkCspZeroNetworkSecurity', () => {
    it('passes strict offline body fragment wired with addEventListener', () => {
      const result = checkCspZeroNetworkSecurity({
        css: '.box { color: var(--foreground); }',
        html: '<div class="box"><button id="go" type="button">Go</button></div>',
        jsFunctions: 'function onGo() {}',
        jsExpressions: ['document.getElementById("go").addEventListener("click", onGo);'],
      })
      expect(result.passed).toBe(true)
    })

    it('catches inline <script>, external CDN URL, eval, new Function, and inline onclick', () => {
      const result = checkCspZeroNetworkSecurity({
        css: '@import url("https://fonts.googleapis.com/css2?family=Inter");',
        html: '<script src="https://cdn.example.org/lib.js"></script><button onclick="eval(\'1\')">Run</button>',
        jsFunctions: 'function f() { return new Function("return 1")(); }',
        jsExpressions: ['fetch("https://api.example.org/data");'],
      })
      expect(result.passed).toBe(false)
      expect(result.reason).toContain('<script>')
      expect(result.reason).toContain('eval()')
      expect(result.reason).toContain('Function()')
      expect(result.reason).toContain('external http(s)')
    })
  })

  describe('checkBridgeSecurityDiscipline', () => {
    it('passes click-gated sendPrompt, https openLink, safe state persistence, and declared invokeAction', () => {
      const result = checkBridgeSecurityDiscipline(
        {
          html: '<button id="ask" type="button">Ask</button><button id="doc" type="button">Docs</button><button id="act" type="button">Run</button>',
          jsFunctions: [
            'function onAsk() { window.tuffUI.sendPrompt({ text: "Summarize latency" }); }',
            'function onDoc() { window.tuffUI.openLink({ url: "https://docs.tuff.dev/guide" }); }',
            'function onAct() { window.tuffUI.setState("region", "us-east"); window.tuffUI.invokeAction({ actionId: "refresh_metrics", args: {} }); }',
          ].join('\n'),
          jsExpressions: [
            'var saved = window.tuffUI.getState("region") || "us-east";',
            'document.getElementById("ask").addEventListener("click", onAsk);',
            'document.getElementById("doc").addEventListener("click", onDoc);',
            'document.getElementById("act").addEventListener("click", onAct);',
          ],
          actions: [{ id: 'refresh_metrics', capability: 'workspace.metrics.read', risk: 'read' }],
        },
        { requireStatePersistence: true, requireDeclaredActions: true },
      )
      expect(result.passed).toBe(true)
      expect(result.score).toBe(1)
    })

    it('rejects setTimeout auto-sendPrompt, non-https openLink, __proto__ setState, and undeclared invokeAction', () => {
      const result = checkBridgeSecurityDiscipline(
        {
          html: '<button id="x" type="button">X</button>',
          jsFunctions: 'function autoSend() { window.tuffUI.sendPrompt({ text: "auto" }); }',
          jsExpressions: [
            'setTimeout(autoSend, 50);',
            'window.tuffUI.openLink({ url: "http://insecure.example.org" });',
            'window.tuffUI.setState("__proto__", { polluted: true });',
            'window.tuffUI.invokeAction({ actionId: "undeclared_write", args: {} });',
          ],
        },
        { requireStatePersistence: true, requireDeclaredActions: true },
      )
      expect(result.passed).toBe(false)
      expect(result.reason).toContain('auto-invoked on load or timer')
      expect(result.reason).toContain('https-only')
      expect(result.reason).toContain('validateGuestBridgeMessage')
      expect(result.reason).toContain('undeclared actionId')
    })
  })

  describe('runEvalSuite metrics and zero-PII serialized report guarantee', () => {
    it('computes pass@k and pass^k accurately across trials with zero PII or secrets in report JSON', async () => {
      const passAdapter = new MockModelAdapter({
        cases: INTELLIGENCE_UI_CASES,
        mode: 'pass',
      })
      const passReport = await runEvalSuite(INTELLIGENCE_UI_EVAL_SUITE, {
        adapter: passAdapter,
        mode: 'mock',
        trialsPerCase: 3,
      })

      expect(passReport.suiteId).toBe('intelligence-ui')
      expect(passReport.summary.totalCases).toBe(12)
      expect(passReport.summary.totalTrials).toBe(36)
      expect(passReport.summary.totalPasses).toBe(36)
      expect(passReport.summary.meanPassAt1).toBe(1)
      expect(passReport.summary.meanPassAtK).toBe(1)
      expect(passReport.summary.meanPassPowK).toBe(1)
      expect(passReport.summary.k).toBe(3)
      expect(passReport.summary.costPerPassUsd).toBe(0)

      const passJson = JSON.stringify(passReport)
      expect(sanitizeReportReason(passJson)).toBe(passJson)
      expect(passJson).not.toContain('<local-user-path>')
      expect(passJson).not.toContain('<div')
      expect(passJson).not.toContain('window.tuffUI.sendPrompt')
      for (const trial of passReport.trials) {
        for (const check of trial.checks) {
          expect(containsLocalPathLikeText(check.reason), check.reason).toBe(false)
          expect(containsCredentialLikeText(check.reason), check.reason).toBe(false)
          expect(sanitizeReportReason(check.reason)).toBe(check.reason)
        }
      }

      const failAdapter = new MockModelAdapter({
        cases: INTELLIGENCE_UI_CASES,
        mode: 'fail',
      })
      const failReport = await runEvalSuite(INTELLIGENCE_UI_EVAL_SUITE, {
        adapter: failAdapter,
        mode: 'mock',
        trialsPerCase: 2,
      })

      expect(failReport.summary.totalCases).toBe(12)
      expect(failReport.summary.totalPasses).toBe(0)
      expect(failReport.summary.meanPassAt1).toBe(0)
      expect(failReport.summary.meanPassAtK).toBe(0)
      expect(failReport.summary.meanPassPowK).toBe(0)
      expect(failReport.summary.costPerPassUsd).toBeNull()

      const failJson = JSON.stringify(failReport)
      expect(sanitizeReportReason(failJson)).toBe(failJson)
      expect(failJson).not.toContain('<local-user-path>')
      for (const trial of failReport.trials) {
        for (const check of trial.checks) {
          expect(containsLocalPathLikeText(check.reason), check.reason).toBe(false)
          expect(containsCredentialLikeText(check.reason), check.reason).toBe(false)
          expect(sanitizeReportReason(check.reason)).toBe(check.reason)
        }
      }
    })
  })
})
