#[cfg(test)]
#[allow(dead_code)]
pub mod catalog_store;
#[cfg(test)]
#[allow(dead_code)]
pub mod content_store;
#[cfg(test)]
#[allow(dead_code)]
pub mod file_store;
pub mod native_backend;
#[cfg(test)]
#[allow(dead_code)]
pub mod vector_store;

use crate::protocol::{
    CatalogItemInput, CatalogMutationResult, CatalogRemoveParams, CatalogSearchParams,
    CatalogSearchResult, CatalogStats, ContentSearchParams, ContentSearchResult, ContentStats,
    DeltaEntry, FileIndexStats, FileReconcileResult, FileSaveSnapshotResult, FileSearchParams,
    FileSearchResult, ReconcileOptions, ScanFilterOptions, VectorMutationResult,
    VectorRemoveParams, VectorSearchParams, VectorSearchResult, VectorStats, VectorUpsertItem,
};

#[cfg(test)]
use catalog_store::CatalogStore;
#[cfg(test)]
use content_store::ContentStore;
#[cfg(test)]
use file_store::FileIndexStore;
pub use native_backend::NativeFileIndexBackend;
#[cfg(test)]
use vector_store::VectorStore;

/// Pluggable Rust search engine backend trait.
///
/// `NativeFileIndexBackend` wires the real `tuff-native-file-index` rlib engine (24-byte
/// `HotRecord` arena, `TUFFIDX4` + Delta WAL, `UnifiedCatalog`, NEON SIMD `VectorStore`, and
/// BM25 `ContentIndex`) directly into `tuff-helper search-daemon`.
pub trait SearchBackend: Send + Sync {
    fn backend_name(&self) -> &'static str;

    fn file_stats(&self) -> FileIndexStats;
    fn file_index_roots(
        &self,
        roots: &[String],
        options: Option<&ScanFilterOptions>,
    ) -> Result<FileIndexStats, String>;
    fn file_apply_delta(
        &self,
        upserts: &[DeltaEntry],
        removed_paths: &[String],
        removed_prefixes: &[String],
        snapshot_path: Option<&str>,
    ) -> Result<FileIndexStats, String>;
    fn file_reconcile_subtrees(
        &self,
        dirs: &[String],
        extra_upserts: &[DeltaEntry],
        removed_paths: &[String],
        removed_prefixes: &[String],
        options: Option<&ReconcileOptions>,
    ) -> Result<FileReconcileResult, String>;
    fn file_search(&self, params: &FileSearchParams) -> FileSearchResult;
    fn file_save_snapshot(&self, snapshot_path: &str) -> Result<FileSaveSnapshotResult, String>;
    fn file_load_snapshot(&self, snapshot_path: &str) -> Result<FileIndexStats, String>;

    fn catalog_stats(&self) -> CatalogStats;
    fn catalog_upsert(&self, items: Vec<CatalogItemInput>) -> CatalogMutationResult;
    fn catalog_remove(&self, params: &CatalogRemoveParams) -> CatalogMutationResult;
    fn catalog_search(&self, params: &CatalogSearchParams) -> CatalogSearchResult;

    fn vector_stats(&self) -> VectorStats;
    fn vector_upsert(&self, items: Vec<VectorUpsertItem>) -> Result<VectorMutationResult, String>;
    fn vector_remove(&self, params: &VectorRemoveParams) -> VectorMutationResult;
    fn vector_search(&self, params: &VectorSearchParams) -> Result<VectorSearchResult, String>;

    fn content_stats(&self) -> ContentStats;
    fn content_replace_document(&self, doc_id: String, path: String, chunks: Vec<String>) -> usize;
    fn content_search(&self, params: &ContentSearchParams) -> ContentSearchResult;
}

#[cfg(test)]
#[allow(dead_code)]
#[derive(Default)]
pub struct BuiltinSearchBackend {
    files: FileIndexStore,
    catalog: CatalogStore,
    vectors: VectorStore,
    content: ContentStore,
}

#[cfg(test)]
#[allow(dead_code)]
impl BuiltinSearchBackend {
    pub fn new() -> Self {
        Self::default()
    }
}

#[cfg(test)]
impl SearchBackend for BuiltinSearchBackend {
    fn backend_name(&self) -> &'static str {
        "builtin-rust"
    }

    fn file_stats(&self) -> FileIndexStats {
        self.files.stats()
    }

    fn file_index_roots(
        &self,
        roots: &[String],
        options: Option<&ScanFilterOptions>,
    ) -> Result<FileIndexStats, String> {
        self.files.index_roots(roots, options)
    }

    fn file_apply_delta(
        &self,
        upserts: &[DeltaEntry],
        removed_paths: &[String],
        removed_prefixes: &[String],
        snapshot_path: Option<&str>,
    ) -> Result<FileIndexStats, String> {
        self.files
            .apply_delta(upserts, removed_paths, removed_prefixes, snapshot_path)
    }

    fn file_reconcile_subtrees(
        &self,
        dirs: &[String],
        extra_upserts: &[DeltaEntry],
        removed_paths: &[String],
        removed_prefixes: &[String],
        options: Option<&ReconcileOptions>,
    ) -> Result<FileReconcileResult, String> {
        self.files.reconcile_subtrees(
            dirs,
            extra_upserts,
            removed_paths,
            removed_prefixes,
            options,
        )
    }

    fn file_search(&self, params: &FileSearchParams) -> FileSearchResult {
        self.files.search(params)
    }

    fn file_save_snapshot(&self, snapshot_path: &str) -> Result<FileSaveSnapshotResult, String> {
        self.files.save_snapshot(snapshot_path)
    }

    fn file_load_snapshot(&self, snapshot_path: &str) -> Result<FileIndexStats, String> {
        self.files.load_snapshot(snapshot_path)
    }

    fn catalog_stats(&self) -> CatalogStats {
        self.catalog.stats()
    }

    fn catalog_upsert(&self, items: Vec<CatalogItemInput>) -> CatalogMutationResult {
        self.catalog.upsert(items)
    }

    fn catalog_remove(&self, params: &CatalogRemoveParams) -> CatalogMutationResult {
        self.catalog.remove(params)
    }

    fn catalog_search(&self, params: &CatalogSearchParams) -> CatalogSearchResult {
        self.catalog.search(params)
    }

    fn vector_stats(&self) -> VectorStats {
        self.vectors.stats()
    }

    fn vector_upsert(&self, items: Vec<VectorUpsertItem>) -> Result<VectorMutationResult, String> {
        self.vectors.upsert(items)
    }

    fn vector_remove(&self, params: &VectorRemoveParams) -> VectorMutationResult {
        self.vectors.remove(params)
    }

    fn vector_search(&self, params: &VectorSearchParams) -> Result<VectorSearchResult, String> {
        self.vectors.search(params)
    }

    fn content_stats(&self) -> ContentStats {
        self.content.stats()
    }

    fn content_replace_document(&self, doc_id: String, path: String, chunks: Vec<String>) -> usize {
        self.content.replace_document(doc_id, path, chunks)
    }

    fn content_search(&self, params: &ContentSearchParams) -> ContentSearchResult {
        self.content.search(params)
    }
}
