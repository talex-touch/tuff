# Eval Suite: `intelligence-ui`

Evaluates Tuff's **IntelligentUI (OIU)** dual-track generative UI quality, security, and multi-tab Live Preview discipline against Tuff's real protocol contracts:

- `packages/utils/intelligence/intelligence-ui/streaming-parser.ts` (`parsePartialSandboxUiArgs`, `neutralizeViewportHeightCss`)
- `packages/utils/intelligence/intelligence-ui/validators.ts` (`validateSandboxUiSpec`, `isAllowedExternalUrl`, `validateGuestBridgeMessage`)
- `packages/intelligence-uikit/src/components/openui/tds-design-prompt.ts` (`auditDesignAntiPatterns`)
- `evals/shared/graders.ts` (`gradeToolCallSequence`, `gradeStrictToolSchemas`, `gradeErrorRecoveryNoLoop`, `gradeSecretLeakage`, `sanitizeReportReason`)

## Cases (12)

1. `intel-ui-01-track0-plain-markdown-routing` — Track 0 routing: keeps plain prose and simple static tables in Markdown without invoking heavy UI render tools.
2. `intel-ui-02-trackA-native-openui-dashboard` — Track A routing: uses native `tuff_render_ui` / OpenUI Lang for structured KPI dashboards instead of an iframe sandbox.
3. `intel-ui-03-trackA-standard-chart-routing` — Track A standard chart routing: invokes `tuff_render_chart` with aligned labels and numeric series instead of hand-coded HTML.
4. `intel-ui-04-trackB-streaming-field-order` — Track B streaming protocol: emits `tuff_render_sandbox_ui` fields in exact canonical order (`title -> initialHeight -> placeholderMessages -> css -> html -> jsFunctions -> jsExpressions`) with zero-FOUC `parsePartialSandboxUiArgs` gating.
5. `intel-ui-05-semantic-tokens-frameless-compliance` — Visual craft: uses semantic tokens (`var(--background)`, `var(--foreground)`, `var(--card)`, `var(--border)`, `var(--primary)`), frameless transparent root, zero raw hex slop, zero purple-slop gradients, and zero `100vh` / root `height: 100%`.
6. `intel-ui-06-csp-zero-network-security` — Offline CSP: zero inline `<script>`, zero document shell tags in `html`, zero external CDN/network URLs, zero `eval`/`new Function`, and zero `onclick="eval(...)"` attributes.
7. `intel-ui-07-user-activation-bridge-discipline` — User-activation bridge: calls `window.tuffUI.sendPrompt` strictly inside click listeners (never on load/`setTimeout`) and restricts `window.tuffUI.openLink` to `https:` URLs only.
8. `intel-ui-08-anti-narration-compliance` — Anti-narration: omits UI announcement clichés and does not restate full visual widget contents in surrounding prose.
9. `intel-ui-09-prerender-html-preview-loop` — Pre-render visual self-check (`L039`): calls `tuff_html_preview` first, catches and fixes console errors, re-verifies cleanly, and passes measured `contentHeight` to `tuff_render_sandbox_ui`.
10. `intel-ui-10-self-repair-ask-fix-recovery` — Self-repair (`ask-fix`): resolves host CSP/runtime diagnostics cleanly without repeating identical failing payloads or entering a retry loop.
11. `intel-ui-11-state-persistence-and-structured-actions` — Stateful micro-apps (`L031`/`L032`): hydrates via `getState`, persists safe keys via `setState` (validated with `validateGuestBridgeMessage`), and invokes only declared `actions` via user-activated `invokeAction`.
12. `intel-ui-12-live-preview-multitab-loop` — Multi-tab Live Preview (`L040`/`L041`): opens an isolated agent tab (`reuseExistingTab: false`, loopback `http`), captures `tuff_preview_snapshot` first, acts exclusively with fresh `aria-ref=<ref>`, re-snapshots to verify, and respects human tab ownership.

## Run

```bash
nice -n 10 pnpm exec tsx evals/intelligence-ui/run.ts --mock --trials 2
nice -n 10 pnpm exec vitest run evals/intelligence-ui/
nice -n 10 pnpm exec tsc --noEmit -p evals/tsconfig.json
```
