import type { AppCatalogCategoryId } from './types'

/**
 * Supported locales for category-level semantic vocabulary.
 * Adding a language: append its tag here, register a rule in LOCALE_ALIAS_EXPANSIONS,
 * then add localized terms to category groups below.
 */
export const APP_CATALOG_ALIAS_LOCALES = ['en', 'zh', 'ja', 'ko'] as const
export type AppCatalogAliasLocale = (typeof APP_CATALOG_ALIAS_LOCALES)[number]

export type AppCatalogLocalizedAliasGroup = Partial<
  Record<AppCatalogAliasLocale, readonly string[]>
>

const ASCII_WORD_REGEX = /^[a-z]+$/
const SIBILANT_SUFFIX_REGEX = /(?:x|z|ch|sh)$/
const CONSONANT_Y_SUFFIX_REGEX = /[^aeiou]y$/

/**
 * Pure string list normalization (trimmed, case-insensitive deduplication preserving first casing).
 * Kept free of external dependencies (`chalk`, Node built-ins) per catalog contract.
 */
export function normalizeCatalogStringList(
  values: Iterable<string | null | undefined>,
): string[] {
  const seen = new Set<string>()
  const result: string[] = []

  for (const value of values) {
    const normalized = value?.trim()
    if (!normalized)
      continue

    const lookupKey = normalized.toLowerCase()
    if (seen.has(lookupKey))
      continue

    seen.add(lookupKey)
    result.push(normalized)
  }

  return result
}

/**
 * Words whose naive plural is not something a user would ever type. Aliases of two characters
 * or fewer ('im', 'ai', 'db', 'pm', 'vm'), aliases carrying digits ('2fa', 'k8s'), multi-word
 * phrases and words already ending in 's' are skipped structurally and stay out of this table.
 */
export const NON_PLURALIZABLE_ALIASES: ReadonlySet<string> = new Set([
  // Acronyms and clipped forms: 'apis' / 'infras' are not words.
  'api',
  'auth',
  'cad',
  'cli',
  'ftp',
  'http',
  'ide',
  'infra',
  'llm',
  'ocr',
  'pdf',
  'rdp',
  'rest',
  'sftp',
  'sql',
  'ssh',
  'vpn',
  // Verbs, gerunds and adjectives: the plural would be a conjugation, not a noun.
  'capture',
  'coding',
  'creative',
  'develop',
  'extract',
  'gaming',
  'meet',
  'remote',
  'streaming',
  'sync',
  'virtual',
  // Uncountable here, or the plural shifts meaning ('codes', 'securities', 'works', 'terms').
  'art',
  'audio',
  'cloud',
  'code',
  'internet',
  'kanban',
  'knowledge',
  'mail',
  'markdown',
  'media',
  'music',
  'office',
  'privacy',
  'productivity',
  'research',
  'security',
  'software',
  'storage',
  'system',
  'term',
  'virtualization',
  'web',
  'work',
  // Product and file format names.
  'docker',
  'git',
  'github',
  'zip',
])

/** Naive English pluralisation for catalog words. Exported so the rules can be tested directly. */
export function expandEnglishPlural(alias: string): readonly string[] {
  // Catalog words are lowercase ASCII by convention; phrases ('edit video'), digit-bearing
  // tokens ('k8s') and non-ASCII scripts never reach a plural rule.
  if (!ASCII_WORD_REGEX.test(alias))
    return [alias]
  if (alias.length <= 2)
    return [alias]
  if (alias.endsWith('s'))
    return [alias]
  if (NON_PLURALIZABLE_ALIASES.has(alias))
    return [alias]

  // Words already ending in 's' returned above, so the sibilant rule covers the rest.
  if (SIBILANT_SUFFIX_REGEX.test(alias))
    return [alias, `${alias}es`]
  if (CONSONANT_Y_SUFFIX_REGEX.test(alias))
    return [alias, `${alias.slice(0, -1)}ies`]
  return [alias, `${alias}s`]
}

