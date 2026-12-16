import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  buildIconIndex,
  findDesktopFiles,
  findIconPath,
  getApps,
  isTryExecAvailable,
  isVisibleInCurrentDesktop,
  parseDesktopFile,
  resolveApplicationRoots,
  resolveDesktopLocaleCandidates,
  resolveIconRoots,
  tokenizeDesktopExec
} from './linux'

const HOME = '/home/tester'

describe('linux application roots', () => {
  it('applies the XDG defaults when the environment says nothing', () => {
    const roots = resolveApplicationRoots({}, HOME)

    expect(roots).toContain('/usr/share/applications')
    expect(roots).toContain('/usr/local/share/applications')
    expect(roots).toContain(`${HOME}/.local/share/applications`)
  })

  // The regression this function exists for. flatpak exports to its own prefixes and never copies
  // into /usr/share/applications, so the previous hardcoded list made every flatpak-installed
  // application invisible to search -- silently, since a missing directory is indistinguishable
  // from an empty one to findDesktopFiles.
  it('covers both flatpak export prefixes', () => {
    const roots = resolveApplicationRoots({}, HOME)

    expect(roots).toContain('/var/lib/flatpak/exports/share/applications')
    expect(roots).toContain(`${HOME}/.local/share/flatpak/exports/share/applications`)
  })

  it('keeps the snap prefix, which is outside XDG on most distributions', () => {
    expect(resolveApplicationRoots({}, HOME)).toContain('/var/lib/snapd/desktop/applications')
  })

  it('reads XDG_DATA_DIRS instead of assuming the defaults', () => {
    const roots = resolveApplicationRoots({ XDG_DATA_DIRS: '/opt/nix/share:/srv/apps' }, HOME)

    expect(roots).toContain('/opt/nix/share/applications')
    expect(roots).toContain('/srv/apps/applications')
    expect(roots).not.toContain('/usr/local/share/applications')
  })

  it('reads XDG_DATA_HOME for the per-user prefix, including its flatpak subtree', () => {
    const roots = resolveApplicationRoots({ XDG_DATA_HOME: '/data/xdg' }, HOME)

    expect(roots).toContain('/data/xdg/applications')
    expect(roots).toContain('/data/xdg/flatpak/exports/share/applications')
    expect(roots).not.toContain(`${HOME}/.local/share/applications`)
  })

  it('ignores blank and whitespace-only entries in XDG_DATA_DIRS', () => {
    const roots = resolveApplicationRoots({ XDG_DATA_DIRS: '/a::  :/b' }, HOME)

    expect(roots).toContain('/a/applications')
    expect(roots).toContain('/b/applications')
    expect(roots.filter((root) => root === 'applications')).toHaveLength(0)
  })

  // A duplicated root would scan the same directory twice and emit two entries for one app,
  // because uniqueId is the .desktop path.
  it('does not repeat a root that appears twice', () => {
    const roots = resolveApplicationRoots({ XDG_DATA_DIRS: '/usr/share:/usr/share' }, HOME)

    expect(roots.filter((root) => root === '/usr/share/applications')).toHaveLength(1)
    expect(new Set(roots).size).toBe(roots.length)
  })

  it('falls back to the defaults when XDG_DATA_DIRS is set but empty', () => {
    expect(resolveApplicationRoots({ XDG_DATA_DIRS: '   ' }, HOME)).toContain(
      '/usr/share/applications'
    )
  })
})

