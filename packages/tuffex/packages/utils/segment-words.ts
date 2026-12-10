export interface WordUnit {
  /** The visible word, with the punctuation that clings to it. */
  text: string
  /** Whitespace after it, rendered outside the animated element. */
  ws: string
}

const SPACE = /^\s+$/u
/** Opening brackets and quotes lead the word after them. */
const OPENING = /^[\p{Ps}\p{Pi}]+$/u
/** Everything else punctuation-like trails the word before it. */
const PUNCTUATION = /^\p{P}+$/u
const FALLBACK = /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu

let cached: { locale: string, segmenter: Intl.Segmenter } | null = null

function segmenterFor(locale: string): Intl.Segmenter | null {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function')
    return null
  if (cached?.locale !== locale)
    cached = { locale, segmenter: new Intl.Segmenter(locale, { granularity: 'word' }) }
  return cached.segmenter
}

function rawSegments(text: string, locale: string): string[] {
  const segmenter = segmenterFor(locale)
  if (segmenter)
    return Array.from(segmenter.segment(text), part => part.segment)
  return text.match(FALLBACK) ?? []
}

/**
 * Splits text into word/grapheme reveal units using `Intl.Segmenter` with a
 * CJK-aware fallback, keeping punctuation and trailing whitespace bound cleanly.
 */
export function segmentWords(text: string, locale = 'zh'): WordUnit[] {
  const units: WordUnit[] = []
  let prefix = ''

  for (const part of rawSegments(text, locale)) {
    const last = units[units.length - 1]
    if (SPACE.test(part)) {
      if (last && !prefix)
        last.ws += part
      else
        prefix += part
      continue
    }
    if (OPENING.test(part)) {
      prefix += part
      continue
    }
    if (PUNCTUATION.test(part) && last && !last.ws && !prefix) {
      last.text += part
      continue
    }
    units.push({ text: prefix + part, ws: '' })
    prefix = ''
  }

  if (prefix)
    units.push({ text: prefix, ws: '' })
  return units
}
