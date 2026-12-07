import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppConfig,
  AudioSpectrumState,
  CityResult,
  DisplayInfo,
  InteractiveRect,
  IslandAutoHideState,
  LayoutPreset,
  MediaState,
  PerformanceMode,
  PomodoroState,
  ResolvedTheme,
  SceneId,
  TelemetryState,
  ToastNotification,
  WallpaperInfo,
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
  getDefaultLayout,
  getIslandUiScale,
  resolveIslandVisibilityState,
} from '../lib/layout-utils';
import { tickPomodoro } from '../lib/pomodoro';
import { DEFAULT_COUNTDOWNS, SCENE_PRESETS } from '../lib/scenes';
import { buildRustBlurredWallpaperUrl } from '../lib/wallpaper-cache';
import { DynamicIsland } from '../components/island/DynamicIsland';
import { DEMO_CITIES, createDemoBundle, getLocalDateStr } from '../lib/demo-data';

const DEFAULT_RUNTIME: WorkspaceRuntimeState = {
  desktopOccluded: false,
  fullscreenActive: false,
  dockObstructed: false,
  dockPeeked: false,
  onBattery: false,
  effectivePerformanceMode: 'balanced',
  frozen: false,
  studioEnabled: true,
};

function ensureV2Config(raw: AppConfig): AppConfig {
  return {
    ...raw,
    activeScene: raw.activeScene ?? 'showcase',
    heroClock: raw.heroClock ?? {
      font: 'liquid',
      showSeconds: false,
      showDayProgress: true,
      showGreeting: true,
      countdowns: DEFAULT_COUNTDOWNS,
    },
    atmosphere: raw.atmosphere ?? {
      enabled: true,
      weatherParticles: true,
      ambientAurora: true,
      cursorRipple: true,
      intensity: 0.72,
    },
    horizonAudio: raw.horizonAudio ?? {
      enabled: true,
      style: 'ribbon',
      opacity: 0.75,
    },
    dock: raw.dock ?? {
      enabled: true,
      mode: 'smart',
      iconStyle: 'squircle-color',
      magnification: true,
      showRunningApps: true,
      showSceneSwitcher: false,
      pinnedItems: [],
    },
    taskbar: raw.taskbar ?? {
      hybridAutoHide: false,
      style: 'default',
      centerAlign: true,
      compactSearch: true,
    },
    eco: raw.eco ?? {
      performanceMode: 'balanced',
      pauseWhenOccluded: true,
      pauseOnFullscreen: true,
      autoEcoOnBattery: true,
      batteryThresholdPct: 30,
      studioEnabled: true,
    },
  };
}

/**
 * Transparent top-most Dynamic Island window root with Electron click-through management,
 * decoupled 24fps audio stream subscription, Smart Eco runtime state, toast notifications,
 * and browser demo fallback.
 */
