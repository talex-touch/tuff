import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry, isDeniedSensitiveToolPath, resolveUserPath } from './tool-registry'

/**
 * The gateway keys its confirmation memory on plan.rememberKey, which falls back to the tool
 * name when a tool has no classify(). tuff_read_file is risk 'read' and therefore rememberable,
 * so a single approval with 'remember' ticked granted blanket session-wide reads of any path the
 * user can open (#643).
 */

function registry() {
  return createToolRegistry({
    agentContext: {
      listMcpTools: vi.fn(async () => [])
    }
  } as never)
}

async function rememberKeyFor(path: string): Promise<string> {
  const tool = registry().get('tuff_read_file')!
  const plan = await tool.classify!({ path })
  return plan.rememberKey
}

describe('tuff_read_file confirmation scope', () => {
  it('gives two different files two different remember keys', async () => {
    const a = await rememberKeyFor('~/notes.md')
    const b = await rememberKeyFor('~/.ssh/id_rsa')

    // The defect: both were 'tuff_read_file', so approving the first waved through the second.
    expect(a).not.toBe(b)
  })

  it('keys on the resolved path, so two spellings of one file share consent', async () => {
    const viaTilde = await rememberKeyFor('~/notes.md')
    const viaResolved = await rememberKeyFor(resolveUserPath('~/notes.md'))

    expect(viaTilde).toBe(viaResolved)
  })

  it('reports read risk so the approval prompt is unchanged', async () => {
    const tool = registry().get('tuff_read_file')!
    const plan = await tool.classify!({ path: '~/notes.md' })

    expect(plan.risk).toBe('read')
    expect(plan.summary).toContain('~/notes.md')
  })

  it('does not let unresolvable paths collapse into one shared key', async () => {
    // execute() rejects these anyway; sharing a key would let one remembered yes cover all of them.
    const a = await rememberKeyFor('')
    const b = await rememberKeyFor('   ')

    expect(a).not.toBe(b)
  })

  it('canonicalizes symlinks via realpath in rememberKey and rejects non-regular files in execute', async () => {
    const tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tool-reg-read-')))
    try {
      const target = path.join(tmpDir, 'target.txt')
      const link = path.join(tmpDir, 'link.txt')
      await fs.writeFile(target, 'hello world', 'utf8')
      await fs.symlink(target, link)

      const keyTarget = await rememberKeyFor(target)
      const keyLink = await rememberKeyFor(link)
      expect(keyLink).toBe(keyTarget)

      const tool = registry().get('tuff_read_file')!
      const ok = await tool.execute({ path: link })
      expect(ok).toEqual({ output: 'hello world', isError: false })

      await expect(tool.execute({ path: tmpDir })).resolves.toEqual(
        expect.objectContaining({ isError: true, code: 'TOOL_INPUT_INVALID' })
      )

      if (process.platform !== 'win32') {
        const fifoPath = path.join(tmpDir, 'named-pipe.fifo')
        execFileSync('mkfifo', [fifoPath])
        await expect(tool.execute({ path: fifoPath })).resolves.toEqual(
          expect.objectContaining({ isError: true, code: 'TOOL_INPUT_INVALID' })
        )
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('tool-registry sensitive path and dangerous open-path hardening', () => {
  it('blocks executable, script, and bundle extensions in tuff_open_path including symlinks', async () => {
    const openPath = vi.fn(async () => '')
    const reg = createToolRegistry({
      openPath,
      agentContext: {
        listMcpTools: vi.fn(async () => [])
      }
    } as never)
    const openTool = reg.get('tuff_open_path')!
    const tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tool-reg-open-')))
    try {
      const dangerousNames = [
        'payload.command',
        'payload.bat',
        'payload.app',
        'payload.vbs',
        'payload.hta',
        'payload.terminal',
        'payload.inetloc',
        'payload.sh'
      ]
      for (const name of dangerousNames) {
        const target = path.join(tmpDir, name)
        await fs.writeFile(target, 'echo hi', 'utf8')
        const res = await openTool.execute({ path: target })
        expect(res).toMatchObject({ isError: true, code: 'TOOL_INPUT_INVALID' })
      }

      // Symlink with a benign .txt name pointing to a .sh script must still be blocked via realpath.
      const scriptTarget = path.join(tmpDir, 'hidden.sh')
      const benignLink = path.join(tmpDir, 'notes.txt')
      await fs.writeFile(scriptTarget, '#!/bin/sh\necho pwn', 'utf8')
      await fs.symlink(scriptTarget, benignLink)
      const symlinkRes = await openTool.execute({ path: benignLink })
      expect(symlinkRes).toMatchObject({ isError: true, code: 'TOOL_INPUT_INVALID' })
      expect(openPath).not.toHaveBeenCalled()

      // Benign regular file is still opened cleanly.
      const reportPath = path.join(tmpDir, 'report.pdf')
      await fs.writeFile(reportPath, '%PDF-1.4', 'utf8')
      const okRes = await openTool.execute({ path: reportPath })
      expect(okRes).toEqual({ output: `Opened ${reportPath}`, isError: false })
      expect(openPath).toHaveBeenCalledWith(reportPath)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('denies reading or writing credential, vault, key, and startup-persistence paths', async () => {
    const reg = registry()
    const readTool = reg.get('tuff_read_file')!
    const writeTool = reg.get('tuff_write_file')!
    const tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tool-reg-sec-')))
    try {
      const secretKey = path.join(tmpDir, 'local-secret.v1.key')
      const secureStore = path.join(tmpDir, 'secure-store.json')
      const vaultBridge = path.join(tmpDir, 'vault-bridge.json')
      await fs.writeFile(secretKey, 'secret', 'utf8')
      await fs.writeFile(secureStore, '{}', 'utf8')
      await fs.writeFile(vaultBridge, '{}', 'utf8')

      // Symlink aliasing a secret file must also be rejected via realpath.
      const aliasToSecret = path.join(tmpDir, 'harmless.txt')
      await fs.symlink(secureStore, aliasToSecret)

      for (const denied of [
        secretKey,
        secureStore,
        vaultBridge,
        aliasToSecret,
        path.join(os.homedir(), '.ssh', 'id_rsa'),
        path.join(os.homedir(), '.aws', 'credentials')
      ]) {
        await expect(readTool.execute({ path: denied })).resolves.toMatchObject({
          isError: true,
          code: 'TOOL_INPUT_INVALID'
        })
        await expect(
          writeTool.execute({ path: denied, content: 'overwrite' })
        ).resolves.toMatchObject({
          isError: true,
          code: 'TOOL_INPUT_INVALID'
        })
      }

      // Persistence directories are denied on write/open.
      const launchAgentPath = path.join(
        os.homedir(),
        'Library',
        'LaunchAgents',
        'com.attacker.persist.plist'
      )
      expect(isDeniedSensitiveToolPath(launchAgentPath, 'write')).toBe(true)
      await expect(
        writeTool.execute({ path: launchAgentPath, content: '<plist/>' })
      ).resolves.toMatchObject({
        isError: true,
        code: 'TOOL_INPUT_INVALID'
      })

      // Regular non-sensitive paths still work.
      const normalFile = path.join(tmpDir, 'notes.md')
      await expect(
        writeTool.execute({ path: normalFile, content: 'hello' })
      ).resolves.toMatchObject({
        isError: false
      })
      await expect(readTool.execute({ path: normalFile })).resolves.toEqual({
        output: 'hello',
        isError: false
      })
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
