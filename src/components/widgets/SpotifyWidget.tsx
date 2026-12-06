import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Disc3,
  ExternalLink,
  Music2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AudioSpectrumState, MediaState, PerformanceMode, ResolvedTheme } from '../../lib/types';
import { formatTimeMmSs, interpolateMediaPosition } from '../../lib/formatters';
import { useTrackLyrics } from '../../lib/lyrics';
import { SyncedLyricsView } from './SyncedLyricsView';

export type AudioInput =
  | AudioSpectrumState
  | Pick<AudioSpectrumState, 'volume' | 'muted' | 'mode'>
  | Pick<AudioSpectrumState, 'volume' | 'muted'>
  | null
  | undefined;

export interface SpotifyWidgetProps {
  media: MediaState | null;
  audio?: AudioInput;
  subscribeAudio?: (cb: (data: AudioSpectrumState) => void) => () => void;
  theme: ResolvedTheme;
  ambientColor: string | null;
  frozen?: boolean;
  ecoMode?: PerformanceMode;
  onMediaAction: (action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number) => void;
  onSetVolume: (level?: number, mute?: boolean) => void;
  onOpenSpotify: () => void;
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const DEFAULT_SPOTIFY_RGB: RgbColor = { r: 29, g: 185, b: 84 };

/** Parse `#hex` or `rgb()/rgba()` strings into clamped RGB channels, defaulting to Spotify emerald. */
export function parseAmbientRgb(color: string | null | undefined): RgbColor {
  if (!color) return DEFAULT_SPOTIFY_RGB;
  const trimmed = color.trim();

  const rgbMatch = trimmed.match(/rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i);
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

  return DEFAULT_SPOTIFY_RGB;
}

export function rgba(rgb: RgbColor, alpha: number): string {
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

export interface MarqueeTitleProps {
  text: string;
  active?: boolean;
  className?: string;
}

/** Smooth horizontal marquee when text overflows its container width and playback is active. */
export function MarqueeTitle({ text, active = true, className = '' }: MarqueeTitleProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const [overflowPx, setOverflowPx] = useState(0);

  useEffect(() => {
    const measure = () => {
      const box = containerRef.current;
      const span = measureRef.current;
      if (!box || !span) return;
      const delta = Math.ceil(span.scrollWidth - box.clientWidth);
      setOverflowPx(delta > 3 ? delta + 10 : 0);
    };

    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && containerRef.current) ro.observe(containerRef.current);
    return () => ro?.disconnect();
  }, [text]);

  const shouldAnimate = active && overflowPx > 0;
  const duration = Math.max(5.5, Math.min(14, overflowPx / 18 + 4));

  return (
    <div
      ref={containerRef}
      className="relative overflow-hidden whitespace-nowrap w-full"
      style={
        overflowPx > 0
          ? {
              maskImage: 'linear-gradient(90deg, transparent 0%, black 5%, black 92%, transparent 100%)',
              WebkitMaskImage: 'linear-gradient(90deg, transparent 0%, black 5%, black 92%, transparent 100%)',
            }
          : undefined
      }
      title={text}
    >
      <motion.span
        ref={measureRef}
        key={`${text}-${overflowPx}`}
        className={`inline-block whitespace-nowrap ${className}`}
        animate={
          shouldAnimate
            ? { x: [0, 0, -overflowPx, -overflowPx, 0] }
            : { x: 0 }
        }
        transition={
          shouldAnimate
            ? {
                duration,
                repeat: Infinity,
                ease: 'easeInOut',
                times: [0, 0.18, 0.72, 0.88, 1],
              }
            : { duration: 0.25 }
        }
      >
        {text}
      </motion.span>
    </div>
  );
}

export interface AlbumArtworkProps {
  thumbnailBase64: string | null;
  title: string;
  isPlaying: boolean;
  animateSpin?: boolean;
  mode: 'card' | 'vinyl';
  onToggleMode: () => void;
  size?: number;
  accentRgb: RgbColor;
  theme: ResolvedTheme;
}

/** Interactive artwork that smoothly morphs between a glossy rounded cover and spinning vinyl disc. */
export function AlbumArtwork({
  thumbnailBase64,
  title,
  isPlaying,
  animateSpin = isPlaying,
  mode,
  onToggleMode,
  size = 68,
  accentRgb,
  theme,
}: AlbumArtworkProps) {
  const isVinyl = mode === 'vinyl';

  return (
    <motion.button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggleMode();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      whileHover={{ scale: 1.04 }}
      whileTap={{ scale: 0.94 }}
      transition={{ type: 'spring', stiffness: 420, damping: 28 }}
      title={isVinyl ? 'Chuyển sang bìa album' : 'Chuyển sang chế độ đĩa than'}
      aria-label={isVinyl ? 'Chuyển sang bìa album' : 'Chuyển sang chế độ đĩa than'}
      className="relative flex-shrink-0 cursor-pointer focus:outline-none group"
      style={{ width: size, height: size }}
    >
      {/* Ambient aura (pure radial-gradient without GPU blur filter) */}
      <div
        className="absolute -inset-2 rounded-2xl transition-opacity duration-500 pointer-events-none"
        style={{
          background: `radial-gradient(circle, ${rgba(accentRgb, isPlaying ? 0.52 : 0.24)} 0%, ${rgba(accentRgb, isPlaying ? 0.18 : 0.06)} 44%, transparent 74%)`,
          opacity: isPlaying ? 0.9 : 0.45,
        }}
      />

      {/* Morphing shell */}
      <motion.div
        animate={{
          borderRadius: isVinyl ? size / 2 : Math.round(size * 0.22),
          scale: isVinyl ? [1, 0.92, 1] : [1, 0.92, 1],
        }}
        transition={{ type: 'spring', stiffness: 300, damping: 24 }}
        className="relative w-full h-full overflow-hidden shadow-lg"
        style={{
          border: theme === 'light' ? '1px solid rgba(255,255,255,0.85)' : '1px solid rgba(255,255,255,0.28)',
          background: isVinyl
            ? 'radial-gradient(circle at 30% 30%, #2d3138 0%, #121418 55%, #07080a 100%)'
            : rgba(accentRgb, 0.25),
        }}
      >
        {!isVinyl ? (
          <>
            {thumbnailBase64 ? (
              <img
                src={thumbnailBase64}
                alt={title}
                draggable={false}
                className="w-full h-full object-cover select-none"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-emerald-500/40 to-slate-900/60">
                <Music2 className="w-6 h-6 text-white/80" />
              </div>
            )}
            {/* Glossy specular sheen */}
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'linear-gradient(135deg, rgba(255,255,255,0.34) 0%, rgba(255,255,255,0.06) 36%, transparent 60%)',
              }}
            />
          </>
        ) : (
          <div
            className="w-full h-full relative flex items-center justify-center animate-vinyl-spin"
            style={{ animationPlayState: animateSpin ? 'running' : 'paused' }}
          >
            {/* Vinyl grooves */}
            <div
              className="absolute inset-0 rounded-full pointer-events-none"
              style={{
                background:
                  'repeating-radial-gradient(circle at center, rgba(255,255,255,0.08) 0px, rgba(255,255,255,0.08) 1px, transparent 1.5px, transparent 4px)',
              }}
            />
            {/* Conic glossy vinyl sheen */}
            <div
              className="absolute inset-0 rounded-full pointer-events-none opacity-45"
              style={{
                background:
                  'conic-gradient(from 35deg, transparent 0deg, rgba(255,255,255,0.42) 28deg, transparent 62deg, transparent 180deg, rgba(255,255,255,0.28) 210deg, transparent 245deg)',
              }}
            />
            {/* Center label */}
            <div
              className="relative rounded-full overflow-hidden shadow-inner flex items-center justify-center"
              style={{
                width: Math.round(size * 0.48),
                height: Math.round(size * 0.48),
                border: '1.5px solid rgba(255,255,255,0.35)',
              }}
            >
              {thumbnailBase64 ? (
                <img
                  src={thumbnailBase64}
                  alt={title}
                  draggable={false}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div
                  className="w-full h-full"
                  style={{ background: rgba(accentRgb, 0.85) }}
                />
              )}
              {/* Spindle hole */}
              <div
                className="absolute rounded-full bg-slate-950/90 border border-white/40"
                style={{ width: Math.max(6, Math.round(size * 0.11)), height: Math.max(6, Math.round(size * 0.11)) }}
              />
            </div>
          </div>
        )}
      </motion.div>

