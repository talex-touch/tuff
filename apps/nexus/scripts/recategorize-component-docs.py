#!/usr/bin/env python3
"""Rewrite the `category` frontmatter of Tuffex component docs.

The TuffEx docs sidebar (apps/tuffex-docs/app/components/docs/DocsSidebar.vue) groups
component pages purely by this field, so it is the single source of truth for sidebar
structure.

Categories roll up into eight suites via apps/tuffex-docs/app/utils/docs-suites.ts:

- concepts 理念: Foundations (index — doubles as the Concepts overview —, foundations, utils)
- templates 模板: TemplateApp, TemplateContent, TemplateAi, TemplateData
- base 基础组件: BaseSuite, Basic, Form, Layout, Navigation, Data, Feedback, Status
- pro  进阶套件: ProSuite, Advanced, Effects, Primitives
- ai   AI 套件:  AiSuite, AiChat, AiAgent, AiReasoning, AiContext
- data 数据:     DataSuite, Charts, Visualization
- flow 流程:     FlowSuite, Flow
- motion 动效: MotionSuite, MotionButtons, MotionControls, MotionTransitions,
  MotionMorph, MotionText, MotionCards, MotionCarousels, MotionInteraction,
  MotionPhysics, MotionLoaders, MotionCharts

The suite assignment originated in retired task 08-30-docs-suite-split (see the frozen task index);
keep this file, DocsSidebar.vue, docs-suites.ts and build/tuffex-nav-builder.ts in
sync — a doc on disk with no entry here makes this script exit with an error. The tuffex entry
barrels stay base/pro/ai: 'data' and 'flow' are docs-level splits (Visualization
components and the chart family both import from the pro barrel, with the chart
family also behind the @talex-touch/tuffex/charts subpath; the flow family ships
from the ai barrel).

`Foundations`, `BaseSuite`, `ProSuite` and `AiSuite` are special cases: the
sidebar renders their pages as standalone links (suite overview first) rather
than as collapsible groups.

The templates suite has no overview page: its pages are full-page compositions
of other suites' components, not components, and picking its tab lands on the
first template (`entryPath` in DocsSidebar's SUITES).

Chart docs (the @talex-touch/tuffex/charts subpath) live in data / "Charts";
data-suite.mdc is the data suite's overview page.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

# The component docs moved out of Nexus into the TuffEx docs site (#2345).
COMPONENTS_DIR = Path(__file__).resolve().parents[2] / "tuffex-docs" / "content" / "docs" / "components"

# Ordered: group key -> slugs, in the order they should appear inside the group.
TAXONOMY: dict[str, list[str]] = {
    # ── suite: concepts 理念 ─────────────────────────────────────────────
    "Foundations": [
        "index",
        "installation",
        "foundations",
        "theming",
        "icons",
        "accessibility",
        "utils",
        "sound",
        "changelog",
    ],
    # ── suite: templates 模板 ──────────────────────────────────────────────
    # No overview page; the sidebar tab lands on template-shell.
    "TemplateApp": [
        "template-shell",
        "template-launcher",
        "template-settings",
        "template-onboarding",
        "template-workbench",
        "template-account",
    ],
    "TemplateContent": [
        "template-cms",
        "template-gallery",
        "template-inbox",
        "template-files",
        "template-store",
        "template-docs",
        "template-notes",
        "template-showcase",
        "template-search",
    ],
    "TemplateAi": [
        "template-agent-chat",
        "template-ai-answer",
        "template-research",
        "template-voice",
        "template-image-studio",
    ],
    "TemplateData": [
        "template-dashboard",
        "template-automation",
        "template-release",
        "template-experiments",
        "template-kanban",
    ],
    # ── suite: base 基础组件 ──────────────────────────────────────────────
    # Suite overview page: rendered as the suite's first standalone link.
    "BaseSuite": [
        "base-suite",
    ],
    "Basic": [
        "button",
        "icon",
        "avatar",
        "avatar-variants",
        "tag",
        "badge",
        "status-badge",
        "icon-chip",
        "kbd",
        "divider",
        "text",
    ],
    "Form": [
        "form",
        "modal-form",
        "drawer-form",
        "steps-form",
        "input",
        "sensitive-input",
        "textarea",
        "number-input",
        "search-input",
        "tag-input",
        "scrub-field",
        "select",
        "flat-select",
        "search-select",
        "tree-select",
        "cascader",
        "picker",
        "icon-picker",
        "date-picker",
        "radio",
        "flat-radio",
        "checkbox",
        "switch",
        "slider",
        "segmented-slider",
        "rating",
        "file-uploader",
        "image-uploader",
    ],
    "Layout": [
        "container",
        "flex",
        "grid",
        "grid-layout",
        "stack",
        "splitter",
        "scroll",
        "collapse",
        "card",
        "card-item",
        "group-block",
    ],
    "Navigation": [
        "tabs",
        "tab-bar",
        "nav-bar",
        "sidebar-nav",
        "breadcrumb",
        "steps",
        "pagination",
        "dropdown-menu",
        "flat-dropdown",
        "context-menu",
    ],
    "Data": [
        "data-table",
        "descriptions",
        "tree",
        "sortable-list",
        "timeline",
        "transfer",
        "stat-card",
        "cell-link",
        "dot-indicator",
        "filter-chips",
        "markdown-view",
        "image-gallery",
        "image-preview",
    ],
    "Feedback": [
        "dialog",
        "modal",
        "drawer",
        "popover",
        "tooltip",
        "toast",
        "toast-panel",
        "alert",
        "status-hint",
        "progress",
        "progress-bar",
        "spinner",
        "loading-overlay",
        "selection-actions",
    ],
    "Status": [
        "empty",
        "empty-state",
        "no-data",
        "no-selection",
        "search-empty",
        "error-state",
        "offline-state",
        "permission-state",
        "guide-state",
        "blank-slate",
        "loading-state",
        "skeleton",
        "layout-skeleton",
    ],
    # ── suite: pro 进阶套件 ──────────────────────────────────────────────
    # Suite overview page: rendered as the suite's first standalone link.
    "ProSuite": [
        "pro-suite",
    ],
    "Advanced": [
        "command-palette",
        "search-panel",
        "markdown-editor",
        "code-editor",
        "terminal",
        "virtual-list",
        "device-mockup",
        "version-capsule",
    ],
    "Effects": [
        "glass-surface",
        "touch-surface",
        "gradient-border",
        "outline-border",
        "border-beam",
        "prism-glow",
        "corner-overlay",
        "gradual-blur",
        "edge-fade-mask",
        "glow-text",
        "neon-text",
        "flow-light",
        "image-generation",
        "metal-fx",
        "voice-beam",
    ],
    # Infrastructure that other components are built on; rarely used directly.
    "Primitives": [
        "base-surface",
        "base-anchor",
        "floating",
        "auto-sizer",
        "resize-box",
    ],
    # ── suite: ai AI 套件 ────────────────────────────────────────────────
    "AiSuite": [
        "ai-suite",
    ],
    "AiChat": [
        "chat",
        "chat-composer",
        "prompt-bar",
        "attachment-tray",
        "mode-chip",
        "message-actions",
        "suggestion-chips",
        "choice-card",
        "typing-indicator",
        "conversation-stream",
        "voice-clip",
    ],
    "AiAgent": [
        "agents",
        "agent-trace",
        "agent-screen",
        "task-rows",
        "tool-call-card",
        "tool-chips",
        "tool-confirmation",
        "approval-card",
        "working-indicator",
        "bot-avatar",
        "miko",
    ],
    "AiReasoning": [
        "ai-elements",
        "chain-of-thought",
        "reasoning-disclosure",
        "thinking-orb",
        "matrix-loader",
        "stream-element",
        "stream-text",
        "stream-markdown",
        "code-stream",
        "inline-citation",
        "sources",
    ],
    "AiContext": [
        "context-cards",
        "context-indicator",
        "insight-cards",
        "recommendation-card",
        "fine-tune-card",
    ],
    # ── suite: data 数据 ─────────────────────────────────────────────────
    # Suite overview page: rendered as the suite's first standalone link. The
    # Charts group below documents the @talex-touch/tuffex/charts
    # subpath (kumo).
    "DataSuite": [
        "data-suite",
    ],
    "Charts": [
        "charts",
        "chart-colors",
        "echart-charts",
        "timeseries-chart",
        "learning-curve",
        "maps",
        "mono-chart",
        "sankey-chart",
        "custom-chart",
    ],
    "Visualization": [
        "spark-chart",
        "metric-card",
        "allocation-bar",
        "diff-table",
        "signal-meter",
    ],
    "FlowSuite": [
        "flow-suite",
    ],
    "Flow": [
        "flowchart",
    ],
    # ── suite: motion 动效 ────────────────────────────────────────────────
    "MotionSuite": [
        "motion-suite",
    ],
    "MotionButtons": [
        "motion-button",
    ],
    "MotionControls": [
        "motion-control",
        "motion-form",
    ],
    "MotionTransitions": [
        "motion-transition",
        "distortion-wave",
        "transition",
        "stagger",
        "flip-overlay",
        "fold-page",
    ],
    "MotionMorph": [
        "morph",
        "icon-morph",
        "liquid",
        "fusion",
        "fusion-surface",
    ],
    "MotionText": [
        "motion-text",
        "text-morph",
        "text-transformer",
        "keyframe-stroke-text",
        "tuff-logo-stroke",
    ],
    "MotionCards": [
        "card-spread",
    ],
    "MotionCarousels": [
        "carousel-3d",
        "flip-book",
    ],
    "MotionInteraction": [
        "motion",
        "motion-dock",
        "pixel-field",
        "voice-ring",
    ],
    "MotionPhysics": [
        "physics-motion",
    ],
    "MotionLoaders": [
        "motion-loader",
    ],
    "MotionCharts": [
        "data-mosaic",
        "dither-chart",
        "motion-metric",
    ],
}

# Pages that are not categorised component entries. `index` is not one of them:
# it doubles as the Concepts suite overview and carries `category: Foundations`.
EXCLUDED_SLUGS: set[str] = set()

CATEGORY_RE = re.compile(r"^category:[ \t]*.*$", re.MULTILINE)
TITLE_RE = re.compile(r"^title:[ \t]*.*$", re.MULTILINE)


def build_slug_map() -> dict[str, str]:
    slug_to_category: dict[str, str] = {}
    for category, slugs in TAXONOMY.items():
        for slug in slugs:
            if slug in slug_to_category:
                raise SystemExit(
                    f"duplicate slug {slug!r}: in both {slug_to_category[slug]!r} and {category!r}"
                )
            slug_to_category[slug] = category
    return slug_to_category


def discover_slugs() -> set[str]:
    return {
        path.name.removesuffix(".zh.mdc").removesuffix(".en.mdc")
        for path in COMPONENTS_DIR.glob("*.mdc")
    }


def set_category(text: str, category: str) -> str:
    if CATEGORY_RE.search(text):
        return CATEGORY_RE.sub(f"category: {category}", text, count=1)
    # No category line yet: insert right after the title line inside frontmatter.
    match = TITLE_RE.search(text)
    if not match:
        raise SystemExit("cannot insert category: no title line found")
    return f"{text[: match.end()]}\ncategory: {category}{text[match.end() :]}"


def main() -> int:
    apply = "--apply" in sys.argv

    slug_to_category = build_slug_map()
    on_disk = discover_slugs()
    expected = set(slug_to_category) | EXCLUDED_SLUGS

    missing = sorted(on_disk - expected)
    extra = sorted(expected - on_disk)
    if missing:
        raise SystemExit(f"{len(missing)} doc(s) have no taxonomy entry: {missing}")
    if extra:
        raise SystemExit(f"{len(extra)} taxonomy entrie(s) have no doc: {extra}")

    changed = 0
    for slug, category in sorted(slug_to_category.items()):
        for locale in ("zh", "en"):
            path = COMPONENTS_DIR / f"{slug}.{locale}.mdc"
            if not path.exists():
                raise SystemExit(f"missing locale file: {path}")
            original = path.read_text(encoding="utf-8")
            updated = set_category(original, category)
            if updated == original:
                continue
            changed += 1
            if apply:
                path.write_text(updated, encoding="utf-8")

    verb = "updated" if apply else "would update"
    print(
        f"{len(slug_to_category)} components across {len(TAXONOMY)} categories; "
        f"{verb} {changed} file(s)"
    )
    if not apply:
        print("dry run — pass --apply to write")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
