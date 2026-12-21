import type { VNodeChild } from 'vue'
import type { OpenUIContext } from './context'
import { isReactiveAssign } from '@openuidev/lang-core'
import { h } from 'vue'
import OpenUIChart from './OpenUIChart.vue'

export const TUFFEX_CATALOG_COMPONENT_NAMES = [
  'MetricCard',
  'SparkChart',
  'ExtendedChart',
  'MermaidDiagram',
  'ChoiceCard',
  'TaskList',
  'CodeViewer',
  'DateInput',
  'Tabs',
  'Accordion',
] as const

export type TuffexCatalogComponentName = typeof TUFFEX_CATALOG_COMPONENT_NAMES[number]

export const TUFFEX_CATALOG_COMPONENT_SET = new Set<string>(TUFFEX_CATALOG_COMPONENT_NAMES)

interface RenderCatalogHelpers {
  ctx: OpenUIContext
  disabled: boolean
  label: string
  form: string
  fieldUid: string
  localState: { value: unknown }
  renderChild: (child: unknown, path?: string) => VNodeChild
  resolveColor: (value: unknown) => string | undefined
  resolveIcon: (name: unknown, size?: unknown) => VNodeChild
}

interface ParsedMermaidGraph {
  nodes: Array<{ id: string; label: string }>
  edges: Array<{ from: string; to: string; label: string }>
}

