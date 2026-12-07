use crate::models::{LyricLine, LyricWord, LyricsPayload, LyricsQuery};
use lru::LruCache;
use reqwest::{Client, Url};
use serde::Deserialize;
use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex as AsyncMutex, Notify};

const LRCLIB_GET_URL: &str = "https://lrclib.net/api/get";
const LRCLIB_SEARCH_URL: &str = "https://lrclib.net/api/search";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);
const HIT_TTL: Duration = Duration::from_secs(2 * 60 * 60);
const MISS_TTL: Duration = Duration::from_secs(3 * 60);
const CACHE_CAPACITY: usize = 64;

const NOISE_BRACKET_KEYWORDS: &[&str] = &[
    "official",
    "music video",
    "lyric",
    "m/v",
    "mv",
    "visualizer",
    "audio",
    "video",
    "remaster",
    "live",
    "karaoke",
    "vietsub",
    "4k",
    "hd",
    "prod.",
    "prod ",
    "feat.",
    "feat ",
    "ft.",
    "ft ",
];

#[derive(Debug, Clone)]
struct CachedLyrics {
    fetched_at: Instant,
    ttl: Duration,
    payload: LyricsPayload,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibTrack {
    track_name: Option<String>,
    artist_name: Option<String>,
    duration: Option<f64>,
    instrumental: Option<bool>,
    plain_lyrics: Option<String>,
    synced_lyrics: Option<String>,
}

pub fn build_track_key(title: &str, artist: &str) -> String {
    format!(
        "{}|{}",
        title.trim().to_lowercase(),
        artist.trim().to_lowercase()
    )
}

fn normalize_match_token(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn strip_noisy_brackets(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let open = chars[i];
        let close = match open {
            '(' => Some(')'),
            '[' => Some(']'),
            '【' => Some('】'),
            _ => None,
        };
        if let Some(closing) = close {
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == closing) {
                let inner: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                let lower = inner.to_lowercase();
                let is_noise = lower == "mv"
                    || lower == "m/v"
                    || lower == "hd"
                    || lower == "4k"
                    || NOISE_BRACKET_KEYWORDS.iter().any(|kw| lower.contains(kw));
                if is_noise {
                    i += rel_end + 2;
                    continue;
                }
            }
        }
        out.push(open);
        i += 1;
    }
    out
}

fn clean_artist_name(raw_artist: &str) -> String {
    let mut s = raw_artist.trim().to_string();
    for suffix in [
        " - Topic",
        " - topic",
        " Official",
        " official",
        " VEVO",
        " vevo",
    ] {
        if let Some(stripped) = s.strip_suffix(suffix) {
            let trimmed = stripped.trim();
            if !trimmed.is_empty() {
                s = trimmed.to_string();
            }
        }
    }
    if let Some((primary, _)) = s.split_once(',') {
        let p = primary.trim();
        if p.chars().count() >= 2 {
            return p.to_string();
        }
    }
    s
}

/// Cleans streaming/video noise from track metadata and extracts an optional `(left, right)`
/// split when `title` embeds `"Artist - Song"` (common in YouTube / SoundCloud SMTC sessions).
pub fn clean_track_metadata(
    raw_title: &str,
    raw_artist: &str,
) -> (String, String, Option<(String, String)>) {
    let base_no_pipe = raw_title.split('|').next().unwrap_or(raw_title).trim();
    let stripped = strip_noisy_brackets(base_no_pipe);
    let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean_title = if collapsed.is_empty() {
        raw_title.trim().to_string()
    } else {
        collapsed
    };
    let clean_artist = clean_artist_name(raw_artist);

    let split_pair = clean_title.split_once(" - ").and_then(|(left, right)| {
        let l = left.trim();
        let r = right.trim();
        let r_lower = r.to_lowercase();
        let is_remaster_tail = r_lower.contains("remaster")
            || r_lower.contains("official")
            || r_lower.contains("lyric")
            || r_lower.contains("live")
            || r_lower == "mv";
        if is_remaster_tail {
            None
        } else if !l.is_empty() && !r.is_empty() {
            Some((l.to_string(), r.to_string()))
        } else {
            None
        }
    });

    let final_title = if let Some((left, right)) = &split_pair {
        // Strip trailing "- Remastered ..." if it wasn't caught above
        let norm_artist = normalize_match_token(&clean_artist);
        if !norm_artist.is_empty() && normalize_match_token(left) == norm_artist {
            right.clone()
        } else {
            clean_title
        }
    } else if let Some((head, tail)) = clean_title.split_once(" - ") {
        let tail_lower = tail.to_lowercase();
        if tail_lower.contains("remaster")
            || tail_lower.contains("official")
            || tail_lower.contains("lyric")
        {
            head.trim().to_string()
        } else {
            clean_title
        }
    } else {
        clean_title
    };

    (final_title, clean_artist, split_pair)
}

