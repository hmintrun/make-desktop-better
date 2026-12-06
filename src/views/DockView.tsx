import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppConfig,
  AudioSpectrumState,
  DisplayInfo,
  DockActionPayload,
  DockAppsSnapshot,
  DockConfig,
  DockPinnedItem,
  DockRunningWindow,
  InteractiveRect,
  ResolvedTheme,
  SystemControlAction,
  SystemStatusState,
  TelemetryState,
  ToastNotification,
  TrayIconActionKind,
  TrayIconItem,
  WallpaperInfo,
  WorkspaceRuntimeState,
} from '../lib/types';
import {
  mapScreenRectToWallpaperImage,
  resolveAutoTheme,
  sampleImageLuminance,
} from '../lib/contrast';
import { resolveDockVisibilityState } from '../lib/eco';
import { getDefaultLayout } from '../lib/layout-utils';
import type { BuiltinSceneId } from '../lib/scenes';
import { DEFAULT_COUNTDOWNS, SCENE_PRESETS } from '../lib/scenes';
import { buildRustBlurredWallpaperUrl } from '../lib/wallpaper-cache';
import { LiquidGlassDock } from '../components/dock/LiquidGlassDock';
import { DEMO_WALLPAPER_URL } from '../lib/demo-data';

export interface DockViewProps {
  previewMode?: boolean;
}

const DEMO_PINNED_APPS: DockPinnedItem[] = [
  {
    id: 'demo-antigravity-ide',
    name: 'Antigravity IDE',
    targetPath: '%LOCALAPPDATA%\\Programs\\Antigravity IDE\\Antigravity IDE.exe',
    iconKey: 'antigravity-ide',
  },
  {
    id: 'demo-antigravity',
    name: 'Antigravity',
    targetPath: '%LOCALAPPDATA%\\Programs\\Antigravity\\Antigravity.exe',
    iconKey: 'antigravity',
  },
  {
    id: 'demo-vscode',
    name: 'VS Code',
    targetPath: '%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe',
    iconKey: 'code',
  },
  {
    id: 'demo-chrome',
    name: 'Google Chrome',
    targetPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    iconKey: 'chrome',
  },
  {
    id: 'demo-edge',
    name: 'Microsoft Edge',
    targetPath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    iconKey: 'msedge',
  },
  {
    id: 'demo-discord',
    name: 'Discord',
    targetPath: '%LOCALAPPDATA%\\Discord\\Update.exe',
    args: '--processStart Discord.exe',
    iconKey: 'discord',
  },
  {
    id: 'demo-spotify',
    name: 'Spotify',
    targetPath: '%APPDATA%\\Spotify\\Spotify.exe',
    iconKey: 'spotify',
  },
  {
    id: 'demo-explorer',
    name: 'File Explorer',
    targetPath: 'C:\\Windows\\explorer.exe',
    iconKey: 'explorer',
  },
];

const DEMO_RUNNING_WINDOWS: DockRunningWindow[] = [
  {
    hwnd: '100101',
    pid: 4120,
    processName: 'Antigravity',
    exePath: '%LOCALAPPDATA%\\Programs\\Antigravity\\Antigravity.exe',
    title: 'Liquid Desktop Studio — Antigravity',
    isActive: true,
    isMinimized: false,
  },
  {
    hwnd: '100102',
    pid: 8840,
    processName: 'Code',
    exePath: '%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe',
    title: 'LiquidGlassDock.tsx — make-desktop-better',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100103',
    pid: 5320,
    processName: 'chrome',
    exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    title: 'HCMUS Portal - Google Chrome',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100104',
    pid: 5320,
    processName: 'chrome',
    exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    title: 'YouTube Music - Google Chrome',
    isActive: false,
    isMinimized: true,
  },
  {
    hwnd: '100105',
    pid: 5320,
    processName: 'chrome',
    exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    title: 'Attention Is All You Need - PDF - Google Chrome',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100106',
    pid: 6210,
    processName: 'Discord',
    exePath: '%LOCALAPPDATA%\\Discord\\Discord.exe',
    title: '#ai-lab — HCMUS',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100107',
    pid: 7420,
    processName: 'Spotify',
    exePath: '%APPDATA%\\Spotify\\Spotify.exe',
    title: 'Anh Chỉ Muốn — Ronboogz',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100108',
    pid: 9120,
    processName: 'WindowsTerminal',
    exePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
    title: 'PowerShell 7 — ~/projects/liquid-desktop-studio',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100109',
    pid: 9124,
    processName: 'WindowsTerminal',
    exePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
    title: 'Ubuntu 24.04 WSL — nvim',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100110',
    pid: 9410,
    processName: 'Notion',
    exePath: '%LOCALAPPDATA%\\Programs\\Notion\\Notion.exe',
    title: 'Sprint Đồ Án AI — Notion',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100111',
    pid: 9580,
    processName: 'Figma',
    exePath: '%LOCALAPPDATA%\\Figma\\Figma.exe',
    title: 'Liquid Glass Design System — Figma',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100112',
    pid: 9740,
    processName: 'Obsidian',
    exePath: '%LOCALAPPDATA%\\Programs\\Obsidian\\Obsidian.exe',
    title: 'AI Research Vault — Obsidian',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100113',
    pid: 9890,
    processName: 'Zalo',
    exePath: '%LOCALAPPDATA%\\Programs\\Zalo\\Zalo.exe',
    title: 'Nhóm Đồ Án HCMUS — Zalo',
    isActive: false,
    isMinimized: false,
  },
  {
    hwnd: '100114',
    pid: 9960,
    processName: 'Taskmgr',
    exePath: 'C:\\Windows\\System32\\Taskmgr.exe',
    title: 'Task Manager',
    isActive: false,
    isMinimized: false,
  },
];

