import type { FormEvent, ReactNode } from 'react'
import { useId, useState } from 'react'
import { cn } from '../../../utils/cn'
import { TxButton } from '../../TxButton'
import { TxInput } from '../../TxInput'
import { TxSlider } from '../../TxSlider'
import { MetricGauge, MetricGroup, MetricMatrix, MetricPlot, MetricReadouts, MetricSegments, MetricValue } from './primitives'
import { ratio, toneColor, useMetricContext } from './types'

export function InfrastructureMetrics({ kind }: { kind: string }) {
  const ctx = useMetricContext()
  const { data, labels } = ctx
  const rawId = useId()
  const patternId = `bandwidth-pattern-${rawId.replace(/[^\w-]/g, '-')}`

  const bandwidth = data.groups?.find(group => group.id === 'bandwidth')
  const breakdown = bandwidth?.metrics ?? data.metrics ?? []
  const breakdownSum = breakdown.reduce((sum, item) => sum + (typeof item.value === 'number' ? item.value : 0), 0)
  const total = data.target ?? breakdownSum

  if (kind === 'cacheable-bandwidth-cost' || kind === 'cache-stats-card') {
    return (
      <div className="tx-mm-stack">
        {kind === 'cache-stats-card' && <MetricReadouts items={data.metrics} />}
        <MetricValue value={data.value ?? bandwidth?.value} unit={data.unit ?? bandwidth?.unit} target={data.target} />
        <div
          className="tx-mm-allocation"
          role="img"
          aria-label={breakdown.map(item => `${item.label}: ${ctx.format(item.value, item.unit)}`).join(', ')}
        >
          {breakdown.map((item, i) => (
            <span
              key={item.id}
              style={{
                flex: typeof item.value === 'number' ? Math.max(0, item.value) : 0,
                background: toneColor(item.tone, i),
              }}
              title={`${item.label}: ${ctx.format(item.value, item.unit)}`}
            />
          ))}
          {total > breakdownSum && (
            <span className="tx-mm-allocation__remaining" style={{ flex: total - breakdownSum }}>
              <svg aria-hidden="true">
                <defs>
                  <pattern id={patternId} width="6" height="6" patternUnits="userSpaceOnUse">
                    <line x1="1" y1="0" x2="1" y2="6" stroke="currentColor" strokeWidth="2" />
                  </pattern>
                </defs>
                <rect width="100%" height="100%" fill={`url(#${patternId})`} />
              </svg>
            </span>
          )}
        </div>
        <MetricReadouts items={breakdown} compact />
      </div>
    )
  }

  if (kind === 'network-telemetry-matrix' || kind === 'network-telemetry') {
    return (
      <div className="tx-mm-stack">
        <div className="tx-mm-actions">
          <TxButton size="sm" disabled={ctx.disabled} onClick={() => ctx.action('share')}>{labels.share}</TxButton>
          <TxButton size="sm" disabled={ctx.disabled} onClick={() => ctx.action('more')}>{labels.more}</TxButton>
        </div>
        <MetricReadouts items={data.metrics} />
        {(data.groups ?? []).map(group => (
          <section key={group.id} className="tx-mm-section">
            <div className="tx-mm-section__heading">
              <h3>{group.label}</h3>
              <span>{ctx.format(group.value, group.unit)}</span>
            </div>
            <MetricMatrix cells={group.cells} columns={group.columns ?? 32} />
          </section>
        ))}
      </div>
    )
  }

  if (kind === 'progress-indicator-piano' || kind === 'progress-indicator') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={ctx.value} target={data.target} unit={data.unit} previous={data.previous} />
        <MetricSegments value={ctx.value} target={data.target} count={kind === 'progress-indicator' ? 36 : 28} />
        <TxSlider
          value={ctx.value ?? data.min ?? 0}
          min={data.min ?? 0}
          max={data.target ?? 100}
          ariaLabel={labels.current}
          disabled={ctx.disabled}
          showTooltip={false}
          onChange={v => ctx.setValue(v)}
        />
      </div>
    )
  }

  if (kind === 'server-performance-step-bars' || kind === 'server-performance') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} previous={data.previous} />
        <MetricPlot series={data.series} mode="step" />
      </div>
    )
  }

  if (kind === 'budget') {
    return (
      <div className="tx-mm-stack">
        <div className="tx-mm-section__heading">
          <span>
            {labels.current}
            {' '}
            {ctx.format(data.value, data.unit)}
          </span>
          <span>
            {labels.target}
            {' '}
            {ctx.format(data.target, data.unit)}
          </span>
        </div>
        <MetricSegments value={data.value} target={data.target} count={64} rows={3} mode="budget" />
        <TxButton disabled={ctx.disabled} onClick={() => ctx.action('details')}>{labels.details}</TxButton>
      </div>
    )
  }

  if (kind === 'growth') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} previous={data.previous} />
        <MetricPlot series={data.series} mode="pixel" height={220} />
      </div>
    )
  }

  if (kind === 'prompts-card') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} previous={data.previous} />
        <MetricSegments value={data.value} target={data.target} count={30} mode="quota" />
      </div>
    )
  }

  if (kind === 'real-time-alerts') {
    const activeThreshold = ctx.value ?? data.threshold ?? 0
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} target={data.target} />
        <label className="tx-mm-field">
          {labels.threshold}
          {' '}
          {ctx.format(ctx.value ?? data.threshold, data.unit)}
          <TxSlider
            value={activeThreshold}
            min={0}
            max={data.target ?? 100}
            ariaLabel={labels.threshold}
            disabled={ctx.disabled}
            showTooltip={false}
            onChange={v => ctx.setValue(v)}
          />
        </label>
        <MetricPlot series={data.series} mode="striped" threshold={ctx.value ?? data.threshold} />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }

  return (
    <div className="tx-mm-stack">
      <div className="tx-mm-columns">
        {(data.groups ?? []).map(group => (
          <section key={group.id} className="tx-mm-section">
            <h3>{group.label}</h3>
            <MetricValue value={group.value} unit={group.unit} />
            <MetricReadouts items={group.metrics} compact />
            <MetricPlot series={group.series} mode="line" threshold={data.threshold} height={100} />
          </section>
        ))}
      </div>
      <section className="tx-mm-section">
        <MetricReadouts items={data.metrics} compact />
        {(data.metrics ?? []).map(item => (
          <div key={item.id} className="tx-mm-error-line">
            <span>{item.label}</span>
            {typeof item.value === 'number' && (
              <progress value={item.value} max={item.target ?? 100} aria-label={item.label} />
            )}
          </div>
        ))}
      </section>
      <TxButton disabled={ctx.disabled} onClick={() => ctx.action('details')}>{labels.details}</TxButton>
    </div>
  )
}

