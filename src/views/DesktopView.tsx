import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppConfig,
  AudioSpectrumState,
  CityResult,
  DisplayInfo,
  HeroClockConfig,
  InteractiveRect,
  LayoutPreset,
  MediaState,
  PerformanceMode,
  PomodoroDurations,
  PomodoroState,
  ProcessInfo,
  ResolvedTheme,
  SceneId,
  TelemetryState,
  ToastNotification,
  TodoItem,
  WallpaperInfo,
  WeatherState,
  WidgetId,
  WidgetPosition,
  WorkspaceRuntimeState,
} from '../lib/types';
import { extractDominantColor } from '../lib/color-extract';
import { parseDominantColorHex } from '../lib/tauri-api';
import {
  mapScreenRectToWallpaperImage,
  resolveAutoTheme,
  sampleImageLuminance,
} from '../lib/contrast';
import { resolveRuntimeEcoState } from '../lib/eco';
import {
  WIDGET_DIMENSIONS,
  WIDGET_IDS,
  clampPosition,
  getDefaultLayout,
  getDisplayUiScale,
  getIslandUiScale,
  getScaledWidgetDimensions,
  snapToGrid,
} from '../lib/layout-utils';
import {
  resetPomodoro,
  switchPomodoroPhase,
  tickPomodoro,
  togglePomodoroRunning,
} from '../lib/pomodoro';
import { SCENE_PRESETS } from '../lib/scenes';
import { buildRustBlurredWallpaperUrl } from '../lib/wallpaper-cache';
import {
  DEMO_ALBUM_DATA_URL,
  DEMO_CITIES,
  DEMO_PROCESSES,
  DEMO_WALLPAPER_SVG,
  DEMO_WALLPAPER_URL,
  createDemoBundle,
  getLocalDateStr,
  type DemoBundle,
} from '../lib/demo-data';
import { LivingAtmosphereCanvas } from '../components/atmosphere/LivingAtmosphereCanvas';
import { HorizonAudioVisualizer } from '../components/atmosphere/HorizonAudioVisualizer';
import { LiquidGlassFilters } from '../components/glass/LiquidGlassFilters';
import { LiquidGlassSurface } from '../components/glass/LiquidGlassSurface';
import { SpotifyWidget } from '../components/widgets/SpotifyWidget';
import { TelemetryWidget } from '../components/widgets/TelemetryWidget';
import { ClockWeatherWidget } from '../components/widgets/ClockWeatherWidget';
import { StudyFocusWidget } from '../components/widgets/StudyFocusWidget';
import { HeroClockWidget } from '../components/widgets/HeroClockWidget';
import { DynamicIsland } from '../components/island/DynamicIsland';

export {
  DEMO_ALBUM_DATA_URL,
  DEMO_CITIES,
  DEMO_PROCESSES,
  DEMO_WALLPAPER_SVG,
  DEMO_WALLPAPER_URL,
  createDemoBundle,
  getLocalDateStr,
  type DemoBundle,
};

type AudioMeta = Pick<AudioSpectrumState, 'volume' | 'muted' | 'mode'>;

