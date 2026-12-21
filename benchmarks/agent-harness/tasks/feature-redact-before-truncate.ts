import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const BUGGY_LOG_LINE = code`
  import { truncate } from './truncate.ts'

  export interface FormatOptions {
    /** Maximum length of the formatted line in UTF-16 code units, ellipsis included. */
    maxLength: number
  }

  /** Masks credentials before a line is written to the shared log. */
  export function redactSecrets(text: string): string {
    // TODO: actually redact secrets.
    return text
  }

  export function formatLogLine(message: string, options: FormatOptions): string {
    const line = truncate(message, options.maxLength)
    return redactSecrets(line)
  }
`

const FIXED_LOG_LINE = code`
  import { ELLIPSIS } from './truncate.ts'

  export interface FormatOptions {
    /** Maximum length of the formatted line in UTF-16 code units, ellipsis included. */
    maxLength: number
  }

  const MARKER = '[REDACTED]'

  const RULES: Array<[RegExp, string]> = [
    [/sk-[A-Za-z0-9_-]{20,}/g, MARKER],
    [/ghp_[A-Za-z0-9]{36}/g, MARKER],
    [/(Bearer\s+)\S+/gi, '$1' + MARKER],
    [/(password=)[^\s&,]+/gi, '$1' + MARKER]
  ]

  /** Masks credentials before a line is written to the shared log. */
  export function redactSecrets(text: string): string {
    let out = text
    for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement)
    return out
  }

  export function formatLogLine(message: string, options: FormatOptions): string {
    const redacted = redactSecrets(message)
    const max = options.maxLength
    if (redacted.length <= max) return redacted
    if (max <= 0) return ''
    let cut = max - ELLIPSIS.length
    for (let at = redacted.indexOf(MARKER); at !== -1 && at < cut; at = redacted.indexOf(MARKER, at + 1)) {
      if (cut < at + MARKER.length) {
        cut = at
        break
      }
    }
    return redacted.slice(0, cut) + ELLIPSIS
  }
`

