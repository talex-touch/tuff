<script setup lang="ts">
// Docs template: the Tuff help center — a contents tree, one article rendered
// from markdown, an "On this page" outline that follows the article's own
// scroller, ⌘K search over articles and their sections, breadcrumbs,
// previous / next, "Was this helpful?", related articles, and who last edited
// the page. The featured article, "Plugin permissions", uses the real
// permission registry and manifest fields; every article is sample content.
//
// TxMarkdownView renders through v-html, which sets the rules here:
// - Its headings carry no id and must not get one: the docs page collects
//   id'd headings for its own outline and scrolls the whole page to them on
//   hashchange. The outline is parsed from the markdown source instead, and
//   matched to the rendered headings by position.
// - Its links are real <a>: one delegated click / auxclick handler keeps them
//   in the template. `#kb:<id>` opens an article; anything else would leave the
//   docs page, so it only reports what the host would open.
// - Nothing scrolls the page: the outline, ⌘K and the scripted tour move the
//   article's own scroller with scrollTo, never scrollIntoView.
import type { CommandPaletteItem } from '@talex-touch/tuffex/command-palette'
import type { TreeKey, TreeNode } from '@talex-touch/tuffex/tree'
import type { ComponentPublicInstance } from 'vue'
import { useIndicatorBox } from '@talex-touch/tuffex/sidebar-nav'
import { hasWindow } from '@talex-touch/utils/env'
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import TemplateFrame from './TemplateFrame.vue'

type Mode = 'narrow' | 'column' | 'wide'
type GroupId = 'start' | 'plugins' | 'clipboard' | 'ai' | 'account' | 'trouble'
type ArticleId
  = | 'welcome'
    | 'corebox'
    | 'shortcuts'
    | 'install'
    | 'permissions'
    | 'manage'
    | 'first-plugin'
    | 'clipboard-history'
    | 'privacy'
    | 'providers'
    | 'ocr'
    | 'devices'
    | 'sync'
    | 'corebox-open'
    | 'search-slow'
type PersonId = 'lq' | 'mo' | 'ks' | 'ac' | 'nh' | 'zy'
type Vote = '' | 'up' | 'down'

interface Bi { zh: string, en: string }

interface Article {
  group: GroupId
  title: Bi
  /** Markdown: one line per paragraph (`breaks: true`), no markup in headings. */
  body: Bi
  days: number
  contributors: PersonId[]
  /** Share of readers who found it helpful, in percent (sample). */
  helpful: number
  badge?: 'new' | 'updated'
  related?: ArticleId[]
}

interface Heading { level: 2 | 3, text: string }

// Scoped-slot values never reach <script setup>. This relays the stage's
// measured size into refs, so layout decisions CSS cannot make can follow it.
const StageSize = defineComponent({
  name: 'StageSize',
  props: {
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
  },
  emits: { resize: (_width: number, _height: number) => true },
  setup(props, { emit }) {
    watch(() => [props.width, props.height] as const, ([width, height]) => emit('resize', width, height), { immediate: true })
    return () => null
  },
})

const { locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))

function L(text: Bi): string {
  return zh.value ? text.zh : text.en
}