fn normalize_spaces(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn round_adjusted_time(raw_sec: f64, offset_sec: f64) -> f64 {
    let adjusted = (raw_sec - offset_sec).max(0.0);
    (adjusted * 100.0).round() / 100.0
}

fn strip_inline_word_tags(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '<' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '>') {
                let inner: String = chars[i + 1..i + 1 + end].iter().collect();
                if parse_time_tag(&inner).is_some()
                    || (!inner.is_empty()
                        && inner
                            .chars()
                            .all(|c| c.is_ascii_digit() || c == ':' || c == '.'))
                {
                    i += end + 2;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    normalize_spaces(&out)
}

fn parse_inline_word_segments(text: &str, base_ts: f64) -> Option<Vec<(f64, String)>> {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    let mut saw_inline_tag = false;
    let mut current_ts: Option<f64> = None;
    let mut current_buf = String::new();
    let mut leading_text: Option<String> = None;
    let mut segments: Vec<(f64, String)> = Vec::new();

    while i < chars.len() {
        if chars[i] == '<' {
            if let Some(end) = chars[i + 1..].iter().position(|&c| c == '>') {
                let inner: String = chars[i + 1..i + 1 + end].iter().collect();
                if let Some(tag_ts) = parse_time_tag(&inner) {
                    let norm = normalize_spaces(&current_buf);
                    if !norm.is_empty() {
                        if let Some(active_ts) = current_ts {
                            segments.push((active_ts, norm));
                        } else {
                            leading_text = Some(norm);
                        }
                    }
                    current_buf.clear();
                    saw_inline_tag = true;
                    current_ts = Some(tag_ts);
                    i += end + 2;
                    continue;
                } else if !inner.is_empty()
                    && inner
                        .chars()
                        .all(|c| c.is_ascii_digit() || c == ':' || c == '.')
                {
                    i += end + 2;
                    continue;
                }
            }
        }
        current_buf.push(chars[i]);
        i += 1;
    }

    if !saw_inline_tag {
        return None;
    }

    if let Some(lead) = leading_text {
        segments.insert(0, (base_ts, lead));
    }

    let trailing_norm = normalize_spaces(&current_buf);
    if !trailing_norm.is_empty() {
        if let Some(active_ts) = current_ts {
            segments.push((active_ts, trailing_norm));
        }
    }

    if segments.len() >= 2 {
        Some(segments)
    } else {
        None
    }
}

fn parse_time_tag(tag: &str) -> Option<f64> {
    let (min_str, rest) = tag.split_once(':')?;
    let mins: f64 = min_str.trim().parse().ok()?;
    if !mins.is_finite() || mins < 0.0 {
        return None;
    }
    let secs: f64 = if let Some((s_part, frac_part)) = rest.split_once(['.', ':']) {
        let whole: f64 = s_part.trim().parse().ok()?;
        let digits = frac_part.trim();
        if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let frac_val: f64 = digits.parse().ok()?;
        let scale = 10_f64.powi(digits.len() as i32);
        whole + frac_val / scale
    } else {
        rest.trim().parse().ok()?
    };
    if !secs.is_finite() || secs < 0.0 {
        return None;
    }
    Some(mins * 60.0 + secs)
}

/// Parses standard & enhanced `.lrc` text into sorted timestamped [`LyricLine`] entries.
pub fn parse_lrc(raw_lrc: &str) -> Vec<LyricLine> {
    let mut offset_sec = 0.0_f64;
    let mut parsed: Vec<LyricLine> = Vec::new();
    let mut blank_timestamps: Vec<f64> = Vec::new();

    for raw_line in raw_lrc.lines() {
        let mut rest = raw_line.trim();
        if rest.is_empty() {
            continue;
        }

        if let Some(inner) = rest
            .strip_prefix("[offset:")
            .and_then(|s| s.strip_suffix(']'))
        {
            if let Ok(ms) = inner.trim().parse::<f64>() {
                if ms.is_finite() {
                    offset_sec = ms / 1000.0;
                }
            }
            continue;
        }

        let mut timestamps: Vec<f64> = Vec::new();
        while let Some(after_open) = rest.strip_prefix('[') {
            let Some(close_idx) = after_open.find(']') else {
                break;
            };
            let tag = &after_open[..close_idx];
            if let Some(ts) = parse_time_tag(tag) {
                timestamps.push(ts);
                rest = &after_open[close_idx + 1..];
            } else {
                break;
            }
        }

        if timestamps.is_empty() {
            continue;
        }

        let cleaned_text = strip_inline_word_tags(rest);
        if cleaned_text.is_empty() {
            for ts in timestamps {
                blank_timestamps.push(round_adjusted_time(ts, offset_sec));
            }
            continue;
        }

        let base_ts = timestamps[0];
        let raw_word_segments = parse_inline_word_segments(rest, base_ts);

        for ts in timestamps {
            let shift_sec = ts - base_ts;
            let words = raw_word_segments.as_ref().map(|segs| {
                segs.iter()
                    .map(|(w_ts, w_text)| LyricWord {
                        time_sec: round_adjusted_time(*w_ts + shift_sec, offset_sec),
                        text: w_text.clone(),
                    })
                    .collect()
            });
            parsed.push(LyricLine {
                time_sec: round_adjusted_time(ts, offset_sec),
                end_time_sec: None,
                text: cleaned_text.clone(),
                words,
            });
        }
    }

    parsed.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));
    parsed.dedup_by(|a, b| {
        let is_dup = (a.time_sec - b.time_sec).abs() < 0.02 && a.text == b.text;
        if is_dup && b.words.is_none() && a.words.is_some() {
            b.words = a.words.take();
        }
        is_dup
    });

    blank_timestamps.sort_by(f64::total_cmp);
    blank_timestamps.dedup_by(|a, b| (*a - *b).abs() < 0.005);

    let vocal_times: Vec<f64> = parsed.iter().map(|l| l.time_sec).collect();
    for (i, line) in parsed.iter_mut().enumerate() {
        let t = line.time_sec;
        let next_vocal = vocal_times[i + 1..].iter().copied().find(|&ts| ts > t);
        let blank_idx = blank_timestamps.partition_point(|&ts| ts <= t);
        let next_blank = blank_timestamps.get(blank_idx).copied();

        line.end_time_sec = match (next_vocal, next_blank) {
            (Some(v), Some(b)) => Some(v.min(b)),
            (Some(v), None) => Some(v),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
    }

    parsed
}

fn parse_plain_fallback(plain: &str, duration_sec: f64) -> Vec<LyricLine> {
    let lines: Vec<String> = plain
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToString::to_string)
        .collect();
    if lines.is_empty() {
        return Vec::new();
    }
    let total = if duration_sec.is_finite() && duration_sec > 12.0 {
        (duration_sec - 4.0).max(8.0)
    } else {
        (lines.len() as f64) * 3.5
    };
    let count = lines.len();
    lines
        .into_iter()
        .enumerate()
        .map(|(idx, text)| {
            let frac = (idx as f64) / (count.max(1) as f64);
            LyricLine {
                time_sec: ((frac * total) * 100.0).round() / 100.0,
                end_time_sec: None,
                text,
                words: None,
            }
        })
        .collect()
}

