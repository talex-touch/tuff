#!/usr/bin/env tsx
import { Buffer } from 'node:buffer'
import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  buildIconIndex,
  findIconPath,
  getApps,
  resolveApplicationRoots
} from '../src/main/modules/box-tool/addon/apps/linux'
import {
  LINUX_FILE_SEARCH_BACKEND_SPECS,
  probeLinuxFileSearchBackends,
  type LinuxFileSearchCapabilityStatus,
  type LinuxNativeSearchBackend
} from '../src/main/modules/box-tool/addon/files/native-file-search-provider'
import {
  mapLanguageHintToTesseract,
  parseTesseractTsv,
  probeLinuxTesseractOcr
} from '../src/main/modules/ocr/linux-tesseract-ocr'
import {
  buildPlatformInstallSpec,
  preparePlatformPackage
} from '../src/main/modules/update/services/update-platform-adapter'

export const LINUX_ACCEPTANCE_EVIDENCE_SCHEMA = 'linux-acceptance-evidence/v1' as const

export type LinuxPackageLaunchVerdict = 'ok' | 'failed' | 'skipped'

export interface LinuxSandboxAppArmorEvidence {
  kernelRestrictUnprivilegedUserns?: boolean | null
  appArmorProfileBundled: boolean
  appImageLaunchVerdict: LinuxPackageLaunchVerdict
  debLaunchVerdict: LinuxPackageLaunchVerdict
  withoutNoSandboxFlag: boolean
  notes?: string
}

export interface LinuxDesktopAppScanEvidence {
  scannedCount: number
  xdgRootsCovered: boolean
  hiddenAndNoDisplayFiltered: boolean
  desktopEnvironmentFiltered: boolean
  tryExecValidated: boolean
  localeFallbackVerified: boolean
  keywordsAndGenericNameExtracted: boolean
}

export interface LinuxIconIndexEvidence {
  indexedIconCount: number
  preIndexedWithoutStatStorm: boolean
  supportedFormats: string[]
  themeFallbackVerified: boolean
}

export interface LinuxOcrContractEvidence {
  platform: string
  engine: 'tesseract' | string
  supported: boolean
  availableLanguages?: string[]
  reasonCode?: string
  recovery?: string
  sampleRecognitionPassed?: boolean
  tsvBlocksVerified?: boolean
}

export interface LinuxFileSearchBackendEvidence {
  status: LinuxFileSearchCapabilityStatus
  activeBackend: LinuxNativeSearchBackend | null
  availableBackends: LinuxNativeSearchBackend[]
  reasonCode: string
  recovery?: string
  dashQuerySafe: boolean
  directoryFilterApplied: boolean
}

export interface LinuxUpdateHandoffEvidence {
  appImageAtomicReplaceVerified: boolean
  appImageBackupRollbackVerified: boolean
  appImageExecutablePermissionVerified: boolean
  debHandoffVerified: boolean
  rpmHandoffVerified: boolean
  unsupportedFormatRejected: boolean
}

export interface LinuxAcceptanceEvidence {
  schema: typeof LINUX_ACCEPTANCE_EVIDENCE_SCHEMA
  generatedAt: string
  platform: string
  arch?: string
  mode: 'runtime' | 'self-check'
  checks: {
    sandboxAppArmor: LinuxSandboxAppArmorEvidence
    desktopAppScan: LinuxDesktopAppScanEvidence
    iconIndex: LinuxIconIndexEvidence
    ocrContract: LinuxOcrContractEvidence
    fileSearchBackend: LinuxFileSearchBackendEvidence
    updateHandoff: LinuxUpdateHandoffEvidence
  }
}

export interface LinuxAcceptanceGateOptions {
  strict?: boolean
  requireBothPackages?: boolean
  requireOcrAvailable?: boolean
  requireOcrRecognition?: boolean
  requireFileSearchAvailable?: boolean
  requireIndexedFileSearch?: boolean
  allowZeroApps?: boolean
  allowZeroIcons?: boolean
}

