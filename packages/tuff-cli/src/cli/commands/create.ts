import type { SelectOption } from '../prompts'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { execFileSafe } from '@talex-touch/utils/common/utils/safe-shell'
import {
  buildNpmPackageJson,
  checkSdkCompatibility,
  CURRENT_SDK_VERSION,
  formatOfficialNpmPackageName,
  NPM_PLUGIN_CANONICAL_KEYWORD,
  NPM_PLUGIN_PREFIX,
  resolveSdkApiVersion,
} from '@talex-touch/utils/plugin'
import { t } from '../i18n'
import {
  askConfirm,
  askSelect,
  askText,
  colors,
  printError,
  printHeader,
  printInfo,
  printList,
  printSuccess,
  printWarning,
  styled,
  withSpinner,
} from '../prompts'

const TEMPLATE_REPO = 'https://github.com/talex-touch/tuff-plugin-template.git'

export type PluginScaffoldTier = 'declarative' | 'live' | 'surface'
export type LegacyPluginType = 'basic' | 'ui' | 'service'

export interface CreateOptions {
  name?: string
  packageName?: string
  official?: boolean
  type?: PluginScaffoldTier | LegacyPluginType
  language?: 'typescript' | 'javascript'
  uiFramework?: 'vue' | 'react' | 'none'
  template?: 'default' | 'remote' | 'translation' | 'image' | 'custom'
  outputDir?: string
  skipInstall?: boolean
  yes?: boolean
}

export interface ScaffoldPluginOptions {
  name: string
  type?: PluginScaffoldTier | LegacyPluginType
  language?: 'typescript' | 'javascript'
  packageName?: string
  official?: boolean
}

export interface ScaffoldPluginResult {
  targetDir: string
  tier: PluginScaffoldTier
  files: string[]
}

const REVERSE_DOMAIN_ID_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?){2,}$/

function shouldRewriteSdkapi(sdkapi: unknown): boolean {
  const resolvedSdkapi = resolveSdkApiVersion(sdkapi)
  return (
    typeof sdkapi !== 'number'
    || !checkSdkCompatibility(sdkapi, 'template-plugin').compatible
    || resolvedSdkapi === undefined
    || resolvedSdkapi < CURRENT_SDK_VERSION
  )
}

export function normalizePluginTier(type?: string): PluginScaffoldTier {
  switch ((type || '').trim().toLowerCase()) {
    case 'live':
    case 'service':
      return 'live'
    case 'surface':
    case 'ui':
      return 'surface'
    case 'declarative':
    case 'basic':
    default:
      return 'declarative'
  }
}

export function resolveScaffoldPackageName(
  slug: string,
  options?: { packageName?: string, official?: boolean },
): string {
  const custom = options?.packageName?.trim()
  if (custom)
    return custom
  if (options?.official)
    return formatOfficialNpmPackageName(slug)
  return `${NPM_PLUGIN_PREFIX}${slug}`
}

/**
 * Validate plugin name
 */
function validatePluginName(name: string): boolean | string {
  if (!name) {
    return t('create.invalidName')
  }
  // Plugin slug: lowercase letters, numbers, hyphens; must start with letter and end with alphanumeric
  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(name)) {
    return t('create.invalidName')
  }
  if (name.length < 2 || name.length > 50) {
    return 'Name must be between 2 and 50 characters'
  }
  return true
}

/**
 * Check if git is installed
 */
async function checkGitInstalled(): Promise<boolean> {
  try {
    await execFileSafe('git', ['--version'])
    return true
  }
  catch {
    return false
  }
}

/**
 * Clone optional remote template from GitHub
 */
async function cloneTemplate(targetDir: string, branch?: string): Promise<void> {
  const args = ['clone', '--depth', '1']
  if (branch) {
    args.push('-b', branch)
  }
  args.push(TEMPLATE_REPO, targetDir)
  await execFileSafe('git', args)

  // Remove .git folder to start fresh
  const gitDir = path.join(targetDir, '.git')
  if (fs.existsSync(gitDir)) {
    fs.rmSync(gitDir, { recursive: true, force: true })
  }
}

