import { useEffect, useMemo, useState } from 'react';
import type { LyricLine, LyricWord, LyricsPayload, MediaState } from './types';
import { interpolateMediaPosition } from './formatters';

const MAX_CLIENT_LYRICS_CACHE = 24;
const clientLyricsCache = new Map<string, LyricsPayload>();
const inflightLyricsRequests = new Map<string, Promise<LyricsPayload>>();

function createDemoTimedLine(timeSec: number, endTimeSec: number, text: string): LyricLine {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2 || endTimeSec <= timeSec) {
    return { timeSec, endTimeSec, text };
  }
  const spanSec = Math.max(0.4, endTimeSec - timeSec - 0.18);
  const weights = tokens.map((tok) =>
    Math.max(1, tok.length + (/[,.!?…]$/.test(tok) ? 1.8 : 0.4)),
  );
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  let cursorWeight = 0;
  const words: LyricWord[] = tokens.map((tok, idx) => {
    const wTime =
      idx === 0
        ? timeSec
        : Math.round((timeSec + (cursorWeight / totalWeight) * spanSec) * 100) / 100;
    cursorWeight += weights[idx];
    return { timeSec: wTime, text: tok };
  });
  return { timeSec, endTimeSec, text, words };
}

const DEMO_LYRICS_BY_TITLE: Record<string, LyricLine[]> = {
  'anh chỉ muốn': [
    createDemoTimedLine(
      0,
      6.1,
      'Anh chỉ muốn lái xe đưa em đi dạo vòng quanh thành phố đêm nay',
    ),
    createDemoTimedLine(
      6.5,
      12.8,
      'Gió nhẹ mơn man qua làn tóc, chẳng cần bận tâm ngày mai',
    ),
    createDemoTimedLine(
      13.2,
      19.3,
      'Đèn đường vàng nghiêng bóng đôi mình giữa màn sương mờ',
    ),
    createDemoTimedLine(
      19.8,
      26.0,
      'Chỉ cần có em ngồi cạnh bên, mọi âu lo hóa thành thơ',
    ),
    createDemoTimedLine(26.5, 32.2, 'Đưa tay bắt lấy từng nhịp ngân vang dịu êm...'),
    createDemoTimedLine(
      44.0,
      50.4,
      'Phố khuya lấp lánh ánh đèn trôi qua khung gương nhỏ',
    ),
    createDemoTimedLine(
      51.0,
      57.4,
      'Nghe tiếng em cười khẽ hòa cùng làn gió tự do',
    ),
    createDemoTimedLine(
      58.0,
      64.5,
      'Chẳng vội vàng chi khi đêm vẫn còn dài phía trước',
    ),
    createDemoTimedLine(
      65.2,
      71.8,
      'Mỗi cung đường quen bỗng dịu dàng theo từng nhịp bước',
    ),
    createDemoTimedLine(
      72.4,
      79.0,
      'Anh chỉ muốn lái xe đưa em đi dạo vòng quanh thành phố đêm nay',
    ),
    createDemoTimedLine(
      79.6,
      86.0,
      'Gió nhẹ mơn man qua làn tóc, chẳng cần bận tâm ngày mai',
    ),
    createDemoTimedLine(
      86.6,
      93.0,
      'Chỉ cần có em ngồi cạnh bên, mọi âu lo hóa thành thơ',
    ),
    createDemoTimedLine(93.6, 100.2, 'Đưa tay bắt lấy từng nhịp ngân vang dịu êm...'),
  ],
  'nơi này có anh': [
    createDemoTimedLine(
      0,
      4.9,
      'Em là ai từ đâu bước đến nơi đây dịu dàng chân phương',
    ),
    createDemoTimedLine(
      5.2,
      10.1,
      'Em là ai tựa như ánh nắng ban mai ngọt ngào trong sương',
    ),
    createDemoTimedLine(10.4, 15.2, 'Ngắm em thật lâu, con tim anh yếu mềm'),
    createDemoTimedLine(15.6, 20.6, 'Đắm say từ phút đó, từng giây trôi yêu thêm'),
    createDemoTimedLine(
      21.0,
      26.8,
      'Cầm tay anh, dựa vai anh, kề bên anh nơi này có anh',
    ),
    createDemoTimedLine(
      36.5,
      42.0,
      'Khép đôi mi thật lâu, nguyện mãi bên cạnh nhau',
    ),
    createDemoTimedLine(
      42.5,
      48.6,
      'Cầm tay anh, dựa vai anh, kề bên anh nơi này có anh',
    ),
  ],
  'chuyện đôi ta': [
    createDemoTimedLine(
      0,
      5.4,
      'Tung tăng ngày nắng vương trên hàng cây xanh màu',
    ),
    createDemoTimedLine(
      5.8,
      11.2,
      'Ghi lại từng khoảnh khắc đôi ta còn bên nhau',
    ),
    createDemoTimedLine(
      11.6,
      17.3,
      'Dù thời gian trôi đi thật mau, kỷ niệm vẫn giữ nguyên vẹn đầu',
    ),
    createDemoTimedLine(17.8, 23.4, 'Nhẹ nhàng câu hát ngân lên giữa chiều thu êm...'),
    createDemoTimedLine(
      33.5,
      39.4,
      'Ghi lại từng khoảnh khắc đôi ta còn bên nhau',
    ),
    createDemoTimedLine(39.8, 45.8, 'Nhẹ nhàng câu hát ngân lên giữa chiều thu êm...'),
  ],
};

