import type { HTMLAttributes, KeyboardEvent, ReactNode } from 'react'
import { writeClipboardText } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'
import { useAutoTheme, useMorphWindow } from './shared'

export type CodeEditorLanguage = 'json' | 'yaml' | 'toml' | 'ini' | 'javascript' | 'js' | 'typescript' | 'ts' | 'css' | 'html' | 'markdown'
export type CodeEditorTheme = 'auto' | 'light' | 'dark' | 'github' | 'dracula' | 'monokai'
export type CodeEditorViewMode = 'code' | 'tree'
export type CodeEditorToolbarActionKey = 'format' | 'search' | 'foldAll' | 'unfoldAll' | 'copy'

export interface CodeEditorToolbarAction {
  key: CodeEditorToolbarActionKey
  label?: string
  icon?: string | ReactNode
  active?: boolean
  disabled?: boolean
  shortcut?: string
}

export interface TxCodeEditorToolbarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  actions?: CodeEditorToolbarAction[]
  compact?: boolean
  leading?: ReactNode
  trailing?: ReactNode
  onAction?: (key: CodeEditorToolbarActionKey) => void
}

const DEFAULT_TOOLBAR_LABELS: Record<CodeEditorToolbarActionKey, string> = {
  format: 'Format',
  search: 'Search',
  foldAll: 'Fold',
  unfoldAll: 'Unfold',
  copy: 'Copy',
}

const DEFAULT_TOOLBAR_ACTIONS: CodeEditorToolbarAction[] = [
  { key: 'format' },
  { key: 'search' },
  { key: 'foldAll' },
  { key: 'unfoldAll' },
  { key: 'copy' },
]

export const TxCodeEditorToolbar = forwardRef<HTMLDivElement, TxCodeEditorToolbarProps>((
  {
    actions,
    compact = false,
    leading,
    trailing,
    onAction,
    className,
    ...rest
  },
  ref,
) => {
  const resolvedActions = actions && actions.length > 0 ? actions : DEFAULT_TOOLBAR_ACTIONS
  const activeKey = resolvedActions.map(a => (a.active ? '1' : '0')).join('')
  const morphing = useMorphWindow(activeKey, 200)

  return (
    <div
      ref={ref}
      className={cn('tx-code-editor-toolbar', { 'is-compact': compact, 'is-morphing': morphing }, className)}
      role="toolbar"
      aria-label="Code editor actions"
      {...rest}
    >
      {leading}
      <div className="tx-code-editor-toolbar__actions">
        {resolvedActions.map(action => (
          <button
            key={action.key}
            type="button"
            className={cn('tx-code-editor-toolbar__action', { 'is-active': action.active })}
            disabled={action.disabled}
            onClick={() => {
              if (!action.disabled)
                onAction?.(action.key)
            }}
          >
            {typeof action.icon === 'string'
              ? <i className={action.icon} aria-hidden="true" />
              : action.icon}
            <span className="tx-code-editor-toolbar__label">{action.label ?? DEFAULT_TOOLBAR_LABELS[action.key] ?? action.key}</span>
            {action.shortcut && <span className="tx-code-editor-toolbar__shortcut">{action.shortcut}</span>}
          </button>
        ))}
      </div>
      {trailing}
    </div>
  )
})
TxCodeEditorToolbar.displayName = 'TxCodeEditorToolbar'

export interface TxCodeEditorHandle {
  focus: () => void
  format: () => string
  copy: () => Promise<boolean>
  openSearch: () => void
  foldAll: () => void
  unfoldAll: () => void
}

