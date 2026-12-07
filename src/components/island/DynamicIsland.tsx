import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion, useAnimationControls } from 'framer-motion';
import {
  ArrowDown,
  ArrowUp,
  Battery,
  BatteryCharging,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Flame,
  Layers,
  Leaf,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Settings,
  SkipBack,
  SkipForward,
  Sparkles,
  Target,
  Volume2,
  VolumeX,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type {
  AppConfig,
  AudioSpectrumState,
  CityResult,
  DisplayInfo,
  LayoutPreset,
  LyricLine,
  MediaState,
  PomodoroPhase,
  PomodoroState,
  ResolvedTheme,
  SceneId,
  TelemetryState,
  ToastNotification,
  WidgetId,
  WorkspaceRuntimeState,
} from '../../lib/types';
import { formatBytesPerSec, formatTimeMmSs, interpolateMediaPosition } from '../../lib/formatters';
import {
  isInstrumentalInterlude,
  useExactLyricIndex,
  useTrackLyrics,
} from '../../lib/lyrics';
import { SyncedLyricsView } from '../widgets/SyncedLyricsView';
import { resolveIslandVisibilityState } from '../../lib/layout-utils';
import {
  resetPomodoro,
  switchPomodoroPhase,
  togglePomodoroRunning,
} from '../../lib/pomodoro';
import { ControlCenter } from '../controls/ControlCenter';
import {
  AlbumArtwork,
  AudioSpectrumCanvas,
  MarqueeTitle,
  parseAmbientRgb,
  rgba,
  type RgbColor,
} from '../widgets/SpotifyWidget';
import { shortenCpuName } from '../widgets/TelemetryWidget';

export interface DynamicIslandProps {
  media: MediaState | null;
  telemetry: TelemetryState | null;
  audio?:
    | AudioSpectrumState
    | Pick<AudioSpectrumState, 'volume' | 'muted' | 'mode'>
    | Pick<AudioSpectrumState, 'volume' | 'muted'>
    | null;
  subscribeAudio?: (cb: (data: AudioSpectrumState) => void) => () => void;
  pomodoro: PomodoroState;
  config: AppConfig;
  displays: DisplayInfo[];
  activeDisplay: DisplayInfo | null;
  theme: ResolvedTheme;
  ambientColor: string | null;
  obstructed?: boolean;
  edgePeeked?: boolean;
  forceOpenSettingsSignal: number;
  runtime?: WorkspaceRuntimeState | null;
  externalToast?: ToastNotification | null;
  onMediaAction: (action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number) => void;
  onSetVolume: (level?: number, mute?: boolean) => void;
  onUpdatePomodoro: (next: PomodoroState) => void;
  onUpdateConfig: (patch: Partial<AppConfig>) => void;
  onSwitchMonitor: (displayId: number) => void;
  onResetLayout: (preset: LayoutPreset) => void;
  onSearchCity: (query: string) => Promise<CityResult[]>;
  onSelectCity: (city: { name: string; country: string; lat: number; lon: number }) => void;
  onToggleWidget: (id: WidgetId) => void;
  onApplyScene?: (scene: Exclude<SceneId, 'custom'>) => void;
  onRestoreTaskbar?: () => void;
  onToggleStudio?: () => void;
  onToggleEco?: () => void;
  onHoverInteractive: (active: boolean) => void;
  onExpandedChange?: (expanded: boolean) => void;
  onPulseInteractiveChange?: (active: boolean) => void;
}

type IslandTab = 'music' | 'system' | 'focus' | 'settings';

type PulseKind =
  | 'track'
  | 'pomodoro'
  | 'power'
  | 'spike'
  | 'scene'
  | 'eco'
  | 'studio'
  | 'taskbar'
  | 'info';

interface PulseEvent {
  id: number;
  kind: PulseKind;
  title: string;
  subtitle: string;
  tab: IslandTab;
  peekOnTucked?: boolean;
}

const PHASE_LABELS: Record<PomodoroPhase, string> = {
  focus: 'Tập trung',
  shortBreak: 'Nghỉ ngắn',
  longBreak: 'Nghỉ dài',
};

// Apple iOS 18 / macOS Dynamic Island spring curves (response ~0.48s, dampingFraction ~0.76)
const EXPAND_SHELL_SPRING = {
  type: 'spring' as const,
  stiffness: 182,
  damping: 20.5,
  mass: 0.96,
};

const COLLAPSE_SHELL_SPRING = {
  type: 'spring' as const,
  stiffness: 215,
  damping: 23.5,
  mass: 0.92,
};

const PILL_MORPH_SPRING = {
  type: 'spring' as const,
  stiffness: 235,
  damping: 22.5,
  mass: 0.88,
};

const WATERFALL_LAYER_SPRING = {
  type: 'spring' as const,
  stiffness: 240,
  damping: 22,
  mass: 0.85,
};

const CONTINUUM_STAGE_SPRING = {
  type: 'spring' as const,
  stiffness: 245,
  damping: 23,
  mass: 0.84,
};

const LYRIC_MORPH_SPRING = {
  type: 'spring' as const,
  stiffness: 320,
  damping: 26,
  mass: 0.8,
};

const SPRING = {
  type: 'spring' as const,
  stiffness: 380,
  damping: 30,
  mass: 0.8,
};

export const COMPACT_LYRIC_MIN_WIDTH = 256;
export const COMPACT_LYRIC_MAX_WIDTH = 448;
const COMPACT_LYRIC_QUANTIZE_STEP = 8;
const MAX_PILL_TEXT_VIEWPORT_PX = 340;

/** Estimates rendered pixel width of a 12px semibold lyric phrase across Latin/Vietnamese/CJK glyphs. */
export function estimateLyricTextWidthPx(text: string): number {
  if (!text) return 0;
  let px = 0;
  for (const ch of text) {
    if (ch === ' ' || ch === '\t') {
      px += 3.4;
    } else if (/[.,!?;:'"()[\]|iIl1]/.test(ch)) {
      px += 3.8;
    } else if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/.test(ch)) {
      px += 12.2;
    } else if (/[MW@#%&]/.test(ch) || (ch >= 'A' && ch <= 'Z')) {
      px += 7.8;
    } else {
      px += 6.7;
    }
  }
  return px;
}

/**
 * Computes an organic, 8px-quantized compact pill width between 256px and 448px
 * adapted to the real measured or estimated active lyric phrase length
 * (falling back to 256px during intro/interlude).
 */
export function computeCompactLyricPillWidth(
  lyricText: string | null | undefined,
  isEcoUltraLight = false,
  measuredTextPx?: number | null,
): number {
  const trimmed = lyricText?.trim() ?? '';
  if (!trimmed) {
    return COMPACT_LYRIC_MIN_WIDTH;
  }
  const chromePx = isEcoUltraLight ? 132 : 116;
  const textPx =
    typeof measuredTextPx === 'number' && Number.isFinite(measuredTextPx) && measuredTextPx > 0
      ? measuredTextPx
      : estimateLyricTextWidthPx(trimmed);
  const rawWidth = chromePx + textPx;
  const quantized =
    Math.round(rawWidth / COMPACT_LYRIC_QUANTIZE_STEP) * COMPACT_LYRIC_QUANTIZE_STEP;
  return Math.min(COMPACT_LYRIC_MAX_WIDTH, Math.max(COMPACT_LYRIC_MIN_WIDTH, quantized));
}

/**
 * Computes normalized [0..1] vocal progress across the active lyric line, defensively reading
 * optional `endTimeSec` and word-level `words` timestamps when provided by enhanced LRC parsers.
 */
export function computeLyricLineProgress(
  lines: readonly LyricLine[],
  activeIdx: number,
  positionSec: number,
  trackDurationSec = 0,
): number {
  if (activeIdx < 0 || activeIdx >= lines.length || !Number.isFinite(positionSec)) {
    return 0;
  }
  const rawLine = lines[activeIdx];
  const enhanced = rawLine as {
    endTimeSec?: number;
    words?: Array<{ timeSec: number; endTimeSec?: number; text: string }>;
  };
  const startSec = rawLine.timeSec;
  const nextLineSec = lines[activeIdx + 1]?.timeSec;
  const naturalCapSec = startSec + Math.max(3.5, Math.min(11, rawLine.text.length * 0.14));

  let endSec: number;
  if (typeof enhanced.endTimeSec === 'number' && enhanced.endTimeSec > startSec) {
    endSec = enhanced.endTimeSec;
  } else if (typeof nextLineSec === 'number' && nextLineSec > startSec) {
    endSec = nextLineSec - startSec > 12 ? naturalCapSec : nextLineSec;
  } else if (trackDurationSec > startSec) {
    endSec = Math.min(trackDurationSec, naturalCapSec);
  } else {
    endSec = startSec + 5;
  }

  const words = enhanced.words;
  if (Array.isArray(words) && words.length > 0) {
    const totalChars = Math.max(
      1,
      words.reduce((sum, w) => sum + (w.text?.length || 1), 0),
    );
    let completedChars = 0;
    for (let i = 0; i < words.length; i += 1) {
      const w = words[i];
      const wLen = w.text?.length || 1;
      const wStart = w.timeSec;
      const nextWordStart = words[i + 1]?.timeSec;
      const wEnd =
        typeof w.endTimeSec === 'number' && w.endTimeSec > wStart
          ? w.endTimeSec
          : typeof nextWordStart === 'number' && nextWordStart > wStart
            ? nextWordStart
            : Math.max(wStart + 0.25, endSec);
      if (positionSec <= wStart) {
        return Math.min(1, Math.max(0, completedChars / totalChars));
      }
      if (positionSec < wEnd) {
        const frac = (positionSec - wStart) / Math.max(0.05, wEnd - wStart);
        return Math.min(1, Math.max(0, (completedChars + frac * wLen) / totalChars));
      }
      completedChars += wLen;
    }
    return 1;
  }

  const spanSec = Math.max(0.25, endSec - startSec);
  return Math.min(1, Math.max(0, (positionSec - startSec) / spanSec));
}

const MINI_BAR_INDICES = [1, 4, 7, 10, 13];

/** 5 live mini audio bars updating DOM transform directly via subscribeAudio with zero React re-renders. */
const MiniAudioBars = React.memo(function MiniAudioBars({
  bands,
  subscribeAudio,
  accentColor,
  isLight,
  frozen = false,
}: {
  bands?: number[] | null;
  subscribeAudio?: (cb: (data: AudioSpectrumState) => void) => () => void;
  accentColor: string | null;
  isLight: boolean;
  frozen?: boolean;
}) {
  const rgb = useMemo(() => parseAmbientRgb(accentColor), [accentColor]);
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);

  const applyBands = useCallback((src?: number[] | null) => {
    MINI_BAR_INDICES.forEach((idx, i) => {
      const el = barRefs.current[i];
      if (!el) return;
      const raw = src && src.length > idx ? Math.max(0, Number(src[idx]) || 0) : 0.25 + (i % 3) * 0.18;
      const boosted = raw > 0 ? Math.min(1, Math.pow(raw, 0.65) * 1.15) : 0.18;
      const scale = Math.min(1, Math.max(0.22, boosted));
      el.style.transform = `scaleY(${scale.toFixed(3)})`;
    });
  }, []);

  useEffect(() => {
    if (!subscribeAudio || frozen) {
      applyBands(bands);
    }
  }, [bands, subscribeAudio, frozen, applyBands]);

  useEffect(() => {
    if (!subscribeAudio || frozen) return;
    return subscribeAudio((data) => {
      applyBands(data.bands);
    });
  }, [subscribeAudio, frozen, applyBands]);

  const barColor = isLight
    ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.92)`
    : `rgba(${Math.min(255, rgb.r + 70)}, ${Math.min(255, rgb.g + 70)}, ${Math.min(255, rgb.b + 70)}, 0.96)`;

  return (
    <div
      data-mini-audio-bars="true"
      aria-hidden="true"
      className="flex items-end gap-[2.5px] h-3.5 px-0.5 flex-shrink-0"
    >
      {MINI_BAR_INDICES.map((idx, i) => (
        <span
          key={idx}
          ref={(el) => {
            barRefs.current[i] = el;
          }}
          className="w-[2.5px] h-3.5 rounded-full origin-bottom"
          style={{
            backgroundColor: barColor,
            transform: `scaleY(${(0.28 + (i % 3) * 0.2).toFixed(2)})`,
          }}
        />
      ))}
    </div>
  );
});

interface CompactIslandLyricTickerProps {
  media: MediaState;
  lines: readonly LyricLine[];
  activeIdx: number;
  lyricText: string | null;
  lyricsArmed: boolean;
  isPlaying: boolean;
  disableMotion: boolean;
  isMaxWidthPill: boolean;
  accentRgb: RgbColor;
  isLight: boolean;
}

/**
 * macOS / iOS Dynamic Island compact Now Playing lyric ticker:
 * - Optical blur-morph spring transitions between vocal phrases (disabled in Eco / frozen modes)
 * - 60fps direct-DOM karaoke highlight sweep & overflow auto-pan with 0 React re-renders
 * - Apple 3-dot staggered breathing wave + track title during pre-vocal intro / interlude
 */
const CompactIslandLyricTicker = React.memo(function CompactIslandLyricTicker({
  media,
  lines,
  activeIdx,
  lyricText,
  lyricsArmed,
  isPlaying,
  disableMotion,
  isMaxWidthPill,
  accentRgb,
  isLight,
}: CompactIslandLyricTickerProps) {
  const morphRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const textSpanRef = useRef<HTMLSpanElement | null>(null);
  const mediaRef = useRef(media);
  const linesRef = useRef(lines);
  mediaRef.current = media;
  linesRef.current = lines;

  const hasActiveVocal = Boolean(lyricsArmed && lyricText && activeIdx >= 0);
  const isInterlude = Boolean(lyricsArmed && !lyricText);

  const dotAccentColor = isLight
    ? `rgb(${Math.max(12, accentRgb.r - 18)}, ${Math.max(18, accentRgb.g - 18)}, ${Math.max(30, accentRgb.b - 10)})`
    : `rgb(${Math.min(255, accentRgb.r + 75)}, ${Math.min(255, accentRgb.g + 75)}, ${Math.min(255, accentRgb.b + 75)})`;

  const sungColor = isLight ? '#0F172A' : '#FFFFFF';
  const crestColor = isLight
    ? `rgb(${Math.max(10, accentRgb.r - 35)}, ${Math.max(15, accentRgb.g - 35)}, ${Math.max(25, accentRgb.b - 25)})`
    : `rgb(${Math.min(255, accentRgb.r + 115)}, ${Math.min(255, accentRgb.g + 115)}, ${Math.min(255, accentRgb.b + 115)})`;
  const unsungColor = isLight ? 'rgba(15, 23, 42, 0.56)' : 'rgba(248, 250, 252, 0.60)';

  useEffect(() => {
    if (disableMotion && morphRef.current) {
      morphRef.current.style.removeProperty('filter');
    }
  }, [disableMotion, activeIdx, lyricText]);

  useEffect(() => {
    const clearDirectStyles = () => {
      const spanEl = textSpanRef.current;
      const viewportEl = viewportRef.current;
      if (spanEl) {
        spanEl.style.backgroundImage = '';
        spanEl.style.removeProperty('-webkit-background-clip');
        spanEl.style.removeProperty('background-clip');
        spanEl.style.removeProperty('-webkit-text-fill-color');
        spanEl.style.textShadow = '';
        spanEl.style.transform = '';
      }
      if (viewportEl) {
        viewportEl.style.removeProperty('mask-image');
        viewportEl.style.removeProperty('-webkit-mask-image');
      }
    };

    if (!hasActiveVocal || !lyricText || !isPlaying || disableMotion) {
      clearDirectStyles();
      return;
    }

    let rafId: number | null = null;
    let cancelled = false;

    const updateFrame = () => {
      if (cancelled) return;
      const currentSpan = textSpanRef.current;
      const currentViewport = viewportRef.current;
      if (currentSpan && currentViewport) {
        const posSec = interpolateMediaPosition(mediaRef.current, Date.now());
        const durSec = Math.max(0, mediaRef.current?.durationSec ?? 0);
        const progress = computeLyricLineProgress(linesRef.current, activeIdx, posSec, durSec);

        // 1. Direct-DOM Karaoke Vocal Highlight Sweep
        const pct = Math.min(100, Math.max(0, progress * 100));
        const feather = Math.min(100, pct + 11);
        currentSpan.style.backgroundImage = `linear-gradient(90deg, ${sungColor} 0%, ${crestColor} ${pct.toFixed(1)}%, ${unsungColor} ${feather.toFixed(1)}%, ${unsungColor} 100%)`;
        currentSpan.style.setProperty('-webkit-background-clip', 'text');
        currentSpan.style.backgroundClip = 'text';
        currentSpan.style.setProperty('-webkit-text-fill-color', 'transparent');
        currentSpan.style.textShadow = `0 0 12px rgba(${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}, ${(0.16 + 0.16 * progress).toFixed(2)})`;

        // 2. Horizontal Auto-Pan inside soft edge-masked container ONLY when overflowing 416px max pill
        let overflowPx = 0;
        if (isMaxWidthPill) {
          const scrollW = currentSpan.scrollWidth;
          const clientW = currentViewport.clientWidth;
          if (scrollW > 0 && clientW > 0) {
            const pillEl = currentViewport.closest<HTMLElement>('[data-island-surface="true"]');
            const pillRectW = pillEl?.getBoundingClientRect().width ?? 0;
            const effectiveClientW =
              pillRectW > 0 && pillRectW < COMPACT_LYRIC_MAX_WIDTH - 16
                ? Math.max(clientW, MAX_PILL_TEXT_VIEWPORT_PX)
                : clientW;
            overflowPx = Math.max(0, Math.ceil(scrollW - effectiveClientW));
          } else {
            overflowPx = Math.max(
              0,
              Math.ceil(estimateLyricTextWidthPx(lyricText) - MAX_PILL_TEXT_VIEWPORT_PX),
            );
          }
        }

        if (overflowPx > 4) {
          const panFrac = Math.min(1, Math.max(0, (progress - 0.14) / 0.74));
          const panPx = panFrac * (overflowPx + 6);
          const edgeMask =
            'linear-gradient(90deg, transparent 0%, black 4%, black 94%, transparent 100%)';
          currentViewport.style.maskImage = edgeMask;
          currentViewport.style.setProperty('-webkit-mask-image', edgeMask);
          currentSpan.style.transform = `translate3d(-${panPx.toFixed(2)}px, 0, 0)`;
        } else {
          currentViewport.style.removeProperty('mask-image');
          currentViewport.style.removeProperty('-webkit-mask-image');
          currentSpan.style.transform = '';
        }
      }
      rafId = window.requestAnimationFrame(updateFrame);
    };

    updateFrame();

    return () => {
      cancelled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [
    hasActiveVocal,
    activeIdx,
    lyricText,
    isPlaying,
    disableMotion,
    isMaxWidthPill,
    media.positionSec,
    media.updatedAt,
    sungColor,
    crestColor,
    unsungColor,
    accentRgb.r,
    accentRgb.g,
    accentRgb.b,
  ]);

  const morphKey = hasActiveVocal
    ? `lyric-${activeIdx}-${lyricText}`
    : `title-${media.title}`;

  const renderContent = () => {
    if (hasActiveVocal && lyricText) {
      return (
        <div
          ref={viewportRef}
          data-lyric-viewport="true"
          className="w-full overflow-hidden"
        >
          <span
            ref={textSpanRef}
            data-compact-lyric="true"
            title={lyricText}
            className={`text-[12px] font-semibold tracking-tight leading-snug ${
              disableMotion || !isPlaying ? 'block truncate' : 'inline-block whitespace-nowrap'
            }`}
          >
            {lyricText}
          </span>
        </div>
      );
    }

    if (isInterlude) {
      return (
        <div
          className="w-full flex items-center gap-1.5 min-w-0 overflow-hidden"
          title={media.title}
        >
          <span
            data-lyrics-interlude="true"
            aria-hidden="true"
            className="inline-flex items-center gap-[3px] flex-shrink-0"
          >
            {[0, 1, 2].map((dotIdx) =>
              disableMotion ? (
                <span
                  key={dotIdx}
                  className="w-[4px] h-[4px] rounded-full"
                  style={{ backgroundColor: dotAccentColor, opacity: 0.85 }}
                />
              ) : (
                <motion.span
                  key={dotIdx}
                  className="w-[4px] h-[4px] rounded-full"
                  style={{ backgroundColor: dotAccentColor }}
                  animate={{
                    opacity: [0.32, 1, 0.32],
                    scale: [0.82, 1.22, 0.82],
                    y: [0.6, -1.1, 0.6],
                  }}
                  transition={{
                    duration: 1.15,
                    repeat: Infinity,
                    delay: dotIdx * 0.18,
                    ease: 'easeInOut',
                  }}
                />
              ),
            )}
          </span>
          <span className="text-[12px] font-semibold tracking-tight truncate min-w-0 flex-1">
            {media.title}
          </span>
        </div>
      );
    }

    return (
      <span
        title={media.title}
        className="block text-[12px] font-semibold tracking-tight truncate"
      >
        {media.title}
      </span>
    );
  };

  if (disableMotion) {
    return (
      <div className="flex-1 min-w-0 overflow-hidden text-left">
        <div data-lyric-morph-key={morphKey} className="w-full min-w-0">
          {renderContent()}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 overflow-hidden text-left">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          ref={morphRef}
          key={morphKey}
          data-lyric-morph-key={morphKey}
          initial={{ opacity: 0, y: 12, scale: 0.92, filter: 'blur(6px)' }}
          animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, y: -12, scale: 0.93, filter: 'blur(6px)' }}
          transition={LYRIC_MORPH_SPRING}
          className="w-full min-w-0"
        >
          {renderContent()}
        </motion.div>
      </AnimatePresence>
    </div>
  );
});

/** Apple Liquid Glass Dynamic Island centered inside the 520x380 overlay window. */
export const DynamicIsland = React.memo(function DynamicIsland({
  media,
  telemetry,
  audio,
  subscribeAudio,
  pomodoro,
  config,
  displays,
  activeDisplay,
  theme,
  ambientColor,
  obstructed = false,
  edgePeeked = false,
  forceOpenSettingsSignal,
  runtime = null,
  externalToast = null,
  onMediaAction,
  onSetVolume,
  onUpdatePomodoro,
  onUpdateConfig,
  onSwitchMonitor,
  onResetLayout,
  onSearchCity,
  onSelectCity,
  onToggleWidget,
  onApplyScene,
  onRestoreTaskbar,
  onToggleStudio,
  onToggleEco,
  onHoverInteractive,
  onExpandedChange,
  onPulseInteractiveChange,
}: DynamicIslandProps) {
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<IslandTab>('music');
  const [pulse, setPulse] = useState<PulseEvent | null>(null);
  const [artMode, setArtMode] = useState<'card' | 'vinyl'>('card');
  const [musicVisualMode, setMusicVisualMode] = useState<'lyrics' | 'wave'>('lyrics');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [seekFraction, setSeekFraction] = useState<number | null>(null);
  const [browserPeeked, setBrowserPeeked] = useState(false);
  const [pillHovered, setPillHovered] = useState(false);
  const [pillPressed, setPillPressed] = useState(false);
  const [measuredLyricPx, setMeasuredLyricPx] = useState<number | null>(null);
  const [expandShimmerGen, setExpandShimmerGen] = useState(0);
  const wasExpandedRef = useRef(false);

  const isElectron = typeof window !== 'undefined' && Boolean(window.liquidAPI);
  const pointerInsideRef = useRef(false);
  const draggingRef = useRef(false);
  const leaveTimerRef = useRef<number | null>(null);
  const browserPeekLeaveRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const lastExternalToastIdRef = useRef<number | null>(null);
  const seekBarRef = useRef<HTMLDivElement | null>(null);
  const volBarRef = useRef<HTMLDivElement | null>(null);
  const lyricMeasureRef = useRef<HTMLSpanElement | null>(null);
  const liquidDeformControls = useAnimationControls();

  const isEcoUltraLight = runtime?.effectivePerformanceMode === 'ultraLight';

  const visibilityState = resolveIslandVisibilityState(
    config.islandMode,
    obstructed,
    edgePeeked || browserPeeked || Boolean(pulse?.peekOnTucked),
    expanded
  );
  const isHidden = visibilityState === 'hidden';
  const isTucked = visibilityState === 'tucked';

  // Refs for detecting Live Activity Pulse events without firing on initial mount
  const prevTrackRef = useRef<string | null>(null);
  const prevCompletedRef = useRef<number | null>(null);
  const prevPhaseRef = useRef<PomodoroPhase>(pomodoro.phase);
  const prevRunningRef = useRef<boolean>(pomodoro.running);
  const prevAcRef = useRef<boolean | null>(null);
  const prevSpikeRef = useRef<boolean>(false);
  const lastSpikeAtRef = useRef<number>(0);

  const isLight = theme === 'light';
  const accentRgb = useMemo(() => parseAmbientRgb(ambientColor), [ambientColor]);
  const isPlaying = media?.status === 'Playing';
  const hasTrack = Boolean(
    media && media.status !== 'Closed' && !(media.status === 'Stopped' && !media.title)
  );
  const { payload: lyricsPayload, loading: lyricsLoading } = useTrackLyrics(
    media,
    hasTrack && !isHidden && musicVisualMode === 'lyrics',
  );
  const lyricsLines = lyricsPayload?.lines ?? [];
  const hasLoadedLyrics = lyricsLines.length > 0;
  const showExpandedLyrics =
    musicVisualMode === 'lyrics' &&
    (lyricsLoading || Boolean(lyricsPayload?.instrumental) || hasLoadedLyrics);
  const compactLyricIdx = useExactLyricIndex(
    media,
    lyricsLines,
    isHidden || isTucked || expanded || !isPlaying || musicVisualMode !== 'lyrics',
  );
  const compactPosSec = media ? interpolateMediaPosition(media, Date.now()) : 0;
  const compactMidSongInterlude =
    isPlaying &&
    musicVisualMode === 'lyrics' &&
    compactLyricIdx >= 0 &&
    isInstrumentalInterlude(lyricsLines, compactLyricIdx, compactPosSec);
  const rawCompactLyricText =
    isPlaying && musicVisualMode === 'lyrics' && compactLyricIdx >= 0 && !compactMidSongInterlude
      ? lyricsLines[compactLyricIdx]?.text?.trim() ?? ''
      : '';
  const compactLyricText = rawCompactLyricText.length > 0 ? rawCompactLyricText : null;
  const isCompactLyricsArmed = Boolean(
    isPlaying && musicVisualMode === 'lyrics' && hasLoadedLyrics,
  );

  // Measure actual rendered pixel width of the active lyric phrase in WebView2 (falls back in JSDOM)
  useLayoutEffect(() => {
    if (!compactLyricText) {
      setMeasuredLyricPx(null);
      return;
    }
    const el = lyricMeasureRef.current;
    if (!el) {
      setMeasuredLyricPx(null);
      return;
    }
    el.textContent = compactLyricText;
    const w = Math.ceil(el.scrollWidth || el.getBoundingClientRect().width);
    el.textContent = '';
    setMeasuredLyricPx(w > 0 ? w : null);
  }, [compactLyricText]);

  const compactPillWidth = isCompactLyricsArmed
    ? computeCompactLyricPillWidth(compactLyricText, isEcoUltraLight, measuredLyricPx)
    : isEcoUltraLight
      ? 248
      : 232;
  const compactPillHeight = isCompactLyricsArmed && compactLyricText ? 40 : 38;

  // CRITICAL: Dynamic Island is a TOPMOST floating hardware-like pill above windows.
  // Never freeze its spring morphing just because `runtime.frozen` (desktop wallpaper occluded) is true!
  // Only disable Island animations in Eco Ultra-Light, fullscreen exclusive games, or when hidden/disabled.
  const isIslandSuspended =
    isHidden || Boolean(runtime?.fullscreenActive) || runtime?.studioEnabled === false;
  const disableIslandMotion = isEcoUltraLight || isIslandSuspended;
  const disableCompactTickerMotion = disableIslandMotion || isTucked;

  // Clock tick for compact idle state & expanded media seek-bar interpolation
  useEffect(() => {
    const intervalMs = expanded && activeTab === 'music' && isPlaying ? 500 : 5000;
    const id = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [expanded, activeTab, isPlaying]);

  // Notify main process when expanded state changes so edge-peek watcher stays synchronized
  useEffect(() => {
    onExpandedChange?.(expanded);
  }, [expanded, onExpandedChange]);

  // Synchronize interactive click-through state safely with immediate release on explicit collapse
  const syncInteractive = useCallback(
    (forceActive?: boolean) => {
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
      if (forceActive === false || isHidden || isTucked) {
        pointerInsideRef.current = false;
        onHoverInteractive(false);
        return;
      }
      if (forceActive === true || expanded || draggingRef.current || pointerInsideRef.current) {
        onHoverInteractive(true);
      } else {
        leaveTimerRef.current = window.setTimeout(() => {
          leaveTimerRef.current = null;
          if (!expanded && !draggingRef.current && !pointerInsideRef.current) {
            onHoverInteractive(false);
          }
        }, 120);
      }
    },
    [expanded, isHidden, isTucked, onHoverInteractive]
  );

  const collapseIsland = useCallback(() => {
    pointerInsideRef.current = false;
    draggingRef.current = false;
    setPillHovered(false);
    setPillPressed(false);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = null;
    }
    setPulse(null);
    setExpanded(false);
    syncInteractive(false);
  }, [syncInteractive]);

  // Immediately collapse & release mouse capture when user turns off Dynamic Island ('hidden')
  const prevIslandModeRef = useRef(config.islandMode);
  useEffect(() => {
    if (config.islandMode !== prevIslandModeRef.current) {
      const prev = prevIslandModeRef.current;
      prevIslandModeRef.current = config.islandMode;
      if (config.islandMode === 'hidden' && prev !== 'hidden') {
        collapseIsland();
      }
    }
  }, [config.islandMode, collapseIsland]);

  // Immediately enable mouse capture when main process triggers top-edge peek
  useEffect(() => {
    if (edgePeeked && !isHidden) {
      onHoverInteractive(true);
    }
  }, [edgePeeked, isHidden, onHoverInteractive]);

  useEffect(() => {
    syncInteractive();
  }, [expanded, isHidden, isTucked, syncInteractive]);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
      if (browserPeekLeaveRef.current !== null) window.clearTimeout(browserPeekLeaveRef.current);
      if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    };
  }, []);

  // Open settings tab when tray / IPC triggers forceOpenSettingsSignal
  const prevSignalRef = useRef(forceOpenSettingsSignal);
  useEffect(() => {
    if (forceOpenSettingsSignal > prevSignalRef.current) {
      prevSignalRef.current = forceOpenSettingsSignal;
      setActiveTab('settings');
      setExpanded(true);
      onHoverInteractive(true);
    }
  }, [forceOpenSettingsSignal, onHoverInteractive]);

  // Collapse on Escape key
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') collapseIsland();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded, collapseIsland]);

  const triggerPulse = useCallback((event: Omit<PulseEvent, 'id'>, durationMs: number = 3500) => {
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    setPulse({ ...event, id: Date.now() });
    pulseTimerRef.current = window.setTimeout(() => {
      setPulse(null);
      pulseTimerRef.current = null;
    }, durationMs);
  }, []);

  // Pulse 0: External toast from main process / Dock / hotkeys (2.6s, peeks briefly even if tucked)
  useEffect(() => {
    if (!externalToast || externalToast.id === lastExternalToastIdRef.current) {
      return;
    }
    lastExternalToastIdRef.current = externalToast.id;
    const defaultSubtitle: Record<ToastNotification['kind'], string> = {
      scene: 'Đã áp dụng không gian làm việc',
      eco: 'Smart Eco Engine',
      studio: 'Liquid Desktop Studio',
      taskbar: 'Windows 11 Taskbar',
      info: 'Liquid Studio',
    };
    triggerPulse(
      {
        kind: externalToast.kind,
        title: externalToast.title,
        subtitle: externalToast.subtitle || defaultSubtitle[externalToast.kind],
        tab: 'settings',
        peekOnTucked: true,
      },
      2600
    );
  }, [externalToast, triggerPulse]);

  // Pulse 1: Track title change
  useEffect(() => {
    const title = media?.title?.trim() || '';
    if (prevTrackRef.current === null) {
      prevTrackRef.current = title;
      return;
    }
    if (title && title !== prevTrackRef.current && media?.status === 'Playing') {
      prevTrackRef.current = title;
      triggerPulse({
        kind: 'track',
        title,
        subtitle: media.artist || 'Spotify',
        tab: 'music',
      });
    } else if (title !== prevTrackRef.current) {
      prevTrackRef.current = title;
    }
  }, [media?.title, media?.artist, media?.status, triggerPulse]);

  // Pulse 2: Pomodoro phase completion
  useEffect(() => {
    if (prevCompletedRef.current === null) {
      prevCompletedRef.current = pomodoro.completedToday;
      prevPhaseRef.current = pomodoro.phase;
      prevRunningRef.current = pomodoro.running;
      return;
    }
    const focusCompleted = pomodoro.completedToday > prevCompletedRef.current;
    const breakCompleted =
      prevPhaseRef.current !== 'focus' &&
      pomodoro.phase === 'focus' &&
      prevRunningRef.current &&
      !pomodoro.running &&
      pomodoro.remainingSec === pomodoro.totalSec;

    if (focusCompleted || breakCompleted) {
      triggerPulse({
        kind: 'pomodoro',
        title: focusCompleted ? 'Hoàn thành phiên tập trung!' : 'Hết giờ nghỉ!',
        subtitle: `Chuyển sang ${PHASE_LABELS[pomodoro.phase]}`,
        tab: 'focus',
      });
    }
    prevCompletedRef.current = pomodoro.completedToday;
    prevPhaseRef.current = pomodoro.phase;
    prevRunningRef.current = pomodoro.running;
  }, [pomodoro.completedToday, pomodoro.phase, pomodoro.running, pomodoro.remainingSec, pomodoro.totalSec, triggerPulse]);

  // Pulse 3 & 4: Charger connect/disconnect + CPU/GPU > 85% spike
  useEffect(() => {
    if (!telemetry) return;

    if (telemetry.batteryPercent >= 0) {
      const acConnected = Boolean(telemetry.batteryAcOnline || telemetry.batteryCharging);
      if (prevAcRef.current === null) {
        prevAcRef.current = acConnected;
      } else if (acConnected !== prevAcRef.current) {
        prevAcRef.current = acConnected;
        triggerPulse({
          kind: 'power',
          title: acConnected ? 'Đã cắm nguồn sạc' : 'Đang sử dụng pin',
          subtitle: `${Math.round(telemetry.batteryPercent)}% pin`,
          tab: 'system',
        });
      }
    }

    const isSpiking = telemetry.cpuPercent > 85 || telemetry.gpuPercent > 85;
    const now = Date.now();
    if (isSpiking && !prevSpikeRef.current && now - lastSpikeAtRef.current > 15000) {
      lastSpikeAtRef.current = now;
      const isCpu = telemetry.cpuPercent >= telemetry.gpuPercent;
      triggerPulse({
        kind: 'spike',
        title: isCpu
          ? `CPU tải cao ${Math.round(telemetry.cpuPercent)}%`
          : `GPU tải cao ${Math.round(telemetry.gpuPercent)}%`,
        subtitle: shortenCpuName(telemetry.cpuName),
        tab: 'system',
      });
    }
    prevSpikeRef.current = isSpiking;
  }, [telemetry, triggerPulse]);

  const activeTodo = useMemo(
    () => config.todos.find((t) => t.id === pomodoro.activeTaskId && !t.done) ?? null,
    [config.todos, pomodoro.activeTaskId]
  );

  const handlePomodoroToggle = () => {
    onUpdatePomodoro(togglePomodoroRunning(pomodoro));
  };

  const handlePomodoroPhase = (phase: PomodoroPhase) => {
    onUpdatePomodoro(switchPomodoroPhase(pomodoro, phase, config.pomodoroDurations));
  };

  const handlePomodoroReset = () => {
    onUpdatePomodoro(resetPomodoro(pomodoro, config.pomodoroDurations));
  };

  const formattedClock = useMemo(() => {
    const d = new Date(nowMs);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }, [nowMs]);

  const durationSec = Math.max(0, media?.durationSec ?? 0);
  const displayPosSec =
    seekFraction !== null && durationSec > 0
      ? seekFraction * durationSec
      : interpolateMediaPosition(media, nowMs);
  const progressPct =
    durationSec > 0 ? Math.min(100, Math.max(0, (displayPosSec / durationSec) * 100)) : 0;

  const volumeLevel = Math.min(1, Math.max(0, audio?.volume ?? 0.65));
  const isMuted = Boolean(audio?.muted);

  const calcFrac = (el: HTMLDivElement | null, clientX: number) => {
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0;
  };

  const isVocalsActive = Boolean(!isHidden && !expanded && !isTucked && !pulse && compactLyricText);

  // Adaptive Liquid Glass Styling (no backdropFilter on transparent Electron overlay)
  const glassSurfaceStyle: React.CSSProperties = isLight
    ? {
        background: isVocalsActive
          ? `radial-gradient(115% 145% at 14% 50%, ${rgba(accentRgb, 0.20)} 0%, rgba(255, 255, 255, 0) 58%), linear-gradient(155deg, rgba(255, 255, 255, 0.95) 0%, rgba(244, 247, 252, 0.90) 60%, ${rgba(accentRgb, 0.20)} 100%)`
          : `linear-gradient(155deg, rgba(255, 255, 255, 0.94) 0%, rgba(244, 247, 252, 0.88) 60%, ${
              isPlaying || expanded ? rgba(accentRgb, 0.16) : 'rgba(235, 240, 248, 0.90)'
            } 100%)`,
        borderStyle: 'solid',
        borderWidth: '1px',
        borderColor: 'rgba(255, 255, 255, 0.90)',
        boxShadow: isVocalsActive
          ? `0 10px 26px -8px rgba(15, 23, 42, 0.22), 0 6px 20px -8px ${rgba(accentRgb, 0.26)}, inset 0 1px 0 rgba(255, 255, 255, 0.96), inset 0 -1px 0 rgba(15, 23, 42, 0.08), inset 0 0 14px ${rgba(accentRgb, 0.18)}`
          : '0 10px 26px -8px rgba(15, 23, 42, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.96), inset 0 -1px 0 rgba(15, 23, 42, 0.08)',
        color: '#0F172A',
      }
    : {
        background: isVocalsActive
          ? `radial-gradient(115% 145% at 14% 50%, ${rgba(accentRgb, 0.22)} 0%, rgba(0, 0, 0, 0) 58%), linear-gradient(155deg, rgba(22, 26, 36, 0.96) 0%, rgba(12, 15, 22, 0.93) 65%, ${rgba(accentRgb, 0.24)} 100%)`
          : `linear-gradient(155deg, rgba(22, 26, 36, 0.95) 0%, rgba(12, 15, 22, 0.92) 65%, ${
              isPlaying || expanded ? rgba(accentRgb, 0.20) : 'rgba(10, 12, 18, 0.94)'
            } 100%)`,
        borderStyle: 'solid',
        borderWidth: '1px',
        borderColor: isVocalsActive ? rgba(accentRgb, 0.34) : 'rgba(255, 255, 255, 0.18)',
        boxShadow: isVocalsActive
          ? `0 12px 28px -8px rgba(0, 0, 0, 0.56), 0 8px 22px -8px ${rgba(accentRgb, 0.30)}, inset 0 1px 0 rgba(255, 255, 255, 0.34), inset 0 -1px 0 rgba(255, 255, 255, 0.07), inset 0 0 16px ${rgba(accentRgb, 0.22)}`
          : '0 12px 28px -8px rgba(0, 0, 0, 0.54), inset 0 1px 0 rgba(255, 255, 255, 0.34), inset 0 -1px 0 rgba(255, 255, 255, 0.07)',
        color: '#F8FAFC',
      };

  const textMuted = isLight ? 'text-[#0F172A]/55' : 'text-slate-200/58';
  const textSecondary = isLight ? 'text-[#0F172A]/74' : 'text-slate-200/78';
  const pillBtn = isLight
    ? 'bg-white/55 hover:bg-white/80 border-white/85 text-[#0F172A]'
    : 'bg-white/12 hover:bg-white/22 border-white/20 text-white';

  const islandMode = isHidden
    ? 'hidden'
    : expanded
      ? 'expanded'
      : isTucked
        ? 'tucked'
        : pulse
          ? 'pulse'
          : 'compact';

  const isPulseInteractive = islandMode === 'pulse';
  useEffect(() => {
    onPulseInteractiveChange?.(isPulseInteractive);
  }, [isPulseInteractive, onPulseInteractiveChange]);

  useEffect(() => {
    return () => {
      onPulseInteractiveChange?.(false);
    };
  }, [onPulseInteractiveChange]);

  const isPillState = islandMode === 'compact' || islandMode === 'pulse';
  const pillScaleX =
    !disableIslandMotion && isPillState
      ? pillPressed
        ? 0.962
        : pillHovered
          ? 1.028
          : 1
      : 1;
  const pillScaleY =
    !disableIslandMotion && isPillState
      ? pillPressed
        ? 0.922
        : pillHovered
          ? 1.045
          : 1
      : 1;
  const pillOffsetY =
    !disableIslandMotion && isPillState
      ? pillPressed
        ? 5.5
        : pillHovered
          ? 7
          : 6
      : 6;

  // Volume-preserving Apple Dynamic Island liquid droplet impulse on state, tab, and lyric morphs
  const prevMorphStateRef = useRef<{
    mode: typeof islandMode;
    tab: IslandTab;
    lyricIdx: number;
    width: number;
  } | null>(null);

  useEffect(() => {
    const prev = prevMorphStateRef.current;
    prevMorphStateRef.current = {
      mode: islandMode,
      tab: activeTab,
      lyricIdx: compactLyricIdx,
      width: compactPillWidth,
    };
    if (!prev || disableIslandMotion || islandMode === 'hidden') {
      return;
    }

    if (prev.mode !== islandMode) {
      if (islandMode === 'expanded') {
        wasExpandedRef.current = true;
        setExpandShimmerGen((n) => n + 1);
        void liquidDeformControls.start({
          scaleX: [0.92, 1.032, 1],
          scaleY: [0.88, 1.024, 1],
          transition: { duration: 0.52, ease: [0.22, 1, 0.36, 1] },
        });
      } else if (prev.mode === 'expanded' && islandMode === 'compact') {
        void liquidDeformControls.start({
          scaleX: [1.04, 0.968, 1],
          scaleY: [1.03, 0.962, 1],
          transition: { duration: 0.44, ease: [0.22, 1, 0.36, 1] },
        });
      } else if (prev.mode === 'tucked' && (islandMode === 'compact' || islandMode === 'pulse')) {
        void liquidDeformControls.start({
          scaleX: [0.88, 1.035, 1],
          scaleY: [0.76, 1.045, 1],
          transition: { duration: 0.44, ease: [0.22, 1, 0.36, 1] },
        });
      } else if (islandMode === 'pulse') {
        void liquidDeformControls.start({
          scaleX: [0.96, 1.032, 1],
          scaleY: [1.03, 0.975, 1],
          transition: { duration: 0.4, ease: [0.22, 1, 0.36, 1] },
        });
      }
      return;
    }

    if (islandMode === 'expanded' && prev.tab !== activeTab) {
      void liquidDeformControls.start({
        scaleX: [1, 0.988, 1],
        scaleY: [1, 1.018, 1],
        transition: { duration: 0.32, ease: [0.22, 1, 0.36, 1] },
      });
      return;
    }

    if (
      islandMode === 'compact' &&
      isCompactLyricsArmed &&
      prev.lyricIdx !== compactLyricIdx
    ) {
      const deltaW = compactPillWidth - prev.width;
      const stretchX = deltaW < -4 ? 0.972 : 1.03;
      const stretchY = deltaW < -4 ? 1.034 : 0.964;
      void liquidDeformControls.start({
        scaleX: [1, stretchX, 1],
        scaleY: [1, stretchY, 1],
        transition: { duration: 0.38, ease: [0.22, 1, 0.36, 1] },
      });
    }
  }, [
    islandMode,
    activeTab,
    compactLyricIdx,
    compactPillWidth,
    isCompactLyricsArmed,
    disableIslandMotion,
    liquidDeformControls,
  ]);

  const targetDims =
    islandMode === 'expanded'
      ? {
          width: 460,
          height:
            activeTab === 'settings'
              ? 352
              : activeTab === 'music' && showExpandedLyrics
                ? 262
                : 244,
          y: 6,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          borderTopLeftRadius: 30,
          borderTopRightRadius: 30,
          borderBottomLeftRadius: 30,
          borderBottomRightRadius: 30,
        }
      : islandMode === 'pulse'
        ? {
            width: 336,
            height: 44,
            y: pillOffsetY,
            scaleX: pillScaleX,
            scaleY: pillScaleY,
            opacity: 1,
            borderTopLeftRadius: 22,
            borderTopRightRadius: 22,
            borderBottomLeftRadius: 22,
            borderBottomRightRadius: 22,
          }
        : islandMode === 'compact'
          ? {
              width: compactPillWidth,
              height: compactPillHeight,
              y: pillOffsetY,
              scaleX: pillScaleX,
              scaleY: pillScaleY,
              opacity: 1,
              borderTopLeftRadius: 20,
              borderTopRightRadius: 20,
              borderBottomLeftRadius: 20,
              borderBottomRightRadius: 20,
            }
          : islandMode === 'tucked'
            ? {
                width: pulse ? 108 : 80,
                height: 4,
                y: 0,
                scaleX: 1,
                scaleY: 1,
                opacity: 1,
                borderTopLeftRadius: 0,
                borderTopRightRadius: 0,
                borderBottomLeftRadius: 8,
                borderBottomRightRadius: 8,
              }
            : {
                width: 76,
                height: 4,
                y: -44,
                scaleX: 1,
                scaleY: 1,
                opacity: 0,
                borderTopLeftRadius: 0,
                borderTopRightRadius: 0,
                borderBottomLeftRadius: 8,
                borderBottomRightRadius: 8,
              };

  const tuckedBarAccent = pulse
    ? pulse.kind === 'track' || pulse.kind === 'eco'
      ? 'rgba(16, 185, 129, 0.92)'
      : pulse.kind === 'pomodoro' || pulse.kind === 'taskbar'
        ? 'rgba(245, 158, 11, 0.95)'
        : pulse.kind === 'power' || pulse.kind === 'studio' || pulse.kind === 'info'
          ? 'rgba(14, 165, 233, 0.92)'
          : pulse.kind === 'scene'
            ? 'rgba(139, 92, 246, 0.92)'
            : 'rgba(244, 63, 94, 0.92)'
    : isPlaying
      ? rgba(accentRgb, 0.88)
      : pomodoro.running
        ? 'rgba(245, 158, 11, 0.88)'
        : isEcoUltraLight
          ? 'rgba(16, 185, 129, 0.78)'
          : isLight
            ? 'rgba(15, 23, 42, 0.28)'
            : 'rgba(248, 250, 252, 0.42)';

  const tuckedSurfaceStyle: React.CSSProperties = isLight
    ? {
        background: 'rgba(255, 255, 255, 0.72)',
        borderStyle: 'solid',
        borderWidth: '0 1px 1px 1px',
        borderColor: 'rgba(15, 23, 42, 0.14)',
        boxShadow: 'none',
        color: '#0F172A',
      }
    : {
        background: 'rgba(15, 18, 26, 0.76)',
        borderStyle: 'solid',
        borderWidth: '0 1px 1px 1px',
        borderColor: 'rgba(255, 255, 255, 0.22)',
        boxShadow: 'none',
        color: '#F8FAFC',
      };

  const pomoPct =
    pomodoro.totalSec > 0
      ? Math.min(1, Math.max(0, 1 - pomodoro.remainingSec / pomodoro.totalSec))
      : 0;

  const tabs: { id: IslandTab; label: string; icon: React.ReactNode }[] = [
    { id: 'music', label: 'Nhạc', icon: <Music2 className="w-3.5 h-3.5" /> },
    { id: 'system', label: 'Tài nguyên', icon: <Cpu className="w-3.5 h-3.5" /> },
    { id: 'focus', label: 'Tập trung', icon: <Target className="w-3.5 h-3.5" /> },
    { id: 'settings', label: 'Cài đặt', icon: <Settings className="w-3.5 h-3.5" /> },
  ];

  const isNonInteractive = islandMode === 'hidden' || (islandMode === 'tucked' && isElectron);

  const activeShellSpring =
    islandMode === 'expanded'
      ? EXPAND_SHELL_SPRING
      : wasExpandedRef.current
        ? COLLAPSE_SHELL_SPRING
        : PILL_MORPH_SPRING;

  const expandedTabAuraRgb =
    activeTab === 'music'
      ? accentRgb
      : activeTab === 'system'
        ? { r: 56, g: 189, b: 248 }
        : activeTab === 'focus'
          ? { r: 245, g: 158, b: 11 }
          : { r: 129, g: 140, b: 248 };

  return (
    <MotionConfig reducedMotion={disableIslandMotion ? 'always' : 'never'}>
      <div
        className="w-full h-full flex justify-center items-start select-none pointer-events-none relative"
        style={{ background: 'transparent', border: 'none', outline: 'none' }}
      >
        {/* Offscreen transient pixel sizer for active lyric phrase width measurement in WebView2 */}
        <span
          ref={lyricMeasureRef}
          aria-hidden="true"
          className="fixed -top-24 left-0 opacity-0 pointer-events-none whitespace-nowrap text-[12px] font-semibold tracking-tight"
        />

        {/* Click-outside backdrop inside 520x380 window when expanded */}
        {expanded && (
          <div
            className="fixed inset-0 pointer-events-auto z-0"
            onClick={collapseIsland}
          />
        )}

        <motion.div
          animate={liquidDeformControls}
          style={{ transformOrigin: 'top center' }}
          className="relative z-10 flex justify-center pointer-events-none"
        >
          <motion.div
            data-island-surface="true"
            data-island-mode={islandMode}
            data-target-width={targetDims.width}
            data-target-height={targetDims.height}
            initial={false}
            animate={targetDims}
            transition={disableIslandMotion ? { duration: 0 } : activeShellSpring}
            style={{
              ...(islandMode === 'tucked' ? tuckedSurfaceStyle : glassSurfaceStyle),
              transformOrigin: 'top center',
              willChange: 'width, height, transform, border-radius',
            }}
            onAnimationComplete={() => {
              if (islandMode !== 'expanded') {
                wasExpandedRef.current = false;
              }
              if (!expanded && !pointerInsideRef.current && !draggingRef.current) {
                syncInteractive(false);
              }
            }}
            onPointerEnter={() => {
              if (browserPeekLeaveRef.current !== null) {
                window.clearTimeout(browserPeekLeaveRef.current);
                browserPeekLeaveRef.current = null;
              }
              if (!isElectron && islandMode === 'tucked') {
                setBrowserPeeked(true);
                return;
              }
              if (isHidden || isTucked) return;
              pointerInsideRef.current = true;
              setPillHovered(true);
              syncInteractive(true);
            }}
            onPointerMove={() => {
              if (isHidden || isTucked) return;
              if (!pointerInsideRef.current) {
                pointerInsideRef.current = true;
                setPillHovered(true);
                syncInteractive(true);
              }
            }}
            onPointerDown={() => {
              if (islandMode === 'compact' || islandMode === 'pulse') {
                setPillPressed(true);
              }
            }}
            onPointerUp={() => {
              setPillPressed(false);
            }}
            onPointerCancel={() => {
              setPillPressed(false);
            }}
            onPointerLeave={() => {
              setPillHovered(false);
              setPillPressed(false);
              if (!isElectron && browserPeeked && !expanded) {
                browserPeekLeaveRef.current = window.setTimeout(() => {
                  browserPeekLeaveRef.current = null;
                  setBrowserPeeked(false);
                }, 300);
              }
              pointerInsideRef.current = false;
              syncInteractive();
            }}
            className={`relative z-10 overflow-hidden ${isNonInteractive ? 'pointer-events-none' : 'pointer-events-auto'}`}
          >
            {/* Top Apple Liquid Glass Fresnel rim highlight */}
            {islandMode !== 'tucked' && islandMode !== 'hidden' && (
              <div
                className="absolute inset-x-0 top-0 h-[20px] pointer-events-none rounded-t-[inherit] transition-opacity duration-200"
                style={{
                  opacity: pillHovered && isPillState ? 1 : 0.88,
                  background: isLight
                    ? 'linear-gradient(180deg, rgba(255,255,255,0.82) 0%, rgba(255,255,255,0) 100%)'
                    : 'linear-gradient(180deg, rgba(255,255,255,0.30) 0%, rgba(255,255,255,0) 100%)',
                }}
              />
            )}

            {/* Ambient radial color aura + Liquid Crystal diagonal specular sweep on expand */}
            {islandMode === 'expanded' && !disableIslandMotion && (
              <>
                <motion.div
                  key={`aura-${activeTab}`}
                  aria-hidden="true"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.42, ease: 'easeOut' }}
                  className="absolute inset-0 pointer-events-none rounded-[inherit]"
                  style={{
                    background: `radial-gradient(65% 75% at 16% 18%, ${rgba(expandedTabAuraRgb, isLight ? 0.16 : 0.24)} 0%, transparent 72%), radial-gradient(60% 70% at 88% 86%, ${rgba(expandedTabAuraRgb, isLight ? 0.10 : 0.16)} 0%, transparent 74%)`,
                  }}
                />
                {expandShimmerGen > 0 && (
                  <motion.div
                    key={`shimmer-${expandShimmerGen}`}
                    aria-hidden="true"
                    initial={{ x: '-115%', opacity: 0.95 }}
                    animate={{ x: '130%', opacity: 0 }}
                    transition={{ duration: 0.68, ease: [0.22, 1, 0.36, 1] }}
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background: isLight
                        ? 'linear-gradient(112deg, transparent 22%, rgba(255,255,255,0.65) 48%, rgba(255,255,255,0.12) 56%, transparent 76%)'
                        : 'linear-gradient(112deg, transparent 22%, rgba(255,255,255,0.20) 48%, rgba(255,255,255,0.04) 56%, transparent 76%)',
                    }}
                  />
                )}
              </>
            )}

            <AnimatePresence initial={false} mode="popLayout">
              {/* STATE 0: TUCKED TOP-EDGE HANDLE (4px flush at y=0, 100% click-through in Electron) */}
              {islandMode === 'tucked' && (
                <motion.div
                  key="tucked"
                  initial={disableIslandMotion ? false : { opacity: 0, scaleX: 0.72 }}
                  animate={{
                    opacity: 1,
                    scaleX: 1,
                    pointerEvents: isElectron ? ('none' as const) : ('auto' as const),
                    transition: disableIslandMotion ? { duration: 0 } : CONTINUUM_STAGE_SPRING,
                  }}
                  exit={{
                    opacity: 0,
                    scaleX: 1.18,
                    pointerEvents: 'none' as const,
                    transition: { duration: 0.14, ease: [0.32, 0.72, 0, 1] },
                  }}
                  className="absolute inset-x-0 top-0 h-[4px] flex items-center justify-center px-2"
                >
                  <span
                    className={`h-[2px] rounded-full transition-all duration-300 ${
                      pulse ? 'w-14 animate-pulse' : isPlaying || pomodoro.running ? 'w-10' : 'w-8'
                    }`}
                    style={{ backgroundColor: tuckedBarAccent }}
                  />
                </motion.div>
              )}

              {/* STATE 1: COMPACT PILL (~232..448x38..40px) */}
              {islandMode === 'compact' && (
                <motion.button
                  key="compact"
                  type="button"
                  onClick={() => {
                    setPillPressed(false);
                    setActiveTab(isPlaying ? 'music' : pomodoro.running ? 'focus' : 'music');
                    setExpanded(true);
                  }}
                  initial={
                    disableIslandMotion
                      ? false
                      : { opacity: 0, scale: 0.88, y: 6, filter: 'blur(6px)' }
                  }
                  animate={{
                    opacity: 1,
                    scale: 1,
                    y: 0,
                    filter: 'blur(0px)',
                    pointerEvents: 'auto' as const,
                    transition: disableIslandMotion
                      ? { duration: 0 }
                      : {
                          ...CONTINUUM_STAGE_SPRING,
                          delay: wasExpandedRef.current ? 0.065 : 0,
                        },
                  }}
                  exit={
                    disableIslandMotion
                      ? { opacity: 0, pointerEvents: 'none' as const, transition: { duration: 0 } }
                      : {
                          opacity: 0,
                          scale: 1.05,
                          y: 4,
                          filter: 'blur(6px)',
                          pointerEvents: 'none' as const,
                          transition: { duration: 0.16, ease: [0.32, 0.72, 0, 1] },
                        }
                  }
                  className="absolute inset-x-0 top-0 h-full px-3 flex items-center justify-between gap-2 cursor-pointer focus:outline-none z-10"
                >
                  {isPlaying && media?.title ? (
                    <>
                      <div
                        className="relative w-6 h-6 rounded-full flex-shrink-0"
                        style={{
                          boxShadow: !disableIslandMotion
                            ? `0 0 0 1.5px ${rgba(accentRgb, isLight ? 0.30 : 0.42)}, 0 0 10px ${rgba(accentRgb, isLight ? 0.28 : 0.44)}`
                            : undefined,
                        }}
                      >
                        <div className="w-full h-full rounded-full overflow-hidden border border-white/30 shadow-sm">
                          {media.thumbnailBase64 ? (
                            <img
                              src={media.thumbnailBase64}
                              alt={media.title}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center bg-emerald-500/40">
                              <Music2 className="w-3 h-3" />
                            </div>
                          )}
                        </div>
                      </div>
                      <CompactIslandLyricTicker
                        media={media}
                        lines={lyricsLines}
                        activeIdx={compactLyricIdx}
                        lyricText={compactLyricText}
                        lyricsArmed={isCompactLyricsArmed}
                        isPlaying={Boolean(isPlaying)}
                        disableMotion={disableCompactTickerMotion}
                        isMaxWidthPill={compactPillWidth >= COMPACT_LYRIC_MAX_WIDTH}
                        accentRgb={accentRgb}
                        isLight={isLight}
                      />
                      {isEcoUltraLight && (
                        <span
                          title="Chế độ Siêu nhẹ (Eco)"
                          className="w-4 h-4 rounded-full bg-emerald-500/18 text-emerald-400 flex items-center justify-center flex-shrink-0"
                        >
                          <Leaf className="w-2.5 h-2.5" />
                        </span>
                      )}
                      <MiniAudioBars
                        bands={audio && 'bands' in audio ? audio.bands : undefined}
                        subscribeAudio={subscribeAudio}
                        accentColor={ambientColor}
                        isLight={isLight}
                        frozen={disableCompactTickerMotion}
                      />
                    </>
                  ) : pomodoro.running ? (
                <>
                  <div className="flex items-center gap-2 min-w-0">
                    <svg width="20" height="20" viewBox="0 0 20 20" className="-rotate-90 flex-shrink-0">
                      <circle
                        cx="10"
                        cy="10"
                        r="7.5"
                        fill="none"
                        stroke={isLight ? 'rgba(15,23,42,0.14)' : 'rgba(255,255,255,0.2)'}
                        strokeWidth="2.4"
                      />
                      <circle
                        cx="10"
                        cy="10"
                        r="7.5"
                        fill="none"
                        stroke="#f59e0b"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeDasharray={2 * Math.PI * 7.5}
                        strokeDashoffset={2 * Math.PI * 7.5 * (1 - pomoPct)}
                      />
                    </svg>
                    <span className="text-[11.5px] font-medium truncate">
                      {activeTodo ? activeTodo.text : PHASE_LABELS[pomodoro.phase]}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {isEcoUltraLight && (
                      <span
                        title="Chế độ Siêu nhẹ (Eco)"
                        className="w-4 h-4 rounded-full bg-emerald-500/18 text-emerald-400 flex items-center justify-center"
                      >
                        <Leaf className="w-2.5 h-2.5" />
                      </span>
                    )}
                    <span className="text-[12px] font-bold tabular-nums">
                      {formatTimeMmSs(pomodoro.remainingSec)}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12px] font-bold tabular-nums">{formattedClock}</span>
                    {isEcoUltraLight && (
                      <span
                        title="Chế độ Siêu nhẹ (Eco)"
                        className="w-4 h-4 rounded-full bg-emerald-500/18 text-emerald-400 flex items-center justify-center flex-shrink-0"
                      >
                        <Leaf className="w-2.5 h-2.5" />
                      </span>
                    )}
                  </div>
                  <span className={`text-[11px] font-medium tabular-nums ${textSecondary}`}>
                    CPU {Math.round(telemetry?.cpuPercent ?? 0)}%
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold tabular-nums">
                    {telemetry?.batteryCharging || telemetry?.batteryAcOnline ? (
                      <BatteryCharging className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Battery className="w-3.5 h-3.5 opacity-80" />
                    )}
                    {telemetry && telemetry.batteryPercent < 0
                      ? 'AC'
                      : `${Math.round(telemetry?.batteryPercent ?? 100)}%`}
                  </span>
                </>
              )}
            </motion.button>
          )}

              {/* STATE 2: LIVE ACTIVITY PULSE (~336x44px, auto-dismiss) */}
              {islandMode === 'pulse' && pulse && (
                <motion.button
                  key={`pulse-${pulse.id}`}
                  type="button"
                  onClick={() => {
                    setPillPressed(false);
                    setPulse(null);
                    setActiveTab(pulse.tab);
                    setExpanded(true);
                  }}
                  initial={
                    disableIslandMotion
                      ? false
                      : { opacity: 0, scale: 0.86, y: -8, filter: 'blur(7px)' }
                  }
                  animate={{
                    opacity: 1,
                    scale: 1,
                    y: 0,
                    filter: 'blur(0px)',
                    pointerEvents: 'auto' as const,
                    transition: disableIslandMotion ? { duration: 0 } : CONTINUUM_STAGE_SPRING,
                  }}
                  exit={
                    disableIslandMotion
                      ? { opacity: 0, pointerEvents: 'none' as const, transition: { duration: 0 } }
                      : {
                          opacity: 0,
                          scale: 0.88,
                          y: -6,
                          filter: 'blur(6px)',
                          pointerEvents: 'none' as const,
                          transition: { duration: 0.18, ease: [0.32, 0.72, 0, 1] },
                        }
                  }
                  className="absolute inset-x-0 top-0 h-[44px] px-3.5 flex items-center justify-between gap-2.5 cursor-pointer focus:outline-none z-10"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {pulse.kind === 'track' && media?.thumbnailBase64 ? (
                      <div className="w-7 h-7 rounded-full overflow-hidden border border-white/30 shadow-sm flex-shrink-0">
                        <img
                          src={media.thumbnailBase64}
                          alt={pulse.title}
                          className="w-full h-full object-cover"
                        />
                      </div>
                    ) : (
                      <div
                        className={`w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 ${
                          pulse.kind === 'track' || pulse.kind === 'eco'
                            ? 'bg-emerald-500/20 text-emerald-400'
                            : pulse.kind === 'pomodoro' || pulse.kind === 'taskbar'
                              ? 'bg-amber-500/20 text-amber-400'
                              : pulse.kind === 'power' || pulse.kind === 'studio' || pulse.kind === 'info'
                                ? 'bg-sky-500/20 text-sky-400'
                                : pulse.kind === 'scene'
                                  ? 'bg-violet-500/20 text-violet-400'
                                  : 'bg-rose-500/20 text-rose-400'
                        }`}
                      >
                        {pulse.kind === 'track' && <Music2 className="w-3.5 h-3.5" />}
                        {pulse.kind === 'pomodoro' && <CheckCircle2 className="w-3.5 h-3.5" />}
                        {pulse.kind === 'power' && <Zap className="w-3.5 h-3.5" />}
                        {pulse.kind === 'spike' && <Cpu className="w-3.5 h-3.5" />}
                        {pulse.kind === 'scene' && <Sparkles className="w-3.5 h-3.5" />}
                        {pulse.kind === 'eco' && <Leaf className="w-3.5 h-3.5" />}
                        {pulse.kind === 'studio' && <Layers className="w-3.5 h-3.5" />}
                        {pulse.kind === 'taskbar' && <RotateCcw className="w-3.5 h-3.5" />}
                        {pulse.kind === 'info' && <Sparkles className="w-3.5 h-3.5" />}
                      </div>
                    )}
                    <div className="text-left min-w-0">
                      <div className="text-[12px] font-semibold truncate leading-tight">
                        {pulse.title}
                      </div>
                      <div className={`text-[10.5px] truncate leading-tight ${textMuted}`}>
                        {pulse.subtitle}
                      </div>
                    </div>
                  </div>

                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border flex-shrink-0 ${pillBtn}`}
                  >
                    Mở
                  </span>
                </motion.button>
              )}

              {/* STATE 3: EXPANDED ISLAND (centered fixed 460px width with 4-stage Apple Waterfall Reveal) */}
              {islandMode === 'expanded' && (
                <motion.div
                  key="expanded"
                  initial={
                    disableIslandMotion
                      ? false
                      : { opacity: 0, scale: 0.76, y: -18, x: '-50%', filter: 'blur(10px)' }
                  }
                  animate={{
                    opacity: 1,
                    scale: 1,
                    y: 0,
                    x: '-50%',
                    filter: 'blur(0px)',
                    pointerEvents: 'auto' as const,
                    transition: disableIslandMotion
                      ? { duration: 0 }
                      : { ...EXPAND_SHELL_SPRING, delay: 0.02 },
                  }}
                  exit={
                    disableIslandMotion
                      ? {
                          opacity: 0,
                          x: '-50%',
                          pointerEvents: 'none' as const,
                          transition: { duration: 0 },
                        }
                      : {
                          opacity: 0,
                          scale: 0.82,
                          y: -22,
                          x: '-50%',
                          filter: 'blur(8px)',
                          pointerEvents: 'none' as const,
                          transition: { duration: 0.21, ease: [0.32, 0, 0.2, 1] },
                        }
                  }
                  style={{ left: '50%', transformOrigin: 'top center' }}
                  className="absolute top-0 w-[460px] flex flex-col z-10"
                >
                  {/* Waterfall Layer 1: Top Glass Tab Bar */}
                  <motion.div
                    initial={disableIslandMotion ? false : { opacity: 0, y: -8, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={
                      disableIslandMotion
                        ? { duration: 0 }
                        : { ...WATERFALL_LAYER_SPRING, delay: 0.025 }
                    }
                    className="px-3 pt-2.5 pb-1.5 flex items-center justify-between gap-2"
                  >
                    <div
                      role="tablist"
                      aria-label="Chế độ Dynamic Island"
                      className={`flex items-center gap-1 p-0.5 rounded-full border ${
                        isLight ? 'bg-white/40 border-white/70' : 'bg-white/6 border-white/14'
                      }`}
                    >
                      {tabs.map((tab) => {
                        const active = activeTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setActiveTab(tab.id)}
                            className={`relative px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                              active
                                ? isLight
                                  ? 'text-[#0F172A]'
                                  : 'text-white'
                                : textSecondary
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="island-tab-indicator"
                                transition={SPRING}
                                className={`absolute inset-0 rounded-full -z-10 ${
                                  isLight
                                    ? 'bg-white/90 shadow-sm'
                                    : 'bg-white/20 border border-white/25'
                                }`}
                              />
                            )}
                            {tab.icon}
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {isEcoUltraLight && (
                        <button
                          type="button"
                          title="Chế độ Siêu nhẹ (Eco) đang bật"
                          onClick={() => setActiveTab('settings')}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-semibold cursor-pointer transition-colors ${
                            isLight
                              ? 'bg-emerald-500/14 border-emerald-600/28 text-emerald-800'
                              : 'bg-emerald-500/18 border-emerald-400/30 text-emerald-300'
                          }`}
                        >
                          <Leaf className="w-2.5 h-2.5" />
                          <span>Eco</span>
                        </button>
                      )}

                      <motion.button
                        type="button"
                        aria-label="Thu gọn Dynamic Island"
                        onClick={collapseIsland}
                        whileHover={!disableIslandMotion ? { scale: 1.1, rotate: 90 } : undefined}
                        whileTap={!disableIslandMotion ? { scale: 0.88 } : undefined}
                        transition={{ type: 'spring', stiffness: 420, damping: 24 }}
                        className={`w-6 h-6 rounded-full border flex items-center justify-center cursor-pointer transition-colors ${pillBtn}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </motion.button>
                    </div>
                  </motion.div>

                  {/* Tab Body */}
                  <div className="px-3.5 pb-3 pt-0.5 relative">
                    <AnimatePresence mode="popLayout" initial={false}>
                      <motion.div
                        key={activeTab}
                        initial={
                          disableIslandMotion
                            ? false
                            : { opacity: 0, y: 10, scale: 0.965, filter: 'blur(6px)' }
                        }
                        animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
                        exit={
                          disableIslandMotion
                            ? { opacity: 0, transition: { duration: 0 } }
                            : {
                                opacity: 0,
                                y: -8,
                                scale: 0.97,
                                filter: 'blur(5px)',
                                transition: { duration: 0.16, ease: [0.32, 0.72, 0, 1] },
                              }
                        }
                        transition={disableIslandMotion ? { duration: 0 } : WATERFALL_LAYER_SPRING}
                      >
                        {/* TAB 1: MUSIC */}
                        {activeTab === 'music' && (
                          <div className="flex flex-col gap-2">
                            {!hasTrack ? (
                              <div className="h-[174px] flex flex-col items-center justify-center text-center gap-2">
                                <Music2 className="w-7 h-7 opacity-60" />
                                <p className={`text-[12.5px] font-semibold ${textSecondary}`}>
                                  Spotify hiện chưa phát nhạc
                                </p>
                                <button
                                  type="button"
                                  onClick={() => window.liquidAPI?.openSpotify?.()}
                                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11.5px] font-semibold cursor-pointer ${pillBtn}`}
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                  <span>Mở Spotify</span>
                                </button>
                              </div>
                            ) : (
                              <>
                                {/* Waterfall Layer 2: Pure-GPU Artwork Bloom + Track Metadata */}
                                <motion.div
                                  initial={
                                    disableIslandMotion
                                      ? false
                                      : { opacity: 0, y: -8, scale: 0.94, filter: 'blur(5px)' }
                                  }
                                  animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
                                  transition={
                                    disableIslandMotion
                                      ? { duration: 0 }
                                      : { ...WATERFALL_LAYER_SPRING, delay: 0.055 }
                                  }
                                  className="flex items-center gap-3 min-w-0"
                                >
                                  <motion.div
                                    initial={
                                      disableIslandMotion
                                        ? false
                                        : { scale: 0.56, x: -16, y: -10, opacity: 0.4 }
                                    }
                                    animate={{ scale: 1, x: 0, y: 0, opacity: 1 }}
                                    transition={
                                      disableIslandMotion
                                        ? { duration: 0 }
                                        : {
                                            type: 'spring',
                                            stiffness: 235,
                                            damping: 19.5,
                                            mass: 0.85,
                                            delay: 0.045,
                                          }
                                    }
                                    className="flex-shrink-0"
                                  >
                                    <AlbumArtwork
                                      thumbnailBase64={media?.thumbnailBase64 ?? null}
                                      title={media?.title ?? 'Spotify'}
                                      isPlaying={Boolean(isPlaying)}
                                      animateSpin={Boolean(isPlaying) && !disableIslandMotion}
                                      mode={artMode}
                                      onToggleMode={() => setArtMode((m) => (m === 'card' ? 'vinyl' : 'card'))}
                                      size={50}
                                      accentRgb={accentRgb}
                                      theme={theme}
                                    />
                                  </motion.div>
                                  <div className="flex-1 min-w-0">
                                    <MarqueeTitle
                                      text={media?.title || 'Không rõ bài hát'}
                                      active={Boolean(isPlaying) && !disableIslandMotion}
                                      className="text-[13.5px] font-semibold leading-tight"
                                    />
                                    <p className={`text-[11.5px] truncate ${textSecondary}`}>
                                      {media?.artist || 'Nghệ sĩ chưa rõ'}
                                      {media?.album ? ` · ${media.album}` : ''}
                                    </p>
                                  </div>
                                  <motion.button
                                    type="button"
                                    whileHover={!disableIslandMotion ? { scale: 1.05, y: -0.5 } : undefined}
                                    whileTap={!disableIslandMotion ? { scale: 0.93 } : undefined}
                                    transition={{ type: 'spring', stiffness: 460, damping: 26, mass: 0.6 }}
                                    onClick={() =>
                                      setMusicVisualMode((prev) => (prev === 'lyrics' ? 'wave' : 'lyrics'))
                                    }
                                    className={`px-2.5 py-0.5 rounded-full border text-[10px] font-semibold cursor-pointer flex-shrink-0 transition-colors ${pillBtn}`}
                                    title={
                                      musicVisualMode === 'lyrics'
                                        ? 'Chuyển sang sóng âm'
                                        : 'Chuyển sang lời bài hát'
                                    }
                                  >
                                    {musicVisualMode === 'lyrics' ? 'Lời nhạc' : 'Sóng âm'}
                                  </motion.button>
                                </motion.div>

                                {/* Waterfall Layer 3: Live Lyrics Stage / 16-Band Audio Spectrum */}
                                <motion.div
                                  initial={
                                    disableIslandMotion
                                      ? false
                                      : { opacity: 0, y: 10, scale: 0.96, filter: 'blur(4px)' }
                                  }
                                  animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
                                  transition={
                                    disableIslandMotion
                                      ? { duration: 0 }
                                      : { ...WATERFALL_LAYER_SPRING, delay: 0.095 }
                                  }
                                >
                                  {showExpandedLyrics ? (
                                    <SyncedLyricsView
                                      media={media}
                                      variant="island"
                                      lines={lyricsLines}
                                      synced={Boolean(lyricsPayload?.synced)}
                                      instrumental={Boolean(lyricsPayload?.instrumental)}
                                      loading={lyricsLoading}
                                      positionSec={displayPosSec}
                                      isPlaying={Boolean(isPlaying)}
                                      animate={!disableIslandMotion}
                                      accentColor={ambientColor}
                                      theme={theme}
                                      height={50}
                                      onSeek={(sec) => onMediaAction('seek', Number(sec.toFixed(2)))}
                                    />
                                  ) : (
                                    <AudioSpectrumCanvas
                                      bands={audio && 'bands' in audio ? audio.bands : undefined}
                                      subscribeAudio={subscribeAudio}
                                      isPlaying={Boolean(isPlaying)}
                                      frozen={disableIslandMotion}
                                      accentColor={ambientColor}
                                      theme={theme}
                                      height={34}
                                      barCount={16}
                                      mirror
                                    />
                                  )}
                                </motion.div>

                                {/* Waterfall Layer 4: Seek Scrub Bar + Tactile Transport Controls */}
                                <motion.div
                                  initial={
                                    disableIslandMotion
                                      ? false
                                      : { opacity: 0, y: 12, scale: 0.97 }
                                  }
                                  animate={{ opacity: 1, y: 0, scale: 1 }}
                                  transition={
                                    disableIslandMotion
                                      ? { duration: 0 }
                                      : { ...WATERFALL_LAYER_SPRING, delay: 0.135 }
                                  }
                                  className="flex flex-col gap-2"
                                >

                        {/* Seek bar */}
                        <div className="flex items-center gap-2">
                          <span className={`text-[10.5px] tabular-nums w-9 ${textMuted}`}>
                            {formatTimeMmSs(displayPosSec)}
                          </span>
                          <div
                            ref={seekBarRef}
                            role="slider"
                            tabIndex={0}
                            aria-label="Tiến độ bài hát"
                            aria-valuemin={0}
                            aria-valuemax={Math.round(durationSec)}
                            aria-valuenow={Math.round(displayPosSec)}
                            onPointerDown={(e) => {
                              if (!durationSec) return;
                              draggingRef.current = true;
                              syncInteractive(true);
                              e.currentTarget.setPointerCapture(e.pointerId);
                              setSeekFraction(calcFrac(seekBarRef.current, e.clientX));
                            }}
                            onPointerMove={(e) => {
                              if (seekFraction === null) return;
                              setSeekFraction(calcFrac(seekBarRef.current, e.clientX));
                            }}
                            onPointerUp={(e) => {
                              if (seekFraction !== null) {
                                const frac = calcFrac(seekBarRef.current, e.clientX);
                                setSeekFraction(null);
                                if (durationSec > 0) {
                                  onMediaAction('seek', Number((frac * durationSec).toFixed(2)));
                                }
                              }
                              draggingRef.current = false;
                              syncInteractive();
                              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                                e.currentTarget.releasePointerCapture(e.pointerId);
                              }
                            }}
                            onPointerCancel={(e) => {
                              setSeekFraction(null);
                              draggingRef.current = false;
                              syncInteractive();
                              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                                e.currentTarget.releasePointerCapture(e.pointerId);
                              }
                            }}
                            onLostPointerCapture={() => {
                              setSeekFraction(null);
                              draggingRef.current = false;
                              syncInteractive();
                            }}
                            onKeyDown={(e) => {
                              if (!durationSec) return;
                              if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                                e.preventDefault();
                                const next = Math.min(durationSec, displayPosSec + durationSec * 0.05);
                                onMediaAction('seek', Number(next.toFixed(2)));
                              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                                e.preventDefault();
                                const next = Math.max(0, displayPosSec - durationSec * 0.05);
                                onMediaAction('seek', Number(next.toFixed(2)));
                              }
                            }}
                            className="flex-1 h-3 flex items-center cursor-pointer touch-none focus-visible:outline-2 focus-visible:outline-sky-500 rounded-full"
                          >
                            <div
                              className={`w-full h-1.5 rounded-full overflow-hidden ${
                                isLight ? 'bg-slate-900/14' : 'bg-white/16'
                              }`}
                            >
                              <div
                                className="h-full rounded-full"
                                style={{
                                  width: `${progressPct}%`,
                                  backgroundColor: isLight ? '#0F172A' : '#FFFFFF',
                                }}
                              />
                            </div>
                          </div>
                          <span className={`text-[10.5px] tabular-nums w-9 text-right ${textMuted}`}>
                            {formatTimeMmSs(durationSec)}
                          </span>
                        </div>

                        {/* Transport + Volume */}
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <div className="flex items-center gap-1.5">
                            <motion.button
                              type="button"
                              aria-label="Bài trước"
                              whileHover={!disableIslandMotion ? { scale: 1.09 } : undefined}
                              whileTap={!disableIslandMotion ? { scale: 0.88 } : undefined}
                              transition={{ type: 'spring', stiffness: 440, damping: 24 }}
                              onClick={() => onMediaAction('prev')}
                              className={`w-7 h-7 rounded-full border flex items-center justify-center cursor-pointer ${pillBtn}`}
                            >
                              <SkipBack className="w-3.5 h-3.5" />
                            </motion.button>
                            <motion.button
                              type="button"
                              aria-label={isPlaying ? 'Tạm dừng' : 'Phát'}
                              whileHover={!disableIslandMotion ? { scale: 1.1 } : undefined}
                              whileTap={!disableIslandMotion ? { scale: 0.88 } : undefined}
                              transition={{ type: 'spring', stiffness: 440, damping: 22 }}
                              onClick={() => onMediaAction('playPause')}
                              className="w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer shadow"
                              style={{
                                backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
                                color: isLight ? '#F8FAFC' : '#0F172A',
                                borderColor: 'rgba(255,255,255,0.45)',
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
                              whileHover={!disableIslandMotion ? { scale: 1.09 } : undefined}
                              whileTap={!disableIslandMotion ? { scale: 0.88 } : undefined}
                              transition={{ type: 'spring', stiffness: 440, damping: 24 }}
                              onClick={() => onMediaAction('next')}
                              className={`w-7 h-7 rounded-full border flex items-center justify-center cursor-pointer ${pillBtn}`}
                            >
                              <SkipForward className="w-3.5 h-3.5" />
                            </motion.button>
                          </div>

                          <div className={`flex items-center gap-2 px-2.5 py-1 rounded-full border ${pillBtn}`}>
                            <button
                              type="button"
                              aria-label={isMuted ? 'Bật tiếng' : 'Tắt tiếng'}
                              onClick={() => onSetVolume(undefined, !isMuted)}
                              className="cursor-pointer"
                            >
                              {isMuted || volumeLevel === 0 ? (
                                <VolumeX className="w-3.5 h-3.5" />
                              ) : (
                                <Volume2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <div
                              ref={volBarRef}
                              role="slider"
                              tabIndex={0}
                              aria-label="Âm lượng"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={Math.round((isMuted ? 0 : volumeLevel) * 100)}
                              onPointerDown={(e) => {
                                draggingRef.current = true;
                                syncInteractive(true);
                                e.currentTarget.setPointerCapture(e.pointerId);
                                onSetVolume(Number(calcFrac(volBarRef.current, e.clientX).toFixed(2)), false);
                              }}
                              onPointerMove={(e) => {
                                if (!(e.buttons & 1)) return;
                                onSetVolume(Number(calcFrac(volBarRef.current, e.clientX).toFixed(2)), false);
                              }}
                              onPointerUp={(e) => {
                                draggingRef.current = false;
                                syncInteractive();
                                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                                  e.currentTarget.releasePointerCapture(e.pointerId);
                                }
                              }}
                              onPointerCancel={(e) => {
                                draggingRef.current = false;
                                syncInteractive();
                                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                                  e.currentTarget.releasePointerCapture(e.pointerId);
                                }
                              }}
                              onLostPointerCapture={() => {
                                draggingRef.current = false;
                                syncInteractive();
                              }}
                              onKeyDown={(e) => {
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
                              }}
                              className="w-20 h-3 flex items-center cursor-pointer touch-none focus-visible:outline-2 focus-visible:outline-sky-500 rounded-full"
                            >
                              <div
                                className={`w-full h-1 rounded-full overflow-hidden ${
                                  isLight ? 'bg-slate-900/15' : 'bg-white/20'
                                }`}
                              >
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${(isMuted ? 0 : volumeLevel) * 100}%`,
                                    backgroundColor: isLight ? '#0F172A' : '#FFFFFF',
                                  }}
                                />
                              </div>
                            </div>
                          </div>
                        </div>
                        </motion.div>
                      </>
                    )}
                  </div>
                )}

                {/* TAB 2: SYSTEM */}
                {activeTab === 'system' && (
                  <div className="flex flex-col gap-2">
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        {
                          label: 'CPU',
                          pct: telemetry?.cpuPercent ?? 0,
                          sub: telemetry ? `${telemetry.cpuClockGhz.toFixed(1)} GHz` : '—',
                          color: '#0ea5e9',
                        },
                        {
                          label: 'RAM',
                          pct: telemetry?.ramPercent ?? 0,
                          sub: telemetry
                            ? `${telemetry.ramUsedGb.toFixed(1)}/${telemetry.ramTotalGb.toFixed(1)}G`
                            : '—',
                          color: '#a855f7',
                        },
                        {
                          label: 'GPU',
                          pct: telemetry?.gpuPercent ?? 0,
                          sub: telemetry ? `VRAM ${telemetry.gpuMemUsedGb.toFixed(1)}G` : '—',
                          color: '#10b981',
                        },
                      ].map((card) => (
                        <div
                          key={card.label}
                          className={`p-2.5 rounded-2xl border flex flex-col justify-between gap-1.5 ${
                            isLight ? 'bg-white/50 border-white/80' : 'bg-white/8 border-white/15'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className={`text-[10.5px] font-semibold uppercase ${textMuted}`}>
                              {card.label}
                            </span>
                            <span className="text-[16px] font-bold tabular-nums">
                              {Math.round(card.pct)}%
                            </span>
                          </div>
                          <div
                            className={`w-full h-1.5 rounded-full overflow-hidden ${
                              isLight ? 'bg-slate-900/12' : 'bg-white/14'
                            }`}
                          >
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${Math.min(100, Math.max(0, card.pct))}%`,
                                backgroundColor: card.color,
                              }}
                            />
                          </div>
                          <span className={`text-[10.5px] font-medium tabular-nums truncate ${textSecondary}`}>
                            {card.sub}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div
                      className={`px-3 py-2 rounded-2xl border flex items-center justify-between gap-2 text-[11.5px] tabular-nums ${
                        isLight ? 'bg-white/50 border-white/80' : 'bg-white/8 border-white/15'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Wifi className="w-3.5 h-3.5 opacity-80 flex-shrink-0" />
                        <span className="inline-flex items-center gap-0.5">
                          <ArrowDown className="w-3 h-3 text-sky-500" />
                          {formatBytesPerSec(telemetry?.netRxBps ?? 0)}
                        </span>
                        <span className="inline-flex items-center gap-0.5">
                          <ArrowUp className="w-3 h-3 text-indigo-500" />
                          {formatBytesPerSec(telemetry?.netTxBps ?? 0)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 flex-shrink-0 font-semibold">
                        {telemetry?.batteryCharging || telemetry?.batteryAcOnline ? (
                          <BatteryCharging className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Battery className="w-3.5 h-3.5 opacity-80" />
                        )}
                        <span>
                          {telemetry && telemetry.batteryPercent < 0
                            ? 'AC'
                            : `${Math.round(telemetry?.batteryPercent ?? 100)}%`}
                        </span>
                      </div>
                    </div>

                    <div className={`text-[10.5px] text-center truncate ${textMuted}`}>
                      {shortenCpuName(telemetry?.cpuName)} · {telemetry?.gpuName || 'Integrated Graphics'}
                    </div>
                  </div>
                )}

                {/* TAB 3: FOCUS */}
                {activeTab === 'focus' && (
                  <div className="flex flex-col gap-2.5 py-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        {(['focus', 'shortBreak', 'longBreak'] as PomodoroPhase[]).map((ph) => {
                          const active = pomodoro.phase === ph;
                          return (
                            <button
                              key={ph}
                              type="button"
                              onClick={() => handlePomodoroPhase(ph)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer transition-colors ${
                                active
                                  ? isLight
                                    ? 'bg-[#0F172A] text-white border-[#0F172A]'
                                    : 'bg-white text-[#0F172A] border-white'
                                  : pillBtn
                              }`}
                            >
                              {PHASE_LABELS[ph]}
                            </button>
                          );
                        })}
                      </div>

                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${pillBtn}`}
                      >
                        <Flame className="w-3 h-3 text-amber-500" />
                        {pomodoro.completedToday} phiên
                      </span>
                    </div>

                    <div
                      className={`px-3.5 py-2.5 rounded-2xl border flex items-center justify-between gap-3 ${
                        isLight ? 'bg-white/50 border-white/80' : 'bg-white/8 border-white/15'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[30px] font-bold tracking-tight tabular-nums leading-none">
                          {formatTimeMmSs(pomodoro.remainingSec)}
                        </div>
                        <div className={`text-[11px] truncate mt-1 ${textSecondary}`}>
                          {activeTodo
                            ? `Mục tiêu: ${activeTodo.text}`
                            : `${PHASE_LABELS[pomodoro.phase]} · ${Math.round(pomoPct * 100)}%`}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <button
                          type="button"
                          onClick={handlePomodoroToggle}
                          className="px-3.5 py-1.5 rounded-full text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer shadow"
                          style={{
                            backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
                            color: isLight ? '#F8FAFC' : '#0F172A',
                          }}
                        >
                          {pomodoro.running ? (
                            <>
                              <Pause className="w-3.5 h-3.5 fill-current" />
                              <span>Tạm dừng</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5 fill-current" />
                              <span>Bắt đầu</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          aria-label="Đặt lại Pomodoro"
                          onClick={handlePomodoroReset}
                          className={`w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer ${pillBtn}`}
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 4: SETTINGS (embeds 4-tab compact ControlCenter v2) */}
                {activeTab === 'settings' && (
                  <ControlCenter
                    config={config}
                    displays={displays}
                    activeDisplay={activeDisplay}
                    theme={theme}
                    compact
                    runtime={runtime}
                    onUpdateConfig={onUpdateConfig}
                    onSwitchMonitor={onSwitchMonitor}
                    onResetLayout={onResetLayout}
                    onSearchCity={onSearchCity}
                    onSelectCity={onSelectCity}
                    onToggleWidget={onToggleWidget}
                    onApplyScene={onApplyScene}
                    onRestoreTaskbar={onRestoreTaskbar}
                    onToggleStudio={onToggleStudio}
                    onToggleEco={onToggleEco}
                  />
                )}
                  </motion.div>
                </AnimatePresence>
              </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      </div>
    </MotionConfig>
  );
});