fn track_to_payload(
    track_key: &str,
    item: &LrcLibTrack,
    fallback_duration: f64,
) -> Option<LyricsPayload> {
    if item.instrumental == Some(true) {
        return Some(LyricsPayload {
            track_key: track_key.to_string(),
            synced: true,
            instrumental: true,
            lines: Vec::new(),
        });
    }
    if let Some(synced) = item.synced_lyrics.as_deref() {
        let lines = parse_lrc(synced);
        if !lines.is_empty() {
            return Some(LyricsPayload {
                track_key: track_key.to_string(),
                synced: true,
                instrumental: false,
                lines,
            });
        }
    }
    if let Some(plain) = item.plain_lyrics.as_deref() {
        let dur = item.duration.unwrap_or(fallback_duration);
        let lines = parse_plain_fallback(plain, dur);
        if !lines.is_empty() {
            return Some(LyricsPayload {
                track_key: track_key.to_string(),
                synced: false,
                instrumental: false,
                lines,
            });
        }
    }
    None
}

fn score_candidate(
    cand: &LrcLibTrack,
    norm_title: &str,
    norm_artist: &str,
    target_duration: f64,
) -> i32 {
    let mut score = 0;
    let has_synced = cand
        .synced_lyrics
        .as_deref()
        .is_some_and(|s| !parse_lrc(s).is_empty());
    let has_plain = cand
        .plain_lyrics
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());

    if has_synced {
        score += 120;
    } else if has_plain {
        score += 35;
    } else if cand.instrumental == Some(true) {
        score += 15;
    } else {
        return -1000;
    }

    let c_title = cand
        .track_name
        .as_deref()
        .map(normalize_match_token)
        .unwrap_or_default();
    let c_artist = cand
        .artist_name
        .as_deref()
        .map(normalize_match_token)
        .unwrap_or_default();

    if !norm_title.is_empty() && !c_title.is_empty() {
        if c_title == norm_title {
            score += 55;
        } else if c_title.contains(norm_title) || norm_title.contains(&c_title) {
            score += 28;
        }
    }
    if !norm_artist.is_empty() && !c_artist.is_empty() {
        if c_artist == norm_artist {
            score += 45;
        } else if c_artist.contains(norm_artist) || norm_artist.contains(&c_artist) {
            score += 24;
        }
    }

    if target_duration.is_finite() && target_duration > 10.0 {
        if let Some(d) = cand.duration.filter(|d| d.is_finite() && *d > 0.0) {
            let diff = (d - target_duration).abs();
            if diff <= 3.0 {
                score += 40;
            } else if diff <= 10.0 {
                score += 20;
            } else if diff > 45.0 {
                score -= 35;
            }
        }
    }

    score
}