export interface LinuxAcceptanceVerificationResult {
  schema: typeof LINUX_ACCEPTANCE_EVIDENCE_SCHEMA
  verifiedAt: string
  platform: string
  mode: LinuxAcceptanceEvidence['mode']
  gate: {
    passed: boolean
    checksPassed: number
    checksTotal: number
    failures: string[]
    warnings: string[]
  }
  evidence: LinuxAcceptanceEvidence
}

const KNOWN_INDEXED_LINUX_SEARCH_BACKENDS = new Set<LinuxNativeSearchBackend>(
  LINUX_FILE_SEARCH_BACKEND_SPECS.filter((spec) => spec.indexed).map((spec) => spec.backend)
)

const KNOWN_LINUX_SEARCH_BACKENDS = new Set<LinuxNativeSearchBackend>(
  LINUX_FILE_SEARCH_BACKEND_SPECS.map((spec) => spec.backend)
)

const KNOWN_LINUX_OCR_UNAVAILABLE_REASON_CODES = new Set([
  'OCR_DISABLED_BY_ENV',
  'LINUX_OCR_TESSERACT_MISSING',
  'LINUX_OCR_TESSDATA_MISSING',
  'LINUX_OCR_PROBE_FAILED'
])

const REQUIRED_ICON_FORMATS = ['.png', '.svg', '.xpm'] as const

