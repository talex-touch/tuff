import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { IconifyJSON } from '@iconify/types'

const nodeRequire = createRequire(import.meta.url)
const carbonIcons = nodeRequire('@iconify-json/carbon/icons.json') as IconifyJSON
const ri = nodeRequire('@iconify-json/ri/icons.json') as IconifyJSON
const simpleIcons = nodeRequire('@iconify-json/simple-icons/icons.json') as IconifyJSON
import {
  defineConfig,
  presetAttributify,
  presetIcons,
  presetUno,
  transformerAttributifyJsx
} from 'unocss'
import { APP_DESTINATION_ICON_CLASSES } from './src/shared/app-destinations'
import { BUILTIN_FLOW_TARGET_ICON_CLASSES } from './src/shared/flow-target-icons'
import { OMNI_PANEL_BUILTIN_ICON_CLASSES } from './src/shared/omni-panel-builtin-icons'
import { MODEL_FAMILY_ICON_CLASSES } from './src/renderer/src/modules/intelligence/model-family-icons'
import { MODEL_SOURCE_ICON_CLASSES } from './src/renderer/src/modules/intelligence/model-source-icons'
import { AGENT_ICON_CLASSES } from './src/renderer/src/components/settings/resources/agent-icons'
import { BROWSER_TAB_ICON_CLASSES } from './src/renderer/src/modules/browser-workspace/tab-presentation'
import { MAIN_WINDOW_COMMAND_ICON_CLASSES } from './src/renderer/src/modules/shortcuts/main-window-command-catalog'
import { HOME_PUSH_ICON_CLASSES } from './src/renderer/src/modules/home-push/icons'
import {
  PROVIDER_ICON_CLASSES,
  PROVIDER_ID_ICON_CLASSES
} from './src/renderer/src/modules/intelligence/provider-icons'
import { MARKDOWN_EDITOR_ICON_CLASSES } from '../../packages/tuffex-editors/src/markdown-editor/src/toolbar-icons'

/**
 * Icon classes that only ever appear inside plain `.ts` modules.
 *
 * UnoCSS's default extraction pipeline covers `.vue`, `.jsx`/`.tsx` and templates — not `.ts` —
 * so a class named only in a TypeScript table is never generated, and the element renders with
 * no glyph at all. Listing them here is the fix; the alternative, scanning every `.ts`, pulls in
 * unrelated string literals.
 */
const COREBOX_ACTION_ICONS = [
  'i-carbon-ibm-watsonx-code-assistant-for-z-validation-assistant',
  'i-carbon-package-node',
  'i-carbon-app',
  'i-carbon-folders',
  'i-ri-apps-line'
]

/**
 * Source-badge icon classes returned by `renderer/src/components/render/sourceMeta.ts`
 * and rendered via raw `<i :class="sourceMeta.icon" />` in `BoxItem.vue` and `CoreBoxFooter.vue`.
 * Dynamic plugin/destination/flow icons rendered through `<TxIcon>` resolve via the runtime
 * Brotli Icon Atlas (`app:icon:resolve-glyph`) and do not need build-time CSS safelisting.
 */
const COREBOX_SOURCE_BADGE_ICONS = [
  'i-ri-apps-line',
  'i-ri-puzzle-line',
  'i-ri-file-3-line',
  'i-ri-terminal-line',
  'i-ri-global-line',
  'i-ri-database-2-line',
  'i-ri-cpu-line',
  'i-ri-star-line',
  'i-ri-settings-3-line',
  'i-ri-hashtag'
]

/**
 * Recommendation badge icon classes generated in main (`recommendation-presentation.ts`)
 * and rendered inside `BoxGridItem.vue` and `ItemSubtitle.vue`. Safelisted so empty-state
 * recommendations paint at Frame 0 with zero IPC.
 */
const COREBOX_RECOMMENDATION_BADGE_ICONS = [
  'i-ri-lightbulb-line',
  'i-ri-fire-line',
  'i-ri-time-line',
  'i-ri-history-line',
  'i-ri-apps-2-line',
  'i-ri-line-chart-line',
  'i-ri-sparkling-line',
  'i-ri-download-2-line',
  'i-ri-file-add-line',
  'i-ri-pushpin-line'
]

