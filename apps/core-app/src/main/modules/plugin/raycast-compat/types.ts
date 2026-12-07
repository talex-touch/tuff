import type { TuffAction, TuffDeclarativeView, TuffItemDetail } from '@talex-touch/utils/core-box'
import type { PluginPreferenceField } from '@talex-touch/utils/plugin'
import type { ITuffIcon } from '@talex-touch/utils/types/icon'

export const RAYCAST_ELEMENT_SYMBOL = Symbol.for('tuff.raycast.element')
export const RAYCAST_FRAGMENT_SYMBOL = Symbol.for('tuff.raycast.fragment')

export const RAYCAST_COMPAT_CAPABILITIES = [
  'clipboard.read',
  'clipboard.write',
  'storage',
  'open.url',
  'notifications',
  'preferences.read'
] as const

export type RaycastCompatCapability = (typeof RAYCAST_COMPAT_CAPABILITIES)[number]

export class RaycastCapabilityDeniedError extends Error {
  readonly code = 'RAYCAST_CAPABILITY_DENIED'
  readonly capability: RaycastCompatCapability
  readonly extensionName: string

  constructor(extensionName: string, capability: RaycastCompatCapability, detail?: string) {
    super(
      detail
        ? `Raycast extension "${extensionName}" lacks capability "${capability}": ${detail}`
        : `Raycast extension "${extensionName}" lacks capability "${capability}"`
    )
    this.name = 'RaycastCapabilityDeniedError'
    this.capability = capability
    this.extensionName = extensionName
  }
}

export class RaycastSecurityError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RaycastSecurityError'
    this.code = code
  }
}

export interface RaycastCapabilityPolicy {
  readonly granted: ReadonlySet<RaycastCompatCapability>
  readonly maxStorageItems?: number
  readonly maxStorageValueBytes?: number
  readonly maxStorageTotalBytes?: number
}

export type RaycastPreferenceType =
  | 'textfield'
  | 'password'
  | 'checkbox'
  | 'dropdown'
  | 'appPicker'
  | 'file'
  | 'directory'

export interface RaycastManifestDropdownOption {
  readonly title: string
  readonly value: string
}

export interface RaycastManifestPreference {
  readonly name: string
  readonly type: RaycastPreferenceType
  readonly title: string
  readonly description?: string
  readonly placeholder?: string
  readonly label?: string
  readonly required: boolean
  readonly default?: string | boolean
  readonly data?: readonly RaycastManifestDropdownOption[]
}

export type RaycastArgumentType = 'text' | 'password' | 'dropdown'

export interface RaycastManifestArgument {
  readonly name: string
  readonly type: RaycastArgumentType
  readonly placeholder: string
  readonly required?: boolean
  readonly data?: readonly RaycastManifestDropdownOption[]
}

export type RaycastCommandMode = 'view' | 'no-view' | 'menu-bar'

export interface RaycastManifestCommand {
  readonly name: string
  readonly title: string
  readonly subtitle?: string
  readonly description?: string
  readonly mode: RaycastCommandMode
  readonly keywords?: readonly string[]
  readonly disabledByDefault?: boolean
  readonly interval?: string
  readonly preferences?: readonly RaycastManifestPreference[]
  readonly arguments?: readonly RaycastManifestArgument[]
}

export interface RaycastExtensionManifest {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly author: string
  readonly owner?: string
  readonly version: string
  readonly license?: string
  readonly icon?: string
  readonly categories?: readonly string[]
  readonly platforms?: readonly string[]
  readonly commands: readonly RaycastManifestCommand[]
  readonly preferences?: readonly RaycastManifestPreference[]
  readonly dependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
}

export interface RaycastManifestValidationIssue {
  readonly severity: 'error' | 'warning'
  readonly code: string
  readonly field?: string
  readonly message: string
}

export interface RaycastManifestValidationResult {
  readonly valid: boolean
  readonly manifest?: RaycastExtensionManifest
  readonly tuffPreferences: readonly PluginPreferenceField[]
  readonly issues: readonly RaycastManifestValidationIssue[]
  readonly compatibility: 'supported' | 'partial' | 'unsupported-native'
}

export type RaycastColorLike =
  | string
  | {
      readonly light: string
      readonly dark: string
      readonly adjustContrast?: boolean
    }

export type RaycastImageSource =
  | string
  | {
      readonly light: string
      readonly dark: string
    }

export interface RaycastImageAsset {
  readonly source: RaycastImageSource
  readonly fallback?: RaycastImageSource
  readonly tintColor?: RaycastColorLike | null
  readonly mask?: 'circle' | 'roundedRectangle'
}

export type RaycastImageLike =
  | RaycastImageSource
  | RaycastImageAsset
  | { readonly fileIcon: string }

export type RaycastKeyboardModifier = 'cmd' | 'ctrl' | 'opt' | 'shift'

export interface RaycastKeyboardShortcut {
  readonly modifiers: readonly RaycastKeyboardModifier[]
  readonly key: string
}

