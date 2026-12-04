import type { H3Event } from 'h3'
import process from 'node:process'
import { useRuntimeConfig } from 'nitropack/runtime'
import { readCloudflareBindings } from './cloudflare'
import { selectRuntimeCredential } from './runtimeCredentialPolicy'

/**
 * Resolves the admin bootstrap secret from Cloudflare Worker runtime bindings first,
 * falling back to Nitro runtimeConfig and process.env in local Node/test environments.
 */
export function resolveAdminBootstrapSecret(event: H3Event): string {
  const bindings = readCloudflareBindings(event)
  const config = useRuntimeConfig(event) as { adminBootstrap?: { secret?: string } }
  const rawSecret = selectRuntimeCredential(
    bindings,
    bindings?.ADMINSECRET || bindings?.ADMIN_SECRET,
    [config.adminBootstrap?.secret, process.env.ADMINSECRET, process.env.ADMIN_SECRET],
  )
  return typeof rawSecret === 'string' ? rawSecret.trim() : ''
}

export function hasAdminBootstrapSecret(event: H3Event): boolean {
  return resolveAdminBootstrapSecret(event).length > 0
}
