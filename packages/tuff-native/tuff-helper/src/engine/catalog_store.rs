use std::collections::{HashMap, HashSet};
use std::sync::RwLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::engine::file_store::{
    bounded_damerau_levenshtein, compute_char_mask, find_unicode_safe_char_range,
    fuzzy_subsequence_ranges,
};
use crate::protocol::{
    CatalogItemInput, CatalogMutationResult, CatalogRemoveParams, CatalogSearchMatch,
    CatalogSearchParams, CatalogSearchResult, CatalogStats,
};

#[derive(Debug, Clone)]
struct CatalogRecord {
    id: String,
    source: String,
    title: String,
    title_lower: String,
    subtitle: Option<String>,
    aliases_lower: Vec<String>,
    keywords_lower: Vec<String>,
    acronym: String,
    category: Option<String>,
    pinned: bool,
    usage_count: u32,
    last_used_ms: Option<u64>,
    completion_boost: f64,
    payload: Option<Value>,
    char_mask: u64,
}

pub struct CatalogStore {
    records: RwLock<HashMap<String, CatalogRecord>>,
}

impl Default for CatalogStore {
    fn default() -> Self {
        Self::new()
    }
}

impl CatalogStore {
    pub fn new() -> Self {
        Self {
            records: RwLock::new(HashMap::new()),
        }
    }

    pub fn stats(&self) -> CatalogStats {
        let guard = self.records.read().unwrap_or_else(|e| e.into_inner());
        let sources: HashSet<&str> = guard.values().map(|r| r.source.as_str()).collect();
        CatalogStats {
            total_items: guard.len(),
            sources: sources.len(),
        }
    }

    pub fn upsert(&self, items: Vec<CatalogItemInput>) -> CatalogMutationResult {
        let mut guard = self.records.write().unwrap_or_else(|e| e.into_inner());
        let affected = items.len();
        for item in items {
            let key = catalog_key(&item.source, &item.id);
            let title_lower = item.title.to_lowercase();
            let aliases_lower: Vec<String> =
                item.aliases.iter().map(|a| a.to_lowercase()).collect();
            let keywords_lower: Vec<String> =
                item.keywords.iter().map(|k| k.to_lowercase()).collect();
            let acronym = build_acronym(&item.title);

            let mut mask = compute_char_mask(&title_lower);
            for a in &aliases_lower {
                mask |= compute_char_mask(a);
            }
            for k in &keywords_lower {
                mask |= compute_char_mask(k);
            }
            if let Some(sub) = &item.subtitle {
                mask |= compute_char_mask(&sub.to_lowercase());
            }

            guard.insert(
                key,
                CatalogRecord {
                    id: item.id,
                    source: item.source,
                    title: item.title,
                    title_lower,
                    subtitle: item.subtitle,
                    aliases_lower,
                    keywords_lower,
                    acronym,
                    category: item.category,
                    pinned: item.pinned,
                    usage_count: item.usage_count,
                    last_used_ms: item.last_used_ms,
                    completion_boost: item.completion_boost.unwrap_or(0.0),
                    payload: item.payload,
                    char_mask: mask,
                },
            );
        }
        CatalogMutationResult {
            affected,
            total_items: guard.len(),
        }
    }

    pub fn remove(&self, params: &CatalogRemoveParams) -> CatalogMutationResult {
        let mut guard = self.records.write().unwrap_or_else(|e| e.into_inner());
        let before = guard.len();
        if params.ids.is_empty() {
            if let Some(src) = &params.source {
                guard.retain(|_, rec| &rec.source != src);
            }
        } else {
            let id_set: HashSet<&str> = params.ids.iter().map(String::as_str).collect();
            guard.retain(|_, rec| {
                let source_matches = params.source.as_deref().is_none_or(|src| rec.source == src);
                !(source_matches && id_set.contains(rec.id.as_str()))
            });
        }
        CatalogMutationResult {
            affected: before.saturating_sub(guard.len()),
            total_items: guard.len(),
        }
    }

    pub fn search(&self, params: &CatalogSearchParams) -> CatalogSearchResult {
        let started = Instant::now();
        let query = params.query.trim().to_lowercase();
        let limit = params.limit.unwrap_or(30).clamp(1, 200);
        let source_filter: Option<HashSet<&str>> = params
            .sources
            .as_ref()
            .map(|s| s.iter().map(String::as_str).collect());
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let guard = self.records.read().unwrap_or_else(|e| e.into_inner());
        let total_indexed = guard.len();
        if query.is_empty() || guard.is_empty() {
            return CatalogSearchResult {
                items: Vec::new(),
                total_indexed,
                duration_ms: started.elapsed().as_secs_f64() * 1000.0,
            };
        }

        let tokens: Vec<&str> = query.split_whitespace().collect();
        let qmask = compute_char_mask(&query);
        let mut matches: Vec<(bool, f64, CatalogSearchMatch)> = Vec::new();

        for rec in guard.values() {
            if let Some(sf) = &source_filter
                && !sf.contains(rec.source.as_str())
            {
                continue;
            }
            if let Some(cat) = &params.category
                && rec.category.as_deref() != Some(cat.as_str())
            {
                continue;
            }

            let frecency = compute_frecency(rec.usage_count, rec.last_used_ms, now_ms);
            let boost = frecency + rec.completion_boost.clamp(0.0, 500.0);

            let matched = if (rec.char_mask & qmask) == qmask {
                score_catalog_record(rec, &query, &tokens)
            } else {
                None
            };

            let matched = matched.or_else(|| {
                if tokens.len() == 1 && query.chars().count() >= 3 {
                    let max_d = if query.chars().count() >= 6 { 2 } else { 1 };
                    bounded_damerau_levenshtein(&query, &rec.title_lower, max_d)
                        .map(|d| (320.0 - (d as f64) * 55.0, "typo".to_string(), Vec::new()))
                } else {
                    None
                }
            });

            if let Some((base_score, match_kind, matched_ranges)) = matched {
                let score = base_score + boost;
                matches.push((
                    rec.pinned,
                    score,
                    CatalogSearchMatch {
                        id: rec.id.clone(),
                        source: rec.source.clone(),
                        title: rec.title.clone(),
                        subtitle: rec.subtitle.clone(),
                        category: rec.category.clone(),
                        pinned: rec.pinned,
                        score,
                        match_kind,
                        matched_ranges,
                        payload: rec.payload.clone(),
                    },
                ));
            }
        }

        matches.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| b.1.total_cmp(&a.1))
                .then_with(|| a.2.title.cmp(&b.2.title))
        });
        matches.truncate(limit);

        CatalogSearchResult {
            items: matches.into_iter().map(|(_, _, item)| item).collect(),
            total_indexed,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        }
    }
}

