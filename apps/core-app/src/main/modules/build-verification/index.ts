import type { MaybePromise, ModuleInitContext } from '@talex-touch/utils'
import type { BuildVerificationStatus } from '@talex-touch/utils/transport/events/types'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import type { BuildAttestationPlatform, BuildAttestationRuntimeArch } from './attestation'
import fs from 'node:fs/promises'
import path from 'node:path'
import { AppEvents } from '@talex-touch/utils/transport/events'
import { app, BrowserWindow } from 'electron'
import officialReleaseSigningPublicKey from '../../../../resources/keys/release-signing-public.pem?raw'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { createLogger } from '../../utils/logger'
import { BaseModule } from '../abstract-base-module'
import { verifyBuildAttestation } from './attestation'

const buildVerificationStatusEvent = AppEvents.build.statusUpdated
const buildVerificationLog = createLogger('BuildVerificationModule')
const BUILD_ATTESTATION_FILE = 'build-attestation.json'
const BUILD_ATTESTATION_SIGNATURE_FILE = `${BUILD_ATTESTATION_FILE}.sig`
const OFFICIAL_APP_ID = 'com.tagzxia.app.tuff'
const BUILD_VERIFICATION_DEFER_MS = 15_000
const RECEIPT_FILE_NAME = 'verification-receipt.json'

interface BuildVerificationReceipt {
  version: string
  platform: BuildAttestationPlatform
  arch: BuildAttestationRuntimeArch
  asarMtimeMs: number
  asarSize: number
  attestationMtimeMs: number | null
  attestationSize: number | null
  signatureMtimeMs: number | null
  signatureSize: number | null
  status: BuildVerificationModuleStatus
  verifiedAt: number
}

export interface BuildVerificationModuleStatus {
  isVerified: boolean
  isOfficialBuild: boolean
  verificationFailed: boolean
  hasOfficialKey: boolean
  reason?: string
}

async function safeStatMeta(filePath: string): Promise<{ mtimeMs: number; size: number } | null> {
  try {
    const stat = await fs.stat(filePath)
    return {
      mtimeMs: Math.trunc(stat.mtimeMs),
      size: stat.size
    }
  } catch {
    return null
  }
}

export class BuildVerificationModule extends BaseModule {
  static key = Symbol.for('BuildVerificationModule')

  name = BuildVerificationModule.key
  filePath = import.meta.url
  constructorKey = BuildVerificationModule.key
  order = 0

  private status: BuildVerificationModuleStatus = {
    isVerified: false,
    isOfficialBuild: false,
    verificationFailed: false,
    hasOfficialKey: false
  }

  private transport: ITuffTransportMain | null = null
  private verificationPromise: Promise<void> | null = null
  private deferredVerificationTimer: NodeJS.Timeout | null = null
  private receiptDirPath: string | null = null

  constructor() {
    super(BuildVerificationModule.key, {
      create: true,
      dirName: 'build-verification'
    })
  }

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    const runtime = resolveMainRuntime(ctx, 'build-verification')
    this.transport = runtime.transport
    this.receiptDirPath =
      ctx.file?.dirPath ?? path.join(app.getPath('userData'), 'modules', 'build-verification')

    this.transport.on(AppEvents.build.getVerificationStatus, () => this.toTransportStatus())
    this.transport.on(AppEvents.build.getVerificationStatusLegacy, () => this.toTransportStatus())

    if (!app.isPackaged) {
      this.setVerificationStatus({
        isVerified: true,
        isOfficialBuild: false,
        verificationFailed: false,
        hasOfficialKey: false,
        reason: 'development-build'
      })
      return
    }

    // Fast-path: check cached receipt metadata (<1ms stat) before deferring full 338MB asar hash.
    const cached = await this.tryLoadCachedReceipt()
    if (cached) {
      this.setVerificationStatus(cached)
      buildVerificationLog.info('Build verification restored from cached receipt', {
        meta: {
          version: app.getVersion(),
          isOfficialBuild: cached.isOfficialBuild,
          reason: cached.reason || 'cached'
        }
      })
      return
    }