function createDemoDockConfig(width: number, height: number): AppConfig {
  return {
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
      '1': getDefaultLayout(width, height, 'showcase'),
    },
    todos: [],
    pomodoroDurations: { focusMin: 25, shortBreakMin: 5, longBreakMin: 15 },
    activeScene: 'showcase',
    heroClock: {
      font: 'liquid',
      showSeconds: false,
      showDayProgress: true,
      showGreeting: true,
      countdowns: DEFAULT_COUNTDOWNS,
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
      pinnedItems: DEMO_PINNED_APPS,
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
  };
}

function createDefaultRuntime(): WorkspaceRuntimeState {
  return {
    desktopOccluded: false,
    fullscreenActive: false,
    dockObstructed: false,
    dockPeeked: false,
    onBattery: false,
    effectivePerformanceMode: 'balanced',
    frozen: false,
    studioEnabled: true,
  };
}

const DEMO_SYSTEM_STATUS: SystemStatusState = {
  wifiEnabled: true,
  wifiConnected: true,
  wifiSsid: 'HCMUS-AI-5G',
  wifiSignal: 92,
  ethernetConnected: false,
  bluetoothSupported: true,
  bluetoothEnabled: true,
  bluetoothConnectedCount: 1,
  bluetoothDeviceName: 'AirPods Pro',
  audioDeviceName: 'Speakers (Realtek Audio)',
  brightness: 82,
  brightnessSupported: true,
};

const DEMO_TRAY_ICONS: TrayIconItem[] = [
  {
    id: 'demo:unikey',
    hwnd: '1001',
    uId: 1,
    pid: 1001,
    processName: 'UniKeyNT',
    exePath: 'C:\\Tools\\UniKeyNT.exe',
    title: 'UniKey',
    tooltip: 'Vietnamese (Telex)',
    iconDataUrl: null,
    isPromoted: false,
    isNative: true,
    order: 0,
  },
  {
    id: 'demo:discord',
    hwnd: '1002',
    uId: 2,
    pid: 1002,
    processName: 'Discord',
    exePath: 'C:\\Users\\Demo\\AppData\\Local\\Discord\\app\\Discord.exe',
    title: 'Discord',
    tooltip: 'Discord - Trực tuyến',
    iconDataUrl: null,
    isPromoted: false,
    isNative: true,
    order: 1,
  },
  {
    id: 'demo:zalo',
    hwnd: '1003',
    uId: 3,
    pid: 1003,
    processName: 'Zalo',
    exePath: 'C:\\Users\\Demo\\AppData\\Local\\Programs\\Zalo\\Zalo.exe',
    title: 'Zalo',
    tooltip: 'Zalo Desktop',
    iconDataUrl: null,
    isPromoted: false,
    isNative: true,
    order: 2,
  },
  {
    id: 'demo:security',
    hwnd: '1004',
    uId: 4,
    pid: 1004,
    processName: 'SecurityHealthSystray',
    exePath: 'C:\\Windows\\System32\\SecurityHealthSystray.exe',
    title: 'Windows Security',
    tooltip: 'Thiết bị được bảo vệ',
    iconDataUrl: null,
    isPromoted: true,
    isNative: true,
    order: 3,
  },
];