function prefersReducedMotion(): boolean {
  return hasWindow() && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function bi(zh: string, en: string): Bi {
  return { zh, en }
}

function md(...lines: string[]): string {
  return lines.join('\n')
}

/* ─── Content ─────────────────────────────────────────────────────────── */

const NOW = Date.UTC(2026, 8, 24, 2, 0)
const DAY = 86_400_000

const PEOPLE: Record<PersonId, { name: Bi, hue: string }> = {
  lq: { name: bi('林乔', 'Lin Qiao'), hue: 'var(--tx-chart-categorical-1, #4290f0)' },
  mo: { name: bi('Mara Okafor', 'Mara Okafor'), hue: 'var(--tx-chart-categorical-6, #d37536)' },
  ks: { name: bi('佐藤健二', 'Kenji Sato'), hue: 'var(--tx-chart-categorical-5, #50c3b6)' },
  ac: { name: bi('Ava Chen', 'Ava Chen'), hue: 'var(--tx-chart-categorical-3, #e8649d)' },
  nh: { name: bi('Noor Haddad', 'Noor Haddad'), hue: 'var(--tx-chart-categorical-4, #8d58ee)' },
  zy: { name: bi('周屿', 'Zhou Yu'), hue: 'var(--tx-chart-categorical-2, #f5b647)' },
}

const GROUPS: Array<{ id: GroupId, label: Bi, icon: string, articles: ArticleId[] }> = [
  { id: 'start', label: bi('快速上手', 'Getting started'), icon: 'i-carbon-rocket', articles: ['welcome', 'corebox', 'shortcuts'] },
  { id: 'plugins', label: bi('插件', 'Plugins'), icon: 'i-carbon-plug', articles: ['install', 'permissions', 'manage', 'first-plugin'] },
  { id: 'clipboard', label: bi('剪贴板', 'Clipboard'), icon: 'i-carbon-paste', articles: ['clipboard-history', 'privacy'] },
  { id: 'ai', label: bi('AI 与智能', 'AI and intelligence'), icon: 'i-carbon-machine-learning-model', articles: ['providers', 'ocr'] },
  { id: 'account', label: bi('账户与同步', 'Account and sync'), icon: 'i-carbon-user-avatar', articles: ['devices', 'sync'] },
  { id: 'trouble', label: bi('故障排查', 'Troubleshooting'), icon: 'i-carbon-help', articles: ['corebox-open', 'search-slow'] },
]

const GROUP_BY_ID = new Map(GROUPS.map(group => [group.id, group]))
const ORDER: ArticleId[] = GROUPS.flatMap(group => group.articles)
const FEATURED: ArticleId = 'permissions'
const INITIAL_EXPANDED: GroupId[] = ['start', 'plugins']

// Callout markup: GitHub's `> [!NOTE]` syntax is not converted by marked, so
// the alert is raw HTML with a blank line after it, which lets the markdown
// inside still be parsed. The icon classes sit in this file so UnoCSS sees them.
function callout(kind: 'tip' | 'warning' | 'note', title: string, text: string): string {
  const icon = kind === 'tip' ? 'i-carbon-idea' : kind === 'warning' ? 'i-carbon-warning-alt' : 'i-carbon-information'
  return md(
    `<div class="markdown-alert markdown-alert-${kind}">`,
    `<p class="markdown-alert-title"><span class="${icon}" aria-hidden="true"></span>${title}</p>`,
    '',
    text,
    '',
    '</div>',
  )
}

// The real `plugins/touch-translation/manifest.json`, trimmed to its
// permission fields. The reason is the manifest's own text in both languages.
const MANIFEST_SNIPPET = md(
  '```json',
  '{',
  '  "id": "com.tuffex.translation",',
  '  "version": "1.0.18-beta.4",',
  '  "permissions": {',
  '    "required": ["network.internet", "intelligence.basic", "storage.plugin", "search.root-results"],',
  '    "optional": ["clipboard.write"]',
  '  },',
  '  "permissionReasons": {',
  '    "clipboard.write": "将翻译结果复制到剪贴板"',
  '  }',
  '}',
  '```',
)

const ARTICLES: Record<ArticleId, Article> = {
  'welcome': {
    group: 'start',
    title: bi('欢迎使用 Tuff', 'Welcome to Tuff'),
    days: 30,
    contributors: ['lq', 'mo'],
    helpful: 91,
    body: {
      zh: md(
        'Tuff 是常驻桌面的效率启动器：按下快捷键呼出 CoreBox，在一个输入框里搜索应用、文件、剪贴板和插件。',
        '',
        '## Tuff 是什么',
        '',
        'CoreBox 是 Tuff 的主界面，默认快捷键是 `⌥ Space`（Windows 上是 `Alt Space`）。你输入的内容会同时交给应用、文件、剪贴板历史和已安装的插件，结果按相关度排在一起。',
        '',
        '## 从哪里开始',
        '',
        '- 先读[认识 CoreBox](#kb:corebox)，熟悉搜索和结果操作',
        '- 到[插件商店](#kb:install)装几个常用插件',
        '- 常用按键见[快捷键速查](#kb:shortcuts)',
      ),
      en: md(
        'Tuff is a launcher that lives on your desktop: press a shortcut to bring up CoreBox and search apps, files, your clipboard and plugins from one field.',
        '',
        '## What Tuff is',
        '',
        'CoreBox is Tuff’s main window. The default shortcut is `⌥ Space` (`Alt Space` on Windows). What you type goes to apps, files, clipboard history and your installed plugins at once, and the results are ranked together.',
        '',
        '## Where to start',
        '',
        '- Read [Meet CoreBox](#kb:corebox) to learn searching and acting on results',
        '- Install a few everyday plugins from the [plugin store](#kb:install)',
        '- Keep [Keyboard shortcuts](#kb:shortcuts) handy',
      ),
    },
  },
  'corebox': {
    group: 'start',
    title: bi('认识 CoreBox', 'Meet CoreBox'),
    days: 12,
    contributors: ['ks', 'lq'],
    helpful: 88,
    body: {
      zh: md(
        '## 打开与搜索',
        '',
        '按 `⌥ Space` 呼出 CoreBox，直接输入即可搜索。`↑` `↓` 选择结果，`↵` 执行，`Esc` 关闭窗口。',
        '',
        '## 插件结果',
        '',
        '插件通过触发词接管输入，比如输入 `fy` 交给翻译插件。插件要把条目推到根结果列表，需要「推送根搜索结果」权限，见[插件权限说明](#kb:permissions)。',
      ),
      en: md(
        '## Opening and searching',
        '',
        'Press `⌥ Space` to bring up CoreBox and start typing. `↑` `↓` pick a result, `↵` runs it and `Esc` closes the window.',
        '',
        '## Plugin results',
        '',
        'A plugin takes over the field through its trigger: typing `fy` hands it to the Translate plugin. To put items in the root results a plugin needs the Push Root Search Results permission; see [Plugin permissions](#kb:permissions).',
      ),
    },
  },
  'shortcuts': {
    group: 'start',
    title: bi('快捷键速查', 'Keyboard shortcuts'),
    days: 45,
    contributors: ['ac'],
    helpful: 94,
    body: {
      zh: md(
        '下面是默认按键，都可以在设置里修改。',
        '',
        '## 全局',
        '',
        '| 操作 | macOS | Windows |',
        '| --- | --- | --- |',
        '| 呼出 CoreBox | <kbd>⌥</kbd> <kbd>Space</kbd> | <kbd>Alt</kbd> <kbd>Space</kbd> |',
        '',
        '## CoreBox 里',
        '',
        '| 操作 | 按键 |',
        '| --- | --- |',
        '| 选择上一个 / 下一个结果 | <kbd>↑</kbd> <kbd>↓</kbd> |',
        '| 执行选中的结果 | <kbd>↵</kbd> |',
        '| 关闭 CoreBox | <kbd>Esc</kbd> |',
      ),
      en: md(
        'These are the defaults; you can change any of them in Settings.',
        '',
        '## Global',
        '',
        '| Action | macOS | Windows |',
        '| --- | --- | --- |',
        '| Open CoreBox | <kbd>⌥</kbd> <kbd>Space</kbd> | <kbd>Alt</kbd> <kbd>Space</kbd> |',
        '',
        '## Inside CoreBox',
        '',
        '| Action | Keys |',
        '| --- | --- |',
        '| Previous / next result | <kbd>↑</kbd> <kbd>↓</kbd> |',
        '| Run the selected result | <kbd>↵</kbd> |',
        '| Close CoreBox | <kbd>Esc</kbd> |',
      ),
    },
  },
  'install': {
    group: 'plugins',
    title: bi('从插件商店安装', 'Install from the store'),
    days: 6,
    contributors: ['mo', 'nh', 'lq'],
    helpful: 89,
    related: ['permissions', 'manage', 'corebox'],
    body: {
      zh: md(
        '## 找到插件',
        '',
        '在插件商店按分类浏览，或直接搜索插件名、功能和触发词。卡片上会标出官方插件和发布渠道：`RELEASE`、`BETA` 或 `SNAPSHOT`。',
        '',
        '## 安装与授权',
        '',
        '点「安装」后，Tuff 会下载插件包并校验签名，再请你确认插件需要的权限。每项权限都附有理由，三个选项的含义见[插件权限说明](#kb:permissions)。',
        '',
        '## 装好之后',
        '',
        '插件会立即出现在 CoreBox 里：输入它的触发词即可，比如翻译的 `fy`、截图翻译的 `s-fy`。',
      ),
      en: md(
        '## Finding a plugin',
        '',
        'Browse the plugin store by category, or search for a name, a feature or a trigger. Cards mark official plugins and the release channel: `RELEASE`, `BETA` or `SNAPSHOT`.',
        '',
        '## Installing and granting',
        '',
        'After you press Install, Tuff downloads the package and verifies its signature, then asks you to confirm the permissions the plugin needs. Each one comes with a reason; the three choices are explained in [Plugin permissions](#kb:permissions).',
        '',
        '## Once it is installed',
        '',
        'The plugin shows up in CoreBox straight away: type its trigger, such as `fy` for Translate or `s-fy` for screenshot translation.',
      ),
    },
  },
  'permissions': {
    group: 'plugins',
    title: bi('插件权限说明', 'Plugin permissions'),
    days: 4,
    contributors: ['lq', 'mo', 'ks'],
    helpful: 86,
    badge: 'updated',
    related: ['install', 'manage', 'first-plugin'],
    body: {
      zh: md(
        '插件在 `manifest.json` 里声明需要的权限，安装时由你授权，之后随时可以撤销。这篇说明权限从哪里来、风险等级怎么分，以及安装时每个选项的含义。',
        '',
        '## 权限从哪里来',
        '',
        '每个插件在清单的 `permissions` 里分两组声明：`required` 是运行必需的，`optional` 在用到时才会询问。每一项都要在 `permissionReasons` 里写明理由，商店和安装确认框会原样展示。下面是翻译插件的清单片段：',
        '',
        MANIFEST_SNIPPET,
        '',
        '## 风险等级',
        '',
        'Tuff 把每项权限归入低、中、高三档风险，安装确认框用同样的颜色标出。常见的几项：',
        '',
        '| 权限 | 名称 | 风险 |',
        '| --- | --- | --- |',
        '| `clipboard.write` | 写入剪贴板 | 低 |',
        '| `storage.plugin` | 插件存储 | 低 |',
        '| `clipboard.read` | 读取剪贴板 | 中 |',
        '| `fs.read` | 读取文件 | 中 |',
        '| `network.internet` | 互联网访问 | 中 |',
        '| `fs.write` | 写入文件 | 高 |',
        '| `system.shell` | 执行命令 | 高 |',
        '| `search.root-results` | 推送根搜索结果 | 高 |',
        '',
        '### 高风险权限',
        '',
        callout('warning', '注意', '带 `system.shell` 或 `fs.write` 的插件可以执行命令、改写文件，只从可信来源安装。'),
        '',
        '`search.root-results` 同样属于高风险：插件可以把条目推到 CoreBox 的根结果列表里，和系统结果排在一起。',
        '',
        '## 安装时的授权选择',
        '',
        '安装确认框列出插件需要的全部权限和理由，你有三个选择：',
        '',
        '- **始终允许**：授权一直有效，直到你撤销',
        '- **仅本次会话**：退出 Tuff 后失效，下次使用时重新询问',
        '- **拒绝安装**：不安装插件，也不保留任何授权',
        '',
        callout('tip', '提示', '临时试用一个插件时，选「仅本次会话」。'),
        '',
        '### 非官方来源',
        '',
        '商店之外的插件包在权限确认之前还会多一步：「插件「快速取色」来自非官方来源，确定继续安装吗？」确认之后才进入权限确认。',
        '',
        '## 撤销与审计',
        '',
        '在插件详情的「权限」页可以随时撤销单项授权；插件下次用到这项能力时会重新询问。',
        '',
        '## 开发者须知',
        '',
        '提交之前，先在本地检查清单和权限声明：',
        '',
        '```bash',
        'tuff validate',
        'tuff scan',
        '```',
        '',
        '从零开始写插件，见[开发第一个插件](#kb:first-plugin)；完整的清单字段见 [Tuff 开发者文档](https://tuff.tagzxia.com/docs/dev)。',
      ),
      en: md(
        'Plugins declare the permissions they need in `manifest.json`; you grant them at install time and can revoke them whenever you like. This page covers where permissions come from, how risk is rated, and what each install choice means.',
        '',
        '## Where permissions come from',
        '',
        'Each plugin lists two groups under `permissions` in its manifest: `required` ones it cannot run without, and `optional` ones it asks for when needed. Every entry needs a reason in `permissionReasons`, which the store and the install dialog show word for word. Here is the Translate plugin’s manifest, trimmed:',
        '',
        MANIFEST_SNIPPET,
        '',
        '## Risk levels',
        '',
        'Tuff rates every permission low, medium or high risk, and the install dialog marks them in the same colours. The common ones:',
        '',
        '| Permission | Name | Risk |',
        '| --- | --- | --- |',
        '| `clipboard.write` | Write Clipboard | Low |',
        '| `storage.plugin` | Plugin Storage | Low |',
        '| `clipboard.read` | Read Clipboard | Medium |',
        '| `fs.read` | Read Files | Medium |',
        '| `network.internet` | Internet Access | Medium |',
        '| `fs.write` | Write Files | High |',
        '| `system.shell` | Execute Commands | High |',
        '| `search.root-results` | Push Root Search Results | High |',
        '',
        '### High-risk permissions',
        '',
        callout('warning', 'Warning', 'A plugin with `system.shell` or `fs.write` can run commands and rewrite files. Only install one from a source you trust.'),
        '',
        '`search.root-results` is high risk too: it lets a plugin put items in CoreBox’s root results, right next to the system’s own.',
        '',
        '## Choosing at install time',
        '',
        'The install dialog lists every permission the plugin needs, with its reason, and offers three choices:',
        '',
        '- **Always allow**: the grant lasts until you revoke it',
        '- **Allow this session**: it ends when you quit Tuff, and you are asked again next time',
        '- **Reject install**: the plugin is not installed and nothing is granted',
        '',
        callout('tip', 'Tip', 'Just trying a plugin out? Pick Allow this session.'),
        '',
        '### Unofficial sources',
        '',
        'A package from outside the store adds one step before the permission dialog: “"Quick Color" comes from an unofficial source. Proceed with installation?” The permission dialog follows only once you confirm.',
        '',
        '## Revoking and auditing',
        '',
        'The Permissions tab in a plugin’s details lets you revoke any single grant; the plugin asks again the next time it needs that capability.',
        '',
        '## For developers',
        '',
        'Check the manifest and its permission declarations locally before you submit:',
        '',
        '```bash',
        'tuff validate',
        'tuff scan',
        '```',
        '',
        'Starting from scratch? See [Build your first plugin](#kb:first-plugin). Every manifest field is covered in the [Tuff developer docs](https://tuff.tagzxia.com/docs/dev).',
      ),
    },
  },
  'manage': {
    group: 'plugins',
    title: bi('管理与更新插件', 'Manage and update plugins'),
    days: 9,
    contributors: ['nh', 'ac'],
    helpful: 84,
    related: ['install', 'permissions', 'search-slow'],
    body: {
      zh: md(
        '## 查看更新',
        '',
        '在插件商店的「已安装」页点「检查更新」，有新版本的插件会排在最前面。',
        '',
        '## 更新时会发生什么',
        '',
        '更新会停止当前运行的插件，删除旧版本并安装新版本，完成后自动重新启用。新版本多出的权限会在确认框里单独列出。',
        '',
        '## 停用与卸载',
        '',
        '停用会保留插件和它的数据；卸载会删除插件文件及其缓存数据。',
      ),
      en: md(
        '## Checking for updates',
        '',
        'On the Installed page of the plugin store, press Check for updates; plugins with a new version move to the top.',
        '',
        '## What an update does',
        '',
        'An update stops the running plugin, removes the old version and installs the new one, then re-enables it automatically. Permissions the new version adds are listed separately in the confirmation.',
        '',
        '## Disabling and uninstalling',
        '',
        'Disabling keeps the plugin and its data; uninstalling removes the plugin files and their cached data.',
      ),
    },
  },
  'first-plugin': {
    group: 'plugins',
    title: bi('开发第一个插件', 'Build your first plugin'),
    days: 2,
    contributors: ['ks', 'zy', 'ac', 'mo'],
    helpful: 92,
    badge: 'new',
    related: ['permissions', 'install', 'corebox'],
    body: {
      zh: md(
        '用 Tuff CLI 几分钟就能搭好一个插件项目。',
        '',
        '## 创建项目',
        '',
        '```bash',
        'tuff create my-plugin',
        'cd my-plugin',
        '```',
        '',
        '清单文件 `manifest.json` 声明插件的 id、功能和触发词；先导脚本 `index.js` 负责注册能力、处理回调。',
        '',
        '## 本地调试',
        '',
        '```bash',
        'tuff dev',
        '```',
        '',
        '在 `manifest.json` 里把 `dev.enable` 设为 `true`，Tuff 会从本地开发服务器加载插件；清单或先导脚本改动后自动重新加载。',
        '',
        '## 发布',
        '',
        '```bash',
        'tuff build',
        'tuff publish',
        '```',
        '',
        '发布前先跑 `tuff validate` 检查清单，并给每项权限写好理由，见[插件权限说明](#kb:permissions)。',
      ),
      en: md(
        'With the Tuff CLI a plugin project is up in a few minutes.',
        '',
        '## Create the project',
        '',
        '```bash',
        'tuff create my-plugin',
        'cd my-plugin',
        '```',
        '',
        'The manifest, `manifest.json`, declares the plugin’s id, features and triggers; the prelude script, `index.js`, registers capabilities and handles callbacks.',
        '',
        '## Develop locally',
        '',
        '```bash',
        'tuff dev',
        '```',
        '',
        'Set `dev.enable` to `true` in `manifest.json` and Tuff loads the plugin from your local dev server, reloading it whenever the manifest or the prelude changes.',
        '',
        '## Publish',
        '',
        '```bash',
        'tuff build',
        'tuff publish',
        '```',
        '',
        'Run `tuff validate` on the manifest first, and give every permission a reason; see [Plugin permissions](#kb:permissions).',
      ),
    },
  },
  'clipboard-history': {
    group: 'clipboard',
    title: bi('剪贴板历史', 'Clipboard history'),
    days: 15,
    contributors: ['zy'],
    helpful: 90,
    body: {
      zh: md(
        '## 找回复制过的内容',
        '',
        '装好剪贴板历史插件后，在 CoreBox 输入 `剪贴板` 或 `clipboard-history` 打开历史，可以按文本、图片和文件筛选。',
        '',
        '## 固定与清理',
        '',
        '常用的条目可以固定，固定的条目不会被自动清理。',
      ),
      en: md(
        '## Finding what you copied',
        '',
        'With the Clipboard History plugin installed, type `clipboard-history` in CoreBox to open your history, then filter it by text, images or files.',
        '',
        '## Pinning and cleaning up',
        '',
        'Pin the items you reuse; pinned items are never cleaned up automatically.',
      ),
    },
  },
  'privacy': {
    group: 'clipboard',
    title: bi('敏感内容与隐私', 'Sensitive content and privacy'),
    days: 21,
    contributors: ['lq', 'nh'],
    helpful: 87,
    body: {
      zh: md(
        '## 数据留在哪里',
        '',
        '剪贴板历史只保存在这台设备上。',
        '',
        '## 复制了密码怎么办',
        '',
        '可以在历史里手动删除那一条；需要时也可以暂时停用剪贴板历史插件。',
      ),
      en: md(
        '## Where the data stays',
        '',
        'Clipboard history is kept on this device only.',
        '',
        '## If you copied a password',
        '',
        'Delete that item from the history by hand, or turn the Clipboard History plugin off for a while.',
      ),
    },
  },
  'providers': {
    group: 'ai',
    title: bi('接入自己的 AI 服务', 'Bring your own AI provider'),
    days: 18,
    contributors: ['ac', 'ks'],
    helpful: 81,
    body: {
      zh: md(
        '## 添加服务商',
        '',
        '在设置里添加 AI 服务商并填写密钥；密钥由安全存储保管，不会出现在日志里。',
        '',
        '## 按场景选择模型',
        '',
        '翻译、摘要和问答可以各自指定模型，没有指定的场景使用默认模型。',
      ),
      en: md(
        '## Adding a provider',
        '',
        'Add an AI provider in Settings and enter its key; keys stay in secure storage and never appear in logs.',
        '',
        '## Picking a model per task',
        '',
        'Translation, summaries and answers can each use their own model; anything left unset uses the default.',
      ),
    },
  },
  'ocr': {
    group: 'ai',
    title: bi('截图 OCR 与翻译', 'Screenshot OCR and translation'),
    days: 3,
    contributors: ['ks'],
    helpful: 85,
    badge: 'new',
    body: {
      zh: md(
        '## 截图翻译',
        '',
        '在 CoreBox 输入 `s-fy`，框选屏幕上的文字，译文直接出现在结果里。',
        '',
        '## 识别在哪里完成',
        '',
        'macOS 上用 Apple Vision，Windows 上用系统 OCR，识别在本机完成；系统没有 OCR 时，才会改用你配置的 AI 服务。',
      ),
      en: md(
        '## Screenshot translate',
        '',
        'Type `s-fy` in CoreBox and box the text on screen; the translation appears right in the results.',
        '',
        '## Where recognition happens',
        '',
        'Apple Vision on macOS and the system OCR on Windows, on the machine itself; only without a system OCR does Tuff fall back to the AI provider you configured.',
      ),
    },
  },
  'devices': {
    group: 'account',
    title: bi('登录与设备管理', 'Sign-in and devices'),
    days: 26,
    contributors: ['mo'],
    helpful: 83,
    body: {
      zh: md(
        '## 登录方式',
        '',
        'Tuff 账户支持 Passkey、GitHub、LinuxDO 和邮件魔法链接登录。',
        '',
        '## 管理设备',
        '',
        '账户页列出所有已登录的设备，不再使用的设备可以随时退出。',
      ),
      en: md(
        '## Ways to sign in',
        '',
        'A Tuff account signs in with a passkey, GitHub, LinuxDO or an emailed magic link.',
        '',
        '## Managing devices',
        '',
        'Your account page lists every signed-in device; sign out of any you no longer use.',
      ),
    },
  },
  'sync': {
    group: 'account',
    title: bi('处理同步冲突', 'Resolving sync conflicts'),
    days: 33,
    contributors: ['nh', 'zy'],
    helpful: 79,
    body: {
      zh: md(
        '## 冲突从哪里来',
        '',
        '两台设备离线时改了同一项设置，重新联网后就会出现冲突。',
        '',
        '## 保留哪一份',
        '',
        'Tuff 会列出两边的版本和修改时间，由你决定保留哪一份。',
      ),
      en: md(
        '## Where conflicts come from',
        '',
        'Two devices change the same setting while offline; once both are back online, the edits conflict.',
        '',
        '## Keeping one version',
        '',
        'Tuff lists both versions with the time each was changed, and you choose which one to keep.',
      ),
    },
  },
  'corebox-open': {
    group: 'trouble',
    title: bi('CoreBox 打不开', 'CoreBox won’t open'),
    days: 40,
    contributors: ['zy', 'lq'],
    helpful: 76,
    body: {
      zh: md(
        '## 检查快捷键',
        '',
        '如果 `⌥ Space` 被别的应用占用，CoreBox 可能不会弹出。换一个快捷键，或先退出冲突的应用。',
        '',
        '## 重新启动',
        '',
        '退出并重新打开 Tuff；问题仍在时，附上日志向我们反馈。',
      ),
      en: md(
        '## Check the shortcut',
        '',
        'If another app has taken `⌥ Space`, CoreBox may not appear. Pick another shortcut, or quit the app that holds it.',
        '',
        '## Restart',
        '',
        'Quit and reopen Tuff. If the problem stays, send us feedback with the logs attached.',
      ),
    },
  },
  'search-slow': {
    group: 'trouble',
    title: bi('搜索变慢', 'Search feels slow'),
    days: 11,
    contributors: ['ac'],
    helpful: 80,
    body: {
      zh: md(
        '## 看看索引',
        '',
        '第一次建立文件索引时搜索会稍慢，索引完成后就会恢复。',
        '',
        '## 停用不用的插件',
        '',
        '每个推送根结果的插件都会参与搜索，停用不常用的插件可以减轻负担。',
      ),
      en: md(
        '## Check the index',
        '',
        'Search is slower while the first file index is being built, and recovers once it finishes.',
        '',
        '## Turn off plugins you don’t use',
        '',
        'Every plugin that pushes root results takes part in each search; disabling the ones you rarely use lightens the load.',
      ),
    },
  },
}

function isArticleId(value: string | undefined): value is ArticleId {
  return !!value && value in ARTICLES
}

/** `##` / `###` lines outside code fences, in order. */
function parseHeadings(markdown: string): Heading[] {
  const headings: Heading[] = []
  let fenced = false
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) {
      fenced = !fenced
      continue
    }
    const match = fenced ? null : /^(#{2,3}) (.+)$/.exec(line)
    if (match)
      headings.push({ level: match[1]!.length === 2 ? 2 : 3, text: match[2]!.trim() })
  }
  return headings
}

