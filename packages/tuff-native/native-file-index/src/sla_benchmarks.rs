use std::fs;
use std::time::Instant;

use crate::arena::ArenaState;
use crate::catalog::{CatalogItemInput, CatalogSearchOptions, UnifiedCatalog};
use crate::content_index::{ContentIndex, ContentSearchOptions};
use crate::scanner::{RawScannedEntry, ScannedDirGroup, ScannedGroupEntry};
use crate::scorer::search_arena;
use crate::snapshot::{append_delta_wal, wal_path_for_snapshot};
use crate::vector_store::{VectorEntryInput, VectorSearchOptions, VectorStore};

fn percentile(sorted: &[f64], pct: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = (((sorted.len() - 1) as f64) * pct).ceil() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

#[test]
fn sla_benchmark_2_35m_files_catalog_vector_content_and_wal() {
    // 1. 2.35M synthetic files benchmark (47,000 directories x 50 files = 2,350,000 records)
    let dir_count = 47_000usize;
    let files_per_dir = 50usize;
    let mut groups = Vec::with_capacity(dir_count);
    let exts = [
        "ts", "tsx", "rs", "md", "pdf", "json", "png", "swift", "py", "txt",
    ];
    let prefixes = [
        "module",
        "service",
        "helper",
        "controller",
        "component",
        "schema",
        "config",
        "widget",
        "adapter",
        "handler",
        "router",
        "pipeline",
        "runtime",
        "indexer",
        "worker",
        "engine",
    ];

    for d in 0..dir_count {
        let dir = format!(
            "/Users/dev/Workspace/org-{}/repo-{}/pkg-{}/sub-{}",
            d % 12,
            d % 120,
            d % 400,
            d
        );
        let mut entries = Vec::with_capacity(files_per_dir);
        for f in 0..files_per_dir {
            let global = d * files_per_dir + f;
            let name = if global.is_multiple_of(25_000) {
                format!("quarterly-report-{d}.pdf")
            } else if global % 40_000 == 1 {
                format!("ReactButton-{d}.tsx")
            } else if global % 100_000 == 2 {
                format!("重庆银行报告-{d}.pdf")
            } else {
                format!(
                    "{}-{}-{}.{}",
                    prefixes[global % prefixes.len()],
                    (global / 17) % 997,
                    f,
                    exts[global % exts.len()]
                )
            };
            entries.push(ScannedGroupEntry {
                name,
                is_dir: false,
                mtime_sec: 1_700_000_000 + ((global as u32) % 86_400),
            });
        }
        groups.push(ScannedDirGroup::from_entries(dir, entries));
    }

    let mut arena = ArenaState::new();
    arena.replace_from_groups(groups, 100.0);
    assert_eq!(arena.active_files, 2_350_000);

    // Warmup search pool & caches
    let _ = search_arena(&arena, "report", 50, None, None);

    let queries = [
        "report",
        "quarterly",
        "react button",
        "repo-42/quarterly",
        "service-123",
        "chongqingyinxing",
        "config-55",
        "pipeline-88",
        "controller",
        "indexer",
        "worker-200",
        "schema",
        "adapter-19",
        "widget",
        "router-77",
        "handler",
        "component-11",
        "engine-33",
        "runtime-9",
        "helper-44",
        "reprot",
        "org-8/repo-20/quarterly",
    ];
    let broad_queries = ["re", "pkg-", "repo-1/"];

    let mut arena_latencies = Vec::with_capacity(queries.len());
    for q in &queries {
        let res = search_arena(&arena, q, 50, None, None);
        assert!(
            !res.items.is_empty(),
            "benchmark query '{q}' should return matches"
        );
        arena_latencies.push(res.duration_ms);
    }
    let mut broad_latencies = Vec::with_capacity(broad_queries.len());
    for q in &broad_queries {
        let res = search_arena(&arena, q, 50, None, None);
        assert!(
            !res.items.is_empty(),
            "broad query '{q}' should return matches"
        );
        eprintln!(
            "[SLA] 2.35M broad query '{q}': {:.2}ms (hits={}, eval={})",
            res.duration_ms,
            res.items.len(),
            res.evaluated_candidates
        );
        broad_latencies.push((*q, res.duration_ms));
    }
    arena_latencies.sort_by(|a, b| a.total_cmp(b));
    let arena_p50 = percentile(&arena_latencies, 0.50);
    let arena_p95 = percentile(&arena_latencies, 0.95);
    let arena_max = *arena_latencies.last().unwrap_or(&0.0);
    eprintln!(
        "[SLA] 2.35M files search: p50={arena_p50:.2}ms p95={arena_p95:.2}ms max={arena_max:.2}ms (RSS arena_bytes={:.1} MiB)",
        arena.memory_bytes() as f64 / (1024.0 * 1024.0)
    );
    drop(arena);

    // 2. UnifiedCatalog benchmark (2,500 items across apps/bookmarks/quicklinks/plugins/commands)
    let mut catalog = UnifiedCatalog::new();
    let sources = ["app", "bookmark", "quicklink", "plugin-feature", "command"];
    let mut cat_items = Vec::with_capacity(2_500);
    for i in 0..2_500usize {
        cat_items.push(CatalogItemInput {
            id: format!("{}:item-{i}", sources[i % sources.len()]),
            source: sources[i % sources.len()].to_string(),
            title: if i == 42 {
                "Visual Studio Code".into()
            } else if i == 88 {
                "重庆银行桌面版".into()
            } else if i == 100 {
                "Google Chrome".into()
            } else {
                format!("Productivity Tool {i} Workspace")
            },
            subtitle: Some(format!("Category {} launcher action", i % 20)),
            keywords: vec![
                format!("tool{i}"),
                format!("kw-{}", i % 100),
                if i == 42 {
                    "vscode".into()
                } else {
                    "launch".into()
                },
            ],
            category: Some("tools".into()),
            pinned: i % 250 == 0,
            frecency: (i % 15) as f64,
            usage_count: (i % 30) as u32,
            last_used_ms: 1_700_000_000_000.0,
            priority: 0.0,
        });
    }
    catalog.upsert_items(cat_items);

    let cat_opts = CatalogSearchOptions {
        limit: 30,
        now_ms: Some(1_700_000_000_000.0),
        ..CatalogSearchOptions::default()
    };
    let cat_queries = [
        "visual code",
        "vscode",
        "chongqingyinxing",
        "chrone",
        "tool 42",
        "workspace",
        "productivity",
        "kw-15",
        "chrome",
        "cqyx",
    ];
    let mut cat_latencies = Vec::with_capacity(cat_queries.len() * 3);
    for _ in 0..3 {
        for q in &cat_queries {
            let res = catalog.search(q, &cat_opts);
            assert!(!res.items.is_empty(), "catalog query '{q}' must hit");
            cat_latencies.push(res.duration_ms);
        }
    }
    cat_latencies.sort_by(|a, b| a.total_cmp(b));
    let cat_p95 = percentile(&cat_latencies, 0.95);
    eprintln!(
        "[SLA] UnifiedCatalog (2.5k items): p50={:.3}ms p95={cat_p95:.3}ms max={:.3}ms",
        percentile(&cat_latencies, 0.50),
        cat_latencies.last().unwrap_or(&0.0)
    );

    // 3. 20k x 768-dim SIMD cosine top-K benchmark
    let dims = 768usize;
    let vec_count = 20_000usize;
    let mut vstore = VectorStore::new(dims);
    let mut batch = Vec::with_capacity(vec_count);
    for i in 0..vec_count {
        let mut v = vec![0.0f32; dims];
        let seed = (i as u32).wrapping_mul(2_654_435_761);
        for (j, slot) in v.iter_mut().enumerate() {
            let x = seed.wrapping_add((j as u32).wrapping_mul(224_682_251));
            *slot = ((x >> 16) as f32 / 65535.0) - 0.5;
        }
        batch.push(VectorEntryInput {
            id: format!("vec-{i}"),
            source_id: format!("/docs/doc-{}.pdf", i / 2),
            source_type: "file".into(),
            model: "embeddinggemma-2".into(),
            content_hash: None,
            vector: v,
        });
    }
    vstore.upsert_batch(batch).unwrap();

    let mut q_vec = vec![0.0f32; dims];
    for (j, slot) in q_vec.iter_mut().enumerate() {
        *slot = ((j as f32) * 0.13).sin();
    }
    let vec_opts = VectorSearchOptions {
        limit: 20,
        min_score: -1.0,
        source_type: Some("file".into()),
        model: Some("embeddinggemma-2".into()),
        dedupe_by_source_id: true,
    };
    // Warmup
    let _ = vstore.search(&q_vec, &vec_opts).unwrap();
    let mut vec_latencies = Vec::with_capacity(20);
    for _ in 0..20 {
        let out = vstore.search(&q_vec, &vec_opts).unwrap();
        assert_eq!(out.items.len(), 20);
        vec_latencies.push(out.duration_ms);
    }
    vec_latencies.sort_by(|a, b| a.total_cmp(b));
    let vec_p95 = percentile(&vec_latencies, 0.95);
    eprintln!(
        "[SLA] VectorStore (20k x 768-dim SIMD cosine): p50={:.2}ms p95={vec_p95:.2}ms max={:.2}ms",
        percentile(&vec_latencies, 0.50),
        vec_latencies.last().unwrap_or(&0.0)
    );
    drop(vstore);

    // 4. ContentIndex benchmark (5,000 chunks)
    let mut content = ContentIndex::new();
    for i in 0..5_000usize {
        content.upsert_document(
            format!("/docs/file-{i}.md"),
            "markdown".into(),
            format!("Architecture Design Note {i}"),
            vec![format!(
                "Chunk {i}: Rust search engine arena with delta WAL checksums and SIMD vector recall topic-{}",
                i % 50
            )],
            1_700_000_000 + i as u32,
        );
    }
    let content_opts = ContentSearchOptions::default();
    let content_out = content.search("delta WAL SIMD topic-7", &content_opts);
    assert!(!content_out.items.is_empty());
    eprintln!(
        "[SLA] ContentIndex (5k chunks): {:.3}ms (hits={})",
        content_out.duration_ms,
        content_out.items.len()
    );

    // 5. Incremental Delta WAL append benchmark
    let snap_path =
        std::env::temp_dir().join(format!("tuff-sla-wal-bench-{}.bin", std::process::id()));
    let wal_path = wal_path_for_snapshot(&snap_path);
    let _ = fs::remove_file(&snap_path);
    let _ = fs::remove_file(&wal_path);

    let mut wal_latencies = Vec::with_capacity(50);
    for i in 0..50u32 {
        let upserts = vec![
            RawScannedEntry {
                dir: format!("/Users/dev/Workspace/live-{i}"),
                name: format!("changed-{i}.ts"),
                is_dir: false,
                mtime_sec: 1_700_000_000 + i,
            },
            RawScannedEntry {
                dir: format!("/Users/dev/Workspace/live-{i}"),
                name: format!("notes-{i}.md"),
                is_dir: false,
                mtime_sec: 1_700_000_000 + i,
            },
        ];
        let t0 = Instant::now();
        let _ = append_delta_wal(
            &snap_path,
            &upserts,
            &[format!("/Users/dev/Workspace/live-{i}/old-{i}.tmp")],
            &[],
        )
        .unwrap();
        wal_latencies.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    wal_latencies.sort_by(|a, b| a.total_cmp(b));
    let wal_p95 = percentile(&wal_latencies, 0.95);
    eprintln!(
        "[SLA] Delta WAL append (50 batches): p50={:.3}ms p95={wal_p95:.3}ms max={:.3}ms",
        percentile(&wal_latencies, 0.50),
        wal_latencies.last().unwrap_or(&0.0)
    );
    let _ = fs::remove_file(&snap_path);
    let _ = fs::remove_file(&wal_path);

    // Enforce strict SLA assertions in release builds (debug builds lack SIMD/LTO optimizations).
    #[cfg(not(debug_assertions))]
    {
        assert!(
            arena_p95 < 25.0,
            "2.35M files search p95 ({arena_p95:.2}ms) exceeded 25ms SLA"
        );
        for (q, ms) in &broad_latencies {
            assert!(
                *ms < 50.0,
                "2.35M files broad query '{q}' ({ms:.2}ms) exceeded 50ms SLA"
            );
        }
        assert!(
            cat_p95 < 2.0,
            "UnifiedCatalog p95 ({cat_p95:.3}ms) exceeded 2ms SLA"
        );
        assert!(
            vec_p95 < 10.0,
            "20k x 768-dim SIMD cosine p95 ({vec_p95:.2}ms) exceeded 10ms SLA"
        );
        assert!(
            content_out.duration_ms < 10.0,
            "ContentIndex query ({:.3}ms) exceeded 10ms SLA",
            content_out.duration_ms
        );
        assert!(
            wal_p95 < 2.0,
            "Delta WAL append p95 ({wal_p95:.3}ms) exceeded 2ms SLA"
        );
    }
}
