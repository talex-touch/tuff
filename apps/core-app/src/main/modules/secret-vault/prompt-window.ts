import { randomBytes, randomUUID } from 'node:crypto'
import process from 'node:process'
import { BrowserWindow, session, systemPreferences } from 'electron'
import { buildWindowWebPreferences } from '../../core/window-security-profile'
import { constantTimeEquals } from '../tool-gateway/gateway-server'
import {
  SecretVaultError,
  SecretVaultErrorCode,
  VAULT_PROMPT_QUEUE_MAX,
  VAULT_PROMPT_TIMEOUT_MS,
  type SecretVaultAuditAction,
  type SecretVaultCaller,
  type SecretVaultSensitivity
} from './types'

export type VaultPromptMode = 'collect' | 'approve'

export interface VaultPromptHostFacts {
  caller: SecretVaultCaller
  action: SecretVaultAuditAction
  keyNames: string[]
  argv?: string[]
  cwd?: string
  targetEnvPath?: string
  hint?: string
}

export interface VaultPromptRequest {
  mode: VaultPromptMode
  /** Host-verified immutable facts rendered in a physically distinct verified zone. */
  hostFacts: VaultPromptHostFacts
  /** Untrusted caller-supplied explanation, clearly marked as unverified. */
  callerDeclaredReason: string
  /** Optional policy note (e.g., fallback from unsupported biometrics). */
  biometricFallbackReason?: string
}

export interface VaultPromptResponse {
  approved: boolean
  /** Present only when `mode === 'collect'` and `approved === true`. */
  secretValue?: string
  /** Storage choice when `mode === 'collect'`: ephemeral memory-only or encrypted persist. */
  storageMode?: 'ephemeral' | 'persist'
  /** Tier chosen when `storageMode === 'persist'`. */
  sensitivity?: SecretVaultSensitivity
  /** Optional human label when persisting a newly collected key. */
  label?: string
}

export interface SecretPromptPort {
  prompt: (request: VaultPromptRequest, signal: AbortSignal) => Promise<VaultPromptResponse>
  isTouchIdAvailable?: () => boolean
  promptTouchId?: (reason: string) => Promise<boolean>
}

