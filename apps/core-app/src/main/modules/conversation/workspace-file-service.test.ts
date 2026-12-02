import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => os.tmpdir() },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  shell: { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }
}))

import { setTemporarySpaceBase } from '../local-ai-cli/workspace-root'
import {
  isBlockedSensitivePath,
  isExecutableFilePath,
  isSafeExternalOpenPath,
  openWorkspaceFileExternal,
  pickWorkspaceFile,
  readWorkspaceFile,
  writeWorkspaceFile
} from './workspace-file-service'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-workspace-file-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  setTemporarySpaceBase(null)
  vi.restoreAllMocks()
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('workspace-file-service', () => {
  it('reads relative HTML files from the conversation temporary space root', async () => {
    const spaceRoot = await makeTempDir()
    const htmlPath = path.join(spaceRoot, 'login.html')
    await fs.writeFile(htmlPath, '<!doctype html><h1>Login</h1>', 'utf-8')

    const result = await readWorkspaceFile(
      { path: 'login.html', conversationId: 'conv-temp-1' },
      { resolveConversationRoot: async () => spaceRoot }
    )

    expect(result.kind).toBe('text')
    expect(result.name).toBe('login.html')
    expect(result.ext).toBe('html')
    expect(result.mimeType).toBe('text/html')
    expect(result.text).toContain('<h1>Login</h1>')
  })

  it('reads directories sorted with folders first', async () => {
    const dir = await makeTempDir()
    await fs.mkdir(path.join(dir, 'sub'))
    await fs.writeFile(path.join(dir, 'b.txt'), 'hello', 'utf-8')
    await fs.writeFile(path.join(dir, 'a.html'), '<p>hi</p>', 'utf-8')

    const result = await readWorkspaceFile({ path: dir }, { allowedRoots: [dir] })

    expect(result.kind).toBe('directory')
    expect(result.entries?.map((e) => e.name)).toEqual(['sub', 'a.html', 'b.txt'])
    expect(result.entries?.[0]?.isDirectory).toBe(true)
  })

  it('classifies binary files with NUL bytes safely without decoding garbage', async () => {
    const dir = await makeTempDir()
    const binPath = path.join(dir, 'archive.dat')
    await fs.writeFile(binPath, Buffer.from([0x89, 0x50, 0x00, 0x47, 0x00, 0x0a]))

    const result = await readWorkspaceFile({ path: binPath }, { allowedRoots: [dir] })

    expect(result.kind).toBe('binary')
    expect(result.text).toBeUndefined()
  })

  it('returns bounded base64 payloads for OOXML Office and media previews, metadata-only for legacy Office, and enforces size caps', async () => {
    const dir = await makeTempDir()
    const docxPath = path.join(dir, 'report.docx')
    const legacyDocPath = path.join(dir, 'legacy.doc')
    const mp3Path = path.join(dir, 'clip.mp3')
    const mp4Path = path.join(dir, 'demo.mp4')
    const hugeVideoPath = path.join(dir, 'huge.mp4')

    const docxBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x14])
    const mp3Bytes = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00])
    const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
    await fs.writeFile(docxPath, docxBytes)
    await fs.writeFile(legacyDocPath, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))
    await fs.writeFile(mp3Path, mp3Bytes)
    await fs.writeFile(mp4Path, mp4Bytes)
    await fs.writeFile(hugeVideoPath, Buffer.alloc(0))
    await fs.truncate(hugeVideoPath, 26 * 1024 * 1024)

    const docxRes = await readWorkspaceFile({ path: docxPath }, { allowedRoots: [dir] })
    expect(docxRes.kind).toBe('binary')
    expect(docxRes.mimeType).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    )
    expect(docxRes.truncated).toBe(false)
    expect(docxRes.base64).toBe(docxBytes.toString('base64'))

    const legacyRes = await readWorkspaceFile({ path: legacyDocPath }, { allowedRoots: [dir] })
    expect(legacyRes.kind).toBe('binary')
    expect(legacyRes.mimeType).toBe('application/msword')
    expect(legacyRes.base64).toBeUndefined()

    const mp3Res = await readWorkspaceFile({ path: mp3Path }, { allowedRoots: [dir] })
    expect(mp3Res.kind).toBe('binary')
    expect(mp3Res.mimeType).toBe('audio/mpeg')
    expect(mp3Res.base64).toBe(mp3Bytes.toString('base64'))

    const mp4Res = await readWorkspaceFile({ path: mp4Path }, { allowedRoots: [dir] })
    expect(mp4Res.kind).toBe('binary')
    expect(mp4Res.mimeType).toBe('video/mp4')
    expect(mp4Res.base64).toBe(mp4Bytes.toString('base64'))

    const hugeRes = await readWorkspaceFile({ path: hugeVideoPath }, { allowedRoots: [dir] })
    expect(hugeRes.kind).toBe('binary')
    expect(hugeRes.mimeType).toBe('video/mp4')
    expect(hugeRes.truncated).toBe(true)
    expect(hugeRes.base64).toBeUndefined()

    expect(isSafeExternalOpenPath(path.join(dir, 'voice.m4a'))).toBe(true)
    expect(isSafeExternalOpenPath(path.join(dir, 'clip.m4v'))).toBe(true)
  })

  it('blocks sensitive credential directories such as ~/.ssh and ~/.aws', async () => {
    const fakeHome = await makeTempDir()
    const sshDir = path.join(fakeHome, '.ssh')
    await fs.mkdir(sshDir)
    const keyPath = path.join(sshDir, 'id_rsa')
    await fs.writeFile(keyPath, 'PRIVATE', 'utf-8')

    expect(isBlockedSensitivePath(keyPath, fakeHome)).toBe(true)
    await expect(
      readWorkspaceFile({ path: keyPath }, { homedir: () => fakeHome, allowedRoots: [fakeHome] })
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')
  })

  it('enforces canonical path containment against ../ escapes and external opens, while allowing user-picked paths', async () => {
    const workspaceRoot = await makeTempDir()
    const outsideDir = await makeTempDir()
    const outsideFile = path.join(outsideDir, 'secret.txt')
    await fs.writeFile(outsideFile, 'outside-secret', 'utf-8')

    const relativeEscape = path.relative(workspaceRoot, outsideFile)
    await expect(
      readWorkspaceFile(
        { path: relativeEscape, conversationId: 'conv-contained' },
        { resolveConversationRoot: async () => workspaceRoot }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')

    await expect(
      openWorkspaceFileExternal(
        { path: outsideFile, conversationId: 'conv-contained' },
        {
          resolveConversationRoot: async () => workspaceRoot,
          openPath: vi.fn(async () => ''),
          showItemInFolder: vi.fn()
        }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')

    // Explicitly picking the outside file via dialog approves it for reading & safe external open.
    const picked = await pickWorkspaceFile(
      {},
      {
        openDialog: vi.fn(async () => ({ canceled: false, filePaths: [outsideFile] })) as never
      }
    )
    expect(picked.path).toBe(await fs.realpath(outsideFile))

    const readApproved = await readWorkspaceFile({ path: outsideFile })
    expect(readApproved.kind).toBe('text')
    expect(readApproved.text).toBe('outside-secret')
  })

  it('rejects symlinks or junctions pointing outside the workspace root', async () => {
    const workspaceRoot = await makeTempDir()
    const outsideDir = await makeTempDir()
    const outsideFile = path.join(outsideDir, 'secret.txt')
    await fs.writeFile(outsideFile, 'outside-secret', 'utf-8')

    const linkTarget = path.join(workspaceRoot, 'escape-link')
    try {
      if (process.platform === 'win32') {
        await fs.symlink(outsideDir, linkTarget, 'junction')
      } else {
        await fs.symlink(outsideFile, linkTarget)
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
        return
      }
      throw error
    }

    const escapeRel =
      process.platform === 'win32' ? path.join('escape-link', 'secret.txt') : 'escape-link'
    await expect(
      readWorkspaceFile(
        { path: escapeRel, conversationId: 'conv-symlink' },
        { resolveConversationRoot: async () => workspaceRoot }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')
  })

  it('opens allowlisted viewer documents externally and reveals executables, .js scripts, and extensionless files', async () => {
    const dir = await makeTempDir()
    const htmlPath = path.join(dir, 'login.html')
    const scriptPath = path.join(dir, 'run.command')
    const jsPath = path.join(dir, 'payload.js')
    const noExtPath = path.join(dir, 'unix-binary')
    await fs.writeFile(htmlPath, '<h1>ok</h1>', 'utf-8')
    await fs.writeFile(scriptPath, '#!/bin/sh\necho hi\n', 'utf-8')
    await fs.writeFile(jsPath, 'console.log("hi")', 'utf-8')
    await fs.writeFile(noExtPath, '#!/bin/sh\necho hi\n', 'utf-8')

    const openPath = vi.fn(async () => '')
    const showItemInFolder = vi.fn()

    expect(isSafeExternalOpenPath(htmlPath)).toBe(true)
    const docRes = await openWorkspaceFileExternal(
      { path: htmlPath },
      { allowedRoots: [dir], openPath, showItemInFolder }
    )
    expect(docRes).toEqual({ opened: true })
    expect(openPath).toHaveBeenCalledOnce()
    expect(showItemInFolder).not.toHaveBeenCalled()

    for (const candidate of [scriptPath, jsPath, noExtPath]) {
      openPath.mockClear()
      showItemInFolder.mockClear()
      expect(isSafeExternalOpenPath(candidate)).toBe(false)
      const res = await openWorkspaceFileExternal(
        { path: candidate },
        { allowedRoots: [dir], openPath, showItemInFolder }
      )
      expect(res).toEqual({ opened: false, revealed: true })
      expect(openPath).not.toHaveBeenCalled()
      expect(showItemInFolder).toHaveBeenCalledOnce()
    }
    expect(isExecutableFilePath(scriptPath)).toBe(true)
  })

  it('writes confined text files atomically and enforces mtime conflict, containment, and sensitive-path guards', async () => {
    const workspaceRoot = await makeTempDir()
    const outsideDir = await makeTempDir()
    const docPath = path.join(workspaceRoot, '无名.md')
    const outsidePath = path.join(outsideDir, 'outside.md')
    await fs.writeFile(docPath, '# 无名\n\n旧文本。\n', 'utf-8')
    await fs.writeFile(outsidePath, 'secret', 'utf-8')

    const initial = await readWorkspaceFile(
      { path: '无名.md', conversationId: 'conv-write-1' },
      { resolveConversationRoot: async () => workspaceRoot }
    )

    const written = await writeWorkspaceFile(
      {
        path: '无名.md',
        content: '# 无名\n\n润色后的文本。\n',
        conversationId: 'conv-write-1',
        expectedMtimeMs: initial.mtimeMs
      },
      { resolveConversationRoot: async () => workspaceRoot }
    )
    expect(written.path).toBe(await fs.realpath(docPath))
    expect(written.size).toBeGreaterThan(0)
    expect(await fs.readFile(docPath, 'utf-8')).toBe('# 无名\n\n润色后的文本。\n')

    // Stale expectedMtimeMs rejects without overwriting newer content.
    await expect(
      writeWorkspaceFile(
        {
          path: '无名.md',
          content: '# 无名\n\n过期覆盖\n',
          conversationId: 'conv-write-1',
          expectedMtimeMs: initial.mtimeMs - 5000
        },
        { resolveConversationRoot: async () => workspaceRoot }
      )
    ).rejects.toThrow('WORKSPACE_FILE_CONFLICT')
    expect(await fs.readFile(docPath, 'utf-8')).toBe('# 无名\n\n润色后的文本。\n')

    // Escaping workspace root is forbidden.
    await expect(
      writeWorkspaceFile(
        {
          path: outsidePath,
          content: 'hacked',
          conversationId: 'conv-write-1'
        },
        { resolveConversationRoot: async () => workspaceRoot }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')

    // Sensitive paths are forbidden even inside allowed roots.
    const fakeHome = await makeTempDir()
    const sshDir = path.join(fakeHome, '.ssh')
    await fs.mkdir(sshDir)
    const sshKey = path.join(sshDir, 'config')
    await fs.writeFile(sshKey, 'Host *', 'utf-8')
    await expect(
      writeWorkspaceFile(
        { path: sshKey, content: 'changed' },
        { homedir: () => fakeHome, allowedRoots: [fakeHome] }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')
  })

  it('rejects writeWorkspaceFile for files only authorized via pickWorkspaceFile preview allowlist', async () => {
    const workspaceRoot = await makeTempDir()
    const outsideDir = await makeTempDir()
    const outsideFile = path.join(outsideDir, 'picked-outside.md')
    await fs.writeFile(outsideFile, 'original-outside', 'utf-8')

    const picked = await pickWorkspaceFile(
      {},
      {
        openDialog: vi.fn(async () => ({ canceled: false, filePaths: [outsideFile] })) as never
      }
    )
    expect(picked.path).toBe(await fs.realpath(outsideFile))

    // Reading remains permitted for preview.
    const preview = await readWorkspaceFile({ path: outsideFile })
    expect(preview.kind).toBe('text')
    expect(preview.text).toBe('original-outside')

    // Writing must still be forbidden regardless of conversation context.
    await expect(writeWorkspaceFile({ path: outsideFile, content: 'tampered' })).rejects.toThrow(
      'WORKSPACE_FILE_FORBIDDEN'
    )

    await expect(
      writeWorkspaceFile(
        { path: outsideFile, content: 'tampered', conversationId: 'conv-other' },
        { resolveConversationRoot: async () => workspaceRoot }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')

    expect(await fs.readFile(outsideFile, 'utf-8')).toBe('original-outside')
  })

  it('serializes concurrent guarded writes so only one succeeds and the second fails with WORKSPACE_FILE_CONFLICT', async () => {
    const workspaceRoot = await makeTempDir()
    const docPath = path.join(workspaceRoot, 'concurrent.md')
    await fs.writeFile(docPath, 'base content\n', 'utf-8')

    const initial = await readWorkspaceFile(
      { path: 'concurrent.md', conversationId: 'conv-lock' },
      { resolveConversationRoot: async () => workspaceRoot }
    )

    const [first, second] = await Promise.allSettled([
      writeWorkspaceFile(
        {
          path: 'concurrent.md',
          content: 'writer-one-content\n',
          conversationId: 'conv-lock',
          expectedMtimeMs: initial.mtimeMs
        },
        { resolveConversationRoot: async () => workspaceRoot }
      ),
      writeWorkspaceFile(
        {
          path: 'concurrent.md',
          content: 'writer-two-content\n',
          conversationId: 'conv-lock',
          expectedMtimeMs: initial.mtimeMs
        },
        { resolveConversationRoot: async () => workspaceRoot }
      )
    ])

    const outcomes = [first, second]
    const fulfilled = outcomes.filter((r) => r.status === 'fulfilled')
    const rejected = outcomes.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/WORKSPACE_FILE_CONFLICT/)

    const diskContent = await fs.readFile(docPath, 'utf-8')
    const expectedWinner =
      first.status === 'fulfilled' ? 'writer-one-content\n' : 'writer-two-content\n'
    expect(diskContent).toBe(expectedWinner)
  })

  it('returns staged file size and mtimeMs rather than racing with post-rename external overwrites', async () => {
    const workspaceRoot = await makeTempDir()
    const docPath = path.join(workspaceRoot, 'staged-stat.md')
    await fs.writeFile(docPath, 'seed', 'utf-8')
    const canonical = await fs.realpath(docPath)

    const ourContent = 'short-our-write\n'
    const externalContent = 'external-concurrent-writer-payload-that-is-much-longer-than-ours\n'
    const futureTimeMs = Date.now() + 60_000

    const realRename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (oldPath, newPath) => {
      await realRename(oldPath, newPath)
      if (String(newPath) === canonical) {
        await fs.writeFile(canonical, externalContent, 'utf-8')
        const futureSec = futureTimeMs / 1000
        await fs.utimes(canonical, futureSec, futureSec)
      }
    })

    const result = await writeWorkspaceFile(
      { path: 'staged-stat.md', content: ourContent, conversationId: 'conv-staged' },
      { resolveConversationRoot: async () => workspaceRoot }
    )

    expect(result.size).toBe(Buffer.byteLength(ourContent, 'utf-8'))
    expect(result.mtimeMs).toBeLessThan(futureTimeMs - 10_000)
  })

  it('allows forked or sibling temporary-space conversations and blank space previews to access files under tuff-spaces while blocking escapes and project crossover', async () => {
    const tempBase = await makeTempDir()
    setTemporarySpaceBase(tempBase)
    const sourceSpace = path.join(tempBase, 'tuff-spaces', 'conv-source')
    await fs.mkdir(sourceSpace, { recursive: true })
    const docPath = path.join(sourceSpace, '无名.md')
    await fs.writeFile(docPath, '# 无名\n\n星光不动。\n', 'utf-8')

    // Outside file next to tuff-spaces must remain blocked.
    const outsideFile = path.join(tempBase, 'outside.md')
    await fs.writeFile(outsideFile, 'outside', 'utf-8')

    // Symlink inside tuff-spaces pointing outside must remain blocked.
    const escapeLink = path.join(sourceSpace, 'escape-link.md')
    if (process.platform !== 'win32') {
      await fs.symlink(outsideFile, escapeLink)
    }

    // Forked / sibling conversation in Temporary Space (successful lookup returns null / no projectId).
    const lookupTemporary = async () => null
    const readFromFork = await readWorkspaceFile(
      {
        path: docPath,
        conversationId: 'conv-forked'
      },
      { getConversation: lookupTemporary }
    )
    expect(readFromFork.kind).toBe('text')
    expect(readFromFork.name).toBe('无名.md')
    expect(readFromFork.text).toContain('星光不动')

    const writtenFromFork = await writeWorkspaceFile(
      {
        path: docPath,
        content: '# 无名\n\n扩写后的正文。\n',
        conversationId: 'conv-forked',
        expectedMtimeMs: readFromFork.mtimeMs
      },
      { getConversation: lookupTemporary }
    )
    expect(writtenFromFork.size).toBeGreaterThan(0)

    const openPath = vi.fn(async () => '')
    const openRes = await openWorkspaceFileExternal(
      { path: docPath, conversationId: 'conv-forked' },
      { getConversation: lookupTemporary, openPath, showItemInFolder: vi.fn() }
    )
    expect(openRes).toEqual({ opened: true })
    expect(openPath).toHaveBeenCalledOnce()

    // Blank Temporary Space / tuff://preview without conversationId can also read tuff-spaces files
    // and active registered project roots, while rejecting unregistered directories.
    const readWithoutConv = await readWorkspaceFile({ path: docPath, conversationId: null })
    expect(readWithoutConv.kind).toBe('text')
    expect(readWithoutConv.text).toContain('扩写后的正文')

    const registeredProject = await makeTempDir()
    const projectFile = path.join(registeredProject, 'README.md')
    await fs.writeFile(projectFile, '# Project\n', 'utf-8')
    const readProjectWithoutConv = await readWorkspaceFile(
      { path: projectFile, conversationId: null },
      { listProjectRoots: async () => [registeredProject] }
    )
    expect(readProjectWithoutConv.kind).toBe('text')
    expect(readProjectWithoutConv.text).toBe('# Project\n')

    // Escaping tuff-spaces directly or via symlink remains forbidden.
    await expect(
      readWorkspaceFile(
        { path: outsideFile, conversationId: 'conv-forked' },
        { getConversation: lookupTemporary }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')
    await expect(
      readWorkspaceFile(
        { path: outsideFile, conversationId: null },
        { listProjectRoots: async () => [registeredProject] }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')
    if (process.platform !== 'win32') {
      await expect(
        readWorkspaceFile(
          { path: escapeLink, conversationId: 'conv-forked' },
          { getConversation: lookupTemporary }
        )
      ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')
    }

    // A conversation bound to a specific project must stay confined to that project root.
    const projectRoot = await makeTempDir()
    await expect(
      readWorkspaceFile(
        { path: docPath, conversationId: 'conv-project' },
        {
          resolveConversationContext: async () => ({ isProject: true, root: projectRoot })
        }
      )
    ).rejects.toThrow('WORKSPACE_FILE_FORBIDDEN')

    // A conversation lookup failure must propagate and never fall through to grant tuff-spaces.
    const failingLookup = async () => {
      throw new Error('DB_LOOKUP_FAILED')
    }
    await expect(
      readWorkspaceFile(
        { path: docPath, conversationId: 'conv-project' },
        { getConversation: failingLookup }
      )
    ).rejects.toThrow('DB_LOOKUP_FAILED')
    await expect(
      writeWorkspaceFile(
        { path: docPath, content: 'should-not-write', conversationId: 'conv-project' },
        { getConversation: failingLookup }
      )
    ).rejects.toThrow('DB_LOOKUP_FAILED')
  })
})
