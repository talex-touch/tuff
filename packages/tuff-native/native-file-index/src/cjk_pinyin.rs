use crate::cjk_pinyin_table::{CJK_PACKED_SYLLABLES, INITIALS, SYLLABLES};
use crate::fzf::merge_ranges_tuples;

const CJK_START: u32 = 0x4E00;
const CJK_END: u32 = 0x9FFF;

/// Cap materialized `|`-separated heteronym combinations stored in cold slabs so
/// names with many heteronyms never trigger exponential memory blowup.
pub const MAX_PINYIN_VARIANTS: usize = 16;

/// Max tokens evaluated by the exact DP multi-heteronym fallback matcher.
const MAX_DP_TOKENS: usize = 128;

pub struct PinyinProjection {
    pub initials: String,
    pub full: String,
    pub spans: Vec<(u16, u16, u16, u16)>,
    pub has_cjk: bool,
}

pub type SyllableEntry = (u8, &'static str);

#[inline]
pub fn lookup_cjk_syllables(ch: char) -> Option<(SyllableEntry, Option<SyllableEntry>)> {
    let cp = ch as u32;
    if !(CJK_START..=CJK_END).contains(&cp) {
        return None;
    }
    let packed = CJK_PACKED_SYLLABLES[(cp - CJK_START) as usize];
    let p0 = (packed & 0x3FF) as usize;
    if p0 == 0 {
        return None;
    }
    let p1 = ((packed >> 10) & 0x3FF) as usize;
    let primary = (INITIALS[p0], SYLLABLES[p0]);
    let alt = if p1 != 0 && p1 != p0 {
        Some((INITIALS[p1], SYLLABLES[p1]))
    } else {
        None
    };
    Some((primary, alt))
}

#[inline]
pub fn contains_cjk(name: &str) -> bool {
    if name.is_ascii() {
        return false;
    }
    name.chars().any(|ch| lookup_cjk_syllables(ch).is_some())
}

fn join_dedup_variants(variants: Vec<String>) -> String {
    let mut unique: Vec<String> = Vec::with_capacity(variants.len());
    for v in variants {
        if !v.is_empty() && !unique.iter().any(|existing| existing == &v) {
            unique.push(v);
        }
    }
    unique.join("|")
}

pub fn build_pinyin_projection(name: &str) -> PinyinProjection {
    if !contains_cjk(name) {
        return PinyinProjection {
            initials: String::new(),
            full: String::new(),
            spans: Vec::new(),
            has_cjk: false,
        };
    }

    let char_est = name.chars().count();
    let mut init_vars: Vec<String> = vec![String::with_capacity(char_est)];
    let mut full_vars: Vec<String> = vec![String::with_capacity(char_est * 4)];
    let mut spans = Vec::with_capacity(char_est);
    let mut has_cjk = false;
    let mut utf16_pos: u16 = 0;

    for ch in name.chars() {
        let utf16_len = ch.len_utf16() as u16;
        if let Some(((init0, syl0), alt_opt)) = lookup_cjk_syllables(ch) {
            has_cjk = true;
            let start = full_vars[0].len().min(u16::MAX as usize) as u16;

            if let Some((init1, syl1)) = alt_opt {
                if init1 != 0 && init1 != init0 {
                    if init_vars.len() * 2 <= MAX_PINYIN_VARIANTS {
                        let existing_len = init_vars.len();
                        for i in 0..existing_len {
                            let mut cloned = init_vars[i].clone();
                            cloned.push(init1 as char);
                            if init0 != 0 {
                                init_vars[i].push(init0 as char);
                            }
                            init_vars.push(cloned);
                        }
                    } else {
                        let split = init_vars.len() / 2;
                        for (i, v) in init_vars.iter_mut().enumerate() {
                            if i < split {
                                if init0 != 0 {
                                    v.push(init0 as char);
                                }
                            } else {
                                v.push(init1 as char);
                            }
                        }
                    }
                } else if init0 != 0 {
                    for v in &mut init_vars {
                        v.push(init0 as char);
                    }
                }

                if syl1 != syl0 {
                    if full_vars.len() * 2 <= MAX_PINYIN_VARIANTS {
                        let existing_len = full_vars.len();
                        for i in 0..existing_len {
                            let mut cloned = full_vars[i].clone();
                            cloned.push_str(syl1);
                            full_vars[i].push_str(syl0);
                            full_vars.push(cloned);
                        }
                    } else {
                        let split = full_vars.len() / 2;
                        for (i, v) in full_vars.iter_mut().enumerate() {
                            if i < split {
                                v.push_str(syl0);
                            } else {
                                v.push_str(syl1);
                            }
                        }
                    }
                } else {
                    for v in &mut full_vars {
                        v.push_str(syl0);
                    }
                }
            } else {
                if init0 != 0 {
                    for v in &mut init_vars {
                        v.push(init0 as char);
                    }
                }
                for v in &mut full_vars {
                    v.push_str(syl0);
                }
            }

            let end = full_vars[0].len().min(u16::MAX as usize) as u16;
            spans.push((utf16_pos, utf16_len, start, end));
        } else if ch.is_ascii_alphanumeric() {
            let lower = ch.to_ascii_lowercase();
            let start = full_vars[0].len().min(u16::MAX as usize) as u16;
            for v in &mut init_vars {
                v.push(lower);
            }
            for v in &mut full_vars {
                v.push(lower);
            }
            let end = full_vars[0].len().min(u16::MAX as usize) as u16;
            spans.push((utf16_pos, utf16_len, start, end));
        }
        utf16_pos = utf16_pos.saturating_add(utf16_len);
    }

    PinyinProjection {
        initials: join_dedup_variants(init_vars),
        full: join_dedup_variants(full_vars),
        spans,
        has_cjk,
    }
}

#[derive(Clone, Copy)]
struct PinyinToken {
    utf16_start: u32,
    utf16_end: u32,
    init0: u8,
    init1: u8,
    syl0: &'static str,
    syl1: Option<&'static str>,
    ascii_buf: [u8; 1],
    is_ascii: bool,
}

impl PinyinToken {
    #[inline]
    fn matches_initial(&self, b: u8) -> bool {
        self.init0 == b || (self.init1 != 0 && self.init1 == b)
    }

    #[inline]
    fn primary_syl(&self) -> &[u8] {
        if self.is_ascii {
            &self.ascii_buf
        } else {
            self.syl0.as_bytes()
        }
    }

    #[inline]
    fn alt_syl(&self) -> Option<&[u8]> {
        if self.is_ascii {
            None
        } else {
            self.syl1.map(str::as_bytes)
        }
    }
}

fn extract_pinyin_tokens(name: &str) -> Vec<PinyinToken> {
    let mut tokens = Vec::new();
    let mut utf16_pos = 0u32;
    for ch in name.chars() {
        let u_len = ch.len_utf16() as u32;
        if tokens.len() < MAX_DP_TOKENS {
            if let Some(((init0, syl0), alt_opt)) = lookup_cjk_syllables(ch) {
                tokens.push(PinyinToken {
                    utf16_start: utf16_pos,
                    utf16_end: utf16_pos + u_len,
                    init0,
                    init1: alt_opt.map(|(i1, _)| i1).unwrap_or(0),
                    syl0,
                    syl1: alt_opt.map(|(_, s1)| s1),
                    ascii_buf: [0],
                    is_ascii: false,
                });
            } else if ch.is_ascii_alphanumeric() {
                let lower = ch.to_ascii_lowercase() as u8;
                tokens.push(PinyinToken {
                    utf16_start: utf16_pos,
                    utf16_end: utf16_pos + u_len,
                    init0: lower,
                    init1: 0,
                    syl0: "",
                    syl1: None,
                    ascii_buf: [lower],
                    is_ascii: true,
                });
            }
        }
        utf16_pos = utf16_pos.saturating_add(u_len);
    }
    tokens
}

fn tokens_to_ranges(
    tokens: &[PinyinToken],
    start_idx: usize,
    end_idx_inclusive: usize,
) -> Vec<Vec<u32>> {
    let mut spans: Vec<(u32, u32)> = tokens[start_idx..=end_idx_inclusive]
        .iter()
        .map(|t| (t.utf16_start, t.utf16_end))
        .collect();
    merge_ranges_tuples(&mut spans)
}

/// Bounded polynomial-time DP matcher across all heteronym combinations of `name`
/// (both initials and full syllables). Handles arbitrarily many heteronyms without
/// combinatorial blowup and returns `(score, utf16_ranges)` when matched.
pub fn match_pinyin_heteronym(
    name: &str,
    q_lower: &str,
    need_ranges: bool,
) -> Option<(f64, Vec<Vec<u32>>)> {
    if q_lower.is_empty() || !q_lower.is_ascii() || name.is_ascii() {
        return None;
    }
    let q_bytes = q_lower.as_bytes();
    let q_len = q_bytes.len();
    let tokens = extract_pinyin_tokens(name);
    let n = tokens.len();
    if n == 0 {
        return None;
    }

    // 1. Initials match (O(N * |q|)): prefix first, then substring.
    if q_len <= n {
        if (0..q_len).all(|k| tokens[k].matches_initial(q_bytes[k])) {
            let ranges = if need_ranges {
                tokens_to_ranges(&tokens, 0, q_len - 1)
            } else {
                Vec::new()
            };
            return Some((0.90, ranges));
        }
        for start in 1..=(n - q_len) {
            if (0..q_len).all(|k| tokens[start + k].matches_initial(q_bytes[k])) {
                let ranges = if need_ranges {
                    tokens_to_ranges(&tokens, start, start + q_len - 1)
                } else {
                    Vec::new()
                };
                return Some((0.84, ranges));
            }
        }
    }

    // 2. Full-syllable match via memoized DP over `(token_idx, q_pos)` — O(N * |q|).
    // Limit memo table size so adversarial long queries stay strictly bounded.
    if q_len > 128 {
        return None;
    }
    let stride = q_len + 1;
    let mut visited = vec![false; (n + 1) * stride];

    // Helper: try matching `q_bytes[q_off..]` starting from exact boundary of `tokens[t_idx]`.
    fn match_from_boundary(
        tokens: &[PinyinToken],
        q_bytes: &[u8],
        t_idx: usize,
        q_off: usize,
        visited: &mut [bool],
        stride: usize,
    ) -> Option<usize> {
        if q_off >= q_bytes.len() {
            return Some(t_idx.saturating_sub(1));
        }
        if t_idx >= tokens.len() {
            return None;
        }
        let state = t_idx * stride + q_off;
        if visited[state] {
            return None;
        }
        let rem = &q_bytes[q_off..];
        let tok = tokens[t_idx];
        let options = [Some(tok.primary_syl()), tok.alt_syl()];
        for syl in options.into_iter().flatten() {
            if syl.is_empty() {
                continue;
            }
            if rem.len() <= syl.len() {
                if syl.starts_with(rem) {
                    return Some(t_idx);
                }
            } else if rem.starts_with(syl)
                && let Some(end_t) = match_from_boundary(
                    tokens,
                    q_bytes,
                    t_idx + 1,
                    q_off + syl.len(),
                    visited,
                    stride,
                )
            {
                return Some(end_t);
            }
        }
        visited[state] = true;
        None
    }

    // 2a. Full-syllable prefix match starting at token 0, byte offset 0.
    if let Some(end_t) = match_from_boundary(&tokens, q_bytes, 0, 0, &mut visited, stride) {
        let ranges = if need_ranges {
            tokens_to_ranges(&tokens, 0, end_t)
        } else {
            Vec::new()
        };
        return Some((0.90, ranges));
    }

    // 2b. Full-syllable substring match starting at any token & byte offset within its syllable.
    for start_t in 0..n {
        let tok = tokens[start_t];
        let options = [Some(tok.primary_syl()), tok.alt_syl()];
        for syl in options.into_iter().flatten() {
            if syl.is_empty() {
                continue;
            }
            let first_offset = if start_t == 0 { 1 } else { 0 };
            for offset in first_offset..syl.len() {
                let tail = &syl[offset..];
                if q_len <= tail.len() {
                    if tail.starts_with(q_bytes) {
                        let ranges = if need_ranges {
                            tokens_to_ranges(&tokens, start_t, start_t)
                        } else {
                            Vec::new()
                        };
                        return Some((0.82, ranges));
                    }
                } else if q_bytes.starts_with(tail) {
                    // Reuse `visited` safely: failure from `(t, q_off)` depends only on suffix.
                    if let Some(end_t) = match_from_boundary(
                        &tokens,
                        q_bytes,
                        start_t + 1,
                        tail.len(),
                        &mut visited,
                        stride,
                    ) {
                        let ranges = if need_ranges {
                            tokens_to_ranges(&tokens, start_t, end_t)
                        } else {
                            Vec::new()
                        };
                        return Some((0.82, ranges));
                    }
                }
            }
        }
    }

    None
}

/// Computes exact UTF-16 highlight spans for a pinyin match against `name`.
pub fn compute_pinyin_match_spans(name: &str, q_lower: &str) -> Vec<Vec<u32>> {
    match_pinyin_heteronym(name, q_lower, true)
        .map(|(_, ranges)| ranges)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_chinese_names_to_initials_and_full_pinyin_with_heteronyms() {
        let proj = build_pinyin_projection("重庆报告.pdf");
        assert!(proj.has_cjk);
        assert_eq!(proj.initials, "zqbgpdf|cqbgpdf");
        assert!(proj.full.contains("zhongqingbaogaopdf"));
        assert!(proj.full.contains("chongqingbaogaopdf"));
    }

    #[test]
    fn matches_multi_heteronym_combinations_like_chongqingyinxing_without_blowup() {
        let proj = build_pinyin_projection("重庆银行");
        assert!(proj.has_cjk);
        assert!(proj.full.contains("chongqingyinxing"));
        assert!(proj.full.contains("chongqingyinhang"));
        assert!(proj.full.contains("zhongqingyinxing"));
        assert!(proj.full.contains("zhongqingyinhang"));
        assert!(proj.initials.contains("cqyx"));
        assert!(proj.initials.contains("cqyh"));
        assert!(proj.initials.contains("zqyx"));
        assert!(proj.initials.contains("zqyh"));

        let hit = match_pinyin_heteronym("重庆银行", "chongqingyinxing", true)
            .expect("should match mixed heteronym readings");
        assert_eq!(hit.0, 0.90);
        assert_eq!(hit.1, vec![vec![0, 4]]);

        let hit_hang = match_pinyin_heteronym("重庆银行", "chongqingyinhang", true)
            .expect("should match alt-alt reading");
        assert_eq!(hit_hang.0, 0.90);
        assert_eq!(hit_hang.1, vec![vec![0, 4]]);

        // Stress test: 12 heteronym characters must stay bounded in variants AND match via DP.
        let many = "重行长乐调解重行长乐调解";
        let bounded = build_pinyin_projection(many);
        assert!(bounded.full.split('|').count() <= MAX_PINYIN_VARIANTS);
        assert!(bounded.initials.split('|').count() <= MAX_PINYIN_VARIANTS);
        // Mixed alternating choice across all 12 heteronyms:
        let dp_hit = match_pinyin_heteronym(many, "chongxing", true)
            .expect("DP matcher must handle arbitrarily many heteronyms");
        assert_eq!(dp_hit.1, vec![vec![0, 2]]);
    }

    #[test]
    fn skips_pure_ascii_and_non_cjk_unicode_overhead() {
        let proj = build_pinyin_projection("file-provider-search.ts");
        assert!(!proj.has_cjk);
        assert!(proj.initials.is_empty());
        assert!(proj.full.is_empty());

        let emoji_proj = build_pinyin_projection("café_😀.txt");
        assert!(!emoji_proj.has_cjk);
        assert!(emoji_proj.spans.is_empty());
    }

    #[test]
    fn tracks_utf16_surrogate_offsets_before_cjk() {
        let proj = build_pinyin_projection("😀重庆.md");
        assert!(proj.has_cjk);
        assert_eq!(proj.initials, "zqmd|cqmd");
        // '😀' takes 2 UTF-16 code units, so '重' starts at 2 and '庆' starts at 3
        assert_eq!(proj.spans[0].0, 2);
        assert_eq!(proj.spans[0].1, 1);
        assert_eq!(proj.spans[1].0, 3);
        assert_eq!(proj.spans[1].1, 1);

        assert_eq!(
            compute_pinyin_match_spans("😀重庆银行.pdf", "chongqingyinxing"),
            vec![vec![2, 6]]
        );
    }
}
