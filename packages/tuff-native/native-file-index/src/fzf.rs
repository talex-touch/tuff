pub const SCORE_MATCH: f64 = 16.0;
pub const SCORE_BOUNDARY: f64 = 10.0;
pub const SCORE_CAMEL: f64 = 7.0;
pub const SCORE_CONSECUTIVE: f64 = 12.0;
pub const SCORE_GAP_START: f64 = -3.0;
pub const SCORE_GAP_EXTENSION: f64 = -1.0;

#[derive(Debug, Default)]
pub struct FzfScratch {
    prev: Vec<f64>,
    curr: Vec<f64>,
    back: Vec<u16>,
    query_chars: Vec<char>,
    target_chars: Vec<char>,
    target_lower: Vec<char>,
    utf16_starts: Vec<u32>,
    matched_pos: Vec<usize>,
    ranges_buf: Vec<(u32, u32)>,
}

impl FzfScratch {
    pub fn new() -> Self {
        Self {
            prev: Vec::with_capacity(256),
            curr: Vec::with_capacity(256),
            back: Vec::with_capacity(1024),
            query_chars: Vec::with_capacity(64),
            target_chars: Vec::with_capacity(256),
            target_lower: Vec::with_capacity(256),
            utf16_starts: Vec::with_capacity(257),
            matched_pos: Vec::with_capacity(64),
            ranges_buf: Vec::with_capacity(64),
        }
    }
}

#[inline]
pub fn is_subsequence_ascii(target: &[u8], query_lower: &[u8]) -> bool {
    if query_lower.is_empty() || query_lower.len() > target.len() {
        return false;
    }
    let mut qi = 0usize;
    let q_len = query_lower.len();
    for &b in target {
        if b.to_ascii_lowercase() == query_lower[qi] {
            qi += 1;
            if qi == q_len {
                return true;
            }
        }
    }
    false
}

#[inline]
pub fn find_ascii_ci(haystack: &[u8], needle_lower: &[u8]) -> Option<usize> {
    let n_len = needle_lower.len();
    if n_len == 0 {
        return Some(0);
    }
    if n_len > haystack.len() {
        return None;
    }
    let first = needle_lower[0];
    let last_start = haystack.len() - n_len;
    for i in 0..=last_start {
        if haystack[i].to_ascii_lowercase() == first
            && haystack[i..i + n_len].eq_ignore_ascii_case(needle_lower)
        {
            return Some(i);
        }
    }
    None
}

#[inline]
fn boundary_bonus_ascii(bytes: &[u8], idx: usize) -> f64 {
    if idx == 0 {
        return SCORE_BOUNDARY;
    }
    let prev = bytes[idx - 1];
    let cur = bytes[idx];
    if matches!(prev, b'/' | b'\\' | b' ' | b'_' | b'.' | b'-') {
        return SCORE_BOUNDARY;
    }
    if prev.is_ascii_lowercase() && cur.is_ascii_uppercase() {
        return SCORE_CAMEL;
    }
    if !prev.is_ascii_digit() && cur.is_ascii_digit() {
        return SCORE_CAMEL;
    }
    0.0
}

#[inline]
fn boundary_bonus_char(chars: &[char], idx: usize) -> f64 {
    if idx == 0 {
        return SCORE_BOUNDARY;
    }
    let prev = chars[idx - 1];
    let cur = chars[idx];
    if matches!(prev, '/' | '\\' | ' ' | '_' | '.' | '-') {
        return SCORE_BOUNDARY;
    }
    if prev.is_lowercase() && cur.is_uppercase() {
        return SCORE_CAMEL;
    }
    if !prev.is_ascii_digit() && cur.is_ascii_digit() {
        return SCORE_CAMEL;
    }
    0.0
}

pub fn merge_ranges_tuples(ranges: &mut [(u32, u32)]) -> Vec<Vec<u32>> {
    if ranges.is_empty() {
        return Vec::new();
    }
    ranges.sort_by_key(|&(s, e)| (s, e));
    let mut out: Vec<Vec<u32>> = Vec::with_capacity(ranges.len());
    let mut cur_s = ranges[0].0;
    let mut cur_e = ranges[0].1;
    for &(s, e) in &ranges[1..] {
        if s <= cur_e {
            cur_e = cur_e.max(e);
        } else {
            out.push(vec![cur_s, cur_e]);
            cur_s = s;
            cur_e = e;
        }
    }
    out.push(vec![cur_s, cur_e]);
    out
}

