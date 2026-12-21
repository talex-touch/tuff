/**
 * IntelligentUI & Live Preview MCP tool specifications, UnifiedToolCatalog specs,
 * bidirectional upstream T3 alias mapping, and strict schema-validated dispatcher.
 *
 * Covers all 25 upstream T3 IntelligentUI / Preview / Device / Theme / Attachment tools
 * with `additionalProperties: false` strict schemas and a hard 64 KiB UTF-8 output cap.
 */

import type { JsonSchema } from '@talex-touch/utils'
import type { McpCallOutcome, McpToolDescriptor } from '../../mcp-host/mcp-host-protocol'
import type { ToolRisk } from '../../tool-gateway/tool-registry'
import type { UnifiedGatewayToolSpec, UnifiedToolSurface } from '../unified-tool-catalog'
import type {
  AttachmentStagingService,
  PrepareUploadInput,
  SendAttachmentsRequest
} from './attachment-staging-service'
import type {
  DeviceCloseRequest,
  DeviceListRequest,
  DeviceOpenRequest,
  DeviceScreenshotRequest,
  DeviceSimulatorManager
} from './device-simulator-manager'
import type {
  HtmlPreviewRequest,
  HtmlPreviewService,
  HtmlRenderRequest
} from './html-preview-service'
import type {
  OpenPreviewTabRequest,
  PreviewActRequest,
  PreviewDialogRequest,
  PreviewEvaluateRequest,
  PreviewNavigateRequest,
  PreviewResizeRequest,
  PreviewSetAppearanceRequest,
  PreviewSnapshotRequest,
  PreviewTabManager,
  PreviewWaitForRequest
} from './preview-tab-manager'
import type { IntelligenceUiThemeService, ThemeReadRequest, ThemeSetRequest } from './theme-service'
import { Buffer } from 'node:buffer'
import { validateJsonSchema } from '../../session-orchestration/errors'
import { PREVIEW_DEVICE_PRESET_IDS, isPreviewError } from './preview-tab-manager'

export const INTELLIGENCE_UI_MCP_MAX_OUTPUT_BYTES = 64 * 1024

const NON_EMPTY_TRIMMED_PATTERN = '^\\S[\\s\\S]*\\S$|^\\S$|^$'

interface IntelligenceUiToolSpecEntry {
  readonly canonicalName: string
  readonly upstreamName: string
  readonly label: string
  readonly description: string
  readonly risk: ToolRisk
  readonly surfaces: readonly UnifiedToolSurface[]
  readonly uiRender?: boolean
  readonly inputSchema: Record<string, unknown>
}

