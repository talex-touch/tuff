import type {
  RaycastAlertOptions,
  RaycastCapabilityPolicy,
  RaycastClipboardContent,
  RaycastClipboardHost,
  RaycastCompatCapability,
  RaycastComponent,
  RaycastElement,
  RaycastEnvironmentInfo,
  RaycastHudOptions,
  RaycastLocalStorageValue,
  RaycastNode,
  RaycastNotificationHost,
  RaycastOpenHost,
  RaycastStorageHost,
  RaycastToastHandle,
  RaycastToastOptions,
  RaycastToastStyle
} from './types'
import { validateExternalUrl } from '../../../utils/external-url-policy'
import { RaycastColor, RaycastIcon, RaycastImageMask } from './icon-and-color'
import {
  RAYCAST_ELEMENT_SYMBOL,
  RAYCAST_FRAGMENT_SYMBOL,
  RaycastCapabilityDeniedError,
  RaycastSecurityError
} from './types'

export const DEFAULT_MAX_STORAGE_ITEMS = 256
export const DEFAULT_MAX_STORAGE_VALUE_BYTES = 64 * 1024
export const DEFAULT_MAX_STORAGE_TOTAL_BYTES = 2 * 1024 * 1024

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const MAX_HOOK_SLOTS = 64
const MAX_STATE_UPDATES_PER_CYCLE = 16

export const RAYCAST_INTRINSIC = Object.freeze({
  List: 'Raycast.List',
  ListSection: 'Raycast.List.Section',
  ListItem: 'Raycast.List.Item',
  ListItemDetail: 'Raycast.List.Item.Detail',
  ListItemDetailMetadata: 'Raycast.List.Item.Detail.Metadata',
  ListItemDetailMetadataLabel: 'Raycast.List.Item.Detail.Metadata.Label',
  ListItemDetailMetadataLink: 'Raycast.List.Item.Detail.Metadata.Link',
  ListItemDetailMetadataTagList: 'Raycast.List.Item.Detail.Metadata.TagList',
  ListItemDetailMetadataTagListItem: 'Raycast.List.Item.Detail.Metadata.TagList.Item',
  ListItemDetailMetadataSeparator: 'Raycast.List.Item.Detail.Metadata.Separator',
  ListEmptyView: 'Raycast.List.EmptyView',
  ListDropdown: 'Raycast.List.Dropdown',
  ListDropdownSection: 'Raycast.List.Dropdown.Section',
  ListDropdownItem: 'Raycast.List.Dropdown.Item',

  Grid: 'Raycast.Grid',
  GridSection: 'Raycast.Grid.Section',
  GridItem: 'Raycast.Grid.Item',
  GridEmptyView: 'Raycast.Grid.EmptyView',
  GridDropdown: 'Raycast.Grid.Dropdown',
  GridDropdownSection: 'Raycast.Grid.Dropdown.Section',
  GridDropdownItem: 'Raycast.Grid.Dropdown.Item',

  Detail: 'Raycast.Detail',
  DetailMetadata: 'Raycast.Detail.Metadata',
  DetailMetadataLabel: 'Raycast.Detail.Metadata.Label',
  DetailMetadataLink: 'Raycast.Detail.Metadata.Link',
  DetailMetadataTagList: 'Raycast.Detail.Metadata.TagList',
  DetailMetadataTagListItem: 'Raycast.Detail.Metadata.TagList.Item',
  DetailMetadataSeparator: 'Raycast.Detail.Metadata.Separator',

  Form: 'Raycast.Form',
  FormTextField: 'Raycast.Form.TextField',
  FormPasswordField: 'Raycast.Form.PasswordField',
  FormTextArea: 'Raycast.Form.TextArea',
  FormCheckbox: 'Raycast.Form.Checkbox',
  FormDropdown: 'Raycast.Form.Dropdown',
  FormDropdownSection: 'Raycast.Form.Dropdown.Section',
  FormDropdownItem: 'Raycast.Form.Dropdown.Item',
  FormDatePicker: 'Raycast.Form.DatePicker',
  FormDescription: 'Raycast.Form.Description',
  FormSeparator: 'Raycast.Form.Separator',

  ActionPanel: 'Raycast.ActionPanel',
  ActionPanelSection: 'Raycast.ActionPanel.Section',
  ActionPanelSubmenu: 'Raycast.ActionPanel.Submenu',
  Action: 'Raycast.Action',
  ActionCopyToClipboard: 'Raycast.Action.CopyToClipboard',
  ActionOpenInBrowser: 'Raycast.Action.OpenInBrowser',
  ActionPaste: 'Raycast.Action.Paste',
  ActionPush: 'Raycast.Action.Push',
  ActionSubmitForm: 'Raycast.Action.SubmitForm',
  ActionOpen: 'Raycast.Action.Open',
  ActionShowInFinder: 'Raycast.Action.ShowInFinder',
  ActionTrash: 'Raycast.Action.Trash'
} as const)

