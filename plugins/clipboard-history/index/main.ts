/**
 * Declarative Quick-Browse Prelude for clipboard-history (`clipboard-quick-browse`).
 *
 * Pure self-contained CommonJS Prelude (zero runtime imports, zero ES `export` syntax,
 * zero `__esModule` emit under `esbuild --format=cjs`). Exports ONLY supported V2 host
 * lifecycle methods (`onFeatureTriggered`, `onItemAction`, `onDestroy`) via `module.exports`.
 *
 * Renders clipboard entries natively in CoreBox via Declarative `TuffView` IR
 * (`setLayout({ mode: 'list', showDetail: true })`, `tabFilter`, `splitDetail`,
 * `codeBlock` with `jsonTree`, color `swatch`, `actionBar`) with 0 `WebContentsView`
 * spawns and fail-closed permission boundaries.
 */

;(() => {
  type QuickClipboardCategory =
    | 'all'
    | 'text'
    | 'link'
    | 'color'
    | 'json'
    | 'command'
    | 'secret'
    | 'files'
    | 'image'

  interface QuickClipboardEntry {
    id: string
    type: 'text' | 'image' | 'files'
    content: string
    html?: string | null
    files?: string[]
    imageDataUrl?: string | null
    sourceApp?: string | null
    timestamp: number
    isFavorite?: boolean
    category: Exclude<QuickClipboardCategory, 'all'>
    colorHex?: string | null
    url?: string | null
    isSecret: boolean
  }

  interface PreludeClipboardFacade {
    readText?: () => Promise<string>
    read?: () => Promise<{
      text?: string
      html?: string
      files?: string[]
      hasImage?: boolean
      hasFiles?: boolean
      image?: string
    }>
    writeText?: (text: string) => Promise<void>
    copyAndPaste?: (options: { text?: string; html?: string; files?: string[] }) => Promise<boolean>
    clear?: () => Promise<void>
    history?: {
      getHistory?: (options?: {
        keyword?: string
        page?: number
        pageSize?: number
        type?: 'text' | 'image' | 'files'
      }) => Promise<{
        history?: Array<{
          id?: number | string
          type?: 'text' | 'image' | 'files'
          content?: string
          rawContent?: string | null
          thumbnail?: string | null
          sourceApp?: string | null
          timestamp?: number | string
          isFavorite?: boolean | null
        }>
      }>
    }
  }

  interface PreludePluginFacade {
    feature?: {
      clearItems?: () => Promise<void>
      pushItems?: (items: unknown[]) => Promise<void>
      setLayout?: (layout: unknown, featureId?: string) => Promise<void>
      setEmptyState?: (spec: unknown, featureId?: string) => Promise<void>
    }
  }

  interface PreludeGlobal {
    plugin?: PreludePluginFacade
    clipboard?: PreludeClipboardFacade
    openUrl?: (url: string) => Promise<void>
    logger?: { warn?: (msg: string) => void; error?: (msg: string) => void }
    module?: { exports: unknown }
  }

  const PLUGIN_NAME = 'clipboard-history'
  const SOURCE_ID = 'plugin-features'
  const QUICK_FEATURE_ID = 'clipboard-quick-browse'
  const MAX_SESSION_ITEMS = 50
  const MAX_PREVIEW_BYTES = 32 * 1024
  const MAX_SPLIT_ITEMS = 20
  const MAX_SPLIT_SUMMARY_BYTES = 512
  const MAX_SPLIT_CODE_BYTES = 2 * 1024
  const MAX_INLINE_IMAGE_BYTES = 64 * 1024
  const PASTE_ENTRY_PREFIX = 'paste-entry:'
  const TRIGGER_PREFIXES = ['clipboard-quick-browse', 'clipboard-quick', '剪贴板速览', '速览剪贴板', 'clip', 'cb']

  const FILTER_TABS: Array<{ id: QuickClipboardCategory; label: string; icon: string }> = [
    { id: 'all', label: '全部', icon: 'i-ri-stack-line' },
    { id: 'text', label: '文本', icon: 'i-ri-file-text-line' },
    { id: 'link', label: '链接', icon: 'i-ri-links-line' },
    { id: 'json', label: 'JSON', icon: 'i-ri-braces-line' },
    { id: 'color', label: '颜色', icon: 'i-ri-palette-line' },
    { id: 'command', label: '命令', icon: 'i-ri-terminal-line' },
    { id: 'secret', label: '密钥', icon: 'i-ri-key-2-line' },
    { id: 'files', label: '文件', icon: 'i-ri-folder-line' },
    { id: 'image', label: '图片', icon: 'i-ri-image-line' },
  ]

  const SECRET_PATTERNS = [
    /\bsk-[a-zA-Z0-9_-]{20,}\b/,
    /\bgh[pousr]_[a-zA-Z0-9]{20,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
    /\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/,
  ]

  const COMMAND_PATTERN = /^(?:git|pnpm|npm|yarn|npx|node|python3?|cargo|docker|kubectl|curl|ssh|scp|brew|rg|ls|cd|cat|chmod|chown|sudo)\s+/i
  const SINGLE_HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i
  const SINGLE_RGB_COLOR_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i

  const sessionRing: QuickClipboardEntry[] = []
  const entriesById = new Map<string, QuickClipboardEntry>()
  let activeCategory: QuickClipboardCategory = 'all'
  let lastSearchKeyword = ''
  let sessionSeq = 0

  function getRuntime(): PreludeGlobal {
    return globalThis as unknown as PreludeGlobal
  }

  function utf8Bytes(text: string): number {
    let bytes = 0
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i)
      if (code <= 0x7F) {
        bytes += 1
      }
      else if (code <= 0x7FF) {
        bytes += 2
      }
      else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1)
        if (next >= 0xDC00 && next <= 0xDFFF) {
          bytes += 4
          i += 1
        }
        else {
          bytes += 3
        }
      }
      else {
        bytes += 3
      }
    }
    return bytes
  }

  function stripControlChars(text: string, allowNewlines = false): string {
    return allowNewlines
      // eslint-disable-next-line no-control-regex
      ? text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      // eslint-disable-next-line no-control-regex
      : text.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim()
  }

  function clipUtf8(text: string, maxBytes: number, suffix = ''): string {
    if (utf8Bytes(text) <= maxBytes)
      return text
    const suffixBytes = utf8Bytes(suffix)
    const budget = Math.max(0, maxBytes - suffixBytes)
    let bytes = 0
    let end = 0
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i)
      let charBytes = 3
      let step = 1
      if (code <= 0x7F) {
        charBytes = 1
      }
      else if (code <= 0x7FF) {
        charBytes = 2
      }
      else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1)
        if (next >= 0xDC00 && next <= 0xDFFF) {
          charBytes = 4
          step = 2
        }
      }
      if (bytes + charBytes > budget)
        break
      bytes += charBytes
      end = i + step
      if (step === 2)
        i += 1
    }
    return `${text.slice(0, end)}${suffix}`
  }

  function classifyPermissionError(error: unknown): 'permission-denied' | 'permission-sdk-unavailable' | 'failed' {
    const err = error as { code?: unknown; message?: unknown } | null
    const code = typeof err?.code === 'string' ? err.code.toUpperCase() : ''
    const msg = error instanceof Error ? error.message.toLowerCase() : String(err?.message ?? error ?? '').toLowerCase()
    if (code.includes('PERMISSION_DENIED') || msg.includes('permission-denied') || msg.includes('permission denied')) {
      return 'permission-denied'
    }
    if (
      code.includes('PERMISSION_UNAVAILABLE')
      || code.includes('PERMISSION_SDK_UNAVAILABLE')
      || msg.includes('permission-unavailable')
      || msg.includes('capability-unavailable')
    ) {
      return 'permission-sdk-unavailable'
    }
    return 'failed'
  }

  function detectSecretText(text: string): boolean {
    const trimmed = text.trim()
    if (!trimmed || trimmed.length < 16)
      return false
    return SECRET_PATTERNS.some(pattern => pattern.test(trimmed))
  }

  function maskSecretPreview(text: string): string {
    const compact = text.replace(/\s+/g, ' ').trim()
    if (compact.length <= 10)
      return '••••••••'
    return `${compact.slice(0, 4)}••••••${compact.slice(-4)}`
  }

  function extractSafeHttpUrl(text: string): string | null {
    const trimmed = text.trim()
    if (!/^https?:\/\/\S+$/i.test(trimmed))
      return null
    try {
      const parsed = new URL(trimmed)
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || !parsed.hostname) {
        return null
      }
      return parsed.toString()
    }
    catch {
      return null
    }
  }

  function extractSingleColor(text: string): string | null {
    const trimmed = text.trim()
    if (SINGLE_HEX_COLOR_RE.test(trimmed) || SINGLE_RGB_COLOR_RE.test(trimmed)) {
      return trimmed
    }
    return null
  }

  function isValidJsonContainer(text: string): boolean {
    const trimmed = text.trim()
    if ((!trimmed.startsWith('{') && !trimmed.startsWith('[')) || utf8Bytes(trimmed) > MAX_PREVIEW_BYTES) {
      return false
    }
    try {
      const parsed = JSON.parse(trimmed)
      return parsed !== null && typeof parsed === 'object'
    }
    catch {
      return false
    }
  }

  function classifyQuickClipboardEntry(raw: {
    id: string
    type: 'text' | 'image' | 'files'
    content: string
    html?: string | null
    files?: string[]
    imageDataUrl?: string | null
    sourceApp?: string | null
    timestamp: number
    isFavorite?: boolean
  }): QuickClipboardEntry {
    if (raw.type === 'image') {
      return { ...raw, category: 'image', isSecret: false, colorHex: null, url: null }
    }
    if (raw.type === 'files') {
      return { ...raw, category: 'files', isSecret: false, colorHex: null, url: null }
    }

    const text = raw.content ?? ''
    const isSecret = detectSecretText(text)
    if (isSecret) {
      return { ...raw, category: 'secret', isSecret: true, colorHex: null, url: null }
    }
    const url = extractSafeHttpUrl(text)
    if (url) {
      return { ...raw, category: 'link', isSecret: false, colorHex: null, url }
    }
    const colorHex = extractSingleColor(text)
    if (colorHex) {
      return { ...raw, category: 'color', isSecret: false, colorHex, url: null }
    }
    if (isValidJsonContainer(text)) {
      return { ...raw, category: 'json', isSecret: false, colorHex: null, url: null }
    }
    if (COMMAND_PATTERN.test(text.trim())) {
      return { ...raw, category: 'command', isSecret: false, colorHex: null, url: null }
    }
    return { ...raw, category: 'text', isSecret: false, colorHex: null, url: null }
  }

  function parseQueryAndCategory(rawQuery: unknown): { keyword: string; explicitCategory: QuickClipboardCategory | null } {
    const rawText = typeof rawQuery === 'string'
      ? rawQuery
      : typeof (rawQuery as { text?: unknown } | null)?.text === 'string'
        ? String((rawQuery as { text: string }).text)
        : ''

    let text = rawText.trim()
    const lower = text.toLowerCase()
    for (const prefix of TRIGGER_PREFIXES) {
      if (lower === prefix) {
        text = ''
        break
      }
      if (lower.startsWith(`${prefix} `)) {
        text = text.slice(prefix.length).trim()
        break
      }
    }

    const filterTokenMatch = /^(?::|#)([a-z]+)(?:\s+(.*))?$/i.exec(text)
    if (filterTokenMatch) {
      const candidate = filterTokenMatch[1]!.toLowerCase() as QuickClipboardCategory
      if (FILTER_TABS.some(t => t.id === candidate)) {
        return {
          explicitCategory: candidate,
          keyword: (filterTokenMatch[2] ?? '').trim(),
        }
      }
    }

    return { explicitCategory: null, keyword: text }
  }

  function recordSessionEntry(entry: QuickClipboardEntry): void {
    const fingerprint = `${entry.type}:${entry.content}:${(entry.files ?? []).join('|')}`
    const existingIndex = sessionRing.findIndex(
      item => `${item.type}:${item.content}:${(item.files ?? []).join('|')}` === fingerprint,
    )
    if (existingIndex >= 0) {
      const existing = sessionRing.splice(existingIndex, 1)[0]!
      existing.timestamp = entry.timestamp
      sessionRing.unshift(existing)
      return
    }
    sessionRing.unshift(entry)
    if (sessionRing.length > MAX_SESSION_ITEMS) {
      sessionRing.length = MAX_SESSION_ITEMS
    }
  }

  function parseFilesJson(raw: string): string[] {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && v.length > 0) : []
    }
    catch {
      return []
    }
  }

  async function loadEntries(keyword: string): Promise<{ ok: true; entries: QuickClipboardEntry[] } | { ok: false; reason: string }> {
    const { clipboard } = getRuntime()
    if (!clipboard) {
      return { ok: false, reason: 'permission-sdk-unavailable' }
    }

    // Forward-compatible path: use full SQLite history when Prelude clipboard.history is exposed
    if (typeof clipboard.history?.getHistory === 'function') {
      try {
        const response = await clipboard.history.getHistory({
          keyword: keyword || undefined,
          page: 1,
          pageSize: 40,
        })
        const rows = Array.isArray(response?.history) ? response.history : []
        const entries = rows.map((row, idx) => {
          const type = row.type === 'image' || row.type === 'files' ? row.type : 'text'
          const content = typeof row.content === 'string' ? row.content : ''
          const ts = typeof row.timestamp === 'number'
            ? row.timestamp
            : typeof row.timestamp === 'string'
              ? (new Date(row.timestamp).getTime() || Date.now())
              : Date.now()
          return classifyQuickClipboardEntry({
            id: `clip-hist-${row.id ?? idx}`,
            type,
            content,
            html: row.rawContent ?? null,
            files: type === 'files' ? parseFilesJson(content) : undefined,
            imageDataUrl: type === 'image' ? (row.thumbnail ?? null) : null,
            sourceApp: row.sourceApp ?? null,
            timestamp: ts,
            isFavorite: row.isFavorite === true,
          })
        })
        return { ok: true, entries }
      }
      catch (error) {
        return { ok: false, reason: classifyPermissionError(error) }
      }
    }

    // Standard V2 Prelude path: read live clipboard snapshot into bounded in-memory session ring
    try {
      if (typeof clipboard.read === 'function') {
        const snap = await clipboard.read()
        if (snap) {
          if (Array.isArray(snap.files) && snap.files.length > 0) {
            sessionSeq += 1
            recordSessionEntry(classifyQuickClipboardEntry({
              id: `clip-session-${sessionSeq}`,
              type: 'files',
              content: JSON.stringify(snap.files),
              files: snap.files,
              timestamp: Date.now(),
            }))
          }
          else if (snap.hasImage && typeof snap.image === 'string' && snap.image.length > 0) {
            sessionSeq += 1
            recordSessionEntry(classifyQuickClipboardEntry({
              id: `clip-session-${sessionSeq}`,
              type: 'image',
              content: '[Image]',
              imageDataUrl: snap.image,
              timestamp: Date.now(),
            }))
          }
          else if (typeof snap.text === 'string' && snap.text.trim().length > 0) {
            sessionSeq += 1
            recordSessionEntry(classifyQuickClipboardEntry({
              id: `clip-session-${sessionSeq}`,
              type: 'text',
              content: snap.text,
              html: typeof snap.html === 'string' ? snap.html : null,
              timestamp: Date.now(),
            }))
          }
        }
      }
      else if (typeof clipboard.readText === 'function') {
        const text = await clipboard.readText()
        if (typeof text === 'string' && text.trim().length > 0) {
          sessionSeq += 1
          recordSessionEntry(classifyQuickClipboardEntry({
            id: `clip-session-${sessionSeq}`,
            type: 'text',
            content: text,
            timestamp: Date.now(),
          }))
        }
      }
      else {
        return { ok: false, reason: 'permission-sdk-unavailable' }
      }
    }
    catch (error) {
      return { ok: false, reason: classifyPermissionError(error) }
    }

    const lower = keyword.toLowerCase()
    const filtered = lower
      ? sessionRing.filter(entry =>
          !entry.isSecret
          && (entry.content.toLowerCase().includes(lower)
            || entry.category.includes(lower)
            || (entry.sourceApp ?? '').toLowerCase().includes(lower)),
        )
      : [...sessionRing]
    return { ok: true, entries: filtered }
  }

  function entryIcon(entry: QuickClipboardEntry): string {
    switch (entry.category) {
      case 'link': return 'i-ri-links-line'
      case 'color': return 'i-ri-palette-line'
      case 'json': return 'i-ri-braces-line'
      case 'command': return 'i-ri-terminal-line'
      case 'secret': return 'i-ri-key-2-line'
      case 'files': return 'i-ri-folder-line'
      case 'image': return 'i-ri-image-line'
      default: return 'i-ri-file-text-line'
    }
  }

  function entryDisplayTitle(entry: QuickClipboardEntry): string {
    if (entry.isSecret)
      return `敏感凭据（已脱敏）· ${maskSecretPreview(entry.content)}`
    if (entry.type === 'image')
      return '剪贴板图片'
    if (entry.type === 'files') {
      const files = entry.files ?? parseFilesJson(entry.content)
      if (files.length === 1)
        return clipUtf8(stripControlChars(files[0]!.split(/[\\/]/).pop() || '文件', false), 160, '…')
      return `${files.length} 个文件`
    }
    const compact = stripControlChars(entry.content, false)
    if (!compact)
      return '剪贴板文本'
    return compact.length > 68 ? `${compact.slice(0, 67)}…` : compact
  }

  function buildTabFilterSpec(allEntries: QuickClipboardEntry[]) {
    const counts = new Map<QuickClipboardCategory, number>()
    counts.set('all', allEntries.length)
    for (const entry of allEntries) {
      counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1)
    }
    return {
      id: 'clipboard-quick-tabs',
      ariaLabel: '剪贴板分类筛选',
      activeTabId: activeCategory,
      keyboardCycle: true,
      tabs: FILTER_TABS.map(tab => ({
        id: tab.id,
        label: tab.label,
        icon: { type: 'class', value: tab.icon },
        count: counts.get(tab.id) ?? 0,
        actionId: `filter-tab:${tab.id}`,
      })),
    }
  }

  function buildQuickItems(allEntries: QuickClipboardEntry[]) {
    entriesById.clear()
    for (const entry of allEntries) {
      entriesById.set(entry.id, entry)
    }

    const visibleEntries = activeCategory === 'all'
      ? allEntries
      : allEntries.filter(entry => entry.category === activeCategory)

    const tabFilter = buildTabFilterSpec(allEntries)
    const items: unknown[] = []

    if (visibleEntries.length === 0) {
      items.push({
        id: 'clip-quick-empty',
        source: { type: 'plugin', id: SOURCE_ID, name: 'Clipboard Quick Browse' },
        section: { id: 'empty', title: '剪贴板速览' },
        render: {
          mode: 'default',
          basic: {
            title: activeCategory === 'all' ? '当前剪贴板暂无文本条目' : `当前分类（${activeCategory}）无匹配条目`,
            subtitle: '支持输入 `:link` / `:color` / `:json` / `:command` 快速切换分类',
            icon: { type: 'class', value: 'i-ri-clipboard-line' },
          },
          detail: {
            title: '剪贴板速览（零 WebView）',
            subtitle: '切换上方分类标签或复制内容后再次唤起',
            tabFilter,
          },
        },
        actions: [
          { id: 'filter-tab:all', type: 'plugin', label: '查看全部分类', payload: {} },
        ],
        meta: {
          pluginName: PLUGIN_NAME,
          featureId: QUICK_FEATURE_ID,
          defaultAction: 'filter-tab:all',
        },
      })
      return items
    }

    // Keep splitOverview compact (<= 2 KiB code & <= 512 B summary per item, max 20 items)
    // so items[0] always stays well within V2 host's 128 KiB MAX_ITEM_STRING_BYTES & 1,024 MAX_ITEM_MEMBERS.
    // Each split row carries a per-entry `paste-entry:<id>` actionId so Enter inside the split list
    // always pastes the highlighted split entry rather than items[0].
    const splitOverview = {
      id: 'clip-quick-split',
      title: '快速预览列表',
      ratio: '40-60' as const,
      items: visibleEntries.slice(0, MAX_SPLIT_ITEMS).map((entry) => {
        const safeContent = entry.isSecret ? '' : stripControlChars(entry.content, true)
        const jsonFitsSplit = entry.category === 'json' && utf8Bytes(safeContent) <= MAX_SPLIT_CODE_BYTES
        return {
          id: entry.id,
          title: entryDisplayTitle(entry),
          subtitle: `${entry.category.toUpperCase()} · ${entry.content.length} 字符`,
          tabId: entry.category,
          actionId: `${PASTE_ENTRY_PREFIX}${entry.id}`,
          detail: {
            title: entryDisplayTitle(entry),
            summary: entry.isSecret
              ? '检测到敏感密钥/令牌，预览已脱敏，按回车安全写回剪贴板。'
              : clipUtf8(safeContent, MAX_SPLIT_SUMMARY_BYTES, '…'),
            ...(entry.colorHex ? { swatch: { color: entry.colorHex, label: 'Clipboard Color' } } : {}),
            ...(entry.category === 'json'
              ? {
                  codeBlock: {
                    title: 'JSON 剪贴内容',
                    language: 'json',
                    content: clipUtf8(safeContent, MAX_SPLIT_CODE_BYTES, '\n/* … */'),
                    jsonTree: jsonFitsSplit,
                  },
                }
              : {}),
          },
        }
      }),
    }

    for (let index = 0; index < visibleEntries.length; index += 1) {
      const entry = visibleEntries[index]!
      const title = entryDisplayTitle(entry)
      const safeFullContent = entry.isSecret ? '' : stripControlChars(entry.content, true)
      const previewFits = !entry.isSecret && utf8Bytes(safeFullContent) <= MAX_PREVIEW_BYTES
      const previewContent = entry.isSecret
        ? `已脱敏保护：${maskSecretPreview(entry.content)}\n（共 ${entry.content.length} 字符；执行复制/粘贴仍将写回完整原文）`
        : clipUtf8(safeFullContent, MAX_PREVIEW_BYTES, '\n/* … truncated */')
      const safeSourceApp = entry.sourceApp ? clipUtf8(stripControlChars(entry.sourceApp, false), 128) : ''
      const safeImageDataUrl = entry.imageDataUrl
        && entry.imageDataUrl.startsWith('data:image/')
        && utf8Bytes(entry.imageDataUrl) <= MAX_INLINE_IMAGE_BYTES
        ? entry.imageDataUrl
        : null

      const actions = [
        { id: 'paste-entry', type: 'plugin', label: '粘贴到当前应用', payload: { entryId: entry.id } },
        { id: 'copy-entry', type: 'plugin', label: '写回剪贴板', payload: { entryId: entry.id } },
        ...(entry.url ? [{ id: 'open-link', type: 'plugin', label: '在浏览器中打开', payload: { entryId: entry.id } }] : []),
        { id: 'clear-clipboard', type: 'plugin', label: '清空系统剪贴板', payload: {} },
      ]

      const barActions = [
        { id: 'paste', label: '粘贴', kind: 'execute', actionId: 'paste-entry', primary: true, shortcut: '↵' },
        { id: 'copy', label: '复制', kind: 'copy', actionId: 'copy-entry', shortcut: '⌘C' },
        ...(entry.url ? [{ id: 'open', label: '打开链接', kind: 'open', actionId: 'open-link' }] : []),
        { id: 'clear', label: '清空剪贴板', kind: 'danger', actionId: 'clear-clipboard' },
      ]

      items.push({
        id: entry.id,
        source: { type: 'plugin', id: SOURCE_ID, name: 'Clipboard Quick Browse' },
        section: { id: entry.category, title: entry.isFavorite ? '已收藏' : '剪贴板速览' },
        render: {
          mode: 'default',
          basic: {
            title,
            subtitle: `${entry.category.toUpperCase()} · ${entry.content.length} 字符${safeSourceApp ? ` · ${safeSourceApp}` : ''}`,
            icon: entry.colorHex
              ? { type: 'swatch', value: entry.colorHex, shape: 'rounded' }
              : { type: 'class', value: entryIcon(entry) },
          },
          detail: {
            title,
            subtitle: `${entry.type.toUpperCase()} · ${entry.category.toUpperCase()} · ${entry.content.length} 字符`,
            tabFilter,
            ...(entry.colorHex ? { swatch: { color: entry.colorHex, label: '检测到的颜色值' } } : {}),
            ...(safeImageDataUrl ? { image: safeImageDataUrl } : {}),
            codeBlock: {
              title: entry.isSecret ? '脱敏预览' : (entry.category === 'json' ? 'JSON 树形预览' : '内容预览'),
              language: entry.category === 'json' ? 'json' : (entry.category === 'command' ? 'bash' : 'text'),
              content: previewContent,
              jsonTree: entry.category === 'json' && previewFits,
              wrap: true,
              copyable: !entry.isSecret,
            },
            ...(index === 0 && visibleEntries.length > 1 ? { splitDetail: splitOverview } : {}),
            metadata: [
              { label: '类型', value: entry.category },
              { label: '长度', value: `${entry.content.length} 字符` },
              ...(safeSourceApp ? [{ label: '来源应用', value: safeSourceApp }] : []),
              ...(entry.isSecret ? [{ label: '安全状态', value: '敏感凭据 · 列表已脱敏' }] : []),
            ],
            actionBar: { actions: barActions },
          },
        },
        actions,
        meta: {
          pluginName: PLUGIN_NAME,
          featureId: QUICK_FEATURE_ID,
          defaultAction: 'paste-entry',
        },
      })
    }

    return items
  }

  async function publishQuickBrowse(keyword: string): Promise<boolean> {
    const { plugin } = getRuntime()
    if (!plugin?.feature)
      return false

    const loaded = await loadEntries(keyword)
    // Clear previous items FIRST because V2 host `feature.items.clear` also clears declarative layout/emptyState.
    if (typeof plugin.feature.clearItems === 'function')
      await plugin.feature.clearItems()
    if (typeof plugin.feature.setLayout === 'function') {
      await plugin.feature.setLayout({ mode: 'list', showDetail: true }, QUICK_FEATURE_ID)
    }

    if (!loaded.ok) {
      if (typeof plugin.feature.setEmptyState === 'function') {
        await plugin.feature.setEmptyState({
          kind: loaded.reason === 'permission-denied' ? 'permission' : 'error',
          title: loaded.reason === 'permission-denied' ? '需要剪贴板读取权限' : '剪贴板服务暂不可用',
          description: `无法读取剪贴板（${loaded.reason}）。请检查 clipboard.read 权限后重试。`,
          ...(loaded.reason === 'permission-denied' ? { permissionId: 'clipboard.read' } : {}),
        }, QUICK_FEATURE_ID)
      }
      return true
    }

    if (typeof plugin.feature.setEmptyState === 'function') {
      await plugin.feature.setEmptyState(null, QUICK_FEATURE_ID)
    }
    const items = buildQuickItems(loaded.entries)
    if (typeof plugin.feature.pushItems === 'function')
      await plugin.feature.pushItems(items)
    return true
  }

  async function executePasteEntry(entry: QuickClipboardEntry) {
    const { clipboard } = getRuntime()
    if (!clipboard)
      return { externalAction: true, success: false, status: 'blocked', reason: 'permission-sdk-unavailable' }
    try {
      if (typeof clipboard.copyAndPaste === 'function') {
        const applied = await clipboard.copyAndPaste(
          entry.type === 'files'
            ? { files: entry.files ?? parseFilesJson(entry.content) }
            : { text: entry.content, ...(entry.html ? { html: entry.html } : {}) },
        )
        return {
          externalAction: true,
          success: applied !== false,
          status: applied !== false ? 'completed' : 'failed',
          message: applied !== false ? '已粘贴到当前应用' : '粘贴失败',
        }
      }
      if (typeof clipboard.writeText === 'function') {
        await clipboard.writeText(entry.content)
        return { externalAction: true, success: true, status: 'completed', message: '已写回剪贴板' }
      }
      return { externalAction: true, success: false, status: 'blocked', reason: 'permission-sdk-unavailable' }
    }
    catch (error) {
      const reason = classifyPermissionError(error)
      return { externalAction: true, success: false, status: reason === 'failed' ? 'failed' : 'blocked', reason }
    }
  }

  const pluginLifecycle = {
    async onFeatureTriggered(featureId: string, query: unknown) {
      if (featureId !== QUICK_FEATURE_ID)
        return false
      const { keyword, explicitCategory } = parseQueryAndCategory(query)
      if (explicitCategory)
        activeCategory = explicitCategory
      lastSearchKeyword = keyword
      return publishQuickBrowse(keyword)
    },

    async onItemAction(
      item: { actions?: Array<{ id?: string; payload?: Record<string, unknown> }>; meta?: { defaultAction?: string } },
      context: { actionId?: string } = {},
    ) {
      const actionId = String(context?.actionId || item?.meta?.defaultAction || '').trim()
      const { clipboard, openUrl, logger } = getRuntime()

      if (actionId.startsWith('filter-tab:')) {
        const nextCat = actionId.slice('filter-tab:'.length) as QuickClipboardCategory
        if (FILTER_TABS.some(t => t.id === nextCat)) {
          activeCategory = nextCat
          await publishQuickBrowse(lastSearchKeyword)
          return { externalAction: false, success: true, status: 'completed' }
        }
        return { externalAction: false, success: false, status: 'blocked', reason: 'invalid-filter' }
      }

      if (actionId === 'clear-clipboard') {
        if (!clipboard || typeof clipboard.clear !== 'function') {
          return { externalAction: true, success: false, status: 'blocked', reason: 'permission-sdk-unavailable' }
        }
        try {
          await clipboard.clear()
          sessionRing.length = 0
          entriesById.clear()
          await publishQuickBrowse(lastSearchKeyword)
          return { externalAction: true, success: true, status: 'completed', message: '已清空系统剪贴板' }
        }
        catch (error) {
          const reason = classifyPermissionError(error)
          return { externalAction: true, success: false, status: reason === 'failed' ? 'failed' : 'blocked', reason }
        }
      }

      // Direct per-entry paste dispatched from splitDetail rows (`paste-entry:<entryId>`):
      // resolves strictly by entryId and NEVER falls back to item.actions[0].
      if (actionId.startsWith(PASTE_ENTRY_PREFIX)) {
        const directEntryId = actionId.slice(PASTE_ENTRY_PREFIX.length)
        const directEntry = directEntryId ? entriesById.get(directEntryId) : undefined
        if (!directEntry) {
          return { externalAction: true, success: false, status: 'blocked', reason: 'invalid-action' }
        }
        return executePasteEntry(directEntry)
      }

      const matched = Array.isArray(item?.actions) ? item.actions.find(a => a?.id === actionId) : null
      const entryId = typeof matched?.payload?.entryId === 'string' ? matched.payload.entryId : ''
      const entry = entriesById.get(entryId)
      if (!entry) {
        return { externalAction: true, success: false, status: 'blocked', reason: 'invalid-action' }
      }

      if (actionId === 'open-link') {
        if (!entry.url)
          return { externalAction: true, success: false, status: 'blocked', reason: 'invalid-url' }
        if (typeof openUrl !== 'function')
          return { externalAction: true, success: false, status: 'blocked', reason: 'permission-sdk-unavailable' }
        try {
          await openUrl(entry.url)
          return { externalAction: true, success: true, status: 'completed' }
        }
        catch (error) {
          const reason = classifyPermissionError(error)
          logger?.warn?.(`[clipboard-history] open-link failed: ${reason}`)
          return { externalAction: true, success: false, status: reason === 'failed' ? 'failed' : 'blocked', reason }
        }
      }

      if (actionId === 'paste-entry') {
        return executePasteEntry(entry)
      }

      if (actionId === 'copy-entry') {
        if (!clipboard || typeof clipboard.writeText !== 'function')
          return { externalAction: true, success: false, status: 'blocked', reason: 'permission-sdk-unavailable' }
        try {
          await clipboard.writeText(entry.content)
          return { externalAction: true, success: true, status: 'completed', message: '已写回剪贴板' }
        }
        catch (error) {
          const reason = classifyPermissionError(error)
          return { externalAction: true, success: false, status: reason === 'failed' ? 'failed' : 'blocked', reason }
        }
      }

      return { externalAction: true, success: false, status: 'blocked', reason: 'invalid-action' }
    },

    async onDestroy() {
      sessionRing.length = 0
      entriesById.clear()
      activeCategory = 'all'
      lastSearchKeyword = ''
    },
  }

  // Support both Node CJS `module.exports` and V2 VM sandbox `globalThis.module.exports`
  const cjsModule = (typeof module !== 'undefined' && module && typeof module === 'object')
    ? (module as { exports: unknown })
    : getRuntime().module
  if (cjsModule && typeof cjsModule === 'object') {
    cjsModule.exports = pluginLifecycle
  }
})()