const TOOL_SPEC_ENTRIES: readonly IntelligenceUiToolSpecEntry[] = [
  {
    canonicalName: 'tuff_html_preview',
    upstreamName: 'html_preview',
    label: 'Tuff: preview HTML before render',
    description:
      'Check an HTML page before rendering. Returns PNG, contentHeight, warnings, and console output. Local workspace raster images as absolute paths are safely inlined.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        appearance: {
          type: 'string',
          enum: ['dark', 'light'],
          description: 'Default dark.'
        },
        html: {
          type: 'string',
          minLength: 1,
          maxLength: 512000,
          description: 'Inline HTML.'
        },
        path: {
          type: 'string',
          description: 'Absolute .html file path.'
        },
        width: {
          type: 'integer',
          minimum: 240,
          maximum: 1600,
          description: 'CSS pixels, 240 to 1600. Default 728. Use about 390 for phones.'
        }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_html_render',
    upstreamName: 'html_render',
    label: 'Tuff: render HTML inline',
    description:
      'Show a finished HTML page (chart, diagram, mockup) inline in this thread. Use contentHeight from html_preview. Never use vh units or height:100% on html or body; use :root theme CSS variables.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    uiRender: true,
    inputSchema: {
      type: 'object',
      properties: {
        height: {
          type: 'integer',
          minimum: 80,
          maximum: 2000,
          description:
            'Frame height in CSS pixels, 80 to 2000. Use contentHeight from html_preview.'
        },
        html: {
          type: 'string',
          minLength: 1,
          maxLength: 512000,
          description: 'Inline HTML.'
        },
        path: {
          type: 'string',
          description: 'Absolute .html file path.'
        },
        title: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Title of the rendered HTML view.'
        }
      },
      required: ['title', 'height'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_open',
    upstreamName: 'preview_open',
    label: 'Tuff: open live preview tab',
    description:
      'Open a preview tab in this thread and show it. For a dev server, pass target:{kind:"environment-port",port} instead of url. Parallel subagents must use reuseExistingTab=false and their own returned tabId.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        open: {
          type: 'boolean',
          description: 'Show the preview to the user. Default true. False for background only.'
        },
        profileId: {
          type: 'string',
          description: 'Profile id or name from preview_status, for a new tab.'
        },
        reuseExistingTab: {
          type: 'boolean',
          description: 'Reuse tabId or current tab. Default true. False makes a new tab.'
        },
        show: {
          type: 'boolean',
          description: 'Alias for open.'
        },
        tabId: { type: 'string' },
        target: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['environment-port'] },
            path: {
              type: 'string',
              description: 'Path, query, and fragment, such as /settings?tab=account.'
            },
            port: {
              type: 'integer',
              exclusiveMinimum: 0,
              exclusiveMaximum: 65536,
              description: 'Dev-server port.'
            },
            protocol: {
              type: 'string',
              enum: ['http', 'https'],
              description: 'Default http.'
            }
          },
          required: ['kind', 'port'],
          additionalProperties: false
        },
        url: {
          type: 'string',
          minLength: 1,
          maxLength: 2048,
          pattern: NON_EMPTY_TRIMMED_PATTERN,
          description:
            'First page URL. Absolute http(s) URL, or bare host (https; http for loopback). Omit for a blank tab.'
        }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_act',
    upstreamName: 'preview_act',
    label: 'Tuff: act on live preview tab',
    description:
      'Act on the chosen preview tab: click, type, hover, select, drag, upload, press, or scroll. Target with locator="aria-ref=<ref>" from preview_snapshot, selector, or x/y coordinates.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['click', 'type', 'hover', 'select', 'drag', 'upload', 'press', 'scroll']
        },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clear: { type: 'boolean' },
        clickCount: { type: 'integer', minimum: 1, maximum: 3 },
        deltaX: { type: 'number' },
        deltaY: { type: 'number' },
        key: { type: 'string' },
        locator: { type: 'string' },
        modifiers: {
          type: 'array',
          items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] }
        },
        paths: { type: 'array', items: { type: 'string' } },
        selector: { type: 'string' },
        source: { type: 'string' },
        tabId: { type: 'string' },
        target: { type: 'string' },
        text: { type: 'string' },
        timeoutMs: { type: 'integer', exclusiveMinimum: 0, maximum: 60000 },
        values: { type: 'array', items: { type: 'string' } },
        x: { type: 'number' },
        y: { type: 'number' }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_snapshot',
    upstreamName: 'preview_snapshot',
    label: 'Tuff: snapshot preview accessibility tree',
    description:
      'Return page state, compressed accessibility tree with generation-scoped aria-ref=<ref> handles (capped at 20 KB), diagnostics, and optional screenshot.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        includeImage: {
          type: 'boolean',
          description: 'Default false. True only to inspect the page visually.'
        },
        save: {
          type: 'boolean',
          description: 'Write PNG and return screenshotPath.'
        },
        tabId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_evaluate',
    upstreamName: 'preview_evaluate',
    label: 'Tuff: evaluate JS in preview tab',
    description:
      'Run JavaScript in an agent-owned or unclaimed preview tab. Returns {value} up to 64 KB. Rejected on human-owned tabs.',
    risk: 'execute',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        awaitPromise: { type: 'boolean', description: 'Default true.' },
        expression: {
          type: 'string',
          minLength: 1,
          maxLength: 64000,
          pattern: NON_EMPTY_TRIMMED_PATTERN
        },
        tabId: { type: 'string' }
      },
      required: ['expression'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_navigate',
    upstreamName: 'preview_navigate',
    label: 'Tuff: navigate preview tab',
    description:
      'Navigate the chosen preview tab. Pass url for a website, or target:{kind:"environment-port",port} for a dev server. Exactly one of url and target.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        readiness: {
          type: 'string',
          enum: ['load', 'domContentLoaded', 'none'],
          description: 'Default "load". "none" returns immediately.'
        },
        tabId: { type: 'string' },
        target: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['url', 'environment-port'] },
            path: {
              type: 'string',
              description: 'Path, query, and fragment, such as /settings?tab=account.'
            },
            port: {
              type: 'integer',
              exclusiveMinimum: 0,
              exclusiveMaximum: 65536,
              description: 'Dev-server port.'
            },
            protocol: { type: 'string', enum: ['http', 'https'] },
            url: {
              type: 'string',
              minLength: 1,
              maxLength: 2048,
              pattern: NON_EMPTY_TRIMMED_PATTERN
            }
          },
          required: ['kind'],
          additionalProperties: false
        },
        timeoutMs: {
          type: 'integer',
          exclusiveMinimum: 0,
          maximum: 60000,
          description: 'Default 15000.'
        },
        url: {
          type: 'string',
          minLength: 1,
          maxLength: 2048,
          pattern: NON_EMPTY_TRIMMED_PATTERN,
          description: 'Website URL or bare host.'
        }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_resize',
    upstreamName: 'preview_resize',
    label: 'Tuff: resize preview viewport',
    description:
      'Resize the chosen tab: {mode:"fill"}, {mode:"freeform",width,height}, or {mode:"preset",preset,orientation}. Changes CSS size only, not user agent.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        height: { type: 'integer', minimum: 240, maximum: 3840 },
        mode: { type: 'string', enum: ['fill', 'freeform', 'preset'] },
        orientation: { type: 'string', enum: ['portrait', 'landscape'] },
        preset: { type: 'string', enum: [...PREVIEW_DEVICE_PRESET_IDS] },
        tabId: { type: 'string' },
        timeoutMs: {
          type: 'integer',
          exclusiveMinimum: 0,
          maximum: 60000,
          description: 'Default 15000.'
        },
        width: { type: 'integer', minimum: 240, maximum: 3840 }
      },
      required: ['mode'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_set_appearance',
    upstreamName: 'preview_set_appearance',
    label: 'Tuff: set preview color scheme',
    description:
      'Set prefers-color-scheme for the chosen preview tab: "dark", "light", or "system" to clear override.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        colorScheme: { type: 'string', enum: ['system', 'light', 'dark'] },
        tabId: { type: 'string' }
      },
      required: ['colorScheme'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_dialog',
    upstreamName: 'preview_dialog',
    label: 'Tuff: handle preview JavaScript dialog',
    description:
      'Accept or dismiss the JavaScript alert/confirm/prompt dialog reported by preview_status.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        accept: { type: 'boolean' },
        promptText: { type: 'string' },
        tabId: { type: 'string' }
      },
      required: ['accept'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_wait_for',
    upstreamName: 'preview_wait_for',
    label: 'Tuff: wait for preview condition',
    description:
      'Wait until all given locator, selector, text (case-sensitive), and URL conditions match.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        locator: { type: 'string' },
        selector: { type: 'string' },
        tabId: { type: 'string' },
        text: { type: 'string', description: 'Case counts.' },
        timeoutMs: {
          type: 'integer',
          exclusiveMinimum: 0,
          maximum: 60000,
          description: 'Default 15000.'
        },
        urlIncludes: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_recording_start',
    upstreamName: 'preview_recording_start',
    label: 'Tuff: start preview recording',
    description:
      'Start bounded screencast recording of the chosen preview tab (max 50 MiB / 5 min).',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_recording_stop',
    upstreamName: 'preview_recording_stop',
    label: 'Tuff: stop preview recording',
    description:
      'Stop recording the chosen tab and return the local recording file path (max 50 MiB).',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_status',
    upstreamName: 'preview_status',
    label: 'Tuff: inspect preview tab status',
    description:
      'Report preview tab state: owner, pending dialog, pending file picker, URL, title, loading, viewport, thread tabs, and profiles.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_list',
    upstreamName: 't3_preview_list',
    label: 'Tuff: list thread preview tabs',
    description:
      'List this thread\'s preview tabs with pagination and runtime tags ("server" | "desktop").',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        cursor: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1 }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_preview_close',
    upstreamName: 't3_preview_close',
    label: 'Tuff: close preview tab',
    description: 'Close one preview tab this thread owns.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string' }
      },
      required: ['tabId'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_device_list',
    upstreamName: 'device_list',
    label: 'Tuff: list mobile simulators & emulators',
    description:
      'List iOS Simulators and Android Emulators on every device host, host capabilities, and open devices in this thread.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        hostId: {
          type: 'string',
          description: 'Limit to one device host. Defaults to all hosts.'
        }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_device_open',
    upstreamName: 'device_open',
    label: 'Tuff: open simulator or emulator',
    description:
      'Open an iOS Simulator or Android Emulator for this thread, booting if needed and returning the pinned agent-device CLI invocation.',
    risk: 'execute',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        deviceId: { type: 'string' },
        hostId: { type: 'string' },
        platform: {
          type: 'string',
          enum: ['ios', 'android'],
          description: 'Needed with no deviceId when both platforms exist.'
        }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_device_screenshot',
    upstreamName: 'device_screenshot',
    label: 'Tuff: capture device screenshot',
    description: 'Capture a PNG screenshot of an open simulator or emulator.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        deviceId: { type: 'string' },
        hostId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_device_close',
    upstreamName: 'device_close',
    label: 'Tuff: close device panel session',
    description:
      "Remove a device from this thread's Device panel. shutdown=true also shuts down the simulator/emulator.",
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        deviceId: { type: 'string' },
        hostId: { type: 'string' },
        shutdown: {
          type: 'boolean',
          description: 'Also turn it off. Default false.'
        }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_theme_read',
    upstreamName: 't3_theme_read',
    label: 'Tuff: read host themes & restyle guide',
    description:
      'Read Tuff TDS themes, active appearance, color roles, WCAG contrast rules, and CSS selectors. Call before tuff_theme_set.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        themeId: {
          type: 'string',
          description: "Also return this theme's full pack and CSS."
        }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_theme_set',
    upstreamName: 't3_theme_set',
    label: 'Tuff: publish or switch host theme',
    description:
      'Restyle Tuff when the user explicitly asks. Validates WCAG AA + Refraction 0.85 contrast and <= 100 KB sanitized CSS before activating.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        appearance: { type: 'string', enum: ['light', 'dark', 'system'] },
        theme: {
          type: 'object',
          properties: {
            accent: { type: 'string' },
            appearance: { type: 'string', enum: ['light', 'dark'] },
            canvas: { type: 'string' },
            colors: { type: 'object' },
            css: { type: 'string', maxLength: 100000 },
            name: { type: 'string' },
            variants: {
              type: 'object',
              properties: {
                dark: { type: 'object' },
                light: { type: 'object' }
              },
              additionalProperties: false
            },
            version: { type: 'number' }
          },
          required: ['name', 'appearance'],
          additionalProperties: false
        },
        themeId: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_attachment_prepare_upload',
    upstreamName: 't3_attachment_prepare_upload',
    label: 'Tuff: prepare staged attachment upload',
    description:
      'Reserve a content-addressed upload URL for an image (<= 10 MiB) or file (<= 50 MiB). Upload exact bytes, then send via tuff_thread_send_attachments.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        upload: {
          type: 'object',
          properties: {
            mimeType: {
              anyOf: [
                { type: 'string', enum: ['image/gif', 'image/jpeg', 'image/png', 'image/webp'] },
                { type: 'string' }
              ]
            },
            name: { type: 'string' },
            sizeBytes: {
              anyOf: [
                { type: 'integer', minimum: 1, maximum: 10485760 },
                { type: 'integer', minimum: 1, maximum: 52428800 }
              ]
            },
            type: { type: 'string', enum: ['image', 'file'] }
          },
          required: ['type', 'name', 'mimeType', 'sizeBytes'],
          additionalProperties: false
        }
      },
      required: ['upload'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_attachment_discard',
    upstreamName: 't3_attachment_discard',
    label: 'Tuff: discard pending attachment upload',
    description: 'Discard a pending/uncommitted attachment upload (never a sent attachment).',
    risk: 'write',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        attachmentId: { type: 'string' }
      },
      required: ['attachmentId'],
      additionalProperties: false
    }
  },
  {
    canonicalName: 'tuff_thread_send_attachments',
    upstreamName: 't3_thread_send_attachments',
    label: 'Tuff: send staged attachments to thread',
    description:
      'Send 1..8 uploaded attachments (images, text/code, PDF, pasted-text, files) as a new message to a thread.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        attachments: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              mimeType: { type: 'string' },
              name: { type: 'string' },
              sizeBytes: {
                anyOf: [
                  { type: 'integer', minimum: 0, maximum: 10485760 },
                  { type: 'integer', minimum: 1, maximum: 52428800 }
                ]
              },
              source: {
                type: 'object',
                properties: {
                  _tag: { type: 'string', enum: ['pasted-text'] }
                },
                required: ['_tag'],
                additionalProperties: false
              },
              type: { type: 'string', enum: ['image', 'file'] }
            },
            required: ['type', 'id', 'name', 'mimeType', 'sizeBytes'],
            additionalProperties: false
          }
        },
        message: { type: 'string', maxLength: 120000 },
        threadId: { type: 'string' }
      },
      required: ['attachments'],
      additionalProperties: false
    }
  }
]