export function FinanceMetrics({ kind }: { kind: string }) {
  const ctx = useMetricContext()
  const { data, labels } = ctx
  const [asset, setAsset] = useState('')

  const assets = data.groups?.find(group => group.id === 'assets')
  const selectedAssets = (assets?.metrics ?? []).filter(item => !asset || item.id === asset)
  const stock = data.series?.[0]?.points ?? []
  const stockEnd = data.value ?? stock[stock.length - 1]?.value
  const stockStart = data.previous ?? stock[0]?.value

  if (kind === 'overview-bar-scrubber-card' || kind === 'overview-chart') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} target={data.target} unit={data.unit} previous={data.previous} />
        <MetricPlot series={data.series} mode="striped" height={180} />
      </div>
    )
  }

  if (kind === 'sales-analytics-dual-bars') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} target={data.target} unit={data.unit} />
        <MetricPlot series={data.series} mode="dual" />
      </div>
    )
  }

  if (kind === 'sales-target-segmented-arc') {
    return (
      <div className="tx-mm-stack">
        <MetricReadouts items={data.metrics} compact />
        <MetricGauge value={data.value} target={data.target} items={data.metrics} unit={data.unit} label={data.status} />
      </div>
    )
  }

  if (kind === 'sales-overview-radial-dashboard' || kind === 'sales-overview') {
    return (
      <div className="tx-mm-stack">
        {data.rank && (
          <div className="tx-mm-rank">
            ☆
            {' '}
            {data.rank}
          </div>
        )}
        <MetricGauge
          value={data.value}
          target={data.target}
          count={kind === 'sales-overview' ? 12 : 14}
          unit={data.unit}
          label={data.status}
        />
        <MetricReadouts items={data.metrics} />
        <TxButton disabled={ctx.disabled} onClick={() => ctx.action('more')}>{labels.more}</TxButton>
      </div>
    )
  }

  if (kind === 'credit-score-barcode-meter') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} target={data.max ?? data.target} previous={data.previous} />
        <MetricSegments value={data.value} target={data.max ?? data.target} min={data.min} count={42} mode="barcode" />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }

  if (kind === 'stock-chart-card' || kind === 'mono-stock') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={stockEnd} unit={data.unit} previous={stockStart} />
        <MetricPlot series={data.series} monochrome={kind === 'mono-stock'} height={200} />
      </div>
    )
  }

  if (kind === 'sales-dashboard') {
    return (
      <div className="tx-mm-stack">
        <MetricReadouts items={data.metrics} />
        <div className="tx-mm-columns">
          {(data.groups ?? []).map(original => (
            <MetricGroup key={original.id} group={original}>
              {group => (
                <>
                  <h3>{group.label}</h3>
                  <MetricValue value={group.value} target={group.target} unit={group.unit} />
                  {group.id === 'target'
                    ? (
                        <>
                          <MetricReadouts items={group.metrics} compact />
                          <MetricGauge
                            value={group.value}
                            target={group.target ?? data.target}
                            items={group.metrics}
                            unit={group.unit}
                          />
                        </>
                      )
                    : <MetricPlot series={group.series} mode="dual" height={200} />}
                </>
              )}
            </MetricGroup>
          ))}
        </div>
      </div>
    )
  }

  if (kind === 'credit-score-cards') {
    return (
      <div className="tx-mm-columns">
        <section className="tx-mm-section">
          <MetricGauge value={data.value} target={data.max ?? 850} min={data.min ?? 300} mode="arc" label={data.status} />
          <MetricValue value={data.value} previous={data.previous} />
        </section>
        {(data.groups ?? []).map(original => (
          <MetricGroup key={original.id} group={original}>
            {group => (
              <>
                <h3>{group.label}</h3>
                {group.id === 'report'
                  ? <MetricReadouts items={group.metrics} compact />
                  : group.id === 'utilization'
                    ? (
                        <>
                          <MetricValue value={group.value} target={group.metrics?.[0]?.target} unit={group.unit} />
                          <progress value={group.value} max={group.metrics?.[0]?.target ?? 100} aria-label={group.label} />
                          <MetricReadouts items={group.metrics} compact />
                        </>
                      )
                    : <MetricPlot series={group.series} mode="line" height={140} />}
              </>
            )}
          </MetricGroup>
        ))}
      </div>
    )
  }

  if (kind === 'finance-dashboard') {
    return (
      <div className="tx-mm-stack">
        <div className="tx-mm-columns">
          {(data.groups ?? []).filter(item => item.id !== 'assets').map(original => (
            <MetricGroup key={original.id} group={original} select={original.id === 'credit'}>
              {group => (
                <>
                  <h3>{group.label}</h3>
                  <MetricValue value={group.value} unit={group.unit} />
                  {group.id === 'credit'
                    ? <MetricSegments value={group.value} target={group.target ?? data.max ?? 100} count={42} mode="barcode" />
                    : <MetricPlot series={group.series} mode={group.id === 'expenses' ? 'stacked' : 'pixel'} height={160} />}
                  <MetricReadouts items={group.metrics} compact />
                </>
              )}
            </MetricGroup>
          ))}
        </div>
        {assets && (
          <section className="tx-mm-section">
            <div className="tx-mm-section__heading">
              <h3>{assets.label}</h3>
              <select
                value={asset}
                aria-label={assets.label}
                disabled={ctx.disabled}
                onChange={e => setAsset(e.target.value)}
              >
                <option value="">{labels.all}</option>
                {(assets.metrics ?? []).map(item => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </div>
            <MetricValue
              value={selectedAssets.reduce((sum, item) => sum + (typeof item.value === 'number' ? item.value : 0), 0)}
              unit={assets.unit}
            />
            <MetricReadouts items={selectedAssets} compact />
            <div className="tx-mm-allocation">
              {selectedAssets.map((item, i) => (
                <span
                  key={item.id}
                  style={{
                    flex: typeof item.value === 'number' ? Math.max(0, item.value) : 0,
                    background: toneColor(item.tone, i),
                  }}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    )
  }

  return (
    <div className="tx-mm-stack">
      <div className="tx-mm-section__heading">
        <MetricValue value={data.value} target={data.target} unit={data.unit} />
        <TxButton disabled={ctx.disabled} onClick={() => ctx.action('add')}>+</TxButton>
      </div>
      <progress value={data.value} max={data.target ?? 100} aria-label={labels.current} />
      <MetricReadouts items={data.metrics} compact />
      <MetricPlot series={data.series} mode="bar" height={150} />
    </div>
  )
}

export function AudienceMetrics({ kind }: { kind: string }) {
  const ctx = useMetricContext()
  const { data, labels } = ctx
  const pills = data.series?.[0]?.points ?? []
  const maximum = data.target ?? Math.max(1, ...pills.map(pt => pt.value))
  const channels = data.groups?.find(group => group.id === 'channels')

  if (kind === 'users-growth-pill-progress' || kind === 'growth-calendar') {
    return (
      <div className="tx-mm-columns">
        <section className="tx-mm-stack">
          <div className="tx-mm-profile">
            <span aria-hidden="true">☆</span>
            {data.profiles?.[0] && (
              <span className="tx-mm-avatar" title={data.profiles[0].name}>
                {data.profiles[0].initials ?? data.profiles[0].name.slice(0, 2)}
              </span>
            )}
          </div>
          <MetricValue value={data.value} unit={data.unit} previous={data.previous} />
          <div className="tx-mm-pill-bars">
            {pills.map((point, i) => (
              <button
                key={`${point.label}-${i}`}
                type="button"
                aria-label={`${point.label}: ${ctx.format(point.value)}`}
                aria-pressed={ctx.index === i}
                disabled={ctx.disabled}
                onClick={() => ctx.select(i)}
              >
                <span style={{ width: `${ratio(point.value, maximum) * 100}%` }} />
                <strong>
                  {point.label}
                  {' '}
                  <small>{ctx.format(point.value)}</small>
                </strong>
              </button>
            ))}
          </div>
        </section>
        {kind === 'growth-calendar' && (
          <section className="tx-mm-section">
            <h3>{data.groups?.[0]?.label}</h3>
            {data.weekdays && (
              <div className="tx-mm-calendar-weekdays">
                {data.weekdays.map((weekday, i) => <span key={i}>{weekday}</span>)}
              </div>
            )}
            <MetricMatrix cells={data.cells ?? data.groups?.[0]?.cells} columns={7} calendar />
          </section>
        )}
      </div>
    )
  }

  if (kind === 'mono-heatmap') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} />
        <MetricMatrix cells={data.cells} columns={data.columns ?? 7} monochrome />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }

  if (kind === 'views-hourly-wave-chart') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} previous={data.previous} />
        <MetricPlot series={data.series} average height={180} />
      </div>
    )
  }

  if (kind === 'user-metrics') {
    return (
      <div className="tx-mm-stack">
        <MetricReadouts items={data.metrics} />
        {(data.groups ?? []).map(group => (
          <section key={group.id} className="tx-mm-section">
            <h3>{group.label}</h3>
            <MetricValue value={group.value} unit={group.unit} />
            <MetricPlot series={group.series} average height={190} />
          </section>
        ))}
      </div>
    )
  }

  if (kind === 'users-chart-card') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} previous={data.previous} />
        <MetricPlot series={data.series} height={140} />
        <MetricReadouts items={data.metrics} compact />
        <TxButton disabled={ctx.disabled} onClick={() => ctx.action('details')}>{labels.details}</TxButton>
      </div>
    )
  }

  if (kind === 'visitors-chart-card') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} previous={data.previous} />
        <MetricPlot series={data.series} mode="line" height={220} />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }

  return (
    <div className="tx-mm-stack">
      {channels && (
        <section className="tx-mm-section">
          <h3>{channels.label}</h3>
          <MetricValue value={channels.value} unit={channels.unit} />
          <div className="tx-mm-allocation tx-mm-allocation--tall">
            {(channels.metrics ?? []).map((item, i) => (
              <span
                key={item.id}
                style={{
                  flex: typeof item.value === 'number' ? Math.max(0, item.value) : 0,
                  background: toneColor(item.tone, i),
                }}
                title={`${item.label}: ${ctx.format(item.value, item.unit)}`}
              />
            ))}
          </div>
          <MetricReadouts items={channels.metrics} compact />
        </section>
      )}
      {(data.groups ?? []).filter(item => item.id !== 'channels').map(group => (
        <section key={group.id} className="tx-mm-section">
          <div className="tx-mm-section__heading">
            <h3>{group.label}</h3>
            <TxButton size="sm" disabled={ctx.disabled} onClick={() => ctx.action('details')}>{labels.details}</TxButton>
          </div>
          <MetricValue value={group.value} unit={group.unit} />
          <div className="tx-mm-campaign">
            <MetricPlot series={group.series} height={140} />
            <MetricReadouts items={group.metrics} compact />
          </div>
        </section>
      ))}
    </div>
  )
}