function readMinutes(markdown: string, chinese: boolean): number {
  const text = markdown.replace(/```[\s\S]*?```/g, '').replace(/<[^>]+>/g, '')
  const units = chinese ? text.replace(/\s+/g, '').length / 400 : text.split(/\s+/).filter(Boolean).length / 200
  return Math.max(1, Math.round(units))
}

/* ─── Copy ────────────────────────────────────────────────────────────── */

const zhCopy = {
  frameTitle: '三栏知识库',
  brand: 'Tuff 帮助中心',
  search: '搜索文档…',
  searchLabel: '搜索帮助中心（⌘K）',
  openNav: '打开目录',
  closeNav: '关闭目录',
  navLabel: '帮助中心目录',
  navTitle: '目录',
  filter: '筛选目录',
  filterEmpty: '没有匹配的文章',
  home: '帮助中心',
  outline: '本页目录',
  outlineMenu: (heading: string) => `本页目录：${heading}`,
  articleLabel: (title: string) => `文章：${title}`,
  people: (first: string, count: number) => (count > 1 ? `${first}等 ${count} 人` : first),
  meta: (people: string, date: string, minutes: number) => `${people}编辑 · 更新于 ${date} · ${minutes} 分钟阅读`,
  readTime: (minutes: number) => `${minutes} 分钟阅读`,
  updated: (date: string) => `更新于 ${date}`,
  badges: { new: '新', updated: '已更新' },
  feedback: {
    title: '这篇文章有帮助吗？',
    label: '文章反馈',
    up: '有帮助',
    down: '没帮助',
    share: (percent: number) => `${percent}% 的读者觉得有帮助（示例数据）`,
    reasonsTitle: '哪里可以改进？',
    reasons: { outdated: '内容过时', example: '缺少示例', steps: '步骤有误' },
    note: '补充说明（可选）',
    submit: '提交反馈',
    thanks: '谢谢，反馈已记录（示例）',
    received: '已收到你的反馈，谢谢。',
  },
  pager: { label: '上一篇与下一篇', prev: '上一篇', next: '下一篇' },
  related: '相关文章',
  external: (href: string) => `宿主会在浏览器中打开：${href}`,
  edit: '编辑此页',
  editHint: '宿主会打开这篇文章的编辑页（示例）',
  sample: '示例内容：文章为模板演示；权限名称与风险等级取自仓库的权限注册表。',
  palette: {
    label: '搜索帮助中心',
    placeholder: '搜索文章或章节…',
    empty: '没有匹配的文章或章节',
    keys: { move: '选择', open: '打开', close: '关闭' },
    feedback: '跳到「这篇文章有帮助吗」',
    home: '回到「欢迎使用 Tuff」',
    actions: '操作',
  },
  toast: { label: '操作结果', dismiss: '关闭提示' },
}