function toGatewayJsonSchema(raw: Record<string, unknown>): JsonSchema {
  let type: JsonSchema['type'] = 'object'
  if (raw.type === 'integer' || raw.type === 'number') type = 'number'
  else if (
    raw.type === 'string' ||
    raw.type === 'boolean' ||
    raw.type === 'array' ||
    raw.type === 'null' ||
    raw.type === 'object'
  ) {
    type = raw.type
  } else if (Array.isArray(raw.anyOf) && raw.anyOf.length > 0) {
    const first = raw.anyOf[0] as Record<string, unknown>
    return toGatewayJsonSchema(first)
  }

  const out: JsonSchema = { type }
  if (typeof raw.description === 'string') out.description = raw.description
  if (Array.isArray(raw.enum)) out.enum = [...raw.enum]
  if (Array.isArray(raw.required)) {
    out.required = raw.required.filter((k): k is string => typeof k === 'string')
  }
  if (raw.properties && typeof raw.properties === 'object' && !Array.isArray(raw.properties)) {
    const props: Record<string, JsonSchema> = {}
    for (const [k, v] of Object.entries(raw.properties as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        props[k] = toGatewayJsonSchema(v as Record<string, unknown>)
      }
    }
    out.properties = props
  }
  if (raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items)) {
    out.items = toGatewayJsonSchema(raw.items as Record<string, unknown>)
  }
  return out
}