interface DesktopWidgetContainerProps {
  id: WidgetId;
  pos: WidgetPosition;
  scaledWidth: number;
  scaledHeight: number;
  baseWidth: number;
  baseHeight: number;
  uiScale: number;
  sliceX: number;
  sliceY: number;
  widgetTheme: ResolvedTheme;
  isDragging: boolean;
  layoutLocked: boolean;
  frozen: boolean;
  ecoMode: PerformanceMode;
  wallpaperUrl: string | null;
  blurredUrlBase: string | null;
  wallpaperStyle: WallpaperInfo['style'];
  scaledMonitorSize: { width: number; height: number };
  rawMonitorSize: { width: number; height: number };
  glassBlur: number;
  glassRefraction: number;
  glassOpacity: number;
  ambientColor: string | null;
  // Per-widget selective props (undefined for non-matching widgets so React.memo skips unrelated 1Hz ticks)
  heroClock?: HeroClockConfig;
  media?: MediaState | null;
  audioMeta?: AudioMeta | null;
  subscribeAudio?: (cb: (data: AudioSpectrumState) => void) => () => void;
  telemetry?: TelemetryState | null;
  telemetryHistory?: TelemetryState[];
  processes?: ProcessInfo[];
  weather?: WeatherState | null;
  compactClockMode?: boolean;
  pomodoro?: PomodoroState;
  durations?: PomodoroDurations;
  todos?: TodoItem[];
  onRegisterNode: (id: WidgetId, el: HTMLDivElement | null) => void;
  onWidgetEnter: (id: WidgetId) => void;
  onWidgetLeave: (id: WidgetId) => void;
  onDragBegin: (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => void;
  onDragMove: (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => void;
  onDragEnd: (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => void;
  onDragCancel: (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => void;
  onUpdateHeroClock: (patch: Partial<HeroClockConfig>) => void;
  onInputFocusChange: (focused: boolean) => void;
  onMediaAction: (action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number) => void;
  onSetVolume: (level?: number, mute?: boolean) => void;
  onOpenSpotify: () => void;
  onRequestProcesses: () => void;
  onRefreshWeather: () => void;
  onUpdatePomodoro: (next: PomodoroState) => void;
  onUpdateTodos: (next: TodoItem[]) => void;
}

const DesktopWidgetContainer = React.memo(function DesktopWidgetContainer({
  id,
  pos,
  scaledWidth,
  scaledHeight,
  baseWidth,
  baseHeight,
  uiScale,
  sliceX,
  sliceY,
  widgetTheme,
  isDragging,
  layoutLocked,
  frozen,
  ecoMode,
  wallpaperUrl,
  blurredUrlBase,
  wallpaperStyle,
  scaledMonitorSize,
  rawMonitorSize,
  glassBlur,
  glassRefraction,
  glassOpacity,
  ambientColor,
  heroClock,
  media,
  audioMeta,
  subscribeAudio,
  telemetry,
  telemetryHistory,
  processes,
  weather,
  compactClockMode,
  pomodoro,
  durations,
  todos,
  onRegisterNode,
  onWidgetEnter,
  onWidgetLeave,
  onDragBegin,
  onDragMove,
  onDragEnd,
  onDragCancel,
  onUpdateHeroClock,
  onInputFocusChange,
  onMediaAction,
  onSetVolume,
  onOpenSpotify,
  onRequestProcesses,
  onRefreshWeather,
  onUpdatePomodoro,
  onUpdateTodos,
}: DesktopWidgetContainerProps) {
  const slicePosition = useMemo(
    () => ({ x: sliceX / uiScale, y: sliceY / uiScale }),
    [sliceX, sliceY, uiScale],
  );

  const effectiveRefraction =
    isDragging || frozen || ecoMode === 'ultraLight' ? 0 : glassRefraction;
  const isLight = widgetTheme === 'light';

  return (
    <div
      ref={(el) => onRegisterNode(id, el)}
      style={{
        position: 'absolute',
        left: pos.x,
        top: pos.y,
        width: scaledWidth,
        height: scaledHeight,
        zIndex: isDragging ? 30 : 10,
        cursor: layoutLocked ? 'default' : isDragging ? 'grabbing' : 'grab',
        willChange: isDragging ? 'transform' : undefined,
      }}
    >
      <div
        style={{
          width: baseWidth,
          height: baseHeight,
          transform: uiScale === 1 ? undefined : `scale(${uiScale})`,
          transformOrigin: 'top left',
        }}
      >
        {id === 'heroClock' && heroClock ? (
          <div
            className="w-full h-full"
            onPointerEnter={() => onWidgetEnter(id)}
            onPointerLeave={() => onWidgetLeave(id)}
            onPointerDown={(e) => onDragBegin(id, e)}
            onPointerMove={(e) => onDragMove(id, e)}
            onPointerUp={(e) => onDragEnd(id, e)}
            onPointerCancel={(e) => onDragCancel(id, e)}
          >
            <HeroClockWidget
              heroClock={heroClock}
              theme={widgetTheme}
              locked={layoutLocked}
              frozen={frozen}
              onUpdateHeroClock={onUpdateHeroClock}
              onInputFocusChange={onInputFocusChange}
            />
          </div>
        ) : (
          <div
            data-theme={widgetTheme}
            data-locked={layoutLocked ? 'true' : 'false'}
            className={`relative w-full h-full rounded-[26px] ${
              isLight ? 'liquid-theme-light' : 'liquid-theme-dark'
            }`}
            onPointerEnter={() => onWidgetEnter(id)}
            onPointerLeave={() => onWidgetLeave(id)}
            onPointerDown={(e) => onDragBegin(id, e)}
            onPointerMove={(e) => onDragMove(id, e)}
            onPointerUp={(e) => onDragEnd(id, e)}
            onPointerCancel={(e) => onDragCancel(id, e)}
          >
            {/* Absolute optical glass backdrop sibling (memoized independently from 1Hz widget content) */}
            <LiquidGlassSurface
              theme={widgetTheme}
              wallpaperUrl={wallpaperUrl}
              blurredUrlBase={blurredUrlBase}
              wallpaperStyle={wallpaperStyle}
              position={slicePosition}
              monitorSize={scaledMonitorSize}
              cacheMonitorSize={rawMonitorSize}
              blur={glassBlur}
              refraction={effectiveRefraction}
              opacity={glassOpacity}
              ambientColor={ambientColor}
              locked={layoutLocked}
              interactive
              className="w-full h-full"
              style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 0 }}
            />

            {/* Foreground interactive widget layer */}
            <div
              style={{
                position: 'relative',
                zIndex: 5,
                width: '100%',
                height: '100%',
                contain: 'layout paint style',
                transform: 'translateZ(0)',
                color: 'var(--lg-ink-primary)',
              }}
            >
              {id === 'spotify' && (
                <SpotifyWidget
                  media={media ?? null}
                  audio={audioMeta}
                  subscribeAudio={subscribeAudio}
                  theme={widgetTheme}
                  ambientColor={ambientColor}
                  frozen={frozen}
                  ecoMode={ecoMode}
                  onMediaAction={onMediaAction}
                  onSetVolume={onSetVolume}
                  onOpenSpotify={onOpenSpotify}
                />
              )}

              {id === 'telemetry' && (
                <TelemetryWidget
                  telemetry={telemetry ?? null}
                  history={telemetryHistory ?? []}
                  processes={processes ?? []}
                  theme={widgetTheme}
                  frozen={frozen}
                  onRequestProcesses={onRequestProcesses}
                />
              )}

              {id === 'clockWeather' && (
                <ClockWeatherWidget
                  weather={weather ?? null}
                  theme={widgetTheme}
                  onRefreshWeather={onRefreshWeather}
                  compactClockMode={compactClockMode}
                  frozen={frozen}
                />
              )}

              {id === 'studyFocus' && pomodoro && durations && todos && (
                <StudyFocusWidget
                  pomodoro={pomodoro}
                  durations={durations}
                  todos={todos}
                  theme={widgetTheme}
                  frozen={frozen}
                  ecoMode={ecoMode}
                  onUpdatePomodoro={onUpdatePomodoro}
                  onUpdateTodos={onUpdateTodos}
                  onInputFocusChange={onInputFocusChange}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

export interface DesktopViewProps {
  previewMode?: boolean;
}

/**
 * Transparent Desktop Studio Layer hosting the Living Atmosphere canvas, Horizon Audio visualizer,
 * borderless floating Hero Clock centerpiece, and all 4 Liquid Glass widgets with GPU-translated
 * drag-snap, memoized per-widget auto-contrast, decoupled audio subscription, and browser preview fallback.
 */
export function DesktopView({ previewMode = false }: DesktopViewProps) {
  const isElectron = typeof window !== 'undefined' && Boolean(window.liquidAPI);
  const initialDemo = useMemo(
    () =>
      createDemoBundle(
        typeof window !== 'undefined' ? window.innerWidth || 1600 : 1600,
        typeof window !== 'undefined' ? window.innerHeight || 960 : 960,
      ),
    [],
  );

  const [config, setConfig] = useState<AppConfig>(initialDemo.config);
  const [displays, setDisplays] = useState<DisplayInfo[]>(initialDemo.displays);
  const [activeDisplay, setActiveDisplay] = useState<DisplayInfo>(initialDemo.activeDisplay);
  const [wallpaper, setWallpaper] = useState<WallpaperInfo | null>(
    isElectron ? null : initialDemo.wallpaper,
  );
  const [media, setMedia] = useState<MediaState | null>(isElectron ? null : initialDemo.media);
  const [telemetry, setTelemetry] = useState<TelemetryState | null>(
    isElectron ? null : initialDemo.telemetry,
  );
  const [telemetryHistory, setTelemetryHistory] = useState<TelemetryState[]>(
    isElectron ? [] : initialDemo.telemetryHistory,
  );
  const [processes, setProcesses] = useState<ProcessInfo[]>(isElectron ? [] : DEMO_PROCESSES);
  const [audioMeta, setAudioMeta] = useState<AudioMeta | null>(() =>
    isElectron || !initialDemo.audio
      ? null
      : {
          volume: initialDemo.audio.volume,
          muted: initialDemo.audio.muted,
          mode: initialDemo.audio.mode,
        },
  );
  const [weather, setWeather] = useState<WeatherState | null>(
    isElectron ? null : initialDemo.weather,
  );
  const [pomodoro, setPomodoro] = useState<PomodoroState>(initialDemo.pomodoro);
  const [runtime, setRuntime] = useState<WorkspaceRuntimeState>(initialDemo.runtime);
  const [externalToast, setExternalToast] = useState<ToastNotification | null>(null);
  const [ambientColor, setAmbientColor] = useState<string | null>(null);
  const [forceOpenSettingsSignal, setForceOpenSettingsSignal] = useState(0);

  const configRef = useRef(config);
  configRef.current = config;
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const telemetryPreviewRef = useRef(telemetry);
  telemetryPreviewRef.current = telemetry;

  // Decoupled audio stream subscription (never triggers DesktopView re-renders per frame)
  const latestAudioRef = useRef<AudioSpectrumState | null>(isElectron ? null : initialDemo.audio);
  const audioListenersRef = useRef<Set<(data: AudioSpectrumState) => void>>(new Set());

  const subscribeAudio = useCallback((cb: (data: AudioSpectrumState) => void) => {
    audioListenersRef.current.add(cb);
    if (latestAudioRef.current) {
      cb(latestAudioRef.current);
    }
    return () => {
      audioListenersRef.current.delete(cb);
    };
  }, []);

  const pushAudioSample = useCallback((data: AudioSpectrumState) => {
    latestAudioRef.current = data;
    audioListenersRef.current.forEach((cb) => cb(data));
    setAudioMeta((prev) => {
      if (
        prev &&
        prev.volume === data.volume &&
        prev.muted === data.muted &&
        prev.mode === data.mode
      ) {
        return prev;
      }
      return { volume: data.volume, muted: data.muted, mode: data.mode };
    });
  }, []);

  // Tiny 64x36 offscreen canvas for low-memory per-widget luminance sampling (avoids retaining full 4K Image)
  const [wallpaperSampleCanvas, setWallpaperSampleCanvas] = useState<HTMLCanvasElement | null>(null);
  const [globalLuminance, setGlobalLuminance] = useState<number>(0.68);

  // GPU-accelerated drag state (only flips on drag start & end/cancel)
  const [draggingId, setDraggingId] = useState<WidgetId | null>(null);
  const widgetNodeMapRef = useRef<Map<WidgetId, HTMLDivElement>>(new Map());
  const dragSessionRef = useRef<{
    id: WidgetId;
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    currentX: number;
    currentY: number;
    dx: number;
    dy: number;
    rafId: number;
    targetEl: HTMLDivElement | null;
  } | null>(null);

  const registerWidgetNode = useCallback((id: WidgetId, el: HTMLDivElement | null) => {
    if (el) {
      widgetNodeMapRef.current.set(id, el);
    } else {
      widgetNodeMapRef.current.delete(id);
    }
  }, []);

  // Click-through tracking
  const hoveredSetRef = useRef<Set<WidgetId>>(new Set());
  const inputFocusedRef = useRef(false);
  const [inputFocused, setInputFocused] = useState(false);
  const lastIgnoreRef = useRef<boolean | null>(null);
  const lastReportedRectsRef = useRef<string>('');

  const syncIgnoreMouse = useCallback(() => {
    if (!window.liquidAPI) return;
    const interactive =
      hoveredSetRef.current.size > 0 ||
      inputFocusedRef.current ||
      dragSessionRef.current !== null;
    const ignore = !interactive;
    if (lastIgnoreRef.current !== ignore) {
      lastIgnoreRef.current = ignore;
      window.liquidAPI.setIgnoreMouse('desktop', ignore);
    }
  }, []);

  // Refs for Pomodoro 1s interval
  const pomodoroRef = useRef(pomodoro);
  const durationsRef = useRef(config.pomodoroDurations);
  useEffect(() => {
    pomodoroRef.current = pomodoro;
  }, [pomodoro]);
  useEffect(() => {
    durationsRef.current = config.pomodoroDurations;
  }, [config.pomodoroDurations]);

  // Ensure transparent document root in Electron
  useEffect(() => {
    if (isElectron && !previewMode) {
      document.documentElement.style.background = 'transparent';
      document.body.style.background = 'transparent';
    }
  }, [isElectron, previewMode]);

  // Subscribe to Electron IPC
  useEffect(() => {
    const api = window.liquidAPI;
    if (!api) return;

    let mounted = true;
    void api.getInitialState().then((initial) => {
      if (!mounted) return;
      setConfig(initial.config);
      setDisplays(initial.displays);
      setActiveDisplay(initial.activeDisplay);
      setWallpaper(initial.wallpaper);
      setMedia(initial.media);
      setTelemetry(initial.telemetry);
      if (initial.telemetry) {
        setTelemetryHistory([initial.telemetry]);
      }
      if (initial.audio) {
        latestAudioRef.current = initial.audio;
        setAudioMeta({
          volume: initial.audio.volume,
          muted: initial.audio.muted,
          mode: initial.audio.mode,
        });
        audioListenersRef.current.forEach((cb) => cb(initial.audio!));
      }
      setWeather(initial.weather);
      setPomodoro(initial.pomodoro);
      if (initial.runtime) {
        setRuntime(initial.runtime);
      }
    });

    const unsubs = [
      api.onMedia((data) => setMedia(data)),
      api.onTelemetry((data) => {
        setTelemetry(data);
        setTelemetryHistory((prev) => [...prev.slice(-59), data]);
      }),
      api.onAudioSpectrum((data) => pushAudioSample(data)),
      api.onProcesses((data) => setProcesses(data)),
      api.onConfig((next) => setConfig(next)),
      api.onDisplays((payload) => {
        setDisplays(payload.displays);
        setActiveDisplay(payload.activeDisplay);
      }),
      api.onWallpaper((wp) => setWallpaper(wp)),
      api.onWeather((w) => setWeather(w)),
      api.onPomodoro((p) =>
        setPomodoro((prev) =>
          prev.remainingSec === p.remainingSec &&
          prev.running === p.running &&
          prev.phase === p.phase &&
          prev.completedToday === p.completedToday &&
          prev.activeTaskId === p.activeTaskId &&
          prev.totalSec === p.totalSec &&
          prev.completedDate === p.completedDate
            ? prev
            : p,
        ),
      ),
      api.onRuntime((nextRuntime) => setRuntime(nextRuntime)),
      api.onToast((toast) => setExternalToast(toast)),
      api.onOpenSettings(() => setForceOpenSettingsSignal((n) => n + 1)),
    ];

    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
    };
  }, [pushAudioSample]);

  // Keep local demo runtime synced with Eco config in browser preview mode
  useEffect(() => {
    if (isElectron) return;
    const resolved = resolveRuntimeEcoState(config.eco, {
      desktopOccluded: false,
      fullscreenActive: false,
      onBattery: false,
      batteryPercent: telemetry?.batteryPercent ?? null,
    });
    setRuntime((prev) => {
      if (
        prev.effectivePerformanceMode === resolved.effectivePerformanceMode &&
        prev.frozen === resolved.frozen &&
        prev.studioEnabled === config.eco.studioEnabled
      ) {
        return prev;
      }
      return {
        ...prev,
        effectivePerformanceMode: resolved.effectivePerformanceMode,
        frozen: resolved.frozen,
        studioEnabled: config.eco.studioEnabled,
      };
    });
  }, [isElectron, config.eco, telemetry?.batteryPercent]);

  // Browser preview resize responsiveness
  useEffect(() => {
    if (isElectron) return;
    const onResize = () => {
      const w = Math.max(960, window.innerWidth);
      const h = Math.max(640, window.innerHeight);
      setActiveDisplay((prev) => ({
        ...prev,
        bounds: { x: 0, y: 0, width: w, height: h },
        workArea: { x: 0, y: 0, width: w, height: h },
      }));
      setConfig((prev) => {
        const scenePreset =
          prev.activeScene !== 'custom' ? SCENE_PRESETS[prev.activeScene] : null;
        const preset = scenePreset?.layoutPreset ?? 'showcase';
        const fresh = getDefaultLayout(w, h, preset);
        const existing = prev.layoutsByDisplay['1'];
        const merged = {} as Record<WidgetId, WidgetPosition>;
        for (const id of WIDGET_IDS) {
          merged[id] = {
            ...fresh[id],
            visible: existing?.[id]?.visible ?? fresh[id].visible,
          };
        }
        return {
          ...prev,
          layoutsByDisplay: {
            ...prev.layoutsByDisplay,
            '1': merged,
          },
        };
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isElectron]);

  // Browser demo subtle live animation pushed directly to audioListenersRef (zero React re-renders)
  useEffect(() => {
    if (
      isElectron ||
      media?.status !== 'Playing' ||
      !runtime.studioEnabled ||
      runtime.frozen ||
      runtime.effectivePerformanceMode === 'ultraLight'
    ) {
      return;
    }
    let frame = 0;
    const id = window.setInterval(() => {
      frame += 1;
      const base = latestAudioRef.current;
      if (!base) return;
      const bands = base.bands.map((_, idx) => {
        const wave =
          0.35 +
          0.28 * Math.sin(frame * 0.28 + idx * 0.65) +
          0.16 * Math.cos(frame * 0.17 - idx * 0.4);
        return Math.min(0.95, Math.max(0.08, wave * (1 - idx * 0.025)));
      });
      const nextAudio: AudioSpectrumState = {
        ...base,
        bands,
        peakL: Math.max(...bands.slice(0, 8)),
        peakR: Math.max(...bands.slice(8)),
      };
      latestAudioRef.current = nextAudio;
      audioListenersRef.current.forEach((cb) => cb(nextAudio));
    }, 90);
    return () => window.clearInterval(id);
  }, [isElectron, media?.status, runtime.studioEnabled, runtime.frozen, runtime.effectivePerformanceMode]);

  // Pomodoro 1s interval timer
  useEffect(() => {
    if (!pomodoro.running) return;
    const id = window.setInterval(() => {
      const next = tickPomodoro(pomodoroRef.current, durationsRef.current, getLocalDateStr());
      setPomodoro(next);
      window.liquidAPI?.updatePomodoro(next);
    }, 1000);
    return () => window.clearInterval(id);
  }, [pomodoro.running]);

  // Extract dominant album color for ambient glass bleed, atmosphere aurora & horizon spectrum
  useEffect(() => {
    const fastColor = parseDominantColorHex(media?.dominantColorHex);
    if (fastColor) {
      setAmbientColor(fastColor.rgb);
      return;
    }
    let cancelled = false;
    if (!media?.thumbnailBase64) {
      setAmbientColor(null);
      return;
    }
    void extractDominantColor(media.thumbnailBase64).then((res) => {
      if (!cancelled) {
        setAmbientColor(res.rgb);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [media?.dominantColorHex, media?.thumbnailBase64]);

  // Load downscaled wallpaper thumbnail into a tiny 64x36 offscreen canvas for luminance sampling
  useEffect(() => {
    if (!wallpaper?.url) {
      setWallpaperSampleCanvas(null);
      return;
    }
    let cancelled = false;
    const thumbUrl = wallpaper.blurredUrlBase
      ? buildRustBlurredWallpaperUrl(
          wallpaper.url,
          2,
          320,
          180,
          wallpaper.style,
          wallpaper.blurredUrlBase,
        )
      : null;
    const primarySrc = thumbUrl || wallpaper.url;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      setGlobalLuminance(sampleImageLuminance(img));
      if (typeof document !== 'undefined') {
        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = 64;
        sampleCanvas.height = 36;
        const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(img, 0, 0, 64, 36);
          setWallpaperSampleCanvas(sampleCanvas);
          return;
        }
      }
      setWallpaperSampleCanvas(null);
    };
    img.onerror = () => {
      if (cancelled) return;
      if (img.src !== wallpaper.url) {
        img.src = wallpaper.url;
        return;
      }
      setWallpaperSampleCanvas(null);
    };
    img.src = primarySrc;
    return () => {
      cancelled = true;
    };
  }, [wallpaper?.url, wallpaper?.blurredUrlBase, wallpaper?.style]);

  const displayKey = String(activeDisplay.id);
  const workArea = activeDisplay.workArea;
  const monitorBounds = activeDisplay.bounds;

  const uiScale = useMemo(
    () => getDisplayUiScale(workArea.width, workArea.height),
    [workArea.width, workArea.height],
  );

  const rawMonitorSize = useMemo(
    () => ({ width: monitorBounds.width, height: monitorBounds.height }),
    [monitorBounds.width, monitorBounds.height],
  );

  const scaledMonitorSize = useMemo(
    () => ({
      width: monitorBounds.width / uiScale,
      height: monitorBounds.height / uiScale,
    }),
    [monitorBounds.width, monitorBounds.height, uiScale],
  );

  const islandScale = useMemo(
    () => getIslandUiScale(workArea.width, workArea.height),
    [workArea.width, workArea.height],
  );

  const fallbackLayout = useMemo(
    () => getDefaultLayout(workArea.width, workArea.height, 'showcase'),
    [workArea.width, workArea.height],
  );

  const baseLayout = useMemo<Record<WidgetId, WidgetPosition>>(() => {
    const stored = config.layoutsByDisplay[displayKey];
    if (!stored) return fallbackLayout;
    const merged = {} as Record<WidgetId, WidgetPosition>;
    for (const id of WIDGET_IDS) {
      merged[id] = stored[id] ?? fallbackLayout[id];
    }
    return merged;
  }, [config.layoutsByDisplay, displayKey, fallbackLayout]);

  const globalTheme = useMemo<ResolvedTheme>(
    () => resolveAutoTheme(globalLuminance, config.themeMode, 0.38),
    [globalLuminance, config.themeMode],
  );

  // Memoized per-widget theme map with perceptual threshold (0.38 for glass, 0.34 for borderless HeroClock)
  const widgetThemes = useMemo<Record<WidgetId, ResolvedTheme>>(() => {
    const glassFallback = resolveAutoTheme(globalLuminance, config.themeMode, 0.38);
    const heroFallback = resolveAutoTheme(globalLuminance, config.themeMode, 0.34);
    const result: Record<WidgetId, ResolvedTheme> = {
      spotify: glassFallback,
      telemetry: glassFallback,
      clockWeather: glassFallback,
      studyFocus: glassFallback,
      heroClock: heroFallback,
    };
    if (config.themeMode !== 'auto' || !wallpaperSampleCanvas) {
      return result;
    }
    const imgW = wallpaperSampleCanvas.width;
    const imgH = wallpaperSampleCanvas.height;
    const wpStyle = wallpaper?.style ?? 'fill';
    for (const id of WIDGET_IDS) {
      const saved = baseLayout[id];
      if (!saved) continue;
      const scaledDim = getScaledWidgetDimensions(id, uiScale);
      const clamped = clampPosition(saved, scaledDim, workArea, 16);
      const mapped = mapScreenRectToWallpaperImage(
        {
          x: clamped.x + (workArea.x - monitorBounds.x),
          y: clamped.y + (workArea.y - monitorBounds.y),
          width: scaledDim.width,
          height: scaledDim.height,
        },
        monitorBounds,
        imgW,
        imgH,
        wpStyle,
      );
      const threshold = id === 'heroClock' ? 0.34 : 0.38;
      result[id] = resolveAutoTheme(
        sampleImageLuminance(wallpaperSampleCanvas, mapped),
        config.themeMode,
        threshold,
      );
    }
    return result;
  }, [
    config.themeMode,
    wallpaperSampleCanvas,
    wallpaper?.style,
    globalLuminance,
    baseLayout,
    workArea,
    monitorBounds,
    uiScale,
  ]);

  const clampedPositions = useMemo(() => {
    const out = {} as Record<WidgetId, WidgetPosition>;
    for (const id of WIDGET_IDS) {
      const saved = baseLayout[id] ?? fallbackLayout[id];
      out[id] = clampPosition(saved, getScaledWidgetDimensions(id, uiScale), workArea, 16);
    }
    return out;
  }, [baseLayout, fallbackLayout, workArea, uiScale]);

  const getWidgetPosition = useCallback(
    (id: WidgetId): WidgetPosition => clampedPositions[id],
    [clampedPositions],
  );

  // Report interactive hit-test rectangles to Rust WebView2 coordinator
  useEffect(() => {
    if (previewMode || typeof window === 'undefined' || !window.liquidAPI?.reportInteractiveRects) {
      return;
    }

    const computeAndReport = () => {
      const reportFn = window.liquidAPI?.reportInteractiveRects;
      if (!reportFn) return;

      let rects: InteractiveRect[];
      if (!runtime.studioEnabled) {
        rects = [];
      } else if (draggingId !== null || dragSessionRef.current !== null || inputFocused) {
        const vw = Math.max(1, Math.round(window.innerWidth || workArea.width || 1920));
        const vh = Math.max(1, Math.round(window.innerHeight || workArea.height || 1080));
        rects = [{ x: 0, y: 0, width: vw, height: vh }];
      } else {
        const pad = 6;
        rects = [];
        for (const id of WIDGET_IDS) {
          const pos = clampedPositions[id];
          if (!pos.visible) continue;
          const scaledDim = getScaledWidgetDimensions(id, uiScale);
          const x = Math.max(0, Math.round(pos.x - pad));
          const y = Math.max(0, Math.round(pos.y - pad));
          const right = Math.round(pos.x + scaledDim.width + pad);
          const bottom = Math.round(pos.y + scaledDim.height + pad);
          rects.push({
            x,
            y,
            width: Math.max(0, right - x),
            height: Math.max(0, bottom - y),
          });
        }
      }

      const serialized = JSON.stringify(rects);
      if (lastReportedRectsRef.current !== serialized) {
        lastReportedRectsRef.current = serialized;
        reportFn('desktop', rects);
      }
    };

    computeAndReport();
    window.addEventListener('resize', computeAndReport);
    return () => {
      window.removeEventListener('resize', computeAndReport);
    };
  }, [
    previewMode,
    runtime.studioEnabled,
    draggingId,
    inputFocused,
    clampedPositions,
    uiScale,
    workArea.width,
    workArea.height,
    monitorBounds.width,
    monitorBounds.height,
    activeDisplay.scaleFactor,
  ]);

  const islandTheme = useMemo((): ResolvedTheme => {
    if (config.themeMode !== 'auto') return config.themeMode;
    if (!wallpaperSampleCanvas) return resolveAutoTheme(globalLuminance, config.themeMode, 0.38);
    const mapped = mapScreenRectToWallpaperImage(
      {
        x: Math.max(0, workArea.width / 2 - 180),
        y: 6,
        width: 360,
        height: 48,
      },
      monitorBounds,
      wallpaperSampleCanvas.width,
      wallpaperSampleCanvas.height,
      wallpaper?.style ?? 'fill',
    );
    return resolveAutoTheme(
      sampleImageLuminance(wallpaperSampleCanvas, mapped),
      config.themeMode,
      0.38,
    );
  }, [
    config.themeMode,
    wallpaperSampleCanvas,
    wallpaper?.style,
    globalLuminance,
    workArea.width,
    monitorBounds,
  ]);

  // Action handlers (live IPC or local demo fallback)
  const handleUpdateConfig = useCallback((patch: Partial<AppConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
    if (window.liquidAPI) {
      void window.liquidAPI.updateConfig(patch);
    }
  }, []);

  const handleUpdateHeroClock = useCallback(
    (patch: Partial<HeroClockConfig>) => {
      const nextHeroClock: HeroClockConfig = { ...configRef.current.heroClock, ...patch };
      handleUpdateConfig({ heroClock: nextHeroClock });
    },
    [handleUpdateConfig],
  );

  const handleUpdatePomodoro = useCallback((next: PomodoroState) => {
    setPomodoro(next);
    window.liquidAPI?.updatePomodoro(next);
  }, []);

  const handleUpdateTodos = useCallback(
    (nextTodos: AppConfig['todos']) => {
      handleUpdateConfig({ todos: nextTodos });
    },
    [handleUpdateConfig],
  );

  const handleMediaAction = useCallback(
    (action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number) => {
      if (window.liquidAPI) {
        window.liquidAPI.mediaAction(action, positionSec);
        return;
      }
      setMedia((prev) => {
        if (!prev) return prev;
        const now = Date.now();
        if (action === 'playPause') {
          return {
            ...prev,
            status: prev.status === 'Playing' ? 'Paused' : 'Playing',
            updatedAt: now,
          };
        }
        if (action === 'seek' && typeof positionSec === 'number') {
          return { ...prev, positionSec, updatedAt: now };
        }
        if (action === 'next' || action === 'prev') {
          const tracks = [
            { title: 'Anh Chỉ Muốn', artist: 'Ronboogz', album: 'Anh Chỉ Muốn (Single)', durationSec: 184 },
            { title: 'Nơi Này Có Anh', artist: 'Sơn Tùng M-TP', album: 'm-tp M-TP', durationSec: 260 },
            { title: 'Chuyện Đôi Ta', artist: 'Emcee L (Da LAB)', album: 'Single', durationSec: 208 },
          ];
          const curIdx = Math.max(0, tracks.findIndex((t) => t.title === prev.title));
          const nextIdx = (curIdx + (action === 'next' ? 1 : tracks.length - 1)) % tracks.length;
          return {
            ...prev,
            ...tracks[nextIdx],
            positionSec: 0,
            status: 'Playing',
            updatedAt: now,
          };
        }
        return prev;
      });
    },
    [],
  );

  const handleSetVolume = useCallback(
    (level?: number, mute?: boolean) => {
      if (window.liquidAPI) {
        window.liquidAPI.setVolume(level, mute);
        return;
      }
      const base = latestAudioRef.current;
      if (!base) return;
      const next: AudioSpectrumState = {
        ...base,
        volume: typeof level === 'number' ? level : base.volume,
        muted: typeof mute === 'boolean' ? mute : base.muted,
      };
      pushAudioSample(next);
    },
    [pushAudioSample],
  );

  const handleOpenSpotify = useCallback(() => {
    if (window.liquidAPI) {
      window.liquidAPI.openSpotify();
    }
  }, []);

  const handleInputFocusChange = useCallback(
    (focused: boolean) => {
      inputFocusedRef.current = focused;
      setInputFocused(focused);
      window.liquidAPI?.setFocusable?.('desktop', focused);
      syncIgnoreMouse();
    },
    [syncIgnoreMouse],
  );

  const handleRequestProcesses = useCallback(() => {
    if (window.liquidAPI) {
      window.liquidAPI.requestProcesses();
    } else {
      setProcesses(DEMO_PROCESSES);
    }
  }, []);

  const handleRefreshWeather = useCallback(() => {
    if (window.liquidAPI) {
      void window.liquidAPI.refreshWeather();
    } else {
      setWeather((prev) => (prev ? { ...prev, updatedAt: Date.now() } : prev));
    }
  }, []);

  const handleResetLayout = useCallback(
    (preset: LayoutPreset) => {
      if (window.liquidAPI) {
        void window.liquidAPI.resetLayout(preset);
        return;
      }
      const nextLayout = getDefaultLayout(workArea.width, workArea.height, preset);
      setConfig((prev) => ({
        ...prev,
        layoutsByDisplay: {
          ...prev.layoutsByDisplay,
          [displayKey]: nextLayout,
        },
      }));
    },
    [workArea.width, workArea.height, displayKey],
  );

  const handleApplyScene = useCallback(
    (scene: Exclude<SceneId, 'custom'>) => {
      if (window.liquidAPI) {
        void window.liquidAPI.applyScene(scene);
        return;
      }
      const preset = SCENE_PRESETS[scene];
      if (!preset) return;
      const freshLayout = getDefaultLayout(workArea.width, workArea.height, preset.layoutPreset);
      const nextLayout = {} as Record<WidgetId, WidgetPosition>;
      for (const id of WIDGET_IDS) {
        nextLayout[id] = { ...freshLayout[id], visible: preset.widgets[id] };
      }
      setConfig((prev) => ({
        ...prev,
        activeScene: scene,
        layoutsByDisplay: {
          ...prev.layoutsByDisplay,
          [displayKey]: nextLayout,
        },
        atmosphere: {
          ...prev.atmosphere,
          ...preset.atmosphere,
        },
        horizonAudio: {
          ...prev.horizonAudio,
          enabled: preset.horizonAudio.enabled,
          style: preset.horizonAudio.style ?? prev.horizonAudio.style,
        },
        dock: {
          ...prev.dock,
          mode: preset.dockMode ?? prev.dock.mode,
        },
      }));
      setExternalToast({
        id: Date.now(),
        kind: 'scene',
        title: `Chế độ ${preset.name}`,
        subtitle: preset.labelVi,
      });
    },
    [workArea.width, workArea.height, displayKey],
  );

  const handleRestoreTaskbar = useCallback(() => {
    if (window.liquidAPI) {
      void window.liquidAPI.restoreTaskbar();
      return;
    }
    setConfig((prev) => ({
      ...prev,
      taskbar: {
        hybridAutoHide: false,
        style: 'default',
        centerAlign: false,
        compactSearch: false,
      },
    }));
    setExternalToast({
      id: Date.now(),
      kind: 'taskbar',
      title: 'Đã khôi phục Taskbar gốc',
      subtitle: 'Trở về giao diện mặc định Windows 11',
    });
  }, []);

  const handleToggleStudio = useCallback(() => {
    if (window.liquidAPI) {
      void window.liquidAPI.toggleStudio();
      return;
    }
    const nextEnabled = !configRef.current.eco.studioEnabled;
    setConfig((prev) => ({
      ...prev,
      eco: { ...prev.eco, studioEnabled: nextEnabled },
    }));
    setExternalToast({
      id: Date.now(),
      kind: 'studio',
      title: nextEnabled ? 'Đã bật Desktop Studio' : 'Đã ẩn Desktop Studio',
      subtitle: nextEnabled ? 'Living Desktop đang hoạt động' : 'Tạm dừng toàn bộ hiệu ứng',
    });
  }, []);

  const handleToggleEco = useCallback(() => {
    if (window.liquidAPI) {
      void window.liquidAPI.toggleEco();
      return;
    }
    const current = configRef.current.eco.performanceMode;
    const nextMode: PerformanceMode = current === 'ultraLight' ? 'balanced' : 'ultraLight';
    setConfig((prev) => ({
      ...prev,
      eco: { ...prev.eco, performanceMode: nextMode },
    }));
    setExternalToast({
      id: Date.now(),
      kind: 'eco',
      title: nextMode === 'ultraLight' ? 'Siêu nhẹ (Eco) đã bật' : 'Chế độ Cân bằng',
      subtitle:
        nextMode === 'ultraLight' ? '0% GPU nền • Tiết kiệm pin tối đa' : 'Hiệu ứng mượt 24 FPS',
    });
  }, []);

  // Bidirectional #/preview state sync between DesktopView and DockView via window CustomEvents
  useEffect(() => {
    if (isElectron || !previewMode) return;

    const onPreviewScene = (event: Event) => {
      const scene = (event as CustomEvent<Exclude<SceneId, 'custom'>>).detail;
      if (scene === 'showcase' || scene === 'focus' || scene === 'dev' || scene === 'zen') {
        handleApplyScene(scene);
      }
    };

    const onPreviewToggleEco = () => {
      handleToggleEco();
    };

    const onOpenSettings = () => {
      setForceOpenSettingsSignal((n) => n + 1);
    };

    const onPreviewDockConfig = (event: Event) => {
      const patch = (event as CustomEvent<Partial<AppConfig['dock']>>).detail;
      if (patch && typeof patch === 'object') {
        handleUpdateConfig({
          dock: { ...configRef.current.dock, ...patch },
        });
      }
    };

    const onPreviewVolume = (event: Event) => {
      const detail = (event as CustomEvent<{ level?: number; mute?: boolean }>).detail;
      if (detail && typeof detail === 'object') {
        handleSetVolume(detail.level, detail.mute);
      }
    };

    const onPreviewToast = (event: Event) => {
      const detail = (event as CustomEvent<Omit<ToastNotification, 'id'>>).detail;
      if (detail && detail.title) {
        setExternalToast({
          id: Date.now(),
          kind: detail.kind ?? 'info',
          title: detail.title,
          subtitle: detail.subtitle,
        });
      }
    };

    const onSyncRequest = () => {
      window.dispatchEvent(
        new CustomEvent('liquid:preview-state', {
          detail: {
            config: configRef.current,
            runtime: runtimeRef.current,
            audio: latestAudioRef.current,
            telemetry: telemetryPreviewRef.current,
          },
        }),
      );
    };

    window.addEventListener('liquid:preview-scene', onPreviewScene);
    window.addEventListener('liquid:preview-toggle-eco', onPreviewToggleEco);
    window.addEventListener('liquid:open-settings', onOpenSettings);
    window.addEventListener('liquid:preview-dock-config', onPreviewDockConfig);
    window.addEventListener('liquid:preview-volume', onPreviewVolume);
    window.addEventListener('liquid:preview-toast', onPreviewToast);
    window.addEventListener('liquid:preview-sync-request', onSyncRequest);

    return () => {
      window.removeEventListener('liquid:preview-scene', onPreviewScene);
      window.removeEventListener('liquid:preview-toggle-eco', onPreviewToggleEco);
      window.removeEventListener('liquid:open-settings', onOpenSettings);
      window.removeEventListener('liquid:preview-dock-config', onPreviewDockConfig);
      window.removeEventListener('liquid:preview-volume', onPreviewVolume);
      window.removeEventListener('liquid:preview-toast', onPreviewToast);
      window.removeEventListener('liquid:preview-sync-request', onSyncRequest);
    };
  }, [isElectron, previewMode, handleApplyScene, handleToggleEco, handleUpdateConfig, handleSetVolume]);

  useEffect(() => {
    if (isElectron || !previewMode) return;
    window.dispatchEvent(
      new CustomEvent('liquid:preview-state', {
        detail: { config, runtime, audio: audioMeta, telemetry },
      }),
    );
  }, [isElectron, previewMode, config, runtime, audioMeta, telemetry]);

  const handleSwitchMonitor = useCallback(
    (displayId: number) => {
      if (window.liquidAPI) {
        void window.liquidAPI.switchMonitor(displayId);
        return;
      }
      const target = displays.find((d) => d.id === displayId);
      if (!target) return;
      setActiveDisplay(target);
      setConfig((prev) => ({
        ...prev,
        activeDisplayId: target.id,
        layoutsByDisplay: {
          ...prev.layoutsByDisplay,
          [String(target.id)]:
            prev.layoutsByDisplay[String(target.id)] ??
            getDefaultLayout(target.workArea.width, target.workArea.height, 'showcase'),
        },
      }));
    },
    [displays],
  );

  const handleSearchCity = useCallback(async (q: string): Promise<CityResult[]> => {
    if (window.liquidAPI) {
      return window.liquidAPI.searchCity(q);
    }
    const lower = q.trim().toLowerCase();
    return DEMO_CITIES.filter(
      (c) =>
        c.name.toLowerCase().includes(lower) ||
        c.country.toLowerCase().includes(lower),
    );
  }, []);

  const handleSelectCity = useCallback(
    (city: { name: string; country: string; lat: number; lon: number }) => {
      if (window.liquidAPI) {
        void window.liquidAPI.selectCity(city);
        return;
      }
      setConfig((prev) => ({ ...prev, city }));
      setWeather((prev) =>
        prev
          ? {
              ...prev,
              cityName: city.name,
              country: city.country,
              updatedAt: Date.now(),
            }
          : prev,
      );
    },
    [],
  );

  const handleToggleWidget = useCallback(
    (id: WidgetId) => {
      const currentPos = getWidgetPosition(id);
      const nextPos: WidgetPosition = { ...currentPos, visible: !currentPos.visible };
      if (window.liquidAPI) {
        void window.liquidAPI.updateWidgetPosition(displayKey, id, {
          visible: nextPos.visible,
        });
      }
      setConfig((prev) => ({
        ...prev,
        activeScene: 'custom',
        layoutsByDisplay: {
          ...prev.layoutsByDisplay,
          [displayKey]: {
            ...baseLayout,
            [id]: nextPos,
          },
        },
      }));
    },
    [getWidgetPosition, displayKey, baseLayout],
  );

  const handleWidgetEnter = useCallback(
    (id: WidgetId) => {
      hoveredSetRef.current.add(id);
      syncIgnoreMouse();
    },
    [syncIgnoreMouse],
  );

  const handleWidgetLeave = useCallback(
    (id: WidgetId) => {
      hoveredSetRef.current.delete(id);
      syncIgnoreMouse();
    },
    [syncIgnoreMouse],
  );

  const cancelActiveDrag = useCallback(() => {
    const session = dragSessionRef.current;
    if (!session) return;
    if (session.rafId) {
      window.cancelAnimationFrame(session.rafId);
    }
    const node = widgetNodeMapRef.current.get(session.id);
    if (node) {
      node.style.removeProperty('transform');
    }
    if (session.targetEl && session.targetEl.hasPointerCapture?.(session.pointerId)) {
      session.targetEl.releasePointerCapture(session.pointerId);
    }
    dragSessionRef.current = null;
    setDraggingId(null);
    syncIgnoreMouse();
  }, [syncIgnoreMouse]);

  useEffect(() => {
    if (!draggingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cancelActiveDrag();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draggingId, cancelActiveDrag]);

  // GPU-accelerated pointer-capture drag handlers (rAF + translate3d, zero 240Hz React re-renders)
  const beginDrag = useCallback(
    (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => {
      if (configRef.current.layoutLocked || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'button, input, textarea, select, a, label, [role="slider"], [data-no-drag="true"]',
        )
      ) {
        return;
      }

      const pos = getWidgetPosition(id);
      e.currentTarget.setPointerCapture(e.pointerId);
      dragSessionRef.current = {
        id,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origX: pos.x,
        origY: pos.y,
        currentX: pos.x,
        currentY: pos.y,
        dx: 0,
        dy: 0,
        rafId: 0,
        targetEl: e.currentTarget,
      };
      setDraggingId(id);
      syncIgnoreMouse();
    },
    [getWidgetPosition, syncIgnoreMouse],
  );

  const moveDrag = useCallback(
    (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => {
      const session = dragSessionRef.current;
      if (!session || session.id !== id) return;
      const raw = {
        x: session.origX + (e.clientX - session.startX),
        y: session.origY + (e.clientY - session.startY),
      };
      const clamped = clampPosition(raw, getScaledWidgetDimensions(id, uiScale), workArea, 16);
      session.currentX = clamped.x;
      session.currentY = clamped.y;
      session.dx = clamped.x - session.origX;
      session.dy = clamped.y - session.origY;

      if (!session.rafId) {
        session.rafId = window.requestAnimationFrame(() => {
          const active = dragSessionRef.current;
          if (!active || active.id !== id) return;
          active.rafId = 0;
          const node = widgetNodeMapRef.current.get(id);
          if (node) {
            node.style.transform = `translate3d(${active.dx}px, ${active.dy}px, 0)`;
          }
        });
      }
    },
    [workArea, uiScale],
  );

  const endDrag = useCallback(
    (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => {
      const session = dragSessionRef.current;
      if (!session || session.id !== id) return;
      if (session.rafId) {
        window.cancelAnimationFrame(session.rafId);
      }
      const node = widgetNodeMapRef.current.get(id);
      if (node) {
        node.style.removeProperty('transform');
      }
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const snapped = clampPosition(
        snapToGrid({ x: session.currentX, y: session.currentY }, 16),
        getScaledWidgetDimensions(id, uiScale),
        workArea,
        16,
      );
      dragSessionRef.current = null;
      setDraggingId(null);
      syncIgnoreMouse();

      setConfig((prev) => ({
        ...prev,
        layoutsByDisplay: {
          ...prev.layoutsByDisplay,
          [displayKey]: {
            ...baseLayout,
            [id]: { ...baseLayout[id], x: snapped.x, y: snapped.y },
          },
        },
      }));
      if (window.liquidAPI) {
        void window.liquidAPI.updateWidgetPosition(displayKey, id, {
          x: snapped.x,
          y: snapped.y,
        });
      }
    },
    [workArea, displayKey, baseLayout, syncIgnoreMouse, uiScale],
  );

  const cancelDrag = useCallback(
    (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => {
      const session = dragSessionRef.current;
      if (!session || session.id !== id) return;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      cancelActiveDrag();
    },
    [cancelActiveDrag],
  );

  const showBackdrop = previewMode || !isElectron;
  const dockEnabled = config.dock.enabled && config.dock.mode !== 'hidden';
  const heroClockVisible = Boolean(baseLayout.heroClock?.visible);
  const isMediaPlaying = media?.status === 'Playing';

  return (
    <div
      className="relative w-full h-full overflow-hidden"
      style={{
        background: 'transparent',
      }}
    >
      <LiquidGlassFilters refractionScale={config.glassRefraction} />

      {/* Browser preview / combined QA wallpaper backdrop */}
      {showBackdrop && wallpaper?.url && (
        <img
          src={wallpaper.url}
          alt=""
          draggable={false}
          className="absolute inset-0 w-full h-full object-cover pointer-events-none select-none"
          style={{ zIndex: 0 }}
        />
      )}

      {/* Living Desktop Atmosphere & Horizon Audio layers (gated by Studio toggle) */}
      {runtime.studioEnabled && (
        <>
          <LivingAtmosphereCanvas
            atmosphere={config.atmosphere}
            runtime={runtime}
            weather={weather}
            isPlaying={isMediaPlaying}
            pomodoroRunning={pomodoro.running}
            pomodoroPhase={pomodoro.phase}
            ambientColor={ambientColor}
            theme={globalTheme}
          />

          <HorizonAudioVisualizer
            horizonAudio={config.horizonAudio}
            runtime={runtime}
            isPlaying={isMediaPlaying}
            subscribeAudio={subscribeAudio}
            ambientColor={ambientColor}
            theme={globalTheme}
            dockEnabled={dockEnabled}
          />

          {/* Render all 5 visible Desktop widgets */}
          {WIDGET_IDS.map((id) => {
            const pos = clampedPositions[id];
            if (!pos.visible) return null;
            const dim = WIDGET_DIMENSIONS[id];
            const scaledDim = getScaledWidgetDimensions(id, uiScale);
            const sliceX = pos.x + (workArea.x - monitorBounds.x);
            const sliceY = pos.y + (workArea.y - monitorBounds.y);

            return (
              <DesktopWidgetContainer
                key={id}
                id={id}
                pos={pos}
                scaledWidth={scaledDim.width}
                scaledHeight={scaledDim.height}
                baseWidth={dim.width}
                baseHeight={dim.height}
                uiScale={uiScale}
                sliceX={sliceX}
                sliceY={sliceY}
                widgetTheme={widgetThemes[id]}
                isDragging={draggingId === id}
                layoutLocked={config.layoutLocked}
                frozen={runtime.frozen}
                ecoMode={runtime.effectivePerformanceMode}
                wallpaperUrl={wallpaper?.url ?? null}
                blurredUrlBase={wallpaper?.blurredUrlBase ?? null}
                wallpaperStyle={wallpaper?.style ?? 'fill'}
                scaledMonitorSize={scaledMonitorSize}
                rawMonitorSize={rawMonitorSize}
                glassBlur={config.glassBlur}
                glassRefraction={config.glassRefraction}
                glassOpacity={config.glassOpacity}
                ambientColor={id === 'spotify' ? ambientColor : null}
                heroClock={id === 'heroClock' ? config.heroClock : undefined}
                media={id === 'spotify' ? media : undefined}
                audioMeta={id === 'spotify' ? audioMeta : undefined}
                subscribeAudio={id === 'spotify' ? subscribeAudio : undefined}
                telemetry={id === 'telemetry' ? telemetry : undefined}
                telemetryHistory={id === 'telemetry' ? telemetryHistory : undefined}
                processes={id === 'telemetry' ? processes : undefined}
                weather={id === 'clockWeather' ? weather : undefined}
                compactClockMode={id === 'clockWeather' ? heroClockVisible : undefined}
                pomodoro={id === 'studyFocus' ? pomodoro : undefined}
                durations={id === 'studyFocus' ? config.pomodoroDurations : undefined}
                todos={id === 'studyFocus' ? config.todos : undefined}
                onRegisterNode={registerWidgetNode}
                onWidgetEnter={handleWidgetEnter}
                onWidgetLeave={handleWidgetLeave}
                onDragBegin={beginDrag}
                onDragMove={moveDrag}
                onDragEnd={endDrag}
                onDragCancel={cancelDrag}
                onUpdateHeroClock={handleUpdateHeroClock}
                onInputFocusChange={handleInputFocusChange}
                onMediaAction={handleMediaAction}
                onSetVolume={handleSetVolume}
                onOpenSpotify={handleOpenSpotify}
                onRequestProcesses={handleRequestProcesses}
                onRefreshWeather={handleRefreshWeather}
                onUpdatePomodoro={handleUpdatePomodoro}
                onUpdateTodos={handleUpdateTodos}
              />
            );
          })}
        </>
      )}

      {/* Combined Browser Preview Overlay for Dynamic Island */}
      {previewMode && (
        <div
          className="fixed left-1/2 -translate-x-1/2 pointer-events-none"
          style={{
            top: 0,
            width: 520,
            height: 380,
            zIndex: 50,
            transform: islandScale === 1 ? undefined : `scale(${islandScale})`,
            transformOrigin: 'top center',
          }}
        >
          <DynamicIsland
            media={media}
            telemetry={telemetry}
            audio={audioMeta}
            subscribeAudio={subscribeAudio}
            pomodoro={pomodoro}
            config={config}
            displays={displays}
            activeDisplay={activeDisplay}
            theme={islandTheme}
            ambientColor={ambientColor}
            forceOpenSettingsSignal={forceOpenSettingsSignal}
            runtime={runtime}
            externalToast={externalToast}
            onMediaAction={handleMediaAction}
            onSetVolume={handleSetVolume}
            onUpdatePomodoro={handleUpdatePomodoro}
            onUpdateConfig={handleUpdateConfig}
            onSwitchMonitor={handleSwitchMonitor}
            onResetLayout={handleResetLayout}
            onSearchCity={handleSearchCity}
            onSelectCity={handleSelectCity}
            onToggleWidget={handleToggleWidget}
            onApplyScene={handleApplyScene}
            onRestoreTaskbar={handleRestoreTaskbar}
            onToggleStudio={handleToggleStudio}
            onToggleEco={handleToggleEco}
            onHoverInteractive={() => {}}
          />
        </div>
      )}
    </div>
  );
}

export default DesktopView;
export { resetPomodoro, switchPomodoroPhase, togglePomodoroRunning };
