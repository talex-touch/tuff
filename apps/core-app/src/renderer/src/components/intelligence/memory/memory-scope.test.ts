import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MEMORY_SCOPE,
  DEFAULT_MEMORY_TYPE,
  isScopedMemory,
  MEMORY_SCOPES,
  memoryScopeEffect,
  normalizeMemoryScopeRef
} from './memory-scope'

describe('normalizeMemoryScopeRef', () => {
  it('canonicalizes workspace and project refs and rejects empty, cross-prefix, control-char, or oversized values', () => {
    expect(normalizeMemoryScopeRef('workspace', '  ws-alpha  ')).toBe('workspace:ws-alpha')
    expect(normalizeMemoryScopeRef('workspace', 'workspace:ws-alpha')).toBe('workspace:ws-alpha')
    expect(normalizeMemoryScopeRef('workspace', 'WORKSPACE:ws-alpha')).toBe('workspace:ws-alpha')
    expect(normalizeMemoryScopeRef('project', 'proj-1')).toBe('project:proj-1')
    expect(normalizeMemoryScopeRef('project', 'project:proj-1')).toBe('project:proj-1')

    expect(normalizeMemoryScopeRef('workspace', undefined)).toBeUndefined()
    expect(normalizeMemoryScopeRef('workspace', null)).toBeUndefined()
    expect(normalizeMemoryScopeRef('workspace', '')).toBeUndefined()
    expect(normalizeMemoryScopeRef('workspace', '   ')).toBeUndefined()
    expect(normalizeMemoryScopeRef('workspace', 'workspace:')).toBeUndefined()
    expect(normalizeMemoryScopeRef('workspace', 'workspace:   ')).toBeUndefined()
    expect(normalizeMemoryScopeRef('workspace', 'project:proj-1')).toBeUndefined()
    expect(normalizeMemoryScopeRef('project', 'workspace:ws-1')).toBeUndefined()
    expect(normalizeMemoryScopeRef('workspace', 'ws\nalpha')).toBeUndefined()
    expect(normalizeMemoryScopeRef('workspace', `workspace:${'a'.repeat(250)}`)).toBeUndefined()

    expect(normalizeMemoryScopeRef('global', 'workspace:ws-1')).toBeUndefined()
    expect(normalizeMemoryScopeRef('session', 'workspace:ws-1')).toBeUndefined()
  })

  it('identifies workspace and project as scoped memories', () => {
    expect(isScopedMemory('workspace')).toBe(true)
    expect(isScopedMemory('project')).toBe(true)
    expect(isScopedMemory('global')).toBe(false)
    expect(isScopedMemory('session')).toBe(false)
  })
})

describe('memoryScopeEffect', () => {
  it('treats a global memory as effective, with or without a source session or scopeRef', () => {
    expect(memoryScopeEffect({ scope: 'global' })).toBe('effective')
    expect(memoryScopeEffect({ scope: 'global', sourceSessionId: 'session-1' })).toBe('effective')
    expect(memoryScopeEffect({ scope: 'global', scopeRef: 'workspace:ignored' })).toBe('effective')
  })

  it('limits a session memory with a source session to that session', () => {
    expect(memoryScopeEffect({ scope: 'session', sourceSessionId: 'session-1' })).toBe(
      'source-session-only'
    )
  })

  it('marks a session memory without a source session inactive', () => {
    expect(memoryScopeEffect({ scope: 'session' })).toBe('inactive')
    // Main checks `Boolean(sourceSessionId)`, so an empty id matches no session either.
    expect(memoryScopeEffect({ scope: 'session', sourceSessionId: '' })).toBe('inactive')
  })

  it('treats workspace memories with a valid scopeRef as effective and unscoped legacy rows as inactive', () => {
    expect(memoryScopeEffect({ scope: 'workspace', scopeRef: 'workspace:ws-1' })).toBe('effective')
    expect(memoryScopeEffect({ scope: 'workspace', scopeRef: 'ws-1' })).toBe('effective')
    expect(memoryScopeEffect({ scope: 'workspace' })).toBe('inactive')
    expect(memoryScopeEffect({ scope: 'workspace', sourceSessionId: 'session-1' })).toBe('inactive')
    expect(memoryScopeEffect({ scope: 'workspace', scopeRef: '   ' })).toBe('inactive')
    expect(memoryScopeEffect({ scope: 'workspace', scopeRef: 'project:wrong' })).toBe('inactive')
  })

  it('treats project memories with a valid scopeRef as effective and unscoped legacy rows as inactive', () => {
    expect(memoryScopeEffect({ scope: 'project', scopeRef: 'project:proj-1' })).toBe('effective')
    expect(memoryScopeEffect({ scope: 'project', scopeRef: 'proj-1' })).toBe('effective')
    expect(memoryScopeEffect({ scope: 'project' })).toBe('inactive')
    expect(memoryScopeEffect({ scope: 'project', sourceSessionId: 'session-1' })).toBe('inactive')
    expect(memoryScopeEffect({ scope: 'project', scopeRef: '' })).toBe('inactive')
    expect(memoryScopeEffect({ scope: 'project', scopeRef: 'workspace:wrong' })).toBe('inactive')
  })

  it('fails closed on a scope it does not know', () => {
    expect(memoryScopeEffect({ scope: 'team' as never, sourceSessionId: 'session-1' })).toBe(
      'inactive'
    )
  })
})

describe('memory defaults', () => {
  it('creates global preference memories, the one scope a hand-made memory needs no extra ref for', () => {
    expect(DEFAULT_MEMORY_SCOPE).toBe('global')
    expect(DEFAULT_MEMORY_TYPE).toBe('preference')
    expect(memoryScopeEffect({ scope: DEFAULT_MEMORY_SCOPE })).toBe('effective')
  })

  it('offers every scope main stores, default first', () => {
    expect(MEMORY_SCOPES[0]).toBe(DEFAULT_MEMORY_SCOPE)
    expect([...MEMORY_SCOPES].sort()).toEqual(['global', 'project', 'session', 'workspace'])
  })
})

/**
 * `memoryScopeEffect` restates a rule that lives in main, which this test cannot import (it pulls
 * in the database module). Reading the source instead makes a change to main's rule fail here,
 * next to the copy that has to follow it. Formatting-only edits to these statements will trip
 * it too; re-read both places, update the copy if the rule moved, and then the literals below.
 */
describe('main injection rule tripwire', () => {
  const hygienePath = path.resolve(
    __dirname,
    '../../../../../main/modules/ai/intelligence-context-hygiene.ts'
  )
  const source = readFileSync(hygienePath, 'utf8')

  it('reads the real hygiene module', () => {
    expect(source).toContain('private async listUsableMemories(')
  })

  it('injects global, matching session, and strictly scope_ref-matched workspace/project memories', () => {
    expect(source).toContain(`scopeClauses.push("m.scope = 'global'")`)
    expect(source).toContain(
      `scopeClauses.push("(m.scope = 'session' AND m.source_session_id = ?)")`
    )
    expect(source).toContain(`scopeClauses.push("(m.scope = 'workspace' AND m.scope_ref = ?)")`)
    expect(source).toContain(`scopeClauses.push("(m.scope = 'project' AND m.scope_ref = ?)")`)
    expect(source).toContain(
      "memory.scope === 'session' &&\n    Boolean(memory.sourceSessionId) &&\n    memory.sourceSessionId === sessionId"
    )
    expect(source).toContain("if (memory.scope === 'workspace') {")
    expect(source).toContain("if (memory.scope === 'project') {")
  })
})