pub struct LyricsService {
    client: Client,
    get_url: String,
    search_url: String,
    cache: Mutex<LruCache<String, CachedLyrics>>,
    inflight: AsyncMutex<HashMap<String, Arc<Notify>>>,
}

impl Default for LyricsService {
    fn default() -> Self {
        Self::new()
    }
}

impl LyricsService {
    pub fn new() -> Self {
        Self::with_endpoints(LRCLIB_GET_URL, LRCLIB_SEARCH_URL)
    }

    pub fn with_endpoints(get_url: impl Into<String>, search_url: impl Into<String>) -> Self {
        let client = Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .user_agent(
                "LiquidDesktopStudio/2.2.0 (https://github.com/hmintrun/make-desktop-better)",
            )
            .build()
            .unwrap_or_else(|_| Client::new());

        let cap = NonZeroUsize::new(CACHE_CAPACITY).unwrap_or(NonZeroUsize::MIN);
        Self {
            client,
            get_url: get_url.into(),
            search_url: search_url.into(),
            cache: Mutex::new(LruCache::new(cap)),
            inflight: AsyncMutex::new(HashMap::new()),
        }
    }

    fn read_cached(&self, key: &str) -> Option<LyricsPayload> {
        let mut guard = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.get(key) {
            if entry.fetched_at.elapsed() <= entry.ttl {
                return Some(entry.payload.clone());
            }
        }
        guard.pop(key);
        None
    }

    fn store_cached(&self, key: String, payload: LyricsPayload) {
        let ttl = if !payload.lines.is_empty() || payload.instrumental {
            HIT_TTL
        } else {
            MISS_TTL
        };
        let mut guard = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        guard.put(
            key,
            CachedLyrics {
                fetched_at: Instant::now(),
                ttl,
                payload,
            },
        );
    }

