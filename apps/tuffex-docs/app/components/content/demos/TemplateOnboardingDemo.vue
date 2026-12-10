<script setup lang="ts">
// Onboarding template: the first run of Tuff Desktop in five steps — sign in,
// a workspace, preferences, system permissions, done. The sign-in methods and
// the copy are the real ones (the Nexus sign-in page: Passkey, GitHub,
// LINUX DO and Magic Link, no password field; core-app's first-run guide for
// the rest), and all of it is mocked: nothing leaves the page and no system
// permission is requested. The entrance effects mount on `@enter`, so they
// draw while the reader watches; "Watch the flow" plays the first three steps
// and stops at permissions, which only the reader's click grants.
import type { FormRules } from '@talex-touch/tuffex/form'
import type { IconChipTone } from '@talex-touch/tuffex/icon-chip'
import type { StatusTone } from '@talex-touch/tuffex/status-badge'
import { hasWindow } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, reactive, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import TemplateFrame from './TemplateFrame.vue'
import TemplateOnboardingCoreBox from './TemplateOnboardingCoreBox.vue'

type StepKey = 'signin' | 'workspace' | 'prefs' | 'perms' | 'done'
type AuthMethod = 'passkey' | 'github' | 'linuxdo' | 'magic' | 'offline'
type Pending = 'passkey' | 'github' | 'linuxdo' | 'email' | 'join' | null
type WorkspaceMode = 'create' | 'join'
type Swatch = 'primary' | 'success' | 'warning' | 'danger'
type ThemePref = 'light' | 'dark' | 'system'
type LangPref = 'system' | 'zh' | 'en'
type UsageMode = 'guided' | 'self'
type PermKey = 'files' | 'accessibility' | 'screen'
type PermState = 'unchecked' | 'pending' | 'granted' | 'denied'
type RecordHint = 'idle' | 'listening' | 'modifier' | 'reserved'
type NoteKey = 'signedIn' | 'joined' | 'created' | 'hotkey' | 'granted' | 'settings' | 'summoned' | 'finished'

interface Hotkey { meta: boolean, ctrl: boolean, alt: boolean, shift: boolean, key: string }

const { locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))
const colorMode = useColorMode()
const siteDark = computed(() => colorMode.value === 'dark')