export function isRaycastElement(value: unknown): value is RaycastElement {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as { $$typeof?: unknown }).$$typeof === RAYCAST_ELEMENT_SYMBOL
  )
}

export function createRaycastElement<P extends Record<string, unknown> = Record<string, unknown>>(
  type: string | typeof RAYCAST_FRAGMENT_SYMBOL | RaycastComponent<P>,
  rawProps: (P & { key?: string | number | null; children?: RaycastNode }) | null | undefined,
  ...restChildren: RaycastNode[]
): RaycastElement<P> {
  const propsObj: Record<string, unknown> = {}
  let key: string | number | null | undefined

  if (rawProps && typeof rawProps === 'object') {
    for (const [propKey, propVal] of Object.entries(rawProps)) {
      if (FORBIDDEN_KEYS.has(propKey)) continue
      if (propKey === 'key') {
        if (typeof propVal === 'string' || typeof propVal === 'number' || propVal === null) {
          key = propVal
        }
        continue
      }
      propsObj[propKey] = propVal
    }
  }

  if (restChildren.length === 1) {
    propsObj.children = restChildren[0]
  } else if (restChildren.length > 1) {
    propsObj.children = restChildren
  }

  return Object.freeze({
    $$typeof: RAYCAST_ELEMENT_SYMBOL,
    type,
    props: Object.freeze(propsObj) as Readonly<P & { readonly children?: RaycastNode }>,
    ...(key !== undefined ? { key } : {})
  })
}

export const RaycastFragment = RAYCAST_FRAGMENT_SYMBOL

function makeIntrinsicComponent(tag: string): RaycastComponent<Record<string, unknown>> {
  const component = (props: Record<string, unknown> = {}): RaycastElement =>
    createRaycastElement(tag, props)
  Object.defineProperty(component, 'displayName', { value: tag })
  Object.defineProperty(component, '__raycastIntrinsic', { value: tag })
  return component
}

// Build composite `@raycast/api` component namespaces
const MetadataTagListItem = makeIntrinsicComponent(RAYCAST_INTRINSIC.DetailMetadataTagListItem)
const MetadataTagList = Object.assign(
  makeIntrinsicComponent(RAYCAST_INTRINSIC.DetailMetadataTagList),
  { Item: MetadataTagListItem }
)

const DetailMetadata = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.DetailMetadata), {
  Label: makeIntrinsicComponent(RAYCAST_INTRINSIC.DetailMetadataLabel),
  Link: makeIntrinsicComponent(RAYCAST_INTRINSIC.DetailMetadataLink),
  TagList: MetadataTagList,
  Separator: makeIntrinsicComponent(RAYCAST_INTRINSIC.DetailMetadataSeparator)
})

const ListItemDetailMetadataTagList = Object.assign(
  makeIntrinsicComponent(RAYCAST_INTRINSIC.ListItemDetailMetadataTagList),
  { Item: makeIntrinsicComponent(RAYCAST_INTRINSIC.ListItemDetailMetadataTagListItem) }
)

const ListItemDetailMetadata = Object.assign(
  makeIntrinsicComponent(RAYCAST_INTRINSIC.ListItemDetailMetadata),
  {
    Label: makeIntrinsicComponent(RAYCAST_INTRINSIC.ListItemDetailMetadataLabel),
    Link: makeIntrinsicComponent(RAYCAST_INTRINSIC.ListItemDetailMetadataLink),
    TagList: ListItemDetailMetadataTagList,
    Separator: makeIntrinsicComponent(RAYCAST_INTRINSIC.ListItemDetailMetadataSeparator)
  }
)

const ListItemDetail = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.ListItemDetail), {
  Metadata: ListItemDetailMetadata
})

const ListItem = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.ListItem), {
  Detail: ListItemDetail
})

const ListDropdown = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.ListDropdown), {
  Section: makeIntrinsicComponent(RAYCAST_INTRINSIC.ListDropdownSection),
  Item: makeIntrinsicComponent(RAYCAST_INTRINSIC.ListDropdownItem)
})

export const List = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.List), {
  Section: makeIntrinsicComponent(RAYCAST_INTRINSIC.ListSection),
  Item: ListItem,
  EmptyView: makeIntrinsicComponent(RAYCAST_INTRINSIC.ListEmptyView),
  Dropdown: ListDropdown
})

const GridDropdown = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.GridDropdown), {
  Section: makeIntrinsicComponent(RAYCAST_INTRINSIC.GridDropdownSection),
  Item: makeIntrinsicComponent(RAYCAST_INTRINSIC.GridDropdownItem)
})

