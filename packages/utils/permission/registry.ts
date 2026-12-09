/**
 * Permission Registry
 *
 * Defines all available permissions in the system.
 */

import type { PermissionDefinition } from './types'
import { HIGH_RISK_HOST_CAPABILITY_MIN_VERSION } from '../plugin/sdk-version'
import { PermissionCategory, PermissionRiskLevel } from './types'

/**
 * All permission definitions
 */
export const PERMISSIONS: PermissionDefinition[] = [
  // Filesystem permissions
  {
    id: 'fs.read',
    category: PermissionCategory.FILESYSTEM,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.fs.read.name',
    descKey: 'permission.fs.read.desc',
    icon: 'FileText',
  },
  {
    id: 'fs.write',
    category: PermissionCategory.FILESYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.fs.write.name',
    descKey: 'permission.fs.write.desc',
    icon: 'FilePen',
  },
  {
    id: 'fs.execute',
    category: PermissionCategory.FILESYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.fs.execute.name',
    descKey: 'permission.fs.execute.desc',
    icon: 'Terminal',
  },
  {
    id: 'fs.tfile',
    category: PermissionCategory.FILESYSTEM,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.fs.tfile.name',
    descKey: 'permission.fs.tfile.desc',
    icon: 'FileText',
  },
  {
    id: 'fs.index',
    category: PermissionCategory.FILESYSTEM,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.fs.index.name',
    descKey: 'permission.fs.index.desc',
    icon: 'FolderSearch',
  },
  {
    id: 'fs.vscode-projects',
    category: PermissionCategory.FILESYSTEM,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.fs.vscodeProjects.name',
    descKey: 'permission.fs.vscodeProjects.desc',
    icon: 'FolderGit2',
  },
  {
    id: 'fs.batch-rename',
    category: PermissionCategory.FILESYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.fs.batchRename.name',
    descKey: 'permission.fs.batchRename.desc',
    icon: 'FilePen',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },

  // Clipboard permissions
  {
    id: 'clipboard.read',
    category: PermissionCategory.CLIPBOARD,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.clipboard.read.name',
    descKey: 'permission.clipboard.read.desc',
    icon: 'ClipboardCopy',
  },
  {
    id: 'clipboard.write',
    category: PermissionCategory.CLIPBOARD,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.clipboard.write.name',
    descKey: 'permission.clipboard.write.desc',
    icon: 'ClipboardPaste',
  },

  // Network permissions
  {
    id: 'network.local',
    category: PermissionCategory.NETWORK,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.network.local.name',
    descKey: 'permission.network.local.desc',
    icon: 'Wifi',
  },
  {
    id: 'network.internet',
    category: PermissionCategory.NETWORK,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.network.internet.name',
    descKey: 'permission.network.internet.desc',
    icon: 'Globe',
  },
  {
    id: 'network.download',
    category: PermissionCategory.NETWORK,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.network.download.name',
    descKey: 'permission.network.download.desc',
    icon: 'Download',
  },

  // System permissions
  {
    id: 'system.shell',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.system.shell.name',
    descKey: 'permission.system.shell.desc',
    icon: 'Terminal',
  },
  {
    id: 'system.applications',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.system.applications.name',
    descKey: 'permission.system.applications.desc',
    icon: 'AppWindow',
  },
  {
    id: 'system.notification',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.system.notification.name',
    descKey: 'permission.system.notification.desc',
    icon: 'Bell',
  },
  {
    id: 'system.tray',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.system.tray.name',
    descKey: 'permission.system.tray.desc',
    icon: 'PanelTop',
  },
  {
    id: 'system.browser-open',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.system.browserOpen.name',
    descKey: 'permission.system.browserOpen.desc',
    icon: 'Globe',
  },
  {
    id: 'system.orca',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.system.orca.name',
    descKey: 'permission.system.orca.desc',
    icon: 'Layers',
  },
  {
    id: 'system.hosts',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.system.hosts.name',
    descKey: 'permission.system.hosts.desc',
    icon: 'Network',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },
  {
    id: 'system.actions.basic',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.system.actionsBasic.name',
    descKey: 'permission.system.actionsBasic.desc',
    icon: 'Sliders',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },
  {
    id: 'system.actions.advanced',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.system.actionsAdvanced.name',
    descKey: 'permission.system.actionsAdvanced.desc',
    icon: 'Power',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },
  {
    id: 'system.browser-data',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.system.browserData.name',
    descKey: 'permission.system.browserData.desc',
    icon: 'Bookmark',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },
  {
    id: 'system.workspace-scripts',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.system.workspaceScripts.name',
    descKey: 'permission.system.workspaceScripts.desc',
    icon: 'Terminal',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },
  {
    id: 'system.snipaste',
    category: PermissionCategory.SYSTEM,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.system.snipaste.name',
    descKey: 'permission.system.snipaste.desc',
    icon: 'Scissors',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },

  // Intelligence permissions
  {
    id: 'intelligence.basic',
    category: PermissionCategory.INTELLIGENCE,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.intelligence.basic.name',
    descKey: 'permission.intelligence.basic.desc',
    icon: 'Bot',
  },
  {
    id: 'intelligence.admin',
    category: PermissionCategory.INTELLIGENCE,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.intelligence.admin.name',
    descKey: 'permission.intelligence.admin.desc',
    icon: 'Shield',
  },
  {
    id: 'intelligence.agents',
    category: PermissionCategory.INTELLIGENCE,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.intelligence.agents.name',
    descKey: 'permission.intelligence.agents.desc',
    icon: 'Users',
  },
  {
    id: 'intelligence.context',
    category: PermissionCategory.INTELLIGENCE,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.intelligence.context.name',
    descKey: 'permission.intelligence.context.desc',
    icon: 'MessagesSquare',
  },
  {
    id: 'intelligence.sessions',
    category: PermissionCategory.INTELLIGENCE,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.intelligence.sessions.name',
    descKey: 'permission.intelligence.sessions.desc',
    icon: 'History',
  },

  // Voice permissions
  {
    id: 'voice.dictation',
    category: PermissionCategory.MEDIA,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.voice.dictation.name',
    descKey: 'permission.voice.dictation.desc',
    icon: 'Mic',
  },

  // Storage permissions
  {
    id: 'storage.plugin',
    category: PermissionCategory.STORAGE,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.storage.plugin.name',
    descKey: 'permission.storage.plugin.desc',
    icon: 'Database',
  },
  {
    id: 'storage.shared',
    category: PermissionCategory.STORAGE,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.storage.shared.name',
    descKey: 'permission.storage.shared.desc',
    icon: 'Share2',
  },
  {
    id: 'storage.sqlite',
    category: PermissionCategory.STORAGE,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.storage.sqlite.name',
    descKey: 'permission.storage.sqlite.desc',
    icon: 'Database',
  },

  // Window permissions
  {
    id: 'window.create',
    category: PermissionCategory.WINDOW,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.window.create.name',
    descKey: 'permission.window.create.desc',
    icon: 'AppWindow',
  },
  {
    id: 'window.capture',
    category: PermissionCategory.WINDOW,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.window.capture.name',
    descKey: 'permission.window.capture.desc',
    icon: 'Camera',
  },
  {
    id: 'window.manage',
    category: PermissionCategory.WINDOW,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.window.manage.name',
    descKey: 'permission.window.manage.desc',
    icon: 'LayoutGrid',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },
  {
    id: 'window.presets',
    category: PermissionCategory.WINDOW,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.window.presets.name',
    descKey: 'permission.window.presets.desc',
    icon: 'LayoutPanelLeft',
    minSdkApi: HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  },
  {
    id: 'window.widget',
    category: PermissionCategory.WINDOW,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.window.widget.name',
    descKey: 'permission.window.widget.desc',
    icon: 'Layers',
  },

  // Media permissions
  {
    id: 'media.read',
    category: PermissionCategory.MEDIA,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.media.read.name',
    descKey: 'permission.media.read.desc',
    icon: 'Images',
  },
  {
    id: 'media.image-tools',
    category: PermissionCategory.MEDIA,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.media.imageTools.name',
    descKey: 'permission.media.imageTools.desc',
    icon: 'Image',
  },

  // Localization and Domain Lexicon permissions
  {
    id: 'i18n.read',
    category: PermissionCategory.LOCALIZATION,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.i18n.read.name',
    descKey: 'permission.i18n.read.desc',
    icon: 'Languages',
  },
  {
    id: 'lexicon.read',
    category: PermissionCategory.LOCALIZATION,
    risk: PermissionRiskLevel.LOW,
    nameKey: 'permission.lexicon.read.name',
    descKey: 'permission.lexicon.read.desc',
    icon: 'BookOpen',
  },
  {
    id: 'lexicon.register',
    category: PermissionCategory.LOCALIZATION,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.lexicon.register.name',
    descKey: 'permission.lexicon.register.desc',
    icon: 'BookPlus',
  },

  // Account permissions
  {
    id: 'account.read',
    category: PermissionCategory.ACCOUNT,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.account.read.name',
    descKey: 'permission.account.read.desc',
    icon: 'CircleUser',
  },
  {
    id: 'account.cloud-publish',
    category: PermissionCategory.ACCOUNT,
    risk: PermissionRiskLevel.MEDIUM,
    nameKey: 'permission.account.cloudPublish.name',
    descKey: 'permission.account.cloudPublish.desc',
    icon: 'CloudUpload',
  },

  // Search permissions
  {
    id: 'search.root-results',
    category: PermissionCategory.SEARCH,
    risk: PermissionRiskLevel.HIGH,
    nameKey: 'permission.search.rootResults.name',
    descKey: 'permission.search.rootResults.desc',
    icon: 'Search',
  },
]