    pub async fn get_lyrics(&self, query: &LyricsQuery) -> LyricsPayload {
        let raw_title = query.title.trim();
        if raw_title.is_empty() {
            return LyricsPayload::default();
        }
        let track_key = build_track_key(raw_title, &query.artist);
        if let Some(cached) = self.read_cached(&track_key) {
            return cached;
        }

        // Coalesce simultaneous requests from DesktopView + IslandView for the same song
        let notify_or_owner = {
            let mut map = self.inflight.lock().await;
            if let Some(existing) = map.get(&track_key) {
                Err(Arc::clone(existing))
            } else {
                let notify = Arc::new(Notify::new());
                map.insert(track_key.clone(), Arc::clone(&notify));
                Ok(notify)
            }
        };

        let owner_notify = match notify_or_owner {
            Err(waiter) => {
                let notified = waiter.notified();
                if let Some(cached) = self.read_cached(&track_key) {
                    return cached;
                }
                notified.await;
                if let Some(cached) = self.read_cached(&track_key) {
                    return cached;
                }
                return LyricsPayload {
                    track_key,
                    ..LyricsPayload::default()
                };
            }
            Ok(notify) => notify,
        };

        let fetched = self.fetch_from_lrclib(&track_key, query).await;
        self.store_cached(track_key.clone(), fetched.clone());

        {
            let mut map = self.inflight.lock().await;
            map.remove(&track_key);
        }
        owner_notify.notify_waiters();

        fetched
    }