/** Strict MCP tool descriptors (all 25 tools with `additionalProperties: false`). */
export const INTELLIGENCE_UI_MCP_TOOLS: readonly McpToolDescriptor[] = Object.freeze(
  TOOL_SPEC_ENTRIES.map((entry) => ({
    name: entry.canonicalName,
    description: entry.description,
    inputSchema: entry.inputSchema
  }))
)

/** UnifiedToolCatalog-compatible gateway tool specifications for all 25 tools. */
export const INTELLIGENCE_UI_CATALOG_TOOLS: readonly UnifiedGatewayToolSpec[] = Object.freeze(
  TOOL_SPEC_ENTRIES.map((entry) => ({
    name: entry.canonicalName,
    label: entry.label,
    description: entry.description,
    risk: entry.risk,
    surfaces: entry.surfaces,
    ...(entry.uiRender ? { uiRender: true } : {}),
    inputSchema: toGatewayJsonSchema(entry.inputSchema)
  }))
)

/** Upstream T3 tool name -> canonical Tuff tool name mapping (all 25 tools). */
export const INTELLIGENCE_UI_UPSTREAM_ALIASES: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(TOOL_SPEC_ENTRIES.map((e) => [e.upstreamName, e.canonicalName]))
)

/** Canonical Tuff tool name -> upstream T3 tool name mapping (all 25 tools). */
export const INTELLIGENCE_UI_CANONICAL_TO_UPSTREAM: Readonly<Record<string, string>> =
  Object.freeze(Object.fromEntries(TOOL_SPEC_ENTRIES.map((e) => [e.canonicalName, e.upstreamName])))

