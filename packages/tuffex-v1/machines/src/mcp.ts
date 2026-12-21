import type { TxComponentMeta, TxV1VerticalComponentMeta, TxV1VerticalPackageMeta } from './meta.js'
import { buildTuffexV1Registry, TX_V1_COMPONENT_META, validateTuffexV1Markup } from './registry.js'

export interface TuffexMcpToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export interface TuffexMcpHandlerOptions {
  readonly verticals?: readonly TxV1VerticalPackageMeta[]
}

export const TUFFEX_V1_MCP_TOOLS: readonly TuffexMcpToolDefinition[] = Object.freeze([
  {
    name: 'tuffex_list_components',
    description: 'List TuffEx 1.0 cross-framework components with optional category or surfaceRole filter.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string' },
        surfaceRole: { type: 'string', enum: ['chrome', 'content'] },
        includeVerticals: { type: 'boolean' },
      },
    },
  },
  {
    name: 'tuffex_get_component',
    description: 'Return exact metadata, DOM parts, surfaceRole, and closed enum contract for a TuffEx 1.0 component.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
      },
    },
  },
  {
    name: 'tuffex_validate_sfc',
    description: 'Validate Vue SFC, React TSX, or HTML Web Component markup against TuffEx 1.0 zero-CSS, semantic token, and closed enum rules (default surface is refraction).',
    inputSchema: {
      type: 'object',
      required: ['source'],
      properties: {
        source: { type: 'string' },
      },
    },
  },
  {
    name: 'tuffex_check_surface_isolation',
    description: 'Opt-in audit checking whether a markup snippet follows scope="chrome" surface isolation (keeping content containers solid/elevated/recessed and restricting refraction to chrome overlays).',
    inputSchema: {
      type: 'object',
      required: ['source'],
      properties: {
        source: { type: 'string' },
      },
    },
  },
])

export function handleTuffexV1McpToolCall(
  toolName: string,
  args: Record<string, unknown> = {},
  options: TuffexMcpHandlerOptions = {},
): Record<string, unknown> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return { error: 'Invalid MCP tool arguments: expected an object.' }
  }

  const verticalComponents: readonly TxV1VerticalComponentMeta[] = options.verticals
    ? options.verticals.flatMap(pkg => pkg.components)
    : []

  if (toolName === 'tuffex_list_components') {
    if (args.category !== undefined && typeof args.category !== 'string') {
      return { error: 'Invalid argument "category": expected a string.' }
    }
    if (
      args.surfaceRole !== undefined
      && args.surfaceRole !== 'chrome'
      && args.surfaceRole !== 'content'
    ) {
      return { error: 'Invalid argument "surfaceRole": expected "chrome" or "content".' }
    }
    if (args.includeVerticals !== undefined && typeof args.includeVerticals !== 'boolean') {
      return { error: 'Invalid argument "includeVerticals": expected a boolean.' }
    }

    const category = typeof args.category === 'string' ? args.category : undefined
    const surfaceRole = args.surfaceRole === 'chrome' || args.surfaceRole === 'content' ? args.surfaceRole : undefined
    const includeVerticals = args.includeVerticals === true
    const pool: ReadonlyArray<TxComponentMeta | TxV1VerticalComponentMeta> = includeVerticals
      ? [...TX_V1_COMPONENT_META, ...verticalComponents]
      : TX_V1_COMPONENT_META
    const filtered = pool.filter((meta) => {
      if (category && meta.category !== category)
        return false
      if (surfaceRole && meta.surfaceRole !== surfaceRole)
        return false
      return true
    })
    return {
      total: filtered.length,
      components: filtered,
    }
  }

  if (toolName === 'tuffex_get_component') {
    if (typeof args.name !== 'string' || args.name.trim().length === 0) {
      return { found: false, error: 'Missing or invalid required string argument "name".' }
    }
    const raw = args.name.trim()
    const allPool: ReadonlyArray<TxComponentMeta | TxV1VerticalComponentMeta> = [
      ...TX_V1_COMPONENT_META,
      ...verticalComponents,
    ]
    const found = allPool.find(
      m => m.name.toLowerCase() === raw.toLowerCase() || m.tagName.toLowerCase() === raw.toLowerCase(),
    )
    if (!found)
      return { found: false, error: `Unknown TuffEx 1.0 component "${raw}".` }
    return {
      found: true,
      component: found,
      enums: buildTuffexV1Registry().enums,
    }
  }

  if (toolName === 'tuffex_validate_sfc') {
    if (typeof args.source !== 'string') {
      return {
        valid: false,
        error: 'Missing or invalid required string argument "source".',
        diagnosticCount: 0,
        diagnostics: [],
      }
    }
    const result = validateTuffexV1Markup(args.source, verticalComponents)
    return {
      valid: result.valid,
      diagnosticCount: result.diagnostics.length,
      diagnostics: result.diagnostics,
    }
  }

  if (toolName === 'tuffex_check_surface_isolation') {
    if (typeof args.source !== 'string') {
      return {
        isolated: false,
        error: 'Missing or invalid required string argument "source".',
        violations: [],
      }
    }
    const result = validateTuffexV1Markup(args.source, verticalComponents, {
      enforceChromeOnlyRefraction: true,
    })
    const surfaceIssues = result.diagnostics.filter(d => d.rule === 'chrome-only-refraction')
    return {
      isolated: surfaceIssues.length === 0,
      violations: surfaceIssues,
    }
  }

  return { error: `Unknown MCP tool "${toolName}".` }
}
