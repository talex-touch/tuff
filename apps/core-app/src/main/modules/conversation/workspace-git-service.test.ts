import type { WorkspaceEditorId } from '@talex-touch/utils/transport/sdk/domains/workspace-git'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../local-ai-cli/workspace-root', () => ({
  peekConversationWorkspaceRoot: () => undefined
}))

vi.mock('../project/project-store', () => ({
  getProject: () => null
}))

vi.mock('./conversation-store', () => ({
  getConversation: () => null
}))

import {
  assertSafeRepoRelativePath,
  checkoutWorkspaceGitBranch,
  commitWorkspaceGitChanges,
  deleteWorkspaceGitBranch,
  detectInstalledWorkspaceEditors,
  discardWorkspaceGitFile,
  extractCommitPrNumber,
  fetchWorkspaceGit,
  initWorkspaceGitRepo,
  isValidBranchName,
  isValidRemoteName,
  listWorkspaceGitBranches,
  openWorkspaceInEditor,
  parseGitRemoteUrl,
  parseRemotesOutput,
  pullWorkspaceGit,
  pushWorkspaceGit,
  readWorkspaceContextSnapshot,
  readWorkspaceGitCommitFiles,
  readWorkspaceGitDiff,
  readWorkspaceGitLog,
  readWorkspaceGitStatus,
  removeWorkspaceGitRemote,
  renameWorkspaceGitBranch,
  resolveCommitAuthorAvatarUrl,
  saveWorkspaceGitRemote,
  setWorkspaceGitBranchUpstream,
  stageWorkspaceGitFiles,
  unstageWorkspaceGitFiles
} from './workspace-git-service'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      LC_ALL: 'C',
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
  return stdout
}

async function initTempRepo(root: string): Promise<void> {
  await git(root, ['init', '-b', 'main'])
  await git(root, ['config', 'user.name', 'Test Author'])
  await git(root, ['config', 'user.email', 'test@example.com'])
  await git(root, ['config', 'commit.gpgsign', 'false'])
  await git(root, ['config', 'tag.gpgsign', 'false'])
}

