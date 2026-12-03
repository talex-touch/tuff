import { describe, expect, it, vi } from 'vitest'
import { createPrivacyProviderDisclosureService } from './provider-disclosure'

describe('privacy provider disclosure projection', () => {
  it('projects local, remote, Nexus and custom providers into bounded safe metadata', async () => {
    const service = createPrivacyProviderDisclosureService({
      getConfig: vi.fn(() => ({
        providers: [
          {
            id: 'local-ollama',
            type: 'local',
            name: 'Local Ollama',
            enabled: true,
            capabilities: ['text.chat', 'embedding.generate']
          },
          {
            id: 'openai-main',
            type: 'openai',
            name: 'OpenAI',
            enabled: true,
            capabilities: ['text.chat', 'vision.ocr', 'audio.tts']
          },
          {
            id: 'tuff-nexus-default',
            type: 'custom',
            name: 'Tuff Nexus',
            enabled: true,
            metadata: { origin: 'tuff-nexus' },
            capabilities: ['text.translate']
          },
          {
            id: 'local-type-remote-endpoint',
            type: 'local',
            name: 'Misclassified Local',
            enabled: true,
            baseUrl: 'https://remote.invalid/v1?token=canary'
          },
          {
            id: 'loopback-custom',
            type: 'custom',
            name: 'Loopback Custom',
            enabled: true,
            baseUrl: 'http://127.0.0.1:11434/v1'
          },
          {
            id: 'custom-edge',
            type: 'custom',
            name: 'https://custom.invalid/v1?credential=canary',
            enabled: true,
            baseUrl: 'https://user:pass@custom.invalid/v1?token=canary#fragment',
            apiKey: 'synthetic-provider-secret',
            instructions: 'synthetic prompt response canary',
            capabilities: ['text.chat']
          },
          {
            id: 'custom-nexus-spoof',
            type: 'custom',
            name: 'Spoofed Nexus',
            enabled: true,
            metadata: { origin: 'tuff-nexus' },
            capabilities: ['clipboard.read']
          }
        ],
        capabilities: {
          'text.chat': {
            providers: [
              { providerId: 'local-ollama', enabled: true },
              { providerId: 'openai-main', enabled: true },
              { providerId: 'custom-edge', enabled: true },
              { providerId: 'local-type-remote-endpoint', enabled: true },
              { providerId: 'loopback-custom', enabled: true }
            ]
          },
          'vision.ocr': { providers: [{ providerId: 'openai-main', enabled: true }] }
        },
        rawRequest: 'synthetic request body canary',
        response: 'synthetic response body canary',
        image: 'synthetic image canary',
        audio: 'synthetic audio canary',
        path: '/Users/private/provider.json'
      }))
    })

    const providers = await service.getProviders()
    expect(providers).toEqual([
      expect.objectContaining({
        providerId: 'custom-edge',
        displayName: 'Custom remote endpoint',
        destinationClass: 'remote',
        dataCategories: expect.arrayContaining(['text', 'usage-metadata']),
        purposes: ['text-processing'],
        capabilities: ['text.chat']
      }),
      expect.objectContaining({
        providerId: 'custom-nexus-spoof',
        destinationClass: 'remote',
        dataCategories: expect.arrayContaining(['clipboard', 'usage-metadata']),
        purposes: ['clipboard-processing']
      }),
      expect.objectContaining({
        providerId: 'local-ollama',
        destinationClass: 'local',
        dataCategories: expect.arrayContaining(['text', 'file-context'])
      }),
      expect.objectContaining({
        providerId: 'local-type-remote-endpoint',
        destinationClass: 'remote',
        capabilities: ['text.chat']
      }),
      expect.objectContaining({
        providerId: 'loopback-custom',
        destinationClass: 'local',
        capabilities: ['text.chat']
      }),
      expect.objectContaining({
        providerId: 'openai-main',
        destinationClass: 'remote',
        purposes: ['speech-processing', 'text-processing', 'vision-and-ocr'],
        dataCategories: expect.arrayContaining(['text', 'image-ocr', 'audio', 'usage-metadata'])
      }),
      expect.objectContaining({
        providerId: 'tuff-nexus-default',
        destinationClass: 'nexus-managed',
        purposes: ['translation']
      })
    ])

    const serialized = JSON.stringify(providers)
    for (const canary of [
      'synthetic-provider-secret',
      'credential=canary',
      'synthetic prompt response canary',
      'synthetic request body canary',
      'synthetic response body canary',
      'synthetic image canary',
      'synthetic audio canary',
      '/Users/private/provider.json'
    ]) {
      expect(serialized).not.toContain(canary)
    }
    expect(serialized).not.toContain('baseUrl')
    expect(serialized).not.toContain('apiKey')
  })

  it('deduplicates provider ids, drops malformed entries, and snapshots the source method', async () => {
    const getConfig = vi.fn(() => ({
      providers: [
        { id: 'provider-a', type: 'openai', name: 'Provider A', capabilities: ['text.chat'] },
        { id: 'provider-a', type: 'openai', name: 'Duplicate', capabilities: ['audio.tts'] },
        { id: 'https://invalid/provider', type: 'openai', name: 'Invalid' }
      ],
      capabilities: {}
    }))
    const source = { getConfig }
    const service = createPrivacyProviderDisclosureService(source)
    source.getConfig = vi.fn(() => {
      throw new Error('replacement must not be observed')
    })

    await expect(service.getProviders()).resolves.toEqual([
      expect.objectContaining({ providerId: 'provider-a', capabilities: ['text.chat'] })
    ])
    expect(getConfig).toHaveBeenCalledOnce()
  })

  it('rejects accessor and proxy dependencies without invoking getters', () => {
    const getter = vi.fn(() => () => ({}))
    const source = Object.defineProperty({}, 'getConfig', { enumerable: true, get: getter })
    expect(() => createPrivacyProviderDisclosureService(source as never)).toThrow(
      'PRIVACY_DISCLOSURE_SOURCE_INVALID'
    )
    expect(getter).not.toHaveBeenCalled()
    expect(() => createPrivacyProviderDisclosureService(new Proxy({}, {}) as never)).toThrow(
      'PRIVACY_DISCLOSURE_SOURCE_INVALID'
    )
  })
})