export const Grid = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.Grid), {
  Section: makeIntrinsicComponent(RAYCAST_INTRINSIC.GridSection),
  Item: makeIntrinsicComponent(RAYCAST_INTRINSIC.GridItem),
  EmptyView: makeIntrinsicComponent(RAYCAST_INTRINSIC.GridEmptyView),
  Dropdown: GridDropdown,
  Inset: Object.freeze({ Zero: 'zero', Small: 'small', Medium: 'medium', Large: 'large' }),
  Fit: Object.freeze({ Contain: 'contain', Fill: 'cover' })
})

export const Detail = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.Detail), {
  Metadata: DetailMetadata
})

const FormDropdown = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.FormDropdown), {
  Section: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormDropdownSection),
  Item: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormDropdownItem)
})

export const Form = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.Form), {
  TextField: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormTextField),
  PasswordField: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormPasswordField),
  TextArea: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormTextArea),
  Checkbox: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormCheckbox),
  Dropdown: FormDropdown,
  DatePicker: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormDatePicker),
  Description: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormDescription),
  Separator: makeIntrinsicComponent(RAYCAST_INTRINSIC.FormSeparator)
})

export const ActionPanel = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionPanel), {
  Section: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionPanelSection),
  Submenu: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionPanelSubmenu)
})

export const Action = Object.assign(makeIntrinsicComponent(RAYCAST_INTRINSIC.Action), {
  Style: Object.freeze({ Regular: 'regular', Destructive: 'destructive' }),
  CopyToClipboard: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionCopyToClipboard),
  OpenInBrowser: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionOpenInBrowser),
  Paste: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionPaste),
  Push: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionPush),
  SubmitForm: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionSubmitForm),
  Open: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionOpen),
  ShowInFinder: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionShowInFinder),
  Trash: makeIntrinsicComponent(RAYCAST_INTRINSIC.ActionTrash)
})

export const Toast = Object.freeze({
  Style: Object.freeze({
    Success: 'SUCCESS' as RaycastToastStyle,
    Failure: 'FAILURE' as RaycastToastStyle,
    Animated: 'ANIMATED' as RaycastToastStyle
  })
})

export const Alert = Object.freeze({
  ActionStyle: Object.freeze({
    Default: 'default' as const,
    Destructive: 'destructive' as const,
    Cancel: 'cancel' as const
  })
})

export const LaunchType = Object.freeze({
  UserInitiated: 'userInitiated' as const,
  Background: 'background' as const
})

export const PopToRootType = Object.freeze({
  Default: 'default' as const,
  Immediate: 'immediate' as const,
  Suspended: 'suspended' as const
})

export const Keyboard = Object.freeze({
  Shortcut: Object.freeze({
    Common: Object.freeze({
      Copy: Object.freeze({ modifiers: ['cmd'] as const, key: 'c' }),
      CopyName: Object.freeze({ modifiers: ['cmd', 'shift'] as const, key: '.' }),
      CopyPath: Object.freeze({ modifiers: ['cmd', 'shift'] as const, key: 'c' }),
      Edit: Object.freeze({ modifiers: ['cmd'] as const, key: 'e' }),
      New: Object.freeze({ modifiers: ['cmd'] as const, key: 'n' }),
      Open: Object.freeze({ modifiers: ['cmd'] as const, key: 'o' }),
      OpenWith: Object.freeze({ modifiers: ['cmd', 'shift'] as const, key: 'o' }),
      Pin: Object.freeze({ modifiers: ['cmd', 'shift'] as const, key: 'p' }),
      Refresh: Object.freeze({ modifiers: ['cmd'] as const, key: 'r' }),
      Remove: Object.freeze({ modifiers: ['ctrl'] as const, key: 'x' }),
      RemoveAll: Object.freeze({ modifiers: ['ctrl', 'shift'] as const, key: 'x' })
    })
  })
})

export const Image = Object.freeze({
  Mask: RaycastImageMask
})

export interface RaycastNavigationController {
  push: (target: RaycastNode) => void
  pop: () => void
}

export interface RaycastBridgeRuntimeOptions {
  readonly environment: RaycastEnvironmentInfo
  readonly policy: RaycastCapabilityPolicy
  readonly preferences?: Readonly<Record<string, string | number | boolean>>
  readonly clipboard?: RaycastClipboardHost
  readonly storage?: RaycastStorageHost
  readonly notifications?: RaycastNotificationHost
  readonly openHost?: RaycastOpenHost
  readonly navigation?: RaycastNavigationController
}

export interface RaycastRecordedToast {
  readonly style: RaycastToastStyle
  readonly title: string
  readonly message?: string
  readonly hidden: boolean
}

export interface RaycastRecordedHud {
  readonly title: string
  readonly options?: RaycastHudOptions
}

