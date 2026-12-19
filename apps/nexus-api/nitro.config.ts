import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { defineNitroConfig } from 'nitropack/config'

const currentDir = dirname(fileURLToPath(import.meta.url))
const workspaceRoot = resolve(currentDir, '../..')
const requireFromConfig = createRequire(import.meta.url)

function resolveOptionalPackagePath(specifier: string, subpath: string): string {
  const searchPaths = [
    currentDir,
    workspaceRoot,
  ]
  const resolvedPkg = requireFromConfig.resolve(specifier, { paths: searchPaths })
  return resolve(dirname(resolvedPkg), subpath)
}

const hkdfCompatEntry = resolveOptionalPackagePath('@panva/hkdf/package.json', 'dist/node/cjs/index.js')
const tuffBusinessSourceEntry = resolve(workspaceRoot, 'packages/tuff-business/src/index.ts')
const isDev = process.env.NODE_ENV !== 'production'
const authSecret = process.env.AUTH_SECRET || (isDev ? 'tuff-dev-secret' : undefined)

export default defineNitroConfig({
  srcDir: 'server',
  compatibilityDate: '2024-09-23',
  preset: process.env.NITRO_PRESET || 'cloudflare-module',
  minify: process.env.NEXUS_API_DISABLE_MINIFY !== 'true',
  sourceMap: process.env.NEXUS_API_SOURCEMAP === 'true',

  experimental: {
    tasks: true,
  },

  hooks: {
    compiled(nitro) {
      if (!String(nitro.options.preset || '').startsWith('cloudflare'))
        return
      // Enforce streaming byte limits on raw Worker requests BEFORE Nitro's cloudflare-module
      // adapter calls `request.arrayBuffer()`, preventing oversized payloads from buffering in isolate memory.
      const entryPath = resolve(nitro.options.output.serverDir, 'index.mjs')
      const innerPath = resolve(nitro.options.output.serverDir, '_nitro-entry.mjs')
      if (!existsSync(entryPath))
        return
      renameSync(entryPath, innerPath)
      const wrapper = `import nitroEntry from './_nitro-entry.mjs';
export { CompanionRelayRoom } from './chunks/routes/api/v1/companion/pairing.post.mjs';

const ROUTE_BODY_LIMITS = {
  '/api/v1/keys/recover-device': ${16 * 1024},
  '/api/v1/sync/blobs/prepare': ${16 * 1024},
  '/api/v1/sync/blobs/chunks/commit': ${16 * 1024},
  '/api/v1/sync/blobs/prepare-chunked': ${256 * 1024},
  '/api/v1/sync/blobs/chunks/upload': ${1024 * 1024 + 64 * 1024},
  '/api/v1/sync/blobs/upload': ${5 * 1024 * 1024 + 64 * 1024},
};

function payloadTooLargeResponse() {
  return new Response(
    JSON.stringify({
      statusCode: 413,
      statusMessage: 'Request payload exceeds maximum allowed size',
      data: { errorCode: 'SYNC_INVALID_PAYLOAD' },
    }),
    {
      status: 413,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    },
  );
}

async function readBoundedWorkerBody(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done)
        break;
      if (!value || value.byteLength === 0)
        continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  }
  finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export default {
  ...nitroEntry,
  async fetch(request, env, ctx) {
    if (request.method === 'POST') {
      const { pathname } = new URL(request.url);
      const limit = ROUTE_BODY_LIMITS[pathname];
      if (limit !== undefined) {
        const declared = Number(request.headers.get('content-length'));
        if (Number.isFinite(declared) && declared > limit)
          return payloadTooLargeResponse();
        if (request.body) {
          const bounded = await readBoundedWorkerBody(request.body, limit);
          if (bounded === null)
            return payloadTooLargeResponse();
          const headers = new Headers(request.headers);
          headers.set('content-length', String(bounded.byteLength));
          const boundedRequest = new Request(request.url, {
            method: request.method,
            headers,
            body: bounded,
          });
          if (request.cf) {
            Object.defineProperty(boundedRequest, 'cf', { value: request.cf, configurable: true });
          }
          return nitroEntry.fetch(boundedRequest, env, ctx);
        }
      }
    }
    return nitroEntry.fetch(request, env, ctx);
  },
};
`
      writeFileSync(entryPath, wrapper, 'utf8')
    },
  },

  // Cloudflare Workers Free plan caps accounts at 5 cron triggers total.
  // Consolidate all four scheduled tasks onto a single 5-minute cron trigger so
  // `maintenance:asr` preserves its 5-minute credit-recovery cadence while the
  // other three tasks self-gate to their intended intervals (8h exchange TTL,
  // 6h retention lease, 24h privacy-deletion lease) and isolate errors cleanly.
  scheduledTasks: {
    '*/5 * * * *': [
      'maintenance:asr',
      'exchange:refresh',
      'maintenance:retention',
      'maintenance:privacy-deletions',
    ],
  },

  imports: {
    dirsScanOptions: {
      fileFilter(file) {
        const normalized = file.replace(/\\/g, '/')
        return !normalized.endsWith('/server/utils/telemetryRetentionCore.ts')
          && !normalized.endsWith('.test.ts')
      },
    },
  },

  alias: {
    '@panva/hkdf': hkdfCompatEntry,
    '@talex-touch/tuff-business': tuffBusinessSourceEntry,
    '#shared': resolve(currentDir, 'shared'),
  },

  esbuild: {
    options: {
      target: 'esnext',
    },
  },

  runtimeConfig: {
    auth: {
      secret: authSecret,
      origin: process.env.AUTH_ORIGIN,
      github: {
        clientId: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET,
      },
      linuxdo: {
        clientId: process.env.LINUXDO_CLIENT_ID,
        clientSecret: process.env.LINUXDO_CLIENT_SECRET,
        issuer: process.env.LINUXDO_ISSUER || 'https://connect.linux.do',
      },
      email: {
        from: process.env.AUTH_EMAIL_FROM,
        resendApiKey: process.env.RESEND_API_KEY,
        resendApiUrl: process.env.RESEND_API_URL || 'https://api.resend.com/emails',
      },
    },
    exchangeRate: {
      apiKey: process.env.EXCHANGE_RATE_API_KEY,
      baseUrl: process.env.EXCHANGE_RATE_BASE_URL || 'https://v6.exchangerate-api.com/v6',
      ttlMs: Number(process.env.EXCHANGE_RATE_TTL_MS || 8 * 60 * 60 * 1000),
      timeoutMs: Number(process.env.EXCHANGE_RATE_TIMEOUT_MS || 10000),
      historyRetentionDays: Number(process.env.EXCHANGE_RATE_HISTORY_RETENTION_DAYS || 0),
      storeRateRows: process.env.EXCHANGE_RATE_STORE_RATE_ROWS !== 'false',
    },
    providerRegistry: {
      secureStoreKey: process.env.PROVIDER_REGISTRY_SECURE_STORE_KEY,
    },
    releaseDownload: {
      secret: process.env.RELEASE_DOWNLOAD_SIGNING_SECRET || '',
      fallbackSecret: authSecret,
      signedTtlSeconds: Number(process.env.RELEASE_DOWNLOAD_SIGNED_TTL_SECONDS || 15 * 60),
      allowUnsignedFallback: isDev
        ? process.env.RELEASE_DOWNLOAD_ALLOW_UNSIGNED_FALLBACK !== 'false'
        : process.env.RELEASE_DOWNLOAD_ALLOW_UNSIGNED_FALLBACK === 'true',
    },
    appAuthJwtSecret: process.env.APP_AUTH_JWT_SECRET,
    adminBootstrap: {
      secret: process.env.ADMINSECRET || process.env.ADMIN_SECRET,
    },
    public: {
      siteUrl: process.env.NUXT_PUBLIC_SITE_URL || 'https://tuff.tagzxia.com',
    },
  },
})
