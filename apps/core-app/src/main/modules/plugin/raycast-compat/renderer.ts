import type {
  TuffAction,
  TuffDeclarativeGridColumns,
  TuffDeclarativeView,
  TuffEmptyStateSpec,
  TuffFormField,
  TuffFormOption,
  TuffFormSpec,
  TuffItem,
  TuffItemDetail,
  TuffItemDetailMetadataItem,
  TuffItemSection,
  TuffTag
} from '@talex-touch/utils/core-box'
import type { ITuffIcon } from '@talex-touch/utils/types/icon'
import type { RaycastApiBridgeContext, RaycastNavigationController } from './api-bridge'
import type {
  RaycastActionExecutionResult,
  RaycastActionInvokeContext,
  RaycastActionRegistration,
  RaycastColorLike,
  RaycastElement,
  RaycastImageLike,
  RaycastKeyboardShortcut,
  RaycastNode,
  RaycastRenderDiagnostic,
  RaycastRenderResult
} from './types'
import {
  createDeclarativeUiHelpers,
  sanitizeDeclarativeAction,
  sanitizeEmptyStateSpec,
  sanitizeItemDetail,
  sanitizeItemSection,
  validateFormSpec
} from '@talex-touch/utils/core-box'
import { validateExternalUrl } from '../../../utils/external-url-policy'
import { isRaycastElement, RAYCAST_INTRINSIC } from './api-bridge'
import { resolveRaycastColor, resolveRaycastIcon } from './icon-and-color'
import { RAYCAST_FRAGMENT_SYMBOL, RaycastSecurityError } from './types'

const MAX_RENDER_DEPTH = 32
const MAX_RENDER_NODES = 2_000
const MAX_ITEMS = 500
const MAX_ACTIONS_PER_PANEL = 32

interface RenderContext {
  readonly extensionName: string
  readonly commandName: string
  readonly appearance: 'light' | 'dark'
  readonly bridge: RaycastApiBridgeContext
  readonly navigation?: RaycastNavigationController
  readonly ui: ReturnType<typeof createDeclarativeUiHelpers>
  readonly actionsById: Map<string, RaycastActionRegistration>
  readonly diagnostics: RaycastRenderDiagnostic[]
  nodeCount: number
  actionSeq: number
  sectionSeq: number
  itemSeq: number
  formSubmitActionId?: string
}

function asString(value: unknown, maxLen = 512): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? trimmed.slice(0, maxLen) : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return undefined
}

function asMultilineString(value: unknown, maxLen = 32 * 1024): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value.includes('\0')) return undefined
  return value.length > maxLen ? value.slice(0, maxLen) : value
}

function getElementTag(element: RaycastElement): string | null {
  if (typeof element.type === 'string') return element.type
  if (typeof element.type === 'function') {
    const intrinsic = (element.type as { __raycastIntrinsic?: unknown }).__raycastIntrinsic
    if (typeof intrinsic === 'string') return intrinsic
  }
  return null
}

function expandNode(node: RaycastNode, ctx: RenderContext, depth: number): RaycastElement[] {
  if (node === null || node === undefined || typeof node === 'boolean') return []
  if (typeof node === 'string' || typeof node === 'number') return []

  if (depth > MAX_RENDER_DEPTH) {
    ctx.diagnostics.push({
      severity: 'warning',
      code: 'render-depth-exceeded',
      message: `Truncated Raycast view tree exceeding depth ${MAX_RENDER_DEPTH}`
    })
    return []
  }

  if (Array.isArray(node)) {
    const out: RaycastElement[] = []
    for (const child of node) {
      out.push(...expandNode(child, ctx, depth + 1))
      if (ctx.nodeCount > MAX_RENDER_NODES) break
    }
    return out
  }

  if (!isRaycastElement(node)) return []

  ctx.nodeCount += 1
  if (ctx.nodeCount > MAX_RENDER_NODES) {
    ctx.diagnostics.push({
      severity: 'warning',
      code: 'render-node-budget-exceeded',
      message: `Truncated Raycast view tree exceeding ${MAX_RENDER_NODES} nodes`
    })
    return []
  }

  if (node.type === RAYCAST_FRAGMENT_SYMBOL) {
    return expandNode(node.props.children, ctx, depth + 1)
  }

  const intrinsic = getElementTag(node)
  if (intrinsic) {
    if (typeof node.type === 'string') {
      return [node]
    }
    return [
      {
        ...node,
        type: intrinsic
      }
    ]
  }

  if (typeof node.type === 'function') {
    const rendered = node.type(node.props as Record<string, unknown>)
    return expandNode(rendered, ctx, depth + 1)
  }

  return []
}

function formatShortcut(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const shortcut = raw as Partial<RaycastKeyboardShortcut>
  if (!Array.isArray(shortcut.modifiers) || typeof shortcut.key !== 'string') return undefined
  const modMap: Record<string, string> = {
    cmd: 'Cmd',
    ctrl: 'Ctrl',
    opt: 'Alt',
    shift: 'Shift'
  }
  const mods = shortcut.modifiers
    .map((m) => modMap[String(m).toLowerCase()])
    .filter((m): m is string => Boolean(m))
  const key = shortcut.key.trim()
  if (!key || key.length > 24) return undefined
  const formattedKey = key.length === 1 ? key.toUpperCase() : key
  return [...mods, formattedKey].join('+')
}

