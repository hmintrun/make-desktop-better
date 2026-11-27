import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppConfig,
  AudioSpectrumState,
  DisplayInfo,
  DockAppsSnapshot,
  DockConfig,
  DockPinnedItem,
  DockRunningWindow,
  ResolvedTheme,
  SystemControlAction,
  SystemStatusState,
  TelemetryState,
  ToastNotification,
  WallpaperInfo,
  WorkspaceRuntimeState,
} from '../lib/types';
import { resolveAutoTheme, sampleImageLuminance } from '../lib/contrast';
import { resolveDockVisibilityState } from '../lib/eco';
import { getDefaultLayout } from '../lib/layout-utils';
import type { BuiltinSceneId } from '../lib/scenes';
import { DEFAULT_COUNTDOWNS, SCENE_PRESETS } from '../lib/scenes';
import { LiquidGlassFilters } from '../components/glass/LiquidGlassFilters';
import { LiquidGlassDock } from '../components/dock/LiquidGlassDock';
import { DEMO_WALLPAPER_URL } from './DesktopView';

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

const DEMO_EXTRA_PICKABLE_APPS: DockPinnedItem[] = [
  {
    id: 'demo-notion',
    name: 'Notion',
    targetPath: '%LOCALAPPDATA%\\Programs\\Notion\\Notion.exe',
    iconKey: 'notion',
  },
  {
    id: 'demo-terminal',
    name: 'Windows Terminal',
    targetPath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
    iconKey: 'terminal',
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
  const dockAppsRef = useRef(dockApps);
  const systemStatusRef = useRef(systemStatus);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    dockAppsRef.current = dockApps;
  }, [dockApps]);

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
    api.requestSystemStatus?.();

    const unsubs = [
      api.onConfig((next) => setConfig(next)),
      api.onDisplays((payload) => setActiveDisplay(payload.activeDisplay)),
      api.onWallpaper((wp) => setWallpaper(wp)),
      api.onRuntime((nextRuntime) => setRuntime(nextRuntime)),
      api.onDockApps((snapshot) => setDockApps(snapshot)),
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

  // Sample bottom-center wallpaper luminance for adaptive Light / Dark glass contrast
  useEffect(() => {
    if (!wallpaper?.url) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w > 0 && h > 0) {
        const lum = sampleImageLuminance(img, {
          x: w * 0.25,
          y: h * 0.86,
          width: w * 0.5,
          height: Math.max(28, h * 0.14),
        });
        setWallpaperLuminance(lum);
      }
    };
    img.src = wallpaper.url;
    return () => {
      cancelled = true;
    };
  }, [wallpaper?.url]);

  const resolvedTheme: ResolvedTheme = useMemo(
    () => resolveAutoTheme(wallpaperLuminance, config.themeMode),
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
      payload?: { hwnd?: string; exePath?: string; args?: string },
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

  const handleToggleEco = useCallback(() => {
    if (isElectron && window.liquidAPI) {
      void window.liquidAPI.toggleEco();
      return;
    }
    setRuntime((prev) => {
      const nextMode = prev.effectivePerformanceMode === 'ultraLight' ? 'balanced' : 'ultraLight';
      return { ...prev, effectivePerformanceMode: nextMode };
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('liquid:preview-toggle-eco'));
    }
  }, [isElectron]);

  const handlePickApp = useCallback(() => {
    if (isElectron && window.liquidAPI) {
      void window.liquidAPI.pickDockApp().then((picked) => {
        if (!picked) return;
        const currentPinned =
          configRef.current.dock.pinnedItems.length > 0
            ? configRef.current.dock.pinnedItems
            : dockAppsRef.current.pinned;
        const normTarget = picked.targetPath.trim().toLowerCase();
        if (currentPinned.some((item) => item.targetPath.trim().toLowerCase() === normTarget)) {
          return;
        }
        const nextPinned = [...currentPinned, picked];
        const nextDock: DockConfig = { ...configRef.current.dock, pinnedItems: nextPinned };
        setConfig((prev) => ({ ...prev, dock: nextDock }));
        void window.liquidAPI?.updateConfig({ dock: nextDock });
      });
      return;
    }

    // Preview mode: pin one of the demo extra apps that isn't pinned yet
    const currentPinned =
      configRef.current.dock.pinnedItems.length > 0
        ? configRef.current.dock.pinnedItems
        : dockAppsRef.current.pinned;
    const candidate = DEMO_EXTRA_PICKABLE_APPS.find(
      (item) =>
        !currentPinned.some(
          (p) => p.targetPath.toLowerCase() === item.targetPath.toLowerCase(),
        ),
    );
    if (candidate) {
      handleUpdateDockConfig({ pinnedItems: [...currentPinned, candidate] });
    }
  }, [handleUpdateDockConfig, isElectron]);

  const handleOpenControlCenter = useCallback(() => {
    if (isElectron && window.liquidAPI) {
      window.liquidAPI.setIslandExpanded?.(true);
      return;
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('liquid:open-settings'));
    }
  }, [isElectron]);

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

  const [dockOverlayOpen, setDockOverlayOpen] = useState(false);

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

  const workArea = activeDisplay.workArea;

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

  // Proportional Laptop Dock Scaling (e.g. 0.84x on 1280x800 150%-DPI laptop display)
  const dockScale = useMemo(() => {
    return workArea.width < 1440
      ? Math.max(0.84, Math.round((workArea.width / 1520) * 100) / 100)
      : 1;
  }, [workArea.width]);

  return (
    <div
      className="relative w-full h-full overflow-visible pointer-events-none"
      style={{ background: 'transparent' }}
    >
      {!previewMode && <LiquidGlassFilters refractionScale={config.glassRefraction} />}
      {!previewMode && dockOverlayOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-0 pointer-events-auto"
          style={{ background: 'transparent' }}
        />
      )}
      <div
        className="relative z-10 w-full h-full flex items-end justify-center pointer-events-none"
        style={{
          transform: dockScale === 1 ? undefined : `scale(${dockScale})`,
          transformOrigin: 'bottom center',
        }}
      >
        <LiquidGlassDock
          config={config}
          dockApps={dockApps}
          runtime={runtime}
          theme={resolvedTheme}
          wallpaperUrl={wallpaper?.url ?? null}
          wallpaperStyle={wallpaper?.style ?? 'fill'}
          dockPosition={dockPosition}
          monitorSize={monitorSize}
          visibilityState={visibilityState}
          previewMode={previewMode}
          systemStatus={systemStatus}
          audio={audio}
          telemetry={telemetry}
          onDockAction={handleDockAction}
          onUpdateDockConfig={handleUpdateDockConfig}
          onApplyScene={handleApplyScene}
          onToggleEco={handleToggleEco}
          onPickApp={handlePickApp}
          onOpenControlCenter={handleOpenControlCenter}
          onSetVolume={handleSetVolume}
          onSystemControl={handleSystemControl}
          onPopoverOpenChange={handlePopoverOpenChange}
          onHoverInteractive={handleHoverInteractive}
          onLocalPeekChange={handleLocalPeekChange}
        />
      </div>
    </div>
  );
}

export default DockView;
