import type { CSSProperties, HTMLAttributes, KeyboardEvent } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn, toCssUnit } from '../../utils/cn'
import { useAutoTheme } from './shared'

export type MarkdownEditorMode = 'wysiwyg' | 'source' | 'preview' | 'split'
export type MarkdownEditorTheme = 'auto' | 'light' | 'dark'

export type MarkdownEditorToolbarActionKey
  = | 'heading'
    | 'bold'
    | 'italic'
    | 'strike'
    | 'code'
    | 'highlight'
    | 'quote'
    | 'bulletList'
    | 'orderedList'
    | 'taskList'
    | 'link'
    | 'image'
    | 'table'
    | 'codeBlock'
    | 'divider'
    | 'undo'
    | 'redo'

export const MARKDOWN_EDITOR_HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const
export type MarkdownEditorHighlightColor = typeof MARKDOWN_EDITOR_HIGHLIGHT_COLORS[number]
export const MARKDOWN_EDITOR_CALLOUT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'] as const
export type MarkdownEditorCalloutType = typeof MARKDOWN_EDITOR_CALLOUT_TYPES[number]
export const MARKDOWN_EDITOR_CODE_THEMES = ['github', 'one', 'vitesse', 'catppuccin', 'solarized', 'none'] as const
export type MarkdownEditorCodeTheme = typeof MARKDOWN_EDITOR_CODE_THEMES[number]
export const MARKDOWN_EDITOR_AI_ACTIONS = ['improve', 'shorten', 'expand', 'fix', 'translate'] as const
export type MarkdownEditorAiAction = typeof MARKDOWN_EDITOR_AI_ACTIONS[number] | 'custom'

export interface MarkdownStats {
  words: number
  characters: number
  lines: number
}

export function markdownStats(text: string): MarkdownStats {
  const source = text ?? ''
  const trimmed = source.trim()
  const words = trimmed ? trimmed.split(/\s+/).length : 0
  return {
    words,
    characters: source.length,
    lines: source ? source.split('\n').length : 0,
  }
}

export interface MarkdownTextChange {
  from: number
  to: number
  insert: string
}

export function applyMarkdownChanges(doc: string, changes: readonly MarkdownTextChange[]): string {
  const sorted = [...changes].sort((a, b) => a.from - b.from)
  let out = ''
  let pos = 0
  for (const ch of sorted) {
    const from = Math.max(pos, Math.min(doc.length, ch.from))
    const to = Math.max(from, Math.min(doc.length, ch.to))
    out += doc.slice(pos, from) + ch.insert
    pos = to
  }
  return out + doc.slice(pos)
}

export function mapMarkdownPosition(pos: number, changes: readonly MarkdownTextChange[], assoc: -1 | 1 = 1): number {
  let offset = pos
  for (const ch of changes) {
    if (pos < ch.from || (pos === ch.from && assoc < 0))
      break
    if (pos >= ch.to)
      offset += ch.insert.length - (ch.to - ch.from)
    else
      return ch.from + (assoc > 0 ? ch.insert.length : 0)
  }
  return Math.max(0, offset)
}

export function composeMarkdownChanges(first: readonly MarkdownTextChange[], second: readonly MarkdownTextChange[]): MarkdownTextChange[] {
  return [...first, ...second]
}

export function transformMarkdownChanges(changes: readonly MarkdownTextChange[], against: readonly MarkdownTextChange[]): MarkdownTextChange[] {
  return changes.map(ch => ({
    from: mapMarkdownPosition(ch.from, against, 1),
    to: mapMarkdownPosition(ch.to, against, 1),
    insert: ch.insert,
  }))
}

export interface MarkdownEditorLabels {
  wysiwyg: string
  source: string
  split: string
  preview: string
  modeGroup: string
  toolbar: string
  heading: string
  bold: string
  italic: string
  strike: string
  code: string
  highlight: string
  quote: string
  bulletList: string
  orderedList: string
  taskList: string
  link: string
  image: string
  table: string
  codeBlock: string
  divider: string
  undo: string
  redo: string
  words: string
  characters: string
}