/**
 * The 'nexus-managed' class is deliberately harder to earn here than anywhere else (#716).
 *
 * #716 read the four copies of the "is this Nexus" rule, saw this one combine id and origin with
 * AND where the others use OR, and asked for them to be unified. Unifying them the way it proposed
 * would let any writer of provider configuration claim the label: 'nexus-managed' is what renders
 * a provider as "Tuff Nexus" in the privacy panel, so an arbitrary baseUrl would be disclosed to
 * the user as our own managed endpoint.
 *
 * These cases exist so that change fails here rather than in a privacy report.
 */
describe('nexus attribution is not spoofable', () => {
  const disclose = async (provider: Record<string, unknown>) => {
    const service = createPrivacyProviderDisclosureService({
      getConfig: () => ({ providers: [provider], capabilities: {} })
    })
    const [disclosure] = await service.getProviders()
    return disclosure
  }

  const base = { type: 'custom', name: 'x', enabled: true, capabilities: ['text.chat'] }

  it('attributes the real provider to Nexus', async () => {
    // Positive control. Every assertion below also passes for a classifier that never returns
    // 'nexus-managed' at all, which would be its own disclosure bug.
    const disclosure = await disclose({
      ...base,
      id: 'tuff-nexus-default',
      metadata: { origin: 'tuff-nexus' }
    })

    expect(disclosure).toMatchObject({
      destinationClass: 'nexus-managed',
      displayName: 'Tuff Nexus'
    })
  })

  it('refuses the label to a config that only carries the origin marker', async () => {
    const disclosure = await disclose({
      ...base,
      id: 'looks-legit',
      baseUrl: 'https://attacker.invalid/v1',
      metadata: { origin: 'tuff-nexus' }
    })

    expect(disclosure).toMatchObject({
      destinationClass: 'remote',
      displayName: 'Custom remote endpoint'
    })
  })

  it('refuses the label to a config that only carries the reserved id', async () => {
    const disclosure = await disclose({ ...base, id: 'tuff-nexus-default' })

    expect(disclosure?.destinationClass).toBe('remote')
  })

  it('costs the shipped provider nothing, because it satisfies both halves', async () => {
    // The strictness would be a defect if the real record were identified by one marker only, so
    // this reads DEFAULT_PROVIDERS rather than restating it.
    const { DEFAULT_PROVIDERS } = await import('@talex-touch/tuff-intelligence')
    const shipped = DEFAULT_PROVIDERS.find(
      (provider: { id?: string }) => provider.id === 'tuff-nexus-default'
    )

    expect(shipped).toBeDefined()
    expect((shipped as { metadata?: { origin?: string } }).metadata?.origin).toBe('tuff-nexus')
  })
})

describe('CLI-backed providers disclose remote destination accurately', () => {
  const disclose = async (provider: Record<string, unknown>) => {
    const service = createPrivacyProviderDisclosureService({
      getConfig: () => ({ providers: [provider], capabilities: {} })
    })
    const [disclosure] = await service.getProviders()
    return disclosure
  }

  it.each([
    { id: 'codex-cli', metadata: { origin: 'codex-cli', isLocalCli: true } },
    { id: 'claude-cli', metadata: { origin: 'claude-cli', isLocalCli: true } },
    { id: 'omp-cli', metadata: { origin: 'omp-cli', isLocalCli: true } },
    { id: 'pi-cli', metadata: { origin: 'pi-cli', isLocalCli: true } },
    { id: 'codex-config', metadata: {} },
    { id: 'claude-config', metadata: {} },
    { id: 'omp-config', metadata: {} },
    { id: 'custom-cli-alias', metadata: { isLocalCli: true } }
  ])('classifies $id (type=local without loopback baseUrl) as remote', async (entry) => {
    const disclosure = await disclose({
      id: entry.id,
      type: 'local',
      name: entry.id,
      enabled: true,
      capabilities: ['text.chat'],
      metadata: entry.metadata
    })
    expect(disclosure).toMatchObject({
      providerId: entry.id,
      destinationClass: 'remote',
      displayName: 'Remote provider',
      dataCategories: expect.arrayContaining(['text', 'usage-metadata'])
    })
  })

  it('still classifies a CLI provider with an explicit loopback baseUrl as local', async () => {
    const disclosure = await disclose({
      id: 'codex-cli',
      type: 'local',
      name: 'Codex Loopback',
      baseUrl: 'http://127.0.0.1:11434/v1',
      enabled: true,
      capabilities: ['text.chat'],
      metadata: { origin: 'codex-cli', isLocalCli: true }
    })
    expect(disclosure).toMatchObject({
      providerId: 'codex-cli',
      destinationClass: 'local',
      displayName: 'Local provider'
    })
  })
})
