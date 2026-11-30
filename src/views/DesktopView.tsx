import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppConfig,
  AudioSpectrumState,
  CityResult,
  DisplayInfo,
  DockAppsSnapshot,
  DockPinnedItem,
  HeroClockConfig,
  InteractiveRect,
  LayoutPreset,
  MediaState,
  PerformanceMode,
  PomodoroState,
  ProcessInfo,
  ResolvedTheme,
  SceneId,
  TelemetryState,
  ToastNotification,
  WallpaperInfo,
  WeatherState,
  WidgetId,
  WidgetPosition,
  WorkspaceRuntimeState,
} from '../lib/types';
import { extractDominantColor } from '../lib/color-extract';
import { parseDominantColorHex } from '../lib/tauri-api';
import { resolveAutoTheme, sampleImageLuminance } from '../lib/contrast';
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
import { SCENE_PRESETS, createDefaultCountdowns } from '../lib/scenes';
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

/** Warm beige & neutral minimalist collage SVG data-URL wallpaper for browser preview mode. */
export const DEMO_WALLPAPER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#F2EAE0"/>
      <stop offset="48%" stop-color="#E7D9C8"/>
      <stop offset="100%" stop-color="#DBC8B2"/>
    </linearGradient>
    <radialGradient id="sunWash" cx="72%" cy="24%" r="52%">
      <stop offset="0%" stop-color="#FAF4EB" stop-opacity="0.95"/>
      <stop offset="65%" stop-color="#EFE4D6" stop-opacity="0.35"/>
      <stop offset="100%" stop-color="#E6D5C0" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="arch" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#D7C3AA" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#C6AF93" stop-opacity="0.52"/>
    </linearGradient>
    <linearGradient id="sage" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#CBD1C2" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#AEB8A2" stop-opacity="0.55"/>
    </linearGradient>
    <linearGradient id="clay" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#DFC4B2" stop-opacity="0.8"/>
      <stop offset="100%" stop-color="#C9A28C" stop-opacity="0.58"/>
    </linearGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#bg)"/>
  <rect width="1920" height="1080" fill="url(#sunWash)"/>
  <circle cx="1520" cy="240" r="270" fill="url(#clay)"/>
  <path d="M 300 1080 L 300 460 A 260 260 0 0 1 820 460 L 820 1080 Z" fill="url(#arch)"/>
  <rect x="930" y="180" width="440" height="680" rx="220" fill="url(#sage)"/>
  <circle cx="520" cy="300" r="145" fill="#F8F1E7" fill-opacity="0.72"/>
  <path d="M 0 820 Q 420 680 960 800 T 1920 740 L 1920 1080 L 0 1080 Z" fill="#EFE4D6" fill-opacity="0.7"/>
  <path d="M 1180 420 C 1320 330 1580 350 1690 520 C 1790 670 1640 890 1400 880 C 1220 870 1080 510 1180 420 Z" fill="#E6D2BC" fill-opacity="0.65"/>
</svg>`;

export const DEMO_WALLPAPER_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(DEMO_WALLPAPER_SVG)}`;

const DEMO_ALBUM_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180">
  <defs>
    <linearGradient id="alb" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#1E3A5F"/>
      <stop offset="52%" stop-color="#D97757"/>
      <stop offset="100%" stop-color="#F2B880"/>
    </linearGradient>
  </defs>
  <rect width="180" height="180" fill="url(#alb)"/>
  <circle cx="90" cy="78" r="38" fill="#FFF7ED" fill-opacity="0.88"/>
  <path d="M 0 132 Q 55 102 108 130 T 180 120 L 180 180 L 0 180 Z" fill="#172554" fill-opacity="0.58"/>
</svg>`;

export const DEMO_ALBUM_DATA_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(DEMO_ALBUM_SVG)}`;

export const DEMO_PROCESSES: ProcessInfo[] = [
  { pid: 4120, name: 'Spotify', cpuPercent: 3.4, ramMb: 286 },
  { pid: 8840, name: 'Code', cpuPercent: 5.1, ramMb: 612 },
  { pid: 1024, name: 'msedge', cpuPercent: 2.7, ramMb: 448 },
  { pid: 7312, name: 'LiquidDesktop', cpuPercent: 1.8, ramMb: 194 },
  { pid: 3320, name: 'explorer', cpuPercent: 0.9, ramMb: 128 },
];

