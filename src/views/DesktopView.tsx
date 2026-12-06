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
  WIDGET_IDS,
  clampPosition,
  getDefaultLayout,
  getDisplayUiScale,
  getIslandUiScale,
  getScaledWidgetDimensions,
  getWidgetRect,
  resizeWidgetRect,
  type Point,
  type ResizeCorner,
  type WidgetRect,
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

const RESIZE_CORNERS: ReadonlyArray<{ corner: ResizeCorner; label: string }> = [
  { corner: 'top-left', label: 'trên trái' },
  { corner: 'top-right', label: 'trên phải' },
  { corner: 'bottom-left', label: 'dưới trái' },
  { corner: 'bottom-right', label: 'dưới phải' },
];

interface WidgetGesture {
  id: WidgetId;
  displayArea: string;
  pointerId: number;
  target: HTMLDivElement;
  origin: WidgetRect;
  start: Point;
  corner: ResizeCorner | null;
}

interface DesktopWidgetContainerProps {
  id: WidgetId;
  pos: WidgetRect;
  contentScale: number;
  sliceX: number;
  sliceY: number;
  zIndex: number;
  editingMode: ResizeCorner | 'move' | undefined;
  widgetTheme: ResolvedTheme;
  layoutLocked: boolean;
  frozen: boolean;
  ecoMode: PerformanceMode;
  wallpaperUrl: string | null;
  blurredUrlBase: string | null;
  wallpaperStyle: WallpaperInfo['style'];
  monitorBoundsWidth: number;
  monitorBoundsHeight: number;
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
  onWidgetEnter: (id: WidgetId) => void;
  onWidgetLeave: (id: WidgetId) => void;
  onGestureBegin: (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => void;
  onLostCapture: (e: React.PointerEvent<HTMLDivElement>) => void;
  onKeyboardResize: (id: WidgetId, corner: ResizeCorner, e: React.KeyboardEvent) => void;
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
  contentScale,
  sliceX,
  sliceY,
  zIndex,
  editingMode,
  widgetTheme,
  layoutLocked,
  frozen,
  ecoMode,
  wallpaperUrl,
  blurredUrlBase,
  wallpaperStyle,
  monitorBoundsWidth,
  monitorBoundsHeight,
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
  onWidgetEnter,
  onWidgetLeave,
  onGestureBegin,
  onLostCapture,
  onKeyboardResize,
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
    () => ({ x: sliceX / contentScale, y: sliceY / contentScale }),
    [sliceX, sliceY, contentScale],
  );

  const contentMonitorSize = useMemo(
    () => ({
      width: monitorBoundsWidth / contentScale,
      height: monitorBoundsHeight / contentScale,
    }),
    [monitorBoundsWidth, monitorBoundsHeight, contentScale],
  );

  const effectiveRefraction =
    editingMode !== undefined || frozen || ecoMode === 'ultraLight' ? 0 : glassRefraction;
  const isLight = widgetTheme === 'light';

