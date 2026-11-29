import { Marked } from 'marked'
import { describe, expect, it } from 'vitest'
import { parseStreamMarkdown } from '../../stream-element/src/parse'
import { cjkEmphasisExtension } from '../src/cjk-emphasis-extension'

function render(md: string): string {
  return (new Marked({ gfm: true, breaks: true }).use(cjkEmphasisExtension()).parse(md) as string).trim()
}

describe('cjkEmphasisExtension', () => {
  it('renders triple-asterisk emphasis wrapped around Chinese smart quotes adjacent to CJK text', () => {
    const sample =
      '如果下一版只能投入一轮集中验证，我会选***“已有用户升级后，搜索仍能找到原文件，原插件能继续使用或清楚地完成重新授权，新插件能从商店安装并执行”***。它贯穿了这个项目最重要的产品价值。'
    const html = render(sample)
    expect(html).toContain('<em><strong>“已有用户升级后')
    expect(html).toContain('新插件能从商店安装并执行”</strong></em>。')
    expect(html).not.toContain('***')

    const parts = parseStreamMarkdown(sample)
    expect(parts).toHaveLength(1)
    expect(parts[0]?.type).toBe('paragraph')
    if (parts[0]?.type === 'paragraph') {
      const emphasized = parts[0].inlines.find(
        (item) => item.type === 'text' && item.text.includes('已有用户升级后'),
      )
      expect(emphasized).toMatchObject({
        type: 'text',
        marks: ['em', 'strong'],
      })
    }
  })

  it('renders bold/italic wrapped around CJK brackets, quotes, and ASCII punctuation next to CJK', () => {
    expect(render('我会选**“核心路径”**作为起点')).toBe('<p>我会选<strong>“核心路径”</strong>作为起点</p>')
    expect(render('请检查**（重要）**设置')).toBe('<p>请检查<strong>（重要）</strong>设置</p>')
    expect(render('阅读*《工程规范》*后再改')).toBe('<p>阅读<em>《工程规范》</em>后再改</p>')
    expect(render('**foo()**中文说明')).toBe('<p><strong>foo()</strong>中文说明</p>')
  })

  it('leaves inline code, escaped asterisks, arithmetic, and standard ASCII CommonMark untouched', () => {
    expect(render('`***“原样保留”***`')).toBe('<p><code>***“原样保留”***</code></p>')
    expect(render('2 * 3 * 4')).toBe('<p>2 * 3 * 4</p>')
    expect(render('foo_bar_baz')).toBe('<p>foo_bar_baz</p>')
    expect(render('选\\*“转义”\\*')).toBe('<p>选*“转义”*</p>')
    expect(render('选\\*\\*“转义”\\*\\*')).toBe('<p>选**“转义”**</p>')
    expect(render('选***“未闭合的流式文本')).toBe('<p>选***“未闭合的流式文本</p>')
  })
})