function buildTierManifest(config: {
  name: string
  tier: PluginScaffoldTier
  official?: boolean
}): Record<string, unknown> {
  const canonicalId = `com.tuffex.${config.name}`
  const owner = config.official ? 'official-plugin' : 'community-plugin'

  if (config.tier === 'live') {
    return {
      id: canonicalId,
      name: config.name,
      version: '0.0.1',
      description: `${config.name} - Live ticker and menu-bar status Tuff plugin`,
      author: '',
      main: 'index.js',
      sdkapi: CURRENT_SDK_VERSION,
      category: 'productivity',
      icon: {
        type: 'class',
        value: 'i-ri-timer-line',
      },
      helpFile: 'help.md',
      dev: {
        enable: false,
        address: '',
        source: false,
      },
      permissions: {
        required: ['search.root-results'],
        optional: ['system.notification', 'system.tray'],
      },
      permissionReasons: {
        'search.root-results': 'Show live countdown entries inside CoreBox search results',
        'system.notification': 'Send a completion notification when a timer finishes',
        'system.tray': 'Display active countdown status in the host menu bar',
      },
      preferences: [
        {
          key: 'defaultMinutes',
          type: 'number',
          title: 'Default duration (minutes)',
          description: 'Duration used when starting a quick countdown',
          default: 25,
          min: 1,
          max: 180,
          step: 1,
        },
        {
          key: 'sessionLabel',
          type: 'text',
          title: 'Session label',
          placeholder: 'Focus',
          default: 'Focus',
        },
        {
          key: 'notifyOnComplete',
          type: 'boolean',
          title: 'Completion alert',
          label: 'Notify when the countdown completes',
          default: true,
        },
      ],
      searchProviders: [
        {
          id: `${config.name}.main`,
          displayName: config.name,
          featureId: 'main',
          kind: 'plugin',
          owner,
          mode: 'push',
          priority: 'fast',
          permissionScopes: ['root-results'],
          defaultState: 'ask',
          requiresUserConsent: true,
          pushesToRootResults: true,
        },
      ],
      features: [
        {
          id: 'main',
          name: config.name,
          desc: `Live host-ticked countdown and menu-bar status for ${config.name}`,
          icon: {
            type: 'class',
            value: 'i-ri-timer-line',
          },
          push: true,
          acceptedInputTypes: ['text'],
          platform: {
            win32: true,
            darwin: true,
            linux: true,
          },
          commands: [
            {
              type: 'over',
              value: [config.name],
            },
          ],
        },
      ],
    }
  }

  if (config.tier === 'surface') {
    return {
      id: canonicalId,
      name: config.name,
      version: '0.0.1',
      description: `${config.name} - Zero-glue Vue 3 + TuffEx Surface plugin`,
      author: '',
      main: 'index.js',
      sdkapi: CURRENT_SDK_VERSION,
      category: 'utilities',
      icon: {
        type: 'class',
        value: 'i-ri-window-line',
      },
      helpFile: 'help.md',
      dev: {
        enable: false,
        address: '',
        source: false,
      },
      permissions: {
        required: ['clipboard.write'],
        optional: [],
      },
      permissionReasons: {
        'clipboard.write': 'Copy generated surface output to the clipboard',
      },
      preferences: [
        {
          key: 'defaultTitle',
          type: 'text',
          title: 'Workspace heading',
          placeholder: 'Quick Scratchpad',
          default: 'Quick Scratchpad',
        },
        {
          key: 'apiToken',
          type: 'secret',
          title: 'Optional API token',
          description: 'Stored automatically in OS Keychain via host safeStorage',
        },
      ],
      features: [
        {
          id: 'main',
          name: config.name,
          desc: `Open lean Vue 3 Surface for ${config.name}`,
          icon: {
            type: 'class',
            value: 'i-ri-window-line',
          },
          push: false,
          interaction: {
            type: 'webcontent',
            path: '/',
          },
          acceptedInputTypes: ['text'],
          platform: {
            win32: true,
            darwin: true,
            linux: true,
          },
          commands: [
            {
              type: 'over',
              value: [config.name],
            },
          ],
        },
      ],
    }
  }

  // Tier 1: declarative (default)
  return {
    id: canonicalId,
    name: config.name,
    version: '0.0.1',
    description: `${config.name} - Declarative Prelude UI plugin for Tuff`,
    author: '',
    main: 'index.js',
    sdkapi: CURRENT_SDK_VERSION,
    category: 'utilities',
    icon: {
      type: 'class',
      value: 'i-ri-palette-line',
    },
    helpFile: 'help.md',
    dev: {
      enable: false,
      address: '',
      source: false,
    },
    permissions: {
      required: ['search.root-results'],
      optional: ['clipboard.write'],
    },
    permissionReasons: {
      'search.root-results': 'Display declarative search items inside CoreBox',
      'clipboard.write': 'Copy selected item values to the clipboard',
    },
    preferences: [
      {
        key: 'viewMode',
        type: 'select',
        title: 'Default layout',
        description: 'Choose how items appear in CoreBox',
        default: 'grid',
        options: [
          { label: 'Color Grid', value: 'grid' },
          { label: 'Compact List', value: 'list' },
        ],
      },
      {
        key: 'defaultAccent',
        type: 'text',
        title: 'Accent hex color',
        placeholder: '#3b82f6',
        default: '#3b82f6',
      },
      {
        key: 'copyUppercase',
        type: 'boolean',
        title: 'Uppercase HEX',
        label: 'Copy hex values in uppercase',
        default: false,
      },
    ],
    searchProviders: [
      {
        id: `${config.name}.main`,
        displayName: config.name,
        featureId: 'main',
        kind: 'plugin',
        owner,
        mode: 'push',
        priority: 'fast',
        permissionScopes: ['root-results'],
        defaultState: 'ask',
        requiresUserConsent: true,
        pushesToRootResults: true,
      },
    ],
    features: [
      {
        id: 'main',
        name: config.name,
        desc: `Declarative palette and quick-form plugin for ${config.name}`,
        icon: {
          type: 'class',
          value: 'i-ri-palette-line',
        },
        push: true,
        acceptedInputTypes: ['text'],
        platform: {
          win32: true,
          darwin: true,
          linux: true,
        },
        commands: [
          {
            type: 'over',
            value: [config.name],
          },
        ],
      },
    ],
  }
}

function buildDeclarativeHelpMarkdown(name: string): string {
  return `# ${name}

A **Tier 1 Declarative Prelude** plugin — zero Vite, zero Vue, zero CSS.

## Quick Start

1. Trigger \`${name}\` in CoreBox to browse color swatches in a native grid or list with a live detail pane.
2. Press \`Enter\` to copy a HEX value, or trigger **Add Custom Swatch** to open a native CoreBox form.
3. Adjust layout, accent color, and copy casing in **Plugin Settings → Preferences** (declared in \`manifest.json#preferences\`).

## Testing & Validation

\`\`\`bash
node --test index.test.cjs
tuff validate --strict
\`\`\`
`
}