describe('linux icon theme roots', () => {
  // The gap #1640 left behind: resolveApplicationRoots made flatpak apps discoverable while the
  // icon lookup still hardcoded /usr/share/icons, so those apps rendered with no icon.
  it('covers both flatpak icon prefixes', () => {
    const roots = resolveIconRoots({}, HOME)

    expect(roots).toContain('/var/lib/flatpak/exports/share/icons')
    expect(roots).toContain(`${HOME}/.local/share/flatpak/exports/share/icons`)
  })

  it('applies the XDG defaults when the environment says nothing', () => {
    const roots = resolveIconRoots({}, HOME)

    expect(roots).toContain('/usr/share/icons')
    expect(roots).toContain('/usr/local/share/icons')
    expect(roots).toContain(`${HOME}/.local/share/icons`)
  })

  // A user-installed theme has to win over the system copy of the same name, so the per-user root
  // cannot sit behind the system ones -- the search returns the first hit.
  it('puts the per-user root ahead of the system ones', () => {
    const roots = resolveIconRoots({}, HOME)

    expect(roots.indexOf(`${HOME}/.local/share/icons`)).toBeLessThan(
      roots.indexOf('/usr/share/icons')
    )
  })

  it('reads XDG_DATA_DIRS instead of assuming the defaults', () => {
    const roots = resolveIconRoots({ XDG_DATA_DIRS: '/opt/nix/share' }, HOME)

    expect(roots).toContain('/opt/nix/share/icons')
    expect(roots).not.toContain('/usr/share/icons')
  })

  it('reads XDG_DATA_HOME for the per-user prefix, including its flatpak subtree', () => {
    const roots = resolveIconRoots({ XDG_DATA_HOME: '/data/xdg' }, HOME)

    expect(roots).toContain('/data/xdg/icons')
    expect(roots).toContain('/data/xdg/flatpak/exports/share/icons')
  })

  it('does not repeat a root that appears twice', () => {
    const roots = resolveIconRoots({ XDG_DATA_DIRS: '/usr/share:/usr/share' }, HOME)

    expect(new Set(roots).size).toBe(roots.length)
  })
})