export interface TxCodeEditorProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'defaultValue' | 'onFocus' | 'onBlur'> {
  value?: string
  modelValue?: string
  defaultValue?: string
  language?: CodeEditorLanguage
  theme?: CodeEditorTheme
  viewMode?: CodeEditorViewMode
  defaultViewMode?: CodeEditorViewMode
  viewModeToggle?: boolean
  showToolbar?: boolean
  readOnly?: boolean
  lineNumbers?: boolean
  lineWrapping?: boolean
  placeholder?: string
  tabSize?: number
  formatOnBlur?: boolean
  formatOnInit?: boolean
  lint?: boolean
  search?: boolean
  ariaLabel?: string
  onValueChange?: (value: string) => void
  onChange?: (value: string) => void
  onViewModeChange?: (mode: CodeEditorViewMode) => void
  onFocus?: () => void
  onBlur?: () => void
  onFormat?: (payload: { value: string, language: CodeEditorLanguage }) => void
}

interface HighlightToken {
  type: 'plain' | 'comment' | 'string' | 'number' | 'keyword' | 'key' | 'boolean'
  text: string
}

const JS_KEYWORDS = new Set([
  'const',
  'let',
  'var',
  'function',
  'return',
  'if',
  'else',
  'for',
  'while',
  'switch',
  'case',
  'break',
  'continue',
  'import',
  'export',
  'from',
  'default',
  'async',
  'await',
  'class',
  'extends',
  'new',
  'type',
  'interface',
  'try',
  'catch',
  'finally',
  'throw',
])

function tokenizeCodeLine(line: string, language: CodeEditorLanguage): HighlightToken[] {
  if (!line)
    return [{ type: 'plain', text: '' }]
  const tokens: HighlightToken[] = []
  let i = 0

  while (i < line.length) {
    const rest = line.slice(i)
    // Line comments
    if (
      rest.startsWith('//')
      || ((language === 'yaml' || language === 'toml' || language === 'ini') && (rest.startsWith('#') || (language === 'ini' && rest.startsWith(';'))))
    ) {
      tokens.push({ type: 'comment', text: rest })
      break
    }

    // Quoted strings (and JSON object keys)
    const ch = line[i]!
    if (ch === '"' || ch === '\'' || ch === '`') {
      let j = i + 1
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2
          continue
        }
        if (line[j] === ch) {
          j += 1
          break
        }
        j += 1
      }
      const text = line.slice(i, j)
      const after = line.slice(j).trimStart()
      const isJsonKey = language === 'json' && ch === '"' && after.startsWith(':')
      tokens.push({ type: isJsonKey ? 'key' : 'string', text })
      i = j
      continue
    }

    // YAML/TOML/INI keys at line start
    if (i === 0 && (language === 'yaml' || language === 'toml' || language === 'ini')) {
      const m = /^(\s*[\w.-]+)(\s*[:=])/.exec(line)
      if (m) {
        tokens.push({ type: 'key', text: m[1]! })
        tokens.push({ type: 'plain', text: m[2]! })
        i = m[0].length
        continue
      }
    }

    // Numbers
    const numMatch = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(rest)
    if (numMatch && (i === 0 || !/[\w$]/.test(line[i - 1]!))) {
      tokens.push({ type: 'number', text: numMatch[0] })
      i += numMatch[0].length
      continue
    }

    // Identifiers / keywords / booleans
    const idMatch = /^[A-Z_$][\w$]*/i.exec(rest)
    if (idMatch) {
      const word = idMatch[0]
      if (word === 'true' || word === 'false' || word === 'null' || word === 'undefined')
        tokens.push({ type: 'boolean', text: word })
      else if ((language === 'javascript' || language === 'js' || language === 'typescript' || language === 'ts') && JS_KEYWORDS.has(word))
        tokens.push({ type: 'keyword', text: word })
      else
        tokens.push({ type: 'plain', text: word })
      i += word.length
      continue
    }

    tokens.push({ type: 'plain', text: ch })
    i += 1
  }

  return tokens
}

function formatCodeValue(value: string, language: CodeEditorLanguage, tabSize: number): string {
  if (language === 'json') {
    try {
      return `${JSON.stringify(JSON.parse(value), null, tabSize)}`
    }
    catch {
      return value
    }
  }
  return value
    .split('\n')
    .map(line => line.replace(/[ \t]+$/g, ''))
    .join('\n')
}

