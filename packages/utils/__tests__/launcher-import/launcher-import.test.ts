import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  buildSearchEngineTargetId,
  buildSourceFingerprint,
  containsSecret,
  parseAlfredFiles,
  parseHapiGoFiles,
  parseLauncherFiles,
  parseRaycastFiles,
  parseRubickFiles,
  parseUtoolsFiles,
  parseXmlPlist,
  REDACTED_PLACEHOLDER,
  redactTextSecrets,
  sanitizeSnippetPayload,
  scrubUrlSecrets,
  type VirtualInputFile,
} from '../../launcher-import'

function textFile(relativePath: string, text: string): VirtualInputFile {
  const bytes = new TextEncoder().encode(text)
  return { relativePath, text, bytes, sizeBytes: bytes.byteLength }
}

function binaryFile(relativePath: string, bytes: Uint8Array): VirtualInputFile {
  return { relativePath, bytes, sizeBytes: bytes.byteLength }
}

describe('launcher-import secret redactor', () => {
  it('redacts API keys, GitHub/AWS tokens, Bearer/Basic auth, cookies, passwords, and private keys', () => {
    const samples = [
      'OpenAI key sk-proj-1234567890abcdefABCDEF1234',
      'GitHub ghp_1234567890abcdefghij1234567890',
      'AWS AKIAIOSFODNN7EXAMPLE',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature_token_xyz',
      'Cookie: session_id=supersecretcookie123',
      'password=my-top-secret-pass',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA123456\n-----END RSA PRIVATE KEY-----',
    ]

    for (const sample of samples) {
      expect(containsSecret(sample)).toBe(true)
      const result = redactTextSecrets(sample)
      expect(result.redacted).toBe(true)
      expect(result.text).toContain(REDACTED_PLACEHOLDER)
      expect(containsSecret(result.text)).toBe(false)
    }
  })

  it('strips auth query params, fragment tokens, and embedded URL credentials while preserving {query}', () => {
    const raw =
      'https://alice:hunter2@api.example.com/search?q={query}&token=tok_secret_123&api_key=abc999&lang=en&password=pw1#access_token=frag_tok_999&section=docs'
    const result = scrubUrlSecrets(raw)

    expect(result.url).toBe('https://api.example.com/search?q={query}&lang=en#section=docs')
    expect(result.hadCredentials).toBe(true)
    expect(result.redactedParamCount).toBe(4)
    expect(result.url).not.toContain('hunter2')
    expect(result.url).not.toContain('tok_secret_123')
    expect(result.url).not.toContain('abc999')
    expect(result.url).not.toContain('frag_tok_999')
  })

  it('rejects non-HTTP(S) schemes like javascript: and data:', () => {
    expect(scrubUrlSecrets('javascript:alert(1)').url).toBeNull()
    expect(scrubUrlSecrets('data:text/html,<h1>x</h1>').url).toBeNull()
    expect(scrubUrlSecrets('file:///etc/passwd').url).toBeNull()
  })

  it('skips pure-secret snippets and scrubs inline tokens from non-secret templates', () => {
    const pureSecret = sanitizeSnippetPayload('Production API Key', 'sk-proj-1234567890abcdef123456')
    expect(pureSecret.action).toBe('skip')

    const pemKey = sanitizeSnippetPayload(
      'SSH Deploy Key',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nabcdefghij\n-----END OPENSSH PRIVATE KEY-----',
    )
    expect(pemKey.action).toBe('skip')

    const template = sanitizeSnippetPayload(
      'Staging curl healthcheck',
      'curl -sS -H "Authorization: Bearer super_secret_token_98765" https://staging.example.com/health',
    )
    expect(template.action).toBe('keep')
    expect(template.redacted).toBe(true)
    expect(template.content).toContain(`Bearer ${REDACTED_PLACEHOLDER}`)
    expect(template.content).not.toContain('super_secret_token_98765')
  })
})