  return (
    <div
      className="desktop-widget"
      data-widget-id={id}
      data-layout-unlocked={!layoutLocked}
      data-editing={editingMode}
      onPointerEnter={() => onWidgetEnter(id)}
      onPointerLeave={() => onWidgetLeave(id)}
      onPointerDown={(e) => onGestureBegin(id, e)}
      onLostPointerCapture={onLostCapture}
      style={{
        position: 'absolute',
        left: pos.x,
        top: pos.y,
        width: pos.width,
        height: pos.height,
        zIndex,
        willChange: editingMode !== undefined ? 'left, top, width, height' : undefined,
      }}
    >
      <div
        style={{
          width: pos.width / contentScale,
          height: pos.height / contentScale,
          transform: contentScale === 1 ? undefined : `scale(${contentScale})`,
          transformOrigin: 'top left',
        }}
      >
        {id === 'heroClock' && heroClock ? (
          <HeroClockWidget
            heroClock={heroClock}
            theme={widgetTheme}
            locked={layoutLocked}
            frozen={frozen}
            onUpdateHeroClock={onUpdateHeroClock}
            onInputFocusChange={onInputFocusChange}
          />
        ) : (
          <div
            data-theme={widgetTheme}
            data-locked={layoutLocked ? 'true' : 'false'}
            className={`relative w-full h-full rounded-[26px] ${
              isLight ? 'liquid-theme-light' : 'liquid-theme-dark'
            }`}
          >
            {/* Absolute optical glass backdrop sibling (memoized independently from 1Hz widget content) */}
            <LiquidGlassSurface
              theme={widgetTheme}
              wallpaperUrl={wallpaperUrl}
              blurredUrlBase={blurredUrlBase}
              wallpaperStyle={wallpaperStyle}
              position={slicePosition}
              monitorSize={contentMonitorSize}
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
      {!layoutLocked &&
        RESIZE_CORNERS.map(({ corner, label }) => (
          <button
            key={corner}
            type="button"
            className="desktop-widget-resize"
            data-resize-corner={corner}
            aria-label={`Đổi kích thước widget từ góc ${label}`}
            onKeyDown={(e) => onKeyboardResize(id, corner, e)}
          />
        ))}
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

  // Widget move & 4-corner resize gesture state
  const [widgetPreview, setWidgetPreview] = useState<{
    id: WidgetId;
    rect: WidgetRect;
    corner: ResizeCorner | null;
  } | null>(null);
  const widgetGestureRef = useRef<WidgetGesture | null>(null);
  const [widgetStack, setWidgetStack] = useState(WIDGET_IDS);
  const browserEditedWidgets = useRef(new Set<WidgetId>());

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
      widgetGestureRef.current !== null;
    const ignore = !interactive;
    if (lastIgnoreRef.current !== ignore) {
      lastIgnoreRef.current = ignore;
      window.liquidAPI.setIgnoreMouse('desktop', ignore);
    }
  }, []);

  const cancelWidgetGesture = useCallback(() => {
    const session = widgetGestureRef.current;
    if (!session) return;
    widgetGestureRef.current = null;
    setWidgetPreview(null);
    if (session.target.hasPointerCapture?.(session.pointerId)) {
      session.target.releasePointerCapture(session.pointerId);
    }
    syncIgnoreMouse();
  }, [syncIgnoreMouse]);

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
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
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
            ...(browserEditedWidgets.current.has(id) ? existing?.[id] ?? fresh[id] : fresh[id]),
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
  const displayArea = `${displayKey}:${workArea.x}:${workArea.y}:${workArea.width}:${workArea.height}`;

  const uiScale = useMemo(
    () => getDisplayUiScale(workArea.width, workArea.height),
    [workArea.width, workArea.height],
  );

  const rawMonitorSize = useMemo(
    () => ({ width: monitorBounds.width, height: monitorBounds.height }),
    [monitorBounds.width, monitorBounds.height],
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

  const layoutRects = useMemo(() => {
    const rects = {} as Record<WidgetId, WidgetRect>;
    for (const id of WIDGET_IDS) {
      rects[id] = getWidgetRect(id, baseLayout[id], uiScale, workArea);
    }
    return rects;
  }, [baseLayout, uiScale, workArea]);

  useEffect(() => {
    const session = widgetGestureRef.current;
    if (session && (config.layoutLocked || session.displayArea !== displayArea)) {
      cancelWidgetGesture();
    }
  }, [cancelWidgetGesture, displayArea, config.layoutLocked]);

  useEffect(() => {
    for (const id of hoveredSetRef.current) {
      if (!runtime.studioEnabled || !baseLayout[id].visible) {
        hoveredSetRef.current.delete(id);
      }
    }
    const session = widgetGestureRef.current;
    if (session && (!runtime.studioEnabled || !baseLayout[session.id].visible)) {
      cancelWidgetGesture();
    }
    syncIgnoreMouse();
  }, [baseLayout, cancelWidgetGesture, runtime.studioEnabled, syncIgnoreMouse]);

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
      const rect = layoutRects[id];
      const mapped = mapScreenRectToWallpaperImage(
        {
          ...rect,
          x: rect.x + (workArea.x - monitorBounds.x),
          y: rect.y + (workArea.y - monitorBounds.y),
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
    layoutRects,
    workArea,
    monitorBounds,
  ]);

  // Report interactive hit-test rectangles to Rust WebView2 coordinator
  const gestureActive = widgetPreview !== null;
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
      } else if (gestureActive || inputFocused) {
        const vw = Math.max(1, Math.round(window.innerWidth || workArea.width || 1920));
        const vh = Math.max(1, Math.round(window.innerHeight || workArea.height || 1080));
        rects = [{ x: 0, y: 0, width: vw, height: vh }];
      } else {
        const pad = 6;
        rects = [];
        for (const id of WIDGET_IDS) {
          if (!baseLayout[id].visible) continue;
          const pos = layoutRects[id];
          const x = Math.max(0, Math.round(pos.x - pad));
          const y = Math.max(0, Math.round(pos.y - pad));
          const right = Math.round(pos.x + pos.width + pad);
          const bottom = Math.round(pos.y + pos.height + pad);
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
    gestureActive,
    inputFocused,
    baseLayout,
    layoutRects,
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
      cancelWidgetGesture();
      setWidgetStack(WIDGET_IDS);
      if (window.liquidAPI) {
        void window.liquidAPI.resetLayout(preset);
        return;
      }
      browserEditedWidgets.current.clear();
      const nextLayout = getDefaultLayout(workArea.width, workArea.height, preset);
      setConfig((prev) => ({
        ...prev,
        layoutsByDisplay: {
          ...prev.layoutsByDisplay,
          [displayKey]: nextLayout,
        },
      }));
    },
    [cancelWidgetGesture, workArea.width, workArea.height, displayKey],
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
      const currentPos = baseLayout[id];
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
    [displayKey, baseLayout],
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

  const saveWidgetRect = useCallback(
    (id: WidgetId, origin: WidgetRect, rect: WidgetRect) => {
      const patch: Partial<WidgetPosition> = { x: rect.x, y: rect.y };
      if (rect.width !== origin.width) patch.width = rect.width;
      if (rect.height !== origin.height) patch.height = rect.height;
      if (
        rect.x === origin.x &&
        rect.y === origin.y &&
        patch.width === undefined &&
        patch.height === undefined
      ) {
        return;
      }

      const api = window.liquidAPI;
      if (!api) browserEditedWidgets.current.add(id);
      const previous = baseLayout[id];
      const optimistic = { ...previous, ...patch };
      setConfig((prev) => ({
        ...prev,
        layoutsByDisplay: {
          ...prev.layoutsByDisplay,
          [displayKey]: { ...(prev.layoutsByDisplay[displayKey] ?? baseLayout), [id]: optimistic },
        },
      }));

      void api?.updateWidgetPosition(displayKey, id, patch).catch((error) => {
        console.error('Could not save widget layout', error);
        setConfig((prev) => {
          const layout = prev.layoutsByDisplay[displayKey];
          if (layout?.[id] !== optimistic) return prev;
          return {
            ...prev,
            layoutsByDisplay: {
              ...prev.layoutsByDisplay,
              [displayKey]: { ...layout, [id]: previous },
            },
          };
        });
      });
    },
    [baseLayout, displayKey],
  );

  const bringWidgetForward = useCallback((id: WidgetId) => {
    setWidgetStack((prev) =>
      prev.at(-1) === id ? prev : [...prev.filter((item) => item !== id), id],
    );
  }, []);

  const resizeWidget = useCallback(
    (id: WidgetId, origin: WidgetRect, corner: ResizeCorner, delta: Point) => {
      const defaults = getScaledWidgetDimensions(id, uiScale);
      const minimum = {
        width: Math.round(defaults.width * 0.75),
        height: Math.round(defaults.height * 0.75),
      };
      return resizeWidgetRect(origin, corner, delta, minimum, workArea);
    },
    [uiScale, workArea],
  );

  const beginWidgetGesture = useCallback(
    (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => {
      if (config.layoutLocked || e.button !== 0 || widgetGestureRef.current) return;
      const target = e.target as Element;
      const handle = target.closest<HTMLButtonElement>('[data-resize-corner]');
      const corner = (handle?.dataset.resizeCorner as ResizeCorner | undefined) ?? null;
      if (
        !corner &&
        target.closest(
          'button, input, textarea, select, a, label, [role="slider"], [data-no-drag="true"]',
        )
      ) {
        return;
      }

      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const origin = layoutRects[id];
      widgetGestureRef.current = {
        id,
        displayArea,
        pointerId: e.pointerId,
        target: e.currentTarget,
        origin,
        start: { x: e.clientX, y: e.clientY },
        corner,
      };
      bringWidgetForward(id);
      setWidgetPreview({ id, rect: origin, corner });
      syncIgnoreMouse();
    },
    [bringWidgetForward, config.layoutLocked, displayArea, layoutRects, syncIgnoreMouse],
  );

  const handleLostCapture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const session = widgetGestureRef.current;
      if (session?.target === e.currentTarget && session.pointerId === e.pointerId) {
        cancelWidgetGesture();
      }
    },
    [cancelWidgetGesture],
  );

  const getGestureRect = useCallback(
    (session: WidgetGesture, e: PointerEvent): WidgetRect => {
      const { id, origin, start, corner } = session;
      const delta = { x: e.clientX - start.x, y: e.clientY - start.y };
      if (corner) return resizeWidget(id, origin, corner, delta);
      return clampPosition(
        { ...origin, x: origin.x + delta.x, y: origin.y + delta.y },
        origin,
        workArea,
      );
    },
    [resizeWidget, workArea],
  );

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const session = widgetGestureRef.current;
      if (!session || session.pointerId !== e.pointerId) return;
      const nextRect = getGestureRect(session, e);
      setWidgetPreview((prev) =>
        prev &&
        prev.id === session.id &&
        prev.corner === session.corner &&
        prev.rect.x === nextRect.x &&
        prev.rect.y === nextRect.y &&
        prev.rect.width === nextRect.width &&
        prev.rect.height === nextRect.height
          ? prev
          : { id: session.id, rect: nextRect, corner: session.corner },
      );
    };
    const finish = (e: PointerEvent) => {
      const session = widgetGestureRef.current;
      if (!session || session.pointerId !== e.pointerId) return;
      cancelWidgetGesture();
      if (e.type === 'pointerup' && !config.layoutLocked && session.displayArea === displayArea) {
        saveWidgetRect(session.id, session.origin, getGestureRect(session, e));
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && widgetGestureRef.current) {
        cancelWidgetGesture();
      }
    };

