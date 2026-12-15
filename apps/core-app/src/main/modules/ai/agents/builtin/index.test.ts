import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../utils/logger', () => ({
  createLogger: () => ({
    child: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() })
  })
}))

import { agentRegistry } from '../agent-registry'
import {
  DATA_AGENT_ID,
  FILE_AGENT_ID,
  registerBuiltinAgents,
  SEARCH_AGENT_ID,
  WORKFLOW_AGENT_ID
} from './index'

describe('builtin agents descriptor registration', () => {
  afterEach(() => {
    agentRegistry.clear()
  })

  it('registers all four builtin agent descriptors without legacy dead AgentImpl executors', () => {
    agentRegistry.clear()
    registerBuiltinAgents()

    const expectedIds = [FILE_AGENT_ID, SEARCH_AGENT_ID, DATA_AGENT_ID, WORKFLOW_AGENT_ID]
    expect(agentRegistry.getAllDescriptors().map((d) => d.id)).toEqual(expectedIds)
    for (const id of expectedIds) {
      expect(agentRegistry.hasAgent(id)).toBe(true)
      expect(agentRegistry.getDescriptor(id)?.enabled).toBe(true)
      expect(agentRegistry.getImpl(id)).toBeNull()
    }
  })
})