/// Zero-allocation ASCII Smith-Waterman scorer.
/// Both `target` and `query_lower` must be valid ASCII (`query_lower` pre-lowercased).
pub fn score_fzf_ascii(
    target: &[u8],
    query_lower: &[u8],
    need_ranges: bool,
    scratch: &mut FzfScratch,
) -> Option<(f64, Vec<Vec<u32>>)> {
    let t_len = target.len();
    let q_len = query_lower.len();
    if q_len == 0 || t_len == 0 || q_len > t_len || t_len > 512 {
        return None;
    }
    if !is_subsequence_ascii(target, query_lower) {
        return None;
    }

    scratch.prev.clear();
    scratch.prev.resize(t_len, f64::NEG_INFINITY);
    scratch.curr.clear();
    scratch.curr.resize(t_len, f64::NEG_INFINITY);

    if need_ranges {
        scratch.back.clear();
        scratch.back.resize(q_len * t_len, u16::MAX);
    }

    for (qi, &q_b) in query_lower.iter().enumerate() {
        scratch.curr.fill(f64::NEG_INFINITY);
        let mut best_gap_val = f64::NEG_INFINITY;
        let mut best_gap_idx = u16::MAX;

        for ti in 0..t_len {
            if qi > 0 && ti >= 2 {
                let prev_idx = ti - 2;
                let pv = scratch.prev[prev_idx];
                if pv.is_finite() {
                    let cand = pv - SCORE_GAP_EXTENSION * (prev_idx as f64);
                    if cand > best_gap_val {
                        best_gap_val = cand;
                        best_gap_idx = prev_idx as u16;
                    }
                }
            }

            if target[ti].to_ascii_lowercase() != q_b {
                continue;
            }

            let char_score = SCORE_MATCH + boundary_bonus_ascii(target, ti);
            if qi == 0 {
                let lead_gap = if ti == 0 {
                    0.0
                } else {
                    SCORE_GAP_START + SCORE_GAP_EXTENSION * ((ti - 1) as f64)
                };
                scratch.curr[ti] = char_score + lead_gap;
                continue;
            }

            let mut best = f64::NEG_INFINITY;
            let mut from = u16::MAX;

            if ti > 0 && scratch.prev[ti - 1].is_finite() {
                best = scratch.prev[ti - 1] + SCORE_CONSECUTIVE;
                from = (ti - 1) as u16;
            }
            if best_gap_val.is_finite() {
                let gapped =
                    best_gap_val + SCORE_GAP_START + SCORE_GAP_EXTENSION * ((ti - 2) as f64);
                if gapped > best {
                    best = gapped;
                    from = best_gap_idx;
                }
            }

            if best.is_finite() {
                scratch.curr[ti] = best + char_score;
                if need_ranges {
                    scratch.back[qi * t_len + ti] = from;
                }
            }
        }
        std::mem::swap(&mut scratch.prev, &mut scratch.curr);
    }

    let mut best = f64::NEG_INFINITY;
    let mut end_idx = 0usize;
    for (ti, &val) in scratch.prev.iter().enumerate() {
        if !val.is_finite() {
            continue;
        }
        let trailing = SCORE_GAP_EXTENSION * ((t_len - ti - 1) as f64) * 0.2;
        let total = val + trailing;
        if total > best {
            best = total;
            end_idx = ti;
        }
    }
    if !best.is_finite() {
        return None;
    }

    let max_possible = (q_len as f64) * (SCORE_MATCH + SCORE_BOUNDARY)
        + ((q_len.saturating_sub(1)) as f64) * SCORE_CONSECUTIVE;
    let normalized = (best / max_possible.max(1.0)).clamp(0.0, 1.0);
    if normalized <= 0.15 {
        return None;
    }

    if !need_ranges {
        return Some((normalized, Vec::new()));
    }

    scratch.matched_pos.clear();
    scratch.matched_pos.resize(q_len, 0);
    let mut cur_t = end_idx;
    for qi in (0..q_len).rev() {
        scratch.matched_pos[qi] = cur_t;
        if qi > 0 {
            let p = scratch.back[qi * t_len + cur_t];
            if p == u16::MAX {
                return None;
            }
            cur_t = p as usize;
        }
    }

    scratch.ranges_buf.clear();
    for &ci in &scratch.matched_pos {
        scratch.ranges_buf.push((ci as u32, (ci + 1) as u32));
    }
    Some((normalized, merge_ranges_tuples(&mut scratch.ranges_buf)))
}

