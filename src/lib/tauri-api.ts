import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { DominantColor } from './color-extract';
import type {
  AppConfig,
  AudioSpectrumState,
  CityResult,
  DisplayInfo,
  DockActionPayload,
  DockAppsSnapshot,
  DockPinnedItem,
  InitialStatePayload,
  InteractiveRect,
  IslandAutoHideState,
  LayoutPreset,
  LiquidAPI,
  LyricsPayload,
  LyricsQuery,
  MediaState,
  PerformanceMode,
  PomodoroState,
  ProcessInfo,
  SceneId,
  SystemControlAction,
  SystemStatusState,
  TelemetryState,
  ToastNotification,
  TrayIconActionKind,
  TrayIconItem,
  WallpaperInfo,
  WeatherState,
  WidgetId,
  WidgetPosition,
  WorkspaceRuntimeState,
} from './types';

function subscribeTauriEvent<T>(eventName: string, cb: (payload: T) => void): () => void {
  let disposed = false;
  let unlistenFn: (() => void) | null = null;

  listen<T>(eventName, (event) => {
    if (!disposed) {
      cb(event.payload);
    }
  })
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenFn = fn;
      }
    })
    .catch(() => {
      // Ignore listener setup rejections if WebView is closing
    });

  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (unlistenFn) {
      const fn = unlistenFn;
      unlistenFn = null;
      fn();
    }
  };
}

function invokeFireAndForget(cmd: string, args: Record<string, unknown> = {}): void {
  try {
    void invoke(cmd, args).catch(() => {
      // Ignore fire-and-forget IPC rejections cleanly
    });
  } catch {
    // Ignore synchronous errors if Tauri internals are unavailable
  }
}

/**
 * Creates a full `LiquidAPI` implementation backed by Tauri v2 `@tauri-apps/api/core` `invoke`
 * and `@tauri-apps/api/event` `listen`.
 */