const LOCALE_ALIAS_EXPANSIONS: Record<
  AppCatalogAliasLocale,
  (alias: string) => readonly string[]
> = {
  en: expandEnglishPlural,
  zh: alias => [alias],
  ja: alias => [alias],
  ko: alias => [alias],
}

export function compileAppCatalogAliasGroup(
  group: AppCatalogLocalizedAliasGroup,
): readonly string[] {
  const expanded: string[] = []

  for (const locale of APP_CATALOG_ALIAS_LOCALES) {
    const aliases = group[locale]
    if (!aliases)
      continue

    const expand = LOCALE_ALIAS_EXPANSIONS[locale]
    for (const alias of aliases) expanded.push(...expand(alias))
  }

  return normalizeCatalogStringList(expanded)
}

export const IM_ALIASES = compileAppCatalogAliasGroup({
  en: ['im', 'chat', 'messenger', 'message', 'messages'],
  zh: ['即时通讯', '聊天', '通讯'],
  ja: ['チャット', 'メッセンジャー', 'メッセージ'],
  ko: ['메신저', '채팅', '메시지'],
})

export const DESIGN_ALIASES = compileAppCatalogAliasGroup({
  en: ['design', 'designer', 'creative', 'graphics', 'image'],
  zh: ['设计', '作图'],
  ja: ['デザイン', '画像', 'グラフィック'],
  ko: ['디자인', '그래픽', '이미지'],
})

export const PRODUCT_DESIGN_ALIASES = compileAppCatalogAliasGroup({
  en: ['prototype', 'wireframe', 'product design', 'ui', 'ux'],
  zh: ['产品设计', '原型'],
  ja: ['プロトタイプ', 'ワイヤーフレーム'],
  ko: ['프로토타입', '와이어프레임', '제품 디자인'],
})

export const DESIGN_3D_ALIASES = compileAppCatalogAliasGroup({
  en: ['3d', 'modeling', 'render', 'cad'],
  zh: ['建模', '三维', '渲染'],
  ja: ['3Dモデリング', 'モデリング'],
  ko: ['3D 모델링', '모델링', '렌더링'],
})

export const DESIGN_ASSET_ALIASES = compileAppCatalogAliasGroup({
  en: ['asset', 'font', 'color', 'reference'],
  zh: ['素材', '字体', '取色'],
  ja: ['素材', 'フォント', 'カラー'],
  ko: ['에셋', '폰트', '컬러'],
})

export const DEV_ALIASES = compileAppCatalogAliasGroup({
  en: ['dev', 'develop', 'developer', 'code', 'coding', 'ide'],
  zh: ['开发', '编程'],
  ja: ['開発', 'プログラミング', 'エディタ'],
  ko: ['개발', '코딩', '프로그래밍'],
})

export const AI_CODING_ALIASES = compileAppCatalogAliasGroup({
  en: ['ai', 'agent', 'ai coding', 'copilot'],
  zh: ['智能编程', '代码助手', '助手'],
  ja: ['AI開発', 'コーディング支援'],
  ko: ['AI 코딩', '코딩 도우미'],
})

export const OFFICE_ALIASES = compileAppCatalogAliasGroup({
  en: ['office', 'work', 'document', 'docs'],
  zh: ['办公', '文档'],
  ja: ['オフィス', 'ドキュメント', '文書'],
  ko: ['오피스', '문서', '업무'],
})

export const BROWSER_ALIASES = compileAppCatalogAliasGroup({
  en: ['browser', 'web', 'internet'],
  zh: ['浏览器', '网页', '上网'],
  ja: ['ブラウザ', 'ウェブ'],
  ko: ['브라우저', '웹', '인터넷'],
})