export function buildTrackKey(title?: string | null, artist?: string | null): string {
  const t = (title ?? '').trim().toLowerCase();
  const a = (artist ?? '').trim().toLowerCase();
  return t ? `${t}|${a}` : '';
}

function putClientCache(key: string, payload: LyricsPayload): void {
  if (clientLyricsCache.has(key)) {
    clientLyricsCache.delete(key);
  } else if (clientLyricsCache.size >= MAX_CLIENT_LYRICS_CACHE) {
    const oldest = clientLyricsCache.keys().next().value;
    if (oldest !== undefined) {
      clientLyricsCache.delete(oldest);
    }
  }
  clientLyricsCache.set(key, payload);
}

/**
 * Binary-searches sorted `LyricLine[]` (`O(log N)`) to return the active line index at `positionSec`,
 * or `-1` during instrumental intro before `lines[0]`.
 */
export function findActiveLyricIndex(
  lines: readonly LyricLine[],
  positionSec: number,
  leadSec = 0.14,
): number {
  if (lines.length === 0 || !Number.isFinite(positionSec)) {
    return -1;
  }
  const target = Math.max(0, positionSec + leadSec);
  if (target < lines[0].timeSec) {
    return -1;
  }
  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].timeSec <= target) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Computes Apple-Music-style normalized `[0, 1]` karaoke sweep progress for `lines[activeIndex]`.
 * Uses character-weighted word segments when enhanced `<mm:ss.xx>` `words` are available, or smooth
 * singing-window line interpolation otherwise.
 */