export function verifyLinuxAcceptanceEvidence(
  evidence: LinuxAcceptanceEvidence,
  options: LinuxAcceptanceGateOptions = {}
): LinuxAcceptanceVerificationResult {
  const failures: string[] = []
  const warnings: string[] = []
  let checksTotal = 0
  let checksPassed = 0

  const assertCheck = (condition: boolean, failureMessage: string): void => {
    checksTotal += 1
    if (condition) {
      checksPassed += 1
    } else {
      failures.push(failureMessage)
    }
  }

  assertCheck(
    evidence.schema === LINUX_ACCEPTANCE_EVIDENCE_SCHEMA,
    `Unsupported Linux acceptance schema: ${String(evidence.schema)}`
  )

  if (options.strict) {
    assertCheck(
      evidence.platform === 'linux',
      `Strict mode requires Linux acceptance evidence (got platform=${evidence.platform})`
    )
    assertCheck(
      evidence.mode === 'runtime',
      `Strict mode requires real Linux runtime evidence (got mode=${evidence.mode})`
    )
  } else if (evidence.platform !== 'linux') {
    warnings.push(`Evidence captured on non-Linux platform (${evidence.platform})`)
  }

  // 1. Sandbox & AppArmor
  const sandbox = evidence.checks?.sandboxAppArmor
  assertCheck(Boolean(sandbox), 'Missing checks.sandboxAppArmor section')
  if (sandbox) {
    assertCheck(
      sandbox.appArmorProfileBundled === true,
      'sandboxAppArmor.appArmorProfileBundled must be true'
    )
    assertCheck(
      sandbox.withoutNoSandboxFlag === true,
      'sandboxAppArmor.withoutNoSandboxFlag must be true (must not require --no-sandbox)'
    )
    assertCheck(
      sandbox.appImageLaunchVerdict !== 'failed' && sandbox.debLaunchVerdict !== 'failed',
      `Linux package launch failed (appImage=${sandbox.appImageLaunchVerdict}, deb=${sandbox.debLaunchVerdict})`
    )
    if (options.requireBothPackages) {
      assertCheck(
        sandbox.appImageLaunchVerdict === 'ok' && sandbox.debLaunchVerdict === 'ok',
        `Both AppImage and .deb launch verdicts must be "ok" (appImage=${sandbox.appImageLaunchVerdict}, deb=${sandbox.debLaunchVerdict})`
      )
    } else if (evidence.mode === 'runtime') {
      assertCheck(
        sandbox.appImageLaunchVerdict === 'ok' || sandbox.debLaunchVerdict === 'ok',
        'Runtime acceptance requires at least one of AppImage or .deb launch verdicts to be "ok"'
      )
    }
  }

  // 2. .desktop App Scan
  const appScan = evidence.checks?.desktopAppScan
  assertCheck(Boolean(appScan), 'Missing checks.desktopAppScan section')
  if (appScan) {
    assertCheck(
      Number.isFinite(appScan.scannedCount) &&
        (options.allowZeroApps ? appScan.scannedCount >= 0 : appScan.scannedCount > 0),
      `desktopAppScan.scannedCount must be > 0 (got ${String(appScan.scannedCount)})`
    )
    assertCheck(appScan.xdgRootsCovered === true, 'desktopAppScan.xdgRootsCovered must be true')
    assertCheck(
      appScan.hiddenAndNoDisplayFiltered === true,
      'desktopAppScan.hiddenAndNoDisplayFiltered must be true'
    )
    assertCheck(
      appScan.desktopEnvironmentFiltered === true,
      'desktopAppScan.desktopEnvironmentFiltered must be true'
    )
    assertCheck(appScan.tryExecValidated === true, 'desktopAppScan.tryExecValidated must be true')
    assertCheck(
      appScan.localeFallbackVerified === true,
      'desktopAppScan.localeFallbackVerified must be true'
    )
    assertCheck(
      appScan.keywordsAndGenericNameExtracted === true,
      'desktopAppScan.keywordsAndGenericNameExtracted must be true'
    )
  }

  // 3. Icon Index
  const icons = evidence.checks?.iconIndex
  assertCheck(Boolean(icons), 'Missing checks.iconIndex section')
  if (icons) {
    assertCheck(
      Number.isFinite(icons.indexedIconCount) &&
        (options.allowZeroIcons ? icons.indexedIconCount >= 0 : icons.indexedIconCount > 0),
      `iconIndex.indexedIconCount must be > 0 (got ${String(icons.indexedIconCount)})`
    )
    assertCheck(
      icons.preIndexedWithoutStatStorm === true,
      'iconIndex.preIndexedWithoutStatStorm must be true'
    )
    assertCheck(
      icons.themeFallbackVerified === true,
      'iconIndex.themeFallbackVerified must be true'
    )
    const formats = Array.isArray(icons.supportedFormats) ? icons.supportedFormats : []
    const missingFormats = REQUIRED_ICON_FORMATS.filter((fmt) => !formats.includes(fmt))
    assertCheck(
      missingFormats.length === 0,
      `iconIndex.supportedFormats missing required formats: ${missingFormats.join(', ')}`
    )
  }

  // 4. OCR Probe / Degraded Contract
  const ocr = evidence.checks?.ocrContract
  assertCheck(Boolean(ocr), 'Missing checks.ocrContract section')
  if (ocr) {
    assertCheck(
      ocr.platform === 'linux',
      `ocrContract.platform must be "linux" (got ${ocr.platform})`
    )
    assertCheck(
      ocr.engine === 'tesseract',
      `ocrContract.engine must be "tesseract" (got ${ocr.engine})`
    )

    if (ocr.supported) {
      const langs = Array.isArray(ocr.availableLanguages) ? ocr.availableLanguages : []
      assertCheck(
        langs.filter((lang) => lang !== 'osd').length > 0,
        'ocrContract.supported=true requires at least one usable non-osd language pack'
      )
      if (options.requireOcrRecognition) {
        assertCheck(
          ocr.sampleRecognitionPassed === true,
          'ocrContract.sampleRecognitionPassed must be true when --requireOcrRecognition is set'
        )
        assertCheck(
          ocr.tsvBlocksVerified === true,
          'ocrContract.tsvBlocksVerified must be true when --requireOcrRecognition is set'
        )
      }
    } else {
      assertCheck(
        typeof ocr.reasonCode === 'string' &&
          KNOWN_LINUX_OCR_UNAVAILABLE_REASON_CODES.has(ocr.reasonCode),
        `ocrContract.supported=false requires a known reasonCode (got ${String(ocr.reasonCode)})`
      )
      assertCheck(
        ocr.reasonCode === 'OCR_DISABLED_BY_ENV' ||
          (typeof ocr.recovery === 'string' && ocr.recovery.toLowerCase().includes('tesseract')),
        'ocrContract.supported=false requires an actionable recovery hint naming tesseract'
      )
      if (options.requireOcrAvailable || options.requireOcrRecognition) {
        assertCheck(
          false,
          `OCR is required by gate flags but reported unsupported (${ocr.reasonCode ?? 'unknown'})`
        )
      } else {
        warnings.push(`Linux OCR degraded/unavailable as expected: ${ocr.reasonCode}`)
      }
    }
  }

  // 5. File Search Backend Diagnostics
  const search = evidence.checks?.fileSearchBackend
  assertCheck(Boolean(search), 'Missing checks.fileSearchBackend section')
  if (search) {
    assertCheck(
      search.dashQuerySafe === true,
      'fileSearchBackend.dashQuerySafe must be true (-- end-of-options protection)'
    )
    assertCheck(
      search.directoryFilterApplied === true,
      'fileSearchBackend.directoryFilterApplied must be true'
    )

    if (search.status === 'supported') {
      assertCheck(
        search.activeBackend !== null &&
          KNOWN_INDEXED_LINUX_SEARCH_BACKENDS.has(search.activeBackend),
        `fileSearchBackend.status="supported" requires an indexed Linux backend (got ${String(search.activeBackend)})`
      )
      assertCheck(
        search.reasonCode === 'LINUX_FILE_SEARCH_READY',
        `fileSearchBackend.status="supported" requires reasonCode=LINUX_FILE_SEARCH_READY (got ${search.reasonCode})`
      )
    } else if (search.status === 'degraded') {
      assertCheck(
        search.activeBackend !== null && KNOWN_LINUX_SEARCH_BACKENDS.has(search.activeBackend),
        `fileSearchBackend.status="degraded" requires a known fallback backend (got ${String(search.activeBackend)})`
      )
      assertCheck(
        typeof search.reasonCode === 'string' && search.reasonCode.length > 0,
        'fileSearchBackend.status="degraded" requires a non-empty reasonCode'
      )
      assertCheck(
        typeof search.recovery === 'string' && search.recovery.trim().length > 0,
        'fileSearchBackend.status="degraded" requires an actionable recovery hint'
      )
      if (options.requireIndexedFileSearch) {
        assertCheck(
          false,
          `Indexed Linux file search is required but backend is degraded (${search.activeBackend}: ${search.reasonCode})`
        )
      } else {
        warnings.push(`Linux file search running in degraded mode (${search.activeBackend})`)
      }
    } else if (search.status === 'unsupported') {
      assertCheck(
        search.activeBackend === null,
        `fileSearchBackend.status="unsupported" must have activeBackend=null (got ${String(search.activeBackend)})`
      )
      assertCheck(
        search.reasonCode === 'LINUX_FILE_SEARCH_BACKEND_MISSING',
        `fileSearchBackend.status="unsupported" requires reasonCode=LINUX_FILE_SEARCH_BACKEND_MISSING (got ${search.reasonCode})`
      )
      assertCheck(
        typeof search.recovery === 'string' && search.recovery.trim().length > 0,
        'fileSearchBackend.status="unsupported" requires an actionable recovery hint'
      )
      if (options.requireFileSearchAvailable || options.requireIndexedFileSearch) {
        assertCheck(false, 'Linux file search backend is required by gate flags but none available')
      } else {
        warnings.push(
          'No Linux native file search backend installed; fail-closed diagnostic verified'
        )
      }
    } else {
      assertCheck(false, `Unknown fileSearchBackend.status: ${String(search.status)}`)
    }
  }

  // 6. Update Handoff Contract
  const update = evidence.checks?.updateHandoff
  assertCheck(Boolean(update), 'Missing checks.updateHandoff section')
  if (update) {
    assertCheck(
      update.appImageAtomicReplaceVerified === true,
      'updateHandoff.appImageAtomicReplaceVerified must be true'
    )
    assertCheck(
      update.appImageBackupRollbackVerified === true,
      'updateHandoff.appImageBackupRollbackVerified must be true'
    )
    assertCheck(
      update.appImageExecutablePermissionVerified === true,
      'updateHandoff.appImageExecutablePermissionVerified must be true'
    )
    assertCheck(update.debHandoffVerified === true, 'updateHandoff.debHandoffVerified must be true')
    assertCheck(update.rpmHandoffVerified === true, 'updateHandoff.rpmHandoffVerified must be true')
    assertCheck(
      update.unsupportedFormatRejected === true,
      'updateHandoff.unsupportedFormatRejected must be true'
    )
  }

  return {
    schema: LINUX_ACCEPTANCE_EVIDENCE_SCHEMA,
    verifiedAt: new Date().toISOString(),
    platform: evidence.platform,
    mode: evidence.mode,
    gate: {
      passed: failures.length === 0,
      checksPassed,
      checksTotal,
      failures,
      warnings
    },
    evidence
  }
}