function extractMetadataRows(
  metadataElement: RaycastElement,
  ctx: RenderContext,
  depth: number
): TuffItemDetailMetadataItem[] {
  const rows: TuffItemDetailMetadataItem[] = []
  const children = expandNode(metadataElement.props.children, ctx, depth + 1)
  for (const child of children) {
    const tag = getElementTag(child)
    if (
      tag === RAYCAST_INTRINSIC.DetailMetadataLabel ||
      tag === RAYCAST_INTRINSIC.ListItemDetailMetadataLabel
    ) {
      const label = asString(child.props.title, 128)
      let value = asString(child.props.text, 1024)
      let color: string | undefined
      if (!value && child.props.text && typeof child.props.text === 'object') {
        const textObj = child.props.text as { value?: unknown; color?: RaycastColorLike }
        value = asString(textObj.value, 1024)
        color = resolveRaycastColor(textObj.color, ctx.appearance)
      }
      if (label && value) {
        rows.push({ label, value, ...(color ? { color } : {}) })
      }
    } else if (
      tag === RAYCAST_INTRINSIC.DetailMetadataLink ||
      tag === RAYCAST_INTRINSIC.ListItemDetailMetadataLink
    ) {
      const label = asString(child.props.title, 128)
      const text = asString(child.props.text, 256)
      const target = asString(child.props.target, 1024)
      const urlDecision = target ? validateExternalUrl(target) : null
      const safeValue =
        urlDecision && urlDecision.allowed
          ? text
            ? `${text} (${urlDecision.url})`
            : urlDecision.url
          : text
      if (label && safeValue) {
        rows.push({ label, value: safeValue, copyable: Boolean(urlDecision?.allowed) })
      }
    } else if (
      tag === RAYCAST_INTRINSIC.DetailMetadataTagList ||
      tag === RAYCAST_INTRINSIC.ListItemDetailMetadataTagList
    ) {
      const label = asString(child.props.title, 128)
      const tagItems = expandNode(child.props.children, ctx, depth + 2)
      const texts: string[] = []
      let firstColor: string | undefined
      for (const tagEl of tagItems) {
        const tagText = asString(tagEl.props.text, 64)
        if (tagText) {
          texts.push(tagText)
          if (!firstColor) {
            firstColor = resolveRaycastColor(tagEl.props.color as RaycastColorLike, ctx.appearance)
          }
        }
      }
      if (label && texts.length > 0) {
        rows.push({
          label,
          value: texts.join(', '),
          ...(firstColor ? { color: firstColor } : {})
        })
      }
    }
  }
  return rows
}

