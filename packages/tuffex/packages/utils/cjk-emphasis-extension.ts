import type { MarkedExtension, Tokens } from 'marked'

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

function canOpenCjkAsterisk(prevChar: string, nextChar: string): { valid: boolean, cjkRelaxed: boolean } {
  if (!nextChar || WHITESPACE_RE.test(nextChar))
    return { valid: false, cjkRelaxed: false }
  if (!isPunct(nextChar))
    return { valid: true, cjkRelaxed: false }
  if (isWhitespaceOrEmpty(prevChar) || isPunct(prevChar))
    return { valid: true, cjkRelaxed: false }
  if (isCjk(prevChar))
    return { valid: true, cjkRelaxed: true }
  return { valid: false, cjkRelaxed: false }
}

function canCloseCjkAsterisk(prevChar: string, nextChar: string): { valid: boolean, cjkRelaxed: boolean } {
  if (!prevChar || WHITESPACE_RE.test(prevChar))
    return { valid: false, cjkRelaxed: false }
  if (!isPunct(prevChar))
    return { valid: true, cjkRelaxed: false }
  if (isWhitespaceOrEmpty(nextChar) || isPunct(nextChar))
    return { valid: true, cjkRelaxed: false }
  if (isCjk(nextChar))
    return { valid: true, cjkRelaxed: true }
  return { valid: false, cjkRelaxed: false }
}

export function cjkEmphasisExtension(): MarkedExtension {
  return {
    tokenizer: {
      emStrong(src: string, maskedSrc: string, prevChar = ''): Tokens.Em | Tokens.Strong | false | undefined {
        const openMatch = OPEN_ASTERISKS_RE.exec(src)
        const openRun = openMatch?.[1]
        if (!openRun)
          return false
        const openLen = openRun.length
        const afterOpen = src[openLen] ?? ''
        const openCheck = canOpenCjkAsterisk(prevChar, afterOpen)
        if (!openCheck.valid)
          return false

        const maskedTail = maskedSrc.slice(maskedSrc.length - src.length)
        let needed = openLen
        let index = openLen

        while (index < maskedTail.length) {
          if (maskedTail[index] !== '*') {
            index += 1
            continue
          }
          let runEnd = index
          while (runEnd < maskedTail.length && maskedTail[runEnd] === '*')
            runEnd += 1
          const runLen = runEnd - index
          const beforeClose = src[index - 1] ?? ''
          const afterClose = src[runEnd] ?? ''

          const closeCheck = canCloseCjkAsterisk(beforeClose, afterClose)
          const innerOpenCheck = canOpenCjkAsterisk(beforeClose, afterClose)

          if (closeCheck.valid) {
            if (
              innerOpenCheck.valid
              && (openLen + runLen) % 3 === 0
              && (openLen % 3 !== 0 || runLen % 3 !== 0)
            ) {
              index = runEnd
              continue
            }

            if (runLen >= needed) {
              if (!openCheck.cjkRelaxed && !closeCheck.cjkRelaxed)
                return false
              const matchedLen = Math.min(openLen, runLen)
              const take = matchedLen % 2 === 1 ? 1 : 2
              const rawEnd = index + needed
              const raw = src.slice(0, rawEnd)
              const inner = raw.slice(take, raw.length - take)
              if (!inner)
                return false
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
          }
          else if (innerOpenCheck.valid) {
            needed += runLen
          }

          index = runEnd
        }

        return false
      },
    },
  }
}
