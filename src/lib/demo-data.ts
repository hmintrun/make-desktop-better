import type {
  AppConfig,
  AudioSpectrumState,
  CityResult,
  DisplayInfo,
  DockAppsSnapshot,
  DockPinnedItem,
  MediaState,
  PomodoroState,
  ProcessInfo,
  TelemetryState,
  WallpaperInfo,
  WeatherState,
  WorkspaceRuntimeState,
} from './types';
import { getDefaultLayout } from './layout-utils';
import { createDefaultCountdowns } from './scenes';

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