export interface RaycastApiBridgeSurface {
  readonly List: typeof List
  readonly Grid: typeof Grid
  readonly Detail: typeof Detail
  readonly Form: typeof Form
  readonly ActionPanel: typeof ActionPanel
  readonly Action: typeof Action
  readonly Icon: typeof RaycastIcon
  readonly Color: typeof RaycastColor
  readonly Image: typeof Image
  readonly Toast: typeof Toast
  readonly Alert: typeof Alert
  readonly Keyboard: typeof Keyboard
  readonly LaunchType: typeof LaunchType
  readonly PopToRootType: typeof PopToRootType
  readonly environment: Readonly<RaycastEnvironmentInfo>
  readonly Clipboard: {
    readonly copy: (content: string | RaycastClipboardContent) => Promise<void>
    readonly paste: (content: string | RaycastClipboardContent) => Promise<void>
    readonly readText: () => Promise<string | undefined>
    readonly clear: () => Promise<void>
  }
  readonly LocalStorage: {
    readonly getItem: <T extends RaycastLocalStorageValue = RaycastLocalStorageValue>(
      key: string
    ) => Promise<T | undefined>
    readonly setItem: (key: string, value: RaycastLocalStorageValue) => Promise<void>
    readonly removeItem: (key: string) => Promise<void>
    readonly allItems: () => Promise<Record<string, RaycastLocalStorageValue>>
    readonly clear: () => Promise<void>
  }
  readonly getPreferenceValues: <
    T extends Record<string, unknown> = Record<string, string | number | boolean>
  >() => Readonly<T>
  readonly showToast: (
    optionsOrStyle: RaycastToastOptions | RaycastToastStyle,
    title?: string,
    message?: string
  ) => Promise<RaycastToastHandle>
  readonly showHUD: (title: string, options?: RaycastHudOptions) => Promise<void>
  readonly open: (target: string, application?: string) => Promise<void>
  readonly confirmAlert: (options: RaycastAlertOptions) => Promise<boolean>
  readonly useNavigation: () => RaycastNavigationController
}

export interface RaycastApiBridgeContext {
  readonly api: RaycastApiBridgeSurface
  readonly getToasts: () => readonly RaycastRecordedToast[]
  readonly getHuds: () => readonly RaycastRecordedHud[]
  readonly assertCapability: (capability: RaycastCompatCapability, detail?: string) => void
}

function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

function validateStorageKey(key: unknown): string {
  if (typeof key !== 'string') {
    throw new RaycastSecurityError('INVALID_STORAGE_KEY', 'LocalStorage key must be a string')
  }
  const trimmed = key.trim()
  if (!trimmed || trimmed.length > 128 || trimmed.includes('\0') || FORBIDDEN_KEYS.has(trimmed)) {
    throw new RaycastSecurityError('INVALID_STORAGE_KEY', `Invalid LocalStorage key "${trimmed}"`)
  }
  return trimmed
}

function validateStorageValue(value: unknown, maxBytes: number): RaycastLocalStorageValue {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RaycastSecurityError('INVALID_STORAGE_VALUE', 'LocalStorage number must be finite')
    }
    return value
  }
  if (typeof value === 'string') {
    if (utf8Bytes(value) > maxBytes) {
      throw new RaycastSecurityError(
        'STORAGE_VALUE_TOO_LARGE',
        `LocalStorage value exceeds ${maxBytes} byte limit`
      )
    }
    return value
  }
  throw new RaycastSecurityError(
    'INVALID_STORAGE_VALUE',
    'LocalStorage value must be string, finite number, or boolean'
  )
}

/**
 * Creates a strictly namespaced, bounded in-memory `RaycastStorageHost` suitable for
 * isolated execution or tests without touching host filesystems or OS keychains.
 */
export function createMemoryRaycastStorageHost(
  initialEntries: Readonly<Record<string, RaycastLocalStorageValue>> = {}
): RaycastStorageHost {
  const store = new Map<string, RaycastLocalStorageValue>()
  for (const [k, v] of Object.entries(initialEntries)) {
    if (!FORBIDDEN_KEYS.has(k)) store.set(k, v)
  }
  return {
    getItem(key: string) {
      return store.get(key)
    },
    setItem(key: string, value: RaycastLocalStorageValue) {
      store.set(key, value)
    },
    removeItem(key: string) {
      store.delete(key)
    },
    allItems() {
      const out: Record<string, RaycastLocalStorageValue> = {}
      for (const [k, v] of store.entries()) out[k] = v
      return out
    },
    clear() {
      store.clear()
    }
  }
}

/**
 * Builds the fail-closed `@raycast/api` bridge bound to a single extension invocation,
 * enforcing Tuff's capability policy, URL allowlist, storage bounds, and zero host credential access.
 */