function buildActionRegistration(
  element: RaycastElement,
  ctx: RenderContext,
  isPrimary: boolean
): RaycastActionRegistration | null {
  const tag = getElementTag(element)
  if (!tag) return null

  ctx.actionSeq += 1
  const actionId = `rc-act-${ctx.actionSeq}`
  const shortcut = formatShortcut(element.props.shortcut)
  const icon = resolveRaycastIcon(element.props.icon as RaycastImageLike, ctx.appearance)
  const isDestructive = element.props.style === 'destructive'
  const group: 'primary' | 'secondary' | 'danger' = isDestructive
    ? 'danger'
    : isPrimary
      ? 'primary'
      : 'secondary'

  const makeSanitizedTuffAction = (
    type: TuffAction['type'],
    label: string,
    payload?: Record<string, unknown>
  ): TuffAction | null =>
    sanitizeDeclarativeAction({
      id: actionId,
      type,
      label,
      ...(icon ? { icon } : {}),
      ...(shortcut ? { shortcut } : {}),
      group,
      primary: isPrimary,
      ...(payload ? { payload } : {})
    })

  if (tag === RAYCAST_INTRINSIC.ActionCopyToClipboard) {
    const label = asString(element.props.title, 128) ?? 'Copy to Clipboard'
    const content = element.props.content
    const copyText =
      typeof content === 'string' || typeof content === 'number' ? String(content) : ''
    const onCopy = typeof element.props.onCopy === 'function' ? element.props.onCopy : undefined
    const tuffAction = makeSanitizedTuffAction('copy', label)
    if (!tuffAction) return null
    return {
      id: actionId,
      kind: 'copy-to-clipboard',
      title: label,
      tuffAction,
      async execute(): Promise<RaycastActionExecutionResult> {
        try {
          await ctx.bridge.api.Clipboard.copy(copyText)
          if (onCopy) await (onCopy as (val: string) => unknown)(copyText)
          if (ctx.bridge.api.environment) {
            // Optional HUD only when notifications capability is granted
            try {
              await ctx.bridge.api.showHUD(`Copied ${label}`)
            } catch {
              // HUD is best-effort if extension only holds clipboard.write
            }
          }
          return { ok: true, actionId, kind: 'copy-to-clipboard' }
        } catch (error) {
          return formatActionError(actionId, 'copy-to-clipboard', error)
        }
      }
    }
  }

  if (tag === RAYCAST_INTRINSIC.ActionOpenInBrowser) {
    const label = asString(element.props.title, 128) ?? 'Open in Browser'
    const rawUrl = asString(element.props.url, 2048) ?? ''
    const onOpen = typeof element.props.onOpen === 'function' ? element.props.onOpen : undefined
    const tuffAction = makeSanitizedTuffAction('open', label, { url: rawUrl })
    if (!tuffAction) return null
    return {
      id: actionId,
      kind: 'open-in-browser',
      title: label,
      tuffAction,
      async execute(): Promise<RaycastActionExecutionResult> {
        try {
          await ctx.bridge.api.open(rawUrl)
          if (onOpen) await (onOpen as (u: string) => unknown)(rawUrl)
          return { ok: true, actionId, kind: 'open-in-browser' }
        } catch (error) {
          return formatActionError(actionId, 'open-in-browser', error)
        }
      }
    }
  }

  if (tag === RAYCAST_INTRINSIC.ActionOpen) {
    const label = asString(element.props.title, 128) ?? 'Open'
    const target = asString(element.props.target, 2048) ?? ''
    const application = asString(element.props.application, 64)
    const tuffAction = makeSanitizedTuffAction('open', label, { target })
    if (!tuffAction) return null
    return {
      id: actionId,
      kind: 'open',
      title: label,
      tuffAction,
      async execute(): Promise<RaycastActionExecutionResult> {
        try {
          await ctx.bridge.api.open(target, application)
          return { ok: true, actionId, kind: 'open' }
        } catch (error) {
          return formatActionError(actionId, 'open', error)
        }
      }
    }
  }

  if (tag === RAYCAST_INTRINSIC.ActionPaste) {
    const label = asString(element.props.title, 128) ?? 'Paste'
    const content = element.props.content
    const pasteText =
      typeof content === 'string' || typeof content === 'number' ? String(content) : ''
    const onPaste = typeof element.props.onPaste === 'function' ? element.props.onPaste : undefined
    const tuffAction = makeSanitizedTuffAction('custom', label)
    if (!tuffAction) return null
    return {
      id: actionId,
      kind: 'paste',
      title: label,
      tuffAction,
      async execute(): Promise<RaycastActionExecutionResult> {
        try {
          await ctx.bridge.api.Clipboard.paste(pasteText)
          if (onPaste) await (onPaste as (val: string) => unknown)(pasteText)
          return { ok: true, actionId, kind: 'paste' }
        } catch (error) {
          return formatActionError(actionId, 'paste', error)
        }
      }
    }
  }

  if (tag === RAYCAST_INTRINSIC.ActionPush) {
    const label = asString(element.props.title, 128) ?? 'Open Detail'
    const target = element.props.target as RaycastNode
    const onPush = typeof element.props.onPush === 'function' ? element.props.onPush : undefined
    const tuffAction = makeSanitizedTuffAction('navigate', label)
    if (!tuffAction) return null
    return {
      id: actionId,
      kind: 'push',
      title: label,
      tuffAction,
      async execute(): Promise<RaycastActionExecutionResult> {
        try {
          if (!ctx.navigation) {
            throw new RaycastSecurityError(
              'NAVIGATION_UNAVAILABLE',
              'Action.Push requires an active RaycastCommandSession navigation stack'
            )
          }
          ctx.navigation.push(target)
          if (onPush) await (onPush as () => unknown)()
          return { ok: true, actionId, kind: 'push', navigated: true }
        } catch (error) {
          return formatActionError(actionId, 'push', error)
        }
      }
    }
  }

  if (tag === RAYCAST_INTRINSIC.ActionSubmitForm) {
    const label = asString(element.props.title, 128) ?? 'Submit'
    const onSubmit =
      typeof element.props.onSubmit === 'function' ? element.props.onSubmit : undefined
    const tuffAction = makeSanitizedTuffAction('execute', label)
    if (!tuffAction) return null
    if (!ctx.formSubmitActionId) {
      ctx.formSubmitActionId = actionId
    }
    return {
      id: actionId,
      kind: 'submit-form',
      title: label,
      tuffAction,
      async execute(invokeCtx: RaycastActionInvokeContext): Promise<RaycastActionExecutionResult> {
        try {
          if (!onSubmit) {
            return { ok: true, actionId, kind: 'submit-form', formSubmitted: true }
          }
          await (onSubmit as (values: Record<string, unknown>) => unknown)(
            invokeCtx.formValues ?? {}
          )
          return { ok: true, actionId, kind: 'submit-form', formSubmitted: true }
        } catch (error) {
          return formatActionError(actionId, 'submit-form', error)
        }
      }
    }
  }

  if (tag === RAYCAST_INTRINSIC.Action) {
    const label = asString(element.props.title, 128) ?? 'Run Action'
    const onAction =
      typeof element.props.onAction === 'function' ? element.props.onAction : undefined
    const tuffAction = makeSanitizedTuffAction('execute', label)
    if (!tuffAction) return null
    return {
      id: actionId,
      kind: 'custom',
      title: label,
      tuffAction,
      async execute(): Promise<RaycastActionExecutionResult> {
        try {
          if (onAction) await (onAction as () => unknown)()
          return { ok: true, actionId, kind: 'custom' }
        } catch (error) {
          return formatActionError(actionId, 'custom', error)
        }
      }
    }
  }

  if (tag === RAYCAST_INTRINSIC.ActionTrash || tag === RAYCAST_INTRINSIC.ActionShowInFinder) {
    const label =
      asString(element.props.title, 128) ??
      (tag === RAYCAST_INTRINSIC.ActionTrash ? 'Move to Trash' : 'Show in Finder')
    const tuffAction = makeSanitizedTuffAction(
      tag === RAYCAST_INTRINSIC.ActionTrash ? 'delete' : 'open',
      label
    )
    if (!tuffAction) return null
    ctx.diagnostics.push({
      severity: 'warning',
      code: 'unsupported-filesystem-action',
      message: `Action "${tag}" is blocked fail-closed by Tuff Raycast sandbox policy`
    })
    return {
      id: actionId,
      kind: 'unsupported',
      title: label,
      tuffAction,
      async execute(): Promise<RaycastActionExecutionResult> {
        return {
          ok: false,
          actionId,
          kind: 'unsupported',
          errorCode: 'RAYCAST_FILESYSTEM_ACTION_BLOCKED',
          errorMessage: `${tag} is disabled in Tuff's fail-closed Raycast sandbox`
        }
      }
    }
  }

  return null
}

