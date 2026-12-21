import { generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  canonicalizeManifestForSigning,
  evaluateB1SemanticRecallEvidence,
  evaluateLinuxDesktopRuntimeGate,
  evaluatePackagedNativeRuntimeGate,
  sha256File,
  verifyLocalEmbeddingManifest
} from './packaged-native-runtime-gate.mjs'

describe('packaged native runtime gate (B1 / R1 / R8 - L116)', () => {
  it('verifies B1 signed EmbeddingGemma 2 helper manifest & SHA-256 checksums on disk and catches tampering', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-b1-manifest-'))
    try {
      const helperPath = path.join(tmpDir, 'tuff-local-embedding')
      const modelDir = path.join(tmpDir, 'models')
      fs.mkdirSync(modelDir, { recursive: true })
      const modelWeightsPath = path.join(modelDir, 'embeddinggemma-2.gguf')
      fs.writeFileSync(helperPath, 'binary-embedding-helper-v1')
      fs.writeFileSync(modelWeightsPath, 'embeddinggemma-weights-v1')

      const { privateKey, publicKey } = generateKeyPairSync('ed25519')
      const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()

      const manifest = {
        version: 1,
        helperVersion: '1.2.0',
        platform: 'darwin',
        arch: 'arm64',
        helper: helperPath,
        helperSha256: sha256File(helperPath),
        modelDirectory: modelDir,
        modelFiles: {
          'embeddinggemma-2.gguf': sha256File(modelWeightsPath)
        }
      }
      const signatureBase64 = sign(
        null,
        Buffer.from(canonicalizeManifestForSigning(manifest), 'utf8'),
        privateKey
      ).toString('base64')

      const valid = verifyLocalEmbeddingManifest({ manifest, publicKeyPem, signatureBase64 })
      expect(valid.passed).toBe(true)
      expect(valid.signatureVerified).toBe(true)

      // Tamper with helper binary -> SHA-256 mismatch
      fs.writeFileSync(helperPath, 'tampered-binary')
      const tampered = verifyLocalEmbeddingManifest({ manifest, publicKeyPem, signatureBase64 })
      expect(tampered.passed).toBe(false)
      expect(
        tampered.failures.some((f: string) => f.startsWith('EMBEDDING_HELPER_SHA256_MISMATCH'))
      ).toBe(true)

      // Wrong signature -> signature verification fails
      fs.writeFileSync(helperPath, 'binary-embedding-helper-v1')
      const badSig = verifyLocalEmbeddingManifest({
        manifest,
        publicKeyPem,
        signatureBase64: Buffer.from('bad-sig').toString('base64')
      })
      expect(badSig.passed).toBe(false)
      expect(badSig.failures).toContain('EMBEDDING_MANIFEST_SIGNATURE_INVALID')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('evaluates B1 PDF/image semantic recall and R1/R8 Linux desktop session + search backend degradation diagnostics', () => {
    const b1Recall = evaluateB1SemanticRecallEvidence({
      pdfWritePassed: true,
      imageWritePassed: true,
      reopenPersistenceVerified: true,
      pdfRecallTopRank: 1,
      imageRecallTopRank: 1,
      cloudFallbackCount: 0
    })
    expect(b1Recall.passed).toBe(true)

    const linuxPass = evaluateLinuxDesktopRuntimeGate({
      sessionType: 'wayland',
      screenshot: { captured: true, width: 1920, height: 1080, pngMagicValid: true },
      ocr: { executed: true, textRecall: 0.96 },
      updateRollback: { appImageReplaced: true, rollbackVerified: true },
      searchBackends: {
        plocate: {
          state: 'degraded',
          diagnosticCode: 'PLOCATE_DB_UNREADABLE',
          recoveryHint: 'Run updatedb or install fd'
        },
        fd: { state: 'available' },
        tracker: {
          state: 'unavailable',
          diagnosticCode: 'TRACKER_DAEMON_ABSENT',
          recoveryHint: 'Using bundled fd backend'
        },
        baloo: {
          state: 'unavailable',
          diagnosticCode: 'BALOO_NOT_INSTALLED',
          recoveryHint: 'KDE Baloo optional outside Plasma'
        }
      }
    })
    expect(linuxPass.passed).toBe(true)
    expect(linuxPass.availableBackends).toEqual(['fd'])
    expect(linuxPass.degradedBackends).toEqual(['plocate', 'tracker', 'baloo'])

    const combined = evaluatePackagedNativeRuntimeGate({
      b1Recall: {
        pdfWritePassed: true,
        imageWritePassed: true,
        reopenPersistenceVerified: true,
        pdfRecallTopRank: 1,
        imageRecallTopRank: 1,
        cloudFallbackCount: 0
      },
      linuxDesktop: {
        sessionType: 'x11',
        screenshot: { captured: true, width: 1280, height: 720, pngMagicValid: true },
        ocr: { executed: true, textRecall: 0.94 },
        updateRollback: { appImageReplaced: true, rollbackVerified: true },
        searchBackends: {
          plocate: { state: 'available' },
          fd: { state: 'available' },
          tracker: {
            state: 'degraded',
            diagnosticCode: 'TRACKER_OFF',
            recoveryHint: 'Fallback active'
          },
          baloo: {
            state: 'unavailable',
            diagnosticCode: 'BALOO_OFF',
            recoveryHint: 'Fallback active'
          }
        }
      }
    })
    expect(combined.passed).toBe(true)

    // Degraded backend without diagnosticCode or recoveryHint fails closed
    const silentDegradation = evaluateLinuxDesktopRuntimeGate({
      sessionType: 'x11',
      screenshot: { captured: true, width: 1280, height: 720, pngMagicValid: true },
      ocr: { executed: true, textRecall: 0.95 },
      updateRollback: { appImageReplaced: true, rollbackVerified: true },
      searchBackends: {
        plocate: { state: 'degraded' },
        fd: { state: 'available' },
        tracker: { state: 'available' },
        baloo: { state: 'available' }
      }
    })
    expect(silentDegradation.passed).toBe(false)
    expect(silentDegradation.failures).toContain('LINUX_BACKEND_MISSING_DIAGNOSTIC_CODE:plocate')
    expect(silentDegradation.failures).toContain('LINUX_BACKEND_MISSING_RECOVERY_HINT:plocate')
  })
})
