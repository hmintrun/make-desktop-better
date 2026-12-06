import { useEffect, useMemo, useState } from 'react';
import type { LyricLine, LyricsPayload, MediaState } from './types';
import { interpolateMediaPosition } from './formatters';

const MAX_CLIENT_LYRICS_CACHE = 24;
const clientLyricsCache = new Map<string, LyricsPayload>();
const inflightLyricsRequests = new Map<string, Promise<LyricsPayload>>();

const DEMO_LYRICS_BY_TITLE: Record<string, LyricLine[]> = {
  'anh chỉ muốn': [
    { timeSec: 0, text: 'Anh chỉ muốn lái xe đưa em đi dạo vòng quanh thành phố đêm nay' },
    { timeSec: 6.5, text: 'Gió nhẹ mơn man qua làn tóc, chẳng cần bận tâm ngày mai' },
    { timeSec: 13.2, text: 'Đèn đường vàng nghiêng bóng đôi mình giữa màn sương mờ' },
    { timeSec: 19.8, text: 'Chỉ cần có em ngồi cạnh bên, mọi âu lo hóa thành thơ' },
    { timeSec: 26.5, text: 'Đưa tay bắt lấy từng nhịp ngân vang dịu êm...' },
  ],
  'nơi này có anh': [
    { timeSec: 0, text: 'Em là ai từ đâu bước đến nơi đây dịu dàng chân phương' },
    { timeSec: 5.2, text: 'Em là ai tựa như ánh nắng ban mai ngọt ngào trong sương' },
    { timeSec: 10.4, text: 'Ngắm em thật lâu, con tim anh yếu mềm' },
    { timeSec: 15.6, text: 'Đắm say từ phút đó, từng giây trôi yêu thêm' },
    { timeSec: 21.0, text: 'Cầm tay anh, dựa vai anh, kề bên anh nơi này có anh' },
  ],
  'chuyện đôi ta': [
    { timeSec: 0, text: 'Tung tăng ngày nắng vương trên hàng cây xanh màu' },
    { timeSec: 5.8, text: 'Ghi lại từng khoảnh khắc đôi ta còn bên nhau' },
    { timeSec: 11.6, text: 'Dù thời gian trôi đi thật mau, kỷ niệm vẫn giữ nguyên vẹn đầu' },
    { timeSec: 17.8, text: 'Nhẹ nhàng câu hát ngân lên giữa chiều thu êm...' },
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
 * Exact-timestamp event-driven hook that wakes ONLY at the exact millisecond the next lyric line
 * begins (0% idle CPU polling between lyric lines!).
 */
export function useExactLyricIndex(
  media: MediaState | null,
  lines: readonly LyricLine[],
  paused = false,
): number {
  const [, setTick] = useState(0);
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
    const idx = findActiveLyricIndex(lines, nowPos);
    const nextIdx = idx + 1;
    if (nextIdx >= lines.length) return;

    const leadSec = 0.14;
    const delaySec = Math.max(0.04, lines[nextIdx].timeSec - (nowPos + leadSec) + 0.015);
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
  ]);

  return liveIndex;
}