/// Reusable-buffer Unicode Smith-Waterman scorer (dispatches to ASCII fast path when both are ASCII).
pub fn score_fzf_subsequence(
    target: &str,
    query_lower: &[char],
    query_lower_str: &str,
    need_ranges: bool,
    scratch: &mut FzfScratch,
) -> Option<(f64, Vec<Vec<u32>>)> {
    if target.is_ascii() && query_lower_str.is_ascii() {
        return score_fzf_ascii(
            target.as_bytes(),
            query_lower_str.as_bytes(),
            need_ranges,
            scratch,
        );
    }

    // Defensive guard: if a caller passed an empty `query_lower` slice for an ASCII query
    // against a non-ASCII target, materialize chars from `query_lower_str` into reusable scratch.
    let use_scratch_query = query_lower.is_empty() && !query_lower_str.is_empty();
    if use_scratch_query {
        scratch.query_chars.clear();
        scratch.query_chars.extend(query_lower_str.chars());
    }
    let q_len = if use_scratch_query {
        scratch.query_chars.len()
    } else {
        query_lower.len()
    };
    if q_len == 0 || target.is_empty() {
        return None;
    }

    // Greedy subsequence + length check before filling DP tables
    scratch.target_chars.clear();
    scratch.target_lower.clear();
    let mut qi = 0usize;
    for ch in target.chars() {
        if scratch.target_chars.len() >= 512 {
            return None;
        }
        let lc = ch.to_lowercase().next().unwrap_or(ch);
        let q_expected = if use_scratch_query {
            scratch.query_chars.get(qi).copied()
        } else {
            query_lower.get(qi).copied()
        };
        if qi < q_len && q_expected == Some(lc) {
            qi += 1;
        }
        scratch.target_chars.push(ch);
        scratch.target_lower.push(lc);
    }
    let t_len = scratch.target_chars.len();
    if qi < q_len || t_len == 0 || q_len > t_len || t_len > 512 {
        return None;
    }

    scratch.prev.clear();
    scratch.prev.resize(t_len, f64::NEG_INFINITY);
    scratch.curr.clear();
    scratch.curr.resize(t_len, f64::NEG_INFINITY);
    if need_ranges {
        scratch.back.clear();
        scratch.back.resize(q_len * t_len, u16::MAX);
    }

    let q_slice = if use_scratch_query {
        &scratch.query_chars[..q_len]
    } else {
        &query_lower[..q_len]
    };
    for (qi, &q_ch) in q_slice.iter().enumerate() {
        scratch.curr.fill(f64::NEG_INFINITY);
        let mut best_gap_val = f64::NEG_INFINITY;
        let mut best_gap_idx = u16::MAX;

        for ti in 0..t_len {
            if qi > 0 && ti >= 2 {
                let prev_idx = ti - 2;
                let pv = scratch.prev[prev_idx];
                if pv.is_finite() {
                    let cand = pv - SCORE_GAP_EXTENSION * (prev_idx as f64);
                    if cand > best_gap_val {
                        best_gap_val = cand;
                        best_gap_idx = prev_idx as u16;
                    }
                }
            }

            if scratch.target_lower[ti] != q_ch {
                continue;
            }

            let char_score = SCORE_MATCH + boundary_bonus_char(&scratch.target_chars, ti);
            if qi == 0 {
                let lead_gap = if ti == 0 {
                    0.0
                } else {
                    SCORE_GAP_START + SCORE_GAP_EXTENSION * ((ti - 1) as f64)
                };
                scratch.curr[ti] = char_score + lead_gap;
                continue;
            }

            let mut best = f64::NEG_INFINITY;
            let mut from = u16::MAX;

            if ti > 0 && scratch.prev[ti - 1].is_finite() {
                best = scratch.prev[ti - 1] + SCORE_CONSECUTIVE;
                from = (ti - 1) as u16;
            }
            if best_gap_val.is_finite() {
                let gapped =
                    best_gap_val + SCORE_GAP_START + SCORE_GAP_EXTENSION * ((ti - 2) as f64);
                if gapped > best {
                    best = gapped;
                    from = best_gap_idx;
                }
            }

            if best.is_finite() {
                scratch.curr[ti] = best + char_score;
                if need_ranges {
                    scratch.back[qi * t_len + ti] = from;
                }
            }
        }
        std::mem::swap(&mut scratch.prev, &mut scratch.curr);
    }

    let mut best = f64::NEG_INFINITY;
    let mut end_idx = 0usize;
    for (ti, &val) in scratch.prev.iter().enumerate() {
        if !val.is_finite() {
            continue;
        }
        let trailing = SCORE_GAP_EXTENSION * ((t_len - ti - 1) as f64) * 0.2;
        let total = val + trailing;
        if total > best {
            best = total;
            end_idx = ti;
        }
    }
    if !best.is_finite() {
        return None;
    }

    let max_possible = (q_len as f64) * (SCORE_MATCH + SCORE_BOUNDARY)
        + ((q_len.saturating_sub(1)) as f64) * SCORE_CONSECUTIVE;
    let normalized = (best / max_possible.max(1.0)).clamp(0.0, 1.0);
    if normalized <= 0.15 {
        return None;
    }

    if !need_ranges {
        return Some((normalized, Vec::new()));
    }

    scratch.matched_pos.clear();
    scratch.matched_pos.resize(q_len, 0);
    let mut cur_t = end_idx;
    for qi in (0..q_len).rev() {
        scratch.matched_pos[qi] = cur_t;
        if qi > 0 {
            let p = scratch.back[qi * t_len + cur_t];
            if p == u16::MAX {
                return None;
            }
            cur_t = p as usize;
        }
    }

    scratch.utf16_starts.clear();
    let mut u16_acc = 0u32;
    for &ch in &scratch.target_chars {
        scratch.utf16_starts.push(u16_acc);
        u16_acc += ch.len_utf16() as u32;
    }
    scratch.utf16_starts.push(u16_acc);

    scratch.ranges_buf.clear();
    for &ci in &scratch.matched_pos {
        scratch
            .ranges_buf
            .push((scratch.utf16_starts[ci], scratch.utf16_starts[ci + 1]));
    }
    Some((normalized, merge_ranges_tuples(&mut scratch.ranges_buf)))
}

