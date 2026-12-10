import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import type { TxAiSegment } from '../types'
import { CHART_RESULT_PREFIX, FORM_RESULT_PREFIX } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import { describe, expect, it } from 'vitest'
import {
  formatLiveLogTail,
  formatToolCallHeadline,
  formatToolCallOutput,
  formatWorkingDuration,
  isProvisionalPreamble,
  partitionAssistantSegments,
  summarizeWorkingSegments,
} from '../utils/working-segments'

function toolSeg(id: string, overrides: Partial<AiToolCallPart> = {}): TxAiSegment {
  return {
    kind: 'tool',
    id,
    part: {
      type: 'tool-call',
      id,
      name: 'bash',
      status: 'done',
      ...overrides,
    },
  }
}

function textSeg(id: string, text: string, streaming = false): TxAiSegment {
  return { kind: 'text', id, text, streaming }
}

function reasoningSeg(id: string, status: 'active' | 'done' = 'done'): TxAiSegment {
  return {
    kind: 'reasoning',
    id,
    step: { id, kind: 'thinking', title: 'Thought for 4s', body: 'Inspecting files', status },
  }
}

describe('working-segments utilities', () => {
  it('classifies short single-paragraph streaming preambles vs structured or long final answers', () => {
    expect(isProvisionalPreamble('我会先确认项目目录和运行入口，再沿调用链检查。')).toBe(true)
    expect(isProvisionalPreamble('a'.repeat(119))).toBe(true)
    expect(isProvisionalPreamble('a'.repeat(120))).toBe(false)
    expect(isProvisionalPreamble('第一段\n\n第二段')).toBe(false)
    expect(isProvisionalPreamble('# 架构总结')).toBe(false)
    expect(isProvisionalPreamble('- 第一条结论')).toBe(false)
    expect(isProvisionalPreamble('1. 先看入口')).toBe(false)
    expect(isProvisionalPreamble('```ts\nconst x = 1\n```')).toBe(false)
    expect(isProvisionalPreamble('| col |\n| --- |')).toBe(false)
  })

  it('leaves pure-text turns ungrouped when no work segments exist', () => {
    const segments: TxAiSegment[] = [textSeg('t1', 'Direct answer')]
    const result = partitionAssistantSegments({ segments, streaming: false })
    expect(result.workSegments).toEqual([])
    expect(result.externalSegments).toEqual(segments)
    expect(result.hasActiveWork).toBe(false)
  })

  it('buffers short trailing preamble inside Working while streaming, then releases it when settled or long', () => {
    const t1 = toolSeg('c1', { status: 'done' })
    const shortPreamble = textSeg('p1', '接下来我检查一下插件入口。', true)
    const streamingShort = partitionAssistantSegments({
      segments: [t1, shortPreamble],
      streaming: true,
    })
    expect(streamingShort.workSegments.map(s => s.id)).toEqual(['c1', 'p1'])
    expect(streamingShort.externalSegments).toEqual([])

    // Once streaming settles, even a short final reply moves outside Working.
    const settledShort = partitionAssistantSegments({
      segments: [t1, textSeg('p1', '已完成。', false)],
      streaming: false,
    })
    expect(settledShort.workSegments.map(s => s.id)).toEqual(['c1'])
    expect(settledShort.externalSegments.map(s => s.id)).toEqual(['p1'])

    // While streaming, structured or long output streams immediately outside Working.
    const longFinal = textSeg('p2', '## 项目架构概览\n\n核心模块分为三层。', true)
    const streamingFinal = partitionAssistantSegments({
      segments: [t1, longFinal],
      streaming: true,
    })
    expect(streamingFinal.workSegments.map(s => s.id)).toEqual(['c1'])
    expect(streamingFinal.externalSegments.map(s => s.id)).toEqual(['p2'])
  })

  it('lets interactive tool faces penetrate outside Working', () => {
    const formSeg = toolSeg('form-1', {
      name: 'tuff_render_form',
      status: 'done',
      output: `${FORM_RESULT_PREFIX}{"title":"Pick","fields":[{"key":"a","label":"A","type":"text"}]}`,
    })
    const chartSeg = toolSeg('chart-1', {
      name: 'tuff_render_chart',
      status: 'done',
      output: `${CHART_RESULT_PREFIX}{"type":"bar","labels":["Q1"],"series":[{"values":[1]}]}`,
    })
    const bashSeg = toolSeg('bash-1', { name: 'bash', status: 'done' })
    const isExternalTool = (part: AiToolCallPart) => part.name === 'tuff_render_form' || part.name === 'tuff_render_chart'

    const result = partitionAssistantSegments({
      segments: [bashSeg, formSeg, chartSeg, textSeg('t1', 'Summary')],
      streaming: false,
      isExternalTool,
    })
    expect(result.workSegments.map(s => s.id)).toEqual(['bash-1'])
    expect(result.externalSegments.map(s => s.id)).toEqual(['form-1', 'chart-1', 't1'])
  })

  it('extracts concise tool headlines and unwraps JSON shell stdout/stderr/exitCode outputs cleanly', () => {
    expect(formatToolCallHeadline({
      type: 'tool-call',
      id: '1',
      name: 'bash',
      status: 'done',
      input: JSON.stringify({ command: 'pwd; ls -la\necho hi' }),
    })).toBe('pwd; ls -la')

    expect(formatToolCallOutput('bash', JSON.stringify({
      stdout: 'README.md\npackage.json\n',
      stderr: '',
      exitCode: 0,
    }))).toBe('README.md\npackage.json')

    expect(formatToolCallOutput('bash', JSON.stringify({
      stdout: 'out',
      stderr: 'warn: check',
      exitCode: 2,
    }))).toContain('[stderr]\nwarn: check')
    expect(formatToolCallOutput('bash', JSON.stringify({
      stdout: '',
      stderr: '',
      exitCode: 0,
    }))).toBe('')

    expect(formatLiveLogTail('line 1\nline 2\nline 3\nline 4')).toBe('line 3\nline 4')
  })

  it('formats durations and summarizes working steps by category', () => {
    expect(formatWorkingDuration(450)).toBe('0.5s')
    expect(formatWorkingDuration(36_000)).toBe('36s')
    expect(formatWorkingDuration(85_000)).toBe('1m 25s')

    const segments: TxAiSegment[] = [
      reasoningSeg('r1'),
      toolSeg('t1', { name: 'bash' }),
      toolSeg('t2', { name: 'read_file' }),
      toolSeg('t3', { name: 'custom_lookup' }),
    ]
    expect(summarizeWorkingSegments(segments, {
      summaryCommands: n => `执行了 ${n} 次命令`,
      summaryFiles: n => `检查了 ${n} 项文件`,
      summaryTools: n => `调用了 ${n} 个工具`,
    })).toBe('执行了 1 次命令 · 检查了 1 项文件 · 调用了 1 个工具')

    expect(summarizeWorkingSegments([reasoningSeg('r1')], {
      summaryThoughts: n => `思考了 ${n} 步`,
    })).toBe('思考了 1 步')
  })
})
