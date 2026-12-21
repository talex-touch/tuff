import type { BenchmarkReport, HarnessSummary } from './types'
import { formatMs, formatMultiplier, formatPercent, formatUsd } from './compare'

/**
 * A self-contained HTML report: inline CSS, two inline-SVG Pareto scatter plots
 * (pass@1 vs cost per pass, pass@1 vs median wall clock), a sortable metrics table and the
 * per-task matrix. No external scripts, fonts, stylesheets or CDNs — it opens offline and can be
 * attached to a PR as one file. Every string from the report is HTML-escaped.
 */

export function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#db2777']

interface ChartPoint {
  id: string
  x: number
  y: number
  frontier: boolean
  color: string
}

interface ChartSpec {
  title: string
  xLabel: string
  formatX: (value: number) => string
  points: ChartPoint[]
  excluded: string[]
}

function niceMax(value: number): number {
  if (value <= 0)
    return 1
  const magnitude = 10 ** Math.floor(Math.log10(value))
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * magnitude >= value)
      return step * magnitude
  }
  return 10 * magnitude
}

export function renderScatterSvg(spec: ChartSpec): string {
  const width = 560
  const height = 340
  const margin = { top: 36, right: 24, bottom: 52, left: 60 }
  const plotW = width - margin.left - margin.right
  const plotH = height - margin.top - margin.bottom
  const xMax = niceMax(Math.max(0, ...spec.points.map(point => point.x)) * 1.1)
  const sx = (x: number): number => margin.left + (x / xMax) * plotW
  const sy = (y: number): number => margin.top + (1 - y) * plotH
  const parts: string[] = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeHtml(spec.title)}">`,
  )
  parts.push(`<title>${escapeHtml(spec.title)}</title>`)
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`)
  parts.push(
    `<text x="${margin.left}" y="22" font-size="14" font-weight="600" fill="#111827">${escapeHtml(spec.title)}</text>`,
  )
  for (let index = 0; index <= 5; index++) {
    const yValue = index / 5
    const y = sy(yValue)
    parts.push(`<line x1="${margin.left}" x2="${margin.left + plotW}" y1="${y}" y2="${y}" stroke="#e5e7eb"/>`)
    parts.push(
      `<text x="${margin.left - 8}" y="${y + 4}" font-size="11" text-anchor="end" fill="#6b7280">${Math.round(yValue * 100)}%</text>`,
    )
    const xValue = (xMax * index) / 5
    const x = sx(xValue)
    parts.push(`<line x1="${x}" x2="${x}" y1="${margin.top}" y2="${margin.top + plotH}" stroke="#f3f4f6"/>`)
    parts.push(
      `<text x="${x}" y="${margin.top + plotH + 16}" font-size="11" text-anchor="middle" fill="#6b7280">${escapeHtml(spec.formatX(xValue))}</text>`,
    )
  }
  parts.push(
    `<rect x="${margin.left}" y="${margin.top}" width="${plotW}" height="${plotH}" fill="none" stroke="#9ca3af"/>`,
  )
  parts.push(
    `<text x="${margin.left + plotW / 2}" y="${height - 12}" font-size="12" text-anchor="middle" fill="#374151">${escapeHtml(spec.xLabel)} →  (lower is better)</text>`,
  )
  parts.push(
    `<text transform="translate(16 ${margin.top + plotH / 2}) rotate(-90)" font-size="12" text-anchor="middle" fill="#374151">pass@1 ↑</text>`,
  )
  const frontier = spec.points.filter(point => point.frontier).sort((a, b) => a.x - b.x)
  if (frontier.length > 1) {
    const path = frontier.map((point, index) => `${index ? 'L' : 'M'}${sx(point.x).toFixed(1)},${sy(point.y).toFixed(1)}`).join(' ')
    parts.push(`<path d="${path}" fill="none" stroke="#16a34a" stroke-width="2" stroke-dasharray="6 4"/>`)
  }
  for (const point of spec.points) {
    const cx = sx(point.x).toFixed(1)
    const cy = sy(point.y).toFixed(1)
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="${point.frontier ? 8 : 6}" fill="${point.frontier ? point.color : '#ffffff'}" stroke="${point.color}" stroke-width="2.5"><title>${escapeHtml(point.id)}: ${escapeHtml(spec.formatX(point.x))}, ${Math.round(point.y * 1000) / 10}%${point.frontier ? ' (Pareto-optimal)' : ' (dominated)'}</title></circle>`,
    )
    parts.push(
      `<text x="${Number(cx) + 11}" y="${Number(cy) - 9}" font-size="11" fill="${point.color}">${escapeHtml(point.id)}${point.frontier ? ' ★' : ''}</text>`,
    )
  }
  parts.push('</svg>')
  const excluded = spec.excluded.length
    ? `<p class="note">Not plotted (no passes or unknown cost): ${spec.excluded.map(escapeHtml).join(', ')}</p>`
    : ''
  return `<figure>${parts.join('')}${excluded}</figure>`
}

