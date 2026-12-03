import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetRuntimeRootPathForTests, resolveRuntimeRootPath } from './app-root-path'

/**
 * Which parts of the filesystem local-file access may reach (#914).
 *
 * getAllowedLocalFileRoots listed `app.getPath('home')`, so every file under the user's home
 * was servable. The tfile: protocol is registered on the default session and whitelisted in
 * the renderer CSP, which made that reachable from renderer script:
 *
 *   await (await fetch('tfile:///Users/victim/.ssh/id_rsa')).text()
 *
 * The roots are now the specific directories the app scans for installed applications and
 * their icons — the only reason a home path was ever needed.
 */

const HOME = process.platform === 'win32' ? 'C:\\Users\\tester' : '/home/tester'
const USER_DATA = path.join(HOME, '.config', 'tuff-userdata')
const CACHE = path.join(HOME, '.cache', 'tuff-cache')
let mockedUserDataPath = USER_DATA
let mockedRuntimePluginRoot: string | null = null

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: vi.fn((name: string) => {
      if (name === 'home') return HOME
      if (name === 'userData') return mockedUserDataPath
      if (name === 'cache') return CACHE
      if (name === 'temp') return os.tmpdir()
      throw new Error(`unexpected path ${name}`)
    })
  }
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readdirSync: vi.fn((directory: string) => {
      if (directory === mockedRuntimePluginRoot) {
        return [{ name: 'clipboard-history', isDirectory: () => true }]
      }
      throw new Error(`unexpected directory ${directory}`)
    })
  }
})

const { getAllowedLocalFileRoots, isAllowedLocalFilePath } = await import('./local-file-policy')

const hostPlatform = process.platform

/**
 * Forces the platform the policy branches on. node:path is POSIX on darwin and linux alike, so
 * the darwin assertions below hold on every runner that is not Windows.
 */
function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform
  })
}

afterEach(() => {
  mockedUserDataPath = USER_DATA
  resetRuntimeRootPathForTests()
  mockedRuntimePluginRoot = null
})

describe('getAllowedLocalFileRoots', () => {
  let roots: string[]

  beforeEach(() => {
    roots = getAllowedLocalFileRoots()
  })

  it('no longer lists the home directory itself', () => {
    // The regression. Any root equal to home makes every path below it servable.
    expect(roots).not.toContain(path.normalize(HOME))
  })

  it('keeps app icons and non-sensitive userData asset subdirs without exposing bare userData or raw os.tmpdir()', () => {
    expect(roots).toContain(path.join(CACHE, 'app-icons'))
    expect(roots).toContain(path.join(USER_DATA, 'cache'))
    expect(roots).toContain(path.join(USER_DATA, 'wallpapers'))
    expect(roots).toContain(path.join(USER_DATA, 'temp'))
    expect(roots).not.toContain(path.normalize(USER_DATA))
    expect(roots).not.toContain(path.normalize(os.tmpdir()))
  })

  it('keeps a home-relative scan root for the current platform', () => {
    // Positive control: narrowing must not have removed the app-icon paths outright, which
    // would pass every assertion above while breaking the launcher's icons.
    const expected =
      process.platform === 'darwin'
        ? path.join(HOME, 'Applications')
        : process.platform === 'win32'
          ? path.join(HOME, 'AppData', 'Local', 'Programs')
          : path.join(HOME, '.local', 'share', 'applications')
    expect(roots).toContain(path.normalize(expected))
  })
})

