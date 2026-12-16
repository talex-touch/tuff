import type { FlowTargetInfo, TuffItem } from '@talex-touch/utils'
import type { MetaShowRequest } from '@talex-touch/utils/transport/events/types/meta-overlay'
import { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import {
  buildMetaActionModel,
  buildMetaShowRequest,
  estimateMetaActionPanelHeight
} from '../../meta-actions/meta-action-model'
import { estimateFlowTargetsPanelHeight } from '../../meta-actions/meta-flow-page'

export function buildCoreBoxMetaShowRequest(
  item: TuffItem,
  options: { footerShown: boolean; page?: 'actions' | 'flow'; flowTargets?: FlowTargetInfo[] }
): MetaShowRequest {
  const request = buildMetaShowRequest(item)
  const anchor = options.footerShown ? 'footer' : 'corner'
  if (options.page === 'flow') {
    return {
      ...request,
      anchor,
      page: 'flow',
      ...(options.flowTargets ? { flowTargets: options.flowTargets } : {}),
      desiredPanelHeight: estimateFlowTargetsPanelHeight(options.flowTargets ?? [])
    }
  }
  const model = buildMetaActionModel(request, {
    platform: getCurrentRendererPlatformState().platform
  })
  return {
    ...request,
    anchor,
    desiredPanelHeight: estimateMetaActionPanelHeight(model)
  }
}
