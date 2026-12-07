import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { Music2 } from 'lucide-react';
import type { LyricLine, MediaState, ResolvedTheme } from '../../lib/types';
import { interpolateMediaPosition } from '../../lib/formatters';
import { findActiveLyricIndex, useExactLyricIndex } from '../../lib/lyrics';

export interface LyricWordCue {
  timeSec: number;
  text: string;
}

interface ExtendedLyricFields {
  endTimeSec?: number;
  words?: Array<{ timeSec: number; text: string }>;
}

interface WordProgressSegment {
  startSec: number;
  endSec: number;
  startFrac: number;
  endFrac: number;
}

interface PreparedKaraokeCues {
  startSec: number;
  endSec: number;
  segments: WordProgressSegment[] | null;
}

const APPLE_LYRIC_SPRING = {
  type: 'spring' as const,
  stiffness: 340,
  damping: 30,
  mass: 0.82,
};

const INSTANT_TRANSITION = {
  duration: 0,
};

function clamp01(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 1) return 1;
  return val;
}

function readExtendedLine(line: LyricLine): LyricLine & ExtendedLyricFields {
  return line as LyricLine & ExtendedLyricFields;
}

function parseRgb(color: string | null | undefined): { r: number; g: number; b: number } {
  if (!color) return { r: 29, g: 185, b: 84 };
  const trimmed = color.trim();
  const rgbMatch = trimmed.match(
    /rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i,
  );
  if (rgbMatch) {
    return {
      r: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[1])))),
      g: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[2])))),
      b: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[3])))),
    };
  }
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    return {
      r: parseInt(hex[0] + hex[0], 16),
      g: parseInt(hex[1] + hex[1], 16),
      b: parseInt(hex[2] + hex[2], 16),
    };
  }
  return { r: 29, g: 185, b: 84 };
}

/**
 * Estimates when the active vocal phrase finishes singing so long mid-song instrumental
 * gaps (>= 8s) can transition cleanly to the Apple Music 3-dot breathing interlude,
 * and karaoke vocal sweeps pace naturally instead of crawling across silent bars.
 */
export function computePhraseEndSec(
  currentLine: LyricLine,
  nextLine: LyricLine | null,
  durationSec?: number,
): number {
  const ext = readExtendedLine(currentLine);
  const start = currentLine.timeSec;
  const naturalSingSec = Math.max(
    2.2,
    Math.min(6.4, currentLine.text.trim().length * 0.092 + 0.75),
  );

  if (
    typeof ext.endTimeSec === 'number' &&
    Number.isFinite(ext.endTimeSec) &&
    ext.endTimeSec > start + 0.15
  ) {
    return nextLine && nextLine.timeSec > start
      ? Math.min(nextLine.timeSec, ext.endTimeSec)
      : ext.endTimeSec;
  }

  if (Array.isArray(ext.words) && ext.words.length >= 2) {
    const lastWord = ext.words[ext.words.length - 1];
    if (lastWord && Number.isFinite(lastWord.timeSec) && lastWord.timeSec >= start) {
      const tailSec = Math.max(
        0.5,
        Math.min(1.3, lastWord.text.trim().length * 0.11 + 0.42),
      );
      const estEnd = lastWord.timeSec + tailSec;
      return nextLine && nextLine.timeSec > start
        ? Math.min(nextLine.timeSec - 0.08, estEnd)
        : estEnd;
    }
  }

  if (nextLine && nextLine.timeSec > start) {
    const gap = nextLine.timeSec - start;
    if (gap >= 8) {
      return start + Math.min(gap - 1.2, naturalSingSec);
    }
    return start + Math.max(0.35, Math.min(gap * 0.93, naturalSingSec + 1.8));
  }

  if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > start + 0.5) {
    return start + Math.min(durationSec - start, naturalSingSec + 1.4);
  }

  return start + naturalSingSec;
}