describe('isAllowedLocalFilePath against the narrowed roots', () => {
  const roots = getAllowedLocalFileRoots()

  const secrets = [
    path.join(HOME, '.ssh', 'id_rsa'),
    path.join(HOME, '.aws', 'credentials'),
    path.join(HOME, '.gnupg', 'secring.gpg'),
    path.join(HOME, 'Documents', 'passwords.txt'),
    path.join(USER_DATA, 'tuff', 'config', 'local-secret.v1.key'),
    path.join(USER_DATA, 'tuff', 'config', 'secure-store.json'),
    path.join(USER_DATA, 'tuff', 'database', 'core.db'),
    path.join(USER_DATA, 'Cookies'),
    path.join(os.tmpdir(), 'other-app-secret.tmp')
  ]

  it.each(secrets)('refuses %s', (filePath) => {
    expect(isAllowedLocalFilePath(filePath, roots)).toBe(false)
  })

  it('still serves an application icon under the platform scan root', () => {
    const icon =
      process.platform === 'darwin'
        ? path.join(HOME, 'Applications', 'Thing.app', 'Contents', 'Resources', 'icon.icns')
        : process.platform === 'win32'
          ? path.join(HOME, 'AppData', 'Local', 'Programs', 'thing', 'icon.ico')
          : path.join(HOME, '.local', 'share', 'applications', 'thing.desktop')
    expect(isAllowedLocalFilePath(icon, roots)).toBe(true)
  })

  it('serves generated app icons but rejects adjacent cache directories', () => {
    expect(isAllowedLocalFilePath(path.join(CACHE, 'app-icons', 'darwin', 'icon.png'), roots)).toBe(
      true
    )
    expect(isAllowedLocalFilePath(path.join(CACHE, 'app-icons-old', 'icon.png'), roots)).toBe(false)
    expect(isAllowedLocalFilePath(path.join(USER_DATA, 'cache', 'icon.png'), roots)).toBe(true)
  })

  it('refuses a sibling directory whose name merely starts with an allowed root', () => {
    // A prefix comparison that forgets the separator would accept this.
    const sibling =
      process.platform === 'darwin'
        ? path.join(HOME, 'ApplicationsPrivate', 'secret.txt')
        : process.platform === 'win32'
          ? path.join(HOME, 'AppData', 'Local', 'ProgramsPrivate', 'secret.txt')
          : path.join(HOME, '.local', 'share', 'applications-private', 'secret.txt')
    expect(isAllowedLocalFilePath(sibling, roots)).toBe(false)
  })
})

/**
 * macOS gives one file two absolute names — `/tmp`, `/var` and `/etc` are symlinks into
 * `/private`. A root configured as `/tmp/<x>` therefore stopped matching its own files once the
 * renderer received them canonicalized (`TuffIconImpl` realpaths every icon candidate), and the
 * plugin's own manifest icon came back as tfile 403 / NETWORK_FILE_FORBIDDEN.
 */
describe.skipIf(process.platform === 'win32')('darwin /private alias folding', () => {
  const ROOT = '/tmp/tuff-runtime'
  const CANONICAL_ROOT = '/private/tmp/tuff-runtime'

  beforeEach(() => {
    setPlatform('darwin')
  })

  afterEach(() => {
    setPlatform(hostPlatform)
  })

  it.each([
    {
      name: 'a canonicalized file under the /tmp root',
      filePath: `${CANONICAL_ROOT}/assets/logo.svg`,
      root: ROOT,
      allowed: true
    },
    {
      name: 'a /tmp file against the canonicalized root',
      filePath: `${ROOT}/assets/logo.svg`,
      root: CANONICAL_ROOT,
      allowed: true
    },
    {
      name: 'a sibling under /private/tmp',
      filePath: '/private/tmp/other/logo.svg',
      root: ROOT,
      allowed: false
    },
    {
      name: 'a sibling whose name merely extends the root',
      filePath: `${CANONICAL_ROOT}-backup/logo.svg`,
      root: ROOT,
      allowed: false
    }
  ])('$name: allowed=$allowed', ({ filePath, root, allowed }) => {
    expect(isAllowedLocalFilePath(filePath, [root])).toBe(allowed)
  })

  it('does not let a /private-prefixed path escape the root through ..', () => {
    // The fold must not run before normalization, and normalization must not be skipped: a
    // prefix comparison on the raw string would accept both of these.
    expect(isAllowedLocalFilePath(`${CANONICAL_ROOT}/../../etc/passwd`, [ROOT])).toBe(false)
    expect(isAllowedLocalFilePath(`${ROOT}/../other/logo.svg`, [ROOT])).toBe(false)
  })

  it('leaves the alias unfolded off darwin', () => {
    setPlatform('linux')

    expect(isAllowedLocalFilePath(`${CANONICAL_ROOT}/assets/logo.svg`, [ROOT])).toBe(false)
  })
})