    async fn fetch_from_lrclib(&self, track_key: &str, query: &LyricsQuery) -> LyricsPayload {
        let (clean_title, clean_artist, split_pair) =
            clean_track_metadata(&query.title, &query.artist);

        // 1. Try exact /api/get when artist & duration are known
        if !clean_artist.is_empty() && query.duration_sec.is_finite() && query.duration_sec >= 15.0
        {
            if let Ok(mut url) = Url::parse(&self.get_url) {
                {
                    let mut qp = url.query_pairs_mut();
                    qp.append_pair("track_name", &clean_title);
                    qp.append_pair("artist_name", &clean_artist);
                    if !query.album.trim().is_empty() {
                        qp.append_pair("album_name", query.album.trim());
                    }
                    qp.append_pair("duration", &(query.duration_sec.round() as i64).to_string());
                }
                if let Ok(resp) = self.client.get(url).send().await {
                    if resp.status().is_success() {
                        if let Ok(item) = resp.json::<LrcLibTrack>().await {
                            if let Some(payload) =
                                track_to_payload(track_key, &item, query.duration_sec)
                            {
                                if payload.synced {
                                    return payload;
                                }
                            }
                        }
                    }
                }
            }
        }

        // 2. Search /api/search with structured & free-text fallbacks
        let mut search_attempts: Vec<Vec<(&str, String)>> = Vec::new();
        if !clean_artist.is_empty() {
            search_attempts.push(vec![
                ("track_name", clean_title.clone()),
                ("artist_name", clean_artist.clone()),
            ]);
            search_attempts.push(vec![("q", format!("{clean_title} {clean_artist}"))]);
        } else {
            search_attempts.push(vec![("q", clean_title.clone())]);
        }

        if let Some((left, right)) = split_pair {
            search_attempts.push(vec![
                ("track_name", right.clone()),
                ("artist_name", left.clone()),
            ]);
            search_attempts.push(vec![("q", format!("{left} {right}"))]);
        }

        let norm_title = normalize_match_token(&clean_title);
        let norm_artist = normalize_match_token(&clean_artist);

        for params in search_attempts {
            let Ok(mut url) = Url::parse(&self.search_url) else {
                continue;
            };
            {
                let mut qp = url.query_pairs_mut();
                for (k, v) in &params {
                    qp.append_pair(k, v);
                }
            }
            let Ok(resp) = self.client.get(url).send().await else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(items) = resp.json::<Vec<LrcLibTrack>>().await else {
                continue;
            };
            if let Some(best) = items
                .iter()
                .map(|c| {
                    (
                        score_candidate(c, &norm_title, &norm_artist, query.duration_sec),
                        c,
                    )
                })
                .filter(|(s, _)| *s > 0)
                .max_by_key(|(s, _)| *s)
                .and_then(|(_, best)| track_to_payload(track_key, best, query.duration_sec))
            {
                return best;
            }
        }

        LyricsPayload {
            track_key: track_key.to_string(),
            synced: false,
            instrumental: false,
            lines: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_multi_tag_offset_and_enhanced_lrc_cleanly() {
        let raw = "\
[ar:Sơn Tùng M-TP]
[ti:Nơi Này Có Anh]
[offset:500]
[00:21.26] <00:21.26>Em <00:21.50>là ai từ đâu bước đến
[00:26.31][01:12.00] Ngọt ngào trong sương
[00:31.050] Con tim anh yếu mềm
";
        let lines = parse_lrc(raw);
        assert_eq!(lines.len(), 4);
        assert_eq!(
            lines[0],
            LyricLine {
                time_sec: 20.76,
                end_time_sec: Some(25.81),
                text: "Em là ai từ đâu bước đến".to_string(),
                words: Some(vec![
                    LyricWord {
                        time_sec: 20.76,
                        text: "Em".to_string(),
                    },
                    LyricWord {
                        time_sec: 21.0,
                        text: "là ai từ đâu bước đến".to_string(),
                    },
                ]),
            }
        );
        assert_eq!(lines[1].time_sec, 25.81);
        assert_eq!(lines[1].end_time_sec, Some(30.55));
        assert_eq!(lines[1].words, None);
        assert_eq!(lines[2].time_sec, 30.55);
        assert_eq!(lines[2].end_time_sec, Some(71.5));
        assert_eq!(lines[3].time_sec, 71.5);
        assert_eq!(lines[3].end_time_sec, None);
        assert_eq!(lines[3].text, "Ngọt ngào trong sương");
    }

    #[test]
    fn parses_enhanced_lrc_word_timestamps_with_offset_accurately() {
        let raw = "\
[offset:250]
[00:21.26] <00:21.26>Em   <00:21.50>là <00:21.85>ai <00:22.40>
[00:24.00] <00:24.00>Single segment tag only
[00:28.00] Dẫn <00:28.45>lối <00:29.10>yêu thương
";
        let lines = parse_lrc(raw);
        assert_eq!(lines.len(), 3);

        assert_eq!(lines[0].time_sec, 21.01);
        assert_eq!(lines[0].text, "Em là ai");
        assert_eq!(
            lines[0].words,
            Some(vec![
                LyricWord {
                    time_sec: 21.01,
                    text: "Em".to_string(),
                },
                LyricWord {
                    time_sec: 21.25,
                    text: "là".to_string(),
                },
                LyricWord {
                    time_sec: 21.6,
                    text: "ai".to_string(),
                },
            ])
        );

        // Single inline tag (< 2 timed segments) falls back to line-level (words: None)
        assert_eq!(lines[1].time_sec, 23.75);
        assert_eq!(lines[1].text, "Single segment tag only");
        assert_eq!(lines[1].words, None);

        // Leading untagged word inherits line timestamp when followed by <mm:ss.xx> tags
        assert_eq!(lines[2].time_sec, 27.75);
        assert_eq!(lines[2].text, "Dẫn lối yêu thương");
        assert_eq!(
            lines[2].words,
            Some(vec![
                LyricWord {
                    time_sec: 27.75,
                    text: "Dẫn".to_string(),
                },
                LyricWord {
                    time_sec: 28.2,
                    text: "lối".to_string(),
                },
                LyricWord {
                    time_sec: 28.85,
                    text: "yêu thương".to_string(),
                },
            ])
        );
    }

    #[test]
    fn blank_lrc_break_lines_cap_preceding_vocal_end_time_sec() {
        let raw = "\
[00:20.00] Ngắm em thật lâu
[00:28.50] Con tim anh yếu mềm
[00:35.00]
[00:52.00] Cầm tay anh dựa vai anh
";
        let lines = parse_lrc(raw);
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].time_sec, 20.0);
        assert_eq!(lines[0].end_time_sec, Some(28.5));

        assert_eq!(lines[1].time_sec, 28.5);
        assert_eq!(lines[1].end_time_sec, Some(35.0));

        assert_eq!(lines[2].time_sec, 52.0);
        assert_eq!(lines[2].end_time_sec, None);
    }

    #[test]
    fn cleans_youtube_and_remaster_titles_accurately() {
        let (title, artist, pair) = clean_track_metadata(
            "Sơn Tùng M-TP - Nơi Này Có Anh (Official Music Video) [4K]",
            "Sơn Tùng M-TP Official",
        );
        assert_eq!(artist, "Sơn Tùng M-TP");
        assert_eq!(title, "Nơi Này Có Anh");
        assert_eq!(
            pair,
            Some(("Sơn Tùng M-TP".to_string(), "Nơi Này Có Anh".to_string()))
        );

        let (t2, a2, _) =
            clean_track_metadata("Bohemian Rhapsody - Remastered 2011", "Queen - Topic");
        assert_eq!(t2, "Bohemian Rhapsody");
        assert_eq!(a2, "Queen");
    }
}
