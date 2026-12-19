// @vitest-environment jsdom
import type {
  LauncherWidgetCardConfig,
  LauncherWidgetDeclarativeBody,
  LauncherWidgetDensityTier
} from '@talex-touch/utils/core-box/launcher-widgets'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import CoreBoxWidgetCard from './CoreBoxWidgetCard.vue'
import LauncherWidgetBody from './LauncherWidgetBody.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    te: () => true
  })
}))

function mountBody(
  body: LauncherWidgetDeclarativeBody | null,
  options: {
    status?: 'ready' | 'loading' | 'empty' | 'degraded' | 'unavailable' | 'permission-required'
    density?: LauncherWidgetDensityTier
    reasonMessageKey?: string
  } = {}
) {
  return mount(LauncherWidgetBody, {
    props: {
      body,
      status: options.status ?? 'ready',
      density: options.density ?? 'medium',
      reasonMessageKey: options.reasonMessageKey,
      animated: false
    }
  })
}

describe('LauncherWidgetBody declarative renderer', () => {
  it('renders TxSkeleton loading state when body is null or status is loading', () => {
    const nullWrap = mountBody(null, { status: 'loading' })
    expect(nullWrap.find('.WidgetBody-Skeleton').exists()).toBe(true)
    expect(nullWrap.findAll('.tx-skeleton').length).toBeGreaterThanOrEqual(2)
    nullWrap.unmount()

    const statusLoading = mountBody({ kind: 'status', state: 'loading' }, { status: 'loading' })
    expect(statusLoading.find('.WidgetBody-Skeleton').exists()).toBe(true)
    statusLoading.unmount()
  })

  it('renders clocks body and exposes offsets/dates at wide density', () => {
    const clocksBody: LauncherWidgetDeclarativeBody = {
      kind: 'clocks',
      items: [
        {
          id: 'Asia/Shanghai',
          city: 'Shanghai',
          timeZone: 'Asia/Shanghai',
          timeText: '17:30',
          offsetText: '+8h',
          dateText: 'Dec 19',
          isNight: false
        },
        {
          id: 'Europe/London',
          city: 'London',
          timeZone: 'Europe/London',
          timeText: '09:30',
          offsetText: '0h',
          isNight: true
        }
      ]
    }
    const compact = mountBody(clocksBody, { density: 'compact' })
    expect(compact.findAll('.WidgetClock-Row')).toHaveLength(2)
    expect(compact.find('.WidgetClock-Meta').exists()).toBe(false)
    compact.unmount()

    const wide = mountBody(clocksBody, { density: 'wide' })
    expect(wide.text()).toContain('+8h')
    expect(wide.text()).toContain('Dec 19')
    wide.unmount()
  })

  it('renders sparkline and dual-sparkline SVG polylines', () => {
    const single = mountBody(
      {
        kind: 'sparkline',
        primaryValue: '34%',
        secondaryText: '10c',
        detailText: 'Peak 62%',
        samples: [10, 25, 34, 28, 40],
        min: 0,
        max: 100,
        tone: 'primary'
      },
      { density: 'wide' }
    )
    expect(single.find('svg.WidgetSparkline-Svg polyline').exists()).toBe(true)
    expect(single.text()).toContain('34%')
    expect(single.text()).toContain('Peak 62%')
    single.unmount()

    const dual = mountBody(
      {
        kind: 'dual-sparkline',
        primary: { valueText: '4.2 MB/s', samples: [10, 20, 30], tone: 'success' },
        secondary: { valueText: '640 KB/s', samples: [2, 5, 4], tone: 'primary' },
        interfaceSummary: 'en0 · Wi-Fi'
      },
      { density: 'wide' }
    )
    expect(dual.findAll('svg.WidgetDual-Svg polyline')).toHaveLength(2)
    expect(dual.text()).toContain('4.2 MB/s')
    expect(dual.text()).toContain('en0 · Wi-Fi')
    dual.unmount()
  })

  it('renders session body in both running and idle states', () => {
    const running = mountBody({
      kind: 'session',
      sessionKind: 'pomodoro',
      state: 'running',
      timeText: '18:45',
      phaseLabelKey: 'corebox.widgets.labels.focusPhase',
      progress: 0.4,
      tone: 'primary'
    })
    expect(running.text()).toContain('18:45')
    expect(running.find('.WidgetProgress-Fill').attributes('style')).toContain('width: 40%')
    running.unmount()

    const idle = mountBody({
      kind: 'session',
      sessionKind: 'idle',
      state: 'idle',
      timeText: '00:00'
    })
    expect(idle.text()).toContain('corebox.widgets.body.noActiveSession')
    idle.unmount()
  })

  it('renders list and agenda bodies and respects privacy masking keys', () => {
    const listWrap = mountBody({
      kind: 'list',
      items: [
        {
          id: 'note-1',
          title: 'Secret Salary Plan',
          maskedTitleKey: 'corebox.widgets.labels.maskedNote',
          metaText: '2m'
        }
      ]
    })
    expect(listWrap.text()).toContain('corebox.widgets.labels.maskedNote')
    expect(listWrap.text()).not.toContain('Secret Salary Plan')
    listWrap.unmount()

    const agendaWrap = mountBody({
      kind: 'agenda',
      items: [
        {
          id: 'evt-1',
          title: 'Private 1:1',
          maskedTitleKey: 'corebox.widgets.labels.maskedMeeting',
          timeText: '15:00',
          countdownText: '10m',
          hasMeetingLink: true,
          meetingProvider: 'meet'
        }
      ]
    })
    expect(agendaWrap.text()).toContain('corebox.widgets.labels.maskedMeeting')
    expect(agendaWrap.text()).not.toContain('Private 1:1')
    expect(agendaWrap.find('.WidgetAgenda-MeetingIcon').exists()).toBe(true)
    agendaWrap.unmount()
  })

  it('renders list headerBadgeCount and headerBadgeKey on both non-empty and empty lists', () => {
    const withItems = mountBody({
      kind: 'list',
      items: [{ id: 's1', title: 'CoreBox Widgets', metaText: '1m' }],
      headerBadgeCount: 2,
      headerBadgeKey: 'corebox.widgets.labels.pendingApprovals',
      headerBadgeTone: 'warning'
    })
    const badge = withItems.get('[data-testid="widget-list-header-badge"]')
    expect(badge.text()).toBe('corebox.widgets.labels.pendingApprovals:{"count":2}')
    expect(badge.classes()).toContain('is-tone-warning')
    expect(withItems.text()).toContain('CoreBox Widgets')
    withItems.unmount()

    const emptyWithBadge = mountBody({
      kind: 'list',
      items: [],
      headerBadgeCount: 1,
      headerBadgeKey: 'corebox.widgets.labels.activeAgents',
      headerBadgeTone: 'primary'
    })
    expect(emptyWithBadge.get('[data-testid="widget-list-header-badge"]').text()).toBe(
      'corebox.widgets.labels.activeAgents:{"count":1}'
    )
    expect(emptyWithBadge.text()).toContain('corebox.widgets.body.noItems')
    emptyWithBadge.unmount()
  })

  it('renders gauge honestly with and without configured percent limit', () => {
    const withLimit = mountBody({
      kind: 'gauge',
      percent: 42,
      valueText: '42%',
      detailText: '128K tok',
      tone: 'primary'
    })
    expect(withLimit.find('.WidgetGauge-Arc').exists()).toBe(true)
    expect(withLimit.text()).toContain('42%')
    withLimit.unmount()

    const noLimit = mountBody({
      kind: 'gauge',
      percent: null,
      valueText: '128K tok',
      periodLabelKey: 'corebox.widgets.labels.today'
    })
    expect(noLimit.find('.WidgetGauge-Track').exists()).toBe(true)
    expect(noLimit.find('.WidgetGauge-Arc').exists()).toBe(false)
    noLimit.unmount()
  })

  it('renders media, weather, flight, metric, and status body kinds', () => {
    const media = mountBody(
      {
        kind: 'media',
        playing: true,
        title: 'Nocturne Op. 9',
        artist: 'Chopin',
        progress: 0.5
      },
      { density: 'wide' }
    )
    expect(media.text()).toContain('Nocturne Op. 9')
    expect(media.find('.WidgetProgress-Fill').attributes('style')).toContain('width: 50%')
    media.unmount()

    const weather = mountBody(
      {
        kind: 'weather',
        city: 'San Francisco',
        tempText: '18°',
        conditionIcon: 'i-ri-sun-cloudy-line',
        unit: 'C',
        hourly: [{ timeText: '15:00', tempText: '19°', conditionIcon: 'i-ri-sun-line' }]
      },
      { density: 'wide' }
    )
    expect(weather.text()).toContain('18°')
    expect(weather.text()).toContain('15:00')
    weather.unmount()

    const flight = mountBody(
      {
        kind: 'flight',
        flightNumber: 'UA 934',
        originCode: 'LAX',
        destinationCode: 'LHR',
        gate: 'B14',
        remainingText: '5h 12m',
        progress: 0.52
      },
      { density: 'wide' }
    )
    expect(flight.text()).toContain('LAX → LHR')
    expect(flight.text()).toContain('B14')
    flight.unmount()

    const metric = mountBody({
      kind: 'metric',
      value: '99.9',
      unit: '%',
      label: 'Uptime',
      trend: 'up',
      trendText: '+0.2%'
    })
    expect(metric.text()).toContain('99.9')
    expect(metric.text()).toContain('Uptime')
    metric.unmount()

    const status = mountBody(
      {
        kind: 'status',
        state: 'permission-required',
        messageKey: 'corebox.widgets.permission.calendarRequired',
        ctaLabelKey: 'corebox.widgets.actions.openCalendarSettings'
      },
      { status: 'permission-required', density: 'wide' }
    )
    expect(status.text()).toContain('corebox.widgets.permission.calendarRequired')
    expect(status.text()).toContain('corebox.widgets.actions.openCalendarSettings')
    status.unmount()
  })
})

describe('CoreBoxWidgetCard semantics and layout', () => {
  it('renders a semantic <button> with ARIA state, grid span, and zero nested buttons', () => {
    const card: LauncherWidgetCardConfig = {
      id: 'card-cpu',
      source: 'builtin',
      widgetType: 'cpu-usage',
      span: 6
    }
    const wrapper = mount(CoreBoxWidgetCard, {
      props: {
        card,
        title: 'CPU',
        icon: { type: 'class', value: 'i-ri-cpu-line' },
        snapshot: {
          cardId: 'card-cpu',
          widgetType: 'cpu-usage',
          status: 'ready',
          updatedAt: Date.now(),
          body: {
            kind: 'sparkline',
            primaryValue: '19%',
            samples: [12, 19],
            min: 0,
            max: 100
          }
        },
        focused: true,
        pageIndex: 0,
        animated: false
      }
    })

    expect(wrapper.element.tagName).toBe('BUTTON')
    expect(wrapper.attributes('type')).toBe('button')
    expect(wrapper.attributes('aria-pressed')).toBe('true')
    expect(wrapper.attributes('style')).toContain('span 6 / span 6')
    expect(wrapper.findAll('button')).toHaveLength(1)

    wrapper.unmount()
  })
})
