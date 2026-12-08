import { describe, expect, it } from 'vitest'
import {
  IPC_ERROR_MS,
  IPC_WARN_MS,
  NETWORK_IPC_ERROR_MS,
  NETWORK_IPC_WARN_MS,
  resolveIpcHandlerThreshold,
  resolveUiThreshold
} from './perf-monitor-config'

describe('perf-monitor-config', () => {
  it('ui.route.render 使用专用阈值', () => {
    expect(resolveUiThreshold('ui.route.render')).toEqual({ warn: 350, error: 1500 })
  })

  it('未知 ui kind 回退默认阈值', () => {
    expect(resolveUiThreshold('ui.unknown.metric')).toEqual({ warn: 250, error: 1500 })
  })

  it('uses relaxed error threshold for external network:request IPC while keeping strict thresholds for local handlers', () => {
    expect(resolveIpcHandlerThreshold('network:request')).toEqual({
      warn: NETWORK_IPC_WARN_MS,
      error: NETWORK_IPC_ERROR_MS
    })
    expect(resolveIpcHandlerThreshold('network:get-config')).toEqual({
      warn: IPC_WARN_MS,
      error: IPC_ERROR_MS
    })
    expect(resolveIpcHandlerThreshold('storage:app:get')).toEqual({
      warn: IPC_WARN_MS,
      error: IPC_ERROR_MS
    })
  })
})
