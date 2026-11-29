import { describe, expect, it, vi } from 'vitest'
import { ExternalCliHandoffService } from './external-cli-handoff'

describe('ExternalCliHandoffService', () => {
  it('atomically closes headless session BEFORE spawning Herdr/PTY terminal and forwards nativeSessionId + effectiveCwd', async () => {
    const order: string[] = []
    const closeConversationSession = vi.fn(async () => {
      order.push('headless-closed')
      return {
        conversationId: 'conv-1',
        kind: 'codex' as const,
        protocol: 'codex-app-server' as const,
        cwd: '/worktrees/wt-conv-1',
        nativeSessionId: 'thread-abc-123'
      }
    })
    const getPersistedSession = vi.fn(async () => null)
    const launchExternalCliTerminal = vi.fn(async (req) => {
      order.push('terminal-launched')
      return {
        address: 't42',
        mode: 'herdr' as const,
        kind: req.kind,
        provider: 'codex',
        cwd: req.cwd ?? '/fallback',
        nativeSessionId: req.nativeSessionId
      }
    })

    const service = new ExternalCliHandoffService({
      closeConversationSession,
      getPersistedSession,
      launchExternalCliTerminal
    })

    const result = await service.handoffToTerminal({
      conversationId: 'conv-1',
      kind: 'codex',
      cwd: '/repo',
      title: 'Fix auth bug',
      cols: 120,
      rows: 36
    })

    expect(order).toEqual(['headless-closed', 'terminal-launched'])
    expect(closeConversationSession).toHaveBeenCalledWith('conv-1', 'codex')
    expect(getPersistedSession).not.toHaveBeenCalled()
    expect(launchExternalCliTerminal).toHaveBeenCalledWith({
      kind: 'codex',
      cwd: '/worktrees/wt-conv-1',
      nativeSessionId: 'thread-abc-123',
      conversationId: 'conv-1',
      title: 'Fix auth bug',
      cols: 120,
      rows: 36
    })
    expect(result).toEqual({
      address: 't42',
      mode: 'herdr',
      kind: 'codex',
      cwd: '/worktrees/wt-conv-1',
      nativeSessionId: 'thread-abc-123'
    })
  })

  it('falls back to persisted session-store lookup when no live pooled session is open and supports local-pty mode', async () => {
    const closeConversationSession = vi.fn(async () => null)
    const getPersistedSession = vi.fn(async () => ({
      nativeSessionId: 'omp-persisted-99',
      projectRoot: '/repo/persisted'
    }))
    const launchExternalCliTerminal = vi.fn(async (req) => ({
      address: 'local-pty-1',
      mode: 'local-pty' as const,
      kind: req.kind,
      provider: 'oh-my-pi',
      cwd: req.cwd ?? '/repo',
      nativeSessionId: req.nativeSessionId
    }))

    const service = new ExternalCliHandoffService({
      closeConversationSession,
      getPersistedSession,
      launchExternalCliTerminal
    })

    const result = await service.handoffToTerminal({
      conversationId: 'conv-omp-1',
      kind: 'omp',
      cwd: '/repo'
    })

    expect(getPersistedSession).toHaveBeenCalledWith('conv-omp-1', 'oh-my-pi')
    expect(launchExternalCliTerminal).toHaveBeenCalledWith({
      kind: 'omp',
      cwd: '/repo/persisted',
      nativeSessionId: 'omp-persisted-99',
      conversationId: 'conv-omp-1'
    })
    expect(result).toEqual({
      address: 'local-pty-1',
      mode: 'local-pty',
      kind: 'omp',
      cwd: '/repo/persisted',
      nativeSessionId: 'omp-persisted-99'
    })
  })

  it('coalesces concurrent handoff calls for the same conversation and rejects antigravity cleanly', async () => {
    const release = Promise.withResolvers<void>()
    const closeConversationSession = vi.fn(async () => {
      await release.promise
      return null
    })
    const launchExternalCliTerminal = vi.fn(async () => ({
      address: 't9',
      mode: 'herdr' as const,
      kind: 'claude',
      provider: 'claude',
      cwd: '/repo'
    }))

    const service = new ExternalCliHandoffService({
      closeConversationSession,
      getPersistedSession: async () => null,
      launchExternalCliTerminal
    })

    const first = service.handoffToTerminal({
      conversationId: 'conv-dup',
      kind: 'claude',
      cwd: '/repo'
    })
    const second = service.handoffToTerminal({
      conversationId: 'conv-dup',
      kind: 'claude',
      cwd: '/repo'
    })
    release.resolve()
    const [r1, r2] = await Promise.all([first, second])
    expect(r1).toEqual(r2)
    expect(closeConversationSession).toHaveBeenCalledTimes(1)
    expect(launchExternalCliTerminal).toHaveBeenCalledTimes(1)

    await expect(
      service.handoffToTerminal({
        conversationId: 'conv-agy',
        kind: 'antigravity',
        cwd: '/repo'
      })
    ).rejects.toThrow('EXTERNAL_CLI_HANDOFF_UNSUPPORTED')
    expect(launchExternalCliTerminal).toHaveBeenCalledTimes(1)
  })
})