/** Sidebar icons from `renderer/src/modules/settings/categories.ts`. */
const SETTINGS_CATEGORY_ICONS = [
  'i-ri-dashboard-3-line',
  'i-ri-settings-3-line',
  'i-ri-palette-line',
  'i-ri-sparkling-2-line',
  'i-ri-puzzle-line',
  'i-ri-file-search-line',
  'i-ri-refresh-line',
  'i-ri-global-line',
  'i-ri-download-2-line',
  'i-ri-hard-drive-2-line',
  'i-ri-information-line',
  // Sub-page `navIcon`s live in the same `.ts` table, so the extractor never sees them either.
  // The MCP page's is listed rather than left to a template that happens to name the same class.
  'i-ri-plug-line',
  'i-ri-brain-line'
]

/**
 * The safelist sources that are modules rather than literals. Absolute, because `configDeps`
 * resolves against the Vite root (`src/renderer` under electron-vite), not against this file.
 */
const PROVIDER_ICONS_MODULE = fileURLToPath(
  new URL('./src/renderer/src/modules/intelligence/provider-icons.ts', import.meta.url)
)
const MODEL_FAMILY_ICONS_MODULE = fileURLToPath(
  new URL('./src/renderer/src/modules/intelligence/model-family-icons.ts', import.meta.url)
)
const MODEL_SOURCE_ICONS_MODULE = fileURLToPath(
  new URL('./src/renderer/src/modules/intelligence/model-source-icons.ts', import.meta.url)
)
const APP_DESTINATIONS_MODULE = fileURLToPath(
  new URL('./src/shared/app-destinations.ts', import.meta.url)
)
const MAIN_WINDOW_COMMAND_CATALOG_MODULE = fileURLToPath(
  new URL('./src/renderer/src/modules/shortcuts/main-window-command-catalog.ts', import.meta.url)
)
const HOME_PUSH_ICONS_MODULE = fileURLToPath(
  new URL('./src/renderer/src/modules/home-push/icons.ts', import.meta.url)
)
const FLOW_TARGET_ICONS_MODULE = fileURLToPath(
  new URL('./src/shared/flow-target-icons.ts', import.meta.url)
)
const OMNI_PANEL_BUILTIN_ICONS_MODULE = fileURLToPath(
  new URL('./src/shared/omni-panel-builtin-icons.ts', import.meta.url)
)
const AGENT_ICONS_MODULE = fileURLToPath(
  new URL('./src/renderer/src/components/settings/resources/agent-icons.ts', import.meta.url)
)
const BROWSER_TAB_PRESENTATION_MODULE = fileURLToPath(
  new URL('./src/renderer/src/modules/browser-workspace/tab-presentation.ts', import.meta.url)
)
const MARKDOWN_EDITOR_ICONS_MODULE = fileURLToPath(
  new URL('../../packages/tuffex-editors/src/markdown-editor/src/toolbar-icons.ts', import.meta.url)
)

const SHARED_THEME = {
  colors: {
    brand: {
      primary: '#409eff'
    }
  }
}

const SHARED_ICON_COLLECTIONS = {
  ri: () => ri as IconifyJSON,
  'simple-icons': () => simpleIcons as IconifyJSON,
  carbon: () => carbonIcons as IconifyJSON
}

function createSharedPresets() {
  return [
    presetUno({
      dark: {
        dark: '.dark'
      }
    }),
    presetAttributify(),
    presetIcons({
      collections: SHARED_ICON_COLLECTIONS
    })
  ]
}

const SHARED_TRANSFORMERS = [transformerAttributifyJsx()]

/**
 * Single-source-of-truth UnoCSS config for the dedicated `corebox.html` build.
 *
 * Shares the exact same theme, presets (`presetUno`, `presetAttributify`, `presetIcons`), icon
 * collections, and transformers as the default MainWindow config, and relies on Rollup's real
 * transitive module graph (no brittle `content.pipeline.include` allowlist). Only `safelist` is
 * scoped so CoreBox avoids MainWindow-only settings/store/markdown/AI-provider CSS icon bloat
 * while dynamic `<TxIcon>` classes resolve universally via the runtime Icon Atlas.
 */
export function createCoreBoxUnoConfig() {
  return defineConfig({
    configFile: false,
    safelist: Array.from(
      new Set([
        ...COREBOX_ACTION_ICONS,
        ...COREBOX_SOURCE_BADGE_ICONS,
        ...COREBOX_RECOMMENDATION_BADGE_ICONS
      ])
    ),
    theme: SHARED_THEME,
    presets: createSharedPresets(),
    transformers: SHARED_TRANSFORMERS
  })
}

