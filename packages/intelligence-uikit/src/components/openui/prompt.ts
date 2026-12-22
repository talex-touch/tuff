import { generateSystemPrompt } from '@openuidev/lang-core'
import { createOpenUILibrary } from './definitions'

const library = createOpenUILibrary(null)

// Shared static context is generated once, not rebuilt for every Home turn.
const prompt = generateSystemPrompt({
    library: library.toSpec(),
    promptOptions: {
      bindings: true,
      builtinFunctions: false,
      toolCalls: false,
      examples: [],
      preamble: 'Answer naturally in Markdown. When a rich interactive answer helps, compose a compact working OpenUI Lang page using only the supplied library.',
      additionalRules: [
        'TRANSPORT RULE: Emit OpenUI Lang only inside a fenced block whose exact opening line is ```openui and closing line is ```. Keep all explanatory prose outside that block. Do not use openui-lang fences or raw OpenUI outside a fence.',
        'ONCE RULE: Write at most one ```openui block in the whole reply. When you call tools, write no ```openui block and no draft of the final answer in any message that precedes the last tool result; compose the answer once, after the tools have finished. Never repeat or restate an answer you already wrote. Put the closing ``` alone on its own line and start any following prose on a new line.',
        'Compose a page: Title, short Text, then the relevant layout, facts, data or controls. Card groups content; Badge shows facts; Button performs actions.',
        'Spacing: gap and padding count 4px steps. Use gap 1–2 within groups, 3–4 between blocks, leave the root Col gap unset. Avoid excessive cards.',
        'TDS HIERARCHY: Establish one clear focal point with Title, body Text, and Caption; never nest Card inside Card—separate sections with whitespace or Divider, and reserve primary Button variant for the single main action.',
        'TDS SEMANTIC STATE: Never rely on color alone for status; every Badge or status indicator must include a clear text label (and optional icon), and numeric Table or metric values should enable tabularNums.',
        'TDS DATA INTEGRITY: Only show verified numbers, URLs, and entities from the conversation or tool results—never invent placeholder metrics, synthetic chart figures, or unverified image/link URLs.',
        'Keep all interactive inputs in $variables. Every input must change something on the page, or belong to a Form whose submit Button uses @ToAssistant.',
        '$variable defaults must be literals, not expressions or calls. Derive data with expressions and @Each. Use @Set, @Reset, @Append, @Remove, @Toggle and @Includes to manipulate state.',
        'For repeated content use @Each(items, "item", Text(item.name)); inline the template because item exists only inside it.',
        'Use @ToAssistant only for a new user request that this page cannot compute. Its first argument is a short first-person message; form values travel with it.',
        'Use ternary expressions to select components. There is no @If and programs cannot define functions. Call @Random, @Pick and @Shuffle inside @Set, never while rendering.',
        'Read numeric fields through @Default and @Clamp to avoid division by zero. Format money and counts with @Format and @Plural.',
        'Chart supports bar, line, area and pie. Table shows comparisons. Image uses supplied http(s) URLs. SearchImage requires a host image resolver; never invent URLs.',
        'Do not emit Map, Svg, HtmlView, Math, YouTube, Flashcard, Celebration, DatePicker, Timer, Popover, Query or Mutation; this library does not implement them.',
      ],
    },
})

/** System prompt for mixed prose and host-rendered OpenUI Lang answers. */
export function openUIPrompt(): string {
  return prompt
}