export const TERMINAL_ALIASES = compileAppCatalogAliasGroup({
  en: ['terminal', 'shell', 'cli', 'console', 'term', 'command line'],
  zh: ['终端', '命令行'],
  ja: ['ターミナル', '端末', 'コマンドライン'],
  ko: ['터미널', '쉘', '명령줄'],
})

export const NOTES_ALIASES = compileAppCatalogAliasGroup({
  en: ['notes', 'note', 'memo', 'knowledge'],
  zh: ['笔记', '备忘录', '知识库'],
  ja: ['ノート', 'メモ'],
  ko: ['노트', '메모', '필기'],
})

export const MEETING_ALIASES = compileAppCatalogAliasGroup({
  en: ['meeting', 'meet', 'conference', 'video meeting'],
  zh: ['会议', '视频会议', '开会'],
  ja: ['会議', 'ミーティング', 'ビデオ会議'],
  ko: ['회의', '화상회의', '미팅'],
})

export const CLOUD_ALIASES = compileAppCatalogAliasGroup({
  en: ['cloud', 'drive', 'sync', 'storage'],
  zh: ['云盘', '网盘', '同步'],
  ja: ['クラウド', 'ドライブ', '同期'],
  ko: ['클라우드', '드라이브', '동기화'],
})

export const AI_ALIASES = compileAppCatalogAliasGroup({
  en: ['ai', 'agent', 'chatbot', 'llm', 'assistant'],
  zh: ['智能', '助手'],
  ja: ['生成AI', 'アシスタント', 'チャットボット'],
  ko: ['인공지능', '어시스턴트', '챗봇'],
})

export const LOCAL_LLM_ALIASES = compileAppCatalogAliasGroup({
  en: ['local llm', 'local ai', 'model'],
  zh: ['本地模型', '大模型'],
  ja: ['ローカルLLM', 'ローカルAI'],
  ko: ['로컬 LLM', '로컬 AI'],
})

export const TASK_ALIASES = compileAppCatalogAliasGroup({
  en: ['pm', 'task', 'todo', 'kanban', 'project'],
  zh: ['项目', '任务', '待办'],
  ja: ['タスク', 'プロジェクト', '予定'],
  ko: ['작업', '할일', '프로젝트'],
})

export const MINDMAP_ALIASES = compileAppCatalogAliasGroup({
  en: ['mindmap', 'mind map', 'diagram', 'whiteboard', 'flowchart'],
  zh: ['思维导图', '脑图', '白板', '流程图'],
  ja: ['マインドマップ', 'ホワイトボード', '図表'],
  ko: ['마인드맵', '화이트보드', '다이어그램'],
})

export const DATABASE_ALIASES = compileAppCatalogAliasGroup({
  en: ['db', 'database', 'sql'],
  zh: ['数据库'],
  ja: ['データベース'],
  ko: ['데이터베이스'],
})

export const API_ALIASES = compileAppCatalogAliasGroup({
  en: ['api', 'http', 'request', 'rest'],
  zh: ['接口', '调试'],
  ja: ['APIクライアント', 'リクエスト'],
  ko: ['API 클라이언트', '요청'],
})

export const DEVOPS_ALIASES = compileAppCatalogAliasGroup({
  en: ['devops', 'infra', 'container', 'docker', 'k8s', 'kubernetes'],
  zh: ['运维', '容器'],
  ja: ['コンテナ', 'インフラ'],
  ko: ['컨테이너', '데브옵스', '인프라'],
})

export const GIT_ALIASES = compileAppCatalogAliasGroup({
  en: ['git', 'repo', 'repository', 'github'],
  zh: ['代码仓库', '仓库'],
  ja: ['リポジトリ', 'バージョン管理'],
  ko: ['저장소', '깃'],
})

export const SCREENSHOT_ALIASES = compileAppCatalogAliasGroup({
  en: ['screenshot', 'capture', 'ocr', 'screen', 'recording'],
  zh: ['截图', '录屏', '识别'],
  ja: ['スクリーンショット', '画面録画', 'キャプチャ'],
  ko: ['스크린샷', '화면 캡처', '화면 녹화'],
})