function buildDeclarativeIndexJs(name: string): string {
  return `const SWATCHES = [
  { id: 'ocean', label: 'Ocean Blue', hex: '#3b82f6' },
  { id: 'emerald', label: 'Emerald', hex: '#10b981' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'rose', label: 'Rose', hex: '#f43f5e' },
]
const customSwatches = []
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

const fallbackUi = {
  swatch: (color, opts = {}) => ({ type: 'swatch', value: color, ...opts }),
  detail: input => ({ ...input }),
  section: input => ({ ...input }),
  form: input => ({ kind: 'form', ...input }),
  grid: (items, opts = {}) => ({ kind: 'grid', layout: { mode: 'grid', columns: 4, ...opts }, items }),
  list: (items, opts = {}) => ({ kind: 'list', layout: { mode: 'list', ...opts }, items }),
  item: input => ({
    id: input.id,
    source: { type: 'plugin', id: ${JSON.stringify(name)} },
    render: {
      mode: 'default',
      basic: { title: input.title, subtitle: input.subtitle, icon: input.icon },
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.section ? { section: input.section } : {}),
    },
    ...(input.section ? { section: input.section } : {}),
    actions: input.actions || [],
  }),
}

async function renderSwatches(queryText = '') {
  const ui = globalThis.ui || fallbackUi
  const prefs = (await globalThis.plugin?.preferences?.getAll?.()) || {}
  const accent = typeof prefs.defaultAccent === 'string' && HEX_RE.test(prefs.defaultAccent.trim()) ? prefs.defaultAccent.trim() : '#3b82f6'
  const q = String(queryText || '').trim().toLowerCase()
  const section = ui.section({ id: 'palette', title: 'Swatches' })
  const entries = [{ id: 'accent', label: 'Accent', hex: accent }, ...SWATCHES, ...customSwatches]
    .filter(e => !q || e.label.toLowerCase().includes(q) || e.hex.toLowerCase().includes(q))
  const items = entries.map((e) => {
    const hex = prefs.copyUppercase ? e.hex.toUpperCase() : e.hex.toLowerCase()
    return ui.item({
      id: \`swatch:\${e.id}\`,
      title: e.label,
      subtitle: hex,
      icon: ui.swatch(e.hex, { shape: 'rounded' }),
      section,
      detail: ui.detail({ title: e.label, subtitle: hex, swatch: { color: e.hex, label: e.label }, metadata: [{ label: 'HEX', value: hex, copyable: true }], markdown: \`\\\`\\\`\\\`css\\n--accent: \${hex};\\n\\\`\\\`\\\`\` }),
      actions: [
        { id: 'copy-hex', type: 'copy', label: 'Copy HEX', payload: { text: hex }, group: 'primary' },
        { id: 'add-swatch', type: 'custom', label: 'Add Custom Swatch', group: 'secondary' },
      ],
    })
  })
  const view = prefs.viewMode === 'list' ? ui.list(items, { showDetail: true }) : ui.grid(items, { columns: 4, aspectRatio: '1:1', showDetail: true })
  await globalThis.plugin?.feature?.setLayout?.(view.layout)
  await globalThis.plugin?.feature?.clearItems?.()
  await globalThis.plugin?.feature?.pushItems?.(view.items)
}

module.exports = {
  async onFeatureTriggered(_featureId, query) {
    await renderSwatches(typeof query === 'string' ? query : query?.text || '')
    return true
  },
  async onItemAction(_item, action) {
    if (action?.id === 'copy-hex' && action?.payload?.text) {
      await globalThis.clipboard?.writeText?.(action.payload.text)
      return { ok: true }
    }
    if (action?.id === 'add-swatch') {
      const ui = globalThis.ui || fallbackUi
      await globalThis.plugin?.feature?.showForm?.(ui.form({
        id: 'add-swatch',
        title: 'Add Custom Swatch',
        submitLabel: 'Save Swatch',
        fields: [
          { key: 'label', type: 'text', title: 'Name', placeholder: 'Mint', required: true },
          { key: 'hex', type: 'text', title: 'HEX Color', placeholder: '#22c55e', required: true },
        ],
      }))
      return { ok: true }
    }
    return { ok: false }
  },
  async onFormSubmit(formId, values) {
    if (formId !== 'add-swatch')
      return { ok: false }
    const label = String(values?.label || '').trim()
    const hex = String(values?.hex || '').trim()
    if (!label || !HEX_RE.test(hex))
      return { ok: false, error: 'Enter a swatch name and valid HEX color.' }
    customSwatches.push({ id: \`custom-\${customSwatches.length + 1}\`, label, hex })
    await renderSwatches('')
    return { ok: true }
  },
}
`
}

function buildDeclarativeTestCjs(): string {
  return `const assert = require('node:assert/strict')
const test = require('node:test')

function createHarness(prefs = {}) {
  const state = { items: [], layout: null, form: null, copied: [] }
  globalThis.plugin = {
    preferences: { async getAll() { return prefs } },
    feature: {
      async setLayout(layout) { state.layout = layout },
      async clearItems() { state.items = [] },
      async pushItems(items) { state.items = items },
      async showForm(form) { state.form = form },
    },
  }
  globalThis.clipboard = { async writeText(text) { state.copied.push(text) } }
  delete require.cache[require.resolve('./index.js')]
  const plugin = require('./index.js')
  return { plugin, state }
}

test('renders declarative grid items with swatches, sections, and detail panes', async () => {
  const { plugin, state } = createHarness({ defaultAccent: '#6366f1', copyUppercase: true })
  await plugin.onFeatureTriggered('main', { text: '' })

  assert.equal(state.layout?.mode, 'grid')
  assert.ok(state.items.length >= 4)
  assert.equal(state.items[0].render.basic.icon.type, 'swatch')
  assert.equal(state.items[0].render.detail.swatch.color, '#6366f1')
  assert.equal(state.items[0].section.id, 'palette')
})

test('opens native form and appends a custom swatch on submit', async () => {
  const { plugin, state } = createHarness()
  await plugin.onItemAction(null, { id: 'add-swatch' })
  assert.equal(state.form?.kind, 'form')
  assert.equal(state.form?.id, 'add-swatch')

  const res = await plugin.onFormSubmit('add-swatch', { label: 'Mint', hex: '#22c55e' })
  assert.equal(res.ok, true)
  assert.ok(state.items.some(item => item.render.basic.title === 'Mint'))
})
`
}

function buildLiveHelpMarkdown(name: string): string {
  return `# ${name}

A **Tier 2 Live Ticker / Status** plugin powered by host-ticked \`ui.countdown\` and \`ui.menuBar\` — 60fps updates with zero WebView overhead.

## Quick Start

1. Open CoreBox and run \`${name}\` (or \`${name} 15\` for a 15-minute session).
2. Trigger **Start Countdown** to attach a native 60fps ticker and menu-bar status indicator.
3. Configure default duration, label, and notifications in **Plugin Settings → Preferences**.

## Testing & Validation

\`\`\`bash
node --test index.test.cjs
tuff validate --strict
\`\`\`
`
}