function parseStructuredTree(value: string, language: CodeEditorLanguage): { ok: true, data: unknown } | { ok: false, error: string } {
  if (language === 'json') {
    try {
      return { ok: true, data: JSON.parse(value) }
    }
    catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' }
    }
  }
  // Simple key/value parser for YAML / TOML / INI preview tree
  const result: Record<string, string> = {}
  for (const rawLine of value.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';'))
      continue
    const sep = line.indexOf(language === 'yaml' ? ':' : '=')
    if (sep > 0) {
      const k = line.slice(0, sep).trim()
      const v = line.slice(sep + 1).trim()
      result[k] = v
    }
  }
  return { ok: true, data: result }
}

function TreeNodeView({
  label,
  value,
  collapsedAll,
  depth = 0,
}: {
  label?: string
  value: unknown
  collapsedAll: boolean
  depth?: number
}) {
  const [open, setOpen] = useState(!collapsedAll)
  useEffect(() => {
    setOpen(!collapsedAll)
  }, [collapsedAll])

  if (value !== null && typeof value === 'object') {
    const entries = Array.isArray(value)
      ? value.map((v, i) => [String(i), v] as const)
      : Object.entries(value as Record<string, unknown>)
    return (
      <div className="tx-code-editor__tree-branch" style={{ paddingLeft: depth > 0 ? 14 : 0 }}>
        <button
          type="button"
          className="tx-code-editor__tree-toggle"
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
        >
          <span aria-hidden="true">{open ? '▾' : '▸'}</span>
          {label !== undefined && (
            <span className="tx-code-editor__tok-key">
              {label}
              :
            </span>
          )}
          <span className="tx-code-editor__tree-meta">
            {Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}
          </span>
        </button>
        {open && entries.map(([k, v]) => (
          <TreeNodeView key={k} label={k} value={v} collapsedAll={collapsedAll} depth={depth + 1} />
        ))}
      </div>
    )
  }

  const cls = typeof value === 'string'
    ? 'tx-code-editor__tok-string'
    : typeof value === 'number'
      ? 'tx-code-editor__tok-number'
      : 'tx-code-editor__tok-boolean'

  return (
    <div className="tx-code-editor__tree-leaf" style={{ paddingLeft: depth > 0 ? 14 : 0 }}>
      {label !== undefined && (
        <span className="tx-code-editor__tok-key">
          {label}
          :
          {' '}
        </span>
      )}
      <span className={cls}>{JSON.stringify(value)}</span>
    </div>
  )
}