function formatActionError(
  actionId: string,
  kind: RaycastActionRegistration['kind'],
  error: unknown
): RaycastActionExecutionResult {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'RAYCAST_ACTION_FAILED'
  const message =
    error instanceof Error
      ? error.message
      : error &&
          typeof error === 'object' &&
          'message' in error &&
          typeof error.message === 'string'
        ? error.message
        : String(error)
  return {
    ok: false,
    actionId,
    kind,
    errorCode: code,
    errorMessage: message
  }
}

function extractActionsFromPanel(
  panelNode: RaycastNode,
  ctx: RenderContext,
  depth: number
): TuffAction[] {
  const roots = expandNode(panelNode, ctx, depth + 1)
  const tuffActions: TuffAction[] = []

  const walk = (elements: RaycastElement[], currentDepth: number): void => {
    for (const el of elements) {
      if (tuffActions.length >= MAX_ACTIONS_PER_PANEL) break
      const tag = getElementTag(el)
      if (
        tag === RAYCAST_INTRINSIC.ActionPanel ||
        tag === RAYCAST_INTRINSIC.ActionPanelSection ||
        tag === RAYCAST_INTRINSIC.ActionPanelSubmenu
      ) {
        walk(expandNode(el.props.children, ctx, currentDepth + 1), currentDepth + 1)
        continue
      }
      const registration = buildActionRegistration(el, ctx, tuffActions.length === 0)
      if (registration) {
        ctx.actionsById.set(registration.id, registration)
        tuffActions.push(registration.tuffAction)
      }
    }
  }

  walk(roots, depth + 1)
  return tuffActions
}

function extractItemDetail(
  detailNode: RaycastNode,
  ctx: RenderContext,
  depth: number
): TuffItemDetail | undefined {
  const elements = expandNode(detailNode, ctx, depth + 1)
  const detailEl = elements.find(
    (el) =>
      getElementTag(el) === RAYCAST_INTRINSIC.ListItemDetail ||
      getElementTag(el) === RAYCAST_INTRINSIC.Detail
  )
  if (!detailEl) return undefined

  const markdown = asMultilineString(detailEl.props.markdown)
  let metadata: TuffItemDetailMetadataItem[] | undefined
  if (detailEl.props.metadata) {
    const metaEls = expandNode(detailEl.props.metadata as RaycastNode, ctx, depth + 2)
    const rows = metaEls.flatMap((m) => extractMetadataRows(m, ctx, depth + 2))
    if (rows.length > 0) metadata = rows
  }

  return (
    sanitizeItemDetail({
      ...(markdown ? { markdown } : {}),
      ...(metadata ? { metadata } : {})
    }) ?? undefined
  )
}

