/* eslint-disable antfu/no-import-dist -- SSG Node ESM generator consumes compiled TuffEx 1.0 package outputs */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { TX_V1_AI_PACKAGE_META } from '../../../packages/tuffex-v1/ai/dist/meta.js'
import { TX_V1_CHARTS_PACKAGE_META } from '../../../packages/tuffex-v1/charts/dist/meta.js'
import { TX_V1_EDITORS_PACKAGE_META } from '../../../packages/tuffex-v1/editors/dist/meta.js'
import { TX_V1_FX_PACKAGE_META } from '../../../packages/tuffex-v1/fx/dist/meta.js'
import {
  buildTuffexV1Registry,
  composeTuffexV1FullRegistry,
  handleTuffexV1McpToolCall,
  TUFFEX_V1_MCP_TOOLS,
} from '../../../packages/tuffex-v1/machines/dist/index.js'
import { TX_V1_TERMINAL_PACKAGE_META } from '../../../packages/tuffex-v1/terminal/dist/meta.js'

const DEFAULT_CANONICAL_ORIGIN = (process.env.NUXT_PUBLIC_SITE_URL || 'https://tuffex.tagzxia.com').replace(/\/+$/, '')

export const TUFFEX_V1_VERTICAL_PACKAGES = Object.freeze([
  TX_V1_FX_PACKAGE_META,
  TX_V1_AI_PACKAGE_META,
  TX_V1_CHARTS_PACKAGE_META,
  TX_V1_EDITORS_PACKAGE_META,
  TX_V1_TERMINAL_PACKAGE_META,
])