export function createRaycastApiBridge(
  options: RaycastBridgeRuntimeOptions
): RaycastApiBridgeContext {
  const { environment, policy } = options
  const extName = environment.extensionName
  const maxStorageItems = policy.maxStorageItems ?? DEFAULT_MAX_STORAGE_ITEMS
  const maxStorageValueBytes = policy.maxStorageValueBytes ?? DEFAULT_MAX_STORAGE_VALUE_BYTES
  const maxStorageTotalBytes = policy.maxStorageTotalBytes ?? DEFAULT_MAX_STORAGE_TOTAL_BYTES
  const storagePrefix = `raycast:${extName}:`

  const recordedToasts: RaycastRecordedToast[] = []
  const recordedHuds: RaycastRecordedHud[] = []

  const frozenEnv: Readonly<RaycastEnvironmentInfo> = Object.freeze({ ...environment })

  // Shallow frozen preference snapshot containing ONLY extension/command preferences
  const safePrefs: Record<string, string | number | boolean> = {}
  if (options.preferences) {
    for (const [key, value] of Object.entries(options.preferences)) {
      if (FORBIDDEN_KEYS.has(key)) continue
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        safePrefs[key] = value
      }
    }
  }
  const frozenPreferences = Object.freeze(safePrefs)

  const assertCapability = (capability: RaycastCompatCapability, detail?: string): void => {
    if (!policy.granted.has(capability)) {
      throw new RaycastCapabilityDeniedError(extName, capability, detail)
    }
  }

  const normalizeClipboardPayload = (
    content: string | RaycastClipboardContent
  ): string | RaycastClipboardContent => {
    if (typeof content === 'string') {
      if (utf8Bytes(content) > 512 * 1024) {
        throw new RaycastSecurityError(
          'CLIPBOARD_PAYLOAD_TOO_LARGE',
          'Clipboard payload exceeds 512 KiB limit'
        )
      }
      return content
    }
    if (!content || typeof content !== 'object') {
      throw new RaycastSecurityError('INVALID_CLIPBOARD_PAYLOAD', 'Invalid clipboard payload')
    }
    if (content.file !== undefined) {
      throw new RaycastSecurityError(
        'CLIPBOARD_FILE_BLOCKED',
        'Copying arbitrary host file paths to clipboard is blocked by Tuff sandbox policy'
      )
    }
    const text = typeof content.text === 'string' ? content.text : undefined
    const html = typeof content.html === 'string' ? content.html : undefined
    if (text && utf8Bytes(text) > 512 * 1024) {
      throw new RaycastSecurityError(
        'CLIPBOARD_PAYLOAD_TOO_LARGE',
        'Clipboard text exceeds 512 KiB limit'
      )
    }
    if (html && utf8Bytes(html) > 512 * 1024) {
      throw new RaycastSecurityError(
        'CLIPBOARD_PAYLOAD_TOO_LARGE',
        'Clipboard html exceeds 512 KiB limit'
      )
    }
    return { ...(text !== undefined ? { text } : {}), ...(html !== undefined ? { html } : {}) }
  }

  const Clipboard: RaycastApiBridgeSurface['Clipboard'] = Object.freeze({
    async copy(content: string | RaycastClipboardContent): Promise<void> {
      assertCapability('clipboard.write', 'Clipboard.copy')
      if (!options.clipboard) {
        throw new RaycastSecurityError(
          'CLIPBOARD_HOST_UNAVAILABLE',
          'Clipboard host is unavailable'
        )
      }
      await options.clipboard.copy(normalizeClipboardPayload(content))
    },

    async paste(content: string | RaycastClipboardContent): Promise<void> {
      assertCapability('clipboard.write', 'Clipboard.paste')
      if (!options.clipboard?.paste) {
        throw new RaycastSecurityError(
          'CLIPBOARD_PASTE_UNAVAILABLE',
          'Clipboard paste host is unavailable'
        )
      }
      await options.clipboard.paste(normalizeClipboardPayload(content))
    },

    async readText(): Promise<string | undefined> {
      assertCapability('clipboard.read', 'Clipboard.readText')
      if (!options.clipboard) {
        throw new RaycastSecurityError(
          'CLIPBOARD_HOST_UNAVAILABLE',
          'Clipboard host is unavailable'
        )
      }
      return await options.clipboard.readText()
    },

    async clear(): Promise<void> {
      assertCapability('clipboard.write', 'Clipboard.clear')
      if (!options.clipboard?.clear) {
        throw new RaycastSecurityError(
          'CLIPBOARD_CLEAR_UNAVAILABLE',
          'Clipboard clear host is unavailable'
        )
      }
      await options.clipboard.clear()
    }
  })

  const LocalStorage: RaycastApiBridgeSurface['LocalStorage'] = Object.freeze({
    async getItem<T extends RaycastLocalStorageValue = RaycastLocalStorageValue>(
      key: string
    ): Promise<T | undefined> {
      assertCapability('storage', 'LocalStorage.getItem')
      if (!options.storage) {
        throw new RaycastSecurityError('STORAGE_HOST_UNAVAILABLE', 'Storage host is unavailable')
      }
      const cleanKey = validateStorageKey(key)
      return (await options.storage.getItem(`${storagePrefix}${cleanKey}`)) as T | undefined
    },

    async setItem(key: string, value: RaycastLocalStorageValue): Promise<void> {
      assertCapability('storage', 'LocalStorage.setItem')
      if (!options.storage) {
        throw new RaycastSecurityError('STORAGE_HOST_UNAVAILABLE', 'Storage host is unavailable')
      }
      const cleanKey = validateStorageKey(key)
      const cleanValue = validateStorageValue(value, maxStorageValueBytes)
      const scopedKey = `${storagePrefix}${cleanKey}`

      const currentAll = await options.storage.allItems()
      let scopedCount = 0
      let totalBytes = 0
      let alreadyExists = false
      for (const [k, v] of Object.entries(currentAll)) {
        if (!k.startsWith(storagePrefix)) continue
        scopedCount += 1
        if (k === scopedKey) {
          alreadyExists = true
        } else {
          totalBytes += utf8Bytes(k) + utf8Bytes(String(v))
        }
      }
      if (!alreadyExists && scopedCount >= maxStorageItems) {
        throw new RaycastSecurityError(
          'STORAGE_QUOTA_EXCEEDED',
          `Extension LocalStorage reached ${maxStorageItems} item limit`
        )
      }
      totalBytes += utf8Bytes(scopedKey) + utf8Bytes(String(cleanValue))
      if (totalBytes > maxStorageTotalBytes) {
        throw new RaycastSecurityError(
          'STORAGE_QUOTA_EXCEEDED',
          `Extension LocalStorage exceeded ${maxStorageTotalBytes} byte quota`
        )
      }
      await options.storage.setItem(scopedKey, cleanValue)
    },

    async removeItem(key: string): Promise<void> {
      assertCapability('storage', 'LocalStorage.removeItem')
      if (!options.storage) {
        throw new RaycastSecurityError('STORAGE_HOST_UNAVAILABLE', 'Storage host is unavailable')
      }
      const cleanKey = validateStorageKey(key)
      await options.storage.removeItem(`${storagePrefix}${cleanKey}`)
    },

    async allItems(): Promise<Record<string, RaycastLocalStorageValue>> {
      assertCapability('storage', 'LocalStorage.allItems')
      if (!options.storage) {
        throw new RaycastSecurityError('STORAGE_HOST_UNAVAILABLE', 'Storage host is unavailable')
      }
      const raw = await options.storage.allItems()
      const scoped: Record<string, RaycastLocalStorageValue> = {}
      for (const [k, v] of Object.entries(raw)) {
        if (!k.startsWith(storagePrefix)) continue
        const unprefixed = k.slice(storagePrefix.length)
        if (!FORBIDDEN_KEYS.has(unprefixed)) {
          scoped[unprefixed] = v
        }
      }
      return scoped
    },

    async clear(): Promise<void> {
      assertCapability('storage', 'LocalStorage.clear')
      if (!options.storage) {
        throw new RaycastSecurityError('STORAGE_HOST_UNAVAILABLE', 'Storage host is unavailable')
      }
      const raw = await options.storage.allItems()
      for (const key of Object.keys(raw)) {
        if (key.startsWith(storagePrefix)) {
          await options.storage.removeItem(key)
        }
      }
    }
  })

  const getPreferenceValues = <
    T extends Record<string, unknown> = Record<string, string | number | boolean>
  >(): Readonly<T> => {
    assertCapability('preferences.read', 'getPreferenceValues')
    return frozenPreferences as unknown as Readonly<T>
  }

  const showToast = async (
    optionsOrStyle: RaycastToastOptions | RaycastToastStyle,
    title?: string,
    message?: string
  ): Promise<RaycastToastHandle> => {
    assertCapability('notifications', 'showToast')
    let normalized: RaycastToastOptions
    if (typeof optionsOrStyle === 'string') {
      normalized = {
        style: optionsOrStyle,
        title: String(title ?? '').slice(0, 256),
        ...(message !== undefined ? { message: String(message).slice(0, 1024) } : {})
      }
    } else {
      normalized = {
        style: optionsOrStyle?.style ?? Toast.Style.Success,
        title: String(optionsOrStyle?.title ?? '').slice(0, 256),
        ...(optionsOrStyle?.message !== undefined
          ? { message: String(optionsOrStyle.message).slice(0, 1024) }
          : {}),
        ...(optionsOrStyle?.primaryAction ? { primaryAction: optionsOrStyle.primaryAction } : {})
      }
    }

    const record: {
      style: RaycastToastStyle
      title: string
      message?: string
      hidden: boolean
    } = {
      style: normalized.style ?? Toast.Style.Success,
      title: normalized.title,
      ...(normalized.message !== undefined ? { message: normalized.message } : {}),
      hidden: false
    }
    recordedToasts.push(record)
    await options.notifications?.showToast(normalized)

    return {
      get style() {
        return record.style
      },
      set style(next: RaycastToastStyle) {
        record.style = next
      },
      get title() {
        return record.title
      },
      set title(next: string) {
        record.title = String(next ?? '').slice(0, 256)
      },
      get message() {
        return record.message
      },
      set message(next: string | undefined) {
        record.message = next === undefined ? undefined : String(next).slice(0, 1024)
      },
      async hide() {
        record.hidden = true
      }
    }
  }

  const showHUD = async (title: string, hudOptions?: RaycastHudOptions): Promise<void> => {
    assertCapability('notifications', 'showHUD')
    const cleanTitle = String(title ?? '')
      .trim()
      .slice(0, 256)
    recordedHuds.push({ title: cleanTitle, ...(hudOptions ? { options: hudOptions } : {}) })
    await options.notifications?.showHUD(cleanTitle, hudOptions)
  }

  const open = async (target: string, application?: string): Promise<void> => {
    assertCapability('open.url', 'open')
    const decision = validateExternalUrl(target)
    if (!decision.allowed) {
      throw new RaycastSecurityError(
        'RAYCAST_OPEN_URL_BLOCKED',
        `Blocked unsafe open() target (${decision.reason}${decision.protocol ? `:${decision.protocol}` : ''})`
      )
    }
    if (application !== undefined) {
      const cleanApp = String(application).trim()
      if (!/^[a-zA-Z0-9 ._-]{1,64}$/.test(cleanApp)) {
        throw new RaycastSecurityError(
          'RAYCAST_OPEN_APPLICATION_BLOCKED',
          'Invalid target application identifier'
        )
      }
    }
    if (!options.openHost) {
      throw new RaycastSecurityError('OPEN_HOST_UNAVAILABLE', 'External URL host is unavailable')
    }
    await options.openHost.openUrl(decision.url, application)
  }

  const confirmAlert = async (alertOptions: RaycastAlertOptions): Promise<boolean> => {
    assertCapability('notifications', 'confirmAlert')
    if (!options.notifications?.confirmAlert) {
      // Fail-closed: without explicit user confirmation host, never auto-approve destructive alerts
      return false
    }
    const accepted = Boolean(await options.notifications.confirmAlert(alertOptions))
    if (accepted && alertOptions.primaryAction?.onAction) {
      await alertOptions.primaryAction.onAction()
    } else if (!accepted && alertOptions.dismissAction?.onAction) {
      await alertOptions.dismissAction.onAction()
    }
    return accepted
  }

  const useNavigation = (): RaycastNavigationController => {
    if (!options.navigation) {
      return {
        push() {
          throw new RaycastSecurityError(
            'NAVIGATION_UNAVAILABLE',
            'Navigation stack is unavailable outside a view session'
          )
        },
        pop() {
          throw new RaycastSecurityError(
            'NAVIGATION_UNAVAILABLE',
            'Navigation stack is unavailable outside a view session'
          )
        }
      }
    }
    return options.navigation
  }

  const api: RaycastApiBridgeSurface = Object.freeze({
    List,
    Grid,
    Detail,
    Form,
    ActionPanel,
    Action,
    Icon: RaycastIcon,
    Color: RaycastColor,
    Image,
    Toast,
    Alert,
    Keyboard,
    LaunchType,
    PopToRootType,
    environment: frozenEnv,
    Clipboard,
    LocalStorage,
    getPreferenceValues,
    showToast,
    showHUD,
    open,
    confirmAlert,
    useNavigation
  })

  return {
    api,
    getToasts: () => recordedToasts.map((item) => ({ ...item })),
    getHuds: () => recordedHuds.map((item) => ({ ...item })),
    assertCapability
  }
}