const ENTRY_BY_CANONICAL = new Map<string, IntelligenceUiToolSpecEntry>(
  TOOL_SPEC_ENTRIES.map((entry) => [entry.canonicalName, entry])
)

export function resolveIntelligenceUiToolName(name: string): string | null {
  if (ENTRY_BY_CANONICAL.has(name)) return name
  const mapped = INTELLIGENCE_UI_UPSTREAM_ALIASES[name]
  return mapped ?? null
}

export interface IntelligenceUiToolCallContext {
  threadId?: string
  runId?: string
  workspaceRoot?: string
  signal?: AbortSignal
}

export interface IntelligenceUiToolDispatcherDeps {
  htmlPreview?: HtmlPreviewService
  previewTabs?: PreviewTabManager
  devices?: DeviceSimulatorManager
  themes?: IntelligenceUiThemeService
  attachments?: AttachmentStagingService
  defaultThreadId?: string
  defaultWorkspaceRoot?: string
  maxOutputBytes?: number
}

export interface IntelligenceUiToolDispatcher {
  listTools: () => readonly McpToolDescriptor[]
  canCallTool: (name: string) => boolean
  dispatch: (
    name: string,
    args: Record<string, unknown>,
    context?: IntelligenceUiToolCallContext
  ) => Promise<McpCallOutcome>
}

