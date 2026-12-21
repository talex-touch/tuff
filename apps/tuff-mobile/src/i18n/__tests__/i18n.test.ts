import { describe, expect, it } from 'vitest'
import { translate } from '../index'

describe('tuff-mobile i18n', () => {
  it('resolves zh-CN and en-US keys with interpolation', () => {
    expect(translate('zh-CN', 'nav.stream')).toBe('对话流')
    expect(translate('en-US', 'nav.stream')).toBe('Stream')
    expect(translate('zh-CN', 'inbox.subtitlePending', { count: 3 })).toBe('3 项待处理')
    expect(translate('en-US', 'inbox.subtitlePending', { count: 3 })).toBe('3 pending')
  })
})