/**
 * Lightweight, deterministic hook runtime so functional Raycast components using
 * `useState`, `useMemo`, `useCallback`, `useRef`, `useEffect`, or `useReducer`
 * work safely inside the sandbox without ReactDOM.
 */
export interface MiniReactHookRuntime {
  readonly reactShim: {
    readonly createElement: typeof createRaycastElement
    readonly Fragment: typeof RaycastFragment
    readonly useState: <T>(initial: T | (() => T)) => [T, (next: T | ((prev: T) => T)) => void]
    readonly useReducer: <S, A>(
      reducer: (state: S, action: A) => S,
      initialState: S
    ) => [S, (action: A) => void]
    readonly useMemo: <T>(factory: () => T, deps?: readonly unknown[]) => T
    readonly useCallback: <T extends Function>(fn: T, deps?: readonly unknown[]) => T
    readonly useRef: <T>(initial: T) => { current: T }
    readonly useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => void
  }
  readonly jsxRuntimeShim: {
    readonly Fragment: typeof RaycastFragment
    readonly jsx: (
      type: string | typeof RAYCAST_FRAGMENT_SYMBOL | RaycastComponent,
      props: Record<string, unknown>,
      key?: string | number | null
    ) => RaycastElement
    readonly jsxs: (
      type: string | typeof RAYCAST_FRAGMENT_SYMBOL | RaycastComponent,
      props: Record<string, unknown>,
      key?: string | number | null
    ) => RaycastElement
  }
  beginRender: () => void
  flushEffects: () => void
  consumeDirty: () => boolean
  dispose: () => void
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined
): boolean {
  if (!prev || !next) return true
  if (prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true
  }
  return false
}

