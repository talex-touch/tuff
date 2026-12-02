# Nexus Docs Page Structure

> The page shape every doc under `apps/nexus/content/docs/` follows, and the sidebar information architecture above it. Adopted 2026-09-25 on the user's instruction to migrate the docs to the reference site's structure (component page = hero → preview/code → short labelled sections; sidebar = Getting Started / Integrations / Components / Blocks / …). Read before writing or restructuring any docs page.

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

Reference site → ours, top to bottom (`DocsSidebar.vue`, `docsSidebar.*` i18n):

| Group | 中文 | Contents |
| --- | --- | --- |
| Getting Started | 开始使用 | `guide/index`, `guide/start`, `dev/getting-started/*` |
| Guide | 使用指南 | `guide/features/**`, `guide/scenes/**`, `guide/tips/**` |
| Integrations | 集成 | `dev/api/**`, `dev/extensions/**`, `dev/intelligence/**` |
| Components | 组件 | the tuffex suites (concepts / base / pro / ai / data / flow) |
| Blocks | 模块 | the templates suite |
| Design | 设计基础 | `foundations`, `theming`, `icons`, `accessibility`, `utils`, `sound` |
| Developer | 开发者 | `dev/architecture/**`, `dev/tools/**`, `dev/reference/**`, `dev/release/**` |

Order inside a group is fixed by `SECTION_ORDER` in `DocsSidebar.vue`; a page that is not listed there falls back to title order.

## 6. Gates

```bash
# Component docs (apps/tuffex-docs)
node apps/tuffex-docs/scripts/checks/check-doc-parity.mjs
node apps/tuffex-docs/scripts/checks/check-mdc-fences.mjs
node apps/tuffex-docs/scripts/checks/check-demo-registry.mjs
pnpm -C apps/tuffex-docs exec vitest run

# Nexus product/guide docs (apps/nexus)
cd apps/nexus
node build/check-doc-translation-parity.mjs && node build/check-mdc-fences.mjs
```

`check-doc-parity.mjs` enforces 1:1 zh/en pairing and identical heading-depth sequences across `apps/tuffex-docs/content/docs/`, and `vitest run` compiles every `.mdc` page to a valid Vue SFC.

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