describe('workspace-git-service', () => {
  const tempDirs: string[] = []

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('validates repo-relative paths and branch names against injection and traversal', () => {
    expect(assertSafeRepoRelativePath('/repo', 'src/index.ts')).toBe('src/index.ts')
    expect(assertSafeRepoRelativePath('/repo', ' notes.txt')).toBe(' notes.txt')
    expect(assertSafeRepoRelativePath('/repo', '..notes.txt')).toBe('..notes.txt')
    expect(() => assertSafeRepoRelativePath('/repo', '../secret.txt')).toThrow(
      'GIT_PATH_OUTSIDE_REPO'
    )
    expect(() => assertSafeRepoRelativePath('/repo', '/etc/passwd')).toThrow(
      'GIT_PATH_OUTSIDE_REPO'
    )
    expect(isValidBranchName('task/feat/git-panel')).toBe(true)
    expect(isValidBranchName('-bad-flag')).toBe(false)
    expect(isValidBranchName('a..b')).toBe(false)
    expect(isValidBranchName('has space')).toBe(false)
  })

  it('reports non-repository directories cleanly', async () => {
    const plainDir = await makeTempDir('tuff-git-nonrepo-')
    const status = await readWorkspaceGitStatus({ cwd: plainDir })
    expect(status.available).toBe(true)
    expect(status.isRepo).toBe(false)
    expect(status.files).toEqual([])
  })

  it('supports unborn repo status/unstage, diff, stage, discard, commit, branches, and log', async () => {
    const repo = await makeTempDir('tuff-git-repo-')
    await initTempRepo(repo)

    // Unborn repository handles log and staging/unstaging cleanly.
    const emptyLog = await readWorkspaceGitLog({ cwd: repo })
    expect(emptyLog.commits).toEqual([])

    await fs.writeFile(path.join(repo, 'hello.txt'), 'line 1\nline 2\n', 'utf8')
    const untrackedDiff = await readWorkspaceGitDiff({
      cwd: repo,
      path: 'hello.txt',
      untracked: true
    })
    expect(untrackedDiff.empty).toBe(false)
    expect(untrackedDiff.additions).toBe(2)
    expect(untrackedDiff.diff).toContain('+line 1')

    const stagedFirst = await stageWorkspaceGitFiles({ cwd: repo, paths: ['hello.txt'] })
    expect(stagedFirst.ok).toBe(true)
    expect(stagedFirst.status?.stagedCount).toBe(1)

    const unstagedFirst = await unstageWorkspaceGitFiles({ cwd: repo, paths: ['hello.txt'] })
    expect(unstagedFirst.ok).toBe(true)
    expect(unstagedFirst.status?.stagedCount).toBe(0)
    expect(unstagedFirst.status?.untrackedCount).toBe(1)

    // Stage and commit initial file.
    await stageWorkspaceGitFiles({ cwd: repo, all: true })
    const committed = await commitWorkspaceGitChanges({ cwd: repo, message: 'Initial commit' })
    expect(committed.ok).toBe(true)
    expect(committed.status?.files).toHaveLength(0)

    const logAfter = await readWorkspaceGitLog({ cwd: repo })
    expect(logAfter.commits).toHaveLength(1)
    expect(logAfter.commits[0]!.subject).toBe('Initial commit')
    expect(logAfter.commits[0]!.authorEmail).toBe('test@example.com')
    // Gravatar SHA-256 is enabled by default for standard emails (with explicit opt-out supported).
    expect(logAfter.commits[0]!.avatarUrl).toMatch(
      /^https:\/\/www\.gravatar\.com\/avatar\/[a-f0-9]{64}\?s=64&d=404$/
    )

    expect(resolveCommitAuthorAvatarUrl('  Test@Example.com ')).toBe(
      resolveCommitAuthorAvatarUrl('test@example.com')
    )
    expect(resolveCommitAuthorAvatarUrl('test@example.com')).toMatch(
      /^https:\/\/www\.gravatar\.com\/avatar\/[a-f0-9]{64}\?s=64&d=404$/
    )
    expect(
      resolveCommitAuthorAvatarUrl('test@example.com', { allowGravatar: false })
    ).toBeUndefined()
    expect(resolveCommitAuthorAvatarUrl('424242+TalexDreamSoul@users.noreply.github.com')).toBe(
      'https://avatars.githubusercontent.com/u/424242?s=64'
    )
    expect(resolveCommitAuthorAvatarUrl('octocat@users.noreply.github.com')).toBe(
      'https://github.com/octocat.png?size=64'
    )
    expect(resolveCommitAuthorAvatarUrl('not-an-email')).toBeUndefined()

    // Modify tracked file -> inspect diff -> discard restores original content.
    await fs.writeFile(path.join(repo, 'hello.txt'), 'line 1\nchanged\n', 'utf8')
    const worktreeDiff = await readWorkspaceGitDiff({ cwd: repo, path: 'hello.txt' })
    expect(worktreeDiff.additions).toBe(1)
    expect(worktreeDiff.deletions).toBe(1)
    expect(worktreeDiff.diff).toContain('+changed')

    // Refuses to delete a tracked file if untracked: true is mistakenly passed.
    const wrongDiscard = await discardWorkspaceGitFile({
      cwd: repo,
      path: 'hello.txt',
      untracked: true
    })
    expect(wrongDiscard.ok).toBe(false)

    const restored = await discardWorkspaceGitFile({ cwd: repo, path: 'hello.txt' })
    expect(restored.ok).toBe(true)
    expect(await fs.readFile(path.join(repo, 'hello.txt'), 'utf8')).toBe('line 1\nline 2\n')

    // Untracked file discard removes the untracked file safely.
    await fs.writeFile(path.join(repo, 'scratch.tmp'), 'temp', 'utf8')
    const removedUntracked = await discardWorkspaceGitFile({
      cwd: repo,
      path: 'scratch.tmp',
      untracked: true
    })
    expect(removedUntracked.ok).toBe(true)
    await expect(fs.stat(path.join(repo, 'scratch.tmp'))).rejects.toThrow()

    // Branch creation & switching.
    const created = await checkoutWorkspaceGitBranch({
      cwd: repo,
      branch: 'feat/sidebar-git',
      create: true
    })
    expect(created.ok).toBe(true)
    expect(created.status?.branch).toBe('feat/sidebar-git')

    const branchList = await listWorkspaceGitBranches({ cwd: repo })
    expect(branchList.current).toBe('feat/sidebar-git')
    expect(branchList.branches.map((b) => b.name)).toContain('main')
    expect(branchList.branches.map((b) => b.name)).toContain('feat/sidebar-git')

    const switchedBack = await checkoutWorkspaceGitBranch({ cwd: repo, branch: 'main' })
    expect(switchedBack.ok).toBe(true)
    expect(switchedBack.status?.branch).toBe('main')

    // Preview commits on another branch via `ref` without switching HEAD, and reject invalid refs.
    await checkoutWorkspaceGitBranch({ cwd: repo, branch: 'feat/sidebar-git' })
    await fs.writeFile(path.join(repo, 'feature.txt'), 'feat\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repo, all: true })
    await commitWorkspaceGitChanges({ cwd: repo, message: 'Feature-only commit' })
    await checkoutWorkspaceGitBranch({ cwd: repo, branch: 'main' })

    const previewLog = await readWorkspaceGitLog({ cwd: repo, ref: 'feat/sidebar-git', limit: 5 })
    expect(previewLog.commits[0]!.subject).toBe('Feature-only commit')

    const badRefLog = await readWorkspaceGitLog({ cwd: repo, ref: '--exec=evil' })
    expect(badRefLog.commits).toEqual([])
    expect(badRefLog.error).toBeTruthy()
  }, 15_000)

  it('supports push, fetch, and pull against a bare remote repository', async () => {
    const bare = await makeTempDir('tuff-git-bare-')
    const repoA = await makeTempDir('tuff-git-a-')
    const repoB = await makeTempDir('tuff-git-b-')

    await git(bare, ['init', '--bare', '-b', 'main'])
    await initTempRepo(repoA)
    await git(repoA, ['remote', 'add', 'origin', bare])

    await fs.writeFile(path.join(repoA, 'README.md'), '# Tuff\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repoA, all: true })
    await commitWorkspaceGitChanges({ cwd: repoA, message: 'Add readme' })

    const pushed = await pushWorkspaceGit({ cwd: repoA, setUpstream: true })
    expect(pushed.ok).toBe(true)
    expect(pushed.status?.upstream).toBe('origin/main')
    expect(pushed.status?.ahead).toBe(0)

    // Clone into repoB and push a second commit, then fetch & pull from repoA.
    await git(repoB, ['clone', bare, '.'])
    await git(repoB, ['config', 'user.name', 'Test Author'])
    await git(repoB, ['config', 'user.email', 'test@example.com'])
    await git(repoB, ['config', 'commit.gpgsign', 'false'])
    await git(repoB, ['config', 'tag.gpgsign', 'false'])
    await fs.writeFile(path.join(repoB, 'notes.txt'), 'from remote\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repoB, all: true })
    await commitWorkspaceGitChanges({ cwd: repoB, message: 'Remote commit' })
    const pushedB = await pushWorkspaceGit({ cwd: repoB })
    expect(pushedB.ok).toBe(true)

    const fetchedA = await fetchWorkspaceGit({ cwd: repoA })
    expect(fetchedA.ok).toBe(true)
    expect(fetchedA.status?.behind).toBe(1)

    const pulledA = await pullWorkspaceGit({ cwd: repoA })
    expect(pulledA.ok).toBe(true)
    expect(pulledA.status?.behind).toBe(0)
    expect(await fs.readFile(path.join(repoA, 'notes.txt'), 'utf8')).toBe('from remote\n')
  }, 15_000)

  it('handles unborn edited unstage, literal pathspecs, nonrecursive directory guard, symlink diff containment, missing branch checkout, and pushRemote', async () => {
    const repo = await makeTempDir('tuff-git-hardened-')
    const outside = await makeTempDir('tuff-git-outside-')
    const barePrimary = await makeTempDir('tuff-git-remote-a-')
    const bareSecondary = await makeTempDir('tuff-git-remote-b-')
    await initTempRepo(repo)
    await git(barePrimary, ['init', '--bare', '-b', 'main'])
    await git(bareSecondary, ['init', '--bare', '-b', 'main'])

    // Stage a new file, edit it before the first commit, then unstage without losing edits.
    await fs.writeFile(path.join(repo, 'first.txt'), 'v1\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repo, paths: ['first.txt'] })
    await fs.writeFile(path.join(repo, 'first.txt'), 'v2-edited\n', 'utf8')
    const unstagedEdited = await unstageWorkspaceGitFiles({ cwd: repo, paths: ['first.txt'] })
    expect(unstagedEdited.ok).toBe(true)
    expect(await fs.readFile(path.join(repo, 'first.txt'), 'utf8')).toBe('v2-edited\n')

    // Commit files including glob-like filename `draft[1].txt` and `draft1.txt`.
    await fs.writeFile(path.join(repo, 'draft[1].txt'), 'bracket\n', 'utf8')
    await fs.writeFile(path.join(repo, 'draft1.txt'), 'plain\n', 'utf8')
    await fs.writeFile(path.join(repo, '.gitignore'), 'scratch/keep.db\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repo, all: true })
    await commitWorkspaceGitChanges({ cwd: repo, message: 'Seed' })

    // Literal pathspec discard on `draft[1].txt` must not touch `draft1.txt`.
    await fs.writeFile(path.join(repo, 'draft[1].txt'), 'bracket-mod\n', 'utf8')
    await fs.writeFile(path.join(repo, 'draft1.txt'), 'plain-mod\n', 'utf8')
    const discardBracket = await discardWorkspaceGitFile({ cwd: repo, path: 'draft[1].txt' })
    expect(discardBracket.ok).toBe(true)
    expect(await fs.readFile(path.join(repo, 'draft[1].txt'), 'utf8')).toBe('bracket\n')
    expect(await fs.readFile(path.join(repo, 'draft1.txt'), 'utf8')).toBe('plain-mod\n')

    // Never recursively delete an untracked directory (preserving ignored files inside).
    await fs.mkdir(path.join(repo, 'scratch'))
    await fs.writeFile(path.join(repo, 'scratch', 'draft.txt'), 'tmp', 'utf8')
    await fs.writeFile(path.join(repo, 'scratch', 'keep.db'), 'db', 'utf8')
    const dirDiscard = await discardWorkspaceGitFile({
      cwd: repo,
      path: 'scratch',
      untracked: true
    })
    expect(dirDiscard.ok).toBe(false)
    expect(await fs.readFile(path.join(repo, 'scratch', 'keep.db'), 'utf8')).toBe('db')

    // Untracked symlink preview must render link target, never outside file contents.
    const secretFile = path.join(outside, 'secret.txt')
    await fs.writeFile(secretFile, 'TOP-SECRET-CONTENT', 'utf8')
    await fs.symlink(secretFile, path.join(repo, 'escape-link'))
    const linkDiff = await readWorkspaceGitDiff({
      cwd: repo,
      path: 'escape-link',
      untracked: true
    })
    expect(linkDiff.diff).toContain('120000')
    expect(linkDiff.diff).not.toContain('TOP-SECRET-CONTENT')

    // Missing branch matching tracked file name must fail closed without restoring edits.
    const missingBranch = await checkoutWorkspaceGitBranch({ cwd: repo, branch: 'draft1.txt' })
    expect(missingBranch.ok).toBe(false)
    expect(await fs.readFile(path.join(repo, 'draft1.txt'), 'utf8')).toBe('plain-mod\n')

    // Multiple remotes fail closed unless branch pushRemote or remote.pushDefault is set.
    await git(repo, ['remote', 'add', 'alpha', barePrimary])
    await git(repo, ['remote', 'add', 'beta', bareSecondary])
    const ambiguousPush = await pushWorkspaceGit({ cwd: repo, setUpstream: true })
    expect(ambiguousPush.ok).toBe(false)

    await git(repo, ['config', 'branch.main.pushRemote', 'beta'])
    const configuredPush = await pushWorkspaceGit({ cwd: repo, setUpstream: true })
    expect(configuredPush.ok).toBe(true)
    expect(configuredPush.status?.upstream).toBe('beta/main')
  }, 15_000)

  it('parses remote provider/domain URLs safely and supports editing branches and remotes', async () => {
    expect(isValidRemoteName('origin')).toBe(true)
    expect(isValidRemoteName('fork-crosery')).toBe(true)
    expect(isValidRemoteName('-bad')).toBe(false)
    expect(isValidRemoteName('a/b')).toBe(false)

    expect(parseGitRemoteUrl('git@github.com:talex-touch/tuff.git')).toMatchObject({
      provider: 'github',
      host: 'github.com',
      displayLabel: 'GitHub',
      webUrl: 'https://github.com/talex-touch/tuff',
      hasCredentials: false
    })
    expect(parseGitRemoteUrl('https://user:secret@github.com/talex-touch/tuff.git')).toMatchObject({
      provider: 'github',
      displayLabel: 'GitHub',
      safeUrl: 'https://github.com/talex-touch/tuff.git',
      webUrl: 'https://github.com/talex-touch/tuff',
      hasCredentials: true
    })
    expect(parseGitRemoteUrl('git@g.ktvsky.com:team/tuff.git')).toMatchObject({
      provider: 'custom',
      host: 'g.ktvsky.com',
      displayLabel: 'g.ktvsky.com',
      webUrl: 'https://g.ktvsky.com/team/tuff'
    })
    expect(parseGitRemoteUrl('ssh://git@g.ktvsky.com:2222/team/tuff.git')).toMatchObject({
      provider: 'custom',
      host: 'g.ktvsky.com',
      displayLabel: 'g.ktvsky.com',
      webUrl: 'https://g.ktvsky.com/team/tuff'
    })
    const workmacParsed = parseGitRemoteUrl('workmac:/Users/dev/repo')
    expect(workmacParsed).toMatchObject({
      provider: 'custom',
      host: 'workmac',
      displayLabel: 'workmac'
    })
    expect(workmacParsed.webUrl).toBeUndefined()

    const localParsed = parseGitRemoteUrl('/tmp/bare-repo.git')
    expect(localParsed).toMatchObject({
      provider: 'local',
      displayLabel: 'Local'
    })
    expect(localParsed.webUrl).toBeUndefined()

    const bare = await makeTempDir('tuff-git-edit-bare-')
    const repo = await makeTempDir('tuff-git-edit-repo-')
    await git(bare, ['init', '--bare', '-b', 'main'])
    await initTempRepo(repo)
    await fs.writeFile(path.join(repo, 'app.txt'), 'init\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repo, all: true })
    await commitWorkspaceGitChanges({ cwd: repo, message: 'Init' })

    // Add remote, fetch/push, inspect remotes list, rename/edit remote, remove remote.
    const addedRemote = await saveWorkspaceGitRemote({
      cwd: repo,
      mode: 'add',
      name: 'upstream',
      fetchUrl: bare
    })
    expect(addedRemote.ok).toBe(true)

    const pushed = await pushWorkspaceGit({ cwd: repo, setUpstream: true })
    expect(pushed.ok).toBe(true)

    const fetchedOne = await fetchWorkspaceGit({ cwd: repo, remote: 'upstream' })
    expect(fetchedOne.ok).toBe(true)

    const editedRemote = await saveWorkspaceGitRemote({
      cwd: repo,
      mode: 'edit',
      originalName: 'upstream',
      name: 'origin',
      fetchUrl: bare
    })
    expect(editedRemote.ok).toBe(true)

    const listed = await listWorkspaceGitBranches({ cwd: repo })
    expect(listed.remotes?.some((r) => r.name === 'origin' && r.provider === 'local')).toBe(true)

    // Create, rename, set/unset upstream, and delete local branch (refusing current branch).
    await checkoutWorkspaceGitBranch({ cwd: repo, branch: 'feat/old', create: true })
    await checkoutWorkspaceGitBranch({ cwd: repo, branch: 'main' })

    const renamed = await renameWorkspaceGitBranch({
      cwd: repo,
      oldName: 'feat/old',
      newName: 'feat/renamed'
    })
    expect(renamed.ok).toBe(true)

    const setUp = await setWorkspaceGitBranchUpstream({
      cwd: repo,
      branch: 'feat/renamed',
      upstream: 'origin/main'
    })
    expect(setUp.ok).toBe(true)

    const unsetUp = await setWorkspaceGitBranchUpstream({
      cwd: repo,
      branch: 'feat/renamed',
      upstream: null
    })
    expect(unsetUp.ok).toBe(true)

    const deleteCurrent = await deleteWorkspaceGitBranch({ cwd: repo, branch: 'main' })
    expect(deleteCurrent.ok).toBe(false)

    const deleted = await deleteWorkspaceGitBranch({ cwd: repo, branch: 'feat/renamed' })
    expect(deleted.ok).toBe(true)

    const removedRemote = await removeWorkspaceGitRemote({ cwd: repo, name: 'origin' })
    expect(removedRemote.ok).toBe(true)

    // Also cleans up stale remote-tracking refs when `.git/config` has no matching remote entry.
    const headOid = (await git(repo, ['rev-parse', 'HEAD'])).trim()
    await git(repo, ['update-ref', 'refs/remotes/workmac/agent', headOid])
    const prunedStale = await removeWorkspaceGitRemote({ cwd: repo, name: 'workmac' })
    expect(prunedStale.ok).toBe(true)
    const afterPrune = await listWorkspaceGitBranches({ cwd: repo })
    expect(afterPrune.branches.some((b) => b.name === 'workmac/agent')).toBe(false)
  }, 15_000)

  it('redacts non-HTTP credentials, handles partial-clone remotes, tag/branch collisions, pushurl unset, and safe stale ref pruning', async () => {
    // Redact passwords across FTP/SSH/SCP protocols while leaving username-only SSH usable.
    expect(parseGitRemoteUrl('ftp://alice:s3cr3t@files.example.com/repo.git')).toMatchObject({
      safeUrl: 'ftp://files.example.com/repo.git',
      hasCredentials: true
    })
    expect(parseGitRemoteUrl('ssh://git:s3cr3t@g.ktvsky.com:2222/team/tuff.git')).toMatchObject({
      safeUrl: 'ssh://git@g.ktvsky.com:2222/team/tuff.git',
      hasCredentials: true
    })
    expect(parseGitRemoteUrl('ssh://git@g.ktvsky.com:2222/team/tuff.git')).toMatchObject({
      safeUrl: 'ssh://git@g.ktvsky.com:2222/team/tuff.git',
      hasCredentials: false
    })
    expect(parseGitRemoteUrl('git:s3cr3t@github.com:talex-touch/tuff.git')).toMatchObject({
      safeUrl: 'git@github.com:talex-touch/tuff.git',
      hasCredentials: true
    })

    // Partial-clone filter suffix in `git remote -v` must not corrupt fetchUrl.
    const parsedPartial = parseRemotesOutput(
      [
        'origin\thttps://github.com/talex-touch/tuff.git (fetch) [blob:none]',
        'origin\thttps://github.com/talex-touch/tuff.git (push)'
      ].join('\n')
    )
    expect(parsedPartial).toHaveLength(1)
    expect(parsedPartial[0]!.fetchUrl).toBe('https://github.com/talex-touch/tuff.git')
    expect(parsedPartial[0]!.pushUrl).toBe('https://github.com/talex-touch/tuff.git')

    const bare = await makeTempDir('tuff-git-edge-bare-')
    const barePush = await makeTempDir('tuff-git-edge-push-')
    const repo = await makeTempDir('tuff-git-edge-repo-')
    await git(bare, ['init', '--bare', '-b', 'main'])
    await git(barePush, ['init', '--bare', '-b', 'main'])
    await initTempRepo(repo)
    await fs.writeFile(path.join(repo, 'index.txt'), 'init\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repo, all: true })
    await commitWorkspaceGitChanges({ cwd: repo, message: 'Initial' })

    // Create a tag with the exact same name as local branch `main`; listWorkspaceGitBranches
    // must still emit canonical name `main` + `fullRef: 'refs/heads/main'` (never `heads/main`).
    await git(repo, ['tag', 'main'])
    const branchList = await listWorkspaceGitBranches({ cwd: repo })
    const mainEntry = branchList.branches.find(
      (b) => !b.isRemote && b.fullRef === 'refs/heads/main'
    )
    expect(mainEntry?.name).toBe('main')
    expect(mainEntry?.fullRef).toBe('refs/heads/main')

    // Clearing pushUrl with `""` removes `remote.<name>.pushurl` rather than writing fetchUrl.
    await saveWorkspaceGitRemote({
      cwd: repo,
      mode: 'add',
      name: 'origin',
      fetchUrl: bare,
      pushUrl: barePush
    })
    const beforeUnset = (await git(repo, ['config', '--get', 'remote.origin.pushurl'])).trim()
    expect(beforeUnset).toBe(barePush)
    const clearedPush = await saveWorkspaceGitRemote({
      cwd: repo,
      mode: 'edit',
      originalName: 'origin',
      name: 'origin',
      fetchUrl: bare,
      pushUrl: ''
    })
    expect(clearedPush.ok).toBe(true)
    await expect(git(repo, ['config', '--get', 'remote.origin.pushurl'])).rejects.toThrow()

    // Deleting a stale symbolic ref must NOT follow the symref and delete the local target branch.
    await git(repo, ['symbolic-ref', 'refs/remotes/ghost/HEAD', 'refs/heads/main'])
    const prunedSymref = await removeWorkspaceGitRemote({ cwd: repo, name: 'ghost' })
    expect(prunedSymref.ok).toBe(true)
    const mainStillExists = (await git(repo, ['show-ref', '--verify', 'refs/heads/main'])).trim()
    expect(mainStillExists).toContain('refs/heads/main')

    // Stale-ref pruning must NOT delete refs belonging to a configured remote sharing a prefix (`foo/bar`).
    const headOid = (await git(repo, ['rev-parse', 'HEAD'])).trim()
    await git(repo, ['remote', 'add', 'foo/bar', bare])
    await git(repo, ['update-ref', 'refs/remotes/foo/bar/main', headOid])
    const removePrefix = await removeWorkspaceGitRemote({ cwd: repo, name: 'foo' })
    expect(removePrefix.ok).toBe(false)
    const protectedRef = (
      await git(repo, ['show-ref', '--verify', 'refs/remotes/foo/bar/main'])
    ).trim()
    expect(protectedRef).toContain('refs/remotes/foo/bar/main')
  }, 15_000)

  it('collects stacked branch commit authors and reads per-commit file trees and file diffs', async () => {
    const repo = await makeTempDir('tuff-git-commit-tree-')
    await initTempRepo(repo)

    await fs.mkdir(path.join(repo, 'src', 'ui'), { recursive: true })
    await fs.writeFile(path.join(repo, 'src', 'ui', 'panel.ts'), 'export const a = 1\n', 'utf8')
    await fs.writeFile(path.join(repo, 'README.md'), '# Hello\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repo, all: true })
    await commitWorkspaceGitChanges({ cwd: repo, message: 'Initial files' })

    // Second commit by a different author modifies one file and adds another.
    await fs.writeFile(
      path.join(repo, 'src', 'ui', 'panel.ts'),
      'export const a = 2\nexport const b = 3\n',
      'utf8'
    )
    await fs.writeFile(path.join(repo, 'src', 'ui', 'footer.ts'), 'export const f = true\n', 'utf8')
    await stageWorkspaceGitFiles({ cwd: repo, all: true })
    await execFileAsync('git', ['commit', '-m', 'Add footer and update panel'], {
      cwd: repo,
      env: {
        ...process.env,
        LC_ALL: 'C',
        GIT_AUTHOR_NAME: 'Alice Dev',
        GIT_AUTHOR_EMAIL: '4242+alice@users.noreply.github.com',
        GIT_COMMITTER_NAME: 'Alice Dev',
        GIT_COMMITTER_EMAIL: '4242+alice@users.noreply.github.com'
      }
    })

    const listed = await listWorkspaceGitBranches({ cwd: repo })
    const mainBranch = listed.branches.find((b) => !b.isRemote && b.name === 'main')
    expect(mainBranch?.authors?.map((a) => a.name)).toEqual(['Alice Dev', 'Test Author'])
    expect(mainBranch?.authors?.[0]?.avatarUrl).toBe(
      'https://avatars.githubusercontent.com/u/4242?s=64'
    )
    expect(mainBranch?.authors?.[1]?.avatarUrl).toMatch(
      /^https:\/\/www\.gravatar\.com\/avatar\/[a-f0-9]{64}\?s=64&d=404$/
    )

    const log = await readWorkspaceGitLog({ cwd: repo, limit: 5 })
    const headHash = log.commits[0]!.hash
    const rootHash = log.commits[1]!.hash

    // Commit file tree for HEAD commit includes both modified and added files with line stats.
    const commitFiles = await readWorkspaceGitCommitFiles({ cwd: repo, hash: headHash })
    expect(commitFiles.error).toBeUndefined()
    expect(commitFiles.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'src/ui/panel.ts',
          status: 'modified',
          additions: 2,
          deletions: 1,
          binary: false
        }),
        expect.objectContaining({
          path: 'src/ui/footer.ts',
          status: 'added',
          additions: 1,
          deletions: 0,
          binary: false
        })
      ])
    )
    expect(commitFiles.totalAdditions).toBe(3)
    expect(commitFiles.totalDeletions).toBe(1)

    // Root commit is also supported cleanly (`--root`).
    const rootFiles = await readWorkspaceGitCommitFiles({ cwd: repo, hash: rootHash })
    expect(rootFiles.files.map((f) => f.path).sort()).toEqual(['README.md', 'src/ui/panel.ts'])

    // Per-file diff for a commit returns the exact unified diff hunk.
    const commitDiff = await readWorkspaceGitDiff({
      cwd: repo,
      commitHash: headHash,
      path: 'src/ui/panel.ts'
    })
    expect(commitDiff.error).toBeUndefined()
    expect(commitDiff.diff).toContain('+export const b = 3')
    expect(commitDiff.additions).toBe(2)
    expect(commitDiff.deletions).toBe(1)

    // Rejects invalid commit hashes safely.
    const badHash = await readWorkspaceGitCommitFiles({ cwd: repo, hash: '--bad-flag' })
    expect(badHash.files).toEqual([])
    expect(badHash.error).toBeTruthy()
  }, 15_000)

  it('initializes git repositories idempotently and rejects missing or non-directory targets', async () => {
    const plainDir = await makeTempDir('tuff-git-init-plain-')
    await fs.writeFile(path.join(plainDir, 'README.md'), '# Init test\n', 'utf8')

    // Initializes a non-git directory cleanly.
    const initialized = await initWorkspaceGitRepo({ cwd: plainDir })
    expect(initialized.ok).toBe(true)
    expect(initialized.summary).toBe('Initialized Git repository')
    expect(initialized.status?.isRepo).toBe(true)
    expect(initialized.status?.untrackedCount).toBe(1)

    // Make a commit and verify calling init again is idempotent and non-destructive.
    await git(plainDir, ['config', 'user.name', 'Test Author'])
    await git(plainDir, ['config', 'user.email', 'test@example.com'])
    await git(plainDir, ['config', 'commit.gpgsign', 'false'])
    await git(plainDir, ['add', 'README.md'])
    await git(plainDir, ['commit', '--no-gpg-sign', '-m', 'Keep existing commit'])
    const headBefore = (await git(plainDir, ['rev-parse', 'HEAD'])).trim()

    const alreadyInit = await initWorkspaceGitRepo({ cwd: plainDir })
    expect(alreadyInit.ok).toBe(true)
    expect(alreadyInit.summary).toBe('Repository already initialized')
    expect(alreadyInit.status?.isRepo).toBe(true)
    expect((await git(plainDir, ['rev-parse', 'HEAD'])).trim()).toBe(headBefore)

    // Rejects missing directories and regular files cleanly without touching parent dirs.
    const missing = await initWorkspaceGitRepo({ cwd: path.join(plainDir, 'does-not-exist') })
    expect(missing.ok).toBe(false)
    expect(missing.error).toBeTruthy()

    const fileTarget = await initWorkspaceGitRepo({ cwd: path.join(plainDir, 'README.md') })
    expect(fileTarget.ok).toBe(false)
    expect(fileTarget.error).toBeTruthy()
  }, 15_000)

  it('reads workspace context snapshots for git repos, linked worktrees, non-git dirs, scripts, PR numbers, and no-cwd fallback', async () => {
    // 1. No-cwd fallback still succeeds with normalized hostLabel and 7 ordered editors.
    const noCwdSnapshot = await readWorkspaceContextSnapshot(
      {},
      {
        platform: 'darwin',
        hostname: () => 'Studio-Mac.local',
        homedir: () => '/Users/tester',
        env: { PATH: '/usr/local/bin' },
        pathExists: async (p) =>
          p === '/Applications/Visual Studio Code.app' || p === '/usr/local/bin/agy'
      }
    )
    expect(noCwdSnapshot.ok).toBe(true)
    expect(noCwdSnapshot.hostLabel).toBe('Studio-Mac')
    expect(noCwdSnapshot.cwd).toBeUndefined()
    expect(noCwdSnapshot.scripts).toEqual([])
    expect(noCwdSnapshot.git).toEqual({
      available: true,
      isRepo: false,
      branch: '',
      detached: false,
      ahead: 0,
      behind: 0,
      dirtyCount: 0,
      isWorktree: false,
      recentCommits: []
    })
    expect(noCwdSnapshot.editors).toHaveLength(7)
    expect(noCwdSnapshot.editors.slice(0, 2)).toEqual([
      { id: 'vscode', label: 'VS Code', installed: true },
      { id: 'antigravity', label: 'Antigravity', installed: true }
    ])
    expect(noCwdSnapshot.editors.slice(2).map((e) => e.id)).toEqual([
      'zed',
      'cursor',
      'trae',
      'windsurf',
      'webstorm'
    ])
    expect(noCwdSnapshot.editors.slice(2).every((e) => !e.installed)).toBe(true)

    // Probe failures never throw and still return all 7 allowlisted editors.
    const resilientEditors = await detectInstalledWorkspaceEditors({
      platform: 'linux',
      homedir: () => '/home/tester',
      env: { PATH: '/usr/bin' },
      pathExists: async () => {
        throw new Error('EACCES')
      }
    })
    expect(resilientEditors).toHaveLength(7)
    expect(resilientEditors.every((e) => !e.installed)).toBe(true)

    // 2. Non-git directory with npm fallback, unsafe script filtering, prioritization, and 12-item cap.
    const nonGitDir = await makeTempDir('tuff-context-nongit-')
    await fs.writeFile(
      path.join(nonGitDir, 'package.json'),
      JSON.stringify({
        name: 'demo-npm',
        scripts: {
          zeta: 'echo z',
          'bad; rm -rf /': 'echo evil',
          'bad && whoami': 'echo evil2',
          '-flag': 'echo flag',
          s1: 'echo 1',
          s2: 'echo 2',
          s3: 'echo 3',
          s4: 'echo 4',
          s5: 'echo 5',
          s6: 'echo 6',
          s7: 'echo 7',
          s8: 'echo 8',
          s9: 'echo 9',
          lint: 'eslint .',
          test: 'vitest',
          dev: 'vite',
          'typecheck:node': 'tsc --noEmit',
          build: 'vite build'
        }
      }),
      'utf8'
    )
    const nonGitSnapshot = await readWorkspaceContextSnapshot(
      { cwd: nonGitDir },
      {
        platform: 'linux',
        homedir: () => '/home/tester',
        env: { PATH: '' },
        pathExists: async () => false
      }
    )
    expect(nonGitSnapshot.ok).toBe(true)
    expect(nonGitSnapshot.cwd).toBe(path.resolve(nonGitDir))
    expect(nonGitSnapshot.git.isRepo).toBe(false)
    expect(nonGitSnapshot.git.isWorktree).toBe(false)
    expect(nonGitSnapshot.scripts).toHaveLength(12)
    expect(nonGitSnapshot.scripts.slice(0, 5)).toEqual([
      { name: 'dev', command: 'npm run dev', source: 'package.json' },
      { name: 'build', command: 'npm run build', source: 'package.json' },
      { name: 'test', command: 'npm run test', source: 'package.json' },
      { name: 'lint', command: 'npm run lint', source: 'package.json' },
      { name: 'typecheck:node', command: 'npm run typecheck:node', source: 'package.json' }
    ])
    expect(
      nonGitSnapshot.scripts.some(
        (s) => s.name.includes(';') || s.name.includes('&') || s.name.startsWith('-')
      )
    ).toBe(false)

    // 3. Git repository with pnpm lockfile, origin + fallback remote webUrl, dirty counts, and PR extraction.
    const repo = await makeTempDir('tuff-context-repo-')
    await initTempRepo(repo)
    await git(repo, ['remote', 'add', 'upstream', 'git@gitlab.com:org/upstream.git'])
    await git(repo, ['remote', 'add', 'origin', 'git@github.com:talex-touch/tuff.git'])
    await fs.writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8')
    await fs.writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({
        name: 'demo-pnpm',
        scripts: {
          dev: 'vite',
          'core:check': 'vitest run',
          'inject$(id)': 'echo nope'
        }
      }),
      'utf8'
    )
    await fs.writeFile(path.join(repo, 'a.txt'), 'v1\n', 'utf8')
    await git(repo, ['add', '-A'])
    await git(repo, ['commit', '--no-gpg-sign', '-m', 'chore: bootstrap repo'])

    await fs.writeFile(path.join(repo, 'a.txt'), 'v2\n', 'utf8')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '--no-gpg-sign', '-m', 'feat: header dual-icon redesign (#2489)'])

    // Stage + modify `a.txt` again (both staged and unstaged) + add 1 untracked file.
    // Unique dirty files must be counted once (dirtyCount = 2, not 3).
    await fs.writeFile(path.join(repo, 'a.txt'), 'v3-staged\n', 'utf8')
    await git(repo, ['add', 'a.txt'])
    await fs.writeFile(path.join(repo, 'a.txt'), 'v3-staged-and-modified\n', 'utf8')
    await fs.writeFile(path.join(repo, 'untracked.txt'), 'new\n', 'utf8')

    const repoSnapshot = await readWorkspaceContextSnapshot(
      { cwd: repo },
      {
        platform: 'darwin',
        homedir: () => '/Users/tester',
        env: { PATH: '' },
        pathExists: async () => false
      }
    )
    expect(repoSnapshot.ok).toBe(true)
    expect(repoSnapshot.scripts).toEqual([
      { name: 'dev', command: 'pnpm run dev', source: 'package.json' },
      { name: 'core:check', command: 'pnpm run core:check', source: 'package.json' }
    ])
    expect(repoSnapshot.git.available).toBe(true)
    expect(repoSnapshot.git.isRepo).toBe(true)
    expect(repoSnapshot.git.branch).toBe('main')
    expect(repoSnapshot.git.detached).toBe(false)
    expect(repoSnapshot.git.isWorktree).toBe(false)
    expect(repoSnapshot.git.dirtyCount).toBe(2)
    expect(repoSnapshot.git.repoWebUrl).toBe('https://github.com/talex-touch/tuff')
    expect(repoSnapshot.git.recentCommits).toHaveLength(2)
    expect(repoSnapshot.git.recentCommits[0]).toMatchObject({
      subject: 'feat: header dual-icon redesign (#2489)',
      prNumber: 2489
    })
    expect(repoSnapshot.git.recentCommits[1]?.prNumber).toBeUndefined()
    expect(extractCommitPrNumber('Merge pull request #77 from team/feat')).toBe(77)

    // 4. Linked git worktree sets `isWorktree: true` accurately.
    const worktreeParent = await makeTempDir('tuff-context-wt-parent-')
    const worktreeDir = path.join(worktreeParent, 'linked-wt')
    await git(repo, ['worktree', 'add', '-b', 'feat/worktree-check', worktreeDir])

    const wtSnapshot = await readWorkspaceContextSnapshot(
      { cwd: worktreeDir },
      {
        platform: 'darwin',
        homedir: () => '/Users/tester',
        env: { PATH: '' },
        pathExists: async () => false
      }
    )
    expect(wtSnapshot.ok).toBe(true)
    expect(wtSnapshot.git.isRepo).toBe(true)
    expect(wtSnapshot.git.isWorktree).toBe(true)
    expect(wtSnapshot.git.branch).toBe('feat/worktree-check')
    expect(wtSnapshot.git.dirtyCount).toBe(0)
    expect(wtSnapshot.git.repoWebUrl).toBe('https://github.com/talex-touch/tuff')
    expect(wtSnapshot.git.recentCommits[0]?.prNumber).toBe(2489)

    // 5. Bun workspace uses explicit `bun run <script>` to avoid colliding with `bun build`/`bun test`.
    const bunDir = await makeTempDir('tuff-context-bun-')
    await fs.writeFile(path.join(bunDir, 'bun.lock'), '', 'utf8')
    await fs.writeFile(
      path.join(bunDir, 'package.json'),
      JSON.stringify({
        name: 'demo-bun',
        scripts: { build: 'vite build', test: 'vitest run' }
      }),
      'utf8'
    )
    const bunSnapshot = await readWorkspaceContextSnapshot(
      { cwd: bunDir },
      {
        platform: 'darwin',
        homedir: () => '/Users/tester',
        env: { PATH: '' },
        pathExists: async () => false
      }
    )
    expect(bunSnapshot.scripts).toEqual([
      { name: 'build', command: 'bun run build', source: 'package.json' },
      { name: 'test', command: 'bun run test', source: 'package.json' }
    ])

    // 6. Malformed .git/config, broken .git pointer, and bare repo preserve probe errors
    // and fail closed in initWorkspaceGitRepo instead of looking like an uninitialized directory.
    const malformedRepo = await makeTempDir('tuff-context-malformed-git-')
    await git(malformedRepo, ['init', '-b', 'main'])
    await fs.writeFile(path.join(malformedRepo, '.git', 'config'), '[core\n  broken = \n', 'utf8')
    const malformedSnapshot = await readWorkspaceContextSnapshot(
      { cwd: malformedRepo },
      {
        platform: 'darwin',
        homedir: () => '/Users/tester',
        env: { PATH: '' },
        pathExists: async () => false
      }
    )
    expect(malformedSnapshot.git.isRepo).toBe(false)
    expect(malformedSnapshot.git.error).toBeTruthy()
    const malformedInit = await initWorkspaceGitRepo({ cwd: malformedRepo })
    expect(malformedInit.ok).toBe(false)
    expect(malformedInit.error).toBeTruthy()

    const brokenPointerDir = await makeTempDir('tuff-context-broken-gitdir-')
    await fs.writeFile(
      path.join(brokenPointerDir, '.git'),
      'gitdir: /nonexistent/tuff-broken-gitdir\n',
      'utf8'
    )
    const brokenPointerSnapshot = await readWorkspaceContextSnapshot(
      { cwd: brokenPointerDir },
      {
        platform: 'darwin',
        homedir: () => '/Users/tester',
        env: { PATH: '' },
        pathExists: async () => false
      }
    )
    expect(brokenPointerSnapshot.git.isRepo).toBe(false)
    expect(brokenPointerSnapshot.git.error).toBeTruthy()
    const brokenPointerInit = await initWorkspaceGitRepo({ cwd: brokenPointerDir })
    expect(brokenPointerInit.ok).toBe(false)
    expect(brokenPointerInit.error).toBeTruthy()

    const bareRepoDir = await makeTempDir('tuff-context-bare-git-')
    await git(bareRepoDir, ['init', '--bare'])
    const bareSnapshot = await readWorkspaceContextSnapshot(
      { cwd: bareRepoDir },
      {
        platform: 'darwin',
        homedir: () => '/Users/tester',
        env: { PATH: '' },
        pathExists: async () => false
      }
    )
    expect(bareSnapshot.git.isRepo).toBe(false)
    expect(bareSnapshot.git.error).toBeTruthy()
    const bareInit = await initWorkspaceGitRepo({ cwd: bareRepoDir })
    expect(bareInit.ok).toBe(false)
    expect(bareInit.error).toBeTruthy()
  }, 15_000)

  it('validates editor allowlist, directory/bundle guards, and launches editors via safe execFile args', async () => {
    const workspaceDir = await makeTempDir('tuff-editor-dir-')
    const realWorkspaceDir = await fs.realpath(workspaceDir)
    const plainFile = path.join(workspaceDir, 'notes.txt')
    await fs.writeFile(plainFile, 'hello\n', 'utf8')
    const bundleDir = path.join(workspaceDir, 'FakeApp.app')
    await fs.mkdir(bundleDir)

    const launcher = vi.fn(async () => ({ ok: true }))

    // Rejects unknown editor IDs and prototype property names without invoking launcher.
    const unknownEditor = await openWorkspaceInEditor(
      { cwd: workspaceDir, editorId: 'rm -rf /' as unknown as WorkspaceEditorId },
      { execLauncher: launcher }
    )
    expect(unknownEditor.ok).toBe(false)
    expect(unknownEditor.error).toContain('Unsupported editor')

    const protoEditor = await openWorkspaceInEditor(
      { cwd: workspaceDir, editorId: 'constructor' as unknown as WorkspaceEditorId },
      { execLauncher: launcher }
    )
    expect(protoEditor.ok).toBe(false)
    expect(launcher).not.toHaveBeenCalled()

    // Rejects missing path, regular file, and macOS .app package bundles.
    const missingDir = await openWorkspaceInEditor(
      { cwd: path.join(workspaceDir, 'missing'), editorId: 'zed' },
      { execLauncher: launcher }
    )
    expect(missingDir.ok).toBe(false)

    const fileTarget = await openWorkspaceInEditor(
      { cwd: plainFile, editorId: 'zed' },
      { execLauncher: launcher }
    )
    expect(fileTarget.ok).toBe(false)
    expect(fileTarget.error).toContain('not a directory')

    const appBundle = await openWorkspaceInEditor(
      { cwd: bundleDir, editorId: 'zed' },
      { execLauncher: launcher }
    )
    expect(appBundle.ok).toBe(false)
    expect(appBundle.error).toContain('package bundle')
    expect(launcher).not.toHaveBeenCalled()

    // macOS app bundle launch passes exact `open -a <AppName> -- <realCwd>` arguments.
    const macAppResult = await openWorkspaceInEditor(
      { cwd: workspaceDir, editorId: 'vscode' },
      {
        platform: 'darwin',
        homedir: () => '/Users/tester',
        env: { PATH: '/usr/local/bin' },
        pathExists: async (p) => p === '/Applications/Visual Studio Code.app',
        execLauncher: launcher
      }
    )
    expect(macAppResult).toEqual({ ok: true, editorId: 'vscode' })
    expect(launcher).toHaveBeenLastCalledWith(
      'open',
      ['-a', 'Visual Studio Code', '--', realWorkspaceDir],
      expect.objectContaining({ windowsHide: true })
    )

    // macOS falls back to CLI binary when `.app` bundle probe misses.
    const macCliResult = await openWorkspaceInEditor(
      { cwd: workspaceDir, editorId: 'antigravity' },
      {
        platform: 'darwin',
        homedir: () => '/Users/tester',
        env: { PATH: '/usr/local/bin' },
        pathExists: async (p) => p === '/usr/local/bin/agy',
        execLauncher: launcher
      }
    )
    expect(macCliResult).toEqual({ ok: true, editorId: 'antigravity' })
    expect(launcher).toHaveBeenLastCalledWith(
      '/usr/local/bin/agy',
      [realWorkspaceDir],
      expect.objectContaining({ windowsHide: true })
    )

    // Linux launches resolved executable with `[realCwd]`.
    const linuxResult = await openWorkspaceInEditor(
      { cwd: workspaceDir, editorId: 'zed' },
      {
        platform: 'linux',
        homedir: () => '/home/tester',
        env: { PATH: '/usr/bin' },
        pathExists: async (p) => p === '/usr/bin/zed',
        execLauncher: launcher
      }
    )
    expect(linuxResult).toEqual({ ok: true, editorId: 'zed' })
    expect(launcher).toHaveBeenLastCalledWith(
      '/usr/bin/zed',
      [realWorkspaceDir],
      expect.objectContaining({ windowsHide: true })
    )

    // Windows launches resolved `.exe` directly without shell interpolation.
    const winResult = await openWorkspaceInEditor(
      { cwd: workspaceDir, editorId: 'cursor' },
      {
        platform: 'win32',
        homedir: () => 'C:\\Users\\Tester',
        env: { LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local', PATH: '' },
        pathExists: async (p) =>
          p === 'C:\\Users\\Tester\\AppData\\Local\\Programs\\cursor\\Cursor.exe',
        execLauncher: launcher
      }
    )
    expect(winResult).toEqual({ ok: true, editorId: 'cursor' })
    expect(launcher).toHaveBeenLastCalledWith(
      'C:\\Users\\Tester\\AppData\\Local\\Programs\\cursor\\Cursor.exe',
      [realWorkspaceDir],
      expect.objectContaining({ windowsHide: true })
    )
  }, 15_000)
})
