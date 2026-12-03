import type { CreateOptions } from './commands/create'
import type { Locale } from './i18n'
import process from 'node:process'

export interface GlobalFlags {
  args: string[]
  lang: Locale | null
  local: boolean
  apiBase: string | null
  configDir: string | null
  nonInteractive: boolean
  debug: boolean
}

export interface ParsedCreateArgs {
  help: boolean
  options: CreateOptions
}

export interface ParsedSetupMcpArgs {
  help: boolean
  status: boolean
  json: boolean
}

const VALID_CREATE_TYPES = new Set<NonNullable<CreateOptions['type']>>([
  'declarative',
  'live',
  'surface',
  'basic',
  'ui',
  'service',
])

const VALID_CREATE_TEMPLATES = new Set<NonNullable<CreateOptions['template']>>([
  'default',
  'remote',
  'translation',
  'image',
  'custom',
])

const VALID_CREATE_UI_FRAMEWORKS = new Set<NonNullable<CreateOptions['uiFramework']>>([
  'vue',
  'react',
  'none',
])

function readOptionValue(
  args: string[],
  index: number,
  flag: string,
): { value: string, nextIndex: number } {
  const arg = args[index] ?? ''
  const eqIndex = arg.indexOf('=')
  if (eqIndex !== -1) {
    const value = arg.slice(eqIndex + 1).trim()
    if (!value)
      throw new Error(`Missing value for ${flag}`)
    return { value, nextIndex: index }
  }
  const next = args[index + 1]
  if (!next || next.startsWith('-'))
    throw new Error(`Missing value for ${flag}`)
  return { value: next.trim(), nextIndex: index + 1 }
}

function normalizeCreateLanguage(raw: string): NonNullable<CreateOptions['language']> {
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'typescript' || normalized === 'ts')
    return 'typescript'
  if (normalized === 'javascript' || normalized === 'js')
    return 'javascript'
  throw new Error(`Invalid --language value: ${raw}. Expected one of: typescript, javascript`)
}

export function parseGlobalFlags(argv: string[]): GlobalFlags {
  let lang: Locale | null = null
  let local = false
  let apiBase: string | null = null
  let configDir: string | null = null
  let nonInteractive = false
  let debug = false
  const args: string[] = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg.startsWith('--lang=')) {
      const value = arg.slice(7).toLowerCase()
      if (value !== 'en' && value !== 'zh')
        throw new Error(`Invalid --lang value: ${arg.slice(7)}`)
      lang = value as Locale
      continue
    }
    if (arg === '--lang') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-'))
        throw new Error('Missing value for --lang')
      const value = next.toLowerCase()
      if (value !== 'en' && value !== 'zh')
        throw new Error(`Invalid --lang value: ${next}`)
      lang = value as Locale
      i += 1
      continue
    }
    if (arg === '--local') {
      local = true
      continue
    }
    if (arg === '--non-interactive') {
      nonInteractive = true
      continue
    }
    if (arg === '--debug') {
      debug = true
      continue
    }
    if (arg === '--api-base') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-'))
        throw new Error('Missing value for --api-base')
      apiBase = next
      i += 1
      continue
    }
    if (arg.startsWith('--api-base=')) {
      apiBase = arg.slice(11)
      if (!apiBase)
        throw new Error('Missing value for --api-base')
      continue
    }
    if (arg === '--config-dir') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-'))
        throw new Error('Missing value for --config-dir')
      configDir = next
      i += 1
      continue
    }
    if (arg.startsWith('--config-dir=')) {
      configDir = arg.slice(13)
      if (!configDir)
        throw new Error('Missing value for --config-dir')
      continue
    }
    args.push(arg)
  }

  return { args, lang, local, apiBase, configDir, nonInteractive, debug }
}