function buildLiveIndexJs(name: string): string {
  return `let activeSession = null

const fallbackUi = {
  countdown: (targetEpochMs, opts = {}) => ({ kind: 'countdown', targetEpochMs, ...opts }),
  detail: input => ({ ...input }),
  section: input => ({ ...input }),
  menuBar: input => ({ ...input }),
  item: input => ({
    id: input.id,
    source: { type: 'plugin', id: ${JSON.stringify(name)} },
    render: {
      mode: 'default',
      basic: { title: input.title, subtitle: input.subtitle, icon: input.icon },
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.ticker ? { ticker: input.ticker } : {}),
      ...(input.section ? { section: input.section } : {}),
    },
    ...(input.section ? { section: input.section } : {}),
    actions: input.actions || [],
  }),
}

async function renderStatus(queryText = '') {
  const ui = globalThis.ui || fallbackUi
  const prefs = (await globalThis.plugin?.preferences?.getAll?.()) || {}
  const parsed = Number.parseInt(String(queryText || '').trim(), 10)
  const minutes = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 180) : Number(prefs.defaultMinutes) || 25
  const label = typeof prefs.sessionLabel === 'string' && prefs.sessionLabel.trim() ? prefs.sessionLabel.trim() : 'Focus'
  const section = ui.section({ id: 'live-timer', title: 'Live Timer' })
  const items = []

  if (activeSession && activeSession.targetEpochMs > Date.now()) {
    const ticker = ui.countdown(activeSession.targetEpochMs, { format: 'mm:ss', label: activeSession.label, completedLabel: 'Done' })
    items.push(ui.item({
      id: 'timer:active',
      title: \`\${activeSession.label} in progress\`,
      subtitle: \`\${activeSession.minutes}m session\`,
      icon: { type: 'class', value: 'i-ri-timer-flash-line' },
      section,
      ticker,
      detail: ui.detail({
        title: activeSession.label,
        subtitle: 'Host-ticked 60fps countdown',
        metadata: [
          { label: 'Duration', value: \`\${activeSession.minutes} min\` },
          { label: 'Notifications', value: prefs.notifyOnComplete !== false ? 'Enabled' : 'Muted' },
        ],
      }),
      actions: [{ id: 'stop-timer', type: 'custom', label: 'Stop Timer', group: 'danger' }],
    }))
  }

  items.push(ui.item({
    id: \`timer:start:\${minutes}\`,
    title: \`Start \${minutes}m \${label}\`,
    subtitle: 'Launches host countdown & menu-bar indicator',
    icon: { type: 'class', value: 'i-ri-play-circle-line' },
    section,
    detail: ui.detail({
      title: \`\${label} (\${minutes}m)\`,
      markdown: \`Starts a **\${minutes}-minute** live countdown ticked natively by CoreBox and mirrored in the menu bar.\`,
    }),
    actions: [{ id: 'start-timer', type: 'execute', label: \`Start \${minutes}m\`, payload: { minutes, label }, group: 'primary' }],
  }))

  await globalThis.plugin?.feature?.clearItems?.()
  await globalThis.plugin?.feature?.pushItems?.(items)
}

module.exports = {
  async onFeatureTriggered(_featureId, query) {
    await renderStatus(typeof query === 'string' ? query : query?.text || '')
    return true
  },
  async onItemAction(_item, action) {
    const ui = globalThis.ui || fallbackUi
    if (action?.id === 'start-timer') {
      const minutes = Number(action?.payload?.minutes) || 25
      const label = String(action?.payload?.label || 'Focus')
      const targetEpochMs = Date.now() + minutes * 60 * 1000
      activeSession = { minutes, label, targetEpochMs }
      const ticker = ui.countdown(targetEpochMs, { format: 'mm:ss', label, completedLabel: 'Done' })
      await globalThis.plugin?.feature?.setMenuBar?.(ui.menuBar({ visible: true, title: label, tooltip: \`\${label} (\${minutes}m)\`, ticker }))
      await renderStatus('')
      return { ok: true }
    }
    if (action?.id === 'stop-timer') {
      activeSession = null
      await globalThis.plugin?.feature?.setMenuBar?.(ui.menuBar({ visible: false }))
      await renderStatus('')
      return { ok: true }
    }
    return { ok: false }
  },
  async onDestroy() {
    activeSession = null
    const ui = globalThis.ui || fallbackUi
    await globalThis.plugin?.feature?.setMenuBar?.(ui.menuBar({ visible: false }))
  },
}
`
}

function buildLiveTestCjs(): string {
  return `const assert = require('node:assert/strict')
const test = require('node:test')

function createHarness(prefs = {}) {
  const state = { items: [], menuBar: null }
  globalThis.plugin = {
    preferences: { async getAll() { return prefs } },
    feature: {
      async clearItems() { state.items = [] },
      async pushItems(items) { state.items = items },
      async setMenuBar(spec) { state.menuBar = spec },
    },
  }
  delete require.cache[require.resolve('./index.js')]
  const plugin = require('./index.js')
  return { plugin, state }
}

test('starts a host-ticked countdown and updates menuBar status', async () => {
  const { plugin, state } = createHarness({ defaultMinutes: 15, sessionLabel: 'Deep Work' })
  await plugin.onFeatureTriggered('main', { text: '' })
  assert.equal(state.items[0].render.basic.title, 'Start 15m Deep Work')

  const started = await plugin.onItemAction(null, { id: 'start-timer', payload: { minutes: 15, label: 'Deep Work' } })
  assert.equal(started.ok, true)
  assert.equal(state.menuBar?.visible, true)
  assert.equal(state.menuBar?.ticker?.kind, 'countdown')
  assert.equal(state.items[0].render.ticker?.kind, 'countdown')

  const stopped = await plugin.onItemAction(null, { id: 'stop-timer' })
  assert.equal(stopped.ok, true)
  assert.equal(state.menuBar?.visible, false)
})
`
}