export function IslandView() {
  const isElectron = typeof window !== 'undefined' && Boolean(window.liquidAPI);
  const initialDemo = useMemo(() => createDemoBundle(1600, 960), []);

  const [config, setConfig] = useState<AppConfig>(() => ensureV2Config(initialDemo.config));
  const [displays, setDisplays] = useState<DisplayInfo[]>(initialDemo.displays);
  const [activeDisplay, setActiveDisplay] = useState<DisplayInfo | null>(
    initialDemo.activeDisplay,
  );
  const [wallpaper, setWallpaper] = useState<WallpaperInfo | null>(
    isElectron ? null : initialDemo.wallpaper,
  );
  const [media, setMedia] = useState<MediaState | null>(isElectron ? null : initialDemo.media);
  const [telemetry, setTelemetry] = useState<TelemetryState | null>(
    isElectron ? null : initialDemo.telemetry,
  );
  const [audioMeta, setAudioMeta] = useState<Pick<
    AudioSpectrumState,
    'volume' | 'muted' | 'mode'
  > | null>(() =>
    isElectron || !initialDemo.audio
      ? null
      : {
          volume: initialDemo.audio.volume,
          muted: initialDemo.audio.muted,
          mode: initialDemo.audio.mode,
        },
  );
  const [pomodoro, setPomodoro] = useState<PomodoroState>(initialDemo.pomodoro);
  const [ambientColor, setAmbientColor] = useState<string | null>(null);
  const [wallpaperLuminance, setWallpaperLuminance] = useState<number>(0.68);
  const [forceOpenSettingsSignal, setForceOpenSettingsSignal] = useState(0);
  const [islandAutoHide, setIslandAutoHide] = useState<IslandAutoHideState>({
    obstructed: false,
    peeked: false,
  });
  const [runtime, setRuntime] = useState<WorkspaceRuntimeState>(() => {
    const maybeDemoRuntime = (initialDemo as { runtime?: WorkspaceRuntimeState }).runtime;
    return maybeDemoRuntime ?? DEFAULT_RUNTIME;
  });
  const [externalToast, setExternalToast] = useState<ToastNotification | null>(null);
  const [islandExpanded, setIslandExpanded] = useState(false);
  const [pulseInteractive, setPulseInteractive] = useState(false);
  const islandRootRef = useRef<HTMLDivElement | null>(null);
  const lastReportedIslandRectsRef = useRef<string>('');

  const localToastIdRef = useRef(1);
  const pushLocalToast = useCallback(
    (kind: ToastNotification['kind'], title: string, subtitle?: string) => {
      localToastIdRef.current += 1;
      setExternalToast({
        id: Date.now() + localToastIdRef.current,
        kind,
        title,
        subtitle,
      });
    },
    [],
  );

  // Decoupled 24fps audio stream subscription (never re-renders IslandView or ControlCenter)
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

  const lastInteractiveRef = useRef<boolean | null>(null);
  const pomodoroRef = useRef(pomodoro);
  const durationsRef = useRef(config.pomodoroDurations);
  const configRef = useRef(config);
  const telemetryRef = useRef(telemetry);

  useEffect(() => {
    pomodoroRef.current = pomodoro;
  }, [pomodoro]);

  useEffect(() => {
    durationsRef.current = config.pomodoroDurations;
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    telemetryRef.current = telemetry;
  }, [telemetry]);

  // Guarantee transparent window background so Electron never shows an opaque backdrop
  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
  }, []);

  // Subscribe to Electron IPC
  useEffect(() => {
    const api = window.liquidAPI;
    if (!api) return;

    let mounted = true;
    void api.getInitialState().then((initial) => {
      if (!mounted) return;
      setConfig(ensureV2Config(initial.config));
      setDisplays(initial.displays);
      setActiveDisplay(initial.activeDisplay);
      setWallpaper(initial.wallpaper);
      setMedia(initial.media);
      setTelemetry(initial.telemetry);
      if (initial.audio) {
        latestAudioRef.current = initial.audio;
        setAudioMeta({
          volume: initial.audio.volume,
          muted: initial.audio.muted,
          mode: initial.audio.mode,
        });
        audioListenersRef.current.forEach((cb) => cb(initial.audio!));
      }
      setPomodoro(initial.pomodoro);
      if (initial.islandAutoHide) {
        setIslandAutoHide(initial.islandAutoHide);
      }
      if (initial.runtime) {
        setRuntime(initial.runtime);
      }
    });

    const unsubs = [
      api.onMedia((data) => setMedia(data)),
      api.onTelemetry((data) => setTelemetry(data)),
      api.onAudioSpectrum((data) => pushAudioSample(data)),
      api.onConfig((next) => setConfig(ensureV2Config(next))),
      api.onDisplays((payload) => {
        setDisplays(payload.displays);
        setActiveDisplay(payload.activeDisplay);
      }),
      api.onWallpaper((wp) => setWallpaper(wp)),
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
      api.onOpenSettings(() => {
        lastInteractiveRef.current = true;
        api.setIgnoreMouse('island', false);
        setForceOpenSettingsSignal((n) => n + 1);
      }),
    ];
    if (api.onIslandAutoHide) {
      unsubs.push(
        api.onIslandAutoHide((state) => {
          if (state.peeked) {
            lastInteractiveRef.current = true;
            api.setIgnoreMouse('island', false);
          } else if (state.obstructed) {
            lastInteractiveRef.current = false;
          }
          setIslandAutoHide(state);
        }),
      );
    }
    if (api.onRuntime) {
      unsubs.push(api.onRuntime((state) => setRuntime(state)));
    }
    if (api.onToast) {
      unsubs.push(api.onToast((toast) => setExternalToast(toast)));
    }

    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
    };
  }, [pushAudioSample]);

  // Local Pomodoro tick fallback only when opened standalone in browser without Electron
  useEffect(() => {
    if (isElectron || !pomodoro.running) return;
    const id = window.setInterval(() => {
      setPomodoro(tickPomodoro(pomodoroRef.current, durationsRef.current, getLocalDateStr()));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isElectron, pomodoro.running]);

  // Browser demo spectrum push when Playing in standalone #/island mode
  useEffect(() => {
    if (isElectron || media?.status !== 'Playing') return;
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
  }, [isElectron, media?.status]);

  // Extract album dominant color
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

  // Sample wallpaper top-center luminance using downscaled thumbnail when available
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
        const mw = activeDisplay?.bounds.width || 1920;
        const mh = activeDisplay?.bounds.height || 1080;
        const mapped = mapScreenRectToWallpaperImage(
          {
            x: mw * 0.35,
            y: 0,
            width: mw * 0.3,
            height: Math.max(24, mh * 0.12),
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
    activeDisplay?.bounds.width,
    activeDisplay?.bounds.height,
  ]);

  const resolvedTheme: ResolvedTheme = useMemo(
    () => resolveAutoTheme(wallpaperLuminance, config.themeMode, 0.38),
    [wallpaperLuminance, config.themeMode],
  );

  const syncLocalRuntimeFromEco = useCallback((nextEco: AppConfig['eco']) => {
    const tel = telemetryRef.current;
    const onBattery = tel ? !tel.batteryAcOnline && !tel.batteryCharging : false;
    const batteryPercent = tel ? tel.batteryPercent : null;
    setRuntime((prev) => {
      const resolved = resolveRuntimeEcoState(nextEco, {
        desktopOccluded: prev.desktopOccluded,
        fullscreenActive: prev.fullscreenActive,
        onBattery,
        batteryPercent,
      });
      return {
        ...prev,
        onBattery,
        effectivePerformanceMode: resolved.effectivePerformanceMode,
        frozen: resolved.frozen,
        studioEnabled: nextEco.studioEnabled,
      };
    });
  }, []);

  const handleHoverInteractive = useCallback((active: boolean) => {
    if (!window.liquidAPI) return;
    if (active || lastInteractiveRef.current !== active) {
      lastInteractiveRef.current = active;
      window.liquidAPI.setIgnoreMouse('island', !active);
    }
  }, []);

  const islandFocusableActiveRef = useRef(false);
  const releaseFocusableTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (releaseFocusableTimerRef.current !== null) {
        window.clearTimeout(releaseFocusableTimerRef.current);
      }
    };
  }, []);

  const activateIslandTextFocus = useCallback(() => {
    if (releaseFocusableTimerRef.current !== null) {
      window.clearTimeout(releaseFocusableTimerRef.current);
      releaseFocusableTimerRef.current = null;
    }
    if (!islandFocusableActiveRef.current) {
      islandFocusableActiveRef.current = true;
      window.liquidAPI?.setFocusable?.('island', true);
    }
  }, []);

  const handleExpandedChange = useCallback((expanded: boolean) => {
    setIslandExpanded(expanded);
    window.liquidAPI?.setIslandExpanded?.(expanded);
    if (releaseFocusableTimerRef.current !== null) {
      window.clearTimeout(releaseFocusableTimerRef.current);
      releaseFocusableTimerRef.current = null;
    }
    if (!expanded && islandFocusableActiveRef.current) {
      // Defer WS_EX_NOACTIVATE restoration until after the 450ms collapse spring finishes
      // so DWM never stalls DirectComposition frames during the closing morph.
      releaseFocusableTimerRef.current = window.setTimeout(() => {
        releaseFocusableTimerRef.current = null;
        islandFocusableActiveRef.current = false;
        window.liquidAPI?.setFocusable?.('island', false);
      }, 500);
    }
  }, []);

  const handleMediaAction = useCallback(
    (action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number) => {
      if (window.liquidAPI) {
        window.liquidAPI.mediaAction(action, positionSec);
        return;
      }
      setMedia((prev) => {
        if (!prev) return prev;
        if (action === 'playPause') {
          return {
            ...prev,
            status: prev.status === 'Playing' ? 'Paused' : 'Playing',
            updatedAt: Date.now(),
          };
        }
        if (action === 'seek' && typeof positionSec === 'number') {
          return { ...prev, positionSec, updatedAt: Date.now() };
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
      pushAudioSample({
        ...base,
        volume: typeof level === 'number' ? level : base.volume,
        muted: typeof mute === 'boolean' ? mute : base.muted,
      });
    },
    [pushAudioSample],
  );

  const handleUpdatePomodoro = useCallback((next: PomodoroState) => {
    setPomodoro(next);
    window.liquidAPI?.updatePomodoro(next);
  }, []);

  const handleUpdateConfig = useCallback(
    (patch: Partial<AppConfig>) => {
      setConfig((prev) => {
        const next: AppConfig = {
          ...prev,
          ...patch,
          heroClock: patch.heroClock ? { ...prev.heroClock, ...patch.heroClock } : prev.heroClock,
          atmosphere: patch.atmosphere
            ? { ...prev.atmosphere, ...patch.atmosphere }
            : prev.atmosphere,
          horizonAudio: patch.horizonAudio
            ? { ...prev.horizonAudio, ...patch.horizonAudio }
            : prev.horizonAudio,
          dock: patch.dock ? { ...prev.dock, ...patch.dock } : prev.dock,
          taskbar: patch.taskbar ? { ...prev.taskbar, ...patch.taskbar } : prev.taskbar,
          eco: patch.eco ? { ...prev.eco, ...patch.eco } : prev.eco,
        };
        if (!window.liquidAPI && patch.eco) {
          syncLocalRuntimeFromEco(next.eco);
        }
        return next;
      });
      if (window.liquidAPI) {
        void window.liquidAPI.updateConfig(patch);
      }
    },
    [syncLocalRuntimeFromEco],
  );

  const handleSwitchMonitor = useCallback((displayId: number) => {
    if (window.liquidAPI) {
      void window.liquidAPI.switchMonitor(displayId);
    }
  }, []);

  const handleResetLayout = useCallback(
    (preset: LayoutPreset) => {
      if (window.liquidAPI) {
        void window.liquidAPI.resetLayout(preset);
        return;
      }
      const wa = activeDisplay?.workArea ?? { width: 1600, height: 960 };
      const key = String(activeDisplay?.id ?? 1);
      setConfig((prev) => ({
        ...prev,
        layoutsByDisplay: {
          ...prev.layoutsByDisplay,
          [key]: getDefaultLayout(wa.width, wa.height, preset),
        },
      }));
    },
    [activeDisplay],
  );

  const handleApplyScene = useCallback(
    (scene: Exclude<SceneId, 'custom'>) => {
      if (window.liquidAPI) {
        void window.liquidAPI.applyScene(scene).then((next) => {
          if (next) setConfig(ensureV2Config(next));
        });
        return;
      }
      const preset = SCENE_PRESETS[scene];
      const wa = activeDisplay?.workArea ?? { width: 1600, height: 960 };
      const key = String(activeDisplay?.id ?? 1);
      setConfig((prev) => {
        const currentLayout =
          prev.layoutsByDisplay[key] ?? getDefaultLayout(wa.width, wa.height, preset.layoutPreset);
        const fallbackLayout = getDefaultLayout(wa.width, wa.height, preset.layoutPreset);
        const nextLayout = {} as Record<WidgetId, WidgetPosition>;
        for (const id of WIDGET_IDS) {
          const basePos = currentLayout[id] ?? fallbackLayout[id];
          nextLayout[id] = { ...basePos, visible: preset.widgets[id] };
        }
        return {
          ...prev,
          activeScene: scene,
          layoutsByDisplay: {
            ...prev.layoutsByDisplay,
            [key]: nextLayout,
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
          dock: preset.dockMode ? { ...prev.dock, mode: preset.dockMode } : prev.dock,
        };
      });
      pushLocalToast('scene', `Chế độ ${preset.name}`, preset.labelVi);
    },
    [activeDisplay, pushLocalToast],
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
        centerAlign: true,
        compactSearch: false,
      },
    }));
    pushLocalToast('taskbar', 'Đã khôi phục Taskbar gốc', 'Thiết lập Windows 11 mặc định');
  }, [pushLocalToast]);

  const handleToggleStudio = useCallback(() => {
    if (window.liquidAPI) {
      void window.liquidAPI.toggleStudio();
      return;
    }
    const nextEnabled = !configRef.current.eco.studioEnabled;
    const nextEco = { ...configRef.current.eco, studioEnabled: nextEnabled };
    setConfig((prev) => ({ ...prev, eco: nextEco }));
    syncLocalRuntimeFromEco(nextEco);
    pushLocalToast(
      'studio',
      nextEnabled ? 'Desktop Studio đã bật' : 'Studio đang tạm ẩn',
      'Phím tắt Ctrl+Alt+D',
    );
  }, [pushLocalToast, syncLocalRuntimeFromEco]);

  const handleToggleEco = useCallback(() => {
    if (window.liquidAPI) {
      void window.liquidAPI.toggleEco();
      return;
    }
    const nextMode: PerformanceMode =
      configRef.current.eco.performanceMode === 'ultraLight' ? 'balanced' : 'ultraLight';
    const nextEco = { ...configRef.current.eco, performanceMode: nextMode };
    setConfig((prev) => ({ ...prev, eco: nextEco }));
    syncLocalRuntimeFromEco(nextEco);
    pushLocalToast(
      'eco',
      nextMode === 'ultraLight' ? 'Siêu nhẹ (Eco) đã bật' : 'Chế độ Cân bằng',
      nextMode === 'ultraLight' ? '0% GPU nền • Tiết kiệm pin' : 'Hiệu ứng sống động 24fps',
    );
  }, [pushLocalToast, syncLocalRuntimeFromEco]);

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
      } else {
        setConfig((prev) => ({ ...prev, city }));
      }
    },
    [],
  );

  const handleToggleWidget = useCallback(
    (id: WidgetId) => {
      const displayKey = String(activeDisplay?.id ?? 1);
      const wa = activeDisplay?.workArea ?? { width: 1600, height: 960 };
      const layout =
        config.layoutsByDisplay[displayKey] ??
        getDefaultLayout(wa.width, wa.height, 'showcase');
      const current = layout[id] ?? {
        x: 32,
        y: 64,
        visible: true,
        ...WIDGET_DIMENSIONS[id],
      };
      const nextPos: WidgetPosition = {
        x: current.x,
        y: current.y,
        visible: !current.visible,
      };
      if (window.liquidAPI) {
        void window.liquidAPI.updateWidgetPosition(displayKey, id, {
          visible: nextPos.visible,
        });
      } else {
        setConfig((prev) => ({
          ...prev,
          activeScene: 'custom',
          layoutsByDisplay: {
            ...prev.layoutsByDisplay,
            [displayKey]: { ...layout, [id]: nextPos },
          },
        }));
      }
    },
    [activeDisplay, config.layoutsByDisplay],
  );

  const islandScale = useMemo(() => {
    const wa = activeDisplay?.workArea ?? { width: 1920, height: 1080 };
    return getIslandUiScale(wa.width, wa.height);
  }, [activeDisplay?.workArea.width, activeDisplay?.workArea.height]);

  // Observe interactive Dynamic Island surface & report hit-test rects to Rust WebView2 coordinator
  useEffect(() => {
    if (typeof window === 'undefined' || !window.liquidAPI?.reportInteractiveRects) {
      return;
    }

    const visibility = resolveIslandVisibilityState(
      config.islandMode,
      islandAutoHide.obstructed,
      islandAutoHide.peeked || pulseInteractive,
      islandExpanded,
    );

    const reportRects = (rects: InteractiveRect[]) => {
      const reportFn = window.liquidAPI?.reportInteractiveRects;
      if (!reportFn) return;
      const serialized = JSON.stringify(rects);
      if (lastReportedIslandRectsRef.current !== serialized) {
        lastReportedIslandRectsRef.current = serialized;
        reportFn('island', rects);
      }
    };

    if ((!runtime.studioEnabled && !islandExpanded) || visibility !== 'visible') {
      reportRects([]);
      return;
    }

    if (islandExpanded) {
      const sendFullViewport = () => {
        const vw = Math.max(1, Math.round(window.innerWidth || 520));
        const vh = Math.max(1, Math.round(window.innerHeight || 380));
        reportRects([{ x: 0, y: 0, width: vw, height: vh }]);
      };
      sendFullViewport();
      window.addEventListener('resize', sendFullViewport);
      return () => {
        window.removeEventListener('resize', sendFullViewport);
      };
    }

    const PAD_X = 8;
    const PAD_Y = 4;
    const WIDTH_QUANTIZE_PX = 4;
    const COALESCE_MS = 90;

    const quantizeWidth = (w: number) =>
      Math.max(WIDTH_QUANTIZE_PX, Math.ceil(w / WIDTH_QUANTIZE_PX) * WIDTH_QUANTIZE_PX);

    const measurePill = () => {
      const root = islandRootRef.current;
      const pillEl = root?.querySelector<HTMLElement>('[data-island-surface="true"]');
      const rawRect = pillEl?.getBoundingClientRect();
      if (rawRect && rawRect.width > 0 && rawRect.height > 0) {
        const width = quantizeWidth(rawRect.width + PAD_X * 2);
        const centerX = (rawRect.left + rawRect.right) / 2;
        const x = Math.max(0, Math.round(centerX - width / 2));
        const y = Math.max(0, Math.round(rawRect.top - PAD_Y));
        const bottom = Math.round(rawRect.bottom + PAD_Y);
        reportRects([
          {
            x,
            y,
            width,
            height: Math.max(0, bottom - y),
          },
        ]);
        return;
      }

      const vw = Math.max(1, Math.round(window.innerWidth || 520));
      const targetAttrW = Number(pillEl?.getAttribute('data-target-width') || 0);
      const targetAttrH = Number(pillEl?.getAttribute('data-target-height') || 0);
      const baseUnscaledW =
        targetAttrW > 0 ? targetAttrW + PAD_X * 2 : pulseInteractive ? 344 : 248;
      const baseUnscaledH =
        targetAttrH > 0 ? targetAttrH + PAD_Y * 2 : pulseInteractive ? 52 : 46;
      const pillW = quantizeWidth(baseUnscaledW * islandScale);
      const pillH = Math.round(baseUnscaledH * islandScale);
      reportRects([
        {
          x: Math.max(0, Math.round((vw - pillW) / 2)),
          y: Math.max(0, Math.round(4 * islandScale)),
          width: pillW,
          height: pillH,
        },
      ]);
    };

    let coalesceTimer: number | null = null;
    let lastMeasureAt = Date.now();

    measurePill();

    const scheduleCoalescedMeasure = () => {
      const now = Date.now();
      const elapsed = now - lastMeasureAt;
      if (elapsed >= COALESCE_MS && coalesceTimer === null) {
        lastMeasureAt = now;
        measurePill();
        return;
      }
      if (coalesceTimer !== null) {
        return;
      }
      const remaining = Math.max(16, COALESCE_MS - Math.max(0, elapsed));
      coalesceTimer = window.setTimeout(() => {
        coalesceTimer = null;
        lastMeasureAt = Date.now();
        measurePill();
      }, remaining);
    };

    const root = islandRootRef.current;
    const pillEl = root?.querySelector<HTMLElement>('[data-island-surface="true"]');
    const resizeObs =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            scheduleCoalescedMeasure();
          })
        : null;
    if (resizeObs && pillEl) {
      resizeObs.observe(pillEl);
    }
    if (resizeObs && root) {
      resizeObs.observe(root);
    }

    window.addEventListener('resize', measurePill);
    return () => {
      if (coalesceTimer !== null) {
        window.clearTimeout(coalesceTimer);
        coalesceTimer = null;
      }
      resizeObs?.disconnect();
      window.removeEventListener('resize', measurePill);
    };
  }, [
    islandExpanded,
    pulseInteractive,
    config.islandMode,
    islandAutoHide.obstructed,
    islandAutoHide.peeked,
    runtime.studioEnabled,
    islandScale,
  ]);

  return (
    <div
      ref={islandRootRef}
      onPointerDownCapture={(e) => {
        const target = e.target;
        if (
          target instanceof HTMLElement &&
          target.closest('input, textarea, [contenteditable="true"]')
        ) {
          activateIslandTextFocus();
        }
      }}
      className="w-full h-full overflow-hidden"
      style={{ background: 'transparent' }}
    >
      <div
        className="w-full h-full"
        style={{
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
          theme={resolvedTheme}
          ambientColor={ambientColor}
          obstructed={islandAutoHide.obstructed}
          edgePeeked={islandAutoHide.peeked}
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
          onHoverInteractive={handleHoverInteractive}
          onExpandedChange={handleExpandedChange}
          onPulseInteractiveChange={setPulseInteractive}
        />
      </div>
    </div>
  );
}

export default IslandView;