export function MonoMetrics({ kind }: { kind: string }) {
  const ctx = useMetricContext()
  const { data, labels } = ctx
  const timer = data.remaining === undefined
    ? '—'
    : `${Math.floor(Math.max(0, Math.floor(data.remaining)) / 60)}:${String(Math.max(0, Math.floor(data.remaining)) % 60).padStart(2, '0')}`

  if (kind === 'mono-revenue') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} />
        <MetricPlot series={data.series} mode="area" monochrome height={100} />
      </div>
    )
  }
  if (kind === 'mono-credit') {
    return (
      <div className="tx-mm-stack">
        <MetricGauge value={data.value} target={data.max ?? data.target} min={data.min} mode="ring" label={data.status} />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }
  if (kind === 'mono-wallet') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} />
        <MetricReadouts items={data.metrics} />
        <p>{data.description}</p>
      </div>
    )
  }
  if (kind === 'mono-savings') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} target={data.target} unit={data.unit} />
        <progress value={data.value} max={data.target ?? 100} aria-label={data.title} />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }
  if (kind === 'mono-activity-ring') {
    return (
      <div className="tx-mm-stack">
        <MetricGauge value={data.value} target={data.target} items={data.metrics} mode="rings" unit={data.unit} />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }
  if (kind === 'mono-users') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} previous={data.previous} unit={data.unit} />
        <div className="tx-mm-regions">
          {(data.metrics ?? []).map(item => (
            <span key={item.id}>
              {item.label}
              {' '}
              {ctx.format(item.value, item.unit)}
            </span>
          ))}
        </div>
      </div>
    )
  }
  if (kind === 'mono-kfactor') {
    return (
      <div className="tx-mm-stack">
        <MetricGauge value={data.value} target={data.target} mode="ring" unit={data.unit} />
        <p>{data.description}</p>
      </div>
    )
  }
  if (kind === 'mono-latency') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} />
        <MetricReadouts items={data.metrics} compact />
        <MetricPlot series={data.series} mode="line" monochrome height={90} />
      </div>
    )
  }
  if (kind === 'mono-bandwidth') {
    return (
      <div className="tx-mm-stack">
        <MetricGauge value={data.value} target={data.target} mode="arc" unit={data.unit} />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }
  if (kind === 'mono-server') {
    return (
      <div className="tx-mm-stack">
        <div className="tx-mm-columns">
          {(data.metrics ?? []).map(item => (
            <MetricGauge
              key={item.id}
              value={typeof item.value === 'number' ? item.value : undefined}
              target={item.target}
              label={item.label}
              unit={item.unit}
              mode="ring"
            />
          ))}
        </div>
        {(data.groups ?? []).map(group => (
          <MetricReadouts key={group.id} items={group.metrics} compact />
        ))}
      </div>
    )
  }
  if (kind === 'mono-progress') {
    return (
      <div className="tx-mm-stack">
        <MetricGauge value={data.value} target={data.target} mode="ring" unit={data.unit} />
        <ol className="tx-mm-build-steps">
          {(data.steps ?? []).map(step => (
            <li key={step.id}>
              {step.label}
              {' '}
              <span>{step.status}</span>
            </li>
          ))}
        </ol>
      </div>
    )
  }
  if (kind === 'mono-radar') {
    return (
      <div className="tx-mm-stack">
        <MetricGauge value={data.value} target={data.target} mode="arc" label={data.status} />
        <MetricReadouts items={data.metrics} compact />
      </div>
    )
  }
  if (kind === 'mono-timer-arc') {
    return (
      <div className="tx-mm-stack">
        <MetricGauge
          value={data.total !== undefined && data.remaining !== undefined ? data.total - data.remaining : undefined}
          target={data.total}
          mode="ring"
          label={timer}
        />
        <MetricValue value={timer} />
        <TxButton disabled={ctx.disabled} onClick={() => ctx.setRunning(!ctx.running)}>
          {ctx.running ? labels.pause : labels.start}
        </TxButton>
      </div>
    )
  }
  return (
    <div className="tx-mm-stack">
      <MetricGauge value={data.value} target={data.target} items={data.metrics} mode="rings" unit={data.unit} />
      <MetricReadouts items={data.metrics} compact />
    </div>
  )
}

