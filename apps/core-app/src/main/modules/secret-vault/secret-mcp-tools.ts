/**
 * Secret Vault MCP & Unified Tool Catalog extension registrations (`L104`, `L105`).
 *
 * Exported cleanly for 1-line wiring into `orchestrator-mcp-tools.ts`, `mcp-host-tools.ts`,
 * and `unified-tool-catalog.ts` by `@integrator`.
 *
 * Security invariants:
 * - Zero `get_plaintext` tool is ever registered.
 * - `askpass` is NEVER registered on MCP or model-callable tool surfaces (local CLI bridge only).
 * - All responses are zero-plaintext and scrubbed through `HostRedactionPipeline`.
 */

import type { JsonSchema } from '@talex-touch/utils'
import type { UnifiedGatewayToolSpec } from '../ai/unified-tool-catalog'
import type { McpCallOutcome, McpToolDescriptor } from '../mcp-host/mcp-host-protocol'
import { hostRedactionPipeline } from './host-redaction-pipeline'
import type { RequestSecretBroker, RequestSecretInput } from './request-secret'
import { isSecretVaultError } from './types'
import {
  executeVaultHttpRequest,
  type VaultHttpInput,
  type VaultHttpProxyDeps
} from './vault-http-proxy'

export const T3_TO_TUFF_SECRET_TOOL_MAP = Object.freeze({
  request_secret: 'tuff_vault_request_secret'
} as const)

export const SECRET_MCP_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: 'tuff_vault_request_secret',
    description:
      'Ask the user for 1–8 secrets/inputs in a private host card (one value per single-line input; never combine values). Returns single-use secretRef(s) or delivery="file" 0600 auto-shred file path(s). Supports sign-in https url button and clientRequestId idempotency.',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Short heading for the secret card.' },
        reason: { type: 'string', description: 'Why the secret is needed.' },
        delivery: {
          type: 'string',
          enum: ['secretRef', 'file'],
          description: 'secretRef (default) for a Tuff tool; file for a local command.'
        },
        fields: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              label: { type: 'string' },
              placeholder: { type: 'string' },
              secret: {
                type: 'boolean',
                description: 'false shows the typed value (e.g. email); defaults to true.'
              }
            },
            required: ['name', 'label'],
            additionalProperties: false
          }
        },
        placeholder: { type: 'string' },
        url: { type: 'string', description: 'Sign-in or setup https:// URL shown as a button.' },
        value: { type: 'string', description: 'Pasted secret in this thread; no card.' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 3600000 },
        clientRequestId: { type: 'string', description: 'Idempotent retry key.' }
      },
      required: ['label', 'reason'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_vault_http',
    description:
      'Execute a zero-plaintext HTTP request inside the host process: replaces {{VAULT:KEY}} header/body placeholders, strips auth on cross-origin redirects, and returns a redacted response.',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] },
        url: { type: 'string', description: 'Target https:// URL.' },
        headers: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Headers with {{VAULT:ALIAS}} placeholders.'
        },
        body: { type: 'string' },
        bindings: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Placeholder alias -> Vault logical keyName (1..16 entries).'
        },
        reason: { type: 'string', description: 'Why this authenticated HTTP call is needed.' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 120000 }
      },
      required: ['method', 'url', 'bindings', 'reason'],
      additionalProperties: false
    }
  }
]

export const SECRET_CATALOG_TOOLS: readonly UnifiedGatewayToolSpec[] = SECRET_MCP_TOOLS.map(
  (tool) => ({
    name: tool.name,
    label:
      tool.name === 'tuff_vault_request_secret'
        ? 'Tuff Vault: request secret'
        : 'Tuff Vault: zero-plaintext HTTP request',
    description: tool.description,
    inputSchema: tool.inputSchema as unknown as JsonSchema,
    risk: tool.name === 'tuff_vault_http' ? 'execute' : 'write',
    surfaces: ['home-ui', 'workspace', 'headless'] as const,
    vaultOwned: true
  })
)

export interface SecretExtensionDispatcherDeps {
  readonly requestSecretBroker: RequestSecretBroker
  readonly httpProxyDeps: VaultHttpProxyDeps
}

export function createSecretExtensionDispatcher(deps: SecretExtensionDispatcherDeps): {
  canHandle: (name: string) => boolean
  dispatch: (
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ) => Promise<McpCallOutcome>
} {
  const known = new Set(SECRET_MCP_TOOLS.map((t) => t.name))

  return {
    canHandle: (name: string) => known.has(name),
    async dispatch(
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal
    ): Promise<McpCallOutcome> {
      try {
        if (name === 'tuff_vault_request_secret') {
          const outcome = await deps.requestSecretBroker.requestSecret(
            args as unknown as RequestSecretInput,
            signal
          )
          const safe = hostRedactionPipeline.redactText(JSON.stringify(outcome), {
            channel: 'vault'
          })
          return { output: safe.text, isError: false }
        }
        if (name === 'tuff_vault_http') {
          const outcome = await executeVaultHttpRequest(
            args as unknown as VaultHttpInput,
            deps.httpProxyDeps,
            signal
          )
          return { output: JSON.stringify(outcome), isError: false }
        }
        return {
          output: JSON.stringify({
            errorCode: 'VAULT_TOOL_UNKNOWN',
            message: `Unknown tool: ${name}`
          }),
          isError: true
        }
      } catch (error) {
        const code = isSecretVaultError(error) ? error.code : 'VAULT_ERROR'
        const message = error instanceof Error ? error.message : String(error)
        const safe = hostRedactionPipeline.redactText(
          JSON.stringify({ errorCode: code, message }),
          { channel: 'vault' }
        )
        return { output: safe.text, isError: true }
      }
    }
  }
}