    // A move can leave the widget bounds before pointer capture takes effect.
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', cancelWidgetGesture);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', cancelWidgetGesture);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [cancelWidgetGesture, config.layoutLocked, displayArea, getGestureRect, saveWidgetRect]);

  const resizeWithKeyboard = useCallback(
    (id: WidgetId, corner: ResizeCorner, e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 16 : 4;
      const deltas: Record<string, Point | undefined> = {
        ArrowLeft: { x: -step, y: 0 },
        ArrowRight: { x: step, y: 0 },
        ArrowUp: { x: 0, y: -step },
        ArrowDown: { x: 0, y: step },
      };
      const delta = deltas[e.key];
      if (!delta || widgetGestureRef.current) return;
      e.preventDefault();
      const origin = layoutRects[id];
      bringWidgetForward(id);
      saveWidgetRect(id, origin, resizeWidget(id, origin, corner, delta));
    },
    [bringWidgetForward, layoutRects, resizeWidget, saveWidgetRect],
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
            if (!baseLayout[id].visible) return null;
            const isEditing = widgetPreview?.id === id;
            const pos = isEditing ? widgetPreview.rect : layoutRects[id];
            const defaultSize = getScaledWidgetDimensions(id, uiScale);
            const contentScale =
              uiScale * Math.min(1, pos.width / defaultSize.width, pos.height / defaultSize.height);
            const sliceX = pos.x + (workArea.x - monitorBounds.x);
            const sliceY = pos.y + (workArea.y - monitorBounds.y);

            return (
              <DesktopWidgetContainer
                key={id}
                id={id}
                pos={pos}
                contentScale={contentScale}
                sliceX={sliceX}
                sliceY={sliceY}
                zIndex={10 + widgetStack.indexOf(id)}
                editingMode={isEditing ? widgetPreview.corner ?? 'move' : undefined}
                widgetTheme={widgetThemes[id]}
                layoutLocked={config.layoutLocked}
                frozen={runtime.frozen}
                ecoMode={runtime.effectivePerformanceMode}
                wallpaperUrl={wallpaper?.url ?? null}
                blurredUrlBase={wallpaper?.blurredUrlBase ?? null}
                wallpaperStyle={wallpaper?.style ?? 'fill'}
                monitorBoundsWidth={monitorBounds.width}
                monitorBoundsHeight={monitorBounds.height}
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
                onWidgetEnter={handleWidgetEnter}
                onWidgetLeave={handleWidgetLeave}
                onGestureBegin={beginWidgetGesture}
                onLostCapture={handleLostCapture}
                onKeyboardResize={resizeWithKeyboard}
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