function extractAccessories(
  rawAccessories: unknown,
  appearance: 'light' | 'dark'
): { tags: TuffTag[]; accessory?: string } {
  const tags: TuffTag[] = []
  let accessory: string | undefined

  if (!Array.isArray(rawAccessories)) return { tags }

  for (const entry of rawAccessories.slice(0, 8)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>

    if (rec.tag !== undefined) {
      if (typeof rec.tag === 'string') {
        const text = asString(rec.tag, 64)
        if (text) tags.push({ text })
      } else if (rec.tag && typeof rec.tag === 'object') {
        const tagObj = rec.tag as { value?: unknown; color?: RaycastColorLike }
        const text = asString(tagObj.value, 64)
        const color = resolveRaycastColor(tagObj.color, appearance)
        if (text) tags.push({ text, ...(color ? { color } : {}) })
      }
    }

    if (rec.text !== undefined) {
      let textVal: string | undefined
      if (typeof rec.text === 'string') {
        textVal = asString(rec.text, 64)
      } else if (rec.text && typeof rec.text === 'object') {
        textVal = asString((rec.text as { value?: unknown }).value, 64)
      }
      if (textVal && !accessory) {
        accessory = textVal
      } else if (textVal) {
        tags.push({ text: textVal })
      }
    }

    if (
      !accessory &&
      rec.date &&
      typeof rec.date === 'object' &&
      Object.prototype.toString.call(rec.date) === '[object Date]' &&
      typeof (rec.date as Date).getTime === 'function' &&
      Number.isFinite((rec.date as Date).getTime())
    ) {
      accessory = (rec.date as Date).toISOString().slice(0, 10)
    }
  }

  return { tags, ...(accessory ? { accessory } : {}) }
}

function buildEmptyState(el: RaycastElement): TuffEmptyStateSpec | undefined {
  const title = asString(el.props.title, 256) ?? 'No Results'
  const description = asMultilineString(el.props.description, 1024)
  return (
    sanitizeEmptyStateSpec({
      kind: 'empty',
      title,
      ...(description ? { description } : {})
    }) ?? undefined
  )
}

