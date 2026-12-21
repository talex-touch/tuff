# Nexus Docs Page Structure

> The page shape every doc under `apps/tuffex-docs/content/docs/` (TuffEx component & concept docs) and `apps/tuff-web/content/docs/` (Tuff product, guide, and SDK docs) follows, and the sidebar information architecture above it. Adopted 2026-09-25 and aligned to the live **2-Worker Razor topology**:
> - **Worker 1 (`tuff-nexus-api`, `tuff.tagzxia.com/*`)**: unified Cloudflare Worker (`apps/nexus-api/wrangler.jsonc`, `.dist-cf-unified/`) serving `apps/tuff-web` (dev `:3220`, public pages + product/SDK docs) + `apps/nexus-console` (dev `:3420`, Auth/Dashboard/Admin SPA) + `apps/nexus-api` (dev `:3201`, `/api/*`).
> - **Worker 2 (`tuffex-docs`, `tuffex.tagzxia.com`)**: standalone pure-SSG Cloudflare Worker (`apps/tuffex-docs/wrangler.jsonc`, `.dist-cf/`) serving `apps/tuffex-docs` (dev `:3210`).
>
> Read before writing or restructuring any docs page.

---

## 1. Page shape

| Layer | What renders it | Rule |
| --- | --- | --- |
| Hero | `DocHero.vue` from frontmatter | `title` = the component/feature name; `description` = **one sentence**, no trailing period in Chinese, no marketing adjectives |
| Preview / Code | `:::TuffDemoWrapper{demo="…" code-lang="vue"}` | The `code:` block is an idealised, truthful snippet — not the demo source |
| Body | hand-written `.mdc` | Only the canonical sections below, in this order |
| On this Page | `app/layouts/docs.vue` outline | Built from the rendered H2/H3; nothing to declare per page |

## 2. Canonical H2 sections — fixed order, empty ones omitted

English / 中文, in this exact order:

1. `## Installation` / `## 安装`
2. `## Usage` / `## 用法`
3. `## API Reference` / `## API 参考`
4. `## Overview` / `## 概述` *(optional — complex stateful/overlay/keyboard/focus-trapping components only, ≤ 3 bullets)*
5. `## Use cases` / `## 使用场景`
6. `## Features` / `## 功能特性`
7. `## Accessibility` / `## 无障碍`
8. `## Customization` / `## 自定义`
9. `## Related components` / `## 相关组件`
10. `## FAQ` / `## 常见问题`

**Forbidden on component pages (`D2`):** NEVER include `## Technologies` / `## 技术实现` / `## Technical Implementation` / `## Implementation & Extended Concepts`. The sidebar and `<TuffDocSourceLink />` already point readers to the GitHub source; internal CSS percentages, DOM class lists, and implementation trivia do not belong on public reference docs.

A page renders only the sections it has content for, but never reorders them. **Page-specific H2 sections are allowed** and belong between `## API Reference` and `## Overview` (the reference site puts its page-named section and its page-named FAQ there); they must not be invented to dodge the taxonomy. Long-form pages (architecture, guide, reference) keep their own H2 outline and add canonical sections only where they carry real content — those pages are prose manuals, not component pages.

### Canonical H3 sub-headings

`### Best Practices` / `### 最佳实践` (inside `## Usage`), `### Props` / `### 属性`, `### Events` / `### 事件`, `### Slots` / `### 插槽`, `### Exposed Methods` / `### 暴露方法`, `### CSS Variables` / `### CSS 变量`, `### Types` / `### 类型` (inside `## API Reference`).

## 3. What goes in each section

- **Installation** — two short blocks: the install command, then the component's own import plus the stylesheets it needs (`@talex-touch/tuffex/<dir>` + `/style.css`, `base.css` once per app). No prose beyond one line. Skip on pages that are not installable (templates, architecture, guide).
- **Usage** — go straight into `### <variant>` demos (at most one crisp sentence per variant; no redundant filler intro under `## Usage`). Best Practices lives at the end of this section only when it carries non-obvious guidance, as terse bullets, not a separate H2.
- **API Reference** — the `DocApiTable` blocks and signature tables (Props / Events / Slots / CSS Variables only when relevant). Facts here are contracts: never reword a prop name, default or type, and keep them synced to `defineProps` / `types.ts`.
- **Overview (`D2` minimal contract)** — **omit completely on straightforward display, layout, and primitive components.** Only include on genuinely complex stateful, overlay, keyboard, or focus-trapping components, strictly capped at **≤ 3 crisp, one-line bullets** covering non-obvious interaction, blocking, keyboard, focus-trap, or ARIA rules that NEVER repeat Demo subtitles or API table rows. (Template pages follow [Nexus Docs Templates](./nexus-docs-templates.md).)
- **Use cases** — 2–4 bullets: the situations the component/template/feature is for. Lifted from the old scenario paragraphs, not invented.
- **Accessibility / Customization / Related components / FAQ** — only where the page already had that material (`## Accessibility`, `## Style Customization`, `## 改造建议`, cross-links, FAQ).