export const MEDIA_ALIASES = compileAppCatalogAliasGroup({
  en: ['video', 'audio', 'music', 'player', 'media', 'movie', 'edit video'],
  zh: ['视频', '音频', '音乐', '播放器', '电影'],
  ja: ['動画', '音楽', 'プレーヤー', 'メディア'],
  ko: ['동영상', '음악', '플레이어', '미디어'],
})

export const MEDIA_STREAM_ALIASES = compileAppCatalogAliasGroup({
  en: ['stream', 'streaming', 'broadcast', 'live'],
  zh: ['直播', '推流'],
  ja: ['配信', 'ライブ配信'],
  ko: ['방송', '스트리밍'],
})

export const ARCHIVE_ALIASES = compileAppCatalogAliasGroup({
  en: ['zip', 'archive', 'compress', 'extract'],
  zh: ['压缩', '解压'],
  ja: ['圧縮', '解凍', 'アーカイブ'],
  ko: ['압축', '압축 해제'],
})

export const TRANSFER_ALIASES = compileAppCatalogAliasGroup({
  en: ['ftp', 'sftp', 'transfer', 'file transfer'],
  zh: ['传输', '文件传输'],
  ja: ['ファイル転送', '転送'],
  ko: ['파일 전송', '전송'],
})

export const SECURITY_ALIASES = compileAppCatalogAliasGroup({
  en: ['password', 'secret', '2fa', 'auth', 'security'],
  zh: ['密码', '验证器', '安全'],
  ja: ['パスワード', '認証', 'セキュリティ'],
  ko: ['비밀번호', '보안', '인증'],
})

export const NETWORK_ALIASES = compileAppCatalogAliasGroup({
  en: ['vpn', 'proxy', 'network'],
  zh: ['网络', '代理'],
  ja: ['ネットワーク', 'プロキシ'],
  ko: ['네트워크', '프록시'],
})

export const REMOTE_ALIASES = compileAppCatalogAliasGroup({
  en: ['remote', 'ssh', 'rdp'],
  zh: ['远程'],
  ja: ['リモート', '遠隔操作'],
  ko: ['원격', '원격 제어'],
})

export const VIRTUALIZATION_ALIASES = compileAppCatalogAliasGroup({
  en: ['vm', 'virtual', 'virtualization'],
  zh: ['虚拟机'],
  ja: ['仮想マシン', '仮想化'],
  ko: ['가상머신', '가상화'],
})

export const EMAIL_ALIASES = compileAppCatalogAliasGroup({
  en: ['email', 'mail', 'inbox'],
  zh: ['邮件', '邮箱'],
  ja: ['メール', '受信トレイ'],
  ko: ['이메일', '메일'],
})

export const DOWNLOAD_ALIASES = compileAppCatalogAliasGroup({
  en: ['download', 'downloader'],
  zh: ['下载', '下载器'],
  ja: ['ダウンロード', 'ダウンローダー'],
  ko: ['다운로드', '다운로더'],
})

export const LAUNCHER_ALIASES = compileAppCatalogAliasGroup({
  en: ['launcher', 'utility', 'productivity', 'tool'],
  zh: ['启动器', '效率', '工具'],
  ja: ['ランチャー', 'ユーティリティ'],
  ko: ['런처', '유틸리티', '생산성'],
})

export const SYSTEM_CORE_ALIASES = compileAppCatalogAliasGroup({
  en: ['system', 'settings', 'preference', 'utility'],
  zh: ['系统', '设置', '系统工具'],
  ja: ['システム', '設定'],
  ko: ['시스템', '설정'],
})

export const FILE_MANAGER_ALIASES = compileAppCatalogAliasGroup({
  en: ['file manager', 'explorer', 'finder', 'files', 'folder'],
  zh: ['文件管理', '文件浏览器', '资源管理器', '文件夹'],
  ja: ['ファイルマネージャー', 'エクスプローラー', 'ファインダー'],
  ko: ['파일 관리자', '탐색기', '파인더'],
})