function renderListRoot(root: RaycastElement, ctx: RenderContext): RaycastRenderResult {
  const items: TuffItem[] = []
  let emptyState: TuffEmptyStateSpec | undefined
  const showDetail = Boolean(root.props.isShowingDetail)
  const isLoading = Boolean(root.props.isLoading)
  const navigationTitle = asString(root.props.navigationTitle, 128)
  const searchBarPlaceholder = asString(root.props.searchBarPlaceholder, 128)
  const onSearchTextChange =
    typeof root.props.onSearchTextChange === 'function'
      ? (root.props.onSearchTextChange as (text: string) => void)
      : undefined

  const addListItem = (el: RaycastElement, section?: TuffItemSection): void => {
    if (items.length >= MAX_ITEMS) return
    ctx.itemSeq += 1
    const rawId = asString(el.props.id, 128) ?? asString(el.key, 128) ?? `item-${ctx.itemSeq}`
    const title = asString(el.props.title, 256) ?? rawId
    const subtitle = asString(el.props.subtitle, 512)
    const icon = resolveRaycastIcon(el.props.icon as RaycastImageLike, ctx.appearance)
    const { tags, accessory } = extractAccessories(el.props.accessories, ctx.appearance)
    const detail = el.props.detail
      ? extractItemDetail(el.props.detail as RaycastNode, ctx, 2)
      : undefined
    const actions = el.props.actions
      ? extractActionsFromPanel(el.props.actions as RaycastNode, ctx, 2)
      : []
    const keywords = Array.isArray(el.props.keywords)
      ? el.props.keywords.map((k) => asString(k, 48)).filter((k): k is string => Boolean(k))
      : undefined

    items.push(
      ctx.ui.item({
        id: `${ctx.extensionName}:${ctx.commandName}:${rawId}`,
        title,
        ...(subtitle ? { subtitle } : {}),
        ...(icon ? { icon } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(accessory ? { accessory } : {}),
        ...(detail ? { detail } : {}),
        ...(section ? { section } : {}),
        ...(actions.length > 0 ? { actions } : {}),
        meta: {
          pluginName: `raycast:${ctx.extensionName}`,
          featureId: ctx.commandName,
          ...(keywords && keywords.length > 0 ? { keywords } : {})
        }
      })
    )
  }

  const children = expandNode(root.props.children, ctx, 1)
  for (const child of children) {
    const tag = getElementTag(child)
    if (tag === RAYCAST_INTRINSIC.ListItem) {
      addListItem(child)
    } else if (tag === RAYCAST_INTRINSIC.ListSection) {
      ctx.sectionSeq += 1
      const sectionTitle = asString(child.props.title, 256) ?? `Section ${ctx.sectionSeq}`
      const sectionSubtitle = asString(child.props.subtitle, 512)
      const section =
        sanitizeItemSection({
          id: `sec-${ctx.sectionSeq}`,
          title: sectionTitle,
          ...(sectionSubtitle ? { subtitle: sectionSubtitle } : {}),
          priority: ctx.sectionSeq
        }) ?? undefined
      const sectionChildren = expandNode(child.props.children, ctx, 2)
      for (const sc of sectionChildren) {
        if (getElementTag(sc) === RAYCAST_INTRINSIC.ListItem) {
          addListItem(sc, section)
        }
      }
    } else if (tag === RAYCAST_INTRINSIC.ListEmptyView) {
      emptyState = buildEmptyState(child)
    }
  }

  const rootActions = root.props.actions
    ? extractActionsFromPanel(root.props.actions as RaycastNode, ctx, 1)
    : []

  const view = ctx.ui.list(items, {
    ...(showDetail ? { showDetail: true } : {}),
    ...(emptyState ? { emptyState } : {})
  })

  return {
    view,
    rootKind: 'list',
    ...(navigationTitle ? { navigationTitle } : {}),
    ...(searchBarPlaceholder ? { searchBarPlaceholder } : {}),
    isLoading,
    actions: rootActions,
    actionsById: ctx.actionsById,
    ...(onSearchTextChange ? { onSearchTextChange } : {}),
    diagnostics: ctx.diagnostics
  }
}

function clampGridColumns(raw: unknown): TuffDeclarativeGridColumns {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 4
  const rounded = Math.round(raw)
  if (rounded <= 3) return 3
  if (rounded === 4) return 4
  if (rounded === 5) return 5
  return 6
}

function normalizeGridAspectRatio(raw: unknown): '1:1' | '4:3' | '16:9' {
  if (raw === '4/3' || raw === '4:3' || raw === '3/2') return '4:3'
  if (raw === '16/9' || raw === '16:9' || raw === '22/9') return '16:9'
  return '1:1'
}

function renderGridRoot(root: RaycastElement, ctx: RenderContext): RaycastRenderResult {
  const items: TuffItem[] = []
  let emptyState: TuffEmptyStateSpec | undefined
  const columns = clampGridColumns(root.props.columns)
  const aspectRatio = normalizeGridAspectRatio(root.props.aspectRatio)
  const fit: 'contain' | 'cover' =
    root.props.fit === 'fill' || root.props.fit === 'cover' ? 'cover' : 'contain'
  const isLoading = Boolean(root.props.isLoading)
  const navigationTitle = asString(root.props.navigationTitle, 128)
  const searchBarPlaceholder = asString(root.props.searchBarPlaceholder, 128)
  const onSearchTextChange =
    typeof root.props.onSearchTextChange === 'function'
      ? (root.props.onSearchTextChange as (text: string) => void)
      : undefined

  const addGridItem = (el: RaycastElement, section?: TuffItemSection): void => {
    if (items.length >= MAX_ITEMS) return
    ctx.itemSeq += 1
    const rawId = asString(el.props.id, 128) ?? asString(el.key, 128) ?? `grid-${ctx.itemSeq}`
    const title = asString(el.props.title, 256) ?? rawId
    const subtitle = asString(el.props.subtitle, 512)

    let icon: ITuffIcon | undefined
    const rawContent = el.props.content
    if (
      rawContent &&
      typeof rawContent === 'object' &&
      !Array.isArray(rawContent) &&
      'color' in rawContent
    ) {
      const swatchColor = resolveRaycastColor(
        (rawContent as { color?: RaycastColorLike }).color,
        ctx.appearance
      )
      if (swatchColor) icon = ctx.ui.swatch(swatchColor)
    } else if (rawContent && typeof rawContent === 'object' && 'value' in rawContent) {
      icon = resolveRaycastIcon((rawContent as { value?: RaycastImageLike }).value, ctx.appearance)
    } else {
      icon = resolveRaycastIcon(rawContent as RaycastImageLike, ctx.appearance)
    }

    const actions = el.props.actions
      ? extractActionsFromPanel(el.props.actions as RaycastNode, ctx, 2)
      : []

    items.push(
      ctx.ui.item({
        id: `${ctx.extensionName}:${ctx.commandName}:${rawId}`,
        title,
        ...(subtitle ? { subtitle } : {}),
        ...(icon ? { icon } : {}),
        ...(section ? { section } : {}),
        ...(actions.length > 0 ? { actions } : {}),
        meta: {
          pluginName: `raycast:${ctx.extensionName}`,
          featureId: ctx.commandName
        }
      })
    )
  }

  const children = expandNode(root.props.children, ctx, 1)
  for (const child of children) {
    const tag = getElementTag(child)
    if (tag === RAYCAST_INTRINSIC.GridItem) {
      addGridItem(child)
    } else if (tag === RAYCAST_INTRINSIC.GridSection) {
      ctx.sectionSeq += 1
      const sectionTitle = asString(child.props.title, 256) ?? `Section ${ctx.sectionSeq}`
      const sectionSubtitle = asString(child.props.subtitle, 512)
      const section =
        sanitizeItemSection({
          id: `gsec-${ctx.sectionSeq}`,
          title: sectionTitle,
          ...(sectionSubtitle ? { subtitle: sectionSubtitle } : {}),
          priority: ctx.sectionSeq
        }) ?? undefined
      for (const sc of expandNode(child.props.children, ctx, 2)) {
        if (getElementTag(sc) === RAYCAST_INTRINSIC.GridItem) {
          addGridItem(sc, section)
        }
      }
    } else if (tag === RAYCAST_INTRINSIC.GridEmptyView) {
      emptyState = buildEmptyState(child)
    }
  }

  const view = ctx.ui.grid(items, {
    columns,
    aspectRatio,
    fit,
    ...(emptyState ? { emptyState } : {})
  })

  return {
    view,
    rootKind: 'grid',
    ...(navigationTitle ? { navigationTitle } : {}),
    ...(searchBarPlaceholder ? { searchBarPlaceholder } : {}),
    isLoading,
    actions: [],
    actionsById: ctx.actionsById,
    ...(onSearchTextChange ? { onSearchTextChange } : {}),
    diagnostics: ctx.diagnostics
  }
}

function renderDetailRoot(root: RaycastElement, ctx: RenderContext): RaycastRenderResult {
  const isLoading = Boolean(root.props.isLoading)
  const navigationTitle = asString(root.props.navigationTitle, 128) ?? ctx.commandName
  const detail = extractItemDetail(root, ctx, 0)
  const actions = root.props.actions
    ? extractActionsFromPanel(root.props.actions as RaycastNode, ctx, 1)
    : []

  const detailItem = ctx.ui.item({
    id: `${ctx.extensionName}:${ctx.commandName}:detail`,
    title: navigationTitle,
    kind: 'preview',
    ...(detail ? { detail } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    meta: {
      pluginName: `raycast:${ctx.extensionName}`,
      featureId: ctx.commandName
    }
  })

  const view = ctx.ui.list([detailItem], { showDetail: true })

  return {
    view,
    ...(detail ? { detail } : {}),
    rootKind: 'detail',
    navigationTitle,
    isLoading,
    actions,
    actionsById: ctx.actionsById,
    diagnostics: ctx.diagnostics
  }
}

function sanitizeFormFieldKey(raw: string, fallbackIndex: number): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 48)
  if (/^[a-zA-Z]/.test(cleaned)) return cleaned
  return `field_${fallbackIndex}`
}