## 4. Copy rules

- Write concise, scannable Glisse/Apple-style reference copy: concise H1 + 1-sentence subtitle → Usage Demos → API Reference (Props / Events / Slots / CSS Variables only when relevant). Declarative, one idea per sentence, no narration of what the demo already shows. Prefer code and tables to prose.
- `description` is one sentence (zh ≤ 24 字 without a trailing 「。」, en ≤ 14 words). At most one sentence under a variant heading; 2–4 one-line Best Practices (omit if obvious); one-clause API descriptions; **0 bullets** (omitted) on simple components or **≤ 3 one-line Overview bullets** on complex components; **0 Technologies sections**. Suite overview pages carry an install snippet and the gallery, nothing else.
- Do not delete contracts: demo references, prop/event/slot rows with their names, types and defaults, links, and code samples survive (code may be trimmed to the essential usage). What goes is repetition, implementation trivia (`## Technologies` / `## 技术实现`), change history, rejected designs, coverage enumerations, authoring chatter ("reviewed against…") and restated headings.
- zh and en stay section-for-section identical (`check-doc-parity.mjs`); zh keeps the Chinese heading names above.
- Frontmatter keys are unchanged (`title`, `description`, `category`, `status`, `since`, `tags`, `syncStatus`, `verified`). Quote any `description` containing `: `.

## 5. Sidebar information architecture

Docs are split cleanly across the two static sites (`DocsSidebar.vue`):

- **`apps/tuff-web` (Product, Guide & Developer SDK docs — Worker 1 `tuff-nexus-api`)**:
  - `guide` (`guide/index`, `guide/start`, `guide/features/**`, `guide/scenes/**`, `guide/tips/**`)
  - `dev` (`dev/getting-started/*`, `dev/api/**`, `dev/extensions/**`, `dev/intelligence/**`, `dev/architecture/**`, `dev/tools/**`, `dev/reference/**`, `dev/release/**`)
- **`apps/tuffex-docs` (TuffEx UI Library docs — Worker 2 `tuffex-docs`)**:
  - `concepts` (Design concepts manual: geometry, surfaces, color, typography, motion, AI)
  - `templates` (Blocks / page-level templates)
  - Component suites: `base`, `pro`, `ai`, `data`, `flow`, `motion`

Order inside each group is fixed by the site's build-time navigation builder (`apps/tuffex-docs/build/tuffex-nav-builder.ts` / `apps/tuff-web/build/tuff-web-nav-builder.ts`) and `DocsSidebar.vue`; pages not listed explicitly fall back to title order.

## 6. Gates

```bash
# Worker 2 — TuffEx component docs (apps/tuffex-docs, dev :3210)
node apps/tuffex-docs/scripts/checks/check-doc-parity.mjs
node apps/tuffex-docs/scripts/checks/check-mdc-fences.mjs
node apps/tuffex-docs/scripts/checks/check-demo-registry.mjs
nice -n 10 pnpm -C apps/tuffex-docs exec vitest run

# Worker 1 — Tuff product/guide/SDK docs & public web (apps/tuff-web, dev :3220)
nice -n 10 pnpm -C apps/tuff-web test

# Worker 1 — Auth/Dashboard/Admin console SPA (apps/nexus-console, dev :3420)
nice -n 10 pnpm -C apps/nexus-console test
```

`check-doc-parity.mjs` enforces 1:1 zh/en pairing and identical heading-depth sequences across `apps/tuffex-docs/content/docs/`, and both `apps/tuffex-docs` and `apps/tuff-web` Vitest suites compile every `.mdc` page to a valid Vue 3 SFC.

## 7. Wrong vs Correct

```markdown
<!-- Wrong: renamed sections, bloated overview, internal CSS/DOM implementation section -->
## Getting started with Button
## How to use it
## API
## Overview (6 bullets repeating props and demo captions)
## Technologies

<!-- Correct (straightforward component): concise Usage → API Reference -->
## Usage
### Best Practices
## API Reference

<!-- Correct (complex interactive/overlay component): optional ≤ 3-bullet Overview -->
## Usage
### Best Practices
## API Reference
## Overview
```
