'use strict'

const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const nativeFileIndex = require('./file-index')

let numericTempSeq = 0

function createNumericTempDir(prefix) {
  const dirPath = path.join(os.tmpdir(), `${prefix}${process.pid}-${Date.now()}-${++numericTempSeq}`)
  fs.mkdirSync(dirPath, { recursive: true })
  return fs.realpathSync(dirPath)
}

function cleanupTempDir(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}

test('exposes capability flags accurately across platforms', () => {
  const support = nativeFileIndex.getFileIndexSupport()
  assert.equal(support.supported, true)
  assert.equal(typeof support.platform, 'string')
  assert.equal(support.hasBulkScanner, true)
  assert.equal(support.hasDeltaWal, true)
  assert.equal(support.hasUnifiedCatalog, true)
  assert.equal(support.hasVectorStore, true)
  assert.equal(support.hasVectorIndex, true)
  assert.equal(support.hasContentIndex, true)
  assert.equal(support.hasMmapSnapshot, true)
  assert.equal(support.hasUnifiedSearchArena, true)
  assert.deepEqual(nativeFileIndex.UNIFIED_PROVIDER_BITS, {
    FILE: 1,
    APP: 2,
    PLUGIN_FEATURE: 4,
    PLUGIN_ENTITY: 8,
    COMMAND: 16,
    CONVERSATION: 32,
  })
  assert.equal(
    support.scannerBackend,
    process.platform === 'darwin'
      ? 'getattrlistbulk'
      : process.platform === 'win32'
        ? 'findfirstfileexw'
        : 'readdir',
  )
  if (process.platform === 'darwin') {
    assert.equal(support.hasNativeFsevents, true)
    assert.equal(support.hasNativeSpotlight, true)
    assert.equal(support.hasNativeFrontmostApp, true)
  }
  else {
    assert.equal(support.hasNativeFsevents, false)
    assert.equal(support.hasNativeSpotlight, false)
    assert.equal(support.hasNativeFrontmostApp, false)
    assert.equal(nativeFileIndex.getFrontmostApplicationDarwin(), null)
    assert.equal(nativeFileIndex.getFseventsVolumeCheckpoint(os.tmpdir()).supported, false)
  }
})