export const TxCodeEditor = forwardRef<TxCodeEditorHandle, TxCodeEditorProps>((
  {
    value,
    modelValue,
    defaultValue = '',
    language = 'json',
    theme = 'auto',
    viewMode: controlledViewMode,
    defaultViewMode = 'code',
    viewModeToggle = false,
    showToolbar = false,
    readOnly = false,
    lineNumbers = true,
    lineWrapping = false,
    placeholder = '',
    tabSize = 2,
    formatOnBlur = false,
    formatOnInit = false,
    lint = true,
    search = true,
    ariaLabel = 'Code editor',
    onValueChange,
    onChange,
    onViewModeChange,
    onFocus,
    onBlur,
    onFormat,
    className,
    ...rest
  },
  ref,
) => {
  const controlled = value ?? modelValue
  const [code, setCode] = useControllableState<string>({
    value: controlled,
    defaultValue,
    onChange: (next) => {
      onValueChange?.(next)
      onChange?.(next)
    },
  })

  const [mode, setMode] = useControllableState<CodeEditorViewMode>({
    value: controlledViewMode,
    defaultValue: defaultViewMode,
    onChange: onViewModeChange,
  })

  const autoTheme = useAutoTheme(theme === 'auto' ? 'auto' : theme === 'light' || theme === 'github' ? 'light' : 'dark')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [copied, setCopied] = useState(false)
  const [collapsedAll, setCollapsedAll] = useState(false)
  const formattedInitRef = useRef(false)

  useEffect(() => {
    if (!formatOnInit || formattedInitRef.current)
      return
    formattedInitRef.current = true
    const formatted = formatCodeValue(code, language, tabSize)
    if (formatted !== code) {
      setCode(formatted)
      onFormat?.({ value: formatted, language })
    }
  }, [formatOnInit, code, language, tabSize, setCode, onFormat])

  const lines = useMemo(() => code.split('\n'), [code])
  const structuredSupported = language === 'json' || language === 'yaml' || language === 'toml' || language === 'ini'
  const parsedTree = useMemo(
    () => (structuredSupported ? parseStructuredTree(code, language) : null),
    [structuredSupported, code, language],
  )
  const lintError = lint && language === 'json' && code.trim().length > 0 && parsedTree && !parsedTree.ok
    ? parsedTree.error
    : null

  const matchCount = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q)
      return 0
    const lower = code.toLowerCase()
    let count = 0
    let from = 0
    while (from < lower.length) {
      const idx = lower.indexOf(q, from)
      if (idx === -1)
        break
      count += 1
      from = idx + q.length
    }
    return count
  }, [code, searchQuery])

  const runFormat = () => {
    const formatted = formatCodeValue(code, language, tabSize)
    if (formatted !== code)
      setCode(formatted)
    onFormat?.({ value: formatted, language })
    return formatted
  }

  const runCopy = async () => {
    try {
      await writeClipboardText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
      return true
    }
    catch {
      return false
    }
  }

  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    format: runFormat,
    copy: runCopy,
    openSearch: () => setSearchOpen(true),
    foldAll: () => setCollapsedAll(true),
    unfoldAll: () => setCollapsedAll(false),
  }))

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && search) {
      event.preventDefault()
      setSearchOpen(true)
      return
    }
    if (event.key === 'Tab' && !readOnly) {
      event.preventDefault()
      const el = event.currentTarget
      const start = el.selectionStart
      const end = el.selectionEnd
      const indent = ' '.repeat(Math.max(1, tabSize))
      if (event.shiftKey) {
        const lineStart = code.lastIndexOf('\n', Math.max(0, start - 1)) + 1
        const linePrefix = code.slice(lineStart, lineStart + indent.length)
        if (linePrefix === indent) {
          const next = code.slice(0, lineStart) + code.slice(lineStart + indent.length)
          setCode(next)
          requestAnimationFrame(() => {
            el.selectionStart = Math.max(lineStart, start - indent.length)
            el.selectionEnd = Math.max(lineStart, end - indent.length)
          })
        }
      }
      else {
        const next = code.slice(0, start) + indent + code.slice(end)
        setCode(next)
        requestAnimationFrame(() => {
          el.selectionStart = start + indent.length
          el.selectionEnd = start + indent.length
        })
      }
    }
  }

  const handleToolbarAction = (key: CodeEditorToolbarActionKey) => {
    if (key === 'format' && !readOnly)
      runFormat()
    else if (key === 'search' && search)
      setSearchOpen(prev => !prev)
    else if (key === 'copy')
      void runCopy()
    else if (key === 'foldAll')
      setCollapsedAll(true)
    else if (key === 'unfoldAll')
      setCollapsedAll(false)
  }

  return (
    <div
      className={cn(
        'tx-code-editor',
        `tx-code-editor--theme-${theme === 'auto' ? autoTheme : theme}`,
        {
          'is-readonly': readOnly,
          'is-wrapping': lineWrapping,
          'has-error': Boolean(lintError),
        },
        className,
      )}
      data-language={language}
      data-mode={mode}
      {...rest}
    >
      {(showToolbar || (viewModeToggle && structuredSupported)) && (
        <div className="tx-code-editor__header">
          <span className="tx-code-editor__lang">{language.toUpperCase()}</span>
          {viewModeToggle && structuredSupported && (
            <div className="tx-code-editor__modes" role="tablist" aria-label="Editor view mode">
              <button
                type="button"
                role="tab"
                className={cn('tx-code-editor__mode-btn', { 'is-active': mode === 'code' })}
                aria-selected={mode === 'code'}
                onClick={() => setMode('code')}
              >
                Code
              </button>
              <button
                type="button"
                role="tab"
                className={cn('tx-code-editor__mode-btn', { 'is-active': mode === 'tree' })}
                aria-selected={mode === 'tree'}
                onClick={() => setMode('tree')}
              >
                Tree
              </button>
            </div>
          )}
          {showToolbar && (
            <TxCodeEditorToolbar
              compact
              actions={[
                { key: 'format', label: 'Format', disabled: readOnly },
                { key: 'search', label: 'Search', active: searchOpen, disabled: !search },
                { key: 'copy', label: copied ? 'Copied' : 'Copy', active: copied },
              ]}
              onAction={handleToolbarAction}
            />
          )}
        </div>
      )}

      {searchOpen && (
        <div className="tx-code-editor__search">
          <input
            type="text"
            className="tx-code-editor__search-input"
            value={searchQuery}
            placeholder="Find in code..."
            aria-label="Find in code"
            onChange={e => setSearchQuery(e.target.value)}
          />
          <span className="tx-code-editor__search-count">
            {matchCount}
            {' '}
            matches
          </span>
          <button type="button" className="tx-code-editor__search-close" aria-label="Close search" onClick={() => setSearchOpen(false)}>
            ×
          </button>
        </div>
      )}

      {mode === 'tree' && structuredSupported
        ? (
            <div className="tx-code-editor__tree" role="tree" aria-label={`${ariaLabel} tree view`}>
              {parsedTree && parsedTree.ok
                ? <TreeNodeView value={parsedTree.data} collapsedAll={collapsedAll} />
                : <div className="tx-code-editor__error" role="alert">{parsedTree?.error ?? 'Unable to parse structure'}</div>}
            </div>
          )
        : (
            <div className="tx-code-editor__body">
              {lineNumbers && (
                <div className="tx-code-editor__gutter" aria-hidden="true">
                  {lines.map((_, idx) => (
                    <div key={idx} className="tx-code-editor__line-no">{idx + 1}</div>
                  ))}
                </div>
              )}

              <div className="tx-code-editor__canvas">
                <pre className="tx-code-editor__highlight" aria-hidden="true">
                  <code>
                    {lines.map((line, lIdx) => (
                      <div key={lIdx} className="tx-code-editor__code-line">
                        {tokenizeCodeLine(line, language).map((tok, tIdx) => (
                          <span key={tIdx} className={tok.type === 'plain' ? undefined : `tx-code-editor__tok-${tok.type}`}>
                            {tok.text}
                          </span>
                        ))}
                        {line.length === 0 && '\n'}
                      </div>
                    ))}
                  </code>
                </pre>

                <textarea
                  ref={textareaRef}
                  className="tx-code-editor__textarea"
                  value={code}
                  readOnly={readOnly}
                  placeholder={placeholder}
                  aria-label={ariaLabel}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  onChange={e => setCode(e.target.value)}
                  onKeyDown={handleKeyDown}
                  onFocus={() => onFocus?.()}
                  onBlur={() => {
                    if (formatOnBlur && !readOnly)
                      runFormat()
                    onBlur?.()
                  }}
                />
              </div>
            </div>
          )}

      {lintError && (
        <div className="tx-code-editor__status" role="status" aria-live="polite">
          {lintError}
        </div>
      )}
    </div>
  )
})

TxCodeEditor.displayName = 'TxCodeEditor'