describe('pure XML plist parser', () => {
  it('parses nested dicts, arrays, booleans, numbers, dates, comments, CDATA, and XML entities', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<!-- top comment -->
<dict>
  <key>title</key>
  <string>GitHub &amp; Code &lt;Search&gt;</string>
  <key>enabled</key>
  <true/>
  <key>disabled</key>
  <false/>
  <key>count</key>
  <integer>42</integer>
  <key>ratio</key>
  <real>3.5</real>
  <key>tags</key>
  <array>
    <string><![CDATA[raw <tag> & text]]></string>
    <string>&#x4E2D;&#x6587;</string>
  </array>
</dict>
</plist>`

    const result = parseXmlPlist(xml)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toEqual({
      title: 'GitHub & Code <Search>',
      enabled: true,
      disabled: false,
      count: 42,
      ratio: 3.5,
      tags: ['raw <tag> & text', '中文'],
    })
  })

  it('returns explicit unsupported-binary-plist for bplist00 payloads', () => {
    const raw = new TextEncoder().encode('bplist00\x00\x01\x02\x03')
    const result = parseXmlPlist('bplist00', raw)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('unsupported-binary-plist')
  })

  it('rejects malformed XML and excessive nesting depth fail-closed', () => {
    const bad = parseXmlPlist('<plist><dict><key>a</key><string>unclosed</dict></plist>')
    expect(bad.ok).toBe(false)

    const deep = `<plist>${'<array>'.repeat(80)}<string>x</string>${'</array>'.repeat(80)}</plist>`
    const deepResult = parseXmlPlist(deep)
    expect(deepResult.ok).toBe(false)
    if (deepResult.ok) return
    expect(deepResult.reason).toBe('malformed-config')
  })
})

describe('Alfred parser', () => {
  it('parses snippets JSON, custom web searches XML plist, and workflow info.plist compatibility', () => {
    const files: VirtualInputFile[] = [
      textFile(
        'snippets/Dev/info.plist',
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>snippetkeywordprefix</key><string>!</string>
  <key>snippetkeywordsuffix</key><string></string>
</dict></plist>`,
      ),
      textFile(
        'snippets/Dev/greeting.json',
        JSON.stringify({
          alfredsnippet: {
            uid: 'u1',
            name: 'PR Review Note',
            keyword: 'pr',
            snippet: 'Reviewed commit: {clipboard}',
          },
        }),
      ),
      textFile(
        'snippets/Dev/secret.json',
        JSON.stringify({
          alfredsnippet: {
            uid: 'u2',
            name: 'OpenAI Key',
            keyword: 'oai',
            snippet: 'sk-proj-abcdefghijklmnopqrstuvwxyz1234',
          },
        }),
      ),
      textFile(
        'preferences/features/websearch/prefs.plist',
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>customSites</key>
  <dict>
    <key>site-1</key>
    <dict>
      <key>enabled</key><true/>
      <key>keyword</key><string>gh</string>
      <key>text</key><string>GitHub Search</string>
      <key>url</key><string>https://github.com/search?q={query}&amp;token=secret_tok_abc</string>
    </dict>
  </dict>
</dict></plist>`,
      ),
      textFile(
        'workflows/wf-url/info.plist',
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>bundleid</key><string>com.example.docs</string>
  <key>name</key><string>Docs Launcher</string>
  <key>createdby</key><string>Alex</string>
  <key>version</key><string>1.2.0</string>
  <key>variables</key><dict><key>API_TOKEN</key><string>sk-proj-11112222333344445555</string></dict>
  <key>objects</key>
  <array>
    <dict>
      <key>type</key><string>alfred.workflow.input.keyword</string>
      <key>config</key><dict><key>keyword</key><string>mdn</string><key>title</key><string>MDN Docs</string></dict>
    </dict>
    <dict>
      <key>type</key><string>alfred.workflow.action.openurl</string>
      <key>config</key><dict><key>url</key><string>https://developer.mozilla.org/en-US/search?q={query}</string></dict>
    </dict>
  </array>
</dict></plist>`,
      ),
      textFile(
        'workflows/wf-script/info.plist',
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>bundleid</key><string>com.example.applescript</string>
  <key>name</key><string>Finder Magic</string>
  <key>objects</key>
  <array>
    <dict>
      <key>type</key><string>alfred.workflow.action.applescript</string>
      <key>config</key><dict><key>script</key><string>tell application "Finder" to activate</string></dict>
    </dict>
  </array>
</dict></plist>`,
      ),
    ]

    const result = parseAlfredFiles(files)
    expect(result.sourceId).toBe('alfred')
    expect(result.snippets).toHaveLength(1)
    expect(result.snippets[0]!.keyword).toBe('!pr')
    expect(result.snippets[0]!.content).toBe('Reviewed commit: {{clipboard}}')
    expect(result.snippets[0]!.type).toBe('template')
    expect(result.redaction.skippedSecretItemCount).toBe(1)

    expect(result.quicklinks.some(q => q.keyword === 'gh' && q.url === 'https://github.com/search?q={query}')).toBe(true)
    expect(result.quicklinks.some(q => q.keyword === 'mdn' && q.kind === 'web-search')).toBe(true)
    expect(result.redaction.redactedUrlParamCount).toBe(1)

    expect(result.plugins).toHaveLength(2)
    const docsWf = result.plugins.find(p => p.sourceIdentifier === 'com.example.docs')
    const appleWf = result.plugins.find(p => p.sourceIdentifier === 'com.example.applescript')
    expect(docsWf?.compatibility).toBe('portable-direct')
    expect(appleWf?.compatibility).toBe('unsupported-native')
    expect(JSON.stringify(result)).not.toContain('sk-proj-')
    expect(JSON.stringify(result)).not.toContain('secret_tok_abc')
  })
})

describe('Raycast parser', () => {
  it('parses plaintext JSON, gzipped .rayconfig, and @raycast.* script command headers', () => {
    const gzippedConfig = gzipSync(
      JSON.stringify({
        quicklinks: [
          {
            name: 'NPM Package',
            link: 'https://www.npmjs.com/search?q={argument name="Package"}&api_key=ray_secret',
            alias: 'npm',
          },
          {
            name: 'Linear',
            link: 'https://linear.app/team/issues',
            alias: 'lin',
          },
        ],
        snippets: [
          { name: 'Sign-off', text: 'Best regards, {clipboard}', keyword: ';bye' },
        ],
        extensions: [
          {
            name: 'github',
            title: 'GitHub',
            author: 'raycast',
            version: '2.0.0',
            commands: [{ name: 'search-repos', title: 'Search Repositories', mode: 'view', alias: 'ghr' }],
          },
        ],
      }),
    )

    const shellScript = `#!/bin/bash
# @raycast.schemaVersion 1
# @raycast.title Flush DNS Cache
# @raycast.mode silent
# @raycast.packageName System Utilities
# @raycast.keywords dns,network
echo "ok"
`
    const appleScript = `-- @raycast.schemaVersion 1
-- @raycast.title Toggle Dark Mode
-- @raycast.mode silent
tell application "System Events" to beep
`

    const result = parseRaycastFiles(
      [
        binaryFile('backup.rayconfig', gzippedConfig),
        textFile('scripts/flush-dns.sh', shellScript),
        textFile('scripts/dark-mode.applescript', appleScript),
      ],
      {
        gunzip: (bytes, maxBytes) => new Uint8Array(gunzipSync(bytes, { maxOutputLength: maxBytes })),
      },
    )

    expect(result.degradedReasons).toEqual([])
    expect(result.quicklinks).toHaveLength(2)
    const npmSearch = result.quicklinks.find(q => q.keyword === 'npm')
    expect(npmSearch?.kind).toBe('web-search')
    expect(npmSearch?.url).toBe('https://www.npmjs.com/search?q={query}')
    expect(result.quicklinks.find(q => q.keyword === 'lin')?.kind).toBe('quicklink')

    expect(result.snippets).toHaveLength(1)
    expect(result.snippets[0]!.content).toBe('Best regards, {{clipboard}}')

    expect(result.plugins).toHaveLength(3)
    expect(result.plugins.find(p => p.sourceIdentifier === 'github')?.compatibility).toBe('needs-adapter')
    expect(result.plugins.find(p => p.name === 'Flush DNS Cache')?.compatibility).toBe('needs-adapter')
    expect(result.plugins.find(p => p.name === 'Toggle Dark Mode')?.compatibility).toBe('unsupported-native')
    expect(JSON.stringify(result)).not.toContain('ray_secret')
  })

  it('returns explicit encrypted-rayconfig degraded reason for encrypted .rayconfig files', () => {
    const encryptedBytes = new Uint8Array([0x00, 0x9f, 0x11, 0x00, 0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04])
    const binaryResult = parseRaycastFiles([binaryFile('export.rayconfig', encryptedBytes)])
    expect(binaryResult.degradedReasons).toContain('encrypted-rayconfig')

    const envelopeResult = parseRaycastFiles([
      textFile(
        'locked.rayconfig',
        JSON.stringify({ encrypted: true, cipher: 'aes-256-gcm', iv: 'abcd', salt: '1234', ciphertext: 'AAAA' }),
      ),
    ])
    expect(envelopeResult.degradedReasons).toContain('encrypted-rayconfig')
  })

  it('rejects oversized decompressed gzipped .rayconfig with file-size-limit-exceeded', () => {
    const bomb = gzipSync(JSON.stringify({ snippets: [{ name: 'big', text: 'A'.repeat(4096) }] }))
    const result = parseRaycastFiles([binaryFile('bomb.rayconfig', bomb)], {
      maxDecompressedBytes: 256,
      gunzip: (bytes, maxBytes) => new Uint8Array(gunzipSync(bytes, { maxOutputLength: maxBytes })),
    })
    expect(result.degradedReasons).toContain('file-size-limit-exceeded')
    expect(result.snippets).toHaveLength(0)
  })
})

describe('uTools and Rubick parsers', () => {
  it('parses uTools plugin.json and flags utools.* preload APIs as needs-adapter', () => {
    const result = parseUtoolsFiles([
      textFile(
        'json-helper/plugin.json',
        JSON.stringify({
          pluginName: 'JSON Helper',
          description: 'Format and inspect JSON',
          version: '1.4.0',
          main: 'index.html',
          preload: 'preload.js',
          features: [
            {
              code: 'json',
              explain: 'JSON Formatter',
              cmds: ['json', { type: 'regex', label: 'Match JSON', match: '/^\\{/' }],
            },
          ],
        }),
      ),
      textFile(
        'json-helper/preload.js',
        `window.services = { save: () => utools.dbStorage.setItem('k', 'v') }`,
      ),
      textFile(
        'pure-calc/plugin.json',
        JSON.stringify({
          pluginName: 'Static Calculator',
          description: 'Pure web calculator',
          version: '1.0.0',
          main: 'index.html',
          features: [{ code: 'calc', explain: 'Calc', cmds: ['calc'] }],
        }),
      ),
      textFile('pure-calc/index.html', '<html><body><h1>Calc</h1></body></html>'),
    ])

    expect(result.plugins).toHaveLength(2)
    const jsonPlugin = result.plugins.find(p => p.name === 'JSON Helper')
    expect(jsonPlugin?.compatibility).toBe('needs-adapter')
    expect(jsonPlugin?.reasons).toContain('utools-preload-api')
    expect(jsonPlugin?.detectedApis).toContain('utools.dbStorage')
    expect(jsonPlugin?.tuffManifestSkeleton.features[0]?.commands.some(c => c.type === 'regex')).toBe(true)

    const calcPlugin = result.plugins.find(p => p.name === 'Static Calculator')
    expect(calcPlugin?.compatibility).toBe('portable-direct')
  })

  it('parses Rubick package.json preserving npm provenance and system-plugin unsupported classification', () => {
    const result = parseRubickFiles([
      textFile(
        'rubick-translate/package.json',
        JSON.stringify({
          name: 'rubick-plugin-translate',
          pluginName: 'Rubick Translate',
          version: '0.9.1',
          description: 'Quick translation',
          author: { name: 'Muwoo' },
          main: 'dist/index.html',
          preload: 'preload.js',
          pluginType: 'ui',
          features: [
            {
              code: 'translate',
              explain: 'Translate text',
              cmds: ['tr', { type: 'over', label: 'Translate selection' }],
            },
          ],
        }),
      ),
      textFile('rubick-translate/preload.js', 'utools.copyText("hello")'),
      textFile(
        'rubick-sys/package.json',
        JSON.stringify({
          name: 'rubick-system-hook',
          pluginName: 'System Hook',
          version: '1.0.0',
          pluginType: 'system',
          features: [{ code: 'sys', explain: 'Sys', cmds: ['sys'] }],
        }),
      ),
    ])

    expect(result.plugins).toHaveLength(2)
    const translate = result.plugins.find(p => p.sourceIdentifier === 'rubick-plugin-translate')
    expect(translate?.compatibility).toBe('needs-adapter')
    expect(translate?.installHint?.ecosystem).toBe('rubick-npm')
    expect(translate?.installHint?.packageName).toBe('rubick-plugin-translate')

    const sys = result.plugins.find(p => p.sourceIdentifier === 'rubick-system-hook')
    expect(sys?.compatibility).toBe('unsupported-native')
  })

  it('prevents cross-plugin script contamination when parsing root Rubick local-plugins.json beside sibling preload/native plugins', () => {
    const result = parseRubickFiles([
      textFile(
        'local-plugins.json',
        JSON.stringify([
          {
            name: 'rubick-static-notes',
            pluginName: 'Static Notes',
            version: '1.0.0',
            main: 'index.html',
            features: [{ code: 'notes', explain: 'Notes', cmds: ['notes'] }],
          },
          {
            name: 'rubick-own-preload',
            pluginName: 'Own Preload Plugin',
            version: '1.0.0',
            main: 'index.html',
            features: [{ code: 'own', explain: 'Own', cmds: ['own'] }],
          },
        ]),
      ),
      textFile('rubick-own-preload/index.html', '<script>utools.copyText("hi")</script>'),
      textFile('unrelated-sibling/preload.js', 'utools.dbStorage.setItem("a", "b")'),
      binaryFile('unrelated-native/binding.node', new Uint8Array([0x01, 0x02, 0x03])),
    ])

    expect(result.plugins).toHaveLength(2)
    const staticNotes = result.plugins.find(p => p.sourceIdentifier === 'rubick-static-notes')
    expect(staticNotes?.compatibility).toBe('portable-direct')
    expect(staticNotes?.detectedApis).toEqual([])

    const ownPreload = result.plugins.find(p => p.sourceIdentifier === 'rubick-own-preload')
    expect(ownPreload?.compatibility).toBe('needs-adapter')
    expect(ownPreload?.detectedApis).toEqual(['utools.copyText'])
  })
})

describe('HapiGo parser', () => {
  it('parses HapiGo JSON and XML plist configs and degrades honestly on proprietary encrypted DBs', () => {
    const jsonExport = JSON.stringify({
      webSearches: [
        { name: 'Zhihu', keyword: 'zh', url: 'https://www.zhihu.com/search?q=%s&key=hg_secret_123' },
      ],
      quicklinks: [
        { name: 'Tuff Docs', keyword: 'td', url: 'https://tuff.tagzxia.com/docs' },
      ],
      snippets: [
        { name: 'Daily Standup', keyword: ';standup', content: 'Yesterday:\nToday:' },
      ],
      extensions: [
        { id: 'com.hapigo.clipboard-pro', name: 'Clipboard Pro', runtime: 'native', keywords: ['clip'] },
        { id: 'com.hapigo.web-jump', name: 'Web Jump', runtime: 'web', keywords: ['jump'] },
      ],
    })

    const sqliteHeader = new Uint8Array(64)
    sqliteHeader.set(new TextEncoder().encode('SQLite format 3\0'))

    const result = parseHapiGoFiles([
      textFile('hapigo-export.json', jsonExport),
      binaryFile('local-store.sqlite', sqliteHeader),
    ])

    expect(result.degradedReasons).toContain('encrypted-hapigo-store')
    expect(result.quicklinks).toHaveLength(2)
    expect(result.quicklinks.find(q => q.keyword === 'zh')?.url).toBe('https://www.zhihu.com/search?q={query}')
    expect(result.snippets).toHaveLength(1)
    expect(result.plugins).toHaveLength(2)
    expect(result.plugins.find(p => p.sourceIdentifier === 'com.hapigo.clipboard-pro')?.compatibility).toBe(
      'unsupported-native',
    )
    expect(result.plugins.find(p => p.sourceIdentifier === 'com.hapigo.web-jump')?.compatibility).toBe(
      'portable-direct',
    )
    expect(JSON.stringify(result)).not.toContain('hg_secret_123')
  })

  it('parses HapiGo XML plist configs and reports unsupported-binary-plist for bplist00', () => {
    const xmlPlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>webSearches</key>
  <array>
    <dict>
      <key>title</key><string>MDN</string>
      <key>keyword</key><string>mdn</string>
      <key>url</key><string>https://developer.mozilla.org/search?q={query}</string>
    </dict>
  </array>
</dict></plist>`
    const bplist = new TextEncoder().encode('bplist00\x00\x01\x02\x03')

    const result = parseHapiGoFiles([
      textFile('prefs.plist', xmlPlist),
      binaryFile('com.hapigo.HapiGo.plist', bplist),
    ])

    expect(result.quicklinks).toHaveLength(1)
    expect(result.quicklinks[0]!.kind).toBe('web-search')
    expect(result.degradedReasons).toContain('unsupported-binary-plist')
  })
})