function truncateUtf8ToCap(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  const suffix = '\n… [truncated to 64 KiB cap]'
  const budget = Math.max(64, maxBytes - Buffer.byteLength(suffix, 'utf8'))
  let bytes = 0
  let cutIndex = 0
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    const charBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
    if (bytes + charBytes > budget) break
    bytes += charBytes
    i += step
    cutIndex = i
  }
  return `${text.slice(0, cutIndex)}${suffix}`
}

function formatBoundedJsonOutcome(
  payload: Record<string, unknown>,
  isError: boolean,
  maxBytes: number
): McpCallOutcome {
  let serialized = JSON.stringify(payload)
  if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) {
    return { output: serialized, isError }
  }

  // If oversized due to inline image base64, preserve all structured metadata and omit the raw data URL
  const trimmed: Record<string, unknown> = { ...payload, outputTruncated: true }
  for (const imageKey of ['pngDataUrl', 'imageDataUrl'] as const) {
    if (typeof trimmed[imageKey] === 'string') {
      const origLen = (trimmed[imageKey] as string).length
      delete trimmed[imageKey]
      trimmed[`${imageKey}OmittedBytes`] = origLen
    }
  }
  serialized = JSON.stringify(trimmed)
  if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) {
    return { output: serialized, isError }
  }

  return {
    output: truncateUtf8ToCap(serialized, maxBytes),
    isError
  }
}

function errorOutcome(code: string, message: string, maxBytes: number): McpCallOutcome {
  return formatBoundedJsonOutcome({ ok: false, errorCode: code, error: message }, true, maxBytes)
}