export function createTauriLiquidAPI(): LiquidAPI {
  return {
    getInitialState(): Promise<InitialStatePayload> {
      return invoke<InitialStatePayload>('get_initial_state', {});
    },

    onMedia(cb: (data: MediaState) => void): () => void {
      return subscribeTauriEvent<MediaState>('liquid-media-changed', cb);
    },

    onTelemetry(cb: (data: TelemetryState) => void): () => void {
      return subscribeTauriEvent<TelemetryState>('liquid-telemetry-changed', cb);
    },

    onAudioSpectrum(cb: (data: AudioSpectrumState) => void): () => void {
      return subscribeTauriEvent<AudioSpectrumState>('liquid-audio-spectrum', cb);
    },

    onProcesses(cb: (data: ProcessInfo[]) => void): () => void {
      return subscribeTauriEvent<ProcessInfo[]>('liquid-processes-changed', cb);
    },

    onConfig(cb: (config: AppConfig) => void): () => void {
      return subscribeTauriEvent<AppConfig>('liquid-config-changed', cb);
    },

    onDisplays(
      cb: (payload: { displays: DisplayInfo[]; activeDisplay: DisplayInfo }) => void,
    ): () => void {
      return subscribeTauriEvent<{ displays: DisplayInfo[]; activeDisplay: DisplayInfo }>(
        'liquid-displays-changed',
        cb,
      );
    },

    onWallpaper(cb: (wallpaper: WallpaperInfo) => void): () => void {
      return subscribeTauriEvent<WallpaperInfo>('liquid-wallpaper-changed', cb);
    },

    onWeather(cb: (weather: WeatherState | null) => void): () => void {
      return subscribeTauriEvent<WeatherState | null>('liquid-weather-changed', cb);
    },

    onPomodoro(cb: (state: PomodoroState) => void): () => void {
      return subscribeTauriEvent<PomodoroState>('liquid-pomodoro-changed', cb);
    },

    onIslandAutoHide(cb: (state: IslandAutoHideState) => void): () => void {
      return subscribeTauriEvent<IslandAutoHideState>('liquid-island-auto-hide', cb);
    },

    onRuntime(cb: (state: WorkspaceRuntimeState) => void): () => void {
      return subscribeTauriEvent<WorkspaceRuntimeState>('liquid-runtime-changed', cb);
    },

    onDockApps(cb: (data: DockAppsSnapshot) => void): () => void {
      return subscribeTauriEvent<DockAppsSnapshot>('liquid-dock-apps-changed', cb);
    },

    onTrayIcons(cb: (items: TrayIconItem[]) => void): () => void {
      return subscribeTauriEvent<TrayIconItem[]>('liquid-tray-icons-changed', cb);
    },

    onSystemStatus(cb: (status: SystemStatusState) => void): () => void {
      return subscribeTauriEvent<SystemStatusState>('liquid-system-status', cb);
    },

    onToast(cb: (toast: ToastNotification) => void): () => void {
      return subscribeTauriEvent<ToastNotification>('liquid-toast-show', cb);
    },

    onOpenSettings(cb: () => void): () => void {
      return subscribeTauriEvent<unknown>('liquid-open-settings', () => {
        cb();
      });
    },

    mediaAction(action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number): void {
      invokeFireAndForget('media_action', {
        action,
        positionSec: positionSec ?? null,
      });
    },

    setVolume(level?: number, mute?: boolean): void {
      invokeFireAndForget('set_volume', {
        level: level ?? null,
        mute: mute ?? null,
      });
    },

    requestProcesses(): void {
      invokeFireAndForget('request_processes', {});
    },

    setIgnoreMouse(windowKind: 'desktop' | 'island' | 'dock', ignore: boolean): void {
      invokeFireAndForget('set_ignore_mouse', { windowKind, ignore });
    },

    setFocusable(windowKind: 'desktop' | 'island' | 'dock', focusable: boolean): void {
      invokeFireAndForget('set_focusable', { windowKind, focusable });
    },

    setIslandExpanded(expanded: boolean): void {
      invokeFireAndForget('set_island_expanded', {
        expanded,
        fromIsland: typeof window !== 'undefined' && window.location.hash.startsWith('#/island'),
      });
    },

    setDockPopoverOpen(open: boolean): void {
      invokeFireAndForget('set_dock_popover_open', { open });
    },

    updateConfig(patch: Partial<AppConfig>): Promise<AppConfig> {
      return invoke<AppConfig>('update_config', { patch });
    },

    updateWidgetPosition(
      displayKey: string,
      widgetId: WidgetId,
      pos: Partial<WidgetPosition>,
    ): Promise<AppConfig> {
      return invoke<AppConfig>('update_widget_position', { displayKey, widgetId, pos });
    },

    resetLayout(preset?: LayoutPreset): Promise<AppConfig> {
      return invoke<AppConfig>('reset_layout', { preset: preset ?? null });
    },

    applyScene(scene: Exclude<SceneId, 'custom'>): Promise<AppConfig> {
      return invoke<AppConfig>('apply_scene', { scene });
    },

    dockAction(
      action: 'activate' | 'focus' | 'launch' | 'close' | 'openStart',
      payload?: DockActionPayload,
    ): void {
      invokeFireAndForget('dock_action', {
        action,
        payload: payload ?? null,
      });
    },

    pickDockApp(): Promise<DockPinnedItem | null> {
      return invoke<DockPinnedItem | null>('pick_dock_app', {});
    },

    requestDockApps(): void {
      invokeFireAndForget('request_dock_apps', {});
    },

    requestTrayIcons(refresh = false): void {
      invokeFireAndForget('request_tray_icons', { refresh });
    },

    trayIconAction(
      id: string,
      action: TrayIconActionKind,
      screenPos?: { x: number; y: number },
    ): void {
      invokeFireAndForget('tray_icon_action', {
        id,
        action,
        screenX: screenPos?.x ?? null,
        screenY: screenPos?.y ?? null,
      });
    },

    getDockWindowPreviews(hwnds: string[]): Promise<Record<string, string>> {
      return invoke<Record<string, string>>('dock_window_previews', { hwnds });
    },

    systemControl(action: SystemControlAction, value?: number): void {
      invokeFireAndForget('system_control', {
        action,
        value: value ?? null,
      });
    },

    requestSystemStatus(): void {
      invokeFireAndForget('request_system_status', {});
    },

    restoreTaskbar(): Promise<void> {
      return invoke<void>('restore_taskbar', {});
    },

    toggleStudio(): Promise<boolean> {
      return invoke<boolean>('toggle_studio', {});
    },

    toggleEco(): Promise<PerformanceMode> {
      return invoke<PerformanceMode>('toggle_eco', {});
    },

    switchMonitor(displayId: number): Promise<void> {
      return invoke<void>('switch_monitor', { displayId });
    },

    searchCity(query: string): Promise<CityResult[]> {
      return invoke<CityResult[]>('search_city', { query });
    },

    selectCity(city: { name: string; country: string; lat: number; lon: number }): Promise<void> {
      return invoke<void>('select_city', { city });
    },

    refreshWeather(): Promise<void> {
      return invoke<void>('refresh_weather', {});
    },

    getLyrics(query: LyricsQuery): Promise<LyricsPayload> {
      return invoke<LyricsPayload>('get_lyrics', {
        query: {
          title: query.title,
          artist: query.artist ?? '',
          album: query.album ?? '',
          durationSec: query.durationSec ?? 0,
        },
      });
    },

    updatePomodoro(state: PomodoroState): void {
      invokeFireAndForget('update_pomodoro', { state });
    },

    openSpotify(): void {
      invokeFireAndForget('open_spotify', {});
    },

    openExternal(url: string): void {
      invokeFireAndForget('open_external', { url });
    },

    reportInteractiveRects(
      windowKind: 'desktop' | 'island' | 'dock',
      rects: InteractiveRect[],
    ): void {
      invokeFireAndForget('report_interactive_rects', { windowKind, rects });
    },
  };
}

