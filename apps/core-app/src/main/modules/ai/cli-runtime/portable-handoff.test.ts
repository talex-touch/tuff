import type { AiSessionHistoryMessage } from '@talex-touch/utils/types/ai-orchestrator'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCliHandoffPrompt,
  collectWorkspaceGitStateDigest,
  DEFAULT_DELTA_HANDOFF_MAX_BYTES,
  DEFAULT_PORTABLE_HANDOFF_MAX_BYTES,
  getLatestHistorySeq,
  hasStableHistorySeqs,
  resolveCliHandoffWindow,
  sanitizeHandoffText,
  stripOpaqueVendorReasoningFields,
  stripOpaqueVendorReasoningText,
  UNSYNCED_HANDOFF_WATERMARK_SEQ
} from './portable-handoff'

const execFileAsync = promisify(execFile)

describe('portable-handoff', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('resolves none for consecutive same-CLI turns and delta for A -> B -> A warm return', () => {
    const history: AiSessionHistoryMessage[] = [
      { role: 'user', text: 'Build auth module', createdAt: 1, seq: 0 },
      {
        role: 'assistant',
        text: 'Implemented login endpoint.',
        createdAt: 2,
        seq: 1,
        provider: 'claude-cli',
        profileId: 'profile:cli:claude'
      },
      { role: 'user', text: 'Add rate limiting', createdAt: 3, seq: 2 },
      {
        role: 'assistant',
        text: 'Added token bucket middleware in rate-limit.ts.',
        createdAt: 4,
        seq: 3,
        provider: 'codex-cli',
        profileId: 'profile:cli:codex',
        toolSummaries: [{ name: 'file.write', status: 'done', summary: 'Updated rate-limit.ts' }]
      }
    ]

    // Warm Codex session synced through seq 3 -> no handoff needed.
    const sameCli = resolveCliHandoffWindow({
      history,
      hasNativeSession: true,
      targetKind: 'codex',
      syncedThroughMessageSeq: 3
    })
    expect(sameCli.mode).toBe('none')
    expect(sameCli.entries).toEqual([])

    // Returning to warm Claude session (synced through seq 1) -> delta of seq 2..3 only.
    const deltaWindow = resolveCliHandoffWindow({
      history,
      hasNativeSession: true,
      targetKind: 'claude',
      syncedThroughMessageSeq: 1
    })
    expect(deltaWindow.mode).toBe('delta')
    expect(deltaWindow.baselineSeq).toBe(1)
    expect(deltaWindow.latestHistorySeq).toBe(3)
    expect(deltaWindow.entries.map((entry) => entry.seq)).toEqual([2, 3])
    expect(deltaWindow.deltaExceedsBudget).toBe(false)

    // Cold switch to Gemini (no native session) -> full portable handoff.
    const coldWindow = resolveCliHandoffWindow({
      history,
      hasNativeSession: false,
      targetKind: 'gemini'
    })
    expect(coldWindow.mode).toBe('portable')
    expect(coldWindow.entries).toHaveLength(4)

    // freshContext skips handoff even with non-empty history.
    const freshWindow = resolveCliHandoffWindow({
      history,
      hasNativeSession: false,
      targetKind: 'claude',
      freshContext: true
    })
    expect(freshWindow.mode).toBe('none')
    expect(freshWindow.entries).toEqual([])
  })

  it('infers legacy NULL watermark safely for upgraded pre-0061 rows', () => {
    const sameCliHistory: AiSessionHistoryMessage[] = [
      { role: 'user', text: 'Step 1', createdAt: 1, seq: 0 },
      {
        role: 'assistant',
        text: 'Done step 1',
        createdAt: 2,
        seq: 1,
        provider: 'claude-cli',
        profileId: 'profile:cli:claude'
      }
    ]
    expect(
      resolveCliHandoffWindow({
        history: sameCliHistory,
        hasNativeSession: true,
        targetKind: 'claude',
        syncedThroughMessageSeq: null
      }).mode
    ).toBe('none')

    const switchedHistory: AiSessionHistoryMessage[] = [
      ...sameCliHistory,
      { role: 'user', text: 'Step 2 on Codex', createdAt: 3, seq: 2 },
      {
        role: 'assistant',
        text: 'Codex finished step 2',
        createdAt: 4,
        seq: 3,
        provider: 'codex-cli',
        profileId: 'profile:cli:codex'
      }
    ]
    const inferredDelta = resolveCliHandoffWindow({
      history: switchedHistory,
      hasNativeSession: true,
      targetKind: 'claude',
      syncedThroughMessageSeq: null
    })
    expect(inferredDelta.mode).toBe('delta')
    expect(inferredDelta.baselineSeq).toBe(1)
    expect(inferredDelta.entries.map((entry) => entry.seq)).toEqual([2, 3])
  })

  it('flags deltaExceedsBudget when missed turns overflow delta cap', () => {
    const hugeTurns: AiSessionHistoryMessage[] = [
      { role: 'user', text: 'Initial task', createdAt: 1, seq: 0 },
      {
        role: 'assistant',
        text: 'Done initial',
        createdAt: 2,
        seq: 1,
        provider: 'claude-cli'
      },
      { role: 'user', text: 'Large edit', createdAt: 3, seq: 2 },
      {
        role: 'assistant',
        text: 'A'.repeat(DEFAULT_DELTA_HANDOFF_MAX_BYTES + 2048),
        createdAt: 4,
        seq: 3,
        provider: 'codex-cli'
      }
    ]

    const window = resolveCliHandoffWindow({
      history: hugeTurns,
      hasNativeSession: true,
      targetKind: 'claude',
      syncedThroughMessageSeq: 1
    })
    expect(window.mode).toBe('delta')
    expect(window.deltaExceedsBudget).toBe(true)
  })

  it('preserves original objective, git digest, newest tool calls, and newest transcript within strict UTF-8 byte budget', () => {
    const history: AiSessionHistoryMessage[] = [
      {
        role: 'user',
        text: 'ORIGINAL_OBJECTIVE_PIN: Migrate payment webhook verification to Ed25519',
        createdAt: 1,
        seq: 0
      },
      ...Array.from({ length: 18 }, (_, i) => ({
        role: (i % 2 === 0 ? 'assistant' : 'user') as 'user' | 'assistant',
        text: `Middle turn #${i + 1} 中文测试 🚀 ${'x'.repeat(900)}`,
        createdAt: i + 2,
        seq: i + 1,
        provider: 'claude-cli',
        ...(i % 2 === 0
          ? {
              toolSummaries: [
                {
                  name: `tool_${i + 1}`,
                  status: 'done',
                  summary: `Completed step ${i + 1} with summary ${'y'.repeat(180)}`
                }
              ]
            }
          : {})
      })),
      {
        role: 'assistant',
        text: 'LATEST_TURN_PIN: Verified signature checks in webhook.ts; remaining task is updating unit tests.',
        createdAt: 100,
        seq: 19,
        provider: 'codex-cli',
        toolSummaries: [
          { name: 'file.write', status: 'done', summary: 'LATEST_TOOL_PIN: wrote webhook.ts' }
        ]
      }
    ]

    const built = buildCliHandoffPrompt({
      mode: 'portable',
      allHistory: history,
      entries: history,
      targetKind: 'claude',
      gitStateDigest: 'Branch: feat/ed25519\nStatus:\n M src/webhook.ts',
      maxBytes: 4_096
    })

    expect(built.byteLength).toBeLessThanOrEqual(4_096)
    expect(Buffer.byteLength(built.text, 'utf8')).toBeLessThanOrEqual(4_096)
    expect(built.text).toContain('ORIGINAL_OBJECTIVE_PIN')
    expect(built.text).toContain('Branch: feat/ed25519')
    expect(built.text).toContain('LATEST_TOOL_PIN')
    expect(built.text).toContain('LATEST_TURN_PIN')
    expect(built.omittedMessages).toBeGreaterThan(0)
    expect(built.truncated).toBe(true)
    // Verify valid UTF-8 / no broken lone surrogates.
    expect(built.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(built.text).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
  })

  it('redacts runtime dynamic secrets (raw, base64, url-encoded) and inline credentials BEFORE truncation', () => {
    const dynamicToken = 'tuff_secret_live_token_9876543210abcdef'
    const base64Token = Buffer.from(dynamicToken, 'utf8').toString('base64')
    const urlToken = encodeURIComponent('Bearer ' + dynamicToken)
    const inlineApiKey = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456'
    const pemKey =
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890abcdef\n-----END RSA PRIVATE KEY-----'

    // Place a secret right across the objective truncation boundary to prove redact-before-truncate.
    const boundarySecret = `boundary_secret_value_ABCDEFGH1234567890`
    const padding = 'P'.repeat(240)
    const history: AiSessionHistoryMessage[] = [
      {
        role: 'user',
        text: `${padding}${boundarySecret} with key ${inlineApiKey}`,
        createdAt: 1,
        seq: 0
      },
      {
        role: 'assistant',
        text: `Token raw=${dynamicToken} b64=${base64Token} url=${urlToken}\n${pemKey}`,
        createdAt: 2,
        seq: 1,
        provider: 'codex-cli',
        toolSummaries: [
          {
            name: 'system.exec',
            status: 'done',
            summary: `Authorization: Bearer ${dynamicToken}`
          }
        ]
      }
    ]

    const built = buildCliHandoffPrompt({
      mode: 'portable',
      allHistory: history,
      entries: history,
      targetKind: 'claude',
      gitStateDigest: `Branch: main\nStatus:\n?? secret_${dynamicToken}.log`,
      dynamicSecrets: [dynamicToken, boundarySecret],
      maxBytes: 1_500
    })

    expect(built.redacted).toBe(true)
    expect(built.byteLength).toBeLessThanOrEqual(1_500)
    expect(built.text).not.toContain(dynamicToken)
    expect(built.text).not.toContain(base64Token)
    expect(built.text).not.toContain(inlineApiKey)
    expect(built.text).not.toContain('BEGIN RSA PRIVATE KEY')
    expect(built.text).not.toContain('boundary_secret_value_')
    expect(built.text).toContain('[REDACTED]')
  })

  it('explicitly strips cross-vendor opaque reasoning and encrypted signatures', () => {
    const contaminated = [
      'Visible analysis completed.',
      '<redacted_thinking>ENCRYPTED_BLOB_ANTHROPIC_999</redacted_thinking>',
      '{"thinkingSignature":"anth_sig_secret_111","encrypted_content":"openai_enc_222","thoughtSignature":"gemini_sig_333","note":"keep me"}',
      'Final recommendation: refactor router.'
    ].join('\n')

    const stripped = stripOpaqueVendorReasoningText(contaminated)
    expect(stripped).toContain('Visible analysis completed.')
    expect(stripped).toContain('Final recommendation: refactor router.')
    expect(stripped).not.toContain('ENCRYPTED_BLOB_ANTHROPIC_999')
    expect(stripped).not.toContain('anth_sig_secret_111')
    expect(stripped).not.toContain('openai_enc_222')
    expect(stripped).not.toContain('gemini_sig_333')
    expect(stripped).not.toContain('thinkingSignature')
    expect(stripped).not.toContain('encrypted_content')
    expect(stripped).not.toContain('thoughtSignature')

    const sanitizedObj = stripOpaqueVendorReasoningFields({
      text: 'ok',
      thinkingSignature: 'sig-1',
      encrypted_content: 'enc-2',
      thoughtSignature: 'sig-3',
      blocks: [
        { type: 'redacted_thinking', data: 'opaque' },
        { type: 'text', text: 'visible', textSignature: 'ts-4' }
      ]
    })
    expect(sanitizedObj).toEqual({
      text: 'ok',
      blocks: [{ type: 'text', text: 'visible' }]
    })

    const built = buildCliHandoffPrompt({
      mode: 'delta',
      allHistory: [{ role: 'assistant', text: contaminated, createdAt: 1, seq: 2 }],
      entries: [{ role: 'assistant', text: contaminated, createdAt: 1, seq: 2 }],
      targetKind: 'codex',
      maxBytes: DEFAULT_PORTABLE_HANDOFF_MAX_BYTES
    })
    expect(built.text).not.toContain('anth_sig_secret_111')
    expect(built.text).not.toContain('openai_enc_222')
    expect(built.text).not.toContain('gemini_sig_333')
    expect(built.text).toContain('Final recommendation: refactor router.')

    expect(sanitizeHandoffText('').text).toBe('')
  })

  it('collects read-only git branch, short status, and diff stat; fails open for non-git directories', async () => {
    const nonGitDir = await mkdtemp(join(tmpdir(), 'tuff-handoff-nongit-'))
    tempDirs.push(nonGitDir)
    expect(await collectWorkspaceGitStateDigest(nonGitDir)).toBeNull()

    const repoDir = await mkdtemp(join(tmpdir(), 'tuff-handoff-git-'))
    tempDirs.push(repoDir)
    await execFileAsync('git', ['init', '-b', 'feat/handoff-test'], { cwd: repoDir })
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: repoDir })
    await writeFile(join(repoDir, 'app.ts'), 'export const v = 1\n', 'utf8')
    await execFileAsync('git', ['add', 'app.ts'], { cwd: repoDir })
    await execFileAsync('git', ['commit', '--no-gpg-sign', '-m', 'init'], { cwd: repoDir })
    const cleanDigest = await collectWorkspaceGitStateDigest(repoDir)
    expect(cleanDigest).toContain('Branch: feat/handoff-test')
    expect(cleanDigest).toContain('Status: (clean working tree)')
    await writeFile(join(repoDir, 'app.ts'), 'export const v = 2\n', 'utf8')
    await writeFile(join(repoDir, 'notes.md'), '# hello\n', 'utf8')

    const digest = await collectWorkspaceGitStateDigest(repoDir)
    expect(digest).not.toBeNull()
    expect(digest!).toContain('Branch: feat/handoff-test')
    expect(digest!).toContain('M app.ts')
    expect(digest!).toContain('?? notes.md')
    expect(digest!).toContain('app.ts')
  })

  it('handles explicit -1 unsynced watermark, 4.5 KiB delta overhead reserve, nested reasoning_details, label redaction, and same-CLI recovery headers', () => {
    const history: AiSessionHistoryMessage[] = [
      { role: 'user', text: 'Original goal', createdAt: 1, seq: 0 },
      {
        role: 'assistant',
        text: 'Claude turn 1',
        createdAt: 2,
        seq: 1,
        provider: 'claude-cli',
        profileId: 'profile:cli:claude'
      },
      { role: 'user', text: 'Codex turn 2', createdAt: 3, seq: 2 },
      {
        role: 'assistant',
        text: 'B'.repeat(13 * 1024),
        createdAt: 4,
        seq: 3,
        provider: 'codex-cli',
        profileId: 'profile:cli:codex'
      }
    ]

    // Explicit -1 ("failed fresh session with 0 synced") must bypass legacy NULL inference and emit portable handoff.
    const unsyncedWindow = resolveCliHandoffWindow({
      history,
      hasNativeSession: true,
      targetKind: 'claude',
      syncedThroughMessageSeq: UNSYNCED_HANDOFF_WATERMARK_SEQ
    })
    expect(unsyncedWindow.mode).toBe('portable')
    expect(unsyncedWindow.entries.map((e) => e.seq)).toEqual([0, 1, 2, 3])
    expect(unsyncedWindow.baselineSeq).toBeNull()

    // 13 KiB delta + 4.5 KiB reserved git-digest/envelope overhead > 16 KiB -> promotes cleanly before git spawn.
    const preCheck = resolveCliHandoffWindow({
      history,
      hasNativeSession: true,
      targetKind: 'claude',
      syncedThroughMessageSeq: 1
    })
    expect(preCheck.mode).toBe('delta')
    expect(preCheck.deltaExceedsBudget).toBe(true)

    // Nested reasoning_details arrays/objects with brackets inside quoted strings are completely stripped.
    const nested =
      'Prefix {"reasoning_details":[{"type":"encrypted","chunks":["a]b","c}d"],"meta":{"nested":[1,[2,3]]}}],"visible":"ok"} Suffix'
    const stripped = stripOpaqueVendorReasoningText(nested)
    expect(stripped).toContain('Prefix')
    expect(stripped).toContain('"visible":"ok"')
    expect(stripped).toContain('Suffix')
    expect(stripped).not.toContain('reasoning_details')
    expect(stripped).not.toContain('encrypted')
    expect(stripped).not.toContain('[2,3]')

    // Same-CLI cold recovery uses recovery wording (no false "Switched from X -> X") and redacts sensitive labels.
    const secretInModel = 'tuff_secret_custom_model_token_999'
    const recovered = buildCliHandoffPrompt({
      mode: 'portable',
      allHistory: history.slice(0, 2),
      entries: history.slice(0, 2),
      targetKind: 'claude',
      targetLabel: `Claude Code (${secretInModel})`,
      previousLabel: `Claude Code (${secretInModel})`,
      isSameRuntimeRecovery: true,
      dynamicSecrets: [secretInModel]
    })
    expect(recovered.redacted).toBe(true)
    expect(recovered.text).toContain(
      '[Tuff Portable Handoff — Resuming Claude Code ([REDACTED]) context]'
    )
    expect(recovered.text).not.toContain('Switched from')
    expect(recovered.text).not.toContain(secretInModel)
  })

  it('strips opaque tags linearly (4000 incomplete tags fast) and strips unmatched trailing opaque openings fail-closed', () => {
    const start = performance.now()
    const manyOpenings = '<thought_signature>'.repeat(4_000)
    const strippedOpenings = stripOpaqueVendorReasoningText(`Safe prefix ${manyOpenings}`)
    const manyIncompleteAttrs = '<redacted_thinking '.repeat(4_000)
    stripOpaqueVendorReasoningText(`Safe prefix ${manyIncompleteAttrs}`)
    const elapsedMs = performance.now() - start

    expect(elapsedMs).toBeLessThan(250)
    expect(strippedOpenings).toBe('Safe prefix')

    const unmatchedTail =
      'Visible answer <thinking_signature id="1">LEAKED_UNCLOSED_SIG_PAYLOAD_123'
    expect(stripOpaqueVendorReasoningText(unmatchedTail)).toBe('Visible answer')
  })

  it('strips serialized textSignature before byte budgeting and preserves commas in visible text such as "a,]"', () => {
    const withTextSignature =
      'Prefix {"note":"keep visible","textSignature":"ts_secret_value_ABCDEF"} and literal a,] plus [1, 2,]'
    const stripped = stripOpaqueVendorReasoningText(withTextSignature)
    expect(stripped).toBe('Prefix {"note":"keep visible"} and literal a,] plus [1, 2,]')
    expect(stripped).not.toContain('textSignature')
    expect(stripped).not.toContain('ts_secret_value_ABCDEF')

    // Visible text containing "a,]" with no opaque properties is completely preserved.
    expect(stripOpaqueVendorReasoningText('Keep "a,]" and {x: 1,} verbatim')).toBe(
      'Keep "a,]" and {x: 1,} verbatim'
    )

    // textSignature placed before visible text is stripped before applying a tight byte budget.
    const built = buildCliHandoffPrompt({
      mode: 'delta',
      allHistory: [
        {
          role: 'assistant',
          text: `{"textSignature":"${'S'.repeat(600)}","visible":"KEEP_AFTER_TEXT_SIG"} and literal a,]`,
          createdAt: 1,
          seq: 2,
          provider: 'codex-cli'
        }
      ],
      entries: [
        {
          role: 'assistant',
          text: `{"textSignature":"${'S'.repeat(600)}","visible":"KEEP_AFTER_TEXT_SIG"} and literal a,]`,
          createdAt: 1,
          seq: 2,
          provider: 'codex-cli'
        }
      ],
      targetKind: 'claude',
      maxBytes: 600
    })
    expect(built.text).not.toContain('textSignature')
    expect(built.text).not.toContain('SSSSSS')
    expect(built.text).toContain('KEEP_AFTER_TEXT_SIG')
    expect(built.text).toContain('a,]')
  })

  it('reports Status: (unavailable) when git status probe returns null vs clean working tree on empty output', async () => {
    const unavailableDigest = await collectWorkspaceGitStateDigest('/fake/repo', {
      runGit: async (_cwd, args) => {
        if (args[0] === 'rev-parse') return 'main\n'
        if (args[0] === 'status') return null
        return ''
      }
    })
    expect(unavailableDigest).toContain('Branch: main')
    expect(unavailableDigest).toContain('Status: (unavailable)')
    expect(unavailableDigest).not.toContain('(clean working tree)')

    const cleanDigest = await collectWorkspaceGitStateDigest('/fake/repo', {
      runGit: async (_cwd, args) => {
        if (args[0] === 'rev-parse') return 'main\n'
        if (args[0] === 'status') return ''
        return ''
      }
    })
    expect(cleanDigest).toContain('Branch: main')
    expect(cleanDigest).toContain('Status: (clean working tree)')
  })

  it('flags deltaExceedsBudget when missed tool outcomes overflow the 3 KiB tool-section cap even under 16 KiB total', () => {
    const tenTools = Array.from({ length: 10 }, (_, idx) => ({
      name: `tool_${idx + 1}`,
      status: 'done',
      summary: `Outcome #${idx + 1}: ${'T'.repeat(295)}`
    }))
    const history: AiSessionHistoryMessage[] = [
      { role: 'user', text: 'Initial goal', createdAt: 1, seq: 0 },
      {
        role: 'assistant',
        text: 'Claude step 1',
        createdAt: 2,
        seq: 1,
        provider: 'claude-cli',
        profileId: 'profile:cli:claude'
      },
      { role: 'user', text: 'Run 10 checks', createdAt: 3, seq: 2 },
      {
        role: 'assistant',
        text: 'Codex ran 10 tools.',
        createdAt: 4,
        seq: 3,
        provider: 'codex-cli',
        profileId: 'profile:cli:codex',
        toolSummaries: tenTools
      }
    ]

    const window = resolveCliHandoffWindow({
      history,
      hasNativeSession: true,
      targetKind: 'claude',
      syncedThroughMessageSeq: 1
    })
    expect(window.mode).toBe('delta')
    expect(window.deltaExceedsBudget).toBe(true)
  })

  it('never treats rolling un-sequenced 50-message history indices as stable seq watermarks', () => {
    const rolling50: AiSessionHistoryMessage[] = Array.from({ length: 50 }, (_, idx) =>
      idx % 2 === 0
        ? { role: 'user', text: `Prompt ${idx}`, createdAt: idx + 1 }
        : {
            role: 'assistant',
            text: `Reply ${idx}`,
            createdAt: idx + 1,
            profileId: idx < 48 ? 'profile:cli:claude' : 'profile:cli:codex'
          }
    )

    expect(hasStableHistorySeqs(rolling50)).toBe(false)
    expect(getLatestHistorySeq(rolling50)).toBeNull()

    // Even if a stale watermark >= 49 were passed, rolling un-sequenced history MUST NOT drop the new Codex turn!
    const window = resolveCliHandoffWindow({
      history: rolling50,
      hasNativeSession: true,
      targetKind: 'claude',
      syncedThroughMessageSeq: 51
    })
    expect(window.mode).toBe('delta')
    expect(window.latestHistorySeq).toBeNull()
    expect(window.entries.map((e) => e.text)).toEqual(['Prompt 48', 'Reply 49'])

    // When target runtime scrolled completely off the rolling window (no matching provenance), fall back safely to portable handoff.
    const allForeignRolling: AiSessionHistoryMessage[] = rolling50.map((entry) =>
      entry.role === 'assistant' ? { ...entry, profileId: 'profile:cli:codex' } : entry
    )
    const fallback = resolveCliHandoffWindow({
      history: allForeignRolling,
      hasNativeSession: true,
      targetKind: 'claude',
      syncedThroughMessageSeq: 51
    })
    expect(fallback.mode).toBe('portable')
    expect(fallback.entries).toHaveLength(50)
    expect(fallback.latestHistorySeq).toBeNull()
  })
})