export function parseSimpleMermaidGraph(definition: string): ParsedMermaidGraph {
  const nodes: Array<{ id: string; label: string }> = []
  const nodeMap = new Map<string, { id: string; label: string }>()
  const edges: Array<{ from: string; to: string; label: string }> = []

  const addNode = (id: string, lbl?: string): void => {
    const cleanId = id.trim()
    if (!cleanId) return
    const cleanLabel = lbl?.trim() || cleanId
    const existing = nodeMap.get(cleanId)
    if (!existing) {
      const entry = { id: cleanId, label: cleanLabel }
      nodeMap.set(cleanId, entry)
      nodes.push(entry)
    }
    else if (lbl && lbl.trim() && existing.label === existing.id) {
      existing.label = cleanLabel
    }
  }

  const edgeRe = /^([A-Za-z0-9_.]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?\s*(?:-->|-.->|==>|->|---)\s*(?:\|([^|]+)\|\s*)?([A-Za-z0-9_.]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?/
  const seqRe = /^([A-Za-z0-9_.]+)\s*(?:-->>|->>|-->|->)\s*([A-Za-z0-9_.]+)\s*:\s*(.+)$/

  for (const rawLine of definition.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('%%') || /^(?:graph|flowchart|sequenceDiagram|subgraph|end)\b/i.test(line)) {
      continue
    }
    const seqMatch = line.match(seqRe)
    if (seqMatch) {
      addNode(seqMatch[1]!)
      addNode(seqMatch[2]!)
      edges.push({ from: seqMatch[1]!, to: seqMatch[2]!, label: seqMatch[3]!.trim() })
      continue
    }
    const edgeMatch = line.match(edgeRe)
    if (edgeMatch) {
      const fromId = edgeMatch[1]!
      const fromLbl = edgeMatch[2] || edgeMatch[3] || edgeMatch[4]
      const edgeLbl = edgeMatch[5]?.trim() || ''
      const toId = edgeMatch[6]!
      const toLbl = edgeMatch[7] || edgeMatch[8] || edgeMatch[9]
      addNode(fromId, fromLbl)
      addNode(toId, toLbl)
      edges.push({ from: fromId, to: toId, label: edgeLbl })
    }
  }
  return { nodes, edges }
}

function renderSparkSvg(
  rawValues: unknown,
  options: { type?: string; height?: number; strokeColor?: string; label?: string },
): VNodeChild {
  const values = (Array.isArray(rawValues) ? rawValues : [])
    .map(item => Number(item))
    .filter(num => Number.isFinite(num))
  const height = Math.max(24, Math.min(120, Math.round(Number(options.height ?? 36))))
  const width = 180
  if (values.length === 0) {
    return h('span', { class: 'tx-ai-openui__caption' }, 'No data')
  }
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const pad = 4
  const innerW = width - pad * 2
  const innerH = height - pad * 2
  const stroke = options.strokeColor || 'var(--openui-primary)'

  if (options.type === 'bar') {
    const gap = 2
    const barW = Math.max(2, (innerW - gap * Math.max(0, values.length - 1)) / values.length)
    const bars = values.map((val, idx) => {
      const ratio = (val - min) / span
      const barH = Math.max(2, ratio * innerH)
      const x = pad + idx * (barW + gap)
      const y = height - pad - barH
      return h('rect', {
        key: idx,
        x: x.toFixed(1),
        y: y.toFixed(1),
        width: barW.toFixed(1),
        height: barH.toFixed(1),
        rx: '1.5',
        fill: stroke,
      })
    })
    return h('svg', {
      class: 'tx-ai-openui__spark-svg',
      viewBox: `0 0 ${width} ${height}`,
      role: 'img',
      'aria-label': options.label || `Spark bar chart (${values.length} points)`,
    }, bars)
  }

  const coords = values.map((val, idx) => {
    const x = pad + (values.length > 1 ? (idx / (values.length - 1)) * innerW : innerW / 2)
    const y = pad + innerH - ((val - min) / span) * innerH
    return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const
  })
  const points = coords.map(([x, y]) => `${x},${y}`).join(' ')
  const children: VNodeChild[] = []
  if (options.type === 'area' && coords.length > 1) {
    const first = coords[0]!
    const last = coords[coords.length - 1]!
    const areaPoints = `${first[0]},${height - pad} ${points} ${last[0]},${height - pad}`
    children.push(h('polygon', { points: areaPoints, fill: stroke, 'fill-opacity': '0.16' }))
  }
  children.push(h('polyline', {
    points,
    fill: 'none',
    stroke,
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }))
  return h('svg', {
    class: 'tx-ai-openui__spark-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': options.label || `Spark line chart (${values.length} points)`,
  }, children)
}

export function renderTuffexCatalogPrimitive(
  name: TuffexCatalogComponentName,
  p: Record<string, unknown>,
  helpers: RenderCatalogHelpers,
): VNodeChild {
  const { ctx, disabled, label, form, fieldUid, localState, renderChild, resolveColor, resolveIcon } = helpers

  if (name === 'MetricCard') {
    const trend = String(p.trend ?? 'flat')
    const trendTone = trend === 'up' ? 'success' : trend === 'down' ? 'danger' : 'neutral'
    const trendSymbol = trend === 'up' ? '↑' : trend === 'down' ? '↓' : '→'
    const trendLabel = trend === 'up' ? 'Up' : trend === 'down' ? 'Down' : 'Steady'
    const sparkValues = Array.isArray(p.spark) ? p.spark : undefined
    return h('article', {
      class: 'tx-ai-openui__metric-card',
      'aria-label': String(p.label ?? 'Metric'),
    }, [
      h('div', { class: 'tx-ai-openui__metric-head' }, [
        h('span', { class: 'tx-ai-openui__metric-label' }, String(p.label ?? '')),
        p.delta != null && String(p.delta).trim()
          ? h('span', { class: ['tx-ai-openui__metric-delta', `is-trend-${trendTone}`] }, [
              h('span', { 'aria-hidden': true }, trendSymbol),
              h('span', { class: 'tx-ai-openui__sr-only' }, trendLabel),
              ` ${String(p.delta)}`,
            ])
          : null,
      ]),
      h('div', { class: 'tx-ai-openui__metric-value' }, [
        p.prefix ? h('span', { class: 'tx-ai-openui__metric-affix' }, String(p.prefix)) : null,
        String(p.value ?? '—'),
        p.suffix ? h('span', { class: 'tx-ai-openui__metric-affix' }, String(p.suffix)) : null,
      ]),
      sparkValues && sparkValues.length > 1
        ? h('div', { class: 'tx-ai-openui__metric-spark' }, [
            renderSparkSvg(sparkValues, {
              type: 'area',
              height: 32,
              strokeColor: resolveColor(p.color),
              label: `${String(p.label ?? 'Metric')} trend`,
            }),
          ])
        : null,
      p.caption ? h('p', { class: 'tx-ai-openui__caption' }, String(p.caption)) : null,
    ])
  }

  if (name === 'SparkChart') {
    const values = (Array.isArray(p.values) ? p.values : []).map(Number).filter(Number.isFinite)
    const min = values.length ? Math.min(...values) : undefined
    const max = values.length ? Math.max(...values) : undefined
    return h('div', { class: 'tx-ai-openui__spark-card' }, [
      p.label ? h('span', { class: 'tx-ai-openui__label' }, String(p.label)) : null,
      renderSparkSvg(values, {
        type: typeof p.type === 'string' ? p.type : 'line',
        height: typeof p.height === 'number' ? p.height : 40,
        strokeColor: resolveColor(p.color),
        label: typeof p.label === 'string' ? p.label : undefined,
      }),
      p.showMinMax && min !== undefined && max !== undefined
        ? h('div', { class: 'tx-ai-openui__spark-range' }, [
            h('span', `Min ${min.toLocaleString()}`),
            h('span', `Max ${max.toLocaleString()}`),
          ])
        : null,
    ])
  }

  if (name === 'ExtendedChart') {
    return h(OpenUIChart, { spec: p })
  }

  if (name === 'MermaidDiagram') {
    const definition = String(p.definition ?? p.code ?? '')
    const graph = parseSimpleMermaidGraph(definition)
    const title = typeof p.title === 'string' ? p.title : undefined
    if (graph.nodes.length === 0) {
      return h('figure', { class: 'tx-ai-openui__mermaid' }, [
        title ? h('figcaption', { class: 'tx-ai-openui__label' }, title) : null,
        h('pre', { class: 'tx-ai-openui__code' }, [h('code', { 'data-language': 'mermaid' }, definition)]),
      ])
    }
    const cols = Math.min(4, Math.max(1, graph.nodes.length))
    const nodeW = 148
    const nodeH = 44
    const gapX = 48
    const gapY = 44
    const rows = Math.ceil(graph.nodes.length / cols)
    const svgW = Math.max(320, cols * nodeW + (cols - 1) * gapX + 40)
    const svgH = Math.max(110, rows * nodeH + (rows - 1) * gapY + 40)
    const positions = new Map<string, { x: number; y: number }>()
    graph.nodes.forEach((node, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      positions.set(node.id, { x: 20 + col * (nodeW + gapX), y: 20 + row * (nodeH + gapY) })
    })
    const svgNodes: VNodeChild[] = [
      h('defs', [
        h('marker', {
          id: `${fieldUid}-arrow`,
          viewBox: '0 0 10 10',
          refX: '9',
          refY: '5',
          markerWidth: '6',
          markerHeight: '6',
          orient: 'auto-start-reverse',
        }, [h('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: 'var(--openui-primary)' })]),
      ]),
    ]
    graph.edges.forEach((edge, idx) => {
      const src = positions.get(edge.from)
      const dst = positions.get(edge.to)
      if (!src || !dst) return
      const x1 = src.x + nodeW / 2
      const y1 = src.y + nodeH / 2
      const x2 = dst.x + nodeW / 2
      const y2 = dst.y + nodeH / 2
      svgNodes.push(h('line', {
        key: `e-${idx}`,
        x1,
        y1,
        x2,
        y2,
        stroke: 'var(--openui-primary)',
        'stroke-width': '1.6',
        'marker-end': `url(#${fieldUid}-arrow)`,
      }))
      if (edge.label) {
        svgNodes.push(h('text', {
          key: `el-${idx}`,
          x: (x1 + x2) / 2,
          y: (y1 + y2) / 2 - 6,
          'text-anchor': 'middle',
          'font-size': '11',
          fill: 'var(--openui-text-secondary)',
        }, edge.label))
      }
    })
    graph.nodes.forEach((node) => {
      const pos = positions.get(node.id)!
      svgNodes.push(h('g', { key: `n-${node.id}` }, [
        h('rect', {
          x: pos.x,
          y: pos.y,
          width: nodeW,
          height: nodeH,
          rx: '8',
          fill: 'var(--openui-surface-raised)',
          stroke: 'var(--openui-border)',
          'stroke-width': '1.2',
        }),
        h('text', {
          x: pos.x + nodeW / 2,
          y: pos.y + nodeH / 2 + 4,
          'text-anchor': 'middle',
          'font-size': '12',
          fill: 'var(--openui-text-primary)',
        }, node.label),
      ]))
    })
    return h('figure', { class: 'tx-ai-openui__mermaid' }, [
      title ? h('figcaption', { class: 'tx-ai-openui__label' }, title) : null,
      h('svg', {
        class: 'tx-ai-openui__mermaid-svg',
        viewBox: `0 0 ${svgW} ${svgH}`,
        role: 'img',
        'aria-label': title || `Diagram with ${graph.nodes.length} nodes`,
      }, svgNodes),
      p.caption ? h('p', { class: 'tx-ai-openui__caption' }, String(p.caption)) : null,
    ])
  }

  if (name === 'ChoiceCard') {
    const titleText = String(p.title ?? '')
    const selected = Boolean(p.selected)
    const pros = Array.isArray(p.pros) ? p.pros.map(String) : []
    const cons = Array.isArray(p.cons) ? p.cons.map(String) : []
    const isInteractive = Boolean(p.action) || !disabled
    return h('button', {
      type: 'button',
      class: ['tx-ai-openui__choice-card', selected && 'is-selected'],
      disabled,
      'aria-pressed': selected,
      onClick: () => {
        if (!disabled && isInteractive) {
          ctx.trigger(p.action, titleText, form)
        }
      },
    }, [
      h('div', { class: 'tx-ai-openui__choice-card-head' }, [
        h('strong', { class: 'tx-ai-openui__choice-card-title' }, titleText),
        p.badge ? h('span', { class: 'tx-ai-openui__choice-card-badge' }, String(p.badge)) : null,
        selected ? h('span', { class: 'tx-ai-openui__choice-card-selected' }, 'Selected') : null,
      ]),
      p.description ? h('p', { class: 'tx-ai-openui__choice-card-desc' }, String(p.description)) : null,
      pros.length > 0
        ? h('ul', { class: 'tx-ai-openui__choice-card-list is-pros' }, pros.map((item, idx) => h('li', { key: idx }, `+ ${item}`)))
        : null,
      cons.length > 0
        ? h('ul', { class: 'tx-ai-openui__choice-card-list is-cons' }, cons.map((item, idx) => h('li', { key: idx }, `− ${item}`)))
        : null,
    ])
  }

  if (name === 'TaskList') {
    const rawItems = Array.isArray(p.items) ? p.items : []
    const items = rawItems.map((raw, idx) => {
      if (typeof raw === 'string') {
        return { id: String(idx), title: raw, status: 'todo', detail: '', owner: '' }
      }
      const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      return {
        id: String(rec.id ?? idx),
        title: String(rec.title ?? rec.label ?? `Task ${idx + 1}`),
        status: String(rec.status ?? 'todo'),
        detail: typeof rec.detail === 'string' ? rec.detail : '',
        owner: typeof rec.owner === 'string' ? rec.owner : '',
      }
    })
    const statusLabels: Record<string, string> = {
      done: 'Done',
      in_progress: 'In progress',
      blocked: 'Blocked',
      todo: 'To do',
    }
    return h('ul', { class: 'tx-ai-openui__task-list', role: 'list' }, items.map(item =>
      h('li', { key: item.id, class: ['tx-ai-openui__task-row', `is-status-${item.status}`] }, [
        h('span', { class: ['tx-ai-openui__task-status', `is-status-${item.status}`] }, statusLabels[item.status] ?? item.status),
        h('div', { class: 'tx-ai-openui__task-body' }, [
          h('span', { class: 'tx-ai-openui__task-title' }, item.title),
          item.detail ? h('span', { class: 'tx-ai-openui__caption' }, item.detail) : null,
        ]),
        item.owner ? h('span', { class: 'tx-ai-openui__caption' }, item.owner) : null,
      ]),
    ))
  }

  if (name === 'CodeViewer') {
    const code = String(p.code ?? '')
    const language = typeof p.language === 'string' && p.language.trim() ? p.language.trim() : 'text'
    const filename = typeof p.filename === 'string' && p.filename.trim() ? p.filename.trim() : undefined
    const lines = code.split('\n')
    const showLineNumbers = p.showLineNumbers !== false
    return h('div', { class: 'tx-ai-openui__code-viewer' }, [
      h('div', { class: 'tx-ai-openui__code-viewer-bar' }, [
        h('span', { class: 'tx-ai-openui__code-viewer-meta' }, filename ? `${filename} · ${language}` : language),
        h('button', {
          type: 'button',
          class: 'tx-ai-openui__image-btn',
          disabled,
          'aria-label': ctx.labels.value.copyCode ?? 'Copy code',
          onClick: () => {
            if (!disabled) {
              ctx.trigger({ type: 'copy_to_clipboard', params: { text: code } })
            }
          },
        }, [resolveIcon('copy', 'sm'), ctx.labels.value.copyCode ?? 'Copy']),
      ]),
      h('pre', { class: 'tx-ai-openui__code tx-ai-openui__code-viewer-pre' }, [
        h('code', { 'data-language': language }, showLineNumbers
          ? lines.map((line, idx) => h('span', { key: idx, class: 'tx-ai-openui__code-line' }, [
              h('span', { class: 'tx-ai-openui__code-lineno', 'aria-hidden': true }, String(idx + 1)),
              h('span', { class: 'tx-ai-openui__code-text' }, `${line}${idx < lines.length - 1 ? '\n' : ''}`),
            ]))
          : code),
      ]),
    ])
  }

  if (name === 'DateInput') {
    const field = p.value
    const value = isReactiveAssign(field)
      ? ctx.readState(field.target)
      : localState.value === undefined ? field : localState.value
    const update = (next: string): void => {
      if (disabled) return
      if (isReactiveAssign(field)) {
        ctx.writeState(field.target, ctx.evaluate(field.expr, { $value: next }))
      }
      else {
        localState.value = next
      }
    }
    const controlId = `${fieldUid}-date`
    return h('div', { class: 'tx-ai-openui__field' }, [
      p.label ? h('label', { class: 'tx-ai-openui__label', for: controlId }, String(p.label)) : null,
      h('input', {
        id: controlId,
        type: 'date',
        class: 'tx-ai-openui__date-input',
        value: String(value ?? ''),
        min: typeof p.min === 'string' ? p.min : undefined,
        max: typeof p.max === 'string' ? p.max : undefined,
        disabled,
        'aria-label': label,
        onInput: (event: Event) => update((event.target as HTMLInputElement).value),
      }),
    ])
  }

  if (name === 'Tabs') {
    const rawItems = Array.isArray(p.items) ? p.items : []
    const items = rawItems.map((raw, idx) => {
      const rec = (raw && typeof raw === 'object' ? raw : { label: String(raw) }) as Record<string, unknown>
      return {
        id: String(rec.id ?? `tab-${idx}`),
        label: String(rec.label ?? rec.title ?? `Tab ${idx + 1}`),
        content: rec.content,
      }
    })
    const bound = p.value
    const activeId = isReactiveAssign(bound)
      ? String(ctx.readState(bound.target) ?? items[0]?.id ?? '')
      : String(localState.value ?? p.defaultTab ?? items[0]?.id ?? '')
    const selectTab = (tabId: string): void => {
      if (disabled) return
      if (isReactiveAssign(bound)) {
        ctx.writeState(bound.target, ctx.evaluate(bound.expr, { $value: tabId }))
      }
      else {
        localState.value = tabId
      }
    }
    const activeIndex = Math.max(0, items.findIndex(item => item.id === activeId))
    const activeItem = items[activeIndex]
    const childPanels = Array.isArray(p.children) ? p.children : []
    return h('div', { class: 'tx-ai-openui__tabs' }, [
      h('div', {
        class: 'tx-ai-openui__tablist',
        role: 'tablist',
        'aria-label': typeof p.label === 'string' ? p.label : 'Tabs',
      }, items.map((item, idx) =>
        h('button', {
          key: item.id,
          type: 'button',
          role: 'tab',
          id: `${fieldUid}-tab-${item.id}`,
          'aria-controls': `${fieldUid}-panel-${item.id}`,
          'aria-selected': idx === activeIndex,
          tabindex: idx === activeIndex ? 0 : -1,
          class: ['tx-ai-openui__tab', idx === activeIndex && 'is-active'],
          disabled,
          onClick: () => selectTab(item.id),
          onKeydown: (event: KeyboardEvent) => {
            if (items.length <= 1) return
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              selectTab(items[(idx + 1) % items.length]!.id)
            }
            else if (event.key === 'ArrowLeft') {
              event.preventDefault()
              selectTab(items[(idx - 1 + items.length) % items.length]!.id)
            }
          },
        }, item.label),
      )),
      activeItem
        ? h('div', {
            class: 'tx-ai-openui__tabpanel',
            role: 'tabpanel',
            id: `${fieldUid}-panel-${activeItem.id}`,
            'aria-labelledby': `${fieldUid}-tab-${activeItem.id}`,
          }, [
            childPanels[activeIndex] !== undefined
              ? renderChild(childPanels[activeIndex], `children.${activeIndex}`)
              : renderChild(activeItem.content ?? '', `items.${activeIndex}.content`),
          ])
        : null,
    ])
  }

  // Accordion
  const rawSections = Array.isArray(p.items) ? p.items : []
  const sections = rawSections.map((raw, idx) => {
    const rec = (raw && typeof raw === 'object' ? raw : { title: String(raw) }) as Record<string, unknown>
    return {
      id: String(rec.id ?? `sec-${idx}`),
      title: String(rec.title ?? rec.label ?? `Section ${idx + 1}`),
      content: rec.content,
      defaultOpen: Boolean(rec.defaultOpen),
    }
  })
  const allowMultiple = Boolean(p.multiple)
  if (!(localState.value instanceof Set)) {
    const initial = new Set<string>()
    for (const sec of sections) {
      if (sec.defaultOpen) initial.add(sec.id)
    }
    localState.value = initial
  }
  const openSet = localState.value as Set<string>
  const toggleSection = (secId: string): void => {
    if (disabled) return
    const next = new Set<string>(allowMultiple ? openSet : [])
    if (openSet.has(secId)) {
      next.delete(secId)
    }
    else {
      next.add(secId)
    }
    localState.value = next
  }

  return h('div', { class: 'tx-ai-openui__accordion' }, sections.map((sec, idx) => {
    const isOpen = openSet.has(sec.id)
    return h('div', { key: sec.id, class: ['tx-ai-openui__accordion-item', isOpen && 'is-open'] }, [
      h('button', {
        type: 'button',
        class: 'tx-ai-openui__accordion-trigger',
        'aria-expanded': isOpen,
        'aria-controls': `${fieldUid}-acc-${sec.id}`,
        disabled,
        onClick: () => toggleSection(sec.id),
      }, [
        h('span', { class: 'tx-ai-openui__accordion-title' }, sec.title),
        h('span', { class: 'tx-ai-openui__accordion-chevron', 'aria-hidden': true }, isOpen ? '−' : '+'),
      ]),
      isOpen
        ? h('div', {
            id: `${fieldUid}-acc-${sec.id}`,
            class: 'tx-ai-openui__accordion-body',
          }, [renderChild(sec.content ?? '', `items.${idx}.content`)])
        : null,
    ])
  }))
}