/**
 * Synchronously attaches the Tauri v2 `LiquidAPI` bridge to `window.liquidAPI` when running inside
 * a Tauri v2 WebView (`__TAURI_INTERNALS__` present and `window.liquidAPI` not yet initialized).
 */
export function initTauriLiquidAPI(): boolean {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && !window.liquidAPI) {
    window.liquidAPI = createTauriLiquidAPI();
    return true;
  }
  return false;
}

function rgbToHslFast(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;

  if (delta > 0.0001) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === rn) {
      h = ((gn - bn) / delta) % 6;
    } else if (max === gn) {
      h = (bn - rn) / delta + 2;
    } else {
      h = (rn - gn) / delta + 4;
    }
    h *= 60;
    if (h < 0) {
      h += 360;
    }
  }

  return {
    h: Math.round(h),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

/**
 * O(1) parser for pre-computed `#rrggbb` dominant album color emitted by the Rust SMTC worker,
 * avoiding `<canvas>` decoding on the UI main thread.
 */
export function parseDominantColorHex(hexInput: string | null | undefined): DominantColor | null {
  if (typeof hexInput !== 'string') {
    return null;
  }
  const match = /^#([0-9a-fA-F]{6})$/.exec(hexInput.trim());
  if (!match) {
    return null;
  }
  const hexDigits = match[1].toLowerCase();
  const r = parseInt(hexDigits.slice(0, 2), 16);
  const g = parseInt(hexDigits.slice(2, 4), 16);
  const b = parseInt(hexDigits.slice(4, 6), 16);

  return {
    hex: `#${hexDigits}`,
    rgb: `rgb(${r}, ${g}, ${b})`,
    hsl: rgbToHslFast(r, g, b),
  };
}
