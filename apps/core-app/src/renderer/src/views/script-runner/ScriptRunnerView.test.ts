import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { escapeHtml, formatElapsedDuration, parseAnsiSegments, stripAnsi } from './ansi-parser'

describe('ANSI parser and ScriptRunnerView XSS safety', () => {
  it('parses standard, bright, 256-color, RGB truecolor, and SGR attributes accurately', () => {
    const input =
      '\x1b[1;32mPASS\x1b[0m \x1b[38;5;208morange\x1b[0m \x1b[38;2;12;34;56;4mrgb\x1b[0m plain'
    const { segments } = parseAnsiSegments(input)

    expect(segments).toEqual([
      { text: 'PASS', bold: true, fg: '#4ade80' },
      { text: ' ' },
      { text: 'orange', fg: 'rgb(255, 135, 0)' },
      { text: ' ' },
      { text: 'rgb', fg: 'rgb(12, 34, 56)', underline: true },
      { text: ' plain' }
    ])
    expect(stripAnsi(input)).toBe('PASS orange rgb plain')
  })

  it('preserves state across chunks, strips OSC/non-SGR sequences, and safely escapes HTML', () => {
    const first = parseAnsiSegments('\x1b]0;Window Title\x07\x1b[31m<script>alert(1)</script>')
    const second = parseAnsiSegments(' still-red\x1b[0m normal', first.endState)

    expect(first.segments).toEqual([{ text: '<script>alert(1)</script>', fg: '#f87171' }])
    expect(second.segments).toEqual([{ text: ' still-red', fg: '#f87171' }, { text: ' normal' }])
    expect(escapeHtml('<img src=x onerror="alert(\'xss\')">&')).toBe(
      '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;'
    )
    expect(formatElapsedDuration(450)).toBe('450ms')
    expect(formatElapsedDuration(2350)).toBe('2.4s')
    expect(formatElapsedDuration(125_000)).toBe('2m 05s')
  })

  it('uses zero v-html or innerHTML in ScriptRunnerView.vue and FloatingNotesView.vue', () => {
    const scriptRunnerSfc = readFileSync(path.join(__dirname, 'ScriptRunnerView.vue'), 'utf8')
    const floatingNotesSfc = readFileSync(
      path.join(__dirname, '../floating-notes/FloatingNotesView.vue'),
      'utf8'
    )
    expect(scriptRunnerSfc).not.toMatch(/v-html|innerHTML/i)
    expect(floatingNotesSfc).not.toMatch(/v-html|innerHTML/i)
  })
})