export default defineConfig({
  // The dev server watches only the config file itself. Without this, a new icon in the table
  // would stay an empty box until the next restart, which is the same defect one step removed.
  configDeps: [
    PROVIDER_ICONS_MODULE,
    MODEL_FAMILY_ICONS_MODULE,
    MODEL_SOURCE_ICONS_MODULE,
    APP_DESTINATIONS_MODULE,
    MAIN_WINDOW_COMMAND_CATALOG_MODULE,
    HOME_PUSH_ICONS_MODULE,
    FLOW_TARGET_ICONS_MODULE,
    OMNI_PANEL_BUILTIN_ICONS_MODULE,
    AGENT_ICONS_MODULE,
    BROWSER_TAB_PRESENTATION_MODULE,
    MARKDOWN_EDITOR_ICONS_MODULE
  ],
  safelist: [
    ...COREBOX_ACTION_ICONS,
    ...COREBOX_SOURCE_BADGE_ICONS,
    ...COREBOX_RECOMMENDATION_BADGE_ICONS,
    ...SETTINGS_CATEGORY_ICONS,
    // AI provider icons: the same trap, in `renderer/src/modules/intelligence/provider-icons.ts`.
    // Imported rather than copied so the list cannot drift; that module has only type-level
    // imports, so the config loader can evaluate it.
    ...PROVIDER_ICON_CLASSES,
    ...PROVIDER_ID_ICON_CLASSES,
    // Model family icons — the brand mark a row shows for `qwen2.5:3b` or `codex/gpt-6-astra` —
    // from `renderer/src/modules/intelligence/model-family-icons.ts`; same trap, same wiring.
    ...MODEL_FAMILY_ICON_CLASSES,
    // Channel icons — the brand mark a filter tab and a group header show for the `codex` or
    // `ollama` a model was listed under; `renderer/src/modules/intelligence/model-source-icons.ts`.
    // Channels the table cannot place draw an initial instead, which needs no class.
    ...MODEL_SOURCE_ICON_CLASSES,
    // CoreBox destination icons, named only in the shared catalog (`src/shared/app-destinations.ts`).
    // Derived from that module so a new destination cannot ship an invisible glyph.
    ...APP_DESTINATION_ICON_CLASSES,
    // The MainWindow command catalog (`modules/shortcuts/main-window-command-catalog.ts`) — the
    // rows ⌘/ lists and the badge on each control. A row is rendered by v-for, so no template names
    // its icon; without these the whole palette draws empty boxes. Derived from the catalog so a
    // command added there cannot ship invisible.
    ...MAIN_WINDOW_COMMAND_ICON_CLASSES,
    // Home push cards (`modules/home-push/icons.ts`): the guide's categories and starter tasks and
    // the 「为你准备」 rows. TxChoiceCard draws them from option data, so no template names a class.
    ...HOME_PUSH_ICON_CLASSES,
    // Built-in Flow targets (`src/shared/flow-target-icons.ts`). Main declares their icons as
    // `ri:<name>` strings that no template ever names, and the flow picker draws them as
    // `i-ri-<name>`. A literal list, since main's modules cannot be evaluated here; its test reads
    // main's sources so a target added there cannot ship an invisible glyph.
    ...BUILTIN_FLOW_TARGET_ICON_CLASSES,
    // OmniPanel's built-in features (`src/shared/omni-panel-builtin-icons.ts`). Main declares their
    // icons as classes in a `.ts` module and the panel's tiles draw them as given, so one that no
    // template happens to name draws an empty box. A literal list for the same reason as the Flow
    // targets'; its test reads main's definitions.
    ...OMNI_PANEL_BUILTIN_ICON_CLASSES,
    // Agent brand marks on the skills and MCP pages
    // (`renderer/src/components/settings/resources/agent-icons.ts`): the agent bar, each row's
    // icon strip and the drawer draw them from inventory data, so no template names a class.
    ...AGENT_ICON_CLASSES,
    // Browser workspace shortcuts, recent cards, and tab favicons
    // (`renderer/src/modules/browser-workspace/tab-presentation.ts`).
    ...BROWSER_TAB_ICON_CLASSES,
    // TxMarkdownEditor slash-menu, callout, and prompt icons (Carbon).
    ...MARKDOWN_EDITOR_ICON_CLASSES
  ],
  theme: SHARED_THEME,
  presets: createSharedPresets(),
  transformers: SHARED_TRANSFORMERS
})