export function computeLyricLineProgress(
  lines: readonly LyricLine[],
  activeIndex: number,
  positionSec: number,
): number {
  if (
    activeIndex < 0 ||
    activeIndex >= lines.length ||
    !Number.isFinite(positionSec)
  ) {
    return 0;
  }

  const line = lines[activeIndex];
  const nextLine = lines[activeIndex + 1];
  const naturalWindowSec = Math.max(2.0, Math.min(7.5, line.text.length * 0.095));
  const naturalEndSec = line.timeSec + naturalWindowSec;

  if (line.words && line.words.length >= 2) {
    const words = line.words;
    if (positionSec <= words[0].timeSec) {
      return 0;
    }

    const weights: number[] = [];
    let cursor = 0;
    for (let i = 0; i < words.length; i++) {
      const wText = words[i].text;
      const matchIdx = wText.length > 0 ? line.text.indexOf(wText, cursor) : -1;
      if (matchIdx >= cursor) {
        let endCursor =
          i === words.length - 1 ? line.text.length : matchIdx + wText.length;
        while (endCursor < line.text.length && line.text[endCursor] === ' ') {
          endCursor++;
        }
        weights.push(Math.max(1, endCursor - cursor));
        cursor = endCursor;
      } else {
        weights.push(Math.max(1, wText.length + (i < words.length - 1 ? 1 : 0)));
      }
    }

    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    if (totalWeight <= 0) {
      return 0;
    }

    const lastWord = words[words.length - 1];
    const avgStepSec = Math.max(
      0.35,
      Math.min(2.0, (lastWord.timeSec - words[0].timeSec) / (words.length - 1) || 0.6),
    );
    const hasExplicitEnd =
      typeof line.endTimeSec === 'number' &&
      Number.isFinite(line.endTimeSec) &&
      line.endTimeSec > lastWord.timeSec &&
      (!nextLine || line.endTimeSec < nextLine.timeSec);
    const lastWordEndSec = hasExplicitEnd
      ? Math.min(line.endTimeSec!, Math.max(naturalEndSec, lastWord.timeSec + 4.5))
      : nextLine && Number.isFinite(nextLine.timeSec) && nextLine.timeSec > lastWord.timeSec
        ? Math.min(nextLine.timeSec, Math.max(naturalEndSec, lastWord.timeSec + 2.5))
        : lastWord.timeSec + avgStepSec;

    if (positionSec >= lastWordEndSec) {
      return 1;
    }

    let cumulativeWeight = 0;
    for (let k = 0; k < words.length; k++) {
      const startSec = words[k].timeSec;
      const endSec = k < words.length - 1 ? words[k + 1].timeSec : lastWordEndSec;
      const w = weights[k];

      if (positionSec < endSec || k === words.length - 1) {
        if (positionSec <= startSec) {
          return Math.min(1, Math.max(0, cumulativeWeight / totalWeight));
        }
        const segDuration = endSec - startSec;
        const segFrac =
          segDuration > 0
            ? Math.min(1, Math.max(0, (positionSec - startSec) / segDuration))
            : 1;
        return Math.min(1, Math.max(0, (cumulativeWeight + w * segFrac) / totalWeight));
      }
      cumulativeWeight += w;
    }

    return 1;
  }

  if (positionSec <= line.timeSec) {
    return 0;
  }
  const candidateEndSec =
    typeof line.endTimeSec === 'number' &&
    Number.isFinite(line.endTimeSec) &&
    line.endTimeSec > line.timeSec
      ? line.endTimeSec
      : nextLine && Number.isFinite(nextLine.timeSec) && nextLine.timeSec > line.timeSec
        ? nextLine.timeSec
        : naturalEndSec;
  const effectiveEndSec = Math.min(candidateEndSec, naturalEndSec);
  if (effectiveEndSec <= line.timeSec || positionSec >= effectiveEndSec) {
    return 1;
  }
  return Math.min(
    1,
    Math.max(0, (positionSec - line.timeSec) / (effectiveEndSec - line.timeSec)),
  );
}

function resolveMidSongInterludeWindow(
  line: LyricLine,
  nextLine: LyricLine | undefined,
): { startSec: number; endSec: number } | null {
  if (!nextLine || !Number.isFinite(nextLine.timeSec) || !Number.isFinite(line.timeSec)) {
    return null;
  }
  if (nextLine.timeSec - line.timeSec < 8.0) {
    return null;
  }
  const explicitPhraseEnd =
    typeof line.endTimeSec === 'number' &&
    Number.isFinite(line.endTimeSec) &&
    line.endTimeSec > line.timeSec &&
    line.endTimeSec < nextLine.timeSec
      ? line.endTimeSec
      : undefined;
  const phraseEndSec =
    explicitPhraseEnd ??
    Math.min(
      nextLine.timeSec - 2.0,
      line.timeSec + Math.max(2.5, line.text.length * 0.1),
    );
  const startSec = phraseEndSec + 0.8;
  const endSec = nextLine.timeSec - 0.35;
  if (startSec >= endSec) {
    return null;
  }
  return { startSec, endSec };
}