export function PersonalMetrics({ kind, preview }: { kind: string, preview?: ReactNode }) {
  const ctx = useMetricContext()
  const { data, labels } = ctx
  const timer = data.remaining === undefined
    ? '—'
    : `${Math.floor(Math.max(0, Math.floor(data.remaining)) / 60)}:${String(Math.max(0, Math.floor(data.remaining)) % 60).padStart(2, '0')}`
  const noise = data.groups?.length
    ? data.groups
    : [{ id: 'noise', label: data.title ?? '', value: ctx.value, unit: data.unit }]

  const setLow = (val: number) => ctx.setRange([Math.min(val, ctx.range[1]), ctx.range[1]])
  const setHigh = (val: number) => ctx.setRange([ctx.range[0], Math.max(val, ctx.range[0])])

  if (kind === 'timer-preparation-segmented' || kind === 'timer-card') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={timer} />
        <span>{labels.remaining}</span>
        <output className="tx-mm-step-label">
          {data.steps?.[ctx.index]?.label}
          {' '}
          <span>{data.steps?.[ctx.index]?.status}</span>
        </output>
        <div className="tx-mm-timer-steps">
          {(data.steps ?? []).map((step, i) => (
            <button
              key={step.id}
              type="button"
              style={{ flex: Math.max(0, step.value) }}
              aria-pressed={i === ctx.index}
              disabled={ctx.disabled}
              onClick={() => ctx.select(i, step.id)}
            >
              {step.label}
            </button>
          ))}
        </div>
        {data.remaining !== undefined && data.total !== undefined && (
          <progress value={data.total - data.remaining} max={data.total} aria-label={data.title} />
        )}
        <TxButton disabled={ctx.disabled} onClick={() => ctx.setRunning(!ctx.running)}>
          {ctx.running ? labels.pause : labels.start}
        </TxButton>
      </div>
    )
  }

  if (kind === 'noise-decibel-level' || kind === 'noise-cards') {
    return (
      <div className="tx-mm-stack">
        <div className="tx-mm-columns">
          {noise.map(group => (
            <section key={group.id} className="tx-mm-section">
              <div className="tx-mm-section__heading">
                <h3>{group.label}</h3>
                <div
                  className="tx-mm-signal"
                  style={{
                    color: toneColor(
                      group.value !== undefined && group.value > (data.threshold ?? ctx.range[1]) ? 'warning' : 'success',
                    ),
                  }}
                  aria-hidden="true"
                >
                  <span />
                  <span />
                  <span />
                </div>
              </div>
              <MetricValue value={group.value} unit={group.unit} />
              <div className="tx-mm-noise-pills">
                <span>
                  {labels.low}
                  {' '}
                  {ctx.format(ctx.range[0])}
                </span>
                <span>
                  {labels.high}
                  {' '}
                  {ctx.format(ctx.range[1])}
                </span>
              </div>
            </section>
          ))}
        </div>
        <label className="tx-mm-field">
          {labels.minimum}
          <TxSlider
            value={ctx.range[0]}
            min={data.min ?? 0}
            max={Math.min(data.max ?? 120, ctx.range[1])}
            ariaLabel={labels.minimum}
            disabled={ctx.disabled}
            showTooltip={false}
            onChange={setLow}
          />
        </label>
        <label className="tx-mm-field">
          {labels.maximum}
          <TxSlider
            value={ctx.range[1]}
            min={Math.max(data.min ?? 0, ctx.range[0])}
            max={data.max ?? 120}
            ariaLabel={labels.maximum}
            disabled={ctx.disabled}
            showTooltip={false}
            onChange={setHigh}
          />
        </label>
        {kind === 'noise-decibel-level' && (
          <label className="tx-mm-field">
            {labels.current}
            <TxSlider
              value={ctx.value ?? 0}
              min={data.min ?? 0}
              max={data.max ?? 120}
              ariaLabel={labels.current}
              disabled={ctx.disabled}
              showTooltip={false}
              onChange={v => ctx.setValue(v)}
            />
          </label>
        )}
      </div>
    )
  }

  if (kind === 'running-stats-card') {
    return (
      <div className="tx-mm-stack">
        <MetricValue value={data.value} unit={data.unit} />
        <MetricReadouts items={data.metrics} compact />
        <MetricPlot series={data.series} mode="bar" height={160} />
      </div>
    )
  }

  if (kind === 'course-progress-card') {
    return (
      <div className="tx-mm-stack">
        <div className="tx-mm-section__heading">
          <MetricGauge value={data.value} target={data.target} mode="ring" unit={data.unit} />
          <TxButton disabled={ctx.disabled} onClick={() => ctx.action('resume')}>{labels.resume}</TxButton>
          <TxButton size="sm" disabled={ctx.disabled} onClick={() => ctx.action('all')}>{labels.all}</TxButton>
        </div>
        {(data.groups ?? []).map(group => (
          <section key={group.id} className="tx-mm-section">
            <div className="tx-mm-section__heading">
              <h3>{group.label}</h3>
              <TxButton size="sm" disabled={ctx.disabled} onClick={() => ctx.action('details')}>{labels.details}</TxButton>
            </div>
            <MetricValue value={group.value} unit={group.unit} />
            <div className="tx-mm-profile">
              {(data.profiles ?? []).map(profile => (
                <span key={profile.id} className="tx-mm-avatar" title={profile.name}>
                  {profile.initials ?? profile.name.slice(0, 2)}
                </span>
              ))}
            </div>
            <MetricReadouts items={group.metrics} compact />
            <MetricPlot series={group.series} mode="bar" height={100} />
          </section>
        ))}
      </div>
    )
  }

  if (kind === 'health-cards') {
    return (
      <div className="tx-mm-columns">
        {(data.groups ?? []).map(group => (
          <section key={group.id} className="tx-mm-section">
            <h3>{group.label}</h3>
            <MetricValue value={group.value} unit={group.unit} />
            <MetricReadouts items={group.metrics} compact />
            {group.id === 'goals' || group.id === 'hydration'
              ? (
                  <div className="tx-mm-day-rings">
                    {(group.series?.[0]?.points ?? []).map(point => (
                      <div key={point.label}>
                        <MetricGauge value={point.value} target={group.metrics?.[0]?.target ?? 100} mode="ring" />
                        <span>{point.label}</span>
                      </div>
                    ))}
                  </div>
                )
              : group.id === 'period'
                ? (
                    <div className="tx-mm-day-dots">
                      {(group.cells ?? []).map(cell => (
                        <span key={cell.id}>
                          <i className={cn(cell.value > 0 && 'is-filled')} />
                          {cell.label}
                        </span>
                      ))}
                    </div>
                  )
                : group.id === 'sleep'
                  ? (
                      <div className="tx-mm-sleep">
                        {(group.series?.[0]?.points ?? []).map((point, i) => (
                          <span
                            key={`${point.label}-${i}`}
                            style={{
                              flex: Math.max(0, point.value),
                              height: `${point.level ?? 100}%`,
                              background: toneColor(undefined, i),
                            }}
                            title={`${point.label}: ${ctx.format(point.value, group.unit)}`}
                          />
                        ))}
                      </div>
                    )
                  : group.id === 'target'
                    ? (
                        <>
                          <progress value={group.value} max={group.metrics?.[0]?.target ?? 100} aria-label={group.label} />
                          <p>{group.metrics?.[0]?.description}</p>
                        </>
                      )
                    : (
                        <MetricPlot series={group.series} mode={group.id === 'heart' ? 'signal' : 'area'} height={110} />
                      )}
          </section>
        ))}
      </div>
    )
  }

  if (kind === 'status-cards') {
    return (
      <div className="tx-mm-columns">
        {(data.profiles ?? []).map(profile => (
          <section key={profile.id} className="tx-mm-section tx-mm-status">
            <div className="tx-mm-profile">
              <span className="tx-mm-avatar">{profile.initials ?? profile.name.slice(0, 2)}</span>
              <div>
                <h3>{profile.name}</h3>
                <p>{profile.status}</p>
              </div>
              {profile.value !== undefined && <span className="tx-mm-badge">{profile.value}</span>}
            </div>
            {profile.detail && <p>{profile.detail}</p>}
            {profile.segments && (
              <div className="tx-mm-sleep">
                {profile.segments.map((point, i) => (
                  <span
                    key={`${point.label}-${i}`}
                    style={{ flex: Math.max(0, point.value), background: toneColor(undefined, i) }}
                    title={`${point.label}: ${ctx.format(point.value)}`}
                  />
                ))}
              </div>
            )}
            {profile.flight && (
              <section className="tx-mm-flight">
                <strong>{profile.flight.label}</strong>
                <div className="tx-mm-section__heading">
                  <span>{profile.flight.from}</span>
                  <progress value={profile.flight.progress} max={100} aria-label={profile.flight.label} />
                  <span>{profile.flight.to}</span>
                </div>
                <div className="tx-mm-section__heading">
                  <span>{profile.flight.departure}</span>
                  <span>{profile.flight.arrival}</span>
                </div>
              </section>
            )}
          </section>
        ))}
      </div>
    )
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    ctx.send()
  }

  return (
    <div className="tx-mm-stack">
      <section className="tx-mm-feedback-preview">
        {preview ?? (
          <>
            <p>{data.description}</p>
            <MetricReadouts items={data.metrics} compact />
          </>
        )}
      </section>
      <form className="tx-mm-feedback-form" onSubmit={handleSubmit}>
        <TxInput
          value={ctx.message}
          placeholder={labels.message}
          aria-label={labels.message}
          disabled={ctx.disabled}
          onChange={val => ctx.setMessage(String(val))}
        />
        <TxButton nativeType="submit" disabled={ctx.disabled || !ctx.message.trim()}>
          {labels.send}
        </TxButton>
      </form>
      <ol className="tx-mm-messages">
        {(data.messages ?? []).map(msg => (
          <li key={msg.id}>
            <div className="tx-mm-section__heading">
              <strong>{msg.author}</strong>
              {msg.time && <time>{msg.time}</time>}
            </div>
            <p>{msg.text}</p>
          </li>
        ))}
      </ol>
    </div>
  )
}