function buildSurfaceHelpMarkdown(name: string): string {
  return `# ${name}

A **Tier 3 Zero-Glue WebView Surface** plugin built with lean Vue 3 + TuffEx — no Vitesse boilerplate.

## Host-Provided Zero-Glue Defaults

- **Theme tokens**: \`--tuff-bg-color-page\`, \`--tuff-bg-color-overlay\`, \`--tuff-text-color-primary\`, \`--tuff-border-color\`, \`--tuff-fill-color-light\`, and \`--tuff-color-primary\` are injected automatically by the host.
- **Keyboard contract**: pressing \`Esc\` dismisses the Surface unless your component calls \`event.preventDefault()\` inside an active modal.
- **Preferences & secrets**: declared in \`manifest.json#preferences\` and read via \`window.$tuff?.preferences?.getAll?.()\`.

## Development

\`\`\`bash
pnpm install
pnpm dev
tuff validate --strict
\`\`\`
`
}

function buildSurfaceIndexJs(): string {
  return `module.exports = {
  async onFeatureTriggered() {
    return true
  },
  async onDestroy() {},
}
`
}

function buildSurfaceIndexHtml(name: string, language: 'typescript' | 'javascript'): string {
  const entry = language === 'typescript' ? '/src/main.ts' : '/src/main.js'
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${name}</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="${entry}"></script>
  </body>
</html>
`
}

function buildSurfaceViteConfig(): string {
  return `import TouchPluginExport from '@talex-touch/unplugin-export-plugin/vite'
import Vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [
    TouchPluginExport(),
    Vue(),
  ],
})
`
}

function buildSurfaceMainFile(): string {
  return `import '@talex-touch/tuffex/base.css'
import { createApp } from 'vue'
import App from './App.vue'

createApp(App).mount('#app')
`
}

function buildSurfaceAppVue(name: string, language: 'typescript' | 'javascript'): string {
  const scriptOpen = language === 'typescript' ? '<script setup lang="ts">' : '<script setup>'
  const stateDecl = language === 'typescript'
    ? `const heading = ref<string>(${JSON.stringify(name)})
const note = ref<string>('')
const modalOpen = ref<boolean>(false)`
    : `const heading = ref(${JSON.stringify(name)})