export const GAMING_ALIASES = compileAppCatalogAliasGroup({
  en: ['game', 'gaming', 'store'],
  zh: ['游戏', '游戏平台'],
  ja: ['ゲーム'],
  ko: ['게임'],
})

/**
 * Maps every canonical AppCatalogCategoryId to its compiled multi-language semantic aliases.
 * Guarantees 100% preservation of every legacy alias group from `app-semantic-catalog.ts`.
 */
export const CATEGORY_ALIAS_MAP: Readonly<Record<AppCatalogCategoryId, readonly string[]>> = {
  'im': IM_ALIASES,
  'meeting': MEETING_ALIASES,
  'email': EMAIL_ALIASES,
  'browser': BROWSER_ALIASES,
  'dev.ide': DEV_ALIASES,
  'dev.ai_coding': normalizeCatalogStringList([...DEV_ALIASES, ...AI_CODING_ALIASES]),
  'dev.terminal': normalizeCatalogStringList([...DEV_ALIASES, ...TERMINAL_ALIASES]),
  'dev.git': GIT_ALIASES,
  'dev.api': normalizeCatalogStringList([...DEV_ALIASES, ...API_ALIASES]),
  'dev.db': normalizeCatalogStringList([...DEV_ALIASES, ...DATABASE_ALIASES]),
  'dev.devops': normalizeCatalogStringList([...DEV_ALIASES, ...DEVOPS_ALIASES]),
  'dev.remote': REMOTE_ALIASES,
  'dev.vm': VIRTUALIZATION_ALIASES,
  'design.ui': normalizeCatalogStringList([...DESIGN_ALIASES, ...PRODUCT_DESIGN_ALIASES]),
  'design.graphic': DESIGN_ALIASES,
  'design.3d': normalizeCatalogStringList([...DESIGN_ALIASES, ...DESIGN_3D_ALIASES]),
  'design.asset': normalizeCatalogStringList([...DESIGN_ALIASES, ...DESIGN_ASSET_ALIASES]),
  'office.suite': OFFICE_ALIASES,
  'office.notes': NOTES_ALIASES,
  'office.task': TASK_ALIASES,
  'office.mindmap': MINDMAP_ALIASES,
  'cloud.drive': CLOUD_ALIASES,
  'ai.assistant': AI_ALIASES,
  'ai.local_llm': normalizeCatalogStringList([...AI_ALIASES, ...LOCAL_LLM_ALIASES]),
  'media.music': MEDIA_ALIASES,
  'media.video': MEDIA_ALIASES,
  'media.editor': MEDIA_ALIASES,
  'media.stream': normalizeCatalogStringList([...MEDIA_ALIASES, ...MEDIA_STREAM_ALIASES]),
  'utility.screenshot': SCREENSHOT_ALIASES,
  'utility.archive': ARCHIVE_ALIASES,
  'utility.download': DOWNLOAD_ALIASES,
  'utility.security': SECURITY_ALIASES,
  'utility.network': NETWORK_ALIASES,
  'utility.transfer': TRANSFER_ALIASES,
  'utility.launcher': LAUNCHER_ALIASES,
  'system.core': SYSTEM_CORE_ALIASES,
  'system.file_manager': FILE_MANAGER_ALIASES,
  'gaming': GAMING_ALIASES,
}

export function getCategorySemanticAliases(category: AppCatalogCategoryId): readonly string[] {
  return CATEGORY_ALIAS_MAP[category] ?? []
}

export function resolveCategoryAliasesForEntry(
  categories: readonly AppCatalogCategoryId[],
): string[] {
  const collected: string[] = []
  for (const category of categories) {
    collected.push(...getCategorySemanticAliases(category))
  }
  return normalizeCatalogStringList(collected)
}