const copy = computed(() => zh.value
  ? {
      title: '首启引导',
      setup: 'Tuff · 引导',
      welcome: '欢迎来到 Tuff',
      tagline: '本地优先、AI 原生、可无限扩展的桌面指令中心。',
      watch: '看一遍流程',
      stop: '停止演示',
      progress: '引导进度',
      stepOf: (i: number, n: number) => `${i} / ${n}`,
      steps: {
        signin: { title: '登录', hint: '账户与同步' },
        workspace: { title: '工作区', hint: '个人或团队' },
        prefs: { title: '偏好', hint: '快捷键与外观' },
        perms: { title: '权限', hint: '系统授权' },
        done: { title: '完成', hint: '试按快捷键' },
      } as Record<StepKey, { title: string, hint: string }>,
      stepsLabel: '引导步骤',
      skipped: '已跳过',
      back: '上一步',
      next: '继续',
      start: '开始使用',
      startOver: '重新开始',
      blocked: {
        signin: '选择一种登录方式，或离线继续',
        create: '给空间起个名字',
        join: '接受邀请后继续',
        perms: '必须授予文件访问权限才能继续',
      },
      methods: { passkey: 'Passkey', github: 'GitHub', linuxdo: 'LINUX DO', magic: 'Magic Link', offline: '离线' } as Record<AuthMethod, string>,
      signin: {
        title: '登录 Tuff',
        subtitle: '使用 Magic Link 或其他方式登录。',
        passkey: 'Passkey 登录',
        passkeyHint: '将调用系统 Passkey 完成验证。',
        passkeyPrompt: '确认系统弹出完成验证。',
        redirect: '即将前往第三方完成授权。',
        lastUsed: '上次使用',
        or: '或',
        email: '邮箱',
        continueEmail: '使用邮箱继续',
        emailRequired: '请输入邮箱',
        emailInvalid: '请输入有效邮箱',
        sentTitle: '已发送 Magic Link',
        sentBody: (email: string) => `请查收 ${email}。这是演示，不会真的发出邮件。`,
        changeEmail: '更换邮箱',
        opened: '我已点开链接（演示）',
        offline: '离线继续',
        offlineDesc: '可以不登录继续使用，但无法跨设备同步，也无法使用云端功能。',
        signedIn: (method: string) => `已登录 · ${method}`,
        offlineState: '离线使用',
        change: '更换方式',
      },
      workspace: {
        title: '选择工作区',
        subtitle: '项目、插件与同步都归属于一个工作区，之后可以随时切换。',
        create: '创建个人空间',
        createDesc: '只属于你，适合个人插件与主题。',
        join: '加入团队',
        joinDesc: '1 个待接受的邀请',
        name: '空间名称',
        defaultName: '小满的空间',
        color: '颜色',
        swatches: { primary: '蓝', success: '绿', warning: '橙', danger: '红' } as Record<Swatch, string>,
        invites: '邀请成员（可选）',
        invitePlaceholder: '输入邮箱后回车，最多 5 个',
        ignored: (list: string) => `已忽略无效地址：${list}`,
        inviteTitle: '陈凯 邀请你加入 Tuff Labs',
        inviteMeta: '5 位成员 · 7 天内有效',
        accept: '加入团队',
        accepted: '已加入',
      },
      prefs: {
        title: '偏好设置',
        subtitle: '之后都能在设置里再改。',
        hotkey: '呼出快捷键',
        hotkeyDesc: '在任何应用里唤起 CoreBox',
        record: '录制',
        recordLabel: '录制新的呼出快捷键',
        cancel: '取消',
        listening: '按下新的组合键…',
        hints: {
          idle: '需要带 ⌘、⌃ 或 ⌥；⌘W、⌘T 这类组合会先被浏览器接走。',
          listening: '按下组合键完成录制，Esc 取消。',
          modifier: '需要带 ⌘、⌃ 或 ⌥ 中的至少一个。',
          reserved: '这个组合被浏览器保留，请换一个。',
        } as Record<RecordHint, string>,
        theme: '主题',
        themes: { light: '浅色', dark: '深色', system: '跟随系统' } as Record<ThemePref, string>,
        language: '语言',
        languages: { system: '跟随系统', zh: '简体中文', en: 'English' } as Record<LangPref, string>,
        usage: '使用方式',
        recommended: '推荐',
        guided: '引导模式',
        guidedDesc: '通过完整引导快速了解核心功能。',
        self: '自助探索',
        selfDesc: '按自己的节奏直接探索界面与功能。',
        autoStart: '开机自动启动',
        autoStartDesc: '系统启动时自动运行',
        tray: '显示托盘图标',
        trayDesc: '在菜单栏显示 Tuff 图标',
      },
      perms: {
        title: '权限',
        subtitle: '先完成关键授权，免得第一次搜索时再弹出系统窗口。',
        simulated: '模拟授权',
        required: '必需',
        optional: '可选',
        allow: '允许访问',
        allowLabel: (name: string) => `允许访问：${name}`,
        openSettings: '前往系统设置',
        granting: '请在系统弹窗中点击「允许」',
        deniedHint: '系统已记录拒绝，需前往「系统设置 › 隐私与安全性 › 屏幕录制」手动开启。',
        restart: '重启后生效（示例）',
        rows: {
          files: { title: '文件访问权限', desc: '索引并搜索本机文件，只在本地读取，不会上传。' },
          accessibility: { title: '辅助功能权限', desc: '用于扫描应用和读取前台上下文；自动粘贴还需要自动化权限。' },
          screen: { title: '屏幕录制', desc: '截图翻译与 OCR 需要读取屏幕内容。' },
        } as Record<PermKey, { title: string, desc: string }>,
        status: { unchecked: '未检查', pending: '等待确认', granted: '已授权', denied: '已拒绝' } as Record<PermState, string>,
        summary: (n: number, total: number) => `已授权 ${n}/${total}`,
        privacy: 'Tuff 只在本机读取授权目录，用于搜索、索引和打开文件；除非你主动使用联网的 AI 或同步能力，文件内容不会上传。',
        jit: '麦克风、通知会在首次使用时单独询问。',
        tourHint: '点「允许访问」继续：模板不会替你授权。',
      },
      done: {
        title: '一切就绪',
        subtitle: '一切就绪，开始使用吧。',
        hint: (combo: string) => `按下 ${combo} 可快速唤起 Tuff`,
        change: '可在设置中修改快捷键',
        tryIt: '焦点在模板里时，直接按下这组快捷键。',
        keysLabel: (combo: string) => `快捷键 ${combo}`,
        simulate: '模拟按下',
        summoned: '已唤起 CoreBox（演示）',
        summary: { account: '账户', workspace: '工作区', hotkey: '快捷键', perms: '权限' },
        offlineNote: '离线 · 跨设备同步不可用',
      },
      preview: {
        title: '实时预览',
        desc: '偏好会立即反映在 CoreBox 上',
        perm: { files: '文件', accessibility: '辅助功能', screen: '录屏' } as Record<PermKey, string>,
        summary: (theme: string, lang: string, combo: string) => `主题：${theme} · 语言：${lang} · 快捷键 ${combo}`,
      },
      notes: {
        signedIn: (method: string) => ({ title: `已通过 ${method} 登录（演示）`, body: '账户为 mia@example.com，跨设备同步已开启。' }),
        joined: () => ({ title: '已加入 Tuff Labs', body: '陈凯和另外 4 位成员已经在这里。' }),
        created: (name: string) => ({ title: `已创建「${name}」`, body: '这个空间里的项目与插件只属于你。' }),
        hotkey: (combo: string) => ({ title: `呼出快捷键改为 ${combo}`, body: '也可以在设置 › 快捷键里修改。' }),
        granted: (name: string) => ({ title: `已授予「${name}」（模拟）`, body: '真实应用会在这里读取系统的授权状态。' }),
        settings: () => ({ title: '宿主会打开系统设置（演示）', body: '隐私与安全性 › 屏幕录制，打开开关后回到这里。' }),
        summoned: () => ({ title: '已唤起 CoreBox（演示）', body: '真实应用会在屏幕中央弹出搜索框。' }),
        finished: () => ({ title: '引导完成（演示）', body: '真实应用会关闭引导窗口并打开 CoreBox。' }),
      } as Record<NoteKey, (arg: string) => { title: string, body: string }>,
      latest: '最新消息',
    }
  : {
      title: 'First-run setup',
      setup: 'Tuff setup',
      welcome: 'Welcome to Tuff',
      tagline: 'A local-first, AI-native, and infinitely extensible desktop command center.',
      watch: 'Watch the flow',
      stop: 'Stop the demo',
      progress: 'Setup progress',
      stepOf: (i: number, n: number) => `${i} / ${n}`,
      steps: {
        signin: { title: 'Sign in', hint: 'Account and sync' },
        workspace: { title: 'Workspace', hint: 'Personal or team' },
        prefs: { title: 'Preferences', hint: 'Shortcut and looks' },
        perms: { title: 'Permissions', hint: 'System access' },
        done: { title: 'Done', hint: 'Try the shortcut' },
      } as Record<StepKey, { title: string, hint: string }>,
      stepsLabel: 'Setup steps',
      skipped: 'Skipped',
      back: 'Back',
      next: 'Continue',
      start: 'Get started',
      startOver: 'Start over',
      blocked: {
        signin: 'Pick a sign-in method, or continue offline',
        create: 'Give the space a name',
        join: 'Accept the invitation to continue',
        perms: 'File access permission is required to continue',
      },
      methods: { passkey: 'Passkey', github: 'GitHub', linuxdo: 'LINUX DO', magic: 'Magic Link', offline: 'Offline' } as Record<AuthMethod, string>,
      signin: {
        title: 'Sign in to Tuff',
        subtitle: 'Use Magic Link or another sign-in method.',
        passkey: 'Sign in with Passkey',
        passkeyHint: 'System Passkey verification will be invoked.',
        passkeyPrompt: 'Confirm the system prompt to complete verification.',
        redirect: 'Heading to the provider to authorize.',
        lastUsed: 'Last used',
        or: 'or',
        email: 'Email',
        continueEmail: 'Continue with Email',
        emailRequired: 'Enter your email',
        emailInvalid: 'Please enter a valid email.',
        sentTitle: 'Magic Link sent',
        sentBody: (email: string) => `Check ${email}. This is a demo, so no email actually goes out.`,
        changeEmail: 'Change email',
        opened: 'I opened the link (demo)',
        offline: 'Continue offline',
        offlineDesc: 'You can continue without signing in, but cross-device sync and cloud features will be unavailable.',
        signedIn: (method: string) => `Signed in · ${method}`,
        offlineState: 'Offline',
        change: 'Change method',
      },
      workspace: {
        title: 'Choose a workspace',
        subtitle: 'Projects, plugins and sync belong to a workspace. You can switch any time.',
        create: 'Create a personal space',
        createDesc: 'Just yours, for personal plugins and themes.',
        join: 'Join a team',
        joinDesc: '1 pending invitation',
        name: 'Space name',
        defaultName: 'Mia\'s space',
        color: 'Colour',
        swatches: { primary: 'Blue', success: 'Green', warning: 'Orange', danger: 'Red' } as Record<Swatch, string>,
        invites: 'Invite teammates (optional)',
        invitePlaceholder: 'Type an email and press Enter, up to 5',
        ignored: (list: string) => `Ignored, not an email: ${list}`,
        inviteTitle: 'Kai Chen invited you to Tuff Labs',
        inviteMeta: '5 members · valid for 7 days',
        accept: 'Join team',
        accepted: 'Joined',
      },
      prefs: {
        title: 'Preferences',
        subtitle: 'All of these can be changed in Settings later.',
        hotkey: 'Summon shortcut',
        hotkeyDesc: 'Opens CoreBox from any app',
        record: 'Record',
        recordLabel: 'Record a new summon shortcut',
        cancel: 'Cancel',
        listening: 'Press a new combination…',
        hints: {
          idle: 'Needs ⌘, ⌃ or ⌥. The browser takes combinations like ⌘W and ⌘T before the page sees them.',
          listening: 'Press the combination to record it, Esc to cancel.',
          modifier: 'Include at least one of ⌘, ⌃ or ⌥.',
          reserved: 'The browser keeps that combination. Pick another.',
        } as Record<RecordHint, string>,
        theme: 'Theme',
        themes: { light: 'Light', dark: 'Dark', system: 'System' } as Record<ThemePref, string>,
        language: 'Language',
        languages: { system: 'System', zh: '简体中文', en: 'English' } as Record<LangPref, string>,
        usage: 'How you start',
        recommended: 'Recommended',
        guided: 'Guided tour',
        guidedDesc: 'A walkthrough of the core features first.',
        self: 'Self-guided',
        selfDesc: 'Explore the interface at your own pace.',
        autoStart: 'Launch at login',
        autoStartDesc: 'Start Tuff when the system starts',
        tray: 'Show tray icon',
        trayDesc: 'Keep the Tuff icon in the menu bar',
      },
      perms: {
        title: 'Permissions',
        subtitle: 'Grant the key ones now so the first search does not stop for a system prompt.',
        simulated: 'Simulated',
        required: 'Required',
        optional: 'Optional',
        allow: 'Allow access',
        allowLabel: (name: string) => `Allow access: ${name}`,
        openSettings: 'Open System Settings',
        granting: 'Click "Allow" in the system dialog',
        deniedHint: 'The system recorded a denial. Enable it in System Settings › Privacy & Security › Screen Recording.',
        restart: 'Takes effect after a restart (sample)',
        rows: {
          files: { title: 'File access', desc: 'Index and search files on this device. Read locally only, never uploaded.' },
          accessibility: { title: 'Accessibility', desc: 'Scans apps and reads foreground context; auto paste also needs Automation.' },
          screen: { title: 'Screen recording', desc: 'Screenshot translate and OCR read what is on screen.' },
        } as Record<PermKey, { title: string, desc: string }>,
        status: { unchecked: 'Not checked', pending: 'Waiting', granted: 'Granted', denied: 'Denied' } as Record<PermState, string>,
        summary: (n: number, total: number) => `${n}/${total} granted`,
        privacy: 'Tuff reads authorized folders locally for search, indexing and opening files. File content is not uploaded unless you use an online AI or sync feature.',
        jit: 'Microphone and notifications are requested the first time you use them.',
        tourHint: 'Click Allow access to go on: the template never grants it for you.',
      },
      done: {
        title: 'You\'re all set',
        subtitle: 'You\'re all set. Let\'s get started.',
        hint: (combo: string) => `Press ${combo} to quickly open Tuff`,
        change: 'You can change this shortcut in Settings',
        tryIt: 'With focus inside the template, press the combination.',
        keysLabel: (combo: string) => `Shortcut ${combo}`,
        simulate: 'Simulate the press',
        summoned: 'CoreBox summoned (demo)',
        summary: { account: 'Account', workspace: 'Workspace', hotkey: 'Shortcut', perms: 'Permissions' },
        offlineNote: 'Offline · no cross-device sync',
      },
      preview: {
        title: 'Live preview',
        desc: 'Preferences show up on CoreBox at once',
        perm: { files: 'Files', accessibility: 'Accessibility', screen: 'Screen' } as Record<PermKey, string>,
        summary: (theme: string, lang: string, combo: string) => `Theme: ${theme} · Language: ${lang} · Shortcut ${combo}`,
      },
      notes: {
        signedIn: (method: string) => ({ title: `Signed in with ${method} (demo)`, body: 'Signed in as mia@example.com, cross-device sync on.' }),
        joined: () => ({ title: 'Joined Tuff Labs', body: 'Kai Chen and 4 others are already here.' }),
        created: (name: string) => ({ title: `Created ${name}`, body: 'Projects and plugins in this space are yours alone.' }),
        hotkey: (combo: string) => ({ title: `Summon shortcut is now ${combo}`, body: 'Settings › Shortcuts changes it too.' }),
        granted: (name: string) => ({ title: `${name} granted (simulated)`, body: 'The real app reads the system\'s own permission state here.' }),
        settings: () => ({ title: 'The host would open System Settings (demo)', body: 'Privacy & Security › Screen Recording, then come back here.' }),
        summoned: () => ({ title: 'CoreBox summoned (demo)', body: 'The real app pops the search bar up mid-screen.' }),
        finished: () => ({ title: 'Setup complete (demo)', body: 'The real app closes this window and opens CoreBox.' }),
      } as Record<NoteKey, (arg: string) => { title: string, body: string }>,
      latest: 'Latest message',
    })

/* ─── fixed data ─── */

const STEPS: StepKey[] = ['signin', 'workspace', 'prefs', 'perms', 'done']
const PERM_KEYS: PermKey[] = ['files', 'accessibility', 'screen']
const SWATCHES: Swatch[] = ['primary', 'success', 'warning', 'danger']

// Same-hue ink on the hue's soft fill, as every avatar in the templates does.
const SWATCH_TINT: Record<Swatch, { bg: string, ink: string }> = {
  primary: { bg: 'var(--tx-color-primary-light-9)', ink: 'var(--tx-color-primary)' },
  success: { bg: 'var(--tx-color-success-light-9)', ink: 'var(--tx-color-success)' },
  warning: { bg: 'var(--tx-color-warning-light-9)', ink: 'var(--tx-color-warning)' },
  danger: { bg: 'var(--tx-color-danger-light-9)', ink: 'var(--tx-color-danger)' },
}

const PERM_META: Record<PermKey, { icon: string, tone: IconChipTone, required: boolean }> = {
  files: { icon: 'i-carbon-folder-open', tone: 'accent', required: true },
  accessibility: { icon: 'i-carbon-accessibility', tone: 'green', required: false },
  screen: { icon: 'i-carbon-video', tone: 'orange', required: false },
}

const PERM_TONE: Record<PermState, StatusTone> = {
  unchecked: 'muted',
  pending: 'info',
  granted: 'success',
  denied: 'danger',
}