describe('runtime plugin resource policy', () => {
  it('serves official plugin assets from the memoized runtime root after userData changes, but not plugin data', () => {
    const runtimeUserData = path.join(HOME, '.config', 'tuff-runtime-userdata')
    const rewrittenUserData = path.join(HOME, '.config', 'tuff-chromium-userdata')
    const plugin = 'clipboard-history'

    mockedUserDataPath = runtimeUserData
    resetRuntimeRootPathForTests()
    const runtimeRoot = resolveRuntimeRootPath(app)
    mockedRuntimePluginRoot = path.join(runtimeRoot, 'modules', 'plugins')

    // Electron's later dev rewrite is for Chromium's profile, not the CoreApp runtime root.
    mockedUserDataPath = rewrittenUserData
    const roots = getAllowedLocalFileRoots()

    expect(
      isAllowedLocalFilePath(
        path.join(runtimeRoot, 'modules', 'plugins', plugin, 'assets', 'logo.svg'),
        roots
      )
    ).toBe(true)
    expect(
      isAllowedLocalFilePath(
        path.join(runtimeRoot, 'modules', 'plugins', plugin, 'data', 'private.json'),
        roots
      )
    ).toBe(false)
  })
})

describe('isServableLocalFilePath', () => {
  it('answers for the built-in roots and the roots the tfile module adds', async () => {
    const policy = await import('./local-file-policy')
    const tuffTempFile = path.join(USER_DATA, 'temp', 'servable-check.png')
    const rawTmpFile = path.join(os.tmpdir(), 'servable-check.png')

    // Tuff's dedicated userData/temp subdir is a built-in root; raw os.tmpdir() and arbitrary paths are not.
    expect(policy.isServableLocalFilePath(tuffTempFile)).toBe(true)
    expect(policy.isServableLocalFilePath(rawTmpFile)).toBe(false)
    expect(policy.isServableLocalFilePath('/definitely/not/allowed/shot.png')).toBe(false)

    // The thumbnail cache lives under a root the file-protocol module registers at init; the
    // answer here must track that registration, and its release.
    const release = policy.configureAdditionalAllowedLocalFileRoots(['/definitely/not/allowed'])
    expect(policy.isServableLocalFilePath('/definitely/not/allowed/shot.png')).toBe(true)
    release()
    expect(policy.isServableLocalFilePath('/definitely/not/allowed/shot.png')).toBe(false)
  })

  it('rejects symlinks inside an allowed root pointing outside the root', async () => {
    const fsPromises = await import('node:fs/promises')
    const allowedRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'lfp-allowed-'))
    const outsideRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'lfp-outside-'))
    try {
      const secretFile = path.join(outsideRoot, 'secret.txt')
      const insideFile = path.join(allowedRoot, 'ok.txt')
      const escapeLink = path.join(allowedRoot, 'escape.txt')
      const danglingLink = path.join(allowedRoot, 'dangling.txt')
      await fsPromises.writeFile(secretFile, 'secret')
      await fsPromises.writeFile(insideFile, 'ok')
      await fsPromises.symlink(secretFile, escapeLink)
      await fsPromises.symlink(path.join(outsideRoot, 'missing.txt'), danglingLink)

      const escapeDirLink = path.join(allowedRoot, 'escape-dir')
      await fsPromises.symlink(outsideRoot, escapeDirLink)

      expect(isAllowedLocalFilePath(insideFile, [allowedRoot])).toBe(true)
      expect(isAllowedLocalFilePath(escapeLink, [allowedRoot])).toBe(false)
      expect(isAllowedLocalFilePath(danglingLink, [allowedRoot])).toBe(false)
      // Nonexistent leaf beneath a symlinked ancestor escaping the root is also rejected.
      expect(
        isAllowedLocalFilePath(path.join(escapeDirLink, 'nonexistent.txt'), [allowedRoot])
      ).toBe(false)
    } finally {
      await fsPromises.rm(allowedRoot, { recursive: true, force: true })
      await fsPromises.rm(outsideRoot, { recursive: true, force: true })
    }
  })
})