export interface PromptTimerApi {
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

const defaultTimerApi: PromptTimerApi = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Renders the self-contained HTML for the dedicated top-level Secret Vault prompt window.
 * Physically separates host-verified facts from the caller-declared (unverified) reason
 * to mitigate prompt-injection social engineering (`secret-vault-contracts.md` §4.2).
 */
export function buildVaultPromptHtml(
  request: VaultPromptRequest,
  nonce: string,
  submitToken: string
): string {
  const { hostFacts } = request
  const isCollect = request.mode === 'collect'
  const title = isCollect
    ? `Secret Required: ${hostFacts.keyNames.join(', ')}`
    : `Authorize Vault Access: ${hostFacts.keyNames.join(', ')}`

  const commandRow = hostFacts.argv?.length
    ? `<div class="fact-row"><span class="fact-label">Command (argv)</span><code class="fact-code">${escapeHtml(hostFacts.argv.join(' '))}</code></div>`
    : ''
  const cwdRow = hostFacts.cwd
    ? `<div class="fact-row"><span class="fact-label">Working Directory</span><code class="fact-code">${escapeHtml(hostFacts.cwd)}</code></div>`
    : ''
  const envPathRow = hostFacts.targetEnvPath
    ? `<div class="fact-row"><span class="fact-label">Target .env Path</span><code class="fact-code">${escapeHtml(hostFacts.targetEnvPath)}</code></div>`
    : ''
  const hintRow = hostFacts.hint
    ? `<div class="hint">Format hint: <code>${escapeHtml(hostFacts.hint)}</code></div>`
    : ''
  const biometricNotice = request.biometricFallbackReason
    ? `<div class="notice">${escapeHtml(request.biometricFallbackReason)}</div>`
    : ''

  const collectControls = isCollect
    ? `
      <div class="input-block">
        <label class="input-label" for="secretInput">Secret Value (masked — never shared with model)</label>
        <input id="secretInput" type="password" autocomplete="off" spellcheck="false" autofocus required />
        ${hintRow}
        <div class="storage-modes" role="radiogroup" aria-label="Storage option">
          <label class="radio-card">
            <input type="radio" name="storageMode" value="ephemeral" checked />
            <span><strong>Use once (memory only)</strong> — zeroed immediately after use</span>
          </label>
          <label class="radio-card">
            <input type="radio" name="storageMode" value="persist" />
            <span><strong>Save encrypted to Vault</strong> — local AES-256-GCM</span>
          </label>
        </div>
      </div>`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeHtml(nonce)}'; connect-src tuff-vault-prompt:;" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      color-scheme: dark;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
      background: #101217;
      color: #f3f5fa;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      min-height: 100vh;
      background: #101217;
    }
    h1 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .zone {
      border-radius: 10px;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .zone-verified {
      background: #181c24;
      box-shadow: inset 0 0 0 1px rgba(96, 165, 250, 0.35);
    }
    .zone-unverified {
      background: #15171d;
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
      color: #a4adbe;
    }
    .zone-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .zone-verified .zone-title { color: #7dd3fc; }
    .zone-unverified .zone-title { color: #94a3b8; }
    .fact-row {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .fact-label {
      font-size: 11px;
      color: #94a3b8;
    }
    .fact-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: #f8fafc;
      word-break: break-all;
      background: rgba(255, 255, 255, 0.04);
      padding: 4px 6px;
      border-radius: 6px;
    }
    .reason-text {
      margin: 0;
      font-size: 12.5px;
      line-height: 1.45;
      word-break: break-word;
    }
    .notice {
      font-size: 12px;
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(245, 158, 11, 0.14);
      color: #fcd34d;
    }
    .input-block {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .input-label {
      font-size: 12px;
      color: #cbd5e1;
    }
    input[type="password"] {
      width: 100%;
      padding: 9px 10px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: #0b0d11;
      color: #f8fafc;
      font-size: 13px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .hint {
      font-size: 11.5px;
      color: #94a3b8;
    }
    .storage-modes {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .radio-card {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: #cbd5e1;
      cursor: pointer;
    }
    .actions {
      margin-top: auto;
      display: flex;
      justify-content: flex-end;
      gap: 10px;
    }
    button {
      height: 34px;
      padding: 0 14px;
      border-radius: 8px;
      border: 0;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .btn-deny {
      background: #232833;
      color: #e2e8f0;
    }
    .btn-approve {
      background: #2563eb;
      color: #ffffff;
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>

  <section class="zone zone-verified" data-zone="host-verified">
    <div class="zone-title">Host-Verified Request Facts</div>
    <div class="fact-row">
      <span class="fact-label">Caller Channel / Action</span>
      <code class="fact-code">${escapeHtml(hostFacts.caller)} · ${escapeHtml(hostFacts.action)}</code>
    </div>
    <div class="fact-row">
      <span class="fact-label">Logical Key(s)</span>
      <code class="fact-code">${escapeHtml(hostFacts.keyNames.join(', '))}</code>
    </div>
    ${commandRow}
    ${cwdRow}
    ${envPathRow}
  </section>

  <section class="zone zone-unverified" data-zone="caller-declared">
    <div class="zone-title">Caller-Declared Reason (Unverified)</div>
    <p class="reason-text">${escapeHtml(request.callerDeclaredReason)}</p>
  </section>

  ${biometricNotice}

  <form id="vaultPromptForm">
    ${collectControls}
    <div class="actions">
      <button type="button" id="denyBtn" class="btn-deny">Deny (Esc)</button>
      <button type="submit" id="approveBtn" class="btn-approve">${isCollect ? 'Submit Secret' : 'Approve'}</button>
    </div>
  </form>

  <script nonce="${escapeHtml(nonce)}">
    const SUBMIT_TOKEN = ${JSON.stringify(submitToken)};
    const IS_COLLECT = ${JSON.stringify(isCollect)};
    let submitted = false;

    async function sendDecision(payload) {
      if (submitted) return;
      submitted = true;
      const input = document.getElementById('secretInput');
      if (input) input.value = '';
      await fetch('tuff-vault-prompt://prompt/submit', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-vault-prompt-token': SUBMIT_TOKEN
        },
        body: JSON.stringify(payload)
      });
    }

    document.getElementById('denyBtn').addEventListener('click', () => {
      void sendDecision({ approved: false });
    });

    document.getElementById('vaultPromptForm').addEventListener('submit', (event) => {
      event.preventDefault();
      if (IS_COLLECT) {
        const input = document.getElementById('secretInput');
        const secretValue = input ? input.value : '';
        if (!secretValue) return;
        const selected = document.querySelector('input[name="storageMode"]:checked');
        const storageMode = selected && selected.value === 'persist' ? 'persist' : 'ephemeral';
        void sendDecision({ approved: true, secretValue, storageMode, sensitivity: 'standard' });
      } else {
        void sendDecision({ approved: true });
      }
    });

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        void sendDecision({ approved: false });
      }
    });
  </script>
</body>
</html>`
}

/**
 * Production Electron prompt port: creates an isolated, on-demand top-level
 * `BrowserWindow` with `setContentProtection(true)`, strict `buildWindowWebPreferences('app')`,
 * ephemeral non-persistent session partition, zero raw `ipcMain`/`ipcRenderer`, and immediate
 * destruction upon settlement.
 */
export function createElectronSecretPromptPort(): SecretPromptPort {
  return {
    isTouchIdAvailable: () => {
      if (process.platform !== 'darwin') return false
      try {
        return typeof systemPreferences.canPromptTouchID === 'function'
          ? systemPreferences.canPromptTouchID()
          : false
      } catch {
        return false
      }
    },

    promptTouchId: async (reason: string): Promise<boolean> => {
      if (process.platform !== 'darwin') {
        throw new SecretVaultError(
          SecretVaultErrorCode.BiometricUnsupported,
          'Touch ID confirmation is only available on macOS'
        )
      }
      if (
        typeof systemPreferences.canPromptTouchID !== 'function' ||
        !systemPreferences.canPromptTouchID()
      ) {
        throw new SecretVaultError(
          SecretVaultErrorCode.BiometricUnsupported,
          'Touch ID is unavailable on this device'
        )
      }
      try {
        // Human confirmation ONLY — never writes key material into macOS Keychain.
        await systemPreferences.promptTouchID(reason)
        return true
      } catch {
        return false
      }
    },

    prompt: async (
      request: VaultPromptRequest,
      signal: AbortSignal
    ): Promise<VaultPromptResponse> => {
      if (signal.aborted) {
        throw new SecretVaultError(
          SecretVaultErrorCode.UserDenied,
          'Secret Vault prompt was cancelled'
        )
      }

      const promptId = randomUUID()
      const partition = `secret-vault-prompt-${promptId}`
      const nonce = randomBytes(16).toString('hex')
      const submitToken = randomBytes(24).toString('hex')
      const promptSession = session.fromPartition(partition, { cache: false })
      const html = buildVaultPromptHtml(request, nonce, submitToken)

      return await new Promise<VaultPromptResponse>((resolve, reject) => {
        let settled = false
        let win: BrowserWindow | null = null

        const cleanup = (): void => {
          signal.removeEventListener('abort', onAbort)
          try {
            promptSession.protocol.unhandle('tuff-vault-prompt')
          } catch {
            // Best-effort protocol teardown.
          }
          if (win && !win.isDestroyed()) {
            win.destroy()
          }
          win = null
        }

        const settleResolve = (value: VaultPromptResponse): void => {
          if (settled) return
          settled = true
          cleanup()
          resolve(value)
        }

        const settleReject = (error: SecretVaultError): void => {
          if (settled) return
          settled = true
          cleanup()
          reject(error)
        }

        const onAbort = (): void => {
          settleReject(
            new SecretVaultError(
              SecretVaultErrorCode.PromptTimeout,
              'Secret Vault prompt was cancelled'
            )
          )
        }

        try {
          promptSession.protocol.handle('tuff-vault-prompt', async (req) => {
            const parsedUrl = new URL(req.url)
            if (req.method === 'GET' && parsedUrl.pathname === '/index.html') {
              return new Response(html, {
                status: 200,
                headers: { 'content-type': 'text/html; charset=utf-8' }
              })
            }
            if (req.method === 'POST' && parsedUrl.pathname === '/submit') {
              const presented = req.headers.get('x-vault-prompt-token') ?? ''
              if (!constantTimeEquals(presented, submitToken)) {
                return new Response('Forbidden', { status: 403 })
              }
              try {
                const payload = (await req.json()) as Partial<VaultPromptResponse>
                settleResolve({
                  approved: payload.approved === true,
                  ...(typeof payload.secretValue === 'string'
                    ? { secretValue: payload.secretValue }
                    : {}),
                  ...(payload.storageMode === 'persist' || payload.storageMode === 'ephemeral'
                    ? { storageMode: payload.storageMode }
                    : {}),
                  ...(payload.sensitivity === 'standard' || payload.sensitivity === 'locked'
                    ? { sensitivity: payload.sensitivity }
                    : {})
                })
                return new Response(JSON.stringify({ ok: true }), {
                  status: 200,
                  headers: { 'content-type': 'application/json' }
                })
              } catch {
                settleResolve({ approved: false })
                return new Response('Bad Request', { status: 400 })
              }
            }
            return new Response('Not Found', { status: 404 })
          })

          win = new BrowserWindow({
            width: 520,
            height: request.mode === 'collect' ? 460 : 370,
            resizable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            alwaysOnTop: true,
            show: true,
            title: 'Tuff Secret Vault',
            webPreferences: buildWindowWebPreferences('app', {
              partition
            })
          })

          win.setContentProtection(true)
          win.setAlwaysOnTop(true, 'modal-panel')
          win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
          win.webContents.on('will-navigate', (event, targetUrl) => {
            if (!targetUrl.startsWith('tuff-vault-prompt://prompt/')) {
              event.preventDefault()
            }
          })

          win.once('closed', () => {
            if (!settled) {
              settleResolve({ approved: false })
            }
          })

          win.webContents.once('render-process-gone', () => {
            settleReject(
              new SecretVaultError(
                SecretVaultErrorCode.PromptUnavailable,
                'Secret Vault prompt window crashed'
              )
            )
          })

          signal.addEventListener('abort', onAbort, { once: true })
          void win.loadURL('tuff-vault-prompt://prompt/index.html').catch(() => {
            settleReject(
              new SecretVaultError(
                SecretVaultErrorCode.PromptUnavailable,
                'Failed to load Secret Vault prompt window'
              )
            )
          })
          win.focus()
        } catch {
          settleReject(
            new SecretVaultError(
              SecretVaultErrorCode.PromptUnavailable,
              'Secret Vault prompt window is unavailable'
            )
          )
        }
      })
    }
  }
}

interface QueuedPromptTask {
  request: VaultPromptRequest
  externalSignal?: AbortSignal
  controller: AbortController
  resolve: (value: VaultPromptResponse) => void
  reject: (error: SecretVaultError) => void
  cancelReason?: SecretVaultErrorCodeValue
  onExternalAbort?: () => void
}

type SecretVaultErrorCodeValue = (typeof SecretVaultErrorCode)[keyof typeof SecretVaultErrorCode]

export interface SecretPromptCoordinatorOptions {
  port: SecretPromptPort
  maxQueueSize?: number
  timeoutMs?: number
  timers?: PromptTimerApi
}

/**
 * Serializes all Secret Vault prompts through a strict FIFO queue:
 * - At most 1 prompt active on screen at a time.
 * - Up to `VAULT_PROMPT_QUEUE_MAX` (8) total active+queued prompts; overflow fails closed with `VAULT_QUEUE_FULL`.
 * - Bounded 120s timeout (`VAULT_PROMPT_TIMEOUT`).
 * - Supports caller `AbortSignal` and immediate Kill-Switch cancellation (`cancelAll`).
 */
export class SecretPromptCoordinator {
  private readonly port: SecretPromptPort
  private readonly maxQueueSize: number
  private readonly timeoutMs: number
  private readonly timers: PromptTimerApi
  private active: QueuedPromptTask | null = null
  private readonly queue: QueuedPromptTask[] = []

  constructor(options: SecretPromptCoordinatorOptions) {
    this.port = options.port
    this.maxQueueSize = options.maxQueueSize ?? VAULT_PROMPT_QUEUE_MAX
    this.timeoutMs = options.timeoutMs ?? VAULT_PROMPT_TIMEOUT_MS
    this.timers = options.timers ?? defaultTimerApi
  }

  getPendingCount(): number {
    return (this.active ? 1 : 0) + this.queue.length
  }

  isTouchIdAvailable(): boolean {
    return this.port.isTouchIdAvailable?.() ?? false
  }

  /**
   * Attempts macOS Touch ID human verification.
   * On unsupported platforms/devices, throws `VAULT_BIOMETRIC_UNSUPPORTED` so the
   * caller can explicitly downgrade to manual prompt confirmation (never silent allow).
   */
  async verifyTouchId(reason: string): Promise<boolean> {
    if (!this.port.promptTouchId) {
      throw new SecretVaultError(
        SecretVaultErrorCode.BiometricUnsupported,
        'Biometric verification is unsupported on this platform'
      )
    }
    return await this.port.promptTouchId(reason)
  }

  request(
    request: VaultPromptRequest,
    externalSignal?: AbortSignal
  ): Promise<VaultPromptResponse> {
    if (externalSignal?.aborted) {
      return Promise.reject(
        new SecretVaultError(
          SecretVaultErrorCode.UserDenied,
          'Caller aborted before prompt could open'
        )
      )
    }

    if (this.getPendingCount() >= this.maxQueueSize) {
      return Promise.reject(
        new SecretVaultError(
          SecretVaultErrorCode.QueueFull,
          `Secret Vault prompt queue reached maximum capacity (${this.maxQueueSize})`
        )
      )
    }

    return new Promise<VaultPromptResponse>((resolve, reject) => {
      const controller = new AbortController()
      const task: QueuedPromptTask = {
        request,
        externalSignal,
        controller,
        resolve,
        reject
      }

      if (externalSignal) {
        const onExternalAbort = (): void => {
          task.cancelReason = SecretVaultErrorCode.UserDenied
          const queueIdx = this.queue.indexOf(task)
          if (queueIdx >= 0) {
            this.queue.splice(queueIdx, 1)
            externalSignal.removeEventListener('abort', onExternalAbort)
            task.reject(
              new SecretVaultError(
                SecretVaultErrorCode.UserDenied,
                'Caller cancelled Secret Vault prompt'
              )
            )
            return
          }
          controller.abort()
        }
        task.onExternalAbort = onExternalAbort
        externalSignal.addEventListener('abort', onExternalAbort, { once: true })
      }

      this.queue.push(task)
      void this.pump()
    })
  }

  /** Cancels the currently active prompt and all queued prompts immediately (e.g. Kill-Switch). */
  cancelAll(code: SecretVaultErrorCodeValue = SecretVaultErrorCode.KillSwitchActive): void {
    const queued = this.queue.splice(0)
    for (const task of queued) {
      if (task.externalSignal && task.onExternalAbort) {
        task.externalSignal.removeEventListener('abort', task.onExternalAbort)
      }
      task.cancelReason = code
      task.reject(new SecretVaultError(code, `Secret Vault prompt cancelled (${code})`))
    }

    if (this.active) {
      this.active.cancelReason = code
      this.active.controller.abort()
    }
  }

  private async pump(): Promise<void> {
    if (this.active) return
    const next = this.queue.shift()
    if (!next) return

    this.active = next
    let timedOut = false
    const timeoutHandle = this.timers.setTimeout(() => {
      timedOut = true
      next.cancelReason = SecretVaultErrorCode.PromptTimeout
      next.controller.abort()
    }, this.timeoutMs)

    try {
      const response = await this.port.prompt(next.request, next.controller.signal)
      if (timedOut) {
        next.reject(
          new SecretVaultError(
            SecretVaultErrorCode.PromptTimeout,
            'Secret Vault prompt timed out after 120s'
          )
        )
      } else if (next.cancelReason) {
        next.reject(
          new SecretVaultError(
            next.cancelReason,
            `Secret Vault prompt cancelled (${next.cancelReason})`
          )
        )
      } else {
        next.resolve(response)
      }
    } catch (error) {
      if (timedOut) {
        next.reject(
          new SecretVaultError(
            SecretVaultErrorCode.PromptTimeout,
            'Secret Vault prompt timed out after 120s'
          )
        )
      } else if (next.cancelReason) {
        next.reject(
          new SecretVaultError(
            next.cancelReason,
            `Secret Vault prompt cancelled (${next.cancelReason})`
          )
        )
      } else if (error instanceof SecretVaultError) {
        next.reject(error)
      } else {
        next.reject(
          new SecretVaultError(
            SecretVaultErrorCode.PromptUnavailable,
            'Secret Vault prompt surface is unavailable'
          )
        )
      }
    } finally {
      this.timers.clearTimeout(timeoutHandle)
      if (next.externalSignal && next.onExternalAbort) {
        next.externalSignal.removeEventListener('abort', next.onExternalAbort)
      }
      if (this.active === next) {
        this.active = null
      }
      void this.pump()
    }
  }
}