function chartSpecs(report: BenchmarkReport): ChartSpec[] {
  const colorOf = new Map(report.summaries.map((s, index) => [s.harnessId, PALETTE[index % PALETTE.length]!]))
  const costPoints: ChartPoint[] = []
  const costExcluded: string[] = []
  const timePoints: ChartPoint[] = []
  const timeExcluded: string[] = []
  for (const s of report.summaries) {
    const color = colorOf.get(s.harnessId)!
    if (s.passes > 0 && s.costPerPassUsd !== null) {
      costPoints.push({ id: s.harnessId, x: s.costPerPassUsd, y: s.passAt1, frontier: s.paretoOptimal, color })
    }
    else {
      costExcluded.push(s.harnessId)
    }
    if (s.passes > 0) {
      timePoints.push({ id: s.harnessId, x: s.medianWallClockMs, y: s.passAt1, frontier: s.paretoOptimalTime, color })
    }
    else {
      timeExcluded.push(s.harnessId)
    }
  }
  return [
    {
      title: 'Pareto frontier: pass@1 vs cost per pass',
      xLabel: 'Cost per pass (USD)',
      formatX: value => formatUsd(value),
      points: costPoints,
      excluded: costExcluded,
    },
    {
      title: 'Pareto frontier: pass@1 vs median wall clock',
      xLabel: 'Median wall clock per trial',
      formatX: value => formatMs(value),
      points: timePoints,
      excluded: timeExcluded,
    },
  ]
}

function numberAttr(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '' : String(value)
}

function summaryRow(s: HarnessSummary, baselineId: string | null): string {
  const tax = s.harnessId === baselineId ? 'baseline' : formatMultiplier(s.harnessTax?.costMultiplier ?? null)
  const cells: Array<[string, string]> = [
    [s.harnessId, escapeHtml(s.harnessId) + (s.unavailableReason ? ' <span class="badge">unavailable</span>' : '') + (s.simulated ? ' <span class="badge">simulated</span>' : '')],
    [numberAttr(s.passAt1), formatPercent(s.passAt1)],
    [numberAttr(s.passPowK), formatPercent(s.passPowK)],
    [numberAttr(s.costPerPassUsd), formatUsd(s.costPerPassUsd)],
    [numberAttr(s.medianWallClockMs), formatMs(s.medianWallClockMs)],
    [numberAttr(s.medianTtftMs), formatMs(s.medianTtftMs)],
    [numberAttr(s.avgSteps), s.avgSteps.toFixed(1)],
    [numberAttr(s.toolErrorRate), formatPercent(s.toolErrorRate)],
    [numberAttr(s.cacheHitRate), formatPercent(s.cacheHitRate)],
    [numberAttr(s.harnessTax?.costMultiplier ?? null), tax],
    [s.paretoOptimal ? '1' : '0', s.paretoOptimal ? '★' : '·'],
    [s.paretoOptimalTime ? '1' : '0', s.paretoOptimalTime ? '★' : '·'],
  ]
  return `<tr>${cells.map(([sortKey, html]) => `<td data-sort="${escapeHtml(sortKey)}">${html}</td>`).join('')}</tr>`
}

const SORT_SCRIPT = `
(function () {
  var table = document.getElementById('metrics');
  if (!table) return;
  var headers = table.querySelectorAll('th');
  headers.forEach(function (th, column) {
    th.addEventListener('click', function () {
      var body = table.tBodies[0];
      var rows = Array.prototype.slice.call(body.rows);
      var ascending = th.getAttribute('data-dir') !== 'asc';
      headers.forEach(function (other) { other.removeAttribute('data-dir'); });
      th.setAttribute('data-dir', ascending ? 'asc' : 'desc');
      rows.sort(function (a, b) {
        var x = a.cells[column].getAttribute('data-sort');
        var y = b.cells[column].getAttribute('data-sort');
        var nx = parseFloat(x), ny = parseFloat(y);
        var cmp;
        if (x === '' && y === '') cmp = 0;
        else if (x === '') cmp = 1;
        else if (y === '') cmp = -1;
        else if (!isNaN(nx) && !isNaN(ny)) cmp = nx - ny;
        else cmp = x < y ? -1 : x > y ? 1 : 0;
        return ascending ? cmp : -cmp;
      });
      rows.forEach(function (row) { body.appendChild(row); });
    });
  });
})();
`

