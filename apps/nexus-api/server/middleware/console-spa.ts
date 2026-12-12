import { defineEventHandler } from 'h3'
import { serveConsoleSpaShell } from '../utils/consoleSpa'

/**
 * Serves the `apps/nexus-console` SPA shell (`/_console/index.html`) from the unified
 * Cloudflare Workers Static Assets binding (`ASSETS`) for auth/dashboard/admin routes
 * invoked via `assets.run_worker_first`.
 *
 * Public `tuff-web` pages and immutable `/_tuff-web/*` + `/_console/*` assets stay at the
 * Cloudflare edge without invoking the Worker; `/api/*` passes straight through to Nitro routes.
 */
export default defineEventHandler(async (event) => {
  return await serveConsoleSpaShell(event)
})