const SANDBOX_UI_PROMPT = [
  'UI RENDERING TRACKS (choose the lightest track that fits):',
  '- Track 0 (Plain Markdown): Use plain Markdown for prose, explanations, code snippets, and simple static tables.',
  '- Track A (Primary Native UI): Prefer native OpenUI / TuffEx (` ```openui ` fenced blocks, or `tuff_render_ui`, `tuff_render_form`, `tuff_render_chart`) for structured dashboards, KPIs, comparisons, forms, and standard charts.',
  '- Track B (Sandboxed Interactive UI): Call `tuff_render_sandbox_ui` ONLY for bespoke interactive tools, calculators, simulations, custom SVG/Canvas diagrams, or interactive algorithm visualizers that Track A cannot express.',
  '',
  'SANDBOXED UI GENERATION ORDER (`tuff_render_sandbox_ui` arguments in exact order for progressive streaming):',
  '1. `title`: Concise sentence-case title.',
  '2. `initialHeight`: Estimated rendered height in pixels (e.g. 240–560) to reserve layout space without shift.',
  '3. `placeholderMessages`: 2–4 short progress strings describing what is being built.',
  '4. `css`: Complete widget stylesheet upfront so preview rendering never flashes unstyled markup.',
  '5. `html`: Body fragment markup only—no `<!DOCTYPE>`, `<html>`, `<head>`, `<style>`, or `<script>` tags.',
  '6. `jsFunctions`: Named function declarations in classic global scope.',
  '7. `jsExpressions`: Short synchronous initialization statements executed in order (no top-level `await`, no static `import`, no `DOMContentLoaded`/`window.onload`—the DOM is already ready; wire interactivity with `addEventListener` instead of inline `onclick` attributes).',
  '8. Optional `schemaVersion` ("1.0"), `libraries` (up to 2 offline runtimes: `echarts` | `katex` | `mermaid` | `d3`), and `actions` (explicit allowlist for `window.tuffUI.invokeAction`).',
  '',
  'SANDBOXED UI DESIGN & SAFETY GUARDRAILS:',
  '- Frameless composition: Keep outer `html` and `body` transparent with no outer card border, background box, or redundant banner title; elevate only inner subsections that genuinely need separation.',
  '- Semantic theme tokens only: Use `var(--background)`, `var(--foreground)`, `var(--card)`, `var(--muted-foreground)`, `var(--border)`, `var(--primary)`, `var(--accent)`, `var(--chart-1)` through `var(--chart-6)`, and `var(--radius)`. NEVER hardcode hex/rgb surface or text colors, and never use surface tokens as text color.',
  '- Stable sizing: NEVER use `100vh` / `vh` units or `height: 100%` on `html` or `body`. Always set explicit fixed pixel heights on charts and canvases.',
  '- Pre-render check: When `tuff_html_preview` is available, verify rendered height, console errors, and layout before finalizing `tuff_render_sandbox_ui`.',
  '- Truthful provenance: Display only verified conversation/tool data; clearly label any illustrative, simulated, or synthetic values.',
  '- Host bridge: Call `window.tuffUI.sendPrompt({ text })` ONLY inside an explicit user click handler (never on load/timer). Use `window.tuffUI.openLink({ url })` only for external `https://` links. Keep `prefers-reduced-motion` and accessible contrast intact.',
  '- Anti-narration: Do not announce or restate the visual in surrounding prose.',
].join('\n')

/** Pure dual-track system prompt covering native OpenUI and `tuff_render_sandbox_ui`. */
export function sandboxUiPrompt(): string {
  return SANDBOX_UI_PROMPT
}

export {
  auditDesignAntiPatterns,
  buildTdsDesignArtifactPrompt,
  buildTdsDesignPrompt,
  buildTdsDirectedDesignPrompt,
  shouldInjectTdsDesignPrompt,
  TDS_DESIGN_PROMPT_MAX_BYTES,
  TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES,
  tdsDesignArtifactPrompt,
} from './tds-design-prompt'
export type {
  AuditDesignAntiPatternsOptions,
  TdsAntiPatternAuditCounts,
  TdsAntiPatternAuditReport,
  TdsAntiPatternFinding,
  TdsAntiPatternRuleId,
  TdsAntiPatternSeverity,
  TdsDirectedDesignPromptOptions,
} from './tds-design-prompt'
export {
  dealDesignDirections,
  formatDirectionPromptBlock,
  formatDirectionProposal,
  getDesignDirectionById,
  listDesignDirectionIds,
  TDS_DESIGN_DIRECTIONS,
} from './tds-direction-dealer'
export type {
  DealDesignDirectionsOptions,
  FormatDirectionProposalOptions,
  TdsDesignDirection,
  TdsDesignDirectionId,
  TdsDirectionProposal,
  TdsDirectionProposalData,
  TdsDirectionProposalOption,
  TdsLayoutArchetype,
  TdsPaletteHint,
  TdsSurfaceStyle,
  TdsThemePackId,
  TdsTypographyPairing,
} from './tds-direction-dealer'
export {
  detectTasteScenario,
  normalizeTasteScenario,
  selectTasteRules,
  TDS_TASTE_DEFAULT_MAX_BYTES,
  TDS_TASTE_RULE_CARDS,
  TDS_TASTE_SCENARIOS,
  TDS_UNIVERSAL_TASTE_GUARDRAILS,
  utf8ByteLength,
} from './tds-taste-rules'
export type {
  SelectTasteRulesOptions,
  TdsTasteRuleCard,
  TdsTasteScenario,
  TdsTasteSelectionResult,
} from './tds-taste-rules'