fn catalog_key(source: &str, id: &str) -> String {
    format!("{source}\0{id}")
}

fn build_acronym(title: &str) -> String {
    let mut out = String::new();
    let mut prev_sep = true;
    let mut prev_lower = false;
    for ch in title.chars() {
        if ch.is_alphanumeric() {
            if prev_sep || (prev_lower && ch.is_uppercase()) {
                for lc in ch.to_lowercase() {
                    out.push(lc);
                }
            }
            prev_sep = false;
            prev_lower = ch.is_lowercase();
        } else {
            prev_sep = true;
            prev_lower = false;
        }
    }
    out
}

fn compute_frecency(usage_count: u32, last_used_ms: Option<u64>, now_ms: u64) -> f64 {
    let freq_part = (f64::from(usage_count) + 1.0).ln() * 35.0;
    let recency_part = match last_used_ms {
        Some(ts) if now_ms >= ts => {
            let age_hours = (now_ms - ts) as f64 / 3_600_000.0;
            60.0 / (1.0 + age_hours / 24.0)
        }
        Some(_) => 60.0,
        None => 0.0,
    };
    freq_part + recency_part
}

fn score_catalog_record(
    rec: &CatalogRecord,
    query: &str,
    tokens: &[&str],
) -> Option<(f64, String, Vec<[usize; 2]>)> {
    if tokens.len() > 1 {
        let mut ranges = Vec::new();
        for tok in tokens {
            if let Some(r) = find_unicode_safe_char_range(&rec.title, tok) {
                ranges.push(r);
            } else if rec.aliases_lower.iter().any(|a| a.contains(tok))
                || rec.keywords_lower.iter().any(|k| k.contains(tok))
                || rec
                    .subtitle
                    .as_ref()
                    .is_some_and(|s| s.to_lowercase().contains(tok))
            {
                // matched secondary field
            } else {
                return None;
            }
        }
        return Some((760.0, "multi-token".to_string(), ranges));
    }

    if rec.title_lower == query {
        return Some((
            1000.0,
            "exact".to_string(),
            vec![[0, rec.title.chars().count()]],
        ));
    }
    if rec.title_lower.starts_with(query) {
        return Some((
            900.0,
            "prefix".to_string(),
            vec![[0, query.chars().count()]],
        ));
    }
    if rec.aliases_lower.iter().any(|a| a == query) {
        return Some((870.0, "alias-exact".to_string(), Vec::new()));
    }
    if !rec.acronym.is_empty() && rec.acronym.starts_with(query) {
        return Some((820.0, "acronym".to_string(), Vec::new()));
    }
    if let Some(r) = find_unicode_safe_char_range(&rec.title, query) {
        return Some((
            740.0 - (r[0] as f64 * 1.5).min(80.0),
            "substring".to_string(),
            vec![r],
        ));
    }
    if rec.aliases_lower.iter().any(|a| a.contains(query)) {
        return Some((690.0, "alias".to_string(), Vec::new()));
    }
    if rec.keywords_lower.iter().any(|k| k.contains(query)) {
        return Some((650.0, "keyword".to_string(), Vec::new()));
    }
    if let Some(ranges) = fuzzy_subsequence_ranges(&rec.title, query) {
        return Some((520.0, "fuzzy".to_string(), ranges));
    }
    if rec
        .subtitle
        .as_ref()
        .is_some_and(|s| s.to_lowercase().contains(query))
    {
        return Some((460.0, "subtitle".to_string(), Vec::new()));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_pins_acronym_and_frecency_ranking() {
        let store = CatalogStore::new();
        store.upsert(vec![
            CatalogItemInput {
                id: "vscode".into(),
                source: "apps".into(),
                title: "Visual Studio Code".into(),
                subtitle: Some("/Applications/Visual Studio Code.app".into()),
                aliases: vec!["code".into()],
                keywords: vec!["editor".into()],
                category: Some("dev".into()),
                pinned: false,
                usage_count: 10,
                last_used_ms: None,
                completion_boost: Some(25.0),
                payload: None,
            },
            CatalogItemInput {
                id: "vsc-pinned".into(),
                source: "quicklinks".into(),
                title: "VSC Docs".into(),
                subtitle: None,
                aliases: vec![],
                keywords: vec![],
                category: None,
                pinned: true,
                usage_count: 1,
                last_used_ms: None,
                completion_boost: None,
                payload: None,
            },
        ]);

        let res = store.search(&CatalogSearchParams {
            query: "vsc".into(),
            limit: Some(10),
            sources: None,
            category: None,
        });
        assert_eq!(res.items.len(), 2);
        assert_eq!(res.items[0].id, "vsc-pinned");
        assert_eq!(res.items[1].id, "vscode");
        assert!(res.duration_ms < 2.0);
    }
}
