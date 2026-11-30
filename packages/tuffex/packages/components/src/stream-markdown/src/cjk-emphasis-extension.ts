import type { MarkedExtension, Tokens } from 'marked'

/**
 * CJK ideographs, Kana, Hangul and fullwidth forms.
 *
 * CommonMark §6.2 forbids an opening `*` run followed by punctuation when the
 * preceding character is neither whitespace nor punctuation (`选***“...”***`),
 * and forbids a closing `*` run preceded by punctuation when the following
 * character is neither whitespace nor punctuation (`**“...”**后`). In Chinese,
 * Japanese and Korean prose, words are not space-separated, so quoted or
 * parenthesised bold/italic spans next to CJK text fail to render as emphasis.
 *
 * This extension mirrors marked's `emStrong` rule for `*` delimiters only when
 * a CJK boundary is actually involved, leaving ASCII CommonMark, `_` emphasis,
 * code spans, links and math untouched.
 */
const CJK_CHAR_RE = /[\u2E80-\u2EFF\u2F00-\u2FDF\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F]/
const PUNCT_RE = /[\p{P}\p{S}]/u
const WHITESPACE_RE = /\s/
const OPEN_ASTERISKS_RE = /^(\*+)(?=[^\s*])/

function isWhitespaceOrEmpty(char: string): boolean {
  return !char || WHITESPACE_RE.test(char)
}

function isPunct(char: string): boolean {
  return Boolean(char) && PUNCT_RE.test(char)
}

function isCjk(char: string): boolean {
  return Boolean(char) && CJK_CHAR_RE.test(char)
}

function canOpenCjkAsterisk(prevChar: string, nextChar: string): { valid: boolean; cjkRelaxed: boolean } {
  if (!nextChar || WHITESPACE_RE.test(nextChar)) {
    return { valid: false, cjkRelaxed: false }
  }
  if (!isPunct(nextChar)) {
    return { valid: true, cjkRelaxed: false }
  }
  if (isWhitespaceOrEmpty(prevChar) || isPunct(prevChar)) {
    return { valid: true, cjkRelaxed: false }
  }
  if (isCjk(prevChar)) {
    return { valid: true, cjkRelaxed: true }
  }
  return { valid: false, cjkRelaxed: false }
}

function canCloseCjkAsterisk(prevChar: string, nextChar: string): { valid: boolean; cjkRelaxed: boolean } {
  if (!prevChar || WHITESPACE_RE.test(prevChar)) {
    return { valid: false, cjkRelaxed: false }
  }
  if (!isPunct(prevChar)) {
    return { valid: true, cjkRelaxed: false }
  }
  if (isWhitespaceOrEmpty(nextChar) || isPunct(nextChar)) {
    return { valid: true, cjkRelaxed: false }
  }
  if (isCjk(nextChar)) {
    return { valid: true, cjkRelaxed: true }
  }
  return { valid: false, cjkRelaxed: false }
}

export function cjkEmphasisExtension(): MarkedExtension {
  return {
    tokenizer: {
      emStrong(src: string, maskedSrc: string, prevChar = ''): Tokens.Em | Tokens.Strong | false | undefined {
        const openMatch = OPEN_ASTERISKS_RE.exec(src)
        const openRun = openMatch?.[1]
        if (!openRun) {
          return false
        }
        const openLen = openRun.length
        const afterOpen = src[openLen] ?? ''
        const openCheck = canOpenCjkAsterisk(prevChar, afterOpen)
        if (!openCheck.valid) {
          return false
        }

        // Align maskedSrc with src just like marked's built-in emStrong:
        // maskedSrc has code spans, links, tags and escapes masked out so we
        // never close an emphasis span against a `*` inside code or `\*`.
        const maskedTail = maskedSrc.slice(maskedSrc.length - src.length)
        let needed = openLen
        let index = openLen

        while (index < maskedTail.length) {
          if (maskedTail[index] !== '*') {
            index += 1
            continue
          }
          let runEnd = index
          while (runEnd < maskedTail.length && maskedTail[runEnd] === '*') {
            runEnd += 1
          }
          const runLen = runEnd - index
          const beforeClose = src[index - 1] ?? ''
          const afterClose = src[runEnd] ?? ''

          const closeCheck = canCloseCjkAsterisk(beforeClose, afterClose)
          const innerOpenCheck = canOpenCjkAsterisk(beforeClose, afterClose)

          if (closeCheck.valid) {
            // CommonMark rule 9/10: when a delimiter can both open and close,
            // sums that are multiples of 3 skip unless both lengths are multiples of 3.
            if (
              innerOpenCheck.valid &&
              (openLen + runLen) % 3 === 0 &&
              (openLen % 3 !== 0 || runLen % 3 !== 0)
            ) {
              index = runEnd
              continue
            }

            if (runLen >= needed) {
              // Only handle here if CJK relaxation was actually required on
              // either side; otherwise delegate to marked's built-in tokenizer.
              if (!openCheck.cjkRelaxed && !closeCheck.cjkRelaxed) {
                return false
              }
              const matchedLen = Math.min(openLen, runLen)
              const take = matchedLen % 2 === 1 ? 1 : 2
              // Consume exact `openLen` opening chars paired with the matching
              // closing slice at `index + needed` so nested `***` resolves as
              // em(strong(...)) matching marked's native tree shape.
              const rawEnd = index + needed
              const raw = src.slice(0, rawEnd)
              const inner = raw.slice(take, raw.length - take)
              if (!inner) {
                return false
              }
              if (take === 1) {
                return {
                  type: 'em',
                  raw,
                  text: inner,
                  tokens: this.lexer.inlineTokens(inner),
                }
              }
              return {
                type: 'strong',
                raw,
                text: inner,
                tokens: this.lexer.inlineTokens(inner),
              }
            }
            needed -= runLen
          } else if (innerOpenCheck.valid) {
            needed += runLen
          }

          index = runEnd
        }

        return false
      },
    },
  }
}