function renderFormRoot(root: RaycastElement, ctx: RenderContext): RaycastRenderResult {
  const isLoading = Boolean(root.props.isLoading)
  const navigationTitle = asString(root.props.navigationTitle, 128) ?? ctx.commandName
  const actions = root.props.actions
    ? extractActionsFromPanel(root.props.actions as RaycastNode, ctx, 1)
    : []

  const fields: TuffFormField[] = []
  const initialValues: Record<string, string | number | boolean> = {}
  const seenKeys = new Set<string>()
  const descriptions: string[] = []

  const children = expandNode(root.props.children, ctx, 1)
  let idx = 0

  for (const child of children) {
    const tag = getElementTag(child)
    if (tag === RAYCAST_INTRINSIC.FormDescription) {
      const text = asString(child.props.text, 512)
      if (text) descriptions.push(text)
      continue
    }
    if (tag === RAYCAST_INTRINSIC.FormSeparator) continue

    idx += 1
    const rawId = asString(child.props.id, 48)
    if (!rawId) continue
    const key = sanitizeFormFieldKey(rawId, idx)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)

    const title = asString(child.props.title, 256) ?? rawId
    const placeholder = asString(child.props.placeholder, 256)
    const info = asString(child.props.info, 512)
    const label = asString(child.props.label, 256)

    if (tag === RAYCAST_INTRINSIC.FormTextField || tag === RAYCAST_INTRINSIC.FormDatePicker) {
      const defVal = asString(child.props.defaultValue ?? child.props.value, 1024)
      fields.push({
        key,
        type: 'text',
        title,
        ...(placeholder ? { placeholder } : {}),
        ...(info ? { description: info } : {}),
        ...(defVal !== undefined ? { default: defVal } : {})
      })
      if (defVal !== undefined) initialValues[key] = defVal
    } else if (tag === RAYCAST_INTRINSIC.FormPasswordField) {
      // Strictly never pre-populate non-empty defaults on secret fields (Tuff Form invariant)
      fields.push({
        key,
        type: 'secret',
        title,
        ...(placeholder ? { placeholder } : {}),
        ...(info ? { description: info } : {})
      })
    } else if (tag === RAYCAST_INTRINSIC.FormTextArea) {
      const defVal = asMultilineString(child.props.defaultValue ?? child.props.value, 8192)
      fields.push({
        key,
        type: 'textarea',
        title,
        ...(placeholder ? { placeholder } : {}),
        ...(info ? { description: info } : {}),
        ...(defVal !== undefined ? { default: defVal } : {})
      })
      if (defVal !== undefined) initialValues[key] = defVal
    } else if (tag === RAYCAST_INTRINSIC.FormCheckbox) {
      const defVal =
        typeof child.props.defaultValue === 'boolean'
          ? child.props.defaultValue
          : typeof child.props.value === 'boolean'
            ? child.props.value
            : false
      fields.push({
        key,
        type: 'boolean',
        title,
        ...(label ? { label } : {}),
        ...(info ? { description: info } : {}),
        default: defVal
      })
      initialValues[key] = defVal
    } else if (tag === RAYCAST_INTRINSIC.FormDropdown) {
      const options: TuffFormOption[] = []
      const seenValues = new Set<string>()
      const walkOptions = (nodes: RaycastElement[]): void => {
        for (const opt of nodes) {
          const optTag = getElementTag(opt)
          if (optTag === RAYCAST_INTRINSIC.FormDropdownSection) {
            walkOptions(expandNode(opt.props.children, ctx, 3))
          } else if (optTag === RAYCAST_INTRINSIC.FormDropdownItem) {
            const optVal = asString(opt.props.value, 256)
            const optLabel = asString(opt.props.title, 256)
            if (optVal && optLabel && !seenValues.has(optVal)) {
              seenValues.add(optVal)
              options.push({ value: optVal, label: optLabel })
            }
          }
        }
      }
      walkOptions(expandNode(child.props.children, ctx, 2))
      if (options.length === 0) continue

      const rawDef = asString(child.props.defaultValue ?? child.props.value, 256)
      const validDef = rawDef && seenValues.has(rawDef) ? rawDef : options[0]!.value
      fields.push({
        key,
        type: 'select',
        title,
        ...(info ? { description: info } : {}),
        options,
        default: validDef
      })
      initialValues[key] = validDef
    }
  }

  const submitAction = ctx.formSubmitActionId
    ? ctx.actionsById.get(ctx.formSubmitActionId)
    : undefined

  let formSpec: TuffFormSpec | null = null
  if (fields.length > 0) {
    const validated = validateFormSpec({
      kind: 'form',
      id: `${ctx.extensionName}:${ctx.commandName}:form`.slice(0, 128),
      title: navigationTitle,
      ...(descriptions.length > 0 ? { subtitle: descriptions.join(' · ').slice(0, 512) } : {}),
      ...(submitAction ? { submitLabel: submitAction.title.slice(0, 64) } : {}),
      fields,
      ...(Object.keys(initialValues).length > 0 ? { initialValues } : {})
    })
    if (validated.valid && validated.spec) {
      formSpec = validated.spec
    } else {
      ctx.diagnostics.push({
        severity: 'error',
        code: 'invalid-form-spec',
        message: validated.errors.join('; ')
      })
    }
  } else {
    ctx.diagnostics.push({
      severity: 'warning',
      code: 'empty-form',
      message: 'Raycast Form rendered without any supported form fields'
    })
  }

  return {
    view: formSpec,
    rootKind: 'form',
    navigationTitle,
    isLoading,
    actions,
    actionsById: ctx.actionsById,
    ...(ctx.formSubmitActionId ? { formSubmitActionId: ctx.formSubmitActionId } : {}),
    diagnostics: ctx.diagnostics
  }
}

