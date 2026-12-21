import type { ToolDefinition } from './tool-registry'
import {
  parseSandboxUiEnvelope,
  SANDBOX_UI_MAX_INLINE_HEIGHT,
  SANDBOX_UI_MAX_JS_EXPRESSIONS,
  SANDBOX_UI_MAX_PLACEHOLDERS,
  SANDBOX_UI_MAX_SOURCE_CHARS,
  SANDBOX_UI_RESULT_PREFIX
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { describe, expect, it } from 'vitest'
import { createToolRegistry, parseSandboxUiSpec } from './tool-registry'

function buildRegistry(): Map<string, ToolDefinition> {
  return createToolRegistry({
    searchFiles: async () => [],
    openPath: async () => '',
    agentContext: {
      readSkill: async () => '',
      listMcpServers: async () => [],
      listMcpTools: async () => [],
      callMcpTool: async () => ''
    },
    pluginFeatures: {
      listFeatures: () => [],
      findFeature: () => null,
      invokeFeature: async () => ({ handled: true })
    }
  })
}

function sandboxTool(): ToolDefinition {
  return buildRegistry().get('tuff_render_sandbox_ui')!
}

describe('tuff_render_sandbox_ui tool registration and validation', () => {
  it('registers tuff_render_sandbox_ui as read-risk on interactive surfaces only while preserving existing render tools', () => {
    const registry = buildRegistry()
    for (const name of [
      'tuff_render_sandbox_ui',
      'tuff_render_ui',
      'tuff_render_widget',
      'tuff_render_form',
      'tuff_render_chart'
    ]) {
      expect(registry.has(name), `expected ${name} to be registered`).toBe(true)
    }

    const tool = registry.get('tuff_render_sandbox_ui')!
    expect(tool.risk).toBe('read')
    expect(tool.surfaces).toEqual(['home-ui', 'workspace'])
    expect(tool.surfaces).not.toContain('headless')
    expect(tool.summarize({ title: 'Loan Calculator' })).toContain('Loan Calculator')
    expect(tool.summarize({})).toContain('sandboxed')
  })

  it('validates a well-formed spec, neutralizes viewport height CSS, clamps initialHeight, and emits the tuff:sandbox-ui: envelope', async () => {
    const result = await sandboxTool().execute({
      title: 'Compound Interest',
      initialHeight: 5000,
      placeholderMessages: ['Setting up sliders...', 'Computing schedule...'],
      css: 'html, body { height: 100vh; } .card { padding: 12px; }',
      html: '<section class="card"><button id="run">Run</button></section>',
      jsFunctions: 'function run() { return 42; }',
      jsExpressions: ['document.getElementById("run")?.addEventListener("click", run);'],
      mode: 'inline',
      description: 'Interactive interest calculator'
    })

    expect(result.isError).toBe(false)
    expect(result.output.startsWith(SANDBOX_UI_RESULT_PREFIX)).toBe(true)

    const parsed = parseSandboxUiEnvelope(result.output)
    expect(parsed).not.toBeNull()
    expect(parsed).toMatchObject({
      title: 'Compound Interest',
      initialHeight: SANDBOX_UI_MAX_INLINE_HEIGHT,
      placeholderMessages: ['Setting up sliders...', 'Computing schedule...'],
      html: '<section class="card"><button id="run">Run</button></section>',
      jsFunctions: 'function run() { return 42; }',
      jsExpressions: ['document.getElementById("run")?.addEventListener("click", run);'],
      mode: 'inline',
      description: 'Interactive interest calculator'
    })
    expect(parsed?.css).not.toMatch(/100vh/i)
  })

  it('rejects specs exceeding SANDBOX_UI_MAX_SOURCE_CHARS with a clean validation error', async () => {
    const oversizedHtml = `<div>${'x'.repeat(SANDBOX_UI_MAX_SOURCE_CHARS + 1)}</div>`
    const result = await sandboxTool().execute({
      title: 'Too Large',
      html: oversizedHtml
    })

    expect(result.isError).toBe(true)
    expect(result.code).toBe('TOOL_INPUT_INVALID')
    expect(result.output).toContain('exceeds limit')
    expect(result.output).not.toContain(SANDBOX_UI_RESULT_PREFIX)
  })

  it.each([
    ['missing html', { title: 'No HTML' }, 'html must be a non-empty string'],
    ['blank html', { html: '   \n\t  ' }, 'html must be a non-empty string'],
    ['invalid mode', { html: '<p>ok</p>', mode: 'popup' }, 'mode must be "inline" or "canvas"'],
    ['non-string title', { html: '<p>ok</p>', title: 123 }, 'title must be a string'],
    [
      'non-finite initialHeight',
      { html: '<p>ok</p>', initialHeight: Number.POSITIVE_INFINITY },
      'initialHeight must be a finite number'
    ],
    [
      'too many placeholderMessages',
      {
        html: '<p>ok</p>',
        placeholderMessages: Array.from(
          { length: SANDBOX_UI_MAX_PLACEHOLDERS + 1 },
          (_, i) => `msg ${i}`
        )
      },
      'placeholderMessages exceeds maximum'
    ],
    [
      'too many jsExpressions',
      {
        html: '<p>ok</p>',
        jsExpressions: Array.from({ length: SANDBOX_UI_MAX_JS_EXPRESSIONS + 1 }, () => 'noop()')
      },
      'jsExpressions exceeds maximum'
    ]
  ])('rejects invalid schema (%s) cleanly', async (_label, args, expectedMessage) => {
    const parsed = parseSandboxUiSpec(args)
    expect(typeof parsed).toBe('string')
    expect(parsed).toContain(expectedMessage)

    const result = await sandboxTool().execute(args)
    expect(result.isError).toBe(true)
    expect(result.code).toBe('TOOL_INPUT_INVALID')
    expect(result.output).toContain(expectedMessage)
    expect(result.output).not.toContain(SANDBOX_UI_RESULT_PREFIX)
  })
})
