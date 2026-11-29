import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents } from '@talex-touch/utils/transport/events'

export type RendererPerfReportKind =
  | 'channel.send.slow'
  | 'channel.send.timeout'
  | 'channel.send.errorReply'
  | 'ui.route.navigate'
  | 'ui.route.render'
  | 'ui.route.transition'
  | 'ui.details.fetch'
  | 'ui.details.render'
  | 'ui.details.total'
  | 'ui.component.load'

export interface RendererPerfReport {
  kind: RendererPerfReportKind
  eventName: string
  durationMs: number
  at: number
  level?: 'warn' | 'error'
  payloadPreview?: string
  stack?: string
  meta?: Record<string, unknown>
}

const PERF_REPORT_EVENT_NAME = AppEvents.analytics.perfReport.toEventName()

export function reportPerfToMain(report: RendererPerfReport): void {
  if (report.eventName === PERF_REPORT_EVENT_NAME) return
  try {
    const transport = useTuffTransport()
    void transport
      .send(AppEvents.analytics.perfReport, report, { fireAndForget: true })
      .catch(() => {})
  } catch {
    // ignore perf reporting failures
  }
}