    // Defer expensive SHA-256 hashing of packaged app.asar 15s into idle so cold startup I/O stays clean.
    this.deferredVerificationTimer = setTimeout(() => {
      this.deferredVerificationTimer = null
      this.startPackagedVerification()
    }, BUILD_VERIFICATION_DEFER_MS)
    this.deferredVerificationTimer.unref?.()
  }

  onDestroy(): MaybePromise<void> {
    if (this.deferredVerificationTimer) {
      clearTimeout(this.deferredVerificationTimer)
      this.deferredVerificationTimer = null
    }
    this.transport = null
    this.verificationPromise = null
  }

  private resolveReceiptPath(): string | null {
    if (!this.receiptDirPath) return null
    return path.join(this.receiptDirPath, RECEIPT_FILE_NAME)
  }

  private async collectArtifactStats(): Promise<{
    version: string
    platform: BuildAttestationPlatform
    arch: BuildAttestationRuntimeArch
    asarMtimeMs: number
    asarSize: number
    attestationMtimeMs: number | null
    attestationSize: number | null
    signatureMtimeMs: number | null
    signatureSize: number | null
  } | null> {
    const platform = this.resolvePlatform()
    const arch = this.resolveArch()
    if (!platform || !arch || !process.resourcesPath) return null

    const resourcesPath = process.resourcesPath
    const [asarStat, attestationStat, signatureStat] = await Promise.all([
      safeStatMeta(path.join(resourcesPath, 'app.asar')),
      safeStatMeta(path.join(resourcesPath, BUILD_ATTESTATION_FILE)),
      safeStatMeta(path.join(resourcesPath, BUILD_ATTESTATION_SIGNATURE_FILE))
    ])
    if (!asarStat) return null

    return {
      version: app.getVersion(),
      platform,
      arch,
      asarMtimeMs: asarStat.mtimeMs,
      asarSize: asarStat.size,
      attestationMtimeMs: attestationStat?.mtimeMs ?? null,
      attestationSize: attestationStat?.size ?? null,
      signatureMtimeMs: signatureStat?.mtimeMs ?? null,
      signatureSize: signatureStat?.size ?? null
    }
  }

  private async tryLoadCachedReceipt(): Promise<BuildVerificationModuleStatus | null> {
    const receiptPath = this.resolveReceiptPath()
    if (!receiptPath) return null

    try {
      const [raw, current] = await Promise.all([
        fs.readFile(receiptPath, 'utf-8'),
        this.collectArtifactStats()
      ])
      if (!current) return null
      const receipt = JSON.parse(raw) as Partial<BuildVerificationReceipt>
      const matches =
        receipt.version === current.version &&
        receipt.platform === current.platform &&
        receipt.arch === current.arch &&
        receipt.asarMtimeMs === current.asarMtimeMs &&
        receipt.asarSize === current.asarSize &&
        receipt.attestationMtimeMs === current.attestationMtimeMs &&
        receipt.attestationSize === current.attestationSize &&
        receipt.signatureMtimeMs === current.signatureMtimeMs &&
        receipt.signatureSize === current.signatureSize &&
        receipt.status &&
        typeof receipt.status.isVerified === 'boolean' &&
        receipt.status.isVerified === true

      return matches ? (receipt.status as BuildVerificationModuleStatus) : null
    } catch {
      return null
    }
  }

  private async saveCachedReceipt(status: BuildVerificationModuleStatus): Promise<void> {
    const receiptPath = this.resolveReceiptPath()
    if (!receiptPath || !status.isVerified) return
    try {
      const stats = await this.collectArtifactStats()
      if (!stats) return
      const receipt: BuildVerificationReceipt = {
        ...stats,
        status,
        verifiedAt: Date.now()
      }
      await fs.mkdir(path.dirname(receiptPath), { recursive: true })
      const tmpPath = `${receiptPath}.tmp`
      await fs.writeFile(tmpPath, JSON.stringify(receipt), 'utf-8')
      await fs.rename(tmpPath, receiptPath)
    } catch (error) {
      buildVerificationLog.debug('Failed to write build verification receipt cache', { error })
    }
  }

  private startPackagedVerification(): Promise<void> {
    if (this.verificationPromise) {
      return this.verificationPromise
    }

    this.verificationPromise = this.verifyPackagedBuild().catch((error) => {
      buildVerificationLog.error('Unexpected build attestation verification error', {
        error: error instanceof Error ? error.message : String(error)
      })
      this.setVerificationStatus({
        isVerified: true,
        isOfficialBuild: false,
        verificationFailed: true,
        hasOfficialKey: false,
        reason: 'verification-runtime-error'
      })
    })
    return this.verificationPromise
  }

  private async verifyPackagedBuild(): Promise<void> {
    const platform = this.resolvePlatform()
    const arch = this.resolveArch()
    if (!platform || !arch) {
      this.setVerificationStatus({
        isVerified: true,
        isOfficialBuild: false,
        verificationFailed: true,
        hasOfficialKey: false,
        reason: 'unsupported-runtime-target'
      })
      return
    }

    const resourcesPath = process.resourcesPath
    const result = await verifyBuildAttestation({
      appAsarPath: path.join(resourcesPath, 'app.asar'),
      attestationPath: path.join(resourcesPath, BUILD_ATTESTATION_FILE),
      signaturePath: path.join(resourcesPath, BUILD_ATTESTATION_SIGNATURE_FILE),
      publicKey: officialReleaseSigningPublicKey,
      expected: {
        appId: OFFICIAL_APP_ID,
        version: app.getVersion(),
        platform,
        arch
      }
    })

    const verificationFailed = result.reason !== 'attestation-not-available' && !result.valid
    const nextStatus: BuildVerificationModuleStatus = {
      isVerified: true,
      isOfficialBuild: result.valid,
      verificationFailed,
      hasOfficialKey: result.hasOfficialKey,
      reason: result.reason
    }
    this.setVerificationStatus(nextStatus)
    await this.saveCachedReceipt(nextStatus)

    if (result.valid) {
      buildVerificationLog.info('Official build attestation verified', {
        meta: {
          version: result.attestation?.version || app.getVersion(),
          platform: result.attestation?.platform || process.platform,
          arch: result.attestation?.arch || process.arch,
          commit: result.attestation?.commit || 'unknown',
          keyFingerprint: result.attestation?.keyFingerprint || 'unknown'
        }
      })
    } else if (verificationFailed) {
      buildVerificationLog.error('Build attestation verification failed', {
        meta: {
          reason: result.reason || 'unknown',
          detail: result.detail || 'none'
        }
      })
    } else {
      buildVerificationLog.info('Unsigned packaged build detected')
    }
  }

  private resolvePlatform(): BuildAttestationPlatform | null {
    if (
      process.platform === 'darwin' ||
      process.platform === 'win32' ||
      process.platform === 'linux'
    ) {
      return process.platform
    }
    return null
  }

  private resolveArch(): BuildAttestationRuntimeArch | null {
    if (process.arch === 'x64' || process.arch === 'arm64') {
      return process.arch
    }
    return null
  }

  private toTransportStatus(): BuildVerificationStatus {
    return {
      isOfficialBuild: this.status.isOfficialBuild,
      verificationFailed: this.status.verificationFailed,
      hasOfficialKey: this.status.hasOfficialKey
    }
  }

  private pushVerificationStatus(win: BrowserWindow): void {
    if (!this.transport || win.isDestroyed()) return
    this.transport.broadcastToWindow(win.id, buildVerificationStatusEvent, this.toTransportStatus())
  }

  private setVerificationStatus(status: BuildVerificationModuleStatus): void {
    this.status = status
    for (const win of BrowserWindow.getAllWindows()) {
      this.pushVerificationStatus(win)
    }
  }

  public getVerificationStatus(): BuildVerificationModuleStatus {
    return { ...this.status }
  }

  public async waitForVerification(timeoutMs = 5000): Promise<BuildVerificationModuleStatus> {
    if (this.status.isVerified) return this.getVerificationStatus()
    if (this.deferredVerificationTimer) {
      clearTimeout(this.deferredVerificationTimer)
      this.deferredVerificationTimer = null
      this.startPackagedVerification()
    }
    if (this.verificationPromise) {
      const { promise: timeoutPromise, resolve: resolveTimeout } = Promise.withResolvers<void>()
      const timer = setTimeout(resolveTimeout, timeoutMs)
      try {
        await Promise.race([this.verificationPromise, timeoutPromise])
      } finally {
        clearTimeout(timer)
      }
    }
    return this.getVerificationStatus()
  }
}

export const buildVerificationModule = new BuildVerificationModule()