/**
 * Detects whether playback is currently inside an Apple-Music-style `• • •` instrumental interlude
 * (either a >=2s pre-vocal intro or a mid-song solo break of >=8s after the active vocal phrase ends).
 */
export function isInstrumentalInterlude(
  lines: readonly LyricLine[],
  activeIndex: number,
  positionSec: number,
): boolean {
  if (lines.length === 0 || !Number.isFinite(positionSec)) {
    return false;
  }
  if (activeIndex < 0) {
    return (
      activeIndex === -1 &&
      lines[0].timeSec >= 2.0 &&
      lines[0].timeSec - positionSec > 0.25
    );
  }
  if (activeIndex >= lines.length) {
    return false;
  }
  const nextLine = lines[activeIndex + 1];
  const window = resolveMidSongInterludeWindow(lines[activeIndex], nextLine);
  if (!window || !nextLine) {
    return false;
  }
  return positionSec > window.startSec && nextLine.timeSec - positionSec > 0.35;
}

/**
 * Fetches and caches synced `.lrc` lyrics for the active `MediaState` via Rust `get_lyrics`
 * (or built-in Vietnamese demo lyrics in browser preview mode).
 */
export function useTrackLyrics(
  media: MediaState | null,
  enabled = true,
): { payload: LyricsPayload | null; loading: boolean } {
  const title = media?.title?.trim() ?? '';
  const artist = media?.artist?.trim() ?? '';
  const album = media?.album?.trim() ?? '';
  const durationSec = media?.durationSec ?? 0;
  const hasTrack = Boolean(
    enabled &&
      media &&
      media.status !== 'Closed' &&
      !(media.status === 'Stopped' && !title) &&
      title.length > 0,
  );
  const trackKey = hasTrack ? buildTrackKey(title, artist) : '';

  const [state, setState] = useState<{
    key: string;
    payload: LyricsPayload | null;
    loading: boolean;
  }>(() => {
    if (!trackKey) return { key: '', payload: null, loading: false };
    const hit = clientLyricsCache.get(trackKey) ?? null;
    return { key: trackKey, payload: hit, loading: !hit };
  });

  useEffect(() => {
    if (!trackKey) {
      setState((prev) =>
        prev.key === '' && prev.payload === null && !prev.loading
          ? prev
          : { key: '', payload: null, loading: false },
      );
      return;
    }

    const cached = clientLyricsCache.get(trackKey);
    if (cached) {
      setState({ key: trackKey, payload: cached, loading: false });
      return;
    }

    const getLyricsFn = typeof window !== 'undefined' ? window.liquidAPI?.getLyrics : undefined;
    if (!getLyricsFn) {
      const demoLines = DEMO_LYRICS_BY_TITLE[title.toLowerCase()] ?? null;
      const demoPayload: LyricsPayload = {
        trackKey,
        synced: Boolean(demoLines),
        instrumental: false,
        lines: demoLines ?? [],
      };
      putClientCache(trackKey, demoPayload);
      setState({ key: trackKey, payload: demoPayload, loading: false });
      return;
    }

    let cancelled = false;
    setState({ key: trackKey, payload: null, loading: true });

    let req = inflightLyricsRequests.get(trackKey);
    if (!req) {
      req = getLyricsFn({ title, artist, album, durationSec })
        .catch(
          (): LyricsPayload => ({
            trackKey,
            synced: false,
            instrumental: false,
            lines: [],
          }),
        )
        .finally(() => {
          inflightLyricsRequests.delete(trackKey);
        });
      inflightLyricsRequests.set(trackKey, req);
    }

    void req.then((res) => {
      if (res.lines.length > 0 || res.instrumental) {
        putClientCache(trackKey, res);
      }
      if (!cancelled) {
        setState({ key: trackKey, payload: res, loading: false });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [trackKey, title, artist, album, durationSec]);

  if (!trackKey) {
    return { payload: null, loading: false };
  }
  if (state.key !== trackKey) {
    const hit = clientLyricsCache.get(trackKey) ?? null;
    return { payload: hit, loading: !hit };
  }
  return { payload: state.payload, loading: state.loading };
}

/**
 * Exact-timestamp event-driven hook that wakes ONLY at vocal line boundaries and mid-song
 * instrumental break transitions (`endTimeSec` / interlude windows) with 0% idle CPU polling.
 */
export function useExactLyricIndex(
  media: MediaState | null,
  lines: readonly LyricLine[],
  paused = false,
): number {
  const [tick, setTick] = useState(0);
  const isPlaying = media?.status === 'Playing' && !paused;

  const activeIndex = useMemo(() => {
    if (!media || lines.length === 0) return -1;
    const pos = interpolateMediaPosition(media, Date.now());
    return findActiveLyricIndex(lines, pos);
  }, [media, lines, isPlaying]);

  // Recompute index on every wakeup tick
  const currentPos = media ? interpolateMediaPosition(media, Date.now()) : 0;
  const liveIndex = media && lines.length > 0 ? findActiveLyricIndex(lines, currentPos) : -1;

  useEffect(() => {
    if (!isPlaying || !media || lines.length === 0) return;
    const nowPos = interpolateMediaPosition(media, Date.now());
    const leadSec = 0.14;
    const idx = findActiveLyricIndex(lines, nowPos, leadSec);
    const nextIdx = idx + 1;

    const candidates: number[] = [];

    if (idx === -1) {
      if (lines[0].timeSec >= 2.0) {
        const introInterludeEnd = lines[0].timeSec - 0.25;
        if (introInterludeEnd > nowPos) {
          candidates.push(introInterludeEnd);
        }
      }
    } else if (idx >= 0 && idx < lines.length) {
      const currentLine = lines[idx];
      const nextLine = lines[nextIdx];
      if (
        typeof currentLine.endTimeSec === 'number' &&
        Number.isFinite(currentLine.endTimeSec) &&
        currentLine.endTimeSec > nowPos &&
        (!nextLine || currentLine.endTimeSec < nextLine.timeSec - leadSec)
      ) {
        candidates.push(currentLine.endTimeSec);
      }
      const interlude = resolveMidSongInterludeWindow(currentLine, nextLine);
      if (interlude) {
        if (interlude.startSec > nowPos) {
          candidates.push(interlude.startSec);
        }
        if (interlude.endSec > nowPos) {
          candidates.push(interlude.endSec);
        }
      }
    }

    if (nextIdx >= 0 && nextIdx < lines.length) {
      const nextLineWakeSec = Math.max(0, lines[nextIdx].timeSec - leadSec);
      if (nextLineWakeSec > nowPos) {
        candidates.push(nextLineWakeSec);
      }
    }

    if (candidates.length === 0) return;

    const nextBoundarySec = Math.min(...candidates);
    const delaySec = Math.max(0.04, nextBoundarySec - nowPos + 0.02);
    const timer = window.setTimeout(() => {
      setTick((n) => n + 1);
    }, Math.min(15000, Math.ceil(delaySec * 1000)));

    return () => window.clearTimeout(timer);
  }, [
    isPlaying,
    media,
    media?.positionSec,
    media?.updatedAt,
    media?.title,
    lines,
    liveIndex,
    activeIndex,
    tick,
  ]);

  return liveIndex;
}