describe('linux desktop hardening', () => {
  it('avoids infinite recursion on cyclic directory symlinks', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linux-desktop-cycle-'))
    try {
      const sub = path.join(root, 'sub')
      await fs.mkdir(sub, { recursive: true })
      await fs.writeFile(path.join(sub, 'demo.desktop'), '[Desktop Entry]\n', 'utf8')
      await fs.symlink(root, path.join(sub, 'loop-back'))

      const found = await findDesktopFiles(root)
      expect(found).toEqual([path.join(sub, 'demo.desktop')])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('rejects icon name path traversal outside icon roots', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linux-icon-traversal-'))
    try {
      const iconsDir = path.join(root, 'share', 'icons')
      await fs.mkdir(iconsDir, { recursive: true })
      const secret = path.join(root, 'secret.png')
      await fs.writeFile(secret, 'not-an-icon')

      const resolved = await findIconPath(
        '../../../../../secret',
        { XDG_DATA_DIRS: path.join(root, 'share') },
        root
      )
      expect(resolved).toBe('')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('tokenizes Exec with quotes/args and assigns distinct stableIds for flatpak apps', async () => {
    expect(
      tokenizeDesktopExec('"/usr/bin/flatpak" run --branch=stable org.gnome.Calculator %U')
    ).toEqual(['/usr/bin/flatpak', 'run', '--branch=stable', 'org.gnome.Calculator'])

    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linux-flatpak-desktop-'))
    try {
      const calcPath = path.join(root, 'org.gnome.Calculator.desktop')
      const filesPath = path.join(root, 'org.gnome.Nautilus.desktop')
      await fs.writeFile(
        calcPath,
        '[Desktop Entry]\nType=Application\nName=Calculator\nExec=/usr/bin/flatpak run org.gnome.Calculator %u\n',
        'utf8'
      )
      await fs.writeFile(
        filesPath,
        '[Desktop Entry]\nType=Application\nName=Files\nExec=/usr/bin/flatpak run org.gnome.Nautilus %U\n',
        'utf8'
      )

      const calc = await parseDesktopFile(calcPath, root)
      const files = await parseDesktopFile(filesPath, root)

      expect(calc?.stableId).toBe('org.gnome.Calculator.desktop')
      expect(files?.stableId).toBe('org.gnome.Nautilus.desktop')
      expect(calc?.stableId).not.toBe(files?.stableId)
      expect(calc?.launchKind).toBe('shortcut')
      expect(calc?.launchTarget).toBe('/usr/bin/flatpak')
      expect(calc?.launchArgs).toBe('run org.gnome.Calculator')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('pre-indexes icon roots once in priority order and resolves lookups in O(1) without stat storms', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linux-icon-index-'))
    try {
      const userDataHome = path.join(root, 'user-share')
      const systemDataDir = path.join(root, 'system-share')

      const yaruScalableSvg = path.join(
        userDataHome,
        'icons',
        'Yaru',
        'scalable',
        'apps',
        'demo.svg'
      )
      const hicolor512Png = path.join(
        systemDataDir,
        'icons',
        'hicolor',
        '512x512',
        'apps',
        'demo.png'
      )
      const hicolor48Png = path.join(
        systemDataDir,
        'icons',
        'hicolor',
        '48x48',
        'apps',
        'only-hicolor.png'
      )
      const hicolor256Png = path.join(
        systemDataDir,
        'icons',
        'hicolor',
        '256x256',
        'apps',
        'only-hicolor.png'
      )
      const pixmapPng = path.join(systemDataDir, 'pixmaps', 'legacy-app.png')

      for (const file of [yaruScalableSvg, hicolor512Png, hicolor48Png, hicolor256Png, pixmapPng]) {
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(file, 'icon-bytes', 'utf8')
      }

      const env = { XDG_DATA_HOME: userDataHome, XDG_DATA_DIRS: systemDataDir }
      const statSpy = vi.spyOn(fs, 'stat')
      try {
        const iconIndex = await buildIconIndex(env, root)
        // Building the index only stats candidate roots (far below the old 432-stat sweep per app).
        expect(statSpy.mock.calls.length).toBeLessThan(16)

        statSpy.mockClear()
        // Theme priority (Yaru over hicolor), size priority (256x256 over 48x48), and pixmaps fallback.
        expect(await findIconPath('demo', env, root, iconIndex)).toBe(yaruScalableSvg)
        expect(await findIconPath('only-hicolor', env, root, iconIndex)).toBe(hicolor256Png)
        expect(await findIconPath('legacy-app', env, root, iconIndex)).toBe(pixmapPng)
        expect(await findIconPath('nonexistent-icon', env, root, iconIndex)).toBe('')
        // Zero fs.stat() calls when reusing the pre-built scan index.
        expect(statSpy).not.toHaveBeenCalled()
      } finally {
        statSpy.mockRestore()
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('filters Hidden=true, OnlyShowIn, NotShowIn, and checks TryExec existence', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linux-desktop-spec-'))
    try {
      const binDir = path.join(root, 'bin')
      await fs.mkdir(binDir, { recursive: true })
      const validBinary = path.join(binDir, 'demo-tool')
      await fs.writeFile(validBinary, '#!/bin/sh\nexit 0\n', 'utf8')
      await fs.chmod(validBinary, 0o755)
      const nonExecFile = path.join(binDir, 'non-exec-tool')
      await fs.writeFile(nonExecFile, 'plain text', 'utf8')
      await fs.chmod(nonExecFile, 0o644)

      const hiddenDesktop = path.join(root, 'hidden.desktop')
      const gnomeOnlyDesktop = path.join(root, 'gnome-only.desktop')
      const notInGnomeDesktop = path.join(root, 'not-gnome.desktop')
      const tryExecMissingDesktop = path.join(root, 'missing-exec.desktop')
      const tryExecValidDesktop = path.join(root, 'valid-exec.desktop')

      await fs.writeFile(
        hiddenDesktop,
        '[Desktop Entry]\nType=Application\nName=HiddenApp\nExec=/usr/bin/true\nHidden=true\n',
        'utf8'
      )
      await fs.writeFile(
        gnomeOnlyDesktop,
        '[Desktop Entry]\nType=Application\nName=GnomeSettings\nExec=/usr/bin/gnome-control-center\nOnlyShowIn=GNOME;Unity;\n',
        'utf8'
      )
      await fs.writeFile(
        notInGnomeDesktop,
        '[Desktop Entry]\nType=Application\nName=KdeOnly\nExec=/usr/bin/dolphin\nNotShowIn=GNOME;\n',
        'utf8'
      )
      await fs.writeFile(
        tryExecMissingDesktop,
        '[Desktop Entry]\nType=Application\nName=MissingBin\nExec=/usr/bin/missing\nTryExec=definitely-missing-binary\n',
        'utf8'
      )
      await fs.writeFile(
        tryExecValidDesktop,
        '[Desktop Entry]\nType=Application\nName=ValidBin\nExec=/usr/bin/valid\nTryExec=demo-tool\n',
        'utf8'
      )

      const gnomeEnv = { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', PATH: binDir }
      const kdeEnv = { XDG_CURRENT_DESKTOP: 'KDE', PATH: binDir }

      expect(await parseDesktopFile(hiddenDesktop, root, new Map(), { env: gnomeEnv })).toBeNull()
      expect(
        await parseDesktopFile(gnomeOnlyDesktop, root, new Map(), { env: gnomeEnv })
      ).toMatchObject({ name: 'GnomeSettings' })
      expect(await parseDesktopFile(gnomeOnlyDesktop, root, new Map(), { env: kdeEnv })).toBeNull()
      expect(await parseDesktopFile(gnomeOnlyDesktop, root, new Map(), { env: {} })).toBeNull()
      expect(
        await parseDesktopFile(notInGnomeDesktop, root, new Map(), { env: gnomeEnv })
      ).toBeNull()
      expect(
        await parseDesktopFile(notInGnomeDesktop, root, new Map(), { env: kdeEnv })
      ).toMatchObject({ name: 'KdeOnly' })

      expect(
        await parseDesktopFile(tryExecMissingDesktop, root, new Map(), { env: gnomeEnv })
      ).toBeNull()
      expect(
        await parseDesktopFile(tryExecValidDesktop, root, new Map(), { env: gnomeEnv })
      ).toMatchObject({ name: 'ValidBin' })
      expect(await isTryExecAvailable(nonExecFile, gnomeEnv)).toBe(false)
      expect(await isTryExecAvailable(validBinary, gnomeEnv)).toBe(true)
      expect(isVisibleInCurrentDesktop('GNOME;', undefined, { XDG_CURRENT_DESKTOP: 'GNOME' })).toBe(
        true
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('resolves locale fallbacks (LC_ALL > LC_MESSAGES > LANG) and extracts Keywords/GenericName', async () => {
    expect(
      resolveDesktopLocaleCandidates({
        LC_ALL: 'zh_CN.UTF-8',
        LANG: 'en_US.UTF-8'
      })
    ).toEqual(['zh_CN', 'zh'])
    expect(
      resolveDesktopLocaleCandidates({
        LC_MESSAGES: 'sr_RS.UTF-8@latin'
      })
    ).toEqual(['sr_RS@latin', 'sr_RS', 'sr@latin', 'sr'])

    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linux-desktop-locale-'))
    try {
      const desktopPath = path.join(root, 'org.demo.Editor.desktop')
      await fs.writeFile(
        desktopPath,
        [
          '[Desktop Entry]',
          'Type=Application',
          'Name=Code Editor',
          'Name[zh]=代码编辑器',
          'Name[zh_CN]=代码编辑神器',
          'GenericName=Text Editor',
          'GenericName[zh_CN]=文本编辑器',
          'Comment=Edit source files',
          'Comment[zh_CN]=编辑源代码文件',
          'Keywords=code;ide;dev\\;ops;',
          'Keywords[zh_CN]=编程;代码;',
          'Exec=/usr/bin/demo-editor %F',
          '[Desktop Action new-window]',
          'Name=Ignored Action Name'
        ].join('\n'),
        'utf8'
      )

      const zhCn = await parseDesktopFile(desktopPath, root, new Map(), {
        env: { LC_MESSAGES: 'zh_CN.UTF-8' }
      })
      expect(zhCn).toMatchObject({
        name: '代码编辑神器',
        displayName: '代码编辑神器',
        displayNameSource: 'desktop:Name[zh_CN]',
        displayNameQuality: 'localized',
        description: '编辑源代码文件',
        fileName: 'org.demo.Editor'
      })
      expect(zhCn?.alternateNames).toEqual(
        expect.arrayContaining([
          'Code Editor',
          '文本编辑器',
          'Text Editor',
          '编程',
          '代码',
          'code',
          'ide',
          'dev;ops'
        ])
      )

      const zhFallback = await parseDesktopFile(desktopPath, root, new Map(), {
        env: { LANG: 'zh_SG.UTF-8' }
      })
      expect(zhFallback?.name).toBe('代码编辑器')
      expect(zhFallback?.displayNameSource).toBe('desktop:Name[zh]')

      const enDefault = await parseDesktopFile(desktopPath, root, new Map(), {
        env: { LANG: 'en_US.UTF-8' }
      })
      expect(enDefault?.name).toBe('Code Editor')
      expect(enDefault?.displayNameQuality).toBe('manifest')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('supports .xpm icons, custom theme fallbacks, icon extension stripping, and user Hidden overrides', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linux-desktop-xpm-override-'))
    try {
      const userShare = path.join(root, 'user-share')
      const sysShare = path.join(root, 'sys-share')
      const customThemeIcon = path.join(
        sysShare,
        'icons',
        'CustomMint',
        '48x48',
        'apps',
        'custom-app.svg'
      )
      const xpmPixmap = path.join(sysShare, 'pixmaps', 'retro-term.xpm')
      for (const file of [customThemeIcon, xpmPixmap]) {
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(file, 'icon-data', 'utf8')
      }

      const env = { XDG_DATA_HOME: userShare, XDG_DATA_DIRS: sysShare }
      const iconIndex = await buildIconIndex(env, root)
      expect(await findIconPath('custom-app', env, root, iconIndex)).toBe(customThemeIcon)
      expect(await findIconPath('retro-term', env, root, iconIndex)).toBe(xpmPixmap)
      expect(await findIconPath('retro-term.xpm', env, root, iconIndex)).toBe(xpmPixmap)

      // Higher-priority user Hidden=true entry shadows lower-priority system desktop entry.
      const userAppsDir = path.join(userShare, 'applications')
      const sysAppsDir = path.join(sysShare, 'applications')
      await fs.mkdir(userAppsDir, { recursive: true })
      await fs.mkdir(sysAppsDir, { recursive: true })
      await fs.writeFile(
        path.join(sysAppsDir, 'shadowed.desktop'),
        '[Desktop Entry]\nType=Application\nName=Shadowed\nExec=/usr/bin/shadowed\n',
        'utf8'
      )
      await fs.writeFile(
        path.join(userAppsDir, 'shadowed.desktop'),
        '[Desktop Entry]\nType=Application\nName=Shadowed\nExec=/usr/bin/shadowed\nHidden=true\n',
        'utf8'
      )
      await fs.writeFile(
        path.join(sysAppsDir, 'visible.desktop'),
        '[Desktop Entry]\nType=Application\nName=Visible\nExec=/usr/bin/visible\nIcon=retro-term.xpm\n',
        'utf8'
      )

      const scanned = await getApps(env, root)
      const names = scanned.map((app) => app.name)
      expect(names).toContain('Visible')
      expect(names).not.toContain('Shadowed')
      const visible = scanned.find((app) => app.name === 'Visible')
      expect(visible?.icon).toBe(`file://${xpmPixmap}`)
      expect(visible?.iconSourcePath).toBe(xpmPixmap)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
