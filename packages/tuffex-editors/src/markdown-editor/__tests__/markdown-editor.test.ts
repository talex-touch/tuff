import { EditorView } from '@codemirror/view'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import * as components from '../../index'
import { MarkdownRenderer, hasKatexStylesheet } from '../src/markdown-render'
import TxMarkdownEditor from '../src/TxMarkdownEditor.vue'

vi.mock('dompurify', () => ({
  default: {
    sanitize: (html: string) => html.replace(/<script[\s\S]*?<\/script>/gi, ''),
  },
}))

async function flushMarkdown() {
  await flushPromises()
  await nextTick()
}

/** The source mode loads its editor on first use. */
async function flushSource() {
  await vi.dynamicImportSettled()
  await flushMarkdown()
}

describe('txMarkdownEditor', () => {
  it('exports component for full and on-demand imports', () => {
    expect(components.TxMarkdownEditor).toBeTruthy()
    expect(components.MarkdownEditor).toBeTruthy()
  })

  it('renders markdown in wysiwyg mode and sanitizes html', async () => {
    const wrapper = mount(TxMarkdownEditor, {
      props: {
        modelValue: '# Title\n\n<script>alert(1)</script>',
      },
    })

    await flushMarkdown()

    expect(wrapper.find('.tx-markdown-editor__surface h1').text()).toBe('Title')
    expect(wrapper.html()).not.toContain('<script>')
  })

  it('updates model value from source mode input', async () => {
    const wrapper = mount(TxMarkdownEditor, {
      props: {
        modelValue: 'Initial',
        defaultMode: 'source',
      },
      attachTo: document.body,
    })
    await flushSource()

    const view = EditorView.findFromDOM(wrapper.find('.cm-editor').element as HTMLElement)!
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: '**Changed**' },
      userEvent: 'input.type',
    })

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['**Changed**'])
    expect(wrapper.emitted('change')?.at(-1)).toEqual(['**Changed**'])

    wrapper.unmount()
  })

  it('emits mode changes for uncontrolled mode', async () => {
    const wrapper = mount(TxMarkdownEditor, {
      props: {
        modelValue: 'Content',
      },
    })

    const modeButtons = wrapper.findAll('.tx-markdown-editor__modes button')
    const previewButton = modeButtons[2]
    await previewButton.trigger('click')
    await flushMarkdown()

    expect(wrapper.emitted('update:mode')?.at(-1)).toEqual(['preview'])
    expect(wrapper.emitted('mode-change')?.at(-1)).toEqual(['preview'])
    expect(wrapper.find('.tx-markdown-editor__preview').isVisible()).toBe(true)
    // The mode switcher is a toggle group: the active mode is aria-pressed, not a
    // role="tab" (there are no associated tabpanels to complete a tablist).
    expect(wrapper.find('.tx-markdown-editor__modes').attributes('role')).toBe('group')
    expect(previewButton.attributes('aria-pressed')).toBe('true')
    expect(modeButtons[0].attributes('aria-pressed')).toBe('false')
    expect(previewButton.attributes('role')).toBeUndefined()
  })

  it('reacts to a dark-mode toggle on document.body, not just documentElement', async () => {
    document.documentElement.classList.remove('dark')
    document.body.classList.remove('dark')

    const wrapper = mount(TxMarkdownEditor, {
      props: {
        modelValue: '',
        theme: 'auto',
      },
    })
    await flushMarkdown()
    expect(wrapper.attributes('data-theme')).toBe('light')

    // resolveAutoTheme reads <body> too; the observer must watch it or this is ignored.
    document.body.classList.add('dark')
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
    expect(wrapper.attributes('data-theme')).toBe('dark')

    document.body.classList.remove('dark')
    wrapper.unmount()
  })

  it('serializes rich editing content back to markdown', async () => {
    const wrapper = mount(TxMarkdownEditor, {
      props: {
        modelValue: '',
        sanitize: false,
      },
      attachTo: document.body,
    })

    await flushMarkdown()

    const surface = wrapper.find('.tx-markdown-editor__surface')
    surface.element.innerHTML = '<h2>Heading</h2><p><strong>Bold</strong> text</p><ul><li>Item</li></ul>'
    await surface.trigger('input')

    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toContain('## Heading')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toContain('**Bold** text')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toContain('- Item')

    wrapper.unmount()
  })

  it('names both editing surfaces so neither announces as an unnamed textbox', async () => {
    const wrapper = mount(TxMarkdownEditor, {
      props: { modelValue: 'x', ariaLabel: 'Notes editor' },
      attachTo: document.body,
    })
    await flushMarkdown()

    // Pre-fix the role="textbox" WYSIWYG surface and the source editor were
    // both unnamed; they now share the localizable ariaLabel.
    expect(wrapper.find('.tx-markdown-editor__surface').attributes('aria-label')).toBe('Notes editor')

    await wrapper.findAll('.tx-markdown-editor__modes button')[1].trigger('click')
    await flushSource()
    expect(wrapper.find('.cm-content').attributes('aria-label')).toBe('Notes editor')

    wrapper.unmount()
  })

  it('escapes markdown punctuation typed as literal text', async () => {
    const wrapper = mount(TxMarkdownEditor, {
      props: { modelValue: '', sanitize: false },
      attachTo: document.body,
    })
    await flushMarkdown()

    const surface = wrapper.find('.tx-markdown-editor__surface')
    surface.element.innerHTML = '<table><tr><td>a | b</td><td>other</td></tr></table>'
    await surface.trigger('input')

    const table = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as string
    // A literal pipe used to re-emit as a column break, so the row no longer
    // matched its own separator and the table stopped rendering as a table.
    expect(table).toContain('a \\| b')

    surface.element.innerHTML = '<p>use *stars* and _underscores_ and `ticks`</p>'
    await surface.trigger('input')

    const inline = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as string
    expect(inline).toContain('\\*stars\\*')
    expect(inline).toContain('\\_underscores\\_')
    expect(inline).toContain('\\`ticks\\`')

    wrapper.unmount()
  })

  it('leaves code and pre content verbatim', async () => {
    const wrapper = mount(TxMarkdownEditor, {
      props: { modelValue: '', sanitize: false },
      attachTo: document.body,
    })
    await flushMarkdown()

    const surface = wrapper.find('.tx-markdown-editor__surface')
    surface.element.innerHTML = '<pre><code>a | b *not emphasis*</code></pre>'
    await surface.trigger('input')

    const emitted = wrapper.emitted('update:modelValue')?.at(-1)?.[0] as string
    // Escaping must not leak into verbatim spans.
    expect(emitted).toContain('a | b *not emphasis*')
    expect(emitted).not.toContain('\\|')

    wrapper.unmount()
  })

  it('requires KaTeX 0.18 .katex-base styling before emitting KaTeX HTML output', async () => {
    let baseDisplay = 'inline'
    const originalGetComputedStyle = window.getComputedStyle
    const computedSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudoElt) => {
      if (element.classList.contains('katex')) {
        return { fontFamily: 'KaTeX_Main' } as CSSStyleDeclaration
      }
      if (element.classList.contains('katex-base') && element.parentElement?.classList.contains('katex')) {
        return { display: baseDisplay } as CSSStyleDeclaration
      }
      return originalGetComputedStyle.call(window, element, pseudoElt)
    })

    try {
      const renderOptions = {
        math: true,
        emoji: false,
        highlight: false,
        callouts: false,
        sanitize: false,
      }

      // KaTeX 0.16 stylesheet lacks `.katex .katex-base { display: inline-block }`, so 0.18 DOM falls back to MathML.
      expect(hasKatexStylesheet()).toBe(false)
      expect(document.body.querySelector('.katex')).toBeNull()

      const fallbackRenderer = new MarkdownRenderer(renderOptions)
      expect(fallbackRenderer.typesetTex('x^2', false)).toBeNull()
      await vi.dynamicImportSettled()
      const mathml = fallbackRenderer.typesetTex('x^2', false)
      expect(mathml).toContain('<math')
      expect(mathml).not.toContain('katex-html')

      // KaTeX 0.18 stylesheet adds `.katex .katex-base { display: inline-block }`.
      baseDisplay = 'inline-block'
      expect(hasKatexStylesheet()).toBe(true)
      expect(document.body.querySelector('.katex')).toBeNull()

      const htmlRenderer = new MarkdownRenderer(renderOptions)
      expect(htmlRenderer.typesetTex('x^2', false)).toBeNull()
      await vi.dynamicImportSettled()
      const html = htmlRenderer.typesetTex('x^2', false)
      expect(html).toContain('katex-html')
      expect(html).toContain('katex-base')
    }
    finally {
      computedSpy.mockRestore()
    }
  })
})