/**
 * Compiles any Raycast UI element tree (`List`, `Grid`, `Detail`, `Form`) into Tuff's
 * strictly sanitized `TuffDeclarativeView` JSON IR plus a capability-guarded action table.
 */
export function renderRaycastNodeToTuffView(
  node: RaycastNode,
  options: {
    readonly extensionName: string
    readonly commandName: string
    readonly appearance?: 'light' | 'dark'
    readonly bridge: RaycastApiBridgeContext
    readonly navigation?: RaycastNavigationController
  }
): RaycastRenderResult {
  const ctx: RenderContext = {
    extensionName: options.extensionName,
    commandName: options.commandName,
    appearance: options.appearance ?? 'dark',
    bridge: options.bridge,
    navigation: options.navigation,
    ui: createDeclarativeUiHelpers({
      sourceId: `raycast:${options.extensionName}`,
      sourceName: options.extensionName,
      pluginName: `raycast:${options.extensionName}`,
      featureId: options.commandName
    }),
    actionsById: new Map(),
    diagnostics: [],
    nodeCount: 0,
    actionSeq: 0,
    sectionSeq: 0,
    itemSeq: 0
  }

  const expanded = expandNode(node, ctx, 0)
  const root = expanded[0]
  if (!root) {
    const emptyView: TuffDeclarativeView = ctx.ui.list([], {
      emptyState: {
        kind: 'empty',
        title: options.commandName,
        description: 'Command rendered no declarative content'
      }
    })
    return {
      view: emptyView,
      rootKind: 'empty',
      isLoading: false,
      actions: [],
      actionsById: ctx.actionsById,
      diagnostics: ctx.diagnostics
    }
  }

  const tag = getElementTag(root)
  if (tag === RAYCAST_INTRINSIC.List) return renderListRoot(root, ctx)
  if (tag === RAYCAST_INTRINSIC.Grid) return renderGridRoot(root, ctx)
  if (tag === RAYCAST_INTRINSIC.Detail) return renderDetailRoot(root, ctx)
  if (tag === RAYCAST_INTRINSIC.Form) return renderFormRoot(root, ctx)

  ctx.diagnostics.push({
    severity: 'warning',
    code: 'unsupported-root-component',
    message: `Unsupported Raycast root element "${String(tag ?? root.type)}"`
  })
  return {
    view: ctx.ui.list([], {
      emptyState: {
        kind: 'error',
        title: 'Unsupported Raycast View',
        description: `Root component "${String(tag ?? 'unknown')}" is not supported in Tuff declarative compat bridge`
      }
    }),
    rootKind: 'empty',
    isLoading: false,
    actions: [],
    actionsById: ctx.actionsById,
    diagnostics: ctx.diagnostics
  }
}
