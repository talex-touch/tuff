import type {
  LauncherParseResult,
  LauncherParserOptions,
  LauncherSourceId,
  VirtualInputFile,
} from './types'
import { parseAlfredFiles } from './parsers/alfred'
import { parseHapiGoFiles } from './parsers/hapigo'
import { parseRaycastFiles } from './parsers/raycast'
import { parseRubickFiles } from './parsers/rubick'
import { parseUtoolsFiles } from './parsers/utools'

export * from './types'
export * from './fingerprint'
export * from './redactor'
export * from './plist'
export * from './compatibility'
export { parseAlfredFiles } from './parsers/alfred'
export { parseRaycastFiles } from './parsers/raycast'
export { parseUtoolsFiles } from './parsers/utools'
export { parseRubickFiles } from './parsers/rubick'
export { parseHapiGoFiles } from './parsers/hapigo'

export function parseLauncherFiles(
  sourceId: LauncherSourceId,
  files: readonly VirtualInputFile[],
  options: LauncherParserOptions = {},
): LauncherParseResult {
  switch (sourceId) {
    case 'alfred':
      return parseAlfredFiles(files, options)
    case 'raycast':
      return parseRaycastFiles(files, options)
    case 'utools':
      return parseUtoolsFiles(files, options)
    case 'rubick':
      return parseRubickFiles(files, options)
    case 'hapigo':
      return parseHapiGoFiles(files, options)
  }
}