export function createMiniReactHookRuntime(onStateChange?: () => void): MiniReactHookRuntime {
  const slots: unknown[] = []
  const pendingEffects: Array<{
    slotIndex: number
    effect: () => void | (() => void)
    deps: readonly unknown[] | undefined
  }> = []
  const effectCleanups = new Map<number, () => void>()
  let cursor = 0
  let dirty = false
  let updatesInCycle = 0

  const assertSlotLimit = (): number => {
    if (cursor >= MAX_HOOK_SLOTS) {
      throw new RaycastSecurityError(
        'HOOK_LIMIT_EXCEEDED',
        `Component exceeded maximum of ${MAX_HOOK_SLOTS} hook slots`
      )
    }
    const idx = cursor
    cursor += 1
    return idx
  }

  const useState = <T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => {
    const idx = assertSlotLimit()
    if (idx >= slots.length) {
      slots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial
    }
    const setState = (next: T | ((prev: T) => T)): void => {
      updatesInCycle += 1
      if (updatesInCycle > MAX_STATE_UPDATES_PER_CYCLE) {
        throw new RaycastSecurityError(
          'INFINITE_STATE_LOOP',
          'Raycast component exceeded maximum state updates in a single render cycle'
        )
      }
      const prev = slots[idx] as T
      const computed = typeof next === 'function' ? (next as (p: T) => T)(prev) : next
      if (!Object.is(prev, computed)) {
        slots[idx] = computed
        dirty = true
        onStateChange?.()
      }
    }
    return [slots[idx] as T, setState]
  }

  const useReducer = <S, A>(
    reducer: (state: S, action: A) => S,
    initialState: S
  ): [S, (action: A) => void] => {
    const [state, setState] = useState(initialState)
    const dispatch = (action: A): void => {
      setState((prev) => reducer(prev, action))
    }
    return [state, dispatch]
  }

  const useMemo = <T>(factory: () => T, deps?: readonly unknown[]): T => {
    const idx = assertSlotLimit()
    const existing = slots[idx] as { value: T; deps?: readonly unknown[] } | undefined
    if (!existing || depsChanged(existing.deps, deps)) {
      const value = factory()
      slots[idx] = { value, deps }
      return value
    }
    return existing.value
  }

  const useCallback = <T extends Function>(fn: T, deps?: readonly unknown[]): T => {
    return useMemo(() => fn, deps)
  }

  const useRef = <T>(initial: T): { current: T } => {
    const idx = assertSlotLimit()
    if (idx >= slots.length) {
      slots[idx] = { current: initial }
    }
    return slots[idx] as { current: T }
  }

  const useEffect = (effect: () => void | (() => void), deps?: readonly unknown[]): void => {
    const idx = assertSlotLimit()
    const existing = slots[idx] as { deps?: readonly unknown[] } | undefined
    if (!existing || depsChanged(existing.deps, deps)) {
      pendingEffects.push({ slotIndex: idx, effect, deps })
    }
  }

  const jsxFactory = (
    type: string | typeof RAYCAST_FRAGMENT_SYMBOL | RaycastComponent,
    props: Record<string, unknown>,
    key?: string | number | null
  ): RaycastElement => {
    return createRaycastElement(type, key !== undefined ? { ...props, key } : props)
  }

  return {
    reactShim: Object.freeze({
      createElement: createRaycastElement,
      Fragment: RaycastFragment,
      useState,
      useReducer,
      useMemo,
      useCallback,
      useRef,
      useEffect
    }),
    jsxRuntimeShim: Object.freeze({
      Fragment: RaycastFragment,
      jsx: jsxFactory,
      jsxs: jsxFactory
    }),
    beginRender() {
      cursor = 0
      updatesInCycle = 0
    },
    flushEffects() {
      const batch = pendingEffects.splice(0, pendingEffects.length)
      for (const entry of batch) {
        const prevCleanup = effectCleanups.get(entry.slotIndex)
        if (prevCleanup) {
          try {
            prevCleanup()
          } catch {
            // Isolate effect cleanup errors
          }
          effectCleanups.delete(entry.slotIndex)
        }
        slots[entry.slotIndex] = { deps: entry.deps }
        const cleanup = entry.effect()
        if (typeof cleanup === 'function') {
          effectCleanups.set(entry.slotIndex, cleanup)
        }
      }
    },
    consumeDirty() {
      const wasDirty = dirty
      dirty = false
      return wasDirty
    },
    dispose() {
      for (const cleanup of effectCleanups.values()) {
        try {
          cleanup()
        } catch {
          // Ignore cleanup errors on dispose
        }
      }
      effectCleanups.clear()
      pendingEffects.length = 0
      slots.length = 0
    }
  }
}
