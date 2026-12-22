import { StorageList } from '@talex-touch/utils'
import { describe, expect, it } from 'vitest'
import {
  assertSyncPayloadLocalOnlySafe,
  checkSyncPayloadLocalOnlySafety,
  SYNC_ALLOWED_STORAGE_KEYS,
  SYNC_LOCAL_ONLY_VIOLATION_CODE,
  SyncLocalOnlyViolationError
} from './local-only-guard'

describe('sync local-only outbound tripwire guard', () => {
  it('permits allowlisted core storage, plugin files, and global conversations with safe metadata', () => {
    expect(
      checkSyncPayloadLocalOnlySafety({
        qualifiedName: StorageList.APP_SETTING,
        payload: {
          language: 'en-US',
          theme: 'dark',
          autoStart: true
        }
      })
    ).toEqual({ ok: true })

    expect(
      checkSyncPayloadLocalOnlySafety({
        qualifiedName: StorageList.IntelligenceConfig,
        payload: {
          providers: [
            {
              id: 'openai-primary',
              authRef: 'secure://providers/openai-primary',
              hasCredential: true,
              defaultModel: 'gpt-4o-mini',
              tokenCount: 1200
            }
          ]
        }
      })
    ).toEqual({ ok: true })

    expect(
      checkSyncPayloadLocalOnlySafety({
        qualifiedName: 'plugin::touch-notes::preferences.json',
        payload: { fontSize: 14, showLineNumbers: true }
      })
    ).toEqual({ ok: true })

    expect(
      checkSyncPayloadLocalOnlySafety({
        qualifiedName: 'conversation::conv-global-1',
        payload: {
          id: 'conv-global-1',
          projectId: null,
          title: 'Daily notes',
          messages: [{ role: 'user', content: 'Summarize today tasks' }]
        }
      })
    ).toEqual({ ok: true })
  })

  it('blocks every forbidden local-only domain by qualifiedName with SYNC_LOCAL_ONLY_VIOLATION', () => {
    const forbiddenNames = [
      'secret-vault',
      'vault.default',
      'vault.openai-prod',
      'orchestration_sessions',
      'orchestration_tasks',
      'orchestration_messages',
      'orchestration_artifacts',
      'browser-connections',
      'browser-connection/state',
      'launcher-widgets-local',
      'cliSwitch',
      'providerHandoff',
      'mcp-host-settings.json',
      'account.ini',
      'local-secret.v1.key',
      'plugin::alpha::secrets.json',
      'plugin::alpha::.env.local',
      'plugin::alpha::signing.pem',
      'conversation::orchestration_run_42',
      'arbitrary-unlisted-storage.json'
    ]

    for (const qualifiedName of forbiddenNames) {
      let caught: unknown = null
      try {
        assertSyncPayloadLocalOnlySafe({
          qualifiedName,
          payload: { ok: true }
        })
      } catch (error) {
        caught = error
      }
      expect(caught, `expected tripwire for ${qualifiedName}`).toBeInstanceOf(
        SyncLocalOnlyViolationError
      )
      expect(caught).toMatchObject({
        code: SYNC_LOCAL_ONLY_VIOLATION_CODE,
        qualifiedName
      })
    }
  })

  it('blocks forbidden local-only keys embedded inside allowlisted payloads', () => {
    const forbiddenPayloads: Array<{
      key: string
      payload: Record<string, unknown>
      domain: string
    }> = [
      {
        key: 'secret-vault',
        payload: { nested: { 'secret-vault': { entries: [] } } },
        domain: 'secret-vault'
      },
      {
        key: 'vault.stripe',
        payload: { 'vault.stripe': 'opaque' },
        domain: 'secret-vault'
      },
      {
        key: 'orchestration_runs',
        payload: { meta: { orchestration_runs: ['run-1'] } },
        domain: 'orchestration'
      },
      {
        key: 'browser-connections',
        payload: { state: { 'browser-connections': [{ tabId: 1 }] } },
        domain: 'browser-connections'
      },
      {
        key: 'launcher-widgets-local',
        payload: { widgets: { 'launcher-widgets-local': [{ id: 'w1' }] } },
        domain: 'launcher-widgets-local'
      },
      {
        key: 'cliSwitch',
        payload: { handoff: { cliSwitch: { binary: 'codex' } } },
        domain: 'cli-switch-handoff'
      },
      {
        key: 'providerHandoff',
        payload: { providerHandoff: { target: 'claude' } },
        domain: 'cli-switch-handoff'
      }
    ]

    for (const item of forbiddenPayloads) {
      const verdict = checkSyncPayloadLocalOnlySafety({
        qualifiedName: StorageList.APP_SETTING,
        payload: item.payload
      })
      expect(verdict.ok, `expected rejection for embedded key ${item.key}`).toBe(false)
      if (!verdict.ok) {
        expect(verdict.code).toBe(SYNC_LOCAL_ONLY_VIOLATION_CODE)
        expect(verdict.matchedDomain).toBe(item.domain)
      }
    }
  })

  it('blocks plaintext credential keys and secret value patterns without echoing secret values in errors', () => {
    const canaryApiKey = 'sk-proj-NEVERLEAKTHISCANARYVALUE1234567890'
    const canaryGithub = 'ghp_NeverLeakGitHubTokenCanary9876543210'
    const canaryPem =
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----'

    const cases: Array<{ label: string; payload: unknown; canary: string }> = [
      {
        label: 'provider apiKey field',
        payload: { providers: [{ id: 'p1', apiKey: canaryApiKey }] },
        canary: canaryApiKey
      },
      {
        label: 'nested refreshToken field',
        payload: { session: { refreshToken: 'rt_canary_value_999' } },
        canary: 'rt_canary_value_999'
      },
      {
        label: 'password key',
        payload: { proxy: { password: 'super-secret-password' } },
        canary: 'super-secret-password'
      },
      {
        label: 'value-only GitHub PAT in benign key',
        payload: { notes: `token is ${canaryGithub} here` },
        canary: canaryGithub
      },
      {
        label: 'value-only PEM private key',
        payload: { snippet: canaryPem },
        canary: 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw'
      },
      {
        label: 'JSON-serialized string payload with secret',
        payload: JSON.stringify({ accessToken: 'atk_canary_serialized_secret' }),
        canary: 'atk_canary_serialized_secret'
      }
    ]

    for (const testCase of cases) {
      let thrown: Error | null = null
      try {
        assertSyncPayloadLocalOnlySafe({
          qualifiedName: StorageList.IntelligenceConfig,
          payload: testCase.payload
        })
      } catch (error) {
        thrown = error as Error
      }
      expect(thrown, `expected block for ${testCase.label}`).toBeInstanceOf(
        SyncLocalOnlyViolationError
      )
      expect((thrown as SyncLocalOnlyViolationError).code).toBe(SYNC_LOCAL_ONLY_VIOLATION_CODE)
      expect(thrown!.message).not.toContain(testCase.canary)
    }
  })

  it('blocks device-local app-setting sections and project-bound conversations', () => {
    for (const section of ['auth', 'security', 'sync', 'dev']) {
      const verdict = checkSyncPayloadLocalOnlySafety({
        qualifiedName: StorageList.APP_SETTING,
        payload: { language: 'en', [section]: { leaked: true } }
      })
      expect(verdict.ok).toBe(false)
      if (!verdict.ok) {
        expect(verdict.code).toBe(SYNC_LOCAL_ONLY_VIOLATION_CODE)
        expect(verdict.fieldPath).toBe(section)
      }
    }

    const projectConv = checkSyncPayloadLocalOnlySafety({
      qualifiedName: 'conversation::conv-proj-1',
      payload: { id: 'conv-proj-1', projectId: 'proj-local-repo', title: 'Repo chat' }
    })
    expect(projectConv.ok).toBe(false)
    if (!projectConv.ok) {
      expect(projectConv.code).toBe(SYNC_LOCAL_ONLY_VIOLATION_CODE)
      expect(projectConv.matchedDomain).toBe('project-local-conversation')
    }
  })

  it('handles cyclic objects safely and respects the default allowlist', () => {
    const cyclic: Record<string, unknown> = { ok: true }
    cyclic.self = cyclic
    expect(
      checkSyncPayloadLocalOnlySafety({
        qualifiedName: SYNC_ALLOWED_STORAGE_KEYS[0],
        payload: cyclic
      })
    ).toEqual({ ok: true })
  })
})