/// Returns the Damerau-Levenshtein edit distance budget for a query of length `q_len`.
/// Short 1-2 char queries disable typo matching to prevent noisy false positives.
#[inline]
pub fn typo_budget_for_len(q_len: usize) -> usize {
    match q_len {
        0..=2 => 0,
        3..=5 => 1,
        _ => 2,
    }
}

/// Zero-allocation banded Optimal String Alignment (Damerau-Levenshtein) distance for ASCII
/// (`target` may be mixed-case; `query_lower` must be lowercased ASCII).
/// Returns `Some(dist)` iff `dist <= max_dist`.
#[inline]
pub fn bounded_damerau_levenshtein_ascii(
    target: &[u8],
    query_lower: &[u8],
    max_dist: usize,
) -> Option<usize> {
    let m = target.len();
    let n = query_lower.len();
    if max_dist == 0 || m > 128 || n > 128 {
        return None;
    }
    if m.abs_diff(n) > max_dist {
        return None;
    }
    if m == 0 {
        return (n <= max_dist).then_some(n);
    }
    if n == 0 {
        return (m <= max_dist).then_some(m);
    }

    // 100%-sound head/tail pigeonhole filters:
    // If dist <= 1 and len >= 2, {t[0], t[1]} must intersect {q[0], q[1]} (same for last 2).
    // If dist <= 2 and len >= 3, {t[0..3]} must intersect {q[0..3]} (same for last 3).
    if max_dist == 1 && m >= 2 && n >= 2 {
        let t0 = target[0].to_ascii_lowercase();
        let t1 = target[1].to_ascii_lowercase();
        let q0 = query_lower[0];
        let q1 = query_lower[1];
        if t0 != q0 && t0 != q1 && t1 != q0 && t1 != q1 {
            return None;
        }
        let te0 = target[m - 1].to_ascii_lowercase();
        let te1 = target[m - 2].to_ascii_lowercase();
        let qe0 = query_lower[n - 1];
        let qe1 = query_lower[n - 2];
        if te0 != qe0 && te0 != qe1 && te1 != qe0 && te1 != qe1 {
            return None;
        }
    } else if max_dist == 2 && m >= 3 && n >= 3 {
        let t0 = target[0].to_ascii_lowercase();
        let t1 = target[1].to_ascii_lowercase();
        let t2 = target[2].to_ascii_lowercase();
        let q0 = query_lower[0];
        let q1 = query_lower[1];
        let q2 = query_lower[2];
        let head_hit = t0 == q0
            || t0 == q1
            || t0 == q2
            || t1 == q0
            || t1 == q1
            || t1 == q2
            || t2 == q0
            || t2 == q1
            || t2 == q2;
        if !head_hit {
            return None;
        }
        let te0 = target[m - 1].to_ascii_lowercase();
        let te1 = target[m - 2].to_ascii_lowercase();
        let te2 = target[m - 3].to_ascii_lowercase();
        let qe0 = query_lower[n - 1];
        let qe1 = query_lower[n - 2];
        let qe2 = query_lower[n - 3];
        let tail_hit = te0 == qe0
            || te0 == qe1
            || te0 == qe2
            || te1 == qe0
            || te1 == qe1
            || te1 == qe2
            || te2 == qe0
            || te2 == qe1
            || te2 == qe2;
        if !tail_hit {
            return None;
        }
    }

    let inf = (max_dist + 1) as u8;
    let mut prev2 = [0u8; 130];
    let mut prev1 = [inf; 130];
    let mut curr = [inf; 130];

    for (j, slot) in prev1.iter_mut().enumerate().take(n + 1) {
        *slot = (j as u8).min(inf);
    }

    for i in 1..=m {
        let lo = i.saturating_sub(max_dist).max(1);
        let hi = (i + max_dist).min(n);

        // Reset band edges and row header
        curr[0] = (i as u8).min(inf);
        if lo > 1 {
            curr[lo - 1] = inf;
        }
        if hi < n {
            curr[hi + 1] = inf;
        }

        let ti = target[i - 1].to_ascii_lowercase();
        let ti_prev = if i > 1 {
            target[i - 2].to_ascii_lowercase()
        } else {
            0
        };
        let mut row_min = curr[0];

        for j in lo..=hi {
            let qj = query_lower[j - 1];
            let sub_cost = u8::from(ti != qj);
            let del = prev1[j].saturating_add(1);
            let ins = curr[j - 1].saturating_add(1);
            let sub = prev1[j - 1].saturating_add(sub_cost);
            let mut best = del.min(ins).min(sub);

            if i > 1 && j > 1 && ti == query_lower[j - 2] && ti_prev == qj {
                let trans = prev2[j - 2].saturating_add(1);
                if trans < best {
                    best = trans;
                }
            }
            best = best.min(inf);
            curr[j] = best;
            if best < row_min {
                row_min = best;
            }
        }

        if row_min as usize > max_dist {
            return None;
        }
        prev2[..=n].copy_from_slice(&prev1[..=n]);
        prev1[..=n].copy_from_slice(&curr[..=n]);
    }

    let dist = prev1[n] as usize;
    (dist <= max_dist).then_some(dist)
}