export function parseCreateArgs(
  args: string[],
  context: {
    env?: NodeJS.ProcessEnv
    nonInteractive?: boolean
  } = {},
): ParsedCreateArgs {
  const options: CreateOptions = {}
  let help = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg === '--yes' || arg === '-y') {
      options.yes = true
      continue
    }
    if (arg === '--official') {
      options.official = true
      continue
    }
    if (arg === '--skip-install') {
      options.skipInstall = true
      continue
    }
    if (arg === '--type' || arg.startsWith('--type=') || arg === '-t' || arg.startsWith('-t=')) {
      const { value, nextIndex } = readOptionValue(args, i, '--type')
      const normalized = value.toLowerCase() as NonNullable<CreateOptions['type']>
      if (!VALID_CREATE_TYPES.has(normalized)) {
        throw new Error(
          `Invalid --type value: ${value}. Expected one of: declarative, live, surface, basic, ui, service`,
        )
      }
      options.type = normalized
      i = nextIndex
      continue
    }
    if (arg === '--template' || arg.startsWith('--template=')) {
      const { value, nextIndex } = readOptionValue(args, i, '--template')
      const normalized = value.toLowerCase() as NonNullable<CreateOptions['template']>
      if (!VALID_CREATE_TEMPLATES.has(normalized)) {
        throw new Error(
          `Invalid --template value: ${value}. Expected one of: default, remote, translation, image, custom`,
        )
      }
      options.template = normalized
      i = nextIndex
      continue
    }
    if (arg === '--language' || arg.startsWith('--language=')) {
      const { value, nextIndex } = readOptionValue(args, i, '--language')
      options.language = normalizeCreateLanguage(value)
      i = nextIndex
      continue
    }
    if (arg === '--ui-framework' || arg.startsWith('--ui-framework=')) {
      const { value, nextIndex } = readOptionValue(args, i, '--ui-framework')
      const normalized = value.toLowerCase() as NonNullable<CreateOptions['uiFramework']>
      if (!VALID_CREATE_UI_FRAMEWORKS.has(normalized)) {
        throw new Error(
          `Invalid --ui-framework value: ${value}. Expected one of: vue, react, none`,
        )
      }
      options.uiFramework = normalized
      i = nextIndex
      continue
    }
    if (arg === '--package-name' || arg.startsWith('--package-name=')) {
      const { value, nextIndex } = readOptionValue(args, i, '--package-name')
      options.packageName = value
      i = nextIndex
      continue
    }
    if (
      arg === '--output-dir'
      || arg.startsWith('--output-dir=')
      || arg === '--output'
      || arg.startsWith('--output=')
      || arg === '-o'
      || arg.startsWith('-o=')
    ) {
      const { value, nextIndex } = readOptionValue(args, i, '--output-dir')
      options.outputDir = value
      i = nextIndex
      continue
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown create option: ${arg}`)
    }
    if (!options.name) {
      options.name = arg
      continue
    }
    throw new Error(`Unexpected argument for create: ${arg}`)
  }

  const env = context.env ?? process.env
  if (context.nonInteractive || env.TUFF_NON_INTERACTIVE === '1') {
    options.yes = true
  }

  return { help, options }
}

export function formatCreateHelp(commandName = 'tuff'): string {
  return [
    `Usage: ${commandName} create [name] [options]`,
    '',
    'Create a new Tuff plugin following the 3-tier UI ladder.',
    '',
    'Options:',
    '  --type, -t <tier>        Plugin tier: declarative (default), live, surface (aliases: basic, service, ui)',
    '  --template <name>        Template source: default (built-in), remote, translation, image, custom',
    '  --language <lang>        Source language: typescript (ts) or javascript (js)',
    '  --ui-framework <fw>      UI framework hint: vue, react, none',
    '  --package-name <name>    Explicit npm package name override',
    '  --output-dir, -o <dir>   Parent output directory (default: .)',
    '  --official               Use official @talex-touch/*-plugin naming & metadata',
    '  --skip-install           Skip dependency installation prompt/step',
    '  --yes, -y                Accept defaults without interactive confirmations',
    '  --help, -h               Show this help message',
    '',
  ].join('\n')
}

export function parseSetupMcpArgs(args: string[]): ParsedSetupMcpArgs {
  let help = false
  let status = false
  let json = false

  for (const arg of args) {
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg === '--status') {
      status = true
      continue
    }
    if (arg === '--json') {
      json = true
      status = true
      continue
    }
    throw new Error(`Unknown setup mcp option: ${arg}`)
  }

  return { help, status, json }
}

export function isDebugEnabled(
  debugFlag = false,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (debugFlag)
    return true
  const raw = (env.DEBUG ?? env.TUFF_DEBUG ?? '').trim().toLowerCase()
  return raw !== '' && raw !== '0' && raw !== 'false'
}

export function formatCliError(
  error: unknown,
  options: {
    debug?: boolean
    env?: NodeJS.ProcessEnv
  } = {},
): string {
  if (isDebugEnabled(options.debug, options.env)) {
    return error instanceof Error ? (error.stack ?? error.message) : String(error)
  }
  const message = error instanceof Error ? error.message : String(error)
  return `Error: ${message}`
}