const INITIAL_ELECTRON_SYSTEM_STATUS: SystemStatusState = {
  wifiEnabled: true,
  wifiConnected: false,
  wifiSsid: null,
  wifiSignal: 0,
  ethernetConnected: false,
  bluetoothSupported: false,
  bluetoothEnabled: false,
  bluetoothConnectedCount: 0,
  bluetoothDeviceName: null,
  audioDeviceName: null,
  brightness: 80,
  brightnessSupported: false,
};

/**
 * Standalone transparent window root for `#/dock` and bottom-anchored interactive overlay
 * for `#/preview` browser showcase mode.
 */
export function DockView({ previewMode = false }: DockViewProps) {
  const isElectron = !previewMode && typeof window !== 'undefined' && Boolean(window.liquidAPI);

  const initialWidth =
    typeof window !== 'undefined'
      ? isElectron
        ? window.screen?.availWidth || window.innerWidth || 1600
        : window.innerWidth || 1600
      : 1600;
  const initialHeight =
    typeof window !== 'undefined'
      ? isElectron
        ? window.screen?.availHeight || window.innerHeight || 960
        : window.innerHeight || 960
      : 960;

  const [config, setConfig] = useState<AppConfig>(() =>
    createDemoDockConfig(initialWidth, initialHeight),
  );
  const [activeDisplay, setActiveDisplay] = useState<DisplayInfo>(() => ({
    id: 1,
    label: 'Màn hình chính',
    isPrimary: true,
    bounds: { x: 0, y: 0, width: initialWidth, height: initialHeight },
    workArea: { x: 0, y: 0, width: initialWidth, height: initialHeight },
    scaleFactor: 1,
  }));
  const [wallpaper, setWallpaper] = useState<WallpaperInfo | null>(() =>
    isElectron ? null : { url: DEMO_WALLPAPER_URL, style: 'fill', revision: 1 },
  );
  const [runtime, setRuntime] = useState<WorkspaceRuntimeState>(() => createDefaultRuntime());
  const [dockApps, setDockApps] = useState<DockAppsSnapshot>(() =>
    isElectron
      ? { pinned: [], running: [] }
      : { pinned: DEMO_PINNED_APPS, running: DEMO_RUNNING_WINDOWS },
  );
  const [trayIcons, setTrayIcons] = useState<TrayIconItem[]>(() =>
    isElectron ? [] : DEMO_TRAY_ICONS,
  );
  const [systemStatus, setSystemStatus] = useState<SystemStatusState>(() =>
    isElectron ? INITIAL_ELECTRON_SYSTEM_STATUS : DEMO_SYSTEM_STATUS,
  );
  const [audio, setAudio] = useState<Pick<AudioSpectrumState, 'volume' | 'muted'>>({
    volume: 0.68,
    muted: false,
  });
  const [telemetry, setTelemetry] = useState<
    Pick<TelemetryState, 'batteryPercent' | 'batteryCharging' | 'batteryAcOnline'> | null
  >(() =>
    isElectron
      ? null
      : { batteryPercent: 94, batteryCharging: true, batteryAcOnline: true },
  );
  const [wallpaperLuminance, setWallpaperLuminance] = useState<number>(0.68);

  const lastInteractiveRef = useRef<boolean | null>(null);
  const configRef = useRef(config);
  const systemStatusRef = useRef(systemStatus);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    systemStatusRef.current = systemStatus;
  }, [systemStatus]);

  // Guarantee transparent window canvas in standalone Electron #/dock window
  useEffect(() => {
    if (previewMode) return;
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
  }, [previewMode]);

  // Track browser viewport resize in non-Electron mode for accurate proportional scaling
  useEffect(() => {
    if (isElectron) return;
    const onResize = () => {
      const w = window.innerWidth || 1280;
      const h = window.innerHeight || 800;
      setActiveDisplay((prev) => ({
        ...prev,
        bounds: { x: 0, y: 0, width: w, height: h },
        workArea: { x: 0, y: 0, width: w, height: h },
      }));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isElectron]);

  // Subscribe to Electron IPC streams
  useEffect(() => {
    if (!isElectron) return;
    const api = window.liquidAPI;
    if (!api) return;

    let mounted = true;
    void api.getInitialState().then((initial) => {
      if (!mounted) return;
      setConfig(initial.config);
      setActiveDisplay(initial.activeDisplay);
      setWallpaper(initial.wallpaper);
      if (initial.runtime) {
        setRuntime(initial.runtime);
      }
      if (initial.dockApps) {
        setDockApps(initial.dockApps);
      }
      if (initial.trayIcons) {
        setTrayIcons(initial.trayIcons);
      }
      if (initial.systemStatus) {
        setSystemStatus(initial.systemStatus);
      }
      if (initial.audio) {
        setAudio({ volume: initial.audio.volume, muted: initial.audio.muted });
      }
      if (initial.telemetry) {
        setTelemetry({
          batteryPercent: initial.telemetry.batteryPercent,
          batteryCharging: initial.telemetry.batteryCharging,
          batteryAcOnline: initial.telemetry.batteryAcOnline,
        });
      }
    });

    api.requestDockApps();
    api.requestTrayIcons?.(false);
    api.requestSystemStatus?.();

    const unsubs = [
      api.onConfig((next) => setConfig(next)),
      api.onDisplays((payload) => setActiveDisplay(payload.activeDisplay)),
      api.onWallpaper((wp) => setWallpaper(wp)),
      api.onRuntime((nextRuntime) => {
        if (nextRuntime.dockPeeked) {
          lastInteractiveRef.current = true;
          api.setIgnoreMouse('dock', false);
        } else if (nextRuntime.dockObstructed && configRef.current.dock.mode === 'smart') {
          lastInteractiveRef.current = false;
        }
        setRuntime(nextRuntime);
      }),
      api.onDockApps((snapshot) => setDockApps(snapshot)),
      ...(api.onTrayIcons ? [api.onTrayIcons((items) => setTrayIcons(items))] : []),
      api.onTelemetry((data) =>
        setTelemetry((prev) =>
          prev &&
          prev.batteryPercent === data.batteryPercent &&
          prev.batteryCharging === data.batteryCharging &&
          prev.batteryAcOnline === data.batteryAcOnline
            ? prev
            : {
                batteryPercent: data.batteryPercent,
                batteryCharging: data.batteryCharging,
                batteryAcOnline: data.batteryAcOnline,
              },
        ),
      ),
      api.onAudioSpectrum((data) =>
        setAudio((prev) =>
          prev.volume === data.volume && prev.muted === data.muted
            ? prev
            : { volume: data.volume, muted: data.muted },
        ),
      ),
    ];

    if (api.onSystemStatus) {
      unsubs.push(api.onSystemStatus((nextStatus) => setSystemStatus(nextStatus)));
    }

    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
    };
  }, [isElectron]);

  // Bidirectional #/preview sync with DesktopView / Control Center when running in browser showcase
  useEffect(() => {
    if (isElectron || !previewMode || typeof window === 'undefined') return;

    const handlePreviewState = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          config?: AppConfig;
          runtime?: WorkspaceRuntimeState;
          audio?: Pick<AudioSpectrumState, 'volume' | 'muted'> | null;
          telemetry?: Pick<
            TelemetryState,
            'batteryPercent' | 'batteryCharging' | 'batteryAcOnline'
          > | null;
        }>
      ).detail;
      if (!detail) return;
      if (detail.config) {
        setConfig(detail.config);
      }
      if (detail.runtime) {
        setRuntime(detail.runtime);
      }
      if (detail.audio) {
        setAudio((prev) =>
          prev.volume === detail.audio!.volume && prev.muted === detail.audio!.muted
            ? prev
            : { volume: detail.audio!.volume, muted: detail.audio!.muted },
        );
      }
      if (detail.telemetry) {
        setTelemetry({
          batteryPercent: detail.telemetry.batteryPercent,
          batteryCharging: detail.telemetry.batteryCharging,
          batteryAcOnline: detail.telemetry.batteryAcOnline,
        });
      }
    };

    window.addEventListener('liquid:preview-state', handlePreviewState);
    window.dispatchEvent(new CustomEvent('liquid:preview-sync-request'));
    return () => {
      window.removeEventListener('liquid:preview-state', handlePreviewState);
    };
  }, [isElectron, previewMode]);

  // Sample bottom-center wallpaper luminance using downscaled thumbnail when available
  useEffect(() => {
    if (!wallpaper?.url) return;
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
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w > 0 && h > 0) {
        const mw = activeDisplay.bounds.width || 1920;
        const mh = activeDisplay.bounds.height || 1080;
        const mapped = mapScreenRectToWallpaperImage(
          {
            x: mw * 0.25,
            y: mh * 0.86,
            width: mw * 0.5,
            height: Math.max(28, mh * 0.14),
          },
          { width: mw, height: mh },
          w,
          h,
          wallpaper.style,
        );
        const lum = sampleImageLuminance(img, mapped);
        setWallpaperLuminance(lum);
      }
    };
    img.onerror = () => {
      if (!cancelled && img.src !== wallpaper.url) {
        img.src = wallpaper.url;
      }
    };
    img.src = primarySrc;
    return () => {
      cancelled = true;
    };
  }, [
    wallpaper?.url,
    wallpaper?.blurredUrlBase,
    wallpaper?.style,
    activeDisplay.bounds.width,
    activeDisplay.bounds.height,
  ]);

  const resolvedTheme: ResolvedTheme = useMemo(
    () => resolveAutoTheme(wallpaperLuminance, config.themeMode, 0.38),
    [wallpaperLuminance, config.themeMode],
  );

  const visibilityState = useMemo(
    () =>
      resolveDockVisibilityState(config.dock, {
        dockObstructed: runtime.dockObstructed,
        dockPeeked: runtime.dockPeeked,
        fullscreenActive: runtime.fullscreenActive,
        studioEnabled: runtime.studioEnabled,
      }),
    [
      config.dock,
      runtime.dockObstructed,
      runtime.dockPeeked,
      runtime.fullscreenActive,
      runtime.studioEnabled,
    ],
  );

  const handleHoverInteractive = useCallback(
    (active: boolean) => {
      if (!isElectron || !window.liquidAPI) return;
      if (active || lastInteractiveRef.current !== active) {
        lastInteractiveRef.current = active;
        window.liquidAPI.setIgnoreMouse('dock', !active);
      }
    },
    [isElectron],
  );

  const handleDockAction = useCallback(
    (
      action: 'activate' | 'focus' | 'launch' | 'close' | 'openStart',
      payload?: DockActionPayload,
    ) => {
      if (isElectron && window.liquidAPI) {
        window.liquidAPI.dockAction(action, payload);
        return;
      }

      // Interactive browser / preview simulation
      if (action === 'openStart') {
        return;
      }

      if (action === 'close' && payload?.hwnd) {
        setDockApps((prev) => ({
          ...prev,
          running: prev.running.filter((w) => w.hwnd !== payload.hwnd),
        }));
        return;
      }

      if (action === 'focus' && payload?.hwnd) {
        setDockApps((prev) => ({
          ...prev,
          running: prev.running.map((w) =>
            w.hwnd === payload.hwnd
              ? { ...w, isActive: true, isMinimized: false }
              : { ...w, isActive: false },
          ),
        }));
        return;
      }

      if (action === 'activate') {
        setDockApps((prev) => {
          if (payload?.hwnd) {
            const target = prev.running.find((w) => w.hwnd === payload.hwnd);
            if (target) {
              const toggleOff = target.isActive && !target.isMinimized;
              return {
                ...prev,
                running: prev.running.map((w) =>
                  w.hwnd === target.hwnd
                    ? { ...w, isActive: !toggleOff, isMinimized: toggleOff }
                    : { ...w, isActive: false },
                ),
              };
            }
          }
          if (payload?.exePath) {
            const rawStem = payload.exePath.split(/[\\/]/).pop()?.replace(/\.exe$/i, '') || 'App';
            const procName = rawStem.toLowerCase() === 'wt' ? 'WindowsTerminal' : rawStem;
            const newWin: DockRunningWindow = {
              hwnd: String(Date.now()),
              pid: Math.floor(1000 + Math.random() * 8000),
              processName: procName,
              exePath: payload.exePath,
              title: `${procName} — Preview Window`,
              isActive: true,
              isMinimized: false,
            };
            return {
              ...prev,
              running: [
                ...prev.running.map((w) => ({ ...w, isActive: false })),
                newWin,
              ],
            };
          }
          return prev;
        });
        return;
      }

      if (action === 'launch' && payload?.exePath) {
        const rawStem = payload.exePath.split(/[\\/]/).pop()?.replace(/\.exe$/i, '') || 'App';
        const procName =
          rawStem.toLowerCase() === 'wt'
            ? 'WindowsTerminal'
            : rawStem.toLowerCase() === 'update' && payload.args?.toLowerCase().includes('discord')
              ? 'Discord'
              : rawStem;
        const newWin: DockRunningWindow = {
          hwnd: String(Date.now()),
          pid: Math.floor(1000 + Math.random() * 8000),
          processName: procName,
          exePath: payload.exePath,
          title: `${procName} — Cửa sổ mới`,
          isActive: true,
          isMinimized: false,
        };
        setDockApps((prev) => ({
          ...prev,
          running: [...prev.running.map((w) => ({ ...w, isActive: false })), newWin],
        }));
      }
    },
    [isElectron],
  );

  const handleUpdateDockConfig = useCallback(
    (patch: Partial<DockConfig>) => {
      const nextDock: DockConfig = { ...configRef.current.dock, ...patch };
      setConfig((prev) => ({ ...prev, dock: { ...prev.dock, ...patch } }));
      if (isElectron && window.liquidAPI) {
        void window.liquidAPI.updateConfig({ dock: nextDock });
      } else if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('liquid:preview-dock-config', { detail: patch }));
      }
    },
    [isElectron],
  );

  const handleApplyScene = useCallback(
    (scene: BuiltinSceneId) => {
      const preset = SCENE_PRESETS[scene];
      setConfig((prev) => ({
        ...prev,
        activeScene: scene,
        dock: preset.dockMode ? { ...prev.dock, mode: preset.dockMode } : prev.dock,
      }));
      if (isElectron && window.liquidAPI) {
        void window.liquidAPI.applyScene(scene);
      } else if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('liquid:preview-scene', { detail: scene }));
      }
    },
    [isElectron],
  );

  const handleSetVolume = useCallback(
    (level?: number, mute?: boolean) => {
      setAudio((prev) => ({
        volume: typeof level === 'number' ? Math.min(1, Math.max(0, level)) : prev.volume,
        muted: typeof mute === 'boolean' ? mute : prev.muted,
      }));
      if (isElectron && window.liquidAPI) {
        window.liquidAPI.setVolume(level, mute);
        return;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('liquid:preview-volume', { detail: { level, mute } }),
        );
      }
    },
    [isElectron],
  );

  const handleSystemControl = useCallback(
    (action: SystemControlAction, value?: number) => {
      if (action === 'setBrightness' && typeof value === 'number') {
        const clamped = Math.round(Math.min(100, Math.max(10, value)));
        setSystemStatus((prev) => ({ ...prev, brightness: clamped }));
      }
      if (isElectron && window.liquidAPI) {
        window.liquidAPI.systemControl?.(action, value);
        return;
      }
      if (action === 'setBrightness' || typeof window === 'undefined') {
        return;
      }

      const cur = systemStatusRef.current;
      const toastMap: Record<
        Exclude<SystemControlAction, 'setBrightness'>,
        Omit<ToastNotification, 'id'>
      > = {
        openTrayOverflow: {
          kind: 'info',
          title: 'Khay biểu tượng ẩn có trong ứng dụng Windows',
        },
        peekTaskbar: {
          kind: 'taskbar',
          title: 'Đã hiện tạm Taskbar Windows (8 giây)',
          subtitle: 'Nhấp icon Unikey / Zalo ở khay hệ thống',
        },
        openSettings: {
          kind: 'info',
          title: 'Mở Cài đặt Windows (Win+I)',
          subtitle: 'ms-settings:',
        },
        openWifi: {
          kind: 'info',
          title: 'Mở bảng Wi-Fi Windows 11',
          subtitle: cur.wifiSsid || 'ms-availablenetworks:',
        },
        openBluetooth: {
          kind: 'info',
          title: 'Mở cài đặt Bluetooth',
          subtitle: cur.bluetoothDeviceName || 'ms-settings:bluetooth',
        },
        openSound: {
          kind: 'info',
          title: 'Mở cài đặt Âm thanh',
          subtitle: cur.audioDeviceName || 'ms-settings:sound',
        },
        openQuickSettings: {
          kind: 'info',
          title: 'Windows Quick Settings (Win+A)',
          subtitle: 'Bảng điều khiển nhanh hệ thống',
        },
        openNotifications: {
          kind: 'info',
          title: 'Trung tâm Thông báo (Win+N)',
          subtitle: 'Lịch & thông báo Windows 11',
        },
      };
      window.dispatchEvent(
        new CustomEvent('liquid:preview-toast', { detail: toastMap[action] }),
      );
    },
    [isElectron],
  );

  const handleTrayIconAction = useCallback(
    (id: string, action: TrayIconActionKind, screenPos?: { x: number; y: number }) => {
      if (isElectron && window.liquidAPI?.trayIconAction) {
        window.liquidAPI.trayIconAction(id, action, screenPos);
        return;
      }
      if (typeof window === 'undefined') return;
      const target = trayIcons.find((item) => item.id === id);
      const label = target?.title || target?.processName || 'Ứng dụng nền';
      const actionLabel =
        action === 'rightClick'
          ? 'Menu gốc'
          : action === 'doubleClick'
            ? 'Kích hoạt nhanh'
            : action === 'middleClick'
              ? 'Nhấn chuột giữa'
              : 'Mở';
      window.dispatchEvent(
        new CustomEvent('liquid:preview-toast', {
          detail: {
            kind: 'info',
            title: `${label} (${actionLabel})`,
            subtitle: target?.tooltip || undefined,
          } satisfies Omit<ToastNotification, 'id'>,
        }),
      );
    },
    [isElectron, trayIcons],
  );

  const handleRefreshTrayIcons = useCallback(() => {
    if (isElectron && window.liquidAPI?.requestTrayIcons) {
      window.liquidAPI.requestTrayIcons(true);
    }
  }, [isElectron]);

  const [dockOverlayOpen, setDockOverlayOpen] = useState(false);
  const [overlaySyncTick, setOverlaySyncTick] = useState(0);
  const dockRootRef = useRef<HTMLDivElement | null>(null);
  const lastReportedDockRectsRef = useRef<string>('');

  const handleOverlayLayoutChange = useCallback(() => {
    setOverlaySyncTick((n) => n + 1);
  }, []);

  const handlePopoverOpenChange = useCallback(
    (open: boolean) => {
      setDockOverlayOpen(open);
      if (isElectron && window.liquidAPI) {
        window.liquidAPI.setDockPopoverOpen?.(open);
      }
    },
    [isElectron],
  );

  const handleLocalPeekChange = useCallback((peeked: boolean) => {
    setRuntime((prev) => (prev.dockPeeked === peeked ? prev : { ...prev, dockPeeked: peeked }));
  }, []);

  const monitorSize = useMemo(
    () => ({
      width: activeDisplay.bounds.width || 1920,
      height: activeDisplay.bounds.height || 1080,
    }),
    [activeDisplay.bounds.width, activeDisplay.bounds.height],
  );

  // Align pre-blurred wallpaper texture coordinates with bottom-center screen space
  const dockPosition = useMemo(() => {
    const estimatedDockW = Math.min(monitorSize.width - 32, 920);
    return {
      x: Math.max(0, Math.round((monitorSize.width - estimatedDockW) / 2)),
      y: Math.max(0, monitorSize.height - 66),
    };
  }, [monitorSize.height, monitorSize.width]);

  // Observe interactive Dock bar + open popovers/context menus & report rects to Rust WebView2 coordinator
  useEffect(() => {
    if (previewMode || !isElectron || typeof window === 'undefined' || !window.liquidAPI?.reportInteractiveRects) {
      return;
    }

    const reportRects = (rects: InteractiveRect[]) => {
      const reportFn = window.liquidAPI?.reportInteractiveRects;
      if (!reportFn) return;
      const serialized = JSON.stringify(rects);
      if (lastReportedDockRectsRef.current !== serialized) {
        lastReportedDockRectsRef.current = serialized;
        reportFn('dock', rects);
      }
    };

    if (visibilityState !== 'visible') {
      reportRects([]);
      return;
    }

    const POPOVER_SELECTOR =
      '[data-dock-tray-popover="true"], [data-dock-tray-overflow-popover="true"], [data-dock-window-switcher="true"], [data-dock-context-menu="true"]';

    const measureDock = () => {
      const root = dockRootRef.current;
      const rects: InteractiveRect[] = [];

      const frameEl = root?.querySelector<HTMLElement>('[data-dock-frame="true"]');
      const shellEl = root?.querySelector<HTMLElement>('[data-dock-shell="true"]');
      const barEl = root?.querySelector<HTMLElement>('.liquid-dock-capsule');
      const frameRect = frameEl?.getBoundingClientRect();
      const shellOffsetH = shellEl?.offsetHeight ?? 0;
      const barRect = barEl?.getBoundingClientRect();

      if (frameRect && frameRect.width > 0 && frameRect.height > 0 && shellOffsetH > 0) {
        // Measure untransformed layout bounds so Framer Motion's tucked y=86 / scale=0.94 spring
        // never shifts the reported hit-test rectangle below the Dock window.
        const padX = 6;
        const padTop = 28; // Cosine magnification lift headroom
        const padBottom = 6;
        const marginBottom = 8;
        const x = Math.max(0, Math.round(frameRect.left - padX));
        const y = Math.max(0, Math.round(frameRect.bottom - marginBottom - shellOffsetH - padTop));
        const right = Math.round(frameRect.right + padX);
        const bottom = Math.round(frameRect.bottom + padBottom);
        rects.push({
          x,
          y,
          width: Math.max(0, right - x),
          height: Math.max(0, bottom - y),
        });
      } else if (barRect && barRect.width > 0 && barRect.height > 0) {
        const padX = 6;
        const padTop = 28;
        const padBottom = 6;
        const x = Math.max(0, Math.round(barRect.left - padX));
        const y = Math.max(0, Math.round(barRect.top - padTop));
        const right = Math.round(barRect.right + padX);
        const bottom = Math.round(barRect.bottom + padBottom);
        rects.push({
          x,
          y,
          width: Math.max(0, right - x),
          height: Math.max(0, bottom - y),
        });
      } else {
        const vw = Math.max(1, Math.round(window.innerWidth || monitorSize.width || 1600));
        const vh = Math.max(1, Math.round(window.innerHeight || 368));
        const estW = Math.min(vw - 24, 720);
        const estH = Math.min(vh, 92);
        rects.push({
          x: Math.max(0, Math.round((vw - estW) / 2)),
          y: Math.max(0, vh - estH),
          width: estW,
          height: estH,
        });
      }

      const popoverEls = root?.querySelectorAll<HTMLElement>(POPOVER_SELECTOR);
      if (popoverEls && popoverEls.length > 0) {
        popoverEls.forEach((popEl) => {
          const popRect = popEl.getBoundingClientRect();
          if (popRect.width > 0 && popRect.height > 0) {
            const pad = 6;
            const px = Math.max(0, Math.round(popRect.left - pad));
            const py = Math.max(0, Math.round(popRect.top - pad));
            const pr = Math.round(popRect.right + pad);
            const pb = Math.round(popRect.bottom + pad);
            rects.push({
              x: px,
              y: py,
              width: Math.max(0, pr - px),
              height: Math.max(0, pb - py),
            });
          } else {
            const vw = Math.max(1, Math.round(window.innerWidth || monitorSize.width || 1600));
            const vh = Math.max(1, Math.round(window.innerHeight || 340));
            rects.push({
              x: Math.max(0, vw - 332),
              y: Math.max(0, vh - 324),
              width: Math.min(vw, 324),
              height: Math.min(vh, 252),
            });
          }
        });
      }

      reportRects(rects);
    };

    const resizeObs =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measureDock()) : null;

    const refreshObservedElements = () => {
      if (!resizeObs) return;
      resizeObs.disconnect();
      const root = dockRootRef.current;
      if (!root) return;
      resizeObs.observe(root);
      const frameEl = root.querySelector<HTMLElement>('[data-dock-frame="true"]');
      if (frameEl) {
        resizeObs.observe(frameEl);
      }
      const shellEl = root.querySelector<HTMLElement>('[data-dock-shell="true"]');
      if (shellEl) {
        resizeObs.observe(shellEl);
      }
      const barEl = root.querySelector<HTMLElement>('.liquid-dock-capsule');
      if (barEl) {
        resizeObs.observe(barEl);
      }
      root.querySelectorAll<HTMLElement>(POPOVER_SELECTOR).forEach((el) => {
        resizeObs.observe(el);
      });
    };

    refreshObservedElements();
    measureDock();

    window.addEventListener('resize', measureDock);
    return () => {
      resizeObs?.disconnect();
      window.removeEventListener('resize', measureDock);
    };
  }, [
    previewMode,
    isElectron,
    visibilityState,
    dockOverlayOpen,
    overlaySyncTick,
    dockApps.pinned.length,
    dockApps.running.length,
    config.dock.pinnedItems.length,
    config.dock.showRunningApps,
    config.dock.groupWindows,
    monitorSize.width,
    monitorSize.height,
  ]);

  return (
    <div
      ref={dockRootRef}
      className="relative w-full h-full overflow-visible pointer-events-none"
      style={{ background: 'transparent' }}
    >
      {!previewMode && dockOverlayOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-0 pointer-events-auto"
          style={{ background: 'transparent' }}
        />
      )}
      <div
        className="relative z-10 w-full h-full flex items-end justify-center pointer-events-none"
      >
        <LiquidGlassDock
          config={config}
          dockApps={dockApps}
          trayIcons={trayIcons}
          runtime={runtime}
          theme={resolvedTheme}
          wallpaperUrl={wallpaper?.url ?? null}
          blurredUrlBase={wallpaper?.blurredUrlBase ?? null}
          wallpaperStyle={wallpaper?.style ?? 'fill'}
          dockPosition={dockPosition}
          monitorSize={monitorSize}
          visibilityState={visibilityState}
          previewMode={previewMode}
          systemStatus={systemStatus}
          audio={audio}
          telemetry={telemetry}
          onDockAction={handleDockAction}
          onTrayIconAction={handleTrayIconAction}
          onRefreshTrayIcons={handleRefreshTrayIcons}
          onUpdateDockConfig={handleUpdateDockConfig}
          onApplyScene={handleApplyScene}
          onSetVolume={handleSetVolume}
          onSystemControl={handleSystemControl}
          onPopoverOpenChange={handlePopoverOpenChange}
          onOverlayLayoutChange={handleOverlayLayoutChange}
          onHoverInteractive={handleHoverInteractive}
          onLocalPeekChange={handleLocalPeekChange}
        />
      </div>
    </div>
  );
}

export default DockView;