function normalizeBasePath(raw) {
  if (raw === undefined || raw === null)
    return ''
  const trimmed = String(raw).trim()
  if (!trimmed || trimmed === '/')
    return ''
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`
}

const TOOL_DOCS = {
  tuffex_list_components: {
    summary: 'List TuffEx 1.0 core components (64) and optionally L2 vertical components (fx, ai, charts, editors, terminal).',
    exampleArgs: { category: 'fx', includeVerticals: true },
  },
  tuffex_get_component: {
    summary: 'Inspect a single TuffEx 1.0 core or L2 vertical component schema, surface role, parts, and allowed tokens.',
    exampleArgs: { name: 'TxV1GlassPanel' },
  },
  tuffex_validate_sfc: {
    summary: 'Validate Vue SFC or JSX markup against TuffEx 1.0 closed vocabularies, CSS escape hatches, and chrome/content surface isolation.',
    exampleArgs: {
      source: '<TxV1SurfaceProvider mode="refraction" scope="chrome"><TxCard surface="solid"><TxButton variant="solid" tone="primary">Save</TxButton></TxCard></TxV1SurfaceProvider>',
    },
  },
  tuffex_check_surface_isolation: {
    summary: 'Audit whether markup keeps content containers solid/elevated/recessed and restricts refraction to floating chrome overlays.',
    exampleArgs: {
      source: '<TxV1SurfaceProvider mode="refraction" scope="chrome"><TxCard surface="solid" /><TxV1GlassPanel role="chrome" /></TxV1SurfaceProvider>',
    },
  },
}

export function buildV1RegistryPayload(options = {}) {
  const canonicalOrigin = (options.canonicalOrigin ?? DEFAULT_CANONICAL_ORIGIN).replace(/\/+$/, '')
  const basePath = normalizeBasePath(options.basePath ?? '')
  const coreRegistry = buildTuffexV1Registry()
  const fullRegistry = composeTuffexV1FullRegistry(TUFFEX_V1_VERTICAL_PACKAGES)

  return {
    schema: 'https://tuffex.tagzxia.com/schemas/v1-registry.json',
    schemaVersion: fullRegistry.schemaVersion,
    packageFamily: '@talex-touch/tuffex-v1-*',
    discovery: {
      playground: `${canonicalOrigin}${basePath}/v1`,
      registry: `${canonicalOrigin}${basePath}/v1/registry.json`,
      mcpTools: `${canonicalOrigin}${basePath}/v1/mcp-tools.json`,
    },
    count: coreRegistry.count,
    coreCount: fullRegistry.count,
    verticalCount: fullRegistry.verticalPackageCount,
    verticalPackageCount: fullRegistry.verticalPackageCount,
    verticalComponentCount: fullRegistry.verticalComponentCount,
    totalComponentCount: fullRegistry.totalComponentCount,
    enums: fullRegistry.enums,
    surfaceIsolation: {
      defaultMode: 'solid',
      defaultScope: 'chrome',
      chromeOnlyRefraction: true,
    },
    components: coreRegistry.components,
    verticals: fullRegistry.verticals,
  }
}

export function buildV1McpToolsPayload(options = {}) {
  const canonicalOrigin = (options.canonicalOrigin ?? DEFAULT_CANONICAL_ORIGIN).replace(/\/+$/, '')
  const basePath = normalizeBasePath(options.basePath ?? '')

  const tools = TUFFEX_V1_MCP_TOOLS.map((tool) => {
    const doc = TOOL_DOCS[tool.name] ?? { summary: tool.description, exampleArgs: {} }
    const exampleResponse = handleTuffexV1McpToolCall(tool.name, doc.exampleArgs, {
      verticals: TUFFEX_V1_VERTICAL_PACKAGES,
    })
    return {
      name: tool.name,
      description: tool.description,
      summary: doc.summary,
      inputSchema: tool.inputSchema,
      invocation: {
        package: '@talex-touch/tuffex-v1-machines',
        export: 'handleTuffexV1McpToolCall',
        signature: `handleTuffexV1McpToolCall('${tool.name}', arguments, { verticals })`,
      },
      example: {
        request: {
          name: tool.name,
          arguments: doc.exampleArgs,
        },
        response: exampleResponse,
      },
    }
  })

  return {
    schema: 'https://tuffex.tagzxia.com/schemas/v1-mcp-tools.json',
    schemaVersion: '1.0.0-alpha.0',
    protocol: 'mcp-2025-03-26',
    transport: 'static-ssg-discovery',
    serverInfo: {
      name: 'tuffex-v1-guardrail-mcp',
      version: '1.0.0-alpha.0',
      license: 'MIT',
      runtime: '@talex-touch/tuffex-v1-machines',
    },
    endpoints: {
      playground: `${canonicalOrigin}${basePath}/v1`,
      registry: `${canonicalOrigin}${basePath}/v1/registry.json`,
      mcpTools: `${canonicalOrigin}${basePath}/v1/mcp-tools.json`,
    },
    toolCount: tools.length,
    tools,
  }
}

export function writeV1DiscoveryArtifacts(targetDir, options = {}) {
  const v1Dir = join(targetDir, 'v1')
  mkdirSync(v1Dir, { recursive: true })

  const registry = buildV1RegistryPayload(options)
  const mcpTools = buildV1McpToolsPayload(options)

  const registryPath = join(v1Dir, 'registry.json')
  const mcpToolsPath = join(v1Dir, 'mcp-tools.json')

  writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`)
  writeFileSync(mcpToolsPath, `${JSON.stringify(mcpTools, null, 2)}\n`)

  return {
    registryPath,
    mcpToolsPath,
    registry,
    mcpTools,
  }
}

const currentFile = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === currentFile) {
  const appRoot = resolve(dirname(currentFile), '..')
  const publicDir = join(appRoot, 'public')
  const { registry, mcpTools } = writeV1DiscoveryArtifacts(publicDir)
  console.log(
    `[generate-v1-discovery] wrote public/v1/registry.json (${registry.coreCount} core + ${registry.verticalComponentCount} L2 across ${registry.verticalCount} verticals) & public/v1/mcp-tools.json (${mcpTools.toolCount} tools)`,
  )
}