const note = ref('')
const modalOpen = ref(false)`
  const keyHandler = language === 'typescript'
    ? `function onKeydown(event: KeyboardEvent) {`
    : `function onKeydown(event) {`
  const readTuff = language === 'typescript'
    ? `(window as unknown as { $tuff?: Record<string, any> }).$tuff`
    : `window.$tuff`

  return `${scriptOpen}
import { TxButton } from '@talex-touch/tuffex'
import { onBeforeUnmount, onMounted, ref } from 'vue'

${stateDecl}

${keyHandler}
  // Only intercept Esc when an inner modal is open; otherwise let Tuff dismiss the Surface cleanly.
  if (event.key === 'Escape' && modalOpen.value) {
    event.preventDefault()
    modalOpen.value = false
  }
}

async function copyNote() {
  if (!note.value.trim())
    return
  await ${readTuff}?.clipboard?.writeText?.(note.value)
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  const prefs = await ${readTuff}?.preferences?.getAll?.()
  if (typeof prefs?.defaultTitle === 'string' && prefs.defaultTitle.trim()) {
    heading.value = prefs.defaultTitle.trim()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <main class="surface-shell">
    <header class="surface-header">
      <h1>{{ heading }}</h1>
      <div class="surface-actions">
        <TxButton size="sm" @click="copyNote">Copy</TxButton>
        <TxButton size="sm" @click="modalOpen = true">Shortcuts</TxButton>
      </div>
    </header>

    <textarea
      v-model="note"
      class="surface-editor"
      placeholder="Start typing… Press Esc to return to CoreBox."
      autofocus
    />

    <div v-if="modalOpen" class="surface-modal" role="dialog" aria-modal="true">
      <div class="surface-modal-card">
        <h2>Keyboard Contract</h2>
        <p>Press <code>Esc</code> to close this modal without dismissing the Surface.</p>
        <TxButton size="sm" @click="modalOpen = false">Close</TxButton>
      </div>
    </div>
  </main>
</template>

<style scoped>
.surface-shell {
  min-height: 100vh;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--tuff-bg-color-page, #0a0a0a);
  color: var(--tuff-text-color-primary, #e5eaf3);
  font-family: system-ui, -apple-system, sans-serif;
}

.surface-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.surface-header h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.surface-actions {
  display: flex;
  gap: 8px;
}

.surface-editor {
  flex: 1;
  min-height: 220px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--tuff-border-color, #4c4d4f);
  background: var(--tuff-fill-color-light, #262727);
  color: inherit;
  resize: vertical;
  outline: none;
}

.surface-editor:focus {
  border-color: var(--tuff-color-primary, #409eff);
}

.surface-modal {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  background: var(--tuff-overlay-color-lighter, rgba(0, 0, 0, 0.5));
}

.surface-modal-card {
  width: min(360px, 90vw);
  padding: 16px;
  border-radius: 12px;
  border: 1px solid var(--tuff-border-color, #4c4d4f);
  background: var(--tuff-bg-color-overlay, #1d1e1f);
  color: var(--tuff-text-color-primary, #e5eaf3);
}
</style>
`
}

function buildSurfaceTsConfig(): string {
  return `${JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      jsx: 'preserve',
      resolveJsonModule: true,
      isolatedModules: true,
      noEmit: true,
      lib: ['ES2022', 'DOM', 'DOM.Iterable'],
    },
    include: ['src/**/*.ts', 'src/**/*.vue'],
  }, null, 2)}\n`
}

function normalizeScaffoldFeature(
  feature: any,
  pluginName: string,
  tier: PluginScaffoldTier,
): Record<string, unknown> {
  const rawName = typeof feature?.name === 'string' && feature.name.trim()
    ? feature.name
    : typeof feature?.title === 'string' && feature.title.trim()
      ? feature.title
      : pluginName
  const rawDesc = typeof feature?.desc === 'string' && feature.desc.trim()
    ? feature.desc
    : typeof feature?.description === 'string' && feature.description.trim()
      ? feature.description
      : `Feature of ${pluginName}`

  const existingPlatform = feature?.platform && typeof feature.platform === 'object' && !Array.isArray(feature.platform)
    ? feature.platform
    : null
  const platform = existingPlatform
    && typeof existingPlatform.win32 === 'boolean'
    && typeof existingPlatform.darwin === 'boolean'
    && typeof existingPlatform.linux === 'boolean'
    ? {
        win32: existingPlatform.win32,
        darwin: existingPlatform.darwin,
        linux: existingPlatform.linux,
      }
    : {
        win32: true,
        darwin: true,
        linux: true,
      }

  const commands = Array.isArray(feature?.commands) && feature.commands.length > 0
    ? feature.commands
    : [
        {
          type: 'over',
          value: [pluginName],
        },
      ]

  const icon = feature?.icon && typeof feature.icon === 'object' && !Array.isArray(feature.icon)
    ? feature.icon
    : { type: 'class', value: tier === 'live' ? 'i-ri-timer-line' : tier === 'surface' ? 'i-ri-window-line' : 'i-ri-palette-line' }

  const isSurface = tier === 'surface'
  const next: Record<string, unknown> = {
    ...feature,
    id: typeof feature?.id === 'string' && feature.id.trim() ? feature.id : 'main',
    name: rawName.replace(/template/gi, pluginName),
    desc: rawDesc.replace(/template/gi, pluginName),
    icon,
    push: isSurface ? false : (typeof feature?.push === 'boolean' ? feature.push : true),
    platform,
    commands,
  }
  if (isSurface && !next.interaction) {
    next.interaction = { type: 'webcontent', path: '/' }
  }
  else if (!isSurface && (next.interaction as any)?.type === 'webcontent') {
    delete next.interaction
  }
  delete next.title
  delete next.description
  return next
}

/**
 * Configure manifest.json with user inputs and selected UI tier.
 * Never forces `storage.sqlite` onto newly created plugins.
 */
export async function configureManifest(
  targetDir: string,
  config: {
    name: string
    type?: string
    language?: string
    uiFramework?: string
    official?: boolean
  },
): Promise<void> {
  const manifestPath = path.join(targetDir, 'manifest.json')
  const canonicalId = `com.tuffex.${config.name}`
  const tier = normalizePluginTier(config.type)

  if (!fs.existsSync(manifestPath)) {
    const manifest = buildTierManifest({
      name: config.name,
      tier,
      official: config.official,
    })
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    return
  }

  // Update existing manifest (e.g. cloned remote template) without forcing storage.sqlite
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
  if (
    typeof manifest.id !== 'string'
    || !REVERSE_DOMAIN_ID_RE.test(manifest.id)
    || /template/i.test(manifest.id)
  ) {
    manifest.id = canonicalId
  }
  manifest.name = config.name
  manifest.version = '0.0.1'
  manifest.description = `${config.name} - A Tuff plugin`
  if (typeof manifest.category !== 'string' || !manifest.category.trim()) {
    manifest.category = tier === 'live' ? 'productivity' : 'utilities'
  }
  if (!manifest.icon || typeof manifest.icon !== 'object') {
    manifest.icon = {
      type: 'class',
      value: tier === 'live' ? 'i-ri-timer-line' : tier === 'surface' ? 'i-ri-window-line' : 'i-ri-palette-line',
    }
  }
  manifest.dev = {
    ...(manifest.dev && typeof manifest.dev === 'object' ? manifest.dev : {}),
    enable: false,
    address: '',
    source: false,
  }
  if (shouldRewriteSdkapi(manifest.sdkapi)) {
    manifest.sdkapi = CURRENT_SDK_VERSION
  }

  // Ensure least-privilege permissions exist without forcing storage.sqlite
  const permissions = manifest.permissions && typeof manifest.permissions === 'object'
    ? manifest.permissions
    : {}
  const required: string[] = Array.isArray(permissions.required)
    ? permissions.required.filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
  const optional: string[] = Array.isArray(permissions.optional)
    ? permissions.optional.filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
    : []

  if (required.length === 0 && optional.length === 0) {
    required.push(tier === 'surface' ? 'clipboard.write' : 'search.root-results')
  }
  manifest.permissions = { required, optional }

  if (manifest.features && Array.isArray(manifest.features)) {
    manifest.features = manifest.features.map((feature: any) =>
      normalizeScaffoldFeature(feature, config.name, tier),
    )
  }

  if (tier !== 'surface' && Array.isArray(manifest.features) && manifest.features.some((f: any) => f?.push === true)) {
    if (!required.includes('search.root-results')) {
      required.push('search.root-results')
    }
    if (!Array.isArray(manifest.searchProviders) || manifest.searchProviders.length === 0) {
      const firstFeatureId = manifest.features.find((f: any) => f?.push === true)?.id || 'main'
      manifest.searchProviders = [
        {
          id: `${config.name}.${firstFeatureId}`,
          displayName: config.name,
          featureId: firstFeatureId,
          kind: 'plugin',
          owner: config.official ? 'official-plugin' : 'community-plugin',
          mode: 'push',
          priority: 'fast',
          permissionScopes: ['root-results'],
          defaultState: 'ask',
          requiresUserConsent: true,
          pushesToRootResults: true,
        },
      ]
    }
  }

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

/**
 * Update package.json with plugin info, tier-appropriate scripts/devDependencies,
 * and canonical npm/tuff metadata.
 */
export async function configurePackageJson(
  targetDir: string,
  config: {
    name: string
    type?: string
    language?: 'typescript' | 'javascript'
    packageName?: string
    official?: boolean
  },
): Promise<void> {
  const packagePath = path.join(targetDir, 'package.json')
  const manifestPath = path.join(targetDir, 'manifest.json')
  const tier = normalizePluginTier(config.type)
  const manifest = fs.existsSync(manifestPath)
    ? (JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>)
    : buildTierManifest({ name: config.name, tier, official: config.official })

  const pkg: Record<string, unknown> = fs.existsSync(packagePath)
    ? (JSON.parse(fs.readFileSync(packagePath, 'utf-8')) as Record<string, unknown>)
    : {}

  const resolvedPackageName = resolveScaffoldPackageName(config.name, {
    packageName: config.packageName,
    official: config.official,
  })
  const resolvedVersion = typeof manifest.version === 'string' && manifest.version.trim()
    ? manifest.version.trim()
    : '0.0.1'

  pkg.name = resolvedPackageName
  pkg.version = resolvedVersion
  pkg.private = false
  pkg.description = typeof manifest.description === 'string' && manifest.description.trim()
    ? manifest.description.trim()
    : `${config.name} - A Tuff plugin`

  if (!pkg.license) {
    pkg.license = 'MIT'
  }

  const builtNpmMeta = buildNpmPackageJson({
    manifest,
    sourcePackageJson: pkg,
    packageName: resolvedPackageName,
    surface: tier === 'surface' ? 'webcontent' : 'prelude',
  })

  const keywordSet = new Set<string>([NPM_PLUGIN_CANONICAL_KEYWORD, ...builtNpmMeta.keywords])
  pkg.keywords = [...keywordSet]
  pkg.main = builtNpmMeta.main
  pkg.files = tier === 'surface'
    ? ['manifest.json', 'index.js', 'help.md', 'dist/']
    : ['manifest.json', 'index.js', 'help.md']
  pkg.dependencies = {}

  if (tier === 'surface') {
    pkg.type = 'module'
    pkg.scripts = {
      ...(pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)
        ? (pkg.scripts as Record<string, unknown>)
        : {}),
      dev: 'vite',
      build: 'vite build && tuff builder',
      validate: 'tuff validate --strict',
    }
    pkg.devDependencies = {
      ...(pkg.devDependencies && typeof pkg.devDependencies === 'object' && !Array.isArray(pkg.devDependencies)
        ? (pkg.devDependencies as Record<string, unknown>)
        : {}),
      '@talex-touch/tuffex': 'latest',
      '@talex-touch/unplugin-export-plugin': 'latest',
      '@vitejs/plugin-vue': '^5.2.1',
      'vite': '^6.0.0',
      'vue': '^3.5.13',
      ...(config.language === 'javascript' ? {} : { typescript: '^5.7.0' }),
    }
  }
  else {
    pkg.scripts = {
      ...(pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)
        ? (pkg.scripts as Record<string, unknown>)
        : {}),
      test: 'node --test index.test.cjs',
      validate: 'tuff validate --strict',
    }
  }

  pkg.engines = {
    ...(pkg.engines && typeof pkg.engines === 'object' && !Array.isArray(pkg.engines)
      ? (pkg.engines as Record<string, unknown>)
      : {}),
    tuff: builtNpmMeta.engines.tuff,
  }
  pkg.tuff = builtNpmMeta.tuff
  if (!pkg.publishConfig) {
    pkg.publishConfig = { access: 'public' }
  }

  fs.writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`)
}

/**
 * Generate a complete, zero-bloat local plugin scaffold for the selected tier.
 * Every generated scaffold passes `tuff validate --strict` and `validate-plugins.mjs` out of the box.
 */
export async function scaffoldPlugin(
  targetDir: string,
  options: ScaffoldPluginOptions,
): Promise<ScaffoldPluginResult> {
  const tier = normalizePluginTier(options.type)
  const language: 'typescript' | 'javascript' = options.language || (tier === 'surface' ? 'typescript' : 'javascript')
  fs.mkdirSync(targetDir, { recursive: true })

  const written: string[] = []
  const write = (relPath: string, content: string) => {
    const absPath = path.join(targetDir, relPath)
    fs.mkdirSync(path.dirname(absPath), { recursive: true })
    fs.writeFileSync(absPath, content, 'utf-8')
    written.push(relPath)
  }

  if (tier === 'declarative') {
    write('help.md', buildDeclarativeHelpMarkdown(options.name))
    write('index.js', buildDeclarativeIndexJs(options.name))
    write('index.test.cjs', buildDeclarativeTestCjs())
  }
  else if (tier === 'live') {
    write('help.md', buildLiveHelpMarkdown(options.name))
    write('index.js', buildLiveIndexJs(options.name))
    write('index.test.cjs', buildLiveTestCjs())
  }
  else {
    const ext = language === 'typescript' ? 'ts' : 'js'
    write('help.md', buildSurfaceHelpMarkdown(options.name))
    write('index.js', buildSurfaceIndexJs())
    write('index.html', buildSurfaceIndexHtml(options.name, language))
    write(`vite.config.${ext}`, buildSurfaceViteConfig())
    write(`src/main.${ext}`, buildSurfaceMainFile())
    write('src/App.vue', buildSurfaceAppVue(options.name, language))
    if (language === 'typescript') {
      write('tsconfig.json', buildSurfaceTsConfig())
    }
  }

  await configureManifest(targetDir, {
    name: options.name,
    type: tier,
    language,
    uiFramework: tier === 'surface' ? 'vue' : 'none',
    official: options.official,
  })
  written.push('manifest.json')

  await configurePackageJson(targetDir, {
    name: options.name,
    type: tier,
    language,
    packageName: options.packageName,
    official: options.official,
  })
  written.push('package.json')

  return { targetDir, tier, files: written }
}

/**
 * Install dependencies using pnpm/npm/yarn
 */
async function installDependencies(targetDir: string): Promise<void> {
  let pm: 'npm' | 'pnpm' | 'yarn' = 'npm'
  try {
    await execFileSafe('pnpm', ['--version'])
    pm = 'pnpm'
  }
  catch {
    try {
      await execFileSafe('yarn', ['--version'])
      pm = 'yarn'
    }
    catch {
      // fallback to npm
    }
  }

  await execFileSafe(pm, ['install'], { cwd: targetDir })
}

/**
 * Interactive create command honoring Tuff's 3-tier UI Ladder:
 * - `declarative` (default): Tier 1 Declarative Prelude UI (zero Vite/Vue/CSS)
 * - `live`: Tier 2 Live Ticker / Status (host-ticked countdown + menuBar)
 * - `surface`: Tier 3 Zero-Glue WebView Surface (lean Vue 3 + TuffEx)
 */
export async function runCreate(options: CreateOptions = {}): Promise<void> {
  printHeader(t('create.title'))

  const name = options.name || await askText(t('create.enterName'), {
    hint: t('create.enterNameHint'),
    validate: validatePluginName,
  })

  const nameValidation = validatePluginName(name)
  if (nameValidation !== true) {
    printError(typeof nameValidation === 'string' ? nameValidation : t('create.invalidName'))
    process.exitCode = 1
    return
  }

  const tierOptions: SelectOption<PluginScaffoldTier>[] = [
    {
      label: 'declarative — Tier 1 Declarative Prelude UI (Default: ~40-line index.js, zero Vite/Vue/CSS)',
      value: 'declarative',
    },
    {
      label: 'live        — Tier 2 Live Ticker / Status (Host countdown + menuBar + preferences)',
      value: 'live',
    },
    {
      label: 'surface     — Tier 3 Zero-Glue WebView Surface (Lean Vue 3 + TuffEx, --tuff-* tokens & Esc)',
      value: 'surface',
    },
  ]

  const tier: PluginScaffoldTier = options.type
    ? normalizePluginTier(options.type)
    : (options.yes ? 'declarative' : await askSelect(t('create.selectType'), tierOptions))

  let language: 'typescript' | 'javascript' = options.language || (tier === 'surface' ? 'typescript' : 'javascript')
  if (tier === 'surface' && !options.language && !options.yes) {
    const langOptions: SelectOption<'typescript' | 'javascript'>[] = [
      { label: t('create.languages.typescript'), value: 'typescript' },
      { label: t('create.languages.javascript'), value: 'javascript' },
    ]
    language = await askSelect(t('create.selectLanguage'), langOptions)
  }

  const template = options.template || 'default'
  const useRemoteTemplate = template === 'remote' || template === 'translation' || template === 'image'

  const outputDir = options.outputDir || (options.yes
    ? '.'
    : await askText(t('create.outputDir'), {
        hint: t('create.outputDirHint'),
        defaultValue: '.',
      }))

  const targetDir = path.resolve(process.cwd(), outputDir, name)
  const relativePath = path.relative(process.cwd(), targetDir) || name

  if (fs.existsSync(targetDir)) {
    printError(t('errors.directoryExists', { path: relativePath }))
    process.exitCode = 1
    return
  }

  console.log('')
  printInfo('Summary:')
  printList([
    `Name: ${styled(name, colors.cyan)}`,
    `Tier: ${styled(tier, colors.cyan)}`,
    `Language: ${styled(language, colors.cyan)}`,
    `Template: ${styled(useRemoteTemplate ? `remote:${template}` : 'built-in', colors.cyan)}`,
    `Output: ${styled(relativePath, colors.cyan)}`,
  ])
  console.log('')

  if (!options.yes) {
    const confirmed = await askConfirm(t('create.confirmCreate'))
    if (!confirmed) {
      printInfo(t('common.cancel'))
      return
    }
    console.log('')
  }

  let clonedRemote = false
  if (useRemoteTemplate) {
    const gitInstalled = await checkGitInstalled()
    if (!gitInstalled) {
      printWarning('Git not installed — falling back to built-in local scaffold.')
    }
    else {
      try {
        await withSpinner(t('create.cloning'), async () => {
          const branchMap: Record<string, string> = {
            remote: 'main',
            translation: 'template/translation',
            image: 'template/image',
          }
          await cloneTemplate(targetDir, branchMap[template] || 'main')
        })
        clonedRemote = true
      }
      catch (error: any) {
        printWarning(`Remote template clone failed (${error?.message || String(error)}) — falling back to built-in local scaffold.`)
      }
    }
  }

  try {
    await withSpinner(t('create.configuring'), async () => {
      if (clonedRemote) {
        await configureManifest(targetDir, {
          name,
          type: tier,
          language,
          uiFramework: tier === 'surface' ? 'vue' : 'none',
          official: options.official,
        })
        await configurePackageJson(targetDir, {
          name,
          type: tier,
          language,
          packageName: options.packageName,
          official: options.official,
        })
      }
      else {
        await scaffoldPlugin(targetDir, {
          name,
          type: tier,
          language,
          packageName: options.packageName,
          official: options.official,
        })
      }
    })
  }
  catch (error: any) {
    printError(`Configuration failed: ${error.message}`)
    process.exitCode = 1
    return
  }

  // Only prompt to install dependencies when the chosen tier actually has packages (Tier 3 surface)
  if (!options.skipInstall && tier === 'surface') {
    const shouldInstall = options.yes ? false : await askConfirm('Install dependencies now?', true)
    if (shouldInstall) {
      try {
        await withSpinner(t('create.installing'), async () => {
          await installDependencies(targetDir)
        })
      }
      catch (error: any) {
        printError(t('create.installingError', { error: error.message }))
        printInfo('You can install dependencies manually later.')
      }
    }
  }

  console.log('')
  printSuccess(t('create.complete', { name }))
  console.log('')
  printInfo(t('create.nextSteps'))
  if (tier === 'surface') {
    printList([
      styled(t('create.nextStepCd', { path: relativePath }), colors.cyan),
      styled(t('create.nextStepInstall'), colors.cyan),
      styled(t('create.nextStepDev'), colors.cyan),
      styled('tuff validate --strict', colors.cyan),
    ])
  }
  else {
    printList([
      styled(t('create.nextStepCd', { path: relativePath }), colors.cyan),
      styled('node --test index.test.cjs', colors.cyan),
      styled('tuff validate --strict', colors.cyan),
    ])
  }
  console.log('')
}
