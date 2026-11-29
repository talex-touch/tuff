// @vitest-environment jsdom

import type { ConversationMessage } from '~/modules/conversation/useHomeConversation'
import { describe, expect, it } from 'vitest'
import { collectMentionedAbsolutePaths } from './useHomePreviewPanels'

function makeMessage(content: string): ConversationMessage {
  return {
    id: 'm-1',
    role: 'assistant',
    content,
    parts: [{ type: 'text', text: content }],
    createdAt: 1
  } as ConversationMessage
}

describe('collectMentionedAbsolutePaths', () => {
  it('strips trailing Markdown asterisks and punctuation while ignoring URLs', () => {
    const msg = makeMessage(
      '已更新 **/tmp/tuff-spaces/conv-1/无名.md** 与 */Users/demo/notes.txt*，详见 https://example.com/login.html。'
    )

    expect(collectMentionedAbsolutePaths([msg])).toEqual([
      '/tmp/tuff-spaces/conv-1/无名.md',
      '/Users/demo/notes.txt'
    ])
  })
})