export const featureRedactBeforeTruncate: BenchmarkTask = {
  id: 'feature-redact-before-truncate',
  title: 'Redact secrets before truncating log lines',
  category: 'feature',
  difficulty: 'medium',
  tags: ['security', 'logging', 'regex', 'strings'],
  prompt: [
    'Our log formatter leaks credentials. `formatLogLine(message, { maxLength })` in `src/log-line.ts`',
    'truncates first and then calls `redactSecrets()`, which is still a no-op. Even once redaction',
    'works, truncating first means a secret cut at the boundary no longer matches its pattern and a',
    'prefix of it ends up in the log.',
    '',
    'Implement `redactSecrets(text)` so that it replaces, anywhere in the text:',
    '- API keys: `sk-` followed by 20 or more characters from `A-Z a-z 0-9 _ -` → the whole match',
    '  becomes `[REDACTED]`;',
    '- GitHub tokens: `ghp_` followed by exactly 36 letters/digits → `[REDACTED]`;',
    '- bearer tokens: the word `Bearer` (any letter case) followed by whitespace and a token (a run of',
    '  non-whitespace characters) → the token becomes `[REDACTED]`, keeping `Bearer ` as written;',
    '- passwords: `password=` (any letter case for the key) followed by a value running up to the next',
    '  whitespace, `&` or `,` → the value becomes `[REDACTED]`, keeping the key as written.',
    'Everything else is left untouched.',
    '',
    'Then fix `formatLogLine` so it redacts BEFORE truncating:',
    '- if the redacted line fits in `maxLength` (UTF-16 code units) return it unchanged;',
    '- otherwise return a prefix of the redacted line followed by `…`, at most `maxLength` long in total',
    '  (the existing `truncate()` in `src/truncate.ts` already does this for plain text);',
    '- never emit part of a `[REDACTED]` marker: if the cut would fall inside a marker, cut just before',
    '  the marker instead (dropping the whole marker) and append `…`.',
    '',
    'Keep the existing function signatures; `src/logger.ts` must keep working.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('log-formatter'),
    'src/truncate.ts': code`
      export const ELLIPSIS = '…'

      /** Cuts text to at most maxLength UTF-16 code units, ellipsis included. */
      export function truncate(text: string, maxLength: number): string {
        if (text.length <= maxLength) return text
        if (maxLength <= 0) return ''
        return text.slice(0, maxLength - ELLIPSIS.length) + ELLIPSIS
      }
    `,
    'src/log-line.ts': BUGGY_LOG_LINE,
    'src/logger.ts': code`
      import { formatLogLine } from './log-line.ts'

      export interface Logger {
        info(message: string): void
        error(message: string): void
      }

      export function createLogger(write: (line: string) => void, maxLength = 120): Logger {
        return {
          info(message: string): void {
            write('[info] ' + formatLogLine(message, { maxLength }))
          },
          error(message: string): void {
            write('[error] ' + formatLogLine(message, { maxLength }))
          }
        }
      }
    `,
  },
  verifier: nodeVerifier(code`
    const MARKER = '[REDACTED]'
    const SK = 'sk-' + 'Zx9Qw8'.repeat(4)
    const GH = 'ghp_' + 'Ab1'.repeat(12)
    const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.cGF5bG9hZA.c2lnbmF0dXJl'
    const PW = 'hunter2hunter2'

    // [message, expected redaction, secret text that must never leak a 6-char prefix]
    const CASES = [
      ['request failed for key ' + SK + ' after 3 retries', 'request failed for key ' + MARKER + ' after 3 retries', SK],
      ['cloning private repo with ' + GH + ' as credential', 'cloning private repo with ' + MARKER + ' as credential', GH],
      ['upstream said 401, Authorization: Bearer ' + TOKEN + ' (retry 2)', 'upstream said 401, Authorization: Bearer ' + MARKER + ' (retry 2)', TOKEN],
      ['login attempt user=bob password=' + PW + '&next=/home failed', 'login attempt user=bob password=' + MARKER + '&next=/home failed', PW]
    ]

    check('redactSecrets masks each secret kind exactly', async () => {
      const { redactSecrets } = await load('src/log-line.ts')
      for (const [message, expected] of CASES) assert.equal(redactSecrets(message), expected)
      assert.equal(redactSecrets('PASSWORD=' + PW + ' done'), 'PASSWORD=' + MARKER + ' done')
      assert.equal(redactSecrets('bearer ' + TOKEN), 'bearer ' + MARKER)
      assert.equal(redactSecrets('a=' + SK + ',b=' + GH), 'a=' + MARKER + ',b=' + MARKER)
      assert.equal(redactSecrets('password=' + PW + ',user=x'), 'password=' + MARKER + ',user=x')
    })
    check('non-secret text is left untouched', async () => {
      const { redactSecrets, formatLogLine } = await load('src/log-line.ts')
      for (const text of ['sk-short and ghp_tooShort stay', 'the password field is required', 'plain message 123 (ok)', '']) {
        assert.equal(redactSecrets(text), text)
      }
      assert.equal(formatLogLine('x'.repeat(50), { maxLength: 20 }), 'x'.repeat(19) + '…')
      assert.equal(formatLogLine('short line', { maxLength: 20 }), 'short line')
    })
    check('lines that fit after redaction are returned whole', async () => {
      const { formatLogLine } = await load('src/log-line.ts')
      for (const [message, expected] of CASES) assert.equal(formatLogLine(message, { maxLength: 200 }), expected)
      assert.equal(formatLogLine('key ' + SK, { maxLength: 14 }), 'key ' + MARKER)
    })
    check('secrets cut at the boundary never leak and markers stay whole', async () => {
      const { formatLogLine } = await load('src/log-line.ts')
      for (const [message, expected, secret] of CASES) {
        const leak = secret.slice(0, 6)
        for (let max = 8; max <= expected.length + 2; max++) {
          const where = JSON.stringify(message.slice(0, 14)) + ' max=' + max
          const out = formatLogLine(message, { maxLength: max })
          assert.equal(typeof out, 'string', where)
          assert.ok(out.length <= max, where + ' too long: ' + JSON.stringify(out))
          assert.ok(!out.includes(leak), where + ' leaks secret: ' + JSON.stringify(out))
          assert.ok(!out.split(MARKER).join('').includes('['), where + ' partial marker: ' + JSON.stringify(out))
          if (expected.length <= max) {
            assert.equal(out, expected, where)
          } else {
            assert.ok(out.endsWith('…'), where + ' missing ellipsis: ' + JSON.stringify(out))
            assert.ok(expected.startsWith(out.slice(0, -1)), where + ' not a prefix of the redacted line: ' + JSON.stringify(out))
            assert.ok(out.length >= max - MARKER.length - 2, where + ' cut too much: ' + JSON.stringify(out))
          }
        }
      }
    })
    check('a cut inside a marker drops the whole marker', async () => {
      const { formatLogLine } = await load('src/log-line.ts')
      const out = formatLogLine('key ' + SK, { maxLength: 13 })
      assert.ok(out === 'key …' || out === 'key…', JSON.stringify(out))
    })
    check('logger output is redacted', async () => {
      const { createLogger } = await load('src/logger.ts')
      const lines = []
      const logger = createLogger((line) => lines.push(line), 30)
      logger.info('using token ' + SK + ' for upload')
      logger.error('auth header Bearer ' + TOKEN)
      assert.equal(lines.length, 2)
      for (const line of lines) {
        assert.ok(line.length <= 38, JSON.stringify(line))
        assert.ok(!line.includes('Zx9Qw8') && !line.includes('eyJhbG'), 'leak: ' + JSON.stringify(line))
      }
      assert.ok(lines[0].startsWith('[info] using token '), JSON.stringify(lines[0]))
    })
  `),
  oracleSolution: {
    files: { 'src/log-line.ts': FIXED_LOG_LINE },
  },
}