export const MARKDOWN_EDITOR_DEFAULT_LABELS: MarkdownEditorLabels = {
  wysiwyg: 'Rich text',
  source: 'Markdown',
  split: 'Split',
  preview: 'Preview',
  modeGroup: 'Editor mode',
  toolbar: 'Formatting',
  heading: 'Heading',
  bold: 'Bold',
  italic: 'Italic',
  strike: 'Strikethrough',
  code: 'Inline code',
  highlight: 'Highlight',
  quote: 'Quote',
  bulletList: 'Bulleted list',
  orderedList: 'Numbered list',
  taskList: 'Task list',
  link: 'Link',
  image: 'Image',
  table: 'Table',
  codeBlock: 'Code block',
  divider: 'Divider',
  undo: 'Undo',
  redo: 'Redo',
  words: '{count} words',
  characters: '{count} characters',
}

export interface TxMarkdownEditorHandle {
  focus: () => void
  applyAction: (action: MarkdownEditorToolbarActionKey) => void
  getStats: () => MarkdownStats
}

export interface TxMarkdownEditorProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'defaultValue' | 'onFocus' | 'onBlur'> {
  value?: string
  modelValue?: string
  defaultValue?: string
  placeholder?: string
  mode?: MarkdownEditorMode
  defaultMode?: MarkdownEditorMode
  disabled?: boolean
  readonly?: boolean
  readOnly?: boolean
  sanitize?: boolean
  theme?: MarkdownEditorTheme
  toolbar?: boolean
  toolbarActions?: MarkdownEditorToolbarActionKey[]
  minHeight?: string | number
  maxHeight?: string | number
  ariaLabel?: string
  statusBar?: boolean
  labels?: Partial<MarkdownEditorLabels>
  onValueChange?: (value: string) => void
  onChange?: (value: string) => void
  onModeChange?: (mode: MarkdownEditorMode) => void
  onFocus?: () => void
  onBlur?: () => void
}

const DEFAULT_ACTIONS: MarkdownEditorToolbarActionKey[] = [
  'heading',
  'bold',
  'italic',
  'strike',
  'code',
  'quote',
  'bulletList',
  'orderedList',
  'taskList',
  'link',
  'codeBlock',
  'table',
  'divider',
  'undo',
  'redo',
]

function ToolbarIcon({ action }: { action: MarkdownEditorToolbarActionKey }) {
  switch (action) {
    case 'heading':
      return <span className="tx-md-editor__glyph" aria-hidden="true">H</span>
    case 'bold':
      return <span className="tx-md-editor__glyph tx-md-editor__glyph--bold" aria-hidden="true">B</span>
    case 'italic':
      return <span className="tx-md-editor__glyph tx-md-editor__glyph--italic" aria-hidden="true">I</span>
    case 'strike':
      return <span className="tx-md-editor__glyph tx-md-editor__glyph--strike" aria-hidden="true">S</span>
    case 'code':
      return <span className="tx-md-editor__glyph" aria-hidden="true">&lt;/&gt;</span>
    case 'highlight':
      return <span className="tx-md-editor__glyph" aria-hidden="true">==</span>
    case 'quote':
      return <span className="tx-md-editor__glyph" aria-hidden="true">“</span>
    case 'bulletList':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <circle cx="3" cy="4" r="1" fill="currentColor" />
          <circle cx="3" cy="8" r="1" fill="currentColor" />
          <circle cx="3" cy="12" r="1" fill="currentColor" />
          <path d="M6 4h8M6 8h8M6 12h8" strokeLinecap="round" />
        </svg>
      )
    case 'orderedList':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M2.5 4h1.5v3M2.5 11.5h2M6 4h8M6 8h8M6 12h8" strokeLinecap="round" />
        </svg>
      )
    case 'taskList':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="2" y="3" width="4" height="4" rx="1" />
          <rect x="2" y="9" width="4" height="4" rx="1" />
          <path d="M8 5h6M8 11h6" strokeLinecap="round" />
        </svg>
      )
    case 'link':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M6.5 9.5 9.5 6.5M5 7 3.5 8.5a2.12 2.12 0 1 0 3 3L8 10M11 9l1.5-1.5a2.12 2.12 0 0 0-3-3L8 6" strokeLinecap="round" />
        </svg>
      )
    case 'image':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="2" y="3" width="12" height="10" rx="1.5" />
          <path d="m3 11 3-3 2.5 2.5L11 8l2 2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'table':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <rect x="2" y="3" width="12" height="10" rx="1.5" />
          <path d="M2 7h12M6 3v10M10 3v10" />
        </svg>
      )
    case 'codeBlock':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3M9 3.5 7 12.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'divider':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M2 8h12" strokeLinecap="round" />
        </svg>
      )
    case 'undo':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M5 6H2.5V3.5M3 6a5 5 0 1 1 1.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'redo':
      return (
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M11 6h2.5V3.5M13 6a5 5 0 1 0-1.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
  }
}

