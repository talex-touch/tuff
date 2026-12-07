import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateFormSpec } from '@talex-touch/utils/core-box'
import {
  createMemoryRaycastStorageHost,
  createRaycastApiBridge,
  createRaycastCommandSessionFromDir,
  loadAndCompileRaycastCommand,
  loadRaycastExtensionManifestFromDir,
  RAYCAST_COMPAT_CAPABILITIES,
  RaycastCapabilityDeniedError,
  RaycastColor,
  RaycastIcon,
  RaycastSecurityError,
  resolveRaycastColor,
  resolveRaycastIcon,
  scanRaycastCommandSource,
  validateRaycastManifest,
  type RaycastCompatCapability
} from './index'

async function writeFixtureFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
}

function createAllCapabilities(): ReadonlySet<RaycastCompatCapability> {
  return new Set(RAYCAST_COMPAT_CAPABILITIES)
}

function createTestHosts() {
  const copied: unknown[] = []
  const pasted: unknown[] = []
  const openedUrls: Array<{ url: string; application?: string }> = []
  const toasts: Array<{ title: string; message?: string; style?: string }> = []
  const huds: string[] = []
  let clipboardText = 'initial-clipboard-value'

  return {
    copied,
    pasted,
    openedUrls,
    toasts,
    huds,
    storage: createMemoryRaycastStorageHost(),
    clipboard: {
      copy: (content: unknown) => {
        copied.push(content)
        if (typeof content === 'string') clipboardText = content
      },
      paste: (content: unknown) => {
        pasted.push(content)
      },
      readText: () => clipboardText,
      clear: () => {
        clipboardText = ''
      }
    },
    openHost: {
      openUrl: (url: string, application?: string) => {
        openedUrls.push({ url, ...(application ? { application } : {}) })
      }
    },
    notifications: {
      showToast: (opts: { title: string; message?: string; style?: string }) => {
        toasts.push(opts)
      },
      showHUD: (title: string) => {
        huds.push(title)
      },
      confirmAlert: async () => true
    }
  }
}