export function normalizePermissionId(id: string): string {
  return id
}

export function getPermissionIdCandidates(id: string): string[] {
  return [normalizePermissionId(id)]
}

/**
 * Permission registry class
 */
export class PermissionRegistry {
  private permissions: Map<string, PermissionDefinition> = new Map()

  constructor() {
    // Register all built-in permissions
    PERMISSIONS.forEach(p => this.permissions.set(normalizePermissionId(p.id), p))
  }

  /**
   * Get permission definition by ID
   */
  get(id: string): PermissionDefinition | undefined {
    return this.permissions.get(normalizePermissionId(id))
  }

  /**
   * Get all permissions
   */
  all(): PermissionDefinition[] {
    return Array.from(this.permissions.values())
  }

  /**
   * Get permissions by category
   */
  byCategory(category: PermissionCategory): PermissionDefinition[] {
    return this.all().filter(p => p.category === category)
  }

  /**
   * Get permissions by risk level
   */
  byRisk(risk: PermissionRiskLevel): PermissionDefinition[] {
    return this.all().filter(p => p.risk === risk)
  }

  /**
   * Check if permission exists
   */
  has(id: string): boolean {
    return this.permissions.has(normalizePermissionId(id))
  }

  /**
   * Register custom permission
   */
  register(permission: PermissionDefinition): void {
    this.permissions.set(normalizePermissionId(permission.id), permission)
  }
}