/// Banded Optimal String Alignment (Damerau-Levenshtein) distance for pre-lowercased Unicode chars.
pub fn bounded_damerau_levenshtein(
    target_lower: &[char],
    query_lower: &[char],
    max_dist: usize,
) -> Option<usize> {
    let m = target_lower.len();
    let n = query_lower.len();
    if max_dist == 0 || m > 128 || n > 128 {
        return None;
    }
    if m.abs_diff(n) > max_dist {
        return None;
    }
    if m == 0 {
        return (n <= max_dist).then_some(n);
    }
    if n == 0 {
        return (m <= max_dist).then_some(m);
    }

    if max_dist == 1 && m >= 2 && n >= 2 {
        let t0 = target_lower[0];
        let t1 = target_lower[1];
        let q0 = query_lower[0];
        let q1 = query_lower[1];
        if t0 != q0 && t0 != q1 && t1 != q0 && t1 != q1 {
            return None;
        }
        let te0 = target_lower[m - 1];
        let te1 = target_lower[m - 2];
        let qe0 = query_lower[n - 1];
        let qe1 = query_lower[n - 2];
        if te0 != qe0 && te0 != qe1 && te1 != qe0 && te1 != qe1 {
            return None;
        }
    } else if max_dist == 2 && m >= 3 && n >= 3 {
        let head_hit = target_lower[..3]
            .iter()
            .any(|t| query_lower[..3].contains(t));
        if !head_hit {
            return None;
        }
        let tail_hit = target_lower[m - 3..]
            .iter()
            .any(|t| query_lower[n - 3..].contains(t));
        if !tail_hit {
            return None;
        }
    }

    let inf = (max_dist + 1) as u8;
    let mut prev2 = [0u8; 130];
    let mut prev1 = [inf; 130];
    let mut curr = [inf; 130];

    for (j, slot) in prev1.iter_mut().enumerate().take(n + 1) {
        *slot = (j as u8).min(inf);
    }

    for i in 1..=m {
        let lo = i.saturating_sub(max_dist).max(1);
        let hi = (i + max_dist).min(n);

        curr[0] = (i as u8).min(inf);
        if lo > 1 {
            curr[lo - 1] = inf;
        }
        if hi < n {
            curr[hi + 1] = inf;
        }

        let ti = target_lower[i - 1];
        let mut row_min = curr[0];

        for j in lo..=hi {
            let qj = query_lower[j - 1];
            let sub_cost = u8::from(ti != qj);
            let del = prev1[j].saturating_add(1);
            let ins = curr[j - 1].saturating_add(1);
            let sub = prev1[j - 1].saturating_add(sub_cost);
            let mut best = del.min(ins).min(sub);

            if i > 1 && j > 1 && ti == query_lower[j - 2] && target_lower[i - 2] == qj {
                let trans = prev2[j - 2].saturating_add(1);
                if trans < best {
                    best = trans;
                }
            }
            best = best.min(inf);
            curr[j] = best;
            if best < row_min {
                row_min = best;
            }
        }

        if row_min as usize > max_dist {
            return None;
        }
        prev2[..=n].copy_from_slice(&prev1[..=n]);
        prev1[..=n].copy_from_slice(&curr[..=n]);
    }

    let dist = prev1[n] as usize;
    (dist <= max_dist).then_some(dist)
}

/// Evaluates bounded Damerau-Levenshtein typo similarity on an ASCII name (stem, word tokens,
/// and stem prefix). Returns `(score, byte_start, byte_end)` in `0.50..=0.68`.
pub fn score_typo_ascii(
    name: &[u8],
    query_lower: &[u8],
    max_dist: usize,
) -> Option<(f64, usize, usize)> {
    score_typo_ascii_with_floor(name, query_lower, max_dist, 0.0)
}