const TEAM = [
  { id: 'kai', name: { zh: '陈凯', en: 'Kai Chen' }, tint: 'primary' as Swatch },
  { id: 'sam', name: { zh: 'Sam Rivera', en: 'Sam Rivera' }, tint: 'warning' as Swatch },
  { id: 'yining', name: { zh: '周以宁', en: 'Zhou Yining' }, tint: 'danger' as Swatch },
  { id: 'xiang', name: { zh: '李想', en: 'Li Xiang' }, tint: 'success' as Swatch },
  { id: 'mo', name: { zh: '陈默', en: 'Chen Mo' }, tint: 'primary' as Swatch },
]

// The preview's own language, which the Language preference drives — not the
// docs page's.
const PREVIEW_TEXT = {
  zh: {
    placeholder: '搜索应用、文件与插件…',
    rows: [
      { title: 'Visual Studio Code', kind: '应用', icon: 'i-carbon-code' },
      { title: '剪贴板历史', kind: '插件', icon: 'i-carbon-paste' },
      { title: '翻译', kind: '插件', icon: 'i-carbon-translate' },
    ],
  },
  en: {
    placeholder: 'Search apps, files and plugins…',
    rows: [
      { title: 'Visual Studio Code', kind: 'App', icon: 'i-carbon-code' },
      { title: 'Clipboard History', kind: 'Plugin', icon: 'i-carbon-paste' },
      { title: 'Translate', kind: 'Plugin', icon: 'i-carbon-translate' },
    ],
  },
}

const EMAIL_RE = /^[^\s@]+@[^\s@][^\s.@]*\.[^\s@]+$/
const MODIFIERS = new Set(['Meta', 'Control', 'Alt', 'Shift'])
// Combinations the browser handles before the page, or that a page must not
// take from the reader (close / new tab, quit, reload, address bar, hide).
const RESERVED_KEYS = new Set(['W', 'T', 'N', 'Q', 'R', 'L', 'H', 'M'])
const KEY_NAMES: Record<string, string> = {
  Space: 'Space',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Enter: '↵',
  Backspace: '⌫',
  Tab: '⇥',
  Slash: '/',
  Period: '.',
  Comma: ',',
  Semicolon: ';',
  Quote: '\'',
  BracketLeft: '[',
  BracketRight: ']',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
}

const isMac = hasWindow() && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

function defaultHotkey(): Hotkey {
  return { meta: isMac, ctrl: !isMac, alt: false, shift: false, key: 'E' }
}

// From `code`, not `key`: ⌥E on a Mac types "´", and the shortcut is still E.
function keyName(event: KeyboardEvent): string {
  const code = event.code
  if (code.startsWith('Key'))
    return code.slice(3)
  if (code.startsWith('Digit'))
    return code.slice(5)
  return KEY_NAMES[code] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key)
}

function hotkeyParts(hotkey: Hotkey): Array<{ id: 'ctrl' | 'alt' | 'shift' | 'meta' | 'key', label: string }> {
  const parts: Array<{ id: 'ctrl' | 'alt' | 'shift' | 'meta' | 'key', label: string }> = []
  if (hotkey.ctrl)
    parts.push({ id: 'ctrl', label: isMac ? '⌃' : 'Ctrl' })
  if (hotkey.alt)
    parts.push({ id: 'alt', label: isMac ? '⌥' : 'Alt' })
  if (hotkey.shift)
    parts.push({ id: 'shift', label: '⇧' })
  if (hotkey.meta)
    parts.push({ id: 'meta', label: isMac ? '⌘' : 'Win' })
  parts.push({ id: 'key', label: hotkey.key })
  return parts
}

function isEditable(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null
  if (!element)
    return false
  return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable
}