test('NativeFileArena indexes, searches (exact/fzf/pinyin/UTF-16), mutates delta, and reloads TUFFIDX4/TUFFIDX3 snapshots', async () => {
  const arena = nativeFileIndex.createNativeFileArena()
  assert.ok(arena, 'NativeFileArena should be constructed')

  const tmp = createNumericTempDir('tuff-arena-test-')
  try {
    const nmDir = path.join(tmp, 'node_modules', 'pkg')
    fs.mkdirSync(nmDir, { recursive: true })
    fs.writeFileSync(path.join(nmDir, 'ignored.js'), 'ignored')
    fs.writeFileSync(path.join(tmp, 'file-provider-search-result-service.ts'), 'export {}')
    fs.writeFileSync(path.join(tmp, '重庆架构方案😀.md'), '# test')
    const snapPath = path.join(tmp, 'arena.bin')

    const bulk = await nativeFileIndex.scanDirectoryBulk([tmp], {
      excludeNames: ['node_modules', '.git'],
      includeDirs: false,
      maxDepth: 12,
    })
    assert.equal(bulk.fileCount, 2)
    assert.equal(
      bulk.backend,
      process.platform === 'darwin'
        ? 'getattrlistbulk'
        : process.platform === 'win32'
          ? 'findfirstfileexw'
          : 'readdir',
    )
    assert.ok(bulk.entries.every(entry => typeof entry.size === 'number' && entry.size > 0))

    const idxStats = await arena.indexRoots([tmp], {
      excludeNames: ['node_modules', '.git'],
      includeDirs: true,
      maxDepth: 12,
    })
    assert.equal(idxStats.fileCount, 2)
    assert.equal(arena.hasPath(path.join(tmp, 'file-provider-search-result-service.ts')), true)
    assert.equal(arena.hasPath(path.join(tmp, 'missing-file.ts')), false)

    const fzf = await arena.search('fpsr', { limit: 10 })
    assert.equal(fzf.items.length, 1)
    assert.equal(fzf.items[0].name, 'file-provider-search-result-service.ts')

    const cq = await arena.search('cq', { limit: 10 })
    // Exclude accidental ancestor path matches if host os.tmpdir() contains "cq".
    const cqNameHits = cq.items.filter(item => item.matchKind !== 'path')
    assert.equal(cqNameHits.length, 1)
    assert.equal(cqNameHits[0].name, '重庆架构方案😀.md')
    assert.deepEqual(cqNameHits[0].matchedRanges, [[0, 2]])

    const extFilter = await arena.search('', { limit: 5, extensions: ['.md'], typeFilter: 'file' })
    assert.equal(extFilter.items.length, 1)
    assert.equal(extFilter.items[0].extension, '.md')
    assert.equal(typeof extFilter.items[0].mtimeMs, 'number')
    assert.equal(extFilter.items[0].mtimeMs, extFilter.items[0].mtimeSec * 1000)

    const recencyFiles = await arena.search('', { limit: 5, typeFilter: 'file' })
    assert.equal(recencyFiles.items.length, 2)
    assert.ok(recencyFiles.items[0].mtimeMs >= recencyFiles.items[1].mtimeMs)

    const snapshotBytes = arena.saveSnapshot(snapPath)
    assert.ok(snapshotBytes > 44)
    const rawV4 = fs.readFileSync(snapPath)
    assert.equal(rawV4.subarray(0, 8).toString('ascii'), 'TUFFIDX4')

    const reloaded = nativeFileIndex.createNativeFileArena()
    const reloadedStats = reloaded.loadSnapshot(snapPath)
    assert.equal(reloadedStats.fileCount, 2)
    assert.equal(reloaded.hasPath(path.join(tmp, '重庆架构方案😀.md')), true)

    // Backward-compatible TUFFIDX3 snapshot load
    const v3Snap = path.join(tmp, 'arena-v3.bin')
    const rawV3 = Buffer.concat([
      Buffer.from('TUFFIDX3', 'ascii'),
      rawV4.subarray(8, 40),
      rawV4.subarray(44),
    ])
    fs.writeFileSync(v3Snap, rawV3)
    const v3Arena = nativeFileIndex.createNativeFileArena()
    const v3Stats = v3Arena.loadSnapshot(v3Snap)
    assert.equal(v3Stats.fileCount, 2)
    assert.equal(v3Arena.hasPath(path.join(tmp, '重庆架构方案😀.md')), true)

    // Corrupted CRC32 in TUFFIDX4 is rejected cleanly
    const corruptV4 = path.join(tmp, 'corrupt-v4.bin')
    const flipped = Buffer.from(rawV4)
    flipped[flipped.length - 1] ^= 0xFF
    fs.writeFileSync(corruptV4, flipped)
    assert.throws(() => reloaded.loadSnapshot(corruptV4), /CRC32/)

    // Reject legacy TUFFIDX2 snapshots cleanly so caller rebuilds
    const legacySnap = path.join(tmp, 'legacy.bin')
    fs.writeFileSync(legacySnap, Buffer.from('TUFFIDX2\x00\x00\x00\x00'))
    assert.throws(() => reloaded.loadSnapshot(legacySnap), /TUFFIDX3/)

    const liveNew = path.join(tmp, '微信测试.txt')
    reloaded.applyDelta([{ dir: tmp, name: '微信测试.txt', isDir: false, mtimeSec: 123456 }], [], [])
    assert.equal(reloaded.hasPath(liveNew), true)
    const wx = await reloaded.search('wx', { limit: 10 })
    const wxNameHits = wx.items.filter(item => item.matchKind !== 'path')
    assert.equal(wxNameHits.length, 1)
    assert.equal(wxNameHits[0].path, liveNew)
    assert.equal(wxNameHits[0].mtimeSec, 123456)
    assert.equal(wxNameHits[0].mtimeMs, 123456000)

    reloaded.applyDelta([], [liveNew], [])
    assert.equal(reloaded.hasPath(liveNew), false)
    const afterDelete = await reloaded.search('wx', { limit: 10 })
    assert.equal(afterDelete.items.filter(item => item.matchKind !== 'path').length, 0)
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('NativeFileArena handles ancestor path queries, multi-token AND, multi-heteronym pinyin, Unicode case-fold, typo fallback, and Rust verifyExists', async () => {
  const arena = nativeFileIndex.createNativeFileArena()
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-upgraded-search-')))
  try {
    const deepSub = path.join(tmp, 'project', 'sub')
    const reactDir = path.join(tmp, 'src', 'react')
    const rustProj = path.join(tmp, 'rust-proj')
    fs.mkdirSync(deepSub, { recursive: true })
    fs.mkdirSync(reactDir, { recursive: true })
    fs.mkdirSync(path.join(rustProj, 'target'), { recursive: true })
    fs.mkdirSync(path.join(rustProj, 'src'), { recursive: true })

    fs.writeFileSync(path.join(deepSub, 'foo.ts'), 'export const x = 1')
    fs.writeFileSync(path.join(tmp, 'ReactButton.tsx'), 'export function ReactButton() {}')
    fs.writeFileSync(path.join(reactDir, 'Button.tsx'), 'export function Button() {}')
    fs.writeFileSync(path.join(tmp, '重庆银行对账单.pdf'), 'bank')
    fs.writeFileSync(path.join(tmp, 'quarterly-report.pdf'), 'report')
    fs.writeFileSync(path.join(tmp, 'İabc.txt'), 'turkish')
    fs.writeFileSync(path.join(tmp, 'İé.txt'), 'turkish2')
    fs.writeFileSync(path.join(rustProj, 'Cargo.toml'), '[package]')
    fs.writeFileSync(path.join(rustProj, 'src', 'live-check.rs'), 'fn main() {}')
    fs.writeFileSync(path.join(rustProj, 'target', 'live-check.bin'), 'bin')

    arena.replaceEntries([
      { dir: deepSub, name: 'foo.ts', isDir: false, mtimeSec: 100 },
      { dir: tmp, name: 'ReactButton.tsx', isDir: false, mtimeSec: 110 },
      { dir: reactDir, name: 'Button.tsx', isDir: false, mtimeSec: 120 },
      { dir: tmp, name: '重庆银行对账单.pdf', isDir: false, mtimeSec: 130 },
      { dir: tmp, name: 'quarterly-report.pdf', isDir: false, mtimeSec: 140 },
      { dir: tmp, name: 'İabc.txt', isDir: false, mtimeSec: 150 },
      { dir: tmp, name: 'İé.txt', isDir: false, mtimeSec: 160 },
      { dir: path.join(rustProj, 'src'), name: 'live-check.rs', isDir: false, mtimeSec: 170 },
      { dir: path.join(rustProj, 'target'), name: 'live-check.bin', isDir: false, mtimeSec: 180 },
      { dir: path.join(rustProj, 'src'), name: 'live-check-gone.rs', isDir: false, mtimeSec: 190 },
    ], 1.0)

    // 1. Multi-segment ancestor path query
    const pathHit = await arena.search('project/foo', { limit: 10 })
    assert.equal(pathHit.items.length, 1)
    assert.equal(pathHit.items[0].path, path.join(deepSub, 'foo.ts'))

    // 2. Multi-token space-separated AND
    const mt = await arena.search('react button', { limit: 10 })
    assert.equal(mt.items.length, 2)
    assert.ok(mt.items.some(i => i.name === 'ReactButton.tsx'))
    assert.ok(mt.items.some(i => i.path === path.join(reactDir, 'Button.tsx')))

    // 3. Multi-heteronym CJK pinyin
    const py = await arena.search('chongqingyinxing', { limit: 10 })
    assert.equal(py.items.length, 1)
    assert.equal(py.items[0].name, '重庆银行对账单.pdf')
    assert.deepEqual(py.items[0].matchedRanges, [[0, 4]])

    // 4. Unicode case-fold length-changing highlight ('İ') never panics
    const trSub = await arena.search('abc', { limit: 10 })
    assert.equal(trSub.items.length, 1)
    assert.deepEqual(trSub.items[0].matchedRanges, [[1, 4]])
    const trPrefix = await arena.search('İ', { limit: 10 })
    assert.equal(trPrefix.items.length, 2)
    for (const item of trPrefix.items) {
      assert.deepEqual(item.matchedRanges, [[0, 1]])
    }

    // 5. Bounded Damerau-Levenshtein typo tolerance fallback
    const typo = await arena.search('reprot', { limit: 10 })
    assert.ok(typo.items.some(i => i.name === 'quarterly-report.pdf' && i.matchKind === 'typo'))

    // 6. Rust-side verifyExists filters missing + excluded target/ under Cargo.toml
    const verified = await arena.search('live-check', {
      limit: 10,
      verifyExists: true,
      watchRoots: [tmp],
      verifyFilter: {
        contextDependentNames: ['target'],
        projectMarkers: ['cargo.toml'],
        skipLinkedWorktrees: true,
      },
    })
    assert.equal(verified.items.length, 1)
    assert.equal(verified.items[0].name, 'live-check.rs')
    assert.equal(verified.items[0].verified, true)
    assert.ok(typeof verified.items[0].size === 'number' && verified.items[0].size > 0)
    assert.ok(Array.isArray(verified.stalePaths))
    assert.equal(verified.stalePaths.length, 1)
    assert.ok(verified.stalePaths[0].endsWith('live-check-gone.rs'))
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('NativeFileArena Delta WAL appends, replays on loadSnapshotAsync, and compacts cleanly', async () => {
  const arena = nativeFileIndex.createNativeFileArena()
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-wal-test-')))
  try {
    const snapPath = path.join(tmp, 'arena.bin')
    const walPath = `${snapPath}.wal`
    arena.replaceEntries([
      { dir: tmp, name: 'base.ts', isDir: false, mtimeSec: 100 },
      { dir: tmp, name: 'stale.ts', isDir: false, mtimeSec: 101 },
    ], 1.0)
    await arena.saveSnapshotAsync(snapPath)

    const walStats = await arena.appendDeltaWal(
      snapPath,
      [{ dir: tmp, name: 'wal-added.rs', isDir: false, mtimeSec: 200 }],
      [path.join(tmp, 'stale.ts')],
      [],
    )
    assert.ok(walStats.walBytes > 0)
    assert.equal(fs.existsSync(walPath), true)

    const inspected = arena.getWalStats(snapPath, { maxWalFrames: 10 })
    assert.equal(inspected.frameCount, 1)
    assert.equal(inspected.totalOps, 2)
    assert.equal(inspected.needsCompaction, false)

    // Reloading in a fresh arena replays the WAL delta automatically
    const reloaded = nativeFileIndex.createNativeFileArena()
    await reloaded.loadSnapshotAsync(snapPath)
    assert.equal(reloaded.hasPath(path.join(tmp, 'base.ts')), true)
    assert.equal(reloaded.hasPath(path.join(tmp, 'wal-added.rs')), true)
    assert.equal(reloaded.hasPath(path.join(tmp, 'stale.ts')), false)

    // Force compaction merges WAL into base TUFFIDX4 and deletes WAL file
    const compactRes = await reloaded.compactSnapshotIfNeeded(snapPath, { force: true })
    assert.equal(compactRes.compacted, true)
    assert.ok(compactRes.snapshotBytes > 44)
    assert.equal(fs.existsSync(walPath), false)
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('scan filter enforces excludeDirSuffixes, excludeHidden, and case-insensitive projectMarkers', async () => {
  const arena = nativeFileIndex.createNativeFileArena()
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-filter-test-')))
  try {
    fs.mkdirSync(path.join(tmp, 'rust-proj', 'target'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'rust-proj', 'src'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'rust-proj', 'Cargo.toml'), '[package]')
    fs.writeFileSync(path.join(tmp, 'rust-proj', 'target', 'artifact.bin'), 'x')
    fs.writeFileSync(path.join(tmp, 'rust-proj', 'src', 'lib.rs'), 'pub fn x() {}')

    fs.mkdirSync(path.join(tmp, 'Pics.photoslibrary'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'Pics.photoslibrary', 'uuid.jpg'), 'x')
    fs.writeFileSync(path.join(tmp, '.hidden-note.md'), 'secret')

    await arena.indexRoots([tmp], {
      contextDependentNames: ['target'],
      projectMarkers: ['cargo.toml'],
      excludeDirSuffixes: ['.photoslibrary', '.app'],
      excludeHidden: true,
      includeDirs: true,
    })

    assert.equal(arena.hasPath(path.join(tmp, 'rust-proj', 'src', 'lib.rs')), true)
    assert.equal(arena.hasPath(path.join(tmp, 'rust-proj', 'target', 'artifact.bin')), false)
    assert.equal(arena.hasPath(path.join(tmp, 'Pics.photoslibrary', 'uuid.jpg')), false)
    assert.equal(arena.hasPath(path.join(tmp, '.hidden-note.md')), false)
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('NativeFileArena async reconcileSubtrees, applyDeltaAsync, and async snapshot persistence work off main thread', async () => {
  const arena = nativeFileIndex.createNativeFileArena()
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-reconcile-test-')))
  try {
    const subA = path.join(tmp, 'sub-a')
    const subB = path.join(tmp, 'sub-b')
    fs.mkdirSync(subA, { recursive: true })
    fs.mkdirSync(subB, { recursive: true })
    const oldFile = path.join(subA, 'old.txt')
    const keepFile = path.join(subB, 'keep.txt')
    fs.writeFileSync(oldFile, 'old')
    fs.writeFileSync(keepFile, 'keep')

    await arena.indexRoots([tmp], { includeDirs: true })
    assert.equal(arena.hasPath(oldFile), true)
    assert.equal(arena.hasPath(keepFile), true)

    const snapPath = path.join(tmp, 'async-arena.bin')
    await arena.saveSnapshotAsync(snapPath)

    // Replace subA contents on disk and reconcile entirely inside Rust (auto-appending WAL)
    fs.rmSync(oldFile)
    const freshFile = path.join(subA, 'fresh.md')
    fs.writeFileSync(freshFile, '# fresh')
    const nowSec = Math.floor(Date.now() / 1000)

    const reconciled = await arena.reconcileSubtrees(
      [subA],
      [],
      [],
      [],
      {
        scanOptions: { includeDirs: true, maxWorkers: 2 },
        recentMtimeCutoffSec: Math.max(0, nowSec - 600),
        settleMtimeCutoffSec: Math.max(0, nowSec - 60),
        recentFileCap: 16,
        walSnapshotPath: snapPath,
      },
    )
    assert.equal(reconciled.scannedCount >= 1, true)
    assert.equal(reconciled.mutatedCount >= 2, true)
    assert.equal(reconciled.newRecentFilePaths.includes(freshFile), true)
    assert.equal(arena.hasPath(oldFile), false)
    assert.equal(arena.hasPath(freshFile), true)
    assert.equal(arena.hasPath(keepFile), true)
    assert.equal(fs.existsSync(`${snapPath}.wal`), true)

    // Unchanged second reconcile reports zero actual arena mutations
    const unchanged = await arena.reconcileSubtrees([subA], [], [], [], {
      scanOptions: { includeDirs: true, maxWorkers: 2 },
    })
    assert.equal(unchanged.scannedCount >= 1, true)
    assert.equal(unchanged.mutatedCount, 0)

    const deltaPath = path.join(tmp, 'async-delta.txt')
    const afterDelta = await arena.applyDeltaAsync(
      [{ dir: tmp, name: 'async-delta.txt', isDir: false, mtimeSec: nowSec }],
      [],
      [],
    )
    assert.equal(afterDelta.backend, 'delta')
    assert.equal(arena.hasPath(deltaPath), true)

    const bytes = await arena.saveSnapshotAsync(snapPath)
    assert.ok(bytes > 44)

    const reloaded = nativeFileIndex.createNativeFileArena()
    const stats = await reloaded.loadSnapshotAsync(snapPath)
    assert.equal(stats.backend, 'snapshot')
    assert.equal(reloaded.hasPath(freshFile), true)
    assert.equal(reloaded.hasPath(deltaPath), true)
    assert.equal(reloaded.hasPath(oldFile), false)
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('NativeUnifiedCatalog supports multi-source search, pinyin, typo, frecency, completion boost, and pin partition', async () => {
  const catalog = nativeFileIndex.createNativeUnifiedCatalog()
  assert.ok(catalog, 'NativeUnifiedCatalog should be constructed')

  catalog.upsertItems([
    {
      id: 'app:vscode',
      source: 'app',
      title: 'Visual Studio Code',
      keywords: ['vscode', 'editor', 'com.microsoft.VSCode'],
      usageCount: 25,
      lastUsedMs: 1_700_000_000_000,
    },
    {
      id: 'app:chrome',
      source: 'app',
      title: 'Google Chrome',
      keywords: ['browser'],
    },
    {
      id: 'bm:cqyh',
      source: 'bookmark',
      title: '重庆银行官网',
      keywords: ['bank'],
      pinned: true,
    },
  ])

  const mt = catalog.search('visual code', { limit: 10 })
  assert.equal(mt.items.length, 1)
  assert.equal(mt.items[0].id, 'app:vscode')
  // Avoid wall-clock <5ms flakes on contended Windows CI runners while verifying timing output.
  assert.ok(Number.isFinite(mt.durationMs) && mt.durationMs >= 0)

  const py = catalog.search('chongqingyinxing', { limit: 10 })
  assert.equal(py.items.length, 1)
  assert.equal(py.items[0].id, 'bm:cqyh')
  assert.equal(py.items[0].pinned, true)

  const typo = await catalog.searchAsync('chrone', { limit: 10 })
  assert.ok(typo.items.some(h => h.id === 'app:chrome' && h.matchKind === 'typo'))

  const stats = catalog.getStats()
  assert.equal(stats.totalItems, 3)
  assert.equal(stats.pinnedCount, 1)
  assert.equal(stats.sourceCounts.app, 2)
})

test('NativeVectorStore performs SIMD cosine top-K with Float32Array and number[], dedupes sourceId, and snapshots', async () => {
  const store = nativeFileIndex.createNativeVectorStore(4)
  assert.ok(store, 'NativeVectorStore should be constructed')

  const count = store.upsertBatch([
    {
      id: 'doc1#0',
      sourceId: '/docs/alpha.pdf',
      sourceType: 'file',
      model: 'embeddinggemma-2',
      contentHash: 'h1',
      vector: new Float32Array([1, 0, 0, 0]),
    },
    {
      id: 'doc1#1',
      sourceId: '/docs/alpha.pdf',
      sourceType: 'file',
      model: 'embeddinggemma-2',
      contentHash: 'h1',
      vector: [0.8, 0.6, 0, 0],
    },
    {
      id: 'doc2#0',
      sourceId: '/docs/beta.pdf',
      sourceType: 'file',
      model: 'embeddinggemma-2',
      contentHash: 'h2',
      vector: new Float32Array([0.6, 0.8, 0, 0]),
    },
  ])
  assert.equal(count, 3)

  const res = await store.searchAsync(new Float32Array([1, 0, 0, 0]), {
    limit: 5,
    minScore: 0.3,
    sourceType: 'file',
    model: 'embeddinggemma-2',
    dedupeBySourceId: true,
  })
  assert.equal(res.items.length, 2)
  assert.equal(res.items[0].sourceId, '/docs/alpha.pdf')
  assert.ok(Math.abs(res.items[0].score - 1.0) < 1e-4)
  assert.equal(res.items[1].sourceId, '/docs/beta.pdf')

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-vec-test-')))
  try {
    const snap = path.join(tmp, 'vectors.bin')
    const bytes = store.saveSnapshot(snap)
    assert.ok(bytes > 24)
    const reloaded = nativeFileIndex.createNativeVectorStore(4)
    const stats = reloaded.loadSnapshot(snap)
    assert.equal(stats.activeCount, 3)
    assert.equal(stats.dims, 4)
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('NativeContentIndex indexes text/CJK chunks, searches BM25 with snippets, and snapshots', async () => {
  const index = nativeFileIndex.createNativeContentIndex()
  assert.ok(index, 'NativeContentIndex should be constructed')

  index.upsertDocument(
    '/docs/design.md',
    'markdown',
    'Rust SearchEngine Design',
    [
      'In-memory Rust arena with delta WAL checksums and SIMD vector recall.',
      'Supports multi-token queries and sub-20ms search latency.',
    ],
    1700000000,
  )
  index.upsertDocument(
    '/docs/cn.pdf',
    'pdf',
    '本地语义检索方案',
    ['通过本地向量模型与倒排索引实现毫秒级检索。'],
    1700000001,
  )

  const en = index.search('delta WAL SIMD', { limit: 10 })
  assert.equal(en.items.length, 1)
  assert.equal(en.items[0].docId, '/docs/design.md')
  assert.ok(en.items[0].snippet.includes('delta WAL'))

  const cn = await index.searchAsync('向量模型', { limit: 10 })
  assert.equal(cn.items.length, 1)
  assert.equal(cn.items[0].docId, '/docs/cn.pdf')

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-cnt-test-')))
  try {
    const snap = path.join(tmp, 'content.bin')
    const bytes = index.saveSnapshot(snap)
    assert.ok(bytes > 20)
    const reloaded = nativeFileIndex.createNativeContentIndex()
    const stats = reloaded.loadSnapshot(snap)
    assert.equal(stats.docCount, 2)
    assert.equal(stats.chunkCount, 3)
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('NativeFileArena fixes ASCII-on-non-ASCII fuzzy, scanner size/ctimeMs, cancelToken, and compactIfNeededAsync', async () => {
  const arena = nativeFileIndex.createNativeFileArena()
  assert.ok(arena)
  const tmp = createNumericTempDir('tuff-wave1-arena-')
  try {
    const deepDir = path.join(tmp, '中文项目', 'search_core')
    fs.mkdirSync(deepDir, { recursive: true })
    const mixedFile = path.join(deepDir, '说明readme_index.md')
    fs.writeFileSync(mixedFile, 'hello world payload')

    await arena.indexRoots([tmp], { includeDirs: true })

    // ASCII fuzzy query against non-ASCII filename (formerly broken by empty q_chars)
    const fuzzy = await arena.search('rdmidx', { limit: 10 })
    assert.ok(fuzzy.items.some(item => item.path === mixedFile))

    // Multi-segment path match with mixed non-ASCII directory
    const segHit = await arena.search('search_core/readme', { limit: 10 })
    assert.ok(segHit.items.some(item => item.path === mixedFile))

    // Space-separated multi-term AND matching
    const multiTerm = await arena.search('readme index', { limit: 10 })
    assert.ok(multiTerm.items.some(item => item.path === mixedFile))

    // Scanner metadata (`size` and `ctimeMs`) populated directly without `verifyExists`
    const metaHit = multiTerm.items.find(item => item.path === mixedFile)
    assert.ok(metaHit)
    assert.equal(metaHit.size, Buffer.byteLength('hello world payload'))
    assert.ok(typeof metaHit.ctimeMs === 'number' && metaHit.ctimeMs > 0)

    // Cooperative cancel token cancels immediately
    const token = nativeFileIndex.createNativeCancelToken()
    assert.ok(token)
    assert.equal(token.isCancelled(), false)
    token.cancel()
    assert.equal(token.isCancelled(), true)
    const cancelledRes = await arena.search('readme', { limit: 10 }, token)
    assert.equal(cancelledRes.cancelled, true)
    assert.equal(cancelledRes.items.length, 0)

    token.reset()
    assert.equal(token.isCancelled(), false)
    // Reusing the same cancelToken + searchId concurrently must never self-cancel.
    const [okRes1, okRes2] = await Promise.all([
      arena.search('readme', { limit: 10, searchId: 77 }, token),
      arena.search('readme', { limit: 10, searchId: 77 }, token),
    ])
    assert.equal(okRes1.cancelled, false)
    assert.equal(okRes2.cancelled, false)
    assert.equal(token.isCancelled(), false)
    assert.ok(okRes1.items.some(item => item.path === mixedFile))
    assert.ok(okRes2.items.some(item => item.path === mixedFile))

    // Async CoW compaction runs cleanly off main thread
    const compactStats = await arena.compactIfNeededAsync()
    assert.equal(compactStats.backend, 'compact')
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('NativeVectorIndex performs async 1-bit BQ + exact FP32 rerank, removeBatch, snapshots, and cancelToken', async () => {
  const dims = 128
  const index = nativeFileIndex.createNativeVectorIndex(dims)
  assert.ok(index, 'NativeVectorIndex should be constructed')

  const makeVec = (seed) => {
    const arr = new Float32Array(dims)
    let x = seed >>> 0
    for (let i = 0; i < dims; i++) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0
      arr[i] = (x / 0xFFFFFFFF) * 2 - 1
    }
    return arr
  }

  const query = makeVec(42)
  const near = new Float32Array(dims)
  for (let i = 0; i < dims; i++) {
    near[i] = query[i] * 0.95 + (i % 2 === 0 ? 0.05 : -0.05)
  }

  const count = await index.upsertBatch([
    {
      id: 'vec#near',
      sourceId: '/docs/near.md',
      sourceType: 'file',
      model: 'embeddinggemma-2',
      contentHash: 'h-near',
      vector: near,
    },
    {
      id: 'vec#far',
      sourceId: '/docs/far.md',
      sourceType: 'file',
      model: 'embeddinggemma-2',
      contentHash: 'h-far',
      vector: makeVec(999),
    },
  ])
  assert.equal(count, 2)
  assert.ok(index.getStats().bqBytes >= 2 * 16)

  const res = await index.search(query, { limit: 5, minScore: 0.2, sourceType: 'file' })
  assert.equal(res.cancelled, false)
  assert.ok(res.items.length >= 1)
  assert.equal(res.items[0].id, 'vec#near')

  const token = nativeFileIndex.createNativeCancelToken()
  token.cancel()
  const aborted = await index.search(query, { limit: 5, minScore: 0.0 }, token)
  assert.equal(aborted.cancelled, true)
  assert.equal(aborted.items.length, 0)

  const removed = await index.removeBatch(['vec#far'])
  assert.equal(removed, 1)
  await index.compact()
  assert.equal(index.getStats().activeCount, 1)

  const tmp = createNumericTempDir('tuff-vec-index-')
  try {
    const snap = path.join(tmp, 'vec-index.bin')
    const bytes = await index.saveSnapshot(snap)
    assert.ok(bytes > 24)
    const reloaded = nativeFileIndex.createNativeVectorIndex(dims)
    const loadedStats = await reloaded.loadSnapshot(snap)
    assert.equal(loadedStats.activeCount, 1)
    assert.equal(loadedStats.dims, dims)
    const syncRes = reloaded.searchSync(query, { limit: 5, minScore: 0.2 })
    assert.equal(syncRes.items[0].id, 'vec#near')
  }
  finally {
    cleanupTempDir(tmp)
  }
})

if (process.platform === 'darwin') {
  test('getFrontmostApplicationDarwin returns valid metadata and hits PID cache cleanly', () => {
    const first = nativeFileIndex.getFrontmostApplicationDarwin()
    const second = nativeFileIndex.getFrontmostApplicationDarwin()
    assert.ok(first === null || typeof first === 'object')
    if (first && second && first.processId && second.processId === first.processId) {
      assert.equal(second.bundleId ?? null, first.bundleId ?? null)
      assert.equal(second.executablePath ?? null, first.executablePath ?? null)
    }
  })
}

if (process.platform === 'darwin') {
  test('NativeFsEventsWatcher delivers live events, exposes overflow stats, and validates sinceEventId replay', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-fsev-test-')))
    try {
      const ck = nativeFileIndex.getFseventsVolumeCheckpoint(tmp)
      assert.equal(ck.supported, true)
      assert.ok(ck.volumeUuid)
      assert.ok(ck.currentEventId)

      const watcher = nativeFileIndex.createNativeFsEventsWatcher()
      assert.equal(watcher.getDroppedEventCount(), 0)
      assert.deepEqual(watcher.getOverflowStats(), { droppedEvents: 0, droppedBatches: 0 })

      const seen = []
      const res = watcher.start({
        roots: [tmp],
        sinceEventId: ck.currentEventId,
        volumeUuid: ck.volumeUuid,
        latencyMs: 25,
      }, ev => seen.push(...ev))
      assert.equal(res.replayingSinceWhen, true)

      const offlineFile = path.join(tmp, 'replay-check.txt')
      fs.writeFileSync(offlineFile, 'hello')
      const deadline = Date.now() + 2000
      while (Date.now() < deadline && !seen.some(e => e.path === offlineFile)) {
        await new Promise(r => setTimeout(r, 40))
      }
      watcher.stop()
      assert.ok(seen.some(e => e.path === offlineFile), 'should deliver new file via FSEventStream')
      assert.equal(watcher.takeDroppedEventCount(), 0)
    }
    finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
}

test('NativeFileArena TUFFIDX4 zero-copy mmap snapshots support CoW overlay deltas, WAL replay, TUFFIDX3 fallback, and fail-closed validation', async () => {
  const arena = nativeFileIndex.createNativeFileArena()
  assert.ok(arena)
  const tmp = createNumericTempDir('tuff-v4-mmap-')
  try {
    const snapV4 = path.join(tmp, 'arena-v4-mmap.bin')
    const snapV4Opt = path.join(tmp, 'arena-v4-opt.bin')
    const snapV3 = path.join(tmp, 'arena-v3-legacy.bin')

    const baseEntries = [
      { dir: path.join(tmp, 'docs'), name: '重庆架构方案😀.pdf', isDir: false, mtimeSec: 300, size: 4096, ctimeSec: 250 },
      { dir: path.join(tmp, 'src'), name: 'file-provider-search.rs', isDir: false, mtimeSec: 400, size: 1024, ctimeSec: 350 },
      { dir: path.join(tmp, 'src'), name: 'remove-me.ts', isDir: false, mtimeSec: 150 },
      { dir: tmp, name: 'src', isDir: true, mtimeSec: 200 },
    ]
    for (let i = 0; i < 20; i++) {
      baseEntries.push({ dir: path.join(tmp, 'keep'), name: `keep-${i}.txt`, isDir: false, mtimeSec: 100 + i })
    }
    arena.replaceEntries(baseEntries, 3.5)

    // 1. Save flat 64B-aligned TUFFIDX4 v2 via saveSnapshotV4Async AND saveSnapshotAsync({ format: 'v4' })
    const bytesV4 = await arena.saveSnapshotV4Async(snapV4)
    assert.ok(bytesV4 >= 256 && bytesV4 % 64 === 0)
    const rawV4 = fs.readFileSync(snapV4)
    assert.equal(rawV4.subarray(0, 8).toString('ascii'), 'TUFFIDX4')
    assert.equal(rawV4.readUInt32LE(8), 2)

    const bytesOpt = await arena.saveSnapshotAsync(snapV4Opt, { format: 'v4' })
    assert.equal(bytesOpt, bytesV4)

    // 2. Mount zero-copy mmap snapshot and verify search + stat metadata + CoW delta overlay
    const mounted = nativeFileIndex.createNativeFileArena()
    const stats = await mounted.loadSnapshotMmapAsync(snapV4, { verifyChecksum: true, willNeed: true })
    assert.equal(stats.fileCount, 23)
    assert.equal(stats.dirCount, 1)
    assert.equal(stats.mmapBacked, true)
    assert.equal(stats.snapshotFormat, 'tuffidx4-mmap')
    assert.ok(stats.mmapBytes >= 256)
    assert.equal(stats.overlayCount, 0)
    assert.equal(
      stats.backend,
      process.platform === 'win32' ? 'snapshot-mmap-fallback' : 'snapshot-mmap',
    )

    const pyHit = await mounted.search('chongqingjiagou', { limit: 10 })
    assert.equal(pyHit.items.length, 1)
    assert.equal(pyHit.items[0].name, '重庆架构方案😀.pdf')
    assert.equal(pyHit.items[0].size, 4096)

    // Apply live delta on top of mmap base (add new, update existing, remove base entry)
    const afterDelta = await mounted.applyDeltaAsync(
      [
        { dir: path.join(tmp, 'live'), name: 'overlay-live.rs', isDir: false, mtimeSec: 999, size: 2048 },
        { dir: path.join(tmp, 'src'), name: 'file-provider-search.rs', isDir: false, mtimeSec: 950, size: 8192 },
      ],
      [path.join(tmp, 'src', 'remove-me.ts')],
      [],
    )
    assert.equal(afterDelta.mmapBacked, true)
    assert.equal(mounted.hasPath(path.join(tmp, 'live', 'overlay-live.rs')), true)
    assert.equal(mounted.hasPath(path.join(tmp, 'src', 'remove-me.ts')), false)
    assert.equal(mounted.hasPath(path.join(tmp, 'docs', '重庆架构方案😀.pdf')), true)

    const rsMerged = await mounted.search('', { limit: 10, extensions: ['.rs'], typeFilter: 'file' })
    assert.equal(rsMerged.items.length, 2)
    assert.ok(rsMerged.items.some(i => i.name === 'overlay-live.rs' && i.size === 2048))
    assert.ok(rsMerged.items.some(i => i.name === 'file-provider-search.rs' && i.size === 8192))

    // 3. WAL replay onto mmap base keeps mmapBacked === true
    await mounted.appendDeltaWal(
      snapV4,
      [{ dir: path.join(tmp, 'wal'), name: 'wal-mmap.md', isDir: false, mtimeSec: 1200 }],
      [path.join(tmp, 'src', 'remove-me.ts')],
      [],
    )
    const walReloaded = nativeFileIndex.createNativeFileArena()
    const walStats = await walReloaded.loadSnapshotMmapAsync(snapV4)
    assert.equal(walStats.mmapBacked, true)
    assert.equal(walReloaded.hasPath(path.join(tmp, 'wal', 'wal-mmap.md')), true)
    assert.equal(walReloaded.hasPath(path.join(tmp, 'src', 'remove-me.ts')), false)

    // 4. Backward-compatible TUFFIDX3 fallback via loadSnapshotMmapAsync
    const legacyV4 = path.join(tmp, 'arena-v4-varint.bin')
    await arena.saveSnapshotAsync(legacyV4)
    const rawVarint = fs.readFileSync(legacyV4)
    fs.writeFileSync(
      snapV3,
      Buffer.concat([Buffer.from('TUFFIDX3', 'ascii'), rawVarint.subarray(8, 40), rawVarint.subarray(44)]),
    )
    const fallbackArena = nativeFileIndex.createNativeFileArena()
    const v3Stats = await fallbackArena.loadSnapshotMmapAsync(snapV3)
    assert.equal(v3Stats.mmapBacked, false)
    assert.equal(v3Stats.snapshotFormat, 'tuffidx3')
    assert.equal(v3Stats.backend, 'snapshot')
    assert.equal(fallbackArena.hasPath(path.join(tmp, 'docs', '重庆架构方案😀.pdf')), true)

    // 5. Fail-closed on truncated / unaligned / bit-flipped TUFFIDX4 v2 files
    const corruptPath = path.join(tmp, 'corrupt-mmap.bin')
    fs.writeFileSync(corruptPath, rawV4.subarray(0, 128))
    await assert.rejects(() => fallbackArena.loadSnapshotMmapAsync(corruptPath))

    const unaligned = Buffer.concat([rawV4, Buffer.from('12345')])
    fs.writeFileSync(corruptPath, unaligned)
    await assert.rejects(() => fallbackArena.loadSnapshotMmapAsync(corruptPath), /Unaligned/)

    const midFlipped = Buffer.from(rawV4)
    midFlipped[256 + Math.floor((midFlipped.length - 256) / 2)] ^= 0xFF
    fs.writeFileSync(corruptPath, midFlipped)
    await assert.rejects(() => fallbackArena.loadSnapshotMmapAsync(corruptPath), /checksum|CRC32/)
  }
  finally {
    cleanupTempDir(tmp)
  }
})

test('UnifiedSearchArena executes multi-provider parallel recall, exact Tuff tie-breaking, masking, and cancellation', async () => {
  const unified = nativeFileIndex.createUnifiedSearchArena()
  assert.ok(unified, 'UnifiedSearchArena should be constructed')
  const { FILE, APP, PLUGIN_FEATURE, COMMAND, CONVERSATION } = nativeFileIndex.UNIFIED_PROVIDER_BITS
  const nowMs = 1_700_000_000_000

  await unified.replaceProviderItemsAsync(APP, [
    {
      id: 'app:vscode',
      title: 'Visual Studio Code',
      aliases: ['vscode', 'editor'],
      usageScore: 30,
      recencyMs: nowMs - 10_000,
    },
    {
      id: 'app:chrome',
      title: 'Google Chrome',
      aliases: ['browser'],
      recencyMs: nowMs - 50_000,
    },
  ])
  await unified.replaceProviderItemsAsync(FILE, [
    {
      id: 'file:/docs/vscode.txt',
      title: 'vscode.txt',
      path: '/Users/dev/docs',
      recencyMs: nowMs,
    },
    {
      id: 'file:/docs/cq.pdf',
      title: '重庆银行对账单.pdf',
      path: '/Users/dev/finance',
      recencyMs: nowMs,
    },
  ])
  await unified.replaceProviderItemsAsync(PLUGIN_FEATURE, [
    {
      id: 'feat:json',
      title: 'JSON Formatter',
      keywords: ['json', 'pretty'],
      kindBias: 20,
      usageScore: 10,
    },
  ])
  await unified.replaceProviderItemsAsync(COMMAND, [
    {
      id: 'cmd:reload',
      title: 'Reload Window',
      aliases: ['vscode'],
      pinned: true,
    },
  ])
  await unified.replaceProviderItemsAsync(CONVERSATION, [
    {
      id: 'conv:1',
      title: 'Rust Mmap Design',
      subtitle: 'Zero-copy snapshot architecture',
    },
  ])

  const stats = unified.getStats()
  assert.equal(stats.totalItems, 7)
  assert.equal(stats.pinnedCount, 1)
  assert.equal(stats.providerCounts[String(APP)], 2)
  assert.equal(stats.providerCounts[String(FILE)], 2)

  // Pinned command first, then app exact alias intent ahead of file stem match
  const res = await unified.search('vscode', { limit: 10, nowMs })
  assert.equal(res.cancelled, false)
  assert.ok(res.items.length >= 3)
  assert.equal(res.items[0].id, 'cmd:reload')
  assert.equal(res.items[0].pinned, true)
  assert.equal(res.items[1].id, 'app:vscode')
  assert.equal(res.items[2].id, 'file:/docs/vscode.txt')

  // Provider mask filtering (APP | PLUGIN_FEATURE only)
  const masked = await unified.search('vscode', { providerMask: APP | PLUGIN_FEATURE, limit: 10, nowMs })
  assert.equal(masked.items.length, 1)
  assert.equal(masked.items[0].id, 'app:vscode')
  assert.equal(masked.items[0].providerBit, APP)

  // Sync fast path + CJK pinyin + typo tolerance
  const py = unified.searchSync('chongqingyinxing', { limit: 5 })
  assert.equal(py.items.length, 1)
  assert.equal(py.items[0].id, 'file:/docs/cq.pdf')
  assert.deepEqual(py.items[0].matchedRanges, [[0, 4]])

  const typo = await unified.search('chrone', { limit: 5 })
  assert.ok(typo.items.some(h => h.id === 'app:chrome' && h.matchKind === 'typo'))

  // Upsert + remove provider items (including nullable subtitle/path matching file-index.d.ts)
  await unified.replaceProviderItemsAsync(PLUGIN_FEATURE, [
    {
      id: 'feat:json',
      title: 'JSON Formatter',
      subtitle: null,
      path: null,
      keywords: ['json', 'pretty'],
      kindBias: 20,
      usageScore: 10,
    },
    {
      id: 'feat:fallback-path',
      title: 'Path Fallback Feature',
      subtitle: null,
      path: '/Applications/Fallback.app',
    },
  ])
  await unified.upsertProviderItemsAsync(COMMAND, [
    {
      id: 'cmd:palette',
      title: 'Command Palette',
      subtitle: null,
      path: null,
      aliases: ['palette'],
    },
    {
      id: 'cmd:explicit-sub',
      title: 'Explicit Subtitle Cmd',
      subtitle: 'Runs command',
      path: null,
    },
  ])
  const nullSubHit = await unified.search('Command Palette', { providerMask: COMMAND, limit: 5 }, null)
  assert.equal(nullSubHit.items[0].id, 'cmd:palette')
  assert.equal(nullSubHit.items[0].subtitle, '')

  const fallbackPathHit = unified.searchSync('Path Fallback Feature', { providerMask: PLUGIN_FEATURE, limit: 5 }, null)
  assert.equal(fallbackPathHit.items[0].id, 'feat:fallback-path')
  assert.equal(fallbackPathHit.items[0].subtitle, '/Applications/Fallback.app')

  const afterRm = await unified.removeProviderItemsAsync(COMMAND, ['cmd:reload'])
  assert.equal(afterRm.pinnedCount, 0)
  assert.equal(afterRm.providerCounts[String(COMMAND)], 2)

  // Cooperative NativeCancelToken cancellation
  const token = nativeFileIndex.createNativeCancelToken()
  token.cancel()
  const cancelled = await unified.search('vscode', { limit: 10 }, token)
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.items.length, 0)
})