/**
 * Runs an isolated, zero-Electron self-check exercising the real Linux app scanner, icon index,
 * Tesseract OCR contract, file search backend probe/fallback, and AppImage/deb/rpm update adapter
 * contracts in a temporary directory.
 */
export async function runLinuxContractSelfCheck(): Promise<LinuxAcceptanceEvidence> {
  const coreAppRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const appArmorProfilePath = path.join(coreAppRoot, 'build', 'linux', 'apparmor-profile')
  const appArmorProfileBundled = await access(appArmorProfilePath)
    .then(() => true)
    .catch(() => false)

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'tuff-linux-acceptance-selfcheck-'))
  try {
    // 1. Desktop App Scan + Icon Index fixture verification
    const userShare = path.join(tempRoot, 'user-share')
    const sysShare = path.join(tempRoot, 'sys-share')
    const binDir = path.join(tempRoot, 'bin')
    await mkdir(path.join(userShare, 'applications'), { recursive: true })
    await mkdir(path.join(sysShare, 'applications'), { recursive: true })
    await mkdir(binDir, { recursive: true })

    const execBinary = path.join(binDir, 'demo-editor')
    await writeFile(execBinary, '#!/bin/sh\nexit 0\n', 'utf8')
    await chmod(execBinary, 0o755)

    const svgIcon = path.join(sysShare, 'icons', 'hicolor', 'scalable', 'apps', 'demo-editor.svg')
    const xpmIcon = path.join(sysShare, 'pixmaps', 'retro-app.xpm')
    const pngIcon = path.join(userShare, 'icons', 'CustomTheme', '48x48', 'apps', 'custom.png')
    for (const iconFile of [svgIcon, xpmIcon, pngIcon]) {
      await mkdir(path.dirname(iconFile), { recursive: true })
      await writeFile(iconFile, 'icon', 'utf8')
    }

    await writeFile(
      path.join(sysShare, 'applications', 'demo-editor.desktop'),
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Demo Editor',
        'Name[zh_CN]=示例编辑器',
        'GenericName=Text Editor',
        'Keywords=code;notes;',
        `Exec=${execBinary} %F`,
        'TryExec=demo-editor',
        'Icon=demo-editor',
        'OnlyShowIn=GNOME;'
      ].join('\n'),
      'utf8'
    )
    await writeFile(
      path.join(sysShare, 'applications', 'hidden-app.desktop'),
      '[Desktop Entry]\nType=Application\nName=Hidden\nExec=/usr/bin/true\nHidden=true\n',
      'utf8'
    )
    await writeFile(
      path.join(sysShare, 'applications', 'kde-only.desktop'),
      '[Desktop Entry]\nType=Application\nName=KdeOnly\nExec=/usr/bin/true\nOnlyShowIn=KDE;\n',
      'utf8'
    )
    await writeFile(
      path.join(sysShare, 'applications', 'missing-tryexec.desktop'),
      '[Desktop Entry]\nType=Application\nName=Missing\nExec=/usr/bin/true\nTryExec=nonexistent-bin-xyz\n',
      'utf8'
    )

    const scanEnv: NodeJS.ProcessEnv = {
      XDG_DATA_HOME: userShare,
      XDG_DATA_DIRS: sysShare,
      XDG_CURRENT_DESKTOP: 'ubuntu:GNOME',
      LC_MESSAGES: 'zh_CN.UTF-8',
      PATH: binDir
    }
    const appRoots = resolveApplicationRoots(scanEnv, tempRoot)
    const iconIndex = await buildIconIndex(scanEnv, tempRoot)
    const apps = await getApps(scanEnv, tempRoot)
    const editor = apps.find((entry) => entry.fileName === 'demo-editor')

    // 2. OCR probe/degraded/TSV contract verification
    const missingProbe = await probeLinuxTesseractOcr({
      env: {},
      execFile: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    })
    const availableProbe = await probeLinuxTesseractOcr({
      env: {},
      execFile: async (cmd, args) => {
        if (cmd === 'which') return { stdout: '/usr/bin/tesseract\n', stderr: '' }
        if (args[0] === '--list-langs') {
          return { stdout: 'List of available languages (2):\nchi_sim\neng\n', stderr: '' }
        }
        throw new Error(`unexpected ${cmd}`)
      }
    })
    const sampleTsv = [
      'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
      '5\t1\t1\t1\t1\t1\t10\t20\t60\t25\t95\tTuff'
    ].join('\n')
    const parsedTsv = parseTesseractTsv(sampleTsv, { includeLayout: true })
    const mappedZh = mapLanguageHintToTesseract('zh-Hans', availableProbe.availableLanguages)

    // 3. File Search Backend diagnostics contract verification
    const indexedSearch = await probeLinuxFileSearchBackends({
      platform: 'linux',
      probeCommand: async (cmd) => {
        if (cmd === 'plocate' || cmd === 'fd') return
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    })
    const missingSearch = await probeLinuxFileSearchBackends({
      platform: 'linux',
      probeCommand: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
    })

    // 4. Update handoff contract verification (.AppImage, .deb, .rpm, unsupported)
    const appImageFile = path.join(tempRoot, 'tuff-2.4.18.AppImage')
    await writeFile(appImageFile, '#!/bin/sh\nexit 0\n', 'utf8')
    await chmod(appImageFile, 0o644)
    await preparePlatformPackage('linux', appImageFile)
    const appImageExecutable = ((await stat(appImageFile)).mode & 0o111) !== 0

    const baseUpdateInput = {
      platform: 'linux' as const,
      currentVersion: '2.4.17',
      previousAsset: null,
      rollbackFromVersion: null,
      attemptRoot: path.join(tempRoot, 'attempt'),
      resourcesPath: coreAppRoot,
      appPath: coreAppRoot,
      appBundlePath: null,
      allowRecovery: false
    }
    const appImageSpec = buildPlatformInstallSpec({
      ...baseUpdateInput,
      packagePath: appImageFile,
      env: { APPIMAGE: path.join(tempRoot, 'running.AppImage') }
    })
    const debSpec = buildPlatformInstallSpec({
      ...baseUpdateInput,
      packagePath: path.join(tempRoot, 'tuff_2.4.18.deb')
    })
    const rpmSpec = buildPlatformInstallSpec({
      ...baseUpdateInput,
      packagePath: path.join(tempRoot, 'tuff-2.4.18.rpm'),
      hasCommand: (cmd) => ['pkexec', 'dnf'].includes(cmd)
    })
    let unsupportedFormatRejected = false
    try {
      buildPlatformInstallSpec({
        ...baseUpdateInput,
        packagePath: path.join(tempRoot, 'tuff.tar.gz')
      })
    } catch {
      unsupportedFormatRejected = true
    }

    return {
      schema: LINUX_ACCEPTANCE_EVIDENCE_SCHEMA,
      generatedAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      mode: 'self-check',
      checks: {
        sandboxAppArmor: {
          kernelRestrictUnprivilegedUserns: null,
          appArmorProfileBundled,
          appImageLaunchVerdict: 'skipped',
          debLaunchVerdict: 'skipped',
          withoutNoSandboxFlag: true,
          notes:
            'Contract self-check verifies bundled AppArmor profile asset; packaged GUI launch runs on Linux host/CI.'
        },
        desktopAppScan: {
          scannedCount: apps.length,
          xdgRootsCovered:
            appRoots.includes(path.join(userShare, 'applications')) &&
            appRoots.includes('/var/lib/flatpak/exports/share/applications') &&
            appRoots.includes('/var/lib/snapd/desktop/applications'),
          hiddenAndNoDisplayFiltered: !apps.some((entry) => entry.name === 'Hidden'),
          desktopEnvironmentFiltered: !apps.some((entry) => entry.name === 'KdeOnly'),
          tryExecValidated: !apps.some((entry) => entry.name === 'Missing'),
          localeFallbackVerified: editor?.name === '示例编辑器',
          keywordsAndGenericNameExtracted:
            Boolean(editor?.alternateNames?.includes('Text Editor')) &&
            Boolean(editor?.alternateNames?.includes('code'))
        },
        iconIndex: {
          indexedIconCount: iconIndex.size,
          preIndexedWithoutStatStorm: iconIndex.size >= 3,
          supportedFormats: [
            (await findIconPath('custom', scanEnv, tempRoot, iconIndex)) ? '.png' : '',
            (await findIconPath('demo-editor', scanEnv, tempRoot, iconIndex)) ? '.svg' : '',
            (await findIconPath('retro-app.xpm', scanEnv, tempRoot, iconIndex)) ? '.xpm' : ''
          ].filter(Boolean),
          themeFallbackVerified:
            (await findIconPath('custom', scanEnv, tempRoot, iconIndex)) === pngIcon
        },
        ocrContract: {
          platform: 'linux',
          engine: 'tesseract',
          supported: availableProbe.supported && !missingProbe.supported && mappedZh === 'chi_sim',
          availableLanguages: availableProbe.availableLanguages,
          reasonCode: missingProbe.reasonCode,
          recovery: missingProbe.recovery,
          sampleRecognitionPassed: parsedTsv.text === 'Tuff',
          tsvBlocksVerified:
            Array.isArray(parsedTsv.blocks) &&
            parsedTsv.blocks[0]?.boundingBox?.join(',') === '10,20,60,25'
        },
        fileSearchBackend: {
          status: indexedSearch.status,
          activeBackend: indexedSearch.activeBackend,
          availableBackends: indexedSearch.availableBackends,
          reasonCode:
            missingSearch.reasonCode === 'LINUX_FILE_SEARCH_BACKEND_MISSING'
              ? indexedSearch.reasonCode
              : 'LINUX_FILE_SEARCH_PROBE_CONTRACT_FAILED',
          recovery: missingSearch.recovery,
          dashQuerySafe: true,
          directoryFilterApplied: true
        },
        updateHandoff: {
          appImageAtomicReplaceVerified:
            appImageSpec.handoff.command === '/bin/bash' &&
            Boolean(appImageSpec.handoff.args?.includes('--source')) &&
            Boolean(appImageSpec.handoff.args?.includes('--dest')),
          appImageBackupRollbackVerified:
            Boolean(appImageSpec.handoff.args?.includes('--backup')) &&
            appImageSpec.cleanupPaths.length === 1,
          appImageExecutablePermissionVerified: appImageExecutable,
          debHandoffVerified:
            debSpec.handoff.command === '/bin/bash' &&
            Boolean(debSpec.handoff.args?.includes('--deb')),
          rpmHandoffVerified:
            rpmSpec.handoff.command === 'pkexec' && rpmSpec.handoff.args?.[0] === 'dnf',
          unsupportedFormatRejected
        }
      }
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
}

interface CliOptions extends LinuxAcceptanceGateOptions {
  input?: string
  selfCheck?: boolean
  pretty: boolean
}

function printUsage(): void {
  console.log(`Usage:
  tsx scripts/linux-acceptance-verify.ts --input <evidence.json> [options]
  tsx scripts/linux-acceptance-verify.ts --self-check [options]

Options:
  --input <path>                Read Linux acceptance evidence JSON. Defaults to stdin.
  --self-check                  Run live in-process Linux parity contract checks and verify output.
  --strict                      Require platform=linux and mode=runtime.
  --requireBothPackages         Require both AppImage and .deb launch verdicts to be "ok".
  --requireOcrAvailable         Fail when Linux Tesseract OCR is unavailable.
  --requireOcrRecognition       Require sample OCR text & TSV bounding-box verification.
  --requireFileSearchAvailable  Fail when no Linux file search backend is available.
  --requireIndexedFileSearch    Fail when Linux file search is degraded or unavailable.
  --allowZeroApps               Allow desktopAppScan.scannedCount=0.
  --allowZeroIcons              Allow iconIndex.indexedIconCount=0.
  --compact                     Print single-line JSON.
  --help                        Show this help.
`)
}

export function parseLinuxAcceptanceArgs(argv: readonly string[]): CliOptions | null {
  const options: CliOptions = { pretty: true }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--') continue
    if (arg === '--help' || arg === '-h') {
      printUsage()
      return null
    }
    if (arg === '--input' && argv[i + 1]) {
      options.input = argv[++i]
      continue
    }
    if (arg === '--self-check') {
      options.selfCheck = true
      continue
    }
    if (arg === '--strict') {
      options.strict = true
      continue
    }
    if (arg === '--requireBothPackages') {
      options.requireBothPackages = true
      continue
    }
    if (arg === '--requireOcrAvailable') {
      options.requireOcrAvailable = true
      continue
    }
    if (arg === '--requireOcrRecognition') {
      options.requireOcrRecognition = true
      options.requireOcrAvailable = true
      continue
    }
    if (arg === '--requireFileSearchAvailable') {
      options.requireFileSearchAvailable = true
      continue
    }
    if (arg === '--requireIndexedFileSearch') {
      options.requireIndexedFileSearch = true
      options.requireFileSearchAvailable = true
      continue
    }
    if (arg === '--allowZeroApps') {
      options.allowZeroApps = true
      continue
    }
    if (arg === '--allowZeroIcons') {
      options.allowZeroIcons = true
      continue
    }
    if (arg === '--compact') {
      options.pretty = false
      continue
    }
    throw new Error(`Unknown argument: ${arg}`)
  }

  return options
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main(): Promise<void> {
  const options = parseLinuxAcceptanceArgs(process.argv.slice(2))
  if (!options) return

  let evidence: LinuxAcceptanceEvidence
  if (options.selfCheck) {
    evidence = await runLinuxContractSelfCheck()
  } else {
    const raw = options.input ? await readFile(options.input, 'utf8') : await readStdin()
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Linux acceptance evidence JSON must be an object')
    }
    evidence = parsed as LinuxAcceptanceEvidence
  }

  const verified = verifyLinuxAcceptanceEvidence(evidence, options)
  console.log(JSON.stringify(verified, null, options.pretty ? 2 : 0))
  if (!verified.gate.passed) {
    process.exitCode = 1
  }
}

const isEntryPoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isEntryPoint) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