/**
 * Singleton permission registry
 */
export const permissionRegistry = new PermissionRegistry()

/**
 * Permission ID constants for type safety
 */
export const PermissionIds = {
  // Filesystem
  FS_READ: 'fs.read',
  FS_WRITE: 'fs.write',
  FS_EXECUTE: 'fs.execute',
  FS_TFILE: 'fs.tfile',
  FS_INDEX: 'fs.index',
  FS_VSCODE_PROJECTS: 'fs.vscode-projects',
  FS_BATCH_RENAME: 'fs.batch-rename',

  // Clipboard
  CLIPBOARD_READ: 'clipboard.read',
  CLIPBOARD_WRITE: 'clipboard.write',

  // Network
  NETWORK_LOCAL: 'network.local',
  NETWORK_INTERNET: 'network.internet',
  NETWORK_DOWNLOAD: 'network.download',

  // System
  SYSTEM_APPLICATIONS: 'system.applications',
  SYSTEM_SHELL: 'system.shell',
  SYSTEM_NOTIFICATION: 'system.notification',
  SYSTEM_TRAY: 'system.tray',
  SYSTEM_BROWSER_OPEN: 'system.browser-open',
  SYSTEM_ORCA: 'system.orca',
  SYSTEM_HOSTS: 'system.hosts',
  SYSTEM_ACTIONS_BASIC: 'system.actions.basic',
  SYSTEM_ACTIONS_ADVANCED: 'system.actions.advanced',
  SYSTEM_BROWSER_DATA: 'system.browser-data',
  SYSTEM_WORKSPACE_SCRIPTS: 'system.workspace-scripts',
  SYSTEM_SNIPASTE: 'system.snipaste',

  // Intelligence
  INTELLIGENCE_BASIC: 'intelligence.basic',
  INTELLIGENCE_ADMIN: 'intelligence.admin',
  INTELLIGENCE_AGENTS: 'intelligence.agents',
  INTELLIGENCE_CONTEXT: 'intelligence.context',
  INTELLIGENCE_SESSIONS: 'intelligence.sessions',

  // Storage
  STORAGE_PLUGIN: 'storage.plugin',
  STORAGE_SHARED: 'storage.shared',
  STORAGE_SQLITE: 'storage.sqlite',

  // Window
  WINDOW_CREATE: 'window.create',
  WINDOW_CAPTURE: 'window.capture',
  WINDOW_MANAGE: 'window.manage',
  WINDOW_PRESETS: 'window.presets',
  WINDOW_WIDGET: 'window.widget',

  // Media
  MEDIA_READ: 'media.read',
  MEDIA_IMAGE_TOOLS: 'media.image-tools',

  // Voice
  VOICE_DICTATION: 'voice.dictation',

  // Search
  SEARCH_ROOT_RESULTS: 'search.root-results',

  // Localization and Domain Lexicon
  I18N_READ: 'i18n.read',
  LEXICON_READ: 'lexicon.read',
  LEXICON_REGISTER: 'lexicon.register',

  // Account
  ACCOUNT_READ: 'account.read',
  ACCOUNT_CLOUD_PUBLISH: 'account.cloud-publish',
} as const

export type PermissionId = (typeof PermissionIds)[keyof typeof PermissionIds]

/**
 * Default permissions that are auto-granted
 */
export const DEFAULT_PERMISSIONS: string[] = [PermissionIds.STORAGE_PLUGIN, PermissionIds.WINDOW_CREATE]