const enCopy: typeof zhCopy = {
  frameTitle: 'Three-pane docs',
  brand: 'Tuff help center',
  search: 'Search the docs…',
  searchLabel: 'Search the help center (⌘K)',
  openNav: 'Open contents',
  closeNav: 'Close contents',
  navLabel: 'Help center contents',
  navTitle: 'Contents',
  filter: 'Filter contents',
  filterEmpty: 'No matching articles',
  home: 'Help center',
  outline: 'On this page',
  outlineMenu: (heading: string) => `On this page: ${heading}`,
  articleLabel: (title: string) => `Article: ${title}`,
  people: (first: string, count: number) => (count > 2 ? `${first} and ${count - 1} others` : count === 2 ? `${first} and 1 other` : first),
  meta: (people: string, date: string, minutes: number) => `Edited by ${people} · Updated ${date} · ${minutes} min read`,
  readTime: (minutes: number) => `${minutes} min read`,
  updated: (date: string) => `Updated ${date}`,
  badges: { new: 'New', updated: 'Updated' },
  feedback: {
    title: 'Was this article helpful?',
    label: 'Article feedback',
    up: 'Yes',
    down: 'No',
    share: (percent: number) => `${percent}% of readers found it helpful (sample data)`,
    reasonsTitle: 'What could be better?',
    reasons: { outdated: 'Out of date', example: 'Needs an example', steps: 'Steps are wrong' },
    note: 'Anything else? (optional)',
    submit: 'Send feedback',
    thanks: 'Thanks, your feedback was recorded (sample)',
    received: 'Feedback received. Thank you.',
  },
  pager: { label: 'Previous and next article', prev: 'Previous', next: 'Next' },
  related: 'Related articles',
  external: (href: string) => `The host would open ${href} in the browser`,
  edit: 'Edit this page',
  editHint: 'The host would open this article in the editor (sample)',
  sample: 'Sample content: the articles are a template demo; permission names and risk levels come from the repo’s permission registry.',
  palette: {
    label: 'Search the help center',
    placeholder: 'Search articles and sections…',
    empty: 'No matching articles or sections',
    keys: { move: 'Move', open: 'Open', close: 'Close' },
    feedback: 'Jump to “Was this article helpful?”',
    home: 'Go to Welcome to Tuff',
    actions: 'Actions',
  },
  toast: { label: 'Result', dismiss: 'Dismiss' },
}

const copy = computed(() => (zh.value ? zhCopy : enCopy))

const dateFormat = computed(() => new Intl.DateTimeFormat(zh.value ? 'zh-CN' : 'en', { month: 'short', day: 'numeric', timeZone: 'Asia/Shanghai' }))

function personColors(id: PersonId): { bg: string, ink: string } {
  const hue = PEOPLE[id].hue
  return {
    bg: `color-mix(in srgb, ${hue} 22%, var(--tx-bg-color, #fff))`,
    ink: `color-mix(in srgb, ${hue} 70%, var(--tx-text-color-primary, #303133))`,
  }
}

/* ─── Stage ───────────────────────────────────────────────────────────── */

const stageWidth = ref(0)

function onStageResize(width: number): void {
  stageWidth.value = width
}

const mode = computed<Mode>(() => {
  const width = stageWidth.value
  if (!width)
    return 'column'
  if (width < 640)
    return 'narrow'
  return width < 960 ? 'column' : 'wide'
})

/* ─── State ───────────────────────────────────────────────────────────── */

const articleId = ref<ArticleId>(FEATURED)
const expanded = ref<TreeKey[]>([...INITIAL_EXPANDED])
const navQuery = ref('')
const navOpen = ref(false)
const paletteOpen = ref(false)
const activeIndex = ref(0)
const progress = ref(0)
const feedback = reactive({ vote: '' as Vote, outdated: false, example: false, steps: false, note: '', sent: false })

const rootRef = ref<HTMLElement | null>(null)
const scrollerRef = ref<HTMLElement | null>(null)
const bodyRef = ref<HTMLElement | null>(null)
const titleRef = ref<HTMLElement | null>(null)
const feedbackRef = ref<HTMLElement | null>(null)
const navRef = ref<HTMLElement | null>(null)
const menuButtonRef = ref<HTMLButtonElement | null>(null)
const searchButtonRef = ref<HTMLButtonElement | null>(null)
const tocButtonRef = ref<HTMLButtonElement | null>(null)
const outlineRef = ref<HTMLElement | null>(null)

const article = computed(() => ARTICLES[articleId.value])
const group = computed(() => GROUP_BY_ID.get(article.value.group)!)
const markdown = computed(() => L(article.value.body))
const outline = computed(() => parseHeadings(markdown.value))
const currentHeading = computed(() => outline.value[activeIndex.value]?.text ?? L(article.value.title))

const treeNodes = computed<TreeNode[]>(() => GROUPS.map(item => ({
  key: item.id,
  label: L(item.label),
  icon: item.icon,
  children: item.articles.map(id => ({ key: id, label: L(ARTICLES[id].title) })),
})))

const crumbs = computed(() => [
  { label: copy.value.home },
  { label: L(group.value.label) },
  { label: L(article.value.title) },
])

const contributors = computed(() => article.value.contributors)
const metaLine = computed(() => {
  const names = contributors.value.map(id => L(PEOPLE[id].name))
  const people = copy.value.people(names[0] ?? '', names.length)
  return copy.value.meta(people, dateFormat.value.format(NOW - article.value.days * DAY), readMinutes(markdown.value, zh.value))
})

const neighbours = computed(() => {
  const index = ORDER.indexOf(articleId.value)
  return { prev: ORDER[index - 1], next: ORDER[index + 1] }
})

const relatedArticles = computed<ArticleId[]>(() => {
  const own = article.value.related
  if (own)
    return own
  const siblings = group.value.articles.filter(id => id !== articleId.value)
  return [...siblings, ...ORDER.filter(id => id !== articleId.value && !siblings.includes(id))].slice(0, 3)
})

function groupLabelOf(id: ArticleId): string {
  return L(GROUP_BY_ID.get(ARTICLES[id].group)!.label)
}

/* ─── Toast ───────────────────────────────────────────────────────────── */

const toast = reactive({ open: false, text: '', icon: 'i-carbon-checkmark-outline' })
let toastTimer: ReturnType<typeof setTimeout> | undefined
// Every toast closes by itself; only a pointer or keyboard focus resting on
// it holds it open, and it closes shortly after both have left.
let toastHovered = false
let toastFocused = false

function armToast(ms: number): void {
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.open = false
  }, ms)
}

function notify(text: string, icon: string): void {
  toast.text = text
  toast.icon = icon
  toast.open = true
  if (toastHovered || toastFocused)
    clearTimeout(toastTimer)
  else
    armToast(4000)
}

function holdToast(kind: 'hover' | 'focus'): void {
  if (kind === 'hover')
    toastHovered = true
  else
    toastFocused = true
  clearTimeout(toastTimer)
}

function releaseToast(kind: 'hover' | 'focus'): void {
  if (kind === 'hover')
    toastHovered = false
  else
    toastFocused = false
  if (toast.open && !toastHovered && !toastFocused)
    armToast(2000)
}

function onToastFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null
  if (!next || !(event.currentTarget as HTMLElement).contains(next))
    releaseToast('focus')
}

function closeToast(): void {
  clearTimeout(toastTimer)
  toast.open = false
  toastHovered = false
  toastFocused = false
}

/* ─── Headings and the outline ────────────────────────────────────────── */

// Rendered headings, matched to the parsed outline by position, and their
// offsets inside the article scroller. Rebuilt whenever the markdown output
// changes — the sanitizer loads asynchronously, and switching an article or
// the language swaps the whole body — and re-measured on resize.
let headingEls: HTMLElement[] = []
let offsets: number[] = []
let rebuildFrame = 0
let scrollFrame = 0
let bodyObserver: MutationObserver | null = null
let sizeObserver: ResizeObserver | null = null
/** A heading the reader (or the tour) jumped to: it stays active until the reader scrolls. */
let lockIndex: number | null = null
let pendingHeading: number | null = null