export function createIntelligenceUiToolDispatcher(
  deps: IntelligenceUiToolDispatcherDeps
): IntelligenceUiToolDispatcher {
  const maxOutputBytes = Math.max(
    1024,
    Math.floor(deps.maxOutputBytes ?? INTELLIGENCE_UI_MCP_MAX_OUTPUT_BYTES)
  )

  return {
    listTools: () => INTELLIGENCE_UI_MCP_TOOLS,
    canCallTool: (name) => resolveIntelligenceUiToolName(name) !== null,
    async dispatch(rawName, rawArgs, context = {}): Promise<McpCallOutcome> {
      const canonical = resolveIntelligenceUiToolName(rawName)
      if (!canonical) {
        return errorOutcome(
          'TOOL_NOT_FOUND',
          `Unknown IntelligentUI tool: ${rawName}`,
          maxOutputBytes
        )
      }

      const spec = ENTRY_BY_CANONICAL.get(canonical)!
      const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}

      const issues = validateJsonSchema(spec.inputSchema, args)
      if (issues.length > 0) {
        return formatBoundedJsonOutcome(
          {
            ok: false,
            errorCode: 'TOOL_INPUT_INVALID',
            error: `Invalid arguments for ${canonical}: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
            validationErrors: issues
          },
          true,
          maxOutputBytes
        )
      }

      const threadId = context.threadId?.trim() || deps.defaultThreadId || 'default'
      const runId = context.runId
      const workspaceRoot = context.workspaceRoot ?? deps.defaultWorkspaceRoot

      try {
        switch (canonical) {
          case 'tuff_html_preview': {
            if (!deps.htmlPreview) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'HtmlPreviewService is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.htmlPreview.preview({
              ...(args as HtmlPreviewRequest),
              workspaceRoot
            })
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          case 'tuff_html_render': {
            if (!deps.htmlPreview) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'HtmlPreviewService is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.htmlPreview.prepareRenderEnvelope({
              ...(args as unknown as HtmlRenderRequest),
              workspaceRoot
            })
            if (!res.ok || !res.envelope) {
              return errorOutcome(
                'TOOL_INPUT_INVALID',
                res.error ?? 'Failed to prepare html_render envelope.',
                maxOutputBytes
              )
            }
            return {
              output: truncateUtf8ToCap(res.envelope, maxOutputBytes),
              isError: false
            }
          }

          case 'tuff_preview_open': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.openTab({
              ...(args as Omit<OpenPreviewTabRequest, 'threadId' | 'runId'>),
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_act': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.act({
              ...(args as unknown as Omit<PreviewActRequest, 'threadId' | 'runId'>),
              threadId,
              runId
            })
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              false,
              maxOutputBytes
            )
          }

          case 'tuff_preview_snapshot': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.snapshot({
              ...(args as Omit<PreviewSnapshotRequest, 'threadId'>),
              threadId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_evaluate': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.evaluate({
              ...(args as unknown as Omit<PreviewEvaluateRequest, 'threadId' | 'runId'>),
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_navigate': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.navigate({
              ...(args as Omit<PreviewNavigateRequest, 'threadId' | 'runId'>),
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_resize': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const viewport = await deps.previewTabs.resize({
              ...(args as unknown as Omit<PreviewResizeRequest, 'threadId' | 'runId'>),
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, viewport }, false, maxOutputBytes)
          }

          case 'tuff_preview_set_appearance': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.setAppearance({
              ...(args as unknown as Omit<PreviewSetAppearanceRequest, 'threadId' | 'runId'>),
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_dialog': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.handleDialog({
              ...(args as unknown as Omit<PreviewDialogRequest, 'threadId' | 'runId'>),
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_wait_for': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.waitFor({
              ...(args as Omit<PreviewWaitForRequest, 'threadId' | 'signal'>),
              threadId,
              signal: context.signal
            })
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              false,
              maxOutputBytes
            )
          }

          case 'tuff_preview_recording_start': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.startRecording({
              tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_recording_stop': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.stopRecording({
              tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_status': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = deps.previewTabs.getStatus({
              tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
              threadId,
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_list': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = deps.previewTabs.listTabs({
              threadId,
              cursor: typeof args.cursor === 'number' ? args.cursor : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_preview_close': {
            if (!deps.previewTabs) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'PreviewTabManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.previewTabs.closeTab({
              threadId,
              tabId: String(args.tabId),
              runId
            })
            return formatBoundedJsonOutcome({ ok: true, ...res }, false, maxOutputBytes)
          }

          case 'tuff_device_list': {
            if (!deps.devices) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'DeviceSimulatorManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.devices.listDevices({
              ...(args as Omit<DeviceListRequest, 'threadId'>),
              threadId
            })
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          case 'tuff_device_open': {
            if (!deps.devices) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'DeviceSimulatorManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.devices.openDevice({
              ...(args as Omit<DeviceOpenRequest, 'threadId'>),
              threadId
            })
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          case 'tuff_device_screenshot': {
            if (!deps.devices) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'DeviceSimulatorManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.devices.screenshotDevice({
              ...(args as Omit<DeviceScreenshotRequest, 'threadId'>),
              threadId
            })
            const serializable: Record<string, unknown> = {
              ok: res.ok,
              ...(res.hostId ? { hostId: res.hostId } : {}),
              ...(res.deviceId ? { deviceId: res.deviceId } : {}),
              ...(res.platform ? { platform: res.platform } : {}),
              ...(res.pngDataUrl ? { pngDataUrl: res.pngDataUrl } : {}),
              ...(res.screenshotPath ? { screenshotPath: res.screenshotPath } : {}),
              ...(res.width !== undefined ? { width: res.width } : {}),
              ...(res.height !== undefined ? { height: res.height } : {}),
              ...(res.byteSize !== undefined ? { byteSize: res.byteSize } : {}),
              ...(res.errorCode ? { errorCode: res.errorCode } : {}),
              ...(res.error ? { error: res.error } : {})
            }
            return formatBoundedJsonOutcome(serializable, !res.ok, maxOutputBytes)
          }

          case 'tuff_device_close': {
            if (!deps.devices) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'DeviceSimulatorManager is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.devices.closeDevice({
              ...(args as Omit<DeviceCloseRequest, 'threadId'>),
              threadId
            })
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          case 'tuff_theme_read': {
            if (!deps.themes) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'IntelligenceUiThemeService is not configured.',
                maxOutputBytes
              )
            }
            const res = deps.themes.readTheme(args as ThemeReadRequest)
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          case 'tuff_theme_set': {
            if (!deps.themes) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'IntelligenceUiThemeService is not configured.',
                maxOutputBytes
              )
            }
            const res = deps.themes.setTheme(args as ThemeSetRequest)
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          case 'tuff_attachment_prepare_upload': {
            if (!deps.attachments) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'AttachmentStagingService is not configured.',
                maxOutputBytes
              )
            }
            const res = deps.attachments.prepareUpload({
              ...(args as unknown as PrepareUploadInput),
              threadId
            })
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          case 'tuff_attachment_discard': {
            if (!deps.attachments) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'AttachmentStagingService is not configured.',
                maxOutputBytes
              )
            }
            const res = await deps.attachments.discardUpload(String(args.attachmentId))
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          case 'tuff_thread_send_attachments': {
            if (!deps.attachments) {
              return errorOutcome(
                'TOOL_SERVICE_UNAVAILABLE',
                'AttachmentStagingService is not configured.',
                maxOutputBytes
              )
            }
            const req = args as unknown as SendAttachmentsRequest
            const res = await deps.attachments.sendAttachments({
              ...req,
              threadId: req.threadId ?? threadId
            })
            return formatBoundedJsonOutcome(
              res as unknown as Record<string, unknown>,
              !res.ok,
              maxOutputBytes
            )
          }

          default:
            return errorOutcome('TOOL_NOT_FOUND', `Unhandled tool: ${canonical}`, maxOutputBytes)
        }
      } catch (error) {
        if (isPreviewError(error)) {
          return errorOutcome(error.code, error.message, maxOutputBytes)
        }
        const message = error instanceof Error ? error.message : String(error)
        return errorOutcome('TOOL_EXECUTION_FAILED', message, maxOutputBytes)
      }
    }
  }
}