export const DEMO_CITIES: CityResult[] = [
  { name: 'Ho Chi Minh City', country: 'Vietnam', admin1: 'Ho Chi Minh', lat: 10.8231, lon: 106.6297 },
  { name: 'Ha Noi', country: 'Vietnam', admin1: 'Hanoi', lat: 21.0285, lon: 105.8542 },
  { name: 'Da Nang', country: 'Vietnam', admin1: 'Da Nang', lat: 16.0544, lon: 108.2022 },
  { name: 'Tokyo', country: 'Japan', admin1: 'Tokyo', lat: 35.6762, lon: 139.6503 },
  { name: 'Singapore', country: 'Singapore', lat: 1.3521, lon: 103.8198 },
];

const DEMO_DOCK_PINNED: DockPinnedItem[] = [
  { id: 'pin-explorer', name: 'File Explorer', targetPath: 'explorer.exe', iconKey: 'explorer' },
  { id: 'pin-code', name: 'Visual Studio Code', targetPath: 'Code.exe', iconKey: 'code' },
  { id: 'pin-antigravity', name: 'Antigravity', targetPath: 'Antigravity.exe', iconKey: 'antigravity' },
  { id: 'pin-chrome', name: 'Google Chrome', targetPath: 'chrome.exe', iconKey: 'chrome' },
  { id: 'pin-spotify', name: 'Spotify', targetPath: 'Spotify.exe', iconKey: 'spotify' },
  { id: 'pin-discord', name: 'Discord', targetPath: 'Discord.exe', iconKey: 'discord' },
];