/** Room left above a heading scrolled to the top of the article. */
const HEADING_GAP = 12
/** Keys that scroll the article when it (or something in it) has focus. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

function measure(): void {
  const scroller = scrollerRef.value
  if (!scroller) {
    offsets = []
    return
  }
  const origin = scroller.getBoundingClientRect().top - scroller.scrollTop
  offsets = headingEls.map(element => element.getBoundingClientRect().top - origin)
}

function syncActive(): void {
  const scroller = scrollerRef.value
  if (lockIndex !== null) {
    activeIndex.value = lockIndex
    return
  }
  if (!scroller || !offsets.length) {
    activeIndex.value = 0
    return
  }
  const probe = scroller.scrollTop + 32
  let index = 0
  for (let position = 0; position < offsets.length; position += 1) {
    if (offsets[position]! > probe)
      break
    index = position
  }
  // At the very end the last section is the one being read, even when it is
  // too short to reach the top.
  if (scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2)
    index = offsets.length - 1
  activeIndex.value = index
}

function updateProgress(): void {
  const scroller = scrollerRef.value
  if (!scroller)
    return
  const room = scroller.scrollHeight - scroller.clientHeight
  progress.value = room > 0 ? Math.round(scroller.scrollTop / room * 100) : 0
}

function invalidateHeadings(): void {
  headingEls = []
  offsets = []
}

function rebuild(): void {
  if (!hasWindow())
    return
  cancelAnimationFrame(rebuildFrame)
  rebuildFrame = requestAnimationFrame(() => {
    rebuildFrame = 0
    const body = bodyRef.value
    const found = body ? [...body.querySelectorAll<HTMLElement>('.markdown-body h2, .markdown-body h3')] : []
    headingEls = found.slice(0, outline.value.length)
    measure()
    realignLock()
    syncActive()
    updateProgress()
    measureIndicator()
    if (!offsets.length)
      return
    if (pendingHeading !== null) {
      const index = pendingHeading
      pendingHeading = null
      scrollToHeading(index)
    }
    if (tourPending)
      runTour()
  })
}

function onScroll(): void {
  if (scrollFrame)
    return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    syncActive()
    updateProgress()
  })
}

function scrollToHeading(index: number, smooth = true): void {
  const scroller = scrollerRef.value
  const top = offsets[index]
  if (!scroller || top === undefined)
    return
  lockIndex = index
  activeIndex.value = index
  scroller.scrollTo({ top: Math.max(0, top - HEADING_GAP), behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto' })
}

// A jumped-to heading owns the scroll position until the reader scrolls. When
// the article reflows — the stage expanding or collapsing, the column changing
// width — TemplateFrame puts back the old pixel offset, which no longer lands
// on the heading; it goes back to the top instead, instantly.
function realignLock(): void {
  const scroller = scrollerRef.value
  const top = lockIndex === null ? undefined : offsets[lockIndex]
  if (!scroller || top === undefined)
    return
  const target = Math.max(0, top - HEADING_GAP)
  if (Math.abs(scroller.scrollTop - target) > 1)
    scroller.scrollTop = target
}

function releaseLock(): void {
  if (lockIndex === null)
    return
  lockIndex = null
  syncActive()
}

/** Input that scrolls the article hands the position back to the reader. */
function isArticleTarget(target: EventTarget | null): boolean {
  return target instanceof Node && !!scrollerRef.value?.contains(target)
}