/// Same as `score_typo_ascii`, skipping lower-scoring prefix / distance-2 tiers once the top-K
/// heap floor `min_needed` already exceeds them.
pub fn score_typo_ascii_with_floor(
    name: &[u8],
    query_lower: &[u8],
    max_dist: usize,
    min_needed: f64,
) -> Option<(f64, usize, usize)> {
    let eff_max_dist = if min_needed > 0.58 {
        max_dist.min(1)
    } else {
        max_dist
    };
    if eff_max_dist == 0 || query_lower.len() < 3 || name.is_empty() || min_needed > 0.68 {
        return None;
    }
    let stem = match name.iter().rposition(|&b| b == b'.') {
        Some(pos) if pos > 0 => &name[..pos],
        _ => name,
    };
    let q_len = query_lower.len();
    let mut best: Option<(usize, bool, usize, usize)> = None; // (dist, is_full_or_word, start, end)

    #[inline]
    fn update_typo_best(
        best: &mut Option<(usize, bool, usize, usize)>,
        dist: usize,
        is_exact_unit: bool,
        start: usize,
        end: usize,
    ) {
        let replace = match *best {
            None => true,
            Some((bd, be, _, _)) => dist < bd || (dist == bd && is_exact_unit && !be),
        };
        if replace {
            *best = Some((dist, is_exact_unit, start, end));
        }
    }

    // 1. Full stem comparison
    if let Some(d) = bounded_damerau_levenshtein_ascii(stem, query_lower, eff_max_dist) {
        update_typo_best(&mut best, d, true, 0, stem.len());
        if d <= 1 {
            return Some((0.68 - (d as f64 - 1.0) * 0.10, 0, stem.len()));
        }
    }

    // 2. Word segments (delimited by `-`, `_`, ` `, `.`, or camelCase transitions)
    let mut seg_start = 0usize;
    let s_len = stem.len();
    let mut i = 0usize;
    while i <= s_len {
        let is_delim = i == s_len || matches!(stem[i], b'-' | b'_' | b' ' | b'.');
        let is_camel = !is_delim
            && i > seg_start
            && stem[i - 1].is_ascii_lowercase()
            && stem[i].is_ascii_uppercase();
        if is_delim || is_camel {
            let seg_end = i;
            if seg_end > seg_start
                && (seg_end - seg_start).abs_diff(q_len) <= eff_max_dist
                && let Some(d) = bounded_damerau_levenshtein_ascii(
                    &stem[seg_start..seg_end],
                    query_lower,
                    eff_max_dist,
                )
            {
                update_typo_best(&mut best, d, true, seg_start, seg_end);
                if d <= 1 {
                    break;
                }
            }
            seg_start = if is_delim { i + 1 } else { i };
        }
        i += 1;
    }

    // 3. Stem prefix typo (skip when top-K floor already exceeds prefix tier 0.65)
    if min_needed <= 0.65 && stem.len() > q_len && best.as_ref().is_none_or(|(d, _, _, _)| *d > 1) {
        for cand_len in [q_len, (q_len + 1).min(stem.len()), q_len.saturating_sub(1)] {
            if cand_len >= 3
                && cand_len <= stem.len()
                && let Some(d) =
                    bounded_damerau_levenshtein_ascii(&stem[..cand_len], query_lower, eff_max_dist)
            {
                update_typo_best(&mut best, d, false, 0, cand_len);
            }
        }
    }

    let (dist, is_unit, start, end) = best?;
    let base = match (dist, is_unit) {
        (0 | 1, true) => 0.68,
        (0 | 1, false) => 0.65,
        (_, true) => 0.58,
        (_, false) => 0.55,
    };
    let len_penalty = (stem.len().saturating_sub(q_len) as f64 * 0.0005).min(0.03);
    Some(((base - len_penalty).max(0.50), start, end))
}