describe('deterministic fingerprints and max item bounds', () => {
  it('produces identical fingerprints and valid touch-browser-open engine ids across runs', () => {
    const fp1 = buildSourceFingerprint('alfred', 'web-search', ['https://github.com/search?q={query}', 'gh', 'GitHub'])
    const fp2 = buildSourceFingerprint('alfred', 'web-search', ['https://github.com/search?q={query}', 'gh', 'GitHub'])
    expect(fp1).toBe(fp2)
    expect(fp1).toMatch(/^launcher:alfred:[0-9a-f]{24}$/)

    const engineId = buildSearchEngineTargetId('alfred', fp1)
    expect(engineId).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
  })

  it('caps parsed items cleanly and sets item-count-limit-exceeded when over maxItems', () => {
    const manySnippets = Array.from({ length: 12 }, (_, idx) => ({
      name: `Snippet ${idx}`,
      text: `Hello world content number ${idx}`,
      keyword: `s${idx}`,
    }))
    const result = parseLauncherFiles(
      'raycast',
      [textFile('snippets.json', JSON.stringify({ snippets: manySnippets }))],
      { maxItems: 5 },
    )
    expect(result.snippets).toHaveLength(5)
    expect(result.truncated).toBe(true)
    expect(result.degradedReasons).toContain('item-count-limit-exceeded')
  })
})