function scrollToFeedback(): void {
  const scroller = scrollerRef.value
  const target = feedbackRef.value
  if (!scroller || !target)
    return
  const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
  scroller.scrollTo({ top: Math.max(0, top - HEADING_GAP), behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
}

// The menu item that held focus is gone once the menu closes; the trigger,
// which now names the chosen section, takes it back.
function onTocSelect(index: number): void {
  scrollToHeading(index)
  void nextTick(() => tocButtonRef.value?.focus({ preventScroll: true }))
}

// The sliding marker in the wide outline, measured the way TxSidebarNav
// measures its highlight. The item elements are kept by index; the list is
// rebuilt for every article, so it is cleared before each re-render.
const outlineItems: Array<HTMLElement | undefined> = []

function setOutlineItem(element: Element | ComponentPublicInstance | null, index: number): void {
  outlineItems[index] = element instanceof HTMLElement ? element : undefined
}

const { box: indicatorBox, revealed: indicatorRevealed, measure: measureIndicator } = useIndicatorBox({
  container: outlineRef,
  target: () => outlineItems[activeIndex.value] ?? null,
})

const indicatorStyle = computed(() => ({
  transform: `translateY(${indicatorBox.value?.top ?? 0}px)`,
  height: `${indicatorBox.value?.height ?? 0}px`,
  opacity: indicatorBox.value ? 1 : 0,
}))

watch(articleId, () => {
  outlineItems.length = 0
}, { flush: 'pre' })

/* ─── Links inside the article ────────────────────────────────────────── */

function onBodyClick(event: MouseEvent): void {
  const anchor = (event.target as Element | null)?.closest('a')
  if (!anchor || !bodyRef.value?.contains(anchor))
    return
  // Left click, ⌘ / Ctrl / Shift click and Enter on a focused link all land
  // here; none of them may navigate the docs page.
  event.preventDefault()
  const href = anchor.getAttribute('href') ?? ''
  const target = href.startsWith('#kb:') ? href.slice(4) : ''
  if (isArticleId(target))
    openArticle(target, { focusTitle: true })
  else if (href)
    notify(copy.value.external(href), 'i-carbon-launch')
}

function onBodyAuxClick(event: MouseEvent): void {
  // Middle click would open the link in a new tab.
  if ((event.target as Element | null)?.closest('a'))
    event.preventDefault()
}

/* ─── Navigation ──────────────────────────────────────────────────────── */

function resetFeedback(): void {
  feedback.vote = ''
  feedback.outdated = false
  feedback.example = false
  feedback.steps = false
  feedback.note = ''
  feedback.sent = false
}

function openArticle(id: ArticleId, options: { heading?: number, focusTitle?: boolean } = {}): void {
  cancelTour()
  const changed = id !== articleId.value
  const groupId = ARTICLES[id].group
  if (!expanded.value.includes(groupId))
    expanded.value = [...expanded.value, groupId]
  if (navOpen.value)
    navOpen.value = false
  if (changed) {
    articleId.value = id
    resetFeedback()
    invalidateHeadings()
    lockIndex = null
    activeIndex.value = 0
    pendingHeading = options.heading ?? null
    if (scrollerRef.value)
      scrollerRef.value.scrollTop = 0
    void nextTick(rebuild)
  }
  else if (options.heading !== undefined) {
    scrollToHeading(options.heading)
  }
  // Only ever from the reader's own click or key press.
  if (options.focusTitle)
    void nextTick(() => titleRef.value?.focus({ preventScroll: true }))
}

function onTreeSelect(payload: { key: TreeKey, node: TreeNode }): void {
  const key = String(payload.key)
  if (payload.node.children?.length) {
    const open = expanded.value.includes(key)
    expanded.value = open ? expanded.value.filter(item => item !== key) : [...expanded.value, key]
    return
  }
  // From the slide-over panel the tree goes inert as it closes, so focus
  // follows the reader into the article.
  if (isArticleId(key))
    openArticle(key, { focusTitle: mode.value === 'narrow' })
}

function onCrumb(_item: unknown, index: number): void {
  if (index === 0)
    openArticle('welcome', { focusTitle: true })
  else if (index === 1 && group.value.articles[0])
    openArticle(group.value.articles[0], { focusTitle: true })
}

function openNav(): void {
  navOpen.value = true
  void nextTick(() => navRef.value?.focus({ preventScroll: true }))
}

function closeNav(): void {
  if (!navOpen.value)
    return
  navOpen.value = false
  void nextTick(() => menuButtonRef.value?.focus({ preventScroll: true }))
}

watch(mode, (next) => {
  if (next !== 'narrow')
    navOpen.value = false
  void nextTick(rebuild)
})

/* ─── ⌘K ──────────────────────────────────────────────────────────────── */

const commands = computed<CommandPaletteItem[]>(() => {
  const list: CommandPaletteItem[] = []
  for (const id of ORDER) {
    const item = ARTICLES[id]
    list.push({ id: `a:${id}`, title: L(item.title), description: groupLabelOf(id), icon: 'i-carbon-document', keywords: [item.title.zh, item.title.en] })
  }
  for (const id of ORDER) {
    const title = L(ARTICLES[id].title)
    parseHeadings(L(ARTICLES[id].body)).forEach((heading, index) => {
      list.push({ id: `h:${id}:${index}`, title: heading.text, description: title, icon: 'i-carbon-text-link' })
    })
  }
  list.push(
    { id: 'x:feedback', title: copy.value.palette.feedback, description: copy.value.palette.actions, icon: 'i-carbon-thumbs-up' },
    { id: 'x:home', title: copy.value.palette.home, description: copy.value.palette.actions, icon: 'i-carbon-home' },
  )
  return list
})

function openPalette(): void {
  cancelTour()
  paletteOpen.value = true
}

function onCommand(item: CommandPaletteItem): void {
  const [kind, id, index] = item.id.split(':')
  if (kind === 'a' && isArticleId(id))
    openArticle(id)
  else if (kind === 'h' && isArticleId(id))
    openArticle(id, { heading: Number(index) })
  else if (id === 'feedback')
    scrollToFeedback()
  else if (id === 'home')
    openArticle('welcome')
}

// TxCommandPalette does not restore focus; hand it back to the trigger.
function onPaletteClose(): void {
  void nextTick(() => searchButtonRef.value?.focus({ preventScroll: true }))
}

/* ─── Feedback ────────────────────────────────────────────────────────── */

function onVote(value: string | number | Array<string | number>): void {
  const vote = String(value) as Vote
  feedback.vote = vote
  feedback.sent = vote === 'up'
  if (vote === 'up')
    notify(copy.value.feedback.thanks, 'i-carbon-thumbs-up')
}

function submitFeedback(): void {
  feedback.sent = true
  notify(copy.value.feedback.thanks, 'i-carbon-chat')
}

/* ─── Keyboard ────────────────────────────────────────────────────────── */

function onRootKeydown(event: KeyboardEvent): void {
  cancelTour()
  if (SCROLL_KEYS.has(event.key) && isArticleTarget(event.target))
    releaseLock()
  // Bound to this root, not window: the docs site owns ⌘K on window for its
  // own search and skips a press a handler before it has claimed.
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    openPalette()
    return
  }
  if (event.key === 'Escape' && !event.defaultPrevented && navOpen.value) {
    // Closing the panel is this press's whole job; the overlay stays open.
    event.preventDefault()
    closeNav()
  }
}

/** Pointer, wheel or touch: the tour stops; inside the article it also scrolls, so a jumped-to heading lets go. */
function onRootInput(event: Event): void {
  cancelTour()
  if (isArticleTarget(event.target))
    releaseLock()
}

/* ─── Scripted tour ───────────────────────────────────────────────────── */

// On first sight the article scrolls itself to "Risk levels", then to
// "Choosing at install time", and stops. It only moves its own scroller, and
// any reader input inside the template cancels it. Reduced motion lands on the
// final section straight away.
const tourTimers = new Set<ReturnType<typeof setTimeout>>()
let entered = false
let tourPending = false
let interacted = false

function clearTour(): void {
  for (const timer of tourTimers)
    clearTimeout(timer)
  tourTimers.clear()
  tourPending = false
}

function tourLater(ms: number, run: () => void): void {
  const timer = setTimeout(() => {
    tourTimers.delete(timer)
    run()
  }, ms)
  tourTimers.add(timer)
}

function runTour(): void {
  tourPending = false
  if (interacted || articleId.value !== FEATURED)
    return
  const sections = outline.value.flatMap((heading, index) => (heading.level === 2 ? [index] : []))
  const second = sections[1]
  const third = sections[2]
  if (second === undefined || third === undefined)
    return
  if (prefersReducedMotion()) {
    scrollToHeading(third, false)
    return
  }
  tourLater(1200, () => scrollToHeading(second))
  tourLater(3400, () => scrollToHeading(third))
}

function startTour(): void {
  clearTour()
  if (interacted || articleId.value !== FEATURED)
    return
  if (offsets.length)
    runTour()
  else
    tourPending = true
}

/** Any reader input stops the tour; where the article sits is left alone. */
function cancelTour(): void {
  interacted = true
  clearTour()
}

function onEnter(): void {
  entered = true
  startTour()
}

/* ─── Lifecycle ───────────────────────────────────────────────────────── */

function observe(): void {
  bodyObserver?.disconnect()
  sizeObserver?.disconnect()
  const body = bodyRef.value
  const scroller = scrollerRef.value
  if (!body || !scroller || !hasWindow())
    return
  if ('MutationObserver' in window) {
    bodyObserver = new MutationObserver(rebuild)
    bodyObserver.observe(body, { childList: true, subtree: true })
  }
  if ('ResizeObserver' in window) {
    sizeObserver = new ResizeObserver(() => {
      measure()
      realignLock()
      syncActive()
      updateProgress()
    })
    sizeObserver.observe(body)
    sizeObserver.observe(scroller)
  }
  rebuild()
}

onMounted(observe)

function resetDemo(): void {
  clearTour()
  closeToast()
  paletteOpen.value = false
  navOpen.value = false
  navQuery.value = ''
  expanded.value = [...INITIAL_EXPANDED]
  resetFeedback()
  interacted = false
  lockIndex = null
  pendingHeading = null
  articleId.value = FEATURED
  activeIndex.value = 0
  invalidateHeadings()
  if (scrollerRef.value)
    scrollerRef.value.scrollTop = 0
  void nextTick(rebuild)
  if (entered)
    startTour()
}

defineExpose({ resetDemo })

watch(locale, () => resetDemo())

onBeforeUnmount(() => {
  clearTour()
  clearTimeout(toastTimer)
  bodyObserver?.disconnect()
  sizeObserver?.disconnect()
  if (hasWindow()) {
    cancelAnimationFrame(rebuildFrame)
    cancelAnimationFrame(scrollFrame)
  }
})
</script>

<template>
  <TemplateFrame :title="copy.frameTitle" :height="580" @enter="onEnter">
    <template #default="{ width: stageW, height: stageH }">
      <StageSize :width="stageW" :height="stageH" @resize="onStageResize" />
      <div
        ref="rootRef"
        class="relative box-border grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-tx-base text-[13px] text-tx-primary [--docs-line:var(--tx-border-color-lighter)] [--docs-rail:color-mix(in_srgb,var(--tx-bg-color-page)_45%,var(--tx-bg-color))] [--docs-ease:var(--tx-ease-out-strong,cubic-bezier(0.23,1,0.32,1))]"
        :class="mode === 'narrow'
          ? 'grid-cols-[minmax(0,1fr)]'
          : stageW >= 1200
            ? 'grid-cols-[248px_minmax(0,1fr)_232px]'
            : mode === 'wide'
              ? 'grid-cols-[232px_minmax(0,1fr)_212px]'
              : 'grid-cols-[208px_minmax(0,1fr)]'"
        @keydown="onRootKeydown"
        @pointerdown="onRootInput"
        @wheel.passive="onRootInput"
        @touchstart.passive="onRootInput"
      >
        <header
          class="col-span-full row-start-1 flex min-w-0 items-center border-0 border-b border-solid border-tx-subtle"
          :class="mode === 'narrow' ? 'gap-1.5 px-2.5 py-2' : mode === 'wide' ? 'gap-2.5 px-[18px] py-2.5' : 'gap-2.5 px-3.5 py-2.5'"
        >
          <button
            v-if="mode === 'narrow'"
            ref="menuButtonRef"
            type="button"
            class="inline-flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-base text-tx-regular hover:bg-tx-tint focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-1"
            :aria-label="copy.openNav"
            :aria-expanded="navOpen ? 'true' : 'false'"
            @click="openNav"
          >
            <span class="i-carbon-menu" aria-hidden="true" />
          </button>
          <div class="flex min-w-0 shrink-0 items-center gap-2">
            <span
              class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-tx-success-soft text-[15px] text-[color-mix(in_srgb,var(--tx-color-success)_45%,var(--tx-text-color-primary))]"
              aria-hidden="true"
            ><span class="i-carbon-book" /></span>
            <strong class="whitespace-nowrap text-sm font-semibold">{{ copy.brand }}</strong>
          </div>
          <button
            ref="searchButtonRef"
            type="button"
            class="ml-auto box-border flex h-8 cursor-pointer items-center gap-2 rounded-[9px] border-0 bg-tx-tint pl-2.5 pr-1.5 font-inherit text-[13px] text-tx-regular [box-shadow:inset_0_0_0_1px_var(--docs-line)] hover:bg-[var(--tx-fill-color)] focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-1"
            :class="mode === 'narrow' ? 'w-auto min-w-0 flex-1' : mode === 'wide' ? 'w-[380px]' : 'w-[min(300px,50%)]'"
            :aria-label="copy.searchLabel"
            aria-keyshortcuts="Meta+K Control+K"
            @click="openPalette"
          >
            <span class="i-carbon-search shrink-0 text-sm" aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate text-left">{{ copy.search }}</span>
            <TxKbd :class="mode === 'narrow' ? 'hidden' : 'shrink-0'">
              ⌘K
            </TxKbd>
          </button>
        </header>

        <!-- One tree for every width: a column beside the article, or a
             panel that slides over it below 640px (not TxDrawer, which
             would take Tab and Escape on the whole document). -->
        <div
          v-if="mode === 'narrow'"
          class="absolute inset-0 z-[4] bg-[color-mix(in_srgb,var(--tx-bg-color-page)_72%,transparent)] transition-opacity duration-200 ease motion-reduce:transition-none"
          :class="navOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'"
          aria-hidden="true"
          @click="closeNav"
        />
        <aside
          ref="navRef"
          class="flex min-h-0 min-w-0 flex-col bg-tx-base outline-none"
          :class="mode === 'narrow'
            ? [
                'absolute inset-y-0 left-0 z-[5] w-[min(300px,86%)] [box-shadow:var(--tx-elevation-4,5px_10px_30px_rgba(0,0,0,0.14))] motion-reduce:transition-none',
                navOpen
                  ? 'visible translate-x-0 transition-transform duration-[220ms] ease-[var(--docs-ease)]'
                  : 'invisible -translate-x-[104%] [transition:transform_0.22s_var(--docs-ease),visibility_0s_linear_0.22s]',
              ]
            : 'col-start-1 row-start-2 [box-shadow:inset_-1px_0_0_var(--docs-line)]'"
          :aria-label="copy.navLabel"
          :tabindex="mode === 'narrow' ? -1 : undefined"
          :inert="mode === 'narrow' && !navOpen ? true : undefined"
        >
          <div v-if="mode === 'narrow'" class="flex items-center justify-between pl-3.5 pr-2 pt-2.5 text-sm">
            <strong>{{ copy.navTitle }}</strong>
            <button
              type="button"
              class="inline-flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-base text-tx-regular hover:bg-tx-tint focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-1"
              :aria-label="copy.closeNav"
              @click="closeNav"
            >
              <span class="i-carbon-close" aria-hidden="true" />
            </button>
          </div>
          <div class="px-2.5 pb-1.5 pt-2.5">
            <TxSearchInput v-model="navQuery" :placeholder="copy.filter" />
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-3 [&_.tx-tree\_\_list]:gap-px">
            <TxTree
              :nodes="treeNodes"
              :model-value="articleId"
              :expanded-keys="expanded"
              :filter-text="navQuery"
              :indent="14"
              :aria-label="copy.navLabel"
              @update:expanded-keys="expanded = $event"
              @select="onTreeSelect"
            >
              <template #item="{ node, expanded: open, hasChildren, toggleExpand }">
                <div
                  class="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg py-[5px] pr-2 text-[13px] leading-[1.4]"
                  :class="[
                    hasChildren ? 'pl-1.5 font-semibold text-tx-primary hover:bg-tx-tint' : 'pl-5',
                    node.key === articleId
                      ? 'bg-tx-primary-soft font-medium text-[color-mix(in_srgb,var(--tx-color-primary)_55%,var(--tx-text-color-primary))]'
                      : !hasChildren
                        ? 'text-tx-regular hover:bg-tx-tint'
                        : '',
                  ]"
                  :title="node.label"
                >
                  <span
                    v-if="hasChildren"
                    class="i-carbon-chevron-right shrink-0 text-xs text-tx-subtle transition-transform duration-150 ease-[var(--docs-ease)] motion-reduce:transition-none"
                    :class="open ? 'rotate-90' : ''"
                    aria-hidden="true"
                    @click.stop="toggleExpand()"
                  />
                  <span v-if="hasChildren" class="shrink-0 text-sm text-tx-subtle" :class="node.icon" aria-hidden="true" />
                  <span class="min-w-0 truncate">{{ node.label }}</span>
                  <TxBadge
                    v-if="!hasChildren && isArticleId(String(node.key)) && ARTICLES[node.key as ArticleId].badge"
                    class="ml-auto shrink-0"
                    :variant="ARTICLES[node.key as ArticleId].badge === 'new' ? 'primary' : 'success'"
                  >
                    {{ copy.badges[ARTICLES[node.key as ArticleId].badge!] }}
                  </TxBadge>
                </div>
              </template>
              <template #empty>
                <p class="m-0 p-2 text-xs text-tx-subtle">
                  {{ copy.filterEmpty }}
                </p>
              </template>
            </TxTree>
          </div>
        </aside>

        <div
          class="relative row-start-2 flex min-h-0 min-w-0 flex-col"
          :class="mode === 'narrow' ? 'col-start-1' : 'col-start-2'"
        >
          <div class="flex min-w-0 items-center gap-2 py-1.5 pl-2 pr-3">
            <TxBreadcrumb
              class="min-w-0 flex-1 overflow-hidden [&_.tx-breadcrumb\_\_list]:min-w-0 [&_.tx-breadcrumb\_\_link]:whitespace-nowrap [&_.tx-breadcrumb\_\_link]:px-1.5 [&_.tx-breadcrumb\_\_link]:py-[3px] [&_.tx-breadcrumb\_\_link]:text-xs"
              :class="mode === 'narrow' ? '[&_.tx-breadcrumb\_\_item:first-child]:hidden' : ''"
              :items="crumbs"
              @click="onCrumb"
            />
            <TxDropdownMenu v-if="mode !== 'wide' && outline.length" placement="bottom-end" :min-width="220" :max-height="320">
              <template #trigger>
                <button
                  ref="tocButtonRef"
                  type="button"
                  class="inline-flex h-7 max-w-[220px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border-0 bg-tx-tint px-2 font-inherit text-xs text-tx-regular hover:bg-[var(--tx-fill-color)] focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-1"
                  aria-haspopup="menu"
                  :aria-label="copy.outlineMenu(currentHeading)"
                >
                  <span class="i-carbon-list" aria-hidden="true" />
                  <span class="min-w-0 truncate">{{ currentHeading }}</span>
                  <span class="i-carbon-chevron-down shrink-0 text-xs opacity-60" aria-hidden="true" />
                </button>
              </template>
              <TxDropdownItem v-for="(heading, index) in outline" :key="`${articleId}-${index}`" @select="onTocSelect(index)">
                <span :class="heading.level === 3 ? 'pl-3 text-tx-regular' : ''">{{ heading.text }}</span>
                <template v-if="index === activeIndex" #right>
                  <span class="i-carbon-checkmark text-tx-brand" aria-hidden="true" />
                </template>
              </TxDropdownItem>
            </TxDropdownMenu>
          </div>
          <div class="flex h-0.5 shrink-0 bg-[var(--docs-line)] [&>*]:w-full [&_.tx-progress-bar\_\_track]:rounded-none [&_.tx-progress-bar\_\_track]:bg-transparent" aria-hidden="true">
            <TxProgressBar :percentage="progress" height="2px" />
          </div>

          <div
            ref="scrollerRef"
            class="min-h-0 flex-1 overflow-y-auto outline-none focus-visible:[box-shadow:inset_0_0_0_2px_color-mix(in_srgb,var(--tx-color-primary)_40%,transparent)]"
            tabindex="0"
            role="region"
            :aria-label="copy.articleLabel(L(article.title))"
            @scroll.passive="onScroll"
          >
            <article
              class="mx-auto"
              :class="[
                stageW >= 1200 ? 'max-w-[720px]' : 'max-w-[760px]',
                mode === 'narrow' ? 'px-3.5 pb-6 pt-3.5' : mode === 'wide' ? 'px-8 pb-8 pt-[22px]' : 'px-[22px] pb-7 pt-[18px]',
              ]"
            >
              <header class="mb-[18px] flex flex-col gap-1.5">
                <span class="text-xs font-medium text-tx-subtle">{{ L(group.label) }}</span>
                <h2
                  ref="titleRef"
                  class="m-0 font-semibold leading-[1.3] outline-none"
                  :class="mode === 'narrow' ? 'text-[19px]' : 'text-[22px]'"
                  tabindex="-1"
                >
                  {{ L(article.title) }}
                </h2>
                <div class="flex flex-wrap items-center gap-2 text-xs text-tx-subtle">
                  <TxAvatarGroup :max="3" :size="22" :overlap="6">
                    <TxAvatar
                      v-for="id in contributors"
                      :key="id"
                      :name="L(PEOPLE[id].name)"
                      :background-color="personColors(id).bg"
                      :text-color="personColors(id).ink"
                    />
                  </TxAvatarGroup>
                  <span>{{ metaLine }}</span>
                </div>
              </header>

              <!-- Link clicks are delegated here (see onBodyClick). -->
              <div
                ref="bodyRef"
                class="[&_.markdown-body]:bg-transparent [&_.markdown-body]:text-sm [&_.markdown-body]:leading-[1.75] [&_.markdown-body]:text-tx-regular [&_.markdown-body>:first-child]:mt-0 [&_.markdown-body_h2]:mb-2.5 [&_.markdown-body_h2]:mt-7 [&_.markdown-body_h2]:border-0 [&_.markdown-body_h2]:border-b [&_.markdown-body_h2]:border-solid [&_.markdown-body_h2]:border-tx-subtle [&_.markdown-body_h2]:pb-1.5 [&_.markdown-body_h2]:text-lg [&_.markdown-body_h2]:font-semibold [&_.markdown-body_h2]:leading-[1.4] [&_.markdown-body_h2]:text-tx-primary [&_.markdown-body_h3]:mb-2 [&_.markdown-body_h3]:mt-5 [&_.markdown-body_h3]:text-[15px] [&_.markdown-body_h3]:font-semibold [&_.markdown-body_h3]:leading-[1.45] [&_.markdown-body_h3]:text-tx-primary [&_.markdown-body_p]:mb-3 [&_.markdown-body_p]:mt-0 [&_.markdown-body_ul]:mb-3 [&_.markdown-body_ul]:mt-0 [&_.markdown-body_ol]:mb-3 [&_.markdown-body_ol]:mt-0 [&_.markdown-body_table]:mb-3 [&_.markdown-body_table]:mt-0 [&_.markdown-body_table]:text-[13px] [&_.markdown-body_pre]:mb-3 [&_.markdown-body_pre]:mt-0 [&_.markdown-body_pre]:overflow-x-auto [&_.markdown-body_pre]:rounded-[10px] [&_.markdown-body_pre]:border-0 [&_.markdown-body_pre]:bg-tx-recessed [&_.markdown-body_pre]:px-3.5 [&_.markdown-body_pre]:py-3 [&_.markdown-body_pre]:[box-shadow:inset_0_0_0_1px_var(--docs-line)] [&_.markdown-body_pre_code]:text-xs [&_.markdown-body_pre_code]:leading-[1.6] [&_.markdown-body_pre_code]:text-tx-primary [&_.markdown-body_strong]:font-semibold [&_.markdown-body_strong]:text-tx-primary [&_.markdown-body_a]:text-[color-mix(in_srgb,var(--tx-color-primary)_60%,var(--tx-text-color-primary))] [&_.markdown-body_a]:underline [&_.markdown-body_a]:[text-decoration-color:color-mix(in_srgb,var(--tx-color-primary)_45%,transparent)] [&_.markdown-body_a]:underline-offset-[3px] [&_.markdown-body_:not(pre)>code]:rounded-md [&_.markdown-body_:not(pre)>code]:bg-tx-tint [&_.markdown-body_:not(pre)>code]:px-[0.4em] [&_.markdown-body_:not(pre)>code]:py-[0.12em] [&_.markdown-body_:not(pre)>code]:text-[0.9em] [&_.markdown-body_:not(pre)>code]:text-tx-primary [&_.markdown-body_th]:border [&_.markdown-body_th]:border-solid [&_.markdown-body_th]:border-tx-subtle [&_.markdown-body_th]:bg-tx-recessed [&_.markdown-body_th]:px-3 [&_.markdown-body_th]:py-1.5 [&_.markdown-body_th]:font-semibold [&_.markdown-body_th]:text-tx-primary [&_.markdown-body_td]:border [&_.markdown-body_td]:border-solid [&_.markdown-body_td]:border-tx-subtle [&_.markdown-body_td]:px-3 [&_.markdown-body_td]:py-1.5 [&_.markdown-body_tr]:bg-transparent [&_.markdown-body_kbd]:rounded-[5px] [&_.markdown-body_kbd]:border-0 [&_.markdown-body_kbd]:bg-tx-tint [&_.markdown-body_kbd]:px-1.5 [&_.markdown-body_kbd]:py-px [&_.markdown-body_kbd]:text-xs [&_.markdown-body_kbd]:text-tx-primary [&_.markdown-body_kbd]:[box-shadow:inset_0_-1px_0_var(--tx-border-color)] [&_.markdown-alert]:mb-3 [&_.markdown-alert]:mt-0 [&_.markdown-alert]:rounded-r-[10px] [&_.markdown-alert]:border-0 [&_.markdown-alert]:border-l-[3px] [&_.markdown-alert]:border-solid [&_.markdown-alert]:border-l-[var(--tx-color-primary)] [&_.markdown-alert]:bg-tx-primary-soft [&_.markdown-alert]:px-3 [&_.markdown-alert]:py-2.5 [&_.markdown-alert_.markdown-alert-title]:mb-1 [&_.markdown-alert_.markdown-alert-title]:mt-0 [&_.markdown-alert_.markdown-alert-title]:flex [&_.markdown-alert_.markdown-alert-title]:items-center [&_.markdown-alert_.markdown-alert-title]:gap-1.5 [&_.markdown-alert_.markdown-alert-title]:text-[13px] [&_.markdown-alert_.markdown-alert-title]:font-semibold [&_.markdown-alert_.markdown-alert-title]:leading-[1.5] [&_.markdown-alert_.markdown-alert-title]:text-[color-mix(in_srgb,var(--tx-color-primary)_50%,var(--tx-text-color-primary))] [&_.markdown-alert-warning]:border-l-[var(--tx-color-warning)] [&_.markdown-alert-warning]:bg-tx-warning-soft [&_.markdown-alert-warning_.markdown-alert-title]:text-[color-mix(in_srgb,var(--tx-color-warning)_45%,var(--tx-text-color-primary))] [&_.markdown-alert-tip]:border-l-[var(--tx-color-success)] [&_.markdown-alert-tip]:bg-tx-success-soft [&_.markdown-alert-tip_.markdown-alert-title]:text-[color-mix(in_srgb,var(--tx-color-success)_45%,var(--tx-text-color-primary))] [&_.markdown-alert>:last-child]:mb-0"
                @click="onBodyClick"
                @auxclick="onBodyAuxClick"
              >
                <TxMarkdownView :content="markdown" />
              </div>

              <section ref="feedbackRef" class="mt-7 flex flex-col gap-2 rounded-xl px-4 py-3.5 [box-shadow:inset_0_0_0_1px_var(--docs-line)]" :aria-label="copy.feedback.label">
                <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <strong class="text-sm font-semibold">{{ copy.feedback.title }}</strong>
                  <TxFlatRadio :model-value="feedback.vote" size="sm" :aria-label="copy.feedback.title" @update:model-value="onVote">
                    <TxFlatRadioItem value="up" icon="i-carbon-thumbs-up" :label="copy.feedback.up" />
                    <TxFlatRadioItem value="down" icon="i-carbon-thumbs-down" :label="copy.feedback.down" />
                  </TxFlatRadio>
                </div>
                <p class="m-0 text-xs text-tx-subtle">
                  {{ copy.feedback.share(article.helpful) }}
                </p>
                <div v-if="feedback.vote === 'down' && !feedback.sent" class="mt-1 flex flex-col gap-2">
                  <span class="text-xs font-medium text-tx-regular">{{ copy.feedback.reasonsTitle }}</span>
                  <div class="flex flex-wrap gap-x-4 gap-y-1.5">
                    <TxCheckbox v-model="feedback.outdated" :label="copy.feedback.reasons.outdated" />
                    <TxCheckbox v-model="feedback.example" :label="copy.feedback.reasons.example" />
                    <TxCheckbox v-model="feedback.steps" :label="copy.feedback.reasons.steps" />
                  </div>
                  <TxTextarea v-model="feedback.note" :rows="2" :max-length="280" show-count resize="none" :placeholder="copy.feedback.note" />
                  <div>
                    <TxButton size="sm" variant="primary" icon="i-carbon-send-alt" @click="submitFeedback">
                      {{ copy.feedback.submit }}
                    </TxButton>
                  </div>
                </div>
                <p v-else-if="feedback.sent" class="m-0 flex items-center gap-1.5 text-[13px] text-[color-mix(in_srgb,var(--tx-color-success)_45%,var(--tx-text-color-primary))]" role="status">
                  <span class="i-carbon-checkmark-outline" aria-hidden="true" />
                  {{ copy.feedback.received }}
                </p>
              </section>

              <nav
                class="mt-4 grid gap-2.5"
                :class="mode === 'narrow' ? 'grid-cols-1' : 'grid-cols-2'"
                :aria-label="copy.pager.label"
              >
                <TxCardItem
                  v-if="neighbours.prev"
                  class="border-tx-subtle [--tx-card-item-hover-bg:var(--tx-fill-color-light)]"
                  clickable
                  role="link"
                  icon-class="i-carbon-arrow-left"
                  :title="L(ARTICLES[neighbours.prev].title)"
                  :subtitle="copy.pager.prev"
                  @click="openArticle(neighbours.prev!, { focusTitle: true })"
                />
                <TxCardItem
                  v-if="neighbours.next"
                  class="flex-row-reverse border-tx-subtle text-right [--tx-card-item-hover-bg:var(--tx-fill-color-light)]"
                  :class="mode === 'narrow' ? 'col-auto' : 'col-start-2'"
                  clickable
                  role="link"
                  icon-class="i-carbon-arrow-right"
                  :title="L(ARTICLES[neighbours.next].title)"
                  :subtitle="copy.pager.next"
                  @click="openArticle(neighbours.next!, { focusTitle: true })"
                />
              </nav>

              <section class="mt-5" :aria-label="copy.related">
                <h3 class="mb-2 mt-0 text-[13px] font-semibold">
                  {{ copy.related }}
                </h3>
                <div class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
                  <TxCardItem
                    v-for="id in relatedArticles"
                    :key="id"
                    class="border-tx-subtle [--tx-card-item-hover-bg:var(--tx-fill-color-light)]"
                    clickable
                    role="link"
                    icon-class="i-carbon-document"
                    :title="L(ARTICLES[id].title)"
                    :subtitle="groupLabelOf(id)"
                    @click="openArticle(id, { focusTitle: true })"
                  />
                </div>
              </section>

              <p class="mb-0 mt-5 text-xs leading-[1.55] text-tx-subtle">
                {{ copy.sample }}
              </p>
            </article>
          </div>

          <!-- Keeps its box while closed (TxToastPanel fades rather than
               unmounts), so it is inert until it opens. Pointer or focus on
               it holds it open; otherwise it closes by itself. -->
          <div
            class="absolute bottom-3.5 left-1/2 z-[6] w-[min(380px,calc(100%-28px))] -translate-x-1/2"
            :class="toast.open ? 'pointer-events-auto' : 'pointer-events-none'"
            :inert="toast.open ? undefined : true"
            @mouseenter="holdToast('hover')"
            @mouseleave="releaseToast('hover')"
            @focusin="holdToast('focus')"
            @focusout="onToastFocusOut"
          >
            <TxToastPanel :open="toast.open" :tether="false" :stack="0" :aria-label="copy.toast.label">
              <div class="flex items-center gap-2 text-[13px]">
                <span class="shrink-0 text-[15px] text-tx-brand" :class="toast.icon" aria-hidden="true" />
                <span class="min-w-0 flex-1 leading-[1.45] [overflow-wrap:anywhere]">{{ toast.text }}</span>
                <button
                  type="button"
                  class="inline-flex h-[22px] w-[22px] shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-tx-subtle hover:bg-tx-tint focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-1"
                  :aria-label="copy.toast.dismiss"
                  @click="closeToast"
                >
                  <span class="i-carbon-close" aria-hidden="true" />
                </button>
              </div>
            </TxToastPanel>
          </div>
        </div>

        <aside
          v-if="mode === 'wide'"
          class="col-start-3 row-start-2 flex min-h-0 flex-col items-start gap-3.5 overflow-y-auto bg-[var(--docs-rail)] px-3.5 py-4 [box-shadow:inset_1px_0_0_var(--docs-line)]"
        >
          <nav class="w-full" :aria-label="copy.outline">
            <p class="mb-2 mt-0 text-xs font-semibold text-tx-subtle">
              {{ copy.outline }}
            </p>
            <div ref="outlineRef" class="relative flex flex-col pl-2.5 [box-shadow:inset_2px_0_0_var(--docs-line)]">
              <span
                class="absolute left-0 top-0 w-0.5 rounded-[2px] bg-tx-primary motion-reduce:transition-none"
                :class="indicatorRevealed ? 'transition-[transform,height] duration-200 ease-[var(--docs-ease)]' : ''"
                :style="indicatorStyle"
                aria-hidden="true"
              />
              <button
                v-for="(heading, index) in outline"
                :key="`${articleId}-${index}`"
                :ref="element => setOutlineItem(element, index)"
                type="button"
                class="block w-full cursor-pointer rounded-md border-0 bg-transparent py-1 pr-1.5 text-left font-inherit text-xs leading-[1.45] hover:bg-tx-tint hover:text-tx-primary focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-1"
                :class="[
                  heading.level === 3 ? 'pl-[18px]' : 'pl-1.5',
                  index === activeIndex
                    ? 'font-medium text-[color-mix(in_srgb,var(--tx-color-primary)_55%,var(--tx-text-color-primary))]'
                    : 'text-tx-regular',
                ]"
                :aria-current="index === activeIndex ? 'true' : undefined"
                @click="scrollToHeading(index)"
              >
                {{ heading.text }}
              </button>
            </div>
          </nav>
          <div class="flex w-full flex-col gap-1.5 border-0 border-t border-solid border-tx-subtle pt-3 text-xs text-tx-subtle">
            <span class="inline-flex items-center gap-1.5"><span class="i-carbon-time" aria-hidden="true" /> {{ copy.readTime(readMinutes(markdown, zh)) }}</span>
            <span class="inline-flex items-center gap-1.5"><span class="i-carbon-recently-viewed" aria-hidden="true" /> {{ copy.updated(dateFormat.format(NOW - article.days * DAY)) }}</span>
          </div>
          <TxButton size="sm" variant="ghost" icon="i-carbon-edit" @click="notify(copy.editHint, 'i-carbon-edit')">
            {{ copy.edit }}
          </TxButton>
        </aside>

        <TxCommandPalette
          v-model="paletteOpen"
          :commands="commands"
          :placeholder="copy.palette.placeholder"
          :empty-text="copy.palette.empty"
          :aria-label="copy.palette.label"
          @select="onCommand"
          @close="onPaletteClose"
        >
          <template #footer>
            <div class="flex gap-4 border-0 border-t border-solid border-tx-subtle px-4 py-2.5 text-xs text-tx-subtle">
              <span class="inline-flex items-center gap-1"><TxKbd>↑</TxKbd><TxKbd>↓</TxKbd>{{ copy.palette.keys.move }}</span>
              <span class="inline-flex items-center gap-1"><TxKbd>↵</TxKbd>{{ copy.palette.keys.open }}</span>
              <span class="inline-flex items-center gap-1"><TxKbd>Esc</TxKbd>{{ copy.palette.keys.close }}</span>
            </div>
          </template>
        </TxCommandPalette>
      </div>
    </template>
  </TemplateFrame>
</template>