function prefersReducedMotion(): boolean {
  return hasWindow() && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/* ─── state ─── */

const step = ref(0)
const account = ref<AuthMethod | null>(null)
const pending = ref<Pending>(null)
const emailForm = reactive({ email: '' })
const magicSent = ref(false)
const wsMode = ref<WorkspaceMode>('create')
const wsName = ref(copy.value.workspace.defaultName)
const wsSwatch = ref<Swatch>('primary')
const invites = ref<string[]>([])
const ignoredInvites = ref<string[]>([])
const joined = ref(false)
const hotkey = ref<Hotkey>(defaultHotkey())
const recording = ref(false)
const recordHint = ref<RecordHint>('idle')
const theme = ref<ThemePref>('system')
const lang = ref<LangPref>('system')
const usage = ref<UsageMode>('guided')
const autoStart = ref(true)
const showTray = ref(true)
const perms = reactive<Record<PermKey, PermState>>({ files: 'unchecked', accessibility: 'unchecked', screen: 'unchecked' })
const screenDenied = ref(false)
const held = reactive({ ctrl: false, alt: false, shift: false, meta: false, key: false })
const pressing = ref(false)
const summoned = ref(false)
const finished = ref(false)

const entered = ref(false)
const introKey = ref(0)
const beamOn = ref(false)
const glowOn = ref(false)
const reducedMotion = ref(prefersReducedMotion())
const touring = ref(false)
const tourHint = ref(false)
const flashShortcut = ref(false)

const noteOpen = ref(false)
const noteShown = ref(false)
const noteKey = ref<NoteKey>('signedIn')
const noteArg = ref('')

const rootRef = ref<HTMLElement | null>(null)
const scrollRef = ref<HTMLElement | null>(null)
const headingRef = ref<HTMLElement | null>(null)
const formRef = ref<{ validate: () => Promise<boolean>, clearValidate: () => void } | null>(null)

const passkeyHintId = useId()
const swatchLabelId = useId()
const linuxdoClip = `onb-linuxdo-${useId().replace(/[^\w-]/g, '')}`

let createdNoted = false

/* ─── derived ─── */

const stepKey = computed<StepKey>(() => STEPS[step.value] ?? 'signin')
const busy = computed(() => pending.value !== null)
const progressPct = computed(() => Math.round(((step.value + 1) / STEPS.length) * 100))
const grantedCount = computed(() => PERM_KEYS.filter(key => perms[key] === 'granted').length)
const combo = computed(() => hotkeyParts(hotkey.value).map(part => part.label).join(' '))
const personName = (name: { zh: string, en: string }) => (zh.value ? name.zh : name.en)

const canContinue = computed(() => {
  switch (stepKey.value) {
    case 'signin':
      return account.value !== null
    case 'workspace':
      return wsMode.value === 'create' ? wsName.value.trim().length > 0 : joined.value
    case 'perms':
      return perms.files === 'granted'
    default:
      return true
  }
})

const blockedText = computed(() => {
  if (canContinue.value || busy.value)
    return ''
  const blocked = copy.value.blocked
  switch (stepKey.value) {
    case 'signin':
      return blocked.signin
    case 'workspace':
      return wsMode.value === 'create' ? blocked.create : blocked.join
    case 'perms':
      return blocked.perms
    default:
      return ''
  }
})

const accountText = computed(() => {
  if (!account.value)
    return ''
  if (account.value === 'offline')
    return copy.value.done.offlineNote
  return `${copy.value.methods[account.value]} · mia@example.com`
})

const workspaceText = computed(() => {
  if (account.value === 'offline')
    return copy.value.skipped
  if (wsMode.value === 'join')
    return joined.value ? 'Tuff Labs' : copy.value.steps.workspace.hint
  return wsName.value.trim() || copy.value.workspace.defaultName
})

function stepDescription(key: StepKey, index: number): string {
  const c = copy.value
  if (index > step.value)
    return c.steps[key].hint
  switch (key) {
    case 'signin':
      return account.value ? c.methods[account.value] : c.steps.signin.hint
    case 'workspace':
      return index < step.value || joined.value ? workspaceText.value : c.steps.workspace.hint
    case 'prefs':
      return combo.value
    case 'perms':
      return c.perms.summary(grantedCount.value, PERM_KEYS.length)
    default:
      return c.steps.done.hint
  }
}

// A step already passed can be reopened from the rail; the workspace step
// cannot when the reader went offline, because it was never shown.
function canRevisit(index: number): boolean {
  if (index >= step.value || busy.value)
    return false
  return !(index === 1 && account.value === 'offline')
}

const emailRules = computed<FormRules>(() => ({
  email: [
    { required: true, message: copy.value.signin.emailRequired },
    { validator: (value: string) => EMAIL_RE.test(String(value ?? '').trim()), message: copy.value.signin.emailInvalid },
  ],
}))

const heldParts = computed(() => hotkeyParts(hotkey.value).map(part => ({
  ...part,
  lit: summoned.value || pressing.value || held[part.id],
})))

const previewLang = computed<'zh' | 'en'>(() => (lang.value === 'system' ? (zh.value ? 'zh' : 'en') : lang.value))
const miniDark = computed(() => theme.value === 'dark' || (theme.value === 'system' && siteDark.value))
const miniProps = computed(() => ({
  placeholder: PREVIEW_TEXT[previewLang.value].placeholder,
  keys: hotkeyParts(hotkey.value).map(part => part.label).join(''),
  rows: PREVIEW_TEXT[previewLang.value].rows,
  dark: theme.value === 'dark',
  light: theme.value === 'light' && siteDark.value,
}))
const siteBeamTheme = computed(() => (siteDark.value ? 'dark' : 'light'))
const miniBeamTheme = computed(() => (miniDark.value ? 'dark' : 'light'))
const previewSummary = computed(() => {
  const p = copy.value.prefs
  return copy.value.preview.summary(p.themes[theme.value], p.languages[lang.value], combo.value)
})

const noteView = computed(() => copy.value.notes[noteKey.value](noteArg.value))

const summaryRows = computed(() => {
  const d = copy.value.done.summary
  return [
    { id: 'account', icon: 'i-carbon-user-avatar', title: d.account, value: accountText.value },
    { id: 'workspace', icon: 'i-carbon-workspace', title: d.workspace, value: workspaceText.value },
    { id: 'hotkey', icon: 'i-carbon-keyboard', title: d.hotkey, value: combo.value },
    { id: 'perms', icon: 'i-carbon-security', title: d.perms, value: copy.value.perms.summary(grantedCount.value, PERM_KEYS.length) },
  ]
})

/* ─── timers ─── */

// Three clocks, cleared separately: the entrance, the scripted tour (which
// any reader input stops), and the waits of the reader's own actions (which
// reader input must not cancel).
function timerSet() {
  const ids = new Set<ReturnType<typeof setTimeout>>()
  return {
    at(ms: number, run: () => void) {
      const id = setTimeout(() => {
        ids.delete(id)
        run()
      }, ms)
      ids.add(id)
    },
    clear() {
      for (const id of ids)
        clearTimeout(id)
      ids.clear()
    },
  }
}

const introTimers = timerSet()
const tourTimers = timerSet()
const actionTimers = timerSet()
let noteTimer: ReturnType<typeof setTimeout> | undefined

let noteHovered = false
let noteFocused = false

function armNote(ms: number) {
  clearTimeout(noteTimer)
  noteTimer = setTimeout(() => {
    noteOpen.value = false
  }, ms)
}

// A note closes by itself; a pointer or keyboard focus resting on it holds
// it, and it re-arms once both leave.
function showNote(key: NoteKey, arg = '') {
  noteKey.value = key
  noteArg.value = arg
  noteShown.value = true
  noteOpen.value = true
  if (noteHovered || noteFocused)
    clearTimeout(noteTimer)
  else
    armNote(3200)
}

function holdNote(kind: 'hover' | 'focus') {
  if (kind === 'hover')
    noteHovered = true
  else
    noteFocused = true
  clearTimeout(noteTimer)
}

function releaseNote(kind: 'hover' | 'focus') {
  if (kind === 'hover')
    noteHovered = false
  else
    noteFocused = false
  if (noteOpen.value && !noteHovered && !noteFocused)
    armNote(2000)
}

function onNoteFocusOut(event: FocusEvent) {
  const next = event.relatedTarget
  if (!(next instanceof Node) || !(event.currentTarget as HTMLElement).contains(next))
    releaseNote('focus')
}

/* ─── focus ─── */

// A step the reader moved to takes focus on its heading, so the keyboard does
// not fall back to <body> when the old step's controls unmount. Never from the
// tour or the entrance, and never away from something outside the template.
let wantsFocus = false

watch(headingRef, (element) => {
  if (!element || !wantsFocus)
    return
  wantsFocus = false
  const active = document.activeElement
  if (active && active !== document.body && !rootRef.value?.contains(active))
    return
  element.focus({ preventScroll: true })
}, { flush: 'post' })

function goToStep(target: number, options: { focus?: boolean } = {}) {
  let next = Math.max(0, Math.min(STEPS.length - 1, target))
  if (next === 1 && account.value === 'offline')
    next = target > step.value ? 2 : 0
  if (next === step.value)
    return
  recording.value = false
  wantsFocus = options.focus !== false
  step.value = next
}

/* ─── step 1: sign in ─── */

function signIn(method: 'passkey' | 'github' | 'linuxdo') {
  if (busy.value)
    return
  pending.value = method
  actionTimers.at(method === 'passkey' ? 1200 : 1000, () => {
    pending.value = null
    account.value = method
    showNote('signedIn', copy.value.methods[method])
    goToStep(1)
  })
}

async function submitEmail() {
  if (busy.value)
    return
  const valid = await formRef.value?.validate()
  if (!valid)
    return
  pending.value = 'email'
  actionTimers.at(900, () => {
    pending.value = null
    magicSent.value = true
  })
}

function changeEmail() {
  magicSent.value = false
}

function openMagicLink() {
  account.value = 'magic'
  showNote('signedIn', copy.value.methods.magic)
  goToStep(1)
}

function goOffline() {
  if (busy.value)
    return
  account.value = 'offline'
  goToStep(2)
}

function changeMethod() {
  account.value = null
  magicSent.value = false
}

/* ─── step 2: workspace ─── */

function onInvites(next: string[]) {
  const valid = next.filter(value => EMAIL_RE.test(value))
  ignoredInvites.value = next.filter(value => !EMAIL_RE.test(value))
  invites.value = valid
}

function join() {
  if (busy.value || joined.value)
    return
  pending.value = 'join'
  actionTimers.at(1000, () => {
    pending.value = null
    joined.value = true
    showNote('joined')
  })
}

/* ─── step 3: preferences ─── */

function toggleRecording() {
  recording.value = !recording.value
  recordHint.value = recording.value ? 'listening' : 'idle'
}

function stopRecording() {
  if (!recording.value)
    return
  recording.value = false
  recordHint.value = 'idle'
}

// Recording listens on the button, which holds focus while it waits, so no
// key reaches the page. Every key is taken while it listens; Escape cancels
// the recording rather than collapsing the expanded stage.
function onRecordKeydown(event: KeyboardEvent) {
  if (!recording.value)
    return
  event.preventDefault()
  if (event.key === 'Escape') {
    stopRecording()
    return
  }
  if (MODIFIERS.has(event.key))
    return
  const next: Hotkey = { meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, key: keyName(event) }
  if (!next.meta && !next.ctrl && !next.alt) {
    recordHint.value = 'modifier'
    return
  }
  if ((next.meta || next.ctrl) && !next.alt && RESERVED_KEYS.has(next.key)) {
    recordHint.value = 'reserved'
    return
  }
  hotkey.value = next
  recording.value = false
  recordHint.value = 'idle'
  showNote('hotkey', combo.value)
}

/* ─── step 4: permissions ─── */

// Every grant starts from a click; the wait stands in for the system dialog.
function grant(key: PermKey) {
  if (perms[key] === 'pending' || perms[key] === 'granted')
    return
  tourHint.value = false
  perms[key] = 'pending'
  // Screen recording is refused the first time, as macOS does when the dialog
  // is dismissed: the row then offers System Settings instead.
  const refuse = key === 'screen' && !screenDenied.value
  actionTimers.at(1200, () => {
    if (refuse) {
      screenDenied.value = true
      perms.screen = 'denied'
      return
    }
    perms[key] = 'granted'
    showNote('granted', copy.value.perms.rows[key].title)
  })
}

function openSystemSettings() {
  showNote('settings')
  grant('screen')
}

/* ─── step 5: done ─── */

function summon() {
  if (summoned.value)
    return
  pressing.value = false
  summoned.value = true
  showNote('summoned')
}

function simulatePress() {
  if (summoned.value || pressing.value)
    return
  if (reducedMotion.value) {
    summon()
    return
  }
  pressing.value = true
  actionTimers.at(420, summon)
}

function finish() {
  finished.value = true
  showNote('finished')
}

/* ─── navigation ─── */

function next() {
  if (!canContinue.value || busy.value)
    return
  if (stepKey.value === 'workspace' && wsMode.value === 'create' && !createdNoted) {
    createdNoted = true
    showNote('created', wsName.value.trim())
  }
  goToStep(step.value + 1)
}

function back() {
  if (busy.value)
    return
  goToStep(step.value - 1)
}

function onStepClick(index: number) {
  if (canRevisit(index))
    goToStep(index)
}

/* ─── entrance and tour ─── */

function resetFlow() {
  step.value = 0
  account.value = null
  pending.value = null
  emailForm.email = ''
  formRef.value?.clearValidate()
  magicSent.value = false
  wsMode.value = 'create'
  wsName.value = copy.value.workspace.defaultName
  wsSwatch.value = 'primary'
  invites.value = []
  ignoredInvites.value = []
  joined.value = false
  hotkey.value = defaultHotkey()
  recording.value = false
  recordHint.value = 'idle'
  theme.value = 'system'
  lang.value = 'system'
  usage.value = 'guided'
  autoStart.value = true
  showTray.value = true
  for (const key of PERM_KEYS)
    perms[key] = 'unchecked'
  screenDenied.value = false
  Object.assign(held, { ctrl: false, alt: false, shift: false, meta: false, key: false })
  pressing.value = false
  summoned.value = false
  finished.value = false
  tourHint.value = false
  flashShortcut.value = false
  createdNoted = false
  wantsFocus = false
}

// The logo, the stroked title and the tagline sweep all play once when they
// mount, so they mount here, when the reader can see them; a new key replays.
function playIntro() {
  introTimers.clear()
  reducedMotion.value = prefersReducedMotion()
  entered.value = true
  introKey.value += 1
  beamOn.value = false
  glowOn.value = false
  if (reducedMotion.value)
    return
  introTimers.at(900, () => {
    beamOn.value = true
  })
  introTimers.at(1400, () => {
    glowOn.value = true
  })
}

function stopTour() {
  if (!touring.value)
    return
  tourTimers.clear()
  touring.value = false
  flashShortcut.value = false
  // The tour owns whatever it left spinning.
  pending.value = null
}

// Signs in, joins the team, shows off the shortcut field and stops at the
// permissions step: it never grants a permission, that waits for the reader.
function startTour() {
  tourTimers.clear()
  actionTimers.clear()
  noteOpen.value = false
  resetFlow()
  if (reducedMotion.value) {
    account.value = 'passkey'
    wsMode.value = 'join'
    joined.value = true
    step.value = 3
    tourHint.value = true
    return
  }
  touring.value = true
  tourTimers.at(400, () => {
    pending.value = 'passkey'
  })
  tourTimers.at(1600, () => {
    pending.value = null
    account.value = 'passkey'
    step.value = 1
  })
  tourTimers.at(2500, () => {
    wsMode.value = 'join'
  })
  tourTimers.at(3100, () => {
    pending.value = 'join'
  })
  tourTimers.at(4100, () => {
    pending.value = null
    joined.value = true
    step.value = 2
  })
  tourTimers.at(4700, () => {
    flashShortcut.value = true
  })
  tourTimers.at(5900, () => {
    flashShortcut.value = false
    step.value = 3
    tourHint.value = true
    touring.value = false
  })
}

function toggleTour() {
  if (touring.value)
    stopTour()
  else
    startTour()
}

function onEnter() {
  playIntro()
}

function resetDemo() {
  tourTimers.clear()
  actionTimers.clear()
  touring.value = false
  clearTimeout(noteTimer)
  noteOpen.value = false
  noteShown.value = false
  noteHovered = false
  noteFocused = false
  resetFlow()
  if (entered.value)
    playIntro()
}

function startOver() {
  resetDemo()
  wantsFocus = true
}

/* ─── keyboard ─── */

// The tour toggle stops or starts the tour itself; its own press must not
// count as the reader interrupting.
function fromTourToggle(event: Event): boolean {
  return event.target instanceof Element && event.target.closest('[data-onb-tour]') !== null
}

function onPointerdown(event: PointerEvent) {
  if (!fromTourToggle(event))
    stopTour()
}

// Bound to the template root, not window: the shortcut only counts while
// focus is inside, and the docs page keeps its own keys.
function onKeydown(event: KeyboardEvent) {
  if (!fromTourToggle(event))
    stopTour()
  if (stepKey.value !== 'done' || summoned.value || isEditable(event.target))
    return
  Object.assign(held, { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey })
  if (MODIFIERS.has(event.key))
    return
  const target = hotkey.value
  const matches = event.metaKey === target.meta && event.ctrlKey === target.ctrl
    && event.altKey === target.alt && event.shiftKey === target.shift && keyName(event) === target.key
  if (!matches)
    return
  event.preventDefault()
  held.key = true
  summon()
}

function onKeyup(event: KeyboardEvent) {
  Object.assign(held, { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey, key: false })
}

function onFocusout(event: FocusEvent) {
  const next = event.relatedTarget
  if (!(next instanceof Node) || !rootRef.value?.contains(next))
    Object.assign(held, { ctrl: false, alt: false, shift: false, meta: false, key: false })
}

// The pane scrolls in its own box; each step starts at its top.
watch(step, () => {
  if (scrollRef.value)
    scrollRef.value.scrollTop = 0
})

watch(locale, resetDemo)

onBeforeUnmount(() => {
  introTimers.clear()
  tourTimers.clear()
  actionTimers.clear()
  clearTimeout(noteTimer)
})

defineExpose({ resetDemo })

function isNarrow(width: number): boolean {
  return width > 0 && width < 640
}

const RAIL_BG = 'radial-gradient(90% 55% at 0% 0%, color-mix(in srgb, var(--tx-color-primary) var(--wp-primary), transparent), transparent 72%), radial-gradient(70% 50% at 100% 42%, color-mix(in srgb, var(--tx-color-success) var(--wp-success), transparent), transparent 72%), radial-gradient(90% 50% at 30% 100%, color-mix(in srgb, var(--tx-color-danger) var(--wp-danger), transparent), transparent 72%), var(--tx-bg-color-page)'
const DONE_DESK_BG = 'radial-gradient(70% 80% at 15% 20%, color-mix(in srgb, var(--tx-color-primary) 36%, transparent), transparent 70%), radial-gradient(60% 70% at 90% 90%, color-mix(in srgb, var(--tx-color-warning) 28%, transparent), transparent 70%), var(--tx-bg-color-page)'
const PREVIEW_DESK_BG = 'radial-gradient(70% 80% at 15% 20%, color-mix(in srgb, var(--tx-color-primary) 42%, transparent), transparent 70%), radial-gradient(60% 70% at 90% 90%, color-mix(in srgb, var(--tx-color-warning) 34%, transparent), transparent 70%), var(--tx-bg-color-page)'
</script>

<template>
  <TemplateFrame :title="copy.title" :height="560" @enter="onEnter">
    <template #default="{ width }">
      <div
        ref="rootRef"
        class="relative grid h-full min-h-0 min-w-0 overflow-hidden bg-tx-base text-[13px] text-tx-primary [--onb-line:var(--tx-border-color-lighter)]"
        :class="isNarrow(width)
          ? 'grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]'
          : width >= 1200
            ? 'grid-cols-[300px_minmax(0,1fr)_380px]'
            : width >= 960
              ? 'grid-cols-[300px_minmax(0,1fr)]'
              : 'grid-cols-[264px_minmax(0,1fr)]'"
        :style="siteDark
          ? { '--wp-primary': '20%', '--wp-success': '10%', '--wp-danger': '9%' }
          : { '--wp-primary': '26%', '--wp-success': '16%', '--wp-danger': '14%' }"
        @pointerdown="onPointerdown"
        @keydown="onKeydown"
        @keyup="onKeyup"
        @focusout="onFocusout"
      >
        <!-- ─── brand rail (≥ 640) ─── -->
        <aside
          v-if="!isNarrow(width)"
          class="flex min-h-0 flex-col overflow-x-hidden overflow-y-auto [box-shadow:inset_-1px_0_0_var(--onb-line)]"
          :class="width >= 960 ? 'gap-[22px] px-[26px] pb-5 pt-7' : 'gap-[18px] px-5 pb-4 pt-[22px]'"
          :style="{ background: RAIL_BG }"
        >
          <div class="flex flex-col gap-2">
            <!-- The logo's own aria-label is hard-coded English; the name is
                 already the heading beside it. -->
            <span
              class="mb-1 block"
              :class="width >= 960 ? 'h-[72px] w-[72px]' : 'h-14 w-14'"
              aria-hidden="true"
            >
              <TxTuffLogoStroke v-if="entered" :key="introKey" :size="width >= 960 ? 72 : 56" mode="once" />
            </span>
            <h2
              class="m-0 flex items-center font-semibold leading-[1.3]"
              :class="width >= 960 ? 'min-h-11 text-[32px]' : 'min-h-[34px] text-2xl'"
            >
              <span class="sr-only">{{ copy.welcome }}</span>
              <TxKeyframeStrokeText
                v-if="entered"
                :key="introKey"
                class="max-w-full"
                aria-hidden="true"
                :text="copy.welcome"
                :font-size="width >= 960 ? 32 : 24"
                :font-weight="600"
                :stroke-width="1.5"
                stroke-color="var(--tx-color-primary)"
                fill-color="var(--tx-text-color-primary)"
              />
              <span v-else class="opacity-0" aria-hidden="true">{{ copy.welcome }}</span>
            </h2>
            <p
              class="m-0 leading-[1.55] text-tx-regular"
              :class="width >= 960 ? 'text-sm' : 'text-[13px]'"
            >
              <TxGlowText v-if="glowOn" mode="text-clip" :repeat="false" :active="!reducedMotion" color="var(--tx-color-primary)" :duration-ms="1800">
                {{ copy.tagline }}
              </TxGlowText>
              <template v-else>
                {{ copy.tagline }}
              </template>
            </p>
          </div>

          <TxSteps class="[&_.tx-step\_\_description]:truncate" direction="vertical" size="small" :active="step" :aria-label="copy.stepsLabel">
            <TxStep
              v-for="(key, index) in STEPS"
              :key="key"
              :step="index"
              :title="copy.steps[key].title"
              :description="stepDescription(key, index)"
              :clickable="canRevisit(index)"
              @click="onStepClick(index)"
            />
          </TxSteps>

          <div class="mt-auto flex">
            <TxButton data-onb-tour size="sm" variant="ghost" :icon="touring ? 'i-carbon-stop' : 'i-carbon-play'" @click="toggleTour">
              {{ touring ? copy.stop : copy.watch }}
            </TxButton>
          </div>
        </aside>

        <!-- ─── narrow header ─── -->
        <header v-else class="flex flex-col gap-2 bg-tx-canvas px-3 pb-2 pt-2.5 [box-shadow:inset_0_-1px_0_var(--onb-line)]">
          <div class="flex items-center gap-2.5">
            <TxIconChip :size="26" :radius="8" tone="ink" :font-size="12">
              T
            </TxIconChip>
            <span class="min-w-0 flex-1 text-sm font-semibold">{{ copy.setup }}</span>
            <span class="text-xs tabular-nums text-tx-subtle">{{ copy.stepOf(step + 1, STEPS.length) }}</span>
            <TxIconButton data-onb-tour size="sm" :icon="touring ? 'i-carbon-stop' : 'i-carbon-play'" :label="touring ? copy.stop : copy.watch" @click="toggleTour" />
          </div>
          <TxSteps
            class="[&_.tx-step\_\_content]:absolute [&_.tx-step\_\_content]:h-px [&_.tx-step\_\_content]:w-px [&_.tx-step\_\_content]:overflow-hidden [&_.tx-step\_\_content]:whitespace-nowrap [&_.tx-step\_\_content]:[clip:rect(0,0,0,0)]"
            direction="horizontal"
            size="small"
            :active="step"
            :aria-label="copy.stepsLabel"
          >
            <TxStep
              v-for="(key, index) in STEPS"
              :key="key"
              :step="index"
              :title="copy.steps[key].title"
              :clickable="canRevisit(index)"
              @click="onStepClick(index)"
            />
          </TxSteps>
        </header>

        <!-- ─── the step pane ─── -->
        <main class="relative flex min-h-0 min-w-0 flex-col bg-tx-base">
          <div
            class="flex shrink-0 items-center gap-3"
            :class="isNarrow(width) ? 'px-3 pb-0 pt-2.5' : width >= 960 ? 'px-8 pb-0 pt-5' : 'px-6 pb-0 pt-4'"
          >
            <TxProgressBar class="min-w-0 flex-1" :percentage="progressPct" height="4px" :aria-label="copy.progress" />
            <span :class="isNarrow(width) ? 'hidden' : 'text-xs tabular-nums text-tx-subtle'">{{ copy.stepOf(step + 1, STEPS.length) }}</span>
          </div>

          <div ref="scrollRef" class="min-h-0 flex-1 overflow-y-auto">
            <TxTransition
              preset="slide-fade"
              :appear="false"
              class="mx-auto box-border"
              :class="isNarrow(width) ? 'max-w-[440px] px-3 pb-5 pt-3.5' : width >= 960 ? 'max-w-[540px] px-6 pb-6 pt-7' : 'max-w-[440px] px-6 pb-6 pt-4'"
            >
              <!-- 1 · sign in -->
              <section v-if="stepKey === 'signin'" key="signin" class="flex flex-col gap-3">
                <header class="mb-1 flex flex-col gap-1">
                  <h3
                    ref="headingRef"
                    class="m-0 flex items-center gap-2 text-lg font-semibold leading-[1.35] focus:outline-none focus-visible:rounded-md focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-[3px]"
                    tabindex="-1"
                  >
                    {{ copy.signin.title }}
                  </h3>
                  <p class="m-0 text-[13px] leading-[1.55] text-tx-regular">
                    {{ copy.signin.subtitle }}
                  </p>
                </header>

                <div v-if="account" class="flex items-center gap-2.5">
                  <TxStatusBadge :text="account === 'offline' ? copy.signin.offlineState : copy.signin.signedIn(copy.methods[account])" status="success" size="sm" />
                  <button
                    type="button"
                    class="cursor-pointer rounded-md border-0 bg-transparent px-1 py-0.5 font-inherit text-xs text-tx-brand hover:underline"
                    @click="changeMethod"
                  >
                    {{ copy.signin.change }}
                  </button>
                </div>

                <div class="relative rounded-xl has-[:focus-visible]:[outline:2px_solid_var(--tx-color-primary)] has-[:focus-visible]:outline-offset-2 [&_.tx-button\_\_inner]:gap-2">
                  <TxBorderBeam class="block" size="sm" :theme="siteBeamTheme" :active="beamOn && !reducedMotion" :border-radius="10">
                    <TxButton
                      block
                      size="lg"
                      variant="secondary"
                      :loading="pending === 'passkey'"
                      :disabled="busy && pending !== 'passkey'"
                      :aria-describedby="passkeyHintId"
                      @click="signIn('passkey')"
                    >
                      <i class="i-carbon-fingerprint-recognition" aria-hidden="true" />
                      {{ copy.signin.passkey }}
                    </TxButton>
                  </TxBorderBeam>
                  <TxBadge class="pointer-events-none absolute right-3 top-1/2 z-[2] -translate-y-1/2 px-1.5 py-px text-[11px]" variant="primary">
                    {{ copy.signin.lastUsed }}
                  </TxBadge>
                </div>
                <p :id="passkeyHintId" class="m-0 text-xs leading-[1.5] text-tx-subtle empty:hidden" aria-live="polite">
                  {{ pending === 'passkey' ? copy.signin.passkeyPrompt : pending === 'github' || pending === 'linuxdo' ? copy.signin.redirect : copy.signin.passkeyHint }}
                </p>

                <div
                  class="grid gap-2.5 [&_.tx-button\_\_inner]:gap-2"
                  :class="isNarrow(width) ? 'grid-cols-1' : 'grid-cols-2'"
                >
                  <TxButton variant="secondary" :loading="pending === 'github'" :disabled="busy && pending !== 'github'" @click="signIn('github')">
                    <i class="i-carbon-logo-github" aria-hidden="true" />
                    GitHub
                  </TxButton>
                  <TxButton variant="secondary" :loading="pending === 'linuxdo'" :disabled="busy && pending !== 'linuxdo'" @click="signIn('linuxdo')">
                    <svg class="h-4 w-4 shrink-0" viewBox="0 0 120 120" aria-hidden="true">
                      <clipPath :id="linuxdoClip">
                        <circle cx="60" cy="60" r="47" />
                      </clipPath>
                      <circle fill="#f0f0f0" cx="60" cy="60" r="50" />
                      <rect fill="#1c1c1e" :clip-path="`url(#${linuxdoClip})`" x="10" y="10" width="100" height="30" />
                      <rect fill="#f0f0f0" :clip-path="`url(#${linuxdoClip})`" x="10" y="40" width="100" height="40" />
                      <rect fill="#ffb003" :clip-path="`url(#${linuxdoClip})`" x="10" y="80" width="100" height="30" />
                    </svg>
                    LINUX DO
                  </TxButton>
                </div>

                <div
                  class="flex items-center gap-3 text-xs text-tx-subtle before:h-px before:flex-1 before:bg-[var(--onb-line)] before:content-[''] after:h-px after:flex-1 after:bg-[var(--onb-line)] after:content-['']"
                  role="presentation"
                >
                  <span>{{ copy.signin.or }}</span>
                </div>

                <TxForm
                  v-if="!magicSent"
                  ref="formRef"
                  class="[--tx-form-gap:10px] [&_.tx-input]:w-full"
                  :model="emailForm"
                  :rules="emailRules"
                  label-position="top"
                  @submit="submitEmail"
                >
                  <TxFormItem :label="copy.signin.email" prop="email">
                    <template #default="{ id, ariaInvalid, ariaDescribedby }">
                      <TxInput
                        :id="id"
                        v-model="emailForm.email"
                        type="email"
                        placeholder="you@example.com"
                        autocomplete="email"
                        :aria-invalid="ariaInvalid"
                        :aria-describedby="ariaDescribedby"
                      />
                    </template>
                  </TxFormItem>
                  <TxButton native-type="submit" variant="primary" block :loading="pending === 'email'" :disabled="busy && pending !== 'email'">
                    {{ copy.signin.continueEmail }}
                  </TxButton>
                </TxForm>
                <div
                  v-else
                  class="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2.5 rounded-xl bg-tx-recessed p-3.5 [box-shadow:inset_0_0_0_1px_var(--onb-line)]"
                  role="status"
                >
                  <TxIconChip :size="32" :radius="9" tone="accent" variant="soft">
                    <i class="i-carbon-email" />
                  </TxIconChip>
                  <div class="flex flex-col gap-0.5">
                    <strong class="text-[13px] font-semibold">{{ copy.signin.sentTitle }}</strong>
                    <span class="text-xs leading-[1.5] text-tx-regular">{{ copy.signin.sentBody(emailForm.email) }}</span>
                  </div>
                  <div class="col-span-full flex flex-wrap justify-end gap-2">
                    <TxButton size="sm" variant="ghost" @click="changeEmail">
                      {{ copy.signin.changeEmail }}
                    </TxButton>
                    <TxButton size="sm" variant="primary" @click="openMagicLink">
                      {{ copy.signin.opened }}
                    </TxButton>
                  </div>
                </div>

                <div class="flex items-start gap-2 pt-3 [box-shadow:inset_0_1px_0_var(--onb-line)] [&_.tx-button]:shrink-0">
                  <TxButton size="sm" variant="ghost" icon="i-carbon-cloud-offline" :disabled="busy" @click="goOffline">
                    {{ copy.signin.offline }}
                  </TxButton>
                  <span class="pt-1 text-xs leading-[1.5] text-tx-subtle">{{ copy.signin.offlineDesc }}</span>
                </div>
              </section>

              <!-- 2 · workspace -->
              <section v-else-if="stepKey === 'workspace'" key="workspace" class="flex flex-col gap-3">
                <header class="mb-1 flex flex-col gap-1">
                  <h3
                    ref="headingRef"
                    class="m-0 flex items-center gap-2 text-lg font-semibold leading-[1.35] focus:outline-none focus-visible:rounded-md focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-[3px]"
                    tabindex="-1"
                  >
                    {{ copy.workspace.title }}
                  </h3>
                  <p class="m-0 text-[13px] leading-[1.55] text-tx-regular">
                    {{ copy.workspace.subtitle }}
                  </p>
                </header>

                <TxRadioGroup
                  v-model="wsMode"
                  class="w-full gap-2.5 [&_.tx-radio]:min-w-0 [&_.tx-radio]:flex-1"
                  type="card"
                  :direction="isNarrow(width) ? 'column' : 'row'"
                  :disabled="busy"
                >
                  <TxRadio value="create">
                    <span class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] font-semibold text-tx-primary">
                      <i class="i-carbon-workspace" aria-hidden="true" />
                      {{ copy.workspace.create }}
                    </span>
                    <span class="text-xs leading-[1.45] text-tx-subtle">{{ copy.workspace.createDesc }}</span>
                  </TxRadio>
                  <TxRadio value="join">
                    <span class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] font-semibold text-tx-primary">
                      <i class="i-carbon-user-multiple" aria-hidden="true" />
                      {{ copy.workspace.join }}
                    </span>
                    <span class="text-xs leading-[1.45] text-tx-subtle">{{ copy.workspace.joinDesc }}</span>
                  </TxRadio>
                </TxRadioGroup>

                <div v-if="wsMode === 'create'" class="flex flex-col gap-3">
                  <div class="flex items-end gap-3">
                    <label class="flex min-w-0 flex-1 flex-col gap-1.5">
                      <span class="text-[13px] text-tx-regular">{{ copy.workspace.name }}</span>
                      <TxInput v-model="wsName" :placeholder="copy.workspace.defaultName" clearable />
                    </label>
                    <TxAvatar
                      :name="wsName.trim() || copy.workspace.defaultName"
                      :size="40"
                      shape="rounded"
                      :background-color="SWATCH_TINT[wsSwatch].bg"
                      :text-color="SWATCH_TINT[wsSwatch].ink"
                    />
                  </div>
                  <div class="flex min-w-0 flex-col gap-1.5">
                    <span :id="swatchLabelId" class="text-[13px] text-tx-regular">{{ copy.workspace.color }}</span>
                    <TxFlatRadio v-model="wsSwatch" size="sm" :aria-labelledby="swatchLabelId">
                      <TxFlatRadioItem v-for="swatch in SWATCHES" :key="swatch" :value="swatch" :label="copy.workspace.swatches[swatch]">
                        <template #icon>
                          <span class="inline-block h-2.5 w-2.5 rounded-full" :style="{ background: SWATCH_TINT[swatch].ink }" />
                        </template>
                      </TxFlatRadioItem>
                    </TxFlatRadio>
                  </div>
                  <div class="flex min-w-0 flex-col gap-1.5">
                    <span class="text-[13px] text-tx-regular">{{ copy.workspace.invites }}</span>
                    <TxTagInput
                      :model-value="invites"
                      :max="5"
                      :placeholder="copy.workspace.invitePlaceholder"
                      @update:model-value="onInvites"
                    />
                    <span class="m-0 text-xs leading-[1.5] text-[color-mix(in_srgb,var(--tx-color-warning)_55%,var(--tx-text-color-primary))] empty:hidden" aria-live="polite">
                      {{ ignoredInvites.length ? copy.workspace.ignored(ignoredInvites.join(zh ? '、' : ', ')) : '' }}
                    </span>
                  </div>
                </div>

                <TxCard v-else :radius="14" :padding="14">
                  <div class="flex items-center gap-3">
                    <TxAvatar :name="personName(TEAM[0]!.name)" :size="36" :background-color="SWATCH_TINT.primary.bg" :text-color="SWATCH_TINT.primary.ink" />
                    <div class="flex min-w-0 flex-col gap-0.5">
                      <strong class="text-[13px] font-semibold">{{ copy.workspace.inviteTitle }}</strong>
                      <span class="text-xs text-tx-subtle">{{ copy.workspace.inviteMeta }}</span>
                    </div>
                  </div>
                  <div class="mt-3 flex items-center justify-between gap-3">
                    <TxAvatarGroup :max="4" :size="24" :overlap="6">
                      <TxAvatar
                        v-for="member in TEAM"
                        :key="member.id"
                        :name="personName(member.name)"
                        :background-color="SWATCH_TINT[member.tint].bg"
                        :text-color="SWATCH_TINT[member.tint].ink"
                      />
                    </TxAvatarGroup>
                    <TxStatusBadge v-if="joined" :text="copy.workspace.accepted" status="success" size="sm" />
                    <TxButton v-else size="sm" variant="primary" :loading="pending === 'join'" @click="join">
                      {{ copy.workspace.accept }}
                    </TxButton>
                  </div>
                </TxCard>
              </section>

              <!-- 3 · preferences -->
              <section v-else-if="stepKey === 'prefs'" key="prefs" class="flex flex-col gap-3">
                <header class="mb-1 flex flex-col gap-1">
                  <h3
                    ref="headingRef"
                    class="m-0 flex items-center gap-2 text-lg font-semibold leading-[1.35] focus:outline-none focus-visible:rounded-md focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-[3px]"
                    tabindex="-1"
                  >
                    {{ copy.prefs.title }}
                  </h3>
                  <p class="m-0 text-[13px] leading-[1.55] text-tx-regular">
                    {{ copy.prefs.subtitle }}
                  </p>
                </header>

                <div class="flex min-h-9 items-center justify-between gap-3" :class="isNarrow(width) ? 'flex-wrap' : ''">
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <span class="text-[13px] font-medium">{{ copy.prefs.hotkey }}</span>
                    <span class="text-xs text-tx-subtle">{{ copy.prefs.hotkeyDesc }}</span>
                  </div>
                  <div class="flex shrink-0 items-center gap-2.5">
                    <!-- The ring only exists while the field listens: a
                         rotating border says "recording" without words. -->
                    <TxGradientBorder v-if="recording || flashShortcut" border-radius="10px" padding="3px 6px">
                      <span class="inline-flex min-h-[26px] items-center gap-1 whitespace-nowrap text-xs text-tx-brand">
                        <template v-if="recording">{{ copy.prefs.listening }}</template>
                        <template v-else>
                          <TxKbd v-for="part in hotkeyParts(hotkey)" :key="part.id" size="md">{{ part.label }}</TxKbd>
                        </template>
                      </span>
                    </TxGradientBorder>
                    <span v-else class="inline-flex min-h-[26px] items-center gap-1 whitespace-nowrap px-1.5 py-[3px] text-xs text-tx-brand">
                      <TxKbd v-for="part in hotkeyParts(hotkey)" :key="part.id" size="md">{{ part.label }}</TxKbd>
                    </span>
                    <TxButton
                      size="sm"
                      :variant="recording ? 'primary' : 'secondary'"
                      :aria-label="recording ? copy.prefs.cancel : copy.prefs.recordLabel"
                      @click="toggleRecording"
                      @keydown="onRecordKeydown"
                      @blur="stopRecording"
                    >
                      {{ recording ? copy.prefs.cancel : copy.prefs.record }}
                    </TxButton>
                  </div>
                </div>
                <p
                  class="-mt-1.5 mb-0 text-xs leading-[1.5] empty:hidden"
                  :class="recordHint === 'modifier' || recordHint === 'reserved'
                    ? 'text-[color-mix(in_srgb,var(--tx-color-warning)_55%,var(--tx-text-color-primary))]'
                    : 'text-tx-subtle'"
                  aria-live="polite"
                >
                  {{ copy.prefs.hints[recordHint] }}
                </p>

                <div class="flex min-h-9 items-center justify-between gap-3" :class="isNarrow(width) ? 'flex-wrap' : ''">
                  <span class="text-[13px] font-medium">{{ copy.prefs.theme }}</span>
                  <TxFlatRadio v-model="theme" size="sm" :aria-label="copy.prefs.theme">
                    <TxFlatRadioItem value="light" :label="copy.prefs.themes.light" icon="i-carbon-sun" />
                    <TxFlatRadioItem value="dark" :label="copy.prefs.themes.dark" icon="i-carbon-moon" />
                    <TxFlatRadioItem value="system" :label="copy.prefs.themes.system" icon="i-carbon-screen" />
                  </TxFlatRadio>
                </div>

                <div class="flex min-h-9 items-center justify-between gap-3" :class="isNarrow(width) ? 'flex-wrap' : ''">
                  <span class="text-[13px] font-medium">{{ copy.prefs.language }}</span>
                  <TxFlatRadio v-model="lang" size="sm" :aria-label="copy.prefs.language">
                    <TxFlatRadioItem value="system" :label="copy.prefs.languages.system" />
                    <TxFlatRadioItem value="zh" :label="copy.prefs.languages.zh" />
                    <TxFlatRadioItem value="en" :label="copy.prefs.languages.en" />
                  </TxFlatRadio>
                </div>

                <div class="flex min-w-0 flex-col gap-1.5">
                  <span class="text-[13px] text-tx-regular">{{ copy.prefs.usage }}</span>
                  <TxRadioGroup
                    v-model="usage"
                    class="w-full gap-2.5 [&_.tx-radio]:min-w-0 [&_.tx-radio]:flex-1"
                    type="card"
                    :direction="isNarrow(width) ? 'column' : 'row'"
                  >
                    <TxRadio value="guided">
                      <span class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] font-semibold text-tx-primary">
                        <i class="i-carbon-compass" aria-hidden="true" />
                        {{ copy.prefs.guided }}
                        <TxTag :label="copy.prefs.recommended" size="sm" variant="soft" />
                      </span>
                      <span class="text-xs leading-[1.45] text-tx-subtle">{{ copy.prefs.guidedDesc }}</span>
                    </TxRadio>
                    <TxRadio value="self">
                      <span class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] font-semibold text-tx-primary">
                        <i class="i-carbon-idea" aria-hidden="true" />
                        {{ copy.prefs.self }}
                      </span>
                      <span class="text-xs leading-[1.45] text-tx-subtle">{{ copy.prefs.selfDesc }}</span>
                    </TxRadio>
                  </TxRadioGroup>
                </div>

                <div class="flex min-h-9 items-center justify-between gap-3" :class="isNarrow(width) ? 'flex-wrap' : ''">
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <span class="text-[13px] font-medium">{{ copy.prefs.autoStart }}</span>
                    <span class="text-xs text-tx-subtle">{{ copy.prefs.autoStartDesc }}</span>
                  </div>
                  <TuffSwitch v-model="autoStart" :aria-label="copy.prefs.autoStart" />
                </div>
                <div class="flex min-h-9 items-center justify-between gap-3" :class="isNarrow(width) ? 'flex-wrap' : ''">
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <span class="text-[13px] font-medium">{{ copy.prefs.tray }}</span>
                    <span class="text-xs text-tx-subtle">{{ copy.prefs.trayDesc }}</span>
                  </div>
                  <TuffSwitch v-model="showTray" :aria-label="copy.prefs.tray" />
                </div>
              </section>

              <!-- 4 · permissions -->
              <section v-else-if="stepKey === 'perms'" key="perms" class="flex flex-col gap-3">
                <header class="mb-1 flex flex-col gap-1">
                  <h3
                    ref="headingRef"
                    class="m-0 flex items-center gap-2 text-lg font-semibold leading-[1.35] focus:outline-none focus-visible:rounded-md focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-[3px]"
                    tabindex="-1"
                  >
                    {{ copy.perms.title }}
                    <TxTag :label="copy.perms.simulated" size="sm" variant="soft" color="var(--tx-text-color-regular)" />
                  </h3>
                  <p class="m-0 text-[13px] leading-[1.55] text-tx-regular">
                    {{ copy.perms.subtitle }}
                  </p>
                </header>

                <p
                  v-if="tourHint && perms.files !== 'granted'"
                  class="m-0 flex items-start gap-2 rounded-[10px] bg-tx-primary-soft px-3 py-2.5 text-xs leading-[1.5] text-[color-mix(in_srgb,var(--tx-color-primary)_50%,var(--tx-text-color-primary))]"
                  role="status"
                >
                  <i class="i-carbon-information mt-0.5 shrink-0 text-sm" aria-hidden="true" />
                  {{ copy.perms.tourHint }}
                </p>

                <ul class="m-0 flex list-none flex-col p-0">
                  <li
                    v-for="key in PERM_KEYS"
                    :key="key"
                    class="flex items-start gap-3 py-3 [&+&]:[box-shadow:inset_0_1px_0_var(--onb-line)]"
                    :class="isNarrow(width) ? 'flex-wrap' : ''"
                  >
                    <TxIconChip :size="32" :radius="9" :tone="PERM_META[key].tone" variant="soft">
                      <i :class="PERM_META[key].icon" />
                    </TxIconChip>
                    <div class="flex min-w-0 flex-1 flex-col gap-[3px]">
                      <span class="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                        {{ copy.perms.rows[key].title }}
                        <TxTag
                          :label="PERM_META[key].required ? copy.perms.required : copy.perms.optional"
                          size="sm"
                          variant="soft"
                          :color="PERM_META[key].required ? 'var(--tx-color-danger)' : 'var(--tx-text-color-regular)'"
                        />
                      </span>
                      <span class="text-xs leading-[1.5] text-tx-subtle">{{ copy.perms.rows[key].desc }}</span>
                      <span v-if="perms[key] === 'pending'" class="text-xs leading-[1.5] text-tx-regular">{{ copy.perms.granting }}</span>
                      <span
                        v-else-if="perms[key] === 'denied'"
                        class="text-xs leading-[1.5] text-[color-mix(in_srgb,var(--tx-color-danger)_55%,var(--tx-text-color-primary))]"
                      >{{ copy.perms.deniedHint }}</span>
                      <span v-else-if="key === 'screen' && perms.screen === 'granted'" class="text-xs leading-[1.5] text-tx-regular">{{ copy.perms.restart }}</span>
                    </div>
                    <div
                      class="flex shrink-0 gap-2"
                      :class="isNarrow(width) ? 'w-full flex-row items-center justify-between pl-11' : 'flex-col items-end'"
                    >
                      <TxStatusBadge :text="copy.perms.status[perms[key]]" :status="PERM_TONE[perms[key]]" size="sm" />
                      <TxButton
                        v-if="perms[key] !== 'granted'"
                        size="sm"
                        :variant="PERM_META[key].required ? 'primary' : 'secondary'"
                        :loading="perms[key] === 'pending'"
                        :aria-label="perms[key] === 'denied' ? copy.perms.openSettings : copy.perms.allowLabel(copy.perms.rows[key].title)"
                        @click="perms[key] === 'denied' ? openSystemSettings() : grant(key)"
                      >
                        {{ perms[key] === 'denied' ? copy.perms.openSettings : copy.perms.allow }}
                      </TxButton>
                    </div>
                  </li>
                </ul>

                <div class="flex items-center gap-3 text-xs tabular-nums text-tx-regular [&>:first-child]:min-w-0 [&>:first-child]:flex-1">
                  <TxProgressBar :percentage="Math.round((grantedCount / PERM_KEYS.length) * 100)" height="4px" :aria-label="copy.perms.summary(grantedCount, PERM_KEYS.length)" />
                  <span>{{ copy.perms.summary(grantedCount, PERM_KEYS.length) }}</span>
                </div>
                <p class="m-0 flex items-start gap-2 text-xs leading-[1.55] text-tx-regular">
                  <i class="i-carbon-locked mt-0.5 shrink-0 text-sm text-tx-subtle" aria-hidden="true" />
                  <span>{{ copy.perms.privacy }}</span>
                </p>
                <p class="m-0 text-xs leading-[1.5] text-tx-subtle empty:hidden">
                  {{ copy.perms.jit }}
                </p>
              </section>

              <!-- 5 · done -->
              <section v-else key="done" class="flex flex-col gap-3">
                <header class="mb-1 flex flex-col gap-1">
                  <h3
                    ref="headingRef"
                    tabindex="-1"
                    class="m-0 flex min-h-11 items-center gap-2 text-lg font-semibold leading-[1.35] focus:outline-none focus-visible:rounded-md focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-[3px] [&_.tx-keyframe-stroke-text]:max-w-full"
                  >
                    <span class="sr-only">{{ copy.done.title }}</span>
                    <TxKeyframeStrokeText
                      aria-hidden="true"
                      :text="copy.done.title"
                      :font-size="width >= 960 ? 34 : 28"
                      :font-weight="600"
                      :stroke-width="1.5"
                      stroke-color="var(--tx-color-primary)"
                      fill-color="var(--tx-text-color-primary)"
                    />
                  </h3>
                  <p class="m-0 text-[13px] leading-[1.55] text-tx-regular">
                    {{ copy.done.subtitle }}
                  </p>
                </header>

                <p class="m-0 text-sm text-tx-regular">
                  <TxGlowText mode="text-clip" :repeat="false" :active="!reducedMotion" color="var(--tx-color-primary)" :duration-ms="1600" :delay-ms="700">
                    {{ copy.done.hint(combo) }}
                  </TxGlowText>
                </p>

                <div class="flex justify-center gap-2.5 py-1.5" role="group" :aria-label="copy.done.keysLabel(combo)">
                  <TxKbd
                    v-for="part in heldParts"
                    :key="part.id"
                    class="!rounded-xl !px-3.5 transition-transform duration-[120ms] ease-[var(--tx-ease-out-strong,cubic-bezier(0.23,1,0.32,1))] motion-reduce:transition-none"
                    :class="[
                      isNarrow(width) ? '!h-12 !min-w-12 !text-[19px]' : '!h-14 !min-w-14 !text-[22px]',
                      part.lit ? 'translate-y-0.5' : '',
                    ]"
                    size="md"
                    :tone="part.lit ? 'primary' : 'default'"
                  >
                    {{ part.label }}
                  </TxKbd>
                </div>
                <div class="flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
                  <TxButton size="sm" variant="secondary" icon="i-carbon-mac-command" :disabled="summoned || pressing" @click="simulatePress">
                    {{ copy.done.simulate }}
                  </TxButton>
                  <span class="m-0 text-xs leading-[1.5] text-tx-subtle empty:hidden" aria-live="polite">{{ summoned ? copy.done.summoned : copy.done.tryIt }}</span>
                </div>

                <div
                  v-if="summoned && width < 1200"
                  class="rounded-2xl p-[18px] [box-shadow:inset_0_0_0_1px_var(--onb-line)]"
                  :style="{ background: DONE_DESK_BG }"
                >
                  <TxBorderBeam size="md" :theme="miniBeamTheme" :active="!reducedMotion" :border-radius="14">
                    <TemplateOnboardingCoreBox v-bind="miniProps" />
                  </TxBorderBeam>
                </div>

                <ul
                  class="m-0 grid list-none gap-x-3 gap-y-1 p-0 [&_.tx-card-item]:[--tx-card-item-padding:6px_4px] [&_.tx-card-item\_\_subtitle]:text-tx-regular [&_.tx-card-item\_\_title]:font-medium"
                  :class="isNarrow(width) ? 'grid-cols-1' : 'grid-cols-2'"
                >
                  <li v-for="row in summaryRows" :key="row.id">
                    <TxCardItem :icon-class="row.icon" :title="row.title" :subtitle="row.value" :avatar-size="30" avatar-shape="rounded" />
                  </li>
                </ul>
                <p class="m-0 text-xs leading-[1.5] text-tx-subtle empty:hidden">
                  {{ copy.done.change }}
                </p>
              </section>
            </TxTransition>
          </div>

          <footer
            class="flex h-[60px] shrink-0 items-center gap-3 [box-shadow:inset_0_1px_0_var(--onb-line)] [&_.tx-button\_\_inner]:gap-1.5"
            :class="isNarrow(width) ? 'px-3' : width >= 960 ? 'px-8' : 'px-6'"
          >
            <TxButton size="sm" variant="ghost" icon="i-carbon-arrow-left" :disabled="step === 0 || busy" @click="back">
              {{ copy.back }}
            </TxButton>
            <span
              class="min-w-0 flex-1 truncate text-right text-xs text-tx-subtle"
              :class="isNarrow(width) ? 'hidden' : ''"
              aria-live="polite"
            >{{ blockedText }}</span>
            <TxButton v-if="stepKey !== 'done'" size="sm" variant="primary" :disabled="!canContinue || busy" @click="next">
              {{ copy.next }}
              <i class="i-carbon-arrow-right" aria-hidden="true" />
            </TxButton>
            <TxButton v-else-if="!finished" size="sm" variant="primary" icon="i-carbon-launch" @click="finish">
              {{ copy.start }}
            </TxButton>
            <TxButton v-else size="sm" variant="secondary" icon="i-carbon-reset" @click="startOver">
              {{ copy.startOver }}
            </TxButton>
          </footer>

          <!-- The panel keeps its box while closed (it fades rather than
               unmounts), so it is inert until it opens. -->
          <div
            class="absolute bottom-[72px] left-1/2 z-[5] w-[min(340px,calc(100%-24px))] -translate-x-1/2"
            :class="noteOpen ? 'pointer-events-auto' : 'pointer-events-none'"
            :inert="noteOpen ? undefined : true"
            @mouseenter="holdNote('hover')"
            @mouseleave="releaseNote('hover')"
            @focusin="holdNote('focus')"
            @focusout="onNoteFocusOut"
          >
            <TxToastPanel :open="noteOpen" :tether="false" :stack="0" :aria-label="copy.latest">
              <div v-if="noteShown" class="flex items-center gap-2.5">
                <TxIconChip :size="30" :radius="9" tone="accent" variant="soft">
                  <i class="i-carbon-checkmark-outline" />
                </TxIconChip>
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <strong class="text-[13px] font-medium">{{ noteView.title }}</strong>
                  <span class="text-xs leading-[1.45] text-tx-subtle">{{ noteView.body }}</span>
                </div>
              </div>
            </TxToastPanel>
          </div>
        </main>

        <!-- ─── live preview (≥ 1200) ─── -->
        <aside
          v-if="width >= 1200"
          class="flex min-h-0 flex-col gap-3.5 overflow-y-auto bg-[color-mix(in_srgb,var(--tx-fill-color-lighter)_70%,var(--tx-bg-color))] px-5 py-6 [box-shadow:inset_1px_0_0_var(--onb-line)]"
          :aria-label="copy.preview.title"
        >
          <header>
            <h3 class="m-0 text-sm font-semibold">
              {{ copy.preview.title }}
            </h3>
            <p class="m-0 mt-0.5 text-xs text-tx-subtle">
              {{ copy.preview.desc }}
            </p>
          </header>
          <div
            class="flex flex-col gap-4 overflow-hidden rounded-[14px] pb-4 [box-shadow:inset_0_0_0_1px_var(--onb-line)]"
            :style="{ background: PREVIEW_DESK_BG }"
          >
            <div class="flex h-6 items-center justify-between bg-[color-mix(in_srgb,var(--tx-bg-color)_58%,transparent)] px-3 text-[11px] text-tx-regular" aria-hidden="true">
              <span class="inline-flex items-center gap-1.5 font-semibold">
                <TxIconChip :size="14" :radius="4" tone="ink" :font-size="9">T</TxIconChip>
                Tuff
              </span>
              <span>12:04</span>
            </div>
            <div class="px-[18px] pb-0 pt-[18px]">
              <TxBorderBeam v-if="summoned && stepKey === 'done'" size="md" :theme="miniBeamTheme" :active="!reducedMotion" :border-radius="14">
                <TemplateOnboardingCoreBox v-bind="miniProps" />
              </TxBorderBeam>
              <TemplateOnboardingCoreBox v-else v-bind="miniProps" />
            </div>
            <div class="flex flex-wrap justify-center gap-1.5 px-3">
              <TxStatusBadge v-for="key in PERM_KEYS" :key="key" :text="copy.preview.perm[key]" :status="PERM_TONE[perms[key]]" size="sm" />
            </div>
          </div>
          <p class="m-0 text-xs leading-[1.6] text-tx-subtle">
            {{ previewSummary }}
          </p>
        </aside>
      </div>
    </template>
  </TemplateFrame>
</template>