function prepareKaraokeCues(
  currentLine: LyricLine | null,
  nextLine: LyricLine | null,
  durationSec?: number,
): PreparedKaraokeCues | null {
  if (!currentLine) return null;
  const ext = readExtendedLine(currentLine);
  const startSec = currentLine.timeSec;
  const endSec = computePhraseEndSec(currentLine, nextLine, durationSec);

  if (!Array.isArray(ext.words) || ext.words.length < 2) {
    return { startSec, endSec, segments: null };
  }

  const validWords = ext.words.filter(
    (w) => w && typeof w.text === 'string' && Number.isFinite(w.timeSec),
  );
  if (validWords.length < 2) {
    return { startSec, endSec, segments: null };
  }

  const weights = validWords.map((w, idx) =>
    Math.max(1, w.text.trim().length) + (idx < validWords.length - 1 ? 0.5 : 0),
  );
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || 1;

  const segments: WordProgressSegment[] = [];
  let accWeight = 0;
  for (let i = 0; i < validWords.length; i++) {
    const wordStart = validWords[i].timeSec;
    const nextWordStart =
      i + 1 < validWords.length ? validWords[i + 1].timeSec : Math.max(wordStart + 0.35, endSec);
    const wordEnd = Math.max(wordStart + 0.05, nextWordStart);
    const startFrac = accWeight / totalWeight;
    accWeight += weights[i];
    const endFrac = i === validWords.length - 1 ? 1 : accWeight / totalWeight;

    segments.push({
      startSec: wordStart,
      endSec: wordEnd,
      startFrac,
      endFrac,
    });
  }

  return { startSec, endSec, segments };
}

function evaluateKaraokeProgress(cues: PreparedKaraokeCues, nowPosSec: number): number {
  const { segments } = cues;
  if (segments && segments.length >= 2) {
    if (nowPosSec <= segments[0].startSec) return 0;
    const lastSeg = segments[segments.length - 1];
    if (nowPosSec >= lastSeg.endSec) return 1;

    let activeSeg = segments[0];
    for (let i = segments.length - 1; i >= 0; i--) {
      if (nowPosSec >= segments[i].startSec) {
        activeSeg = segments[i];
        break;
      }
    }
    const localFrac = clamp01(
      (nowPosSec - activeSeg.startSec) / Math.max(0.04, activeSeg.endSec - activeSeg.startSec),
    );
    return clamp01(activeSeg.startFrac + (activeSeg.endFrac - activeSeg.startFrac) * localFrac);
  }

  return clamp01((nowPosSec - cues.startSec) / Math.max(0.2, cues.endSec - cues.startSec));
}

type StageSlot = 'prev' | 'active' | 'next';

type StageEntry =
  | {
      kind: 'line';
      key: string;
      slot: StageSlot;
      line: LyricLine;
      lineIdx: number;
    }
  | {
      kind: 'interlude';
      key: string;
      slot: 'active';
      isIntro: boolean;
    };

export interface SyncedLyricsViewProps {
  lines: readonly LyricLine[];
  synced: boolean;
  instrumental?: boolean;
  loading?: boolean;
  positionSec: number;
  isPlaying: boolean;
  animate?: boolean;
  accentColor: string | null;
  theme: ResolvedTheme;
  height?: number;
  onSeek?: (positionSec: number) => void;
  className?: string;
  media?: MediaState | null;
  variant?: 'widget' | 'island';
}

/**
 * Apple Music / macOS Liquid Glass Live Lyrics stage with 3-line spring-physics rolling depth
 * cascade, optical blur-unblur focus hierarchy, 60fps zero-rerender CSS karaoke vocal sweep &
 * long-line horizontal pan, and Apple Music's breathing 3-dot instrumental interlude wave.
 */