export const TxMarkdownEditor = forwardRef<TxMarkdownEditorHandle, TxMarkdownEditorProps>((
  {
    value,
    modelValue,
    defaultValue = '',
    placeholder = 'Write markdown...',
    mode: controlledMode,
    defaultMode = 'split',
    disabled = false,
    readonly = false,
    readOnly = false,
    sanitize = true,
    theme = 'auto',
    toolbar = true,
    toolbarActions,
    minHeight = 220,
    maxHeight,
    ariaLabel = 'Markdown editor',
    statusBar = true,
    labels,
    onValueChange,
    onChange,
    onModeChange,
    onFocus,
    onBlur,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const controlled = value ?? modelValue
  const isReadOnly = disabled || readonly || readOnly
  const [content, setContent] = useControllableState<string>({
    value: controlled,
    defaultValue,
    onChange: (next) => {
      onValueChange?.(next)
      onChange?.(next)
    },
  })

  const [mode, setMode] = useControllableState<MarkdownEditorMode>({
    value: controlledMode,
    defaultValue: defaultMode,
    onChange: onModeChange,
  })

  const resolvedTheme = useAutoTheme(theme)
  const mergedLabels = useMemo(() => ({ ...MARKDOWN_EDITOR_DEFAULT_LABELS, ...labels }), [labels])
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [undoStack, setUndoStack] = useState<string[]>([])
  const [redoStack, setRedoStack] = useState<string[]>([])

  const markedInstance = useMemo(() => new Marked({ gfm: true, breaks: true }), [])

  const previewHtml = useMemo(() => {
    const raw = markedInstance.parse(content ?? '') as string
    if (!sanitize)
      return raw
    if (hasWindow() && typeof DOMPurify?.sanitize === 'function')
      return DOMPurify.sanitize(raw)
    return ''
  }, [markedInstance, content, sanitize])

  const stats = useMemo(() => markdownStats(content), [content])

  const commitText = (next: string, pushHistory = true) => {
    if (isReadOnly || next === content)
      return
    if (pushHistory) {
      setUndoStack(prev => [...prev.slice(-49), content])
      setRedoStack([])
    }
    setContent(next)
  }

  const wrapSelection = (before: string, after: string, fallbackText: string) => {
    const el = textareaRef.current
    const start = el?.selectionStart ?? content.length
    const end = el?.selectionEnd ?? content.length
    const selected = content.slice(start, end) || fallbackText
    const next = `${content.slice(0, start)}${before}${selected}${after}${content.slice(end)}`
    commitText(next)
    if (el) {
      requestAnimationFrame(() => {
        el.focus()
        el.selectionStart = start + before.length
        el.selectionEnd = start + before.length + selected.length
      })
    }
  }

  const prefixLine = (prefix: string) => {
    const el = textareaRef.current
    const start = el?.selectionStart ?? content.length
    const lineStart = content.lastIndexOf('\n', Math.max(0, start - 1)) + 1
    const next = `${content.slice(0, lineStart)}${prefix}${content.slice(lineStart)}`
    commitText(next)
  }

  const applyAction = (action: MarkdownEditorToolbarActionKey) => {
    if (isReadOnly)
      return
    switch (action) {
      case 'heading':
        prefixLine('## ')
        break
      case 'bold':
        wrapSelection('**', '**', 'bold text')
        break
      case 'italic':
        wrapSelection('*', '*', 'italic text')
        break
      case 'strike':
        wrapSelection('~~', '~~', 'strikethrough')
        break
      case 'code':
        wrapSelection('`', '`', 'code')
        break
      case 'highlight':
        wrapSelection('==', '==', 'highlight')
        break
      case 'quote':
        prefixLine('> ')
        break
      case 'bulletList':
        prefixLine('- ')
        break
      case 'orderedList':
        prefixLine('1. ')
        break
      case 'taskList':
        prefixLine('- [ ] ')
        break
      case 'link':
        wrapSelection('[', '](https://example.com)', 'link text')
        break
      case 'image':
        wrapSelection('![', '](https://example.com/image.png)', 'alt text')
        break
      case 'table':
        commitText(`${content}${content && !content.endsWith('\n') ? '\n\n' : ''}| Column 1 | Column 2 |\n| --- | --- |\n| Cell 1 | Cell 2 |\n`)
        break
      case 'codeBlock':
        wrapSelection('\n```\n', '\n```\n', 'const x = 1')
        break
      case 'divider':
        commitText(`${content}${content && !content.endsWith('\n') ? '\n\n' : ''}---\n`)
        break
      case 'undo': {
        if (undoStack.length === 0)
          return
        const prev = undoStack[undoStack.length - 1]!
        setUndoStack(s => s.slice(0, -1))
        setRedoStack(s => [...s, content])
        setContent(prev)
        break
      }
      case 'redo': {
        if (redoStack.length === 0)
          return
        const next = redoStack[redoStack.length - 1]!
        setRedoStack(s => s.slice(0, -1))
        setUndoStack(s => [...s, content])
        setContent(next)
        break
      }
    }
  }

  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    applyAction,
    getStats: () => stats,
  }))

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(event.metaKey || event.ctrlKey) || isReadOnly)
      return
    const k = event.key.toLowerCase()
    if (k === 'b') {
      event.preventDefault()
      applyAction('bold')
    }
    else if (k === 'i') {
      event.preventDefault()
      applyAction('italic')
    }
    else if (k === 'z' && !event.shiftKey) {
      event.preventDefault()
      applyAction('undo')
    }
    else if ((k === 'z' && event.shiftKey) || k === 'y') {
      event.preventDefault()
      applyAction('redo')
    }
  }

  const actions = toolbarActions?.length ? toolbarActions : DEFAULT_ACTIONS
  const showEditor = mode === 'source' || mode === 'wysiwyg' || mode === 'split'
  const showPreview = mode === 'preview' || mode === 'split'

  const bodyStyle: CSSProperties = {
    minHeight: toCssUnit(minHeight, '220px'),
    maxHeight: maxHeight !== undefined ? toCssUnit(maxHeight) : undefined,
  }

  return (
    <div
      className={cn('tx-md-editor', `tx-md-editor--${mode}`, { 'is-disabled': disabled, 'is-readonly': isReadOnly }, className)}
      data-theme={resolvedTheme}
      style={style}
      {...rest}
    >
      {toolbar && (
        <div className="tx-md-editor__bar">
          <div className="tx-md-editor__toolbar" role="toolbar" aria-label={mergedLabels.toolbar}>
            {actions.map(action => (
              <button
                key={action}
                type="button"
                className="tx-md-editor__tool-btn"
                title={mergedLabels[action]}
                aria-label={mergedLabels[action]}
                disabled={isReadOnly || (action === 'undo' && undoStack.length === 0) || (action === 'redo' && redoStack.length === 0)}
                onClick={() => applyAction(action)}
              >
                <ToolbarIcon action={action} />
              </button>
            ))}
          </div>

          <div className="tx-md-editor__modes" role="tablist" aria-label={mergedLabels.modeGroup}>
            {(['source', 'split', 'preview'] as const).map((m) => {
              const label = m === 'source' ? mergedLabels.source : m === 'split' ? mergedLabels.split : mergedLabels.preview
              const active = mode === m || (m === 'source' && mode === 'wysiwyg')
              return (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  className={cn('tx-md-editor__mode-btn', { 'is-active': active })}
                  aria-selected={active}
                  onClick={() => setMode(m)}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className={cn('tx-md-editor__panes', { 'is-split': mode === 'split' })} style={bodyStyle}>
        {showEditor && (
          <textarea
            ref={textareaRef}
            className="tx-md-editor__input"
            value={content}
            placeholder={placeholder}
            disabled={disabled}
            readOnly={readonly || readOnly}
            aria-label={ariaLabel}
            onChange={e => commitText(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={() => onFocus?.()}
            onBlur={() => onBlur?.()}
          />
        )}
        {showPreview && (
          <div
            className="tx-md-editor__preview tx-md markdown-body"
            data-theme={resolvedTheme}
            aria-label="Markdown preview"
            dangerouslySetInnerHTML={{ __html: previewHtml }}
          />
        )}
      </div>

      {statusBar && (
        <div className="tx-md-editor__status">
          <span>{mergedLabels.words.replace('{count}', String(stats.words))}</span>
          <span>{mergedLabels.characters.replace('{count}', String(stats.characters))}</span>
        </div>
      )}
    </div>
  )
})

TxMarkdownEditor.displayName = 'TxMarkdownEditor'