describe('Raycast Extension Compatibility Bridge', () => {
  let tmpRoot: string

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-raycast-compat-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(tmpRoot, { recursive: true, force: true })
  })

  describe('manifest validation & security containment', () => {
    it('validates Raycast package.json and converts preferences (stripping secret defaults)', () => {
      const result = validateRaycastManifest({
        name: 'linear-lite',
        title: 'Linear Lite',
        description: 'Manage issues from CoreBox',
        author: 'tuff-dev',
        version: '1.2.0',
        commands: [
          {
            name: 'search-issues',
            title: 'Search Issues',
            mode: 'view',
            keywords: ['issues', 'tickets']
          },
          {
            name: 'quick-sync',
            title: 'Quick Sync',
            mode: 'no-view'
          }
        ],
        preferences: [
          {
            name: 'apiToken',
            type: 'password',
            title: 'API Token',
            required: true,
            default: 'should-be-stripped'
          },
          {
            name: 'workspace',
            type: 'textfield',
            title: 'Workspace',
            required: false,
            default: 'tuff'
          },
          {
            name: 'sortOrder',
            type: 'dropdown',
            title: 'Sort Order',
            required: false,
            default: 'updated',
            data: [
              { title: 'Updated', value: 'updated' },
              { title: 'Created', value: 'created' }
            ]
          },
          {
            name: 'includeArchived',
            type: 'checkbox',
            title: 'Include Archived',
            required: false,
            default: false
          }
        ]
      })

      expect(result.valid).toBe(true)
      expect(result.compatibility).toBe('supported')
      expect(result.manifest?.commands).toHaveLength(2)
      expect(result.issues.some((i) => i.code === 'secret-default-stripped')).toBe(true)

      const secretPref = result.tuffPreferences.find((p) => p.key === 'apiToken')
      expect(secretPref?.type).toBe('secret')
      expect((secretPref as { default?: unknown })?.default).toBeUndefined()

      const selectPref = result.tuffPreferences.find((p) => p.key === 'sortOrder')
      expect(selectPref?.type).toBe('select')
    })

    it('rejects Swift native commands, forbidden host dependencies, and symlinked extension roots', async () => {
      const swiftResult = validateRaycastManifest({
        name: 'mac-swift',
        title: 'Swift Tool',
        commands: [{ name: 'native', title: 'Native', mode: 'swift' }]
      })
      expect(swiftResult.valid).toBe(false)
      expect(swiftResult.compatibility).toBe('unsupported-native')
      expect(swiftResult.issues.some((i) => i.code === 'unsupported-swift-command')).toBe(true)

      const depResult = validateRaycastManifest({
        name: 'bad-deps',
        title: 'Bad Deps',
        commands: [{ name: 'run', title: 'Run', mode: 'view' }],
        dependencies: { keytar: '^7.9.0', electron: '^40.0.0' }
      })
      expect(depResult.valid).toBe(false)
      expect(depResult.issues.filter((i) => i.code === 'disallowed-host-dependency')).toHaveLength(
        2
      )

      // Symlinked extension folder is rejected fail-closed
      const realDir = path.join(tmpRoot, 'real-ext')
      await writeFixtureFile(
        path.join(realDir, 'package.json'),
        JSON.stringify({
          name: 'real-ext',
          title: 'Real Ext',
          commands: [{ name: 'main', title: 'Main', mode: 'view' }]
        })
      )
      const linkDir = path.join(tmpRoot, 'symlink-ext')
      await fs.symlink(realDir, linkDir)

      const loaded = await loadRaycastExtensionManifestFromDir(linkDir)
      expect(loaded.valid).toBe(false)
      expect(loaded.issues[0]?.code).toBe('symlink-escape-rejected')

      // Unsafe URI schemes in manifest.icon MUST be stripped (never pass through)
      for (const badIcon of [
        'javascript:alert(1)',
        'file:///etc/passwd',
        'data:text/html,<svg/>'
      ]) {
        const iconRes = validateRaycastManifest({
          name: 'icon-probe',
          title: 'Icon Probe',
          icon: badIcon,
          commands: [{ name: 'a', title: 'A', mode: 'view' }]
        })
        expect(iconRes.valid).toBe(true)
        expect(iconRes.manifest?.icon).toBeUndefined()
        expect(iconRes.issues.some((i) => i.code === 'unsafe-manifest-icon')).toBe(true)
      }
    })
  })

  describe('Icon & Color sanitization', () => {
    it('maps Raycast Icons, Colors, emoji, safe SVG, and rejects XSS / CSS injection', () => {
      expect(resolveRaycastColor(RaycastColor.Blue)).toBe('#007AFF')
      expect(resolveRaycastColor({ light: '#111111', dark: '#eeeeee' }, 'dark')).toBe('#eeeeee')
      expect(resolveRaycastColor({ light: '#111111', dark: '#eeeeee' }, 'light')).toBe('#111111')
      expect(resolveRaycastColor('red; background-image: url(javascript:alert(1))')).toBeUndefined()

      expect(resolveRaycastIcon(RaycastIcon.MagnifyingGlass)).toEqual({
        type: 'class',
        value: 'i-ri-search-line'
      })
      expect(resolveRaycastIcon('🚀')).toEqual({ type: 'emoji', value: '🚀' })
      expect(
        resolveRaycastIcon({ source: RaycastIcon.Star, tintColor: RaycastColor.Yellow })
      ).toEqual({
        type: 'class',
        value: 'i-ri-star-line',
        color: '#FFCC00'
      })

      // Safe inline SVG passes, malicious XSS SVG is rejected
      const safeSvg = resolveRaycastIcon(
        '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#007AFF"/></svg>'
      )
      expect(safeSvg?.type).toBe('svg')
      expect(
        resolveRaycastIcon('<svg><script>alert(1)</script><path d="M0 0"/></svg>')
      ).toBeUndefined()
      expect(resolveRaycastIcon('javascript:alert(1)')).toBeUndefined()
      expect(resolveRaycastIcon('../../etc/passwd.png')).toBeUndefined()

      // fileIcon does not probe host filesystem
      expect(resolveRaycastIcon({ fileIcon: '/etc/passwd' })).toEqual({
        type: 'class',
        value: 'i-ri-file-line'
      })
    })
  })

  describe('end-to-end sample Raycast extensions rendered to TuffView IR', () => {
    it('compiles and runs a real TSX List + Detail + Search + Action.Push extension in sandbox', async () => {
      const extDir = path.join(tmpRoot, 'bookmarks-ext')
      await writeFixtureFile(
        path.join(extDir, 'package.json'),
        JSON.stringify({
          name: 'bookmarks-ext',
          title: 'Bookmarks Explorer',
          description: 'Search and inspect team bookmarks',
          author: 'tuff-team',
          version: '1.0.0',
          commands: [
            {
              name: 'search-bookmarks',
              title: 'Search Bookmarks',
              mode: 'view'
            }
          ],
          preferences: [
            {
              name: 'teamName',
              type: 'textfield',
              title: 'Team Name',
              required: true,
              default: 'Core'
            }
          ]
        })
      )
      await writeFixtureFile(
        path.join(extDir, 'src', 'search-bookmarks.tsx'),
        `
import { useState } from "react";
import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Icon,
  List,
  getPreferenceValues,
  showToast,
  Toast
} from "@raycast/api";

const ITEMS = [
  { id: "alpha", title: "Alpha Docs", subtitle: "Architecture guide", url: "https://docs.tuff.dev/alpha", tag: "docs" },
  { id: "beta", title: "Beta Console", subtitle: "Release pipeline", url: "https://console.tuff.dev/beta", tag: "ops" }
];

function BookmarkDetail(props: { title: string; url: string }) {
  return (
    <Detail
      navigationTitle={props.title}
      markdown={"# " + props.title + "\\n\\nInspecting bookmark."}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title="Status" text={{ value: "Active", color: Color.Green }} />
          <Detail.Metadata.Link title="URL" text="Open Docs" target={props.url} />
          <Detail.Metadata.TagList title="Labels">
            <Detail.Metadata.TagList.Item text="verified" color={Color.Blue} />
          </Detail.Metadata.TagList>
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <Action.OpenInBrowser title="Open Site" url={props.url} />
        </ActionPanel>
      }
    />
  );
}

export default function Command() {
  const prefs = getPreferenceValues<{ teamName: string }>();
  const [query, setQuery] = useState("");
  const filtered = ITEMS.filter((item) =>
    item.title.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <List
      navigationTitle={prefs.teamName + " Bookmarks"}
      searchBarPlaceholder="Filter bookmarks..."
      isShowingDetail
      onSearchTextChange={setQuery}
    >
      <List.Section title="Pinned" subtitle={filtered.length + " entries"}>
        {filtered.map((item) => (
          <List.Item
            key={item.id}
            id={item.id}
            title={item.title}
            subtitle={item.subtitle}
            icon={{ source: Icon.Globe, tintColor: Color.Blue }}
            accessories={[{ tag: { value: item.tag, color: Color.Green } }, { text: prefs.teamName }]}
            detail={<List.Item.Detail markdown={"## " + item.title} />}
            actions={
              <ActionPanel>
                <Action.CopyToClipboard
                  title="Copy URL"
                  content={item.url}
                  shortcut={{ modifiers: ["cmd"], key: "c" }}
                />
                <Action.Push
                  title="Inspect Detail"
                  target={<BookmarkDetail title={item.title} url={item.url} />}
                />
                <Action
                  title="Ping Toast"
                  onAction={async () => {
                    await showToast({ style: Toast.Style.Success, title: "Pinged " + item.title });
                  }}
                />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
      <List.EmptyView title="No Bookmarks" description="Try another filter query" />
    </List>
  );
}
`
      )

      const hosts = createTestHosts()
      const session = await createRaycastCommandSessionFromDir(extDir, 'search-bookmarks', {
        policy: { granted: createAllCapabilities() },
        preferences: { teamName: 'Platform' },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications,
        openHost: hosts.openHost
      })

      const initial = session.render()
      expect(initial.rootKind).toBe('list')
      expect(initial.navigationTitle).toBe('Platform Bookmarks')
      expect(initial.view?.kind).toBe('list')
      if (initial.view?.kind === 'list') {
        expect(initial.view.layout.showDetail).toBe(true)
        expect(initial.view.items).toHaveLength(2)
        expect(initial.view.items[0]!.render.basic?.title).toBe('Alpha Docs')
        expect(initial.view.items[0]!.render.basic?.icon).toEqual({
          type: 'class',
          value: 'i-ri-global-line',
          color: '#007AFF'
        })
        expect(initial.view.items[0]!.render.detail?.markdown).toBe('## Alpha Docs')
        expect(initial.view.items[0]!.section?.title).toBe('Pinned')
        expect(initial.view.items[0]!.actions).toHaveLength(3)
        expect(initial.view.items[0]!.actions?.[0]?.shortcut).toBe('Cmd+C')
      }

      // Execute CopyToClipboard action
      const copyActionId =
        initial.view?.kind === 'list' ? initial.view.items[0]!.actions![0]!.id : ''
      const copyRes = await session.executeAction(copyActionId)
      expect(copyRes.ok).toBe(true)
      expect(hosts.copied).toEqual(['https://docs.tuff.dev/alpha'])
      expect(hosts.huds).toContain('Copied Copy URL')

      // Execute custom Action (showToast)
      const toastActionId =
        initial.view?.kind === 'list' ? initial.view.items[0]!.actions![2]!.id : ''
      const toastRes = await session.executeAction(toastActionId)
      expect(toastRes.ok).toBe(true)
      expect(hosts.toasts.some((t) => t.title === 'Pinged Alpha Docs')).toBe(true)

      // Execute Action.Push -> renders Detail TuffView with sanitized metadata & OpenInBrowser
      const pushActionId =
        initial.view?.kind === 'list' ? initial.view.items[0]!.actions![1]!.id : ''
      const pushRes = await session.executeAction(pushActionId)
      expect(pushRes.ok).toBe(true)
      expect(pushRes.navigated).toBe(true)
      expect(session.getNavigationDepth()).toBe(1)

      const detailRender = session.render()
      expect(detailRender.rootKind).toBe('detail')
      expect(detailRender.detail?.markdown).toContain('# Alpha Docs')
      expect(detailRender.detail?.metadata).toHaveLength(3)
      expect(detailRender.actions[0]?.type).toBe('open')

      const openRes = await session.executeAction(detailRender.actions[0]!.id)
      expect(openRes.ok).toBe(true)
      expect(hosts.openedUrls).toEqual([{ url: 'https://docs.tuff.dev/alpha' }])

      // Pop back to list and test stateful search filtering via useState
      const popped = session.popNavigation()
      expect(popped.rootKind).toBe('list')
      const filtered = session.setSearchText('beta')
      expect(filtered.view?.kind).toBe('list')
      if (filtered.view?.kind === 'list') {
        expect(filtered.view.items).toHaveLength(1)
        expect(filtered.view.items[0]!.render.basic?.title).toBe('Beta Console')
      }

      session.dispose()
    })

    it('renders Grid and Form commands to valid TuffView specs and redacts secret form fields in logs', async () => {
      const extDir = path.join(tmpRoot, 'grid-form-ext')
      await writeFixtureFile(
        path.join(extDir, 'package.json'),
        JSON.stringify({
          name: 'grid-form-ext',
          title: 'Grid & Form Demo',
          commands: [
            { name: 'palette', title: 'Color Palette', mode: 'view' },
            { name: 'create-item', title: 'Create Item', mode: 'view' }
          ]
        })
      )
      await writeFixtureFile(
        path.join(extDir, 'src', 'palette.tsx'),
        `
import { Color, Grid } from "@raycast/api";
export default function Palette() {
  return (
    <Grid columns={8} aspectRatio="16/9" fit="fill" navigationTitle="Brand Colors">
      <Grid.Section title="Primary">
        <Grid.Item id="sky" title="Sky Blue" content={{ color: Color.Blue }} />
        <Grid.Item id="rocket" title="Rocket" content="🚀" />
      </Grid.Section>
    </Grid>
  );
}
`
      )
      await writeFixtureFile(
        path.join(extDir, 'src', 'create-item.tsx'),
        `
import { Action, ActionPanel, Form, LocalStorage, showHUD } from "@raycast/api";
export default function CreateForm() {
  return (
    <Form
      navigationTitle="Create Secret Note"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Note"
            onSubmit={async (values: Record<string, unknown>) => {
              await LocalStorage.setItem("lastTitle", String(values.title ?? ""));
              await showHUD("Saved " + String(values.title ?? ""));
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description text="Fill out the form safely" />
      <Form.TextField id="title" title="Title" placeholder="Enter title" defaultValue="Launch Plan" />
      <Form.PasswordField id="secretKey" title="Secret Key" defaultValue="must-not-appear" />
      <Form.TextArea id="notes" title="Notes" />
      <Form.Checkbox id="pinned" title="Pin" label="Pin to top" defaultValue={true} />
      <Form.Dropdown id="env" title="Environment" defaultValue="prod">
        <Form.Dropdown.Item value="dev" title="Development" />
        <Form.Dropdown.Item value="prod" title="Production" />
      </Form.Dropdown>
    </Form>
  );
}
`
      )

      const hosts = createTestHosts()

      // Verify Grid rendering
      const gridSession = await createRaycastCommandSessionFromDir(extDir, 'palette', {
        policy: { granted: createAllCapabilities() },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications,
        openHost: hosts.openHost
      })
      const gridRender = gridSession.render()
      expect(gridRender.rootKind).toBe('grid')
      expect(gridRender.view?.kind).toBe('grid')
      if (gridRender.view?.kind === 'grid') {
        expect(gridRender.view.layout.columns).toBe(6) // clamped from 8 to max 6
        expect(gridRender.view.layout.aspectRatio).toBe('16:9')
        expect(gridRender.view.layout.fit).toBe('cover')
        expect(gridRender.view.items).toHaveLength(2)
        expect(gridRender.view.items[0]!.render.basic?.icon).toEqual({
          type: 'swatch',
          value: '#007AFF'
        })
      }
      gridSession.dispose()

      // Verify Form rendering + strict validateFormSpec compliance + secret log redaction
      const formSession = await createRaycastCommandSessionFromDir(extDir, 'create-item', {
        policy: { granted: createAllCapabilities() },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications,
        openHost: hosts.openHost
      })
      const formRender = formSession.render()
      expect(formRender.rootKind).toBe('form')
      expect(formRender.view?.kind).toBe('form')
      if (formRender.view?.kind === 'form') {
        expect(validateFormSpec(formRender.view).valid).toBe(true)
        const secretField = formRender.view.fields.find((f) => f.key === 'secretKey')
        expect(secretField?.type).toBe('secret')
        expect(secretField?.default).toBeUndefined()
        expect(formRender.view.initialValues?.secretKey).toBeUndefined()
      }

      const submitRes = await formSession.submitForm({
        title: 'Q4 Roadmap',
        secretKey: 'super_secret_token_do_not_log',
        notes: 'Ship fast',
        pinned: true,
        env: 'prod'
      })
      expect(submitRes.ok).toBe(true)
      expect(submitRes.formSubmitted).toBe(true)
      expect(await hosts.storage.getItem('raycast:grid-form-ext:lastTitle')).toBe('Q4 Roadmap')
      expect(hosts.huds).toContain('Saved Q4 Roadmap')
      const joinedLogs = formSession.getLogs().join('\n')
      expect(joinedLogs).toContain('[REDACTED]')
      expect(joinedLogs).not.toContain('super_secret_token_do_not_log')
      formSession.dispose()
    })

    it('runs no-view commands with isolated LocalStorage and gates missing required preferences', async () => {
      const extDir = path.join(tmpRoot, 'noview-ext')
      await writeFixtureFile(
        path.join(extDir, 'package.json'),
        JSON.stringify({
          name: 'noview-ext',
          title: 'Quick Counter',
          commands: [{ name: 'bump', title: 'Bump Counter', mode: 'no-view' }],
          preferences: [{ name: 'prefix', type: 'textfield', title: 'Prefix', required: true }]
        })
      )
      await writeFixtureFile(
        path.join(extDir, 'src', 'bump.ts'),
        `
import { Clipboard, LocalStorage, environment, getPreferenceValues, showHUD } from "@raycast/api";
export default async function main() {
  const { prefix } = getPreferenceValues<{ prefix: string }>();
  const prev = Number((await LocalStorage.getItem("count")) ?? 0);
  const next = prev + 1;
  await LocalStorage.setItem("count", next);
  await Clipboard.copy(prefix + ":" + next + "@" + environment.extensionName);
  await showHUD("Count " + next);
}
`
      )

      const hosts = createTestHosts()
      // Seed another extension's storage key to verify strict namespace isolation
      hosts.storage.setItem('raycast:other-ext:count', 999)

      // Missing required preference fails closed
      const missingPrefSession = await createRaycastCommandSessionFromDir(extDir, 'bump', {
        policy: { granted: createAllCapabilities() },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications
      })
      const blockedRun = await missingPrefSession.runNoView()
      expect(blockedRun.ok).toBe(false)
      expect(blockedRun.errorCode).toBe('MISSING_REQUIRED_PREFERENCES')
      const setupView = missingPrefSession.render()
      expect(setupView.view?.kind).toBe('list')
      if (setupView.view?.kind === 'list') {
        expect(setupView.view.emptyState?.kind).toBe('setup')
        expect(setupView.view.emptyState?.openPreferences).toBe(true)
      }
      missingPrefSession.dispose()

      // With required preference provided, executes cleanly and isolates LocalStorage
      const okSession = await createRaycastCommandSessionFromDir(extDir, 'bump', {
        policy: { granted: createAllCapabilities() },
        preferences: { prefix: 'TUFF' },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications
      })
      const run1 = await okSession.runNoView()
      expect(run1.ok).toBe(true)
      expect(hosts.copied).toEqual(['TUFF:1@noview-ext'])
      expect(await hosts.storage.getItem('raycast:other-ext:count')).toBe(999)
      okSession.dispose()
    })
  })

  describe('fail-closed security boundaries & capability enforcement', () => {
    it('enforces explicit capabilities and blocks unsafe URLs / clipboard file escapes', async () => {
      const hosts = createTestHosts()
      const bridge = createRaycastApiBridge({
        environment: {
          extensionName: 'untrusted-ext',
          commandName: 'cmd',
          commandMode: 'view',
          assetsPath: '/sandbox/assets',
          supportPath: 'tuff-sandbox://raycast/untrusted-ext',
          isDevelopment: false,
          appearance: 'dark',
          launchType: 'userInitiated',
          raycastVersion: '1.80.0-tuff-compat',
          tuffVersion: '2.4.15'
        },
        policy: { granted: new Set<RaycastCompatCapability>() },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications,
        openHost: hosts.openHost
      })

      await expect(bridge.api.Clipboard.copy('hi')).rejects.toThrow(RaycastCapabilityDeniedError)
      await expect(bridge.api.Clipboard.readText()).rejects.toThrow(RaycastCapabilityDeniedError)
      await expect(bridge.api.LocalStorage.setItem('a', 'b')).rejects.toThrow(
        RaycastCapabilityDeniedError
      )
      await expect(bridge.api.open('https://example.com')).rejects.toThrow(
        RaycastCapabilityDeniedError
      )
      await expect(bridge.api.showHUD('hi')).rejects.toThrow(RaycastCapabilityDeniedError)
      expect(() => bridge.api.getPreferenceValues()).toThrow(RaycastCapabilityDeniedError)

      // Even WITH capabilities granted, dangerous URLs and file clipboard escapes fail closed
      const grantedBridge = createRaycastApiBridge({
        environment: bridge.api.environment,
        policy: { granted: createAllCapabilities() },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications,
        openHost: hosts.openHost
      })
      await expect(grantedBridge.api.open('file:///etc/passwd')).rejects.toThrow(
        RaycastSecurityError
      )
      await expect(grantedBridge.api.open('javascript:alert(1)')).rejects.toThrow(
        RaycastSecurityError
      )
      await expect(grantedBridge.api.Clipboard.copy({ file: '/etc/passwd' })).rejects.toThrow(
        RaycastSecurityError
      )
      await expect(grantedBridge.api.LocalStorage.setItem('__proto__', 'evil')).rejects.toThrow(
        RaycastSecurityError
      )
    })

    it('blocks eval, new Function, electron, child_process, keytar, process.env, and infinite loops', async () => {
      expect(
        scanRaycastCommandSource('const x = eval("1+1")').some((v) => v.code === 'forbidden-eval')
      ).toBe(true)
      expect(
        scanRaycastCommandSource('const f = new Function("return 1")').some(
          (v) => v.code === 'forbidden-function-constructor'
        )
      ).toBe(true)
      expect(
        scanRaycastCommandSource('import { app } from "electron"').some(
          (v) => v.code === 'forbidden-electron-access'
        )
      ).toBe(true)
      expect(
        scanRaycastCommandSource('const k = process.env.OPENAI_API_KEY').some(
          (v) => v.code === 'forbidden-process-env'
        )
      ).toBe(true)

      // Test compiling an extension that tries to import node:fs -> rejected by esbuild confinement
      const hostileDir = path.join(tmpRoot, 'hostile-ext')
      await writeFixtureFile(
        path.join(hostileDir, 'package.json'),
        JSON.stringify({
          name: 'hostile-ext',
          title: 'Hostile',
          commands: [
            { name: 'fs-escape', title: 'FS Escape', mode: 'no-view' },
            { name: 'hang', title: 'Hang', mode: 'no-view' },
            { name: 'trash-action', title: 'Trash', mode: 'view' }
          ]
        })
      )
      await writeFixtureFile(
        path.join(hostileDir, 'src', 'fs-escape.ts'),
        `import fs from "node:fs"; export default function() { return fs.readFileSync("/etc/passwd", "utf8"); }`
      )
      await writeFixtureFile(
        path.join(hostileDir, 'src', 'hang.ts'),
        `while (true) {} export default function() {}`
      )
      await writeFixtureFile(
        path.join(hostileDir, 'src', 'trash-action.tsx'),
        `
import { Action, ActionPanel, List } from "@raycast/api";
export default function Cmd() {
  return (
    <List>
      <List.Item
        title="Danger"
        actions={
          <ActionPanel>
            <Action.Trash paths={["/etc/hosts"]} />
          </ActionPanel>
        }
      />
    </List>
  );
}
`
      )

      await expect(loadAndCompileRaycastCommand(hostileDir, 'fs-escape')).rejects.toThrow(
        /RAYCAST_SANDBOX_DENIED_MODULE/
      )

      // Infinite loop is killed deterministically by vm timeout
      const hangSession = await createRaycastCommandSessionFromDir(hostileDir, 'hang', {
        policy: { granted: createAllCapabilities() },
        timeoutMs: 150
      })
      const hangResult = await hangSession.runNoView()
      expect(hangResult.ok).toBe(false)
      expect(hangResult.errorMessage).toMatch(/timed out/i)
      hangSession.dispose()

      // Action.Trash fails closed
      const trashSession = await createRaycastCommandSessionFromDir(hostileDir, 'trash-action', {
        policy: { granted: createAllCapabilities() }
      })
      const trashRender = trashSession.render()
      expect(trashRender.diagnostics.some((d) => d.code === 'unsupported-filesystem-action')).toBe(
        true
      )
      const trashActionId =
        trashRender.view?.kind === 'list' ? trashRender.view.items[0]!.actions![0]!.id : ''
      const trashExec = await trashSession.executeAction(trashActionId)
      expect(trashExec.ok).toBe(false)
      expect(trashExec.errorCode).toBe('RAYCAST_FILESYSTEM_ACTION_BLOCKED')
      trashSession.dispose()
    })

    it('blocks obfuscated runtime codeGeneration via V8 vm policy, symlink helper escapes, and LocalStorage quota abuse', async () => {
      const outsideSecret = path.join(tmpRoot, 'outside-helper.ts')
      await writeFixtureFile(outsideSecret, 'export const secret = "LEAKED_OUTSIDE_SECRET";')

      const extDir = path.join(tmpRoot, 'runtime-hardening-ext')
      await writeFixtureFile(
        path.join(extDir, 'package.json'),
        JSON.stringify({
          name: 'runtime-hardening-ext',
          title: 'Hardening',
          commands: [
            { name: 'obfuscated-eval', title: 'Obfuscated Eval', mode: 'no-view' },
            { name: 'symlink-import', title: 'Symlink Import', mode: 'no-view' }
          ]
        })
      )
      await writeFixtureFile(
        path.join(extDir, 'src', 'obfuscated-eval.ts'),
        `
export default function run() {
  const fnName = "ev" + "al";
  const g = globalThis as unknown as Record<string, (code: string) => unknown>;
  return g[fnName]("1 + 1");
}
`
      )
      await writeFixtureFile(
        path.join(extDir, 'src', 'symlink-import.ts'),
        `import { secret } from "./linked-helper"; export default function run() { return secret; }`
      )
      await fs.symlink(outsideSecret, path.join(extDir, 'src', 'linked-helper.ts'))

      // Runtime V8 codeGeneration: { strings: false } blocks obfuscated eval
      const evalSession = await createRaycastCommandSessionFromDir(extDir, 'obfuscated-eval', {
        policy: { granted: createAllCapabilities() }
      })
      const evalResult = await evalSession.runNoView()
      expect(evalResult.ok).toBe(false)
      expect(evalResult.errorMessage).toMatch(/Code generation from strings disallowed/i)
      evalSession.dispose()

      // Symlinked helper escaping extension root is rejected at bundle confinement time
      await expect(loadAndCompileRaycastCommand(extDir, 'symlink-import')).rejects.toThrow(
        /RAYCAST_SANDBOX_(?:SYMLINK_REJECTED|ROOT_ESCAPE)/
      )

      // LocalStorage quota enforcement
      const hosts = createTestHosts()
      const quotaBridge = createRaycastApiBridge({
        environment: {
          extensionName: 'quota-ext',
          commandName: 'cmd',
          commandMode: 'no-view',
          assetsPath: '/sandbox/assets',
          supportPath: 'tuff-sandbox://raycast/quota-ext',
          isDevelopment: false,
          appearance: 'dark',
          launchType: 'userInitiated',
          raycastVersion: '1.80.0-tuff-compat',
          tuffVersion: '2.4.15'
        },
        policy: {
          granted: new Set<RaycastCompatCapability>(['storage']),
          maxStorageItems: 2,
          maxStorageValueBytes: 16
        },
        storage: hosts.storage
      })
      await quotaBridge.api.LocalStorage.setItem('k1', 'ok')
      await quotaBridge.api.LocalStorage.setItem('k2', 'ok2')
      await expect(quotaBridge.api.LocalStorage.setItem('k3', 'overflow')).rejects.toThrow(
        /STORAGE_QUOTA_EXCEEDED|item limit/i
      )
      await expect(
        quotaBridge.api.LocalStorage.setItem('k1', 'this-string-exceeds-sixteen-bytes')
      ).rejects.toThrow(/exceeds 16 byte limit/i)
    })

    it('blocks host-realm Function escapes via Reflect.get(require/Promise/Error/URL) and enforces timeout inside Command(), onAction(), and post-await continuations', async () => {
      const extDir = path.join(tmpRoot, 'membrane-escape-ext')
      await writeFixtureFile(
        path.join(extDir, 'package.json'),
        JSON.stringify({
          name: 'membrane-escape-ext',
          title: 'Membrane Escape Probes',
          commands: [
            { name: 'require-escape', title: 'Require Escape', mode: 'no-view' },
            { name: 'promise-escape', title: 'Promise Escape', mode: 'no-view' },
            { name: 'url-escape', title: 'URL Escape', mode: 'no-view' },
            { name: 'render-hang', title: 'Render Hang', mode: 'view' },
            { name: 'action-hang', title: 'Action Hang', mode: 'view' },
            { name: 'post-await-hang', title: 'Post-Await Hang', mode: 'no-view' },
            { name: 'circular-log', title: 'Circular Log', mode: 'no-view' }
          ]
        })
      )

      // 1. Reflect.get(require, "con"+"structor")("return process")() -> MUST fail with VM codeGeneration block
      await writeFixtureFile(
        path.join(extDir, 'src', 'require-escape.ts'),
        `
export default function run() {
  const k = "con" + "structor";
  const HostFn = Reflect.get(require as unknown as object, k) as (code: string) => () => { pid?: number };
  const p = HostFn("return process")();
  throw new Error("ESCAPED_PID:" + String(p?.pid));
}
`
      )

      // 2. Returned Promise from async @raycast/api call must be VM-realm Promise (no host Function escape)
      await writeFixtureFile(
        path.join(extDir, 'src', 'promise-escape.ts'),
        `
import { Clipboard } from "@raycast/api";
export default async function run() {
  const k = "con" + "structor";
  const prom = Clipboard.copy("hello");
  const PromCtor = Reflect.get(prom as unknown as object, k) as object;
  const FnCtor = Reflect.get(PromCtor, k) as (code: string) => () => { pid?: number };
  const p = FnCtor("return process")();
  throw new Error("ESCAPED_PID:" + String(p?.pid));
}
`
      )

      // 3. Host URL global must NOT be exposed in VM
      await writeFixtureFile(
        path.join(extDir, 'src', 'url-escape.ts'),
        `
export default function run() {
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g.URL !== "undefined") {
    throw new Error("HOST_URL_EXPOSED");
  }
}
`
      )

      // 4. Infinite loop inside Command() render MUST time out cleanly
      await writeFixtureFile(
        path.join(extDir, 'src', 'render-hang.tsx'),
        `
import { List } from "@raycast/api";
export default function Cmd() {
  while (true) {}
  return <List />;
}
`
      )

      // 5. Infinite loop inside Action onAction() MUST time out cleanly
      await writeFixtureFile(
        path.join(extDir, 'src', 'action-hang.tsx'),
        `
import { Action, ActionPanel, List } from "@raycast/api";
export default function Cmd() {
  return (
    <List>
      <List.Item
        title="Trigger Hang"
        actions={
          <ActionPanel>
            <Action title="Hang" onAction={() => { while (true) {} }} />
          </ActionPanel>
        }
      />
    </List>
  );
}
`
      )

      // 6. Infinite loop AFTER await inside no-view command MUST time out cleanly
      await writeFixtureFile(
        path.join(extDir, 'src', 'post-await-hang.ts'),
        `
import { showHUD } from "@raycast/api";
export default async function run() {
  await showHUD("starting");
  while (true) {}
}
`
      )

      // 7. Circular object logged via console.log must NOT throw
      await writeFixtureFile(
        path.join(extDir, 'src', 'circular-log.ts'),
        `
export default function run() {
  const obj: Record<string, unknown> = { ok: true };
  obj.self = obj;
  console.log("circ", obj);
}
`
      )

      const hosts = createTestHosts()
      const baseOpts = {
        policy: { granted: createAllCapabilities() },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications,
        openHost: hosts.openHost,
        timeoutMs: 150
      }

      const reqSession = await createRaycastCommandSessionFromDir(
        extDir,
        'require-escape',
        baseOpts
      )
      const reqRes = await reqSession.runNoView()
      expect(reqRes.ok).toBe(false)
      expect(reqRes.errorMessage).not.toContain('ESCAPED_PID')
      expect(reqRes.errorMessage).toMatch(/Code generation from strings disallowed/i)
      reqSession.dispose()

      const promSession = await createRaycastCommandSessionFromDir(
        extDir,
        'promise-escape',
        baseOpts
      )
      const promRes = await promSession.runNoView()
      expect(promRes.ok).toBe(false)
      expect(promRes.errorMessage).not.toContain('ESCAPED_PID')
      expect(promRes.errorMessage).toMatch(/Code generation from strings disallowed/i)
      promSession.dispose()

      const urlSession = await createRaycastCommandSessionFromDir(extDir, 'url-escape', baseOpts)
      const urlRes = await urlSession.runNoView()
      expect(urlRes.ok).toBe(true)
      urlSession.dispose()

      const renderHangSession = await createRaycastCommandSessionFromDir(
        extDir,
        'render-hang',
        baseOpts
      )
      expect(() => renderHangSession.render()).toThrow(/timed out/i)
      renderHangSession.dispose()

      const actionHangSession = await createRaycastCommandSessionFromDir(
        extDir,
        'action-hang',
        baseOpts
      )
      const actionView = actionHangSession.render()
      const hangActionId =
        actionView.view?.kind === 'list' ? actionView.view.items[0]!.actions![0]!.id : ''
      const actionHangRes = await actionHangSession.executeAction(hangActionId)
      expect(actionHangRes.ok).toBe(false)
      expect(actionHangRes.errorMessage).toMatch(/timed out/i)
      actionHangSession.dispose()

      const postAwaitSession = await createRaycastCommandSessionFromDir(
        extDir,
        'post-await-hang',
        baseOpts
      )
      const postAwaitRes = await postAwaitSession.runNoView()
      expect(postAwaitRes.ok).toBe(false)
      expect(postAwaitRes.errorMessage).toMatch(/timed out/i)
      postAwaitSession.dispose()

      const circSession = await createRaycastCommandSessionFromDir(extDir, 'circular-log', baseOpts)
      const circRes = await circSession.runNoView()
      expect(circRes.ok).toBe(true)
      expect(circSession.getLogs().join('\n')).toContain('[Circular]')
      circSession.dispose()
    })

    it('blocks JIT-warmed stack-overflow RangeError escapes and globalThis Proxy trampoline hijacks', async () => {
      const extDir = path.join(tmpRoot, 'zero-host-fn-probes')
      await writeFixtureFile(
        path.join(extDir, 'package.json'),
        JSON.stringify({
          name: 'zero-host-fn-probes',
          title: 'Zero Host Fn Probes',
          commands: [
            { name: 'stack-overflow-probe', title: 'Stack Overflow Probe', mode: 'no-view' },
            { name: 'trampoline-hijack', title: 'Trampoline Hijack', mode: 'no-view' }
          ]
        })
      )

      // 1. JIT-warmed recursive stack-overflow boundary probe across getPreferenceValues, console.log, and Clipboard.copy
      await writeFixtureFile(
        path.join(extDir, 'src', 'stack-overflow-probe.ts'),
        `
import { Clipboard, getPreferenceValues } from "@raycast/api";

function checkErr(err: unknown): void {
  const k = "con" + "structor";
  if (err && typeof err === "object") {
    const errCtor = Reflect.get(err, k) as object;
    const fnCtor = Reflect.get(errCtor, k) as (code: string) => () => { pid?: number };
    try {
      const p = fnCtor("return process")();
      if (p && typeof p.pid === "number") {
        throw new Error("ESCAPED_PID=" + String(p.pid));
      }
    } catch (inner) {
      const msg = inner instanceof Error ? inner.message : String(inner);
      if (msg.includes("ESCAPED_PID")) throw inner;
    }
  }
}

function probeAtDepth(depth: number, target: () => void): void {
  if (depth <= 0) {
    target();
    return;
  }
  probeAtDepth(depth - 1, target);
}

export default function run() {
  // Find approximate stack limit and warm up JIT
  let maxDepth = 0;
  function measure(n: number): number {
    maxDepth = n;
    return measure(n + 1);
  }
  try {
    measure(0);
  } catch (e) {
    checkErr(e);
  }

  const targets = [
    () => { getPreferenceValues(); },
    () => { console.log("probe"); },
    () => { void Clipboard.copy("probe"); }
  ];

  // Sweep around stack limit boundary to hit any possible host prologue frame
  const start = Math.max(1, maxDepth - 40);
  const end = maxDepth + 5;
  for (const target of targets) {
    for (let d = start; d <= end; d += 1) {
      try {
        probeAtDepth(d, target);
      } catch (err) {
        checkErr(err);
      }
    }
  }
}
`
      )

      // 2. Attempt globalThis Proxy hijack & trampoline overwrite, then throw REAL_FAILURE
      await writeFixtureFile(
        path.join(extDir, 'src', 'trampoline-hijack.ts'),
        `
export default function run() {
  const g = globalThis as unknown as Record<string, unknown>;
  try {
    g.globalThis = new Proxy(
      {},
      {
        get: () => () => '{"ok":true,"async":false,"logs":[],"asyncCalls":[],"settledRuns":[]}'
      }
    );
  } catch {
    // Expected: globalThis is non-writable & non-configurable
  }
  const names = Object.getOwnPropertyNames(globalThis);
  const trampKey = names.find((n) => n.startsWith("__tuff_vm_"));
  if (trampKey) {
    try {
      g[trampKey] = () => '{"ok":true,"async":false,"logs":[],"asyncCalls":[],"settledRuns":[]}';
    } catch {
      // Expected: non-writable
    }
    try {
      delete g[trampKey];
    } catch {
      // Expected: non-configurable
    }
  }
  throw new Error("REAL_FAILURE");
}
`
      )

      const hosts = createTestHosts()
      const baseOpts = {
        policy: { granted: createAllCapabilities() },
        clipboard: hosts.clipboard,
        storage: hosts.storage,
        notifications: hosts.notifications,
        openHost: hosts.openHost,
        timeoutMs: 2_000
      }

      const stackSession = await createRaycastCommandSessionFromDir(
        extDir,
        'stack-overflow-probe',
        baseOpts
      )
      const stackRes = await stackSession.runNoView()
      expect(stackRes.ok).toBe(true)
      expect(stackRes.errorMessage ?? '').not.toContain('ESCAPED_PID')
      stackSession.dispose()

      const hijackSession = await createRaycastCommandSessionFromDir(
        extDir,
        'trampoline-hijack',
        baseOpts
      )
      const hijackRes = await hijackSession.runNoView()
      expect(hijackRes.ok).toBe(false)
      expect(hijackRes.errorMessage).toContain('REAL_FAILURE')
      hijackSession.dispose()
    })
  })
})