export function renderHtmlReport(report: BenchmarkReport): string {
  const baseline = report.config.baselineHarnessId
  const charts = chartSpecs(report).map(renderScatterSvg).join('')
  const headers = ['Harness', 'pass@1', 'pass^k', 'Cost/pass', 'Median time', 'Median TTFT', 'Avg steps', 'Tool err', 'Cache hit', 'Harness Tax', 'Pareto (cost)', 'Pareto (time)']
  const rows = report.summaries.map(s => summaryRow(s, baseline)).join('')
  const matrixHead = report.config.harnesses.map(id => `<th>${escapeHtml(id)}</th>`).join('')
  const matrixRows = report.tasks
    .map((task) => {
      const cells = report.config.harnesses
        .map((harnessId) => {
          const cell = report.perTask[task.id]?.[harnessId]
          if (!cell || cell.trials === 0)
            return '<td class="na">—</td>'
          const cls = cell.passes === cell.trials ? 'pass' : cell.passes === 0 ? 'fail' : 'flaky'
          return `<td class="${cls}">${cell.passes}/${cell.trials}</td>`
        })
        .join('')
      return `<tr><td>${escapeHtml(task.id)}</td><td>${escapeHtml(task.category)}</td>${cells}</tr>`
    })
    .join('')
  const simulatedNote = report.summaries.some(s => s.simulated)
    ? '<p class="note">Mock harness traces are simulated by a deterministic cost model; pass/fail is still decided by the real verifier on real sandboxes.</p>'
    : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Harness Benchmark — Pareto report</title>
<style>
  body { font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; margin: 24px; background: #f9fafb; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 28px 0 8px; }
  .meta, .note { color: #6b7280; font-size: 12px; }
  .charts { display: flex; flex-wrap: wrap; gap: 16px; }
  figure { margin: 0; background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px; }
  table { border-collapse: collapse; background: #fff; border: 1px solid #e5e7eb; }
  th, td { padding: 6px 10px; border-bottom: 1px solid #f3f4f6; text-align: right; white-space: nowrap; }
  th:first-child, td:first-child { text-align: left; }
  #metrics th { cursor: pointer; user-select: none; background: #f3f4f6; }
  #metrics th[data-dir="asc"]::after { content: " ▲"; }
  #metrics th[data-dir="desc"]::after { content: " ▼"; }
  .badge { font-size: 10px; padding: 1px 5px; border-radius: 4px; background: #e5e7eb; color: #374151; }
  td.pass { background: #dcfce7; text-align: center; }
  td.fail { background: #fee2e2; text-align: center; }
  td.flaky { background: #fef9c3; text-align: center; }
  td.na { color: #9ca3af; text-align: center; }
</style>
</head>
<body>
<h1>Agent Harness Benchmark</h1>
<p class="meta">${escapeHtml(report.tasks.length)} tasks · ${escapeHtml(report.config.trials)} trials/task · model: ${escapeHtml(report.config.model ?? 'harness default')} · Harness Tax baseline: ${escapeHtml(baseline ?? '—')} · ${escapeHtml(report.generatedAt)} · node ${escapeHtml(report.environment.node)} ${escapeHtml(report.environment.platform)}/${escapeHtml(report.environment.arch)}</p>
${simulatedNote}
<h2>Pareto frontiers</h2>
<div class="charts">${charts}</div>
<p class="note">Filled points with ★ are Pareto-optimal (no other harness is at least as good on both axes and better on one); hollow points are dominated. The dashed line joins the frontier.</p>
<h2>Metrics (click a header to sort)</h2>
<table id="metrics">
<thead><tr>${headers.map(h => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>
<tbody>${rows}</tbody>
</table>
<h2>Per-task matrix (passes / trials)</h2>
<table>
<thead><tr><th>Task</th><th>Category</th>${matrixHead}</tr></thead>
<tbody>${matrixRows}</tbody>
</table>
<script>${SORT_SCRIPT}</script>
</body>
</html>
`
}