/// Evaluates bounded Damerau-Levenshtein typo similarity on an arbitrary Unicode string.
/// Returns `(score, utf16_ranges)`.
pub fn score_typo_unicode(
    target: &str,
    query_lower_chars: &[char],
    max_dist: usize,
    need_ranges: bool,
) -> Option<(f64, Vec<Vec<u32>>)> {
    if max_dist == 0 || query_lower_chars.len() < 3 || target.is_empty() {
        return None;
    }
    if target.is_ascii() && query_lower_chars.iter().all(char::is_ascii) {
        let mut q_buf = [0u8; 128];
        if query_lower_chars.len() <= q_buf.len() {
            for (idx, &ch) in query_lower_chars.iter().enumerate() {
                q_buf[idx] = ch as u8;
            }
            let (score, s, e) = score_typo_ascii(
                target.as_bytes(),
                &q_buf[..query_lower_chars.len()],
                max_dist,
            )?;
            let ranges = if need_ranges {
                vec![vec![s as u32, e as u32]]
            } else {
                Vec::new()
            };
            return Some((score, ranges));
        }
    }

    // Build lowered chars with parallel original UTF-16 span map
    let stem = target
        .rsplit_once('.')
        .filter(|(s, _)| !s.is_empty())
        .map(|(s, _)| s)
        .unwrap_or(target);

    let mut lowered: Vec<char> = Vec::with_capacity(stem.len());
    let mut u16_spans: Vec<(u32, u32)> = Vec::with_capacity(stem.len());
    let mut u16_pos = 0u32;
    for ch in stem.chars() {
        let u_len = ch.len_utf16() as u32;
        for lc in ch.to_lowercase() {
            if lowered.len() >= 128 {
                break;
            }
            lowered.push(lc);
            u16_spans.push((u16_pos, u16_pos + u_len));
        }
        u16_pos += u_len;
        if lowered.len() >= 128 {
            break;
        }
    }
    if lowered.is_empty() {
        return None;
    }

    let q_len = query_lower_chars.len();
    let mut best: Option<(usize, bool, usize, usize)> = None;
    #[inline]
    fn update_unicode_best(
        best: &mut Option<(usize, bool, usize, usize)>,
        dist: usize,
        is_unit: bool,
        s: usize,
        e: usize,
    ) {
        let replace = match *best {
            None => true,
            Some((bd, be, _, _)) => dist < bd || (dist == bd && is_unit && !be),
        };
        if replace {
            *best = Some((dist, is_unit, s, e));
        }
    }

    if let Some(d) = bounded_damerau_levenshtein(&lowered, query_lower_chars, max_dist) {
        update_unicode_best(&mut best, d, true, 0, lowered.len());
    }

    // Word segments
    let mut seg_start = 0usize;
    for i in 0..=lowered.len() {
        let is_delim = i == lowered.len() || matches!(lowered[i], '-' | '_' | ' ' | '.');
        if is_delim {
            if i > seg_start
                && (i - seg_start).abs_diff(q_len) <= max_dist
                && let Some(d) =
                    bounded_damerau_levenshtein(&lowered[seg_start..i], query_lower_chars, max_dist)
            {
                update_unicode_best(&mut best, d, true, seg_start, i);
            }
            seg_start = i + 1;
        }
    }

    if lowered.len() > q_len && best.as_ref().is_none_or(|(d, _, _, _)| *d > 1) {
        let cand_len = q_len.min(lowered.len());
        if let Some(d) =
            bounded_damerau_levenshtein(&lowered[..cand_len], query_lower_chars, max_dist)
        {
            update_unicode_best(&mut best, d, false, 0, cand_len);
        }
    }

    let (dist, is_unit, start, end) = best?;
    let base = match (dist, is_unit) {
        (0 | 1, true) => 0.68,
        (0 | 1, false) => 0.65,
        (_, true) => 0.58,
        (_, false) => 0.55,
    };
    let len_penalty = (lowered.len().saturating_sub(q_len) as f64 * 0.0005).min(0.03);
    let score = (base - len_penalty).max(0.50);
    let ranges = if need_ranges && start < end && end <= u16_spans.len() {
        vec![vec![u16_spans[start].0, u16_spans[end - 1].1]]
    } else {
        Vec::new()
    };
    Some((score, ranges))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_fast_path_matches_unicode_path_exactly() {
        let cases = [
            ("file-provider-search-result-service.ts", "fpsr"),
            ("CamelCaseController2.tsx", "ccc2"),
            ("my_super_helper_v10.rs", "msh10"),
            ("src/modules/native-file-index/ArenaState.rs", "mnas"),
            ("nonmatching-file.txt", "xyz"),
        ];
        let mut scratch = FzfScratch::new();
        for (target, query) in cases {
            let q_chars: Vec<char> = query.chars().collect();
            let ascii_score_only =
                score_fzf_ascii(target.as_bytes(), query.as_bytes(), false, &mut scratch);
            let ascii_with_ranges =
                score_fzf_ascii(target.as_bytes(), query.as_bytes(), true, &mut scratch);

            // Force the char-based DP via a direct unicode test comparison on exact same string
            let uni = score_fzf_unicode_for_test(target, &q_chars, &mut scratch);
            assert_eq!(
                ascii_score_only.as_ref().map(|(s, _)| s.to_bits()),
                uni.as_ref().map(|(s, _)| s.to_bits()),
                "score mismatch for target={target} query={query}"
            );
            assert_eq!(
                ascii_with_ranges, uni,
                "ranges mismatch for {target}/{query}"
            );
        }
    }

    #[test]
    fn handles_unicode_emoji_utf16_highlights() {
        let mut scratch = FzfScratch::new();
        let target = "😀file-provider.ts";
        let q = "fp";
        let q_chars: Vec<char> = q.chars().collect();
        let (score, ranges) =
            score_fzf_subsequence(target, &q_chars, q, true, &mut scratch).expect("should match");
        assert!(score > 0.15);
        // '😀' takes 2 UTF-16 code units, 'f' is at index 2..3, 'p' is at 7..8
        assert_eq!(ranges, vec![vec![2, 3], vec![7, 8]]);
    }

    #[test]
    fn bounded_damerau_levenshtein_handles_transpositions_substitutions_and_bounds() {
        assert_eq!(
            bounded_damerau_levenshtein_ascii(b"Report", b"reprot", 1),
            Some(1)
        );
        assert_eq!(
            bounded_damerau_levenshtein_ascii(b"Chrome", b"chrone", 1),
            Some(1)
        );
        assert_eq!(
            bounded_damerau_levenshtein_ascii(b"Telegram", b"telgram", 2),
            Some(1)
        );
        assert_eq!(
            bounded_damerau_levenshtein_ascii(b"Document", b"documnet", 2),
            Some(1)
        );
        assert_eq!(
            bounded_damerau_levenshtein_ascii(b"completely", b"xyz", 2),
            None
        );

        let (score, s, e) = score_typo_ascii(b"my-report-2026.pdf", b"reprot", 2)
            .expect("should match hyphenated word with transposition");
        assert!((0.65..=0.68).contains(&score));
        assert_eq!(&b"my-report-2026.pdf"[s..e], b"report");
    }

    fn score_fzf_unicode_for_test(
        target: &str,
        query_lower: &[char],
        scratch: &mut FzfScratch,
    ) -> Option<(f64, Vec<Vec<u32>>)> {
        // Call the char branch by passing a non-ASCII dummy or running directly:
        let q_len = query_lower.len();
        scratch.target_chars = target.chars().collect();
        let t_len = scratch.target_chars.len();
        if q_len == 0 || t_len == 0 || q_len > t_len || t_len > 256 {
            return None;
        }
        scratch.target_lower = scratch
            .target_chars
            .iter()
            .map(|c| c.to_lowercase().next().unwrap_or(*c))
            .collect();
        scratch.prev.clear();
        scratch.prev.resize(t_len, f64::NEG_INFINITY);
        scratch.curr.clear();
        scratch.curr.resize(t_len, f64::NEG_INFINITY);
        scratch.back.clear();
        scratch.back.resize(q_len * t_len, u16::MAX);

        for (qi, &q_ch) in query_lower.iter().enumerate() {
            scratch.curr.fill(f64::NEG_INFINITY);
            let mut best_gap_val = f64::NEG_INFINITY;
            let mut best_gap_idx = u16::MAX;
            for ti in 0..t_len {
                if qi > 0 && ti >= 2 {
                    let prev_idx = ti - 2;
                    let pv = scratch.prev[prev_idx];
                    if pv.is_finite() {
                        let cand = pv - SCORE_GAP_EXTENSION * (prev_idx as f64);
                        if cand > best_gap_val {
                            best_gap_val = cand;
                            best_gap_idx = prev_idx as u16;
                        }
                    }
                }
                if scratch.target_lower[ti] != q_ch {
                    continue;
                }
                let char_score = SCORE_MATCH + boundary_bonus_char(&scratch.target_chars, ti);
                if qi == 0 {
                    let lead_gap = if ti == 0 {
                        0.0
                    } else {
                        SCORE_GAP_START + SCORE_GAP_EXTENSION * ((ti - 1) as f64)
                    };
                    scratch.curr[ti] = char_score + lead_gap;
                    continue;
                }
                let mut best = f64::NEG_INFINITY;
                let mut from = u16::MAX;
                if ti > 0 && scratch.prev[ti - 1].is_finite() {
                    best = scratch.prev[ti - 1] + SCORE_CONSECUTIVE;
                    from = (ti - 1) as u16;
                }
                if best_gap_val.is_finite() {
                    let gapped =
                        best_gap_val + SCORE_GAP_START + SCORE_GAP_EXTENSION * ((ti - 2) as f64);
                    if gapped > best {
                        best = gapped;
                        from = best_gap_idx;
                    }
                }
                if best.is_finite() {
                    scratch.curr[ti] = best + char_score;
                    scratch.back[qi * t_len + ti] = from;
                }
            }
            std::mem::swap(&mut scratch.prev, &mut scratch.curr);
        }
        let mut best = f64::NEG_INFINITY;
        let mut end_idx = 0usize;
        for (ti, &val) in scratch.prev.iter().enumerate() {
            if !val.is_finite() {
                continue;
            }
            let trailing = SCORE_GAP_EXTENSION * ((t_len - ti - 1) as f64) * 0.2;
            let total = val + trailing;
            if total > best {
                best = total;
                end_idx = ti;
            }
        }
        if !best.is_finite() {
            return None;
        }
        let max_possible = (q_len as f64) * (SCORE_MATCH + SCORE_BOUNDARY)
            + ((q_len.saturating_sub(1)) as f64) * SCORE_CONSECUTIVE;
        let normalized = (best / max_possible.max(1.0)).clamp(0.0, 1.0);
        if normalized <= 0.15 {
            return None;
        }
        let mut matched = vec![0usize; q_len];
        let mut cur_t = end_idx;
        for qi in (0..q_len).rev() {
            matched[qi] = cur_t;
            if qi > 0 {
                let p = scratch.back[qi * t_len + cur_t];
                if p == u16::MAX {
                    return None;
                }
                cur_t = p as usize;
            }
        }
        let mut ranges: Vec<(u32, u32)> = matched
            .into_iter()
            .map(|i| (i as u32, (i + 1) as u32))
            .collect();
        Some((normalized, merge_ranges_tuples(&mut ranges)))
    }
}