export type RaycastToastStyle = 'SUCCESS' | 'FAILURE' | 'ANIMATED'

export interface RaycastToastOptions {
  readonly style?: RaycastToastStyle
  readonly title: string
  readonly message?: string
  readonly primaryAction?: {
    readonly title: string
    readonly onAction?: () => void | Promise<void>
  }
}

export interface RaycastToastHandle {
  style: RaycastToastStyle
  title: string
  message?: string
  hide: () => Promise<void>
}

export interface RaycastHudOptions {
  readonly clearRootSearch?: boolean
  readonly popToRootType?: 'default' | 'immediate' | 'suspended'
}

export interface RaycastAlertOptions {
  readonly title: string
  readonly message?: string
  readonly primaryAction?: {
    readonly title: string
    readonly style?: 'default' | 'destructive' | 'cancel'
    readonly onAction?: () => void | Promise<void>
  }
  readonly dismissAction?: {
    readonly title: string
    readonly style?: 'default' | 'destructive' | 'cancel'
    readonly onAction?: () => void | Promise<void>
  }
}

export type RaycastLocalStorageValue = string | number | boolean

export interface RaycastClipboardContent {
  readonly text?: string
  readonly file?: string
  readonly html?: string
}

export interface RaycastClipboardHost {
  copy: (content: string | RaycastClipboardContent) => Promise<void> | void
  paste?: (content: string | RaycastClipboardContent) => Promise<void> | void
  readText: () => Promise<string | undefined> | string | undefined
  clear?: () => Promise<void> | void
}

export interface RaycastStorageHost {
  getItem: (
    key: string
  ) => Promise<RaycastLocalStorageValue | undefined> | RaycastLocalStorageValue | undefined
  setItem: (key: string, value: RaycastLocalStorageValue) => Promise<void> | void
  removeItem: (key: string) => Promise<void> | void
  allItems: () =>
    | Promise<Record<string, RaycastLocalStorageValue>>
    | Record<string, RaycastLocalStorageValue>
  clear: () => Promise<void> | void
}

export interface RaycastNotificationHost {
  showToast: (options: RaycastToastOptions) => Promise<void> | void
  showHUD: (title: string, options?: RaycastHudOptions) => Promise<void> | void
  confirmAlert?: (options: RaycastAlertOptions) => Promise<boolean> | boolean
}

export interface RaycastOpenHost {
  openUrl: (url: string, application?: string) => Promise<void> | void
}

export interface RaycastEnvironmentInfo {
  readonly extensionName: string
  readonly commandName: string
  readonly commandMode: RaycastCommandMode
  readonly assetsPath: string
  readonly supportPath: string
  readonly isDevelopment: boolean
  readonly appearance: 'light' | 'dark'
  readonly launchType: 'userInitiated' | 'background'
  readonly raycastVersion: string
  readonly tuffVersion: string
}

export type RaycastNode =
  | RaycastElement
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly RaycastNode[]

export type RaycastComponent<P = Record<string, unknown>> = (props: P) => RaycastNode

export interface RaycastElement<P = Record<string, unknown>> {
  readonly $$typeof: typeof RAYCAST_ELEMENT_SYMBOL
  readonly type: string | typeof RAYCAST_FRAGMENT_SYMBOL | RaycastComponent<P>
  readonly props: Readonly<P & { readonly children?: RaycastNode }>
  readonly key?: string | number | null
}

export interface RaycastActionRegistration {
  readonly id: string
  readonly kind:
    | 'custom'
    | 'copy-to-clipboard'
    | 'open-in-browser'
    | 'paste'
    | 'push'
    | 'submit-form'
    | 'open'
    | 'unsupported'
  readonly title: string
  readonly tuffAction: TuffAction
  readonly execute: (context: RaycastActionInvokeContext) => Promise<RaycastActionExecutionResult>
}

export interface RaycastActionInvokeContext {
  readonly formValues?: Record<string, unknown>
}

export interface RaycastActionExecutionResult {
  readonly ok: boolean
  readonly actionId: string
  readonly kind: RaycastActionRegistration['kind']
  readonly navigated?: boolean
  readonly popped?: boolean
  readonly formSubmitted?: boolean
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly view?: TuffDeclarativeView | null
}

export interface RaycastRenderDiagnostic {
  readonly severity: 'info' | 'warning' | 'error'
  readonly code: string
  readonly message: string
}

export interface RaycastRenderResult {
  readonly view: TuffDeclarativeView | null
  readonly detail?: TuffItemDetail
  readonly rootKind: 'list' | 'grid' | 'detail' | 'form' | 'empty'
  readonly navigationTitle?: string
  readonly searchBarPlaceholder?: string
  readonly isLoading: boolean
  readonly actions: readonly TuffAction[]
  readonly actionsById: ReadonlyMap<string, RaycastActionRegistration>
  readonly formSubmitActionId?: string
  readonly onSearchTextChange?: (text: string) => void
  readonly diagnostics: readonly RaycastRenderDiagnostic[]
  readonly icon?: ITuffIcon
}