export const SyncedLyricsView = React.memo(function SyncedLyricsView({
  lines,
  synced,
  instrumental = false,
  loading = false,
  positionSec,
  isPlaying,
  animate = true,
  accentColor,
  theme,
  height = 44,
  onSeek,
  className = '',
  media = null,
  variant = 'widget',
}: SyncedLyricsViewProps) {
  const isLight = theme === 'light';
  const isIsland = variant === 'island';
  const rgb = useMemo(() => parseRgb(accentColor), [accentColor]);

  // Event-driven 0ms-latency line switches when `media` is provided (0 timers when paused / !animate)
  const hasMedia = Boolean(media);
  const exactIdx = useExactLyricIndex(
    media ?? null,
    lines,
    !hasMedia || !isPlaying || !animate,
  );

  const mediaNowSec = media ? interpolateMediaPosition(media, Date.now()) : positionSec;
  const isScrubbing =
    hasMedia && Number.isFinite(positionSec) && Math.abs(positionSec - mediaNowSec) > 1.25;
  const effectivePosSec = hasMedia && !isScrubbing ? mediaNowSec : positionSec;
  const activeIdx =
    hasMedia && !isScrubbing ? exactIdx : findActiveLyricIndex(lines, positionSec);

  const rawCurrentLine = activeIdx >= 0 ? lines[activeIdx] ?? null : null;
  const nextLine =
    activeIdx >= 0 ? lines[activeIdx + 1] ?? null : lines[0] ?? null;

  // Detect mid-song instrumental breaks (>= 8s gap after current vocal phrase completes)
  const [, setInterludeTick] = useState(0);
  const hasLongGap = Boolean(
    synced && rawCurrentLine && nextLine && nextLine.timeSec - rawCurrentLine.timeSec >= 8,
  );
  const phraseEndSec = useMemo(
    () =>
      hasLongGap && rawCurrentLine
        ? computePhraseEndSec(rawCurrentLine, nextLine, media?.durationSec)
        : Number.POSITIVE_INFINITY,
    [hasLongGap, rawCurrentLine, nextLine, media?.durationSec],
  );

  useEffect(() => {
    if (!hasLongGap || !isPlaying || !animate) return;
    const nowPos = media ? interpolateMediaPosition(media, Date.now()) : positionSec;
    if (nowPos >= phraseEndSec) return;
    const delayMs = Math.min(
      15000,
      Math.max(40, Math.ceil((phraseEndSec - nowPos + 0.02) * 1000)),
    );
    const timer = window.setTimeout(() => {
      setInterludeTick((n) => n + 1);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [hasLongGap, isPlaying, animate, media, positionSec, phraseEndSec, activeIdx]);

  const isIntroInterlude = activeIdx < 0;
  const isMidSongInterlude = Boolean(
    hasLongGap &&
      effectivePosSec >= phraseEndSec &&
      effectivePosSec < (nextLine?.timeSec ?? Number.POSITIVE_INFINITY) - 0.14,
  );
  const showInterlude = isIntroInterlude || isMidSongInterlude;
  const activeVocalLine = showInterlude ? null : rawCurrentLine;

  const karaokeCues = useMemo(
    () => (synced ? prepareKaraokeCues(activeVocalLine, nextLine, media?.durationSec) : null),
    [synced, activeVocalLine, nextLine, media?.durationSec],
  );

  // Refs for 60fps zero-React-rerender karaoke sweep & long-line horizontal pan
  const activeTrackRef = useRef<HTMLSpanElement | null>(null);
  const activeSpanRef = useRef<HTMLSpanElement | null>(null);
  const mediaRef = useRef<MediaState | null>(media ?? null);
  const isScrubbingRef = useRef(isScrubbing);
  const animateRef = useRef(animate);
  const posSnapshotRef = useRef<{ baseSec: number; capturedAtMs: number }>({
    baseSec: positionSec,
    capturedAtMs: typeof performance !== 'undefined' ? performance.now() : 0,
  });

  mediaRef.current = media ?? null;
  isScrubbingRef.current = isScrubbing;
  animateRef.current = animate;

  useEffect(() => {
    posSnapshotRef.current = {
      baseSec: positionSec,
      capturedAtMs: typeof performance !== 'undefined' ? performance.now() : 0,
    };
  }, [positionSec, isPlaying]);

  // Update `--lyric-progress` & horizontal pan at 60fps via RAF only when `isPlaying && animate && synced`
  useEffect(() => {
    const spanEl = activeSpanRef.current;
    const trackEl = activeTrackRef.current;
    if (!spanEl || !trackEl || !synced || !karaokeCues) {
      return;
    }

    if (!animate) {
      spanEl.style.transform = '';
      spanEl.style.removeProperty('--lyric-progress');
      return;
    }

    let lastPctRounded = -1;
    let lastPanRounded = -1;

    const resolveNowSec = (): number => {
      const liveMedia = mediaRef.current;
      if (liveMedia && !isScrubbingRef.current) {
        return interpolateMediaPosition(liveMedia, Date.now());
      }
      const snap = posSnapshotRef.current;
      if (!isPlaying) {
        return snap.baseSec;
      }
      const nowPerf = typeof performance !== 'undefined' ? performance.now() : snap.capturedAtMs;
      return snap.baseSec + Math.max(0, (nowPerf - snap.capturedAtMs) / 1000);
    };

    const applyKaraokeFrame = (nowSec: number) => {
      // Read layout dimensions BEFORE mutating inline styles to avoid forced synchronous reflow
      const scrollW = spanEl.scrollWidth;
      const clientW = trackEl.clientWidth;

      const progress = evaluateKaraokeProgress(karaokeCues, nowSec);
      const pctRounded = Math.round(progress * 1000) / 10; // 0.1% step
      if (pctRounded !== lastPctRounded) {
        lastPctRounded = pctRounded;
        spanEl.style.setProperty('--lyric-progress', `${pctRounded.toFixed(1)}%`);
      }

      if (scrollW > clientW + 4 && clientW > 0) {
        const maxPan = scrollW - clientW + 2;
        const panFrac = clamp01((progress - 0.16) / 0.72);
        const panPx = panFrac * maxPan;
        const panRounded = Math.round(panPx * 4) / 4; // 0.25px step
        if (panRounded !== lastPanRounded) {
          lastPanRounded = panRounded;
          spanEl.style.transform =
            panRounded > 0.2
              ? `translate3d(-${panRounded.toFixed(2)}px, 0, 0)`
              : 'translate3d(0, 0, 0)';
        }
      } else if (lastPanRounded !== 0) {
        lastPanRounded = 0;
        spanEl.style.transform = '';
      }
    };

    // Paint initial frame synchronously; only schedule RAF when actively playing & allowed to animate
    applyKaraokeFrame(resolveNowSec());

    if (!isPlaying) {
      return () => {
        if (spanEl !== activeSpanRef.current || !animateRef.current) {
          spanEl.style.transform = '';
          spanEl.style.removeProperty('--lyric-progress');
        }
      };
    }

    let rafId = 0;
    let lastFrameTs: number | null = null;
    let cancelled = false;

    const tick = (ts: number) => {
      if (cancelled) return;
      if (lastFrameTs === null || ts <= lastFrameTs || ts - lastFrameTs >= 14) {
        lastFrameTs = ts;
        applyKaraokeFrame(resolveNowSec());
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      if (spanEl !== activeSpanRef.current || !animateRef.current) {
        spanEl.style.transform = '';
        spanEl.style.removeProperty('--lyric-progress');
      }
    };
  }, [activeIdx, showInterlude, synced, isPlaying, animate, karaokeCues]);

  // Also keep static progress accurate when scrubbing while paused with animate=true
  useEffect(() => {
    if (isPlaying || !animate || !synced || !karaokeCues) return;
    const spanEl = activeSpanRef.current;
    const trackEl = activeTrackRef.current;
    if (!spanEl || !trackEl) return;

    const scrollW = spanEl.scrollWidth;
    const clientW = trackEl.clientWidth;
    const progress = evaluateKaraokeProgress(karaokeCues, effectivePosSec);
    spanEl.style.setProperty('--lyric-progress', `${(progress * 100).toFixed(1)}%`);
    if (scrollW > clientW + 4 && clientW > 0) {
      const maxPan = scrollW - clientW + 2;
      const panPx = clamp01((progress - 0.16) / 0.72) * maxPan;
      spanEl.style.transform =
        panPx > 0.2 ? `translate3d(-${panPx.toFixed(2)}px, 0, 0)` : 'translate3d(0, 0, 0)';
    } else {
      spanEl.style.transform = '';
    }
  }, [effectivePosSec, isPlaying, animate, synced, karaokeCues]);

  const primaryText = isLight ? 'text-[#0F172A]' : 'text-white';
  const secondaryText = isLight ? 'text-[#0F172A]/62' : 'text-slate-100/64';
  const surfaceBg = isLight
    ? `linear-gradient(135deg, rgba(255,255,255,0.50) 0%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.11) 100%)`
    : `linear-gradient(135deg, rgba(255,255,255,0.08) 0%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.18) 100%)`;
  const borderCol = isLight ? 'rgba(255,255,255,0.74)' : 'rgba(255,255,255,0.15)';
  const dotColor = isLight
    ? `rgb(${Math.max(12, rgb.r - 20)}, ${Math.max(18, rgb.g - 20)}, ${Math.max(32, rgb.b - 10)})`
    : `rgb(${Math.min(255, rgb.r + 75)}, ${Math.min(255, rgb.g + 75)}, ${Math.min(255, rgb.b + 75)})`;
  const dotGlow = isLight
    ? `0 0 8px rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.42)`
    : `0 0 10px rgba(${Math.min(255, rgb.r + 70)}, ${Math.min(255, rgb.g + 70)}, ${Math.min(255, rgb.b + 70)}, 0.62)`;

  const shellRadiusPad = isIsland ? 'rounded-[11px] px-2.5' : 'rounded-xl px-3';

  if (loading) {
    return (
      <div
        data-theme={theme}
        className={`w-full ${shellRadiusPad} border flex items-center justify-center gap-2 select-none overflow-hidden ${className}`}
        style={{ height, background: surfaceBg, borderColor: borderCol }}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${animate ? 'animate-pulse' : ''}`}
          style={{ backgroundColor: dotColor }}
        />
        <span className={`text-[11.5px] font-medium truncate ${secondaryText}`}>
          Đang đồng bộ lời bài hát...
        </span>
      </div>
    );
  }

  if (instrumental) {
    return (
      <div
        data-theme={theme}
        className={`w-full ${shellRadiusPad} border flex items-center justify-center gap-1.5 select-none overflow-hidden ${className}`}
        style={{ height, background: surfaceBg, borderColor: borderCol }}
      >
        <Music2 className="w-3.5 h-3.5 opacity-65 flex-shrink-0" />
        <span className={`text-[11.5px] font-medium truncate ${secondaryText}`}>
          Bản nhạc không lời (Instrumental)
        </span>
      </div>
    );
  }

  if (lines.length === 0) {
    return null;
  }

  const showPrevSlot = height >= 48;
  const canSeek = Boolean(synced && onSeek);

  // Build rolling stage window with stable `line-${idx}` keys so lines physically glide next -> active -> prev
  const entries: StageEntry[] = [];
  if (showInterlude) {
    if (showPrevSlot && isMidSongInterlude && rawCurrentLine && activeIdx >= 0) {
      entries.push({
        kind: 'line',
        key: `line-${activeIdx}`,
        slot: 'prev',
        line: rawCurrentLine,
        lineIdx: activeIdx,
      });
    }
    entries.push({
      kind: 'interlude',
      key: isIntroInterlude ? 'interlude-intro' : `interlude-${activeIdx}`,
      slot: 'active',
      isIntro: isIntroInterlude,
    });
    if (nextLine) {
      const nextIdx = activeIdx >= 0 ? activeIdx + 1 : 0;
      entries.push({
        kind: 'line',
        key: `line-${nextIdx}`,
        slot: 'next',
        line: nextLine,
        lineIdx: nextIdx,
      });
    }
  } else if (rawCurrentLine && activeIdx >= 0) {
    if (showPrevSlot && activeIdx > 0) {
      entries.push({
        kind: 'line',
        key: `line-${activeIdx - 1}`,
        slot: 'prev',
        line: lines[activeIdx - 1],
        lineIdx: activeIdx - 1,
      });
    }
    entries.push({
      kind: 'line',
      key: `line-${activeIdx}`,
      slot: 'active',
      line: rawCurrentLine,
      lineIdx: activeIdx,
    });
    if (nextLine) {
      entries.push({
        kind: 'line',
        key: `line-${activeIdx + 1}`,
        slot: 'next',
        line: nextLine,
        lineIdx: activeIdx + 1,
      });
    }
  }

  // Vertical slot geometry anchored to 50% stage midpoint (zero FLIP reflow, pure GPU transform)
  const threeLineStep = Math.max(14.5, Math.min(20, Number(((height - 20) * 0.48).toFixed(1))));
  const twoLineHalfStep = Math.max(7, Math.min(11, Number(((height - 24) * 0.46).toFixed(1))));
  const hasNextEntry = entries.some((e) => e.slot === 'next');

  const resolveSlotY = (slot: StageSlot): number => {
    if (showPrevSlot) {
      if (slot === 'prev') return -threeLineStep;
      if (slot === 'next') return threeLineStep;
      return 0;
    }
    if (slot === 'active') {
      return hasNextEntry ? -twoLineHalfStep : 0;
    }
    if (slot === 'next') {
      return twoLineHalfStep;
    }
    return -twoLineHalfStep * 2.2;
  };

  const enterExitSpan = showPrevSlot ? threeLineStep + 12 : twoLineHalfStep + 11;
  const activeFontClass = isIsland
    ? 'text-[11.5px] font-bold tracking-[-0.015em] leading-snug'
    : 'text-[12.5px] font-bold tracking-[-0.015em] leading-snug';
  const nextFontClass = isIsland
    ? 'text-[10px] font-medium tracking-[-0.005em] leading-tight'
    : 'text-[10.5px] font-medium tracking-[-0.005em] leading-tight';
  const prevFontClass = isIsland
    ? 'text-[9.5px] font-medium tracking-[-0.005em] leading-tight'
    : 'text-[10px] font-medium tracking-[-0.005em] leading-tight';

  const renderStageEntries = () =>
    entries.map((entry) => {
      const slotY = resolveSlotY(entry.slot);

      if (entry.kind === 'interlude') {
        return (
          <motion.div
            key={entry.key}
            role="status"
            data-testid="lyrics-interlude"
            data-interlude-kind={entry.isIntro ? 'intro' : 'gap'}
            data-lyric-slot="active"
            initial={
              animate
                ? {
                    opacity: 0,
                    y: slotY + 10,
                    scale: 0.94,
                    filter: 'blur(0.8px)',
                  }
                : false
            }
            animate={
              animate
                ? {
                    opacity: 1,
                    y: slotY,
                    scale: 1,
                    filter: 'blur(0px)',
                  }
                : {
                    opacity: 1,
                    y: slotY,
                    scale: 1,
                  }
            }
            exit={
              animate
                ? {
                    opacity: 0,
                    y: -enterExitSpan,
                    scale: 0.92,
                    filter: 'blur(0.9px)',
                  }
                : undefined
            }
            transition={animate ? APPLE_LYRIC_SPRING : INSTANT_TRANSITION}
            className="absolute inset-x-0 top-1/2 -mt-[9px] h-[18px] z-20 flex items-center gap-2 origin-left pointer-events-none"
          >
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full flex-shrink-0"
              style={{
                color: dotColor,
                background: isLight
                  ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.12)`
                  : `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.20)`,
              }}
              aria-hidden="true"
            >
              <span
                className="liquid-interlude-dot"
                data-paused={!isPlaying || !animate ? 'true' : undefined}
              />
              <span
                className="liquid-interlude-dot"
                data-paused={!isPlaying || !animate ? 'true' : undefined}
              />
              <span
                className="liquid-interlude-dot"
                data-paused={!isPlaying || !animate ? 'true' : undefined}
              />
            </span>
            <span
              className={`${
                isIsland ? 'text-[10.5px]' : 'text-[11px]'
              } font-semibold tracking-tight truncate ${secondaryText}`}
            >
              {entry.isIntro ? 'Nhạc dạo đầu...' : 'Nhạc dạo...'}
            </span>
          </motion.div>
        );
      }

      const isActive = entry.slot === 'active';
      const isNext = entry.slot === 'next';
      const targetOpacity = isActive ? 1 : isNext ? 0.52 : 0.24;
      const targetScale = isActive ? 1 : isNext ? 0.96 : 0.94;
      const targetBlur = isActive
        ? 'blur(0px)'
        : isNext
          ? 'blur(0.45px)'
          : 'blur(0.8px)';
      const zClass = isActive ? 'z-20' : isNext ? 'z-10' : 'z-0';
      const fontClass = isActive
        ? activeFontClass
        : isNext
          ? nextFontClass
          : prevFontClass;
      const useKaraokeSweep = isActive && synced && animate;
      const initialY = entry.slot === 'prev' ? slotY - 8 : enterExitSpan;

      return (
        <motion.button
          key={entry.key}
          type="button"
          data-lyric-slot={entry.slot}
          data-lyric-index={entry.lineIdx}
          disabled={!canSeek}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (canSeek) {
              onSeek?.(entry.line.timeSec);
            }
          }}
          initial={
            animate
              ? {
                  opacity: 0,
                  y: initialY,
                  scale: 0.92,
                  filter: 'blur(1.1px)',
                }
              : false
          }
          animate={
            animate
              ? {
                  opacity: targetOpacity,
                  y: slotY,
                  scale: targetScale,
                  filter: targetBlur,
                }
              : {
                  opacity: targetOpacity,
                  y: slotY,
                  scale: targetScale,
                }
          }
          exit={
            animate
              ? {
                  opacity: 0,
                  y: -enterExitSpan,
                  scale: 0.9,
                  filter: 'blur(1.1px)',
                }
              : undefined
          }
          transition={animate ? APPLE_LYRIC_SPRING : INSTANT_TRANSITION}
          title={entry.line.text}
          className={`absolute inset-x-0 top-1/2 -mt-[9px] h-[18px] ${zClass} w-full flex items-center gap-1.5 text-left min-w-0 origin-left focus:outline-none ${
            canSeek ? 'cursor-pointer hover:opacity-95' : 'cursor-default'
          }`}
        >
          <span
            aria-hidden="true"
            className={`w-1.5 rounded-full flex-shrink-0 transition-all duration-200 ${
              isActive
                ? `h-2.5 opacity-100 scale-100 ${isPlaying && animate ? 'animate-pulse' : ''}`
                : 'h-1.5 opacity-0 scale-50'
            }`}
            style={
              isActive
                ? {
                    backgroundColor: dotColor,
                    boxShadow: animate ? dotGlow : undefined,
                  }
                : undefined
            }
          />
          <span
            ref={isActive ? activeTrackRef : undefined}
            className="flex-1 min-w-0 overflow-hidden block"
          >
            <span
              ref={isActive ? activeSpanRef : undefined}
              data-theme={theme}
              className={
                useKaraokeSweep
                  ? `inline-block whitespace-nowrap liquid-karaoke-text ${fontClass}`
                  : `block truncate ${fontClass} ${isActive ? primaryText : secondaryText}`
              }
            >
              {entry.line.text}
            </span>
          </span>
        </motion.button>
      );
    });

  return (
    <MotionConfig reducedMotion={animate ? 'never' : 'always'}>
      <div
        data-no-drag="true"
        data-theme={theme}
        data-variant={variant}
        className={`w-full ${shellRadiusPad} border select-none overflow-hidden relative ${className}`}
        style={{ height, background: surfaceBg, borderColor: borderCol }}
      >
        {/* Subtle filter-free ambient vocal aura behind the active focal line */}
        {!showInterlude && (
          <div
            aria-hidden="true"
            className="absolute inset-x-2 top-1/2 -translate-y-1/2 h-5 rounded-full pointer-events-none"
            style={{
              background: `radial-gradient(ellipse at 18% 50%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${
                isLight ? 0.14 : 0.22
              }) 0%, transparent 72%)`,
            }}
          />
        )}

        <div className="liquid-lyrics-stage relative w-full h-full overflow-hidden">
          {animate ? (
            <AnimatePresence initial={false}>{renderStageEntries()}</AnimatePresence>
          ) : (
            renderStageEntries()
          )}
        </div>
      </div>
    </MotionConfig>
  );
});
