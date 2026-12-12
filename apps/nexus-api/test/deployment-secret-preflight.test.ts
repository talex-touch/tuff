import { describe, expect, it, vi } from 'vitest'
import {
  DEPLOYMENT_SECRET_ERROR_CODES,
  DEPLOYMENT_SECRET_EXIT_CODES,
  LOCAL_PREVIEW_MARKER_NAME,
  requiredProductionWorkerSecretNames,
  runDeploymentSecretPreflight,
} from '../build/deployment-secret-preflight.mjs'

function makeSuccessResponse(names: Array<{ name: string, type: string }>) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      result: names,
    }),
  }
}

describe('nexus-api Cloudflare Worker deployment secret preflight', () => {
  it('passes when all required and productionRequired secrets are present as secret_text', async () => {
    const secrets = requiredProductionWorkerSecretNames().map(name => ({ name, type: 'secret_text' }))
    const fetchImpl = vi.fn().mockResolvedValue(makeSuccessResponse(secrets))
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() }

    const result = await runDeploymentSecretPreflight({
      env: { CLOUDFLARE_ACCOUNT_ID: 'acc-1', CLOUDFLARE_API_TOKEN: 'tok-1' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger,
    })

    expect(result.scriptName).toBe('tuff-nexus-api')
    expect(result.required).toEqual([...requiredProductionWorkerSecretNames()])
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.cloudflare.com/client/v4/accounts/acc-1/workers/scripts/tuff-nexus-api/secrets',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('fails with exitCode 78 when a required production secret is missing', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(makeSuccessResponse([
      { name: 'AUTH_SECRET', type: 'secret_text' },
    ]))
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() }

    await expect(runDeploymentSecretPreflight({
      env: { CLOUDFLARE_ACCOUNT_ID: 'acc-1', CLOUDFLARE_API_TOKEN: 'tok-1' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger,
    })).rejects.toMatchObject({
      code: DEPLOYMENT_SECRET_ERROR_CODES.missingInventory,
      exitCode: DEPLOYMENT_SECRET_EXIT_CODES.missingInventory,
    })
  })

  it('fails with exitCode 78 when a credential binding uses plain_text or leaks local marker', async () => {
    const secrets = [
      ...requiredProductionWorkerSecretNames().map(name => ({ name, type: 'secret_text' })),
      { name: 'GITHUB_CLIENT_SECRET', type: 'plain_text' },
    ]
    const fetchImpl = vi.fn().mockResolvedValue(makeSuccessResponse(secrets))
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() }

    await expect(runDeploymentSecretPreflight({
      env: { CLOUDFLARE_ACCOUNT_ID: 'acc-1', CLOUDFLARE_API_TOKEN: 'tok-1' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger,
    })).rejects.toMatchObject({
      code: DEPLOYMENT_SECRET_ERROR_CODES.invalidBindingType,
      exitCode: DEPLOYMENT_SECRET_EXIT_CODES.invalidBindingType,
    })

    const withLocalMarker = [
      ...requiredProductionWorkerSecretNames().map(name => ({ name, type: 'secret_text' })),
      { name: LOCAL_PREVIEW_MARKER_NAME, type: 'secret_text' },
    ]
    fetchImpl.mockResolvedValueOnce(makeSuccessResponse(withLocalMarker))

    await expect(runDeploymentSecretPreflight({
      env: { CLOUDFLARE_ACCOUNT_ID: 'acc-1', CLOUDFLARE_API_TOKEN: 'tok-1' },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      logger,
    })).rejects.toMatchObject({
      code: DEPLOYMENT_SECRET_ERROR_CODES.localMarkerConfigured,
      exitCode: DEPLOYMENT_SECRET_EXIT_CODES.localMarkerConfigured,
    })
  })

  it('fails with exitCode 64 when Cloudflare credentials are absent', async () => {
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() }

    await expect(runDeploymentSecretPreflight({
      env: {},
      logger,
    })).rejects.toMatchObject({
      code: DEPLOYMENT_SECRET_ERROR_CODES.missingConfiguration,
      exitCode: DEPLOYMENT_SECRET_EXIT_CODES.missingConfiguration,
    })
  })
})