export function getLocalDateStr(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface DemoBundle {
  config: AppConfig;
  displays: DisplayInfo[];
  activeDisplay: DisplayInfo;
  wallpaper: WallpaperInfo;
  media: MediaState;
  telemetry: TelemetryState;
  telemetryHistory: TelemetryState[];
  audio: AudioSpectrumState;
  weather: WeatherState;
  pomodoro: PomodoroState;
  runtime: WorkspaceRuntimeState;
  dockApps: DockAppsSnapshot;
}

export function createDemoBundle(width = 1600, height = 960): DemoBundle {
  const safeW = Math.max(960, width);
  const safeH = Math.max(640, height);
  const display: DisplayInfo = {
    id: 1,
    label: 'Màn hình chính',
    isPrimary: true,
    bounds: { x: 0, y: 0, width: safeW, height: safeH },
    workArea: { x: 0, y: 0, width: safeW, height: safeH },
    scaleFactor: 1,
  };

  const today = getLocalDateStr();
  const now = Date.now();
  const nowDate = new Date(now);
  const hourly = Array.from({ length: 6 }, (_, i) => {
    const dt = new Date(now + i * 3600 * 1000);
    const iso = `${getLocalDateStr(dt)}T${String(dt.getHours()).padStart(2, '0')}:00`;
    return {
      timeIso: iso,
      tempC: Number((27.7 + Math.sin(i * 0.7) * 1.3).toFixed(1)),
      weatherCode: i === 2 ? 2 : i === 4 ? 1 : 0,
      isDay: dt.getHours() >= 6 && dt.getHours() < 18,
    };
  });

  const baseTelemetry: TelemetryState = {
    cpuName: 'Intel(R) Core(TM) Ultra 5 135H',
    cpuCores: 14,
    cpuThreads: 18,
    cpuPercent: 24.5,
    cpuClockGhz: 3.12,
    ramUsedGb: 8.6,
    ramTotalGb: 14.9,
    ramPercent: 57.7,
    gpuName: 'Intel(R) Arc(TM) Graphics',
    gpuPercent: 18.4,
    gpuDecodePercent: 4.2,
    gpuMemUsedGb: 2.3,
    netName: 'Wi-Fi 6E AX211',
    netRxBps: 142800,
    netTxBps: 36400,
    batteryPercent: 94,
    batteryCharging: true,
    batteryAcOnline: true,
    batteryLifeSec: -1,
    timestamp: now,
  };

  const telemetryHistory: TelemetryState[] = Array.from({ length: 24 }, (_, idx) => ({
    ...baseTelemetry,
    cpuPercent: Number((21 + Math.sin(idx * 0.45) * 7.5 + (idx % 3)).toFixed(1)),
    ramPercent: Number((56.2 + Math.cos(idx * 0.2) * 1.8).toFixed(1)),
    gpuPercent: Number((15 + Math.sin(idx * 0.55) * 6.2).toFixed(1)),
    timestamp: now - (23 - idx) * 1200,
  }));

  return {
    config: {
      themeMode: 'auto',
      islandMode: 'smart',
      glassBlur: 20,
      glassRefraction: 12,
      glassOpacity: 0.34,
      layoutLocked: false,
      activeDisplayId: 1,
      autostart: false,
      city: { name: 'Ho Chi Minh City', country: 'Vietnam', lat: 10.8231, lon: 106.6297 },
      layoutsByDisplay: {
        '1': getDefaultLayout(safeW, safeH, 'showcase'),
      },
      todos: [
        { id: 'demo-1', text: 'Ôn tập Hệ điều hành — Deadlock & Paging', done: false, createdAt: now - 3600000 },
        { id: 'demo-2', text: 'Hoàn thành Lab Mạng máy tính', done: false, createdAt: now - 1800000 },
        { id: 'demo-3', text: 'Đọc paper Attention Is All You Need', done: true, createdAt: now - 7200000 },
      ],
      pomodoroDurations: { focusMin: 25, shortBreakMin: 5, longBreakMin: 15 },
      activeScene: 'showcase',
      heroClock: {
        font: 'liquid',
        showSeconds: false,
        showDayProgress: true,
        showGreeting: true,
        countdowns: createDefaultCountdowns(nowDate),
      },
      atmosphere: {
        enabled: true,
        weatherParticles: true,
        ambientAurora: true,
        cursorRipple: true,
        intensity: 0.72,
      },
      horizonAudio: {
        enabled: true,
        style: 'ribbon',
        opacity: 0.78,
      },
      dock: {
        enabled: true,
        mode: 'smart',
        iconStyle: 'squircle-color',
        magnification: true,
        showRunningApps: true,
        showSceneSwitcher: false,
        groupWindows: true,
        pinnedItems: [],
      },
      taskbar: {
        hybridAutoHide: false,
        style: 'default',
        centerAlign: false,
        compactSearch: false,
      },
      eco: {
        performanceMode: 'balanced',
        pauseWhenOccluded: true,
        pauseOnFullscreen: true,
        autoEcoOnBattery: true,
        batteryThresholdPct: 30,
        studioEnabled: true,
      },
    },
    displays: [
      display,
      {
        id: 2,
        label: 'Màn hình phụ',
        isPrimary: false,
        bounds: { x: safeW, y: 0, width: 1280, height: 800 },
        workArea: { x: safeW, y: 0, width: 1280, height: 800 },
        scaleFactor: 1,
      },
    ],
    activeDisplay: display,
    wallpaper: {
      url: DEMO_WALLPAPER_URL,
      style: 'fill',
      revision: 1,
    },
    media: {
      sourceApp: 'Spotify.exe',
      isSpotify: true,
      title: 'Anh Chỉ Muốn',
      artist: 'Ronboogz',
      album: 'Anh Chỉ Muốn (Single)',
      status: 'Playing',
      positionSec: 74,
      durationSec: 184,
      thumbnailBase64: DEMO_ALBUM_DATA_URL,
      updatedAt: nowDate.getTime(),
    },
    telemetry: baseTelemetry,
    telemetryHistory,
    audio: {
      bands: [0.35, 0.56, 0.72, 0.64, 0.48, 0.68, 0.79, 0.54, 0.42, 0.61, 0.51, 0.39, 0.31, 0.25, 0.2, 0.16],
      peakL: 0.62,
      peakR: 0.58,
      volume: 0.68,
      muted: false,
      mode: 'loopback',
    },
    weather: {
      cityName: 'Ho Chi Minh City',
      country: 'Vietnam',
      tempC: 27.7,
      feelsLikeC: 30.4,
      humidity: 74,
      windKmh: 11,
      weatherCode: 2,
      isDay: nowDate.getHours() >= 6 && nowDate.getHours() < 18,
      hourly,
      updatedAt: now,
    },
    pomodoro: {
      phase: 'focus',
      running: true,
      remainingSec: 18 * 60 + 25,
      totalSec: 25 * 60,
      completedToday: 2,
      completedDate: today,
      activeTaskId: 'demo-1',
    },
    runtime: {
      desktopOccluded: false,
      fullscreenActive: false,
      dockObstructed: false,
      dockPeeked: false,
      onBattery: false,
      effectivePerformanceMode: 'balanced',
      frozen: false,
      studioEnabled: true,
    },
    dockApps: {
      pinned: DEMO_DOCK_PINNED.map((item) => ({ ...item })),
      running: [
        {
          hwnd: '10001',
          pid: 8840,
          processName: 'Code',
          exePath: 'C:\\Program Files\\Microsoft VS Code\\Code.exe',
          title: 'DesktopView.tsx — Visual Studio Code',
          isActive: true,
          isMinimized: false,
          iconDataUrl: null,
        },
        {
          hwnd: '10002',
          pid: 5320,
          processName: 'chrome',
          exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          title: 'HCMUS Portal - Google Chrome',
          isActive: false,
          isMinimized: false,
          iconDataUrl: null,
        },
        {
          hwnd: '10003',
          pid: 5320,
          processName: 'chrome',
          exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          title: 'YouTube Music - Google Chrome',
          isActive: false,
          isMinimized: true,
          iconDataUrl: null,
        },
        {
          hwnd: '10004',
          pid: 5320,
          processName: 'chrome',
          exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          title: 'Attention Is All You Need - PDF - Google Chrome',
          isActive: false,
          isMinimized: false,
          iconDataUrl: null,
        },
        {
          hwnd: '10005',
          pid: 4120,
          processName: 'Spotify',
          exePath: '%APPDATA%\\Spotify\\Spotify.exe',
          title: 'Ronboogz - Anh Chỉ Muốn',
          isActive: false,
          isMinimized: false,
          iconDataUrl: null,
        },
        {
          hwnd: '10006',
          pid: 9120,
          processName: 'WindowsTerminal',
          exePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
          title: 'PowerShell 7 — ~/projects/liquid-desktop-studio',
          isActive: false,
          isMinimized: false,
          iconDataUrl: null,
        },
        {
          hwnd: '10007',
          pid: 9124,
          processName: 'WindowsTerminal',
          exePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
          title: 'Ubuntu 24.04 WSL — nvim',
          isActive: false,
          isMinimized: false,
          iconDataUrl: null,
        },
      ],
    },
  };
}

function mapWidgetRectToImage(
  widgetRect: { x: number; y: number; width: number; height: number },
  workArea: { width: number; height: number },
  imgWidth: number,
  imgHeight: number,
): { x: number; y: number; width: number; height: number } {
  const waW = Math.max(1, workArea.width);
  const waH = Math.max(1, workArea.height);
  const scale = Math.max(waW / imgWidth, waH / imgHeight);
  const renderedW = imgWidth * scale;
  const renderedH = imgHeight * scale;
  const offsetX = (renderedW - waW) / 2;
  const offsetY = (renderedH - waH) / 2;

  return {
    x: Math.max(0, (widgetRect.x + offsetX) / scale),
    y: Math.max(0, (widgetRect.y + offsetY) / scale),
    width: Math.max(1, widgetRect.width / scale),
    height: Math.max(1, widgetRect.height / scale),
  };
}

export interface DesktopViewProps {
  previewMode?: boolean;
}

/**
 * Transparent Desktop Studio Layer hosting the Living Atmosphere canvas, Horizon Audio visualizer,
 * borderless floating Hero Clock centerpiece, and all 4 Liquid Glass widgets with drag-snap,
 * memoized per-widget auto-contrast, decoupled audio subscription, and browser preview fallback.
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
  const [audioMeta, setAudioMeta] = useState<AudioSpectrumState | null>(
    isElectron ? null : initialDemo.audio,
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
      return data;
    });
  }, []);

  // Loaded wallpaper image for real-time auto-contrast luminance sampling
  const [loadedWallpaperImg, setLoadedWallpaperImg] = useState<HTMLImageElement | null>(null);
  const [globalLuminance, setGlobalLuminance] = useState<number>(0.68);

  // Drag state
  const [draggingWidget, setDraggingWidget] = useState<{
    id: WidgetId;
    pos: { x: number; y: number };
  } | null>(null);
  const dragSessionRef = useRef<{
    id: WidgetId;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    currentX: number;
    currentY: number;
  } | null>(null);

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
        setAudioMeta(initial.audio);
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
      api.onPomodoro((p) => setPomodoro(p)),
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
    setRuntime((prev) => ({
      ...prev,
      effectivePerformanceMode: resolved.effectivePerformanceMode,
      frozen: resolved.frozen,
      studioEnabled: config.eco.studioEnabled,
    }));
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

  // Load wallpaper into HTMLImageElement for offscreen luminance sampling
  useEffect(() => {
    if (!wallpaper?.url) {
      setLoadedWallpaperImg(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      setLoadedWallpaperImg(img);
      setGlobalLuminance(sampleImageLuminance(img));
    };
    img.onerror = () => {
      if (!cancelled) {
        setLoadedWallpaperImg(null);
      }
    };
    img.src = wallpaper.url;
    return () => {
      cancelled = true;
    };
  }, [wallpaper?.url]);

  const displayKey = String(activeDisplay.id);
  const workArea = activeDisplay.workArea;
  const monitorBounds = activeDisplay.bounds;

  const uiScale = useMemo(
    () => getDisplayUiScale(workArea.width, workArea.height),
    [workArea.width, workArea.height],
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
    () => resolveAutoTheme(globalLuminance, config.themeMode),
    [globalLuminance, config.themeMode],
  );

  // Memoized per-widget theme map including heroClock (never recomputed during drag/audio/telemetry frames)
  const widgetThemes = useMemo<Record<WidgetId, ResolvedTheme>>(() => {
    const fallback = resolveAutoTheme(globalLuminance, config.themeMode);
    const result: Record<WidgetId, ResolvedTheme> = {
      spotify: fallback,
      telemetry: fallback,
      clockWeather: fallback,
      studyFocus: fallback,
      heroClock: fallback,
    };
    if (config.themeMode !== 'auto' || !loadedWallpaperImg) {
      return result;
    }
    const imgW = loadedWallpaperImg.naturalWidth || loadedWallpaperImg.width;
    const imgH = loadedWallpaperImg.naturalHeight || loadedWallpaperImg.height;
    if (!imgW || !imgH) {
      return result;
    }
    for (const id of WIDGET_IDS) {
      const saved = baseLayout[id];
      if (!saved) continue;
      const scaledDim = getScaledWidgetDimensions(id, uiScale);
      const clamped = clampPosition(saved, scaledDim, workArea, 16);
      const mapped = mapWidgetRectToImage(
        {
          x: clamped.x + (workArea.x - monitorBounds.x),
          y: clamped.y + (workArea.y - monitorBounds.y),
          width: scaledDim.width,
          height: scaledDim.height,
        },
        monitorBounds,
        imgW,
        imgH,
      );
      result[id] = resolveAutoTheme(sampleImageLuminance(loadedWallpaperImg, mapped), config.themeMode);
    }
    return result;
  }, [config.themeMode, loadedWallpaperImg, globalLuminance, baseLayout, workArea, monitorBounds, uiScale]);

  const getWidgetPosition = useCallback(
    (id: WidgetId): WidgetPosition => {
      const saved = baseLayout[id] ?? fallbackLayout[id];
      const clamped = clampPosition(saved, getScaledWidgetDimensions(id, uiScale), workArea, 16);
      if (draggingWidget && draggingWidget.id === id) {
        return { ...clamped, x: draggingWidget.pos.x, y: draggingWidget.pos.y };
      }
      return clamped;
    },
    [baseLayout, fallbackLayout, workArea, draggingWidget, uiScale],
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
      } else if (draggingWidget !== null || dragSessionRef.current !== null || inputFocused) {
        const vw = Math.max(1, Math.round(window.innerWidth || workArea.width || 1920));
        const vh = Math.max(1, Math.round(window.innerHeight || workArea.height || 1080));
        rects = [{ x: 0, y: 0, width: vw, height: vh }];
      } else {
        const pad = 6;
        rects = [];
        for (const id of WIDGET_IDS) {
          const pos = getWidgetPosition(id);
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
    draggingWidget,
    inputFocused,
    getWidgetPosition,
    uiScale,
    workArea.width,
    workArea.height,
    monitorBounds.width,
    monitorBounds.height,
    activeDisplay.scaleFactor,
  ]);

  const islandTheme = useMemo((): ResolvedTheme => {
    if (config.themeMode !== 'auto') return config.themeMode;
    if (!loadedWallpaperImg) return resolveAutoTheme(globalLuminance, config.themeMode);
    const imgW = loadedWallpaperImg.naturalWidth || loadedWallpaperImg.width;
    const imgH = loadedWallpaperImg.naturalHeight || loadedWallpaperImg.height;
    if (!imgW || !imgH) return resolveAutoTheme(globalLuminance, config.themeMode);
    const mapped = mapWidgetRectToImage(
      {
        x: Math.max(0, workArea.width / 2 - 180),
        y: 6,
        width: 360,
        height: 48,
      },
      monitorBounds,
      imgW,
      imgH,
    );
    return resolveAutoTheme(sampleImageLuminance(loadedWallpaperImg, mapped), config.themeMode);
  }, [config.themeMode, loadedWallpaperImg, globalLuminance, workArea.width, monitorBounds]);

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

  // Pointer-capture drag handlers
  const beginDrag = useCallback(
    (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => {
      if (config.layoutLocked || e.button !== 0) return;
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
        startX: e.clientX,
        startY: e.clientY,
        origX: pos.x,
        origY: pos.y,
        currentX: pos.x,
        currentY: pos.y,
      };
      setDraggingWidget({ id, pos: { x: pos.x, y: pos.y } });
      syncIgnoreMouse();
    },
    [config.layoutLocked, getWidgetPosition, syncIgnoreMouse],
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
      setDraggingWidget({ id, pos: { x: clamped.x, y: clamped.y } });
    },
    [workArea, uiScale],
  );

  const endDrag = useCallback(
    (id: WidgetId, e: React.PointerEvent<HTMLDivElement>) => {
      const session = dragSessionRef.current;
      if (!session || session.id !== id) return;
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
      setDraggingWidget(null);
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

  const showBackdrop = previewMode || !isElectron;
  const dockEnabled = config.dock.enabled && config.dock.mode !== 'hidden';
  const heroClockVisible = Boolean(baseLayout.heroClock?.visible);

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
            media={media}
            pomodoro={pomodoro}
            ambientColor={ambientColor}
            theme={globalTheme}
          />

          <HorizonAudioVisualizer
            horizonAudio={config.horizonAudio}
            runtime={runtime}
            media={media}
            subscribeAudio={subscribeAudio}
            ambientColor={ambientColor}
            theme={globalTheme}
            dockEnabled={dockEnabled}
          />

          {/* Render all 5 visible Desktop widgets */}
          {WIDGET_IDS.map((id) => {
            const pos = getWidgetPosition(id);
            if (!pos.visible) return null;
            const dim = WIDGET_DIMENSIONS[id];
            const scaledDim = getScaledWidgetDimensions(id, uiScale);
            const widgetTheme = widgetThemes[id];
            const slicePos = {
              x: pos.x + (workArea.x - monitorBounds.x),
              y: pos.y + (workArea.y - monitorBounds.y),
            };
            const isDragging = draggingWidget?.id === id;

            return (
              <div
                key={id}
                style={{
                  position: 'absolute',
                  left: pos.x,
                  top: pos.y,
                  width: scaledDim.width,
                  height: scaledDim.height,
                  zIndex: isDragging ? 30 : 10,
                  cursor: config.layoutLocked ? 'default' : isDragging ? 'grabbing' : 'grab',
                }}
              >
                <div
                  style={{
                    width: dim.width,
                    height: dim.height,
                    transform: uiScale === 1 ? undefined : `scale(${uiScale})`,
                    transformOrigin: 'top left',
                  }}
                >
                  {id === 'heroClock' ? (
                    <div
                      className="w-full h-full"
                      onPointerEnter={() => {
                        hoveredSetRef.current.add(id);
                        syncIgnoreMouse();
                      }}
                      onPointerLeave={() => {
                        hoveredSetRef.current.delete(id);
                        syncIgnoreMouse();
                      }}
                      onPointerDown={(e) => beginDrag(id, e)}
                      onPointerMove={(e) => moveDrag(id, e)}
                      onPointerUp={(e) => endDrag(id, e)}
                      onPointerCancel={(e) => endDrag(id, e)}
                    >
                      <HeroClockWidget
                        heroClock={config.heroClock}
                        theme={widgetTheme}
                        locked={config.layoutLocked}
                        onUpdateHeroClock={handleUpdateHeroClock}
                        onInputFocusChange={handleInputFocusChange}
                      />
                    </div>
                  ) : (
                    <LiquidGlassSurface
                      theme={widgetTheme}
                      wallpaperUrl={wallpaper?.url ?? null}
                      wallpaperStyle={wallpaper?.style ?? 'fill'}
                      position={{ x: slicePos.x / uiScale, y: slicePos.y / uiScale }}
                      monitorSize={{
                        width: monitorBounds.width / uiScale,
                        height: monitorBounds.height / uiScale,
                      }}
                      blur={config.glassBlur}
                      refraction={config.glassRefraction}
                      opacity={config.glassOpacity}
                      ambientColor={id === 'spotify' ? ambientColor : null}
                      locked={config.layoutLocked}
                      className="w-full h-full"
                      onPointerEnter={() => {
                        hoveredSetRef.current.add(id);
                        syncIgnoreMouse();
                      }}
                      onPointerLeave={() => {
                        hoveredSetRef.current.delete(id);
                        syncIgnoreMouse();
                      }}
                      onPointerDown={(e) => beginDrag(id, e)}
                      onPointerMove={(e) => moveDrag(id, e)}
                      onPointerUp={(e) => endDrag(id, e)}
                      onPointerCancel={(e) => endDrag(id, e)}
                    >
                      {id === 'spotify' && (
                        <SpotifyWidget
                          media={media}
                          audio={audioMeta}
                          subscribeAudio={subscribeAudio}
                          theme={widgetTheme}
                          ambientColor={ambientColor}
                          onMediaAction={handleMediaAction}
                          onSetVolume={handleSetVolume}
                          onOpenSpotify={handleOpenSpotify}
                        />
                      )}

                      {id === 'telemetry' && (
                        <TelemetryWidget
                          telemetry={telemetry}
                          history={telemetryHistory}
                          processes={processes}
                          theme={widgetTheme}
                          onRequestProcesses={handleRequestProcesses}
                        />
                      )}

                      {id === 'clockWeather' && (
                        <ClockWeatherWidget
                          weather={weather}
                          theme={widgetTheme}
                          onRefreshWeather={handleRefreshWeather}
                          compactClockMode={heroClockVisible}
                        />
                      )}

                      {id === 'studyFocus' && (
                        <StudyFocusWidget
                          pomodoro={pomodoro}
                          durations={config.pomodoroDurations}
                          todos={config.todos}
                          theme={widgetTheme}
                          onUpdatePomodoro={handleUpdatePomodoro}
                          onUpdateTodos={handleUpdateTodos}
                          onInputFocusChange={handleInputFocusChange}
                        />
                      )}
                    </LiquidGlassSurface>
                  )}
                </div>
              </div>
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