      {/* Tiny corner mode indicator on hover */}
      <span
        className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center shadow-sm opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"
        style={{
          background: theme === 'light' ? 'rgba(255,255,255,0.92)' : 'rgba(15,23,42,0.88)',
          color: theme === 'light' ? '#0F172A' : '#F8FAFC',
          border: '1px solid rgba(255,255,255,0.45)',
        }}
      >
        <Disc3 className="w-2.5 h-2.5" />
      </span>
    </motion.button>
  );
}

export interface AudioSpectrumCanvasProps {
  bands?: number[] | null;
  subscribeAudio?: (cb: (data: AudioSpectrumState) => void) => () => void;
  isPlaying: boolean;
  frozen?: boolean;
  accentColor: string | null;
  theme: ResolvedTheme;
  height?: number;
  barCount?: number;
  mirror?: boolean;
  className?: string;
}

/** Throttled (~15fps) HTML5 canvas 16-band audio spectrum visualizer using cached gradients and stopping timers when idle. */
export const AudioSpectrumCanvas = React.memo(function AudioSpectrumCanvas({
  bands,
  subscribeAudio,
  isPlaying,
  frozen = false,
  accentColor,
  theme,
  height = 42,
  barCount = 16,
  mirror = true,
  className = '',
}: AudioSpectrumCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const bandsRef = useRef<number[]>(bands ?? []);
  const playingRef = useRef(isPlaying);
  const frozenRef = useRef(frozen);
  const accentRef = useRef(parseAmbientRgb(accentColor));
  const themeRef = useRef(theme);
  const smoothedRef = useRef<Float32Array>(new Float32Array(barCount));
  const peaksRef = useRef<Float32Array>(new Float32Array(barCount));
  const wakeRef = useRef<() => void>(() => {});
  const invalidateGradRef = useRef<() => void>(() => {});

  // Never clobber live 60Hz subscribed bands with a stale prop array on parent re-renders
  if (!subscribeAudio && bands) {
    bandsRef.current = bands;
  }
  playingRef.current = isPlaying;
  frozenRef.current = frozen;
  accentRef.current = parseAmbientRgb(accentColor);
  themeRef.current = theme;

  useEffect(() => {
    invalidateGradRef.current();
  }, [accentColor, theme]);

  useEffect(() => {
    if (!frozen) {
      wakeRef.current();
    }
  }, [isPlaying, frozen, subscribeAudio ? null : bands, accentColor, theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    let cssW = Math.max(120, wrap.clientWidth || 300);
    let cssH = height;
    let disposed = false;
    let timerId = 0;
    let timerRunning = false;
    let lastDrawTime = 0;

    let cachedBarGrad: CanvasGradient | null = null;
    let cachedReflGrad: CanvasGradient | null = null;
    let cachedPeakFill = 'rgba(255, 255, 255, 0.78)';

    const rebuildGradients = (ctx: CanvasRenderingContext2D) => {
      const rgb = accentRef.current;
      const isLight = themeRef.current === 'light';
      const baselineY = mirror ? cssH * 0.72 : cssH - 2;

      const barGrad = ctx.createLinearGradient(0, 4, 0, baselineY);
      const topHighlight = isLight
        ? `rgba(${Math.max(15, rgb.r - 18)}, ${Math.max(23, rgb.g - 18)}, ${Math.max(42, rgb.b - 10)}, 0.92)`
        : `rgba(${Math.min(255, rgb.r + 75)}, ${Math.min(255, rgb.g + 75)}, ${Math.min(255, rgb.b + 75)}, 0.96)`;
      const baseTone = isLight
        ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.65)`
        : `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.72)`;
      barGrad.addColorStop(0, topHighlight);
      barGrad.addColorStop(1, baseTone);
      cachedBarGrad = barGrad;

      if (mirror) {
        const reflGrad = ctx.createLinearGradient(0, baselineY + 1, 0, cssH);
        reflGrad.addColorStop(0, rgba(rgb, isLight ? 0.24 : 0.30));
        reflGrad.addColorStop(1, rgba(rgb, 0));
        cachedReflGrad = reflGrad;
      } else {
        cachedReflGrad = null;
      }

      cachedPeakFill = isLight ? 'rgba(15, 23, 42, 0.55)' : 'rgba(255, 255, 255, 0.78)';
    };

    invalidateGradRef.current = () => {
      cachedBarGrad = null;
      cachedReflGrad = null;
    };

    const drawRoundedBar = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      w: number,
      h: number,
      r: number
    ) => {
      const radius = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.lineTo(x + w - radius, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
      ctx.lineTo(x + w, y + h - radius);
      ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
      ctx.lineTo(x + radius, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
      ctx.lineTo(x, y + radius);
      ctx.quadraticCurveTo(x, y, x + radius, y);
      ctx.closePath();
      ctx.fill();
    };

    const renderFrame = () => {
      timerId = 0;
      if (disposed) {
        timerRunning = false;
        return;
      }

      const now = performance.now();
      const dt =
        lastDrawTime === 0
          ? 0.066
          : Math.min(0.12, Math.max(0.02, (now - lastDrawTime) / 1000));
      lastDrawTime = now;

      let maxEnergy = 0;
      const ctx = canvas.getContext('2d');
      const smoothed = smoothedRef.current;
      const peaks = peaksRef.current;
      const srcBands = bandsRef.current;
      const playing = playingRef.current && !frozenRef.current;

      if (ctx) {
        if (!cachedBarGrad) {
          rebuildGradients(ctx);
        }

        const dpr = canvas.width / cssW;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cssW, cssH);

        const baselineY = mirror ? cssH * 0.72 : cssH - 2;
        const maxUpH = baselineY - 4;
        const maxMirrorH = cssH - baselineY - 2;
        const gap = Math.max(3, Math.round(cssW * 0.015));
        const barW = Math.max(4, (cssW - gap * (barCount - 1)) / barCount);

        const attack = 1 - Math.exp(-22 * dt);
        const decay = 1 - Math.exp(-9.5 * dt);
        const peakDecay = 1 - Math.exp(-3.2 * dt);

        for (let i = 0; i < barCount; i++) {
          const srcIdx =
            srcBands.length > 0
              ? Math.min(srcBands.length - 1, Math.floor((i / barCount) * srcBands.length))
              : 0;
          const raw = srcBands.length > 0 ? Number(srcBands[srcIdx]) || 0 : 0;
          const leftRaw =
            srcBands.length > 0 && srcIdx > 0 ? Number(srcBands[srcIdx - 1]) || 0 : raw;
          const rightRaw =
            srcBands.length > 0 && srcIdx < srcBands.length - 1
              ? Number(srcBands[srcIdx + 1]) || 0
              : raw;
          const blended = Math.min(1, Math.max(0, raw * 0.78 + (leftRaw + rightRaw) * 0.11));
          const boosted = blended > 0 ? Math.min(1, Math.pow(blended, 0.68) * 1.18) : 0;
          const target = playing ? Math.max(0.09, boosted) : 0;

          const cur = smoothed[i];
          let nextVal = cur + (target - cur) * (target > cur ? attack : decay);
          if (!playing && target === 0 && nextVal < 0.004) {
            nextVal = 0;
          }
          smoothed[i] = nextVal;

          if (nextVal >= peaks[i]) {
            peaks[i] = nextVal;
          } else {
            let nextPeak = peaks[i] + (nextVal - peaks[i]) * peakDecay;
            if (!playing && nextPeak < 0.004) {
              nextPeak = 0;
            }
            peaks[i] = nextPeak;
          }

          maxEnergy = Math.max(maxEnergy, smoothed[i], peaks[i]);

          const val = Math.max(playing ? 0.06 : 0.05, smoothed[i]);
          const barH = Math.max(2.5, val * maxUpH);
          const x = i * (barW + gap);
          const y = baselineY - barH;

          if (cachedBarGrad) {
            ctx.fillStyle = cachedBarGrad;
            drawRoundedBar(ctx, x, y, barW, barH, barW / 2);
          }

          if (playing && peaks[i] > 0.16) {
            const peakY = Math.max(1, baselineY - peaks[i] * maxUpH - 2.5);
            ctx.fillStyle = cachedPeakFill;
            drawRoundedBar(ctx, x, peakY, barW, 2, 1);
          }

          if (mirror && cachedReflGrad && maxMirrorH > 2) {
            const reflH = Math.max(2, val * maxMirrorH * 0.85);
            ctx.fillStyle = cachedReflGrad;
            drawRoundedBar(ctx, x, baselineY + 1.5, barW, reflH, barW / 2);
          }
        }
      }

      if (!frozenRef.current && (playing || maxEnergy >= 0.004)) {
        timerId = window.setTimeout(renderFrame, 66);
      } else {
        timerRunning = false;
      }
    };

    const wake = () => {
      if (disposed || timerRunning || frozenRef.current) return;
      timerRunning = true;
      lastDrawTime = 0;
      timerId = window.setTimeout(renderFrame, 0);
    };
    wakeRef.current = wake;

    const resize = () => {
      if (!wrap || !canvas) return;
      cssW = Math.max(120, wrap.clientWidth || 300);
      cssH = height;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      cachedBarGrad = null;
      cachedReflGrad = null;
      wake();
    };

    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(wrap);

    const unsubAudio = subscribeAudio?.((data) => {
      bandsRef.current = data.bands ?? [];
      if (frozenRef.current) return;
      const hasEnergy =
        (data.peakL ?? 0) > 0.004 ||
        (data.peakR ?? 0) > 0.004 ||
        (data.bands?.some((b) => Number(b) > 0.004) ?? false);
      if (playingRef.current || hasEnergy) {
        wake();
      }
    });

    return () => {
      disposed = true;
      if (timerId) window.clearTimeout(timerId);
      ro?.disconnect();
      unsubAudio?.();
    };
  }, [barCount, height, mirror, subscribeAudio]);

  return (
    <div ref={wrapRef} className={`w-full overflow-hidden ${className}`} style={{ height }}>
      <canvas ref={canvasRef} className="block w-full h-full" />
    </div>
  );
});

/** Spotify Liquid Glass desktop widget (~360x224px). */
export const SpotifyWidget = React.memo(function SpotifyWidget({
  media,
  audio,
  subscribeAudio,
  theme,
  ambientColor,
  frozen = false,
  ecoMode = 'balanced',
  onMediaAction,
  onSetVolume,
  onOpenSpotify,
}: SpotifyWidgetProps) {
  const [artMode, setArtMode] = useState<'card' | 'vinyl'>('card');
  const [visualMode, setVisualMode] = useState<'lyrics' | 'wave'>('lyrics');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [dragFraction, setDragFraction] = useState<number | null>(null);
  const [showVolume, setShowVolume] = useState(false);
  const [volumeHover, setVolumeHover] = useState(false);

  const seekTrackRef = useRef<HTMLDivElement | null>(null);
  const volumeTrackRef = useRef<HTMLDivElement | null>(null);

  const isLight = theme === 'light';
  const accentRgb = useMemo(() => parseAmbientRgb(ambientColor), [ambientColor]);

  const hasTrack = Boolean(
    media &&
      media.status !== 'Closed' &&
      !(media.status === 'Stopped' && !media.title)
  );
  const isPlaying = media?.status === 'Playing';
  const animationsAllowed = !frozen && ecoMode !== 'ultraLight';
  const { payload: lyricsPayload, loading: lyricsLoading } = useTrackLyrics(
    media,
    hasTrack && visualMode === 'lyrics',
  );
  const showLyricsStrip =
    visualMode === 'lyrics' &&
    (lyricsLoading ||
      Boolean(lyricsPayload?.instrumental) ||
      (lyricsPayload?.lines.length ?? 0) > 0);

  // Lightweight progress timer while playing (250ms when synced lyrics active, paused when frozen)
  useEffect(() => {
    setNowMs(Date.now());
    if (!isPlaying || frozen) return;
    const intervalMs = showLyricsStrip ? 250 : 500;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [isPlaying, frozen, showLyricsStrip, media?.positionSec, media?.updatedAt, media?.title]);

  const durationSec = Math.max(0, media?.durationSec ?? 0);
  const interpolatedSec = interpolateMediaPosition(media, nowMs);
  const displayPosSec =
    dragFraction !== null && durationSec > 0
      ? dragFraction * durationSec
      : interpolatedSec;
  const progressPct =
    durationSec > 0 ? Math.min(100, Math.max(0, (displayPosSec / durationSec) * 100)) : 0;

  const volumeLevel = Math.min(1, Math.max(0, audio?.volume ?? 0.65));
  const isMuted = Boolean(audio?.muted);

  const textPrimary = isLight ? 'text-[#0F172A]' : 'text-slate-50';
  const textSecondary = isLight ? 'text-[#0F172A]/70' : 'text-slate-100/72';
  const textMuted = isLight ? 'text-[#0F172A]/50' : 'text-slate-200/52';
  const pillSurface = isLight
    ? 'bg-white/45 hover:bg-white/65 border-white/70 text-[#0F172A] shadow-sm'
    : 'bg-white/12 hover:bg-white/22 border-white/20 text-white shadow-sm';
  const trackBg = isLight ? 'bg-slate-900/14' : 'bg-white/16';

  const calcFractionFromClientX = (el: HTMLDivElement | null, clientX: number) => {
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const handleSeekPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!durationSec) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragFraction(calcFractionFromClientX(seekTrackRef.current, e.clientX));
  };

  const handleSeekPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragFraction === null) return;
    setDragFraction(calcFractionFromClientX(seekTrackRef.current, e.clientX));
  };

  const handleSeekPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragFraction === null) return;
    const finalFrac = calcFractionFromClientX(seekTrackRef.current, e.clientX);
    setDragFraction(null);
    if (durationSec > 0) {
      onMediaAction('seek', Number((finalFrac * durationSec).toFixed(2)));
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleSeekPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    setDragFraction(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleSeekKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!durationSec) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(durationSec, displayPosSec + durationSec * 0.05);
      onMediaAction('seek', Number(next.toFixed(2)));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.max(0, displayPosSec - durationSec * 0.05);
      onMediaAction('seek', Number(next.toFixed(2)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onMediaAction('seek', 0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onMediaAction('seek', Number(durationSec.toFixed(2)));
    }
  };

  const handleVolumePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const nextVol = calcFractionFromClientX(volumeTrackRef.current, e.clientX);
    onSetVolume(Number(nextVol.toFixed(2)), false);
  };

  const handleVolumePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!(e.buttons & 1)) return;
    const nextVol = calcFractionFromClientX(volumeTrackRef.current, e.clientX);
    onSetVolume(Number(nextVol.toFixed(2)), false);
  };

  const handleVolumePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleVolumeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const base = isMuted ? 0 : volumeLevel;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(1, Math.round((base + 0.05) * 100) / 100);
      onSetVolume(next, next === 0);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.max(0, Math.round((base - 0.05) * 100) / 100);
      onSetVolume(next, next === 0);
    }
  };

  if (!hasTrack) {
    return (
      <div className="w-full h-full px-4 py-3.5 flex flex-col items-center justify-center text-center gap-2.5 select-none box-border overflow-hidden">
        <motion.div
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className="w-12 h-12 rounded-2xl flex items-center justify-center border"
          style={{
            background: rgba(DEFAULT_SPOTIFY_RGB, isLight ? 0.16 : 0.22),
            borderColor: isLight ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.22)',
          }}
        >
          <Music2 className={`w-6 h-6 ${isLight ? 'text-emerald-700' : 'text-emerald-300'}`} />
        </motion.div>

        <div className="space-y-0.5 max-w-[260px]">
          <p className={`text-[13.5px] font-semibold tracking-tight ${textPrimary}`}>
            Spotify chưa phát nhạc
          </p>
          <p className={`text-[11px] leading-snug ${textSecondary}`}>
            Mở Spotify để xem đĩa than, phổ âm thanh 16 dải và điều khiển nhanh.
          </p>
        </div>

        <motion.button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenSpotify();
          }}
          onPointerDown={(e) => e.stopPropagation()}
          whileHover={{ scale: 1.04 }}
          whileTap={{ scale: 0.95 }}
          transition={{ type: 'spring', stiffness: 420, damping: 26 }}
          className={`mt-0.5 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12px] font-semibold border cursor-pointer transition-colors ${pillSurface}`}
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span>Mở Spotify</span>
        </motion.button>
      </div>
    );
  }

  return (
    <div className="w-full h-full px-4 py-3.5 flex flex-col justify-between select-none box-border overflow-hidden">
      {/* Row 1: Artwork + Metadata */}
      <div className="flex items-center gap-3 min-w-0">
        <AlbumArtwork
          thumbnailBase64={media?.thumbnailBase64 ?? null}
          title={media?.title ?? 'Spotify'}
          isPlaying={Boolean(isPlaying)}
          animateSpin={animationsAllowed && Boolean(isPlaying)}
          mode={artMode}
          onToggleMode={() => setArtMode((m) => (m === 'card' ? 'vinyl' : 'card'))}
          size={66}
          accentRgb={accentRgb}
          theme={theme}
        />

        <div className="flex-1 min-w-0 flex flex-col justify-center">
          {/* Status badge */}
          <div className="flex items-center justify-between gap-2 mb-0.5">
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                isLight
                  ? 'bg-white/50 border-white/75 text-[#0F172A]/85'
                  : 'bg-white/10 border-white/18 text-white/90'
              }`}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  backgroundColor: isPlaying ? '#22c55e' : isLight ? '#64748b' : '#94a3b8',
                }}
              />
              {media?.isSpotify ? 'Spotify' : media?.sourceApp || 'Media'}
              <span className={`font-normal ${textMuted}`}>
                · {isPlaying ? 'Đang phát' : 'Tạm dừng'}
              </span>
            </span>

            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setVisualMode((prev) => (prev === 'lyrics' ? 'wave' : 'lyrics'));
              }}
              className={`px-2 py-0.5 rounded-full text-[9.5px] font-semibold border cursor-pointer transition-colors ${pillSurface}`}
              title={visualMode === 'lyrics' ? 'Chuyển sang sóng âm' : 'Chuyển sang lời bài hát'}
            >
              {visualMode === 'lyrics' ? 'Lời nhạc' : 'Sóng âm'}
            </button>
          </div>

          <MarqueeTitle
            text={media?.title || 'Không rõ bài hát'}
            active={animationsAllowed && Boolean(isPlaying)}
            className={`text-[14px] font-semibold tracking-tight leading-snug ${textPrimary}`}
          />

          <p className={`text-[12px] font-medium truncate leading-tight ${textSecondary}`}>
            {media?.artist || 'Nghệ sĩ chưa rõ'}
          </p>

          {media?.album ? (
            <p className={`text-[10.5px] truncate leading-tight mt-0.5 ${textMuted}`}>
              {media.album}
            </p>
          ) : null}
        </div>
      </div>

      {/* Row 2: Synced Lyrics Strip (with automatic or manual 16-band Audio Spectrum fallback) */}
      <div className="my-0.5">
        {showLyricsStrip ? (
          <SyncedLyricsView
            lines={lyricsPayload?.lines ?? []}
            synced={Boolean(lyricsPayload?.synced)}
            instrumental={Boolean(lyricsPayload?.instrumental)}
            loading={lyricsLoading}
            positionSec={displayPosSec}
            isPlaying={Boolean(isPlaying)}
            animate={animationsAllowed}
            accentColor={ambientColor}
            theme={theme}
            height={42}
            onSeek={(sec) => onMediaAction('seek', Number(sec.toFixed(2)))}
          />
        ) : (
          <AudioSpectrumCanvas
            bands={audio && 'bands' in audio ? audio.bands : undefined}
            subscribeAudio={subscribeAudio}
            isPlaying={Boolean(isPlaying)}
            frozen={!animationsAllowed}
            accentColor={ambientColor}
            theme={theme}
            height={40}
            barCount={16}
            mirror
          />
        )}
      </div>

      {/* Row 3: Smooth Seek Bar + Timestamps */}
      <div className="space-y-1">
        <div
          ref={seekTrackRef}
          role="slider"
          tabIndex={0}
          aria-label="Tiến độ bài hát"
          aria-valuemin={0}
          aria-valuemax={Math.round(durationSec)}
          aria-valuenow={Math.round(displayPosSec)}
          onPointerDown={handleSeekPointerDown}
          onPointerMove={handleSeekPointerMove}
          onPointerUp={handleSeekPointerUp}
          onPointerCancel={handleSeekPointerCancel}
          onLostPointerCapture={() => setDragFraction(null)}
          onKeyDown={handleSeekKeyDown}
          className="relative h-2.5 flex items-center cursor-pointer group touch-none focus-visible:outline-2 focus-visible:outline-sky-500 rounded-full"
        >
          <div className={`w-full h-1.5 rounded-full overflow-hidden ${trackBg}`}>
            <div
              className="w-full h-full rounded-full origin-left"
              style={{
                transform: `scaleX(${(progressPct / 100).toFixed(4)})`,
                background: `linear-gradient(90deg, ${rgba(accentRgb, 0.85)}, ${
                  isLight ? 'rgba(15,23,42,0.82)' : 'rgba(255,255,255,0.92)'
                })`,
              }}
            />
          </div>
          <div
            className="absolute w-2.5 h-2.5 rounded-full shadow-md opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none -translate-x-1/2"
            style={{
              left: `${progressPct}%`,
              backgroundColor: isLight ? '#0F172A' : '#FFFFFF',
              border: `2px solid ${rgba(accentRgb, 0.9)}`,
            }}
          />
        </div>

        <div className={`flex items-center justify-between text-[10.5px] font-medium tabular-nums ${textMuted}`}>
          <span>{formatTimeMmSs(displayPosSec)}</span>
          <span>{formatTimeMmSs(durationSec)}</span>
        </div>
      </div>

      {/* Row 4: Playback Controls + Inline Volume */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setArtMode((m) => (m === 'card' ? 'vinyl' : 'card'));
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className={`px-2 py-1 rounded-full text-[10px] font-medium border cursor-pointer transition-colors ${pillSurface}`}
          title="Đổi kiểu hiển thị đĩa than"
        >
          {artMode === 'vinyl' ? 'Đĩa than' : 'Bìa nhạc'}
        </button>

        {/* Transport buttons */}
        <div className="flex items-center gap-1.5">
          <motion.button
            type="button"
            aria-label="Bài trước"
            onClick={(e) => {
              e.stopPropagation();
              onMediaAction('prev');
            }}
            onPointerDown={(e) => e.stopPropagation()}
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.9 }}
            transition={{ type: 'spring', stiffness: 450, damping: 24 }}
            className={`w-7 h-7 rounded-full border flex items-center justify-center cursor-pointer transition-colors ${pillSurface}`}
          >
            <SkipBack className="w-3.5 h-3.5" />
          </motion.button>

          <motion.button
            type="button"
            aria-label={isPlaying ? 'Tạm dừng' : 'Phát'}
            onClick={(e) => {
              e.stopPropagation();
              onMediaAction('playPause');
            }}
            onPointerDown={(e) => e.stopPropagation()}
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.9 }}
            transition={{ type: 'spring', stiffness: 450, damping: 22 }}
            className="w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer shadow-md"
            style={{
              background: isLight
                ? 'linear-gradient(135deg, rgba(15,23,42,0.88), rgba(30,41,59,0.78))'
                : 'linear-gradient(135deg, rgba(255,255,255,0.92), rgba(226,232,240,0.82))',
              borderColor: isLight ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.65)',
              color: isLight ? '#F8FAFC' : '#0F172A',
            }}
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
            )}
          </motion.button>

          <motion.button
            type="button"
            aria-label="Bài tiếp theo"
            onClick={(e) => {
              e.stopPropagation();
              onMediaAction('next');
            }}
            onPointerDown={(e) => e.stopPropagation()}
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.9 }}
            transition={{ type: 'spring', stiffness: 450, damping: 24 }}
            className={`w-7 h-7 rounded-full border flex items-center justify-center cursor-pointer transition-colors ${pillSurface}`}
          >
            <SkipForward className="w-3.5 h-3.5" />
          </motion.button>
        </div>

        {/* Inline Volume Slider & Mute */}
        <div
          className={`flex items-center gap-1.5 px-2 py-1 rounded-full border transition-all ${pillSurface}`}
          onMouseEnter={() => setVolumeHover(true)}
          onMouseLeave={() => setVolumeHover(false)}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label={isMuted ? 'Bật tiếng' : 'Tắt tiếng'}
            onClick={(e) => {
              e.stopPropagation();
              if (!showVolume) setShowVolume(true);
              onSetVolume(undefined, !isMuted);
            }}
            className="flex items-center justify-center cursor-pointer focus:outline-none"
          >
            {isMuted || volumeLevel === 0 ? (
              <VolumeX className="w-3.5 h-3.5 opacity-75" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>

          <div
            ref={volumeTrackRef}
            role="slider"
            tabIndex={0}
            aria-label="Âm lượng"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((isMuted ? 0 : volumeLevel) * 100)}
            onPointerDown={handleVolumePointerDown}
            onPointerMove={handleVolumePointerMove}
            onPointerUp={handleVolumePointerUp}
            onPointerCancel={handleVolumePointerUp}
            onLostPointerCapture={() => {}}
            onKeyDown={handleVolumeKeyDown}
            className="relative h-3 flex items-center cursor-pointer touch-none transition-all duration-200 focus-visible:outline-2 focus-visible:outline-sky-500 rounded-full"
            style={{ width: showVolume || volumeHover ? 54 : 38 }}
          >
            <div className={`w-full h-1 rounded-full overflow-hidden ${trackBg}`}>
              <div
                className="h-full rounded-full"
                style={{
                  width: `${(isMuted ? 0 : volumeLevel) * 100}%`,
                  background: isLight ? '#0F172A' : '#FFFFFF',
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
