// @vitest-environment jsdom
import type {
  ApplyImportResult,
  ImportPreviewReport,
  LauncherSourceCandidate
} from '@talex-touch/utils/launcher-import'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

enableAutoUnmount(afterEach)

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true)
  }))
})

const importSdkMock = vi.hoisted(() => ({
  discoverSources: vi.fn(),
  previewImport: vi.fn(),
  applyImport: vi.fn(),
  pickSourcePath: vi.fn()
}))

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))

vi.mock('@talex-touch/utils/renderer', () => ({
  useLauncherImportSdk: () => importSdkMock
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('vue-sonner', () => ({
  toast: toastMock
}))

import SettingLauncherImport from './SettingLauncherImport.vue'

const CANDIDATES: LauncherSourceCandidate[] = [
  {
    sourceId: 'alfred',
    detected: true,
    status: 'available',
    detectedPaths: ['/Users/dev/Alfred.alfredpreferences'],
    degradedReasons: [],
    warnings: [],
    platform: 'darwin'
  },
  {
    sourceId: 'raycast',
    detected: true,
    status: 'degraded',
    detectedPaths: ['/Users/dev/raycast.rayconfig'],
    degradedReasons: ['encrypted-rayconfig'],
    warnings: [],
    platform: 'darwin'
  },
  {
    sourceId: 'utools',
    detected: false,
    status: 'missing',
    detectedPaths: [],
    degradedReasons: ['source-not-found'],
    warnings: [],
    platform: 'darwin'
  },
  {
    sourceId: 'rubick',
    detected: false,
    status: 'missing',
    detectedPaths: [],
    degradedReasons: ['source-not-found'],
    warnings: [],
    platform: 'darwin'
  },
  {
    sourceId: 'hapigo',
    detected: false,
    status: 'missing',
    detectedPaths: [],
    degradedReasons: ['platform-default-unavailable'],
    warnings: [],
    platform: 'darwin'
  }
]

const PREVIEW: ImportPreviewReport = {
  previewId: 'prev-123',
  sourceId: 'alfred',
  sourcePath: '/Users/dev/Alfred.alfredpreferences',
  createdAt: 1000,
  expiresAt: 901_000,
  status: 'ready',
  degradedReasons: [],
  quicklinks: [
    {
      id: 'ql-1',
      fingerprint: 'launcher:alfred:abc123',
      sourceId: 'alfred',
      kind: 'web-search',
      title: 'MDN Search',
      url: 'https://developer.mozilla.org/search?q={query}',
      keyword: 'mdn',
      tags: ['launcher:alfred']
    }
  ],
  snippets: [
    {
      id: 'sn-1',
      fingerprint: 'launcher:alfred:def456',
      sourceId: 'alfred',
      type: 'text',
      title: 'Greeting',
      content: 'Hello {{clipboard}}',
      language: 'plaintext',
      tags: ['launcher:alfred']
    }
  ],
  plugins: [],
  redaction: {
    redactedFieldCount: 2,
    skippedSecretItemCount: 1,
    redactedUrlParamCount: 1,
    matchedRules: ['openai-key']
  },
  warnings: [],
  stats: {
    totalScannedFiles: 4,
    totalItems: 2,
    quicklinkCount: 0,
    webSearchCount: 1,
    snippetCount: 1,
    pluginCount: 0,
    portablePluginCount: 0,
    adapterPluginCount: 0,
    unsupportedPluginCount: 0,
    truncated: false
  }
}

const APPLY_RESULT: ApplyImportResult = {
  success: true,
  previewId: 'prev-123',
  sourceId: 'alfred',
  applied: {
    quicklinks: 0,
    webSearches: 1,
    snippets: 1,
    pluginsRecorded: 0
  },
  skipped: {
    duplicates: 0,
    unselected: 0,
    invalidOrCapacity: 0,
    sensitiveBlocked: 0
  },
  errors: [],
  warnings: []
}

describe('SettingLauncherImport', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    importSdkMock.discoverSources.mockResolvedValue(CANDIDATES)
    importSdkMock.previewImport.mockResolvedValue(PREVIEW)
    importSdkMock.applyImport.mockResolvedValue(APPLY_RESULT)
    importSdkMock.pickSourcePath.mockResolvedValue({ canceled: false, path: '/custom/path' })
  })

  it('performs ZERO automatic disk scanning on mount (explicit opt-in only)', async () => {
    const wrapper = mount(SettingLauncherImport)
    await flushPromises()

    expect(wrapper.find('[data-testid="launcher-import-section"]').exists()).toBe(true)
    expect(importSdkMock.discoverSources).not.toHaveBeenCalled()
    expect(importSdkMock.previewImport).not.toHaveBeenCalled()
    for (const id of ['alfred', 'raycast', 'utools', 'rubick', 'hapigo']) {
      expect(wrapper.find(`[data-testid="launcher-source-row-${id}"]`).exists()).toBe(true)
    }
  })

  it('runs explicit discover -> preview (with redaction summary) -> apply flow cleanly', async () => {
    const wrapper = mount(SettingLauncherImport)
    await flushPromises()

    // 1. Discover
    await wrapper.find('[data-testid="launcher-import-discover-btn"]').trigger('click')
    await flushPromises()
    expect(importSdkMock.discoverSources).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="launcher-source-row-raycast"]').text()).toContain(
      'encrypted-rayconfig'
    )

    // 2. Preview Alfred
    await wrapper.find('[data-testid="launcher-import-preview-btn-alfred"]').trigger('click')
    await flushPromises()
    expect(importSdkMock.previewImport).toHaveBeenCalledWith({
      sourceId: 'alfred',
      customPath: undefined
    })
    expect(wrapper.find('[data-testid="launcher-import-preview"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="launcher-import-redaction-chip"]').exists()).toBe(true)

    // 3. Apply selected items
    await wrapper.find('[data-testid="launcher-import-apply-btn"]').trigger('click')
    await flushPromises()
    expect(importSdkMock.applyImport).toHaveBeenCalledWith({
      previewId: 'prev-123',
      selectedIds: ['ql-1', 'sn-1']
    })
    expect(wrapper.find('[data-testid="launcher-import-apply-result"]').exists()).toBe(true)
    expect(toastMock.success).toHaveBeenCalledTimes(1)
  })
})
